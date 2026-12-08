import { isDigit } from '../conventions/text.js'
import { isLoneSurrogate } from './text.js'
export type CssLeaf =
  | { type: 'ident'; value: string; escaped: boolean }
  | { type: 'at-keyword'; value: string; escaped: boolean }
  | { type: 'hash'; value: string; isId: boolean; escaped: boolean }
  | { type: 'string'; value: string; escaped: boolean }
  | { type: 'url'; value: string; escaped: boolean }
  | { type: 'dimension'; repr: string; unit: string; escaped: boolean }
  | { type: 'number'; repr: string }
  | { type: 'percentage'; repr: string }
  | { type: 'delim'; value: string }
  | { type: 'close'; value: ']' | ')' | '}' }
  | { type: 'bad-string' }
  | { type: 'bad-url' }
  | { type: 'whitespace' }
  | { type: 'comment' }
  | { type: 'cdo' }
  | { type: 'cdc' }
  | { type: 'colon' }
  | { type: 'semicolon' }
  | { type: 'comma' }

export type CssToken =
  CssLeaf | { type: 'function'; value: string; escaped: boolean } | { type: 'open'; value: '[' | '(' | '{' }

export interface CssBlock {
  type: 'block'
  open: '[' | '(' | '{'
  nodes: CssNode[]
}

export interface CssFunction {
  type: 'fn'
  name: string
  escaped: boolean
  nodes: CssNode[]
}

export type CssNode = CssLeaf | CssBlock | CssFunction

const EOF = -1
const LF = 10
const BACKSLASH = 92
const REPLACEMENT = '�'

function isHexDigit(c: number): boolean {
  return isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)
}

function isNonAsciiName(c: number): boolean {
  if (c < 0x2070) {
    if (c === 0xb7 || c === 0x200c || c === 0x200d || c === 0x203f || c === 0x2040) return true
    return c >= 0xc0 && c <= 0x1fff && c !== 0xd7 && c !== 0xf7 && c !== 0x37e
  }
  if (c <= 0x218f) return true
  if (c >= 0x2c00 && c <= 0x2fef) return true
  if (c >= 0x3001 && c <= 0xdfff) return true
  return (c >= 0xf900 && c <= 0xfdcf) || (c >= 0xfdf0 && c <= 0xfffd)
}

function isNameStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || (c >= 128 && isNonAsciiName(c))
}

function isName(c: number): boolean {
  return isNameStart(c) || isDigit(c) || c === 45
}

function isWhitespace(c: number): boolean {
  return c === LF || c === 9 || c === 32
}

function isNonPrintable(c: number): boolean {
  return (c >= 0 && c <= 8) || c === 11 || (c >= 14 && c <= 31) || c === 127
}

function preprocess(input: string): string {
  let out = ''
  let start = 0
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i)
    const isBreak = c === 13 || c === 12
    if (!isBreak && c !== 0 && !isLoneSurrogate(input, i, c)) continue
    out += input.slice(start, i)
    if (isBreak) {
      out += '\n'
      if (c === 13 && input.charCodeAt(i + 1) === LF) i += 1
    } else {
      out += REPLACEMENT
    }
    start = i + 1
  }
  return start === 0 ? input : out + input.slice(start)
}

class Tokenizer {
  private readonly text: string
  private pos = 0
  readonly tokens: CssToken[] = []

  constructor(input: string) {
    this.text = preprocess(input)
  }

  private at(offset: number): number {
    const index = this.pos + offset
    return index < this.text.length ? this.text.charCodeAt(index) : EOF
  }

  private validEscape(offset: number): boolean {
    return this.at(offset) === BACKSLASH && this.at(offset + 1) !== LF && this.at(offset + 1) !== EOF
  }

