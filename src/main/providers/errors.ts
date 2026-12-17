export class ProviderError extends Error {
  /** HTTP status of the provider response, when the failure produced one. */
  status?: number
  constructor(
    message: string,
    public readonly code:
      | 'auth_failed'
      | 'rate_limited'
      | 'timeout'
      | 'network'
      | 'server_error'
      | 'invalid_request'
      | 'model_not_found'
      | 'unknown',
    public readonly providerId: string,
    public readonly retryable: boolean = false
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

export class AuthenticationError extends ProviderError {
  constructor(message: string, providerId: string) {
    super(message, 'auth_failed', providerId, false)
    this.name = 'AuthenticationError'
  }
}

export class RateLimitError extends ProviderError {
  constructor(
    message: string,
    providerId: string,
    public readonly retryAfterMs?: number
  ) {
    super(message, 'rate_limited', providerId, true)
    this.name = 'RateLimitError'
  }
}

export class TimeoutError extends ProviderError {
  constructor(message: string, providerId: string) {
    super(message, 'timeout', providerId, true)
    this.name = 'TimeoutError'
  }
}

export class NetworkError extends ProviderError {
  constructor(message: string, providerId: string) {
    super(message, 'network', providerId, true)
    this.name = 'NetworkError'
  }
}

export class ModelNotFoundError extends ProviderError {
  constructor(message: string, providerId: string) {
    super(message, 'model_not_found', providerId, false)
    this.name = 'ModelNotFoundError'
  }
}

export class InvalidRequestError extends ProviderError {
  constructor(message: string, providerId: string) {
    super(message, 'invalid_request', providerId, false)
    this.name = 'InvalidRequestError'
  }
}

/** Read the HTTP status from provider SDK errors that expose it under either name. */
function readHttpStatus(err: unknown): number | undefined {
  const candidate = (err as { status?: unknown; statusCode?: unknown })?.status
    ?? (err as { statusCode?: unknown })?.statusCode
  const parsed = typeof candidate === 'number'
    ? candidate
    : typeof candidate === 'string' ? Number.parseInt(candidate, 10) : Number.NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Classify an unknown error into a ProviderError based on common patterns.
 * The response status is preserved so request diagnostics can report the exact
 * provider answer instead of an opaque `status=none`.
 */
export function classifyError(err: unknown, providerId: string): ProviderError {
  if (err instanceof ProviderError) return err

  const classified = classifyErrorCode(err, providerId)
  const status = readHttpStatus(err)
  if (status !== undefined) classified.status = status
  return classified
}

function classifyErrorCode(err: unknown, providerId: string): ProviderError {
  const message = err instanceof Error ? err.message : String(err)
  const cause = (err as { cause?: unknown })?.cause
  const causeMessage = cause instanceof Error ? cause.message : cause ? String(cause) : ''
  const status = readHttpStatus(err)
  const lowerMsg = `${message} ${causeMessage}`.toLowerCase()

  if (status !== undefined && status >= 500) return new ProviderError(message, 'server_error', providerId, true)
  if (status === 408) return new TimeoutError(message, providerId)

  if (status === 401 || status === 403 || lowerMsg.includes('auth') || lowerMsg.includes('api key')) {
    return new AuthenticationError(message, providerId)
  }
  if (status === 429 || lowerMsg.includes('rate limit') || lowerMsg.includes('too many')) {
    const retryAfter = (err as any)?.headers?.['retry-after']
    const retryMs = retryAfter ? parseInt(retryAfter, 10) * 1000 : undefined
    return new RateLimitError(message, providerId, retryMs)
  }
  if (status === 404 && lowerMsg.includes('model')) {
    return new ModelNotFoundError(message, providerId)
  }
  if (status === 400 || lowerMsg.includes('invalid')) {
    return new InvalidRequestError(message, providerId)
  }
  if (
    lowerMsg.includes('timeout') ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('econnaborted')
  ) {
    return new TimeoutError(message, providerId)
  }
  if (
    lowerMsg.includes('network') ||
    lowerMsg.includes('econnrefused') ||
    lowerMsg.includes('econnreset') ||
    lowerMsg.includes('enotfound') ||
    lowerMsg.includes('err_connection_closed') ||
    lowerMsg.includes('err_connection_reset') ||
    lowerMsg.includes('connection closed') ||
    lowerMsg.includes('connection reset') ||
    lowerMsg.includes('socket hang up') ||
    lowerMsg.includes('fetch failed')
  ) {
    if (lowerMsg.includes('enotfound')) {
      return new NetworkError(
        `Cannot resolve the provider host. Check DNS or proxy settings. ${causeMessage || message}`,
        providerId
      )
    }
    if (lowerMsg.includes('err_connection_closed') || lowerMsg.includes('connection closed')) {
      return new NetworkError(
        `The provider closed the connection before returning a response. This usually means the gateway, proxy, or model route rejected the request; verify the endpoint, model ID, and tool/reasoning compatibility. ${causeMessage || message}`,
        providerId
      )
    }
    if (lowerMsg.includes('econnrefused')) {
      return new NetworkError(
        `The provider endpoint refused the connection. Check that the base URL is reachable and that the configured proxy is running. ${causeMessage || message}`,
        providerId
      )
    }
    return new NetworkError(causeMessage || message, providerId)
  }

  return new ProviderError(message, 'unknown', providerId, false)
}

/**
 * Retry options for withRetry wrapper.
 */
export interface RetryOptions {
  maxRetries: number
  baseDelayMs: number
  maxDelayMs: number
  signal?: AbortSignal
  onRetry?: (retry: { attempt: number; maxRetries: number; delayMs: number; code: string }) => void
}

const DEFAULT_RETRY_OPTIONS: RetryOptions = {
  maxRetries: 2,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return }
    const finish = () => { signal?.removeEventListener('abort', abort); resolve() }
    const timer = setTimeout(finish, ms)
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason) }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

/**
 * Execute an async function with exponential backoff retry.
 * Retries on retryable ProviderErrors (timeout, rate_limit, network).
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  providerId: string,
  options: Partial<RetryOptions> = {}
): Promise<T> {
  const opts = { ...DEFAULT_RETRY_OPTIONS, ...options }

  let lastError: unknown
  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    opts.signal?.throwIfAborted()
    try {
      return await fn()
    } catch (err) {
      opts.signal?.throwIfAborted()
      lastError = err
      const providerErr = classifyError(err, providerId)

      if (!providerErr.retryable || attempt === opts.maxRetries) {
        throw providerErr
      }

      // Calculate delay with exponential backoff
      let delay: number
      if (providerErr instanceof RateLimitError && providerErr.retryAfterMs) {
        delay = Math.min(providerErr.retryAfterMs, opts.maxDelayMs)
      } else {
        delay = Math.min(opts.baseDelayMs * Math.pow(2, attempt), opts.maxDelayMs)
      }

      opts.onRetry?.({ attempt: attempt + 1, maxRetries: opts.maxRetries, delayMs: delay, code: providerErr.code })
      await sleep(delay, opts.signal)
    }
  }

  throw classifyError(lastError, providerId)
}
