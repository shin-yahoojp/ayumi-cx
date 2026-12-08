import { describe, expect, it } from 'vitest'
import {
  SnippetError,
  escapeDartString,
  escapeHtmlAttribute,
  escapeKotlinString,
  escapeScriptString,
  escapeSwiftString,
  installationSnippet,
} from '../../src/install/index.js'
import type { Client } from '../../src/model/index.js'

const ENDPOINT = 'https://ayumi.example.com'
const HEX = '0123456789abcdef0123456789abcdef'
const keyFor = (platform: string): string => `ck_${platform}_${HEX}`
const INTEGRITY = `sha384-${'Ab0+/xyz'.repeat(8)}`
const WEB_CLIENT = { url: `${ENDPOINT}/ayumi-1.0.0.js`, integrity: INTEGRITY }
const BACKSLASH = String.fromCharCode(0x5c)
const SCRIPT_SCHEME = ['java', 'script'].join('')
const escaped = (hex: string): string => `${BACKSLASH}u${hex}`

describe('installationSnippet: web', () => {
  const snippet = installationSnippet('web', {
    endpoint: ENDPOINT,
    clientKeys: { web: keyFor('web') },
    webClient: WEB_CLIENT,
  })

  it('is the installation block of the specification, with the versioned file and its integrity value', () => {
    expect(snippet.fileName).toBe('snippet.html')
    expect(snippet.language).toBe('html')
    expect(snippet.code).toBe(
      [
        '<script>',
        '  window.ayumi = window.ayumi || function () { (ayumi.q = ayumi.q || []).push(arguments) }',
        `  ayumi('init', { endpoint: 'https://ayumi.example.com', clientKey: 'ck_web_${HEX}' })`,
        '</script>',
        `<script async src="https://ayumi.example.com/ayumi-1.0.0.js" integrity="${INTEGRITY}" crossorigin="anonymous"></script>`,
        '',
      ].join('\n'),
    )
  })

  it('carries the integrity value and crossorigin on the script element', () => {
    expect(snippet.code).toContain(` integrity="${INTEGRITY}" `)
    expect(snippet.code).toContain(' crossorigin="anonymous"')
    expect(snippet.code.match(/<script/g)).toHaveLength(2)
    expect(snippet.code).not.toContain('ayumi.js"')
  })

  it('refuses to write a web snippet without the release file and its integrity value', () => {
    const options = { endpoint: ENDPOINT, clientKeys: { web: keyFor('web') } }
    expect(() => installationSnippet('web', options)).toThrow(SnippetError)
    expect(() => installationSnippet('web', options)).toThrow(/missing_web_client/)
  })

  it('accepts a loopback endpoint over http for local use', () => {
    for (const origin of [
      'http://localhost:8787',
      'http://127.0.0.1:8787',
      'http://[::1]:8787',
      'http://localhost',
    ]) {
      const local = installationSnippet('web', {
        endpoint: origin,
        clientKeys: { web: keyFor('web') },
        webClient: { url: `${origin}/ayumi-1.0.0.js`, integrity: INTEGRITY },
      })
      expect(local.code).toContain(`endpoint: '${origin}'`)
      expect(local.code).toContain(`src="${origin}/ayumi-1.0.0.js"`)
    }
  })

  it('accepts a release file below a path prefix and on another https origin', () => {
    const url = 'https://static.example.org/assets/v1/ayumi-1.2.3-rc.1.js'
    const other = installationSnippet('web', {
      endpoint: ENDPOINT,
      clientKeys: { web: keyFor('web') },
      webClient: { url, integrity: INTEGRITY },
    })
    expect(other.code).toContain(`src="${url}"`)
  })

  it.each([
    ['the unversioned alias', `${ENDPOINT}/ayumi.js`],
    ['the debug build', `${ENDPOINT}/ayumi.debug.js`],
    ['another file', `${ENDPOINT}/other-1.0.0.js`],
    ['a query string', `${ENDPOINT}/ayumi-1.0.0.js?x=1`],
    ['a fragment', `${ENDPOINT}/ayumi-1.0.0.js#x`],
    ['credentials', 'https://user:pw@ayumi.example.com/ayumi-1.0.0.js'],
    ['plain http on a public host', 'http://ayumi.example.com/ayumi-1.0.0.js'],
    ['a script address', `${SCRIPT_SCHEME}:alert(1)//ayumi-1.0.0.js`],
    ['a data address', 'data:text/javascript,alert(1)//ayumi-1.0.0.js'],
    ['a protocol-relative address', '//ayumi.example.com/ayumi-1.0.0.js'],
    ['a relative address', '/ayumi-1.0.0.js'],
    ['a quote that would end the attribute', `${ENDPOINT}/ayumi-1.0.0.js" onload="alert(1)`],
    ['a closing tag', `${ENDPOINT}/ayumi-1.0.0.js"></script><script>alert(1)</script>`],
    ['a space', `${ENDPOINT}/ayumi-1.0.0 .js`],
    ['a dot segment', `${ENDPOINT}/a/../ayumi-1.0.0.js`],
    ['an upper-case host', 'https://AYUMI.example.com/ayumi-1.0.0.js'],
    ['an over-long address', `${ENDPOINT}/${'a/'.repeat(1100)}ayumi-1.0.0.js`],
    ['nothing', ''],
  ])('rejects a release file address with %s', (_name, url) => {
    const options = {
      endpoint: ENDPOINT,
      clientKeys: { web: keyFor('web') },
      webClient: { url, integrity: INTEGRITY },
    }
    expect(() => installationSnippet('web', options)).toThrow(/invalid_web_client_url/)
  })

  it.each([
    ['another algorithm', INTEGRITY.replace('sha384', 'sha256')],
    ['a short digest', INTEGRITY.slice(0, -1)],
    ['a long digest', `${INTEGRITY}A`],
    ['padding', `${INTEGRITY.slice(0, -1)}=`],
    ['the url alphabet', INTEGRITY.replace('+', '-')],
    ['a second value', `${INTEGRITY.slice(0, 40)} ${INTEGRITY.slice(41)}`],
    ['a quote', `${INTEGRITY.slice(0, -1)}"`],
    ['nothing', ''],
    ['a value that is not text', 384 as unknown as string],
  ])('rejects an integrity value with %s', (_name, integrity) => {
    const options = {
      endpoint: ENDPOINT,
      clientKeys: { web: keyFor('web') },
      webClient: { url: WEB_CLIENT.url, integrity },
    }
    expect(() => installationSnippet('web', options)).toThrow(/invalid_integrity/)
  })
})

