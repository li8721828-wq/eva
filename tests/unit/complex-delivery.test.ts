import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import { v5 as uuidV5 } from 'uuid'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { activeRunRegistry } from '../../src/main/services/run-registry'
import { AgentOsScheduler } from '../../src/main/services/agent-os-scheduler'
import { RuntimeKernelStore } from '../../src/main/storage/runtime-kernel-store'
import { IPC } from '../../src/shared/ipc-channels'
import type { Conversation } from '../../src/shared/types/conversation'
import type { DeliveryAcceptanceInput } from '../../src/shared/types/complex-delivery'
import { registerComplexDeliveryHandlers } from '../../src/main/ipc/complex-delivery'
import { registerTrustedRenderer } from '../../src/main/ipc/trusted-ipc'
import { ComplexDeliveryStore } from '../../src/main/storage/complex-delivery-store'
import { ComplexDeliveryWorkflowService } from '../../src/main/services/complex-delivery-workflow'
import { DeliveryCheckpointAgents } from '../../src/main/services/delivery-checkpoint-agents'
import { DeliverySource } from '../../src/main/services/delivery-source'
import { DeliverySections } from '../../src/main/services/delivery-sections'
import { DeliveryExecutionWorktree } from '../../src/main/services/delivery-execution-worktree'
import { deliveryRepairTasks, implementDelivery } from '../../src/main/services/delivery-execution'
import type { LLMProvider } from '../../src/main/providers/base-provider'
import { publishDeliveryMerge } from '../../src/main/services/delivery-merge'
import { createComplexDeliveryTool } from '../../src/main/tools/complex-delivery-tools'
import type { ChatParams } from '../../src/shared/types/provider'

const fixture = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  getStorage: vi.fn(),
}))
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: never) => fixture.handlers.set(channel, handler) } }))
vi.mock('../../src/main/storage', () => ({ getStorage: fixture.getStorage }))

let root: string
let repo: string
let projectPath: string
let store: ComplexDeliveryStore
const workspaceId = randomUUID()
const sourceConversationId = randomUUID()
const git = (directory: string, ...args: string[]) => execFileSync('git', ['-C', directory, ...args], { windowsHide: true, encoding: 'utf8' }).trim()
const input = (title = '退款幂等交付') => ({ requestId: randomUUID(), title, requirement: '同一退款回调只能记账一次。' })
const scope = () => ({ workspaceId, sourceConversationId, projectPath, workingPath: projectPath })
afterEach(async () => {
  await vi.waitFor(() => expect(activeRunRegistry.has('delivery', sourceConversationId)).toBe(false), { timeout: 7000 })
}, 10000)

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-complex-delivery-'))
  repo = path.join(root, 'repo')
  projectPath = path.join(repo, 'src')
  await fs.mkdir(projectPath, { recursive: true })
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.name', 'Eva Test')
  git(repo, 'config', 'user.email', 'eva@example.invalid')
  await fs.writeFile(path.join(projectPath, 'Refund.java'), 'class Refund {\n  int savedCount = 1;\n}\n')
  await fs.writeFile(path.join(projectPath, 'RefundFixture.java'), 'class RefundFixture {\n  String database = "jdbc:h2:mem:refund";\n}\n')
  await fs.writeFile(path.join(projectPath, 'refund.test.mjs'), [
    "import { readFileSync } from 'node:fs'", "import assert from 'node:assert/strict'", "import { test } from 'node:test'",
    "test('refund counter starts at zero', () => { assert.match(readFileSync(new URL('./Refund.java', import.meta.url), 'utf8'), /savedCount = 0;/) })",
  ].join('\n'))
  git(repo, 'add', 'src/Refund.java', 'src/RefundFixture.java', 'src/refund.test.mjs')
  git(repo, '-c', 'user.name=Eva Test', '-c', 'user.email=eva@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial')
  store = new ComplexDeliveryStore(path.join(root, 'data'), { legacyFixtures: true })
}, 15000)

afterAll(async () => {
  if (!root) return
  expect(path.dirname(root)).toBe(path.resolve(os.tmpdir()))
  expect(path.basename(root)).toMatch(/^eva-complex-delivery-/)
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
})

describe('complex delivery intake', () => {
  it('reopens the original requirement for a nested project without changing its source tree', async () => {
    const draft = { ...input(), requirement: '  同一退款回调只能记账一次。\n' }
    const before = git(repo, 'status', '--porcelain')
    const run = await store.create(scope(), draft)
    const reopened = new ComplexDeliveryStore(path.join(root, 'data'), { legacyFixtures: true })
    expect(run).toMatchObject({ id: draft.requestId, workspaceId, sourceConversationId, requirement: draft.requirement, status: 'awaiting-analysis' })
    expect(run.source).toMatchObject({ repositoryRoot: await fs.realpath(repo), commit: git(repo, 'rev-parse', 'HEAD') })
    expect(await reopened.get(workspaceId, run.id)).toEqual(run)
    expect(await reopened.list(workspaceId)).toContainEqual({ id: run.id, title: draft.title, status: run.status, createdAt: run.createdAt })
    expect(await reopened.get(randomUUID(), run.id)).toBeNull()
    expect(git(repo, 'status', '--porcelain')).toBe(before)
  }, 15000)

  it('returns one persisted run on concurrent duplicate submits and rejects mismatched replays', async () => {
    const draft = input('并发请求')
    const [first, second] = await Promise.all([store.create(scope(), draft), store.create(scope(), draft)])
    expect(first).toEqual(second)
    expect((await store.list(workspaceId)).filter(item => item.id === draft.requestId)).toHaveLength(1)
    await expect(store.create(scope(), { ...draft, requirement: '不同的验收要求' })).rejects.toThrow('already belongs')
    await expect(store.create({ ...scope(), sourceConversationId: randomUUID() }, draft)).rejects.toThrow('already belongs')
  }, 15000)

  it('accepts a related linked worktree, rejects another repository and a repo without a commit', async () => {
    const linked = path.join(root, 'linked')
    git(repo, 'worktree', 'add', '-q', '-b', 'linked-test', linked)
    expect((await store.create({ ...scope(), workingPath: linked }, input())).source.branch).toBe('linked-test')
    const empty = path.join(root, 'empty')
    await fs.mkdir(empty)
    git(empty, 'init', '-q')
    const rejected = input()
    await expect(store.create({ ...scope(), workingPath: empty }, rejected)).rejects.toThrow('belonging to this project')
    await expect(store.create({ ...scope(), projectPath: empty, workingPath: empty }, rejected)).rejects.toThrow('initial commit')
    expect(await store.get(workspaceId, rejected.requestId)).toBeNull()
    await expect(store.create(scope(), { ...input(), requestId: '../other' })).rejects.toThrow('identifier')
  }, 20000)

  it('resolves the project from a trusted local conversation for all delivery channels', async () => {
    const otherWorkspaceId = randomUUID()
    const otherConversationId = randomUUID()
    const remoteId = randomUUID()
    const conversations = new Map<string, Partial<Conversation>>([
      [sourceConversationId, { id: sourceConversationId, workspaceId }],
      [otherConversationId, { id: otherConversationId, workspaceId: otherWorkspaceId }],
      [remoteId, { id: remoteId, workspaceId, channel: 'qq' }],
    ])
    fixture.getStorage.mockReturnValue({
      complexDeliveries: store,
      conversations: { getConversation: (id: string) => conversations.get(id) },
      workspaces: { get: (id: string) => ({ id, path: projectPath }) },
    })
    registerComplexDeliveryHandlers()
    const sender = { id: 1700, isDestroyed: () => false, once: () => undefined }
    registerTrustedRenderer(sender as never)
    const event = { sender }
    const list = fixture.handlers.get(IPC.COMPLEX_DELIVERY_LIST)!
    const create = fixture.handlers.get(IPC.COMPLEX_DELIVERY_CREATE)!
    const submit = fixture.handlers.get(IPC.COMPLEX_DELIVERY_SUBMIT)!
    const get = fixture.handlers.get(IPC.COMPLEX_DELIVERY_GET)!
    const accept = fixture.handlers.get(IPC.COMPLEX_DELIVERY_ACCEPTANCE)!
    const checkIntegration = fixture.handlers.get(IPC.COMPLEX_DELIVERY_CHECK_INTEGRATION)!
    const merge = fixture.handlers.get(IPC.COMPLEX_DELIVERY_MERGE)!
    const draft = input('检查入口隔离')
    await expect(create({ sender: { ...sender, id: 1701 } }, sourceConversationId, draft)).rejects.toThrow('rejected')
    await expect(submit({ sender: { ...sender, id: 1701 } }, sourceConversationId, { ...draft, language: 'zh' })).rejects.toThrow('rejected')
    await expect(accept({ sender: { ...sender, id: 1701 } }, sourceConversationId, {})).rejects.toThrow('rejected')
    await expect(checkIntegration(event, remoteId, draft.requestId, randomUUID())).rejects.toThrow('local project conversation')
    await expect(merge({ sender: { ...sender, id: 1701 } }, sourceConversationId, {})).rejects.toThrow('rejected')
    await expect(create(event, remoteId, draft)).rejects.toThrow('local project conversation')
    await expect(get(event, otherConversationId, draft.requestId)).resolves.toBeNull()
    await expect(create(event, sourceConversationId, { ...draft, workspaceId: otherWorkspaceId })).resolves.toMatchObject({ workspaceId, sourceConversationId })
    await expect(list(event, sourceConversationId)).resolves.toContainEqual(expect.objectContaining({ id: draft.requestId }))
    await expect(list(event, otherConversationId)).resolves.toEqual([])
    await expect(get(event, otherConversationId, draft.requestId)).resolves.toBeNull()
    await expect(get(event, sourceConversationId, draft.requestId)).resolves.toMatchObject({ requirement: draft.requirement })
  }, 15000)
})

