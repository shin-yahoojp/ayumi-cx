export type AppLanguage = 'swift' | 'kotlin' | 'java' | 'dart'

export type TokenKind = 'ident' | 'string' | 'number' | 'punct'

export interface Token {
  readonly kind: TokenKind
  readonly text: string
  readonly start: number
  readonly end: number
  readonly value: string | null
  readonly integer: boolean
  readonly newlineBefore: boolean
}

export class TokenizeError extends Error {
  override readonly name = 'TokenizeError'
}

const MAX_TOKENS = 2_000_000
const MAX_DEPTH = 64

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code > 127
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57)
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  t: '\t',
  r: '\r',
  '0': '\0',
  b: '\b',
  '\\': '\\',
  '"': '"',
  "'": "'",
  $: '$',
}

class Scanner {
  private position = 0
  private sawNewline = false
  private readonly tokens: Token[] = []

  constructor(
    private readonly text: string,
    private readonly language: AppLanguage,
  ) {}

  run(): Token[] {
    this.scanUntil(null, 0)
    return this.tokens
  }

  private code(at: number): number {
    return this.text.charCodeAt(at)
  }

  private push(token: Omit<Token, 'newlineBefore'>): void {
    if (this.tokens.length >= MAX_TOKENS) throw new TokenizeError('too many tokens')
    this.tokens.push({ ...token, newlineBefore: this.sawNewline })
    this.sawNewline = false
  }

  private scanUntil(closer: string | null, depth: number): void {
    if (depth > MAX_DEPTH) throw new TokenizeError('nesting too deep')
    let level = 0
    while (this.position < this.text.length) {
      const character = this.text[this.position] ?? ''
      if (closer !== null && level === 0 && character === closer) {
        this.position += 1
        return
      }
      if (closer !== null && (character === '(' || character === '{')) level += 1
      if (closer !== null && (character === ')' || character === '}') && level > 0) level -= 1
      this.scanOne(depth)
    }
    if (closer !== null) throw new TokenizeError('unterminated interpolation')
  }

  private scanOne(depth: number): void {
    const start = this.position
    const code = this.code(start)
    const character = this.text[start] ?? ''
    if (character === '\n') {
      this.sawNewline = true
      this.position += 1
      return
    }
    if (character === ' ' || character === '\t' || character === '\r' || code === 0xfeff) {
      this.position += 1
      return
    }
    if (character === '/' && this.text[start + 1] === '/') {
      const end = this.text.indexOf('\n', start)
      this.position = end < 0 ? this.text.length : end
      return
    }
    if (character === '/' && this.text[start + 1] === '*') {
      this.skipBlockComment()
      return
    }
    if (this.startsString()) {
      this.scanString(depth)
      return
    }
    if (isDigit(code) || (character === '.' && isDigit(this.code(start + 1)))) {
      this.scanNumber()
      return
    }
    if (isIdentStart(code) || (character === '`' && this.language === 'swift')) {
      this.scanIdent()
      return
    }
    this.position += 1
    this.push({ kind: 'punct', text: character, start, end: this.position, value: null, integer: false })
  }

  private skipBlockComment(): void {
    const nested = this.language !== 'java'
    let level = 0
    while (this.position < this.text.length) {
      if (this.text.startsWith('/*', this.position)) {
        level += 1
        this.position += 2
        if (!nested && level > 1) level = 1
        continue
      }
      if (this.text.startsWith('*/', this.position)) {
        level -= 1
        this.position += 2
        if (level === 0) return
        continue
      }
      if (this.text[this.position] === '\n') this.sawNewline = true
      this.position += 1
    }
    throw new TokenizeError('unterminated comment')
  }

  private scanIdent(): void {
    const start = this.position
    if (this.text[start] === '`') {
      const end = this.text.indexOf('`', start + 1)
      if (end < 0) throw new TokenizeError('unterminated identifier')
      this.position = end + 1
      const inner = this.text.slice(start + 1, end)
      this.push({ kind: 'ident', text: inner, start, end: this.position, value: null, integer: false })
      return
    }
    while (this.position < this.text.length && isIdentPart(this.code(this.position))) this.position += 1
    const text = this.text.slice(start, this.position)
    this.push({ kind: 'ident', text, start, end: this.position, value: null, integer: false })
  }

  private scanNumber(): void {
    const start = this.position
    let integer = true
    if (this.text[start] === '0' && /[xXbB]/.test(this.text[start + 1] ?? '')) {
      this.position += 2
      while (/[0-9A-Fa-f_]/.test(this.text[this.position] ?? '')) this.position += 1
    } else {
      while (/[0-9_]/.test(this.text[this.position] ?? '')) this.position += 1
      if (this.text[this.position] === '.' && isDigit(this.code(this.position + 1))) {
        integer = false
        this.position += 1
        while (/[0-9_]/.test(this.text[this.position] ?? '')) this.position += 1
      }
      if (/[eE]/.test(this.text[this.position] ?? '')) {
        const sign = /[+-]/.test(this.text[this.position + 1] ?? '') ? 1 : 0
        if (isDigit(this.code(this.position + 1 + sign))) {
          integer = false
          this.position += 1 + sign
          while (/[0-9_]/.test(this.text[this.position] ?? '')) this.position += 1
        }
      }
    }
    const suffix = this.text[this.position] ?? ''
    if (/[fFdD]/.test(suffix)) {
      integer = false
      this.position += 1
    } else if (/[lLuU]/.test(suffix)) {
      this.position += 1
      if (/[lL]/.test(this.text[this.position] ?? '')) this.position += 1
    }
    const text = this.text.slice(start, this.position)
    this.push({ kind: 'number', text, start, end: this.position, value: null, integer })
  }

