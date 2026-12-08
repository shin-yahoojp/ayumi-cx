import { describe, expect, it } from 'vitest'
import { decideResponseSchema, healthResponseSchema, messageSchema } from '../../src/model/decision.js'
import { CAMPAIGN_ID, EVENT_ID, VARIANT_ID, accepts, rejects, rejectsUnknownKey, without } from './helpers.js'

const layout = { position: 'bottom-right', backdrop: false, dismissOnBackdrop: false, closeButton: true }
const webContent = { frame: '<div></div>', frameCss: 'div{}', html: '<p>Hello</p>', css: 'p{}' }
const appContent = { document: '<!doctype html><p>Hello</p>', links: ['https://example.com/'] }
const token = 'cGF5bG9hZA.c2lnbmF0dXJl'

const variantMessage = {
  campaignId: CAMPAIGN_ID,
  variantId: VARIANT_ID,
  token,
  coexistence: 'exclusive',
  trigger: { type: 'dwell', seconds: 5 },
  layout,
  content: webContent,
}
const holdoutMessage = { ...variantMessage, variantId: null, layout: null, content: null }
const pairingMessage = {
  campaignId: 'ayumi:pairing',
  variantId: 'system',
  token: '',
  coexistence: 'parallel',
  trigger: { type: 'immediate' },
  layout,
  content: appContent,
  system: 'pairing',
}
const previewMarker = {
  ...pairingMessage,
  campaignId: 'ayumi:preview',
  system: 'preview',
  content: webContent,
}

describe('messageSchema', () => {
  it('accepts a variant for the web and for apps', () => {
    expect(accepts(messageSchema, variantMessage)).toEqual(variantMessage)
    accepts(messageSchema, { ...variantMessage, content: appContent })
    rejectsUnknownKey(messageSchema, variantMessage)
  })

  it('accepts the holdout with neither layout nor content', () => {
    accepts(messageSchema, holdoutMessage)
    rejects(messageSchema, { ...holdoutMessage, layout })
    rejects(messageSchema, { ...holdoutMessage, content: webContent })
  })

  it('requires layout and content for a variant', () => {
    rejects(messageSchema, { ...variantMessage, layout: null })
    rejects(messageSchema, { ...variantMessage, content: null })
    rejects(messageSchema, without(variantMessage, 'layout'))
    rejects(messageSchema, without(variantMessage, 'content'))
  })

  it('requires a token and a campaign id for campaign messages', () => {
    rejects(messageSchema, { ...variantMessage, token: '' })
    rejects(messageSchema, { ...variantMessage, token: 't'.repeat(1025) })
    rejects(messageSchema, { ...variantMessage, campaignId: 'ayumi:pairing' })
    rejects(messageSchema, { ...variantMessage, campaignId: 'campaign-1' })
    rejects(messageSchema, { ...variantMessage, variantId: 'system' })
    rejects(messageSchema, { ...variantMessage, variantId: 'variant-1' })
    rejects(messageSchema, { ...variantMessage, coexistence: 'shared' })
    rejects(messageSchema, { ...variantMessage, trigger: { type: 'hover' } })
  })

  it('accepts the two system messages', () => {
    accepts(messageSchema, pairingMessage)
    accepts(messageSchema, previewMarker)
  })

  it('holds a system message to its fixed shape', () => {
    rejects(messageSchema, { ...pairingMessage, campaignId: 'ayumi:preview' })
    rejects(messageSchema, { ...pairingMessage, campaignId: CAMPAIGN_ID })
    rejects(messageSchema, { ...pairingMessage, variantId: VARIANT_ID })
    rejects(messageSchema, { ...pairingMessage, variantId: null })
    rejects(messageSchema, { ...pairingMessage, token })
    rejects(messageSchema, { ...pairingMessage, coexistence: 'exclusive' })
    rejects(messageSchema, { ...pairingMessage, trigger: { type: 'dwell', seconds: 1 } })
    rejects(messageSchema, { ...pairingMessage, layout: null })
    rejects(messageSchema, { ...pairingMessage, content: null })
    rejects(messageSchema, { ...pairingMessage, system: 'debug' })
  })

  it('rejects content of an unknown shape', () => {
    rejects(messageSchema, { ...variantMessage, content: { html: '<p></p>' } })
    rejects(messageSchema, { ...variantMessage, content: { ...webContent, script: 'x' } })
    rejects(messageSchema, { ...variantMessage, layout: { ...layout, position: 'left' } })
  })
})

describe('decideResponseSchema', () => {
  const response = {
    accepted: 1,
    rejected: [{ id: EVENT_ID, reason: 'invalid_token' }],
    warnings: [],
    messages: [variantMessage, holdoutMessage],
  }

  it('extends the ingestion result with messages', () => {
    expect(accepts(decideResponseSchema, response)).toEqual(response)
    accepts(decideResponseSchema, { accepted: 0, rejected: [], warnings: [], messages: [] })
    rejectsUnknownKey(decideResponseSchema, response)
    for (const key of ['accepted', 'rejected', 'warnings', 'messages'])
      rejects(decideResponseSchema, without(response, key))
  })

  it('holds at most 10 messages', () => {
    const fill = (count: number): unknown[] => Array.from({ length: count }, () => holdoutMessage)
    accepts(decideResponseSchema, { ...response, messages: fill(10) })
    rejects(decideResponseSchema, { ...response, messages: fill(11) })
  })

  it('accepts the pairing response and a preview response', () => {
    accepts(decideResponseSchema, { ...response, messages: [pairingMessage] })
    accepts(decideResponseSchema, {
      ...response,
      messages: [{ ...variantMessage, trigger: { type: 'immediate' } }, previewMarker],
    })
  })
})

describe('healthResponseSchema', () => {
  it('accepts the health answer', () => {
    rejectsUnknownKey(healthResponseSchema, { status: 'ok', version: '1.0.0' })
    rejects(healthResponseSchema, { status: 'down', version: '1.0.0' })
    rejects(healthResponseSchema, { status: 'ok' })
  })
})
