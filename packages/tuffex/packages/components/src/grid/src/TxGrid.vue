<script setup lang="ts">
import type { Breakpoint, GridGapToken, GridProps, Responsive } from './types'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { hasWindow } from '../../../../utils/env'
import { TX_GRID_VARIANTS } from './types'

defineOptions({ name: 'TxGrid' })

const props = withDefaults(
  defineProps<GridProps>(),
  {
    variant: undefined,
    cols: 0,
    rows: 0,
    gap: 16,
    minItemWidth: '',
    justify: 'stretch',
    align: 'stretch',
  },
)

const GAP_TOKEN_MAP: Readonly<Record<GridGapToken, string>> = {
  none: '0px',
  xs: '4px',
  sm: '8px',
  md: '16px',
  lg: '24px',
  xl: '32px',
}

function isGapToken(value: unknown): value is GridGapToken {
  return typeof value === 'string' && value in GAP_TOKEN_MAP
}

function isResponsiveGapObject(value: unknown): value is Responsive<number | string> {
  if (!value || typeof value !== 'object')
    return false
  return !('row' in value) && !('col' in value)
}

const isPresetMode = computed(() => Boolean(props.variant && props.variant in TX_GRID_VARIANTS.variant))

// Preset mode relies purely on CSS Grid + @container / @media and requires zero window resize listeners.
const needsResizeListener = computed(() => {
  if (isPresetMode.value)
    return isResponsiveGapObject(props.gap)
  return true
})

const width = ref<number>(1024)
let listening = false

function getBp(w: number): Breakpoint {
  if (w < 640)
    return 'xs'
  if (w < 768)
    return 'sm'
  if (w < 1024)
    return 'md'
  if (w < 1280)
    return 'lg'
  return 'xl'
}

function onResize() {
  if (!hasWindow())
    return
  width.value = window.innerWidth
}

function attachResizeListener() {
  if (listening || !hasWindow())
    return
  width.value = window.innerWidth
  window.addEventListener('resize', onResize, { passive: true })
  listening = true
}

function detachResizeListener() {
  if (!listening || !hasWindow())
    return
  window.removeEventListener('resize', onResize)
  listening = false
}

if (needsResizeListener.value && hasWindow())
  width.value = window.innerWidth

onMounted(() => {
  if (needsResizeListener.value)
    attachResizeListener()
})

watch(needsResizeListener, (needed) => {
  if (needed)
    attachResizeListener()
  else
    detachResizeListener()
})

onBeforeUnmount(() => {
  detachResizeListener()
})

function toCssSize(v: unknown): string {
  if (v == null)
    return ''
  if (isGapToken(v))
    return GAP_TOKEN_MAP[v]
  if (typeof v === 'number')
    return `${v}px`
  return String(v)
}

function resolveResponsive<T>(v: Responsive<T>): T | undefined {
  const order: Breakpoint[] = ['xs', 'sm', 'md', 'lg', 'xl']
  const start = order.indexOf(getBp(width.value))

  // Cascade toward smaller breakpoints first (a value keeps applying as the
  // viewport grows), then fall back to larger ones when nothing smaller is set.
  // Iterating (rather than indexing) keeps the key typed as `Breakpoint` under
  // the stricter `noUncheckedIndexedAccess` that nexus compiles this source with.
  const smallerFirst = order.slice(0, start + 1).reverse()
  const largerAfter = order.slice(start + 1)

  for (const key of [...smallerFirst, ...largerAfter]) {
    const val = v[key]
    if (val != null)
      return val
  }

  return undefined
}

const resolvedCols = computed(() => {
  if (typeof props.cols === 'number')
    return props.cols
  if (props.cols && typeof props.cols === 'object') {
    const n = resolveResponsive<number>(props.cols)
    return Number.isFinite(n) ? Number(n) : 0
  }
  return 0
})

const gapToken = computed<GridGapToken | null>(() => (isGapToken(props.gap) ? props.gap : null))

const resolvedGap = computed(() => {
  const gap = props.gap
  if (gap == null)
    return { row: '16px', col: '16px' }
  if (typeof gap === 'number' || typeof gap === 'string') {
    const s = toCssSize(gap)
    return { row: s, col: s }
  }

  if (typeof gap === 'object') {
    if ('row' in gap || 'col' in gap) {
      return {
        row: toCssSize(gap.row ?? 16),
        col: toCssSize(gap.col ?? 16),
      }
    }

    if (isResponsiveGapObject(gap)) {
      const v = resolveResponsive<number | string>(gap)
      const s = toCssSize(v ?? 16)
      return { row: s, col: s }
    }
  }

  const s = toCssSize(gap)
  return { row: s, col: s }
})

