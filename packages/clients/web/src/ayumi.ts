declare const __VERSION__: string
declare const __DEBUG__: boolean
declare const __CLASSIC__: boolean
declare const __TEST__: boolean

export type Scalar = string | number | boolean
export type Properties = Record<string, Scalar>
export type ProfileInput = Record<string, Scalar>

export interface AyumiEvent {
  name: string
  properties?: Properties
}

export interface InitOptions {
  endpoint: string
  clientKey: string
  autoPageView?: boolean
  hashRouting?: boolean
  requireConsent?: boolean
  queryAllowlist?: string[]
  appVersion?: string
}

export interface PageOverrides {
  url?: string
  title?: string
}

type Json = Record<string, unknown>
type Entry = [visitorId: string, event: Json]
type Custom = [name: string, properties: Properties]

interface Session {
  id: string
  last: number
}

interface Condition {
  property: string
  operator: string
  value?: unknown
}

interface Trigger {
  type: string
  seconds: number
  percent: number
  name: string
  conditions?: Condition[]
}

interface Message {
  campaignId: string
  variantId: string | null
  token: string
  coexistence: string
  trigger: Trigger
  layout: { position: unknown; backdrop: unknown; dismissOnBackdrop: unknown } | null
  content: { frame: string; frameCss: string; html: string; css: string } | null
  system?: string
}

interface Shown {
  message_: Message
  host_: HTMLElement
  box_: HTMLElement
  root_: ShadowRoot
  inner_: ShadowRoot
  focus_: Element | null
  modal_: boolean
  position_: unknown
}

interface Policy {
  createHTML(markup: string): unknown
}

const WEEK = 6048e5
const HALF_HOUR = 18e5
const BATCH_BYTES = 61440
const PROTECTED = /^(user_link|campaign_)/
const BLOCKED = /^(script|style|iframe|object|embed|link|meta|base|form|template|svg|math)$/i
const OPERATORS = /^(n?eq|[gl]te?|contains|(not_)?exists)$/
const FOCUSABLE = 'a[href],button:not([disabled]),summary,[tabindex="0"]'

let active = false
let doc: Document
let base: string
let clientKey: string
let requireConsent: boolean
let hashRouting: boolean
let allowlist = 'utm_source,utm_medium,utm_campaign,utm_term,utm_content'.split(',')
let device: Json | undefined
let visitor = ''
let tab = ''
let warned = false
let refused = false

let flushTimer: number | undefined
let backoffTimer: number | undefined
let dwellTimer: number | undefined
let sending = false
let flushAgain = false
let failures = 0

let here: PageOverrides | undefined
let currentKey = ''
let sequence = 0
let viewed = false
let current: Json = {}
let pageSession = ''
let pageVisitor = ''
let leaveId = ''
let referrer = ''
let dwell = 0
let visibleSince = 0
let maxScroll = 0
let scrolled = false
let wantsDecision = false
let decision: { at_: number } | null = null
let customs: Custom[] = []
let armed: Message[] = []
let handled = new Set<string>()
let exclusiveExposed = false
let policy: Policy | null | undefined
const shown: Shown[] = []

const log = (...parts: unknown[]): void => {
  window.console.debug(
    '[ayumi]',
    ...parts.map((part) =>
      part instanceof Error
        ? String(part)
        : parse(
            JSON.stringify(part, (key, value: unknown) =>
              /^(clientKey|visitorId|sessionId|userId|proof|token|previewCode)$/.test(key) ? '~' : value,
            ),
          ),
    ),
  )
}

const safe =
  <A extends unknown[]>(run: (...args: A) => unknown) =>
  (...args: A): void => {
    try {
      run(...args)
    } catch (error) {
      if (__DEBUG__) log('error', error)
    }
  }

const later = (run: () => void, ms: number): number => setTimeout(safe(run), ms)

const on = (
  target: EventTarget,
  type: string,
  run: (event: Event) => void,
  options?: AddEventListenerOptions,
): void => {
  target.addEventListener(type, safe(run), options)
}

