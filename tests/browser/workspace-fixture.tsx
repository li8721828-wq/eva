import React from 'react'
import { createRoot } from 'react-dom/client'
import App from '@/App'
import { useAppStore } from '@/stores/use-app-store'
import { useChatStore } from '@/stores/use-chat-store'
import { useAgentStore } from '@/stores/use-agent-store'
import { useWorkspaceStore } from '@/stores/use-workspace-store'
import { useToastStore } from '@/stores/use-toast-store'
import { READING_PREVIEW_MARKDOWN } from './reading-content'
import type { AgentMarkdownRenderer } from '../../src/shared/types/agent'
import type { ChatStreamEvent } from '../../src/shared/types/conversation'
import type { ComplexDeliveryDetail, CreateComplexDeliveryInput, SubmitComplexDeliveryInput, DeliveryAcceptanceInput, DeliveryMergeInput, RunDeliveryAnalysisInput, DeliveryCheckpoint, DeliveryCheckpointRecord, DeliveryTaskDefinition } from '../../src/shared/types/complex-delivery'
import { DELIVERY_CHECKPOINTS, deliveryCheckpointForStatus } from '../../src/shared/types/complex-delivery'
import type { RequirementRun, SubmitDslInput, SubmitHostVerificationInput, SubmitSpecificationResolutionInput } from '../../src/shared/types/requirement-engineering'

