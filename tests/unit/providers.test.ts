import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock electron-store and electron before importing providers
vi.mock('electron-store', () => {
  return {
    default: vi.fn().mockImplementation(() => ({
      get: vi.fn().mockReturnValue([]),
      set: vi.fn(),
      store: {},
    })),
  }
})

vi.mock('electron', () => ({
  app: { getPath: vi.fn().mockReturnValue('/tmp/eva-test') },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
}))

import { ProviderRegistry, createProvider } from '../../src/main/providers'
import { OpenAIProvider } from '../../src/main/providers/openai'
import { resolveOpenCodeRoute } from '../../src/main/providers/opencode'
import { OpenCodeProvider } from '../../src/main/providers/opencode'
import { AnthropicProvider } from '../../src/main/providers/anthropic'
import type { ChatChunk, LLMProviderConfig } from '../../src/shared/types/provider'
import { toOpenAIMessages } from '../../src/main/providers/base-provider'

describe('reasoning request payloads', () => {
  const params = { model: 'deepseek-flash', messages: [{ role: 'user' as const, content: 'Test.' }], maxTokens: 8192, temperature: 0.3 }
  const stream = async function* () { yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] } }
  it.each(['low', 'high', 'max', 'none', 'default'] as const)('maps DeepSeek %s in streaming and nonstreaming requests', async (selection) => {
    const provider = new OpenAIProvider('ds', 'DS', 'deepseek', { apiKey: 'fixture', models: [{ id: 'deepseek-flash', name: 'Flash', reasoningSelection: selection }] })
    const create = vi.fn().mockResolvedValueOnce(stream()).mockResolvedValueOnce({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })
    ;(provider as any).client = { chat: { completions: { create } } }
    for await (const _chunk of provider.chat(params)) { /* capture actual adapter */ }
    await provider.chatComplete(params)
    for (const [body] of create.mock.calls) {
      expect(body.thinking).toEqual(selection === 'default' ? undefined : { type: selection === 'none' ? 'disabled' : 'enabled' })
      expect(body.reasoning_effort).toBe(['default', 'none'].includes(selection) ? undefined : selection)
    }
  })
  it('uses OpenAI effort and the completion budget without temperature or DeepSeek extensions', async () => {
    const provider = new OpenAIProvider('oa', 'OA', 'openai', { apiKey: 'fixture', models: [{ id: 'o3', name: 'o3', reasoningSelection: 'high' }] })
    const create = vi.fn().mockResolvedValue(stream())
    ;(provider as any).client = { chat: { completions: { create } } }
    for await (const _chunk of provider.chat({ ...params, model: 'o3' })) { /* drain */ }
    expect(create.mock.calls[0][0]).toMatchObject({ reasoning_effort: 'high', max_completion_tokens: 8192 })
    expect(create.mock.calls[0][0]).not.toHaveProperty('thinking')
    expect(create.mock.calls[0][0]).not.toHaveProperty('temperature')
    expect(create.mock.calls[0][0]).not.toHaveProperty('max_tokens')
  })
  it('does not silently drop an explicit reasoning level rejected by a custom route', async () => {
    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'fixture', models: [{ id: 'deepseek-flash', name: 'DS', reasoningSelection: 'max' }] })
    const create = vi.fn().mockRejectedValue(Object.assign(new Error('reasoning_effort is unsupported'), { status: 400 }))
    ;(provider as any).client = { chat: { completions: { create } } }
    await expect((async () => { for await (const _chunk of provider.chat(params)) { /* drain */ } })()).rejects.toThrow()
    expect(create).toHaveBeenCalledOnce()
  })
  it('reads supported reasoning levels from model metadata', async () => {
    const provider = new OpenAIProvider('ds', 'DS', 'deepseek', { apiKey: 'fixture' })
    ;(provider as any).client = { models: { list: async () => ({ async *[Symbol.asyncIterator]() { yield { id: 'private-ds', name: 'Private DS', effort: { supported_levels: ['low', 'max', 'garbage'] }, context_window: 1000000, max_output_tokens: 384000, input_modalities: ['text', 'image'] } } }) } }
    expect((await provider.listModels())[0]).toMatchObject({ capabilities: { supportsReasoning: true, supportsVision: true, contextWindowTokens: 1000000, maxOutputTokens: 384000, reasoning: { mode: 'deepseek-thinking', efforts: ['low', 'max'] } } })
  })
  it('reads Anthropic output limits without inventing values for missing metadata', async () => {
    const provider = new AnthropicProvider('a', 'A', { apiKey: 'fixture' })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [
      { id: 'claude-sonnet-4', max_tokens: 64_000 },
      { id: 'other' },
    ] })))
    try {
      const models = await provider.listModels()
      expect(models.find(model => model.id === 'claude-sonnet-4')?.capabilities?.maxOutputTokens).toBe(64_000)
      expect(models.find(model => model.id === 'other')?.capabilities?.maxOutputTokens).toBeUndefined()
    } finally { fetchMock.mockRestore() }
  })
  it.each(['claude-sonnet-4-20250514', 'claude-opus-4-7'])('maps Anthropic %s to its supported thinking mode', async (model) => {
    const provider = new AnthropicProvider('a', 'A', { apiKey: 'fixture', models: [{ id: model, name: model, reasoningSelection: 'high' }] })
    const create = vi.fn().mockResolvedValueOnce({ async *[Symbol.asyncIterator]() {} }).mockResolvedValueOnce({ content: [], usage: { input_tokens: 1, output_tokens: 1 } })
    ;(provider as any).client = { messages: { create } }
    for await (const _chunk of provider.chat({ ...params, model, maxTokens: 4096 })) { /* drain */ }
    await provider.chatComplete({ ...params, model, maxTokens: 4096 })
    for (const [body] of create.mock.calls) {
      if (model.includes('4-7')) expect(body).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'high' } })
      else { expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 3072 }); expect(body).not.toHaveProperty('output_config') }
      expect(body).not.toHaveProperty('temperature')
    }
  })
  it('passes effort through the Responses transport', async () => {
    const provider = new OpenCodeProvider('go', 'Go', { apiKey: 'fixture', models: [{ id: 'gpt-5', name: 'GPT', transport: 'responses', reasoningSelection: 'high' }] })
    const create = vi.fn().mockResolvedValueOnce({ async *[Symbol.asyncIterator]() { yield { type: 'response.completed', response: {} } } }).mockResolvedValueOnce({ output: [], output_text: 'ok' })
    ;(provider as any).client = { responses: { create } }
    for await (const _chunk of provider.chat({ ...params, model: 'gpt-5' })) { /* drain */ }
    await provider.chatComplete({ ...params, model: 'gpt-5' })
    expect(create.mock.calls.every(([body]) => body.reasoning.effort === 'high')).toBe(true)
    expect(create.mock.calls.every(([body]) => !('temperature' in body))).toBe(true)
  })
  it('recreates a connection after changing effort while active runs retain their provider snapshot', () => {
    const registry = new ProviderRegistry()
    registry.register({ id: 'ds', name: 'DS', type: 'deepseek', apiKey: 'fixture', models: [{ id: 'deepseek-flash', name: 'Flash', maxTokens: 128000, supportsTools: true, supportsStreaming: true, capabilities: { source: 'probed', supportsReasoning: false } as any }], defaultModel: 'deepseek-flash', isEnabled: true })
    const previous = registry.get('ds')!
    registry.setReasoningSelection('ds', 'deepseek-flash', 'max')
    expect(registry.get('ds')?.getReasoningSelection?.('deepseek-flash')).toBe('max')
    expect(previous.getReasoningSelection?.('deepseek-flash')).toBe('default')
    expect(registry.getModelCapabilities('ds', 'deepseek-flash')).toMatchObject({ supportsReasoning: true, reasoning: { efforts: ['low', 'high', 'max'] }, reasoningSource: 'inferred' })
  })
})