describe('installationSnippet: apps', () => {
  it('writes the Swift setup file without importing a client module', () => {
    const snippet = installationSnippet('ios', { endpoint: ENDPOINT, clientKeys: { ios: keyFor('ios') } })
    expect(snippet.fileName).toBe('AyumiSetup.swift')
    expect(snippet.language).toBe('swift')
    expect(snippet.code).toBe(
      [
        'import Foundation',
        '',
        '@MainActor',
        'enum AyumiSetup {',
        '  static func start() {',
        '    guard let endpoint = URL(string: "https://ayumi.example.com") else { return }',
        `    Ayumi.shared.start(AyumiConfig(endpoint: endpoint, clientKey: "ck_ios_${HEX}"))`,
        '  }',
        '}',
        '',
      ].join('\n'),
    )
    expect(snippet.code).not.toMatch(/import Ayumi/)
  })

  it('writes the Kotlin setup file in package ayumi.setup, started from Application.onCreate', () => {
    const snippet = installationSnippet('android', {
      endpoint: ENDPOINT,
      clientKeys: { android: keyFor('android') },
    })
    expect(snippet.fileName).toBe('AyumiSetup.kt')
    expect(snippet.language).toBe('kotlin')
    expect(snippet.code.startsWith('package ayumi.setup\n\nimport ayumi.*\n')).toBe(true)
    expect(snippet.code).toBe(
      [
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
        `      AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck_android_${HEX}"),`,
        '    )',
        '  }',
        '}',
        '',
      ].join('\n'),
    )
  })

  it('writes the Dart setup file, which imports the client file next to it', () => {
    const snippet = installationSnippet('flutter', {
      endpoint: ENDPOINT,
      clientKeys: { ios: keyFor('ios'), android: keyFor('android') },
    })
    expect(snippet.fileName).toBe('ayumi_setup.dart')
    expect(snippet.language).toBe('dart')
    expect(snippet.code).toBe(
      [
        "import 'ayumi.dart';",
        '',
        '// Android: exclude FlutterSharedPreferences.xml from backup in both rule files.',
        '// The file named by android:fullBackupContent:',
        '//   <full-backup-content>',
        '//     <exclude domain="sharedpref" path="FlutterSharedPreferences.xml"/>',
        '//   </full-backup-content>',
        '// The file named by android:dataExtractionRules:',
        '//   <data-extraction-rules>',
        '//     <cloud-backup>',
        '//       <exclude domain="sharedpref" path="FlutterSharedPreferences.xml"/>',
        '//     </cloud-backup>',
        '//     <device-transfer>',
        '//       <exclude domain="sharedpref" path="FlutterSharedPreferences.xml"/>',
        '//     </device-transfer>',
        '//   </data-extraction-rules>',
        '// Call startAyumi() in main() without awaiting it, then runApp: calls made before it has',
        '// started are kept. Add AyumiNavigatorObserver() to navigatorObservers; without it no message is shown.',
        'Future<void> startAyumi() {',
        '  return Ayumi.instance.start(',
        '    const AyumiConfig(',
        "      endpoint: 'https://ayumi.example.com',",
        `      iosClientKey: 'ck_ios_${HEX}',`,
        `      androidClientKey: 'ck_android_${HEX}',`,
        '    ),',
        '  );',
        '}',
        '',
      ].join('\n'),
    )
  })

  it('writes only the app keys that exist into the Dart setup file', () => {
    const iosOnly = installationSnippet('flutter', { endpoint: ENDPOINT, clientKeys: { ios: keyFor('ios') } })
    expect(iosOnly.code).toContain(`      iosClientKey: 'ck_ios_${HEX}',\n    ),`)
    expect(iosOnly.code).not.toContain('androidClientKey')
    const androidOnly = installationSnippet('flutter', {
      endpoint: ENDPOINT,
      clientKeys: { web: keyFor('web'), android: keyFor('android') },
    })
    expect(androidOnly.code).toContain(
      `      endpoint: 'https://ayumi.example.com',\n      androidClientKey: 'ck_android_${HEX}',`,
    )
    expect(androidOnly.code).not.toContain('iosClientKey')
    expect(androidOnly.code).not.toContain('ck_web_')
  })

  it('refuses a Dart setup file without an iOS or Android key', () => {
    for (const clientKeys of [{}, { web: keyFor('web') }]) {
      expect(() => installationSnippet('flutter', { endpoint: ENDPOINT, clientKeys })).toThrow(
        /missing_client_key/,
      )
    }
  })

  it('uses only the key of its own platform for each other client', () => {
    const all = { web: keyFor('web'), ios: keyFor('ios'), android: keyFor('android') }
    const ios = installationSnippet('ios', { endpoint: ENDPOINT, clientKeys: all })
    expect(ios).toEqual(
      installationSnippet('ios', { endpoint: ENDPOINT, clientKeys: { ios: keyFor('ios') } }),
    )
    for (const client of ['web', 'ios', 'android'] as const) {
      const others = { ...all, [client]: undefined }
      const options = { endpoint: ENDPOINT, clientKeys: others, webClient: WEB_CLIENT }
      expect(() => installationSnippet(client, options)).toThrow(/missing_client_key/)
    }
  })

  it('ignores a release file for app platforms', () => {
    const plain = installationSnippet('ios', { endpoint: ENDPOINT, clientKeys: { ios: keyFor('ios') } })
    const withFile = installationSnippet('ios', {
      endpoint: ENDPOINT,
      clientKeys: { ios: keyFor('ios') },
      webClient: WEB_CLIENT,
    })
    expect(withFile).toEqual(plain)
  })
})

