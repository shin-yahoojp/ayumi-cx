import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { isLanguage, messagesFor, type Catalogue, type Language, type MessageRecord } from './catalogue.js'
import { createFormatters, type Formatters } from './format.js'

export const LANGUAGE_STORAGE_KEY = 'ayumi.admin.language'

interface LanguageContextValue {
  readonly language: Language
  setLanguage: (language: Language) => void
}

const LanguageContext = createContext<LanguageContextValue | null>(null)
const ReportingTimeZoneContext = createContext<string>('UTC')

export function detectBrowserLanguage(languages: readonly string[] | undefined): Language {
  for (const tag of languages ?? []) {
    const primary = tag.toLowerCase().split('-')[0]
    if (primary === 'ja') return 'ja'
    if (primary === 'en') return 'en'
  }
  return 'en'
}

function readStoredLanguage(): Language | null {
  try {
    const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)
    return isLanguage(stored) ? stored : null
  } catch {
    return null
  }
}

function storeLanguage(language: Language): void {
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language)
  } catch {
    return
  }
}

export function initialLanguage(): Language {
  return readStoredLanguage() ?? detectBrowserLanguage(window.navigator.languages)
}

export function LanguageProvider({ initial, children }: { initial?: Language; children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => initial ?? initialLanguage())

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  const setLanguage = useCallback((next: Language) => {
    storeLanguage(next)
    setLanguageState(next)
  }, [])

  const value = useMemo(() => ({ language, setLanguage }), [language, setLanguage])
  return <LanguageContext value={value}>{children}</LanguageContext>
}

export function ReportingTimeZoneProvider({ timeZone, children }: { timeZone: string; children: ReactNode }) {
  return <ReportingTimeZoneContext value={timeZone}>{children}</ReportingTimeZoneContext>
}

export function useLanguage(): LanguageContextValue {
  const context = useContext(LanguageContext)
  if (!context) throw new Error('useLanguage must be used inside LanguageProvider')
  return context
}

export function useMessages<M extends MessageRecord>(
  catalogue: Catalogue<M>,
): { readonly [K in keyof M]: string } {
  return messagesFor(catalogue, useLanguage().language)
}

export function useFormatters(): Formatters {
  const { language } = useLanguage()
  const timeZone = useContext(ReportingTimeZoneContext)
  return useMemo(() => createFormatters(language, timeZone), [language, timeZone])
}
