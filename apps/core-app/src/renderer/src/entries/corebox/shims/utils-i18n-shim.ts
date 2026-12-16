export * from '@talex-touch/utils/i18n/locale'
export * from '@talex-touch/utils/i18n/localized'
export * from '@talex-touch/utils/i18n/message-keys'
export * from '@talex-touch/utils/i18n/lexicon'
export * from '@talex-touch/utils/i18n/unit-lexicon'
export * from '@talex-touch/utils/i18n/scoped-lexicon'

export function createI18nMessage(key: string): string {
  return `$i18n:${key}`
}

export function resolveI18nMessage(value: string): string {
  return value.startsWith('$i18n:') ? value.slice(6) : value
}

export const i18nResolver = {
  resolve(key: string): string {
    return resolveI18nMessage(key)
  },
  setLocale(_locale: string): void {}
}

export function useI18nResolver() {
  return i18nResolver
}