const solutionDraft = {
  markdown: '在退款回调登记处复用事务边界 [A1]。', compatibility: '保留历史流水与原有接口。',
  migration: '沿用现有退款编号，因此无需迁移。', rollback: '回退回调实现并重新运行重复回调测试。',
  coverage: [{ acceptanceId: 'AC-01', approach: '使用同一退款号核对一次写入。', verification: '并发重复回调后核对记账条数。' }],
  evidenceIds: ['A1'], openQuestions: [],
}

const planDraft = {
  baseline: '先在登记提交执行退款测试，记录已有失败。', evidenceIds: ['A1'], openQuestions: [],
  milestones: [
    { id: 'M-01', title: '建立验证基线', dependsOn: [], deliverable: '退款测试结果和基线记录', acceptanceIds: [],
      verification: { method: '记录当前测试结果', effects: [], environment: 'read-only', setup: '读取项目与已有测试输出', evidenceIds: [] },
      rollbackWhen: '先厘清现存失败，再开始改动' },
    { id: 'M-02', title: '交付退款回调修复', dependsOn: ['M-01'], deliverable: '退款回调与并发验证结果', acceptanceIds: ['AC-01'],
      verification: { method: '重复回调后检查记账条数', effects: ['database-write'], environment: 'isolated', setup: '使用 H2 内存数据库', evidenceIds: ['A1'] },
      rollbackWhen: '出现重复写入时回退修改' },
  ],
}

const taskDraft = {
  openQuestions: [], evidenceIds: ['A1'], tasks: [
    { id: 'T-01', milestoneId: 'M-01', title: '记录变更前基线', kind: 'verify', goal: '确认当前退款行为', dependsOn: [], changeScope: [], acceptanceIds: [],
      completion: '记录现有测试结果和失败项', verification: { method: '复核已收集的基线输出', expected: '包含当前 Git 提交和已有失败', effects: [] } },
    { id: 'T-02', milestoneId: 'M-02', title: '约束重复回调记账', kind: 'change', goal: '让退款号只记账一次', dependsOn: [],
      changeScope: [{ kind: 'file', path: 'src/Refund.java' }], acceptanceIds: ['AC-01'], completion: '重复回调后只有一条流水',
      verification: { method: '用内存数据库发起两次相同回调并查询流水', expected: '只写入一条退款流水', effects: ['database-write'] } },
  ],
}

function fakeAgents(reviewer: (request: ChatParams, check: number) => object | string | Promise<object | string>, designer = (_request: ChatParams): object => solutionDraft,
  planner = (_request: ChatParams): object => planDraft, taskAuthor = (_request: ChatParams): object => taskDraft,
  execute?: (request: ChatParams) => { content: string; toolCalls?: { id: string; name: string; arguments: Record<string, unknown> }[] } | Promise<{ content: string; toolCalls?: { id: string; name: string; arguments: Record<string, unknown> }[] }>) {
  let check = 0
  const chatComplete = vi.fn(async (request: ChatParams) => {
    const isChecker = request.messages[0].content.includes('independent Checker Agent')
    const isSolution = request.messages[0].content.includes('technical solution checkpoint')
    const isPlan = request.messages[0].content.includes('delivery planning checkpoint')
    const isTasks = request.messages[0].content.includes('task-definition checkpoint')
    if (execute && /implementing a single approved delivery task|delivery execution checkpoint/.test(request.messages[0].content)) return execute(request)
    if (!request.messages.some(message => message.role === 'tool')) {
      return { content: '', toolCalls: [{ id: 'call-read', name: 'read_project_source', arguments: { path: isPlan ? 'src/RefundFixture.java' : 'src/Refund.java' } }] }
    }
    const content = isChecker ? await reviewer(request, ++check) : isTasks ? taskAuthor(request) : isPlan ? planner(request) : isSolution ? designer(request) : {
      markdown: '退款回调入口需核对 [A1]。', evidenceIds: ['A1'], openQuestions: [],
      acceptance: [{ scenario: '重复回调', preconditions: '一笔已登记的退款', input: '相同退款号重复两次', expected: '仅登记一次', verification: '查询记账表' }],
    }
    return { content: typeof content === 'string' ? content : JSON.stringify(content) }
  })
  const services = {
    storage: { complexDeliveries: store, config: { getActiveModel: () => 'mock', get: () => 'fixture' } },
    providerRegistry: { get: () => ({ type: 'openai', id: 'fixture', chatComplete }), getModelCapabilities: () => undefined },
  }
  return { service: new ComplexDeliveryWorkflowService(services as never), chatComplete, services }
}

