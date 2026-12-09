import { base64Decode } from '@ayumi-cx/core'
import { isPasswordHash } from '@ayumi-cx/core/node'
import type { SecretName, SecretValues } from '../ports/secrets.js'
import { ConfigError, SECRET_VARIABLES, parseConfig } from './config.js'
import type { Config, ConfigViolation, EnvironmentVariables, ViolationProblem } from './config.js'

export const MIN_SECRET_BYTES = 32
export const MAX_SECRET_TEXT_UNITS = 1024
const CLIENT_SECRET_PATTERN = /^[\x21-\x7e]{1,512}$/
const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]']

const ROTATING_SECRETS: readonly SecretName[] = ['token', 'identity', 'edge']
const PASSWORD_HASHES: readonly SecretName[] = ['bootstrapPasswordHash', 'recoveryPasswordHash']

export function splitSecret(name: SecretName, value: string): string[] {
  return ROTATING_SECRETS.includes(name) ? value.split(',') : [value]
}

function secretProblem(name: SecretName, value: string): ViolationProblem | null {
  const parts = splitSecret(name, value)
  if (parts.length > 2) return 'malformed'
  let problem: ViolationProblem | null = null
  for (const part of parts) {
    const bytes = part === '' || part.length > MAX_SECRET_TEXT_UNITS ? null : base64Decode(part)
    if (bytes === null) return 'malformed'
    if (bytes.length < MIN_SECRET_BYTES) problem = 'weak_secret'
  }
  return problem
}

function describeProblem(problem: ViolationProblem): string {
  if (problem === 'weak_secret') return 'decodes to fewer than 32 bytes'
  return 'is not standard base64 with padding'
}

type Report = (variable: string, problem: ViolationProblem, message: string) => void

function isLoopbackUrl(text: string): boolean {
  return LOOPBACK_HOSTS.includes(new URL(text).hostname)
}

// SEC-27, SEC-28: the issuer, the client id and the client secret come together, and password sign-in can
// only be turned off while single sign-on exists.
function singleSignOnViolations(config: Config, secrets: SecretValues, report: Report): void {
  const secret = secrets.oidcClientSecret
  if (secret !== undefined && !CLIENT_SECRET_PATTERN.test(secret)) {
    report(SECRET_VARIABLES.oidcClientSecret, 'malformed', 'must be 1 to 512 visible ASCII characters')
  }
  if (config.oidc === null && secret !== undefined) {
    report(SECRET_VARIABLES.oidcClientSecret, 'conflict', 'is set without AYUMI_OIDC_ISSUER')
  }
  if (config.oidc !== null && secret === undefined) {
    report(SECRET_VARIABLES.oidcClientSecret, 'missing', 'is required while AYUMI_OIDC_ISSUER is set')
  }
  if (!config.passwordSignIn && config.oidc === null) {
    report('AYUMI_PASSWORD_SIGN_IN', 'conflict', 'may be off only while single sign-on is configured')
  }
  const issuer = config.oidc?.issuer
  if (issuer?.startsWith('http://') === true && !isLoopbackUrl(issuer)) {
    report('AYUMI_OIDC_ISSUER', 'insecure', 'may use http only on a loopback host')
  }
}

export function startupViolations(config: Config, secrets: SecretValues): ConfigViolation[] {
  const violations: ConfigViolation[] = []
  const report = (variable: string, problem: ViolationProblem, message: string): void => {
    violations.push({ variable, problem, message })
  }
  const requireSecret = (name: SecretName, reason: string): void => {
    if (secrets[name] === undefined) report(SECRET_VARIABLES[name], 'missing', reason)
  }

  requireSecret('master', 'is required')
  requireSecret('token', 'is required')
  if (config.identityVerification === 'required') {
    requireSecret('identity', 'is required while identity verification is required')
  }
  if (config.edge === 'required') {
    requireSecret('edge', 'is required while the edge is required')
    if (config.clientAddressHeader === null) {
      report('AYUMI_CLIENT_ADDRESS_HEADER', 'missing', 'is required while the edge is required')
    }
  }

  if (config.envKind === 'production' && config.adminAllowedAddresses.length === 0) {
    report(
      'AYUMI_ADMIN_ALLOWED_ADDRESSES',
      'missing',
      'is required in an environment of the kind production; 0.0.0.0/0,::/0 allows every address',
    )
  }

  for (const name of ['master', ...ROTATING_SECRETS] as const) {
    const value = secrets[name]
    const problem = value === undefined ? null : secretProblem(name, value)
    if (problem !== null) report(SECRET_VARIABLES[name], problem, describeProblem(problem))
  }
  for (const name of PASSWORD_HASHES) {
    const value = secrets[name]
    if (value !== undefined && !isPasswordHash(value)) {
      report(SECRET_VARIABLES[name], 'malformed', 'is not a password hash in the stored format')
    }
  }
  singleSignOnViolations(config, secrets, report)
  if (config.bootstrapAdminEmail !== null) {
    requireSecret('bootstrapPasswordHash', 'is required with the address of the first owner')
  }
  if (config.recoveryOwnerEmail !== null) {
    requireSecret('recoveryPasswordHash', 'is required with the address of the owner to recover')
  }

  if (config.localRelaxations) return violations

  const requireHttps = (variable: string, origins: readonly string[]): void => {
    if (origins.some((origin) => !origin.startsWith('https://'))) {
      report(variable, 'insecure', 'must use https outside a local environment on a loopback address')
    }
  }
  requireHttps('AYUMI_PUBLIC_URL', [config.publicUrl])
  requireHttps('AYUMI_ALLOWED_ORIGINS', config.allowedOrigins)
  requireHttps('AYUMI_ASSET_ORIGINS', config.assetOrigins)
  if (config.oidc !== null) requireHttps('AYUMI_OIDC_ISSUER', [config.oidc.issuer])
  if (config.allowHttpLinks) {
    report(
      'AYUMI_ALLOW_HTTP_LINKS',
      'insecure',
      'may be true only in a local environment on a loopback address',
    )
  }
  if (config.storage.kind === 'memory') {
    report('AYUMI_STORAGE', 'insecure', 'may be memory only in a local environment on a loopback address')
  }
  if (config.storage.kind === 'sqlite' && config.cloud !== 'local') {
    report('AYUMI_STORAGE', 'insecure', 'may be sqlite only in a local environment')
  }
  if (config.objectStorage.kind === 'memory') {
    report(
      'AYUMI_OBJECT_STORAGE',
      'insecure',
      'may be memory only in a local environment on a loopback address',
    )
  }
  if (config.objectStorage.kind === 'directory' && config.cloud !== 'local') {
    report('AYUMI_OBJECT_STORAGE', 'insecure', 'may be directory only in a local environment')
  }
  return violations
}

export function environmentViolations(
  variables: EnvironmentVariables,
  secrets: (config: Config) => SecretValues,
): readonly ConfigViolation[] {
  const parsed = parseConfig(variables)
  if (!parsed.ok) return parsed.violations
  return startupViolations(parsed.config, secrets(parsed.config))
}

export function assertStartup(config: Config, secrets: SecretValues): void {
  const violations = startupViolations(config, secrets)
  if (violations.length > 0) throw new ConfigError(violations)
}