const store = (session?: boolean): Storage => (session ? sessionStorage : localStorage)
const get = (key: string, session?: boolean): string | null => store(session).getItem('ayumi.' + key)
const put = (key: string, value: string, session?: boolean): void => {
  store(session).setItem('ayumi.' + key, value)
}
const del = (key: string, session?: boolean): void => {
  store(session).removeItem('ayumi.' + key)
}

const parse = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? '')
  } catch {
    return null
  }
}

const random = (): number => crypto.getRandomValues(new Uint8Array(1))[0] as number

const uuid = (): string =>
  '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (digit) =>
    (+digit ^ (random() & (15 >> (+digit / 4)))).toString(16),
  )

const iso = (ms: number): string => new Date(ms).toISOString()

const size = (text: string): number => new Blob([text]).size

const cut = (text: string, max: number): string =>
  text.length > max ? text.slice(0, text.charCodeAt(max - 1) >> 10 === 54 ? max - 1 : max) : text

const validName = (name: unknown): name is string =>
  typeof name === 'string' && /^[A-Za-z][\w.:-]{0,63}$/.test(name) && !/^ayumi/i.test(name)

const scalars = (input: unknown): Properties | null | undefined => {
  if (input === null || input === undefined) return undefined
  if (typeof input !== 'object' || Array.isArray(input)) return null
  const out = Object.create(null) as Properties
  for (const key of Object.keys(input)) {
    const value = (input as Json)[key]
    if (value === null || value === undefined) continue
    if (
      /^(__proto__|prototype|constructor)$/.test(key) ||
      !(
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && isFinite(value))
      )
    ) {
      return null
    }
    out[key] = value
  }
  return out
}

const matches = (conditions: Condition[], properties: Properties): boolean =>
  conditions.every((condition) => {
    const present = condition.property in properties
    const actual = properties[condition.property]
    const expected = condition.value
    const operator = condition.operator
    const equal = expected !== null && expected !== undefined && actual === expected
    return operator === 'exists'
      ? present
      : operator === 'not_exists'
        ? !present
        : operator === 'eq'
          ? equal
          : operator === 'neq'
            ? !equal
            : operator === 'contains'
              ? typeof actual === 'string' && typeof expected === 'string' && actual.includes(expected)
              : typeof actual === 'number' &&
                typeof expected === 'number' &&
                (operator === 'gt'
                  ? actual > expected
                  : operator === 'gte'
                    ? actual >= expected
                    : operator === 'lt'
                      ? actual < expected
                      : operator === 'lte' && actual <= expected)
  })

const secret = (segment: string): boolean =>
  /^([0-9a-f]{32,}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(segment) ||
  (/^[\w-]{24,}$/.test(segment) && /[a-z]/.test(segment) && /[A-Z]/.test(segment) && /\d/.test(segment))

const clean = (input: string, originAndPath?: boolean): string | null => {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }
  if (!/^https?:$/.test(url.protocol)) return null
  const kept = originAndPath
    ? []
    : url.search
        .slice(1)
        .split('&')
        .filter((pair) => {
          try {
            return allowlist.includes(decodeURIComponent(pair.replace(/=.*/, '')))
          } catch {
            return false
          }
        })
  const path =
    url.origin +
    url.pathname
      .split('/')
      .map((segment) => (secret(segment) ? '~' : segment))
      .join('/')
  const full = kept.length ? path + '?' + kept.join('&') : path
  return full.length <= 2048 ? full : path.length <= 2048 ? path : null
}

const startsSession = (last: number | null, now: number, type: string): boolean =>
  !/_leave|backg|^camp/.test(type) && (last === null || now - last >= HALF_HOUR)

const delay = (failed: number, retryAfter: string | null | undefined, unit: number): number => {
  const header = (retryAfter ?? '').trim()
  const seconds = /^\d{1,3}$/.test(header) && +header > 0 && +header < 601 ? +header : 0
  return Math.round(
    (seconds ? seconds * (1 + unit * 0.2) : Math.min(300, 2 ** (failed - 1)) * (0.8 + unit * 0.4)) * 1e3,
  )
}

