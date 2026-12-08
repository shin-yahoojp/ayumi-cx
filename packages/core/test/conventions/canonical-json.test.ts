import { describe, expect, it } from 'vitest'
import { ConventionError, canonicalJson, hexEncode, utf8Encode } from '../../src/conventions/index.js'

const units = (...codes: number[]): string => String.fromCharCode(...codes)
const rfcString = `€$${units(0x0f, 0x0a)}A'B${units(0x22, 0x5c, 0x5c, 0x22)}/`

describe('canonicalJson', () => {
  it('reproduces the object example of RFC 8785 section 3.2.3', () => {
    const value = {
      numbers: [333333333.3333333, 1e30, 4.5, 2e-3, 0.000000000000000000000000001],
      string: rfcString,
      literals: [null, true, false],
    }
    expect(canonicalJson(value)).toBe(
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
    )
  })

  it('produces the UTF-8 bytes listed in RFC 8785 section 3.2.4', () => {
    const value = {
      numbers: [333333333.3333333, 1e30, 4.5, 2e-3, 0.000000000000000000000000001],
      string: rfcString,
      literals: [null, true, false],
    }
    const expected = [
      '7b226c69746572616c73223a5b6e756c6c2c747275652c66616c73655d2c226e',
      '756d62657273223a5b3333333333333333332e333333333333332c31652b3330',
      '2c342e352c302e3030322c31652d32375d2c22737472696e67223a22e282ac24',
      '5c75303030665c6e4127425c225c5c5c5c5c222f227d',
    ].join('')
    expect(hexEncode(utf8Encode(canonicalJson(value)))).toBe(expected)
  })

  it('sorts property names by UTF-16 code units (RFC 8785 section 3.2.3)', () => {
    const value = {
      '€': 'Euro Sign',
      '\r': 'Carriage Return',
      דּ: 'Hebrew Letter Dalet With Dagesh',
      '1': 'One',
      '😀': 'Emoji: Grinning Face',
      '\u0080': 'Control',
      ö: 'Latin Small Letter O With Diaeresis',
    }
    expect(canonicalJson(value)).toBe(
      '{"\\r":"Carriage Return","1":"One","\u0080":"Control","ö":"Latin Small Letter O With Diaeresis","€":"Euro Sign","😀":"Emoji: Grinning Face","דּ":"Hebrew Letter Dalet With Dagesh"}',
    )
  })

  it.each([
    [0, '0'],
    [-0, '0'],
    [5e-324, '5e-324'],
    [-5e-324, '-5e-324'],
    [1.7976931348623157e308, '1.7976931348623157e+308'],
    [9007199254740992, '9007199254740992'],
    [-9007199254740992, '-9007199254740992'],
    [295147905179352830000, '295147905179352830000'],
    [1e21, '1e+21'],
    [9.999999999999997e22, '9.999999999999997e+22'],
    [1e23, '1e+23'],
    [0.000001, '0.000001'],
    [1e-7, '1e-7'],
    [333333333.3333333, '333333333.3333333'],
    [1424953923781206.25, '1424953923781206.2'],
  ])('serializes the number %d as %s (RFC 8785 appendix B)', (input, expected) => {
    expect(canonicalJson(input)).toBe(expected)
  })

  it('escapes control characters the way ECMAScript does and nothing else', () => {
    expect(canonicalJson('\u0000\u0008\u0009\u000a\u000c\u000d\u001f\u007f<>& ')).toBe(
      '"\\u0000\\b\\t\\n\\f\\r\\u001f\u007f<>& "',
    )
  })

  it('omits undefined properties and is independent of insertion order', () => {
    expect(canonicalJson({ b: 1, a: undefined, c: { z: [], y: {} } })).toBe('{"b":1,"c":{"y":{},"z":[]}}')
    expect(canonicalJson({ b: 2, a: 1 })).toBe(canonicalJson({ a: 1, b: 2 }))
  })

  it('accepts objects without a prototype', () => {
    const value = Object.assign(Object.create(null) as Record<string, unknown>, { k: 'v' })
    expect(canonicalJson(value)).toBe('{"k":"v"}')
  })

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['undefined', undefined],
    ['a function', () => 1],
    ['a symbol', Symbol('s')],
    ['a bigint', 1n],
    ['a Date', new Date(0)],
    ['a Map', new Map()],
    ['undefined in an array', [undefined]],
    ['a lone high surrogate', 'a\ud800'],
    ['a lone low surrogate', '\udc00a'],
    ['a lone surrogate in a key', { '\ud800': 1 }],
  ])('rejects %s', (_name, value) => {
    expect(() => canonicalJson(value)).toThrow(ConventionError)
  })

  it('rejects cyclic and very deep values instead of overflowing the stack', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(() => canonicalJson(cyclic)).toThrow(ConventionError)

    let deep: unknown = 1
    for (let depth = 0; depth < 64; depth += 1) deep = [deep]
    expect(canonicalJson(deep)).toBe(`${'['.repeat(64)}1${']'.repeat(64)}`)
    expect(() => canonicalJson([deep])).toThrow(ConventionError)
  })
})
