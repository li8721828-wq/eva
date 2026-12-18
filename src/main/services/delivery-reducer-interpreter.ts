import ts from 'typescript'
import type { FormalTransitionProperty } from '../../shared/types/delivery-contract'

export const REDUCER_ADAPTER = 'finite-source-interpreter-v2'
type Value = string | boolean | string[] | { state: string; actions: string[] }
type Expression = { kind: 'literal'; value: string | boolean } | { kind: 'name'; name: string }
  | { kind: 'not'; value: Expression } | { kind: 'binary'; op: '===' | '!==' | '&&' | '||'; left: Expression; right: Expression }
  | { kind: 'conditional'; test: Expression; yes: Expression; no: Expression }
  | { kind: 'array'; values: Expression[] } | { kind: 'result'; state: Expression; actions: Expression }
type Instruction = { kind: 'return'; value: Expression } | { kind: 'const'; name: string; value: Expression }
  | { kind: 'block'; instructions: Instruction[] } | { kind: 'if'; test: Expression; yes: Instruction; no?: Instruction }
export interface ReducerProgram { parameters: string[]; instructions: Instruction[] }

// This parses data into a closed instruction set. It never evals, imports or
// transpiles project code, so a generated reducer has no host capabilities.
export function parseReducer(source: string, exportName: string): ReducerProgram {
  if (Buffer.byteLength(source, 'utf8') > 128 * 1024) throw new Error('Reducer exceeds the source size limit.')
  const ast = ts.createSourceFile('target.ts', source, ts.ScriptTarget.ES2022, true)
  if ((ast as ts.SourceFile & { parseDiagnostics: unknown[] }).parseDiagnostics.length) throw new Error('Reducer parse failed.')
  const functions = ast.statements.filter(ts.isFunctionDeclaration)
  if (functions.length !== 1 || ast.statements.some(node => !ts.isFunctionDeclaration(node) && !ts.isTypeAliasDeclaration(node) && !ts.isInterfaceDeclaration(node) && !ts.isEmptyStatement(node))) throw new Error('Only one exported reducer and erased type declarations are supported.')
  const fn = functions[0]
  if (fn.name?.text !== exportName || !fn.body || fn.asteriskToken || fn.parameters.length !== 2
    || !fn.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
    || fn.modifiers.some(modifier => modifier.kind !== ts.SyntaxKind.ExportKeyword)
    || fn.parameters.some(parameter => !ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken || parameter.questionToken || parameter.modifiers?.length)) throw new Error('Expected a named exported synchronous two-argument reducer.')
  const parameters = fn.parameters.map(parameter => (parameter.name as ts.Identifier).text)
  if (new Set(parameters).size !== 2) throw new Error('Duplicate reducer parameters.')
  let nodes = 0
  const bound = (depth: number) => { if (++nodes > 4096 || depth > 80) throw new Error('Reducer exceeds structural limits.') }
  function expression(node: ts.Expression, names: Set<string>, depth = 0): Expression {
    bound(depth)
    if (ts.isParenthesizedExpression(node)) return expression(node.expression, names, depth + 1)
    if (ts.isStringLiteral(node)) return { kind: 'literal', value: node.text }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return { kind: 'literal', value: node.kind === ts.SyntaxKind.TrueKeyword }
    if (ts.isIdentifier(node) && names.has(node.text)) return { kind: 'name', name: node.text }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return { kind: 'not', value: expression(node.operand, names, depth + 1) }
    if (ts.isBinaryExpression(node)) {
      const operators = new Map<ts.SyntaxKind, '===' | '!==' | '&&' | '||'>([[ts.SyntaxKind.EqualsEqualsEqualsToken, '==='], [ts.SyntaxKind.ExclamationEqualsEqualsToken, '!=='], [ts.SyntaxKind.AmpersandAmpersandToken, '&&'], [ts.SyntaxKind.BarBarToken, '||']])
      const op = operators.get(node.operatorToken.kind)
      if (op) return { kind: 'binary', op, left: expression(node.left, names, depth + 1), right: expression(node.right, names, depth + 1) }
    }
    if (ts.isConditionalExpression(node)) return { kind: 'conditional', test: expression(node.condition, names, depth + 1), yes: expression(node.whenTrue, names, depth + 1), no: expression(node.whenFalse, names, depth + 1) }
    if (ts.isArrayLiteralExpression(node)) return { kind: 'array', values: node.elements.map(value => expression(value, names, depth + 1)) }
    if (ts.isObjectLiteralExpression(node)) {
      const fields = new Map<string, Expression>()
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) throw new Error('Reducer result cannot contain accessors, methods or spreads.')
        if (!ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name)) throw new Error('Computed result fields are unsupported.')
        const key = property.name.text
        if (!['state', 'actions'].includes(key) || fields.has(key)) throw new Error('Reducer result must contain exactly state and actions.')
        fields.set(key, expression(ts.isPropertyAssignment(property) ? property.initializer : property.name, names, depth + 1))
      }
      if (fields.size === 2) return { kind: 'result', state: fields.get('state')!, actions: fields.get('actions')! }
    }
    throw new Error(`Unsupported reducer expression: ${ts.SyntaxKind[node.kind]}.`)
  }
  function statement(node: ts.Statement, names: Set<string>, depth: number): Instruction {
    bound(depth)
    if (ts.isBlock(node)) return { kind: 'block', instructions: block(node.statements, new Set(names), depth + 1) }
    if (ts.isReturnStatement(node) && node.expression) return { kind: 'return', value: expression(node.expression, names) }
    if (ts.isIfStatement(node)) return { kind: 'if', test: expression(node.expression, names), yes: statement(node.thenStatement, new Set(names), depth + 1), ...(node.elseStatement ? { no: statement(node.elseStatement, new Set(names), depth + 1) } : {}) }
    throw new Error(`Unsupported reducer statement: ${ts.SyntaxKind[node.kind]}.`)
  }
  function block(statements: ts.NodeArray<ts.Statement>, names: Set<string>, depth: number): Instruction[] {
    const result: Instruction[] = []
    for (const node of statements) {
      if (ts.isVariableStatement(node)) {
        if (node.modifiers?.length || node.declarationList.flags !== ts.NodeFlags.Const) throw new Error('Only local const declarations are supported.')
        for (const declaration of node.declarationList.declarations) {
          bound(depth)
          if (!ts.isIdentifier(declaration.name) || !declaration.initializer || names.has(declaration.name.text)) throw new Error('Reducer locals must have unique names and initializers.')
          result.push({ kind: 'const', name: declaration.name.text, value: expression(declaration.initializer, names) })
          names.add(declaration.name.text)
        }
      } else result.push(statement(node, names, depth))
    }
    return result
  }
  return { parameters, instructions: block(fn.body.statements, new Set(parameters), 0) }
}

