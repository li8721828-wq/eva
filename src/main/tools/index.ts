import type { ToolDefinition } from '../../shared/types/provider'
import type { ExecutionEnvelope } from '../../shared/types/execution-protocol'
import { randomUUID } from 'crypto'
import type { FileAccessGrant } from '../../shared/types/file-access'
import { createFileTools } from './file-tools'
import { createTerminalTools } from './terminal-tools'
import { createSearchTools } from './search-tools'
import { createWebTools } from './web-tools'
import { createProjectIndexTools } from './project-index-tools'
import { createBrowserControlTools } from './browser-control-tools'
import { createModelPoolTools } from './model-pool-tools'
import { createRuntimeInspectionTools } from './runtime-inspection-tools'
import { createRuntimeDiagnosticTools } from './runtime-diagnostic-tools'
import { createRuntimeProposalTools } from './runtime-proposal-tools'
import { createPersonalPreferenceTools } from './personal-preference-tools'
import { createSpreadsheetTools } from './spreadsheet-tools'
import { createSkillTools } from './skill-tools'
import { createAskUserTools } from './ask-user-tools'
import { createPurposeTools } from './purpose-tools'
import { createImageGenerationTools } from './image-generation-tools'
import type { AskUserOutcome, AskUserPrompt } from '../services/ask-user-policy'
import type { PersonalPreferenceStore } from '../storage/personal-preference-store'
import type { LongTermMemoryStore } from '../storage/long-term-memory-store'
import type { ProjectIndexService } from '../services/project-index-service'
import type { ProviderRegistry } from '../providers'

export interface ToolContext {
  signal?: AbortSignal
  conversationId?: string
  complexDeliveryMessageId?: string
  workspacePath: string
  fileAccessGrants?: FileAccessGrant[]
  fullFilesystemAccess?: boolean
  supportsVisionInput?: boolean
  browserWindow?: import('electron').BrowserWindow
  harnessBrowserAccess?: import('../../shared/browser-access').HarnessBrowserAccess
  /** Canonical address from this run's recent user messages. Only an exact open may use it. */
  userBrowserUrl?: string
  fileService: FileService
  terminalService: TerminalService
  allowedModelPoolIds?: string[]
  /** Point-in-time visual tool outputs available to a same-turn delegation. */
  visualAttachments?: ToolResultImage[]
  /** Bounded text context from the owning Agent's current run. */
  agentContext?: string
  /**
   * Present only on a surface a human can answer from. `ask_user` refuses rather
   * than hanging when it is missing.
   */
  requestUserChoice?: (prompt: AskUserPrompt) => Promise<AskUserOutcome>
}

export interface ToolResultImage {
  path: string
  name: string
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp'
}

export interface ToolExecutionResult {
  content: string
  images?: ToolResultImage[]
  /** Structured protocol metadata. Text content is retained for compatibility. */
  protocol?: ExecutionEnvelope
}

export function createExecutionEnvelope(
  kind: ExecutionEnvelope['kind'],
  status: ExecutionEnvelope['status'],
  data?: Record<string, unknown>,
  options?: Pick<ExecutionEnvelope, 'sessionId' | 'snapshot' | 'evidence' | 'error' | 'nextAction' | 'proposedAction'>,
): ExecutionEnvelope {
  return {
    protocolVersion: '1',
    operationId: `op_${randomUUID()}`,
    kind,
    status,
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    data,
    ...options,
  }
}

export interface ToolExecutor {
  definition: ToolDefinition
  execute(params: Record<string, unknown>, context: ToolContext): Promise<string | ToolExecutionResult>
}

export interface FileService {
  readFile(filePath: string, workspacePath: string, grants?: FileAccessGrant[], fullFilesystemAccess?: boolean): Promise<string>
  readBuffer?(filePath: string, workspacePath: string, grants?: FileAccessGrant[], fullFilesystemAccess?: boolean): Promise<Buffer>
  writeFile(filePath: string, content: string, workspacePath: string, grants?: FileAccessGrant[], fullFilesystemAccess?: boolean): Promise<void>
  writeBuffer?(filePath: string, content: Buffer, workspacePath: string, grants?: FileAccessGrant[], fullFilesystemAccess?: boolean): Promise<void>
  listDirectory(dirPath: string, workspacePath: string, grants?: FileAccessGrant[], fullFilesystemAccess?: boolean): Promise<FileEntry[]>
  searchFiles(pattern: string, workspacePath: string, grants?: FileAccessGrant[], searchPath?: string, fullFilesystemAccess?: boolean): Promise<string[]>
  /**
   * Canonicalize a path and reject it when it is outside the authorized roots.
   * Directory traversal must call this for each directory it descends into, so
   * a link or reparse point cannot carry the walk out of the workspace.
   */
  resolveAuthorizedPath(filePath: string, workspacePath: string, grants?: FileAccessGrant[], fullFilesystemAccess?: boolean): Promise<string>
  fileExists(filePath: string, workspacePath: string, grants?: FileAccessGrant[], fullFilesystemAccess?: boolean): Promise<boolean>
  getFileInfo(
    filePath: string,
    workspacePath: string,
    grants?: FileAccessGrant[],
    fullFilesystemAccess?: boolean
  ): Promise<{ size: number; modified: Date; isDirectory: boolean }>
}

