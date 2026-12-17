import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Globe, RotateCw, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { useAppStore } from '@/stores/use-app-store'
import type { DesktopBrowserAction, DesktopBrowserState } from '../../../shared/desktop-browser'

const copy = {
  zh: { browser: '浏览器', address: '网页地址', back: '后退', forward: '前进', reload: '重新加载', close: '关闭浏览器', opening: '正在打开网页…', go: '打开' },
  en: { browser: 'Browser', address: 'Web address', back: 'Back', forward: 'Forward', reload: 'Reload', close: 'Close browser', opening: 'Opening page…', go: 'Open' },
  ja: { browser: 'ブラウザー', address: 'ウェブアドレス', back: '戻る', forward: '進む', reload: '再読み込み', close: 'ブラウザーを閉じる', opening: 'ページを表示中…', go: '開く' },
}

export function DesktopBrowserPanel({ conversationId, page, covered, onClose }: {
  conversationId: string
  page?: DesktopBrowserState
  covered: boolean
  onClose: () => void
}) {
  const text = copy[useAppStore(s => s.language)]
  const viewport = useRef<HTMLDivElement | null>(null)
  const addressField = useRef<HTMLInputElement | null>(null)
  const [address, setAddress] = useState(page?.url ?? '')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  useEffect(() => { setAddress(page?.url ?? ''); setError('') }, [page?.url])
  useEffect(() => { if (!page) addressField.current?.focus() }, [Boolean(page)])

  useLayoutEffect(() => {
    const element = viewport.current
    const api = window.eva.desktopBrowser
    if (!element || !api || covered || !page) return
    let disposed = false
    let frame = 0
    let last = ''
    const update = () => {
      if (disposed) return
      const rect = element.getBoundingClientRect()
      const overlay = [...document.querySelectorAll('[aria-modal="true"], [role="listbox"], [role="menu"]')]
        .some(node => !node.contains(element) && node.getClientRects().length > 0)
      const bounds = overlay || !rect.width || !rect.height ? null
        : { x: Math.ceil(rect.x), y: Math.ceil(rect.y), width: Math.floor(rect.width), height: Math.floor(rect.height) }
      const serialized = JSON.stringify(bounds)
      if (serialized !== last) {
        last = serialized
        void api.bounds(conversationId, bounds).catch(console.error)
      }
    }
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update) }
    const resize = new ResizeObserver(schedule)
    const mutations = new MutationObserver(schedule)
    resize.observe(element)
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal', 'hidden', 'class'] })
    window.addEventListener('resize', schedule)
    update()
    return () => {
      disposed = true
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', schedule)
      cancelAnimationFrame(frame)
      void api.bounds(null, null).catch(console.error)
    }
  }, [covered, conversationId, Boolean(page)])

  async function navigate() {
    if (!address.trim() || loading) return
    setLoading(true)
    setError('')
    try {
      await window.eva.desktopBrowser.open(conversationId, address)
      addressField.current?.blur()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setLoading(false)
    }
  }

  const act = (action: DesktopBrowserAction) => {
    if (action === 'close') onClose()
    void window.eva.desktopBrowser.action(conversationId, action).catch(failure => setError(String(failure)))
  }
  return <section className="flex h-full min-h-0 flex-1 flex-col border-l border-[var(--ui-border)]" aria-label={text.browser}>
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--ui-border)] px-3">
      <Globe className="h-4 w-4 shrink-0 text-violet-500" />
      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--text-primary)]" title={page?.title}>{page?.title || text.browser}</span>
      <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={text.close} title={text.close} onClick={() => act('close')}><X className="h-4 w-4" /></Button>
    </header>
    <form className="flex shrink-0 items-center gap-1 border-b border-[var(--ui-border)] px-2 py-2" onSubmit={event => { event.preventDefault(); void navigate() }}>
      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label={text.back} title={text.back} disabled={!page?.canGoBack} onClick={() => act('back')}><ArrowLeft className="h-4 w-4" /></Button>
      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label={text.forward} title={text.forward} disabled={!page?.canGoForward} onClick={() => act('forward')}><ArrowRight className="h-4 w-4" /></Button>
      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label={text.reload} title={text.reload} disabled={!page || page.loading} onClick={() => act('reload')}><RotateCw className="h-3.5 w-3.5" /></Button>
      <input ref={addressField} type="text" inputMode="url" aria-label={text.address} placeholder={text.address} spellCheck={false} value={address}
        onChange={event => setAddress(event.target.value)} onFocus={event => event.target.select()}
        className="h-8 min-w-0 flex-1 rounded-md border border-[var(--ui-border)] bg-[var(--ui-surface)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-violet-500" />
      <Button variant="ghost" type="submit" className="h-8 shrink-0 px-2 text-xs" disabled={!address.trim() || loading}>{text.go}</Button>
    </form>
    {(error || page?.error) && <p role="alert" className="break-words px-3 py-2 text-xs text-red-600">{error || page?.error}</p>}
    {(loading || page?.loading) && <p role="status" className="px-3 py-1 text-xs text-[var(--text-secondary)]">{text.opening}</p>}
    <div ref={viewport} data-browser-viewport className="min-h-0 flex-1 bg-[var(--ui-surface)]" />
  </section>
}
