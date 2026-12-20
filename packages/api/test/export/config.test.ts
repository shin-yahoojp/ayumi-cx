import { describe, expect, it } from 'vitest'
import { SECRET_VARIABLES, parseConfig, parseExportWorkerConfig } from '../../src/kernel/config/index.js'
import type { ConfigViolation } from '../../src/kernel/config/index.js'
import { exportLocation } from '../../src/entry/export.js'
import { createTestEnvironment } from '../support/config.js'

const WORKER_BASE = {
  AYUMI_CLOUD: 'local',
  AYUMI_STORAGE: 'memory',
  AYUMI_EXPORT: 'on',
  AYUMI_EXPORT_STORAGE: 'memory',
}

function apiViolations(overrides: Record<string, string | undefined>): readonly ConfigViolation[] {
  const result = parseConfig(createTestEnvironment(overrides))
  return result.ok ? [] : result.violations
}

function workerViolations(variables: Record<string, string>): readonly ConfigViolation[] {
  const result = parseExportWorkerConfig(variables)
  return result.ok ? [] : result.violations
}

describe('export settings of the API (18.1, 18.2)', () => {
  it('is off by default and on with a retention of 30 days', () => {
    const off = parseConfig(createTestEnvironment())
    expect(off.ok && off.config.export).toBeNull()
    const on = parseConfig(createTestEnvironment({ AYUMI_EXPORT: 'on' }))
    expect(on.ok && on.config.export).toEqual({ retentionDays: 30 })
    const set = parseConfig(createTestEnvironment({ AYUMI_EXPORT: 'on', AYUMI_EXPORT_RETENTION_DAYS: '7' }))
    expect(set.ok && set.config.export).toEqual({ retentionDays: 7 })
  })

  it('refuses a retention while export is off and one longer than the event retention', () => {
    expect(apiViolations({ AYUMI_EXPORT_RETENTION_DAYS: '7' })).toEqual([
      expect.objectContaining({ variable: 'AYUMI_EXPORT_RETENTION_DAYS', problem: 'conflict' }),
    ])
    expect(
      apiViolations({
        AYUMI_EXPORT: 'on',
        AYUMI_EVENT_RETENTION_DAYS: '30',
        AYUMI_EXPORT_RETENTION_DAYS: '31',
      }),
    ).toEqual([expect.objectContaining({ variable: 'AYUMI_EXPORT_RETENTION_DAYS', problem: 'conflict' })])
    expect(
      apiViolations({
        AYUMI_EXPORT: 'on',
        AYUMI_EVENT_RETENTION_DAYS: '30',
        AYUMI_EXPORT_RETENTION_DAYS: '30',
      }),
    ).toEqual([])
    expect(apiViolations({ AYUMI_EXPORT: 'on', AYUMI_EVENT_RETENTION_DAYS: '20' })).toEqual([
      expect.objectContaining({ variable: 'AYUMI_EXPORT_RETENTION_DAYS', problem: 'conflict' }),
    ])
  })

  it.each([
    ['AYUMI_EXPORT', 'yes'],
    ['AYUMI_EXPORT_RETENTION_DAYS', '0'],
    ['AYUMI_EXPORT_RETENTION_DAYS', '3651'],
    ['AYUMI_EXPORT_RETENTION_DAYS', '07'],
  ])('refuses %s=%s', (variable, value) => {
    const violations = apiViolations({ AYUMI_EXPORT: 'on', [variable]: value })
    expect(violations).toEqual([expect.objectContaining({ variable, problem: 'malformed' })])
  })

  it('ignores the settings of the worker', () => {
    expect(
      apiViolations({
        AYUMI_EXPORT: 'on',
        AYUMI_EXPORT_READ_BYTES_PER_SECOND: '1',
        AYUMI_EXPORT_STORAGE: 'nowhere',
        AYUMI_EXPORT_S3_BUCKET: 'Not A Bucket',
      }),
    ).toEqual([])
  })
})

