import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { verifyPassword } from '@ayumi-cx/core/node'
import { describe, expect, it } from 'vitest'
import { ADMIN_EMAIL, envPath, init, parseEnv, passwordIn, readJson } from '../support/run.js'

type HclType = 'string' | 'number' | 'bool' | 'list(string)' | 'map(string)' | 'map(number)'

interface Declared {
  readonly type: string
  readonly required: boolean
  readonly ephemeral: boolean
}

function declaredVariables(cloud: string): Map<string, Declared> {
  const path = fileURLToPath(new URL(`../../../../infra/${cloud}/variables.tf`, import.meta.url))
  const text = readFileSync(path, 'utf8')
  const variables = new Map<string, Declared>()
  const blocks = text.split(/^variable "/m).slice(1)
  for (const block of blocks) {
    const name = block.slice(0, block.indexOf('"'))
    const body = block.slice(0, block.search(/^\}/m))
    const type = /^\s*type\s*=\s*(.+)$/m.exec(body)?.[1]?.trim() ?? ''
    variables.set(name, {
      type,
      required: !/^\s*default\s*=/m.test(body),
      ephemeral: /^\s*ephemeral\s*=\s*true/m.test(body),
    })
  }
  return variables
}

function tfvarsTypes(content: string): Map<string, HclType> {
  const types = new Map<string, HclType>()
  const lines = content.trimEnd().split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    const match = /^([a-z_]+)\s+= (.*)$/.exec(line)
    if (match === null) throw new Error(`unexpected tfvars line: ${line}`)
    const [, name, value] = match as unknown as [string, string, string]
    if (value === '{') {
      const entries: string[] = []
      for (index += 1; lines[index] !== '}'; index += 1) entries.push(lines[index]!)
      const numeric = entries.length > 0 && entries.every((entry) => /= [0-9]+$/.test(entry))
      types.set(name, numeric ? 'map(number)' : 'map(string)')
    } else if (value.startsWith('"')) types.set(name, 'string')
    else if (value.startsWith('[')) types.set(name, 'list(string)')
    else if (value === 'true' || value === 'false') types.set(name, 'bool')
    else if (/^[0-9]+$/.test(value)) types.set(name, 'number')
    else throw new Error(`unknown value in ${line}`)
  }
  return types
}

const CLOUD_ARGS: Readonly<Record<string, string[]>> = {
  aws: [],
  gcp: ['--gcp-project', 'example-project-1'],
  azure: ['--azure-subscription', '01234567-89ab-cdef-0123-456789abcdef'],
}

function cloudArgs(cloud: string, env = 'stg'): string[] {
  return [
    '--non-interactive',
    '--cloud',
    cloud,
    '--env',
    env,
    '--clients',
    'web,ios',
    '--allowed-origins',
    'https://www.example.com',
    '--admin-email',
    ADMIN_EMAIL,
    ...(CLOUD_ARGS[cloud] ?? []),
  ]
}

