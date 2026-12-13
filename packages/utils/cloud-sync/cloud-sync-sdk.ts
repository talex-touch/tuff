import { getTuffBaseUrl, normalizeBaseUrl } from '../env'
import type {
  ConflictItem,
  DeviceAttestPayload,
  DeviceAttestResponse,
  HandshakeResponse,
  KeyRegisterResponse,
  KeyringMeta,
  KeyringSecret,
  KeyRotateResponse,
  KeysIssueDeviceResponse,
  KeysListResponse,
  KeysRecoverDeviceResponse,
  PrepareBlobResponse,
  PrepareChunkedBlobResponse,
  PullResponse,
  PushResponse,
  QuotaInfo,
  QuotaValidateResponse,
  SyncBlobChunkDescriptor,
  SyncErrorCode,
  SyncItemInput,
  UploadChunkResponse,
  UploadResponse,
} from '../types/cloud-sync'

const DEFAULT_SYNC_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7

export interface CloudSyncSDKOptions {
  baseUrl?: string
  serviceBaseUrl?: string
  /**
   * @deprecated Use baseUrl or serviceBaseUrl instead.
   */
  apiBaseUrl?: string
  getAuthToken: () => string | Promise<string>
  refreshAuthToken?: (rejectedAuthorization: string) => Promise<string | null>
  signal?: AbortSignal
  timeoutMs?: number
  getDeviceId: () => string | Promise<string>
  fetch?: typeof fetch
  now?: () => number
  syncTokenCache?: { token?: string, expiresAt?: string }
  onSyncTokenUpdate?: (token: string, expiresAt: string) => void
  onHandshake?: (response: HandshakeResponse) => void
  onStepUpRequired?: () => string | null | Promise<string | null>
  formDataFactory?: () => FormData
}

export class CloudSyncError extends Error {
  status: number
  errorCode?: SyncErrorCode | string
  data?: unknown

  constructor(message: string, status: number, errorCode?: SyncErrorCode | string, data?: unknown) {
    super(message)
    this.name = 'CloudSyncError'
    this.status = status
    this.errorCode = errorCode
    this.data = data
  }
}

export class CloudSyncSDK {
  private baseUrl: string
  private getAuthToken: () => Promise<string>
  private refreshAuthToken?: CloudSyncSDKOptions['refreshAuthToken']
  private signal?: AbortSignal
  private timeoutMs?: number
  private getDeviceId: () => Promise<string>
  private fetchFn: typeof fetch | null
  private now: () => number
  private syncTokenCache: { token?: string, expiresAt?: string }
  private onSyncTokenUpdate?: (token: string, expiresAt: string) => void
  private onHandshake?: (response: HandshakeResponse) => void
  private onStepUpRequired?: () => string | null | Promise<string | null>
  private formDataFactory?: () => FormData
  private handshakePromise: Promise<HandshakeResponse> | null = null

  constructor(options: CloudSyncSDKOptions) {
    const baseUrl = options.baseUrl ?? options.serviceBaseUrl ?? options.apiBaseUrl ?? getTuffBaseUrl()
    this.baseUrl = normalizeBaseUrl(baseUrl)
    this.getAuthToken = async () => options.getAuthToken()
    this.refreshAuthToken = options.refreshAuthToken
    this.signal = options.signal
    this.timeoutMs = options.timeoutMs
    this.getDeviceId = async () => options.getDeviceId()
    this.fetchFn = options.fetch ?? (globalThis as any).fetch ?? null
    this.now = options.now ?? (() => Date.now())
    this.syncTokenCache = options.syncTokenCache ?? {}
    this.onSyncTokenUpdate = options.onSyncTokenUpdate
    this.onHandshake = options.onHandshake
    this.onStepUpRequired = options.onStepUpRequired
    this.formDataFactory = options.formDataFactory
  }

  async handshake(): Promise<HandshakeResponse> {
    if (this.handshakePromise)
      return this.handshakePromise

    this.handshakePromise = (async () => {
      const headers = await this.buildHeaders()
      const response = await this.request<HandshakeResponse>('/api/v1/sync/handshake', {
        method: 'POST',
        headers,
      })
      if (typeof response?.sync_token !== 'string' || !response.sync_token.trim())
        throw new CloudSyncError('Missing sync token in handshake', 502, 'SYNC_INVALID_RESPONSE')
      this.updateSyncToken(response.sync_token, response.sync_token_expires_at)
      try {
        this.onHandshake?.(response)
      } catch {
      }
      return response
    })()

    try {
      return await this.handshakePromise
    }
    finally {
      this.handshakePromise = null
    }
  }

  async push(items: SyncItemInput[]): Promise<PushResponse> {
    return this.requestWithSyncToken<PushResponse>('/api/v1/sync/push', {
      method: 'POST',
      json: { items },
    })
  }

