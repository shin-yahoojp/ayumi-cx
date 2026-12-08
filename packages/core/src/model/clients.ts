import { z } from 'zod'
import { CLIENT_VERSION_PATTERN, clientVersionSchema } from './events.js'
import { clientKeySchema } from './ids.js'
import { INTEGRITY_PATTERN } from './limits.js'
import { safeRecord } from './maps.js'
import { httpUrlSchema } from './values.js'

export const MAX_WEB_RELEASES = 1000

export const integritySchema = z.string().regex(INTEGRITY_PATTERN)

export const webClientReleaseSchema = z.strictObject({
  file: z.string().min(1).max(80),
  integrity: integritySchema,
  bytes: z.int().min(1),
  gzipBytes: z.int().min(1),
})
export type WebClientRelease = z.infer<typeof webClientReleaseSchema>

function namesItsVersion(files: Record<string, WebClientRelease>): boolean {
  return Object.entries(files).every(([version, release]) => release.file === `ayumi-${version}.js`)
}

export const webClientManifestSchema = z
  .strictObject({
    current: clientVersionSchema,
    files: safeRecord(webClientReleaseSchema, {
      keyPattern: CLIENT_VERSION_PATTERN,
      maxKeys: MAX_WEB_RELEASES,
    }),
  })
  .refine((manifest) => namesItsVersion(manifest.files), {
    error: 'the file of a release is named ayumi-<version>.js',
    path: ['files'],
  })
  .refine((manifest) => Object.hasOwn(manifest.files, manifest.current), {
    error: 'the current version is one of the recorded releases',
    path: ['current'],
  })
export type WebClientManifest = z.infer<typeof webClientManifestSchema>

export const installationSnippetOptionsSchema = z.strictObject({
  endpoint: httpUrlSchema,
  clientKeys: z.strictObject({
    web: clientKeySchema.optional(),
    ios: clientKeySchema.optional(),
    android: clientKeySchema.optional(),
  }),
  webClient: z.strictObject({ url: httpUrlSchema, integrity: integritySchema }).optional(),
})
export type InstallationSnippetOptions = z.infer<typeof installationSnippetOptionsSchema>

export const installationSnippetSchema = z.strictObject({
  fileName: z.string().min(1).max(128),
  language: z.enum(['html', 'swift', 'kotlin', 'dart']),
  code: z.string().min(1).max(65_536),
})
export type InstallationSnippet = z.infer<typeof installationSnippetSchema>
