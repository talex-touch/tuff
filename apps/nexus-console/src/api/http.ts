export class ApiError extends Error {
  readonly status: number
  readonly statusMessage: string
  readonly data: unknown

  constructor(status: number, statusMessage: string, data?: unknown) {
    super(statusMessage || `HTTP ${status}`)
    this.name = 'ApiError'
    this.status = status
    this.statusMessage = statusMessage || `HTTP ${status}`
    this.data = data
  }
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  query?: Record<string, string | number | boolean | null | undefined>
  body?: unknown
  headers?: Record<string, string>
  signal?: AbortSignal
  withCsrf?: boolean
}

let cachedCsrfToken: string | null = null
let inflightCsrfRequest: Promise<string> | null = null

export function clearCsrfTokenCache(): void {
  cachedCsrfToken = null
  inflightCsrfRequest = null
}

export async function fetchCsrfToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedCsrfToken)
    return cachedCsrfToken
  if (!forceRefresh && inflightCsrfRequest)
    return inflightCsrfRequest

  const request = (async () => {
    const response = await fetch('/api/auth/csrf', {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    const payload = await response.json().catch(() => null) as { csrfToken?: unknown } | null
    const token = typeof payload?.csrfToken === 'string' ? payload.csrfToken.trim() : ''
    if (!response.ok || !token) {
      throw new ApiError(response.status || 500, 'Failed to obtain CSRF token.', payload)
    }
    cachedCsrfToken = token
    return token
  })()

  inflightCsrfRequest = request
  try {
    return await request
  }
  finally {
    if (inflightCsrfRequest === request)
      inflightCsrfRequest = null
  }
}

export function buildQueryString(
  query?: Record<string, string | number | boolean | null | undefined>,
): string {
  if (!query)
    return ''
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '')
      continue
    params.set(key, String(value))
  }
  const encoded = params.toString()
  return encoded ? `?${encoded}` : ''
}

export function assertSameOriginApiPath(path: string): string {
  if (!path.startsWith('/api/'))
    throw new Error(`Console API client only permits same-origin /api/* paths, got: ${path}`)
  return path
}

async function readResponsePayload(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') || ''
  const isJson = contentType.toLowerCase().includes('application/json')
  return isJson
    ? await response.json().catch(() => null)
    : await response.text().catch(() => '')
}

function extractErrorMessage(response: Response, payload: unknown): string {
  const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null
  return (
    (typeof record?.statusMessage === 'string' && record.statusMessage)
    || (typeof record?.message === 'string' && record.message)
    || (typeof record?.error === 'string' && record.error)
    || (typeof payload === 'string' && payload.trim())
    || response.statusText
    || `HTTP ${response.status}`
  )
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const safePath = assertSameOriginApiPath(path)
  const url = `${safePath}${buildQueryString(options.query)}`
  const baseHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  }

  let body: BodyInit | undefined
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      body = options.body
    }
    else {
      baseHeaders['Content-Type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
  }

  const hasExplicitCsrfHeader = Object.keys(baseHeaders).some((k) => {
    const lower = k.toLowerCase()
    return lower === 'x-csrf-token' || lower === 'x-xsrf-token'
  })

  const execute = async (forceRefreshCsrf: boolean): Promise<Response> => {
    const headers: Record<string, string> = { ...baseHeaders }
    if (options.withCsrf && !hasExplicitCsrfHeader)
      headers['X-CSRF-Token'] = await fetchCsrfToken(forceRefreshCsrf)
    return await fetch(url, {
      method: options.method ?? 'GET',
      credentials: 'include',
      headers,
      body,
      signal: options.signal,
    })
  }

  let response = await execute(false)
  if (response.status === 204)
    return undefined as T

  let payload = await readResponsePayload(response)

  if (!response.ok && response.status === 403 && options.withCsrf && !hasExplicitCsrfHeader) {
    const firstMessage = extractErrorMessage(response, payload)
    if (/csrf/i.test(firstMessage)) {
      clearCsrfTokenCache()
      response = await execute(true)
      if (response.status === 204)
        return undefined as T
      payload = await readResponsePayload(response)
    }
  }

  if (!response.ok) {
    throw new ApiError(response.status, extractErrorMessage(response, payload), payload)
  }

  return payload as T
}

export function apiGet<T>(
  path: string,
  query?: ApiRequestOptions['query'],
  headers?: Record<string, string>,
): Promise<T> {
  return apiRequest<T>(path, { method: 'GET', query, headers })
}

export function apiPost<T>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
  requestOptions?: Pick<ApiRequestOptions, 'withCsrf' | 'signal'>,
): Promise<T> {
  return apiRequest<T>(path, { method: 'POST', body, headers, ...requestOptions })
}

export function apiPatch<T>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
  requestOptions?: Pick<ApiRequestOptions, 'withCsrf' | 'signal'>,
): Promise<T> {
  return apiRequest<T>(path, { method: 'PATCH', body, headers, ...requestOptions })
}

export function apiPut<T>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
  requestOptions?: Pick<ApiRequestOptions, 'withCsrf' | 'signal'>,
): Promise<T> {
  return apiRequest<T>(path, { method: 'PUT', body, headers, ...requestOptions })
}

export function apiDelete<T>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
  requestOptions?: Pick<ApiRequestOptions, 'withCsrf' | 'signal'>,
): Promise<T> {
  return apiRequest<T>(path, { method: 'DELETE', body, headers, ...requestOptions })
}

export function resolveErrorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError)
    return cause.statusMessage || fallback
  if (cause instanceof Error && cause.message && !cause.message.startsWith('['))
    return cause.message
  return fallback
}
