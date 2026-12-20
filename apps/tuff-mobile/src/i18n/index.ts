import { hasDocument, hasNavigator, hasWindow } from '@talex-touch/utils/env'
import { createI18n } from 'vue-i18n'
import enUS from './en-US.json'
import zhCN from './zh-CN.json'

export type SupportedLocale = 'zh-CN' | 'en-US'

const LOCALE_STORAGE_KEY = 'tuff-mobile-locale'

function detectInitialLocale(): SupportedLocale {
  if (hasWindow()) {
    try {
      const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY)
      if (saved === 'zh-CN' || saved === 'en-US')
        return saved
    }
    catch {
      // Ignore storage failures.
    }
  }
  if (hasNavigator()) {
    const lang = (navigator.language || '').toLowerCase()
    if (lang.startsWith('zh'))
      return 'zh-CN'
  }
  return 'en-US'
}

export const i18n = createI18n({
  legacy: false,
  locale: detectInitialLocale(),
  fallbackLocale: 'en-US',
  messages: {
    'zh-CN': zhCN,
    'en-US': enUS,
  },
})

export function setAppLocale(locale: SupportedLocale): void {
  i18n.global.locale.value = locale
  if (hasDocument())
    document.documentElement.lang = locale
  if (hasWindow()) {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
    }
    catch {
      // Ignore storage errors.
    }
  }
}
