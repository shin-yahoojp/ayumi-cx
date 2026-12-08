export type FlagKind = 'string' | 'boolean'
export type FlagSpec = Readonly<Record<string, FlagKind>>

export type ArgsProblem =
  | { readonly kind: 'unknown_flag'; readonly flag: string }
  | { readonly kind: 'missing_value'; readonly flag: string }
  | { readonly kind: 'unexpected_value'; readonly flag: string }
  | { readonly kind: 'repeated_flag'; readonly flag: string }
  | { readonly kind: 'unexpected_argument'; readonly argument: string }

export type ParsedArgs =
  | {
      readonly ok: true
      readonly strings: ReadonlyMap<string, string>
      readonly switches: ReadonlySet<string>
    }
  | { readonly ok: false; readonly problem: ArgsProblem }

const MAX_SHOWN_UNITS = 64
const FLAG_NAME = /^--[a-z][a-z0-9-]{0,40}$/

function isControlUnit(unit: number): boolean {
  return (
    unit < 0x20 ||
    (unit >= 0x7f && unit <= 0x9f) ||
    unit === 0x2028 ||
    unit === 0x2029 ||
    (unit >= 0x202a && unit <= 0x202e) ||
    (unit >= 0x2066 && unit <= 0x2069)
  )
}

export function plainText(text: string): string {
  let plain = ''
  for (const character of text) plain += isControlUnit(character.codePointAt(0) ?? 0) ? '?' : character
  return plain
}

export function escapeJsonControls(json: string): string {
  let escaped = ''
  for (const character of json) {
    const unit = character.codePointAt(0) ?? 0
    escaped += unit >= 0x20 && isControlUnit(unit) ? `\\u${unit.toString(16).padStart(4, '0')}` : character
  }
  return escaped
}

export function shownArgument(text: string): string {
  let shown = ''
  for (const character of text) {
    shown += plainText(character)
    if (shown.length >= MAX_SHOWN_UNITS) return `${shown}…`
  }
  return shown
}

function splitFlag(argument: string): { name: string; inline: string | null } {
  const equals = argument.indexOf('=')
  if (equals < 0) return { name: argument, inline: null }
  return { name: argument.slice(0, equals), inline: argument.slice(equals + 1) }
}

export function isHelpFlag(argument: string): boolean {
  return argument === '--help' || argument === '-h'
}

export function helpRequested(argv: readonly string[], takesValue: (flag: string) => boolean): boolean {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? ''
    if (isHelpFlag(argument)) return true
    if (!argument.startsWith('--') || argument.includes('=') || !takesValue(argument)) continue
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) index += 1
  }
  return false
}

export function parseArgs(argv: readonly string[], spec: FlagSpec): ParsedArgs {
  const strings = new Map<string, string>()
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? ''
    if (!argument.startsWith('--')) {
      return { ok: false, problem: { kind: 'unexpected_argument', argument: shownArgument(argument) } }
    }
    const { name, inline } = splitFlag(argument)
    const kind = FLAG_NAME.test(name) && Object.hasOwn(spec, name) ? spec[name] : undefined
    if (kind === undefined) return { ok: false, problem: { kind: 'unknown_flag', flag: shownArgument(name) } }
    if (strings.has(name) || switches.has(name)) {
      return { ok: false, problem: { kind: 'repeated_flag', flag: name } }
    }
    if (kind === 'boolean') {
      if (inline !== null) return { ok: false, problem: { kind: 'unexpected_value', flag: name } }
      switches.add(name)
      continue
    }
    if (inline !== null) {
      strings.set(name, inline)
      continue
    }
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) {
      return { ok: false, problem: { kind: 'missing_value', flag: name } }
    }
    strings.set(name, next)
    index += 1
  }
  return { ok: true, strings, switches }
}
