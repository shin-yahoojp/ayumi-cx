import { isWellFormed } from '@ayumi-cx/core'

export interface QrMatrix {
  readonly version: number
  readonly mask: number
  readonly size: number
  readonly modules: readonly (readonly boolean[])[]
}

export const MIN_VERSION = 1
export const MAX_VERSION = 40

const ECC_CODEWORDS_PER_BLOCK_M = [
  -1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28,
  28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
]
const ERROR_CORRECTION_BLOCKS_M = [
  -1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28,
  29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
]
const FORMAT_BITS_LEVEL_M = 0
const BYTE_MODE = 0b0100
const PENALTY_N1 = 3
const PENALTY_N2 = 3
const PENALTY_N3 = 40
const PENALTY_N4 = 10

function at(table: readonly number[], version: number): number {
  const value = table[version]
  if (value === undefined || value < 0) throw new RangeError('QR version out of range')
  return value
}

export function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64
  if (version >= 2) {
    const alignmentCount = Math.floor(version / 7) + 2
    result -= (25 * alignmentCount - 10) * alignmentCount - 55
    if (version >= 7) result -= 36
  }
  return result
}

export function dataCodewords(version: number): number {
  return (
    Math.floor(rawDataModules(version) / 8) -
    at(ECC_CODEWORDS_PER_BLOCK_M, version) * at(ERROR_CORRECTION_BLOCKS_M, version)
  )
}

function countBits(version: number): number {
  return version <= 9 ? 8 : 16
}

export function byteCapacity(version: number): number {
  return Math.floor((dataCodewords(version) * 8 - 4 - countBits(version)) / 8)
}

export function alignmentPositions(version: number): number[] {
  if (version === 1) return []
  const count = Math.floor(version / 7) + 2
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2
  const result = [6]
  for (let position = version * 4 + 10; result.length < count; position -= step) {
    result.splice(1, 0, position)
  }
  return result
}

function gfMultiply(x: number, y: number): number {
  let product = 0
  for (let bit = 7; bit >= 0; bit--) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d)
    product ^= ((y >>> bit) & 1) * x
  }
  return product & 0xff
}

export function reedSolomonDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMultiply(result[j] ?? 0, root) ^ (result[j + 1] ?? 0)
    }
    root = gfMultiply(root, 0x02)
  }
  return result
}

export function reedSolomonRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0)
  for (const value of data) {
    const factor = value ^ (result.shift() ?? 0)
    result.push(0)
    divisor.forEach((coefficient, index) => {
      result[index] = (result[index] ?? 0) ^ gfMultiply(coefficient, factor)
    })
  }
  return result
}

function chooseVersion(byteLength: number): number {
  for (let version = MIN_VERSION; version <= MAX_VERSION; version++) {
    if (byteLength <= byteCapacity(version)) return version
  }
  throw new RangeError('The text is too long for a QR code')
}

function appendBits(bits: number[], value: number, length: number): void {
  for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1)
}

function dataCodewordsFor(bytes: Uint8Array, version: number): number[] {
  const capacityBits = dataCodewords(version) * 8
  const bits: number[] = []
  appendBits(bits, BYTE_MODE, 4)
  appendBits(bits, bytes.length, countBits(version))
  for (const byte of bytes) appendBits(bits, byte, 8)
  appendBits(bits, 0, Math.min(4, capacityBits - bits.length))
  appendBits(bits, 0, (8 - (bits.length % 8)) % 8)
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) appendBits(bits, pad, 8)
  const codewords: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0
    for (let j = 0; j < 8; j++) value = (value << 1) | (bits[i + j] ?? 0)
    codewords.push(value)
  }
  return codewords
}

export function interleave(data: readonly number[], version: number): number[] {
  const blockCount = at(ERROR_CORRECTION_BLOCKS_M, version)
  const eccLength = at(ECC_CODEWORDS_PER_BLOCK_M, version)
  const rawCodewords = Math.floor(rawDataModules(version) / 8)
  const shortBlocks = blockCount - (rawCodewords % blockCount)
  const shortBlockLength = Math.floor(rawCodewords / blockCount)
  const divisor = reedSolomonDivisor(eccLength)
  const blocks: number[][] = []
  let offset = 0
  for (let index = 0; index < blockCount; index++) {
    const dataLength = shortBlockLength - eccLength + (index < shortBlocks ? 0 : 1)
    const block = data.slice(offset, offset + dataLength)
    offset += dataLength
    const ecc = reedSolomonRemainder(block, divisor)
    if (index < shortBlocks) block.push(0)
    blocks.push([...block, ...ecc])
  }
  const result: number[] = []
  for (let column = 0; column <= shortBlockLength; column++) {
    blocks.forEach((block, index) => {
      const value = block[column]
      if (value === undefined) return
      if (column === shortBlockLength - eccLength && index < shortBlocks) return
      result.push(value)
    })
  }
  return result
}