  private startsString(): boolean {
    const character = this.text[this.position] ?? ''
    if (character === '"') return true
    if (character === "'") return this.language !== 'swift'
    if (this.language === 'swift' && character === '#') {
      let at = this.position
      while (this.text[at] === '#') at += 1
      return this.text[at] === '"'
    }
    if (this.language === 'dart' && character === 'r') {
      const next = this.text[this.position + 1]
      return next === '"' || next === "'"
    }
    return false
  }

  private scanString(depth: number): void {
    const start = this.position
    let raw = false
    let hashes = 0
    if (this.text[this.position] === 'r') {
      raw = true
      this.position += 1
    }
    while (this.text[this.position] === '#') {
      hashes += 1
      this.position += 1
    }
    const quote = this.text[this.position] ?? '"'
    const triple = this.text.startsWith(quote.repeat(3), this.position)
    const delimiter = triple ? quote.repeat(3) : quote
    this.position += delimiter.length
    const closing = delimiter + '#'.repeat(hashes)
    const javaChar = quote === "'" && (this.language === 'java' || this.language === 'kotlin')
    const tripleRaw = triple && this.language === 'kotlin'
    let value: string | null = ''
    for (;;) {
      if (this.position >= this.text.length) throw new TokenizeError('unterminated string')
      if (this.text.startsWith(closing, this.position)) {
        this.position += closing.length
        break
      }
      const character = this.text[this.position] ?? ''
      if (character === '\n') {
        if (!triple) throw new TokenizeError('unterminated string')
        this.sawNewline = true
      }
      const escapePrefix = '\\' + '#'.repeat(hashes)
      if (!raw && !tripleRaw && this.text.startsWith(escapePrefix, this.position)) {
        value = this.readEscape(escapePrefix.length, value, depth)
        continue
      }
      if (this.startsTemplate(raw)) {
        this.skipTemplate(depth)
        value = null
        continue
      }
      if (value !== null) value += character
      this.position += 1
    }
    const text = this.text.slice(start, this.position)
    if (javaChar) {
      this.push({ kind: 'punct', text, start, end: this.position, value: null, integer: false })
      return
    }
    this.push({ kind: 'string', text, start, end: this.position, value, integer: false })
  }

  private startsTemplate(raw: boolean): boolean {
    if (raw || this.language === 'swift' || this.language === 'java') return false
    if (this.text[this.position] !== '$') return false
    const next = this.code(this.position + 1)
    return this.text[this.position + 1] === '{' || (isIdentStart(next) && next !== 36)
  }

  private skipTemplate(depth: number): void {
    this.position += 1
    if (this.text[this.position] === '{') {
      this.position += 1
      this.scanNested('}', depth)
      return
    }
    while (
      this.position < this.text.length &&
      isIdentPart(this.code(this.position)) &&
      this.code(this.position) !== 36
    )
      this.position += 1
  }

  private scanNested(closer: string, depth: number): void {
    const saved = this.tokens.length
    this.scanUntil(closer, depth + 1)
    this.tokens.length = saved
  }

  private readEscape(prefixLength: number, value: string | null, depth: number): string | null {
    const at = this.position + prefixLength
    const next = this.text[at] ?? ''
    if (this.language === 'swift' && next === '(') {
      this.position = at + 1
      this.scanNested(')', depth)
      return null
    }
    if (next === 'u') return this.readUnicode(at + 1, value)
    this.position = at + 1
    if (next === '\n') return value
    const simple = Object.hasOwn(SIMPLE_ESCAPES, next) ? SIMPLE_ESCAPES[next] : undefined
    if (simple === undefined || value === null) return null
    return value + simple
  }

  private readUnicode(at: number, value: string | null): string | null {
    let hex: string
    if (this.text[at] === '{') {
      const end = this.text.indexOf('}', at)
      if (end < 0 || end - at > 9) throw new TokenizeError('malformed escape')
      hex = this.text.slice(at + 1, end)
      this.position = end + 1
    } else {
      hex = this.text.slice(at, at + 4)
      this.position = at + 4
    }
    if (!/^[0-9A-Fa-f]{1,8}$/.test(hex)) return null
    const codePoint = Number.parseInt(hex, 16)
    if (codePoint > 0x10ffff || value === null) return null
    return value + String.fromCodePoint(codePoint)
  }
}

export function tokenize(text: string, language: AppLanguage): Token[] | null {
  try {
    return new Scanner(text, language).run()
  } catch (error) {
    if (error instanceof TokenizeError) return null
    throw error
  }
}
