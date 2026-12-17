import { useState } from 'react'
import { X } from 'lucide-react'
import { useChatStore } from '@/stores/use-chat-store'
import { useAppStore } from '@/stores/use-app-store'
import { redactDiagnostic } from '../../../shared/diagnostic-redaction'

export function ChatErrorPanel() {
  const error = useChatStore(state => state.error)
  const failure = useChatStore(state => state.recoverableError)
  const id = useChatStore(state => state.currentConversationId)
  const streaming = useChatStore(state => state.streamingByConversation[state.currentConversationId ?? '']?.isStreaming)
  const conversation = useChatStore(state => state.conversations.find(item => item.id === state.currentConversationId))
  const language = useAppStore(state => state.language), mode = useAppStore(state => state.workMode)
  const [copied, setCopied] = useState('')
  if (!error) return null
  const c = language === 'zh' ? { details: '查看诊断', copy: '复制诊断', copied: '已复制', failed: '复制失败，请选择诊断文字复制', resume: '保留结果并继续', models: '模型与连接', hint: '先核对已保存结果，只继续未完成工作。', unsaved: '消息尚未保存，草稿已保留，请检查后重新发送。', close: '关闭错误提示' }
    : language === 'ja' ? { details: '診断を表示', copy: '診断をコピー', copied: 'コピー済み', failed: 'コピーできません。診断テキストを選択してください。', resume: '結果を保持して続行', models: 'モデルと接続', hint: '保存した結果を確認し、未完了の作業を続けます。', unsaved: '未保存の下書きを確認して再送してください。', close: 'エラーを閉じる' }
      : { details: 'View diagnostics', copy: 'Copy diagnostics', copied: 'Copied', failed: 'Could not copy. Select the diagnostic text instead.', resume: 'Keep results and continue', models: 'Models and connections', hint: 'Check saved results and continue unfinished work.', unsaved: 'Message was not saved. Check the retained draft and send again.', close: 'Dismiss error' }
  const diagnostic = redactDiagnostic(error)
  const canResume = !streaming && mode === 'normal' && failure?.conversationId === id && failure.error === error && !failure.unsaved
    && conversation?.executionStatus === 'failed' && (!conversation.mode || conversation.mode === 'normal')
    && conversation && !conversation.channel && !conversation.parentConversationId && !conversation.symposium && !conversation.requirementImplementation
  return <div className="chat-error-panel mx-4 mt-3 min-w-0 rounded-lg border px-4 py-3 text-sm" data-chat-error>
    <div className="flex items-start gap-2"><p className="min-w-0 flex-1 break-words">{diagnostic.split('\n', 1)[0]}</p><button type="button" aria-label={c.close} className="shrink-0" onClick={() => useChatStore.getState().setError(null)}><X className="h-4 w-4" /></button></div>
    <div className="mt-2 flex flex-wrap gap-3 text-xs">
      {canResume && <button type="button" title={c.hint} onClick={() => void useChatStore.getState().continueAfterError().catch(error => useChatStore.getState().setError(String(error)))}>{c.resume}</button>}
      <button type="button" onClick={() => useAppStore.getState().setCurrentView('cost')}>{c.models}</button>
      <button type="button" onClick={() => void navigator.clipboard.writeText(diagnostic).then(() => setCopied(error), () => setCopied(c.failed))}>{copied === error ? c.copied : c.copy}</button>
    </div>
    {copied === c.failed && <p role="status">{c.failed}</p>}
    {failure?.conversationId === id && failure.unsaved && <p className="mt-2 text-xs">{c.unsaved}</p>}
    <details className="mt-2"><summary className="cursor-pointer text-xs">{c.details}</summary><pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all text-xs">{diagnostic}</pre></details>
  </div>
}
