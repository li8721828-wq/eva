import { DELIVERY_CHECKPOINTS, deliveryCheckpointForStatus, isDeliveryCheckpointActive } from '../../shared/types/complex-delivery'
import type { ComplexDeliveryDetail, DeliveryCheckpoint, DeliveryTaskDefinition } from '../../shared/types/complex-delivery'

export type DeliveryNodeId = 'normalization' | 'specification' | 'dsl' | 'acceptance-tests' | 'formal' | 'source' | DeliveryCheckpoint | 'acceptance' | 'integration' | 'merge'
export type DeliveryNodeState = 'pending' | 'running' | 'completed' | 'waiting' | 'blocked' | 'failed' | 'stopped'
export type DeliveryWaitReason = 'contract' | 'baseline' | 'analysis' | 'handoff' | 'decision' | 'execution' | 'acceptance' | 'integration' | 'merge' | 'failed' | 'stopped' | 'blocked'
export interface DeliveryDashboardNode {
  id: DeliveryNodeId
  state: DeliveryNodeState
  current?: boolean
  document?: string
  versions?: number
  evidence?: number
  detail?: string
}
export interface DeliveryDashboardTask {
  task: DeliveryTaskDefinition
  state: DeliveryNodeState | 'ready' | 'draft'
  waitingFor: string[]
  summary?: string
  files: string[]
  repairing: boolean
}

const DOCUMENTS = { analysis: 'analysisDocument', solution: 'solutionDocument', plan: 'planDocument', tasks: 'tasksDocument', execution: 'executionDocument' } as const

function checkpointState(status: ComplexDeliveryDetail['status']): DeliveryNodeState {
  if (isDeliveryCheckpointActive(status)) return 'running'
  if (status.endsWith('-failed')) return 'failed'
  if (status.endsWith('-blocked') || status.endsWith('-needs-changes')) return 'blocked'
  if (status.endsWith('-stopped') || status.endsWith('-interrupted')) return 'stopped'
  return 'waiting'
}

