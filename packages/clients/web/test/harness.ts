import vm from 'node:vm'
import { Window } from 'happy-dom'
import { bundle } from '../scripts/bundle.ts'

export type Build = 'debug' | 'release'
export const builds: Build[] = ['debug', 'release']

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- request bodies and queue entries are read as loose JSON
export type Json = Record<string, any>
export type QueueEntry = [visitorId: string, event: Json]

const codeCache = new Map<string, string>()

export function clientCode(kind: Build | 'hooks' | 'hooks-min'): string {
  let code = codeCache.get(kind)
  if (code === undefined) {
    const built =
      kind === 'hooks' || kind === 'hooks-min'
        ? bundle({ kind: 'release', testHooks: true, minify: kind === 'hooks-min' })
        : bundle({ kind })
    code = built.toString('utf8')
    codeCache.set(kind, code)
  }
  return code
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function repairActiveElement(window: Window): void {
  const prototype = window.ShadowRoot.prototype as object
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'activeElement')
  const original = descriptor?.get
  if (descriptor === undefined || original === undefined || Reflect.has(original, 'repaired')) return
  const repaired = function (this: unknown): unknown {
    try {
      return original.call(this)
    } catch {
      return null
    }
  }
  Reflect.set(repaired, 'repaired', true)
  Object.defineProperty(prototype, 'activeElement', { ...descriptor, get: repaired })
}

export class FakeClock {
  now = Date.UTC(2026, 11, 1, 9, 30, 0, 0)
  private last = 0
  private readonly timers = new Map<number, { at: number; run: () => void }>()

  readonly setTimeout = (run: () => void, ms = 0): number => {
    this.last += 1
    this.timers.set(this.last, { at: this.now + Math.max(0, ms), run })
    return this.last
  }

  readonly clearTimeout = (id?: number): void => {
    if (id !== undefined) this.timers.delete(id)
  }

  delays(): number[] {
    return [...this.timers.values()].map((timer) => timer.at - this.now).sort((a, b) => a - b)
  }

  async advance(ms: number): Promise<void> {
    const end = this.now + ms
    await settle()
    for (;;) {
      let nextId: number | undefined
      let nextAt = Infinity
      for (const [id, timer] of this.timers) {
        if (timer.at <= end && timer.at < nextAt) {
          nextAt = timer.at
          nextId = id
        }
      }
      if (nextId === undefined) break
      const timer = this.timers.get(nextId)!
      this.timers.delete(nextId)
      this.now = timer.at
      timer.run()
      await settle()
    }
    this.now = end
    await settle()
  }
}

export class FakeStorage {
  failWrites = 0
  writes = 0
  quota = Infinity
  failOn: (key: string) => boolean = () => true
  readonly data = new Map<string, string>()
  readonly api: Storage

  constructor() {
    const methods: Record<string, unknown> = {
      getItem: (key: string) => this.getItem(key),
      setItem: (key: string, value: string) => {
        this.setItem(key, value)
      },
      removeItem: (key: string) => {
        this.removeItem(key)
      },
    }
    this.api = new Proxy({} as Storage, {
      get: (_target, name) => (typeof name === 'string' ? methods[name] : undefined),
      ownKeys: () => [...this.data.keys()],
      getOwnPropertyDescriptor: (_target, name) =>
        typeof name === 'string' && this.data.has(name)
          ? { value: this.data.get(name), enumerable: true, configurable: true, writable: true }
          : undefined,
    })
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.writes += 1
    if (this.failWrites > 0 && this.failOn(key)) {
      this.failWrites -= 1
      throw new Error('quota exceeded')
    }
    if (value.length > this.quota) throw new Error('quota exceeded')
    this.data.set(key, value)
  }

  removeItem(key: string): void {
    this.data.delete(key)
  }

  keys(): string[] {
    return [...this.data.keys()]
  }
}

