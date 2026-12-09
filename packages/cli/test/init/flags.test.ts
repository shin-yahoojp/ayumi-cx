import { verifyPassword } from '@ayumi-cx/core/node'
import { describe, expect, it } from 'vitest'
import { suggestKind } from '../../src/init/model.js'
import { MemoryIo } from '../support/memory-io.js'
import {
  ADMIN_EMAIL,
  STRONG_PASSWORD,
  envPath,
  init,
  localArgs,
  parseEnv,
  readJson,
  run,
} from '../support/run.js'

const SUBSCRIPTION = '01234567-89ab-cdef-0123-456789abcdef'
const ARN = 'arn:aws:acm:us-east-1:123456789012:certificate/01234567-89ab-cdef-0123-456789abcdef'

function base(cloud: string, env = 'stg'): string[] {
  return [
    '--non-interactive',
    '--cloud',
    cloud,
    '--env',
    env,
    '--clients',
    'ios',
    '--admin-email',
    ADMIN_EMAIL,
    ...(env.startsWith('prod') ? ['--admin-allowed-addresses', '203.0.113.0/24'] : []),
  ]
}

async function expectInvalid(argv: string[], fragment: string, options = {}): Promise<MemoryIo> {
  const { io, code } = await init(argv, options)
  expect(code, io.output()).toBe(2)
  expect(io.stderr.join('\n')).toContain(fragment)
  expect(io.fs.writes).toBe(0)
  return io
}

describe('argument parsing', () => {
  it.each([
    [['--bogus'], '--bogus'],
    [['--env', 'dev', '--env', 'qa'], '--env'],
    [['--env'], '--env'],
    [['--dry-run=yes'], '--dry-run'],
    [['extra'], 'extra'],
  ])('refuses %j with exit code 2', async (argv, fragment) => {
    await expectInvalid(argv, fragment)
  })

  it('accepts --flag=value', async () => {
    const argv = localArgs().filter((value) => value !== '--env' && value !== 'dev')
    const { io, code } = await init([...argv, '--env=dev'])
    expect(code, io.output()).toBe(0)
  })

  it('prints help and version and handles commands', async () => {
    const io = new MemoryIo()
    expect(await run(['--help'], io)).toBe(0)
    expect(await run(['--version'], io)).toBe(0)
    expect(io.stdout).toContain('0.1.5')
    expect(await run(['init', '--help'], io)).toBe(0)
    expect(io.stdout.join('\n')).toContain('--certificate-arn')
    expect(await run([], io)).toBe(2)
    expect(await run(['deploy'], io)).toBe(2)
    expect(await run(['init', '--lang', 'fr'], io)).toBe(2)
  })

  it('writes messages in Japanese with --lang ja and from a Japanese locale', async () => {
    const flagged = await expectInvalid(['--non-interactive', '--lang', 'ja'], '--env')
    expect(flagged.stderr.join('')).toContain('必要です')
    const located = await expectInvalid(['--non-interactive'], '--env', { locale: 'ja_JP.UTF-8' })
    expect(located.stderr.join('')).toContain('必要です')
    const english = await expectInvalid(['--non-interactive', '--lang', 'en'], '--env', {
      locale: 'ja_JP.UTF-8',
    })
    expect(english.stderr.join('')).toContain('is required')
  })
})

