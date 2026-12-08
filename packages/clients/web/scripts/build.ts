import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bundle, clientVersion, declarations, distDir, recordRelease, releasesDir } from './bundle.ts'

const version = clientVersion()
const release = bundle({ kind: 'release' })

mkdirSync(distDir, { recursive: true })
writeFileSync(join(distDir, 'ayumi.js'), release)
writeFileSync(join(distDir, 'ayumi.debug.js'), bundle({ kind: 'debug' }))
writeFileSync(join(distDir, 'ayumi.mjs'), bundle({ kind: 'module' }))
writeFileSync(join(distDir, 'ayumi.d.mts'), declarations())

try {
  const entry = recordRelease(releasesDir, version, release)
  process.stdout.write(
    `@ayumi-cx/web ${version}: ${String(entry.bytes)} bytes, ${String(entry.gzipBytes)} bytes gzip (${entry.integrity})\n`,
  )
} catch (error) {
  process.stderr.write(`@ayumi-cx/web build: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
