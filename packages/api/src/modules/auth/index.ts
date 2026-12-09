import type { ApiModule } from '../../kernel/http/routes.js'
import type { Authenticators } from '../../kernel/security/authenticators.js'
import type { ModuleDeps } from '../deps.js'
import { accountRoutes } from './account.js'
import { createApiKeyAuthenticator } from './api-key-authenticator.js'
import { apiKeyRoutes } from './api-keys.js'
import { auditLogRoutes } from './audit-log.js'
import { credentialTokenRoutes } from './credential-tokens.js'
import { corePasswordHasher, createHashingQueue } from './hashing.js'
import type { HashingLimits, PasswordHasher } from './hashing.js'
import { metaRoutes } from './meta.js'
import { mfaRoutes } from './mfa.js'
import { operatorRoutes } from './operators.js'
import { passkeyRoutes } from './passkeys.js'
import { authServices } from './services.js'
import type { AuthRuntime } from './services.js'
import { signInRoutes } from './sign-in.js'
import { ssoRoutes } from './sso.js'

export { AUDIT_ACTIONS } from './audit.js'
export { corePasswordHasher, createHashingQueue } from './hashing.js'
export type { HashingLimits, HashingQueue, PasswordHasher } from './hashing.js'

export interface AuthModuleOptions {
  readonly hasher?: PasswordHasher
  readonly hashingLimits?: HashingLimits
}

export function createAuthModule(deps: ModuleDeps, options: AuthModuleOptions = {}): ApiModule {
  const runtime: AuthRuntime = Object.freeze({
    ...authServices(deps),
    hashing: createHashingQueue(options.hasher ?? corePasswordHasher, options.hashingLimits),
  })
  return Object.freeze({
    name: 'auth',
    routes: Object.freeze([
      ...metaRoutes(runtime),
      ...signInRoutes(runtime),
      ...ssoRoutes(runtime),
      ...mfaRoutes(runtime),
      ...passkeyRoutes(runtime),
      ...accountRoutes(runtime),
      ...credentialTokenRoutes(runtime),
      ...operatorRoutes(runtime),
      ...apiKeyRoutes(runtime),
      ...auditLogRoutes(runtime),
    ]),
  })
}

export function createAuthenticators(deps: ModuleDeps): Authenticators {
  return Object.freeze({
    session: authServices(deps).sessions.authenticator,
    apiKey: createApiKeyAuthenticator(deps),
  })
}

export function ensureOwners(deps: ModuleDeps): Promise<void> {
  return authServices(deps).provisioning.ensure()
}
