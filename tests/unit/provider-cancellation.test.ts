import { getEventListeners } from 'node:events'
import OpenAI from 'openai'
import { describe, expect, it, vi } from 'vitest'
import { OpenAIProvider } from '../../src/main/providers/openai'

vi.mock('electron', () => ({ net: {} }))

const params = { model: 'fixture', messages: [{ role: 'user' as const, content: 'Test' }] }
const completed = { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }
function provider(fetch: typeof globalThis.fetch) {
  const result = new OpenAIProvider('fixture', 'Fixture', 'openai', { apiKey: 'fixture' })
  ;(result as any).client = new OpenAI({ apiKey: 'fixture', maxRetries: 0, fetch: fetch as never })
  return result
}

describe('OpenAI request cancellation lifetime', () => {
  it('does not accumulate SDK abort listeners over many nonstreaming and streaming requests', async () => {
    const parent = new AbortController()
    const fetch = vi.fn(async (_url, options) => {
      expect(options.signal.aborted).toBe(false)
      const body = JSON.parse(options.body)
      return body.stream
        ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
        : new Response(JSON.stringify(completed), { headers: { 'content-type': 'application/json' } })
    })
    const client = provider(fetch)
    for (let count = 0; count < 14; count++) {
      expect((await client.chatComplete(params, parent.signal)).content).toBe('ok')
      for await (const _chunk of client.chat(params, parent.signal)) { /* use real SDK stream */ }
      expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0)
    }
    expect(fetch).toHaveBeenCalledTimes(28)
  })

  it('releases its parent listener on request rejection and consumer early return', async () => {
    const parent = new AbortController()
    const client = provider(vi.fn(async () => new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } })))
    await expect(client.chatComplete(params, parent.signal)).rejects.toThrow()
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0)
    const streaming = provider(vi.fn(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: null }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })))
    for await (const _chunk of streaming.chat(params, parent.signal)) { break }
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0)
  })

  it('propagates cancellation to an in-flight SDK request and releases the parent listener', async () => {
    const parent = new AbortController()
    let started!: () => void
    const ready = new Promise<void>(resolve => { started = resolve })
    const client = provider(vi.fn(async (_url, options) => {
      started()
      return new Promise<Response>((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }))
    }))
    const request = client.chatComplete(params, parent.signal)
    const rejected = expect(request).rejects.toThrow()
    await ready
    parent.abort()
    await rejected
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0)
  })
})
