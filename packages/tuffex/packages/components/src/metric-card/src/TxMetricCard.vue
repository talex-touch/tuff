<script setup lang="ts">
import type { PropType } from 'vue'
import type { TxCardBackground, TxCardRefractionTone, TxCardShadow } from '../../card/src/types'
import type {
  MetricCardChart,
  MetricCardDelta,
  MetricCardDeltaDirection,
  MetricCardDeltaTone,
  MetricCardEmits,
  MetricCardProps,
  MetricCardScopeLegend,
  MetricCardSize,
  MetricCardTone,
} from './types'
import { computed, ref, useId } from 'vue'
import { useTxSurface } from '../../../../utils/surface-provider'
import TxCard from '../../card/src/TxCard.vue'
import TxSkeleton from '../../skeleton/src/TxSkeleton.vue'
import { buildChartGeometry, formatCompactNumber, nearestPointIndex } from './geometry'

defineOptions({ name: 'TxMetricCard' })

const props = defineProps({
  title: { type: String, required: true as const },
  value: { type: [Number, String] as PropType<number | string>, required: true as const },
  unit: { type: String, default: undefined },
  meta: { type: String, default: undefined },
  scope: { type: String, default: undefined },
  scopeLegend: { type: Object as PropType<MetricCardScopeLegend>, default: undefined },
  icon: { type: String, default: undefined },
  tone: { type: String as PropType<MetricCardTone>, default: 'primary' },
  accentColor: { type: String, default: undefined },
  delta: { type: Object as PropType<MetricCardDelta>, default: undefined },
  chart: { type: Object as PropType<MetricCardChart>, default: undefined },
  size: { type: String as PropType<MetricCardSize>, default: 'md' },
  surface: { type: String as PropType<TxCardBackground>, default: undefined },
  shadow: { type: String as PropType<TxCardShadow>, default: 'none' },
  specular: { type: Boolean, default: undefined },
  refractionTone: { type: String as PropType<TxCardRefractionTone>, default: 'mist' },
  refractionStrength: { type: Number, default: 44 },
  radius: { type: Number, default: 20 },
  clickable: { type: Boolean, default: false },
  showChevron: { type: Boolean, default: undefined },
  disabled: { type: Boolean, default: false },
  loading: { type: Boolean, default: false },
  ariaLabel: { type: String, default: undefined },
} satisfies Record<keyof MetricCardProps, unknown>)

const emit = defineEmits<MetricCardEmits>()

const uid = useId()
const titleId = `tx-mc-title-${uid}`
const gradId = `tx-mc-grad-${uid}`

const svgRef = ref<SVGSVGElement | null>(null)
const hoveredIndex = ref<number | null>(null)

const isInteractiveCard = computed(() => props.clickable && !props.disabled && !props.loading)
const showDrillChevron = computed(() => props.showChevron ?? props.clickable)

const resolvedDeltaDirection = computed<MetricCardDeltaDirection>(() =>
  props.delta?.direction ?? 'up',
)

const resolvedDeltaTone = computed<MetricCardDeltaTone>(() => {
  if (props.delta?.tone)
    return props.delta.tone
  if (resolvedDeltaDirection.value === 'down')
    return 'negative'
  if (resolvedDeltaDirection.value === 'flat')
    return 'neutral'
  return 'positive'
})

const chartGeometry = computed(() =>
  props.chart ? buildChartGeometry(props.chart) : null,
)

const isChartInteractive = computed(() =>
  Boolean(props.chart && (props.chart.interactive ?? true) && !props.disabled && !props.loading && props.chart.series.length > 0),
)

const activePoint = computed(() => {
  if (hoveredIndex.value === null || !chartGeometry.value)
    return null
  return chartGeometry.value.points[hoveredIndex.value] ?? null
})

const activeReadout = computed(() => {
  const pt = activePoint.value
  if (!pt)
    return ''
  const valText = pt.displayValue ?? formatCompactNumber(pt.value)
  const unitSuffix = props.unit ? (props.unit === '%' ? '%' : ` ${props.unit}`) : ''
  return pt.label ? `${pt.label} · ${valText}${unitSuffix}` : `${valText}${unitSuffix}`
})

