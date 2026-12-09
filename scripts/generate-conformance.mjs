import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'packages', 'clients', 'conformance')
const checkOnly = process.argv.includes('--check')

const EVENT_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/
const PROPERTY_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const MAX_SAFE = 9007199254740991

function hasControl(text) {
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true
  }
  return false
}

function truncateUnits(text, max) {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? max - 1 : max
  return text.slice(0, end)
}

function validateEventName(name) {
  if (typeof name !== 'string' || !EVENT_NAME.test(name)) return { valid: false }
  if (name.slice(0, 5).toLowerCase() === 'ayumi') return { valid: false }
  return { valid: true }
}

function validateMap(input, maxCount, maxString) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { valid: false }
  const value = {}
  let count = 0
  for (const key of Object.keys(input)) {
    const item = input[key]
    if (item === null) continue
    if (FORBIDDEN_KEYS.has(key) || !PROPERTY_KEY.test(key)) return { valid: false }
    if (typeof item === 'string') {
      if (item.length > maxString) return { valid: false }
    } else if (typeof item === 'number') {
      if (!Number.isFinite(item)) return { valid: false }
      if (Number.isInteger(item) && Math.abs(item) > MAX_SAFE) return { valid: false }
    } else if (typeof item !== 'boolean') {
      return { valid: false }
    }
    count += 1
    if (count > maxCount) return { valid: false }
    value[key] = item
  }
  return { valid: true, value }
}

function validateUserId(input) {
  if (typeof input !== 'string') return { valid: false }
  const value = input.trim()
  if (value.length < 1 || value.length > 256 || hasControl(value)) return { valid: false }
  return { valid: true, value }
}

function validateScreenName(input) {
  if (typeof input !== 'string' || input.length < 1 || hasControl(input)) return { valid: false }
  return { valid: true, value: truncateUnits(input, 128) }
}

function validate(kind, value) {
  if (kind === 'eventName') return validateEventName(value)
  if (kind === 'properties') return validateMap(value, 32, 1024)
  if (kind === 'profile') return validateMap(value, 50, 256)
  if (kind === 'userId') return validateUserId(value)
  if (kind === 'screenName') return validateScreenName(value)
  return { valid: true, value: truncateUnits(value, 256) }
}

function has(properties, key) {
  return Object.prototype.hasOwnProperty.call(properties, key)
}

function evaluateCondition(condition, properties) {
  const present = has(properties, condition.property)
  const actual = present ? properties[condition.property] : undefined
  const expected = condition.value
  const hasValue = expected !== undefined && expected !== null
  switch (condition.operator) {
    case 'exists':
      return present
    case 'not_exists':
      return !present
    case 'eq':
      return hasValue && present && typeof actual === typeof expected && actual === expected
    case 'neq':
      return !hasValue || !present || typeof actual !== typeof expected || actual !== expected
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (!hasValue || !present || typeof actual !== 'number' || typeof expected !== 'number') return false
      if (condition.operator === 'gt') return actual > expected
      if (condition.operator === 'gte') return actual >= expected
      if (condition.operator === 'lt') return actual < expected
      return actual <= expected
    }
    case 'contains':
      return (
        hasValue &&
        present &&
        typeof actual === 'string' &&
        typeof expected === 'string' &&
        actual.includes(expected)
      )
    default:
      return false
  }
}

function evaluateTriggerConditions(conditions, properties) {
  return conditions.every((condition) => evaluateCondition(condition, properties))
}

function formatTimestamp(epochMs) {
  return new Date(epochMs).toISOString()
}

function parseRetryAfter(header) {
  if (typeof header !== 'string') return null
  const text = header.trim()
  if (!/^[0-9]{1,3}$/.test(text)) return null
  const seconds = Number(text)
  return seconds >= 1 && seconds <= 600 ? seconds : null
}

function delayMs(failures, retryAfter, random) {
  const seconds = parseRetryAfter(retryAfter)
  if (seconds !== null) return Math.round(seconds * (1 + 0.2 * random) * 1000)
  const base = Math.min(300, 2 ** (failures - 1))
  return Math.round(base * (0.8 + 0.4 * random) * 1000)
}

function validateBridgeMessage(json, linkCount) {
  if (typeof json !== 'string' || json.length > 4096) return null
  let parsed
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (parsed.type === 'dismiss') return { type: 'dismiss' }
  if (parsed.type === 'ready') {
    const out = { type: 'ready' }
    for (const key of ['x', 'y', 'width', 'height']) {
      const n = parsed[key]
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100000) return null
      out[key] = n
    }
    return out
  }
  if (parsed.type === 'click') {
    const label = parsed.label === undefined ? null : parsed.label
    if (label !== null && (typeof label !== 'string' || label.length > 64)) return null
    const link = parsed.link === undefined ? null : parsed.link
    if (link !== null && (!Number.isInteger(link) || link < 0 || link >= linkCount)) return null
    return { type: 'click', label, link }
  }
  return null
}

const HEX_SECRET = /^[0-9A-Fa-f]{32,}$/
const UUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/
const TOKEN_SECRET = /^[A-Za-z0-9_-]{24,}$/

function looksSecret(segment) {
  if (HEX_SECRET.test(segment) || UUID.test(segment)) return true
  return TOKEN_SECRET.test(segment) && /[a-z]/.test(segment) && /[A-Z]/.test(segment) && /[0-9]/.test(segment)
}

function cleanPath(pathname) {
  return pathname
    .split('/')
    .map((segment) => (looksSecret(segment) ? '~' : segment))
    .join('/')
}

