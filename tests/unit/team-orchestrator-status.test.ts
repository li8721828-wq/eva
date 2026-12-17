import { describe, expect, it, vi } from 'vitest'
import { TeamOrchestrator, evaluateTaskPlanStatus, validateTextArtifact } from '../../src/main/agent-engine/team-orchestrator'
import type { SubTask } from '../../src/shared/types/task'

const subtask = (status: SubTask['status']): SubTask => ({
  id: status,
  planId: 'plan',
  title: 'Task',
  description: 'Task',
  status,
  dependencies: [],
})

describe('team plan completion status', () => {
  it('repairs a rejected plan once before workers are admitted', async () => {
    const model = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ subtasks: [subtask('pending'), subtask('pending')] }) })
      .mockResolvedValueOnce({ content: JSON.stringify({ subtasks: [{ ...subtask('pending'), id: 'first' }, { ...subtask('pending'), id: 'second', dependencies: ['first'] }] }) })
    const team = new TeamOrchestrator({ leader: { id: 'leader', model: 'mock', providerId: 'fixture', tools: [], systemPrompt: '' }, workers: [], maxSubtasks: 8,
      providerForAgent: () => ({ chatComplete: model }), contextManager: { getDurableMemory: () => undefined } } as never)
    const plan = await (team as any).createTaskPlan('implement and review', [])
    expect(plan.subtasks.map((task: SubTask) => task.id)).toEqual(['first', 'second'])
    expect(model).toHaveBeenCalledTimes(2)
    expect(model.mock.calls[1][0].messages.at(-1).content).toContain('Duplicate task ID')
  })

  it('rejects an invalid saved plan before assigning a worker', async () => {
    const team = new TeamOrchestrator({ leader: { tools: [] }, workers: [] } as never)
    const events = []
    for await (const event of team.run({ goal: 'resume', messages: [], plan: { id: 'plan', subtasks: [subtask('pending'), subtask('pending')], goal: 'resume', status: 'in_progress', createdAt: 0 } })) events.push(event)
    expect(events.some(event => event.type === 'task_assigned')).toBe(false)
    expect(events.find(event => event.type === 'error')).toMatchObject({ error: expect.stringContaining('Duplicate task ID') })
  })
  it('requires every subtask to be completed', () => {
    expect(evaluateTaskPlanStatus([subtask('completed')])).toBe('completed')
    expect(evaluateTaskPlanStatus([subtask('completed'), subtask('failed')])).toBe('failed')
    expect(evaluateTaskPlanStatus([subtask('pending')])).toBe('failed')
    expect(evaluateTaskPlanStatus([])).toBe('failed')
  })
})

describe('task artifact validation', () => {
  it('rejects empty-structure markdown and accepts a sourced report', () => {
    expect(validateTextArtifact('report.md', 'just notes')).toEqual([
      'report.md: content is too short to be a usable artifact',
      'report.md: Markdown has no heading',
    ])
    expect(validateTextArtifact('report.md', '# Findings\n\nEvidence is documented at https://example.com/source.', true)).toEqual([])
  })

  it('validates JSON and YAML structure', () => {
    expect(validateTextArtifact('result.json', '{ invalid json content }')).toContain('result.json: invalid JSON')
    expect(validateTextArtifact('result.yaml', 'plain text without entries')).toContain('result.yaml: YAML has no mapping or list entry')
    expect(validateTextArtifact('result.yaml', 'name: completed\nitems:\n  - one')).toEqual([])
  })

  it('rejects leaked tool protocol markup instead of treating it as a report', () => {
    expect(validateTextArtifact('report.md', '# Report\n\n<|DSML|tool_calls><|invoke name="read_file"|>')).toContain(
      'report.md: contains unparsed tool-protocol markup',
    )
  })
})