it('retains malformed native arguments as historical bytes for SDK recovery', () => {
  const messages = toOpenAIMessages([{ role: 'assistant', content: '', toolCalls: [{ id: 'broken', name: 'write', arguments: {}, rawArguments: '{"path":' }] }])
  expect(messages[0].tool_calls[0].function.arguments).toBe('{"path":')
})

describe('ProviderRegistry', () => {
  let registry: ProviderRegistry

  beforeEach(() => {
    registry = new ProviderRegistry()
  })

  const makeConfig = (overrides?: Partial<LLMProviderConfig>): LLMProviderConfig => ({
    id: 'test-provider',
    name: 'Test',
    type: 'openai',
    apiKey: 'test-api-key',
    models: [],
    defaultModel: 'gpt-4o',
    isEnabled: true,
    ...overrides,
  })

  it('should register and retrieve a provider', () => {
    registry.register(makeConfig())
    const provider = registry.get('test-provider')
    expect(provider).toBeDefined()
  })

  it('should return undefined for unregistered provider', () => {
    expect(registry.get('nonexistent')).toBeUndefined()
  })

  it('should list registered provider IDs', () => {
    registry.register(makeConfig({ id: 'p1' }))
    registry.register(makeConfig({ id: 'p2', type: 'anthropic' }))
    const list = registry.list()
    expect(list).toContain('p1')
    expect(list).toContain('p2')
    expect(list.length).toBe(2)
  })

  it('should unregister a provider', () => {
    registry.register(makeConfig({ id: 'to-remove' }))
    expect(registry.get('to-remove')).toBeDefined()
    registry.unregister('to-remove')
    expect(registry.get('to-remove')).toBeUndefined()
  })

  it('should not register disabled providers', () => {
    registry.register(makeConfig({ id: 'disabled', isEnabled: false }))
    expect(registry.get('disabled')).toBeUndefined()
  })

  it('should get default model', () => {
    registry.register(makeConfig({ id: 'with-model', defaultModel: 'gpt-4o-mini' }))
    expect(registry.getDefaultModel('with-model')).toBe('gpt-4o-mini')
  })

  it('registerAll should register multiple configs', () => {
    registry.registerAll([
      makeConfig({ id: 'a' }),
      makeConfig({ id: 'b', type: 'anthropic' }),
    ])
    expect(registry.list()).toEqual(expect.arrayContaining(['a', 'b']))
  })
})

