<script setup lang="ts" name="LauncherWidgetBody">
import type {
  LauncherWidgetDeclarativeBody,
  LauncherWidgetDensityTier,
  LauncherWidgetStatus,
  LauncherWidgetTone
} from '@talex-touch/utils/core-box/launcher-widgets'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { buildRingGaugeGeometry, buildSparklineGeometry } from './sparkline-path'

const props = withDefaults(
  defineProps<{
    body: LauncherWidgetDeclarativeBody | null
    status?: LauncherWidgetStatus
    density: LauncherWidgetDensityTier
    reasonMessageKey?: string
    reasonMessageParams?: Record<string, string | number>
    animated?: boolean
  }>(),
  {
    status: 'loading',
    animated: true
  }
)

const { t, te } = useI18n()

/**
 * UnoCSS icon safelist for icons emitted by main-process widget adapters and declarative bodies.
 * UnoCSS scans `.vue` files but not `.ts` modules, so keeping the class map in this SFC guarantees
 * every body glyph is present in the CoreBox CSS bundle and Icon Atlas.
 */
const STATUS_STATE_ICONS: Readonly<Record<string, string>> = {
  loading: 'i-ri-loader-4-line',
  empty: 'i-ri-inbox-line',
  degraded: 'i-ri-error-warning-line',
  unavailable: 'i-ri-information-line',
  'permission-required': 'i-ri-lock-line',
  info: 'i-ri-information-line'
}

const SESSION_KIND_ICONS: Readonly<Record<string, string>> = {
  pomodoro: 'i-ri-timer-flash-line',
  timer: 'i-ri-time-line',
  'keep-awake': 'i-ri-cup-line',
  idle: 'i-ri-play-circle-line'
}

const TREND_ICONS: Readonly<Record<'up' | 'down' | 'flat', string>> = {
  up: 'i-ri-arrow-up-s-line',
  down: 'i-ri-arrow-down-s-line',
  flat: 'i-ri-subtract-line'
}

const MEETING_PROVIDER_ICONS: Readonly<Record<string, string>> = {
  zoom: 'i-ri-video-chat-line',
  meet: 'i-ri-video-chat-line',
  teams: 'i-ri-team-line',
  feishu: 'i-ri-video-chat-line',
  webex: 'i-ri-video-chat-line',
  other: 'i-ri-calendar-event-line'
}

const WEATHER_CONDITION_ICONS: Readonly<Record<string, string>> = {
  'i-ri-sun-line': 'i-ri-sun-line',
  'i-ri-sun-cloudy-line': 'i-ri-sun-cloudy-line',
  'i-ri-cloudy-line': 'i-ri-cloudy-line',
  'i-ri-cloudy-2-line': 'i-ri-cloudy-2-line',
  'i-ri-mist-line': 'i-ri-mist-line',
  'i-ri-drizzle-line': 'i-ri-drizzle-line',
  'i-ri-rainy-line': 'i-ri-rainy-line',
  'i-ri-heavy-showers-line': 'i-ri-heavy-showers-line',
  'i-ri-snowy-line': 'i-ri-snowy-line',
  'i-ri-thunderstorms-line': 'i-ri-thunderstorms-line',
  'i-ri-moon-clear-line': 'i-ri-moon-clear-line',
  'i-ri-moon-cloudy-line': 'i-ri-moon-cloudy-line',
  'i-ri-temp-cold-line': 'i-ri-temp-cold-line',
  'i-ri-temp-hot-line': 'i-ri-temp-hot-line'
}

// Phase 2 adapter action & media/flight icon safelist for UnoCSS extraction.
const _PHASE2_EXTRA_ICONS = [
  'i-ri-play-fill',
  'i-ri-pause-fill',
  'i-ri-skip-back-fill',
  'i-ri-skip-forward-fill',
  'i-ri-skip-back-line',
  'i-ri-skip-forward-line',
  'i-ri-external-link-line',
  'i-ri-refresh-line',
  'i-ri-shield-keyhole-line',
  'i-ri-plane-fill',
  'i-ri-plane-line',
  'i-ri-flight-takeoff-line',
  'i-ri-flight-land-line'
] as const
void _PHASE2_EXTRA_ICONS

function resolveText(
  key: string | undefined,
  params?: Record<string, string | number>,
  fallback?: string
): string {
  if (key && te(key)) {
    return params ? t(key, params) : t(key)
  }
  if (fallback) return fallback
  if (key) {
    const translated = params ? t(key, params) : t(key)
    if (translated && translated !== key) return translated
  }
  return ''
}

function toneClass(tone?: LauncherWidgetTone): string {
  return tone ? `is-tone-${tone}` : 'is-tone-default'
}

const isWide = computed(
  () => props.density === 'wide' || props.density === 'hero' || props.density === 'full'
)
const isCompact = computed(() => props.density === 'compact')

const isLoading = computed(
  () =>
    !props.body ||
    props.status === 'loading' ||
    (props.body.kind === 'status' && props.body.state === 'loading')
)

// Sparkline geometry
const singleSparkline = computed(() => {
  if (props.body?.kind !== 'sparkline') {
    return buildSparklineGeometry([])
  }
  return buildSparklineGeometry(props.body.samples, {
    width: 100,
    height: 28,
    min: props.body.min,
    max: props.body.max
  })
})

const dualPrimarySparkline = computed(() => {
  if (props.body?.kind !== 'dual-sparkline') {
    return buildSparklineGeometry([])
  }
  return buildSparklineGeometry(props.body.primary.samples, { width: 100, height: 24 })
})

const dualSecondarySparkline = computed(() => {
  if (props.body?.kind !== 'dual-sparkline') {
    return buildSparklineGeometry([])
  }
  return buildSparklineGeometry(props.body.secondary.samples, { width: 100, height: 24 })
})

