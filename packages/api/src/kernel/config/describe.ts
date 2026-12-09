import type { LogFields } from '../ports/logger.js'
import { API_VERSION } from './config.js'
import type { Config } from './config.js'

export function describeConfig(config: Config): LogFields {
  return {
    version: API_VERSION,
    env: config.env,
    envKind: config.envKind,
    cloud: config.cloud,
    region: config.region,
    storage: config.storage.kind,
    objectStorage: config.objectStorage.kind,
    edge: config.edge,
    identityVerification: config.identityVerification,
    mfa: config.mfa,
    publishApproval: config.publishApproval,
    timezone: config.timezone,
    secretsProvider: config.secretsProvider,
    platforms: Object.keys(config.clientKeys).sort().join(','),
    allowedOriginCount: config.allowedOrigins.length,
    adminAllowedAddressCount: config.adminAllowedAddresses.length,
    liveFeed: config.liveFeed,
    singleSignOn: config.oidc !== null,
    passwordSignIn: config.passwordSignIn,
    localRelaxations: config.localRelaxations,
  }
}
