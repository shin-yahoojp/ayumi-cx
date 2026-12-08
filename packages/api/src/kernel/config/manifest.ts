import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { webClientManifestSchema } from '@ayumi-cx/core'
import type { WebClientManifest } from '@ayumi-cx/core'
import { ConfigError, WEB_MANIFEST_FILE } from './config.js'
import type { Config } from './config.js'

export const MAX_MANIFEST_BYTES = 1_048_576

function manifestError(message: string): ConfigError {
  return new ConfigError([{ variable: 'AYUMI_WEB_MANIFEST', problem: 'malformed', message }])
}

export function parseWebManifest(text: string): WebClientManifest {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw manifestError('names a file that is not JSON')
  }
  const result = webClientManifestSchema.safeParse(json)
  if (!result.success) throw manifestError('names a file that is not a release manifest of the web client')
  return result.data
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function missingManifest(config: Config, path: string): ConfigError {
  const derived = config.staticDir !== null && path === join(config.staticDir, WEB_MANIFEST_FILE)
  return new ConfigError([
    derived
      ? {
          variable: 'AYUMI_STATIC_DIR',
          problem: 'missing',
          message: `names a directory without ${WEB_MANIFEST_FILE}, the release manifest of the web client`,
        }
      : { variable: 'AYUMI_WEB_MANIFEST', problem: 'missing', message: 'names a file that does not exist' },
  ])
}

export async function loadWebManifest(config: Config): Promise<WebClientManifest | null> {
  const path = config.webManifestPath
  if (path === null) return null
  let text: string
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES)
      throw manifestError('names a file that cannot be used')
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof ConfigError) throw error
    if (isMissingFile(error)) throw missingManifest(config, path)
    throw manifestError('names a file that cannot be read')
  }
  return parseWebManifest(text)
}
