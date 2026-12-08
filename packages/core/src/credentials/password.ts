import { isWellFormed } from '../conventions/index.js'
import { MAX_PASSWORD_UNITS, MIN_PASSWORD_UNITS } from '../model/limits.js'

export const MIN_DISTINCT_CHARACTERS = 5
const RESERVED_WORDS: readonly string[] = ['ayumi', 'password']
const MAX_EMAIL_UNITS = 320
const MIN_CHECKED_LOCAL_PART_CODE_POINTS = 3

export type PasswordProblem =
  | 'too_short'
  | 'too_long'
  | 'not_well_formed'
  | 'contains_reserved_word'
  | 'contains_email'
  | 'too_few_distinct_characters'

export type PasswordValidation = { valid: true } | { valid: false; reason: PasswordProblem }

function asciiLower(text: string): string {
  let result = ''
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    result += unit >= 0x41 && unit <= 0x5a ? String.fromCharCode(unit + 0x20) : text.charAt(index)
  }
  return result
}

function localPart(email: unknown): string {
  if (typeof email !== 'string') return ''
  const trimmed = email.trim().slice(0, MAX_EMAIL_UNITS)
  const cut = trimmed.lastIndexOf('@')
  return asciiLower(cut === -1 ? trimmed : trimmed.slice(0, cut))
}

function isCheckedLocalPart(local: string): boolean {
  let count = 0
  for (const _codePoint of local) {
    count += 1
    if (count >= MIN_CHECKED_LOCAL_PART_CODE_POINTS) return true
  }
  return false
}

function hasEnoughDistinctCharacters(password: string): boolean {
  const seen = new Set<string>()
  for (const character of password) {
    seen.add(character)
    if (seen.size >= MIN_DISTINCT_CHARACTERS) return true
  }
  return false
}

function fail(reason: PasswordProblem): PasswordValidation {
  return { valid: false, reason }
}

export function validatePassword(password: string, email: string): PasswordValidation {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_UNITS) return fail('too_short')
  if (password.length > MAX_PASSWORD_UNITS) return fail('too_long')
  if (!isWellFormed(password)) return fail('not_well_formed')
  const folded = asciiLower(password)
  if (RESERVED_WORDS.some((word) => folded.includes(word))) return fail('contains_reserved_word')
  const local = localPart(email)
  if (isCheckedLocalPart(local) && folded.includes(local)) return fail('contains_email')
  if (!hasEnoughDistinctCharacters(password)) return fail('too_few_distinct_characters')
  return { valid: true }
}
