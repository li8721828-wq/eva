import fs from 'node:fs/promises'
import path from 'node:path'
import ts from 'typescript'
import type { DeliveryAcceptanceSuite, DeliveryBusinessDsl, NormalizedRequirement, ContractPublication } from '../../shared/types/delivery-contract'
import type { DeliveryVerificationRecipe, ComplexDeliveryRun, DeliveryVerificationResult } from '../../shared/types/complex-delivery'
import { contractList, contractText, record, contractHash } from './delivery-contract-schema'
import { deliveryExecutionPath, DeliveryExecutionWorktree } from './delivery-execution-worktree'
import { readContractPublication, contractBasis } from './delivery-contract-store'
import type { ComplexDeliveryStore } from '../storage/complex-delivery-store'

export function validateAcceptanceSuite(value: unknown, recipe: DeliveryVerificationRecipe, requirement: NormalizedRequirement, dsl: DeliveryBusinessDsl): DeliveryAcceptanceSuite {
  const data = record(value)
  const files = contractList(data.files, entry => {
    const item = record(entry), filename = deliveryExecutionPath(item.path)
    if (recipe.kind === 'node-test' ? filename !== recipe.target : !filename.startsWith(path.posix.join(path.posix.dirname(recipe.target), 'src/test/java') + '/') || !filename.endsWith('Test.java')) throw new Error('验收文件必须位于所选测试入口或 Maven 测试目录。')
    return { path: filename, source: contractText(item.source, 128 * 1024) + '\n' }
  }, 20)
  if (!files.length || new Set(files.map(file => file.path)).size !== files.length) throw new Error('验收测试文件必须唯一且非空。')
  const bindings = contractList(data.bindings, entry => {
    const item = record(entry), acceptanceId = contractText(item.acceptanceId, 40), filename = deliveryExecutionPath(item.path), testName = contractText(item.testName, 200)
    if (!requirement.acceptance.some(item => item.id === acceptanceId) || !files.some(file => file.path === filename)) throw new Error('验收测试必须引用真实 AC 和冻结文件。')
    if (recipe.kind === 'node-test' ? testName !== acceptanceId : !/^[\w.$]+#[\w$]+$/.test(testName)) throw new Error('Node 用例以 AC 编号命名；Maven 用例使用全限定类名#方法名。')
    const properties = dsl.formalProperties.filter(property => property.acceptanceIds.includes(acceptanceId))
    const endpoints = properties.map(property => property.integration?.entrypoint).filter((value): value is NonNullable<typeof value> => Boolean(value))
    let entrypoint: DeliveryAcceptanceSuite['bindings'][number]['entrypoint']
    if (item.entrypoint !== undefined) {
      const endpoint = record(item.entrypoint)
      entrypoint = { path: deliveryExecutionPath(endpoint.path), exportName: contractText(endpoint.exportName, 80) }
    }
    if (endpoints.some(endpoint => endpoint.path !== entrypoint?.path || endpoint.exportName !== entrypoint?.exportName)) throw new Error('验收用例必须通过已声明业务入口验证形式化性质。')
    return { acceptanceId, path: filename, testName, ...(entrypoint ? { entrypoint } : {}) }
  }, 20)
  if (bindings.length !== requirement.acceptance.length || new Set(bindings.map(item => item.acceptanceId)).size !== bindings.length
    || new Set(bindings.map(item => `${item.path}:${item.testName}`)).size !== bindings.length) throw new Error('每项 AC 必须绑定唯一的实际测试用例，不能共用一个结果冒充多项覆盖。')
  if (recipe.kind === 'node-test') {
    const ast = ts.createSourceFile('acceptance.mjs', files[0].source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)
    if ((ast as ts.SourceFile & { parseDiagnostics: unknown[] }).parseDiagnostics.length) throw new Error('验收测试源码无法解析。')
    const titles: string[] = []
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'test' && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) titles.push(node.arguments[0].text)
      ts.forEachChild(node, visit)
    }
    visit(ast)
    if (bindings.some(binding => titles.filter(title => title === binding.testName).length !== 1)) throw new Error('每个 AC 必须出现在唯一的 test("AC-xx", ...) 声明中。')
  }
  return { recipe: { ...recipe }, files, bindings }
}

export async function acceptanceSuiteFor(store: ComplexDeliveryStore, run: ComplexDeliveryRun, recipe: DeliveryVerificationRecipe): Promise<ContractPublication<DeliveryAcceptanceSuite> | undefined> {
  if (run.contract?.version !== 2) return undefined
  const ref = run.contract.acceptanceSuite
  const data = await readContractPublication(store, run, ref, contractBasis(run, 'acceptance-tests', recipe))
  if (contractHash(data.recipe) !== contractHash(recipe)) throw new Error('测试配置已改变，必须重新准备独立验收用例。')
  return ref
}

export async function assertAcceptanceEvidence(store: ComplexDeliveryStore, run: ComplexDeliveryRun, verification: DeliveryVerificationResult,
  recipe: DeliveryVerificationRecipe, snapshot: string) {
  if (run.contract?.version !== 2) return
  const suite = (await acceptanceSuiteFor(store, run, recipe))!, evidence = verification.acceptance
  if (verification.status !== 'passed' || verification.snapshot !== snapshot || !evidence || evidence.suite.id !== suite.id || evidence.suite.sha256 !== suite.sha256) throw new Error('缺少与当前验收契约和代码快照绑定的逐项测试证据。')
  const { sha256, ...payload } = evidence
  if (contractHash({ ...payload, snapshot }) !== sha256 || evidence.cases.length !== suite.data.bindings.length) throw new Error('验收测试证据已改变。')
  for (const binding of suite.data.bindings) {
    const cases = evidence.cases.filter(item => item.acceptanceId === binding.acceptanceId)
    if (cases.length !== 1 || cases[0].status !== 'passed' || cases[0].path !== binding.path || cases[0].testName !== binding.testName
      || cases[0].sourceSha256 !== contractHash(suite.data.files.find(file => file.path === binding.path)!.source)) throw new Error(`验收 ${binding.acceptanceId} 没有冻结用例的真实通过记录。`)
  }
}

/** Overlays affect only the isolated verification copy and are always restored. */
export async function withAcceptanceFiles<T>(tree: DeliveryExecutionWorktree, suite: DeliveryAcceptanceSuite, action: () => Promise<T>): Promise<T> {
  const saved: Array<{ filename: string; before?: Buffer }> = []
  try {
    for (const file of suite.files) {
      const filename = await tree.filePath(file.path)
      const stat = await fs.lstat(filename).catch(error => { if (error.code === 'ENOENT') return undefined; throw error })
      if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.size > 512 * 1024)) throw new Error('验收文件不能覆盖链接或非文本文件。')
      saved.push({ filename, before: stat ? await fs.readFile(filename) : undefined })
      await fs.mkdir(path.dirname(filename), { recursive: true })
      await fs.writeFile(filename, file.source)
    }
    return await action()
  } finally {
    for (const file of saved.reverse()) {
      if (file.before !== undefined) await fs.writeFile(file.filename, file.before)
      else await fs.rm(file.filename, { force: true })
    }
  }
}
