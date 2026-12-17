import type { RuntimeKernelProcess, RuntimeProcessKind, RuntimeProcessStatus } from '../../shared/types/runtime-kernel'
import type { RuntimeRunDescriptor, RuntimeRunPayload } from '../../shared/types/runtime-run'
import { getStorage } from '../storage'
import { RuntimeKernelStore } from '../storage/runtime-kernel-store'
import { RuntimeRunStore } from '../storage/runtime-run-store'
import { TaskExecutionQueue, type TaskQueueJob, type TaskQueueResult, type TaskQueueUpdate } from './task-execution-queue'
import { activeRunRegistry, type ActiveRunStatus } from './run-registry'
import { RunLifecycleCoordinator } from './run-lifecycle-coordinator'
import type { ConversationStore } from '../storage/conversation-store'
import type { AgentRunEventStore } from '../storage/agent-run-event-store'

type TaskKind = TaskQueueJob['kind']

export interface AgentOsTaskInput {
  conversationId: string
  kind: TaskKind
  runtimeKind: Extract<RuntimeProcessKind, 'goal' | 'team' | 'delivery'>
  agentId?: string
  workspaceId?: string
  resourceKey: string
  summary: string
  maxAttempts?: number
  recoveryPayload?: RuntimeRunPayload
  idempotencyKey?: string
  signal?: AbortSignal
  run: (attempt: number, runId: string) => Promise<TaskQueueResult>
  onUpdate?: (update: TaskQueueUpdate) => void | Promise<void>
  /** Called after terminal durable mirrors and ownership cleanup have settled. */
  onSettled?: (update: TaskQueueUpdate) => void | Promise<void>
}

export interface AgentOsInteractiveInput {
  conversationId: string
  agentId?: string
  workspaceId?: string
  summary: string
  /** Normal chats are serialized only with the same conversation. */
  resourceKey?: string
  recoveryPayload?: RuntimeRunPayload
}

interface InteractiveRun {
  processId: string
  abort?: () => void
}

type RecoveryHandler = (run: RuntimeRunDescriptor, context: unknown) => Promise<boolean>

/**
 * Process-local execution admission for Agent OS. The durable RuntimeKernel is
 * the source of truth for lifecycle state; this service owns live abort handles
 * and the resource-aware queue needed to execute that state.
 */
export class AgentOsScheduler {
  private readonly taskQueue: TaskExecutionQueue
  private readonly interactiveRuns = activeRunRegistry.forKind<InteractiveRun>('scheduler-interactive')
  private readonly taskProcesses = activeRunRegistry.forKind<{ processId: string; kind: Extract<RuntimeProcessKind, 'goal' | 'team' | 'delivery'> }>('scheduler-task')
  private readonly childResources = new Map<string, string>()
  private readonly recoveryHandlers = new Map<RuntimeProcessKind, RecoveryHandler>()
  private readonly recoveringRuns = new Set<string>()
  private readonly activeIdempotencyKeys = new Set<string>()
  private readonly lifecycle: RunLifecycleCoordinator

  constructor(
    private readonly runtimeKernel: RuntimeKernelStore,
    maxConcurrentTasks = 2,
    private readonly runtimeRuns?: RuntimeRunStore,
    conversations?: ConversationStore,
    private readonly agentRunEvents?: AgentRunEventStore,
  ) {
    this.taskQueue = new TaskExecutionQueue(maxConcurrentTasks)
    this.lifecycle = new RunLifecycleCoordinator(runtimeKernel, runtimeRuns, conversations)
  }

  hasTask(conversationId: string, kind: TaskKind): boolean {
    // Goal and Team runs share one conversation execution context.
    return this.taskQueue.hasConversation(conversationId)
  }

