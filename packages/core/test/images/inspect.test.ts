import { describe, expect, it } from 'vitest'
import { concatBytes } from '../../src/conventions/bytes.js'
import { inspectImage } from '../../src/images/index.js'
import { MAX_IMAGE_BYTES } from '../../src/model/limits.js'
import { ascii, gif, jpeg, jpegSegment, png, pngChunk, riffChunk, vp8, vp8l, vp8x, webp } from './builders.js'

describe('inspectImage: accepted files', () => {
  it.each([
    ['png', png({ width: 3, height: 5 }), 3, 5],
    ['jpeg', jpeg({ width: 7, height: 4 }), 7, 4],
    ['gif', gif({ width: 6, height: 2 }), 6, 2],
    ['webp', webp([vp8l(9, 8)]), 9, 8],
  ] as const)('reads the type and size of a minimal %s file', (type, bytes, width, height) => {
    expect(inspectImage(bytes)).toEqual({ ok: true, type, width, height })
  })

  it('takes the size of a lossy WebP from its frame header and that of an extended WebP from its canvas', () => {
    expect(inspectImage(webp([vp8(10, 12)]))).toEqual({ ok: true, type: 'webp', width: 10, height: 12 })
    expect(inspectImage(webp([vp8x(40, 30), vp8l(2, 2)]))).toEqual({
      ok: true,
      type: 'webp',
      width: 40,
      height: 30,
    })
  })

  it('walks a progressive JPEG and the stuffed and restart bytes of its scan data', () => {
    expect(inspectImage(jpeg({ frameMarker: 0xc2 }))).toMatchObject({ ok: true, type: 'jpeg' })
    expect(inspectImage(jpeg({ frameMarker: 0xc1 }))).toMatchObject({ ok: true, type: 'jpeg' })
  })

  it('does not refuse what follows the first scan of a JPEG file', () => {
    const second = jpeg({ width: 1, height: 1 })
    expect(
      inspectImage(jpeg({ afterScan: concatBytes(Uint8Array.from([0xff, 0xd9]), second) })),
    ).toMatchObject({ ok: true })
    expect(inspectImage(jpeg({ afterScan: ascii('<html><script>') }))).toMatchObject({ ok: true })
  })

  it('accepts a file of exactly 2 MiB and refuses one byte more before reading it', () => {
    const base = png()
    const filler = pngChunk('tEXt', new Uint8Array(MAX_IMAGE_BYTES - base.length - 12).fill(0x41))
    const exact = png({ chunks: [filler] })
    expect(exact.length).toBe(MAX_IMAGE_BYTES)
    expect(inspectImage(exact)).toMatchObject({ ok: true })
    const over = png({ chunks: [pngChunk('tEXt', new Uint8Array(MAX_IMAGE_BYTES - base.length - 11))] })
    expect(inspectImage(over)).toEqual({ ok: false, problem: 'too_large' })
  })
})

describe('inspectImage: unsupported files', () => {
  it.each([
    ['an empty file', new Uint8Array(0)],
    ['one byte', Uint8Array.from([0x89])],
    ['an SVG file', ascii('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>')],
    ['an HTML file', ascii('<!doctype html><html></html>')],
    ['an AVIF file', concatBytes(Uint8Array.from([0, 0, 0, 0x20]), ascii('ftypavif'), new Uint8Array(20))],
    [
      'a RIFF file that is not WebP',
      concatBytes(ascii('RIFF'), new Uint8Array(4), ascii('WAVE'), new Uint8Array(8)),
    ],
    ['a truncated signature', Uint8Array.from([0x89, 0x50, 0x4e, 0x47])],
  ])('refuses %s as unsupported', (_name, bytes) => {
    expect(inspectImage(bytes)).toEqual({ ok: false, problem: 'unsupported_type' })
  })
})

