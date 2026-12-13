import type { Permission } from '@ayumi-cx/core'
import { act, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { PermissionRequirement } from '../../src/app/types.js'
import { features } from '../../src/features/index.js'
import { credentialLink } from '../../src/features/operations/shared.js'
import { json, matchPath, renderWithApp, type FakeApi } from '../support/index.js'
import { answerEverythingWithNotFound, endpointOf, isAllowed } from './endpoints.js'

const CAMPAIGN_ID = 'cmp_01j9k2m3n4p5q6r7s8t9v0w1a1'
const SEGMENT_ID = 'seg_01j9k2m3n4p5q6r7s8t9v0w1c1'
const PUSH_ID = 'psh_01j9k2m3n4p5q6r7s8t9v0w1d1'

interface RouteExpectation {
  sample: string
  endpoints: readonly string[]
  reachedBy: 'navigation' | 'link'
}

// The endpoints each screen exists to call; the guard must ask for exactly their permissions.
const EXPECTED: Readonly<Record<string, RouteExpectation>> = {
  dashboard: { sample: '/dashboard', endpoints: ['GET /analytics/overview'], reachedBy: 'navigation' },
  'reports/:campaignId': {
    sample: `/reports/${CAMPAIGN_ID}`,
    endpoints: ['GET /analytics/campaigns/:id'],
    reachedBy: 'link',
  },
  email: { sample: '/email', endpoints: ['GET /email'], reachedBy: 'navigation' },
  images: { sample: '/images', endpoints: ['GET /images'], reachedBy: 'navigation' },
  segments: { sample: '/segments', endpoints: ['GET /segments'], reachedBy: 'navigation' },
  'segments/new': {
    sample: '/segments/new',
    endpoints: ['POST /segments', 'GET /segments/:id', 'GET /event-names'],
    reachedBy: 'link',
  },
  'segments/:segmentId': {
    sample: `/segments/${SEGMENT_ID}`,
    endpoints: ['GET /segments/:id'],
    reachedBy: 'link',
  },
  events: { sample: '/events', endpoints: ['POST /feed/watch', 'GET /feed'], reachedBy: 'navigation' },
  profiles: { sample: '/profiles', endpoints: ['POST /profiles/lookup'], reachedBy: 'navigation' },
  campaigns: { sample: '/campaigns', endpoints: ['GET /campaigns'], reachedBy: 'navigation' },
  'campaigns/new': {
    sample: '/campaigns/new',
    endpoints: ['POST /campaigns', 'GET /campaigns/:id'],
    reachedBy: 'link',
  },
  'campaigns/:id': {
    sample: `/campaigns/${CAMPAIGN_ID}`,
    endpoints: ['GET /campaigns/:id'],
    reachedBy: 'link',
  },
  push: { sample: '/push', endpoints: ['GET /push-campaigns'], reachedBy: 'navigation' },
  'push/:id': { sample: `/push/${PUSH_ID}`, endpoints: ['GET /push-campaigns/:id'], reachedBy: 'link' },
  account: { sample: '/account', endpoints: ['GET /auth/sessions', 'GET /auth/passkeys'], reachedBy: 'link' },
  redeem: { sample: '/redeem', endpoints: [], reachedBy: 'link' },
  team: { sample: '/team', endpoints: ['GET /operators'], reachedBy: 'navigation' },
  'api-keys': { sample: '/api-keys', endpoints: ['GET /api-keys'], reachedBy: 'navigation' },
  'audit-log': { sample: '/audit-log', endpoints: ['GET /audit-logs'], reachedBy: 'navigation' },
  settings: { sample: '/settings', endpoints: ['GET /settings'], reachedBy: 'navigation' },
}

const ROUTES = features.flatMap((feature) => feature.routes)
const NAVIGATION = features.flatMap((feature) => feature.navigation)

function asList(requirement: PermissionRequirement): Permission[] {
  if (requirement === null) return []
  return typeof requirement === 'string' ? [requirement] : [...requirement]
}

function permissionsOf(endpoints: readonly string[]): Permission[] {
  const found = new Set<Permission>()
  for (const key of endpoints) {
    const [method = '', path = ''] = key.split(' ')
    const endpoint = endpointOf(method, path.replaceAll(':id', 'x'))
    if (endpoint === null) throw new Error(`not an endpoint of SPEC 12.4: ${key}`)
    if (endpoint.access !== 'public' && endpoint.access !== 'any')
      for (const permission of endpoint.access) found.add(permission)
  }
  return [...found].sort()
}

async function settle(api: FakeApi): Promise<void> {
  let seen = -1
  for (let turn = 0; turn < 200 && seen !== api.requests.length; turn += 1) {
    seen = api.requests.length
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
  }
}

describe('Whole console: routes', () => {
  it('has an expectation for every route and every route only once', () => {
    const paths = ROUTES.map((route) => route.path)
    expect(new Set(paths).size).toBe(paths.length)
    expect([...paths].sort()).toEqual(Object.keys(EXPECTED).sort())
  })

  it.each(ROUTES.map((route) => [route.path, route] as const))(
    'guards %s with exactly the permissions of the endpoints it calls',
    (path, route) => {
      const expectation = EXPECTED[path]
      if (expectation === undefined) throw new Error(`no expectation for ${path}`)
      expect(asList(route.permission).sort()).toEqual(permissionsOf(expectation.endpoints))
    },
  )

  it.each(ROUTES.map((route) => [route.path, route] as const))(
    'renders %s with only its own permissions and calls no endpoint beyond them',
    async (path, route) => {
      const expectation = EXPECTED[path]
      if (expectation === undefined) throw new Error(`no expectation for ${path}`)
      const held = asList(route.permission)
      const { api } = renderWithApp(expectation.sample, { permissions: held })
      answerEverythingWithNotFound(api)
      await screen.findByRole('heading', { level: 1 }, { timeout: 5000 })
      await settle(api)
      expect(screen.queryByRole('heading', { name: 'No access' })).not.toBeInTheDocument()
      const heldSet = new Set(held)
      for (const request of api.requests) {
        const endpoint = endpointOf(request.method, request.path)
        expect(endpoint, `${request.method} ${request.path}`).not.toBeNull()
        if (endpoint)
          expect(isAllowed(endpoint.access, heldSet), `${request.method} ${request.path}`).toBe(true)
      }
      const [first] = expectation.endpoints
      const calledOnOpen = first !== undefined && (first.startsWith('GET ') || first === 'POST /feed/watch')
      if (calledOnOpen) {
        const [method = '', pattern = ''] = first.split(' ')
        expect(
          api.requests.some(
            (request) => request.method === method && matchPath(pattern, request.path) !== null,
          ),
          first,
        ).toBe(true)
      }
    },
  )

  it('shows the no-access screen and calls nothing for a route without its permission', async () => {
    const { api } = renderWithApp('/settings', { permissions: ['analytics:read'] })
    answerEverythingWithNotFound(api)
    await settle(api)
    expect(api.requests.filter((request) => request.path === '/settings')).toEqual([])
    expect(screen.getByRole('heading', { name: 'No access' })).toBeInTheDocument()
  })

  it('reaches every navigation route from the navigation, and the others through links', () => {
    const navigationTargets = new Set(NAVIGATION.map((item) => item.to))
    for (const route of ROUTES) {
      const expectation = EXPECTED[route.path]
      if (expectation?.reachedBy === 'navigation') expect(navigationTargets).toContain(`/${route.path}`)
    }
    for (const item of NAVIGATION) {
      const route = ROUTES.find((candidate) => `/${candidate.path}` === item.to)
      expect(route, item.to).toBeDefined()
      expect(asList(item.permission).sort()).toEqual(asList(route?.permission ?? null).sort())
    }
  })

  it('links to the campaign editor and the account screen', async () => {
    const { api, user } = renderWithApp('/campaigns', { role: 'editor' })
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    api.on('GET', '/analytics/campaigns', json({ items: [], nextCursor: null }))
    expect(await screen.findByRole('link', { name: 'New campaign' })).toHaveAttribute(
      'href',
      '/campaigns/new',
    )
    await user.click(screen.getByRole('button', { name: 'Account menu for Mika Operator' }))
    expect(screen.getByRole('link', { name: 'Account' })).toHaveAttribute('href', '/account')
  })

  it('builds credential links that open the redeem route', () => {
    const link = credentialLink('tok_example', { origin: 'https://ayumi.example.com', pathname: '/admin/' })
    expect(link).toBe('https://ayumi.example.com/admin/#/redeem?token=tok_example')
  })
})
