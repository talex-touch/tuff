let runtimeEnv: Record<string, string | undefined> = {}

export const NEXUS_BASE_URL = 'https://tuff.tagzxia.com'
export const NEXUS_LOCAL_BASE_URL = 'http://localhost:3200'
export const TUFF_NEXUS_BASE_URL_ENV = 'TUFF_NEXUS_BASE_URL'

export function setRuntimeEnv(env: Record<string, string | undefined>): void {
  runtimeEnv = env ?? {}
}

export function getEnv(key: string): string | undefined {
  return runtimeEnv[key]
}

export function getEnvOrDefault(key: string, fallback: string): string {
  const value = runtimeEnv[key]
  return value && value.length > 0 ? value : fallback
}

export function parseBooleanFlag(value: string | undefined, fallback = false): boolean {
  if (!value) return fallback
  const n = value.trim().toLowerCase()
  if (n === '1' || n === 'true' || n === 'yes' || n === 'on') return true
  if (n === '0' || n === 'false' || n === 'no' || n === 'off') return false
  return fallback
}

export function getBooleanEnv(key: string, fallback = false): boolean {
  return parseBooleanFlag(getEnv(key), fallback)
}

export function hasWindow(): boolean {
  // eslint-disable-next-line no-restricted-syntax
  return typeof window !== 'undefined'
}

export function hasDocument(): boolean {
  // eslint-disable-next-line no-restricted-syntax
  return typeof document !== 'undefined'
}

export function hasNavigator(): boolean {
  // eslint-disable-next-line no-restricted-syntax
  return typeof navigator !== 'undefined'
}

export function resolveRuntimePlatform(input: { platform?: string; userAgent?: string } = {}) {
  const raw = String(
    input.platform ??
      // eslint-disable-next-line no-restricted-syntax
      (hasNavigator() ? navigator.platform || navigator.userAgent : '')
  ).toLowerCase()
  if (raw.includes('mac') || raw.includes('darwin')) return 'darwin' as const
  if (raw.includes('win')) return 'win32' as const
  if (raw.includes('linux')) return 'linux' as const
  return 'unknown' as const
}

export function isBrowserRuntime(): boolean {
  return hasWindow() && hasDocument()
}

export function isNodeRuntime(): boolean {
  return false
}

export function isElectronRuntime(): boolean {
  return hasWindow() && Boolean((window as Window & { electron?: unknown }).electron)
}

export function isElectronRenderer(): boolean {
  return isElectronRuntime()
}

export function isElectronMain(): boolean {
  return false
}

export function isDevEnv(): boolean {
  return Boolean(runtimeEnv.DEV)
}

export function isProdEnv(): boolean {
  return !isDevEnv()
}

export function normalizeBaseUrl(input: string): string {
  return String(input || '').replace(/\/+$/, '')
}

export function getTuffBaseUrl(): string {
  return normalizeBaseUrl(getEnv(TUFF_NEXUS_BASE_URL_ENV) || NEXUS_BASE_URL)
}

export function getTelemetryApiBase(): string {
  return getTuffBaseUrl()
}

export function getTpexApiBase(): string {
  return getTuffBaseUrl()
}

export function resolveTuffNexusBaseUrl(): string {
  return getTuffBaseUrl()
}
