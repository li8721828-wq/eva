import { BrowserWindow } from 'electron'
import type { ToolApprovalDecision, ToolApprovalRequest } from '../agent-engine/agent-runner'
import type { ToolApprovalRequest as ToolApprovalCard } from '../../shared/types/conversation'
import type { ToolApprovalConfig, ToolApprovalPolicy } from '../../shared/types/automation'
import { IPC } from '../../shared/ipc-channels'
import { v4 as uuidv4 } from 'uuid'
import { recordActivity } from './activity-log'
import { toolCallSignature } from '../agent-engine/tool-runtime-policy'

// -----------------------------------------------------------------------------
// Tool classification: which tools need approval, at which policy level.
// Mirrors the read/write sets used inside agent-runner.ts, but this list is the
// broader one: every registered tool name must appear here under its real name,
// otherwise it silently falls through to "no approval".
// -----------------------------------------------------------------------------

const READ_ONLY_TOOLS = new Set([
  'read_file',
  'list_directory',
  'search_files',
  'search_code',
  'search_by_regex',
  'file_info',
  'web_search',
  'read_web_page',
  'read_terminal',
  'project_search',
  'project_index_status',
  'inspect_runtime',
  'diagnose_runtime',
  'load_skill',
  'ask_user',
  'delegate_to_team',
  'delegate_to_model_pool',
  'run_task',
  'run_goal',
  'manage_goal',
  'create_execution_plan',
  'apply_spec_template',
])

const WORKSPACE_WRITE_TOOLS = new Set([
  'record_purpose_progress',
  'complex_delivery',
  'write_file',
  'edit_file',
  'spreadsheet',
  'write_skill_file',
  // Writes an image file into the workspace and spends a paid provider call.
  'generate_image',
])

const TERMINAL_COMMAND_TOOLS = new Set([
  'execute_command',
  'write_terminal',
  // A programmatic skill command is code with the same reach as a shell
  // command: it runs an interpreter over a script the model picked by name.
  // It is classified here so no approval policy can treat it as a read.
  'run_skill_command',
])

const BROWSER_CONTROL_TOOLS = new Set([
  'browser_control',
])

export type ApprovalCategory =
  | 'file-access'
  | 'workspace-write'
  | 'terminal-command'
  | 'mcp-call'
  | 'browser-control'
  | 'other'

function classifyToolName(name: string): ApprovalCategory {
  if (name.startsWith('mcp__')) return 'mcp-call'
  if (WORKSPACE_WRITE_TOOLS.has(name)) return 'workspace-write'
  if (TERMINAL_COMMAND_TOOLS.has(name)) return 'terminal-command'
  if (BROWSER_CONTROL_TOOLS.has(name)) return 'browser-control'
  return 'other'
}

/**
 * Decide whether a given tool call needs explicit human approval under the
 * supplied policy. Returns `null` when the call should run unattended.
 */
export function requiresApproval(
  toolName: string,
  policy: ToolApprovalPolicy,
): ApprovalCategory | null {
  switch (policy) {
    case 'off':
      return null
    case 'paranoid':
      return classifyToolName(toolName)
    case 'strict':
      if (READ_ONLY_TOOLS.has(toolName)) return null
      return classifyToolName(toolName)
    case 'safe':
      if (READ_ONLY_TOOLS.has(toolName)) return null
      if (
        WORKSPACE_WRITE_TOOLS.has(toolName)
        || TERMINAL_COMMAND_TOOLS.has(toolName)
        || BROWSER_CONTROL_TOOLS.has(toolName)
        || toolName.startsWith('mcp__')
      ) {
        return classifyToolName(toolName)
      }
      // Read_terminal + spreadsheet read paths fall through to "no approval".
      return null
  }
}

