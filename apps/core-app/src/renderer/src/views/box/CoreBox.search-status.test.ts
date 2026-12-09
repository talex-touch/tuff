// @vitest-environment jsdom
import type { TuffItem, TuffSearchResult } from '@talex-touch/utils'
import type { IBoxOptions } from '../../modules/box/adapter'
import type * as VueUse from '@vueuse/core'
import type * as Vue from 'vue'
import type { Ref } from 'vue'
import { registerTxFxComponent } from '@talex-touch/tuffex/utils'
import { TxPrismGlow } from '@talex-touch/tuffex-fx/prism-glow'
import { TxTextTransformer } from '@talex-touch/tuffex-fx/text-transformer'
import { TxStatusHint } from '@talex-touch/tuffex/status-hint'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { mount, type VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearCoreBoxFooterFeedback,
  COREBOX_FOOTER_FEEDBACK_MS,
  showCoreBoxFooterFeedback
} from '../../modules/box/meta-actions/footer-feedback'
import CoreBox from './CoreBox.vue'

/**
 * The header's status slot, on the real useSearch with the search streams driven by hand:
 * - the searching glow means "nothing of this query is on screen yet", not "the session is still
 *   open" — the files keep a session open for seconds after the apps land
 *   (09-26-corebox-pulse-semantics); it is the header's first child and retracts as the wrapper
 *   grows;
 * - the search status is announced from one always-mounted live region on the wrapper; the quieter
 *   "still searching" status follows the glow's rule, and the texts drawn in the header are visual
 *   copies shown only when motion is degraded;
 * - an action's outcome shows here when there is no footer to show it (plugin UI mode).
 */

interface StreamOptions {
  onData: (payload: unknown) => void
  onError?: (error: unknown) => void
  onEnd?: () => void
}

interface SearchStream {
  sessionId: string
  options: StreamOptions
}

const state = vi.hoisted(() => ({
  listeners: new Map<string, (payload?: unknown) => void>(),
  lowBatteryMode: undefined as unknown as Ref<boolean>,
  canvasEnabled: undefined as unknown as Ref<boolean>,
  canvasItems: undefined as unknown as Ref<
    Array<{ area: string; x: number; y: number; w: number; h: number; visible?: boolean }>
  >,
  searchStreams: [] as SearchStream[],
  /** CoreBox's window, or a DivisionBox with a config: reactive, as the real one is. */
  windowState: undefined as unknown as {
    type: 'corebox' | 'division-box'
    divisionBox?: { config?: { url?: string } }
  }
}))

vi.mock('@talex-touch/utils/transport', () => {
  const nameOf = (event: unknown): string =>
    typeof event === 'string'
      ? event
      : ((event as { toEventName?: () => string } | null)?.toEventName?.() ?? String(event))
  return {
    useTuffTransport: () => ({
      on: (event: unknown, callback: (payload?: unknown) => void) => {
        state.listeners.set(nameOf(event), callback)
        return () => {
          state.listeners.delete(nameOf(event))
        }
      },
      send: async (event: unknown) => (nameOf(event).includes('provider') ? [] : undefined),
      stream: async (event: unknown, _payload: unknown, options: StreamOptions) => {
        if (nameOf(event) === 'core-box:search:session') {
          const sessionId = `session-${state.searchStreams.length + 1}`
          state.searchStreams.push({ sessionId, options })
          options.onData({ type: 'session', sessionId })
        }
        return { cancel: () => {} }
      }
    })
  }
})

vi.mock('~/components/render/addon/TuffItemAddon.vue', () => ({
  default: { name: 'TuffItemAddon', props: ['type', 'item'], template: '<aside />' }
}))

vi.mock('@vueuse/core', async (importOriginal) => {
  const original = await importOriginal<typeof VueUse>()
  const { ref } = await vi.importActual<typeof Vue>('vue')
  return {
    ...original,
    useElementSize: () => ({ width: ref(0) }),
    useDebounceFn: (fn: (...args: unknown[]) => unknown) =>
      Object.assign((...args: unknown[]) => fn(...args), { cancel: () => {} })
  }
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

vi.mock('~/modules/platform/renderer-platform', () => ({
  useRendererPlatform: () => ({ isMac: false })
}))

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: {
    animation: { listItemStagger: false, resultTransition: false },
    diagnostics: { verboseLogs: false },
    recommendation: { enabled: true },
    searchEngine: { logsEnabled: false },
    tools: { autoHide: false, autoPaste: { enable: true, time: 5 } }
  }
}))

vi.mock('~/modules/hooks/core-box', async () => {
  const { reactive } = await vi.importActual<typeof Vue>('vue')
  state.windowState = reactive({ type: 'corebox' })
  return {
    isDivisionBoxMode: () => state.windowState.type === 'division-box',
    windowState: state.windowState
  }
})

