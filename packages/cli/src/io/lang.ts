export type Lang = 'en' | 'ja'

export const LANGS: readonly Lang[] = ['en', 'ja']

export function isLang(value: string): value is Lang {
  return (LANGS as readonly string[]).includes(value)
}

export function langFromLocale(locale: string): Lang {
  return /^ja(?:[-_.@]|$)/i.test(locale.trim()) ? 'ja' : 'en'
}

export function findLangFlag(argv: readonly string[]): string | null {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? ''
    if (argument === '--lang') return argv[index + 1] ?? null
    if (argument.startsWith('--lang=')) return argument.slice('--lang='.length)
  }
  return null
}

export function chooseLang(argv: readonly string[], systemLocale: string): Lang {
  const flag = findLangFlag(argv)
  if (flag !== null && isLang(flag)) return flag
  return langFromLocale(systemLocale)
}
