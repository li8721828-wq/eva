import type { ConversationStreamState } from '../stores/use-chat-store'
import { projectNativeTranscript } from '../../shared/native-agent-transcript'
import { redactDiagnostic } from '../../shared/diagnostic-redaction'

const toolLabel = (name?: string, args?: Record<string, unknown>) => {
  const command = typeof args?.command === 'string' ? redactDiagnostic(args.command).replace(/\s+/g, ' ').slice(0, 160) : ''
  return command ? `${name} · ${command}` : name
}

/** Derived from real events only; elapsed time is waiting time, never completion progress. */
export function chatRunStatus(stream: ConversationStreamState | undefined) {
  if (!stream?.isStreaming) return undefined
  if (stream.askUser || stream.toolApproval || stream.goalConfirmation) return { kind: 'user' as const, at: stream.startedAt }
  if (stream.nativeAgent) {
    const item = projectNativeTranscript(stream.nativeAgent).reverse().find(item => item.kind === 'tool' && item.status === 'running')
    if (item) {
      const event = stream.nativeAgent.events.find(event => event.type === 'tool_start' && item.id === `${event.runId}:tool:${event.toolCallId}`)
      return { kind: 'tool' as const, name: toolLabel(item.name, item.arguments), at: event?.timestamp ?? stream.startedAt }
    }
    const retry = [...stream.nativeAgent.events].reverse().find(event => ['retry', 'retry_started', 'message_start', 'tool_end'].includes(event.type))
    if (retry?.type === 'retry') return { kind: 'retry' as const, at: retry.timestamp,
      attempt: Number(retry.data?.retry ?? 0), maxRetries: Number(retry.data?.maxRetries ?? 2),
      retryAt: retry.timestamp + Number(retry.data?.delayMs ?? 0) }
  }
  const tool = [...stream.toolCalls].reverse().find(tool => tool.result === undefined)
  if (tool) return { kind: 'tool' as const, name: toolLabel(tool.name, tool.arguments),
    at: stream.executionTimeline.find(entry => entry.toolCall?.id === tool.id)?.timestamp ?? stream.startedAt }
  const status = stream.requestStatus
  if (status?.state === 'retrying') return { kind: 'retry' as const, ...status }
  return { kind: status?.state === 'completed' ? 'processing' as const : status?.state === 'receiving' ? 'receiving' as const : 'model' as const,
    at: status?.at ?? stream.startedAt, lastActivityAt: stream.lastActivityAt }
}
