import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import type { DeliveryBusinessDsl, DeliveryFormalReport, FormalTransitionProperty } from '../../shared/types/delivery-contract'
import type { ComplexDeliveryRun } from '../../shared/types/complex-delivery'
import type { ComplexDeliveryStore } from '../storage/complex-delivery-store'
import { DeliveryExecutionWorktree, deliveryPatchHash } from './delivery-execution-worktree'
import { contractBasis } from './delivery-contract-store'
import { contractHash } from './delivery-contract-schema'
import { writeJsonAtomicAsync } from '../storage/atomic-file'
import { bundledLeanDirectory, inspectBundledLean, runBundledLean } from './delivery-lean-toolchain'
import { REDUCER_ADAPTER, reducerCorrespondence } from './delivery-reducer-interpreter'
import { verifyFormalIntegration } from './delivery-formal-integration'
import { assertAcceptanceEvidence } from './delivery-acceptance-suite'

export function formalOutcome(run: ComplexDeliveryRun, dsl: DeliveryBusinessDsl, properties: DeliveryFormalReport['properties']) {
  const policies = run.contract?.requirement?.data.verificationPolicy ?? [...new Set(dsl.formalProperties.flatMap(property => property.acceptanceIds))].map(acceptanceId => ({
    acceptanceId, formal: dsl.formalProperties.some(property => property.required && property.acceptanceIds.includes(acceptanceId)) ? 'required' as const : 'optional' as const,
  }))
  const obligations: NonNullable<DeliveryFormalReport['obligations']> = policies.map(policy => {
    const associated = dsl.formalProperties.filter(property => property.acceptanceIds.includes(policy.acceptanceId))
    return { acceptanceId: policy.acceptanceId, policy: policy.formal, status: policy.formal === 'not-applicable' ? 'not-applicable'
      : associated.length && associated.every(property => properties.find(item => item.id === property.id)?.status === 'proved') ? 'proved' : 'unproved' }
  })
  const status: DeliveryFormalReport['status'] = properties.some(item => item.status === 'refuted') || obligations.some(item => item.policy === 'required' && item.status !== 'proved') ? 'blocked'
    : obligations.some(item => item.status === 'unproved') ? 'partial' : obligations.every(item => item.status === 'not-applicable') ? 'not-required' : 'satisfied'
  return { status, obligations }
}

export function transitionLean(property: FormalTransitionProperty): string {
  const s = (state: string) => `S.s${property.states.indexOf(state)}`
  const e = (event: string) => `E.e${property.events.indexOf(event)}`
  return `inductive S where\n${property.states.map((_, i) => ` | s${i}`).join('\n')}\n deriving DecidableEq\ninductive E where\n${property.events.map((_, i) => ` | e${i}`).join('\n')}\n deriving DecidableEq\ndef step : S → E → S\n${property.transitions.map(row => ` | ${s(row.state)}, ${e(row.event)} => ${s(row.next)}`).join('\n')}\ndef acts : S → E → Bool\n${property.transitions.map(row => ` | ${s(row.state)}, ${e(row.event)} => ${row.actions.length ? 'true' : 'false'}`).join('\n')}\ntheorem terminal_step (e : E) : step ${s(property.terminal)} e = ${s(property.terminal)} := by\n cases e <;> decide\ntheorem terminal_no_actions (e : E) : acts ${s(property.terminal)} e = false := by\n cases e <;> decide\ndef run (s : S) : List E → S\n | [] => s\n | e :: es => run (step s e) es\ntheorem terminal_run (es : List E) : run ${s(property.terminal)} es = ${s(property.terminal)} := by\n induction es with\n | nil => rfl\n | cons e es ih =>\n   exact Eq.trans (congrArg (fun s => run s es) (terminal_step e)) ih\n#print axioms terminal_step\n#print axioms terminal_no_actions\n#print axioms terminal_run\n`
}