vi.mock('~/modules/hooks/useBatteryOptimizer', async () => {
  const { ref } = await vi.importActual<typeof Vue>('vue')
  state.lowBatteryMode = ref(false)
  return {
    useBatteryOptimizer: () => ({ lowBatteryMode: state.lowBatteryMode }),
    useGlobalBatteryOptimizer: () => ({ lowBatteryMode: state.lowBatteryMode })
  }
})

vi.mock('~/modules/style/sanitizeUserCss', () => ({
  sanitizeUserCss: (css: string) => css
}))

vi.mock('~/utils/dev-log', () => ({ devLog: () => {} }))

// For the tests that mount the real footer: no file index is building.
vi.mock('~/composables/useFileIndexMonitor', async () => {
  const { ref } = await vi.importActual<typeof Vue>('vue')
  return {
    useFileIndexMonitor: () => ({ onProgressUpdate: () => () => {}, indexProgress: ref(null) })
  }
})

vi.mock('~/modules/box/item-sdk', async () => {
  const { ref } = await vi.importActual<typeof Vue>('vue')
  return { useBoxItems: () => ({ items: ref([]) }) }
})

vi.mock('../../modules/box/adapter/transport/input-transport', () => ({
  createCoreBoxInputTransport: () => ({ broadcast: () => {} })
}))

vi.mock('../../modules/box/adapter/hooks/useResize', () => ({ useResize: () => {} }))

vi.mock('../../modules/box/adapter/hooks/useClipboardChannel', () => ({
  getLatestClipboard: async () => null
}))

vi.mock('../../modules/box/adapter/hooks/useActionPanel', () => ({
  useActionPanel: () => ({ executeAction: async () => {} })
}))

vi.mock('../../modules/box/adapter/hooks/useChannel', () => ({
  useChannel: (_boxOptions: IBoxOptions) => {}
}))

vi.mock('../../modules/box/adapter/hooks/useClipboard', () => ({
  useClipboard: () => ({
    handlePaste: () => {},
    clearClipboard: () => {},
    resetAutoPasteState: () => {},
    cleanup: () => {}
  })
}))

vi.mock('../../modules/box/adapter/hooks/useDetach', () => ({
  useDetach: () => ({
    detachFeature: async () => {},
    detachUIMode: async () => {},
    openFlowPanel: async () => {},
    dispatchFlow: async () => {}
  })
}))

vi.mock('../../modules/box/adapter/hooks/useFocus', () => ({
  useFocus: () => ({
    focusInput: () => {},
    focusWindowAndInput: async () => {},
    getSummonId: () => null
  })
}))

vi.mock('../../modules/box/adapter/hooks/useKeyboard', () => ({
  useKeyboard: () => ({ scrollActiveItemIntoView: () => {} })
}))

vi.mock('../../modules/box/adapter/hooks/useVisibility', () => ({
  useVisibility: () => ({ cleanup: () => {}, checkAutoClear: () => {} })
}))

vi.mock('../../modules/box/adapter/hooks/flip-layout', () => ({
  captureFlipSnapshot: () => null,
  playFlip: () => 0
}))

vi.mock('./theme', async () => {
  const { computed, ref } = await vi.importActual<typeof Vue>('vue')
  state.canvasEnabled = ref(false)
  state.canvasItems = ref([])
  return {
    useCoreBoxTheme: () => ({
      themeConfig: ref({
        logo: { position: 'hidden' },
        input: { background: 'default', border: 'default' },
        results: { hoverStyle: 'default' },
        customCSS: ''
      }),
      themeCSSVars: ref({}),
      canvasConfig: computed(() => ({
        items: state.canvasItems.value,
        columns: 12,
        rowHeight: 24,
        gap: 8,
        colorVars: undefined,
        customCSS: ''
      })),
      canvasEnabled: state.canvasEnabled
    })
  }
})

const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/', component: { template: '<div />' } }]
})

/** Whether the stub footer says it is on screen, as the real one exposes it. */
const footerOnScreen = ref(true)

const stubs = {
  BoxInput: { template: '<div class="box-input-stub" />' },
  BoxGrid: { template: '<section />' },
  CoreBoxFooter: defineComponent({
    name: 'CoreBoxFooter',
    setup(_props, { expose }) {
      expose({ onScreen: computed(() => footerOnScreen.value) })
      return () => h('footer', { class: 'footer-stub' })
    }
  }),
  CoreBoxRender: {
    props: ['item'],
    template: '<div class="normal-list-row" :data-id="item.id">{{ item.render.basic.title }}</div>'
  },
  DivisionBoxHeader: { template: '<div />' },
  PrefixPart: { template: '<div />' },
  TagSection: { template: '<div />' },
  TuffIcon: { template: '<i />' },
  teleport: true
}

/** The searching cue's anti-flicker delay (CoreBox.vue), and the settling status's. */
const CUE_DELAY_MS = 600
const SETTLING_DELAY_MS = 300
const MIN_SHOWN_MS = 400

function row(id: string): TuffItem {
  return {
    id,
    kind: 'command',
    source: { id: 'test-source', type: 'system' },
    render: { mode: 'default', basic: { title: id } }
  } as TuffItem
}

