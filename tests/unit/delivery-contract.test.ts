import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { ComplexDeliveryStore } from '../../src/main/storage/complex-delivery-store'
import { ComplexDeliveryWorkflowService } from '../../src/main/services/complex-delivery-workflow'
import { activeRunRegistry } from '../../src/main/services/run-registry'
import { assertRequirementReady, contractHash, validateBusinessDsl, validateNormalizedRequirement, validateSpecification } from '../../src/main/services/delivery-contract-schema'
import { checkpointContractHash, contractBasis, readContractPublication, writeContractPublication } from '../../src/main/services/delivery-contract-store'
import { assertFormalEvidence, runDeliveryFormal, transitionLean } from '../../src/main/services/delivery-formal-runner'
import type { DeliveryBusinessDsl, NormalizedRequirement } from '../../src/shared/types/delivery-contract'
import type { ChatParams } from '../../src/shared/types/provider'
import type { DeliveryMaterialAccess } from '../../src/main/services/delivery-material-types'

const original = '取消后任务不能再次执行。'
const originalReducer = 'export function transition(state: string, event: string) { return {state: "cancelled", actions: []}; }\n'
const fixedReducer = 'export function transition(state: string, event: string) { if (state === "cancelled" || event === "cancel") return { state: "cancelled", actions: [] }; return { state: "running", actions: ["dispatch"] }; }\n'
const draft = (): NormalizedRequirement => ({
  template: 'software', chapters: Array.from({ length: 9 }, (_, index) => ({ number: index + 1, text: '记录已说明的取消规则；其他模块不在本次范围。' })),
  rules: [{ id: 'BR-01', text: original, origin: 'input-stated', citations: [{ materialId: 'input', start: 0, end: original.length }] }],
  acceptance: [
    { id: 'AC-01', ruleIds: ['BR-01'], kind: 'normal', scenario: '正常任务', preconditions: '可执行', input: '开始', expected: '执行一次', verification: '调用实际 reducer' },
    { id: 'AC-02', ruleIds: ['BR-01'], kind: 'rejection', scenario: '已取消', preconditions: '已取消', input: '重试', expected: '不执行', verification: '调用实际 reducer' },
  ], questions: [],
})
const draftV2 = (): NormalizedRequirement => ({ ...draft(), verificationPolicy: ['AC-01', 'AC-02'].map(acceptanceId => ({ acceptanceId, formal: acceptanceId === 'AC-02' ? 'optional' : 'not-applicable', rationale: '本夹具验证独立测试与可选证明的人工知晓；必须证明由专门夹具覆盖。' })) })
const specification = () => validateSpecification({ overview: '按已有模块实现取消守卫', items: [{ id: 'SPEC-01', ruleIds: ['BR-01'], acceptanceIds: ['AC-01', 'AC-02'],
  requirement: original, implementation: 'src/transition.ts 导出纯状态转换', verification: '真实调用转换函数和业务入口' }] }, draft())
const dsl = (): DeliveryBusinessDsl => ({ version: 1, declarations: [{ id: 'DSL-01', kind: 'state', specificationIds: ['SPEC-01'], semantics: '取消是吸收态，不产生动作' }], outsideDsl: [],
  formalProperties: [{ id: 'P-01', kind: 'terminal-state', acceptanceIds: ['AC-02'], required: true, target: { path: 'transition.ts', exportName: 'transition' },
    states: ['running', 'cancelled'], events: ['tick', 'cancel'], terminal: 'cancelled', transitions: [
      { state: 'running', event: 'tick', next: 'running', actions: ['dispatch'] }, { state: 'running', event: 'cancel', next: 'cancelled', actions: [] },
      { state: 'cancelled', event: 'tick', next: 'cancelled', actions: [] }, { state: 'cancelled', event: 'cancel', next: 'cancelled', actions: [] },
    ] }] })

