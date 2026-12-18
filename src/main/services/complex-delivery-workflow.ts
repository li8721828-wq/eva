import { randomUUID } from 'node:crypto'
import type { NormalizedRequirement } from '../../shared/types/delivery-contract'
import { checkpointContractHash, contractBasis, readContractPublication, writeContractPublication } from './delivery-contract-store'
import { assertRequirementReady, requirementMarkdown } from './delivery-contract-schema'
import { generateDeliveryContract } from './delivery-contract-agents'
import { assertFormalEvidence, runDeliveryFormal } from './delivery-formal-runner'
import { requirementChanges } from './delivery-requirement-changes'
import { acceptanceSuiteFor, assertAcceptanceEvidence } from './delivery-acceptance-suite'
import { deliveryIntakeHash } from './delivery-material-types'
import type { AgentOsScheduler } from './agent-os-scheduler'
import { activeRunRegistry } from './run-registry'
import { redactSensitiveText } from './memory-sanitizer'
import type { DeliveryAttempt, DeliveryHistoryEvent } from '../../shared/types/complex-delivery'
import { validate as isUuid, v5 as uuidV5 } from 'uuid'
import { getModelInputBudgetTokens } from '../../shared/constants'
import { inferModelCapabilities, resolveModelOutputBudget, supportsImageInput } from '../../shared/model-capabilities'
import { DELIVERY_CHECKPOINTS, deliveryCheckpointForStatus, isDeliveryCheckpointActive } from '../../shared/types/complex-delivery'
import type { ComplexDeliveryDetail, ComplexDeliveryRun, ComplexDeliveryStatus, DeliveryCheckpoint, DeliveryCheckpointCandidate, DeliveryCheckpointRecord,
  DeliveryAcceptanceBasis, DeliveryAcceptanceDecision, DeliveryAcceptanceInput, DeliveryDocumentRef, DeliveryPlanOutline, DeliveryTaskOutline,
  DeliveryAgentActivity, DeliveryMergeInput, DeliveryMergeReceipt, DeliveryVerificationRecipe, RunDeliveryAnalysisInput, SubmitComplexDeliveryInput } from '../../shared/types/complex-delivery'
import type { ComplexDeliveryStore } from '../storage/complex-delivery-store'
import type { ApplicationServices } from './application-services'
import { DeliverySource } from './delivery-source'
import { DeliveryCheckpointAgents, deliveryAcceptanceScenarios, legacyAcceptanceIds } from './delivery-checkpoint-agents'
import { deliveryRepairTasks, implementDelivery, inspectDeliveryExecution, reverifyDelivery, sameDeliveryRecipe } from './delivery-execution'
import { checkDeliveryIntegration, deliveryIntegrationError, deliveryTargetCommit } from './delivery-integration'
import { deliveryMergeReached, prepareDeliveryMerge, publishDeliveryMerge } from './delivery-merge'
import { validateDeliveryVerification } from './delivery-verification'

const STATES = {
  analysis: { author: 'analyzing', checker: 'checking-analysis', pass: 'analysis-passed', revise: 'analysis-needs-changes', decision: 'analysis-needs-decision',
    blocked: 'analysis-blocked', failed: 'analysis-failed', stopped: 'analysis-stopped', interrupted: 'analysis-interrupted' },
  solution: { author: 'designing-solution', checker: 'checking-solution', pass: 'solution-passed', revise: 'solution-needs-changes', decision: 'solution-needs-decision',
    blocked: 'solution-blocked', failed: 'solution-failed', stopped: 'solution-stopped', interrupted: 'solution-interrupted' },
  plan: { author: 'creating-plan', checker: 'checking-plan', pass: 'plan-passed', revise: 'plan-needs-changes', decision: 'plan-needs-decision',
    blocked: 'plan-blocked', failed: 'plan-failed', stopped: 'plan-stopped', interrupted: 'plan-interrupted' },
  tasks: { author: 'defining-tasks', checker: 'checking-tasks', pass: 'tasks-passed', revise: 'tasks-needs-changes', decision: 'tasks-needs-decision',
    blocked: 'tasks-blocked', failed: 'tasks-failed', stopped: 'tasks-stopped', interrupted: 'tasks-interrupted' },
  execution: { author: 'executing-delivery', checker: 'checking-execution', pass: 'execution-passed', revise: 'execution-needs-changes', decision: 'execution-needs-decision',
    blocked: 'execution-blocked', failed: 'execution-failed', stopped: 'execution-stopped', interrupted: 'execution-interrupted' },
} as const
const DOCUMENT_FIELDS = { analysis: 'analysisDocument', solution: 'solutionDocument', plan: 'planDocument', tasks: 'tasksDocument', execution: 'executionDocument' } as const

interface ApprovedDocument {
  ref: DeliveryDocumentRef
  markdown: string
  acceptanceIds: string[]
  outline?: DeliveryPlanOutline
  tasks?: DeliveryTaskOutline
}

interface PreparedCheckpoint {
  run: ComplexDeliveryRun
  stage: DeliveryCheckpoint
  checkpoint: DeliveryCheckpointRecord
  upstream: Partial<Record<DeliveryCheckpoint, ApprovedDocument>>
  verification?: DeliveryVerificationRecipe
  recovery?: RunDeliveryAnalysisInput['recovery']
  repairTaskIds?: string[]
  previousError?: string
}

interface ActiveCheckpoint {
  stage: DeliveryCheckpoint
  controller: AbortController
  ready: Promise<PreparedCheckpoint>
  done?: Promise<void>
  activity?: DeliveryAgentActivity
  conversationId?: string
  queued?: boolean
  attemptId?: string
  finishedExecution?: boolean
  suppressFollowup?: boolean
}

export async function complexDeliveryScope(storage: ApplicationServices['storage'], conversationId: string) {
  if (!isUuid(conversationId)) throw new Error('Open a local project conversation to use complex delivery.')
  const conversation = await storage.conversations.getConversation(conversationId)
  if (!conversation || conversation.channel || conversation.parentConversationId || conversation.requirementImplementation || conversation.symposium) {
    throw new Error('Open a local project conversation to use complex delivery.')
  }
  const workspace = conversation.workspaceId ? await storage.workspaces.get(conversation.workspaceId)
    : (await storage.workspaces.list()).find(project => project.path === conversation.workspacePath)
  if (!workspace) throw new Error('The conversation must belong to a registered project.')
  return { workspaceId: workspace.id, sourceConversationId: conversation.id, projectPath: workspace.path,
    workingPath: conversation.gitWorktreePath || workspace.path }
}

function sameDocument(left: DeliveryDocumentRef | undefined, right: DeliveryDocumentRef): boolean {
  return left?.id === right.id && left.sha256 === right.sha256
}

function sameAcceptanceBasis(left: DeliveryAcceptanceBasis | undefined, right: DeliveryAcceptanceBasis): boolean {
  return sameDocument(left, right) && left?.patchSha256 === right.patchSha256 && left?.formalSha256 === right.formalSha256
}

function coversAcceptance(value: unknown, required: string[]): value is string[] {
  return Array.isArray(value) && required.length > 0 && value.length === required.length && required.every(id => value.includes(id))
}
function coversExact(value: string[], expected: string[]) { return Array.isArray(value) && value.length === expected.length && new Set(value).size === value.length && expected.every(id => value.includes(id)) }

function hasExecutionApproval(run: ComplexDeliveryRun, candidate: DeliveryCheckpointCandidate, ids: string[]) {
  const result = candidate.executionResult
  return candidate.review?.verdict === 'pass' && coversAcceptance(candidate.review.verifiedAcceptanceIds, ids)
    && result?.baselineCommit === run.source.commit && result.verification?.status === 'passed'
    && result.verification.snapshot === result.patchSha256
}

function ensureCheckpoint(run: ComplexDeliveryRun, stage: DeliveryCheckpoint): DeliveryCheckpointRecord {
  return run[stage] ??= { authorSessionId: randomUUID(), checkerSessionId: randomUUID(), candidates: [], decisions: [] }
}

function earlierStages(stage: DeliveryCheckpoint) {
  return DELIVERY_CHECKPOINTS.slice(0, DELIVERY_CHECKPOINTS.indexOf(stage))
}

function verifiedAcceptanceIds(stage: DeliveryCheckpoint, candidate: DeliveryCheckpointCandidate, markdown: string, prior?: ApprovedDocument): string[] {
  if (stage === 'plan' && !candidate.planOutline?.milestones.length) return []
  if (stage === 'tasks' && !candidate.taskOutline?.tasks.length) return []
  if (stage === 'execution' && !candidate.executionResult) return []
  const ids = candidate.acceptanceIds ?? (stage === 'analysis' ? legacyAcceptanceIds(markdown) : [])
  if (prior && (ids.length !== prior.acceptanceIds.length || ids.some((id, index) => id !== prior.acceptanceIds[index]))) return []
  return ids
}

function environmentBlockers(candidate: DeliveryCheckpointCandidate, language: RunDeliveryAnalysisInput['language']) {
  const notes = {
    zh: ['验证环境缺少可核对的隔离依据。', '确认隔离测试环境或本地夹具，并提供相应的配置依据。'],
    en: ['The verification environment lacks evidence of isolation.', 'Confirm an isolated environment or local fixture and provide the configuration evidence.'],
    ja: ['検証環境の隔離を確認できません。', '隔離された検証環境またはローカルのテスト環境を確認し、設定の根拠を示してください。'],
  }[language]
  const milestones = candidate.planOutline?.milestones ?? []
  const blockedIds = milestones.length ? milestones.filter(({ verification }) => verification.environment === 'unconfirmed'
    || (verification.effects.length && (verification.environment !== 'isolated' || !verification.evidenceIds.length))).map(item => item.id) : ['plan.md']
  return blockedIds.map(id => ({ kind: 'blocked' as const, detail: `${id} · ${notes[0]}`, resolution: notes[1] }))
}

