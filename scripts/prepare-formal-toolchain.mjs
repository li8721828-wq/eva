// Developer/build preparation only. Installed Eva never downloads a toolchain.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileDigest, inventory, runtimeEntry } from './formal-toolchain-files.mjs'

const exec = promisify(execFile)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pins = JSON.parse(await fs.readFile(path.join(root, 'resources/formal/toolchains.json'), 'utf8'))
const target = `${process.platform}-${process.arch}`
const asset = pins.assets[target]
if (!asset) throw new Error(`No bundled Lean toolchain for ${target}.`)
const output = path.join(root, 'build/formal-toolchain')
const cache = path.join(root, 'tmp/formal-download')
await fs.mkdir(cache, { recursive: true })
const archive = path.join(cache, asset.name)
let cached = false
try { cached = await fileDigest(archive) === asset.sha256 } catch { /* not prepared */ }
if (!cached) {
  if (!process.argv.includes('--download')) throw new Error('Pinned Lean archive is missing. Run node scripts/prepare-formal-toolchain.mjs --download on the build machine; end users need no extra installation.')
  const partial = archive + '.partial'
  console.log(`Downloading official Lean ${pins.version} for ${target}...`)
  await exec(process.platform === 'win32' ? 'curl.exe' : 'curl', ['--fail', '--location', '--retry', '2', '--output', partial,
    `https://github.com/leanprover/lean4/releases/download/v${pins.version}/${asset.name}`], { timeout: 30 * 60_000, windowsHide: true })
  if (await fileDigest(partial) !== asset.sha256) throw new Error('Lean archive checksum mismatch.')
  await fs.rename(partial, archive)
}
// tar handles the official ZIP without adding an installer/runtime dependency.
const listing = (await exec('tar', ['-tf', archive], { maxBuffer: 8 * 1024 * 1024, windowsHide: true })).stdout.trim().split(/\r?\n/)
const top = listing[0].split('/')[0]
if (!/^lean-4\.28\.0-[\w]+$/.test(top)) throw new Error('Unexpected Lean archive root.')
const selected = listing.filter(entry => {
  if (entry.includes('\\') || entry.split('/').some(part => part === '..') || !entry.startsWith(top + '/')) throw new Error('Invalid archive path.')
  return runtimeEntry(entry.slice(top.length + 1))
})
const pending = path.join(root, 'build/formal-toolchain-pending')
// Both deletion targets are fixed children of this repository's build directory.
await fs.rm(pending, { recursive: true, force: true })
await fs.mkdir(pending, { recursive: true })
const listFile = path.join(cache, 'runtime-files.txt')
await fs.writeFile(listFile, selected.join('\n') + '\n')
await exec('tar', ['-xf', archive, '--strip-components=1', '-C', pending, '-T', listFile], { timeout: 10 * 60_000, maxBuffer: 1024 * 1024, windowsHide: true })
const executable = path.join(pending, 'bin', process.platform === 'win32' ? 'lean.exe' : 'lean')
const checker = path.join(pending, 'bin', process.platform === 'win32' ? 'leanchecker.exe' : 'leanchecker')
await fs.access(checker)
if (process.platform !== 'win32') { await fs.chmod(executable, 0o755); await fs.chmod(checker, 0o755) }
const version = (await exec(executable, ['--version'], { timeout: 10000, windowsHide: true })).stdout.trim()
if (!version.includes(`version ${pins.version}`)) throw new Error('Unexpected Lean version.')
const files = await inventory(pending)
const manifest = { version: pins.version, target, archiveSha256: asset.sha256, files }
await fs.writeFile(path.join(pending, 'manifest.json'), JSON.stringify(manifest, null, 2))
await fs.rm(output, { recursive: true, force: true })
for (let attempt = 0; ; attempt++) {
  try { await fs.rename(pending, output); break }
  catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 10) throw error
    // Windows scanners may briefly retain handles after the version probe.
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}
console.log(`Prepared bundled ${version}: ${files.length} runtime/license files.`)
