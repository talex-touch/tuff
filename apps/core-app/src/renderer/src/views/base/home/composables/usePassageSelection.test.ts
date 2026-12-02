// @vitest-environment jsdom
/* eslint-disable vue/one-component-per-file */
import type { SelectionPayload } from '@talex-touch/tuffex/selection-actions'
import type { VueWrapper } from '@vue/test-utils'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, ref, shallowRef } from 'vue'
import { createI18n } from 'vue-i18n'
import {
  formatAnnotationBatchContext,
  resetPassageAnnotations,
  usePassageSelection
} from './usePassageSelection'

const passageText = 'A passage worth quoting.'
let wrapper: VueWrapper | undefined
let fixture: HTMLElement | undefined

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  window.getSelection()?.removeAllRanges()
  fixture?.remove()
  fixture = undefined
  resetPassageAnnotations()
  vi.clearAllTimers()
  vi.useRealTimers()
})

async function selectPassage(barKind: 'element' | 'component' | 'unresolved' = 'element') {
  fixture = document.createElement('section')
  const body = document.createElement('article')
  body.textContent = passageText
  const bar = document.createElement('div')
  const action = document.createElement('button')
  action.textContent = 'Quote'
  bar.append(action)
  fixture.append(body, bar)
  document.body.append(fixture)

  const barRef = shallowRef<unknown>(
    barKind === 'element' ? bar : { $el: barKind === 'component' ? bar : null }
  )
  let passageSelection = shallowRef<SelectionPayload | null>(null)
  wrapper = mount(
    defineComponent({
      setup() {
        passageSelection = usePassageSelection({
          body: shallowRef(body),
          bar: barRef,
          input: ref(null),
          draft: ref(''),
          conversationId: ref('thread-one'),
          autoGrow: () => {}
        }).passageSelection
        return () => null
      }
    }),
    {
      attachTo: fixture,
      global: {
        plugins: [createI18n({ legacy: false, locale: 'en', messages: { en: {} } })]
      }
    }
  )

  const range = document.createRange()
  range.selectNodeContents(body)
  // jsdom has real Selection/Range semantics, but no layout engine for the anchor geometry.
  Object.defineProperty(range, 'getClientRects', {
    value: () => [new DOMRect(20, 40, 180, 20)]
  })
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  document.dispatchEvent(new Event('selectionchange'))
  await nextTick()
  await vi.runAllTimersAsync()

  // Every dismissal test starts with a real tracked highlight, never a hand-seeded snapshot.
  expect(passageSelection.value?.text).toBe(passageText)
  expect(selection.toString()).toBe(passageText)

  return { passageSelection, selection, body, bar, action }
}

function press(target: EventTarget) {
  target.dispatchEvent(new Event('pointerdown', { bubbles: true }))
}

