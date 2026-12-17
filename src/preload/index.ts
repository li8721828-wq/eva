import type { DesktopBrowserAction, DesktopBrowserBounds, DesktopBrowserState } from '../shared/desktop-browser'
import type { HistoryWindow, ConversationHistory } from '../shared/types/conversation'
import { contextBridge, ipcRenderer, IpcRendererEvent, webUtils } from 'electron'
import { IPC } from '../shared/ipc-channels'
import type { AgentConfig } from '../shared/types/agent'
import type { Conversation, ChatDocumentAttachment, ChatImageAttachment, ChatMessage, ChatMessageReference, ChatStreamEvent } from '../shared/types/conversation'
import type { GitRepositoryStatus } from '../shared/types/git'
import type { SymposiumContinueInput, SymposiumStartInput, SymposiumStreamEvent } from '../shared/types/symposium'
import type { TeamEvent, GoalConfig, GoalProgress, TaskArtifactRun, TaskFeedback, TaskRunSnapshot } from '../shared/types/task'
import type { ModelCapabilityProbeRequest, ModelCapabilityProbeResult, ProviderConfigEntry, ProviderModelsResult, ProviderTestConfig } from '../shared/types/provider'
import type { ModelPool, ModelRouteRequest, ModelRouteResult } from '../shared/types/model-pool'
import type { CostUsageReport, ModelRateCard, SupplierRateRefreshResult } from '../shared/types/cost'
import type { AppServerStatus, SandboxBackendStatus } from '../shared/types/automation'
import type { SandboxConfig } from '../shared/types/automation'
import type { SpecTemplate } from '../shared/types/spec'
import type { Workspace } from '../shared/types/workspace'
import type { ActivityLogEntry, ActivityLogFilter } from '../shared/types/activity'
import type { QqRemoteConfig, QqRemoteConfigInput, QqRemoteStatus } from '../shared/types/qq'
import type { InstalledPlugin, LocalSearxngStatus, MarketplacePluginView, SearchProviderConnectivity } from '../shared/types/plugin'
import type { ProjectIndexCatalogPage, ProjectIndexScope, ProjectIndexSearchResult, ProjectIndexSnapshot, ProjectIndexStatus } from '../shared/types/project-index'
import type { ProjectKnowledgeEntry, ProjectKnowledgeScope, ProjectKnowledgeStatus } from '../shared/types/project-knowledge'
import type { LongTermMemory, LongTermMemoryScope, UpdateLongTermMemoryInput } from '../shared/types/long-term-memory'
import type { RuntimeEvolutionProposal } from '../shared/types/runtime-evolution'
import type { RuntimeKernelAuditRecord, RuntimeKernelSnapshot } from '../shared/types/runtime-kernel'
import type { ActivePlan } from '../shared/types/active-plan'
import type { NetworkConfig, NetworkTestResult } from '../shared/types/network'
import type { RequirementDocument, RequirementProgress, RequirementRun, SubmitClarificationAnswersInput, SubmitCodingInput, SubmitDslInput, SubmitHostVerificationInput, SubmitRequirementInput, SubmitRequirementModelingInput, SubmitSpecificationInput, SubmitSpecificationResolutionInput } from '../shared/types/requirement-engineering'
import type { AcceptanceChange, ImplementRequirementInput, ImplementationHandoff, ImplementationReview } from '../shared/types/requirement-implementation'
import type { AgentTokenEstimate } from '../shared/types/agent-token-estimate'
import type { McpServerConfig, McpServerState } from '../shared/types/mcp'
import type { SkillInventory, SkillRootKind } from '../shared/types/skill'
import type { PersonalPreference, PersonalPreferenceImportOptions, PersonalPreferenceImportResult, PersonalPreferenceSettings } from '../shared/types/personal-preferences'
import type { ContractArgs, ContractChannel, ContractResult } from '../shared/ipc-contract'
import type { PurposeAPI } from '../shared/types/purpose'
import type { ComplexDeliveryDetail, ComplexDeliveryRun, ComplexDeliverySummary, CreateComplexDeliveryInput, SubmitComplexDeliveryInput, DeliveryAcceptanceInput,
  DeliveryMergeInput, DeliveryMergeReceipt, RunDeliveryAnalysisInput } from '../shared/types/complex-delivery'

// GoalEvent type - defined locally to avoid importing from main process
type GoalEvent = unknown

type EventCallback<T = unknown> = (event: IpcRendererEvent, data: T) => void

export interface Unsubscribe {
  (): void
}

