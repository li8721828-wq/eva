import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEventListeners } from 'node:events'
import { ProviderRequest, requestStream, MODEL_FIRST_RESPONSE_TIMEOUT_MS, MODEL_STREAM_IDLE_TIMEOUT_MS, MODEL_COMPLETE_TIMEOUT_MS } from '../../src/main/providers/request-lifecycle'
import { NetworkError, withRetry, classifyError } from '../../src/main/providers/errors'
import { OpenAIProvider } from '../../src/main/providers/openai'
import { AnthropicProvider } from '../../src/main/providers/anthropic'
import { OpenCodeProvider } from '../../src/main/providers/opencode'

vi.mock('electron', () => ({ net: { fetch: vi.fn() } }))
const params = { model: 'fixture', messages: [] }
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('bounded model requests', () => {
  it.each(['openai', 'anthropic', 'responses'])('ends a %s request whose SDK never resolves', async type => {
    const parent = new AbortController()
    const provider = type === 'openai' ? new OpenAIProvider('test', 'Test', 'custom', { apiKey: 'fixture' })
      : type === 'anthropic' ? new AnthropicProvider('test', 'Test', { apiKey: 'fixture', models: [{ id: 'fixture', name: 'Fixture', capabilities: { maxOutputTokens: 64_000 } as any }] })
        : new OpenCodeProvider('test', 'Test', { apiKey: 'fixture', models: [{ id: 'fixture', name: 'Fixture', transport: 'responses' }] })
    const create = vi.fn(() => new Promise<never>(() => {}))
    expect((provider as any).client.maxRetries).toBe(0)
    ;(provider as any).client = { chat: { completions: { create } }, messages: { create }, responses: { create } }
    const iterator = provider.chat(params, parent.signal)[Symbol.asyncIterator]()
    expect((await iterator.next()).value?.requestStatus?.state).toBe('waiting')
    const pending = iterator.next()
    const failed = expect(pending).rejects.toThrow('3 分钟')
    await vi.advanceTimersByTimeAsync(MODEL_FIRST_RESPONSE_TIMEOUT_MS)
    await failed
    expect(create).toHaveBeenCalledOnce()
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops a real SDK SSE stream after headers arrive without data', async () => {
    const provider = new OpenAIProvider('test', 'Test', 'custom', { apiKey: 'fixture' })
    const sdk = (provider as any).client
    sdk.fetch = vi.fn(async (_url, init) => new Response(new ReadableStream({ start(controller) {
      init.signal.addEventListener('abort', () => controller.error(new DOMException('Stopped', 'AbortError')), { once: true })
    } }), { headers: { 'content-type': 'text/event-stream' } }))
    const iterator = provider.chat(params)[Symbol.asyncIterator]()
    await iterator.next()
    const next = iterator.next(), failed = expect(next).rejects.toThrow('3 分钟')
    await vi.advanceTimersByTimeAsync(MODEL_FIRST_RESPONSE_TIMEOUT_MS)
    await failed
    expect(sdk.fetch).toHaveBeenCalledOnce()
  })

  it('resets the idle clock on real chunks, then rejects a stalled stream without replay', async () => {
    const request = new ProviderRequest('fixture')
    let release!: (value: IteratorResult<string>) => void
    let reads = 0
    const source = { [Symbol.asyncIterator]() { return { next: () => {
      reads++
      return reads === 1 ? Promise.resolve({ value: 'first', done: false as const })
        : new Promise<IteratorResult<string>>(resolve => { release = resolve })
    } } } }
    const iterator = request.read(source)
    expect((await iterator.next()).value).toBe('first')
    const second = iterator.next()
    await vi.advanceTimersByTimeAsync(MODEL_STREAM_IDLE_TIMEOUT_MS - 1)
    release({ value: 'second', done: false })
    expect((await second).value).toBe('second')
    const failed = expect(iterator.next()).rejects.toThrow('连续 2 分钟')
    await vi.advanceTimersByTimeAsync(MODEL_STREAM_IDLE_TIMEOUT_MS)
    await failed
    expect(reads).toBe(3)
    request.dispose()
  })

  it('bounds a complete request independently from streaming deadlines', async () => {
    const request = new ProviderRequest('fixture', undefined, false)
    const failed = expect(request.wait(() => new Promise(() => {}))).rejects.toThrow('5 分钟')
    await vi.advanceTimersByTimeAsync(MODEL_COMPLETE_TIMEOUT_MS)
    await failed
    request.dispose()
  })

  it('does not let empty transport headers reset the first-response deadline', async () => {
    const request = new ProviderRequest('fixture')
    const source = { async *[Symbol.asyncIterator]() { yield 'header'; await new Promise(() => {}) } }
    const iterator = request.read(source, value => value !== 'header')
    await iterator.next()
    const failed = expect(iterator.next()).rejects.toThrow('3 分钟')
    await vi.advanceTimersByTimeAsync(MODEL_FIRST_RESPONSE_TIMEOUT_MS)
    await failed
    request.dispose()
  })

  it('retains the actual stream error after partial output without adapter replay', async () => {
    const fault = new NetworkError('connection closed after output', 'fixture')
    const source = { async *[Symbol.asyncIterator]() { yield { content: 'partial' }; throw fault } }
    const iterator = requestStream('fixture', params, undefined, request => request.read(source))
    expect((await iterator.next()).value?.requestStatus?.state).toBe('waiting')
    expect((await iterator.next()).value?.requestStatus?.state).toBe('receiving')
    expect((await iterator.next()).value?.content).toBe('partial')
    await expect(iterator.next()).rejects.toBe(fault)
  })

  it('limits real SDK HTTP retries to the selected owner', async () => {
    const provider = new OpenAIProvider('test', 'Test', 'custom', { apiKey: 'fixture' })
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Service unavailable' } }), { status: 503, headers: { 'content-type': 'application/json' } }))
    ;(provider as any).client.fetch = fetch
    const run = async (native: boolean) => { for await (const _chunk of provider.chat({ ...params, ...(native ? { retryOwner: 'engine' as const } : {}) })) { /* drain host status */ } }
    const failed = expect(run(false)).rejects.toMatchObject({ status: 503, code: 'server_error' })
    await vi.advanceTimersByTimeAsync(4000)
    await failed
    expect(fetch).toHaveBeenCalledTimes(3)
    fetch.mockClear()
    await expect(run(true)).rejects.toMatchObject({ status: 503 })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('cancels a retry delay immediately, with no subsequent request', async () => {
    const parent = new AbortController(), attempts = vi.fn(async () => { throw new NetworkError('offline', 'fixture') })
    const retries = vi.fn()
    const run = withRetry(attempts, 'fixture', { signal: parent.signal, onRetry: retries, baseDelayMs: 30_000 })
    const failed = expect(run).rejects.toThrow('User stopped')
    await vi.advanceTimersByTimeAsync(0)
    expect(retries).toHaveBeenCalledWith(expect.objectContaining({ attempt: 1, maxRetries: 2 }))
    parent.abort(new Error('User stopped'))
    await failed
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempts).toHaveBeenCalledOnce()
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0)
  })

  it('surfaces retry waits before any model data and delegates native recovery to one owner', async () => {
    let tries = 0
    const stream = requestStream('fixture', params, undefined, async function* (request) {
      await request.retry(async () => { if (++tries === 1) throw new NetworkError('offline', 'fixture'); return true }, params)
      yield { content: 'answer' }
    })
    expect((await stream.next()).value?.requestStatus?.state).toBe('waiting')
    expect((await stream.next()).value?.requestStatus).toMatchObject({ state: 'retrying', attempt: 1, maxRetries: 2 })
    const next = stream.next()
    await vi.advanceTimersByTimeAsync(1000)
    expect((await next).value?.requestStatus?.state).toBe('waiting')
    expect((await stream.next()).value?.requestStatus?.state).toBe('receiving')
    expect((await stream.next()).value?.content).toBe('answer')
    await stream.return(undefined)
    const request = new ProviderRequest('fixture'), call = vi.fn(async () => { throw new NetworkError('offline', 'fixture') })
    await expect(request.retry(call, { ...params, retryOwner: 'engine' })).rejects.toThrow('offline')
    expect(call).toHaveBeenCalledOnce()
    request.dispose()
  })

  it('preserves transient HTTP failures after disabling SDK retry multiplication', () => {
    expect(classifyError(Object.assign(new Error('Service unavailable'), { status: 503 }), 'fixture')).toMatchObject({ code: 'server_error', retryable: true, status: 503 })
    expect(classifyError(Object.assign(new Error('Request timeout'), { status: 408 }), 'fixture')).toMatchObject({ code: 'timeout', retryable: true })
  })
})
