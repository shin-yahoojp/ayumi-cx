import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { parseWebManifest, setupFile } from '../../src/init/render.js'
import { readRealAsset } from '../support/memory-io.js'

const SCRIPT = fileURLToPath(new URL('../../scripts/native-fixtures.mjs', import.meta.url))
const run = promisify(execFile)

describe('scripts/native-fixtures.mjs', () => {
  it('writes the setup file that init generates for each client', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ayumi-fixtures-'))
    try {
      await run(process.execPath, [SCRIPT, directory])
      const release = parseWebManifest(await readRealAsset('web/manifest.json'))
      const suffix = '0123456789abcdef0123456789abcdef'
      const keys = { web: `ck_web_${suffix}`, ios: `ck_ios_${suffix}`, android: `ck_android_${suffix}` }
      for (const client of ['web', 'ios', 'android', 'flutter'] as const) {
        const expected = setupFile(client, 'https://ayumi.example.com', keys, release)
        const written = await readFile(join(directory, client, expected.fileName), 'utf8')
        expect(written, client).toBe(expected.code)
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('refuses to run without an output directory', async () => {
    await expect(run(process.execPath, [SCRIPT])).rejects.toMatchObject({ code: 2 })
  })
})
