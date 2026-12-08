import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const self = 'scripts/check-source-rules.mjs'

const RESERVED_NAME_DIGESTS = new Set([
  'c3d35dbcf61092d8ecd3490e',
  '45cd2fb5a170129204e68c2d',
  '71826e1d5493a15394344710',
  '5568a1045d67a2337fde34fa',
  '1c66841b27886355ae5cc919',
  '7d25c82784320a912f84d192',
  '6c51a29724410569cd66bb47',
  '72d4dd7669667e9a8939c557',
  '82c825401ec3b52968fbadc0',
  '8ac5899015be2b4ecb720f63',
  'b8636af4459a404724ecd8fa',
  'e25a0408c8e3d20f7a21f4c4',
  'a2d2ce979efb493c36afe9cf',
  '3ccbd9105a45d8fcd4a0101c',
  '91b6da07adf530f8a9710301',
  '31c1484c3f7c2f139b6b14d7',
  '85b41f824e35b3bb27986840',
  '489afacfb3109196fcbf1686',
  '67e5a3025bc013d09e3a1e66',
  '7fb35d4777487797615cfa7c',
  '96fa20c5c60d815dc56707af',
  '4fea05be302d325b69a315f0',
  'c47b618e17c75f06e90df082',
  'a3c08e445d72eedb0dfc5cd0',
  '1d38ca537bfa4cd210ccc7b7',
  'ee9021c84f33366bde80b75e',
  '28150ba048ad09aece397eb2',
  '33d491827dcc4ae97eec094b',
  'cce68b57d9fdb364ff8d8b00',
  'ef3dfd0f0e4ac3a31f885217',
  'ab02e5a9fb466b27dd3bc50b',
  '7b90513ec776f0d142a6a532',
  '031ac995a40ff061cf0585e1',
  '2ab871c9fd15d13fa3f4552b',
  '99c36e772e8425f2275b1d0c',
  'abc3eb95cc4f130dd9df4a89',
  '56463ce19d5f88e452ca31f3',
  '32685593a8c5807ecf485bf5',
  '58f78b11f0ce4b7c5b7a91e6',
  '56ffd8dfe53379d68bf858a6',
  '1947b720d105fc1b69a0f928',
  'e473f24d4325d51a933cc181',
  'c98956a71f1e305894061f75',
  'bcded20cd2bd71b8a6ed7ebc',
  'c4be5d93ff7761367f84d56b',
  '0fe9a70dbe802f28d458e752',
  '919d5565e8be724ac6193e49',
  '9051a9a112545d61a4abc125',
  '80600b165a8c6ca6c27c3d96',
  'a6b6c3f7a6719b8ed39140d0',
  '836685e39903dc69c58fbe96',
  'd8fb9338bae9c6b5c101430b',
  '63d8597a6ef0b70b705cd8fb',
  '5271aed9b7dc617189a8e319',
  '1207aca0d7cf260da478476a',
  '9fb5a4b4dc4767a5d6a7dd02',
])

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.swift',
  '.kt',
  '.kts',
  '.dart',
  '.tf',
  '.sh',
  '.css',
  '.html',
  '.yml',
  '.yaml',
])
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.jar',
  '.zip',
  '.gz',
  '.pdf',
])
const SKIPPED_FILES = new Set(['pnpm-lock.yaml'])
const PRICING_FILES = new Set(['README.md', 'README.ja.md'])
const TEST_PATH = /(^|\/)(test|tests|Tests|e2e|fixtures)\/|\.test\.[a-z]+$|_test\.dart$|Tests?\.(swift|kt)$/

const COMPARISON_PHRASES = [
  /\balternative to\b/i,
  /\binspired by\b/i,
  /\bclone of\b/i,
  /\bdrop-in replacement\b/i,
  /の代替(として|品|製品|サービス|ツール)/,
  /を模倣/,
]
const UNFINISHED_MARKERS = [
  /\b(TODO|FIXME|XXX|HACK)\b/,
  /\bnot implemented\b/i,
  /^\s*(\/\/|#|\/\*+)\s*(\.\.\.|…)\s*(\*\/)?\s*$/m,
]
const TEST_DOUBLE_WORD = /mock/i
const PRICING_PATTERNS = [
  /[¥￥]\s?[0-9]/,
  /[0-9０-９][0-9０-９,，]*\s?(万|千)?円/,
  /\b(USD|JPY|EUR)\b/,
  /\$\s?[0-9][0-9,.]*\s*(\/|per\s)\s*(month|mo|year|yr|user|seat)\b/i,
]

function listFiles() {
  const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return output.split('\0').filter((path) => path.length > 0)
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 24)
}

function lineOf(text, index) {
  let line = 1
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1
  }
  return line
}

function findReservedNames(text) {
  const hits = []
  const pattern = /[A-Za-z0-9]+/g
  let previous = ''
  let previousEnd = -1
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const token = match[0].toLowerCase()
    if (RESERVED_NAME_DIGESTS.has(digest(token))) hits.push(match.index)
    const gap = text.slice(previousEnd, match.index)
    if (
      previous !== '' &&
      /^[\s._-]{1,3}$/.test(gap) &&
      RESERVED_NAME_DIGESTS.has(digest(`${previous} ${token}`))
    ) {
      hits.push(match.index)
    }
    previous = token
    previousEnd = match.index + match[0].length
  }
  return hits
}

function firstMatch(text, patterns) {
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match !== null) return match.index
  }
  return -1
}

const problems = []
function report(path, text, index, rule) {
  problems.push(`${path}:${lineOf(text, index)}  ${rule}`)
}

for (const path of listFiles()) {
  const extension = extname(path).toLowerCase()
  if (SKIPPED_FILES.has(path) || BINARY_EXTENSIONS.has(extension) || path.endsWith('.lock.hcl')) continue
  const info = await stat(join(root, path)).catch(() => null)
  if (info === null || !info.isFile() || info.size > 2 * 1024 * 1024) continue
  const text = await readFile(join(root, path), 'utf8')

  for (const index of findReservedNames(text))
    report(path, text, index, 'name of an existing product or vendor identifier')

  if (path !== self) {
    const comparison = firstMatch(text, COMPARISON_PHRASES)
    if (comparison !== -1) report(path, text, comparison, 'comparison with another product')
    if (!PRICING_FILES.has(path)) {
      const pricing = firstMatch(text, PRICING_PATTERNS)
      if (pricing !== -1) report(path, text, pricing, 'money amount outside the README files')
    }
  }

  if (SOURCE_EXTENSIONS.has(extension) && path !== self) {
    const marker = firstMatch(text, UNFINISHED_MARKERS)
    if (marker !== -1) report(path, text, marker, 'unfinished marker or elided code')
    if (!TEST_PATH.test(path)) {
      const double = TEST_DOUBLE_WORD.exec(text)
      if (double !== null) report(path, text, double.index, 'test double outside test code')
    }
  }
}

if (problems.length > 0) {
  process.stderr.write(`check-source-rules: ${problems.length} problem(s)\n${problems.join('\n')}\n`)
  process.exit(1)
}
process.stdout.write('check-source-rules: ok\n')