function buildSummary(toolName: string, args: Record<string, unknown>, category: ApprovalCategory, workspacePath: string): { summary: string; detail?: string } {
  if (toolName === 'run_skill_command') {
    const name = String(args.name || '(missing skill)')
    const command = String(args.command || '(missing command)')
    const values = args.arguments && typeof args.arguments === 'object' ? JSON.stringify(args.arguments) : ''
    const detail = values && values !== '{}'
      ? `Arguments: ${values.slice(0, 400)}. The interpreter and entry point come from the skill's own SKILL.md.`
      : 'The interpreter and entry point come from the skill\'s own SKILL.md.'
    return { summary: `Run skill command ${name}/${command}`, detail }
  }
  if (toolName === 'write_skill_file') {
    const name = String(args.name || '(missing name)')
    const file = String(args.file || 'SKILL.md')
    const scope = args.scope === 'project' ? 'project skills' : 'installed skills'
    return { summary: `Write skill file ${name}/${file}`, detail: `Target folder: ${scope}. Replaces an existing file only when the tool asks to.` }
  }
  if (toolName === 'generate_image') {
    const prompt = String(args.prompt || '(missing prompt)')
    return {
      summary: 'Generate an image',
      detail: `${prompt.length > 200 ? `${prompt.slice(0, 200)}…` : prompt}${typeof args.size === 'string' && args.size ? ` (size ${args.size})` : ''}`,
    }
  }
  if (category === 'workspace-write' && (toolName === 'write_file' || toolName === 'edit_file')) {
    const target = String(args.path || '(missing path)')
    return { summary: `${toolName === 'write_file' ? 'Write' : 'Edit'} ${target}`, detail: `Workspace: ${workspacePath || '(no workspace)'}` }
  }
  if (category === 'terminal-command') {
    const command = String(args.command || args.text || '(missing command)')
    const preview = command.length > 200 ? `${command.slice(0, 200)}…` : command
    return { summary: `Run command in terminal`, detail: preview }
  }
  if (category === 'mcp-call') {
    const server = toolName.split('__')[1] || '?'
    const action = toolName.split('__').slice(2).join('__') || toolName
    return { summary: `MCP tool: ${server}/${action}`, detail: JSON.stringify(args).slice(0, 400) }
  }
  if (category === 'browser-control') {
    const action = typeof args.action === 'string' ? args.action : 'control'
    return { summary: `Browser: ${action}`, detail: JSON.stringify(args).slice(0, 200) }
  }
  return { summary: `Tool: ${toolName}`, detail: JSON.stringify(args).slice(0, 200) }
}

// -----------------------------------------------------------------------------
// Pending approval registry: tracks in-flight approval requests keyed by ID so
// the AgentRunner promise can be resolved by an IPC handler from the renderer.
// -----------------------------------------------------------------------------

interface PendingApproval {
  conversationId: string
  onceOnly?: boolean
  ownerWebContentsId?: number
  toolName: string
  category: ApprovalCategory
  resolve: (decision: ToolApprovalDecision) => void
  timer: NodeJS.Timeout
}

const pendingApprovals = new Map<string, PendingApproval>()

// -----------------------------------------------------------------------------
// Session-scoped approvals: the card offers "allow for this session" beside
// "allow once". A session grant is remembered per conversation and per category,
// which is the scope the card actually shows the user (its category chip), so an
// accepted grant stops the same kind of operation from asking again in that
// conversation. The registry is in-memory: a "session" ends with the process or
// when the conversation itself is deleted.
// -----------------------------------------------------------------------------

const sessionApprovals = new Map<string, Set<ApprovalCategory>>()

function grantCategoryForSession(conversationId: string, category: ApprovalCategory): void {
  const granted = sessionApprovals.get(conversationId)
  if (granted) granted.add(category)
  else sessionApprovals.set(conversationId, new Set([category]))
}

function hasSessionGrant(conversationId: string, category: ApprovalCategory): boolean {
  return sessionApprovals.get(conversationId)?.has(category) === true
}

export function clearSessionApprovals(conversationId: string): void {
  sessionApprovals.delete(conversationId)
}

/**
 * One approval card is visible per conversation, so a request that arrives while
 * another is on screen waits its turn. A parallel tool batch (paranoid mode asks
 * for every tool) would otherwise replace the visible card and auto-deny every
 * sibling that never got shown.
 */
const approvalWaiters = new Map<string, ApprovalWaiter[]>()
const displayedApprovals = new Set<string>()