function decodeName(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

function parseHttpUrl(input) {
  let url
  try {
    url = new URL(input)
  } catch {
    return null
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
}

const DEFAULT_ALLOWLIST = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']

function cleanUrl(input, queryAllowlist = DEFAULT_ALLOWLIST) {
  const url = parseHttpUrl(input)
  if (url === null) return null
  const kept = url.search
    .slice(1)
    .split('&')
    .filter((pair) => {
      const cut = pair.indexOf('=')
      const name = decodeName(cut === -1 ? pair : pair.slice(0, cut))
      return name !== null && queryAllowlist.includes(name)
    })
  const base = url.origin + cleanPath(url.pathname)
  const full = kept.length > 0 ? `${base}?${kept.join('&')}` : base
  if (full.length <= 2048) return full
  return base.length <= 2048 ? base : null
}

function cleanReferrer(input) {
  const url = parseHttpUrl(input)
  if (url === null) return null
  const result = url.origin + cleanPath(url.pathname)
  return result.length <= 2048 ? result : null
}

const SESSION_TIMEOUT_MS = 30 * 60 * 1000
const NEVER_STARTS_A_SESSION = new Set([
  'page_leave',
  'screen_leave',
  'app_background',
  'campaign_exposure',
  'campaign_impression',
  'campaign_click',
  'campaign_dismiss',
])

function startsSession(lastEventAtMs, nowMs, eventType) {
  if (NEVER_STARTS_A_SESSION.has(eventType)) return false
  if (lastEventAtMs === null) return true
  return nowMs - lastEventAtMs >= SESSION_TIMEOUT_MS
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/
const NEVER_FOLLOWED = new Set([
  'javascript',
  'data',
  'vbscript',
  'blob',
  'file',
  'about',
  'intent',
  'content',
  'filesystem',
  'view-source',
  'ws',
  'wss',
  'ftp',
])

function hasUnsafeCharacter(url) {
  for (let i = 0; i < url.length; i += 1) {
    const c = url.charCodeAt(i)
    if (c <= 0x20 || c === 0x5c || (c >= 0x7f && c <= 0x9f)) return true
  }
  return false
}

function mayFollowLink(url, linkSchemes, allowHttpLinks) {
  if (typeof url !== 'string' || url.length > 2048 || hasUnsafeCharacter(url)) return false
  const colon = url.indexOf(':')
  if (colon < 1 || !SCHEME.test(url.slice(0, colon))) return false
  const scheme = url.slice(0, colon).toLowerCase()
  if (NEVER_FOLLOWED.has(scheme)) return false
  if (scheme === 'https' || scheme === 'http') {
    if (scheme === 'http' && !allowHttpLinks) return false
    const rest = url.slice(colon + 1)
    if (!rest.startsWith('//')) return false
    const authority = rest.slice(2).split(/[/?#]/)[0]
    return authority.length > 0 && !authority.includes('@')
  }
  if (scheme === 'mailto' || scheme === 'tel') return true
  return linkSchemes.some((listed) => listed.toLowerCase() === scheme)
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const BATCH_EVENTS = 20
const BATCH_BYTES = 61440

function buildBatch(queue, nowMs) {
  const expired = []
  const alive = []
  queue.forEach((entry, index) => {
    if (nowMs - entry.createdAtMs > WEEK_MS) expired.push(index)
    else alive.push(entry)
  })
  let take = 0
  let bytes = 0
  for (const entry of alive) {
    if (take === BATCH_EVENTS) break
    if (take > 0 && (entry.visitorId !== alive[0].visitorId || bytes + entry.bytes > BATCH_BYTES)) break
    take += 1
    bytes += entry.bytes
  }
  return { expired, take }
}

function overflowIndex(queue) {
  const index = queue.findIndex(
    (type) => type !== 'user_link' && type !== 'push_open' && !type.startsWith('campaign_'),
  )
  return index === -1 ? 0 : index
}

function classifyStatus(status) {
  if (status >= 200 && status <= 299) return 'remove'
  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) return 'retry'
  return 'drop'
}

function createGate() {
  return { handled: new Set(), exclusiveExposed: false, visible: [] }
}

function gateFire(state, message, renders) {
  if (message.system === true) return 'system'
  if (state.handled.has(message.campaignId)) return 'ignore'
  state.handled.add(message.campaignId)
  const exclusive = message.coexistence === 'exclusive'
  if (exclusive && (state.exclusiveExposed || state.visible.some((m) => m.coexistence === 'exclusive'))) {
    return 'discard'
  }
  if (exclusive) state.exclusiveExposed = true
  if (message.variantId === null) return 'exposure'
  if (state.visible.some((m) => m.position === message.position)) return 'occupied'
  if (renders === false) return 'failed'
  state.visible.push({
    campaignId: message.campaignId,
    coexistence: message.coexistence,
    position: message.position,
  })
  return 'impression'
}

function gateClose(state, campaignId) {
  const index = state.visible.findIndex((m) => m.campaignId === campaignId)
  if (index === -1) return 'none'
  state.visible.splice(index, 1)
  return 'closed'
}

function runGate(steps) {
  const state = createGate()
  return steps.map((step) =>
    step.op === 'fire' ? gateFire(state, step.message, step.renders) : gateClose(state, step.campaignId),
  )
}

const repeat = (text, count) => text.repeat(count)

const validationCases = [
  ['event name: simple', 'all', 'eventName', 'signup'],
  ['event name: every allowed punctuation', 'all', 'eventName', 'cart.item_added:v2-b'],
  ['event name: one letter', 'all', 'eventName', 'a'],
  ['event name: 64 characters', 'all', 'eventName', `a${repeat('b', 63)}`],
  ['event name: 65 characters', 'all', 'eventName', `a${repeat('b', 64)}`],
  ['event name: empty', 'all', 'eventName', ''],
  ['event name: starts with a digit', 'all', 'eventName', '1signup'],
  ['event name: starts with an underscore', 'all', 'eventName', '_signup'],
  ['event name: contains a space', 'all', 'eventName', 'sign up'],
  ['event name: non-ASCII letter', 'all', 'eventName', 'café'],
  ['event name: Japanese', 'all', 'eventName', '購入'],
  ['event name: reserved prefix', 'all', 'eventName', 'ayumi_internal'],
  ['event name: reserved prefix in another case', 'all', 'eventName', 'AyUmI.check'],
  ['event name: reserved word in the middle is fine', 'all', 'eventName', 'my_ayumi'],
  ['event name: trailing line break', 'all', 'eventName', 'signup\n'],
  ['properties: empty', 'all', 'properties', {}],
  [
    'properties: every scalar type',
    'all',
    'properties',
    { plan: 'pro', seats: 3, ratio: 0.25, trial: false },
  ],
  ['properties: nested object', 'all', 'properties', { item: { id: 1 } }],
  ['properties: array', 'all', 'properties', { tags: ['a', 'b'] }],
  ['properties: null is treated as absent', 'apps', 'properties', { plan: 'pro', coupon: null }],
  ['properties: key with a hyphen', 'apps', 'properties', { 'plan-name': 'pro' }],
  ['properties: key starting with a digit', 'apps', 'properties', { '1st': true }],
  ['properties: key starting with an underscore', 'apps', 'properties', { _internal: 1 }],
  ['properties: 64-character key', 'apps', 'properties', { [`k${repeat('e', 63)}`]: 1 }],
  ['properties: 65-character key', 'apps', 'properties', { [`k${repeat('e', 64)}`]: 1 }],
  ['properties: key named constructor', 'apps', 'properties', { constructor: 'x' }],
  ['properties: key named prototype', 'apps', 'properties', { prototype: 'x' }],
  ['properties: string of 1024 units', 'apps', 'properties', { note: repeat('x', 1024) }],
  ['properties: string of 1025 units', 'apps', 'properties', { note: repeat('x', 1025) }],
  [
    'properties: 32 keys',
    'apps',
    'properties',
    Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, i])),
  ],
  [
    'properties: 33 keys',
    'apps',
    'properties',
    Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i])),
  ],
  [
    'properties: 33 keys of which one is null',
    'apps',
    'properties',
    { ...Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, i])), extra: null },
  ],
  ['properties: largest safe integer', 'apps', 'properties', { n: MAX_SAFE }],
  ['properties: negative number and zero', 'apps', 'properties', { a: -1.5, b: 0 }],
  ['profile: scalars', 'all', 'profile', { plan: 'pro', age_band: 3, member: true }],
  ['profile: nested object', 'all', 'profile', { address: { city: 'Tokyo' } }],
  ['profile: string of 256 units', 'apps', 'profile', { note: repeat('y', 256) }],
  ['profile: string of 257 units', 'apps', 'profile', { note: repeat('y', 257) }],
  [
    'profile: 50 keys',
    'apps',
    'profile',
    Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`p${i}`, 'v'])),
  ],
  [
    'profile: 51 keys',
    'apps',
    'profile',
    Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`p${i}`, 'v'])),
  ],
  ['user id: plain', 'apps', 'userId', 'user-42'],
  ['user id: surrounding spaces are trimmed', 'apps', 'userId', '  user-42  '],
  ['user id: empty after trimming', 'apps', 'userId', '   '],
  ['user id: 256 units', 'apps', 'userId', repeat('u', 256)],
  ['user id: 257 units', 'apps', 'userId', repeat('u', 257)],
  ['user id: control character inside', 'apps', 'userId', 'user\u0007id'],
  ['user id: non-ASCII is allowed', 'apps', 'userId', '会員-七'],
  ['screen name: plain', 'apps', 'screenName', 'Checkout'],
  ['screen name: empty', 'apps', 'screenName', ''],
  ['screen name: 128 units', 'apps', 'screenName', repeat('s', 128)],
  ['screen name: 129 units are truncated', 'apps', 'screenName', repeat('s', 129)],
  [
    'screen name: truncation does not split a surrogate pair',
    'apps',
    'screenName',
    `${repeat('s', 127)}😀tail`,
  ],
  ['screen name: a pair that fits is kept', 'apps', 'screenName', `${repeat('s', 126)}😀tail`],
  ['screen name: control character', 'apps', 'screenName', 'Check\tout'],
  ['title: short', 'all', 'title', 'Pricing — Example'],
  ['title: 256 units', 'all', 'title', repeat('t', 256)],
  ['title: 300 units are truncated', 'all', 'title', repeat('t', 300)],
  ['title: truncation does not split a surrogate pair', 'all', 'title', `${repeat('t', 255)}😀`],
].map(([name, scope, kind, value]) => ({
  name,
  scope,
  input: { kind, value },
  expected: validate(kind, value),
}))

