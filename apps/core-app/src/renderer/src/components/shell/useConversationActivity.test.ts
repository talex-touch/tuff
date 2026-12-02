// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import {
  resetConversationLoading,
  setConversationLoading
} from '~/modules/conversation/useConversationLoading'
import {
  diffBackgroundCompletedIds,
  isConversationUnread,
  markAllConversationsRead,
  markConversationRead,
  markConversationUnread,
  pruneUnreadConversations,
  resetConversationActivity,
  syncConversationLoadingSnapshot,
  useConversationActivity
} from './useConversationActivity'

afterEach(() => {
  resetConversationActivity()
  resetConversationLoading()
})

describe('useConversationActivity', () => {
  it('detects conversations that finished in the background while ignoring the active thread', () => {
    const prev = new Set(['c1', 'c2', 'c3'])
    const next = new Set(['c3'])

    expect(diffBackgroundCompletedIds(prev, next, 'c1')).toEqual(['c2'])
    expect(diffBackgroundCompletedIds(prev, next, null)).toEqual(['c1', 'c2'])
  })

  it('tracks background completions as unread, clears when reopened or restarted, and supports mark-all-read', () => {
    const activity = useConversationActivity()

    setConversationLoading('c1', true)
    setConversationLoading('c2', true)
    syncConversationLoadingSnapshot(activity.loadingConversationIds.value, 'c1')
    expect(activity.runningCount.value).toBe(2)
    expect(activity.unreadCount.value).toBe(0)

    // Both finish while c1 is active -> only c2 becomes unread
    setConversationLoading('c1', false)
    setConversationLoading('c2', false)
    syncConversationLoadingSnapshot(activity.loadingConversationIds.value, 'c1')
    // Duplicate sync call from another mounted surface is idempotent
    syncConversationLoadingSnapshot(activity.loadingConversationIds.value, 'c1')

    expect(activity.runningCount.value).toBe(0)
    expect(activity.unreadCount.value).toBe(1)
    expect(isConversationUnread('c2')).toBe(true)
    expect(isConversationUnread('c1')).toBe(false)

    // Restarting c2 clears its unread dot while running
    setConversationLoading('c2', true)
    syncConversationLoadingSnapshot(activity.loadingConversationIds.value, 'c1')
    expect(isConversationUnread('c2')).toBe(false)
    expect(activity.runningCount.value).toBe(1)

    // Finishing again + another background completion -> markAllConversationsRead clears all
    setConversationLoading('c2', false)
    syncConversationLoadingSnapshot(activity.loadingConversationIds.value, 'c1')
    markConversationUnread('c3')
    expect(activity.unreadCount.value).toBe(2)

    markConversationRead('c2')
    expect(activity.unreadCount.value).toBe(1)
    expect(isConversationUnread('c3')).toBe(true)

    markAllConversationsRead()
    expect(activity.unreadCount.value).toBe(0)
  })

  it('prunes deleted conversations from the unread set', () => {
    markConversationUnread('c1')
    markConversationUnread('c2')
    pruneUnreadConversations(['c2'])

    expect(isConversationUnread('c1')).toBe(false)
    expect(isConversationUnread('c2')).toBe(true)
  })
})