  async pull(params?: { cursor?: number, limit?: number }): Promise<PullResponse> {
    const cursor = params?.cursor ?? 0
    const limit = params?.limit ?? 200
    const query = new URLSearchParams()
    query.set('cursor', String(cursor))
    query.set('limit', String(limit))
    return this.requestWithSyncToken<PullResponse>(`/api/v1/sync/pull?${query.toString()}`, {
      method: 'GET',
    })
  }

  async prepareBlob(opts: {
    itemId: string
    logicalVersion: string
    sha256: string
    sizeBytes: number
  }): Promise<PrepareBlobResponse> {
    return this.requestWithSyncToken<PrepareBlobResponse>('/api/v1/sync/blobs/prepare', {
      method: 'POST',
      json: {
        item_id: opts.itemId,
        logical_version: opts.logicalVersion,
        sha256: opts.sha256,
        size_bytes: opts.sizeBytes,
      },
    })
  }

  async prepareChunkedBlob(opts: {
    itemId: string
    logicalVersion: string
    sha256: string
    sizeBytes: number
    chunkSize: number
    chunks: SyncBlobChunkDescriptor[]
  }): Promise<PrepareChunkedBlobResponse> {
    return this.requestWithSyncToken<PrepareChunkedBlobResponse>('/api/v1/sync/blobs/prepare-chunked', {
      method: 'POST',
      json: {
        item_id: opts.itemId,
        logical_version: opts.logicalVersion,
        sha256: opts.sha256,
        size_bytes: opts.sizeBytes,
        chunk_size: opts.chunkSize,
        chunks: opts.chunks,
      },
    })
  }

  async uploadBlobChunk(file: Blob | File, opts: {
    sessionId: string
    index: number
    sha256: string
    sizeBytes: number
  }): Promise<UploadChunkResponse> {
    const formData = this.createFormData()
    formData.append('file', file, `chunk-${opts.index}`)
    formData.append('session_id', opts.sessionId)
    formData.append('index', String(opts.index))
    formData.append('sha256', opts.sha256)
    formData.append('size_bytes', String(opts.sizeBytes))
    return this.requestWithSyncToken<UploadChunkResponse>('/api/v1/sync/blobs/chunks/upload', {
      method: 'POST',
      body: formData,
    })
  }

  async commitBlobChunks(sessionId: string): Promise<UploadResponse> {
    return this.requestWithSyncToken<UploadResponse>('/api/v1/sync/blobs/chunks/commit', {
      method: 'POST',
      json: { session_id: sessionId },
    })
  }

  async uploadBlob(
    file: Blob | File,
    opts?: {
      filename?: string
      contentType?: string
      itemId?: string
      logicalVersion?: string
      sha256?: string
      sizeBytes?: number
    }
  ): Promise<UploadResponse> {
    const formData = this.createFormData()
    const name = opts?.filename ?? (file as File).name ?? 'blob'
    formData.append('file', file, name)
    if (opts?.itemId) formData.append('item_id', opts.itemId)
    if (opts?.logicalVersion) formData.append('logical_version', opts.logicalVersion)
    if (opts?.sha256) formData.append('sha256', opts.sha256)
    if (opts?.sizeBytes !== undefined) formData.append('size_bytes', String(opts.sizeBytes))
    return this.requestWithSyncToken<UploadResponse>('/api/v1/sync/blobs/upload', {
      method: 'POST',
      body: formData,
    })
  }

  async getQuotas(): Promise<QuotaInfo> {
    const headers = await this.buildHeaders()
    return this.request<QuotaInfo>('/api/v1/quotas', { method: 'GET', headers })
  }

  async validateQuotas(payload: { storage_bytes_delta: number, objects_delta: number }): Promise<QuotaValidateResponse> {
    const headers = await this.buildHeaders()
    return this.request<QuotaValidateResponse>('/api/v1/quotas/validate', {
      method: 'POST',
      headers,
      json: payload,
    })
  }

  async registerKey(payload: { key_type: string, encrypted_key: string, recovery_code_hash?: string | null }): Promise<KeyRegisterResponse> {
    const headers = await this.buildHeaders()
    return this.request<KeyRegisterResponse>('/api/v1/keys/register', {
      method: 'POST',
      headers,
      json: payload,
    })
  }

  async rotateKey(payload: { key_type: string, encrypted_key: string }): Promise<KeyRotateResponse> {
    const headers = await this.buildHeaders()
    return this.request<KeyRotateResponse>('/api/v1/keys/rotate', {
      method: 'POST',
      headers,
      json: payload,
    })
  }

  async listKeyrings(): Promise<KeyringMeta[]> {
    const headers = await this.buildHeaders()
    const response = await this.request<KeysListResponse>('/api/v1/keys/list', { method: 'GET', headers })
    return response.keyrings
  }

