import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { DeliveryVerificationRecipe, DeliveryVerificationResult } from '../../shared/types/complex-delivery'
import { findHostExecutable, MavenBuildError, runMaven } from './codegen/maven-host-process'
import { DeliveryExecutionWorktree, deliveryExecutionPath } from './delivery-execution-worktree'
import { redactSensitiveText } from './memory-sanitizer'
import type { ContractPublication, DeliveryAcceptanceSuite } from '../../shared/types/delivery-contract'
import { withAcceptanceFiles } from './delivery-acceptance-suite'
import { contractHash } from './delivery-contract-schema'
import { DOMParser } from '@xmldom/xmldom'

export function bindAcceptanceResults(suite: ContractPublication<DeliveryAcceptanceSuite>, snapshot: string, output: string,
  junit: Array<{ name: string; status: 'passed' | 'failed' | 'skipped' }> = []): NonNullable<DeliveryVerificationResult['acceptance']> {
  const results = suite.data.recipe.kind === 'node-test' ? [...output.matchAll(/^(ok|not ok) \d+ - (.+)\r?$/gm)].map(match => ({
    name: match[2].replace(/\s+#\s*(?:SKIP|TODO).*$/i, '').trim(), status: /\s+#\s*(?:SKIP|TODO)/i.test(match[2]) ? 'skipped' as const : match[1] === 'ok' ? 'passed' as const : 'failed' as const,
  })) : junit
  const cases = suite.data.bindings.map(binding => {
    const matches = results.filter(result => result.name === binding.testName)
    return { ...binding, status: matches.length === 1 ? matches[0].status : 'missing' as const,
      sourceSha256: contractHash(suite.data.files.find(file => file.path === binding.path)!.source), outputSha256: contractHash(output) }
  })
  const payload = { suite: { id: suite.id, sha256: suite.sha256 }, cases }
  return { ...payload, sha256: contractHash({ ...payload, snapshot }) }
}

export function junitCases(xml: string): Array<{ name: string; status: 'passed' | 'failed' | 'skipped' }> {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('JUnit reports cannot contain external declarations.')
  const document = new DOMParser({ onError: level => { if (level !== 'warning') throw new Error('Invalid JUnit XML.') } }).parseFromString(xml, 'text/xml')
  return Array.from(document.getElementsByTagName('testcase')).map(test => ({ name: `${test.getAttribute('classname')}#${test.getAttribute('name')}`,
    status: test.getElementsByTagName('failure').length || test.getElementsByTagName('error').length ? 'failed' : test.getElementsByTagName('skipped').length ? 'skipped' : 'passed' }))
}

export function validateDeliveryVerification(recipe: DeliveryVerificationRecipe | undefined): void {
  if (recipe === undefined) return
  if (!recipe || (recipe.kind !== 'node-test' && recipe.kind !== 'maven-test') || typeof recipe.isolated !== 'boolean') {
    throw new Error('Select a supported project test runner.')
  }
  const target = deliveryExecutionPath(recipe.target)
  if (recipe.kind === 'maven-test' ? !/^(?:[\w.-]+\/)*pom\.xml$/i.test(target) : !/\.(?:js|mjs|cjs)$/i.test(target)) {
    throw new Error('Select a repository-relative JavaScript test file or Maven pom.xml.')
  }
}

function testEnvironment(cwd: string): NodeJS.ProcessEnv {
  const keys = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'JAVA_HOME', 'M2_HOME', 'MAVEN_HOME', 'LANG', 'LC_ALL'])
  const scratch = path.join(path.dirname(cwd), 'test-scratch')
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => keys.has(key.toUpperCase()))),
    TEMP: scratch, TMP: scratch, TMPDIR: scratch, ELECTRON_RUN_AS_NODE: '1' }
}

function runNodeTest(cwd: string, target: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<{ output: string; code: number | null }> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32'
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--', `./${target}`], {
      cwd, env, windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    let stopError: Error | undefined
    let killing: Promise<void> | undefined
    const stop = (error: Error) => {
      if (stopError) return
      stopError = error
      const pid = child.pid
      if (!pid) return
      if (windows) {
        killing = new Promise(resolve => execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
          ['/pid', String(pid), '/t', '/f'], { windowsHide: true, timeout: 8000 }, error => { if (error) child.kill(); resolve() }))
      } else {
        try { process.kill(-pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
      }
    }
    const abort = () => stop(new Error('Delivery verification was stopped.'))
    const timer = setTimeout(() => stop(new Error('Node verification timed out.')), 120_000)
    const collect = (chunk: string) => { output = (output + chunk).slice(-192 * 1024) }
    child.stdout.setEncoding('utf8').on('data', collect)
    child.stderr.setEncoding('utf8').on('data', collect)
    child.on('error', error => { stopError ??= error })
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    child.once('close', async code => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      await killing
      if (stopError) reject(stopError)
      else resolve({ output, code })
    })
  })
}

