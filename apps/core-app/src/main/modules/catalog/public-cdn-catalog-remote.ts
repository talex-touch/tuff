import {
  APP_PRIOR_CATALOG_MAX_MANIFEST_BYTES,
  APP_PRIOR_CATALOG_MAX_PACK_BYTES,
  APP_PRIOR_CATALOG_PUBLIC_MIRRORS,
  buildAppPriorCatalogManifestUrl,
  buildAppPriorCatalogPackUrl,
  type CatalogManifestV1
} from '@talex-touch/utils/i18n'
import {
  CatalogContractError,
  CATALOG_ERROR_CODES,
  normalizeCatalogManifest
} from '@talex-touch/utils/i18n'
import { getNetworkService } from '../network'
import type { NetworkRequestOptions } from '@talex-touch/utils/network'
import type { Readable } from 'node:stream'
import { Buffer } from 'node:buffer'

export interface PublicCdnCatalogStreamResponse {
  status: number
  statusText: string
  headers: Record<string, string>
  url: string
  stream: Readable
}

export interface PublicCdnCatalogNetwork {
  requestStream(options: NetworkRequestOptions): Promise<PublicCdnCatalogStreamResponse>
}

export interface PublicCdnCatalogRemoteDependencies {
  network?: PublicCdnCatalogNetwork
  mirrors?: readonly string[]
}

export type PublicCdnManifestResult =
  | { status: 'updated'; bytes: Uint8Array; etag: string | null; mirror: string }
  | { status: 'not-modified'; etag: string | null; mirror: string }

export interface AppPriorCatalogRemote {
  fetchLatestManifest(etag?: string): Promise<PublicCdnManifestResult>
  fetchPack(manifest: CatalogManifestV1): Promise<Uint8Array>
}

export class PublicCdnCatalogRemote implements AppPriorCatalogRemote {
  private readonly network: PublicCdnCatalogNetwork
  private readonly mirrors: readonly string[]

  constructor(dependencies: PublicCdnCatalogRemoteDependencies = {}) {
    this.network = dependencies.network ?? getNetworkService()
    this.mirrors = dependencies.mirrors ?? APP_PRIOR_CATALOG_PUBLIC_MIRRORS
  }

  async fetchLatestManifest(etag?: string): Promise<PublicCdnManifestResult> {
    let lastSizeError: CatalogContractError | null = null
    for (const mirror of this.mirrors) {
      try {
        const response = await this.network.requestStream({
          method: 'GET',
          url: buildAppPriorCatalogManifestUrl(mirror),
          headers: {
            Accept: 'application/json',
            ...(etag ? { 'If-None-Match': etag } : {})
          },
          timeoutMs: 10_000,
          responseType: 'stream',
          validateStatus: [200, 304]
        })
        const responseEtag = readHeader(response.headers, 'etag')
        if (response.status === 304) {
          response.stream.destroy()
          return { status: 'not-modified', etag: responseEtag ?? etag ?? null, mirror }
        }
        if (response.status < 200 || response.status >= 300) {
          response.stream.destroy()
          throw new Error(`HTTP_${response.status}`)
        }
        assertBoundedContentLength(
          response,
          APP_PRIOR_CATALOG_MAX_MANIFEST_BYTES,
          CATALOG_ERROR_CODES.manifestTooLarge
        )
        return {
          status: 'updated',
          bytes: await readBounded(
            response.stream,
            APP_PRIOR_CATALOG_MAX_MANIFEST_BYTES,
            CATALOG_ERROR_CODES.manifestTooLarge
          ),
          etag: responseEtag,
          mirror
        }
      } catch (error) {
        if (
          error instanceof CatalogContractError &&
          error.code === CATALOG_ERROR_CODES.manifestTooLarge
        ) {
          lastSizeError = error
        }
      }
    }
    if (lastSizeError) throw lastSizeError
    throw new CatalogContractError(
      CATALOG_ERROR_CODES.remoteUnavailable,
      'App prior catalog mirrors are unavailable'
    )
  }