  async issueDeviceKey(payload: {
    target_device_id: string
    key_type: string
    encrypted_key: string
    recovery_code_hash?: string | null
  }, options?: { stepUpToken?: string | null }): Promise<KeysIssueDeviceResponse> {
    const request = async (stepUpToken?: string | null) => {
      const headers = await this.buildHeaders(
        stepUpToken ? { 'x-login-token': stepUpToken } : undefined,
      )
      return this.request<KeysIssueDeviceResponse>('/api/v1/keys/issue-device', {
        method: 'POST',
        headers,
        json: payload,
      })
    }

    try {
      return await request(options?.stepUpToken)
    }
    catch (error) {
      if (options?.stepUpToken || !this.isStepUpRequired(error)) {
        throw error
      }
      const fallbackToken = await this.tryRequestStepUpToken()
      if (!fallbackToken) {
        throw error
      }
      return await request(fallbackToken)
    }
  }

  async recoverDevice(payload: { recovery_code: string }, options?: { stepUpToken?: string | null }): Promise<KeyringSecret[]> {
    const request = async (stepUpToken?: string | null) => {
      const headers = await this.buildHeaders(
        stepUpToken ? { 'x-login-token': stepUpToken } : undefined,
      )
      const response = await this.request<KeysRecoverDeviceResponse>('/api/v1/keys/recover-device', {
        method: 'POST',
        headers,
        json: payload,
      })
      return response.keyrings
    }

    try {
      return await request(options?.stepUpToken)
    }
    catch (error) {
      if (options?.stepUpToken || !this.isStepUpRequired(error)) {
        throw error
      }
      const fallbackToken = await this.tryRequestStepUpToken()
      if (!fallbackToken) {
        throw error
      }
      return await request(fallbackToken)
    }
  }

  async attestDevice(payload: DeviceAttestPayload): Promise<DeviceAttestResponse> {
    const headers = await this.buildHeaders()
    return this.request<DeviceAttestResponse>('/api/v1/devices/attest', {
      method: 'POST',
      headers,
      json: payload,
    })
  }

  async downloadBlob(blobId: string): Promise<{
    data: ArrayBuffer
    contentType: string
    sha256: string | null
    sizeBytes: number | null
  }> {
    const path = `/api/v1/sync/blobs/${encodeURIComponent(blobId)}/download`
    const response = await this.withSession(headers => this.send(path, { method: 'GET', headers }))
    const data = await response.arrayBuffer()
    const length = response.headers.get('content-length')
    const sizeBytes = length === null ? null : Number(length)
    return {
      data,
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      sha256: response.headers.get('x-content-sha256'),
      sizeBytes: sizeBytes !== null && Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 ? sizeBytes : null,
    }
  }

  private requestWithSyncToken<T>(path: string, init: RequestInit & { json?: unknown }): Promise<T> {
    return this.withSession(headers => this.request<T>(path, { ...init, headers }))
  }

  private async withSession<T>(send: (headers: Headers) => Promise<T>): Promise<T> {
    const attempt = async (token: string) =>
      send(new Headers(await this.buildHeaders({ 'x-sync-token': token })))
    const syncToken = await this.ensureSession()
    try {
      return await attempt(syncToken)
    }
    catch (error) {
      if (!(error instanceof CloudSyncError)
        || (error.errorCode !== 'SYNC_INVALID_TOKEN' && error.errorCode !== 'SYNC_TOKEN_EXPIRED')) {
        throw error
      }
      if (this.syncTokenCache.token === syncToken) {
        delete this.syncTokenCache.token
        delete this.syncTokenCache.expiresAt
      }
      return attempt(await this.ensureSession())
    }
  }

  private async tryRequestStepUpToken(): Promise<string | null> {
    if (!this.onStepUpRequired) {
      return null
    }
    const token = await this.onStepUpRequired()
    if (typeof token !== 'string') {
      return null
    }
    const trimmed = token.trim()
    return trimmed || null
  }

  private isStepUpRequired(error: unknown): boolean {
    if (!(error instanceof CloudSyncError)) {
      return false
    }
    if (error.errorCode !== 'DEVICE_NOT_AUTHORIZED') {
      return false
    }
    const payloadMessage =
      error.data && typeof error.data === 'object' && 'message' in error.data
        ? typeof (error.data as { message?: unknown }).message === 'string'
            ? (error.data as { message: string }).message
            : ''
        : ''
    const detail = `${typeof error.message === 'string' ? error.message : ''} ${payloadMessage}`
    return /mf2a|step[-\s]?up/i.test(detail)
  }