describe('complex delivery analysis checkpoint', () => {
  it('requires complete archived material coverage before accepting an analysis', async () => {
    const run = await store.create(scope(), input('完整材料读取'))
    const signal = new AbortController().signal
    const text = '材料内容。'.repeat(2500) + '文末验收条件'
    const materialId = randomUUID()
    const materials = { manifest: [{ id: materialId, name: 'long.txt', kind: 'document' as const, sha256: 'a'.repeat(64), size: text.length, characters: text.length }], images: [], read: async () => text }
    const final = { markdown: '已读取全部材料并核对源码 [A1]。', evidenceIds: ['A1'], openQuestions: [], acceptance: [{ scenario: '完整要求', preconditions: '材料已读取', input: '原始要求', expected: '满足文末条件', verification: '核对全部条款' }] }
    const incomplete = { id: 'fixture', chatComplete: vi.fn(async () => ({ content: JSON.stringify(final) })) } as unknown as LLMProvider
    const create = (provider: LLMProvider) => new DeliveryCheckpointAgents(provider, 'mock', 100_000, 4096, new DeliverySource(run.source, signal), signal, 'zh', undefined, undefined, materials)
    await expect(create(incomplete).author('analysis', { commit: run.source.commit }, [])).rejects.toThrow('Read material')
    const model = vi.fn(async (request: ChatParams) => {
      const results = request.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content))
      const offset = Math.max(0, ...results.filter(result => result.id === materialId).map(result => result.end))
      if (!results.length) return { content: '', toolCalls: [{ id: 'read-source', name: 'read_project_source', arguments: { path: 'src/Refund.java' } }] }
      if (offset < text.length) return { content: '', toolCalls: [{ id: `material-${offset}`, name: 'read_delivery_material', arguments: { id: materialId, start: offset } }] }
      return { content: JSON.stringify(final) }
    })
    const result = await create({ id: 'fixture', chatComplete: model } as unknown as LLMProvider).author('analysis', { commit: run.source.commit }, [])
    expect(result.markdown).toContain('完整要求')
    expect(model.mock.calls.at(-1)![0].messages.some(message => message.content.includes('文末验收条件'))).toBe(true)
  }, 15000)
  it('cancels queued delivery work through the shared registry without invoking a model', async () => {
    const run = await store.create(scope(), input('排队取消'))
    const { services, chatComplete } = fakeAgents(() => ({ verdict: 'pass', summary: '通过', findings: [], evidenceIds: ['C1'] }))
    const kernel = new RuntimeKernelStore(path.join(root, 'queue-data'))
    const scheduler = new AgentOsScheduler(kernel, 1)
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    await scheduler.scheduleTask({ conversationId: randomUUID(), kind: 'goal', runtimeKind: 'goal', resourceKey: `workspace:${workspaceId}`, summary: 'other work', run: async () => { await hold; return { status: 'completed' } } })
    const service = new ComplexDeliveryWorkflowService({ ...services, scheduler } as never)
    const timeouts = vi.spyOn(AbortSignal, 'timeout')
    try {
      await service.start(workspaceId, { runId: run.id, language: 'zh' })
      await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.queued).toBe(true))
      expect(timeouts.mock.calls.some(([duration]) => duration === 8 * 60_000)).toBe(false)
      expect(activeRunRegistry.has('delivery', sourceConversationId)).toBe(true)
      await service.cancelConversation(sourceConversationId, '权限已更改')
      expect(chatComplete).not.toHaveBeenCalled()
      expect((await service.detail(workspaceId, run.id))?.status).toBe('analysis-stopped')
      expect((await service.history(workspaceId, run.id)).attempts[0].status).toBe('stopped')
      expect((await kernel.snapshot()).processes.find(process => process.kind === 'delivery')?.status).toBe('cancelled')
    } finally { timeouts.mockRestore(); release(); await service.dispose() }
    await vi.waitFor(async () => expect((await kernel.snapshot()).activeProcessCount).toBe(0))
  }, 15000)

  it('retains failures after retry and exposes only public activity to reopened history', async () => {
    const run = await store.create(scope(), input('错误留档'))
    const { service } = fakeAgents((_request, check) => check <= 2 ? 'invalid-json' : { verdict: 'pass', summary: '修正后通过', findings: [], evidenceIds: ['C1'] })
    await service.start(workspaceId, { runId: run.id, language: 'zh' })
    await vi.waitFor(async () => expect((await service.history(workspaceId, run.id)).attempts[0]?.status).toBe('failed'), { timeout: 7000 })
    const old = (await service.history(workspaceId, run.id)).attempts[0]
    expect(old.error).toContain('复核 Agent')
    await service.start(workspaceId, { runId: run.id, language: 'zh' })
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    await vi.waitFor(async () => expect((await service.history(workspaceId, run.id)).attempts[0]?.status).toBe('completed'))
    const history = await new ComplexDeliveryWorkflowService({ ...(service as any).services }).history(workspaceId, run.id, old.id)
    expect(history.attempts.find(attempt => attempt.id === old.id)?.error).toBe(old.error)
    expect(history.events.some(event => event.kind === 'connection' && event.model === 'mock')).toBe(true)
    expect(JSON.stringify(history.events)).not.toContain('savedCount =')
    const latest = await service.history(workspaceId, run.id)
    const review = latest.events.find(event => event.kind === 'review')
    expect(review).toMatchObject({ verdict: 'pass', summary: '修正后通过' })
    expect(latest.events.find(event => event.kind === 'candidate')?.candidateId).toBe(review?.candidateId)
  }, 15000)

  it('exposes real in-flight request and citation activity without persisting model content', async () => {
    const run = await store.create(scope(), input('实时活动'))
    let finish!: (value: object) => void
    const { service } = fakeAgents(() => new Promise(resolve => { finish = resolve }))
    await service.start(workspaceId, { runId: run.id, language: 'zh' })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { timeout: 7000 })
    const detail = (await service.detail(workspaceId, run.id))!
    expect(detail.liveActivity).toMatchObject({ checkpoint: 'analysis', role: 'checker', request: 2, sourceCitations: 1, savedSections: 0 })
    expect(detail.liveActivity!.events.map(event => [event.kind, event.tool])).toEqual([
      ['model', undefined], ['tool', 'read_project_source'], ['tool-result', 'read_project_source'], ['model', undefined],
    ])
    expect(JSON.stringify(detail.liveActivity)).not.toContain('savedCount')
    expect(await store.get(workspaceId, run.id)).not.toHaveProperty('liveActivity')
    finish({ verdict: 'pass', summary: '通过检查', findings: [], evidenceIds: ['C1'] })
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    expect((await service.detail(workspaceId, run.id))?.liveActivity).toBeUndefined()
  }, 15000)

  it('regenerates truncated checker JSON once without replaying source tools or accepting partial calls', async () => {
    const run = await store.create(scope(), input('截断恢复'))
    const signal = new AbortController().signal
    const source = new DeliverySource(run.source, signal)
    const read = vi.spyOn(source, 'call')
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: '', toolCalls: [{ id: 'read', name: 'read_project_source', arguments: { path: 'src/Refund.java' } }] })
      .mockResolvedValueOnce({ content: '{"summary":"incomplete', finishReason: 'length', toolCalls: [{ id: 'partial', name: 'read_project_source', arguments: { path: 'src/Refund.java' } }] })
      .mockResolvedValueOnce({ content: JSON.stringify({ verdict: 'pass', summary: '已核对', findings: [], evidenceIds: ['C1'] }) })
    const agents = new DeliveryCheckpointAgents({ chatComplete: complete } as unknown as LLMProvider, 'mock', 100_000, 12_000, source, signal, 'zh')
    await expect(agents.checker('analysis', {})).resolves.toMatchObject({ verdict: 'pass', evidence: [{ id: 'C1' }] })
    expect(read).toHaveBeenCalledOnce()
    expect(complete.mock.calls[2][0]).toMatchObject({ maxTokens: 12_000, tools: undefined })
    expect(complete.mock.calls[2][0].messages.at(-1).content).toContain('cut off at the output limit (12000 tokens)')
  })

  it('reports the role, output budget and recovery action after a second truncation', async () => {
    const run = await store.create(scope(), input('截断诊断'))
    const signal = new AbortController().signal
    const complete = vi.fn().mockResolvedValue({ content: 'partial', finishReason: 'length' })
    const agents = new DeliveryCheckpointAgents({ chatComplete: complete } as unknown as LLMProvider, 'mock', 100_000, 4096, new DeliverySource(run.source, signal), signal, 'zh')
    await expect(agents.checker('analysis', {})).rejects.toThrow('复核 Agent 的回复连续两次达到单次输出上限（4096 token）')
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it.each([
    [undefined, undefined, undefined], [12_000, 12_000, 32_000], [6000, undefined, 6000],
  ])('uses a checkpoint output budget of %i with configured/model limits', async (expected, configured, maximum) => {
    const run = await store.create(scope(), input('交付预算'))
    const { service, chatComplete } = fakeAgents(() => pass)
    const services = (service as any).services
    services.providerRegistry.getModelCapabilities = () => ({ modelId: 'mock', contextWindowTokens: 100_000, outputTokenBudget: configured, maxOutputTokens: maximum })
    await service.start(workspaceId, { runId: run.id, language: 'zh' })
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    expect(chatComplete.mock.calls.every(([request]) => request.maxTokens === expected)).toBe(true)
  }, 15000)

  it('names an oversized finding field and requests a shorter correction with actual evidence IDs', async () => {
    const run = await store.create(scope(), input('复核字段定位'))
    const { service } = fakeAgents((request, check) => {
      if (check === 1) return { verdict: 'revise', summary: '需修订', findings: [{ kind: 'change', detail: '界'.repeat(1601), resolution: '缩小范围' }], evidenceIds: ['C1'] }
      expect(request.messages[0].content).toContain('ordinary text fields 1–1600')
      expect(request.messages.at(-1)?.content).toContain('findings[0].detail has 1601 characters; maximum 1600')
      expect(request.messages.at(-1)?.content).toContain('Citation IDs issued to you: C1.')
      return pass
    })
    await service.start(workspaceId, { runId: run.id, language: 'zh' })
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
  }, 15000)

  it('helps the checker repair its prior result and accepts a single fenced JSON object with a preamble', async () => {
    const run = await store.create(scope(), input('修复复核输出'))
    const outcome = { verdict: 'pass', summary: '验收条件和源码一致', findings: [], evidenceIds: ['C1'] }
    const invalid = { ...outcome, findings: [{ kind: 'change', detail: '需要补充边界', resolution: '明确边界条件' }] }
    const { service } = fakeAgents((request, check) => {
      if (check === 1) return invalid
      expect(request.messages.at(-2)).toMatchObject({ role: 'assistant', content: JSON.stringify(invalid) })
      expect(request.messages.at(-1)?.content).toContain('The verdict conflicts with the findings.')
      expect(request.messages.at(-1)?.content).toContain('Citation IDs issued to you: C1.')
      return ['复核结果如下。', '\x60\x60\x60json', JSON.stringify(outcome), '\x60\x60\x60'].join('\n')
    })
    await service.start(workspaceId, { runId: run.id, language: 'zh' })
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    expect((await store.get(workspaceId, run.id))?.analysis?.candidates).toHaveLength(1)
  }, 15000)

  it('reports a checker validation failure and resumes the same analysis document', async () => {
    const run = await store.create(scope(), input('保留分析复核失败现场'))
    const approved = { verdict: 'pass', summary: '通过分析检查', findings: [], evidenceIds: ['C1'] }
    const { service } = fakeAgents((_request, check) => check < 3 ? { ...approved, findings: { raw: 'unvalidated diagnostic' } } : approved)
    const request = { runId: run.id, language: 'zh' } as const
    await service.start(workspaceId, request)
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('analysis-failed'), { timeout: 7000 })
    const failed = (await service.detail(workspaceId, run.id))!
    expect(failed.analysis!.error).toContain('复核 Agent 的结果两次未通过校验。 The findings field must be an array.')
    expect(failed.analysis!.error).not.toContain('unvalidated diagnostic')
    expect(failed.analysis!.candidates[0].review).toBeUndefined()
    expect(failed.analysisDocument).toContain('AC-01')
    await service.start(workspaceId, request)
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    const resumed = (await store.get(workspaceId, run.id))!.analysis!.candidates
    expect(resumed).toHaveLength(1)
    expect(resumed[0]).toMatchObject({ id: failed.analysis!.candidates[0].id, sha256: failed.analysis!.candidates[0].sha256, review: { verdict: 'pass' } })
  }, 15000)

  it('uses independent tool contexts, the recorded Git content, and a verified analysis.md', async () => {
    const run = await store.create(scope(), input('分析闭环'))
    const source = path.join(projectPath, 'Refund.java')
    const { service, chatComplete } = fakeAgents(request => {
      expect(request.messages.filter(message => message.role === 'tool')).toHaveLength(1)
      expect(request.messages.find(message => message.role === 'tool')?.content).toContain('savedCount = 1')
      expect(request.messages.find(message => message.role === 'tool')?.content).not.toContain('uncommitted data')
      const handoff = JSON.parse(request.messages[1].content)
      expect(handoff.candidate).toMatchObject({ markdown: expect.stringContaining('AC-01'), sha256: expect.stringMatching(/^[\da-f]{64}$/) })
      return { verdict: 'pass', summary: '通过分析检查', findings: [], evidenceIds: ['C1'] }
    })
    try {
      await fs.writeFile(source, '// uncommitted data\n')
      const request = { runId: run.id, language: 'zh' } as const
      await expect(service.start(workspaceId, request)).rejects.toThrow('代码已变化')
      const preview = (await store.get(workspaceId, run.id))!
      await store.confirmSource(preview, { mode: 'commit', fingerprint: preview.source.preflight!.fingerprint })
      await Promise.all([service.start(workspaceId, request), service.start(workspaceId, request)])
      await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
      const result = (await service.detail(workspaceId, run.id))!
      expect(result.analysis!.authorSessionId).not.toBe(result.analysis!.checkerSessionId)
      expect(result.analysis!.candidates[0].evidence[0]).toMatchObject({ id: 'A1', path: 'src/Refund.java' })
      expect(result.analysis!.candidates[0].review?.evidence[0].id).toBe('C1')
      expect(chatComplete.mock.calls).toHaveLength(4)
      expect(result.analysisDocument).toContain('AC-01 重复回调')
      expect(await fs.readFile(source, 'utf8')).toContain('uncommitted data')
      await fs.writeFile(path.join(root, 'data', 'complex-deliveries', workspaceId, run.id, result.analysis!.candidates[0].id, 'analysis.md'), 'changed')
      expect((await service.detail(workspaceId, run.id))?.status).toBe('analysis-blocked')
    } finally {
      git(repo, 'restore', '--', 'src/Refund.java')
    }
  }, 15000)

  it('stops for a business decision and accepts it only for the matching candidate', async () => {
    const run = await store.create(scope(), input('退款口径确认'))
    const { service } = fakeAgents((request, check) => {
      if (check === 1) return { verdict: 'decision', summary: '需明确历史流水范围', findings: [{ kind: 'decision', detail: '历史流水如何处理？', resolution: '选择保留或修复' }], evidenceIds: ['C1'] }
      expect(JSON.parse(request.messages[1].content).decisions[0].text).toBe('保留历史流水')
      return { verdict: 'pass', summary: '最新方案符合业务决定', findings: [], evidenceIds: ['C1'] }
    })
    const request = { runId: run.id, language: 'zh' } as const
    await service.start(workspaceId, request)
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('analysis-needs-decision'), { timeout: 7000 })
    const current = (await service.detail(workspaceId, run.id))!
    await expect(service.start(workspaceId, { ...request, decision: { candidateId: randomUUID(), text: '保留历史流水' } })).rejects.toThrow('current analysis version')
    await service.start(workspaceId, { ...request, decision: { candidateId: current.analysis!.candidates[0].id, text: '保留历史流水' } })
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    expect((await service.detail(workspaceId, run.id))?.analysis?.candidates).toHaveLength(2)
  }, 18000)

  it('limits automatic revision to two attempts after the first candidate', async () => {
    const run = await store.create(scope(), input('修订上限'))
    const { service } = fakeAgents(() => ({ verdict: 'revise', summary: '边界未覆盖', findings: [{ kind: 'change', detail: '并发失败场景缺失', resolution: '为重复回调指定拒绝结果' }], evidenceIds: ['C1'] }))
    await service.start(workspaceId, { runId: run.id, language: 'zh' })
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('analysis-needs-changes'), { timeout: 11000 })
    expect((await service.detail(workspaceId, run.id))?.analysis?.candidates).toHaveLength(3)
  }, 18000)
})

