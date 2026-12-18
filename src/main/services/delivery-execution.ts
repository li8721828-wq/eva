import type { ComplexDeliveryRun, DeliveryCheckpointCandidate, DeliveryCheckpointRecord, DeliveryDocumentRef, DeliveryExecutedTask,
  DeliveryExecutionResult, DeliveryTaskDefinition, DeliveryVerificationRecipe, RunDeliveryAnalysisInput } from '../../shared/types/complex-delivery'
import type { ToolDefinition } from '../../shared/types/provider'
import type { ComplexDeliveryStore } from '../storage/complex-delivery-store'
import type { DeliveryAgentTools, DeliveryCheckpointAgents } from './delivery-checkpoint-agents'
import { coversDeliveryPath, DeliveryExecutionWorktree, deliveryExecutionPath, deliveryPatchHash } from './delivery-execution-worktree'
import { verifyDeliverySnapshot } from './delivery-verification'
import { randomUUID, createHash } from 'node:crypto'
import { acceptanceSuiteFor } from './delivery-acceptance-suite'

const READ: ToolDefinition = { name: 'read_delivery_file', description: 'Read exact UTF-8 text from the isolated candidate, up to 60 lines. Use / separators.',
  parameters: { type: 'object', properties: { path: { type: 'string' }, start: { type: 'integer', minimum: 1 } }, required: ['path'], additionalProperties: false } }
const EDIT: ToolDefinition = { name: 'edit_delivery_file', description: 'Replace one exact substring in a scoped file. Use oldText:null to create, newText:null for deletion with full exact oldText. Match whitespace and line endings.',
  parameters: { type: 'object', properties: { path: { type: 'string' }, oldText: { type: ['string', 'null'] }, newText: { type: ['string', 'null'] } },
    required: ['path', 'oldText', 'newText'], additionalProperties: false } }
const PATCH: ToolDefinition = { name: 'read_delivery_patch', description: 'Read the actual execution patch in a window of up to 80 lines. Use the returned evidence ID in your review.',
  parameters: { type: 'object', properties: { start: { type: 'integer', minimum: 1 } }, additionalProperties: false } }

function tools(tree: DeliveryExecutionWorktree, signal: AbortSignal, scope?: DeliveryTaskDefinition, patch?: Buffer): DeliveryAgentTools {
  return {
    definitions: [READ, ...(scope?.kind === 'change' ? [EDIT] : []), ...(patch ? [PATCH] : [])],
    async call(name, args, evidence, prefix) {
      try {
        signal.throwIfAborted()
        if (name === 'edit_delivery_file' && scope) return JSON.stringify(await tree.edit(scope, deliveryExecutionPath(args.path), args.oldText, args.newText))
        if (name === 'read_delivery_patch' && patch) {
          const start = args.start ?? 1
          if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 1) throw new Error('Choose a positive starting line.')
          const lines = patch.toString('utf8').split(/\r?\n/)
          if (start > lines.length) throw new Error('Starting line is outside the patch.')
          const excerpt = lines.slice(start - 1, start + 79)
          const id = `${prefix}${evidence.size + 1}`
          const citation = { id, path: 'changes.patch', blob: deliveryPatchHash(patch), start, end: start + excerpt.length - 1 }
          evidence.set(id, citation)
          return JSON.stringify({ ...citation, totalLines: lines.length, content: excerpt.join('\n').slice(0, 22_000) })
        }
        if (name !== 'read_delivery_file') throw new Error('That tool is unavailable in this execution role.')
        const file = await tree.read(deliveryExecutionPath(args.path), args.start)
        const id = `${prefix}${evidence.size + 1}`
        evidence.set(id, { id, path: file.path, blob: createHash('sha256').update(file.content).digest('hex'),
          start: file.start, end: file.start + Math.max(0, file.content.trimEnd().split(/\r\n|\r|\n/).length - 1) })
        return JSON.stringify({ ...file, id })
      } catch (error) {
        signal.throwIfAborted()
        return JSON.stringify({ error: error instanceof Error ? error.message.slice(0, 400) : 'Execution tool failed.' })
      }
    },
  }
}

