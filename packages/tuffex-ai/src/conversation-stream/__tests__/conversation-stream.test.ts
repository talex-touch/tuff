import type { VueWrapper } from '@vue/test-utils'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick } from 'vue'
import TxConversationStream from '../src/TxConversationStream.vue'
import conversationStreamSource from '../src/TxConversationStream.vue?raw'

interface Message {
  id: string
  text: string
}

function makeMessages(from: number, count: number): Message[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `m${from + i}`,
    text: `Message ${from + i}`,
  }))
}

// ---------------------------------------------------------------------------
// Observer stubs with manually triggerable callbacks (scroll.test.ts pattern).
// ---------------------------------------------------------------------------

let resizeCallbacks: ResizeObserverCallback[] = []
let intersectionCallbacks: IntersectionObserverCallback[] = []
/** Every element handed to RO.observe — lets tests prove rows are measured at all. */
let observedTargets: Set<Element> = new Set()

class ResizeObserverStub {
  constructor(private callback: ResizeObserverCallback) {
    resizeCallbacks.push(callback)
  }

  observe(target: Element): void {
    observedTargets.add(target)
  }

  unobserve(target: Element): void {
    observedTargets.delete(target)
  }

  disconnect(): void {}
}

class IntersectionObserverStub {
  constructor(private callback: IntersectionObserverCallback) {
    intersectionCallbacks.push(callback)
  }

  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  resizeCallbacks = []
  intersectionCallbacks = []
  observedTargets = new Set()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('IntersectionObserver', IntersectionObserverStub)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// ---------------------------------------------------------------------------
// jsdom has no layout: scroller metrics are stubbed per element, and resize
// entries are hand-fed through the captured callbacks.
// ---------------------------------------------------------------------------

interface ScrollerControl {
  element: HTMLElement
  setScrollHeight: (value: number) => void
}

function stubScroller(wrapper: VueWrapper<any>, options: { clientHeight: number, scrollHeight: number }): ScrollerControl {
  const element = wrapper.find('.tx-conversation-stream__scroller').element as HTMLElement
  let scrollHeight = options.scrollHeight

  Object.defineProperty(element, 'clientHeight', {
    get: () => options.clientHeight,
    configurable: true,
  })
  Object.defineProperty(element, 'scrollHeight', {
    get: () => scrollHeight,
    configurable: true,
  })
  Object.defineProperty(element, 'scrollTop', {
    value: 0,
    writable: true,
    configurable: true,
  })
  Object.defineProperty(element, 'scrollTo', {
    value: (opts: { top: number }) => {
      (element as any).scrollTop = opts.top
    },
    configurable: true,
  })

  return {
    element,
    setScrollHeight: (value: number) => {
      scrollHeight = value
    },
  }
}

function fireResize(target: Element, height: number): void {
  const entry = {
    target,
    contentRect: { height } as DOMRectReadOnly,
    borderBoxSize: [{ blockSize: height, inlineSize: 0 }],
  } as unknown as ResizeObserverEntry
  for (const callback of resizeCallbacks)
    callback([entry], {} as ResizeObserver)
}

function fireIntersection(): void {
  for (const callback of intersectionCallbacks) {
    callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
  }
}

function mountStream(props: Record<string, unknown> = {}) {
  return mount(TxConversationStream as any, {
    props: {
      items: makeMessages(0, 500),
      itemKey: 'id',
      estimatedItemHeight: 96,
      overscan: 4,
      ...props,
    },
    slots: {
      item: `<template #item="{ item }"><div class="msg">{{ item.text }}</div></template>`,
      empty: `<template #empty><div class="empty-slot">nothing yet</div></template>`,
    },
  })
}

describe('txConversationStream', () => {
  it('renders a bounded window over 500 items', async () => {
    const wrapper = mountStream()
    stubScroller(wrapper, { clientHeight: 600, scrollHeight: 500 * 96 })

    const scroller = wrapper.find('.tx-conversation-stream__scroller').element
    fireResize(scroller, 600)
    await nextTick()

    const rendered = wrapper.findAll('.tx-conversation-stream__item')
    // ~7 visible + 2×4 overscan; anything under 30 proves virtualization.
    expect(rendered.length).toBeGreaterThan(0)
    expect(rendered.length).toBeLessThan(30)
    // Plus the always-mounted live tail.
    expect(wrapper.find('.tx-conversation-stream__live').exists()).toBe(true)
  })

  it('keeps window content aligned with item keys (no swapped rows)', async () => {
    const wrapper = mountStream()
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 500 * 96 })
    fireResize(control.element, 600)

    // Scroll somewhere in the middle.
    ;(control.element as any).scrollTop = 96 * 200
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')
    await nextTick()

    const texts = wrapper.findAll('.tx-conversation-stream__item .msg').map(node => node.text())
    const numbers = texts.map(text => Number(text.replace('Message ', '')))
    for (let i = 1; i < numbers.length; i++)
      expect(numbers[i]).toBe(numbers[i - 1]! + 1)
    expect(numbers[0]).toBeGreaterThan(150)
  })

