import { computed, ref } from 'vue'
import { useConversationLoading } from '~/modules/conversation/useConversationLoading'

/**
 * Pure transition helper: returns conversation IDs that were previously running,
 * have now settled, and are not currently open in the active view.
 */
export function diffBackgroundCompletedIds(
  previousLoading: ReadonlySet<string>,
  nextLoading: ReadonlySet<string>,
  activeId: string | null | undefined
): string[] {
  const current = typeof activeId === 'string' && activeId.trim() ? activeId.trim() : null
  const completed: string[] = []
  for (const id of previousLoading) {
    if (!nextLoading.has(id) && id !== current) {
      completed.push(id)
    }
  }
  return completed
}

export function addUnreadConversationIds(
  current: ReadonlySet<string>,
  ids: readonly string[],
  activeId: string | null | undefined,
  loadingIds?: ReadonlySet<string>
): Set<string> {
  const active = typeof activeId === 'string' && activeId.trim() ? activeId.trim() : null
  const next = new Set(current)
  let changed = false
  for (const raw of ids) {
    const id = raw.trim()
    if (!id || id === active || loadingIds?.has(id)) continue
    if (!next.has(id)) {
      next.add(id)
      changed = true
    }
  }
  return changed ? next : new Set(current)
}

export function removeUnreadConversationId(
  current: ReadonlySet<string>,
  id: string | null | undefined
): Set<string> {
  const normalized = typeof id === 'string' ? id.trim() : ''
  if (!normalized || !current.has(normalized)) return new Set(current)
  const next = new Set(current)
  next.delete(normalized)
  return next
}

export function pruneUnreadConversationIds(
  current: ReadonlySet<string>,
  existingIds: ReadonlySet<string> | readonly string[]
): Set<string> {
  const valid = existingIds instanceof Set ? existingIds : new Set(existingIds)
  const next = new Set<string>()
  for (const id of current) {
    if (valid.has(id)) next.add(id)
  }
  return next
}

const unreadConversationIds = ref<Set<string>>(new Set())
let lastObservedLoadingIds = new Set<string>()

export function isConversationUnread(id: string | null | undefined): boolean {
  if (!id) return false
  return unreadConversationIds.value.has(id)
}

export function markConversationUnread(id: string): void {
  const normalized = id.trim()
  if (!normalized || unreadConversationIds.value.has(normalized)) return
  const next = new Set(unreadConversationIds.value)
  next.add(normalized)
  unreadConversationIds.value = next
}

export function markConversationRead(id: string | null | undefined): void {
  const normalized = typeof id === 'string' ? id.trim() : ''
  if (!normalized || !unreadConversationIds.value.has(normalized)) return
  const next = new Set(unreadConversationIds.value)
  next.delete(normalized)
  unreadConversationIds.value = next
}

export function markAllConversationsRead(): void {
  if (unreadConversationIds.value.size === 0) return
  unreadConversationIds.value = new Set()
}

export function pruneUnreadConversations(
  existingIds: ReadonlySet<string> | readonly string[]
): void {
  if (unreadConversationIds.value.size === 0) return
  const next = pruneUnreadConversationIds(unreadConversationIds.value, existingIds)
  if (next.size !== unreadConversationIds.value.size) {
    unreadConversationIds.value = next
  }
}

/**
 * Synchronizes a new snapshot of running conversation IDs against the last observed snapshot.
 * - Any ID that starts running is cleared from unread (it is active again).
 * - Any ID that stops running while not currently active is marked unread.
 * Idempotent when called from multiple mounted shell surfaces for the same transition.
 */
export function syncConversationLoadingSnapshot(
  nextLoading: ReadonlySet<string>,
  activeId: string | null | undefined
): string[] {
  const newlyCompleted = diffBackgroundCompletedIds(lastObservedLoadingIds, nextLoading, activeId)
  lastObservedLoadingIds = new Set(nextLoading)

  let nextUnread: Set<string> | null = null

  for (const id of nextLoading) {
    if (unreadConversationIds.value.has(id)) {
      if (!nextUnread) nextUnread = new Set(unreadConversationIds.value)
      nextUnread.delete(id)
    }
  }

  if (newlyCompleted.length > 0) {
    const base = nextUnread ?? unreadConversationIds.value
    const added = addUnreadConversationIds(base, newlyCompleted, activeId, nextLoading)
    if (added.size !== base.size) {
      nextUnread = added
    }
  }

  if (nextUnread) {
    unreadConversationIds.value = nextUnread
  }

  return newlyCompleted
}

export function resetConversationActivity(): void {
  unreadConversationIds.value = new Set()
  lastObservedLoadingIds = new Set()
}

export function useConversationActivity() {
  const { loadingConversationIds, isConversationLoading } = useConversationLoading()

  const runningConversationIds = computed<string[]>(() => Array.from(loadingConversationIds.value))
  const runningCount = computed(() => loadingConversationIds.value.size)
  const unreadIds = computed<string[]>(() => Array.from(unreadConversationIds.value))
  const unreadCount = computed(() => unreadConversationIds.value.size)

  return {
    loadingConversationIds,
    runningConversationIds,
    runningCount,
    unreadConversationIds,
    unreadIds,
    unreadCount,
    isConversationLoading,
    isConversationUnread,
    markConversationUnread,
    markConversationRead,
    markAllConversationsRead,
    pruneUnreadConversations,
    syncConversationLoadingSnapshot
  }
}