// Gauge geometry
const gaugeGeometry = computed(() => {
  if (props.body?.kind !== 'gauge') {
    return buildRingGaugeGeometry(null, 14)
  }
  return buildRingGaugeGeometry(props.body.percent, 14)
})

const statusFallbackTitle = computed(() => {
  const state = props.body?.kind === 'status' ? props.body.state : props.status
  switch (state) {
    case 'loading':
      return t('corebox.widgets.status.loading')
    case 'empty':
      return t('corebox.widgets.status.empty')
    case 'degraded':
      return t('corebox.widgets.status.degraded')
    case 'permission-required':
      return t('corebox.widgets.status.permissionRequired')
    default:
      return t('corebox.widgets.status.unavailable')
  }
})

function resolveStatusIcon(state: string | undefined, explicitIcon?: string): string {
  if (explicitIcon) return explicitIcon
  return STATUS_STATE_ICONS[state ?? 'unavailable'] ?? 'i-ri-information-line'
}

function clampProgressPercent(progress: number | undefined): number {
  if (typeof progress !== 'number' || !Number.isFinite(progress)) return 0
  return Math.max(0, Math.min(100, Math.round(progress * 100)))
}

function formatMediaDuration(seconds: number | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.floor(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

function formatMediaTimeRange(
  positionSec: number | undefined,
  durationSec: number | undefined
): string {
  if (
    typeof positionSec !== 'number' ||
    typeof durationSec !== 'number' ||
    !Number.isFinite(positionSec) ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0
  ) {
    return ''
  }
  const clampedPos = Math.max(0, Math.min(positionSec, durationSec))
  return `${formatMediaDuration(clampedPos)} / ${formatMediaDuration(durationSec)}`
}

function resolveWeatherIcon(icon: string | undefined): string {
  if (icon && WEATHER_CONDITION_ICONS[icon]) return WEATHER_CONDITION_ICONS[icon]
  if (icon && icon.startsWith('i-ri-')) return icon
  return 'i-ri-sun-cloudy-line'
}

const weatherActiveHourIndex = computed(() => {
  if (props.body?.kind !== 'weather' || !props.body.hourly?.length) return 0
  const idx = props.body.activeHourIndex
  if (typeof idx === 'number' && idx >= 0 && idx < props.body.hourly.length) return idx
  return 0
})

const visibleWeatherHours = computed(() => {
  if (props.body?.kind !== 'weather' || !props.body.hourly?.length) return []
  const list = props.body.hourly
  const activeIdx = weatherActiveHourIndex.value
  const windowSize = props.density === 'hero' || props.density === 'full' ? 4 : 3
  if (list.length <= windowSize) {
    return list.map((slot, index) => ({ slot, index, active: index === activeIdx }))
  }
  const maxStart = Math.max(0, list.length - windowSize)
  const start = Math.max(0, Math.min(activeIdx, maxStart))
  return list.slice(start, start + windowSize).map((slot, offset) => ({
    slot,
    index: start + offset,
    active: start + offset === activeIdx
  }))
})

function formatFlightGate(terminal: string | undefined, gate: string | undefined): string {
  if (terminal && gate) return `${terminal} · ${gate}`
  return gate || terminal || ''
}

function formatFlightTiming(
  remainingText: string | undefined,
  etaText: string | undefined
): string {
  if (remainingText && etaText) return `${remainingText} · ${etaText}`
  return remainingText || etaText || ''
}
</script>

<template>
  <div class="LauncherWidgetBody" :class="[`is-density-${density}`, { 'is-animated': animated }]">
    <!-- Loading skeleton mirroring exact fixed card interior (zero height jump) -->
    <div
      v-if="isLoading"
      class="WidgetBody-Skeleton"
      role="status"
      :aria-label="t('corebox.widgets.status.loading')"
    >
      <TxSkeleton :loading="true" variant="rect" width="52%" :height="14" :radius="4" />
      <TxSkeleton :loading="true" variant="rect" width="88%" :height="10" :radius="4" />
    </div>

    <!-- 1. Clocks -->
    <div v-else-if="body?.kind === 'clocks'" class="WidgetBody-Clocks">
      <template v-if="body.items.length > 0">
        <div v-for="clock in body.items.slice(0, 3)" :key="clock.id" class="WidgetClock-Row">
          <span class="WidgetClock-City">
            <i
              v-if="clock.isNight !== undefined"
              class="WidgetClock-DayIcon"
              :class="clock.isNight ? 'i-ri-moon-clear-line' : 'i-ri-sun-line'"
              aria-hidden="true"
            />
            <span class="WidgetText-Truncate">{{ clock.city }}</span>
          </span>
          <span class="WidgetClock-Right">
            <span v-if="isWide && clock.offsetText" class="WidgetClock-Meta">
              {{ clock.offsetText }}
            </span>
            <span v-if="isWide && clock.dateText" class="WidgetClock-Meta">
              {{ clock.dateText }}
            </span>
            <span class="WidgetClock-Time WidgetNum">
              {{ clock.timeText }}
              <span v-if="clock.periodText" class="WidgetClock-Period">{{ clock.periodText }}</span>
            </span>
          </span>
        </div>
      </template>
      <div v-else class="WidgetBody-EmptyLine">
        {{ t('corebox.widgets.body.noItems') }}
      </div>
    </div>

    <!-- 2. Sparkline -->
    <div
      v-else-if="body?.kind === 'sparkline'"
      class="WidgetBody-Sparkline"
      :class="toneClass(body.tone)"
    >
      <div class="WidgetSparkline-Header">
        <span class="WidgetSparkline-Primary WidgetNum">{{ body.primaryValue }}</span>
        <span v-if="body.secondaryText" class="WidgetSparkline-Secondary WidgetNum">
          {{ body.secondaryText }}
        </span>
        <span
          v-if="isWide && (body.detailKey || body.detailText)"
          class="WidgetSparkline-Detail WidgetText-Truncate"
        >
          {{ resolveText(body.detailKey, body.detailParams, body.detailText) }}
        </span>
      </div>
      <svg
        v-if="singleSparkline.hasData"
        class="WidgetSparkline-Svg"
        viewBox="0 0 100 28"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <polygon class="WidgetSparkline-Area" :points="singleSparkline.areaPoints" />
        <polyline class="WidgetSparkline-Line" :points="singleSparkline.linePoints" />
      </svg>
    </div>

    <!-- 3. Dual Sparkline (Network Speed) -->
    <div v-else-if="body?.kind === 'dual-sparkline'" class="WidgetBody-DualSparkline">
      <div class="WidgetDual-Metrics">
        <div class="WidgetDual-Row" :class="toneClass(body.primary.tone ?? 'success')">
          <span class="WidgetDual-Dot" aria-hidden="true" />
          <span class="WidgetDual-Label">
            {{
              resolveText(
                body.primary.labelKey,
                undefined,
                body.primary.label || t('corebox.widgets.body.download')
              )
            }}
          </span>
          <span class="WidgetDual-Value WidgetNum">{{ body.primary.valueText }}</span>
        </div>
        <div class="WidgetDual-Row" :class="toneClass(body.secondary.tone ?? 'primary')">
          <span class="WidgetDual-Dot" aria-hidden="true" />
          <span class="WidgetDual-Label">
            {{
              resolveText(
                body.secondary.labelKey,
                undefined,
                body.secondary.label || t('corebox.widgets.body.upload')
              )
            }}
          </span>
          <span class="WidgetDual-Value WidgetNum">{{ body.secondary.valueText }}</span>
        </div>
        <div
          v-if="isWide && body.interfaceSummary"
          class="WidgetDual-Interface WidgetText-Truncate"
        >
          {{ body.interfaceSummary }}
        </div>
      </div>
      <svg
        v-if="dualPrimarySparkline.hasData || dualSecondarySparkline.hasData"
        class="WidgetDual-Svg"
        viewBox="0 0 100 24"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <polyline
          v-if="dualPrimarySparkline.hasData"
          class="WidgetSparkline-Line"
          :class="toneClass(body.primary.tone ?? 'success')"
          :points="dualPrimarySparkline.linePoints"
        />
        <polyline
          v-if="dualSecondarySparkline.hasData"
          class="WidgetSparkline-Line is-dashed"
          :class="toneClass(body.secondary.tone ?? 'primary')"
          :points="dualSecondarySparkline.linePoints"
        />
      </svg>
    </div>

    <!-- 4. Session (QuickOps Pomodoro / Timer / Keep-Awake) -->
    <div
      v-else-if="body?.kind === 'session'"
      class="WidgetBody-Session"
      :class="toneClass(body.tone)"
    >
      <template v-if="body.state === 'idle' && body.sessionKind === 'idle'">
        <div class="WidgetBody-EmptyLine">
          <i class="i-ri-play-circle-line WidgetSession-EmptyIcon" aria-hidden="true" />
          <span class="WidgetText-Truncate">
            {{
              resolveText(
                body.phaseLabelKey,
                undefined,
                body.phaseLabel || t('corebox.widgets.body.noActiveSession')
              )
            }}
          </span>
        </div>
      </template>
      <template v-else>
        <div class="WidgetSession-Top">
          <i
            class="WidgetSession-Icon"
            :class="SESSION_KIND_ICONS[body.sessionKind] ?? 'i-ri-timer-flash-line'"
            aria-hidden="true"
          />
          <span class="WidgetSession-Time WidgetNum">{{ body.timeText }}</span>
          <span
            v-if="body.phaseLabelKey || body.phaseLabel"
            class="WidgetSession-Phase WidgetText-Truncate"
          >
            {{ resolveText(body.phaseLabelKey, undefined, body.phaseLabel) }}
          </span>
          <span
            class="WidgetSession-StateGlyph"
            :class="body.state === 'running' ? 'i-ri-pause-fill' : 'i-ri-play-fill'"
            aria-hidden="true"
          />
        </div>
        <div v-if="body.progress !== undefined" class="WidgetProgress-Track" aria-hidden="true">
          <div
            class="WidgetProgress-Fill"
            :style="{ width: `${clampProgressPercent(body.progress)}%` }"
          />
        </div>
      </template>
    </div>

    <!-- 5. List (Floating Notes / AI Sessions / Generic List) -->
    <div
      v-else-if="body?.kind === 'list'"
      class="WidgetBody-List"
      :class="{
        'has-header-badge':
          typeof body.headerBadgeCount === 'number' &&
          body.headerBadgeCount > 0 &&
          Boolean(body.headerBadgeKey)
      }"
    >
      <div
        v-if="
          typeof body.headerBadgeCount === 'number' &&
          body.headerBadgeCount > 0 &&
          body.headerBadgeKey
        "
        class="WidgetList-HeaderBadgeRow"
      >
        <span
          class="WidgetBadge WidgetList-HeaderBadge WidgetNum"
          :class="toneClass(body.headerBadgeTone)"
          data-testid="widget-list-header-badge"
        >
          {{ resolveText(body.headerBadgeKey, { count: body.headerBadgeCount }) }}
        </span>
      </div>
      <template v-if="body.items.length > 0">
        <div v-for="entry in body.items.slice(0, 2)" :key="entry.id" class="WidgetList-Row">
          <span class="WidgetList-Title WidgetText-Truncate">
            {{
              entry.maskedTitleKey
                ? resolveText(entry.maskedTitleKey, undefined, t('corebox.widgets.maskedTitle'))
                : entry.title
            }}
          </span>
          <span
            v-if="entry.badgeKey || entry.badgeText"
            class="WidgetBadge"
            :class="toneClass(entry.badgeTone)"
          >
            {{ resolveText(entry.badgeKey, undefined, entry.badgeText) }}
          </span>
          <span v-else-if="!isCompact && entry.metaText" class="WidgetList-Meta WidgetNum">
            {{ entry.metaText }}
          </span>
        </div>
      </template>
      <div v-else class="WidgetBody-EmptyLine">
        {{ resolveText(body.emptyMessageKey, undefined, t('corebox.widgets.body.noItems')) }}
      </div>
    </div>

    <!-- 6. Gauge (AI Usage / Ring Progress) -->
    <div
      v-else-if="body?.kind === 'gauge'"
      class="WidgetBody-Gauge"
      :class="toneClass(body.tone ?? 'primary')"
    >
      <svg class="WidgetGauge-Svg" viewBox="0 0 36 36" aria-hidden="true">
        <circle class="WidgetGauge-Track" cx="18" cy="18" :r="gaugeGeometry.radius" />
        <circle
          v-if="gaugeGeometry.clampedPercent !== null"
          class="WidgetGauge-Arc"
          cx="18"
          cy="18"
          :r="gaugeGeometry.radius"
          :stroke-dasharray="gaugeGeometry.circumference"
          :stroke-dashoffset="gaugeGeometry.dashOffset"
        />
      </svg>
      <div class="WidgetGauge-Info">
        <div class="WidgetGauge-Top">
          <span class="WidgetGauge-Value WidgetNum">{{ body.valueText }}</span>
          <span
            v-if="body.periodLabelKey || body.periodLabel"
            class="WidgetGauge-Period WidgetText-Truncate"
          >
            {{ resolveText(body.periodLabelKey, undefined, body.periodLabel) }}
          </span>
        </div>
        <div
          v-if="body.detailKey || body.detailText || (isWide && body.resetText)"
          class="WidgetGauge-Sub WidgetText-Truncate"
        >
          <span>{{ resolveText(body.detailKey, body.detailParams, body.detailText) }}</span>
          <span v-if="isWide && body.resetText" class="WidgetGauge-Reset WidgetNum">
            · {{ body.resetText }}
          </span>
        </div>
      </div>
    </div>

    <!-- 7. Agenda (Next Meeting / Calendar) -->
    <div v-else-if="body?.kind === 'agenda'" class="WidgetBody-Agenda">
      <template v-if="body.items.length > 0">
        <div
          v-for="evt in body.items.slice(0, isWide ? 2 : 1)"
          :key="evt.id"
          class="WidgetAgenda-Row"
          :class="toneClass(evt.calendarTone ?? (evt.inProgress ? 'success' : 'primary'))"
        >
          <span class="WidgetAgenda-Bar" aria-hidden="true" />
          <div class="WidgetAgenda-Main">
            <div class="WidgetAgenda-Top">
              <span class="WidgetAgenda-Time WidgetNum">{{ evt.timeText }}</span>
              <span v-if="evt.countdownText" class="WidgetBadge is-tone-primary WidgetNum">
                {{ evt.countdownText }}
              </span>
              <i
                v-if="evt.hasMeetingLink"
                class="WidgetAgenda-MeetingIcon"
                :class="
                  MEETING_PROVIDER_ICONS[evt.meetingProvider ?? 'other'] ?? 'i-ri-video-chat-line'
                "
                aria-hidden="true"
              />
            </div>
            <div class="WidgetAgenda-Title WidgetText-Truncate">
              {{
                evt.maskedTitleKey
                  ? resolveText(evt.maskedTitleKey, undefined, t('corebox.widgets.maskedTitle'))
                  : evt.title
              }}
            </div>
          </div>
        </div>
      </template>
      <div v-else class="WidgetBody-EmptyLine">
        {{
          resolveText(body.emptyMessageKey, undefined, t('corebox.widgets.body.noUpcomingEvents'))
        }}
      </div>
    </div>

    <!-- 8. Media (Now Playing) -->
    <div v-else-if="body?.kind === 'media'" class="WidgetBody-Media">
      <template v-if="body.title">
        <img
          v-if="body.artworkUrl"
          :src="body.artworkUrl"
          :alt="body.title"
          class="WidgetMedia-Artwork"
        />
        <div v-else class="WidgetMedia-ArtworkFallback" aria-hidden="true">
          <i class="i-ri-music-2-line" />
        </div>
        <div class="WidgetMedia-Info">
          <div class="WidgetMedia-TitleRow">
            <span class="WidgetMedia-Title WidgetText-Truncate">{{ body.title }}</span>
            <span
              v-if="isWide"
              class="WidgetMedia-Transport"
              data-testid="widget-media-transport"
              aria-hidden="true"
            >
              <i
                class="WidgetMedia-ControlIcon i-ri-skip-back-fill"
                :class="{ 'is-disabled': body.canPrevious === false }"
              />
              <span class="WidgetMedia-PlayPill" :class="{ 'is-playing': body.playing }">
                <i :class="body.playing ? 'i-ri-pause-fill' : 'i-ri-play-fill'" />
              </span>
              <i
                class="WidgetMedia-ControlIcon i-ri-skip-forward-fill"
                :class="{ 'is-disabled': body.canNext === false }"
              />
            </span>
            <span
              v-else
              class="WidgetMedia-PlayPill"
              :class="{ 'is-playing': body.playing }"
              data-testid="widget-media-state"
              aria-hidden="true"
            >
              <i :class="body.playing ? 'i-ri-pause-fill' : 'i-ri-play-fill'" />
            </span>
          </div>
          <div
            v-if="
              body.artist ||
              body.album ||
              body.appName ||
              (isWide && formatMediaTimeRange(body.positionSec, body.durationSec))
            "
            class="WidgetMedia-SubRow"
          >
            <span
              v-if="body.artist || body.album || body.appName"
              class="WidgetMedia-Artist WidgetText-Truncate"
            >
              {{ body.artist || body.album || body.appName }}
            </span>
            <span
              v-if="isWide && formatMediaTimeRange(body.positionSec, body.durationSec)"
              class="WidgetMedia-Time WidgetNum"
              data-testid="widget-media-time"
            >
              {{ formatMediaTimeRange(body.positionSec, body.durationSec) }}
            </span>
          </div>
          <div
            v-if="isWide && body.progress !== undefined"
            class="WidgetProgress-Track is-tone-primary"
            data-testid="widget-media-progress"
            aria-hidden="true"
          >
            <div
              class="WidgetProgress-Fill"
              :style="{ width: `${clampProgressPercent(body.progress)}%` }"
            />
          </div>
        </div>
      </template>
      <div v-else class="WidgetBody-EmptyLine">
        <i class="i-ri-music-2-line WidgetMedia-EmptyIcon" aria-hidden="true" />
        <span class="WidgetText-Truncate">{{ t('corebox.widgets.body.nothingPlaying') }}</span>
      </div>
    </div>

    <!-- 9. Weather -->
    <div v-else-if="body?.kind === 'weather'" class="WidgetBody-Weather">
      <div class="WidgetWeather-Main">
        <span class="WidgetWeather-IconWrap" aria-hidden="true">
          <i
            class="WidgetWeather-Icon"
            :class="resolveWeatherIcon(body.conditionIcon)"
            data-testid="widget-weather-icon"
          />
        </span>
        <span class="WidgetWeather-Temp WidgetNum">{{ body.tempText }}</span>
        <div class="WidgetWeather-Meta">
          <span class="WidgetWeather-City WidgetText-Truncate">{{ body.city }}</span>
          <span
            v-if="
              body.highLowText ||
              (isWide && body.feelsLikeText) ||
              body.conditionKey ||
              body.conditionText
            "
            class="WidgetWeather-Sub WidgetText-Truncate WidgetNum"
          >
            <template v-if="isWide && body.highLowText && body.feelsLikeText">
              <span>{{ body.highLowText }}</span>
              <span data-testid="widget-weather-feels-like"> · {{ body.feelsLikeText }}</span>
            </template>
            <template v-else-if="isWide && body.feelsLikeText">
              <span data-testid="widget-weather-feels-like">{{ body.feelsLikeText }}</span>
            </template>
            <template v-else>
              {{
                body.highLowText || resolveText(body.conditionKey, undefined, body.conditionText)
              }}
            </template>
          </span>
        </div>
      </div>
      <div v-if="isWide && visibleWeatherHours.length > 0" class="WidgetWeather-HourlyCol">
        <div class="WidgetWeather-Hourly">
          <div
            v-for="entry in visibleWeatherHours"
            :key="`${entry.index}-${entry.slot.timeText}`"
            class="WidgetWeather-Hour"
            :class="{ 'is-active': entry.active }"
          >
            <span class="WidgetWeather-HourTime WidgetNum">{{ entry.slot.timeText }}</span>
            <span class="WidgetWeather-HourTemp WidgetNum">{{ entry.slot.tempText }}</span>
          </div>
        </div>
        <div
          v-if="body.hourly && body.hourly.length > 1"
          class="WidgetWeather-Dots"
          data-testid="widget-weather-dots"
          aria-hidden="true"
        >
          <span
            v-for="(_, dotIdx) in body.hourly.slice(0, 6)"
            :key="dotIdx"
            class="WidgetWeather-Dot"
            :class="{ 'is-active': dotIdx === weatherActiveHourIndex }"
          />
        </div>
      </div>
    </div>

    <!-- 10. Flight -->
    <div
      v-else-if="body?.kind === 'flight'"
      class="WidgetBody-Flight"
      :class="toneClass(body.tone ?? 'info')"
    >
      <template v-if="isWide">
        <div class="WidgetFlight-WideRoute">
          <div class="WidgetFlight-Endpoint">
            <span class="WidgetFlight-Route WidgetNum">{{ body.originCode }}</span>
            <span
              v-if="body.originTimeText"
              class="WidgetFlight-Clock WidgetNum"
              data-testid="widget-flight-origin-time"
            >
              {{ body.originTimeText }}
            </span>
          </div>

          <div class="WidgetFlight-TrackWrap" data-testid="widget-flight-track" aria-hidden="true">
            <div class="WidgetFlight-TrackInner">
              <div class="WidgetFlight-TrackLine">
                <div
                  v-if="body.progress !== undefined"
                  class="WidgetFlight-TrackFill"
                  :style="{ width: `${clampProgressPercent(body.progress)}%` }"
                />
              </div>
              <i
                class="WidgetFlight-Plane i-ri-plane-fill"
                data-testid="widget-flight-plane"
                :style="{
                  left: `${body.progress !== undefined ? clampProgressPercent(body.progress) : 50}%`
                }"
              />
            </div>
          </div>

          <div class="WidgetFlight-Endpoint is-dest">
            <span
              v-if="body.destinationTimeText"
              class="WidgetFlight-Clock WidgetNum"
              data-testid="widget-flight-destination-time"
            >
              {{ body.destinationTimeText }}
            </span>
            <span class="WidgetFlight-Route WidgetNum">{{ body.destinationCode }}</span>
          </div>
        </div>

        <div class="WidgetFlight-WideMeta">
          <span class="WidgetFlight-Number WidgetNum">{{ body.flightNumber }}</span>
          <span
            v-if="body.statusKey || body.statusText"
            class="WidgetFlight-Status WidgetText-Truncate"
          >
            {{ resolveText(body.statusKey, undefined, body.statusText) }}
          </span>
          <span
            v-if="formatFlightGate(body.terminal, body.gate)"
            class="WidgetBadge WidgetNum"
            :class="toneClass(body.tone ?? 'info')"
            data-testid="widget-flight-gate"
          >
            {{ formatFlightGate(body.terminal, body.gate) }}
          </span>
          <span
            v-if="formatFlightTiming(body.remainingText, body.etaText)"
            class="WidgetFlight-Timing WidgetNum WidgetText-Truncate"
            data-testid="widget-flight-timing"
          >
            {{ formatFlightTiming(body.remainingText, body.etaText) }}
          </span>
        </div>
      </template>

      <template v-else>
        <div class="WidgetFlight-Top">
          <span class="WidgetFlight-Route WidgetNum">
            {{ body.originCode }} → {{ body.destinationCode }}
          </span>
          <span
            v-if="formatFlightGate(body.terminal, body.gate)"
            class="WidgetBadge WidgetNum"
            :class="toneClass(body.tone ?? 'info')"
            data-testid="widget-flight-gate"
          >
            {{ formatFlightGate(body.terminal, body.gate) }}
          </span>
        </div>
        <div class="WidgetFlight-Sub WidgetText-Truncate WidgetNum">
          <span v-if="body.statusKey || body.statusText">
            {{ resolveText(body.statusKey, undefined, body.statusText) }}
          </span>
          <span v-else>{{ body.flightNumber }}</span>
          <span v-if="body.remainingText"> · {{ body.remainingText }}</span>
          <span v-else-if="body.etaText"> · {{ body.etaText }}</span>
        </div>
      </template>
    </div>

    <!-- 11. Metric (Generic Plugin / Host Metric) -->
    <div
      v-else-if="body?.kind === 'metric'"
      class="WidgetBody-Metric"
      :class="toneClass(body.tone)"
    >
      <div class="WidgetMetric-Top">
        <span class="WidgetMetric-Value WidgetNum">{{ body.value }}</span>
        <span v-if="body.unit" class="WidgetMetric-Unit">{{ body.unit }}</span>
        <span v-if="body.trend" class="WidgetMetric-Trend">
          <i :class="TREND_ICONS[body.trend]" aria-hidden="true" />
          <span v-if="body.trendText" class="WidgetNum">{{ body.trendText }}</span>
        </span>
      </div>
      <div
        v-if="body.labelKey || body.label || body.sublabelKey || body.sublabel"
        class="WidgetMetric-Label WidgetText-Truncate"
      >
        {{
          resolveText(body.labelKey, undefined, body.label) ||
          resolveText(body.sublabelKey, body.sublabelParams, body.sublabel)
        }}
      </div>
      <div v-if="body.progress !== undefined" class="WidgetProgress-Track" aria-hidden="true">
        <div
          class="WidgetProgress-Fill"
          :style="{ width: `${clampProgressPercent(body.progress)}%` }"
        />
      </div>
    </div>

    <!-- 12. Status (Degraded / Unavailable / Permission Required / Empty / Info) -->
    <div
      v-else-if="body?.kind === 'status'"
      class="WidgetBody-Status"
      :class="
        toneClass(body.tone ?? (body.state === 'permission-required' ? 'warning' : 'default'))
      "
    >
      <i
        class="WidgetStatus-Icon"
        :class="resolveStatusIcon(body.state, body.icon)"
        aria-hidden="true"
      />
      <div class="WidgetStatus-Text">
        <div class="WidgetStatus-Title WidgetText-Truncate">
          {{ resolveText(body.titleKey, undefined, body.title) || statusFallbackTitle }}
        </div>
        <div
          v-if="body.messageKey || body.message || reasonMessageKey"
          class="WidgetStatus-Message WidgetText-Truncate"
        >
          {{
            resolveText(
              body.messageKey ?? reasonMessageKey,
              body.messageParams ?? reasonMessageParams,
              body.message
            )
          }}
        </div>
      </div>
      <span
        v-if="isWide && (body.ctaLabelKey || body.ctaLabel)"
        class="WidgetBadge is-tone-primary"
      >
        {{ resolveText(body.ctaLabelKey, undefined, body.ctaLabel) }}
      </span>
    </div>
  </div>
