import { formatTimestamp, userKey } from '@ayumi-cx/core'
import type { DecideResponse } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { TEST_START_MS, createTestApplication, testSecret } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { createVisitor, publishCampaign } from '../support/ingestion.js'
import type { EventFields, TestVisitor } from '../support/ingestion.js'
import { onlyVariant, targetingOf } from './fixtures.js'

const VICTIM_USER = 'victim-user'
const VICTIM_VISITOR = 'bbbbbbbb-1111-4000-8000-000000000001'
const ATTACKER_VISITOR = 'bbbbbbbb-2222-4000-8000-000000000002'
const ATTACKER_SESSION = 'cccccccc-2222-4000-8000-000000000002'
const ATTACK_TIME = TEST_START_MS + 3_600_000

interface Step {
  readonly name: string
  readonly events: readonly EventFields[]
  readonly envelope?: EventFields
}

interface Observation {
  readonly name: string
  readonly status: number
  readonly body: DecideResponse
}

async function publishCampaigns(test: TestApplication): Promise<void> {
  const parallel = { coexistence: 'parallel' as const }
  await publishCampaign(test, 1, {
    ...onlyVariant('<p>Hello {{ profile.favorite | default: "friend" }}</p>'),
    ...parallel,
    frequency: { stopAfterConversion: true, maxImpressionsTotal: 1 },
  })
  await publishCampaign(test, 2, {
    ...onlyVariant('<p>Gold offer</p>'),
    ...parallel,
    targeting: targetingOf({
      rule: {
        kind: 'group',
        op: 'and',
        children: [{ kind: 'profile', key: 'plan', operator: 'eq', value: 'gold' }],
      },
    }),
  })
  await publishCampaign(test, 3, {
    ...onlyVariant('<p>Buyers</p>'),
    ...parallel,
    targeting: targetingOf({
      rule: {
        kind: 'group',
        op: 'and',
        children: [
          { kind: 'event_count', event: { type: 'custom', name: 'purchase' }, operator: 'gte', value: 1 },
        ],
      },
    }),
  })
  await publishCampaign(test, 4, {
    ...onlyVariant('<p>Members: {{ profile.favorite }}</p>'),
    ...parallel,
    targeting: targetingOf({ audience: 'identified' }),
  })
}

async function createVictim(test: TestApplication): Promise<TestVisitor> {
  const victim = createVisitor(test, { visitorId: VICTIM_VISITOR, address: '198.51.100.200' })
  const decided = await victim.decide([
    victim.sessionStart(),
    await victim.userLink(VICTIM_USER, { profile: { plan: 'gold', favorite: 'Mika' } }),
    victim.custom('purchase'),
    victim.custom('purchase'),
  ])
  expect(decided.body.messages).toHaveLength(4)
  test.clock.advance(1000)
  await victim.send(
    decided.body.messages.map((message) => victim.event('campaign_impression', { token: message.token })),
  )
  return victim
}

function attackEvent(index: number, type: string, fields: EventFields = {}): EventFields {
  return {
    id: `eeeeeeee-0000-4000-8000-${String(index).padStart(12, '0')}`,
    timestamp: formatTimestamp(ATTACK_TIME),
    sessionId: ATTACKER_SESSION,
    type,
    ...fields,
  }
}

async function attackScript(test: TestApplication, victimToken: string): Promise<Step[]> {
  const attacker = createVisitor(test, { visitorId: ATTACKER_VISITOR })
  const victim = createVisitor(test, { visitorId: VICTIM_VISITOR })
  const link = (index: number, fields: EventFields): EventFields =>
    attackEvent(index, 'user_link', { userId: VICTIM_USER, ...fields })
  return [
    { name: 'a first visit', events: [attackEvent(1, 'session_start')] },
    { name: 'a link without a proof', events: [link(2, {})] },
    { name: 'a link with an empty proof', events: [link(3, { proof: '' })] },
    {
      name: 'a proof signed with a guessed secret',
      events: [link(4, { proof: await attacker.proof(VICTIM_USER, { secret: testSecret(0) }) })],
    },
    {
      name: 'a valid proof of the attacker used for the victim',
      events: [link(5, { proof: await attacker.proof('attacker-user') })],
    },
    {
      name: 'a stolen proof that is bound to the device of the victim',
      events: [link(6, { proof: await victim.proof(VICTIM_USER, { bound: true }) })],
    },
    {
      name: 'an expired proof of the victim',
      events: [link(7, { proof: await attacker.proof(VICTIM_USER, { expiresInSeconds: -60 }) })],
    },
    {
      name: 'a proof for another environment',
      events: [link(8, { proof: await attacker.proof(VICTIM_USER, { environment: 'prod' }) })],
    },
    {
      name: 'a user key instead of a user id',
      events: [attackEvent(9, 'user_link', { userId: await userKey(test.secrets.keys, VICTIM_USER) })],
    },
    {
      name: 'fields that name the victim on other events',
      events: [
        attackEvent(10, 'custom', {
          name: 'browse',
          userId: VICTIM_USER,
          visitorId: VICTIM_VISITOR,
          subject: { userId: VICTIM_USER },
          profileId: `u:${await userKey(test.secrets.keys, VICTIM_USER)}`,
          link: { userKey: await userKey(test.secrets.keys, VICTIM_USER) },
        }),
        attackEvent(11, 'session_start', { subject: { visitorId: VICTIM_VISITOR } }),
      ],
      envelope: { userId: VICTIM_USER, subject: { userId: VICTIM_USER }, profileId: 'u:x' },
    },
    {
      name: 'a decision token of the victim',
      events: [
        attackEvent(12, 'campaign_impression', { token: victimToken }),
        attackEvent(13, 'campaign_click', { token: victimToken }),
      ],
    },
    {
      name: 'a rejected link between accepted events',
      events: [
        attackEvent(14, 'custom', { name: 'browse' }),
        link(15, {}),
        attackEvent(16, 'custom', { name: 'browse' }),
      ],
    },
    {
      name: 'an own identity first, then the victim without a proof',
      events: [
        attackEvent(17, 'user_link', {
          userId: 'attacker-user',
          proof: await attacker.proof('attacker-user'),
        }),
        link(18, {}),
        link(19, { proof: await attacker.proof('attacker-user') }),
      ],
    },
  ]
}

