import type { InstallationSnippet, InstallationSnippetOptions } from '../model/clients.js'
import {
  CLIENT_KEY_PATTERN,
  CLIENT_KEY_UNITS,
  INTEGRITY_PATTERN,
  INTEGRITY_UNITS,
  CLIENTS,
  MAX_URL_UNITS,
} from '../model/limits.js'
import type { Client, Platform } from '../model/primitives.js'

export type SnippetLanguage = InstallationSnippet['language']

export type SnippetErrorCode =
  | 'invalid_client'
  | 'invalid_endpoint'
  | 'invalid_client_key'
  | 'missing_client_key'
  | 'client_key_platform'
  | 'missing_web_client'
  | 'invalid_web_client_url'
  | 'invalid_integrity'

export class SnippetError extends Error {
  readonly code: SnippetErrorCode

  constructor(code: SnippetErrorCode) {
    super(`the installation snippet cannot be written: ${code}`)
    this.name = 'SnippetError'
    this.code = code
  }
}

const CLIENT_FILE_PATH = /^\/(?:[A-Za-z0-9._-]{1,64}\/){0,8}ayumi-[0-9A-Za-z.-]{1,32}\.js$/
const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]']
const MAX_HOST_UNITS = 253
const MAX_HOST_LABEL_UNITS = 63

function parseUrl(text: unknown): URL | null {
  if (typeof text !== 'string' || text.length > MAX_URL_UNITS) return null
  try {
    return new URL(text)
  } catch {
    return null
  }
}

function isHostLabel(label: string): boolean {
  if (label.length < 1 || label.length > MAX_HOST_LABEL_UNITS) return false
  if (label.startsWith('-') || label.endsWith('-')) return false
  for (let index = 0; index < label.length; index += 1) {
    const unit = label.charCodeAt(index)
    const allowed = (unit >= 0x61 && unit <= 0x7a) || (unit >= 0x30 && unit <= 0x39) || unit === 0x2d
    if (!allowed) return false
  }
  return true
}

// The URL parser lets quotes, "$" and braces through in a host name, so the host is checked separately.
function isPlainHost(hostname: string): boolean {
  if (LOOPBACK_HOSTS.includes(hostname)) return true
  return hostname.length <= MAX_HOST_UNITS && hostname.split('.').every(isHostLabel)
}

function isAllowedOrigin(url: URL): boolean {
  if (!isPlainHost(url.hostname)) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname)
}

function requireEndpoint(endpoint: unknown): string {
  const url = parseUrl(endpoint)
  if (url === null || !isAllowedOrigin(url) || url.origin !== endpoint)
    throw new SnippetError('invalid_endpoint')
  return url.origin
}

type ClientKeys = InstallationSnippetOptions['clientKeys']

function optionalClientKey(clientKeys: unknown, platform: Platform): string | undefined {
  if (typeof clientKeys !== 'object' || clientKeys === null) throw new SnippetError('invalid_client_key')
  if (!Object.hasOwn(clientKeys, platform)) return undefined
  const clientKey: unknown = (clientKeys as Partial<Record<Platform, unknown>>)[platform]
  if (clientKey === undefined) return undefined
  if (typeof clientKey !== 'string' || clientKey.length > CLIENT_KEY_UNITS) {
    throw new SnippetError('invalid_client_key')
  }
  const match = CLIENT_KEY_PATTERN.exec(clientKey)
  if (match === null) throw new SnippetError('invalid_client_key')
  if (match[1] !== platform) throw new SnippetError('client_key_platform')
  return clientKey
}

function requireClientKey(clientKeys: ClientKeys, platform: Platform): string {
  const clientKey = optionalClientKey(clientKeys, platform)
  if (clientKey === undefined) throw new SnippetError('missing_client_key')
  return clientKey
}

function requireAppClientKeys(clientKeys: ClientKeys): { ios?: string; android?: string } {
  const ios = optionalClientKey(clientKeys, 'ios')
  const android = optionalClientKey(clientKeys, 'android')
  if (ios === undefined && android === undefined) throw new SnippetError('missing_client_key')
  return { ...(ios === undefined ? {} : { ios }), ...(android === undefined ? {} : { android }) }
}

function requireWebClient(webClient: InstallationSnippetOptions['webClient']): {
  url: string
  integrity: string
} {
  if (webClient === undefined) throw new SnippetError('missing_web_client')
  const url = parseUrl(webClient.url)
  if (url === null || !isAllowedOrigin(url) || url.href !== webClient.url) {
    throw new SnippetError('invalid_web_client_url')
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new SnippetError('invalid_web_client_url')
  }
  if (!CLIENT_FILE_PATH.test(url.pathname)) throw new SnippetError('invalid_web_client_url')
  const integrity = webClient.integrity
  if (
    typeof integrity !== 'string' ||
    integrity.length !== INTEGRITY_UNITS ||
    !INTEGRITY_PATTERN.test(integrity)
  ) {
    throw new SnippetError('invalid_integrity')
  }
  return { url: url.href, integrity }
}

const REPLACEMENT_CHARACTER = 0xfffd

function unicodeEscape(codePoint: number): string {
  let result = ''
  for (const character of String.fromCodePoint(codePoint)) {
    for (let index = 0; index < character.length; index += 1) {
      result += `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`
    }
  }
  return result
}

function scalarValue(codePoint: number): number {
  return codePoint >= 0xd800 && codePoint <= 0xdfff ? REPLACEMENT_CHARACTER : codePoint
}