const classify = (status: number): number =>
  status > 199 && status < 300
    ? 1
    : status === 408 || status === 429 || (status > 499 && status < 600)
      ? 0
      : 2

const victim = (queue: Entry[]): number => {
  const index = queue.findIndex((entry) => !PROTECTED.test(entry[1].type as string))
  return index < 0 ? 0 : index
}

const plan = (
  queue: Entry[],
  now: number,
  bytes = (event: Json): number => size(JSON.stringify(event)),
): [alive: Entry[], take: number] => {
  const alive = queue.filter((entry) => now - Date.parse(entry[1].timestamp as string) <= WEEK)
  let take = 0
  let total = 0
  for (const entry of alive) {
    const weight = bytes(entry[1])
    if (take > 19 || (take && (entry[0] !== (alive[0] as Entry)[0] || total + weight > BATCH_BYTES))) break
    take++
    total += weight
  }
  return [alive, take]
}

const readQueue = (): Entry[] => {
  const queue = parse(get('q'))
  return Array.isArray(queue) ? queue.filter(isEntry) : []
}

const saveQueue = (queue: Entry[]): void => {
  if (queue.length) put('q', JSON.stringify(queue))
  else del('q')
}

const readSession = (): Session | null => {
  const session = parse(get('s')) as Session | null
  return session && typeof session.id === 'string' && typeof session.last === 'number' ? session : null
}

const leaves = (run: (key: string, entry: unknown) => void): void => {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('ayumi.l.')) run(key, parse(localStorage.getItem(key)))
  }
}

