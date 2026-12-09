import type { TuffItem, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import type { Ref } from 'vue'
import type { IBoxOptions } from '..'
import type { IClipboardItem, IClipboardOptions } from './types'
import { createCoreBoxContextActionsOpenRequest, TuffInputType } from '@talex-touch/utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref, watch } from 'vue'
import { setRendererActivity } from '~/modules/telemetry/renderer-activity'
import { BoxMode } from '..'
import { useSearch } from './useSearch'
import { PLUGIN_ENTITY_ACTION_IDS as pluginActions } from '../../../../../../shared/plugin-entity'

const state = vi.hoisted(() => ({
  listeners: new Map<string, (payload?: unknown) => void>(),
  streams: new Map<
    string,
    {
      onData: (payload: unknown) => void
      onError?: (error: unknown) => void
      onEnd?: () => void
    }
  >(),
  searchRequests: [] as Array<{
    payload: unknown
    options: {
      onData: (payload: unknown) => void
      onError?: (error: unknown) => void
      onEnd?: () => void
    }
  }>,
  searchResultForRequest: null as
    | null
    | ((payload: unknown, requestIndex: number) => TuffSearchResult | Promise<TuffSearchResult>),
  /**
   * Emit the snapshot without merging the session id into the result. `sessionId` is optional on
   * TuffSearchResult, and the harness used to inject it unconditionally - which is exactly why no
   * existing test could reach #830.
   */
  snapshotOmitsSessionId: false,
  /** Hold back `complete`/`onEnd` so a test can drive the updates that stream in before it. */
  deferCompletion: false,
  releaseCompletion: null as null | (() => void),
  /** Hold the transport start Promise after it has delivered stream chunks. */
  deferStreamStartup: false,
  releaseStreamStartup: null as null | (() => void),
  rejectStreamStartup: null as null | ((error: Error) => void),
  /** Delivers a newer row between the snapshot and complete chunks. */
  updateBeforeCompletion: null as TuffItem[] | null,
  /** Makes the selected search session fail before its snapshot. */
  searchErrorForRequest: null as null | ((payload: unknown, requestIndex: number) => Error | null),
  streamCancel: vi.fn(),
  beforeUnmountCallbacks: [] as Array<() => void>,
  send: vi.fn(),
  appSetting: {
    searchEngine: { logsEnabled: false },
    diagnostics: { verboseLogs: false },
    recommendation: { enabled: true },
    tools: {
      autoHide: true,
      autoPaste: { enable: true, time: 5 }
    }
  },
  windowState: {
    type: 'corebox' as 'corebox' | 'division-box',
    divisionBox: null
  },
  backgroundAppLaunch: false,
  boxItems: [] as TuffItem[],
  boxItemsRef: null as Ref<TuffItem[]> | null,
  latestClipboard: null as IClipboardItem | null,
  latestClipboardRequests: [] as unknown[],
  dispatchEvent: vi.fn()
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    on: (event: { toEventName?: () => string } | string, callback: (payload?: unknown) => void) => {
      const key = typeof event === 'string' ? event : event.toEventName?.() || String(event)
      state.listeners.set(key, callback)
      return () => {
        state.listeners.delete(key)
      }
    },
    stream: async (
      event: { toEventName?: () => string } | string,
      payload: unknown,
      options: {
        onData: (payload: unknown) => void
        onError?: (error: unknown) => void
        onEnd?: () => void
        signal?: AbortSignal
      }
    ) => {
      const key = typeof event === 'string' ? event : event.toEventName?.() || String(event)
      const controller = {
        cancel: vi.fn(() => {
          state.streamCancel()
          options.onEnd?.()
        })
      }
      state.streams.set(key, options)
      if (key !== 'core-box:search:session') return controller

      const requestIndex = state.searchRequests.length + 1
      const sessionId = `stream-session-${requestIndex}`
      state.searchRequests.push({ payload, options })
      options.onData({ type: 'session', sessionId })
      const requestError = state.searchErrorForRequest?.(payload, requestIndex)
      if (requestError) {
        options.onError?.(requestError)
        return controller
      }
      const result =
        state.searchResultForRequest?.(payload, requestIndex) ??
        createSearchResult(getSearchQueryText(payload), requestIndex)
      void Promise.resolve(result).then((snapshot) => {
        // Genuinely removed, not merely left unmerged: createSearchResult bakes in its own
        // `session-N`, so skipping the merge would hand the caller a *different* id rather than
        // none - a test that then failed for the wrong reason.
        const { sessionId: _omitted, ...withoutSessionId } = snapshot
        options.onData({
          type: 'snapshot',
          sessionId,
          result: state.snapshotOmitsSessionId ? withoutSessionId : { ...snapshot, sessionId }
        })
        if (state.updateBeforeCompletion) {
          options.onData({ type: 'update', sessionId, items: state.updateBeforeCompletion })
        }
        const complete = (): void => {
          options.onData({ type: 'complete', sessionId, sources: snapshot.sources })
          options.onEnd?.()
        }
        if (state.deferCompletion) state.releaseCompletion = complete
        else complete()
      })
      if (state.deferStreamStartup) {
        const startup = Promise.withResolvers<void>()
        state.releaseStreamStartup = startup.resolve
        state.rejectStreamStartup = startup.reject
        await startup.promise
      }
      return controller
    },
    send: state.send
  })
}))

function createEvent(name: string) {
  return {
    toString: () => name,
    toEventName: () => name
  }
}

vi.mock('@talex-touch/utils/transport/event/builder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/utils/transport/event/builder')>()
  return {
    ...actual,
    defineRawEvent: (name: string) => createEvent(name)
  }
})

vi.mock('@vueuse/core', () => ({
  useDebounceFn: (fn: (...args: unknown[]) => unknown) => {
    const debounced = Object.assign((...args: unknown[]) => fn(...args), {
      cancel: vi.fn()
    })
    return debounced
  }
}))

vi.mock('vue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue')>()
  return {
    ...actual,
    onMounted: (callback: () => void) => callback(),
    onBeforeUnmount: (callback: () => void) => {
      state.beforeUnmountCallbacks.push(callback)
    }
  }
})

vi.mock('~/modules/box/item-sdk', () => ({
  useBoxItems: () => ({
    items: state.boxItemsRef ?? ref(state.boxItems)
  })
}))

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: state.appSetting
}))

vi.mock('~/utils/dev-log', () => ({
  devLog: vi.fn()
}))

vi.mock('~/modules/hooks/core-box', () => ({
  isDivisionBoxMode: () => state.windowState.type === 'division-box',
  windowState: state.windowState
}))

vi.mock('./detached-division', () => ({
  isDetachedDivisionItemMatch: () => false,
  parseDetachedDivisionConfig: () => null
}))

vi.mock('../transport/input-transport', () => ({
  createCoreBoxInputTransport: () => ({
    broadcast: vi.fn()
  })
}))

vi.mock('./app-launch-item', () => ({
  isBackgroundAppLaunchItem: () => state.backgroundAppLaunch
}))

vi.mock('./useResize', () => ({
  useResize: vi.fn()
}))

vi.mock('./useClipboardChannel', () => ({
  getLatestClipboard: vi.fn(async (request?: unknown) => {
    state.latestClipboardRequests.push(request)
    return state.latestClipboard
  })
}))

function createBoxOptions(): IBoxOptions {
  return {
    lastHidden: -1,
    mode: BoxMode.INPUT,
    focus: 0,
    file: { buffer: null, paths: [] },
    data: {},
    layout: undefined
  }
}

function createClipboardOptions(): IClipboardOptions {
  return {
    last: null,
    pendingAutoFillItem: null,
    detectedAt: null,
    lastClearedTimestamp: null,
    activeClipboardSource: null,
    lastTextAttachmentIdentity: null,
    lastTextAttachmentSource: null
  }
}

function createSearchResult(query: string, index = 1): TuffSearchResult {
  return {
    items: [
      {
        id: `item-${index}`,
        kind: 'app',
        source: { id: 'test-source', type: 'system' },
        render: { mode: 'default', basic: { title: `${query}-${index}` } }
      } as TuffItem
    ],
    query: { text: query, inputs: [] },
    duration: 1,
    sources: [],
    sessionId: `session-${index}`
  }
}

function getSearchQueryText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const query = (payload as { query?: unknown }).query
  if (!query || typeof query !== 'object') return ''
  const text = (query as { text?: unknown }).text
  return typeof text === 'string' ? text : ''
}

async function flushPromises(): Promise<void> {
  await nextTick()
  await Promise.resolve()
  await Promise.resolve()
}

