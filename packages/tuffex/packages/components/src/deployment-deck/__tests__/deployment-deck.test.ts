import type { DeploymentDeckStage } from '../src/types'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { formatStageDuration, sampleMatrixIntensity } from '../src/matrix'
import TxDeploymentDeck from '../src/TxDeploymentDeck.vue'

class ObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): never[] {
    return []
  }
}

function createRafHarness() {
  let nextId = 1
  const callbacks = new Map<number, FrameRequestCallback>()
  const request = vi.fn((cb: FrameRequestCallback) => {
    const id = nextId++
    callbacks.set(id, cb)
    return id
  })
  const cancel = vi.fn((id: number) => {
    callbacks.delete(id)
  })
  vi.stubGlobal('requestAnimationFrame', request)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  return {
    pendingCount: () => callbacks.size,
  }
}

const SAMPLE_STAGES: DeploymentDeckStage[] = [
  { id: 'init', title: 'Initializing', status: 'success', duration: 2.4, timestamp: '11:54:27.231', log: 'Running build in iad1' },
  { id: 'clone', title: 'Cloning', status: 'success', duration: 1.2, timestamp: '11:54:29.804', log: 'Checked out main@d3e856a' },
  { id: 'install', title: 'Installing', status: 'success', duration: 3.8, timestamp: '11:54:31.542', log: 'Running "pnpm install"' },
  { id: 'build', title: 'Building', status: 'running', duration: 4, progress: 0.62, timestamp: '11:54:36.892', log: 'Collecting page data...', tone: 'warning' },
  { id: 'deploy', title: 'Deploying', status: 'pending', log: 'Waiting for build artifact' },
]

const mountedWrappers: Array<{ unmount: () => void }> = []
function mountTracked(...args: Parameters<typeof mount>) {
  const wrapper = mount(...args)
  mountedWrappers.push(wrapper)
  return wrapper
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ObserverStub)
  vi.stubGlobal('IntersectionObserver', ObserverStub)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

afterEach(() => {
  while (mountedWrappers.length > 0) mountedWrappers.pop()?.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('txDeploymentDeck', () => {
  it('auto-focuses the running stage and stacks preceding stages above it', () => {
    const wrapper = mountTracked(TxDeploymentDeck, {
      props: { stages: SAMPLE_STAGES },
    })

    const front = wrapper.find('.tx-deployment-deck__card.is-front')
    expect(front.attributes('data-stage-id')).toBe('build')
    expect(front.find('.tx-deployment-deck__title').text()).toBe('Building')
    expect(front.find('.tx-deployment-deck__log').text()).toBe('Collecting page data...')

    const stacked = wrapper.findAll('.tx-deployment-deck__card.is-stacked')
    expect(stacked).toHaveLength(3)
    expect(stacked.map(n => n.attributes('data-stage-id'))).toEqual(['init', 'clone', 'install'])
  })

  it('caps visible stack cards with maxVisibleStack and supports inspecting stacked cards', async () => {
    const wrapper = mountTracked(TxDeploymentDeck, {
      props: { stages: SAMPLE_STAGES, maxVisibleStack: 2 },
    })

    const stacked = wrapper.findAll('.tx-deployment-deck__card.is-stacked')
    expect(stacked).toHaveLength(2)
    expect(stacked.map(n => n.attributes('data-stage-id'))).toEqual(['clone', 'install'])

    await stacked[0]!.find('button').trigger('click')
    await nextTick()

    expect(wrapper.emitted('update:activeIndex')?.[0]).toEqual([1])
    expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({ index: 1, stage: { id: 'clone' } })
    expect(wrapper.find('.tx-deployment-deck__card.is-front').attributes('data-stage-id')).toBe('clone')
  })

  it('announces active stage in polite live region and stops rAF on blur/unmount', async () => {
    const raf = createRafHarness()
    const wrapper = mountTracked(TxDeploymentDeck, {
      props: { stages: SAMPLE_STAGES },
    })
    await nextTick()

    expect(wrapper.find('[role="status"]').text()).toContain('Building: running')
    expect(raf.pendingCount()).toBe(1)

    window.dispatchEvent(new Event('blur'))
    await nextTick()
    expect(raf.pendingCount()).toBe(0)

    window.dispatchEvent(new Event('focus'))
    await nextTick()
    expect(raf.pendingCount()).toBe(1)

    wrapper.unmount()
    expect(raf.pendingCount()).toBe(0)
  })

  it('computes bounded LED matrix intensities and formats durations', () => {
    const pendingVal = sampleMatrixIntensity(4, 3, 24, 8, { status: 'pending', timeSec: 1, reducedMotion: false })
    const runHeadVal = sampleMatrixIntensity(12, 4, 24, 8, { status: 'running', progress: 0.52, timeSec: 1, reducedMotion: false })
    const errVal = sampleMatrixIntensity(12, 4, 24, 8, { status: 'error', timeSec: 1, reducedMotion: true })

    expect(pendingVal).toBeGreaterThanOrEqual(0)
    expect(pendingVal).toBeLessThan(0.2)
    expect(runHeadVal).toBeGreaterThan(pendingVal)
    expect(errVal).toBeGreaterThan(0.2)

    expect(formatStageDuration(2.44)).toBe('2.4s')
    expect(formatStageDuration(12.6)).toBe('13s')
    expect(formatStageDuration('4s')).toBe('4s')
    expect(formatStageDuration(undefined)).toBe('')
  })
})