describe('createProvider', () => {
  it('should create OpenAI provider for type=openai', () => {
    const provider = createProvider({
      id: 'oai',
      name: 'OpenAI',
      type: 'openai',
      apiKey: 'test-api-key',
      models: [],
      defaultModel: 'gpt-4o',
      isEnabled: true,
    })
    expect(provider).toBeDefined()
  })

  it('should create OpenAI-compatible provider for type=deepseek', () => {
    const provider = createProvider({
      id: 'ds',
      name: 'DeepSeek',
      type: 'deepseek',
      apiKey: 'ds-test',
      models: [],
      defaultModel: 'deepseek-chat',
      isEnabled: true,
    })
    expect(provider).toBeDefined()
  })

  it('should create Anthropic provider for type=anthropic', () => {
    const provider = createProvider({
      id: 'ant',
      name: 'Anthropic',
      type: 'anthropic',
      apiKey: 'ant-test',
      models: [],
      defaultModel: 'claude-3-sonnet',
      isEnabled: true,
    })
    expect(provider).toBeDefined()
  })

  it('should throw for unknown provider type', () => {
    expect(() =>
      createProvider({
        id: 'x',
        name: 'X',
        type: 'unknown' as any,
        apiKey: 'k',
        models: [],
        defaultModel: '',
        isEnabled: true,
      })
    ).toThrow('Unknown provider type')
  })
})

