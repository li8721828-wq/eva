import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { ComplexDeliveryRun, DeliveryTaskDefinition } from '../../shared/types/complex-delivery'
import { writeFileAtomicAsync } from '../storage/atomic-file'
import { rmsdPath } from './rmsd-path'

const execute = promisify(execFile)
const MAX_PATCH = 8 * 1024 * 1024
const MAX_TEXT = 512 * 1024
const invalidPath = /[\\:*?<>"|`\u0000-\u001f]/
const protectedSegment = /^(?:\.git|\.eva|\.env(?:\..*)?|credentials|secrets?)$/i

export function deliveryExecutionPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 500 || invalidPath.test(value)
    || value.split('/').some(segment => !segment || /[. ]$/.test(segment) || protectedSegment.test(segment))) {
    throw new Error('Choose a literal, project-relative path within the approved scope.')
  }
  return value
}

export function coversDeliveryPath(task: DeliveryTaskDefinition, file: string): boolean {
  return task.kind === 'change' && task.changeScope.some(scope => {
    const target = deliveryExecutionPath(scope.path)
    return scope.kind === 'file' ? file === target : file.startsWith(`${target}/`)
  })
}

export const deliveryPatchHash = (patch: Buffer) => createHash('sha256').update(patch).digest('hex')

const gitEnvironment = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1',
})

export function deliveryGitOptions(directory: string, args: string[], project = false) {
  const flags = ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.longpaths=true']
  if (!project) flags.push('-c', 'core.autocrlf=false')
  const env: NodeJS.ProcessEnv = gitEnvironment()
  if (project) {
    delete env.GIT_CONFIG_NOSYSTEM
    delete env.GIT_CONFIG_GLOBAL
  }
  return { args: [...flags, '-C', directory, ...args], env }
}

export async function runDeliveryGit(directory: string, args: string[], signal: AbortSignal, project = false, extraEnvironment?: NodeJS.ProcessEnv): Promise<Buffer> {
  signal.throwIfAborted()
  const git = deliveryGitOptions(directory, args, project)
  const { stdout } = await execute('git', git.args, {
    encoding: 'buffer', windowsHide: true, timeout: 60_000, maxBuffer: MAX_PATCH, signal, env: { ...git.env, ...extraEnvironment },
  }).catch(error => {
    signal.throwIfAborted()
    const stderr = String(error.stderr ?? '').trim()
    throw new Error(stderr || `Git ${args[0]} could not complete.`)
  })
  return stdout
}

export class DeliveryExecutionWorktree {
  readonly directory: string
  private special: string[] = []

  constructor(private readonly root: string, private readonly source: ComplexDeliveryRun['source'], private readonly signal: AbortSignal,
    name: 'author-tree' | 'baseline-tree' | 'verification-tree' | 'integration-tree') {
    this.directory = path.join(root, name)
  }

  private async git(args: string[], directory = this.directory): Promise<Buffer> {
    return runDeliveryGit(directory, args, this.signal)
  }

