import Anthropic from '@anthropic-ai/sdk'
import type { ChatParams, ChatChunk, ChatMessageInput, ProviderModelOption, ToolDefinition } from '../../shared/types/provider'
import type { LLMProvider, ProviderCreateOptions } from './base-provider'
import { classifyError, InvalidRequestError } from './errors'
import { ProviderRequest, requestStream, MODEL_COMPLETE_TIMEOUT_MS } from './request-lifecycle'
import { inferModelCapabilities, isOutputTokenLimit } from '../../shared/model-capabilities'
import { reasoningCapabilityForModel, reasoningRequest, selectedReasoning } from '../../shared/model-reasoning'

export class AnthropicProvider implements LLMProvider {
  readonly id: string
  readonly name: string
  readonly type = 'anthropic' as const
  private client: Anthropic
  private apiKey: string
  private baseUrl: string
  private defaultModel?: string
  private readonly models: ProviderCreateOptions['models']
  private readonly discoveredOutputLimits = new Map<string, number>()

  constructor(id: string, name: string, options: ProviderCreateOptions) {
    this.id = id
    this.name = name
    this.apiKey = options.apiKey
    this.baseUrl = options.baseUrl || 'https://api.anthropic.com'
    this.defaultModel = options.defaultModel
    this.models = options.models || []

    this.client = new Anthropic({
      maxRetries: 0, timeout: MODEL_COMPLETE_TIMEOUT_MS,
      apiKey: options.apiKey,
      baseURL: options.baseUrl,
    })
  }

  supportsReasoning(model: string): boolean {
    return Boolean(reasoningCapabilityForModel('anthropic', model, this.models))
  }

  getReasoningSelection(model: string) { return selectedReasoning('anthropic', model, this.models) }

  private async outputParams(params: ChatParams, request: ProviderRequest): Promise<ChatParams & { maxTokens: number }> {
    const model = params.model || this.defaultModel || 'claude-sonnet-4-20250514'
    let maxTokens = [params.maxTokens, this.models?.find(item => item.id === model)?.capabilities?.maxOutputTokens,
      this.discoveredOutputLimits.get(model)].find(isOutputTokenLimit)
    if (maxTokens === undefined) {
      // Messages requires max_tokens. Discover the real value rather than inventing a budget.
      try { await request.retry(() => this.listModels(request.signal), params) }
      catch (error) {
        request.signal.throwIfAborted()
        throw new InvalidRequestError(`无法读取此 Messages 连接的模型输出上限。请刷新模型信息或明确填写输出预算。${error instanceof Error ? error.message : ''}`, this.id)
      }
      maxTokens = this.discoveredOutputLimits.get(model)
    }
    if (maxTokens === undefined) throw new InvalidRequestError('此 Messages 接口要求输出额度，但连接未提供该模型的输出上限。请刷新模型信息，或明确填写输出预算；Eva 不会自动添加固定上限。', this.id)
    return { ...params, model, maxTokens }
  }

  private reasoningFields(params: ChatParams): Record<string, unknown> {
    const reasoning = params.reasoning ?? reasoningRequest(this.getReasoningSelection(params.model))
    if (!reasoning?.enabled) return { temperature: params.temperature, ...(reasoning?.effort === 'none' ? { thinking: { type: 'disabled' } } : {}) }
    if (reasoningCapabilityForModel('anthropic', params.model, this.models)?.mode === 'anthropic-adaptive')
      return { thinking: { type: 'adaptive' }, ...(reasoning.effort ? { output_config: { effort: reasoning.effort } } : {}) }
    const maxTokens = params.maxTokens
    if (!isOutputTokenLimit(maxTokens)) throw new InvalidRequestError('The Messages API requires a declared model limit or an explicit output budget.', this.id)
    if (maxTokens <= 1024) throw new Error('Thinking requires an output limit above 1024 tokens.')
    const budgets = { minimal: 1024, low: 1024, medium: 4096, high: 8192, xhigh: 16384, max: 32768, none: 1024 }
    const requested = reasoning.budgetTokens || budgets[reasoning.effort || 'low']
    return { thinking: { type: 'enabled', budget_tokens: Math.min(requested, Math.max(1024, maxTokens - 1024)) } }
  }

