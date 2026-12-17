import { useEffect, useState } from 'react'
import { useChatStore } from '@/stores/use-chat-store'
import { useAppStore } from '@/stores/use-app-store'
import { chatRunStatus } from '@/lib/chat-run-status'

export function ChatRunStatus() {
  const stream = useChatStore(state => state.streamingByConversation[state.currentConversationId ?? ''])
  const language = useAppStore(state => state.language)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!stream?.isStreaming) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [stream?.isStreaming])
  const status = chatRunStatus(stream)
  if (!status) return null
  const c = language === 'zh' ? { processing: '正在处理下一步', user: '等待你的确认或回答', tool: '正在等待工具结果', model: '正在等待模型响应', receiving: '模型正在返回内容', retry: '模型请求重试', elapsed: '已等待', second: '秒', long: '尚未收到结果，可使用停止按钮结束本轮。', next: '下次尝试还有', activity: '距最近活动' }
    : language === 'ja' ? { processing: '次の処理を準備中', user: '確認・回答を待機中', tool: 'ツール結果を待機中', model: 'モデル応答を待機中', receiving: '応答を受信中', retry: 'モデル要求の再試行', elapsed: '待機', second: '秒', long: '結果が届いていません。停止ボタンで終了できます。', next: '次の試行まで', activity: '最後の活動から' }
      : { processing: 'Preparing the next step', user: 'Waiting for your response', tool: 'Waiting for tool result', model: 'Waiting for model response', receiving: 'Receiving model output', retry: 'Retrying model request', elapsed: 'Waiting', second: 's', long: 'No result received yet. Use Stop to end this turn.', next: 'Next attempt in', activity: 'Since last activity' }
  const elapsed = Math.max(0, Math.floor((now - (status.at ?? now)) / 1000))
  return <div className="mx-4 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 text-xs text-[var(--text-secondary)]" data-chat-run-status>
    <span className="min-w-0 break-all">{c[status.kind]}{'name' in status && status.name ? ` · ${status.name}` : ''}</span>
    {status.kind !== 'user' && <span>{c.elapsed} {elapsed} {c.second}</span>}
    {status.kind === 'retry' && <span>{status.attempt}/{status.maxRetries} · {c.next} {Math.max(0, Math.ceil(((status.retryAt ?? now) - now) / 1000))} {c.second}</span>}
    {status.kind === 'receiving' && status.lastActivityAt && <span>{c.activity} {Math.max(0, Math.floor((now - status.lastActivityAt) / 1000))} {c.second}</span>}
    {status.kind === 'tool' && elapsed >= 60 && <span>{c.long}</span>}
  </div>
}
