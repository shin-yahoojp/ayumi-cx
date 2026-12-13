import { describe, expect, it } from 'vitest'
import { SOURCE_ROOT, sourceFiles } from './scan.js'

const files = sourceFiles().map((file) => ({ path: file.path.slice(SOURCE_ROOT.length), text: file.text }))

function offenders(pattern: RegExp, where: (path: string) => boolean): string[] {
  return files.filter((file) => where(file.path) && pattern.test(file.text)).map((file) => file.path)
}

describe('structure of the source', () => {
  it('reads the time and random bytes through the ports only', () => {
    const pattern =
      /Date\.now\(|new Date\(\)|Math\.random\(|randomBytes\(|randomUUID\(|getRandomValues\(|performance\.now\(|process\.hrtime/u
    expect(offenders(pattern, () => true).sort()).toEqual([
      '/kernel/ports/clock.ts',
      '/kernel/ports/random.ts',
    ])
  })

  it('keeps the modules independent of each other', () => {
    for (const name of ['auth', 'campaigns', 'email', 'ingestion', 'insights']) {
      const others = ['auth', 'campaigns', 'email', 'ingestion', 'insights']
        .filter((other) => other !== name)
        .join('|')
      const pattern = new RegExp(`from '\\.\\./(?:${others})/`, 'u')
      expect([name, offenders(pattern, (path) => path.startsWith(`/modules/${name}/`))]).toEqual([name, []])
    }
  })

  it('lets no lower layer import a higher one', () => {
    expect(
      offenders(/from '(?:\.\.\/)+(?:modules|storage|drivers|entry|static)\//u, (path) =>
        path.startsWith('/kernel/'),
      ),
    ).toEqual([])
    expect(
      offenders(/from '(?:\.\.\/)+(?:modules|entry)\//u, (path) =>
        /^\/(?:storage|drivers|secrets|static)\//u.test(path),
      ),
    ).toEqual([])
    expect(offenders(/from '(?:\.\.\/)+entry\//u, (path) => !path.startsWith('/entry/'))).toEqual([])
  })

  it('reaches the object store through the port only, outside the composition', () => {
    expect(
      offenders(/from '(?:\.\.\/)+drivers\//u, (path) => /^\/(?:modules|static|storage)\//u.test(path)),
    ).toEqual([])
  })

  it('builds storage keys in storage/keys.ts only', () => {
    const pattern =
      /[`'](?:PROFILE|EVENT|CAMPAIGN|CAMPAIGN_CONTENT|OPERATOR|SESSION|AUDIT|THROTTLE|STAT|SEGMENT|APIKEY|PREVIEW|LIVE)#/u
    expect(offenders(pattern, (path) => path !== '/storage/keys.ts')).toEqual([])
  })

  it('never writes through console: log records go to standard output as JSON lines', () => {
    const pattern = /\bconsole\.(?:log|info|warn|error|debug|trace)\(/u
    expect(offenders(pattern, () => true)).toEqual([])
  })
})
