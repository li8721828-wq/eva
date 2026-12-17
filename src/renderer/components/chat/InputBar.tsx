import React, { useRef, useCallback, useEffect, useMemo, useState } from 'react'
import { useChatStore } from '@/stores/use-chat-store'
import { useAppStore } from '@/stores/use-app-store'
import { useTaskStore } from '@/stores/use-task-store'
import { useSymposiumStore } from '@/stores/use-symposium-store'
import { useWorkspaceStore } from '@/stores/use-workspace-store'
import { cn } from '@/lib/utils'
import { shouldUseExpertTeam } from '@/lib/team-routing'
import { isMaterialSimulationRequest } from '@/lib/requirement-intent'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import { AskUserCard } from './AskUserCard'
import { ToolApprovalCard } from './ToolApprovalCard'
import { HarnessBrowserPermission } from './HarnessBrowserPermission'
import { ReferenceImagePreview } from './ReferenceImagePreview'
import { Bot, Brain, ClipboardList, FileText, FolderKey, FolderLock, FolderOpen, HardDrive, Quote, Send, Sparkles, Square, X } from 'lucide-react'
import { uiCopy } from '@/lib/ui-copy'
import type { ConversationPermissionLevel } from '../../../shared/types'
import type { ProviderConfigEntry } from '../../../shared/types/provider'
import { useShallow } from 'zustand/react/shallow'
import { activeSlashCommand, buildSlashPopoverItems, deliveryCommandCopy, parseDeliveryCommand, type ChatSlashCommand, type SlashPopoverItem } from '@/lib/chat-commands'
import { useDeliveryCommand } from '@/hooks/use-delivery-command'
import { useChatAttachments } from '@/hooks/use-chat-attachments'
import { pushToast } from '@/stores/use-toast-store'
import { shellCopy } from '@/lib/shell-copy'
import { reasoningCapabilityForModel, selectedReasoning, type ReasoningSelection } from '../../../shared/model-reasoning'
import { reasoningCopy } from '@/lib/reasoning-copy'

export interface InputBarProps {
  className?: string
}

const COMMAND_INPUT_SEPARATOR = ' '

function getConnectionDisplayName(provider: ProviderConfigEntry): string {
  const defaultNames: Record<ProviderConfigEntry['type'], string> = {
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    deepseek: 'DeepSeek',
    custom: 'Custom (OpenAI-compatible)',
  }
  return provider.name === defaultNames[provider.type]
    ? (provider.type === 'custom' ? 'Custom' : defaultNames[provider.type])
    : provider.name
}

