export function u16be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
}

export function u16le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

export function u24le(bytes: Uint8Array, offset: number): number {
  return u16le(bytes, offset) | ((bytes[offset + 2] ?? 0) << 16)
}

export function u32be(bytes: Uint8Array, offset: number): number {
  return u16be(bytes, offset) * 65_536 + u16be(bytes, offset + 2)
}

export function u32le(bytes: Uint8Array, offset: number): number {
  return u16le(bytes, offset) + u16le(bytes, offset + 2) * 65_536
}

export function startsWith(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (offset < 0 || offset + expected.length > bytes.length) return false
  return expected.every((value, index) => bytes[offset + index] === value)
}

export function ascii(text: string): number[] {
  return Array.from(text, (character) => character.charCodeAt(0))
}

export function fourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4))
}

export function indexOfBytes(bytes: Uint8Array, needle: readonly number[]): number {
  const first = needle[0]
  if (first === undefined) return 0
  const last = bytes.length - needle.length
  for (
    let index = bytes.indexOf(first);
    index !== -1 && index <= last;
    index = bytes.indexOf(first, index + 1)
  ) {
    if (startsWith(bytes, index, needle)) return index
  }
  return -1
}