  async scheduleTask(input: AgentOsTaskInput): Promise<boolean> {
    if (input.signal?.aborted) return false
    if (this.taskQueue.hasConversation(input.conversationId)) return false
    const idempotencyKey = input.idempotencyKey?.trim()
    if (idempotencyKey && this.activeIdempotencyKeys.has(idempotencyKey)) return false

    const process = await this.runtimeKernel.start({
      conversationId: input.conversationId,
      kind: input.runtimeKind,
      status: 'queued',
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      resourceKeys: [input.resourceKey],
      summary: input.summary,
    })
    activeRunRegistry.set('scheduler-task', input.conversationId, { processId: process.id, kind: input.runtimeKind }, 'queued')
    try {
      await this.persistRun(process, 'queued', input.runtimeKind === 'delivery' ? 'checkpointed-manual' : 'auto-queued', input.recoveryPayload)
    } catch (error) {
      this.taskProcesses.delete(input.conversationId)
      await this.transitionStores(process.id, 'failed', `Could not persist the queued Agent OS run: ${error instanceof Error ? error.message : String(error)}`)
      throw error
    }
    if (input.signal?.aborted) {
      this.taskProcesses.delete(input.conversationId)
      await this.transitionStores(process.id, 'cancelled', 'Cancelled before queue admission.')
      return false
    }

    const accepted = this.taskQueue.enqueue({
      conversationId: input.conversationId,
      kind: input.kind,
      resourceKey: input.resourceKey,
      maxAttempts: input.maxAttempts,
      run: async (attempt) => {
        if (input.signal?.aborted) return { status: 'cancelled', retryable: false }
        let result: TaskQueueResult
        try { result = await input.run(attempt, process.id) }
        catch (error) { result = { status: 'failed', error: error instanceof Error ? error.message : String(error) } }
        if (result.status === 'failed' && this.agentRunEvents) {
          try {
            const summary = await this.agentRunEvents.recoverySummary(process.id)
            if (summary.requiresManualReview) return { ...result, retryable: false }
          } catch {
            // A failed evidence read cannot authorize replay of a failed job.
            return { ...result, retryable: false }
          }
        }
        return result
      },
      onUpdate: async (update) => {
        try {
          activeRunRegistry.transition('scheduler-task', input.conversationId, this.toRegistryStatus(update.state), this.detailForUpdate(update))
          await input.onUpdate?.(update)
          await this.transitionStores(process.id, this.toRuntimeStatus(update.state), this.detailForUpdate(update), update.metrics)
        } finally {
          if (this.isTerminal(update.state) && this.taskProcesses.get(input.conversationId)?.processId === process.id) {
            this.taskProcesses.delete(input.conversationId)
            if (idempotencyKey) this.activeIdempotencyKeys.delete(idempotencyKey)
          }
          if (this.isTerminal(update.state)) await input.onSettled?.(update)
        }
      },
    })

    if (!accepted) {
      this.taskProcesses.delete(input.conversationId)
      await this.transitionStores(process.id, 'cancelled', 'A task is already scheduled for this conversation.')
    } else if (idempotencyKey) {
      this.activeIdempotencyKeys.add(idempotencyKey)
    }
    return accepted
  }

  async startInteractive(input: AgentOsInteractiveInput): Promise<RuntimeKernelProcess> {
    await this.cancelInteractive(input.conversationId, 'Superseded by a newer chat request.')
    const process = await this.runtimeKernel.start({
      conversationId: input.conversationId,
      kind: 'agent',
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      resourceKeys: input.resourceKey ? [input.resourceKey] : undefined,
      summary: input.summary,
    })
    this.interactiveRuns.set(input.conversationId, { processId: process.id })
    try {
      await this.persistRun(process, 'running', 'checkpointed-manual', input.recoveryPayload)
    } catch (error) {
      this.interactiveRuns.delete(input.conversationId)
      await this.transitionStores(process.id, 'failed', `Could not persist the Agent OS chat run: ${error instanceof Error ? error.message : String(error)}`)
      throw error
    }
    return process
  }

  attachInteractiveAbort(conversationId: string, processId: string, abort: () => void): void {
    const active = this.interactiveRuns.get(conversationId)
    if (active?.processId === processId) active.abort = abort
  }

  async finishInteractive(processId: string, status: Extract<RuntimeProcessStatus, 'completed' | 'failed' | 'cancelled'>, detail?: string): Promise<void> {
    await this.transitionStores(processId, status, detail)
    this.interactiveRuns.forEach((run, conversationId) => {
      if (run.processId === processId) activeRunRegistry.transition('scheduler-interactive', conversationId, status, detail)
    })
    this.interactiveRuns.forEach((run, conversationId) => {
      if (run.processId === processId) this.interactiveRuns.delete(conversationId)
    })
  }

