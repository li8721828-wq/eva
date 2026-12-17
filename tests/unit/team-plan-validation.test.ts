import { describe, expect, it } from 'vitest'
import { validateTeamPlan } from '../../src/main/agent-engine/team-plan-validation'
import type { SubTask } from '../../src/shared/types/task'

const task = (id: string, dependencies: string[] = []): SubTask => ({ id, dependencies, planId: 'plan', title: id, description: id, status: 'pending' })
describe('team plan preflight', () => {
  it('accepts a dependency graph independent of declaration order', () => expect(() => validateTeamPlan([task('review', ['code']), task('code', ['research']), task('research')])).not.toThrow())
  it.each([
    { tasks: [task('same'), task('same')], message: 'Duplicate task ID' },
    { tasks: [task('a', ['unknown'])], message: 'missing dependency unknown' },
    { tasks: [task('a', ['a'])], message: 'Circular' },
    { tasks: [task('a', ['b']), task('b', ['c']), task('c', ['a'])], message: 'Circular' },
    { tasks: [task('a'), task('b', ['a', 'a'])], message: 'Invalid dependencies' },
    { tasks: [task(' ')], message: 'nonempty' },
    { tasks: [], message: 'contain tasks' },
  ])('rejects $message before worker admission', ({ tasks, message }) => expect(() => validateTeamPlan(tasks)).toThrow(message))
})
