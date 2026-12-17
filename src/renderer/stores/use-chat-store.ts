import { create } from 'zustand'
import type { AgentSymposium, AskUserRequest, ChatDocumentAttachment, ChatImageAttachment, ChatMessage, ChatMessageReference, Conversation, ConversationPermissionLevel, ExecutionTimelineEntry, FileAccessGrant, GoalConfirmationRequest, ProgressUpdate, ToolApprovalRequest, ToolCall, ChatStreamEvent } from '../../shared/types'
import type { RequirementProgress } from '../../shared/types/requirement-engineering'
import { useWorkspaceStore } from './use-workspace-store'
import { useTaskStore } from './use-task-store'
import { dropQueuedItemsFor } from '../lib/stream-reveal-queue'
import type { NativeAgentTranscript } from '../../shared/types/native-agent'
import { appendNativeEvent } from '../../shared/native-agent-transcript'
import { pushToast } from './use-toast-store'

export interface ConversationStreamState {
  requestStatus?: import('../../shared/types/provider').ProviderRequestStatus
  lastActivityAt?: number
  nativeAgent?: NativeAgentTranscript
  isStreaming: boolean
  agentId?: string
  agentName?: string
  content: string
  reasoningContent: string
  reasoningSource?: ChatMessage['reasoningSource']
  reasoningActive?: boolean
  toolCalls: ToolCall[]
  executionTimeline: ExecutionTimelineEntry[]
  progressUpdates: ProgressUpdate[]
  goalConfirmation?: GoalConfirmationRequest
  toolApproval?: ToolApprovalRequest
  askUser?: AskUserRequest
  startedAt: number | null
}

export interface RequirementProgressState {
  startedAt: number
  current: RequirementProgress
  steps: RequirementProgress[]
}

function createIdleStream(): ConversationStreamState {
  return { isStreaming: false, content: '', reasoningContent: '', toolCalls: [], executionTimeline: [], progressUpdates: [], startedAt: null }
}

/**
 * Whether the in-flight answer has a visible transcript surface. Only visible
 * text needs a short fade-settle window before its terminal event. A persisted
 * duplicate skips that wait. Tool rounds still render their live answer.
 */
export function isStreamedTextRendered(
  state: Pick<ChatState, 'messages' | 'streamingByConversation'>,
  conversationId: string,
): boolean {
  const stream = state.streamingByConversation[conversationId]
  if (!stream?.isStreaming || !stream.content) return false
  const latest = state.messages[state.messages.length - 1]
  return !(latest?.role === 'assistant' && latest.content === stream.content)
}

interface ChatDraft {
  inputText: string
  quotedMessage: ChatMessageReference | null
  referenceImages: ChatImageAttachment[]
  documentAttachments: ChatDocumentAttachment[]
  /** The skill picked from the `/` menu for the next message only. Renderer-local draft state. */
  attachedSkill: { name: string; description: string } | null
}

interface ChatState extends ChatDraft {
  conversations: Conversation[]
  currentConversationId: string | null
  messages: ChatMessage[]
  isConversationLoading: boolean
  /** Renderer-local messages waiting for the persistence snapshot. */
  pendingMessageIds: Record<string, string[]>
  streamingByConversation: Record<string, ConversationStreamState>
  requirementProgressByConversation: Record<string, RequirementProgressState>
  drafts: Record<string, ChatDraft>
  historyOffset: number | null
  loadingEarlier: boolean
  loadEarlier: () => Promise<void>
  error: string | null
  recoverableError?: { conversationId: string; error: string; unsaved: boolean }

  // Data setters
  setConversations: (conversations: Conversation[]) => void
  setCurrentConversationId: (id: string | null) => void
  setMessages: (messages: ChatMessage[]) => void
  addMessage: (message: ChatMessage) => void
  updateDraft: (id: string | null, change: (draft: ChatDraft) => Partial<ChatDraft>) => void
  setInputText: (text: string) => void
  setQuotedMessage: (message: ChatMessageReference | null) => void
  setReferenceImages: (images: ChatImageAttachment[]) => void
  setDocumentAttachments: (attachments: ChatDocumentAttachment[]) => void
  setAttachedSkill: (skill: { name: string; description: string } | null) => void
  setError: (error: string | null) => void
  startRequirementProgress: (conversationId: string, message: string) => void
  updateRequirementProgress: (progress: RequirementProgress) => void
  finishRequirementProgress: (conversationId: string) => void
  updateMessageFavorite: (messageId: string, favorited: boolean) => Promise<void>
  deleteMessagesFrom: (messageId: string) => Promise<void>
  regenerateFromMessage: (messageId: string) => Promise<void>

  // Actions
  loadConversations: () => Promise<void>
  createConversation: (agentId?: string, mode?: 'normal' | 'expert' | 'goal', workspaceId?: string | null) => Promise<Conversation>
  selectConversation: (id: string) => Promise<void>
  refreshConversation: (id: string) => Promise<void>
  deleteConversation: (id: string) => Promise<void>
  archiveConversation: (id: string) => Promise<void>
  restoreConversation: (id: string) => Promise<void>
  setConversationAgent: (id: string, agentId: string) => Promise<void>
  setConversationPermissions: (id: string, permissionLevel: ConversationPermissionLevel, fileAccessGrants?: FileAccessGrant[]) => Promise<void>
  setConversationSymposium: (id: string, symposium: AgentSymposium) => Promise<void>
  setConversationGitBranch: (id: string, branch: string) => Promise<void>
  sendMessage: (agentId?: string, replay?: ChatMessage) => Promise<void>
  abortStream: () => void
  continueAfterError: () => Promise<void>
  decideGoalConfirmation: (conversationId: string, confirmationId: string, approved: boolean) => Promise<void>
  decideToolApproval: (conversationId: string, approvalId: string, approved: boolean, rememberScope?: 'once' | 'session') => Promise<void>
  decideAskUser: (conversationId: string, askId: string, optionId: string) => Promise<void>
  appendStreamEvent: (event: ChatStreamEvent) => void
  clearCurrentChat: () => void
}

const emptyDraft = (): ChatDraft => ({
  inputText: '', quotedMessage: null, referenceImages: [], documentAttachments: [], attachedSkill: null,
})

