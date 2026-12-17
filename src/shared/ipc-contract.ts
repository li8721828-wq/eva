import type { DesktopBrowserAction, DesktopBrowserBounds } from './desktop-browser'
import type { HistoryWindow, ConversationHistory } from './types/conversation'
import { IPC } from './ipc-channels'
import type { GeneratePurposeDraftInput, GeneratePurposeHandoffDraftInput, PurposeDraftAnalysis, PurposeHandoffDraft } from './types/purpose'
import type { ContinuePurposeInput, CreatePurposeInput, Purpose, PurposeHandoffInput, PurposePreflight, PurposeRef, UpdatePurposeInput } from './types/purpose'
import type { Conversation } from './types/conversation'
import type { DeliveryHistoryPage, ComplexDeliveryDetail, ComplexDeliveryRun, ComplexDeliverySummary, CreateComplexDeliveryInput, SubmitComplexDeliveryInput, DeliveryAcceptanceInput,
  DeliveryMergeInput, DeliveryMergeReceipt, RunDeliveryAnalysisInput } from './types/complex-delivery'
import type { ProjectKnowledgeEntry, ProjectKnowledgeScope, ProjectKnowledgeStatus } from './types/project-knowledge'
import type { LongTermMemory, LongTermMemoryScope, LongTermMemoryStatus, UpdateLongTermMemoryInput } from './types/long-term-memory'
import type { TaskRunSnapshot } from './types/task'
import type { AppServerStatus } from './types/automation'
import type { RequirementRun, SubmitClarificationAnswersInput, SubmitCodingInput, SubmitDslInput, SubmitHostVerificationInput, SubmitRequirementInput, SubmitRequirementModelingInput, SubmitSpecificationInput, SubmitSpecificationResolutionInput } from './types/requirement-engineering'
import type { AcceptanceChange, ImplementRequirementInput, ImplementationHandoff, ImplementationReview } from './types/requirement-implementation'

