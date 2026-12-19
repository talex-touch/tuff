<!--
  LauncherWidgetGallery Component

  Live 12-column slot preview bar + widget catalog grid for CoreBox Launcher Widgets.
  Consumes the Unified Launcher Widgets SDK (`createLauncherWidgetsSdk` + pure 12-col layout helpers).
-->
<script setup lang="ts" name="LauncherWidgetGallery">
import type {
  CoreBoxWidgetsSetting,
  LauncherWidgetAvailability,
  LauncherWidgetCardConfig,
  LauncherWidgetCatalogItem,
  LauncherWidgetCategory,
  LauncherWidgetDensityTier,
  LauncherWidgetLocalConfig,
  LauncherWidgetResizeDelta,
  LauncherWidgetSpan,
  LauncherWidgetWeatherCityOption,
  LauncherWidgetWeatherLocation
} from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  LauncherWidgetsSdk,
  LauncherWidgetUpdateLayoutRequest
} from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxCard } from '@talex-touch/tuffex/card'
import { TxDropdownItem, TxDropdownMenu } from '@talex-touch/tuffex/dropdown-menu'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxSelect, TxSelectItem } from '@talex-touch/tuffex/select'
import { TxRowSkeleton, TxSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import {
  BUILTIN_LAUNCHER_WIDGET_CATALOG_SPECS,
  BUILTIN_LAUNCHER_WIDGET_TYPES,
  canResizeWidgetCard,
  getDensityTierForSpan,
  getLayoutReasonMessageKey,
  LAUNCHER_WIDGET_MAX_CARDS,
  LAUNCHER_WIDGET_TOTAL_COLUMNS,
  normalizeCoreBoxWidgetsSetting,
  normalizeFlightNumber,
  normalizeWidgetLayout
} from '@talex-touch/utils/core-box/launcher-widgets'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { createLauncherWidgetsSdk } from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import SettingChip from '~/components/settings/SettingChip.vue'
import SettingRow from '~/components/settings/SettingRow.vue'
import { useRendererPlatform } from '~/modules/platform/renderer-platform'
import { appSetting } from '~/modules/storage/app-storage'
import { createRendererLogger } from '~/utils/renderer-log'

interface WorldClockCityConfig {
  id: string
  city: string
  timeZone: string
}

type ConfigurableWidgetType = 'world-clocks' | 'weather' | 'flight-tracker'
type WeatherUnitPreference = 'celsius' | 'fahrenheit'

interface WidgetPresetCardSpec {
  readonly widgetType: string
  readonly span: LauncherWidgetSpan
}

interface WidgetPresetTemplate {
  readonly id: 'daily-focus' | 'developer-monitor' | 'ai-workspace' | 'travel-media'
  readonly icon: string
  readonly titleKey: string
  readonly descKey: string
  readonly cards: readonly WidgetPresetCardSpec[]
}

const PRESET_TEMPLATES: readonly WidgetPresetTemplate[] = [
  {
    id: 'daily-focus',
    icon: 'i-ri-focus-3-line',
    titleKey: 'corebox.widgets.gallery.presets.dailyFocus.title',
    descKey: 'corebox.widgets.gallery.presets.dailyFocus.desc',
    cards: [
      { widgetType: 'quick-ops-sessions', span: 4 },
      { widgetType: 'agenda', span: 4 },
      { widgetType: 'floating-notes', span: 4 }
    ]
  },
  {
    id: 'developer-monitor',
    icon: 'i-ri-terminal-box-line',
    titleKey: 'corebox.widgets.gallery.presets.developerMonitor.title',
    descKey: 'corebox.widgets.gallery.presets.developerMonitor.desc',
    cards: [
      { widgetType: 'cpu-usage', span: 3 },
      { widgetType: 'memory-usage', span: 3 },
      { widgetType: 'network-speed', span: 3 },
      { widgetType: 'world-clocks', span: 3 }
    ]
  },
  {
    id: 'ai-workspace',
    icon: 'i-ri-sparkling-2-line',
    titleKey: 'corebox.widgets.gallery.presets.aiWorkspace.title',
    descKey: 'corebox.widgets.gallery.presets.aiWorkspace.desc',
    cards: [
      { widgetType: 'ai-sessions', span: 4 },
      { widgetType: 'ai-usage', span: 4 },
      { widgetType: 'floating-notes', span: 4 }
    ]
  },
  {
    id: 'travel-media',
    icon: 'i-ri-compass-3-line',
    titleKey: 'corebox.widgets.gallery.presets.travelMedia.title',
    descKey: 'corebox.widgets.gallery.presets.travelMedia.desc',
    cards: [
      { widgetType: 'flight-tracker', span: 6 },
      { widgetType: 'now-playing', span: 3 },
      { widgetType: 'weather', span: 3 }
    ]
  }
] as const

const MAX_WORLD_CLOCK_CITIES = 12

const WORLD_CLOCK_PRESETS: readonly WorldClockCityConfig[] = [
  { id: 'Asia/Tokyo', city: 'Tokyo', timeZone: 'Asia/Tokyo' },
  { id: 'Europe/London', city: 'London', timeZone: 'Europe/London' },
  { id: 'America/New_York', city: 'New York', timeZone: 'America/New_York' },
  { id: 'Asia/Shanghai', city: 'Shanghai', timeZone: 'Asia/Shanghai' },
  { id: 'America/Los_Angeles', city: 'San Francisco', timeZone: 'America/Los_Angeles' },
  { id: 'Asia/Singapore', city: 'Singapore', timeZone: 'Asia/Singapore' },
  { id: 'Australia/Sydney', city: 'Sydney', timeZone: 'Australia/Sydney' },
  { id: 'Europe/Berlin', city: 'Berlin', timeZone: 'Europe/Berlin' },
  { id: 'Europe/Paris', city: 'Paris', timeZone: 'Europe/Paris' },
  { id: 'Asia/Dubai', city: 'Dubai', timeZone: 'Asia/Dubai' },
  { id: 'Asia/Seoul', city: 'Seoul', timeZone: 'Asia/Seoul' },
  { id: 'UTC', city: 'UTC', timeZone: 'UTC' }
] as const

const DEFAULT_WORLD_CLOCK_CITIES: readonly WorldClockCityConfig[] = [
  WORLD_CLOCK_PRESETS[0]!,
  WORLD_CLOCK_PRESETS[1]!,
  WORLD_CLOCK_PRESETS[2]!
]

type CategoryFilter = 'all' | LauncherWidgetCategory

const CATEGORY_FILTER_OPTIONS: readonly { value: CategoryFilter; labelKey: string }[] = [
  { value: 'all', labelKey: 'corebox.widgets.gallery.categories.all' },
  { value: 'time', labelKey: 'corebox.widgets.gallery.categories.time' },
  { value: 'system', labelKey: 'corebox.widgets.gallery.categories.system' },
  { value: 'productivity', labelKey: 'corebox.widgets.gallery.categories.productivity' },
  { value: 'ai', labelKey: 'corebox.widgets.gallery.categories.ai' },
  { value: 'media', labelKey: 'corebox.widgets.gallery.categories.media' },
  { value: 'network', labelKey: 'corebox.widgets.gallery.categories.network' }
] as const

const TIER_LABEL_KEYS: Readonly<Record<LauncherWidgetDensityTier, string>> = {
  compact: 'corebox.widgets.gallery.tier.compact',
  medium: 'corebox.widgets.gallery.tier.medium',
  wide: 'corebox.widgets.gallery.tier.wide',
  hero: 'corebox.widgets.gallery.tier.hero',
  full: 'corebox.widgets.gallery.tier.full'
}

// Static literal map inside SFC so UnoCSS extracts every built-in widget icon glyph at build time.
const BUILTIN_WIDGET_ICONS: Readonly<Record<string, string>> = {
  'world-clocks': 'i-ri-global-line',
  'cpu-usage': 'i-ri-cpu-line',
  'memory-usage': 'i-ri-ram-line',
  'network-speed': 'i-ri-speed-up-line',
  'quick-ops-sessions': 'i-ri-timer-flash-line',
  'floating-notes': 'i-ri-sticky-note-line',
  'ai-sessions': 'i-ri-sparkling-2-line',
  'ai-usage': 'i-ri-pie-chart-2-line',
  agenda: 'i-ri-calendar-event-line',
  'now-playing': 'i-ri-music-2-line',
  weather: 'i-ri-sun-cloudy-line',
  'flight-tracker': 'i-ri-flight-takeoff-line'
}

const props = defineProps<{
  sdk?: LauncherWidgetsSdk
}>()

const { t, locale } = useI18n()
const { isMac, isWindows } = useRendererPlatform()
const galleryLog = createRendererLogger('LauncherWidgetGallery')

let cachedSdk: LauncherWidgetsSdk | null = null
function getWidgetsSdk(): LauncherWidgetsSdk {
  if (props.sdk) return props.sdk
  if (!cachedSdk) {
    cachedSdk = createLauncherWidgetsSdk(useTuffTransport())
  }
  return cachedSdk
}

function buildFallbackCatalog(): LauncherWidgetCatalogItem[] {
  const currentPlatform = isMac.value ? 'darwin' : isWindows.value ? 'win32' : 'linux'
  return BUILTIN_LAUNCHER_WIDGET_TYPES.map((widgetType) => {
    const spec = BUILTIN_LAUNCHER_WIDGET_CATALOG_SPECS[widgetType]
    const platformSupported = spec.platforms.includes(currentPlatform)
    const availability: LauncherWidgetAvailability = platformSupported ? 'available' : 'unsupported'
    const availabilityReasonKey =
      !platformSupported && widgetType === 'agenda'
        ? 'corebox.widgets.unavailable.agendaUnsupportedPlatform'
        : undefined

    return {
      widgetType: spec.widgetType,
      source: 'builtin',
      category: spec.category,
      titleKey: spec.titleKey,
      descriptionKey: spec.descriptionKey,
      icon: spec.icon,
      minSpan: spec.minSpan,
      defaultSpan: spec.defaultSpan,
      maxSpan: spec.maxSpan,
      allowedSpans: [...spec.allowedSpans],
      supportsPaging: spec.supportsPaging,
      supportsPrivacyMask: spec.supportsPrivacyMask,
      configurable: spec.configurable,
      availability,
      availabilityReasonKey,
      platforms: [...spec.platforms],
      refreshIntervalMs: spec.refreshIntervalMs,
      phase: spec.phase,
      previewBody: spec.previewBody
    }
  })
}

const catalog = ref<LauncherWidgetCatalogItem[]>(buildFallbackCatalog())
const loaded = ref(false)
const loadFailed = ref(false)
const busy = ref(false)
const selectedCategory = ref<CategoryFilter>('all')

const showSkeleton = useDeferredLoading(() => !loaded.value)

// Drag-and-drop reorder state for 12-col slot preview bar
const draggingCardId = ref<string | null>(null)
const draggingFromIndex = ref<number>(-1)
const dropTargetCardId = ref<string | null>(null)

// Active inline configurator state (World Clocks / Weather / Flight Tracker)
const configuringCardId = ref<string | null>(null)
const configuringCardType = ref<ConfigurableWidgetType | null>(null)

// Device-local non-sync config (Weather location & Flight number — host-only storage, never synced)
const localConfig = ref<LauncherWidgetLocalConfig>({ weather: null, flight: null })

// World Clocks configurator state
const draftCities = ref<WorldClockCityConfig[]>([])
const selectedPresetZone = ref<string>('')
const customCityLabel = ref('')
const customTimeZone = ref('')
const customCityError = ref<string | null>(null)

// Weather configurator state
const weatherSearchQuery = ref('')
const weatherSearchResults = ref<LauncherWidgetWeatherCityOption[]>([])
const weatherSearching = ref(false)
const weatherSearchEmpty = ref(false)
const weatherSearchError = ref<string | null>(null)
const weatherSaving = ref(false)
const weatherUnit = ref<WeatherUnitPreference>('celsius')

// Flight Tracker configurator state
const flightNumberInput = ref('')
const flightSaving = ref(false)
const flightError = ref<string | null>(null)

let unsubscribeLayoutChanged: (() => void) | null = null

const catalogByType = computed(() => {
  const map = new Map<string, LauncherWidgetCatalogItem>()
  for (const item of catalog.value) {
    map.set(item.widgetType, item)
  }
  return map
})

function toPlainJson(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value
  const type = typeof value
  if (type === 'string' || type === 'number' || type === 'boolean') return value
  if (Array.isArray(value)) {
    return value.map((item) => toPlainJson(item, depth + 1))
  }
  if (type === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = toPlainJson(entry, depth + 1)
    }
    return out
  }
  return undefined
}

