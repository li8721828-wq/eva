export interface ImplementRequirementInput {
  conversationId: string
  runId: string
  mode: 'confirmed' | 'assumptions'
}

export interface RequirementImplementation {
  taskId: string
  inputHash: string
  conversationId: string
  mode: ImplementRequirementInput['mode']
  worktreePath: string
  branch: string
  baselineCommit: string
  createdAt: string
}

export interface ImplementationHandoff extends RequirementImplementation {
  messageId: string
  message: string
  agentId: string
}

export interface AcceptanceItem {
  id: string
  text: string
  source: string
  confirmation?: { note: string; evidenceId?: string; at: string }
}

export interface AcceptanceChange {
  taskId: string
  patchSha256: string
  revision: number
  itemId?: string
  newCriterion?: string
  confirm: boolean
  note?: string
  evidenceId?: string
}

export interface ImplementationReview {
  conversationId: string
  executionStatus?: string
  files: string[]
  patch: string
  patchPath: string
  patchSha256: string
  truncated: boolean
  acceptance: 'pending' | 'reviewed'
  taskId: string
  revision: number
  items: AcceptanceItem[]
  evidence: Array<{ id: string; label: string; excerpt: string }>
}
