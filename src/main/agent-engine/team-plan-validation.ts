import type { SubTask } from '../../shared/types/task'

/** Reject ambiguous ownership and impossible dependency graphs before any worker starts. */
export function validateTeamPlan(tasks: SubTask[]): void {
  if (!Array.isArray(tasks) || !tasks.length) throw new Error('The team plan must contain tasks.')
  const ids = new Set<string>()
  for (const task of tasks) {
    if (!task || typeof task.id !== 'string' || !task.id.trim() || task.id !== task.id.trim() || task.id.length > 120) throw new Error('Every task needs a nonempty, trimmed ID of at most 120 characters.')
    if (ids.has(task.id)) throw new Error(`Duplicate task ID: ${task.id}`)
    ids.add(task.id)
    if (!Array.isArray(task.dependencies) || task.dependencies.some(id => typeof id !== 'string' || !id.trim()) || new Set(task.dependencies).size !== task.dependencies.length) throw new Error(`Invalid dependencies for ${task.id}.`)
  }
  const byId = new Map(tasks.map(task => [task.id, task]))
  const visiting = new Set<string>(), visited = new Set<string>()
  const visit = (id: string) => {
    if (visiting.has(id)) throw new Error(`Circular task dependency at ${id}.`)
    if (visited.has(id)) return
    visiting.add(id)
    for (const dependency of byId.get(id)!.dependencies) {
      if (!ids.has(dependency)) throw new Error(`Task ${id} references missing dependency ${dependency}.`)
      visit(dependency)
    }
    visiting.delete(id)
    visited.add(id)
  }
  tasks.forEach(task => visit(task.id))
}
