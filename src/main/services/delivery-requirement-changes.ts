import type { ContractAnswer, NormalizedRequirement, RequirementChange } from '../../shared/types/delivery-contract'

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

export function requirementChanges(prior: NormalizedRequirement | undefined, current: NormalizedRequirement, answers: ContractAnswer[], priorAnswerIds: string[] = []): RequirementChange[] {
  if (!prior) return []
  const fresh = answers.filter(answer => !priorAnswerIds.includes(answer.id))
  const changes: RequirementChange[] = []
  function compare(kind: RequirementChange['kind'], before: Array<{ id: string; value: unknown }>, after: Array<{ id: string; value: unknown }>) {
    for (const id of new Set([...before, ...after].map(item => item.id))) {
      const oldValue = before.find(item => item.id === id)?.value, newValue = after.find(item => item.id === id)?.value
      if (stable(oldValue) === stable(newValue)) continue
      const supporting = fresh.filter(answer => kind === 'rule' ? answer.scope?.ruleIds.includes(id) : answer.scope?.acceptanceIds.includes(id))
      // New IDs remain visible in the diff, but existing meanings may only change
      // within the host-recorded scope of a fresh answer/revision.
      if (oldValue !== undefined && !supporting.length) throw new Error(`需求变更 ${kind}:${id} 超出本轮回答或修订范围；请单独提交明确修订。`)
      if (oldValue === undefined && !fresh.length) throw new Error(`新增 ${kind}:${id} 需要本轮明确回答或修订。`)
      if (newValue === undefined && kind === 'rule' && !fresh.some(answer => answer.questionId === 'revision' && answer.scope?.ruleIds.includes(id))) throw new Error(`删除规则 ${id} 需要明确的需求修订。`)
      changes.push({ key: `${kind}:${id}`, kind, id, operation: oldValue === undefined ? 'added' : newValue === undefined ? 'removed' : 'modified',
        ...(oldValue !== undefined ? { before: JSON.stringify(oldValue, null, 2) } : {}), ...(newValue !== undefined ? { after: JSON.stringify(newValue, null, 2) } : {}),
        answerIds: (supporting.length ? supporting : fresh).map(answer => answer.id) })
    }
  }
  compare('rule', prior.rules.map(item => ({ id: item.id, value: item })), current.rules.map(item => ({ id: item.id, value: item })))
  compare('acceptance', prior.acceptance.map(item => ({ id: item.id, value: item })), current.acceptance.map(item => ({ id: item.id, value: item })))
  compare('policy', (prior.verificationPolicy ?? []).map(item => ({ id: item.acceptanceId, value: item })), (current.verificationPolicy ?? []).map(item => ({ id: item.acceptanceId, value: item })))
  for (const question of prior.questions) {
    const next = current.questions.find(item => item.id === question.id)
    if (stable(question) === stable(next)) continue
    if (!fresh.some(answer => answer.questionId === question.id || (answer.questionId === 'revision' && (!question.ruleIds.length || question.ruleIds.some(id => answer.scope?.ruleIds.includes(id)))))) throw new Error(`不能移除或改写未回答的问题 ${question.id}。`)
  }
  return changes
}