const layout = computed<CoreBoxWidgetsSetting>(() =>
  normalizeCoreBoxWidgetsSetting(toPlainJson(appSetting.coreBox?.widgets), catalog.value)
)

const totalUsedCols = computed(() => layout.value.cards.reduce((sum, card) => sum + card.span, 0))

const isAtMaxCards = computed(() => layout.value.cards.length >= LAUNCHER_WIDGET_MAX_CARDS)

const filteredCatalog = computed(() => {
  if (selectedCategory.value === 'all') return catalog.value
  return catalog.value.filter((item) => item.category === selectedCategory.value)
})

const availablePresetOptions = computed(() => {
  const existing = new Set(draftCities.value.map((entry) => entry.timeZone))
  return WORLD_CLOCK_PRESETS.filter((preset) => !existing.has(preset.timeZone))
})

const normalizedFlightPreview = computed(() => normalizeFlightNumber(flightNumberInput.value))

const flightInputHasInvalidFormat = computed(
  () => flightNumberInput.value.trim().length > 0 && normalizedFlightPreview.value === null
)

function applyLayoutToAppSetting(nextLayout: CoreBoxWidgetsSetting): void {
  const normalized = normalizeCoreBoxWidgetsSetting(toPlainJson(nextLayout), catalog.value)
  if (!appSetting.coreBox || typeof appSetting.coreBox !== 'object') {
    appSetting.coreBox = {
      customPlaceholder: '',
      quickSelectAction: 'execute',
      widgets: normalized
    }
  } else {
    appSetting.coreBox.widgets = normalized
  }

  if (configuringCardId.value && configuringCardType.value) {
    const activeCard = normalized.cards.find(
      (card) => card.id === configuringCardId.value && card.widgetType === configuringCardType.value
    )
    if (!activeCard) {
      closeConfigurator()
    } else if (configuringCardType.value === 'weather') {
      weatherUnit.value = readWeatherUnitPreference(activeCard)
    }
  }
}

function getWidgetTitle(widgetType: string): string {
  const item = catalogByType.value.get(widgetType)
  if (item) {
    return item.title || t(item.titleKey)
  }
  return t('corebox.widgets.unknownWidget')
}

function getWidgetIcon(widgetType: string): string {
  return (
    catalogByType.value.get(widgetType)?.icon ||
    BUILTIN_WIDGET_ICONS[widgetType] ||
    'i-ri-apps-2-line'
  )
}

function isWidgetConfigurable(widgetType: string): widgetType is ConfigurableWidgetType {
  return (
    widgetType === 'world-clocks' || widgetType === 'weather' || widgetType === 'flight-tracker'
  )
}

function getActiveCardForType(widgetType: string): LauncherWidgetCardConfig | undefined {
  return layout.value.cards.find((card) => card.widgetType === widgetType)
}

function getAvailabilityBadge(item: LauncherWidgetCatalogItem): {
  tone: 'success' | 'warning' | 'neutral'
  label: string
} {
  if (item.availability === 'available') {
    return {
      tone: 'success',
      label: t('corebox.widgets.status.available')
    }
  }
  if (item.availability === 'degraded') {
    return {
      tone: 'warning',
      label: t('corebox.widgets.status.degraded')
    }
  }
  if (item.availabilityReasonKey === 'corebox.widgets.unavailable.comingSoon') {
    return {
      tone: 'neutral',
      label: t('corebox.widgets.status.comingSoon')
    }
  }
  return {
    tone: 'neutral',
    label: t('corebox.widgets.status.unsupported')
  }
}

function isCatalogItemAddable(item: LauncherWidgetCatalogItem): boolean {
  return item.availability === 'available' || item.availability === 'degraded'
}

function canWidenCard(cardId: string): boolean {
  return canResizeWidgetCard(layout.value.cards, cardId, 'widen', catalog.value).allowed
}

function canShrinkCard(cardId: string): boolean {
  return canResizeWidgetCard(layout.value.cards, cardId, 'shrink', catalog.value).allowed
}

function getTierLabel(span: number): string {
  return t(TIER_LABEL_KEYS[getDensityTierForSpan(span)])
}

async function refreshLocalConfig(syncFlightDraft = false): Promise<void> {
  try {
    const config = await getWidgetsSdk().getLocalConfig()
    if (config && typeof config === 'object') {
      localConfig.value = {
        weather: config.weather ?? null,
        flight: config.flight ?? null
      }
      if (syncFlightDraft && !flightNumberInput.value.trim() && config.flight?.flightNumber) {
        flightNumberInput.value = config.flight.flightNumber
      }
    }
  } catch (error) {
    galleryLog.warn('Failed to read local launcher widget config', error)
  }
}

async function refreshCatalog(): Promise<void> {
  try {
    const items = await getWidgetsSdk().listCatalog()
    if (Array.isArray(items) && items.length > 0) {
      catalog.value = items
    }
    loadFailed.value = false
  } catch (error) {
    loadFailed.value = true
    galleryLog.error('Failed to load launcher widget catalog', error)
  } finally {
    loaded.value = true
  }
}

async function mutateLayout(
  request: LauncherWidgetUpdateLayoutRequest,
  successToast?: string
): Promise<boolean> {
  if (busy.value) return false
  busy.value = true
  try {
    const result = await getWidgetsSdk().updateLayout(request)
    if (result?.layout) {
      applyLayoutToAppSetting(result.layout)
    }
    if (!result?.ok) {
      const msgKey =
        result?.messageKey ||
        (result?.reasonCode
          ? getLayoutReasonMessageKey(result.reasonCode)
          : 'corebox.widgets.gallery.saveFailedToast')
      toast.error(t(msgKey))
      return false
    }
    if (successToast) {
      toast.success(successToast)
    }
    return true
  } catch (error) {
    galleryLog.error('Failed to update launcher widget layout', error)
    toast.error(t('corebox.widgets.gallery.saveFailedToast'))
    return false
  } finally {
    busy.value = false
  }
}

async function handleToggleHidden(hidden: boolean): Promise<void> {
  await mutateLayout({ op: 'set-hidden', hidden })
}

async function handleToggleMaskTitles(maskTitles: boolean): Promise<void> {
  await mutateLayout({ op: 'set-mask-titles', maskTitles })
}

async function handleAddWidget(item: LauncherWidgetCatalogItem): Promise<void> {
  if (!isCatalogItemAddable(item)) return
  await mutateLayout(
    {
      op: 'add',
      widgetType: item.widgetType,
      source: item.source
    },
    t('corebox.widgets.gallery.addedToast', { name: getWidgetTitle(item.widgetType) })
  )
}

async function handleReplaceWidget(
  targetCardId: string,
  item: LauncherWidgetCatalogItem
): Promise<void> {
  if (!isCatalogItemAddable(item)) return
  await mutateLayout(
    {
      op: 'replace',
      targetCardId,
      widgetType: item.widgetType,
      source: item.source
    },
    t('corebox.widgets.gallery.replacedToast', { name: getWidgetTitle(item.widgetType) })
  )
}

async function handleRemoveCard(cardId: string): Promise<void> {
  const ok = await mutateLayout({ op: 'remove', cardId }, t('corebox.widgets.feedback.removed'))
  if (ok && configuringCardId.value === cardId) {
    closeConfigurator()
  }
}

async function handleResizeCard(cardId: string, delta: LauncherWidgetResizeDelta): Promise<void> {
  await mutateLayout({ op: 'resize', cardId, delta })
}

async function handleMoveCard(fromIndex: number, toIndex: number): Promise<void> {
  if (toIndex < 0 || toIndex >= layout.value.cards.length) return
  if (fromIndex < 0 || fromIndex >= layout.value.cards.length || fromIndex === toIndex) return
  const card = layout.value.cards[fromIndex]
  if (!card) return
  await mutateLayout({ op: 'reorder', cardId: card.id, fromIndex, toIndex })
}

// ==================== Preset Templates ====================

function resolvePresetCards(preset: WidgetPresetTemplate): LauncherWidgetCardConfig[] {
  const addable = preset.cards.filter((entry) => {
    const catalogItem = catalogByType.value.get(entry.widgetType)
    return catalogItem ? isCatalogItemAddable(catalogItem) : false
  })
  if (addable.length === 0) return []
  return normalizeWidgetLayout(
    addable.map((entry, idx) => ({
      id: `${preset.id}-${idx}`,
      source: 'builtin' as const,
      widgetType: entry.widgetType,
      span: entry.span
    })),
    catalog.value
  )
}

