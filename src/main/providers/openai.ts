import OpenAI from 'openai'
import { net } from 'electron'
import type {
  ChatParams,
  ChatChunk,
  ToolDefinition,
  ProviderModelOption,
  ImageGenerationRequest,
  GeneratedImage,
} from '../../shared/types/provider'
import { reasoningCapabilityForModel, reasoningRequest, selectedReasoning, REASONING_EFFORTS } from '../../shared/model-reasoning'
import { inferModelCapabilities, isOutputTokenLimit } from '../../shared/model-capabilities'
import type { LLMProvider, ProviderCreateOptions } from './base-provider'
import { toOpenAITools, toOpenAIMessages } from './base-provider'
import { withRetry, classifyError } from './errors'
import { ProviderRequest, requestStream, MODEL_COMPLETE_TIMEOUT_MS } from './request-lifecycle'
import { getProtocolAdapter } from './protocol-adapters'

const LEGACY_TOOL_NAME_ALIASES: Record<string, string> = {
  // Some OpenAI-compatible gateways return this historical name inside a
  // text/XML envelope instead of the structured `tool_calls` field.
  run_command: 'execute_command',
}

// DeepSeek's DSML examples use lineStart/lineEnd, while Eva's read_file
// schema exposes startLine/endLine. Normalize this known dialect difference
// before validating the call against the actual tool schema.
const LEGACY_TOOL_ARGUMENT_ALIASES: Record<string, Record<string, string>> = {
  read_file: {
    lineStart: 'startLine',
    lineEnd: 'endLine',
  },
}

type LegacyTextToolCall = {
  id: string
  name: string
  arguments: Record<string, unknown>
}

const IMAGE_GENERATION_TIMEOUT_MS = 120_000

