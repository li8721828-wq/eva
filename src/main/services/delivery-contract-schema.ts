import { createHash } from 'node:crypto'
import type { ContractAnswer, DeliveryBusinessDsl, DeliverySpecification, FormalTransitionProperty, NormalizedRequirement, RequirementCitation } from '../../shared/types/delivery-contract'
import { REQUIREMENT_CHAPTERS } from '../../shared/types/delivery-contract'
import type { DeliveryMaterialAccess } from './delivery-material-types'
import { deliveryExecutionPath } from './delivery-execution-worktree'
import { requirementChanges } from './delivery-requirement-changes'

export const contractHash = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex')
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a structured contract object.')
  return value as Record<string, unknown>
}
export function contractText(value: unknown, max = 4000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`Contract text must contain 1–${max} characters.`)
  return value.trim()
}
export function contractList<T>(value: unknown, parse: (item: unknown) => T, max = 100): T[] {
  if (!Array.isArray(value) || value.length > max) throw new Error('Invalid or oversized contract list.')
  return value.map(parse)
}
function unique(ids: string[]) { if (new Set(ids).size !== ids.length) throw new Error('Duplicate contract identifiers.'); return ids }
function identifier(value: unknown, prefix: string) {
  const id = contractText(value, 40)
  if (!new RegExp(`^${prefix}-[0-9]{2,6}$`).test(id)) throw new Error(`Use a stable ${prefix} identifier.`)
  return id
}
function references(value: unknown, allowed: string[], nonempty = true): string[] {
  const ids = unique(contractList(value, value => contractText(value, 40)))
  if ((nonempty && !ids.length) || ids.some(id => !allowed.includes(id))) throw new Error('Missing or unknown upstream contract reference.')
  return ids
}
export function validateNormalizedRequirement(value: unknown, original: string, materials: DeliveryMaterialAccess | undefined,
  answers: ContractAnswer[], prior?: NormalizedRequirement, context?: { version: 1 | 2; priorAnswerIds?: string[] }): NormalizedRequirement {
  const data = record(value)
  if (data.template !== 'software' && data.template !== 'erp') throw new Error('Select a supported requirement template.')
  const chapters = contractList(data.chapters, entry => {
    const item = record(entry)
    if (!Number.isSafeInteger(item.number)) throw new Error('Invalid requirement chapter.')
    return { number: item.number as number, text: contractText(item.text, 8000) }
  }, 9)
  if (chapters.length !== 9 || chapters.some((chapter, index) => chapter.number !== index + 1)) throw new Error('Include all nine requirement chapters in order.')
  const rules = contractList(data.rules, entry => {
    const item = record(entry)
    const origin = item.origin
    if (!['input-stated', 'user-confirmed', 'proposed', 'not-applicable'].includes(String(origin))) throw new Error('Invalid rule origin.')
    const citations = contractList<RequirementCitation>(item.citations, entry => {
      const cite = record(entry)
      const materialId = contractText(cite.materialId, 100)
      const material = materials?.manifest.find(material => material.id === materialId)
      if (material?.kind === 'image') {
        if (cite.imageSha256 !== material.sha256 || cite.start !== undefined || cite.end !== undefined) throw new Error('Image citations must bind the archived image digest without invented text offsets.')
        return { materialId, imageSha256: material.sha256 }
      }
      if (cite.imageSha256 !== undefined) throw new Error('Image citation does not reference an archived image.')
      const length = materialId === 'input' ? original.length : materials?.manifest.find(material => material.id === materialId && material.kind !== 'image')?.characters
      if (length === undefined || !Number.isSafeInteger(cite.start) || !Number.isSafeInteger(cite.end)
        || (cite.start as number) < 0 || (cite.end as number) <= (cite.start as number) || (cite.end as number) > length) throw new Error('Rule citation does not reference archived material text.')
      return { materialId, start: cite.start as number, end: cite.end as number }
    })
    const answerId = item.answerId === undefined ? undefined : contractText(item.answerId, 100)
    if (origin === 'user-confirmed' && !answers.some(answer => answer.id === answerId)) throw new Error('A confirmed rule requires a real user answer.')
    if ((origin === 'input-stated' || origin === 'not-applicable') && !citations.length && !answers.some(answer => answer.id === answerId)) throw new Error('A rule requires an actual input or answer citation.')
    return { id: identifier(item.id, 'BR'), text: contractText(item.text), origin: origin as NormalizedRequirement['rules'][number]['origin'], citations, ...(answerId ? { answerId } : {}) }
  })
  if (!rules.length) throw new Error('Include at least one sourced business rule.')
  const ruleIds = unique(rules.map(rule => rule.id))
  const acceptance = contractList(data.acceptance, entry => {
    const item = record(entry)
    if (!['normal', 'rejection', 'reverse'].includes(String(item.kind))) throw new Error('Include a supported acceptance scenario kind.')
    return { id: identifier(item.id, 'AC'), ruleIds: references(item.ruleIds, ruleIds), kind: item.kind as 'normal' | 'rejection' | 'reverse',
      scenario: contractText(item.scenario), preconditions: contractText(item.preconditions), input: contractText(item.input),
      expected: contractText(item.expected), verification: contractText(item.verification) }
  }, 20)
  unique(acceptance.map(item => item.id))
  if (!acceptance.length) throw new Error('Include observable acceptance scenarios.')
  const questions = contractList(data.questions, entry => {
    const item = record(entry)
    if (!['high', 'medium', 'low'].includes(String(item.severity)) || typeof item.blocking !== 'boolean') throw new Error('State each question risk and blocking status.')
    if (item.severity === 'high' && !item.blocking) throw new Error('High risk business questions must block publication.')
    const options = contractList(item.options, entry => { const option = record(entry); return { id: contractText(option.id, 20), text: contractText(option.text) } }, 5)
    unique(options.map(option => option.id))
    return { id: identifier(item.id, 'Q'), title: contractText(item.title), impact: contractText(item.impact),
      severity: item.severity as 'high' | 'medium' | 'low', blocking: item.blocking, ruleIds: references(item.ruleIds, ruleIds, false), options }
  })
  unique(questions.map(question => question.id))
  if (rules.some(rule => rule.origin === 'proposed' && !questions.some(question => question.ruleIds.includes(rule.id)))) throw new Error('Every proposed default needs an explicit user question; it cannot silently become confirmed.')
  // Stable identifiers cannot silently be reused for changed meanings during clarification.
  if (prior && context?.version !== 2) for (const rule of prior.rules) {
    const current = rules.find(item => item.id === rule.id)
    if (!current) throw new Error(`Preserve rule ${rule.id}; changes require an explicit revision.`)
    if (current.text !== rule.text && !answers.some(answer => !prior.rules.some(old => old.answerId === answer.id))) throw new Error('Do not rewrite a rule without a new user answer.')
  }
  const verificationPolicy = data.verificationPolicy === undefined ? undefined : contractList(data.verificationPolicy, entry => {
    const item = record(entry)
    if (!['required', 'optional', 'not-applicable'].includes(String(item.formal))) throw new Error('State a supported formal verification policy.')
    return { acceptanceId: references([item.acceptanceId], acceptance.map(item => item.id))[0], formal: item.formal as 'required' | 'optional' | 'not-applicable', rationale: contractText(item.rationale) }
  }, 20)
  if (verificationPolicy) unique(verificationPolicy.map(item => item.acceptanceId))
  if (context?.version === 2 && (!verificationPolicy || acceptance.some(item => !verificationPolicy.some(policy => policy.acceptanceId === item.id)))) throw new Error('每项验收必须先声明并确认形式化验证策略。')
  const result: NormalizedRequirement = { template: data.template, chapters, rules, acceptance, questions, ...(verificationPolicy ? { verificationPolicy } : {}) }
  if (context?.version === 2) requirementChanges(prior, result, answers, context.priorAnswerIds)
  return result
}
export function assertRequirementReady(data: NormalizedRequirement) {
  if (data.questions.length || data.rules.some(rule => rule.origin === 'proposed')) throw new Error('Resolve all business questions and proposed defaults before publishing.')
  if (!data.acceptance.some(item => item.kind === 'normal') || !data.acceptance.some(item => item.kind === 'rejection')) throw new Error('Include normal and rejection acceptance scenarios.')
  if (data.template === 'erp' && !data.acceptance.some(item => item.kind === 'reverse') && !data.rules.some(rule => rule.origin === 'not-applicable')) throw new Error('ERP requirements need a reverse/recovery acceptance case or a sourced inapplicability decision.')
}
export function validateSpecification(value: unknown, requirement: NormalizedRequirement): DeliverySpecification {
  const data = record(value)
  const items = contractList(data.items, entry => {
    const item = record(entry)
    return { id: identifier(item.id, 'SPEC'), ruleIds: references(item.ruleIds, requirement.rules.map(rule => rule.id)),
      acceptanceIds: references(item.acceptanceIds, requirement.acceptance.map(item => item.id)), requirement: contractText(item.requirement),
      implementation: contractText(item.implementation), verification: contractText(item.verification) }
  })
  unique(items.map(item => item.id))
  if (!items.length || requirement.acceptance.some(item => !items.some(spec => spec.acceptanceIds.includes(item.id)))
    || requirement.rules.filter(rule => rule.origin !== 'not-applicable').some(rule => !items.some(spec => spec.ruleIds.includes(rule.id)))) throw new Error('Specification must cover every approved rule and acceptance ID.')
  return { overview: contractText(data.overview, 12000), items }
}
export function validateBusinessDsl(value: unknown, spec: DeliverySpecification, requirement: NormalizedRequirement): DeliveryBusinessDsl {
  const data = record(value)
  if (data.version !== 1) throw new Error('Unsupported business DSL version.')
  const specIds = spec.items.map(item => item.id)
  const declarations = contractList(data.declarations, entry => {
    const item = record(entry)
    if (!['entity', 'state', 'command', 'guard', 'event'].includes(String(item.kind))) throw new Error('Unknown DSL declaration kind.')
    return { id: identifier(item.id, 'DSL'), kind: item.kind as DeliveryBusinessDsl['declarations'][number]['kind'],
      specificationIds: references(item.specificationIds, specIds), semantics: contractText(item.semantics) }
  })
  unique(declarations.map(item => item.id))
  const outsideDsl = contractList(data.outsideDsl, entry => { const item = record(entry); return {
    specificationId: references([item.specificationId], specIds)[0], reason: contractText(item.reason), verification: contractText(item.verification) } })
  unique(outsideDsl.map(item => item.specificationId))
  if (specIds.some(id => !declarations.some(item => item.specificationIds.includes(id)) && !outsideDsl.some(item => item.specificationId === id))) throw new Error('DSL coverage must retain all specification items, including unsupported requirements.')
  const formalProperties = contractList(data.formalProperties, entry => {
    const item = record(entry), target = record(item.target)
    if (item.kind !== 'terminal-state' || typeof item.required !== 'boolean') throw new Error('Only explicit terminal-state properties are supported by this adapter.')
    const acceptanceIds = references(item.acceptanceIds, requirement.acceptance.map(item => item.id))
    if (requirement.verificationPolicy) {
      const policies = acceptanceIds.map(id => requirement.verificationPolicy!.find(policy => policy.acceptanceId === id)!)
      if (policies.some(policy => !policy || policy.formal === 'not-applicable') || item.required !== policies.some(policy => policy.formal === 'required')) throw new Error('DSL 不得降低或改写已确认的验证策略。')
    }
    const states = unique(contractList(item.states, value => contractText(value, 80), 16))
    const events = unique(contractList(item.events, value => contractText(value, 80), 16))
    const terminal = contractText(item.terminal, 80)
    if (!states.length || !events.length || !states.includes(terminal)) throw new Error('The finite model needs states, events and a terminal witness.')
    const transitions = contractList(item.transitions, entry => { const row = record(entry); return {
      state: references([row.state], states)[0], event: references([row.event], events)[0], next: references([row.next], states)[0],
      actions: contractList(row.actions, value => contractText(value, 80), 16) } }, 256)
    if (transitions.length !== states.length * events.length) throw new Error('The transition model must cover the complete declared input domain.')
    unique(transitions.map(row => JSON.stringify([row.state, row.event])))
    const exportName = contractText(target.exportName, 80)
    if (!/^[A-Za-z_$][\w$]*$/.test(exportName)) throw new Error('Use a literal exported reducer name.')
    let integration: FormalTransitionProperty['integration']
    if (item.integration !== undefined) {
      const entrypoint = record(record(item.integration).entrypoint)
      const name = contractText(entrypoint.exportName, 80)
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new Error('Use a literal business entry export name.')
      integration = { entrypoint: { path: deliveryExecutionPath(entrypoint.path), exportName: name } }
      if (integration.entrypoint.path === deliveryExecutionPath(target.path)) throw new Error('业务入口必须独立于被证明函数，不能把直接调用函数的测试冒充接入检查。')
    }
    if (requirement.verificationPolicy && !integration) throw new Error('形式化性质必须声明真实业务入口用于接入验证。')
    return { id: identifier(item.id, 'P'), kind: 'terminal-state', required: item.required, acceptanceIds,
      target: { path: deliveryExecutionPath(target.path), exportName }, states, events, terminal, transitions, ...(integration ? { integration } : {}) } satisfies FormalTransitionProperty
  }, 10)
  unique(formalProperties.map(item => item.id))
  const noFormalPropertiesReason = data.noFormalPropertiesReason === undefined ? undefined : contractText(data.noFormalPropertiesReason)
  if (!formalProperties.length && !noFormalPropertiesReason) throw new Error('Explain why no supported formal property applies; do not omit critical verification.')
  if (requirement.verificationPolicy?.some(policy => policy.formal === 'required' && !formalProperties.some(property => property.acceptanceIds.includes(policy.acceptanceId)))) throw new Error('必须证明的验收缺少性质，不能以不适用理由跳过。')
  return { version: 1, declarations, outsideDsl, formalProperties, ...(noFormalPropertiesReason ? { noFormalPropertiesReason } : {}) }
}
export function requirementMarkdown(data: NormalizedRequirement): string {
  return `# 标准需求 / Standard requirement\n\n${data.chapters.map(chapter => `## ${chapter.number}. ${REQUIREMENT_CHAPTERS[chapter.number - 1]}\n\n${chapter.text}`).join('\n\n')}\n\n## 业务规则 / Rules\n\n${data.rules.map(rule => `- ${rule.id} [${rule.origin}] ${rule.text}`).join('\n')}\n\n## 验收 / Acceptance\n\n${data.acceptance.map(item => `### ${item.id} ${item.scenario}\nGiven ${item.preconditions}\nWhen ${item.input}\nThen ${item.expected}`).join('\n\n')}\n`
}
