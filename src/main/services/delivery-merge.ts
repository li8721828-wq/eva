import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ComplexDeliveryRun, DeliveryMergeReceipt } from '../../shared/types/complex-delivery'
import { DeliveryExecutionWorktree, deliveryGitOptions, deliveryPatchHash, runDeliveryGit } from './delivery-execution-worktree'
import { applyDeliveryPatch, deliveryIntegrationError, deliveryTargetCommit } from './delivery-integration'

type DeliverySource = ComplexDeliveryRun['source']

async function projectGit(directory: string, signal: AbortSignal, ...args: string[]) {
  return (await runDeliveryGit(directory, args, signal, true)).toString('utf8').trim()
}

async function commitIdentity(directory: string, signal: AbortSignal): Promise<NodeJS.ProcessEnv> {
  const fields = await Promise.all(['AUTHOR', 'COMMITTER'].map(async role => {
    const ident = await projectGit(directory, signal, 'var', `GIT_${role}_IDENT`).catch(() => '')
    const parsed = /^(.*) <([^<>]+)> \d+ [+-]\d{4}$/.exec(ident)
    if (!parsed) throw new Error('Configure a Git name and email before merging this delivery.')
    return [[`GIT_${role}_NAME`, parsed[1]], [`GIT_${role}_EMAIL`, parsed[2]]]
  }))
  return Object.fromEntries(fields.flat())
}

export async function prepareDeliveryMerge(source: DeliverySource, pending: Omit<DeliveryMergeReceipt, 'mergeCommit' | 'tree'>,
  patch: Buffer, expectedTree: string | undefined, signal: AbortSignal): Promise<DeliveryMergeReceipt> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-delivery-merge-'))
  try {
    const tree = new DeliveryExecutionWorktree(root, { ...source, commit: pending.targetCommit }, signal, 'integration-tree')
    await tree.prepare(pending.branch)
    const applied = await applyDeliveryPatch(tree, root, patch)
    if (deliveryPatchHash(applied.patch) !== pending.appliedPatchSha256 || (expectedTree && applied.tree !== expectedTree)) {
      throw new Error('The merge tree differs from the successful pre-merge check. Run the check again.')
    }
    const identity = await commitIdentity(source.repositoryRoot, signal)
    const mergeCommit = (await runDeliveryGit(tree.directory, ['commit-tree', '--no-gpg-sign', applied.tree, '-p', pending.targetCommit,
      '-m', `Eva delivery ${pending.acceptanceId}`], signal, false, identity)).toString().trim()
    // Transfer the prepared commit locally before recording the intent. No branch or FETCH_HEAD is written.
    await runDeliveryGit(source.repositoryRoot, ['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
      '--no-auto-maintenance', '--', tree.directory, mergeCommit], signal, false, { GIT_ALLOW_PROTOCOL: 'file' })
    return { ...pending, mergeCommit, tree: applied.tree }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(error => {
      console.warn('Could not remove the temporary delivery merge copy:', deliveryIntegrationError(error))
    })
  }
}

async function checkedOutWorktree(source: DeliverySource, branch: string, signal: AbortSignal) {
  const ref = `branch refs/heads/${branch}`
  const records = await projectGit(source.repositoryRoot, signal, 'worktree', 'list', '--porcelain', '-z')
  const matches = records.split('\0\0').map(record => record.split('\0')).filter(fields => fields.includes(ref))
  if (matches.length > 1) throw new Error('The target branch is checked out in more than one worktree.')
  return matches[0]?.[0].slice('worktree '.length)
}

