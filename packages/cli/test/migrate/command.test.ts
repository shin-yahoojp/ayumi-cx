import { describe, expect, it } from 'vitest'
import { runInit } from '../../src/init/command.js'
import { runCli } from '../../src/io/run.js'
import { runMigrate } from '../../src/migrate/command.js'
import { localArgs } from '../support/run.js'
import { migrate, outFile, outJson, ROOT, sourceArgs, sourceSnapshot, withFixtures } from './support.js'

type Candidate = {
  kind: string
  file: string
  line: number
  status: string
  reason?: string
  legacyName: string | null
}

describe('migrate without a selection', () => {
  it('reports the candidates and converts nothing', async () => {
    const io = withFixtures()
    const before = sourceSnapshot(io)
    const code = await migrate(io, ['--non-interactive', '--dry-run', ...sourceArgs()])
    expect(code).toBe(0)
    expect(sourceSnapshot(io)).toBe(before)
    expect(io.fs.writes).toBe(0)
    expect(io.fs.entries.has(`${ROOT}/ayumi-migration`)).toBe(false)
    const output = io.output()
    expect(output).toContain('[ ] calls pulse')
    expect(output).toContain('[ ] calls Telemetry.shared')
    expect(output).toContain('[ ] calls Insight.get()')
    expect(output).toContain('[ ] calls counter')
    expect(output).toContain('[ ] calls beacon')
    expect(output).toContain('[ ] tags tags.example.com')
    expect(output).toContain('No candidate group is selected')
  })
})

describe('migrate --all --yes', () => {
  it('writes the catalogue, loggers, patches and report and leaves the sources alone', async () => {
    const io = withFixtures()
    const before = sourceSnapshot(io)
    const code = await migrate(io, ['--non-interactive', '--all', '--yes', ...sourceArgs()])
    expect(io.stderr.join('\n')).not.toContain('Stopped')
    expect(code).toBe(0)
    expect(sourceSnapshot(io)).toBe(before)
    const events = outJson(io, 'events.json').events as {
      name: string
      legacyName: string
      properties: { key: string; legacyKey: string; types: string[]; optional: boolean; flags: string[] }[]
      occurrences: { file: string; line: number }[]
    }[]
    const signedUp = events.find((event) => event.legacyName === 'Signed Up')
    expect(signedUp?.name).toBe('Signed_Up')
    expect(signedUp?.properties).toEqual([
      { key: 'plan', legacyKey: 'plan', types: ['string'], optional: false, flags: [] },
      { key: 'seats', legacyKey: 'seats', types: ['number'], optional: true, flags: [] },
      { key: 'trial', legacyKey: 'trial', types: ['boolean'], optional: true, flags: [] },
    ])
    expect(signedUp?.occurrences.map((occurrence) => occurrence.line)).toEqual([4, 5])
    const search = events.find((event) => event.legacyName === 'search:submitted')
    expect(search?.properties.map((property) => [property.key, property.legacyKey, property.flags])).toEqual([
      ['query_length', 'query length', ['not_literal']],
      ['source', 'source', []],
    ])
    for (const path of [
      'loggers/web/ayumi-events.ts',
      'loggers/ios/AyumiEvents.swift',
      'loggers/android/AyumiEvents.kt',
      'loggers/flutter/ayumi_events.dart',
      'import.json',
      'report.md',
      'report.json',
    ]) {
      expect(() => outFile(io, path)).not.toThrow()
    }
    const report = outJson(io, 'report.json')
    const candidates = report.candidates as Candidate[]
    expect(
      candidates.find((candidate) => candidate.legacyName === null && candidate.kind === 'event')?.reason,
    ).toBe('dynamic_name')
    expect(report.patches).toHaveLength(8)
  })
})

describe('identity calls and verification', () => {
  const PROOF_NEEDED =
    'Each setUser call needs an identity proof created by your backend unless identity verification is unverified.'
  const NO_PROOF = 'setUser calls need no identity proof because identity verification is unverified.'

  it('says that converted setUser calls need an identity proof by default', async () => {
    const io = withFixtures({}, ['swift-app'])
    expect(await migrate(io, ['--non-interactive', '--yes', '--all', '--source', 'swift-app'])).toBe(0)
    const steps = outJson(io, 'report.json').nextSteps as string[]
    expect(steps).toContain(PROOF_NEEDED)
    expect(steps).not.toContain(NO_PROOF)
    expect(outFile(io, 'report.md')).toContain(PROOF_NEEDED)
  })

  it('says that no proof is needed when the environment is unverified', async () => {
    const io = withFixtures({}, ['swift-app'])
    const initArgs = [...localArgs('dev'), '--identity-verification', 'unverified']
    expect(await runCli(['init', ...initArgs], io, { init: runInit })).toBe(0)
    expect(
      await migrate(io, ['--non-interactive', '--yes', '--all', '--env', 'dev', '--source', 'swift-app']),
    ).toBe(0)
    const steps = outJson(io, 'report.json').nextSteps as string[]
    expect(steps).toContain(NO_PROOF)
    expect(steps).not.toContain(PROOF_NEEDED)
  })
})

describe('commands', () => {
  it('refuses an unknown command with exit code 2', async () => {
    const io = withFixtures({}, [])
    expect(await runCli(['deploy'], io, { init: runInit, migrate: runMigrate })).toBe(2)
    expect(io.stderr.join('\n')).toContain('Unknown command: deploy')
    expect(await runCli([], io, { init: runInit, migrate: runMigrate })).toBe(2)
  })
})