  private startsIdent(offset: number): boolean {
    const first = this.at(offset)
    if (first === 45) {
      const second = this.at(offset + 1)
      return isNameStart(second) || second === 45 || this.validEscape(offset + 1)
    }
    if (isNameStart(first)) return true
    return first === BACKSLASH && this.validEscape(offset)
  }

  private startsNumber(offset: number): boolean {
    const first = this.at(offset)
    if (first === 43 || first === 45) {
      const second = this.at(offset + 1)
      return isDigit(second) || (second === 46 && isDigit(this.at(offset + 2)))
    }
    if (first === 46) return isDigit(this.at(offset + 1))
    return isDigit(first)
  }

  private consumeEscape(): string {
    const first = this.at(0)
    if (first === EOF) return REPLACEMENT
    if (!isHexDigit(first)) {
      const point = this.text.codePointAt(this.pos) ?? 0xfffd
      const char = String.fromCodePoint(point)
      this.pos += char.length
      return char
    }
    let hex = ''
    while (hex.length < 6 && isHexDigit(this.at(0))) {
      hex += this.text.charAt(this.pos)
      this.pos += 1
    }
    if (isWhitespace(this.at(0))) this.pos += 1
    const value = Number.parseInt(hex, 16)
    if (value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return REPLACEMENT
    return String.fromCodePoint(value)
  }

  private consumeName(): { value: string; escaped: boolean } {
    let value = ''
    let escaped = false
    for (;;) {
      const c = this.at(0)
      if (isName(c)) {
        value += this.text.charAt(this.pos)
        this.pos += 1
      } else if (this.validEscape(0)) {
        this.pos += 1
        value += this.consumeEscape()
        escaped = true
      } else {
        return { value, escaped }
      }
    }
  }

  private consumeDigits(): void {
    while (isDigit(this.at(0))) this.pos += 1
  }

  private consumeNumber(): string {
    const start = this.pos
    if (this.at(0) === 43 || this.at(0) === 45) this.pos += 1
    this.consumeDigits()
    if (this.at(0) === 46 && isDigit(this.at(1))) {
      this.pos += 1
      this.consumeDigits()
    }
    const e = this.at(0)
    if (e === 69 || e === 101) {
      const sign = this.at(1)
      const signed = sign === 43 || sign === 45
      if (isDigit(signed ? this.at(2) : sign)) {
        this.pos += signed ? 2 : 1
        this.consumeDigits()
      }
    }
    return this.text.slice(start, this.pos)
  }

  private consumeNumeric(): void {
    const repr = this.consumeNumber()
    if (this.startsIdent(0)) {
      const unit = this.consumeName()
      this.tokens.push({ type: 'dimension', repr, unit: unit.value, escaped: unit.escaped })
      return
    }
    if (this.at(0) === 37) {
      this.pos += 1
      this.tokens.push({ type: 'percentage', repr })
      return
    }
    this.tokens.push({ type: 'number', repr })
  }

  private skipWhitespace(): void {
    while (isWhitespace(this.at(0))) this.pos += 1
  }

  private consumeBadUrlRemnants(): void {
    for (;;) {
      const c = this.at(0)
      if (c === EOF) return
      if (c === 41) {
        this.pos += 1
        return
      }
      if (this.validEscape(0)) {
        this.pos += 1
        this.consumeEscape()
      } else {
        this.pos += 1
      }
    }
  }

  private consumeUrl(): void {
    let value = ''
    let escaped = false
    this.skipWhitespace()
    for (;;) {
      const c = this.at(0)
      if (c === EOF) break
      if (c === 41) {
        this.pos += 1
        break
      }
      if (isWhitespace(c)) {
        this.skipWhitespace()
        if (this.at(0) === EOF) break
        if (this.at(0) === 41) {
          this.pos += 1
          break
        }
        this.consumeBadUrlRemnants()
        this.tokens.push({ type: 'bad-url' })
        return
      }
      if (c === 34 || c === 39 || c === 40 || isNonPrintable(c)) {
        this.consumeBadUrlRemnants()
        this.tokens.push({ type: 'bad-url' })
        return
      }
      if (c === BACKSLASH) {
        if (!this.validEscape(0)) {
          this.consumeBadUrlRemnants()
          this.tokens.push({ type: 'bad-url' })
          return
        }
        this.pos += 1
        value += this.consumeEscape()
        escaped = true
        continue
      }
      value += this.text.charAt(this.pos)
      this.pos += 1
    }
    this.tokens.push({ type: 'url', value, escaped })
  }

  private consumeIdentLike(): void {
    const name = this.consumeName()
    if (this.at(0) !== 40) {
      this.tokens.push({ type: 'ident', value: name.value, escaped: name.escaped })
      return
    }
    this.pos += 1
    if (name.value.toLowerCase() !== 'url') {
      this.tokens.push({ type: 'function', value: name.value, escaped: name.escaped })
      return
    }
    let ahead = 0
    while (isWhitespace(this.at(ahead))) ahead += 1
    const next = this.at(ahead)
    if (next === 34 || next === 39) {
      this.tokens.push({ type: 'function', value: name.value, escaped: name.escaped })
      return
    }
    this.consumeUrl()
    if (name.escaped) this.markLastEscaped()
  }

  private markLastEscaped(): void {
    const last = this.tokens[this.tokens.length - 1]
    if (last?.type === 'url') last.escaped = true
  }

  private consumeString(ending: number): void {
    let value = ''
    let escaped = false
    for (;;) {
      const c = this.at(0)
      if (c === EOF) break
      if (c === ending) {
        this.pos += 1
        break
      }
      if (c === LF) {
        this.tokens.push({ type: 'bad-string' })
        return
      }
      if (c === BACKSLASH) {
        escaped = true
        this.pos += 1
        const next = this.at(0)
        if (next === EOF) continue
        if (next === LF) {
          this.pos += 1
          continue
        }
        value += this.consumeEscape()
        continue
      }
      value += this.text.charAt(this.pos)
      this.pos += 1
    }
    this.tokens.push({ type: 'string', value, escaped })
  }

  private consumeComment(): void {
    this.pos += 2
    const end = this.text.indexOf('*/', this.pos)
    this.pos = end === -1 ? this.text.length : end + 2
    this.tokens.push({ type: 'comment' })
  }

  private delim(): void {
    const point = this.text.codePointAt(this.pos) ?? 0xfffd
    const value = String.fromCodePoint(point)
    this.pos += value.length
    this.tokens.push({ type: 'delim', value })
  }

  private consumeHash(): void {
    if (!isName(this.at(1)) && !this.validEscape(1)) {
      this.delim()
      return
    }
    this.pos += 1
    const isId = this.startsIdent(0)
    const name = this.consumeName()
    this.tokens.push({ type: 'hash', value: name.value, isId, escaped: name.escaped })
  }

  private consumeAt(): void {
    if (!this.startsIdent(1)) {
      this.delim()
      return
    }
    this.pos += 1
    const name = this.consumeName()
    this.tokens.push({ type: 'at-keyword', value: name.value, escaped: name.escaped })
  }

  private punctuation(c: number): CssToken | null {
    if (c === 40) return { type: 'open', value: '(' }
    if (c === 41) return { type: 'close', value: ')' }
    if (c === 91) return { type: 'open', value: '[' }
    if (c === 93) return { type: 'close', value: ']' }
    if (c === 123) return { type: 'open', value: '{' }
    if (c === 125) return { type: 'close', value: '}' }
    if (c === 44) return { type: 'comma' }
    if (c === 58) return { type: 'colon' }
    if (c === 59) return { type: 'semicolon' }
    return null
  }

  private sequence(length: number, token: CssToken): void {
    this.pos += length
    this.tokens.push(token)
  }

  private minus(): void {
    if (this.startsNumber(0)) this.consumeNumeric()
    else if (this.at(1) === 45 && this.at(2) === 62) this.sequence(3, { type: 'cdc' })
    else if (this.startsIdent(0)) this.consumeIdentLike()
    else this.delim()
  }

  private lessThan(): void {
    if (this.at(1) === 33 && this.at(2) === 45 && this.at(3) === 45) this.sequence(4, { type: 'cdo' })
    else this.delim()
  }

  private step(c: number): void {
    const punctuation = this.punctuation(c)
    if (punctuation !== null) {
      this.sequence(1, punctuation)
    } else if (c === 47 && this.at(1) === 42) {
      this.consumeComment()
    } else if (isWhitespace(c)) {
      this.skipWhitespace()
      this.tokens.push({ type: 'whitespace' })
    } else if (c === 34 || c === 39) {
      this.pos += 1
      this.consumeString(c)
    } else if (c === 35) {
      this.consumeHash()
    } else if (c === 43 || c === 46) {
      if (this.startsNumber(0)) this.consumeNumeric()
      else this.delim()
    } else if (c === 45) {
      this.minus()
    } else if (c === 60) {
      this.lessThan()
    } else if (c === 64) {
      this.consumeAt()
    } else if (isDigit(c)) {
      this.consumeNumeric()
    } else if (isNameStart(c) || (c === BACKSLASH && this.validEscape(0))) {
      this.consumeIdentLike()
    } else {
      this.delim()
    }
  }

  run(): CssToken[] {
    for (let c = this.at(0); c !== EOF; c = this.at(0)) this.step(c)
    return this.tokens
  }
}

export function tokenizeCss(input: string): CssToken[] {
  return new Tokenizer(input).run()
}

const CLOSER: Record<'[' | '(' | '{', ']' | ')' | '}'> = { '[': ']', '(': ')', '{': '}' }

export function parseCssNodes(input: string): CssNode[] {
  const root: CssNode[] = []
  const stack: { nodes: CssNode[]; closer: ']' | ')' | '}' }[] = []
  let current = root
  for (const token of tokenizeCss(input)) {
    if (token.type === 'open') {
      const block: CssBlock = { type: 'block', open: token.value, nodes: [] }
      current.push(block)
      stack.push({ nodes: current, closer: CLOSER[token.value] })
      current = block.nodes
      continue
    }
    if (token.type === 'function') {
      const fn: CssFunction = { type: 'fn', name: token.value, escaped: token.escaped, nodes: [] }
      current.push(fn)
      stack.push({ nodes: current, closer: ')' })
      current = fn.nodes
      continue
    }
    const top = stack[stack.length - 1]
    if (token.type === 'close' && top !== undefined && top.closer === token.value) {
      current = top.nodes
      stack.pop()
      continue
    }
    current.push(token)
  }
  return root
}

export interface RawAtRule {
  kind: 'at'
  name: string
  escaped: boolean
  prelude: CssNode[]
  block: CssBlock | null
}

export interface RawQualifiedRule {
  kind: 'qualified'
  prelude: CssNode[]
  block: CssBlock
}

export type RawRule = RawAtRule | RawQualifiedRule

function isCurly(node: CssNode | undefined): node is CssBlock {
  return node !== undefined && node.type === 'block' && node.open === '{'
}

function readAtRule(nodes: readonly CssNode[], start: number): { rule: RawAtRule; next: number } {
  const keyword = nodes[start]
  const name = keyword?.type === 'at-keyword' ? keyword.value : ''
  const escaped = keyword?.type === 'at-keyword' ? keyword.escaped : true
  const prelude: CssNode[] = []
  let index = start + 1
  for (; index < nodes.length; index += 1) {
    const node = nodes[index]
    if (node === undefined) break
    if (node.type === 'semicolon')
      return { rule: { kind: 'at', name, escaped, prelude, block: null }, next: index + 1 }
    if (isCurly(node)) return { rule: { kind: 'at', name, escaped, prelude, block: node }, next: index + 1 }
    prelude.push(node)
  }
  return { rule: { kind: 'at', name, escaped, prelude, block: null }, next: index }
}

export function parseRuleList(nodes: readonly CssNode[], topLevel: boolean): RawRule[] {
  const rules: RawRule[] = []
  let index = 0
  while (index < nodes.length) {
    const node = nodes[index]
    if (node === undefined) break
    if (node.type === 'whitespace' || node.type === 'comment') {
      index += 1
      continue
    }
    if (topLevel && (node.type === 'cdo' || node.type === 'cdc')) {
      index += 1
      continue
    }
    if (node.type === 'at-keyword') {
      const result = readAtRule(nodes, index)
      rules.push(result.rule)
      index = result.next
      continue
    }
    const prelude: CssNode[] = []
    let block: CssBlock | null = null
    for (; index < nodes.length; index += 1) {
      const part = nodes[index]
      if (part === undefined) break
      if (isCurly(part)) {
        block = part
        index += 1
        break
      }
      prelude.push(part)
    }
    if (block !== null) rules.push({ kind: 'qualified', prelude, block })
  }
  return rules
}

export interface RawDeclaration {
  kind: 'declaration'
  name: string
  escaped: boolean
  value: CssNode[]
  important: boolean
}

export type RawBlockItem =
  RawDeclaration | { kind: 'nested-rule' } | { kind: 'nested-at-rule' } | { kind: 'invalid' }

function isSpace(node: CssNode | undefined): boolean {
  return node !== undefined && node.type === 'whitespace'
}

export function trimNodes(nodes: readonly CssNode[]): CssNode[] {
  let start = 0
  let end = nodes.length
  while (start < end && isSpace(nodes[start])) start += 1
  while (end > start && isSpace(nodes[end - 1])) end -= 1
  return nodes.slice(start, end)
}

function splitImportant(value: CssNode[]): { value: CssNode[]; important: boolean } {
  const last = value[value.length - 1]
  if (last?.type !== 'ident' || last.escaped || last.value.toLowerCase() !== 'important') {
    return { value, important: false }
  }
  let index = value.length - 2
  while (index >= 0 && isSpace(value[index])) index -= 1
  const bang = value[index]
  if (bang?.type !== 'delim' || bang.value !== '!') return { value, important: false }
  return { value: trimNodes(value.slice(0, index)), important: true }
}

function toDeclaration(item: readonly CssNode[]): RawBlockItem {
  const nodes = trimNodes(item)
  const name = nodes[0]
  if (name?.type !== 'ident') return { kind: 'invalid' }
  let index = 1
  while (isSpace(nodes[index])) index += 1
  if (nodes[index]?.type !== 'colon') return { kind: 'invalid' }
  const split = splitImportant(trimNodes(nodes.slice(index + 1)))
  return {
    kind: 'declaration',
    name: name.value,
    escaped: name.escaped,
    value: split.value,
    important: split.important,
  }
}

export function parseDeclarationList(nodes: readonly CssNode[]): RawBlockItem[] {
  const items: RawBlockItem[] = []
  let index = 0
  while (index < nodes.length) {
    const node = nodes[index]
    if (node === undefined) break
    if (node.type === 'whitespace' || node.type === 'semicolon' || node.type === 'comment') {
      index += 1
      continue
    }
    if (node.type === 'at-keyword') {
      index = readAtRule(nodes, index).next
      items.push({ kind: 'nested-at-rule' })
      continue
    }
    const item: CssNode[] = []
    let nested = false
    for (; index < nodes.length; index += 1) {
      const part = nodes[index]
      if (part === undefined || part.type === 'semicolon') break
      if (isCurly(part)) {
        nested = true
        index += 1
        break
      }
      item.push(part)
    }
    items.push(nested ? { kind: 'nested-rule' } : toDeclaration(item))
  }
  return items
}