export class ComplexDeliveryWorkflowService {
  private readonly submissions = new Map<string, Promise<ComplexDeliveryDetail>>()
  private readonly active = new Map<string, ActiveCheckpoint>()
  private readonly finalizing = new Set<string>()
  private readonly finalOperations = new Map<string, { conversationId?: string; controller: AbortController; done: Promise<void>; stage: 'acceptance' | 'integration' | 'merge' | 'contract'; queued?: boolean; attemptId?: string }>()
  private cancellationSequence = 0
  private readonly conversationCancellations = new Map<string, number>()
  private readonly runCancellations = new Map<string, number>()
  private readonly automatic = new Map<string, { stopped: boolean; conversationId?: string }>()

  private readonly conversationHandles = new Map<string, { abort: () => void }>()
  constructor(private readonly services: Pick<ApplicationServices, 'storage' | 'providerRegistry'> & { scheduler?: AgentOsScheduler }) {}

  async cancelConversation(conversationId: string, reason = '会话操作已停止此流程。'): Promise<void> {
    this.conversationCancellations.set(conversationId, ++this.cancellationSequence)
    for (const automatic of this.automatic.values()) if (automatic.conversationId === conversationId) automatic.stopped = true
    const running = [...this.active.entries()].filter(([, active]) => active.conversationId === conversationId)
    for (const [key, active] of running) {
      active.suppressFollowup = true
      const automatic = this.automatic.get(key)
      if (automatic) automatic.stopped = true
      if (!active.finishedExecution) active.controller.abort(new Error(reason))
    }
    const operations = [...this.finalOperations.values()].filter(operation => operation.conversationId === conversationId)
    for (const operation of operations) operation.controller.abort(new Error(reason))
    const cancelled = this.services.scheduler?.cancelTask(conversationId, 'delivery', reason)
    const settled = await Promise.allSettled([cancelled, ...running.map(([, active]) => active.done), ...operations.map(operation => operation.done)])
    if (settled[0].status === 'rejected') throw settled[0].reason
  }