export function interpretReducer(program: ReducerProgram, state: string, event: string): { state: string; actions: string[] } {
  let steps = 0
  const tick = () => { if (++steps > 10000) throw new Error('Reducer evaluation exceeds the step limit.') }
  const boolean = (value: Value) => { if (typeof value !== 'boolean') throw new Error('Reducer conditions must be boolean.'); return value }
  function evaluate(node: Expression, env: Map<string, Value>): Value {
    tick()
    switch (node.kind) {
      case 'literal': return node.value
      case 'name': { if (!env.has(node.name)) throw new Error('Unbound reducer name.'); return env.get(node.name)! }
      case 'not': return !boolean(evaluate(node.value, env))
      case 'conditional': return evaluate(boolean(evaluate(node.test, env)) ? node.yes : node.no, env)
      case 'binary': {
        const left = evaluate(node.left, env)
        if (node.op === '&&') return boolean(left) && boolean(evaluate(node.right, env))
        if (node.op === '||') return boolean(left) || boolean(evaluate(node.right, env))
        const right = evaluate(node.right, env)
        if (!['string', 'boolean'].includes(typeof left) || !['string', 'boolean'].includes(typeof right)) throw new Error('Reducer equality supports only scalar values.')
        return node.op === '===' ? left === right : left !== right
      }
      case 'array': { const values = node.values.map(value => evaluate(value, env)); if (values.some(value => typeof value !== 'string')) throw new Error('Actions must be literal strings.'); return values as string[] }
      case 'result': { const next = evaluate(node.state, env), actions = evaluate(node.actions, env); if (typeof next !== 'string' || !Array.isArray(actions)) throw new Error('Invalid reducer result.'); return { state: next, actions } }
    }
  }
  function execute(instructions: Instruction[], env: Map<string, Value>): Value | undefined {
    for (const node of instructions) {
      tick()
      if (node.kind === 'return') return evaluate(node.value, env)
      if (node.kind === 'const') { env.set(node.name, evaluate(node.value, env)); continue }
      let result: Value | undefined
      if (node.kind === 'block') result = execute(node.instructions, new Map(env))
      else { const branch = boolean(evaluate(node.test, env)) ? node.yes : node.no; if (branch) result = execute([branch], new Map(env)) }
      if (result !== undefined) return result
    }
    return undefined
  }
  const result = execute(program.instructions, new Map([[program.parameters[0], state], [program.parameters[1], event]]))
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Reducer must return state and actions on every declared input.')
  return result
}

export function reducerCorrespondence(source: string, property: FormalTransitionProperty) {
  const program = parseReducer(source, property.target.exportName)
  const matches = (actual: { state: string; actions: string[] }, expected: { next: string; actions: string[] }) => actual.state === expected.next && actual.actions.length === expected.actions.length && actual.actions.every((action, i) => action === expected.actions[i])
  for (const row of property.transitions) {
    const actual = interpretReducer(program, row.state, row.event)
    if (!matches(actual, row)) return { program, status: 'refuted' as const, detail: JSON.stringify({ input: { state: row.state, event: row.event }, expected: { state: row.next, actions: row.actions }, actual }) }
  }
  const first = property.transitions[0]
  if (matches(interpretReducer(program, first.state, first.event), { ...first, next: '__eva_mutation__' + first.next })) throw new Error('Source correspondence negative control failed.')
  return { program, status: 'matched' as const, detail: `Interpreted the actual source under ${REDUCER_ADAPTER}; all ${property.transitions.length} declared inputs and comparator negative control passed. No project JavaScript was executed.` }
}