export interface SentRequest {
  url: string
  init: RequestInit
  body: Json
  settled: boolean
  respond(status: number, json?: unknown, headers?: Record<string, string>): Promise<void>
  fail(): Promise<void>
}

export interface LabOptions {
  build?: Build
  url?: string
  referrer?: string
  title?: string
  storage?: FakeStorage
  sessionStorage?: FakeStorage
  realStorage?: boolean
  hidden?: boolean
  gpc?: boolean
  userAgent?: string
  maxTouchPoints?: number
  language?: string
  clock?: FakeClock
  trustedTypes?: unknown
}

export const ENDPOINT = 'https://ayumi.example.com'
export const CLIENT_KEY = 'ck_web_example'

export class Lab {
  readonly window: Window
  readonly document: Document
  readonly clock: FakeClock
  readonly storage: FakeStorage
  readonly session: FakeStorage
  readonly requests: SentRequest[] = []
  readonly logs: unknown[][] = []
  readonly warnings: unknown[][] = []
  random = 0.5
  answer:
    | ((
        request: SentRequest,
      ) => [status: number, json?: unknown, headers?: Record<string, string>] | undefined)
    | undefined
  private hidden: boolean
  private readonly build: Build

  constructor(options: LabOptions = {}) {
    this.build = options.build ?? 'debug'
    this.clock = options.clock ?? new FakeClock()
    this.storage = options.storage ?? new FakeStorage()
    this.session = options.sessionStorage ?? new FakeStorage()
    this.hidden = options.hidden ?? false
    this.window = new Window({
      url: options.url ?? 'https://shop.example.com/products/shoes?utm_source=news&id=7',
      settings: {
        disableJavaScriptFileLoading: true,
        navigation: { disableMainFrameNavigation: true, disableChildFrameNavigation: true },
      },
    })
    this.document = this.window.document as unknown as Document
    repairActiveElement(this.window)
    const window = this.window as unknown as Record<string, unknown>
    const clock = this.clock
    class LabDate extends Date {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(clock.now)
        else super(...(args as [number]))
      }

      static override now(): number {
        return clock.now
      }
    }
    const define = (target: object, name: string, get: () => unknown): void => {
      Object.defineProperty(target, name, { get, configurable: true })
    }
    window.Date = LabDate
    window.setTimeout = clock.setTimeout
    window.clearTimeout = clock.clearTimeout
    window.Math = Object.create(Math, { random: { value: () => this.random } })
    window.fetch = (url: string, init: RequestInit) => this.fetch(url, init)
    window.console = {
      debug: (...parts: unknown[]) => this.logs.push(parts),
      warn: (...parts: unknown[]) => this.warnings.push(parts),
    }
    if (options.realStorage !== true) {
      define(window, 'localStorage', () => this.storage.api)
      define(window, 'sessionStorage', () => this.session.api)
    }
    if (options.trustedTypes !== undefined) window.trustedTypes = options.trustedTypes
    define(this.document, 'hidden', () => this.hidden)
    define(this.document, 'visibilityState', () => (this.hidden ? 'hidden' : 'visible'))
    define(this.document, 'referrer', () => options.referrer ?? '')
    if (options.title !== undefined) this.document.title = options.title
    const navigator = this.window.navigator
    if (options.gpc !== undefined) define(navigator, 'globalPrivacyControl', () => options.gpc)
    if (options.userAgent !== undefined) define(navigator, 'userAgent', () => options.userAgent)
    if (options.maxTouchPoints !== undefined)
      define(navigator, 'maxTouchPoints', () => options.maxTouchPoints)
    if (options.language !== undefined) define(navigator, 'language', () => options.language)
  }

  private fetch(url: string, init: RequestInit): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const request: SentRequest = {
        url,
        init,
        body: JSON.parse(init.body as string) as Json,
        settled: false,
        respond: async (status, json, headers = {}) => {
          request.settled = true
          const lower: Record<string, string> = {}
          for (const [name, value] of Object.entries(headers)) lower[name.toLowerCase()] = value
          resolve({
            status,
            ok: status >= 200 && status <= 299,
            type: status === 0 ? 'opaqueredirect' : 'cors',
            headers: { get: (name: string) => lower[name.toLowerCase()] ?? null },
            json: () => (json === undefined ? Promise.reject(new Error('no body')) : Promise.resolve(json)),
          })
          await settle()
        },
        fail: async () => {
          request.settled = true
          reject(new TypeError('Failed to fetch'))
          await settle()
        },
      }
      init.signal?.addEventListener('abort', () => {
        if (request.settled) return
        request.settled = true
        reject(new Error('aborted'))
      })
      this.requests.push(request)
      const answer = this.answer?.(request)
      if (answer !== undefined) void request.respond(...answer)
    })
  }

  run(code: string): unknown {
    return vm.runInContext(code, this.window)
  }

  stub(): void {
    this.run('window.ayumi = window.ayumi || function () { (ayumi.q = ayumi.q || []).push(arguments) }')
  }

  load(): void {
    this.run(clientCode(this.build))
  }

  ayumi(...args: unknown[]): void {
    ;(this.window as unknown as { ayumi: (...values: unknown[]) => void }).ayumi(...args)
  }

  async start(options: Json = {}, before: unknown[][] = []): Promise<void> {
    this.stub()
    this.ayumi('init', { endpoint: ENDPOINT, clientKey: CLIENT_KEY, ...options })
    for (const call of before) this.ayumi(...call)
    this.load()
    await this.tick()
  }

  async tick(ms = 0): Promise<void> {
    await this.clock.advance(ms)
  }

  get last(): SentRequest {
    const request = this.requests.at(-1)
    if (request === undefined) throw new Error('no request was sent')
    return request
  }

  open(): SentRequest[] {
    return this.requests.filter((request) => !request.settled)
  }

  queue(): QueueEntry[] {
    const text = this.storage.getItem('ayumi.q')
    return text === null ? [] : (JSON.parse(text) as QueueEntry[])
  }

  events(): Json[] {
    return this.queue().map((entry) => entry[1])
  }

  types(): string[] {
    return this.events().map((event) => event.type as string)
  }

  sent(): Json[] {
    return this.requests.flatMap((request) => request.body.events as Json[])
  }

  async setHidden(hidden: boolean): Promise<void> {
    this.hidden = hidden
    this.document.dispatchEvent(new this.window.Event('visibilitychange') as unknown as Event)
    await settle()
  }

  async dispatch(type: string, init: Json = {}): Promise<void> {
    const event = new this.window.Event(type) as unknown as Event
    Object.assign(event, init)
    this.window.dispatchEvent(event as never)
    await settle()
  }

  async scrollTo(scrollY: number, innerHeight: number, scrollHeight: number, fire = true): Promise<void> {
    const define = (target: object, name: string, value: number): void => {
      Object.defineProperty(target, name, { get: () => value, configurable: true })
    }
    define(this.window, 'scrollY', scrollY)
    define(this.window, 'innerHeight', innerHeight)
    define(this.document.documentElement, 'scrollHeight', scrollHeight)
    if (fire) await this.dispatch('scroll')
  }

  async go(url: string, method: 'pushState' | 'replaceState' = 'pushState'): Promise<void> {
    this.window.history[method]({}, '', url)
    await this.tick()
  }

  hosts(): HTMLElement[] {
    return [...this.document.querySelectorAll<HTMLElement>('[data-ayumi]')]
  }

  host(campaignId: string): HTMLElement | null {
    return this.hosts().find((host) => host.getAttribute('data-ayumi') === campaignId) ?? null
  }

  frame(campaignId: string): ShadowRoot {
    const root = this.host(campaignId)?.shadowRoot
    if (!root) throw new Error(`no message of ${campaignId} is visible`)
    return root
  }

  content(campaignId: string): ShadowRoot {
    const root = this.frame(campaignId).getElementById('ayumi-content')?.shadowRoot
    if (!root) throw new Error(`the message of ${campaignId} has no author layer`)
    return root
  }

  async click(element: Element | null | undefined): Promise<Event> {
    if (!element) throw new Error('nothing to click')
    const event = new this.window.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      composed: true,
    }) as unknown as Event
    element.dispatchEvent(event)
    await settle()
    return event
  }

  async press(key: string, shiftKey = false): Promise<Event> {
    const event = new this.window.KeyboardEvent('keydown', {
      key,
      shiftKey,
      bubbles: true,
      cancelable: true,
      composed: true,
    }) as unknown as Event
    ;(this.document.activeElement ?? this.document.body).dispatchEvent(event)
    await settle()
    return event
  }

  async decision(): Promise<SentRequest> {
    for (let round = 0; round < 10; round += 1) {
      await this.tick()
      const open = this.open()
      const decide = open.find((request) => request.url.endsWith('/v1/decide'))
      if (decide !== undefined) return decide
      for (const request of open) await request.respond(200, { accepted: 0, rejected: [], warnings: [] })
    }
    throw new Error('no decision request was sent')
  }

  async close(): Promise<void> {
    await this.window.happyDOM.close()
  }
}