describe('settings of the export worker (18.2, SEC-87)', () => {
  it('reads its own variables and nothing else', () => {
    const result = parseExportWorkerConfig({
      ...WORKER_BASE,
      AYUMI_CLOUD: 'aws',
      AYUMI_REGION: 'ap-northeast-1',
      AYUMI_STORAGE: 'dynamodb',
      AYUMI_DYNAMODB_TABLE: 'ayumi-events',
      AYUMI_EXPORT_STORAGE: 's3',
      AYUMI_EXPORT_S3_BUCKET: 'ayumi-export-1',
      AYUMI_EXPORT_READ_BYTES_PER_SECOND: '8192',
      AYUMI_EVENT_RETENTION_DAYS: '90',
      AYUMI_LOG_LEVEL: 'warn',
      AYUMI_PUBLIC_URL: 'not read at all',
    })
    expect(result).toEqual({
      ok: true,
      config: {
        enabled: true,
        cloud: 'aws',
        region: 'ap-northeast-1',
        storage: { kind: 'dynamodb', table: 'ayumi-events' },
        exportStorage: { kind: 's3', bucket: 'ayumi-export-1' },
        readBytesPerSecond: 8192,
        eventRetentionDays: 90,
        logLevel: 'warn',
      },
    })
  })

  it('has defaults and is idle while export is off', () => {
    expect(parseExportWorkerConfig({ AYUMI_CLOUD: 'local', AYUMI_STORAGE: 'memory' })).toEqual({
      ok: true,
      config: {
        enabled: false,
        cloud: 'local',
        region: null,
        storage: { kind: 'memory' },
        exportStorage: null,
        readBytesPerSecond: 409_600,
        eventRetentionDays: 180,
        logLevel: 'info',
      },
    })
  })

  it.each(Object.values(SECRET_VARIABLES))('refuses the secret %s', (variable) => {
    expect(workerViolations({ ...WORKER_BASE, [variable]: 'x'.repeat(44) })).toEqual([
      expect.objectContaining({ variable, problem: 'conflict' }),
    ])
  })

  it('refuses an unknown AYUMI_ variable', () => {
    expect(workerViolations({ ...WORKER_BASE, AYUMI_EXPORT_EVERYTHING: 'on' })).toEqual([
      expect.objectContaining({ variable: 'AYUMI_EXPORT_EVERYTHING' }),
    ])
  })

  it.each([
    ['4095', false],
    ['4096', true],
    ['100000000', true],
    ['100000001', false],
    ['04096', false],
    ['1e6', false],
  ])('AYUMI_EXPORT_READ_BYTES_PER_SECOND=%s accepted: %s', (value, accepted) => {
    const violations = workerViolations({ ...WORKER_BASE, AYUMI_EXPORT_READ_BYTES_PER_SECOND: value })
    expect(violations.length === 0).toBe(accepted)
  })

  it('needs the store and its location while export is on', () => {
    expect(workerViolations({ ...WORKER_BASE, AYUMI_EXPORT_STORAGE: '' })).toEqual([
      expect.objectContaining({ variable: 'AYUMI_EXPORT_STORAGE' }),
    ])
    const { AYUMI_EXPORT_STORAGE: _unused, ...withoutStore } = WORKER_BASE
    expect(workerViolations(withoutStore)).toEqual([
      expect.objectContaining({ variable: 'AYUMI_EXPORT_STORAGE', problem: 'missing' }),
    ])
    for (const [kind, variable] of [
      ['directory', 'AYUMI_EXPORT_DIR'],
      ['s3', 'AYUMI_EXPORT_S3_BUCKET'],
      ['gcs', 'AYUMI_EXPORT_GCS_BUCKET'],
    ] as const) {
      expect(workerViolations({ ...WORKER_BASE, AYUMI_EXPORT_STORAGE: kind })).toEqual([
        expect.objectContaining({ variable, problem: 'missing' }),
      ])
    }
    expect(
      workerViolations({ ...WORKER_BASE, AYUMI_EXPORT_STORAGE: 'azure-blob' }).map((v) => v.variable),
    ).toEqual(['AYUMI_BLOB_ENDPOINT', 'AYUMI_EXPORT_BLOB_CONTAINER'])
  })

  it('refuses the local drivers outside the local topology', () => {
    const variables = { ...WORKER_BASE, AYUMI_CLOUD: 'gcp' }
    expect(workerViolations(variables)).toEqual([
      expect.objectContaining({ variable: 'AYUMI_STORAGE', problem: 'insecure' }),
      expect.objectContaining({ variable: 'AYUMI_EXPORT_STORAGE', problem: 'insecure' }),
    ])
    expect(
      workerViolations({
        ...variables,
        AYUMI_STORAGE: 'firestore',
        AYUMI_FIRESTORE_DATABASE: 'ayumi',
        AYUMI_EXPORT_STORAGE: 'directory',
        AYUMI_EXPORT_DIR: '/var/export',
      }),
    ).toEqual([expect.objectContaining({ variable: 'AYUMI_EXPORT_STORAGE', problem: 'insecure' })])
  })

  it('names the location as the status shows it', () => {
    expect(exportLocation({ kind: 's3', bucket: 'ayumi-export-1' })).toBe('s3://ayumi-export-1')
    expect(exportLocation({ kind: 'gcs', bucket: 'ayumi-export-1' })).toBe('gs://ayumi-export-1')
    expect(
      exportLocation({ kind: 'azure-blob', endpoint: 'https://acct.blob.example.com/', container: 'export' }),
    ).toBe('https://acct.blob.example.com/export')
    expect(exportLocation({ kind: 'directory', path: '/var/export' })).toBe('/var/export')
  })
})
