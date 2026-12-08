import { installationSnippet, isEnvironmentName, SnippetError } from '@ayumi-cx/core'
import { shownArgument } from '../io/args.js'
import type { ArgsProblem } from '../io/args.js'
import type { MessageKey } from './messages.js'
import { LOGGER_PLATFORMS } from './model.js'
import type { LoggerPlatform, SourceLanguage } from './model.js'
import { normalizeReceiver, parseCallSelector } from './shapes.js'

const STRING_FLAGS = new Set([
  '--source',
  '--input-type',
  '--receiver',
  '--call',
  '--tag-origin',
  '--definitions',
  '--env',
  '--endpoint',
  '--client-key',
  '--out',
  '--platforms',
  '--format',
  '--lang',
])
export function takesValue(flag: string): boolean {
  return STRING_FLAGS.has(flag)
}

const REPEATABLE = new Set(['--source', '--receiver', '--call', '--tag-origin', '--definitions'])
const SWITCHES = new Set([
  '--stdin',
  '--all',
  '--dry-run',
  '--yes',
  '--apply',
  '--force',
  '--agent-plan',
  '--non-interactive',
])
const FLAG_NAME = /^--[a-z][a-z0-9-]{0,40}$/
const MAX_REPEATS = 64
const INPUT_TYPES: readonly SourceLanguage[] = [
  'js',
  'ts',
  'html',
  'swift',
  'kotlin',
  'java',
  'dart',
  'json',
  'css',
]
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/

export interface MigrateOptions {
  readonly sources: readonly string[]
  readonly stdinType: SourceLanguage | null
  readonly receivers: ReadonlySet<string>
  readonly calls: ReadonlySet<string>
  readonly tagHosts: ReadonlySet<string>
  readonly definitions: readonly string[]
  readonly all: boolean
  readonly env: string | null
  readonly endpoint: { readonly origin: string; readonly clientKey: string } | null
  readonly out: string
  readonly platforms: readonly LoggerPlatform[] | null
  readonly format: 'text' | 'json'
  readonly dryRun: boolean
  readonly yes: boolean
  readonly apply: boolean
  readonly force: boolean
  readonly agentPlan: boolean
  readonly nonInteractive: boolean
}

export type OptionsResult =
  | { readonly ok: true; readonly options: MigrateOptions }
  | { readonly ok: false; readonly problem: ArgsProblem }
  | { readonly ok: false; readonly key: MessageKey }

interface Raw {
  readonly values: Map<string, string[]>
  readonly switches: Set<string>
}

function splitFlag(argument: string): { name: string; inline: string | null } {
  const equals = argument.indexOf('=')
  return equals < 0
    ? { name: argument, inline: null }
    : { name: argument.slice(0, equals), inline: argument.slice(equals + 1) }
}

function parseRaw(argv: readonly string[]): Raw | ArgsProblem {
  const values = new Map<string, string[]>()
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? ''
    if (!argument.startsWith('--')) return { kind: 'unexpected_argument', argument: shownArgument(argument) }
    const { name, inline } = splitFlag(argument)
    if (!FLAG_NAME.test(name)) return { kind: 'unknown_flag', flag: shownArgument(name) }
    if (SWITCHES.has(name)) {
      if (inline !== null) return { kind: 'unexpected_value', flag: name }
      if (switches.has(name)) return { kind: 'repeated_flag', flag: name }
      switches.add(name)
      continue
    }
    if (!STRING_FLAGS.has(name)) return { kind: 'unknown_flag', flag: shownArgument(name) }
    let value = inline
    if (value === null) {
      const next = argv[index + 1]
      if (next === undefined || next.startsWith('--')) return { kind: 'missing_value', flag: name }
      value = next
      index += 1
    }
    const list = values.get(name) ?? []
    if (list.length > 0 && !REPEATABLE.has(name)) return { kind: 'repeated_flag', flag: name }
    if (list.length >= MAX_REPEATS) return { kind: 'repeated_flag', flag: name }
    list.push(value)
    values.set(name, list)
  }
  return { values, switches }
}

function one(raw: Raw, name: string): string | null {
  return raw.values.get(name)?.[0] ?? null
}

function many(raw: Raw, name: string): string[] {
  return raw.values.get(name) ?? []
}

function parsePlatforms(value: string | null): readonly LoggerPlatform[] | null | 'invalid' {
  if (value === null) return null
  const parts = value.split(',').map((part) => part.trim())
  const platforms: LoggerPlatform[] = []
  for (const part of parts) {
    const platform = LOGGER_PLATFORMS.find((candidate) => candidate === part)
    if (platform === undefined || platforms.includes(platform)) return 'invalid'
    platforms.push(platform)
  }
  return platforms.length === 0
    ? 'invalid'
    : LOGGER_PLATFORMS.filter((platform) => platforms.includes(platform))
}