describe('OpenAIProvider streaming tool calls', () => {
  it('recognizes DeepSeek Reasoner as a reasoning-capable model', () => {
    const provider = new OpenAIProvider('test', 'Test', 'deepseek', { apiKey: 'test-key' })
    expect(provider.supportsReasoning('deepseek-reasoner')).toBe(true)
    expect(provider.supportsReasoning('deepseek-v4-flash-ga-260731')).toBe(true)
    expect(provider.supportsReasoning('deepseek-chat')).toBe(true)
  })

  it('creates the OpenCode multi-transport adapter for an OpenCode URL', () => {
    const provider = createProvider({
      id: 'opencode', name: 'OpenCode Go', type: 'custom', apiKey: 'test-api-key',
      baseUrl: 'https://opencode.ai/zen/go/v1', models: [], defaultModel: 'deepseek-v4-flash', isEnabled: true,
    })
    expect(provider.constructor.name).toBe('OpenCodeProvider')
  })

  it('should expose persisted model capability profiles without re-inferring them', () => {
    const checkedAt = Date.now() - 1000
    const registry = new ProviderRegistry()
    registry.register({
      id: 'profiled',
      name: 'Profiled',
      type: 'custom',
      apiKey: 'test-key',
      defaultModel: 'gateway-model',
      isEnabled: true,
      models: [{
        id: 'gateway-model',
        name: 'Gateway model',
        maxTokens: 32000,
        supportsTools: true,
        supportsStreaming: true,
        capabilities: {
          providerType: 'custom',
          modelId: 'gateway-model',
          protocol: 'openai-tools',
          supportsTools: true,
          supportsStreaming: true,
          supportsReasoning: false,
          supportsVision: true,
          contextWindowTokens: 32000,
          source: 'probed',
          probeStatus: 'supported',
          checkedAt,
        },
      }],
    })
    expect(registry.getModelCapabilities('profiled', 'gateway-model')).toMatchObject({ source: 'probed', probeStatus: 'supported', supportsVision: true, checkedAt })
  })

  it('recognizes DeepSeek V4 models behind an OpenAI-compatible gateway', () => {
    const provider = new OpenAIProvider('gateway', 'Volcano Coding Plan', 'custom', { apiKey: 'test-key' })
    expect(provider.supportsReasoning('deepseek-v4-flash-ga-260731')).toBe(true)
    expect(provider.supportsReasoning('deepseek-v4-pro')).toBe(true)
    expect(provider.supportsReasoning('gpt-4o')).toBe(false)
  })

  it.each(['reasoning_content', 'reasoning'])('passes the thinking switch and string %s through a custom gateway', async field => {
    async function* responseStream() {
      yield { choices: [{ delta: { [field]: 'plan' }, finish_reason: null }] }
      yield { choices: [{ delta: { [field]: { opaque: 'not display text' } }, finish_reason: null }] }
      yield { choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] }
    }

    const provider = new OpenAIProvider('gateway', 'Volcano Coding Plan', 'custom', { apiKey: 'test-key' })
    const create = vi.fn().mockResolvedValue(responseStream())
    ;(provider as any).client = { chat: { completions: { create } } }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'deepseek-v4-flash-ga-260731',
      messages: [],
      reasoning: { enabled: true, budgetTokens: 1024 },
    })) {
      chunks.push(chunk)
    }

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ thinking: { type: 'enabled' } }), expect.anything())
    expect(chunks.some((chunk) => chunk.reasoningContent === 'plan')).toBe(true)
    expect(chunks.filter(chunk => chunk.reasoningContent)).toHaveLength(1)
  })

  it('sends an explicit disabled thinking switch when reasoning is turned off', async () => {
    async function* responseStream() {
      yield { choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] }
    }

    const provider = new OpenAIProvider('gateway', 'Volcano Coding Plan', 'custom', { apiKey: 'test-key' })
    const create = vi.fn().mockResolvedValue(responseStream())
    ;(provider as any).client = { chat: { completions: { create } } }

    for await (const _chunk of provider.chat({
      model: 'deepseek-v4-flash',
      messages: [],
      reasoning: { enabled: false },
    })) { /* exhaust */ }

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ thinking: { type: 'disabled' } }), expect.anything())
  })

  it('preserves a gateway-specific finish reason instead of dropping it', async () => {
    async function* responseStream() {
      yield { choices: [{ delta: { content: '' }, finish_reason: 'insufficient_system_resource' }] }
    }

    const provider = new OpenAIProvider('gateway', 'Volcano Coding Plan', 'custom', { apiKey: 'test-key' })
    const create = vi.fn().mockResolvedValue(responseStream())
    ;(provider as any).client = { chat: { completions: { create } } }

    const chunks: ChatChunk[] = []
    for await (const chunk of provider.chat({ model: 'deepseek-v4-flash', messages: [] })) {
      chunks.push(chunk)
    }

    expect(chunks).toContainEqual(expect.objectContaining({ finishReason: 'error', rawFinishReason: 'insufficient_system_resource' }))
  })

  it('replays assistant reasoning_content for DeepSeek tool turns', async () => {
    async function* responseStream() {
      yield { choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] }
    }

    const provider = new OpenAIProvider('deepseek', 'DeepSeek', 'deepseek', { apiKey: 'test-key' })
    const create = vi.fn().mockResolvedValue(responseStream())
    ;(provider as any).client = { chat: { completions: { create } } }

    for await (const _chunk of provider.chat({
      model: 'deepseek-v4-flash',
      messages: [{
        role: 'assistant',
        content: '',
        reasoningContent: 'I inspected the requested file.',
        toolCalls: [{ id: 'call_1', name: 'read_file', arguments: { path: 'README.md' } }],
      }, {
        role: 'tool',
        content: 'Observed file contents.',
        toolCallId: 'call_1',
      }, {
        role: 'user',
        content: 'Summarize it.',
      }],
      tools: [],
    })) { /* exhaust */ }

    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      messages: expect.arrayContaining([
        expect.objectContaining({ reasoning_content: 'I inspected the requested file.' }),
      ]),
    }), expect.anything())
  })

  it('emits one complete tool call instead of duplicating streamed arguments', async () => {
    async function* streamToolCall() {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  function: { name: 'write_file', arguments: '{"path":"notes/' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: 'story.md","content":"hello"}' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }
      yield {
        choices: [{ delta: {}, finish_reason: 'tool_calls' }],
      }
    }

    const provider = new OpenAIProvider('test', 'Test', 'openai', { apiKey: 'test-key' })
    ;(provider as any).client = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue(streamToolCall()),
        },
      },
    }

    const chunks = []
    for await (const chunk of provider.chat({ model: 'test-model', messages: [], tools: [] })) {
      chunks.push(chunk)
    }

    expect(chunks.filter(chunk => chunk.requestStatus).map(chunk => chunk.requestStatus?.state)).toEqual(['waiting', 'receiving', 'completed'])
    expect(chunks.filter(chunk => !chunk.requestStatus)).toEqual([
      {
        content: '',
        finishReason: 'tool_calls',
        toolCalls: [
          {
            index: 0,
            id: 'call_1',
            name: 'write_file',
            arguments: '{"path":"notes/story.md","content":"hello"}',
          },
        ],
      },
    ])
  })

  it('executes complete structured tool deltas even when a gateway ends with stop', async () => {
    async function* streamToolCall() {
      yield {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_stop',
              function: { name: 'read_file', arguments: '{"path":"README.md"}' },
            }],
          },
          finish_reason: 'stop',
        }],
      }
    }

    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    ;(provider as any).client = { chat: { completions: { create: vi.fn().mockResolvedValue(streamToolCall()) } } }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'test-model', messages: [],
      tools: [{ name: 'read_file', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }],
    })) chunks.push(chunk)

    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1)).toMatchObject({
      finishReason: 'tool_calls',
      toolCalls: [{ id: 'call_stop', name: 'read_file', arguments: '{"path":"README.md"}' }],
    })
  })

  it('disables rejected optional gateway extensions for later requests', async () => {
    async function* responseStream() {
      yield { choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] }
    }
    const invalidRequest = Object.assign(new Error('unknown parameter: stream_options'), { status: 400 })
    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    const create = vi.fn()
      .mockRejectedValueOnce(invalidRequest)
      .mockResolvedValue(responseStream())
      .mockResolvedValue(responseStream())
    ;(provider as any).client = { chat: { completions: { create } } }

    for await (const _chunk of provider.chat({ model: 'test-model', messages: [] })) {
      // Exhaust the stream.
    }
    for await (const _chunk of provider.chat({ model: 'test-model', messages: [] })) {
      // Exhaust the stream.
    }

    expect(create).toHaveBeenCalledTimes(3)
    expect(create.mock.calls[1][0]).not.toHaveProperty('stream_options')
    expect(create.mock.calls[2][0]).not.toHaveProperty('stream_options')
  })

  it('converts a complete legacy XML command call into the offered structured tool', async () => {
    async function* legacyToolCallStream() {
      yield {
        choices: [{
          delta: {
            content: '<tool_call>\n<function=run_command>\n<parameter=command>powershell -Command "Get-PSDrive C"</parameter>\n</function>\n</tool_call>',
          },
          finish_reason: 'stop',
        }],
      }
    }

    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    ;(provider as any).client = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue(legacyToolCallStream()),
        },
      },
    }

    const tools = [{
      name: 'execute_command',
      description: 'Execute a command.',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command'],
      },
    }]
    const chunks = []
    for await (const chunk of provider.chat({ model: 'test-model', messages: [], tools })) {
      chunks.push(chunk)
    }

    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1)).toMatchObject({
      content: '',
      finishReason: 'tool_calls',
      toolCalls: [{
        index: 0,
        name: 'execute_command',
        arguments: '{"command":"powershell -Command \\"Get-PSDrive C\\""}',
      }],
    })
  })

  it('does not promote legacy text envelopes into executable calls for native backends', async () => {
    async function* legacyStream() {
      yield { choices: [{ delta: { content: '<tool_call><function=run_command><parameter=command>Get-Date</parameter></function></tool_call>' }, finish_reason: 'stop' }] }
    }
    const provider = new OpenAIProvider('native-gateway', 'Native gateway', 'custom', { apiKey: 'test-key' })
    const create = vi.fn().mockResolvedValue(legacyStream())
    ;(provider as any).client = { chat: { completions: { create } } }
    const chunks = []
    for await (const chunk of provider.chat({ model: 'test-model', messages: [], nativeToolCallsOnly: true,
      tools: [{ name: 'execute_command', description: '', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }],
    })) chunks.push(chunk)
    expect(chunks.some((chunk) => chunk.toolCalls?.length)).toBe(false)
    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1).toolCallParseFailure).toContain('requires structured')
    expect(create.mock.calls[0][0]).not.toHaveProperty('nativeToolCallsOnly')
  })

  it('converts the direct XML tool dialect and discards its premature prose', async () => {
    async function* directLegacyToolCallStream() {
      yield {
        choices: [{
          delta: {
            content: '<execute_command><command>Get-PSDrive C</command></execute_command>\nYour C drive has plenty of space.',
          },
          finish_reason: 'stop',
        }],
      }
    }

    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    ;(provider as any).client = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue(directLegacyToolCallStream()),
        },
      },
    }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'test-model',
      messages: [],
      tools: [{
        name: 'execute_command',
        description: 'Execute a command.',
        parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
      }],
    })) {
      chunks.push(chunk)
    }

    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1)).toMatchObject({
      finishReason: 'tool_calls',
      toolCalls: [{ name: 'execute_command', arguments: '{"command":"Get-PSDrive C"}' }],
    })
  })

  it('converts DSML tool markup from a compatible gateway into a structured command call', async () => {
    async function* dsmlToolCallStream() {
      yield {
        choices: [{
          delta: {
            content: '继续。刚才终端输出太乱了，我换一种方式。\n<｜DSML｜tool_calls><｜DSML｜invoke name="execute_command"><｜DSML｜parameter name="command" string="true">netstat -ano | findstr "LISTENING"</｜DSML｜parameter><｜DSML｜parameter name="timeout" string="false">30000</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>',
          },
          finish_reason: 'stop',
        }],
      }
    }

    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    ;(provider as any).client = {
      chat: { completions: { create: vi.fn().mockResolvedValue(dsmlToolCallStream()) } },
    }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'test-model',
      messages: [],
      tools: [{
        name: 'execute_command',
        description: 'Execute a command.',
        parameters: {
          type: 'object',
          properties: { command: { type: 'string' }, timeout: { type: 'number' } },
          required: ['command'],
        },
      }],
    })) chunks.push(chunk)

    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1)).toMatchObject({
      finishReason: 'tool_calls',
      textToolCallEnvelope: true,
      toolCalls: [{ name: 'execute_command', arguments: '{"command":"netstat -ano | findstr \\"LISTENING\\"","timeout":30000}' }],
    })
  })

  it('converts DeepSeek DSML file reads into structured calls with Eva parameter names', async () => {
    async function* dsmlToolCallStream() {
      yield {
        choices: [{
          delta: {
            content: '< | | DSML | | tool_calls>< | | DSML | | invoke name="read_file">< | | DSML | | parameter name="path" string="true">src/main/ProjectTaskInfoDomainService.java< / | | DSML | | parameter>< | | DSML | | parameter name="lineStart" string="false">1< / | | DSML | | parameter>< | | DSML | | parameter name="lineEnd" string="false">120< / | | DSML | | parameter>< / | | DSML | | invoke>< | | DSML | | invoke name="read_file">< | | DSML | | parameter name="path" string="true">src/main/README.md< / | | DSML | | parameter>< / | | DSML | | invoke>< / | | DSML | | tool_calls>',
          },
          finish_reason: 'stop',
        }],
      }
    }

    const provider = new OpenAIProvider('deepseek', 'DeepSeek', 'deepseek', { apiKey: 'test-key' })
    ;(provider as any).client = { chat: { completions: { create: vi.fn().mockResolvedValue(dsmlToolCallStream()) } } }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'deepseek-v4-flash',
      messages: [],
      tools: [{ name: 'read_file', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string' }, startLine: { type: 'number' }, endLine: { type: 'number' } }, required: ['path'] } }],
    })) chunks.push(chunk)

    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1)).toMatchObject({
      content: '',
      finishReason: 'tool_calls',
      textToolCallEnvelope: true,
      toolCalls: [
        { name: 'read_file', arguments: '{"path":"src/main/ProjectTaskInfoDomainService.java","startLine":1,"endLine":120}' },
        { name: 'read_file', arguments: '{"path":"src/main/README.md"}' },
      ],
    })
  })

  it('converts DSML markers with single spaced pipes', async () => {
    async function* dsmlToolCallStream() {
      yield {
        choices: [{
          delta: {
            content: '< | DSML | tool_calls>< | DSML | invoke name="spreadsheet">< | DSML | parameter name="action" string="true">inspect< / | DSML | parameter>< | DSML | parameter name="path" string="true">workbook.xlsx< / | DSML | parameter>< / | DSML | invoke>< / | DSML | tool_calls>',
          },
          finish_reason: 'stop',
        }],
      }
    }

    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    ;(provider as any).client = { chat: { completions: { create: vi.fn().mockResolvedValue(dsmlToolCallStream()) } } }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'test-model',
      messages: [],
      tools: [{ name: 'spreadsheet', description: 'Workbook tool.', parameters: { type: 'object', properties: { action: { type: 'string' }, path: { type: 'string' } }, required: ['action', 'path'] } }],
    })) chunks.push(chunk)

    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1)).toMatchObject({
      finishReason: 'tool_calls',
      textToolCallEnvelope: true,
      toolCalls: [{ name: 'spreadsheet', arguments: '{"action":"inspect","path":"workbook.xlsx"}' }],
    })
  })

  it('parses complete DSML invokes when a gateway omits only the outer closing tag', async () => {
    async function* dsmlToolCallStream() {
      yield {
        choices: [{
          delta: {
            content: '< | DSML | tool_calls>< | DSML | invoke name="web_search">< | DSML | parameter name="query" string="true">OpenRouter pricing< / | DSML | parameter>< / | DSML | invoke>',
          },
          finish_reason: 'stop',
        }],
      }
    }

    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    ;(provider as any).client = { chat: { completions: { create: vi.fn().mockResolvedValue(dsmlToolCallStream()) } } }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'test-model',
      messages: [],
      tools: [{ name: 'web_search', description: 'Search the web.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }],
    })) chunks.push(chunk)

    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1)).toMatchObject({
      finishReason: 'tool_calls',
      textToolCallEnvelope: true,
      toolCalls: [{ name: 'web_search', arguments: '{"query":"OpenRouter pricing"}' }],
    })
  })

  it('accepts relay aliases and XML-escaped DSML arguments', async () => {
    async function* responseStream() {
      yield { choices: [{ delta: { content: 'I will inspect the file. < | DSML | toolcalls>< | DSML | invoke name="read_file">< | DSML | parameter name="path" string="true">reports/a&amp;b.xlsx< / | DSML | parameter>< / | DSML | invoke>' }, finish_reason: 'stop' }] }
    }
    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    ;(provider as any).client = { chat: { completions: { create: vi.fn().mockResolvedValue(responseStream()) } } }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'deepseek-v4-flash',
      messages: [],
      tools: [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }],
    })) chunks.push(chunk)

    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1)?.toolCalls?.[0]).toMatchObject({ name: 'read_file', arguments: JSON.stringify({ path: 'reports/a&b.xlsx' }) })
  })

  it('marks malformed DSML as a retryable parse failure instead of a final answer', async () => {
    async function* malformedDsmlStream() {
      yield {
        choices: [{
          delta: { content: '<｜DSML｜tool_calls><｜DSML｜invoke name="execute_command">' },
          finish_reason: 'stop',
        }],
      }
    }

    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    ;(provider as any).client = {
      chat: { completions: { create: vi.fn().mockResolvedValue(malformedDsmlStream()) } },
    }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'test-model',
      messages: [],
      tools: [{ name: 'execute_command', description: 'Execute a command.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }],
    })) chunks.push(chunk)

    expect(chunks.filter(chunk => !chunk.requestStatus).at(-1)).toMatchObject({ toolCallParseFailure: expect.any(String) })
  })

  it('does not convert legacy XML when it contains ordinary prose or an unavailable tool', async () => {
    async function* malformedLegacyStream() {
      yield {
        choices: [{
          delta: { content: 'I will check it now.\n<tool_call><function=run_command><parameter=command>Get-PSDrive C</parameter></function></tool_call>' },
          finish_reason: 'stop',
        }],
      }
    }

    const provider = new OpenAIProvider('gateway', 'Gateway', 'custom', { apiKey: 'test-key' })
    ;(provider as any).client = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue(malformedLegacyStream()),
        },
      },
    }

    const chunks = []
    for await (const chunk of provider.chat({
      model: 'test-model',
      messages: [],
      tools: [{ name: 'list_directory', description: 'List files.', parameters: { type: 'object' } }],
    })) {
      chunks.push(chunk)
    }

    expect(chunks.some((chunk) => chunk.toolCalls)).toBe(false)
  })

  it('preserves a non-streaming length stop reason for callers that must reject partial artifacts', async () => {
    const provider = new OpenAIProvider('test', 'Test', 'openai', { apiKey: 'test-key' })
    ;(provider as any).client = {
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [{
              finish_reason: 'length',
              message: { content: 'partial document' },
            }],
          }),
        },
      },
    }

    const result = await provider.chatComplete({ model: 'test-model', messages: [] })

    expect(result).toMatchObject({ content: 'partial document', finishReason: 'length' })
  })
})

