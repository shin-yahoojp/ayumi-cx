import { parse } from '@babel/parser'
import type { ParserOptions } from '@babel/parser'
import type {
  CallExpression,
  Expression,
  Node,
  ObjectExpression,
  OptionalCallExpression,
  SpreadElement,
} from '@babel/types'
import type {
  CallCandidate,
  CallKind,
  NotConvertedReason,
  PropertyOccurrence,
  SourceLanguage,
  ValueType,
} from './model.js'
import { COMMAND_WORDS, PUSH_EVENT_KEY, PUSH_METHOD, callKindOf, normalizeReceiver } from './shapes.js'

export interface ScriptInput {
  readonly path: string
  readonly language: SourceLanguage
  readonly text: string
  readonly offset: number
  readonly lineOffset: number
  readonly columnOffset: number
  readonly flavor: 'js' | 'jsx' | 'ts' | 'tsx' | 'cjs' | 'mjs' | 'inline'
  readonly extraCalls: ReadonlySet<string>
}

export interface ScriptResult {
  readonly calls: CallCandidate[]
  readonly syntaxErrors: boolean
  readonly module: boolean
  readonly importInsertAt: number
  readonly takenNames: ReadonlySet<string>
}

const COMMON_PLUGINS: NonNullable<ParserOptions['plugins']> = [
  'decorators',
  'decoratorAutoAccessors',
  'deferredImportEvaluation',
  'sourcePhaseImports',
  'importSync',
  'destructuringPrivate',
]

function parserOptions(flavor: ScriptInput['flavor']): ParserOptions {
  const typescript = flavor === 'ts' || flavor === 'tsx'
  const plugins: NonNullable<ParserOptions['plugins']> = [...COMMON_PLUGINS]
  if (typescript) plugins.push(['typescript', {}])
  if (flavor !== 'ts') plugins.push('jsx')
  const sourceType: ParserOptions['sourceType'] =
    flavor === 'cjs' ? 'commonjs' : flavor === 'mjs' || typescript ? 'module' : 'unambiguous'
  return {
    sourceType,
    errorRecovery: true,
    plugins,
    ...(flavor === 'cjs' || flavor === 'mjs' || typescript ? {} : { allowReturnOutsideFunction: true }),
    attachComment: false,
  }
}

type AnyCall = CallExpression | OptionalCallExpression

interface Visit {
  readonly node: Node
  readonly parent: Node | null
}

const SKIPPED_KEYS = new Set(['loc', 'start', 'end', 'extra', 'range', 'leadingComments', 'trailingComments'])
const MAX_NODES = 2_000_000

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string'
}

export function* walk(root: Node): Generator<Visit> {
  const stack: Visit[] = [{ node: root, parent: null }]
  let count = 0
  while (stack.length > 0) {
    const visit = stack.pop()
    if (visit === undefined) break
    count += 1
    if (count > MAX_NODES) throw new RangeError('the syntax tree is too large')
    yield visit
    const children: Visit[] = []
    for (const [key, value] of Object.entries(visit.node)) {
      if (SKIPPED_KEYS.has(key)) continue
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) children.push({ node: item, parent: visit.node })
      } else if (isNode(value)) {
        children.push({ node: value, parent: visit.node })
      }
    }
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index]
      if (child !== undefined) stack.push(child)
    }
  }
}

function literalString(node: Node | undefined): string | null {
  if (node === undefined) return null
  if (node.type === 'StringLiteral') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    const quasi = node.quasis[0]
    return quasi?.value.cooked ?? null
  }
  return null
}

function valueType(node: Node): { type: ValueType; integer: boolean } {
  if (node.type === 'StringLiteral') return { type: 'string', integer: false }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0)
    return { type: 'string', integer: false }
  if (node.type === 'BooleanLiteral') return { type: 'boolean', integer: false }
  if (node.type === 'NumericLiteral') return { type: 'number', integer: Number.isInteger(node.value) }
  if (node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'NumericLiteral') {
    return { type: 'number', integer: Number.isInteger(node.argument.value) }
  }
  if (node.type === 'ObjectExpression' || node.type === 'ArrayExpression') {
    return { type: 'nested', integer: false }
  }
  return { type: 'unknown', integer: false }
}

function position(node: Node, input: ScriptInput): { start: number; end: number } {
  return { start: (node.start ?? 0) + input.offset, end: (node.end ?? 0) + input.offset }
}

interface PropertiesResult {
  readonly properties: PropertyOccurrence[] | null
  readonly problem: NotConvertedReason | null
}