/** Presentation derived only from host-verified documents and actual runtime records. */
export function deliveryDashboard(run: ComplexDeliveryDetail) {
  const stage = deliveryCheckpointForStatus(run.status)
  const stageIndex = DELIVERY_CHECKPOINTS.indexOf(stage)
  const pendingSource = Boolean(run.source.preflight?.files.length && !run.source.confirmed)
  const nodes: DeliveryDashboardNode[] = [{ id: 'source', state: pendingSource ? 'waiting' : 'completed', current: pendingSource }]
  for (const [index, id] of DELIVERY_CHECKPOINTS.entries()) {
    const visible = index <= stageIndex
    const record = visible ? run[id] : undefined
    const document = visible ? run[DOCUMENTS[id]] : undefined
    const candidate = document ? record?.candidates.at(-1) : undefined
    const approved = document && candidate?.review?.verdict === 'pass' && (index < stageIndex || run.status === `${id}-passed`)
    nodes.push({ id, state: approved ? 'completed' : index === stageIndex && !pendingSource ? checkpointState(run.status) : 'pending',
      current: index === stageIndex && !pendingSource && !approved, document, versions: record?.candidates.length,
      evidence: candidate ? candidate.evidence.length + (candidate.review?.evidence.length ?? 0) : undefined,
      detail: index === stageIndex ? record?.error || candidate?.review?.summary : undefined })
  }
  const execution = run.execution?.candidates.at(-1)
  const basis = run.manualAcceptance?.basis
  const executionPassed = nodes.find(node => node.id === 'execution')?.state === 'completed' && basis?.id === execution?.id
    && basis?.sha256 === execution?.sha256 && basis?.patchSha256 === execution?.executionResult?.patchSha256 && Boolean(basis)
  const decision = executionPassed ? run.manualAcceptance?.decision : undefined
  const accepted = decision?.verdict.outcome === 'accepted'
  const integration = accepted && run.integrationCheck?.acceptanceId === decision.id ? run.integrationCheck : undefined
  const merged = Boolean(run.merged && run.mergeReceipt)
  nodes.push({ id: 'acceptance', state: merged || accepted ? 'completed' : executionPassed ? 'waiting' : 'pending' })
  nodes.push({ id: 'integration', state: merged || integration?.status === 'passed' ? 'completed'
    : integration?.status === 'checking' ? 'running' : integration && integration.status !== 'interrupted' ? 'blocked'
      : integration?.status === 'interrupted' ? 'stopped' : accepted ? 'waiting' : 'pending', detail: integration?.error })
  nodes.push({ id: 'merge', state: merged ? 'completed' : integration?.status === 'passed' ? 'waiting' : 'pending' })
  const contract = run.contract
  if (contract) {
    const visibleState = (phase: typeof contract.phase): DeliveryNodeState => contract.phase !== phase ? 'pending'
      : run.finalizing === 'contract' ? 'running' : contract.state === 'failed' ? 'failed'
        : ['stopped', 'interrupted'].includes(contract.state) ? 'stopped' : contract.state === 'blocked' ? 'blocked' : 'waiting'
    const normalized = Boolean(contract.confirmedRequirement && contract.requirement?.id === contract.confirmedRequirement.id && contract.requirement.sha256 === contract.confirmedRequirement.sha256)
    nodes.unshift({ id: 'normalization', state: normalized ? 'completed' : visibleState('normalization'),
      document: contract.requirement ? JSON.stringify(contract.requirement.data) : undefined, detail: contract.phase === 'normalization' ? contract.error : undefined })
    const insert = nodes.findIndex(node => node.id === 'plan')
    nodes.splice(insert, 0,
      { id: 'specification', state: contract.specification?.review.verdict === 'pass' ? 'completed' : visibleState('specification'), document: contract.specification ? JSON.stringify(contract.specification.data) : undefined },
      { id: 'dsl', state: contract.dsl?.review.verdict === 'pass' ? 'completed' : visibleState('dsl'), document: contract.dsl ? JSON.stringify(contract.dsl.data) : undefined })
    if (contract.version === 2) nodes.splice(nodes.findIndex(node => node.id === 'execution'), 0,
      { id: 'acceptance-tests', state: contract.acceptanceSuite?.review.verdict === 'pass' ? 'completed' : visibleState('acceptance-tests'), document: contract.acceptanceSuite ? JSON.stringify(contract.acceptanceSuite.data) : undefined })
    const formalIndex = nodes.findIndex(node => node.id === 'acceptance')
    const formalValid = Boolean(run.manualAcceptance && contract.formal && contract.formal.status !== 'blocked'
      && run.manualAcceptance.basis.formalSha256 === contract.formal.sha256)
    nodes.splice(formalIndex, 0, { id: 'formal', state: formalValid ? 'completed' : visibleState('formal'), detail: contract.formal?.error || (contract.phase === 'formal' ? contract.error : undefined) })
    const pendingContract = !normalized ? 'normalization' : run.finalizing === 'contract' || contract.state !== 'completed' ? contract.phase
      : run.status === 'solution-passed' && !contract.specification ? 'specification' : run.status === 'solution-passed' && !contract.dsl ? 'dsl'
        : run.status === 'execution-passed' && !formalValid ? 'formal' : undefined
    if (pendingContract) {
      for (const node of nodes) node.current = false
      const selected = nodes.find(node => node.id === pendingContract)!
      selected.current = true
      selected.detail = contract.error || selected.detail
    }
  }
  const current = nodes.find(node => node.current) ?? nodes.find(node => node.state !== 'completed') ?? nodes.at(-1)!
  current.current = true
  if (run.queued) current.state = 'waiting'

  // Detail only exposes current documents; old downstream records can remain archived in the run.
  const taskCandidate = stageIndex >= 3 && run.tasksDocument ? run.tasks?.candidates.at(-1) : undefined
  const taskSource = taskCandidate?.taskOutline ? taskCandidate.review?.verdict === 'pass' ? 'approved' : 'draft' : 'missing'
  const savedProgress = run.execution?.progress
  const progress = stageIndex === 4 && taskSource === 'approved' && savedProgress && taskCandidate
    && savedProgress.upstream.id === taskCandidate.id && savedProgress.upstream.sha256 === taskCandidate.sha256 ? savedProgress : undefined
  const candidate = stageIndex === 4 && run.executionDocument ? run.execution?.candidates.at(-1) : undefined
  const result = taskSource === 'approved' && candidate?.upstream?.id === taskCandidate?.id
    && candidate?.upstream?.sha256 === taskCandidate?.sha256 ? candidate?.executionResult : undefined
  const records = progress?.tasks ?? result?.tasks ?? []
  const completed = new Set(records.map(task => task.id))
  const repair = progress?.repair
  for (const id of repair?.taskIds ?? []) if (!repair?.completedIds.includes(id)) completed.delete(id)
  const tasks: DeliveryDashboardTask[] = (taskCandidate?.taskOutline?.tasks ?? []).map(task => {
    const waitingFor = task.dependsOn.filter(id => !completed.has(id))
    const record = records.find(entry => entry.id === task.id)
    const currentTask = progress?.currentTaskId === task.id && (!run.execution?.activity || run.execution.activity === 'tasks')
    const state = taskSource === 'draft' ? 'draft' : completed.has(task.id) ? 'completed'
      : currentTask ? checkpointState(run.status) : waitingFor.length ? 'pending' : 'ready'
    return { task, state, waitingFor, summary: record?.summary, files: record?.files ?? [], repairing: Boolean(repair?.taskIds.includes(task.id)) }
  })
  const planCandidate = stageIndex >= 2 && run.planDocument ? run.plan?.candidates.at(-1) : undefined
  const waitReason: DeliveryWaitReason | undefined = ['normalization', 'specification', 'dsl', 'acceptance-tests', 'formal'].includes(current.id) ? 'contract' : pendingSource ? 'baseline' : current.state === 'failed' ? 'failed'
    : current.state === 'stopped' ? 'stopped' : current.state === 'blocked' ? 'blocked'
      : run.status.endsWith('-needs-decision') ? 'decision'
        : run.advancing && current.state !== 'running' ? 'handoff'
          : run.status === 'awaiting-analysis' ? 'analysis'
            : run.status === 'tasks-passed' ? 'execution'
              : current.state === 'waiting' && (current.id === 'acceptance' || current.id === 'integration' || current.id === 'merge') ? current.id : undefined
  const liveActivity = isDeliveryCheckpointActive(run.status) && run.liveActivity?.checkpoint === stage
    && (stage !== 'execution' || run.execution?.activity === 'tasks' || run.execution?.activity === 'review')
    && run.liveActivity.role === (run.status.startsWith('checking-') ? 'checker' : 'author') ? run.liveActivity : undefined
  return { nodes, current, completedNodes: nodes.filter(node => node.state === 'completed').length, tasks, taskSource,
    waitReason, liveActivity,
    completedTasks: tasks.filter(task => task.state === 'completed').length,
    milestones: planCandidate?.planOutline?.milestones ?? [], planApproved: planCandidate?.review?.verdict === 'pass',
    executionActivity: stageIndex === 4 ? run.execution?.activity : undefined,
    currentTask: !run.execution?.activity || run.execution.activity === 'tasks'
      ? tasks.find(task => task.task.id === progress?.currentTaskId && task.state !== 'completed') : undefined,
  }
}