const allowed = (): boolean => {
  const consent = get('c')
  return (
    !refused &&
    (consent === 'granted' ||
      (!consent &&
        !requireConsent &&
        (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl !== true))
  )
}

const wipe = (): void => {
  stop(2)
  del('q')
  del('s')
  del('v')
  del('p', true)
  del('t', true)
  leaves((name) => {
    localStorage.removeItem(name)
  })
  visitor = tab = ''
}

const sync = (): boolean => {
  if (!active) return false
  if (!allowed()) {
    wipe()
    return false
  }
  const stored = get('v')
  if (stored && /^[a-z0-9-]{16,64}$/.test(stored)) visitor = stored
  else put('v', (visitor = uuid()))
  return true
}

const kick = (ms: number): void => {
  if (ms && flushTimer) return
  clearTimeout(flushTimer)
  flushTimer = later(send, ms)
}

const enqueue = (entry: Entry): void => {
  const queue = readQueue()
  let attempts = JSON.stringify(entry).length > 524286 ? 0 : 2
  while (attempts) {
    const text = JSON.stringify([...queue, entry])
    if (queue.length < 1000 && text.length <= 524288) {
      try {
        put('q', text)
        if (__DEBUG__) log('event', entry[1])
        kick(PROTECTED.test(entry[1].type as string) || queue.length > 18 ? 0 : 5e3)
        return
      } catch {
        attempts--
      }
    }
    if (!queue.length) break
    queue.splice(victim(queue), 1)
  }
  if (__DEBUG__) log('dropped', entry[1])
}

const touch = (session: Session | null, now: number, still?: boolean): void => {
  try {
    if (session && !(still && startsSession(session.last, now, '')))
      put('s', JSON.stringify({ id: session.id, last: now }))
  } catch (error) {
    if (__DEBUG__) log('session', error)
  }
}

const push = (type: string, fields: Json, located?: boolean, still?: boolean): string => {
  const now = Date.now()
  let session = readSession()
  if (startsSession(session ? session.last : null, now, type)) {
    session = { id: uuid(), last: now }
    enqueue([visitor, { id: uuid(), timestamp: iso(now), sessionId: session.id, type: 'session_start' }])
  }
  const sessionId = located || !session ? pageSession : session.id
  enqueue([located ? pageVisitor : visitor, { id: uuid(), timestamp: iso(now), sessionId, type, ...fields }])
  touch(session, now, still)
  return sessionId
}

const campaign = (kind: string, message: Message, fields: Json = {}, still?: boolean): void => {
  if (!message.system && viewed && sync())
    push('campaign_' + kind, { token: message.token, ...fields }, true, still)
}

const elapsed = (): number => dwell + (visibleSince ? Date.now() - visibleSince : 0)

const leave = (): Json => ({
  id: leaveId,
  timestamp: iso(Date.now()),
  sessionId: pageSession,
  type: 'page_leave',
  page: current,
  dwellMs: Math.min(864e5, Math.max(0, Math.round(elapsed()))),
  maxScrollPercent: maxScroll,
})

const measure = (): void => {
  const height = doc.documentElement.scrollHeight
  maxScroll = Math.max(
    maxScroll,
    height > 0 ? Math.min(100, Math.round(((scrollY + innerHeight) / height) * 100)) || 0 : 0,
  )
}

const pending = (): { at_: number } | null => {
  if (decision && Date.now() - decision.at_ >= 3e4) decision = null
  return decision
}

const decide = (): void => {
  wantsDecision = false
  decision = { at_: Date.now() }
  kick(0)
}

const again = (): void => {
  for (const item of [...shown]) close(item)
  armed = []
  handled = new Set()
  exclusiveExposed = false
  if (viewed) decide()
}

const close = (item: Shown, reason?: string): void => {
  const index = shown.indexOf(item)
  if (index < 0) return
  shown.splice(index, 1)
  item.host_.remove()
  if (item.focus_?.isConnected) (item.focus_ as HTMLElement).focus()
  if (item.message_.system) {
    if (reason === 'user') {
      del('p', true)
      again()
    }
  } else if (reason) campaign('dismiss', item.message_, { reason }, reason !== 'user')
}

const fill = (root: ShadowRoot, css: string, markup: string): void => {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  root.adoptedStyleSheets = [sheet]
  const template = doc.createElement('template')
  template.innerHTML = (policy as Policy).createHTML(markup) as string
  for (const element of template.content.querySelectorAll('*')) {
    if (BLOCKED.test(element.localName)) element.remove()
    else {
      for (const attribute of [...element.attributes]) {
        const name = attribute.name
        const value = attribute.value.replace(/[^!-~]/g, '')
        if (
          /^(on|style$)/i.test(name) ||
          (/^(href|src)$/i.test(name) &&
            (/^((java|vb)script|wss?|ftp):/i.test(value) ||
              (/^data:/i.test(value) && !(/^src$/i.test(name) && element.localName === 'img'))))
        ) {
          element.removeAttribute(name)
        }
      }
    }
  }
  root.append(template.content)
}

const activate = (item: Shown, event: Event): void => {
  const element = (event.target as Element).closest('a[href],[data-ayumi-action]')
  if (!element) return
  const action = element.getAttribute('data-ayumi-action')
  const label = element.getAttribute('data-ayumi-label')
  const link = element.matches('a[href]')
  if (action === 'close') {
    event.preventDefault()
    close(item, 'user')
  } else if (link || action === 'click') {
    campaign('click', item.message_, label ? { label: cut(label, 64) } : {})
    if (link) {
      send(true)
      close(item)
    }
  }
}

const render = (message: Message): string | undefined => {
  const layout = message.layout
  const content = message.content
  if (policy === undefined) {
    const same = (markup: string): string => markup
    const factory = (window as { trustedTypes?: { createPolicy(name: string, rules: Policy): Policy } })
      .trustedTypes
    try {
      policy = factory ? factory.createPolicy('ayumi', { createHTML: same }) : { createHTML: same }
    } catch {
      policy = null
    }
  }
  const host = doc.createElement('div')
  if (!policy || !layout || !content || !('attachShadow' in host) || !('adoptedStyleSheets' in doc)) {
    return 'unsupported'
  }
  try {
    const root = host.attachShadow({ mode: 'open' })
    fill(root, content.frameCss, content.frame)
    const box = root.getElementById('ayumi-box') as HTMLElement
    const inner = (root.getElementById('ayumi-content') as HTMLElement).attachShadow({ mode: 'open' })
    fill(inner, content.css, content.html)
    const modal = !!layout.backdrop
    const item: Shown = {
      message_: message,
      host_: host,
      box_: box,
      root_: root,
      inner_: inner,
      focus_: modal ? doc.activeElement : null,
      modal_: modal,
      position_: message.system ? null : layout.position,
    }
    const dismiss = (): void => {
      close(item, 'user')
    }
    on(inner, 'click', (event) => {
      activate(item, event)
    })
    root.getElementById('ayumi-close')?.addEventListener('click', safe(dismiss))
    if (layout.dismissOnBackdrop)
      root.getElementById('ayumi-backdrop')?.addEventListener('click', safe(dismiss))
    host.setAttribute('data-ayumi', message.campaignId)
    doc.body.append(host)
    if (modal) box.focus()
    shown.push(item)
  } catch (error) {
    if (__DEBUG__) log('render', error)
    host.remove()
    return 'load_failed'
  }
  return undefined
}

const fire = (message: Message): void => {
  if (message.system) {
    render(message)
    return
  }
  if (handled.has(message.campaignId)) return
  handled.add(message.campaignId)
  if (message.coexistence === 'exclusive') {
    if (exclusiveExposed) return
    exclusiveExposed = true
  }
  let error: string | undefined
  if (message.variantId !== null) {
    error = shown.some((item) => item.position_ === message.layout?.position) ? 'occupied' : render(message)
    if (!error) {
      campaign('impression', message)
      return
    }
  }
  campaign('exposure', message, error ? { renderError: error } : {})
}

const check = (): void => {
  clearTimeout(dwellTimer)
  if (doc.hidden) return
  let next = 0
  for (const message of armed.splice(0)) {
    if (!viewed) break
    const trigger = message.trigger
    const remaining = trigger.seconds * 1e3 - elapsed()
    const due =
      trigger.type === 'dwell'
        ? remaining <= 0
        : trigger.type === 'scroll'
          ? scrolled && maxScroll >= trigger.percent
          : trigger.type !== 'event' ||
            customs.some(
              (custom) => custom[0] === trigger.name && matches(trigger.conditions ?? [], custom[1]),
            )
    if (due) {
      try {
        fire(message)
      } catch (error) {
        if (__DEBUG__) log('error', error)
      }
    } else {
      armed.push(message)
      if (trigger.type === 'dwell') next = next ? Math.min(next, remaining) : remaining
    }
  }
  if (next) dwellTimer = later(check, next)
}

const valid = (message: Message): unknown => {
  const trigger = message.trigger
  return (
    typeof message.campaignId === 'string' &&
    typeof message.token === 'string' &&
    ((!message.system && message.variantId === null) || (message.layout && message.content)) &&
    (trigger.type === 'immediate' ||
      (trigger.type === 'dwell' && trigger.seconds >= 1 && trigger.seconds <= 3600) ||
      (trigger.type === 'scroll' && trigger.percent > 0) ||
      (trigger.type === 'event' &&
        (trigger.conditions ?? []).every((condition) => OPERATORS.test(condition.operator))))
  )
}

const arm = (response: unknown): void => {
  const messages = (response as { messages?: unknown } | null)?.messages
  if (__DEBUG__) log('decision', messages)
  if (!Array.isArray(messages)) return
  for (const message of messages.slice(0, 10) as Message[]) {
    try {
      if (valid(message)) armed.push(message)
    } catch (error) {
      if (__DEBUG__) log('ignored', error)
    }
  }
  check()
}

const stop = (mode: 0 | 1 | 2): void => {
  if (mode < 2 && !sync()) mode = 2
  for (const item of [...shown]) close(item, mode ? undefined : 'navigation')
  if (viewed && mode < 2) {
    enqueue([pageVisitor, leave()])
    if (tab) del('l.' + tab)
  }
  viewed = wantsDecision = false
  decision = null
  armed = []
  clearTimeout(dwellTimer)
}

const send = (keepalive?: boolean): void => {
  clearTimeout(flushTimer)
  flushTimer = 0
  if (backoffTimer || !sync()) return
  if (sending) {
    flushAgain = true
    return
  }
  const now = Date.now()
  const stored = readQueue()
  const [queue, take] = plan(stored, now)
  if (queue.length < stored.length) saveQueue(queue)
  const request = pending()
  const owner = queue[0] ? queue[0][0] : visitor
  const deciding = !!request && take === queue.length && owner === visitor
  if (!take && !deciding) return
  const events = queue.slice(0, take).map((entry) => entry[1])
  const body = JSON.stringify({
    clientKey,
    visitorId: owner,
    platform: 'web',
    clientVersion: __VERSION__,
    clientTime: iso(now),
    device,
    ...(deciding
      ? {
          previewCode: get('p', true) ?? undefined,
          sessionId: pageSession,
          location: { kind: 'page', page: current },
        }
      : {}),
    events,
  })
  const url = base + (deciding ? '/v1/decide' : '/v1/events')
  const abort = new AbortController()
  const timeout = later(() => {
    abort.abort()
  }, 1e4)
  const done = safe((action: number, retryAfter?: string | null, response?: unknown): void => {
    clearTimeout(timeout)
    sending = false
    const more = flushAgain
    flushAgain = false
    if (__DEBUG__) log('response', url, action, response)
    if (!action) {
      backoffTimer = later(
        () => {
          backoffTimer = 0
          send()
        },
        delay(++failures, retryAfter, Math.random()),
      )
      return
    }
    failures = 0
    const current = readQueue()
    const rest = current.filter((entry) => !events.some((event) => event.id === entry[1].id))
    if (rest.length < current.length) saveQueue(rest)
    if (deciding && pending() === request) {
      decision = null
      if (action < 2) arm(response)
    }
    if (more || rest.length > 19 || pending()) send()
  })
  if (__DEBUG__) log('request', url, parse(body))
  const result = fetch(url, {
    method: 'POST',
    body,
    redirect: 'manual',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'origin',
    keepalive: (keepalive ?? doc.hidden) && size(body) <= BATCH_BYTES,
    signal: abort.signal,
  })
  sending = true
  result.then(
    (response) => {
      const action = classify(response.status)
      const retryAfter = response.headers.get('Retry-After')
      void (action === 1 && deciding ? response.json() : Promise.resolve(null)).then(
        (json: unknown) => {
          done(action, retryAfter, json)
        },
        () => {
          done(action, retryAfter)
        },
      )
    },
    () => {
      done(0)
    },
  )
}

const view = (): void => {
  if (viewed || !here || !sync()) return
  const url = clean(typeof here.url === 'string' ? new URL(here.url, location.href).href : location.href)
  if (!url) return
  const title = typeof here.title === 'string' ? here.title : doc.title
  const from = clean(referrer, true)
  current = { url }
  if (title) current.title = cut(title, 256)
  if (from) current.referrer = from
  referrer = url
  pageSession = push('page_view', { page: current })
  pageVisitor = visitor
  leaveId = uuid()
  viewed = true
  dwell = 0
  maxScroll = 0
  visibleSince = doc.hidden ? 0 : Date.now()
  measure()
  if (doc.hidden) wantsDecision = true
  else decide()
}

const key = (): string => location.pathname + location.search + (hashRouting ? location.hash : '')

const navigate = (overrides: PageOverrides = {}): void => {
  stop(0)
  here = overrides
  currentKey = key()
  customs = []
  handled = new Set()
  exclusiveExposed = false
  scrolled = false
  const started = ++sequence
  later(() => {
    if (started === sequence) view()
  }, 0)
}

const roll = (): void => {
  const session = readSession()
  const moved = pageVisitor !== visitor
  if (viewed && (moved || startsSession(session ? session.last : null, Date.now(), ''))) {
    stop(moved ? 1 : 0)
    navigate(here)
  }
}

const add = (type: string, fields: Json): boolean => {
  if (!sync()) return false
  roll()
  push(type, fields)
  return true
}

const hide = (): void => {
  clearTimeout(dwellTimer)
  send()
  if (!viewed || !sync()) return
  dwell = elapsed()
  visibleSince = 0
  tab = tab || uuid()
  put('t', tab, true)
  put('l.' + tab, JSON.stringify([pageVisitor, leave()]))
  touch(readSession(), Date.now(), true)
}

const show = (): void => {
  if (!sync() || !viewed) return
  visibleSince = Date.now()
  if (tab) del('l.' + tab)
  roll()
  if (wantsDecision) decide()
  check()
}

const keys = (event: Event): void => {
  const item = shown.filter((candidate) => candidate.modal_).pop()
  const pressed = (event as KeyboardEvent).key
  if (!item) return
  if (pressed === 'Escape') close(item, 'user')
  if (pressed !== 'Tab') return
  event.preventDefault()
  const stops = [
    ...item.root_.querySelectorAll<HTMLElement>(FOCUSABLE),
    ...item.inner_.querySelectorAll<HTMLElement>(FOCUSABLE),
  ]
  const focused = (): Element | null => item.inner_.activeElement ?? item.root_.activeElement
  const count = stops.length
  const back = (event as KeyboardEvent).shiftKey
  const step = back ? count - 1 : 1
  let index = stops.indexOf(focused() as HTMLElement)
  if (index < 0) index = back ? 0 : count - 1
  for (let tries = count; tries--;) {
    index = (index + step) % count
    const target = stops[index] as HTMLElement
    target.focus()
    if (focused() === target) return
  }
  item.box_.focus()
}

const isEntry = (entry: unknown): entry is Entry =>
  Array.isArray(entry) && typeof entry[0] === 'string' && typeof (entry[1] as Json | null)?.id === 'string'

const enterPreview = (enable?: unknown): void => {
  if (!active) return
  const code = get('p', true)
  if (enable === false) {
    if (code) {
      del('p', true)
      again()
    }
    return
  }
  if (!sync()) {
    if (!warned) window.console.warn('Ayumi: preview needs consent')
    warned = true
    return
  }
  if (code) return
  let fresh = ''
  while (fresh.length < 10) {
    const value = random()
    if (value < 240) fresh += 'ABCDEFGHJKMNPQRSTVWXYZ23456789'.charAt(value % 30)
  }
  put('p', fresh, true)
  again()
}

const start = (options: InitOptions): void => {
  if (active) return
  const url = new URL(options.endpoint)
  if (
    typeof options.clientKey !== 'string' ||
    !options.clientKey ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname))
    )
  ) {
    return
  }
  for (const session of [false, true]) {
    put('x', '1', session)
    del('x', session)
  }
  doc = document
  base = url.origin + url.pathname.replace(/\/$/, '')
  clientKey = options.clientKey
  requireConsent = !!options.requireConsent
  hashRouting = !!options.hashRouting
  if (Array.isArray(options.queryAllowlist)) allowlist = options.queryAllowlist
  referrer = doc.referrer
  const agent = navigator.userAgent
  const facts: Json = {
    deviceType:
      /iPad|Tablet/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)
        ? 'tablet'
        : /Mobi/.test(agent)
          ? 'mobile'
          : 'desktop',
  }
  const fit = (name: string, value: unknown, max: number): void => {
    if (typeof value === 'string' && value && value.length <= max) facts[name] = value
  }
  fit('locale', navigator.language, 35)
  fit('appVersion', options.appVersion, 32)
  try {
    fit('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone, 64)
  } catch (error) {
    if (__DEBUG__) log('timezone', error)
  }
  device = facts
  active = true
  on(doc, 'visibilitychange', () => {
    if (doc.hidden) hide()
    else show()
  })
  on(doc, 'keydown', keys)
  on(window, 'pagehide', () => {
    stop(0)
    send(true)
  })
  on(window, 'pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted && here) navigate(here)
  })
  on(
    window,
    'scroll',
    () => {
      scrolled = true
      measure()
      check()
    },
    { passive: true },
  )
  if (sync()) {
    leaves((name, entry) => {
      const valid = isEntry(entry)
      if (valid && Date.now() - Date.parse(entry[1].timestamp as string) < HALF_HOUR) return
      localStorage.removeItem(name)
      if (valid) enqueue(entry)
    })
  }
  if (location.hash === '#ayumi_preview') enterPreview()
  if (options.autoPageView === false) return
  const changed = safe(() => {
    if (key() !== currentKey) navigate()
  })
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = history[method].bind(history)
    history[method] = (...args) => {
      original(...args)
      changed()
    }
  }
  on(window, 'popstate', changed)
  on(window, 'hashchange', changed)
  navigate()
}

