import {
  AwsClient,
  BaseExternalAccountClient,
  Compute,
  GoogleAuth,
  IdentityPoolClient,
  UserRefreshClient,
} from 'google-auth-library'
import type { PushConfig } from '../kernel/config/config.js'
import { GoogleAccessError } from '../kernel/ports/google-access.js'
import type { GoogleAccessTokens } from '../kernel/ports/google-access.js'

export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/cloud-platform'
const AWS_TOKEN_TYPE = 'urn:ietf:params:aws:token-type:aws4_request'
const JWT_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:jwt'

interface TokenClient {
  getAccessToken(): Promise<{ token?: string | null }>
}

export interface GoogleAccessOptions {
  readonly push: PushConfig
  readonly local: boolean
  readonly environment: Readonly<Record<string, string | undefined>>
}

function variable(environment: GoogleAccessOptions['environment'], name: string): string {
  const value = environment[name]
  if (value === undefined || value === '') throw new GoogleAccessError('unavailable')
  return value
}

function federation(push: PushConfig, subjectTokenType: string): Record<string, unknown> {
  const audience = push.wifAudience
  if (audience === null) throw new GoogleAccessError('unavailable')
  const iam = new URL(push.iamOrigin).origin
  return {
    type: 'external_account',
    audience,
    subject_token_type: subjectTokenType,
    token_url: `${new URL(push.stsOrigin).origin}/v1/token`,
    scopes: [GOOGLE_SCOPE],
    ...(push.wifServiceAccount === null
      ? {}
      : {
          service_account_impersonation_url: `${iam}/v1/projects/-/serviceAccounts/${push.wifServiceAccount}:generateAccessToken`,
        }),
  }
}

function awsClient(options: GoogleAccessOptions): TokenClient {
  const env = options.environment
  return new AwsClient({
    ...federation(options.push, AWS_TOKEN_TYPE),
    subject_token_type: AWS_TOKEN_TYPE,
    audience: options.push.wifAudience ?? '',
    aws_security_credentials_supplier: {
      getAwsRegion: () => Promise.resolve(variable(env, 'AWS_REGION')),
      getAwsSecurityCredentials: () =>
        Promise.resolve({
          accessKeyId: variable(env, 'AWS_ACCESS_KEY_ID'),
          secretAccessKey: variable(env, 'AWS_SECRET_ACCESS_KEY'),
          ...(env.AWS_SESSION_TOKEN === undefined ? {} : { token: env.AWS_SESSION_TOKEN }),
        }),
    },
  })
}

async function azureClient(options: GoogleAccessOptions): Promise<TokenClient> {
  const audience = options.push.azureTokenAudience
  if (audience === null) throw new GoogleAccessError('unavailable')
  const { ManagedIdentityCredential } = await import('@azure/identity')
  const clientId = options.environment.AZURE_CLIENT_ID
  const credential =
    clientId === undefined || clientId === ''
      ? new ManagedIdentityCredential()
      : new ManagedIdentityCredential({ clientId })
  return new IdentityPoolClient({
    ...federation(options.push, JWT_TOKEN_TYPE),
    subject_token_type: JWT_TOKEN_TYPE,
    audience: options.push.wifAudience ?? '',
    subject_token_supplier: {
      getSubjectToken: async () => {
        const issued = await credential.getToken(`${audience}/.default`)
        return issued.token
      },
    },
  })
}

// SEC-83: on a developer machine only a person's own sign-in or a federated configuration is accepted, never a key.
async function localClient(): Promise<TokenClient> {
  const client = await new GoogleAuth({ scopes: [GOOGLE_SCOPE] }).getClient()
  if (client instanceof UserRefreshClient || client instanceof BaseExternalAccountClient) return client
  throw new GoogleAccessError('key_file')
}

function createClient(options: GoogleAccessOptions): Promise<TokenClient> {
  if (options.environment.GOOGLE_APPLICATION_CREDENTIALS !== undefined) {
    return Promise.reject(new GoogleAccessError('key_file'))
  }
  if (options.push.credentials === 'aws') return Promise.resolve(awsClient(options))
  if (options.push.credentials === 'azure') return azureClient(options)
  if (options.local) return localClient()
  return Promise.resolve(new Compute({ scopes: [GOOGLE_SCOPE] }))
}

export function createGoogleAccessTokens(options: GoogleAccessOptions): GoogleAccessTokens {
  let client: Promise<TokenClient> | null = null
  return {
    async token() {
      client ??= createClient(options)
      let issued: { token?: string | null }
      try {
        issued = await (await client).getAccessToken()
      } catch (error) {
        client = null
        if (error instanceof GoogleAccessError) throw error
        throw new GoogleAccessError('refused')
      }
      if (typeof issued.token !== 'string' || issued.token.length === 0)
        throw new GoogleAccessError('refused')
      return issued.token
    },
    invalidate() {
      client = null
    },
  }
}