describe('installationSnippet: hostile values', () => {
  const clients = ['web', 'ios', 'android', 'flutter'] as const
  const KEY_PLATFORM = { web: 'web', ios: 'ios', android: 'android', flutter: 'ios' } as const
  const keysFor = (client: Client, clientKey: unknown): { web?: string; ios?: string; android?: string } => ({
    [KEY_PLATFORM[client]]: clientKey as string,
  })

  const endpoints: [string, unknown][] = [
    ['a trailing slash', `${ENDPOINT}/`],
    ['a path', `${ENDPOINT}/api`],
    ['a query string', `${ENDPOINT}?x=1`],
    ['a fragment', `${ENDPOINT}#x`],
    ['credentials', 'https://user:pw@ayumi.example.com'],
    ['plain http on a public host', 'http://ayumi.example.com'],
    ['plain http on a host that only starts like loopback', 'http://localhost.example.com'],
    ['plain http on a private address', 'http://192.168.0.10:8787'],
    ['an explicit default port', 'https://ayumi.example.com:443'],
    ['an upper-case host', 'https://AYUMI.example.com'],
    ['an upper-case scheme', 'HTTPS://ayumi.example.com'],
    ['a script address', `${SCRIPT_SCHEME}:alert(1)`],
    ['a data address', 'data:text/html,<script>alert(1)</script>'],
    ['a file address', 'file:///etc/hosts'],
    ['another scheme', 'ftp://ayumi.example.com'],
    ['no scheme', 'ayumi.example.com'],
    ['a protocol-relative address', '//ayumi.example.com'],
    ['a single quote', "https://ayumi.example.com'"],
    ['a script break-out', "https://ayumi.example.com' }); alert(1); ({ x: '"],
    ['a closing script tag', 'https://ayumi.example.com</script><script>alert(1)</script>'],
    ['a double quote', 'https://ayumi.example.com"'],
    ['a backtick', 'https://ayumi.example.com`'],
    ['braces', 'https://ayumi.{example}.com'],
    ['an underscore in the host', 'https://ayumi_cx.example.com'],
    ['a host label that starts with a hyphen', 'https://-ayumi.example.com'],
    ['an IPv6 literal that is not loopback', 'https://[2001:db8::1]'],
    ['a string interpolation', 'https://ayumi.example.com${secret}'],
    ['a Swift interpolation', `https://ayumi.example.com${BACKSLASH}(secret)`],
    ['a backslash', `https://ayumi.example.com${BACKSLASH}`],
    ['a line break', 'https://ayumi.example.com\nimport evil'],
    ['a leading space', ` ${ENDPOINT}`],
    ['a trailing space', `${ENDPOINT} `],
    ['a tab inside', 'https://ayumi.exa\tmple.com'],
    ['an internationalized host written in Unicode', 'https://歩み.example.com'],
    ['an over-long address', `https://${'a'.repeat(3000)}.example.com`],
    ['nothing', ''],
    ['a value that is not text', 42],
    ['a URL object', new URL(ENDPOINT)],
    ['undefined', undefined],
  ]

  it.each(endpoints)('rejects an endpoint with %s on every client', (_name, endpoint) => {
    for (const client of clients) {
      const clientKeys = keysFor(client, keyFor(KEY_PLATFORM[client]))
      const options = { endpoint: endpoint as string, clientKeys, webClient: WEB_CLIENT }
      expect(() => installationSnippet(client, options)).toThrow(SnippetError)
      expect(() => installationSnippet(client, options)).toThrow(/invalid_endpoint/)
    }
  })

  const clientKeys: [string, unknown][] = [
    ['31 hexadecimal characters', `ck_web_${HEX.slice(1)}`],
    ['33 hexadecimal characters', `ck_web_${HEX}0`],
    ['upper-case hexadecimal characters', `ck_web_${HEX.toUpperCase()}`],
    ['a character outside the alphabet', `ck_web_${HEX.slice(1)}g`],
    ['an unknown platform', `ck_server_${HEX}`],
    ['the Flutter client, which is not a platform', `ck_flutter_${HEX}`],
    ['no prefix', HEX],
    ['a single quote', `ck_web_${HEX.slice(1)}'`],
    ['a script break-out', "ck_web_' }); alert(1); ({ x: '"],
    ['a double quote', `ck_web_${HEX.slice(1)}"`],
    ['a string interpolation', 'ck_web_${secret}'],
    ['a line break', `ck_web_${HEX}\n`],
    ['a leading space', ` ck_web_${HEX}`],
    ['a closing script tag', '</script><script>alert(1)</script>'],
    ['nothing', ''],
    ['a value that is not text', 7],
    ['null', null],
  ]

  it.each(clientKeys)('rejects a client key with %s on every client', (_name, clientKey) => {
    for (const client of clients) {
      const platform = KEY_PLATFORM[client]
      const candidate =
        typeof clientKey === 'string' ? clientKey.replace('ck_web_', `ck_${platform}_`) : clientKey
      const options = { endpoint: ENDPOINT, clientKeys: keysFor(client, candidate), webClient: WEB_CLIENT }
      expect(() => installationSnippet(client, options)).toThrow(/invalid_client_key/)
    }
  })

  it('rejects client keys that are not an object', () => {
    for (const clientKeys of [null, 'ck_web', 7, undefined]) {
      const options = { endpoint: ENDPOINT, clientKeys: clientKeys as unknown as { ios: string } }
      expect(() => installationSnippet('ios', options)).toThrow(/invalid_client_key/)
    }
  })

  it('rejects the key of another platform', () => {
    for (const client of clients) {
      for (const other of ['web', 'ios', 'android'] as const) {
        if (other === KEY_PLATFORM[client]) continue
        const clientKeys = keysFor(client, keyFor(other))
        const options = { endpoint: ENDPOINT, clientKeys, webClient: WEB_CLIENT }
        expect(() => installationSnippet(client, options)).toThrow(/client_key_platform/)
      }
    }
    const swapped = { ios: keyFor('ios'), android: keyFor('ios') }
    expect(() => installationSnippet('flutter', { endpoint: ENDPOINT, clientKeys: swapped })).toThrow(
      /client_key_platform/,
    )
  })

  it('rejects an unknown client', () => {
    for (const client of ['server', 'WEB', '', undefined, '__proto__']) {
      const options = { endpoint: ENDPOINT, clientKeys: { web: keyFor('web') }, webClient: WEB_CLIENT }
      expect(() => installationSnippet(client as 'web', options)).toThrow(/: invalid_client$/)
    }
  })

  it('never puts a rejected value into the error', () => {
    const hostile = "https://ayumi.example.com' }); alert(1); ({ x: '"
    try {
      installationSnippet('web', {
        endpoint: hostile,
        clientKeys: { web: keyFor('web') },
        webClient: WEB_CLIENT,
      })
      expect.unreachable()
    } catch (error) {
      expect(String(error)).not.toContain('alert')
    }
  })
})

