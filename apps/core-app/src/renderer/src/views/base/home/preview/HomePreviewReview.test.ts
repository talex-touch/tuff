// @vitest-environment jsdom
import type { FileReviewRecord } from '@talex-touch/utils/transport/sdk/domains/conversation-review'
import type { SendTurnReviewCommentsPayload } from './git-turn-review'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    locale: { value: 'en-US' }
  })
}))

vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    props: ['variant', 'size', 'loading', 'disabled'],
    emits: ['click'],
    template:
      '<button type="button" :data-variant="variant" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>'
  }
}))

vi.mock('@talex-touch/tuffex/skeleton', () => ({
  TxSkeleton: { template: '<div class="skeleton-stub" />' }
}))

import HomePreviewReview from './HomePreviewReview.vue'

function sampleRecord(overrides: Partial<FileReviewRecord> = {}): FileReviewRecord {
  return {
    id: 'rev-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    turnId: 'turn-1',
    projectId: 'proj-1',
    operation: 'write',
    timestamp: 1700000000000,
    status: 'recorded',
    supported: true,
    paths: [
      {
        path: 'src/service.ts',
        before: { exists: true, hash: 'aaaaaaaaaaaa1111', size: 120 },
        after: { exists: true, hash: 'bbbbbbbbbbbb2222', size: 165 },
        diff: {
          binary: false,
          truncated: false,
          tooLarge: false,
          additions: 2,
          deletions: 1,
          hunks: [
            {
              header: '@@ -20,3 +20,4 @@ export function run() {',
              lines: [
                { type: 'context', text: 'const mode = "fast"' },
                { type: 'del', text: 'return oldHandler(mode)' },
                { type: 'add', text: 'const next = normalize(mode)' },
                { type: 'add', text: 'return newHandler(next)' }
              ]
            }
          ]
        }
      }
    ],
    ...overrides
  }
}

describe('HomePreviewReview', () => {
  it('renders records, toggles detail open/close, and enforces two-step undo confirmation with Escape cancel', async () => {
    const record = sampleRecord()
    const wrapper = mount(HomePreviewReview, {
      props: {
        records: [record],
        loading: false,
        loadError: false,
        detail: null,
        detailLoading: false,
        rollingBack: null,
        lastRollback: null
      }
    })

    await wrapper.find('.HomePreviewReview-Head').trigger('click')
    expect(wrapper.emitted('open')).toEqual([['rev-1']])

    // First Undo click enters confirmation state without emitting rollback.
    const undoBtn = wrapper.find('button[data-variant="secondary"]')
    await undoBtn.trigger('click')
    expect(wrapper.emitted('rollback')).toBeUndefined()
    expect(wrapper.find('button[data-variant="danger"]').text()).toBe(
      'home.workspace.review.confirmUndo'
    )

    // Escape cancels rollback confirmation cleanly.
    await wrapper.find('.HomePreviewReview').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('button[data-variant="secondary"]').exists()).toBe(true)

    // Two clicks emit rollback.
    await wrapper.find('button[data-variant="secondary"]').trigger('click')
    await wrapper.find('button[data-variant="danger"]').trigger('click')
    expect(wrapper.emitted('rollback')).toEqual([['rev-1']])
  })

  it('supports Shift-click line-range commenting on adds and dels, Escape cancel, edit/delete, and emits send-review-comments', async () => {
    const record = sampleRecord()
    const wrapper = mount(HomePreviewReview, {
      props: {
        records: [record],
        loading: false,
        loadError: false,
        detail: record,
        detailLoading: false,
        rollingBack: null,
        lastRollback: null
      }
    })

    // Click added line 21 -> Shift+Click added line 22 -> add comment.
    await wrapper.find('[data-testid="review-diff-new-21"]').trigger('click')
    expect(wrapper.find('[data-testid="turn-review-composer"]').exists()).toBe(true)
    await wrapper.find('[data-testid="review-diff-new-22"]').trigger('click', { shiftKey: true })
    expect(wrapper.find('[data-testid="turn-review-composer"]').text()).toContain(
      'src/service.ts:L21-L22'
    )
    await wrapper
      .find('[data-testid="turn-review-composer-input"]')
      .setValue('Guard against empty mode string before calling normalize')
    await wrapper.find('[data-testid="turn-review-composer-submit"]').trigger('click')

    // Click deleted old line 21 -> comment on removal, then verify Escape cancels a new draft.
    await wrapper.find('[data-testid="review-diff-old-21"]').trigger('click')
    await wrapper
      .find('[data-testid="turn-review-composer-input"]')
      .setValue('Confirm oldHandler is no longer exported')
    await wrapper.find('[data-testid="turn-review-composer-submit"]').trigger('click')

    await wrapper.find('[data-testid="review-diff-new-20"]').trigger('click')
    expect(wrapper.find('[data-testid="turn-review-composer"]').exists()).toBe(true)
    await wrapper.find('[data-testid="turn-review-composer-input"]').trigger('keydown', {
      key: 'Escape'
    })
    expect(wrapper.find('[data-testid="turn-review-composer"]').exists()).toBe(false)

    expect(wrapper.find('[data-testid="turn-review-pending-count"]').text()).toBe('2')
    expect(wrapper.find('[data-testid="review-path-comment-count"]').text()).toBe('2')

    // Delete second comment, keep first, then send to AI.
    await wrapper.findAll('[data-testid="turn-review-comment-delete"]')[1]!.trigger('click')
    expect(wrapper.find('[data-testid="turn-review-pending-count"]').text()).toBe('1')

    await wrapper.find('[data-testid="turn-review-send-all"]').trigger('click')
    await flushPromises()

    const emitted = wrapper.emitted('send-review-comments')
    expect(emitted).toHaveLength(1)
    const payload = emitted![0]![0] as SendTurnReviewCommentsPayload
    expect(payload.displayPath).toBe('src/service.ts')
    expect(payload.comments).toHaveLength(1)
    expect(payload.prompt).toContain('`src/service.ts:L21-L22`')
    expect(payload.prompt).toContain('+const next = normalize(mode)')
    expect(payload.prompt).toContain('Guard against empty mode string before calling normalize')
    expect(wrapper.find('[data-testid="turn-review-comments-tray"]').exists()).toBe(false)
  })

  it('preserves pending comments when host rejects settle(false) and clears comments when rollback restores the path', async () => {
    const record = sampleRecord()
    let rejectNext = true
    const wrapper = mount(HomePreviewReview, {
      props: {
        records: [record],
        loading: false,
        loadError: false,
        detail: record,
        detailLoading: false,
        rollingBack: null,
        lastRollback: null,
        'onSend-review-comments': (payload: SendTurnReviewCommentsPayload) => {
          payload.settle?.(!rejectNext)
        }
      }
    })

    await wrapper.find('[data-testid="review-diff-new-21"]').trigger('click')
    await wrapper.find('[data-testid="turn-review-composer-input"]').setValue('Keep me on reject')
    await wrapper.find('[data-testid="turn-review-composer-submit"]').trigger('click')

    await wrapper.find('[data-testid="turn-review-send-all"]').trigger('click')
    await flushPromises()
    // Host returned false -> comment stays preserved.
    expect(wrapper.find('[data-testid="turn-review-pending-count"]').text()).toBe('1')

    // When rollback succeeds for `src/service.ts`, stale comment for that file is cleared.
    rejectNext = false
    await wrapper.setProps({
      lastRollback: {
        reviewId: 'rev-1',
        ok: true,
        restoredPaths: ['src/service.ts']
      }
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="turn-review-comments-tray"]').exists()).toBe(false)
  })
})
