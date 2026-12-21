import type { SendMessageMode } from '@/protocol/types'
import { credentialStorageGet, credentialStorageSet } from './pwa-credential-store'

const OUTBOX_STORAGE_KEY = 'tuff-mobile-outbox-v1'
const MAX_OUTBOX_ITEMS = 64

export type OutboxEntryKind = 'sessions.send' | 'notes.quickCapture'

export interface OutboxEntry {
  clientRequestId: string
  hostId: string
  kind: OutboxEntryKind
  sessionId?: string
  content: string
  mode?: SendMessageMode
  tags?: string[]
  attachmentIds?: string[]
  createdAt: number
  attempts: number
  status: 'pending' | 'syncing' | 'failed'
  lastError?: string
}

export function createClientRequestId(prefix = 'req'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function')
    return `${prefix}_${globalThis.crypto.randomUUID()}`
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`
}

/**
 * Persistent bounded offline outbox for `sessions.send` & `notes.quickCapture` (L077).
 * Uses `clientRequestId` idempotency keys paired with `CompanionServer` deduplication so
 * reconnecting after tunnel/subway dropouts never drops or double-executes directives.
 */
export class CompanionOfflineOutbox {
  private entries: OutboxEntry[] = []
  private flushing = false

  async hydrate(): Promise<OutboxEntry[]> {
    try {
      const raw = await credentialStorageGet(OUTBOX_STORAGE_KEY)
      if (!raw)
        return this.list()
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        this.entries = parsed
          .filter((item): item is OutboxEntry => Boolean(item && typeof item === 'object' && typeof (item as OutboxEntry).clientRequestId === 'string'))
          .slice(-MAX_OUTBOX_ITEMS)
          .map(item => ({
            ...item,
            status: item.status === 'syncing' ? 'pending' : item.status,
          }))
      }
    }
    catch {
      this.entries = []
    }
    return this.list()
  }

  private async persist(): Promise<void> {
    try {
      await credentialStorageSet(OUTBOX_STORAGE_KEY, JSON.stringify(this.entries))
    }
    catch {
      // Best-effort persistence.
    }
  }

  list(hostId?: string): OutboxEntry[] {
    return this.entries
      .filter(entry => (!hostId ? true : entry.hostId === hostId))
      .map(entry => ({ ...entry }))
  }

  pendingCount(hostId?: string): number {
    return this.entries.filter(
      entry => (!hostId || entry.hostId === hostId) && entry.status !== 'syncing',
    ).length
  }

  async enqueue(input: Omit<OutboxEntry, 'clientRequestId' | 'createdAt' | 'attempts' | 'status'> & {
    clientRequestId?: string
  }): Promise<OutboxEntry> {
    const entry: OutboxEntry = {
      ...input,
      clientRequestId: input.clientRequestId || createClientRequestId('outbox'),
      createdAt: Date.now(),
      attempts: 0,
      status: 'pending',
    }
    this.entries.push(entry)
    while (this.entries.length > MAX_OUTBOX_ITEMS)
      this.entries.shift()
    await this.persist()
    return { ...entry }
  }

  async remove(clientRequestId: string): Promise<void> {
    const next = this.entries.filter(e => e.clientRequestId !== clientRequestId)
    if (next.length !== this.entries.length) {
      this.entries = next
      await this.persist()
    }
  }

  async flush(
    hostId: string,
    executor: (entry: OutboxEntry) => Promise<void>,
  ): Promise<{ delivered: number, failed: number }> {
    if (this.flushing)
      return { delivered: 0, failed: 0 }
    this.flushing = true
    let delivered = 0
    let failed = 0
    try {
      const snapshot = this.entries.filter(e => e.hostId === hostId)
      for (const item of snapshot) {
        item.status = 'syncing'
        item.attempts += 1
        try {
          await executor(item)
          this.entries = this.entries.filter(e => e.clientRequestId !== item.clientRequestId)
          delivered += 1
        }
        catch (error) {
          item.status = 'failed'
          item.lastError = error instanceof Error ? error.message : String(error)
          failed += 1
          // Stop FIFO flush on transport error so message ordering is preserved.
          break
        }
      }
      await this.persist()
      return { delivered, failed }
    }
    finally {
      this.flushing = false
    }
  }
}
