import { verifyPassword } from '@ayumi-cx/core/node'
import { describe, expect, it } from 'vitest'
import { MemoryIo } from '../support/memory-io.js'
import {
  ADMIN_EMAIL,
  STRONG_PASSWORD,
  envPath,
  localArgs,
  parseEnv,
  readJson,
  run,
  generatedPasswords,
  passwordIn,
} from '../support/run.js'

async function firstRun(argv = localArgs()): Promise<MemoryIo> {
  const io = new MemoryIo()
  expect(await run(['init', ...argv], io), io.output()).toBe(0)
  return io
}

function again(io: MemoryIo, stdin: string | null = null): MemoryIo {
  const next = new MemoryIo({ stdin })
  for (const [path, entry] of io.fs.entries) next.fs.entries.set(path, { ...entry })
  return next
}

const AWS = [
  '--non-interactive',
  '--cloud',
  'aws',
  '--env',
  'stg',
  '--clients',
  'web',
  '--allowed-origins',
  'https://www.example.com',
  '--admin-email',
  ADMIN_EMAIL,
]

describe('running init again', () => {
  it('keeps client keys, local secrets and the password hash, and is byte-identical without changes', async () => {
    const io = await firstRun()
    const envBefore = io.fs.file(envPath('dev', '.env.dev'))!.content
    const recordBefore = io.fs.file(envPath('dev', 'ayumi.json'))!.content
    const second = again(io)
    expect(await run(['init', '--non-interactive', '--env', 'dev'], second), second.output()).toBe(0)
    expect(second.fs.file(envPath('dev', '.env.dev'))!.content).toBe(envBefore)
    expect(second.fs.file(envPath('dev', 'ayumi.json'))!.content).toBe(recordBefore)
    expect(second.output()).toContain('No answer changed.')
    expect(second.output()).not.toContain('initial-password.txt (')
  })

  it('keeps the admin address ranges and asks for them when a production record has none', async () => {
    const io = await firstRun([
      ...localArgs(),
      '--kind',
      'production',
      '--admin-allowed-addresses',
      '127.0.0.1/32',
    ])
    const kept = again(io)
    expect(await run(['init', '--non-interactive', '--env', 'dev'], kept), kept.output()).toBe(0)
    expect(readJson(kept, envPath('dev', 'ayumi.json')).adminAllowedAddresses).toEqual(['127.0.0.1/32'])

    const path = envPath('dev', 'ayumi.json')
    const record = readJson(io, path)
    delete record.adminAllowedAddresses
    const missing = again(io)
    const entry = missing.fs.entries.get(path)!
    missing.fs.entries.set(path, { ...entry, content: `${JSON.stringify(record, null, 2)}\n` })
    expect(await run(['init', '--non-interactive', '--env', 'dev'], missing)).toBe(2)
    expect(missing.stderr.join('\n')).toContain('--admin-allowed-addresses')
    expect(missing.fs.writes).toBe(0)
  })

  it('keeps an edge policy, removes it on an empty value and reads a record written before it existed', async () => {
    const webAcl =
      'arn:aws:wafv2:us-east-1:123456789012:global/webacl/shop-edge/01234567-89ab-cdef-0123-456789abcdef'
    const io = await firstRun([
      '--non-interactive',
      '--cloud',
      'aws',
      '--env',
      'stg',
      '--clients',
      'ios',
      '--admin-email',
      ADMIN_EMAIL,
      '--waf-policy-id',
      webAcl,
    ])
    const path = envPath('stg', 'ayumi.json')
    const kept = again(io)
    expect(await run(['init', '--non-interactive', '--env', 'stg'], kept), kept.output()).toBe(0)
    expect(readJson(kept, path).wafPolicyId).toBe(webAcl)

    const cleared = again(io)
    expect(
      await run(['init', '--non-interactive', '--env', 'stg', '--waf-policy-id', ''], cleared),
      cleared.output(),
    ).toBe(0)
    expect(readJson(cleared, path).wafPolicyId).toBeNull()

    const record = readJson(io, path)
    delete record.wafPolicyId
    const older = again(io)
    const entry = older.fs.entries.get(path)!
    older.fs.entries.set(path, { ...entry, content: `${JSON.stringify(record, null, 2)}\n` })
    expect(await run(['init', '--non-interactive', '--env', 'stg'], older), older.output()).toBe(0)
    expect(readJson(older, path).wafPolicyId).toBeNull()
  })

  it('lists the changes it makes', async () => {
    const io = again(await firstRun())
    expect(
      await run(
        [
          'init',
          '--non-interactive',
          '--env',
          'dev',
          '--mfa',
          'required',
          '--clients',
          'web,ios',
          '--allowed-origins',
          'http://localhost:3000',
        ],
        io,
      ),
    ).toBe(0)
    const output = io.output()
    expect(output).toContain('mfa: optional -> required')
    expect(output).toContain('clients: web,ios,android,flutter -> web,ios')
    expect(parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content).has('AYUMI_CLIENT_KEY_ANDROID')).toBe(
      false,
    )
  })

  it.each([
    [
      'a double-quoted master secret',
      (text: string) => text.replace(/^AYUMI_MASTER_SECRET='([^']*)'$/m, 'AYUMI_MASTER_SECRET="$1"'),
      'Line',
    ],
    [
      'an exported line',
      (text: string) => text.replace(/^AYUMI_TOKEN_SECRET=/m, 'export AYUMI_TOKEN_SECRET='),
      'Line',
    ],
    [
      'a shortened master secret',
      (text: string) => text.replace(/^AYUMI_MASTER_SECRET='[^']{8}/m, "AYUMI_MASTER_SECRET='"),
      'AYUMI_MASTER_SECRET',
    ],
    [
      'a damaged password hash',
      (text: string) =>
        text.replace(
          /^AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH='[^']*'/m,
          "AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH='x'",
        ),
      'AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH',
    ],
  ])('stops with exit code 2 and keeps the file when it holds %s', async (_label, damage, named) => {
    const io = await firstRun()
    const second = again(io)
    const path = envPath('dev', '.env.dev')
    const damaged = damage(second.fs.file(path)!.content)
    expect(damaged).not.toBe(second.fs.file(path)!.content)
    second.fs.addFile(path, damaged, 0o600)
    expect(await run(['init', '--non-interactive', '--env', 'dev', '--clients', 'web,ios'], second)).toBe(2)
    expect(second.stderr.join('\n')).toContain(named)
    expect(second.fs.file(path)!.content).toBe(damaged)
    expect(second.output()).not.toMatch(/[A-Za-z0-9+/]{43}=/)
  })

  it('rotates client keys only with --rotate-client-keys', async () => {
    const io = await firstRun()
    const before = readJson(io, envPath('dev', 'ayumi.json')).clientKeys as Record<string, string>
    const second = again(io)
    expect(await run(['init', '--non-interactive', '--env', 'dev', '--rotate-client-keys'], second)).toBe(0)
    const after = readJson(second, envPath('dev', 'ayumi.json')).clientKeys as Record<string, string>
    expect(Object.keys(after)).toEqual(['web', 'ios', 'android'])
    for (const platform of ['web', 'ios', 'android']) {
      expect(after[platform]).toMatch(new RegExp(`^ck_${platform}_[0-9a-f]{32}$`))
      expect(after[platform]).not.toBe(before[platform])
    }
    const env = parseEnv(second.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(env.get('AYUMI_CLIENT_KEY_WEB')).toBe(after.web)
    expect(second.fs.file(envPath('dev', 'clients/web/snippet.html'))!.content).toContain(after.web)
    expect(second.output()).toContain('Client keys rotated')
    expect(env.get('AYUMI_MASTER_SECRET')).toBe(
      parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content).get('AYUMI_MASTER_SECRET'),
    )
  })

  it('generates a key for a newly added platform and keeps the others', async () => {
    const io = await firstRun([...localArgs().slice(0, 5), '--clients', 'ios', ...localArgs().slice(9)])
    const before = readJson(io, envPath('dev', 'ayumi.json')).clientKeys as Record<string, string>
    const second = again(io)
    expect(
      await run(['init', '--non-interactive', '--env', 'dev', '--clients', 'ios,flutter'], second),
      second.output(),
    ).toBe(0)
    const after = readJson(second, envPath('dev', 'ayumi.json')).clientKeys as Record<string, string>
    expect(after.ios).toBe(before.ios)
    expect(after.android).toMatch(/^ck_android_[0-9a-f]{32}$/)
    expect(after.flutter).toBeUndefined()
    expect(second.output()).toContain('New client keys for: android')
  })

  it('gives the Flutter client the iOS and Android keys without the native clients', async () => {
    const io = await firstRun([...localArgs().slice(0, 5), '--clients', 'flutter', ...localArgs().slice(9)])
    const record = readJson(io, envPath('dev', 'ayumi.json'))
    const keys = record.clientKeys as Record<string, string>
    expect(record.clients).toEqual(['flutter'])
    expect(Object.keys(keys)).toEqual(['ios', 'android'])
    const env = parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(env.get('AYUMI_CLIENT_KEY_IOS')).toBe(keys.ios)
    expect(env.get('AYUMI_CLIENT_KEY_ANDROID')).toBe(keys.android)
    expect([...env.keys()].filter((name) => name.startsWith('AYUMI_CLIENT_KEY_'))).toHaveLength(2)
    const setup = io.fs.file(envPath('dev', 'clients/flutter/ayumi_setup.dart'))!.content
    expect(setup).toContain(`      iosClientKey: '${keys.ios}',\n      androidClientKey: '${keys.android}',`)
    expect(io.fs.file(envPath('dev', 'clients/ios/AyumiSetup.swift'))).toBeUndefined()
  })

  it('drops the Flutter key of an earlier record and creates the iOS and Android keys it lacks', async () => {
    const io = await firstRun([
      ...localArgs().slice(0, 5),
      '--clients',
      'ios,flutter',
      ...localArgs().slice(9),
    ])
    const path = envPath('dev', 'ayumi.json')
    const record = readJson(io, path)
    const keys = record.clientKeys as Record<string, string>
    const legacyKey = `ck_flutter_${'3d'.repeat(16)}`
    const entry = io.fs.entries.get(path)!
    const legacy = { ...record, clientKeys: { ios: keys.ios, flutter: legacyKey } }
    io.fs.entries.set(path, { ...entry, content: `${JSON.stringify(legacy, null, 2)}\n` })
    const second = again(io)
    expect(await run(['init', '--non-interactive', '--env', 'dev'], second), second.output()).toBe(0)
    const after = readJson(second, path).clientKeys as Record<string, string>
    expect(Object.keys(after)).toEqual(['ios', 'android'])
    expect(after.ios).toBe(keys.ios)
    expect(after.android).toMatch(/^ck_android_[0-9a-f]{32}$/)
    expect(second.output()).toContain('New client keys for: android')
    const env = second.fs.file(envPath('dev', '.env.dev'))!.content
    expect(env).not.toContain('FLUTTER')
    expect(env).not.toContain(legacyKey)
    const setup = second.fs.file(envPath('dev', 'clients/flutter/ayumi_setup.dart'))!.content
    expect(setup).toContain(`iosClientKey: '${after.ios}'`)
    expect(setup).toContain(`androidClientKey: '${after.android}'`)
    expect(setup).not.toContain(legacyKey)
    expect(second.fs.file(path)!.content).not.toContain(legacyKey)
  })

  it('refuses a malformed Flutter key in an earlier record', async () => {
    const io = await firstRun()
    const path = envPath('dev', 'ayumi.json')
    const record = readJson(io, path)
    const entry = io.fs.entries.get(path)!
    const clientKeys = {
      ...(record.clientKeys as Record<string, string>),
      flutter: `ck_ios_${'3d'.repeat(16)}`,
    }
    io.fs.entries.set(path, { ...entry, content: JSON.stringify({ ...record, clientKeys }) })
    const second = again(io)
    expect(await run(['init', '--non-interactive', '--env', 'dev'], second)).toBe(2)
    expect(second.output()).toContain('clientKeys.flutter')
  })

  it('refuses to change the cloud, the time zone, the project or the region', async () => {
    const io = await firstRun(AWS)
    for (const extra of [
      ['--cloud', 'gcp', '--gcp-project', 'example-project-1'],
      ['--timezone', 'UTC'],
      ['--project', 'shop'],
      ['--region', 'us-east-1'],
    ]) {
      const next = again(io)
      expect(await run(['init', '--non-interactive', '--env', 'stg', ...extra], next)).toBe(2)
      expect(next.stderr.join('\n')).toContain('cannot be changed')
      expect(next.fs.writes).toBe(0)
    }
  })

  it('writes the recovery values with --reset-admin and keeps the bootstrap hash', async () => {
    const io = await firstRun(AWS)
    const hashBefore = parseEnv(io.fs.file(envPath('stg', '.env.stg'))!.content).get(
      'TF_VAR_admin_password_hash',
    )
    const second = again(io, STRONG_PASSWORD)
    const code = await run(
      [
        'init',
        '--non-interactive',
        '--env',
        'stg',
        '--reset-admin',
        '--admin-email',
        'rescue@example.com',
        '--admin-password-stdin',
      ],
      second,
    )
    expect(code, second.output()).toBe(0)
    const env = parseEnv(second.fs.file(envPath('stg', '.env.stg'))!.content)
    expect(env.get('TF_VAR_admin_password_hash')).toBe(hashBefore)
    expect(await verifyPassword(STRONG_PASSWORD, env.get('TF_VAR_recovery_password_hash')!)).toBe(true)
    expect(second.fs.file(envPath('stg', 'aws.tfvars'))!.content).toContain(
      'recovery_owner_email    = "rescue@example.com"',
    )
    expect(readJson(second, envPath('stg', 'ayumi.json')).adminEmail).toBe(ADMIN_EMAIL)
    expect(second.output()).not.toContain(STRONG_PASSWORD)

    const third = again(second)
    expect(await run(['init', '--non-interactive', '--env', 'stg'], third)).toBe(0)
    expect(
      parseEnv(third.fs.file(envPath('stg', '.env.stg'))!.content).get('TF_VAR_recovery_password_hash'),
    ).toBe(env.get('TF_VAR_recovery_password_hash'))
  })

  it('raises secret_versions for every new password hash and keeps raised numbers', async () => {
    const io = await firstRun(AWS)
    const versionsOf = (memory: MemoryIo) =>
      readJson(memory, envPath('stg', 'ayumi.json')).secretVersions as Record<string, number>
    const tfvarsOf = (memory: MemoryIo) => memory.fs.file(envPath('stg', 'aws.tfvars'))!.content
    expect(versionsOf(io)).toEqual({
      token: 1,
      identity: 1,
      edge: 1,
      admin_password: 1,
      recovery_password: 1,
      oidc_client_secret: 1,
    })
    expect(tfvarsOf(io)).toMatch(/^secret_versions\s+= \{\n {2}token {14}= 1\n/m)
    const reset = [
      'init',
      '--non-interactive',
      '--env',
      'stg',
      '--reset-admin',
      '--admin-email',
      'rescue@example.com',
    ]
    const first = again(io)
    expect(await run(reset, first), first.output()).toBe(0)
    expect(versionsOf(first).recovery_password).toBe(2)
    expect(first.output()).toContain('secret_versions.recovery_password is raised to 2')
    const second = again(first)
    expect(await run(reset, second), second.output()).toBe(0)
    expect(versionsOf(second).recovery_password).toBe(3)
    expect(tfvarsOf(second)).toMatch(/recovery_password {2}= 3/)
    const edited = again(second)
    edited.fs.addFile(envPath('stg', 'aws.tfvars'), tfvarsOf(second).replace(/edge( +)= 1/, 'edge$1= 4'))
    expect(await run(['init', '--non-interactive', '--env', 'stg'], edited), edited.output()).toBe(0)
    expect(versionsOf(edited)).toEqual({
      token: 1,
      identity: 1,
      edge: 4,
      admin_password: 1,
      recovery_password: 3,
      oidc_client_secret: 1,
    })
    expect(tfvarsOf(edited)).toMatch(/edge {15}= 4/)
    const newAdmin = again(edited, STRONG_PASSWORD)
    expect(
      await run(['init', '--non-interactive', '--env', 'stg', '--admin-password-stdin'], newAdmin),
      newAdmin.output(),
    ).toBe(0)
    expect(versionsOf(newAdmin).admin_password).toBe(2)
  })

  it('writes local recovery variables and generates the recovery password when none is given', async () => {
    const io = await firstRun()
    const second = again(io)
    const code = await run(
      ['init', '--non-interactive', '--env', 'dev', '--reset-admin', '--admin-email', 'rescue@example.com'],
      second,
    )
    expect(code, second.output()).toBe(0)
    const env = parseEnv(second.fs.file(envPath('dev', '.env.dev'))!.content)
    const password = passwordIn(second, 'dev')
    expect(env.get('AYUMI_RECOVERY_OWNER_EMAIL')).toBe('rescue@example.com')
    expect(await verifyPassword(password, env.get('AYUMI_RECOVERY_PASSWORD_HASH')!)).toBe(true)
  })

  it('writes every generated password with its address when two are generated in one run', async () => {
    const io = await firstRun()
    const second = again(io)
    second.fs.entries.delete(envPath('dev', '.env.dev'))
    second.fs.entries.delete(envPath('dev', 'initial-password.txt'))
    const code = await run(
      ['init', '--non-interactive', '--env', 'dev', '--reset-admin', '--admin-email', 'rescue@example.com'],
      second,
    )
    expect(code, second.output()).toBe(0)
    const env = parseEnv(second.fs.file(envPath('dev', '.env.dev'))!.content)
    const passwords = generatedPasswords(second, 'dev')
    expect([...passwords.keys()]).toEqual([ADMIN_EMAIL, 'rescue@example.com'])
    expect(
      await verifyPassword(passwords.get(ADMIN_EMAIL)!, env.get('AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH')!),
    ).toBe(true)
    expect(
      await verifyPassword(passwords.get('rescue@example.com')!, env.get('AYUMI_RECOVERY_PASSWORD_HASH')!),
    ).toBe(true)
    for (const password of passwords.values()) expect(second.output()).not.toContain(password)
  })

  it('refuses --reset-admin for an environment that does not exist and without an address', async () => {
    const io = new MemoryIo()
    expect(await run(['init', ...localArgs(), '--reset-admin'], io)).toBe(2)
    expect(io.stderr.join('')).toContain('--reset-admin')
    const existing = again(await firstRun())
    expect(await run(['init', '--non-interactive', '--env', 'dev', '--reset-admin'], existing)).toBe(2)
    expect(existing.stderr.join('')).toContain('--admin-email')
  })

  it('takes the settings without flags from ayumi.json', async () => {
    const io = await firstRun(AWS)
    const path = envPath('stg', 'ayumi.json')
    const record = readJson(io, path)
    const edited = {
      ...record,
      eventRetentionDays: 30,
      profileRetentionDays: 60,
      counterShards: 8,
      liveFeed: 'off',
      piiKeys: ['secret_note'],
      urlQueryAllowlist: ['ref'],
      urlPathRedact: ['/orders/*'],
      uploadedImageTotalMb: 0,
    }
    const second = again(io)
    second.fs.addFile(path, JSON.stringify(edited))
    expect(await run(['init', '--non-interactive', '--env', 'stg'], second), second.output()).toBe(0)
    const tfvars = second.fs.file(envPath('stg', 'aws.tfvars'))!.content
    expect(tfvars).toMatch(/event_retention_days\s+= 30/)
    expect(tfvars).toMatch(/counter_shards\s+= 8/)
    expect(tfvars).toMatch(/live_feed\s+= "off"/)
    expect(tfvars).toMatch(/pii_keys\s+= \["secret_note"\]/)
    expect(tfvars).toMatch(/url_path_redact\s+= \["\/orders\/\*"\]/)
    expect(tfvars).toMatch(/uploaded_image_total_mb\s+= 0/)
  })

  it('reads a record written before the image total existed and writes the default', async () => {
    const io = await firstRun(AWS)
    const path = envPath('stg', 'ayumi.json')
    const record = readJson(io, path)
    expect(record.uploadedImageTotalMb).toBe(100)
    delete record.uploadedImageTotalMb
    const older = again(io)
    older.fs.addFile(path, JSON.stringify(record))
    expect(await run(['init', '--non-interactive', '--env', 'stg'], older), older.output()).toBe(0)
    expect(readJson(older, path).uploadedImageTotalMb).toBe(100)
    expect(older.fs.file(envPath('stg', 'aws.tfvars'))!.content).toMatch(/uploaded_image_total_mb\s+= 100/)
  })

  it.each([
    ['an unknown field', { extra: true }, 'extra'],
    ['a malformed value', { counterShards: 99 }, 'counterShards'],
    ['an image total above the maximum', { uploadedImageTotalMb: 1001 }, 'uploadedImageTotalMb'],
    ['a fractional image total', { uploadedImageTotalMb: 1.5 }, 'uploadedImageTotalMb'],
    ['a prototype key', JSON.parse('{"__proto__": {"cloud": "local"}}') as object, '__proto__'],
    ['another environment', { env: 'prod' }, 'env'],
    ['a client key of another platform', { clientKeys: { web: `ck_ios_${'0'.repeat(32)}` } }, 'clientKeys'],
  ])('refuses ayumi.json with %s', async (_label, change, field) => {
    const io = await firstRun(AWS)
    const path = envPath('stg', 'ayumi.json')
    const second = again(io)
    second.fs.addFile(path, JSON.stringify({ ...readJson(io, path), ...change }))
    expect(await run(['init', '--non-interactive', '--env', 'stg'], second)).toBe(2)
    expect(second.stderr.join('')).toContain(field)
    expect(second.fs.writes).toBe(0)
  })

  it('says so before replacing a generated file that was edited, and an environment file with foreign entries', async () => {
    const io = await firstRun(AWS)
    const second = again(io)
    second.fs.addFile(envPath('stg', 'clients/web/ayumi.mjs'), 'export {}\n')
    second.fs.addFile(
      envPath('stg', '.env.stg'),
      `${second.fs.file(envPath('stg', '.env.stg'))!.content}OTHER_TOOL_TOKEN='abc'\n`,
      0o600,
    )
    expect(await run(['init', '--non-interactive', '--env', 'stg'], second)).toBe(0)
    expect(second.output()).toContain(
      'environments/stg/clients/web/ayumi.mjs was changed after init wrote it',
    )
    expect(second.output()).toContain('OTHER_TOOL_TOKEN')
    expect(second.output()).not.toContain("'abc'")
  })

  it('sets a new password when the environment file is gone', async () => {
    const io = await firstRun(AWS)
    const second = again(io)
    second.fs.entries.delete(envPath('stg', '.env.stg'))
    second.fs.entries.delete(envPath('stg', 'initial-password.txt'))
    expect(await run(['init', '--non-interactive', '--env', 'stg'], second)).toBe(0)
    expect(second.output()).toContain('No stored password hash was found')
    expect(second.fs.file(envPath('stg', 'initial-password.txt'))).toBeDefined()
  })

  it('checks stored origins again when a local environment moves off loopback', async () => {
    const io = again(await firstRun())
    const code = await run(
      ['init', '--non-interactive', '--env', 'dev', '--public-url', 'https://ayumi.example.com'],
      io,
    )
    expect(code).toBe(2)
    expect(io.stderr.join('')).toContain('--allowed-origins')
    expect(io.fs.writes).toBe(0)
  })

  it('names the entries of a local environment file that the run drops, without their values', async () => {
    const io = await firstRun()
    const second = again(io)
    const path = envPath('dev', '.env.dev')
    second.fs.addFile(path, `${second.fs.file(path)!.content}AYUMI_LOG_LEVEL='debug'\n`, 0o600)
    expect(await run(['init', '--non-interactive', '--env', 'dev'], second)).toBe(0)
    expect(second.output()).toContain('AYUMI_LOG_LEVEL')
    expect(second.output()).not.toContain("'debug'")
  })

  it('takes the recovery address from --admin-email in interactive mode too', async () => {
    const io = await firstRun(AWS)
    const second = new MemoryIo({
      interactive: true,
      answers: [
        { kind: 'confirm', value: false },
        { kind: 'text', value: '' },
        { kind: 'password', value: STRONG_PASSWORD },
        { kind: 'password', value: STRONG_PASSWORD },
        { kind: 'confirm', value: true },
      ],
    })
    for (const [path, entry] of io.fs.entries) second.fs.entries.set(path, { ...entry })
    const code = await run(
      ['init', '--env', 'stg', '--reset-admin', '--admin-email', 'rescue@example.com'],
      second,
    )
    expect(code, second.output()).toBe(0)
    expect(readJson(second, envPath('stg', 'ayumi.json')).recoveryOwnerEmail).toBe('rescue@example.com')
    expect(second.asked).not.toContain('E-mail address of the owner to recover')
  })
})
