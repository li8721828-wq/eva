import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '../../src/renderer/stores/use-chat-store'
import { chatRunStatus } from '../../src/renderer/lib/chat-run-status'
import { redactDiagnostic } from '../../src/shared/diagnostic-redaction'

const initial = useChatStore.getState()
const stream = { isStreaming: true, content: '', reasoningContent: '', toolCalls: [], executionTimeline: [], progressUpdates: [], startedAt: 1000 }
beforeEach(() => useChatStore.setState(initial, true))
afterEach(() => { useChatStore.setState(initial, true); vi.unstubAllGlobals() })

describe('chat waiting and recovery', () => {
  it('shows an active native command outside its collapsed transcript and clears it on its actual result', () => {
    const events = [
      { engine: 'deepseek-harness' as const, runId: 'run', sequence: 1, timestamp: 2000, type: 'tool_start', toolCallId: 'command', name: 'pwsh', data: { arguments: { command: 'mvn compile -Dtoken=private-value' } } },
    ]
    const state = { ...stream, nativeAgent: { engine: 'deepseek-harness' as const, events } }
    expect(chatRunStatus(state)).toMatchObject({ kind: 'tool', at: 2000, name: 'pwsh · mvn compile -Dtoken=[REDACTED]' })
    events.push({ ...events[0], sequence: 2, timestamp: 3000, type: 'tool_end' })
    expect(chatRunStatus(state)?.kind).not.toBe('tool')
    expect(chatRunStatus({ ...state, isStreaming: false })).toBeUndefined()
  })
  it('prioritizes human approval and distinguishes retry, model wait and post-request processing', () => {
    expect(chatRunStatus({ ...stream, requestStatus: { state: 'waiting', at: 2000 } })).toMatchObject({ kind: 'model', at: 2000 })
    expect(chatRunStatus({ ...stream, requestStatus: { state: 'retrying', at: 2000, attempt: 1, maxRetries: 2, retryAt: 5000 } })).toMatchObject({ kind: 'retry', retryAt: 5000 })
    expect(chatRunStatus({ ...stream, requestStatus: { state: 'completed', at: 3000 } })).toMatchObject({ kind: 'processing' })
    expect(chatRunStatus({ ...stream, toolApproval: { id: 'approval' } as any })).toMatchObject({ kind: 'user' })
  })
  it('keeps request status transient and rejects late status after completion', () => {
    useChatStore.setState({ currentConversationId: 'chat', messages: [], loadConversations: vi.fn(async () => {}) })
    const append = useChatStore.getState().appendStreamEvent
    append({ conversationId: 'chat', type: 'request_status', requestStatus: { state: 'waiting', at: 1000 } })
    append({ conversationId: 'chat', type: 'done', content: 'saved', messageId: 'answer' })
    append({ conversationId: 'chat', type: 'request_status', requestStatus: { state: 'receiving', at: 3000 } })
    expect(useChatStore.getState().streamingByConversation.chat.isStreaming).toBe(false)
    expect(useChatStore.getState().messages[0]).not.toHaveProperty('requestStatus')
  })
  it('continues with a new instruction while preserving existing evidence and an unrelated draft', async () => {
    const send = vi.fn(async () => {})
    vi.stubGlobal('window', { eva: { chat: { send } } })
    const messages = [{ id: 'answer', role: 'assistant' as const, conversationId: 'chat', content: 'saved evidence', timestamp: 1 }]
    useChatStore.setState({ currentConversationId: 'chat', conversations: [{ id: 'chat', title: 'Existing', mode: 'normal', executionStatus: 'running' } as any],
      messages, inputText: 'unrelated new draft', error: 'timeout', recoverableError: { conversationId: 'chat', error: 'timeout', unsaved: false } })
    await useChatStore.getState().continueAfterError()
    expect(send).not.toHaveBeenCalled()
    useChatStore.setState({ conversations: [{ ...useChatStore.getState().conversations[0], executionStatus: 'failed' }] })
    await useChatStore.getState().continueAfterError()
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][1]).toContain('不要自动重复执行')
    expect(useChatStore.getState().messages[0]).toEqual(messages[0])
    expect(useChatStore.getState().inputText).toBe('unrelated new draft')
    await useChatStore.getState().continueAfterError()
    expect(send).toHaveBeenCalledOnce()
  })
  it('does not resume another conversation or a failed unsaved message', async () => {
    const send = vi.fn(async () => {})
    vi.stubGlobal('window', { eva: { chat: { send } } })
    useChatStore.setState({ currentConversationId: 'chat', conversations: [{ id: 'chat' } as any], error: 'failed', recoverableError: { conversationId: 'other', error: 'failed', unsaved: false } })
    await useChatStore.getState().continueAfterError()
    useChatStore.setState({ recoverableError: { conversationId: 'chat', error: 'failed', unsaved: true } })
    await useChatStore.getState().continueAfterError()
    expect(send).not.toHaveBeenCalled()
  })
  it('redacts credentials but retains useful diagnostic lines', () => {
    const redacted = redactDiagnostic('timeout\nhttps://user:password@host/v1?api_key=short\nAuthorization: Bearer abc\n{"apiKey":"secret123"}\nmodel=fixture')
    expect(redacted).not.toMatch(/user:password|short|Bearer abc|secret123/)
    expect(redacted).toContain('\nmodel=fixture')
  })
})