  getConnectionDiagnostics(): { baseUrl: string } {
    return { baseUrl: this.baseUrl }
  }

  /**
   * Convert shared messages to Anthropic format.
   * System messages are excluded (handled separately).
   */
  private convertMessages(messages: ChatMessageInput[]): Anthropic.MessageParam[] {
    const result: Anthropic.MessageParam[] = []

    for (const msg of messages) {
      if (msg.role === 'system') continue

      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        // Assistant message with tool_use blocks
        const content: Anthropic.ContentBlock[] = []
        if (msg.content) {
          content.push({ type: 'text', text: msg.content } as any)
        }
        for (const tc of msg.toolCalls) {
          content.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.arguments,
          } as any)
        }
        result.push({ role: 'assistant', content })
      } else if (msg.role === 'tool') {
        // Tool result message
        result.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: msg.toolCallId || '',
              content: msg.content || '',
            },
          ],
        })
      } else {
        const imageBlocks = msg.images
          ?.map((image) => {
            const match = image.dataUrl?.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/)
            if (!match) return null
            return {
              type: 'image' as const,
              source: { type: 'base64' as const, media_type: match[1], data: match[2] },
            }
          })
          .filter(Boolean) || []
        result.push({
          role: msg.role as 'user' | 'assistant',
          content: imageBlocks.length > 0
            ? [{ type: 'text', text: msg.content || '' }, ...imageBlocks] as any
            : msg.content || '',
        })
      }
    }

    return result
  }

  /**
   * Convert shared ToolDefinition[] to Anthropic tools format.
   */
  private convertTools(tools?: ToolDefinition[]): Anthropic.Tool[] | undefined {
    if (!tools || tools.length === 0) return undefined
    return tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters as Anthropic.Tool.InputSchema,
    }))
  }

  async *chat(params: ChatParams, signal?: AbortSignal): AsyncIterable<ChatChunk> {
    yield* requestStream(this.id, params, signal, request => this.chatStream(params, request))
  }

  private async *chatStream(params: ChatParams, request: ProviderRequest): AsyncIterable<ChatChunk> {
    const signal = request.signal
    params = await this.outputParams(params, request)
    // Extract system message
    const systemMessage = params.messages.find((m) => m.role === 'system')
    const userMessages = params.messages.filter((m) => m.role !== 'system')

    const stream = await request.retry(
      () =>
        this.client.messages.create(
          {
            model: params.model || this.defaultModel || 'claude-sonnet-4-20250514',
            max_tokens: params.maxTokens!,
            system: systemMessage?.content,
            messages: this.convertMessages(userMessages),
            tools: this.convertTools(params.tools),
            stream: true,
            ...this.reasoningFields(params),
          } as any,
          { signal }
        ),
      params
    )

    // Track tool use blocks for assembling complete tool calls
    const toolUseBlocks: Map<number, { id: string; name: string; inputJson: string }> = new Map()
    let currentBlockIndex = -1

    for await (const event of request.read(stream as unknown as AsyncIterable<any>, event => ['content_block_delta', 'content_block_stop', 'message_delta', 'message_stop'].includes(event.type))) {
      switch (event.type) {
        case 'content_block_start': {
          const block = event.content_block
          currentBlockIndex = event.index

          if (block.type === 'tool_use') {
            toolUseBlocks.set(currentBlockIndex, {
              id: block.id,
              name: block.name,
              inputJson: '',
            })
          }
          break
        }

        case 'content_block_delta': {
          const delta = event.delta
          const idx = event.index

          if (delta.type === 'text_delta') {
            yield {
              content: delta.text || '',
            }
          } else if (delta.type === 'thinking_delta') {
            yield {
              content: '',
              reasoningContent: delta.thinking || '',
            }
          } else if (delta.type === 'input_json_delta') {
            const block = toolUseBlocks.get(idx)
            if (block) {
              block.inputJson += delta.partial_json || ''
            }
          }
          break
        }

        case 'content_block_stop': {
          // Emit each completed tool call once. Sending argument fragments before
          // this value would make AgentRunner concatenate the JSON twice.
          const block = toolUseBlocks.get(event.index)
          if (block) {
            yield {
              content: '',
              toolCalls: [
                {
                  index: event.index,
                  id: block.id,
                  name: block.name,
                  arguments: block.inputJson,
                },
              ],
            }
          }
          break
        }

        case 'message_delta': {
          // Handle stop_reason and usage
          const stopReason = event.delta?.stop_reason
          let finishReason: ChatChunk['finishReason'] | undefined

          if (stopReason === 'end_turn') finishReason = 'stop'
          else if (stopReason === 'tool_use') finishReason = 'tool_calls'
          else if (stopReason === 'max_tokens') finishReason = 'length'

          if (finishReason) {
            yield {
              content: '',
              finishReason,
            }
          }
          break
        }

        case 'message_stop': {
          // Final event, ensure stream ends cleanly
          break
        }

        // message_start, ping - ignore
        default:
          break
      }
    }
  }

  async chatComplete(
    params: ChatParams,
    signal?: AbortSignal
  ): Promise<{
    content: string
    toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
    finishReason?: ChatChunk['finishReason']
    usage?: { promptTokens: number; completionTokens: number }
  }> {
    const request = new ProviderRequest(this.id, signal, false)
    try { return await this.completeRequest(params, request) }
    finally { request.dispose() }
  }

  private async completeRequest(params: ChatParams, request: ProviderRequest): ReturnType<LLMProvider['chatComplete']> {
    const signal = request.signal
    params = await this.outputParams(params, request)
    const systemMessage = params.messages.find((m) => m.role === 'system')
    const userMessages = params.messages.filter((m) => m.role !== 'system')

    const response = await request.retry(
      () =>
        this.client.messages.create(
          {
            model: params.model || this.defaultModel || 'claude-sonnet-4-20250514',
            max_tokens: params.maxTokens!,
            system: systemMessage?.content,
            messages: this.convertMessages(userMessages),
            tools: this.convertTools(params.tools),
            stream: false,
            ...this.reasoningFields(params),
          },
          { signal }
        ),
      params
    )

    let content = ''
    const toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = []

    for (const block of response.content) {
      if (block.type === 'text') {
        content += block.text
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: (block.input as Record<string, unknown>) || {},
        })
      }
    }

    return {
      content,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      finishReason: response.stop_reason === 'max_tokens'
        ? 'length'
        : response.stop_reason === 'tool_use'
          ? 'tool_calls'
          : response.stop_reason === 'end_turn'
            ? 'stop'
            : undefined,
      usage: {
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
      },
    }
  }

  async testConnection(): Promise<{ success: boolean; error?: string; latency?: number }> {
    const start = Date.now()
    try {
      // Send minimal request to verify connectivity
      await this.client.messages.create({
        model: 'claude-3-5-haiku-20241022',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }],
      })
      return { success: true, latency: Date.now() - start }
    } catch (err) {
      const providerErr = classifyError(err, this.id)
      return { success: false, error: providerErr.message, latency: Date.now() - start }
    }
  }

  async listModels(signal?: AbortSignal): Promise<ProviderModelOption[]> {
    const models: ProviderModelOption[] = []
    let afterId: string | undefined

    do {
      const params = new URLSearchParams({ limit: '100' })
      if (afterId) params.set('after_id', afterId)
      const base = this.baseUrl.replace(/\/+$/, '')
      const response = await fetch(`${base}${base.endsWith('/v1') ? '' : '/v1'}/models?${params}`, {
        signal,
        headers: {
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
      })

      if (!response.ok) {
        throw new Error(`Model discovery failed (${response.status} ${response.statusText}).`)
      }

      const payload = (await response.json()) as {
        data?: Array<{ id: string; display_name?: string; max_tokens?: number; max_output_tokens?: number }>
        has_more?: boolean
        last_id?: string
      }
      for (const model of payload.data || []) {
        const limit = [model.max_tokens, model.max_output_tokens].find(isOutputTokenLimit)
        if (limit !== undefined) this.discoveredOutputLimits.set(model.id, limit)
        models.push({
          id: model.id,
          name: model.display_name || model.id,
          ...(limit !== undefined ? {
            capabilities: { ...inferModelCapabilities(this.type, model.id), source: 'declared', maxOutputTokens: limit },
          } : {}),
        })
      }

      afterId = payload.has_more ? payload.last_id : undefined
    } while (afterId)

    return models
  }
}
