<script setup lang="ts">
import type { ITuffIcon, TuffItem, TuffRender } from '@talex-touch/utils'
import type {
  TuffDeclarativeAspectRatio,
  TuffDeclarativeImageFit
} from '@talex-touch/utils/core-box'
import { sanitizePluginSvg, validateSwatchColor } from '@talex-touch/utils/core-box'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import DefaultIcon from '~/assets/svg/EmptyAppPlaceholder.svg'
import { TxIcon as TuffIcon } from '@talex-touch/tuffex/icon'
import { resolveI18nText } from '~/modules/lang/resolve-i18n-text'
import {
  normalizeCoreBoxIcon,
  resolveCoreBoxIconColor,
  shouldRenderCoreBoxIconColorful
} from './icon-color-mode'
import {
  formatRecommendationEvidence,
  formatRecommendationEvidenceLabel
} from './recommendation-evidence'

interface Props {
  item: TuffItem
  active: boolean
  render: TuffRender
  quickKey?: string
  /** Icon only: the title and badge recede (shrink and fade) and the key hint moves under the icon. */
  compact?: boolean

  /** Declarative plugin visual grid mode (swatch tiles, SVG tiles, aspectRatio). */
  declarative?: boolean
  aspectRatio?: TuffDeclarativeAspectRatio
  fit?: TuffDeclarativeImageFit
}

const props = defineProps<Props>()
const { t } = useI18n()

const displayIcon = computed<ITuffIcon>(() => normalizeCoreBoxIcon(props.render?.basic?.icon))
const iconStyle = computed(() => ({
  '--icon-color': resolveCoreBoxIconColor(displayIcon.value)
}))

const isPinned = computed(() => props.item.meta?.pinned?.isPinned)
const title = computed(() => resolveI18nText(props.render.basic?.title || '', t))
const subtitle = computed(() =>
  resolveI18nText(props.render.basic?.accessory || props.render.basic?.subtitle || '', t)
)

const declarativeSwatch = computed(() => {
  if (displayIcon.value.type !== 'swatch') return null
  const primary = validateSwatchColor(displayIcon.value.value)
  if (!primary.ok) return null
  const secondaryResult = displayIcon.value.secondary
    ? validateSwatchColor(displayIcon.value.secondary)
    : null
  const secondary = secondaryResult?.ok ? secondaryResult.color : null
  const shape = displayIcon.value.shape ?? (secondary ? 'split' : 'rounded')
  return { primary: primary.color, secondary, shape }
})

const declarativeSwatchStyle = computed((): Record<string, string> => {
  const swatch = declarativeSwatch.value
  if (!swatch) return {}
  if (swatch.secondary && swatch.shape === 'split') {
    return {
      background: `linear-gradient(135deg, ${swatch.primary} 0 50%, ${swatch.secondary} 50% 100%)`
    }
  }
  return { backgroundColor: swatch.primary }
})

const declarativeSvgDataUri = computed(() => {
  if (displayIcon.value.type !== 'svg') return null
  const result = sanitizePluginSvg(displayIcon.value.value)
  return result.ok ? result.dataUri : null
})

const stageAspectRatio = computed(() => {
  switch (props.aspectRatio) {
    case '4:3':
      return '4 / 3'
    case '16:9':
      return '16 / 9'
    default:
      return '1 / 1'
  }
})

const stageImageFit = computed(() => (props.fit === 'cover' ? 'cover' : 'contain'))

const useDeclarativeStage = computed(
  () =>
    props.declarative === true ||
    Boolean(declarativeSwatch.value) ||
    Boolean(declarativeSvgDataUri.value)
)
const shouldRenderIconColorful = computed(() =>
  shouldRenderCoreBoxIconColorful(props.render.basic?.icon)
)
const recommendationBadge = computed(() => {
  const meta = props.item.meta as Record<string, unknown> | undefined
  const recommendation = meta?.recommendation as
    | { badge?: { variant?: string; icon?: string; text?: string } }
    | undefined
  return recommendation?.badge
})
const recommendationBadgeIcon = computed(() => {
  const icon = recommendationBadge.value?.icon?.trim()
  return icon?.startsWith('i-') ? icon : ''
})
/** Main sends an `$i18n:` key so one badge table serves both locales. */
const recommendationBadgeText = computed(() =>
  resolveI18nText(recommendationBadge.value?.text ?? '', t)
)
const executeCount = computed(() => props.item.meta?.usageStats?.executeCount ?? 0)
const usageTitle = computed(() =>
  t(props.item.kind === 'app' ? 'corebox.usage.launchCount' : 'corebox.usage.useCount', {
    count: executeCount.value
  })
)
const badgeTitle = computed(() => {
  const recommendation = props.item.meta?.recommendation
  if (recommendation?.source === 'pinned') return recommendationBadgeText.value
  return recommendation
    ? formatRecommendationEvidence(recommendation.source, recommendation.evidence, t)
    : ''
})
/**
 * Contextual evidence ("Often from Xcode", "Yesterday 09:12") replaces the generic badge text; a
 * tile's place in the grid says nothing about why it is there, so the badge has to.
 */