function chatDraft({ inputText, quotedMessage, referenceImages, documentAttachments, attachedSkill }: ChatDraft): ChatDraft {
  return { inputText, quotedMessage, referenceImages, documentAttachments, attachedSkill }
}

function sameDraft(a: ChatDraft, b: ChatDraft): boolean {
  return a.inputText === b.inputText && a.quotedMessage === b.quotedMessage && a.referenceImages === b.referenceImages
    && a.documentAttachments === b.documentAttachments && a.attachedSkill === b.attachedSkill
}

function switchChat(state: ChatState, id: string | null): Partial<ChatState> {
  if (state.currentConversationId === id) return {}
  const drafts = { ...state.drafts, [state.currentConversationId ?? '']: chatDraft(state) }
  const restored = drafts[id ?? ''] ?? emptyDraft()
  delete drafts[id ?? '']
    return { currentConversationId: id, drafts, ...restored, historyOffset: null, loadingEarlier: false, error: null, recoverableError: undefined }
}

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2)
}

function createConversationTitle(message: string): string {
  void message
  return '新建任务对话'
}

function parentDirectory(filePath: string): string {
  return filePath.replace(/[\\/][^\\/]+$/, '')
}

let conversationLoadSequence = 0

// `sendMessage` awaits conversation setup before it flips `isStreaming`, so a
// second submit in that window would slip past the stream guard and send the
// same prompt twice. Held until the round is live (or the send failed).
let sendStartInFlight = false
const dispatchedDrafts = new Map<string, { messageId: string; draft: ChatDraft }>()

function restoreFailedDraft(state: ChatState, id: string, messageId?: string): Partial<ChatState> {
  const entry = dispatchedDrafts.get(id)
  if (!entry || entry.messageId !== messageId) return {}
  const foreground = state.currentConversationId === id
  const current = foreground ? state : state.drafts[id]
  if (current && (current.inputText || current.quotedMessage || current.attachedSkill || current.referenceImages.length || current.documentAttachments.length)) return {}
  return foreground ? entry.draft : { drafts: { ...state.drafts, [id]: entry.draft } }
}

function mergePendingMessages(serverMessages: ChatMessage[], localMessages: ChatMessage[], pendingIds: string[]): ChatMessage[] {
  if (pendingIds.length === 0) return serverMessages
  const pending = new Set(pendingIds)
  const merged = new Map(serverMessages.map((message) => [message.id, message]))
  for (const message of localMessages) {
    if (pending.has(message.id) && !merged.has(message.id)) merged.set(message.id, message)
  }
  return Array.from(merged.values()).sort((left, right) => left.timestamp - right.timestamp)
}

