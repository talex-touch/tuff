import { useCallback } from 'react'
import { translate } from '@/i18n'
import { useCompanionStore } from '@/stores/companion'
import { useThemePalette } from '@/theme/tokens'

export function useTuffTheme() {
  const themeMode = useCompanionStore(s => s.themeMode)
  return useThemePalette(themeMode)
}

export function useI18n() {
  const locale = useCompanionStore(s => s.locale)
  const setLocale = useCompanionStore(s => s.setLocale)
  const t = useCallback(
    (key: string, params?: Record<string, string | number>) => translate(locale, key, params),
    [locale],
  )
  return { t, locale, setLocale }
}
