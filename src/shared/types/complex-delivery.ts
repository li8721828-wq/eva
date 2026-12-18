import type { ChatDocumentAttachment, ChatImageAttachment, ChatMessageReference } from './conversation'
import type { DeliveryContract, DeliveryContractAction, DeliveryFormalReport } from './delivery-contract'

export const COMPLEX_DELIVERY_TITLE_LIMIT = 120
export const COMPLEX_DELIVERY_REQUIREMENT_LIMIT = 40_000

export interface CreateComplexDeliveryInput {
  requestId: string
  title: string
  requirement: string
}

/** Explicit composer intake. requestId identifies the user's command message. */
export interface SubmitComplexDeliveryInput extends CreateComplexDeliveryInput {
  language: 'zh' | 'en' | 'ja'
  attachments?: ChatDocumentAttachment[]
  images?: ChatImageAttachment[]
  quotedMessage?: ChatMessageReference
  attachedSkillName?: string
}

export interface DeliveryMaterial {
  id: string
  name: string
  kind: 'document' | 'image' | 'quotation' | 'skill'
  sha256: string
  size: number
  characters?: number
  mediaType?: ChatImageAttachment['mediaType']
}

export interface ComplexDeliverySummary {
  id: string
  title: string
  createdAt: number
  status: ComplexDeliveryStatus
  merged?: boolean
  advancing?: boolean
  queued?: boolean
  finalizing?: 'acceptance' | 'integration' | 'merge' | 'contract'
}

export const COMPLEX_DELIVERY_STATUSES = [
  'awaiting-analysis', 'analyzing', 'checking-analysis', 'analysis-passed', 'analysis-needs-changes',
  'analysis-needs-decision', 'analysis-blocked', 'analysis-stopped', 'analysis-failed', 'analysis-interrupted',
  'designing-solution', 'checking-solution', 'solution-passed', 'solution-needs-changes', 'solution-needs-decision',
  'solution-blocked', 'solution-stopped', 'solution-failed', 'solution-interrupted',
  'creating-plan', 'checking-plan', 'plan-passed', 'plan-needs-changes', 'plan-needs-decision',
  'plan-blocked', 'plan-stopped', 'plan-failed', 'plan-interrupted',
  'defining-tasks', 'checking-tasks', 'tasks-passed', 'tasks-needs-changes', 'tasks-needs-decision',
  'tasks-blocked', 'tasks-stopped', 'tasks-failed', 'tasks-interrupted',
  'executing-delivery', 'checking-execution', 'execution-passed', 'execution-needs-changes', 'execution-needs-decision',
  'execution-blocked', 'execution-stopped', 'execution-failed', 'execution-interrupted',
] as const
export type ComplexDeliveryStatus = typeof COMPLEX_DELIVERY_STATUSES[number]
export const DELIVERY_CHECKPOINTS = ['analysis', 'solution', 'plan', 'tasks', 'execution'] as const
export type DeliveryCheckpoint = typeof DELIVERY_CHECKPOINTS[number]

export function deliveryCheckpointForStatus(status: ComplexDeliveryStatus): DeliveryCheckpoint {
  if (status === 'executing-delivery' || status === 'checking-execution' || status.startsWith('execution-')) return 'execution'
  if (status === 'defining-tasks' || status === 'checking-tasks' || status.startsWith('tasks-')) return 'tasks'
  if (status === 'creating-plan' || status === 'checking-plan' || status.startsWith('plan-')) return 'plan'
  return status === 'designing-solution' || status === 'checking-solution' || status.startsWith('solution-') ? 'solution' : 'analysis'
}

export function isDeliveryCheckpointActive(status: ComplexDeliveryStatus): boolean {
  return status === 'analyzing' || status === 'checking-analysis' || status === 'designing-solution' || status === 'checking-solution'
    || status === 'creating-plan' || status === 'checking-plan' || status === 'defining-tasks' || status === 'checking-tasks'
    || status === 'executing-delivery' || status === 'checking-execution'
}

export interface DeliveryDocumentRef {
  id: string
  sha256: string
}

export interface DeliverySourceEvidence {
  id: string
  path: string
  start: number
  end: number
  blob: string
}

export interface DeliveryAnalysisFinding {
  kind: 'change' | 'decision' | 'blocked' | 'note'
  detail: string
  resolution: string
}

export const DELIVERY_VERIFICATION_EFFECTS = ['database-write', 'message-send', 'external-call'] as const

