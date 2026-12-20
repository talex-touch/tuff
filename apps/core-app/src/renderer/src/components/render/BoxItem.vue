<script setup lang="ts">
import type { ITuffIcon, TuffItem, TuffRender } from '@talex-touch/utils'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import DefaultIcon from '~/assets/svg/EmptyAppPlaceholder.svg'
import { TxIcon as TuffIcon } from '@talex-touch/tuffex/icon'
import { getOpenerByExtension, useOpenerAutoResolve } from '~/modules/openers'
import { resolveI18nText } from '~/modules/lang/resolve-i18n-text'
import { renderHighlightedTextHtml } from './highlight-html'
import {
  normalizeCoreBoxIcon,
  resolveCoreBoxIconColor,
  shouldRenderCoreBoxIconColorful
} from './icon-color-mode'
import { sanitizePluginSvg, validateSwatchColor } from './declarative-icon-safety'
import ItemSubtitle from './ItemSubtitle.vue'
import PluginHostTicker from './PluginHostTicker.vue'
import { formatRecommendationEvidence } from './recommendation-evidence'
import { formatResultSignalReason, resolveResultSignal, resolveSourceMeta } from './sourceMeta'

interface Props {
  item: TuffItem
  active: boolean
  render: TuffRender
  quickKey?: string
  compact?: boolean
  hideSourceBadge?: boolean
}

interface MatchAliasRange {
  start: number
  end: number
}

function isMatchAliasRange(value: unknown): value is MatchAliasRange {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as MatchAliasRange).start === 'number' &&
    typeof (value as MatchAliasRange).end === 'number'
  )
}