</template>

<style scoped lang="scss">
.LauncherWidgetBody {
  display: flex;
  flex-direction: column;
  justify-content: center;
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  --widget-tone: var(--tx-color-primary);
  --widget-tone-tint: var(--tx-color-primary-light-9);
}

.is-tone-default {
  --widget-tone: var(--tx-text-color-regular);
  --widget-tone-tint: var(--tx-fill-color);
}

.is-tone-primary {
  --widget-tone: var(--tx-color-primary);
  --widget-tone-tint: var(--tx-color-primary-light-9);
}

.is-tone-success {
  --widget-tone: var(--tx-color-success);
  --widget-tone-tint: var(--tx-color-success-light-9);
}

.is-tone-warning {
  --widget-tone: var(--tx-color-warning);
  --widget-tone-tint: var(--tx-color-warning-light-9);
}

.is-tone-danger {
  --widget-tone: var(--tx-color-danger);
  --widget-tone-tint: var(--tx-color-danger-light-9);
}

.is-tone-info {
  --widget-tone: var(--tx-color-info);
  --widget-tone-tint: var(--tx-color-info-light-9);
}

.WidgetNum {
  font-variant-numeric: tabular-nums;
}

.WidgetText-Truncate {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.WidgetBody-Skeleton {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
  width: 100%;
}

.WidgetBody-EmptyLine {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
  min-width: 0;
}

.WidgetBadge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 5px;
  border-radius: 6px;
  background-color: var(--widget-tone-tint);
  color: color-mix(in srgb, var(--widget-tone) 50%, var(--tx-text-color-primary));
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}

