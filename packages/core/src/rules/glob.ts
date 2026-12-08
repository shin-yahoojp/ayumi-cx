const STAR = 0x2a
const QUESTION_MARK = 0x3f

// Greedy matching that only ever returns to the most recent star: at most len(pattern) × len(input) steps, no recursion (SEC-52).
export function globMatch(pattern: string, input: string): boolean {
  let patternIndex = 0
  let inputIndex = 0
  let starIndex = -1
  let resumeAt = 0
  while (inputIndex < input.length) {
    const unit = patternIndex < pattern.length ? pattern.charCodeAt(patternIndex) : -1
    if (unit === STAR) {
      starIndex = patternIndex
      resumeAt = inputIndex
      patternIndex += 1
    } else if (unit === QUESTION_MARK || unit === input.charCodeAt(inputIndex)) {
      patternIndex += 1
      inputIndex += 1
    } else if (starIndex !== -1) {
      patternIndex = starIndex + 1
      resumeAt += 1
      inputIndex = resumeAt
    } else {
      return false
    }
  }
  while (patternIndex < pattern.length && pattern.charCodeAt(patternIndex) === STAR) patternIndex += 1
  return patternIndex === pattern.length
}
