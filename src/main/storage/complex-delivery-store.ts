import { execFile } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import { promisify } from 'util'
import { validate as isUuid } from 'uuid'
import { COMPLEX_DELIVERY_REQUIREMENT_LIMIT, COMPLEX_DELIVERY_STATUSES, COMPLEX_DELIVERY_TITLE_LIMIT } from '../../shared/types/complex-delivery'
import type { ComplexDeliveryRun, ComplexDeliverySummary, CreateComplexDeliveryInput, DeliveryCheckpoint, DeliveryDocumentRef, RunDeliveryAnalysisInput } from '../../shared/types/complex-delivery'
import { ImplementationWorktree } from '../services/implementation-worktree'
import { writeFileAtomicAsync, writeJsonAtomicAsync, writeTextAtomicAsync } from './atomic-file'
import { DeliveryHistoryStore } from './delivery-history-store'
import { deliveryIntakeHash, materialDigest, materialListDigest, type DeliveryMaterialInput, type DeliveryMaterialAccess } from '../services/delivery-material-types'
import { validateNormalizedRequirement, validateSpecification, validateBusinessDsl } from '../services/delivery-contract-schema'
import { validateAcceptanceSuite } from '../services/delivery-acceptance-suite'

const execFileAsync = promisify(execFile)

function assertId(id: string): void {
  if (!isUuid(id)) {
    throw new Error('Invalid complex delivery identifier.')
  }
}

interface DeliveryScope {
  workspaceId: string
  sourceConversationId: string
  projectPath: string
  workingPath: string
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

async function git(directory: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['--no-optional-locks', '-C', directory, ...args], { windowsHide: true, timeout: 8_000 })
  return stdout.trimEnd()
}