function isPresetActive(preset: WidgetPresetTemplate): boolean {
  const resolved = resolvePresetCards(preset)
  if (resolved.length === 0 || layout.value.cards.length !== resolved.length) return false
  return resolved.every((card, index) => layout.value.cards[index]?.widgetType === card.widgetType)
}

async function handleApplyPreset(preset: WidgetPresetTemplate): Promise<void> {
  if (busy.value) return
  const targetCards = resolvePresetCards(preset)
  if (targetCards.length === 0) return

  busy.value = true
  closeConfigurator()
  resetDragState()

  const existingSettingsByType = new Map<string, Record<string, unknown>>()
  for (const existing of layout.value.cards) {
    if (existing.settings && !existingSettingsByType.has(existing.widgetType)) {
      const plain = toPlainJson(existing.settings)
      if (plain && typeof plain === 'object' && !Array.isArray(plain)) {
        existingSettingsByType.set(existing.widgetType, plain as Record<string, unknown>)
      }
    }
  }

  try {
    const sdk = getWidgetsSdk()
    let latestLayout: CoreBoxWidgetsSetting = layout.value

    // Clear existing cards cleanly using host layout operations.
    const existingIds = latestLayout.cards.map((card) => card.id).reverse()
    for (const cardId of existingIds) {
      const removed = await sdk.updateLayout({ op: 'remove', cardId })
      if (removed?.layout) {
        latestLayout = removed.layout
        applyLayoutToAppSetting(latestLayout)
      }
      if (!removed?.ok) {
        toast.error(t('corebox.widgets.gallery.saveFailedToast'))
        return
      }
    }

    // Add preset cards in order with their normalized spans (preserving sync-safe card settings).
    for (const target of targetCards) {
      const preservedSettings = existingSettingsByType.get(target.widgetType)
      const added = await sdk.updateLayout({
        op: 'add',
        widgetType: target.widgetType,
        source: 'builtin',
        span: target.span,
        ...(preservedSettings ? { settings: preservedSettings } : {})
      })
      if (added?.layout) {
        latestLayout = added.layout
        applyLayoutToAppSetting(latestLayout)
      }
      if (!added?.ok) {
        const msgKey =
          added?.messageKey ||
          (added?.reasonCode
            ? getLayoutReasonMessageKey(added.reasonCode)
            : 'corebox.widgets.gallery.saveFailedToast')
        toast.error(t(msgKey))
        return
      }
    }

    // Converge spans to exact normalized preset distribution if sequential adds settled differently.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const mismatchIndex = targetCards.findIndex(
        (target, idx) => latestLayout.cards[idx] && latestLayout.cards[idx]!.span !== target.span
      )
      if (mismatchIndex === -1) break
      const currentCard = latestLayout.cards[mismatchIndex]!
      const targetSpan = targetCards[mismatchIndex]!.span
      const delta: LauncherWidgetResizeDelta = currentCard.span < targetSpan ? 'widen' : 'shrink'
      const resized = await sdk.updateLayout({
        op: 'resize',
        cardId: currentCard.id,
        delta
      })
      if (resized?.layout) {
        latestLayout = resized.layout
        applyLayoutToAppSetting(latestLayout)
      }
      if (!resized?.ok) break
    }

    toast.success(t('corebox.widgets.gallery.presets.appliedToast', { name: t(preset.titleKey) }))
  } catch (error) {
    galleryLog.error('Failed to apply launcher widget preset', error)
    toast.error(t('corebox.widgets.gallery.saveFailedToast'))
  } finally {
    busy.value = false
  }
}

// ==================== Drag-and-Drop Reorder ====================

function resetDragState(): void {
  draggingCardId.value = null
  draggingFromIndex.value = -1
  dropTargetCardId.value = null
}

function handleSlotDragStart(
  event: DragEvent,
  card: LauncherWidgetCardConfig,
  index: number
): void {
  if (busy.value || layout.value.cards.length <= 1) {
    event.preventDefault()
    return
  }
  const target = event.target as HTMLElement | null
  if (target?.closest('button')) {
    event.preventDefault()
    return
  }
  draggingCardId.value = card.id
  draggingFromIndex.value = index
  dropTargetCardId.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', card.id)
  }
}

function handleSlotDragOver(event: DragEvent, card: LauncherWidgetCardConfig): void {
  if (busy.value || layout.value.cards.length <= 1) return
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }
  if (draggingCardId.value === card.id) {
    dropTargetCardId.value = null
    return
  }
  dropTargetCardId.value = card.id
}

function handleSlotDragLeave(event: DragEvent, card: LauncherWidgetCardConfig): void {
  const currentTarget = event.currentTarget as HTMLElement | null
  const related = event.relatedTarget as Node | null
  if (currentTarget && related && currentTarget.contains(related)) {
    return
  }
  if (dropTargetCardId.value === card.id) {
    dropTargetCardId.value = null
  }
}

async function handleSlotDrop(
  event: DragEvent,
  targetCard: LauncherWidgetCardConfig,
  targetIndex: number
): Promise<void> {
  event.preventDefault()
  let fromIndex = draggingFromIndex.value
  if (fromIndex < 0) {
    const transferredId = event.dataTransfer?.getData('text/plain')?.trim()
    if (transferredId) {
      fromIndex = layout.value.cards.findIndex((item) => item.id === transferredId)
    }
  }
  const draggedId = draggingCardId.value
  resetDragState()
  if (busy.value || fromIndex < 0 || fromIndex === targetIndex) return
  if (draggedId && draggedId === targetCard.id) return
  await handleMoveCard(fromIndex, targetIndex)
}

// ==================== Widget Configurators ====================

function readWeatherUnitPreference(card: LauncherWidgetCardConfig): WeatherUnitPreference {
  const raw = card.settings?.unit
  return raw === 'fahrenheit' || raw === 'F' ? 'fahrenheit' : 'celsius'
}

function openWidgetConfigurator(card: LauncherWidgetCardConfig): void {
  if (!isWidgetConfigurable(card.widgetType)) return
  configuringCardId.value = card.id
  configuringCardType.value = card.widgetType

  if (card.widgetType === 'world-clocks') {
    draftCities.value = readWorldClockCities(card)
    selectedPresetZone.value = availablePresetOptions.value[0]?.timeZone ?? ''
    customCityLabel.value = ''
    customTimeZone.value = ''
    customCityError.value = null
    return
  }

  if (card.widgetType === 'weather') {
    weatherUnit.value = readWeatherUnitPreference(card)
    weatherSearchQuery.value = ''
    weatherSearchResults.value = []
    weatherSearchEmpty.value = false
    weatherSearchError.value = null
    void refreshLocalConfig()
    return
  }

  if (card.widgetType === 'flight-tracker') {
    flightError.value = null
    flightNumberInput.value = localConfig.value.flight?.flightNumber ?? ''
    void refreshLocalConfig(true)
  }
}

function closeConfigurator(): void {
  configuringCardId.value = null
  configuringCardType.value = null
  customCityError.value = null
  weatherSearchError.value = null
  weatherSearchResults.value = []
  weatherSearchEmpty.value = false
  flightError.value = null
}

// ==================== World Clocks Configurator ====================

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

function readWorldClockCities(card: LauncherWidgetCardConfig): WorldClockCityConfig[] {
  const raw = card.settings?.cities
  if (!Array.isArray(raw)) {
    return DEFAULT_WORLD_CLOCK_CITIES.map((entry) => ({ ...entry }))
  }

  const parsed: WorldClockCityConfig[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (parsed.length >= MAX_WORLD_CLOCK_CITIES) break
    if (typeof item === 'string') {
      const tz = item.trim()
      if (!tz || seen.has(tz) || !isValidTimeZone(tz)) continue
      const preset = WORLD_CLOCK_PRESETS.find((p) => p.timeZone === tz)
      seen.add(tz)
      parsed.push({
        id: tz,
        city: preset?.city ?? (tz.split('/').pop()?.replace(/_/g, ' ') || tz),
        timeZone: tz
      })
      continue
    }
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      const tz = typeof record.timeZone === 'string' ? record.timeZone.trim() : ''
      const cityName =
        typeof record.city === 'string'
          ? record.city.trim()
          : typeof record.label === 'string'
            ? record.label.trim()
            : ''
      if (!tz || seen.has(tz) || !isValidTimeZone(tz)) continue
      seen.add(tz)
      parsed.push({
        id: typeof record.id === 'string' && record.id.trim() ? record.id.trim() : tz,
        city: cityName || tz.split('/').pop()?.replace(/_/g, ' ') || tz,
        timeZone: tz
      })
    }
  }

  return parsed.length > 0 ? parsed : DEFAULT_WORLD_CLOCK_CITIES.map((entry) => ({ ...entry }))
}

function closeWorldClocksConfigurator(): void {
  closeConfigurator()
}

function handleAddPresetCity(): void {
  customCityError.value = null
  if (draftCities.value.length >= MAX_WORLD_CLOCK_CITIES) {
    customCityError.value = t('corebox.widgets.gallery.worldClocks.maxCitiesReached')
    return
  }
  const preset = WORLD_CLOCK_PRESETS.find((item) => item.timeZone === selectedPresetZone.value)
  if (!preset) return
  if (draftCities.value.some((entry) => entry.timeZone === preset.timeZone)) {
    customCityError.value = t('corebox.widgets.gallery.worldClocks.duplicateTimezone')
    return
  }
  draftCities.value = [...draftCities.value, { ...preset }]
  selectedPresetZone.value = availablePresetOptions.value[0]?.timeZone ?? ''
}

function handleAddCustomCity(): void {
  customCityError.value = null
  if (draftCities.value.length >= MAX_WORLD_CLOCK_CITIES) {
    customCityError.value = t('corebox.widgets.gallery.worldClocks.maxCitiesReached')
    return
  }
  const tz = customTimeZone.value.trim()
  if (!tz || !isValidTimeZone(tz)) {
    customCityError.value = t('corebox.widgets.gallery.worldClocks.invalidTimezone')
    return
  }
  if (draftCities.value.some((entry) => entry.timeZone === tz)) {
    customCityError.value = t('corebox.widgets.gallery.worldClocks.duplicateTimezone')
    return
  }
  const city = customCityLabel.value.trim() || tz.split('/').pop()?.replace(/_/g, ' ') || tz
  draftCities.value = [...draftCities.value, { id: tz, city, timeZone: tz }]
  customCityLabel.value = ''
  customTimeZone.value = ''
}