function readObject(object: ObjectExpression, input: ScriptInput, skipKey: string | null): PropertiesResult {
  const properties: PropertyOccurrence[] = []
  const seen = new Set<string>()
  for (const property of object.properties) {
    if (property.type === 'SpreadElement') return { properties: null, problem: 'spread_argument' }
    if (property.type !== 'ObjectProperty' || property.computed) {
      return { properties: null, problem: 'properties_not_literal' }
    }
    const keyNode = property.key
    const key =
      keyNode.type === 'Identifier'
        ? keyNode.name
        : keyNode.type === 'StringLiteral'
          ? keyNode.value
          : keyNode.type === 'NumericLiteral'
            ? String(keyNode.value)
            : null
    if (key === null) return { properties: null, problem: 'properties_not_literal' }
    if (key === skipKey) continue
    if (seen.has(key)) return { properties: null, problem: 'duplicate_key' }
    seen.add(key)
    const value = property.value
    const keyRange = position(keyNode, input)
    const valueRange = position(value, input)
    const shorthand = property.shorthand
    properties.push({
      key,
      ...valueType(value),
      keyStart: keyRange.start,
      keyEnd: shorthand ? keyRange.start : keyRange.end,
      keyQuoted: keyNode.type !== 'Identifier',
      valueStart: valueRange.start,
      valueEnd: valueRange.end,
    })
  }
  return { properties, problem: null }
}

function readPropertiesArgument(argument: Node | undefined, input: ScriptInput): PropertiesResult {
  if (argument === undefined) return { properties: [], problem: null }
  if (argument.type === 'ObjectExpression') return readObject(argument, input, null)
  if (argument.type === 'SpreadElement') return { properties: null, problem: 'spread_argument' }
  return { properties: null, problem: 'properties_not_literal' }
}

function lineAndColumn(node: Node, input: ScriptInput): { line: number; column: number } {
  const start = node.loc?.start
  const line = (start?.line ?? 1) + input.lineOffset
  const column = (start?.column ?? 0) + ((start?.line ?? 1) === 1 ? input.columnOffset : 0) + 1
  return { line, column }
}

interface Callee {
  readonly receiver: string
  readonly method: string
}

function memberCallee(call: AnyCall, text: string): Callee | null {
  const callee = call.callee
  if (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression') return null
  const property = callee.property
  let method: string | null = null
  if (!callee.computed && property.type === 'Identifier') method = property.name
  if (callee.computed) method = literalString(property)
  if (method === null) return null
  const object = callee.object
  const receiver = normalizeReceiver(text.slice(object.start ?? 0, object.end ?? 0))
  if (receiver === null) return null
  return { receiver, method }
}

function functionName(call: AnyCall, text: string): string | null {
  const callee = call.callee
  if (callee.type === 'Identifier') return callee.name
  if (callee.type === 'MemberExpression' && !callee.computed) {
    return normalizeReceiver(text.slice(callee.start ?? 0, callee.end ?? 0))
  }
  return null
}

function argumentSources(call: AnyCall, input: ScriptInput): string[] {
  return call.arguments.map((argument) => input.text.slice(argument.start ?? 0, argument.end ?? 0))
}

function statementRange(call: AnyCall, parent: Node | null, input: ScriptInput): CallCandidate['statement'] {
  if (parent?.type !== 'ExpressionStatement' || parent.expression !== call) return null
  return position(parent, input)
}

interface Draft {
  readonly kind: CallKind
  readonly group: string
  readonly receiver: string
  readonly method: string
  readonly shape: CallCandidate['shape']
  readonly nameNode: Node | undefined
  readonly propertiesNode: Node | undefined
  readonly pushObject: ObjectExpression | null
}

function isInert(node: Node): boolean {
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'Identifier':
      return true
    case 'TemplateLiteral':
      return node.expressions.every((expression) => isInert(expression))
    case 'UnaryExpression':
      return node.operator !== 'delete' && isInert(node.argument)
    case 'BinaryExpression':
    case 'LogicalExpression':
      return isInert(node.left) && isInert(node.right)
    case 'MemberExpression':
      return !node.computed && isInert(node.object)
    case 'ArrayExpression':
      return node.elements.every((element) => element !== null && isInert(element))
    case 'ObjectExpression':
      return node.properties.every(
        (property) => property.type === 'ObjectProperty' && !property.computed && isInert(property.value),
      )
    default:
      return false
  }
}

function otherProblem(draft: Draft, call: AnyCall): NotConvertedReason | null {
  if (hasSpread(call.arguments)) return 'spread_argument'
  if (draft.kind === 'view' && !call.arguments.every((argument) => isInert(argument)))
    return 'view_arguments_with_code'
  return null
}

function hasSpread(args: readonly (Expression | SpreadElement | Node)[]): boolean {
  return args.some((argument) => argument.type === 'SpreadElement')
}

function commandDraft(call: AnyCall, input: ScriptInput): Draft | null {
  const name = functionName(call, input.text)
  if (name === null) return null
  const word = literalString(call.arguments[0])
  if (word === null || !COMMAND_WORDS.includes(word)) return null
  if (call.arguments.length < 2) return null
  return {
    kind: 'event',
    group: name,
    receiver: name,
    method: word,
    shape: 'command',
    nameNode: call.arguments[1],
    propertiesNode: call.arguments[2],
    pushObject: null,
  }
}