const pass = { verdict: 'pass', summary: '通过检查', findings: [], evidenceIds: ['C1'] }

describe('explicit delivery command intake', () => {
  function connect(service: ComplexDeliveryWorkflowService) {
    const messages: any[] = []
    const conversations = {
      getConversation: vi.fn(async (id: string) => ({ id, workspaceId, ...(id === sourceConversationId ? {} : { channel: 'qq' }) })),
      getMessages: vi.fn(async () => [...messages]),
      addMessage: vi.fn(async (id: string, message: any) => { messages.push({ ...message, conversationId: id }) }),
    }
    Object.assign((service as any).services.storage, { conversations, workspaces: { get: async () => ({ id: workspaceId, path: projectPath }) } })
    return { messages, conversations }
  }

  it('archives a complete Word source and canonical quotation, replays once and detects snapshot corruption', async () => {
    const { default: JSZip } = await import('jszip')
    const { service, chatComplete } = fakeAgents(() => pass)
    const { messages } = connect(service)
    const file = path.join(root, 'requirement.docx'), dirty = path.join(projectPath, 'PendingMaterial.java')
    const text = `${'退款验收条款。'.repeat(5000)}文末唯一条件。`
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)
    await fs.writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
    await fs.writeFile(dirty, '// pending')
    messages.push({ id: 'quoted', role: 'user', content: '已确认的退款口径' })
    const draft = { ...input('Word 需求'), language: 'zh' as const, attachments: [{ path: file, name: 'requirement.docx', size: 1, kind: 'file' as const }], quotedMessage: { messageId: 'quoted', role: 'user' as const, content: '已确认的退款口径' } }
    try {
      const run = await service.submit(sourceConversationId, draft)
      expect(chatComplete).not.toHaveBeenCalled()
      expect(run.materials?.map(material => material.kind)).toEqual(['document', 'quotation'])
      expect(messages[1].attachments).toEqual(draft.attachments)
      expect((await service.submit(sourceConversationId, draft)).id).toBe(run.id)
      expect(messages).toHaveLength(3)
      const material = run.materials![0]
      const archived = (await store.materials(run))!
      expect(await archived.read(material.id)).toContain(text)
      await fs.writeFile(file, 'original changed')
      expect(await archived.read(material.id)).toContain('文末唯一条件')
      await fs.writeFile(path.join(root, 'data', 'complex-deliveries', workspaceId, run.id, 'materials', `${material.id}.bin`), 'tampered')
      await expect(archived.read(material.id)).rejects.toThrow('快照已损坏')
    } finally { await fs.unlink(dirty) }
  }, 15000)

  it('rejects unsupported vision and forged quotations before creating a run', async () => {
    const { service, services, chatComplete } = fakeAgents(() => pass)
    const { messages } = connect(service)
    services.providerRegistry.getModelCapabilities = () => ({ supportsVision: false }) as never
    const file = path.join(root, 'reference.png')
    await fs.writeFile(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
    await expect(service.submit(sourceConversationId, { ...input(), language: 'zh', images: [{ path: file, name: 'reference.png', mediaType: 'image/png', size: 1 }] })).rejects.toThrow('不支持图片')
    messages.push({ id: 'quote', role: 'user', content: '真实来源' })
    await expect(service.submit(sourceConversationId, { ...input(), language: 'zh', quotedMessage: { messageId: 'quote', role: 'user', content: '伪造内容' } })).rejects.toThrow('不符')
    expect(messages).toHaveLength(1)
    expect(chatComplete).not.toHaveBeenCalled()
  })

  it('starts directly, records the command and receipt once, and replays the same request without restarting', async () => {
    const { service, chatComplete } = fakeAgents(() => pass)
    const { messages } = connect(service)
    const draft = { ...input('显式命令交付'), language: 'zh' as const }
    const [first, duplicate] = await Promise.all([service.submit(sourceConversationId, draft), service.submit(sourceConversationId, draft)])
    expect(first.id).toBe(uuidV5(draft.requestId, sourceConversationId))
    expect(duplicate.id).toBe(first.id)
    await vi.waitFor(async () => expect((await store.get(workspaceId, first.id))?.status).toBe('tasks-passed'), { timeout: 10000 })
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({ id: draft.requestId, role: 'user', content: `/delivery ${draft.requirement}` })
    expect(messages[1]).toMatchObject({ role: 'assistant', content: expect.stringContaining(first.id) })
    const calls = chatComplete.mock.calls.length
    expect((await service.submit(sourceConversationId, draft)).id).toBe(first.id)
    expect(messages).toHaveLength(2)
    expect(chatComplete).toHaveBeenCalledTimes(calls)
    await expect(service.submit(sourceConversationId, { ...draft, requirement: '不同内容' })).rejects.toThrow('already belongs')
    await expect(service.submit(randomUUID(), { ...input(), language: 'zh' })).rejects.toThrow('local project conversation')
  }, 18000)

  it('keeps a dirty workspace at baseline selection without asking a model to start it', async () => {
    const file = path.join(projectPath, 'PendingDelivery.java')
    await fs.writeFile(file, 'class PendingDelivery {}\n')
    try {
      const { service, chatComplete } = fakeAgents(() => pass)
      const { messages } = connect(service)
      const run = await service.submit(sourceConversationId, { ...input('命令基线确认'), language: 'zh' })
      expect(run.status).toBe('awaiting-analysis')
      expect(run.source.preflight!.files.some(item => item.path.endsWith('PendingDelivery.java'))).toBe(true)
      expect(chatComplete).not.toHaveBeenCalled()
      expect(messages).toHaveLength(2)
    } finally { await fs.unlink(file) }
  }, 10000)

  it('retries a receipt write failure without duplicating the saved request or starting twice', async () => {
    const { service, chatComplete } = fakeAgents(() => pass)
    const { messages, conversations } = connect(service)
    conversations.addMessage.mockImplementationOnce(async (id, message) => { messages.push({ ...message, conversationId: id }) })
      .mockRejectedValueOnce(new Error('receipt storage unavailable'))
    const draft = { ...input('保存回执重试'), language: 'zh' as const }
    await expect(service.submit(sourceConversationId, draft)).rejects.toThrow('receipt storage unavailable')
    expect(chatComplete).not.toHaveBeenCalled()
    expect(messages).toHaveLength(1)
    const run = await service.submit(sourceConversationId, draft)
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('tasks-passed'), { timeout: 10000 })
    expect(messages).toHaveLength(2)
  }, 18000)
})

