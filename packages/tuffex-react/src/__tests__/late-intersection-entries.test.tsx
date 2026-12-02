// A disconnected IntersectionObserver can still deliver an entry it queued before
// disconnect(). Such a late entry must not restart work a component already
// cleaned up, while the observer the component currently holds keeps working.
import type { AiToolCallPart } from '../components/ai-agent'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TxConversationStream, TxToolCallCard } from '../components/ai-agent'
import { TxBotAvatar, TxMatrixLoader, TxThinkingOrb } from '../components/ai-ui'
import { TxMotion } from '../components/pro-motion'
import { cleanupAll, mount } from './render-helper'

/** Open subscriptions to the shared bot-avatar ticker. */
const ticker = vi.hoisted(() => ({ subscribed: 0 }))

vi.mock('../components/ai-ui/bot-avatar/ticker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/ai-ui/bot-avatar/ticker')>()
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

const connected = () => observers.filter(record => !record.disconnected)
const disconnected = () => observers.filter(record => record.disconnected)

/** Hand each observer one intersecting entry, as a browser flushing its queue would. */
function deliver(records: ObserverRecord[]): void {
  if (records.length === 0)
    throw new Error('no matching IntersectionObserver')
  act(() => {
    for (const record of records) {
      const entry = { isIntersecting: true, intersectionRatio: 1, target: document.body } as unknown as IntersectionObserverEntry
      record.callback([entry], record.observer)
    }
  })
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
  cleanupAll()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('late IntersectionObserver entries', () => {
  it('subscribes TxBotAvatar to the ticker only from its current observer', () => {
    const tree = mount(<TxBotAvatar />)
    deliver(connected())
    expect(ticker.subscribed, 'the live entry subscribes').toBe(1)

    tree.rerender(<TxBotAvatar paused />)
    expect(ticker.subscribed, 'pausing unsubscribes').toBe(0)
    deliver(disconnected())
    expect(ticker.subscribed, 'entry after pausing').toBe(0)

    tree.rerender(<TxBotAvatar />)
    const current = connected()
    deliver(current)
    expect(ticker.subscribed, 'the current observer subscribes once').toBe(1)

    tree.unmount()
    deliver(current)
    expect(ticker.subscribed, 'entry after unmount').toBe(0)
  })

  for (const [name, render] of [
    ['TxThinkingOrb', (speed: number) => <TxThinkingOrb speed={speed} />],
    ['TxMatrixLoader', (speed: number) => <TxMatrixLoader speed={speed} />],
  ] as const) {
    it(`keeps a replaced or unmounted ${name} effect from starting the loop`, () => {
      const tree = mount(render(1))
      let before = frames
      deliver(connected())
      expect(frames - before, 'the live entry starts the loop').toBe(1)

      // A new speed re-runs the effect under a fresh observer.
      tree.rerender(render(2))
      before = frames
      deliver(disconnected())
      expect(frames - before, 'entry from the replaced effect').toBe(0)
      before = frames
      deliver(connected())
      expect(frames - before, 'the current observer still starts the loop').toBe(1)

      tree.unmount()
      before = frames
      deliver(disconnected())
      expect(frames - before, 'entry after unmount').toBe(0)
    })
  }

  it('keeps an unmounted TxToolCallCard from restarting its interval', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const toolCall: AiToolCallPart = { type: 'tool-call', id: 't1', name: 'search-files', status: 'running' }
    const tree = mount(<TxToolCallCard toolCall={toolCall} />)
    expect(vi.getTimerCount(), 'a running card ticks').toBe(1)

    tree.unmount()
    expect(vi.getTimerCount(), 'unmounting stops the interval').toBe(0)
    deliver(disconnected())
    expect(vi.getTimerCount(), 'entry after unmount').toBe(0)
  })

  it('loads older TxConversationStream items only from a mounted observer', async () => {
    const items = [{ id: 'a', text: 'a' }, { id: 'b', text: 'b' }]
    const render = (loadOlder: () => Promise<{ hasMore: boolean }>) => (
      <TxConversationStream
        items={items}
        itemKey="id"
        hasMoreInitial
        loadOlder={loadOlder}
        renderItem={({ item }: { item: { text: string } }) => <div>{item.text}</div>}
      />
    )

    const lateLoad = vi.fn(async () => ({ hasMore: true }))
    mount(render(lateLoad)).unmount()
    deliver(disconnected())
    await act(async () => {})
    expect(lateLoad, 'entry after unmount').not.toHaveBeenCalled()

    observers = []
    const liveLoad = vi.fn(async () => ({ hasMore: true }))
    mount(render(liveLoad))
    deliver(connected())
    await act(async () => {})
    expect(liveLoad, 'the current observer still loads').toHaveBeenCalledTimes(1)
  })

  it('reports TxMotion visibility only from a mounted observer', () => {
    const onVisibleChange = vi.fn()
    const tree = mount(<TxMotion variant="in-view" onVisibleChange={onVisibleChange}><span>x</span></TxMotion>)
    deliver(connected())
    expect(onVisibleChange, 'the live entry reports').toHaveBeenCalledTimes(1)

    tree.unmount()
    deliver(disconnected())
    expect(onVisibleChange, 'entry after unmount').toHaveBeenCalledTimes(1)
  })
})