function handleMoveDraftCity(index: number, delta: -1 | 1): void {
  const nextIndex = index + delta
  if (nextIndex < 0 || nextIndex >= draftCities.value.length) return
  const next = [...draftCities.value]
  const [moved] = next.splice(index, 1)
  if (!moved) return
  next.splice(nextIndex, 0, moved)
  draftCities.value = next
}

function handleRemoveDraftCity(index: number): void {
  if (draftCities.value.length <= 1) return
  draftCities.value = draftCities.value.filter((_, idx) => idx !== index)
  customCityError.value = null
  if (!selectedPresetZone.value) {
    selectedPresetZone.value = availablePresetOptions.value[0]?.timeZone ?? ''
  }
}

async function handleSaveWorldClocks(): Promise<void> {
  const cardId = configuringCardId.value
  if (!cardId || draftCities.value.length === 0) return
  const citiesPayload = draftCities.value.map((entry) => ({
    id: entry.id,
    city: entry.city,
    timeZone: entry.timeZone
  }))
  const ok = await mutateLayout(
    {
      op: 'update-card-settings',
      cardId,
      settings: { cities: citiesPayload }
    },
    t('corebox.widgets.gallery.savedToast')
  )
  if (ok) {
    closeWorldClocksConfigurator()
  }
}

// ==================== Weather Configurator ====================

async function handleSearchWeatherCities(): Promise<void> {
  const query = weatherSearchQuery.value.trim()
  if (!query || weatherSearching.value) return
  weatherSearching.value = true
  weatherSearchError.value = null
  weatherSearchEmpty.value = false
  try {
    const response = await getWidgetsSdk().searchWeatherCities({
      query,
      limit: 6,
      locale: String(locale?.value || 'en-US')
    })
    if (!response?.ok) {
      weatherSearchResults.value = []
      weatherSearchError.value = t(
        response?.messageKey || 'corebox.widgets.gallery.weather.searchFailed'
      )
      return
    }
    const items = Array.isArray(response.items) ? response.items : []
    weatherSearchResults.value = items
    weatherSearchEmpty.value = items.length === 0
  } catch (error) {
    weatherSearchResults.value = []
    weatherSearchError.value = t('corebox.widgets.gallery.weather.searchFailed')
    galleryLog.warn('Failed to search weather cities', error)
  } finally {
    weatherSearching.value = false
  }
}

async function handleSelectWeatherCity(option: LauncherWidgetWeatherCityOption): Promise<void> {
  if (weatherSaving.value) return
  weatherSaving.value = true
  weatherSearchError.value = null
  const location: LauncherWidgetWeatherLocation = {
    city: option.city,
    ...(option.country ? { country: option.country } : {}),
    latitude: option.latitude,
    longitude: option.longitude,
    ...(option.timeZone ? { timeZone: option.timeZone } : {})
  }
  try {
    const response = await getWidgetsSdk().setLocalConfig({ weather: location })
    if (!response?.ok) {
      const msgKey = response?.messageKey || 'corebox.widgets.gallery.saveFailedToast'
      weatherSearchError.value = t(msgKey)
      toast.error(t(msgKey))
      return
    }
    localConfig.value = {
      weather: response.config?.weather ?? location,
      flight: response.config?.flight ?? localConfig.value.flight ?? null
    }
    weatherSearchResults.value = []
    weatherSearchEmpty.value = false
    weatherSearchQuery.value = ''
    toast.success(t('corebox.widgets.gallery.weather.selectedToast', { city: location.city }))
  } catch (error) {
    galleryLog.error('Failed to save device-local weather location', error)
    toast.error(t('corebox.widgets.gallery.saveFailedToast'))
  } finally {
    weatherSaving.value = false
  }
}

async function handleClearWeatherCity(): Promise<void> {
  if (weatherSaving.value || !localConfig.value.weather) return
  weatherSaving.value = true
  weatherSearchError.value = null
  try {
    const response = await getWidgetsSdk().setLocalConfig({ weather: null })
    if (!response?.ok) {
      toast.error(t(response?.messageKey || 'corebox.widgets.gallery.saveFailedToast'))
      return
    }
    localConfig.value = {
      weather: response.config?.weather ?? null,
      flight: response.config?.flight ?? localConfig.value.flight ?? null
    }
    toast.success(t('corebox.widgets.gallery.weather.clearedToast'))
  } catch (error) {
    galleryLog.error('Failed to clear device-local weather location', error)
    toast.error(t('corebox.widgets.gallery.saveFailedToast'))
  } finally {
    weatherSaving.value = false
  }
}

async function handleSelectWeatherUnit(unit: WeatherUnitPreference): Promise<void> {
  const cardId = configuringCardId.value
  if (!cardId || configuringCardType.value !== 'weather' || weatherUnit.value === unit) return
  const card = layout.value.cards.find((item) => item.id === cardId)
  const plainExisting = card?.settings ? toPlainJson(card.settings) : undefined
  const nextSettings: Record<string, unknown> = {
    ...(plainExisting && typeof plainExisting === 'object' && !Array.isArray(plainExisting)
      ? (plainExisting as Record<string, unknown>)
      : {}),
    unit
  }
  const ok = await mutateLayout(
    {
      op: 'update-card-settings',
      cardId,
      settings: nextSettings
    },
    t('corebox.widgets.gallery.weather.unitSavedToast')
  )
  if (ok) {
    weatherUnit.value = unit
  }
}

function formatWeatherOptionSubtitle(option: LauncherWidgetWeatherCityOption): string {
  const parts: string[] = []
  if (option.region) parts.push(option.region)
  if (option.country) parts.push(option.country)
  if (option.timeZone) parts.push(option.timeZone)
  return parts.join(' · ')
}

function formatWeatherLocationLabel(location: LauncherWidgetWeatherLocation): string {
  return location.country ? `${location.city}, ${location.country}` : location.city
}

// ==================== Flight Tracker Configurator ====================

async function handleSaveFlightConfig(): Promise<void> {
  if (flightSaving.value) return
  const normalized = normalizedFlightPreview.value
  if (!normalized) {
    flightError.value = t('corebox.widgets.gallery.flight.invalidFormatError')
    return
  }
  flightSaving.value = true
  flightError.value = null
  const existingFeedUrl = localConfig.value.flight?.feedUrl
  try {
    const response = await getWidgetsSdk().setLocalConfig({
      flight: {
        flightNumber: normalized,
        ...(existingFeedUrl ? { feedUrl: existingFeedUrl } : {})
      }
    })
    if (!response?.ok) {
      const msgKey = response?.messageKey || 'corebox.widgets.gallery.saveFailedToast'
      flightError.value = t(msgKey)
      toast.error(t(msgKey))
      return
    }
    localConfig.value = {
      weather: response.config?.weather ?? localConfig.value.weather ?? null,
      flight: response.config?.flight ?? { flightNumber: normalized }
    }
    flightNumberInput.value = localConfig.value.flight?.flightNumber ?? normalized
    toast.success(t('corebox.widgets.gallery.flight.savedToast', { flight: normalized }))
  } catch (error) {
    galleryLog.error('Failed to save device-local flight configuration', error)
    toast.error(t('corebox.widgets.gallery.saveFailedToast'))
  } finally {
    flightSaving.value = false
  }
}

async function handleClearFlightConfig(): Promise<void> {
  if (flightSaving.value || !localConfig.value.flight) return
  flightSaving.value = true
  flightError.value = null
  try {
    const response = await getWidgetsSdk().setLocalConfig({ flight: null })
    if (!response?.ok) {
      toast.error(t(response?.messageKey || 'corebox.widgets.gallery.saveFailedToast'))
      return
    }
    localConfig.value = {
      weather: response.config?.weather ?? localConfig.value.weather ?? null,
      flight: response.config?.flight ?? null
    }
    flightNumberInput.value = ''
    toast.success(t('corebox.widgets.gallery.flight.clearedToast'))
  } catch (error) {
    galleryLog.error('Failed to clear device-local flight configuration', error)
    toast.error(t('corebox.widgets.gallery.saveFailedToast'))
  } finally {
    flightSaving.value = false
  }
}

onMounted(() => {
  unsubscribeLayoutChanged = getWidgetsSdk().onLayoutChanged((payload) => {
    if (payload?.layout) {
      applyLayoutToAppSetting(payload.layout)
    }
  })
  void refreshCatalog()
  void refreshLocalConfig()
})

onBeforeUnmount(() => {
  unsubscribeLayoutChanged?.()
  unsubscribeLayoutChanged = null
})
</script>

