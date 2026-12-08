import { useCallback, useState } from 'react'
import type { Page } from '@ayumi-cx/core'
import type { QueryParams } from './paths.js'

export const DEFAULT_MAX_PAGES = 100

export function pageQuery(cursor: string | null, limit?: number, extra: QueryParams = {}): QueryParams {
  return { ...extra, cursor: cursor ?? undefined, limit }
}

export interface CollectOptions {
  maxPages?: number
  maxItems?: number
  signal?: AbortSignal
}

export async function collectPages<T>(
  fetchPage: (cursor: string | null, signal?: AbortSignal) => Promise<Page<T>>,
  options: CollectOptions = {},
): Promise<{ items: T[]; complete: boolean }> {
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES
  const maxItems = options.maxItems ?? Number.POSITIVE_INFINITY
  const items: T[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  for (let page = 0; page < maxPages; page += 1) {
    options.signal?.throwIfAborted()
    const result: Page<T> = await fetchPage(cursor, options.signal)
    items.push(...result.items)
    if (items.length >= maxItems)
      return { items: items.slice(0, maxItems), complete: result.nextCursor === null }
    if (result.nextCursor === null) return { items, complete: true }
    if (seen.has(result.nextCursor)) return { items, complete: false }
    seen.add(result.nextCursor)
    cursor = result.nextCursor
  }
  return { items, complete: false }
}

export interface CursorPager {
  readonly cursor: string | null
  readonly pageIndex: number
  readonly hasPrevious: boolean
  next: (nextCursor: string | null) => void
  previous: () => void
  reset: () => void
}

export function useCursorPager(): CursorPager {
  const [stack, setStack] = useState<readonly (string | null)[]>([null])
  const next = useCallback((nextCursor: string | null) => {
    if (nextCursor === null) return
    setStack((current) => [...current, nextCursor])
  }, [])
  const previous = useCallback(() => {
    setStack((current) => (current.length > 1 ? current.slice(0, -1) : current))
  }, [])
  const reset = useCallback(() => {
    setStack([null])
  }, [])
  return {
    cursor: stack[stack.length - 1] ?? null,
    pageIndex: stack.length - 1,
    hasPrevious: stack.length > 1,
    next,
    previous,
    reset,
  }
}
