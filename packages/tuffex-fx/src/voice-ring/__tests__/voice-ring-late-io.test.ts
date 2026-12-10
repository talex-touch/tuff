// A disconnected IntersectionObserver can still deliver an entry it queued before
// disconnect(). Such a late entry must not restart work TxVoiceRing already cleaned up.
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import TxVoiceRing from '../src/TxVoiceRing.vue'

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

function deliver(records: ObserverRecord[]): void {
  if (records.length === 0)
    throw new Error('no matching IntersectionObserver')
  for (const record of records)
    record.callback([{ isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry], record.observer)
}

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

let frames = 0

beforeEach(() => {
  observers = []
  frames = 0
  vi.stubGlobal('IntersectionObserver', IntersectionObserverStub)
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('Path2D', class Path2DStub {
    constructor() {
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

describe('late IntersectionObserver entries (TxVoiceRing)', () => {
  it('keeps a replaced or unmounted TxVoiceRing observer from starting the loop', async () => {
    const wrapper = mount(TxVoiceRing, { props: { paused: false } })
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
})