describe('delivery baseline and section recovery', () => {
  it('retains unrelated edits and resumes only unfinished dependent tasks after a repair interruption', async () => {
    const run = await store.create(scope(), input('修订中断恢复'))
    await store.confirmSource(run)
    const checkpoint = { authorSessionId: randomUUID(), checkerSessionId: randomUUID(), candidates: [], decisions: [] } as NonNullable<typeof run.execution>
    run.execution = checkpoint
    const tasks = [
      { ...taskDraft.tasks[1], id: 'T-01', dependsOn: [], changeScope: [{ kind: 'file', path: 'src/Refund.java' }] },
      { ...taskDraft.tasks[1], id: 'T-02', dependsOn: [], changeScope: [{ kind: 'file', path: 'src/RefundFixture.java' }] },
      { ...taskDraft.tasks[0], id: 'T-03', dependsOn: ['T-02'] },
    ] as Parameters<typeof deliveryRepairTasks>[0]
    let repair = false
    let interrupt = true
    const visits: string[] = []
    const implementTask = vi.fn(async (input: any, tools: any) => {
      visits.push(input.task.id)
      if (repair && input.task.id === 'T-03' && interrupt) { interrupt = false; throw new Error('repair network interruption') }
      if (input.task.kind === 'change') {
        const args = input.task.id === 'T-01' ? { path: 'src/Refund.java', oldText: 'savedCount = 1;', newText: 'savedCount = 0;' }
          : { path: 'src/RefundFixture.java', oldText: repair ? 'repair = false;' : 'class RefundFixture {', newText: repair ? 'repair = true;' : 'class RefundFixture {\n  boolean repair = false;' }
        const response = JSON.parse(await tools.call('edit_delivery_file', args, new Map(), 'A'))
        expect(response.error).toBeUndefined()
      }
      return { completed: true, summary: '已完成当前任务' }
    })
    const options = { store, run, checkpoint, tasks, taskRef: { id: randomUUID(), sha256: 'a'.repeat(64) },
      signal: new AbortController().signal, language: 'zh' as const, agents: { implementTask } as unknown as DeliveryCheckpointAgents,
      verifyUpstream: async () => undefined, approved: {} }
    const original = await implementDelivery(options)
    original.review = { verdict: 'revise', summary: '修正开关', findings: [{ kind: 'change', detail: 'T-02 需要打开开关', resolution: '修订 T-02' }], evidence: [] }
    checkpoint.candidates.push(original)
    repair = true
    visits.length = 0
    await expect(implementDelivery({ ...options, repairTaskIds: ['T-02'] })).rejects.toThrow('repair network interruption')
    expect(visits).toEqual(['T-02', 'T-03'])
    expect(checkpoint.progress?.repair?.completedIds).toEqual(['T-02'])
    visits.length = 0
    const resumed = await implementDelivery({ ...options, repairTaskIds: ['T-02'] })
    expect(visits).toEqual(['T-03'])
    const artifact = await store.readExecutionPatch(run, resumed.id, resumed.executionResult!.patchSha256)
    expect(artifact.patch.toString()).toContain('+  int savedCount = 0;')
    expect(artifact.patch.toString()).toContain('+  boolean repair = true;')
    expect(resumed.executionResult!.tasks.map(task => task.id)).toEqual(['T-01', 'T-02', 'T-03'])
    expect(git(repo, 'status', '--porcelain')).toBe('')
  }, 25000)

  it('requires an explicit dirty baseline choice and preserves source files and index when snapshotting', async () => {
    const local = path.join(root, 'snapshot-source')
    await fs.mkdir(local)
    git(local, 'init', '-q')
    await fs.writeFile(path.join(local, 'app.ts'), 'export const value = 1\n')
    await fs.writeFile(path.join(local, 'old.ts'), 'export const old = true\n')
    git(local, 'add', '.')
    git(local, '-c', 'user.name=Eva', '-c', 'user.email=eva@local.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base')
    await fs.writeFile(path.join(local, 'app.ts'), 'export const value = 2\n')
    git(local, 'add', 'app.ts')
    await fs.writeFile(path.join(local, 'new.ts'), 'export const added = true\n')
    await fs.unlink(path.join(local, 'old.ts'))
    const run = await store.create({ ...scope(), projectPath: local, workingPath: local }, input('当前代码快照'))
    expect(run.source.preflight!.files.map(item => item.path).sort()).toEqual(['app.ts', 'new.ts', 'old.ts'])
    expect(run.source.preflight!.files.find(item => item.path === 'old.ts')!.status).toBe(' D')
    await expect(store.confirmSource(run)).rejects.toThrow('选择代码基线')
    const status = git(local, 'status', '--porcelain')
    const index = await fs.readFile(path.join(local, '.git', 'index'))
    const original = run.source.commit
    await store.confirmSource(run, { mode: 'worktree', fingerprint: run.source.preflight!.fingerprint })
    expect(run.source).toMatchObject({ confirmed: 'worktree', snapshot: { originalCommit: original } })
    expect(run.source.commit).not.toBe(original)
    expect(git(local, 'status', '--porcelain')).toBe(status)
    expect(await fs.readFile(path.join(local, '.git', 'index'))).toEqual(index)
    expect(git(local, 'rev-parse', 'HEAD')).toBe(original)
    const signal = new AbortController().signal
    const reads = new DeliverySource(run.source, signal)
    const evidence = new Map()
    expect(await reads.call('read_project_source', { path: 'app.ts' }, evidence, 'A')).toContain('value = 2')
    expect(await reads.call('read_project_source', { path: 'new.ts' }, evidence, 'A')).toContain('added = true')
    expect(await reads.call('read_project_source', { path: 'old.ts' }, evidence, 'A')).toContain('error')
    const tree = new DeliveryExecutionWorktree(store.artifactDirectory(run, randomUUID()), run.source, signal, 'author-tree')
    await tree.prepare()
    expect((await tree.read('app.ts')).content).toContain('value = 2')
    // A target-branch integration copy must fetch from the real repository, not the snapshot branch.
    const target = new DeliveryExecutionWorktree(store.artifactDirectory(run, randomUUID()), { ...run.source, commit: original }, signal, 'integration-tree')
    await target.prepare(run.source.branch!)
    expect((await target.read('app.ts')).content).toContain('value = 1')
    const stale = await store.create({ ...scope(), projectPath: local, workingPath: local }, input('预览变化'))
    const fingerprint = stale.source.preflight!.fingerprint
    await fs.writeFile(path.join(local, 'new.ts'), 'export const added = false\n')
    await expect(store.confirmSource(stale, { mode: 'worktree', fingerprint })).rejects.toThrow('代码已变化')
    expect(stale.source.preflight!.fingerprint).not.toBe(fingerprint)
    await store.confirmSource(stale, { mode: 'commit', fingerprint: stale.source.preflight!.fingerprint })
    expect(stale.source.commit).toBe(original)
  }, 20000)

  it('resumes verified saved sections after a model failure without rereading or regenerating the document', async () => {
    const run = await store.create(scope(), input('分块恢复'))
    const signal = new AbortController().signal
    const source = new DeliverySource(run.source, signal)
    const read = vi.spyOn(source, 'call')
    const call = (id: string, name: string, args: object) => ({ content: '', toolCalls: [{ id, name, arguments: args }] })
    const model = vi.fn()
      .mockResolvedValueOnce(call('read', 'read_project_source', { path: 'src/Refund.java' }))
      .mockResolvedValueOnce(call('summary', 'save_checkpoint_section', { key: 'summary', value: '已核对真实代码' }))
      .mockRejectedValueOnce(new Error('network disconnected'))
    const provider = { id: 'fixture', chatComplete: model } as unknown as LLMProvider
    const activities: Array<import('../../src/shared/types/complex-delivery').DeliveryAgentActivity | undefined> = []
    const create = () => new DeliveryCheckpointAgents(provider, 'mock', 100_000, 4096, source, signal, 'zh', store.sectionDirectory(run), activity => activities.push(activity))
    await expect(create().checker('analysis', { commit: run.source.commit })).rejects.toThrow('network disconnected')
    expect(activities.at(-1)).toBeUndefined()
    expect(activities.at(-2)).toMatchObject({ request: 3, sourceCitations: 1, savedSections: 1 })
    model.mockResolvedValueOnce({ content: '', toolCalls: [
      { id: 'verdict', name: 'save_checkpoint_section', arguments: { key: 'verdict', value: 'pass' } },
      { id: 'findings', name: 'save_checkpoint_section', arguments: { key: 'findings', value: [] } },
      { id: 'citations', name: 'save_checkpoint_section', arguments: { key: 'evidenceIds', value: ['C1'] } },
    ] }).mockResolvedValueOnce({ content: JSON.stringify({ completedSections: ['summary', 'verdict', 'findings', 'evidenceIds'] }) })
    await expect(create().checker('analysis', { commit: run.source.commit })).resolves.toMatchObject({ verdict: 'pass', summary: '已核对真实代码', evidence: [{ id: 'C1' }] })
    expect(read).toHaveBeenCalledOnce()
    expect(activities.some(activity => activity?.request === 1 && activity.savedSections === 1 && activity.sourceCitations === 1)).toBe(true)
    expect(activities.at(-2)?.savedSections).toBe(4)
    expect(activities.every(activity => !activity || activity.events.length <= 8)).toBe(true)
    expect(model.mock.calls[3][0].messages.some((message: { content: string }) => message.content.includes('"savedSections"'))).toBe(true)
    const files = await fs.readdir(store.sectionDirectory(run))
    const target = path.join(store.sectionDirectory(run), files[0])
    const data = JSON.parse(await fs.readFile(target, 'utf8'))
    data.sections.summary = 'tampered'
    await fs.writeFile(target, JSON.stringify(data))
    await expect(create().checker('analysis', { commit: run.source.commit })).rejects.toThrow('digest verification')
  }, 15000)

  it('rejects missing, conflicting and oversized sections and expands only downstream repair dependencies', async () => {
    const journal = await DeliverySections.open(path.join(root, 'section-validation'), { input: 1 }, new Map(), async () => undefined)
    const evidence = new Map()
    expect(await journal.call('save_checkpoint_section', { key: '__proto__', value: 'x' }, evidence)).toContain('error')
    expect(await journal.call('save_checkpoint_section', { key: 'summary', value: 'x'.repeat(8001) }, evidence)).toContain('error')
    await journal.call('save_checkpoint_section', { key: 'markdown/2', value: 'part two' }, evidence)
    expect(() => journal.assemble([])).toThrow('every saved section')
    expect(() => journal.assemble(['markdown/2'])).toThrow('consecutive')
    await journal.call('save_checkpoint_section', { key: 'markdown/1', value: 'part one' }, evidence)
    expect(journal.assemble(['markdown/2', 'markdown/1'])).toEqual({ markdown: 'part one\n\npart two' })
    await journal.call('delete_checkpoint_section', { key: 'markdown/2' }, evidence)
    expect(journal.assemble(['markdown/1'])).toEqual({ markdown: 'part one' })
    const tasks = [
      { id: 'T-01', dependsOn: [] }, { id: 'T-02', dependsOn: ['T-01'] }, { id: 'T-03', dependsOn: ['T-02'] }, { id: 'T-04', dependsOn: [] },
    ] as any
    expect(deliveryRepairTasks(tasks, ['T-02'])).toEqual(['T-02', 'T-03'])
    expect(() => deliveryRepairTasks(tasks, ['T-99'])).toThrow('Select valid tasks')
  })
})

