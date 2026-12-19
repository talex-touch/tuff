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
  LauncherWidgetResizeDelta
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
  normalizeCoreBoxWidgetsSetting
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

const { t } = useI18n()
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
    const isPhase2Unimplemented =
      widgetType === 'now-playing' || widgetType === 'weather' || widgetType === 'flight-tracker'
    const platformSupported = spec.platforms.includes(currentPlatform)
    const availability: LauncherWidgetAvailability = isPhase2Unimplemented
      ? 'unsupported'
      : platformSupported
        ? 'available'
        : 'unsupported'
    const availabilityReasonKey = isPhase2Unimplemented
      ? 'corebox.widgets.unavailable.comingSoon'
      : !platformSupported && widgetType === 'agenda'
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

// World Clocks configurator state
const configuringCardId = ref<string | null>(null)
const draftCities = ref<WorldClockCityConfig[]>([])
const selectedPresetZone = ref<string>('')
const customCityLabel = ref('')
const customTimeZone = ref('')
const customCityError = ref<string | null>(null)

let unsubscribeLayoutChanged: (() => void) | null = null

const catalogByType = computed(() => {
  const map = new Map<string, LauncherWidgetCatalogItem>()
  for (const item of catalog.value) {
    map.set(item.widgetType, item)
  }
  return map
})

const layout = computed<CoreBoxWidgetsSetting>(() =>
  normalizeCoreBoxWidgetsSetting(appSetting.coreBox?.widgets, catalog.value)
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

function applyLayoutToAppSetting(nextLayout: CoreBoxWidgetsSetting): void {
  const normalized = normalizeCoreBoxWidgetsSetting(nextLayout, catalog.value)
  if (!appSetting.coreBox || typeof appSetting.coreBox !== 'object') {
    appSetting.coreBox = {
      customPlaceholder: '',
      quickSelectAction: 'execute',
      widgets: normalized
    }
  } else {
    appSetting.coreBox.widgets = normalized
  }

  if (configuringCardId.value) {
    const stillClockCard = normalized.cards.some(
      (card) => card.id === configuringCardId.value && card.widgetType === 'world-clocks'
    )
    if (!stillClockCard) {
      closeWorldClocksConfigurator()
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

function isWidgetConfigurable(widgetType: string): boolean {
  return widgetType === 'world-clocks'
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
    configuringCardId.value = null
  }
}

async function handleResizeCard(cardId: string, delta: LauncherWidgetResizeDelta): Promise<void> {
  await mutateLayout({ op: 'resize', cardId, delta })
}

async function handleMoveCard(fromIndex: number, toIndex: number): Promise<void> {
  if (toIndex < 0 || toIndex >= layout.value.cards.length) return
  const card = layout.value.cards[fromIndex]
  if (!card) return
  await mutateLayout({ op: 'reorder', cardId: card.id, fromIndex, toIndex })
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

function openWorldClocksConfigurator(card: LauncherWidgetCardConfig): void {
  configuringCardId.value = card.id
  draftCities.value = readWorldClockCities(card)
  selectedPresetZone.value = availablePresetOptions.value[0]?.timeZone ?? ''
  customCityLabel.value = ''
  customTimeZone.value = ''
  customCityError.value = null
}

function closeWorldClocksConfigurator(): void {
  configuringCardId.value = null
  customCityError.value = null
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

onMounted(() => {
  unsubscribeLayoutChanged = getWidgetsSdk().onLayoutChanged((payload) => {
    if (payload?.layout) {
      applyLayoutToAppSetting(payload.layout)
    }
  })
  void refreshCatalog()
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
            :style="{ gridColumn: `span ${Math.min(card.span, LAUNCHER_WIDGET_TOTAL_COLUMNS)}` }"
            :data-testid="`widget-slot-${card.id}`"
            :data-span="card.span"
          >
            <div class="LauncherWidgetGallery-SlotHeader">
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
                  @click="openWorldClocksConfigurator(card)"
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
        v-if="configuringCardId"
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
                    @click="openWorldClocksConfigurator(getActiveCardForType(item.widgetType)!)"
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
.LauncherWidgetGallery-ConfigPanel {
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
