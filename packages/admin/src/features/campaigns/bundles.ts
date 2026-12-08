import { exportRequestSchema, importBundleSchema, type ImportBundle } from '@ayumi-cx/core'
import { isApiError, type ApiClient } from '../../api/index.js'

export const MAX_BUNDLE_BYTES = 4 * 1024 * 1024
const MAX_EXPORT_ROUNDS = 100

export type BundleReadResult =
  { ok: true; bundle: ImportBundle } | { ok: false; reason: 'too_large' | 'invalid_json' | 'invalid_bundle' }

export async function readBundleFile(file: Blob): Promise<BundleReadResult> {
  if (file.size > MAX_BUNDLE_BYTES) return { ok: false, reason: 'too_large' }
  const text = await file.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'invalid_json' }
  }
  const bundle = importBundleSchema.safeParse(parsed)
  return bundle.success ? { ok: true, bundle: bundle.data } : { ok: false, reason: 'invalid_bundle' }
}

function fittingCount(error: unknown): number | null {
  if (!isApiError(error, 'limit_exceeded')) return null
  const detail = error.details.find((item) => item.path === 'campaignIds')
  if (!detail || !/^\d{1,3}$/.test(detail.message)) return null
  return Number(detail.message)
}

export async function exportInBundles(
  client: ApiClient,
  campaignIds: readonly string[],
  signal?: AbortSignal,
): Promise<ImportBundle[]> {
  const bundles: ImportBundle[] = []
  let remaining = [...campaignIds]
  for (let round = 0; remaining.length > 0 && round < MAX_EXPORT_ROUNDS; round += 1) {
    try {
      bundles.push(await postExport(client, remaining, signal))
      remaining = []
    } catch (error) {
      const fit = fittingCount(error)
      if (fit === null || fit < 1 || fit >= remaining.length) throw error
      bundles.push(await postExport(client, remaining.slice(0, fit), signal))
      remaining = remaining.slice(fit)
    }
  }
  return bundles
}

function postExport(
  client: ApiClient,
  campaignIds: readonly string[],
  signal?: AbortSignal,
): Promise<ImportBundle> {
  return client.post('/export', { campaignIds }, importBundleSchema, {
    bodySchema: exportRequestSchema,
    ...(signal ? { signal } : {}),
  })
}

export function downloadJson(fileName: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 0)
}

export function bundleFileName(day: string, index: number, total: number): string {
  return total > 1 ? `ayumi-campaigns-${day}-${index + 1}-of-${total}.json` : `ayumi-campaigns-${day}.json`
}