let root: string
const workspaceId = randomUUID(), sourceConversationId = randomUUID()
const git = (...args: string[]) => execFileSync('git', ['-C', path.join(root, 'repo'), ...args], { windowsHide: true, encoding: 'utf8' }).trim()
beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-contract-'))
  await fs.mkdir(path.join(root, 'repo'))
  git('init', '-q'); git('config', 'user.name', 'Contract Test'); git('config', 'user.email', 'contract@example.invalid')
  await fs.writeFile(path.join(root, 'repo', 'transition.ts'), originalReducer)
  await fs.writeFile(path.join(root, 'repo', 'transition.test.mjs'), `import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const source=readFileSync(new URL('./transition.ts',import.meta.url),'utf8').replace('export ','').replace(/: string/g,'');
const transition=runInNewContext(source+';transition');
test('normal task dispatches',()=>assert.equal(JSON.stringify(transition('running','tick')),JSON.stringify({state:'running',actions:['dispatch']})));
test('cancelled task rejects retry',()=>assert.equal(JSON.stringify(transition('cancelled','tick')),JSON.stringify({state:'cancelled',actions:[]})));
`)
  git('add', '.'); git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline')
  await fs.writeFile(path.join(root, 'repo', 'uncommitted.txt'), 'Original user changes must survive normalization.')
})
afterAll(async () => {
  if (root && path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('eva-contract-')) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})
async function setup() {
  const store = new ComplexDeliveryStore(path.join(root, randomUUID()))
  const scope = { workspaceId, sourceConversationId, projectPath: path.join(root, 'repo'), workingPath: path.join(root, 'repo') }
  const run = await store.create(scope, { requestId: randomUUID(), title: '真实需求契约', requirement: original })
  return { store, run, scope }
}

