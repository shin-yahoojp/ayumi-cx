import { base64Encode, constantTimeEqual } from '@ayumi-cx/core'
import { fetchStaticFile, type StaticFetch } from '../../api/index.js'

export const MAX_WEB_CLIENT_BYTES = 4 * 1024 * 1024

export type IntegrityResult =
  | { status: 'match'; actual: string }
  | { status: 'mismatch'; actual: string }
  | { status: 'cross_origin' }
  | { status: 'unavailable'; httpStatus: number | null }
  | { status: 'too_large' }

export type FetchFile = StaticFetch

export async function sha384Integrity(bytes: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-384', bytes)
  return `sha384-${base64Encode(new Uint8Array(digest))}`
}

export async function checkWebClientIntegrity(
  webClient: { url: string; integrity: string },
  environment: { origin: string; fetchFile?: FetchFile; signal?: AbortSignal },
): Promise<IntegrityResult> {
  const file = await fetchStaticFile(webClient.url, {
    origin: environment.origin,
    maxBytes: MAX_WEB_CLIENT_BYTES,
    ...(environment.fetchFile ? { fetch: environment.fetchFile } : {}),
    ...(environment.signal ? { signal: environment.signal } : {}),
  })
  if (file.status !== 'ok') return file
  const actual = await sha384Integrity(file.bytes)
  return constantTimeEqual(actual, webClient.integrity)
    ? { status: 'match', actual }
    : { status: 'mismatch', actual }
}
