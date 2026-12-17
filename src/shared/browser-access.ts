export interface HarnessBrowserAccess {
  /** An optional, user-selected local development origin. */
  localhostOrigin?: string
  /** Desktop-only origin explicitly opened by the user. Never read from saved settings. */
  requestedOrigin?: string
}

function isConfiguredLoopback(host: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(host)
}

function isLoopback(host: string): boolean {
  const normalized = host.replace(/\.$/, '')
  return isConfiguredLoopback(normalized) || /^127\.\d+\.\d+\.\d+$/.test(normalized) || /^\[::ffff:7f[0-9a-f]{2}:/.test(normalized) || normalized.endsWith('.localhost')
}

export function parseHarnessBrowserAccess(value: unknown): HarnessBrowserAccess | null {
  if (value === null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid browser access.')
  const origin = (value as HarnessBrowserAccess).localhostOrigin
  if (origin === undefined || origin === '') return {}
  if (typeof origin !== 'string' || origin.length > 2048) throw new Error('Invalid local browser origin.')
  const url = new URL(origin.trim())
  if (!['http:', 'https:'].includes(url.protocol) || !isConfiguredLoopback(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Enter a local origin such as http://localhost:5173 without a path, query or credentials.')
  }
  return { localhostOrigin: url.origin }
}

export function harnessBrowserTarget(raw: string, access: HarnessBrowserAccess): URL {
  const url = new URL(raw)
  const allowed = access.requestedOrigin === url.origin || (isLoopback(url.hostname) ? access.localhostOrigin === url.origin : url.protocol === 'https:')
  if (!allowed || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Use the exact HTTP address provided by the user, an HTTPS page, or a browser origin approved in this conversation.')
  }
  return url
}
