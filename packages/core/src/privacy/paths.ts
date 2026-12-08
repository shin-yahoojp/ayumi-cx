import { globMatch } from '../rules/glob.js'

export { globMatch as matchesPathPattern }

export function redactPath(path: string, patterns: readonly string[]): string {
  for (const pattern of patterns) {
    if (globMatch(pattern, path)) return pattern
  }
  return path
}