const classes = computed(() => [
  'tx-grid',
  isPresetMode.value ? 'tx-grid--preset' : null,
  isPresetMode.value && props.variant ? TX_GRID_VARIANTS.variant[props.variant].classes : null,
  gapToken.value ? TX_GRID_VARIANTS.gap[gapToken.value].classes : null,
])

const style = computed<Record<string, string>>(() => {
  const rowGap = resolvedGap.value.row
  const colGap = resolvedGap.value.col

  let templateRows = ''
  if ((props.rows ?? 0) > 0)
    templateRows = `repeat(${props.rows}, minmax(0, 1fr))`

  if (isPresetMode.value) {
    const presetStyle: Record<string, string> = {
      justifyItems: props.justify || 'stretch',
      alignItems: props.align || 'stretch',
    }
    if (templateRows)
      presetStyle.gridTemplateRows = templateRows
    if (!gapToken.value) {
      presetStyle.rowGap = rowGap
      presetStyle.columnGap = colGap
    }
    return presetStyle
  }

  let templateCols = ''
  if (props.minItemWidth) {
    templateCols = `repeat(auto-fit, minmax(${props.minItemWidth}, 1fr))`
  }
  else if ((resolvedCols.value ?? 0) > 0) {
    templateCols = `repeat(${resolvedCols.value}, minmax(0, 1fr))`
  }

  return {
    display: 'grid',
    gridTemplateColumns: templateCols,
    gridTemplateRows: templateRows,
    rowGap,
    columnGap: colGap,
    justifyItems: props.justify || 'stretch',
    alignItems: props.align || 'stretch',
  }
})
</script>

<template>
  <div
    :class="classes"
    :style="style"
    :data-variant="isPresetMode ? variant : undefined"
    :data-gap="gapToken ?? undefined"
  >
    <slot />
  </div>
</template>

<style scoped lang="scss">
.tx-grid {
  width: 100%;
  min-width: 0;
}

.tx-grid--preset {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--tx-grid-gap, 16px);
}

.tx-grid--gap-none {
  --tx-grid-gap: 0px;
}

.tx-grid--gap-xs {
  --tx-grid-gap: 4px;
}

.tx-grid--gap-sm {
  --tx-grid-gap: 8px;
}

.tx-grid--gap-md {
  --tx-grid-gap: 16px;
}

.tx-grid--gap-lg {
  --tx-grid-gap: 24px;
}

.tx-grid--gap-xl {
  --tx-grid-gap: 32px;
}

// Viewport fallbacks when not nested inside an explicit CSS container-query ancestor.
@media (min-width: 520px) {
  .tx-grid--variant-side-by-side {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (min-width: 640px) {
  .tx-grid--variant-2up,
  .tx-grid--variant-3up,
  .tx-grid--variant-4up {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (min-width: 768px) {
  .tx-grid--variant-2-1 {
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  }

  .tx-grid--variant-1-2 {
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  }
}

@media (min-width: 960px) {
  .tx-grid--variant-3up {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (min-width: 1024px) {
  .tx-grid--variant-4up {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

// Container-query precision when placed inside TxPageShell, TxSection, TxDrawer, or any inline-size container.
@container (max-width: 519px) {
  .tx-grid--variant-side-by-side {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container (min-width: 520px) {
  .tx-grid--variant-side-by-side {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container (max-width: 639px) {
  .tx-grid--variant-2up,
  .tx-grid--variant-3up,
  .tx-grid--variant-4up {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container (min-width: 640px) {
  .tx-grid--variant-2up,
  .tx-grid--variant-3up,
  .tx-grid--variant-4up {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container (max-width: 767px) {
  .tx-grid--variant-2-1,
  .tx-grid--variant-1-2 {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container (min-width: 768px) {
  .tx-grid--variant-2-1 {
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  }

  .tx-grid--variant-1-2 {
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  }
}

@container (min-width: 960px) {
  .tx-grid--variant-3up {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@container (min-width: 1024px) {
  .tx-grid--variant-4up {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