export interface DeliveryPlanMilestone {
  id: string
  title: string
  dependsOn: string[]
  deliverable: string
  acceptanceIds: string[]
  verification: {
    method: string
    effects: Array<typeof DELIVERY_VERIFICATION_EFFECTS[number]>
    environment: 'read-only' | 'isolated' | 'unconfirmed'
    setup: string
    evidenceIds: string[]
  }
  rollbackWhen: string
}

export interface DeliveryPlanOutline {
  baseline: string
  milestones: DeliveryPlanMilestone[]
}

export interface DeliveryTaskDefinition {
  id: string
  milestoneId: string
  title: string
  kind: 'change' | 'verify'
  goal: string
  dependsOn: string[]
  changeScope: Array<{ kind: 'file' | 'directory'; path: string }>
  acceptanceIds: string[]
  completion: string
  verification: { method: string; expected: string; effects: Array<typeof DELIVERY_VERIFICATION_EFFECTS[number]> }
}

export interface DeliveryTaskOutline {
  tasks: DeliveryTaskDefinition[]
}

export interface DeliveryVerificationRecipe {
  kind: 'node-test' | 'maven-test'
  target: string
  isolated: boolean
}

export interface DeliveryVerificationResult {
  status: 'passed' | 'failed' | 'blocked'
  command: string
  snapshot: string
  output: string
  acceptance?: { suite: DeliveryDocumentRef; cases: Array<{ acceptanceId: string; path: string; testName: string; status: 'passed' | 'failed' | 'missing' | 'skipped'; sourceSha256: string; outputSha256: string }>; sha256: string }
}

export interface DeliveryExecutedTask {
  id: string
  summary: string
  files: string[]
}

export interface DeliveryExecutionResult {
  baselineCommit: string
  patchSha256: string
  files: string[]
  tasks: DeliveryExecutedTask[]
  recipe?: DeliveryVerificationRecipe
  baseline?: DeliveryVerificationResult
  verification?: DeliveryVerificationResult
}

export interface DeliveryExecutionProgress {
  attemptId: string
  upstream: DeliveryDocumentRef
  tasks: DeliveryExecutedTask[]
  patchSha256?: string
  currentTaskId?: string
  repair?: { basisId: string; taskIds: string[]; completedIds: string[] }
}

export interface DeliveryCheckpointCandidate extends DeliveryDocumentRef {
  contractSha256?: string
  materialsSha256?: string
  evidence: DeliverySourceEvidence[]
  openQuestions: string[]
  acceptanceIds?: string[]
  upstream?: DeliveryDocumentRef
  planOutline?: DeliveryPlanOutline
  taskOutline?: DeliveryTaskOutline
  executionResult?: DeliveryExecutionResult
  review?: { verdict: 'pass' | 'revise' | 'decision' | 'blocked'; summary: string; findings: DeliveryAnalysisFinding[]; evidence: DeliverySourceEvidence[]; verifiedAcceptanceIds?: string[] }
}

export interface DeliveryCheckpointRecord {
  authorSessionId: string
  checkerSessionId: string
  candidates: DeliveryCheckpointCandidate[]
  decisions: Array<{ candidateId: string; text: string; from?: DeliveryCheckpoint; questions?: DeliveryAnalysisFinding[] }>
  progress?: DeliveryExecutionProgress
  activity?: 'preparing' | 'baseline' | 'tasks' | 'verification' | 'review'
  error?: string
}

/** Public host activity only; no model text, arguments or private reasoning. */
export interface DeliveryAgentActivity {
  role: 'author' | 'checker'
  startedAt: number
  request: number
  sourceCitations: number
  savedSections: number
  events: Array<{
    kind: 'model' | 'tool' | 'tool-result' | 'validating' | 'retry'
    at: number
    tool?: string
  }>
}

export interface DeliveryAttempt {
  id: string
  checkpoint: DeliveryCheckpoint | 'acceptance' | 'integration' | 'merge' | 'contract'
  startedAt: number
  finishedAt?: number
  status: 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted'
  outcome?: ComplexDeliveryStatus
  error?: string
  previousError?: string
  summary?: string
  candidateId?: string
  recovery?: RunDeliveryAnalysisInput['recovery']
}
export interface DeliveryHistoryEvent {
  at: number
  kind: 'model' | 'tool' | 'tool-result' | 'validating' | 'retry' | 'connection' | 'queued' | 'running' | 'candidate' | 'review'
  role?: 'author' | 'checker'
  tool?: string
  request?: number
  sourceCitations?: number
  savedSections?: number
  providerId?: string
  model?: string
  candidateId?: string
  verdict?: 'pass' | 'revise' | 'decision' | 'blocked'
  summary?: string
}
export interface DeliveryHistoryPage {
  attempts: DeliveryAttempt[]
  selectedId?: string
  events: DeliveryHistoryEvent[]
  before?: number
  incompleteTail?: boolean
}

