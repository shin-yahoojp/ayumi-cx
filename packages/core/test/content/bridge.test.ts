import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { BRIDGE_SCRIPT, BRIDGE_SCRIPT_HASH, validateBridgeMessage } from '../../src/content/index.js'
import type { BridgeMessage } from '../../src/model/primitives.js'

type Listener = (event: FakeEvent) => void

class FakeEvent {
  defaultPrevented = false
  constructor(
    readonly type: string,
    readonly target: FakeNode,
  ) {}
  preventDefault(): void {
    this.defaultPrevented = true
  }
}

class FakeNode {
  nodeType = 1
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  focused = false
  rect = { left: 0, top: 0, width: 0, height: 0 }
  readonly attributes = new Map<string, string>()
  readonly listeners: { type: string; listener: Listener; capture: boolean }[] = []
  shadow: FakeNode | null = null
  content: FakeNode | null = null

  constructor(
    readonly tagName: string,
    attributes: Record<string, string> = {},
  ) {
    for (const [name, value] of Object.entries(attributes)) this.attributes.set(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  appendChild(child: FakeNode): FakeNode {
    if (child.tagName === '#fragment') {
      for (const moved of child.childNodes.splice(0)) this.appendChild(moved)
      return child
    }
    child.parentNode?.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  removeChild(child: FakeNode): FakeNode {
    this.childNodes = this.childNodes.filter((node) => node !== child)
    child.parentNode = null
    return child
  }

  addEventListener(type: string, listener: Listener, capture: boolean): void {
    this.listeners.push({ type, listener, capture })
  }

  attachShadow(init: { mode: string }): FakeNode {
    if (init.mode !== 'open') throw new Error('the author layer must be an open shadow root')
    if (this.shadow !== null) throw new Error('a shadow root is attached only once')
    this.shadow = new FakeNode('#shadow')
    this.shadow.nodeType = 11
    return this.shadow
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return this.rect
  }

  focus(): void {
    this.focused = true
  }
}

interface Surface {
  posted: string[]
  messages: () => BridgeMessage[]
  byId: Map<string, FakeNode>
  shadow: () => FakeNode
  box: FakeNode
  documentListeners: { type: string; listener: Listener; capture: boolean }[]
  windowListeners: { type: string; listener: Listener; capture: boolean }[]
  click: (target: FakeNode) => FakeEvent
  fire: (type: string) => void
  start: () => void
  setWidth: (width: number) => void
  setRootWidth: (width: number) => void
}

interface SurfaceOptions {
  channel?: 'ios' | 'android' | 'both' | 'none'
  modal?: boolean
  closeButton?: boolean
  readyState?: string
  author?: FakeNode[]
  width?: number
}

function element(
  tagName: string,
  attributes: Record<string, string> = {},
  children: FakeNode[] = [],
): FakeNode {
  const node = new FakeNode(tagName, attributes)
  for (const child of children) node.appendChild(child)
  return node
}

function buildSurface(options: SurfaceOptions = {}): Surface {
  const posted: string[] = []
  const byId = new Map<string, FakeNode>()
  const root = element('DIV', { id: 'ayumi-root', 'data-modal': options.modal === true ? 'true' : 'false' })
  const box = element('DIV', { id: 'ayumi-box' })
  box.rect = { left: 16, top: 120.5, width: 343, height: 212 }
  const content = element('DIV', { id: 'ayumi-content' })
  const template = element('TEMPLATE', { id: 'ayumi-template' })
  template.content = new FakeNode('#fragment')
  for (const node of options.author ?? []) template.content.appendChild(node)
  const body = element('BODY', {}, [root, template])
  root.appendChild(box)
  if (options.closeButton !== false) {
    const close = element('BUTTON', { id: 'ayumi-close' })
    box.appendChild(close)
    byId.set('ayumi-close', close)
  }
  box.appendChild(content)
  byId.set('ayumi-root', root)
  byId.set('ayumi-box', box)
  byId.set('ayumi-content', content)
  byId.set('ayumi-template', template)

  const documentListeners: Surface['documentListeners'] = []
  const windowListeners: Surface['windowListeners'] = []
  const document = {
    documentElement: { clientWidth: options.width ?? 375 },
    readyState: options.readyState ?? 'complete',
    getElementById: (id: string) => byId.get(id) ?? null,
    addEventListener: (type: string, listener: Listener, capture: boolean) => {
      documentListeners.push({ type, listener, capture })
    },
  }
  const post = { postMessage: (message: unknown) => posted.push(message as string) }
  const channel = options.channel ?? 'android'
  const window: Record<string, unknown> = {
    innerWidth: options.width ?? 375,
    addEventListener: (type: string, listener: Listener, capture: boolean) => {
      windowListeners.push({ type, listener, capture })
    },
  }
  if (channel === 'ios' || channel === 'both') window.webkit = { messageHandlers: { ayumiBridge: post } }
  if (channel === 'android') window.AyumiBridge = post
  if (channel === 'both') window.AyumiBridge = { postMessage: () => posted.push('wrong channel') }

  runInNewContext(BRIDGE_SCRIPT, { window, document })
  window.AyumiBridge = { postMessage: () => posted.push('replaced channel') }
  window.webkit = undefined

  const dispatch = (event: FakeEvent): void => {
    for (const entry of documentListeners)
      if (entry.type === event.type && entry.capture) entry.listener(event)
    const path: FakeNode[] = []
    for (let node: FakeNode | null = event.target; node !== null; node = node.parentNode) path.push(node)
    for (const node of [...path].reverse()) {
      for (const entry of node.listeners)
        if (entry.type === event.type && entry.capture) entry.listener(event)
    }
    for (const node of path) {
      for (const entry of node.listeners)
        if (entry.type === event.type && !entry.capture) entry.listener(event)
    }
  }

  return {
    posted,
    messages: () => posted.map((json) => JSON.parse(json) as BridgeMessage),
    byId,
    shadow: () => {
      if (content.shadow === null) throw new Error('no shadow root')
      return content.shadow
    },
    box,
    documentListeners,
    windowListeners,
    click: (target) => {
      const event = new FakeEvent('click', target)
      dispatch(event)
      return event
    },
    fire: (type) => {
      for (const entry of windowListeners) if (entry.type === type) entry.listener(new FakeEvent(type, body))
    },
    start: () => {
      for (const entry of documentListeners) {
        if (entry.type === 'DOMContentLoaded') entry.listener(new FakeEvent('DOMContentLoaded', body))
      }
    },
    setWidth: (width) => {
      window.innerWidth = width
      document.documentElement.clientWidth = width
    },
    setRootWidth: (width) => {
      document.documentElement.clientWidth = width
    },
  }
}

const READY = { type: 'ready', x: 16, y: 120.5, width: 343, height: 212 }

describe('bridge script constant', () => {
  it('has the hash that the document policy admits', () => {
    const digest = createHash('sha256').update(BRIDGE_SCRIPT, 'utf8').digest('base64')
    expect(BRIDGE_SCRIPT_HASH).toBe(`sha256-${digest}`)
    const source = readFileSync(new URL('../../src/content/bridge-script.ts', import.meta.url), 'utf8')
    expect(source).toContain(`export const BRIDGE_SCRIPT_HASH = '${BRIDGE_SCRIPT_HASH}'`)
  })

  it('is plain ES5 that can sit inside a script element', () => {
    const withoutStrings = BRIDGE_SCRIPT.replace(/"[^"\\\n]*"/g, '""')
    expect(withoutStrings).not.toMatch(/[`\\']/)
    expect(withoutStrings).not.toMatch(/=>|\.\.\.|\?\.|\?\?|\*\*/)
    expect(withoutStrings).not.toMatch(
      /\b(let|const|class|async|await|yield|import|export|of|super|extends)\b/,
    )
    expect(withoutStrings).not.toMatch(
      /\b(eval|Function|ResizeObserver|MutationObserver|IntersectionObserver|fetch|XMLHttpRequest|localStorage|sessionStorage|cookie|innerHTML|outerHTML|insertAdjacentHTML|setTimeout|setInterval|requestAnimationFrame|Promise|Symbol)\b/,
    )
    expect(BRIDGE_SCRIPT.toLowerCase()).not.toContain('</script')
    expect(BRIDGE_SCRIPT).not.toContain('<!--')
    expect(BRIDGE_SCRIPT).not.toContain('<')
    expect(BRIDGE_SCRIPT).not.toMatch(/[^ -~]/)
    expect(BRIDGE_SCRIPT.length).toBeLessThan(4096)
    expect(BRIDGE_SCRIPT.startsWith('(function(){"use strict";')).toBe(true)
    expect(BRIDGE_SCRIPT.endsWith('})();')).toBe(true)
  })
})

describe('bridge script behaviour', () => {
  it('moves the template into an open shadow root and reports the box', () => {
    const paragraph = element('P')
    const surface = buildSurface({ author: [paragraph] })
    expect(surface.shadow().childNodes).toEqual([paragraph])
    expect(surface.byId.get('ayumi-template')!.parentNode).toBeNull()
    expect(surface.messages()).toEqual([READY])
    expect(surface.posted.every((json) => typeof json === 'string' && json.length <= 4096)).toBe(true)
    expect(validateBridgeMessage(surface.posted[0]!, 0)).toEqual(READY)
  })

  it('captures the channel before anything else and prefers the iOS handler', () => {
    expect(buildSurface({ channel: 'ios' }).messages()).toEqual([READY])
    expect(buildSurface({ channel: 'android' }).messages()).toEqual([READY])
    expect(buildSurface({ channel: 'both' }).messages()).toEqual([READY])
    expect(buildSurface({ channel: 'none' }).posted).toEqual([])
  })

  it('waits for the document when it is still loading', () => {
    const surface = buildSurface({ readyState: 'loading' })
    expect(surface.posted).toEqual([])
    surface.start()
    expect(surface.messages()).toEqual([READY])
  })

  it('shows the empty frame at zero width and builds the author layer once there is a width', () => {
    const paragraph = element('P')
    const surface = buildSurface({ width: 0, author: [paragraph] })
    surface.fire('resize')
    expect(surface.messages()).toEqual([READY])
    expect(surface.byId.get('ayumi-content')!.shadow).toBeNull()
    surface.box.rect = { left: 16, top: 100, width: 343, height: 260 }
    surface.setWidth(375)
    surface.fire('resize')
    expect(surface.shadow().childNodes).toEqual([paragraph])
    expect(surface.messages()[1]).toEqual({ type: 'ready', x: 16, y: 100, width: 343, height: 260 })
    surface.fire('resize')
    expect(surface.posted).toHaveLength(2)
  })

  it('takes the width of the root element when the window still reports none', () => {
    const surface = buildSurface({ width: 0 })
    surface.setRootWidth(375)
    surface.fire('resize')
    expect(surface.byId.get('ayumi-content')!.shadow).not.toBeNull()
  })

  it('waits for the document, then for a width before it builds the author layer', () => {
    const surface = buildSurface({ readyState: 'loading', width: 0 })
    expect(surface.posted).toEqual([])
    surface.start()
    expect(surface.messages()).toEqual([READY])
    expect(surface.byId.get('ayumi-content')!.shadow).toBeNull()
    surface.setWidth(375)
    surface.fire('resize')
    expect(surface.byId.get('ayumi-content')!.shadow).not.toBeNull()
  })

  it('reports again only when the rectangle changes', () => {
    const image = element('IMG')
    const surface = buildSurface({ author: [image] })
    surface.fire('resize')
    surface.fire('load')
    expect(surface.posted).toHaveLength(1)
    surface.box.rect = { left: 16, top: 100, width: 343, height: 260 }
    surface.fire('resize')
    expect(surface.messages()[1]).toEqual({ type: 'ready', x: 16, y: 100, width: 343, height: 260 })
    surface.box.rect = { left: 16, top: 90, width: 343, height: 280 }
    for (const entry of surface.shadow().listeners) {
      if (entry.type === 'load' && entry.capture) entry.listener(new FakeEvent('load', image))
    }
    expect(surface.messages()[2]).toEqual({ type: 'ready', x: 16, y: 90, width: 343, height: 280 })
    expect(surface.shadow().listeners.some((entry) => entry.type === 'error' && entry.capture)).toBe(true)
  })

  it('clamps the rectangle to what hosts accept', () => {
    const surface = buildSurface()
    surface.box.rect = { left: -5, top: Number.NaN, width: 250000, height: Number.POSITIVE_INFINITY }
    surface.fire('resize')
    const message = surface.posted[1]!
    expect(JSON.parse(message)).toEqual({ type: 'ready', x: 0, y: 0, width: 100000, height: 0 })
    expect(validateBridgeMessage(message, 0)).not.toBeNull()
  })

  it('posts a click with label and link index for a link and cancels navigation', () => {
    const inner = element('SPAN')
    const link = element('A', { href: '#', 'data-ayumi-link': '2', 'data-ayumi-label': 'cta' }, [inner])
    const surface = buildSurface({ author: [element('DIV', {}, [link])] })
    const event = surface.click(inner)
    expect(event.defaultPrevented).toBe(true)
    expect(surface.messages().slice(1)).toEqual([{ type: 'click', label: 'cta', link: 2 }])
    expect(validateBridgeMessage(surface.posted[1]!, 3)).toEqual({ type: 'click', label: 'cta', link: 2 })
  })

  it('posts a click without a label for a plain link', () => {
    const link = element('A', { href: '#', 'data-ayumi-link': '0' })
    const surface = buildSurface({ author: [link] })
    surface.click(link)
    expect(surface.messages().slice(1)).toEqual([{ type: 'click', label: null, link: 0 }])
  })

  it('posts a click without a link for a click target and one event per activation', () => {
    const inner = element('B')
    const target = element('DIV', { 'data-ayumi-action': 'click', 'data-ayumi-label': 'more' }, [inner])
    const outer = element('A', { href: '#', 'data-ayumi-link': '0' }, [target])
    const surface = buildSurface({ author: [outer] })
    surface.click(inner)
    expect(surface.messages().slice(1)).toEqual([{ type: 'click', label: 'more', link: null }])
  })

  it('treats a click target that is also a link as both', () => {
    const link = element('A', { href: '#', 'data-ayumi-link': '1', 'data-ayumi-action': 'click' })
    const surface = buildSurface({ author: [link] })
    surface.click(link)
    expect(surface.messages().slice(1)).toEqual([{ type: 'click', label: null, link: 1 }])
  })

  it('dismisses on a close target without a click, even inside a link', () => {
    const close = element('BUTTON', { 'data-ayumi-action': 'close', 'data-ayumi-label': 'ignored' })
    const link = element('A', { href: '#', 'data-ayumi-link': '0' }, [close])
    const surface = buildSurface({ author: [link] })
    const event = surface.click(close)
    expect(event.defaultPrevented).toBe(true)
    expect(surface.messages().slice(1)).toEqual([{ type: 'dismiss' }])
  })

  it('lets the nearest match decide', () => {
    const link = element('A', { href: '#', 'data-ayumi-link': '0' })
    const closer = element('DIV', { 'data-ayumi-action': 'close' }, [link])
    const surface = buildSurface({ author: [closer] })
    surface.click(link)
    expect(surface.messages().slice(1)).toEqual([{ type: 'click', label: null, link: 0 }])
  })

  it('does nothing for other elements but still cancels the default action', () => {
    const plain = element('P')
    const anchorWithoutLink = element('A', {})
    const forged = element('SPAN', { 'data-ayumi-link': '0' })
    const badIndex = element('A', { 'data-ayumi-link': '1e3' })
    const negative = element('A', { 'data-ayumi-link': '-1' })
    const unknownAction = element('DIV', { 'data-ayumi-action': 'open' })
    const surface = buildSurface({
      author: [plain, anchorWithoutLink, forged, badIndex, negative, unknownAction],
    })
    for (const node of [plain, anchorWithoutLink, forged, badIndex, negative, unknownAction]) {
      expect(surface.click(node).defaultPrevented).toBe(true)
    }
    expect(surface.posted).toHaveLength(1)
  })

  it('cuts an over-long label so that hosts accept the message', () => {
    const target = element('DIV', { 'data-ayumi-action': 'click', 'data-ayumi-label': 'l'.repeat(80) })
    const surface = buildSurface({ author: [target] })
    surface.click(target)
    expect(validateBridgeMessage(surface.posted[1]!, 0)).toEqual({
      type: 'click',
      label: 'l'.repeat(64),
      link: null,
    })
  })

  it('wires the close control of the frame', () => {
    const surface = buildSurface()
    const event = surface.click(surface.byId.get('ayumi-close')!)
    expect(event.defaultPrevented).toBe(true)
    expect(surface.messages().slice(1)).toEqual([{ type: 'dismiss' }])
    const without = buildSurface({ closeButton: false })
    expect(without.messages()).toEqual([READY])
  })

  it('moves focus into a modal box only', () => {
    expect(buildSurface({ modal: true }).box.focused).toBe(true)
    expect(buildSurface({ modal: false }).box.focused).toBe(false)
  })

  it('uses one delegated listener on the author layer', () => {
    const surface = buildSurface({ author: [element('P')] })
    expect(surface.shadow().listeners.filter((entry) => entry.type === 'click')).toHaveLength(1)
    expect(surface.shadow().childNodes[0]!.listeners).toEqual([])
    expect(surface.windowListeners.map((entry) => entry.type).sort()).toEqual(['load', 'resize'])
  })

  it('stays silent when the surface is incomplete', () => {
    const surface = buildSurface()
    expect(surface.posted).toHaveLength(1)
    const posted: string[] = []
    const document = { readyState: 'complete', getElementById: () => null, addEventListener: () => undefined }
    const window = {
      AyumiBridge: { postMessage: (message: string) => posted.push(message) },
      addEventListener: () => undefined,
    }
    expect(() => runInNewContext(BRIDGE_SCRIPT, { window, document })).not.toThrow()
    expect(posted).toEqual([])
  })

  it('survives a host channel that throws', () => {
    const document = { readyState: 'complete', getElementById: () => null, addEventListener: () => undefined }
    const window = {
      get webkit(): never {
        throw new Error('blocked')
      },
      addEventListener: () => undefined,
    }
    expect(() => runInNewContext(BRIDGE_SCRIPT, { window, document })).not.toThrow()
  })
})

interface Vector {
  name: string
  input: { json: string; linkCount: number }
  expected: BridgeMessage | null
}

describe('validateBridgeMessage', () => {
  const vectors = JSON.parse(
    readFileSync(new URL('../../../clients/conformance/bridge-messages.json', import.meta.url), 'utf8'),
  ) as Vector[]

  it('loads the shared vectors', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(30)
  })

  it.each(vectors.map((vector) => [vector.name, vector] as const))(
    'agrees with the vector "%s"',
    (_name, vector) => {
      expect(validateBridgeMessage(vector.input.json, vector.input.linkCount)).toEqual(vector.expected)
    },
  )

  it('ignores prototype tricks, wrong types and non-finite numbers', () => {
    expect(validateBridgeMessage('{"__proto__":{"type":"dismiss"}}', 0)).toBeNull()
    expect(validateBridgeMessage('{"type":"ready","x":1e999,"y":0,"width":1,"height":1}', 0)).toBeNull()
    expect(validateBridgeMessage('{"type":"ready","x":null,"y":0,"width":1,"height":1}', 0)).toBeNull()
    expect(validateBridgeMessage('{"type":"ready","x":true,"y":0,"width":1,"height":1}', 0)).toBeNull()
    expect(validateBridgeMessage('{"type":["dismiss"]}', 0)).toBeNull()
    expect(validateBridgeMessage('{"type":"click","label":{"a":1},"link":null}', 1)).toBeNull()
    expect(validateBridgeMessage('{"type":"click","label":null,"link":"0"}', 1)).toBeNull()
    expect(validateBridgeMessage('{"type":"click","label":null,"link":1e0}', 2)).toEqual({
      type: 'click',
      label: null,
      link: 1,
    })
    expect(validateBridgeMessage('{"type":"click","label":null,"link":0}', Number.NaN)).toBeNull()
    expect(validateBridgeMessage('{"type":"click","label":null,"link":0}', 1.5)).toBeNull()
    expect(validateBridgeMessage(42 as unknown as string, 0)).toBeNull()
    expect(validateBridgeMessage(` ${' '.repeat(4096)}{"type":"dismiss"}`, 0)).toBeNull()
    expect(validateBridgeMessage('{"type":"dismiss","toString":1,"constructor":2}', 0)).toEqual({
      type: 'dismiss',
    })
  })

  it('returns only the documented fields', () => {
    const message = validateBridgeMessage(
      '{"type":"click","label":"a","link":0,"extra":1,"__proto__":{"x":1}}',
      1,
    )
    expect(message).toEqual({ type: 'click', label: 'a', link: 0 })
    expect(Object.keys(message ?? {}).sort()).toEqual(['label', 'link', 'type'])
  })
})
