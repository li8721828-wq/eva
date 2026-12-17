import type { ChatChunk, ChatParams, ProviderRequestStatus } from '../../shared/types/provider'
import { TimeoutError, withRetry } from './errors'

export const MODEL_FIRST_RESPONSE_TIMEOUT_MS = 180_000
export const MODEL_STREAM_IDLE_TIMEOUT_MS = 120_000
export const MODEL_COMPLETE_TIMEOUT_MS = 300_000

/** A request-local deadline also interrupts SDKs or iterators which ignore cancellation. */
export class ProviderRequest {
  readonly controller = new AbortController()
  readonly signal = this.controller.signal
  private timer?: ReturnType<typeof setTimeout>
  private received = false
  private readonly abortParent = () => this.controller.abort(this.parent?.reason)
  constructor(private readonly providerId: string, private readonly parent?: AbortSignal, streaming = true,
    private readonly onRetry?: (status: ProviderRequestStatus) => void) {
    if (parent?.aborted) this.abortParent()
    else parent?.addEventListener('abort', this.abortParent, { once: true })
    this.deadline(streaming ? MODEL_FIRST_RESPONSE_TIMEOUT_MS : MODEL_COMPLETE_TIMEOUT_MS,
      streaming ? '模型在 3 分钟内没有返回首个响应。' : '模型请求超过 5 分钟仍未完成。')
  }
  private deadline(ms: number, message: string) {
    clearTimeout(this.timer)
    if (!this.signal.aborted) this.timer = setTimeout(() => this.controller.abort(new TimeoutError(message, this.providerId)), ms)
  }
  async wait<T>(operation: () => PromiseLike<T>): Promise<T> {
    this.signal.throwIfAborted()
    let abort!: () => void
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(this.signal.reason)
      this.signal.addEventListener('abort', abort, { once: true })
    })
    try { return await Promise.race([Promise.resolve().then(() => { this.signal.throwIfAborted(); return operation() }), cancelled]) }
    catch (error) { this.signal.throwIfAborted(); throw error }
    finally { this.signal.removeEventListener('abort', abort) }
  }
  retry<T>(operation: () => PromiseLike<T>, params: ChatParams): Promise<T> {
    let attempts = 0
    return this.wait(() => withRetry(() => {
      if (attempts++ > 0) this.onRetry?.({ state: 'waiting', at: Date.now(), attempt: attempts - 1, maxRetries: 2 })
      return this.wait(operation)
    }, this.providerId, {
      signal: this.signal, maxRetries: params.retryOwner === 'engine' ? 0 : 2,
      onRetry: retry => this.onRetry?.({ state: 'retrying', at: Date.now(), ...retry, retryAt: Date.now() + retry.delayMs }),
    }))
  }
  async *read<T>(source: AsyncIterable<T>, hasProgress: (value: T) => boolean = () => true): AsyncGenerator<T> {
    const iterator = source[Symbol.asyncIterator]()
    let done = false
    let failure: unknown
    try {
      while (true) {
        const next = await this.wait(() => iterator.next())
        if (next.done) { done = true; return }
        if (hasProgress(next.value)) {
          if (!this.received) { this.received = true; this.onRetry?.({ state: 'receiving', at: Date.now() }) }
          this.deadline(MODEL_STREAM_IDLE_TIMEOUT_MS, '模型流式响应连续 2 分钟没有返回新数据。已停止等待，已有内容和工具结果保留。')
        }
        yield next.value
      }
    } catch (error) { failure = error; throw error }
    finally {
      if (!done) {
        this.controller.abort(failure ?? new DOMException('Request stream closed', 'AbortError'))
        // Do not let an uncooperative iterator prevent the Stop button from settling.
        void iterator.return?.().catch(() => undefined)
      }
    }
  }
  dispose() {
    clearTimeout(this.timer)
    this.parent?.removeEventListener('abort', this.abortParent)
    this.controller.abort(new DOMException('Request disposed', 'AbortError'))
  }
}

/** Keep one pending SDK read while surfacing retry waits before a stream opens. */
export async function* requestStream(providerId: string, params: ChatParams, parent: AbortSignal | undefined,
  produce: (request: ProviderRequest) => AsyncIterable<ChatChunk>): AsyncGenerator<ChatChunk> {
  const statuses: ProviderRequestStatus[] = []
  let wake: (() => void) | undefined
  let received = false
  const request = new ProviderRequest(providerId, parent, true, status => { if (status.state === 'receiving') received = true; statuses.push(status); wake?.() })
  const iterator = produce(request)[Symbol.asyncIterator]()
  const read = () => request.wait(() => iterator.next()).then(result => ({ result }), error => ({ error }))
  let next: ReturnType<typeof read> | undefined
  try {
    request.signal.throwIfAborted()
    yield { content: '', requestStatus: { state: 'waiting', at: Date.now() } }
    next = read()
    while (true) {
      if (statuses.length) { yield { content: '', requestStatus: statuses.shift()! }; continue }
      const notified = new Promise<undefined>(resolve => { wake = () => resolve(undefined) })
      const settled = await Promise.race([next, notified])
      wake = undefined
      if (!settled) continue
      if ('error' in settled) throw settled.error
      if (settled.result.done) { yield { content: '', requestStatus: { state: 'completed', at: Date.now() } }; return }
      if (!received) { received = true; yield { content: '', requestStatus: { state: 'receiving', at: Date.now() } } }
      yield settled.result.value
      next = read()
    }
  } finally {
    request.dispose()
    void iterator.return?.().catch(() => undefined)
  }
}