const sampleProperties = { plan: 'pro', seats: 3, price: 19.5, trial: false, note: '', zero: 0, text3: '3' }
const conditionCases = [
  ['exists: present', [{ property: 'plan', operator: 'exists' }]],
  ['exists: present with an empty string', [{ property: 'note', operator: 'exists' }]],
  ['exists: absent', [{ property: 'missing', operator: 'exists' }]],
  ['not_exists: absent', [{ property: 'missing', operator: 'not_exists' }]],
  ['not_exists: present', [{ property: 'trial', operator: 'not_exists' }]],
  ['eq: same string', [{ property: 'plan', operator: 'eq', value: 'pro' }]],
  ['eq: different case', [{ property: 'plan', operator: 'eq', value: 'Pro' }]],
  ['eq: number equals number', [{ property: 'seats', operator: 'eq', value: 3 }]],
  ['eq: number never equals a numeric string', [{ property: 'seats', operator: 'eq', value: '3' }]],
  ['eq: numeric string never equals a number', [{ property: 'text3', operator: 'eq', value: 3 }]],
  ['eq: boolean', [{ property: 'trial', operator: 'eq', value: false }]],
  ['eq: boolean is not the number zero', [{ property: 'trial', operator: 'eq', value: 0 }]],
  ['eq: zero is not false', [{ property: 'zero', operator: 'eq', value: false }]],
  ['eq: absent property', [{ property: 'missing', operator: 'eq', value: 'x' }]],
  ['eq: no value', [{ property: 'plan', operator: 'eq' }]],
  ['neq: different value', [{ property: 'plan', operator: 'neq', value: 'free' }]],
  ['neq: same value', [{ property: 'plan', operator: 'neq', value: 'pro' }]],
  ['neq: different type', [{ property: 'seats', operator: 'neq', value: '3' }]],
  ['neq: absent property', [{ property: 'missing', operator: 'neq', value: 'x' }]],
  ['neq: no value', [{ property: 'plan', operator: 'neq' }]],
  ['gt: greater', [{ property: 'seats', operator: 'gt', value: 2 }]],
  ['gt: equal', [{ property: 'seats', operator: 'gt', value: 3 }]],
  ['gte: equal', [{ property: 'seats', operator: 'gte', value: 3 }]],
  ['lt: fraction against integer', [{ property: 'price', operator: 'lt', value: 20 }]],
  ['lte: equal fraction', [{ property: 'price', operator: 'lte', value: 19.5 }]],
  ['lt: equal', [{ property: 'price', operator: 'lt', value: 19.5 }]],
  ['gt: string property is never greater', [{ property: 'text3', operator: 'gt', value: 1 }]],
  ['gt: string value', [{ property: 'seats', operator: 'gt', value: '1' }]],
  ['gt: boolean property', [{ property: 'trial', operator: 'gte', value: 0 }]],
  ['gt: absent property', [{ property: 'missing', operator: 'gt', value: 0 }]],
  ['lt: no value', [{ property: 'seats', operator: 'lt' }]],
  ['contains: substring', [{ property: 'plan', operator: 'contains', value: 'ro' }]],
  ['contains: case-sensitive', [{ property: 'plan', operator: 'contains', value: 'RO' }]],
  [
    'contains: empty value is contained in every string',
    [{ property: 'plan', operator: 'contains', value: '' }],
  ],
  ['contains: empty value in an empty string', [{ property: 'note', operator: 'contains', value: '' }]],
  ['contains: number property', [{ property: 'seats', operator: 'contains', value: '3' }]],
  ['contains: number value', [{ property: 'text3', operator: 'contains', value: 3 }]],
  ['contains: absent property', [{ property: 'missing', operator: 'contains', value: 'x' }]],
  ['no conditions', []],
  [
    'all conditions hold',
    [
      { property: 'plan', operator: 'eq', value: 'pro' },
      { property: 'seats', operator: 'gte', value: 3 },
      { property: 'missing', operator: 'not_exists' },
    ],
  ],
  [
    'one of several conditions fails',
    [
      { property: 'plan', operator: 'eq', value: 'pro' },
      { property: 'seats', operator: 'gt', value: 3 },
    ],
  ],
  ['a property named like an inherited member is absent', [{ property: 'toString', operator: 'exists' }]],
].map(([name, conditions]) => ({
  name,
  input: { conditions, properties: sampleProperties },
  expected: evaluateTriggerConditions(conditions, sampleProperties),
}))