const badgeText = computed(() => {
  const recommendation = props.item.meta?.recommendation
  const label = recommendation
    ? formatRecommendationEvidenceLabel(recommendation.source, recommendation.evidence, t)
    : ''
  return label || recommendationBadgeText.value
})
</script>

<template>
  <div
    class="BoxGridItem fake-background"
    :data-corebox-item-id="item.id"
    :class="{
      'is-active': active,
      'is-pinned': isPinned,
      'is-compact': compact,
      'is-declarative': useDeclarativeStage
    }"
  >
    <!-- Counter-scaled by the FLIP morph, so the content keeps its size while the box changes. -->
    <div class="BoxGridItem-Inner" data-flip-inner>
      <div
        v-if="useDeclarativeStage"
        class="BoxGridItem-Stage"
        :class="{
          'is-swatch': Boolean(declarativeSwatch),
          'is-circle': declarativeSwatch?.shape === 'circle'
        }"
        :style="{ aspectRatio: stageAspectRatio }"
        data-testid="grid-item-stage"
      >
        <span
          v-if="declarativeSwatch"
          class="BoxGridItem-StageSwatch"
          :class="`is-${declarativeSwatch.shape}`"
          :style="declarativeSwatchStyle"
          data-testid="grid-item-swatch"
        />
        <img
          v-else-if="declarativeSvgDataUri"
          class="BoxGridItem-StageSvg"
          :src="declarativeSvgDataUri"
          :alt="title"
          :style="{ objectFit: stageImageFit }"
          data-testid="grid-item-svg"
        />
        <TuffIcon
          v-else
          :empty="DefaultIcon"
          :icon="displayIcon"
          :alt="title"
          :size="40"
          :colorful="shouldRenderIconColorful"
          :style="iconStyle"
        />
      </div>
      <div v-else class="BoxGridItem-Icon">
        <TuffIcon
          :empty="DefaultIcon"
          :icon="displayIcon"
          :alt="title"
          :size="36"
          :colorful="shouldRenderIconColorful"
          :style="iconStyle"
        />
        <span v-if="isPinned" class="BoxGridItem-Pin">
          <i class="i-ri-pushpin-2-fill" />
        </span>
      </div>
      <span class="BoxGridItem-Title">{{ title }}</span>
      <span
        v-if="useDeclarativeStage && subtitle && !compact"
        class="BoxGridItem-Subtitle"
        :title="subtitle"
      >
        {{ subtitle }}
      </span>
      <span
        v-if="recommendationBadge"
        class="BoxGridItem-Badge"
        :class="`badge-${recommendationBadge.variant}`"
        :title="badgeTitle"
      >
        <TuffIcon
          v-if="recommendationBadgeIcon"
          :name="recommendationBadgeIcon"
          :size="11"
          aria-hidden="true"
        />
        <span class="BoxGridItem-BadgeText">{{ badgeText }}</span>
        <span
          v-if="executeCount > 0"
          data-corebox-usage-count
          :title="usageTitle"
          :aria-label="usageTitle"
          >· {{ executeCount }}</span
        >
      </span>
      <span v-if="quickKey" class="BoxGridItem-QuickKeyInline">{{ quickKey }}</span>
    </div>
    <span v-if="quickKey" class="BoxGridItem-QuickKey">{{ quickKey }}</span>
  </div>
</template>

<style scoped lang="scss">
// Only transform and opacity animate here. Layout — padding, the label rows, the key under the
// icon — switches in one pass, and the FLIP driven from CoreBox carries the box from its old size
// to the new one on the compositor. Transitioning padding, icon size and label height instead
// re-laid out the whole grid on every frame of a collapse, which is what stuttered.
.BoxGridItem {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 0.5rem;
  border-radius: 16px;
  cursor: pointer;
  position: relative;
  min-width: 0;
  box-sizing: border-box;

  --fake-inner-opacity: 0;
  // Keep the border width constant and only recolor it on hover/active. The
  // previous 5px→1px swap changed the box size on every state change, which
  // reflows the card (and, under content-box sizing, offsets its row
  // neighbours — the misaligned recommend cards).
  border: 1px solid transparent;

  &:hover {
    --fake-inner-opacity: 0.5;
    border-color: var(--tx-border-color);
  }

  &.is-active {
    --fake-inner-opacity: 0.75;
    border-color: var(--tx-color-primary);
  }

  &.is-pinned .BoxGridItem-Icon::after {
    content: '';
    position: absolute;
    inset: -2px;
    border-radius: 14px;
    border: 1px dashed var(--tx-color-warning);
    pointer-events: none;
  }

  &.is-compact {
    padding: 6px;
  }
}

