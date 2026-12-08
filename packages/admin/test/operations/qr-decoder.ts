export const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
]

type BlockGroup = readonly [count: number, total: number, data: number]

export const BLOCKS_LEVEL_M: readonly (readonly BlockGroup[])[] = [
  [],
  [[1, 26, 16]],
  [[1, 44, 28]],
  [[1, 70, 44]],
  [[2, 50, 32]],
  [[2, 67, 43]],
  [[4, 43, 27]],
  [[4, 49, 31]],
  [
    [2, 60, 38],
    [2, 61, 39],
  ],
  [
    [3, 58, 36],
    [2, 59, 37],
  ],
  [
    [4, 69, 43],
    [1, 70, 44],
  ],
  [
    [1, 80, 50],
    [4, 81, 51],
  ],
  [
    [6, 58, 36],
    [2, 59, 37],
  ],
  [
    [8, 59, 37],
    [1, 60, 38],
  ],
  [
    [4, 64, 40],
    [5, 65, 41],
  ],
  [
    [5, 65, 41],
    [5, 66, 42],
  ],
  [
    [7, 73, 45],
    [3, 74, 46],
  ],
  [
    [10, 74, 46],
    [1, 75, 47],
  ],
  [
    [9, 69, 43],
    [4, 70, 44],
  ],
  [
    [3, 70, 44],
    [11, 71, 45],
  ],
  [
    [3, 67, 41],
    [13, 68, 42],
  ],
]

const EXP = new Array<number>(512).fill(0)
const LOG = new Array<number>(256).fill(0)
{
  let value = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = value
    LOG[value] = i
    value <<= 1
    if (value & 0x100) value ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255] ?? 0
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return EXP[(LOG[a] ?? 0) + (LOG[b] ?? 0)] ?? 0
}

export function syndromesAreZero(codewords: readonly number[], eccLength: number): boolean {
  for (let i = 0; i < eccLength; i++) {
    const root = EXP[i] ?? 0
    let value = 0
    for (const codeword of codewords) value = gfMul(value, root) ^ codeword
    if (value !== 0) return false
  }
  return true
}

function bchFormatWord(data: number): number {
  let value = data << 10
  for (let i = 14; i >= 10; i--) if ((value >> i) & 1) value ^= 0x537 << (i - 10)
  return ((data << 10) | value) ^ 0x5412
}

function bchVersionWord(version: number): number {
  let value = version << 12
  for (let i = 17; i >= 12; i--) if ((value >> i) & 1) value ^= 0x1f25 << (i - 12)
  return (version << 12) | value
}

export interface DecodedQr {
  readonly text: string
  readonly version: number
  readonly level: 'L' | 'M' | 'Q' | 'H'
  readonly mask: number
}

const LEVELS = ['M', 'L', 'H', 'Q'] as const

function maskCondition(mask: number, row: number, column: number): boolean {
  const i = row
  const j = column
  const conditions = [
    (i + j) % 2 === 0,
    i % 2 === 0,
    j % 3 === 0,
    (i + j) % 3 === 0,
    (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
    ((i * j) % 2) + ((i * j) % 3) === 0,
    (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
    (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
  ]
  const result = conditions[mask]
  if (result === undefined) throw new Error('mask out of range')
  return result
}

function isFunctionModule(row: number, column: number, version: number, size: number): boolean {
  if (row < 9 && column < 9) return true
  if (row < 9 && column >= size - 8) return true
  if (row >= size - 8 && column < 9) return true
  if (row === 6 || column === 6) return true
  if (version >= 7) {
    if (row < 6 && column >= size - 11 && column < size - 8) return true
    if (column < 6 && row >= size - 11 && row < size - 8) return true
  }
  const centers = ALIGNMENT_CENTERS[version] ?? []
  for (const centerRow of centers) {
    for (const centerColumn of centers) {
      const inFinderCorner =
        (centerRow === 6 && centerColumn === 6) ||
        (centerRow === 6 && centerColumn === centers[centers.length - 1]) ||
        (centerRow === centers[centers.length - 1] && centerColumn === 6)
      if (inFinderCorner) continue
      if (Math.abs(row - centerRow) <= 2 && Math.abs(column - centerColumn) <= 2) return true
    }
  }
  return false
}

function readFormat(cell: (row: number, column: number) => boolean, size: number): number {
  const first: boolean[] = []
  for (let column = 0; column <= 5; column++) first.push(cell(8, column))
  first.push(cell(8, 7), cell(8, 8), cell(7, 8))
  for (let row = 5; row >= 0; row--) first.push(cell(row, 8))
  const second: boolean[] = []
  for (let row = size - 1; row >= size - 7; row--) second.push(cell(row, 8))
  for (let column = size - 8; column < size; column++) second.push(cell(8, column))
  const toNumber = (bits: boolean[]) => bits.reduce((value, dark) => (value << 1) | (dark ? 1 : 0), 0)
  const a = toNumber(first)
  const b = toNumber(second)
  if (a !== b) throw new Error('the two copies of the format information differ')
  for (let data = 0; data < 32; data++) if (bchFormatWord(data) === a) return data
  throw new Error('the format information is not a valid BCH code word')
}

function readVersion(cell: (row: number, column: number) => boolean, size: number): number {
  let word = 0
  for (let i = 17; i >= 0; i--) word = (word << 1) | (cell(Math.floor(i / 3), size - 11 + (i % 3)) ? 1 : 0)
  let other = 0
  for (let i = 17; i >= 0; i--) other = (other << 1) | (cell(size - 11 + (i % 3), Math.floor(i / 3)) ? 1 : 0)
  if (word !== other) throw new Error('the two copies of the version information differ')
  const version = word >>> 12
  if (bchVersionWord(version) !== word) throw new Error('the version information is not a valid code word')
  return version
}

function readCodewords(
  cell: (row: number, column: number) => boolean,
  version: number,
  size: number,
  mask: number,
): number[] {
  const bits: number[] = []
  let upward = true
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step
      for (let offset = 0; offset < 2; offset++) {
        const column = right - offset
        if (isFunctionModule(row, column, version, size)) continue
        bits.push((cell(row, column) ? 1 : 0) ^ (maskCondition(mask, row, column) ? 1 : 0))
      }
    }
    upward = !upward
  }
  const codewords: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    codewords.push(bits.slice(i, i + 8).reduce((value, bit) => (value << 1) | bit, 0))
  }
  return codewords
}