describe('escaping for each embedded language', () => {
  const hostile = `a'b"c${BACKSLASH}d<e>f&g\`h$i=j\nk${String.fromCharCode(0x2028)}é😀`

  it('leaves plain ASCII alone', () => {
    const plain = 'https://ayumi.example.com:8443/ck_web_0123-abc.XYZ~!*()+,;@[]'
    for (const escape of [escapeScriptString, escapeSwiftString, escapeKotlinString, escapeDartString]) {
      expect(escape(plain)).toBe(plain)
    }
    expect(escapeHtmlAttribute(plain)).toBe(plain)
  })

  it('escapes a script string so that it can neither end the literal nor the element', () => {
    const result = escapeScriptString(hostile)
    expect(result).toBe(
      `a${escaped('0027')}b${escaped('0022')}c${escaped('005c')}d${escaped('003c')}e${escaped('003e')}f${escaped('0026')}g${escaped('0060')}h$i=j${escaped('000a')}k${escaped('2028')}${escaped('00e9')}${escaped('d83d')}${escaped('de00')}`,
    )
    expect(result).not.toMatch(/['"<>&`\n]/)
    expect(JSON.parse(`"${result}"`)).toBe(hostile)
  })

  it('escapes an attribute value with numeric character references', () => {
    const result = escapeHtmlAttribute(hostile)
    expect(result).toBe(
      `a&#39;b&#34;c${BACKSLASH}d&#60;e&#62;f&#38;g&#96;h$i&#61;j&#10;k&#8232;&#233;&#128512;`,
    )
    expect(result).not.toMatch(/['"<>`=\n]/)
    expect(result.replaceAll(/&#[0-9]+;/g, '')).not.toContain('&')
  })

  it('escapes a Swift string, including the interpolation opener', () => {
    const result = escapeSwiftString(`${hostile}${BACKSLASH}(x)`)
    expect(result).toBe(
      `a'b${BACKSLASH}u{22}c${BACKSLASH}u{5c}d<e>f&g\`h$i=j${BACKSLASH}u{a}k${BACKSLASH}u{2028}${BACKSLASH}u{e9}${BACKSLASH}u{1f600}${BACKSLASH}u{5c}(x)`,
    )
    expect(result).not.toContain('"')
    expect(result).not.toContain(`${BACKSLASH}(`)
    expect(escapeSwiftString(String.fromCharCode(0xd800))).toBe(`${BACKSLASH}u{fffd}`)
  })

  it('escapes a Kotlin string, including the template marker', () => {
    const result = escapeKotlinString(hostile)
    expect(result).toContain(`h${escaped('0024')}i`)
    expect(result).toContain(`b${escaped('0022')}c${escaped('005c')}d`)
    expect(result).not.toMatch(/["$\n]/)
  })

  it('escapes a Dart string, including the interpolation marker', () => {
    const result = escapeDartString(hostile)
    expect(result).toContain(`a${escaped('0027')}b"c${escaped('005c')}d`)
    expect(result).toContain(`h${escaped('0024')}i`)
    expect(result).not.toMatch(/['$\n]/)
  })

  it('handles every ASCII character without leaving a way out of the literal', () => {
    const ascii = Array.from({ length: 128 }, (_, index) => String.fromCharCode(index)).join('')
    expect(escapeScriptString(ascii)).not.toMatch(/['"<>&`]|[^ -~]/)
    expect(escapeHtmlAttribute(ascii)).not.toMatch(/['"<>`=]|[^ -~]/)
    expect(escapeKotlinString(ascii)).not.toMatch(/["$]|[^ -~]/)
    expect(escapeDartString(ascii)).not.toMatch(/['$]|[^ -~]/)
    expect(escapeSwiftString(ascii)).not.toMatch(/"|[^ -~]/)
    expect(escapeSwiftString(ascii).replaceAll(`${BACKSLASH}u{`, '')).not.toContain(BACKSLASH)
    expect(escapeKotlinString(ascii).replaceAll(`${BACKSLASH}u`, '')).not.toContain(BACKSLASH)
  })
})