export interface FileEntry {
  name: string
  path: string
  isDirectory: boolean
  size?: number
}

export interface TerminalService {
  createSession(id: string, cwd: string): Promise<void>
  hasSession(id: string): boolean
  getOutput(id: string): string
  executeCommand(
    sessionId: string,
    command: string,
    timeout?: number,
    cwd?: string,
    signal?: AbortSignal,
  ): Promise<{ stdout: string; stderr: string; exitCode: number }>
  writeInput(sessionId: string, data: string): void
  resize(sessionId: string, cols: number, rows: number): void
  destroySession(sessionId: string): void
  onOutput(sessionId: string, callback: (data: string) => void): () => void
  /**
   * Evaluate a command line against the sandbox of the currently running
   * agent run. Returns the denial reason, or null when the command may run.
   * `write_terminal` must call this before typing a submitted command, since
   * `writeInput` is also used for raw interactive keystrokes from the panel.
   */
  checkSandboxCommand(command: string): string | null
}

export class ToolRegistry {
  private tools: Map<string, ToolExecutor> = new Map()

  register(tool: ToolExecutor): void {
    this.tools.set(tool.definition.name, tool)
  }

  unregister(name: string): void {
    this.tools.delete(name)
  }

  unregisterByPrefix(prefix: string): void {
    for (const name of this.tools.keys()) {
      if (name.startsWith(prefix)) this.tools.delete(name)
    }
  }

  get(name: string): ToolExecutor | undefined {
    return this.tools.get(name)
  }

  getAll(): ToolExecutor[] {
    return Array.from(this.tools.values())
  }

  getDefinitions(): ToolDefinition[] {
    return this.getAll().map((t) => t.definition)
  }

  getDefinitionsByNames(names: string[]): ToolDefinition[] {
    return names
      .map((name) => this.tools.get(name)?.definition)
      .filter((d): d is ToolDefinition => d !== undefined)
  }

  has(name: string): boolean {
    return this.tools.has(name)
  }
}

export function createToolRegistry(projectIndexService?: ProjectIndexService, providerRegistry?: ProviderRegistry, personalPreferenceStore?: PersonalPreferenceStore, longTermMemory?: LongTermMemoryStore): ToolRegistry {
  const registry = new ToolRegistry()

  // Register all tools
  for (const tool of createFileTools()) registry.register(tool)
  for (const tool of createTerminalTools()) registry.register(tool)
  for (const tool of createSearchTools()) registry.register(tool)
  for (const tool of createWebTools()) registry.register(tool)
  for (const tool of createBrowserControlTools()) registry.register(tool)
  if (providerRegistry) {
    for (const tool of createModelPoolTools(providerRegistry)) registry.register(tool)
  }
  if (projectIndexService) {
    for (const tool of createProjectIndexTools(projectIndexService)) registry.register(tool)
  }
  for (const tool of createRuntimeInspectionTools(registry)) registry.register(tool)
  for (const tool of createRuntimeDiagnosticTools(registry)) registry.register(tool)
  for (const tool of createRuntimeProposalTools(registry)) registry.register(tool)
  for (const tool of createSpreadsheetTools()) registry.register(tool)
  for (const tool of createSkillTools()) registry.register(tool)
  for (const tool of createAskUserTools()) registry.register(tool)
  for (const tool of createPurposeTools()) registry.register(tool)
  for (const tool of createImageGenerationTools()) registry.register(tool)
  if (personalPreferenceStore) {
    for (const tool of createPersonalPreferenceTools(personalPreferenceStore, longTermMemory)) registry.register(tool)
  }

  return registry
}
