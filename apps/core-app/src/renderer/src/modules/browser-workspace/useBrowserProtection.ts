import type {
  BrowserDarkModeMode,
  BrowserProtectionState
} from '@talex-touch/utils/transport/sdk/domains/browser'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { createBrowserSdk } from '@talex-touch/utils/transport/sdk/domains/browser'
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'

let sdk: ReturnType<typeof createBrowserSdk> | undefined
function browserSdk(): ReturnType<typeof createBrowserSdk> {
  if (!sdk) sdk = createBrowserSdk(useTuffTransport())
  return sdk
}

const state = shallowRef<BrowserProtectionState | null>(null)
const loading = ref(true)
const pending = ref(false)
const error = ref('')
let consumers = 0
let refreshRun = 0
let unsubscribe: (() => void) | undefined

function isProtectionState(value: unknown): value is BrowserProtectionState {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<BrowserProtectionState>
  return (
    typeof candidate.revision === 'number' &&
    Boolean(candidate.adblock) &&
    typeof candidate.adblock?.enabled === 'boolean' &&
    Boolean(candidate.darkMode) &&
    typeof candidate.darkMode?.mode === 'string'
  )
}

function applyState(next: unknown): void {
  if (!isProtectionState(next)) return
  if (state.value && next.revision <= state.value.revision) return
  state.value = next
  loading.value = false
}

export function isHostInProtectionList(
  host: string | null | undefined,
  list: readonly string[] | undefined
): boolean {
  if (!host || !list?.length) return false
  const normalized = host.trim().toLowerCase().replace(/\.+$/, '')
  if (!normalized) return false
  return list.some((entry) => normalized === entry || normalized.endsWith(`.${entry}`))
}

async function refresh(): Promise<void> {
  const run = ++refreshRun
  loading.value = !state.value
  error.value = ''
  try {
    const next = await browserSdk().getProtectionState()
    if (consumers === 0 || run !== refreshRun) return
    applyState(next)
  } catch (failure) {
    if (consumers === 0 || run !== refreshRun) return
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    if (consumers > 0 && run === refreshRun) loading.value = false
  }
}

async function mutate(action: () => Promise<BrowserProtectionState>): Promise<boolean> {
  refreshRun += 1
  pending.value = true
  error.value = ''
  try {
    applyState(await action())
    return true
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
    return false
  } finally {
    pending.value = false
  }
}

export function resetBrowserProtectionForTests(): void {
  refreshRun += 1
  unsubscribe?.()
  unsubscribe = undefined
  sdk = undefined
  consumers = 0
  state.value = null
  loading.value = true
  pending.value = false
  error.value = ''
}

export function useBrowserProtection() {
  onMounted(() => {
    consumers += 1
    if (consumers > 1) return
    unsubscribe = browserSdk().onProtectionChanged(applyState)
    void refresh()
  })

  onBeforeUnmount(() => {
    consumers = Math.max(0, consumers - 1)
    if (consumers > 0) return
    refreshRun += 1
    unsubscribe?.()
    unsubscribe = undefined
    state.value = null
    loading.value = true
    pending.value = false
    error.value = ''
  })

  return {
    state,
    loading,
    pending,
    error,
    refresh,
    setAdblockEnabled: (enabled: boolean) => mutate(() => browserSdk().setAdblockEnabled(enabled)),
    toggleAdblockHost: (host: string, disabled?: boolean) =>
      mutate(() => browserSdk().toggleAdblockHost(host, disabled)),
    setAdblockCustomRules: (rules: string[]) =>
      mutate(() => browserSdk().setAdblockCustomRules(rules)),
    setDarkMode: (mode: BrowserDarkModeMode) => mutate(() => browserSdk().setDarkMode(mode)),
    toggleDarkModeHost: (host: string, excluded?: boolean) =>
      mutate(() => browserSdk().toggleDarkModeHost(host, excluded))
  }
}