<template>
  <div class="LauncherWidgetGallery" data-testid="launcher-widget-gallery">
    <div v-if="showSkeleton" class="LauncherWidgetGallery-Skeleton" aria-hidden="true">
      <div class="LauncherWidgetGallery-Panel">
        <TxRowSkeleton :rows="2" description trailing />
      </div>
      <div class="LauncherWidgetGallery-Panel LauncherWidgetGallery-SkeletonBar">
        <TxSkeleton width="35%" :height="16" :radius="6" />
        <div class="LauncherWidgetGallery-SkeletonSlots">
          <TxSkeleton width="100%" :height="76" :radius="10" />
          <TxSkeleton width="100%" :height="76" :radius="10" />
          <TxSkeleton width="100%" :height="76" :radius="10" />
        </div>
      </div>
    </div>

    <div v-else class="LauncherWidgetGallery-Stack">
      <!-- Load failure notice (non-blocking, falls back to built-in catalog metadata) -->
      <div v-if="loadFailed" class="LauncherWidgetGallery-Panel" data-testid="widget-gallery-error">
        <SettingRow
          :title="t('corebox.widgets.gallery.loadFailedTitle')"
          :description="t('corebox.widgets.gallery.loadFailedDesc')"
        >
          <template #trailing>
            <TxButton size="sm" variant="secondary" :disabled="busy" @click="refreshCatalog">
              {{ t('corebox.widgets.gallery.retry') }}
            </TxButton>
          </template>
        </SettingRow>
      </div>

      <!-- Row preferences: Hide row (preserve layout) & Privacy mask -->
      <div class="LauncherWidgetGallery-Panel">
        <SettingRow
          :title="t('corebox.widgets.gallery.hideRowTitle')"
          :description="t('corebox.widgets.gallery.hideRowDesc')"
        >
          <template #trailing>
            <TxSwitch
              data-testid="widget-gallery-hide-row-switch"
              :model-value="layout.hidden"
              :disabled="busy"
              :aria-label="t('corebox.widgets.gallery.hideRowTitle')"
              @update:model-value="(val) => handleToggleHidden(Boolean(val))"
            />
          </template>
        </SettingRow>

        <SettingRow
          :title="t('corebox.widgets.gallery.maskTitlesTitle')"
          :description="t('corebox.widgets.gallery.maskTitlesDesc')"
        >
          <template #trailing>
            <TxSwitch
              data-testid="widget-gallery-mask-titles-switch"
              :model-value="layout.maskTitles"
              :disabled="busy"
              :aria-label="t('corebox.widgets.gallery.maskTitlesTitle')"
              @update:model-value="(val) => handleToggleMaskTitles(Boolean(val))"
            />
          </template>
        </SettingRow>
      </div>

      <!-- Live 12-column slot preview bar -->
      <div class="LauncherWidgetGallery-Panel LauncherWidgetGallery-PreviewSection">
        <div class="LauncherWidgetGallery-SectionHead">
          <div class="LauncherWidgetGallery-SectionMeta">
            <h3>{{ t('corebox.widgets.gallery.previewTitle') }}</h3>
            <p v-if="layout.hidden" role="status" aria-live="polite">
              {{ t('corebox.widgets.gallery.previewHiddenNotice') }}
            </p>
            <p v-else-if="layout.cards.length > 1">
              {{ t('corebox.widgets.gallery.dragHint') }}
            </p>
          </div>
          <SettingChip
            tone="info"
            class="LauncherWidgetGallery-Tabular"
            data-testid="widget-gallery-slot-summary"
          >
            {{
              t('corebox.widgets.gallery.previewSummary', {
                count: layout.cards.length,
                max: LAUNCHER_WIDGET_MAX_CARDS,
                cols: totalUsedCols
              })
            }}
          </SettingChip>
        </div>

        <div
          v-if="layout.cards.length === 0"
          class="LauncherWidgetGallery-PreviewEmpty"
          data-testid="widget-gallery-preview-empty"
        >
          <span class="LauncherWidgetGallery-EmptyTitle">
            {{ t('corebox.widgets.gallery.previewEmptyTitle') }}
          </span>
          <span class="LauncherWidgetGallery-EmptyDesc">
            {{ t('corebox.widgets.gallery.previewEmptyDesc') }}
          </span>
        </div>

        <div
          v-else
          class="LauncherWidgetGallery-SlotGrid"
          :class="{ 'is-hidden-row': layout.hidden }"
          data-testid="widget-gallery-preview-bar"
        >
          <div
            v-for="(card, index) in layout.cards"
            :key="card.id"
            class="LauncherWidgetGallery-SlotTile"
            :class="{
              'is-draggable': layout.cards.length > 1 && !busy,
              'is-dragging': draggingCardId === card.id,
              'is-drop-target': dropTargetCardId === card.id && draggingCardId !== card.id
            }"
            :style="{ gridColumn: `span ${Math.min(card.span, LAUNCHER_WIDGET_TOTAL_COLUMNS)}` }"
            :draggable="layout.cards.length > 1 && !busy"
            :data-testid="`widget-slot-${card.id}`"
            :data-span="card.span"
            :data-dragging="draggingCardId === card.id ? 'true' : undefined"
            :data-drop-target="
              dropTargetCardId === card.id && draggingCardId !== card.id ? 'true' : undefined
            "
            @dragstart="handleSlotDragStart($event, card, index)"
            @dragover="handleSlotDragOver($event, card)"
            @dragleave="handleSlotDragLeave($event, card)"
            @drop="handleSlotDrop($event, card, index)"
            @dragend="resetDragState"
          >
            <div class="LauncherWidgetGallery-SlotHeader">
              <span
                v-if="layout.cards.length > 1"
                class="LauncherWidgetGallery-DragGrip i-ri-draggable"
                aria-hidden="true"
                :title="
                  t('corebox.widgets.gallery.dragCardAria', {
                    name: getWidgetTitle(card.widgetType)
                  })
                "
              />
              <span class="LauncherWidgetGallery-SlotIconWrap" aria-hidden="true">
                <span :class="getWidgetIcon(card.widgetType)" />
              </span>
              <span class="LauncherWidgetGallery-SlotTitle">
                {{ getWidgetTitle(card.widgetType) }}
              </span>
              <span class="LauncherWidgetGallery-SpanBadge LauncherWidgetGallery-Tabular">
                {{ t('corebox.widgets.gallery.spanLabel', { span: card.span }) }}
              </span>
            </div>

            <div class="LauncherWidgetGallery-SlotFooter">
              <span class="LauncherWidgetGallery-TierLabel">
                {{ getTierLabel(card.span) }}
              </span>

              <div class="LauncherWidgetGallery-SlotControls">
                <button
                  type="button"
                  class="LauncherWidgetGallery-IconBtn"
                  :disabled="busy || index === 0"
                  :aria-label="
                    t('corebox.widgets.gallery.moveLeftAria', {
                      name: getWidgetTitle(card.widgetType)
                    })
                  "
                  :data-testid="`widget-slot-move-left-${card.id}`"
                  @click="handleMoveCard(index, index - 1)"
                >
                  <span class="i-ri-arrow-left-s-line" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  class="LauncherWidgetGallery-IconBtn"
                  :disabled="busy || index === layout.cards.length - 1"
                  :aria-label="
                    t('corebox.widgets.gallery.moveRightAria', {
                      name: getWidgetTitle(card.widgetType)
                    })
                  "
                  :data-testid="`widget-slot-move-right-${card.id}`"
                  @click="handleMoveCard(index, index + 1)"
                >
                  <span class="i-ri-arrow-right-s-line" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  class="LauncherWidgetGallery-IconBtn"
                  :disabled="busy || !canShrinkCard(card.id)"
                  :aria-label="
                    t('corebox.widgets.gallery.shrinkAria', {
                      name: getWidgetTitle(card.widgetType)
                    })
                  "
                  :data-testid="`widget-slot-shrink-${card.id}`"
                  @click="handleResizeCard(card.id, 'shrink')"
                >
                  <span class="i-ri-subtract-line" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  class="LauncherWidgetGallery-IconBtn"
                  :disabled="busy || !canWidenCard(card.id)"
                  :aria-label="
                    t('corebox.widgets.gallery.widenAria', {
                      name: getWidgetTitle(card.widgetType)
                    })
                  "
                  :data-testid="`widget-slot-widen-${card.id}`"
                  @click="handleResizeCard(card.id, 'widen')"
                >
                  <span class="i-ri-add-line" aria-hidden="true" />
                </button>

                <button
                  v-if="isWidgetConfigurable(card.widgetType)"
                  type="button"
                  class="LauncherWidgetGallery-IconBtn"
                  :disabled="busy"
                  :aria-label="
                    t('corebox.widgets.gallery.configureAria', {
                      name: getWidgetTitle(card.widgetType)
                    })
                  "
                  :data-testid="`widget-slot-configure-${card.id}`"
                  @click="openWidgetConfigurator(card)"
                >
                  <span class="i-ri-settings-3-line" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  class="LauncherWidgetGallery-IconBtn is-danger"
                  :disabled="busy"
                  :aria-label="
                    t('corebox.widgets.gallery.removeAria', {
                      name: getWidgetTitle(card.widgetType)
                    })
                  "
                  :data-testid="`widget-slot-remove-${card.id}`"
                  @click="handleRemoveCard(card.id)"
                >
                  <span class="i-ri-close-line" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Inline World Clocks Cities Configurator -->
      <div
        v-if="configuringCardId && configuringCardType === 'world-clocks'"
        class="LauncherWidgetGallery-Panel LauncherWidgetGallery-ConfigPanel"
        data-testid="world-clocks-configurator"
      >
        <div class="LauncherWidgetGallery-SectionHead">
          <div class="LauncherWidgetGallery-SectionMeta">
            <h3>{{ t('corebox.widgets.gallery.worldClocks.title') }}</h3>
            <p>{{ t('corebox.widgets.gallery.worldClocks.desc') }}</p>
          </div>
          <SettingChip tone="neutral" class="LauncherWidgetGallery-Tabular">
            {{
              t('corebox.widgets.gallery.worldClocks.citiesCount', { count: draftCities.length })
            }}
          </SettingChip>
        </div>

        <ul class="LauncherWidgetGallery-CityList" data-testid="world-clocks-city-list">
          <li
            v-for="(entry, index) in draftCities"
            :key="entry.timeZone"
            class="LauncherWidgetGallery-CityRow"
            :data-testid="`world-clock-city-${entry.timeZone}`"
          >
            <div class="LauncherWidgetGallery-CityInfo">
              <span class="LauncherWidgetGallery-CityName">{{ entry.city }}</span>
              <span class="LauncherWidgetGallery-CityZone">{{ entry.timeZone }}</span>
            </div>
            <div class="LauncherWidgetGallery-CityActions">
              <button
                type="button"
                class="LauncherWidgetGallery-IconBtn"
                :disabled="index === 0"
                :aria-label="
                  t('corebox.widgets.gallery.worldClocks.moveUpAria', { city: entry.city })
                "
                @click="handleMoveDraftCity(index, -1)"
              >
                <span class="i-ri-arrow-up-s-line" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="LauncherWidgetGallery-IconBtn"
                :disabled="index === draftCities.length - 1"
                :aria-label="
                  t('corebox.widgets.gallery.worldClocks.moveDownAria', { city: entry.city })
                "
                @click="handleMoveDraftCity(index, 1)"
              >
                <span class="i-ri-arrow-down-s-line" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="LauncherWidgetGallery-IconBtn is-danger"
                :disabled="draftCities.length <= 1"
                :aria-label="
                  t('corebox.widgets.gallery.worldClocks.removeCityAria', { city: entry.city })
                "
                :data-testid="`world-clock-remove-${entry.timeZone}`"
                @click="handleRemoveDraftCity(index)"
              >
                <span class="i-ri-delete-bin-6-line" aria-hidden="true" />
              </button>
            </div>
          </li>
        </ul>

        <div class="LauncherWidgetGallery-CityAddRow">
          <div class="LauncherWidgetGallery-PresetPicker">
            <TxSelect
              v-model="selectedPresetZone"
              :placeholder="t('corebox.widgets.gallery.worldClocks.presetPlaceholder')"
              :disabled="
                availablePresetOptions.length === 0 || draftCities.length >= MAX_WORLD_CLOCK_CITIES
              "
              data-testid="world-clocks-preset-select"
            >
              <TxSelectItem
                v-for="preset in availablePresetOptions"
                :key="preset.timeZone"
                :value="preset.timeZone"
                :label="`${preset.city} (${preset.timeZone})`"
              >
                {{ preset.city }} ({{ preset.timeZone }})
              </TxSelectItem>
            </TxSelect>
          </div>
          <TxButton
            size="sm"
            variant="secondary"
            :disabled="!selectedPresetZone || draftCities.length >= MAX_WORLD_CLOCK_CITIES"
            data-testid="world-clocks-add-preset-btn"
            @click="handleAddPresetCity"
          >
            {{ t('corebox.widgets.gallery.worldClocks.addPresetAction') }}
          </TxButton>
        </div>

        <div class="LauncherWidgetGallery-CustomCityRow">
          <TxInput
            v-model="customCityLabel"
            :placeholder="t('corebox.widgets.gallery.worldClocks.customCityPlaceholder')"
            data-testid="world-clocks-custom-city-input"
          />
          <TxInput
            v-model="customTimeZone"
            :placeholder="t('corebox.widgets.gallery.worldClocks.customZonePlaceholder')"
            data-testid="world-clocks-custom-zone-input"
            @keyup.enter="handleAddCustomCity"
          />
          <TxButton
            size="sm"
            variant="secondary"
            :disabled="draftCities.length >= MAX_WORLD_CLOCK_CITIES"
            data-testid="world-clocks-add-custom-btn"
            @click="handleAddCustomCity"
          >
            {{ t('corebox.widgets.gallery.worldClocks.addCustomAction') }}
          </TxButton>
        </div>

        <p
          v-if="customCityError"
          class="LauncherWidgetGallery-InlineError"
          role="status"
          aria-live="polite"
          data-testid="world-clocks-error"
        >
          {{ customCityError }}
        </p>

        <div class="LauncherWidgetGallery-ConfigActions">
          <TxButton size="sm" variant="ghost" @click="closeWorldClocksConfigurator">
            {{ t('corebox.widgets.gallery.worldClocks.cancelAction') }}
          </TxButton>
          <TxButton
            size="sm"
            variant="primary"
            :loading="busy"
            :disabled="draftCities.length === 0"
            data-testid="world-clocks-save-btn"
            @click="handleSaveWorldClocks"
          >
            {{ t('corebox.widgets.gallery.worldClocks.saveAction') }}
          </TxButton>
        </div>
      </div>

      <!-- Inline Weather Configurator (device-local city + sync-safe °C/°F unit) -->
      <div
        v-else-if="configuringCardId && configuringCardType === 'weather'"
        class="LauncherWidgetGallery-Panel LauncherWidgetGallery-ConfigPanel"
        data-testid="weather-configurator"
      >
        <div class="LauncherWidgetGallery-SectionHead">
          <div class="LauncherWidgetGallery-SectionMeta">
            <h3>{{ t('corebox.widgets.gallery.weather.title') }}</h3>
            <p>{{ t('corebox.widgets.gallery.weather.desc') }}</p>
          </div>
          <SettingChip tone="info">
            {{ weatherUnit === 'fahrenheit' ? '°F' : '°C' }}
          </SettingChip>
        </div>

        <div class="LauncherWidgetGallery-LocalNotice" data-testid="weather-local-only-note">
          <span
            class="LauncherWidgetGallery-NoticeIcon i-ri-shield-check-line"
            aria-hidden="true"
          />
          <span>{{ t('corebox.widgets.gallery.weather.localOnlyNote') }}</span>
        </div>

        <div class="LauncherWidgetGallery-CurrentLocalRow" data-testid="weather-current-location">
          <div class="LauncherWidgetGallery-CurrentLocalMeta">
            <span class="LauncherWidgetGallery-FieldLabel">
              {{ t('corebox.widgets.gallery.weather.selectedLabel') }}
            </span>
            <span
              v-if="localConfig.weather"
              class="LauncherWidgetGallery-CurrentLocalValue"
              data-testid="weather-selected-city-label"
            >
              <span class="i-ri-map-pin-line" aria-hidden="true" />
              <span>{{ formatWeatherLocationLabel(localConfig.weather) }}</span>
              <span class="LauncherWidgetGallery-Coords LauncherWidgetGallery-Tabular">
                ({{ localConfig.weather.latitude }}, {{ localConfig.weather.longitude }})
              </span>
            </span>
            <span v-else class="LauncherWidgetGallery-CurrentLocalEmpty">
              {{ t('corebox.widgets.gallery.weather.notConfigured') }}
            </span>
          </div>
          <TxButton
            size="sm"
            variant="ghost"
            :disabled="weatherSaving || !localConfig.weather"
            data-testid="weather-clear-btn"
            @click="handleClearWeatherCity"
          >
            {{ t('corebox.widgets.gallery.weather.clearAction') }}
          </TxButton>
        </div>

        <div class="LauncherWidgetGallery-SearchRow">
          <TxInput
            v-model="weatherSearchQuery"
            :placeholder="t('corebox.widgets.gallery.weather.searchPlaceholder')"
            data-testid="weather-city-search-input"
            @keyup.enter="handleSearchWeatherCities"
          />
          <TxButton
            size="sm"
            variant="secondary"
            :loading="weatherSearching"
            :disabled="!weatherSearchQuery.trim() || weatherSaving"
            data-testid="weather-city-search-btn"
            @click="handleSearchWeatherCities"
          >
            <span class="LauncherWidgetGallery-BtnIcon i-ri-search-line" aria-hidden="true" />
            {{ t('corebox.widgets.gallery.weather.searchAction') }}
          </TxButton>
        </div>

        <p
          v-if="weatherSearching"
          class="LauncherWidgetGallery-InlineHint"
          role="status"
          aria-live="polite"
        >
          {{ t('corebox.widgets.gallery.weather.searching') }}
        </p>
        <p
          v-else-if="weatherSearchError"
          class="LauncherWidgetGallery-InlineError"
          role="status"
          aria-live="polite"
          data-testid="weather-search-error"
        >
          {{ weatherSearchError }}
        </p>
        <p
          v-else-if="weatherSearchEmpty"
          class="LauncherWidgetGallery-InlineHint"
          role="status"
          aria-live="polite"
          data-testid="weather-search-empty"
        >
          {{ t('corebox.widgets.gallery.weather.noResults') }}
        </p>

        <ul
          v-if="weatherSearchResults.length > 0"
          class="LauncherWidgetGallery-CityList"
          data-testid="weather-search-results"
        >
          <li v-for="option in weatherSearchResults" :key="option.id">
            <button
              type="button"
              class="LauncherWidgetGallery-SearchResultBtn"
              :disabled="weatherSaving"
              :data-testid="`weather-city-option-${option.id}`"
              @click="handleSelectWeatherCity(option)"
            >
              <span class="LauncherWidgetGallery-CityInfo">
                <span class="LauncherWidgetGallery-CityName">{{ option.city }}</span>
                <span
                  v-if="formatWeatherOptionSubtitle(option)"
                  class="LauncherWidgetGallery-CityZone"
                >
                  {{ formatWeatherOptionSubtitle(option) }}
                </span>
              </span>
              <span class="LauncherWidgetGallery-Coords LauncherWidgetGallery-Tabular">
                {{ option.latitude }}, {{ option.longitude }}
              </span>
            </button>
          </li>
        </ul>

        <div class="LauncherWidgetGallery-UnitRow">
          <span class="LauncherWidgetGallery-FieldLabel">
            {{ t('corebox.widgets.gallery.weather.unitLabel') }}
          </span>
          <div class="LauncherWidgetGallery-Segmented" role="group">
            <button
              type="button"
              class="LauncherWidgetGallery-CategoryPill"
              :class="{ 'is-active': weatherUnit === 'celsius' }"
              :aria-pressed="weatherUnit === 'celsius'"
              :disabled="busy"
              data-testid="weather-unit-celsius"
              @click="handleSelectWeatherUnit('celsius')"
            >
              {{ t('corebox.widgets.gallery.weather.celsius') }}
            </button>
            <button
              type="button"
              class="LauncherWidgetGallery-CategoryPill"
              :class="{ 'is-active': weatherUnit === 'fahrenheit' }"
              :aria-pressed="weatherUnit === 'fahrenheit'"
              :disabled="busy"
              data-testid="weather-unit-fahrenheit"
              @click="handleSelectWeatherUnit('fahrenheit')"
            >
              {{ t('corebox.widgets.gallery.weather.fahrenheit') }}
            </button>
          </div>
        </div>

        <div class="LauncherWidgetGallery-ConfigActions">
          <TxButton
            size="sm"
            variant="secondary"
            data-testid="weather-close-btn"
            @click="closeConfigurator"
          >
            {{ t('corebox.widgets.gallery.weather.closeAction') }}
          </TxButton>
        </div>
      </div>

      <!-- Inline Flight Tracker Configurator (device-local IATA flight number) -->
      <div
        v-else-if="configuringCardId && configuringCardType === 'flight-tracker'"
        class="LauncherWidgetGallery-Panel LauncherWidgetGallery-ConfigPanel"
        data-testid="flight-configurator"
      >
        <div class="LauncherWidgetGallery-SectionHead">
          <div class="LauncherWidgetGallery-SectionMeta">
            <h3>{{ t('corebox.widgets.gallery.flight.title') }}</h3>
            <p>{{ t('corebox.widgets.gallery.flight.desc') }}</p>
          </div>
          <SettingChip
            v-if="localConfig.flight?.flightNumber"
            tone="info"
            class="LauncherWidgetGallery-Tabular"
            data-testid="flight-current-chip"
          >
            {{ localConfig.flight.flightNumber }}
          </SettingChip>
        </div>

        <div class="LauncherWidgetGallery-LocalNotice" data-testid="flight-local-only-note">
          <span class="LauncherWidgetGallery-NoticeIcon i-ri-lock-line" aria-hidden="true" />
          <span>{{ t('corebox.widgets.gallery.flight.localOnlyNote') }}</span>
        </div>

        <div class="LauncherWidgetGallery-CurrentLocalRow" data-testid="flight-current-config">
          <div class="LauncherWidgetGallery-CurrentLocalMeta">
            <span class="LauncherWidgetGallery-FieldLabel">
              {{ t('corebox.widgets.gallery.flight.currentLabel') }}
            </span>
            <span
              v-if="localConfig.flight?.flightNumber"
              class="LauncherWidgetGallery-CurrentLocalValue LauncherWidgetGallery-Tabular"
            >
              <span class="i-ri-flight-takeoff-line" aria-hidden="true" />
              <span>{{ localConfig.flight.flightNumber }}</span>
            </span>
            <span v-else class="LauncherWidgetGallery-CurrentLocalEmpty">
              {{ t('corebox.widgets.gallery.flight.notConfigured') }}
            </span>
          </div>
          <TxButton
            size="sm"
            variant="ghost"
            :disabled="flightSaving || !localConfig.flight"
            data-testid="flight-clear-btn"
            @click="handleClearFlightConfig"
          >
            {{ t('corebox.widgets.gallery.flight.clearAction') }}
          </TxButton>
        </div>

        <div class="LauncherWidgetGallery-SearchRow">
          <TxInput
            v-model="flightNumberInput"
            :placeholder="t('corebox.widgets.gallery.flight.inputPlaceholder')"
            :aria-label="t('corebox.widgets.gallery.flight.inputLabel')"
            data-testid="flight-number-input"
            @keyup.enter="handleSaveFlightConfig"
          />
          <TxButton
            size="sm"
            variant="primary"
            :loading="flightSaving"
            :disabled="!normalizedFlightPreview || flightSaving"
            data-testid="flight-save-btn"
            @click="handleSaveFlightConfig"
          >
            {{ t('corebox.widgets.gallery.flight.saveAction') }}
          </TxButton>
        </div>

        <p
          v-if="flightError"
          class="LauncherWidgetGallery-InlineError"
          role="status"
          aria-live="polite"
          data-testid="flight-error"
        >
          {{ flightError }}
        </p>
        <p
          v-else-if="flightInputHasInvalidFormat"
          class="LauncherWidgetGallery-InlineError"
          role="status"
          aria-live="polite"
          data-testid="flight-format-error"
        >
          {{ t('corebox.widgets.gallery.flight.invalidFormatError') }}
        </p>
        <p
          v-else-if="normalizedFlightPreview"
          class="LauncherWidgetGallery-InlineSuccess"
          role="status"
          aria-live="polite"
          data-testid="flight-format-valid"
        >
          <span class="i-ri-check-line" aria-hidden="true" />
          <span>
            {{
              t('corebox.widgets.gallery.flight.validFormatHint', {
                flight: normalizedFlightPreview
              })
            }}
          </span>
        </p>

        <div class="LauncherWidgetGallery-ConfigActions">
          <TxButton
            size="sm"
            variant="ghost"
            data-testid="flight-close-btn"
            @click="closeConfigurator"
          >
            {{ t('corebox.widgets.gallery.flight.closeAction') }}
          </TxButton>
        </div>
      </div>

      <!-- One-click Preset Templates -->
      <div
        class="LauncherWidgetGallery-Panel LauncherWidgetGallery-PresetSection"
        data-testid="widget-gallery-presets"
      >
        <div class="LauncherWidgetGallery-SectionHead">
          <div class="LauncherWidgetGallery-SectionMeta">
            <h3>{{ t('corebox.widgets.gallery.presets.title') }}</h3>
            <p>{{ t('corebox.widgets.gallery.presets.desc') }}</p>
          </div>
        </div>

        <div class="LauncherWidgetGallery-PresetGrid">
          <div
            v-for="preset in PRESET_TEMPLATES"
            :key="preset.id"
            class="LauncherWidgetGallery-PresetCard"
            :class="{ 'is-active': isPresetActive(preset) }"
            :data-testid="`widget-preset-${preset.id}`"
          >
            <div class="LauncherWidgetGallery-PresetTop">
              <div class="LauncherWidgetGallery-CardTitleRow">
                <span class="LauncherWidgetGallery-SlotIconWrap" aria-hidden="true">
                  <span :class="preset.icon" />
                </span>
                <span class="LauncherWidgetGallery-PresetTitle">{{ t(preset.titleKey) }}</span>
              </div>
              <SettingChip
                v-if="isPresetActive(preset)"
                tone="info"
                :data-testid="`widget-preset-active-${preset.id}`"
              >
                {{ t('corebox.widgets.gallery.presets.activeBadge') }}
              </SettingChip>
              <TxButton
                v-else
                size="sm"
                variant="secondary"
                :disabled="busy || resolvePresetCards(preset).length === 0"
                :data-testid="`widget-preset-apply-${preset.id}`"
                @click="handleApplyPreset(preset)"
              >
                {{ t('corebox.widgets.gallery.presets.applyAction') }}
              </TxButton>
            </div>

            <p class="LauncherWidgetGallery-PresetDesc">{{ t(preset.descKey) }}</p>

            <div class="LauncherWidgetGallery-CardMeta">
              <span
                v-for="slot in resolvePresetCards(preset)"
                :key="slot.id"
                class="LauncherWidgetGallery-MetaChip LauncherWidgetGallery-Tabular"
              >
                {{ getWidgetTitle(slot.widgetType) }} · {{ slot.span }}
              </span>
              <span
                v-if="resolvePresetCards(preset).length === 0"
                class="LauncherWidgetGallery-MetaChip"
              >
                {{ t('corebox.widgets.gallery.presets.unavailableHint') }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- Widget Catalog Grid -->
      <div class="LauncherWidgetGallery-CatalogSection" data-testid="widget-gallery-catalog">
        <div class="LauncherWidgetGallery-CatalogHead">
          <div class="LauncherWidgetGallery-SectionMeta">
            <h3>{{ t('corebox.widgets.gallery.catalogTitle') }}</h3>
            <p>{{ t('corebox.widgets.gallery.catalogDesc') }}</p>
          </div>

          <div class="LauncherWidgetGallery-CategoryPills" role="group">
            <button
              v-for="option in CATEGORY_FILTER_OPTIONS"
              :key="option.value"
              type="button"
              class="LauncherWidgetGallery-CategoryPill"
              :class="{ 'is-active': selectedCategory === option.value }"
              :aria-pressed="selectedCategory === option.value"
              :data-testid="`widget-category-${option.value}`"
              @click="selectedCategory = option.value"
            >
              {{ t(option.labelKey) }}
            </button>
          </div>
        </div>

        <div class="LauncherWidgetGallery-CatalogGrid">
          <TxCard
            v-for="item in filteredCatalog"
            :key="item.widgetType"
            shadow="none"
            class="LauncherWidgetGallery-CatalogCard"
            :data-testid="`widget-catalog-card-${item.widgetType}`"
          >
            <div class="LauncherWidgetGallery-CardTop">
              <div class="LauncherWidgetGallery-CardTitleRow">
                <span class="LauncherWidgetGallery-CardIcon" aria-hidden="true">
                  <span :class="item.icon" />
                </span>
                <span class="LauncherWidgetGallery-CardTitle">
                  {{ getWidgetTitle(item.widgetType) }}
                </span>
              </div>

              <SettingChip
                :tone="getAvailabilityBadge(item).tone"
                :data-testid="`widget-status-${item.widgetType}`"
              >
                {{ getAvailabilityBadge(item).label }}
              </SettingChip>
            </div>

            <p class="LauncherWidgetGallery-CardDesc">
              {{ item.description || t(item.descriptionKey) }}
            </p>

            <p
              v-if="item.availabilityReasonKey"
              class="LauncherWidgetGallery-ReasonHint"
              :data-testid="`widget-reason-${item.widgetType}`"
            >
              {{ t(item.availabilityReasonKey) }}
            </p>

            <div class="LauncherWidgetGallery-CardMeta">
              <span class="LauncherWidgetGallery-MetaChip LauncherWidgetGallery-Tabular">
                {{
                  t('corebox.widgets.gallery.spanRange', {
                    min: item.minSpan,
                    max: item.maxSpan
                  })
                }}
              </span>
              <span v-if="item.supportsPaging" class="LauncherWidgetGallery-MetaChip">
                {{ t('corebox.widgets.gallery.supportsPaging') }}
              </span>
              <span v-if="item.supportsPrivacyMask" class="LauncherWidgetGallery-MetaChip">
                {{ t('corebox.widgets.gallery.supportsPrivacy') }}
              </span>
            </div>

            <div class="LauncherWidgetGallery-CardFooter">
              <template v-if="getActiveCardForType(item.widgetType)">
                <SettingChip tone="info">
                  {{ t('corebox.widgets.gallery.addedBadge') }}
                </SettingChip>

                <div class="LauncherWidgetGallery-CardActions">
                  <TxButton
                    v-if="isWidgetConfigurable(item.widgetType)"
                    size="sm"
                    variant="secondary"
                    :disabled="busy"
                    :data-testid="`widget-configure-${item.widgetType}`"
                    @click="openWidgetConfigurator(getActiveCardForType(item.widgetType)!)"
                  >
                    {{ t('corebox.widgets.gallery.configureAction') }}
                  </TxButton>
                  <TxButton
                    size="sm"
                    variant="ghost"
                    :disabled="busy"
                    :data-testid="`widget-remove-${item.widgetType}`"
                    @click="handleRemoveCard(getActiveCardForType(item.widgetType)!.id)"
                  >
                    {{ t('corebox.widgets.gallery.removeAction') }}
                  </TxButton>
                </div>
              </template>

              <template v-else-if="!isCatalogItemAddable(item)">
                <TxButton
                  size="sm"
                  variant="secondary"
                  disabled
                  :data-testid="`widget-unavailable-btn-${item.widgetType}`"
                >
                  {{ getAvailabilityBadge(item).label }}
                </TxButton>
              </template>

              <template v-else-if="isAtMaxCards">
                <TxDropdownMenu
                  placement="bottom-end"
                  :data-testid="`widget-replace-dropdown-${item.widgetType}`"
                >
                  <template #trigger>
                    <TxButton
                      size="sm"
                      variant="secondary"
                      :disabled="busy"
                      :data-testid="`widget-replace-trigger-${item.widgetType}`"
                    >
                      {{ t('corebox.widgets.gallery.replaceAction') }}
                      <span
                        class="LauncherWidgetGallery-Chevron i-ri-arrow-down-s-line"
                        aria-hidden="true"
                      />
                    </TxButton>
                  </template>

                  <TxDropdownItem
                    v-for="(slot, slotIdx) in layout.cards"
                    :key="slot.id"
                    :data-testid="`widget-replace-option-${item.widgetType}-${slot.id}`"
                    @select="handleReplaceWidget(slot.id, item)"
                  >
                    {{
                      t('corebox.widgets.gallery.replaceSlotOption', {
                        slot: slotIdx + 1,
                        name: getWidgetTitle(slot.widgetType)
                      })
                    }}
                  </TxDropdownItem>
                </TxDropdownMenu>
              </template>

              <template v-else>
                <TxButton
                  size="sm"
                  variant="primary"
                  :disabled="busy"
                  :data-testid="`widget-add-${item.widgetType}`"
                  @click="handleAddWidget(item)"
                >
                  {{ t('corebox.widgets.gallery.addAction') }}
                </TxButton>
              </template>
            </div>
          </TxCard>
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.LauncherWidgetGallery {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.LauncherWidgetGallery-Stack,
.LauncherWidgetGallery-Skeleton {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.LauncherWidgetGallery-Panel {
  overflow: hidden;
  border-radius: var(--shell-radius-lg, 14px);
  background: var(--tx-bg-color-overlay, var(--shell-bg));
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, var(--shell-border));

  > * + * {
    border-top: 1px solid var(--tx-border-color-lighter, var(--shell-border));
  }
}

.LauncherWidgetGallery-SkeletonBar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
}

.LauncherWidgetGallery-SkeletonSlots {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.LauncherWidgetGallery-PreviewSection,
.LauncherWidgetGallery-ConfigPanel,
.LauncherWidgetGallery-PresetSection {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;

  > * + * {
    border-top: 0;
  }
}

.LauncherWidgetGallery-SectionHead {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.LauncherWidgetGallery-SectionMeta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;

  h3 {
    margin: 0;
    color: var(--tx-text-color-primary);
    font-size: 14px;
    font-weight: 600;
    line-height: 1.4;
  }

  p {
    margin: 0;
    color: var(--tx-text-color-secondary);
    font-size: 12px;
    line-height: 1.45;
    text-wrap: pretty;
  }
}

.LauncherWidgetGallery-Tabular {
  font-variant-numeric: tabular-nums;
}

.LauncherWidgetGallery-PreviewEmpty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 76px;
  padding: 12px 16px;
  border-radius: 10px;
  background: var(--tx-fill-color-lighter);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  text-align: center;
}

.LauncherWidgetGallery-EmptyTitle {
  color: var(--tx-text-color-primary);
  font-size: 13px;
  font-weight: 500;
}

.LauncherWidgetGallery-EmptyDesc {
  color: var(--tx-text-color-secondary);
  font-size: 12px;
  text-wrap: pretty;
}

.LauncherWidgetGallery-SlotGrid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 8px;

  &.is-hidden-row {
    opacity: 0.6;
  }
}