function normalizeAliasComparison(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

const props = defineProps<Props>()

const { t } = useI18n()

const resolvedTitle = computed(() => resolveI18nText(props.render.basic?.title || '', t))
const matchAlias = computed(() => {
  const rawAlias = props.item.meta?.extension?.matchAlias
  if (!rawAlias || typeof rawAlias !== 'object') return null

  const text = (rawAlias as { text?: unknown }).text
  const matchResult = (rawAlias as { matchResult?: unknown }).matchResult
  if (typeof text !== 'string' || !text.trim()) return null

  const ranges = Array.isArray(matchResult)
    ? matchResult.filter(
        (range) =>
          isMatchAliasRange(range) &&
          range.start >= 0 &&
          range.end > range.start &&
          range.start < text.length
      )
    : []

  if (!ranges.length) return null

  if (normalizeAliasComparison(text) === normalizeAliasComparison(resolvedTitle.value)) {
    return null
  }

  return {
    text,
    matchResult: ranges
  }
})

const highlightedTitleHtml = computed(() =>
  renderHighlightedTextHtml(resolvedTitle.value, props.item.meta?.extension?.matchResult)
)
const highlightedAliasHtml = computed(() =>
  matchAlias.value
    ? renderHighlightedTextHtml(matchAlias.value.text, matchAlias.value.matchResult)
    : ''
)

const displayIcon = computed<ITuffIcon>(() => normalizeCoreBoxIcon(props.render?.basic?.icon))

const fileExtension = computed(() => {
  if (props.item.kind !== 'file') return null
  const metaExt = props.item.meta?.file?.extension
  if (metaExt) return metaExt
  const pathValue = props.item.meta?.file?.path || props.render.basic?.subtitle || ''
  const match = /\.([^.\\/]+)$/.exec(pathValue)
  return match ? match[1].toLowerCase() : null
})

useOpenerAutoResolve(fileExtension)

const opener = computed(() => getOpenerByExtension(fileExtension.value))
const openerLogo = computed(() => opener.value?.logo || '')
const openerName = computed(() => opener.value?.name || '')
const showOpenerLogo = computed(() => props.item.kind === 'file' && !!openerLogo.value)

const clickCount = computed(() => props.item.meta?.usageStats?.executeCount ?? 0)
const showFrequency = computed(() => clickCount.value > 0)
const frequencyLabel = computed(() => clickCount.value.toString())
const frequencyTitle = computed(() =>
  t(props.item.kind === 'app' ? 'corebox.usage.launchCount' : 'corebox.usage.useCount', {
    count: clickCount.value
  })
)

const quickKeyLabel = computed(() => props.quickKey || '')
const showQuickKey = computed(() => quickKeyLabel.value.length > 0)

const sourceMeta = computed(() => resolveSourceMeta(props.item, t))
const resultSignal = computed(() => resolveResultSignal(props.item, t))
const resultSignalReason = computed(() => formatResultSignalReason(resultSignal.value?.reason))
const resultSignalTitle = computed(() => {
  const signal = resultSignal.value
  if (!signal) return ''

  return [signal.reason || signal.label, signal.actionHint].filter(Boolean).join(' · ')
})
const recommendation = computed(() => props.item.meta?.recommendation)
const evidence = computed(() => {
  const value = recommendation.value
  return value ? formatRecommendationEvidence(value.source, value.evidence, t) : ''
})
const isNoticeItem = computed(() => props.item.kind === 'notification')
const noticeDescription = computed(() => resolveI18nText(props.render.basic?.description || '', t))
const noticeAccessory = computed(
  () => props.render.basic?.accessory || sourceMeta.value?.label || ''
)
const noticeIcon = computed<ITuffIcon | null>(() => {
  if (!isNoticeItem.value) return null
  if (props.item.id.startsWith('everything-provider:')) {
    return { type: 'class', value: 'i-ri-search-eye-line', status: 'normal' }
  }
  if (props.item.id.startsWith('file-provider:')) {
    return { type: 'class', value: 'i-ri-folder-warning-line', status: 'normal' }
  }
  return { type: 'class', value: 'i-ri-information-line', status: 'normal' }
})
const effectiveIcon = computed(() => noticeIcon.value || displayIcon.value)
const iconStyle = computed(() => ({
  '--icon-color': noticeIcon.value
    ? 'var(--tx-text-color-primary, #e5e7eb)'
    : resolveCoreBoxIconColor(displayIcon.value)
}))
const shouldRenderIconColorful = computed(() => {
  if (noticeIcon.value) return false
  return shouldRenderCoreBoxIconColorful(props.render.basic?.icon)
})
const shouldShowNoticeReason = computed(
  () => isNoticeItem.value && noticeDescription.value.length > 0
)

const swatchIcon = computed(() => {
  if (noticeIcon.value || effectiveIcon.value.type !== 'swatch') return null
  const primary = validateSwatchColor(effectiveIcon.value.value)
  if (!primary.ok) return null
  const secondaryResult = effectiveIcon.value.secondary
    ? validateSwatchColor(effectiveIcon.value.secondary)
    : null
  const secondary = secondaryResult?.ok ? secondaryResult.color : null
  const shape = effectiveIcon.value.shape ?? (secondary ? 'split' : 'rounded')
  return { primary: primary.color, secondary, shape }
})

const swatchIconStyle = computed((): Record<string, string> => {
  const swatch = swatchIcon.value
  if (!swatch) return {}
  if (swatch.secondary && swatch.shape === 'split') {
    return {
      background: `linear-gradient(135deg, ${swatch.primary} 0 50%, ${swatch.secondary} 50% 100%)`
    }
  }
  return { backgroundColor: swatch.primary }
})

const sanitizedSvgIcon = computed(() => {
  if (noticeIcon.value || effectiveIcon.value.type !== 'svg') return null
  const result = sanitizePluginSvg(effectiveIcon.value.value)
  return result.ok ? result.dataUri : null
})

const itemTags = computed(() => {
  if (isNoticeItem.value) return []
  const rawTags = props.render.basic?.tags
  if (!Array.isArray(rawTags) || rawTags.length === 0) return []
  return rawTags
    .slice(0, 3)
    .map((tag, index) => {
      const text = resolveI18nText(tag?.text || '', t).trim()
      if (!text) return null
      const colorResult = tag.color ? validateSwatchColor(tag.color) : null
      return {
        key: `${text}:${index}`,
        text,
        color: colorResult?.ok ? colorResult.color : null
      }
    })
    .filter((entry): entry is { key: string; text: string; color: string | null } => Boolean(entry))
})

const itemAccessory = computed(() => {
  if (isNoticeItem.value) return ''
  return resolveI18nText(props.render.basic?.accessory || '', t).trim()
})

const itemTicker = computed(() => {
  if (isNoticeItem.value) return null
  return props.render.ticker ?? props.item.ticker ?? null
})
</script>

<template>
  <div
    class="BoxItem group flex items-center gap-2 mx-2 my-1 p-1.5 w-[calc(100%-1rem)] h-44px box-border cursor-pointer overflow-hidden relative rounded-lg"
    :data-corebox-item-id="item.id"
    :class="{
      'is-active': active,
      'is-compact': compact,
      recommendation,
      'BoxItem--notice': isNoticeItem
    }"
  >
    <div class="relative w-32px h-32px flex items-center justify-center shrink-0">
      <span
        v-if="swatchIcon"
        class="BoxItemSwatch"
        :class="`is-${swatchIcon.shape}`"
        :style="swatchIconStyle"
        data-testid="box-item-swatch"
        :title="resolvedTitle || swatchIcon.primary"
      />
      <img
        v-else-if="sanitizedSvgIcon"
        class="BoxItemSvgImg"
        :src="sanitizedSvgIcon"
        :alt="resolvedTitle || t('corebox.itemIconAlt')"
        data-testid="box-item-svg"
      />
      <TuffIcon
        v-else
        :empty="DefaultIcon"
        :icon="effectiveIcon"
        :alt="resolvedTitle || t('corebox.itemIconAlt')"
        :size="32"
        :colorful="shouldRenderIconColorful"
        :style="iconStyle"
      />
      <span
        v-if="showFrequency"
        data-corebox-usage-count
        :title="frequencyTitle"
        :aria-label="frequencyTitle"
        class="absolute -top-1 -right-1 flex items-center justify-center min-w-[14px] h-[14px] px-1 text-[10px] leading-none rounded-full bg-[var(--tx-color-primary)] text-white shadow-sm"
      >
        {{ frequencyLabel }}
      </span>
      <div
        v-if="showOpenerLogo"
        class="absolute right-0 bottom-0 flex items-center justify-center w-[14px] h-[14px] rounded-md border border-[var(--tx-border-color)] bg-[var(--tx-bg-color)]/90 shadow-sm overflow-hidden"
        :title="openerName"
      >
        <img
          :src="openerLogo"
          :alt="openerName || t('corebox.openerIconAlt')"
          class="w-[10px] h-[10px] object-contain"
        />
      </div>
    </div>

    <div class="BoxItem__content flex-1 overflow-hidden">
      <!-- eslint-disable vue/no-v-html -->
      <h5 class="BoxItemTitle text-sm font-semibold truncate">
        <!-- eslint-disable-next-line vue/no-v-html -->
        <span v-html="highlightedTitleHtml" />
        <!-- eslint-disable-next-line vue/no-v-html -->
        <span v-if="matchAlias" class="BoxItemMatchAlias" v-html="highlightedAliasHtml" />
      </h5>
      <!-- eslint-enable vue/no-v-html -->
      <div
        v-if="isNoticeItem && (noticeAccessory || shouldShowNoticeReason)"
        class="BoxItemNoticeMeta"
      >
        <span v-if="noticeAccessory" class="BoxItemNoticeMeta__source">{{ noticeAccessory }}</span>
        <span v-if="noticeAccessory && shouldShowNoticeReason" class="BoxItemNoticeMeta__dot" />
        <span v-if="shouldShowNoticeReason" class="BoxItemNoticeMeta__reason">
          {{ noticeDescription }}
        </span>
      </div>
      <ItemSubtitle v-else-if="!isNoticeItem" :item="item" :render="render" />
    </div>

    <div class="BoxItemSignals ml-auto flex items-center gap-2">
      <div v-if="itemTags.length" class="BoxItemTags" data-testid="box-item-tags">
        <span
          v-for="tag in itemTags"
          :key="tag.key"
          class="BoxItemTag"
          :style="
            tag.color
              ? {
                  borderColor: `color-mix(in srgb, ${tag.color} 36%, var(--tx-border-color-lighter))`,
                  color: tag.color
                }
              : undefined
          "
        >
          {{ tag.text }}
        </span>
      </div>
      <span
        v-if="itemAccessory"
        class="BoxItemAccessory"
        :title="itemAccessory"
        data-testid="box-item-accessory"
      >
        {{ itemAccessory }}
      </span>
      <PluginHostTicker v-if="itemTicker" :ticker="itemTicker" compact />
      <span v-if="evidence && !isNoticeItem" class="RecommendationEvidence" :title="evidence">
        {{ evidence }}
      </span>
      <span
        v-if="resultSignal && !isNoticeItem"
        class="ResultSignal"
        :class="`ResultSignal--${resultSignal.tone}`"
        :title="resultSignalTitle"
      >
        <span class="ResultSignal__label">{{ resultSignal.label }}</span>
        <span v-if="resultSignalReason" class="ResultSignal__reason">
          · {{ resultSignalReason }}
        </span>
      </span>
      <span
        v-if="sourceMeta && !isNoticeItem && !hideSourceBadge && !compact"
        class="SourceBadge text-10px text-slate-400 dark:text-slate-500 uppercase font-semibold"
        :title="sourceMeta.label"
      >
        <i :class="sourceMeta.icon" class="text-[var(--tx-text-color-secondary)]" />
        <span class="SourceBadge__label">{{ sourceMeta.label }}</span>
      </span>
      <span v-if="showQuickKey" class="QuickKeyPill">{{ quickKeyLabel }}</span>
    </div>

    <div
      class="BoxItem__accent absolute left-0 top-[25%] h-[50%] w-1 rounded-3xl bg-[var(--tx-color-primary)] shadow-[0_0_2px_0_var(--tx-color-primary)] transition-opacity duration-200 opacity-0 group-[.is-active]:opacity-100"
    />
  </div>