describe('useSearch CoreBox reopen behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.listeners.clear()
    state.streams.clear()
    state.searchRequests.length = 0
    state.searchResultForRequest = null
    state.snapshotOmitsSessionId = false
    state.deferCompletion = false
    state.releaseCompletion = null
    state.deferStreamStartup = false
    state.releaseStreamStartup = null
    state.rejectStreamStartup = null
    state.updateBeforeCompletion = null
    state.searchErrorForRequest = null
    state.streamCancel.mockClear()
    state.beforeUnmountCallbacks.length = 0
    state.boxItems = []
    state.boxItemsRef = ref(state.boxItems)
    state.windowState.type = 'corebox'
    state.windowState.divisionBox = null
    state.backgroundAppLaunch = false
    state.latestClipboard = null
    state.latestClipboardRequests = []
    state.appSetting.recommendation.enabled = true
    state.send.mockReset()
    state.send.mockImplementation(async (event: unknown, _payload?: unknown) => {
      const eventName = typeof event === 'string' ? event : String(event)
      if (eventName.includes('provider')) return []
      return undefined
    })

    const windowEvents = new EventTarget()
    const mockWindow = {
      addEventListener: windowEvents.addEventListener.bind(windowEvents),
      removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
      dispatchEvent: vi.fn((event: Event) => {
        state.dispatchEvent(event)
        return windowEvents.dispatchEvent(event)
      }),
      setTimeout,
      clearTimeout
    }
    Object.defineProperty(globalThis, 'window', {
      value: mockWindow,
      configurable: true
    })

    if (typeof globalThis.CustomEvent === 'undefined') {
      Object.defineProperty(globalThis, 'CustomEvent', {
        value: class CustomEvent<T = unknown> extends Event {
          detail: T

          constructor(type: string, eventInitDict?: CustomEventInit<T>) {
            super(type, eventInitDict)
            this.detail = eventInitDict?.detail as T
          }
        },
        configurable: true
      })
    }
  })

  it('Enter on an installed plugin starts its first runnable feature session instead of navigating to detail', async () => {
    const options = createBoxOptions()
    const hook = useSearch(options, createClipboardOptions())
    await flushPromises()
    state.send.mockImplementation(async (event: unknown) => {
      if (String(event) === 'core-box:item:execute')
        return { activeProviders: ['plugin-features:notes'] }
      if (String(event).includes('provider')) return []
      return undefined
    })
    const runnable = {
      id: 'notes/write',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: 'Write' } },
      meta: {
        pluginName: 'notes',
        featureId: 'write',
        interaction: { type: 'webcontent', showInput: false }
      }
    } as TuffItem
    const entity = {
      id: 'plugin-entity:notes',
      kind: 'plugin',
      source: { id: 'plugin-entities', type: 'system' },
      render: { mode: 'default', basic: { title: 'Notes' } },
      meta: {
        extension: {
          pluginEntity: {
            name: 'notes',
            displayName: 'Notes',
            version: '1.0.0',
            description: '',
            dev: false,
            state: 'enabled',
            primaryAction: pluginActions.runFeature,
            features: [
              { id: 'unavailable', name: 'Unavailable', desc: '' },
              { id: 'write', name: 'Write', desc: '', item: runnable }
            ]
          }
        }
      }
    } as TuffItem
    await hook.handleExecute(entity)
    await flushPromises()
    expect(options.mode).toBe(BoxMode.FEATURE)
    expect(hook.activeActivations.value?.[0]).toMatchObject({
      id: 'plugin-features',
      showInput: false,
      meta: { pluginName: 'notes', featureId: 'write', feature: { id: 'notes/write' } }
    })
    const executed = state.send.mock.calls.filter(
      ([event]) => String(event) === 'core-box:item:execute'
    )
    expect(executed.map(([, payload]) => payload.item.id)).toEqual(['notes/write'])
  })

  it.each([
    ['disabled', pluginActions.enable],
    ['failed', pluginActions.reload]
  ])('keeps CoreBox visible while Enter manages a %s plugin', async (status, primaryAction) => {
    const options = createBoxOptions()
    const hook = useSearch(options, createClipboardOptions())
    await flushPromises()
    state.send.mockClear()
    const entity = {
      id: 'plugin-entity:notes',
      kind: 'plugin',
      source: { id: 'plugin-entities', type: 'system' },
      render: { mode: 'default', basic: { title: 'Notes' } },
      meta: {
        keepCoreBoxOpen: true,
        extension: {
          pluginEntity: {
            name: 'notes',
            state: status,
            primaryAction,
            features: []
          }
        }
      }
    } as TuffItem
    await hook.handleExecute(entity)
    expect(state.send.mock.calls.some(([event]) => String(event) === 'core-box:ui:hide')).toBe(
      false
    )
    const executed = state.send.mock.calls.filter(
      ([event]) => String(event) === 'core-box:item:execute'
    )
    expect(executed.map(([, payload]) => payload.item.id)).toEqual(['plugin-entity:notes'])
    expect(options.mode).not.toBe(BoxMode.FEATURE)
  })

  it('runs a typed Context Actions query without re-reading clipboard state', async () => {
    useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    state.send.mockClear()
    state.latestClipboardRequests = []
    const contextEventName = Array.from(state.listeners.keys()).find((name) =>
      name.includes('context-actions')
    )
    expect(contextEventName).toBeTruthy()

    const request = createCoreBoxContextActionsOpenRequest('context-session', {
      type: 'image',
      source: 'clipboard-image',
      content: 'data:image/png;base64,aW1hZ2U=',
      mimeType: 'image/png',
      capturedAt: 1_752_486_400_000,
      available: true,
      diagnostic: { supportLevel: 'supported' }
    })
    await state.listeners.get(contextEventName!)?.(request)
    await flushPromises()

    expect(state.searchRequests.at(-1)?.payload).toMatchObject({
      query: {
        text: '',
        inputs: [{ type: TuffInputType.Image, content: 'data:image/png;base64,aW1hZ2U=' }],
        context: {
          session: 'context-session',
          contextAction: {
            mode: 'context-actions',
            sessionId: 'context-session',
            inputType: 'image',
            source: 'clipboard-image',
            available: true
          }
        }
      }
    })
    expect(state.latestClipboardRequests).toEqual([])
  })

  it('collapses on a matching no-results stream chunk while ignoring a stale session', async () => {
    let resolveSnapshot!: (result: TuffSearchResult) => void
    state.searchResultForRequest = () =>
      new Promise<TuffSearchResult>((resolve) => {
        resolveSnapshot = resolve
      })

    useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    const searchStream = state.searchRequests.at(-1)
    const sessionId = `stream-session-${state.searchRequests.length}`
    expect(searchStream).toBeDefined()

    state.send.mockClear()
    searchStream?.options.onData({
      type: 'no-results',
      sessionId: 'stale-session',
      shouldShrink: true
    })
    await flushPromises()
    expect(state.send).not.toHaveBeenCalled()

    searchStream?.options.onData({ type: 'no-results', sessionId, shouldShrink: true })
    await flushPromises()

    expect(state.send).toHaveBeenCalledTimes(1)
    expect(String(state.send.mock.calls[0][0])).toBe('core-box:ui:expand')
    expect(state.send.mock.calls[0][1]).toEqual({ mode: 'collapse' })

    resolveSnapshot?.({ ...createSearchResult('', 1), items: [] })
    await flushPromises()
  })

  it('refreshes results when CoreBox is shown with an existing query', async () => {
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    state.send.mockClear()
    hook.searchVal.value = 'aaa'
    await nextTick()
    await flushPromises()

    expect(state.searchRequests.at(-1)?.payload).toMatchObject({
      query: { text: 'aaa', inputs: [] }
    })
    expect(hook.res.value).toHaveLength(1)

    state.send.mockClear()
    window.dispatchEvent(new CustomEvent('corebox:shown'))
    await flushPromises()

    expect(state.searchRequests.at(-1)?.payload).toMatchObject({
      query: { text: 'aaa', inputs: [] }
    })
  })

  it('coalesces committed index refreshes and preserves the selected item', async () => {
    vi.useFakeTimers()
    const boxOptions = createBoxOptions()
    let progressiveQueryCount = 0
    state.searchResultForRequest = (payload) => {
      const query = getSearchQueryText(payload)
      if (query !== 'keep-selected') return createSearchResult(query)
      progressiveQueryCount += 1
      const itemIds = progressiveQueryCount === 1 ? ['first', 'selected'] : ['selected', 'new']
      return {
        ...createSearchResult(query, progressiveQueryCount),
        items: itemIds.map(
          (id) =>
            ({
              id,
              kind: 'app',
              source: { id: 'test-source', type: 'system' },
              render: { mode: 'default', basic: { title: id } }
            }) as TuffItem
        )
      }
    }

    const hook = useSearch(boxOptions, createClipboardOptions())
    await flushPromises()
    hook.searchVal.value = 'keep-selected'
    await nextTick()
    await flushPromises()

    boxOptions.focus = 1
    const clipboardRequestsBeforeRefresh = state.latestClipboardRequests.length
    const requestsBeforeRefresh = state.searchRequests.length

    const commitStream = Array.from(state.streams.entries()).find(([name]) =>
      name.includes('index-committed')
    )?.[1]
    expect(commitStream).toBeDefined()
    commitStream?.onData({ revision: 1, providerIds: ['app-provider'], committedAt: 1 })
    commitStream?.onData({ revision: 2, providerIds: ['file-provider'], committedAt: 2 })

    await vi.advanceTimersByTimeAsync(499)
    expect(state.searchRequests).toHaveLength(requestsBeforeRefresh)

    await vi.advanceTimersByTimeAsync(1)
    await flushPromises()

    expect(state.searchRequests).toHaveLength(requestsBeforeRefresh + 1)
    expect(hook.res.value.map((item) => item.id)).toEqual(['selected', 'new'])
    expect(boxOptions.focus).toBe(0)
    expect(state.latestClipboardRequests).toHaveLength(clipboardRequestsBeforeRefresh)

    for (const callback of state.beforeUnmountCallbacks) callback()
    expect(state.streamCancel).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  /**
   * D4 (2026-09-26): a re-run of the query already on screen (an index-commit refresh, the re-run
   * when CoreBox is shown again) merges into the rows on screen, and removes the rows it did not
   * deliver again only once it completes. Its fast snapshot routinely lacks the files, which only
   * the deferred layer returns, so replacing the list with it dropped them and inserted them back
   * on every refresh while an index built.
   */
  describe('a same-query refresh reconciles at completion', () => {
    const appItem = {
      id: 'app-row',
      kind: 'app',
      source: { id: 'app-provider', type: 'application' },
      render: { mode: 'default', basic: { title: 'App row' } }
    } as TuffItem
    const fileItem = {
      id: '/Users/demo/Workspace/report.md',
      kind: 'file',
      source: { id: 'file-provider', type: 'file' },
      render: { mode: 'default', basic: { title: 'report.md' } },
      meta: { file: { path: '/Users/demo/Workspace/report.md' } }
    } as TuffItem
    const QUERY = 'commit-file'

    const ids = (items: TuffItem[]): string[] => items.map((item) => item.id)
    const scored = (item: TuffItem, final: number): TuffItem =>
      ({ ...item, scoring: { final } }) as TuffItem

    /** The first run of QUERY answers with `runs[0]`, the next with `runs[1]`, and so on. */
    function serveRuns(runs: TuffItem[][]): void {
      let served = 0
      state.searchResultForRequest = (payload) => {
        const text = getSearchQueryText(payload)
        const result = createSearchResult(text)
        if (text !== QUERY) return result
        const items = runs[Math.min(served, runs.length - 1)]
        served += 1
        return { ...result, items }
      }
    }

    /** Shows QUERY's results with row `focus` selected, the way a key press leaves it. */
    async function showQuery(focus: number) {
      const boxOptions = reactive(createBoxOptions())
      const hook = useSearch(boxOptions, createClipboardOptions())
      await flushPromises()
      hook.searchVal.value = QUERY
      await nextTick()
      await flushPromises()
      boxOptions.focus = focus
      return { hook, boxOptions }
    }

    /** Every distinct list the results area renders from here on, as item ids. */
    function recordFrames(hook: ReturnType<typeof useSearch>): string[][] {
      const frames: string[][] = []
      watch(
        hook.res,
        (items) => {
          const frame = ids(items)
          if (frames.at(-1)?.join('\n') !== frame.join('\n')) frames.push(frame)
        },
        { immediate: true }
      )
      return frames
    }

    /** Fires an index commit and lets its refresh land the snapshot; completion is held back. */
    async function refreshOnCommit() {
      const commitStream = Array.from(state.streams.entries()).find(([name]) =>
        name.includes('index-committed')
      )?.[1]
      expect(commitStream).toBeDefined()
      const requestsBefore = state.searchRequests.length

      state.deferCompletion = true
      commitStream?.onData({ revision: 1, providerIds: ['file-provider'], committedAt: 1 })
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()

      expect(state.searchRequests).toHaveLength(requestsBefore + 1)
      const refresh = state.searchRequests.at(-1)!
      const sessionId = `stream-session-${state.searchRequests.length}`
      return {
        emit: (chunk: Record<string, unknown>) => refresh.options.onData({ sessionId, ...chunk }),
        fail: (error: Error) => refresh.options.onError?.(error)
      }
    }

    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      state.releaseCompletion?.()
      for (const callback of state.beforeUnmountCallbacks) callback()
      vi.useRealTimers()
    })

    it('keeps a selected file on screen and selected while the refresh snapshot omits it', async () => {
      serveRuns([[appItem, fileItem], [appItem]])
      const { hook, boxOptions } = await showQuery(1)
      expect(hook.activeItem.value?.id).toBe(fileItem.id)
      const frames = recordFrames(hook)

      const refresh = await refreshOnCommit()

      // 07-15 expected this snapshot to drop the file, leaving focus on the app row until the
      // deferred update returned it. D4 moves the removal to completion: the file stays, and so
      // does the selection.
      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id])
      expect(hook.activeItem.value?.id).toBe(fileItem.id)

      refresh.emit({ type: 'update', items: [fileItem] })
      await flushPromises()
      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id])
      expect(hook.activeItem.value?.id).toBe(fileItem.id)

      state.releaseCompletion?.()
      await flushPromises()

      // Delivered again, so it stays. No rendered list ever lacked it, which is what keeps its
      // row, and the row's DOM node, in place.
      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id])
      expect(boxOptions.focus).toBe(1)
      expect(frames.every((frame) => frame.includes(fileItem.id))).toBe(true)
    })

    it('removes a row the refresh did not deliver again once it completes', async () => {
      serveRuns([[appItem, fileItem], [appItem]])
      const { hook, boxOptions } = await showQuery(1)

      await refreshOnCommit()
      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id])

      state.releaseCompletion?.()
      await flushPromises()

      expect(ids(hook.res.value)).toEqual([appItem.id])
      // The selected row went with it, so the selection falls back to row 0.
      expect(boxOptions.focus).toBe(0)
      expect(hook.activeItem.value?.id).toBe(appItem.id)
    })

    it('keeps the selection on its row when rows above it are removed', async () => {
      const staleApp = { ...appItem, id: 'stale-app' } as TuffItem
      serveRuns([[staleApp, appItem, fileItem], [appItem]])
      const { hook, boxOptions } = await showQuery(2)

      const refresh = await refreshOnCommit()
      refresh.emit({ type: 'update', items: [fileItem] })
      await flushPromises()
      expect(ids(hook.res.value)).toEqual([staleApp.id, appItem.id, fileItem.id])

      state.releaseCompletion?.()
      await flushPromises()

      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id])
      expect(boxOptions.focus).toBe(1)
      expect(hook.activeItem.value?.id).toBe(fileItem.id)
    })

    it('keeps a selection the user made on its row and appends a higher-scoring snapshot row below', async () => {
      const topApp = { ...appItem, id: 'top-app' } as TuffItem
      serveRuns([[scored(appItem, 10), scored(fileItem, 5)], [scored(topApp, 20)]])
      const { hook, boxOptions } = await showQuery(1)

      await refreshOnCommit()

      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id, topApp.id])
      expect(boxOptions.focus).toBe(1)
      expect(hook.activeItem.value?.id).toBe(fileItem.id)
    })

    it('leaves an untouched selection on row 0 and appends a higher-scoring snapshot row below', async () => {
      const topApp = { ...appItem, id: 'top-app' } as TuffItem
      serveRuns([[scored(appItem, 10), scored(fileItem, 5)], [scored(topApp, 20)]])
      const { hook, boxOptions } = await showQuery(0)

      await refreshOnCommit()

      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id, topApp.id])
      expect(boxOptions.focus).toBe(0)
      expect(hook.activeItem.value?.id).toBe(appItem.id)
    })

    it('reconciles after the main-process search timeout when completion never arrives', async () => {
      serveRuns([[appItem, fileItem], [appItem]])
      const { hook, boxOptions } = await showQuery(1)
      await refreshOnCommit()

      // The deferred layer starts 50ms after the snapshot and gives each provider 3000ms; the
      // fallback waits that out, with room for ranking and IPC.
      await vi.advanceTimersByTimeAsync(3_499)
      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id])

      await vi.advanceTimersByTimeAsync(1)
      expect(ids(hook.res.value)).toEqual([appItem.id])
      expect(boxOptions.focus).toBe(0)

      // A completion that turns up after all only ends the search.
      state.releaseCompletion?.()
      await flushPromises()
      expect(ids(hook.res.value)).toEqual([appItem.id])
      expect(hook.loading.value).toBe(false)
    })

    it('resets on a cancelled refresh, as before, and leaves no reconcile behind', async () => {
      serveRuns([[appItem, fileItem], [appItem]])
      const { hook } = await showQuery(1)
      const refresh = await refreshOnCommit()

      refresh.emit({ type: 'complete', cancelled: true })
      await flushPromises()
      expect(hook.res.value).toEqual([])

      await vi.advanceTimersByTimeAsync(3_500)
      expect(hook.res.value).toEqual([])
    })

    it('keeps what is on screen when the refresh fails after its snapshot', async () => {
      serveRuns([[appItem, fileItem], [appItem]])
      const { hook } = await showQuery(1)
      const refresh = await refreshOnCommit()

      refresh.fail(new Error('search worker crashed'))
      await flushPromises()
      expect(hook.searchError.value).toBe(true)
      expect(hook.loading.value).toBe(false)

      // Nothing says which rows are stale, so none go, not even once the timeout has passed.
      await vi.advanceTimersByTimeAsync(3_500)
      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id])
    })

    it('reconciles the re-run when CoreBox is shown again', async () => {
      serveRuns([[appItem, fileItem], [appItem]])
      const { hook, boxOptions } = await showQuery(0)
      const requestsBefore = state.searchRequests.length

      state.deferCompletion = true
      window.dispatchEvent(new CustomEvent('corebox:shown'))
      await vi.advanceTimersByTimeAsync(0)

      expect(state.searchRequests).toHaveLength(requestsBefore + 1)
      expect(ids(hook.res.value)).toEqual([appItem.id, fileItem.id])
      expect(boxOptions.focus).toBe(0)

      state.releaseCompletion?.()
      await flushPromises()
      expect(ids(hook.res.value)).toEqual([appItem.id])
    })

    it('replaces rather than merges into rows another query left on screen', async () => {
      serveRuns([[appItem, fileItem], [appItem]])
      const { hook } = await showQuery(0)

      // Clearing the query brings the recommendation grid in over those rows.
      hook.searchVal.value = ''
      await nextTick()
      await flushPromises()
      expect(ids(hook.res.value)).toEqual(['item-1'])

      // Typing the query again is a new search: the grid's rows are not its to keep.
      state.deferCompletion = true
      hook.searchVal.value = QUERY
      await nextTick()
      await flushPromises()
      expect(ids(hook.res.value)).toEqual([appItem.id])
    })

    /**
     * Past the render cap, what a plain run keeps depends on which deferred provider answered
     * first, and the two race on every run. A refresh must still keep every row on screen it
     * delivered again, the selected one included, rather than swap the tail for the other
     * provider's rows.
     */
    it('keeps every row it delivered again when its deferred providers answer in the other order past the cap', async () => {
      const deferredRows = (prefix: string, sourceId: string): TuffItem[] =>
        Array.from(
          { length: 50 },
          (_, index) =>
            ({
              ...fileItem,
              id: `${prefix}-${index}`,
              source: { id: sourceId, type: 'file' },
              scoring: { final: 1_000 - index }
            }) as TuffItem
        )
      const indexed = deferredRows('indexed', 'file-provider')
      const spotlight = deferredRows('spotlight', 'macos-spotlight-provider')
      // The first run is the plain view of a run where the index answered first.
      serveRuns([[appItem, ...indexed, ...spotlight], [appItem]])
      const { hook, boxOptions } = await showQuery(0)
      const onScreen = ids(hook.res.value)
      expect(onScreen).toHaveLength(80)
      boxOptions.focus = onScreen.indexOf('indexed-44')

      // This time Spotlight answers first.
      const refresh = await refreshOnCommit()
      refresh.emit({ type: 'update', items: spotlight })
      refresh.emit({ type: 'update', items: indexed })
      await flushPromises()
      state.releaseCompletion?.()
      await flushPromises()

      expect(ids(hook.res.value)).toEqual(onScreen)
      expect(hook.activeItem.value?.id).toBe('indexed-44')
    })

    it('leaves rows something else put on screen during the refresh alone', async () => {
      serveRuns([[appItem, fileItem], [appItem]])
      const { hook } = await showQuery(0)
      await refreshOnCommit()

      // A widget activation takes the results over before the refresh completes.
      const widget = { ...appItem, id: 'widget-row' } as TuffItem
      hook.replaceSearchResults([widget])
      state.releaseCompletion?.()
      await flushPromises()
      expect(ids(hook.res.value)).toEqual([widget.id])

      await vi.advanceTimersByTimeAsync(3_500)
      expect(ids(hook.res.value)).toEqual([widget.id])
    })

    it('leaves rows something else put on screen alone when its fallback fires', async () => {
      serveRuns([[appItem, fileItem], [appItem]])
      const { hook } = await showQuery(0)
      await refreshOnCommit()

      const widget = { ...appItem, id: 'widget-row' } as TuffItem
      hook.replaceSearchResults([widget])
      await vi.advanceTimersByTimeAsync(3_500)
      expect(ids(hook.res.value)).toEqual([widget.id])
    })
  })

  it('keeps an untouched selection on row 0 through an index-commit refresh', async () => {
    // The refresh's deferred batch brings higher-scoring Spotlight rows; they go below what is on
    // screen, so the top row and the untouched default selection on it stay put.
    vi.useFakeTimers()
    const fileRow = (path: string, sourceId: string, final: number): TuffItem =>
      ({
        id: path,
        kind: 'file',
        source: { id: sourceId, type: 'file' },
        render: { mode: 'default', basic: { title: path } },
        scoring: { final }
      }) as TuffItem
    const appRow = {
      id: 'app-acrobat',
      kind: 'app',
      source: { id: 'app-provider', type: 'application' },
      render: { mode: 'default', basic: { title: 'Acrobat' } },
      scoring: { final: 1 }
    } as TuffItem
    const indexedFiles = Array.from({ length: 10 }, (_, index) =>
      fileRow(`/index/${index}.pdf`, 'file-provider', 100)
    )
    const spotlightFiles = Array.from({ length: 10 }, (_, index) =>
      fileRow(`/spotlight/${index}.pdf`, 'macos-spotlight-provider', 200)
    )
    let servedInitialSnapshot = false
    state.searchResultForRequest = (payload) => {
      const query = getSearchQueryText(payload)
      const result = createSearchResult(query)
      if (query !== 'pdf') return result
      if (!servedInitialSnapshot) {
        servedInitialSnapshot = true
        return { ...result, items: [...indexedFiles, appRow] }
      }
      // The refresh's fast layer: the files only come back on the deferred update.
      return { ...result, items: [appRow] }
    }

    try {
      const boxOptions = createBoxOptions()
      const hook = useSearch(boxOptions, createClipboardOptions())
      await flushPromises()

      hook.searchVal.value = 'pdf'
      await nextTick()
      await flushPromises()
      expect(boxOptions.focus).toBe(0)
      expect(hook.activeItem.value?.id).toBe('/index/0.pdf')

      const commitStream = Array.from(state.streams.entries()).find(([name]) =>
        name.includes('index-committed')
      )?.[1]
      expect(commitStream).toBeDefined()

      state.deferCompletion = true
      commitStream?.onData({ revision: 1, providerIds: ['file-provider'], committedAt: 1 })
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()

      state.searchRequests.at(-1)?.options.onData({
        type: 'update',
        sessionId: `stream-session-${state.searchRequests.length}`,
        items: [...spotlightFiles, ...indexedFiles]
      })
      await flushPromises()

      expect(hook.res.value.findIndex((item) => item.id === '/index/0.pdf')).toBe(0)
      expect(hook.res.value.findIndex((item) => item.id === '/spotlight/0.pdf')).toBe(11)
      expect(boxOptions.focus).toBe(0)
      expect(hook.activeItem.value?.id).toBe('/index/0.pdf')

      state.releaseCompletion?.()
      await flushPromises()
    } finally {
      state.releaseCompletion?.()
      for (const callback of state.beforeUnmountCallbacks) callback()
      vi.useRealTimers()
    }
  })

  it('refreshes the empty-query grid only when main flags the commit as recommendation-relevant', async () => {
    // The empty query is the recommendation grid. Refreshing it on every commit would re-query
    // continuously while a file index builds; never refreshing it (the behaviour before
    // 2026-09-04) left an open CoreBox on a stale grid even after a freshly installed app had
    // already invalidated the ranking cache in main.
    vi.useFakeTimers()
    try {
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()
      hook.searchVal.value = ''
      await nextTick()
      await flushPromises()

      const commitStream = Array.from(state.streams.entries()).find(([name]) =>
        name.includes('index-committed')
      )?.[1]
      expect(commitStream).toBeDefined()

      const baseline = state.searchRequests.length

      // An ordinary file commit during indexing: main did not flag it, so nothing happens.
      commitStream?.onData({
        revision: 1,
        providerIds: ['file-provider'],
        committedAt: 1,
        recommendationsInvalidated: false
      })
      await vi.advanceTimersByTimeAsync(600)
      await flushPromises()
      expect(state.searchRequests).toHaveLength(baseline)

      // A commit main flagged: the open grid re-queries.
      commitStream?.onData({
        revision: 2,
        providerIds: ['app-provider'],
        committedAt: 2,
        recommendationsInvalidated: true
      })
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(state.searchRequests).toHaveLength(baseline + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not let an unflagged commit cancel a flagged one inside the debounce window', async () => {
    // Both arrive within the 500ms debounce; the flagged one must win, or a busy file index would
    // starve the grid refresh it is racing with.
    vi.useFakeTimers()
    try {
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()
      hook.searchVal.value = ''
      await nextTick()
      await flushPromises()

      const commitStream = Array.from(state.streams.entries()).find(([name]) =>
        name.includes('index-committed')
      )?.[1]
      const baseline = state.searchRequests.length

      commitStream?.onData({
        revision: 1,
        providerIds: ['app-provider'],
        committedAt: 1,
        recommendationsInvalidated: true
      })
      await vi.advanceTimersByTimeAsync(100)
      commitStream?.onData({
        revision: 2,
        providerIds: ['file-provider'],
        committedAt: 2,
        recommendationsInvalidated: false
      })

      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(state.searchRequests).toHaveLength(baseline + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves user-moved selection across empty-query live refreshes while keeping untouched focus on index 0', async () => {
    vi.useFakeTimers()
    const makeGridResult = (ids: string[], index: number): TuffSearchResult => ({
      items: ids.map(
        (id) =>
          ({
            id,
            kind: 'app',
            source: { id: 'test-source', type: 'system' },
            render: { mode: 'default', basic: { title: id } }
          }) as TuffItem
      ),
      query: { text: '', inputs: [] },
      duration: 1,
      sources: [],
      sessionId: `grid-session-${index}`
    })

    let nextIds = ['app-a', 'app-b', 'app-c']
    state.searchResultForRequest = (_payload, requestIndex) => makeGridResult(nextIds, requestIndex)

    try {
      const boxOptions = reactive(createBoxOptions())
      const hook = useSearch(boxOptions, createClipboardOptions())
      await flushPromises()
      hook.searchVal.value = ''
      await nextTick()
      await flushPromises()

      expect(hook.res.value.map((item) => item.id)).toEqual(['app-a', 'app-b', 'app-c'])
      expect(boxOptions.focus).toBe(0)

      const commitStream = Array.from(state.streams.entries()).find(([name]) =>
        name.includes('index-committed')
      )?.[1]
      expect(commitStream).toBeDefined()

      // 1. Untouched focus at 0 stays at 0 so the newly arrived screenshot at index 0 is highlighted.
      nextIds = ['shot-1.png', 'app-a', 'app-b', 'app-c']
      commitStream?.onData({
        revision: 1,
        providerIds: ['file-provider'],
        committedAt: 1,
        recommendationsInvalidated: true
      })
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(hook.res.value.map((item) => item.id)).toEqual([
        'shot-1.png',
        'app-a',
        'app-b',
        'app-c'
      ])
      expect(boxOptions.focus).toBe(0)
      expect(hook.activeItem.value?.id).toBe('shot-1.png')

      // Pause 5s so the commit backoff resets cleanly to 500ms.
      await vi.advanceTimersByTimeAsync(5_000)

      // 2. User moves focus to index 2 ('app-b'); new screenshot shifts it to index 3 and focus follows it.
      boxOptions.focus = 2
      expect(hook.activeItem.value?.id).toBe('app-b')
      nextIds = ['shot-2.png', 'shot-1.png', 'app-a', 'app-b', 'app-c']
      commitStream?.onData({
        revision: 2,
        providerIds: ['file-provider'],
        committedAt: 2,
        recommendationsInvalidated: true
      })
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(boxOptions.focus).toBe(3)
      expect(hook.activeItem.value?.id).toBe('app-b')

      await vi.advanceTimersByTimeAsync(5_000)

      // 3. Unchanged grid keeps user-moved focus on 'app-b' at index 3.
      commitStream?.onData({
        revision: 3,
        providerIds: ['file-provider'],
        committedAt: 3,
        recommendationsInvalidated: true
      })
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(boxOptions.focus).toBe(3)
      expect(hook.activeItem.value?.id).toBe('app-b')

      await vi.advanceTimersByTimeAsync(5_000)

      // 4. When the focused item disappears on refresh, focus falls back cleanly to index 0.
      nextIds = ['app-a', 'app-c']
      commitStream?.onData({
        revision: 4,
        providerIds: ['file-provider'],
        committedAt: 4,
        recommendationsInvalidated: true
      })
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(boxOptions.focus).toBe(0)
      expect(hook.activeItem.value?.id).toBe('app-a')
    } finally {
      for (const callback of state.beforeUnmountCallbacks) callback()
      vi.useRealTimers()
    }
  })

  it('preserves focus moved during a slow empty-query refresh even after the 400ms timeout clears the stale grid', async () => {
    vi.useFakeTimers()
    const makeGridResult = (ids: string[], index: number): TuffSearchResult => ({
      items: ids.map(
        (id) =>
          ({
            id,
            kind: 'app',
            source: { id: 'test-source', type: 'system' },
            render: { mode: 'default', basic: { title: id } }
          }) as TuffItem
      ),
      query: { text: '', inputs: [] },
      duration: 1,
      sources: [],
      sessionId: `slow-grid-session-${index}`
    })

    let holdSlowRefresh = false
    const deferredRefresh = Promise.withResolvers<TuffSearchResult>()
    let resolvedSlowRefresh = false
    state.searchResultForRequest = (_payload, requestIndex) => {
      if (holdSlowRefresh) {
        holdSlowRefresh = false
        return deferredRefresh.promise
      }
      return makeGridResult(['app-a', 'app-b', 'app-c'], requestIndex)
    }

    try {
      const boxOptions = reactive(createBoxOptions())
      const hook = useSearch(boxOptions, createClipboardOptions())
      await flushPromises()
      hook.searchVal.value = ''
      await nextTick()
      await flushPromises()

      // User starts on 'app-b' (index 1).
      boxOptions.focus = 1
      expect(hook.activeItem.value?.id).toBe('app-b')

      const commitStream = Array.from(state.streams.entries()).find(([name]) =>
        name.includes('index-committed')
      )?.[1]
      expect(commitStream).toBeDefined()

      holdSlowRefresh = true
      commitStream?.onData({
        revision: 1,
        providerIds: ['file-provider'],
        committedAt: 1,
        recommendationsInvalidated: true
      })
      // 500ms debounce launches the refresh; it is now in flight.
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()

      // Before the 400ms timeout clears the stale grid, user moves focus from 'app-b' to 'app-c' (index 2).
      await vi.advanceTimersByTimeAsync(200)
      boxOptions.focus = 2
      expect(hook.activeItem.value?.id).toBe('app-c')

      // Advance past the 400ms recommendation timeout so the stale grid is cleared to [].
      await vi.advanceTimersByTimeAsync(250)
      await flushPromises()
      expect(hook.res.value).toEqual([])

      // Snapshot finally lands with a new screenshot at index 0; focus must stay on 'app-c' (index 3), not jump back to 'app-b'.
      resolvedSlowRefresh = true
      deferredRefresh.resolve(makeGridResult(['shot-new.png', 'app-a', 'app-b', 'app-c'], 99))
      await flushPromises()

      expect(boxOptions.focus).toBe(3)
      expect(hook.activeItem.value?.id).toBe('app-c')
    } finally {
      if (!resolvedSlowRefresh) {
        deferredRefresh.resolve(makeGridResult(['app-a', 'app-b', 'app-c'], 99))
      }
      for (const callback of state.beforeUnmountCallbacks) callback()
      vi.useRealTimers()
    }
  })

  it('defers hidden empty-query recommendation invalidations until corebox:shown and ignores empty-provider noise', async () => {
    vi.useFakeTimers()
    try {
      const boxOptions = reactive(createBoxOptions())
      const hook = useSearch(boxOptions, createClipboardOptions())
      await flushPromises()
      hook.searchVal.value = ''
      await nextTick()
      await flushPromises()

      const commitStream = Array.from(state.streams.entries()).find(([name]) =>
        name.includes('index-committed')
      )?.[1]
      expect(commitStream).toBeDefined()

      const baseline = state.searchRequests.length

      // Native delete/noise commit (`providerIds: []`, `recommendationsInvalidated: false`) does not re-query.
      commitStream?.onData({
        revision: 1,
        providerIds: [],
        committedAt: 1,
        recommendationsInvalidated: false
      })
      await vi.advanceTimersByTimeAsync(1_000)
      await flushPromises()
      expect(state.searchRequests).toHaveLength(baseline)

      // Hidden CoreBox holds flagged empty-query refresh until shown again.
      setRendererActivity(false)
      commitStream?.onData({
        revision: 2,
        providerIds: ['file-provider'],
        committedAt: 2,
        recommendationsInvalidated: true
      })
      await vi.advanceTimersByTimeAsync(5_000)
      await flushPromises()
      expect(state.searchRequests).toHaveLength(baseline)

      window.dispatchEvent(new CustomEvent('corebox:shown'))
      setRendererActivity(true)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(5_000)
      await flushPromises()
      expect(state.searchRequests).toHaveLength(baseline + 1)
    } finally {
      for (const callback of state.beforeUnmountCallbacks) callback()
      setRendererActivity(true)
      vi.useRealTimers()
    }
  })

  it('runs one trailing committed index refresh after an in-flight search ends', async () => {
    vi.useFakeTimers()
    const queryText = 'progressive-refresh'
    let holdNextQuery = false
    let progressiveResponseCount = 0
    const firstRefresh = {
      resolve: null as ((value: TuffSearchResult) => void) | null
    }
    let firstRefreshResolved = false
    state.searchResultForRequest = (payload) => {
      const query = getSearchQueryText(payload)
      if (query !== queryText) return createSearchResult(query)

      progressiveResponseCount += 1
      if (holdNextQuery) {
        holdNextQuery = false
        return new Promise<TuffSearchResult>((resolve) => {
          firstRefresh.resolve = resolve
        })
      }
      return createSearchResult(query, progressiveResponseCount)
    }

    try {
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()
      hook.searchVal.value = queryText
      await nextTick()
      await flushPromises()

      const requestsBeforeRefresh = state.searchRequests.length
      holdNextQuery = true

      const commitStream = Array.from(state.streams.entries()).find(([name]) =>
        name.includes('index-committed')
      )?.[1]
      expect(commitStream).toBeDefined()
      commitStream?.onData({ revision: 1, providerIds: ['app-provider'], committedAt: 1 })

      await vi.advanceTimersByTimeAsync(500)
      expect(state.searchRequests).toHaveLength(requestsBeforeRefresh + 1)
      expect(firstRefresh.resolve).not.toBeNull()

      // Commits keep arriving, so the next refresh waits the 2s step. The first refresh is still in
      // flight when that step ends, and the trailing one waits it out.
      commitStream?.onData({ revision: 2, providerIds: ['file-provider'], committedAt: 2 })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(state.searchRequests).toHaveLength(requestsBeforeRefresh + 1)

      firstRefresh.resolve?.(createSearchResult(queryText, 2))
      firstRefreshResolved = true
      await flushPromises()

      // It checks again at the first step, 500ms, rather than waiting a whole step more.
      await vi.advanceTimersByTimeAsync(499)
      expect(state.searchRequests).toHaveLength(requestsBeforeRefresh + 1)
      await vi.advanceTimersByTimeAsync(1)
      await flushPromises()
      expect(state.searchRequests).toHaveLength(requestsBeforeRefresh + 2)

      await vi.advanceTimersByTimeAsync(5_000)
      expect(state.searchRequests).toHaveLength(requestsBeforeRefresh + 2)
    } finally {
      if (!firstRefreshResolved && firstRefresh.resolve) {
        firstRefresh.resolve(createSearchResult(queryText, 2))
      }
      for (const callback of state.beforeUnmountCallbacks) callback()
      vi.useRealTimers()
    }
  })

  /**
   * D-a / D-d (2026-09-26). While an index builds, commits do not stop, and a refresh 500ms after
   * each one re-ran the whole search back to back for as long as the build ran. The wait now steps
   * up while commits keep arriving, and a hidden CoreBox keeps them for when it is shown again.
   */
  describe('index-commit refreshes back off and wait for a visible CoreBox', () => {
    const QUERY = 'refresh-backoff'
    let revision = 0

    async function showQuery() {
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()
      hook.searchVal.value = QUERY
      await nextTick()
      await flushPromises()
      return hook
    }

    function commit(payload: Record<string, unknown> = {}): void {
      const commitStream = Array.from(state.streams.entries()).find(([name]) =>
        name.includes('index-committed')
      )?.[1]
      expect(commitStream).toBeDefined()
      revision += 1
      commitStream?.onData({
        revision,
        providerIds: ['file-provider'],
        committedAt: revision,
        ...payload
      })
    }

    /**
     * Commits at each of `commitTimes` (ms from now, multiples of 100) and returns when each refresh
     * started, up to `until`.
     */
    async function refreshTimes(
      commitTimes: number[],
      until: number,
      payload: Record<string, unknown> = {}
    ): Promise<number[]> {
      const baseline = state.searchRequests.length
      const started: number[] = []
      for (let now = 0; now < until; now += 100) {
        if (commitTimes.includes(now)) commit(payload)
        await vi.advanceTimersByTimeAsync(100)
        while (state.searchRequests.length - baseline > started.length) started.push(now + 100)
      }
      return started
    }

    const every = (intervalMs: number, untilMs: number): number[] =>
      Array.from({ length: Math.ceil(untilMs / intervalMs) }, (_, index) => index * intervalMs)

    beforeEach(() => {
      vi.useFakeTimers()
      revision = 0
    })

    afterEach(() => {
      for (const callback of state.beforeUnmountCallbacks) callback()
      setRendererActivity(true)
      vi.useRealTimers()
    })

    it('waits 500ms, then 2s, then 5s while commits keep arriving', async () => {
      await showQuery()
      // Main coalesces a steady run of commits into one notification a second.
      expect(await refreshTimes(every(1_000, 15_000), 15_000)).toEqual([500, 3_000, 8_000, 13_000])
    })

    it('refreshes three times, not sixteen, while commits arrive every 300ms for 10s', async () => {
      // The cadence probe of research/root-cause.md §1.4, which measured 16 at a flat 500ms.
      await showQuery()
      expect(await refreshTimes(every(300, 10_000), 10_000)).toEqual([500, 2_600, 7_700])
    })

    it('waits from the 2s step when main marks the commits bulk', async () => {
      // A full scan: main has already folded a few seconds of commits into each notification.
      await showQuery()
      expect(await refreshTimes(every(3_000, 12_000), 12_000, { bulk: true })).toEqual([
        2_000, 8_000
      ])
    })

    it('starts again from 500ms when the query changes', async () => {
      const hook = await showQuery()
      expect(await refreshTimes([0, 1_000], 3_000)).toEqual([500, 3_000])

      // This commit would wait 5s, but the user types first; their search covers it.
      commit()
      hook.searchVal.value = `${QUERY} next`
      await nextTick()
      await flushPromises()
      const typed = state.searchRequests.length

      expect(await refreshTimes([0], 6_000)).toEqual([500])
      expect(state.searchRequests.length - typed).toBe(1)
    })

    it('starts again from 500ms when CoreBox is shown again', async () => {
      await showQuery()
      expect(await refreshTimes([0, 1_000], 3_000)).toEqual([500, 3_000])

      // This commit would wait 5s; the re-run on show covers it.
      commit()
      window.dispatchEvent(new CustomEvent('corebox:shown'))
      await flushPromises()
      const shown = state.searchRequests.length

      expect(await refreshTimes([0], 6_000)).toEqual([500])
      expect(state.searchRequests.length - shown).toBe(1)
    })

    it('starts again from 500ms once commits have paused for 5s', async () => {
      await showQuery()
      expect(await refreshTimes([0, 1_000], 3_000)).toEqual([500, 3_000])

      // The index has stopped building: a lone commit shows within a second again.
      expect(await refreshTimes([5_000], 6_000)).toEqual([5_500])
    })

    it('keeps commits while CoreBox is hidden and refreshes once when it is shown', async () => {
      await showQuery()
      setRendererActivity(false)
      expect(await refreshTimes(every(300, 10_000), 10_000)).toEqual([])

      // Main's show push: core-box.ts dispatches `corebox:shown` before useVisibility republishes
      // the native state as renderer activity.
      const beforeShow = state.searchRequests.length
      window.dispatchEvent(new CustomEvent('corebox:shown'))
      setRendererActivity(true)
      await flushPromises()
      expect(state.searchRequests.length - beforeShow).toBe(1)

      await vi.advanceTimersByTimeAsync(10_000)
      expect(state.searchRequests.length - beforeShow).toBe(1)
    })

    it('refreshes once when the visible state arrives before `corebox:shown`', async () => {
      await showQuery()
      setRendererActivity(false)
      expect(await refreshTimes(every(300, 3_000), 3_000)).toEqual([])

      const beforeShow = state.searchRequests.length
      setRendererActivity(true)
      window.dispatchEvent(new CustomEvent('corebox:shown'))
      await flushPromises()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(state.searchRequests.length - beforeShow).toBe(1)
    })

    it('holds a refresh that CoreBox hid before it ran, and runs it once visible again', async () => {
      await showQuery()
      const baseline = state.searchRequests.length
      commit()
      await vi.advanceTimersByTimeAsync(200)
      setRendererActivity(false)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(state.searchRequests.length - baseline).toBe(0)

      // Visible again with no re-run of its own: document visibility, before the first native
      // signal, does not dispatch `corebox:shown`. The held commit refreshes from the first step.
      setRendererActivity(true)
      await vi.advanceTimersByTimeAsync(499)
      expect(state.searchRequests.length - baseline).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(state.searchRequests.length - baseline).toBe(1)

      await vi.advanceTimersByTimeAsync(10_000)
      expect(state.searchRequests.length - baseline).toBe(1)
    })
  })

  it('does not activate expired clipboard input during implicit search refresh', async () => {
    state.latestClipboard = {
      id: 92,
      type: 'image',
      content: 'tfile:///tmp/tuff/clipboard/images/original.png',
      thumbnail: 'data:image/png;base64,thumb',
      timestamp: new Date().toISOString(),
      captureSource: 'native-watch',
      freshnessBaseAt: Date.now() - 6000,
      autoPasteEligible: true
    }
    const clipboardOptions = createClipboardOptions()
    const hook = useSearch(createBoxOptions(), clipboardOptions)
    await flushPromises()

    state.send.mockClear()
    hook.searchVal.value = 'calculator'
    await nextTick()
    await flushPromises()

    const queryPayload = state.searchRequests.at(-1)?.payload as {
      query?: { text?: string; inputs?: unknown[] }
    }

    expect(queryPayload?.query?.text).toBe('calculator')
    expect(queryPayload?.query?.inputs).toEqual([])
    expect(clipboardOptions.last).toBeNull()
    expect(clipboardOptions.activeClipboardSource).toBeNull()

    state.latestClipboard = {
      ...state.latestClipboard,
      id: 94,
      freshnessBaseAt: Date.now()
    }
    await hook.handleSearchImmediate({ force: true })
    await flushPromises()

    expect(clipboardOptions.last?.id).toBe(94)
    expect(clipboardOptions.activeClipboardSource).toBe('auto')
  })

  it('does not restore a dismissed clipboard image during search refresh', async () => {
    const timestamp = new Date().toISOString()
    state.latestClipboard = {
      id: 93,
      type: 'image',
      content: 'tfile:///tmp/tuff/clipboard/images/original.png',
      thumbnail: 'data:image/png;base64,thumb',
      timestamp,
      captureSource: 'native-watch',
      autoPasteEligible: true
    }
    const clipboardOptions = createClipboardOptions()
    clipboardOptions.lastClearedTimestamp = timestamp
    const hook = useSearch(createBoxOptions(), clipboardOptions)
    await flushPromises()

    state.send.mockClear()
    hook.searchVal.value = ''
    await hook.handleSearchImmediate({ force: true })
    await flushPromises()

    expect(state.latestClipboardRequests).toContainEqual({ refresh: true })
    expect(clipboardOptions.last).toBeNull()
  })
  it('keeps clipboard image attached in inputs when typing query text', async () => {
    const timestamp = new Date().toISOString()
    const clipboardOptions = createClipboardOptions()
    clipboardOptions.last = {
      id: 95,
      type: 'image',
      content: 'tfile:///tmp/tuff/clipboard/images/original.png',
      thumbnail: 'data:image/png;base64,thumb',
      timestamp,
      captureSource: 'native-watch',
      autoPasteEligible: true
    }
    clipboardOptions.activeClipboardSource = 'manual'
    const hook = useSearch(createBoxOptions(), clipboardOptions)
    await flushPromises()

    hook.searchVal.value = 'hdjsq'
    await hook.handleSearchImmediate({ force: true })
    await flushPromises()

    const lastRequest = state.searchRequests[state.searchRequests.length - 1]
    const payload = lastRequest?.payload as { query?: TuffQuery }
    expect(payload?.query?.text).toBe('hdjsq')
    expect(payload?.query?.inputs).toEqual([
      expect.objectContaining({
        type: TuffInputType.Image
      })
    ])
  })

  it('runs a forced search when the main process sets the query', async () => {
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()
    const requestsBeforeSetQuery = state.searchRequests.length

    state.send.mockClear()
    state.listeners.get('core-box:input:set-query')?.({
      value: 'screenshot',
      context: {
        entrypoint: {
          id: 'corebox.ai-ask',
          source: 'host',
          execution: {
            mode: 'new',
            owner: 'corebox',
            scope: 'light',
            isolated: true
          }
        }
      }
    })
    await flushPromises()

    expect(hook.searchVal.value).toBe('screenshot')
    expect(state.searchRequests.at(-1)?.payload).toMatchObject({
      query: {
        text: 'screenshot',
        inputs: [],
        context: {
          entrypoint: {
            id: 'corebox.ai-ask',
            source: 'host',
            execution: { mode: 'new', owner: 'corebox', scope: 'light', isolated: true }
          }
        }
      }
    })
    expect(state.searchRequests).toHaveLength(requestsBeforeSetQuery + 1)
    state.send.mockClear()
    state.searchResultForRequest = (payload) => createSearchResult(getSearchQueryText(payload), 1)
    hook.searchVal.value = 'next query'
    await hook.handleSearchImmediate({ force: true })
    await flushPromises()
    expect(state.searchRequests.at(-1)?.payload).toMatchObject({
      query: { text: 'next query', inputs: [] }
    })

    expect(hook.res.value).toHaveLength(1)
    expect(hook.res.value[0].render.basic?.title).toBe('next query-1')
    expect(state.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'corebox:layout-refresh' })
    )

    state.send.mockClear()
    state.listeners.get('core-box:input:set-query')?.({
      value: 'ai isolated request',
      context: {
        entrypoint: {
          id: 'corebox.ai-ask',
          source: 'host',
          execution: {
            mode: 'new',
            owner: 'corebox',
            scope: 'light',
            isolated: true
          }
        }
      }
    })
    await flushPromises()

    await hook.handleExecute({
      id: 'touch-intelligence/intelligence-ask',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: 'AI Ask' } },
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        interaction: { type: 'widget', allowInput: true },
        extension: { acceptedInputTypes: ['text'] }
      }
    } as TuffItem)

    const executeCall = state.send.mock.calls.find(
      ([event]) => String(event) === 'core-box:item:execute'
    )
    const executePayload = executeCall?.[1] as { searchResult?: TuffSearchResult } | undefined
    expect(executePayload?.searchResult?.query.context).toMatchObject({
      entrypoint: {
        id: 'corebox.ai-ask',
        execution: { mode: 'new', owner: 'corebox', scope: 'light', isolated: true }
      }
    })
  })

  it('hides CoreBox immediately before dispatching background app launch', async () => {
    state.backgroundAppLaunch = true
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    state.send.mockClear()
    const appItem = {
      id: 'app-1',
      kind: 'app',
      source: { id: 'app-provider', type: 'application' },
      render: { mode: 'default', basic: { title: 'Slow App' } },
      meta: { app: { path: '/Applications/Slow.app' } }
    } as TuffItem

    await hook.handleExecute(appItem)
    await flushPromises()

    expect(state.send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ toEventName: expect.any(Function) }),
      { immediate: true, reason: 'execute' }
    )
    // Relative order, not fixed indices: unrelated fire-and-forget traffic
    // (e.g. recommendation exposure reporting) may interleave.
    const sentEvents = state.send.mock.calls.map(([event]) => String(event))
    expect(sentEvents[0]).toBe('core-box:ui:hide')
    expect(sentEvents.indexOf('core-box:item:execute')).toBeGreaterThan(
      sentEvents.indexOf('core-box:ui:hide')
    )
  })

  it('updates only the facts of a row on usage-changed, without moving the list', async () => {
    state.searchResultForRequest = () => ({
      items: [
        {
          id: 'rebuilt-app',
          kind: 'app',
          source: { id: 'app-provider', type: 'application' },
          render: { mode: 'default', basic: { title: 'Rebuilt app' } },
          // The engine keys usage by the original ids, so the notification must match those.
          meta: {
            _originalSourceId: 'app-provider',
            _originalItemId: '/Applications/Rebuilt.app',
            recommendation: { source: 'frequent' }
          }
        } as TuffItem,
        {
          id: 'other-app',
          kind: 'app',
          source: { id: 'app-provider', type: 'application' },
          render: { mode: 'default', basic: { title: 'Other app' } }
        } as TuffItem
      ],
      query: { text: '', inputs: [] },
      duration: 1,
      sources: [],
      sessionId: 'usage-changed-session'
    })

    const boxOptions = reactive(createBoxOptions())
    const hook = useSearch(boxOptions, createClipboardOptions())
    await flushPromises()

    hook.searchVal.value = ''
    await hook.handleSearchImmediate({ force: true })
    await flushPromises()

    boxOptions.focus = 1
    const idsBefore = hook.res.value.map((item) => item.id)
    const layoutBefore = boxOptions.layout

    state.listeners.get('core-box:item:usage-changed')?.({
      sourceId: 'app-provider',
      itemId: '/Applications/Rebuilt.app',
      usageStats: { executeCount: 7, searchCount: 0, cancelCount: 0 }
    })
    await flushPromises()

    // The count on the row it belongs to is fresh; the row it does not is untouched.
    expect(hook.res.value[0]?.meta?.usageStats?.executeCount).toBe(7)
    expect(hook.res.value[1]?.meta?.usageStats).toBeUndefined()
    // A metadata refresh is not a re-rank: order, focus and layout are exactly where the user
    // left them, so nothing moves under the cursor.
    expect(hook.res.value.map((item) => item.id)).toEqual(idsBefore)
    expect(boxOptions.focus).toBe(1)
    expect(boxOptions.layout).toBe(layoutBefore)
  })

  it('ignores a usage-changed notification that carries no executable count', async () => {
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()
    hook.searchVal.value = ''
    await hook.handleSearchImmediate({ force: true })
    await flushPromises()

    const before = hook.res.value
    state.listeners.get('core-box:item:usage-changed')?.({
      sourceId: 'app-provider',
      itemId: 'item-1',
      usageStats: { executeCount: Number.NaN }
    })
    await flushPromises()

    // A malformed payload must not wipe the row's existing facts.
    expect(hook.res.value).toBe(before)
  })

  it('orders the empty-query result the way its sections display it', async () => {
    // The engine ranks a newly added file above the apps that fill the grid tier, while BoxGrid
    // numbers focus from the grid down. Left in rank order, focus 0 highlights the first tile but
    // `activeItem` — and with it the preview pane — is the file. Sections may also still name an
    // item a later filter dropped; the layout handed to the keyboard must not.
    state.searchResultForRequest = () => ({
      items: [
        {
          id: '/Users/x/Downloads/shot.png',
          kind: 'file',
          source: { id: 'file-provider', type: 'file' },
          render: { mode: 'default', basic: { title: 'shot.png' } },
          meta: {
            file: { path: '/Users/x/Downloads/shot.png' },
            recommendation: { source: 'newly-added' }
          }
        } as TuffItem,
        {
          id: 'terminal',
          kind: 'app',
          source: { id: 'app-provider', type: 'application' },
          render: { mode: 'default', basic: { title: 'Terminal' } },
          meta: { recommendation: { source: 'frequent' } }
        } as TuffItem
      ],
      query: { text: '', inputs: [] },
      duration: 1,
      sources: [],
      sessionId: 'tiered-session',
      containerLayout: {
        mode: 'grid',
        grid: { columns: 6 },
        sections: [
          { id: 'habitual', layout: 'grid', itemIds: ['terminal', 'dropped-app'] },
          { id: 'proposed', layout: 'list', itemIds: ['/Users/x/Downloads/shot.png'] }
        ]
      }
    })

    const boxOptions = createBoxOptions()
    const hook = useSearch(boxOptions, createClipboardOptions())
    await flushPromises()

    hook.searchVal.value = ''
    await hook.handleSearchImmediate({ force: true })
    await flushPromises()

    expect(hook.res.value.map((item) => item.id)).toEqual([
      'terminal',
      '/Users/x/Downloads/shot.png'
    ])
    expect(boxOptions.focus).toBe(0)
    expect(hook.activeItem.value?.id).toBe('terminal')
    expect(boxOptions.layout?.sections?.map((section) => section.itemIds)).toEqual([
      ['terminal'],
      ['/Users/x/Downloads/shot.png']
    ])
  })

  it('sends no exposure report while rendering results on its own', async () => {
    // Exposure is now driven by the visibility hook (useResultExposure), which owns the display
    // session and only reports what is actually visible. useSearch must not report on render.
    state.searchResultForRequest = () => ({
      items: [
        {
          id: 'a-app',
          kind: 'app',
          source: { id: 'app-provider', type: 'application' },
          render: { mode: 'default', basic: { title: 'A' } },
          meta: { recommendation: { source: 'frequent' } }
        } as TuffItem
      ],
      query: { text: '', inputs: [] },
      duration: 1,
      sources: [],
      sessionId: 'no-exposure-session'
    })

    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    state.send.mockClear()
    hook.searchVal.value = ''
    await hook.handleSearchImmediate({ force: true })
    await flushPromises()

    expect(
      state.send.mock.calls.filter(
        ([event]) => String(event) === 'core-box:recommendation:report-exposure'
      )
    ).toHaveLength(0)
  })

  it('keeps the query visible when entering a plugin feature input session', async () => {
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    hook.searchVal.value = 'translate hello'
    await nextTick()
    await flushPromises()

    state.send.mockClear()
    state.send.mockImplementation(async (event: unknown, _payload?: unknown) => {
      const eventName = typeof event === 'string' ? event : String(event)
      if (eventName === 'core-box:item:execute') {
        return { activeProviders: ['plugin-features:touch-translation'] }
      }
      if (eventName.includes('provider')) return []
      return undefined
    })

    const featureItem = {
      id: 'touch-translation/translate',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: 'Translate' } },
      meta: {
        pluginName: 'touch-translation',
        featureId: 'translate',
        interaction: { type: 'widget', allowInput: true },
        extension: {
          acceptedInputTypes: ['text']
        }
      }
    } as TuffItem

    await hook.handleExecute(featureItem)
    await flushPromises()

    const executeCall = state.send.mock.calls.find(
      ([event]) => String(event) === 'core-box:item:execute'
    )
    const executePayload = executeCall?.[1] as { searchResult?: TuffSearchResult } | undefined

    expect(executePayload?.searchResult?.query.text).toBe('translate hello')
    expect(hook.searchVal.value).toBe('translate hello')

    expect(hook.activeActivations.value?.[0]?.meta).toMatchObject({
      pluginName: 'touch-translation',
      featureId: 'translate',
      feature: expect.objectContaining({ id: 'touch-translation/translate' })
    })
    expect(hook.res.value[0]).toMatchObject({
      id: 'touch-translation/translate/widget-fallback',
      render: {
        mode: 'custom',
        custom: {
          type: 'vue',
          content: 'touch-translation::translate',
          data: {
            prompt: 'translate hello',
            status: 'chat-pending'
          }
        }
      }
    })

    window.dispatchEvent(new CustomEvent('corebox:shown'))
    await flushPromises()
  })

  it('clears the command query when entering a plugin feature that hides CoreBox input', async () => {
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    hook.searchVal.value = 'json'
    await nextTick()
    await flushPromises()

    state.send.mockClear()
    state.send.mockImplementation(async (event: unknown) => {
      const eventName = typeof event === 'string' ? event : String(event)
      if (eventName === 'core-box:item:execute') {
        return { activeProviders: ['plugin-features:json-formatter'] }
      }
      if (eventName.includes('provider')) return []
      return undefined
    })

    const featureItem = {
      id: 'json-formatter/json-formatter-format',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: 'JSON格式化' } },
      meta: {
        pluginName: 'json-formatter',
        featureId: 'json-formatter-format',
        interaction: { type: 'webcontent', showInput: false },
        extension: { acceptedInputTypes: ['text'] }
      }
    } as TuffItem

    await hook.handleExecute(featureItem)
    await flushPromises()

    const executeCall = state.send.mock.calls.find(
      ([event]) => String(event) === 'core-box:item:execute'
    )
    const executePayload = executeCall?.[1] as { searchResult?: TuffSearchResult } | undefined

    expect(executePayload?.searchResult?.query.text).toBe('')
    expect(hook.searchVal.value).toBe('')
    expect(hook.activeActivations.value?.[0]).toMatchObject({
      id: 'plugin-features',
      showInput: false,
      meta: {
        pluginName: 'json-formatter',
        featureId: 'json-formatter-format',
        feature: expect.objectContaining({ id: 'json-formatter/json-formatter-format' })
      }
    })
  })

  it('refreshes latest clipboard before executing a plugin feature with image input', async () => {
    state.latestClipboard = {
      id: 91,
      type: 'image',
      content: 'tfile:///tmp/tuff/clipboard/images/original.png',
      thumbnail: 'data:image/png;base64,thumb',
      timestamp: new Date().toISOString(),
      captureSource: 'corebox-show-baseline',
      autoPasteEligible: false
    }
    const clipboardOptions = createClipboardOptions()
    const hook = useSearch(createBoxOptions(), clipboardOptions)
    await flushPromises()

    hook.searchVal.value = 'describe the image'
    await nextTick()
    await flushPromises()

    state.send.mockClear()
    state.send.mockImplementation(async (event: unknown) => {
      const eventName = typeof event === 'string' ? event : String(event)
      if (eventName === 'core-box:item:execute') {
        return { activeProviders: ['plugin-features:touch-intelligence'] }
      }
      if (eventName.includes('provider')) return []
      return undefined
    })

    const featureItem = {
      id: 'touch-intelligence/intelligence-ask',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: '智能问答' } },
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        interaction: { type: 'widget', allowInput: true, sendMode: true },
        extension: { acceptedInputTypes: ['text', 'image'] }
      }
    } as TuffItem

    await hook.handleExecute(featureItem)
    await flushPromises()

    const executeCall = state.send.mock.calls.find(
      ([event]) => String(event) === 'core-box:item:execute'
    )
    const executePayload = executeCall?.[1] as { searchResult?: TuffSearchResult } | undefined
    const input = executePayload?.searchResult?.query.inputs?.[0]

    expect(state.latestClipboardRequests).toContainEqual({ refresh: true })
    expect(input).toMatchObject({
      type: TuffInputType.Image,
      content: 'data:image/png;base64,thumb',
      metadata: expect.objectContaining({
        clipboardId: 91,
        canResolveOriginal: true,
        contentKind: 'preview'
      })
    })
  })

  it('executes a plugin feature with repeated long text inline without duplicate text input', async () => {
    const content = 'repeated long clipboard prompt '.repeat(5)
    const clipboardOptions = createClipboardOptions()
    clipboardOptions.pendingAutoFillItem = {
      id: 94,
      type: 'text',
      content,
      timestamp: new Date().toISOString(),
      captureSource: 'native-watch',
      autoPasteEligible: false
    }
    clipboardOptions.lastClearedTimestamp = clipboardOptions.pendingAutoFillItem.timestamp
    state.latestClipboard = null

    const hook = useSearch(createBoxOptions(), clipboardOptions)
    await flushPromises()

    hook.searchVal.value = content
    await nextTick()
    await flushPromises()

    state.send.mockClear()
    state.send.mockImplementation(async (event: unknown) => {
      const eventName = typeof event === 'string' ? event : String(event)
      if (eventName === 'core-box:item:execute') {
        return { activeProviders: ['plugin-features:touch-intelligence'] }
      }
      if (eventName.includes('provider')) return []
      return undefined
    })

    const featureItem = {
      id: 'touch-intelligence/intelligence-ask',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: '智能问答' } },
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        interaction: { type: 'widget', allowInput: true, sendMode: true },
        extension: { acceptedInputTypes: ['text'] }
      }
    } as TuffItem

    await hook.handleExecute(featureItem)
    await flushPromises()

    const executeCall = state.send.mock.calls.find(
      ([event]) => String(event) === 'core-box:item:execute'
    )
    const executePayload = executeCall?.[1] as { searchResult?: TuffSearchResult } | undefined

    expect(executePayload?.searchResult?.query.text).toBe(content)
    expect(executePayload?.searchResult?.query.inputs).toEqual([])
  })

  it('keeps widget feature metadata when search end returns compressed activation', async () => {
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    hook.searchVal.value = 'ai hello'
    await nextTick()
    await flushPromises()

    state.send.mockClear()
    const featureItem = {
      id: 'touch-intelligence/intelligence-ask',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: '智能问答' } },
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        interaction: { type: 'widget', allowInput: true, sendMode: true },
        extension: { acceptedInputTypes: ['text'] }
      }
    } as TuffItem

    state.send.mockImplementation(async (event: unknown) => {
      const eventName = typeof event === 'string' ? event : String(event)
      if (eventName === 'core-box:item:execute') {
        return { activeProviders: ['plugin-features:touch-intelligence'] }
      }
      if (eventName.includes('provider')) return []
      return undefined
    })

    await hook.handleExecute(featureItem)
    await flushPromises()

    const searchStream = state.searchRequests.at(-1)
    searchStream?.options.onData({
      type: 'complete',
      sessionId: `stream-session-${state.searchRequests.length}`,
      activate: [{ id: 'plugin-features', meta: { pluginName: 'touch-intelligence' } }],
      sources: []
    })
    await flushPromises()

    expect(hook.activeActivations.value?.[0]?.meta).toMatchObject({
      pluginName: 'touch-intelligence',
      featureId: 'intelligence-ask',
      feature: expect.objectContaining({ id: 'touch-intelligence/intelligence-ask' })
    })
    expect(hook.res.value[0]).toMatchObject({
      render: {
        mode: 'custom',
        custom: {
          content: 'touch-intelligence::intelligence-ask',
          data: { prompt: 'ai hello', status: 'chat-pending' }
        }
      },
      meta: {
        defaultAction: 'intelligence-action',
        actionId: 'send',
        payload: {
          prompt: 'ai hello',
          inputKinds: ['text']
        }
      }
    })
  })

  it('refreshes active widget feature from search updates with custom render data', async () => {
    state.send.mockImplementation(async (event: unknown, _payload?: unknown) => {
      const eventName = typeof event === 'string' ? event : String(event)
      if (eventName === 'core-box:item:execute') {
        return { activeProviders: ['plugin-features:touch-intelligence'] }
      }
      if (eventName.includes('provider')) return []
      return undefined
    })
    state.deferCompletion = true

    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    hook.searchVal.value = 'ai hello'
    await nextTick()
    await flushPromises()

    state.send.mockClear()
    const featureItem = {
      id: 'touch-intelligence/intelligence-ask',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: '智能问答' } },
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        interaction: { type: 'widget', allowInput: true, sendMode: true },
        extension: { acceptedInputTypes: ['text'] }
      }
    } as TuffItem

    await hook.handleExecute(featureItem)
    await flushPromises()

    state.searchResultForRequest = (payload, requestIndex) => {
      const base = createSearchResult(getSearchQueryText(payload), requestIndex)
      const activations = (payload as { activations?: TuffSearchResult['activate'] } | null)
        ?.activations
      return activations?.length ? { ...base, activate: activations } : base
    }
    await hook.handleSearchImmediate({ force: true })
    await flushPromises()

    const updatedWidgetItem = {
      id: 'intelligence-widget',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: {
        mode: 'custom',
        custom: {
          type: 'vue',
          content: 'touch-intelligence::intelligence-ask',
          data: {
            prompt: 'ai hello',
            answer: 'hello',
            status: 'ready',
            copyStatus: 'failed',
            copyError: '复制失败：缺少 clipboard.write 权限'
          }
        }
      },
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        status: 'ready',
        defaultAction: 'intelligence-action',
        actionId: 'copy-answer',
        payload: { prompt: 'ai hello', answer: 'hello' }
      }
    } as TuffItem

    state.searchRequests.at(-1)?.options.onData({
      type: 'update',
      sessionId: `stream-session-${state.searchRequests.length}`,
      items: [updatedWidgetItem]
    })
    await flushPromises()

    expect(hook.activeActivations.value?.[0]?.meta).toMatchObject({
      pluginName: 'touch-intelligence',
      featureId: 'intelligence-ask',
      feature: expect.objectContaining({
        id: 'intelligence-widget',
        render: {
          mode: 'custom',
          custom: expect.objectContaining({
            data: expect.objectContaining({
              copyStatus: 'failed',
              copyError: '复制失败：缺少 clipboard.write 权限'
            })
          })
        }
      })
    })
    expect(hook.activeActivations.value?.[0]?.meta?.activationFeature).toMatchObject({
      meta: {
        interaction: { type: 'widget', allowInput: true, sendMode: true },
        extension: { acceptedInputTypes: ['text'] }
      }
    })

    const requestsBeforeFollowUp = state.searchRequests.length
    state.send.mockClear()
    hook.searchVal.value = 'follow-up draft'
    await nextTick()
    await flushPromises()

    expect(state.searchRequests).toHaveLength(requestsBeforeFollowUp)
    state.releaseCompletion?.()
    await flushPromises()
  })
  it('renders custom widget data pushed by the BoxItem SDK', async () => {
    state.send.mockImplementation(async (event: unknown) => {
      const eventName = typeof event === 'string' ? event : String(event)
      if (eventName === 'core-box:item:execute') {
        return { activeProviders: ['plugin-features:touch-intelligence'] }
      }
      if (eventName.includes('provider')) return []
      return undefined
    })

    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    const featureItem = {
      id: 'touch-intelligence/intelligence-ask',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: '智能问答' } },
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        interaction: { type: 'widget', allowInput: true, sendMode: true },
        extension: { acceptedInputTypes: ['text'] }
      }
    } as TuffItem

    await hook.handleExecute(featureItem)
    await flushPromises()

    const pushedWidgetItem = {
      id: 'intelligence-widget',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: {
        mode: 'custom',
        custom: {
          type: 'vue',
          content: 'touch-intelligence::intelligence-ask',
          data: {
            prompt: 'ai hello',
            answer: 'hello',
            status: 'ready',
            copyStatus: 'failed',
            copyError: '复制失败：缺少 clipboard.write 权限',
            copyRecovery: '请在插件权限中允许 clipboard.write 后重试。'
          }
        }
      },
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        status: 'ready',
        defaultAction: 'intelligence-action',
        actionId: 'copy-answer',
        payload: { prompt: 'ai hello', answer: 'hello' }
      }
    } as TuffItem

    state.boxItemsRef!.value = [pushedWidgetItem]
    await nextTick()
    await flushPromises()

    expect(hook.res.value).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'intelligence-widget',
          render: {
            mode: 'custom',
            custom: expect.objectContaining({
              data: expect.objectContaining({
                copyStatus: 'failed',
                copyError: '复制失败：缺少 clipboard.write 权限',
                copyRecovery: '请在插件权限中允许 clipboard.write 后重试。'
              })
            })
          }
        })
      ])
    )
  })

  it('suppresses regular search while a send-mode feature is active', async () => {
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    state.send.mockClear()
    const featureItem = {
      id: 'touch-assistant/ask',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: 'Ask' } },
      meta: {
        pluginName: 'touch-assistant',
        featureId: 'ask',
        interaction: { type: 'webcontent', showInput: true, allowInput: true, sendMode: true },
        extension: {
          acceptedInputTypes: ['text']
        }
      }
    } as TuffItem

    state.send.mockImplementation(async (event: unknown, _payload?: unknown) => {
      const eventName = typeof event === 'string' ? event : String(event)
      if (eventName === 'core-box:item:execute') {
        return [
          {
            id: 'plugin-features',
            meta: {
              pluginName: 'touch-assistant',
              featureId: 'ask',
              feature: featureItem
            },
            hideResults: false,
            showInput: true
          }
        ]
      }
      if (eventName.includes('provider')) return []
      return undefined
    })

    const requestsBeforeFeature = state.searchRequests.length
    await hook.handleExecute(featureItem)
    await flushPromises()
    state.send.mockClear()

    hook.searchVal.value = 'ask something'
    await nextTick()
    await flushPromises()
    expect(state.searchRequests).toHaveLength(requestsBeforeFeature)
  })

  it('does not invalidate an in-flight search when duplicate query is skipped', async () => {
    const firstSearch = {
      resolve: null as ((result: TuffSearchResult) => void) | null
    }
    state.searchResultForRequest = (payload) => {
      const query = getSearchQueryText(payload)
      if (query === 'aaa') {
        return new Promise<TuffSearchResult>((resolve) => {
          firstSearch.resolve = resolve
        })
      }
      return createSearchResult(query)
    }

    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    hook.searchVal.value = 'aaa'
    await nextTick()
    await Promise.resolve()
    hook.handleSearchImmediate()
    await Promise.resolve()

    expect(firstSearch.resolve).toBeTypeOf('function')
    firstSearch.resolve?.(createSearchResult('aaa', 100))
    await flushPromises()

    expect(hook.res.value.map((item) => item.id)).toEqual(['item-100'])
  })

  it('retains stream updates and clears loading when terminal chunks precede startup resolution', async () => {
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    state.deferStreamStartup = true
    state.updateBeforeCompletion = [
      {
        id: 'stream-update',
        kind: 'app',
        source: { id: 'test-source', type: 'system' },
        render: { mode: 'default', basic: { title: 'stream-update' } }
      } as TuffItem
    ]
    hook.searchVal.value = 'startup-ordering'
    await nextTick()
    await flushPromises()

    const requestIndex = state.searchRequests.length
    expect(hook.res.value.map((item) => item.id)).toEqual([`item-${requestIndex}`, 'stream-update'])
    expect(hook.loading.value).toBe(false)

    state.releaseStreamStartup?.()
    await flushPromises()
  })

  it('keeps the newer result and clear error state when a superseded startup fails late', async () => {
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    state.deferCompletion = true
    state.deferStreamStartup = true
    hook.searchVal.value = 'superseded-startup'
    await nextTick()
    await flushPromises()

    state.deferCompletion = false
    state.deferStreamStartup = false
    hook.searchVal.value = 'current-search'
    await nextTick()
    await flushPromises()

    const currentRequestIndex = state.searchRequests.length
    expect(hook.res.value.map((item) => item.id)).toEqual([`item-${currentRequestIndex}`])
    expect(hook.searchError.value).toBe(false)

    state.rejectStreamStartup?.(new Error('late startup rejection'))
    await flushPromises()

    expect(hook.res.value.map((item) => item.id)).toEqual([`item-${currentRequestIndex}`])
    expect(hook.loading.value).toBe(false)
    expect(hook.searchError.value).toBe(false)
  })

  it('clears a current search failure before a forced same-query retry succeeds', async () => {
    let shouldFail = true
    state.searchErrorForRequest = (payload) => {
      return getSearchQueryText(payload) === 'retry-current-search' && shouldFail
        ? new Error('upstream unavailable')
        : null
    }
    const hook = useSearch(createBoxOptions(), createClipboardOptions())
    await flushPromises()

    hook.searchVal.value = 'retry-current-search'
    await nextTick()
    await flushPromises()
    expect(hook.searchError.value).toBe(true)

    shouldFail = false
    const retry = hook.handleSearchImmediate({ force: true })
    expect(hook.searchError.value).toBe(false)
    await retry
    await flushPromises()

    expect(hook.res.value).toHaveLength(1)
    expect(hook.res.value[0]?.render.basic?.title).toBe(
      `retry-current-search-${state.searchRequests.length}`
    )
    expect(hook.loading.value).toBe(false)
  })

  it('delivers an empty-query recommendation snapshot after its presentation timer expires', async () => {
    vi.useFakeTimers()
    const recommendation = Promise.withResolvers<TuffSearchResult>()
    state.searchResultForRequest = (payload, requestIndex) => {
      if (getSearchQueryText(payload) !== '')
        return createSearchResult(getSearchQueryText(payload), requestIndex)
      return recommendation.promise
    }

    try {
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()

      await vi.advanceTimersByTimeAsync(401)
      expect(hook.recommendationPending.value).toBe(false)

      recommendation.resolve(createSearchResult('', 77))
      await flushPromises()

      expect(hook.res.value.map((item) => item.id)).toEqual(['item-77'])
      expect(hook.loading.value).toBe(false)
      expect(hook.searchError.value).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  /**
   * Opening CoreBox and clearing the query both take the recommendation path. It used to empty the
   * results and drop their layout before asking, which unmounted the results area and left the
   * window's old height blank until the grid came back. Now what is on screen stays until the
   * snapshot replaces items and layout together; only a missed budget or a failure clears it.
   */
  describe('the recommendation path keeps what is on screen until its snapshot lands', () => {
    function recommendation(sessionId: string, itemIds: string[]): TuffSearchResult {
      return {
        items: itemIds.map(
          (id) =>
            ({
              id,
              kind: 'app',
              source: { id: 'app-provider', type: 'application' },
              render: { mode: 'default', basic: { title: id } }
            }) as TuffItem
        ),
        query: { text: '', inputs: [] },
        duration: 1,
        sources: [],
        sessionId,
        containerLayout: {
          mode: 'grid',
          grid: { columns: 6 },
          sections: [{ id: sessionId, layout: 'grid', itemIds }]
        }
      }
    }

    /** Answers the first empty-query request with `first` and holds every later one. */
    function serveRecommendations(first: TuffSearchResult): PromiseWithResolvers<TuffSearchResult> {
      const held = Promise.withResolvers<TuffSearchResult>()
      let served = 0
      state.searchResultForRequest = (payload, requestIndex) => {
        const text = getSearchQueryText(payload)
        if (text) return createSearchResult(text, requestIndex)
        served += 1
        return served === 1 ? first : held.promise
      }
      return held
    }

    /** Each distinct state the results area is rendered in: layout mode, then item ids. */
    function recordFrames(hook: ReturnType<typeof useSearch>, boxOptions: IBoxOptions): string[] {
      const frames: string[] = []
      watch(
        [hook.res, () => boxOptions.layout],
        ([items, layout]) => {
          const frame = `${layout?.mode ?? 'list'}:${items.map((item) => item.id).join(',')}`
          if (frames.at(-1) !== frame) frames.push(frame)
        },
        { immediate: true }
      )
      return frames
    }

    const ids = (items: TuffItem[]): string[] => items.map((item) => item.id)

    it('leaves the grid up while a re-shown CoreBox asks again, then swaps it in one update', async () => {
      const held = serveRecommendations(recommendation('grid-a', ['app-1', 'app-2']))
      const boxOptions = reactive(createBoxOptions())
      const hook = useSearch(boxOptions, createClipboardOptions())
      await flushPromises()
      const frames = recordFrames(hook, boxOptions)

      window.dispatchEvent(new CustomEvent('corebox:shown'))
      await flushPromises()

      expect(hook.recommendationPending.value).toBe(true)
      expect(ids(hook.res.value)).toEqual(['app-1', 'app-2'])
      expect(boxOptions.layout?.mode).toBe('grid')

      held.resolve(recommendation('grid-b', ['app-2', 'app-3']))
      await flushPromises()

      expect(frames).toEqual(['grid:app-1,app-2', 'grid:app-2,app-3'])
      expect(boxOptions.layout?.sections?.map((section) => section.itemIds)).toEqual([
        ['app-2', 'app-3']
      ])
    })

    it('leaves a cleared query’s results up until the grid replaces them', async () => {
      const held = serveRecommendations(recommendation('grid-a', ['app-1']))
      const boxOptions = reactive(createBoxOptions())
      const hook = useSearch(boxOptions, createClipboardOptions())
      await flushPromises()
      hook.searchVal.value = 'report'
      await nextTick()
      await flushPromises()
      const textResults = ids(hook.res.value)
      expect(boxOptions.layout).toBeUndefined()
      const frames = recordFrames(hook, boxOptions)

      hook.searchVal.value = ''
      await nextTick()
      await flushPromises()

      expect(ids(hook.res.value)).toEqual(textResults)

      held.resolve(recommendation('grid-b', ['app-3']))
      await flushPromises()

      expect(frames).toEqual([`list:${textResults.join(',')}`, 'grid:app-3'])
    })

    it('clears what is still on screen once the snapshot misses its 400ms budget', async () => {
      vi.useFakeTimers()
      try {
        const held = serveRecommendations(recommendation('grid-a', ['app-1', 'app-2']))
        const boxOptions = reactive(createBoxOptions())
        const hook = useSearch(boxOptions, createClipboardOptions())
        await flushPromises()

        window.dispatchEvent(new CustomEvent('corebox:shown'))
        await flushPromises()
        await vi.advanceTimersByTimeAsync(399)
        expect(ids(hook.res.value)).toEqual(['app-1', 'app-2'])

        await vi.advanceTimersByTimeAsync(2)
        expect(hook.res.value).toEqual([])
        expect(boxOptions.layout).toBeUndefined()
        expect(hook.recommendationPending.value).toBe(false)

        held.resolve(recommendation('grid-b', ['app-3']))
        await flushPromises()
        expect(ids(hook.res.value)).toEqual(['app-3'])
        expect(boxOptions.layout?.mode).toBe('grid')
      } finally {
        for (const callback of state.beforeUnmountCallbacks) callback()
        vi.useRealTimers()
      }
    })

    it('clears what is on screen when the recommendation fails', async () => {
      let failRecommendation = false
      state.searchErrorForRequest = (payload) =>
        failRecommendation && getSearchQueryText(payload) === ''
          ? new Error('recommendation unavailable')
          : null
      serveRecommendations(recommendation('grid-a', ['app-1', 'app-2']))
      const boxOptions = reactive(createBoxOptions())
      const hook = useSearch(boxOptions, createClipboardOptions())
      await flushPromises()
      expect(ids(hook.res.value)).toEqual(['app-1', 'app-2'])

      failRecommendation = true
      window.dispatchEvent(new CustomEvent('corebox:shown'))
      await flushPromises()

      expect(hook.res.value).toEqual([])
      expect(boxOptions.layout).toBeUndefined()
      expect(hook.searchError.value).toBe(true)
    })
  })

  /**
   * The `session` chunk establishes the search identity and the snapshot handler already proves the
   * ids match. The caller then reassigned `currentSearchId` from `initialResult.sessionId`, which is
   * *optional* on TuffSearchResult — so a provider result without it downgraded the id to null, every
   * later update/no-results/complete chunk failed its session guard, applySearchEnd never ran, and
   * the spinner stayed up with the send button disabled until the box was closed (#830).
   *
   * No existing test could reach this: the harness merged `sessionId` into every snapshot result, and
   * emitted `complete` synchronously — before the awaiting caller had even resumed to run the
   * reassignment. Both are now opt-in flags.
   */
  describe('a snapshot without a session id does not strand the search', () => {
    it('后续 complete 仍然被接受,loading 回到 false', async () => {
      state.snapshotOmitsSessionId = true
      state.deferCompletion = true
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()

      hook.searchVal.value = 'stranded'
      await nextTick()
      await flushPromises()

      // The snapshot has landed and the caller has resumed; completion is still outstanding.
      expect(hook.loading.value).toBe(true)
      state.releaseCompletion?.()
      await flushPromises()

      expect(hook.loading.value).toBe(false)
    })

    it('流中后到的 update 分片仍然会被合入结果', async () => {
      state.snapshotOmitsSessionId = true
      state.deferCompletion = true
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()

      hook.searchVal.value = 'streamed'
      await nextTick()
      await flushPromises()

      const before = hook.res.value.length
      // Derived, not hardcoded: the hook issues its own requests before this one, so the stream
      // counter is not necessarily 1.
      const liveSessionId = `stream-session-${state.searchRequests.length}`
      state.streams.get('core-box:search:session')?.onData({
        type: 'update',
        sessionId: liveSessionId,
        items: [
          {
            id: 'late-item',
            kind: 'app',
            source: { id: 'test-source', type: 'system' },
            render: { mode: 'default', basic: { title: 'late-item' } }
          } as TuffItem
        ]
      })
      await flushPromises()

      expect(hook.res.value.length).toBeGreaterThan(before)
      expect(hook.res.value.some((item) => item.id === 'late-item')).toBe(true)
      state.releaseCompletion?.()
      await flushPromises()
    })
  })

  describe('prefix command auto-recognition', () => {
    it('activates feature provider when user types command prefix followed by space', async () => {
      const featureItem = {
        id: 'touch-translation/touch-translate',
        kind: 'feature',
        source: { id: 'plugin-features', type: 'plugin', name: 'touch-translation' },
        render: { mode: 'default', basic: { title: '翻译' } },
        meta: {
          pluginName: 'touch-translation',
          featureId: 'touch-translate',
          interaction: { type: 'webcontent', path: '/', showInput: true, allowInput: true },
          extension: {
            commands: [{ type: 'over', value: ['fy', '翻译', 'translate'] }]
          }
        }
      } as unknown as TuffItem

      state.send.mockImplementation(async (event: unknown) => {
        const eventName = typeof event === 'string' ? event : String(event)
        if (eventName === 'core-box:item:execute') {
          return { activeProviders: ['plugin-features:touch-translation'] }
        }
        return undefined
      })
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()

      hook.replaceSearchResults([featureItem])
      await flushPromises()

      hook.searchVal.value = 'fy hello'
      await nextTick()
      await flushPromises()

      expect(hook.searchVal.value).toBe('hello')
      expect(hook.activeActivations.value).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'plugin-features',
            meta: expect.objectContaining({
              pluginName: 'touch-translation',
              featureId: 'touch-translate'
            })
          })
        ])
      )
    })

    it('cancels an active search stream when handleExecute runs so late chunks cannot clobber execution state', async () => {
      state.deferCompletion = true
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()

      hook.searchVal.value = 'translate'
      await nextTick()
      await flushPromises()
      expect(hook.loading.value).toBe(true)

      const activeStream = state.searchRequests.at(-1)!
      const staleSessionId = `stream-session-${state.searchRequests.length}`
      state.streamCancel.mockClear()

      const appItem = {
        id: 'app-exec-1',
        kind: 'app',
        source: { id: 'app-provider', type: 'application' },
        render: { mode: 'default', basic: { title: 'App' } }
      } as TuffItem

      await hook.handleExecute(appItem)
      expect(state.streamCancel).toHaveBeenCalledTimes(1)
      expect(hook.loading.value).toBe(false)

      const countBeforeLateChunk = hook.res.value.length
      activeStream.options.onData({
        type: 'update',
        sessionId: staleSessionId,
        items: [
          {
            id: 'stale-late-item',
            kind: 'app',
            source: { id: 'test-source', type: 'system' },
            render: { mode: 'default', basic: { title: 'Stale' } }
          } as TuffItem
        ]
      })
      await flushPromises()
      expect(hook.res.value.length).toBe(countBeforeLateChunk)
      expect(hook.res.value.some((item) => item.id === 'stale-late-item')).toBe(false)
    })

    it('clears the plugin search query when launching a showInput feature from PluginEntityPanel or plugin entity row', async () => {
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()

      hook.searchVal.value = 'touch-translation'
      await nextTick()
      await flushPromises()

      state.send.mockClear()
      state.send.mockImplementation(async (event: unknown) => {
        if (String(event) === 'core-box:item:execute') {
          return { activeProviders: ['plugin-features:touch-translation'] }
        }
        if (String(event).includes('provider')) return []
        return undefined
      })

      const runnableFeature = {
        id: 'touch-translation/translate',
        kind: 'feature',
        source: { id: 'plugin-features', type: 'plugin', name: 'Touch Translation' },
        render: { mode: 'default', basic: { title: 'Translate' } },
        meta: {
          pluginName: 'touch-translation',
          featureId: 'translate',
          interaction: { type: 'webcontent', allowInput: true, showInput: true },
          extension: { acceptedInputTypes: ['text'] }
        }
      } as TuffItem

      const entity = {
        id: 'plugin-entity:touch-translation',
        kind: 'plugin',
        source: { id: 'plugin-entities', type: 'system' },
        render: { mode: 'default', basic: { title: 'Touch Translation' } },
        meta: {
          extension: {
            pluginEntity: {
              name: 'touch-translation',
              displayName: 'Touch Translation',
              version: '1.0.0',
              description: '',
              dev: false,
              state: 'enabled',
              primaryAction: pluginActions.runFeature,
              features: [{ id: 'translate', name: 'Translate', desc: '', item: runnableFeature }]
            }
          }
        }
      } as TuffItem

      // Path A: Enter on plugin entity row
      await hook.handleExecute(entity)
      await flushPromises()
      const entityExec = state.send.mock.calls.find(
        ([event]) => String(event) === 'core-box:item:execute'
      )
      expect(
        (entityExec?.[1] as { searchResult?: TuffSearchResult })?.searchResult?.query.text
      ).toBe('')
      expect(hook.searchVal.value).toBe('')

      // Path B: Clicking a feature inside PluginEntityPanel passes clearQuery: true even if searchVal is an arbitrary search string
      hook.searchVal.value = '翻译'
      await nextTick()
      await flushPromises()
      state.send.mockClear()

      await hook.handleExecute(runnableFeature, { clearQuery: true })
      await flushPromises()
      const panelExec = state.send.mock.calls.find(
        ([event]) => String(event) === 'core-box:item:execute'
      )
      expect(
        (panelExec?.[1] as { searchResult?: TuffSearchResult })?.searchResult?.query.text
      ).toBe('')
      expect(hook.searchVal.value).toBe('')

      // Path C: Direct feature execution when searchVal equals the plugin slug strips the plugin slug
      hook.searchVal.value = 'touch-translation'
      await nextTick()
      await flushPromises()
      state.send.mockClear()

      await hook.handleExecute(runnableFeature)
      await flushPromises()
      const slugExec = state.send.mock.calls.find(
        ([event]) => String(event) === 'core-box:item:execute'
      )
      expect((slugExec?.[1] as { searchResult?: TuffSearchResult })?.searchResult?.query.text).toBe(
        ''
      )
      expect(hook.searchVal.value).toBe('')
    })

    it('sends structuredClone-safe search session payloads when a plugin feature is active (no false Search failed badge)', async () => {
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()

      state.send.mockImplementation(async (event: unknown) => {
        if (String(event) === 'core-box:item:execute') {
          return {
            activeProviders: [
              {
                id: 'plugin-features',
                name: 'touch-regex-lab',
                hideResults: false,
                showInput: true,
                meta: {
                  pluginName: 'touch-regex-lab',
                  featureId: 'regex-lab',
                  feature: {
                    id: 'touch-regex-lab/regex-lab',
                    kind: 'feature',
                    source: { id: 'plugin-features', type: 'plugin' },
                    render: { mode: 'default', basic: { title: 'Regex Lab' } },
                    meta: {
                      pluginName: 'touch-regex-lab',
                      featureId: 'regex-lab',
                      extension: { acceptedInputTypes: ['text'] }
                    }
                  }
                }
              }
            ]
          }
        }
        if (String(event).includes('provider')) return []
        return undefined
      })

      const featureItem = {
        id: 'touch-regex-lab/regex-lab',
        kind: 'feature',
        source: { id: 'plugin-features', type: 'plugin' },
        render: { mode: 'default', basic: { title: 'Regex Lab' } },
        meta: {
          pluginName: 'touch-regex-lab',
          featureId: 'regex-lab',
          extension: { acceptedInputTypes: ['text'] }
        }
      } as TuffItem

      await hook.handleExecute(featureItem)
      await flushPromises()

      // Simulate Electron ipcRenderer.send structured-clone enforcement on stream start payloads.
      // Passing raw Vue reactive proxies (activeActivations.value) throws DataCloneError here.
      state.searchErrorForRequest = (payload) => {
        structuredClone(payload)
        return null
      }

      hook.searchVal.value = '/(?<user>[a-z]+)/gi :: alice'
      await nextTick()
      await flushPromises()

      expect(hook.searchError.value).toBe(false)
      expect(state.searchRequests.length).toBeGreaterThan(0)
      const latestPayload = state.searchRequests.at(-1)?.payload
      expect(() => structuredClone(latestPayload)).not.toThrow()
    })

    it('broadcasts input to attached webcontent UI views without firing global search and clears loading when hideResults is true', async () => {
      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()

      state.searchRequests.length = 0
      state.send.mockClear()

      hook.loading.value = true
      hook.activeActivations.value = [
        {
          id: 'plugin-features',
          name: 'clipboard-history',
          hideResults: true,
          showInput: true,
          meta: {
            pluginName: 'clipboard-history',
            featureId: 'clipboard-history'
          }
        }
      ]

      hook.searchVal.value = 'ee'
      await nextTick()
      await flushPromises()
      await hook.handleSearchImmediate({ force: true })

      expect(state.searchRequests).toHaveLength(0)
      expect(hook.loading.value).toBe(false)
    })

    it('cancels pending empty-query search via cancelPendingSearch so stale snapshots cannot overwrite external activations', async () => {
      let resolvePending!: (result: TuffSearchResult) => void
      state.searchResultForRequest = () =>
        new Promise<TuffSearchResult>((resolve) => {
          resolvePending = resolve
        })

      const hook = useSearch(createBoxOptions(), createClipboardOptions())
      await flushPromises()

      void hook.handleSearchImmediate({ force: true })
      await flushPromises()
      expect(resolvePending).toBeTypeOf('function')

      hook.cancelPendingSearch()
      const externalActivation = [
        {
          id: 'plugin-features',
          name: 'clipboard-history',
          hideResults: true,
          showInput: true,
          meta: {
            pluginName: 'clipboard-history',
            featureId: 'clipboard-history'
          }
        }
      ]
      hook.activeActivations.value = externalActivation

      resolvePending({
        ...createSearchResult('', 999),
        activate: []
      })
      await flushPromises()

      expect(hook.activeActivations.value).toEqual(externalActivation)
      expect(hook.loading.value).toBe(false)
    })
  })
})