interface ApprovalWaiter {
  conversationId: string
  deliver: () => void
  deny: (reason: string) => void
}

const APPROVAL_DEFAULTS_DENIED_MESSAGE = 'Approval window expired before a decision was made.'

/** Show the request, or queue it behind the card the user is already looking at. */
function presentApproval(waiter: ApprovalWaiter): void {
  if (displayedApprovals.has(waiter.conversationId)) {
    const waiting = approvalWaiters.get(waiter.conversationId) ?? []
    waiting.push(waiter)
    approvalWaiters.set(waiter.conversationId, waiting)
    return
  }
  displayedApprovals.add(waiter.conversationId)
  waiter.deliver()
}

/** The visible card was decided: hand the slot to the next waiting request. */
function releaseApprovalSlot(conversationId: string): void {
  const waiting = approvalWaiters.get(conversationId)
  const next = waiting?.shift()
  if (next) {
    next.deliver()
    return
  }
  if (waiting) approvalWaiters.delete(conversationId)
  displayedApprovals.delete(conversationId)
}

function rejectAllForConversation(conversationId: string, reason: string): void {
  const waiting = approvalWaiters.get(conversationId)
  approvalWaiters.delete(conversationId)
  displayedApprovals.delete(conversationId)
  for (const waiter of waiting ?? []) waiter.deny(reason)
  for (const [approvalId, pending] of pendingApprovals) {
    if (pending.conversationId !== conversationId) continue
    clearTimeout(pending.timer)
    pendingApprovals.delete(approvalId)
    pending.resolve({ approved: false, message: reason })
  }
}

export function rejectAllPendingApprovalsForConversation(conversationId: string, reason: string): void {
  rejectAllForConversation(conversationId, reason)
}

export function resolvePendingApproval(
  approvalId: string,
  approved: boolean,
  message?: string,
  rememberScope?: 'once' | 'session',
  owner?: { conversationId: string; webContentsId: number },
): boolean {
  const pending = pendingApprovals.get(approvalId)
  if (!pending) return false
  const scoped = pending.category === 'file-access'
  const onceOnly = scoped || pending.onceOnly
  if (onceOnly && (!owner || owner.conversationId !== pending.conversationId || owner.webContentsId !== pending.ownerWebContentsId)) return false
  clearTimeout(pending.timer)
  pendingApprovals.delete(approvalId)
  if (approved && !onceOnly && rememberScope === 'session') {
    grantCategoryForSession(pending.conversationId, pending.category)
  }
  pending.resolve(approved
    ? { approved: true, ...(scoped ? { fileAccessApproved: true } : {}) }
    : { approved: false, message: message || 'The user denied the request.' })
  return true
}

// -----------------------------------------------------------------------------
// Approval factory: returns an `AgentRunnerConfig.requestToolApproval` callback
// that emits a stream event to the renderer and waits for the decision.
// -----------------------------------------------------------------------------

export interface ApprovalFactoryContext {
  conversationId: string
  workspaceId?: string
  /** The desktop window the stream runs through. A relay registered for this
   *  conversation (see `setApprovalRelay`) takes the card first; this is the
   *  fallback. When both are absent the policy falls back to `headlessMode`. */
  window: BrowserWindow | null
  config: ToolApprovalConfig
  allowFileAccessRequests?: boolean
  /** Set only from the trusted local conversation's full-access grant. */
  allowBrowserActionsWithoutApproval?: boolean
  /** Called with the card as soon as it exists, wherever it is ultimately shown. */
  onRequested?: (approval: ToolApprovalCard) => void
  /**
   * What to do when no window and no relay can receive the card: `auto-approve`
   * (the default when the policy is `off`), or `deny` (the default otherwise).
   */
  headlessMode?: 'auto-approve' | 'deny'
}

/**
 * A transport that has no `BrowserWindow` takes ownership of one conversation's
 * approvals for as long as it drives that conversation. The relay returns
 * `false` when the card could not be handed over, which denies the call on the
 * spot; the answer arrives later through `resolvePendingApproval` with the
 * card's id, exactly as the renderer delivers one.
 */
