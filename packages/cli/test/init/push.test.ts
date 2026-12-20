import { describe, expect, it } from 'vitest'
import { MemoryIo } from '../support/memory-io.js'
import type { Answer } from '../support/memory-io.js'
import { ADMIN_EMAIL, STRONG_PASSWORD, envPath, localArgs, parseEnv, readJson, run } from '../support/run.js'

const FCM_PROJECT = 'example-app-1'
const AUDIENCE =
  '//iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/ayumi/providers/ayumi-stg'
const SERVICE_ACCOUNT = 'push-sender@example-app-1.iam.gserviceaccount.com'

const CLOUD_ARGS: Readonly<Record<string, string[]>> = {
  aws: [],
  gcp: ['--gcp-project', 'example-project-1'],
  azure: ['--azure-subscription', '01234567-89ab-cdef-0123-456789abcdef'],
}

function cloudArgs(cloud: string, clients = 'ios'): string[] {
  return [
    '--non-interactive',
    '--cloud',
    cloud,
    '--env',
    'stg',
    '--clients',
    clients,
    '--admin-email',
    ADMIN_EMAIL,
    ...(CLOUD_ARGS[cloud] ?? []),
  ]
}

async function start(argv: readonly string[]): Promise<{ io: MemoryIo; code: number }> {
  const io = new MemoryIo()
  const code = await run(['init', ...argv], io)
  return { io, code }
}

function again(io: MemoryIo, options: { interactive?: boolean; answers?: readonly Answer[] } = {}): MemoryIo {
  const next = new MemoryIo(options)
  for (const [path, entry] of io.fs.entries) next.fs.entries.set(path, { ...entry })
  return next
}

function editRecord(io: MemoryIo, path: string, change: (record: Record<string, unknown>) => void): void {
  const record = readJson(io, path)
  change(record)
  const entry = io.fs.entries.get(path)!
  io.fs.entries.set(path, { ...entry, content: `${JSON.stringify(record, null, 2)}\n` })
}

function tfvars(io: MemoryIo, cloud: string): string {
  return io.fs.file(envPath('stg', `${cloud}.tfvars`))!.content
}

function tfvarsValue(content: string, name: string): string | undefined {
  return new RegExp(`^${name}\\s+= (.*)$`, 'm').exec(content)?.[1]
}