  async cancelInteractive(conversationId: string, detail = 'Stopped by the user.'): Promise<boolean> {
    const run = this.interactiveRuns.get(conversationId)
    if (!run) return false
    run.abort?.()
    activeRunRegistry.transition('scheduler-interactive', conversationId, 'cancelling', detail)
    this.interactiveRuns.delete(conversationId)
    await this.transitionStores(run.processId, 'cancelled', detail)
    return true
  }

  async cancelTask(conversationId: string, kind?: TaskKind, detail = 'Stopped by the user.'): Promise<boolean> {
    const cancelled = this.taskQueue.cancel(conversationId, kind)
    const ownership = activeRunRegistry.list(conversationId).find(entry => entry.kind === 'scheduler-task')
    if (ownership && !['completed', 'failed', 'cancelled'].includes(ownership.status)) activeRunRegistry.transition('scheduler-task', conversationId, 'cancelling', detail)
    const process = this.taskProcesses.get(conversationId)
    const runtimeKind = kind === 'expert' ? 'team' : kind === 'goal' ? 'goal' : kind === 'delivery' ? 'delivery' : undefined
    const processMatches = Boolean(process && (!runtimeKind || process.kind === runtimeKind))
    if (processMatches && process) {
      await this.transitionStores(process.processId, 'cancelled', detail)
      this.taskProcesses.delete(conversationId)
    }
    return cancelled || processMatches
  }

  async transitionTask(
    conversationId: string,
    kind: Extract<RuntimeProcessKind, 'goal' | 'team'>,
    status: RuntimeProcessStatus,
    detail?: string,
  ): Promise<void> {
    const process = this.taskProcesses.get(conversationId)
    if (process && process.kind === kind) {
      await this.transitionStores(process.processId, status, detail)
      if (!['queued', 'running', 'paused'].includes(status)) this.taskProcesses.delete(conversationId)
      return
    }
    const transitioned = await this.runtimeKernel.transitionConversation(conversationId, kind, status, detail)
    if (transitioned) await this.transitionStores(transitioned.id, status, detail)
  }

  async startChild(input: AgentOsInteractiveInput & { kind: Extract<RuntimeProcessKind, 'goal' | 'team'> }): Promise<RuntimeKernelProcess> {
    const resourceKey = input.resourceKey?.trim()
    if (resourceKey && !this.taskQueue.reserveResource(resourceKey)) {
      throw new Error(`Resource ${resourceKey} is already in use by another Agent OS run.`)
    }
    try {
      const process = await this.runtimeKernel.start({
        conversationId: input.conversationId,
        kind: input.kind,
        agentId: input.agentId,
        workspaceId: input.workspaceId,
        resourceKeys: resourceKey ? [resourceKey] : undefined,
        summary: input.summary,
        supersede: false,
      })
      if (resourceKey) this.childResources.set(process.id, resourceKey)
      await this.persistRun(process, 'running', 'checkpointed-manual')
      return process
    } catch (error) {
      if (resourceKey) this.taskQueue.releaseResource(resourceKey)
      throw error
    }
  }

  async finishProcess(processId: string, status: Extract<RuntimeProcessStatus, 'completed' | 'failed' | 'cancelled'>, detail?: string): Promise<void> {
    await this.transitionStores(processId, status, detail)
    this.releaseChildResource(processId)
  }

  async transitionConversation(
    conversationId: string,
    kind: RuntimeProcessKind,
    status: RuntimeProcessStatus,
    detail?: string,
  ): Promise<void> {
    const process = await this.runtimeKernel.transitionConversation(conversationId, kind, status, detail)
    if (process) {
      await this.transitionStores(process.id, status, detail)
      if (this.isTerminal(status)) this.releaseChildResource(process.id)
    }
  }

  private releaseChildResource(processId: string): void {
    const resourceKey = this.childResources.get(processId)
    if (!resourceKey) return
    this.childResources.delete(processId)
    this.taskQueue.releaseResource(resourceKey)
  }

