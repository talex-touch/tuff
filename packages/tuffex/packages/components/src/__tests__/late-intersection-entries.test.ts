// A disconnected IntersectionObserver can still deliver an entry it queued before
// disconnect() (motion-activity.test.ts relies on the same browser behaviour).
// Such a late entry must not restart work a component already cleaned up, while
// the observer the component currently holds keeps working.
import type { AiToolCallPart } from '../ai-elements/src/types'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import TxBotAvatar from '../bot-avatar/src/TxBotAvatar.vue'
import TxConversationStream from '../conversation-stream/src/TxConversationStream.vue'
import TxThinkingOrb from '../thinking-orb/src/TxThinkingOrb.vue'
import TxToolCallCard from '../tool-call-card/src/TxToolCallCard.vue'
import TxVoiceRing from '../voice-ring/src/TxVoiceRing.vue'

/** Open subscriptions to the shared bot-avatar ticker. */
const ticker = vi.hoisted(() => ({ subscribed: 0 }))

vi.mock('../bot-avatar/src/ticker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../bot-avatar/src/ticker')>()
  return {
    ...actual,
    subscribe: (fn: (dt: number) => void) => {
      ticker.subscribed++
      const unsubscribe = actual.subscribe(fn)
      let done = false
      return () => {
        if (!done) {
          done = true
          ticker.subscribed--
        }
        unsubscribe()
      }
    },
  }
})

interface ObserverRecord {
  callback: IntersectionObserverCallback
  observer: IntersectionObserver
  disconnected: boolean
}

let observers: ObserverRecord[] = []

class IntersectionObserverStub {
  private record: ObserverRecord

  constructor(callback: IntersectionObserverCallback) {
    this.record = { callback, observer: this as unknown as IntersectionObserver, disconnected: false }
    observers.push(this.record)
  }

  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    this.record.disconnected = true
  }

  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const connected = () => observers.filter(record => !record.disconnected)
const disconnected = () => observers.filter(record => record.disconnected)