function emit(stream: SearchStream, chunk: object): void {
  stream.options.onData({ sessionId: stream.sessionId, ...chunk })
}

function snapshot(
  stream: SearchStream,
  text: string,
  ids: string[],
  extra: Partial<TuffSearchResult> = {}
): void {
  const result: TuffSearchResult = {
    items: ids.map(row),
    query: { text, inputs: [] },
    duration: 1,
    sources: [],
    sessionId: stream.sessionId,
    ...extra
  }
  emit(stream, { type: 'snapshot', result })
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  await nextTick()
}

async function wait(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await nextTick()
}

let wrapper: VueWrapper | null = null

/** CoreBox with its opening recommendation grid landed and nothing in flight. */
async function openCoreBox({ realFooter = false } = {}): Promise<VueWrapper> {
  wrapper = mount(CoreBox, {
    global: { plugins: [router], stubs: realFooter ? { ...stubs, CoreBoxFooter: false } : stubs }
  })
  await flush()
  const opening = state.searchStreams.at(-1)!
  snapshot(opening, '', ['recommended'])
  emit(opening, { type: 'complete' })
  await flush()
  return wrapper
}

async function search(query: string): Promise<SearchStream> {
  state.listeners.get('core-box:input:set-query')?.({ value: query })
  await flush()
  return state.searchStreams.at(-1)!
}

function glowActive(coreBox: VueWrapper): boolean {
  return coreBox.getComponent(TxPrismGlow).props('active') === true
}

function settlingStatus(coreBox: VueWrapper) {
  return coreBox.find('.CoreBox-SearchStatus--settling')
}

function progressStatus(coreBox: VueWrapper) {
  return coreBox.find('.CoreBox-SearchStatus--progress')
}

/** The one live region the search status is announced from. */
function searchAnnouncer(coreBox: VueWrapper) {
  return coreBox.get('.CoreBox-Wrapper > .CoreBox-SearchStatus-Live')
}