const timestampCases = [
  ['epoch', 0],
  ['one millisecond', 1],
  ['single-digit fields are padded', Date.UTC(2026, 0, 2, 3, 4, 5, 6)],
  ['milliseconds are padded to three digits', Date.UTC(2026, 11, 1, 9, 30, 0, 40)],
  ['whole second', Date.UTC(2026, 11, 1, 9, 30, 0, 0)],
  ['last millisecond of a year', Date.UTC(2026, 11, 31, 23, 59, 59, 999)],
  ['leap day', Date.UTC(2028, 1, 29, 12, 0, 0, 0)],
  ['after the 32-bit limit', Date.UTC(2040, 5, 15, 0, 0, 0, 1)],
  ['thirteen-digit boundary', 1000000000000],
].map(([name, epochMs]) => ({ name, input: { epochMs }, expected: formatTimestamp(epochMs) }))

const backoffCases = [
  ['first failure, lowest jitter', 1, null, 0],
  ['first failure, middle jitter', 1, null, 0.5],
  ['first failure, highest jitter', 1, null, 0.999],
  ['second failure', 2, null, 0.5],
  ['third failure', 3, null, 0.25],
  ['fifth failure', 5, null, 0.75],
  ['ninth failure is below the cap', 9, null, 0.5],
  ['tenth failure reaches the cap', 10, null, 0.5],
  ['twentieth failure stays at the cap', 20, null, 0],
  ['fortieth failure stays at the cap', 40, null, 0.999],
  ['Retry-After in seconds', 1, '30', 0],
  ['Retry-After with jitter', 1, '30', 0.5],
  ['Retry-After replaces a longer computed delay', 10, '5', 0],
  ['Retry-After with surrounding spaces', 2, ' 12 ', 0.25],
  ['Retry-After at its upper limit', 1, '600', 0.999],
  ['Retry-After above the limit is ignored', 3, '601', 0.5],
  ['Retry-After of zero is ignored', 3, '0', 0.5],
  ['Retry-After as a date is ignored', 2, 'Wed, 02 Dec 2026 09:30:00 GMT', 0.5],
  ['Retry-After with a fraction is ignored', 2, '1.5', 0.5],
  ['Retry-After with a sign is ignored', 2, '+5', 0.5],
  ['empty Retry-After is ignored', 4, '', 0.5],
].map(([name, failures, retryAfter, random]) => ({
  name,
  input: { failures, retryAfter, random },
  expected: { delayMs: delayMs(failures, retryAfter, random) },
}))

const bridgeCases = [
  ['ready', '{"type":"ready","x":16,"y":120.5,"width":343,"height":212}', 0],
  ['ready with zero size', '{"type":"ready","x":0,"y":0,"width":0,"height":0}', 0],
  ['ready with an unknown field', '{"type":"ready","x":1,"y":2,"width":3,"height":4,"extra":true}', 0],
  ['ready at the upper bound', '{"type":"ready","x":0,"y":0,"width":100000,"height":100000}', 0],
  ['ready above the upper bound', '{"type":"ready","x":0,"y":0,"width":100001,"height":10}', 0],
  ['ready with a negative number', '{"type":"ready","x":-1,"y":0,"width":10,"height":10}', 0],
  ['ready with a missing number', '{"type":"ready","x":1,"y":2,"width":3}', 0],
  ['ready with a numeric string', '{"type":"ready","x":"1","y":2,"width":3,"height":4}', 0],
  ['click on a link', '{"type":"click","label":"cta","link":0}', 2],
  ['click on the last link', '{"type":"click","label":null,"link":1}', 2],
  ['click without a link', '{"type":"click","label":"more","link":null}', 2],
  ['click with fields left out', '{"type":"click"}', 2],
  ['click with a link index out of range', '{"type":"click","label":null,"link":2}', 2],
  ['click with a negative link index', '{"type":"click","label":null,"link":-1}', 2],
  ['click with a fractional link index', '{"type":"click","label":null,"link":0.5}', 2],
  ['click with a link when there are none', '{"type":"click","label":null,"link":0}', 0],
  ['click with a URL instead of an index', '{"type":"click","label":null,"link":"https://example.com/"}', 2],
  ['click with a 64-unit label', `{"type":"click","label":"${repeat('l', 64)}","link":null}`, 0],
  ['click with a 65-unit label', `{"type":"click","label":"${repeat('l', 65)}","link":null}`, 0],
  ['click with a numeric label', '{"type":"click","label":7,"link":null}', 0],
  ['dismiss', '{"type":"dismiss"}', 0],
  ['dismiss with an unknown field', '{"type":"dismiss","reason":"x"}', 0],
  ['unknown type', '{"type":"resize","height":10}', 0],
  ['missing type', '{"x":1}', 0],
  ['not an object', '"ready"', 0],
  ['an array', '[{"type":"dismiss"}]', 0],
  ['null', 'null', 0],
  ['not JSON', '{type:ready}', 0],
  ['empty string', '', 0],
  ['longer than 4096 characters', `{"type":"dismiss","pad":"${repeat('p', 4096)}"}`, 0],
].map(([name, json, linkCount]) => ({
  name,
  input: { json, linkCount },
  expected: validateBridgeMessage(json, linkCount),
}))

