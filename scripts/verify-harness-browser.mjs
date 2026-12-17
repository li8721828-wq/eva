import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const root = fileURLToPath(new URL('..', import.meta.url))
const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-harness-browser-test-'))
const outputDirectory = path.join(root, 'tmp')
await fs.mkdir(outputDirectory, { recursive: true })
const entry = path.join(outputDirectory, path.basename(userData) + '.cjs')
try {
  await build({
    entryPoints: [path.join(root, 'tests/browser/harness-browser-runner.ts')], outfile: entry,
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'warning',
  })
  const env = { ...process.env, EVA_UI_CHECK_USER_DATA: userData, EVA_BROWSER_TEST_NODE: process.execPath }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, [entry, ...process.argv.slice(2)], { env, cwd: root, windowsHide: true, stdio: 'inherit' })
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', code => resolve(code ?? 1))
  })
} finally {
  await fs.unlink(entry).catch(() => undefined)
  const target = await fs.realpath(userData)
  if (path.dirname(target) !== await fs.realpath(os.tmpdir()) || !path.basename(target).startsWith('eva-harness-browser-test-')) {
    throw new Error('Invalid browser verification directory')
  }
  await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