async function withRefTransaction(directory: string, ref: string, receipt: DeliveryMergeReceipt,
  signal: AbortSignal, prepareWorktree: () => Promise<void>) {
  const git = deliveryGitOptions(directory, ['update-ref', '-m', 'Eva complex delivery', '--stdin'], true)
  const process = spawn('git', git.args, { env: git.env, windowsHide: true, signal })
  let output = ''
  let error = ''
  let prepared: () => void
  const ready = new Promise<void>(resolve => { prepared = resolve })
  process.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk
    if (output.includes('prepare: ok')) prepared()
  })
  process.stderr.setEncoding('utf8').on('data', (chunk: string) => { error += chunk })
  process.stdin.on('error', () => undefined)
  const finished = new Promise<boolean>(resolve => {
    process.on('error', cause => { error ||= cause.message })
    process.once('close', code => resolve(code === 0))
  })
  try {
    process.stdin.write(`start\nupdate ${ref} ${receipt.mergeCommit} ${receipt.targetCommit}\nprepare\n`)
    if (!await Promise.race([ready.then(() => true), finished.then(() => false)])) {
      throw new Error(error.trim() || 'Git could not lock the approved target commit.')
    }
    await prepareWorktree()
    signal.throwIfAborted()
    process.stdin.end('commit\n')
    if (!await finished || !output.includes('commit: ok')) throw new Error(error.trim() || 'Git did not confirm the branch update.')
  } finally {
    if (!process.stdin.destroyed && !process.stdin.writableEnded) process.stdin.end('abort\n')
    await finished
  }
}

export async function deliveryMergeReached(source: DeliverySource, receipt: DeliveryMergeReceipt, signal: AbortSignal) {
  try {
    const live = await deliveryTargetCommit(source, receipt.branch, signal)
    if (live === receipt.mergeCommit) return true
    if (live === receipt.targetCommit) return false
    await runDeliveryGit(source.repositoryRoot, ['merge-base', '--is-ancestor', receipt.mergeCommit, live], signal)
    return true
  } catch {
    return false
  }
}

export async function publishDeliveryMerge(source: DeliverySource, receipt: DeliveryMergeReceipt, recovery: boolean, signal: AbortSignal) {
  if (![receipt.mergeCommit, receipt.targetCommit, receipt.tree].every(value => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))) {
    throw new Error('The prepared merge contains an invalid Git object.')
  }
  const commit = await projectGit(source.repositoryRoot, signal, 'show', '-s', '--format=%T%n%P', receipt.mergeCommit, '--')
  if (commit.replace(/\r/g, '') !== `${receipt.tree}\n${receipt.targetCommit}`) throw new Error('The prepared merge no longer matches its tree and parent.')
  const ref = `refs/heads/${receipt.branch}`
  const checkout = await checkedOutWorktree(source, receipt.branch, signal)
  const directory = checkout ?? source.repositoryRoot
  await withRefTransaction(directory, checkout ? 'HEAD' : ref, receipt, signal, async () => {
    if (await checkedOutWorktree(source, receipt.branch, signal) !== checkout) throw new Error('The target branch checkout changed. Retry the merge.')
    if (!checkout) return
    if (await projectGit(checkout, signal, 'symbolic-ref', '--quiet', 'HEAD') !== ref) throw new Error('The target worktree changed branches.')
    const gitDir = await projectGit(checkout, signal, 'rev-parse', '--absolute-git-dir')
    const activeOperation = await Promise.all(['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START']
      .map(name => fs.stat(path.join(gitDir, name)).then(() => true, error => {
        if (error.code === 'ENOENT') return false
        throw error
      })))
    if (activeOperation.some(Boolean)) throw new Error('Complete the Git operation in the target worktree before merging this delivery.')

    const changed = await projectGit(checkout, signal, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none')
    if (changed) {
      if (recovery && await projectGit(checkout, signal, 'write-tree') === receipt.tree) {
        await projectGit(checkout, signal, 'diff-files', '--quiet', '--ignore-submodules=none', '--')
        return
      }
      throw new Error('The target worktree has uncommitted changes. Commit or move them before retrying.')
    }
    await projectGit(checkout, signal, 'read-tree', '-m', '-u', '--no-recurse-submodules', receipt.targetCommit, receipt.mergeCommit)
  })
}