const longPath = `https://shop.example.com/${repeat('z', 2100)}`
const urlCases = [
  ['plain page', 'page', 'https://shop.example.com/products/shoes'],
  ['root without a slash', 'page', 'https://shop.example.com'],
  ['fragment is removed', 'page', 'https://shop.example.com/cart#step-2'],
  ['credentials are removed', 'page', 'https://alice:secret@shop.example.com/account'],
  ['unlisted query parameters are removed', 'page', 'https://shop.example.com/search?q=red+shoes&page=2'],
  [
    'listed query parameters are kept in order',
    'page',
    'https://shop.example.com/?utm_source=news&token=abc&utm_campaign=spring',
  ],
  ['a parameter without a value', 'page', 'https://shop.example.com/?utm_source&x=1'],
  ['empty pairs are dropped', 'page', 'https://shop.example.com/?&&utm_medium=mail&'],
  ['names are compared after decoding', 'page', 'https://shop.example.com/?utm%5Fsource=a&UTM_SOURCE=b'],
  [
    'a name that cannot be decoded matches nothing',
    'page',
    'https://shop.example.com/?%E0%A4%A=1&utm_term=x',
  ],
  ['a plus sign in a name stays literal', 'page', 'https://shop.example.com/?utm+source=a&utm_content=b'],
  ['the raw value is kept as it is', 'page', 'https://shop.example.com/?utm_campaign=50%25%20off+now'],
  [
    'a 32-character hexadecimal segment is hidden',
    'page',
    'https://shop.example.com/reset/0123456789abcdef0123456789ABCDEF/confirm',
  ],
  [
    'a 31-character hexadecimal segment is kept',
    'page',
    'https://shop.example.com/o/0123456789abcdef0123456789abcde',
  ],
  [
    'a mixed token of 24 characters is hidden',
    'page',
    'https://shop.example.com/invite/Ab3dEf6hIj9kLm2nOp5qRs8t',
  ],
  [
    'a long lower-case slug is kept',
    'page',
    'https://shop.example.com/blog/a-very-long-article-title-in-lower-case-2026',
  ],
  ['a long token without a digit is kept', 'page', 'https://shop.example.com/x/AbcdefGhijklMnopqrStuvwxYz'],
  ['a 23-character mixed token is kept', 'page', 'https://shop.example.com/x/Ab3dEf6hIj9kLm2nOp5qRs8'],
  ['a UUID segment is hidden', 'page', 'https://shop.example.com/reset/550e8400-e29b-41d4-a716-446655440000'],
  [
    'an upper-case UUID segment is hidden',
    'page',
    'https://shop.example.com/users/550E8400-E29B-41D4-A716-446655440000/orders',
  ],
  [
    'hexadecimal groups of other lengths are kept',
    'page',
    'https://shop.example.com/sku/550e8400-e29b-41d4-a716-44665544',
  ],
  [
    'a UUID with other text in the segment is kept',
    'page',
    'https://shop.example.com/files/550e8400-e29b-41d4-a716-446655440000.pdf',
  ],
  ['host and scheme are lower-cased by the parser', 'page', 'HTTPS://Shop.Example.COM/Path'],
  ['the default port is dropped by the parser', 'page', 'https://shop.example.com:443/a'],
  ['another port is kept', 'page', 'http://localhost:5173/a?utm_source=dev'],
  ['dot segments are resolved by the parser', 'page', 'https://shop.example.com/a/b/../c/./d'],
  ['non-ASCII path is percent-encoded by the parser', 'page', 'https://shop.example.com/商品/靴'],
  ['an over-long query is dropped', 'page', `https://shop.example.com/p?utm_content=${repeat('c', 2100)}`],
  ['an over-long path is discarded', 'page', longPath],
  ['a file URL is not measured', 'page', 'file:///Users/someone/page.html'],
  ['an extension page is not measured', 'page', 'chrome-extension://abcdefghijklmnop/page.html'],
  ['a relative reference is not a URL', 'page', '/products/shoes'],
  ['empty input', 'page', ''],
  [
    'referrer keeps origin and path only',
    'referrer',
    'https://search.example.org/results?q=private+words#top',
  ],
  [
    'referrer hides a secret segment',
    'referrer',
    'https://mail.example.org/t/0123456789abcdef0123456789abcdef',
  ],
  [
    'referrer hides a UUID segment',
    'referrer',
    'https://portal.example.org/u/550e8400-e29b-41d4-a716-446655440000',
  ],
  ['referrer with credentials', 'referrer', 'https://bob:pw@portal.example.org/home'],
  ['referrer from an app scheme is omitted', 'referrer', 'android-app://org.example.reader/'],
  ['empty referrer is omitted', 'referrer', ''],
].map(([name, kind, url]) => ({
  name,
  input: { kind, url },
  expected: kind === 'referrer' ? cleanReferrer(url) : cleanUrl(url),
}))

const MINUTE = 60 * 1000
const sessionNow = Date.UTC(2026, 11, 1, 9, 30, 0, 0)
const sessionCases = [
  ['first page view ever', null, 'page_view'],
  ['first screen view ever', null, 'screen_view'],
  ['first custom event ever', null, 'custom'],
  ['a leave event never starts a session, even without one', null, 'page_leave'],
  ['one millisecond after the last event', 1, 'custom'],
  ['29 minutes 59.999 seconds after the last event', 30 * MINUTE - 1, 'page_view'],
  ['exactly 30 minutes after the last event', 30 * MINUTE, 'page_view'],
  ['30 minutes and one millisecond', 30 * MINUTE + 1, 'screen_view'],
  ['a custom event after two hours', 120 * MINUTE, 'custom'],
  ['setUser after two hours', 120 * MINUTE, 'user_link'],
  ['setProfile after two hours', 120 * MINUTE, 'profile_set'],
  ['returning to the foreground after two hours', 120 * MINUTE, 'app_foreground'],
  ['returning to the foreground after five minutes', 5 * MINUTE, 'app_foreground'],
  ['page_leave after two hours stays in its session', 120 * MINUTE, 'page_leave'],
  ['screen_leave after two hours stays in its session', 120 * MINUTE, 'screen_leave'],
  ['going to the background after two hours', 120 * MINUTE, 'app_background'],
  ['an impression after two hours', 120 * MINUTE, 'campaign_impression'],
  ['an exposure after two hours', 120 * MINUTE, 'campaign_exposure'],
  ['a click after two hours', 120 * MINUTE, 'campaign_click'],
  ['a dismissal after two hours', 120 * MINUTE, 'campaign_dismiss'],
  ['opening a push notification after two hours', 120 * MINUTE, 'push_open'],
  ['opening a push notification after five minutes', 5 * MINUTE, 'push_open'],
  ['opening a push notification as the first event ever', null, 'push_open'],
  ['the clock went backwards', -10 * MINUTE, 'page_view'],
].map(([name, elapsedMs, eventType]) => {
  const lastEventAtMs = elapsedMs === null ? null : sessionNow - elapsedMs
  return {
    name,
    input: { lastEventAtMs, nowMs: sessionNow, eventType },
    expected: startsSession(lastEventAtMs, sessionNow, eventType),
  }
})

