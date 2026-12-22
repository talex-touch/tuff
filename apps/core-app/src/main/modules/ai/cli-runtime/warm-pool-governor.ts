import { ORCHESTRATION_RESOURCE_LIMITS } from '@talex-touch/utils/types/session-orchestration'
import type { CliRuntimeKind, CliRuntimeProtocol } from './types'

export const DEFAULT_WARM_POOL_MAX_SESSIONS = ORCHESTRATION_RESOURCE_LIMITS.maxPooledSessions ?? 8
export const DEFAULT_WARM_POOL_IDLE_TTL_MS = 15 * 60 * 1000

export interface WarmPoolManagedEntry {
  readonly key: string
  readonly conversationId: string
  readonly kind: CliRuntimeKind
  readonly protocol: CliRuntimeProtocol
  readonly providerInstanceId: string
  inUse: boolean
  lastUsedAt: number
  isAlive: () => boolean
  close: () => Promise<void>
}

export interface WarmPoolGovernorOptions {
  maxPooledSessions?: number
  idleTtlMs?: number
  now?: () => number
}

export interface WarmPoolSnapshot {
  total: number
  inUse: number
  idle: number
  maxPooledSessions: number
  entries: Array<{
    key: string
    conversationId: string
    kind: CliRuntimeKind
    protocol: CliRuntimeProtocol
    providerInstanceId: string
    inUse: boolean
    lastUsedAt: number
  }>
}

/**
 * Builds a canonical warm-pool slot key isolating concurrent conversations, CLI kinds,
 * and multi-account/profile `providerInstanceId` instances (L013).
 */
export function buildWarmPoolSlotKey(params: {
  conversationId: string
  kind: CliRuntimeKind
  providerInstanceId?: string | null
}): string {
  const instance = params.providerInstanceId?.trim() || 'default'
  return `${params.conversationId}::${params.kind}::${instance}`
}

/**
 * Unified cross-protocol warm-pool governor enforcing:
 * - Global cap `maxPooledSessions` (default 8) across Codex, Claude, and ACP sessions
 * - LRU eviction of idle entries only (NEVER evicts an `inUse === true` active session)
 * - Automatic eviction of dead/crashed processes via `isAlive()` liveness probes
 * - Idle TTL expiration (`15m` default) without spawning background polling intervals
 */
export class WarmPoolGovernor<T extends WarmPoolManagedEntry = WarmPoolManagedEntry> {
  private readonly maxPooledSessions: number
  private readonly idleTtlMs: number
  private readonly now: () => number
  private readonly entries = new Map<string, T>()

  constructor(options: WarmPoolGovernorOptions = {}) {
    this.maxPooledSessions =
      typeof options.maxPooledSessions === 'number' &&
      Number.isFinite(options.maxPooledSessions) &&
      options.maxPooledSessions >= 1
        ? Math.floor(options.maxPooledSessions)
        : DEFAULT_WARM_POOL_MAX_SESSIONS
    this.idleTtlMs =
      typeof options.idleTtlMs === 'number' &&
      Number.isFinite(options.idleTtlMs) &&
      options.idleTtlMs > 0
        ? Math.floor(options.idleTtlMs)
        : DEFAULT_WARM_POOL_IDLE_TTL_MS
    this.now = options.now ?? (() => Date.now())
  }

  getMaxPooledSessions(): number {
    return this.maxPooledSessions
  }

  getSize(): number {
    return this.entries.size
  }

  /**
   * Probes an existing pooled entry for liveness and TTL freshness.
   * Dead/SIGKILLed or idle-expired entries are evicted automatically so the caller transparently
   * rebuilds a healthy session on the next turn.
   */
  async acquireHealthy(key: string): Promise<T | null> {
    const entry = this.entries.get(key)
    if (!entry) return null

    const alive = safeIsAlive(entry)
    const expired = !entry.inUse && this.now() - entry.lastUsedAt > this.idleTtlMs
    if (!alive || expired) {
      await this.evict(key)
      return null
    }

    entry.lastUsedAt = this.now()
    return entry
  }

  /**
   * Registers a new session into the global pool, pruning dead/expired sessions first and
   * LRU-evicting the oldest idle session(s) if total count would exceed `maxPooledSessions`.
   * Active (`inUse === true`) sessions are NEVER evicted.
   */
  async register(entry: T): Promise<{ evictedKeys: string[] }> {
    const evictedKeys: string[] = []

    const existing = this.entries.get(entry.key)
    if (existing && existing !== entry) {
      await this.evict(entry.key)
      evictedKeys.push(entry.key)
    }

    const pruned = await this.pruneDeadAndExpired()
    evictedKeys.push(...pruned)

    // Evict oldest idle entries until there is capacity for the new entry.
    while (this.entries.size >= this.maxPooledSessions) {
      let oldestIdle: T | null = null
      for (const candidate of this.entries.values()) {
        if (candidate.inUse) continue
        if (!oldestIdle || candidate.lastUsedAt < oldestIdle.lastUsedAt) {
          oldestIdle = candidate
        }
      }
      if (!oldestIdle) {
        // All currently pooled entries are actively in-use; never kill active runs.
        break
      }
      await this.evict(oldestIdle.key)
      evictedKeys.push(oldestIdle.key)
    }

    entry.lastUsedAt = this.now()
    this.entries.set(entry.key, entry)
    return { evictedKeys }
  }

  markInUse(key: string, inUse: boolean): void {
    const entry = this.entries.get(key)
    if (!entry) return
    entry.inUse = inUse
    entry.lastUsedAt = this.now()
  }

  async evict(key: string): Promise<boolean> {
    const entry = this.entries.get(key)
    if (!entry) return false
    this.entries.delete(key)
    await entry.close().catch(() => undefined)
    return true
  }

  async pruneDeadAndExpired(): Promise<string[]> {
    const now = this.now()
    const toEvict: string[] = []
    for (const [key, entry] of this.entries.entries()) {
      const alive = safeIsAlive(entry)
      if (!alive || (!entry.inUse && now - entry.lastUsedAt > this.idleTtlMs)) {
        toEvict.push(key)
      }
    }
    for (const key of toEvict) {
      await this.evict(key)
    }
    return toEvict
  }

  async disposeAll(): Promise<void> {
    const keys = Array.from(this.entries.keys())
    for (const key of keys) {
      await this.evict(key)
    }
  }

  snapshot(): WarmPoolSnapshot {
    let inUse = 0
    const entries: WarmPoolSnapshot['entries'] = []
    for (const entry of this.entries.values()) {
      if (entry.inUse) inUse += 1
      entries.push({
        key: entry.key,
        conversationId: entry.conversationId,
        kind: entry.kind,
        protocol: entry.protocol,
        providerInstanceId: entry.providerInstanceId,
        inUse: entry.inUse,
        lastUsedAt: entry.lastUsedAt
      })
    }
    return {
      total: entries.length,
      inUse,
      idle: entries.length - inUse,
      maxPooledSessions: this.maxPooledSessions,
      entries
    }
  }
}

function safeIsAlive(entry: WarmPoolManagedEntry): boolean {
  try {
    return entry.isAlive()
  } catch {
    return false
  }
}