</template>

<style scoped lang="scss">
.BoxItem {
  border-radius: 12px !important;
  padding: 8px !important;
}

.BoxItem.is-active {
  background-color: var(--tx-bg-color);
}

// Hover colour is immediate, never paints over the selected row, and stays off from a key press
// until the pointer moves (`data-pointer-idle` on the CoreBox wrapper). A notice row keeps its tint.
.BoxItem:not(.is-active, .BoxItem--notice, [data-pointer-idle] *):hover {
  background-color: var(--tx-fill-color-lighter);
}

// A CoreBox list showing its selection block (`data-selection-block`, useSelectionBlock): the block
// paints the active background and accent bar and moves between rows; the row's own would double
// them.
[data-selection-block] .BoxItem.is-active {
  background-color: transparent;
}

[data-selection-block] .BoxItem__accent {
  display: none;
}

.BoxItem__content {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
}

.BoxItemTitle {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.BoxItemTitle > span:first-child {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.BoxItem__content :deep(.CoreBoxTextHighlight) {
  color: var(--tx-color-primary);
  font-weight: 700;
}

.BoxItemMatchAlias {
  display: inline-block;
  flex: 0 1 auto;
  min-width: 0;
  max-width: min(36%, 128px);
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--tx-color-primary) 6%, transparent);
  color: var(--tx-text-color-secondary);
  font-size: 10px;
  font-weight: 500;
  line-height: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
}

