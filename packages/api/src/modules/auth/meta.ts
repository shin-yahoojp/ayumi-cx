import type { MetaResponse } from '@ayumi-cx/core'
import { API_VERSION } from '../../kernel/config/config.js'
import { json } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { publicAccess } from '../../kernel/security/access.js'
import type { AuthRuntime } from './services.js'

export function metaRoutes(runtime: AuthRuntime): RouteDefinition[] {
  const { config } = runtime.deps
  const meta: MetaResponse = Object.freeze({
    ...(config.email ? { email: 'on' as const } : {}),
    environment: config.env,
    kind: config.envKind,
    version: API_VERSION,
    timezone: config.timezone,
    mfa: config.mfa,
    approval: config.publishApproval,
    singleSignOn: config.oidc === null ? 'off' : 'on',
    passwordSignIn: config.passwordSignIn ? 'on' : 'off',
    push: config.push === null ? 'off' : 'on',
  })
  return [
    {
      method: 'GET',
      path: '/v1/admin/meta',
      access: publicAccess(),
      handler: (c) => json(c, meta),
    },
  ]
}
