import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { computed, ref } from 'vue'
import { syncNativeStatusBar } from '@/platform/native-bridge'

export type ThemePreference = 'system' | 'light' | 'dark'

const THEME_STORAGE_KEY = 'tuff-mobile-theme'

function readInitialPreference(): ThemePreference {
  if (!hasWindow())
    return 'dark'
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'system' || saved === 'light' || saved === 'dark')
      return saved
  }
  catch {
    // Ignore storage errors.
  }
  return 'system'
}

const preference = ref<ThemePreference>(readInitialPreference())
const systemDark = ref<boolean>(readSystemDark())

function readSystemDark(): boolean {
  if (!hasWindow() || typeof window.matchMedia !== 'function')
    return true
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

let mediaBound = false

function bindSystemMediaListener(): void {
  if (mediaBound || !hasWindow() || typeof window.matchMedia !== 'function')
    return
  mediaBound = true
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const update = (e: MediaQueryListEvent) => {
    systemDark.value = e.matches
    if (preference.value === 'system')
      applyTheme('system')
  }
  if (typeof mq.addEventListener === 'function')
    mq.addEventListener('change', update)
}

export function resolveDark(pref: ThemePreference = preference.value): boolean {
  if (pref === 'dark')
    return true
  if (pref === 'light')
    return false
  return systemDark.value
}

export function applyTheme(pref: ThemePreference = preference.value): void {
  bindSystemMediaListener()
  const dark = resolveDark(pref)
  if (hasDocument()) {
    const root = document.documentElement
    root.classList.toggle('dark', dark)
    root.setAttribute('data-theme', dark ? 'dark' : 'light')
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta)
      meta.setAttribute('content', dark ? '#0a0a0a' : '#f8f9fb')
  }
  void syncNativeStatusBar(dark)
}

export function useTheme() {
  const isDark = computed(() => resolveDark(preference.value))

  function setTheme(next: ThemePreference): void {
    preference.value = next
    if (hasWindow()) {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next)
      }
      catch {
        // Ignore storage errors.
      }
    }
    applyTheme(next)
  }

  function toggleTheme(): void {
    setTheme(isDark.value ? 'light' : 'dark')
  }

  return {
    preference,
    isDark,
    setTheme,
    toggleTheme,
  }
}
