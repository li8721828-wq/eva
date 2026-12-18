import type { DeliveryDocumentRef } from './complex-delivery'
import type { DeliveryVerificationRecipe } from './complex-delivery'

export const REQUIREMENT_CHAPTERS = [
  '文档元信息与变更范围', '业务背景与组织范围', '业务流程与状态机', '界面交互与字段字典',
  '核心规则、精度与并发', '外部联动与业财规则', '异常、权限与审计', '存量兼容与验收', '待澄清缺口',
] as const

export type RequirementCitation =
  | { materialId: string; start: number; end: number; imageSha256?: never }
  | { materialId: string; imageSha256: string; start?: never; end?: never }
export interface RequirementRule {
  id: string
  text: string
  origin: 'input-stated' | 'user-confirmed' | 'proposed' | 'not-applicable'
  citations: RequirementCitation[]
  answerId?: string
}
export interface RequirementQuestion {
  id: string
  title: string
  impact: string
  blocking: boolean
  severity: 'high' | 'medium' | 'low'
  ruleIds: string[]
  options: Array<{ id: string; text: string }>
}
export interface RequirementAcceptance {
  id: string
  ruleIds: string[]
  kind: 'normal' | 'rejection' | 'reverse'
  scenario: string
  preconditions: string
  input: string
  expected: string
  verification: string
}
export interface NormalizedRequirement {
  template: 'software' | 'erp'
  chapters: Array<{ number: number; text: string }>
  rules: RequirementRule[]
  acceptance: RequirementAcceptance[]
  questions: RequirementQuestion[]
  verificationPolicy?: Array<{ acceptanceId: string; formal: 'required' | 'optional' | 'not-applicable'; rationale: string }>
}
export interface RequirementChange { key: string; kind: 'rule' | 'acceptance' | 'policy'; id: string; operation: 'added' | 'modified' | 'removed'; before?: string; after?: string; answerIds: string[] }
export interface DeliveryAcceptanceSuite {
  recipe: DeliveryVerificationRecipe
  files: Array<{ path: string; source: string }>
  bindings: Array<{ acceptanceId: string; path: string; testName: string; entrypoint?: { path: string; exportName: string } }>
}
export interface DeliverySpecification {
  overview: string
  items: Array<{ id: string; ruleIds: string[]; acceptanceIds: string[]; requirement: string; implementation: string; verification: string }>
}
export interface DeliveryBusinessDsl {
  version: 1
  declarations: Array<{ id: string; kind: 'entity' | 'state' | 'command' | 'guard' | 'event'; specificationIds: string[]; semantics: string }>
  outsideDsl: Array<{ specificationId: string; reason: string; verification: string }>
  formalProperties: FormalTransitionProperty[]
  noFormalPropertiesReason?: string
}
/** First supported adapter: an import-free pure state reducer with a finite declared domain. */
export interface FormalTransitionProperty {
  id: string
  acceptanceIds: string[]
  required: boolean
  kind: 'terminal-state'
  target: { path: string; exportName: string }
  states: string[]
  events: string[]
  terminal: string
  transitions: Array<{ state: string; event: string; next: string; actions: string[] }>
  integration?: { entrypoint: { path: string; exportName: string } }
}
export interface ContractPublication<T> extends DeliveryDocumentRef {
  basisSha256: string
  data: T
  review: { verdict: 'pass' | 'revise' | 'decision' | 'blocked'; summary: string }
  answerIds?: string[]
  changes?: RequirementChange[]
}
export interface ContractAnswer { id: string; questionId: string; text: string; candidate: DeliveryDocumentRef; scope?: { ruleIds: string[]; acceptanceIds: string[] } }
export interface DeliveryFormalReport extends DeliveryDocumentRef {
  basisSha256: string
  status: 'satisfied' | 'partial' | 'blocked' | 'not-required'
  properties: Array<{ id: string; status: 'proved' | 'refuted' | 'unsupported' | 'inconclusive'; detail: string }>
  environment?: string
  artifactsSha256?: string
  error?: string
  obligations?: Array<{ acceptanceId: string; policy: 'required' | 'optional' | 'not-applicable'; status: 'proved' | 'unproved' | 'not-applicable' }>
  integration?: Array<{ propertyId: string; entrypoint: { path: string; exportName: string }; sourceSha256: string; tests: Array<{ acceptanceId: string; status: 'mutation-detected'; suiteSha256: string }> }>
}
export interface DeliveryContract {
  version: 1 | 2
  phase: 'normalization' | 'specification' | 'dsl' | 'acceptance-tests' | 'formal'
  state: 'pending' | 'running' | 'awaiting-answers' | 'awaiting-confirmation' | 'completed' | 'blocked' | 'failed' | 'stopped' | 'interrupted'
  requirement?: ContractPublication<NormalizedRequirement>
  confirmedRequirement?: DeliveryDocumentRef
  answers: ContractAnswer[]
  specification?: ContractPublication<DeliverySpecification>
  dsl?: ContractPublication<DeliveryBusinessDsl>
  formal?: DeliveryFormalReport
  acceptanceSuite?: ContractPublication<DeliveryAcceptanceSuite>
  error?: string
}
export type DeliveryContractAction =
  | { kind: 'answer'; basis: DeliveryDocumentRef; answers: Array<{ questionId: string; text: string }> }
  | { kind: 'publish'; basis: DeliveryDocumentRef; reviewedChangeKeys?: string[] }
  | { kind: 'retry' }
  | { kind: 'revise'; basis: DeliveryDocumentRef; text: string }
  | { kind: 'formal' }
  | { kind: 'repair-formal'; basis: DeliveryDocumentRef }
