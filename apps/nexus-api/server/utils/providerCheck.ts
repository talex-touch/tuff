export interface ProviderCheckOptions {
  capability?: string
}

export interface ProviderCheckAttempt {
  protocol: string
  endpoint: string
  ok: boolean
  status?: number
  latencyMs: number
  error?: string
}

export interface ProviderCheckResult {
  success: boolean
  providerId: string
  capability: string
  latency: number
  endpoint: string
  requestId?: string
  protocol?: string | null
  model?: string
  output?: string
  attempts?: ProviderCheckAttempt[]
  message: string
  error?: {
    code?: string
    message: string
    status?: number
  }
}
