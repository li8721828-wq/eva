import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ComplexDeliveryRun, DeliveryDocumentRef } from '../../shared/types/complex-delivery'
import type { ContractPublication, DeliveryBusinessDsl, DeliverySpecification, NormalizedRequirement, DeliveryAcceptanceSuite, RequirementChange } from '../../shared/types/delivery-contract'
import type { ComplexDeliveryStore } from '../storage/complex-delivery-store'
import { writeJsonAtomicAsync } from '../storage/atomic-file'
import { contractHash } from './delivery-contract-schema'

type ContractData = NormalizedRequirement | DeliverySpecification | DeliveryBusinessDsl | DeliveryAcceptanceSuite
export function checkpointContractHash(run: ComplexDeliveryRun, stage: string): string | undefined {
  if (!run.contract) return undefined
  const ref = (value: DeliveryDocumentRef | undefined) => value ? { id: value.id, sha256: value.sha256 } : null
  return contractHash({ requirement: ref(run.contract.confirmedRequirement),
    ...(['plan', 'tasks', 'execution'].includes(stage) ? { specification: ref(run.contract.specification), dsl: ref(run.contract.dsl) } : {}),
    ...(stage === 'execution' && run.contract.version === 2 ? { acceptanceSuite: ref(run.contract.acceptanceSuite) } : {}) })
}
export function contractBasis(run: ComplexDeliveryRun, phase: 'normalization' | 'specification' | 'dsl' | 'acceptance-tests' | 'formal', subject?: unknown) {
  const contract = run.contract
  return contractHash({ protocol: contract?.version ?? 1, formalAdapter: phase === 'formal' ? 'finite-source-interpreter-v3/lean-4.28.0' : 'finite-pure-reducer-v1', phase, requirement: run.requirement, materials: run.intakeSha256 ?? null,
    answers: contract?.answers ?? [], ...(phase === 'normalization' ? {} : {
      confirmed: contract?.confirmedRequirement, requirementPublication: contract?.requirement,
      analysis: run.analysis?.candidates.at(-1), solution: run.solution?.candidates.at(-1),
      ...(phase === 'dsl' || phase === 'formal' || phase === 'acceptance-tests' ? { specification: contract?.specification } : {}),
      ...(phase === 'acceptance-tests' ? { dsl: contract?.dsl, tasks: run.tasks?.candidates.at(-1), subject } : {}),
      ...(phase === 'formal' ? { dsl: contract?.dsl, tasks: run.tasks?.candidates.at(-1), execution: run.execution?.candidates.at(-1), subject,
        ...(contract?.version === 2 ? { acceptanceSuite: contract.acceptanceSuite } : {}) } : {}),
    }) })
}
function artifactPath(store: ComplexDeliveryStore, run: ComplexDeliveryRun, ref: DeliveryDocumentRef) {
  if (!/^[a-f0-9]{64}$/.test(ref.sha256)) throw new Error('Invalid contract artifact digest.')
  return path.join(store.artifactDirectory(run, ref.id), 'contract.json')
}
export async function writeContractPublication<T extends ContractData>(store: ComplexDeliveryStore, run: ComplexDeliveryRun, basisSha256: string,
  data: T, review: ContractPublication<T>['review'], changes?: RequirementChange[]): Promise<ContractPublication<T>> {
  const publication = { id: randomUUID(), basisSha256, data, review,
    ...(run.contract?.version === 2 ? { answerIds: run.contract.answers.map(answer => answer.id), ...(changes ? { changes } : {}) } : {}) }
  const ref = { ...publication, sha256: contractHash(publication) }
  await writeJsonAtomicAsync(artifactPath(store, run, ref), publication)
  return ref
}
export async function readContractPublication<T extends ContractData>(store: ComplexDeliveryStore, run: ComplexDeliveryRun,
  ref: ContractPublication<T> | undefined, expectedBasis: string, draft = false): Promise<T> {
  if (!ref || ref.basisSha256 !== expectedBasis) throw new Error('The published contract is missing or belongs to an older delivery version.')
  const filename = artifactPath(store, run, ref)
  const stat = await fs.lstat(filename)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) throw new Error('Invalid contract artifact file.')
  const document = JSON.parse(await fs.readFile(filename, 'utf8'))
  const { sha256: _digest, ...indexed } = ref
  if (contractHash(document) !== ref.sha256 || contractHash(indexed) !== ref.sha256) throw new Error('The contract artifact or its index was modified.')
  if (!draft && ref.review.verdict !== 'pass') throw new Error('The contract has not passed independent review.')
  return ref.data
}