.BoxGridItem-Inner {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  min-width: 0;
}

// The icon keeps its 36px box in both states; a compact tile scales it down visually instead of
// resizing it, so the change rides the compositor.
.BoxGridItem-Icon {
  position: relative;
  width: 36px;
  height: 36px;
  transition: transform 0.2s ease;
}

.BoxGridItem.is-compact .BoxGridItem-Icon {
  transform: scale(0.78);
}

.BoxGridItem-Pin {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--tx-color-warning);
  border-radius: 50%;
  font-size: 10px;
  color: #fff;
}

.BoxGridItem-Title {
  font-size: 11px;
  font-weight: 500;
  text-align: center;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tx-text-color-primary);
  line-height: 1.2;
}

.BoxGridItem-Title,
.BoxGridItem-Badge {
  margin-top: 4px;
  transform-origin: 50% 0;
  transition:
    opacity 0.16s ease 0.06s,
    transform 0.2s ease;
}

// Compact: out of flow at once (the box shrinks in one layout pass and the FLIP morphs it) and
// fading where they stood; back in flow at once and fading in when the tile expands.
.BoxGridItem.is-compact {
  .BoxGridItem-Title,
  .BoxGridItem-Badge {
    position: absolute;
    top: 40px;
    left: 0;
    right: 0;
    width: max-content;
    max-width: 100%;
    margin: 0 auto;
    opacity: 0;
    transform: scale(0.6);
    pointer-events: none;
    transition:
      opacity 0.12s ease,
      transform 0.18s ease;
  }
}

.BoxGridItem-QuickKey {
  position: absolute;
  top: 8px;
  right: 8px;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 4px;
  border-radius: 8px;
  background: var(--tx-fill-color-dark);
  color: var(--tx-text-color-primary);
  transform-origin: 100% 0;
  transition:
    opacity 0.14s ease,
    transform 0.14s ease;
}

// No room beside a 28px icon for the corner badge, and the title it used to sit above is gone, so
// a compact tile shows the key under the icon instead. Two elements cross-fade: `position` cannot
// animate, and a badge that teleports reads as a glitch.
.BoxGridItem-QuickKeyInline {
  display: none;
  margin-top: 3px;
  padding: 1px 3px;
  font-size: 9px;
  font-weight: 600;
  line-height: 1.1;
  border-radius: 6px;
  background: var(--tx-fill-color-dark);
  color: var(--tx-text-color-primary);
  transform-origin: 50% 0;
}

.BoxGridItem.is-compact {
  .BoxGridItem-QuickKey {
    opacity: 0;
    transform: scale(0.6);
    pointer-events: none;
  }

  .BoxGridItem-QuickKeyInline {
    display: inline-block;
    animation: tile-key-in 0.2s ease both;
  }
}

@keyframes tile-key-in {
  from {
    opacity: 0;
    transform: scale(0.6);
  }

  to {
    opacity: 1;
    transform: none;
  }
}

.BoxGridItem-Badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 12px;
  white-space: nowrap;
  box-sizing: border-box;

  // An app name can outgrow the tile; the title attribute carries the full sentence.
  .BoxGridItem-BadgeText {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &.badge-frequent {
    background: rgba(255, 107, 107, 0.15);
    color: #ff6b6b;
  }

  &.badge-recent {
    background: rgba(78, 205, 196, 0.15);
    color: #4ecdc4;
  }

  &.badge-trending {
    background: rgba(255, 159, 67, 0.15);
    color: #ff9f43;
  }

  &.badge-intelligent {
    background: rgba(116, 185, 255, 0.15);
    color: #74b9ff;
  }

  &.badge-newly-installed {
    background: rgba(162, 155, 254, 0.15);
    color: #a29bfe;
  }

  &.badge-plugin {
    background: rgba(153, 128, 250, 0.15);
    color: #9980fa;
  }
}

.BoxGridItem.is-declarative {
  padding: 6px;
  border-radius: 12px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color);

  &:hover {
    border-color: var(--tx-border-color);
  }

  &.is-active {
    border-color: var(--tx-color-primary);
    background: var(--tx-fill-color-lighter);
  }
}

.BoxGridItem-Stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  border-radius: 8px;
  overflow: hidden;
  background: var(--tx-fill-color-lighter);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-text-color-primary) 8%, transparent);

  &.is-swatch {
    background: transparent;
    box-shadow: none;
  }
}

.BoxGridItem-StageSwatch {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 8px;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-text-color-primary) 14%, transparent);

  &.is-circle {
    width: 72%;
    height: 72%;
    border-radius: 9999px;
  }
}

.BoxGridItem-StageSvg {
  display: block;
  width: 68%;
  height: 68%;
}

.BoxGridItem-Subtitle {
  margin-top: 2px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  line-height: 1.2;
  color: var(--tx-text-color-secondary);
}
</style>