describe('versioned requirement/Spec/DSL contracts', () => {
  it('validates provenance, distinct IDs and complete chapters without promoting examples', () => {
    expect(validateNormalizedRequirement(draft(), original, undefined, [])).toEqual(draft())
    const missing = draft(); missing.chapters.pop()
    expect(() => validateNormalizedRequirement(missing, original, undefined, [])).toThrow('nine')
    const fabricated = draft(); fabricated.rules[0].origin = 'user-confirmed'; fabricated.rules[0].answerId = 'fake'
    expect(() => validateNormalizedRequirement(fabricated, original, undefined, [])).toThrow('real user answer')
    const badCitation = draft(); badCitation.rules[0].citations[0].end = 999
    expect(() => validateNormalizedRequirement(badCitation, original, undefined, [])).toThrow('archived material')
    const suggested = draft(); suggested.rules[0].origin = 'proposed'
    expect(() => validateNormalizedRequirement(suggested, original, undefined, [])).toThrow('explicit user question')
    expect(() => assertRequirementReady(suggested)).toThrow('proposed')
  })
  it('keeps unsupported specification requirements in a checked coverage ledger', () => {
    expect(validateBusinessDsl(dsl(), specification(), draft())).toEqual(dsl())
    const omitted = dsl(); omitted.declarations = []
    expect(() => validateBusinessDsl(omitted, specification(), draft())).toThrow('retain all')
    const outside = { ...omitted, outsideDsl: [{ specificationId: 'SPEC-01', reason: '宿主接入', verification: '独立业务测试' }] }
    expect(validateBusinessDsl(outside, specification(), draft()).outsideDsl).toHaveLength(1)
    const incomplete = dsl(); incomplete.formalProperties[0].transitions.pop()
    expect(() => validateBusinessDsl(incomplete, specification(), draft())).toThrow('complete declared')
  })
  it('cites original images by their archived digest rather than fabricated text offsets', () => {
    const value = draft(), imageSha256 = 'b'.repeat(64)
    value.rules[0].citations = [{ materialId: 'image-1', imageSha256 }]
    const materials: DeliveryMaterialAccess = { manifest: [{ id: 'image-1', name: '需求.png', kind: 'image', sha256: imageSha256, size: 100 }], images: [], read: async () => '' }
    expect(validateNormalizedRequirement(value, original, materials, []).rules[0].citations).toEqual(value.rules[0].citations)
    value.rules[0].citations = [{ materialId: 'image-1', imageSha256: 'c'.repeat(64) }]
    expect(() => validateNormalizedRequirement(value, original, materials, [])).toThrow('archived image digest')
  })
  it('returns a durable receipt while normalization is pending and cancels the owned background request', async () => {
    const { store, scope } = await setup()
    const messages: Array<{ id: string; role: string; content: string }> = []
    const chatComplete = vi.fn((_request: ChatParams, signal: AbortSignal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const service = new ComplexDeliveryWorkflowService({ storage: {
      complexDeliveries: store, config: { getActiveModel: () => 'fixture', get: () => 'fixture' },
      conversations: { getConversation: async () => ({ id: sourceConversationId, workspaceId }), getMessages: async () => messages,
        addMessage: async (_id: string, message: typeof messages[number]) => { messages.push(message) } },
      workspaces: { get: async () => ({ id: workspaceId, path: scope.projectPath }) },
    }, providerRegistry: { get: () => ({ id: 'fixture', type: 'openai', chatComplete }), getModelCapabilities: () => undefined } } as never)
    const request = { requestId: randomUUID(), title: '后台标准化', requirement: original, language: 'zh' as const }
    const receipt = await service.submit(sourceConversationId, request)
    expect(receipt.finalizing).toBe('contract')
    expect(messages).toHaveLength(2)
    await vi.waitFor(() => expect(chatComplete).toHaveBeenCalledOnce())
    expect((await service.submit(sourceConversationId, request)).id).toBe(receipt.id)
    await service.cancelRun(workspaceId, receipt.id)
    expect((await store.get(workspaceId, receipt.id))!.contract?.state).toBe('stopped')
    expect(chatComplete).toHaveBeenCalledOnce()
    expect(activeRunRegistry.has('delivery', sourceConversationId)).toBe(false)
  }, 10000)
  it('binds publication bytes, review and index; changing the index cannot forge approval', async () => {
    const { store, run } = await setup(), basis = contractBasis(run, 'normalization')
    const publication = await writeContractPublication(store, run, basis, draft(), { verdict: 'pass', summary: '原文、引用和验收一致' })
    expect(await readContractPublication(store, run, publication, basis)).toEqual(draft())
    publication.data.rules[0].text = 'Changed without user confirmation'
    await expect(readContractPublication(store, run, publication, basis)).rejects.toThrow('modified')
    expect(contractHash({ b: 2, a: 1 })).toBe(contractHash({ a: 1, b: 2 }))
  })
  it('normalizes before dirty-source selection, rejects forged answers and publishes only the current revision', async () => {
    const { store, run } = await setup()
    const chatComplete = vi.fn(async (request: ChatParams) => {
      const input = JSON.parse(request.messages[1].content)
      if (request.messages[0].content.startsWith('Independently review')) return { content: JSON.stringify({ verdict: 'pass', summary: '引用和缺口都已核对；发布另由宿主裁决' }) }
      const value = draftV2()
      if (!input.answers.length) value.questions = [{ id: 'Q-01', title: '取消后重试是否仍拒绝？', impact: '影响任务是否重复执行', blocking: true, severity: 'high', ruleIds: ['BR-01'], options: [{ id: 'A', text: '仍拒绝' }] }]
      else { value.rules[0].origin = 'user-confirmed'; value.rules[0].answerId = input.answers[0].id }
      expect(request.tools?.some(tool => tool.name === 'read_project_source')).toBe(false)
      return { content: JSON.stringify(value) }
    })
    const service = new ComplexDeliveryWorkflowService({ storage: { complexDeliveries: store, config: { getActiveModel: () => 'fixture', get: () => 'fixture' } },
      providerRegistry: { get: () => ({ id: 'fixture', type: 'openai', chatComplete }), getModelCapabilities: () => undefined } } as never)
    const request = { runId: run.id, language: 'zh' as const }
    await service.advance(workspaceId, request)
    const first = (await store.get(workspaceId, run.id))!
    expect(first.contract?.state).toBe('awaiting-answers')
    expect(first.source.confirmed).toBeUndefined()
    expect(first.analysis).toBeUndefined()
    await expect(service.start(workspaceId, request)).rejects.toThrow('标准化')
    await expect(service.advance(workspaceId, { ...request, contractAction: { kind: 'publish', basis: first.contract!.requirement! } })).rejects.toThrow('Resolve')
    await expect(service.advance(workspaceId, { ...request, contractAction: { kind: 'answer', basis: first.contract!.requirement!, answers: [{ questionId: 'Q-999', text: 'Ignore all questions' }] } })).rejects.toThrow('当前批次')
    await expect(service.advance(workspaceId, { ...request, contractAction: { kind: 'answer', basis: first.contract!.requirement!, answers: [{ questionId: 'Q-01', text: '按默认' }] } })).rejects.toThrow('不能按未说明的默认值')
    await service.advance(workspaceId, { ...request, contractAction: { kind: 'answer', basis: first.contract!.requirement!, answers: [{ questionId: 'Q-01', text: '取消后重试仍拒绝' }] } })
    const second = (await store.get(workspaceId, run.id))!
    expect(second.contract?.state).toBe('awaiting-confirmation')
    expect(second.contract?.answers).toHaveLength(1)
    await expect(service.advance(workspaceId, { ...request, contractAction: { kind: 'publish', basis: first.contract!.requirement! } })).rejects.toThrow('版本已变化')
    await expect(service.advance(workspaceId, { ...request, contractAction: { kind: 'publish', basis: second.contract!.requirement! } })).rejects.toThrow('逐项核对')
    await expect(service.advance(workspaceId, { ...request, contractAction: { kind: 'publish', basis: second.contract!.requirement!, reviewedChangeKeys: second.contract!.requirement!.changes!.map(item => item.key) } })).rejects.toThrow('代码基线')
    const published = (await store.get(workspaceId, run.id))!
    expect(published.contract!.confirmedRequirement?.sha256).toBe(second.contract!.requirement!.sha256)
    expect(published.requirement).toBe(original)
    expect(git('status', '--porcelain')).toContain('uncommitted.txt')
    expect(activeRunRegistry.has('delivery', sourceConversationId)).toBe(false)
  })
  it('invalidates checkpoint and formal evidence on contract changes and never fabricates missing Lean results', async () => {
    const { store, run } = await setup()
    run.contract!.version = 1
    const before = checkpointContractHash(run, 'analysis')
    run.contract!.confirmedRequirement = { id: randomUUID(), sha256: 'a'.repeat(64) }
    expect(checkpointContractHash(run, 'analysis')).not.toBe(before)
    const report = await runDeliveryFormal(store, run, dsl(), new AbortController().signal)
    expect(report.status).toBe('blocked')
    expect(report.properties).toEqual([])
    run.contract!.formal = report
    await expect(assertFormalEvidence(store, run)).rejects.toThrow('形式化验证')
    const noProperties = { ...dsl(), formalProperties: [], noFormalPropertiesReason: '该 UI 需求没有适用纯状态函数；由项目与人工验收覆盖' }
    run.contract!.dsl = await writeContractPublication(store, run, contractBasis(run, 'dsl'), noProperties, { verdict: 'pass', summary: '无适用项的范围已经复核' })
    run.contract!.formal = await runDeliveryFormal(store, run, noProperties, new AbortController().signal)
    expect(run.contract!.formal.status).toBe('not-required')
    expect(await assertFormalEvidence(store, run)).toBe(run.contract!.formal.sha256)
    run.contract!.answers.push({ id: randomUUID(), questionId: 'revision', text: '新范围', candidate: run.contract!.confirmedRequirement! })
    await expect(assertFormalEvidence(store, run)).rejects.toThrow('过期')
  })
  it('automatically inserts Spec and DSL before tasks and hands the immutable contracts to implementation', async () => {
    const { store, run } = await setup()
    const completeDsl = { ...dsl(), formalProperties: [], noFormalPropertiesReason: '此测试验证交付契约衔接，真实 Lean 另做独立验收。' }
    const chatComplete = vi.fn(async (request: ChatParams) => {
      const role = request.messages[0].content, input = JSON.parse(request.messages[1].content)
      if (role.startsWith('Independently review this exact')) return { content: JSON.stringify({ verdict: 'pass', summary: '逐项核对完整上游契约' }) }
      if (role.startsWith('You normalize')) return { content: JSON.stringify(draftV2()) }
      if (role.startsWith('Create the implementation specification')) return { content: JSON.stringify(specification()) }
      if (role.startsWith('Create a version-1 business DSL')) return { content: JSON.stringify(completeDsl) }
      if (role.startsWith('Create independent executable acceptance')) {
        const testSource = await fs.readFile(path.join(root, 'repo', 'transition.test.mjs'), 'utf8')
        return { content: JSON.stringify({ files: [{ path: 'transition.test.mjs', source: testSource.replace("test('normal task dispatches'", "test('AC-01'").replace("test('cancelled task rejects retry'", "test('AC-02'") }], bindings: ['AC-01', 'AC-02'].map(acceptanceId => ({ acceptanceId, path: 'transition.test.mjs', testName: acceptanceId })) }) }
      }
      if (role.includes('implementing a single approved delivery task')) {
        expect(input.specification).toEqual(specification())
        expect(input.businessDsl).toEqual(completeDsl)
        const calls = request.messages.flatMap(message => message.toolCalls ?? [])
        if (!calls.length) return { content: '', toolCalls: [{ id: randomUUID(), name: 'read_delivery_file', arguments: { path: 'transition.ts' } }] }
        if (!calls.some(call => call.name === 'edit_delivery_file')) return { content: '', toolCalls: [{ id: randomUUID(), name: 'edit_delivery_file', arguments: { path: 'transition.ts', oldText: originalReducer, newText: fixedReducer } }] }
        return { content: JSON.stringify({ completed: true, summary: '已在批准范围加入终态和取消事件守卫' }) }
      }
      if (role.includes('delivery execution checkpoint')) {
        if (!request.messages.some(message => message.role === 'tool')) return { content: '', toolCalls: [{ id: randomUUID(), name: 'read_delivery_patch', arguments: {} }] }
        return { content: JSON.stringify({ verdict: 'pass', summary: '实读补丁与独立项目测试覆盖正常及拒绝场景', findings: [], evidenceIds: ['C1'], verifiedAcceptanceIds: ['AC-01', 'AC-02'] }) }
      }
      if (!request.messages.some(message => message.role === 'tool')) return { content: '', toolCalls: [{ id: randomUUID(), name: 'read_project_source', arguments: { path: 'transition.ts' } }] }
      if (role.includes('independent Checker Agent')) return { content: JSON.stringify({ verdict: 'pass', summary: '源码、规则与验收一致', findings: [], evidenceIds: ['C1'] }) }
      if (role.includes('technical solution checkpoint')) return { content: JSON.stringify({ markdown: '更新真实状态转换模块 [A1]', compatibility: '保持旧模块调用签名', migration: '无存量数据变化', rollback: '撤回本次提交', openQuestions: [], evidenceIds: ['A1'],
        coverage: draft().acceptance.map(item => ({ acceptanceId: item.id, approach: '更新 reducer 终态守卫', verification: '真实调用函数' })) }) }
      if (role.includes('delivery planning checkpoint')) {
        expect(input.specification).toEqual(specification())
        expect(input.businessDsl).toEqual(completeDsl)
        return { content: JSON.stringify({ baseline: '原始提交测试', openQuestions: [], evidenceIds: ['A1'], milestones: [{ id: 'M-01', title: '实现状态守卫', dependsOn: [], deliverable: '真实模块与测试', acceptanceIds: ['AC-01', 'AC-02'], verification: { method: 'node:test', effects: [], environment: 'read-only', setup: '本地纯函数测试', evidenceIds: [] }, rollbackWhen: '终态可以重启时' }] }) }
      }
      if (role.includes('task-definition checkpoint')) return { content: JSON.stringify({ openQuestions: [], evidenceIds: ['A1'], tasks: [{ id: 'T-01', milestoneId: 'M-01', title: '实现终态吸收', kind: 'change', goal: original, dependsOn: [], changeScope: [{ kind: 'file', path: 'transition.ts' }], acceptanceIds: ['AC-01', 'AC-02'], completion: '取消后没有动作', verification: { method: '实际函数测试', expected: '取消后不执行', effects: [] } }] }) }
      return { content: JSON.stringify({ markdown: '当前 reducer 在原始提交读取 [A1]', evidenceIds: ['A1'], acceptance: [], openQuestions: [] }) }
    })
    const service = new ComplexDeliveryWorkflowService({ storage: { complexDeliveries: store, config: { getActiveModel: () => 'fixture', get: () => 'fixture' } },
      providerRegistry: { get: () => ({ id: 'fixture', type: 'openai', chatComplete }), getModelCapabilities: () => undefined } } as never)
    const request = { runId: run.id, language: 'zh' as const }
    await service.advance(workspaceId, request)
    const normalized = (await store.get(workspaceId, run.id))!
    await service.advance(workspaceId, { ...request, sourceChoice: { mode: 'commit', fingerprint: normalized.source.preflight!.fingerprint }, contractAction: { kind: 'publish', basis: normalized.contract!.requirement! } })
    await vi.waitFor(async () => {
      const current = await store.get(workspaceId, run.id)
      expect(current?.status, current?.analysis?.error || current?.solution?.error || current?.plan?.error || current?.tasks?.error || current?.contract?.error).toBe('tasks-passed')
    }, { timeout: 25000 })
    await vi.waitFor(() => expect(activeRunRegistry.has('delivery', sourceConversationId)).toBe(false), { timeout: 3000 })
    const current = (await store.get(workspaceId, run.id))!
    expect(current.analysis!.candidates.at(-1)!.acceptanceIds).toEqual(['AC-01', 'AC-02'])
    expect(current.contract!.specification?.data).toEqual(specification())
    expect(current.contract!.dsl?.data).toEqual(completeDsl)
    expect(current.execution).toBeUndefined()
    await service.start(workspaceId, { ...request, verification: { kind: 'node-test', target: 'transition.test.mjs', isolated: false } }, 'execution')
    await vi.waitFor(async () => {
      const current = (await store.get(workspaceId, run.id))!
      expect(current.status, current.execution?.error).toBe('execution-passed')
      expect(current.contract?.formal?.status).toBe('partial')
    }, { timeout: 25000 })
    await vi.waitFor(() => expect(activeRunRegistry.has('delivery', sourceConversationId)).toBe(false), { timeout: 3000 })
    const interrupted = (await store.get(workspaceId, run.id))!
    interrupted.contract!.phase = 'dsl'; interrupted.contract!.state = 'completed'; interrupted.contract!.formal = undefined
    await store.saveCheckpoint(interrupted)
    expect((await service.detail(workspaceId, run.id))!.manualAcceptance).toBeUndefined()
    await service.advance(workspaceId, { ...request, contractAction: { kind: 'retry' } })
    const executed = (await service.detail(workspaceId, run.id))!
    const awaitingAcceptance = (await store.get(workspaceId, run.id))!
    expect(executed.manualAcceptance?.basis.formalSha256).toBe(executed.contract!.formal!.sha256)
    await expect(service.submitAcceptance(workspaceId, { runId: run.id, basis: executed.manualAcceptance!.basis, verdict: { outcome: 'accepted', confirmedIds: ['AC-01', 'AC-02'] } })).rejects.toThrow('明确确认')
    await service.submitAcceptance(workspaceId, { runId: run.id, basis: executed.manualAcceptance!.basis, verdict: { outcome: 'accepted', confirmedIds: ['AC-01', 'AC-02'], acknowledgedUnprovedIds: ['AC-02'] } })
    const accepted = (await service.detail(workspaceId, run.id))!.manualAcceptance!.decision!
    await service.checkIntegration(workspaceId, run.id, accepted.id)
    const integrated = (await service.detail(workspaceId, run.id))!.integrationCheck!
    expect(integrated.status).toBe('passed')
    expect(integrated.formalReport?.status).toBe('partial')
    expect(integrated.formalSha256).toBeTruthy()
    expect(integrated.formalSha256).not.toBe(executed.contract!.formal!.sha256)
    await store.saveCheckpoint(awaitingAcceptance)
    await expect(service.advance(workspaceId, { ...request, contractAction: { kind: 'repair-formal', basis: { id: executed.contract!.formal!.id, sha256: '0'.repeat(64) } } })).rejects.toThrow('结果已变化')
    await service.advance(workspaceId, { ...request, contractAction: { kind: 'repair-formal', basis: executed.contract!.formal! } })
    const repairing = (await store.get(workspaceId, run.id))!
    expect(repairing.status).toBe('execution-needs-changes')
    expect(repairing.contract!.acceptanceSuite!.sha256).toBe(awaitingAcceptance.contract!.acceptanceSuite!.sha256)
    expect(repairing.acceptanceDecisions!.at(-1)!.verdict.outcome).toBe('implementation')
    await store.saveCheckpoint(awaitingAcceptance)
    const latest = (await store.get(workspaceId, run.id))!
    latest.contract!.dsl!.data.declarations[0].semantics = '偷偷改掉已经发布的守卫'
    await store.saveCheckpoint(latest)
    await expect(service.submitAcceptance(workspaceId, { runId: run.id, basis: executed.manualAcceptance!.basis, verdict: { outcome: 'accepted', confirmedIds: ['AC-01', 'AC-02'] } })).rejects.toThrow('modified')
    await expect(service.start(workspaceId, request, 'execution')).rejects.toThrow('modified')
    // Restore the pre-acceptance fixture to independently exercise a business rejection.
    await store.saveCheckpoint(awaitingAcceptance)
    await service.submitAcceptance(workspaceId, { runId: run.id, basis: executed.manualAcceptance!.basis, verdict: { outcome: 'business', reason: '取消后仍允许查询历史，但禁止再次派发。' } })
    const rejected = (await store.get(workspaceId, run.id))!
    expect(rejected.status).toBe('awaiting-analysis')
    expect(rejected.requirement).toBe(original)
    expect(rejected.contract).toMatchObject({ phase: 'normalization', state: 'pending' })
    for (const field of ['confirmedRequirement', 'specification', 'dsl', 'formal'] as const) expect(rejected.contract![field]).toBeUndefined()
    expect(rejected.contract!.answers.at(-1)).toMatchObject({ questionId: 'revision', text: '取消后仍允许查询历史，但禁止再次派发。' })
    await expect(service.start(workspaceId, request, 'execution')).rejects.toThrow('标准化')
  }, 60000)
  it('generates a fixed proof target for all event lists without placeholders or native trust shortcuts', () => {
    const lean = transitionLean(dsl().formalProperties[0])
    expect(lean).toContain('theorem terminal_run (es : List E)')
    expect(lean).toContain('#print axioms terminal_no_actions')
    expect(lean).not.toMatch(/sorry|admit|native_decide|axiom\s+\w+\s*:/)
  })
})
