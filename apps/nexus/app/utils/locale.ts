import type { AppLocale, ShortLocale } from '@talex-touch/utils/i18n'
import {
  DEFAULT_APP_LOCALE,
  isShortLocale,
  normalizeLocale as normalizeSharedLocale,
  toShortLocale,
} from '@talex-touch/utils/i18n'

export { isShortLocale }
export type { AppLocale, ShortLocale }

/**
 * Normalizes a locale tag (e.g. `zh`, `zh-CN`, `zh-Hant`, `zh_CN`, `en`, `en-GB`) to Nexus's
 * supported short locale (`'zh' | 'en'`), or `null` when unrecognized.
 */
export function normalizeNexusLocale(input?: string | null): ShortLocale | null {
  if (typeof input !== 'string')
    return null
  const normalized = normalizeSharedLocale(input)
  return normalized ? toShortLocale(normalized) : null
}

/**
 * Resolves any locale string to the canonical BCP-47 AppLocale (`'zh-CN' | 'en-US'`),
 * defaulting to `'en-US'` when empty or unrecognized.
 */
export function resolveNexusAppLocale(input?: string | null): AppLocale {
  if (typeof input !== 'string')
    return DEFAULT_APP_LOCALE
  return normalizeSharedLocale(input) ?? DEFAULT_APP_LOCALE
}

/**
 * Resolves any locale string to Nexus's short locale (`'zh' | 'en'`),
 * defaulting to `'en'` when empty or unrecognized.
 */
export function resolveNexusShortLocale(input?: string | null): ShortLocale {
  return toShortLocale(resolveNexusAppLocale(input))
}

/**
 * Returns `true` when `input` normalizes to Chinese (`zh`, `zh-CN`, `zh-Hant`, `zh_CN`, etc.).
 */
export function isZhLocale(input?: string | null): boolean {
  return resolveNexusShortLocale(input) === 'zh'
}