async function runAttack(test: TestApplication, steps: readonly Step[]): Promise<Observation[]> {
  const attacker = createVisitor(test, { visitorId: ATTACKER_VISITOR, sessionId: ATTACKER_SESSION })
  const observations: Observation[] = []
  for (const [index, step] of steps.entries()) {
    test.clock.set(ATTACK_TIME + index * 1000)
    const decided = await attacker.decide(step.events, step.envelope ?? {})
    observations.push({ name: step.name, status: decided.status, body: decided.body })
  }
  return observations
}

describe('identity invariant (SPEC 5.4) with verification required', () => {
  it('gives an attacker without a valid proof exactly the responses of a world in which the victim does not exist', async () => {
    const withVictim = await createTestApplication()
    await publishCampaigns(withVictim)
    const victim = await createVictim(withVictim)
    const victimToken = (await victim.decide([])).body.messages[0]?.token ?? 'none'
    const victimKey = await userKey(withVictim.secrets.keys, VICTIM_USER)
    const victimBefore = await withVictim.deps.repositories.profiles.read(`u:${victimKey}`)
    const eventsBefore = await victim.history()

    const withoutVictim = await createTestApplication()
    await publishCampaigns(withoutVictim)

    withVictim.clock.set(ATTACK_TIME)
    const steps = await attackScript(withVictim, victimToken)
    const observed = await runAttack(withVictim, steps)
    const baseline = await runAttack(withoutVictim, steps)

    expect(observed.map((entry) => entry.name)).toEqual(steps.map((step) => step.name))
    for (const [index, entry] of observed.entries()) {
      expect(entry.status, entry.name).toBe(200)
      expect(entry, entry.name).toEqual(baseline[index])
      const text = JSON.stringify(entry.body)
      expect(text, entry.name).not.toContain('Mika')
      expect(text, entry.name).not.toContain('Gold offer')
    }
    expect(observed[1]?.body.rejected[0]?.reason).toBe('invalid_proof')
    expect(observed[10]?.body.rejected.map((issue) => issue.reason)).toEqual([
      'invalid_token',
      'invalid_token',
    ])
    expect(observed.at(-1)?.body.rejected.map((issue) => issue.reason)).toEqual([
      'invalid_proof',
      'invalid_proof',
    ])

    expect(await withVictim.deps.repositories.profiles.read(`u:${victimKey}`)).toEqual(victimBefore)
    expect(await victim.history()).toEqual(eventsBefore)
    const devices = await withVictim.deps.repositories.profiles.devices(victimKey, { limit: 10 })
    expect(devices.items.map((device) => device.visitorId)).toEqual([VICTIM_VISITOR])
    const attacker = createVisitor(withVictim, { visitorId: ATTACKER_VISITOR })
    expect(await attacker.profileId()).toBe(`u:${await userKey(withVictim.secrets.keys, 'attacker-user')}`)
  })

  it('is sensitive: with a valid proof the same visitor does receive the state of that user', async () => {
    const test = await createTestApplication()
    await publishCampaigns(test)
    await createVictim(test)
    test.clock.set(ATTACK_TIME)
    const visitor = createVisitor(test, { visitorId: ATTACKER_VISITOR, sessionId: ATTACKER_SESSION })
    const before = await visitor.decide([visitor.sessionStart()])
    expect(before.body.messages.map((message) => message.campaignId)).toHaveLength(1)
    const after = await visitor.decide([await visitor.userLink(VICTIM_USER)])
    const text = JSON.stringify(after.body)
    expect(text).toContain('Gold offer')
    expect(text).toContain('Members: Mika')
    expect(text).not.toContain('Hello')
    expect(after.body.messages).toHaveLength(3)
  })

  it('lets any holder of the client key link without a proof only when verification is switched off', async () => {
    const test = await createTestApplication({ environment: { AYUMI_IDENTITY_VERIFICATION: 'unverified' } })
    await publishCampaigns(test)
    const victim = createVisitor(test, { visitorId: VICTIM_VISITOR, address: '198.51.100.200' })
    await victim.send([
      victim.sessionStart(),
      victim.unprovenLink(VICTIM_USER, { profile: { plan: 'gold', favorite: 'Mika' } }),
    ])
    const visitor = createVisitor(test, { visitorId: ATTACKER_VISITOR })
    const decided = await visitor.decide([visitor.unprovenLink(VICTIM_USER)])
    expect(JSON.stringify(decided.body)).toContain('Gold offer')
  })
})