export interface FrameOptions {
  position?: string
  backdrop?: boolean
  dismissOnBackdrop?: boolean
  closeButton?: boolean
  label?: string
}

export function frame(options: FrameOptions = {}): string {
  const modal = options.backdrop === true
  const position = options.position ?? 'center'
  const label = options.label === undefined ? '' : ` aria-label="${options.label}"`
  return (
    `<div id="ayumi-root" data-position="${position}" data-modal="${String(modal)}">` +
    (modal ? '<div id="ayumi-backdrop"></div>' : '') +
    `<div id="ayumi-box" role="${modal ? 'dialog' : 'region'}"${modal ? ' aria-modal="true"' : ''}${label} tabindex="-1">` +
    (options.closeButton === false
      ? ''
      : '<button id="ayumi-close" type="button" aria-label="Close">×</button>') +
    '<div id="ayumi-content"></div></div></div>'
  )
}

export const FRAME_CSS = ':host{all:initial}#ayumi-box{position:fixed;contain:layout paint;overflow:auto}'

export interface MessageOptions extends FrameOptions {
  campaignId?: string
  variantId?: string | null
  token?: string
  coexistence?: 'exclusive' | 'parallel'
  trigger?: Json
  html?: string
  css?: string
  system?: 'pairing' | 'preview'
  content?: Json | null
  layout?: Json | null
}

