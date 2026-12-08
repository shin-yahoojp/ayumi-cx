export const LANGUAGES = ['en', 'ja'] as const
export type Language = (typeof LANGUAGES)[number]

export type MessageRecord = Readonly<Record<string, string>>

export interface Catalogue<M extends MessageRecord> {
  readonly en: M
  readonly ja: { readonly [K in keyof M]: string }
}

export type Localized = Readonly<Record<Language, string>>

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'ja'
}

export function defineMessages<const M extends MessageRecord>(catalogue: Catalogue<M>): Catalogue<M> {
  return Object.freeze({ en: Object.freeze({ ...catalogue.en }), ja: Object.freeze({ ...catalogue.ja }) })
}

export function messagesFor<M extends MessageRecord>(
  catalogue: Catalogue<M>,
  language: Language,
): { readonly [K in keyof M]: string } {
  return language === 'ja' ? catalogue.ja : catalogue.en
}

export function localized<M extends MessageRecord>(
  catalogue: Catalogue<M>,
  key: keyof M & string,
): Localized {
  return Object.freeze({ en: catalogue.en[key] ?? key, ja: catalogue.ja[key] ?? key })
}

export type InterpolationValues = Readonly<Record<string, string | number>>

export function interpolate(template: string, values: InterpolationValues): string {
  let result = ''
  let index = 0
  while (index < template.length) {
    const open = template.indexOf('{', index)
    if (open === -1) break
    const close = template.indexOf('}', open + 1)
    if (close === -1) break
    result += template.slice(index, open)
    const name = template.slice(open + 1, close)
    result += Object.hasOwn(values, name) ? String(values[name]) : template.slice(open, close + 1)
    index = close + 1
  }
  return result + template.slice(index)
}
