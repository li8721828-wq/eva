import { v5 as uuidV5 } from 'uuid'
import { complexDeliveryScope, type ComplexDeliveryWorkflowService } from '../services/complex-delivery-workflow'
import type { StorageManager } from '../storage'
import type { ToolExecutor } from './index'

export function createComplexDeliveryTool(storage: StorageManager, workflow: ComplexDeliveryWorkflowService): ToolExecutor {
  return {
    definition: {
      name: 'complex_delivery',
      description: 'Start, resume, or inspect a formal complex software delivery in the current project chat. Use start when the user asks to carry a substantial requirement through analysis, design, planning, implementation and review. Simple edits and questions use ordinary tools. Pass the actual requirement, keeping user-specified constraints. Eva advances reviewed planning stages in the background and shows progress in the right-side Workflow tab. Source baseline choice, verification setup, business decisions, manual acceptance, and publishing are handled by the human in that tab. Return the actual pending state to the user and do not claim delivery has completed.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'resume', 'status', 'list'] },
          title: { type: 'string', description: 'Short title, required for start.' },
          requirement: { type: 'string', description: 'User requirement and constraints, required for start.' },
          runId: { type: 'string', description: 'Existing delivery ID, required for resume or status.' },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    async execute(args, context) {
      if (!context.conversationId || !context.complexDeliveryMessageId) throw new Error('Complex delivery is available in a local project chat.')
      const scope = await complexDeliveryScope(storage, context.conversationId)
      const { workspaceId, sourceConversationId } = scope
      const { action } = args
      if (action === 'list') {
        return JSON.stringify((await storage.complexDeliveries.list(workspaceId, sourceConversationId)).slice(0, 20))
      }
      context.signal?.throwIfAborted()
      const language = storage.config.get('language')
      const preferred = language === 'zh' || language === 'ja' ? language : 'en'
      let runId: string
      if (action === 'start') {
        if (typeof args.title !== 'string' || typeof args.requirement !== 'string') throw new Error('Provide a title and the user requirement.')
        const run = await storage.complexDeliveries.create(scope, {
          requestId: uuidV5(context.complexDeliveryMessageId, sourceConversationId), title: args.title, requirement: args.requirement,
        })
        runId = run.id
        if (run.status === 'awaiting-analysis' && (run.contract || !(run.source.preflight?.files.length && !run.source.confirmed)) && !workflow.isAdvancing(workspaceId, runId)) {
          await workflow.advance(workspaceId, { runId, language: preferred })
        }
      } else if ((action === 'resume' || action === 'status') && typeof args.runId === 'string') {
        runId = args.runId
        const run = await storage.complexDeliveries.get(workspaceId, runId)
        if (run?.sourceConversationId !== sourceConversationId) throw new Error('This delivery does not belong to the current chat.')
        if (action === 'resume' && (run.contract || !(run.source.preflight?.files.length && !run.source.confirmed))) await workflow.advance(workspaceId, { runId, language: preferred })
      } else {
        throw new Error('Choose a delivery action and provide the required fields.')
      }
      const detail = await workflow.detail(workspaceId, runId)
      if (!detail) throw new Error('The delivery could not be found.')
      return JSON.stringify({ id: detail.id, title: detail.title, status: detail.status, advancing: detail.advancing,
        merged: Boolean(detail.merged), contract: detail.contract ? { phase: detail.contract.phase, state: detail.contract.state, error: detail.contract.error } : undefined, awaitingSourceChoice: Boolean(detail.source.preflight?.files.length && !detail.source.confirmed), visibleInCurrentChat: true })
    },
  }
}