const track = (name: unknown, properties?: unknown): void => {
  const event = name as AyumiEvent | null
  if (typeof event === 'object' && event) {
    properties = event.properties
    name = event.name
  }
  const checked = scalars(properties)
  if (!validName(name) || checked === null) {
    if (__DEBUG__) log('invalid', name)
    return
  }
  if (!add('custom', checked ? { name, properties: checked } : { name })) return
  customs.push([name, checked ?? (Object.create(null) as Properties)])
  if (customs.length > 20) customs.shift()
  check()
}

const link = (userId: unknown, proof?: unknown, profile?: unknown): void => {
  const checked = scalars(profile)
  const id = typeof userId === 'string' ? userId.trim() : ''
  if (!id || checked === null || !(proof === null || proof === undefined || typeof proof === 'string')) {
    if (__DEBUG__) log('invalid', 'setUser')
    return
  }
  add('user_link', { userId: id, proof: proof ?? undefined, profile: checked })
}

const describe = (profile: unknown): void => {
  const checked = scalars(profile)
  if (checked) add('profile_set', { profile: checked })
  else if (__DEBUG__) log('invalid', 'setProfile')
}

const turn = (overrides?: unknown): void => {
  if (active) navigate(typeof overrides === 'object' && overrides ? overrides : {})
}

