import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const URL_PATTERN = /https?:\/\/[^\s"'`)<>\\]+/g
const INERT_JS_HOSTS = new Set([
  'www.w3.org',
  'json-schema.org',
  'react.dev',
  'reactrouter.com',
  'localhost',
  'ayumi.invalid',
  'example.com',
])

let outDir = ''
let html = ''
let scripts: string[] = []
let styles: string[] = []
let assetNames: string[] = []
let jsAssetNames: string[] = []

async function listFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true })
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
}

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'ayumi-admin-build-'))
  const previousEnvironment = process.env['NODE_ENV']
  process.env['NODE_ENV'] = 'production'
  try {
    await build({
      root: packageRoot,
      mode: 'production',
      configFile: join(packageRoot, 'vite.config.ts'),
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    })
  } finally {
    process.env['NODE_ENV'] = previousEnvironment
  }
  const files = await listFiles(outDir)
  html = await readFile(join(outDir, 'index.html'), 'utf8')
  const jsFiles = files.filter((file) => file.endsWith('.js'))
  scripts = await Promise.all(jsFiles.map((file) => readFile(file, 'utf8')))
  jsAssetNames = jsFiles.map((file) => file.slice(outDir.length + 1))
  styles = await Promise.all(
    files.filter((file) => file.endsWith('.css')).map((file) => readFile(file, 'utf8')),
  )
  assetNames = files
    .filter((file) => file.includes(join(outDir, 'assets')))
    .map((file) => file.slice(outDir.length + 1))
}, 60_000)

afterAll(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true })
})

describe('build output', () => {
  it('serves every asset under /admin/ with a content hash', () => {
    expect(assetNames.length).toBeGreaterThanOrEqual(2)
    for (const name of assetNames)
      expect(name).toMatch(/^assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(js|css)$/)
    const references = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1])
    expect(references.length).toBeGreaterThanOrEqual(2)
    for (const reference of references) expect(reference).toMatch(/^\/admin\/assets\//)
  })

  it('resolves every chunk that a script imports or preloads under /admin/assets/', () => {
    const available = new Set(assetNames.map((name) => name.slice('assets/'.length)))
    const referenced = new Set<string>()
    const patterns = [
      /\bfrom\s*["'`]\.\/([A-Za-z0-9_.-]+\.(?:js|css))["'`]/g,
      /\bimport\s*\(\s*["'`]\.\/([A-Za-z0-9_.-]+\.(?:js|css))["'`]\s*\)/g,
      /\bimport\s*["'`]\.\/([A-Za-z0-9_.-]+\.(?:js|css))["'`]/g,
      /["'`]assets\/([A-Za-z0-9_.-]+\.(?:js|css))["'`]/g,
    ]
    for (const script of scripts)
      for (const pattern of patterns)
        for (const match of script.matchAll(pattern)) if (match[1]) referenced.add(match[1])
    expect(referenced.size).toBeGreaterThan(5)
    for (const name of referenced) expect(available, name).toContain(name)
  })

  it('loads the campaign editor, its language modes and the sanitizer only on the editor route', () => {
    const [entry] = [...html.matchAll(/<script\b[^>]*\bsrc="\/admin\/assets\/([^"]+)"/g)].map(
      (match) => match[1],
    )
    const entryIndex = assetNames.indexOf(`assets/${entry ?? ''}`)
    expect(entryIndex).toBeGreaterThanOrEqual(0)
    const entryScript = scripts[jsAssetNames.indexOf(`assets/${entry ?? ''}`)] ?? ''
    expect(entryScript.length).toBeGreaterThan(0)
    expect(entryScript).not.toMatch(/@codemirror|EditorView\.theme|cm-content/)
    expect(entryScript).not.toMatch(/parse5|ayumi\.invalid/)
    expect(jsAssetNames.some((name) => /campaign-editor-/.test(name))).toBe(true)
  })

  it('loads the invitation flow only when an invitation link is opened, not with the first screen', () => {
    const [entry] = [...html.matchAll(/<script\b[^>]*\bsrc="\/admin\/assets\/([^"]+)"/g)].map(
      (match) => match[1],
    )
    const entryScript = scripts[jsAssetNames.indexOf(`assets/${entry ?? ''}`)] ?? ''
    expect(entryScript.length).toBeGreaterThan(0)
    expect(jsAssetNames.some((name) => /^assets\/redeem-[A-Za-z0-9_-]{8}\.js$/.test(name))).toBe(true)
    expect(entryScript).not.toContain('/auth/token/redeem')
  })

  it('applies the remembered theme with a classic script in the head, before the body is drawn', () => {
    const early = /<script src="\/admin\/(assets\/theme-[A-Za-z0-9_-]{8}\.js)"><\/script>\s*<\/head>/.exec(
      html,
    )
    expect(early).not.toBeNull()
    const script = scripts[jsAssetNames.indexOf(early?.[1] ?? '')] ?? ''
    expect(script).toContain("'ayumi.admin.theme'")
    expect(script).not.toMatch(/\bimport\b|\bexport\b/)
  })

  it('has no inline script, no event-handler attribute and no style attribute in the page', () => {
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(scriptTags.length).toBeGreaterThan(0)
    for (const [, attributes, body] of scriptTags) {
      expect(attributes).toMatch(/\bsrc="/)
      expect(body?.trim()).toBe('')
    }
    expect(html).not.toMatch(/\son[a-z]+=/i)
    expect(html).not.toMatch(/\sstyle=/i)
    expect(html).not.toMatch(/<style\b/i)
  })

  it('refers to no other origin from the page or the stylesheets', () => {
    expect(html.match(URL_PATTERN)).toBeNull()
    for (const css of styles) {
      const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
      expect(withoutComments.match(URL_PATTERN)).toBeNull()
      expect(withoutComments).not.toMatch(/@import/)
    }
  })

  it('loads nothing from another origin in the scripts', () => {
    const hosts = new Set<string>()
    for (const script of scripts) {
      for (const match of script.matchAll(URL_PATTERN)) {
        if (match[0].includes('${') || match[0].endsWith('.dtd')) continue
        hosts.add(URL.canParse(match[0]) ? new URL(match[0]).hostname : match[0])
      }
    }
    expect([...hosts].filter((host) => !INERT_JS_HOSTS.has(host))).toEqual([])
    for (const script of scripts) {
      expect(script).not.toMatch(/\beval\(/)
      expect(script).not.toMatch(/new Function\(/)
      expect(script).not.toMatch(/\bimportScripts\(/)
      expect(script).not.toMatch(/import\(\s*["'`]https?:/)
    }
  })
})

describe('source rules for the console policy', () => {
  it('never sets inline style attributes, which the policy forbids', async () => {
    const files = (await listFiles(join(packageRoot, 'src'))).filter((file) => /\.(ts|tsx)$/.test(file))
    for (const file of files) {
      const text = await readFile(file, 'utf8')
      expect(text, file).not.toMatch(/\bstyle=\{/)
      expect(text, file).not.toMatch(/dangerouslySetInnerHTML/)
    }
  })
})