beforeEach(() => {
  registerTxFxComponent('text-transformer', TxTextTransformer)
  vi.useFakeTimers()
  state.listeners.clear()
  state.searchStreams.length = 0
  state.lowBatteryMode.value = false
  state.canvasEnabled.value = false
  state.canvasItems.value = []
  state.windowState.type = 'corebox'
  delete state.windowState.divisionBox
  footerOnScreen.value = true
  clearCoreBoxFooterFeedback()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  clearCoreBoxFooterFeedback()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('CoreBox searching cue', () => {
  it('lights the glow only while the query waits for its first rows', async () => {
    const coreBox = await openCoreBox()
    const stream = await search('wx')

    await wait(CUE_DELAY_MS)
    expect(glowActive(coreBox)).toBe(true)
    expect(searchAnnouncer(coreBox).text()).toBe('corebox.searching')

    snapshot(stream, 'wx', ['wechat'])
    await wait(MIN_SHOWN_MS)
    // The apps are up while the files keep the session open: no glow, and still busy.
    expect(glowActive(coreBox)).toBe(false)
    expect(coreBox.get('.CoreBoxRes').attributes('aria-busy')).toBe('true')
    expect(searchAnnouncer(coreBox).text()).toBe('corebox.searchingMore')

    emit(stream, { type: 'complete' })
    await wait(MIN_SHOWN_MS)
    expect(searchAnnouncer(coreBox).text()).toBe('')
    expect(settlingStatus(coreBox).exists()).toBe(false)
    expect(progressStatus(coreBox).exists()).toBe(false)
  })

  it('never lights the glow when the first rows beat its delay, however long the files take', async () => {
    const coreBox = await openCoreBox()
    const stream = await search('wx')

    await wait(CUE_DELAY_MS / 3)
    snapshot(stream, 'wx', ['wechat'])
    await flush()

    // Before this change the glow followed `loading`, which the file layer holds for seconds.
    for (let elapsed = 0; elapsed < 3_000; elapsed += 250) {
      await wait(250)
      expect(glowActive(coreBox), `${elapsed}ms after the apps landed`).toBe(false)
    }
    expect(coreBox.find('.CoreBox-SearchStatus--progress').exists()).toBe(false)
  })

  it('holds a glow that did light for its minimum, so rows landing right after it never blink it', async () => {
    const coreBox = await openCoreBox()
    const stream = await search('wx')
    await wait(CUE_DELAY_MS)
    expect(glowActive(coreBox)).toBe(true)

    await wait(50)
    snapshot(stream, 'wx', ['wechat'])
    await flush()
    expect(glowActive(coreBox)).toBe(true)

    await wait(MIN_SHOWN_MS - 50 - 10)
    expect(glowActive(coreBox)).toBe(true)
    await wait(20)
    expect(glowActive(coreBox)).toBe(false)
  })

  it('only announces the settling status while the glow animates, drawing no text', async () => {
    const coreBox = await openCoreBox()
    const stream = await search('wx')
    snapshot(stream, 'wx', ['wechat'])
    await wait(SETTLING_DELAY_MS)

    expect(searchAnnouncer(coreBox).text()).toBe('corebox.searchingMore')
    expect(settlingStatus(coreBox).exists()).toBe(false)
  })

  it('shows the settling status on screen in low-battery mode, as a visual copy', async () => {
    state.lowBatteryMode.value = true
    const coreBox = await openCoreBox()
    const stream = await search('wx')
    snapshot(stream, 'wx', ['wechat'])
    await wait(SETTLING_DELAY_MS)

    expect(settlingStatus(coreBox).text()).toBe('corebox.searchingMore')
    expect(settlingStatus(coreBox).classes()).not.toContain('sr-only')
    expect(settlingStatus(coreBox).attributes('role')).toBeUndefined()
    expect(settlingStatus(coreBox).attributes('aria-hidden')).toBe('true')
    expect(searchAnnouncer(coreBox).text()).toBe('corebox.searchingMore')
  })

  it('shows both statuses on screen when the system asks for reduced motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    const coreBox = await openCoreBox()
    const stream = await search('wx')

    await wait(CUE_DELAY_MS)
    // No glow without motion: the searching text stands in for it.
    expect(glowActive(coreBox)).toBe(false)
    expect(progressStatus(coreBox).text()).toBe('corebox.searching')
    expect(progressStatus(coreBox).classes()).not.toContain('sr-only')
    expect(progressStatus(coreBox).attributes('aria-hidden')).toBe('true')

    snapshot(stream, 'wx', ['wechat'])
    await wait(MIN_SHOWN_MS)
    expect(settlingStatus(coreBox).text()).toBe('corebox.searchingMore')
    expect(settlingStatus(coreBox).classes()).not.toContain('sr-only')
  })
})

/**
 * The search status is announced from one live region, mounted with CoreBox and never replaced:
 * several screen readers (VoiceOver with Chromium in particular) do not announce a live region
 * that is inserted already filled, which is how the status texts used to arrive. The texts in the
 * header's status slot are a visual copy, drawn only when motion is degraded.
 */
describe('CoreBox search status announcer', () => {
  it('is mounted before any search, then says searching, still searching and nothing, in place', async () => {
    wrapper = mount(CoreBox, { global: { plugins: [router], stubs } })
    await flush()
    const coreBox = wrapper
    const region = searchAnnouncer(coreBox)
    expect(region.attributes('role')).toBe('status')
    expect(region.attributes('aria-live')).toBe('polite')
    expect(region.classes()).toContain('sr-only')
    expect(region.text()).toBe('')

    const opening = state.searchStreams.at(-1)!
    snapshot(opening, '', ['recommended'])
    emit(opening, { type: 'complete' })
    const stream = await search('wx')
    await wait(CUE_DELAY_MS)
    expect(searchAnnouncer(coreBox).text()).toBe('corebox.searching')

    snapshot(stream, 'wx', ['wechat'])
    await wait(MIN_SHOWN_MS)
    expect(searchAnnouncer(coreBox).text()).toBe('corebox.searchingMore')

    emit(stream, { type: 'complete' })
    await wait(MIN_SHOWN_MS)
    expect(searchAnnouncer(coreBox).text()).toBe('')
    // One node the whole time: only its text changed.
    expect(searchAnnouncer(coreBox).element).toBe(region.element)
  })

  it.each([
    { motion: 'animating', lowBattery: false },
    { motion: 'degraded', lowBattery: true }
  ])(
    'carries each status in exactly one live region with motion $motion',
    async ({ lowBattery }) => {
      state.lowBatteryMode.value = lowBattery
      const coreBox = await openCoreBox()
      const stream = await search('wx')

      const soleRegionSaying = (message: string): void => {
        const regions = announcing(coreBox, message)
        expect(regions, message).toHaveLength(1)
        expect(regions[0].element).toBe(searchAnnouncer(coreBox).element)
      }

      await wait(CUE_DELAY_MS)
      soleRegionSaying('corebox.searching')
      expect(progressStatus(coreBox).exists()).toBe(lowBattery)

      snapshot(stream, 'wx', ['wechat'])
      await wait(MIN_SHOWN_MS)
      soleRegionSaying('corebox.searchingMore')
      expect(settlingStatus(coreBox).exists()).toBe(lowBattery)
    }
  )

  it('does not announce a status again when motion degrades while it is up', async () => {
    const coreBox = await openCoreBox()
    await search('wx')
    await wait(CUE_DELAY_MS)
    expect(searchAnnouncer(coreBox).text()).toBe('corebox.searching')
    expect(progressStatus(coreBox).exists()).toBe(false)

    const changes: MutationRecord[] = []
    const observer = new MutationObserver((records) => changes.push(...records))
    observer.observe(searchAnnouncer(coreBox).element, {
      childList: true,
      characterData: true,
      subtree: true
    })

    // The battery runs low mid-search: the glow goes out and the visual copy takes its place.
    state.lowBatteryMode.value = true
    await flush()
    expect(glowActive(coreBox)).toBe(false)
    expect(progressStatus(coreBox).text()).toBe('corebox.searching')
    expect(progressStatus(coreBox).attributes('role')).toBeUndefined()
    expect(progressStatus(coreBox).attributes('aria-hidden')).toBe('true')

    changes.push(...observer.takeRecords())
    observer.disconnect()
    expect(changes).toEqual([])
    expect(announcing(coreBox, 'corebox.searching')).toHaveLength(1)
  })

  it('falls silent the moment a search fails, leaving the failure to its alert', async () => {
    const coreBox = await openCoreBox()
    const stream = await search('wx')
    await wait(CUE_DELAY_MS)
    expect(searchAnnouncer(coreBox).text()).toBe('corebox.searching')

    stream.options.onError?.(new Error('search failed'))
    await flush()

    // The cue is held for its 400ms minimum; the status is not said over the failure meanwhile.
    expect(searchAnnouncer(coreBox).text()).toBe('')
    expect(announcing(coreBox, 'corebox.searchFailed')).toHaveLength(1)
    expect(coreBox.get('[role="alert"]').text()).toBe('corebox.searchFailed')
  })

  it('stays silent while a plugin view hides the input', async () => {
    const coreBox = await openCoreBox()
    const opening = await search('translate')
    const activate = [{ id: 'plugin-features', hideResults: true }]
    // Activate the hidden-input plugin view while the opening search is still in-flight:
    // the live region must stay silent even though the results region is still busy.
    snapshot(opening, 'translate', [], { activate })
    await flush()
    expect(coreBox.find('.box-input-stub').exists()).toBe(false)

    await wait(CUE_DELAY_MS)
    expect(coreBox.get('.CoreBoxRes').attributes('aria-busy')).toBe('true')
    expect(searchAnnouncer(coreBox).text()).toBe('')

    // Once the view is active, further input forwards to the plugin view without firing a global search.
    emit(opening, { type: 'complete', activate })
    await flush()
    const streamsBefore = state.searchStreams.length
    await search('translate this')
    await wait(CUE_DELAY_MS)

    expect(state.searchStreams).toHaveLength(streamsBefore)
    expect(coreBox.get('.CoreBoxRes').attributes('aria-busy')).toBeUndefined()
    expect(searchAnnouncer(coreBox).text()).toBe('')
  })

  it('stays silent in a detached DivisionBox, whose header is its own', async () => {
    // A detached DivisionBox runs its searches here, under the DivisionBox header.
    state.windowState.type = 'division-box'
    state.windowState.divisionBox = { config: { url: 'tuff://detached' } }
    const coreBox = await openCoreBox()

    await search('wx')
    await wait(CUE_DELAY_MS)

    expect(coreBox.get('.CoreBoxRes').attributes('aria-busy')).toBe('true')
    expect(coreBox.find('.CoreBox-SearchGlow').exists()).toBe(false)
    expect(searchAnnouncer(coreBox).text()).toBe('')
  })

  it('keeps the status and an action’s outcome apart when both change within a second', async () => {
    /** Whether `region`'s content changed since the last ask: a change is an announcement. */
    function watchRegion(region: Element) {
      const records: MutationRecord[] = []
      const observer = new MutationObserver((batch) => records.push(...batch))
      observer.observe(region, { childList: true, characterData: true, subtree: true })
      return {
        changed(): boolean {
          records.push(...observer.takeRecords())
          return records.splice(0).length > 0
        },
        stop: () => observer.disconnect()
      }
    }

    const coreBox = await openCoreBox()
    const stream = await search('wx')
    await wait(CUE_DELAY_MS)
    const status = watchRegion(searchAnnouncer(coreBox).element)
    const outcome = watchRegion(announcer(coreBox).element)

    // 600ms: an action's outcome lands while "searching" is up.
    showCoreBoxFooterFeedback('已复制')
    await flush()
    expect(outcome.changed()).toBe(true)
    expect(status.changed()).toBe(false)

    // 650ms the rows land, and at 1000ms the status moves on under the outcome.
    await wait(50)
    snapshot(stream, 'wx', ['wechat'])
    await wait(MIN_SHOWN_MS - 50)
    expect(searchAnnouncer(coreBox).text()).toBe('corebox.searchingMore')
    expect(status.changed()).toBe(true)
    expect(outcome.changed()).toBe(false)
    expect(announcer(coreBox).text()).toBe('已复制')

    // 1800ms: the outcome clears, and the status is not said again.
    await wait(COREBOX_FOOTER_FEEDBACK_MS - MIN_SHOWN_MS)
    expect(announcer(coreBox).text()).toBe('')
    expect(outcome.changed()).toBe(true)
    expect(status.changed()).toBe(false)

    // The session completes: the status clears, and the outcome's region is left alone.
    emit(stream, { type: 'complete' })
    await wait(MIN_SHOWN_MS)
    expect(searchAnnouncer(coreBox).text()).toBe('')
    expect(status.changed()).toBe(true)
    expect(outcome.changed()).toBe(false)
    status.stop()
    outcome.stop()
  })
})

describe('CoreBox searching glow mount', () => {
  it('mounts the glow first in the MainBox header, watching the wrapper grow', async () => {
    const coreBox = await openCoreBox()
    const glow = coreBox.getComponent(TxPrismGlow)

    // Under the header content: first in div.CoreBox, which is its own stacking context.
    expect(coreBox.get('div.CoreBox').element.firstElementChild).toBe(glow.element)
    expect(glow.classes()).toContain('CoreBox-SearchGlow')
    // The header never grows; the wrapper does when results land. Without this binding the glow
    // fades out instead of retracting the moment the box expands.
    expect(glow.props('growTarget')).toBe(coreBox.get('.CoreBox-Wrapper').element)
  })
})

function headerFeedback(coreBox: VueWrapper) {
  return coreBox.find('.CoreBox .CoreBox-ActionFeedback')
}

/**
 * The text a screen reader reads. While an outcome's hint animates, the morph engine draws the
 * message twice, as a hidden copy plus aria-hidden segments, so `.text()` would read it twice.
 */
function accessibleText(wrapper: { element: Node }): string {
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    if (node instanceof Element && node.getAttribute('aria-hidden') === 'true') return ''
    return Array.from(node.childNodes, read).join('')
  }
  return read(wrapper.element).trim()
}