  private async ensureSession(): Promise<string> {
    const cachedToken = this.syncTokenCache.token
    if (cachedToken && !this.isTokenExpired(this.syncTokenCache.expiresAt))
      return cachedToken
    const response = await this.handshake()
    return response.sync_token
  }

  private updateSyncToken(token: string, expiresAtInput?: string) {
    const expiresAt = expiresAtInput ?? new Date(this.now() + DEFAULT_SYNC_TOKEN_TTL_MS).toISOString()
    this.syncTokenCache.token = token
    this.syncTokenCache.expiresAt = expiresAt
    this.onSyncTokenUpdate?.(token, expiresAt)
  }

  private isTokenExpired(expiresAt?: string) {
    if (!expiresAt)
      return false
    const timestamp = Date.parse(expiresAt)
    return !Number.isFinite(timestamp) || timestamp <= this.now()
  }

  private createFormData(): FormData {
    if (this.formDataFactory)
      return this.formDataFactory()
    if (typeof FormData !== 'undefined')
      return new FormData()
    throw new Error('[CloudSyncSDK] FormData is not available. Provide formDataFactory in Node/Electron main.')
  }

  private async buildHeaders(extra?: Record<string, string>) {
    const token = await this.getAuthToken()
    const deviceId = await this.getDeviceId()
    const authHeader = token.startsWith('Bearer ') ? token : `Bearer ${token}`
    return {
      authorization: authHeader,
      'x-device-id': deviceId,
      ...(extra ?? {}),
    }
  }

  private async readErrorPayload(response: Response): Promise<{
    data?: { errorCode?: unknown }
    errorCode?: unknown
    statusMessage?: unknown
    message?: unknown
  } | null> {
    return await response.json().catch(async () => {
      await response.body?.cancel().catch(() => {})
      return null
    }) as {
      data?: { errorCode?: unknown }
      errorCode?: unknown
      statusMessage?: unknown
      message?: unknown
    } | null
  }

  private async awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal)
      return await promise
    if (signal.aborted) {
      // Observe the supplied promise so an already-started shared refresh cannot trigger
      // unhandledRejection when this caller exits early due to cancellation.
      promise.catch(() => {})
      throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
    }

    return await new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        (error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }

  private throwHttpError(
    status: number,
    payload: {
      data?: { errorCode?: unknown }
      errorCode?: unknown
      statusMessage?: unknown
      message?: unknown
    } | null,
  ): never {
    const code = payload?.data?.errorCode ?? payload?.errorCode
    const errorCode = typeof code === 'string' ? code : undefined
    const message = payload?.statusMessage ?? payload?.message
    throw new CloudSyncError(
      typeof message === 'string' ? message : errorCode ?? `Cloud sync HTTP ${status}`,
      status,
      errorCode,
      payload,
    )
  }

  private async send(path: string, init: RequestInit): Promise<Response> {
    const fetchFn = this.fetchFn ?? globalThis.fetch
    if (!fetchFn)
      throw new Error('[CloudSyncSDK] Fetch API not available. Provide fetch in options.')

    const headers = new Headers(init.headers)
    const deadline = this.timeoutMs ? AbortSignal.timeout(this.timeoutMs) : undefined
    const signal = this.signal && deadline ? AbortSignal.any([this.signal, deadline]) : this.signal ?? deadline
    const send = () => fetchFn(`${this.baseUrl}${path}`, { ...init, headers, signal, redirect: 'error' })
    let response = await send()
    if (signal?.aborted) {
      await response.body?.cancel().catch(() => {})
      throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
    }
    if (response.status === 401 && this.refreshAuthToken) {
      const rejectedStatus = response.status
      const rejectedPayload = await this.readErrorPayload(response)
      if (signal?.aborted)
        throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
      const token = await this.awaitWithSignal(
        Promise.resolve(this.refreshAuthToken(headers.get('authorization') ?? '')),
        signal,
      )
      if (!token)
        this.throwHttpError(rejectedStatus, rejectedPayload)
      if (signal?.aborted)
        throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
      headers.set('authorization', token.startsWith('Bearer ') ? token : `Bearer ${token}`)
      response = await send()
    }
    if (response.ok)
      return response
    const payload = await this.readErrorPayload(response)
    this.throwHttpError(response.status, payload)
  }

  private async request<T>(path: string, { json, ...init }: RequestInit & { json?: unknown }): Promise<T> {
    const headers = new Headers(init.headers)
    if (json !== undefined) {
      headers.set('content-type', 'application/json')
      init.body = JSON.stringify(json)
    }
    const response = await this.send(path, { ...init, headers })
    const payload = await response.json().catch(() => null)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      throw new CloudSyncError('Invalid sync response', 502, 'SYNC_INVALID_RESPONSE')
    return payload as T
  }
}

export type { ConflictItem }