const formattedHeroValue = computed(() => {
  if (typeof props.value === 'number' && Number.isFinite(props.value))
    return String(props.value)
  return String(props.value)
})

const cardStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {
    '--tx-mc-radius': `${props.radius}px`,
  }
  if (props.accentColor)
    style['--tx-mc-accent'] = props.accentColor
  return style
})

const resolvedSurface = useTxSurface(() => props.surface, { componentName: 'TxMetricCard' })
const resolvedSurfaceMode = computed(() => resolvedSurface.mode.value)

const surfaceRefractionTone = computed(() =>
  resolvedSurface.requestedMode.value === 'refraction' ? props.refractionTone : undefined,
)

const surfaceRefractionStrength = computed(() =>
  resolvedSurface.requestedMode.value === 'refraction' ? props.refractionStrength : undefined,
)

function handleCardClick(ev: MouseEvent): void {
  if (!isInteractiveCard.value)
    return
  emit('click', ev)
}

function setHoveredIndex(index: number | null): void {
  if (hoveredIndex.value === index)
    return
  hoveredIndex.value = index
  if (index === null || !props.chart) {
    emit('pointLeave')
    return
  }
  const point = props.chart.series[index]
  if (point)
    emit('pointHover', { index, point })
}

function onChartPointerMove(ev: PointerEvent): void {
  if (!isChartInteractive.value || !svgRef.value || !chartGeometry.value)
    return
  const rect = svgRef.value.getBoundingClientRect()
  if (rect.width <= 0)
    return
  const svgX = ((ev.clientX - rect.left) / rect.width) * chartGeometry.value.box.viewWidth
  const idx = nearestPointIndex(svgX, chartGeometry.value.points)
  setHoveredIndex(idx)
}

function onChartPointerLeave(): void {
  setHoveredIndex(null)
}

function onChartKeydown(ev: KeyboardEvent): void {
  if (!isChartInteractive.value || !props.chart)
    return
  const count = props.chart.series.length
  if (count === 0)
    return
  if (ev.key === 'Escape') {
    ev.stopPropagation()
    setHoveredIndex(null)
    return
  }
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End')
    return
  ev.preventDefault()
  ev.stopPropagation()
  if (ev.key === 'Home') {
    setHoveredIndex(0)
    return
  }
  if (ev.key === 'End') {
    setHoveredIndex(count - 1)
    return
  }
  const current = hoveredIndex.value ?? props.chart.nowIndex ?? count - 1
  const delta = ev.key === 'ArrowRight' ? 1 : -1
  const next = Math.max(0, Math.min(count - 1, current + delta))
  setHoveredIndex(next)
}

function xTickAnchor(position: number): 'start' | 'middle' | 'end' {
  const box = chartGeometry.value?.box
  if (!box)
    return 'middle'
  if (position <= box.left + 8)
    return 'start'
  if (position >= box.right - 8)
    return 'end'
  return 'middle'
}
</script>

