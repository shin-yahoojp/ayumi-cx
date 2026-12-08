import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import {
  campaignKeys,
  countsWanted,
  keepCounts,
  navigationWantsCounts,
  refreshCounts,
  wantCounts,
} from '../../src/features/campaigns/query-keys.js'
import { apiError, createFakeApi, createTestRuntime, json } from '../support/index.js'

const COUNTS = { draft: 1, in_review: 0, published: 2, paused: 0 }

describe('Shared campaign counts', () => {
  it('are wanted before any have been received and after a lifecycle action, not after other refreshes', async () => {
    const queryClient = new QueryClient()
    expect(countsWanted(queryClient)).toBe(true)
    keepCounts(queryClient, COUNTS)
    expect(countsWanted(queryClient)).toBe(false)
    await queryClient.invalidateQueries({ queryKey: campaignKeys.lists() })
    await queryClient.invalidateQueries({ queryKey: campaignKeys.detail('cmp_1') })
    expect(countsWanted(queryClient)).toBe(false)
    wantCounts(queryClient)
    expect(countsWanted(queryClient)).toBe(true)
    expect(queryClient.getQueryData(campaignKeys.counts())).toEqual(COUNTS)
  })

  it('are wanted by the navigation again once marked out of date, but not after a failed request', async () => {
    const api = createFakeApi()
    api.once('GET', '/campaigns', json({ items: [], nextCursor: null, counts: COUNTS }))
    api.once('GET', '/campaigns', apiError(503, 'unavailable'))
    const { client, queryClient } = createTestRuntime(api)
    await refreshCounts(client, queryClient)
    expect(navigationWantsCounts(queryClient)).toBe(false)
    wantCounts(queryClient)
    expect(navigationWantsCounts(queryClient)).toBe(true)
    await expect(refreshCounts(client, queryClient)).rejects.toThrow()
    expect(navigationWantsCounts(queryClient)).toBe(false)
    wantCounts(queryClient)
    expect(navigationWantsCounts(queryClient)).toBe(false)
    keepCounts(queryClient, COUNTS)
    wantCounts(queryClient)
    expect(navigationWantsCounts(queryClient)).toBe(true)
  })

  it('remember whether they were ever asked for, also after a failure', async () => {
    const api = createFakeApi()
    api.once('GET', '/campaigns', apiError(503, 'unavailable'))
    const { client, queryClient } = createTestRuntime(api)
    expect(navigationWantsCounts(queryClient)).toBe(true)
    await expect(refreshCounts(client, queryClient)).rejects.toThrow()
    expect(navigationWantsCounts(queryClient)).toBe(false)
    expect(queryClient.getQueryData(campaignKeys.counts())).toBeUndefined()
    expect(api.requestsTo('GET', '/campaigns')).toHaveLength(1)
  })

  it('are loaded with one request for one campaign and the counts', async () => {
    const api = createFakeApi()
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null, counts: COUNTS }))
    const { client, queryClient } = createTestRuntime(api)
    await expect(refreshCounts(client, queryClient)).resolves.toEqual(COUNTS)
    expect(api.requestsTo('GET', '/campaigns').map((request) => request.query.toString())).toEqual([
      'limit=1&counts=true',
    ])
    expect(countsWanted(queryClient)).toBe(false)
    expect(navigationWantsCounts(queryClient)).toBe(false)
  })

  it('fail when the answer carries no counts', async () => {
    const api = createFakeApi()
    api.on('GET', '/campaigns', json({ items: [], nextCursor: null }))
    const { client, queryClient } = createTestRuntime(api)
    await expect(refreshCounts(client, queryClient)).rejects.toThrow('The answer carries no counts.')
    expect(queryClient.getQueryData(campaignKeys.counts())).toBeUndefined()
  })
})