function onStream<T>(channel: string, callback: EventCallback<T>): Unsubscribe {
  const handler = (event: IpcRendererEvent, data: T): void => {
    callback(event, data)
  }
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

function invokeContract<K extends ContractChannel>(channel: K, ...args: ContractArgs<K>): Promise<ContractResult<K>> {
  return ipcRenderer.invoke(channel, ...args) as Promise<ContractResult<K>>
}

export interface EvaAPI {
  complexDelivery: {
    cancel(conversationId: string, runId: string): Promise<void>
    history(conversationId: string, runId: string, attemptId?: string, before?: number): Promise<import('../shared/types/complex-delivery').DeliveryHistoryPage>
    list(conversationId: string): Promise<ComplexDeliverySummary[]>
    get(conversationId: string, runId: string): Promise<ComplexDeliveryDetail | null>
    create(conversationId: string, input: CreateComplexDeliveryInput): Promise<ComplexDeliveryRun>
    submit(conversationId: string, input: SubmitComplexDeliveryInput): Promise<ComplexDeliveryDetail>
    analyze(conversationId: string, input: RunDeliveryAnalysisInput): Promise<void>
    advance(conversationId: string, input: RunDeliveryAnalysisInput): Promise<void>
    stopAnalysis(conversationId: string, runId: string): Promise<void>
    designSolution(conversationId: string, input: RunDeliveryAnalysisInput): Promise<void>
    stopSolution(conversationId: string, runId: string): Promise<void>
    planDelivery(conversationId: string, input: RunDeliveryAnalysisInput): Promise<void>
    stopPlan(conversationId: string, runId: string): Promise<void>
    defineTasks(conversationId: string, input: RunDeliveryAnalysisInput): Promise<void>
    stopTasks(conversationId: string, runId: string): Promise<void>
    executeDelivery(conversationId: string, input: RunDeliveryAnalysisInput): Promise<void>
    stopDeliveryExecution(conversationId: string, runId: string): Promise<void>
    submitAcceptance(conversationId: string, input: DeliveryAcceptanceInput): Promise<void>
    checkIntegration(conversationId: string, runId: string, acceptanceId: string): Promise<void>
    merge(conversationId: string, input: DeliveryMergeInput): Promise<DeliveryMergeReceipt>
  }
  purpose: PurposeAPI
  windowControls: {
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    version(): Promise<string>
  }

  // 会话管理
  conversation: {
    list(): Promise<Conversation[]>
    create(data: Partial<Conversation>): Promise<Conversation>
    delete(id: string): Promise<void>
    load(id: string, window?: HistoryWindow): Promise<ConversationHistory>
    update(id: string, data: Partial<Pick<Conversation, 'title' | 'titleSource' | 'agentId' | 'archived' | 'permissionLevel' | 'fileAccessGrants' | 'harnessBrowserAccess' | 'multiDimensionalIndexEnabled' | 'symposium' | 'executionStatusAcknowledgedAt'>>): Promise<void>
    updateMessage(conversationId: string, messageId: string, data: Partial<Pick<ChatMessage, 'favorited'>>): Promise<void>
    deleteMessagesFrom(conversationId: string, messageId: string): Promise<void>
    continueFromHandoff(conversationId: string): Promise<Conversation>
    onChanged(callback: EventCallback<string>): Unsubscribe
  }

  // 聊天
  chat: {
    send(conversationId: string, message: string, agentId?: string, images?: ChatImageAttachment[], attachments?: ChatDocumentAttachment[], quotedMessage?: ChatMessageReference, messageId?: string, skillName?: string): Promise<void>
    onStream(callback: EventCallback<ChatStreamEvent>): Unsubscribe
    abort(conversationId: string): Promise<void>
    decideGoalConfirmation(conversationId: string, confirmationId: string, approved: boolean): Promise<boolean>
    decideToolApproval(conversationId: string, approvalId: string, approved: boolean, rememberScope?: 'once' | 'session'): Promise<boolean>
    decideAskUser(conversationId: string, askId: string, optionId: string): Promise<boolean>
  }

  // 智能体管理
  agent: {
    list(): Promise<AgentConfig[]>
    get(id: string): Promise<AgentConfig>
    create(data: Partial<AgentConfig>): Promise<AgentConfig>
    update(id: string, data: Partial<AgentConfig>): Promise<AgentConfig>
    delete(id: string): Promise<void>
    estimateTokens(id: string): Promise<AgentTokenEstimate>
  }

  // 任务（Expert 模式）
  task: {
    start(conversationId: string, goal: string, resume?: boolean): Promise<void>
    onStream(callback: EventCallback<TeamEvent>): Unsubscribe
    abort(conversationId: string): Promise<void>
    /** Cancels either a Goal or Team task and waits until its durable state is updated. */
    cancel(conversationId: string): Promise<boolean>
    getStatus(conversationId: string): Promise<string>
    getSnapshot(conversationId: string): Promise<TaskRunSnapshot | null>
    listArtifacts(workspaceId: string): Promise<TaskArtifactRun[]>
    addFeedback(conversationId: string, content: string, checkpointId?: string, pauseAfterCurrentOperation?: boolean): Promise<TaskFeedback>
    /** True when an already-running planner was resumed in this process. */
    resumeFromCheckpoint(conversationId: string): Promise<boolean>
    resume(run: Pick<TaskArtifactRun, 'conversationId' | 'kind' | 'goal' | 'agentId'>): Promise<void>
  }

  // Goal 模式
  goal: {
    start(payload: { goal: string; config?: Partial<GoalConfig>; conversationId: string; agentId: string; resume?: boolean }): void
    onStream(callback: EventCallback<GoalEvent>): Unsubscribe
    abort(conversationId: string): void
    pause(conversationId: string): Promise<void>
    resume(conversationId: string): Promise<void>
  }

  // Spec 模板
  spec: {
    list(): Promise<SpecTemplate[]>
    get(id: string): Promise<SpecTemplate>
  }

  // 文件系统
  file: {
    read(path: string, workspacePath?: string): Promise<string>
    write(path: string, content: string, workspacePath?: string): Promise<void>
    tree(path: string, workspacePath?: string): Promise<Array<{ name: string; path: string; isDirectory: boolean }>>
    search(path: string, query: string, workspacePath?: string): Promise<string[]>
    selectFolder(): Promise<string | null>
    selectFiles(): Promise<string[]>
    selectAttachments(): Promise<string[]>
    imagePreview(path: string): Promise<string | null>
    saveClipboardImage(input: { dataUrl: string; mediaType: 'image/jpeg' | 'image/png' | 'image/webp' }): Promise<{ path: string; name: string; size: number }>
    showContextMenu(input: { path: string; workspacePath?: string; isDirectory: boolean }): Promise<void>
    getPath(file: File): string
  }

  // 桌面浏览器
  desktopBrowser: {
    open(conversationId: string, url: string): Promise<void>
    bounds(conversationId: string | null, bounds: DesktopBrowserBounds | null): Promise<void>
    action(conversationId: string, action: DesktopBrowserAction): Promise<void>
    onChanged(callback: EventCallback<DesktopBrowserState>): Unsubscribe
  }
  terminal: {
    create(id: string, cwd: string): Promise<void>
    write(id: string, data: string): Promise<void>
    onOutput(callback: EventCallback<{ id: string; data: string }>): Unsubscribe
    onPanelVisibility(callback: EventCallback<{ conversationId: string; visible: boolean }>): Unsubscribe
    resize(id: string, cols: number, rows: number): Promise<void>
    destroy(id: string): Promise<void>
  }

  activity: {
    list(filter?: ActivityLogFilter): Promise<ActivityLogEntry[]>
    onEntry(callback: EventCallback<ActivityLogEntry>): Unsubscribe
  }

  workspace: {
    list(): Promise<Workspace[]>
    create(path: string, name?: string): Promise<Workspace>
    update(id: string, updates: Partial<Workspace>): Promise<Workspace>
    delete(id: string): Promise<void>
  }

  symposium: {
    start(input: SymposiumStartInput): Promise<void>
    continue(input: SymposiumContinueInput): Promise<void>
    abort(conversationId: string): Promise<void>
    onStream(callback: EventCallback<SymposiumStreamEvent>): Unsubscribe
  }

  projectIndex: {
    status(workspaceId: string): Promise<ProjectIndexStatus>
    search(workspaceId: string, query: string, maxResults?: number, scope?: ProjectIndexScope): Promise<ProjectIndexSearchResult[]>
    browse(workspaceId: string, scope?: ProjectIndexScope, query?: string, offset?: number, limit?: number): Promise<ProjectIndexCatalogPage>
    refresh(workspaceId: string): Promise<ProjectIndexSnapshot>
  }

  projectKnowledge: {
    list(scope?: ProjectKnowledgeScope): Promise<ProjectKnowledgeEntry[]>
    search(scope: ProjectKnowledgeScope, query: string, limit?: number): Promise<ProjectKnowledgeEntry[]>
    update(scope: ProjectKnowledgeScope, id: string, status: ProjectKnowledgeStatus): Promise<ProjectKnowledgeEntry | null>
    delete(scope: ProjectKnowledgeScope, id: string): Promise<boolean>
  }

  longTermMemory: {
    list(scope?: { scope?: LongTermMemoryScope; scopeId?: string }): Promise<LongTermMemory[]>
    search(query: string, scopes: Array<{ scope: LongTermMemoryScope; scopeId: string }>, limit?: number): Promise<LongTermMemory[]>
    update(id: string, input: UpdateLongTermMemoryInput): Promise<LongTermMemory | null>
    delete(id: string): Promise<boolean>
  }

  git: {
    status(conversationId: string): Promise<GitRepositoryStatus>
    switchBranch(conversationId: string, branch: string): Promise<Conversation>
  }

  menu: {
    onToggleTerminal(callback: () => void): Unsubscribe
  }

  // 配置
  config: {
    get<T = unknown>(key: string): Promise<T>
    set(key: string, value: unknown): Promise<void>
    selectModel(providerId: string, model: string, reasoningSelection?: import('../shared/model-reasoning').ReasoningSelection): Promise<void>
    getAll(): Promise<Record<string, unknown>>
  }

  // Provider
  provider: {
    list(): Promise<ProviderConfigEntry[]>
    saveConfig(config: ProviderConfigEntry): Promise<void>
    delete(id: string): Promise<void>
    test(config: ProviderTestConfig): Promise<{ success: boolean; message: string }>
    listModels(config: ProviderTestConfig): Promise<ProviderModelsResult>
    probeCapabilities(request: ModelCapabilityProbeRequest): Promise<ModelCapabilityProbeResult>
  }

  runtimeProposal: {
    list(): Promise<RuntimeEvolutionProposal[]>
    decide(id: string, status: 'approved' | 'rejected', decisionNote?: string): Promise<RuntimeEvolutionProposal>
    beginImplementation(id: string, conversationId: string): Promise<RuntimeEvolutionProposal>
  }

  runtimeKernel: {
    snapshot(): Promise<RuntimeKernelSnapshot>
    listAudit(limit?: number): Promise<RuntimeKernelAuditRecord[]>
  }

  network: {
    getConfig(): Promise<NetworkConfig>
    saveConfig(config: NetworkConfig): Promise<NetworkConfig>
    testConnection(url?: string): Promise<NetworkTestResult>
  }

  activePlan: {
    get(scopeKey: string): Promise<ActivePlan | null>
  }

  modelPool: {
    list(): Promise<ModelPool[]>
    save(pools: ModelPool[]): Promise<void>
    route(request: ModelRouteRequest): Promise<ModelRouteResult>
  }

  cost: {
    getUsageReport(): Promise<CostUsageReport>
    saveRateCards(rateCards: ModelRateCard[]): Promise<void>
    refreshSupplierRates(): Promise<SupplierRateRefreshResult[]>
  }

  qqRemote: {
    getConfig(): Promise<QqRemoteConfig>
    saveConfig(config: QqRemoteConfigInput): Promise<QqRemoteConfig>
    getStatus(): Promise<QqRemoteStatus>
    connect(): Promise<QqRemoteStatus>
    disconnect(): Promise<QqRemoteStatus>
  }

  appServer: {
    getStatus(): Promise<AppServerStatus>
    start(): Promise<AppServerStatus>
    stop(): Promise<AppServerStatus>
  }

  sandbox: {
    getStatus(): Promise<{ config: SandboxConfig; backend: SandboxBackendStatus }>
    setLevel(level: 'off' | 'permissive' | 'strict'): Promise<{ config: SandboxConfig; backend: SandboxBackendStatus }>
  }

  plugins: {
    list(): Promise<InstalledPlugin[]>
    marketplace(): Promise<MarketplacePluginView[]>
    installMarketplace(id: string): Promise<InstalledPlugin>
    importManifest(): Promise<InstalledPlugin | null>
    setEnabled(id: string, enabled: boolean): Promise<InstalledPlugin>
    remove(id: string): Promise<void>
    updateSettings(id: string, settings: Record<string, string | number | boolean>): Promise<InstalledPlugin>
    selectPath(kind: 'file' | 'directory'): Promise<string | null>
    getLocalSearxngStatus(): Promise<LocalSearxngStatus>
    installLocalSearxng(): Promise<LocalSearxngStatus>
    stopLocalSearxng(): Promise<LocalSearxngStatus>
    testConnection(pluginId: string, settings: Record<string, string>): Promise<SearchProviderConnectivity>
  }

  mcp: {
    list(): Promise<McpServerState[]>
    save(config: McpServerConfig): Promise<McpServerState[]>
    remove(id: string): Promise<McpServerState[]>
    setEnabled(id: string, enabled: boolean): Promise<McpServerState[]>
    reconnect(id?: string): Promise<McpServerState[]>
  }

  skills: {
    list(workspacePath?: string): Promise<SkillInventory>
    listForConversation(conversationId?: string): Promise<SkillInventory>
    setEnabled(name: string, enabled: boolean, workspacePath?: string): Promise<SkillInventory>
    rescan(workspacePath?: string): Promise<SkillInventory>
    openFolder(kind: SkillRootKind, workspacePath?: string): Promise<string>
  }

  personalPreferences: {
    list(): Promise<PersonalPreference[]>
    getSettings(): Promise<PersonalPreferenceSettings>
    saveSettings(settings: Partial<PersonalPreferenceSettings>): Promise<PersonalPreferenceSettings>
    remove(id: string): Promise<void>
    clear(): Promise<void>
    exportProfile(): Promise<string | null>
    importProfile(options: PersonalPreferenceImportOptions): Promise<PersonalPreferenceImportResult | null>
  }

  requirements: {
    listRuns(conversationId?: string): Promise<RequirementRun[]>
    submit(input: SubmitRequirementInput): Promise<RequirementRun>
    answer(input: SubmitClarificationAnswersInput): Promise<RequirementRun>
    model(input: SubmitRequirementModelingInput): Promise<RequirementRun>
    spec(input: SubmitSpecificationInput): Promise<RequirementRun>
    dsl(input: SubmitDslInput): Promise<RequirementRun>
    coding(input: SubmitCodingInput): Promise<RequirementRun>
    implement(input: ImplementRequirementInput): Promise<ImplementationHandoff>
    saveAcceptance(input: Pick<ImplementRequirementInput, 'conversationId' | 'runId'>, change: AcceptanceChange): Promise<ImplementationReview>
    reviewImplementation(input: Pick<ImplementRequirementInput, 'conversationId' | 'runId'>): Promise<ImplementationReview>
    verifyHost(input: SubmitHostVerificationInput): Promise<RequirementRun>
    resolveSpec(input: SubmitSpecificationResolutionInput): Promise<RequirementRun>
    abort(conversationId: string, runId?: string): Promise<void>
    showDocumentContextMenu(document: Pick<RequirementDocument, 'path'>): Promise<void>
    onProgress(callback: EventCallback<RequirementProgress>): Unsubscribe
  }

}

const evaAPI: EvaAPI = {
  complexDelivery: {
    cancel: (conversationId, runId) => invokeContract(IPC.COMPLEX_DELIVERY_CANCEL, conversationId, runId),
    history: (conversationId, runId, attemptId, before) => invokeContract(IPC.COMPLEX_DELIVERY_HISTORY, conversationId, runId, attemptId, before),
    list: (conversationId) => invokeContract(IPC.COMPLEX_DELIVERY_LIST, conversationId),
    get: (conversationId, runId) => invokeContract(IPC.COMPLEX_DELIVERY_GET, conversationId, runId),
    create: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_CREATE, conversationId, input),
    submit: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_SUBMIT, conversationId, input),
    analyze: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_ANALYZE, conversationId, input),
    advance: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_ADVANCE, conversationId, input),
    stopAnalysis: (conversationId, runId) => invokeContract(IPC.COMPLEX_DELIVERY_STOP_ANALYSIS, conversationId, runId),
    designSolution: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_DESIGN_SOLUTION, conversationId, input),
    stopSolution: (conversationId, runId) => invokeContract(IPC.COMPLEX_DELIVERY_STOP_SOLUTION, conversationId, runId),
    planDelivery: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_PLAN, conversationId, input),
    stopPlan: (conversationId, runId) => invokeContract(IPC.COMPLEX_DELIVERY_STOP_PLAN, conversationId, runId),
    defineTasks: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_DEFINE_TASKS, conversationId, input),
    stopTasks: (conversationId, runId) => invokeContract(IPC.COMPLEX_DELIVERY_STOP_TASKS, conversationId, runId),
    executeDelivery: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_EXECUTE, conversationId, input),
    stopDeliveryExecution: (conversationId, runId) => invokeContract(IPC.COMPLEX_DELIVERY_STOP_EXECUTION, conversationId, runId),
    submitAcceptance: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_ACCEPTANCE, conversationId, input),
    checkIntegration: (conversationId, runId, acceptanceId) => invokeContract(IPC.COMPLEX_DELIVERY_CHECK_INTEGRATION, conversationId, runId, acceptanceId),
    merge: (conversationId, input) => invokeContract(IPC.COMPLEX_DELIVERY_MERGE, conversationId, input),
  },
  purpose: {
    generateDraft: (input) => invokeContract(IPC.PURPOSE_DRAFT_GENERATE, input),
    generateHandoffDraft: (input) => invokeContract(IPC.PURPOSE_HANDOFF_DRAFT_GENERATE, input),
    cancelDraft: (requestId) => invokeContract(IPC.PURPOSE_DRAFT_CANCEL, requestId),
    list: (workspaceId) => invokeContract(IPC.PURPOSE_LIST, workspaceId),
    create: (workspaceId, input) => invokeContract(IPC.PURPOSE_CREATE, workspaceId, input),
    update: (ref, input) => invokeContract(IPC.PURPOSE_UPDATE, ref, input),
    note: (ref, revision, kind, content) => invokeContract(IPC.PURPOSE_NOTE, ref, revision, kind, content),
    handoff: (input) => invokeContract(IPC.PURPOSE_HANDOFF, input),
    preflight: (ref) => invokeContract(IPC.PURPOSE_PREFLIGHT, ref),
    continue: (input) => invokeContract(IPC.PURPOSE_CONTINUE, input),
    attach: (ref, conversationId) => invokeContract(IPC.PURPOSE_ATTACH, ref, conversationId),
  },
  windowControls: {
    minimize: () => {
      ipcRenderer.send(IPC.WINDOW_MINIMIZE)
      return Promise.resolve()
    },
    toggleMaximize: () => {
      ipcRenderer.send(IPC.WINDOW_TOGGLE_MAXIMIZE)
      return Promise.resolve()
    },
    close: () => {
      ipcRenderer.send(IPC.WINDOW_CLOSE)
      return Promise.resolve()
    },
    version: () => ipcRenderer.invoke(IPC.WINDOW_GET_VERSION),
  },

  // 会话管理
  conversation: {
    list: () => ipcRenderer.invoke(IPC.CONVERSATION_LIST),
    create: (data) => ipcRenderer.invoke(IPC.CONVERSATION_CREATE, data),
    delete: (id) => ipcRenderer.invoke(IPC.CONVERSATION_DELETE, id),
    load: (id, window) => invokeContract(IPC.CONVERSATION_LOAD, id, window),
    update: (id, data) => ipcRenderer.invoke(IPC.CONVERSATION_UPDATE, id, data),
    updateMessage: (conversationId, messageId, data) => ipcRenderer.invoke(IPC.CONVERSATION_MESSAGE_UPDATE, conversationId, messageId, data),
    deleteMessagesFrom: (conversationId, messageId) => ipcRenderer.invoke(IPC.CONVERSATION_MESSAGES_DELETE_FROM, conversationId, messageId),
    continueFromHandoff: (conversationId) => ipcRenderer.invoke(IPC.CONVERSATION_CONTINUE_FROM_HANDOFF, conversationId),
    onChanged: (callback) => onStream(IPC.CONVERSATION_CHANGED, callback),
  },

  // 聊天
  chat: {
    send: (conversationId, message, agentId, images, attachments, quotedMessage, messageId, skillName) => {
      ipcRenderer.send(IPC.CHAT_SEND, { conversationId, message, agentId, images, attachments, quotedMessage, messageId, skillName })
      return Promise.resolve()
    },
    onStream: (callback) => onStream(IPC.CHAT_STREAM, callback),
    abort: (conversationId) => {
      ipcRenderer.send(IPC.CHAT_ABORT, conversationId)
      return Promise.resolve()
    },
    decideGoalConfirmation: (conversationId, confirmationId, approved) => ipcRenderer.invoke(IPC.CHAT_GOAL_CONFIRMATION_DECIDE, { conversationId, confirmationId, approved }),
    decideToolApproval: (conversationId, approvalId, approved, rememberScope) => invokeContract(IPC.CHAT_TOOL_APPROVAL_DECIDE, { conversationId, approvalId, approved, rememberScope }),
    decideAskUser: (conversationId, askId, optionId) => invokeContract(IPC.CHAT_ASK_USER_DECIDE, { conversationId, askId, optionId }),
  },

  // 智能体管理
  agent: {
    list: () => ipcRenderer.invoke(IPC.AGENT_LIST),
    get: (id) => ipcRenderer.invoke(IPC.AGENT_GET, id),
    create: (data) => ipcRenderer.invoke(IPC.AGENT_CREATE, data),
    update: (id, data) => ipcRenderer.invoke(IPC.AGENT_UPDATE, id, data),
    delete: (id) => ipcRenderer.invoke(IPC.AGENT_DELETE, id),
    estimateTokens: (id) => ipcRenderer.invoke(IPC.AGENT_TOKEN_ESTIMATE, id),
  },

  // 任务（Expert 模式）
  task: {
    start: (conversationId, goal, resume) => {
      ipcRenderer.send(IPC.TASK_START, { conversationId, goal, resume })
      return Promise.resolve()
    },
    onStream: (callback) => onStream(IPC.TASK_STREAM, callback),
    abort: (conversationId) => {
      ipcRenderer.send(IPC.TASK_ABORT, conversationId)
      return Promise.resolve()
    },
    cancel: (conversationId) => invokeContract(IPC.TASK_CANCEL, conversationId),
    getStatus: (conversationId) => ipcRenderer.invoke(IPC.TASK_STATUS, conversationId),
    getSnapshot: (conversationId) => invokeContract(IPC.TASK_SNAPSHOT, conversationId),
    listArtifacts: (workspaceId) => ipcRenderer.invoke(IPC.TASK_ARTIFACTS_LIST, workspaceId),
    addFeedback: (conversationId, content, checkpointId, pauseAfterCurrentOperation) => ipcRenderer.invoke(IPC.TASK_FEEDBACK_ADD, { conversationId, content, checkpointId, pauseAfterCurrentOperation }),
    resumeFromCheckpoint: (conversationId) => ipcRenderer.invoke(IPC.TASK_CHECKPOINT_RESUME, conversationId),
    resume: (run) => {
      if (run.kind === 'expert') {
        ipcRenderer.send(IPC.TASK_START, { conversationId: run.conversationId, goal: run.goal, resume: true })
      } else {
        ipcRenderer.send(IPC.TASK_GOAL_START, { goal: run.goal, conversationId: run.conversationId, agentId: run.agentId, resume: true })
      }
      return Promise.resolve()
    },
  },

  // Goal 模式
  goal: {
    start: (payload) => {
      ipcRenderer.send(IPC.TASK_GOAL_START, payload)
    },
    onStream: (callback) => onStream(IPC.TASK_GOAL_STREAM, callback),
    abort: (conversationId) => {
      ipcRenderer.send(IPC.TASK_GOAL_ABORT, conversationId)
    },
    pause: (conversationId) => ipcRenderer.invoke(IPC.TASK_GOAL_PAUSE, conversationId),
    resume: (conversationId) => ipcRenderer.invoke(IPC.TASK_GOAL_RESUME, conversationId),
  },

  // Spec 模板
  spec: {
    list: () => ipcRenderer.invoke(IPC.SPEC_LIST),
    get: (id) => ipcRenderer.invoke(IPC.SPEC_GET, id),
  },

  // 文件系统
  file: {
    read: (path, workspacePath) => invokeContract(IPC.FILE_READ, path, workspacePath),
    write: (path, content, workspacePath) => invokeContract(IPC.FILE_WRITE, path, content, workspacePath),
    tree: (path, workspacePath) => ipcRenderer.invoke(IPC.FILE_TREE, path, workspacePath),
    search: (path, query, workspacePath) => ipcRenderer.invoke(IPC.FILE_SEARCH, query, workspacePath),
    selectFolder: () => ipcRenderer.invoke(IPC.FILE_SELECT_FOLDER),
    selectFiles: () => ipcRenderer.invoke(IPC.FILE_SELECT_FILES),
    selectAttachments: () => ipcRenderer.invoke(IPC.FILE_SELECT_ATTACHMENTS),
    imagePreview: (path) => ipcRenderer.invoke(IPC.FILE_IMAGE_PREVIEW, path),
    saveClipboardImage: (input) => ipcRenderer.invoke(IPC.FILE_SAVE_CLIPBOARD_IMAGE, input),
    showContextMenu: (input) => ipcRenderer.invoke(IPC.FILE_CONTEXT_MENU, input),
    getPath: (file) => webUtils.getPathForFile(file),
  },

  // 桌面浏览器
  desktopBrowser: {
    open: (conversationId, url) => invokeContract(IPC.DESKTOP_BROWSER_OPEN, conversationId, url),
    bounds: (conversationId, bounds) => invokeContract(IPC.DESKTOP_BROWSER_BOUNDS, conversationId, bounds),
    action: (conversationId, action) => invokeContract(IPC.DESKTOP_BROWSER_ACTION, conversationId, action),
    onChanged: (callback) => onStream(IPC.DESKTOP_BROWSER_CHANGED, callback),
  },
  terminal: {
    create: (id, cwd) => ipcRenderer.invoke(IPC.TERMINAL_CREATE, id, cwd),
    write: (id, data) => {
      ipcRenderer.send(IPC.TERMINAL_WRITE, id, data)
      return Promise.resolve()
    },
    onOutput: (callback) => onStream(IPC.TERMINAL_OUTPUT, callback),
    onPanelVisibility: (callback) => onStream(IPC.TERMINAL_PANEL_VISIBILITY, callback),
    resize: (id, cols, rows) => {
      ipcRenderer.send(IPC.TERMINAL_RESIZE, id, cols, rows)
      return Promise.resolve()
    },
    destroy: (id) => ipcRenderer.invoke(IPC.TERMINAL_DESTROY, id),
  },

  activity: {
    list: (filter) => ipcRenderer.invoke(IPC.ACTIVITY_LIST, filter),
    onEntry: (callback) => onStream(IPC.ACTIVITY_STREAM, callback),
  },

  workspace: {
    list: () => ipcRenderer.invoke(IPC.WORKSPACE_LIST),
    create: (path, name) => ipcRenderer.invoke(IPC.WORKSPACE_CREATE, path, name),
    update: (id, updates) => ipcRenderer.invoke(IPC.WORKSPACE_UPDATE, id, updates),
    delete: (id) => ipcRenderer.invoke(IPC.WORKSPACE_DELETE, id),
  },

  symposium: {
    start: (input) => {
      ipcRenderer.send(IPC.SYMPOSIUM_START, input)
      return Promise.resolve()
    },
    continue: (input) => {
      ipcRenderer.send(IPC.SYMPOSIUM_CONTINUE, input)
      return Promise.resolve()
    },
    abort: (conversationId) => {
      ipcRenderer.send(IPC.SYMPOSIUM_ABORT, conversationId)
      return Promise.resolve()
    },
    onStream: (callback) => onStream(IPC.SYMPOSIUM_STREAM, callback),
  },

  projectIndex: {
    status: (workspaceId) => ipcRenderer.invoke(IPC.PROJECT_INDEX_STATUS, workspaceId),
    search: (workspaceId, query, maxResults, scope) => ipcRenderer.invoke(IPC.PROJECT_INDEX_SEARCH, workspaceId, query, maxResults, scope),
    browse: (workspaceId, scope, query, offset, limit) => ipcRenderer.invoke(IPC.PROJECT_INDEX_BROWSE, workspaceId, scope, query, offset, limit),
    refresh: (workspaceId) => ipcRenderer.invoke(IPC.PROJECT_INDEX_REFRESH, workspaceId),
  },

  projectKnowledge: {
    list: (scope) => invokeContract(IPC.PROJECT_KNOWLEDGE_LIST, scope),
    search: (scope, query, limit) => invokeContract(IPC.PROJECT_KNOWLEDGE_SEARCH, scope, query, limit),
    update: (scope, id, status) => invokeContract(IPC.PROJECT_KNOWLEDGE_UPDATE, scope, id, status),
    delete: (scope, id) => invokeContract(IPC.PROJECT_KNOWLEDGE_DELETE, scope, id),
  },

  longTermMemory: {
    list: (scope) => invokeContract(IPC.LONG_TERM_MEMORY_LIST, scope),
    search: (query, scopes, limit) => invokeContract(IPC.LONG_TERM_MEMORY_SEARCH, query, scopes, limit),
    update: (id, input) => invokeContract(IPC.LONG_TERM_MEMORY_UPDATE, id, input),
    delete: (id) => invokeContract(IPC.LONG_TERM_MEMORY_DELETE, id),
  },

  git: {
    status: (conversationId) => ipcRenderer.invoke(IPC.GIT_STATUS, conversationId),
    switchBranch: (conversationId, branch) => ipcRenderer.invoke(IPC.GIT_SWITCH_BRANCH, conversationId, branch),
  },

  menu: {
    onToggleTerminal: (callback) => onStream<void>(IPC.MENU_TOGGLE_TERMINAL, () => callback()),
  },

  // 配置
  config: {
    get: <T = unknown>(key: string) => invokeContract(IPC.CONFIG_GET, key) as Promise<T>,
    set: (key, value) => invokeContract(IPC.CONFIG_SET, key, value),
    selectModel: (providerId, model, reasoningSelection) => invokeContract(IPC.CONFIG_SELECT_MODEL, providerId, model, reasoningSelection),
    getAll: () => invokeContract(IPC.CONFIG_GET_ALL),
  },

  // Provider
  provider: {
    list: () => ipcRenderer.invoke(IPC.PROVIDER_LIST),
    saveConfig: (config) => ipcRenderer.invoke(IPC.PROVIDER_CONFIG, config),
    delete: (id) => ipcRenderer.invoke(IPC.PROVIDER_DELETE, id),
    test: (config) => ipcRenderer.invoke(IPC.PROVIDER_TEST, config),
    listModels: (config) => ipcRenderer.invoke(IPC.PROVIDER_MODELS, config),
    probeCapabilities: (request) => ipcRenderer.invoke(IPC.PROVIDER_PROBE_CAPABILITIES, request),
  },

  runtimeProposal: {
    list: () => ipcRenderer.invoke(IPC.RUNTIME_PROPOSAL_LIST),
    decide: (id, status, decisionNote) => ipcRenderer.invoke(IPC.RUNTIME_PROPOSAL_DECIDE, id, status, decisionNote),
    beginImplementation: (id, conversationId) => ipcRenderer.invoke(IPC.RUNTIME_PROPOSAL_BEGIN_IMPLEMENTATION, id, conversationId),
  },

  runtimeKernel: {
    snapshot: () => ipcRenderer.invoke(IPC.RUNTIME_KERNEL_SNAPSHOT),
    listAudit: (limit) => ipcRenderer.invoke(IPC.RUNTIME_KERNEL_AUDIT_LIST, limit),
  },

  network: {
    getConfig: () => ipcRenderer.invoke(IPC.NETWORK_GET_CONFIG),
    saveConfig: (config) => ipcRenderer.invoke(IPC.NETWORK_SAVE_CONFIG, config),
    testConnection: (url) => ipcRenderer.invoke(IPC.NETWORK_TEST_CONNECTION, url),
  },

  activePlan: {
    get: (scopeKey) => ipcRenderer.invoke(IPC.ACTIVE_PLAN_GET, scopeKey),
  },

  modelPool: {
    list: () => ipcRenderer.invoke(IPC.MODEL_POOL_LIST),
    save: (entries) => ipcRenderer.invoke(IPC.MODEL_POOL_SAVE, entries),
    route: (request) => ipcRenderer.invoke(IPC.MODEL_POOL_ROUTE, request),
  },

  cost: {
    getUsageReport: () => ipcRenderer.invoke(IPC.COST_USAGE_REPORT),
    saveRateCards: (rateCards) => ipcRenderer.invoke(IPC.COST_RATE_CARDS_SAVE, rateCards),
    refreshSupplierRates: () => ipcRenderer.invoke(IPC.COST_RATE_CARDS_REFRESH),
  },

  qqRemote: {
    getConfig: () => ipcRenderer.invoke(IPC.QQ_REMOTE_GET_CONFIG),
    saveConfig: (config) => ipcRenderer.invoke(IPC.QQ_REMOTE_SAVE_CONFIG, config),
    getStatus: () => ipcRenderer.invoke(IPC.QQ_REMOTE_GET_STATUS),
    connect: () => ipcRenderer.invoke(IPC.QQ_REMOTE_CONNECT),
    disconnect: () => ipcRenderer.invoke(IPC.QQ_REMOTE_DISCONNECT),
  },

  appServer: {
    getStatus: () => invokeContract(IPC.APP_SERVER_GET_STATUS),
    start: () => invokeContract(IPC.APP_SERVER_START),
    stop: () => invokeContract(IPC.APP_SERVER_STOP),
  },

  sandbox: {
    getStatus: () => ipcRenderer.invoke(IPC.SANDBOX_GET_STATUS),
    setLevel: (level) => ipcRenderer.invoke(IPC.SANDBOX_SET_LEVEL, level),
  },

  plugins: {
    list: () => ipcRenderer.invoke(IPC.PLUGIN_LIST),
    marketplace: () => ipcRenderer.invoke(IPC.PLUGIN_MARKETPLACE),
    installMarketplace: (id) => ipcRenderer.invoke(IPC.PLUGIN_INSTALL_MARKETPLACE, id),
    importManifest: () => ipcRenderer.invoke(IPC.PLUGIN_IMPORT),
    setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.PLUGIN_TOGGLE, id, enabled),
    remove: (id) => ipcRenderer.invoke(IPC.PLUGIN_DELETE, id),
    updateSettings: (id, settings) => ipcRenderer.invoke(IPC.PLUGIN_UPDATE_SETTINGS, id, settings),
    selectPath: (kind) => ipcRenderer.invoke(IPC.PLUGIN_SELECT_PATH, kind),
    getLocalSearxngStatus: () => ipcRenderer.invoke(IPC.PLUGIN_LOCAL_SEARXNG_STATUS),
    installLocalSearxng: () => ipcRenderer.invoke(IPC.PLUGIN_LOCAL_SEARXNG_INSTALL),
    stopLocalSearxng: () => ipcRenderer.invoke(IPC.PLUGIN_LOCAL_SEARXNG_STOP),
  testConnection: (pluginId, settings) => ipcRenderer.invoke(IPC.PLUGIN_TEST_CONNECTION, pluginId, settings),
  },

  mcp: {
    list: () => ipcRenderer.invoke(IPC.MCP_LIST),
    save: (config) => ipcRenderer.invoke(IPC.MCP_SAVE, config),
    remove: (id) => ipcRenderer.invoke(IPC.MCP_DELETE, id),
    setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.MCP_TOGGLE, id, enabled),
    reconnect: (id) => ipcRenderer.invoke(IPC.MCP_RECONNECT, id),
  },

  skills: {
    list: (workspacePath) => ipcRenderer.invoke(IPC.SKILL_LIST, workspacePath),
    listForConversation: (conversationId) => ipcRenderer.invoke(IPC.SKILL_INVENTORY_FOR_CONVERSATION, conversationId),
    setEnabled: (name, enabled, workspacePath) => ipcRenderer.invoke(IPC.SKILL_TOGGLE, name, enabled, workspacePath),
    rescan: (workspacePath) => ipcRenderer.invoke(IPC.SKILL_RESCAN, workspacePath),
    openFolder: (kind, workspacePath) => ipcRenderer.invoke(IPC.SKILL_OPEN_FOLDER, kind, workspacePath),
  },

  personalPreferences: {
    list: () => ipcRenderer.invoke(IPC.PREFERENCE_LIST),
    getSettings: () => ipcRenderer.invoke(IPC.PREFERENCE_SETTINGS_GET),
    saveSettings: (settings) => ipcRenderer.invoke(IPC.PREFERENCE_SETTINGS_SAVE, settings),
    remove: (id) => ipcRenderer.invoke(IPC.PREFERENCE_DELETE, id),
    clear: () => ipcRenderer.invoke(IPC.PREFERENCE_CLEAR),
    exportProfile: () => ipcRenderer.invoke(IPC.PREFERENCE_EXPORT),
    importProfile: (options) => ipcRenderer.invoke(IPC.PREFERENCE_IMPORT, options),
  },

  requirements: {
    listRuns: (conversationId) => invokeContract(IPC.REQUIREMENT_RUN_LIST, conversationId),
    submit: (input) => invokeContract(IPC.REQUIREMENT_RUN_SUBMIT, input),
    answer: (input) => invokeContract(IPC.REQUIREMENT_CLARIFICATION_ANSWER, input),
    model: (input) => invokeContract(IPC.REQUIREMENT_MODELING_SUBMIT, input),
    spec: (input) => invokeContract(IPC.REQUIREMENT_SPECIFICATION_SUBMIT, input),
    dsl: (input) => invokeContract(IPC.REQUIREMENT_DSL_SUBMIT, input),
    coding: (input) => invokeContract(IPC.REQUIREMENT_CODING_SUBMIT, input),
    implement: (input) => invokeContract(IPC.REQUIREMENT_IMPLEMENT, input),
    saveAcceptance: (input, change) => invokeContract(IPC.REQUIREMENT_ACCEPTANCE_SAVE, input, change),
    reviewImplementation: (input) => invokeContract(IPC.REQUIREMENT_IMPLEMENT_REVIEW, input),
    verifyHost: (input) => invokeContract(IPC.REQUIREMENT_HOST_VERIFY, input),
    resolveSpec: (input) => invokeContract(IPC.REQUIREMENT_SPECIFICATION_RESOLUTION, input),
    abort: (conversationId, runId) => invokeContract(IPC.REQUIREMENT_RUN_ABORT, conversationId, runId),
    showDocumentContextMenu: (document) => invokeContract(IPC.REQUIREMENT_DOCUMENT_CONTEXT_MENU, document),
    onProgress: (callback) => onStream(IPC.REQUIREMENT_PROGRESS, callback),
  },

}

contextBridge.exposeInMainWorld('eva', evaAPI)