  it('does not re-render the window for scroll frames inside the same rows', async () => {
    // A glide writes scrollTop on every frame; the rendered window only changes
    // when the viewport crosses a row boundary. The range used to be a fresh
    // object per scroll, which re-ran every visible row's slot on every frame.
    let slotCalls = 0
    const wrapper = mount(TxConversationStream as any, {
      props: { items: makeMessages(0, 500), itemKey: 'id', estimatedItemHeight: 96, overscan: 4 },
      slots: {
        item: ({ item }: { item: Message }) => {
          slotCalls += 1
          return h('div', { class: 'msg' }, item.text)
        },
      },
    })
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 500 * 96 })
    fireResize(control.element, 600)
    // Let the opening scroll-to-latest settle before repositioning.
    await nextTick()
    const scroller = wrapper.find('.tx-conversation-stream__scroller')

    ;(control.element as any).scrollTop = 96 * 200
    await scroller.trigger('scroll')
    await nextTick()
    const settled = slotCalls
    expect(settled).toBeGreaterThan(0)

    // Twenty 2px frames, all inside row 200 (19200–19296): the window holds.
    for (let frame = 1; frame <= 20; frame++) {
      ;(control.element as any).scrollTop = 96 * 200 + frame * 2
      await scroller.trigger('scroll')
    }
    await nextTick()
    expect(slotCalls).toBe(settled)