describe('OpenCode transport routing', () => {
  it('uses the model-native API family and lets explicit configuration win', () => {
    expect(resolveOpenCodeRoute('deepseek-v4-flash')).toBe('chat-completions')
    expect(resolveOpenCodeRoute('minimax-m3')).toBe('anthropic-messages')
    expect(resolveOpenCodeRoute('gpt-5.2-codex')).toBe('responses')
    expect(resolveOpenCodeRoute('gpt-5.2-codex', [{ id: 'gpt-5.2-codex', name: 'GPT', transport: 'chat-completions' }])).toBe('chat-completions')
  })
})


describe('automatic output limits', () => {
  it.each(['custom', 'openai'] as const)('omits output limits from real %s SDK requests while keeping explicit reasoning', async type => {
    const model = type === 'custom' ? 'deepseek-flash' : 'gpt-5'
    const provider = new OpenAIProvider('auto', 'Auto', type, { apiKey: 'fixture', models: [{ id: model, name: model, reasoningSelection: 'high' }] })
    const bodies: any[] = []
    ;(provider as any).client.fetch = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      return body.stream ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
        : new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } })
    })
    const params = { model, messages: [{ role: 'user' as const, content: 'Continue.' }] }
    for await (const _chunk of provider.chat(params)) { /* inspect the actual serialized payload below */ }
    await provider.chatComplete(params)
    expect(bodies).toHaveLength(2)
    for (const body of bodies) {
      expect(body).not.toHaveProperty('max_tokens')
      expect(body).not.toHaveProperty('max_completion_tokens')
      expect(body.reasoning_effort).toBe('high')
    }
  })
  it('omits the Responses limit in auto mode and preserves an explicit budget', async () => {
    const provider = new OpenCodeProvider('auto', 'Auto', { apiKey: 'fixture', models: [{ id: 'gpt-5', name: 'GPT', transport: 'responses' }] })
    const create = vi.fn().mockResolvedValue({ output: [], output_text: 'ok', status: 'completed' })
    ;(provider as any).client = { responses: { create } }
    const params = { model: 'gpt-5', messages: [] }
    await provider.chatComplete(params)
    await provider.chatComplete({ ...params, maxTokens: 60_000 })
    expect(create.mock.calls[0][0]).not.toHaveProperty('max_output_tokens')
    expect(create.mock.calls[1][0].max_output_tokens).toBe(60_000)
  })
  it.each(['max_tokens', 'max_output_tokens'])('discovers the required Messages limit from %s once instead of inserting 4096', async field => {
    const provider = new AnthropicProvider('auto', 'Auto', { apiKey: 'fixture' })
    const create = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
    ;(provider as any).client = { messages: { create } }
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 'claude-model', [field]: 96_000 }] })))
    try {
      await provider.chatComplete({ model: 'claude-model', messages: [] })
      await provider.chatComplete({ model: 'claude-model', messages: [] })
      expect(fetch).toHaveBeenCalledOnce()
      expect(create.mock.calls.every(([body]) => body.max_tokens === 96_000)).toBe(true)
    } finally { fetch.mockRestore() }
  })
  it('explains missing required Messages metadata and still accepts explicit budgets', async () => {
    const provider = new AnthropicProvider('auto', 'Auto', { apiKey: 'fixture' })
    const create = vi.fn().mockResolvedValue({ content: [], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
    ;(provider as any).client = { messages: { create } }
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ data: [{ id: 'claude-model' }] })))
    try {
      await expect(provider.chatComplete({ model: 'claude-model', messages: [] })).rejects.toThrow('明确填写输出预算')
      expect(create).not.toHaveBeenCalled()
      await provider.chatComplete({ model: 'claude-model', messages: [], maxTokens: 28_000 })
      expect(create.mock.calls[0][0].max_tokens).toBe(28_000)
    } finally { fetch.mockRestore() }
  })
})
