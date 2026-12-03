import type { H3Event } from 'h3'
import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { getQuery } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { readCloudflareBindings } from './cloudflare'
import { isLocalDevelopmentRuntime, selectRuntimeCredential } from './runtimeCredentialPolicy'
import { deriveSecureCredentialKey } from './secureCredentialStore'

interface ReleaseDownloadRuntimeConfig {
  releaseDownload?: {
    secret?: string
    fallbackSecret?: string
    signedTtlSeconds?: number
    allowUnsignedFallback?: boolean
  }
}

interface ReleaseDownloadSignatureInput {
  tag: string
  platform: string
  arch: string
  exp: number
}

export interface ReleaseDownloadQuerySignature {
  exp: number
  sig: string
}

const DEFAULT_SIGNED_TTL_SECONDS = 15 * 60
const MIN_SIGNED_TTL_SECONDS = 60
const MAX_SIGNED_TTL_SECONDS = 24 * 60 * 60

function normalizeTtlSeconds(value: unknown): number {
  const ttl = Number(value)
  if (!Number.isFinite(ttl) || ttl <= 0) {
    return DEFAULT_SIGNED_TTL_SECONDS
  }
  return Math.max(MIN_SIGNED_TTL_SECONDS, Math.min(MAX_SIGNED_TTL_SECONDS, Math.floor(ttl)))
}

/**
 * The HMAC key for signed download URLs.
 *
 * A dedicated `RELEASE_DOWNLOAD_SIGNING_SECRET` is used verbatim, so rotating it is predictable.
 * Absent one, the key is an HKDF subkey of `AUTH_SECRET` rather than `AUTH_SECRET` itself: that
 * value also signs user sessions and backs the doc-analytics token, and one secret serving three
 * trust domains means any single disclosure compromises all three.
 */
function resolveSigningKey(
  event: H3Event,
  runtimeConfig: ReleaseDownloadRuntimeConfig,
): Buffer | null {
  const bindings = readCloudflareBindings(event)
  const rawDedicated = selectRuntimeCredential(bindings, bindings?.RELEASE_DOWNLOAD_SIGNING_SECRET, [
    runtimeConfig.releaseDownload?.secret,
    process.env.RELEASE_DOWNLOAD_SIGNING_SECRET,
  ])
  const dedicated = typeof rawDedicated === 'string' ? rawDedicated.trim() : ''
  if (dedicated)
    return Buffer.from(dedicated, 'utf-8')

  const rawFallback = selectRuntimeCredential(bindings, bindings?.AUTH_SECRET, [
    runtimeConfig.releaseDownload?.fallbackSecret,
    process.env.AUTH_SECRET,
  ])
  const fallback = typeof rawFallback === 'string' ? rawFallback.trim() : ''
  if (!fallback)
    return null

  return deriveSecureCredentialKey(Buffer.from(fallback, 'utf-8'), {
    saltPrefix: 'tuff-release-download-signing:',
    authRef: 'auth-secret-fallback',
    info: 'release-download-signing:v1',
  })
}

function parseOptionalBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean')
    return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true')
      return true
    if (normalized === 'false')
      return false
  }
  return null
}

function resolveAllowUnsignedFallback(
  event: H3Event,
  runtimeConfig: ReleaseDownloadRuntimeConfig,
): boolean {
  const bindings = readCloudflareBindings(event)
  const fromBinding = parseOptionalBoolean(bindings?.RELEASE_DOWNLOAD_ALLOW_UNSIGNED_FALLBACK)
  if (fromBinding !== null)
    return fromBinding

  const fromEnv = parseOptionalBoolean(process.env.RELEASE_DOWNLOAD_ALLOW_UNSIGNED_FALLBACK)
  if (fromEnv !== null)
    return fromEnv

  const localDev = isLocalDevelopmentRuntime(bindings?.NEXUS_LOCAL_PAGES_PREVIEW, bindings)
  if (!localDev)
    return false

  const fromConfig = parseOptionalBoolean(runtimeConfig.releaseDownload?.allowUnsignedFallback)
  return fromConfig ?? true
}