const appSchemes = ['exampleapp', 'app+v1.x-y']
const scriptScheme = ['java', 'script'].join('')
const linkCases = [
  ['https', 'https://shop.example.com/sale?from=message#top', [], false],
  ['https with an upper-case scheme', 'HTTPS://shop.example.com/', [], false],
  ['https with a port', 'https://shop.example.com:8443/a', [], false],
  ['http is not followed by default', 'http://shop.example.com/', [], false],
  ['http when the option allows it', 'http://shop.example.com/', [], true],
  ['mailto', 'mailto:support@example.com', [], false],
  ['tel', 'tel:+81-3-0000-0000', [], false],
  ['a listed app scheme', 'exampleapp://orders/42', appSchemes, false],
  ['a listed app scheme in another case', 'ExampleApp://orders/42', appSchemes, false],
  ['a listed scheme with punctuation', 'app+v1.x-y://open', appSchemes, false],
  ['an app scheme that is not listed', 'otherapp://orders/42', appSchemes, false],
  ['an app scheme with nothing listed', 'exampleapp://orders/42', [], false],
  ['javascript is never followed', `${scriptScheme}:alert(1)`, [], false],
  ['javascript is never followed, even when listed', `${scriptScheme}:alert(1)`, [scriptScheme], false],
  ['data is never followed, even when listed', 'data:text/html,hello', ['data'], false],
  ['file is never followed, even when listed', 'file:///etc/hosts', ['file'], false],
  ['intent is never followed, even when listed', 'intent://scan/#Intent;end', ['intent'], false],
  ['about is never followed, even when listed', 'about:blank', ['about'], false],
  ['blob is never followed, even when listed', 'blob:https://shop.example.com/1', ['blob'], false],
  ['content is never followed, even when listed', 'content://media/1', ['content'], false],
  ['vbscript is never followed, even when listed', 'vbscript:msgbox', ['vbscript'], false],
  [
    'view-source is never followed, even when listed',
    'view-source:https://example.com/',
    ['view-source'],
    false,
  ],
  ['ws is never followed, even when listed', 'ws://shop.example.com/live', ['ws'], false],
  ['wss is never followed, even when listed', 'wss://shop.example.com/live', ['wss'], false],
  ['ftp is never followed, even when listed', 'ftp://files.example.com/a.txt', ['ftp'], false],
  ['WSS in upper case is never followed, even when listed', 'WSS://shop.example.com/live', ['wss'], false],
  ['ws is not followed without a listing', 'ws://shop.example.com/live', [], false],
  ['https without slashes', 'https:shop.example.com', [], false],
  ['https with one slash', 'https:/shop.example.com', [], false],
  ['https without a host', 'https:///path', [], false],
  ['https with credentials', 'https://user@shop.example.com/', [], false],
  ['https with a password', 'https://user:pw@shop.example.com/', [], false],
  ['an at sign in the path is fine', 'https://shop.example.com/@user', [], false],
  ['an at sign in the query is fine', 'https://shop.example.com/?to=a@example.com', [], false],
  ['a space inside', 'https://shop.example.com/a b', [], false],
  ['a leading space', ' https://shop.example.com/', [], false],
  ['a tab inside the scheme', 'java\tscript:alert(1)', ['java'], false],
  ['a line break inside', 'https://shop.example.com/\n', [], false],
  ['a backslash', 'https:\\\\shop.example.com/', [], false],
  ['a control character', 'https://shop.example.com/\u0001', [], false],
  ['a C1 control character', 'https://shop.example.com/\u0085', [], false],
  ['a path without a scheme', '/products/shoes', [], false],
  ['a host without a scheme', 'shop.example.com/sale', [], false],
  ['a colon first', '://shop.example.com', [], false],
  ['a scheme that starts with a digit', '1app://open', ['1app'], false],
  ['full-width letters are not a scheme', '\uff48\uff54\uff54\uff50\uff53://shop.example.com/', [], false],
  ['empty', '', [], false],
  ['2048 units', `https://shop.example.com/${repeat('a', 2048 - 25)}`, [], false],
  ['2049 units', `https://shop.example.com/${repeat('a', 2049 - 25)}`, [], false],
].map(([name, url, linkSchemes, allowHttpLinks]) => ({
  name,
  input: { url, linkSchemes, allowHttpLinks },
  expected: mayFollowLink(url, linkSchemes, allowHttpLinks),
}))

const batchNow = Date.UTC(2026, 11, 1, 9, 30, 0, 0)
const entry = (visitorId, ageMs, bytes) => ({ visitorId, createdAtMs: batchNow - ageMs, bytes })
const many = (count, visitorId) => Array.from({ length: count }, () => entry(visitorId, 1000, 400))
const DAY = 24 * 60 * MINUTE
const batchCases = [
  ['an empty queue', []],
  ['one event', [entry('a', 1000, 400)]],
  ['twenty events', many(20, 'a')],
  ['twenty-one events', many(21, 'a')],
  ['a batch ends before another visitor', [...many(3, 'a'), ...many(2, 'b')]],
  ['a single event of an earlier visitor', [entry('a', 5000, 400), ...many(4, 'b')]],
  ['the size limit ends a batch', [entry('a', 1, 30000), entry('a', 1, 30000), entry('a', 1, 2000)]],
  ['exactly the size limit', [entry('a', 1, 30000), entry('a', 1, 31440)]],
  ['one byte above the size limit', [entry('a', 1, 30000), entry('a', 1, 31441)]],
  ['an oversized event travels alone', [entry('a', 1, 100000), entry('a', 1, 10)]],
  ['an oversized event after a small one', [entry('a', 1, 10), entry('a', 1, 100000)]],
  ['an expired event at the head', [entry('a', 8 * DAY, 400), ...many(2, 'a')]],
  ['an expired event in the middle', [entry('a', 1000, 400), entry('a', 8 * DAY, 400), entry('a', 500, 400)]],
  ['exactly seven days old is kept', [entry('a', 7 * DAY, 400)]],
  ['one millisecond older than seven days', [entry('a', 7 * DAY + 1, 400)]],
  ['everything expired', [entry('a', 9 * DAY, 400), entry('b', 8 * DAY, 400)]],
  [
    'an expired event of another visitor does not end the batch',
    [entry('a', 1000, 400), entry('b', 8 * DAY, 400), entry('a', 500, 400)],
  ],
].map(([name, queue]) => ({
  name: `batch: ${name}`,
  input: { kind: 'batch', nowMs: batchNow, queue },
  expected: buildBatch(queue, batchNow),
}))

