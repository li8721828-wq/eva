import { describe, expect, it } from 'vitest'
import { deliveryDashboard } from '../../src/renderer/lib/delivery-dashboard'
import { DELIVERY_CHECKPOINTS } from '../../src/shared/types/complex-delivery'
import type { ComplexDeliveryDetail, DeliveryCheckpoint, DeliveryTaskDefinition } from '../../src/shared/types/complex-delivery'

const hash = 'a'.repeat(64)
const tasks: DeliveryTaskDefinition[] = ['T-01', 'T-02', 'T-03', 'T-04'].map((id, i) => ({
  id, milestoneId: 'M-01', title: `任务 ${id}`, kind: i === 1 ? 'change' : 'verify', goal: '核对退款',
  dependsOn: i === 1 ? ['T-01'] : i === 2 ? ['T-02'] : [], changeScope: i === 1 ? [{ kind: 'file', path: 'src/refund.ts' }] : [],
  acceptanceIds: ['AC-01'], completion: '记录退款结果', verification: { method: '退款测试', expected: '仅一条记录', effects: [] },
}))

function fixture(status: ComplexDeliveryDetail['status'] = 'executing-delivery'): ComplexDeliveryDetail {
  const run: ComplexDeliveryDetail = { id: 'run', title: '退款交付', requirement: '退款一次', workspaceId: 'project', sourceConversationId: 'chat', createdAt: 1,
    status, source: { repositoryRoot: '/project', workingDirectory: '/project', branch: 'feature/refund', commit: 'a'.repeat(40), confirmed: 'commit' } }
  for (const stage of DELIVERY_CHECKPOINTS) {
    run[stage] = { authorSessionId: `${stage}-author`, checkerSessionId: `${stage}-checker`, decisions: [], candidates: [{
      id: stage, sha256: hash, evidence: [], openQuestions: [], upstream: stage === 'analysis' ? undefined : { id: DELIVERY_CHECKPOINTS[DELIVERY_CHECKPOINTS.indexOf(stage) - 1], sha256: hash },
      review: { verdict: 'pass', summary: '核对通过', findings: [], evidence: [] },
    }] }
    run[`${stage}Document` as `${DeliveryCheckpoint}Document`] = `# ${stage}`
  }
  run.tasks!.candidates[0].taskOutline = { tasks }
  run.plan!.candidates[0].planOutline = { baseline: '测试', milestones: [{ id: 'M-01', title: '完成退款交付', dependsOn: [], deliverable: '退款幂等', acceptanceIds: ['AC-01'],
    verification: { method: '退款测试', effects: [], environment: 'read-only', setup: '本地夹具', evidenceIds: [] }, rollbackWhen: '发生重复' }] }
  run.execution!.activity = 'tasks'
  run.execution!.progress = { attemptId: 'attempt', upstream: { id: 'tasks', sha256: hash }, patchSha256: hash,
    tasks: [{ id: 'T-01', summary: '基线已记录', files: [] }], currentTaskId: 'T-02' }
  run.execution!.candidates[0].executionResult = { baselineCommit: run.source.commit, patchSha256: hash, files: ['src/refund.ts'],
    tasks: tasks.map(task => ({ id: task.id, summary: '实际任务记录', files: [] })), verification: { status: 'passed', command: 'node --test', snapshot: hash, output: '# pass 1' } }
  return run
}

