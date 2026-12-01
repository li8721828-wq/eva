import { createHash } from 'node:crypto'
import type { AcceptanceItem, ImplementationReview } from '../../shared/types/requirement-implementation'
import type { ChatMessage } from '../../shared/types/conversation'
import { projectNativeTranscript } from '../../shared/native-agent-transcript'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')

export function acceptanceItems(documents: Array<{ title: string; content: string }>): AcceptanceItem[] {
  const items = new Map<string, AcceptanceItem>()
  for (const { title, content } of documents) {
    let sectionDepth = 0
    let lines: string[] = []
    const flush = () => {
      const text = lines.join('\n').trim()
      if (text) {
        const id = digest(JSON.stringify([title, text]))
        items.set(id, { id, text, source: title })
      }
      lines = []
    }
    for (const line of content.split(/\r?\n/)) {
      const heading = line.match(/^(#{1,6})\s+(.+)/)
      if (heading && (!sectionDepth || heading[1].length <= sectionDepth)) {
        flush()
        sectionDepth = /验收|acceptance/i.test(heading[2]) ? heading[1].length : 0
      }
      const named = /^(?:[\s#*|\x60-]|\d+[.)])*(?:(?:AC|AT|FR)-[\w-]+\b|(?:场景|Scenario)\s*[:：])/i.test(line)
      if (named || (sectionDepth && /^\s*(?:[-*]|\d+[.)])\s+/.test(line) && !/^\s*[-*]\s*(?:假如|当|那么|Given|When|Then)/i.test(line))) {
        flush()
        lines.push(line.trim())
      } else if (line.trim() && !heading && (lines.length || sectionDepth)) {
        if (!/^\s*\|?[\s|:-]+\|?\s*$/.test(line)) lines.push(line.trim())
      } else if (!line.trim() || heading) flush()
    }
    flush()
  }
  return [...items.values()]
}

export function implementationEvidence(messages: ChatMessage[]): ImplementationReview['evidence'] {
  const evidence: ImplementationReview['evidence'] = []
  for (const message of messages) {
    const add = (callId: string, name: string, result: string, failed: boolean, args?: Record<string, unknown>) => {
      const command = typeof args?.command === 'string' ? args.command : ''
      const id = digest(JSON.stringify([message.id, callId, name, command, result, failed]))
      evidence.push({ id, label: [name, command.slice(0, 120), failed ? '报错' : '已返回'].filter(Boolean).join(' · '), excerpt: result.slice(0, 1000) })
    }
    if (message.nativeAgent) {
      for (const item of projectNativeTranscript(message.nativeAgent)) {
        if (item.kind === 'tool' && item.status && item.status !== 'running') add(item.id, item.name || '工具', item.content, item.status !== 'completed', item.arguments)
      }
    } else {
      for (const call of message.toolCalls ?? []) {
        if (typeof call.result === 'string') add(call.id, call.name, call.result, Boolean(call.isError), call.arguments)
      }
    }
  }
  return evidence.reverse()
}
