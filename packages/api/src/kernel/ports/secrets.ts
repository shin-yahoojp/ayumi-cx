export const SECRET_NAMES = [
  'master',
  'token',
  'identity',
  'edge',
  'bootstrapPasswordHash',
  'recoveryPasswordHash',
  'oidcClientSecret',
] as const

export type SecretName = (typeof SECRET_NAMES)[number]

export type SecretValues = Readonly<Partial<Record<SecretName, string>>>

export interface SecretSource {
  readonly provider: string
  read(): Promise<SecretValues>
}
