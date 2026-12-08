import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const CLIENT_BODY = `(function(){${'var a=1;'.repeat(400)}})();`

export function writeStaticTree(directory: string): void {
  mkdirSync(join(directory, 'admin', 'assets'), { recursive: true })
  writeFileSync(join(directory, 'admin', 'index.html'), '<!doctype html><title>Console</title>')
  writeFileSync(join(directory, 'admin', 'assets', 'index-Ab12Cd.js'), 'console.log(1)')
  writeFileSync(join(directory, 'admin', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  writeFileSync(join(directory, 'ayumi-1.2.0.js'), CLIENT_BODY)
  writeFileSync(join(directory, 'ayumi.js'), CLIENT_BODY)
  writeFileSync(join(directory, 'ayumi.debug.js'), 'debug()')
  writeFileSync(
    join(directory, 'ayumi-manifest.json'),
    JSON.stringify({
      current: '1.2.0',
      files: {
        '1.2.0': { file: 'ayumi-1.2.0.js', integrity: `sha384-${'A'.repeat(64)}`, bytes: 10, gzipBytes: 10 },
      },
    }),
  )
  writeFileSync(join(directory, '.env'), 'AYUMI_MASTER_SECRET=nothing')
  writeFileSync(join(directory, 'tool.exe'), 'binary')
  writeFileSync(join(directory, 'admin', 'index.html.map'), '{}')
}
