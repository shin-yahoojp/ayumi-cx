import type { ContentPolicy, Removal } from '../model/primitives.js'
import type { CssEnv } from './css-filter.js'
import { sanitizeStylesheet } from './css-filter.js'
import { sanitizeMarkup } from './html-filter.js'
import type { ResolvedPolicy } from './policy.js'
import { resolvePolicy } from './policy.js'
import { RemovalLog } from './removals.js'

const MAX_PASSES = 4

export interface SanitizedContent {
  html: string
  css: string
  removed: { html: Removal[]; css: Removal[] }
}

export function settle(input: string, env: CssEnv, pass: (text: string, env: CssEnv) => string): string {
  let current = pass(input, env)
  for (let count = 1; count < MAX_PASSES; count += 1) {
    const next = pass(current, env)
    if (next === current) return current
    current = next
  }
  env.log.add('limit', 'unstable-markup')
  return ''
}

export function sanitizeResolved(
  input: { html: string; css: string },
  policy: ResolvedPolicy,
): SanitizedContent {
  const htmlLog = new RemovalLog()
  const cssLog = new RemovalLog()
  const html = settle(
    typeof input.html === 'string' ? input.html : '',
    { policy, log: htmlLog },
    sanitizeMarkup,
  )
  const css = settle(
    typeof input.css === 'string' ? input.css : '',
    { policy, log: cssLog },
    sanitizeStylesheet,
  )
  return { html, css, removed: { html: htmlLog.list(), css: cssLog.list() } }
}

export function sanitizeContent(
  input: { html: string; css: string },
  policy: ContentPolicy,
): SanitizedContent {
  return sanitizeResolved(input, resolvePolicy(policy))
}