/** Canonical argument/result contracts for high-risk renderer/main boundaries. */
export interface IpcContract {
  [IPC.DESKTOP_BROWSER_OPEN]: { args: [conversationId: string, url: string]; result: void }
  [IPC.DESKTOP_BROWSER_BOUNDS]: { args: [conversationId: string | null, bounds: DesktopBrowserBounds | null]; result: void }
  [IPC.DESKTOP_BROWSER_ACTION]: { args: [conversationId: string, action: DesktopBrowserAction]; result: void }
  [IPC.PURPOSE_DRAFT_GENERATE]: { args: [input: GeneratePurposeDraftInput]; result: PurposeDraftAnalysis }
  [IPC.PURPOSE_HANDOFF_DRAFT_GENERATE]: { args: [input: GeneratePurposeHandoffDraftInput]; result: PurposeHandoffDraft }
  [IPC.PURPOSE_DRAFT_CANCEL]: { args: [requestId: string]; result: void }
  [IPC.COMPLEX_DELIVERY_LIST]: { args: [conversationId: string]; result: ComplexDeliverySummary[] }
  [IPC.COMPLEX_DELIVERY_GET]: { args: [conversationId: string, runId: string]; result: ComplexDeliveryDetail | null }
  [IPC.COMPLEX_DELIVERY_CREATE]: { args: [conversationId: string, input: CreateComplexDeliveryInput]; result: ComplexDeliveryRun }
  [IPC.COMPLEX_DELIVERY_SUBMIT]: { args: [conversationId: string, input: SubmitComplexDeliveryInput]; result: ComplexDeliveryDetail }
  [IPC.COMPLEX_DELIVERY_HISTORY]: { args: [conversationId: string, runId: string, attemptId?: string, before?: number]; result: DeliveryHistoryPage }
  [IPC.COMPLEX_DELIVERY_CANCEL]: { args: [conversationId: string, runId: string]; result: void }
  [IPC.COMPLEX_DELIVERY_ANALYZE]: { args: [conversationId: string, input: RunDeliveryAnalysisInput]; result: void }
  [IPC.COMPLEX_DELIVERY_ADVANCE]: { args: [conversationId: string, input: RunDeliveryAnalysisInput]; result: void }
  [IPC.COMPLEX_DELIVERY_STOP_ANALYSIS]: { args: [conversationId: string, runId: string]; result: void }
  [IPC.COMPLEX_DELIVERY_DESIGN_SOLUTION]: { args: [conversationId: string, input: RunDeliveryAnalysisInput]; result: void }
  [IPC.COMPLEX_DELIVERY_STOP_SOLUTION]: { args: [conversationId: string, runId: string]; result: void }
  [IPC.COMPLEX_DELIVERY_PLAN]: { args: [conversationId: string, input: RunDeliveryAnalysisInput]; result: void }
  [IPC.COMPLEX_DELIVERY_STOP_PLAN]: { args: [conversationId: string, runId: string]; result: void }
  [IPC.COMPLEX_DELIVERY_DEFINE_TASKS]: { args: [conversationId: string, input: RunDeliveryAnalysisInput]; result: void }
  [IPC.COMPLEX_DELIVERY_STOP_TASKS]: { args: [conversationId: string, runId: string]; result: void }
  [IPC.COMPLEX_DELIVERY_EXECUTE]: { args: [conversationId: string, input: RunDeliveryAnalysisInput]; result: void }
  [IPC.COMPLEX_DELIVERY_STOP_EXECUTION]: { args: [conversationId: string, runId: string]; result: void }
  [IPC.COMPLEX_DELIVERY_ACCEPTANCE]: { args: [conversationId: string, input: DeliveryAcceptanceInput]; result: void }
  [IPC.COMPLEX_DELIVERY_CHECK_INTEGRATION]: { args: [conversationId: string, runId: string, acceptanceId: string]; result: void }
  [IPC.COMPLEX_DELIVERY_MERGE]: { args: [conversationId: string, input: DeliveryMergeInput]; result: DeliveryMergeReceipt }
  [IPC.PURPOSE_LIST]: { args: [workspaceId: string]; result: Purpose[] }
  [IPC.PURPOSE_CREATE]: { args: [workspaceId: string, input: CreatePurposeInput]; result: Purpose }
  [IPC.PURPOSE_UPDATE]: { args: [ref: PurposeRef, input: UpdatePurposeInput]; result: Purpose }
  [IPC.PURPOSE_NOTE]: { args: [ref: PurposeRef, revision: number, kind: 'decision' | 'finding', content: string]; result: Purpose }
  [IPC.PURPOSE_HANDOFF]: { args: [input: PurposeHandoffInput]; result: Purpose }
  [IPC.PURPOSE_PREFLIGHT]: { args: [ref: PurposeRef]; result: PurposePreflight }
  [IPC.PURPOSE_CONTINUE]: { args: [input: ContinuePurposeInput]; result: Conversation }
  [IPC.PURPOSE_ATTACH]: { args: [ref: PurposeRef, conversationId: string]; result: void }
  [IPC.CONVERSATION_LOAD]: {
    args: [id: string, window?: HistoryWindow]
    result: ConversationHistory
  }
  [IPC.FILE_READ]: { args: [path: string, workspacePath?: string]; result: string }
  [IPC.FILE_WRITE]: { args: [path: string, content: string, workspacePath?: string]; result: void }
  [IPC.TASK_CANCEL]: { args: [conversationId: string]; result: boolean }
  [IPC.TASK_SNAPSHOT]: { args: [conversationId: string]; result: TaskRunSnapshot | null }
  [IPC.CONFIG_GET]: { args: [key: string]; result: unknown }
  [IPC.CONFIG_SET]: { args: [key: string, value: unknown]; result: void }
  [IPC.CONFIG_SELECT_MODEL]: { args: [providerId: string, model: string, reasoningSelection?: import('./model-reasoning').ReasoningSelection]; result: void }
  [IPC.CONFIG_GET_ALL]: { args: []; result: Record<string, unknown> }
  [IPC.CHAT_TOOL_APPROVAL_DECIDE]: {
    args: [payload: { conversationId: string; approvalId: string; approved: boolean; rememberScope?: 'once' | 'session' }]
    result: boolean
  }
  [IPC.CHAT_ASK_USER_DECIDE]: {
    args: [payload: { conversationId: string; askId: string; optionId: string }]
    result: boolean
  }
  [IPC.REQUIREMENT_RUN_LIST]: { args: [conversationId?: string]; result: RequirementRun[] }
  [IPC.REQUIREMENT_RUN_SUBMIT]: { args: [input: SubmitRequirementInput]; result: RequirementRun }
  [IPC.REQUIREMENT_CLARIFICATION_ANSWER]: { args: [input: SubmitClarificationAnswersInput]; result: RequirementRun }
  [IPC.REQUIREMENT_MODELING_SUBMIT]: { args: [input: SubmitRequirementModelingInput]; result: RequirementRun }
  [IPC.REQUIREMENT_SPECIFICATION_SUBMIT]: { args: [input: SubmitSpecificationInput]; result: RequirementRun }
  [IPC.REQUIREMENT_DSL_SUBMIT]: { args: [input: SubmitDslInput]; result: RequirementRun }
  [IPC.REQUIREMENT_CODING_SUBMIT]: { args: [input: SubmitCodingInput]; result: RequirementRun }
  [IPC.REQUIREMENT_IMPLEMENT]: { args: [input: ImplementRequirementInput]; result: ImplementationHandoff }
  [IPC.REQUIREMENT_ACCEPTANCE_SAVE]: { args: [input: Pick<ImplementRequirementInput, 'conversationId' | 'runId'>, change: AcceptanceChange]; result: ImplementationReview }
  [IPC.REQUIREMENT_IMPLEMENT_REVIEW]: { args: [input: Pick<ImplementRequirementInput, 'conversationId' | 'runId'>]; result: ImplementationReview }
  [IPC.REQUIREMENT_HOST_VERIFY]: { args: [input: SubmitHostVerificationInput]; result: RequirementRun }
  [IPC.REQUIREMENT_SPECIFICATION_RESOLUTION]: { args: [input: SubmitSpecificationResolutionInput]; result: RequirementRun }
  [IPC.REQUIREMENT_RUN_ABORT]: { args: [conversationId: string, runId?: string]; result: void }
  [IPC.REQUIREMENT_DOCUMENT_CONTEXT_MENU]: { args: [document: { path: string }]; result: void }
  [IPC.APP_SERVER_GET_STATUS]: { args: []; result: AppServerStatus }
  [IPC.APP_SERVER_START]: { args: []; result: AppServerStatus }
  [IPC.APP_SERVER_STOP]: { args: []; result: AppServerStatus }
  [IPC.PROJECT_KNOWLEDGE_LIST]: { args: [scope?: ProjectKnowledgeScope]; result: ProjectKnowledgeEntry[] }
  [IPC.PROJECT_KNOWLEDGE_SEARCH]: { args: [scope: ProjectKnowledgeScope, query: string, limit?: number]; result: ProjectKnowledgeEntry[] }
  [IPC.PROJECT_KNOWLEDGE_UPDATE]: { args: [scope: ProjectKnowledgeScope, id: string, status: ProjectKnowledgeStatus]; result: ProjectKnowledgeEntry | null }
  [IPC.PROJECT_KNOWLEDGE_DELETE]: { args: [scope: ProjectKnowledgeScope, id: string]; result: boolean }
  [IPC.LONG_TERM_MEMORY_LIST]: { args: [{ scope?: LongTermMemoryScope; scopeId?: string }?]; result: LongTermMemory[] }
  [IPC.LONG_TERM_MEMORY_SEARCH]: { args: [query: string, scopes: Array<{ scope: LongTermMemoryScope; scopeId: string }>, limit?: number]; result: LongTermMemory[] }
  [IPC.LONG_TERM_MEMORY_UPDATE]: { args: [id: string, input: UpdateLongTermMemoryInput]; result: LongTermMemory | null }
  [IPC.LONG_TERM_MEMORY_DELETE]: { args: [id: string]; result: boolean }
}

export type ContractChannel = keyof IpcContract
export type ContractArgs<K extends ContractChannel> = IpcContract[K]['args']
export type ContractResult<K extends ContractChannel> = IpcContract[K]['result']