export type ApprovalRelay = (approval: ToolApprovalCard) => boolean

const approvalRelays = new Map<string, ApprovalRelay>()

export function setApprovalRelay(conversationId: string, relay: ApprovalRelay | null): void {
  if (relay) approvalRelays.set(conversationId, relay)
  else approvalRelays.delete(conversationId)
}

export function createLocalToolApproval(context: ApprovalFactoryContext): (request: ToolApprovalRequest) => Promise<ToolApprovalDecision> {
  const { conversationId, workspaceId, window, config } = context
  // One factory belongs to a run and its children. A failed human decision is
  // not a transient I/O error that the model may fix by changing the call ID.
  const blocked = new Map<string, ToolApprovalDecision>()

  return async (request: ToolApprovalRequest) => {
    if (request.signal?.aborted) return { approved: false, message: 'The run was cancelled.' }
    const scoped = request.fileAccess
    const browserClick = request.browserClick === true
    if (browserClick && (!window || window.isDestroyed() || approvalRelays.has(conversationId))) {
      return { approved: false, message: 'Browser actions require the owning desktop conversation.' }
    }
    if (scoped && (!context.allowFileAccessRequests || !window || window.isDestroyed() || approvalRelays.has(conversationId))) {
      return { approved: false, message: 'This run cannot request additional file access. Ask the user to select the file or authorize the folder in the desktop conversation.' }
    }
    if (!scoped && browserClick && context.allowBrowserActionsWithoutApproval) return { approved: true }
    const category = scoped ? 'file-access' : browserClick ? 'browser-control' : requiresApproval(request.toolCall.name, config.policy)
    if (category === null) {
      return { approved: true }
    }

    // Earlier in this session the user asked not to be prompted again for this
    // category in this conversation, and that decision still holds.
    if (!scoped && !browserClick && hasSessionGrant(conversationId, category)) {
      return { approved: true }
    }
    const target = request.fileAccess?.path || request.toolCall.arguments.path || request.toolCall.arguments.file_path
    const signature = toolCallSignature(request.toolCall.name, target
      ? { path: target, scoped: Boolean(scoped) }
      : browserClick ? {
          session: request.toolCall.arguments.browserSessionId,
          action: request.toolCall.arguments.interaction,
          target: request.toolCall.arguments.selector ?? request.toolCall.arguments.accessibilityNodeId ?? request.toolCall.arguments.key,
        } : request.toolCall.arguments)
    const previous = blocked.get(signature)
    if (previous) return previous

    const approvalId = uuidv4()
    const { summary, detail } = scoped
      ? {
          summary: scoped.operation === 'write' ? '写入工作区外的文件' : scoped.directory ? '读取工作区外的目录' : '读取工作区外的文件',
          detail: scoped.path,
        }
      : buildSummary(request.toolCall.name, request.toolCall.arguments, category, request.workspacePath)
    const approvalPayload: ToolApprovalCard = {
      id: approvalId,
      toolCallId: request.toolCall.id,
      toolName: request.toolCall.name,
      arguments: request.toolCall.arguments,
      workspacePath: request.workspacePath,
      category,
      ...(browserClick ? { onceOnly: true } : {}),
      summary,
      detail,
      requestedAt: Date.now(),
    }

    void recordActivity({
      category: 'permission',
      action: 'chat.tool_approval_requested',
      status: 'info',
      summary: `Asking for approval: ${request.toolCall.name}.`,
      conversationId,
      workspaceId,
    })

    // One owner for "where does this card go". An injected transport (the ACP
    // WebSocket) wins; otherwise the desktop window, checked per call because it
    // can be closed while the run is still going.
    const deliverCard: ((approval: ToolApprovalCard) => boolean) | null = approvalRelays.get(conversationId)
      ?? (window
        ? (approval) => {
            if (window.isDestroyed()) return false
            window.webContents.send(IPC.CHAT_STREAM, {
              conversationId,
              type: 'tool_approval_request',
              toolApproval: approval,
            })
            return true
          }
        : null)

    // Nothing to ask: fall back to a static mode.
    if (!deliverCard) {
      const headlessMode = context.headlessMode ?? (config.policy === 'off' ? 'auto-approve' : 'deny')
      if (headlessMode === 'auto-approve') return { approved: true }
      return { approved: false, message: 'No renderer available to approve this tool call; denied by policy.' }
    }

    return new Promise<ToolApprovalDecision>((resolve) => {
      let settled = false
      let displayed = false
      const settle = (decision: ToolApprovalDecision): void => {
        if (settled) return
        settled = true
        const pending = pendingApprovals.get(approvalId)
        if (pending) clearTimeout(pending.timer)
        pendingApprovals.delete(approvalId)
        request.signal?.removeEventListener('abort', abort)
        if (!decision.approved && !request.signal?.aborted && /Approval timed out|denied the (?:request|tool call)/i.test(decision.message || '')) blocked.set(signature, decision)
        if (displayed && window && !window.isDestroyed()) {
          try { window.webContents.send(IPC.CHAT_STREAM, {
            conversationId, type: 'tool_approval_closed', toolApprovalId: approvalId,
            ...(/Approval timed out/i.test(decision.message || '') ? { content: '审批等待超时，工具尚未执行。确认权限后发送“继续”可重新尝试。' } : {}),
          }) } catch { /* Window closed while settling. */ }
        }
        if (displayed) releaseApprovalSlot(conversationId)
        else {
          const waiting = approvalWaiters.get(conversationId)
          const index = waiting?.indexOf(waiter) ?? -1
          if (index >= 0) waiting!.splice(index, 1)
          if (waiting?.length === 0) approvalWaiters.delete(conversationId)
        }
        resolve(decision)
      }
      const abort = (): void => {
        const pending = pendingApprovals.get(approvalId)
        if (pending) clearTimeout(pending.timer)
        pendingApprovals.delete(approvalId)
        settle({ approved: false, message: 'The run was cancelled.' })
      }

      const deliver = (): void => {
        const rejected = blocked.get(signature)
        if (rejected) { settle(rejected); releaseApprovalSlot(conversationId); return }
        displayed = true
        approvalPayload.requestedAt = Date.now()
        approvalPayload.expiresAt = approvalPayload.requestedAt + config.timeoutMs
        // Registered before the card leaves: a client can answer as soon as it
        // receives it, and that answer has to find something to resolve.
        const timer = setTimeout(() => {
          if (!pendingApprovals.has(approvalId)) return
          pendingApprovals.delete(approvalId)
          void recordActivity({
            category: 'permission',
            action: 'chat.tool_approval_timeout',
            status: 'error',
            summary: `Approval timed out: ${request.toolCall.name}.`,
            conversationId,
            workspaceId,
          })
          settle({
            approved: false,
            message: `Approval timed out after ${Math.round(config.timeoutMs / 1000)}s. 审批等待超时，本次工具尚未执行。同一操作在本轮不会再次请求审批；请用户确认权限后发送“继续”，不要自动重试。`,
          })
        }, config.timeoutMs)
        pendingApprovals.set(approvalId, {
          conversationId,
          ownerWebContentsId: scoped || browserClick ? window?.webContents.id : undefined,
          onceOnly: browserClick,
          toolName: request.toolCall.name,
          category,
          resolve: settle,
          timer,
        })
        // Announced only now: before this moment the id does not resolve, and an
        // observer that answered straight away would have its decision dropped.
        try {
          context.onRequested?.(approvalPayload)
          if (settled) return
          if (deliverCard(approvalPayload)) return
        } catch {
          // A closed IPC channel or failed relay must not leave an unresolved
          // approval occupying the conversation's only visible slot.
        }
        if (!settled) {
          settle({ approved: false, message: '审批卡片无法送达该客户端，本次调用已按拒绝处理。' })
        }
      }

      const waiter: ApprovalWaiter = {
        conversationId,
        deliver,
        deny: (reason) => settle({ approved: false, message: reason }),
      }
      request.signal?.addEventListener('abort', abort, { once: true })
      presentApproval(waiter)
    })
  }
}