function pushDraft(call: AnyCall, callee: Callee): Draft | null {
  if (callee.method !== PUSH_METHOD || call.arguments.length !== 1) return null
  const object = call.arguments[0]
  if (object?.type !== 'ObjectExpression') return null
  const eventProperty = object.properties.find(
    (property) =>
      property.type === 'ObjectProperty' &&
      !property.computed &&
      ((property.key.type === 'Identifier' && property.key.name === PUSH_EVENT_KEY) ||
        (property.key.type === 'StringLiteral' && property.key.value === PUSH_EVENT_KEY)),
  )
  if (eventProperty?.type !== 'ObjectProperty') return null
  return {
    kind: 'event',
    group: callee.receiver,
    receiver: callee.receiver,
    method: PUSH_METHOD,
    shape: 'push',
    nameNode: eventProperty.value,
    propertiesNode: undefined,
    pushObject: object,
  }
}

function draftOf(call: AnyCall, input: ScriptInput): Draft | null {
  const callee = memberCallee(call, input.text)
  if (callee === null) return commandDraft(call, input)
  const push = pushDraft(call, callee)
  if (push !== null) return push
  const kind = callKindOf(callee.receiver, callee.method, input.extraCalls)
  if (kind === null) return commandDraft(call, input)
  return {
    kind,
    group: callee.receiver,
    receiver: callee.receiver,
    method: callee.method,
    shape: 'method',
    nameNode: call.arguments[0],
    propertiesNode: call.arguments[1],
    pushObject: null,
  }
}

function eventDetails(draft: Draft, call: AnyCall, input: ScriptInput) {
  if (hasSpread(call.arguments))
    return { nameText: null, properties: null, problem: 'spread_argument' as const }
  if (draft.nameNode === undefined) {
    return { nameText: null, properties: null, problem: 'missing_argument' as const }
  }
  const nameText = literalString(draft.nameNode)
  const read =
    draft.pushObject === null
      ? readPropertiesArgument(draft.propertiesNode, input)
      : readObject(draft.pushObject, input, PUSH_EVENT_KEY)
  if (nameText === null) return { nameText, properties: read.properties, problem: 'dynamic_name' as const }
  return { nameText, properties: read.properties, problem: read.problem }
}

function candidateOf(draft: Draft, call: AnyCall, parent: Node | null, input: ScriptInput): CallCandidate {
  const range = position(call, input)
  const where = lineAndColumn(call, input)
  const details =
    draft.kind === 'event'
      ? eventDetails(draft, call, input)
      : {
          nameText: null,
          properties: null,
          problem: otherProblem(draft, call),
        }
  const propertiesNode = draft.kind === 'event' && draft.shape !== 'push' ? draft.propertiesNode : undefined
  return {
    kind: draft.kind,
    group: draft.group,
    receiver: draft.receiver,
    method: draft.method,
    shape: draft.shape,
    file: input.path,
    language: input.language,
    line: where.line,
    column: where.column,
    start: range.start,
    end: range.end,
    nameText: details.nameText,
    properties: details.properties,
    propertiesStart: propertiesNode === undefined ? null : position(propertiesNode, input).start,
    propertiesEnd: propertiesNode === undefined ? null : position(propertiesNode, input).end,
    argumentSources: argumentSources(call, input),
    statement: statementRange(call, parent, input),
    problem: details.problem,
    moduleContext: false,
  }
}

function isCall(node: Node): node is AnyCall {
  return node.type === 'CallExpression' || node.type === 'OptionalCallExpression'
}

function importInsertPoint(body: readonly Node[], input: ScriptInput): number {
  let insertAt = 0
  for (const statement of body) {
    if (statement.type !== 'ImportDeclaration') continue
    insertAt = statement.end ?? insertAt
  }
  if (insertAt === 0 && input.text.startsWith('#!')) {
    const newline = input.text.indexOf('\n')
    insertAt = newline < 0 ? input.text.length : newline + 1
  }
  return insertAt + input.offset
}

function isModule(body: readonly Node[], flavor: ScriptInput['flavor']): boolean {
  if (flavor === 'cjs' || flavor === 'inline') return false
  if (flavor === 'mjs' || flavor === 'ts' || flavor === 'tsx') return true
  return body.some(
    (statement) =>
      statement.type === 'ImportDeclaration' ||
      statement.type === 'ExportNamedDeclaration' ||
      statement.type === 'ExportDefaultDeclaration' ||
      statement.type === 'ExportAllDeclaration',
  )
}

export function scanScript(input: ScriptInput): ScriptResult | null {
  let file
  try {
    file = parse(input.text, parserOptions(input.flavor))
  } catch {
    return null
  }
  const calls: CallCandidate[] = []
  const takenNames = new Set<string>()
  for (const { node, parent } of walk(file.program)) {
    if (node.type === 'Identifier') takenNames.add(node.name)
    if (!isCall(node)) continue
    const draft = draftOf(node, input)
    if (draft === null) continue
    calls.push(candidateOf(draft, node, parent, input))
  }
  const module = isModule(file.program.body, input.flavor)
  const syntaxErrors = file.errors.length > 0
  return {
    calls: calls.map((call) => ({
      ...call,
      moduleContext: module,
      problem: call.problem ?? (syntaxErrors ? 'syntax_errors' : null),
    })),
    syntaxErrors,
    module,
    importInsertAt: importInsertPoint(file.program.body, input),
    takenNames,
  }
}
