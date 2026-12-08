import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packageDir } from '../scripts/bundle.ts'
import { builds, ENDPOINT, type Json, type Lab, message, result, withLab } from './harness.ts'

const CODE = /^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{10}$/

async function settleAll(lab: Lab): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await lab.tick()
    const open = lab.open()
    if (open.length === 0) return
    for (const request of open) await request.respond(200, result())
  }
}

async function show(lab: Lab, messages: Json[], options: Json = {}): Promise<void> {
  await lab.start(options)
  await lab.last.respond(200, result(messages))
}

const campaignEvents = (lab: Lab): Json[] =>
  [...lab.sent(), ...lab.events()]
    .filter((event) => (event.type as string).startsWith('campaign_'))
    .filter((event, index, all) => all.findIndex((other) => other.id === event.id) === index)

const summary = (lab: Lab): string[] =>
  campaignEvents(lab).map((event) =>
    [event.type, event.token, event.renderError ?? event.reason ?? event.label ?? '']
      .join('|')
      .replace(/\|$/, ''),
  )

async function withoutProperty(target: object, name: string, run: () => Promise<void>): Promise<void> {
  const removed: [object, PropertyDescriptor][] = []
  for (let owner: object | null = target; owner; owner = Object.getPrototypeOf(owner) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name)
    if (descriptor === undefined) continue
    removed.push([owner, descriptor])
    Reflect.deleteProperty(owner, name)
  }
  try {
    await run()
  } finally {
    for (const [owner, descriptor] of removed) Object.defineProperty(owner, name, descriptor)
  }
}