function escapeWith(text: string, special: string, escapeCodePoint: (codePoint: number) => string): string {
  let result = ''
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? REPLACEMENT_CHARACTER
    const plain = codePoint >= 0x20 && codePoint < 0x7f && !special.includes(character)
    result += plain ? character : escapeCodePoint(codePoint)
  }
  return result
}

export function escapeScriptString(text: string): string {
  return escapeWith(text, '\'"\\<>&`', unicodeEscape)
}

export function escapeHtmlAttribute(text: string): string {
  return escapeWith(text, '"\'&<>`=', (codePoint) => `&#${scalarValue(codePoint)};`)
}

export function escapeSwiftString(text: string): string {
  return escapeWith(text, '"\\', (codePoint) => `\\u{${scalarValue(codePoint).toString(16)}}`)
}

export function escapeKotlinString(text: string): string {
  return escapeWith(text, '"\\$', unicodeEscape)
}

export function escapeDartString(text: string): string {
  return escapeWith(text, "'\\$", unicodeEscape)
}

function webSnippet(
  endpoint: string,
  clientKey: string,
  webClient: { url: string; integrity: string },
): string {
  const init = `{ endpoint: '${escapeScriptString(endpoint)}', clientKey: '${escapeScriptString(clientKey)}' }`
  const source = `src="${escapeHtmlAttribute(webClient.url)}" integrity="${escapeHtmlAttribute(webClient.integrity)}"`
  return [
    '<script>',
    '  window.ayumi = window.ayumi || function () { (ayumi.q = ayumi.q || []).push(arguments) }',
    `  ayumi('init', ${init})`,
    '</script>',
    `<script async ${source} crossorigin="anonymous"></script>`,
    '',
  ].join('\n')
}

function iosSnippet(endpoint: string, clientKey: string): string {
  return [
    'import Foundation',
    '',
    '@MainActor',
    'enum AyumiSetup {',
    '  static func start() {',
    `    guard let endpoint = URL(string: "${escapeSwiftString(endpoint)}") else { return }`,
    `    Ayumi.shared.start(AyumiConfig(endpoint: endpoint, clientKey: "${escapeSwiftString(clientKey)}"))`,
    '  }',
    '}',
    '',
  ].join('\n')
}

function androidSnippet(endpoint: string, clientKey: string): string {
  return [
    'package ayumi.setup',
    '',
    'import ayumi.*',
    'import android.app.Application',
    '',
    '// Add import ayumi.setup.AyumiSetup to your Application class.',
    '// Call AyumiSetup.start(this) in Application.onCreate, before any activity starts.',
    'object AyumiSetup {',
    '  fun start(application: Application) {',
    '    Ayumi.start(',
    '      application,',
    `      AyumiConfig(endpoint = "${escapeKotlinString(endpoint)}", clientKey = "${escapeKotlinString(clientKey)}"),`,
    '    )',
    '  }',
    '}',
    '',
  ].join('\n')
}

const FLUTTER_BACKUP_EXCLUSION = '<exclude domain="sharedpref" path="FlutterSharedPreferences.xml"/>'

function flutterSnippet(endpoint: string, clientKeys: { ios?: string; android?: string }): string {
  const keyLines = [
    ...(clientKeys.ios === undefined ? [] : [`      iosClientKey: '${escapeDartString(clientKeys.ios)}',`]),
    ...(clientKeys.android === undefined
      ? []
      : [`      androidClientKey: '${escapeDartString(clientKeys.android)}',`]),
  ]
  return [
    "import 'ayumi.dart';",
    '',
    '// Android: exclude FlutterSharedPreferences.xml from backup in both rule files.',
    '// The file named by android:fullBackupContent:',
    '//   <full-backup-content>',
    `//     ${FLUTTER_BACKUP_EXCLUSION}`,
    '//   </full-backup-content>',
    '// The file named by android:dataExtractionRules:',
    '//   <data-extraction-rules>',
    '//     <cloud-backup>',
    `//       ${FLUTTER_BACKUP_EXCLUSION}`,
    '//     </cloud-backup>',
    '//     <device-transfer>',
    `//       ${FLUTTER_BACKUP_EXCLUSION}`,
    '//     </device-transfer>',
    '//   </data-extraction-rules>',
    '// Call startAyumi() in main() without awaiting it, then runApp: calls made before it has',
    '// started are kept. Add AyumiNavigatorObserver() to navigatorObservers; without it no message is shown.',
    'Future<void> startAyumi() {',
    '  return Ayumi.instance.start(',
    '    const AyumiConfig(',
    `      endpoint: '${escapeDartString(endpoint)}',`,
    ...keyLines,
    '    ),',
    '  );',
    '}',
    '',
  ].join('\n')
}

export function installationSnippet(
  client: Client,
  options: InstallationSnippetOptions,
): InstallationSnippet {
  if (!CLIENTS.includes(client)) throw new SnippetError('invalid_client')
  const endpoint = requireEndpoint(options.endpoint)
  const keys = options.clientKeys
  switch (client) {
    case 'web': {
      const code = webSnippet(endpoint, requireClientKey(keys, 'web'), requireWebClient(options.webClient))
      return { fileName: 'snippet.html', language: 'html', code }
    }
    case 'ios': {
      const code = iosSnippet(endpoint, requireClientKey(keys, 'ios'))
      return { fileName: 'AyumiSetup.swift', language: 'swift', code }
    }
    case 'android': {
      const code = androidSnippet(endpoint, requireClientKey(keys, 'android'))
      return { fileName: 'AyumiSetup.kt', language: 'kotlin', code }
    }
    case 'flutter': {
      const code = flutterSnippet(endpoint, requireAppClientKeys(keys))
      return { fileName: 'ayumi_setup.dart', language: 'dart', code }
    }
  }
}
