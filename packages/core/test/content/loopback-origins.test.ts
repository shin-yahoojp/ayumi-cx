import { describe, expect, it } from 'vitest'
import { contentPolicyHash, renderPreviewDocument, sanitizeContent } from '../../src/content/index.js'
import { resolvePolicy } from '../../src/content/policy.js'
import type { ContentPolicy } from '../../src/model/primitives.js'
import { LAYOUT } from './helpers.js'

const IMAGE = `/images/${'a'.repeat(64)}.png`

function policyWith(origin: string): ContentPolicy {
  return { assetOrigins: [origin], linkSchemes: [], allowHttpLinks: false }
}

describe('http loopback origins for images', () => {
  it.each(['http://localhost:8787', 'http://127.0.0.1:1234', 'http://[::1]:8787', 'http://localhost'])(
    'keeps %s in the policy and lets its images through',
    (origin) => {
      expect(resolvePolicy(policyWith(origin)).assetOriginList).toEqual([origin])
      const out = sanitizeContent({ html: `<img src="${origin}${IMAGE}">`, css: '' }, policyWith(origin))
      expect(out.html).toContain(`src="${origin}${IMAGE}"`)
      expect(out.removed).toEqual({ html: [], css: [] })
    },
  )

  it.each([
    'http://example.com',
    'http://localhost.example.com',
    'http://127.0.0.2',
    'http://localhost:8787/',
    'http://LOCALHOST:8787',
    'ws://localhost:8787',
  ])('drops %s from the policy', (origin) => {
    expect(resolvePolicy(policyWith(origin)).assetOriginList).toEqual([])
  })

  it('refuses an http image whose origin is not in the policy', () => {
    const out = sanitizeContent(
      { html: `<img src="http://127.0.0.1:9999${IMAGE}">`, css: '' },
      policyWith('http://127.0.0.1:1234'),
    )
    expect(out.html).not.toContain('<img')
  })

  it('lets a CSS url() through for a loopback origin', () => {
    const origin = 'http://127.0.0.1:1234'
    const out = sanitizeContent(
      { html: '<p class="x">x</p>', css: `.x{background-image:url(${origin}${IMAGE})}` },
      policyWith(origin),
    )
    expect(out.css).toContain(`${origin}${IMAGE}`)
  })

  it('puts the loopback origin in the image policy of the preview document', () => {
    const preview = renderPreviewDocument(
      { html: '<p>x</p>', css: '', layout: LAYOUT },
      {},
      policyWith('http://127.0.0.1:1234'),
    )
    expect(preview).toContain('img-src data: http://127.0.0.1:1234;')
  })

  it('changes the policy hash of a local environment and ignores other http origins', async () => {
    const before = await contentPolicyHash({ assetOrigins: [], linkSchemes: [], allowHttpLinks: false })
    expect(await contentPolicyHash(policyWith('http://example.com'))).toBe(before)
    expect(await contentPolicyHash(policyWith('http://localhost:8787'))).not.toBe(before)
  })
})
