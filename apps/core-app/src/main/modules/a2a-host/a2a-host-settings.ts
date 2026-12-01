/**
 * Persisted settings and failure codes for Tuff's local A2A host.
 *
 * Security invariant (PRD-QUALITY-BASELINE.md §4.3):
 * - No credential is ever persisted in ordinary JSON settings. The Bearer token
 *   lives strictly in `secure-store.ts` (`local-secret`) under `A2A_HOST_TOKEN_REF`.
 * - Off is the default: fresh installations never bind a socket or mint a token.
 */

import {
  A2aHostFailureCode,
  type A2aHostFailureCodeValue
} from '@talex-touch/utils/transport/sdk/domains/a2a-host'

export const A2A_HOST_DEFAULT_PORT = 43120
export const MIN_A2A_HOST_PORT = 1024
export const MAX_A2A_HOST_PORT = 65535

/** Main-storage key for non-secret A2A host settings (enabled, port, per-skill flags). */
export const A2A_HOST_STORAGE_KEY = 'a2a-host'

/** Secure-store key and purpose for the bearer token; never written to plain JSON. */
export const A2A_HOST_TOKEN_REF = 'a2a.host.token'
export const A2A_HOST_TOKEN_PURPOSE = 'a2a-host-token'

export const A2A_HOST_SERVER_VERSION = '1.0.0'

export const A2AHostFailureCode = A2aHostFailureCode

export type A2AHostFailureCodeValue = A2aHostFailureCodeValue

export interface A2AHostSettings {
  enabled: boolean
  port: number
  /** Per-skill overrides; absent key falls back to the skill spec's `defaultEnabled`. */
  skills: Record<string, boolean>
}

export const DEFAULT_A2A_HOST_SETTINGS: A2AHostSettings = {
  enabled: false,
  port: A2A_HOST_DEFAULT_PORT,
  skills: {}
}

export function resolveA2AHostPort(value: unknown): number {
  const candidate = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(candidate) &&
    candidate >= MIN_A2A_HOST_PORT &&
    candidate <= MAX_A2A_HOST_PORT
    ? candidate
    : A2A_HOST_DEFAULT_PORT
}

function normalizeSkillOverrides(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const overrides: Record<string, boolean> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!key) continue
    if (typeof entry === 'boolean') overrides[key] = entry
  }
  return overrides
}

/**
 * Normalizes a persisted settings document. Deliberately ignores any stray
 * `token` field so credentials never migrate into or out of plain JSON.
 */
export function normalizeA2AHostSettings(value: unknown): A2AHostSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_A2A_HOST_SETTINGS, skills: {} }
  }
  const record = value as Record<string, unknown>
  return {
    enabled: record.enabled === true,
    port: resolveA2AHostPort(record.port),
    skills: normalizeSkillOverrides(record.skills)
  }
}

export function formatA2AHostListenFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code
  if (code === 'EADDRINUSE') {
    return `${A2AHostFailureCode.PortInUse}: port is already in use`
  }
  if (code === 'EACCES') {
    return `${A2AHostFailureCode.PortNotPermitted}: permission denied for port`
  }
  return `${A2AHostFailureCode.ListenFailed}: ${
    error instanceof Error ? error.message : String(error)
  }`
}

export function formatA2AHostUnsavedStartFailure(failure: string): string {
  return `${failure}\n${A2AHostFailureCode.SettingsNotSaved}`
}