.BoxItemMatchAlias :deep(.CoreBoxTextHighlight) {
  color: var(--tx-color-primary);
  font-weight: 700;
}

.BoxItemSignals {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 48%;
  overflow: hidden;
}

.BoxItem.is-compact .BoxItemSignals {
  gap: 4px;
  max-width: 44%;
}

.QuickKeyPill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  padding: 0 6px;
  min-width: 22px;
  height: 16px;
  border-radius: 6px;
  font-size: 10px;
  font-weight: 600;
  background: var(--tx-fill-color-dark);
  color: var(--tx-text-color-primary);
}

.RecommendationEvidence {
  display: inline-flex;
  align-items: center;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
  opacity: 0.75;
}

.SourceBadge {
  display: inline-flex;
  align-items: center;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 96px;
  gap: 4px;
  letter-spacing: 0.4px;
  overflow: hidden;
}

.SourceBadge__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ResultSignal {
  display: inline-flex;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  max-width: 148px;
  padding: 2px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  line-height: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ResultSignal__label {
  flex: 0 0 auto;
}

.ResultSignal__reason {
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
  opacity: 0.78;
}

.ResultSignal--info {
  color: var(--tx-color-primary);
  background: color-mix(in srgb, var(--tx-color-primary) 12%, transparent);
}

.ResultSignal--warning {
  color: var(--tx-color-warning);
  background: color-mix(in srgb, var(--tx-color-warning) 12%, transparent);
}

.ResultSignal--danger {
  color: var(--tx-color-danger);
  background: color-mix(in srgb, var(--tx-color-danger) 12%, transparent);
}

.BoxItem--notice {
  --notice-color: var(--tx-color-warning);

  border: 1px solid color-mix(in srgb, var(--notice-color) 24%, transparent);
  background: color-mix(in srgb, var(--notice-color) 8%, var(--tx-bg-color));
}

.BoxItem--notice.is-active {
  border-color: color-mix(in srgb, var(--tx-color-primary) 40%, var(--notice-color));
}

.BoxItem--notice :deep(.tuff-icon) {
  color: var(--notice-color);
}

.BoxItemNoticeMeta {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-width: 0;
  color: var(--tx-text-color-secondary);
  font-size: 11px;
  line-height: 16px;
}

.BoxItemNoticeMeta__source {
  flex: 0 0 auto;
  color: var(--notice-color);
  font-weight: 600;
}

.BoxItemNoticeMeta__dot {
  width: 3px;
  height: 3px;
  flex: 0 0 auto;
  border-radius: 999px;
  background: currentColor;
  opacity: 0.45;
}

.BoxItemNoticeMeta__reason {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.BoxItemSwatch {
  display: block;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-text-color-primary) 14%, transparent);

  &.is-circle {
    border-radius: 9999px;
  }

  &.is-rounded,
  &.is-split {
    border-radius: 7px;
  }
}

.BoxItemSvgImg {
  display: block;
  width: 28px;
  height: 28px;
  object-fit: contain;
}

.BoxItemTags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
}

.BoxItemTag {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  max-width: 84px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-secondary);
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.BoxItemAccessory {
  display: inline-block;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  line-height: 16px;
  color: var(--tx-text-color-secondary);
}

.BoxItem.is-compact .BoxItemAccessory {
  max-width: 76px;
}

// .BoxItem.recommendation {
// }
</style>