/** Hand each observer one intersecting entry, as a browser flushing its queue would. */
function deliver(records: ObserverRecord[]): void {
  if (records.length === 0)
    throw new Error('no matching IntersectionObserver')
  for (const record of records)
    record.callback([{ isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry], record.observer)
}

/** Stands in for jsdom's missing canvas 2D API: every read or call returns the same inert proxy. */
function inertContext(): unknown {
  const proxy: unknown = new Proxy(() => {}, {
    get: (_target, key) => {
      if (key === Symbol.toPrimitive)
        return () => 0
      if (key === 'then')
        return undefined
      return proxy
    },
    set: () => true,
    apply: () => proxy,
  })
  return proxy
}

/** requestAnimationFrame calls made since the test began. */
let frames = 0

beforeEach(() => {
  observers = []
  frames = 0
  ticker.subscribed = 0
  vi.stubGlobal('IntersectionObserver', IntersectionObserverStub)
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  // BotAvatar bakes its idle frame through ImageData and Path2D, which jsdom also lacks.
  vi.stubGlobal('ImageData', class ImageData {
    data: Uint8ClampedArray
    width: number
    height: number
    constructor(a: number | Uint8ClampedArray, b: number, c?: number) {
      if (typeof a === 'number') {
        this.width = a
        this.height = b
        this.data = new Uint8ClampedArray(Math.max(0, a * b * 4))
      }
      else {
        this.data = a
        this.width = b
        this.height = c ?? a.length / 4 / b
      }
    }
  })
  vi.stubGlobal('Path2D', class Path2DStub {
    constructor() {
      // Hand back the inert proxy so addPath() and friends are no-ops too.
      return inertContext() as Path2DStub
    }
  })
  vi.stubGlobal('requestAnimationFrame', () => ++frames)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => inertContext() as RenderingContext)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('late IntersectionObserver entries', () => {
  it('keeps a replaced or unmounted TxVoiceRing observer from starting the loop', async () => {
    const wrapper = mount(TxVoiceRing, { props: { paused: false } })
    await nextTick()
    let before = frames
    deliver(connected())
    expect(frames - before, 'the live entry starts the loop').toBe(1)

    // A new speed restarts the loop under a fresh observer.
    await wrapper.setProps({ speed: 2 })
    await nextTick()
    before = frames
    deliver(disconnected())
    expect(frames - before, 'entry from the replaced observer').toBe(0)
    before = frames
    deliver(connected())
    expect(frames - before, 'the current observer still starts the loop').toBe(1)

    wrapper.unmount()
    before = frames
    deliver(disconnected())
    expect(frames - before, 'entry after unmount').toBe(0)
  })

  it('subscribes TxBotAvatar to the ticker only from its current observer', async () => {
    const wrapper = mount(TxBotAvatar)
    await nextTick()
    deliver(connected())
    expect(ticker.subscribed, 'the live entry subscribes').toBe(1)

    await wrapper.setProps({ paused: true })
    await nextTick()
    expect(ticker.subscribed, 'pausing unsubscribes').toBe(0)
    deliver(disconnected())
    expect(ticker.subscribed, 'entry after pausing').toBe(0)

    await wrapper.setProps({ paused: false })
    await nextTick()
    const current = connected()
    deliver(current)
    expect(ticker.subscribed, 'the current observer subscribes once').toBe(1)

    wrapper.unmount()
    deliver(current)
    expect(ticker.subscribed, 'entry after unmount').toBe(0)
  })

  it('keeps a replaced or unmounted TxThinkingOrb observer from starting the loop', async () => {
    const wrapper = mount(TxThinkingOrb, { props: { paused: false } })
    await nextTick()
    let before = frames
    deliver(connected())
    expect(frames - before, 'the live entry starts the loop').toBe(1)

    await wrapper.setProps({ speed: 2 })
    await nextTick()
    before = frames
    deliver(disconnected())
    expect(frames - before, 'entry from the replaced observer').toBe(0)
    before = frames
    deliver(connected())
    expect(frames - before, 'the current observer still starts the loop').toBe(1)

    wrapper.unmount()
    before = frames
    deliver(disconnected())
    expect(frames - before, 'entry after unmount').toBe(0)
  })

  it('keeps an unmounted TxToolCallCard from restarting its interval', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const toolCall: AiToolCallPart = { type: 'tool-call', id: 't1', name: 'search-files', status: 'running' }
    const wrapper = mount(TxToolCallCard, { props: { toolCall } })
    await nextTick()
    expect(vi.getTimerCount(), 'a running card ticks').toBe(1)

    wrapper.unmount()
    expect(vi.getTimerCount(), 'unmounting stops the interval').toBe(0)
    deliver(disconnected())
    expect(vi.getTimerCount(), 'entry after unmount').toBe(0)
  })

  it('loads older TxConversationStream items only from a mounted observer', async () => {
    const options = (loadOlder: () => Promise<{ hasMore: boolean }>) => ({
      props: { items: [{ id: 'a', text: 'a' }, { id: 'b', text: 'b' }], itemKey: 'id', hasMoreInitial: true, loadOlder },
      slots: { item: `<template #item="{ item }"><div class="msg">{{ item.text }}</div></template>` },
    })

    const lateLoad = vi.fn(async () => ({ hasMore: true }))
    const unmounted = mount(TxConversationStream, options(lateLoad))
    await nextTick()
    unmounted.unmount()
    deliver(disconnected())
    await Promise.resolve()
    expect(lateLoad, 'entry after unmount').not.toHaveBeenCalled()

    observers = []
    const liveLoad = vi.fn(async () => ({ hasMore: true }))
    const wrapper = mount(TxConversationStream, options(liveLoad))
    await nextTick()
    deliver(connected())
    await Promise.resolve()
    expect(liveLoad, 'the current observer still loads').toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})