describe('usePassageSelection', () => {
  it('retracts the snapshot and removes the live highlight when the window loses focus', async () => {
    const { passageSelection, selection } = await selectPassage()

    window.dispatchEvent(new Event('blur'))

    expect(passageSelection.value).toBeNull()
    expect(selection.rangeCount).toBe(0)
  })

  it('only retracts the snapshot and live highlight for the Escape key', async () => {
    const { passageSelection, selection, body } = await selectPassage()

    body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(passageSelection.value?.text).toBe(passageText)
    expect(selection.toString()).toBe(passageText)

    body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(passageSelection.value).toBeNull()
    expect(selection.rangeCount).toBe(0)
  })

  it.each(['element', 'component', 'unresolved'] as const)(
    'retracts on a transcript press outside the %s bar',
    async (barKind) => {
      const { passageSelection, selection, body } = await selectPassage(barKind)

      press(body)

      expect(passageSelection.value).toBeNull()
      expect(selection.rangeCount).toBe(0)
    }
  )

  it.each(['element', 'component'] as const)(
    'keeps the passage when pressing the %s bar or its action child',
    async (barKind) => {
      const { passageSelection, selection, bar, action } = await selectPassage(barKind)
      const snapshot = passageSelection.value

      press(bar)
      expect(passageSelection.value).toBe(snapshot)
      expect(selection.toString()).toBe(passageText)

      press(action)
      expect(passageSelection.value).toBe(snapshot)
      expect(selection.toString()).toBe(passageText)
    }
  )

  it('clears a collapsed snapshot immediately even while a bar action holds focus', async () => {
    const { passageSelection, selection, action } = await selectPassage('component')
    action.focus()
    expect(document.activeElement).toBe(action)

    selection.collapseToEnd()
    document.dispatchEvent(new Event('selectionchange'))

    // Do not advance the anchor debounce: the passage handler must clear the snapshot now.
    expect(passageSelection.value).toBeNull()
    expect(selection.isCollapsed).toBe(true)
    expect(selection.rangeCount).toBe(1)
    expect(selection.toString()).toBe('')
  })

  it('supports inline message annotations, instant Ask AI, and batch context formatting', async () => {
    fixture = document.createElement('section')
    const body = document.createElement('div')
    const row = document.createElement('div')
    row.setAttribute('data-message-id', 'msg-42')
    const paragraph = document.createElement('p')
    paragraph.textContent = passageText
    row.append(paragraph)
    body.append(row)
    const bar = document.createElement('div')
    fixture.append(body, bar)
    document.body.append(fixture)

    const draft = ref('')
    const conversationId = ref<string | null>('conv-a')
    const onAskAi = vi.fn()
    let api!: ReturnType<typeof usePassageSelection>

    wrapper = mount(
      defineComponent({
        setup() {
          api = usePassageSelection({
            body: shallowRef(body),
            bar: shallowRef(bar),
            input: ref(null),
            draft,
            conversationId,
            autoGrow: () => {},
            onAskAi
          })
          return () => null
        }
      }),
      {
        attachTo: fixture,
        global: {
          plugins: [createI18n({ legacy: false, locale: 'en', messages: { en: {} } })]
        }
      }
    )

    expect(api.passageActions.value.map((item) => item.id)).toEqual([
      'copy',
      'quote',
      'annotate',
      'ask-ai'
    ])

    const range = document.createRange()
    range.selectNodeContents(paragraph)
    Object.defineProperty(range, 'getClientRects', {
      value: () => [new DOMRect(10, 20, 120, 18)]
    })
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await nextTick()
    await vi.runAllTimersAsync()

    const snapshot = api.passageSelection.value!
    expect(snapshot.text).toBe(passageText)

    // 1. Trigger inline annotation -> opens pending annotation for msg-42
    await api.runPassageAction({ id: 'annotate', selection: snapshot })
    expect(api.passageSelection.value).toBeNull()
    expect(api.pendingAnnotation.value).toMatchObject({
      conversationId: 'conv-a',
      messageId: 'msg-42',
      quote: passageText
    })

    // 2. Save first note + second note and send as batch context
    const saved1 = api.savePendingAnnotation('Explain this term')
    expect(saved1?.note).toBe('Explain this term')

    await api.runPassageAction({ id: 'annotate', selection: snapshot })
    const saved2 = api.savePendingAnnotation('Check edge case')
    expect(api.conversationAnnotations.value).toHaveLength(2)

    const formatted = api.sendAllConversationAnnotations()
    expect(formatted).toBe(formatAnnotationBatchContext([saved1!, saved2!]))
    expect(draft.value).toContain('> A passage worth quoting.\nNote: Explain this term')
    expect(draft.value).toContain('2.\n> A passage worth quoting.\nNote: Check edge case')

    // 3. Instant "ask-ai" action appends quoted text and notifies onAskAi
    draft.value = ''
    await api.runPassageAction({ id: 'ask-ai', selection: snapshot })
    expect(draft.value).toContain('> A passage worth quoting.')
    expect(onAskAi).toHaveBeenCalledWith('> A passage worth quoting.')

    // 4. Switching conversations cancels pending annotation cleanly
    await api.runPassageAction({ id: 'annotate', selection: snapshot })
    expect(api.pendingAnnotation.value).not.toBeNull()
    conversationId.value = 'conv-b'
    await nextTick()
    expect(api.pendingAnnotation.value).toBeNull()
    expect(api.conversationAnnotations.value).toHaveLength(0)
  })
})
