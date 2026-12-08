export type CsvValue = string | number | boolean | null | undefined

const FORMULA_STARTS = new Set(['=', '+', '-', '@', '\t', '\r'])
const NEEDS_QUOTES = /[",\r\n\t]|^ | $/

function textOf(value: CsvValue): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  return typeof value === 'boolean' ? String(value) : value
}

// SEC-53: a cell that a spreadsheet would read as a formula is turned into text by a leading single quote.
export function csvCell(value: CsvValue): string {
  const text = textOf(value)
  const safe = FORMULA_STARTS.has(text.charAt(0)) ? `'${text}` : text
  return NEEDS_QUOTES.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function toCsv(rows: readonly (readonly CsvValue[])[]): string {
  return rows.map((row) => `${row.map(csvCell).join(',')}\r\n`).join('')
}
