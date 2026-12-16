import { hasDocument, hasNavigator } from '@talex-touch/utils/env'
import { getStartupContextSnapshot } from '@talex-touch/utils/preload'
import { watch } from 'vue'
import type { I18n } from 'vue-i18n'
import { createI18n } from 'vue-i18n'
import { appSetting } from '~/modules/storage/app-storage'

type SupportedLanguage = 'zh-CN' | 'en-US'
type MessageMap = Record<string, unknown>
export type CoreBoxI18nInstance = I18n<MessageMap, MessageMap, MessageMap, string, false>

const loadedLocales = new Set<string>()

function resolveSupportedLocale(raw?: string | null): SupportedLanguage | null {
  if (!raw || typeof raw !== 'string') return null
  const lower = raw.trim().toLowerCase()
  if (lower.startsWith('zh')) return 'zh-CN'
  if (lower.startsWith('en')) return 'en-US'
  return null
}

async function fetchLocaleMessages(locale: SupportedLanguage): Promise<MessageMap> {
  if (locale === 'zh-CN') {
    const mod = await import('~/modules/lang/zh-CN.json')
    return (mod.default ?? mod) as MessageMap
  }
  const mod = await import('~/modules/lang/en-US.json')
  return (mod.default ?? mod) as MessageMap
}

function readPreferredCoreBoxLocale(): SupportedLanguage {
  const startupLocale = getStartupContextSnapshot()?.locale
  const persisted = (appSetting as { lang?: { followSystem?: boolean; locale?: string } })?.lang
  if (persisted?.followSystem === false && persisted?.locale) {
    const resolved = resolveSupportedLocale(persisted.locale)
    if (resolved) return resolved
  }
  if (startupLocale) {
    const resolved = resolveSupportedLocale(startupLocale)
    if (resolved) return resolved
  }
  const browser = hasNavigator() ? navigator.language : undefined
  return resolveSupportedLocale(persisted?.locale) ?? resolveSupportedLocale(browser) ?? 'en-US'
}

async function applyCoreBoxLocale(
  i18n: CoreBoxI18nInstance,
  locale: SupportedLanguage
): Promise<void> {
  if (!loadedLocales.has(locale)) {
    const messages = await fetchLocaleMessages(locale)
    i18n.global.setLocaleMessage(locale, messages)
    loadedLocales.add(locale)
  }
  i18n.global.locale.value = locale
  if (hasDocument() && document.documentElement) {
    document.documentElement.setAttribute('lang', locale)
  }
}

export async function setupCoreBoxI18n(): Promise<CoreBoxI18nInstance> {
  const initialLocale = readPreferredCoreBoxLocale()
  const i18n = createI18n({
    legacy: false,
    locale: initialLocale,
    fallbackLocale: initialLocale,
    messages: {}
  }) as CoreBoxI18nInstance

  await applyCoreBoxLocale(i18n, initialLocale)

  watch(
    () => {
      const lang = (appSetting as { lang?: { followSystem?: boolean; locale?: string } })?.lang
      return `${lang?.followSystem ?? true}:${lang?.locale ?? ''}`
    },
    () => {
      const next = readPreferredCoreBoxLocale()
      if (next !== i18n.global.locale.value) {
        void applyCoreBoxLocale(i18n, next)
      }
    }
  )

  return i18n
}