<template>
  <article
    class="tx-metric-card"
    :class="[
      `tx-metric-card--${size}`,
      `tx-metric-card--tone-${tone}`,
      `tx-metric-card--surface-${resolvedSurfaceMode}`,
      {
        'is-clickable': clickable,
        'is-disabled': disabled,
        'is-loading': loading,
        'has-chart': Boolean(chart || $slots.chart),
      },
    ]"
    :style="cardStyle"
    :aria-busy="loading ? 'true' : undefined"
    :aria-label="ariaLabel || undefined"
    :aria-labelledby="ariaLabel ? undefined : titleId"
  >
    <TxCard
      class="tx-metric-card__card"
      variant="solid"
      :background="surface"
      :shadow="shadow"
      :radius="radius"
      :padding="0"
      :refraction-tone="surfaceRefractionTone"
      :refraction-strength="surfaceRefractionStrength"
      :clickable="isInteractiveCard"
      :disabled="disabled"
      :specular="specular"
      :aria-label="isInteractiveCard ? (ariaLabel || title) : undefined"
      @click="handleCardClick"
    >
      <div v-if="loading" class="tx-metric-card__grid tx-metric-card__grid--skeleton" aria-hidden="true">
        <div class="tx-metric-card__primary">
          <TxSkeleton :loading="true" width="42%" height="14px" :radius="6" />
          <TxSkeleton :loading="true" width="58%" height="30px" :radius="8" />
          <TxSkeleton :loading="true" width="76%" height="12px" :radius="6" />
        </div>
        <div class="tx-metric-card__visual">
          <TxSkeleton :loading="true" width="48%" height="12px" :radius="6" />
          <TxSkeleton :loading="true" width="100%" height="76px" :radius="10" />
        </div>
      </div>

      <div v-else class="tx-metric-card__grid">
        <div class="tx-metric-card__primary">
          <div class="tx-metric-card__identity">
            <span v-if="$slots.icon || icon" class="tx-metric-card__icon" aria-hidden="true">
              <slot name="icon">
                <i :class="icon" />
              </slot>
            </span>
            <span :id="titleId" class="tx-metric-card__title">
              <slot name="title">
                {{ title }}
              </slot>
            </span>
          </div>

          <div class="tx-metric-card__metric-row">
            <span class="tx-metric-card__figure">
              <slot name="value">
                <span class="tx-metric-card__value">{{ formattedHeroValue }}</span>
              </slot>
              <span v-if="unit || $slots.unit" class="tx-metric-card__unit">
                <slot name="unit">
                  {{ unit }}
                </slot>
              </span>
            </span>

            <span
              v-if="delta || $slots.delta"
              class="tx-metric-card__delta"
              :class="`tx-metric-card__delta--${resolvedDeltaTone}`"
              :aria-label="delta?.ariaLabel || undefined"
            >
              <slot name="delta">
                <svg
                  class="tx-metric-card__delta-arrow"
                  viewBox="0 0 12 12"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    v-if="resolvedDeltaDirection === 'up'"
                    d="M6 9.5V2.5M6 2.5L3 5.5M6 2.5L9 5.5"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                  <path
                    v-else-if="resolvedDeltaDirection === 'down'"
                    d="M6 2.5V9.5M6 9.5L3 6.5M6 9.5L9 6.5"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                  <path
                    v-else
                    d="M2.5 6H9.5M7 3.5L9.5 6L7 8.5"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
                <span>{{ delta?.value }}</span>
              </slot>
            </span>
          </div>

          <div v-if="meta || $slots.meta" class="tx-metric-card__meta">
            <slot name="meta">
              {{ meta }}
            </slot>
          </div>
        </div>

        <div v-if="chart || $slots.chart || scope || $slots.scope || showDrillChevron" class="tx-metric-card__visual">
          <div class="tx-metric-card__scope-bar">
            <span
              v-if="activeReadout"
              class="tx-metric-card__readout"
              role="status"
              aria-live="polite"
            >
              {{ activeReadout }}
            </span>
            <span v-else-if="scope || scopeLegend || $slots.scope" class="tx-metric-card__scope">
              <slot name="scope">
                <span>{{ scope }}</span>
                <span v-if="scopeLegend" class="tx-metric-card__scope-legend">
                  <span class="tx-metric-card__scope-sep" aria-hidden="true">·</span>
                  <svg class="tx-metric-card__scope-glyph" viewBox="0 0 10 10" aria-hidden="true">
                    <polygon
                      v-if="scopeLegend.shape === 'triangle'"
                      points="5,2 1.5,8.5 8.5,8.5"
                      fill="currentColor"
                    />
                    <circle
                      v-else-if="scopeLegend.shape === 'dot'"
                      cx="5"
                      cy="5"
                      r="2.8"
                      fill="currentColor"
                    />
                    <line
                      v-else
                      x1="1"
                      y1="5"
                      x2="9"
                      y2="5"
                      stroke="currentColor"
                      stroke-width="1.5"
                      stroke-dasharray="2.2 1.8"
                    />
                  </svg>
                  <span>{{ scopeLegend.label }}</span>
                </span>
              </slot>
            </span>

            <svg
              v-if="showDrillChevron"
              class="tx-metric-card__chevron"
              viewBox="0 0 14 14"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M5.25 3.25L9 7L5.25 10.75"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </div>

          <div v-if="$slots.chart" class="tx-metric-card__chart-slot">
            <slot name="chart" />
          </div>

          <div
            v-else-if="chart && chartGeometry"
            class="tx-metric-card__chart"
            :class="{ 'is-interactive': isChartInteractive }"
          >
            <svg
              ref="svgRef"
              class="tx-metric-card__svg"
              :viewBox="`0 0 ${chartGeometry.box.viewWidth} ${chartGeometry.box.viewHeight}`"
              preserveAspectRatio="xMidYMid meet"
              role="img"
              :tabindex="isChartInteractive ? 0 : undefined"
              :aria-label="chart.ariaLabel || `${title} ${scope || ''}`.trim()"
              @pointermove="onChartPointerMove"
              @pointerleave="onChartPointerLeave"
              @keydown="onChartKeydown"
              @blur="onChartPointerLeave"
            >
              <defs>
                <linearGradient :id="gradId" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" class="tx-metric-card__area-stop-top" />
                  <stop offset="100%" class="tx-metric-card__area-stop-bottom" />
                </linearGradient>
              </defs>

              <!-- Horizontal Y-tick grid hairlines -->
              <line
                v-for="(tick, idx) in chartGeometry.yTicks.filter(t => !t.isReference)"
                :key="`grid-${idx}`"
                class="tx-metric-card__grid-line"
                :x1="chartGeometry.box.left"
                :x2="chartGeometry.box.right"
                :y1="tick.position"
                :y2="tick.position"
              />

              <!-- Vertical shaded time windows -->
              <g v-for="(win, idx) in chartGeometry.windows" :key="`win-${idx}`">
                <rect
                  class="tx-metric-card__window"
                  :class="`tx-metric-card__window--${win.tone}`"
                  :x="win.x"
                  :y="chartGeometry.box.top"
                  :width="win.width"
                  :height="chartGeometry.box.height"
                  rx="2"
                />
                <text
                  v-if="win.label"
                  class="tx-metric-card__annotation"
                  :class="`tx-metric-card__annotation--${win.tone}`"
                  :x="win.labelX"
                  :y="win.labelY"
                  text-anchor="middle"
                >
                  {{ win.label }}
                </text>
              </g>

              <!-- Horizontal target/reserve range band -->
              <g v-if="chartGeometry.band">
                <rect
                  class="tx-metric-card__band"
                  :class="`tx-metric-card__band--${chartGeometry.band.tone}`"
                  :x="chartGeometry.box.left"
                  :y="chartGeometry.band.y"
                  :width="chartGeometry.box.width"
                  :height="chartGeometry.band.height"
                  rx="2"
                />
                <text
                  v-if="chartGeometry.band.label"
                  class="tx-metric-card__annotation"
                  :class="`tx-metric-card__annotation--${chartGeometry.band.tone}`"
                  :x="chartGeometry.box.left + 4"
                  :y="chartGeometry.band.labelY"
                  text-anchor="start"
                >
                  {{ chartGeometry.band.label }}
                </text>
              </g>

              <!-- Horizontal reference / threshold lines -->
              <g v-for="(line, idx) in chartGeometry.referenceLines" :key="`ref-${idx}`">
                <line
                  class="tx-metric-card__ref-line"
                  :class="{ 'is-dashed': line.dashed }"
                  :x1="chartGeometry.box.left"
                  :x2="chartGeometry.box.right"
                  :y1="line.y"
                  :y2="line.y"
                />
                <text
                  v-if="line.label"
                  class="tx-metric-card__annotation tx-metric-card__annotation--accent"
                  :x="line.labelX"
                  :y="line.y - 3.5"
                  :text-anchor="line.labelAnchor"
                >
                  {{ line.label }}
                </text>
              </g>

              <!-- Baseline axis hairline -->
              <line
                class="tx-metric-card__baseline"
                :x1="chartGeometry.box.left"
                :x2="chartGeometry.box.right"
                :y1="chartGeometry.box.bottom"
                :y2="chartGeometry.box.bottom"
              />

              <!-- Secondary muted background series -->
              <path
                v-if="chartGeometry.secondaryPath"
                class="tx-metric-card__secondary-line"
                :d="chartGeometry.secondaryPath"
                fill="none"
              />

              <!-- Bar series -->
              <g v-if="chart.type === 'bar'">
                <path
                  v-for="bar in chartGeometry.bars"
                  :key="`bar-${bar.index}`"
                  class="tx-metric-card__bar"
                  :class="{
                    'is-active': bar.active,
                    'is-hovered': hoveredIndex === bar.index,
                  }"
                  :d="bar.path"
                />
              </g>

              <!-- Area / Line / Step series -->
              <g v-else>
                <path
                  v-if="chartGeometry.pastAreaPath"
                  class="tx-metric-card__area"
                  :d="chartGeometry.pastAreaPath"
                  :fill="`url(#${gradId})`"
                />
                <path
                  v-if="chartGeometry.pastPath"
                  class="tx-metric-card__line"
                  :d="chartGeometry.pastPath"
                  fill="none"
                />
                <path
                  v-if="chartGeometry.forecastPath"
                  class="tx-metric-card__forecast"
                  :d="chartGeometry.forecastPath"
                  fill="none"
                />
              </g>

              <!-- Baseline event markers -->
              <g v-for="(evt, idx) in chartGeometry.events" :key="`evt-${idx}`">
                <polygon
                  v-if="evt.shape === 'triangle'"
                  class="tx-metric-card__event"
                  :points="evt.points"
                />
                <circle
                  v-else
                  class="tx-metric-card__event"
                  :cx="evt.x"
                  :cy="evt.y - 2"
                  r="2.2"
                />
              </g>

              <!-- Point callouts -->
              <g v-for="(callout, idx) in chartGeometry.callouts" :key="`callout-${idx}`">
                <circle
                  v-if="callout.marker === 'ring'"
                  class="tx-metric-card__callout-ring"
                  :cx="callout.x"
                  :cy="callout.y"
                  r="2.8"
                />
                <circle
                  v-else-if="callout.marker === 'dot'"
                  class="tx-metric-card__callout-dot"
                  :cx="callout.x"
                  :cy="callout.y"
                  r="2.6"
                />
                <text
                  v-if="callout.label"
                  class="tx-metric-card__callout-label"
                  :x="callout.labelX"
                  :y="callout.labelY"
                  :text-anchor="callout.labelAnchor"
                >
                  {{ callout.label }}
                </text>
              </g>

              <!-- Resting "now" vertical rule + halo beacon -->
              <g v-if="chartGeometry.nowPoint && activePoint === null">
                <line
                  class="tx-metric-card__cursor-line"
                  :x1="chartGeometry.nowPoint.x"
                  :x2="chartGeometry.nowPoint.x"
                  :y1="chartGeometry.box.top"
                  :y2="chartGeometry.box.bottom"
                />
                <circle
                  class="tx-metric-card__beacon-halo"
                  :cx="chartGeometry.nowPoint.x"
                  :cy="chartGeometry.nowPoint.y"
                  r="8"
                />
                <circle
                  class="tx-metric-card__beacon-core"
                  :cx="chartGeometry.nowPoint.x"
                  :cy="chartGeometry.nowPoint.y"
                  r="3.2"
                />
              </g>

              <!-- Interactive scrub crosshair -->
              <g v-if="activePoint">
                <line
                  class="tx-metric-card__cursor-line is-active"
                  :x1="activePoint.x"
                  :x2="activePoint.x"
                  :y1="chartGeometry.box.top"
                  :y2="chartGeometry.box.bottom"
                />
                <circle
                  v-if="chart.type !== 'bar'"
                  class="tx-metric-card__beacon-halo"
                  :cx="activePoint.x"
                  :cy="activePoint.y"
                  r="7.5"
                />
                <circle
                  v-if="chart.type !== 'bar'"
                  class="tx-metric-card__beacon-core"
                  :cx="activePoint.x"
                  :cy="activePoint.y"
                  r="3.2"
                />
              </g>

              <!-- Right-aligned Y-axis ticks -->
              <template v-for="(tick, idx) in chartGeometry.yTicks" :key="`ytick-${idx}`">
                <text
                  v-if="tick.label"
                  class="tx-metric-card__axis-tick"
                  :class="{ 'is-emphasis': tick.emphasis }"
                  :x="chartGeometry.box.right + 7"
                  :y="tick.position + 3.2"
                  text-anchor="start"
                >
                  {{ tick.label }}
                </text>
              </template>

              <!-- Bottom X-axis ticks -->
              <template v-for="(tick, idx) in chartGeometry.xTicks" :key="`xtick-${idx}`">
                <text
                  v-if="tick.label"
                  class="tx-metric-card__axis-tick"
                  :class="{ 'is-emphasis': tick.emphasis }"
                  :x="tick.position"
                  :y="chartGeometry.box.bottom + 14"
                  :text-anchor="xTickAnchor(tick.position)"
                >
                  {{ tick.label }}
                </text>
              </template>
            </svg>
          </div>
        </div>
      </div>
    </TxCard>
  </article>
