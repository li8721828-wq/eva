import { useCallback, useRef, useState } from 'react'
import { useChatStore } from '@/stores/use-chat-store'
import { useAppStore } from '@/stores/use-app-store'
import { useWorkspaceStore } from '@/stores/use-workspace-store'
import { deliveryCommandCopy, parseDeliveryCommand } from '@/lib/chat-commands'

export function useDeliveryCommand() {
  const currentId = useChatStore(state => state.currentConversationId)
  const workspaceId = useWorkspaceStore(state => state.activeWorkspaceId)
  const language = useAppStore(state => state.language)
  const requests = useRef(new Map<string, { payload: string; requestId: string; pending: boolean }>())
  const [pending, setPending] = useState<Set<string>>(new Set())
  const currentKey = currentId ?? `new:${workspaceId ?? ''}`

  const send = useCallback(async (input: string): Promise<boolean> => {
    const command = parseDeliveryCommand(input)
    if (!command) return false
    const chat = useChatStore.getState()
    const sourceId = chat.currentConversationId
    const source = chat.conversations.find(conversation => conversation.id === sourceId)
    const labels = deliveryCommandCopy[language]
    if (source?.channel || source?.parentConversationId || source?.symposium || source?.requirementImplementation
      || !(source?.workspaceId || source?.workspacePath || useWorkspaceStore.getState().activeWorkspaceId)) {
      chat.setError(labels.project)
      return true
    }
    if (!command.requirement) { chat.setError(labels.empty); return true }
    const context = { attachments: chat.documentAttachments, images: chat.referenceImages.map(({ dataUrl: _dataUrl, ...image }) => image),
      quotedMessage: chat.quotedMessage ?? undefined, attachedSkillName: chat.attachedSkill?.name }
    const payload = JSON.stringify({ requirement: command.requirement, ...context })
    const sourceKey = sourceId ?? `new:${useWorkspaceStore.getState().activeWorkspaceId ?? ''}`
    const previous = requests.current.get(sourceKey)
    if (previous?.pending) return true
    const request = previous?.payload === payload ? previous
      : { payload, requestId: crypto.randomUUID(), pending: false }
    request.pending = true
    requests.current.set(sourceKey, request)
    const keys = [sourceKey]
    const markPending = () => setPending(value => new Set([...value, ...keys]))
    markPending()
    let conversationId = sourceId
    try {
      chat.setError(null)
      const conversation = source ?? await chat.createConversation()
      conversationId = conversation.id
      if (useChatStore.getState().currentConversationId !== conversation.id) return true
      keys.push(conversation.id)
      requests.current.set(conversation.id, request)
      markPending()
      const run = await window.eva.complexDelivery.submit(conversation.id, { ...command, ...context, requestId: request.requestId, language })
      // The user can type in or switch drafts while the host registers the workflow.
      useChatStore.getState().updateDraft(conversation.id, draft => draft.inputText === input
        && JSON.stringify(draft.documentAttachments) === JSON.stringify(context.attachments)
        && JSON.stringify(draft.referenceImages.map(({ dataUrl: _dataUrl, ...image }) => image)) === JSON.stringify(context.images)
        && JSON.stringify(draft.quotedMessage ?? undefined) === JSON.stringify(context.quotedMessage)
        && draft.attachedSkill?.name === context.attachedSkillName
        ? { inputText: '', quotedMessage: null, attachedSkill: null, documentAttachments: [], referenceImages: [] } : {})
      for (const key of keys) if (requests.current.get(key) === request) requests.current.delete(key)
      await useChatStore.getState().refreshConversation(conversation.id)
      if (useChatStore.getState().currentConversationId === conversation.id) useAppStore.getState().openDeliveryWorkflow(conversation.id, run.id)
    } catch (error) {
      if (useChatStore.getState().currentConversationId === conversationId) {
        useChatStore.getState().setError(error instanceof Error ? error.message : labels.failed)
        if (conversationId) useAppStore.getState().openDeliveryWorkflow(conversationId)
      }
    } finally {
      request.pending = false
      setPending(value => { const next = new Set(value); for (const key of keys) next.delete(key); return next })
    }
    return true
  }, [language])

  return { send, submitting: pending.has(currentKey) }
}
