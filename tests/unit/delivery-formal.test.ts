import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { parseReducer, interpretReducer, reducerCorrespondence } from '../../src/main/services/delivery-reducer-interpreter'
import { inspectBundledLean, runBundledLean } from '../../src/main/services/delivery-lean-toolchain'
import { runDeliveryFormal, assertFormalEvidence, transitionLean } from '../../src/main/services/delivery-formal-runner'
import { ComplexDeliveryStore } from '../../src/main/storage/complex-delivery-store'
import { DeliveryExecutionWorktree } from '../../src/main/services/delivery-execution-worktree'
import { writeContractPublication, contractBasis } from '../../src/main/services/delivery-contract-store'
import type { FormalTransitionProperty, DeliveryBusinessDsl } from '../../src/shared/types/delivery-contract'

const source = 'export function transition(state: string, event: string) { const stop = state === "cancelled" || event === "cancel"; if (stop) return {state: "cancelled", actions: []}; return {state: "running", actions: ["dispatch"]}; }'
const property: FormalTransitionProperty = { id: 'P-01', kind: 'terminal-state', acceptanceIds: ['AC-01'], required: true,
  target: { path: 'transition.ts', exportName: 'transition' }, states: ['running', 'cancelled'], events: ['tick', 'cancel'], terminal: 'cancelled', transitions: [
    { state: 'running', event: 'tick', next: 'running', actions: ['dispatch'] }, { state: 'running', event: 'cancel', next: 'cancelled', actions: [] },
    { state: 'cancelled', event: 'tick', next: 'cancelled', actions: [] }, { state: 'cancelled', event: 'cancel', next: 'cancelled', actions: [] },
  ] }