/** The one live region an action's outcome is announced from. */
function announcer(coreBox: VueWrapper) {
  return coreBox.get('.CoreBox-Wrapper > .CoreBox-ActionFeedback-Live')
}

/**
 * Every live region saying `message`: an outcome is announced by exactly one. `aria-live="off"`
 * marks a node that is not one (the outcome's visual copies carry it).
 */
function announcing(coreBox: VueWrapper, message: string) {
  return coreBox
    .findAll('[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"]')
    .filter((region) => accessibleText(region) === message)
}

/**
 * An action's outcome shows in the footer while the footer is on screen, and in the header's status
 * slot while it is not: not rendered (a plugin view over the results, no rows), or rendered but
 * parked below the results for an item that hides its hints. One live region announces it either way.
 */
describe('CoreBox action feedback', () => {
  /** A plugin view attached over the results: no result area, so no footer. */
  async function openPluginView(): Promise<VueWrapper> {
    const coreBox = await openCoreBox()
    const stream = await search('translate')
    // The session's end carries the activation state too, as main sends it.
    const activate = [{ id: 'plugin-features', hideResults: true }]
    snapshot(stream, 'translate', ['translate-feature'], { activate })
    emit(stream, { type: 'complete', activate })
    await flush()
    expect(coreBox.find('.footer-stub').exists()).toBe(false)
    return coreBox
  }

  /** A result list, whose footer is on screen or parked as `footerOnScreen` says. */
  async function openList(): Promise<VueWrapper> {
    const coreBox = await openCoreBox()
    const stream = await search('wx')
    snapshot(stream, 'wx', ['wechat'])
    emit(stream, { type: 'complete' })
    await flush()
    expect(coreBox.find('.footer-stub').exists()).toBe(true)
    return coreBox
  }

  it('shows and announces an action’s outcome in the header in plugin UI mode', async () => {
    const coreBox = await openPluginView()
    expect(announcer(coreBox).attributes('role')).toBe('status')
    expect(announcer(coreBox).text()).toBe('')

    showCoreBoxFooterFeedback('已复制')
    await flush()

    expect(accessibleText(headerFeedback(coreBox))).toBe('已复制')
    expect(headerFeedback(coreBox).classes()).toContain('is-success')
    expect(announcing(coreBox, '已复制')).toHaveLength(1)
    expect(announcer(coreBox).text()).toBe('已复制')

    await wait(COREBOX_FOOTER_FEEDBACK_MS)
    expect(headerFeedback(coreBox).exists()).toBe(false)
    // Still mounted, so the next outcome is announced too.
    expect(announcer(coreBox).text()).toBe('')
  })

  it('shows a failure the same way, marked as one', async () => {
    const coreBox = await openPluginView()

    showCoreBoxFooterFeedback('操作失败', 'error')
    await flush()

    expect(headerFeedback(coreBox).classes()).toContain('is-error')
    expect(headerFeedback(coreBox).get('.CoreBoxActionFeedback-Icon').classes()).toContain(
      'i-ri-error-warning-line'
    )
    // The footer's hint, header-sized, in the danger hue.
    expect(coreBox.getComponent(TxStatusHint).props()).toMatchObject({ tone: 'danger', size: 'sm' })
    expect(announcer(coreBox).text()).toBe('操作失败')
  })

  it('keeps the header’s outcome mounted while messages change', async () => {
    const coreBox = await openPluginView()

    showCoreBoxFooterFeedback('已固定')
    await flush()
    const element = headerFeedback(coreBox).element

    showCoreBoxFooterFeedback('已取消固定')
    await flush()
    // The same element, so the new words morph out of the old ones.
    expect(headerFeedback(coreBox).element === element, 'the same element').toBe(true)
    expect(accessibleText(headerFeedback(coreBox))).toBe('已取消固定')
    expect(announcer(coreBox).text()).toBe('已取消固定')
  })

  it('lands the outcome in place once CoreBox’s motion gate closes', async () => {
    const coreBox = await openPluginView()
    showCoreBoxFooterFeedback('已固定')
    await flush()
    expect(headerFeedback(coreBox).classes()).toContain('is-animated')
    expect(headerFeedback(coreBox).find('[tx-morph-root]').exists()).toBe(true)

    // The battery runs low while it is up: it stops where it is, and the next one never moves.
    state.lowBatteryMode.value = true
    await flush()
    expect(headerFeedback(coreBox).classes()).not.toContain('is-animated')
    expect(headerFeedback(coreBox).find('[tx-morph-root]').exists()).toBe(false)

    showCoreBoxFooterFeedback('已取消固定')
    await flush()
    expect(headerFeedback(coreBox).classes()).not.toContain('is-animated')
    expect(headerFeedback(coreBox).find('[tx-morph-root]').exists()).toBe(false)
    expect(accessibleText(headerFeedback(coreBox))).toBe('已取消固定')
  })

  it('leaves the outcome to the footer while the footer is on screen, announced once', async () => {
    const coreBox = await openList()

    showCoreBoxFooterFeedback('已复制')
    await flush()

    expect(headerFeedback(coreBox).exists()).toBe(false)
    expect(announcing(coreBox, '已复制')).toHaveLength(1)
    expect(announcer(coreBox).text()).toBe('已复制')
  })

  it('shows it in the header while the footer is rendered but parked out of view', async () => {
    footerOnScreen.value = false
    const coreBox = await openList()

    showCoreBoxFooterFeedback('已复制')
    await flush()

    expect(accessibleText(headerFeedback(coreBox))).toBe('已复制')
    expect(announcing(coreBox, '已复制')).toHaveLength(1)
  })

  it('shows it in the header when there are no rows, which also leaves no footer', async () => {
    const coreBox = await openCoreBox()
    const stream = await search('nothing-matches')
    snapshot(stream, 'nothing-matches', [])
    emit(stream, { type: 'complete' })
    await flush()
    expect(coreBox.find('.footer-stub').exists()).toBe(false)

    showCoreBoxFooterFeedback('已复制')
    await flush()

    expect(accessibleText(headerFeedback(coreBox))).toBe('已复制')
    expect(announcing(coreBox, '已复制')).toHaveLength(1)
  })

  it('moves it between the footer and the header without announcing it again', async () => {
    footerOnScreen.value = false
    const coreBox = await openList()
    showCoreBoxFooterFeedback('已复制')
    await flush()
    expect(accessibleText(headerFeedback(coreBox))).toBe('已复制')

    const changes: MutationRecord[] = []
    const observer = new MutationObserver((records) => changes.push(...records))
    observer.observe(announcer(coreBox).element, {
      childList: true,
      characterData: true,
      subtree: true
    })

    // The footer slides in and out again while the outcome is up.
    footerOnScreen.value = true
    await flush()
    expect(headerFeedback(coreBox).exists()).toBe(false)
    footerOnScreen.value = false
    await flush()
    expect(accessibleText(headerFeedback(coreBox))).toBe('已复制')

    changes.push(...observer.takeRecords())
    observer.disconnect()
    expect(changes).toEqual([])
  })

  it('routes action feedback to the header when canvas mode explicitly hides the footer, and keeps it in the footer for the unconfigured fallback', async () => {
    state.canvasEnabled.value = true
    state.canvasItems.value = [
      { area: 'results', x: 0, y: 0, w: 12, h: 8 },
      { area: 'footer', x: 0, y: 8, w: 12, h: 1, visible: false }
    ]
    const coreBox = await openList()

    showCoreBoxFooterFeedback('已复制')
    await flush()
    expect(coreBox.get('.footer-stub').attributes('style')).toContain('display: none')
    expect(accessibleText(headerFeedback(coreBox))).toBe('已复制')

    // Removing the hidden footer item falls back to a full-width canvas footer, so feedback returns there.
    state.canvasItems.value = [{ area: 'results', x: 0, y: 0, w: 12, h: 8 }]
    await flush()
    expect(coreBox.get('.footer-stub').attributes('style')).toContain('grid-column: 1 / -1')
    expect(headerFeedback(coreBox).exists()).toBe(false)
  })

  it('announces from outside the header, which a DivisionBox can hide', async () => {
    const coreBox = await openList()

    expect(coreBox.findAll('.CoreBox-ActionFeedback-Live')).toHaveLength(1)
    expect(announcer(coreBox).element.closest('.CoreBox')).toBeNull()
  })
})