describe('push notifications in a local environment', () => {
  it('writes the push variables with the developer credentials to the environment file', async () => {
    const { io, code } = await start([...localArgs(), '--push-fcm-project', FCM_PROJECT])
    expect(code, io.output()).toBe(0)
    const env = parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(env.get('AYUMI_PUSH_FCM_PROJECT_ID')).toBe(FCM_PROJECT)
    expect(env.get('AYUMI_PUSH_CREDENTIALS')).toBe('gcp')
    expect(env.get('AYUMI_PUSH_MAX_DEVICES')).toBe('200000')
    expect(env.get('AYUMI_PUSH_DAILY_LIMIT')).toBe('50000')
    expect(env.get('AYUMI_PUSH_TICK_MINUTES')).toBe('1')
    expect(env.get('AYUMI_PUSH_CONCURRENCY')).toBe('20')
    expect([...env.keys()].filter((name) => name.startsWith('AYUMI_PUSH_WIF'))).toEqual([])
    expect(readJson(io, envPath('dev', 'ayumi.json'))).toMatchObject({
      pushFcmProject: FCM_PROJECT,
      pushWifAudience: null,
      pushMaxDevices: 200000,
      pushTickMinutes: 1,
    })
  })

  it('writes no push variable without a project', async () => {
    const { io, code } = await start(localArgs())
    expect(code, io.output()).toBe(0)
    const content = io.fs.file(envPath('dev', '.env.dev'))!.content
    expect(content).not.toContain('AYUMI_PUSH_')
    expect(readJson(io, envPath('dev', 'ayumi.json')).pushFcmProject).toBeNull()
  })

  it('passes the limits edited in ayumi.json to the environment file', async () => {
    const { io } = await start([...localArgs(), '--push-fcm-project', FCM_PROJECT])
    const path = envPath('dev', 'ayumi.json')
    editRecord(io, path, (record) => {
      record.pushMaxDevices = 1000
      record.pushDailyLimit = 0
      record.pushTickMinutes = 15
      record.pushConcurrency = 50
    })
    const next = again(io)
    expect(await run(['init', '--non-interactive', '--env', 'dev'], next), next.output()).toBe(0)
    const env = parseEnv(next.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(env.get('AYUMI_PUSH_MAX_DEVICES')).toBe('1000')
    expect(env.get('AYUMI_PUSH_DAILY_LIMIT')).toBe('0')
    expect(env.get('AYUMI_PUSH_TICK_MINUTES')).toBe('15')
    expect(env.get('AYUMI_PUSH_CONCURRENCY')).toBe('50')
  })

  it.each([
    ['pushTickMinutes', 16],
    ['pushTickMinutes', 0],
    ['pushConcurrency', 51],
    ['pushMaxDevices', 0],
    ['pushDailyLimit', -1],
    ['pushDailyLimit', 1.5],
  ])('refuses %s = %s in ayumi.json', async (field, value) => {
    const { io } = await start([...localArgs(), '--push-fcm-project', FCM_PROJECT])
    const path = envPath('dev', 'ayumi.json')
    editRecord(io, path, (record) => {
      record[field] = value
    })
    const next = again(io)
    expect(await run(['init', '--non-interactive', '--env', 'dev'], next)).toBe(2)
    expect(next.stderr.join('\n')).toContain(field)
    expect(next.fs.writes).toBe(0)
  })

  it('removes push with an empty project and keeps the decision on the next run', async () => {
    const { io } = await start([...localArgs(), '--push-fcm-project', FCM_PROJECT])
    const removed = again(io)
    expect(
      await run(['init', '--non-interactive', '--env', 'dev', '--push-fcm-project', ''], removed),
      removed.output(),
    ).toBe(0)
    expect(removed.fs.file(envPath('dev', '.env.dev'))!.content).not.toContain('AYUMI_PUSH_')
    expect(readJson(removed, envPath('dev', 'ayumi.json')).pushFcmProject).toBeNull()
    expect(removed.output()).toContain(`pushFcmProject: ${FCM_PROJECT} -> -`)

    const kept = again(removed, {
      interactive: true,
      answers: [
        { kind: 'confirm', value: false },
        { kind: 'confirm', value: true },
      ],
    })
    expect(await run(['init', '--env', 'dev'], kept), kept.output()).toBe(0)
    expect(kept.asked).toEqual(['Go through every answer again?', 'Write these files?'])
  })
})

describe('push notifications on a cloud', () => {
  it('writes only the project and the limits on gcp and prints no command for the Firebase project', async () => {
    const { io, code } = await start([...cloudArgs('gcp'), '--push-fcm-project', FCM_PROJECT])
    expect(code, io.output()).toBe(0)
    const content = tfvars(io, 'gcp')
    expect(tfvarsValue(content, 'push_fcm_project_id')).toBe(`"${FCM_PROJECT}"`)
    expect(tfvarsValue(content, 'push_tick_minutes')).toBe('1')
    expect(content).not.toContain('push_wif')
    expect(content).not.toContain('push_azure')
    expect(io.output()).not.toContain('gcloud')
    expect(io.fs.file(envPath('stg', '.env.stg'))!.content).not.toContain('PUSH')
  })

  it('starts phase one on aws and prints the commands with every known value', async () => {
    const { io, code } = await start([...cloudArgs('aws'), '--push-fcm-project', FCM_PROJECT])
    expect(code, io.output()).toBe(0)
    const content = tfvars(io, 'aws')
    expect(tfvarsValue(content, 'push_fcm_project_id')).toBe(`"${FCM_PROJECT}"`)
    expect(tfvarsValue(content, 'push_wif_audience')).toBe('""')
    expect(tfvarsValue(content, 'push_wif_service_account')).toBe('""')
    expect(content).not.toContain('push_azure_token_audience')
    const output = io.output()
    expect(output).toContain(`  FIREBASE_PROJECT=${FCM_PROJECT}`)
    expect(output).toContain('  ROLE=ayumi-stg-push')
    expect(output).toContain(
      'AWS_ACCOUNT="$(terraform -chdir=infra/aws output -raw push_worker_identity | cut -d: -f5)"',
    )
    expect(output).toContain('gcloud iam roles create ayumiPushSender')
    expect(output).toContain('--permissions cloudmessaging.messages.create')
    expect(output).toContain('providers create-aws "ayumi-stg"')
    expect(output).toContain("attribute.aws_role == 'arn:aws:sts::$AWS_ACCOUNT:assumed-role/$ROLE'")
    expect(output).toContain('iam.disableServiceAccountKeyCreation')
    expect(output).toContain(`  SERVICE_ACCOUNT=ayumi-push-stg@${FCM_PROJECT}.iam.gserviceaccount.com`)
    expect(output).toContain(
      'gcloud iam service-accounts create ayumi-push-stg --project "$FIREBASE_PROJECT"',
    )
    expect(output).toContain('iamcredentials.googleapis.com')
    expect(output).toContain('--member "serviceAccount:$SERVICE_ACCOUNT"')
    expect(output).toContain(
      'gcloud iam service-accounts add-iam-policy-binding "$SERVICE_ACCOUNT" --project "$FIREBASE_PROJECT" --role roles/iam.workloadIdentityUser --member "principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/ayumi/attribute.aws_role/arn:aws:sts::$AWS_ACCOUNT:assumed-role/$ROLE"',
    )
    expect(output).not.toMatch(/roles\/ayumiPushSender" --condition None --member "principal/)
    expect(output).toContain(
      `  node packages/cli/dist/index.js init --env stg --push-wif-audience "//iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/ayumi/providers/ayumi-stg" --push-wif-service-account "ayumi-push-stg@${FCM_PROJECT}.iam.gserviceaccount.com"`,
    )
    const apply = output.indexOf('Deploy:')
    expect(output.indexOf('FIREBASE_PROJECT=')).toBeGreaterThan(apply)
    expect(output).not.toMatch(/key\.json|keys create/)
  })

  it('turns push on in phase two on aws and prints no command for the Firebase project', async () => {
    const { io, code } = await start([
      ...cloudArgs('aws'),
      '--push-fcm-project',
      FCM_PROJECT,
      '--push-wif-audience',
      AUDIENCE,
      '--push-wif-service-account',
      SERVICE_ACCOUNT,
    ])
    expect(code, io.output()).toBe(0)
    const content = tfvars(io, 'aws')
    expect(tfvarsValue(content, 'push_wif_audience')).toBe(`"${AUDIENCE}"`)
    expect(tfvarsValue(content, 'push_wif_service_account')).toBe(`"${SERVICE_ACCOUNT}"`)
    expect(io.output()).not.toContain('FIREBASE_PROJECT=')
    expect(io.output()).not.toContain('SEC-83')
  })

  it.each(['aws', 'azure'])(
    'says on %s that an audience without a service account cannot send',
    async (cloud) => {
      const { io, code } = await start([
        ...cloudArgs(cloud),
        '--push-fcm-project',
        FCM_PROJECT,
        '--push-wif-audience',
        AUDIENCE,
      ])
      expect(code, io.output()).toBe(0)
      expect(tfvarsValue(tfvars(io, cloud), 'push_wif_service_account')).toBe('""')
      expect(io.output()).toContain(
        `keyless service account ayumi-push-stg@${FCM_PROJECT}.iam.gserviceaccount.com (SEC-83)`,
      )
      expect(io.output()).toContain(
        `  node packages/cli/dist/index.js init --env stg --push-wif-service-account "ayumi-push-stg@${FCM_PROJECT}.iam.gserviceaccount.com"`,
      )
      expect(io.output()).not.toContain('FIREBASE_PROJECT=')
    },
  )

  it('keeps the project and takes the audience on a later run', async () => {
    const { io } = await start([...cloudArgs('aws'), '--push-fcm-project', FCM_PROJECT])
    const next = again(io)
    expect(
      await run(['init', '--non-interactive', '--env', 'stg', '--push-wif-audience', AUDIENCE], next),
      next.output(),
    ).toBe(0)
    expect(tfvarsValue(tfvars(next, 'aws'), 'push_fcm_project_id')).toBe(`"${FCM_PROJECT}"`)
    expect(tfvarsValue(tfvars(next, 'aws'), 'push_wif_audience')).toBe(`"${AUDIENCE}"`)
    expect(next.output()).toContain(`pushWifAudience: - -> ${AUDIENCE}`)
  })

  it('defaults the token audience on azure and the tick to five minutes', async () => {
    const { io, code } = await start([...cloudArgs('azure'), '--push-fcm-project', FCM_PROJECT])
    expect(code, io.output()).toBe(0)
    const content = tfvars(io, 'azure')
    expect(tfvarsValue(content, 'push_azure_token_audience')).toBe('"api://ayumi-stg-push"')
    expect(tfvarsValue(content, 'push_wif_audience')).toBe('""')
    expect(tfvarsValue(content, 'push_tick_minutes')).toBe('5')
    const output = io.output()
    expect(output).toContain(
      'az ad app create --display-name "ayumi-stg-push" --identifier-uris "api://ayumi-stg-push"',
    )
    expect(output).toContain('providers create-oidc "ayumi-stg"')
    expect(output).toContain('--allowed-audiences "api://ayumi-stg-push"')
    expect(output).toContain('terraform -chdir=infra/azure output -json push_worker_identity')
    expect(output).toContain(
      'gcloud iam service-accounts add-iam-policy-binding "$SERVICE_ACCOUNT" --project "$FIREBASE_PROJECT" --role roles/iam.workloadIdentityUser --member "principal://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/ayumi/subject/$PRINCIPAL_ID"',
    )
    expect(output).toContain(
      `--push-wif-service-account "ayumi-push-stg@${FCM_PROJECT}.iam.gserviceaccount.com"`,
    )
    expect(output).toContain(
      'apply -var-file="$PWD/environments/stg/azure.tfvars" -var api_image_tag="$IMAGE_TAG"',
    )
  })

  it('takes a token audience given on azure', async () => {
    const { io, code } = await start([
      ...cloudArgs('azure'),
      '--push-fcm-project',
      FCM_PROJECT,
      '--push-azure-token-audience',
      'api://shop-push',
      '--push-wif-audience',
      AUDIENCE,
    ])
    expect(code, io.output()).toBe(0)
    expect(tfvarsValue(tfvars(io, 'azure'), 'push_azure_token_audience')).toBe('"api://shop-push"')
    expect(io.output()).not.toContain('az ad app create')
  })
})

describe('push flags that are refused', () => {
  it.each([
    [
      'gcp',
      ['--push-fcm-project', FCM_PROJECT, '--push-wif-audience', AUDIENCE],
      'applies only to aws, azure',
    ],
    ['gcp', ['--push-fcm-project', FCM_PROJECT, '--push-wif-service-account', SERVICE_ACCOUNT], 'aws, azure'],
    [
      'aws',
      ['--push-fcm-project', FCM_PROJECT, '--push-azure-token-audience', 'api://x-push'],
      'only to azure',
    ],
    ['aws', ['--push-fcm-project', 'Example'], 'Firebase project id'],
    [
      'aws',
      ['--push-fcm-project', FCM_PROJECT, '--push-wif-audience', 'https://example.com'],
      'workload identity',
    ],
    [
      'aws',
      ['--push-fcm-project', FCM_PROJECT, '--push-wif-service-account', 'a@example.com'],
      'service account',
    ],
    [
      'azure',
      ['--push-fcm-project', FCM_PROJECT, '--push-azure-token-audience', 'https://x'],
      'application ID URI',
    ],
    ['azure', ['--push-fcm-project', FCM_PROJECT, '--push-azure-token-audience', ''], 'application ID URI'],
    ['aws', ['--push-wif-audience', AUDIENCE], 'need --push-fcm-project'],
    [
      'azure',
      ['--push-fcm-project', '', '--push-azure-token-audience', 'api://x-push'],
      'need --push-fcm-project',
    ],
  ])('refuses on %s: %j', async (cloud, flags, message) => {
    const { io, code } = await start([...cloudArgs(cloud), ...flags])
    expect(code).toBe(2)
    expect(io.stderr.join('\n')).toContain(message)
    expect(io.fs.writes).toBe(0)
  })

  it('refuses the federation flags for local', async () => {
    const { io, code } = await start([
      ...localArgs(),
      '--push-fcm-project',
      FCM_PROJECT,
      '--push-wif-audience',
      AUDIENCE,
    ])
    expect(code).toBe(2)
    expect(io.stderr.join('\n')).toContain('--push-wif-audience applies only to aws, azure')
  })

  it('refuses a project without an app client', async () => {
    const { io, code } = await start([
      ...cloudArgs('aws', 'web'),
      '--allowed-origins',
      'https://www.example.com',
      '--push-fcm-project',
      FCM_PROJECT,
    ])
    expect(code).toBe(2)
    expect(io.stderr.join('\n')).toContain('--push-fcm-project needs an app client')
  })

  it('refuses a stored audience on gcp', async () => {
    const { io } = await start([...cloudArgs('gcp'), '--push-fcm-project', FCM_PROJECT])
    editRecord(io, envPath('stg', 'ayumi.json'), (record) => {
      record.pushWifAudience = AUDIENCE
    })
    const next = again(io)
    expect(await run(['init', '--non-interactive', '--env', 'stg'], next)).toBe(2)
    expect(next.stderr.join('\n')).toContain('pushWifAudience')
  })

  it('says what is wrong in Japanese', async () => {
    const { io, code } = await start(['--lang', 'ja', ...cloudArgs('gcp'), '--push-wif-audience', AUDIENCE])
    expect(code).toBe(2)
    expect(io.stderr.join('\n')).toContain('--push-wif-audience は aws, azure でだけ使えます')
  })
})

function interactiveArgs(cloud: string, clients: string): string[] {
  return [
    '--cloud',
    cloud,
    '--env',
    'stg',
    '--kind',
    'staging',
    '--project',
    'ayumi',
    '--clients',
    clients,
    '--link-schemes',
    '',
    '--asset-origins',
    '',
    '--timezone',
    'UTC',
    '--admin-email',
    ADMIN_EMAIL,
    '--mfa',
    'required',
    '--approval',
    'required',
    '--identity-verification',
    'required',
    '--admin-allowed-addresses',
    '',
    '--domain',
    '',
    '--public-url',
    '',
    ...(cloud === 'aws' ? ['--region', 'ap-northeast-1'] : ['--region', 'asia-northeast1', '--edge', 'off']),
    ...(CLOUD_ARGS[cloud] ?? []),
  ]
}

describe('push questions', () => {
  const confirm = (value: boolean): Answer => ({ kind: 'confirm', value })
  const text = (value: string): Answer => ({ kind: 'text', value })
  const password = (value: string): Answer => ({ kind: 'password', value })

  it('asks the project and the audience on aws, the audience may stay empty', async () => {
    const io = new MemoryIo({
      interactive: true,
      answers: [
        confirm(true),
        text(FCM_PROJECT),
        text(''),
        password(STRONG_PASSWORD),
        password(STRONG_PASSWORD),
        confirm(true),
      ],
    })
    const code = await run(['init', ...interactiveArgs('aws', 'ios')], io)
    expect(code, io.output()).toBe(0)
    expect(io.asked.slice(0, 3)).toEqual([
      "Send push notifications to the apps through Firebase Cloud Messaging? (needs the app team's Firebase project)",
      'Firebase project id of the apps',
      'Workload identity provider that admits the push worker (audience) (empty: create only the worker identity first)',
    ])
    expect(readJson(io, envPath('stg', 'ayumi.json'))).toMatchObject({
      pushFcmProject: FCM_PROJECT,
      pushWifAudience: null,
    })
  })

  it('asks nothing about push without an app client', async () => {
    const io = new MemoryIo({
      interactive: true,
      answers: [password(STRONG_PASSWORD), password(STRONG_PASSWORD), confirm(true)],
    })
    const args = interactiveArgs('gcp', 'web')
    const code = await run(['init', ...args, '--allowed-origins', 'https://www.example.com'], io)
    expect(code, io.output()).toBe(0)
    expect(io.asked.some((question) => question.includes('push'))).toBe(false)
  })
})