  async targetCommit(branch: string) {
    const ref = `refs/heads/${branch}`
    await this.git(['check-ref-format', ref], this.source.repositoryRoot)
    const commit = (await this.git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], this.source.repositoryRoot)).toString().trim()
    if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(commit)) throw new Error('Could not read the local target branch commit.')
    return commit
  }

  async verifySource(branch?: string) {
    if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(this.source.commit)) throw new Error('The registered execution commit is invalid.')
    if (branch !== undefined) {
      if (await this.targetCommit(branch) !== this.source.commit) throw new Error('The target branch moved during the check.')
      return
    }
    const head = (await this.git(['rev-parse', '--verify', 'HEAD'], this.source.repositoryRoot)).toString().trim()
    if (head !== (this.source.snapshot?.originalCommit ?? this.source.commit)) throw new Error('The project HEAD changed after this delivery was registered. Review the current commit in a new delivery.')
  }

  async prepare(branch?: string) {
    await this.verifySource(branch)
    await fs.mkdir(this.root, { recursive: true })
    await rmsdPath(this.root, this.directory)
    await fs.mkdir(this.directory)
    await this.git(['init', '--quiet', '--template=', `--object-format=${this.source.commit.length === 64 ? 'sha256' : 'sha1'}`])
    await this.git(['config', 'core.symlinks', 'false'])
    await this.git(['-c', 'protocol.file.allow=always', 'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
      '--', !branch && this.source.snapshot ? this.source.snapshot.repositoryRoot : this.source.repositoryRoot, this.source.commit])
    await this.git(['checkout', '--quiet', '--detach', this.source.commit])
    this.special = (await this.git(['ls-tree', '-rz', '--full-tree', this.source.commit])).toString('utf8').split('\0')
      .filter(entry => /^(?:120000|160000) /.test(entry)).map(entry => entry.slice(entry.indexOf('\t') + 1))
  }

  async apply(patchPath: string) {
    await this.git(['apply', '--index', '--binary', '--', patchPath])
  }

  /** Use this independent repository's index to freeze all tracked and new files. */
  async snapshot(before: string = this.source.commit) {
    await this.git(['add', '-A'])
    const tree = (await this.git(['write-tree'])).toString().trim()
    const [patch, files, incremental] = await Promise.all([
      this.git(['diff', '--no-ext-diff', '--no-textconv', '--binary', '--no-renames', this.source.commit, tree, '--']),
      this.changedFiles(this.source.commit, tree), this.changedFiles(before, tree),
    ])
    return { tree, patch, files, incremental }
  }

  private async changedFiles(before: string, after: string) {
    return (await this.git(['diff', '--no-ext-diff', '--name-only', '--no-renames', '-z', before, after, '--'])).toString('utf8').split('\0').filter(Boolean)
  }

  async verifyTrackedTree(tree: string) {
    if ((await this.git(['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', tree, '--'])).length) {
      throw new Error('The verification command modified tracked code. Its result is not evidence for the approved snapshot.')
    }
  }

  async filePath(file: string) {
    const relative = deliveryExecutionPath(file)
    if (this.special.some(value => relative === value || relative.startsWith(`${value}/`))) throw new Error('Symbolic links and submodules are outside delivery file operations.')
    return rmsdPath(this.directory, path.join(this.directory, relative))
  }

  private async content(file: string) {
    const owned = await this.filePath(file)
    const stat = await fs.stat(owned).catch(error => { if (error.code === 'ENOENT') return undefined; throw error })
    if (!stat) return { owned }
    if (!stat.isFile() || stat.size > MAX_TEXT) throw new Error('Use a text file no larger than 512 KiB.')
    const bytes = await fs.readFile(owned)
    const text = bytes.toString('utf8')
    if (!Buffer.from(text).equals(bytes) || text.includes('\0')) throw new Error('Use a UTF-8 text file.')
    return { owned, text, mode: stat.mode & 0o777 }
  }

  async read(file: string, start: unknown = 1) {
    const { text } = await this.content(file)
    if (text === undefined) throw new Error('This file does not exist in the delivery worktree.')
    if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 1) throw new Error('Starting line must be a positive integer.')
    const lines = text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? []
    if (start > lines.length) throw new Error('Starting line is outside the file.')
    return { path: file, start, content: lines.slice(start - 1, start + 59).join('').slice(0, 16_000) }
  }

  async edit(task: DeliveryTaskDefinition, file: string, oldText: unknown, newText: unknown) {
    this.signal.throwIfAborted()
    if (!coversDeliveryPath(task, file)) throw new Error('This task has no permission to change the specified path.')
    if ((oldText !== null && typeof oldText !== 'string') || (newText !== null && typeof newText !== 'string')) {
      throw new Error('Provide exact old and new text. Use null for a missing file or deliberate deletion.')
    }
    const { owned, text, mode } = await this.content(file)
    if (oldText === null && text !== undefined) throw new Error('The file already exists.')
    if (oldText !== null && text === undefined) throw new Error('The file does not exist.')
    if (newText === null) {
      if (text === undefined || oldText !== text) throw new Error('Deletion requires the exact full existing file text.')
      this.signal.throwIfAborted()
      await fs.unlink(owned)
      return { path: file, operation: 'delete' }
    }
    if (typeof newText !== 'string') throw new Error('New text must be a string.')
    const prior = text ?? ''
    let next = newText
    if (typeof oldText === 'string') {
      const offset = prior.indexOf(oldText)
      if (offset === -1 || (oldText === '' ? prior !== '' : prior.indexOf(oldText, offset + 1) !== -1)) throw new Error('The old text must match exactly once.')
      next = prior.slice(0, offset) + newText + prior.slice(offset + oldText.length)
    }
    if (Buffer.byteLength(next) > MAX_TEXT) throw new Error('The edited file exceeds 512 KiB.')
    this.signal.throwIfAborted()
    await writeFileAtomicAsync(owned, next)
    if (mode !== undefined && process.platform !== 'win32') await fs.chmod(owned, mode)
    return { path: file, operation: oldText === null ? 'create' : 'replace' }
  }
}
