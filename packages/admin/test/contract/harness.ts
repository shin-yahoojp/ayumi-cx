import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startServer, type RunningServer } from '@ayumi-cx/api/server'
import { hashPassword } from '@ayumi-cx/core/node'
import { ADMIN_API_BASE, createApiClient, reauthenticate, type ApiClient } from '../../src/api/index.js'

export const PUBLIC_ORIGIN = 'http://localhost:8787'
export const SITE_ORIGIN = 'https://shop.example.com'
export const WEB_CLIENT_KEY = 'ck_web_0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a'
export const OWNER_EMAIL = 'olivia.owner@example.com'
export const OWNER_PASSWORD = 'harbor-lantern-violet-71'

const MANIFEST = {
  current: '1.2.0',
  files: {
    '1.2.0': {
      file: 'ayumi-1.2.0.js',
      integrity: `sha384-${Buffer.alloc(48, 7).toString('base64')}`,
      bytes: 9100,
      gzipBytes: 4100,
    },
  },
}

function secret(): string {
  return randomBytes(32).toString('base64')
}

export interface ContractServer {
  readonly origin: string
  readonly logs: string[]
  close(): Promise<void>
}

export async function startContractServer(
  extra: Readonly<Record<string, string>> = {},
): Promise<ContractServer> {
  const directory = await mkdtemp(join(tmpdir(), 'ayumi-admin-contract-'))
  const manifestPath = join(directory, 'ayumi-manifest.json')
  await writeFile(manifestPath, JSON.stringify(MANIFEST))
  const logs: string[] = []
  let running: RunningServer
  try {
    running = await startServer({
      variables: {
        PORT: '0',
        AYUMI_HOST: '127.0.0.1',
        AYUMI_ENV: 'contract',
        AYUMI_ENV_KIND: 'development',
        AYUMI_CLOUD: 'local',
        AYUMI_PUBLIC_URL: PUBLIC_ORIGIN,
        AYUMI_STORAGE: 'memory',
        AYUMI_EDGE: 'none',
        AYUMI_CLIENT_KEY_WEB: WEB_CLIENT_KEY,
        AYUMI_ALLOWED_ORIGINS: SITE_ORIGIN,
        AYUMI_MASTER_SECRET: secret(),
        AYUMI_TOKEN_SECRET: secret(),
        AYUMI_IDENTITY_SECRET: secret(),
        AYUMI_BOOTSTRAP_ADMIN_EMAIL: OWNER_EMAIL,
        AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH: await hashPassword(OWNER_PASSWORD),
        AYUMI_WEB_MANIFEST: manifestPath,
        ...extra,
      },
      logSink: { write: (line) => logs.push(line) },
    })
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  return {
    origin: running.origin,
    logs,
    close: async () => {
      await running.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

export interface BrowserLike {
  readonly fetch: typeof fetch
  readonly requests: { method: string; path: string; headers: Headers }[]
  cookieNames(): string[]
}

// Plays the part of the browser: same-origin cookies and the Origin header on every non-GET request.
export function createBrowser(server: ContractServer): BrowserLike {
  const jar = new Map<string, string>()
  const requests: BrowserLike['requests'] = []
  const browserFetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input, server.origin)
    const headers = new Headers(init.headers)
    const method = (init.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') headers.set('Origin', PUBLIC_ORIGIN)
    if (jar.size > 0) headers.set('Cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '))
    requests.push({ method, path: url.pathname + url.search, headers })
    const response = await fetch(url, {
      method,
      headers,
      redirect: 'error',
      ...(init.body === undefined || init.body === null ? {} : { body: init.body }),
      ...(init.signal ? { signal: init.signal } : {}),
    })
    for (const line of response.headers.getSetCookie()) {
      const [pair = ''] = line.split(';')
      const separator = pair.indexOf('=')
      const name = pair.slice(0, separator).trim()
      const value = pair.slice(separator + 1).trim()
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(line) || value === '') jar.delete(name)
      else jar.set(name, value)
    }
    return response
  }
  return { fetch: browserFetch, requests, cookieNames: () => [...jar.keys()] }
}

export interface ConsoleClient {
  readonly client: ApiClient
  readonly browser: BrowserLike
  setCsrfToken(token: string | null): void
  setReauthCode(code: () => Promise<string | undefined>): void
  readonly reauthPrompts: { count: number }
}

export function createConsoleClient(server: ContractServer, password: string): ConsoleClient {
  const browser = createBrowser(server)
  let csrfToken: string | null = null
  let reauthCode: () => Promise<string | undefined> = () => Promise.resolve(undefined)
  const reauthPrompts = { count: 0 }
  const client: ApiClient = createApiClient({
    baseUrl: ADMIN_API_BASE,
    fetch: browser.fetch,
    getCsrfToken: () => csrfToken,
    requestReauth: async () => {
      reauthPrompts.count += 1
      const code = await reauthCode()
      await reauthenticate(client, code === undefined ? { password } : { password, code })
      return true
    },
  })
  return {
    client,
    browser,
    reauthPrompts,
    setCsrfToken: (token) => {
      csrfToken = token
    },
    setReauthCode: (code) => {
      reauthCode = code
    },
  }
}