    // Crossing into row 201 moves the window, so the counter is live.
    ;(control.element as any).scrollTop = 96 * 201 + 8
    await scroller.trigger('scroll')
    await nextTick()
    expect(slotCalls).toBeGreaterThan(settled)
    expect(wrapper.find('.tx-conversation-stream__item .msg').text()).toBe('Message 197')
  })

  it('anchors the viewport across a prepend', async () => {
    const items = makeMessages(100, 300)
    const wrapper = mountStream({ items })
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 300 * 96 })
    fireResize(control.element, 600)
    // Let the opening scroll-to-latest settle before repositioning.
    await nextTick()

    // User is parked mid-history.
    ;(control.element as any).scrollTop = 5000
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')

    await wrapper.setProps({ items: [...makeMessages(50, 50), ...items] })
    await nextTick()
    await nextTick()

    // 50 prepended × 96 estimated = 4800 added above the anchor.
    expect((control.element as any).scrollTop).toBe(5000 + 50 * 96)
  })

  it('loads older history via the sentinel with concurrency and hasMore guards', async () => {
    let resolveLoad: (value: { hasMore: boolean }) => void = () => {}
    const loadOlder = vi.fn(
      () => new Promise<{ hasMore: boolean }>((resolve) => {
        resolveLoad = resolve
      }),
    )
    const wrapper = mountStream({ loadOlder })
    stubScroller(wrapper, { clientHeight: 600, scrollHeight: 500 * 96 })

    fireIntersection()
    fireIntersection() // in-flight: must not double-fire
    expect(loadOlder).toHaveBeenCalledTimes(1)

    resolveLoad({ hasMore: false })
    await flushPromises()

    fireIntersection()
    expect(loadOlder).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.tx-conversation-stream__spinner').exists()).toBe(false)
  })

  it('surfaces loader failures with a working retry', async () => {
    const loadOlder = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ hasMore: true })
    const wrapper = mountStream({ loadOlder })
    stubScroller(wrapper, { clientHeight: 600, scrollHeight: 500 * 96 })

    fireIntersection()
    await flushPromises()

    expect(wrapper.emitted('load-error')).toHaveLength(1)
    const retry = wrapper.find('.tx-conversation-stream__retry')
    expect(retry.exists()).toBe(true)

    await retry.trigger('click')
    await flushPromises()
    expect(loadOlder).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.tx-conversation-stream__retry').exists()).toBe(false)
  })

  it('follows live growth at the bottom and never yanks a detached reader', async () => {
    const wrapper = mountStream()
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 2000 })
    fireResize(control.element, 600)
    await nextTick()

    // Opening scroll pinned us to the bottom. Follow lands post-flush, so give it a tick.
    control.setScrollHeight(2400)
    fireResize(wrapper.find('.tx-conversation-stream__live').element, 300)
    await nextTick()
    expect((control.element as any).scrollTop).toBe(2400)
    // The browser acknowledges the programmatic scroll with an event at the
    // target position; jsdom doesn't fire it on assignment, so simulate it —
    // this is what releases the position-arrival guard.
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')

    // Walk away, then grow again — position must hold and the pill appears.
    ;(control.element as any).scrollTop = 300
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')
    control.setScrollHeight(3000)
    fireResize(wrapper.find('.tx-conversation-stream__live').element, 900)
    await nextTick()
    expect((control.element as any).scrollTop).toBe(300)

    await nextTick()
    const pill = wrapper.find('.tx-conversation-stream__pill')
    expect(pill.exists()).toBe(true)

    await pill.trigger('click')
    expect((control.element as any).scrollTop).toBe(3000)
    await nextTick()
    expect(wrapper.find('.tx-conversation-stream__pill').exists()).toBe(false)
  })

  it('keeps the pill away while the stream glides to the bottom on its own', async () => {
    const wrapper = mountStream()
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 2000 })
    fireResize(control.element, 600)
    await nextTick()
    // Hold the glide mid-way: its frames never run.
    vi.stubGlobal('requestAnimationFrame', () => 1)
    // A send appends a tall row; the stream glides the reader down to it.
    control.setScrollHeight(3000)
    void wrapper.vm.tweenToBottom(280)
    ;(control.element as any).scrollTop = 1600
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')
    await nextTick()
    expect(wrapper.vm.atBottom).toBe(false)
    expect(wrapper.find('.tx-conversation-stream__pill').exists()).toBe(false)
  })

  it('emits at-bottom-change transitions', async () => {
    const wrapper = mountStream()
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 4000 })
    fireResize(control.element, 600)
    await nextTick()

    ;(control.element as any).scrollTop = 100
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')

    const events = wrapper.emitted('at-bottom-change')
    expect(events?.at(-1)).toEqual([false])
  })

  it('renders the empty slot without a scroll scaffold', () => {
    const wrapper = mountStream({ items: [] })
    expect(wrapper.find('.empty-slot').exists()).toBe(true)
    expect(wrapper.find('.tx-conversation-stream__item').exists()).toBe(false)
    expect(wrapper.find('.tx-conversation-stream__pill').exists()).toBe(false)
  })

  it('exposes scrollToIndex and scrollToBottom', async () => {
    const wrapper = mountStream()
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 500 * 96 })
    fireResize(control.element, 600)

    wrapper.vm.scrollToIndex(10)
    expect((control.element as any).scrollTop).toBe(10 * 96)

    wrapper.vm.scrollToBottom()
    expect((control.element as any).scrollTop).toBe(500 * 96)
    expect(wrapper.vm.atBottom).toBe(true)
  })

  it('observes the load-older sentinel after items arrive on an empty mount', async () => {
    const loadOlder = vi.fn(async () => ({ items: [], hasMore: true }))
    const wrapper = mountStream({ items: [], loadOlder, hasMoreInitial: true })
    await nextTick()

    // The sentinel lives in the non-empty branch, so an empty mount has none:
    // the observer used to be built once in onMounted and stay unattached.
    intersectionCallbacks = []

    await wrapper.setProps({ items: makeMessages(0, 5) })
    await nextTick()
    await nextTick()

    fireIntersection()
    await nextTick()

    expect(loadOlder).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('revives the history observer when hasMoreInitial is re-supplied', async () => {
    const loadOlder = vi.fn(async () => ({ items: [], hasMore: false }))
    const wrapper = mountStream({ items: makeMessages(0, 5), loadOlder, hasMoreInitial: true })
    await nextTick()

    fireIntersection()
    await nextTick()
    await nextTick()
    expect(loadOlder).toHaveBeenCalledTimes(1)

    // hasMore is now false, which disconnects the observer. Swapping in a
    // different conversation with hasMoreInitial: true must rebuild it —
    // hasMore used to be seeded once at setup and never re-synced.
    intersectionCallbacks = []
    await wrapper.setProps({ hasMoreInitial: false })
    await wrapper.setProps({ items: makeMessages(100, 5), hasMoreInitial: true })
    await nextTick()
    await nextTick()

    expect(intersectionCallbacks.length).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('hands every rendered window item to the ResizeObserver', async () => {
    // Regression guard for the estimate-forever failure mode: a rendered row
    // that is never observed keeps its 96px estimate and overlaps its taller
    // neighbours. Mount with items already present (the restored-thread
    // shape), then require observation coverage of the whole window.
    const wrapper = mountStream({ items: makeMessages(0, 40) })
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 40 * 96 })
    fireResize(control.element, 600)
    await nextTick()
    await nextTick()

    const rendered = wrapper.findAll('.tx-conversation-stream__item')
    expect(rendered.length).toBeGreaterThan(0)
    for (const item of rendered)
      expect(observedTargets.has(item.element)).toBe(true)
  })

  it('observes the rows a short thread renders at mount, though its window never moves', async () => {
    // The 40-item case above passes on the window shifting after mount: the
    // opening scroll-to-latest remounts every row with the observer in place.
    // A short restored thread fits the first window, so nothing remounts — its
    // rows were registered during the first render, before the observer
    // existed, and kept their estimates, stacked over one another, until a
    // scroll happened to re-render the list.
    const wrapper = mountStream({ items: makeMessages(0, 4) })
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 4 * 96 })
    fireResize(control.element, 600)
    await nextTick()
    await nextTick()

    const rendered = wrapper.findAll('.tx-conversation-stream__item')
    expect(rendered.length).toBe(3)
    for (const item of rendered)
      expect(observedTargets.has(item.element)).toBe(true)
  })

  it('offsets range and scrollToIndex by the measured spacer origin', async () => {
    // Hosts pad the scroller (HomePage: 28px); the transcript's coordinate
    // space starts below that padding, not at the scroller's content top.
    const wrapper = mountStream()
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 500 * 96 + 28 })

    const spacer = wrapper.find('.tx-conversation-stream__spacer').element as HTMLElement
    control.element.getBoundingClientRect = () => ({ top: 0 } as DOMRect)
    // Layout-faithful: the spacer's viewport position slides up as the host scrolls.
    spacer.getBoundingClientRect = () =>
      ({ top: 28 - (control.element as any).scrollTop } as DOMRect)

    fireResize(control.element, 600)
    await nextTick()

    wrapper.vm.scrollToIndex(10)
    expect((control.element as any).scrollTop).toBe(28 + 10 * 96)
  })

  it('anchors scrollTop even when prepending onto a 1-item thread', async () => {
    const wrapper = mountStream({ items: makeMessages(100, 1) })
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 800 })
    fireResize(control.element, 600)
    await nextTick()

    ;(control.element as any).scrollTop = 200
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')

    await wrapper.setProps({ items: [...makeMessages(95, 5), ...makeMessages(100, 1)] })
    await nextTick()
    await nextTick()

    expect((control.element as any).scrollTop).toBe(200 + 5 * 96)
  })

  it('exposes reactive following, emits following-change, and renders rail/overlay/header/footer/padding props', async () => {
    const wrapper = mount(TxConversationStream as any, {
      props: {
        items: makeMessages(0, 10),
        itemKey: 'id',
        topPadding: 24,
        bottomClearance: 120,
        pillBottom: 42,
        itemGap: 16,
        scrollToBottomLabel: 'Jump down',
      },
      slots: {
        header: '<div class="stream-header">Start</div>',
        footer: '<div class="stream-footer">End</div>',
        rail: ({ items, activeIndex }: { items: Message[], activeIndex: number }) =>
          h('div', { class: 'stream-rail' }, `${items.length}:${activeIndex}`),
        overlay: ({ following }: { following: boolean }) =>
          h('div', { class: 'stream-overlay' }, String(following)),
        item: ({ item }: { item: Message }) => h('div', { class: 'msg' }, item.text),
      },
    })
    const control = stubScroller(wrapper, { clientHeight: 400, scrollHeight: 2000 })
    fireResize(control.element, 400)
    await nextTick()

    const styleAttr = wrapper.find('.tx-conversation-stream').attributes('style') ?? ''
    expect(styleAttr).toContain('--tx-conversation-stream-pad-top: 24px')
    expect(styleAttr).toContain('--tx-conversation-stream-pad-bottom: 120px')
    expect(styleAttr).toContain('--tx-conversation-stream-pill-bottom: 42px')
    expect(styleAttr).toContain('--tx-conversation-stream-item-gap: 16px')
    expect(wrapper.find('.stream-header').text()).toBe('Start')
    expect(wrapper.find('.stream-footer').text()).toBe('End')
    expect(wrapper.find('.stream-rail').text()).toBe('10:9')
    expect(wrapper.vm.following).toBe(true)

    ;(control.element as any).scrollTop = 100
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')
    await nextTick()

    expect(wrapper.vm.following).toBe(false)
    expect(wrapper.emitted('following-change')?.at(-1)).toEqual([false])
    expect(wrapper.find('.stream-overlay').text()).toBe('false')
    expect(wrapper.find('.tx-conversation-stream__pill').attributes('aria-label')).toBe('Jump down')
  })

  it('reports the live item index when detached inside a tall live response past cache.totalHeight()', async () => {
    const wrapper = mount(TxConversationStream as any, {
      props: {
        items: makeMessages(0, 5),
        itemKey: 'id',
        estimatedItemHeight: 100,
      },
      slots: {
        rail: ({ activeIndex }: { activeIndex: number }) =>
          h('div', { class: 'stream-rail' }, String(activeIndex)),
        item: ({ item }: { item: Message }) => h('div', { class: 'msg' }, item.text),
      },
    })
    // 4 virtual items = 400px spacer, plus a 1400px tall live response (scrollHeight 1800px).
    const control = stubScroller(wrapper, { clientHeight: 400, scrollHeight: 1800 })
    fireResize(control.element, 400)
    await nextTick()

    // Scroll mid-way inside the live response (scrollTop 600 < maxScroll 1400, so atBottom is false).
    ;(control.element as any).scrollTop = 600
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')
    await nextTick()

    expect(wrapper.vm.atBottom).toBe(false)
    expect(wrapper.find('.stream-rail').text()).toBe('4')
  })

  it('observes #header height changes, refreshes spacerTop, and preserves detached scroll position', async () => {
    const wrapper = mount(TxConversationStream as any, {
      props: {
        items: makeMessages(0, 20),
        itemKey: 'id',
        estimatedItemHeight: 100,
      },
      slots: {
        header: '<div class="dynamic-header">Context summary</div>',
        item: ({ item }: { item: Message }) => h('div', { class: 'msg' }, item.text),
      },
    })
    const control = stubScroller(wrapper, { clientHeight: 400, scrollHeight: 2200 })
    const header = wrapper.find('.tx-conversation-stream__header').element as HTMLElement
    expect(observedTargets.has(header)).toBe(true)

    fireResize(control.element, 400)
    fireResize(header, 40)
    await nextTick()

    // Detach mid-history.
    ;(control.element as any).scrollTop = 500
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')
    await nextTick()
    expect(wrapper.vm.atBottom).toBe(false)

    // Header expands from 40px to 110px (+70px): detached reader shifts by +70px and spacerTop becomes 110px.
    control.setScrollHeight(2270)
    fireResize(header, 110)
    await nextTick()

    expect((control.element as any).scrollTop).toBe(570)

    wrapper.vm.scrollToIndex(3)
    expect((control.element as any).scrollTop).toBe(110 + 3 * 100)
  })

  it('does not jump scrollTop when a row straddling the viewport top grows at its bottom', async () => {
    const wrapper = mountStream({ items: makeMessages(0, 30), estimatedItemHeight: 400 })
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 30 * 400 })
    fireResize(control.element, 600)
    await nextTick()

    // Park mid-way through row 5 (offset 2000..2400): scrollTop 2150 sits inside row 5.
    ;(control.element as any).scrollTop = 2150
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')
    await nextTick()

    const items = wrapper.findAll('.tx-conversation-stream__item')
    const row5 = items.find(node => node.text() === 'Message 5')
    expect(row5).toBeDefined()

    // Row 5 expands by +40px (e.g. hover footer opens below the top edge).
    fireResize(row5!.element, 440)
    await nextTick()

    // Visible content at scrollTop 2150 did not move — scrollTop must hold steady.
    expect((control.element as any).scrollTop).toBe(2150)
  })

  it('compensates scrollTop post-flush for rows completely above the viewport without re-arming follow', async () => {
    const wrapper = mountStream({ items: makeMessages(0, 30), estimatedItemHeight: 100 })
    const control = stubScroller(wrapper, { clientHeight: 600, scrollHeight: 30 * 100 })
    fireResize(control.element, 600)
    await nextTick()

    // Park at scrollTop 1000 (row 10 is at the top edge; row 8 spans 800..900 completely above).
    ;(control.element as any).scrollTop = 1000
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')
    await nextTick()
    expect(wrapper.vm.following).toBe(false)

    const row8 = wrapper.findAll('.tx-conversation-stream__item').find(node => node.text() === 'Message 8')
    expect(row8).toBeDefined()

    control.setScrollHeight(30 * 100 + 250)
    fireResize(row8!.element, 350)
    await nextTick()

    expect((control.element as any).scrollTop).toBe(1250)
    // The async scroll event for that compensation shift must not re-enable following.
    await wrapper.find('.tx-conversation-stream__scroller').trigger('scroll')
    expect(wrapper.vm.following).toBe(false)
  })

  it('ignores zero-height resize entries when the scroller is hidden', async () => {
    const wrapper = mountStream({ items: makeMessages(0, 10), estimatedItemHeight: 100 })
    let clientHeight = 600
    const element = wrapper.find('.tx-conversation-stream__scroller').element as HTMLElement
    Object.defineProperty(element, 'clientHeight', { get: () => clientHeight, configurable: true })
    Object.defineProperty(element, 'scrollHeight', { get: () => 2000, configurable: true })
    Object.defineProperty(element, 'scrollTop', { value: 0, writable: true, configurable: true })
    Object.defineProperty(element, 'scrollTo', { value: (o: { top: number }) => { (element as any).scrollTop = o.top }, configurable: true })

    fireResize(element, 600)
    await nextTick()

    const row0 = wrapper.findAll('.tx-conversation-stream__item')[0]!
    fireResize(row0.element, 300)
    await nextTick()
    const spacerBeforeHide = wrapper.find('.tx-conversation-stream__spacer').attributes('style')

    // Tab switches away (`display: none`): scroller and rows report 0 height.
    clientHeight = 0
    fireResize(element, 0)
    fireResize(row0.element, 0)
    await nextTick()

    expect(wrapper.find('.tx-conversation-stream__spacer').attributes('style')).toBe(spacerBeforeHide)
  })

  it('holds streaming bottom-follow during pointer interaction and disengages when opening a disclosure outside bounded scroll', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(TxConversationStream, {
        props: {
          items: makeMessages(0, 3),
          itemKey: (m: Message) => m.id,
          estimatedItemHeight: 100,
          streaming: true,
        },
        slots: {
          item: ({ item }: { item: Message }) =>
            h('div', { class: 'row-body' }, [
              h('button', { type: 'button', class: 'outside-toggle', 'aria-expanded': 'false' }, item.text),
              h('div', { 'data-tx-bounded-scroll': 'true' }, [
                h('button', { type: 'button', class: 'inside-toggle', 'aria-expanded': 'false' }, 'Inner'),
              ]),
            ]),
        },
      })
      const control = stubScroller(wrapper, { clientHeight: 400, scrollHeight: 1000 })
      fireResize(control.element, 400)
      await nextTick()
      // Park at the real bottom (scrollHeight - clientHeight = 600) after initial mount flush.
      ;(control.element as any).scrollTop = 600
      expect(wrapper.vm.following).toBe(true)

      // Pressing inside a bounded-scroll panel holds auto-follow temporarily without disengaging.
      await wrapper.find('.inside-toggle').trigger('pointerdown')
      expect(wrapper.vm.following).toBe(true)
      control.setScrollHeight(1200)
      fireResize(wrapper.find('.tx-conversation-stream__item').element, 200)
      await nextTick()
      await vi.advanceTimersByTimeAsync(120)
      // While pointer is held, scrollTop must stay put so the click target does not drift.
      expect((control.element as any).scrollTop).toBe(600)

      window.dispatchEvent(new Event('pointerup'))
      await vi.advanceTimersByTimeAsync(100)
      expect(wrapper.vm.following).toBe(true)
      // Once released past the click window, deferred follow resumes toward the new bottom (800).
      await vi.advanceTimersByTimeAsync(500)
      expect((control.element as any).scrollTop).toBeGreaterThan(600)

      // Pressing a collapsed disclosure directly in the stream disengages follow so the expanded card stays visible.
      await wrapper.find('.outside-toggle').trigger('pointerdown')
      expect(wrapper.vm.following).toBe(false)
      window.dispatchEvent(new Event('pointerup'))
      await vi.advanceTimersByTimeAsync(100)
      expect(wrapper.vm.following).toBe(false)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('protects iOS bottom rubber-band bounce while disengaging on genuine upward touch drag', async () => {
    const wrapper = mountStream({ items: makeMessages(0, 12), estimatedItemHeight: 100 })
    const control = stubScroller(wrapper, { clientHeight: 400, scrollHeight: 1200 })
    fireResize(control.element, 400)
    await nextTick()

    const scroller = wrapper.find('.tx-conversation-stream__scroller')
    ;(control.element as any).scrollTop = 800
    await scroller.trigger('scroll')
    expect(wrapper.vm.following).toBe(true)

    // Bottom rubber-band stretch past target (800 -> 840 -> 800) must keep following armed.
    await scroller.trigger('touchstart', { touches: [{ clientY: 520 }] })
    await scroller.trigger('touchmove', { touches: [{ clientY: 460 }] })
    ;(control.element as any).scrollTop = 840
    await scroller.trigger('scroll')
    await scroller.trigger('touchend', { changedTouches: [{ clientY: 460 }] })
    ;(control.element as any).scrollTop = 800
    await scroller.trigger('scroll')
    expect(wrapper.vm.following).toBe(true)

    // Genuine upward scroll (finger moving down from 300 -> 332) disengages immediately.
    await scroller.trigger('touchstart', { touches: [{ clientY: 300 }] })
    await scroller.trigger('touchmove', { touches: [{ clientY: 332 }] })
    ;(control.element as any).scrollTop = 768
    await scroller.trigger('scroll')
    await scroller.trigger('touchend', { changedTouches: [{ clientY: 332 }] })
    expect(wrapper.vm.following).toBe(false)
  })

  it('configures mobile overscroll containment, momentum scrolling, and 44x44px coarse-pointer pill target', () => {
    expect(conversationStreamSource).toContain('overscroll-behavior-y: contain;')
    expect(conversationStreamSource).toContain('-webkit-overflow-scrolling: touch;')
    expect(conversationStreamSource).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{[\s\S]*min-width:\s*44px;[\s\S]*min-height:\s*44px;/)
    expect(conversationStreamSource).toContain('touch-action: manipulation;')
    expect(conversationStreamSource).toContain('-webkit-tap-highlight-color: transparent;')
  })
})
