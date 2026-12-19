import type {
  CoreBoxContextActionsOpenRequest,
  IProviderActivate,
  TuffContext,
  TuffItem,
  TuffQuery,
  TuffQueryInput,
  TuffSearchResult
} from '@talex-touch/utils'
import type {
  ActivationState,
  CoreBoxSearchSessionChunk
} from '@talex-touch/utils/transport/events/types'
import type { ComputedRef, Ref } from 'vue'
import type { IBoxOptions } from '..'
import type { IUseSearch } from '../types'
import type { IClipboardOptions } from './types'
import type { SearchIndexRefreshController } from './useSearchIndexRefresh'
import { TuffInputType } from '@talex-touch/utils'
import { hasWindow } from '@talex-touch/utils/env'
import { useTuffTransport, type StreamController } from '@talex-touch/utils/transport'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { useDebounceFn } from '@vueuse/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, toRaw, watch } from 'vue'
import { provideDuplicateFileFolderLabels } from '~/components/render/duplicate-file-names'
import { useBoxItems } from '~/modules/box/item-sdk'
import { isDivisionBoxMode, windowState } from '~/modules/hooks/core-box'
import { appSetting } from '~/modules/storage/app-storage'
import { devLog } from '~/utils/dev-log'
import { BoxMode } from '..'
import { createCoreBoxInputTransport } from '../transport/input-transport'
import {
  getClipboardInputsSync,
  getContextActionsSync,
  getSearchDivisionSync,
  getSearchExecuteSync,
  getSearchIndexRefreshSync,
  loadClipboardInputs,
  loadContextActions,
  loadSearchDivision,
  loadSearchExecute,
  loadSearchIndexRefresh
} from './search-cold-loader'
import { alignItemsToSections } from './section-order'
import { useResize } from './useResize'

const CONTEXT_ACTIONS_PROVIDER_ID = 'context-actions'

interface SearchEndData {
  searchId: string
  cancelled?: boolean
  activate?: TuffSearchResult['activate']
  sources?: TuffSearchResult['sources']
}

interface ExecuteSearchOptions {
  force?: boolean
  preserveSelection?: boolean
  refreshClipboard?: boolean
}

interface RefreshReconcile {
  items: TuffItem[]
  deliveredIds: Set<string>
  timer: ReturnType<typeof setTimeout>
}

function clonePlainIpcValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value
  }
  const raw = toRaw(value) as object
  if (seen.has(raw)) {
    return undefined as unknown as T
  }
  seen.add(raw)
  if (raw instanceof Date) {
    return new Date(raw.getTime()) as unknown as T
  }
  if (Array.isArray(raw)) {
    return raw.map((entry) => clonePlainIpcValue(entry, seen)) as unknown as T
  }
  const plain: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof entry === 'function' || typeof entry === 'symbol') {
      continue
    }
    plain[key] = clonePlainIpcValue(entry, seen)
  }
  return plain as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}

function createTuffQuery(text: string, inputs: TuffQueryInput[], context?: TuffContext): TuffQuery {
  return context ? { text, inputs, context } : { text, inputs }
}

function itemMatchesCommandPrefix(item: TuffItem, prefix: string): boolean {
  if (item.kind !== 'feature') return false
  const target = prefix.trim().toLowerCase()
  if (!target) return false

  const extension = (item.meta as { extension?: Record<string, unknown> } | undefined)?.extension
  const commands = extension?.commands as
    | Array<{ type?: string; value?: string | string[] }>
    | undefined
  if (Array.isArray(commands)) {
    for (const cmd of commands) {
      const values = Array.isArray(cmd.value) ? cmd.value : [cmd.value]
      for (const val of values) {
        if (typeof val === 'string' && val.trim().toLowerCase() === target) {
          return true
        }
      }
    }
  }

  const featureId = (item.meta as { featureId?: string } | undefined)?.featureId
  if (featureId && featureId.toLowerCase() === target) {
    return true
  }

  const searchTokens = extension?.searchTokens as
    | Array<{ value?: string; source?: string }>
    | undefined
  if (Array.isArray(searchTokens)) {
    for (const token of searchTokens) {
      if (
        (token.source === 'command' || token.source === 'keyword' || token.source === 'id') &&
        typeof token.value === 'string' &&
        token.value.trim().toLowerCase() === target
      ) {
        return true
      }
    }
  }

  return false
}

function hasSendModePluginFeatureActivation(activations: IProviderActivate[] | null): boolean {
  return (
    activations?.some((activation) => {
      if (activation.id !== 'plugin-features') return false
      const meta = isRecord(activation.meta) ? activation.meta : null
      const feature = (
        isRecord(meta?.activationFeature)
          ? meta.activationFeature
          : isRecord(meta?.feature)
            ? meta.feature
            : null
      ) as {
        interaction?: { type?: string; sendMode?: boolean }
        meta?: { interaction?: { type?: string; sendMode?: boolean } }
      } | null
      const interaction = feature?.meta?.interaction || feature?.interaction
      if (!interaction) return false
      if (interaction.sendMode === false) return false
      return interaction.sendMode === true || interaction.type === 'widget'
    }) ?? false
  )
}

export interface UseSearchOptions {
  hasPreview?: Ref<boolean> | ComputedRef<boolean>
  hasDeclarativeOverlay?: Ref<boolean> | ComputedRef<boolean>
  widgetRowHeight?: Ref<number> | ComputedRef<number>
  hasWidgetFooter?: Ref<boolean> | ComputedRef<boolean>
  minWindowHeight?: Ref<number> | ComputedRef<number>
}