const overflowCases = [
  ['the oldest ordinary event goes first', ['page_view', 'custom', 'page_leave']],
  ['campaign events and user_link are kept', ['campaign_impression', 'user_link', 'page_view', 'custom']],
  ['user_link at the head is kept', ['user_link', 'campaign_click', 'custom', 'page_view']],
  ['session_start is an ordinary event', ['campaign_dismiss', 'session_start', 'custom']],
  ['only protected events: the oldest goes', ['campaign_exposure', 'user_link', 'campaign_click']],
  ['a push open is kept', ['push_open', 'page_view', 'custom']],
  ['a push open and campaign events only', ['push_open', 'campaign_click', 'user_link']],
].map(([name, queue]) => ({
  name: `overflow: ${name}`,
  ...(queue.includes('push_open') ? { scope: 'apps' } : {}),
  input: { kind: 'overflow', queue },
  expected: overflowIndex(queue),
}))

const statusCases = [
  0, 100, 199, 200, 204, 299, 300, 301, 307, 308, 400, 401, 403, 404, 408, 413, 415, 429, 499, 500, 502, 503,
  599, 600,
].map((status) => ({
  name: `status: ${status}`,
  input: { kind: 'status', status },
  expected: classifyStatus(status),
}))

const message = (campaignId, variantId, coexistence, position) => ({
  campaignId,
  variantId,
  coexistence,
  position,
})
const fire = (m, renders) =>
  renders === undefined ? { op: 'fire', message: m } : { op: 'fire', message: m, renders }
const close = (campaignId) => ({ op: 'close', campaignId })
const A = message('cmp_a', 'var_1', 'exclusive', 'center')
const B = message('cmp_b', 'var_1', 'exclusive', 'bottom')
const C = message('cmp_c', 'var_1', 'parallel', 'top')
const D = message('cmp_d', 'var_1', 'parallel', 'bottom-right')
const E = message('cmp_e', 'var_1', 'parallel', 'top')
const F = message('cmp_f', 'var_1', 'exclusive', 'top')
const holdoutExclusive = message('cmp_h', null, 'exclusive', null)
const holdoutParallel = message('cmp_p', null, 'parallel', null)
const pairing = {
  campaignId: 'ayumi:pairing',
  variantId: 'system',
  coexistence: 'parallel',
  position: 'top',
  system: true,
}
const gateCases = [
  ['one exclusive variant', [fire(A)]],
  ['a trigger that fires twice exposes once', [fire(A), fire(A)]],
  ['a second exclusive variant is discarded', [fire(A), fire(B)]],
  ['a discarded message stays discarded at this location', [fire(A), fire(B), close('cmp_a'), fire(B)]],
  ['closing an exclusive variant does not free the location', [fire(A), close('cmp_a'), fire(B)]],
  ['an exclusive holdout blocks an exclusive variant', [fire(holdoutExclusive), fire(A)]],
  ['an exclusive variant blocks an exclusive holdout', [fire(A), fire(holdoutExclusive)]],
  ['a holdout that fires twice is exposed once', [fire(holdoutParallel), fire(holdoutParallel)]],
  ['parallel variants at different positions', [fire(C), fire(D)]],
  ['parallel variants at the same position', [fire(C), fire(E)]],
  [
    'an occupied variant is not retried after the position is free',
    [fire(C), fire(E), close('cmp_c'), fire(E)],
  ],
  ['a freed position can be used by another message', [fire(C), close('cmp_c'), fire(E)]],
  ['exclusive then parallel', [fire(A), fire(C)]],
  ['parallel then exclusive', [fire(C), fire(A)]],
  ['an exclusive variant whose position is occupied still claims the location', [fire(C), fire(F), fire(A)]],
  [
    'a parallel holdout is exposed while its campaign position would be occupied',
    [fire(C), fire(holdoutParallel)],
  ],
  ['a variant that cannot be rendered', [fire(C, false)]],
  ['a failed variant does not occupy its position', [fire(C, false), fire(E)]],
  ['a failed exclusive variant still claims the location', [fire(A, false), fire(B)]],
  ['a system message bypasses the gate', [fire(A), fire(pairing), fire(pairing)]],
  ['a system message does not occupy its position', [fire(pairing), fire(C)]],
  ['closing a message that is not visible', [close('cmp_a'), fire(holdoutParallel), close('cmp_p')]],
  [
    'several messages in one decision',
    [fire(C), fire(holdoutExclusive), fire(D), fire(A), fire(E), close('cmp_d'), fire(B)],
  ],
].map(([name, steps]) => ({ name, input: { steps }, expected: runGate(steps) }))

const PUSH_TOKEN = /^[A-Za-z0-9_.:-]{32,4096}$/
const OPEN_TOKEN_PART = /^[A-Za-z0-9_-]+$/
const REFRESH_AFTER_MS = 30 * DAY

function pushTokenValid(value) {
  return typeof value === 'string' && PUSH_TOKEN.test(value)
}

function openTokenShape(value) {
  if (typeof value !== 'string' || value.length > 1024) return false
  const parts = value.split('.')
  return parts.length === 2 && parts.every((part) => OPEN_TOKEN_PART.test(part))
}

function pushOpenData(data, linkSchemes, allowHttpLinks) {
  if (!openTokenShape(data.ayumi)) return { record: false, link: null }
  const link = data.ayumi_link
  const followed = typeof link === 'string' && mayFollowLink(link, linkSchemes, allowHttpLinks)
  return { record: true, link: followed ? link : null }
}

function pushTokenDigest(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 16)
}

function pushRefreshDue(stored, digest, visitorId, nowMs) {
  if (digest === null) return stored === null ? 'none' : 'remove'
  if (stored === null || stored.digest !== digest || stored.visitorId !== visitorId) return 'register'
  if (nowMs < stored.atMs || nowMs - stored.atMs >= REFRESH_AFTER_MS) return 'register'
  return 'none'
}

