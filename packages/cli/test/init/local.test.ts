import { pathToFileURL } from 'node:url'
import { verifyPassword } from '@ayumi-cx/core/node'
import { describe, expect, it } from 'vitest'
import { ADMIN_EMAIL, envPath, init, localArgs, parseEnv, readJson, passwordIn } from '../support/run.js'

const API_CONFIG = new URL('../../../api/src/kernel/config/config.ts', import.meta.url)

interface ParseConfig {
  parseConfig(variables: Record<string, string>): {
    ok: boolean
    violations?: readonly { variable: string }[]
  }
}

describe('init for a local environment', () => {
  it('writes every file with the right modes and exits 0', async () => {
    const { io, code } = await init(localArgs())
    expect(code, io.output()).toBe(0)
    const expected: [string, number][] = [
      ['.env.dev', 0o600],
      ['initial-password.txt', 0o600],
      ['ayumi.json', 0o644],
      ['clients/web/ayumi.mjs', 0o644],
      ['clients/web/ayumi.d.mts', 0o644],
      ['clients/web/snippet.html', 0o644],
      ['clients/ios/Ayumi.swift', 0o644],
      ['clients/ios/AyumiSetup.swift', 0o644],
      ['clients/android/Ayumi.kt', 0o644],
      ['clients/android/AyumiSetup.kt', 0o644],
      ['clients/flutter/ayumi.dart', 0o644],
      ['clients/flutter/ayumi_setup.dart', 0o644],
    ]
    for (const [name, mode] of expected) {
      expect(io.fs.file(envPath('dev', name))?.mode, name).toBe(mode)
    }
    expect(io.fs.files().sort()).toEqual(expected.map(([name]) => envPath('dev', name)).sort())
    expect(io.fs.file(envPath('dev', 'local.tfvars'))).toBeUndefined()
    expect((await io.fs.lstat('/work/environments/dev'))?.mode).toBe(0o700)
  })

  it('writes an environment file the API accepts, with a password hash that verifies', async () => {
    const { io, code } = await init(localArgs())
    expect(code).toBe(0)
    const env = parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content)
    const password = passwordIn(io, 'dev')
    expect(await verifyPassword(password, env.get('AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH')!)).toBe(true)
    expect(env.get('AYUMI_BOOTSTRAP_ADMIN_EMAIL')).toBe(ADMIN_EMAIL)
    expect(env.get('AYUMI_CLOUD')).toBe('local')
    expect(env.get('AYUMI_STORAGE')).toBe('sqlite')
    expect(env.get('AYUMI_SQLITE_PATH')).toBe('environments/dev/ayumi.sqlite')
    expect(env.get('AYUMI_OBJECT_STORAGE')).toBe('directory')
    expect(env.get('AYUMI_OBJECT_DIR')).toBe('environments/dev/objects')
    expect(env.get('AYUMI_IMAGE_TOTAL_MB')).toBe('100')
    expect(env.get('AYUMI_PUBLIC_URL')).toBe('http://localhost:8787')
    expect(env.get('PORT')).toBe('8787')
    expect(env.get('AYUMI_MFA')).toBe('optional')
    expect(env.get('AYUMI_PUBLISH_APPROVAL')).toBe('off')
    expect(env.get('AYUMI_TIMEZONE')).toBe('Asia/Tokyo')
    for (const name of ['AYUMI_MASTER_SECRET', 'AYUMI_TOKEN_SECRET', 'AYUMI_IDENTITY_SECRET']) {
      expect(Buffer.from(env.get(name)!, 'base64').byteLength, name).toBe(32)
    }
    const module = (await import(pathToFileURL(API_CONFIG.pathname).href)) as ParseConfig
    const result = module.parseConfig(Object.fromEntries(env))
    expect(result.violations ?? []).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('prints only the path of the generated password and the command that starts the server', async () => {
    const { io } = await init(localArgs())
    const password = passwordIn(io, 'dev')
    const env = parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content)
    const output = io.output()
    expect(output).toContain('environments/dev/initial-password.txt')
    expect(output).toContain('node --env-file=environments/dev/.env.dev packages/api/dist/server/index.mjs')
    for (const secret of [
      password,
      ...[
        'AYUMI_MASTER_SECRET',
        'AYUMI_TOKEN_SECRET',
        'AYUMI_IDENTITY_SECRET',
        'AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH',
      ].map((name) => env.get(name)!),
    ]) {
      expect(output).not.toContain(secret)
    }
  })

  it('writes an Android setup object in its own package, started from Application.onCreate', async () => {
    const { io, code } = await init(localArgs())
    expect(code, io.output()).toBe(0)
    const setup = io.fs.file(envPath('dev', 'clients/android/AyumiSetup.kt'))!.content
    const lines = setup.split('\n')
    expect(lines.slice(0, 3)).toEqual(['package ayumi.setup', '', 'import ayumi.*'])
    expect(setup).toContain('AyumiSetup.start(this) in Application.onCreate')
    expect(setup).toContain('clientKey = "ck_android_')
  })

  it('writes the Android backup exclusion of the Flutter preferences into the Flutter setup file', async () => {
    const { io, code } = await init(localArgs())
    expect(code, io.output()).toBe(0)
    const setup = io.fs.file(envPath('dev', 'clients/flutter/ayumi_setup.dart'))!.content
    const exclusion = '<exclude domain="sharedpref" path="FlutterSharedPreferences.xml"/>'
    expect(setup.split(exclusion)).toHaveLength(4)
    expect(setup).toContain('android:fullBackupContent')
    expect(setup).toContain('android:dataExtractionRules')
    expect(setup).toContain("endpoint: 'http://localhost:8787'")
  })

  it('records every answer in ayumi.json without secrets', async () => {
    const { io } = await init(localArgs())
    const record = readJson(io, envPath('dev', 'ayumi.json'))
    expect(record.cloud).toBe('local')
    expect(record.env).toBe('dev')
    expect(record.kind).toBe('development')
    expect(record.clients).toEqual(['web', 'ios', 'android', 'flutter'])
    const text = io.fs.file(envPath('dev', 'ayumi.json'))!.content
    expect(text).not.toMatch(/scrypt\./)
    const env = parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(text).not.toContain(env.get('AYUMI_MASTER_SECRET'))
  })
})