  private async transitionStores(processId: string, status: RuntimeProcessStatus, detail?: string, metrics?: import('./task-execution-queue').TaskExecutionMetrics): Promise<void> {
    await this.lifecycle.transition(processId, status, detail, metrics)
  }

  registerRecoveryHandler(kind: RuntimeProcessKind, handler: RecoveryHandler): void {
    this.recoveryHandlers.set(kind, handler)
  }

  async recoverQueued(context: unknown): Promise<string[]> {
    if (!this.runtimeRuns) return []
    const recovered: string[] = []
    for (const run of await this.runtimeRuns.listRecoverable()) {
      if (this.recoveringRuns.has(run.id)) continue
      const handler = this.recoveryHandlers.get(run.kind)
      if (!handler) continue
      let accepted = false
      this.recoveringRuns.add(run.id)
      try {
        if (this.agentRunEvents && run.status === 'interrupted') {
          const summary = await this.agentRunEvents.recoverySummary(run.id)
          run.payload = { ...run.payload, recoverySummary: summary }
          if (summary.requiresManualReview) {
            await this.runtimeRuns.save({
              ...run, recoveryMode: 'checkpointed-manual',
              detail: '中断前的操作可能已生效，或执行日志不完整。请先核对实际结果，再从任务检查点手动继续；本次未自动重跑。',
            })
            this.recoveringRuns.delete(run.id)
            continue
          }
        }
        accepted = await handler(run, context)
      } catch (error) {
        await this.runtimeRuns.save({
          ...run,
          status: 'failed',
          detail: `Recovery failed: ${error instanceof Error ? error.message : String(error)}`,
        })
        this.recoveringRuns.delete(run.id)
        continue
      }
      this.recoveringRuns.delete(run.id)
      if (!accepted) continue
      await this.runtimeRuns.save({
        ...run,
        status: 'replayed',
        recoveryCount: run.recoveryCount + 1,
        lastRecoveryAt: Date.now(),
        detail: 'Replayed into a new Agent OS run after application restart.',
      })
      recovered.push(run.conversationId)
    }
    return recovered
  }

  private async persistRun(
    process: RuntimeKernelProcess,
    status: RuntimeRunDescriptor['status'],
    recoveryMode: RuntimeRunDescriptor['recoveryMode'],
    payload?: RuntimeRunPayload,
  ): Promise<void> {
    await this.runtimeRuns?.save({
      id: process.id,
      conversationId: process.conversationId,
      kind: process.kind,
      status,
      workspaceId: process.workspaceId,
      resourceKeys: process.resourceKeys || [],
      payload,
      recoveryMode,
      idempotencyKey: payload?.idempotencyKey || process.id,
      createdAt: process.startedAt,
      updatedAt: process.updatedAt,
      recoveryCount: 0,
      detail: process.summary,
    })
  }

  private toRuntimeStatus(state: TaskQueueUpdate['state']): Extract<RuntimeProcessStatus, 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'> {
    if (state === 'running') return 'running'
    if (state === 'completed') return 'completed'
    if (state === 'failed') return 'failed'
    if (state === 'cancelled') return 'cancelled'
    return 'queued'
  }

  private toRegistryStatus(state: TaskQueueUpdate['state']): ActiveRunStatus {
    if (state === 'retrying') return 'queued'
    return this.toRuntimeStatus(state)
  }

  private detailForUpdate(update: TaskQueueUpdate): string | undefined {
    if (update.state === 'running') return 'Agent OS scheduler admitted this run for execution.'
    if (update.state === 'retrying') return update.error || 'Execution will retry automatically.'
    if (update.state === 'failed') return update.error || 'Execution failed.'
    if (update.state === 'cancelled') return 'Execution was cancelled.'
    return undefined
  }

  private isTerminal(state: TaskQueueUpdate['state'] | RuntimeProcessStatus): boolean {
    return state === 'completed' || state === 'failed' || state === 'cancelled'
  }
}

let scheduler: AgentOsScheduler | undefined

export function getAgentOsScheduler(): AgentOsScheduler {
  if (!scheduler) scheduler = new AgentOsScheduler(getStorage().runtimeKernel, 2, getStorage().runtimeRuns, getStorage().conversations, getStorage().agentRunEvents)
  return scheduler
}