export function message(options: MessageOptions = {}): Json {
  const campaignId = options.campaignId ?? 'cmp_a'
  const holdout = options.variantId === null
  const layout = holdout
    ? null
    : {
        position: options.position ?? 'center',
        backdrop: options.backdrop ?? false,
        dismissOnBackdrop: options.dismissOnBackdrop ?? false,
        closeButton: options.closeButton ?? true,
      }
  const content = holdout
    ? null
    : {
        frame: frame(options),
        frameCss: FRAME_CSS,
        html: options.html ?? '<p>Hello</p>',
        css: options.css ?? 'p{margin:0}',
      }
  return {
    campaignId,
    variantId: options.variantId === undefined ? 'var_1' : options.variantId,
    token: options.token ?? (options.system ? '' : `token-${campaignId}`),
    coexistence: options.coexistence ?? 'parallel',
    trigger: options.trigger ?? { type: 'immediate' },
    layout: options.layout === undefined ? layout : options.layout,
    content: options.content === undefined ? content : options.content,
    ...(options.system ? { system: options.system } : {}),
  }
}

export function result(messages: Json[] = []): Json {
  return { accepted: 0, rejected: [], warnings: [], messages }
}

export async function withLab<T>(options: LabOptions, run: (lab: Lab) => Promise<T>): Promise<T> {
  const lab = new Lab(options)
  try {
    return await run(lab)
  } finally {
    await lab.close()
  }
}
