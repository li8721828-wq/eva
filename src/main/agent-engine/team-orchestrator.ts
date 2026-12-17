import type { ExecutionEngineConfig } from '../../shared/types/execution-engine'
import type { LLMProvider } from '../providers/base-provider'
import type { ToolRegistry, FileService, TerminalService } from '../tools/index'
import type { AgentConfig, AgentModelCandidate, AgentModelPreference } from '../../shared/types/agent'
import type { DynamicAgentProfile, TaskPlan, SubTask, TeamEvent, TaskStatus } from '../../shared/types/task'
import type { ChatMessage } from '../../shared/types/conversation'
import type { ChatMessageInput } from '../../shared/types/provider'
import { AgentRunner } from './agent-runner'
import type { ExecutionPolicy } from '../services/execution-policy'
import { ContextManager } from './context'
import { v4 as uuidv4 } from 'uuid'
import type { FileAccessGrant } from '../../shared/types/file-access'
import type { ModelPool } from '../../shared/types/model-pool'
import type { ProviderRegistry } from '../providers'
import { inferModelCapabilities } from '../../shared/model-capabilities'
import XLSX from 'xlsx'
import type { AgentRunEventStore } from '../storage/agent-run-event-store'
import { toolRuntimePolicy } from './tool-runtime-policy'
import { validateTeamPlan } from './team-plan-validation'