const renew = (): void => {
  if (!sync()) return
  stop(1)
  put('v', (visitor = uuid()))
  del('s')
  if (here) navigate(here)
}

const refuse = (): void => {
  refused = true
  wipe()
  put('c', 'denied')
  refused = false
  referrer = document.referrer
}

const consent = (): void => {
  const before = allowed()
  put('c', 'granted')
  refused = false
  if (!before) view()
}

const commands = {
  __proto__: null,
  init: start,
  record: track,
  setUser: link,
  setProfile: describe,
  page: turn,
  reset: renew,
  optOut: refuse,
  optIn: consent,
  flush: (): void => {
    kick(0)
  },
  preview: enterPreview,
} as unknown as Record<string, ((...args: unknown[]) => void) | undefined>

const run = safe((name: unknown, ...args: unknown[]): void => {
  if (typeof name === 'string') commands[name]?.(...args)
})

export const init = (options: InitOptions): void => {
  run('init', options)
}

export function record(name: string, properties?: Properties): void
export function record(event: AyumiEvent): void
export function record(first: string | AyumiEvent, properties?: Properties): void {
  run('record', first, properties)
}

export const setUser = (userId: string, proof?: string, profile?: ProfileInput): void => {
  run('setUser', userId, proof, profile)
}

export const setProfile = (profile: ProfileInput): void => {
  run('setProfile', profile)
}

export const page = (overrides?: PageOverrides): void => {
  run('page', overrides)
}

export const reset = (): void => {
  run('reset')
}

export const optOut = (): void => {
  run('optOut')
}

export const optIn = (): void => {
  run('optIn')
}

export const flush = (): void => {
  run('flush')
}

export const preview = (enable?: boolean): void => {
  run('preview', enable)
}

export const defineEvent =
  <P extends Properties>(name: string) =>
  (properties: P): AyumiEvent & { properties: P } => ({ name, properties })

if (__CLASSIC__) {
  const host = window as { ayumi?: { q?: unknown; loaded?: boolean } }
  const earlier = host.ayumi
  if (!earlier?.loaded) {
    host.ayumi = Object.assign(run, { loaded: true })
    if (Array.isArray(earlier?.q)) {
      earlier.q.forEach(
        safe((call: unknown) => {
          run(...(call as [unknown]))
        }),
      )
    }
  }
}

if (__TEST__) {
  ;(globalThis as { ayumiTest?: unknown }).ayumiTest = {
    validName,
    scalars,
    cut,
    matches,
    iso,
    delay,
    plan,
    victim,
    classify,
    startsSession,
    clean,
  }
}
