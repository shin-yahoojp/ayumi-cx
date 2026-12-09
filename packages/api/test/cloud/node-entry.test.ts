import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { compose } from '../../src/compose.js'
import { describeStartupFailure } from '../../src/entry/startup.js'
import { startLocalPushTimer, startServer } from '../../src/entry/node.js'
import { ConfigError } from '../../src/kernel/config/config.js'
import { StaticFilesError } from '../../src/static/index.js'
import { createTestEnvironment, testSecret } from '../support/config.js'
import { CLIENT_BODY, writeStaticTree } from './static-tree.js'

let directory: string
const lines: string[] = []
const logSink = { write: (line: string) => lines.push(line) }

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'ayumi-node-entry-'))
  writeStaticTree(directory)
})

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

describe('node entry point', () => {
  it('listens on an ephemeral port, serves the API and the static files, and stops', async () => {
    const running = await startServer({
      variables: createTestEnvironment({ PORT: '0', AYUMI_STATIC_DIR: directory }),
      logSink,
    })
    try {
      expect(running.port).toBeGreaterThan(0)
      const missing = await fetch(`${running.origin}/v1/not-a-route`)
      expect(missing.status).toBe(404)
      expect(missing.headers.get('x-request-id')).toMatch(/^req_/)
      expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('not_found')
      const client = await fetch(`${running.origin}/ayumi.js`)
      expect(client.status).toBe(200)
      expect(await client.text()).toBe(CLIENT_BODY)
      const consoleRedirect = await fetch(`${running.origin}/admin`, { redirect: 'manual' })
      expect(consoleRedirect.status).toBe(308)
      const consolePage = await fetch(`${running.origin}/admin/`)
      expect(consolePage.headers.get('x-frame-options')).toBe('DENY')
      const unknown = await fetch(`${running.origin}/etc/passwd`)
      expect(unknown.status).toBe(404)
      expect(unknown.headers.get('content-type')).toContain('application/json')
    } finally {
      await running.close()
    }
    await expect(fetch(`${running.origin}/v1/not-a-route`)).rejects.toThrow()
    const listening = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.event === 'listening')
    expect(listening).toMatchObject({ port: running.port, staticFiles: 8 })
    expect(lines.join('\n')).not.toContain(testSecret(1))
  })

  it('runs the push tick on an in-process timer only in the local cloud with push configured', async () => {
    const variables = createTestEnvironment({
      PORT: '0',
      AYUMI_PUSH_FCM_PROJECT_ID: 'example-push',
      AYUMI_PUSH_CREDENTIALS: 'gcp',
      AYUMI_PUSH_TICK_MINUTES: '2',
    })
    const composition = await compose({ variables, logSink })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const stopTimer = startLocalPushTimer(composition, variables)
      const push = composition.deps.repositories.push
      vi.advanceTimersByTime(60_000)
      expect((await push.dueList(Date.now(), 11)).heartbeat).toBeNull()
      vi.advanceTimersByTime(60_000)
      await vi.waitFor(async () => {
        expect((await push.dueList(Date.now(), 11)).heartbeat).not.toBeNull()
      })
      stopTimer()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
      await composition.close()
    }
    const off = await compose({ variables: createTestEnvironment({ PORT: '0' }), logSink })
    try {
      startLocalPushTimer(off, variables)()
    } finally {
      await off.close()
    }
  })

  it('serves no static file without AYUMI_STATIC_DIR', async () => {
    const running = await startServer({ variables: createTestEnvironment({ PORT: '0' }), logSink })
    try {
      expect((await fetch(`${running.origin}/ayumi.js`)).status).toBe(404)
    } finally {
      await running.close()
    }
  })

  it('refuses to start with an invalid configuration and lists every problem without values', async () => {
    const error = await startServer({
      variables: createTestEnvironment({
        AYUMI_ENV: undefined,
        AYUMI_MASTER_SECRET: 'c2hvcnQ=',
        AYUMI_UNKNOWN: 'x',
      }),
      logSink,
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ConfigError)
    const text = describeStartupFailure(error)
    expect(text).toContain('The Ayumi API did not start.')
    expect(text).toContain('- AYUMI_ENV:')
    expect(text).toContain('- AYUMI_UNKNOWN:')
    expect(text).not.toContain('c2hvcnQ=')
  })

  it('refuses to start when the static directory cannot be read', async () => {
    const error = await startServer({
      variables: createTestEnvironment({
        PORT: '0',
        AYUMI_STATIC_DIR: join(directory, 'missing'),
        AYUMI_WEB_MANIFEST: join(directory, 'ayumi-manifest.json'),
      }),
      logSink,
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(StaticFilesError)
    expect(describeStartupFailure(error)).toContain('- AYUMI_STATIC_DIR: the static directory cannot be read')
  })

  it('serves uploaded images from the object directory next to the API and the static files', async () => {
    const objects = join(directory, 'objects')
    const running = await startServer({
      variables: createTestEnvironment({
        PORT: '0',
        AYUMI_STATIC_DIR: directory,
        AYUMI_OBJECT_STORAGE: 'directory',
        AYUMI_OBJECT_DIR: objects,
      }),
      logSink,
    })
    try {
      const id = 'd'.repeat(64)
      const store = running.composition.deps.objectStore
      await store?.put(`images/${id}.png`, Uint8Array.from([7, 8]), {
        contentType: 'image/png',
        cacheControl: 'public, max-age=31536000, s-maxage=86400, immutable',
        contentDisposition: `attachment; filename="${id}.png"`,
      })
      const image = await fetch(`${running.origin}/images/${id}.png`)
      expect([image.status, image.headers.get('content-type')]).toEqual([200, 'image/png'])
      expect(new Uint8Array(await image.arrayBuffer())).toEqual(Uint8Array.from([7, 8]))
      const missing = await fetch(`${running.origin}/images/${'e'.repeat(64)}.png`)
      expect([missing.status, missing.headers.get('cache-control')]).toEqual([404, 'no-store'])
      expect((await fetch(`${running.origin}/ayumi.js`)).status).toBe(200)
      expect((await fetch(`${running.origin}/v1/not-a-route`)).status).toBe(404)
    } finally {
      await running.close()
    }
  })

  it('refuses to start with a malformed object storage setting', async () => {
    const error = await startServer({
      variables: createTestEnvironment({ PORT: '0', AYUMI_OBJECT_STORAGE: 'directory' }),
      logSink,
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ConfigError)
    expect(describeStartupFailure(error)).toContain('- AYUMI_OBJECT_DIR:')
  })

  it('describes an unexpected failure by its class only', () => {
    expect(describeStartupFailure(new TypeError('secret detail'))).not.toContain('secret detail')
  })
})
