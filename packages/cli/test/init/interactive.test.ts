import { verifyPassword } from '@ayumi-cx/core/node'
import { describe, expect, it } from 'vitest'
import { MemoryIo } from '../support/memory-io.js'
import type { Answer } from '../support/memory-io.js'
import { ADMIN_EMAIL, STRONG_PASSWORD, envPath, parseEnv, readJson, run } from '../support/run.js'

const text = (value: string): Answer => ({ kind: 'text', value })
const select = (value: string): Answer => ({ kind: 'select', value })
const confirm = (value: boolean): Answer => ({ kind: 'confirm', value })
const password = (value: string): Answer => ({ kind: 'password', value })
const multiselect = (...value: string[]): Answer => ({ kind: 'multiselect', value })

function localAnswers(): Answer[] {
  return [
    text('dev'),
    select('local'),
    select('development'),
    multiselect('web', 'ios'),
    text('http://localhost:3000'),
    text('exampleapp'),
    text(''),
    text('Europe/Berlin'),
    text(ADMIN_EMAIL),
    select('optional'),
    select('off'),
    select('unverified'),
    text(''),
    confirm(false),
    password(STRONG_PASSWORD),
    password(STRONG_PASSWORD),
    confirm(true),
  ]
}

describe('interactive init', () => {
  it('asks every question for a local environment and writes the answers', async () => {
    const io = new MemoryIo({ interactive: true, answers: localAnswers() })
    const code = await run(['init'], io)
    expect(code, io.output()).toBe(0)
    expect(io.remainingAnswers()).toBe(0)
    const record = readJson(io, envPath('dev', 'ayumi.json'))
    expect(record).toMatchObject({
      cloud: 'local',
      clients: ['web', 'ios'],
      allowedOrigins: ['http://localhost:3000'],
      linkSchemes: ['exampleapp'],
      timezone: 'Europe/Berlin',
      identityVerification: 'unverified',
    })
    const env = parseEnv(io.fs.file(envPath('dev', '.env.dev'))!.content)
    expect(await verifyPassword(STRONG_PASSWORD, env.get('AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH')!)).toBe(true)
    expect(io.fs.file(envPath('dev', 'initial-password.txt'))).toBeUndefined()
    expect(io.output()).not.toContain(STRONG_PASSWORD)
  })

  it('asks the cloud specifics of gcp, says that the edge has a fixed charge and requires the domain with the edge', async () => {
    const answers: Answer[] = [
      text('prod'),
      select('gcp'),
      select('production'),
      text('shop'),
      text('asia-northeast1'),
      multiselect('android'),
      text(''),
      text(''),
      text('Asia/Tokyo'),
      text(ADMIN_EMAIL),
      select('required'),
      select('required'),
      select('required'),
      text(''),
      text('203.0.113.0/24, 2001:db8::/32'),
      select('on'),
      text('example-project-1'),
      text(''),
      text('ayumi.example.com'),
      confirm(false),
      password(STRONG_PASSWORD),
      password(STRONG_PASSWORD),
      confirm(true),
    ]
    const io = new MemoryIo({ interactive: true, answers })
    const code = await run(['init'], io)
    expect(code, io.output()).toBe(0)
    expect(io.rejectedAnswers).toEqual([
      'needs at least one entry',
      'is not a domain name such as ayumi.example.com',
    ])
    expect(io.asked).toContain(
      'Networks allowed to use the admin console (required for production) (CIDR ranges; 0.0.0.0/0,::/0 allows every address)',
    )
    const record = readJson(io, envPath('prod', 'ayumi.json'))
    expect(record).toMatchObject({
      adminAllowedAddresses: ['203.0.113.0/24', '2001:db8::/32'],
      project: 'shop',
      edge: 'on',
      domain: 'ayumi.example.com',
      publicUrl: 'https://ayumi.example.com',
    })
    expect(io.fs.file(envPath('prod', 'clients/android/AyumiSetup.kt'))).toBeDefined()
  })

  it('shows the edge hint on the edge question', async () => {
    const prefilled = new MemoryIo({
      interactive: true,
      answers: [
        select('development'),
        text('ayumi'),
        text('japaneast'),
        multiselect('ios'),
        text(''),
        text(''),
        text('UTC'),
        text(ADMIN_EMAIL),
        select('required'),
        select('required'),
        select('required'),
        text(''),
        { kind: 'cancel' },
      ],
    })
    const options: string[] = []
    const select2 = prefilled.prompts.select.bind(prefilled.prompts)
    prefilled.prompts.select = async (request) => {
      options.push(request.options.map((option) => `${option.value}:${option.hint ?? ''}`).join(' '))
      return select2(request)
    }
    expect(await run(['init', '--env', 'dev', '--cloud', 'azure'], prefilled)).toBe(3)
    expect(options.at(-1)).toBe('on:the edge has a fixed charge while idle off:')
  })

  it('asks again after an invalid answer and after two different passwords', async () => {
    const answers = localAnswers()
    answers.splice(0, 1, text('Bad Name'), text('dev'))
    answers.splice(answers.length - 3, 0, password('Another-Good-Pass-7'), password('Different-Good-Pass-8'))
    const io = new MemoryIo({ interactive: true, answers })
    expect(await run(['init'], io), io.output()).toBe(0)
    expect(io.rejectedAnswers).toHaveLength(1)
    expect(io.stderr.join('')).toContain('differ')
  })

  it('refuses a weak password and asks again', async () => {
    const answers = localAnswers()
    answers.splice(answers.length - 3, 0, password('short'))
    const io = new MemoryIo({ interactive: true, answers })
    expect(await run(['init'], io), io.output()).toBe(0)
    expect(io.rejectedAnswers).toEqual(['must have at least 12 characters'])
  })

  it('exits with 3 and writes nothing when the user cancels or declines', async () => {
    const cancelled = new MemoryIo({ interactive: true, answers: [text('dev'), { kind: 'cancel' }] })
    expect(await run(['init'], cancelled)).toBe(3)
    expect(cancelled.fs.writes).toBe(0)
    const answers = localAnswers()
    answers[answers.length - 1] = confirm(false)
    const declined = new MemoryIo({ interactive: true, answers })
    expect(await run(['init'], declined)).toBe(3)
    expect(declined.fs.writes).toBe(0)
  })

  it('uses flags instead of questions', async () => {
    const io = new MemoryIo({
      interactive: true,
      answers: [
        text(''),
        text(''),
        text(''),
        confirm(false),
        password(STRONG_PASSWORD),
        password(STRONG_PASSWORD),
        confirm(true),
      ],
    })
    const code = await run(
      [
        'init',
        '--env',
        'dev',
        '--cloud',
        'local',
        '--kind',
        'test',
        '--clients',
        'ios',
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
      ],
      io,
    )
    expect(code, io.output()).toBe(0)
    expect(io.remainingAnswers()).toBe(0)
  })

  it('lists the changes of a second run and asks before writing', async () => {
    const first = new MemoryIo({ interactive: true, answers: localAnswers() })
    expect(await run(['init'], first)).toBe(0)
    const second = new MemoryIo({ interactive: true, answers: [confirm(false), confirm(true)] })
    for (const [path, entry] of first.fs.entries) second.fs.entries.set(path, { ...entry })
    expect(await run(['init', '--env', 'dev', '--mfa', 'required'], second), second.output()).toBe(0)
    expect(second.output()).toContain('mfa: optional -> required')
    expect(second.asked).toEqual(['Go through every answer again?', 'Write these files?'])

    const third = new MemoryIo({
      interactive: true,
      answers: [
        confirm(true),
        select('local'),
        select('test'),
        multiselect('web', 'ios'),
        text('http://localhost:3000'),
        text(''),
        text(''),
        text('Europe/Berlin'),
        text(ADMIN_EMAIL),
        select('required'),
        select('off'),
        select('unverified'),
        text(''),
        confirm(false),
        confirm(true),
      ],
    })
    for (const [path, entry] of second.fs.entries) third.fs.entries.set(path, { ...entry })
    expect(await run(['init', '--env', 'dev'], third), third.output()).toBe(0)
    expect(third.output()).toContain('kind: development -> test')
    expect(third.output()).toContain('linkSchemes: exampleapp -> -')
  })
})