export async function verifyDeliverySnapshot(worktree: DeliveryExecutionWorktree, recipe: DeliveryVerificationRecipe,
  snapshot: string, signal: AbortSignal, suite?: ContractPublication<DeliveryAcceptanceSuite>): Promise<DeliveryVerificationResult> {
  if (suite) return withAcceptanceFiles(worktree, suite.data, () => verifySnapshot(worktree, recipe, snapshot, signal, suite))
  return verifySnapshot(worktree, recipe, snapshot, signal)
}

async function verifySnapshot(worktree: DeliveryExecutionWorktree, recipe: DeliveryVerificationRecipe,
  snapshot: string, signal: AbortSignal, suite?: ContractPublication<DeliveryAcceptanceSuite>): Promise<DeliveryVerificationResult> {
  const command = recipe.kind === 'node-test' ? `node --test --test-reporter=tap -- ${JSON.stringify(`./${recipe.target}`)}`
    : `mvn -B -o -f ${recipe.target} -DskipTests=false -Dmaven.test.skip=false test`
  const outcome = (status: DeliveryVerificationResult['status'], output: string) => ({ command, snapshot, status,
    output: redactSensitiveText(output.replace(/\x1b\[[\d;]*m/g, ''), 4200) })
  try {
    if (!(await fs.stat(await worktree.filePath(recipe.target))).isFile()) return outcome('blocked', 'The test target is unavailable in this snapshot.')
    const env = testEnvironment(worktree.directory)
    await fs.mkdir(env.TEMP!, { recursive: true })
    if (recipe.kind === 'node-test') {
      const { output, code } = await runNodeTest(worktree.directory, recipe.target, env, signal)
      if (suite) {
        const acceptance = bindAcceptanceResults(suite, snapshot, output)
        return { ...outcome(code === 0 && acceptance.cases.every(item => item.status === 'passed') ? 'passed' : 'failed', output), acceptance }
      }
      if (code !== 0) return outcome('failed', `Exit ${code ?? 'signal'}: ${output}`)
      return /^# pass [1-9]\d*\s*$/m.test(output) ? outcome('passed', output) : outcome('blocked', `No passing Node test was reported. ${output}`)
    }
    const maven = await findHostExecutable(process.platform === 'win32' ? 'mvn.cmd' : 'mvn')
    const reports = suite ? [...new Set(suite.data.bindings.map(binding => path.posix.join(path.posix.dirname(recipe.target), 'target/surefire-reports', `TEST-${binding.testName.split('#')[0]}.xml`)))] : []
    for (const report of reports) await fs.rm(await worktree.filePath(report), { force: true })
    let exitFailed = false
    const output = await runMaven(maven, worktree.directory, ['-B', '-o', '-f', recipe.target, '-DskipTests=false', '-Dmaven.test.skip=false', 'test'],
      '交付验证', 180_000, signal, env).catch(error => { if (!suite || !(error instanceof MavenBuildError)) throw error; exitFailed = true; return error.message })
    if (suite) {
      const cases = []
      let raw = output
      for (const report of reports) {
        const filename = await worktree.filePath(report), stat = await fs.lstat(filename).catch(() => undefined)
        if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) continue
        const xml = await fs.readFile(filename, 'utf8'); cases.push(...junitCases(xml)); raw += xml
      }
      const acceptance = bindAcceptanceResults(suite, snapshot, raw, cases)
      return { ...outcome(!exitFailed && acceptance.cases.every(item => item.status === 'passed') ? 'passed' : 'failed', output), acceptance }
    }
    const tests = [...output.matchAll(/Tests run:\s*(\d+),\s*Failures:\s*0,\s*Errors:\s*0,\s*Skipped:\s*(\d+)/g)]
    return tests.some(match => Number(match[1]) > Number(match[2])) ? outcome('passed', output) : outcome('blocked', `No passing Maven test was reported. ${output}`)
  } catch (error) {
    signal.throwIfAborted()
    return outcome(error instanceof MavenBuildError ? 'failed' : 'blocked', error instanceof Error ? error.message : 'Test preparation failed.')
  }
}