.LauncherWidgetGallery-SlotTile {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  min-height: 76px;
  padding: 10px;
  border-radius: 10px;
  background: var(--tx-fill-color-lighter);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);

  &.is-draggable {
    cursor: grab;

    &:active {
      cursor: grabbing;
    }
  }

  &.is-dragging {
    opacity: 0.48;
  }

  &.is-drop-target {
    background: var(--tx-color-primary-light-9);
    box-shadow: inset 0 0 0 2px var(--tx-color-primary);
  }
}

.LauncherWidgetGallery-DragGrip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--tx-text-color-secondary);
  font-size: 13px;
}

.LauncherWidgetGallery-SlotHeader {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.LauncherWidgetGallery-SlotIconWrap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: var(--tx-color-primary-light-9);
  color: var(--tx-color-primary);
  font-size: 13px;
}

.LauncherWidgetGallery-SlotTitle {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tx-text-color-primary);
  font-size: 13px;
  font-weight: 500;
}

.LauncherWidgetGallery-SpanBadge {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--tx-bg-color-overlay);
  color: var(--tx-text-color-regular);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.3;
}

.LauncherWidgetGallery-SlotFooter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.LauncherWidgetGallery-TierLabel {
  color: var(--tx-text-color-secondary);
  font-size: 11px;
  white-space: nowrap;
}