describe('CoreBox action feedback with the real footer', () => {
  /** A plugin result hiding every hint: the footer parks below the results for it. */
  const hintless = {
    id: 'translate-feature',
    kind: 'feature',
    source: { id: 'plugin-features', type: 'plugin' },
    render: { mode: 'default', basic: { title: 'Translate' } },
    meta: {
      pluginName: 'touch-translation',
      footerHints: {
        primary: { visible: false },
        secondary: { visible: false },
        quickSelect: { visible: false }
      }
    }
  } as unknown as TuffItem

  async function openListWith(items: TuffItem[]): Promise<VueWrapper> {
    const coreBox = await openCoreBox({ realFooter: true })
    const stream = await search('wx')
    snapshot(stream, 'wx', [], { items })
    emit(stream, { type: 'complete' })
    // The footer came up with the recommendation grid; it follows the new item after its
    // 100ms debounce.
    await wait(100)
    expect(coreBox.find('.CoreBoxFooter').exists()).toBe(true)
    return coreBox
  }

  it('leaves an outcome to a footer showing its item, and announces it once', async () => {
    const coreBox = await openListWith([row('wechat')])
    expect(coreBox.get('.CoreBoxFooter').classes()).toContain('display')

    showCoreBoxFooterFeedback('已复制')
    await flush()

    expect(accessibleText(coreBox.get('.CoreBoxFooter .FooterFeedback'))).toBe('已复制')
    expect(headerFeedback(coreBox).exists()).toBe(false)
    expect(announcing(coreBox, '已复制')).toHaveLength(1)
  })

  it('takes an outcome over from a footer parked for an item hiding every hint', async () => {
    const coreBox = await openListWith([hintless])
    expect(coreBox.get('.CoreBoxFooter').classes()).not.toContain('display')

    showCoreBoxFooterFeedback('已复制')
    await flush()

    expect(accessibleText(headerFeedback(coreBox))).toBe('已复制')
    expect(coreBox.find('.CoreBoxFooter .FooterFeedback').exists()).toBe(false)
    expect(announcing(coreBox, '已复制')).toHaveLength(1)
  })

  it.each([
    { gate: 'open', lowBattery: false, reducedMotion: false },
    { gate: 'closed by low battery', lowBattery: true, reducedMotion: false },
    { gate: 'closed by reduced motion', lowBattery: false, reducedMotion: true }
  ])(
    'moves the footer’s outcome only with the motion gate $gate',
    async ({ lowBattery, reducedMotion }) => {
      state.lowBatteryMode.value = lowBattery
      if (reducedMotion) {
        vi.stubGlobal('matchMedia', (query: string) => ({
          matches: query.includes('prefers-reduced-motion: reduce'),
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {}
        }))
      }
      const coreBox = await openListWith([row('wechat')])

      showCoreBoxFooterFeedback('已复制')
      await flush()

      const moves = !lowBattery && !reducedMotion
      const feedback = coreBox.get('.CoreBoxFooter .FooterFeedback')
      expect(feedback.classes().includes('is-animated')).toBe(moves)
      expect(feedback.find('[tx-morph-root]').exists()).toBe(moves)
      expect(accessibleText(feedback)).toBe('已复制')
    }
  )
})

