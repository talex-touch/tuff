import { hasDocument } from '@talex-touch/utils/env'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import { computed, reactive, watchEffect } from 'vue'
import { useDark, usePreferredDark } from './vueuse-shim'

export type ThemeWindowPreference = 'pure' | 'refraction' | 'filter'
export type ThemeTransitionRoute = 'slide' | 'fade' | 'zoom'
export type ThemeMode = 'auto' | 'dark' | 'light'
export type ResolvedTheme = 'dark' | 'light'

export interface ThemeStyleState {
  theme: {
    window: ThemeWindowPreference
    style: { dark: boolean; auto: boolean }
    addon: { contrast: boolean; coloring: boolean }
    transition: { route: ThemeTransitionRoute }
  }
}

const STORAGE_THEME_STYLE = 'theme-style.ini'
const storageAppGet = defineRawEvent<{ key: string }, unknown>('storage:app:get')
const storageAppUpdated = defineRawEvent<void, AsyncIterable<{ name?: string; key?: string }>>(
  'storage:app:updated',
  { stream: { enabled: true } }
)

export function normalizeWindowPreference(value: unknown): ThemeWindowPreference {
  const n = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (n === 'pure' || n === 'default') return 'pure'
  if (n === 'filter') return 'filter'
  return 'refraction'
}

function normalizeThemeStyle(raw: unknown): ThemeStyleState {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const t =
    root.theme && typeof root.theme === 'object' ? (root.theme as Record<string, unknown>) : {}
  const s = t.style && typeof t.style === 'object' ? (t.style as Record<string, unknown>) : {}
  const a = t.addon && typeof t.addon === 'object' ? (t.addon as Record<string, unknown>) : {}
  const tr =
    t.transition && typeof t.transition === 'object'
      ? (t.transition as Record<string, unknown>)
      : {}
  const r = tr.route
  return {
    theme: {
      window: normalizeWindowPreference(t.window),
      style: {
        dark: typeof s.dark === 'boolean' ? s.dark : false,
        auto: typeof s.auto === 'boolean' ? s.auto : true
      },
      addon: {
        contrast: typeof a.contrast === 'boolean' ? a.contrast : false,
        coloring: typeof a.coloring === 'boolean' ? a.coloring : false
      },
      transition: { route: r === 'fade' || r === 'zoom' ? r : 'slide' }
    }
  }
}

const themeState = reactive<ThemeStyleState>(normalizeThemeStyle(null))

export const themeStyle = computed<ThemeStyleState>({
  get: () => themeState,
  set: (next) => {
    Object.assign(themeState, normalizeThemeStyle(next))
  }
})

export const isDark = useDark()
export const systemDarkMode = usePreferredDark()

export const themeMode = computed<ThemeMode>(() =>
  themeState.theme.style.auto ? 'auto' : themeState.theme.style.dark ? 'dark' : 'light'
)

export const resolvedTheme = computed<ResolvedTheme>(() =>
  themeMode.value === 'auto' ? (systemDarkMode.value ? 'dark' : 'light') : themeMode.value
)

watchEffect(() => {
  const dark = resolvedTheme.value === 'dark'
  if (isDark.value !== dark) isDark.value = dark
  if (hasDocument()) {
    const root = document.documentElement
    root.classList.toggle('dark', dark)
    root.classList.toggle('coloring', themeState.theme.addon.coloring)
    root.classList.toggle('contrast', themeState.theme.addon.contrast)
    root.dataset.theme = resolvedTheme.value
    root.dataset.txColoring = String(themeState.theme.addon.coloring)
    root.dataset.txContrast = themeState.theme.addon.contrast ? 'high' : 'normal'
    root.style.colorScheme = resolvedTheme.value
  }
})

let hydrated = false
function hydrateThemeStyle(): void {
  if (hydrated) return
  hydrated = true
  try {
    const transport = useTuffTransport()
    const apply = (raw: unknown) => {
      if (raw && typeof raw === 'object') Object.assign(themeState, normalizeThemeStyle(raw))
    }
    void transport
      .send(storageAppGet, { key: STORAGE_THEME_STYLE })
      .then(apply)
      .catch(() => {})
    void transport.stream(storageAppUpdated, undefined, {
      onData(payload) {
        if (payload?.name === STORAGE_THEME_STYLE || payload?.key === STORAGE_THEME_STYLE) {
          void transport
            .send(storageAppGet, { key: STORAGE_THEME_STYLE })
            .then(apply)
            .catch(() => {})
        }
      }
    })
  } catch {
    // ignore if transport is unavailable
  }
}

hydrateThemeStyle()