class Grid {
  readonly modules: boolean[][]
  readonly reserved: boolean[][]

  constructor(readonly size: number) {
    this.modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
    this.reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  }

  get(x: number, y: number): boolean {
    return this.modules[y]?.[x] ?? false
  }

  isReserved(x: number, y: number): boolean {
    return this.reserved[y]?.[x] ?? false
  }

  set(x: number, y: number, dark: boolean): void {
    const row = this.modules[y]
    if (row) row[x] = dark
  }

  setFunction(x: number, y: number, dark: boolean): void {
    this.set(x, y, dark)
    const row = this.reserved[y]
    if (row) row[x] = true
  }
}

function drawFinder(grid: Grid, centerX: number, centerY: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const x = centerX + dx
      const y = centerY + dy
      if (x < 0 || y < 0 || x >= grid.size || y >= grid.size) continue
      const distance = Math.max(Math.abs(dx), Math.abs(dy))
      grid.setFunction(x, y, distance !== 2 && distance !== 4)
    }
  }
}

function drawAlignment(grid: Grid, centerX: number, centerY: number): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      grid.setFunction(centerX + dx, centerY + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
    }
  }
}

export function formatBits(mask: number): number {
  const data = (FORMAT_BITS_LEVEL_M << 3) | mask
  let remainder = data
  for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537)
  return ((data << 10) | remainder) ^ 0x5412
}

export function versionBits(version: number): number {
  let remainder = version
  for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25)
  return (version << 12) | remainder
}

function bit(value: number, index: number): boolean {
  return ((value >>> index) & 1) !== 0
}

function drawFormat(grid: Grid, mask: number): void {
  const bits = formatBits(mask)
  const size = grid.size
  for (let i = 0; i <= 5; i++) grid.setFunction(8, i, bit(bits, i))
  grid.setFunction(8, 7, bit(bits, 6))
  grid.setFunction(8, 8, bit(bits, 7))
  grid.setFunction(7, 8, bit(bits, 8))
  for (let i = 9; i < 15; i++) grid.setFunction(14 - i, 8, bit(bits, i))
  for (let i = 0; i < 8; i++) grid.setFunction(size - 1 - i, 8, bit(bits, i))
  for (let i = 8; i < 15; i++) grid.setFunction(8, size - 15 + i, bit(bits, i))
  grid.setFunction(8, size - 8, true)
}

function drawVersion(grid: Grid, version: number): void {
  if (version < 7) return
  const bits = versionBits(version)
  for (let i = 0; i < 18; i++) {
    const a = grid.size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    grid.setFunction(a, b, bit(bits, i))
    grid.setFunction(b, a, bit(bits, i))
  }
}

function drawFunctionPatterns(grid: Grid, version: number): void {
  const size = grid.size
  for (let i = 0; i < size; i++) {
    grid.setFunction(6, i, i % 2 === 0)
    grid.setFunction(i, 6, i % 2 === 0)
  }
  drawFinder(grid, 3, 3)
  drawFinder(grid, size - 4, 3)
  drawFinder(grid, 3, size - 4)
  const positions = alignmentPositions(version)
  const last = positions.length - 1
  positions.forEach((x, i) => {
    positions.forEach((y, j) => {
      const overlapsFinder = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)
      if (!overlapsFinder) drawAlignment(grid, x, y)
    })
  })
  drawFormat(grid, 0)
  drawVersion(grid, version)
}

function placeCodewords(grid: Grid, codewords: readonly number[]): void {
  const size = grid.size
  let index = 0
  const totalBits = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vertical = 0; vertical < size; vertical++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vertical : vertical
        if (grid.isReserved(x, y) || index >= totalBits) continue
        const codeword = codewords[index >>> 3] ?? 0
        grid.set(x, y, bit(codeword, 7 - (index & 7)))
        index++
      }
    }
  }
}