.WidgetProgress-Track {
  width: 100%;
  height: 3px;
  border-radius: 999px;
  background-color: var(--tx-fill-color);
  overflow: hidden;
}

.WidgetProgress-Fill {
  height: 100%;
  border-radius: 999px;
  background-color: var(--widget-tone);
}

/* 1. Clocks */
.WidgetBody-Clocks {
  display: flex;
  flex-direction: column;
  gap: 1px;
  width: 100%;
}

.WidgetClock-Row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
  line-height: 14px;
}

.WidgetClock-City {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  color: var(--tx-text-color-regular);
}

.WidgetClock-DayIcon {
  flex: none;
  font-size: 10px;
  color: var(--tx-text-color-secondary);
}

.WidgetClock-Right {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  flex: none;
}

.WidgetClock-Meta {
  font-size: 10px;
  color: var(--tx-text-color-secondary);
}

.WidgetClock-Time {
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.WidgetClock-Period {
  font-size: 9px;
  font-weight: 500;
  color: var(--tx-text-color-secondary);
}

/* 2. Sparkline */
.WidgetBody-Sparkline {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 3px;
  width: 100%;
}

.WidgetSparkline-Header {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}

.WidgetSparkline-Primary {
  font-size: 14px;
  font-weight: 600;
  line-height: 16px;
  color: var(--tx-text-color-primary);
  flex: none;
}

.WidgetSparkline-Secondary,
.WidgetSparkline-Detail {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.WidgetSparkline-Detail {
  margin-left: auto;
}

.WidgetSparkline-Svg {
  width: 100%;
  height: 24px;
  display: block;
}

.WidgetSparkline-Area {
  fill: color-mix(in srgb, var(--widget-tone) 16%, transparent);
}

.WidgetSparkline-Line {
  fill: none;
  stroke: var(--widget-tone);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;

  &.is-dashed {
    stroke-dasharray: 3 2;
  }
}

/* 3. Dual Sparkline */
.WidgetBody-DualSparkline {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.WidgetDual-Metrics {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 auto;
  min-width: 0;
}

.WidgetDual-Row {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  line-height: 14px;
  min-width: 0;
}

.WidgetDual-Dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background-color: var(--widget-tone);
  flex: none;
}

.WidgetDual-Label {
  color: var(--tx-text-color-secondary);
  flex: none;
}

.WidgetDual-Value {
  font-weight: 600;
  color: var(--tx-text-color-primary);
  margin-left: auto;
}

.WidgetDual-Interface {
  font-size: 10px;
  color: var(--tx-text-color-secondary);
}

.WidgetDual-Svg {
  width: 44%;
  max-width: 96px;
  height: 28px;
  flex: none;
}

/* 4. Session */
.WidgetBody-Session {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.WidgetSession-Top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.WidgetSession-Icon,
.WidgetSession-EmptyIcon {
  flex: none;
  font-size: 14px;
  color: var(--widget-tone);
}

.WidgetSession-Time {
  font-size: 14px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
  flex: none;
}

.WidgetSession-Phase {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.WidgetSession-StateGlyph {
  margin-left: auto;
  flex: none;
  font-size: 12px;
  color: var(--tx-text-color-regular);
}

/* 5. List */
.WidgetBody-List {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;

  &.has-header-badge {
    gap: 1px;

    .WidgetList-Row {
      font-size: 11px;
      line-height: 13px;
    }
  }
}

.WidgetList-HeaderBadgeRow {
  display: flex;
  align-items: center;
  min-width: 0;
}

.WidgetList-HeaderBadge {
  height: 14px;
  font-size: 10px;
}

.WidgetList-Row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  line-height: 16px;
}

.WidgetList-Title {
  color: var(--tx-text-color-primary);
  font-weight: 500;
}

.WidgetList-Meta {
  flex: none;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

/* 6. Gauge */
.WidgetBody-Gauge {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.WidgetGauge-Svg {
  width: 34px;
  height: 34px;
  flex: none;
  transform: rotate(-90deg);
}

.WidgetGauge-Track {
  fill: none;
  stroke: var(--tx-fill-color);
  stroke-width: 3.5;
}

.WidgetGauge-Arc {
  fill: none;
  stroke: var(--widget-tone);
  stroke-width: 3.5;
  stroke-linecap: round;
}

.WidgetGauge-Info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.WidgetGauge-Top {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}

.WidgetGauge-Value {
  font-size: 14px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
  flex: none;
}

.WidgetGauge-Period,
.WidgetGauge-Sub {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

/* 7. Agenda */
.WidgetBody-Agenda {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
}

.WidgetAgenda-Row {
  display: flex;
  align-items: stretch;
  gap: 6px;
  min-width: 0;
}

.WidgetAgenda-Bar {
  width: 3px;
  border-radius: 999px;
  background-color: var(--widget-tone);
  flex: none;
}

.WidgetAgenda-Main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1 1 auto;
}

.WidgetAgenda-Top {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.WidgetAgenda-Time {
  font-size: 11px;
  font-weight: 600;
  color: var(--tx-text-color-regular);
}

.WidgetAgenda-MeetingIcon {
  margin-left: auto;
  flex: none;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.WidgetAgenda-Title {
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-primary);
}

/* 8. Media */
.WidgetBody-Media {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.WidgetMedia-Artwork,
.WidgetMedia-ArtworkFallback {
  width: 34px;
  height: 34px;
  border-radius: 6px;
  flex: none;
  object-fit: cover;
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
}

.WidgetMedia-ArtworkFallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background-color: var(--tx-fill-color);
  color: var(--tx-text-color-secondary);
  font-size: 15px;
}

.WidgetMedia-EmptyIcon {
  flex: none;
  font-size: 14px;
  color: var(--tx-text-color-secondary);
}

.WidgetMedia-Info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.WidgetMedia-TitleRow {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.WidgetMedia-Title {
  font-size: 12px;
  font-weight: 600;
  line-height: 15px;
  color: var(--tx-text-color-primary);
}

.WidgetMedia-Transport {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.WidgetMedia-ControlIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--tx-text-color-regular);

  &.is-disabled {
    opacity: 0.35;
  }
}

.WidgetMedia-PlayPill {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  flex: none;
  font-size: 10px;
  background-color: var(--tx-fill-color);
  color: var(--tx-text-color-regular);

  &.is-playing {
    background-color: var(--tx-color-primary-light-9);
    color: color-mix(in srgb, var(--tx-color-primary) 55%, var(--tx-text-color-primary));
  }
}

.WidgetMedia-Transport .WidgetMedia-PlayPill {
  margin-left: 0;
}

.WidgetMedia-SubRow {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.WidgetMedia-Artist {
  font-size: 11px;
  line-height: 14px;
  color: var(--tx-text-color-secondary);
}

.WidgetMedia-Time {
  flex: none;
  font-size: 10px;
  line-height: 13px;
  color: var(--tx-text-color-secondary);
}

/* 9. Weather */
.WidgetBody-Weather {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.WidgetWeather-Main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.WidgetWeather-IconWrap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background-color: var(--tx-color-primary-light-9);
  color: color-mix(in srgb, var(--tx-color-primary) 55%, var(--tx-text-color-primary));
  font-size: 14px;
}

.WidgetWeather-Icon {
  display: inline-flex;
}

.WidgetWeather-Temp {
  font-size: 14px;
  font-weight: 600;
  line-height: 18px;
  color: var(--tx-text-color-primary);
  flex: none;
}

.WidgetWeather-Meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}

.WidgetWeather-City {
  font-size: 12px;
  font-weight: 500;
  line-height: 15px;
  color: var(--tx-text-color-primary);
}

.WidgetWeather-Sub {
  font-size: 11px;
  line-height: 14px;
  color: var(--tx-text-color-secondary);
}

.WidgetWeather-HourlyCol {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  flex: none;
}

.WidgetWeather-Hourly {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.WidgetWeather-Hour {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 1px 4px;
  border-radius: 5px;
  font-size: 10px;
  line-height: 12px;
  color: var(--tx-text-color-secondary);

  &.is-active {
    background-color: var(--tx-color-primary-light-9);
    color: color-mix(in srgb, var(--tx-color-primary) 55%, var(--tx-text-color-primary));
  }
}

.WidgetWeather-HourTime {
  font-size: 9px;
}

.WidgetWeather-HourTemp {
  font-weight: 500;
  color: var(--tx-text-color-regular);
}

.WidgetWeather-Hour.is-active .WidgetWeather-HourTemp {
  color: color-mix(in srgb, var(--tx-color-primary) 55%, var(--tx-text-color-primary));
}

.WidgetWeather-Dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding-right: 2px;
}

.WidgetWeather-Dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background-color: var(--tx-border-color);

  &.is-active {
    width: 10px;
    border-radius: 999px;
    background-color: var(--tx-color-primary);
  }
}

/* 10. Flight */
.WidgetBody-Flight {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
}

.WidgetFlight-Top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.WidgetFlight-WideRoute {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 18px;
}

.WidgetFlight-Endpoint {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  flex: none;
}

.WidgetFlight-Route {
  font-size: 13px;
  font-weight: 600;
  line-height: 16px;
  color: var(--tx-text-color-primary);
}

.WidgetFlight-Clock {
  font-size: 11px;
  font-weight: 500;
  line-height: 14px;
  color: var(--tx-text-color-regular);
}

.WidgetFlight-TrackWrap {
  flex: 1 1 auto;
  min-width: 28px;
  display: flex;
  align-items: center;
  height: 14px;
}

.WidgetFlight-TrackInner {
  position: relative;
  width: 100%;
  margin: 0 5px;
  display: flex;
  align-items: center;
}

.WidgetFlight-TrackLine {
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background-color: var(--tx-fill-color);
  overflow: hidden;
}

.WidgetFlight-TrackFill {
  height: 100%;
  border-radius: 999px;
  background-color: var(--widget-tone);
}

.WidgetFlight-Plane {
  position: absolute;
  top: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--widget-tone);
  transform: translate(-50%, -50%) rotate(90deg);
}

.WidgetFlight-WideMeta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 16px;
}

.WidgetFlight-Number {
  flex: none;
  font-size: 11px;
  font-weight: 500;
  color: var(--tx-text-color-regular);
}

.WidgetFlight-Status {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.WidgetFlight-Timing {
  margin-left: auto;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.WidgetFlight-Sub {
  font-size: 11px;
  line-height: 14px;
  color: var(--tx-text-color-secondary);
}

/* 11. Metric */
.WidgetBody-Metric {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  min-width: 0;
}

.WidgetMetric-Top {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}

.WidgetMetric-Value {
  font-size: 14px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.WidgetMetric-Unit,
.WidgetMetric-Label {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.WidgetMetric-Trend {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 11px;
  color: var(--widget-tone);
}

/* 12. Status */
.WidgetBody-Status {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.WidgetStatus-Icon {
  flex: none;
  font-size: 15px;
  color: var(--widget-tone);
}

.WidgetStatus-Text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1 1 auto;
}

.WidgetStatus-Title {
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-primary);
}

.WidgetStatus-Message {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}
</style>
