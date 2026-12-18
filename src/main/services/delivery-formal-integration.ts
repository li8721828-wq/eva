import fs from 'node:fs/promises'
import path from 'node:path'
import ts from 'typescript'
import type { FormalTransitionProperty, DeliveryFormalReport } from '../../shared/types/delivery-contract'
import type { ComplexDeliveryRun } from '../../shared/types/complex-delivery'
import type { ComplexDeliveryStore } from '../storage/complex-delivery-store'
import { DeliveryExecutionWorktree } from './delivery-execution-worktree'
import { acceptanceSuiteFor } from './delivery-acceptance-suite'
import { contractHash } from './delivery-contract-schema'
import { verifyDeliverySnapshot } from './delivery-verification'

const withoutExtension = (value: string) => value.replace(/\.(?:ts|tsx|js|mjs|cjs)$/, '')
function refers(from: string, specifier: string, target: string) {
  return specifier.startsWith('.') && withoutExtension(path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))) === withoutExtension(target)
}
function importedNames(ast: ts.SourceFile, from: string, target: { path: string; exportName: string }) {
  const functions: string[] = [], namespaces: string[] = []
  for (const statement of ast.statements) if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && refers(from, statement.moduleSpecifier.text, target.path)) {
    const bindings = statement.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) if ((element.propertyName ?? element.name).text === target.exportName && !element.isTypeOnly && !statement.importClause?.isTypeOnly) functions.push(element.name.text)
    if (bindings && ts.isNamespaceImport(bindings) && !statement.importClause?.isTypeOnly) namespaces.push(bindings.name.text)
  }
  return { functions, namespaces }
}
function callsImport(body: ts.Node, names: ReturnType<typeof importedNames>, exportName: string) {
  let called = false, shadowed = false
  const visit = (node: ts.Node) => {
    if ((ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name && ts.isIdentifier(node.name)
      && [...names.functions, ...names.namespaces].includes(node.name.text)) shadowed = true
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (ts.isIdentifier(callee) && names.functions.includes(callee.text)) called = true
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && names.namespaces.includes(callee.expression.text) && callee.name.text === exportName) called = true
    }
    ts.forEachChild(node, visit)
  }
  visit(body)
  return called && !shadowed
}

export function assertBusinessCall(entrySource: string, property: FormalTransitionProperty) {
  const endpoint = property.integration?.entrypoint
  if (!endpoint) throw new Error('形式化性质没有已声明业务入口。')
  const ast = ts.createSourceFile(endpoint.path, entrySource, ts.ScriptTarget.ES2022, true)
  const fn = ast.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === endpoint.exportName)
  const declaration = ast.statements.filter(ts.isVariableStatement).flatMap(statement => statement.declarationList.declarations).find(node => ts.isIdentifier(node.name) && node.name.text === endpoint.exportName)
  const callable = fn ?? (declaration?.initializer && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)) ? declaration.initializer : undefined)
  if (!callable || !callsImport(callable, importedNames(ast, endpoint.path, property.target), property.target.exportName)) throw new Error('业务入口没有可核对的直接导入调用，或调用被同名局部变量遮蔽。请使用受支持的接入方式并复核。')
}

export async function verifyFormalIntegration(store: ComplexDeliveryStore, run: ComplexDeliveryRun, tree: DeliveryExecutionWorktree,
  property: FormalTransitionProperty, signal: AbortSignal): Promise<NonNullable<DeliveryFormalReport['integration']>[number] | undefined> {
  if (run.contract?.version !== 2) return undefined
  const endpoint = property.integration?.entrypoint, recipe = run.execution?.candidates.at(-1)?.executionResult?.recipe
  if (!endpoint || !recipe) throw new Error('业务接入检查缺少入口或测试配置。')
  const suite = (await acceptanceSuiteFor(store, run, recipe))!
  const bindings = suite.data.bindings.filter(binding => property.acceptanceIds.includes(binding.acceptanceId))
  if (bindings.length !== property.acceptanceIds.length || bindings.some(binding => binding.entrypoint?.path !== endpoint.path || binding.entrypoint.exportName !== endpoint.exportName)) throw new Error('形式化性质没有绑定业务入口的独立验收用例。')
  const entrySource = await fs.readFile(await tree.filePath(endpoint.path), 'utf8')
  if (Buffer.byteLength(entrySource) > 512 * 1024) throw new Error('业务入口源码过大，不能核对接入。')
  assertBusinessCall(entrySource, property)
  for (const binding of bindings) {
    const file = suite.data.files.find(file => file.path === binding.path)!, ast = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.ES2022, true)
    if (!callsImport(ast, importedNames(ast, file.path, endpoint), endpoint.exportName)) throw new Error(`${binding.acceptanceId} 未通过实际业务入口调用。`)
    if (ast.statements.some(node => ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && refers(file.path, node.moduleSpecifier.text, property.target.path))) throw new Error('业务接入用例不能直接导入被证明函数。')
  }
  const target = await tree.filePath(property.target.path), original = await fs.readFile(target, 'utf8')
  const ast = ts.createSourceFile(property.target.path, original, ts.ScriptTarget.ES2022, true)
  const fn = ast.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === property.target.exportName)
  if (!fn?.body) throw new Error('无法构造被证明函数的变异对照。')
  const mutated = original.slice(0, fn.body.getStart(ast)) + '{ return {state:"__eva_wrong_state__",actions:["__eva_wrong_action__"]}; }' + original.slice(fn.body.end)
  const before = (await tree.snapshot()).tree
  try {
    signal.throwIfAborted()
    await fs.writeFile(target, mutated)
    const verification = await verifyDeliverySnapshot(tree, recipe, contractHash({ before, property: property.id, mutation: mutated }), signal, { ...suite, data: { ...suite.data, bindings } })
    if (verification.status !== 'failed' || bindings.some(binding => verification.acceptance?.cases.find(item => item.acceptanceId === binding.acceptanceId)?.status !== 'failed')) throw new Error('错误实现没有使对应业务入口验收用例失败，不能确认真实接入。')
    return { propertyId: property.id, entrypoint: endpoint, sourceSha256: contractHash(entrySource), tests: bindings.map(binding => ({ acceptanceId: binding.acceptanceId, status: 'mutation-detected', suiteSha256: suite.sha256 })) }
  } finally {
    await fs.writeFile(target, original)
    await tree.verifyTrackedTree(before)
  }
}
