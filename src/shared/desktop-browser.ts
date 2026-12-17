export interface DesktopBrowserState {
  conversationId: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error?: string
  closed?: boolean
  reveal?: boolean
}

export type DesktopBrowserAction = 'back' | 'forward' | 'reload' | 'close'
export type DesktopBrowserBounds = { x: number; y: number; width: number; height: number }

export function desktopBrowserUrl(value: string): URL {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) throw new Error('Enter a web address.')
  const text = value.trim()
  const prefix = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[::1\])(?=[:/]|$)/i.test(text) ? 'http://' : 'https://'
  const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(text) ? text : prefix + text)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /\s/.test(text)) {
    throw new Error('Enter an HTTP or HTTPS address without credentials.')
  }
  return url
}

/** Extract URL evidence only. A model tool call is required to request navigation. */
export function recentUserBrowserUrl(messages: ReadonlyArray<{ role: string; content: string }>): URL | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'user') continue
    const urls = new Map<string, URL>()
    let found = false
    for (const match of message.content.matchAll(/\bhttps?:\/\/(?:\[[\da-f:.%]+\]|[^\s<>"'`（）\[\]{}，。；！？])[^\s<>"'`（）\[\]{}，。；！？]*/giu)) {
      found = true
      try {
        const url = desktopBrowserUrl(match[0].replace(/[,.!;:）)\x60]+$/u, ''))
        urls.set(url.href, url)
      } catch { /* This user message contains no usable address at this position. */ }
    }
    if (found) return urls.size === 1 ? urls.values().next().value : undefined
  }
  return undefined
}
