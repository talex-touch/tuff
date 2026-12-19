<script setup lang="ts" name="CoreBoxWidgetCard">
import type { ITuffIcon } from '@talex-touch/utils'
import type {
  LauncherWidgetCardConfig,
  LauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import { getDensityTierForSpan } from '@talex-touch/utils/core-box/launcher-widgets'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import LauncherWidgetBody from './LauncherWidgetBody.vue'

const props = defineProps<{
  card: LauncherWidgetCardConfig
  title: string
  icon: ITuffIcon
  snapshot: LauncherWidgetSnapshot | null
  focused: boolean
  pageIndex: number
  animated: boolean
}>()

const emit = defineEmits<{
  (e: 'activate', cardId: string): void
  (e: 'context-menu', cardId: string): void
}>()

const { t } = useI18n()

/**
 * UnoCSS icon safelist for all 12 built-in widget catalog icons + fallback icon.
 * Keeping these literals in an SFC ensures UnoCSS bundles every class glyph into CoreBox.
 */
const BUILTIN_WIDGET_ICON_SAFELIST = [
  'i-ri-global-line',
  'i-ri-cpu-line',
  'i-ri-ram-line',
  'i-ri-speed-up-line',
  'i-ri-timer-flash-line',
  'i-ri-sticky-note-line',
  'i-ri-sparkling-2-line',
  'i-ri-pie-chart-2-line',
  'i-ri-calendar-event-line',
  'i-ri-music-2-line',
  'i-ri-sun-cloudy-line',
  'i-ri-flight-takeoff-line',
  'i-ri-apps-2-line'
] as const

const density = computed(() => getDensityTierForSpan(props.card.span))

const iconClass = computed(() => {
  if (props.icon.type === 'class' && props.icon.value) {
    return props.icon.value
  }
  return BUILTIN_WIDGET_ICON_SAFELIST[BUILTIN_WIDGET_ICON_SAFELIST.length - 1]
})

const pageCount = computed(() =>
  typeof props.snapshot?.pageCount === 'number' && props.snapshot.pageCount > 1
    ? props.snapshot.pageCount
    : 1
)

const activePageNumber = computed(() =>
  Math.max(1, Math.min(pageCount.value, (props.snapshot?.pageIndex ?? props.pageIndex) + 1))
)

const statusBadgeTone = computed<'warning' | 'danger' | null>(() => {
  if (props.snapshot?.status === 'permission-required') return 'warning'
  if (props.snapshot?.status === 'degraded') return 'warning'
  return null
})

const accessibleLabel = computed(() => {
  if (pageCount.value > 1) {
    return `${props.title} (${t('corebox.widgets.footer.pageHint', {
      current: activePageNumber.value,
      total: pageCount.value
    })})`
  }
  return props.title
})

const gridStyle = computed(() => ({
  gridColumn: `span ${props.card.span} / span ${props.card.span}`
}))
</script>

<template>
  <button
    :id="`corebox-widget-card-${card.id}`"
    type="button"
    tabindex="-1"
    class="CoreBoxWidgetCard"
    :class="[
      `is-density-${density}`,
      {
        'is-focused': focused,
        'is-animated': animated
      }
    ]"
    :style="gridStyle"
    :data-widget-card-id="card.id"
    :data-widget-type="card.widgetType"
    :data-widget-span="card.span"
    :aria-pressed="focused ? 'true' : 'false'"
    :aria-label="accessibleLabel"
    @mousedown.prevent
    @click="emit('activate', card.id)"
    @contextmenu.prevent="emit('context-menu', card.id)"
  >
    <div class="CoreBoxWidgetCard-Header">
      <i class="CoreBoxWidgetCard-Icon" :class="iconClass" aria-hidden="true" />
      <span class="CoreBoxWidgetCard-Title">{{ title }}</span>
      <span
        v-if="statusBadgeTone"
        class="CoreBoxWidgetCard-StatusDot"
        :class="`is-${statusBadgeTone}`"
        aria-hidden="true"
      />
      <span v-if="pageCount > 1" class="CoreBoxWidgetCard-PageBadge" aria-hidden="true">
        {{ activePageNumber }}/{{ pageCount }}
      </span>
    </div>

    <LauncherWidgetBody
      :body="snapshot?.body ?? null"
      :status="snapshot?.status ?? 'loading'"
      :density="density"
      :reason-message-key="snapshot?.reasonMessageKey"
      :reason-message-params="snapshot?.reasonMessageParams"
      :animated="animated"
    />
  </button>
</template>

<style scoped lang="scss">
.CoreBoxWidgetCard {
  appearance: none;
  border: none;
  margin: 0;
  font: inherit;
  text-align: left;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  height: 76px;
  min-width: 0;
  padding: 7px 10px;
  border-radius: 10px;
  overflow: hidden;
  box-sizing: border-box;
  cursor: pointer;
  color: var(--tx-text-color-regular);
  background-color: var(--tx-fill-color-lighter);
  // Inset ring instead of layout-shifting border so fixed 76px height never jumps on focus.
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);

  // Hover surface change is immediate (no background-color/color transition per TuffEx rules).
  &:hover {
    background-color: var(--tx-fill-color-light);
  }

  &.is-focused {
    background-color: var(--tx-bg-color-overlay);
    color: var(--tx-text-color-primary);
    box-shadow:
      inset 0 0 0 1.5px var(--tx-color-primary),
      0 0 0 2px var(--tx-color-primary-light-9);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 1px;
  }
}

.CoreBoxWidgetCard-Header {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 15px;
  flex: 0 0 auto;
  min-width: 0;
}

.CoreBoxWidgetCard-Icon {
  flex: none;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.CoreBoxWidgetCard.is-focused .CoreBoxWidgetCard-Icon {
  color: var(--tx-color-primary);
}

.CoreBoxWidgetCard-Title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 11px;
  font-weight: 500;
  line-height: 15px;
  color: var(--tx-text-color-regular);
}

.CoreBoxWidgetCard-StatusDot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;

  &.is-warning {
    background-color: var(--tx-color-warning);
  }

  &.is-danger {
    background-color: var(--tx-color-danger);
  }
}

.CoreBoxWidgetCard-PageBadge {
  flex: none;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-secondary);
  line-height: 1;
}
</style>
