import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { STATIC_DIR } from './api-process.js'

export const PAGE_STYLE =
  'h1 { color: rgb(10, 80, 30); font-size: 32px; margin: 16px; } #shop-shelf { height: 3000px; }'
export const TEA_PATH = '/tea'

interface ManifestEntry {
  readonly file: string
  readonly integrity: string
}

interface Manifest {
  readonly current: string
  readonly files: Readonly<Record<string, ManifestEntry>>
}

export interface TestSite {
  readonly origin: string
  attach(api: { readonly origin: string; readonly clientKey: string }): Promise<void>
  stop(): Promise<void>
}

export async function currentRelease(): Promise<ManifestEntry> {
  const manifest = JSON.parse(await readFile(`${STATIC_DIR}ayumi-manifest.json`, 'utf8')) as Manifest
  const entry = manifest.files[manifest.current]
  if (entry === undefined) throw new Error('the web client manifest names no current release')
  return entry
}

function sha256(text: string): string {
  return `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`
}

function stubScript(apiOrigin: string, clientKey: string): string {
  const options = JSON.stringify({ endpoint: apiOrigin, clientKey })
  return `window.ayumi = window.ayumi || function () { (ayumi.q = ayumi.q || []).push(arguments) }
ayumi('init', ${options})`
}

function renderPage(apiOrigin: string, clientKey: string, release: ManifestEntry): Page {
  const stub = stubScript(apiOrigin, clientKey)
  const policy = [
    "default-src 'none'",
    `script-src ${apiOrigin} ${sha256(stub)}`,
    `connect-src ${apiOrigin}`,
    `img-src ${apiOrigin} data:`,
    `style-src ${sha256(PAGE_STYLE)}`,
    "base-uri 'none'",
    "form-action 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types ayumi',
  ].join('; ')
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Tea shop</title>
<style>${PAGE_STYLE}</style>
<script>${stub}</script>
<script async src="${apiOrigin}/${release.file}" integrity="${release.integrity}" crossorigin="anonymous"></script>
</head>
<body>
<h1 id="shop-title">Tea shop</h1>
<p id="shop-text">Fresh leaves every week.</p>
<div id="shop-shelf"></div>
</body>
</html>`
  return { body, policy }
}

interface Page {
  readonly body: string
  readonly policy: string
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port)
    })
  })
}

export async function startTestSite(): Promise<TestSite> {
  let pages: ReadonlyMap<string, Page> = new Map()
  const server = createServer((request, response) => {
    const page = request.method === 'GET' ? pages.get(request.url ?? '') : undefined
    if (page === undefined) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found')
      return
    }
    response
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': page.policy,
        'Cache-Control': 'no-store',
      })
      .end(page.body)
  })
  const port = await listen(server)
  return {
    origin: `http://localhost:${String(port)}`,
    attach: async (api) => {
      const shopPage = renderPage(api.origin, api.clientKey, await currentRelease())
      pages = new Map([
        ['/', shopPage],
        [TEA_PATH, shopPage],
      ])
    },
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => {
          resolve()
        })
      }),
  }
}
