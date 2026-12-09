import { createHash } from 'node:crypto'

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

function chunk(type: string, data: readonly number[]): number[] {
  return [...be32(data.length), ...Buffer.from(type, 'latin1'), ...data, 0, 0, 0, 0]
}

export interface TestPngOptions {
  readonly width?: number
  readonly height?: number
  readonly text?: string
  readonly seed?: number
}

export function testPng(options: TestPngOptions = {}): Uint8Array {
  const header = [...be32(options.width ?? 2), ...be32(options.height ?? 2), 8, 6, 0, 0, 0]
  const text =
    options.text === undefined
      ? []
      : chunk('tEXt', [...Buffer.from(`Comment\u0000${options.text}`, 'latin1')])
  const seed =
    options.seed === undefined
      ? []
      : chunk('tEXt', [...Buffer.from(`Seed\u0000${String(options.seed)}`, 'latin1')])
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk('IHDR', header),
    ...text,
    ...seed,
    ...chunk('IDAT', [0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01]),
    ...chunk('IEND', []),
  ])
}

export function testImageId(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

export function imageUpload(bytes: Uint8Array, name = 'Spring banner'): { name: string; data: string } {
  return { name, data: toBase64(bytes) }
}