const signal = () => new AbortController().signal
let root: string
beforeAll(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-native-formal-')) })
afterAll(async () => {
  if (root && path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('eva-native-formal-')) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})

describe('capability-free source correspondence', () => {
  it('matches the real source for all declared inputs and catches a changed implementation', () => {
    expect(reducerCorrespondence(source, property).status).toBe('matched')
    const program = parseReducer(source, 'transition')
    const reference = (state: string, event: string) => state === 'cancelled' || event === 'cancel' ? { state: 'cancelled', actions: [] } : { state: 'running', actions: ['dispatch'] }
    for (const state of property.states) for (const event of property.events) expect(interpretReducer(program, state, event)).toEqual(reference(state, event))
    expect(reducerCorrespondence(source.replace('const stop =', 'const stop = false &&'), property)).toMatchObject({ status: 'refuted' })
  })
  it.each([
    'return process.env.SECRET;', 'return globalThis;', 'return (() => { throw 1 })();', 'while(true) {}',
    'return {state, actions: [...event]};', 'return {get state(){return state}, actions: []};', 'return import("node:fs");',
    'return {state: "cancelled", actions: []}; require("node:fs").writeFileSync("oops", "x");',
    'return {state: "cancelled", state: "running", actions: []};',
  ])('rejects effects and unsupported syntax even in unreachable code: %s', body => {
    expect(() => parseReducer(`export function transition(state, event) { ${body} }`, 'transition')).toThrow()
  })
  it('preserves lexical scopes and conditional behavior', () => {
    const program = parseReducer('export function transition(state,event) { if(state === "cancelled") { const next = "cancelled"; return {state: next, actions: []}; } return event === "cancel" ? {state:"cancelled",actions:[]} : {state,actions:["dispatch"]}; }', 'transition')
    for (const row of property.transitions) expect(interpretReducer(program, row.state, row.event)).toEqual({ state: row.next, actions: row.actions })
    expect(() => parseReducer('export function transition(state,event) { let x = state; return {state:x, actions:[]}; }', 'transition')).toThrow('const')
    expect(() => parseReducer('export function transition(state,event) { return {state,actions:[]} }\n'.repeat(100), 'transition')).toThrow('one exported')
  })
})

describe('bundled native Lean', () => {
  it('fails closed for missing components and pre-cancelled work without searching PATH', async () => {
    await expect(inspectBundledLean(path.join(root, 'missing'), signal())).rejects.toThrow('无需安装 Docker')
    const controller = new AbortController(); controller.abort(new Error('cancelled before launch'))
    await expect(inspectBundledLean(path.resolve('build/formal-toolchain'), controller.signal)).rejects.toThrow('cancelled before launch')
  })
  it.skipIf(!existsSync('build/formal-toolchain/manifest.json'))('runs a real proof/replay, rejects a false theorem, binds the real final tree and detects evidence tampering', async () => {
    const directory = path.resolve('build/formal-toolchain'), toolchain = await inspectBundledLean(directory, signal())
    const work = path.join(root, 'proof'); await fs.mkdir(work)
    await fs.writeFile(path.join(work, 'Model0.lean'), transitionLean(property))
    expect((await runBundledLean(toolchain, work, 'Model0', signal())).audit).toContain('terminal_run')
    await fs.writeFile(path.join(work, 'Model1.lean'), 'theorem terminal_step : False := by decide\n')
    await expect(runBundledLean(toolchain, work, 'Model1', signal())).rejects.toThrow()
    const controller = new AbortController(); controller.abort(new Error('stopped'))
    await expect(runBundledLean(toolchain, work, 'Model0', controller.signal)).rejects.toThrow('stopped')
    const during = new AbortController()
    const pending = runBundledLean(toolchain, work, 'Model0', during.signal)
    during.abort(new Error('stopped after launch'))
    await expect(pending).rejects.toThrow('stopped after launch')
    const repo = path.join(root, 'repo'); await fs.mkdir(repo)
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true }).trim()
    git('init', '-q'); git('config', 'user.name', 'Native Formal Test'); git('config', 'user.email', 'test@example.invalid')
    await fs.writeFile(path.join(repo, 'transition.ts'), source)
    git('add', '.'); git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline')
    const store = new ComplexDeliveryStore(path.join(root, 'data'), { legacyFixtures: true }), workspaceId = randomUUID()
    const run = await store.create({ workspaceId, sourceConversationId: randomUUID(), projectPath: repo, workingPath: repo }, { requestId: randomUUID(), title: 'native proof', requirement: '取消后不再派发。' })
    const id = randomUUID(), patchSha256 = await store.writeExecutionPatch(run, id, Buffer.alloc(0))
    run.execution = { authorSessionId: randomUUID(), checkerSessionId: randomUUID(), decisions: [], candidates: [{ id, sha256: 'a'.repeat(64), evidence: [], openQuestions: [],
      executionResult: { baselineCommit: run.source.commit, patchSha256, files: [], tasks: [], recipe: { kind: 'node-test', target: 'transition.test.mjs', isolated: false } } }] }
    run.contract = { version: 1, phase: 'formal', state: 'running', answers: [] }
    const dsl: DeliveryBusinessDsl = { version: 1, declarations: [], outsideDsl: [], formalProperties: [property] }
    run.contract.dsl = await writeContractPublication(store, run, contractBasis(run, 'dsl'), dsl, { verdict: 'pass', summary: '受控验证夹具' })
    run.contract.formal = await runDeliveryFormal(store, run, dsl, signal())
    expect(run.contract.formal, JSON.stringify(run.contract.formal)).toMatchObject({ status: 'satisfied', properties: [{ id: 'P-01', status: 'proved' }] })
    expect(await assertFormalEvidence(store, run)).toBe(run.contract.formal.sha256)
    const integratedRoot = path.join(root, 'integration'); await fs.mkdir(integratedRoot)
    const tree = new DeliveryExecutionWorktree(integratedRoot, run.source, signal(), 'integration-tree')
    await tree.prepare()
    const treeHash = (await tree.snapshot()).tree
    const integrated = await runDeliveryFormal(store, run, dsl, signal(), { tree, treeHash, targetCommit: run.source.commit })
    expect(integrated.status, JSON.stringify(integrated)).toBe('satisfied')
    expect(await assertFormalEvidence(store, run, integrated, { tree: treeHash, targetCommit: run.source.commit })).toBe(integrated.sha256)
    await expect(assertFormalEvidence(store, run, integrated, { tree: treeHash, targetCommit: '0'.repeat(40) })).rejects.toThrow('过期')
    await fs.writeFile(await tree.filePath('transition.ts'), source.replace('const stop =', 'const stop = false &&'))
    const changed = (await tree.snapshot()).tree
    const mismatch = await runDeliveryFormal(store, run, dsl, signal(), { tree, treeHash: changed, targetCommit: run.source.commit })
    expect(mismatch).toMatchObject({ status: 'blocked', properties: [{ id: 'P-01', status: 'refuted' }] })
    const evidence = path.join(store.artifactDirectory(run, run.contract.formal.id), 'formal-input', 'Model0.lean')
    await fs.appendFile(evidence, '\n-- changed archived proof')
    await expect(assertFormalEvidence(store, run)).rejects.toThrow('modified')
    const metadata = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'))
    const fake = path.join(root, 'changed-bundle'); await fs.mkdir(fake)
    metadata.files = [{ path: 'bin/lean.exe', sha256: '0'.repeat(64) }]
    await fs.writeFile(path.join(fake, 'manifest.json'), JSON.stringify(metadata)); await fs.mkdir(path.join(fake, 'bin'))
    await fs.writeFile(path.join(fake, 'bin/lean.exe'), 'tampered')
    await expect(inspectBundledLean(fake, signal())).rejects.toThrow('校验失败')
  }, 120000)
})
