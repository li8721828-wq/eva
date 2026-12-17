import { DELIVERY_CHECKPOINTS, deliveryCheckpointForStatus, isDeliveryCheckpointActive } from '../../shared/types/complex-delivery'
import type { ComplexDeliveryDetail, DeliveryCheckpoint, DeliveryTaskDefinition } from '../../shared/types/complex-delivery'

export type DeliveryNodeId = 'source' | DeliveryCheckpoint | 'acceptance' | 'integration' | 'merge'
export type DeliveryNodeState = 'pending' | 'running' | 'completed' | 'waiting' | 'blocked' | 'failed' | 'stopped'
export type DeliveryWaitReason = 'baseline' | 'analysis' | 'handoff' | 'decision' | 'execution' | 'acceptance' | 'integration' | 'merge' | 'failed' | 'stopped' | 'blocked'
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
  const waitReason: DeliveryWaitReason | undefined = pendingSource ? 'baseline' : current.state === 'failed' ? 'failed'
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
