import type { TextEdit } from './model.js'

const CONTEXT_LINES = 3

export class EditConflictError extends Error {
  override readonly name = 'EditConflictError'
}

export function sortEdits(edits: readonly TextEdit[]): TextEdit[] {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end)
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]
    const current = sorted[index]
    if (previous !== undefined && current !== undefined && current.start < previous.end) {
      throw new EditConflictError('overlapping edits')
    }
  }
  return sorted
}

export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let result = ''
  let cursor = 0
  for (const edit of sortEdits(edits)) {
    result += text.slice(cursor, edit.start) + edit.text
    cursor = edit.end
  }
  return result + text.slice(cursor)
}

interface Lines {
  readonly starts: number[]
  readonly text: string
}

function lineIndex(text: string): Lines {
  const starts = [0]
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
    if (at + 1 < text.length) starts.push(at + 1)
  }
  return { starts, text }
}

function lineOf(lines: Lines, offset: number): number {
  let low = 0
  let high = lines.starts.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((lines.starts[middle] ?? 0) <= offset) low = middle
    else high = middle - 1
  }
  return low
}

function lineEnd(lines: Lines, line: number): number {
  return lines.starts[line + 1] ?? lines.text.length
}

function splitLines(text: string): string[] {
  if (text === '') return []
  const parts = text.split('\n')
  if (parts.at(-1) === '') parts.pop()
  return parts
}

interface Change {
  readonly first: number
  readonly last: number
  readonly replacement: string[]
  readonly replacementEndsWithNewline: boolean
}

function changesOf(lines: Lines, edits: readonly TextEdit[]): Change[] {
  const groups: { first: number; last: number; edits: TextEdit[] }[] = []
  for (const edit of sortEdits(edits)) {
    const line = lineOf(lines, edit.start)
    const insertionAtLineStart = edit.end === edit.start && lines.starts[line] === edit.start
    const first = edit.start === lines.text.length && lines.text.endsWith('\n') ? lines.starts.length : line
    const last =
      insertionAtLineStart || first === lines.starts.length
        ? first - 1
        : edit.end > edit.start
          ? lineOf(lines, edit.end - 1)
          : first
    const group = groups.at(-1)
    if (group !== undefined && first <= group.last) {
      group.last = Math.max(group.last, last)
      group.edits.push(edit)
      continue
    }
    groups.push({ first, last, edits: [edit] })
  }
  return groups.map((group) => {
    const start = lines.starts[group.first] ?? lines.text.length
    const end = group.last < group.first ? start : lineEnd(lines, group.last)
    const shifted = group.edits.map((edit) => ({ ...edit, start: edit.start - start, end: edit.end - start }))
    const replaced = applyEdits(lines.text.slice(start, end), shifted)
    return {
      first: group.first,
      last: group.last,
      replacement: splitLines(replaced),
      replacementEndsWithNewline: replaced === '' || replaced.endsWith('\n'),
    }
  })
}

function coalesce(changes: readonly Change[]): Change[] {
  const merged: Change[] = []
  for (const change of changes) {
    const previous = merged.at(-1)
    if (previous !== undefined && change.first === previous.last + 1 && previous.replacementEndsWithNewline) {
      merged[merged.length - 1] = {
        first: previous.first,
        last: change.last,
        replacement: [...previous.replacement, ...change.replacement],
        replacementEndsWithNewline: change.replacementEndsWithNewline,
      }
      continue
    }
    merged.push(change)
  }
  return merged
}

function oldLine(lines: Lines, line: number): string {
  const start = lines.starts[line] ?? 0
  const end = lineEnd(lines, line)
  const text = lines.text.slice(start, end)
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

function isLastWithoutNewline(lines: Lines, line: number): boolean {
  return line === lines.starts.length - 1 && !lines.text.endsWith('\n')
}

function range(start: number, count: number): string {
  if (count === 0) return `${start},0`
  return count === 1 ? `${start}` : `${start},${count}`
}

function hunkGroups(changes: readonly Change[]): Change[][] {
  const groups: Change[][] = []
  for (const change of changes) {
    const group = groups.at(-1)
    const previous = group?.at(-1)
    if (
      group !== undefined &&
      previous !== undefined &&
      change.first - previous.last - 1 <= CONTEXT_LINES * 2
    ) {
      group.push(change)
      continue
    }
    groups.push([change])
  }
  return groups
}

function renderHunk(
  lines: Lines,
  group: readonly Change[],
  delta: number,
): { text: string[]; delta: number } {
  const first = group[0]
  const last = group.at(-1)
  if (first === undefined || last === undefined) return { text: [], delta }
  const total = lines.starts.length
  const from = Math.max(0, first.first - CONTEXT_LINES)
  const to = Math.min(total - 1, last.last + CONTEXT_LINES)
  const body: string[] = []
  let oldCount = 0
  let newCount = 0
  let cursor = from
  const context = (line: number): void => {
    body.push(` ${oldLine(lines, line)}`)
    if (isLastWithoutNewline(lines, line)) body.push('\\ No newline at end of file')
    oldCount += 1
    newCount += 1
  }
  for (const change of group) {
    for (; cursor < change.first; cursor += 1) context(cursor)
    for (let line = change.first; line <= change.last; line += 1) {
      body.push(`-${oldLine(lines, line)}`)
      if (isLastWithoutNewline(lines, line)) body.push('\\ No newline at end of file')
      oldCount += 1
    }
    change.replacement.forEach((line, index) => {
      body.push(`+${line}`)
      const lastLine = index === change.replacement.length - 1
      if (lastLine && !change.replacementEndsWithNewline) body.push('\\ No newline at end of file')
      newCount += 1
    })
    cursor = change.last + 1
  }
  for (; cursor <= to; cursor += 1) context(cursor)
  const oldStart = oldCount === 0 ? from : from + 1
  const newStart = newCount === 0 ? from + delta : from + delta + 1
  const header = `@@ -${range(oldStart, oldCount)} +${range(newStart, newCount)} @@`
  return { text: [header, ...body], delta: delta + newCount - oldCount }
}

export function unifiedDiff(path: string, text: string, edits: readonly TextEdit[]): string {
  const lines = lineIndex(text)
  const changes = coalesce(changesOf(lines, edits))
  const output = [`--- a/${path}`, `+++ b/${path}`]
  let delta = 0
  for (const group of hunkGroups(changes)) {
    const hunk = renderHunk(lines, group, delta)
    output.push(...hunk.text)
    delta = hunk.delta
  }
  return `${output.join('\n')}\n`
}
