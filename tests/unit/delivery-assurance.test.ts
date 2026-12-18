import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import type { NormalizedRequirement, DeliveryBusinessDsl, FormalTransitionProperty } from '../../src/shared/types/delivery-contract'
import { requirementChanges } from '../../src/main/services/delivery-requirement-changes'
import { validateBusinessDsl, validateSpecification, contractHash } from '../../src/main/services/delivery-contract-schema'
import { validateAcceptanceSuite, assertAcceptanceEvidence } from '../../src/main/services/delivery-acceptance-suite'
import { bindAcceptanceResults, junitCases, verifyDeliverySnapshot } from '../../src/main/services/delivery-verification'
import { formalOutcome, runDeliveryFormal, assertFormalEvidence } from '../../src/main/services/delivery-formal-runner'
import { assertBusinessCall, verifyFormalIntegration } from '../../src/main/services/delivery-formal-integration'
import { ComplexDeliveryStore } from '../../src/main/storage/complex-delivery-store'
import { contractBasis, writeContractPublication } from '../../src/main/services/delivery-contract-store'
import { DeliveryExecutionWorktree } from '../../src/main/services/delivery-execution-worktree'

const normalized = (): NormalizedRequirement => ({ template: 'software', chapters: Array.from({ length: 9 }, (_, i) => ({ number: i + 1, text: '取消与审批规则' })),
  rules: [{ id: 'BR-01', text: '取消后不再派发', origin: 'input-stated', citations: [] }, { id: 'BR-02', text: '管理员审批', origin: 'input-stated', citations: [] }],
  acceptance: [{ id: 'AC-01', ruleIds: ['BR-01'], kind: 'normal', scenario: '正常派发', preconditions: '运行中', input: 'tick', expected: 'dispatch', verification: '真实业务入口' },
    { id: 'AC-02', ruleIds: ['BR-01'], kind: 'rejection', scenario: '取消不派发', preconditions: '已取消', input: 'tick', expected: '无动作', verification: '真实业务入口' }], questions: [],
  verificationPolicy: [{ acceptanceId: 'AC-01', formal: 'not-applicable', rationale: '正常结果由独立测试覆盖' }, { acceptanceId: 'AC-02', formal: 'required', rationale: '必须保证终态' }] })
const property = (): FormalTransitionProperty => ({ id: 'P-01', kind: 'terminal-state', required: true, acceptanceIds: ['AC-02'], target: { path: 'transition.mjs', exportName: 'transition' },
  integration: { entrypoint: { path: 'entry.mjs', exportName: 'handleTask' } }, states: ['running', 'cancelled'], events: ['tick', 'cancel'], terminal: 'cancelled', transitions: [
    { state: 'running', event: 'tick', next: 'running', actions: ['dispatch'] }, { state: 'running', event: 'cancel', next: 'cancelled', actions: [] },
    { state: 'cancelled', event: 'tick', next: 'cancelled', actions: [] }, { state: 'cancelled', event: 'cancel', next: 'cancelled', actions: [] },
  ] })
const dsl = (): DeliveryBusinessDsl => ({ version: 1, declarations: [{ id: 'DSL-01', kind: 'state', specificationIds: ['SPEC-01'], semantics: '取消是终态' }], outsideDsl: [], formalProperties: [property()] })
const recipe = { kind: 'node-test', target: 'acceptance.test.mjs', isolated: false } as const
const reducer = 'export function transition(state,event) { if(state === "cancelled" || event === "cancel") return {state:"cancelled",actions:[]}; return {state:"running",actions:["dispatch"]}; }'
const entry = 'import {transition} from "./transition.mjs"; export function handleTask(state,event) { return transition(state,event); }'
const tests = `import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handleTask} from './entry.mjs';
test('AC-01',()=>assert.deepEqual(handleTask('running','tick'),{state:'running',actions:['dispatch']}));
test('AC-02',()=>assert.deepEqual(handleTask('cancelled','tick'),{state:'cancelled',actions:[]}));
`
const suite = () => validateAcceptanceSuite({ files: [{ path: recipe.target, source: tests }], bindings: ['AC-01', 'AC-02'].map(acceptanceId => ({ acceptanceId, path: recipe.target, testName: acceptanceId,
  ...(acceptanceId === 'AC-02' ? { entrypoint: property().integration!.entrypoint } : {}) })) }, recipe, normalized(), dsl())