/** Identify the actual image format instead of trusting the response headers. */
function detectImageMediaType(buffer: Buffer): GeneratedImage['mediaType'] | undefined {
  if (buffer.length >= 8 && buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png'
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return undefined
}

function summarizeProviderError(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  return collapsed.length > 400 ? `${collapsed.slice(0, 400)}…` : collapsed
}

/**
 * Parses the narrow XML tool envelope emitted by a few compatible gateways.
 * It intentionally accepts only a response consisting entirely of valid,
 * currently offered tools so ordinary model prose can never become a tool call.
 */
function createLegacyTextToolCall(
  requestedName: string,
  parameters: Array<[string, string]>,
  tools: ToolDefinition[],
  index: number,
): LegacyTextToolCall | undefined {
  const name = LEGACY_TOOL_NAME_ALIASES[requestedName] || requestedName
  const tool = tools.find((candidate) => candidate.name === name)
  if (!tool) return undefined

  const args: Record<string, unknown> = {}
  const schema = tool.parameters as { properties?: Record<string, { type?: string }>; required?: unknown }
  for (const [key, rawValue] of parameters) {
    const normalizedKey = LEGACY_TOOL_ARGUMENT_ALIASES[name]?.[key] || key
    const value = rawValue.trim()
    if (!value || normalizedKey in args || (schema.properties && !(normalizedKey in schema.properties))) return undefined
    const expectedType = schema.properties?.[normalizedKey]?.type
    if (expectedType === 'number' || expectedType === 'integer') {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return undefined
      args[normalizedKey] = expectedType === 'integer' ? Math.trunc(numeric) : numeric
    } else if (expectedType === 'boolean') {
      if (!/^(?:true|false)$/i.test(value)) return undefined
      args[normalizedKey] = value.toLowerCase() === 'true'
    } else {
      args[normalizedKey] = value
    }
  }

  const required = Array.isArray(schema.required) ? schema.required : []
  if (required.some((key) => typeof key !== 'string' || !(key in args))) return undefined

  return {
    id: `legacy_xml_${Date.now()}_${index}`,
    name,
    arguments: args,
  }
}

function parseLegacyTextToolCalls(content: string, tools?: ToolDefinition[]): LegacyTextToolCall[] {
  if (!tools?.length) return []

  const functionBlocks = Array.from(content.matchAll(/<tool_call>\s*<function=([A-Za-z0-9_-]+)>\s*([\s\S]*?)<\/function>\s*<\/tool_call>/g))
  if (functionBlocks.length > 0) {
    const remainder = content.replace(/<tool_call>\s*<function=[A-Za-z0-9_-]+>\s*[\s\S]*?<\/function>\s*<\/tool_call>/g, '').trim()
    if (remainder || (content.match(/<tool_call>/g)?.length ?? 0) !== functionBlocks.length) return []

    const calls: LegacyTextToolCall[] = []
    for (const [index, block] of functionBlocks.entries()) {
      const parameters = Array.from(block[2].matchAll(/<parameter=([A-Za-z0-9_-]+)>\s*([\s\S]*?)\s*<\/parameter>/g))
        .map((parameter): [string, string] => [parameter[1], parameter[2]])
      const parameterRemainder = block[2].replace(/<parameter=[A-Za-z0-9_-]+>\s*[\s\S]*?\s*<\/parameter>/g, '').trim()
      const call = !parameterRemainder
        ? createLegacyTextToolCall(block[1], parameters, tools, index)
        : undefined
      if (!call) return []
      calls.push(call)
    }
    return calls
  }

  // Another common gateway dialect uses the tool and argument names directly
  // as tags, e.g. <execute_command><command>...</command></execute_command>.
  // It must start the response, be structurally complete, and still pass the
  // same offered-tool and schema checks. Any trailing prose is discarded when
  // AgentRunner resets the provisional stream before the real tool result.
  const directBlock = content.match(/^\s*<([A-Za-z0-9_-]+)>\s*([\s\S]*?)<\/\1>/)
  if (!directBlock) return []
  const parameters = Array.from(directBlock[2].matchAll(/<([A-Za-z0-9_-]+)>\s*([\s\S]*?)\s*<\/\1>/g))
    .map((parameter): [string, string] => [parameter[1], parameter[2]])
  const parameterRemainder = directBlock[2].replace(/<([A-Za-z0-9_-]+)>\s*[\s\S]*?\s*<\/\1>/g, '').trim()
  if (parameterRemainder) return []
  const call = createLegacyTextToolCall(directBlock[1], parameters, tools, 0)
  return call ? [call] : []
}

function attributeValue(attributes: string, name: string): string | undefined {
  const match = attributes.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i'))
  return match?.[1]
}

function parseDsmlTextToolCalls(content: string, tools?: ToolDefinition[]): LegacyTextToolCall[] {
  if (!tools?.length) return []
  // Some gateways insert arbitrary spaces around DSML marker characters and
  // the closing slash, such as `< / | DSML | parameter>`. Canonicalize only
  // those markers before parsing so the envelope is never shown as prose.
  const normalizedContent = content.replace(/<\s*(\/?)\s*(?:[|｜]\s*){1,2}DSML(?:\s*[|｜]){1,2}/giu, (_match, slash: string) => `<${slash}|DSML|`)
  // DeepSeek can emit either `<｜DSML｜...>` or the double-pipe variant
  // `<| | DSML | | ...>` when a tool call is serialized as text.
  const marker = '(?:[|｜]\\s*){1,2}DSML(?:\\s*[|｜]){1,2}'
  const openEnvelope = new RegExp(`<\\s*${marker}\\s*tool_calls\\s*>`, 'i')
  const closeEnvelope = new RegExp(`<\\s*[\\/／]\\s*${marker}\\s*tool_calls\\s*>`, 'i')
  const openMatch = openEnvelope.exec(normalizedContent)
  let block = normalizedContent
  let after = ''
  if (openMatch) {
    const remainder = normalizedContent.slice(openMatch.index + openMatch[0].length)
    const closeMatch = closeEnvelope.exec(remainder)
    if (closeMatch) {
      block = remainder.slice(0, closeMatch.index)
      after = remainder.slice(closeMatch.index + closeMatch[0].length)
      if (/<\s*[|｜]\s*DSML\s*[|｜]/i.test(after)) return []
    } else {
      // Tolerate gateways that omit only the outer closing tag while keeping
      // complete invoke/parameter blocks executable.
      block = remainder
    }
  }

  const openInvoke = new RegExp(`<\\s*${marker}\\s*invoke\\b([^>]*)>`, 'gi')
  const closeInvoke = new RegExp(`<\\s*[\\/／]\\s*${marker}\\s*invoke\\s*>`, 'i')
  const calls: LegacyTextToolCall[] = []
  let cursor = 0
  for (const match of block.matchAll(openInvoke)) {
    const textBefore = block.slice(cursor, match.index).trim()
    if (textBefore && !openEnvelope.test(textBefore)) return []
    const callName = attributeValue(match[1], 'name')
    if (!callName) return []
    const bodyStart = (match.index || 0) + match[0].length
    const tail = block.slice(bodyStart)
    const closing = closeInvoke.exec(tail)
    if (!closing) return []
    const body = tail.slice(0, closing.index)
    const parameterPattern = new RegExp(`<\\s*${marker}\\s*parameter\\b([^>]*)>([\\s\\S]*?)<\\s*[\\/／]\\s*${marker}\\s*parameter\\s*>`, 'gi')
    const parameters = Array.from(body.matchAll(parameterPattern)).map((parameter): [string, string] | undefined => {
      const parameterName = attributeValue(parameter[1], 'name')
      return parameterName ? [parameterName, parameter[2]] : undefined
    })
    if (parameters.some((parameter) => !parameter)) return []
    const parameterBlocks = Array.from(body.matchAll(parameterPattern))
    const parameterRemainder = body.replace(parameterPattern, '').trim()
    if (parameterRemainder) return []
    const call = createLegacyTextToolCall(callName, parameters as Array<[string, string]>, tools, calls.length)
    if (!call) return []
    calls.push(call)
    cursor = bodyStart + (closing.index || 0) + closing[0].length
    // Reset the global expression before the next invocation search.
    closeInvoke.lastIndex = 0
    if (parameterBlocks.length === 0 && body.trim()) return []
  }
  const trailing = block.slice(cursor).trim()
  if (trailing && !closeEnvelope.test(trailing)) return []
  if (after.trim()) return []
  return calls
}

function hasSuspectedTextToolCall(content: string, tools?: ToolDefinition[]): boolean {
  if (/<\s*(?:[|｜]\s*){1,2}DSML(?:\s*[|｜]){1,2}\s*(?:tool_calls?|toolcalls|invoke|parameter)\b/i.test(content)) return true
  if (/<tool_call\b|<function=/i.test(content)) return true
  return Boolean(tools?.some((tool) => new RegExp(`<\\s*${tool.name}\\b`, 'i').test(content)))
}

function parseTextToolCalls(content: string, tools?: ToolDefinition[]): LegacyTextToolCall[] {
  const legacy = parseLegacyTextToolCalls(content, tools)
  return legacy.length > 0 ? legacy : parseDsmlTextToolCalls(content, tools)
}

export class OpenAIProvider implements LLMProvider {
  readonly id: string
  readonly name: string
  readonly type: 'openai' | 'deepseek' | 'custom'
  private client: OpenAI
  private defaultModel?: string
  private baseUrl: string
  private apiKey: string
  private readonly models: ProviderModelOption[]
  // OpenAI-compatible gateways vary widely. Remember optional features that
  // this connection has rejected so later requests do not repeat a failed
  // probe before doing useful work.
  private customStreamCapabilities = { usage: true, thinking: true }

  constructor(id: string, name: string, type: 'openai' | 'deepseek' | 'custom', options: ProviderCreateOptions) {
    this.id = id
    this.name = name
    this.type = type
    this.defaultModel = options.defaultModel
    this.baseUrl = options.baseUrl || 'https://api.openai.com/v1'
    this.apiKey = options.apiKey
    this.models = options.models || []

    this.client = new OpenAI({
      maxRetries: 0, timeout: MODEL_COMPLETE_TIMEOUT_MS,
      apiKey: options.apiKey,
      baseURL: options.baseUrl,
      // Use Chromium's network stack so model requests follow the same system
      // proxy and certificate settings as Eva's web tools.
      fetch: async (input, init) => {
        const request = typeof input === 'string' || input instanceof URL ? input.toString() : input as never
        // The OpenAI SDK calculates content-length for Node fetch. Chromium's
        // net.fetch calculates it independently and rejects the supplied value
        // for POST bodies with ERR_INVALID_ARGUMENT, which otherwise surfaces
        // in chat as the unhelpful "Connection error".
        const headers = new Headers(init?.headers)
        headers.delete('content-length')
        return await net.fetch(request, {
          method: init?.method,
          headers: Object.fromEntries(headers.entries()),
          body: init?.body,
          signal: init?.signal,
        }) as unknown as Response
      },
    })
  }

  supportsReasoning(model: string): boolean {
    return Boolean(reasoningCapabilityForModel(this.type, model, this.models))
  }

  getReasoningSelection(model: string) { return selectedReasoning(this.type, model, this.models) }

  private reasoningFields(params: ChatParams, includeThinking: boolean): Record<string, unknown> {
    const capability = reasoningCapabilityForModel(this.type, params.model, this.models)
    const reasoning = params.reasoning
    if (capability?.mode === 'openai-effort') return reasoning?.effort ? { reasoning_effort: reasoning.effort } : {}
    if (reasoning && (this.type === 'deepseek' || this.type === 'custom') && (includeThinking || !reasoning.enabled && this.customStreamCapabilities.thinking)) {
      return { thinking: { type: reasoning.enabled ? 'enabled' : 'disabled' }, ...(reasoning.enabled && reasoning.effort ? { reasoning_effort: reasoning.effort } : {}) }
    }
    return {}
  }

  private generationFields(params: ChatParams): Record<string, unknown> {
    return reasoningCapabilityForModel(this.type, params.model, this.models)?.mode === 'openai-effort'
      ? { ...(isOutputTokenLimit(params.maxTokens) ? { max_completion_tokens: params.maxTokens } : {}) }
      : { temperature: params.temperature, ...(isOutputTokenLimit(params.maxTokens) ? { max_tokens: params.maxTokens } : {}) }
  }

  private mapUsage(usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number }
    cost?: number
    total_cost?: number
    totalCost?: number
    currency?: string
    cost_currency?: string
    cost_details?: { total_cost?: number; currency?: string }
  } | null): ChatChunk['usage'] | undefined {
    if (!usage) return undefined
    const promptTokens = Number(usage.prompt_tokens || 0)
    const completionTokens = Number(usage.completion_tokens || 0)
    const cachedTokens = usage.prompt_tokens_details?.cached_tokens
    const providerReportedCost = [usage.cost, usage.total_cost, usage.totalCost, usage.cost_details?.total_cost]
      .find((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0)
    const providerReportedCurrency = usage.cost_currency || usage.currency || usage.cost_details?.currency
    return {
      promptTokens,
      completionTokens,
      ...(typeof cachedTokens === 'number'
        ? { cachedTokens, cacheMissTokens: Math.max(0, promptTokens - cachedTokens) }
        : {}),
      ...(providerReportedCost !== undefined ? { providerReportedCost } : {}),
      ...(providerReportedCurrency ? { providerReportedCurrency } : {}),
    }
  }

  getConnectionDiagnostics(): { baseUrl: string } {
    return { baseUrl: this.baseUrl }
  }

  private canDowngradeCustomRequest(error: unknown): boolean {
    if (this.type !== 'custom') return false
    const code = (error as { code?: string })?.code
    const status = (error as { status?: number; statusCode?: number })?.status ?? (error as { statusCode?: number })?.statusCode
    return code === 'invalid_request' || status === 400 || status === 422
  }

  private rejectedCustomExtension(error: unknown): 'usage' | 'thinking' | undefined {
    const message = `${(error as { message?: string })?.message || ''}`.toLowerCase()
    if (/\bthinking\b|reasoning/.test(message)) return 'thinking'
    if (/stream_options|include_usage/.test(message)) return 'usage'
    return undefined
  }

  async *chat(params: ChatParams, signal?: AbortSignal): AsyncIterable<ChatChunk> {
    yield* requestStream(this.id, params, signal, request => this.chatStream(params, request))
  }

  private async *chatStream(params: ChatParams, request: ProviderRequest): AsyncIterable<ChatChunk> {
    const signal = request.signal
    params = { ...params, reasoning: params.reasoning ?? reasoningRequest(this.getReasoningSelection(params.model)) }
    const protocolAdapter = getProtocolAdapter(this.type, params.model)
    const toolCallsAccumulator: Map<
      number,
      { id?: string; name?: string; arguments: string }
    > = new Map()

    const createStream = (includeUsage: boolean, includeThinking: boolean) =>
      this.client.chat.completions.create(
          {
            model: params.model || this.defaultModel || 'gpt-4o',
            messages: toOpenAIMessages(params.messages),
            tools: toOpenAITools(params.tools),
            stream: true,
            // OpenAI-compatible gateways commonly return usage, and sometimes
            // their actual charge, only in this final stream chunk.
            ...(includeUsage ? { stream_options: { include_usage: true } } : {}),
            ...this.generationFields(params),
            ...this.reasoningFields(params, includeThinking),
          },
          { signal },
        )

    const requestedThinking = Boolean(params.reasoning?.enabled)
    let includeUsage = this.type === 'custom' ? this.customStreamCapabilities.usage : true
    let includeThinking = requestedThinking && (this.type !== 'custom' || this.customStreamCapabilities.thinking)
    let stream
    try {
      stream = await request.retry(() => createStream(includeUsage, includeThinking), params)
    } catch (error) {
      if (!this.canDowngradeCustomRequest(error)) throw error
      const rejectedExtension = this.rejectedCustomExtension(error)
      if (params.reasoning?.effort && rejectedExtension === 'thinking') throw error
      if (includeThinking && rejectedExtension === 'thinking') {
        this.customStreamCapabilities.thinking = false
        includeThinking = false
        stream = await request.retry(() => createStream(includeUsage, false), params)
      } else if (includeUsage) {
        this.customStreamCapabilities.usage = false
        includeUsage = false
        try {
          stream = await request.retry(() => createStream(false, includeThinking), params)
        } catch (retryError) {
          error = retryError
        }
      }
      if (!stream && includeThinking && !params.reasoning?.effort && this.canDowngradeCustomRequest(error)) {
        this.customStreamCapabilities.thinking = false
        includeThinking = false
        stream = await request.retry(() => createStream(false, false), params)
      }
      if (!stream) throw error
    }

    let textContent = ''
    let emittedStructuredToolCalls = false
    for await (const chunk of request.read(stream, chunk => Boolean(chunk.usage || chunk.choices.some(choice =>
      choice.finish_reason || choice.delta?.content || choice.delta?.tool_calls?.length || (choice.delta as { reasoning_content?: string; reasoning?: string })?.reasoning_content || (choice.delta as { reasoning?: string })?.reasoning)))) {
      const usage = this.mapUsage(chunk.usage)
      const choice = chunk.choices[0]
      if (!choice) {
        if (usage) yield { content: '', usage }
        continue
      }

      const delta = choice.delta
      if (delta?.content) textContent += delta.content

      // Process tool_calls incrementally
      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index
          if (!toolCallsAccumulator.has(idx)) {
            toolCallsAccumulator.set(idx, { id: undefined, name: undefined, arguments: '' })
          }
          const acc = toolCallsAccumulator.get(idx)!
          if (tc.id) acc.id = tc.id
          if (tc.function?.name) acc.name = (acc.name || '') + tc.function.name
          if (tc.function?.arguments) acc.arguments += tc.function.arguments
        }
      }

      // Map finish_reason. A gateway-specific value still means the stream
      // ended abnormally, so it maps to 'error' and is preserved verbatim
      // instead of being dropped as if the turn had stopped normally. Only a
      // non-standard value is kept in rawFinishReason, so its presence always
      // marks an abnormal ending rather than duplicating stop/tool_calls/length.
      const providerFinishReason = typeof choice.finish_reason === 'string' && choice.finish_reason ? choice.finish_reason : undefined
      let finishReason: ChatChunk['finishReason'] | undefined
      let rawFinishReason: string | undefined
      if (providerFinishReason === 'stop') finishReason = 'stop'
      else if (providerFinishReason === 'tool_calls') finishReason = 'tool_calls'
      else if (providerFinishReason === 'length') finishReason = 'length'
      else if (providerFinishReason) {
        finishReason = 'error'
        rawFinishReason = providerFinishReason
      }

      const reasoningDelta = delta as { reasoning_content?: unknown; reasoning?: unknown } | undefined
      const reasoningContent = typeof reasoningDelta?.reasoning_content === 'string' && reasoningDelta.reasoning_content
        ? reasoningDelta.reasoning_content : typeof reasoningDelta?.reasoning === 'string' ? reasoningDelta.reasoning : undefined
      const yieldChunk: ChatChunk = {
        content: delta?.content || '',
        ...(reasoningContent ? { reasoningContent } : {}),
        ...(usage ? { usage } : {}),
        ...(rawFinishReason ? { rawFinishReason } : {}),
      }

      if (finishReason) {
        yieldChunk.finishReason = finishReason

        // Tool argument deltas are not forwarded. AgentRunner accepts completed
        // calls, so emitting both deltas and this final value would duplicate JSON.
        if (finishReason === 'tool_calls' && toolCallsAccumulator.size > 0) {
          emittedStructuredToolCalls = true
          yieldChunk.toolCalls = Array.from(toolCallsAccumulator.entries()).map(([index, acc]) => ({
            index,
            id: acc.id,
            name: acc.name,
            arguments: acc.arguments,
          }))
        }
      }

      // Skip empty chunks (no content, no tool calls, no finish)
      if (!yieldChunk.content && !yieldChunk.reasoningContent && !yieldChunk.toolCalls && !yieldChunk.finishReason && !yieldChunk.usage) {
        continue
      }

      yield yieldChunk
    }

    // A small number of gateways serialize function calls as text, often with
    // `finish_reason: stop`. Convert only the complete, strictly validated
    // legacy envelope. AgentRunner will reset the provisional streamed text
    // before showing the actual tool activity.
    if (toolCallsAccumulator.size > 0 && !emittedStructuredToolCalls) {
      // A number of OpenAI-compatible relays stream valid tool deltas but
      // finish with `stop` instead of `tool_calls`. The deltas are stronger
      // evidence than that non-standard finish reason.
      yield {
        content: '',
        finishReason: 'tool_calls',
        toolCalls: Array.from(toolCallsAccumulator.entries()).map(([index, acc]) => ({
          index,
          id: acc.id,
          name: acc.name,
          arguments: acc.arguments,
        })),
      }
    } else if (toolCallsAccumulator.size === 0 && params.nativeToolCallsOnly && protocolAdapter.textToolCalls) {
      if (protocolAdapter.hasSuspectedTextToolCall(textContent, params.tools)) yield {
        content: '', finishReason: 'error',
        toolCallParseFailure: 'The native backend requires structured tool_calls; this gateway returned a legacy text tool envelope. No tool was executed.',
      }
    } else if (toolCallsAccumulator.size === 0 && protocolAdapter.textToolCalls) {
      const parsedTextToolCalls = protocolAdapter.parseTextToolCalls(textContent, params.tools)
      if (parsedTextToolCalls.calls.length > 0) {
        yield {
          content: '',
          finishReason: 'tool_calls',
          textToolCallEnvelope: true,
          toolCalls: parsedTextToolCalls.calls.map((toolCall, index) => ({
            index,
            id: toolCall.id,
            name: toolCall.name,
            arguments: JSON.stringify(toolCall.arguments),
          })),
        }
      } else if (parsedTextToolCalls.detected || protocolAdapter.hasSuspectedTextToolCall(textContent, params.tools)) {
        yield {
          content: '',
          finishReason: 'stop',
          toolCallParseFailure: `The gateway returned ${parsedTextToolCalls.protocolId || 'tool-call-like'} text that did not match a supported schema.`,
        }
      }
    }
  }

  async chatComplete(
    params: ChatParams,
    signal?: AbortSignal
  ) {
    const request = new ProviderRequest(this.id, signal, false)
    try {
      return await this.completeRequest(params, request)
    } finally {
      request.dispose()
    }
  }

  private async completeRequest(
    params: ChatParams,
    request: ProviderRequest
  ): Promise<{
    content: string
    toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
    finishReason?: ChatChunk['finishReason']
    usage?: ChatChunk['usage']
  }> {
    params = { ...params, reasoning: params.reasoning ?? reasoningRequest(this.getReasoningSelection(params.model)) }
    const response = await request.retry(
      () =>
        this.client.chat.completions.create(
          {
            model: params.model || this.defaultModel || 'gpt-4o',
            messages: toOpenAIMessages(params.messages),
            tools: toOpenAITools(params.tools),
            stream: false,
            ...this.reasoningFields(params, Boolean(params.reasoning?.enabled)),
            ...this.generationFields(params),
          },
          { signal: request.signal }
        ),
      params
    )

    const choice = response.choices[0]
    if (!choice) {
      throw classifyError(new Error('No response from model'), this.id)
    }

    const protocolAdapter = getProtocolAdapter(this.type, params.model)
    const toolCalls = choice.message.tool_calls?.map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: JSON.parse(tc.function.arguments || '{}'),
    }))

    const message = choice.message as typeof choice.message & { reasoning_content?: string }
    const legacyToolCalls = toolCalls?.length || !protocolAdapter.textToolCalls
      ? []
      : protocolAdapter.parseTextToolCalls(message.content || '', params.tools).calls
    return {
      content: legacyToolCalls.length > 0 ? '' : (message.content || message.reasoning_content || ''),
      toolCalls: toolCalls?.length ? toolCalls : legacyToolCalls,
      finishReason: choice.finish_reason === 'length'
        ? 'length'
        : choice.finish_reason === 'tool_calls' || legacyToolCalls.length > 0
          ? 'tool_calls'
          : choice.finish_reason === 'stop'
            ? 'stop'
            : undefined,
      usage: this.mapUsage(response.usage),
    }
  }

  async testConnection(): Promise<{ success: boolean; error?: string; latency?: number }> {
    const start = Date.now()
    try {
      await this.client.models.list()
      return { success: true, latency: Date.now() - start }
    } catch (err) {
      const providerErr = classifyError(err, this.id)
      return { success: false, error: providerErr.message, latency: Date.now() - start }
    }
  }

  /**
   * OpenAI-compatible image endpoint. The chat route is never reused: callers
   * must pass an explicit image model, and the response is validated by its
   * magic bytes before it can be written or shown.
   */
  async generateImage(request: ImageGenerationRequest, signal?: AbortSignal): Promise<GeneratedImage> {
    const controller = new AbortController()
    let timedOut = false
    const onAbort = () => controller.abort()
    if (signal?.aborted) controller.abort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, IMAGE_GENERATION_TIMEOUT_MS)

    const endpoint = `${this.baseUrl.replace(/\/+$/, '')}/images/generations`
    try {
      const response = await net.fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: request.model,
          prompt: request.prompt,
          n: 1,
          ...(request.size ? { size: request.size } : {}),
          response_format: 'b64_json',
        }),
        signal: controller.signal,
      })
      const bodyText = await response.text()
      if (!response.ok) {
        throw new Error(`${this.name} rejected the image request (HTTP ${response.status}): ${summarizeProviderError(bodyText)}`)
      }

      let payload: { data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }> }
      try {
        payload = JSON.parse(bodyText)
      } catch {
        throw new Error(`${this.name} returned an unreadable image response.`)
      }
      const item = payload.data?.find((entry) => entry.b64_json || entry.url)
      if (!item) throw new Error(`${this.name} returned no image data.`)

      const buffer = item.b64_json
        ? Buffer.from(item.b64_json, 'base64')
        : await this.downloadImage(item.url as string, controller.signal)
      const mediaType = detectImageMediaType(buffer)
      if (!mediaType) throw new Error(`${this.name} returned data that is not a PNG, JPEG, or WebP image.`)
      return {
        base64: buffer.toString('base64'),
        mediaType,
        ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {}),
      }
    } catch (error) {
      if (timedOut) throw new Error(`Image generation timed out after ${IMAGE_GENERATION_TIMEOUT_MS / 1000} seconds.`)
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  private async downloadImage(url: string, signal: AbortSignal): Promise<Buffer> {
    const response = await net.fetch(url, { signal })
    if (!response.ok) {
      throw new Error(`${this.name} returned an image URL that could not be downloaded (HTTP ${response.status}).`)
    }
    return Buffer.from(await response.arrayBuffer())
  }

  async listModels(): Promise<ProviderModelOption[]> {
    const response = await withRetry(() => this.client.models.list(), this.id)
    const models: ProviderModelOption[] = []
    for await (const model of response) {
      const raw = model as unknown as { name?: string; effort?: { supported_levels?: unknown[] }; context_window?: number; max_output_tokens?: number; outputTokenLimit?: number; input_modalities?: string[] }
      const efforts = raw.effort?.supported_levels?.filter((value): value is typeof REASONING_EFFORTS[number] => REASONING_EFFORTS.includes(value as never))
      const profile = inferModelCapabilities(this.type, model.id)
      const maxOutputTokens = [raw.max_output_tokens, raw.outputTokenLimit].find(isOutputTokenLimit)
      models.push({ id: model.id, name: raw.name || model.id, capabilities: {
        ...profile,
        ...(raw.effort || raw.context_window || raw.input_modalities || maxOutputTokens ? { source: 'declared' as const } : {}),
        ...(typeof raw.context_window === 'number' && raw.context_window > 0 ? { contextWindowTokens: raw.context_window } : {}),
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
        ...(Array.isArray(raw.input_modalities) ? { supportsVision: raw.input_modalities.includes('image') } : {}),
        ...(efforts?.length ? { supportsReasoning: true, reasoningSource: 'declared' as const, reasoning: { mode: profile.reasoning?.mode || (this.type === 'deepseek' ? 'deepseek-thinking' : 'openai-effort'), efforts, canDisable: profile.reasoning?.canDisable || this.type === 'deepseek' } } : {}),
      } })
    }
    return models.sort((a, b) => a.id.localeCompare(b.id))
  }
}
