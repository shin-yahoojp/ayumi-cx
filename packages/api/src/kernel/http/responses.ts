import { createSafeMap, isForbiddenKey, pageQuerySchema } from '@ayumi-cx/core'
import type { Page, PageQuery } from '@ayumi-cx/core'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { z } from 'zod'
import type { ApiContext } from './context.js'
import { validationFailed, zodFailure } from './errors.js'

export const JSON_CONTENT_TYPE = 'application/json; charset=utf-8'
export const MAX_EXAMINED_DOCUMENTS = 2000
const MAX_QUERY_PARAMETERS = 32

export function json(c: ApiContext, data: unknown, status: ContentfulStatusCode = 200): Response {
  return c.body(JSON.stringify(data), status, { 'Content-Type': JSON_CONTENT_TYPE })
}

export function noContent(c: ApiContext): Response {
  return c.body(null, 204)
}

export function page<T>(items: T[], nextCursor: string | null): Page<T> {
  return { items, nextCursor }
}

export function parseBody<S extends z.ZodType>(c: ApiContext, schema: S): z.output<S> {
  const result = schema.safeParse(c.get('body'))
  if (!result.success) throw zodFailure(result.error)
  return result.data
}

export function queryRecord(c: ApiContext): Record<string, string> {
  const record = createSafeMap<string>()
  let count = 0
  for (const [name, value] of new URL(c.req.url).searchParams) {
    count += 1
    if (count > MAX_QUERY_PARAMETERS) throw validationFailed('', 'has too many query parameters')
    if (isForbiddenKey(name)) throw validationFailed('', 'has a query parameter that is not allowed')
    if (Object.hasOwn(record, name)) throw validationFailed('', 'has a query parameter that is given twice')
    record[name] = value
  }
  return record
}

export function parseQuery<S extends z.ZodType>(c: ApiContext, schema: S): z.output<S> {
  const result = schema.safeParse(queryRecord(c))
  if (!result.success) throw zodFailure(result.error)
  return result.data
}

export function parsePageQuery(c: ApiContext): PageQuery {
  return parseQuery(c, pageQuerySchema)
}

export function parseParam<S extends z.ZodType>(c: ApiContext, name: string, schema: S): z.output<S> {
  const result = schema.safeParse(c.req.param(name))
  if (!result.success) throw zodFailure(result.error, name)
  return result.data
}