it('starts a reviewed delivery from a model tool call, resumes after a human decision, and stops before execution', async () => {
  const { service } = fakeAgents((_request, check) => check === 1
    ? { verdict: 'decision', summary: '需明确历史流水范围', findings: [{ kind: 'decision', detail: '历史流水如何处理？', resolution: '选择保留或修复' }], evidenceIds: ['C1'] }
    : pass)
  const anotherChat = randomUUID()
  const storage = { complexDeliveries: store, config: { get: () => 'zh' },
    conversations: { getConversation: (id: string) => ({ id, workspaceId }) },
    workspaces: { get: () => ({ id: workspaceId, path: projectPath }) } }
  const tool = createComplexDeliveryTool(storage as never, service)
  const context = { conversationId: sourceConversationId, complexDeliveryMessageId: 'delivery-chat-turn',
    workspacePath: projectPath, fileService: {} as never, terminalService: {} as never }
  const args = { action: 'start', title: '聊天交付', requirement: '退款回调只入账一次，保留历史流水。' }
  await expect(tool.execute(args, { ...context, complexDeliveryMessageId: undefined })).rejects.toThrow('local project chat')
  const { id } = JSON.parse(String(await tool.execute(args, context)))
  expect(JSON.parse(String(await tool.execute(args, context))).id).toBe(id)
  await expect(tool.execute({ action: 'status', runId: id }, { ...context, conversationId: anotherChat })).rejects.toThrow('current chat')
  await vi.waitFor(async () => expect(await service.detail(workspaceId, id)).toMatchObject({ status: 'analysis-needs-decision', advancing: false }), { timeout: 8000 })
  const blocked = (await service.detail(workspaceId, id))!
  await service.advance(workspaceId, { runId: id, language: 'zh', decision: { candidateId: blocked.analysis!.candidates.at(-1)!.id, text: '保留历史流水' } })
  await vi.waitFor(async () => expect(await service.detail(workspaceId, id)).toMatchObject({ status: 'tasks-passed', advancing: false }), { timeout: 15000 })
  const completed = (await service.detail(workspaceId, id))!
  expect(completed.execution).toBeUndefined()
  expect(completed.sourceConversationId).toBe(sourceConversationId)
  expect(completed.tasksDocument).toContain('T-02')
}, 30000)

describe('complex delivery technical solution checkpoint', () => {
  it('starts only from a verified analysis, recovers legacy acceptance IDs and rejects missing coverage', async () => {
    const run = await store.create(scope(), input('方案交接'))
    const request = { runId: run.id, language: 'zh' } as const
    let draftCount = 0
    const { service, chatComplete } = fakeAgents(check => {
      if (!check.messages[0].content.includes('technical solution checkpoint')) return pass
      const { approvedAnalysis, candidate } = JSON.parse(check.messages[1].content)
      expect(approvedAnalysis.markdown).toContain('AC-01 重复回调')
      expect(candidate.upstream).toEqual(approvedAnalysis.ref)
      expect(candidate.markdown).toContain('## 回退')
      expect(candidate.acceptanceIds).toEqual(['AC-01'])
      return pass
    }, () => ++draftCount === 1 ? { ...solutionDraft, coverage: [] } : solutionDraft)
    await expect(service.start(workspaceId, request, 'solution')).rejects.toThrow('Pass the analysis checkpoint')
    expect(chatComplete).not.toHaveBeenCalled()
    await service.start(workspaceId, request)
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    const legacyRun = (await store.get(workspaceId, run.id))!
    const approved = legacyRun.analysis!.candidates[0]
    delete approved.acceptanceIds
    await store.saveCheckpoint(legacyRun)
    await service.start(workspaceId, request, 'solution')
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('solution-passed'), { timeout: 7000 })
    const result = (await service.detail(workspaceId, run.id))!
    expect(draftCount).toBe(2)
    expect(result.solution?.candidates).toHaveLength(1)
    expect(result.solution?.candidates[0].upstream).toEqual({ id: approved.id, sha256: approved.sha256 })
    expect(result.analysisDocument).toBe(await store.readDocument(legacyRun, 'analysis', approved))
    expect(result.solutionDocument).toContain('### AC-01')
  }, 18000)

  it('returns a solution business decision to analysis and retains the superseded version', async () => {
    const run = await store.create(scope(), input('方案涉及业务口径'))
    const request = { runId: run.id, language: 'zh' } as const
    let reviews = 0
    const { service } = fakeAgents(check => {
      if (check.messages[0].content.includes('technical solution checkpoint') && ++reviews === 1) {
        return { ...pass, verdict: 'decision', summary: '需明确历史数据范围', findings: [
          { kind: 'decision', detail: '是否修复历史流水？', resolution: '选择修复或保留原流水。' },
        ] }
      }
      return pass
    })
    await service.start(workspaceId, request)
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('analysis-passed'))
    await service.start(workspaceId, request, 'solution')
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('solution-needs-decision'), { timeout: 7000 })
    const first = (await service.detail(workspaceId, run.id))!
    const prior = first.solution!.candidates[0]
    await expect(service.start(workspaceId, { ...request, decision: { candidateId: first.analysis!.candidates[0].id, text: '保留' } }, 'solution')).rejects.toThrow('current solution version')
    await service.start(workspaceId, { ...request, decision: { candidateId: prior.id, text: '保留，不修复。' } }, 'solution')
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    const revised = (await service.detail(workspaceId, run.id))!
    expect(revised.analysis?.decisions[0]).toMatchObject({ from: 'solution', candidateId: prior.id, text: '保留，不修复。' })
    expect(revised.analysis?.candidates).toHaveLength(2)
    expect(revised.solutionDocument).toBeUndefined()
    await service.start(workspaceId, request, 'solution')
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('solution-passed'), { timeout: 7000 })
    const final = (await store.get(workspaceId, run.id))!
    expect(final.solution?.candidates).toHaveLength(2)
    expect(final.solution?.candidates[1].upstream?.id).toBe(revised.analysis?.candidates[1].id)
  }, 20000)

  it('blocks solution release if the approved analysis changes during review', async () => {
    const run = await store.create(scope(), input('源分析受篡改'))
    const request = { runId: run.id, language: 'zh' } as const
    const { service } = fakeAgents(async check => {
      if (check.messages[0].content.includes('technical solution checkpoint')) {
        const { approvedAnalysis } = JSON.parse(check.messages[1].content)
        await fs.writeFile(path.join(root, 'data', 'complex-deliveries', workspaceId, run.id, approvedAnalysis.ref.id, 'analysis.md'), 'changed')
      }
      return pass
    })
    await service.start(workspaceId, request)
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    await service.start(workspaceId, request, 'solution')
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('solution-blocked'), { timeout: 7000 })
    const result = (await service.detail(workspaceId, run.id))!
    expect(result.status).toBe('analysis-blocked')
    expect(result.solutionDocument).toBeUndefined()
    expect(result.solution?.candidates[0].review).toBeUndefined()
    await expect(service.start(workspaceId, request, 'solution')).rejects.toThrow('missing or changed')
  }, 15000)
})

async function approvePlanInputs(service: ComplexDeliveryWorkflowService, runId: string) {
  const request = { runId, language: 'zh' } as const
  await service.start(workspaceId, request)
  await vi.waitFor(async () => expect((await store.get(workspaceId, runId))?.status).toBe('analysis-passed'), { timeout: 7000 })
  await service.start(workspaceId, request, 'solution')
  await vi.waitFor(async () => expect((await store.get(workspaceId, runId))?.status).toBe('solution-passed'), { timeout: 7000 })
  return request
}

describe('complex delivery planning checkpoint', () => {
  it('binds both approvals, corrects a forward dependency and persists ordered milestones and rollback triggers', async () => {
    const run = await store.create(scope(), input('交付规划'))
    let drafts = 0
    const { service, chatComplete } = fakeAgents(check => {
      if (check.messages[0].content.includes('delivery planning checkpoint')) {
        const { approvedAnalysis, approvedSolution, candidate } = JSON.parse(check.messages[1].content)
        expect(approvedAnalysis.markdown).toContain('AC-01 重复回调')
        expect(approvedSolution.markdown).toContain('## 回退')
        expect(candidate.upstream).toEqual(approvedSolution.ref)
        expect(check.messages.find(message => message.role === 'tool')?.content).toContain('jdbc:h2:mem:refund')
      }
      return pass
    }, undefined, request => {
      if (++drafts === 1) return { ...planDraft, milestones: [{ ...planDraft.milestones[0], dependsOn: ['M-02'] }, planDraft.milestones[1]] }
      expect(request.messages.at(-1)?.content).toContain('non-earlier milestones')
      return planDraft
    })
    await expect(service.start(workspaceId, { runId: run.id, language: 'zh' }, 'plan')).rejects.toThrow('Pass the analysis checkpoint')
    expect(chatComplete).not.toHaveBeenCalled()
    await service.start(workspaceId, { runId: run.id, language: 'zh' })
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('analysis-passed'), { timeout: 7000 })
    const request = { runId: run.id, language: 'zh' } as const
    await expect(service.start(workspaceId, request, 'plan')).rejects.toThrow('Pass the solution checkpoint')
    await service.start(workspaceId, request, 'solution')
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('solution-passed'), { timeout: 7000 })
    await service.start(workspaceId, request, 'plan')
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('plan-passed'), { timeout: 7000 })
    const delivered = (await service.detail(workspaceId, run.id))!
    expect(drafts).toBe(2)
    expect(delivered.plan?.candidates[0].planOutline).toMatchObject({ baseline: planDraft.baseline, milestones: [
      { id: 'M-01', dependsOn: [] }, { id: 'M-02', dependsOn: ['M-01'], acceptanceIds: ['AC-01'], rollbackWhen: '出现重复写入时回退修改' },
    ] })
    expect(delivered.planDocument).toContain(run.source.commit)
    expect(delivered.planDocument).toContain('回退时机')
  }, 20000)

  it('blocks a planning approval without committed evidence of database test isolation', async () => {
    const run = await store.create(scope(), input('测试环境待核对'))
    const { service } = fakeAgents(() => pass, undefined, () => {
      const milestone = planDraft.milestones[1]
      return { ...planDraft, milestones: [planDraft.milestones[0], { ...milestone, verification: { ...milestone.verification, evidenceIds: [] } }] }
    })
    const request = await approvePlanInputs(service, run.id)
    await service.start(workspaceId, request, 'plan')
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('plan-blocked'), { timeout: 7000 })
    expect((await service.detail(workspaceId, run.id))?.plan?.candidates[0].review).toMatchObject({ verdict: 'blocked', findings: [{ detail: expect.stringContaining('M-02') }] })
  }, 20000)

  it('invalidates planning before approval when an upstream document changes during review', async () => {
    const run = await store.create(scope(), input('上游方案变更'))
    const { service } = fakeAgents(async check => {
      if (check.messages[0].content.includes('delivery planning checkpoint')) {
        const { approvedSolution } = JSON.parse(check.messages[1].content)
        await fs.writeFile(path.join(root, 'data', 'complex-deliveries', workspaceId, run.id, approvedSolution.ref.id, 'solution.md'), 'changed')
      }
      return pass
    })
    const request = await approvePlanInputs(service, run.id)
    await service.start(workspaceId, request, 'plan')
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('plan-blocked'), { timeout: 7000 })
    const result = (await service.detail(workspaceId, run.id))!
    expect(result.status).toBe('solution-blocked')
    expect(result.planDocument).toBeUndefined()
    expect(result.plan?.candidates[0].review).toBeUndefined()
    await expect(service.start(workspaceId, request, 'plan')).rejects.toThrow('approved solution document is missing or changed')
  }, 20000)
})