// The actual app shell with renderer-only demonstration data; no production preload or model calls.
const testWindow = window as any
const unsubscribe = () => () => {}
const project = { id: 'project', name: '订单服务', path: 'D:/demo/orders', createdAt: 1, updatedAt: 1 }
const conversation = { id: 'current', title: '订单退款与幂等处理', agentId: 'demo', mode: 'normal' as const, workspaceId: project.id, workspacePath: project.path, createdAt: 1, updatedAt: 1, messageCount: 2 }
let implementationChild: any
const fixtureReview = { conversationId: 'implementation-child', executionStatus: 'completed', files: ['src/Approval.java', 'src/ApprovalTest.java'], patch: 'diff --git a/src/Approval.java b/src/Approval.java\n+actual change', patchPath: 'D:/demo/implementation/review.patch', patchSha256: 'fixture', truncated: false, acceptance: 'pending', taskId: 'implementation-task', revision: 0, items: [{ id: 'ac1', text: '审批通过后可查看结果', source: '需求' }], evidence: [{ id: 'call', label: '测试命令 · 已返回', excerpt: '1 passed' }] }
const writes: unknown[] = []
const deliveries = new Map<string, ComplexDeliveryDetail>()
const fixtureDeliveryTasks: DeliveryTaskDefinition[] = ['T-01', 'T-02', 'T-03'].map((id, index) => ({
  id, milestoneId: 'M-01', title: ['记录变更前基线', '约束重复回调记账', '复核并发回调结果'][index], kind: index === 1 ? 'change' : 'verify',
  goal: '让同一笔退款只记一笔流水', dependsOn: index ? [`T-0${index}`] : [],
  changeScope: index === 1 ? [{ kind: 'file', path: 'src/Refund.java' }] : [], acceptanceIds: index ? ['AC-01'] : [],
  completion: '同一退款号仅有一条流水', verification: { method: '重复及并发回调测试', expected: '仅一条流水且重复请求返回已有结果', effects: [] },
}))
function deliveryRecord(stage: DeliveryCheckpoint, approved = true): DeliveryCheckpointRecord {
  const index = DELIVERY_CHECKPOINTS.indexOf(stage)
  return { authorSessionId: `${stage}-author`, checkerSessionId: `${stage}-checker`, decisions: [], candidates: [{
    id: `${stage}-fixture`, sha256: (stage === 'execution' ? 'd' : 'b').repeat(64), evidence: [], openQuestions: [],
    upstream: index ? { id: `${DELIVERY_CHECKPOINTS[index - 1]}-fixture`, sha256: 'b'.repeat(64) } : undefined,
    review: approved ? { verdict: 'pass', summary: '已核对当前产物', findings: [], evidence: [] } : undefined,
    taskOutline: stage === 'tasks' ? { tasks: fixtureDeliveryTasks } : undefined,
    planOutline: stage === 'plan' ? { baseline: '记录退款基线', milestones: [{ id: 'M-01', title: '交付退款幂等修复', dependsOn: [], deliverable: '退款实现及并发测试', acceptanceIds: ['AC-01'], rollbackWhen: '出现重复记账',
      verification: { method: '重复回调测试', effects: [], environment: 'read-only', setup: '本地夹具', evidenceIds: [] } }] } : undefined,
    executionResult: stage === 'execution' ? { baselineCommit: 'a'.repeat(40), patchSha256: 'a'.repeat(64), files: ['src/Refund.java'],
      tasks: fixtureDeliveryTasks.map(task => ({ id: task.id, summary: '已完成实际任务', files: task.kind === 'change' ? ['src/Refund.java'] : [] })),
      recipe: { kind: 'node-test', target: 'src/refund.test.mjs', isolated: true },
      verification: { status: 'passed', command: 'node --test src/refund.test.mjs', snapshot: 'a'.repeat(64), output: '# pass 1' } } : undefined,
  }] }
}
let specDraft: RequirementRun | undefined
const chatListeners = new Set<(event: unknown, payload: ChatStreamEvent) => void>()
const emitChat = (payload: ChatStreamEvent) => { for (const listener of chatListeners) listener(null, payload) }
const question = '接下来要检查哪一段？'
const providers = [{ id: 'demo', name: '开发连接', type: 'custom', isEnabled: true, defaultModel: 'coding-demo', models: [{ id: 'coding-demo', name: '编程模型' }] }, { id: 'reasoning-demo', name: '思考连接', type: 'deepseek', apiKey: 'fixture-only', isEnabled: true, defaultModel: 'deepseek-flash', models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }] }]
const api: Record<string, unknown> = {
  skills: { listForConversation: async () => ({ skills: [] }) },
  config: { set: async (key: string, value: unknown) => { writes.push({ key, value }) }, selectModel: async (providerId: string, model: string, reasoningSelection?: string) => { writes.push({ key: 'modelSelection', providerId, model, reasoningSelection }); const entry = providers.find(provider => provider.id === providerId)?.models.find(item => item.id === model); if (entry && reasoningSelection !== undefined) (entry as any).reasoningSelection = reasoningSelection } },
  chat: {
    send: async (...args: unknown[]) => { testWindow.fixtureRuntimeSend = args },
    onStream: (listener: (event: unknown, payload: ChatStreamEvent) => void) => {
      chatListeners.add(listener)
      return () => { chatListeners.delete(listener) }
    },
    decideToolApproval: async (conversationId: string, approvalId: string, approved: boolean) => {
      testWindow.fixtureApprovalDecisions = [...(testWindow.fixtureApprovalDecisions || []), { conversationId, approvalId, approved }]
      emitChat({ conversationId, type: 'tool_approval_closed', toolApprovalId: approvalId })
      return true
    },
    decideAskUser: async (conversationId: string, askId: string, optionId: string) => {
      testWindow.fixtureChoice = { conversationId, askId, optionId }
      emitChat({ type: 'text_delta', conversationId, content: '已收到选择，继续检查。' })
      return true
    },
  }, goal: { onStream: unsubscribe }, symposium: { onStream: unsubscribe },
  conversation: {
    onChanged: unsubscribe,
    list: async () => [conversation, ...(implementationChild ? [implementationChild] : [])],
    load: async (id: string, window?: { before?: number }) => {
      if (id === 'paged') {
        const end = window?.before ?? 204
        const offset = Math.max(0, end - 100)
        return { conversation: { ...conversation, id, messageCount: 204 }, offset, messages: Array.from({ length: end - offset }, (_, index) => ({
          id: 'paged-' + (offset + index), conversationId: id, timestamp: offset + index, role: 'user', content: '历史消息 ' + (offset + index),
        })) }
      }
      return { conversation: id === implementationChild?.id ? implementationChild : conversation, messages: id === conversation.id ? testWindow.fixtureDeliveryHistory ?? [] : [] }
    },
    update: async (id: string, data: unknown) => { testWindow.fixtureConversationUpdate = { id, data } },
  }, desktopBrowser: {
    onChanged: (callback: (_event: unknown, state: unknown) => void) => {
      testWindow.emitDesktopBrowser = (state: unknown) => callback(null, state)
      return () => { delete testWindow.emitDesktopBrowser }
    },
    bounds: async (id: string, bounds: unknown) => { testWindow.fixtureBrowserBounds = { id, bounds } },
    open: async (id: string, url: string) => {
      testWindow.fixtureBrowserOpen = { id, url }
      testWindow.emitDesktopBrowser({ conversationId: id, url, title: 'Local dashboard', reveal: true, loading: false })
    },
    action: async (id: string, action: string) => { testWindow.fixtureBrowserAction = { id, action } },
  }, terminal: { onPanelVisibility: unsubscribe },
  task: { onStream: unsubscribe, getSnapshot: async (id: string) => {
    if (id === 'slow') return new Promise(resolve => { testWindow.completeSlowWorkspace = () => resolve({ status: 'running', goal: '不应出现在新会话的旧任务' }) })
    if (testWindow.failWorkspaceLoad) throw new Error('演示读取失败')
    return testWindow.fixtureSnapshot ?? null
  }, listArtifacts: async () => [] },
  requirements: {
    onProgress: unsubscribe,
    implement: async (input: any) => {
      testWindow.fixtureImplementationInput = input
      implementationChild = { ...conversation, id: 'implementation-child', title: '业务实现', workspacePath: 'D:/demo/implementation/worktree', executionStatus: 'completed',
        requirementImplementation: { taskId: 'implementation-task', runId: input.runId, sourceConversationId: input.conversationId, mode: input.mode } }
      const result = { taskId: 'implementation-task', inputHash: 'implementation-hash', conversationId: implementationChild.id, mode: input.mode, worktreePath: implementationChild.workspacePath,
        branch: 'codex/implementation-fixture', baselineCommit: 'a'.repeat(40), createdAt: '', messageId: 'kickoff', message: 'implement', agentId: 'demo' }
      if (specDraft) specDraft = { ...specDraft, implementation: result }
      return result
    },
    reviewImplementation: async (input: any) => {
      testWindow.fixtureImplementationReview = input
      return fixtureReview
    },
    saveAcceptance: async (_input: unknown, change: any) => {
      testWindow.fixtureAcceptanceChange = change
      return { ...fixtureReview, revision: 1, acceptance: 'reviewed', items: [{ ...fixtureReview.items[0], confirmation: { evidenceId: change.evidenceId, note: '', at: 'fixture' } }] }
    },
    listRuns: async (id?: string) => specDraft && (!id || id === specDraft.conversationId || id === specDraft.interactionConversationId) ? [specDraft] : [],
    resolveSpec: async (input: SubmitSpecificationResolutionInput) => { testWindow.fixtureSpecAnswer = input; specDraft = undefined },
    submit: async (input: any) => {
      testWindow.fixtureSupplement = input
      if (input.action === 'continue-material-trial' && specDraft) {
        specDraft = { ...specDraft, materialTrial: {
          inputHash: 'fixture-trial', stage: 'coding', status: 'ready', specification: { documentId: 'draft-spec', sha256: 'fixture-spec' },
          outputPath: 'D:/demo/orders/.eva/RMSD/demo/trial/code', generator: 'java-reference', verification: 'JDK 17 编译通过。正式业务验收未执行。',
        } }
        return specDraft
      }
      if (input.action === 'simulate-materials' && specDraft) {
        specDraft = { ...specDraft, materialPreviewDocumentId: 'preview', materialDraftDocumentIds: ['draft-model', 'draft-spec'], documents: [
          { id: 'preview', stage: 'modeling', dimension: 'material-preview', title: '模拟材料与规格草稿', content: '## 模拟假设\n\n示例字段仅供起草，正式材料仍待验收。', path: '', createdAt: '', round: 1 },
          { id: 'draft-model', stage: 'modeling', dimension: 'material-draft-modeling', title: '模拟分支：业务建模草稿', content: '## 业务行为\n\n假设仅供起草。', path: '', createdAt: '', round: 1 },
          { id: 'draft-spec', stage: 'specification', dimension: 'material-draft-specification', title: '模拟分支：实施规格草稿', content: '## 实施规格草稿\n\n真实材料后续核对。', path: '', createdAt: '', round: 1 },
        ] }
        return specDraft
      }
      specDraft = undefined
    },
    dsl: async (input: SubmitDslInput) => { testWindow.fixtureDslTarget = input },
    verifyHost: async (input: SubmitHostVerificationInput) => { testWindow.fixtureHostAction = input },
  },
  file: { read: async (path: string) => { testWindow.fixtureFilePath = path; return 'diff --git a/Approval.java b/Approval.java' } },
  activePlan: { get: async () => null },
  provider: { list: async () => providers },
  purpose: { list: async () => [] },
  complexDelivery: {
    history: async (_conversationId: string, _runId: string, attemptId?: string, before?: number) => ({
      attempts: [{ id: 'history-first', checkpoint: 'analysis', startedAt: Date.now() - 60_000, status: 'failed', error: '复核输出未完成' },
        { id: 'history-second', checkpoint: 'analysis', startedAt: Date.now() - 1000, status: 'completed', previousError: '复核输出未完成', summary: '重试复核通过' }],
      selectedId: attemptId ?? 'history-second', events: [{ kind: 'connection', at: Date.now() - 1000, providerId: 'fixture', model: 'test-model' }, { kind: 'tool-result', at: Date.now(), tool: before === undefined ? 'read_project_source' : 'older-source', role: 'checker' }, { kind: 'review', at: Date.now(), verdict: 'pass', summary: '文档复核通过', candidateId: 'candidate-version' }], before: before === undefined ? 1 : undefined,
    }),
    cancel: async () => undefined,
    submit: async (conversationId: string, input: SubmitComplexDeliveryInput) => {
      testWindow.fixtureDeliverySubmits = [...(testWindow.fixtureDeliverySubmits || []), { conversationId, input }]
      if (testWindow.failDeliverySubmit) throw new Error('演示提交流程失败')
      if (testWindow.pauseDeliverySubmit) await new Promise<void>(resolve => { testWindow.releaseDeliverySubmit = resolve })
      const run: ComplexDeliveryDetail = {
        id: input.requestId, title: input.title, requirement: input.requirement, status: 'awaiting-analysis', createdAt: Date.now(),
        workspaceId: project.id, sourceConversationId: conversationId,
        source: { repositoryRoot: project.path, workingDirectory: project.path, branch: 'feature/refund', commit: 'a'.repeat(40),
          preflight: { fingerprint: 'command-source', capturedAt: Date.now(), files: [{ path: 'src/Refund.java', status: ' M' }] } },
      }
      deliveries.set(run.id, run)
      testWindow.fixtureDeliveryHistory = [...(testWindow.fixtureDeliveryHistory ?? useChatStore.getState().messages),
        { id: input.requestId, conversationId, role: 'user', content: `/delivery ${input.requirement}`, timestamp: Date.now() },
        { id: `${input.requestId}-receipt`, conversationId, role: 'assistant', content: '已创建复杂需求流程，请在右侧“流程”查看。', timestamp: Date.now() + 1 },
      ]
      return run
    },
    advance: async (conversationId: string, input: RunDeliveryAnalysisInput) => {
      const run = deliveries.get(input.runId)!
      if (input.contractAction && run.contract) {
        testWindow.fixtureContractAction = input.contractAction
        const contract = structuredClone(run.contract)
        if (input.contractAction.kind === 'answer') {
          contract.requirement!.data.questions = []
          contract.requirement!.id = 'requirement-v2'
          contract.requirement!.sha256 = 'b'.repeat(64)
          contract.state = 'awaiting-confirmation'
        } else if (input.contractAction.kind === 'publish') {
          contract.confirmedRequirement = { id: contract.requirement!.id, sha256: contract.requirement!.sha256 }
          contract.state = 'completed'
        }
        deliveries.set(run.id, { ...run, contract })
        return
      }
      testWindow.fixtureDeliverySource = { conversationId, input }
      deliveries.set(run.id, { ...run, status: 'analyzing', advancing: true, source: { ...run.source, confirmed: input.sourceChoice?.mode === 'worktree' ? 'worktree' : 'commit' } })
    },
    list: async (id: string) => [...deliveries.values()].filter(run => run.sourceConversationId === id),
    get: async (_conversationId: string, id: string) => {
      if (testWindow.fixtureDeliveryReadFailures > 0) { testWindow.fixtureDeliveryReadFailures--; throw new Error('演示连接中断') }
      return deliveries.get(id) ?? null
    },
    create: async (conversationId: string, input: CreateComplexDeliveryInput) => {
      const run: ComplexDeliveryDetail = {
        id: input.requestId, title: input.title, requirement: input.requirement, status: 'awaiting-analysis',
        workspaceId: project.id, sourceConversationId: conversationId, createdAt: Date.now(),
        source: { repositoryRoot: project.path, workingDirectory: project.path, branch: 'feature/refund', commit: 'a'.repeat(40) },
      }
      deliveries.set(run.id, run)
      testWindow.fixtureDeliveryCreate = { conversationId, input }
      return run
    },
    analyze: async (conversationId: string, input: RunDeliveryAnalysisInput) => {
      const run = deliveries.get(input.runId)!
      testWindow.fixtureDeliveryAnalyze = { conversationId, input }
      deliveries.set(run.id, { ...run, status: 'analyzing' })
      testWindow.advanceDeliveryAnalysis = (status: 'checking-analysis' | 'analysis-passed') => {
        deliveries.set(run.id, { ...run, status, analysisDocument: '# 需求分析\n\n### AC-01 重复退款回调' })
      }
    },
    designSolution: async (conversationId: string, input: RunDeliveryAnalysisInput) => {
      const run = deliveries.get(input.runId)!
      testWindow.fixtureDeliverySolution = { conversationId, input }
      deliveries.set(run.id, { ...run, status: 'designing-solution' })
      testWindow.advanceDeliverySolution = (status: 'checking-solution' | 'solution-passed') => {
        deliveries.set(run.id, { ...run, status, solutionDocument: '# 技术方案\n\n## 验收覆盖\n\n### AC-01\n在事务中按退款号约束记账。' })
      }
    },
    planDelivery: async (conversationId: string, input: RunDeliveryAnalysisInput) => {
      const run = deliveries.get(input.runId)!
      testWindow.fixtureDeliveryPlan = { conversationId, input }
      deliveries.set(run.id, { ...run, status: 'creating-plan' })
      testWindow.advanceDeliveryPlan = (status: 'checking-plan' | 'plan-passed') => {
        deliveries.set(run.id, { ...run, status, planDocument: '# 交付规划\n\n### M-01 建立验证基线\n\n### M-02 交付退款回调修复' })
      }
    },
    defineTasks: async (conversationId: string, input: RunDeliveryAnalysisInput) => {
      const run = deliveries.get(input.runId)!
      testWindow.fixtureDeliveryTasks = { conversationId, input }
      deliveries.set(run.id, { ...run, status: 'defining-tasks' })
      testWindow.advanceDeliveryTasks = (status: 'checking-tasks' | 'tasks-passed') => {
        deliveries.set(run.id, { ...run, status, tasksDocument: '# 交付任务\n\n## T-01 记录变更前基线\n\n## T-02 约束重复回调记账\n- 依赖 T-01\n- 验收编号 AC-01' })
      }
    },
    executeDelivery: async (conversationId: string, input: RunDeliveryAnalysisInput) => {
      const run = deliveries.get(input.runId)!
      testWindow.fixtureDeliveryExecution = { conversationId, input }
      const execution = deliveryRecord('execution', false)
      execution.activity = input.recovery === 'review' ? 'review' : 'tasks'
      execution.progress = { attemptId: 'attempt-fixture', upstream: { id: 'tasks-fixture', sha256: 'b'.repeat(64) }, patchSha256: 'a'.repeat(64),
        tasks: [{ id: 'T-01', summary: '基线已记录', files: [] }], currentTaskId: 'T-02' }
      deliveries.set(run.id, { ...run, execution, status: input.recovery === 'review' ? 'checking-execution' : 'executing-delivery' })
      testWindow.stepFixtureDelivery = (activity: 'baseline' | 'tasks' | 'verification', taskId?: string) => {
        const current = deliveries.get(run.id)!
        const done = taskId ? fixtureDeliveryTasks.findIndex(task => task.id === taskId) : fixtureDeliveryTasks.length
        deliveries.set(run.id, { ...current, execution: { ...current.execution!, activity, progress: { ...current.execution!.progress!, currentTaskId: taskId,
          tasks: fixtureDeliveryTasks.slice(0, done).map(task => ({ id: task.id, summary: '本轮已完成', files: [] })) } } })
      }
      testWindow.advanceDeliveryExecution = (status: 'checking-execution' | 'execution-passed') => {
        const current = deliveries.get(run.id)!
        const execution = deliveryRecord('execution', status === 'execution-passed')
        execution.activity = 'review'
        deliveries.set(run.id, { ...current, execution, status, executionDocument: '# 执行记录\n\n## 补丁验证\nNode 测试通过',
          patchPath: 'D:/fixture/changes.patch', patchPreview: 'diff --git a/Refund.java b/Refund.java\n+return existingEntry;',
          manualAcceptance: status === 'execution-passed' ? {
            basis: { id: 'execution-fixture', sha256: 'd'.repeat(64), patchSha256: 'a'.repeat(64) },
            scenarios: [{ id: 'AC-01', title: '同一退款回调只记账一次', details: '预期结果 只生成一条退款流水。' }],
            verification: { status: 'passed', snapshot: 'a'.repeat(64), command: 'node --test src/refund.test.mjs', output: '# pass 1' },
          } : undefined })
      }
    },
    stopDeliveryExecution: async (_conversationId: string, runId: string) => {
      const run = deliveries.get(runId)!
      deliveries.set(run.id, { ...run, status: 'execution-stopped' })
    },
    submitAcceptance: async (_conversationId: string, input: DeliveryAcceptanceInput) => {
      const run = deliveries.get(input.runId)!
      testWindow.fixtureDeliveryAcceptance = input
      deliveries.set(run.id, { ...run, manualAcceptance: { ...run.manualAcceptance!,
        decision: { id: 'acceptance-fixture', basis: input.basis, verdict: input.verdict, decidedAt: 1 } } })
    },
    checkIntegration: async (_conversationId: string, runId: string, acceptanceId: string) => {
      const run = deliveries.get(runId)!
      const check = { acceptanceId, branch: run.source.branch!, targetCommit: 'b'.repeat(40), appliedPatchSha256: 'c'.repeat(64) }
      testWindow.fixtureDeliveryIntegration = { runId, acceptanceId }
      deliveries.set(runId, { ...run, integrationCheck: { ...check, status: 'checking' } })
      testWindow.advanceDeliveryIntegration = () => {
        deliveries.set(runId, { ...run, integrationCheck: { ...check, status: 'passed',
          verification: { ...run.manualAcceptance!.verification, snapshot: check.appliedPatchSha256 } } })
      }
    },
    merge: async (_conversationId: string, input: DeliveryMergeInput) => {
      const run = deliveries.get(input.runId)!
      testWindow.fixtureDeliveryMerge = input
      const receipt = { ...input, basis: run.manualAcceptance!.basis, branch: run.source.branch!, mergeCommit: 'e'.repeat(40),
        tree: 'f'.repeat(40), verification: run.integrationCheck!.verification!, requestedAt: 1, mergedAt: 2 }
      deliveries.set(run.id, { ...run, merged: true, mergeReceipt: receipt })
      return receipt
    },
    stopTasks: async (_conversationId: string, runId: string) => {
      const run = deliveries.get(runId)!
      deliveries.set(run.id, { ...run, status: 'tasks-stopped' })
    },
    stopPlan: async (_conversationId: string, runId: string) => {
      const run = deliveries.get(runId)!
      deliveries.set(run.id, { ...run, status: 'plan-stopped' })
    },
    stopSolution: async (_conversationId: string, runId: string) => {
      const run = deliveries.get(runId)!
      deliveries.set(run.id, { ...run, status: 'solution-stopped' })
    },
    stopAnalysis: async (_conversationId: string, runId: string) => {
      const run = deliveries.get(runId)!
      deliveries.set(run.id, { ...run, status: 'analysis-stopped' })
    },
  },
  git: { status: async () => ({ isRepository: true, currentBranch: 'feature/refund', branches: [{ name: 'feature/refund' }], dirty: false }) },
}
testWindow.eva = api
testWindow.startContractFixture = async () => {
  const delivery = api.complexDelivery as { create(id: string, input: CreateComplexDeliveryInput): Promise<ComplexDeliveryDetail> }
  const run = await delivery.create(conversation.id, { requestId: 'contract-demo', title: '需求标准化回归', requirement: '原始需求：取消后不能重复执行' })
  run.contract = { version: 1, phase: 'normalization', state: 'awaiting-answers', answers: [], requirement: {
    id: 'requirement-v1', sha256: 'a'.repeat(64), basisSha256: 'c'.repeat(64), review: { verdict: 'pass', summary: '已复核缺口' },
    data: { template: 'software', chapters: Array.from({ length: 9 }, (_, index) => ({ number: index + 1, text: '当前章节的原文与待确认规则' })),
      rules: [{ id: 'BR-01', text: '取消后不重复执行', origin: 'input-stated', citations: [{ materialId: 'input', start: 0, end: 10 }] }],
      acceptance: [{ id: 'AC-01', ruleIds: ['BR-01'], kind: 'normal', scenario: '正常执行', preconditions: '未取消', input: '开始', expected: '执行一次', verification: '实际调用' }],
      questions: [{ id: 'Q-01', title: '取消后重试是否拒绝？', impact: '避免重复执行', blocking: true, severity: 'high', ruleIds: ['BR-01'], options: [{ id: 'A', text: '取消后保持拒绝' }, { id: 'B', text: '需要重新申请' }] }],
    },
  } }
  deliveries.set(run.id, run)
  useAppStore.getState().openDeliveryWorkflow(conversation.id, run.id)
  testWindow.showBundledFormalFixture = () => {
    const current = deliveries.get(run.id)!
    deliveries.set(run.id, { ...current, status: 'execution-passed', contract: { ...current.contract!, phase: 'formal', state: 'blocked', error: '演示验证结果待重试' } })
  }
  testWindow.showAssuranceChangesFixture = () => {
    const current = deliveries.get(run.id)!, contract = structuredClone(current.contract!)
    contract.version = 2; contract.phase = 'normalization'; contract.state = 'awaiting-confirmation'; contract.confirmedRequirement = undefined
    contract.requirement!.id = 'assurance-revision'; contract.requirement!.data.questions = []
    contract.requirement!.changes = [{ key: 'rule:BR-01', kind: 'rule', id: 'BR-01', operation: 'modified', before: '取消后保持原状态', after: '取消后保持拒绝并保留历史', answerIds: [] }]
    contract.requirement!.data.verificationPolicy = [{ acceptanceId: 'AC-01', formal: 'optional', rationale: '可选性质由用户确认未证明项' }]
    deliveries.set(run.id, { ...current, status: 'awaiting-analysis', contract })
  }
  testWindow.showPartialAcceptanceFixture = () => {
    const current = deliveries.get(run.id)!, contract = structuredClone(current.contract!), hash = 'd'.repeat(64)
    contract.phase = 'formal'; contract.state = 'completed'; contract.confirmedRequirement = { id: contract.requirement!.id, sha256: contract.requirement!.sha256 }
    contract.formal = { id: 'formal-partial', sha256: hash, basisSha256: hash, status: 'partial', properties: [], obligations: [{ acceptanceId: 'AC-01', policy: 'optional', status: 'unproved' }] }
    deliveries.set(run.id, { ...current, status: 'execution-passed', contract, execution: deliveryRecord('execution', true), executionDocument: '# 执行记录', manualAcceptance: {
      basis: { id: 'assurance-execution', sha256: hash, patchSha256: hash, formalSha256: hash },
      scenarios: [{ id: 'AC-01', title: '取消后不重复执行', details: '独立测试实际通过，可选形式化性质未证明' }],
      verification: { status: 'passed', command: 'node --test', snapshot: hash, output: '真实测试夹具通过' },
    } })
  }
}
testWindow.startFixtureChatDelivery = async () => {
  const delivery = api.complexDelivery as { create(id: string, input: CreateComplexDeliveryInput): Promise<ComplexDeliveryDetail> }
  const run = await delivery.create(conversation.id, { requestId: 'chat-delivery', title: '退款回调幂等', requirement: '同一笔退款的并发回调只记一笔流水。' })
  deliveries.set(run.id, { ...run, source: { ...run.source, preflight: { fingerprint: 'fixture-source', capturedAt: Date.now(), files: [{ path: 'src/Refund.java', status: ' M' }] } } })
  testWindow.advanceFixtureChatDelivery = (status: ComplexDeliveryDetail['status']) => {
    const current = deliveries.get(run.id)!
    const stageIndex = DELIVERY_CHECKPOINTS.indexOf(deliveryCheckpointForStatus(status))
    const records = Object.fromEntries(DELIVERY_CHECKPOINTS.map((stage, index) => [stage, deliveryRecord(stage, index < stageIndex || status === `${stage}-passed`)]))
    deliveries.set(run.id, { ...current, ...records, status, advancing: status !== 'tasks-passed',
      analysisDocument: '# 需求分析\n\n### AC-01 重复退款回调',
      solutionDocument: stageIndex >= 1 ? '# 技术方案\n\n### AC-01 在事务内检测重复退款。' : undefined,
      planDocument: stageIndex >= 2 ? '# 交付规划\n\n### M-01 建立验证基线' : undefined,
      tasksDocument: stageIndex >= 3 ? '# 交付任务\n\n## T-02 约束重复回调记账' : undefined })
  }
  testWindow.setFixtureDeliveryActivity = () => {
    const current = deliveries.get(run.id)!
    deliveries.set(run.id, { ...current, liveActivity: { checkpoint: 'analysis', role: 'checker', startedAt: Date.now() - 2000,
      request: 4, sourceCitations: 3, savedSections: 2, events: [
        { kind: 'tool-result', tool: 'read_project_source', at: Date.now() - 2000 },
        { kind: 'tool-result', tool: 'save_checkpoint_section', at: Date.now() - 1000 },
        { kind: 'model', at: Date.now() },
      ] } })
  }
  testWindow.retryFixtureDelivery = (status: 'execution-failed' | 'execution-needs-changes') => {
    const current = deliveries.get(run.id)!
    deliveries.set(run.id, { ...current, status, manualAcceptance: undefined,
      tasks: deliveryRecord('tasks'), execution: { ...deliveryRecord('execution', false), activity: 'review', candidates: [{
        ...deliveryRecord('execution', false).candidates[0],
        review: status === 'execution-needs-changes' ? { verdict: 'revise', summary: '需核对计数', findings: [{ kind: 'change', detail: '补充边界', resolution: '核对 T-02' }], evidence: [] } : undefined,
      }] },
    })
    emitChat({ type: 'tool_result', conversationId: conversation.id, toolCallId: 'retry-delivery', toolResult: '交付状态已更新',
      protocol: { protocolVersion: '1', operationId: 'retry-delivery', kind: 'action', status: 'applied', data: { tool: 'complex_delivery' } } })
  }
  emitChat({ type: 'tool_result', conversationId: conversation.id, toolCallId: 'delivery-tool', toolResult: '已开始交付',
    protocol: { protocolVersion: '1', operationId: 'delivery-tool', kind: 'action', status: 'applied', data: { tool: 'complex_delivery' } } })
}
testWindow.workspaceWrites = writes
testWindow.uiErrors = []
window.addEventListener('error', event => testWindow.uiErrors.push(event.message))
useAppStore.setState({ language: 'zh', theme: 'light', sidebarWidth: 260, rightPanelWidth: 360, rightPanelVisible: true, rightPanelTab: 'tasks', workspaceExpanded: false, activeProviderId: 'demo', activeModel: 'coding-demo', loadConfig: async () => {} })
useWorkspaceStore.setState({ workspaces: [project], activeWorkspaceId: project.id, loadWorkspaces: async () => {} })
useAgentStore.setState({ agents: [], loadAgents: async () => {} })
useChatStore.setState({ conversations: [conversation], currentConversationId: 'current', messages: [
  { id: 'question', role: 'user', content: '帮我梳理部分退款的实现步骤，并保留同事可以接手的进度。', timestamp: 1 },
  { id: 'answer', role: 'assistant', content: '可以先在项目主线中明确退款边界和验收标准，再逐步记录实现与验证结果。\n\n接手时可以查看当前里程碑、阻塞事项和下一步行动。', timestamp: 2 },
], loadConversations: async () => {
  if (implementationChild) useChatStore.setState({ conversations: [conversation, implementationChild] })
}, refreshConversation: async () => {} })
testWindow.workspaceState = () => useAppStore.getState()
let runtimePreviewSnapshot: any
testWindow.showRuntimeState = (state: 'tool' | 'retry' | 'error') => {
  useToastStore.getState().clear()
  runtimePreviewSnapshot ??= { chat: useChatStore.getState(), app: useAppStore.getState() }
  const now = Date.now()
  const diagnostic = '模型服务响应超时。已有结果保留。\n\n[Request diagnostics: phase=stream; model=fixture; api_key=private-fixture]'
  useAppStore.setState({ currentView: 'chat', workMode: 'normal', rightPanelVisible: false, theme: 'light' })
  useChatStore.setState({ conversations: [{ ...conversation, executionStatus: state === 'error' ? 'failed' : 'running' }], currentConversationId: 'current', inputText: '另一个未发送的草稿',
    messages: [{ id: 'evidence', conversationId: 'current', role: 'assistant', content: '已保存的命令结果', timestamp: 1 }],
    error: state === 'error' ? diagnostic : null,
    recoverableError: state === 'error' ? { conversationId: 'current', error: diagnostic, unsaved: false } : undefined,
    streamingByConversation: { current: {
      isStreaming: state !== 'error', content: '', reasoningContent: '', toolCalls: [], executionTimeline: [], progressUpdates: [], startedAt: now - 75_000,
      ...(state === 'tool' ? { nativeAgent: { engine: 'deepseek-harness', events: [
        { engine: 'deepseek-harness', runId: 'runtime-preview', sequence: 1, timestamp: now - 75_000, type: 'tool_start', toolCallId: 'maven', name: 'pwsh', data: { arguments: { command: 'mvn compile' } } },
      ] } } : {}),
      ...(state === 'retry' ? { requestStatus: { state: 'retrying', at: now, attempt: 1, maxRetries: 2, retryAt: now + 4000 } } : {}),
    } },
  } as any)
}
testWindow.clearRuntimeState = () => {
  if (!runtimePreviewSnapshot) return
  useChatStore.setState(runtimePreviewSnapshot.chat, true)
  useAppStore.setState(runtimePreviewSnapshot.app, true)
  runtimePreviewSnapshot = undefined
}
testWindow.runtimeDraft = () => useChatStore.getState().inputText
testWindow.chatState = () => useChatStore.getState()
testWindow.useOtherProject = () => useWorkspaceStore.setState({ workspaces: [project, { ...project, id: 'other', name: '其他项目', path: 'D:/demo/other' }], activeWorkspaceId: 'other' })
testWindow.switchFixtureConversation = (id: string) => useChatStore.setState({ currentConversationId: id, conversations: [conversation, { ...conversation, id }], messages: [] })
testWindow.setTestTheme = (theme: 'light' | 'dark' | 'starlight') => useAppStore.setState({ theme })
testWindow.setFullFilesystemAccess = () => useChatStore.setState({ conversations: [{ ...conversation, permissionLevel: 'full-access' }] })
let checklistSequence = 0
const checklistEvent = (type: string, data?: Record<string, unknown>) => emitChat({
  type: 'native_event',
  conversationId: 'current',
  nativeEvent: { engine: 'deepseek-harness', runId: 'checklist-fixture', sequence: ++checklistSequence, timestamp: Date.now(), type, data },
})
testWindow.advanceHarnessChecklist = (phase: 'start' | 'stale' | 'update' | 'done') => {
  if (phase === 'done') {
    emitChat({ type: 'done', conversationId: 'current', content: '已汇总本轮结果。' })
    return
  }
  if (phase === 'stale') {
    checklistEvent('step_end')
    checklistEvent('step_end')
    checklistEvent('step_end')
    return
  }
  if (phase === 'start') {
    useChatStore.setState({ streamingByConversation: {} })
    useAppStore.setState({ rightPanelVisible: true, rightPanelTab: 'tasks' })
    checklistEvent('turn_start')
  }
  checklistEvent('todo', { todos: [
    { content: '检查文件', status: phase === 'start' ? 'in_progress' : 'completed' },
    { content: '验证结果', status: phase === 'start' ? 'pending' : 'in_progress' },
  ] })
}
testWindow.showToolApproval = (expiresIn = 60000) => {
  testWindow.fixtureApprovalDecisions = []
  emitChat({ conversationId: 'current', type: 'tool_approval_request', toolApproval: {
    id: 'approval-fixture', toolCallId: 'write-file', toolName: 'write_file', arguments: { path: 'specs/example.md' },
    workspacePath: project.path, category: 'workspace-write', summary: 'Write specs/example.md',
    requestedAt: Date.now() - 500, expiresAt: Date.now() + expiresIn,
  } })
}
testWindow.closeToolApproval = () => emitChat({ conversationId: 'current', type: 'tool_approval_closed', toolApprovalId: 'approval-fixture' })
testWindow.changePermissionsWhileRunning = () => emitChat({ conversationId: 'current', type: 'permissions_changed' })
testWindow.setReasoningRoute = (enabled: boolean) => useAppStore.setState({ activeProviderId: enabled ? 'reasoning-demo' : 'demo', activeModel: enabled ? 'deepseek-flash' : 'coding-demo' })