.LauncherWidgetGallery-SlotControls {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
}

.LauncherWidgetGallery-IconBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--tx-text-color-regular);
  font-size: 14px;
  cursor: pointer;

  &:hover:not(:disabled) {
    background: var(--tx-fill-color);
    color: var(--tx-text-color-primary);
  }

  &.is-danger:hover:not(:disabled) {
    background: var(--tx-color-danger-light-9);
    color: color-mix(in srgb, var(--tx-color-danger) 55%, var(--tx-text-color-primary));
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--tx-color-primary);
  }

  &:disabled {
    opacity: 0.38;
    cursor: not-allowed;
  }
}

.LauncherWidgetGallery-CityList {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.LauncherWidgetGallery-CityRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--tx-fill-color-lighter);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
}

.LauncherWidgetGallery-CityInfo {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.LauncherWidgetGallery-CityName {
  color: var(--tx-text-color-primary);
  font-size: 13px;
  font-weight: 500;
}

.LauncherWidgetGallery-CityZone {
  color: var(--tx-text-color-secondary);
  font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
}

.LauncherWidgetGallery-CityActions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.LauncherWidgetGallery-CityAddRow {
  display: flex;
  align-items: center;
  gap: 8px;
}

.LauncherWidgetGallery-PresetPicker {
  flex: 1 1 auto;
  min-width: 0;
}

.LauncherWidgetGallery-CustomCityRow {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) auto;
  gap: 8px;
  align-items: center;
}

