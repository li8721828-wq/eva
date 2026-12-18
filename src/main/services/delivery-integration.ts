import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ComplexDeliveryRun, DeliveryExecutionResult, DeliveryIntegrationCheck, DeliveryVerificationRecipe } from '../../shared/types/complex-delivery'
import { DeliveryExecutionWorktree, deliveryPatchHash } from './delivery-execution-worktree'
import { verifyDeliverySnapshot } from './delivery-verification'
import { redactSensitiveText } from './memory-sanitizer'
import type { ContractPublication, DeliveryAcceptanceSuite } from '../../shared/types/delivery-contract'

export function deliveryIntegrationError(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : 'The integration check could not complete.', 800)
}

export async function deliveryTargetCommit(source: ComplexDeliveryRun['source'], branch: string, signal: AbortSignal) {
  const target = new DeliveryExecutionWorktree(os.tmpdir(), source, signal, 'integration-tree')
  return target.targetCommit(branch)
}

export async function applyDeliveryPatch(tree: DeliveryExecutionWorktree, root: string, patch: Buffer) {
  if (patch.length) {
    const patchPath = path.join(root, 'accepted.patch')
    await fs.writeFile(patchPath, patch, { flag: 'wx' })
    await tree.apply(patchPath)
  }
  return tree.snapshot()
}

export async function checkDeliveryIntegration(source: ComplexDeliveryRun['source'], record: DeliveryIntegrationCheck,
  execution: DeliveryExecutionResult, patch: Buffer, recipe: DeliveryVerificationRecipe, signal: AbortSignal,
  formal?: (tree: DeliveryExecutionWorktree, treeHash: string, targetCommit: string) => Promise<NonNullable<DeliveryIntegrationCheck['formalReport']>>,
  acceptanceSuite?: ContractPublication<DeliveryAcceptanceSuite>): Promise<DeliveryIntegrationCheck> {
  const { branch } = record
  const targetCommit = await deliveryTargetCommit(source, branch, signal)
  record = { ...record, targetCommit }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-delivery-integration-'))
  try {
    const tree = new DeliveryExecutionWorktree(root, { ...source, commit: targetCommit }, signal, 'integration-tree')
    await tree.prepare(branch)
    let applied: Awaited<ReturnType<typeof applyDeliveryPatch>>
    try {
      applied = await applyDeliveryPatch(tree, root, patch)
    } catch (error) {
      signal.throwIfAborted()
      await tree.verifySource(branch)
      return { ...record, status: 'conflict', error: deliveryIntegrationError(error) }
    }
    const appliedPatchSha256 = deliveryPatchHash(applied.patch)
    if (applied.files.length !== execution.files.length || applied.files.some(file => !execution.files.includes(file))
      || (targetCommit === source.commit && appliedPatchSha256 !== execution.patchSha256)) {
      return { ...record, status: 'blocked', error: 'The trial application did not reproduce the reviewed change set.' }
    }
    record = { ...record, appliedPatchSha256, appliedTree: applied.tree }
    const verification = await verifyDeliverySnapshot(tree, recipe, appliedPatchSha256, signal, acceptanceSuite)
    const formalReport = formal && verification.status === 'passed' ? await formal(tree, applied.tree, targetCommit) : undefined
    if (formalReport?.status === 'blocked') return { ...record, verification, formalReport, status: 'blocked', error: formalReport.error || 'Final-tree formal verification did not satisfy the required properties.' }
    if (formalReport) record = { ...record, formalReport, formalSha256: formalReport.sha256 }
    await tree.verifyTrackedTree(applied.tree)
    if (await deliveryTargetCommit(source, branch, signal).catch(() => undefined) !== targetCommit) {
      signal.throwIfAborted()
      return { ...record, status: 'stale' }
    }
    return { ...record, status: verification.status, verification }
  } catch (error) {
    return { ...record, status: 'blocked', error: deliveryIntegrationError(error) }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(error => {
      console.warn('Could not remove the temporary delivery integration copy:', deliveryIntegrationError(error))
    })
  }
}