let root: string
const signal = () => new AbortController().signal
beforeAll(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-assurance-')) })
afterAll(async () => { if (root && path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('eva-assurance-')) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })

describe('requirement and verification invariants', () => {
  it('permits only fresh answer scopes, preserves unrelated rules and catches AC/policy drift', () => {
    const prior = normalized(), next = normalized(), answer = { id: randomUUID(), questionId: 'Q-01', text: '取消规则更严格', candidate: { id: randomUUID(), sha256: 'a'.repeat(64) }, scope: { ruleIds: ['BR-01'], acceptanceIds: ['AC-02'] } }
    next.rules[0].text = '取消后任何事件都不派发'
    expect(requirementChanges(prior, next, [answer]).map(item => item.key)).toEqual(['rule:BR-01'])
    next.rules[1].text = '无需管理员'
    expect(() => requirementChanges(prior, next, [answer])).toThrow('超出本轮')
    next.rules[1] = prior.rules[1]; next.acceptance[0].expected = '不检查'
    expect(() => requirementChanges(prior, next, [answer])).toThrow('acceptance:AC-01')
    next.acceptance[0] = prior.acceptance[0]
    next.verificationPolicy![0].formal = 'optional'
    expect(() => requirementChanges(prior, next, [answer])).toThrow('policy:AC-01')
    next.verificationPolicy![0] = prior.verificationPolicy![0]
    expect(() => requirementChanges(prior, next, [answer], [answer.id])).toThrow('超出本轮')
  })
  it('does not let the DSL downgrade a required property or omit it with a reason', () => {
    const requirement = normalized(), spec = validateSpecification({ overview: '状态机', items: [{ id: 'SPEC-01', ruleIds: ['BR-01', 'BR-02'], acceptanceIds: ['AC-01', 'AC-02'], requirement: '符合要求', implementation: '入口与状态函数', verification: '独立测试与证明' }] }, requirement)
    expect(validateBusinessDsl(dsl(), spec, requirement).formalProperties[0].required).toBe(true)
    const lowered = dsl(); lowered.formalProperties[0].required = false
    expect(() => validateBusinessDsl(lowered, spec, requirement)).toThrow('不得降低')
    expect(() => validateBusinessDsl({ ...dsl(), formalProperties: [], noFormalPropertiesReason: '随便跳过' }, spec, requirement)).toThrow('不能以不适用')
  })
  it('reports optional unproved properties as partial, and refutations as blocked', () => {
    const run = { contract: { requirement: { data: normalized() } } } as never
    expect(formalOutcome(run, dsl(), []).status).toBe('blocked')
    const data = normalized(); data.verificationPolicy![1].formal = 'optional'
    const optional = { contract: { requirement: { data } } } as never
    expect(formalOutcome(optional, { ...dsl(), formalProperties: [] }, []).status).toBe('partial')
    expect(formalOutcome(optional, dsl(), [{ id: 'P-01', status: 'refuted', detail: '反例' }]).status).toBe('blocked')
    expect(formalOutcome(run, dsl(), [{ id: 'P-01', status: 'proved', detail: '证明和接入已核对' }]).status).toBe('satisfied')
  })
  it('requires unique actual cases and distinguishes skip/missing/failed results', async () => {
    const data = suite(), ref = { id: randomUUID(), sha256: 'a'.repeat(64), basisSha256: 'b'.repeat(64), data, review: { verdict: 'pass' as const, summary: '受控夹具' } }
    expect(bindAcceptanceResults(ref, 'snapshot', 'ok 1 - AC-01\nok 2 - AC-02 # SKIP\n').cases.map(item => item.status)).toEqual(['passed', 'skipped'])
    expect(bindAcceptanceResults(ref, 'snapshot', 'ok 1 - AC-01\n').cases[1].status).toBe('missing')
    expect(bindAcceptanceResults(ref, 'snapshot', 'ok 1 - AC-01\nnot ok 2 - AC-02\n').cases[1].status).toBe('failed')
    expect(junitCases('<testsuite><testcase classname="a.Test" name="normal"/><testcase classname="a.Test" name="reject"><failure/></testcase></testsuite>')).toEqual([{ name: 'a.Test#normal', status: 'passed' }, { name: 'a.Test#reject', status: 'failed' }])
    expect(() => junitCases('<!DOCTYPE x [<!ENTITY y SYSTEM "file:///secret">]><testsuite/>')).toThrow('external')
  })
  it('rejects a disconnected or shadowed business entry', () => {
    expect(() => assertBusinessCall(entry, property())).not.toThrow()
    expect(() => assertBusinessCall('export function handleTask(state,event) {return {state,actions:[]}}', property())).toThrow('直接导入')
    expect(() => assertBusinessCall('import {transition} from "./transition.mjs"; export function handleTask(transition,event) { return transition(event,event); }', property())).toThrow('遮蔽')
  })
})

it.skipIf(!existsSync('build/formal-toolchain/manifest.json'))('freezes the oracle, binds real Node cases and proves business integration with a real mutation/final tree', async () => {
  const repo = path.join(root, 'repo'); await fs.mkdir(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true }).trim()
  git('init', '-q'); git('config', 'user.name', 'Assurance Test'); git('config', 'user.email', 'test@example.invalid')
  await fs.writeFile(path.join(repo, 'transition.mjs'), reducer); await fs.writeFile(path.join(repo, 'entry.mjs'), entry)
  const weak = "import {test} from 'node:test'; test('weak project test',()=>{});\n"
  await fs.writeFile(path.join(repo, recipe.target), weak)
  git('add', '.'); git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline')
  const store = new ComplexDeliveryStore(path.join(root, 'data')), run = await store.create({ workspaceId: randomUUID(), sourceConversationId: randomUUID(), projectPath: repo, workingPath: repo }, { requestId: randomUUID(), title: '真实接入', requirement: '取消后不派发' })
  const id = randomUUID(), patchSha256 = await store.writeExecutionPatch(run, id, Buffer.alloc(0))
  run.contract!.requirement = await writeContractPublication(store, run, contractBasis(run, 'normalization'), normalized(), { verdict: 'pass', summary: '受控策略夹具' })
  run.contract!.dsl = await writeContractPublication(store, run, contractBasis(run, 'dsl'), dsl(), { verdict: 'pass', summary: '受控 DSL' })
  run.contract!.acceptanceSuite = await writeContractPublication(store, run, contractBasis(run, 'acceptance-tests', recipe), suite(), { verdict: 'pass', summary: '独立预期' })
  const treeRoot = path.join(root, 'tree'); await fs.mkdir(treeRoot)
  const tree = new DeliveryExecutionWorktree(treeRoot, run.source, signal(), 'verification-tree'); await tree.prepare()
  const before = (await tree.snapshot()).tree
  const verification = await verifyDeliverySnapshot(tree, recipe, patchSha256, signal(), run.contract!.acceptanceSuite)
  expect(verification.status, verification.output).toBe('passed')
  expect(verification.acceptance!.cases.map(item => item.acceptanceId)).toEqual(['AC-01', 'AC-02'])
  expect(await fs.readFile(await tree.filePath(recipe.target), 'utf8')).toBe(weak)
  await assertAcceptanceEvidence(store, run, verification, recipe, patchSha256)
  run.execution = { authorSessionId: randomUUID(), checkerSessionId: randomUUID(), decisions: [], candidates: [{ id, sha256: 'c'.repeat(64), evidence: [], openQuestions: [], executionResult: { baselineCommit: run.source.commit, patchSha256, files: [], tasks: [], recipe, verification } }] }
  run.contract!.formal = await runDeliveryFormal(store, run, dsl(), signal(), { tree, treeHash: before, targetCommit: run.source.commit })
  expect(run.contract!.formal.status, JSON.stringify(run.contract!.formal)).toBe('satisfied')
  expect(run.contract!.formal.integration?.[0].tests).toMatchObject([{ acceptanceId: 'AC-02', status: 'mutation-detected' }])
  expect(await assertFormalEvidence(store, run, run.contract!.formal, { tree: before, targetCommit: run.source.commit })).toBe(run.contract!.formal.sha256)
  expect(await fs.readFile(await tree.filePath('transition.mjs'), 'utf8')).toBe(reducer)
  // A tautological test cannot establish business integration even if it imports/calls the entry.
  const bad = suite(); bad.files[0].source = tests.replace("assert.deepEqual(handleTask('cancelled','tick'),{state:'cancelled',actions:[]})", "(handleTask('cancelled','tick'), assert.ok(true))")
  run.contract!.acceptanceSuite = await writeContractPublication(store, run, contractBasis(run, 'acceptance-tests', recipe), bad, { verdict: 'pass', summary: '故意放入错误用例检验宿主门禁' })
  await expect(verifyFormalIntegration(store, run, tree, property(), signal())).rejects.toThrow('错误实现没有')
  const forged = structuredClone(verification); forged.acceptance!.cases[0].testName = 'fake'
  const { sha256: _digest, ...payload } = forged.acceptance!; forged.acceptance!.sha256 = contractHash({ ...payload, snapshot: patchSha256 })
  await expect(assertAcceptanceEvidence(store, run, forged, recipe, patchSha256)).rejects.toThrow('当前验收契约')
}, 120000)