describe('non-interactive validation', () => {
  it.each([
    ['--env', ['--non-interactive', '--cloud', 'local']],
    ['--cloud', ['--non-interactive', '--env', 'dev']],
    ['--clients', ['--non-interactive', '--env', 'dev', '--cloud', 'local']],
    ['--admin-email', ['--non-interactive', '--env', 'dev', '--cloud', 'local', '--clients', 'ios']],
    ['--allowed-origins', ['--non-interactive', '--env', 'dev', '--cloud', 'local', '--clients', 'web']],
    ['--gcp-project', base('gcp')],
    ['--azure-subscription', base('azure')],
  ])('names the missing flag %s', async (flag, argv) => {
    await expectInvalid(argv, flag)
  })

  it.each([
    ['--cloud', 'heroku'],
    ['--env', 'Prod'],
    ['--env', 'a'],
    ['--env', 'dev--x'],
    ['--kind', 'live'],
    ['--project', 'Ayumi'],
    ['--region', 'tokyo'],
    ['--clients', 'web,desktop'],
    ['--clients', ''],
    ['--allowed-origins', 'https://*.example.com'],
    ['--allowed-origins', 'https://www.example.com/path'],
    ['--allowed-origins', 'http://www.example.com'],
    ['--link-schemes', 'javascript'],
    ['--link-schemes', 'https'],
    ['--asset-origins', 'ftp://images.example.com'],
    ['--timezone', 'Mars/Olympus'],
    ['--admin-email', 'not-an-address'],
    ['--admin-email', "o'neil@example.com"],
    ['--mfa', 'never'],
    ['--approval', 'sometimes'],
    ['--identity-verification', 'maybe'],
    ['--public-url', 'http://ayumi.example.com'],
    ['--public-url', 'https://ayumi.example.com/path'],
  ])('refuses %s %j with exit code 2', async (flag, value) => {
    const argv = [...base('aws'), '--allowed-origins', 'https://www.example.com']
    const replaced = argv.includes(flag)
      ? argv.map((entry, index) => (argv[index - 1] === flag ? value : entry))
      : [...argv, flag, value]
    await expectInvalid(replaced, flag)
  })

  it('requires admin address ranges for production and refuses an empty or malformed list', async () => {
    const withoutRanges = base('aws', 'prod').slice(0, -2)
    const args = [...withoutRanges, '--domain', 'ayumi.example.com', '--certificate-arn', ARN]
    await expectInvalid(args, '--admin-allowed-addresses')
    await expectInvalid([...args, '--admin-allowed-addresses', ''], '0.0.0.0/0,::/0')
    for (const value of ['203.0.113.7/24', '203.0.113.7', '2001:db8::1/64', '010.0.0.0/8', 'any']) {
      await expectInvalid([...args, '--admin-allowed-addresses', value], '--admin-allowed-addresses')
    }
    const many = Array.from({ length: 51 }, (_, n) => `192.0.2.${n}/32`).join(',')
    await expectInvalid([...args, '--admin-allowed-addresses', many], '--admin-allowed-addresses')
    const all = await init([...args, '--admin-allowed-addresses', '0.0.0.0/0, ::/0'])
    expect(all.code, all.io.output()).toBe(0)
    expect(readJson(all.io, envPath('prod', 'ayumi.json')).adminAllowedAddresses).toEqual([
      '0.0.0.0/0',
      '::/0',
    ])
    expect(all.io.fs.file(envPath('prod', 'aws.tfvars'))!.content).toMatch(
      /admin_allowed_addresses\s+= \["0\.0\.0\.0\/0", "::\/0"\]/,
    )
  })

  it('leaves admin address ranges optional outside production and passes them on when given', async () => {
    const open = await init(base('gcp', 'dev').concat('--gcp-project', 'example-project-1'))
    expect(open.code, open.io.output()).toBe(0)
    expect(readJson(open.io, envPath('dev', 'ayumi.json')).adminAllowedAddresses).toEqual([])
    expect(open.io.fs.file(envPath('dev', 'gcp.tfvars'))!.content).toMatch(/admin_allowed_addresses\s+= \[\]/)
    const local = await init([...localArgs(), '--admin-allowed-addresses', '127.0.0.1/32,::1/128'])
    expect(local.code, local.io.output()).toBe(0)
    const env = parseEnv(local.io.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(env.get('AYUMI_ADMIN_ALLOWED_ADDRESSES')).toBe('127.0.0.1/32,::1/128')
  })

  it('requires admin address ranges for a local production environment too', async () => {
    const kind = [...localArgs(), '--kind', 'production']
    await expectInvalid(kind, '--admin-allowed-addresses')
    const ok = await init([...kind, '--admin-allowed-addresses', '127.0.0.1/32'])
    expect(ok.code, ok.io.output()).toBe(0)
    const env = parseEnv(ok.io.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(env.get('AYUMI_ENV_KIND')).toBe('production')
    expect(env.get('AYUMI_ADMIN_ALLOWED_ADDRESSES')).toBe('127.0.0.1/32')
  })

  it('requires a domain and a certificate on aws for production', async () => {
    await expectInvalid([...base('aws', 'prod')], '--domain')
    await expectInvalid([...base('aws', 'prod'), '--domain', 'ayumi.example.com'], '--certificate-arn')
    await expectInvalid([...base('aws'), '--certificate-arn', ARN], '--domain')
    await expectInvalid(
      [...base('aws'), '--domain', 'ayumi.example.com', '--certificate-arn', 'arn:aws:acm:eu-west-1:1'],
      '--certificate-arn',
    )
    const { io, code } = await init([
      ...base('aws', 'prod'),
      '--domain',
      'ayumi.example.com',
      '--certificate-arn',
      ARN,
    ])
    expect(code, io.output()).toBe(0)
    const tfvars = io.fs.file(envPath('prod', 'aws.tfvars'))!.content
    expect(tfvars).toContain('custom_domain           = "ayumi.example.com"')
    expect(tfvars).toContain(`acm_certificate_arn     = "${ARN}"`)
    expect(readJson(io, envPath('prod', 'ayumi.json')).publicUrl).toBe('https://ayumi.example.com')
    expect(io.fs.file(envPath('prod', 'clients/ios/AyumiSetup.swift'))).toBeDefined()
    expect(io.output()).toContain('output dns_records')
  })

  it('requires a domain on gcp when the edge is on, and the edge defaults to on for production', async () => {
    const gcp = [...base('gcp', 'prod'), '--gcp-project', 'example-project-1']
    await expectInvalid(gcp, '--domain')
    await expectInvalid([...base('gcp'), '--gcp-project', 'example-project-1', '--edge', 'on'], '--domain')
    const off = await init([...gcp, '--edge', 'off'])
    expect(off.code, off.io.output()).toBe(0)
    expect(off.io.fs.file(envPath('prod', 'gcp.tfvars'))!.content).toMatch(/enable_edge\s+= false/)
    const on = await init([...gcp, '--domain', 'ayumi.example.com'])
    expect(on.code, on.io.output()).toBe(0)
    expect(on.io.fs.file(envPath('prod', 'gcp.tfvars'))!.content).toMatch(/enable_edge\s+= true/)
  })

  it('refuses a custom domain on azure without the edge', async () => {
    const azure = [...base('azure'), '--azure-subscription', SUBSCRIPTION]
    await expectInvalid([...azure, '--domain', 'ayumi.example.com'], '--edge on')
    const { code, io } = await init([...azure, '--domain', 'ayumi.example.com', '--edge', 'on'])
    expect(code, io.output()).toBe(0)
  })

  it('writes an existing edge policy of the form of each cloud and refuses any other', async () => {
    const webAcl =
      'arn:aws:wafv2:us-east-1:123456789012:global/webacl/shop-edge/01234567-89ab-cdef-0123-456789abcdef'
    const aws = await init([...base('aws'), '--waf-policy-id', webAcl])
    expect(aws.code, aws.io.output()).toBe(0)
    expect(readJson(aws.io, envPath('stg', 'ayumi.json')).wafPolicyId).toBe(webAcl)
    expect(aws.io.fs.file(envPath('stg', 'aws.tfvars'))!.content).toContain(
      `waf_policy_id           = "${webAcl}"`,
    )
    for (const value of [
      webAcl.replace('us-east-1', 'ap-southeast-2'),
      webAcl.replace('global', 'regional'),
      'shop-edge',
    ]) {
      await expectInvalid([...base('aws'), '--waf-policy-id', value], '--waf-policy-id')
    }

    const gcp = [...base('gcp'), '--gcp-project', 'example-project-1']
    const policy = 'projects/example-project-1/global/securityPolicies/shop-edge'
    await expectInvalid([...gcp, '--waf-policy-id', policy], '--edge on')
    await expectInvalid([...gcp, '--edge', 'on', '--waf-policy-id', webAcl], '--waf-policy-id')
    const withEdge = await init([
      ...gcp,
      '--edge',
      'on',
      '--domain',
      'ayumi.example.com',
      '--waf-policy-id',
      policy,
    ])
    expect(withEdge.code, withEdge.io.output()).toBe(0)
    expect(withEdge.io.fs.file(envPath('stg', 'gcp.tfvars'))!.content).toContain(`"${policy}"`)

    const azure = [...base('azure'), '--azure-subscription', SUBSCRIPTION, '--edge', 'on']
    const firewall = `/subscriptions/${SUBSCRIPTION}/resourceGroups/shop-edge/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/shopEdge`
    await expectInvalid([...azure, '--waf-policy-id', policy], '--waf-policy-id')
    const front = await init([...azure, '--waf-policy-id', firewall])
    expect(front.code, front.io.output()).toBe(0)
    expect(readJson(front.io, envPath('stg', 'ayumi.json')).wafPolicyId).toBe(firewall)
  })

  it('leaves the edge policy empty unless one is named', async () => {
    const { code, io } = await init(base('aws'))
    expect(code, io.output()).toBe(0)
    expect(readJson(io, envPath('stg', 'ayumi.json')).wafPolicyId).toBeNull()
    expect(io.fs.file(envPath('stg', 'aws.tfvars'))!.content).toMatch(/waf_policy_id\s+= ""/)
  })

  it.each([
    ['--edge', ['--edge', 'on'], 'aws'],
    ['--edge', ['--edge', 'off'], 'local'],
    ['--gcp-project', ['--gcp-project', 'example-project-1'], 'aws'],
    ['--azure-subscription', ['--azure-subscription', SUBSCRIPTION], 'gcp'],
    ['--certificate-arn', ['--certificate-arn', ARN], 'azure'],
    ['--region', ['--region', 'ap-northeast-1'], 'local'],
    ['--project', ['--project', 'shop'], 'local'],
    ['--domain', ['--domain', 'ayumi.example.com'], 'local'],
    [
      '--waf-policy-id',
      ['--waf-policy-id', 'projects/example-project-1/global/securityPolicies/shop-edge'],
      'local',
    ],
  ])('refuses %s where it does not apply', async (flag, extra, cloud) => {
    const argv = [...base(cloud), ...extra]
    if (cloud === 'gcp') argv.push('--gcp-project', 'example-project-1')
    if (cloud === 'azure') argv.push('--azure-subscription', SUBSCRIPTION)
    await expectInvalid(argv, flag)
  })

  it('refuses a public URL that differs from the custom domain', async () => {
    await expectInvalid(
      [
        ...base('aws'),
        '--domain',
        'ayumi.example.com',
        '--certificate-arn',
        ARN,
        '--public-url',
        'https://other.example.com',
      ],
      'https://ayumi.example.com',
    )
  })

  it('accepts http origins only for a local environment on a loopback URL', async () => {
    const local = await init(localArgs())
    expect(local.code).toBe(0)
    const remote = [...localArgs(), '--public-url', 'https://ayumi.example.com']
    await expectInvalid(remote, '--allowed-origins')
    const remoteHttp = [
      ...localArgs().slice(0, -4),
      '--admin-email',
      ADMIN_EMAIL,
      '--public-url',
      'http://ayumi.example.com',
    ]
    await expectInvalid(remoteHttp, '--public-url')
  })

  it('uses the port of a local public URL', async () => {
    const { io, code } = await init([...localArgs(), '--public-url', 'http://127.0.0.1:9000'])
    expect(code, io.output()).toBe(0)
    const env = parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(env.get('PORT')).toBe('9000')
    expect(env.get('AYUMI_PUBLIC_URL')).toBe('http://127.0.0.1:9000')
  })

  it('applies the defaults of the table', async () => {
    const { io, code } = await init(base('aws'))
    expect(code, io.output()).toBe(0)
    const record = readJson(io, envPath('stg', 'ayumi.json'))
    expect(record).toMatchObject({
      kind: 'staging',
      project: 'ayumi',
      region: 'ap-northeast-1',
      mfa: 'required',
      approval: 'required',
      identityVerification: 'required',
      timezone: 'Asia/Tokyo',
      linkSchemes: [],
      assetOrigins: [],
      edge: null,
    })
    const gcp = await init([...base('gcp', 'dev'), '--gcp-project', 'example-project-1'])
    expect(readJson(gcp.io, envPath('dev', 'ayumi.json'))).toMatchObject({
      region: 'asia-northeast1',
      edge: 'off',
      kind: 'development',
    })
    const azure = await init([...base('azure', 'qa'), '--azure-subscription', SUBSCRIPTION.toUpperCase()])
    expect(readJson(azure.io, envPath('qa', 'ayumi.json'))).toMatchObject({
      region: 'japaneast',
      kind: 'test',
      azureSubscription: SUBSCRIPTION,
    })
  })

  it('suggests the kind from the name', () => {
    expect(suggestKind('prod')).toBe('production')
    expect(suggestKind('production2')).toBe('production')
    expect(suggestKind('stg')).toBe('staging')
    expect(suggestKind('staging')).toBe('staging')
    expect(suggestKind('uat')).toBe('staging')
    expect(suggestKind('test')).toBe('test')
    expect(suggestKind('testing')).toBe('test')
    expect(suggestKind('qa')).toBe('test')
    expect(suggestKind('dev')).toBe('development')
    expect(suggestKind('uat2')).toBe('development')
  })

  it('uses UTC when the system time zone is not accepted', async () => {
    const { io, code } = await init(localArgs(), { timezone: 'Not/A_Zone' })
    expect(code).toBe(0)
    expect(readJson(io, envPath('dev', 'ayumi.json')).timezone).toBe('UTC')
  })
})

describe('the first administrator password', () => {
  it('reads the password from standard input in non-interactive mode', async () => {
    const { io, code } = await init([...localArgs(), '--admin-password-stdin'], {
      stdin: `${STRONG_PASSWORD}\n`,
    })
    expect(code, io.output()).toBe(0)
    const env = parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(await verifyPassword(STRONG_PASSWORD, env.get('AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH')!)).toBe(true)
    expect(io.fs.file(envPath('dev', 'initial-password.txt'))).toBeUndefined()
    expect(io.output()).not.toContain(STRONG_PASSWORD)
  })

  it.each([
    ['short', 'too-short'],
    ['reserved word', 'MyAyumiPassword-2026'],
    ['e-mail local part', 'xx-owner-yy-zz-1234'],
    ['few distinct characters', 'aaaaaaaaaaaaaaab'],
  ])('refuses a %s password from standard input', async (_label, password) => {
    const io = await expectInvalid([...localArgs(), '--admin-password-stdin'], '--admin-password-stdin', {
      stdin: password,
    })
    expect(io.output()).not.toContain(password)
  })

  it('refuses empty standard input and the flag in interactive mode', async () => {
    await expectInvalid([...localArgs(), '--admin-password-stdin'], 'standard input', { stdin: '' })
    await expectInvalid(
      [...localArgs().filter((entry) => entry !== '--non-interactive'), '--admin-password-stdin'],
      '--non-interactive',
      { interactive: true },
    )
  })

  it('refuses interactive mode without a terminal', async () => {
    await expectInvalid(
      localArgs().filter((entry) => entry !== '--non-interactive'),
      '--non-interactive',
    )
  })
})

describe('single sign-on (SEC-27, SEC-28)', () => {
  const ISSUER = 'https://id.example.com/tenant'
  const SECRET = 'client-secret-0123456789'
  const SSO = ['--oidc-issuer', ISSUER, '--oidc-client-id', 'ayumi-console']
  const STDIN = '--oidc-client-secret-stdin'

  function copy(from: MemoryIo, stdin: string | null = null): MemoryIo {
    const next = new MemoryIo({ stdin })
    for (const [path, entry] of from.fs.entries) next.fs.entries.set(path, { ...entry })
    return next
  }

  function envOf(io: MemoryIo, env: string): Map<string, string> {
    return parseEnv(io.fs.file(envPath(env, `.env.${env}`))?.content ?? '')
  }

  it('writes the settings, and the client secret only to the environment file', async () => {
    const domains = ['--oidc-allowed-domains', 'example.com,corp.example.org']
    const { io, code } = await init(
      [...localArgs(), ...SSO, STDIN, ...domains, '--password-sign-in', 'off'],
      {
        stdin: `${SECRET}\n`,
      },
    )
    expect(code, io.output()).toBe(0)
    const env = envOf(io, 'dev')
    expect(env.get('AYUMI_OIDC_ISSUER')).toBe(ISSUER)
    expect(env.get('AYUMI_OIDC_CLIENT_ID')).toBe('ayumi-console')
    expect(env.get('AYUMI_OIDC_CLIENT_SECRET')).toBe(SECRET)
    expect(env.get('AYUMI_OIDC_ALLOWED_DOMAINS')).toBe('example.com,corp.example.org')
    expect(env.get('AYUMI_PASSWORD_SIGN_IN')).toBe('off')
    const record = readJson(io, envPath('dev', 'ayumi.json'))
    expect(record).toMatchObject({
      oidcIssuer: ISSUER,
      oidcClientId: 'ayumi-console',
      oidcAllowedDomains: ['example.com', 'corp.example.org'],
      passwordSignIn: 'off',
    })
    expect(JSON.stringify(record)).not.toContain(SECRET)
    expect(io.output()).not.toContain(SECRET)
  })

  it('writes no single sign-on and keeps password sign-in on by default', async () => {
    const { io, code } = await init(localArgs())
    expect(code, io.output()).toBe(0)
    expect(envOf(io, 'dev').has('AYUMI_OIDC_ISSUER')).toBe(false)
    expect(envOf(io, 'dev').get('AYUMI_PASSWORD_SIGN_IN')).toBe('on')
    expect(readJson(io, envPath('dev', 'ayumi.json'))).toMatchObject({
      oidcIssuer: null,
      passwordSignIn: 'on',
    })
  })

  it('accepts an http issuer only on a loopback host of a local environment', async () => {
    const loopback = ['--oidc-issuer', 'http://127.0.0.1:9100', '--oidc-client-id', 'ayumi', STDIN]
    const { io, code } = await init([...localArgs(), ...loopback], { stdin: SECRET })
    expect(code, io.output()).toBe(0)
    const remote = ['--oidc-issuer', 'http://id.example.com', '--oidc-client-id', 'ayumi', STDIN]
    await expectInvalid([...localArgs(), ...remote], '--oidc-issuer', { stdin: SECRET })
    await expectInvalid([...base('aws'), ...loopback], '--oidc-issuer', { stdin: SECRET })
  })

  it.each([
    [['--oidc-issuer', 'https://id.example.com?tenant=1', '--oidc-client-id', 'a', STDIN], '--oidc-issuer'],
    [['--oidc-issuer', 'https://ID.example.com', '--oidc-client-id', 'a', STDIN], '--oidc-issuer'],
    [['--oidc-issuer', ISSUER, '--oidc-client-id', 'with space', STDIN], '--oidc-client-id'],
    [['--oidc-issuer', ISSUER, STDIN], '--oidc-client-id'],
    [['--oidc-client-id', 'ayumi'], '--oidc-issuer'],
    [['--oidc-allowed-domains', 'example.com'], '--oidc-allowed-domains'],
    [[...SSO, '--oidc-allowed-domains', 'Example.com', STDIN], '--oidc-allowed-domains'],
    [['--password-sign-in', 'off'], '--password-sign-in off'],
    [['--password-sign-in', 'no'], '--password-sign-in'],
  ])('refuses %j with exit code 2', async (flags, fragment) => {
    await expectInvalid([...localArgs(), ...flags], fragment, { stdin: SECRET })
  })

  it('refuses a missing, empty or unwritable client secret and the secret flag where it does not apply', async () => {
    await expectInvalid([...localArgs(), ...SSO], STDIN)
    await expectInvalid([...localArgs(), ...SSO, STDIN], STDIN, { stdin: '' })
    const quoted = await expectInvalid([...localArgs(), ...SSO, STDIN], STDIN, { stdin: "quote-in-it's" })
    expect(quoted.output()).not.toContain('quote-in-it')
    await expectInvalid([...localArgs(), STDIN], '--oidc-issuer', { stdin: SECRET })
    await expectInvalid([...localArgs(), ...SSO, STDIN, '--admin-password-stdin'], '--admin-password-stdin', {
      stdin: SECRET,
    })
    const interactive = localArgs().filter((entry) => entry !== '--non-interactive')
    await expectInvalid([...interactive, ...SSO, STDIN], '--non-interactive', { interactive: true })
  })

  it('passes the settings to the stack and the client secret through the environment file on a cloud', async () => {
    const { io, code } = await init(
      [...base('aws'), ...SSO, STDIN, '--oidc-allowed-domains', 'example.com'],
      {
        stdin: SECRET,
      },
    )
    expect(code, io.output()).toBe(0)
    const tfvars = io.fs.file(envPath('stg', 'aws.tfvars'))?.content ?? ''
    expect(tfvars).toMatch(/^oidc_issuer += "https:\/\/id\.example\.com\/tenant"$/m)
    expect(tfvars).toMatch(/^oidc_client_id += "ayumi-console"$/m)
    expect(tfvars).toMatch(/^oidc_allowed_domains += \["example.com"\]$/m)
    expect(tfvars).toMatch(/^password_sign_in += "on"$/m)
    expect(tfvars).not.toContain(SECRET)
    expect(envOf(io, 'stg').get('TF_VAR_oidc_client_secret')).toBe(SECRET)
  })

  it('keeps the stored secret, raises its version when replaced and removes everything with an empty issuer', async () => {
    const first = await init([...base('aws'), ...SSO, STDIN], { stdin: SECRET })
    expect(first.code, first.io.output()).toBe(0)
    const versions = (memory: MemoryIo) =>
      readJson(memory, envPath('stg', 'ayumi.json')).secretVersions as Record<string, number>
    const kept = copy(first.io)
    expect(await run(['init', '--non-interactive', '--env', 'stg'], kept), kept.output()).toBe(0)
    expect(envOf(kept, 'stg').get('TF_VAR_oidc_client_secret')).toBe(SECRET)
    expect(versions(kept).oidc_client_secret).toBe(1)
    const replaced = copy(kept, 'another-secret-value')
    const replace = ['init', '--non-interactive', '--env', 'stg', STDIN]
    expect(await run(replace, replaced), replaced.output()).toBe(0)
    expect(versions(replaced).oidc_client_secret).toBe(2)
    expect(replaced.output()).toContain('secret_versions.oidc_client_secret is raised to 2')
    const removed = copy(replaced)
    const remove = ['init', '--non-interactive', '--env', 'stg', '--oidc-issuer', '']
    expect(await run(remove, removed), removed.output()).toBe(0)
    expect(readJson(removed, envPath('stg', 'ayumi.json'))).toMatchObject({
      oidcIssuer: null,
      oidcClientId: null,
      oidcAllowedDomains: [],
    })
    expect(envOf(removed, 'stg').has('TF_VAR_oidc_client_secret')).toBe(false)
  })
})