export const useChatStore = create<ChatState>((set, get) => ({
  drafts: {},
  historyOffset: null,
  loadingEarlier: false,
  conversations: [],
  currentConversationId: null,
  messages: [],
  isConversationLoading: false,
  pendingMessageIds: {},
  streamingByConversation: {},
  requirementProgressByConversation: {},
  inputText: '',
  quotedMessage: null,
  referenceImages: [],
  documentAttachments: [],
  attachedSkill: null,
  error: null,

  setConversations: (conversations) => set({ conversations }),
  setCurrentConversationId: (id) => set(state => switchChat(state, id)),
  setMessages: (messages) => set({ messages }),
  addMessage: (message) => set((s) => ({ messages: s.currentConversationId === message.conversationId ? [...s.messages, message] : s.messages })),
  updateDraft: (id, change) => set(state => {
    if (id === state.currentConversationId) return change(state)
    const key = id ?? ''
    const draft = state.drafts[key]
    return draft ? { drafts: { ...state.drafts, [key]: { ...draft, ...change(draft) } } } : {}
  }),
  setInputText: (text) => set({ inputText: text }),
  setQuotedMessage: (message) => set({ quotedMessage: message }),
  setReferenceImages: (images) => set({ referenceImages: images }),
  setDocumentAttachments: (attachments) => set({ documentAttachments: attachments }),
  setAttachedSkill: (skill) => set({ attachedSkill: skill }),
  setError: (error) => set({ error, recoverableError: undefined }),
  startRequirementProgress: (conversationId, message) => {
    const progress: RequirementProgress = { conversationId, stage: 'source', message, phase: 'started' }
    set((state) => ({
      requirementProgressByConversation: {
        ...state.requirementProgressByConversation,
        [conversationId]: { startedAt: Date.now(), current: progress, steps: [progress] },
      },
    }))
  },
  updateRequirementProgress: (progress) => set((state) => {
    const previous = state.requirementProgressByConversation[progress.conversationId]
    const steps = previous?.steps || []
    const existingIndex = progress.document
      ? steps.findIndex((item) => item.document?.id === progress.document?.id)
      : steps.findIndex((item) => item.stage === progress.stage && !item.document)
    const nextSteps = existingIndex < 0
      ? [...steps, progress]
      : steps.map((item, index) => index === existingIndex ? progress : item)
    return {
      requirementProgressByConversation: {
        ...state.requirementProgressByConversation,
        [progress.conversationId]: {
          startedAt: previous?.startedAt || Date.now(),
          current: progress,
          steps: nextSteps,
        },
      },
    }
  }),
  finishRequirementProgress: (conversationId) => set((state) => {
    const { [conversationId]: _finished, ...requirementProgressByConversation } = state.requirementProgressByConversation
    return { requirementProgressByConversation }
  }),

  updateMessageFavorite: async (messageId, favorited) => {
    const conversationId = get().currentConversationId
    if (!conversationId) return
    await window.eva.conversation.updateMessage(conversationId, messageId, { favorited })
    set((state) => ({ messages: state.messages.map((message) => message.id === messageId ? { ...message, favorited } : message) }))
  },

  deleteMessagesFrom: async (messageId) => {
    const conversationId = get().currentConversationId
    if (!conversationId) return
    await window.eva.conversation.deleteMessagesFrom(conversationId, messageId)
    set((state) => {
      const index = state.messages.findIndex((message) => message.id === messageId)
      return index < 0 ? state : { messages: state.messages.slice(0, index) }
    })
  },

  regenerateFromMessage: async (messageId) => {
    const state = get()
    const conversationId = state.currentConversationId
    if (!conversationId || state.streamingByConversation[conversationId]?.isStreaming) return
    const index = state.messages.findIndex((message) => message.id === messageId)
    if (index < 0 || state.messages[index].role !== 'assistant') return
    let previousUser = state.messages.slice(0, index).reverse().find(message => message.role === 'user')
    let before = state.historyOffset
    try {
      while (!previousUser && before && get().currentConversationId === conversationId) {
        const page = await window.eva.conversation.load(conversationId, { before })
        previousUser = [...page.messages].reverse().find(message => message.role === 'user')
        before = page.offset ?? 0
      }
      if (previousUser && get().currentConversationId === conversationId) await get().sendMessage(undefined, previousUser)
    } catch (error) {
      if (get().currentConversationId === conversationId) set({ error: String(error) })
    }
  },

  loadConversations: async () => {
    try {
      const list = await window.eva.conversation.list()
      set({ conversations: list })
    } catch (err) {
      console.error('Failed to load conversations:', err)
    }
  },

  createConversation: async (agentId, mode, workspaceId) => {
    try {
      const selectedAtStart = get().currentConversationId
      const resolvedAgentId = agentId || ''
      const workspaceState = useWorkspaceStore.getState()
      const resolvedWorkspaceId = workspaceId === undefined ? workspaceState.activeWorkspaceId : workspaceId
      const workspace = workspaceState.workspaces.find((item) => item.id === resolvedWorkspaceId)
      const conv = await window.eva.conversation.create({
        title: 'New Conversation',
        agentId: resolvedAgentId,
        mode: mode || 'normal',
        workspaceId: workspace?.id,
        accessScope: workspace ? 'workspace' : 'full',
        permissionLevel: workspace ? 'workspace' : 'full-access',
        fileAccessGrants: [],
        ...(workspace?.path ? { workspacePath: workspace.path } : {}),
      })
      set((s) => ({
        conversations: [conv, ...s.conversations],
        ...(s.currentConversationId === selectedAtStart ? { ...switchChat(s, conv.id), messages: [], isConversationLoading: false, error: null } : {}),
      }))
      return conv
    } catch (err) {
      console.error('Failed to create conversation:', err)
      throw err
    }
  },

  selectConversation: async (id) => {
    const requestSequence = ++conversationLoadSequence
    try {
      set(state => ({ ...switchChat(state, id), messages: [], historyOffset: null, loadingEarlier: false, isConversationLoading: true, error: null }))
      const result = await window.eva.conversation.load(id, {})
      if (get().currentConversationId === id && requestSequence === conversationLoadSequence) {
        const state = get()
        const pendingIds = state.pendingMessageIds[id] || []
        const messages = mergePendingMessages(result.messages, state.messages, pendingIds)
        const persistedIds = new Set(result.messages.map((message) => message.id))
        const remainingPendingIds = pendingIds.filter((messageId) => !persistedIds.has(messageId))
        set((current) => ({
          messages,
          historyOffset: result.offset ?? 0,
          isConversationLoading: false,
          pendingMessageIds: remainingPendingIds.length > 0
            ? { ...current.pendingMessageIds, [id]: remainingPendingIds }
            : Object.fromEntries(Object.entries(current.pendingMessageIds).filter(([conversationId]) => conversationId !== id)),
        }))
        const terminalStatus = result.conversation.executionStatus
        if ((terminalStatus === 'completed' || terminalStatus === 'failed' || terminalStatus === 'cancelled') && !result.conversation.executionStatusAcknowledgedAt) {
          const acknowledgedAt = Date.now()
          await window.eva.conversation.update(id, { executionStatusAcknowledgedAt: acknowledgedAt })
          set((state) => ({
            conversations: state.conversations.map((conversation) =>
              conversation.id === id ? { ...conversation, executionStatusAcknowledgedAt: acknowledgedAt } : conversation
            ),
          }))
        }
        const snapshot = await window.eva.task.getSnapshot(id)
        if (get().currentConversationId === id) useTaskStore.getState().hydrateSnapshot(snapshot)
      }
    } catch (err) {
      console.error('Failed to load conversation:', err)
      if (get().currentConversationId === id && requestSequence === conversationLoadSequence) set({ isConversationLoading: false, error: String(err) })
    }
  },

  loadEarlier: async () => {
    const { currentConversationId: id, historyOffset: before, loadingEarlier } = get()
    if (!id || !before || loadingEarlier) return
    const sequence = conversationLoadSequence
    set({ loadingEarlier: true })
    try {
      const result = await window.eva.conversation.load(id, { before })
      if (get().currentConversationId !== id || get().historyOffset !== before || sequence !== conversationLoadSequence) return
      set(state => {
        const existing = new Set(state.messages.map(message => message.id))
        return { messages: [...result.messages.filter(message => !existing.has(message.id)), ...state.messages], historyOffset: result.offset ?? 0 }
      })
    } catch (error) {
      if (get().currentConversationId === id) set({ error: String(error) })
    } finally {
      if (get().currentConversationId === id && sequence === conversationLoadSequence) set({ loadingEarlier: false })
    }
  },

  refreshConversation: async (id) => {
    if (get().currentConversationId !== id) return
    const requestSequence = ++conversationLoadSequence
    try {
      set({ loadingEarlier: false })
      const result = await window.eva.conversation.load(id, { from: get().historyOffset ?? undefined })
      if (get().currentConversationId !== id || requestSequence !== conversationLoadSequence) return
      set((state) => {
        const stream = state.streamingByConversation[id]
        const pendingIds = state.pendingMessageIds[id] || []
        const messages = mergePendingMessages(result.messages, state.messages, pendingIds)
        const persistedIds = new Set(result.messages.map((message) => message.id))
        const remainingPendingIds = pendingIds.filter((messageId) => !persistedIds.has(messageId))
        const assistantIndex = [...result.messages].map((message) => message.role).lastIndexOf('assistant')
        const persistedReply = assistantIndex >= 0 ? result.messages[assistantIndex] : undefined
        const hasUserAfterReply = assistantIndex >= 0 && result.messages.slice(assistantIndex + 1).some((message) => message.role === 'user')
        const streamWasPersisted = Boolean(
          stream?.isStreaming &&
          !hasUserAfterReply &&
          stream.content &&
          persistedReply?.content &&
          persistedReply.content.startsWith(stream.content)
        )
        // A round the user stopped keeps its revealed text until the cancelled
        // row arrives, otherwise the transcript would lose what was on screen
        // while the run is still unwinding. Match loosely: the persisted copy
        // also carries the answer paragraphs written before a tool cycle.
        const stoppedTextIsPersisted = Boolean(
          stream && !stream.isStreaming && !hasUserAfterReply &&
          stream.content &&
          persistedReply?.content?.includes(stream.content)
        )
        return {
          messages,
          historyOffset: result.offset ?? 0,
          isConversationLoading: false,
          pendingMessageIds: remainingPendingIds.length > 0
            ? { ...state.pendingMessageIds, [id]: remainingPendingIds }
            : Object.fromEntries(Object.entries(state.pendingMessageIds).filter(([conversationId]) => conversationId !== id)),
          ...(streamWasPersisted || stoppedTextIsPersisted
            ? { streamingByConversation: { ...state.streamingByConversation, [id]: createIdleStream() } }
            : {}),
        }
      })
      const snapshot = await window.eva.task.getSnapshot(id)
      if (get().currentConversationId === id) useTaskStore.getState().hydrateSnapshot(snapshot)
    } catch (err) {
      console.error('Failed to refresh conversation:', err)
      if (get().currentConversationId === id && conversationLoadSequence === requestSequence) set({ error: String(err), isConversationLoading: false })
    }
  },

  deleteConversation: async (id) => {
    try {
      await window.eva.conversation.delete(id)
      dispatchedDrafts.delete(id)
      const wasSelected = get().currentConversationId === id
      set(s => {
        const conversations = s.conversations.filter(c => c.id !== id)
        const next = conversations.find(c => !c.archived)?.id ?? null
        const change: Partial<ChatState> = wasSelected ? { ...switchChat(s, next), messages: [] } : {}
        const drafts = { ...(change.drafts ?? s.drafts) }
        delete drafts[id]
        const { [id]: _stream, ...streamingByConversation } = s.streamingByConversation
        const { [id]: _pending, ...pendingMessageIds } = s.pendingMessageIds
        return { ...change, drafts, conversations, streamingByConversation, pendingMessageIds }
      })
      const next = get().currentConversationId
      if (wasSelected && next) await get().selectConversation(next)
    } catch (err) {
      console.error('Failed to delete conversation:', err)
    }
  },

  archiveConversation: async (id) => {
    try {
      await window.eva.conversation.update(id, { archived: true })
      const wasSelected = get().currentConversationId === id
      set(state => {
        const conversations = state.conversations.map(item => item.id === id ? { ...item, archived: true } : item)
        const next = conversations.find(c => !c.archived)?.id ?? null
        const { [id]: _removed, ...streamingByConversation } = state.streamingByConversation
        return { ...(wasSelected ? { ...switchChat(state, next), messages: [] } : {}), conversations, streamingByConversation }
      })
      const next = get().currentConversationId
      if (wasSelected && next) await get().selectConversation(next)
    } catch (err) {
      console.error('Failed to archive conversation:', err)
    }
  },

  restoreConversation: async (id) => {
    try {
      await window.eva.conversation.update(id, { archived: false })
      set((state) => ({
        conversations: state.conversations.map((conversation) =>
          conversation.id === id ? { ...conversation, archived: false } : conversation
        ),
      }))
    } catch (err) {
      console.error('Failed to restore conversation:', err)
    }
  },

  setConversationAgent: async (id, agentId) => {
    const conversation = get().conversations.find((item) => item.id === id)
    if (!conversation || conversation.agentId === agentId) return

    try {
      await window.eva.conversation.update(id, { agentId })
      set((state) => ({
        conversations: state.conversations.map((item) =>
          item.id === id ? { ...item, agentId } : item
        ),
      }))
    } catch (err) {
      console.error('Failed to update conversation agent:', err)
    }
  },

  setConversationPermissions: async (id, permissionLevel, fileAccessGrants) => {
    const conversation = get().conversations.find((item) => item.id === id)
    if (!conversation) return

    const nextGrants = fileAccessGrants ?? conversation.fileAccessGrants ?? []
    try {
      await window.eva.conversation.update(id, { permissionLevel, fileAccessGrants: nextGrants })
      set((state) => ({
        conversations: state.conversations.map((item) =>
          item.id === id ? { ...item, permissionLevel, fileAccessGrants: nextGrants } : item
        ),
      }))
    } catch (err) {
      console.error('Failed to update conversation permissions:', err)
    }
  },

  setConversationSymposium: async (id, symposium) => {
    try {
      await window.eva.conversation.update(id, { symposium })
      set((state) => ({
        conversations: state.conversations.map((conversation) =>
          conversation.id === id ? { ...conversation, symposium } : conversation
        ),
      }))
    } catch (err) {
      console.error('Failed to update Symposium capabilities:', err)
      throw err
    }
  },

  setConversationGitBranch: async (id, branch) => {
    try {
      const updated = await window.eva.git.switchBranch(id, branch)
      if (!updated) return
      set((state) => ({
        conversations: state.conversations.map((conversation) =>
          conversation.id === id ? updated : conversation
        ),
      }))
    } catch (err) {
      console.error('Failed to switch conversation Git branch:', err)
      throw err
    }
  },

  sendMessage: async (agentId, replay) => {
    const currentConversationId = get().currentConversationId
    if (replay && replay.conversationId !== currentConversationId) return
    const draft = replay ? {
      inputText: replay.content, quotedMessage: replay.quotedMessage ?? null, referenceImages: replay.images ?? [],
      documentAttachments: replay.attachments ?? [], attachedSkill: replay.attachedSkillName ? { name: replay.attachedSkillName, description: '' } : null,
    } : chatDraft(get())
    const { inputText, quotedMessage, referenceImages, documentAttachments, attachedSkill } = draft
    if ((!inputText.trim() && referenceImages.length === 0 && documentAttachments.length === 0) || (currentConversationId && get().streamingByConversation[currentConversationId]?.isStreaming)) return
    if (sendStartInFlight) return
    sendStartInFlight = true

    try {
      const messageContent = inputText.trim() || (referenceImages.length ? 'Review the attached reference images.' : 'Read and analyze the attached files.')

      let convId = currentConversationId
      const existingConversation = convId
        ? get().conversations.find((item) => item.id === convId)
        : null
      // Let the main process assign the configured primary Agent to a brand-new
      // conversation. Existing conversations always retain their own Agent.
      const requestedAgentId = agentId || existingConversation?.agentId

      // Create conversation if none exists
      if (!convId) {
        const conv = await get().createConversation(requestedAgentId)
        convId = conv.id
      }

      const initialTitle = createConversationTitle(messageContent)
      const conversation = get().conversations.find((item) => item.id === convId)

      // Selecting an image is explicit consent to let this conversation read it.
      // Preserve workspace write access while adding image folders as read-only grants.
      if (conversation && conversation.permissionLevel !== 'full-access' && (referenceImages.length > 0 || documentAttachments.length > 0)) {
        const existingGrants = conversation.fileAccessGrants || []
        const nextGrants = [...existingGrants]
        for (const image of referenceImages) {
          const folder = parentDirectory(image.path)
          if (folder && !nextGrants.some((grant) => grant.path === folder)) {
            nextGrants.push({ path: folder, access: 'read' })
          }
        }
        if (nextGrants.length !== existingGrants.length || conversation.permissionLevel !== 'granted-folders') {
          await get().setConversationPermissions(convId, 'granted-folders', nextGrants)
        }
      }
      if (conversation?.title === 'New Conversation' && conversation.messageCount === 0) {
        try {
          await window.eva.conversation.update(convId, { title: initialTitle, titleSource: 'auto' })
          set((state) => ({
            conversations: state.conversations.map((item) =>
              item.id === convId ? { ...item, title: initialTitle, titleSource: 'auto' } : item
            ),
          }))
        } catch (err) {
          console.error('Failed to set initial conversation title:', err)
        }
      }

      // The previous round can still be revealing text after its reply was
      // persisted. Drop those leftovers before this round resets the stream,
      // otherwise they replay inside the new reply.
      dropQueuedItemsFor(convId)

      // Add user message to UI immediately
      const userMessage: ChatMessage = {
        id: generateId(),
        conversationId: convId,
        role: 'user',
        content: messageContent,
        quotedMessage: quotedMessage || undefined,
        attachments: documentAttachments,
        images: referenceImages,
        attachedSkillName: attachedSkill?.name,
        timestamp: Date.now(),
      }

      if (!replay) dispatchedDrafts.set(convId, { messageId: userMessage.id, draft })
      set((s) => {
        const foreground = s.currentConversationId === convId
        const draftKey = currentConversationId ?? ''
        const drafts = { ...s.drafts }
        const original = s.currentConversationId === currentConversationId ? s : drafts[draftKey]
        const consume = !replay && original && sameDraft(original, draft)
        if (consume && s.currentConversationId !== currentConversationId) delete drafts[draftKey]
        return {
          drafts,
          ...(consume && s.currentConversationId === currentConversationId ? emptyDraft() : {}),
          messages: foreground ? [...s.messages, userMessage] : s.messages,
          pendingMessageIds: {
            ...s.pendingMessageIds,
            [convId!]: [...new Set([...(s.pendingMessageIds[convId!] || []), userMessage.id])],
          },
          streamingByConversation: {
            ...s.streamingByConversation,
            [convId!]: { isStreaming: true, content: '', reasoningContent: '', toolCalls: [], executionTimeline: [], progressUpdates: [], startedAt: Date.now() },
          },
          error: foreground ? null : s.error,
        }
      })

      try {
        await window.eva.chat.send(convId, messageContent, requestedAgentId, referenceImages, documentAttachments, quotedMessage || undefined, userMessage.id, attachedSkill?.name)
      } catch (err) {
        console.error('Failed to send message:', err)
        set((s) => ({
          ...restoreFailedDraft(s, convId!, userMessage.id),
          streamingByConversation: { ...s.streamingByConversation, [convId!]: createIdleStream() },
          // The send never reached the persistence layer, so the optimistic row
          // has nothing to reconcile against and would stay on screen forever.
          pendingMessageIds: Object.fromEntries(Object.entries(s.pendingMessageIds).filter(([id]) => id !== convId)),
          messages: s.messages.filter(message => message.id !== userMessage.id),
          error: s.currentConversationId === convId ? String(err) : s.error,
        }))
        dispatchedDrafts.delete(convId)
      }
    } finally {
      sendStartInFlight = false
    }
  },

  continueAfterError: async () => {
    const state = get(), id = state.currentConversationId, failure = state.recoverableError
    const conversation = state.conversations.find(item => item.id === id)
    if (!id || !failure || failure.conversationId !== id || failure.error !== state.error || failure.unsaved
      || state.streamingByConversation[id]?.isStreaming || !conversation || conversation.channel
      || conversation.executionStatus !== 'failed' || (conversation.mode && conversation.mode !== 'normal')
      || conversation.parentConversationId || conversation.symposium || conversation.requirementImplementation) return
    // A new instruction continues from durable history; it does not replay the failed user request.
    await get().sendMessage(undefined, { id: generateId(), conversationId: id, role: 'user', timestamp: Date.now(),
      content: '继续上次未完成的任务。先核对已保存的回复、工具结果和当前文件，只完成剩余工作。对上次结果未确认的写入或命令先核实状态，不要自动重复执行。' })
  },

  abortStream: () => {
    const { currentConversationId } = get()
    if (!currentConversationId) return
    // Text already queued for reveal is no longer part of any live round.
    dropQueuedItemsFor(currentConversationId)

    // The main process suppresses every later event from the cancelled run.
    // End the renderer state immediately as well; otherwise the red Stop
    // button and "正在执行" indicator remain stuck forever waiting for a
    // terminal event that is intentionally no longer forwarded. The revealed
    // text stays: the cancelled reply row is only written after the run stops
    // unwinding, and refreshConversation clears this copy once it lands.
    set((s) => ({
      streamingByConversation: {
        ...s.streamingByConversation,
        [currentConversationId]: {
          ...(s.streamingByConversation[currentConversationId] || createIdleStream()),
          isStreaming: false,
          goalConfirmation: undefined,
          toolApproval: undefined,
          askUser: undefined,
        },
      },
    }))
    dispatchedDrafts.delete(currentConversationId)
    void window.eva.chat.abort(currentConversationId)
  },

  decideGoalConfirmation: async (conversationId, confirmationId, approved) => {
    const accepted = await window.eva.chat.decideGoalConfirmation(conversationId, confirmationId, approved)
    if (!accepted) return
    set((state) => {
      const stream = state.streamingByConversation[conversationId]
      if (!stream || stream.goalConfirmation?.id !== confirmationId) return state
      return {
        streamingByConversation: {
          ...state.streamingByConversation,
          [conversationId]: {
            ...stream,
            goalConfirmation: undefined,
          },
        },
      }
    })
  },

  decideToolApproval: async (conversationId, approvalId, approved, rememberScope = 'once') => {
    await window.eva.chat.decideToolApproval(conversationId, approvalId, approved, rememberScope)
    // A late decision must also dismiss its dead card; never touch a newer ID.
    set((state) => {
      const stream = state.streamingByConversation[conversationId]
      if (!stream || stream.toolApproval?.id !== approvalId) return state
      return {
        streamingByConversation: {
          ...state.streamingByConversation,
          [conversationId]: {
            ...stream,
            toolApproval: undefined,
          },
        },
      }
    })
  },

  decideAskUser: async (conversationId, askId, optionId) => {
    await window.eva.chat.decideAskUser(conversationId, askId, optionId)
    // A card the runtime no longer holds (timed out, superseded) is dead either
    // way: drop it so it cannot sit there unclickable.
    set((state) => {
      const stream = state.streamingByConversation[conversationId]
      if (!stream || stream.askUser?.id !== askId) return state
      return {
        streamingByConversation: {
          ...state.streamingByConversation,
          [conversationId]: {
            ...stream,
            askUser: undefined,
          },
        },
      }
    })
  },

  appendStreamEvent: (event) => {
    const conversationId = event.conversationId
    if (!conversationId) return
    if (['native_event', 'text_delta', 'reasoning_delta', 'tool_call_start', 'tool_result'].includes(event.type)) {
      set(state => {
        const stream = state.streamingByConversation[conversationId]
        return stream?.isStreaming ? { streamingByConversation: { ...state.streamingByConversation,
          [conversationId]: { ...stream, lastActivityAt: event.nativeEvent?.timestamp ?? Date.now() } } } : {}
      })
    }
    const agentIdentity = event.agentName
      ? { agentId: event.agentId, agentName: event.agentName }
      : {}
    switch (event.type) {
      case 'native_event': {
        const nativeEvent = event.nativeEvent
        if (!nativeEvent) break
        set(s => {
          const existing = s.streamingByConversation[conversationId]
          if (existing && !existing.isStreaming) return s
          const stream = existing || createIdleStream()
          const events = stream.nativeAgent?.events || []
          const nextEvents = appendNativeEvent(events, nativeEvent)
          if (nextEvents === events) return s
          let content = stream.content
          if (nativeEvent.type === 'message_start' || nativeEvent.type === 'tool_start') content = ''
          if (nativeEvent.type === 'text_delta') content += nativeEvent.content || ''
          if (nativeEvent.type === 'message_end' && nativeEvent.content !== undefined) content = nativeEvent.content
          return { streamingByConversation: { ...s.streamingByConversation, [conversationId]: {
            ...stream, ...agentIdentity, isStreaming: true, content,
            ...(['text_delta', 'tool_start', 'message_end'].includes(nativeEvent.type) ? { reasoningActive: false } : {}),
            nativeAgent: { engine: nativeEvent.engine, events: nextEvents },
          } } }
        })
        break
      }
      case 'request_status': {
        if (!event.requestStatus) break
        set(state => {
          const stream = state.streamingByConversation[conversationId]
          if (stream && !stream.isStreaming) return {}
          return { streamingByConversation: { ...state.streamingByConversation, [conversationId]: {
            ...(stream || createIdleStream()), ...agentIdentity, isStreaming: true, requestStatus: event.requestStatus,
          } } }
        })
        break
      }
      case 'thinking': {
        set((s) => {
          const existingStream = s.streamingByConversation[conversationId]
          if (existingStream && !existingStream.isStreaming) return s
          return { streamingByConversation: { ...s.streamingByConversation, [conversationId]: { ...(existingStream || createIdleStream()), ...agentIdentity, isStreaming: true } } }
        })
        break
      }

      case 'execution_timeline': {
        if (event.executionTimeline) {
          set((s) => {
            const existingStream = s.streamingByConversation[conversationId]
            if (existingStream && !existingStream.isStreaming) return s
            const stream = existingStream || createIdleStream()
            return {
              streamingByConversation: {
                ...s.streamingByConversation,
                [conversationId]: {
                  ...stream,
                  ...agentIdentity,
                  isStreaming: true,
                  executionTimeline: event.executionTimeline!,
                },
              },
            }
          })
        }
        break
      }

      case 'progress': {
        if (!event.content || !event.progressKind) break
        const progressMessage: ChatMessage = {
          id: event.messageId || generateId(),
          conversationId,
          role: 'assistant',
          content: event.content,
          progressKind: event.progressKind,
          timestamp: Date.now(),
        }
        set((s) => {
          const existingStream = s.streamingByConversation[conversationId]
          if (existingStream && !existingStream.isStreaming) return s
          return {
            streamingByConversation: {
              ...s.streamingByConversation,
              [conversationId]: {
                ...(existingStream || createIdleStream()),
                isStreaming: true,
                progressUpdates: [
                  ...(existingStream?.progressUpdates || []),
                  { id: progressMessage.id, kind: event.progressKind!, content: event.content!, item: event.progressItem, timestamp: progressMessage.timestamp },
                ],
              },
            },
          }
        })
        break
      }

      case 'goal_confirmation': {
        if (!event.goalConfirmation) break
        set((s) => {
          const existingStream = s.streamingByConversation[conversationId]
          if (existingStream && !existingStream.isStreaming) return s
          const stream = existingStream || createIdleStream()
          return {
            streamingByConversation: {
              ...s.streamingByConversation,
                [conversationId]: {
                  ...stream,
                  ...agentIdentity,
                  isStreaming: true,
                goalConfirmation: event.goalConfirmation,
              },
            },
          }
        })
        break
      }

      case 'tool_approval_request': {
        if (!event.toolApproval) break
        set((s) => {
          // No streaming check here: the round that produced the tool call writes
          // its own assistant row and settles the stream before dispatch waits for
          // the click, so isStreaming is already false when this lands. Keeping a
          // guard here would hide the only card the call can be approved from and
          // let it auto-deny at 60s — the same defect `ask_user_request` had.
          const stream = s.streamingByConversation[conversationId] || createIdleStream()
          return {
            streamingByConversation: {
              ...s.streamingByConversation,
              [conversationId]: {
                ...stream,
                ...agentIdentity,
                isStreaming: true,
                toolApproval: event.toolApproval,
              },
            },
          }
        })
        break
      }

      case 'tool_approval_closed': {
        set((s) => {
          const stream = s.streamingByConversation[conversationId]
          if (!stream || stream.toolApproval?.id !== event.toolApprovalId) return s
          return { streamingByConversation: { ...s.streamingByConversation, [conversationId]: { ...stream, toolApproval: undefined } } }
        })
        if (event.content) pushToast({ kind: 'warning', title: '工具未执行：审批超时', description: event.content, durationMs: 9000 })
        break
      }

      case 'permissions_changed': {
        dropQueuedItemsFor(conversationId)
        set((s) => {
          const stream = s.streamingByConversation[conversationId] || createIdleStream()
          return { streamingByConversation: { ...s.streamingByConversation, [conversationId]: {
            ...stream, isStreaming: false, toolApproval: undefined, askUser: undefined, goalConfirmation: undefined,
          } } }
        })
        pushToast({ kind: 'info', title: '权限已更新，本轮已停止', description: '发送“继续”后使用新权限。已执行的操作会保留。', durationMs: 9000 })
        break
      }

      case 'ask_user_request': {
        if (!event.askUser) break
        set((s) => {
          // No streaming check here: a tool-calling round settles its own stream
          // before the tool runs, so the flag is already false at this point.
          // Main only sends this event while a turn is genuinely waiting on the
          // human, and dropping it would strand that turn until the wait times out.
          const stream = s.streamingByConversation[conversationId] || createIdleStream()
          return {
            streamingByConversation: {
              ...s.streamingByConversation,
              [conversationId]: {
                ...stream,
                ...agentIdentity,
                isStreaming: true,
                askUser: event.askUser,
              },
            },
          }
        })
        break
      }

      case 'ask_user_closed': {
        const askUserId = event.askUserId
        if (!askUserId) break
        set((s) => {
          const stream = s.streamingByConversation[conversationId]
          if (!stream || stream.askUser?.id !== askUserId) return s
          return {
            streamingByConversation: {
              ...s.streamingByConversation,
              [conversationId]: { ...stream, askUser: undefined },
            },
          }
        })
        break
      }

      case 'reasoning_delta': {
        if (event.content) {
          set((s) => {
            const existingStream = s.streamingByConversation[conversationId]
            if (existingStream && !existingStream.isStreaming) return s
            const stream = existingStream || createIdleStream()
            if (stream.reasoningSource && !event.reasoningSource) return s
            const prefix = event.reasoningSource && !stream.reasoningSource ? '' : stream.reasoningContent
            return { streamingByConversation: { ...s.streamingByConversation, [conversationId]: { ...stream, ...agentIdentity, isStreaming: true,
              reasoningContent: prefix + event.content!, reasoningSource: event.reasoningSource || stream.reasoningSource,
              reasoningActive: event.reasoningSource === 'provider-response',
            } } }
          })
        }
        break
      }

      case 'text_delta': {
        if (event.content) {
          set((s) => {
            const existingStream = s.streamingByConversation[conversationId]
            // A delayed renderer/IPC text event can arrive just after `done`.
            // The finished stream remains as an idle entry, so do not let that
            // stale delta reopen it and render a duplicate assistant bubble.
            if (existingStream && !existingStream.isStreaming) return s
            const stream = existingStream || createIdleStream()
            return { streamingByConversation: { ...s.streamingByConversation, [conversationId]: { ...stream, isStreaming: true, content: stream.content + event.content!, reasoningActive: false } } }
          })
        }
        break
      }

      case 'text_reset': {
        set((s) => {
          const existingStream = s.streamingByConversation[conversationId]
          if (existingStream && !existingStream.isStreaming) return s
          const stream = existingStream || createIdleStream()
          return {
            streamingByConversation: {
              ...s.streamingByConversation,
              [conversationId]: { ...stream, isStreaming: true, content: '' },
            },
          }
        })
        break
      }

      case 'tool_call_start':
      case 'tool_call_delta': {
        if (event.toolCall) {
          set((s) => {
            const tc = event.toolCall!
            const existingStream = s.streamingByConversation[conversationId]
            if (existingStream && !existingStream.isStreaming) return s
            const stream = existingStream || createIdleStream()
            const existing = stream.toolCalls.find((t) => t.id === tc.id)
            if (existing) {
              return {
                streamingByConversation: { ...s.streamingByConversation, [conversationId]: { ...stream, isStreaming: true, reasoningActive: false, toolCalls: stream.toolCalls.map((t) => t.id === tc.id ? { ...t, ...tc } : t) } },
              }
            }
            return {
              streamingByConversation: { ...s.streamingByConversation, [conversationId]: { ...stream, isStreaming: true, reasoningActive: false, toolCalls: [...stream.toolCalls, {
                  id: tc.id || generateId(),
                  name: tc.name || 'unknown',
                  arguments: (tc.arguments as Record<string, unknown>) || {},
                  result: tc.result,
                  isError: tc.isError,
                }] } },
            }
          })
        }
        break
      }

      case 'tool_result': {
        if (event.toolCallId) {
          set((s) => {
            const existingStream = s.streamingByConversation[conversationId]
            if (existingStream && !existingStream.isStreaming) return s
            const stream = existingStream || createIdleStream()
              return { streamingByConversation: { ...s.streamingByConversation, [conversationId]: { ...stream, toolCalls: stream.toolCalls.map((tc) => tc.id === event.toolCallId ? { ...tc, result: event.toolResult || '', isError: Boolean(event.isError), protocol: event.protocol, ...(event.toolResultImages?.length ? { images: event.toolResultImages } : {}) } : tc) } } }
          })
        }
        break
      }

      case 'done': {
        dispatchedDrafts.delete(conversationId)
        const { streamingByConversation } = get()
        const existingStream = streamingByConversation[conversationId]
        // Ignore duplicate terminal events after this response has already
        // been persisted. They otherwise create a second identical bubble.
        if (existingStream && !existingStream.isStreaming) break
        const stream = existingStream || createIdleStream()

        // The terminal event names the persisted assistant row. When that row
        // is already on screen the stream only has to settle; appending it
        // again would duplicate the reply. A terminal event that names an
        // older row while a newer round streams is a leftover from the
        // previous round and must leave the live stream untouched.
        const persistedReply = event.messageId
          ? get().messages.find((message) => message.id === event.messageId)
          : undefined
        if (persistedReply) {
          if (stream.startedAt !== null && persistedReply.timestamp < stream.startedAt) break
          dropQueuedItemsFor(conversationId)
          set((s) => ({
            pendingMessageIds: Object.fromEntries(Object.entries(s.pendingMessageIds).filter(([id]) => id !== conversationId)),
            streamingByConversation: { ...s.streamingByConversation, [conversationId]: createIdleStream() },
          }))
          get().loadConversations()
          break
        }

        // For 'done' event, content may carry the final full content
        const finalContent = event.content || stream.content

        // A conversation refresh can persist this answer while the renderer
        // is still draining its character-reveal queue. In that race the
        // queued terminal event must settle the stream, not append the same
        // assistant message a second time. Only dedupe the latest assistant
        // turn; an older identical answer followed by a new user message is
        // a legitimate response and must remain visible.
        const currentMessages = get().messages
        const matchingAssistantIndex = finalContent
          ? [...currentMessages].map((message) => message.role === 'assistant' && message.content === finalContent).lastIndexOf(true)
          : -1
        const hasUserAfterMatchingAssistant = matchingAssistantIndex >= 0
          && currentMessages.slice(matchingAssistantIndex + 1).some((message) => message.role === 'user')
        if (matchingAssistantIndex >= 0 && !hasUserAfterMatchingAssistant) {
          set((s) => ({
            pendingMessageIds: Object.fromEntries(Object.entries(s.pendingMessageIds).filter(([id]) => id !== conversationId)),
            streamingByConversation: { ...s.streamingByConversation, [conversationId]: createIdleStream() },
          }))
          get().loadConversations()
          break
        }

        if (finalContent || stream.toolCalls.length > 0) {
          // Status notes ("正在汇总…") exist only while the round is running;
          // the main process drops them too, so this fallback copy must not be
          // the path that writes them into the transcript.
          const transcriptTimeline = stream.executionTimeline.filter((entry) => entry.kind !== 'note')
          const assistantMessage: ChatMessage = {
            id: event.messageId || generateId(),
            conversationId,
            role: 'assistant',
            content: finalContent,
            nativeAgent: stream.nativeAgent,
            reasoningContent: stream.reasoningContent || undefined,
            reasoningSource: stream.reasoningSource,
            executionTimeline: transcriptTimeline.length > 0 ? transcriptTimeline : undefined,
            progressUpdates: stream.progressUpdates.length > 0 ? stream.progressUpdates : undefined,
            toolCalls: stream.toolCalls.length > 0 ? stream.toolCalls : undefined,
            usage: event.usage,
            finishReason: event.finishReason,
            timing: event.timing,
            timestamp: Date.now(),
          }
          set((s) => ({
            messages: s.currentConversationId === conversationId ? [...s.messages, assistantMessage] : s.messages,
            pendingMessageIds: Object.fromEntries(Object.entries(s.pendingMessageIds).filter(([id]) => id !== conversationId)),
            streamingByConversation: { ...s.streamingByConversation, [conversationId]: createIdleStream() },
          }))
        } else {
          set((s) => ({ streamingByConversation: { ...s.streamingByConversation, [conversationId]: createIdleStream() } }))
        }

        // Refresh conversation list
        get().loadConversations()
        break
      }

      case 'error': {
        const errorMsg = event.error || 'An error occurred'
        set((s) => ({
          ...restoreFailedDraft(s, conversationId, event.unsavedMessageId),
          streamingByConversation: { ...s.streamingByConversation, [conversationId]: createIdleStream() },
          // The optimistic user row only bridged the gap until the persistence
          // snapshot. A failed round never produced one, so keeping the id would
          // leave a bubble that storage does not contain.
          pendingMessageIds: Object.fromEntries(Object.entries(s.pendingMessageIds).filter(([id]) => id !== conversationId)),
          error: s.currentConversationId === conversationId ? errorMsg : s.error,
          recoverableError: s.currentConversationId === conversationId ? { conversationId, error: errorMsg, unsaved: Boolean(event.unsavedMessageId) } : s.recoverableError,
        }))
        // The main process persists the canonical failure message and then
        // emits a conversation refresh. Avoid showing a second, transient
        // assistant bubble with raw gateway text before that record arrives.
        dispatchedDrafts.delete(conversationId)
        void get().refreshConversation(conversationId)
        break
      }
    }
  },

  clearCurrentChat: () => {
    const currentConversationId = get().currentConversationId
    if (currentConversationId) dropQueuedItemsFor(currentConversationId)
    set((s) => {
      const conversationId = s.currentConversationId
      if (!conversationId) return { messages: [], error: null }
      return {
        messages: [],
        streamingByConversation: { ...s.streamingByConversation, [conversationId]: createIdleStream() },
        error: null,
      }
    })
  },
}))