export function useSearch(
  boxOptions: IBoxOptions,
  clipboardOptions?: IClipboardOptions,
  searchOptions?: UseSearchOptions
): IUseSearch {
  const shouldLog = () =>
    appSetting.searchEngine?.logsEnabled || appSetting.diagnostics?.verboseLogs
  const logDebug = (...args: unknown[]) => {
    if (!shouldLog()) return
    devLog(...args)
  }

  const isDetachedDivisionMode = (): boolean =>
    isDivisionBoxMode() && Boolean(getSearchDivisionSync()?.isDetachedDivisionModeActive())

  const filterDetachedItems = (items: TuffItem[]): TuffItem[] => {
    if (!isDivisionBoxMode()) return items
    const mod = getSearchDivisionSync()
    return mod ? mod.filterDetachedDivisionItems(items) : items
  }

  const applyDetachedPayload = (payload: { item: TuffItem; query?: string }): void => {
    searchResults.value = [payload.item]
    searchResult.value = {
      items: [payload.item],
      query: { text: payload.query ?? '', inputs: [] },
      duration: 0,
      sources: []
    }
    currentSearchId.value = null
    activeActivations.value = null
    loading.value = false
    recommendationPending.value = false
    boxOptions.layout = undefined
    boxOptions.focus = 0
    window.dispatchEvent(new CustomEvent('corebox:layout-refresh'))
  }

  const searchVal = ref('')
  const select = ref(-1)

  const { items: boxItems, update: updateBoxItem } = useBoxItems()
  const searchResults = shallowRef<Array<TuffItem>>([])
  const MAX_RENDERED_RESULTS = 80

  const res = computed<Array<TuffItem>>(() => {
    const itemsMap = new Map<string, TuffItem>()

    boxItems.value.forEach((item) => {
      itemsMap.set(item.id, item)
    })

    searchResults.value.forEach((item) => {
      itemsMap.set(item.id, item)
    })

    const result = Array.from(itemsMap.values())
    const execMod = getSearchExecuteSync()
    if (execMod && activeActivations.value?.length) {
      const widgetFeature = execMod.findWidgetActivationFeature(activeActivations.value)
      if (widgetFeature && !execMod.hasPluginWidgetRenderItem(result)) {
        const fallback = execMod.createWidgetFallbackItem(widgetFeature, searchVal.value)
        if (fallback) {
          result.unshift(fallback)
        }
      }
    }

    return filterDetachedItems(result).slice(0, MAX_RENDERED_RESULTS)
  })

  provideDuplicateFileFolderLabels(res)

  watch(boxItems, (items) => {
    const execMod = getSearchExecuteSync()
    if (execMod && activeActivations.value?.length) {
      activeActivations.value = execMod.refreshActiveWidgetFeature(activeActivations.value, [
        ...items
      ])
    }
  })

  const searchResult = shallowRef<TuffSearchResult | null>(null)
  const contextActionRequest = shallowRef<CoreBoxContextActionsOpenRequest | null>(null)
  const loading = ref(false)
  const hasFreshResults = ref(false)
  const awaitingFirstResults = computed(() => loading.value && !hasFreshResults.value)
  const searchSettling = computed(() => loading.value && hasFreshResults.value)
  const searchError = ref(false)
  const recommendationPending = ref(false)
  const activeActivations = ref<IProviderActivate[] | null>(null)
  const currentSearchId = ref<string | null>(null)
  const transport = useTuffTransport()

  const unregUsageChanged = transport.on(CoreBoxEvents.item.usageChanged, (payload) => {
    if (!payload?.usageStats || !Number.isFinite(payload.usageStats.executeCount)) return
    const updateItem = (item: TuffItem): TuffItem => {
      const sourceId = item.meta?._originalSourceId ?? item.source.id
      const itemId = item.meta?._originalItemId ?? item.id
      if (sourceId !== payload.sourceId || itemId !== payload.itemId) return item
      const recommendation = item.meta?.recommendation
      const lastExecutedAt = Date.parse(payload.usageStats.lastExecuted ?? '')
      return {
        ...item,
        meta: {
          ...item.meta,
          usageStats: payload.usageStats,
          ...(recommendation && {
            recommendation: {
              ...recommendation,
              evidence: {
                ...recommendation.evidence,
                executeCount: payload.usageStats.executeCount,
                ...(Number.isFinite(lastExecutedAt) && { lastExecutedAt })
              }
            }
          })
        }
      }
    }
    setSearchResults(searchResults.value.map(updateItem))
    for (const item of boxItems.value) {
      const updated = updateItem(item)
      if (updated !== item) updateBoxItem(item.id, { meta: updated.meta })
    }
  })

  const SEARCH_DEBOUNCE_MS = 16
  const INPUT_CHANGE_DEBOUNCE_MS = 25
  const inputTransport = createCoreBoxInputTransport(transport, INPUT_CHANGE_DEBOUNCE_MS)

  const MIN_SLOTS_PER_SOURCE = 6
  const MAX_INCOMING_BATCH_ITEMS = 200

  function limitRenderedItems(items: TuffItem[]): TuffItem[] {
    return items.length > MAX_RENDERED_RESULTS ? items.slice(0, MAX_RENDERED_RESULTS) : items
  }

  function limitIncomingBatchItems(items: TuffItem[]): TuffItem[] {
    return items.length > MAX_INCOMING_BATCH_ITEMS
      ? items.slice(0, MAX_INCOMING_BATCH_ITEMS)
      : items
  }

  function getSourceId(item: TuffItem): string {
    return item.source?.id ?? ''
  }

  function applyRenderedItemQuota(
    rankedItems: TuffItem[],
    keepItemId: string | null = null
  ): TuffItem[] {
    if (rankedItems.length <= MAX_RENDERED_RESULTS) return rankedItems

    const selectedIds = new Set<string>()
    for (let index = 0; index < MAX_RENDERED_RESULTS; index++) {
      selectedIds.add(rankedItems[index].id)
    }

    const sourceTotals = new Map<string, number>()
    const sourceSelected = new Map<string, number>()
    for (const item of rankedItems) {
      const sourceId = getSourceId(item)
      sourceTotals.set(sourceId, (sourceTotals.get(sourceId) ?? 0) + 1)
      if (selectedIds.has(item.id)) {
        sourceSelected.set(sourceId, (sourceSelected.get(sourceId) ?? 0) + 1)
      }
    }

    let evictCursor = MAX_RENDERED_RESULTS - 1
    const evictLowestSpareSlot = (): boolean => {
      while (evictCursor >= 0) {
        const candidate = rankedItems[evictCursor]
        evictCursor -= 1
        if (!candidate || !selectedIds.has(candidate.id)) continue
        if (candidate.scoring?.pinned === true || candidate.id === keepItemId) continue
        const sourceId = getSourceId(candidate)
        const selected = sourceSelected.get(sourceId) ?? 0
        if (selected <= Math.min(MIN_SLOTS_PER_SOURCE, sourceTotals.get(sourceId) ?? 0)) continue
        selectedIds.delete(candidate.id)
        sourceSelected.set(sourceId, selected - 1)
        return true
      }
      return false
    }

    for (const [sourceId, total] of sourceTotals) {
      let deficit = Math.min(MIN_SLOTS_PER_SOURCE, total) - (sourceSelected.get(sourceId) ?? 0)
      if (deficit <= 0) continue

      for (const item of rankedItems) {
        if (deficit <= 0) break
        if (getSourceId(item) !== sourceId || selectedIds.has(item.id)) continue
        if (!evictLowestSpareSlot()) break
        selectedIds.add(item.id)
        sourceSelected.set(sourceId, (sourceSelected.get(sourceId) ?? 0) + 1)
        deficit -= 1
      }
    }

    return rankedItems.filter((item) => selectedIds.has(item.id))
  }

  function replaceSearchResults(items: TuffItem[]): void {
    searchResults.value = applyRenderedItemQuota(filterDetachedItems(items))
  }

  function rankArrivals(items: TuffItem[]): TuffItem[] {
    if (items.length <= 1) return items

    let alreadyOrdered = true
    let prevPinned = items[0].scoring?.pinned === true
    let prevScore = typeof items[0].scoring?.final === 'number' ? items[0].scoring.final : 0
    if (Number.isNaN(prevScore)) {
      alreadyOrdered = false
    } else {
      for (let index = 1; index < items.length; index += 1) {
        const item = items[index]
        const pinned = item.scoring?.pinned === true
        const score = typeof item.scoring?.final === 'number' ? item.scoring.final : 0
        if (
          Number.isNaN(score) ||
          (!prevPinned && pinned) ||
          (prevPinned === pinned && score > prevScore)
        ) {
          alreadyOrdered = false
          break
        }
        prevPinned = pinned
        prevScore = score
      }
    }

    if (alreadyOrdered) return items

    return items
      .map((item, index) => ({
        item,
        index,
        pinned: item.scoring?.pinned === true,
        score: typeof item.scoring?.final === 'number' ? item.scoring.final : 0
      }))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        if (b.score !== a.score) return b.score - a.score
        return a.index - b.index
      })
      .map((entry) => entry.item)
  }

  function mergeRenderedItems(
    current: TuffItem[],
    incoming: TuffItem[],
    keepItemId: string | null = null
  ): TuffItem[] {
    const renderedIndexById = new Map<string, number>()
    const appPaths = new Set<string>()
    const renderedFileIndexByPath = new Map<string, number>()
    const normalizePathKey = (p?: string | null) =>
      p ? p.trim().replace(/\\/g, '/').toLowerCase() : ''

    current.forEach((item, index) => {
      renderedIndexById.set(item.id, index)
      if (item.kind === 'app' && item.meta?.app?.path) {
        appPaths.add(normalizePathKey(item.meta.app.path))
      } else if (item.kind === 'file') {
        const filePathKey = normalizePathKey(item.meta?.file?.path || item.id)
        if (filePathKey && !renderedFileIndexByPath.has(filePathKey)) {
          renderedFileIndexByPath.set(filePathKey, index)
        }
      }
    })

    const merged = [...current]
    const arrivals: TuffItem[] = []
    const arrivalIndexById = new Map<string, number>()
    for (const item of incoming) {
      const appPath = item.kind === 'app' ? item.meta?.app?.path : null
      const normalizedAppPath = appPath ? normalizePathKey(appPath) : ''
      if (normalizedAppPath) appPaths.add(normalizedAppPath)
      if (item.kind === 'file') {
        const filePath = normalizePathKey(item.meta?.file?.path || item.id)
        if (filePath.endsWith('.app') && appPaths.has(filePath)) {
          continue
        }
      }
      if (item.kind === 'app' && normalizedAppPath && !renderedIndexById.has(item.id)) {
        const existingFileIndex = renderedFileIndexByPath.get(normalizedAppPath)
        if (existingFileIndex !== undefined) {
          const previous = merged[existingFileIndex]
          merged[existingFileIndex] = item
          renderedFileIndexByPath.delete(normalizedAppPath)
          if (previous) renderedIndexById.delete(previous.id)
          renderedIndexById.set(item.id, existingFileIndex)
          continue
        }
      }
      const renderedIndex = renderedIndexById.get(item.id)
      if (renderedIndex !== undefined) {
        merged[renderedIndex] = item
        continue
      }
      const arrivalIndex = arrivalIndexById.get(item.id)
      if (arrivalIndex !== undefined) {
        arrivals[arrivalIndex] = item
        continue
      }
      arrivalIndexById.set(item.id, arrivals.length)
      arrivals.push(item)
    }
    if (arrivals.length === 0) return applyRenderedItemQuota(merged, keepItemId)

    const ranked = rankArrivals(arrivals)
    const firstUnpinned = ranked.findIndex((item) => item.scoring?.pinned !== true)
    const pinnedArrivals = firstUnpinned === -1 ? ranked : ranked.slice(0, firstUnpinned)
    const unpinnedArrivals = firstUnpinned === -1 ? [] : ranked.slice(firstUnpinned)
    if (pinnedArrivals.length > 0) {
      let pinnedEnd = 0
      while (pinnedEnd < merged.length && merged[pinnedEnd].scoring?.pinned === true) {
        pinnedEnd += 1
      }
      merged.splice(pinnedEnd, 0, ...pinnedArrivals)
    }
    for (const item of unpinnedArrivals) {
      const score = item.scoring?.final
      if (
        !keepItemId &&
        item.scoring?.match_details?.type === 'semantic' &&
        typeof score === 'number' &&
        Number.isFinite(score) &&
        score > 0
      ) {
        let insertAt = 0
        for (let index = merged.length - 1; index >= 0; index -= 1) {
          const existing = merged[index]
          const existingScore = existing.scoring?.final
          if (
            existing.scoring?.pinned === true ||
            score <= (typeof existingScore === 'number' ? existingScore : 0)
          ) {
            insertAt = index + 1
            break
          }
        }
        if (insertAt < merged.length) {
          merged.splice(insertAt, 0, item)
          continue
        }
      }
      merged.push(item)
    }

    return applyRenderedItemQuota(merged, keepItemId)
  }

  function restoreFocusedItem(itemId: string | null): void {
    if (boxOptions.focus < 0 || !itemId) return
    const nextIndex = res.value.findIndex((item) => item.id === itemId)
    if (nextIndex >= 0) {
      boxOptions.focus = nextIndex
      return
    }
    boxOptions.focus = res.value.length > 0 ? 0 : -1
  }

  let searchSequence = 0
  let searchDisposed = false
  let activeSearchStreamController: StreamController | null = null
  let activeSearchAbortController: AbortController | null = null
  let cancelPendingSearchSnapshot: (() => void) | null = null
  const searchStreamSupersededError = new Error('Search stream superseded')
  let recommendationTimeoutId: ReturnType<typeof setTimeout> | null = null
  let recommendationTimeoutSequence: number | null = null
  let inFlightQuery: { key: string; sequence: number } | null = null
  let lastQueryKey = ''
  let lastQueryAt = 0
  let oneShotQueryContext: TuffContext | undefined
  let programmaticQueryValue: string | null = null
  let indexRefreshController: SearchIndexRefreshController | null = null
  let renderedTextQuery: { key: string; items: TuffItem[] } | null = null
  let pendingRefreshReconcile: RefreshReconcile | null = null

  const DUPLICATE_QUERY_WINDOW_MS = 200
  const REFRESH_RECONCILE_TIMEOUT_MS = 3_500

  function toActivations(
    state: ActivationState | IProviderActivate[] | null | undefined
  ): IProviderActivate[] | null {
    if (!state) return null
    if (Array.isArray(state)) {
      return state.length > 0 ? state : null
    }
    const ids = state?.activeProviders
    if (!ids || ids.length === 0) {
      return null
    }
    const result: IProviderActivate[] = []
    for (const id of ids) {
      if (typeof id !== 'string' || id.length === 0) continue
      if (id.startsWith('plugin-features:')) {
        const pluginName = id.substring('plugin-features:'.length)
        result.push({
          id: 'plugin-features',
          meta: pluginName ? { pluginName } : undefined
        })
      } else {
        result.push({ id })
      }
    }
    return result.length > 0 ? result : null
  }

  function buildStringSignature(value?: string | null): string {
    if (!value) return '0'
    const length = value.length
    const head = value.charCodeAt(0)
    const tail = value.charCodeAt(length - 1)
    return `${length}:${head}:${tail}`
  }

  function getActivationKey(activation: IProviderActivate): string {
    if (activation.id === 'plugin-features' && activation.meta?.pluginName) {
      return `${activation.id}:${activation.meta.pluginName}`
    }
    return activation.id
  }

  function buildInputsKey(inputs: TuffQueryInput[]): string {
    if (inputs.length === 0) return ''
    return inputs
      .map((input) => {
        const contentSig = buildStringSignature(input.content)
        const rawSig = buildStringSignature(input.rawContent)
        const meta = input.metadata as { clipboardId?: unknown } | undefined
        const clipboardId = typeof meta?.clipboardId === 'number' ? meta.clipboardId : ''
        const metaSig = clipboardId ? `:cb:${clipboardId}` : ''
        return `${input.type}:${contentSig}:${rawSig}${metaSig}`
      })
      .join('|')
  }

  function buildQueryKey(
    text: string,
    inputs: TuffQueryInput[],
    activations: IProviderActivate[] | null
  ): string {
    const activationKey = activations?.length
      ? activations.map(getActivationKey).sort().join('|')
      : ''
    const inputsKey = buildInputsKey(inputs)
    const contextSessionId = contextActionRequest.value?.context.sessionId ?? ''
    return `${text}::${activationKey}::${inputsKey}::${contextSessionId}`
  }

  function hasPluginFeatureActivation(activations: IProviderActivate[] | null): boolean {
    return activations?.some((activation) => activation.id === 'plugin-features') ?? false
  }

  function buildCurrentQuery(
    text: string,
    inputs: TuffQueryInput[],
    context?: TuffContext
  ): TuffQuery {
    const request = contextActionRequest.value
    const ctxMod = getContextActionsSync()
    if (!request || !ctxMod) return createTuffQuery(text, inputs, context)

    const contextQuery = ctxMod.toContextActionQuery(request)
    return {
      ...contextQuery,
      text,
      inputs: inputs.length === 1 ? [inputs[0]] : contextQuery.inputs,
      context: {
        ...(context ?? {}),
        ...contextQuery.context
      }
    }
  }

  function hasPendingAttachmentInput(): boolean {
    return Boolean(
      clipboardOptions?.last ||
      clipboardOptions?.pendingAutoFillItem ||
      (boxOptions.mode === BoxMode.FILE && (boxOptions.file?.paths?.length ?? 0) > 0)
    )
  }

  function buildQueryInputsSync(options?: {
    queryText?: string
    allowPendingTextClipboard?: boolean
    includeClipboardImage?: boolean
  }): TuffQueryInput[] {
    const contextRequest = contextActionRequest.value
    const ctxMod = getContextActionsSync()
    if (contextRequest && ctxMod) {
      return [...ctxMod.toContextActionQuery(contextRequest).inputs]
    }

    const queryText = options?.queryText ?? searchVal.value
    const clipMod = getClipboardInputsSync()
    const inputs =
      hasPendingAttachmentInput() && clipMod
        ? clipMod.buildClipboardQueryInputs({
            clipboardItem: clipboardOptions?.last,
            pendingTextClipboardItem: clipboardOptions?.pendingAutoFillItem,
            queryText,
            allowPendingTextClipboard: options?.allowPendingTextClipboard ?? false,
            includeClipboardImage:
              options?.includeClipboardImage ??
              Boolean(
                clipboardOptions?.last?.type === 'image' ||
                !queryText.trim() ||
                hasPluginFeatureActivation(activeActivations.value)
              ),
            filePaths: boxOptions.file?.paths,
            useFileMode: boxOptions.mode === BoxMode.FILE
          })
        : []

    if (hasWindow()) {
      window.__coreboxQueryInputDebug = {
        builtAt: new Date().toISOString(),
        queryTextLength: queryText.length,
        clipboardLastType: clipboardOptions?.last?.type ?? null,
        pendingTextClipboardType: clipboardOptions?.pendingAutoFillItem?.type ?? null,
        filePathCount: boxOptions.file?.paths?.length ?? 0,
        useFileMode: boxOptions.mode === BoxMode.FILE,
        inputTypes: inputs.map((input) => input.type),
        inputCount: inputs.length,
        hasImageInput: inputs.some((input) => input.type === TuffInputType.Image),
        hasTextInput: inputs.some(
          (input) => input.type === TuffInputType.Text || input.type === TuffInputType.Html
        ),
        hasFileInput: inputs.some((input) => input.type === TuffInputType.Files)
      }
    }
    return inputs
  }

  async function ensureBuildQueryInputs(options?: {
    queryText?: string
    allowPendingTextClipboard?: boolean
    includeClipboardImage?: boolean
  }): Promise<TuffQueryInput[]> {
    if (contextActionRequest.value && !getContextActionsSync()) {
      await loadContextActions()
    } else if (hasPendingAttachmentInput() && !getClipboardInputsSync()) {
      await loadClipboardInputs()
    }
    return buildQueryInputsSync(options)
  }

  function cancelActiveSearchStream(): void {
    activeSearchAbortController?.abort()
    activeSearchAbortController = null
    activeSearchStreamController?.cancel()
    activeSearchStreamController = null
    cancelPendingSearchSnapshot?.()
    cancelPendingSearchSnapshot = null
    discardRefreshReconcile()
  }

  function clearRecommendationTimeout(sequence?: number): void {
    if (sequence !== undefined && recommendationTimeoutSequence !== sequence) return
    clearTimeout(recommendationTimeoutId ?? undefined)
    recommendationTimeoutId = null
    recommendationTimeoutSequence = null
  }

  function cancelPendingSearch(): void {
    cancelActiveSearchStream()
    ++searchSequence
    clearRecommendationTimeout()
    inFlightQuery = null
    loading.value = false
    recommendationPending.value = false
  }

  function beginSearchSequence(inputs: TuffQueryInput[], options: ExecuteSearchOptions): number {
    cancelActiveSearchStream()
    const currentSequence = ++searchSequence
    clearRecommendationTimeout()
    recommendationPending.value = false
    searchError.value = false

    logDebug('[useSearch] executeSearch start:', {
      sequence: currentSequence,
      text: searchVal.value,
      inputs: inputs.length,
      activations: activeActivations.value?.length || 0,
      force: options.force === true
    })

    return currentSequence
  }

  function markInFlightQuery(queryKey: string, sequence: number): void {
    inFlightQuery = { key: queryKey, sequence }
  }

  function clearInFlightQuery(queryKey: string, sequence: number): void {
    if (inFlightQuery?.key === queryKey && inFlightQuery.sequence === sequence) {
      inFlightQuery = null
    }
  }

  function shouldSkipDuplicateQuery(
    queryKey: string,
    inputs: TuffQueryInput[],
    force: boolean
  ): boolean {
    if (force) return false

    const now = Date.now()
    if (inFlightQuery?.key === queryKey) {
      logDebug('[useSearch] Skipping duplicate in-flight query:', {
        text: searchVal.value,
        inputs: inputs.length
      })
      return true
    }

    if (queryKey === lastQueryKey && now - lastQueryAt < DUPLICATE_QUERY_WINDOW_MS) {
      logDebug('[useSearch] Skipping duplicate query (window):', {
        text: searchVal.value,
        inputs: inputs.length
      })
      return true
    }

    lastQueryKey = queryKey
    lastQueryAt = now
    return false
  }

  const resetSearchState = (): void => {
    cancelActiveSearchStream()
    searchResults.value = []
    searchResult.value = null
    currentSearchId.value = null
    activeActivations.value = null
    boxOptions.layout = undefined
    loading.value = false
    searchError.value = false
    recommendationPending.value = false
    window.dispatchEvent(new CustomEvent('corebox:layout-refresh'))
  }

  const broadcastDivisionBoxInput = (query: TuffQuery): void => {
    const plainQuery = clonePlainIpcValue(query)
    inputTransport.broadcast({
      input: plainQuery.text,
      query: plainQuery,
      source: 'renderer'
    })

    if (windowState.divisionBox?.sessionId) {
      void loadSearchDivision().then((mod) => {
        mod.broadcastDivisionBoxQuery(transport, searchVal.value, plainQuery)
      })
    }
  }

  function setSearchResults(items: TuffItem[]): void {
    if (renderedTextQuery?.items === searchResults.value) renderedTextQuery.items = items
    searchResults.value = items
    if (items.length > 0 && searchVal.value) {
      checkAndTriggerCommandPrefix(searchVal.value)
    }
  }

  function isRenderedTextQuery(queryKey: string): boolean {
    return renderedTextQuery?.key === queryKey && renderedTextQuery.items === searchResults.value
  }

  function discardRefreshReconcile(): void {
    if (!pendingRefreshReconcile) return
    clearTimeout(pendingRefreshReconcile.timer)
    pendingRefreshReconcile = null
  }

  function settleRefreshReconcile(): void {
    const reconcile = pendingRefreshReconcile
    if (!reconcile) return
    discardRefreshReconcile()
    if (renderedTextQuery?.items !== searchResults.value) return

    const focusedItemId = boxOptions.focus > 0 ? (res.value[boxOptions.focus]?.id ?? null) : null
    const current = searchResults.value
    const next = mergeRenderedItems(
      current.filter((item) => reconcile.deliveredIds.has(item.id)),
      reconcile.items,
      focusedItemId
    )
    if (next.length === current.length && next.every((item, index) => item === current[index])) {
      return
    }
    setSearchResults(next)
    restoreFocusedItem(focusedItemId)
  }

  function applySearchSnapshot(
    initialResult: TuffSearchResult,
    options: ExecuteSearchOptions,
    selectedItemId: string | null,
    queryKey: string
  ): void {
    const sameQuery = isRenderedTextQuery(queryKey)
    const focusedItemId = boxOptions.focus > 0 ? (res.value[boxOptions.focus]?.id ?? null) : null
    if (initialResult.sessionId) currentSearchId.value = initialResult.sessionId
    const snapshotItems = filterDetachedItems(initialResult.items)
    const filteredItems = applyRenderedItemQuota(snapshotItems)
    searchResult.value = isDetachedDivisionMode()
      ? { ...initialResult, items: filteredItems }
      : initialResult

    activeActivations.value = initialResult.activate?.length ? initialResult.activate : null

    if (sameQuery) {
      discardRefreshReconcile()
      setSearchResults(mergeRenderedItems(searchResults.value, filteredItems, focusedItemId))
      restoreFocusedItem(focusedItemId)
      pendingRefreshReconcile = {
        items: filteredItems,
        deliveredIds: new Set(snapshotItems.map((item) => item.id)),
        timer: setTimeout(settleRefreshReconcile, REFRESH_RECONCILE_TIMEOUT_MS)
      }
    } else {
      searchResults.value = filteredItems
      if (options.preserveSelection) {
        const preservedIndex = selectedItemId
          ? res.value.findIndex((item) => item.id === selectedItemId)
          : -1
        boxOptions.focus = preservedIndex >= 0 ? preservedIndex : res.value.length > 0 ? 0 : -1
      }
    }
    renderedTextQuery = { key: queryKey, items: searchResults.value }
    hasFreshResults.value = searchResults.value.length > 0
    logDebug('[useSearch] searchResults updated:', searchResults.value.length, 'items')

    boxOptions.layout = undefined
    nextTick(() => {
      window.dispatchEvent(new CustomEvent('corebox:layout-refresh'))
    })
  }

  const applyRecommendationResult = (
    initialResult: TuffSearchResult,
    options?: ExecuteSearchOptions,
    selectedItemId: string | null = null
  ): void => {
    const targetSelectedId = options?.preserveSelection
      ? boxOptions.focus > 0
        ? (res.value[boxOptions.focus]?.id ?? selectedItemId)
        : null
      : null
    const { items: filteredItems, layout } = alignItemsToSections(
      limitRenderedItems(filterDetachedItems(initialResult.items)),
      initialResult.containerLayout
    )
    if (initialResult.sessionId) currentSearchId.value = initialResult.sessionId
    searchResult.value = isDetachedDivisionMode()
      ? { ...initialResult, items: filteredItems }
      : initialResult
    searchResults.value = filteredItems
    hasFreshResults.value = searchResults.value.length > 0
    if (filteredItems.length > 0 && searchVal.value) {
      checkAndTriggerCommandPrefix(searchVal.value)
    }
    boxOptions.layout = layout

    if (options?.preserveSelection) {
      const preservedIndex = targetSelectedId
        ? res.value.findIndex((item) => item.id === targetSelectedId)
        : -1
      boxOptions.focus = preservedIndex >= 0 ? preservedIndex : res.value.length > 0 ? 0 : -1
    }

    activeActivations.value = initialResult.activate?.length ? initialResult.activate : null

    nextTick(() => {
      window.dispatchEvent(new CustomEvent('corebox:layout-refresh'))
    })
  }

  async function requestSearchSnapshot(
    query: TuffQuery,
    currentSequence: number,
    applySnapshot: (result: TuffSearchResult) => void,
    preferredItemId: string | null = null
  ): Promise<TuffSearchResult> {
    let snapshotSettled = false
    let streamEnded = false
    let pendingPreferredItemId = preferredItemId
    let preferredFallbackItemId: string | null = null
    let resolveSnapshot!: (result: TuffSearchResult) => void
    let rejectSnapshot!: (error: unknown) => void
    const snapshotPromise = new Promise<TuffSearchResult>((resolve, reject) => {
      resolveSnapshot = resolve
      rejectSnapshot = reject
    })
    const abortController = new AbortController()
    activeSearchAbortController = abortController
    const rejectBeforeSnapshot = (error: unknown): void => {
      if (snapshotSettled) return
      snapshotSettled = true
      rejectSnapshot(error)
    }
    const supersede = (): void => {
      rejectBeforeSnapshot(searchStreamSupersededError)
      abortController.abort()
    }
    cancelPendingSearchSnapshot = supersede

    let controller: StreamController | null = null
    const finishStream = (): void => {
      streamEnded = true
      if (activeSearchStreamController === controller) {
        activeSearchStreamController = null
      }
      if (activeSearchAbortController === abortController) {
        activeSearchAbortController = null
      }
    }
    const failStream = (error: unknown): void => {
      if (streamEnded) return
      finishStream()
      if (currentSequence !== searchSequence || abortController.signal.aborted) {
        rejectBeforeSnapshot(searchStreamSupersededError)
        return
      }
      if (!snapshotSettled) {
        rejectBeforeSnapshot(error)
        return
      }
      discardRefreshReconcile()
      loading.value = false
      recommendationPending.value = false
      searchError.value = true
      devLog('Search stream failed:', error)
    }

    try {
      void transport
        .stream(
          CoreBoxEvents.search.session,
          {
            query: clonePlainIpcValue(query),
            activations: clonePlainIpcValue(activeActivations.value),
            surface: isDetachedDivisionMode() ? 'division-box' : 'core-box'
          },
          {
            signal: abortController.signal,
            onData: (chunk: CoreBoxSearchSessionChunk) => {
              if (
                streamEnded ||
                currentSequence !== searchSequence ||
                abortController.signal.aborted
              )
                return

              switch (chunk.type) {
                case 'session':
                  currentSearchId.value = chunk.sessionId
                  return
                case 'snapshot':
                  if (currentSearchId.value !== chunk.sessionId) {
                    rejectBeforeSnapshot(
                      new Error('Search snapshot arrived before session identity')
                    )
                    abortController.abort()
                    return
                  }
                  if (!snapshotSettled) {
                    try {
                      applySnapshot(chunk.result)
                      if (pendingPreferredItemId) {
                        if (res.value.some((item) => item.id === pendingPreferredItemId)) {
                          pendingPreferredItemId = null
                        } else {
                          preferredFallbackItemId = res.value[boxOptions.focus]?.id ?? null
                        }
                      }
                      snapshotSettled = true
                      cancelPendingSearchSnapshot = null
                      resolveSnapshot(chunk.result)
                    } catch (error) {
                      rejectBeforeSnapshot(error)
                      abortController.abort()
                    }
                  }
                  return
                case 'update': {
                  if (currentSearchId.value !== chunk.sessionId) return
                  const items = limitIncomingBatchItems(filterDetachedItems(chunk.items))
                  if (items.length === 0) return
                  const focusedItemId =
                    boxOptions.focus > 0 ? (res.value[boxOptions.focus]?.id ?? null) : null
                  if (
                    pendingPreferredItemId &&
                    preferredFallbackItemId &&
                    focusedItemId &&
                    focusedItemId !== preferredFallbackItemId
                  ) {
                    pendingPreferredItemId = null
                  }
                  setSearchResults(mergeRenderedItems(searchResults.value, items, focusedItemId))
                  hasFreshResults.value = searchResults.value.length > 0
                  if (pendingRefreshReconcile) {
                    pendingRefreshReconcile.items = mergeRenderedItems(
                      pendingRefreshReconcile.items,
                      items
                    )
                    for (const item of items) pendingRefreshReconcile.deliveredIds.add(item.id)
                  }
                  if (
                    pendingPreferredItemId &&
                    res.value.some((item) => item.id === pendingPreferredItemId)
                  ) {
                    restoreFocusedItem(pendingPreferredItemId)
                    pendingPreferredItemId = null
                    preferredFallbackItemId = null
                  } else {
                    restoreFocusedItem(focusedItemId)
                    if (pendingPreferredItemId) {
                      preferredFallbackItemId = res.value[boxOptions.focus]?.id ?? null
                    }
                  }
                  const execMod = getSearchExecuteSync()
                  if (execMod && activeActivations.value?.length) {
                    activeActivations.value = execMod.refreshActiveWidgetFeature(
                      activeActivations.value,
                      items
                    )
                  }
                  return
                }
                case 'no-results':
                  if (currentSearchId.value === chunk.sessionId && chunk.shouldShrink) {
                    applyNoResults()
                  }
                  return
                case 'complete':
                  if (currentSearchId.value === chunk.sessionId) {
                    applySearchEnd({
                      searchId: chunk.sessionId,
                      cancelled: chunk.cancelled,
                      activate: chunk.activate,
                      sources: chunk.sources
                    })
                  }
              }
            },
            onError: failStream,
            onEnd: () => {
              if (streamEnded) return
              finishStream()
              if (currentSequence !== searchSequence || abortController.signal.aborted) return
              if (!snapshotSettled) {
                rejectBeforeSnapshot(new Error('Search stream ended before its snapshot'))
                return
              }
              loading.value = false
              recommendationPending.value = false
            }
          }
        )
        .then((nextController) => {
          controller = nextController
          if (currentSequence !== searchSequence || abortController.signal.aborted) {
            controller.cancel()
          } else if (!streamEnded) {
            activeSearchStreamController = controller
          }
        }, failStream)
    } catch (error) {
      failStream(error)
    }

    try {
      return await snapshotPromise
    } finally {
      if (cancelPendingSearchSnapshot === supersede) {
        cancelPendingSearchSnapshot = null
      }
    }
  }

  async function executeSearch(options: ExecuteSearchOptions = {}): Promise<void> {
    if (searchDisposed) return
    if (options.force) searchError.value = false
    if (
      options.refreshClipboard !== false &&
      options.force === true &&
      !contextActionRequest.value &&
      clipboardOptions
    ) {
      const mod = getSearchExecuteSync() ?? (await loadSearchExecute())
      await mod.refreshClipboardBeforeInputBuild(
        clipboardOptions,
        Boolean(contextActionRequest.value)
      )
    }
    if (searchDisposed) return
    if (isDivisionBoxMode() && !getSearchDivisionSync()) {
      await loadSearchDivision()
    }
    if (searchDisposed) return
    const inputs =
      (contextActionRequest.value && !getContextActionsSync()) ||
      (hasPendingAttachmentInput() && !getClipboardInputsSync())
        ? await ensureBuildQueryInputs()
        : buildQueryInputsSync()
    if (searchDisposed) return
    const queryContext = oneShotQueryContext
    const queryKey = buildQueryKey(searchVal.value, inputs, activeActivations.value)
    let selectedItemId =
      options.preserveSelection && boxOptions.focus > 0
        ? (res.value[boxOptions.focus]?.id ?? null)
        : null

    if (isDivisionBoxMode() && !isDetachedDivisionMode()) {
      beginSearchSequence(inputs, options)
      const query = buildCurrentQuery(searchVal.value, inputs, queryContext)
      broadcastDivisionBoxInput(query)
      return
    }

    if (activeActivations.value?.some((activation) => activation.hideResults === true)) {
      beginSearchSequence(inputs, options)
      loading.value = false
      const query = buildCurrentQuery(searchVal.value, inputs, queryContext)
      inputTransport.broadcast({
        input: query.text,
        query: clonePlainIpcValue(query),
        source: 'renderer'
      })
      return
    }

    if (!searchVal.value && !activeActivations.value?.length) {
      const hasInputs = inputs.length > 0

      if (!hasInputs && appSetting.recommendation?.enabled === false) {
        beginSearchSequence(inputs, options)
        boxOptions.focus = 0
        resetSearchState()
        return
      }

      if (shouldSkipDuplicateQuery(queryKey, inputs, options.force === true)) {
        return
      }

      const currentSequence = beginSearchSequence(inputs, options)
      if (!options.preserveSelection) {
        boxOptions.focus = 0
      }
      currentSearchId.value = null
      loading.value = true
      hasFreshResults.value = false
      recommendationPending.value = true

      const RECOMMENDATION_TIMEOUT_MS = 400
      recommendationTimeoutSequence = currentSequence
      recommendationTimeoutId = setTimeout(() => {
        if (recommendationTimeoutSequence !== currentSequence) return
        if (recommendationPending.value) {
          if (options.preserveSelection) {
            selectedItemId = boxOptions.focus > 0 ? (res.value[boxOptions.focus]?.id ?? null) : null
          }
          searchResults.value = []
          searchResult.value = null
          boxOptions.layout = undefined
          recommendationPending.value = false
          window.dispatchEvent(new CustomEvent('corebox:layout-refresh'))
        }
        recommendationTimeoutId = null
        recommendationTimeoutSequence = null
      }, RECOMMENDATION_TIMEOUT_MS)

      try {
        markInFlightQuery(queryKey, currentSequence)
        const query = buildCurrentQuery('', inputs, queryContext)
        inputTransport.broadcast({
          input: query.text,
          query: clonePlainIpcValue(query),
          source: 'renderer'
        })

        logDebug('[useSearch] Sending recommendation query:', {
          text: query.text,
          inputs: inputs.length
        })

        const requestStartedAt = performance.now()
        const initialResult = await requestSearchSnapshot(query, currentSequence, (result) => {
          applyRecommendationResult(result, options, selectedItemId)
          loading.value = false
          recommendationPending.value = false
        })
        logDebug('[useSearch] Recommendation stream snapshot duration:', {
          ms: Math.round(performance.now() - requestStartedAt),
          sessionId: initialResult?.sessionId
        })
        clearRecommendationTimeout(currentSequence)
        clearInFlightQuery(queryKey, currentSequence)

        if (currentSequence !== searchSequence) {
          logDebug('[useSearch] Discarding stale recommendation result', {
            sessionId: initialResult?.sessionId,
            sequence: currentSequence,
            latest: searchSequence
          })
          return
        }

        logDebug('[useSearch] Recommendation result accepted:', {
          sessionId: initialResult?.sessionId,
          itemCount: initialResult?.items?.length || 0
        })
      } catch (error) {
        clearRecommendationTimeout(currentSequence)
        clearInFlightQuery(queryKey, currentSequence)
        if (error === searchStreamSupersededError || currentSequence !== searchSequence) return
        devLog('Recommendation search failed:', error)
        resetSearchState()
        searchError.value = true
      }
      return
    }

    if (!searchVal.value) {
      beginSearchSequence(inputs, options)
      const query = buildCurrentQuery('', inputs, queryContext)

      inputTransport.broadcast({
        input: query.text,
        query: clonePlainIpcValue(query),
        source: 'renderer'
      })

      return
    }

    if (shouldSkipDuplicateQuery(queryKey, inputs, options.force === true)) {
      return
    }

    const currentSequence = beginSearchSequence(inputs, options)
    if (!options.preserveSelection) {
      boxOptions.focus = 0
    }
    loading.value = true
    hasFreshResults.value = isRenderedTextQuery(queryKey) && searchResults.value.length > 0

    try {
      markInFlightQuery(queryKey, currentSequence)
      const query = buildCurrentQuery(searchVal.value, inputs, queryContext)

      logDebug('[useSearch] Sending search query:', {
        text: query.text,
        inputs: inputs.length
      })

      inputTransport.broadcast({
        input: query.text,
        query: clonePlainIpcValue(query),
        source: 'renderer'
      })

      const requestStartedAt = performance.now()
      const initialResult = await requestSearchSnapshot(
        query,
        currentSequence,
        (result) => {
          applySearchSnapshot(result, options, selectedItemId, queryKey)
        },
        selectedItemId
      )
      logDebug('[useSearch] Search stream snapshot duration:', {
        ms: Math.round(performance.now() - requestStartedAt),
        sessionId: initialResult?.sessionId
      })
      clearInFlightQuery(queryKey, currentSequence)

      logDebug('[useSearch] Search result received:', {
        sessionId: initialResult.sessionId,
        itemCount: initialResult.items?.length || 0,
        hasActivate: !!initialResult.activate,
        activateLength: initialResult.activate?.length || 0,
        query: query.text
      })

      if (currentSequence !== searchSequence) {
        logDebug('[useSearch] Discarding stale search result (sequence mismatch)', {
          sessionId: initialResult.sessionId,
          sequence: currentSequence,
          latest: searchSequence
        })
        return
      }
    } catch (error) {
      clearInFlightQuery(queryKey, currentSequence)
      if (error === searchStreamSupersededError || currentSequence !== searchSequence) return
      devLog('Search initiation failed:', error)
      searchResults.value = []
      searchResult.value = null
      currentSearchId.value = null
      boxOptions.layout = undefined
      loading.value = false
      searchError.value = true
    }
  }

  const debouncedSearch = useDebounceFn(executeSearch, SEARCH_DEBOUNCE_MS)

  async function handleSearch(): Promise<void> {
    debouncedSearch()
  }

  async function handleSearchImmediate(options: ExecuteSearchOptions = {}): Promise<void> {
    const cancelable = debouncedSearch as unknown as { cancel?: () => void }
    cancelable.cancel?.()
    await executeSearch(options)
  }

  const buildExecuteContext = () => ({
    transport,
    boxOptions,
    clipboardOptions,
    searchVal,
    select,
    searchResults,
    searchResult,
    activeItem,
    activeActivations,
    loading,
    hasFreshResults,
    searchError,
    currentSearchId,
    hasContextActionRequest: () => Boolean(contextActionRequest.value),
    clearContextActionRequest: () => {
      contextActionRequest.value = null
    },
    hasDeclarativeOverlay: searchOptions?.hasDeclarativeOverlay,
    cancelForExecute: () => {
      const cancelableDebounced = debouncedSearch as unknown as { cancel?: () => void }
      cancelableDebounced.cancel?.()
      cancelActiveSearchStream()
      searchError.value = false
      searchSequence += 1
      currentSearchId.value = null
    },
    consumeOneShotQueryContext: () => {
      const ctx = oneShotQueryContext
      oneShotQueryContext = undefined
      return ctx
    },
    ensureBuildQueryInputs,
    toActivations,
    hasPluginFeatureActivation,
    handleSearch
  })

  async function handleExecute(item?: TuffItem, options?: { clearQuery?: boolean }): Promise<void> {
    const mod = getSearchExecuteSync() ?? (await loadSearchExecute())
    await mod.executeCoreBoxItem(buildExecuteContext(), item, options)
  }

  async function deactivateProvider(providerId?: string): Promise<boolean> {
    const mod = getSearchExecuteSync() ?? (await loadSearchExecute())
    return mod.deactivateCoreBoxProvider(buildExecuteContext(), providerId)
  }

  async function deactivateAllProviders(): Promise<void> {
    const mod = getSearchExecuteSync() ?? (await loadSearchExecute())
    await mod.deactivateAllCoreBoxProviders(buildExecuteContext())
  }

  async function handleExit(): Promise<void> {
    const mod = getSearchExecuteSync() ?? (await loadSearchExecute())
    await mod.exitCoreBox(buildExecuteContext())
  }

  useResize({
    results: res,
    activeActivations,
    loading,
    recommendationPending,
    hasPreview: searchOptions?.hasPreview,
    hasDeclarativeOverlay: searchOptions?.hasDeclarativeOverlay,
    widgetRowHeight: searchOptions?.widgetRowHeight,
    hasWidgetFooter: searchOptions?.hasWidgetFooter,
    minWindowHeight: searchOptions?.minWindowHeight
  })

  watch(
    () => res.value.length,
    () => {
      if (res.value.length > 0 && boxOptions.focus === -1) {
        boxOptions.focus = 0
      }
    }
  )

  watch(searchVal, (newSearchVal) => {
    if (contextActionRequest.value && newSearchVal.trim()) {
      contextActionRequest.value = null
      activeActivations.value =
        activeActivations.value?.filter(
          (activation) => activation.id !== CONTEXT_ACTIONS_PROVIDER_ID
        ) ?? null
      void transport
        .send(CoreBoxEvents.provider.deactivate, {
          id: CONTEXT_ACTIONS_PROVIDER_ID
        })
        .catch(() => {})
    }

    if (boxOptions.mode === BoxMode.INPUT || boxOptions.mode === BoxMode.COMMAND) {
      boxOptions.mode = newSearchVal.startsWith('/') ? BoxMode.COMMAND : BoxMode.INPUT
    }
  })

  function checkAndTriggerCommandPrefix(val: string): boolean {
    if (activeActivations.value && activeActivations.value.length > 0) return false
    if (boxOptions.mode === BoxMode.FEATURE) return false

    const match = val.match(/^([a-zA-Z0-9_\u4e00-\u9fa5]+)\s+(.*)$/)
    if (!match) return false

    const prefix = match[1]
    const rest = match[2]

    const candidateItems = searchResults.value.length > 0 ? searchResults.value : res.value
    const matchedItem = candidateItems.find((item) => itemMatchesCommandPrefix(item, prefix))
    if (!matchedItem) return false

    programmaticQueryValue = rest
    searchVal.value = rest
    void handleExecute(matchedItem)
    return true
  }

  watch(searchVal, (val) => {
    indexRefreshController?.reset()
    if (programmaticQueryValue !== null) {
      const shouldSkipReactiveSearch = val === programmaticQueryValue
      programmaticQueryValue = null
      if (shouldSkipReactiveSearch) return
    }
    oneShotQueryContext = undefined
    if (checkAndTriggerCommandPrefix(val)) {
      return
    }
    if (hasSendModePluginFeatureActivation(activeActivations.value)) {
      const cancelable = debouncedSearch as unknown as { cancel?: () => void }
      cancelable.cancel?.()
      if (!val) {
        void handleSearchImmediate()
      }
      return
    }

    if (!val) {
      const cancelable = debouncedSearch as unknown as { cancel?: () => void }
      cancelable.cancel?.()
      const emptyKey = buildQueryKey('', buildQueryInputsSync(), activeActivations.value)
      if (inFlightQuery && inFlightQuery.key !== emptyKey) {
        cancelActiveSearchStream()
      }
      void handleSearchImmediate()
      return
    }
    const nextKey = buildQueryKey(val, buildQueryInputsSync(), activeActivations.value)
    if (inFlightQuery && inFlightQuery.key !== nextKey) {
      cancelActiveSearchStream()
    }
    handleSearch()
  })

  const activeItem = computed(() => res.value[boxOptions.focus])

  const unregContextActionsOpen = transport.on(
    CoreBoxEvents.contextActions.open,
    async (payload) => {
      const mod = await loadContextActions()
      const request = mod.normalizeCoreBoxContextActionsOpenRequest(payload)
      if (!request) return

      await transport.send(CoreBoxEvents.provider.deactivateAll).catch(() => null)
      contextActionRequest.value = request
      activeActivations.value = null
      searchVal.value = ''
      searchResults.value = []
      searchResult.value = null
      boxOptions.mode = BoxMode.INPUT
      boxOptions.data = {}
      boxOptions.focus = 0

      await handleSearchImmediate({ force: true })
      window.dispatchEvent(new CustomEvent(CoreBoxEvents.input.focus.toEventName()))
    }
  )

  const unregSetQuery = transport.on(CoreBoxEvents.input.setQuery, ({ value, context }) => {
    contextActionRequest.value = null
    void transport
      .send(CoreBoxEvents.provider.deactivate, { id: CONTEXT_ACTIONS_PROVIDER_ID })
      .catch(() => {})
    const nextValue = typeof value === 'string' ? value : ''
    programmaticQueryValue = nextValue
    oneShotQueryContext = context
    searchVal.value = nextValue
    void handleSearchImmediate({ force: true })
    window.dispatchEvent(new CustomEvent(CoreBoxEvents.input.focus.toEventName()))
  })

  let coreBoxShownHandler: (() => void) | null = null

  onMounted(() => {
    const mountIndexRefresh = (mod: typeof import('./useSearchIndexRefresh')) => {
      if (searchDisposed) return
      indexRefreshController = mod.createSearchIndexRefreshController({
        transport,
        searchVal,
        activeActivations,
        loading,
        hasInFlightQuery: () => inFlightQuery !== null,
        hasPluginFeatureActivation,
        triggerRefresh: () =>
          handleSearchImmediate({
            force: true,
            preserveSelection: true,
            refreshClipboard: false
          })
      })
      indexRefreshController.start()
    }
    const syncRefreshMod = getSearchIndexRefreshSync()
    if (syncRefreshMod) {
      mountIndexRefresh(syncRefreshMod)
    } else {
      void loadSearchIndexRefresh()
        .then(mountIndexRefresh)
        .catch(() => {})
    }

    const mountSearchSequence = searchSequence
    void transport
      .send(CoreBoxEvents.provider.getActivated)
      .then((providers) => {
        if (searchDisposed) return
        if (searchSequence !== mountSearchSequence) return
        if (activeActivations.value && activeActivations.value.length > 0) return
        activeActivations.value = toActivations(providers as ActivationState | IProviderActivate[])
      })
      .catch(() => {})

    const divisionSessionId = windowState.divisionBox?.sessionId
    if (isDivisionBoxMode() && divisionSessionId) {
      void loadSearchDivision().then(async (mod) => {
        if (searchDisposed) return
        if (mod.isDetachedDivisionModeActive()) {
          const loaded = await mod.hydrateDetachedDivisionPayload(
            transport,
            divisionSessionId,
            applyDetachedPayload
          )
          if (loaded || searchDisposed) return
          const fallbackQuery = mod.getDetachedDivisionConfig()?.query
          if (fallbackQuery) {
            searchVal.value = fallbackQuery
            return
          }
          void handleSearchImmediate()
        } else {
          handleSearch()
        }
      })
    } else {
      handleSearch()
    }

    if (!isDivisionBoxMode()) {
      coreBoxShownHandler = () => {
        indexRefreshController?.reset()
        if (
          !hasPluginFeatureActivation(activeActivations.value) &&
          (searchVal.value || !activeActivations.value?.length)
        ) {
          handleSearchImmediate({ force: true })
        }
      }
      window.addEventListener('corebox:shown', coreBoxShownHandler)
    }

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!searchDisposed) void loadSearchExecute().catch(() => {})
      })
    }
  })

  onBeforeUnmount(() => {
    searchDisposed = true
    const cancelable = debouncedSearch as unknown as { cancel?: () => void }
    cancelable.cancel?.()
    cancelActiveSearchStream()
    indexRefreshController?.stop()
    indexRefreshController = null
    unregUsageChanged()
    unregContextActionsOpen()
    unregSetQuery()
    unregItemClear()

    if (coreBoxShownHandler) {
      window.removeEventListener('corebox:shown', coreBoxShownHandler)
      coreBoxShownHandler = null
    }

    window.__coreboxQueryInputDebug = undefined
    clearRecommendationTimeout()
  })

  function applySearchEnd(data: SearchEndData): void {
    if (data.cancelled) {
      resetSearchState()
      activeActivations.value = null
      return
    }

    settleRefreshReconcile()
    const execMod = getSearchExecuteSync()
    const nextActivationState = execMod
      ? execMod.mergePluginFeatureActivationState(data.activate || null, activeActivations.value)
      : data.activate || null
    if (searchResult.value) {
      searchResult.value = {
        ...searchResult.value,
        activate: nextActivationState ?? undefined,
        sources: data.sources ?? []
      }
    }
    activeActivations.value = nextActivationState
    loading.value = false
    recommendationPending.value = false
  }

  const unregItemClear = transport.on(CoreBoxEvents.item.clear, () => {
    resetSearchState()
  })

  function applyNoResults(): void {
    if (searchVal.value || activeActivations.value?.length) return

    recommendationPending.value = false
    loading.value = false

    const activeWidgetRowHeight = searchOptions?.widgetRowHeight?.value ?? 0
    if (res.value.length === 0 && activeWidgetRowHeight <= 0) {
      transport.send(CoreBoxEvents.ui.expand, { mode: 'collapse' }).catch(() => {})
      return
    }

    window.dispatchEvent(new CustomEvent('corebox:layout-refresh'))
  }

  return {
    searchVal,
    select,
    res,
    loading,
    awaitingFirstResults,
    searchSettling,
    searchError,
    recommendationPending,
    activeItem,
    activeActivations,
    replaceSearchResults,
    cancelPendingSearch,
    handleExecute,
    handleExit,
    handleSearchImmediate,
    deactivateProvider,
    deactivateAllProviders
  }
}