export async function runDeliveryFormal(store: ComplexDeliveryStore, run: ComplexDeliveryRun, dsl: DeliveryBusinessDsl,
  signal: AbortSignal, integrated?: { tree: DeliveryExecutionWorktree; treeHash: string; targetCommit: string }): Promise<DeliveryFormalReport> {
  signal.throwIfAborted()
  const subject = integrated ? { tree: integrated.treeHash, targetCommit: integrated.targetCommit } : undefined
  const basisSha256 = contractBasis(run, 'formal', subject), id = randomUUID()
  const makeReport = async (body: Omit<DeliveryFormalReport, 'id' | 'sha256' | 'basisSha256'>) => {
    signal.throwIfAborted()
    const payload = { id, basisSha256, ...body }
    const report = { ...payload, sha256: contractHash(payload) }
    await writeJsonAtomicAsync(path.join(store.artifactDirectory(run, id), 'formal.json'), payload)
    return report
  }
  if (run.contract?.version === 2) {
    const result = run.execution?.candidates.at(-1)?.executionResult
    if (!run.contract.requirement?.data.verificationPolicy || !result?.verification || !result.recipe) return makeReport({ status: 'blocked', properties: [], error: '缺少已确认验证策略或逐项验收测试结果。' })
    await assertAcceptanceEvidence(store, run, result.verification, result.recipe, result.patchSha256)
  }
  if (!dsl.formalProperties.length) return makeReport({ ...formalOutcome(run, dsl, []), properties: [], error: dsl.noFormalPropertiesReason })
  const candidate = run.execution?.candidates.at(-1), result = candidate?.executionResult
  if (!candidate || !result) return makeReport({ status: 'blocked', properties: [], error: 'A frozen implementation is required for formal verification.' })
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-formal-'))
  let environment: string | undefined
  try {
    const toolchain = await inspectBundledLean(await bundledLeanDirectory(), signal)
    environment = toolchain.identity
    const tree = integrated?.tree ?? new DeliveryExecutionWorktree(scratch, run.source, signal, 'verification-tree')
    if (!integrated) {
      await tree.prepare()
      const artifact = await store.readExecutionPatch(run, candidate.id, result.patchSha256)
      if (artifact.patch.length) await tree.apply(artifact.path)
      if (deliveryPatchHash((await tree.snapshot()).patch) !== result.patchSha256) throw new Error('Formal verification snapshot does not match the reviewed patch.')
    }
    const before = (await tree.snapshot()).tree
    if (integrated && before !== integrated.treeHash) throw new Error('Formal verification integration tree changed.')
    const directory = store.artifactDirectory(run, id), inputDir = path.join(directory, 'formal-input'), work = path.join(scratch, 'proof')
    await fs.mkdir(inputDir, { recursive: true }); await fs.mkdir(work)
    const inputs = [], models = [], receipts = []
    const properties: DeliveryFormalReport['properties'] = []
    const integration: NonNullable<DeliveryFormalReport['integration']> = []
    for (const [index, property] of dsl.formalProperties.entries()) {
      signal.throwIfAborted()
      if (!/\.(?:ts|js|mjs)$/.test(property.target.path)) throw new Error('The pure reducer adapter supports only TypeScript/JavaScript modules.')
      const filename = await tree.filePath(property.target.path), stat = await fs.stat(filename)
      if (!stat.isFile() || stat.size > 128 * 1024) throw new Error('The formal target must be a small UTF-8 source module.')
      const source = await fs.readFile(filename, 'utf8'), model = transitionLean(property)
      inputs.push({ property, source }); models.push(model)
      await fs.writeFile(path.join(inputDir, `Model${index}.lean`), model)
      try {
        const correspondence = reducerCorrespondence(source, property)
        receipts.push({ id: property.id, correspondence })
        if (correspondence.status === 'refuted') { properties.push({ id: property.id, status: 'refuted', detail: correspondence.detail.slice(0, 4000) }); continue }
        if (property.transitions.some(row => row.state === property.terminal && (row.next !== property.terminal || row.actions.length))) {
          properties.push({ id: property.id, status: 'refuted', detail: 'The model and source violate terminal absorption/no-actions.' }); continue
        }
        await fs.writeFile(path.join(work, `Model${index}.lean`), model)
        const proof = await runBundledLean(toolchain, work, `Model${index}`, signal)
        receipts.push({ id: property.id, proof })
        const connection = await verifyFormalIntegration(store, run, tree, property, signal)
        if (connection) integration.push(connection)
        properties.push({ id: property.id, status: 'proved', detail: `Lean kernel proof and replay passed. ${correspondence.detail} Scope: declared pure reducer domain; caller reachability and external effects are not covered.` })
      } catch (error) {
        signal.throwIfAborted()
        properties.push({ id: property.id, status: 'inconclusive', detail: (error instanceof Error ? error.message : String(error)).slice(0, 4000) })
      }
    }
    await tree.verifyTrackedTree(before)
    const receipt = { adapter: REDUCER_ADAPTER, toolchain: { identity: environment, manifestSha256: toolchain.manifestSha256 }, properties, receipts, integration }
    await writeJsonAtomicAsync(path.join(inputDir, 'input.json'), inputs)
    await writeJsonAtomicAsync(path.join(directory, 'runner-receipt.json'), receipt)
    const artifactsSha256 = contractHash({ receipt, inputs, models, adapter: REDUCER_ADAPTER })
    const outcome = formalOutcome(run, dsl, properties)
    return makeReport({ ...outcome, environment, artifactsSha256, properties, integration,
      ...(outcome.status === 'satisfied' ? {} : { error: outcome.status === 'partial' ? '可选性质尚未全部证明；人工验收必须明确知晓未证明项。' : '形式化验证未通过，请查看各项结果。' }) })
  } catch (error) {
    signal.throwIfAborted()
    return makeReport({ status: 'blocked', environment, properties: [], error: error instanceof Error ? error.message.slice(0, 1600) : 'Formal verification could not finish.' })
  } finally {
    // The trusted Lean process wrapper awaits close after cancellation/timeout;
    // no generated project program is spawned.
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function assertFormalEvidence(store: ComplexDeliveryStore, run: ComplexDeliveryRun,
  report?: DeliveryFormalReport, subject?: { tree: string; targetCommit: string }): Promise<string | undefined> {
  if (!run.contract) return undefined
  const ref = report ?? run.contract.formal
  if (!ref || ref.basisSha256 !== contractBasis(run, 'formal', subject) || !['satisfied', 'partial', 'not-required'].includes(ref.status)) throw new Error('当前补丁的形式化验证尚未完成、受阻或已经过期。请在流程中处理。')
  const { sha256: _hash, ...payload } = ref
  const data = JSON.parse(await fs.readFile(path.join(store.artifactDirectory(run, ref.id), 'formal.json'), 'utf8'))
  if (contractHash(data) !== ref.sha256 || contractHash(payload) !== ref.sha256) throw new Error('The formal report was changed.')
  const declared = run.contract.dsl!.data.formalProperties
  const expected = formalOutcome(run, run.contract.dsl!.data, ref.properties)
  if (ref.status !== expected.status || contractHash(ref.obligations ?? []) !== contractHash(expected.obligations)) throw new Error('形式化结果与已确认验证策略不一致。')
  if (declared.length) {
    if (!ref.artifactsSha256) throw new Error('Formal proof artifacts are missing.')
    const directory = store.artifactDirectory(run, ref.id)
    const receipt = JSON.parse(await fs.readFile(path.join(directory, 'runner-receipt.json'), 'utf8'))
    const inputs = JSON.parse(await fs.readFile(path.join(directory, 'formal-input', 'input.json'), 'utf8'))
    const models = await Promise.all(declared.map((_, index) => fs.readFile(path.join(directory, 'formal-input', `Model${index}.lean`), 'utf8')))
    if (contractHash({ receipt, inputs, models, adapter: REDUCER_ADAPTER }) !== ref.artifactsSha256
      || receipt.adapter !== REDUCER_ADAPTER || models.some((model, index) => model !== transitionLean(declared[index]))) throw new Error('Formal source, proof or runner evidence was modified.')
    if (receipt.properties.length !== declared.length || receipt.properties.some((item: DeliveryFormalReport['properties'][number], index: number) => item.id !== declared[index].id
      || item.status === 'refuted' || (declared[index].required && item.status !== 'proved'))) throw new Error('Required formal properties have not been proved.')
    if (run.contract.version === 2 && declared.some(property => ref.properties.find(item => item.id === property.id)?.status === 'proved'
      && !receipt.integration?.some((item: NonNullable<DeliveryFormalReport['integration']>[number]) => item.propertyId === property.id && item.tests.length === property.acceptanceIds.length
        && property.acceptanceIds.every(id => item.tests.some(test => test.acceptanceId === id && test.status === 'mutation-detected' && test.suiteSha256 === run.contract!.acceptanceSuite?.sha256))))) throw new Error('已证明函数缺少真实业务接入证据。')
  }
  return ref.sha256
}
