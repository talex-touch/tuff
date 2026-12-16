import { dbWriteScheduler } from '../../../db/db-write-scheduler'
import { appTaskGate } from '../../../service/app-task-gate'

const foregroundSearches = new Set<string>()
const MAINTENANCE_IDLE_POLL_MS = 100

/**
 * Lock-free foreground-search counter backed by SharedArrayBuffer/Atomics so bulk ingestion
 * loops (main thread or worker threads) can yield immediately without IPC or locks whenever
 * the user is actively typing in CoreBox.
 */
const foregroundSearchFlagBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
const foregroundSearchFlagView = new Int32Array(foregroundSearchFlagBuffer)

let lastSearchActivityAt = 0

export function getForegroundSearchFlagBuffer(): SharedArrayBuffer {
  return foregroundSearchFlagBuffer
}

export function isForegroundSearchFlagActive(view: Int32Array = foregroundSearchFlagView): boolean {
  return Atomics.load(view, 0) > 0
}

export function markSearchActivity(at = Date.now()): void {
  lastSearchActivityAt = at
}

export function isSearchRecentlyActive(windowMs = 2000): boolean {
  if (lastSearchActivityAt <= 0) return false
  return Date.now() - lastSearchActivityAt <= Math.max(0, windowMs)
}

export function getLastSearchActivityAt(): number {
  return lastSearchActivityAt
}

export function beginForegroundSearchActivity(sessionId: string): void {
  if (!foregroundSearches.has(sessionId)) {
    foregroundSearches.add(sessionId)
    Atomics.add(foregroundSearchFlagView, 0, 1)
  }
  markSearchActivity()
}

export function endForegroundSearchActivity(sessionId: string): void {
  if (foregroundSearches.delete(sessionId)) {
    const prev = Atomics.sub(foregroundSearchFlagView, 0, 1)
    if (prev <= 1) {
      Atomics.store(foregroundSearchFlagView, 0, foregroundSearches.size)
    }
  }
}

export function hasActiveForegroundSearches(): boolean {
  return Atomics.load(foregroundSearchFlagView, 0) > 0 || foregroundSearches.size > 0
}

export function isIndexMaintenanceIdle(): boolean {
  return (
    !hasActiveForegroundSearches() &&
    !isSearchRecentlyActive() &&
    !appTaskGate.isActive() &&
    !dbWriteScheduler.hasInteractiveWrites()
  )
}

export async function waitForIndexMaintenanceIdle(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  while (!isIndexMaintenanceIdle()) {
    await new Promise<void>((resolve, reject) => {
      const finish = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
      const abort = (): void => {
        finish()
        reject(signal?.reason)
      }
      const timer = setTimeout(() => {
        finish()
        resolve()
      }, MAINTENANCE_IDLE_POLL_MS)
      timer.unref?.()
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
    signal?.throwIfAborted()
  }
}
