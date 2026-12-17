import type { BrowserWindow, WebContentsView } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { desktopBrowserUrl, type DesktopBrowserAction, type DesktopBrowserBounds, type DesktopBrowserState } from '../../shared/desktop-browser'

interface Page {
  contents: WebContentsView
  close: () => void
  url: string
  grantedOrigin?: string
  userOwned: boolean
  title: string
  error?: string
}

interface Pane {
  pages: Map<string, Page>
  visible?: string
  bounds?: DesktopBrowserBounds
}

const panes = new WeakMap<BrowserWindow, Pane>()

function getPane(window: BrowserWindow): Pane {
  const known = panes.get(window)
  if (known) return known
  const pane: Pane = { pages: new Map() }
  panes.set(window, pane)
  window.on('closed', () => {
    for (const page of pane.pages.values()) page.close()
    pane.pages.clear()
  })
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, main) => {
    if (!inPlace && main) showDesktopBrowser(window, null, null)
  })
  return pane
}

function publish(window: BrowserWindow, conversationId: string, page: Page, reveal = false) {
  if (window.isDestroyed() || getPane(window).pages.get(conversationId) !== page) return
  const web = page.contents.webContents
  if (web.isDestroyed()) return
  const state: DesktopBrowserState = {
    conversationId, url: page.error ? page.url : web.getURL() || page.url, title: page.title, loading: web.isLoadingMainFrame(),
    canGoBack: web.navigationHistory.canGoBack(), canGoForward: web.navigationHistory.canGoForward(),
    error: page.error, reveal,
  }
  window.webContents.send(IPC.DESKTOP_BROWSER_CHANGED, state)
}

export function attachDesktopBrowser(window: BrowserWindow, conversationId: string, contents: WebContentsView, url: string, close: () => void, grantedOrigin?: string, userOwned = false) {
  const pane = getPane(window)
  pane.pages.get(conversationId)?.close()
  const page: Page = { contents, close, url, title: '', grantedOrigin, userOwned }
  pane.pages.set(conversationId, page)
  contents.setVisible(false)
  window.contentView.addChildView(contents)
  shadePage(pane, conversationId, page)
  const web = contents.webContents
  web.on('page-title-updated', (_event, title) => { page.title = title; publish(window, conversationId, page) })
  web.on('did-start-loading', () => { page.error = undefined; publish(window, conversationId, page) })
  web.on('did-stop-loading', () => publish(window, conversationId, page))
  web.on('did-navigate-in-page', () => publish(window, conversationId, page))
  web.on('did-fail-load', (_event, code, error, url, main) => {
    if (!main || code === -3) return
    page.error = error
    page.url = url
    publish(window, conversationId, page)
  })
  publish(window, conversationId, page, true)
  return () => {
    if (pane.pages.get(conversationId) !== page) return
    pane.pages.delete(conversationId)
    if (!window.isDestroyed()) {
      window.contentView.removeChildView(contents)
      window.webContents.send(IPC.DESKTOP_BROWSER_CHANGED, { conversationId, closed: true })
    }
  }
}

function shadePage(pane: Pane, conversationId: string, page: Page) {
  if (page.contents.webContents.isDestroyed()) return
  const bounds = pane.visible === conversationId ? pane.bounds : undefined
  if (bounds) page.contents.setBounds(bounds)
  page.contents.setVisible(Boolean(bounds))
}

export function showDesktopBrowser(window: BrowserWindow, conversationId: string | null, input: DesktopBrowserBounds | null): void {
  const pane = getPane(window)
  const [width, height] = window.getContentSize()
  const finite = input && [input.x, input.y, input.width, input.height].every(Number.isFinite)
  const x = finite ? Math.max(0, Math.min(width, Math.floor(input.x))) : 0
  const y = finite ? Math.max(40, Math.min(height, Math.floor(input.y))) : 40
  const w = finite ? Math.min(width - x, Math.floor(input.width)) : 0
  const h = finite ? Math.min(height - y, Math.floor(input.height)) : 0
  pane.visible = conversationId ?? undefined
  pane.bounds = w > 0 && h > 0 ? { x, y, width: w, height: h } : undefined
  for (const [id, page] of pane.pages) shadePage(pane, id, page)
}

export function desktopBrowserAction(window: BrowserWindow, conversationId: string, action: DesktopBrowserAction) {
  const page = getPane(window).pages.get(conversationId)
  if (!page || page.contents.webContents.isDestroyed()) return
  const web = page.contents.webContents
  if (action === 'close') page.close()
  else if (action === 'back' && web.navigationHistory.canGoBack()) web.navigationHistory.goBack()
  else if (action === 'forward' && web.navigationHistory.canGoForward()) web.navigationHistory.goForward()
  else if (action === 'reload') {
    if (web.getURL()) web.reload()
    else if (page.url) void web.loadURL(desktopBrowserUrl(page.url).href).catch(() => undefined)
  }
}

export function navigateOwnedBrowser(window: BrowserWindow, conversationId: string, url: URL): WebContentsView | undefined {
  const page = getPane(window).pages.get(conversationId)
  if (!page?.userOwned || page.contents.webContents.isDestroyed()) return undefined
  page.grantedOrigin = url.origin
  page.url = url.href
  publish(window, conversationId, page, true)
  return page.contents
}

export function revealDesktopBrowser(window: BrowserWindow, conversationId: string): string | undefined {
  const page = getPane(window).pages.get(conversationId)
  if (!page || page.error || page.contents.webContents.isDestroyed()) return undefined
  const url = page.contents.webContents.getURL() || (page.contents.webContents.isLoadingMainFrame() ? page.url : '')
  if (!url) return undefined
  publish(window, conversationId, page, true)
  return url
}

export function desktopBrowserOrigin(window: BrowserWindow, conversationId: string): string | undefined {
  return getPane(window).pages.get(conversationId)?.grantedOrigin
}