function deinterleave(codewords: readonly number[], groups: readonly BlockGroup[]): number[] {
  const blocks: { total: number; data: number; bytes: number[] }[] = []
  for (const [count, total, data] of groups) {
    for (let i = 0; i < count; i++) blocks.push({ total, data, bytes: [] })
  }
  let index = 0
  const maxData = Math.max(...blocks.map((block) => block.data))
  for (let column = 0; column < maxData; column++) {
    for (const block of blocks) if (column < block.data) block.bytes.push(codewords[index++] ?? -1)
  }
  const eccLength = (blocks[0]?.total ?? 0) - (blocks[0]?.data ?? 0)
  for (let column = 0; column < eccLength; column++) {
    for (const block of blocks) block.bytes.push(codewords[index++] ?? -1)
  }
  const data: number[] = []
  for (const block of blocks) {
    if (!syndromesAreZero(block.bytes, block.total - block.data)) {
      throw new Error('a block fails the Reed-Solomon check')
    }
    data.push(...block.bytes.slice(0, block.data))
  }
  return data
}

function parseByteSegment(data: readonly number[], version: number): string {
  const bits: number[] = []
  for (const byte of data) for (let i = 7; i >= 0; i--) bits.push((byte >> i) & 1)
  let position = 0
  const take = (length: number) => {
    let value = 0
    for (let i = 0; i < length; i++) value = (value << 1) | (bits[position++] ?? 0)
    return value
  }
  const mode = take(4)
  if (mode !== 0b0100) throw new Error(`unexpected mode ${mode.toString(2)}`)
  const length = take(version <= 9 ? 8 : 16)
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) bytes[i] = take(8)
  if (bits.length - position >= 4 && take(4) !== 0) throw new Error('missing terminator')
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

export function decodeQr(modules: readonly (readonly boolean[])[]): DecodedQr {
  const size = modules.length
  if (modules.some((row) => row.length !== size)) throw new Error('the matrix is not square')
  const version = (size - 17) / 4
  if (!Number.isInteger(version) || version < 1) throw new Error('impossible size')
  const cell = (row: number, column: number) => modules[row]?.[column] ?? false
  const format = readFormat(cell, size)
  const level = LEVELS[format >> 3]
  if (level === undefined) throw new Error('unknown level')
  const mask = format & 7
  if (version >= 7 && readVersion(cell, size) !== version) throw new Error('version mismatch')
  const groups = BLOCKS_LEVEL_M[version]
  if (level !== 'M' || groups === undefined) throw new Error('only level M up to version 20 is supported')
  const data = deinterleave(readCodewords(cell, version, size, mask), groups)
  return { text: parseByteSegment(data, version), version, level, mask }
}

export function hasFinderAt(modules: readonly (readonly boolean[])[], top: number, left: number): boolean {
  for (let dy = 0; dy < 7; dy++) {
    for (let dx = 0; dx < 7; dx++) {
      const distance = Math.max(Math.abs(dx - 3), Math.abs(dy - 3))
      if ((modules[top + dy]?.[left + dx] ?? false) !== (distance !== 2)) return false
    }
  }
  return true
}

export function rowsOf(modules: readonly (readonly boolean[])[]): string[] {
  return modules.map((row) => row.map((dark) => (dark ? '1' : '0')).join(''))
}
