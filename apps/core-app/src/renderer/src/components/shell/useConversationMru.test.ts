// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  commitConversationMruCycle,
  createConversationMruState,
  getPreviousConversationId,
  installConversationMruShortcut,
  pruneConversationMru,
  recordConversationVisit,
  removeConversationFromMru,
  resetConversationMru,
  shouldHandleConversationMruKeydown,
  stepConversationMru,
  useConversationMru
} from './useConversationMru'

afterEach(() => {
  resetConversationMru()
  document.body.innerHTML = ''
})

describe('useConversationMru pure state reducers', () => {
  it('deduplicates, promotes recent visits, and bounds history length', () => {
    let state = createConversationMruState([], 3)
    state = recordConversationVisit(state, 'c1', 3)
    state = recordConversationVisit(state, 'c2', 3)
    state = recordConversationVisit(state, 'c3', 3)
    state = recordConversationVisit(state, 'c4', 3)
    expect(state.order).toEqual(['c4', 'c3', 'c2'])

    state = recordConversationVisit(state, 'c2', 3)
    expect(state.order).toEqual(['c2', 'c4', 'c3'])

    // Blank / null visits are ignored
    expect(recordConversationVisit(state, null, 3)).toBe(state)
    expect(recordConversationVisit(state, '   ', 3)).toBe(state)
  })

  it('prunes deleted conversations from order and active cycle snapshots', () => {
    let state = createConversationMruState(['c1', 'c2', 'c3'])
    const stepped = stepConversationMru(state, 1, 'c1')
    expect(stepped.targetId).toBe('c2')

    state = removeConversationFromMru(stepped.state, 'c2')
    expect(state.order).toEqual(['c1', 'c3'])
    expect(state.cycle?.snapshot).toEqual(['c1', 'c3'])

    state = pruneConversationMru(state, new Set(['c1']))
    expect(state.order).toEqual(['c1'])
    expect(state.cycle).toBeNull()
  })

  it('toggles cleanly between current and previous conversation on quick Ctrl+Tab', () => {
    let state = createConversationMruState(['c1', 'c2', 'c3'])
    expect(getPreviousConversationId(state, 'c1')).toBe('c2')

    // Tap Ctrl+Tab -> c2, then release Ctrl
    const first = stepConversationMru(state, 1, 'c1')
    expect(first.targetId).toBe('c2')
    // Visiting c2 while cycling does not clobber the snapshot
    const duringCycle = recordConversationVisit(first.state, 'c2')
    expect(duringCycle.cycle).toEqual(first.state.cycle)

    state = commitConversationMruCycle(duringCycle)
    expect(state.order).toEqual(['c2', 'c1', 'c3'])
    expect(state.cycle).toBeNull()

    // Second quick Ctrl+Tab toggles right back to c1
    const second = stepConversationMru(state, 1, 'c2')
    expect(second.targetId).toBe('c1')
    state = commitConversationMruCycle(second.state)
    expect(state.order).toEqual(['c1', 'c2', 'c3'])
  })

  it('walks deeper through history while holding Ctrl and supports Shift backward cycle', () => {
    const state = createConversationMruState(['c1', 'c2', 'c3'])

    const s1 = stepConversationMru(state, 1, 'c1')
    expect(s1.targetId).toBe('c2')

    const s2 = stepConversationMru(s1.state, 1, 'c2')
    expect(s2.targetId).toBe('c3')

    // Shift+Ctrl+Tab moves backward to c2
    const s3 = stepConversationMru(s2.state, -1, 'c3')
    expect(s3.targetId).toBe('c2')

    const committed = commitConversationMruCycle(s3.state)
    expect(committed.order).toEqual(['c2', 'c1', 'c3'])
  })

  it('jumps to the most recent conversation when triggered from blank home (activeId = null)', () => {
    const state = createConversationMruState(['c9', 'c8'])
    expect(getPreviousConversationId(state, null)).toBe('c9')

    const step = stepConversationMru(state, 1, null)
    expect(step.targetId).toBe('c9')
  })
})