async function captureSource(projectPath: string, workingPath: string): Promise<ComplexDeliveryRun['source']> {
  const workingDirectory = await fs.realpath(workingPath).catch(() => { throw new Error('The project working directory could not be opened.') })
  let repositoryRoot: string
  try {
    repositoryRoot = await fs.realpath(await git(workingDirectory, ['rev-parse', '--show-toplevel']))
    const commonDir = async (directory: string) => fs.realpath(await git(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
    if (workingPath !== projectPath && await commonDir(workingDirectory) !== await commonDir(projectPath)) {
      throw new Error('The selected worktree belongs to another repository.')
    }
  } catch {
    throw new Error('Select a readable Git repository or a worktree belonging to this project.')
  }
  const commit = await git(workingDirectory, ['rev-parse', '--verify', 'HEAD^{commit}'])
    .catch(() => { throw new Error('The Git repository needs a readable initial commit.') })
  const branch = await git(workingDirectory, ['branch', '--show-current'])
  return { repositoryRoot, workingDirectory, commit, branch: branch || null }
}

export class ComplexDeliveryStore {
  private readonly pending = new Map<string, Promise<ComplexDeliveryRun>>()

  constructor(private readonly userDataPath: string, private readonly options: { legacyFixtures?: boolean } = {}) {}

  private snapshotManager() {
    return new ImplementationWorktree(path.join(this.userDataPath, 'complex-delivery-baselines'))
  }

  private async preflight(source: ComplexDeliveryRun['source']) {
    const status = await git(source.repositoryRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ':(glob,exclude)**/.eva/RMSD/**', ':(glob,exclude)**/.eva/implementation/**'])
    const records = status.split('\0').filter(Boolean)
    const files: Array<{ path: string; status: string }> = []
    for (let i = 0; i < records.length; i++) {
      const record = records[i]
      files.push({ status: record.slice(0, 2), path: record.slice(3) })
      if (/[RC]/.test(record.slice(0, 2))) i++
    }
    let snapshotError: string | undefined
    const fingerprint = await this.snapshotManager().sourceFingerprint(source.workingDirectory).catch(error => {
      snapshotError = (error instanceof Error ? error.message : 'Workspace snapshot is unavailable.').slice(0, 400)
      return createHash('sha256').update(source.commit + status).digest('hex')
    })
    return { fingerprint, files, capturedAt: Date.now(), snapshotError }
  }

  async confirmSource(run: ComplexDeliveryRun, choice?: RunDeliveryAnalysisInput['sourceChoice']): Promise<boolean> {
    if (run.source.confirmed || !run.source.preflight) {
      if (choice) throw new Error('The source baseline has already been selected.')
      return true
    }
    if (run.analysis?.candidates.length || run.status !== 'awaiting-analysis') throw new Error('The source baseline cannot change after analysis starts.')
    const current = await captureSource(run.source.workingDirectory, run.source.workingDirectory)
    const preview = await this.preflight(current)
    const changed = current.commit !== run.source.commit || current.branch !== run.source.branch || preview.fingerprint !== run.source.preflight.fingerprint
    if (changed || choice?.mode === 'refresh') {
      run.source = { ...current, preflight: preview }
      await this.saveCheckpoint(run)
      if (choice?.mode === 'refresh') return false
      throw new Error('代码已变化，已刷新基线预览。请重新选择后继续。')
    }
    if (!choice && !preview.files.length) {
      run.source.confirmed = 'commit'
    } else {
      if (!choice || choice.fingerprint !== preview.fingerprint || !['commit', 'worktree'].includes(choice.mode)) {
        throw new Error('存在未提交改动，请在右侧流程中选择代码基线。')
      }
      if (choice.mode === 'worktree') {
        if (preview.snapshotError) throw new Error(preview.snapshotError)
        const snapshot = await this.snapshotManager().create(run.source.workingDirectory, randomUUID(), preview.fingerprint)
        run.source.snapshot = { repositoryRoot: snapshot.directory, originalCommit: run.source.commit }
        run.source.commit = snapshot.baselineCommit
      }
      run.source.confirmed = choice.mode as 'commit' | 'worktree'
    }
    await this.saveCheckpoint(run)
    return true
  }

  private directory(workspaceId: string): string {
    assertId(workspaceId)
    return path.join(this.userDataPath, 'complex-deliveries', workspaceId.toLowerCase())
  }

  async get(workspaceId: string, id: string): Promise<ComplexDeliveryRun | null> {
    assertId(id)
    const file = path.join(this.directory(workspaceId), `${id.toLowerCase()}.json`)
    try {
      const run = JSON.parse(await fs.readFile(file, 'utf8')) as ComplexDeliveryRun
      if (run.workspaceId !== workspaceId || run.id !== id.toLowerCase() || !COMPLEX_DELIVERY_STATUSES.includes(run.status)) {
        throw new Error('The complex delivery record could not be verified.')
      }
      if (run.contract !== undefined) {
        const contract = run.contract
        if (!contract || ![1, 2].includes(contract.version) || !['normalization', 'specification', 'dsl', 'acceptance-tests', 'formal'].includes(contract.phase)
          || !['pending', 'running', 'awaiting-answers', 'awaiting-confirmation', 'completed', 'blocked', 'failed', 'stopped', 'interrupted'].includes(contract.state)
          || !Array.isArray(contract.answers) || contract.answers.length > 1000) throw new Error('Unknown or invalid delivery contract protocol.')
        for (const answer of contract.answers) {
          if (!answer || !isUuid(answer.id) || typeof answer.text !== 'string' || answer.text.length > 12000 || typeof answer.questionId !== 'string'
            || !answer.candidate || !isUuid(answer.candidate.id) || !/^[a-f0-9]{64}$/.test(answer.candidate.sha256)) throw new Error('Invalid saved requirement answer.')
        }
        for (const ref of [contract.requirement, contract.specification, contract.dsl, contract.acceptanceSuite]) {
          if (ref && (!isUuid(ref.id) || !/^[a-f0-9]{64}$/.test(ref.sha256) || !/^[a-f0-9]{64}$/.test(ref.basisSha256)
            || !ref.review || !['pass', 'revise', 'decision', 'blocked'].includes(ref.review.verdict) || typeof ref.review.summary !== 'string')) throw new Error('Invalid contract publication index.')
          if (ref?.answerIds && (!Array.isArray(ref.answerIds) || ref.answerIds.length > 1000 || ref.answerIds.some(id => !contract.answers.some(answer => answer.id === id)))) throw new Error('Invalid contract answer provenance.')
        }
        if (contract.confirmedRequirement && (!isUuid(contract.confirmedRequirement.id) || !/^[a-f0-9]{64}$/.test(contract.confirmedRequirement.sha256))) throw new Error('Invalid confirmed requirement reference.')
        if (contract.formal && (!isUuid(contract.formal.id) || !/^[a-f0-9]{64}$/.test(contract.formal.sha256)
          || !/^[a-f0-9]{64}$/.test(contract.formal.basisSha256) || !['satisfied', 'partial', 'blocked', 'not-required'].includes(contract.formal.status)
          || !Array.isArray(contract.formal.properties) || contract.formal.properties.length > 10
          || contract.formal.properties.some(item => !item || typeof item.id !== 'string' || !['proved', 'refuted', 'unsupported', 'inconclusive'].includes(item.status) || typeof item.detail !== 'string' || item.detail.length > 4000))) throw new Error('Invalid formal verification index.')
        if (contract.requirement) {
          const materialMetadata: DeliveryMaterialAccess = { manifest: run.materials ?? [], images: [], read: async () => { throw new Error('Metadata validation cannot read material contents.') } }
          validateNormalizedRequirement(contract.requirement.data, run.requirement, materialMetadata, contract.answers, undefined, { version: contract.version })
          if (contract.specification) {
            validateSpecification(contract.specification.data, contract.requirement.data)
            if (contract.dsl) validateBusinessDsl(contract.dsl.data, contract.specification.data, contract.requirement.data)
          } else if (contract.dsl) throw new Error('A saved DSL requires a specification.')
        } else if (contract.specification || contract.dsl || contract.confirmedRequirement) throw new Error('A saved contract requires a normalized requirement.')
        if (contract.acceptanceSuite) {
          if (!contract.requirement || !contract.dsl) throw new Error('验收测试缺少完整上游契约。')
          validateAcceptanceSuite(contract.acceptanceSuite.data, contract.acceptanceSuite.data.recipe, contract.requirement.data, contract.dsl.data)
        }
      }
      return run
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
  }

  async saveCheckpoint(run: ComplexDeliveryRun): Promise<void> {
    assertId(run.id)
    await writeJsonAtomicAsync(path.join(this.directory(run.workspaceId), `${run.id}.json`), run)
  }

  artifactDirectory(run: ComplexDeliveryRun, candidateId: string): string {
    assertId(run.id)
    assertId(candidateId)
    return path.join(this.directory(run.workspaceId), run.id, candidateId)
  }

  sectionDirectory(run: ComplexDeliveryRun): string {
    assertId(run.id)
    return path.join(this.directory(run.workspaceId), run.id, 'sections')
  }

  history(run: ComplexDeliveryRun): DeliveryHistoryStore {
    assertId(run.id)
    return new DeliveryHistoryStore(path.join(this.directory(run.workspaceId), run.id, 'history'))
  }

  private materialPath(run: ComplexDeliveryRun, id: string): string {
    assertId(id)
    return path.join(this.directory(run.workspaceId), run.id, 'materials', `${id}.bin`)
  }

  async materials(run: ComplexDeliveryRun): Promise<DeliveryMaterialAccess | undefined> {
    if (materialListDigest(run.materials ?? []) !== run.intakeSha256) throw new Error('需求材料清单与登记摘要不符，请重新分析。')
    if (!run.materials?.length) return undefined
    const read = async (id: string) => {
      const material = run.materials!.find(item => item.id === id)
      if (!material) throw new Error('Unknown delivery material.')
      const data = await fs.readFile(this.materialPath(run, id))
      if (materialDigest(data) !== material.sha256) throw new Error('需求材料快照已损坏，请创建新流程。')
      return data
    }
    const inline = run.materials.reduce((total, item) => total + (item.characters ?? 0), 0) <= 12_000
    const manifest: DeliveryMaterialAccess['manifest'] = []
    const images: DeliveryMaterialAccess['images'] = []
    for (const item of run.materials) {
      const data = await read(item.id)
      if (item.kind === 'image') images.push({ name: item.name, dataUrl: `data:${item.mediaType};base64,${data.toString('base64')}`, mediaType: item.mediaType! })
      manifest.push({ ...item, ...(inline && item.kind !== 'image' ? { text: data.toString('utf8') } : {}) })
    }
    return { manifest, images, read: async id => (await read(id)).toString('utf8') }
  }

  private documentPath(run: ComplexDeliveryRun, stage: DeliveryCheckpoint, candidateId: string): string {
    return path.join(this.artifactDirectory(run, candidateId), `${stage}.md`)
  }

  async writeExecutionPatch(run: ComplexDeliveryRun, id: string, patch: Buffer): Promise<string> {
    const sha256 = createHash('sha256').update(patch).digest('hex')
    await writeFileAtomicAsync(path.join(this.artifactDirectory(run, id), `changes-${sha256}.patch`), patch)
    return sha256
  }

  async readExecutionPatch(run: ComplexDeliveryRun, id: string, sha256: string): Promise<{ path: string; patch: Buffer }> {
    if (!/^[a-f\d]{64}$/.test(sha256)) throw new Error('Invalid patch digest.')
    const target = path.join(this.artifactDirectory(run, id), `changes-${sha256}.patch`)
    const patch = await fs.readFile(target)
    if (createHash('sha256').update(patch).digest('hex') !== sha256) throw new Error('The execution patch no longer matches its digest.')
    return { path: target, patch }
  }

  async writeDocument(run: ComplexDeliveryRun, stage: DeliveryCheckpoint, id: string, markdown: string): Promise<string> {
    await writeTextAtomicAsync(this.documentPath(run, stage, id), markdown)
    return createHash('sha256').update(markdown).digest('hex')
  }

  async readDocument(run: ComplexDeliveryRun, stage: DeliveryCheckpoint, candidate: DeliveryDocumentRef): Promise<string> {
    const markdown = await fs.readFile(this.documentPath(run, stage, candidate.id), 'utf8')
    if (createHash('sha256').update(markdown).digest('hex') !== candidate.sha256) {
      throw new Error(`The ${stage}.md document no longer matches its recorded version.`)
    }
    return markdown
  }

  async list(workspaceId: string, conversationId?: string): Promise<ComplexDeliverySummary[]> {
    const files = await fs.readdir(this.directory(workspaceId), { withFileTypes: true }).catch(error => {
      if (isMissing(error)) return []
      throw error
    })
    const summaries: ComplexDeliverySummary[] = []
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue
      const run = await this.get(workspaceId, file.name.slice(0, -5))
      if (run && (!conversationId || run.sourceConversationId === conversationId)) summaries.push({ id: run.id, title: run.title, createdAt: run.createdAt, status: run.status,
        ...(run.mergeRecord?.mergedAt ? { merged: true } : {}) })
    }
    return summaries.sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id))
  }

  async create(
    scope: DeliveryScope,
    input: CreateComplexDeliveryInput,
    materials: DeliveryMaterialInput[] = [],
  ): Promise<ComplexDeliveryRun> {
    if (!input || typeof input.title !== 'string' || typeof input.requirement !== 'string') throw new Error('Provide a title and requirement.')
    assertId(input.requestId)
    const id = input.requestId.toLowerCase()
    const title = input.title.trim()
    const requirement = input.requirement
    if (!title || !requirement.trim() || title.length > COMPLEX_DELIVERY_TITLE_LIMIT || requirement.length > COMPLEX_DELIVERY_REQUIREMENT_LIMIT) {
      throw new Error(`Provide a title of up to ${COMPLEX_DELIVERY_TITLE_LIMIT} characters and a requirement of up to ${COMPLEX_DELIVERY_REQUIREMENT_LIMIT} characters.`)
    }
    const { workspaceId, sourceConversationId } = scope
    const key = path.join(this.directory(workspaceId), id)
    let pending = this.pending.get(key)
    if (!pending) {
      pending = this.persist(scope, id, title, requirement, materials).finally(() => { this.pending.delete(key) })
      this.pending.set(key, pending)
    }
    const run = await pending
    if (run.title !== title || run.requirement !== requirement || run.sourceConversationId !== sourceConversationId || run.intakeSha256 !== deliveryIntakeHash(materials)) {
      throw new Error('This request identifier already belongs to another delivery submission.')
    }
    return run
  }

  private async persist(
    scope: DeliveryScope,
    id: string,
    title: string,
    requirement: string,
    materials: DeliveryMaterialInput[],
  ): Promise<ComplexDeliveryRun> {
    const { workspaceId, sourceConversationId, projectPath, workingPath } = scope
    const prior = await this.get(workspaceId, id)
    if (prior) return prior
    const source = await captureSource(projectPath, workingPath)
    source.preflight = await this.preflight(source)
    const run: ComplexDeliveryRun = { id, workspaceId, sourceConversationId, title, requirement, source, status: 'awaiting-analysis', createdAt: Date.now() }
    if (!this.options.legacyFixtures) run.contract = { version: 2, phase: 'normalization', state: 'pending', answers: [] }
    if (materials.length) {
      run.intakeSha256 = deliveryIntakeHash(materials)
      run.materials = []
      for (const material of materials) {
        const materialId = randomUUID()
        await writeFileAtomicAsync(this.materialPath(run, materialId), material.data)
        run.materials.push({ id: materialId, name: material.name, kind: material.kind, sha256: materialDigest(material.data), size: material.data.length,
          ...(material.kind === 'image' ? { mediaType: material.mediaType } : { characters: material.data.toString('utf8').length }) })
      }
    }
    await writeJsonAtomicAsync(path.join(this.directory(workspaceId), `${id}.json`), run)
    return run
  }
}