function executionMarkdown(result: DeliveryExecutionResult, language: RunDeliveryAnalysisInput['language']) {
  const copy = {
    zh: ['执行记录', '基线提交', '补丁摘要', '实际变更', '任务记录', '基线验证', '补丁验证', '待配置项目测试', '通过', '失败', '受阻'],
    en: ['Execution record', 'Baseline commit', 'Patch digest', 'Changed files', 'Task records', 'Baseline verification', 'Patch verification', 'Project test not configured', 'Passed', 'Failed', 'Blocked'],
    ja: ['実行記録', '基準コミット', 'パッチのダイジェスト', '変更ファイル', 'タスク記録', '基準の検証', 'パッチの検証', 'プロジェクトテスト未設定', '成功', '失敗', '保留'],
  }[language]
  const [title, commit, digest, files, tasksLabel, baseline, verification, missing, passed, failed, blocked] = copy
  const statuses = { passed, failed, blocked }
  return [`# ${title}`, `- **${commit}** ${result.baselineCommit}\n- **${digest}** ${result.patchSha256}`,
    `## ${files}`, result.files.map(file => `- \`${file}\``).join('\n') || '—', `## ${tasksLabel}`,
    ...result.tasks.map(task => `### ${task.id}\n${task.summary}${task.files.length ? `\n\n${task.files.map(file => `- \`${file}\``).join('\n')}` : ''}`),
    ...([[baseline, result.baseline], [verification, result.verification]] as const).map(([heading, check]) =>
      `## ${heading}\n${check ? `${statuses[check.status]} · \`${check.command}\`\n\n${check.output}` : missing}`),
  ].join('\n\n') + '\n'
}

interface ExecuteDeliveryInput {
  store: ComplexDeliveryStore
  run: ComplexDeliveryRun
  checkpoint: DeliveryCheckpointRecord
  taskRef: DeliveryDocumentRef
  tasks: DeliveryTaskDefinition[]
  recipe?: DeliveryVerificationRecipe
  language: RunDeliveryAnalysisInput['language']
  signal: AbortSignal
  agents: DeliveryCheckpointAgents
  verifyUpstream: () => Promise<void>
  approved: object
  repairTaskIds?: string[]
}

export function sameDeliveryRecipe(left?: DeliveryVerificationRecipe, right?: DeliveryVerificationRecipe): boolean {
  return !left || !right ? left === right : left.kind === right.kind && left.target === right.target && left.isolated === right.isolated
}

export function deliveryRepairTasks(tasks: DeliveryTaskDefinition[], selected: string[]): string[] {
  if (!selected.length || new Set(selected).size !== selected.length || selected.some(id => !tasks.some(task => task.id === id))) throw new Error('Select valid tasks to repair.')
  const affected = new Set(selected)
  // Task definitions already contain inherited milestone dependencies and only point backwards.
  for (const task of tasks) if (task.dependsOn.some(id => affected.has(id))) affected.add(task.id)
  return tasks.filter(task => affected.has(task.id)).map(task => task.id)
}

export async function reverifyDelivery(input: ExecuteDeliveryInput, previous: DeliveryCheckpointCandidate): Promise<DeliveryCheckpointCandidate> {
  const { store, run, signal, recipe, tasks, verifyUpstream } = input
  input.checkpoint.activity = 'verification'
  await store.saveCheckpoint(run)
  const result = previous.executionResult
  const acceptanceSuite = recipe ? await acceptanceSuiteFor(store, run, recipe) : undefined
  if (!result) throw new Error('The execution candidate has no frozen patch.')
  await store.readDocument(run, 'execution', previous)
  const artifact = await store.readExecutionPatch(run, previous.id, result.patchSha256)
  await verifyUpstream()
  const id = randomUUID()
  const root = store.artifactDirectory(run, id)
  const tree = new DeliveryExecutionWorktree(root, run.source, signal, 'author-tree')
  await tree.prepare()
  if (artifact.patch.length) await tree.apply(artifact.path)
  const snapshot = await tree.snapshot()
  if (deliveryPatchHash(snapshot.patch) !== result.patchSha256) throw new Error('The restored candidate does not match its frozen patch.')
  const patchSha256 = await store.writeExecutionPatch(run, id, artifact.patch)
  let baseline = sameDeliveryRecipe(recipe, result.recipe) ? result.baseline : undefined
  let verification: DeliveryExecutionResult['verification']
  if (recipe && (recipe.isolated || tasks.every(task => !task.verification.effects.length))) {
    if (!baseline) {
      input.checkpoint.activity = 'baseline'
      await store.saveCheckpoint(run)
      const base = new DeliveryExecutionWorktree(root, run.source, signal, 'baseline-tree')
      await base.prepare()
      baseline = await verifyDeliverySnapshot(base, recipe, run.source.commit, signal, acceptanceSuite)
      await base.verifyTrackedTree(run.source.commit)
    }
    input.checkpoint.activity = 'verification'
    await store.saveCheckpoint(run)
    const test = new DeliveryExecutionWorktree(root, run.source, signal, 'verification-tree')
    await test.prepare()
    if (artifact.patch.length) await test.apply((await store.readExecutionPatch(run, id, patchSha256)).path)
    const tested = await test.snapshot()
    if (deliveryPatchHash(tested.patch) !== patchSha256) throw new Error('The test copy does not match the frozen patch.')
    verification = await verifyDeliverySnapshot(test, recipe, patchSha256, signal, acceptanceSuite)
    await test.verifyTrackedTree(tested.tree)
  } else if (recipe) verification = { status: 'blocked', command: recipe.kind, snapshot: patchSha256, output: 'Confirm that tests with external effects use an isolated environment.' }
  await verifyUpstream()
  signal.throwIfAborted()
  const executionResult = { ...result, recipe, baseline, verification }
  const sha256 = await store.writeDocument(run, 'execution', id, executionMarkdown(executionResult, input.language))
  return { id, sha256, upstream: input.taskRef, evidence: [], openQuestions: [], executionResult }
}

export async function implementDelivery(input: ExecuteDeliveryInput): Promise<DeliveryCheckpointCandidate> {
  const { store, run, checkpoint, taskRef, tasks, recipe, signal, agents, verifyUpstream } = input
  checkpoint.activity = 'preparing'
  await store.saveCheckpoint(run)
  const id = randomUUID()
  const root = store.artifactDirectory(run, id)
  const tree = new DeliveryExecutionWorktree(root, run.source, signal, 'author-tree')
  await tree.prepare()
  const feedback = checkpoint.candidates.at(-1)
  const revising = Boolean(input.repairTaskIds?.length)
  const repairIds = revising ? deliveryRepairTasks(tasks, input.repairTaskIds!) : []
  const prior = checkpoint.progress
  let completed: DeliveryExecutedTask[] = []
  let repaired: string[] = []
  let restoredHash: string | undefined
  const resumeRepair = revising && Boolean(prior?.repair && prior.repair.basisId === feedback?.id && JSON.stringify(prior.repair.taskIds) === JSON.stringify(repairIds))
  if ((!revising || resumeRepair) && prior?.patchSha256 && prior.upstream.id === taskRef.id && prior.upstream.sha256 === taskRef.sha256) {
    if (!prior.tasks.every((task, index) => task.id === tasks[index]?.id) || (prior.repair && prior.repair.completedIds.some(id => !repairIds.includes(id)))) throw new Error('The saved execution progress does not match the approved task sequence.')
    const { path, patch } = await store.readExecutionPatch(run, prior.attemptId, prior.patchSha256)
    if (patch.length) await tree.apply(path)
    restoredHash = prior.patchSha256
    completed = [...prior.tasks]
    repaired = resumeRepair ? [...prior.repair!.completedIds] : []
  } else if (revising) {
    if (!feedback?.executionResult || feedback.upstream?.id !== taskRef.id || feedback.upstream.sha256 !== taskRef.sha256) throw new Error('The repair patch no longer matches the approved tasks.')
    await store.readDocument(run, 'execution', feedback)
    const artifact = await store.readExecutionPatch(run, feedback.id, feedback.executionResult.patchSha256)
    if (artifact.patch.length) await tree.apply(artifact.path)
    restoredHash = feedback.executionResult.patchSha256
    completed = [...feedback.executionResult.tasks]
    if (completed.length !== tasks.length || completed.some((task, index) => task.id !== tasks[index]?.id)) throw new Error('The repair basis has an invalid task sequence.')
  }
  let snapshot = await tree.snapshot()
  if (restoredHash && deliveryPatchHash(snapshot.patch) !== restoredHash) throw new Error('The restored progress does not match the saved patch.')
  const allowed = async () => { signal.throwIfAborted(); await verifyUpstream(); signal.throwIfAborted() }
  // Persist only completed tasks and their cumulative patch; partial writes stay in the old isolated clone.
  async function persistProgress(currentTaskId?: string) {
    const patchSha256 = await store.writeExecutionPatch(run, id, snapshot.patch)
    checkpoint.progress = { attemptId: id, upstream: taskRef, tasks: completed, patchSha256, currentTaskId,
      repair: revising ? { basisId: feedback!.id, taskIds: repairIds, completedIds: repaired } : undefined }
    await store.saveCheckpoint(run)
    return patchSha256
  }
  await persistProgress()
  const acceptanceSuite = recipe ? await acceptanceSuiteFor(store, run, recipe) : undefined
  const testAllowed = recipe && (recipe.isolated || tasks.every(task => !task.verification.effects.length))
  let baseline: DeliveryExecutionResult['baseline']
  if (recipe && testAllowed) {
    checkpoint.activity = 'baseline'
    await store.saveCheckpoint(run)
    const baselineTree = new DeliveryExecutionWorktree(root, run.source, signal, 'baseline-tree')
    await baselineTree.prepare()
    baseline = await verifyDeliverySnapshot(baselineTree, recipe, run.source.commit, signal, acceptanceSuite)
    await baselineTree.verifyTrackedTree(run.source.commit)
  }
  checkpoint.activity = 'tasks'
  await store.saveCheckpoint(run)
  for (const task of revising ? tasks.filter(task => repairIds.includes(task.id) && !repaired.includes(task.id)) : tasks.slice(completed.length)) {
    await allowed()
    await persistProgress(task.id)
    const outcome = await agents.implementTask({ ...input.approved, task, completed,
      session: checkpoint.authorSessionId, previousReview: revising ? feedback?.review : undefined }, tools(tree, signal, task))
    await allowed()
    if (!outcome.completed) throw new Error(`${task.id}: ${outcome.summary}`)
    snapshot = await tree.snapshot(snapshot.tree)
    if (snapshot.incremental.some(file => !coversDeliveryPath(task, file))) throw new Error(`${task.id} changed files outside its approved scope.`)
    if (!revising && task.kind === 'change' && !snapshot.incremental.length) throw new Error(`${task.id} produced no actual change.`)
    const record = { id: task.id, summary: outcome.summary, files: [...new Set([...(revising ? completed.find(entry => entry.id === task.id)?.files ?? [] : []), ...snapshot.incremental])] }
    completed = revising ? completed.map(entry => entry.id === task.id ? record : entry) : [...completed, record]
    if (revising) repaired.push(task.id)
    await persistProgress()
  }
  await allowed()
  const patchSha256 = await persistProgress()
  let verification: DeliveryExecutionResult['verification']
  if (recipe && testAllowed) {
    checkpoint.activity = 'verification'
    await store.saveCheckpoint(run)
    const verificationTree = new DeliveryExecutionWorktree(root, run.source, signal, 'verification-tree')
    await verificationTree.prepare()
    if (snapshot.patch.length) await verificationTree.apply((await store.readExecutionPatch(run, id, patchSha256)).path)
    const testSnapshot = await verificationTree.snapshot()
    if (deliveryPatchHash(testSnapshot.patch) !== patchSha256) throw new Error('Independent test copy does not match the candidate patch.')
    verification = await verifyDeliverySnapshot(verificationTree, recipe, patchSha256, signal, acceptanceSuite)
    await verificationTree.verifyTrackedTree(testSnapshot.tree)
  } else if (recipe) {
    verification = { status: 'blocked', command: recipe.kind, snapshot: patchSha256, output: 'Confirm that tests with external effects use an isolated environment.' }
  }
  await allowed()
  const result: DeliveryExecutionResult = { baselineCommit: run.source.commit, patchSha256, files: snapshot.files, tasks: completed, recipe, baseline, verification }
  const sha256 = await store.writeDocument(run, 'execution', id, executionMarkdown(result, input.language))
  return { id, sha256, upstream: taskRef, evidence: [], openQuestions: [], executionResult: result } satisfies DeliveryCheckpointCandidate
}

export async function inspectDeliveryExecution(input: ExecuteDeliveryInput, candidate: DeliveryCheckpointCandidate, acceptanceIds: string[]) {
  const { store, run, signal, agents, checkpoint, verifyUpstream } = input
  const result = candidate.executionResult
  if (!result) throw new Error('The execution candidate has no patch or verification results.')
  const { patch } = await store.readExecutionPatch(run, candidate.id, result.patchSha256)
  const tree = new DeliveryExecutionWorktree(store.artifactDirectory(run, candidate.id), run.source, signal, 'author-tree')
  const verifyCandidate = async () => {
    await verifyUpstream()
    await tree.verifySource()
    await store.readDocument(run, 'execution', candidate)
    await store.readExecutionPatch(run, candidate.id, result.patchSha256)
    if (deliveryPatchHash((await tree.snapshot()).patch) !== result.patchSha256) throw new Error('The implementation changed after the patch was frozen.')
    signal.throwIfAborted()
  }
  await verifyCandidate()
  const review = await agents.reviewExecution({ ...input.approved, session: checkpoint.checkerSessionId, executionResult: result }, tools(tree, signal, undefined, patch), acceptanceIds)
  await verifyCandidate()
  if (review.verdict === 'pass') {
    const proven = result.verification?.status === 'passed' && result.verification.snapshot === result.patchSha256
      && review.verifiedAcceptanceIds.length === acceptanceIds.length
      && review.evidence.some(item => item.path === 'changes.patch' && item.blob === result.patchSha256)
    if (!proven) return { ...review, verdict: 'blocked' as const, summary: '', findings: [{ kind: 'blocked' as const,
      detail: 'Execution approval requires a successful project test at this patch, a real patch citation, and coverage of every approved acceptance ID.',
      resolution: 'Supply a supported project test and address uncovered acceptance criteria before retrying.' }] }
  }
  return review
}
