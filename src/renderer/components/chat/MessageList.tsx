import React, { useRef, useEffect, useLayoutEffect, useState, useMemo, useCallback } from 'react'
import type { ChatMessage } from '../../../shared/types'
import { useChatStore } from '@/stores/use-chat-store'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { MarkdownMessageContent, MessageBubble } from './MessageBubble'
import { GoalConfirmationCard } from './GoalConfirmationCard'
import { RequirementClarificationCard } from './RequirementClarificationCard'
import { RequirementImplementationCard } from './RequirementImplementationCard'
import { requirementImplementationMode } from '../../../shared/requirement-implementation'
import { CheckCircle2, ChevronsDown, CircleAlert, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/stores/use-app-store'
import { useTaskStore } from '@/stores/use-task-store'
import type { RequirementClarificationAnswer, RequirementRun } from '../../../shared/types/requirement-engineering'
import { collapseToolHistoryMessages } from '@/lib/collapse-tool-history'
import type { UserScrollIntent } from '@/lib/scroll-follow'
import { useScrollRestoration } from '@/hooks/use-scroll-restoration'

const PAGE_SIZE = 100
const CONVERSATION_SCROLL_STORAGE_KEY = 'eva.conversation-scroll-positions.v2'
const SMOOTH_SPIN_CLASS = 'animate-spin'
const ESTIMATED_MESSAGE_HEIGHT = 180
const VIRTUAL_OVERSCAN = 900
const VIRTUAL_SCROLL_UPDATE_THRESHOLD = 80
const SCROLL_AFFORDANCE_UPDATE_INTERVAL = 80

type ScrollIndicator = { top: number; height: number }

type RenderItem = { id: string; kind: 'message'; message: ChatMessage }

function RequirementElapsedTime({ startedAt }: { startedAt: number }) {
  const getElapsedSeconds = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
  const [elapsed, setElapsed] = useState(getElapsedSeconds)

  useEffect(() => {
    const updateElapsed = () => setElapsed(getElapsedSeconds())
    updateElapsed()
    const timer = window.setInterval(updateElapsed, 1000)
    return () => window.clearInterval(timer)
  }, [startedAt])

  return <span className="ml-auto text-xs font-normal tabular-nums text-zinc-500">已运行 {elapsed}s</span>
}

export interface MessageListProps {
  className?: string
}

export function MessageList({ className }: MessageListProps) {
  // Atomic selectors (A1) keep the transcript from re-rendering when an
  // unrelated store field (e.g. `inputText`, `quotedMessage`) changes.
  const messages = useChatStore((s) => s.messages)
  const currentConversationId = useChatStore((s) => s.currentConversationId)
  const conversations = useChatStore((s) => s.conversations)
  const currentConversation = conversations.find(conversation => conversation.id === currentConversationId)
  const isConversationLoading = useChatStore((s) => s.isConversationLoading)
  const streamingByConversation = useChatStore((s) => s.streamingByConversation)
  const requirementProgressByConversation = useChatStore((s) => s.requirementProgressByConversation)
  const decideGoalConfirmation = useChatStore((s) => s.decideGoalConfirmation)
  const refreshConversation = useChatStore((s) => s.refreshConversation)
  const startRequirementProgress = useChatStore((s) => s.startRequirementProgress)
  const finishRequirementProgress = useChatStore((s) => s.finishRequirementProgress)

  const stream = currentConversationId ? streamingByConversation[currentConversationId] : undefined
  const isStreaming = Boolean(stream?.isStreaming)
  const streamingContent = stream?.content || ''
  const latestMessage = messages[messages.length - 1]
  // A round the user stopped keeps its revealed text until the cancelled row is
  // persisted, so both the live and the stopped copy must yield to the
  // transcript as soon as it shows the same text.
  const isDuplicateStreamingReply = Boolean(
    streamingContent &&
    latestMessage?.role === 'assistant' &&
    latestMessage.content === streamingContent
  )
  const streamingNativeEventCount = stream?.nativeAgent?.events.length || 0
  const streamingReasoningContent = stream?.reasoningContent || ''
  const streamingAgentId = stream?.agentId
  const streamingAgentName = stream?.agentName
  const streamingToolCalls = stream?.toolCalls || []
  const streamingExecutionTimeline = stream?.executionTimeline || []
  const streamingProgressUpdates = stream?.progressUpdates || []
  // Every terminal path resets the stream, so a settled stream that still holds
  // answer text is one the user stopped: keep it on screen until the cancelled
  // reply row arrives. A stop during a tool cycle persists no reply to retire.
  const holdsStoppedStreamCopy = !isStreaming && Boolean(streamingContent || stream?.nativeAgent?.events.length)
  const goalConfirmation = stream?.goalConfirmation
  const requirementProgress = currentConversationId ? requirementProgressByConversation[currentConversationId] : undefined
  const isRequirementRunning = Boolean(requirementProgress)
  const rightPanelVisible = useAppStore((s) => s.rightPanelVisible)
  const language = useAppStore((s) => s.language)
  const isTeamRunning = useTaskStore((state) => Boolean(currentConversationId && state.expertTasks[currentConversationId]?.isRunning))
  const scrollAreaRef = useRef<HTMLDivElement | null>(null)
  const previousMessageCountRef = useRef(messages.length)
  const lastScrollAffordanceUpdateAtRef = useRef(0)
  const scrollFrameRef = useRef<number | null>(null)
  const forcedScrollFrameRef = useRef<number | null>(null)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const historyOffset = useChatStore(s => s.historyOffset) ?? 0
  const loadingEarlier = useChatStore(s => s.loadingEarlier)
  const loadEarlier = useChatStore(s => s.loadEarlier)
  const loadingPreviousPage = useRef(false)
  const historyGesture = useRef(false)
  const anchor = useRef<{ conversation: string | null; first: string } | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [measuredHeights, setMeasuredHeights] = useState<Record<string, number>>({})
  const itemElementsRef = useRef(new Map<string, HTMLDivElement>())
  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  const streamingElementRef = useRef<HTMLDivElement | null>(null)
  const scrollIndicatorTimerRef = useRef<number | null>(null)
  const [scrollIndicatorVisible, setScrollIndicatorVisible] = useState(false)
  const [scrollIndicator, setScrollIndicator] = useState<ScrollIndicator>({ top: 0, height: 100 })

  const requestOlder = useRef<() => void>(() => {})
  const onReaderGesture = useCallback((intent: UserScrollIntent) => {
    historyGesture.current = intent === 'up'
    if (historyGesture.current && scrollAreaRef.current && scrollAreaRef.current.scrollTop < 32) {
      historyGesture.current = false
      requestOlder.current()
    }
  }, [])
  const scrollController = useScrollRestoration({
    storageKey: CONVERSATION_SCROLL_STORAGE_KEY,
    onReaderGesture,
  })

  const [awaitingClarification, setAwaitingClarification] = useState<RequirementRun | null>(null)
  const [readyRequirement, setReadyRequirement] = useState<RequirementRun | null>(null)
  const [implementationRequirement, setImplementationRequirement] = useState<RequirementRun | null>(null)
  const [awaitingSpecResolution, setAwaitingSpecResolution] = useState<RequirementRun | null>(null)
  const pendingInteractionRequest = useRef(0)

  const loadAwaitingClarification = useCallback(async () => {
    if (useChatStore.getState().currentConversationId !== currentConversationId) return
    const request = ++pendingInteractionRequest.current
    if (!currentConversationId) {
      setAwaitingClarification(null)
      setReadyRequirement(null)
      setImplementationRequirement(null)
      setAwaitingSpecResolution(null)
      return
    }
    try {
      const runs = await window.eva.requirements.listRuns(currentConversationId)
      if (request !== pendingInteractionRequest.current || useChatStore.getState().currentConversationId !== currentConversationId) return
      const interactions = runs.filter((run) => (run.interactionConversationId ?? run.conversationId) === currentConversationId)
      setImplementationRequirement(interactions.find(run => requirementImplementationMode(run)) || null)
      setReadyRequirement(interactions.find(run => run.status === 'ready-for-specification' || (run.status === 'ready-for-implementation' && run.codingStatus !== 'ready')) || null)
      setAwaitingClarification(interactions.find((run) => run.status === 'awaiting-clarification' || run.status === 'awaiting-materials' || run.status === 'review-required') || null)
      setAwaitingSpecResolution(interactions.find((run) => run.status === 'awaiting-spec-resolution') || null)
    } catch {
      if (request !== pendingInteractionRequest.current || useChatStore.getState().currentConversationId !== currentConversationId) return
      setAwaitingClarification(null)
      setReadyRequirement(null)
      setImplementationRequirement(null)
      setAwaitingSpecResolution(null)
    }
  }, [currentConversationId])

  useEffect(() => {
    void loadAwaitingClarification()
  }, [loadAwaitingClarification, messages.length, requirementProgress])

  const submitClarificationAnswers = useCallback(async (answers: RequirementClarificationAnswer[]) => {
    if (awaitingClarification?.status !== 'awaiting-clarification' || !currentConversationId) return
    startRequirementProgress(currentConversationId, '正在读取你确认的澄清选项')
    try {
      await window.eva.requirements.answer({ conversationId: currentConversationId, runId: awaitingClarification.id, answers })
      await refreshConversation(currentConversationId)
      await loadAwaitingClarification()
    } finally {
      finishRequirementProgress(currentConversationId)
    }
  }, [awaitingClarification, currentConversationId, loadAwaitingClarification, refreshConversation, startRequirementProgress, finishRequirementProgress])

  const abortClarificationAnalysis = useCallback(async () => {
    if (!awaitingClarification || !currentConversationId) return
    await window.eva.requirements.abort(currentConversationId, awaitingClarification.id)
    await loadAwaitingClarification()
  }, [awaitingClarification, currentConversationId, loadAwaitingClarification])

  const submitSpecificationResolution = useCallback(async (answers: RequirementClarificationAnswer[]) => {
    if (!awaitingSpecResolution || !currentConversationId) return
    startRequirementProgress(currentConversationId, awaitingSpecResolution.specReview ? '正在保存关键规则确认' : '正在保存规格阻塞的处置选择')
    try {
      await window.eva.requirements.resolveSpec({ conversationId: currentConversationId, runId: awaitingSpecResolution.id, answers })
      await refreshConversation(currentConversationId)
      await loadAwaitingClarification()
    } finally {
      finishRequirementProgress(currentConversationId)
    }
  }, [awaitingSpecResolution, currentConversationId, loadAwaitingClarification, refreshConversation, startRequirementProgress, finishRequirementProgress])

  const abortSpecificationResolution = useCallback(async () => {
    if (!awaitingSpecResolution || !currentConversationId) return
    await window.eva.requirements.abort(currentConversationId, awaitingSpecResolution.id)
    await loadAwaitingClarification()
  }, [awaitingSpecResolution, currentConversationId, loadAwaitingClarification])

  const updateScrollAffordances = useCallback((scrollArea: HTMLDivElement, reveal = false) => {
    const overflow = Math.max(0, scrollArea.scrollHeight - scrollArea.clientHeight)
    const height = scrollArea.scrollHeight > 0
      ? Math.min(100, Math.max(9, (scrollArea.clientHeight / scrollArea.scrollHeight) * 100))
      : 100
    const top = overflow > 0 ? (scrollArea.scrollTop / overflow) * (100 - height) : 0
    setScrollIndicator((previous) => (
      Math.abs(previous.top - top) < 0.2 && Math.abs(previous.height - height) < 0.2
        ? previous
        : { top, height }
    ))
    scrollController.setCanJumpToBottom(overflow - scrollArea.scrollTop > 240)

    if (!reveal) return
    setScrollIndicatorVisible(true)
    if (scrollIndicatorTimerRef.current !== null) window.clearTimeout(scrollIndicatorTimerRef.current)
    scrollIndicatorTimerRef.current = window.setTimeout(() => {
      setScrollIndicatorVisible(false)
      scrollIndicatorTimerRef.current = null
    }, 900)
  }, [scrollController.setCanJumpToBottom])

  const scrollToBottom = useCallback((behavior: ScrollBehavior) => {
    const moved = scrollController.jumpToBottom(behavior)
    const scrollArea = scrollAreaRef.current
    if (scrollArea) {
      setScrollTop((previous) => previous === scrollArea.scrollTop ? previous : scrollArea.scrollTop)
      if (behavior !== 'auto') {
        requestAnimationFrame(() => {
          const current = scrollAreaRef.current
          if (current) setScrollTop((previous) => previous === current.scrollTop ? previous : current.scrollTop)
        })
      }
    }
    return moved
  }, [scrollController.jumpToBottom])

  // A pin scheduled during React's commit runs in a later frame, and the reader
  // can take over in between. Re-checking at execution time is what lets an
  // upward gesture win against the ~24 auto-scrolls a second that streamed text
  // otherwise triggers.
  const pinToBottom = useCallback(() => {
    if (!scrollController.isFollowing()) return
    scrollToBottom('auto')
  }, [scrollController.isFollowing, scrollToBottom])

  const resumeFollowingLatestMessage = useCallback(() => {
    scrollToBottom('auto')
    if (forcedScrollFrameRef.current !== null) cancelAnimationFrame(forcedScrollFrameRef.current)
    forcedScrollFrameRef.current = requestAnimationFrame(() => {
      scrollToBottom('auto')
      forcedScrollFrameRef.current = requestAnimationFrame(() => {
        scrollToBottom('auto')
        forcedScrollFrameRef.current = null
      })
    })
  }, [scrollToBottom])

  // Persist any pending offset on layout cleanup. Layout-effect cleanup
  // runs while the scroll container still exists; passive cleanup would run
  // after React has detached the DOM node and lost the real offset.
  useLayoutEffect(() => {
    return () => {
      const scrollArea = scrollAreaRef.current
      if (scrollArea) {
        scrollController.recordOffset(scrollArea.scrollTop)
        scrollController.flush()
      }
    }
  }, [scrollController.recordOffset, scrollController.flush])

  const processScroll = useCallback(() => {
    const scrollArea = scrollAreaRef.current
    if (!scrollArea) return

    scrollController.reportScrollPosition(
      scrollArea.scrollTop,
      scrollArea.scrollHeight,
      scrollArea.clientHeight,
    )
    setScrollTop((previous) => (
      Math.abs(previous - scrollArea.scrollTop) >= VIRTUAL_SCROLL_UPDATE_THRESHOLD
        ? scrollArea.scrollTop
        : previous
    ))
    scrollController.reportViewportHeight(scrollArea.clientHeight)
    const now = performance.now()
    if (now - lastScrollAffordanceUpdateAtRef.current >= SCROLL_AFFORDANCE_UPDATE_INTERVAL) {
      lastScrollAffordanceUpdateAtRef.current = now
      updateScrollAffordances(scrollArea, true)
    }
  }, [
    scrollController.reportScrollPosition,
    scrollController.reportViewportHeight,
    updateScrollAffordances,
  ])

  const handleScroll = () => {
    // Native wheel and touchpad scrolling can produce far more events than the
    // browser can paint. Applying state for each event re-renders Markdown
    // while it is moving, which made long answers appear to vibrate. Keep only
    // the latest position in each paint frame instead.
    if (scrollFrameRef.current !== null) return
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null
      processScroll()
      if (historyGesture.current && scrollAreaRef.current && scrollAreaRef.current.scrollTop < 32) {
        historyGesture.current = false
        requestOlder.current()
      }
    })
  }

  // Keep older history out of the DOM until requested. The current page is
  // virtualized again below, so a large Markdown response does not make all
  // of its neighbors expensive to render.
  useEffect(() => {
    anchor.current = null
    historyGesture.current = false
    setVisibleCount(PAGE_SIZE)
    setMeasuredHeights({})
  }, [currentConversationId])

  useEffect(() => () => {
    if (scrollIndicatorTimerRef.current !== null) window.clearTimeout(scrollIndicatorTimerRef.current)
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current)
    if (forcedScrollFrameRef.current !== null) cancelAnimationFrame(forcedScrollFrameRef.current)
  }, [])

  // Goal child conversations retain each protocol event for safe resumption.
  // Collapse them here into one expandable activity item, so one tool never
  // becomes one empty assistant reply in the visible transcript.
  const liveProgressMessageIds = useMemo(() => {
    if (!isStreaming) return new Set<string>()
    const ids = new Set<string>()
    for (let index = messages.length - 1; index >= 0 && messages[index].progressKind; index--) {
      ids.add(messages[index].id)
    }
    return ids
  }, [isStreaming, messages])
  const renderableMessages = useMemo(
    () => collapseToolHistoryMessages(messages.filter((message) => !liveProgressMessageIds.has(message.id))),
    [liveProgressMessageIds, messages],
  )
  useEffect(() => {
    if (!renderableMessages.length && historyOffset && !loadingEarlier && !useChatStore.getState().error) void loadEarlier()
  }, [renderableMessages.length, historyOffset, loadingEarlier, loadEarlier])
  const latestReplyMessageId = useMemo(
    () => [...renderableMessages].reverse().find((message) => message.role === 'assistant')?.id,
    [renderableMessages]
  )

  const visibleMessages = useMemo(() => {
    return renderableMessages.length <= visibleCount
      ? renderableMessages
      : renderableMessages.slice(renderableMessages.length - visibleCount)
  }, [renderableMessages, visibleCount])

  const earlierCount = historyOffset + Math.max(0, renderableMessages.length - visibleCount)
  const loadPreviousPage = async () => {
    if (loadingPreviousPage.current || loadingEarlier || !earlierCount) return
    loadingPreviousPage.current = true
    try {
      scrollController.notifyUserIntent('up')
      anchor.current = visibleMessages[0] ? { conversation: currentConversationId, first: visibleMessages[0].id } : null
      if (renderableMessages.length <= visibleCount) {
        await loadEarlier()
        const current = useChatStore.getState()
        if (current.currentConversationId !== currentConversationId || current.historyOffset === historyOffset) {
          anchor.current = null
          return
        }
      }
      setVisibleCount(count => count + PAGE_SIZE)
    } finally {
      loadingPreviousPage.current = false
    }
  }
  useLayoutEffect(() => { requestOlder.current = () => { void loadPreviousPage() } })
  const renderItems = useMemo<RenderItem[]>(() => {
    return visibleMessages.map((message) => ({
      id: `message-${message.id}`,
      kind: 'message',
      message,
    }))
  }, [visibleMessages])

  const itemLayout = useMemo(() => {
    const offsets: number[] = []
    let totalHeight = 0
    for (const item of renderItems) {
      offsets.push(totalHeight)
      totalHeight += measuredHeights[item.id] ?? ESTIMATED_MESSAGE_HEIGHT
    }
    return { offsets, totalHeight }
  }, [measuredHeights, renderItems])

  const virtualRange = useMemo(() => {
    if (renderItems.length === 0) return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0 }

    const startBoundary = Math.max(0, scrollTop - VIRTUAL_OVERSCAN)
    const endBoundary = scrollTop + scrollController.viewportHeight + VIRTUAL_OVERSCAN
    let start = 0
    while (
      start < renderItems.length - 1
      && itemLayout.offsets[start] + (measuredHeights[renderItems[start].id] ?? ESTIMATED_MESSAGE_HEIGHT) < startBoundary
    ) {
      start += 1
    }

    let end = start
    while (
      end < renderItems.length
      && itemLayout.offsets[end] < endBoundary
    ) {
      end += 1
    }

    return {
      start,
      end: Math.max(start + 1, end),
      topSpacer: itemLayout.offsets[start] ?? 0,
      bottomSpacer: Math.max(0, itemLayout.totalHeight - (itemLayout.offsets[Math.max(start + 1, end)] ?? itemLayout.totalHeight)),
    }
  }, [itemLayout, measuredHeights, renderItems, scrollController.viewportHeight, scrollTop])

  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      setMeasuredHeights((previous) => {
        let changed = false
        const next = { ...previous }
        for (const entry of entries) {
          const target = entry.target as HTMLElement
          if (target.dataset.streamingItem === 'true') {
            // The streaming bubble is rendered outside the virtual list; we
            // never put it in the measurement map. Just keep auto-follow
            // glued to its bottom edge.
            if (scrollController.isFollowing() && previousMessageCountRef.current !== 0) {
              requestAnimationFrame(pinToBottom)
            }
            continue
          }
          const id = target.dataset.messageItemId
          if (!id) continue
          const height = Math.ceil(entry.contentRect.height)
          if (height > 0 && next[id] !== height) {
            next[id] = height
            changed = true
          }
        }
        return changed ? next : previous
      })
    })
    resizeObserverRef.current = observer
    itemElementsRef.current.forEach((element) => observer.observe(element))
    return () => {
      observer.disconnect()
      resizeObserverRef.current = null
    }
  }, [scrollController.isFollowing, pinToBottom])

  const attachItemRef = useCallback((id: string, element: HTMLDivElement | null) => {
    const previousElement = itemElementsRef.current.get(id)
    if (previousElement && previousElement !== element) {
      resizeObserverRef.current?.unobserve(previousElement)
      itemElementsRef.current.delete(id)
    }
    if (element) {
      itemElementsRef.current.set(id, element)
      resizeObserverRef.current?.observe(element)
    }
  }, [])

  const attachStreamingRef = useCallback((element: HTMLDivElement | null) => {
    const previousElement = streamingElementRef.current
    if (previousElement && previousElement !== element) resizeObserverRef.current?.unobserve(previousElement)
    streamingElementRef.current = element
    if (element) resizeObserverRef.current?.observe(element)
  }, [])

  // Bind the scroll element to the controller. We do this in an effect (not
  // during render) so React's commit phase can replace the underlying DOM
  // node on conversation switches without us holding onto a stale reference.
  const bindScrollArea = useCallback((element: HTMLDivElement | null) => {
    scrollAreaRef.current = element
    scrollController.attach(element)
  }, [scrollController.attach])

  // Restore scroll when the active conversation changes. We deliberately do
  // not couple this to the virtual list's `visibleCount` so a long history
  // being paged-in does not snap the reader back to the top.
  useLayoutEffect(() => {
    if (isConversationLoading) return
    // Restoration derives the initial follow state from the restored position.
    // Sending a new message re-engages follow through
    // `resumeFollowingLatestMessage`, so a reader who was left scrolled up is
    // not silently dragged back while merely reopening a conversation.
    const teardown = scrollController.restore(currentConversationId)
    previousMessageCountRef.current = messages.length
    return teardown
  }, [currentConversationId, isConversationLoading, scrollController.restore])

  // Auto-follow the latest message only when a real content change happened.
  // ResizeObserver-driven `measuredHeights` updates must not yank the reader
  // back to the bottom — those changes are layout stabilizations, not new
  // material.
  useLayoutEffect(() => {
    const previousMessageCount = previousMessageCountRef.current
    previousMessageCountRef.current = messages.length
    const latest = messages[messages.length - 1]
    const saved = anchor.current
    if (saved && saved.conversation === currentConversationId && scrollAreaRef.current) {
      const index = renderItems.findIndex(item => item.message.id === saved.first)
      if (index > 0) {
        scrollAreaRef.current.scrollTop += itemLayout.offsets[index]
        setScrollTop(scrollAreaRef.current.scrollTop)
        anchor.current = null
      }
      return
    }

    if (
      messages.length > previousMessageCount
      && latest?.role === 'user'
      && latest.conversationId === currentConversationId
    ) {
      resumeFollowingLatestMessage()
      return
    }

    if (
      messages.length <= previousMessageCount ||
      !scrollController.isFollowing()
    ) return

    scrollToBottom('auto')
  }, [
    currentConversationId,
    messages,
    renderItems,
    itemLayout,
    resumeFollowingLatestMessage,
    scrollController.isFollowing,
    scrollToBottom,
  ])

  useLayoutEffect(() => {
    // A message can grow after its first render when Markdown settles or the
    // ResizeObserver records its actual height. Keep a pinned reader at the
    // physical bottom after that later layout pass, not just after the first
    // message insertion.
    if (
      scrollController.isFollowing()
    ) {
      scrollToBottom('auto')
    }
  }, [currentConversationId, itemLayout.totalHeight, scrollController.isFollowing, scrollToBottom])

  useLayoutEffect(() => {
    // Keep the reader pinned after any streamed surface changes, including
    // tool rows and reasoning blocks that grow outside the virtual list.
    if (
      isStreaming &&
      (streamingNativeEventCount || streamingContent || streamingReasoningContent || streamingToolCalls.length > 0 || streamingExecutionTimeline.length > 0 || streamingProgressUpdates.length > 0) &&
      scrollController.isFollowing()
    ) {
      const frame = requestAnimationFrame(pinToBottom)
      return () => cancelAnimationFrame(frame)
    }
  }, [
    currentConversationId,
    isStreaming,
    scrollController.isFollowing,
    pinToBottom,
    streamingContent,
    streamingReasoningContent,
    streamingNativeEventCount,
    streamingExecutionTimeline.length,
    streamingProgressUpdates.length,
    streamingToolCalls.length,
  ])

  if (messages.length === 0 && !isConversationLoading && !isStreaming && !isTeamRunning && !isRequirementRunning
    && !currentConversation?.requirementImplementation && !implementationRequirement) {
    return <div className={cn('relative min-h-0 flex-1', className)} aria-hidden />
  }

  const jumpToBottomLabel = language === 'zh' ? '回到最新消息' : language === 'ja' ? '最新メッセージへ' : 'Jump to latest message'

  return (
    <div className={cn('relative min-h-0 flex-1', className)}>
      <ScrollArea
        key={currentConversationId ?? 'no-conversation'}
        ref={bindScrollArea}
        onScroll={handleScroll}
        className="eva-message-scroll h-full"
      >
      <div
        className={cn(
          'flex w-full flex-col px-8 pb-5 pt-10',
          rightPanelVisible && 'mx-auto max-w-[72rem]'
        )}
      >
        {/* Load more button for long conversations */}
        {earlierCount > 0 && (
          <div className="flex justify-center py-2">
            <button
              disabled={loadingEarlier}
              onClick={() => void loadPreviousPage()}
              className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-500 hover:bg-zinc-50 transition-all duration-200"
            >
              {language === 'zh' ? '加载更早的消息' : language === 'ja' ? '以前のメッセージを表示' : 'Load earlier messages'} ({earlierCount})
            </button>
          </div>
        )}

        {virtualRange.topSpacer > 0 && <div aria-hidden="true" style={{ height: virtualRange.topSpacer }} />}

        {renderItems.slice(virtualRange.start, virtualRange.end).map((item) => (
          <div
            key={item.id}
            ref={(element) => attachItemRef(item.id, element)}
            data-message-item-id={item.id}
            className={cn('pb-6', item.id === renderItems[renderItems.length - 1]?.id && 'pb-4')}
          >
            <MessageBubble
              message={item.message}
              canRegenerate={item.message.id === latestReplyMessageId}
            />
          </div>
        ))}

        {virtualRange.bottomSpacer > 0 && <div aria-hidden="true" style={{ height: virtualRange.bottomSpacer }} />}

        {requirementProgress && (
          <section className="mb-8 w-full max-w-none border-l-2 border-violet-500 bg-violet-50/50 px-4 py-3.5" role="status" aria-live="polite" aria-label="需求工程执行进度">
            <div className="flex items-center gap-2 text-sm font-medium text-zinc-700">
              <Loader2 className={cn('h-4 w-4 text-violet-600', SMOOTH_SPIN_CLASS)} />
              <RequirementElapsedTime startedAt={requirementProgress.startedAt} />
              <span>需求工程</span>
            </div>
            <ol className="mt-3 space-y-2">
              {requirementProgress.steps.map((step) => {
                const isCurrent = step.phase === 'started' || (!step.document && step.stage === requirementProgress.current.stage)
                return (
                  <li key={step.document?.id || `${step.stage}-${step.message}`} className="flex items-center gap-2 text-sm">
                    {isCurrent
                      ? <Loader2 className={cn('h-3.5 w-3.5 shrink-0 text-violet-600', SMOOTH_SPIN_CLASS)} />
                      : step.phase === 'failed'
                        ? <CircleAlert className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                        : <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />}
                    <span className={cn(isCurrent ? 'font-medium text-violet-600' : 'text-zinc-600')}>{step.message}</span>
                  </li>
                )
              })}
            </ol>
            {requirementProgress.steps.filter((step) => step.document).map((step) => (
              <details key={step.document!.id} className="mt-3 border-t border-violet-100 pt-3">
                <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium text-violet-600">
                  {step.phase === 'started' ? <Loader2 className={cn('h-3.5 w-3.5 text-violet-600', SMOOTH_SPIN_CLASS)} /> : step.phase === 'failed' ? <CircleAlert className="h-3.5 w-3.5 text-rose-600" /> : <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />}
                  <span>{step.document!.title}</span>
                  {step.phase === 'started' && <span className="text-xs font-normal text-violet-600">正在生成</span>}
                  {step.phase === 'failed' && <span className="text-xs font-normal text-rose-600">生成失败</span>}
                </summary>
                <MarkdownMessageContent readingStandard content={step.document!.content} className="mt-2 text-zinc-700" />
              </details>
            ))}
          </section>
        )}

        {currentConversation?.requirementImplementation && <RequirementImplementationCard
          key={`task-${currentConversation.id}`} conversationId={currentConversation.id} runId={currentConversation.requirementImplementation.runId}
          mode={currentConversation.requirementImplementation.mode}
          taskConversation={{ sourceConversationId: currentConversation.requirementImplementation.sourceConversationId, executionStatus: currentConversation.executionStatus, workspacePath: currentConversation.workspacePath }}
        />}
        {!currentConversation?.requirementImplementation && implementationRequirement && currentConversationId && !requirementProgress && <RequirementImplementationCard
          key={`requirement-${currentConversationId}-${implementationRequirement.id}`} conversationId={currentConversationId} runId={implementationRequirement.id}
          mode={requirementImplementationMode(implementationRequirement) || 'confirmed'} implementation={implementationRequirement.implementation} disabled={isStreaming}
        />}
        {readyRequirement && (readyRequirement.interactionConversationId ?? readyRequirement.conversationId) === currentConversationId && !requirementProgress && <details className="mb-5 rounded-xl border border-[var(--ui-border)] p-4" aria-label="需求阶段下一步">
          <summary className="cursor-pointer text-sm text-[var(--text-secondary)]">生成独立领域模块（可选）</summary>
          <p className="text-sm">{readyRequirement.status === 'ready-for-specification' ? '需求已通过，可以继续建模与规格编制。' : '规格已通过，可以继续生成 DSL 与代码。'}</p>
          <button className="mt-3 rounded-md bg-violet-600 px-3 py-2 text-sm text-white" onClick={() => {
            if (!currentConversationId) return
            const input = { conversationId: currentConversationId, runId: readyRequirement.id }
            startRequirementProgress(currentConversationId, '正在继续下一阶段')
            void (async () => {
              if (readyRequirement.status === 'ready-for-specification') {
                if (!readyRequirement.releases?.modeling) await window.eva.requirements.model(input)
                await window.eva.requirements.spec(input)
              } else {
                if (!readyRequirement.releases?.dsl) await window.eva.requirements.dsl(input)
                await window.eva.requirements.coding(input)
              }
              await refreshConversation(input.conversationId)
            })().catch(error => useChatStore.getState().setError(error instanceof Error ? error.message : '继续执行失败。')).finally(async () => {
              finishRequirementProgress(input.conversationId); await loadAwaitingClarification()
            })
          }}>{readyRequirement.status === 'ready-for-specification' ? '继续建模并生成规格' : '继续生成 DSL 与代码'}</button>
        </details>}
        {awaitingClarification && (awaitingClarification.interactionConversationId ?? awaitingClarification.conversationId) === currentConversationId && !requirementProgress && (
          <RequirementClarificationCard
            run={awaitingClarification}
            onContinueTrial={async () => {
              if (!currentConversationId) return
              startRequirementProgress(currentConversationId, '正在采用当前模拟假设，继续 DSL 与隔离试验代码')
              try {
                await window.eva.requirements.submit({ conversationId: currentConversationId, runId: awaitingClarification.id, action: 'continue-material-trial' })
                await refreshConversation(currentConversationId)
              } catch (error) {
                useChatStore.getState().setError(error instanceof Error ? error.message : '继续试验失败，请重试。')
                throw error
              } finally { finishRequirementProgress(currentConversationId); await loadAwaitingClarification() }
            }}
            onSimulate={async () => {
              if (!currentConversationId) return
              startRequirementProgress(currentConversationId, '正在沿用当前需求，生成模拟材料并继续建模与规格草稿')
              try {
                await window.eva.requirements.submit({ conversationId: currentConversationId, runId: awaitingClarification.id, action: 'simulate-materials' })
                await refreshConversation(currentConversationId)
                await loadAwaitingClarification()
              } catch (error) {
                // The card unmounts during progress, so its local error state
                // cannot retain a failed request. Keep the error in chat state.
                useChatStore.getState().setError(error instanceof Error ? error.message : '模拟草稿生成失败，请重试。')
                throw error
              } finally { finishRequirementProgress(currentConversationId) }
            }}
            onSubmit={submitClarificationAnswers}
            onAbort={abortClarificationAnalysis}
          />
        )}

        {awaitingSpecResolution && (awaitingSpecResolution.interactionConversationId ?? awaitingSpecResolution.conversationId) === currentConversationId && !requirementProgress && (
          <RequirementClarificationCard
            run={awaitingSpecResolution}
            mode="specification"
            onSubmit={submitSpecificationResolution}
            onAbort={abortSpecificationResolution}
          />
        )}

        {isTeamRunning && (
          <div className="flex items-center gap-2 px-0 py-1 text-sm text-zinc-500">
            <Loader2 className={cn('h-4 w-4 text-violet-500', SMOOTH_SPIN_CLASS)} />
            <span>Expert Team is planning and assigning work...</span>
          </div>
        )}

        {goalConfirmation && currentConversationId && (
          <GoalConfirmationCard
            request={goalConfirmation}
            onDecide={(approved) => void decideGoalConfirmation(currentConversationId, goalConfirmation.id, approved)}
          />
        )}

        {/* Render the in-flight Markdown through the same assistant-message surface.
            ReactMarkdown tolerates incomplete syntax and progressively settles as
            subsequent chunks arrive. */}
        {(isStreaming || holdsStoppedStreamCopy) && !isDuplicateStreamingReply && (
          <div ref={attachStreamingRef} data-streaming-item="true" className="pb-6">
            <MessageBubble
              isStreaming={isStreaming}
              isReasoningStreaming={Boolean(stream?.reasoningActive)}
              showActions={false}
              message={{
                id: `streaming-${currentConversationId || 'message'}`,
                conversationId: currentConversationId || '',
                role: 'assistant',
                nativeAgent: stream?.nativeAgent,
                content: streamingContent,
                agentId: streamingAgentId,
                agentName: streamingAgentName,
                reasoningContent: streamingReasoningContent || undefined,
                reasoningSource: stream?.reasoningSource,
                toolCalls: streamingToolCalls.length > 0 ? streamingToolCalls : undefined,
                executionTimeline: streamingExecutionTimeline.length > 0 ? streamingExecutionTimeline : undefined,
                progressUpdates: streamingProgressUpdates.length > 0 ? streamingProgressUpdates : undefined,
                timestamp: Date.now(),
              }}
            />
          </div>
        )}
        </div>
      </ScrollArea>

      <div
        className="pointer-events-none absolute bottom-5 right-1 top-7 z-20"
      >
        <div
          aria-hidden="true"
          className={cn(
            'absolute bottom-0 right-0 top-0 w-[2px] transition-opacity duration-300',
            scrollIndicatorVisible && scrollIndicator.height < 100 ? 'opacity-75' : 'opacity-0'
          )}
        >
          <span
            className="absolute left-0 w-full rounded-full bg-violet-400/60 shadow-[0_0_4px_rgba(139,92,246,0.14)] transition-[top,height] duration-150"
            style={{ top: `${scrollIndicator.top}%`, height: `${scrollIndicator.height}%` }}
          />
        </div>

        {scrollIndicatorVisible && scrollController.canJumpToBottom && (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              scrollToBottom('auto')
            }}
            title={jumpToBottomLabel}
            aria-label={jumpToBottomLabel}
            className="pointer-events-auto absolute bottom-2 right-3 grid h-9 w-9 place-items-center rounded-full border border-violet-100 bg-white/90 text-violet-500 shadow-[0_12px_24px_-15px_rgba(79,70,229,0.5)] backdrop-blur transition duration-200 hover:-translate-y-0.5 hover:border-violet-200 hover:bg-violet-50 hover:text-violet-700 focus:outline-none focus:ring-2 focus:ring-violet-200"
          >
            <ChevronsDown className="h-[18px] w-[18px]" strokeWidth={1.8} />
          </button>
        )}
      </div>
    </div>
  )
}
