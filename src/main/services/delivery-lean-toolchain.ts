import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { spawn } from 'node:child_process'
import pins from '../../../resources/formal/toolchains.json'
import { contractHash } from './delivery-contract-schema'

interface ToolchainManifest { version: string; target: string; archiveSha256: string; files: Array<{ path: string; sha256: string }> }
export interface BundledLean { directory: string; lean: string; checker: string; identity: string; manifestSha256: string }

async function executeLean(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; timeout?: number }) {
  options.signal.throwIfAborted()
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    let error: Error | undefined, bytes = 0
    const stdout: Buffer[] = [], stderr: Buffer[] = []
    const stop = (reason: Error) => { error ??= reason; child.kill('SIGKILL') }
    const abort = () => stop(options.signal.reason instanceof Error ? options.signal.reason : new Error('Lean verification cancelled.'))
    const timer = setTimeout(() => stop(new Error('Lean verification timed out.')), options.timeout ?? 120000)
    options.signal.addEventListener('abort', abort, { once: true })
    if (options.signal.aborted) abort()
    const collect = (target: Buffer[]) => (data: Buffer) => {
      bytes += data.length
      if (bytes > 256 * 1024) { stop(new Error('Lean output exceeded its limit.')); return }
      target.push(data)
    }
    child.stdout.on('data', collect(stdout)); child.stderr.on('data', collect(stderr))
    child.on('error', failure => { error ??= failure })
    // Await close even after abort/error: cleanup cannot race a still-open proof process.
    child.on('close', code => {
      clearTimeout(timer); options.signal.removeEventListener('abort', abort)
      const output = { stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') }
      if (error) reject(error)
      else if (code !== 0) reject(new Error(`Lean exited with code ${code}: ${(output.stdout + output.stderr).slice(0, 3000)}`))
      else resolve(output)
    })
  })
}

export async function bundledLeanDirectory() {
  if (process.versions.electron) {
    const { app } = await import('electron')
    return app.isPackaged ? path.join(process.resourcesPath, 'formal-toolchain') : path.join(app.getAppPath(), 'build/formal-toolchain')
  }
  return path.resolve('build/formal-toolchain')
}

export async function inspectBundledLean(directory: string, signal: AbortSignal): Promise<BundledLean> {
  signal.throwIfAborted()
  const target = `${process.platform}-${process.arch}`
  const asset = pins.assets[target as keyof typeof pins.assets]
  if (!asset) throw new Error(`此平台尚无随包提供的 Lean 验证组件：${target}。`)
  const root = path.resolve(directory)
  const manifestPath = path.join(root, 'manifest.json')
  const stat = await fs.lstat(manifestPath).catch(() => { throw new Error('Eva 内置 Lean 验证组件缺失，请修复或重新安装 Eva；无需安装 Docker 或单独安装 Lean。') })
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw new Error('Invalid bundled Lean manifest.')
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as ToolchainManifest
  if (manifest.version !== pins.version || manifest.target !== target || manifest.archiveSha256 !== asset.sha256
    || !Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > 30000) throw new Error('Bundled Lean identity does not match this Eva release.')
  const names = new Set<string>()
  const actualRoot = await fs.realpath(root)
  for (const file of manifest.files) {
    signal.throwIfAborted()
    if (!file || typeof file.path !== 'string' || !/^[\w+./-]+$/.test(file.path) || path.posix.isAbsolute(file.path)
      || file.path.split('/').some(part => !part || part === '.' || part === '..') || !/^[a-f0-9]{64}$/.test(file.sha256) || names.has(file.path)) throw new Error('Invalid bundled Lean file index.')
    names.add(file.path)
    const filename = path.join(root, file.path), entry = await fs.lstat(filename)
    const actual = await fs.realpath(filename)
    const expected = path.join(actualRoot, file.path)
    if (!entry.isFile() || entry.isSymbolicLink() || actual !== expected) throw new Error('Bundled Lean runtime paths must not be redirected.')
    const hash = createHash('sha256'), stream = createReadStream(filename, { signal })
    for await (const chunk of stream) hash.update(chunk)
    if (hash.digest('hex') !== file.sha256) throw new Error(`Eva 内置 Lean 组件校验失败：${file.path}。请修复安装。`)
  }
  const extension = process.platform === 'win32' ? '.exe' : ''
  const lean = `bin/lean${extension}`, checker = `bin/leanchecker${extension}`
  for (const required of [lean, checker, 'lib/lean/Init.olean', 'LICENSE', 'LICENSES']) if (!names.has(required)) throw new Error(`Bundled Lean is incomplete: ${required}`)
  return { directory: root, lean: path.join(root, lean), checker: path.join(root, checker), identity: `bundled-lean-${pins.version}-${target}`, manifestSha256: contractHash(manifest) }
}

export async function runBundledLean(toolchain: BundledLean, work: string, module: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!/^Model\d{1,2}$/.test(module)) throw new Error('Invalid host-generated Lean module name.')
  // Only application-generated proofs run. No project imports, #eval, plugins,
  // Lake hooks, shell commands, or native project executables are accepted.
  const env: NodeJS.ProcessEnv = {
    PATH: path.join(toolchain.directory, 'bin'),
    LEAN_PATH: work + path.delimiter + path.join(toolchain.directory, 'lib/lean'),
    LEAN_SYSROOT: toolchain.directory, TEMP: work, TMP: work, TMPDIR: work,
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } : {}),
  }
  const options = { cwd: work, env, signal }
  const proof = await executeLean(toolchain.lean, ['-M', '512', '-T', '400000', '-j', '1', '-o', `${module}.olean`, `${module}.lean`], options)
  const audit = proof.stdout + proof.stderr
  for (const theorem of ['terminal_step', 'terminal_no_actions', 'terminal_run']) {
    if (!new RegExp(`['"]?${theorem}['"]? does not depend on any axioms`).test(audit)) throw new Error(`Lean theorem audit failed: ${theorem}. ${audit.slice(0, 2000)}`)
  }
  if (/sorryAx|native_decide/.test(audit)) throw new Error('Unapproved Lean proof dependency.')
  signal.throwIfAborted()
  const replay = await executeLean(toolchain.checker, [module], options)
  const version = await executeLean(toolchain.lean, ['--version'], { ...options, timeout: 10000 })
  if (!version.stdout.includes(`version ${pins.version}`)) throw new Error('Unexpected bundled Lean process version.')
  return { audit, replay: replay.stdout + replay.stderr, version: version.stdout.trim(), manifestSha256: toolchain.manifestSha256, identity: toolchain.identity }
}