export function maskApplies(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0
    case 1:
      return y % 2 === 0
    case 2:
      return x % 3 === 0
    case 3:
      return (x + y) % 3 === 0
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    case 7:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
    default:
      throw new RangeError('QR mask out of range')
  }
}

function applyMask(grid: Grid, mask: number): void {
  for (let y = 0; y < grid.size; y++) {
    for (let x = 0; x < grid.size; x++) {
      if (!grid.isReserved(x, y) && maskApplies(mask, x, y)) grid.set(x, y, !grid.get(x, y))
    }
  }
}

function finderPenaltyCount(history: readonly number[], size: number): number {
  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0] = history
  if (h1 > size * 3) throw new RangeError('Run history out of range')
  const core = h1 > 0 && h2 === h1 && h3 === h1 * 3 && h4 === h1 && h5 === h1
  return (core && h0 >= h1 * 4 && h6 >= h1 ? 1 : 0) + (core && h6 >= h1 * 4 && h0 >= h1 ? 1 : 0)
}

function addHistory(run: number, history: number[], size: number): void {
  history.pop()
  history.unshift(history[0] === 0 ? run + size : run)
}

function terminatePenalty(dark: boolean, run: number, history: number[], size: number): number {
  let length = run
  if (dark) {
    addHistory(length, history, size)
    length = 0
  }
  length += size
  addHistory(length, history, size)
  return finderPenaltyCount(history, size)
}

function linePenalty(read: (i: number) => boolean, size: number): number {
  let penalty = 0
  let color = false
  let run = 0
  const history = [0, 0, 0, 0, 0, 0, 0]
  for (let i = 0; i < size; i++) {
    if (read(i) === color) {
      run++
      if (run === 5) penalty += PENALTY_N1
      else if (run > 5) penalty++
      continue
    }
    addHistory(run, history, size)
    if (!color) penalty += finderPenaltyCount(history, size) * PENALTY_N3
    color = read(i)
    run = 1
  }
  return penalty + terminatePenalty(color, run, history, size) * PENALTY_N3
}

export function penaltyScore(modules: readonly (readonly boolean[])[]): number {
  const size = modules.length
  const cell = (x: number, y: number) => modules[y]?.[x] ?? false
  let penalty = 0
  for (let y = 0; y < size; y++) penalty += linePenalty((x) => cell(x, y), size)
  for (let x = 0; x < size; x++) penalty += linePenalty((y) => cell(x, y), size)
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const color = cell(x, y)
      if (color === cell(x + 1, y) && color === cell(x, y + 1) && color === cell(x + 1, y + 1)) {
        penalty += PENALTY_N2
      }
    }
  }
  let dark = 0
  for (const row of modules) for (const module of row) if (module) dark++
  const total = size * size
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1
  return penalty + k * PENALTY_N4
}

function buildGrid(codewords: readonly number[], version: number, mask: number): Grid {
  const grid = new Grid(version * 4 + 17)
  drawFunctionPatterns(grid, version)
  placeCodewords(grid, codewords)
  applyMask(grid, mask)
  drawFormat(grid, mask)
  return grid
}

function freeze(grid: Grid): readonly (readonly boolean[])[] {
  return Object.freeze(grid.modules.map((row) => Object.freeze([...row])))
}

export function encodeQr(text: string, options: { mask?: number } = {}): QrMatrix {
  if (!isWellFormed(text)) throw new RangeError('The text is not well-formed')
  const bytes = new TextEncoder().encode(text)
  const version = chooseVersion(bytes.length)
  const codewords = interleave(dataCodewordsFor(bytes, version), version)
  const masks = options.mask === undefined ? [0, 1, 2, 3, 4, 5, 6, 7] : [options.mask]
  let best: { mask: number; grid: Grid; score: number } | null = null
  for (const mask of masks) {
    const grid = buildGrid(codewords, version, mask)
    const score = penaltyScore(grid.modules)
    if (best === null || score < best.score) best = { mask, grid, score }
  }
  if (best === null) throw new RangeError('QR mask out of range')
  return Object.freeze({ version, mask: best.mask, size: best.grid.size, modules: freeze(best.grid) })
}