export function InputBar({ className }: InputBarProps) {
  const { conversations, createConversation, currentConversationId, inputText, quotedMessage, referenceImages, documentAttachments, attachedSkill, setConversationPermissions, setInputText, setQuotedMessage, setReferenceImages, setDocumentAttachments, setAttachedSkill, sendMessage, abortStream, addMessage, setError, startRequirementProgress, updateRequirementProgress, finishRequirementProgress } = useChatStore(useShallow((state) => ({
    conversations: state.conversations,
    createConversation: state.createConversation,
    currentConversationId: state.currentConversationId,
    inputText: state.inputText,
    quotedMessage: state.quotedMessage,
    referenceImages: state.referenceImages,
    documentAttachments: state.documentAttachments,
    attachedSkill: state.attachedSkill,
    setConversationPermissions: state.setConversationPermissions,
    setInputText: state.setInputText,
    setQuotedMessage: state.setQuotedMessage,
    setReferenceImages: state.setReferenceImages,
    setDocumentAttachments: state.setDocumentAttachments,
    setAttachedSkill: state.setAttachedSkill,
    sendMessage: state.sendMessage,
    abortStream: state.abortStream,
    addMessage: state.addMessage,
    setError: state.setError,
    startRequirementProgress: state.startRequirementProgress,
    updateRequirementProgress: state.updateRequirementProgress,
    finishRequirementProgress: state.finishRequirementProgress,
  })))
  const activeStream = useChatStore((state) => currentConversationId ? state.streamingByConversation[currentConversationId] : undefined)
  const isStreaming = Boolean(activeStream?.isStreaming)
  const askUser = activeStream?.askUser
  const toolApproval = activeStream?.toolApproval
  const decideToolApproval = useChatStore((state) => state.decideToolApproval)
  const decideAskUser = useChatStore((state) => state.decideAskUser)
  const { activeProviderId, activeModel, settingsOpen, setActiveProvider, setActiveModel, workMode, language } = useAppStore(useShallow((state) => ({
    activeProviderId: state.activeProviderId,
    activeModel: state.activeModel,
    settingsOpen: state.settingsOpen,
    setActiveProvider: state.setActiveProvider,
    setActiveModel: state.setActiveModel,
    workMode: state.workMode,
    language: state.language,
  })))
  const isTaskRunning = useTaskStore((state) => Boolean(currentConversationId && state.expertTasks[currentConversationId]?.isRunning))
  const isSymposiumRunning = useSymposiumStore((state) => Boolean(currentConversationId && state.runtimes[currentConversationId]?.status === 'running'))
  const startExpertTask = useTaskStore((state) => state.startExpertTask)
  const abortExpertTask = useTaskStore((state) => state.abortExpertTask)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const highlightRef = useRef<HTMLDivElement>(null)
  const modelSavingRef = useRef(false)
  const [modelSaving, setModelSaving] = useState(false)
  const slashPopoverRef = useRef<HTMLDivElement>(null)
  const [isDraggingAttachments, setIsDraggingAttachments] = useState(false)
  const [savedProviders, setSavedProviders] = useState<ProviderConfigEntry[]>([])
  const [caretPosition, setCaretPosition] = useState(0)
  const [activeMentionIndex, setActiveMentionIndex] = useState(0)
  const [activeCommandIndex, setActiveCommandIndex] = useState(0)
  const [skillChoices, setSkillChoices] = useState<{ name: string; description: string }[]>([])
  const isRequirementSubmitting = useChatStore((state) => Boolean(
    currentConversationId && state.requirementProgressByConversation[currentConversationId]
  ))
  const currentConversation = conversations.find((conversation) => conversation.id === currentConversationId)
  const activeWorkspaceId = useWorkspaceStore(state => state.activeWorkspaceId)
  const delivery = useDeliveryCommand()
  const deliveryLabels = deliveryCommandCopy[language]
  const allowDelivery = Boolean((currentConversation?.workspaceId || currentConversation?.workspacePath || activeWorkspaceId)
    && !currentConversation?.channel && !currentConversation?.parentConversationId && !currentConversation?.symposium && !currentConversation?.requirementImplementation)
  const isSymposiumConversation = Boolean(currentConversation?.symposium)
  const symposiumMentionOptions = currentConversation?.symposium?.participants || []
  const permissionLevel: ConversationPermissionLevel = currentConversation?.permissionLevel || (currentConversation?.accessScope === 'full' ? 'full-access' : 'workspace')
  const composerCopy = uiCopy[language].composer
  const permissionOptions = [
    { value: 'workspace', label: composerCopy.permissionWorkspace, icon: FolderLock },
    { value: 'granted-folders', label: composerCopy.permissionGrantedFolders, icon: FolderKey },
    { value: 'full-access', label: composerCopy.permissionFullAccess, icon: HardDrive },
  ]
  const currentPermission = permissionOptions.find((option) => option.value === permissionLevel) || permissionOptions[0]
  const PermissionIcon = currentPermission.icon
  const permissionTitle = `${composerCopy.filePermission} · ${currentPermission.label}\n${composerCopy.filePermissionHint}`
  const {
    attachmentError,
    setAttachmentError,
    addDocumentPaths,
    handleAttachmentDrop,
    handlePaste,
    removeReferenceImage,
    removeDocumentAttachment,
  } = useChatAttachments({ referenceImages, documentAttachments, setReferenceImages, setDocumentAttachments })

  const symposiumMention = useMemo(() => {
    if (!isSymposiumConversation) return null
    const cursor = Math.min(caretPosition, inputText.length)
    const beforeCursor = inputText.slice(0, cursor)
    const match = beforeCursor.match(/(^|\s)@([^\s@]*)$/)
    if (!match) return null
    return {
      query: match[2].toLowerCase(),
      start: cursor - match[0].length + match[1].length,
      cursor,
    }
  }, [caretPosition, inputText, isSymposiumConversation])

  const filteredSymposiumMentionOptions = useMemo(() => {
    if (!symposiumMention) return []
    return symposiumMentionOptions.filter((participant) => {
      const handle = participant.handle || participant.modelName || participant.model || participant.providerName || participant.id
      const searchable = `${handle} ${participant.providerName} ${participant.modelName} ${participant.model}`.toLowerCase()
      return searchable.includes(symposiumMention.query)
    })
  }, [symposiumMention, symposiumMentionOptions])

  const slashCommand = useMemo(() => {
    return activeSlashCommand(inputText, isSymposiumConversation)
  }, [inputText, isSymposiumConversation])

  const popoverItems = useMemo<SlashPopoverItem[]>(
    () => (slashCommand === null ? [] : buildSlashPopoverItems(slashCommand, skillChoices, { allowDelivery })),
    [skillChoices, slashCommand, allowDelivery],
  )
  const firstSkillPopoverIndex = popoverItems.findIndex((item) => item.kind === 'skill')

  const selectedSlashCommand = useMemo(() => {
    const match = inputText.match(/^\/(?:delivery|requirement(?:-modeling)?|spec|dsl|coding)(?=\s|$)/i)
    return match?.[0] || null
  }, [inputText])

  useEffect(() => {
    setActiveMentionIndex(0)
  }, [symposiumMention?.query, currentConversationId])

  useEffect(() => {
    setActiveCommandIndex(0)
  }, [slashCommand, popoverItems.length])

  useEffect(() => {
    slashPopoverRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [activeCommandIndex, popoverItems.length])

  useEffect(() => {
    if (slashCommand === null) return
    let cancelled = false
    void window.eva.skills.listForConversation(currentConversationId || undefined)
      .then((inventory) => {
        if (!cancelled) setSkillChoices(inventory.skills.map((skill) => ({ description: skill.description, name: skill.name })))
      })
      .catch((error) => {
        console.error('Failed to list skills for the composer:', error)
        if (!cancelled) setSkillChoices([])
      })
    return () => { cancelled = true }
  }, [currentConversationId, slashCommand])

  useEffect(() => {
    if (!selectedSlashCommand || (inputText !== selectedSlashCommand && inputText !== `${selectedSlashCommand} `)) return
    const nextInput = `${selectedSlashCommand}${COMMAND_INPUT_SEPARATOR}`
    setInputText(nextInput)
    setCaretPosition(nextInput.length)
    requestAnimationFrame(() => {
      textareaRef.current?.setSelectionRange(nextInput.length, nextInput.length)
    })
  }, [inputText, selectedSlashCommand, setInputText])

  useEffect(() => window.eva.requirements.onProgress((_event, progress) => updateRequirementProgress(progress)), [updateRequirementProgress])

  const modelChoices = useMemo(() => {
    const visibleProviders = savedProviders.filter((provider) => (
      (provider.isEnabled && provider.apiKey) || provider.id === activeProviderId
    ))
    const choices = visibleProviders.flatMap((provider) => {
      const models = provider.models?.length
        ? provider.models
        : provider.defaultModel
          ? [{ id: provider.defaultModel, name: provider.defaultModel }]
          : []
      return models.map((model) => ({
        value: `${provider.id}\u001f${model.id}`,
        providerId: provider.id,
        modelId: model.id,
        label: `${getConnectionDisplayName(provider)} / ${model.name}`,
      }))
    })
    if (activeProviderId && activeModel && !choices.some((choice) => choice.providerId === activeProviderId && choice.modelId === activeModel)) {
      const active = savedProviders.find((provider) => provider.id === activeProviderId)
      choices.unshift({
        value: `${activeProviderId}\u001f${activeModel}`,
        providerId: activeProviderId,
        modelId: activeModel,
        label: `${active ? getConnectionDisplayName(active) : 'Current connection'} / ${activeModel}`,
      })
    }
    return choices
  }, [activeModel, activeProviderId, savedProviders])

  const activeModelChoice = modelChoices.find((choice) => (
    choice.providerId === activeProviderId && choice.modelId === activeModel
  ))?.value || ''

  const reasoningProvider = savedProviders.find(provider => provider.id === activeProviderId)
  const reasoningCapability = reasoningProvider ? reasoningCapabilityForModel(reasoningProvider.type, activeModel, reasoningProvider.models) : undefined
  const reasoningSelection = reasoningProvider ? selectedReasoning(reasoningProvider.type, activeModel, reasoningProvider.models) || 'default' : 'default'
  const thinkingCopy = reasoningCopy[language]
  const reasoningOptions = (['default', ...(reasoningCapability?.canDisable ? ['none'] : []), ...(reasoningCapability?.efforts || [])] as ReasoningSelection[])
    .map(value => ({ value, label: thinkingCopy[value] }))

  const modelChoiceOptions = modelChoices.length > 0
    ? modelChoices.map(({ value, label }) => ({ value, label }))
    : [{ value: '', label: 'No model connections', disabled: true }]

  useEffect(() => {
    let cancelled = false
    void window.eva.provider.list()
      .then((providers) => { if (!cancelled) setSavedProviders(providers) })
      .catch((error) => console.error('Failed to load saved provider profiles:', error))
    return () => { cancelled = true }
  }, [activeProviderId, activeModel, settingsOpen])

  const handleSend = useCallback(async () => {
    if ((!inputText.trim() && referenceImages.length === 0 && documentAttachments.length === 0) || delivery.submitting || isStreaming || isTaskRunning || isSymposiumRunning || isRequirementSubmitting) return
    if (parseDeliveryCommand(inputText)) { await delivery.send(inputText); return }
    if (currentConversation?.symposium) {
      if (referenceImages.length > 0) {
        setError('Reference images are not supported inside Agent Symposium yet.')
        return
      }
      if (documentAttachments.length > 0) {
        setError('文件附件暂不支持在 Agent Symposium 中发送，请切换到普通对话。')
        return
      }
      try {
        await window.eva.symposium.continue({ conversationId: currentConversation.id, content: inputText.trim() })
        useChatStore.getState().updateDraft(currentConversation.id, draft => draft.inputText === inputText
          ? { inputText: '', quotedMessage: null, attachedSkill: null } : {})
      } catch (error) {
        setError(error instanceof Error ? error.message : 'Could not continue the Symposium.')
      }
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
      return
    }
    const codingMatch = inputText.trim().match(/^\/coding(?:\s+([a-z][a-z0-9-]*))?$/i)
    const hostMatch = inputText.trim().match(/^\/verify-host(?:\s+(.+))?$/i)
    const hostAction = hostMatch?.[1]?.toLowerCase() ?? 'preview'
    if (hostMatch && hostAction !== 'preflight' && hostAction !== 'run' && hostAction !== 'preview') {
      setError('宿主验收命令支持 /verify-host、/verify-host preflight 和 /verify-host run。')
      return
    }
    if (codingMatch || hostMatch) {
      if (referenceImages.length > 0 || documentAttachments.length > 0) {
        setError(hostMatch ? '宿主验收使用当前需求运行的配置，请先移除附件或图片。' : 'Code generation uses the persisted DSL. Remove current attachments or images first.')
        return
      }
      let requirementConversationId: string | null = null
      try {
        const conversation = currentConversation || await createConversation()
        if (useChatStore.getState().currentConversationId !== conversation.id) return
        requirementConversationId = conversation.id
        addMessage({ id: crypto.randomUUID(), conversationId: conversation.id, role: 'user', content: inputText.trim(), timestamp: Date.now() })
        setInputText('')
        setQuotedMessage(null)
        setAttachedSkill(null)
        if (textareaRef.current) textareaRef.current.style.height = 'auto'
        if (hostMatch) {
          startRequirementProgress(conversation.id, '正在准备隔离宿主验收')
          await window.eva.requirements.verifyHost({ conversationId: conversation.id, action: hostAction === 'preflight' || hostAction === 'run' ? hostAction : 'preview' })
        } else {
          startRequirementProgress(conversation.id, 'Preparing deterministic code generation from the persisted DSL')
          await window.eva.requirements.coding({ conversationId: conversation.id, generator: codingMatch?.[1]?.toLowerCase() })
        }
        await useChatStore.getState().refreshConversation(conversation.id)
      } catch (error) {
        setError(error instanceof Error ? error.message : hostMatch ? '宿主验证失败。' : 'Deterministic code generation failed.')
      } finally {
        if (requirementConversationId) finishRequirementProgress(requirementConversationId)
      }
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
      return
    }
    const dslMatch = inputText.trim().match(/^\/dsl(?:\s+([a-z][a-z0-9-]*))?$/i)
    if (dslMatch) {
      if (referenceImages.length > 0 || documentAttachments.length > 0) {
        setError('DSL generation uses the completed specification. Remove current attachments or images first.')
        return
      }
      let requirementConversationId: string | null = null
      try {
        const conversation = currentConversation || await createConversation()
        if (useChatStore.getState().currentConversationId !== conversation.id) return
        requirementConversationId = conversation.id
        const generator = dslMatch[1]?.toLowerCase()
        addMessage({ id: crypto.randomUUID(), conversationId: conversation.id, role: 'user', content: generator ? `/dsl ${generator}` : '/dsl', timestamp: Date.now() })
        setInputText('')
        setQuotedMessage(null)
        setAttachedSkill(null)
        if (textareaRef.current) textareaRef.current.style.height = 'auto'
        startRequirementProgress(conversation.id, '正在读取已完成的最终实施规格')
        await window.eva.requirements.dsl({ conversationId: conversation.id, generator })
        await useChatStore.getState().refreshConversation(conversation.id)
      } catch (error) {
        setError(error instanceof Error ? error.message : 'DSL generation failed.')
      } finally {
        if (requirementConversationId) finishRequirementProgress(requirementConversationId)
      }
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
      return
    }
    const specificationMatch = inputText.trim().match(/^\/spec$/i)
    if (specificationMatch) {
      if (referenceImages.length > 0 || documentAttachments.length > 0) {
        setError('规格构建使用已完成的需求建模和代码证据，请先移除当前附件或图片。')
        return
      }
      let requirementConversationId: string | null = null
      try {
        const conversation = currentConversation || await createConversation()
        if (useChatStore.getState().currentConversationId !== conversation.id) return
        requirementConversationId = conversation.id
        addMessage({ id: crypto.randomUUID(), conversationId: conversation.id, role: 'user', content: '/spec', timestamp: Date.now() })
        setInputText('')
        setQuotedMessage(null)
        setAttachedSkill(null)
        if (textareaRef.current) textareaRef.current.style.height = 'auto'
        startRequirementProgress(conversation.id, '正在读取需求建模成果并核对代码证据')
        await window.eva.requirements.spec({ conversationId: conversation.id })
        await useChatStore.getState().refreshConversation(conversation.id)
      } catch (error) {
        setError(error instanceof Error ? error.message : '规格构建执行失败。')
      } finally {
        if (requirementConversationId) finishRequirementProgress(requirementConversationId)
      }
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
      return
    }
    const requirementModelingMatch = inputText.trim().match(/^\/requirement-modeling$/i)
    if (requirementModelingMatch) {
      if (referenceImages.length > 0 || documentAttachments.length > 0) {
        setError('需求建模直接使用已确认的最终需求，请先移除当前附件或图片。')
        return
      }
      let requirementConversationId: string | null = null
      try {
        const conversation = currentConversation || await createConversation()
        if (useChatStore.getState().currentConversationId !== conversation.id) return
        requirementConversationId = conversation.id
        addMessage({
          id: crypto.randomUUID(),
          conversationId: conversation.id,
          role: 'user',
          content: '/requirement-modeling',
          timestamp: Date.now(),
        })
        setInputText('')
        setQuotedMessage(null)
        setAttachedSkill(null)
        if (textareaRef.current) textareaRef.current.style.height = 'auto'
        startRequirementProgress(conversation.id, '正在读取已确认需求并选择建模标准')
        await window.eva.requirements.model({ conversationId: conversation.id })
        await useChatStore.getState().refreshConversation(conversation.id)
      } catch (error) {
        setError(error instanceof Error ? error.message : '需求建模执行失败。')
      } finally {
        if (requirementConversationId) finishRequirementProgress(requirementConversationId)
      }
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
      return
    }
    let simulationRun: import('../../../shared/types/requirement-engineering').RequirementRun | undefined
    if (currentConversation && !documentAttachments.length && !referenceImages.length && isMaterialSimulationRequest(inputText)) {
      try {
        simulationRun = (await window.eva.requirements.listRuns(currentConversation.id))
          .find(run => (run.interactionConversationId ?? run.conversationId) === currentConversation.id && run.status === 'awaiting-materials' && Boolean(run.pendingMaterials?.length))
      } catch (error) { setError(error instanceof Error ? error.message : '读取需求运行失败。'); return }
    }
    if (useChatStore.getState().currentConversationId !== currentConversationId) return
    const requirementMatch = inputText.trim().match(/^\/requirement(?:\s+([\s\S]*))?$/i) || (simulationRun ? ['', ''] : null)
    if (requirementMatch) {
      if (referenceImages.length > 0) {
        setError('需求工程暂不直接接收图片，请先用普通对话描述图片内容或附加需求文档。')
        return
      }
      let requirementConversationId: string | null = null
      try {
        const conversation = currentConversation || await createConversation()
        if (useChatStore.getState().currentConversationId !== conversation.id) return
        requirementConversationId = conversation.id
        addMessage({
          id: crypto.randomUUID(),
          conversationId: conversation.id,
          role: 'user',
          content: inputText.trim(),
          attachments: documentAttachments,
          timestamp: Date.now(),
        })
        setInputText('')
        setQuotedMessage(null)
        setAttachedSkill(null)
        setDocumentAttachments([])
        if (textareaRef.current) textareaRef.current.style.height = 'auto'
        startRequirementProgress(conversation.id, '正在读取需求输入和附件')
        await window.eva.requirements.submit({
          conversationId: conversation.id,
          ...(simulationRun ? { action: 'simulate-materials' as const, runId: simulationRun.id } : {}),
          content: requirementMatch[1]?.trim(),
          attachments: documentAttachments,
        })
        await useChatStore.getState().refreshConversation(conversation.id)
      } catch (error) {
        setError(error instanceof Error ? error.message : '需求工程执行失败。')
      } finally {
        if (requirementConversationId) finishRequirementProgress(requirementConversationId)
      }
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
      return
    }
    const useTeam = workMode === 'expert' && shouldUseExpertTeam(inputText)
    if (useTeam) {
      const goal = inputText.trim()
      if (!goal) return
      const conversation = currentConversation || await createConversation(undefined, 'expert')
      if (useChatStore.getState().currentConversationId !== conversation.id) return
      addMessage({
        id: crypto.randomUUID(),
        conversationId: conversation.id,
        role: 'user',
        content: goal,
        timestamp: Date.now(),
      })
      setInputText('')
      setQuotedMessage(null)
      setReferenceImages([])
      setAttachedSkill(null)
      await startExpertTask(goal, conversation.id)
    } else {
      await sendMessage()
    }
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
    }
  }, [delivery.send, delivery.submitting, addMessage, createConversation, currentConversation, currentConversationId, documentAttachments, finishRequirementProgress, inputText, isRequirementSubmitting, isStreaming, isSymposiumRunning, isTaskRunning, referenceImages.length, sendMessage, setAttachedSkill, setDocumentAttachments, setError, setInputText, setQuotedMessage, setReferenceImages, startExpertTask, startRequirementProgress, workMode])

  const insertSymposiumMention = useCallback((participant: typeof symposiumMentionOptions[number]) => {
    if (!symposiumMention) return
    const handle = participant.handle || participant.modelName || participant.model || participant.providerName || participant.id
    const nextInput = `${inputText.slice(0, symposiumMention.start)}@${handle} ${inputText.slice(symposiumMention.cursor)}`
    const nextCaretPosition = symposiumMention.start + handle.length + 2
    setInputText(nextInput)
    setCaretPosition(nextCaretPosition)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(nextCaretPosition, nextCaretPosition)
    })
  }, [inputText, setInputText, symposiumMention, symposiumMentionOptions])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (popoverItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveCommandIndex((index) => (index + 1) % popoverItems.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveCommandIndex((index) => (index - 1 + popoverItems.length) % popoverItems.length)
        return
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault()
        const item = popoverItems[activeCommandIndex] || popoverItems[0]
        if (item.kind === 'skill') attachSkill(item.name, item.description)
        else insertSlashCommand(item.name as ChatSlashCommand)
        return
      }
    }
    if (filteredSymposiumMentionOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveMentionIndex((index) => (index + 1) % filteredSymposiumMentionOptions.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveMentionIndex((index) => (index - 1 + filteredSymposiumMentionOptions.length) % filteredSymposiumMentionOptions.length)
        return
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault()
        insertSymposiumMention(filteredSymposiumMentionOptions[activeMentionIndex] || filteredSymposiumMentionOptions[0])
        return
      }
    }
    if (e.key === 'Backspace' && inputText === '' && attachedSkill) {
      e.preventDefault()
      setAttachedSkill(null)
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInputText(e.target.value)
    setCaretPosition(e.target.selectionStart ?? e.target.value.length)
    // Auto-resize
    const el = e.target
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 200) + 'px'
  }

  const handleStop = () => {
    if (isRequirementSubmitting && currentConversationId) {
      void window.eva.requirements.abort(currentConversationId)
      return
    }
    if (workMode === 'expert' && isTaskRunning) {
      void abortExpertTask(currentConversationId || undefined)
      return
    }
    abortStream()
  }

  const insertSlashCommand = useCallback((command: ChatSlashCommand) => {
    if (command === 'file' || command === 'folder') {
      setInputText('')
      setCaretPosition(0)
      requestAnimationFrame(() => textareaRef.current?.focus())
      const selection = command === 'file'
        ? window.eva.file.selectFiles()
        : window.eva.file.selectFolder().then((path) => path ? [path] : [])
      void selection.then((paths) => addDocumentPaths(paths, command === 'folder' ? 'folder' : 'file')).catch(() => setAttachmentError('Could not select attachments.'))
      return
    }
    // Requirement commands never build a chat turn, so a picked skill would be silently
    // ignored. Dropping it here keeps the chip honest about what the next send carries.
    setAttachedSkill(null)
    const nextInput = `/${command}${COMMAND_INPUT_SEPARATOR}`
    setInputText(nextInput)
    setCaretPosition(nextInput.length)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(nextInput.length, nextInput.length)
    })
  }, [addDocumentPaths, setAttachedSkill, setInputText])

  const attachSkill = useCallback((name: string, description: string) => {
    setAttachedSkill({ name, description })
    // The token never reaches inputText: the highlight overlay renders from it, and anything
    // left there would travel into the message body.
    setInputText('')
    setCaretPosition(0)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [setAttachedSkill, setInputText])

  const saveModelSelection = async (providerId: string, model: string, selection?: ReasoningSelection) => {
    if (providerId === activeProviderId && model === activeModel && (selection === undefined || selection === reasoningSelection)) return
    if (modelSavingRef.current) return
    modelSavingRef.current = true
    setModelSaving(true)
    try {
      await window.eva.config.selectModel(providerId, model, selection)
      if (selection !== undefined) setSavedProviders(providers => providers.map(provider => provider.id === providerId ? { ...provider, models: provider.models?.some(item => item.id === model)
        ? provider.models.map(item => item.id === model ? { ...item, reasoningSelection: selection } : item)
        : [...(provider.models || []), { id: model, name: model, reasoningSelection: selection }] } : provider))
      setActiveProvider(providerId)
      setActiveModel(model)
    } catch (error) {
      console.error('Failed to save active model:', error)
      const copy = shellCopy[language]
      pushToast({ kind: 'error', title: copy.saveFailed, description: copy.saveHint, durationMs: 0,
        actions: [{ label: copy.retry, onClick: () => { void saveModelSelection(providerId, model, selection) } }] })
    } finally {
      modelSavingRef.current = false
      setModelSaving(false)
    }
  }

  const handleModelChoiceChange = async (choiceValue: string) => {
    const choice = modelChoices.find((item) => item.value === choiceValue)
    if (!choice) return
    await saveModelSelection(choice.providerId, choice.modelId)
  }

  const handlePermissionChange = async (permission: ConversationPermissionLevel) => {
    const conversation = currentConversation || await createConversation()
    await setConversationPermissions(conversation.id, permission, conversation.fileAccessGrants || [])
  }

  return (
    <div
      className={cn(
        'relative z-20 shrink-0 overflow-visible bg-transparent px-8 py-5',
        className,
      )}
    >
      <div className="w-full">
        {toolApproval && currentConversationId && (
          <ToolApprovalCard key={toolApproval.id} request={toolApproval}
            onDecide={(approved, scope) => { void decideToolApproval(currentConversationId, toolApproval.id, approved, scope)
              .catch((error: unknown) => setError(error instanceof Error ? error.message : String(error))) }} />
        )}
        {askUser && currentConversationId && (
          <AskUserCard
            request={askUser}
            onDecide={(optionId) => {
              void decideAskUser(currentConversationId, askUser.id, optionId)
                .catch((error: unknown) => setError(error instanceof Error ? error.message : String(error)))
            }}
          />
        )}
        <div
          className={cn(
            'chat-composer relative box-border min-w-0 overflow-visible rounded-lg border border-transparent bg-white shadow-[0_0_30px_-10px_rgba(53,62,104,0.22),0_0_12px_-4px_rgba(53,62,104,0.12),inset_0_1px_0_rgba(255,255,255,0.96)] transition-[border-color,box-shadow,background-color] duration-200 focus-within:border-violet-100 focus-within:shadow-[0_0_34px_-9px_rgba(109,83,190,0.28),0_0_14px_-4px_rgba(53,62,104,0.14),inset_0_1px_0_rgba(255,255,255,0.98)]',
            isDraggingAttachments && 'border-violet-200 bg-violet-50/40 shadow-[0_0_34px_-9px_rgba(109,83,190,0.28),0_0_14px_-4px_rgba(53,62,104,0.14),inset_0_1px_0_rgba(255,255,255,0.98)]',
          )}
          onDragOver={(event) => { event.preventDefault(); setIsDraggingAttachments(true) }}
          onDragLeave={() => setIsDraggingAttachments(false)}
          onDrop={(event) => {
            setIsDraggingAttachments(false)
            handleAttachmentDrop(event)
          }}
        >
          {quotedMessage && (
            <div className="flex min-w-0 items-start gap-2.5 rounded-t-[7px] border-b border-violet-100 bg-violet-50/55 px-4 py-2.5">
              <Quote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-500" />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-violet-600">
                  {quotedMessage.role === 'user' ? '引用用户消息' : '引用助手消息'}
                  {quotedMessage.authorName ? ` · ${quotedMessage.authorName}` : ''}
                </div>
                <div className="mt-0.5 truncate text-xs text-zinc-600">
                  {quotedMessage.content.replace(/\s+/g, ' ').trim() || '(空消息)'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQuotedMessage(null)}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-white/80 hover:text-zinc-700"
                title="取消引用"
                aria-label="取消引用"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {referenceImages.length > 0 && (
            <div className="flex flex-wrap gap-2 rounded-t-[7px] border-b border-zinc-100 bg-white px-4 py-3">
              {referenceImages.map((image) => (
                <div key={image.path} className="group relative h-16 w-16 overflow-hidden rounded-md border border-zinc-200 bg-zinc-100">
                  <ReferenceImagePreview image={image} className="h-full w-full" />
                  <button type="button" onClick={() => removeReferenceImage(image.path)} className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded bg-zinc-950/75 text-white opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100" title={`Remove ${image.name}`} aria-label={`Remove ${image.name}`}>
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              <div className="flex min-w-0 flex-col justify-center text-xs leading-5 text-zinc-500">
                <span className="font-medium text-zinc-700">{shellCopy[language].images}</span>
                <span>{shellCopy[language].imageHint}</span>
              </div>
            </div>
          )}
          {documentAttachments.length > 0 && (
            <div className="flex flex-wrap gap-2 rounded-t-[7px] border-b border-zinc-100 bg-white px-4 py-3">
              {documentAttachments.map((attachment) => (
                <span key={attachment.path} className="inline-flex max-w-full items-center gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-700">
                  {attachment.kind === 'folder' ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-600" /> : <FileText className="h-3.5 w-3.5 shrink-0 text-violet-600" />}
                  <span className="truncate">{attachment.name}</span>
                  <button type="button" onClick={() => removeDocumentAttachment(attachment.path)} className="-mr-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700" title={`Remove ${attachment.name}`} aria-label={`Remove ${attachment.name}`}><X className="h-3 w-3" /></button>
                </span>
              ))}
            </div>
          )}
          {attachedSkill && (
            <div className="flex flex-wrap gap-2 rounded-t-[7px] border-b border-zinc-100 bg-white px-4 py-3">
              <span className="inline-flex max-w-full items-center gap-2 rounded-md border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-xs text-zinc-700" title={attachedSkill.description}>
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-violet-600" />
                <span className="truncate">{composerCopy.skillChip.replace('{name}', attachedSkill.name)}</span>
                <span className="shrink-0 text-zinc-400">{composerCopy.skillChipHint}</span>
                <button type="button" onClick={() => setAttachedSkill(null)} className="-mr-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700" title={`Remove ${attachedSkill.name}`} aria-label={`Remove ${attachedSkill.name}`}><X className="h-3 w-3" /></button>
              </span>
            </div>
          )}
          {selectedSlashCommand?.toLowerCase() === '/delivery' && <div className="flex items-center gap-2 border-b border-[var(--ui-border-strong)] px-4 py-2 text-xs text-[var(--text-secondary)]" data-delivery-command>
            <ClipboardList className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span className="min-w-0 flex-1"><strong className="font-medium text-[var(--accent)]">{deliveryLabels.title}</strong> · {delivery.submitting ? deliveryLabels.busy : deliveryLabels.hint}</span>
            <button type="button" aria-label={deliveryLabels.cancel} title={deliveryLabels.cancel} disabled={delivery.submitting}
              onClick={() => { setInputText(inputText.slice(selectedSlashCommand.length).replace(/^\s/, '')); textareaRef.current?.focus() }}><X className="h-3.5 w-3.5" /></button>
          </div>}
            <div className="flex min-h-16 items-end gap-3 rounded-t-[7px] bg-white px-4 py-3">
            <div className="relative min-h-[32px] flex-1">
              {selectedSlashCommand && (
                <div ref={highlightRef} aria-hidden="true" className="chat-composer__highlight pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words py-1.5 text-base leading-5 text-zinc-900">
                  <span className="text-violet-600">{selectedSlashCommand}</span>
                  {inputText.slice(selectedSlashCommand.length)}
                </div>
              )}
              <textarea
                ref={textareaRef}
                value={inputText}
                onChange={handleInput}
                onScroll={(event) => {
                  if (highlightRef.current) {
                    highlightRef.current.scrollTop = event.currentTarget.scrollTop
                    highlightRef.current.scrollLeft = event.currentTarget.scrollLeft
                  }
                }}
                onKeyDown={handleKeyDown}
                onClick={(event) => setCaretPosition(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
                onKeyUp={(event) => setCaretPosition(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
                onPaste={handlePaste}
                placeholder={isSymposiumRunning ? 'Participants are responding to the shared discussion...' : currentConversation?.symposium ? 'Add your perspective to the shared discussion' : shellCopy[language].prompt}
                rows={1}
                disabled={isSymposiumRunning || isRequirementSubmitting}
                className={cn(
                  'chat-composer__textarea relative z-10 max-h-[200px] min-h-[32px] w-full resize-none bg-transparent py-1.5 text-base leading-5 placeholder:text-zinc-400 focus:outline-none',
                  selectedSlashCommand ? 'text-transparent caret-zinc-900 selection:bg-violet-200 selection:text-transparent' : 'text-zinc-900',
                )}
              />
            </div>

            {isStreaming || isTaskRunning || isRequirementSubmitting ? (
              <button
                className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-red-500 text-white transition-colors hover:bg-red-600"
                onClick={handleStop}
                title={isRequirementSubmitting ? '停止需求工程' : isTaskRunning ? 'Stop team' : 'Stop'}
                aria-label={isRequirementSubmitting ? '停止需求工程' : isTaskRunning ? 'Stop team' : 'Stop generating'}
              >
                <Square className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                className={cn(
                  'mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors',
                   !isRequirementSubmitting && (inputText.trim() || referenceImages.length > 0 || documentAttachments.length > 0)
                    ? 'bg-violet-600 text-white hover:bg-violet-700'
                    : 'bg-zinc-100 text-zinc-400'
                )}
                onClick={handleSend}
                 disabled={delivery.submitting || isSymposiumRunning || isRequirementSubmitting || (!inputText.trim() && referenceImages.length === 0 && documentAttachments.length === 0)}
                title={delivery.submitting ? deliveryLabels.busy : isRequirementSubmitting ? '需求工程正在执行' : currentConversation?.symposium ? 'Send to all discussion participants' : 'Send'}
                aria-label={isRequirementSubmitting ? '需求工程正在执行' : currentConversation?.symposium ? 'Send to all discussion participants' : 'Send message'}
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>

          {popoverItems.length > 0 && !isSymposiumRunning && (
            <div ref={slashPopoverRef} className="absolute bottom-[calc(100%+8px)] left-12 z-30 max-h-[min(60vh,520px)] w-[min(440px,calc(100%-3rem))] overflow-y-auto rounded-lg border border-zinc-200 bg-white py-1 shadow-lg shadow-zinc-900/10">
              {popoverItems.some((item) => item.kind === 'command') && (
                <div className="flex items-center gap-2 px-3 py-2 text-xs font-medium text-zinc-500">
                  <ClipboardList className="h-3.5 w-3.5 text-violet-500" />
                  {composerCopy.slashCommandGroup}
                </div>
              )}
              {popoverItems.map((item, index) => (
                <React.Fragment key={`${item.kind}:${item.name}`}>
                  {index === firstSkillPopoverIndex && (
                    <div className="mt-1 flex items-center gap-2 border-t border-zinc-100 px-3 py-2 text-xs font-medium text-zinc-500">
                      <Sparkles className="h-3.5 w-3.5 text-violet-500" />
                      {composerCopy.slashSkillGroup}
                    </div>
                  )}
                  <button
                    type="button"
                    data-slash-command={item.kind === 'command' ? item.name : undefined}
                    data-active={index === activeCommandIndex ? 'true' : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => (item.kind === 'skill' ? attachSkill(item.name, item.description) : insertSlashCommand(item.name as ChatSlashCommand))}
                    className={cn(
                      'flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors',
                      index === activeCommandIndex ? 'bg-violet-50 text-zinc-900' : 'text-zinc-700 hover:bg-zinc-50',
                    )}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-violet-100 text-violet-700">
                      {item.kind === 'skill' ? <Sparkles className="h-3.5 w-3.5" /> : <ClipboardList className="h-3.5 w-3.5" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium"><span data-command-token className="font-mono">/{item.name}</span><span data-command-caption>{item.label.slice(item.name.length + 1)}</span></span>
                      <span data-command-description className="block truncate text-xs text-zinc-500">{item.description}</span>
                    </span>
                    <span className="shrink-0 text-xs text-zinc-400">Enter</span>
                  </button>
                </React.Fragment>
              ))}
              <div className="border-t border-zinc-100 px-3 py-1.5 text-xs text-zinc-400">{composerCopy.slashFooter}</div>
            </div>
          )}

          {symposiumMention && !isSymposiumRunning && filteredSymposiumMentionOptions.length > 0 && (
            <div className="absolute bottom-[calc(100%+8px)] left-12 z-30 w-[min(360px,calc(100%-3rem))] overflow-hidden rounded-lg border border-zinc-200 bg-white py-1 shadow-lg shadow-zinc-900/10">
              <div className="px-3 py-2 text-xs font-medium uppercase tracking-wide text-zinc-400">Mention a discussion member</div>
              {filteredSymposiumMentionOptions.map((participant, index) => {
                const handle = participant.handle || participant.modelName || participant.model || participant.providerName || participant.id
                return (
                  <button
                    key={participant.id}
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insertSymposiumMention(participant)}
                    className={cn(
                      'flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors',
                      index === activeMentionIndex ? 'bg-violet-50 text-zinc-900' : 'text-zinc-700 hover:bg-zinc-50'
                    )}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-100 font-medium text-violet-700">@</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{handle}</span>
                      <span className="block truncate text-xs text-zinc-500">{participant.providerName} / {participant.modelName || participant.model}</span>
                    </span>
                  </button>
                )
              })}
              <div className="border-t border-zinc-100 px-3 py-1.5 text-xs text-zinc-400">Arrow keys to navigate. Enter or Tab to mention.</div>
            </div>
          )}

          {/* Per-conversation agent switching is intentionally hidden for now.
            <div className="absolute bottom-[calc(100%+8px)] left-12 z-30 w-[min(380px,calc(100%-3rem))] overflow-hidden rounded-lg border border-zinc-200 bg-white py-1 shadow-lg shadow-zinc-900/10">
              <div className="px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Set the agent for this conversation</div>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={setAutoRouting}
                className={cn(
                  'flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors',
                  activeMentionIndex === 0 ? 'bg-violet-50 text-zinc-900' : 'text-zinc-700 hover:bg-zinc-50'
                )}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-zinc-600"><Bot className="h-3.5 w-3.5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">Auto routing</span>
                  <span className="block truncate text-xs text-zinc-500">Let Eva choose the appropriate agent for each request.</span>
                </span>
              </button>
              {filteredAgentMentionOptions.map((agent, index) => (
                <button
                  key={agent.id}
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => insertAgentMention(agent)}
                  className={cn(
                    'flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors',
                    index + 1 === activeMentionIndex ? 'bg-violet-50 text-zinc-900' : 'text-zinc-700 hover:bg-zinc-50'
                  )}
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-100 text-violet-700"><Bot className="h-3.5 w-3.5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{agent.name}</span>
                    <span className="block truncate text-xs text-zinc-500">{agent.role} · {agent.description}</span>
                  </span>
                </button>
              ))}
              <div className="border-t border-zinc-100 px-3 py-1.5 text-[11px] text-zinc-400">Your selection is kept for this conversation.</div>
            </div>
          )}
          */}

          {attachmentError && <div className="border-t border-red-100 bg-red-50 px-4 py-2 text-xs text-red-700">{attachmentError}</div>}

          <div className="flex min-h-10 flex-wrap items-center justify-between gap-3 rounded-b-[7px] border-t border-zinc-100 bg-zinc-50/70 px-4 py-1.5 text-xs text-zinc-500">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {isSymposiumConversation ? (
                <span className="inline-flex items-center gap-2 text-xs font-medium text-violet-600"><Bot className="h-3.5 w-3.5 text-violet-500" />Discussion models are fixed for this Symposium</span>
              ) : (
                <div className="w-[min(290px,34vw)] min-w-[190px]">
                    <Select
                      value={activeModelChoice}
                      onChange={(event) => void handleModelChoiceChange(event.target.value)}
                      options={modelChoiceOptions}
                      disabled={modelSaving || isSymposiumRunning || modelChoices.length === 0}
                      className="h-7 rounded-md border border-transparent bg-transparent px-2.5 text-xs font-medium text-zinc-600 shadow-none hover:bg-white/75 hover:text-zinc-800 focus:border-[rgba(99,102,115,0.16)] focus:bg-white/80 focus:shadow-[0_5px_14px_-12px_rgba(39,42,58,0.35)] focus:ring-0 focus-visible:border-[rgba(99,102,115,0.16)] focus-visible:ring-0"
                      menuClassName="border-[rgba(99,102,115,0.13)] bg-[#fcfcfe]/95 shadow-[0_16px_36px_-26px_rgba(39,42,58,0.38),0_5px_12px_-10px_rgba(39,42,58,0.1)]"
                      optionClassName="text-xs font-medium text-zinc-600 hover:bg-violet-50/55 hover:text-zinc-800"
                      selectedOptionClassName="bg-violet-50/75 text-xs font-medium text-zinc-800"
                      aria-label="Select model connection and model"
                      title="Select a saved connection and model"
                    />
                </div>
              )}
              {!isSymposiumConversation && reasoningCapability && <Select
                value={reasoningSelection}
                options={reasoningOptions}
                onChange={event => void saveModelSelection(activeProviderId, activeModel, event.target.value as ReasoningSelection)}
                disabled={modelSaving || isSymposiumRunning}
                triggerIcon={<span className="inline-flex items-center gap-1.5"><Brain className="h-3.5 w-3.5" /><span>{thinkingCopy[reasoningSelection]}</span></span>}
                aria-label="Select model reasoning level"
                title={`${thinkingCopy.label} · ${thinkingCopy[reasoningSelection]}\n${reasoningCapability.mode === 'anthropic-budget' ? thinkingCopy.budget : thinkingCopy.hint}`}
                menuWidth={160}
                className="h-7 w-auto rounded-md border border-transparent bg-[var(--ui-surface)] px-2 text-xs font-medium text-[var(--text-secondary)] shadow-none hover:bg-[var(--bg-hover)] focus-visible:ring-0"
                menuClassName="border-[var(--ui-border)] bg-[var(--ui-surface)]"
                optionClassName="text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                selectedOptionClassName="bg-[var(--bg-hover)] text-[var(--text-primary)]"
              />}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {currentConversation && !isSymposiumConversation && <HarnessBrowserPermission
                key={currentConversation.id} conversationId={currentConversation.id} access={currentConversation.harnessBrowserAccess} />}
              {!isSymposiumConversation && (
                <Select
                  value={permissionLevel}
                  onChange={(event) => void handlePermissionChange(event.target.value as ConversationPermissionLevel)}
                  options={permissionOptions}
                  triggerIcon={<PermissionIcon className={cn('h-3.5 w-3.5', permissionLevel === 'full-access' ? 'text-amber-600' : 'text-zinc-500')} />}
                  menuWidth={176}
                  className="h-7 w-7 rounded-md border border-transparent bg-transparent text-zinc-500 shadow-none hover:bg-zinc-100 hover:text-zinc-800 focus-visible:ring-0"
                  menuClassName="border-[rgba(99,102,115,0.13)] bg-[#fcfcfe]/95 shadow-[0_16px_36px_-26px_rgba(39,42,58,0.38),0_5px_12px_-10px_rgba(39,42,58,0.1)]"
                  optionClassName="text-xs font-medium text-zinc-600 hover:bg-violet-50/55 hover:text-zinc-800"
                  selectedOptionClassName="bg-violet-50/75 text-xs font-medium text-zinc-800"
                  aria-label="Conversation permissions"
                  title={permissionTitle}
                />
              )}
              <span className="shrink-0 text-zinc-400">{composerCopy.shiftEnterHint}</span>
            </div>
          </div>

        </div>
      </div>
    </div>
  )
}