.LauncherWidgetGallery-InlineError {
  margin: 0;
  color: color-mix(in srgb, var(--tx-color-danger) 55%, var(--tx-text-color-primary));
  font-size: 12px;
}

.LauncherWidgetGallery-InlineHint {
  margin: 0;
  color: var(--tx-text-color-secondary);
  font-size: 12px;
}

.LauncherWidgetGallery-InlineSuccess {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin: 0;
  color: color-mix(in srgb, var(--tx-color-success) 45%, var(--tx-text-color-primary));
  font-size: 12px;
}

.LauncherWidgetGallery-LocalNotice {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--tx-color-info-light-9);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  color: color-mix(in srgb, var(--tx-color-info) 50%, var(--tx-text-color-primary));
  font-size: 12px;
  line-height: 1.4;
}

.LauncherWidgetGallery-NoticeIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 14px;
}

.LauncherWidgetGallery-CurrentLocalRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--tx-fill-color-lighter);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
}

.LauncherWidgetGallery-CurrentLocalMeta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.LauncherWidgetGallery-FieldLabel {
  color: var(--tx-text-color-secondary);
  font-size: 12px;
}

.LauncherWidgetGallery-CurrentLocalValue {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--tx-text-color-primary);
  font-size: 13px;
  font-weight: 500;
}

.LauncherWidgetGallery-CurrentLocalEmpty {
  color: var(--tx-text-color-secondary);
  font-size: 13px;
}

.LauncherWidgetGallery-Coords {
  color: var(--tx-text-color-secondary);
  font-size: 11px;
}

.LauncherWidgetGallery-SearchRow {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
}

.LauncherWidgetGallery-BtnIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-right: 4px;
  font-size: 13px;
}

.LauncherWidgetGallery-SearchResultBtn {
  appearance: none;
  border: 0;
  font: inherit;
  text-align: left;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--tx-fill-color-lighter);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  color: var(--tx-text-color-primary);
  cursor: pointer;

  &:hover:not(:disabled) {
    background: var(--tx-fill-color);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--tx-color-primary);
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.LauncherWidgetGallery-UnitRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.LauncherWidgetGallery-Segmented {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.LauncherWidgetGallery-PresetGrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 8px;
}

.LauncherWidgetGallery-PresetCard {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--tx-fill-color-lighter);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  min-width: 0;

  &.is-active {
    background: var(--tx-color-primary-light-9);
    box-shadow: inset 0 0 0 1.5px var(--tx-color-primary);
  }
}

.LauncherWidgetGallery-PresetTop {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.LauncherWidgetGallery-PresetTitle {
  color: var(--tx-text-color-primary);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.LauncherWidgetGallery-PresetDesc {
  margin: 0;
  color: var(--tx-text-color-secondary);
  font-size: 12px;
  line-height: 1.4;
  text-wrap: pretty;
}

.LauncherWidgetGallery-ConfigActions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.LauncherWidgetGallery-CatalogSection {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.LauncherWidgetGallery-CatalogHead {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.LauncherWidgetGallery-CategoryPills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.LauncherWidgetGallery-CategoryPill {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 11px;
  border: 0;
  border-radius: 999px;
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-regular);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;

  &:hover:not(.is-active) {
    background: var(--tx-fill-color);
    color: var(--tx-text-color-primary);
  }

  &.is-active {
    background: var(--tx-color-primary-light-9);
    color: color-mix(in srgb, var(--tx-color-primary) 50%, var(--tx-text-color-primary));
    box-shadow: inset 0 0 0 1px var(--tx-color-primary);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--tx-color-primary);
  }
}

.LauncherWidgetGallery-CatalogGrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px;
}

.LauncherWidgetGallery-CatalogCard {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
}

.LauncherWidgetGallery-CardTop {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.LauncherWidgetGallery-CardTitleRow {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.LauncherWidgetGallery-CardIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-primary);
  font-size: 15px;
}

.LauncherWidgetGallery-CardTitle {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tx-text-color-primary);
  font-size: 13.5px;
  font-weight: 600;
}

.LauncherWidgetGallery-CardDesc {
  margin: 8px 0 0;
  color: var(--tx-text-color-secondary);
  font-size: 12px;
  line-height: 1.45;
  text-wrap: pretty;
}

.LauncherWidgetGallery-ReasonHint {
  margin: 6px 0 0;
  color: color-mix(in srgb, var(--tx-color-warning) 45%, var(--tx-text-color-primary));
  font-size: 12px;
  line-height: 1.4;
}

.LauncherWidgetGallery-CardMeta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.LauncherWidgetGallery-MetaChip {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-regular);
  font-size: 11px;
  line-height: 1.35;
}

.LauncherWidgetGallery-CardFooter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--tx-border-color-lighter);
}

.LauncherWidgetGallery-CardActions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}

.LauncherWidgetGallery-Chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: 4px;
  font-size: 14px;
}
</style>