async function approveTaskInputs(service: ComplexDeliveryWorkflowService, runId: string) {
  const request = await approvePlanInputs(service, runId)
  await service.start(workspaceId, request, 'plan')
  await vi.waitFor(async () => expect((await store.get(workspaceId, runId))?.status).toBe('plan-passed'), { timeout: 7000 })
  return request
}

describe('complex delivery task-definition checkpoint', () => {
  it('consumes the approved plan and binds task scope, acceptance and inherited dependencies', async () => {
    const run = await store.create(scope(), input('任务按里程碑落地'))
    let drafts = 0
    const { service, chatComplete } = fakeAgents(check => {
      if (check.messages[0].content.includes('task-definition checkpoint')) {
        const { candidate, approvedPlan, approvedSolution, approvedAnalysis } = JSON.parse(check.messages[1].content)
        expect(candidate.upstream).toEqual(approvedPlan.ref)
        expect(approvedPlan.outline.milestones[1].dependsOn).toEqual(['M-01'])
        expect(approvedSolution.markdown).toContain('技术方案')
        expect(approvedAnalysis.markdown).toContain('AC-01')
        expect(candidate.taskOutline.tasks[1].dependsOn).toEqual(['T-01'])
      }
      return pass
    }, undefined, undefined, request => {
      if (++drafts === 1) return { ...taskDraft, tasks: [taskDraft.tasks[0], { ...taskDraft.tasks[1], acceptanceIds: [] }] }
      expect(request.messages.at(-1)?.content).toContain('M-02 has no tasks covering: AC-01')
      return taskDraft
    })
    await expect(service.start(workspaceId, { runId: run.id, language: 'zh' }, 'tasks')).rejects.toThrow('Pass the analysis checkpoint')
    expect(chatComplete).not.toHaveBeenCalled()
    const request = await approvePlanInputs(service, run.id)
    await expect(service.start(workspaceId, request, 'tasks')).rejects.toThrow('Pass the plan checkpoint')
    await service.start(workspaceId, request, 'plan')
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('plan-passed'), { timeout: 7000 })
    await service.start(workspaceId, request, 'tasks')
    await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('tasks-passed'), { timeout: 7000 })
    const result = (await service.detail(workspaceId, run.id))!
    expect(drafts).toBe(2)
    expect(result.tasksDocument).toContain('允许改动范围** `src/Refund.java`')
    expect(result.tasksDocument).toContain('完成条件** 重复回调后只有一条流水')
    expect(result.tasks?.candidates[0].taskOutline?.tasks[1]).toMatchObject({ id: 'T-02', acceptanceIds: ['AC-01'], dependsOn: ['T-01'] })
  }, 24000)

  it('rejects path escapes and verification effects outside the milestone before calling the Checker Agent', async () => {
    const run = await store.create(scope(), input('任务范围校验'))
    let drafts = 0
    const { service, chatComplete } = fakeAgents(() => pass, undefined, undefined, request => {
      const [base, change] = taskDraft.tasks
      if (++drafts === 1) return { ...taskDraft, tasks: [base, { ...change, changeScope: [{ kind: 'file', path: '../Refund.java' }] }] }
      expect(request.messages.at(-1)?.content).toContain('repository-relative')
      return { ...taskDraft, tasks: [base, { ...change, verification: { ...change.verification, effects: ['message-send'] } }] }
    })
    const request = await approveTaskInputs(service, run.id)
    await service.start(workspaceId, request, 'tasks')
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('tasks-failed'), { timeout: 7000 })
    expect(drafts).toBe(2)
    expect((await store.get(workspaceId, run.id))?.tasks?.candidates).toEqual([])
    expect(chatComplete.mock.calls.some(([request]) => request.messages[0].content.includes('independent Checker Agent at the task-definition checkpoint'))).toBe(false)
  }, 24000)

  it('invalidates task approval if the approved plan changes during task review', async () => {
    const run = await store.create(scope(), input('任务复核期间规划变更'))
    const { service } = fakeAgents(async check => {
      if (check.messages[0].content.includes('task-definition checkpoint')) {
        const { approvedPlan } = JSON.parse(check.messages[1].content)
        await fs.writeFile(path.join(root, 'data', 'complex-deliveries', workspaceId, run.id, approvedPlan.ref.id, 'plan.md'), 'changed')
      }
      return pass
    })
    const request = await approveTaskInputs(service, run.id)
    await service.start(workspaceId, request, 'tasks')
    await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('tasks-blocked'), { timeout: 7000 })
    const result = (await service.detail(workspaceId, run.id))!
    expect(result.status).toBe('plan-blocked')
    expect(result.tasksDocument).toBeUndefined()
    expect(result.tasks?.candidates[0].review).toBeUndefined()
    await expect(service.start(workspaceId, request, 'tasks')).rejects.toThrow('approved plan document is missing or changed')
  }, 24000)
})

