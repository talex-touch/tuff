import enUS from './en-US.json'
import zhCN from './zh-CN.json'

export type AppLocale = 'zh-CN' | 'en-US'

const DICTS: Record<AppLocale, Record<string, unknown>> = {
  'zh-CN': zhCN,
  'en-US': enUS,
}

function resolvePath(dict: Record<string, unknown>, key: string): string | null {
  const parts = key.split('.')
  let cursor: unknown = dict
  for (const part of parts) {
    if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor))
      return null
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return typeof cursor === 'string' ? cursor : null
}

export function translate(
  locale: AppLocale,
  key: string,
  params?: Record<string, string | number>,
): string {
  const template = resolvePath(DICTS[locale], key)
    ?? resolvePath(DICTS['en-US'], key)
    ?? key
  if (!params)
    return template
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = params[name]
    return value === undefined ? `{${name}}` : String(value)
  })
}

export function detectDefaultLocale(): AppLocale {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().locale?.toLowerCase() ?? ''
    if (resolved.startsWith('zh'))
      return 'zh-CN'
  }
  catch {
    // Fallback to zh-CN when Intl locale is unavailable.
  }
  return 'zh-CN'
}