  private releaseConversation(id: string) {
    if ([...this.active.values()].some(item => item.conversationId === id) || [...this.automatic.values()].some(item => item.conversationId === id) || [...this.finalOperations.values()].some(item => item.conversationId === id)) return
    if (activeRunRegistry.get('delivery', id) === this.conversationHandles.get(id)) activeRunRegistry.delete('delivery', id)
    this.conversationHandles.delete(id)
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.conversationHandles.keys()].map(id => this.cancelConversation(id, '应用退出，流程已停止。')))
  }

  private attachConversation(active: ActiveCheckpoint, run: ComplexDeliveryRun) {
    if ([...this.active.values()].some(item => item !== active && item.conversationId === run.sourceConversationId)) throw new Error('This chat already has a running delivery.')
    active.conversationId = run.sourceConversationId
    this.ownConversation(run.sourceConversationId)
  }

  private ownConversation(conversationId: string) {
    if (!this.conversationHandles.has(conversationId)) {
      if (activeRunRegistry.has('delivery', conversationId)) throw new Error('This chat already has a delivery owner.')
      const handle = { abort: () => { void this.cancelConversation(conversationId).catch(error => console.error('Failed to stop delivery:', error)) } }
      this.conversationHandles.set(conversationId, handle)
      activeRunRegistry.set('delivery', conversationId, handle)
    }
  }

  async history(workspaceId: string, runId: string, attemptId?: string, before?: number) {
    const run = await this.store.get(workspaceId, runId)
    if (!run) throw new Error('Delivery not found.')
    const key = this.key(workspaceId, runId)
    const activeIds = [this.active.get(key)?.attemptId, this.finalOperations.get(key)?.attemptId].filter((id): id is string => Boolean(id))
    return this.store.history(run).page(attemptId, before, activeIds)
  }

  private get store() { return this.services.storage.complexDeliveries }

  private key(workspaceId: string, runId: string) { return `${workspaceId}:${runId.toLowerCase()}` }

  status(workspaceId: string, runId: string, status: ComplexDeliveryStatus): ComplexDeliveryStatus {
    return isDeliveryCheckpointActive(status) && !this.active.has(this.key(workspaceId, runId))
      ? STATES[deliveryCheckpointForStatus(status)].interrupted : status
  }

  isAdvancing(workspaceId: string, runId: string) {
    return this.automatic.has(this.key(workspaceId, runId))
  }

  async submit(conversationId: string, input: SubmitComplexDeliveryInput): Promise<ComplexDeliveryDetail> {
    if (!input || !isUuid(input.requestId) || typeof input.title !== 'string' || typeof input.requirement !== 'string'
      || !['zh', 'en', 'ja'].includes(input.language)) throw new Error('Invalid delivery command request.')
    const scope = await complexDeliveryScope(this.services.storage, conversationId)
    const { collectDeliveryMaterials } = await import('./delivery-materials')
    const materials = await collectDeliveryMaterials(this.services.storage, conversationId, scope.workingPath, input)
    await complexDeliveryScope(this.services.storage, conversationId)
    if (materials.some(material => material.kind === 'image')) {
      const config = this.services.storage.config
      const provider = this.services.providerRegistry.get(config.get('activeProviderId'))
      const model = config.getActiveModel()
      if (!provider || !supportsImageInput(this.services.providerRegistry.getModelCapabilities(provider.id, model) ?? inferModelCapabilities(provider.type, model))) throw new Error('当前模型不支持图片，请先选择支持图片的模型；草稿和附件仍保留。')
    }
    const runId = uuidV5(input.requestId, scope.sourceConversationId)
    const key = this.key(scope.workspaceId, runId)
    const existing = this.submissions.get(key)
    if (existing) {
      const detail = await existing
      if (detail.title !== input.title.trim() || detail.requirement !== input.requirement || detail.intakeSha256 !== deliveryIntakeHash(materials)) throw new Error('This request identifier already belongs to another delivery submission.')
      return detail
    }
    const pending = (async () => {
      const run = await this.store.create(scope, { ...input, requestId: runId }, materials)
      const conversations = this.services.storage.conversations
      const messages = await conversations.getMessages(conversationId)
      const content = `/delivery ${run.requirement}`
      const previous = messages.find(message => message.id === input.requestId)
      if (previous && (previous.role !== 'user' || previous.content !== content)) throw new Error('The delivery command message identifier is already in use.')
      if (!previous) await conversations.addMessage(conversationId, { id: input.requestId, role: 'user', content, timestamp: run.createdAt,
        attachments: input.attachments, images: input.images?.map(({ dataUrl: _dataUrl, ...image }) => image), quotedMessage: input.quotedMessage, attachedSkillName: input.attachedSkillName })
      const receiptId = uuidV5(run.id, conversationId)
      if (!messages.some(message => message.id === receiptId)) {
        const receipt = {
          zh: `已创建复杂需求流程「${run.title}」。请在右侧“流程”查看进度、选择代码基线并处理待确认事项。流程 ID：${run.id}`,
          en: `Created delivery “${run.title}”. Open Workflow on the right to follow progress, choose a source baseline and handle pending decisions. Workflow ID: ${run.id}`,
          ja: `フロー「${run.title}」を作成しました。右側のフローで進行状況、コード基準と確認事項を確認してください。フロー ID: ${run.id}`,
        }[input.language]
        await conversations.addMessage(conversationId, { id: receiptId, role: 'assistant', content: receipt, timestamp: Date.now() })
      }
      if (run.status === 'awaiting-analysis' && (run.contract || !(run.source.preflight?.files.length && !run.source.confirmed)) && !this.isAdvancing(scope.workspaceId, run.id)) {
        if (run.contract) {
          if (run.contract.state === 'pending' && !this.finalizing.has(key)) {
            void this.runContract(scope.workspaceId, { runId: run.id, language: input.language }, 'normalization')
              .catch(error => console.error('Requirement normalization could not finish:', error))
          }
        } else await this.advance(scope.workspaceId, { runId: run.id, language: input.language })
      }
      const detail = await this.detail(scope.workspaceId, run.id)
      if (!detail) throw new Error('The delivery could not be found after submission.')
      return detail
    })().finally(() => this.submissions.delete(key))
    this.submissions.set(key, pending)
    return pending
  }

  async detail(workspaceId: string, runId: string): Promise<ComplexDeliveryDetail | null> {
    const run = await this.store.get(workspaceId, runId)
    if (!run) return null
    const { mergeRecord, ...delivery } = run
    const detail: ComplexDeliveryDetail = { ...delivery, status: this.status(workspaceId, runId, run.status),
      advancing: this.isAdvancing(workspaceId, runId), integrationCheck: undefined }
    const active = this.active.get(this.key(workspaceId, runId))
    if (active?.activity && isDeliveryCheckpointActive(detail.status)) detail.liveActivity = { ...active.activity, checkpoint: active.stage }
    const operation = this.finalOperations.get(this.key(workspaceId, runId))
    detail.queued = active?.queued ?? operation?.queued
    detail.finalizing = operation?.stage
    if (run.contract) {
      detail.contract = { ...run.contract }
      if (detail.contract.state === 'running' && !operation) detail.contract.state = 'interrupted'
    }
    if (mergeRecord) await this.addMergeDetail(run, mergeRecord, detail)
    const current = deliveryCheckpointForStatus(run.status)
    const live = isDeliveryCheckpointActive(detail.status)
    let prior: ApprovedDocument | undefined
    let priorStage: DeliveryCheckpoint | undefined
    for (const stage of [...earlierStages(current), current]) {
      const checkpoint = run[stage]
      const candidate = checkpoint?.candidates.at(-1)
      if (candidate && (candidate.materialsSha256 !== run.intakeSha256 || candidate.contractSha256 !== checkpointContractHash(run, stage))) {
        if (!live) detail.status = STATES[stage].blocked
        detail[stage] = { ...checkpoint!, error: '需求材料版本已变化，请从需求分析重新开始。' }
        return detail
      }
      if (!checkpoint || !candidate || (prior && !sameDocument(candidate.upstream, prior.ref))) {
        if (!live && (stage !== current || detail.status === STATES[stage].pass || detail.status === STATES[stage].decision)) {
          detail.status = priorStage ? STATES[priorStage].pass : STATES[stage].blocked
        }
        return detail
      }
      if (stage !== current && candidate.review?.verdict !== 'pass') {
        if (!live) detail.status = STATES[stage].blocked
        return detail
      }
      const markdown = await this.store.readDocument(run, stage, candidate).catch(() => undefined)
      if (markdown === undefined) {
        if (!live) detail.status = STATES[stage].blocked
        detail[stage] = { ...checkpoint, error: `The latest ${stage}.md is missing or changed. Retry that checkpoint to generate a new version.` }
        return detail
      }
      detail[DOCUMENT_FIELDS[stage]] = markdown
      if (stage === 'execution' && candidate.executionResult) {
        const artifact = await this.store.readExecutionPatch(run, candidate.id, candidate.executionResult.patchSha256).catch(() => undefined)
        if (!artifact) {
          if (!live) detail.status = STATES.execution.blocked
          detail.execution = { ...checkpoint, error: 'The execution patch is missing or changed. Retry execution to produce a verified patch.' }
          return detail
        }
        detail.patchPath = artifact.path
        detail.patchPreview = artifact.patch.toString('utf8', 0, 24_000)
      }
      const acceptanceIds = verifiedAcceptanceIds(stage, candidate, markdown, prior)
      if (candidate.review?.verdict === 'pass' && !acceptanceIds.length) {
        if (!live) detail.status = STATES[stage].blocked
        detail[stage] = { ...checkpoint, error: `The approved ${stage}.md has invalid acceptance IDs. Retry that checkpoint.` }
        return detail
      }
      prior = { ref: { id: candidate.id, sha256: candidate.sha256 }, markdown, acceptanceIds }
      priorStage = stage
    }
    if (detail.status === 'execution-passed') await this.addAcceptanceDetail(run, detail)
    return detail
  }

  private async addMergeDetail(run: ComplexDeliveryRun, record: DeliveryMergeReceipt, detail: ComplexDeliveryDetail) {
    const signal = AbortSignal.timeout(8000)
    if (!record.mergedAt && !await deliveryMergeReached(run.source, record, signal)) return
    detail.merged = true
    detail.mergeReceipt = record
    const key = this.key(run.workspaceId, run.id)
    if (record.mergedAt || this.active.has(key) || this.finalizing.has(key)) return
    const recovered = await this.finalize(run.workspaceId, run.id, current => this.confirmPublishedMerge(current, signal)).catch(() => undefined)
    if (recovered) detail.mergeReceipt = recovered
  }

  private async approvedExecution(run: ComplexDeliveryRun) {
    const candidate = run.execution?.candidates.at(-1)
    const result = candidate?.executionResult
    if (run.status !== 'execution-passed' || !candidate || !result?.verification) {
      throw new Error('Pass the execution checkpoint before submitting manual acceptance.')
    }
    const { analysis, tasks } = await this.approvedUpstream(run, 'execution')
    if (!analysis || !tasks || !sameDocument(candidate.upstream, tasks.ref)) throw new Error('Execution no longer matches the approved tasks.')
    const markdown = await this.store.readDocument(run, 'execution', candidate)
    const ids = verifiedAcceptanceIds('execution', candidate, markdown, tasks)
    const scenarios = deliveryAcceptanceScenarios(analysis.markdown)
    if (!hasExecutionApproval(run, candidate, ids) || !coversAcceptance(scenarios.map(item => item.id), ids)) {
      throw new Error('The approved execution is missing current verification or acceptance evidence.')
    }
    const artifact = await this.store.readExecutionPatch(run, candidate.id, result.patchSha256)
    await assertAcceptanceEvidence(this.store, run, result.verification, result.recipe!, result.patchSha256)
    const formalSha256 = await assertFormalEvidence(this.store, run)
    const basis = { id: candidate.id, sha256: candidate.sha256, patchSha256: result.patchSha256, ...(formalSha256 ? { formalSha256 } : {}) }
    const latestDecision = run.acceptanceDecisions?.at(-1)
    const decision = sameAcceptanceBasis(latestDecision?.basis, basis) ? latestDecision : undefined
    return { basis, scenarios, decision, artifact, result, tasks: tasks.tasks?.tasks ?? [], verification: result.verification }
  }

  private async addAcceptanceDetail(run: ComplexDeliveryRun, detail: ComplexDeliveryDetail) {
    try {
      const { basis, scenarios, decision, verification } = await this.approvedExecution(run)
      detail.manualAcceptance = { basis, scenarios, decision, verification }
      const check = run.integrationCheck
      if (decision?.verdict.outcome !== 'accepted' || !check || check.acceptanceId !== decision.id || check.branch !== run.source.branch) return
      detail.integrationCheck = check
      if (check.status === 'checking' && !this.finalizing.has(this.key(run.workspaceId, run.id))) {
        detail.integrationCheck = { ...check, status: 'interrupted' }
      }
      if (check.status === 'passed' && !detail.merged) {
        const target = await deliveryTargetCommit(run.source, check.branch, AbortSignal.timeout(8000)).catch(() => undefined)
        if (!target || target !== check.targetCommit) detail.integrationCheck = { ...check, status: 'stale' }
      }
    } catch (error) {
      if (run.contract) {
        detail.contract = { ...run.contract, phase: 'formal', state: 'blocked', error: deliveryIntegrationError(error) }
      } else {
        detail.status = 'execution-blocked'
        detail.execution = { ...run.execution!, error: deliveryIntegrationError(error) }
      }
    }
  }

  private async finalize<T>(workspaceId: string, runId: string, work: (run: ComplexDeliveryRun, signal: AbortSignal) => Promise<T>, stage: 'acceptance' | 'integration' | 'merge' | 'contract' = 'acceptance'): Promise<T> {
    if (typeof runId !== 'string') throw new Error('Invalid delivery identifier.')
    const key = this.key(workspaceId, runId)
    const existing = this.active.get(key)
    if (existing) {
      await existing.ready
      const saved = await this.store.get(workspaceId, runId)
      if (saved && !isDeliveryCheckpointActive(saved.status)) await existing.done
    }
    if (this.active.has(key) || this.finalizing.has(key)) throw new Error('This delivery already has an operation in progress.')
    this.finalizing.add(key)
    let finish!: () => void
    let sourceId: string | undefined
    let attempt: DeliveryAttempt | undefined
    let history: ReturnType<ComplexDeliveryStore['history']> | undefined
    let operationError: unknown
    let operationRun: ComplexDeliveryRun | undefined
    let workStopped = false
    const controller = new AbortController()
    const signal = controller.signal
    const cancellationSequence = this.cancellationSequence
    this.finalOperations.set(key, { controller, stage, done: new Promise<void>(resolve => { finish = resolve }) })
    try {
      const run = await this.store.get(workspaceId, runId)
      if (!run) throw new Error('Complex delivery not found in this project.')
      if ((this.conversationCancellations.get(run.sourceConversationId) ?? 0) > cancellationSequence) controller.abort(new Error('会话已停止此流程。'))
      signal.throwIfAborted()
      operationRun = run
      sourceId = run.sourceConversationId
      this.finalOperations.get(key)!.conversationId = sourceId
      if ([...this.active.values()].some(item => item.conversationId === sourceId) || [...this.finalOperations.entries()].some(([otherKey, item]) => otherKey !== key && item.conversationId === sourceId)) throw new Error('This chat already has a running delivery operation.')
      this.ownConversation(sourceId)
      await this.store.materials(run)
      history = this.store.history(run)
      attempt = await history.begin({ checkpoint: stage })
      this.finalOperations.get(key)!.attemptId = attempt.id
      signal.throwIfAborted()
      let result!: T, executed = false, failure: unknown
      const execute = async () => {
        const workSignal = AbortSignal.any([signal, AbortSignal.timeout((stage === 'contract' ? 20 : stage === 'merge' ? 3 : 6) * 60_000)])
        const operation = this.finalOperations.get(key)
        if (operation) operation.queued = false
        executed = true
        await history!.event(attempt!.id, { kind: 'running', at: Date.now() })
        try { workSignal.throwIfAborted(); result = await work(run, workSignal); return { status: workSignal.aborted ? 'cancelled' as const : 'completed' as const } }
        catch (error) { failure = error; return { status: workSignal.aborted ? 'cancelled' as const : 'failed' as const, retryable: false } }
        finally { workStopped = workSignal.aborted }
      }
      if (this.services.scheduler) {
        this.finalOperations.get(key)!.queued = true
        await history.event(attempt.id, { kind: 'queued', at: Date.now() })
        const stopQueued = () => { void this.services.scheduler!.cancelTask(run.sourceConversationId, 'delivery').catch(error => console.error('Failed to cancel queued delivery:', error)) }
        signal.addEventListener('abort', stopQueued, { once: true })
        try {
          await new Promise<void>((resolve, reject) => {
            void this.services.scheduler!.scheduleTask({ conversationId: run.sourceConversationId, kind: 'delivery', runtimeKind: 'delivery', workspaceId, signal,
              resourceKey: `workspace:${workspaceId}`, summary: `${run.title} · ${stage}`, maxAttempts: 1, run: execute,
              onSettled: () => resolve(),
            }).then(accepted => { if (!accepted) reject(signal.reason ?? new Error('This chat already has a queued or running task.')) }, reject)
          })
        } finally { signal.removeEventListener('abort', stopQueued) }
      } else await execute()
      if (failure) throw failure
      if (!executed) throw signal.reason ?? new Error('Delivery operation was cancelled before execution.')
      return result
    } catch (error) {
      operationError = error
      throw error
    } finally {
      if (attempt && history) {
        attempt.finishedAt = Date.now()
        attempt.status = signal.aborted || workStopped ? 'stopped' : operationError ? 'failed' : 'completed'
        if (operationError) attempt.error = redactSensitiveText(operationError instanceof Error ? operationError.message : String(operationError), 500)
        if (stage === 'integration' && operationRun?.integrationCheck?.error) {
          attempt.error = redactSensitiveText(operationRun.integrationCheck.error, 500)
          if (!signal.aborted && !workStopped) attempt.status = 'failed'
        }
        if (stage === 'contract' && operationRun?.contract) {
          attempt.summary = `${operationRun.contract.phase}: ${operationRun.contract.state}`
          attempt.error = operationRun.contract.error
          if (['blocked', 'failed'].includes(operationRun.contract.state)) attempt.status = 'failed'
        }
        if (stage === 'merge' && operationRun?.mergeRecord?.mergedAt) {
          attempt.status = 'completed'
          attempt.summary = `merge ${operationRun.mergeRecord.mergeCommit}`
        }
        await history.finish(attempt).catch(error => console.error('Failed to finish delivery history:', error))
      }
      this.finalOperations.delete(key)
      this.finalizing.delete(key)
      finish?.()
      if (sourceId) this.releaseConversation(sourceId)
    }
  }

  async submitAcceptance(workspaceId: string, input: DeliveryAcceptanceInput): Promise<void> {
    await this.finalize(workspaceId, input?.runId, async run => {
      const review = await this.approvedExecution(run)
      if (!sameAcceptanceBasis(input.basis, review.basis) || review.decision) throw new Error('This patch is no longer awaiting manual acceptance.')
      const request = input.verdict
      const decision: DeliveryAcceptanceDecision = { id: randomUUID(), basis: review.basis, decidedAt: Date.now(), verdict: request }
      if (request?.outcome === 'accepted') {
        const required = review.scenarios.map(item => item.id)
        if (!coversAcceptance(request.confirmedIds, required)) throw new Error('Confirm each approved acceptance scenario.')
        const unproved = run.contract?.formal?.obligations?.filter(item => item.policy === 'optional' && item.status === 'unproved').map(item => item.acceptanceId) ?? []
        if (!coversExact(request.acknowledgedUnprovedIds ?? [], unproved)) throw new Error('请明确确认仍未证明的可选性质，不能将部分完成视为全部证明通过。')
        decision.verdict = { outcome: 'accepted', confirmedIds: required, ...(unproved.length ? { acknowledgedUnprovedIds: unproved } : {}) }
      } else {
        if (!request || (request.outcome !== 'implementation' && request.outcome !== 'business')
          || typeof request.reason !== 'string' || !request.reason.trim() || request.reason.length > 12_000) {
          throw new Error('Choose where to return this patch and provide a reason.')
        }
        const reason = request.reason.trim()
        decision.verdict = { outcome: request.outcome, reason }
        if (request.outcome === 'implementation') {
          run.status = 'execution-needs-changes'
          run.execution!.progress = undefined
        } else {
          const analysis = ensureCheckpoint(run, 'analysis')
          analysis.decisions.push({ candidateId: review.basis.id, text: reason, from: 'execution' })
          if (run.contract) {
            run.contract.answers.push({ id: randomUUID(), questionId: 'revision', text: reason, candidate: run.contract.confirmedRequirement!, scope: { ruleIds: run.contract.requirement!.data.rules.map(item => item.id), acceptanceIds: run.contract.requirement!.data.acceptance.map(item => item.id) } })
            run.contract.confirmedRequirement = undefined
            run.contract.specification = undefined; run.contract.dsl = undefined; run.contract.formal = undefined
            run.contract.acceptanceSuite = undefined
            run.contract.phase = 'normalization'; run.contract.state = 'pending'; run.contract.error = undefined
            run.status = 'awaiting-analysis'
          } else run.status = 'analysis-needs-changes'
        }
      }
      const history = run.acceptanceDecisions ??= []
      history.push(decision)
      run.integrationCheck = undefined
      await this.store.saveCheckpoint(run)
    })
  }

  private async acceptedPatch(run: ComplexDeliveryRun, acceptanceId: string) {
    const approved = await this.approvedExecution(run)
    const { decision } = approved
    if (!decision || decision.id !== acceptanceId || decision.verdict.outcome !== 'accepted'
      || !coversAcceptance(decision.verdict.confirmedIds, approved.scenarios.map(item => item.id))) {
      throw new Error('Accept the current patch before continuing the delivery.')
    }
    return approved
  }

  private async confirmPublishedMerge(run: ComplexDeliveryRun, signal: AbortSignal) {
    const record = run.mergeRecord
    if (!record || record.mergedAt) return record
    if (!await deliveryMergeReached(run.source, record, signal)) return undefined
    record.mergedAt = Date.now()
    await this.store.saveCheckpoint(run)
    return record
  }

  async checkIntegration(workspaceId: string, runId: string, acceptanceId: string): Promise<void> {
    await this.finalize(workspaceId, runId, async (run, signal) => {
      if (await this.confirmPublishedMerge(run, AbortSignal.timeout(8000))) throw new Error('This delivery has already been merged.')
      const approved = await this.acceptedPatch(run, acceptanceId)
      const branch = run.source.branch
      if (!branch) throw new Error('The delivery was registered from a detached commit. A named local target branch is required.')
      const recipe = approved.result.recipe
      validateDeliveryVerification(recipe)
      if (!recipe || (!recipe.isolated && approved.tasks.some(task => task.verification.effects.length))) {
        throw new Error('The approved patch is missing an executable test recipe for the required environment.')
      }
      const check = { acceptanceId, branch, status: 'checking' } as const
      run.integrationCheck = check
      await this.store.saveCheckpoint(run)
      try {
        run.integrationCheck = await checkDeliveryIntegration(run.source, check, approved.result, approved.artifact.patch, recipe, signal, run.contract ? async (tree, treeHash, targetCommit) =>
          runDeliveryFormal(this.store, run, run.contract!.dsl!.data, signal, { tree, treeHash, targetCommit }) : undefined,
          await acceptanceSuiteFor(this.store, run, recipe))
        const unresolved = run.integrationCheck.formalReport?.obligations?.filter(item => item.policy === 'optional' && item.status === 'unproved').map(item => item.acceptanceId) ?? []
        const acknowledged = approved.decision?.verdict.outcome === 'accepted' ? approved.decision.verdict.acknowledgedUnprovedIds ?? [] : []
        if (unresolved.some(id => !acknowledged.includes(id))) run.integrationCheck = { ...run.integrationCheck, status: 'blocked', error: '最终代码树出现尚未确认的未证明性质，请修复接入或重新核对验收。' }
        await this.approvedExecution(run)
      } catch (error) {
        run.integrationCheck = { ...check, status: signal.aborted ? 'interrupted' : 'blocked', error: deliveryIntegrationError(error) }
      }
      await this.store.saveCheckpoint(run)
    }, 'integration')
  }

  async merge(workspaceId: string, input: DeliveryMergeInput): Promise<DeliveryMergeReceipt> {
    return this.finalize(workspaceId, input?.runId, async (run, signal) => {
      const matches = (record: DeliveryMergeReceipt) => record.acceptanceId === input.acceptanceId
        && record.targetCommit === input.targetCommit && record.appliedPatchSha256 === input.appliedPatchSha256
      const merged = await this.confirmPublishedMerge(run, signal)
      if (merged) {
        if (!matches(merged)) throw new Error('This delivery has already been merged with a different check.')
        return merged
      }
      const approved = await this.acceptedPatch(run, input.acceptanceId)
      const check = run.integrationCheck
      if (!check || check.status !== 'passed' || !check.targetCommit || !check.appliedPatchSha256
        || check.branch !== run.source.branch || check.acceptanceId !== input.acceptanceId || check.targetCommit !== input.targetCommit
        || check.appliedPatchSha256 !== input.appliedPatchSha256 || check.verification?.status !== 'passed'
        || check.verification.snapshot !== check.appliedPatchSha256) {
        throw new Error('Run a successful pre-merge check for the current patch and target.')
      }
      if (await deliveryTargetCommit(run.source, check.branch, signal) !== check.targetCommit) {
        throw new Error('The target branch changed. Run the pre-merge check again.')
      }
      await assertAcceptanceEvidence(this.store, run, check.verification!, approved.result.recipe!, check.appliedPatchSha256)
      if (run.contract) {
        if (!check.formalReport || !check.appliedTree) throw new Error('最终集成代码树缺少形式化验证证据。')
        await assertFormalEvidence(this.store, run, check.formalReport, { tree: check.appliedTree, targetCommit: check.targetCommit })
        const acknowledged = approved.decision?.verdict.outcome === 'accepted' ? approved.decision.verdict.acknowledgedUnprovedIds ?? [] : []
        if (check.formalReport.obligations?.some(item => item.policy === 'optional' && item.status === 'unproved' && !acknowledged.includes(item.acceptanceId))) throw new Error('最终代码树含有未经人工确认的未证明性质。')
      }
      const saved = run.mergeRecord
      const recovery = Boolean(saved && matches(saved) && sameAcceptanceBasis(saved.basis, approved.basis))
      let record: DeliveryMergeReceipt
      if (saved && recovery) {
        record = saved
      } else {
        record = await prepareDeliveryMerge(run.source, { acceptanceId: check.acceptanceId, basis: approved.basis, branch: check.branch,
          targetCommit: check.targetCommit, appliedPatchSha256: check.appliedPatchSha256, verification: check.verification, formalSha256: check.formalSha256, requestedAt: Date.now() },
        approved.artifact.patch, check.appliedTree, signal)
        run.mergeRecord = record
        await this.store.saveCheckpoint(run)
      }
      await this.acceptedPatch(run, input.acceptanceId)
      if (run.contract && check.formalReport && check.appliedTree) await assertFormalEvidence(this.store, run, check.formalReport, { tree: check.appliedTree, targetCommit: check.targetCommit })
      await publishDeliveryMerge(run.source, record, recovery, signal).catch(async error => {
        if (!await deliveryMergeReached(run.source, record, AbortSignal.timeout(8000))) throw error
      })
      record.mergedAt = Date.now()
      await this.store.saveCheckpoint(run)
      return record
    }, 'merge')
  }

  cancel(workspaceId: string, runId: string, stage: DeliveryCheckpoint = 'analysis'): void {
    if (typeof runId !== 'string') return
    const current = this.active.get(this.key(workspaceId, runId))
    if (current?.stage === stage) {
      current.suppressFollowup = true
      const automation = this.automatic.get(this.key(workspaceId, runId))
      if (automation) automation.stopped = true
      current.controller.abort(new Error('用户停止了此流程。'))
      if (current.queued && current.conversationId) void this.services.scheduler?.cancelTask(current.conversationId, 'delivery').catch(error => console.error('Failed to cancel queued delivery:', error))
    }
  }

  async cancelRun(workspaceId: string, runId: string): Promise<void> {
    const key = this.key(workspaceId, runId)
    this.runCancellations.set(key, ++this.cancellationSequence)
    const active = this.active.get(key)
    const operation = this.finalOperations.get(key)
    const automatic = this.automatic.get(key)
    if (automatic) automatic.stopped = true
    if (active) active.suppressFollowup = true
    if (active && !active.finishedExecution) active.controller.abort(new Error('用户停止了此流程。'))
    operation?.controller.abort(new Error('用户停止了此流程。'))
    const id = active?.conversationId ?? operation?.conversationId
    if (id) await this.services.scheduler?.cancelTask(id, 'delivery')
    await Promise.allSettled([active?.done, operation?.done])
  }

  private async contractContext(run: ComplexDeliveryRun, implementation = false) {
    if (!run.contract) return {}
    const contract = run.contract
    const ref = contract.requirement
    if (!ref || contract.confirmedRequirement?.id !== ref.id || contract.confirmedRequirement.sha256 !== ref.sha256) {
      throw new Error('请先在流程中完成需求标准化、澄清并确认发布。')
    }
    const requirement = await readContractPublication(this.store, run, ref, contractBasis(run, 'normalization'))
    assertRequirementReady(requirement)
    const normalizedRequirement = requirementMarkdown(requirement)
    if (!implementation) return { confirmedRequirement: requirement, normalizedRequirement }
    const specification = await readContractPublication(this.store, run, contract.specification, contractBasis(run, 'specification'))
    const businessDsl = await readContractPublication(this.store, run, contract.dsl, contractBasis(run, 'dsl'))
    return { confirmedRequirement: requirement, normalizedRequirement, specification, businessDsl }
  }

  private async runContract(workspaceId: string, input: RunDeliveryAnalysisInput, phase: 'normalization' | 'specification' | 'dsl' | 'acceptance-tests' | 'formal') {
    await this.finalize(workspaceId, input.runId, async (run, signal) => {
      const contract = run.contract
      if (!contract) throw new Error('历史流程保留原有协议，请为新需求创建新流程。')
      if (run.mergeRecord) throw new Error('已合并流程不能修改需求或证明。')
      const action = input.contractAction
        if (action && !['answer', 'publish', 'retry', 'formal', 'revise', 'repair-formal'].includes(action.kind)) throw new Error('Unknown contract action.')
      contract.error = undefined
        if (action?.kind === 'repair-formal') {
          const report = contract.formal, candidate = run.execution?.candidates.at(-1), result = candidate?.executionResult
          if (run.status !== 'execution-passed' || !candidate || !result || !report || !['blocked', 'partial'].includes(report.status)
            || action.basis.id !== report.id || action.basis.sha256 !== report.sha256 || report.basisSha256 !== contractBasis(run, 'formal')) throw new Error('形式化结果已变化，请重新读取当前修复依据。')
          await this.contractContext(run, true)
          await this.store.readExecutionPatch(run, candidate.id, result.patchSha256)
          ;(run.acceptanceDecisions ??= []).push({ id: randomUUID(), decidedAt: Date.now(), basis: { id: candidate.id, sha256: candidate.sha256, patchSha256: result.patchSha256, formalSha256: report.sha256 },
            verdict: { outcome: 'implementation', reason: `根据形式化/业务接入结果返回执行修复：${report.error ?? report.properties.filter(item => item.status !== 'proved').map(item => `${item.id}: ${item.detail}`).join('; ')}`.slice(0, 12000) } })
          run.status = 'execution-needs-changes'; run.integrationCheck = undefined; run.execution!.progress = undefined
          contract.formal = undefined; contract.phase = 'dsl'; contract.state = 'completed'
          await this.store.saveCheckpoint(run)
          return
        }
      if (action?.kind === 'revise') {
        const published = contract.confirmedRequirement
        if (!published || action.basis?.id !== published.id || action.basis.sha256 !== published.sha256 || typeof action.text !== 'string' || !action.text.trim() || action.text.length > 12000) throw new Error('请基于当前发布需求提交明确的补充或修订。')
        await this.contractContext(run)
        contract.answers.push({ id: randomUUID(), questionId: 'revision', text: action.text.trim(), candidate: action.basis, scope: { ruleIds: contract.requirement!.data.rules.map(item => item.id), acceptanceIds: contract.requirement!.data.acceptance.map(item => item.id) } })
        contract.confirmedRequirement = undefined
        contract.specification = undefined; contract.dsl = undefined; contract.formal = undefined
        contract.acceptanceSuite = undefined
        run.status = 'awaiting-analysis'; run.integrationCheck = undefined
        phase = 'normalization'
      }
      if (action?.kind === 'answer' || action?.kind === 'publish') {
        const current = contract.requirement
        if (!current || action.basis?.id !== current.id || action.basis.sha256 !== current.sha256) throw new Error('需求版本已变化，请重新读取当前问题。')
        const requirement = await readContractPublication(this.store, run, current, contractBasis(run, 'normalization'), action.kind === 'answer')
        if (contract.confirmedRequirement) throw new Error('已发布需求不能被旧回答覆盖。请创建需求修订。')
        if (action.kind === 'publish') {
          assertRequirementReady(requirement)
          if (contract.version === 2 && !coversExact(action.reviewedChangeKeys ?? [], current.changes?.map(change => change.key) ?? [])) throw new Error('请逐项核对本轮规则、验收和验证策略的变更后再发布。')
          contract.confirmedRequirement = { id: current.id, sha256: current.sha256 }
          contract.state = 'completed'
          await this.store.saveCheckpoint(run)
          return
        }
        const pending = requirement.questions.slice().sort((a, b) => Number(b.blocking) - Number(a.blocking)).slice(0, 3)
        if (!Array.isArray(action.answers) || !action.answers.length || action.answers.length > 3
          || new Set(action.answers.map(answer => answer.questionId)).size !== action.answers.length) throw new Error('每轮提交一至三个不同问题的回答。')
        for (const answer of action.answers) {
          if (!pending.some(question => question.id === answer.questionId) || typeof answer.text !== 'string' || !answer.text.trim() || answer.text.length > 12000) throw new Error('请回答当前批次的问题，业务决定不能为空。')
          if (pending.find(question => question.id === answer.questionId)?.blocking && /^(按默认|默认|先出终稿|随便|use defaults?|finalize|default)[。.!！]?$/i.test(answer.text.trim())) throw new Error('阻断业务规则不能按未说明的默认值确认，请选择明确选项或填写具体规则。')
        }
        contract.answers.push(...action.answers.map(answer => {
          const ruleIds = pending.find(question => question.id === answer.questionId)!.ruleIds
          return { id: randomUUID(), questionId: answer.questionId, text: answer.text.trim(), candidate: action.basis,
            scope: { ruleIds, acceptanceIds: requirement.acceptance.filter(item => item.ruleIds.some(id => ruleIds.includes(id))).map(item => item.id) } }
        }))
        contract.specification = undefined; contract.dsl = undefined; contract.formal = undefined
        contract.acceptanceSuite = undefined
      }
      if (phase !== 'normalization') await this.contractContext(run, phase === 'formal')
      if (phase === 'specification' || phase === 'dsl') {
        if (run.status !== 'solution-passed') throw new Error('先通过技术方案复核，再发布 Spec 和 DSL。')
        await this.approvedUpstream(run, 'plan')
      }
      if (phase === 'formal' && run.status !== 'execution-passed') throw new Error('请先完成项目测试和执行复核。')
      if (phase === 'acceptance-tests') {
        if (!input.verification) throw new Error('先选择项目测试入口，再冻结独立验收用例。')
        await this.approvedUpstream(run, 'execution')
      }
      if (phase === 'normalization' && contract.confirmedRequirement) throw new Error('已发布需求请通过补充或修订入口重新标准化。')
      contract.phase = phase; contract.state = 'running'
      await this.store.saveCheckpoint(run)
      try {
        if (phase === 'formal') {
          contract.formal = await runDeliveryFormal(this.store, run, contract.dsl!.data, signal)
          contract.state = contract.formal.status === 'blocked' ? 'blocked' : 'completed'
          contract.error = contract.formal.error
        } else {
          const { config } = this.services.storage
          const model = config.getActiveModel(), provider = this.services.providerRegistry.get(config.get('activeProviderId'))
          if (!model || !provider) throw new Error('请选择可用的模型连接。')
          const capabilities = this.services.providerRegistry.getModelCapabilities(provider.id, model) ?? inferModelCapabilities(provider.type, model)
          const outputBudget = resolveModelOutputBudget(capabilities, undefined, false)
          const materials = await this.store.materials(run)
          if (materials?.images.length && !supportsImageInput(capabilities)) throw new Error('当前模型无法读取此需求的图片材料。')
          const source = new DeliverySource(run.source, signal, phase === 'normalization')
          if (phase !== 'normalization') await source.ready()
          const agents = new DeliveryCheckpointAgents(provider, model, getModelInputBudgetTokens(model, capabilities.contextWindowTokens, outputBudget),
            outputBudget, source, signal, input.language, undefined, undefined, materials)
          const upstream = phase === 'normalization' ? {} : { approved: await this.approvedUpstream(run, phase === 'acceptance-tests' ? 'execution' : 'plan'), specification: contract.specification?.data }
          const subject = phase === 'acceptance-tests' ? input.verification : undefined
          const basis = contractBasis(run, phase, subject)
          const outcome = await generateDeliveryContract(agents, run, phase, materials, upstream, input.verification)
          signal.throwIfAborted()
          if (contractBasis(run, phase, subject) !== basis) throw new Error('验证过程中输入版本发生变化。')
          const changes = phase === 'normalization' && contract.version === 2 ? requirementChanges(contract.requirement?.data, outcome.data as NormalizedRequirement, contract.answers, contract.requirement?.answerIds) : undefined
          const publication = await writeContractPublication(this.store, run, basis, outcome.data, outcome.review, changes)
          if (phase === 'normalization') contract.requirement = publication as typeof contract.requirement
          else if (phase === 'specification') contract.specification = publication as typeof contract.specification
          else if (phase === 'acceptance-tests') contract.acceptanceSuite = publication as typeof contract.acceptanceSuite
          else contract.dsl = publication as typeof contract.dsl
          contract.state = outcome.review.verdict !== 'pass' ? 'blocked' : phase === 'normalization'
            ? (publication.data as NormalizedRequirement).questions.length ? 'awaiting-answers' : 'awaiting-confirmation' : 'completed'
          if (outcome.review.verdict !== 'pass') contract.error = outcome.review.summary
        }
        await this.store.saveCheckpoint(run)
      } catch (error) {
        contract.state = signal.aborted ? 'stopped' : 'failed'
        contract.error = deliveryIntegrationError(error)
        await this.store.saveCheckpoint(run)
        throw error
      }
    }, 'contract')
  }

  async advance(workspaceId: string, input: RunDeliveryAnalysisInput): Promise<void> {
    const currentRun = await this.store.get(workspaceId, input.runId)
    if (currentRun?.contract) {
      const contract = currentRun.contract
      if (input.decision) {
        const stage = deliveryCheckpointForStatus(currentRun.status)
        const candidate = currentRun[stage]?.candidates.at(-1)
        if (!currentRun.status.endsWith('-needs-decision') || candidate?.id !== input.decision.candidateId || !contract.confirmedRequirement) throw new Error('业务决定不再匹配当前候选。')
        await this.runContract(workspaceId, { runId: input.runId, language: input.language, contractAction: { kind: 'revise', basis: contract.confirmedRequirement, text: input.decision.text } }, 'normalization')
        return
      }
      if (input.contractAction || !contract.confirmedRequirement) {
        if (!input.contractAction && ['awaiting-answers', 'awaiting-confirmation'].includes(contract.state)) return
        if (!input.contractAction && this.finalizing.has(this.key(workspaceId, input.runId))) return
        await this.runContract(workspaceId, input, input.contractAction?.kind === 'formal' || currentRun.status === 'execution-passed' ? 'formal' : contract.confirmedRequirement ? contract.phase : 'normalization')
        if (input.contractAction?.kind !== 'publish') return
      }
      const refreshed = (await this.store.get(workspaceId, input.runId))!
      if (refreshed.status === 'solution-passed' && (!refreshed.contract!.specification || refreshed.contract!.specification.review.verdict !== 'pass')) {
        await this.runContract(workspaceId, input, 'specification')
      }
      const specRun = (await this.store.get(workspaceId, input.runId))!
      if (specRun.status === 'solution-passed' && specRun.contract!.specification?.review.verdict === 'pass'
        && (!specRun.contract!.dsl || specRun.contract!.dsl.review.verdict !== 'pass')) await this.runContract(workspaceId, input, 'dsl')
      if (specRun.status === 'execution-passed') { await this.runContract(workspaceId, input, 'formal'); return }
    }

    if (!input || typeof input.runId !== 'string') throw new Error('Invalid delivery request.')
    const key = this.key(workspaceId, input.runId)
    if (this.automatic.has(key) || this.active.has(key)) throw new Error('This delivery is already running a checkpoint.')
    const automation: { stopped: boolean; conversationId?: string } = { stopped: false }
    this.automatic.set(key, automation)
    let background = false
    try {
      const run = await this.detail(workspaceId, input.runId)
      if (!run) throw new Error('Complex delivery not found in this project.')
      automation.conversationId = run.sourceConversationId
      if (input.sourceChoice?.mode === 'refresh') {
        await this.store.confirmSource(run, input.sourceChoice)
        return
      }
      if (run.merged || run.status === 'execution-passed') return
      const current = deliveryCheckpointForStatus(run.status)
      const next = run.status === STATES[current].pass ? DELIVERY_CHECKPOINTS[DELIVERY_CHECKPOINTS.indexOf(current) + 1] : current
      if (!next || (next === 'execution' && !input.decision && !input.verification)) return
      await this.start(workspaceId, input, next)
      background = true
      void (async () => {
        await this.active.get(key)?.done
        while (!automation.stopped) {
          const saved = await this.store.get(workspaceId, input.runId)
          if (automation.stopped || !saved) return
          const following = { 'analysis-passed': 'solution', 'solution-passed': 'plan', 'plan-passed': 'tasks' } as const
          const stage = saved.status in following ? following[saved.status as keyof typeof following] : undefined
          if (!stage) {
            if (saved.contract && saved.status === 'execution-passed') await this.runContract(workspaceId, { runId: input.runId, language: input.language }, 'formal')
            return
          }
          if (saved.contract && stage === 'plan') {
            await this.runContract(workspaceId, { runId: input.runId, language: input.language }, 'specification')
            if (automation.stopped) return
            const contracted = await this.store.get(workspaceId, input.runId)
            if (contracted?.contract?.specification?.review.verdict !== 'pass') return
            await this.runContract(workspaceId, { runId: input.runId, language: input.language }, 'dsl')
            if (automation.stopped) return
            const dsl = await this.store.get(workspaceId, input.runId)
            if (dsl?.contract?.dsl?.review.verdict !== 'pass') return
          }
          await this.start(workspaceId, { runId: input.runId, language: input.language }, stage)
          await this.active.get(key)?.done
        }
      })().catch(error => console.error('Failed to continue complex delivery:', error)).finally(() => {
        this.automatic.delete(key)
        if (automation.conversationId) this.releaseConversation(automation.conversationId)
      })
    } finally {
      if (!background) {
        this.automatic.delete(key)
        if (automation.conversationId) this.releaseConversation(automation.conversationId)
      }
    }
  }

  async start(workspaceId: string, input: RunDeliveryAnalysisInput, stage: DeliveryCheckpoint = 'analysis'): Promise<void> {
    if (!input || typeof input.runId !== 'string' || !['zh', 'en', 'ja'].includes(input.language)) throw new Error('Invalid delivery checkpoint request.')
    if (stage === 'execution') validateDeliveryVerification(input.verification)
    const key = this.key(workspaceId, input.runId)
    const startingSequence = this.cancellationSequence
    let startingConversationId: string | undefined
    if (this.finalizing.has(key)) throw new Error('This delivery already has an operation in progress.')
    const existing = this.active.get(key)
    if (stage === 'execution' && !existing) {
      const run = await this.store.get(workspaceId, input.runId)
      startingConversationId = run?.sourceConversationId
      if (run?.contract?.version === 2) {
        await this.contractContext(run, true)
        input = { ...input, verification: input.verification ?? run.execution?.candidates.at(-1)?.executionResult?.recipe }
        if (!input.verification) throw new Error('先选择项目测试入口。')
        if (!run.contract.acceptanceSuite || run.contract.acceptanceSuite.basisSha256 !== contractBasis(run, 'acceptance-tests', input.verification)) await this.runContract(workspaceId, input, 'acceptance-tests')
        await acceptanceSuiteFor(this.store, (await this.store.get(workspaceId, input.runId))!, input.verification)
      }
    }
    if (existing) {
      await existing.ready
      const saved = await this.store.get(workspaceId, input.runId)
      if (saved && !isDeliveryCheckpointActive(saved.status)) {
        await existing.done
        return this.start(workspaceId, input, stage)
      }
      if (input.decision || input.verification || existing.stage !== stage) throw new Error('This delivery is already running a checkpoint.')
      return
    }
    if ((this.runCancellations.get(key) ?? 0) > startingSequence || (startingConversationId && (this.conversationCancellations.get(startingConversationId) ?? 0) > startingSequence)
      || this.automatic.get(key)?.stopped) throw new Error('流程已停止，未启动代码实现。')
    const controller = new AbortController()
    const signal = controller.signal
    const active: ActiveCheckpoint = { controller, stage, ready: undefined! }
    this.active.set(key, active)
    const ready = this.prepare(workspaceId, input, stage, run => this.attachConversation(active, run))
    active.ready = ready
    let preparedRun: PreparedCheckpoint | undefined
    let attempt: DeliveryAttempt | undefined
    let history: ReturnType<ComplexDeliveryStore['history']> | undefined
    const onAbort = () => { if (active.queued && active.conversationId) void this.services.scheduler?.cancelTask(active.conversationId, 'delivery').catch(error => console.error('Failed to cancel queued delivery:', error)) }
    signal.addEventListener('abort', onAbort, { once: true })
    active.done = ready.then(async prepared => {
      preparedRun = prepared
      active.stage = prepared.stage
      history = this.store.history(prepared.run)
      attempt = await history.begin({ checkpoint: prepared.stage, recovery: prepared.recovery, previousError: prepared.previousError })
      active.attemptId = attempt.id
      const record = async (event: DeliveryHistoryEvent) => { await history!.event(attempt!.id, event) }
      const execute = async () => {
        const executionSignal = AbortSignal.any([signal, AbortSignal.timeout((prepared.stage === 'execution' ? 45 : 8) * 60_000)])
        active.queued = false
        await record({ kind: 'running', at: Date.now() })
        await this.execute(prepared, input.language, executionSignal, async activity => {
          active.activity = activity
          const event = activity?.events.at(-1)
          if (activity && event) await record({ ...event, role: activity.role, request: activity.request, sourceCitations: activity.sourceCitations, savedSections: activity.savedSections })
        }, record)
        active.finishedExecution = true
        return { status: prepared.run.status.endsWith('-stopped') ? 'cancelled' as const : prepared.run.status.endsWith('-failed') || prepared.run.status.endsWith('-blocked') ? 'failed' as const : 'completed' as const, retryable: false }
      }
      signal.throwIfAborted()
      if (!this.services.scheduler) { await execute(); return }
      active.queued = true
      await record({ kind: 'queued', at: Date.now() })
      await new Promise<void>((resolve, reject) => {
        void this.services.scheduler!.scheduleTask({ conversationId: prepared.run.sourceConversationId, kind: 'delivery', runtimeKind: 'delivery',
          workspaceId, signal, resourceKey: `workspace:${workspaceId}`, summary: `${prepared.run.title} · ${prepared.stage}`, maxAttempts: 1,
          run: async () => execute(),
          onUpdate: async update => {
            if (update.state === 'cancelled' && active.queued) {
              prepared.run.status = STATES[prepared.stage].stopped
              prepared.checkpoint.error = redactSensitiveText(String(signal.reason?.message ?? '流程在执行前被停止。'), 500)
              await this.store.saveCheckpoint(prepared.run)
            }
          },
          onSettled: () => resolve(),
        }).then(accepted => { if (!accepted) reject(signal.reason ?? new Error('This chat already has a queued or running task.')) }, reject)
      })
    }).catch(async error => {
      if (preparedRun) {
        preparedRun.run.status = signal.aborted ? STATES[preparedRun.stage].stopped : STATES[preparedRun.stage].failed
        preparedRun.checkpoint.error = redactSensitiveText(error instanceof Error ? error.message : 'Delivery failed.', 500)
        await this.store.saveCheckpoint(preparedRun.run)
      }
      // Preparation errors reach IPC. Unexpected persistence failures reach the app log.
      if (!signal.aborted) void ready.then(() => console.error('Failed to persist delivery checkpoint status:', error)).catch(() => undefined)
    }).finally(async () => {
      signal.removeEventListener('abort', onAbort)
      if (preparedRun && attempt && history) {
        const outcome = preparedRun.run.status
        attempt.outcome = outcome
        attempt.status = outcome.endsWith('-stopped') ? 'stopped' : outcome.endsWith('-failed') ? 'failed' : 'completed'
        attempt.finishedAt = Date.now()
        attempt.error = preparedRun.checkpoint.error
        attempt.candidateId = preparedRun.checkpoint.candidates.at(-1)?.id
        const summary = preparedRun.checkpoint.candidates.at(-1)?.review?.summary
        if (summary) attempt.summary = redactSensitiveText(summary, 4000)
        // Cleanup ownership even if the final header cannot be persisted.
        await history.finish(attempt).catch(error => console.error('Failed to finish delivery history:', error))
      }
      this.active.delete(key)
      const id = active.conversationId
      if (preparedRun?.run.contract && preparedRun.stage === 'execution' && preparedRun.run.status === 'execution-passed'
        && !signal.aborted && !active.suppressFollowup && !this.automatic.has(key)) {
        void this.runContract(workspaceId, { runId: input.runId, language: input.language }, 'formal')
          .catch(error => console.error('Formal checkpoint could not finish:', error))
      }
      if (id) this.releaseConversation(id)
    })
    void active.done.catch(error => console.error('Delivery lifecycle persistence failed:', error))
    await ready
  }

  private async approvedUpstream(run: ComplexDeliveryRun, stage: DeliveryCheckpoint) {
    if (run.contract && stage !== 'analysis') await this.contractContext(run, ['tasks', 'execution'].includes(stage))
    const upstream: PreparedCheckpoint['upstream'] = {}
    let prior: ApprovedDocument | undefined
    for (const required of earlierStages(stage)) {
      const candidate = run[required]?.candidates.at(-1)
      if (candidate && (candidate.materialsSha256 !== run.intakeSha256 || candidate.contractSha256 !== checkpointContractHash(run, required))) throw new Error('需求材料版本已变化，请重新通过需求分析。')
      const pending = DELIVERY_CHECKPOINTS.indexOf(deliveryCheckpointForStatus(run.status)) <= DELIVERY_CHECKPOINTS.indexOf(required)
        && run.status !== STATES[required].pass
      if (pending || candidate?.review?.verdict !== 'pass' || (prior && !sameDocument(candidate.upstream, prior.ref))) {
        throw new Error(`Pass the ${required} checkpoint before starting ${stage}.`)
      }
      const markdown = await this.store.readDocument(run, required, candidate).catch(() => {
        throw new Error(`The approved ${required} document is missing or changed. Run that checkpoint again.`)
      })
      const acceptanceIds = verifiedAcceptanceIds(required, candidate, markdown, prior)
      if (!acceptanceIds.length) throw new Error(`The approved ${required} has invalid acceptance IDs. Run that checkpoint again.`)
      prior = { ref: { id: candidate.id, sha256: candidate.sha256 }, markdown, acceptanceIds, outline: candidate.planOutline, tasks: candidate.taskOutline }
      upstream[required] = prior
    }
    return upstream
  }

  private async prepare(workspaceId: string, input: RunDeliveryAnalysisInput, stage: DeliveryCheckpoint, onRun?: (run: ComplexDeliveryRun) => void): Promise<PreparedCheckpoint> {
    const run = await this.store.get(workspaceId, input.runId)
    if (!run) throw new Error('Complex delivery not found in this project.')
    if (this.services.storage.conversations && !await this.services.storage.conversations.getConversation(run.sourceConversationId)) throw new Error('来源会话已删除，不能启动流程。')
    onRun?.(run)
    if (run.contract) await this.contractContext(run, ['plan', 'tasks', 'execution'].includes(stage))
    await this.store.confirmSource(run, input.sourceChoice)
    if (await this.confirmPublishedMerge(run, AbortSignal.timeout(8000))) throw new Error('This delivery has already been merged.')
    const upstream = await this.approvedUpstream(run, stage)
    const priorStage = earlierStages(stage).at(-1)
    const prior = priorStage ? upstream[priorStage] : undefined
    const checkpoint = ensureCheckpoint(run, stage)
    const previousError = checkpoint.error ? redactSensitiveText(checkpoint.error, 500) : undefined
    const latest = checkpoint.candidates.at(-1)
    let document = latest && (!prior || sameDocument(latest.upstream, prior.ref))
      ? await this.store.readDocument(run, stage, latest).catch(() => undefined) : undefined
    if (stage === 'execution' && latest?.executionResult && document !== undefined) {
      const artifact = await this.store.readExecutionPatch(run, latest.id, latest.executionResult.patchSha256).catch(() => undefined)
      if (!artifact) {
        document = undefined
        if (checkpoint.progress?.attemptId === latest.id) checkpoint.progress = undefined
      }
    }
    const valid = latest && document !== undefined && latest.materialsSha256 === run.intakeSha256 && latest.contractSha256 === checkpointContractHash(run, stage)
    const states = STATES[stage]
    const alreadyPassed = run.status === states.pass || earlierStages(deliveryCheckpointForStatus(run.status)).includes(stage)
    const latestIds = latest && document !== undefined ? verifiedAcceptanceIds(stage, latest, document, prior) : []
    if (alreadyPassed && valid && latest?.review?.verdict === 'pass' && latestIds.length
      && (stage !== 'execution' || hasExecutionApproval(run, latest, latestIds))) {
      throw new Error('This checkpoint has already passed.')
    }
    if (run.status === states.decision && valid) {
      const decision = input.decision
      if (!decision || latest.id !== decision.candidateId || typeof decision.text !== 'string' || !decision.text.trim() || decision.text.length > 12_000) {
        throw new Error(`Provide a business decision for the current ${stage} version.`)
      }
      const submission = { candidateId: latest.id, text: decision.text, from: stage,
        questions: latest.review?.findings.filter(finding => finding.kind === 'decision') }
      if (stage !== 'analysis') {
        const analysis = ensureCheckpoint(run, 'analysis')
        analysis.decisions.push(submission)
        analysis.error = undefined
        run.status = STATES.analysis.author
        await this.store.saveCheckpoint(run)
        return { run, stage: 'analysis', checkpoint: analysis, upstream: {} }
      }
      checkpoint.decisions.push(submission)
    } else if (input.decision) {
      throw new Error('This checkpoint no longer needs that decision. Reopen the current delivery state.')
    }
    let recovery: RunDeliveryAnalysisInput['recovery']
    let repairTaskIds: string[] | undefined
    const verification = stage === 'execution' ? input.verification ?? latest?.executionResult?.recipe : undefined
    if (stage === 'execution') validateDeliveryVerification(verification)
    if (input.recovery && !['review', 'verify', 'revise'].includes(input.recovery)) throw new Error('Invalid delivery recovery action.')
    if (stage === 'execution' && valid && latest.executionResult) {
      const rejection = run.acceptanceDecisions?.at(-1)
      const needsRepair = latest.review?.verdict === 'revise' || (rejection?.basis.id === latest.id && rejection.verdict.outcome === 'implementation')
      recovery = input.recovery ?? (needsRepair ? 'revise' : latest.executionResult.verification?.status === 'passed'
        && sameDeliveryRecipe(verification, latest.executionResult.recipe) ? 'review' : 'verify')
      if (needsRepair && recovery !== 'revise') throw new Error('Repair the requested tasks before repeating execution review.')
      if (recovery === 'review' && !sameDeliveryRecipe(verification, latest.executionResult.recipe)) throw new Error('The test configuration changed. Run verification before reviewing this patch.')
      if (recovery === 'revise') {
        const saved = checkpoint.progress?.repair
        const selected = input.repairTaskIds ?? (saved?.basisId === latest.id ? saved.taskIds : [])
        repairTaskIds = deliveryRepairTasks(upstream.tasks?.tasks?.tasks ?? [], selected)
      }
    } else if (input.recovery || input.repairTaskIds) throw new Error('The saved execution document and patch must be valid before recovery.')
    checkpoint.error = undefined
    if (stage === 'execution') checkpoint.activity = recovery === 'review' ? 'review' : recovery === 'verify' ? 'verification' : 'preparing'
    run.status = valid && !latest.review && (stage !== 'execution' || recovery === 'review') ? states.checker : states.author
    await this.store.saveCheckpoint(run)
    return { run, stage, checkpoint, upstream, verification, recovery, repairTaskIds, previousError }
  }

  private async execute(prepared: PreparedCheckpoint, language: RunDeliveryAnalysisInput['language'], signal: AbortSignal,
    reportActivity: (activity: DeliveryAgentActivity | undefined) => void | Promise<void>, record?: (event: DeliveryHistoryEvent) => Promise<void>) {
    const { run, stage, checkpoint, upstream } = prepared
    const states = STATES[stage]
    const previousStages = earlierStages(stage)
    const priorStage = previousStages.at(-1)
    const approved = priorStage ? upstream[priorStage] : undefined
    let sourceReady = false
    let upstreamInvalid = false
    const contractFingerprint = checkpointContractHash(run, stage)
    const verifyUpstream = async () => {
      await this.contractContext(run, ['plan', 'tasks', 'execution'].includes(stage))
      if (checkpointContractHash(run, stage) !== contractFingerprint) throw new Error('实现契约在执行过程中发生变化。')
      for (const required of previousStages) {
        try {
          await this.store.readDocument(run, required, upstream[required]!.ref)
        } catch {
          upstreamInvalid = true
          throw new Error(`The approved ${required} changed during ${stage}. Run the ${required} checkpoint again.`)
        }
      }
    }
    try {
      signal.throwIfAborted()
      const source = new DeliverySource(run.source, signal)
      await source.ready()
      sourceReady = true
      const { config } = this.services.storage
      const model = config.getActiveModel()
      const providers = this.services.providerRegistry
      const provider = providers.get(config.get('activeProviderId'))
      if (!provider || !model) throw new Error('Configure an available model connection to run this delivery checkpoint.')
      const capabilities = providers.getModelCapabilities(provider.id, model) ?? inferModelCapabilities(provider.type, model)
      if (capabilities.supportsTools === false) throw new Error('Choose a model that supports tool calls for project checkpoints.')
      const outputBudget = resolveModelOutputBudget(capabilities, undefined, false)
      const inputBudget = getModelInputBudgetTokens(model, capabilities.contextWindowTokens, outputBudget)
      await record?.({ kind: 'connection', at: Date.now(), providerId: provider.id, model })
      const contractContext = await this.contractContext(run, ['plan', 'tasks', 'execution'].includes(stage))
      const materials = await this.store.materials(run)
      if (materials?.images.length && !supportsImageInput(capabilities)) throw new Error('当前模型不支持此流程的图片材料，请选择支持图片的模型后继续。')
      const agents = new DeliveryCheckpointAgents(provider, model, inputBudget, outputBudget, source, signal, language, this.store.sectionDirectory(run), reportActivity, materials)
      const input = { ...contractContext, title: run.title, requirement: run.requirement, commit: run.source.commit, approvedAnalysis: upstream.analysis,
        approvedSolution: upstream.solution, approvedPlan: upstream.plan, approvedTasks: upstream.tasks, decisions: run.analysis?.decisions ?? [] }
      if (stage === 'execution') {
        if (!approved?.tasks?.tasks.length) throw new Error('Approve a structured task list before starting execution.')
        await verifyUpstream()
        const acceptance = run.acceptanceDecisions?.at(-1)
        const rejected = checkpoint.candidates.find(candidate => candidate.id === acceptance?.basis.id)
        const manualFeedback = acceptance?.verdict.outcome === 'implementation' && sameDocument(rejected?.upstream, approved.ref)
          ? acceptance.verdict.reason : undefined
        const options = { store: this.store, run, checkpoint, taskRef: approved.ref, tasks: approved.tasks.tasks,
          recipe: prepared.verification, repairTaskIds: prepared.repairTaskIds, language, signal, agents, verifyUpstream, approved: { ...input, ...contractContext, manualFeedback } }
        const latest = checkpoint.candidates.at(-1)
        const candidate = prepared.recovery === 'review' && latest ? latest
          : prepared.recovery === 'verify' && latest ? await reverifyDelivery(options, latest) : await implementDelivery(options)
        candidate.acceptanceIds = approved.acceptanceIds
        candidate.materialsSha256 = run.intakeSha256
        candidate.contractSha256 = checkpointContractHash(run, stage)
        if (candidate !== latest) checkpoint.candidates.push(candidate)
        run.status = STATES.execution.checker
        checkpoint.activity = 'review'
        await this.store.saveCheckpoint(run)
        await record?.({ kind: 'candidate', at: Date.now(), candidateId: candidate.id })
        candidate.review = await inspectDeliveryExecution(options, candidate, approved.acceptanceIds)
        run.status = STATES.execution[candidate.review.verdict]
        await this.store.saveCheckpoint(run)
        await record?.({ kind: 'review', at: Date.now(), candidateId: candidate.id, verdict: candidate.review.verdict,
          summary: redactSensitiveText(candidate.review.summary || candidate.review.findings.map(finding => finding.detail).join('\n'), 4000) })
        return
      }
      for (let revision = 0; revision < 3; revision += 1) {
        signal.throwIfAborted()
        await verifyUpstream()
        const prior = checkpoint.candidates.at(-1)
        let candidate = prior && (!approved || sameDocument(prior.upstream, approved.ref)) ? prior : undefined
        if (run.status === states.author || !candidate) {
          run.status = states.author
          await this.store.saveCheckpoint(run)
          const previousDocument = candidate ? await this.store.readDocument(run, stage, candidate).catch(() => undefined) : undefined
          const draft = await agents.author(stage, { ...input, ...contractContext, session: checkpoint.authorSessionId, previousDocument,
            previousReview: candidate?.review }, approved?.acceptanceIds ?? [], upstream.plan?.outline)
          signal.throwIfAborted()
          await verifyUpstream()
          const id = randomUUID()
          const sha256 = await this.store.writeDocument(run, stage, id, draft.markdown)
          candidate = { id, sha256, contractSha256: checkpointContractHash(run, stage), materialsSha256: run.intakeSha256, evidence: draft.evidence, openQuestions: draft.openQuestions, acceptanceIds: draft.acceptanceIds,
            upstream: approved?.ref, planOutline: draft.planOutline, taskOutline: draft.taskOutline }
          checkpoint.candidates.push(candidate)
          run.status = states.checker
          await this.store.saveCheckpoint(run)
        }
        const markdown = await this.store.readDocument(run, stage, candidate)
        await record?.({ kind: 'candidate', at: Date.now(), candidateId: candidate.id })
        const result = await agents.checker(stage, { ...input, ...contractContext, session: checkpoint.checkerSessionId, candidate: { ...candidate, markdown } })
        signal.throwIfAborted()
        await this.store.readDocument(run, stage, candidate)
        await verifyUpstream()
        signal.throwIfAborted()
        if (result.verdict === 'pass' && candidate.openQuestions.length) {
          result.verdict = 'decision'
          result.findings = candidate.openQuestions.map(question => ({ kind: 'decision', detail: question, resolution: question }))
          result.summary = ''
        }
        if (result.verdict === 'pass' && (!result.evidence.length || !candidate.evidence.length)) {
          result.verdict = 'blocked'
          result.findings = [{ kind: 'blocked', detail: 'A verified source citation is missing from one of the Agents.', resolution: 'Read relevant source from the registered commit, then retry.' }]
          result.summary = ''
        }
        if (stage === 'plan' && result.verdict === 'pass') {
          const blockers = environmentBlockers(candidate, language)
          if (blockers.length) {
            result.verdict = 'blocked'
            result.findings = blockers
            result.summary = ''
          }
        }
        candidate.review = result
        run.status = result.verdict === 'revise' && revision < 2 ? states.author : states[result.verdict]
        await this.store.saveCheckpoint(run)
        await record?.({ kind: 'review', at: Date.now(), candidateId: candidate.id, verdict: result.verdict,
          summary: redactSensitiveText(result.summary || result.findings.map(finding => finding.detail).join('\n'), 4000) })
        if (run.status !== states.author) return
      }
    } catch (error) {
      run.status = signal.aborted ? states.stopped : sourceReady && !upstreamInvalid ? states.failed : states.blocked
      checkpoint.error = signal.aborted ? (signal.reason?.name === 'TimeoutError' ? 'The checkpoint timed out. Retry to continue.' : redactSensitiveText(String(signal.reason?.message ?? '流程已停止。'), 500))
        : sourceReady ? redactSensitiveText(error instanceof Error ? error.message : 'Checkpoint failed.', 500)
          : 'The registered Git commit could not be read. Restore the repository or create a delivery from its current commit.'
      await this.store.saveCheckpoint(run)
    }
  }
}