testWindow.setReadingPreview = (renderer: AgentMarkdownRenderer, theme: 'light' | 'dark' | 'starlight') => {
  const agent = { id: 'reading-agent', name: '编程助手', description: '', role: 'coder' as const, systemPrompt: '', model: 'coding-demo', providerId: 'demo', tools: [], maxIterations: 1, temperature: 0, isBuiltIn: false, createdAt: 0, updatedAt: 0, markdownRenderer: renderer, outputFontSize: 'medium' as const }
  useAppStore.setState({ theme, currentView: 'chat', workspaceExpanded: false, rightPanelVisible: false })
  useWorkspaceStore.setState({ activeWorkspaceId: project.id })
  useAgentStore.setState({ agents: [agent] })
  useChatStore.setState({ currentConversationId: 'current', conversations: [conversation], messages: [{ id: 'reading-preview', conversationId: 'current', agentId: agent.id, agentName: agent.name, role: 'assistant', content: READING_PREVIEW_MARKDOWN, timestamp: 1 }] })
}
testWindow.showSpecReview = () => {
  specDraft = {
    id: 'fixture-spec', conversationId: 'fixture-origin', interactionConversationId: conversation.id, conversationTitle: conversation.title,
    status: 'awaiting-spec-resolution', round: 1, qualityScore: 95, qualityThreshold: 80, specQualityScore: 95,
    documents: [], evaluations: [], clarificationQuestions: [], createdAt: '', updatedAt: '',
    specReview: {
      specification: { documentId: 'spec', sha256: 'fixture-spec-hash' }, contract: { documentId: 'contract', sha256: 'fixture-contract-hash' },
      upstreamDocumentId: 'model', rules: [{ id: 'BR-001', owner: 'FR-001', summary: '', condition: 'Order.Approve.DualSignature dualSigned == true' }],
    },
    specResolutionQuestions: [{
      id: 'fixture-approval', question: '关键业务规则与例外是否完整、准确？', category: 'specification', blocker: '',
      options: ['确认关键规则并发布规格', '暂缓发布，返回规格修改'], recommendedIndex: -1,
    }],
  }
  testWindow.setReadingPreview('enhanced', 'light')
}
testWindow.enterDslCommand = () => useChatStore.getState().setInputText('/dsl java-domain')
testWindow.showWaitingMaterials = () => {
  testWindow.showSpecReview()
  specDraft = {
    ...specDraft!, status: 'awaiting-materials', specReview: undefined, specResolutionQuestions: [],
    pendingMaterials: [{ id: 'privacy', fact: '缺少清单', impact: '脱敏验收受阻', blocking: true, kind: 'material', requiredDecision: '交付敏感字段清单' }],
  }
  useChatStore.setState((state) => ({ messages: [...state.messages, {
    id: 'waiting-materials', conversationId: 'current', role: 'assistant', content: '等待补充材料。', timestamp: 2,
  }] }))
}
testWindow.enterSupplement = () => useChatStore.getState().setInputText('/requirement 联系人手机号仅显示末四位')
testWindow.showHostResult = () => {
  testWindow.showSpecReview()
  specDraft = {
    ...specDraft!, status: 'ready-for-implementation', specReview: undefined, specResolutionQuestions: [],
    codingStatus: 'ready', codingGenerator: 'java-domain',
    hostVerification: {
      action: 'run', status: 'blocked', summary: '缺少 Maven 依赖 pilot:service:jar:1.0',
      plan: { inputSha256: 'fixture-input', patchSha256: 'fixture-patch', changes: [{ path: 'Approval.java', change: 'modified' }], patchPath: `${project.path}/preview.patch` },
    },
  }
  useAppStore.setState({ rightPanelVisible: true, rightPanelTab: 'requirements' })
}
testWindow.enterHostCommand = () => useChatStore.getState().setInputText('/verify-host run')
testWindow.startLongQuestionTurn = (engine: 'pi' | 'deepseek-harness') => {
  testWindow.setReadingPreview('enhanced', 'light')
  useChatStore.setState({ streamingByConversation: {} })
  testWindow.fixtureChoice = null
  const native = { engine, runId: `question-${engine}`, timestamp: 0 }
  emitChat({ conversationId: 'current', type: 'native_event', nativeEvent: {
    ...native, sequence: 1, type: 'text_delta', messageId: 'checking',
    content: Array.from({ length: 42 }, (_, index) => `第 ${index + 1} 项已检查，继续验证运行结果和依赖配置。`).join('\n\n'),
  } })
  emitChat({ conversationId: 'current', type: 'native_event', nativeEvent: {
    ...native, sequence: 2, type: 'tool_start', toolCallId: 'ask-tool', name: 'ask_user',
    data: { implementation: 'extension', arguments: { question } },
  } })
}
testWindow.requestFixtureChoice = () => emitChat({
  type: 'ask_user_request', conversationId: 'current',
  askUser: {
    id: 'fixture-question', question, requestedAt: Date.now(),
    options: [{ id: 'opt_1', label: '检查启动' }, { id: 'opt_2', label: '检查接口' }],
  },
})
createRoot(document.getElementById('root')!).render(<App />)
setTimeout(() => { testWindow.uiReady = true }, 400)