describe('shouldHandleConversationMruKeydown guard', () => {
  it('matches Ctrl+Tab and Ctrl+Shift+Tab on non-editable targets', () => {
    const div = document.createElement('div')
    document.body.appendChild(div)

    expect(
      shouldHandleConversationMruKeydown({
        key: 'Tab',
        code: 'Tab',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: div
      })
    ).toEqual({ matched: true, direction: 1 })

    expect(
      shouldHandleConversationMruKeydown({
        key: 'Tab',
        code: 'Tab',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        target: div
      })
    ).toEqual({ matched: true, direction: -1 })
  })

  it('avoids clashing with editable inputs, IME composition, modals, or ineligible routes', () => {
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const editorHost = document.createElement('div')
    editorHost.className = 'cm-editor'
    const editorChild = document.createElement('div')
    editorHost.appendChild(editorChild)
    document.body.append(input, textarea, editorHost)

    const base = {
      key: 'Tab',
      code: 'Tab',
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false
    }

    expect(shouldHandleConversationMruKeydown({ ...base, target: input }).matched).toBe(false)
    expect(shouldHandleConversationMruKeydown({ ...base, target: textarea }).matched).toBe(false)
    expect(shouldHandleConversationMruKeydown({ ...base, target: editorChild }).matched).toBe(false)
    expect(shouldHandleConversationMruKeydown({ ...base, isComposing: true }).matched).toBe(false)
    expect(shouldHandleConversationMruKeydown({ ...base, metaKey: true }).matched).toBe(false)
    expect(shouldHandleConversationMruKeydown({ ...base, altKey: true }).matched).toBe(false)
    expect(shouldHandleConversationMruKeydown(base, { isRouteEligible: false }).matched).toBe(false)
    expect(shouldHandleConversationMruKeydown(base, { hasOpenModal: true }).matched).toBe(false)
  })
})

describe('installConversationMruShortcut integration', () => {
  it('handles Ctrl+Tab cycling and commits on Ctrl keyup', () => {
    const mru = useConversationMru()
    mru.recordVisit('c1')
    mru.recordVisit('c2')
    mru.recordVisit('c3')

    let activeId: string | null = 'c3'
    const navigated: string[] = []
    const dispose = installConversationMruShortcut({
      getActiveId: () => activeId,
      navigate: (id) => {
        activeId = id
        navigated.push(id)
        mru.recordVisit(id)
      }
    })

    try {
      // First Ctrl+Tab -> c2
      const firstEvent = new KeyboardEvent('keydown', {
        key: 'Tab',
        code: 'Tab',
        ctrlKey: true,
        cancelable: true
      })
      window.dispatchEvent(firstEvent)
      expect(firstEvent.defaultPrevented).toBe(true)
      expect(navigated).toEqual(['c2'])
      expect(mru.isCycling.value).toBe(true)

      // Second Tab while Ctrl still held -> c1
      const secondEvent = new KeyboardEvent('keydown', {
        key: 'Tab',
        code: 'Tab',
        ctrlKey: true,
        cancelable: true
      })
      window.dispatchEvent(secondEvent)
      expect(navigated).toEqual(['c2', 'c1'])

      // Release Ctrl -> commits c1 to MRU head
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }))
      expect(mru.isCycling.value).toBe(false)
      expect(mru.mruOrder.value).toEqual(['c1', 'c3', 'c2'])
    } finally {
      dispose()
    }
  })

  it('supports triggerQuickToggle from command palette via registered navigator', async () => {
    const mru = useConversationMru()
    mru.recordVisit('c1')
    mru.recordVisit('c2')

    const navigate = vi.fn()
    const dispose = installConversationMruShortcut({
      getActiveId: () => 'c2',
      navigate
    })

    try {
      expect(mru.canQuickToggle()).toBe(true)
      const target = await mru.triggerQuickToggle()
      expect(target).toBe('c1')
      expect(navigate).toHaveBeenCalledWith('c1')
      expect(mru.mruOrder.value).toEqual(['c1', 'c2'])
    } finally {
      dispose()
    }
  })
})