  async fetchPack(manifest: CatalogManifestV1): Promise<Uint8Array> {
    const normalized = normalizeCatalogManifest(manifest)
    if (normalized.type !== 'app-prior-catalog' || normalized.payloadEncryption !== undefined) {
      throw new CatalogContractError(
        CATALOG_ERROR_CODES.typeUnsupported,
        'Manifest is not a public app prior catalog'
      )
    }
    if (normalized.payloadBytes > APP_PRIOR_CATALOG_MAX_PACK_BYTES) {
      throw new CatalogContractError(
        CATALOG_ERROR_CODES.payloadTooLarge,
        'App prior catalog pack exceeds the supported byte limit'
      )
    }
    let lastSizeError: CatalogContractError | null = null
    for (const mirror of this.mirrors) {
      try {
        const response = await this.network.requestStream({
          method: 'GET',
          url: buildAppPriorCatalogPackUrl(mirror, normalized.version, normalized.payloadSha256),
          headers: { Accept: 'application/json' },
          timeoutMs: 10_000,
          responseType: 'stream'
        })
        if (response.status < 200 || response.status >= 300) {
          response.stream.destroy()
          throw new Error(`HTTP_${response.status}`)
        }
        assertBoundedContentLength(
          response,
          APP_PRIOR_CATALOG_MAX_PACK_BYTES,
          CATALOG_ERROR_CODES.payloadTooLarge
        )
        return await readBounded(
          response.stream,
          APP_PRIOR_CATALOG_MAX_PACK_BYTES,
          CATALOG_ERROR_CODES.payloadTooLarge
        )
      } catch (error) {
        if (
          error instanceof CatalogContractError &&
          error.code === CATALOG_ERROR_CODES.payloadTooLarge
        ) {
          lastSizeError = error
        }
      }
    }
    if (lastSizeError) throw lastSizeError
    throw new CatalogContractError(
      CATALOG_ERROR_CODES.remoteUnavailable,
      'App prior catalog pack mirrors are unavailable'
    )
  }
}

function readHeader(headers: Record<string, string> | undefined, name: string): string | null {
  if (!headers) return null
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && typeof value === 'string' && value.length > 0) {
      return value
    }
  }
  return null
}

function assertBoundedContentLength(
  response: PublicCdnCatalogStreamResponse,
  maxBytes: number,
  overflowCode:
    | typeof CATALOG_ERROR_CODES.manifestTooLarge
    | typeof CATALOG_ERROR_CODES.payloadTooLarge
): void {
  const raw = readHeader(response.headers, 'content-length')
  if (raw === null) return
  if (!/^\d+$/.test(raw)) {
    response.stream.destroy()
    throw new CatalogContractError(
      CATALOG_ERROR_CODES.remoteUnavailable,
      'Catalog response length is invalid'
    )
  }
  const value = Number(raw)
  if (Number.isSafeInteger(value) && value > maxBytes) {
    response.stream.destroy()
    throw new CatalogContractError(
      overflowCode,
      'Catalog response exceeds the supported byte limit'
    )
  }
}

async function readBounded(
  stream: Readable,
  maxBytes: number,
  overflowCode:
    | typeof CATALOG_ERROR_CODES.manifestTooLarge
    | typeof CATALOG_ERROR_CODES.payloadTooLarge
): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
      total += chunk.byteLength
      if (total > maxBytes) {
        stream.destroy()
        throw new CatalogContractError(
          overflowCode,
          'Catalog response exceeds the supported byte limit'
        )
      }
      chunks.push(chunk)
    }
  } catch (error) {
    if (error instanceof CatalogContractError) throw error
    throw new CatalogContractError(
      CATALOG_ERROR_CODES.remoteUnavailable,
      'Catalog response stream failed'
    )
  }
  return Buffer.concat(chunks, total)
}