it('implements, verifies, accepts and checks integration of an exact patch using real Git and Node tests', async () => {
  const run = await store.create(scope(), input('隔离实施与复核'))
  const request = { runId: run.id, language: 'zh' } as const
  const call = (id: string, name: string, args: Record<string, unknown>) => ({ content: '', toolCalls: [{ id, name, arguments: args }] })
  let edits = 0
  let reviewFailures = 0
  let baselineTasks = 0
  let manualFeedback: string | undefined
  const { service } = fakeAgents(() => pass, undefined, undefined, undefined, async model => {
    const toolResults = model.messages.filter(message => message.role === 'tool')
    const live = (await store.get(workspaceId, run.id))!.execution!
    if (model.messages[0].content.includes('delivery execution checkpoint')) {
      expect(live.activity).toBe('review')
      expect(model.tools?.some(tool => tool.name === 'edit_delivery_file')).toBe(false)
      if (!toolResults.length) return call('patch', 'read_delivery_patch', {})
      expect(toolResults[0].content).toContain('+  int savedCount = 0;')
      if (JSON.parse(model.messages[1].content).executionResult.verification?.status === 'passed' && reviewFailures++ < 2) return { content: '{"verdict":"pass"}' }
      return { content: JSON.stringify({ ...pass, verifiedAcceptanceIds: ['AC-01'] }) }
    }
    const { task, manualFeedback: feedback } = JSON.parse(model.messages[1].content)
    expect(live.activity).toBe('tasks')
    expect(live.progress?.currentTaskId).toBe(task.id)
    if (feedback) manualFeedback = feedback
    if (task.id === 'T-01') {
      baselineTasks++
      expect(model.tools?.some(tool => tool.name === 'edit_delivery_file')).toBe(false)
      return { content: JSON.stringify({ completed: true, summary: '基线快照已准备。' }) }
    }
    if (feedback) {
      if (!toolResults.length) return call('read-repair', 'read_delivery_file', { path: 'src/Refund.java' })
      expect(toolResults[0].content).toContain('savedCount = 0;')
      return { content: JSON.stringify({ completed: true, summary: '核对现有补丁符合反馈，保留现有修改。' }) }
    }
    if (!toolResults.length) return call('wrong', 'edit_delivery_file', { path: 'src/RefundFixture.java', oldText: 'class', newText: 'record' })
    if (toolResults.length === 1) {
      expect(toolResults[0].content).toContain('no permission')
      edits += 1
      return call('edit', 'edit_delivery_file', { path: 'src/Refund.java', oldText: 'savedCount = 1;', newText: 'savedCount = 0;' })
    }
    expect(toolResults[1].content).toContain('replace')
    return { content: JSON.stringify({ completed: true, summary: '调整退款计数初始化。' }) }
  })
  await expect(service.start(workspaceId, request, 'execution')).rejects.toThrow('Pass the analysis checkpoint')
  await approveTaskInputs(service, run.id)
  await service.start(workspaceId, request, 'tasks')
  await vi.waitFor(async () => expect((await store.get(workspaceId, run.id))?.status).toBe('tasks-passed'), { timeout: 7000 })
  await service.start(workspaceId, request, 'execution')
  await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status,
    (await service.detail(workspaceId, run.id))?.execution?.error).toBe('execution-blocked'), { timeout: 20000 })
  const first = (await service.detail(workspaceId, run.id))!
  expect(first.patchPreview).toContain('+  int savedCount = 0;')
  expect(first.execution?.progress?.tasks.map(task => task.id)).toEqual(['T-01', 'T-02'])
  const verifiedRequest = { ...request, verification: { kind: 'node-test', target: 'src/refund.test.mjs', isolated: true } } as const
  await service.start(workspaceId, verifiedRequest, 'execution')
  await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('execution-failed'), { timeout: 25000 })
  const reviewFailed = (await service.detail(workspaceId, run.id))!
  const frozenId = reviewFailed.execution!.candidates.at(-1)!.id
  const frozenVerification = reviewFailed.execution!.candidates.at(-1)!.executionResult!.verification
  await service.start(workspaceId, { ...request, recovery: 'review', verification: { isolated: true, target: 'src/refund.test.mjs', kind: 'node-test' } }, 'execution')
  await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('execution-passed'), { timeout: 25000 })
  const checked = (await service.detail(workspaceId, run.id))!
  expect(checked.execution!.candidates.at(-1)!.id).toBe(frozenId)
  expect(checked.execution!.candidates.at(-1)!.executionResult!.verification).toEqual(frozenVerification)
  expect(checked.execution!.candidates).toHaveLength(2)
  const executed = checked.execution?.candidates.at(-1)?.executionResult
  expect(checked.status, checked.execution?.error || JSON.stringify(executed?.verification)).toBe('execution-passed')
  expect(edits).toBe(1)
  expect(executed?.baseline).toMatchObject({ status: 'failed', snapshot: run.source.commit })
  expect(executed?.verification).toMatchObject({ status: 'passed', snapshot: executed?.patchSha256 })
  expect(checked.execution?.candidates.at(-1)?.review?.verifiedAcceptanceIds).toEqual(['AC-01'])
  expect(checked.executionDocument).toContain('补丁验证')
  expect(await fs.readFile(path.join(projectPath, 'Refund.java'), 'utf8')).toContain('savedCount = 1;')
  expect(git(repo, 'status', '--porcelain')).toBe('')

  const rejectedBasis = checked.manualAcceptance!.basis
  const rejected = { outcome: 'implementation', reason: '补充核对重复回调结果。' } as const
  await service.submitAcceptance(workspaceId, { runId: run.id, basis: rejectedBasis, verdict: rejected })
  expect(await service.detail(workspaceId, run.id)).toMatchObject({ status: 'execution-needs-changes',
    acceptanceDecisions: [expect.objectContaining({ basis: rejectedBasis, verdict: rejected })] })
  await expect(service.start(workspaceId, verifiedRequest, 'execution')).rejects.toThrow('Select valid tasks')
  await service.start(workspaceId, { ...verifiedRequest, recovery: 'revise', repairTaskIds: ['T-02'] }, 'execution')
  await vi.waitFor(async () => expect((await service.detail(workspaceId, run.id))?.status).toBe('execution-passed'), { timeout: 25000 })
  expect(manualFeedback).toBe(rejected.reason)
  expect(edits).toBe(1)
  expect(baselineTasks).toBe(1)

  const result = (await service.detail(workspaceId, run.id))!
  const { basis, scenarios } = result.manualAcceptance!
  expect(basis.id).not.toBe(rejectedBasis.id)
  expect(scenarios).toMatchObject([{ id: 'AC-01', title: expect.any(String), details: expect.stringContaining('预期结果') }])
  const submit: DeliveryAcceptanceInput = { runId: run.id, basis, verdict: { outcome: 'accepted', confirmedIds: ['AC-01'] } }
  await expect(service.checkIntegration(workspaceId, run.id, randomUUID())).rejects.toThrow('Accept the current patch')
  await expect(service.merge(workspaceId, { runId: run.id, acceptanceId: randomUUID(), targetCommit: run.source.commit,
    appliedPatchSha256: basis.patchSha256 })).rejects.toThrow('Accept the current patch')
  await expect(service.submitAcceptance(workspaceId, { ...submit, basis: rejectedBasis })).rejects.toThrow('no longer awaiting')
  await expect(service.submitAcceptance(workspaceId, { ...submit, basis: { ...basis, patchSha256: '0'.repeat(64) } })).rejects.toThrow('no longer awaiting')
  await expect(service.submitAcceptance(workspaceId, { ...submit, verdict: { outcome: 'accepted', confirmedIds: [] } })).rejects.toThrow('Confirm each')
  await service.submitAcceptance(workspaceId, submit)
  const decision = (await service.detail(workspaceId, run.id))?.manualAcceptance?.decision
  expect(decision).toMatchObject({ basis, verdict: submit.verdict })
  await expect(service.submitAcceptance(workspaceId, submit)).rejects.toThrow('no longer awaiting')
  const check = () => service.checkIntegration(workspaceId, run.id, decision!.id)
  const firstCheck = check()
  await expect(check()).rejects.toThrow('operation in progress')
  await firstCheck
  expect((await service.detail(workspaceId, run.id))?.integrationCheck).toMatchObject({
    status: 'passed', targetCommit: run.source.commit, appliedPatchSha256: basis.patchSha256,
    verification: { status: 'passed', snapshot: basis.patchSha256 },
  })

  const commit = (message: string) => git(repo, '-c', 'user.name=Eva Test', '-c', 'user.email=eva@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', message)
  await fs.writeFile(path.join(repo, 'notes.txt'), 'Target branch advanced\n')
  git(repo, 'add', 'notes.txt')
  commit('Unrelated target change')
  expect((await service.detail(workspaceId, run.id))?.integrationCheck?.status).toBe('stale')
  await expect(service.merge(workspaceId, { runId: run.id, acceptanceId: decision!.id, targetCommit: run.source.commit,
    appliedPatchSha256: basis.patchSha256 })).rejects.toThrow('target branch changed')
  const advanced = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'switch', '--quiet', '--detach', run.source.commit)
  await check()
  expect((await service.detail(workspaceId, run.id))?.integrationCheck).toMatchObject({ status: 'passed', targetCommit: advanced })
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(run.source.commit)

  git(repo, 'switch', '--quiet', run.source.branch!)
  await fs.writeFile(path.join(projectPath, 'Refund.java'), 'class Refund {\n  int savedCount = 2;\n}\n')
  git(repo, 'add', 'src/Refund.java')
  commit('Conflicting target change')
  const conflicting = git(repo, 'rev-parse', 'HEAD')
  await check()
  expect((await service.detail(workspaceId, run.id))?.integrationCheck).toMatchObject({ status: 'conflict', targetCommit: conflicting })
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(conflicting)
  expect(git(repo, 'status', '--porcelain')).toBe('')

  const originalPatch = await fs.readFile(result.patchPath!)
  await fs.writeFile(result.patchPath!, 'changed patch')
  await expect(check()).rejects.toThrow('no longer matches its digest')
  expect((await service.detail(workspaceId, run.id))?.manualAcceptance).toBeUndefined()
  expect((await service.detail(workspaceId, run.id))?.integrationCheck).toBeUndefined()
  await fs.writeFile(result.patchPath!, originalPatch)

  await fs.writeFile(path.join(projectPath, 'Refund.java'), 'class Refund {\n  int savedCount = 1;\n}\n')
  git(repo, 'add', 'src/Refund.java')
  commit('Resolve target change')
  await check()
  const verified = (await service.detail(workspaceId, run.id))!.integrationCheck!
  expect(verified.status).toBe('passed')
  const merge = { runId: run.id, acceptanceId: decision!.id, targetCommit: verified.targetCommit!, appliedPatchSha256: verified.appliedPatchSha256! }
  await expect(service.merge(workspaceId, { ...merge, appliedPatchSha256: '0'.repeat(64) })).rejects.toThrow('successful pre-merge check')
  await fs.writeFile(path.join(repo, 'notes.txt'), 'Uncommitted user work\n')
  await expect(service.merge(workspaceId, merge)).rejects.toThrow('uncommitted changes')
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(merge.targetCommit)
  expect(await fs.readFile(path.join(repo, 'notes.txt'), 'utf8')).toBe('Uncommitted user work\n')
  git(repo, 'restore', '--', 'notes.txt')

  const saveCheckpoint = store.saveCheckpoint.bind(store)
  const simulatedFailure = vi.spyOn(store, 'saveCheckpoint').mockImplementation(record =>
    record.mergeRecord?.mergedAt ? Promise.reject(new Error('receipt write interrupted')) : saveCheckpoint(record))
  try {
    await expect(service.merge(workspaceId, merge)).rejects.toThrow('receipt write interrupted')
  } finally {
    simulatedFailure.mockRestore()
  }
  const published = git(repo, 'rev-parse', 'HEAD')
  expect(published).not.toBe(merge.targetCommit)
  expect(git(repo, 'rev-parse', 'HEAD^')).toBe(merge.targetCommit)
  expect(git(repo, 'status', '--porcelain')).toBe('')
  expect(await fs.readFile(path.join(projectPath, 'Refund.java'), 'utf8')).toContain('savedCount = 0;')
  expect((await service.detail(workspaceId, run.id))?.mergeReceipt).toMatchObject({ mergeCommit: published, mergedAt: expect.any(Number) })
  expect((await store.list(workspaceId)).find(item => item.id === run.id)?.merged).toBe(true)
  const receipt = await service.merge(workspaceId, merge)
  expect(receipt).toMatchObject({ mergeCommit: published, branch: run.source.branch, basis, tree: verified.appliedTree,
    verification: { status: 'passed', snapshot: merge.appliedPatchSha256 } })
  expect((await store.get(workspaceId, run.id))?.mergeRecord).toEqual(receipt)
  expect(await service.merge(workspaceId, merge)).toEqual(receipt)
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(published)
}, 110000)

it('updates only the exact target for unchecked and linked-worktree branches', async () => {
  const run = await store.create(scope(), input('验证本地分支引用'))
  const targetCommit = git(repo, 'rev-parse', 'HEAD')
  const tree = git(repo, 'rev-parse', 'HEAD^{tree}')
  const mergeCommit = git(repo, 'commit-tree', tree, '-p', targetCommit, '-m', 'Verify branch update')
  const acceptanceId = randomUUID()
  const appliedPatchSha256 = 'a'.repeat(64)
  const receipt = { targetCommit, tree, mergeCommit, acceptanceId, appliedPatchSha256, requestedAt: Date.now(),
    basis: { id: randomUUID(), sha256: 'b'.repeat(64), patchSha256: appliedPatchSha256 },
    verification: { status: 'passed', command: 'fixture', snapshot: appliedPatchSha256, output: '' } } as const
  const linked = path.join(root, 'linked-delivery-target')
  git(repo, 'branch', 'delivery-unchecked', targetCommit)
  git(repo, 'worktree', 'add', '-qb', 'delivery-linked', linked, targetCommit)
  for (const branch of ['delivery-unchecked', 'delivery-linked']) {
    await publishDeliveryMerge(run.source, { ...receipt, branch }, false, AbortSignal.timeout(10000))
    expect(git(repo, 'rev-parse', `refs/heads/${branch}`)).toBe(mergeCommit)
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(targetCommit)
  }
  expect(git(linked, 'rev-parse', 'HEAD')).toBe(mergeCommit)
  expect(git(linked, 'status', '--porcelain')).toBe('')
}, 25000)