</template>

<style lang="scss">
@use '../../../style/mixins.scss' as *;

.tx-metric-card {
  // Calibrated light-mode tones (sufficient contrast against light cards).
  --tx-mc-tone-amber: #c77d0a;
  --tx-mc-tone-lime: #65a30d;
  --tx-mc-tone-emerald: #10a36f;
  --tx-mc-tone-rose: #d9468f;
  --tx-mc-tone-coral: #dc5b2c;
  --tx-mc-tone-violet: #7c5cff;

  --tx-mc-accent: var(--tx-color-primary, #409eff);
  --tx-mc-pad-y: 16px;
  --tx-mc-pad-x: 20px;
  --tx-mc-value-size: 32px;
  --tx-mc-unit-size: 14px;
  --tx-mc-radius: 20px;
  --tx-mc-border-color: var(--tx-border-color-light, #e4e7ed);
  --tx-mc-border-hover: color-mix(in srgb, var(--tx-mc-accent) 40%, var(--tx-border-color, #dcdfe6));
  --tx-mc-grid-stroke: color-mix(in srgb, var(--tx-border-color, #dcdfe6) 62%, transparent);
  --tx-mc-axis-ink: var(--tx-text-color-secondary, #909399);
  --tx-mc-beacon-fill: var(--tx-bg-color-overlay, #ffffff);
  --tx-mc-beacon-stroke: var(--tx-mc-accent);

  display: block;
  width: 100%;
  min-width: 0;
  container-type: inline-size;
  container-name: tx-metric-card;

  &--sm {
    --tx-mc-pad-y: 13px;
    --tx-mc-pad-x: 16px;
    --tx-mc-value-size: 26px;
    --tx-mc-unit-size: 13px;
  }

  &--lg {
    --tx-mc-pad-y: 20px;
    --tx-mc-pad-x: 24px;
    --tx-mc-value-size: 36px;
    --tx-mc-unit-size: 15px;
  }

  &--tone-primary { --tx-mc-accent: var(--tx-color-primary, #409eff); }
  &--tone-success { --tx-mc-accent: var(--tx-color-success, #67c23a); }
  &--tone-warning { --tx-mc-accent: var(--tx-color-warning, #e6a23c); }
  &--tone-danger { --tx-mc-accent: var(--tx-color-danger, #f56c6c); }
  &--tone-info { --tx-mc-accent: var(--tx-color-info, #909399); }
  &--tone-amber { --tx-mc-accent: var(--tx-mc-tone-amber); }
  &--tone-lime { --tx-mc-accent: var(--tx-mc-tone-lime); }
  &--tone-emerald { --tx-mc-accent: var(--tx-mc-tone-emerald); }
  &--tone-rose { --tx-mc-accent: var(--tx-mc-tone-rose); }
  &--tone-coral { --tx-mc-accent: var(--tx-mc-tone-coral); }
  &--tone-violet { --tx-mc-accent: var(--tx-mc-tone-violet); }
}

// Keep TxCard's rim clearly legible against light pages (TxCard's scoped `.is-bg-refraction`
// rule washes `#e4e7ed` halfway toward white at (0,3,0) specificity) while letting TxCard own
// surface, shadow, press scale, and dark-mode specular rim.
.tx-metric-card .tx-metric-card__card.tx-card.is-solid {
  padding: var(--tx-mc-pad-y) var(--tx-mc-pad-x);
  border-color: var(--tx-mc-border-color);

  &.is-clickable:hover:not(.is-disabled) {
    border-color: var(--tx-mc-border-hover);
  }

  &.is-clickable:hover:not(.is-disabled) .tx-metric-card__chevron {
    transform: translateX(2px);
    color: var(--tx-text-color-primary, #303133);
  }
}

:is([data-theme='dark'], .dark) .tx-metric-card {
  --tx-mc-tone-amber: #f3bc59;
  --tx-mc-tone-lime: #a7d949;
  --tx-mc-tone-emerald: #57d69e;
  --tx-mc-tone-rose: #ec87b2;
  --tx-mc-tone-coral: #ee824c;
  --tx-mc-tone-violet: #a998ff;

  --tx-mc-border-color: color-mix(in srgb, var(--tx-color-white, #ffffff) 11%, transparent);
  --tx-mc-border-hover: color-mix(in srgb, var(--tx-mc-accent) 36%, color-mix(in srgb, var(--tx-color-white, #ffffff) 14%, transparent));
  --tx-mc-grid-stroke: color-mix(in srgb, var(--tx-color-white, #ffffff) 12%, transparent);
  --tx-mc-beacon-fill: var(--tx-text-color-primary, #ffffff);
  --tx-mc-beacon-stroke: var(--tx-bg-color, #141414);
}

.tx-metric-card__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px 20px;
  align-items: stretch;
}

.tx-metric-card.has-chart .tx-metric-card__grid {
  grid-template-columns: minmax(0, 0.94fr) minmax(200px, 1.06fr);
}

@container tx-metric-card (max-width: 370px) {
  .tx-metric-card.has-chart .tx-metric-card__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.tx-metric-card__primary {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 14px;
  min-width: 0;
}

.tx-metric-card__identity {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tx-metric-card__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  font-size: 16px;
  color: var(--tx-mc-accent);
}

.tx-metric-card__title {
  font-size: 14px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--tx-text-color-regular, #606266);
  text-wrap: balance;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tx-metric-card__metric-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-width: 0;
}

.tx-metric-card__figure {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}

.tx-metric-card__value {
  font-size: var(--tx-mc-value-size);
  font-weight: 500;
  line-height: 1.04;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-primary, #303133);
}

.tx-metric-card__unit {
  font-size: var(--tx-mc-unit-size);
  font-weight: 400;
  line-height: 1.2;
  color: var(--tx-text-color-secondary, #909399);
}

// Contrast-calibrated tinted pills (>= 4.5:1 across light, dark, high-contrast).
.tx-metric-card__delta {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2.5px 7px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  transform: translateY(-1px);

  &--positive {
    background: color-mix(in srgb, var(--tx-color-success, #67c23a) 15%, transparent);
    color: color-mix(in srgb, var(--tx-color-success, #67c23a) 50%, var(--tx-text-color-primary, #303133));
  }

  &--negative {
    background: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 15%, transparent);
    color: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 55%, var(--tx-text-color-primary, #303133));
  }

  &--warning {
    background: color-mix(in srgb, var(--tx-color-warning, #e6a23c) 16%, transparent);
    color: color-mix(in srgb, var(--tx-color-warning, #e6a23c) 50%, var(--tx-text-color-primary, #303133));
  }

  &--neutral {
    background: var(--tx-fill-color-light, #f5f7fa);
    color: var(--tx-text-color-regular, #606266);
  }
}

.tx-metric-card__delta-arrow {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
}

.tx-metric-card__meta {
  font-size: 12px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-secondary, #909399);
  text-wrap: pretty;
}

.tx-metric-card__visual {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.tx-metric-card__scope-bar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-height: 18px;
}

.tx-metric-card__scope,
.tx-metric-card__readout {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tx-metric-card__scope {
  color: var(--tx-text-color-secondary, #909399);
}

.tx-metric-card__readout {
  font-weight: 500;
  color: var(--tx-text-color-primary, #303133);
}

.tx-metric-card__scope-legend {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.tx-metric-card__scope-sep {
  opacity: 0.7;
}

.tx-metric-card__scope-glyph {
  width: 9px;
  height: 9px;
  flex-shrink: 0;
  color: var(--tx-text-color-secondary, #909399);
}

.tx-metric-card__chevron {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--tx-text-color-secondary, #909399);
  transition: transform 150ms var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1));

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

.tx-metric-card__chart {
  width: 100%;
  min-width: 0;
  line-height: 0;
}

.tx-metric-card__svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
  user-select: none;

  .tx-metric-card__chart.is-interactive & {
    cursor: crosshair;
  }

  &:focus-visible {
    outline: 1.5px solid color-mix(in srgb, var(--tx-mc-accent) 65%, transparent);
    outline-offset: 2px;
    border-radius: 6px;
  }
}

.tx-metric-card__area-stop-top {
  stop-color: var(--tx-mc-accent);
  stop-opacity: 0.22;
}

.tx-metric-card__area-stop-bottom {
  stop-color: var(--tx-mc-accent);
  stop-opacity: 0.02;
}

.tx-metric-card__grid-line {
  stroke: var(--tx-mc-grid-stroke);
  stroke-width: 0.9;
  stroke-dasharray: 2 3;
}

.tx-metric-card__baseline {
  stroke: var(--tx-mc-grid-stroke);
  stroke-width: 0.9;
}

.tx-metric-card__window {
  &--accent {
    fill: color-mix(in srgb, var(--tx-mc-accent) 13%, transparent);
  }

  &--muted {
    fill: color-mix(in srgb, var(--tx-text-color-secondary, #909399) 10%, transparent);
  }
}

.tx-metric-card__band {
  &--accent {
    fill: color-mix(in srgb, var(--tx-mc-accent) 11%, transparent);
  }

  &--muted {
    fill: color-mix(in srgb, var(--tx-text-color-secondary, #909399) 10%, transparent);
  }
}

.tx-metric-card__annotation {
  font-size: 9.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;

  &--accent {
    fill: color-mix(in srgb, var(--tx-mc-accent) 82%, var(--tx-text-color-regular, #606266));
  }

  &--muted {
    fill: var(--tx-mc-axis-ink);
  }
}

.tx-metric-card__ref-line {
  stroke: color-mix(in srgb, var(--tx-mc-accent) 44%, var(--tx-mc-grid-stroke));
  stroke-width: 1;

  &.is-dashed {
    stroke-dasharray: 2.5 2.5;
  }
}

.tx-metric-card__secondary-line {
  stroke: color-mix(in srgb, var(--tx-text-color-secondary, #909399) 46%, transparent);
  stroke-width: 1.25;
  stroke-linejoin: round;
}

.tx-metric-card__line {
  stroke: var(--tx-mc-accent);
  stroke-width: 1.85;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.tx-metric-card__forecast {
  stroke: color-mix(in srgb, var(--tx-mc-accent) 72%, transparent);
  stroke-width: 1.5;
  stroke-dasharray: 2.2 3;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.tx-metric-card__bar {
  fill: color-mix(in srgb, var(--tx-mc-accent) 52%, transparent);

  &.is-active,
  &.is-hovered {
    fill: var(--tx-mc-accent);
  }
}

.tx-metric-card__event {
  fill: var(--tx-mc-accent);
}

.tx-metric-card__callout-ring {
  fill: var(--tx-bg-color, #ffffff);
  stroke: var(--tx-mc-accent);
  stroke-width: 1.75;
}

.tx-metric-card__callout-dot {
  fill: var(--tx-mc-accent);
}

.tx-metric-card__callout-label {
  font-size: 9.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  fill: var(--tx-text-color-primary, #303133);
}

.tx-metric-card__cursor-line {
  stroke: color-mix(in srgb, var(--tx-text-color-secondary, #909399) 34%, transparent);
  stroke-width: 0.9;

  &.is-active {
    stroke: color-mix(in srgb, var(--tx-mc-accent) 60%, transparent);
  }
}

.tx-metric-card__beacon-halo {
  fill: color-mix(in srgb, var(--tx-mc-accent) 16%, transparent);
  stroke: color-mix(in srgb, var(--tx-mc-accent) 44%, transparent);
  stroke-width: 1;
}

.tx-metric-card__beacon-core {
  fill: var(--tx-mc-beacon-fill);
  stroke: var(--tx-mc-beacon-stroke);
  stroke-width: 1.25;
}

.tx-metric-card__axis-tick {
  font-size: 9.5px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  fill: var(--tx-mc-axis-ink);

  &.is-emphasis {
    font-weight: 500;
    fill: var(--tx-text-color-regular, #606266);
  }
}

@include tx-when-high-contrast {
  .tx-metric-card {
    --tx-mc-border-color: var(--tx-border-color, #6b7280);
    --tx-mc-grid-stroke: var(--tx-border-color-light, #94a3b8);
  }
}
</style>
