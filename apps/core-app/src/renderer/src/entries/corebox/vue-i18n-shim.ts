import type { App, Ref } from 'vue'
import { inject, ref } from 'vue'

type MessageTree = Record<string, unknown>

export interface CoreBoxI18nGlobal {
  locale: Ref<string>
  fallbackLocale: Ref<string>
  setLocaleMessage: (locale: string, messages: MessageTree) => void
  getLocaleMessage: (locale: string) => MessageTree
  t: (
    key: string,
    paramsOrFallback?: Record<string, unknown> | string | number,
    fallback?: string
  ) => string
  te: (key: string) => boolean
}

export interface CoreBoxI18n {
  global: CoreBoxI18nGlobal
  install: (app: App) => void
}

const I18N_SYMBOL = Symbol.for('tuff.corebox.i18n')
let activeGlobalI18n: CoreBoxI18nGlobal | null = null

function lookupMessage(messages: MessageTree | undefined, key: string): string | null {
  if (!messages) return null
  const direct = messages[key]
  if (typeof direct === 'string') return direct

  const parts = key.split('.')
  let current: unknown = messages
  for (let i = 0; i < parts.length; i++) {
    if (!current || typeof current !== 'object') return null
    current = (current as Record<string, unknown>)[parts[i]!]
  }
  return typeof current === 'string' ? current : null
}

function formatMessage(template: string, params?: Record<string, unknown> | number): string {
  let resolved = template
  if (resolved.includes('|')) {
    const forms = resolved.split('|').map((part) => part.trim())
    const count =
      typeof params === 'number'
        ? params
        : typeof params?.count === 'number'
          ? params.count
          : typeof params?.n === 'number'
            ? params.n
            : 1
    if (forms.length === 2) {
      resolved = count === 1 ? forms[0]! : forms[1]!
    } else if (forms.length >= 3) {
      resolved = count === 0 ? forms[0]! : count === 1 ? forms[1]! : forms[2]!
    }
  }

  if (params && typeof params === 'object') {
    return resolved.replace(/\{(\w+)\}/g, (_match, name: string) => {
      const val = params[name]
      return val === undefined || val === null ? `{${name}}` : String(val)
    })
  }
  if (typeof params === 'number') {
    return resolved.replace(/\{(count|n)\}/g, String(params))
  }
  return resolved
}

export function createI18n(options: {
  legacy?: boolean
  locale?: string
  fallbackLocale?: string
  messages?: Record<string, MessageTree>
}): CoreBoxI18n {
  const locale = ref(options.locale ?? 'zh-CN')
  const fallbackLocale = ref(options.fallbackLocale ?? 'en-US')
  const store = new Map<string, MessageTree>()

  if (options.messages) {
    for (const [lang, tree] of Object.entries(options.messages)) {
      store.set(lang, tree)
    }
  }

  const te = (key: string): boolean => {
    return (
      lookupMessage(store.get(locale.value), key) !== null ||
      lookupMessage(store.get(fallbackLocale.value), key) !== null
    )
  }

  const t = (
    key: string,
    paramsOrFallback?: Record<string, unknown> | string | number,
    fallback?: string
  ): string => {
    const raw =
      lookupMessage(store.get(locale.value), key) ??
      lookupMessage(store.get(fallbackLocale.value), key)
    if (raw === null) {
      if (typeof paramsOrFallback === 'string') return paramsOrFallback
      if (typeof fallback === 'string') return fallback
      return key
    }
    if (typeof paramsOrFallback === 'object' || typeof paramsOrFallback === 'number') {
      return formatMessage(raw, paramsOrFallback)
    }
    return raw
  }

  const global: CoreBoxI18nGlobal = {
    locale,
    fallbackLocale,
    setLocaleMessage(lang: string, messages: MessageTree) {
      store.set(lang, messages)
    },
    getLocaleMessage(lang: string) {
      return store.get(lang) ?? {}
    },
    t,
    te
  }

  activeGlobalI18n = global

  return {
    global,
    install(app: App) {
      app.provide(I18N_SYMBOL, global)
      ;(app.config.globalProperties as Record<string, unknown>).$t = t
    }
  }
}

export function useI18n(): CoreBoxI18nGlobal {
  const injected = inject<CoreBoxI18nGlobal | null>(I18N_SYMBOL, null)
  if (injected) return injected
  if (activeGlobalI18n) return activeGlobalI18n
  return createI18n({}).global
}