function resolveConfig(event: H3Event): {
  signingKey: Buffer | null
  signedTtlSeconds: number
  allowUnsignedFallback: boolean
} {
  const bindings = readCloudflareBindings(event)
  const runtimeConfig = useRuntimeConfig(event) as ReleaseDownloadRuntimeConfig
  return {
    signingKey: resolveSigningKey(event, runtimeConfig),
    signedTtlSeconds: normalizeTtlSeconds(
      bindings?.RELEASE_DOWNLOAD_SIGNED_TTL_SECONDS
      ?? runtimeConfig.releaseDownload?.signedTtlSeconds
      ?? process.env.RELEASE_DOWNLOAD_SIGNED_TTL_SECONDS,
    ),
    allowUnsignedFallback: resolveAllowUnsignedFallback(event, runtimeConfig),
  }
}

function buildPayload(input: ReleaseDownloadSignatureInput): string {
  return `${input.tag}:${input.platform}:${input.arch}:${input.exp}`
}

function signPayload(signingKey: Buffer, payload: string): string {
  return createHmac('sha256', signingKey).update(payload).digest('hex')
}

export function createSignedReleaseDownloadPath(
  event: H3Event,
  input: {
    tag: string
    platform: string
    arch: string
    ttlSeconds?: number
  }
): string | null {
  const config = resolveConfig(event)
  if (!config.signingKey) {
    return null
  }

  const ttlSeconds = normalizeTtlSeconds(input.ttlSeconds ?? config.signedTtlSeconds)
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds
  const payload: ReleaseDownloadSignatureInput = {
    tag: input.tag,
    platform: input.platform,
    arch: input.arch,
    exp
  }
  const sig = signPayload(config.signingKey, buildPayload(payload))
  return `/api/releases/${input.tag}/download/${input.platform}/${input.arch}?exp=${exp}&sig=${sig}`
}

export function parseReleaseDownloadQuerySignature(
  event: H3Event
): ReleaseDownloadQuerySignature | null {
  const query = getQuery(event)
  const expRaw = query.exp
  const sigRaw = query.sig
  if (typeof expRaw !== 'string' || typeof sigRaw !== 'string') {
    return null
  }
  const exp = Number.parseInt(expRaw, 10)
  if (!Number.isFinite(exp) || exp <= 0) {
    return null
  }
  const sig = sigRaw.trim().toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(sig)) {
    return null
  }
  return { exp, sig }
}

export function verifyReleaseDownloadSignature(
  event: H3Event,
  input: {
    tag: string
    platform: string
    arch: string
    signature: ReleaseDownloadQuerySignature
  }
): { valid: boolean; reason?: 'missing-secret' | 'expired' | 'mismatch' } {
  const config = resolveConfig(event)
  if (!config.signingKey) {
    return { valid: false, reason: 'missing-secret' }
  }

  const now = Math.floor(Date.now() / 1000)
  if (input.signature.exp < now) {
    return { valid: false, reason: 'expired' }
  }

  const expected = signPayload(
    config.signingKey,
    buildPayload({
      tag: input.tag,
      platform: input.platform,
      arch: input.arch,
      exp: input.signature.exp
    })
  )

  const actualBuffer = Buffer.from(input.signature.sig, 'utf8')
  const expectedBuffer = Buffer.from(expected, 'utf8')
  if (actualBuffer.length !== expectedBuffer.length) {
    return { valid: false, reason: 'mismatch' }
  }
  if (!timingSafeEqual(actualBuffer, expectedBuffer)) {
    return { valid: false, reason: 'mismatch' }
  }

  return { valid: true }
}

export function isUnsignedFallbackAllowed(event: H3Event): boolean {
  return resolveConfig(event).allowUnsignedFallback
}
