import { describe, expect, it } from 'vitest'
import { csvCell, toCsv } from '../../src/stats/index.js'

describe('csvCell', () => {
  it('leaves plain text and numbers as they are', () => {
    expect(csvCell('Spring welcome')).toBe('Spring welcome')
    expect(csvCell('20260310')).toBe('20260310')
    expect(csvCell(42)).toBe('42')
    expect(csvCell(0.125)).toBe('0.125')
    expect(csvCell(0)).toBe('0')
    expect(csvCell(true)).toBe('true')
    expect(csvCell(false)).toBe('false')
    expect(csvCell('')).toBe('')
  })

  it('writes an empty cell for a missing value or a number that is not finite', () => {
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(Number.NaN)).toBe('')
    expect(csvCell(Number.POSITIVE_INFINITY)).toBe('')
  })

  it.each([
    ['=1+1', "'=1+1"],
    ['+1', "'+1"],
    ['-1', "'-1"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['=', "'="],
  ])('prefixes %j with a single quote', (input, expected) => {
    expect(csvCell(input)).toBe(expected)
  })

  it('prefixes and quotes cells that begin with a tab or a carriage return', () => {
    expect(csvCell('\t=1+1')).toBe('"\'\t=1+1"')
    expect(csvCell('\r=1+1')).toBe('"\'\r=1+1"')
  })

  it('neutralises a formula that also needs quoting', () => {
    expect(csvCell('=HYPERLINK("https://example.com","Open")')).toBe(
      '"\'=HYPERLINK(""https://example.com"",""Open"")"',
    )
    expect(csvCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0")
    expect(csvCell('@a,b')).toBe('"\'@a,b"')
  })

  it('applies the rule to numbers as well, so a negative number becomes text', () => {
    expect(csvCell(-5)).toBe("'-5")
    expect(csvCell(-0.25)).toBe("'-0.25")
    expect(csvCell(1e-7)).toBe('1e-7')
    expect(csvCell(-0)).toBe('0')
  })

  it('prefixes only once and only at the start', () => {
    expect(csvCell("'=1+1")).toBe("'=1+1")
    expect(csvCell('a=1')).toBe('a=1')
    expect(csvCell('1-1')).toBe('1-1')
    expect(csvCell('name@example.com')).toBe('name@example.com')
    expect(csvCell(' =1+1')).toBe('" =1+1"')
  })

  it('quotes commas, quotes, line breaks, tabs and outer spaces', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
    expect(csvCell('two\r\nlines')).toBe('"two\r\nlines"')
    expect(csvCell('a\tb')).toBe('"a\tb"')
    expect(csvCell(' padded')).toBe('" padded"')
    expect(csvCell('padded ')).toBe('"padded "')
    expect(csvCell('in side')).toBe('in side')
    expect(csvCell('"')).toBe('""""')
  })

  it('keeps text outside ASCII', () => {
    expect(csvCell('春のキャンペーン')).toBe('春のキャンペーン')
    expect(csvCell('＝1+1')).toBe('＝1+1')
  })

  it('handles a very long hostile cell quickly', () => {
    const cell = `=${'"'.repeat(200_000)}`
    const started = performance.now()
    const written = csvCell(cell)
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(written).toHaveLength(400_000 + 4)
  })
})

describe('toCsv', () => {
  it('joins cells with commas and ends every row with CRLF', () => {
    expect(
      toCsv([
        ['day', 'arm', 'clicks'],
        ['20260310', 'holdout', 0],
        ['total', 'Variant, new', 12],
      ]),
    ).toBe('day,arm,clicks\r\n20260310,holdout,0\r\ntotal,"Variant, new",12\r\n')
  })

  it('neutralises every cell', () => {
    expect(toCsv([['=A1', '+B1', '-C1', '@D1', null, -1]])).toBe("'=A1,'+B1,'-C1,'@D1,,'-1\r\n")
  })

  it('writes nothing for no rows and an empty line for an empty row', () => {
    expect(toCsv([])).toBe('')
    expect(toCsv([[]])).toBe('\r\n')
    expect(toCsv([[''], [null, undefined]])).toBe('\r\n,\r\n')
  })

  it('can be read back by a parser that follows the quoting rules', () => {
    const rows = [
      ['plain', 'with,comma', 'with "quote"', 'with\r\nbreak'],
      ['', ' space ', 'tab\there', 'end'],
    ]
    expect(parse(toCsv(rows))).toEqual(rows)
  })
})

function parse(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index)
    if (quoted) {
      if (char === '"' && text.charAt(index + 1) === '"') {
        cell += '"'
        index += 1
      } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\r' && text.charAt(index + 1) === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      index += 1
    } else cell += char
  }
  return rows
}
