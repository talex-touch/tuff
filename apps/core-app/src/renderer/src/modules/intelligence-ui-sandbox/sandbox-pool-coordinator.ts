import type { SandboxUiThemeSnapshot } from '@talex-touch/utils/intelligence/intelligence-ui'
import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { captureHostThemeSnapshot, observeHostThemeChanges } from './sandbox-theme-bridge'

export const SANDBOX_POOL_MAX_ACTIVE_FRAMES = 4
export const SANDBOX_POOL_IDLE_SUSPEND_MS = 15_000

export interface SandboxPoolMember {
  id: string
  suspend: (reason: 'lru' | 'offscreen' | 'hidden') => void
  onThemeChange: (theme: SandboxUiThemeSnapshot) => void
  isActive: () => boolean
}

interface PoolRecord {
  member: SandboxPoolMember
  active: boolean
  lastTouchedAt: number
  offscreenTimer: ReturnType<typeof setTimeout> | null
}

/**
 * Global singleton coordinator for multi-card `<TxAiSandboxUI>` lifecycle (L048):
 * 1. Maintains ONE shared host theme `MutationObserver` across all mounted cards.
 * 2. Enforces a hard concurrent active iframe cap (`MAX_ACTIVE_FRAMES = 4`) via LRU eviction.
 * 3. Suspends offscreen cards after `IDLE_SUSPEND_MS` (15s) or immediately when the document
 *    becomes hidden, halting guest timers/RAF loops while preserving exact height & state.
 */
export class SandboxUiPoolCoordinator {
  private readonly members = new Map<string, PoolRecord>()
  private readonly maxActiveFrames: number
  private readonly idleSuspendMs: number
  private stopSharedThemeObserver: (() => void) | null = null
  private currentTheme: SandboxUiThemeSnapshot = captureHostThemeSnapshot()
  private visibilityListenerBound = false
  private themeObserverMounts = 0

  private readonly onVisibilityChange = (): void => {
    if (!hasDocument()) return
    if (document.visibilityState === 'hidden') {
      for (const record of this.members.values()) {
        if (record.active) {
          this.suspendRecord(record, 'hidden')
        }
      }
    }
  }

  constructor(options?: { maxActiveFrames?: number; idleSuspendMs?: number }) {
    this.maxActiveFrames = Math.max(1, options?.maxActiveFrames ?? SANDBOX_POOL_MAX_ACTIVE_FRAMES)
    this.idleSuspendMs = Math.max(0, options?.idleSuspendMs ?? SANDBOX_POOL_IDLE_SUSPEND_MS)
  }

  register(member: SandboxPoolMember): () => void {
    const existing = this.members.get(member.id)
    if (existing) {
      this.unregister(member.id)
    }

    const record: PoolRecord = {
      member,
      active: false,
      lastTouchedAt: Date.now(),
      offscreenTimer: null
    }
    this.members.set(member.id, record)
    this.ensureGlobalObservers()

    return () => {
      this.unregister(member.id)
    }
  }

  unregister(id: string): void {
    const record = this.members.get(id)
    if (!record) return
    if (record.offscreenTimer !== null) {
      clearTimeout(record.offscreenTimer)
      record.offscreenTimer = null
    }
    this.members.delete(id)
    if (this.members.size === 0) {
      this.teardownGlobalObservers()
    }
  }

  markActive(id: string): void {
    const record = this.members.get(id)
    if (!record) return
    if (record.offscreenTimer !== null) {
      clearTimeout(record.offscreenTimer)
      record.offscreenTimer = null
    }
    record.active = true
    record.lastTouchedAt = Date.now()
    this.enforceConcurrencyCap(id)
  }

  markInactive(id: string): void {
    const record = this.members.get(id)
    if (!record) return
    record.active = false
    if (record.offscreenTimer !== null) {
      clearTimeout(record.offscreenTimer)
      record.offscreenTimer = null
    }
  }

  reportVisibility(id: string, visible: boolean): void {
    const record = this.members.get(id)
    if (!record) return
    if (visible) {
      if (record.offscreenTimer !== null) {
        clearTimeout(record.offscreenTimer)
        record.offscreenTimer = null
      }
      record.lastTouchedAt = Date.now()
      return
    }
    if (!record.active || record.offscreenTimer !== null) return
    record.offscreenTimer = setTimeout(() => {
      record.offscreenTimer = null
      if (record.active) {
        this.suspendRecord(record, 'offscreen')
      }
    }, this.idleSuspendMs)
  }

  getActiveCount(): number {
    let count = 0
    for (const record of this.members.values()) {
      if (record.active) count += 1
    }
    return count
  }

  getRegisteredCount(): number {
    return this.members.size
  }

  getThemeObserverMountCount(): number {
    return this.themeObserverMounts
  }

  getCurrentTheme(): SandboxUiThemeSnapshot {
    return this.currentTheme
  }

  private enforceConcurrencyCap(excludeId: string): void {
    const activeRecords = Array.from(this.members.values()).filter((rec) => rec.active)
    if (activeRecords.length <= this.maxActiveFrames) return

    const evictCandidates = activeRecords
      .filter((rec) => rec.member.id !== excludeId)
      .sort((a, b) => a.lastTouchedAt - b.lastTouchedAt)

    let excess = activeRecords.length - this.maxActiveFrames
    for (const candidate of evictCandidates) {
      if (excess <= 0) break
      this.suspendRecord(candidate, 'lru')
      excess -= 1
    }
  }

  private suspendRecord(record: PoolRecord, reason: 'lru' | 'offscreen' | 'hidden'): void {
    if (record.offscreenTimer !== null) {
      clearTimeout(record.offscreenTimer)
      record.offscreenTimer = null
    }
    record.active = false
    record.member.suspend(reason)
  }

  private ensureGlobalObservers(): void {
    if (!this.stopSharedThemeObserver) {
      this.currentTheme = captureHostThemeSnapshot()
      this.themeObserverMounts += 1
      this.stopSharedThemeObserver = observeHostThemeChanges((nextTheme) => {
        this.currentTheme = nextTheme
        for (const record of this.members.values()) {
          record.member.onThemeChange(nextTheme)
        }
      })
    }
    if (!this.visibilityListenerBound && hasDocument() && hasWindow()) {
      document.addEventListener('visibilitychange', this.onVisibilityChange)
      this.visibilityListenerBound = true
    }
  }

  private teardownGlobalObservers(): void {
    if (this.stopSharedThemeObserver) {
      this.stopSharedThemeObserver()
      this.stopSharedThemeObserver = null
    }
    if (this.visibilityListenerBound && hasDocument()) {
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
      this.visibilityListenerBound = false
    }
  }
}

export const sharedSandboxPoolCoordinator = new SandboxUiPoolCoordinator()
