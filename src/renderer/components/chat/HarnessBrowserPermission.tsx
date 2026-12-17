import { useState } from 'react'
import { Globe } from 'lucide-react'
import { Dialog, DialogDescription, DialogTitle } from '@/components/ui/Dialog'
import { Button } from '@/components/ui/Button'
import { useAppStore } from '@/stores/use-app-store'
import { useChatStore } from '@/stores/use-chat-store'
import { parseHarnessBrowserAccess, type HarnessBrowserAccess } from '../../../shared/browser-access'

const labels = {
  zh: {
    title: 'Harness 浏览器控制', enable: '允许在此会话中控制 Eva 浏览器', origin: '本地开发地址（可选）',
    description: '启用后，DeepSeek Harness 可以操作独立的 Eva 浏览器。填写本地开发地址可访问该服务，登录可由你在浏览器窗口中完成。',
    save: '保存', invalid: '请输入本地服务的地址，例如 http://localhost:5173。',
  },
  en: {
    title: 'Harness browser control', enable: 'Allow this conversation to control Eva Browser', origin: 'Local development origin (optional)',
    description: 'DeepSeek Harness can use a separate Eva Browser window. Set a local development origin to access that service. You can sign in directly in the browser window.',
    save: 'Save', invalid: 'Enter a local origin such as http://localhost:5173.',
  },
  ja: {
    title: 'Harness のブラウザー操作', enable: 'この会話で Eva ブラウザーの操作を許可', origin: 'ローカル開発のオリジン（任意）',
    description: 'DeepSeek Harness が専用の Eva ブラウザーを操作できます。ローカルサービスには開発用オリジンを設定してください。ログインはブラウザー画面から行えます。',
    save: '保存', invalid: 'http://localhost:5173 のようなローカルのオリジンを入力してください。',
  },
}

export function HarnessBrowserPermission({ conversationId, access }: { conversationId: string; access?: HarnessBrowserAccess | null }) {
  const copy = labels[useAppStore(state => state.language)]
  const [open, setOpen] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [origin, setOrigin] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const save = async () => {
    let next: HarnessBrowserAccess | null
    try {
      next = parseHarnessBrowserAccess(enabled ? { localhostOrigin: origin.trim() } : null)
    } catch {
      setError(copy.invalid)
      return
    }
    setSaving(true)
    setError('')
    try {
      await window.eva.conversation.update(conversationId, { harnessBrowserAccess: next })
      useChatStore.setState(state => ({
        conversations: state.conversations.map(conversation => conversation.id === conversationId
          ? { ...conversation, harnessBrowserAccess: next } : conversation),
      }))
      setOpen(false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSaving(false)
    }
  }

  return <>
    <button type="button" title={copy.title} aria-label={copy.title} aria-haspopup="dialog" aria-expanded={open}
      className={access ? 'h-7 w-7 rounded-md text-violet-600 hover:bg-violet-100' : 'h-7 w-7 rounded-md text-zinc-500 hover:bg-zinc-100'}
      onClick={() => { setEnabled(Boolean(access)); setOrigin(access?.localhostOrigin ?? ''); setError(''); setOpen(true) }}>
      <Globe className="mx-auto h-3.5 w-3.5" />
    </button>
    <Dialog open={open} onOpenChange={value => { if (!saving) setOpen(value) }} className="space-y-4">
      <DialogTitle>{copy.title}</DialogTitle>
      <DialogDescription>{copy.description}</DialogDescription>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save() }}>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} disabled={saving} />
          {copy.enable}
        </label>
        {enabled && <label className="block space-y-1 text-sm">
          <span>{copy.origin}</span>
          <input value={origin} onChange={event => setOrigin(event.target.value)} placeholder="http://localhost:5173"
            disabled={saving} maxLength={2048} className="block w-full rounded-md border border-zinc-300 px-3 py-2" />
        </label>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end"><Button type="submit" disabled={saving}>{copy.save}</Button></div>
      </form>
    </Dialog>
  </>
}