describe.each(builds)('rendering and interaction (%s build)', (build) => {
  it('renders into two nested open shadow roots with constructable stylesheets only', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({
          html: '<p class="note">Ten percent off</p>',
          css: '.note{color:#123}',
          label: 'Offer',
          position: 'bottom-right',
        }),
      ])
      const host = lab.host('cmp_a')
      expect(host?.parentNode).toBe(lab.document.body)
      expect(host?.localName).toBe('div')
      expect(host?.getAttributeNames()).toEqual(['data-ayumi'])
      const frameRoot = lab.frame('cmp_a')
      expect(frameRoot.mode).toBe('open')
      expect(frameRoot.adoptedStyleSheets).toHaveLength(1)
      expect(frameRoot.adoptedStyleSheets[0]?.cssRules[0]?.cssText).toContain(':host')
      expect(frameRoot.getElementById('ayumi-root')?.getAttribute('data-position')).toBe('bottom-right')
      expect(frameRoot.getElementById('ayumi-box')?.getAttribute('aria-label')).toBe('Offer')
      const author = lab.content('cmp_a')
      expect(author.mode).toBe('open')
      expect(author.adoptedStyleSheets).toHaveLength(1)
      expect(author.adoptedStyleSheets[0]?.cssRules[0]?.cssText).toContain('.note')
      expect(author.querySelector('.note')?.textContent).toBe('Ten percent off')
      for (const root of [frameRoot, author]) {
        expect(root.querySelectorAll('style')).toHaveLength(0)
        expect(root.querySelectorAll('[style]')).toHaveLength(0)
      }
      expect(lab.document.querySelectorAll('style')).toHaveLength(0)
      expect(lab.document.querySelectorAll('.note')).toHaveLength(0)
      expect(summary(lab)).toEqual(['campaign_impression|token-cmp_a'])
    })
  })

  it('shows two messages in two shadow roots at once', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({ campaignId: 'cmp_a', position: 'top', html: '<p>First</p>' }),
        message({ campaignId: 'cmp_b', position: 'bottom', html: '<p>Second</p>' }),
      ])
      expect(lab.hosts()).toHaveLength(2)
      expect(lab.content('cmp_a').textContent).toBe('First')
      expect(lab.content('cmp_b').textContent).toBe('Second')
      expect(lab.frame('cmp_a')).not.toBe(lab.frame('cmp_b'))
      expect(summary(lab)).toEqual(['campaign_impression|token-cmp_a', 'campaign_impression|token-cmp_b'])
    })
  })

  it('does not render into an occupied position and reports the exposure', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({ campaignId: 'cmp_a', position: 'top' }),
        message({ campaignId: 'cmp_b', position: 'top' }),
        message({ campaignId: 'cmp_c', position: 'top', variantId: null }),
      ])
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_a'])
      expect(summary(lab)).toEqual([
        'campaign_impression|token-cmp_a',
        'campaign_exposure|token-cmp_b|occupied',
        'campaign_exposure|token-cmp_c',
      ])
    })
  })

  it('applies the exclusive rule: one exclusive message per location, parallel ones unaffected', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({ campaignId: 'cmp_a', coexistence: 'exclusive', position: 'center' }),
        message({ campaignId: 'cmp_b', coexistence: 'exclusive', position: 'bottom' }),
        message({ campaignId: 'cmp_c', coexistence: 'parallel', position: 'top' }),
        message({ campaignId: 'cmp_d', coexistence: 'exclusive', variantId: null }),
      ])
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_a', 'cmp_c'])
      expect(summary(lab)).toEqual(['campaign_impression|token-cmp_a', 'campaign_impression|token-cmp_c'])
    })
  })

  it('arms the holdout like a variant, reports one exposure and renders nothing', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [message({ variantId: null, trigger: { type: 'event', name: 'checkout' } })])
      expect(summary(lab)).toEqual([])
      lab.ayumi('record', 'checkout')
      lab.ayumi('record', 'checkout')
      expect(lab.hosts()).toHaveLength(0)
      expect(summary(lab)).toEqual(['campaign_exposure|token-cmp_a'])
    })
  })

  it('reports load_failed when the frame cannot be used and keeps the position free', async () => {
    await withLab({ build }, async (lab) => {
      const broken = message({ campaignId: 'cmp_a', position: 'top' })
      ;(broken.content as Json).frame = '<div id="ayumi-box"></div>'
      await show(lab, [broken, message({ campaignId: 'cmp_b', position: 'top' })])
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_b'])
      expect(summary(lab)).toEqual([
        'campaign_exposure|token-cmp_a|load_failed',
        'campaign_impression|token-cmp_b',
      ])
    })
  })

  it('removes a modal message whose frame has no box and keeps the position free', async () => {
    await withLab({ build }, async (lab) => {
      const broken = message({ campaignId: 'cmp_a', position: 'top', backdrop: true })
      ;(broken.content as Json).frame =
        '<div id="ayumi-root"><div id="ayumi-backdrop"></div><div id="ayumi-content"></div></div>'
      await show(lab, [broken, message({ campaignId: 'cmp_b', position: 'top' })])
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_b'])
      expect(lab.document.body.children).toHaveLength(1)
      expect(summary(lab)).toEqual([
        'campaign_exposure|token-cmp_a|load_failed',
        'campaign_impression|token-cmp_b',
      ])
    })
  })

  it.each(['adoptedStyleSheets', 'attachShadow'])(
    'reports unsupported on a browser without %s and keeps measuring',
    async (missing) => {
      await withLab({ build }, async (lab) => {
        const target = missing === 'attachShadow' ? lab.document.createElement('div') : lab.document
        expect(missing in target).toBe(true)
        await withoutProperty(target, missing, async () => {
          expect(missing in target).toBe(false)
          await show(lab, [message()])
          expect(lab.hosts()).toHaveLength(0)
          expect(lab.document.body.children).toHaveLength(0)
          expect(summary(lab)).toEqual(['campaign_exposure|token-cmp_a|unsupported'])
          lab.ayumi('record', 'still_measured')
          expect(lab.types()).toContain('custom')
        })
        expect(missing in target).toBe(true)
      })
    },
  )

  it('inserts markup only through the Trusted Types policy named ayumi', async () => {
    const created: string[] = []
    const trusted = new WeakSet<object>()
    const trustedTypes = {
      createPolicy(name: string, rules: { createHTML(markup: string): string }) {
        created.push(name)
        return {
          createHTML(markup: string) {
            const html = rules.createHTML(markup)
            const value = { toString: () => html }
            trusted.add(value)
            return value
          },
        }
      },
    }
    await withLab({ build, trustedTypes }, async (lab) => {
      const assigned: unknown[] = []
      for (const sample of [lab.document.createElement('template'), lab.document.createElement('div')]) {
        for (
          let owner: object | null = sample;
          owner;
          owner = Object.getPrototypeOf(owner) as object | null
        ) {
          const descriptor = Object.getOwnPropertyDescriptor(owner, 'innerHTML')
          if (descriptor?.set === undefined) continue
          const original = descriptor.set
          Object.defineProperty(owner, 'innerHTML', {
            ...descriptor,
            set(this: unknown, value: unknown) {
              assigned.push(value)
              original.call(this, value)
            },
          })
        }
      }
      await show(lab, [
        message({ campaignId: 'cmp_a', position: 'top', html: '<p>One</p>' }),
        message({ campaignId: 'cmp_b', position: 'bottom', html: '<p>Two</p>' }),
      ])
      expect(created).toEqual(['ayumi'])
      expect(lab.content('cmp_b').textContent).toBe('Two')
      expect(assigned).toHaveLength(4)
      expect(
        assigned.every((value) => typeof value === 'object' && value !== null && trusted.has(value)),
      ).toBe(true)
    })
  })

  it('reports unsupported when the Trusted Types policy cannot be created, and does not try again', async () => {
    let attempts = 0
    const trustedTypes = {
      createPolicy() {
        attempts += 1
        throw new TypeError('Policy "ayumi" disallowed.')
      },
    }
    await withLab({ build, trustedTypes }, async (lab) => {
      await show(lab, [message({ campaignId: 'cmp_a' }), message({ campaignId: 'cmp_b', position: 'top' })])
      expect(lab.hosts()).toHaveLength(0)
      expect(attempts).toBe(1)
      expect(summary(lab)).toEqual([
        'campaign_exposure|token-cmp_a|unsupported',
        'campaign_exposure|token-cmp_b|unsupported',
      ])
    })
  })

  it('filters hostile markup a second time before it is attached', async () => {
    await withLab({ build }, async (lab) => {
      const html = [
        '<script>window.pwned = 1</script>',
        '<style>p{position:fixed}</style>',
        '<iframe src="https://elsewhere.example.org/"></iframe>',
        '<object data="https://elsewhere.example.org/o"></object>',
        '<embed src="https://elsewhere.example.org/e">',
        '<link rel="stylesheet" href="https://elsewhere.example.org/x.css">',
        '<meta http-equiv="refresh" content="0;url=https://elsewhere.example.org/">',
        '<base href="https://elsewhere.example.org/">',
        '<form action="https://elsewhere.example.org/"><input name="q"><button id="in-form">go</button></form>',
        '<template><img src="x" onerror="window.pwned = 2"></template>',
        '<svg><a href="javascript:window.pwned = 3"><text>x</text></a></svg>',
        '<math><mi id="in-math">x</mi></math>',
        '<p id="kept" onclick="window.pwned = 5" ONMOUSEOVER="window.pwned = 6" style="position:fixed;inset:0">kept</p>',
        '<a id="js-tab" href="java&#9;script:window.pwned = 7">a</a>',
        '<a id="js-case" href=" JaVaScRiPt:window.pwned = 8">b</a>',
        '<a id="js-control" href="&#1;javascript&#10;:window.pwned = 9">c</a>',
        '<a id="vb" href="vbscript:msgbox(1)">d</a>',
        '<a id="data-link" href="data:text/html,<b>x</b>">e</a>',
        '<a id="ok" href="https://shop.example.com/sale?utm_source=message">ok</a>',
        '<img id="img-data" src="data:image/png;base64,AAAA" alt="">',
        '<img id="img-js" src="javascript:window.pwned = 10" alt="">',
        '<img id="img-own" src="https://assets.example.com/a.png" alt="">',
        '<video id="video" src="data:video/mp4;base64,AAAA"></video>',
        '<svg><circle r="1"></circle><script>window.pwned = 4</script></svg>',
      ].join('')
      const hostile = message({ html, backdrop: true })
      ;(hostile.content as Json).frame = (hostile.content as Json).frame.replace(
        '<div id="ayumi-box"',
        '<script>window.pwned = 11</script><div id="ayumi-box" onclick="window.pwned = 12" style="top:0"',
      )
      await show(lab, [hostile])
      const author = lab.content('cmp_a')
      const frameRoot = lab.frame('cmp_a')
      for (const root of [author, frameRoot]) {
        expect(
          root.querySelectorAll('script,style,iframe,object,embed,link,meta,base,form,template,svg,math'),
        ).toHaveLength(0)
        for (const element of root.querySelectorAll('*')) {
          for (const name of element.getAttributeNames()) {
            expect(name.toLowerCase().startsWith('on'), `${element.localName} ${name}`).toBe(false)
            expect(name.toLowerCase(), `${element.localName} ${name}`).not.toBe('style')
          }
        }
      }
      expect(author.getElementById('in-form')).toBeNull()
      expect(author.getElementById('in-math')).toBeNull()
      expect(author.getElementById('kept')?.textContent).toBe('kept')
      expect(author.getElementById('kept')?.getAttributeNames()).toEqual(['id'])
      for (const id of ['js-tab', 'js-case', 'js-control', 'vb', 'data-link']) {
        expect(author.getElementById(id)?.hasAttribute('href'), id).toBe(false)
      }
      expect(author.getElementById('ok')?.getAttribute('href')).toBe(
        'https://shop.example.com/sale?utm_source=message',
      )
      expect(author.getElementById('img-data')?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
      expect(author.getElementById('img-js')?.hasAttribute('src')).toBe(false)
      expect(author.getElementById('img-own')?.getAttribute('src')).toBe('https://assets.example.com/a.png')
      expect(author.getElementById('video')?.hasAttribute('src')).toBe(false)
      expect(frameRoot.getElementById('ayumi-box')?.getAttribute('role')).toBe('dialog')
      expect((lab.window as unknown as { pwned?: number }).pwned).toBeUndefined()
      expect(summary(lab)).toEqual(['campaign_impression|token-cmp_a'])
    })
  })

  it('removes ws, wss and ftp links of the never-followed vectors in the second filter', async () => {
    const urls = (
      JSON.parse(readFileSync(join(packageDir, '..', 'conformance', 'links.json'), 'utf8')) as {
        input: { url: string }
        expected: boolean
      }[]
    )
      .filter((vector) => /^(wss?|ftp):/i.test(vector.input.url))
      .map((vector) => {
        expect(vector.expected).toBe(false)
        return vector.input.url
      })
    expect(urls.length).toBeGreaterThanOrEqual(5)
    await withLab({ build }, async (lab) => {
      const html = [
        ...urls.map((url, index) => `<a id="never-${String(index)}" href="${url}">x</a>`),
        '<a id="ok" href="https://shop.example.com/">ok</a>',
        '<img id="img-ftp" src="ftp://files.example.com/a.png" alt="">',
      ].join('')
      await show(lab, [message({ html })])
      const author = lab.content('cmp_a')
      urls.forEach((url, index) => {
        expect(author.getElementById(`never-${String(index)}`)?.hasAttribute('href'), url).toBe(false)
      })
      expect(author.getElementById('img-ftp')?.hasAttribute('src')).toBe(false)
      expect(author.getElementById('ok')?.getAttribute('href')).toBe('https://shop.example.com/')
    })
  })

  it('closes with the frame close control and reports a user dismissal once', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [message()])
      const button = lab.frame('cmp_a').getElementById('ayumi-close')
      await lab.click(button)
      await lab.click(button)
      expect(lab.hosts()).toHaveLength(0)
      expect(summary(lab)).toEqual(['campaign_impression|token-cmp_a', 'campaign_dismiss|token-cmp_a|user'])
    })
  })

  it('closes a modal message on its backdrop only when dismissOnBackdrop is true', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({ campaignId: 'cmp_a', backdrop: true, dismissOnBackdrop: false, position: 'center' }),
        message({ campaignId: 'cmp_b', backdrop: true, dismissOnBackdrop: true, position: 'top' }),
      ])
      await lab.click(lab.frame('cmp_a').getElementById('ayumi-backdrop'))
      await lab.click(lab.frame('cmp_b').getElementById('ayumi-box'))
      expect(lab.hosts()).toHaveLength(2)
      await lab.click(lab.frame('cmp_b').getElementById('ayumi-backdrop'))
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_a'])
      expect(summary(lab).slice(2)).toEqual(['campaign_dismiss|token-cmp_b|user'])
    })
  })

  it('Escape closes the most recently shown modal message and leaves other messages alone', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({ campaignId: 'cmp_a', backdrop: true, position: 'center' }),
        message({ campaignId: 'cmp_b', backdrop: true, position: 'top' }),
        message({ campaignId: 'cmp_c', backdrop: false, position: 'bottom' }),
      ])
      await lab.press('Enter')
      expect(lab.hosts()).toHaveLength(3)
      await lab.press('Escape')
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_a', 'cmp_c'])
      await lab.press('Escape')
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_c'])
      await lab.press('Escape')
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_c'])
      expect(summary(lab).slice(3)).toEqual([
        'campaign_dismiss|token-cmp_b|user',
        'campaign_dismiss|token-cmp_a|user',
      ])
    })
  })

  it('moves focus into a modal message, keeps Tab inside it and restores focus on close', async () => {
    await withLab({ build }, async (lab) => {
      const opener = lab.document.createElement('button')
      lab.document.body.append(opener)
      opener.focus()
      await show(lab, [
        message({
          backdrop: true,
          html:
            '<a id="first" href="https://shop.example.com/a">A</a><button id="off" disabled>Off</button>' +
            '<span id="skip" tabindex="-1">skip</span><button id="second" data-ayumi-action="click">B</button>' +
            '<span id="third" tabindex="0">C</span>',
        }),
      ])
      const frameRoot = lab.frame('cmp_a')
      const author = lab.content('cmp_a')
      const focused = (): string | undefined => (author.activeElement ?? frameRoot.activeElement)?.id
      expect(lab.document.activeElement).toBe(lab.host('cmp_a'))
      expect(focused()).toBe('ayumi-box')
      const order: (string | undefined)[] = []
      for (let step = 0; step < 5; step += 1) {
        const event = await lab.press('Tab')
        expect(event.defaultPrevented).toBe(true)
        order.push(focused())
      }
      expect(order).toEqual(['ayumi-close', 'first', 'second', 'third', 'ayumi-close'])
      const back: (string | undefined)[] = []
      for (let step = 0; step < 3; step += 1) {
        await lab.press('Tab', true)
        back.push(focused())
      }
      expect(back).toEqual(['third', 'second', 'first'])
      opener.focus()
      await lab.press('Tab', true)
      expect(focused()).toBe('third')
      await lab.press('Escape')
      expect(lab.document.activeElement).toBe(opener)
    })
  })

  it('keeps focus on the box of a modal message that has nothing to tab to', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({ backdrop: true, dismissOnBackdrop: true, closeButton: false, html: '<p>Read me</p>' }),
      ])
      const event = await lab.press('Tab')
      expect(event.defaultPrevented).toBe(true)
      expect(lab.frame('cmp_a').activeElement?.id).toBe('ayumi-box')
    })
  })

  it('never moves focus for a message that is not modal and leaves Tab alone', async () => {
    await withLab({ build }, async (lab) => {
      const field = lab.document.createElement('input')
      lab.document.body.append(field)
      field.focus()
      await show(lab, [message({ backdrop: false, html: '<a href="https://shop.example.com/a">A</a>' })])
      expect(lab.document.activeElement).toBe(field)
      const event = await lab.press('Tab')
      expect(event.defaultPrevented).toBe(false)
      await lab.click(lab.frame('cmp_a').getElementById('ayumi-close'))
      expect(lab.document.activeElement).toBe(field)
    })
  })

  it('follows the interaction contract for close and click targets', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({
          html:
            '<p id="plain">text</p>' +
            '<button id="more" data-ayumi-action="click" data-ayumi-label="more"><span id="inner">More</span></button>' +
            '<button id="bare" data-ayumi-action="click">Bare</button>' +
            `<button id="long" data-ayumi-action="click" data-ayumi-label="${'L'.repeat(70)}">Long</button>` +
            '<span id="odd" data-ayumi-action="other">Odd</span>' +
            '<a id="no" href="https://shop.example.com/x" data-ayumi-action="close"><b id="no-inner">No</b></a>',
        }),
      ])
      const author = lab.content('cmp_a')
      await lab.click(author.getElementById('plain'))
      await lab.click(author.getElementById('odd'))
      await lab.click(author.getElementById('inner'))
      await lab.click(author.getElementById('bare'))
      await lab.click(author.getElementById('long'))
      expect(lab.hosts()).toHaveLength(1)
      const closing = await lab.click(author.getElementById('no-inner'))
      expect(closing.defaultPrevented).toBe(true)
      expect(lab.hosts()).toHaveLength(0)
      expect(summary(lab)).toEqual([
        'campaign_impression|token-cmp_a',
        'campaign_click|token-cmp_a|more',
        'campaign_click|token-cmp_a',
        `campaign_click|token-cmp_a|${'L'.repeat(64)}`,
        'campaign_dismiss|token-cmp_a|user',
      ])
    })
  })

  it('for a link emits the click, flushes with keepalive, removes the message and lets navigation proceed', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({
          html: '<a id="cta" href="https://shop.example.com/sale" data-ayumi-action="click" data-ayumi-label="cta"><b>Sale</b></a>',
        }),
      ])
      await settleAll(lab)
      const sentBefore = lab.requests.length
      const event = await lab.click(lab.content('cmp_a').querySelector('b'))
      expect(event.defaultPrevented).toBe(false)
      expect(lab.hosts()).toHaveLength(0)
      expect(lab.requests).toHaveLength(sentBefore + 1)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(lab.last.init.keepalive).toBe(true)
      expect(lab.last.body.events).toHaveLength(1)
      expect(lab.last.body.events[0]).toMatchObject({
        type: 'campaign_click',
        token: 'token-cmp_a',
        label: 'cta',
      })
      expect(summary(lab)).toEqual(['campaign_impression|token-cmp_a', 'campaign_click|token-cmp_a|cta'])
    })
  })

  it('closes visible messages with reason navigation and discards armed ones when a new location starts', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [
        message({ campaignId: 'cmp_a', backdrop: true }),
        message({ campaignId: 'cmp_b', position: 'top', trigger: { type: 'dwell', seconds: 5 } }),
        message({ campaignId: 'cmp_c', position: 'bottom', trigger: { type: 'event', name: 'later' } }),
      ])
      await settleAll(lab)
      lab.window.history.pushState({}, '', '/next')
      expect(lab.hosts()).toHaveLength(0)
      await lab.tick()
      await lab.last.respond(200, result())
      await lab.tick(10_000)
      lab.ayumi('record', 'later')
      await settleAll(lab)
      expect(lab.hosts()).toHaveLength(0)
      expect(summary(lab)).toEqual([
        'campaign_impression|token-cmp_a',
        'campaign_dismiss|token-cmp_a|navigation',
      ])
      const dismiss = campaignEvents(lab)[1]
      const leave = lab.sent().find((event) => event.type === 'page_leave')
      expect(dismiss?.sessionId).toBe(leave?.sessionId)
    })
  })

  it('delivers a campaign again on the next location as a new impression', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [message()])
      await settleAll(lab)
      await lab.go('/next')
      await (await lab.decision()).respond(200, result([message({ token: 'token-second' })]))
      expect(lab.hosts()).toHaveLength(1)
      expect(summary(lab)).toEqual([
        'campaign_impression|token-cmp_a',
        'campaign_dismiss|token-cmp_a|navigation',
        'campaign_impression|token-second',
      ])
    })
  })

  it('fires a dwell trigger after its visible time, pausing while hidden', async () => {
    await withLab({ build }, async (lab) => {
      await show(lab, [message({ trigger: { type: 'dwell', seconds: 10 } })])
      await lab.tick(6_000)
      expect(lab.hosts()).toHaveLength(0)
      await lab.setHidden(true)
      await lab.tick(60_000)
      expect(lab.hosts()).toHaveLength(0)
      await lab.setHidden(false)
      await lab.tick(3_999)
      expect(lab.hosts()).toHaveLength(0)
      await lab.tick(1)
      expect(lab.hosts()).toHaveLength(1)
    })
  })

  it('fires a dwell trigger on arrival when its time has already passed', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.tick(3_000)
      await lab.last.respond(200, result([message({ trigger: { type: 'dwell', seconds: 3 } })]))
      expect(lab.hosts()).toHaveLength(1)
    })
  })

  it('fires an immediate trigger at the next transition to visible when the answer arrives hidden', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.setHidden(true)
      await lab.last.respond(200, result([message()]))
      await settleAll(lab)
      expect(lab.hosts()).toHaveLength(0)
      expect(summary(lab)).toEqual([])
      await lab.setHidden(false)
      expect(lab.hosts()).toHaveLength(1)
    })
  })

  it('fires a scroll trigger only after a scroll event reached the percentage', async () => {
    await withLab({ build }, async (lab) => {
      await lab.scrollTo(0, 1000, 1000, false)
      await show(lab, [message({ trigger: { type: 'scroll', percent: 50 } })])
      expect(lab.hosts()).toHaveLength(0)
      await lab.scrollTo(0, 400, 1000)
      expect(lab.hosts()).toHaveLength(1)
    })
  })

  it('fires a scroll trigger on arrival when the depth was already reached by scrolling', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.scrollTo(300, 300, 1000)
      await lab.last.respond(
        200,
        result([
          message({ campaignId: 'cmp_a', position: 'top', trigger: { type: 'scroll', percent: 60 } }),
          message({ campaignId: 'cmp_b', position: 'bottom', trigger: { type: 'scroll', percent: 61 } }),
        ]),
      )
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_a'])
      await lab.scrollTo(310, 300, 1000)
      expect(lab.hosts()).toHaveLength(2)
    })
  })

  it('fires an event trigger for a matching custom event, including one recorded before the answer', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      lab.ayumi('record', 'cart_add', { total: 120, kind: 'shoes' })
      await lab.last.respond(
        200,
        result([
          message({
            campaignId: 'cmp_a',
            position: 'top',
            trigger: {
              type: 'event',
              name: 'cart_add',
              conditions: [
                { property: 'total', operator: 'gte', value: 100 },
                { property: 'kind', operator: 'contains', value: 'shoe' },
                { property: 'coupon', operator: 'not_exists' },
              ],
            },
          }),
          message({
            campaignId: 'cmp_b',
            position: 'bottom',
            trigger: {
              type: 'event',
              name: 'cart_add',
              conditions: [{ property: 'total', operator: 'gt', value: 120 }],
            },
          }),
          message({ campaignId: 'cmp_c', position: 'center', trigger: { type: 'event', name: 'checkout' } }),
        ]),
      )
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_a'])
      lab.ayumi('record', { name: 'cart_add', properties: { total: 121 } })
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_a', 'cmp_b'])
      lab.ayumi('record', 'checkout', { invalid: { nested: true } })
      lab.ayumi('record', 'checkout', { invalid: Number.NaN })
      lab.ayumi('record', 'checkout', { invalid: Number.POSITIVE_INFINITY })
      lab.ayumi('record', 'checkout', ['not', 'a', 'map'])
      expect(lab.hosts()).toHaveLength(2)
      expect(lab.events().filter((event) => event.name === 'checkout')).toEqual([])
      lab.ayumi('record', 'checkout', { note: null })
      expect(lab.hosts()).toHaveLength(3)
      expect(lab.events().find((event) => event.name === 'checkout')?.properties).toEqual({})
    })
  })

  it('evaluates only the last 20 custom events since the location started', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      lab.ayumi('record', 'first_step')
      for (let index = 0; index < 20; index += 1) lab.ayumi('record', 'filler')
      const armed = [
        message({ campaignId: 'cmp_a', position: 'top', trigger: { type: 'event', name: 'first_step' } }),
        message({ campaignId: 'cmp_b', position: 'bottom', trigger: { type: 'event', name: 'filler' } }),
      ]
      await lab.last.respond(200, result(armed))
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_b'])
      await settleAll(lab)
      await lab.go('/next')
      await (await lab.decision()).respond(200, result(armed))
      expect(lab.hosts()).toHaveLength(0)
      lab.ayumi('record', 'first_step')
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_a'])
    })
  })

  it('ignores messages it cannot understand and uses at most ten', async () => {
    await withLab({ build }, async (lab) => {
      const good = (index: number): Json => message({ campaignId: `cmp_${index}`, variantId: null })
      const noToken = message({ campaignId: 'cmp_no_token' })
      delete noToken.token
      await show(lab, [
        null,
        'text',
        { campaignId: 'cmp_empty' },
        message({ campaignId: 'cmp_trigger', trigger: { type: 'exit_intent' } }),
        message({
          campaignId: 'cmp_operator',
          trigger: {
            type: 'event',
            name: 'x',
            conditions: [{ property: 'a', operator: 'regex', value: '.*' }],
          },
        }),
        message({
          campaignId: 'cmp_conditions',
          trigger: { type: 'event', name: 'x', conditions: { length: 1 } },
        }),
        message({ campaignId: 'cmp_dwell', trigger: { type: 'dwell', seconds: 'soon' } }),
        message({ campaignId: 'cmp_no_content', content: null }),
        noToken,
        good(9),
        good(10),
      ] as Json[])
      lab.ayumi('record', 'x', { a: 'b' })
      expect(lab.hosts()).toHaveLength(0)
      expect(summary(lab)).toEqual(['campaign_exposure|token-cmp_9'])
    })
  })

  it('survives a decision response that is not what the specification promises', async () => {
    for (const body of [null, [], 'text', 7, { messages: 'none' }, { messages: { length: 3 } }]) {
      await withLab({ build }, async (lab) => {
        await lab.start()
        await lab.last.respond(200, body)
        expect(lab.queue()).toEqual([])
        expect(lab.hosts()).toHaveLength(0)
        lab.ayumi('record', 'alive')
        expect(lab.types()).toEqual(['custom'])
      })
    }
  })

  it('enters pairing mode from the fragment, shows system messages without events and leaves on close', async () => {
    await withLab({ build, url: 'https://shop.example.com/products#ayumi_preview' }, async (lab) => {
      await lab.start()
      const code = lab.session.getItem('ayumi.p')
      expect(code).toMatch(CODE)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(lab.last.body.previewCode).toBe(code)
      const pairing = message({
        campaignId: 'ayumi:pairing',
        variantId: 'system',
        system: 'pairing',
        position: 'top',
        html: '<p id="code">ABCDE-FGHJK</p>',
      })
      const variant = message({ campaignId: 'cmp_a', position: 'top', token: 'token-preview' })
      await lab.last.respond(200, result([pairing, variant]))
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['ayumi:pairing', 'cmp_a'])
      expect(lab.content('ayumi:pairing').getElementById('code')?.textContent).toBe('ABCDE-FGHJK')
      expect(summary(lab)).toEqual(['campaign_impression|token-preview'])
      await settleAll(lab)
      await lab.go('/other')
      expect(lab.session.getItem('ayumi.p')).toBe(code)
      const second = await lab.decision()
      expect(second.body.previewCode).toBe(code)
      expect(second.body.location.page.url).toBe('https://shop.example.com/other')
      await second.respond(200, result([pairing, variant]))
      expect(lab.hosts()).toHaveLength(2)
      await settleAll(lab)
      const before = lab.requests.length
      await lab.click(lab.frame('ayumi:pairing').getElementById('ayumi-close'))
      expect(lab.session.getItem('ayumi.p')).toBeNull()
      expect(lab.hosts()).toHaveLength(0)
      await lab.tick()
      expect(lab.requests).toHaveLength(before + 1)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(lab.last.body.previewCode).toBeUndefined()
      expect(lab.last.body.events).toEqual([])
      expect(lab.last.body.location.page.url).toBe('https://shop.example.com/other')
      await lab.last.respond(200, result([variant]))
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_a'])
      expect(summary(lab).filter((line) => line.startsWith('campaign_dismiss'))).toEqual([
        'campaign_dismiss|token-preview|navigation',
      ])
    })
  })

  it('enters and leaves pairing mode through the preview command and keeps the code for the tab', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result([message()]))
      await settleAll(lab)
      expect(lab.last.body.previewCode).toBeUndefined()
      lab.ayumi('preview')
      const code = lab.session.getItem('ayumi.p')
      expect(code).toMatch(CODE)
      expect(lab.hosts()).toHaveLength(0)
      lab.ayumi('preview', true)
      expect(lab.session.getItem('ayumi.p')).toBe(code)
      await lab.tick()
      expect(lab.last.body.previewCode).toBe(code)
      await lab.last.respond(
        200,
        result([message({ campaignId: 'ayumi:preview', variantId: 'system', system: 'preview' })]),
      )
      expect(lab.hosts()).toHaveLength(1)
      lab.ayumi('preview', false)
      expect(lab.session.getItem('ayumi.p')).toBeNull()
      expect(lab.hosts()).toHaveLength(0)
      await lab.tick()
      expect(lab.last.body.previewCode).toBeUndefined()
      expect(summary(lab)).toEqual(['campaign_impression|token-cmp_a'])
    })
  })

  it('draws ten characters of the pairing alphabet without bias toward any of them', async () => {
    const seen = new Set<string>()
    for (let round = 0; round < 40; round += 1) {
      await withLab({ build }, async (lab) => {
        await lab.start({ autoPageView: false })
        lab.ayumi('preview')
        const code = lab.session.getItem('ayumi.p') ?? ''
        expect(code).toMatch(CODE)
        for (const letter of code) seen.add(letter)
      })
    }
    expect(seen.size).toBeGreaterThan(25)
  })
})