describe('inspectImage: malformed files', () => {
  const html = ascii('<html><script>alert(1)</script></html>')

  it.each([
    ['PNG cut short', png().subarray(0, 40)],
    [
      'PNG whose chunk claims more than the file',
      concatBytes(png().subarray(0, 33), pngChunk('IDAT', new Uint8Array(4)).subarray(0, 6)),
    ],
    ['PNG with data after IEND', png({ trailing: html })],
    [
      'PNG whose first chunk is not IHDR',
      concatBytes(png().subarray(0, 8), pngChunk('tEXt', ascii('a\0b')), png().subarray(8)),
    ],
    ['PNG followed by an HTML document', concatBytes(png(), html)],
    ['JPEG cut short', jpeg().subarray(0, 20)],
    ['JPEG that does not end with FF D9', concatBytes(jpeg(), Uint8Array.from([0]))],
    [
      'JPEG without a frame header',
      concatBytes(
        Uint8Array.from([0xff, 0xd8]),
        jpegSegment(0xda, new Uint8Array(6)),
        Uint8Array.from([0xff, 0xd9]),
      ),
    ],
    ['JPEG with an unsupported frame type', jpeg({ frameMarker: 0xc3 })],
    [
      'JPEG whose segment claims more than the file',
      concatBytes(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xf0]), Uint8Array.from([0xff, 0xd9])),
    ],
    [
      'JPEG with two frame headers',
      jpeg({ segments: [jpegSegment(0xc0, Uint8Array.from([8, 0, 1, 0, 1, 1]))] }),
    ],
    ['GIF without a trailer', gif().subarray(0, gif().length - 1)],
    ['GIF with data after the trailer', gif({ trailing: html })],
    ['GIF without an image', concatBytes(gif().subarray(0, 19), Uint8Array.from([0x3b]))],
    ['GIF with an unknown block', concatBytes(gif().subarray(0, 19), Uint8Array.from([0x99, 0x3b]))],
    ['WebP whose declared length is longer than the file', webp([vp8l(2, 2)], 2)],
    ['WebP with data after its declared length', concatBytes(webp(), html)],
    ['WebP without a bitstream', webp([riffChunk('XMP ', ascii('x'))])],
    ['WebP with a broken lossless header', webp([riffChunk('VP8L', Uint8Array.from([0x00, 1, 2, 3, 4]))])],
  ])('refuses %s', (_name, bytes) => {
    expect(inspectImage(bytes)).toEqual({ ok: false, problem: 'malformed' })
  })

  it.each([
    ['PNG', png({ width: 0 })],
    ['JPEG', jpeg({ height: 0 })],
    ['GIF', gif({ width: 0 })],
    ['GIF frame', gif({ frames: [[0, 2]] })],
  ])('refuses a %s with a side of 0', (_name, bytes) => {
    expect(inspectImage(bytes)).toEqual({ ok: false, problem: 'malformed' })
  })
})

describe('inspectImage: pixel limits', () => {
  it.each([
    ['PNG wider than 4,096 pixels', png({ width: 4097, height: 1 })],
    ['JPEG taller than 4,096 pixels', jpeg({ width: 1, height: 4097 })],
    ['WebP over 8,388,608 pixels', webp([vp8x(4096, 2049)])],
    ['GIF with a frame larger than its screen', gif({ width: 2, height: 2, frames: [[4097, 1]] })],
    ['PNG claiming 4,294,967,295 pixels per side', png({ width: 0xffffffff, height: 0xffffffff })],
  ])('refuses a %s', (_name, bytes) => {
    expect(inspectImage(bytes)).toEqual({ ok: false, problem: 'dimensions' })
  })

  it('accepts exactly 4,096 pixels per side and exactly 8,388,608 pixels', () => {
    expect(inspectImage(png({ width: 4096, height: 2048 }))).toMatchObject({
      ok: true,
      width: 4096,
      height: 2048,
    })
    expect(inspectImage(webp([vp8x(2048, 4096)]))).toMatchObject({ ok: true })
    expect(inspectImage(webp([vp8x(4096, 2049)]))).toEqual({ ok: false, problem: 'dimensions' })
  })
})

describe('inspectImage: robustness', () => {
  function random(seed: number): () => number {
    let state = seed
    return () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
      return state / 2_147_483_648
    }
  }

  it('never throws and finishes for random bytes behind every signature', () => {
    const next = random(7)
    const prefixes = [
      png().subarray(0, 8),
      Uint8Array.from([0xff, 0xd8, 0xff]),
      ascii('GIF89a'),
      webp().subarray(0, 12),
    ]
    for (let round = 0; round < 400; round += 1) {
      const length = Math.floor(next() * 600)
      const tail = Uint8Array.from({ length }, () => Math.floor(next() * 256))
      const prefix = prefixes[round % prefixes.length] ?? new Uint8Array(0)
      const result = inspectImage(concatBytes(prefix, tail))
      expect(result.ok || typeof result.problem === 'string').toBe(true)
    }
  })

  it('never throws for valid files with single bytes changed or cut at every length', () => {
    const files = [
      png({ chunks: [pngChunk('iTXt', ascii('XML\0\0\0\0\0x'))] }),
      jpeg(),
      gif(),
      webp([vp8x(4, 4), vp8l(4, 4)]),
    ]
    for (const file of files) {
      for (let cut = 0; cut <= file.length; cut += 1) inspectImage(file.subarray(0, cut))
      for (let index = 0; index < file.length; index += 1) {
        const changed = Uint8Array.from(file)
        changed[index] = 0xff - (changed[index] ?? 0)
        expect(() => inspectImage(changed)).not.toThrow()
      }
    }
  })

  it('handles extreme declared lengths without reading past the file', () => {
    const huge = concatBytes(png().subarray(0, 33), Uint8Array.from([0x7f, 0xff, 0xff, 0xff]), ascii('IDAT'))
    expect(inspectImage(huge)).toEqual({ ok: false, problem: 'malformed' })
    const riff = concatBytes(
      ascii('RIFF'),
      Uint8Array.from([0xff, 0xff, 0xff, 0xff]),
      ascii('WEBP'),
      new Uint8Array(8),
    )
    expect(inspectImage(riff)).toEqual({ ok: false, problem: 'malformed' })
  })
})