describe.each(['aws', 'gcp', 'azure'])('init for %s', (cloud) => {
  it('writes a .tfvars whose names and types match the stack variables', async () => {
    const { io, code } = await init(cloudArgs(cloud))
    expect(code, io.output()).toBe(0)
    const file = io.fs.file(envPath('stg', `${cloud}.tfvars`))!
    expect(file.mode).toBe(0o644)
    const generated = tfvarsTypes(file.content)
    const declared = declaredVariables(cloud)
    for (const [name, type] of generated) {
      expect(declared.get(name)?.type, name).toBe(type)
    }
    for (const [name, variable] of declared) {
      if (!variable.required) continue
      if (variable.ephemeral) continue
      expect(generated.has(name), name).toBe(true)
    }
    for (const name of [
      'env',
      'env_kind',
      'project',
      'region',
      'admin_email',
      'timezone',
      'mfa',
      'publish_approval',
      'identity_verification',
      'live_feed',
      'allowed_origins',
      'admin_allowed_addresses',
      'asset_origins',
      'link_schemes',
      'pii_keys',
      'pii_plain_keys',
      'url_query_allowlist',
      'url_path_redact',
      'event_retention_days',
      'profile_retention_days',
      'counter_shards',
      'uploaded_image_total_mb',
      'client_keys',
    ]) {
      expect(generated.has(name), name).toBe(true)
    }
    expect(file.content).not.toMatch(/scrypt|password_hash/i)
    expect(
      file.content.replace(/^secret_versions\s+= \{$/m, '').replace(/^ {2}oidc_client_secret = \d+$/m, ''),
    ).not.toMatch(/secret/i)
    expect(generated.get('secret_versions')).toBe('map(number)')
  })

  it('writes push variables that the stack declares with the same types', async () => {
    const audience =
      '//iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/ayumi/providers/ayumi-stg'
    const federated = cloud === 'gcp' ? [] : ['--push-wif-audience', audience]
    const { io, code } = await init([
      ...cloudArgs(cloud),
      '--push-fcm-project',
      'example-app-1',
      ...federated,
    ])
    expect(code, io.output()).toBe(0)
    const generated = tfvarsTypes(io.fs.file(envPath('stg', `${cloud}.tfvars`))!.content)
    const declared = declaredVariables(cloud)
    const pushNames = [...generated.keys()].filter((name) => name.startsWith('push_'))
    expect(pushNames.length).toBeGreaterThanOrEqual(5)
    for (const name of pushNames) expect(declared.get(name)?.type, name).toBe(generated.get(name))
  })

  it('passes the iOS and Android keys of the Flutter client to the stack', async () => {
    const args = cloudArgs(cloud).map((value) => (value === 'web,ios' ? 'web,flutter' : value))
    const { io, code } = await init(args)
    expect(code, io.output()).toBe(0)
    const content = io.fs.file(envPath('stg', `${cloud}.tfvars`))!.content
    const block = /^client_keys\s+= \{\n((?:.*\n)*?)\}$/m.exec(content)?.[1] ?? ''
    expect(
      block
        .split('\n')
        .filter(Boolean)
        .map((line) => line.trim().split(/\s/)[0]),
    ).toEqual(['web', 'ios', 'android'])
    expect(content).not.toContain('flutter')
  })

  it('writes only the password hash to the environment file and no snippet before the public URL', async () => {
    const { io, code } = await init(cloudArgs(cloud))
    expect(code).toBe(0)
    const env = parseEnv(io.fs.file(envPath('stg', '.env.stg'))!.content)
    expect([...env.keys()]).toEqual(['TF_VAR_admin_password_hash'])
    const password = passwordIn(io, 'stg')
    expect(await verifyPassword(password, env.get('TF_VAR_admin_password_hash')!)).toBe(true)
    expect(io.fs.file(envPath('stg', 'clients/web/snippet.html'))).toBeUndefined()
    expect(io.fs.file(envPath('stg', 'clients/ios/AyumiSetup.swift'))).toBeUndefined()
    expect(io.fs.file(envPath('stg', 'clients/ios/Ayumi.swift'))).toBeDefined()
    expect(io.output()).toContain('--public-url')
  })

  it('prints the deployment commands of the chosen cloud', async () => {
    const { io } = await init(cloudArgs(cloud))
    const output = io.output()
    expect(output).toContain('set -a; . environments/stg/.env.stg; set +a')
    expect(output).toContain('export TF_DATA_DIR="$PWD/environments/stg/.terraform"')
    expect(output).toContain(
      `terraform -chdir=infra/${cloud} init -backend-config="path=$PWD/environments/stg/terraform.tfstate"`,
    )
    expect(output).toContain(
      `terraform -chdir=infra/${cloud} apply -var-file="$PWD/environments/stg/${cloud}.tfvars"`,
    )
    expect(output).toContain(`node packages/cli/dist/index.js init --env stg --public-url`)
    if (cloud === 'aws') expect(output).not.toContain('-target=')
    else {
      expect(output).toContain('-target=')
      expect(output).toContain('docker build --platform linux/amd64 -f packages/api/Dockerfile')
      expect(output).toContain('-var api_image_tag=')
    }
  })

  it('writes the setup files after a second run with the public URL and keeps keys and hash', async () => {
    const first = await init(cloudArgs(cloud))
    const io = first.io
    const before = readJson(io, envPath('stg', 'ayumi.json'))
    const envBefore = io.fs.file(envPath('stg', '.env.stg'))!.content
    const { run } = await import('../support/run.js')
    const code = await run(
      ['init', '--non-interactive', '--env', 'stg', '--public-url', 'https://ayumi.example.com'],
      io,
    )
    expect(code, io.output()).toBe(0)
    const after = readJson(io, envPath('stg', 'ayumi.json'))
    expect(after.clientKeys).toEqual(before.clientKeys)
    expect(after.publicUrl).toBe('https://ayumi.example.com')
    expect(io.fs.file(envPath('stg', '.env.stg'))!.content).toBe(envBefore)
    const snippet = io.fs.file(envPath('stg', 'clients/web/snippet.html'))!.content
    const webKey = (before.clientKeys as Record<string, string>).web!
    expect(snippet).toContain(webKey)
    expect(snippet).toMatch(/src="https:\/\/ayumi\.example\.com\/ayumi-[0-9.]+\.js" integrity="sha384-/)
    expect(io.fs.file(envPath('stg', 'clients/ios/AyumiSetup.swift'))!.content).toContain(
      'URL(string: "https://ayumi.example.com")',
    )
  })
})