/**
 * Main tells CoreBox what the ⌘K card covers it with (`CoreBoxEvents.metaOverlay.panelState`): the
 * space a grown window added is painted, and CoreBox's own content goes out of focus while the card
 * shows a Flow page. The blur itself is CSS on `CoreBox-Wrapper--meta-blur`, seen in the real
 * window; this pins the switch.
 */
describe('CoreBox under the ⌘K card', () => {
  function publishPanelState(payload: unknown): void {
    const listener = state.listeners.get(CoreBoxEvents.metaOverlay.panelState.toEventName())
    expect(listener, 'expected CoreBox to listen for the panel state').toBeTypeOf('function')
    listener!(payload)
  }

  function wrapperClasses(coreBox: VueWrapper): string[] {
    return coreBox.get('.CoreBox-Wrapper').classes()
  }

  it('goes out of focus while the card shows a Flow page, and back in focus after', async () => {
    const coreBox = await openCoreBox()
    expect(wrapperClasses(coreBox)).not.toContain('CoreBox-Wrapper--meta-blur')

    publishPanelState({ visible: true, grown: true, blur: true })
    await flush()
    expect(wrapperClasses(coreBox)).toContain('CoreBox-Wrapper--meta-blur')
    expect(wrapperClasses(coreBox)).toContain('CoreBox-Wrapper--meta-fill')

    // Back to the action list: in focus again, the window the card grew still painted.
    publishPanelState({ visible: true, grown: true, blur: false })
    await flush()
    expect(wrapperClasses(coreBox)).not.toContain('CoreBox-Wrapper--meta-blur')
    expect(wrapperClasses(coreBox)).toContain('CoreBox-Wrapper--meta-fill')

    publishPanelState({ visible: true, grown: false, blur: true })
    await flush()
    publishPanelState({ visible: false, grown: false, blur: false })
    await flush()
    expect(wrapperClasses(coreBox)).not.toContain('CoreBox-Wrapper--meta-blur')
    expect(wrapperClasses(coreBox)).not.toContain('CoreBox-Wrapper--meta-fill')
  })
})