describe('delivery dashboard derives real nodes and upcoming tasks', () => {
  it('adds contract gates only to new records and prioritizes normalization before a dirty baseline', () => {
    const run = fixture('awaiting-analysis')
    expect(deliveryDashboard(run).nodes).toHaveLength(9)
    run.source.confirmed = undefined
    run.source.preflight = { fingerprint: hash, capturedAt: 1, files: [{ path: 'pending.ts', status: ' M' }] }
    run.contract = { version: 1, phase: 'normalization', state: 'awaiting-answers', answers: [] }
    const dashboard = deliveryDashboard(run)
    expect(dashboard.nodes.map(node => node.id)).toEqual(['normalization', 'source', 'analysis', 'solution', 'specification', 'dsl', 'plan', 'tasks', 'execution', 'formal', 'acceptance', 'integration', 'merge'])
    expect(dashboard.current.id).toBe('normalization')
    expect(dashboard.waitReason).toBe('contract')
    expect(dashboard.nodes.find(node => node.id === 'formal')?.state).toBe('pending')
  })
  it('keeps stale formal evidence out of completed nodes until the host supplies current acceptance', () => {
    const run = fixture('execution-passed')
    run.contract = { version: 1, phase: 'formal', state: 'blocked', answers: [],
      requirement: { id: 'requirement', sha256: hash, basisSha256: hash, review: { verdict: 'pass', summary: '受控夹具' }, data: { template: 'software', chapters: [], rules: [], acceptance: [], questions: [] } },
      confirmedRequirement: { id: 'requirement', sha256: hash },
      specification: { id: 'specification', sha256: hash, basisSha256: hash, review: { verdict: 'pass', summary: '受控夹具' }, data: { overview: '受控夹具', items: [] } },
      dsl: { id: 'dsl', sha256: hash, basisSha256: hash, review: { verdict: 'pass', summary: '受控夹具' }, data: { version: 1, declarations: [], outsideDsl: [], formalProperties: [] } },
      formal: { id: 'formal', sha256: hash, basisSha256: hash, status: 'satisfied', properties: [] } }
    expect(deliveryDashboard(run).current).toMatchObject({ id: 'formal', state: 'blocked' })
    run.manualAcceptance = { basis: { id: 'execution', sha256: hash, patchSha256: hash, formalSha256: hash }, scenarios: [], verification: run.execution!.candidates[0].executionResult!.verification! }
    run.contract.state = 'completed'
    expect(deliveryDashboard(run).nodes.find(node => node.id === 'formal')?.state).toBe('completed')
    expect(deliveryDashboard(run).current.id).toBe('acceptance')
  })
  it('distinguishes user gates from handoff and filters stale or stopped live activity', () => {
    const run = fixture('tasks-passed')
    expect(deliveryDashboard(run).waitReason).toBe('execution')
    run.status = 'plan-passed'
    run.advancing = true
    expect(deliveryDashboard(run).waitReason).toBe('handoff')
    run.status = 'checking-analysis'
    run.liveActivity = { checkpoint: 'analysis', role: 'checker', startedAt: 1, request: 2, sourceCitations: 1, savedSections: 0, events: [{ kind: 'model', at: 2 }] }
    expect(deliveryDashboard(run).liveActivity).toBe(run.liveActivity)
    run.status = 'analysis-interrupted'
    expect(deliveryDashboard(run).liveActivity).toBeUndefined()
    expect(deliveryDashboard(run).waitReason).toBe('stopped')
    run.status = 'checking-solution'
    expect(deliveryDashboard(run).liveActivity).toBeUndefined()
    run.status = 'analyzing'
    expect(deliveryDashboard(run).liveActivity).toBeUndefined()
  })
  it('shows actual current work and pending dependencies without inferring future completion', () => {
    const result = deliveryDashboard(fixture())
    expect(result.current.id).toBe('execution')
    expect(result.executionActivity).toBe('tasks')
    expect(result.completedNodes).toBe(5)
    expect(result.tasks.map(item => item.state)).toEqual(['completed', 'running', 'pending', 'ready'])
    expect(result.tasks[2].waitingFor).toEqual(['T-02'])
    expect(result.currentTask?.task.id).toBe('T-02')
    expect(result.nodes.find(node => node.id === 'acceptance')?.state).toBe('pending')
  })

  it.each(['analysis-needs-changes', 'analysis-failed'] as const)('hides archived downstream documents and tasks after %s', status => {
    const result = deliveryDashboard(fixture(status))
    expect(result.current.id).toBe('analysis')
    expect(result.nodes.find(node => node.id === 'tasks')).toMatchObject({ state: 'pending', document: undefined })
    expect(result.tasks).toEqual([])
    expect(result.milestones).toEqual([])
    expect(result.completedNodes).toBe(1)
  })

  it('labels unapproved tasks as drafts and ignores stale execution progress', () => {
    const run = fixture('checking-tasks')
    run.tasks!.candidates[0].review = undefined
    let result = deliveryDashboard(run)
    expect(result.taskSource).toBe('draft')
    expect(result.tasks.every(task => task.state === 'draft')).toBe(true)
    expect(result.completedTasks).toBe(0)
    run.status = 'executing-delivery'
    run.tasks!.candidates[0].review = { verdict: 'pass', summary: '通过', findings: [], evidence: [] }
    run.execution!.progress!.upstream.id = 'old-tasks'
    run.executionDocument = undefined
    result = deliveryDashboard(run)
    expect(result.completedTasks).toBe(0)
    expect(result.currentTask).toBeUndefined()
  })

  it('shows failures and stops at the recorded task, never as live work', () => {
    const run = fixture('execution-failed')
    expect(deliveryDashboard(run).tasks[1].state).toBe('failed')
    run.status = 'execution-interrupted'
    const result = deliveryDashboard(run)
    expect(result.current.state).toBe('stopped')
    expect(result.tasks[1].state).toBe('stopped')
    expect(result.nodes.some(node => node.state === 'running')).toBe(false)
  })

  it('counts pending repairs independently of old completed task records', () => {
    const run = fixture()
    run.execution!.progress!.tasks = tasks.map(task => ({ id: task.id, summary: '上轮已执行', files: [] }))
    run.execution!.progress!.repair = { basisId: 'execution', taskIds: ['T-02', 'T-03'], completedIds: ['T-02'] }
    run.execution!.progress!.currentTaskId = 'T-03'
    let result = deliveryDashboard(run)
    expect(result.completedTasks).toBe(3)
    expect(result.tasks[2]).toMatchObject({ state: 'running', repairing: true })
    run.execution!.activity = 'verification'
    result = deliveryDashboard(run)
    expect(result.currentTask).toBeUndefined()
  })

  it('separates manual acceptance, integration and merge and rejects stale acceptance checks', () => {
    const run = fixture('execution-passed')
    run.manualAcceptance = { basis: { id: 'execution', sha256: hash, patchSha256: hash }, scenarios: [], verification: run.execution!.candidates[0].executionResult!.verification! }
    expect(deliveryDashboard(run).current.id).toBe('acceptance')
    run.manualAcceptance.decision = { id: 'accepted', basis: run.manualAcceptance.basis, decidedAt: 1, verdict: { outcome: 'accepted', confirmedIds: ['AC-01'] } }
    run.integrationCheck = { status: 'passed', branch: 'feature/refund', acceptanceId: 'stale' }
    expect(deliveryDashboard(run).current.id).toBe('integration')
    expect(deliveryDashboard(run).nodes.at(-1)?.state).toBe('pending')
    run.integrationCheck.acceptanceId = 'accepted'
    expect(deliveryDashboard(run).current.id).toBe('merge')
    run.integrationCheck.status = 'stale'
    expect(deliveryDashboard(run).current).toMatchObject({ id: 'integration', state: 'blocked' })
    run.executionDocument = undefined
    expect(deliveryDashboard(run).nodes.find(node => node.id === 'acceptance')?.state).toBe('pending')
  })

  it('shows a baseline choice and planned milestones without inventing implementation tasks', () => {
    const run = fixture('awaiting-analysis')
    run.source.confirmed = undefined
    run.source.preflight = { fingerprint: hash, capturedAt: 1, files: [{ path: 'refund.ts', status: ' M' }] }
    expect(deliveryDashboard(run).current).toMatchObject({ id: 'source', state: 'waiting' })
    expect(deliveryDashboard(run).waitReason).toBe('baseline')
    run.source.confirmed = 'commit'
    run.status = 'plan-passed'
    const result = deliveryDashboard(run)
    expect(result.current.id).toBe('tasks')
    expect(result.milestones.map(item => item.id)).toEqual(['M-01'])
    expect(result.taskSource).toBe('missing')
  })
})