const fcmToken = `fExample-token_1:APA91b${repeat('Q', 140)}`
const openToken = 'eyJ0IjoicCJ9.c2lnbmF0dXJlLWJ5dGVz'
const tokenCases = [
  ['a typical registration token', fcmToken],
  ['32 characters', repeat('a', 32)],
  ['31 characters', repeat('a', 31)],
  ['4096 characters', repeat('b', 4096)],
  ['4097 characters', repeat('b', 4097)],
  ['every allowed punctuation', `${repeat('c', 28)}_.:-`],
  ['a space inside', `${repeat('d', 20)} ${repeat('d', 20)}`],
  ['a slash inside', `${repeat('d', 20)}/${repeat('d', 20)}`],
  ['a plus sign inside', `${repeat('d', 20)}+${repeat('d', 20)}`],
  ['an equals sign at the end', `${repeat('d', 40)}=`],
  ['a trailing line break', `${repeat('e', 40)}\n`],
  ['a non-ASCII letter', `${repeat('f', 40)}é`],
  ['empty', ''],
  ['not a string', 42],
  ['null', null],
].map(([name, value]) => ({
  name: `token: ${name}`,
  input: { kind: 'token', value },
  expected: pushTokenValid(value),
}))

const openCases = [
  ['an Ayumi notification without a link', { ayumi: openToken }, [], false],
  [
    'an Ayumi notification with an https link',
    { ayumi: openToken, ayumi_link: 'https://shop.example.com/sale' },
    [],
    false,
  ],
  [
    'a link with a listed app scheme',
    { ayumi: openToken, ayumi_link: 'exampleapp://orders/42' },
    appSchemes,
    false,
  ],
  [
    'a link with an app scheme that is not listed',
    { ayumi: openToken, ayumi_link: 'otherapp://orders/42' },
    appSchemes,
    false,
  ],
  ['an http link by default', { ayumi: openToken, ayumi_link: 'http://shop.example.com/' }, [], false],
  [
    'an http link when the option allows it',
    { ayumi: openToken, ayumi_link: 'http://shop.example.com/' },
    [],
    true,
  ],
  ['a script link', { ayumi: openToken, ayumi_link: `${scriptScheme}:alert(1)` }, [scriptScheme], false],
  ['a relative link', { ayumi: openToken, ayumi_link: '/sale' }, [], false],
  ['a link that is not a string', { ayumi: openToken, ayumi_link: 7 }, [], false],
  ['a notification of another sender', { title: 'Hello', link: 'https://shop.example.com/' }, [], false],
  ['a link without an open token', { ayumi_link: 'https://shop.example.com/' }, [], false],
  ['an empty open token', { ayumi: '' }, [], false],
  ['an open token without a dot', { ayumi: 'eyJ0IjoicCJ9' }, [], false],
  ['an open token with two dots', { ayumi: 'eyJ0.IjoicCJ9.c2ln' }, [], false],
  ['an open token with an empty part', { ayumi: 'eyJ0IjoicCJ9.' }, [], false],
  ['an open token with padding', { ayumi: 'eyJ0IjoicCJ9.c2ln==' }, [], false],
  ['an open token with a plus sign', { ayumi: 'eyJ0+IjoicCJ9.c2ln' }, [], false],
  ['an open token of 1024 characters', { ayumi: `${repeat('a', 511)}.${repeat('b', 512)}` }, [], false],
  ['an open token of 1025 characters', { ayumi: `${repeat('a', 512)}.${repeat('b', 512)}` }, [], false],
  ['an open token that is not a string', { ayumi: 12 }, [], false],
].map(([name, data, linkSchemes, allowHttpLinks]) => ({
  name: `open: ${name}`,
  input: { kind: 'open', data, linkSchemes, allowHttpLinks },
  expected: pushOpenData(data, linkSchemes, allowHttpLinks),
}))

const digestCases = [
  ['a typical registration token', fcmToken],
  ['the shortest token', repeat('a', 32)],
  ['a long token', repeat('Zz9_', 1024)],
].map(([name, token]) => ({
  name: `digest: ${name}`,
  input: { kind: 'digest', token },
  expected: pushTokenDigest(token),
}))

const pushNow = Date.UTC(2026, 11, 10, 9, 0, 0, 0)
const visitorA = 'v0123456789abcdef'
const visitorB = 'vfedcba9876543210'
const digestA = pushTokenDigest(fcmToken)
const digestB = pushTokenDigest(repeat('a', 32))
const stored = (digest, visitorId, ageMs) => ({ digest, visitorId, atMs: pushNow - ageMs })
const refreshCases = [
  ['first registration', null, digestA, visitorA],
  ['nothing stored and no token', null, null, visitorA],
  ['the same token a day later', stored(digestA, visitorA, DAY), digestA, visitorA],
  ['a new token', stored(digestA, visitorA, DAY), digestB, visitorA],
  ['a new visitor after reset', stored(digestA, visitorA, DAY), digestA, visitorB],
  ['29 days and 23 hours later', stored(digestA, visitorA, 30 * DAY - 60 * MINUTE), digestA, visitorA],
  ['exactly 30 days later', stored(digestA, visitorA, 30 * DAY), digestA, visitorA],
  ['more than 30 days later', stored(digestA, visitorA, 45 * DAY), digestA, visitorA],
  ['the clock went backwards', stored(digestA, visitorA, -DAY), digestA, visitorA],
  ['the token was removed', stored(digestA, visitorA, DAY), null, visitorA],
].map(([name, storedValue, digest, visitorId]) => ({
  name: `refresh: ${name}`,
  input: { kind: 'refresh', stored: storedValue, digest, visitorId, nowMs: pushNow },
  expected: pushRefreshDue(storedValue, digest, visitorId, pushNow),
}))

const pushCases = [...tokenCases, ...openCases, ...digestCases, ...refreshCases]

const files = {
  'validation.json': validationCases,
  'trigger-conditions.json': conditionCases,
  'timestamps.json': timestampCases,
  'backoff.json': backoffCases,
  'transport.json': [...batchCases, ...overflowCases, ...statusCases],
  'sessions.json': sessionCases,
  'gate.json': gateCases,
  'links.json': linkCases,
  'push.json': pushCases,
  'bridge-messages.json': bridgeCases,
  'url-hygiene.json': urlCases,
}

let stale = 0
await mkdir(outDir, { recursive: true })
for (const [file, cases] of Object.entries(files)) {
  const path = join(outDir, file)
  const next = `${JSON.stringify(cases, null, 2)}\n`
  if (checkOnly) {
    const current = await readFile(path, 'utf8').catch(() => '')
    if (current !== next) {
      stale += 1
      process.stderr.write(`generate-conformance: ${file} is out of date\n`)
    }
    continue
  }
  await writeFile(path, next)
  process.stdout.write(`generate-conformance: wrote ${file} (${cases.length} vectors)\n`)
}

if (stale > 0) process.exit(1)