export interface RunDeliveryAnalysisInput {
  runId: string
  language: 'zh' | 'en' | 'ja'
  decision?: { candidateId: string; text: string }
  verification?: DeliveryVerificationRecipe
  sourceChoice?: { mode: 'commit' | 'worktree' | 'refresh'; fingerprint: string }
  recovery?: 'review' | 'verify' | 'revise'
  repairTaskIds?: string[]
  contractAction?: DeliveryContractAction
}

export interface DeliveryAcceptanceBasis extends DeliveryDocumentRef {
  patchSha256: string
  formalSha256?: string
}

export type DeliveryAcceptanceVerdict =
  | { outcome: 'accepted'; confirmedIds: string[]; acknowledgedUnprovedIds?: string[] }
  | { outcome: 'implementation' | 'business'; reason: string }

export interface DeliveryAcceptanceInput {
  runId: string
  basis: DeliveryAcceptanceBasis
  verdict: DeliveryAcceptanceVerdict
}

export interface DeliveryAcceptanceDecision {
  id: string
  basis: DeliveryAcceptanceBasis
  verdict: DeliveryAcceptanceVerdict
  decidedAt: number
}

export interface DeliveryIntegrationCheck {
  formalReport?: DeliveryFormalReport
  acceptanceId: string
  status: 'checking' | 'passed' | 'conflict' | 'failed' | 'blocked' | 'stale' | 'interrupted'
  branch: string
  targetCommit?: string
  appliedPatchSha256?: string
  appliedTree?: string
  verification?: DeliveryVerificationResult
  error?: string
  formalSha256?: string
}

export interface DeliveryMergeInput {
  runId: string
  acceptanceId: string
  targetCommit: string
  appliedPatchSha256: string
}

export interface DeliveryMergeReceipt {
  branch: string
  targetCommit: string
  mergeCommit: string
  tree: string
  acceptanceId: string
  basis: DeliveryAcceptanceBasis
  appliedPatchSha256: string
  verification: DeliveryVerificationResult
  requestedAt: number
  mergedAt?: number
  formalSha256?: string
}

export interface ComplexDeliveryRun extends ComplexDeliverySummary {
  contract?: DeliveryContract
  workspaceId: string
  sourceConversationId: string
  requirement: string
  materials?: DeliveryMaterial[]
  intakeSha256?: string
  analysis?: DeliveryCheckpointRecord
  solution?: DeliveryCheckpointRecord
  plan?: DeliveryCheckpointRecord
  tasks?: DeliveryCheckpointRecord
  execution?: DeliveryCheckpointRecord
  acceptanceDecisions?: DeliveryAcceptanceDecision[]
  integrationCheck?: DeliveryIntegrationCheck
  mergeRecord?: DeliveryMergeReceipt
  source: {
    repositoryRoot: string
    workingDirectory: string
    commit: string
    branch: string | null
    preflight?: { fingerprint: string; files: Array<{ path: string; status: string }>; capturedAt: number; snapshotError?: string }
    confirmed?: 'commit' | 'worktree'
    snapshot?: { repositoryRoot: string; originalCommit: string }
  }
}

export interface ComplexDeliveryDetail extends Omit<ComplexDeliveryRun, 'integrationCheck' | 'mergeRecord'> {
  liveActivity?: DeliveryAgentActivity & { checkpoint: DeliveryCheckpoint }
  analysisDocument?: string
  solutionDocument?: string
  planDocument?: string
  tasksDocument?: string
  executionDocument?: string
  patchPath?: string
  patchPreview?: string
  manualAcceptance?: {
    basis: DeliveryAcceptanceBasis
    scenarios: Array<{ id: string; title: string; details: string }>
    verification: DeliveryVerificationResult
    decision?: DeliveryAcceptanceDecision
  }
  integrationCheck?: DeliveryIntegrationCheck
  mergeReceipt?: DeliveryMergeReceipt
}