export function validateTextArtifact(filePath: string, content: string, needsSources = false): string[] {
  const failures: string[] = []
  const extension = filePath.split('.').pop()?.toLowerCase() || ''
  if (/<\|\s*DSML\s*\||<\|\s*tool_calls\s*\|>|(?:^|\s)invoke\s+name\s*=/.test(content)) {
    failures.push(`${filePath}: contains unparsed tool-protocol markup`)
  }
  // Small valid data/config files are legitimate (for example `{}`); apply
  // the readability threshold to prose and source artifacts only.
  if (content.trim().length < 20 && !['json', 'yaml', 'yml'].includes(extension)) {
    failures.push(`${filePath}: content is too short to be a usable artifact`)
  }
  if (['md', 'markdown'].includes(extension) && !/^\s*#{1,6}\s+\S+/m.test(content)) {
    failures.push(`${filePath}: Markdown has no heading`)
  }
  if (extension === 'json') {
    try { JSON.parse(content) } catch { failures.push(`${filePath}: invalid JSON`) }
  }
  const codeExtensions = ['js', 'jsx', 'ts', 'tsx', 'py', 'java', 'go', 'rs', 'c', 'cpp', 'h', 'cs', 'rb', 'php', 'swift']
  if (codeExtensions.includes(extension) && !/(?:\b(?:function|class|const|let|var|import|export|def|return|package|public|private|func)\b|[{}();])/m.test(content)) {
    failures.push(`${filePath}: code has no recognizable executable structure`)
  }
  if (['yaml', 'yml'].includes(extension) && !/(?:^|\n)\s*(?:[^:#\n]+:\s*\S|[-*]\s+\S)/m.test(content)) {
    failures.push(`${filePath}: YAML has no mapping or list entry`)
  }
  if (needsSources && ['md', 'markdown', 'txt'].includes(extension) && !/(https?:\/\/|来源|引用|source|reference)/i.test(content)) {
    failures.push(`${filePath}: research artifact has no source or reference section`)
  }
  return failures
}

export interface TeamOrchestratorConfig extends ExecutionPolicy {
  executionEngine?: ExecutionEngineConfig
  eventStore?: AgentRunEventStore
  conversationId?: string
  leader: AgentConfig
  workers: AgentConfig[]
  /** Resolves each agent's saved model connection at execution time. */
  providerForAgent: (agent: AgentConfig) => LLMProvider | undefined
  /** Active chat model used as a fallback for built-in agents without assigned candidates. */
  fallbackModel?: AgentModelCandidate
  toolRegistry: ToolRegistry
  contextManager: ContextManager
  workspacePath: string
  fileAccessGrants?: FileAccessGrant[]
  fullFilesystemAccess?: boolean
  fileService: FileService
  terminalService: TerminalService
  modelPools?: ModelPool[]
  providerRegistry?: ProviderRegistry
  /** Creates a persisted, isolated conversation for an assigned worker. */
  createWorkerConversation?: (subtask: SubTask, worker: AgentConfig) => Promise<string>
  /** Receives worker events for persistence without exposing the worker's context to other agents. */
  onWorkerEvent?: (subtask: SubTask, worker: AgentConfig, event: import('../../shared/types/agent').AgentEvent) => Promise<void>
  /** Upper bound for concurrently running subtasks in one dependency layer. */
  maxParallelSubtasks?: number
  /** Maximum concurrent subtasks assigned to the same agent conversation. */
  maxParallelPerAgent?: number
  maxSubtasks?: number
}

export interface TeamRunParams {
  parentRunId?: string
  goal: string
  messages?: ChatMessage[]
  /** Reuse the persisted plan so completed subtasks are never run again. */
  plan?: TaskPlan
}

export function evaluateTaskPlanStatus(subtasks: SubTask[]): 'completed' | 'failed' {
  return subtasks.length > 0 && subtasks.every((subtask) => subtask.status === 'completed') ? 'completed' : 'failed'
}

export class TeamOrchestrator {
  private config: TeamOrchestratorConfig
  private abortController: AbortController | null = null
  private isRunning = false
  private currentRunners: Map<string, AgentRunner> = new Map()
  private assignmentCursor: Map<string, number> = new Map()
  private dynamicWorkers: Map<string, AgentConfig> = new Map()
  private feedback: Array<{ content: string; createdAt: number }> = []
  private isPaused = false
  private parentRunId: string | undefined


  constructor(config: TeamOrchestratorConfig) {
    this.config = config
  }

  /**
   * Execute expert team mode:
   * 1. Leader creates task plan
   * 2. Assign workers to subtasks
   * 3. Execute dependency-safe subtasks concurrently when their declared
   *    resource scopes do not overlap. Conflicting work is serialized.
   * 4. Leader summarizes results
   */
  async *run(params: TeamRunParams): AsyncGenerator<TeamEvent> {
    if (this.isRunning) {
      yield { type: 'error', error: 'TeamOrchestrator is already running' }
      return
    }

    this.isRunning = true
    this.parentRunId = params.parentRunId
    this.abortController = new AbortController()
    this.assignmentCursor.clear()
    this.dynamicWorkers.clear()
    const signal = this.abortController.signal

    try {
      // Step 1: Leader creates task plan
      yield { type: 'task_created', subtaskId: '' }

      const plan = params.plan
        ? {
            ...params.plan,
            status: 'in_progress' as TaskStatus,
            subtasks: params.plan.subtasks.map((subtask) => ({ ...subtask, toolCalls: subtask.toolCalls ? [...subtask.toolCalls] : undefined })),
          }
        : await this.createTaskPlan(params.goal, params.messages)
      if (signal.aborted) {
        yield { type: 'done', cancelled: true }
        return
      }

      validateTeamPlan(plan.subtasks)
      yield { type: 'plan_created', plan }
      this.registerDynamicWorkers(plan.dynamicAgents || [])

      // A persisted plan may claim that a subtask completed even though its
      // output artifact was never written (for example after a model stopped
      // at a prose-only summary). Revalidate those outputs before allowing
      // dependent work to proceed.
      await this.invalidateMissingCompletedArtifacts(plan)

      // Step 2: Assign workers & execute
      const completedResults = new Map(
        plan.subtasks
          .filter((subtask) => subtask.status === 'completed' && subtask.result)
          .map((subtask) => [subtask.id, subtask.result!] as const)
      )

      // Get execution order (batches based on dependencies)
      const completedIds = plan.subtasks
        .filter((subtask) => subtask.status === 'completed')
        .map((subtask) => subtask.id)
      const batches = this.getExecutionOrder(
        plan.subtasks.filter((subtask) => subtask.status !== 'completed'),
        completedIds,
      )

      for (const batch of batches) {
        if (signal.aborted) break
        await this.waitForResume(signal)
        if (signal.aborted) break

        // Assign independently named workers and resolve the model that will
        // actually execute each subtask before exposing the assignment.
        const assigned = [] as Array<{ subtask: SubTask; worker: AgentConfig }>
        for (const subtask of batch) {
          const baseWorker = this.selectExecutionAgent(this.assignWorker(subtask), subtask)
          subtask.requiredTools = this.inferRequiredTools(subtask)
          const configured = this.configureWorkerForTask(baseWorker, subtask)
          const worker = configured.worker
          subtask.assignedAgentId = worker.id
          subtask.assignedAgentName = worker.name
          subtask.assignedProviderId = worker.providerId
          subtask.assignedModel = worker.model
          subtask.isDynamicAgent = Boolean(worker.taskScoped)
          subtask.configuredTools = [...worker.tools]
          subtask.configurationWarnings = configured.missing.length
            ? [`Unavailable required tools: ${configured.missing.join(', ')}`]
            : undefined
          subtask.status = 'pending'
          yield {
            type: 'task_assigned',
            subtaskId: subtask.id,
            subtask: { ...subtask },
            agentId: worker.id,
            agentName: worker.name,
          }
          const blockedDependencies = subtask.dependencies
            .map((dependencyId) => plan.subtasks.find((candidate) => candidate.id === dependencyId))
            .filter((dependency) => !dependency || dependency.status !== 'completed')
          if (blockedDependencies.length) {
            const dependencyLabel = blockedDependencies
              .map((dependency) => dependency ? `${dependency.title} (${dependency.status})` : 'unknown dependency')
              .join(', ')
            subtask.status = 'failed'
            subtask.result = `This task cannot start because its dependencies are not completed: ${dependencyLabel}.`
            subtask.completedAt = Date.now()
            yield {
              type: 'task_failed',
              subtaskId: subtask.id,
              subtask: { ...subtask },
              agentId: worker.id,
              agentName: worker.name,
              error: subtask.result,
            }
            continue
          }
          if (configured.missing.length) {
            subtask.status = 'failed'
            subtask.result = `This task cannot start because the team has not authorized: ${configured.missing.join(', ')}.`
            subtask.completedAt = Date.now()
            yield {
              type: 'task_failed',
              subtaskId: subtask.id,
              subtask: { ...subtask },
              agentId: worker.id,
              agentName: worker.name,
              error: subtask.result,
            }
            continue
          }
          if (this.config.createWorkerConversation && !subtask.agentConversationId) {
            subtask.agentConversationId = await this.config.createWorkerConversation(subtask, worker)
          }
          assigned.push({ subtask, worker })
        }

        // Run the whole dependency-safe layer through one resource-aware
        // scheduler. It fills available slots dynamically; overlapping
        // resource keys wait, while disjoint tasks execute concurrently.
        for await (const event of this.executeConcurrentBatch(assigned, plan, completedResults)) yield event
      }

      if (signal.aborted) {
        yield { type: 'done', cancelled: true }
        return
      }

      await this.waitForResume(signal)
      if (signal.aborted) {
        yield { type: 'done', cancelled: true }
        return
      }

      // A plan is complete only when every subtask has a verified completed
      // result. A failed, blocked, or still-pending subtask must keep the plan
      // failed so the UI and resumable task state cannot claim success.
      const incomplete = plan.subtasks.filter((subtask) => subtask.status !== 'completed')
      if (evaluateTaskPlanStatus(plan.subtasks) !== 'completed') {
        plan.status = 'failed'
        const detail = incomplete.map((subtask) => `${subtask.title} (${subtask.status})`).join(', ')
        yield { type: 'error', error: `Team plan did not complete because ${incomplete.length} subtask(s) remain unresolved: ${detail}.` }
        yield { type: 'done' }
        return
      }

      // Step 3: Leader summarizes
      const summary = await this.summarizeResults(plan, completedResults)
      if (signal.aborted) {
        yield { type: 'done', cancelled: true }
        return
      }

      plan.status = 'completed'
      yield { type: 'summary', summary, plan }
      yield { type: 'done' }
    } catch (err: any) {
      if (signal.aborted) {
        yield { type: 'done', cancelled: true }
      } else {
        yield { type: 'error', error: err?.message ?? String(err) }
        yield { type: 'done' }
      }
    } finally {
      this.isRunning = false
      this.isPaused = false
      this.abortController = null
      this.currentRunners.clear()
    }
  }

  abort(): void {
    if (this.abortController && !this.abortController.signal.aborted) {
      this.abortController.abort()
    }
    // Abort all running subtask runners
    for (const [, runner] of this.currentRunners) {
      runner.abort()
    }
  }

  get running(): boolean {
    return this.isRunning
  }

  /** Human guidance is shared with work that has not started yet. */
  addFeedback(content: string): void {
    const trimmed = content.trim()
    if (!trimmed) return
    this.feedback = [...this.feedback.slice(-7), { content: trimmed, createdAt: Date.now() }]
  }

  pause(): void {
    this.isPaused = true
  }

  resume(): void {
    this.isPaused = false
  }

  get paused(): boolean {
    return this.isPaused
  }

  private async waitForResume(signal: AbortSignal): Promise<void> {
    while (this.isPaused && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }

  private isReadOnlyWorker(worker: AgentConfig): boolean {
    return !worker.tools.some((tool) => toolRuntimePolicy(tool).mutatesWorkspace)
  }

  private resourceKeysFor(subtask: SubTask, worker: AgentConfig): Set<string> {
    const declared = (subtask.resourceKeys || []).map((key) => key.trim().toLowerCase()).filter(Boolean)
    if (declared.length) return new Set(declared)
    // Legacy plans did not carry resource scopes. Keep their mutating work
    // safe by treating the whole workspace as one implicit resource, while
    // allowing legacy read-only work to run concurrently.
    return this.isReadOnlyWorker(worker) ? new Set() : new Set(['workspace'])
  }

  /**
   * Configure a task-scoped worker without changing the saved Agent profile.
   * The leader may grant only tools already authorized for another member of
   * this team and registered in the runtime; unknown or globally unavailable
   * tools stay blocked and produce a truthful assignment failure.
   */
  private configureWorkerForTask(worker: AgentConfig, subtask: SubTask): { worker: AgentConfig; missing: string[] } {
    const authorizedTeamTools = new Set(
      [this.config.leader, ...this.config.workers]
        .flatMap((agent) => agent.tools)
        .filter((tool) => this.config.toolRegistry.has(tool)),
    )
    const required = [...new Set(this.inferRequiredTools(subtask).map((tool) => tool.trim()).filter(Boolean))]
    const missing = required.filter((tool) => !authorizedTeamTools.has(tool))
    const granted = required.filter((tool) => authorizedTeamTools.has(tool))
    return {
      // Output-producing subtasks need room for the final write and
      // verification pass after research/tool calls. Keep the saved profile
      // unchanged while granting a larger task-scoped budget.
      worker: {
        ...worker,
        tools: [...new Set([...worker.tools, ...granted])],
        maxIterations: required.includes('write_file')
          ? Math.max(worker.maxIterations || 0, 24)
          : worker.maxIterations,
      },
      missing,
    }
  }

  private inferRequiredTools(subtask: SubTask): string[] {
    const text = `${subtask.title} ${subtask.description}`.toLowerCase()
    const inferred: string[] = [...(subtask.requiredTools || [])]
    if (/(xlsx|xls|ods|spreadsheet|表格|工作簿)/i.test(text)) inferred.push('spreadsheet')
    if (/(write|create|generate|save|modify|edit|update|export|落盘|写入|生成|创建|修改|编辑|保存|导出|交付文件)/i.test(text)) inferred.push('write_file')
    // Fact-checking is a two-step capability: a search snippet is not source
    // evidence. Always grant page reading alongside search so reviewers can
    // verify the cited source instead of repeatedly requesting an unavailable
    // read_web_page call at the end of the task.
    if (/(网页|网站|url|web|在线资料|新闻|市场调研|外部资料|事实核查|事实标注|来源|引用|证据|真实性)/i.test(text)) {
      inferred.push('web_search', 'read_web_page')
    }
    if (inferred.includes('web_search')) inferred.push('read_web_page')
    return [...new Set(inferred.map((tool) => tool.trim()).filter(Boolean))]
  }

  private partitionByResourceConflicts(
    assignments: Array<{ subtask: SubTask; worker: AgentConfig }>,
  ): Array<Array<{ subtask: SubTask; worker: AgentConfig }>> {
    const groups: Array<Array<{ subtask: SubTask; worker: AgentConfig }>> = []
    for (const assignment of assignments) {
      if (assignment.subtask.parallelizable === false) {
        groups.push([assignment])
        continue
      }
      const keys = this.resourceKeysFor(assignment.subtask, assignment.worker)
      const group = groups.find((candidate) => candidate.every((item) => {
        if (item.subtask.parallelizable === false) return false
        const otherKeys = this.resourceKeysFor(item.subtask, item.worker)
        return keys.size === 0 || otherKeys.size === 0 || ![...keys].some((key) => otherKeys.has(key))
      }))
      if (group) group.push(assignment)
      else groups.push([assignment])
    }
    return groups
  }

  private selectExecutionAgent(worker: AgentConfig, subtask?: SubTask): AgentConfig {
    const candidates = [
      ...(worker.modelCandidates || []),
      { providerId: worker.providerId, model: worker.model },
      ...(worker.isBuiltIn && this.config.fallbackModel ? [this.config.fallbackModel] : []),
    ].filter((candidate, index, all) =>
      candidate.providerId && candidate.model
      && all.findIndex((item) => item.providerId === candidate.providerId && item.model === candidate.model) === index
    )

    const available = candidates.map((candidate) => ({
      candidate,
      provider: this.config.providerForAgent({ ...worker, providerId: candidate.providerId, model: candidate.model }),
    })).filter((item): item is { candidate: typeof candidates[number]; provider: LLMProvider } => Boolean(item.provider))
    if (!available.length) return worker

    // A task with tools must never be routed to a known embedding/rerank/
    // transcription endpoint just because it happens to be configured as a
    // candidate. Keep unknown custom gateways eligible; AgentRunner will issue
    // the final protocol-aware diagnostic if the provider rejects the call.
    const toolCapable = worker.tools.length > 0
      ? available.filter((item) => inferModelCapabilities(item.provider.type, item.candidate.model).supportsTools !== false)
      : available
    const routable = toolCapable.length > 0 ? toolCapable : available

    const role = subtask?.assignedRole || worker.role
    const preference = worker.modelPreference
    const taskText = `${subtask?.title || ''} ${subtask?.description || ''}`.toLowerCase()
    const score = (item: typeof routable[number]): number => {
      const model = item.candidate.model.toLowerCase()
      let value = 0
      if (role === 'coder' && /(coder|code|dev|qwen)/.test(model)) value += 6
      if (role === 'researcher' && /(search|research|chat|sonnet|gpt|gemini)/.test(model)) value += 4
      if ((role === 'reviewer' || role === 'tester') && /(reason|r1|sonnet|gpt-4|pro)/.test(model)) value += 5
      if (/(refactor|implement|debug|test)/.test(taskText) && /(code|coder|dev|qwen)/.test(model)) value += 3
      if (/(analy[sz]e|research|document|summari[sz]e)/.test(taskText) && /(chat|sonnet|gpt|gemini)/.test(model)) value += 2
      if (preference === 'coding' && /(coder|code|dev|qwen)/.test(model)) value += 8
      if (preference === 'research' && /(search|research|chat|sonnet|gpt|gemini)/.test(model)) value += 8
      if (preference === 'reasoning' && /(reason|r1|sonnet|gpt-4|pro)/.test(model)) value += 8
      if (preference === 'fast' && /(flash|mini|haiku|lite|turbo)/.test(model)) value += 8
      return value
    }

    const selected = routable.reduce((best, candidate) => score(candidate) > score(best) ? candidate : best)
    return { ...worker, providerId: selected.candidate.providerId, model: selected.candidate.model }
  }

  private async *executeWithRetry(
    subtask: SubTask,
    worker: AgentConfig,
    plan: TaskPlan,
    completedResults: Map<string, string>
  ): AsyncGenerator<TeamEvent> {
    const maxAttempts = 2
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (this.abortController?.signal.aborted) return
      const candidateWorker = attempt > 1 ? this.selectReplacementWorker(worker) : worker
      const executionAgent = this.selectExecutionAgent(candidateWorker, subtask)

      subtask.status = 'in_progress'
      subtask.startedAt = subtask.startedAt || Date.now()
      subtask.attempt = attempt
      plan.subtasks = plan.subtasks.map((item) => item.id === subtask.id ? { ...subtask } : item)
      yield {
        type: 'task_progress',
        subtaskId: subtask.id,
        subtask: { ...subtask },
        agentId: executionAgent.id,
        agentName: executionAgent.name,
        progress: attempt === 1 ? `Starting: ${subtask.title}` : `Retrying (${attempt}/${maxAttempts}): ${subtask.title}`,
      }

      let failure = ''
      try {
        for await (const event of this.executeSubtask(subtask, executionAgent, plan, completedResults)) {
          if (event.type === 'task_failed') failure = event.error || 'Subtask failed'
          yield { ...event, agentId: event.agentId || executionAgent.id, agentName: event.agentName || executionAgent.name }
        }
      } catch (error: any) {
        failure = error?.message ?? String(error)
      }

      if ((subtask as { status: TaskStatus }).status === 'completed') {
        completedResults.set(subtask.id, subtask.result || '')
        plan.subtasks = plan.subtasks.map((item) => item.id === subtask.id ? { ...subtask } : item)
        return
      }

      const attemptedAction = subtask.toolCalls?.some((call) => toolRuntimePolicy(call.name, call.arguments).kind === 'action')
      if (attemptedAction || !this.isRetryableSubtaskFailure(failure)) break
      if (attempt < maxAttempts) {
        yield {
          type: 'task_progress',
          subtaskId: subtask.id,
          subtask: { ...subtask },
          agentId: executionAgent.id,
          agentName: executionAgent.name,
          progress: `Attempt ${attempt} failed; retrying once. ${failure}`,
        }
      }
    }

    plan.subtasks = plan.subtasks.map((item) => item.id === subtask.id ? { ...subtask } : item)
  }

  private selectReplacementWorker(current: AgentConfig): AgentConfig {
    const sameRole = this.config.workers.find((candidate) => candidate.id !== current.id && candidate.role === current.role)
    return sameRole || this.config.workers.find((candidate) => candidate.id !== current.id) || current
  }

  private isRetryableSubtaskFailure(message: string): boolean {
    return /(timeout|timed out|rate.?limit|too many requests|network|fetch failed|econn|connection (?:closed|reset|aborted)|temporarily unavailable|\b5(?:02|03|04)\b|required task artifact was not created|artifact.*missing|task artifact validation failed)/i.test(message)
  }

  private async *executeConcurrentBatch(
    assignments: Array<{ subtask: SubTask; worker: AgentConfig }>,
    plan: TaskPlan,
    completedResults: Map<string, string>
  ): AsyncGenerator<TeamEvent> {
    const queued: TeamEvent[] = []
    let completed = 0
    let active = 0
    const pending = [...assignments]
    const totalAssignments = assignments.length
    const activeAssignments: Array<{ subtask: SubTask; worker: AgentConfig; keys: Set<string>; exclusive: boolean }> = []
    let notify: (() => void) | undefined

    const push = (event: TeamEvent): void => {
      queued.push(event)
      notify?.()
      notify = undefined
    }

    const maxConcurrency = Math.max(1, Math.min(assignments.length || 1, this.config.maxParallelSubtasks ?? 4))
    const canStart = (assignment: { subtask: SubTask; worker: AgentConfig }): boolean => {
      if (activeAssignments.some((item) => item.exclusive)) return false
      const agentLimit = Math.max(1, this.config.maxParallelPerAgent ?? 2)
      if (activeAssignments.filter((item) => item.worker.id === assignment.worker.id).length >= agentLimit) return false
      if (assignment.subtask.parallelizable === false) return active === 0
      const keys = this.resourceKeysFor(assignment.subtask, assignment.worker)
      return activeAssignments.every((item) => item.keys.size === 0 || keys.size === 0 || ![...keys].some((key) => item.keys.has(key)))
    }

    const runners: Promise<void>[] = []
    const launch = (): void => {
      while (active < maxConcurrency && pending.length > 0) {
        const candidateIndex = pending.findIndex((item) => canStart(item))
        if (candidateIndex < 0) return
        const candidate = pending.splice(candidateIndex, 1)[0]
        active += 1
        const slot = { subtask: candidate.subtask, worker: candidate.worker, keys: this.resourceKeysFor(candidate.subtask, candidate.worker), exclusive: candidate.subtask.parallelizable === false }
        activeAssignments.push(slot)
        const runner = (async () => {
          try {
            for await (const event of this.executeWithRetry(candidate.subtask, candidate.worker, plan, completedResults)) push(event)
          } finally {
            active -= 1
            completed += 1
            const index = activeAssignments.indexOf(slot)
            if (index >= 0) activeAssignments.splice(index, 1)
            launch()
            notify?.()
            notify = undefined
          }
        })()
        runners.push(runner)
      }
    }

    launch()

    while (completed < totalAssignments || queued.length > 0) {
      const event = queued.shift()
      if (event) {
        yield event
        continue
      }
      if (active === 0 && pending.length > 0) launch()
      await new Promise<void>((resolve) => { notify = resolve })
    }

    await Promise.all(runners)
  }

  // ─── Internal ────────────────────────────────────────────────────────────

  /**
   * Leader analyzes the goal and generates a TaskPlan via LLM.
   */
  private async createTaskPlan(
    goal: string,
    messages?: ChatMessage[]
  ): Promise<TaskPlan> {
    const leader = this.selectExecutionAgent(this.config.leader)
    const provider = this.config.providerForAgent(leader)
    if (!provider) {
      throw new Error(`The leader connection for ${leader.name} is unavailable. Configure or enable its model connection.`)
    }
    const maxSubtasks = this.config.maxSubtasks ?? 10
    const teamDirectory = this.config.workers.length
      ? this.config.workers.map((worker) => {
          const candidates = worker.modelCandidates?.length
            ? worker.modelCandidates.map((candidate) => `${candidate.providerId}/${candidate.model}`).join(', ')
            : `${worker.providerId}/${worker.model}`
          return `- ${worker.name} (${worker.role}): ${candidates}`
        }).join('\n')
      : '- No specialist workers are configured; the leader must complete the work directly.'
    const availableToolNames = [...new Set([this.config.leader, ...this.config.workers].flatMap((agent) => agent.tools))]
    const modelDirectory = [...new Set([
      this.config.leader,
      ...this.config.workers,
    ].flatMap((agent) => [
      ...(agent.modelCandidates || []).map((candidate) => `${candidate.providerId}/${candidate.model}`),
      `${agent.providerId}/${agent.model}`,
    ]))].join(', ')
    const durableMemory = this.config.contextManager.getDurableMemory()

    const planningPrompt = `You are a team leader. Analyze the following goal and create a task plan.

Goal: ${goal}

Available team members and their candidate models:
${teamDirectory}

Tools available for task-scoped members: ${availableToolNames.join(', ') || 'none'}
Configured model connections available for task-scoped members: ${modelDirectory || 'none'}

${messages && messages.length > 0 ? `Recent conversation context:\n${messages.slice(-4).map((m) => `${m.role}: ${m.content.slice(0, 500)}`).join('\n')}\n` : ''}
${durableMemory ? `\n${durableMemory}\n` : ''}

Create a JSON plan with the following structure:
{
  "subtasks": [
    {
      "id": "task-1",
      "title": "Brief title",
      "description": "Detailed description of what needs to be done",
      "dependencies": [],
      "resourceKeys": ["logical-file-or-dataset"],
      "parallelizable": true,
      "requiredTools": ["only tools genuinely needed by this task"],
      "assignedRole": "researcher|coder|reviewer|tester",
      "assignedAgentProfileId": "optional-custom-agent-id"
    }
  ],
  "agentProfiles": [
    {
      "id": "optional-custom-agent-id",
      "name": "Role Name",
      "description": "A concise responsibility statement",
      "systemPrompt": "Focused operating instructions for this specialist",
      "tools": ["only names from the available tool list"],
      "modelPreference": "reasoning|coding|research|fast"
    }
  ]
}

Rules:
- Break the goal into 2-8 concrete subtasks
- Each subtask should be independently executable
- Set dependencies correctly (e.g., review depends on implementation)
- Mark independent work with parallelizable=true. Use resourceKeys for every file, dataset, service, or shared output that a task may modify or depend on. Tasks with different resourceKeys can run at the same time; overlapping keys are serialized.
- If a task has no safe resource boundary, set parallelizable=false or use resourceKeys=["workspace"].
- When one role owns several independent slices, create separate subtasks with the same assignedRole and distinct resourceKeys. Eva creates one isolated child conversation per subtask, so those slices can run in parallel and report back independently.
- Declare requiredTools for every operation the subtask must perform (for example write_file, spreadsheet, read_file, web_search). The leader will configure the assigned worker from the team's already authorized tool set before creating its child conversation.
- Assign appropriate roles (researcher, coder, reviewer, tester)
- Only assign a role that exists in the available team directory; otherwise use the closest available role
- If none of the existing members fits a specialized responsibility, define a task-scoped agent in agentProfiles and reference its id from assignedAgentProfileId. Do not create one merely to rename an existing role.
- Task-scoped agents must use only listed tools and configured model connections. They are isolated workers that return a concrete handoff to the leader.
- Maximum ${maxSubtasks} subtasks
- Output ONLY the JSON, no other text`

    const messages_: ChatMessageInput[] = [
      { role: 'system', content: leader.systemPrompt },
      { role: 'user', content: planningPrompt },
    ]

    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await provider.chatComplete(
        {
          model: leader.model,
          messages: messages_,
          temperature: leader.temperature,
        },
        this.abortController?.signal
      )

      try {
        // Parse the plan from LLM response
        let parsedSubtasks: Array<{
          id: string
          title: string
          description: string
          dependencies: string[]
          resourceKeys?: string[]
          parallelizable?: boolean
          priority?: number
          requiredTools?: string[]
          assignedRole: string
          assignedAgentProfileId?: string
        }> = []
        let parsedProfiles: Array<Partial<DynamicAgentProfile>> = []

        try {
          const jsonMatch = response.content.match(/\{[\s\S]*\}/)
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0])
            if (!Array.isArray(parsed.subtasks)) throw new Error('subtasks must be an array.')
            parsedSubtasks = parsed.subtasks
            parsedProfiles = Array.isArray(parsed.agentProfiles) ? parsed.agentProfiles : []
          }
        } catch {
          throw new Error('Return one JSON object containing a subtasks array.')
        }
        if (!parsedSubtasks.length || parsedSubtasks.length > maxSubtasks || parsedSubtasks.some(task => !task || typeof task !== 'object')) throw new Error(`Provide 1 to ${maxSubtasks} valid tasks.`)
        if (parsedSubtasks.some(task => typeof task.id !== 'string' || !task.id.trim() || !Array.isArray(task.dependencies))) throw new Error('Every task needs a nonempty ID and a dependencies array.')

        const planId = uuidv4()
        const now = Date.now()

        const validRoles = new Set(['researcher', 'coder', 'reviewer', 'tester'])
        const permittedToolSet = new Set([this.config.leader, ...this.config.workers].flatMap((agent) => agent.tools))
        const validPreferences = new Set<AgentModelPreference>(['reasoning', 'coding', 'research', 'fast'])
        const dynamicAgents: DynamicAgentProfile[] = parsedProfiles.slice(0, 4).map((profile, index) => {
          const id = String(profile.id || `specialist-${index + 1}`).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || `specialist-${index + 1}`
          const name = String(profile.name || `Specialist ${index + 1}`).trim().slice(0, 80) || `Specialist ${index + 1}`
          const tools = Array.isArray(profile.tools)
            ? profile.tools.filter((tool): tool is string => typeof tool === 'string' && permittedToolSet.has(tool)).slice(0, 12)
            : []
          return {
            id,
            name,
            description: String(profile.description || 'Task-scoped specialist').trim().slice(0, 240),
            systemPrompt: String(profile.systemPrompt || profile.description || 'Complete the assigned specialist task and report a concise handoff to the team leader.').trim().slice(0, 2000),
            tools: tools.length ? tools : this.config.leader.tools.filter((tool) => permittedToolSet.has(tool)),
            modelPreference: validPreferences.has(profile.modelPreference as AgentModelPreference)
              ? profile.modelPreference as AgentModelPreference
              : undefined,
          }
        })
        const dynamicProfileIds = new Set(dynamicAgents.map((profile) => profile.id))
        const dynamicProfileIdBySource = new Map(
          parsedProfiles.slice(0, 4).map((profile, index) => [
            String(profile.id || `specialist-${index + 1}`),
            dynamicAgents[index]?.id,
          ] as const).filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
        )
        const subtasks: SubTask[] = parsedSubtasks.slice(0, maxSubtasks).map((st) => ({
          id: st.id || `task-${uuidv4().slice(0, 8)}`,
          planId,
          title: st.title || 'Untitled task',
          description: st.description || '',
          status: 'pending' as TaskStatus,
          dependencies: Array.isArray(st.dependencies) ? st.dependencies : [],
          resourceKeys: Array.isArray(st.resourceKeys)
            ? st.resourceKeys.filter((key): key is string => typeof key === 'string' && key.trim().length > 0).map((key) => key.trim())
            : undefined,
          parallelizable: typeof st.parallelizable === 'boolean' ? st.parallelizable : undefined,
          priority: typeof st.priority === 'number' && Number.isFinite(st.priority) ? Math.max(-100, Math.min(100, Math.trunc(st.priority))) : undefined,
          requiredTools: Array.isArray(st.requiredTools)
            ? st.requiredTools.filter((tool): tool is string => typeof tool === 'string' && tool.trim().length > 0).map((tool) => tool.trim())
            : undefined,
          assignedRole: validRoles.has(st.assignedRole)
            ? st.assignedRole as SubTask['assignedRole']
            : undefined,
          assignedAgentProfileId: dynamicProfileIds.has(dynamicProfileIdBySource.get(st.assignedAgentProfileId || '') || '')
            ? dynamicProfileIdBySource.get(st.assignedAgentProfileId || '')
            : undefined,
        }))

        const plan: TaskPlan = {
          id: planId,
          goal,
          subtasks,
          createdAt: now,
          status: 'in_progress',
          dynamicAgents,
        }

        validateTeamPlan(plan.subtasks)
        return plan
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Invalid team plan.'
        if (attempt === 1) throw new Error(`Team plan validation failed after correction: ${reason}`)
        messages_.push({ role: 'user', content: `The plan was rejected before execution: ${reason}. Return a complete corrected plan with unique task IDs, existing dependencies and no cycles. No workers have run.` })
      }
    }
    throw new Error('Team planning did not complete.')
  }

  /**
   * Assign a worker based on the subtask's content.
   */
  private assignWorker(subtask: SubTask): AgentConfig {
    if (subtask.assignedAgentProfileId) {
      const dynamicWorker = this.dynamicWorkers.get(subtask.assignedAgentProfileId)
      if (dynamicWorker) return dynamicWorker
    }
    const text = `${subtask.title} ${subtask.description}`.toLowerCase()
    const workers = this.config.workers

    if (workers.length === 0) {
      // Fallback to leader if no workers available
      return this.config.leader
    }

    if (subtask.assignedRole) {
      const assignedWorker = this.nextWorkerForRole(subtask.assignedRole)
      if (assignedWorker) return assignedWorker
    }

    // Role-based matching
    const rolePatterns: Array<{ pattern: RegExp; role: string }> = [
      { pattern: /research|analyz|explor|investigat|understand/, role: 'researcher' },
      { pattern: /code|implement|write|fix|build|creat|develop|refactor/, role: 'coder' },
      { pattern: /review|check|audit|inspect|examine/, role: 'reviewer' },
      { pattern: /test|verify|validat|assert/, role: 'tester' },
    ]

    for (const { pattern, role } of rolePatterns) {
      if (pattern.test(text)) {
        const match = this.nextWorkerForRole(role)
        if (match) return match
      }
    }

    // Default: coder (or first available worker)
    return this.nextWorkerForRole('coder') || workers[0]
  }

  private nextWorkerForRole(role: string): AgentConfig | undefined {
    const candidates = this.config.workers.filter((worker) => worker.role === role)
    if (!candidates.length) return undefined
    const cursor = this.assignmentCursor.get(role) || 0
    this.assignmentCursor.set(role, cursor + 1)
    return candidates[cursor % candidates.length]
  }

  private registerDynamicWorkers(profiles: DynamicAgentProfile[]): void {
    const candidatePool = [this.config.leader, ...this.config.workers]
      .flatMap((agent) => [
        ...(agent.modelCandidates || []),
        { providerId: agent.providerId, model: agent.model },
      ])
      .filter((candidate, index, all) => candidate.providerId && candidate.model
        && all.findIndex((item) => item.providerId === candidate.providerId && item.model === candidate.model) === index)
    const fallback = this.config.fallbackModel || candidatePool[0] || { providerId: this.config.leader.providerId, model: this.config.leader.model }

    for (const profile of profiles) {
      this.dynamicWorkers.set(profile.id, {
        id: `task-agent-${uuidv4()}`,
        name: profile.name,
        description: profile.description,
        role: 'custom',
        systemPrompt: `You are ${profile.name}, a task-scoped specialist in a coordinated team.\n\n${profile.systemPrompt}\n\nWork only on your assigned subtask. Respect the available tools and permissions. Return concrete findings, artifacts, and risks for the team leader.`,
        providerId: fallback.providerId,
        model: fallback.model,
        modelCandidates: candidatePool,
        modelPreference: profile.modelPreference,
        tools: profile.tools,
        maxIterations: this.config.leader.maxIterations,
        temperature: this.config.leader.temperature,
        isBuiltIn: false,
        taskScoped: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    }
  }

  /**
   * Execute a single subtask using an AgentRunner.
   */
  private async *executeSubtask(
    subtask: SubTask,
    worker: AgentConfig,
    plan: TaskPlan,
    completedResults: Map<string, string>
  ): AsyncGenerator<TeamEvent> {
    const provider = this.config.providerForAgent(worker)
    if (!provider) {
      throw new Error(`The model connection for ${worker.name} is unavailable. Configure or enable its model connection.`)
    }

    const runner = new AgentRunner({
      executionEngine: this.config.executionEngine,
      eventStore: this.config.eventStore,
      automation: this.config.automation,
      requestToolApproval: this.config.requestToolApproval,
      conversationId: this.config.conversationId,
      agentConfig: worker,
      provider,
      toolRegistry: this.config.toolRegistry,
      contextManager: this.config.contextManager,
      workspacePath: this.config.workspacePath,
      fileAccessGrants: this.config.fileAccessGrants,
      fullFilesystemAccess: this.config.fullFilesystemAccess,
      fileService: this.config.fileService,
      terminalService: this.config.terminalService,
      modelPools: this.config.modelPools,
      providerRegistry: this.config.providerRegistry,
    })

    this.currentRunners.set(subtask.id, runner)

    // Build a contextual prompt for the worker
    const dependencyContext = subtask.dependencies
      .map((depId) => {
        const result = completedResults.get(depId)
        const depTask = plan.subtasks.find((s) => s.id === depId)
        if (result && depTask) {
          return `Dependency "${depTask.title}" completed with result:\n${result.slice(0, 1000)}`
        }
        return null
      })
      .filter(Boolean)
      .join('\n\n')

    const workerPrompt = `You are working on a subtask as part of a team plan.

**Your Task:** ${subtask.title}

**Description:** ${subtask.description}

**Overall Goal:** ${plan.goal}

${dependencyContext ? `**Dependency Results:**\n${dependencyContext}` : ''}

${this.feedback.length > 0 ? `**User guidance received after the plan was created:**\n${this.feedback.map((item) => `- ${item.content}`).join('\n')}\nApply it where it affects your assigned work.` : ''}

Please complete this task. Use the available tools as needed. If this task has
an output file, perform the required write_file/edit_file operation before
doing a final summary, then verify that the file exists. Even when sources are
unavailable, write the requested artifact with an explicit "未能核实"/
"unverified" limitations section; do not stop at a prose explanation. Do not
claim the task is complete when the required artifact has not been written.

**Important:** Focus only on this task. Do not modify files that are not related to this task.`

    let result = ''
    let lastTextContent = ''
    let runnerError = ''

    try {
      for await (const event of runner.run({
        parentRunId: this.parentRunId,
        messages: [],
        newMessage: {
          id: uuidv4(),
          conversationId: subtask.agentConversationId || '',
          role: 'user',
          content: workerPrompt,
          timestamp: Date.now(),
        },
      })) {
        if (event.type === 'tool_call' && event.toolCall) {
          subtask.toolCalls = [...(subtask.toolCalls || []), { ...event.toolCall }]
        }
        // Text deltas can arrive hundreds or thousands of times for a long
        // response. Persisting every delta blocks the Electron main process
        // because conversation storage rewrites the complete JSON history.
        // The final `done` event still stores the full worker handoff.
        if (event.type !== 'text' && event.type !== 'thinking') {
          await this.config.onWorkerEvent?.(subtask, worker, event)
        }
        if (event.type === 'text' && event.content) {
          lastTextContent = event.content
        }
        if (event.type === 'done' && event.content) {
          result = event.content
        }
        if (event.type === 'error' && event.error) {
          runnerError = event.error
          yield {
            type: 'task_progress',
            subtaskId: subtask.id,
            progress: `Warning: ${event.error}`,
          }
        }
      }

      // Use the last text content only when the runner completed normally.
      // A malformed DSML/tool-protocol response may have streamed provisional
      // markup before emitting an error; treating that text as a successful
      // handoff leaks protocol syntax into the task result.
      if (!result && lastTextContent && !runnerError) {
        result = lastTextContent
      }

      if (runnerError) {
        throw new Error(runnerError)
      }

      const missingArtifacts = await this.findMissingArtifacts(subtask)
      if (missingArtifacts.length) {
        throw new Error(`Required task artifact was not created: ${missingArtifacts.join(', ')}. Execute write_file and verify the exact path before reporting completion.`)
      }
      const invalidArtifacts = await this.validateArtifacts(subtask)
      if (invalidArtifacts.length) {
        throw new Error(`Task artifact validation failed: ${invalidArtifacts.join(' | ')}`)
      }

      subtask.status = 'completed'
      subtask.result = result || 'Task completed successfully.'
      subtask.completedAt = Date.now()

      yield {
        type: 'task_completed',
        subtaskId: subtask.id,
        subtask: { ...subtask },
        result: subtask.result,
      }
    } catch (err: any) {
      subtask.status = 'failed'
      subtask.result = err?.message ?? String(err)
      subtask.completedAt = Date.now()

      yield {
        type: 'task_failed',
        subtaskId: subtask.id,
        subtask: { ...subtask },
        error: subtask.result,
      }
    } finally {
      this.currentRunners.delete(subtask.id)
    }
  }

  private artifactPathsFor(subtask: SubTask): string[] {
    const required = this.inferRequiredTools(subtask)
    if (!required.includes('write_file') && !required.includes('edit_file') && !required.includes('spreadsheet')) return []
    // Resource keys are the planner's authoritative artifact declarations.
    // Ignore directory-like scopes while retaining common document/data files.
    const fromResources = (subtask.resourceKeys || []).filter((key) =>
      /\.(?:md|txt|json|ya?ml|csv|tsv|xlsx?|ods|pdf|docx?)$/i.test(key.trim()),
    )
    // Prefer planner-declared resource keys. Description text often embeds a
    // filename after prose such as "UTF-8中文Markdown文件", which must not be
    // treated as part of the path.
    if (fromResources.length) return [...new Set(fromResources.map((path) => path.trim()).filter(Boolean))]
    const fromDescription = Array.from(`${subtask.title} ${subtask.description}`.matchAll(/(?<![\p{L}\p{N}_-])((?:[A-Za-z]:[\\/]|\.?[\\/]|(?:research|report|output)[\\/])?[\p{L}\p{N}_().-]+\.(?:md|txt|json|ya?ml|csv|tsv|xlsx?|ods|pdf|docx?))/giu))
      .map((match) => match[1])
    return [...new Set([...fromResources, ...fromDescription].map((path) => path.trim()).filter(Boolean))]
  }

  private async findMissingArtifacts(subtask: SubTask): Promise<string[]> {
    const missing: string[] = []
    for (const path of this.artifactPathsFor(subtask)) {
      const exists = await this.config.fileService.fileExists(
        path,
        this.config.workspacePath,
        this.config.fileAccessGrants,
        this.config.fullFilesystemAccess,
      )
      if (!exists) missing.push(path)
    }
    return missing
  }

  private async validateArtifacts(subtask: SubTask): Promise<string[]> {
    const failures: string[] = []
    const needsSources = /(research|investigat|market|调研|研究|来源|引用|证据|报告)/i.test(`${subtask.title} ${subtask.description}`)
    for (const filePath of this.artifactPathsFor(subtask)) {
      const extension = filePath.split('.').pop()?.toLowerCase() || ''
      try {
        const info = await this.config.fileService.getFileInfo(filePath, this.config.workspacePath, this.config.fileAccessGrants, this.config.fullFilesystemAccess)
        if (info.isDirectory) {
          failures.push(`${filePath}: path is a directory, not a file`)
          continue
        }
        if (info.size === 0) {
          failures.push(`${filePath}: file is empty`)
          continue
        }
        if (['xlsx', 'xls', 'ods'].includes(extension)) {
          if (!this.config.fileService.readBuffer) continue
          const workbook = XLSX.read(await this.config.fileService.readBuffer(filePath, this.config.workspacePath, this.config.fileAccessGrants, this.config.fullFilesystemAccess), { type: 'buffer' })
          if (!workbook.SheetNames.length) failures.push(`${filePath}: workbook has no sheets`)
          continue
        }
        // PDF/DOCX are binary formats. Their non-zero size is verified here;
        // parsing their internal text belongs to the document toolchain.
        if (['pdf', 'doc', 'docx'].includes(extension)) continue
        const content = await this.config.fileService.readFile(filePath, this.config.workspacePath, this.config.fileAccessGrants, this.config.fullFilesystemAccess)
        if (content.startsWith('[Binary file:')) {
          failures.push(`${filePath}: binary content cannot be structurally inspected`)
          continue
        }
        failures.push(...validateTextArtifact(filePath, content, needsSources))
      } catch (error) {
        failures.push(`${filePath}: validation could not read the artifact (${error instanceof Error ? error.message : String(error)})`)
      }
    }
    return failures
  }

  private async invalidateMissingCompletedArtifacts(plan: TaskPlan): Promise<void> {
    for (const subtask of plan.subtasks) {
      if (subtask.status !== 'completed') continue
      const missing = await this.findMissingArtifacts(subtask)
      const invalid = missing.length ? [] : await this.validateArtifacts(subtask)
      if (!missing.length && !invalid.length) continue
      subtask.status = 'pending'
      subtask.result = missing.length
        ? `Previous completion was invalidated because the required artifact is missing: ${missing.join(', ')}.`
        : `Previous completion was invalidated because the artifact failed validation: ${invalid.join(' | ')}.`
      subtask.completedAt = undefined
    }
  }

  /**
   * Leader summarizes all completed subtask results.
   */
  private async summarizeResults(
    plan: TaskPlan,
    results: Map<string, string>
  ): Promise<string> {
    const leader = this.selectExecutionAgent(this.config.leader)
    const provider = this.config.providerForAgent(leader)
    if (!provider) {
      return `Team plan finished, but the leader connection is unavailable for a final summary.\n\n${plan.subtasks.map((subtask) => `- ${subtask.title}: ${subtask.status}`).join('\n')}`
    }

    const taskSummaries = plan.subtasks
      .map((st) => {
        const status = st.status === 'completed' ? '✓' : st.status === 'failed' ? '✗' : '○'
        return `${status} ${st.title} (${st.status}):\n${(st.result || 'No result').slice(0, 500)}`
      })
      .join('\n\n')

    const summaryPrompt = `You are the team leader. Summarize the results of the following team plan.

**Goal:** ${plan.goal}

**Subtask Results:**
${taskSummaries}

Provide a concise but comprehensive summary of what was accomplished, any issues encountered, and next steps if applicable. Focus on the key outcomes.`

    const messages: ChatMessageInput[] = [
      { role: 'system', content: leader.systemPrompt },
      { role: 'user', content: summaryPrompt },
    ]

    try {
      const response = await provider.chatComplete(
        {
          model: leader.model,
          messages,
          temperature: leader.temperature,
        },
        this.abortController?.signal
      )
      return response.content
    } catch {
      // Fallback summary if LLM call fails. Preserve the actual plan state;
      // a failed subtask must never be described as a completed plan.
      const completed = plan.subtasks.filter((s) => s.status === 'completed').length
      const failed = plan.subtasks.filter((s) => s.status === 'failed').length
      const unresolved = plan.subtasks.filter((s) => !['completed', 'failed'].includes(s.status)).length
      const status = failed || unresolved ? 'needs attention' : 'completed'
      return `Team plan ${status}.\n\nGoal: ${plan.goal}\n\n${plan.subtasks.length} subtasks processed:\n- ${completed} completed\n- ${failed} failed\n- ${unresolved} unresolved`
    }
  }

  /**
   * Topological sort: returns batches of subtasks that can run in parallel.
   * Each batch must wait for the previous batch to complete.
   */
  private getExecutionOrder(subtasks: SubTask[], completedIds: Iterable<string> = []): SubTask[][] {
    const visited = new Set<string>(completedIds)
    const batches: SubTask[][] = []

    while (subtasks.some((subtask) => !visited.has(subtask.id))) {
      const batch: SubTask[] = []

      for (const subtask of [...subtasks].sort((left, right) => (right.priority || 0) - (left.priority || 0))) {
        if (visited.has(subtask.id)) continue

        // Check if all dependencies are visited
        const depsReady = subtask.dependencies.every((dep) => visited.has(dep))
        if (depsReady) {
          batch.push(subtask)
        }
      }

      if (batch.length === 0) {
        throw new Error('The team plan contains circular or missing dependencies. No dependent workers were started.')
      }

      batches.push(batch)
      for (const s of batch) {
        visited.add(s.id)
      }
    }

    return batches
  }
}
