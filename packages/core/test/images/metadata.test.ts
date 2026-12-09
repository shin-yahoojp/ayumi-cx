import { describe, expect, it } from 'vitest'
import { concatBytes } from '../../src/conventions/bytes.js'
import { inspectImage } from '../../src/images/index.js'
import {
  ascii,
  exifBlock,
  exifSegment,
  gif,
  gifApplication,
  jpeg,
  jpegSegment,
  png,
  pngChunk,
  riffChunk,
  vp8l,
  vp8x,
  webp,
} from './builders.js'

const XMP_WITH_POSITION = ascii('<x:xmpmeta><rdf:Description exif:GPSLatitude="35,40.5N"/></x:xmpmeta>')
const XMP_WITH_LONGITUDE = ascii('<x:xmpmeta><exif:GPSLongitude>139,45E</exif:GPSLongitude></x:xmpmeta>')
const XMP_WITH_PLACE = ascii(
  '<x:xmpmeta><photo:City>Sample Town</photo:City><photo:Country>Nowhere</photo:Country></x:xmpmeta>',
)

function itxt(keyword: string, compressed: boolean, text: Uint8Array): Uint8Array {
  return pngChunk(
    'iTXt',
    concatBytes(ascii(keyword), Uint8Array.from([0, compressed ? 1 : 0, 0, 0, 0]), text),
  )
}

describe('inspectImage: GPS fields are refused', () => {
  it.each([
    ['JPEG Exif with the GPS pointer', jpeg({ segments: [exifSegment({ gps: true })] })],
    ['JPEG Exif in a second APP1 segment', jpeg({ segments: [exifSegment(), exifSegment({ gps: true })] })],
    ['JPEG XMP with GPSLatitude', jpeg({ segments: [jpegSegment(0xe1, XMP_WITH_POSITION)] })],
    ['JPEG XMP with GPSLongitude', jpeg({ segments: [jpegSegment(0xe1, XMP_WITH_LONGITUDE)] })],
    ['PNG eXIf with the GPS pointer', png({ chunks: [pngChunk('eXIf', exifBlock({ gps: true }))] })],
    [
      'PNG tEXt with GPSLatitude',
      png({ chunks: [pngChunk('tEXt', concatBytes(ascii('XML\0'), XMP_WITH_POSITION))] }),
    ],
    [
      'PNG uncompressed iTXt with GPSLongitude',
      png({ chunks: [itxt('XML:com.example.xmp', false, XMP_WITH_LONGITUDE)] }),
    ],
    [
      'WebP EXIF with the GPS pointer',
      webp([vp8x(2, 2), riffChunk('EXIF', exifBlock({ gps: true })), vp8l(2, 2)]),
    ],
    [
      'WebP EXIF with the Exif prefix and the GPS pointer',
      webp([
        vp8x(2, 2),
        riffChunk('EXIF', concatBytes(ascii('Exif\0\0'), exifBlock({ gps: true }))),
        vp8l(2, 2),
      ]),
    ],
    ['WebP XMP with GPSLatitude', webp([vp8x(2, 2), vp8l(2, 2), riffChunk('XMP ', XMP_WITH_POSITION)])],
    [
      'GIF application extension with GPSLatitude',
      gif({ blocks: [gifApplication('XMP DataXMP', XMP_WITH_POSITION.subarray(0, 200))] }),
    ],
  ])('refuses %s', (_name, bytes) => {
    expect(inspectImage(bytes)).toEqual({ ok: false, problem: 'location' })
  })

  it('finds a GPS name in a GIF application extension even across sub-block boundaries', () => {
    const text = concatBytes(new Uint8Array(250).fill(0x20), ascii('GPSLatitude'))
    const split = concatBytes(
      Uint8Array.from([0x21, 0xff, 11]),
      ascii('XMP DataXMP'),
      Uint8Array.from([255]),
      text.subarray(0, 255),
      Uint8Array.from([text.length - 255]),
      text.subarray(255),
      Uint8Array.from([0]),
    )
    expect(inspectImage(gif({ blocks: [split] }))).toEqual({ ok: false, problem: 'location' })
  })
})

describe('inspectImage: what is not refused', () => {
  it.each([
    ['JPEG Exif without GPS', jpeg({ segments: [exifSegment()] })],
    [
      'JPEG Exif with a second directory (an embedded thumbnail)',
      jpeg({ segments: [exifSegment({ nextDirectory: true })] }),
    ],
    [
      'JPEG APP13 segment',
      jpeg({ segments: [jpegSegment(0xed, ascii('Photoshop 3.0\0 8BIM City Country'))] }),
    ],
    ['JPEG XMP with place names only', jpeg({ segments: [jpegSegment(0xe1, XMP_WITH_PLACE)] })],
    ['JPEG with GPS text after the first scan', jpeg({ afterScan: XMP_WITH_POSITION })],
    ['PNG eXIf without GPS', png({ chunks: [pngChunk('eXIf', exifBlock())] })],
    ['PNG text without GPS names', png({ chunks: [pngChunk('tEXt', ascii('Software\0Example Paint 3'))] })],
    ['PNG compressed iTXt', png({ chunks: [itxt('XML:com.example.xmp', true, XMP_WITH_POSITION)] })],
    [
      'PNG zTXt',
      png({ chunks: [pngChunk('zTXt', concatBytes(ascii('Raw profile\0\0'), XMP_WITH_POSITION))] }),
    ],
    ['WebP XMP with place names only', webp([vp8x(2, 2), vp8l(2, 2), riffChunk('XMP ', XMP_WITH_PLACE)])],
    [
      'GIF application extension without GPS names',
      gif({ blocks: [gifApplication('NETSCAPE2.0', Uint8Array.from([1, 0, 0]))] }),
    ],
  ])('accepts %s', (_name, bytes) => {
    expect(inspectImage(bytes)).toMatchObject({ ok: true })
  })

  it('compares the GPS names case-sensitively', () => {
    const lower = jpeg({ segments: [jpegSegment(0xe1, ascii('gpslatitude gpsLongitude'))] })
    expect(inspectImage(lower)).toMatchObject({ ok: true })
  })
})

describe('inspectImage: Exif that cannot be read', () => {
  it.each([
    [
      'JPEG Exif without a byte-order mark',
      jpeg({ segments: [jpegSegment(0xe1, concatBytes(ascii('Exif\0\0'), ascii('XX*\0')))] }),
    ],
    [
      'JPEG Exif whose directory claims more entries than it holds',
      jpeg({ segments: [exifSegment({ entries: 40 })] }),
    ],
    [
      'PNG eXIf whose directory lies outside the block',
      png({ chunks: [pngChunk('eXIf', Uint8Array.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0x10, 0]))] }),
    ],
    [
      'WebP EXIF that is cut short',
      webp([vp8x(2, 2), riffChunk('EXIF', exifBlock().subarray(0, 9)), vp8l(2, 2)]),
    ],
  ])('refuses %s as malformed', (_name, bytes) => {
    expect(inspectImage(bytes)).toEqual({ ok: false, problem: 'malformed' })
  })

  it('reports a GPS pointer before a broken later block as malformed, not as accepted', () => {
    const bytes = jpeg({ segments: [exifSegment({ gps: true }), exifSegment({ entries: 9 })] })
    expect(inspectImage(bytes)).toEqual({ ok: false, problem: 'malformed' })
  })
})
