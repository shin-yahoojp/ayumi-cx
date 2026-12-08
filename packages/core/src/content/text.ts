const REPLACEMENT = '�'

function isStrippedControl(c: number): boolean {
  return c < 0x20 && c !== 9 && c !== 10 && c !== 13
}

export function isLoneSurrogate(text: string, index: number, c: number): boolean {
  if (c < 0xd800 || c > 0xdfff) return false
  if (c <= 0xdbff) {
    const next = text.charCodeAt(index + 1)
    return !(next >= 0xdc00 && next <= 0xdfff)
  }
  const previous = index > 0 ? text.charCodeAt(index - 1) : 0
  return !(previous >= 0xd800 && previous <= 0xdbff)
}

export function replaceLoneSurrogates(text: string): string {
  let out = ''
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    if (!isLoneSurrogate(text, i, text.charCodeAt(i))) continue
    out += text.slice(start, i) + REPLACEMENT
    start = i + 1
  }
  return start === 0 ? text : out + text.slice(start)
}

export function cleanText(text: string): string {
  let out = ''
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    const stripped = isStrippedControl(c)
    if (!stripped && !isLoneSurrogate(text, i, c)) continue
    out += text.slice(start, i)
    if (!stripped) out += REPLACEMENT
    start = i + 1
  }
  return start === 0 ? text : out + text.slice(start)
}

export function cutUnits(text: string, max: number): string {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}
