import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { inventory } from './formal-toolchain-files.mjs'

const exec = promisify(execFile)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const directory = path.join(root, 'build/formal-toolchain')
const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'))
const pins = JSON.parse(await fs.readFile(path.join(root, 'resources/formal/toolchains.json'), 'utf8'))
const target = `${process.platform}-${process.arch}`
if (manifest.target !== target || manifest.version !== pins.version || manifest.archiveSha256 !== pins.assets[target]?.sha256) throw new Error('Lean bundle identity mismatch.')
const files = await inventory(directory)
if (JSON.stringify(files) !== JSON.stringify(manifest.files)) throw new Error('Lean bundle content changed or is incomplete.')
for (const name of ['LICENSE', 'LICENSES', 'lib/lean/Init.olean']) if (!files.some(file => file.path === name)) throw new Error(`Lean runtime/license file missing: ${name}`)
const extension = process.platform === 'win32' ? '.exe' : ''
const lean = path.join(directory, 'bin', 'lean' + extension), checker = path.join(directory, 'bin', 'leanchecker' + extension)
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-lean-smoke-'))
try {
  const env = { PATH: path.join(directory, 'bin'), LEAN_SYSROOT: directory, LEAN_PATH: work + path.delimiter + path.join(directory, 'lib/lean'),
    TEMP: work, TMP: work, TMPDIR: work, ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } : {}) }
  const options = { cwd: work, env, windowsHide: true, timeout: 120000, maxBuffer: 256 * 1024 }
  await fs.writeFile(path.join(work, 'Model0.lean'), 'theorem smoke : (true && false) = false := by decide\n#print axioms smoke\n')
  const result = await exec(lean, ['-M', '512', '-T', '400000', '-j', '1', '-o', 'Model0.olean', 'Model0.lean'], options)
  if (!/smoke.*does not depend on any axioms/.test(result.stdout)) throw new Error('Lean proof smoke audit failed.')
  await exec(checker, ['Model0'], options)
  await fs.writeFile(path.join(work, 'Invalid.lean'), 'theorem invalid : False := by decide\n')
  const invalid = await exec(lean, ['-M', '512', 'Invalid.lean'], options).then(() => true, () => false)
  if (invalid) throw new Error('Lean accepted a false theorem.')
  console.log(`Verified bundled Lean ${pins.version}: ${files.length} runtime/license files, real proof/replay and false-theorem rejection.`)
} finally {
  if (path.dirname(work) !== path.resolve(os.tmpdir()) || !path.basename(work).startsWith('eva-lean-smoke-')) throw new Error('Unexpected Lean smoke directory.')
  await fs.rm(work, { recursive: true, force: true, maxRetries: 3 })
}