function fail(key: MessageKey): OptionsResult {
  return { ok: false, key }
}

function checkEndpoint(raw: Raw): MigrateOptions['endpoint'] | MessageKey {
  const endpoint = one(raw, '--endpoint')
  const clientKey = one(raw, '--client-key')
  if (endpoint === null && clientKey === null) return null
  if (endpoint === null || clientKey === null) return 'endpointPair'
  if (one(raw, '--env') !== null) return 'envOrEndpoint'
  try {
    installationSnippet('web', {
      endpoint,
      clientKeys: { web: clientKey },
      webClient: { url: `${endpoint}/ayumi-1.0.0.js`, integrity: `sha384-${'A'.repeat(64)}` },
    })
  } catch (error) {
    if (!(error instanceof SnippetError)) throw error
    return error.code === 'invalid_endpoint' || error.code === 'invalid_web_client_url'
      ? 'invalidEndpoint'
      : 'invalidClientKey'
  }
  return { origin: endpoint, clientKey }
}

function checkSelectors(raw: Raw): MessageKey | null {
  if (many(raw, '--call').some((selector) => parseCallSelector(selector) === null)) return 'invalidCall'
  if (many(raw, '--receiver').some((receiver) => normalizeReceiver(receiver) !== receiver))
    return 'invalidReceiver'
  if (many(raw, '--tag-origin').some((host) => !HOST.test(host))) return 'invalidTagOrigin'
  return null
}

function checkInput(raw: Raw): SourceLanguage | null | MessageKey {
  const stdin = raw.switches.has('--stdin')
  const inputType = one(raw, '--input-type')
  if (stdin && many(raw, '--source').length > 0) return 'sourceAndStdin'
  if (stdin && inputType === null) return 'stdinNeedsType'
  if (!stdin && inputType !== null) return 'typeNeedsStdin'
  if (inputType === null) return null
  return INPUT_TYPES.find((type) => type === inputType) ?? 'invalidInputType'
}

function isMessageKey(value: unknown, keys: readonly string[]): value is MessageKey {
  return typeof value === 'string' && keys.includes(value)
}

const INPUT_KEYS = ['sourceAndStdin', 'stdinNeedsType', 'typeNeedsStdin', 'invalidInputType']
const ENDPOINT_KEYS = ['endpointPair', 'envOrEndpoint', 'invalidEndpoint', 'invalidClientKey']

export function parseOptions(argv: readonly string[]): OptionsResult {
  const raw = parseRaw(argv)
  if ('kind' in raw) return { ok: false, problem: raw }
  const stdinType = checkInput(raw)
  if (isMessageKey(stdinType, INPUT_KEYS)) return fail(stdinType)
  const selectors = checkSelectors(raw)
  if (selectors !== null) return fail(selectors)
  const endpoint = checkEndpoint(raw)
  if (isMessageKey(endpoint, ENDPOINT_KEYS)) return fail(endpoint)
  const env = one(raw, '--env')
  if (env !== null && !isEnvironmentName(env)) return fail('invalidEnv')
  const platforms = parsePlatforms(one(raw, '--platforms'))
  if (platforms === 'invalid') return fail('invalidPlatforms')
  const format = one(raw, '--format') ?? 'text'
  if (format !== 'text' && format !== 'json') return fail('invalidFormat')
  const apply = raw.switches.has('--apply')
  if (apply && raw.switches.has('--dry-run')) return fail('applyWithDryRun')
  if (apply && stdinType !== null) return fail('applyWithStdin')
  return {
    ok: true,
    options: {
      sources: many(raw, '--source'),
      stdinType,
      receivers: new Set(many(raw, '--receiver')),
      calls: new Set(many(raw, '--call')),
      tagHosts: new Set(many(raw, '--tag-origin')),
      definitions: many(raw, '--definitions'),
      all: raw.switches.has('--all'),
      env,
      endpoint,
      out: one(raw, '--out') ?? 'ayumi-migration',
      platforms,
      format,
      dryRun: raw.switches.has('--dry-run'),
      yes: raw.switches.has('--yes'),
      apply,
      force: raw.switches.has('--force'),
      agentPlan: raw.switches.has('--agent-plan'),
      nonInteractive: raw.switches.has('--non-interactive'),
    },
  }
}
