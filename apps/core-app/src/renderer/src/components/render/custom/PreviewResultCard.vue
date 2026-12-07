<script setup lang="ts" name="PreviewResultCard">
import type { TuffItem } from '@talex-touch/utils'
import type { PreviewCardPayload } from '@talex-touch/utils/core-box'
import { TxButton } from '@talex-touch/tuffex/button'
import { hasWindow } from '@talex-touch/utils/env'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'

interface ColorContrastReadout {
  ratio: number
  grade: 'AAA' | 'AA' | 'AA Large' | 'Fail'
}

interface ColorFormatItem {
  id: 'hex' | 'rgb' | 'hsl' | 'oklch'
  label: string
  value: string
}

interface ColorPreviewMeta {
  cssColor: string
  sourceFormat: string
  hex: string
  rgb: string
  hsl: string
  oklch: string
  alpha: number
  inSrgbGamut: boolean
  inP3Gamut: boolean
  gamut: 'srgb' | 'display-p3' | 'out-of-gamut'
  relativeLuminance: number
  recommendedForeground: string
  contrast: {
    onWhite: ColorContrastReadout
    onBlack: ColorContrastReadout
  }
  formats: ColorFormatItem[]
}

const { t, locale } = useI18n()

const props = defineProps<{
  item: TuffItem
  payload?: PreviewCardPayload
}>()

const emit = defineEmits<{
  (e: 'copy-primary'): void
  (e: 'copy-value', value: string): void
}>()

const copiedValue = ref<string | null>(null)
let copiedResetTimer: ReturnType<typeof setTimeout> | null = null

const isZh = computed(() =>
  String(locale?.value ?? 'zh-CN')
    .toLowerCase()
    .startsWith('zh')
)

const resolvedPayload = computed<PreviewCardPayload | undefined>(() => {
  if (props.payload) return props.payload
  const custom = props.item.render?.custom
  return custom?.data as PreviewCardPayload | undefined
})

const sections = computed(() => resolvedPayload.value?.sections ?? [])
const chips = computed(() => resolvedPayload.value?.chips ?? [])
const badges = computed(() => resolvedPayload.value?.badges ?? [])

const detailRows = computed(() => {
  const rows = sections.value.flatMap((section) => section.rows)
  return rows.slice(0, 4)
})

const qrCodeSrc = computed(() => {
  const render = resolvedPayload.value?.meta?.quickOps?.render
  if (render?.kind !== 'qr-code-svg') return ''
  const dataUrl = typeof render.dataUrl === 'string' ? render.dataUrl : ''
  return dataUrl.startsWith('data:image/svg+xml') ? dataUrl : ''
})

const colorPreview = computed<ColorPreviewMeta | null>(() => {
  const raw = (resolvedPayload.value?.meta as { colorPreview?: unknown } | undefined)?.colorPreview
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<ColorPreviewMeta>
  if (
    typeof candidate.cssColor !== 'string' ||
    !Array.isArray(candidate.formats) ||
    !candidate.contrast?.onWhite ||
    !candidate.contrast?.onBlack
  ) {
    return null
  }
  return candidate as ColorPreviewMeta
})

const expressionToCopy = computed(() => {
  const meta = resolvedPayload.value?.meta as
    | { resolvedQuery?: unknown; rawQuery?: unknown }
    | undefined
  const expr =
    typeof meta?.resolvedQuery === 'string' && meta.resolvedQuery.trim()
      ? meta.resolvedQuery.trim()
      : ''
  if (!expr || expr === resolvedPayload.value?.primaryValue) return ''
  if (resolvedPayload.value?.abilityId === 'preview.quickops.developer') return ''
  return expr
})

const gamutBadgeText = computed(() => {
  if (!colorPreview.value) return ''
  if (colorPreview.value.gamut === 'srgb') return 'sRGB'
  if (colorPreview.value.gamut === 'display-p3') {
    return isZh.value ? 'P3 广色域 (已映射)' : 'Display P3 (mapped)'
  }
  return isZh.value ? '超色域 (已映射)' : 'Wide Gamut (mapped)'
})

const copyExpressionLabel = computed(() => (isZh.value ? '复制表达式' : 'Copy Expr'))
const copiedLabel = computed(() => (isZh.value ? '已复制' : 'Copied'))

const accentStyle = computed(() => {
  const accent = resolvedPayload.value?.accentColor
  return accent ? { color: accent } : undefined
})

function copySpecificValue(value: string): void {
  if (!value) return
  emit('copy-value', value)
  if (hasWindow()) {
    window.dispatchEvent(
      new CustomEvent(CoreBoxEvents.preview.copy.toEventName(), {
        detail: { value }
      })
    )
  }
  copiedValue.value = value
  if (copiedResetTimer) {
    clearTimeout(copiedResetTimer)
  }
  copiedResetTimer = setTimeout(() => {
    copiedValue.value = null
    copiedResetTimer = null
  }, 1400)
}

onBeforeUnmount(() => {
  if (copiedResetTimer) {
    clearTimeout(copiedResetTimer)
    copiedResetTimer = null
  }
})
</script>

<template>
  <div class="PreviewResultCard relative">
    <gradient-border />

    <div class="card-head">
      <div class="left">
        <div v-if="resolvedPayload?.subtitle" class="badge">
          {{ resolvedPayload?.subtitle }}
        </div>
        <span class="ability-id">{{ resolvedPayload?.abilityId }}</span>
      </div>
      <div class="card-actions">
        <TxButton
          v-if="expressionToCopy"
          variant="bare"
          class="hint"
          native-type="button"
          data-testid="preview-copy-expression-btn"
          @click="copySpecificValue(expressionToCopy)"
        >
          <span class="hint-key">⌘↵</span>
          {{ copiedValue === expressionToCopy ? copiedLabel : copyExpressionLabel }}
        </TxButton>
        <TxButton
          variant="bare"
          class="hint"
          native-type="button"
          data-testid="preview-copy-primary-btn"
          @click="emit('copy-primary')"
        >
          <span class="hint-key">↵</span>
          {{ t('previewCard.common.copyResult') }}
        </TxButton>
      </div>
    </div>

    <div v-if="colorPreview" class="card-body color-card-body" data-testid="color-swatch-card">
      <div class="color-hero">
        <div class="swatch-frame" :title="colorPreview.hex">
          <div
            class="swatch-fill"
            :style="{
              backgroundColor: colorPreview.cssColor,
              color: colorPreview.recommendedForeground
            }"
          >
            <span class="swatch-sample">Aa</span>
          </div>
        </div>
        <div class="color-hero-meta">
          <div class="primary-value color-primary-value">
            {{ resolvedPayload?.primaryValue || colorPreview.hex }}
          </div>
          <div class="contrast-row">
            <span class="gamut-pill" :class="{ wide: !colorPreview.inSrgbGamut }">
              {{ gamutBadgeText }}
            </span>
            <span
              class="contrast-pill"
              :class="{ pass: colorPreview.contrast.onWhite.ratio >= 4.5 }"
            >
              {{ isZh ? '白底' : 'White' }} {{ colorPreview.contrast.onWhite.ratio }}:1 ·
              {{ colorPreview.contrast.onWhite.grade }}
            </span>
            <span
              class="contrast-pill"
              :class="{ pass: colorPreview.contrast.onBlack.ratio >= 4.5 }"
            >
              {{ isZh ? '黑底' : 'Black' }} {{ colorPreview.contrast.onBlack.ratio }}:1 ·
              {{ colorPreview.contrast.onBlack.grade }}
            </span>
          </div>
        </div>
      </div>

      <div class="color-formats-grid">
        <button
          v-for="fmt in colorPreview.formats"
          :key="fmt.id"
          type="button"
          class="color-format-btn"
          :class="{ copied: copiedValue === fmt.value }"
          :data-testid="`color-copy-${fmt.id}`"
          :title="`${fmt.label}: ${fmt.value}`"
          @click="copySpecificValue(fmt.value)"
        >
          <span class="format-label">{{ fmt.label }}</span>
          <span class="format-value">{{
            copiedValue === fmt.value ? copiedLabel : fmt.value
          }}</span>
        </button>
      </div>

      <div v-if="resolvedPayload?.warnings?.length" class="warnings">
        <div v-for="warning in resolvedPayload.warnings" :key="warning" class="warning">
          {{ warning }}
        </div>
      </div>
    </div>

    <div v-else class="card-body">
      <div class="primary">
        <div class="primary-label">
          {{ resolvedPayload?.primaryLabel || t('previewCard.common.result') }}
        </div>
        <div v-if="qrCodeSrc" class="qr-preview">
          <img :src="qrCodeSrc" :alt="t('previewCard.common.qrAlt')" />
        </div>
        <div class="primary-value" :style="accentStyle">
          {{
            qrCodeSrc ? t('previewCard.common.qrValueLabel') : resolvedPayload?.primaryValue || '--'
          }}
          <span v-if="resolvedPayload?.primaryUnit" class="primary-unit">
            {{ resolvedPayload?.primaryUnit }}
          </span>
        </div>
        <div v-if="resolvedPayload?.secondaryValue" class="primary-sub">
          <span class="label">{{ resolvedPayload?.secondaryLabel }}</span>
          <span>{{ resolvedPayload?.secondaryValue }}</span>
        </div>
      </div>
      <div v-if="resolvedPayload?.title" class="title">
        {{ resolvedPayload?.title }}
      </div>
      <div v-if="resolvedPayload?.description" class="description">
        {{ resolvedPayload?.description }}
      </div>
      <div v-if="badges.length" class="badge-row">
        <span v-for="badge in badges" :key="badge" class="pill">{{ badge }}</span>
      </div>
      <div v-if="chips.length" class="chip-row">
        <button
          v-for="(chip, index) in chips"
          :key="index"
          type="button"
          class="chip"
          :class="{ copied: copiedValue === chip.value }"
          :title="chip.value"
          @click="copySpecificValue(chip.value)"
        >
          <span class="chip-label">{{ chip.label }}</span>
          <span class="chip-value">{{
            copiedValue === chip.value ? copiedLabel : chip.value
          }}</span>
        </button>
      </div>
      <div v-if="detailRows.length" class="detail-grid">
        <div v-for="row in detailRows" :key="row.label" class="detail">
          <span class="detail-label">{{ row.label }}</span>
          <span class="detail-value" :class="{ emphasize: row.emphasize }">
            {{ row.value }}
          </span>
        </div>
      </div>
      <div v-if="resolvedPayload?.warnings?.length" class="warnings">
        <div v-for="warning in resolvedPayload.warnings" :key="warning" class="warning">
          {{ warning }}
        </div>
      </div>

      <div class="absolute right-3 bottom-3 text-[10px] op-20">
        {{ t('previewCard.common.poweredBy', { brand: 'TuffIntelligence' }) }}
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.PreviewResultCard {
  width: 100%;
  border-radius: 25px;
  padding: 0.75rem 1rem 0.75rem;
  background: var(--tx-bg-color);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--tx-text-color-secondary);

  .left {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .badge {
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--tx-color-primary-light-9);
    color: var(--tx-color-primary);
  }

  .ability-id {
    font-size: 12px;
    opacity: 0.35;
  }
}

.card-actions {
  display: flex;
  gap: 12px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);

  .hint {
    display: flex;
    align-items: center;
    gap: 4px;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
    padding: 0;
    cursor: pointer;
  }

  .hint-key {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 2px 6px;
    border-radius: 6px;
    background: var(--tx-fill-color);
    font-size: 11px;
    font-weight: 500;
    color: var(--tx-text-color-primary);
  }
}

.card-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.color-hero {
  display: flex;
  align-items: center;
  gap: 14px;
}

.swatch-frame {
  width: 60px;
  height: 60px;
  border-radius: 14px;
  flex: none;
  overflow: hidden;
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  background-image:
    linear-gradient(45deg, var(--tx-fill-color) 25%, transparent 25%),
    linear-gradient(-45deg, var(--tx-fill-color) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--tx-fill-color) 75%),
    linear-gradient(-45deg, transparent 75%, var(--tx-fill-color) 75%);
  background-size: 12px 12px;
  background-position:
    0 0,
    0 6px,
    6px -6px,
    -6px 0;
}

.swatch-fill {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.swatch-sample {
  font-size: 18px;
  font-weight: 600;
}

.color-hero-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.color-primary-value {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--tx-text-color-primary);
  word-break: break-all;
}

.contrast-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.gamut-pill,
.contrast-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-secondary);
}

.gamut-pill.wide {
  background: var(--tx-color-warning-light-9);
  color: var(--tx-color-warning-dark-2);
}

.contrast-pill.pass {
  background: var(--tx-color-success-light-9);
  color: var(--tx-color-success-dark-2);
}

.color-formats-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.color-format-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 10px;
  border: none;
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-primary);
  text-align: left;
  cursor: pointer;

  &:hover,
  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1px var(--tx-color-primary);
    background: var(--tx-fill-color);
  }

  &.copied {
    box-shadow: inset 0 0 0 1px var(--tx-color-success);
  }

  .format-label {
    font-size: 11px;
    color: var(--tx-text-color-secondary);
  }

  .format-value {
    font-size: 13px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    word-break: break-all;
  }
}

.primary {
  display: flex;
  flex-direction: column;
  gap: 6px;

  .primary-label {
    font-size: 12px;
    color: var(--tx-text-color-secondary);
  }

  .primary-value {
    font-size: 32px;
    font-weight: 600;
    line-height: 1.1;

    .primary-unit {
      font-size: 16px;
      margin-left: 8px;
      color: var(--tx-text-color-secondary);
    }
  }

  .qr-preview {
    width: 148px;
    height: 148px;
    padding: 10px;
    border-radius: 8px;
    background: var(--tx-bg-color-overlay);
    border: 1px solid var(--tx-border-color-lighter);

    img {
      display: block;
      width: 100%;
      height: 100%;
      image-rendering: pixelated;
    }
  }

  .primary-sub {
    font-size: 13px;
    color: var(--tx-text-color-secondary);
    display: flex;
    gap: 8px;
  }
}

.title {
  font-size: 14px;
  color: var(--tx-text-color-secondary);
}

.description {
  font-size: 13px;
  color: var(--tx-text-color-regular);
}

.badge-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;

  .pill {
    padding: 2px 10px;
    border-radius: 999px;
    background: var(--tx-fill-color-darker);
    font-size: 12px;
  }
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;

  .chip {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    border: none;
    border-radius: 8px;
    padding: 6px 8px;
    background: var(--tx-fill-color-light);
    min-width: 120px;
    text-align: left;
    cursor: pointer;

    &:hover,
    &:focus-visible {
      outline: none;
      box-shadow: inset 0 0 0 1px var(--tx-color-primary);
    }

    &.copied {
      box-shadow: inset 0 0 0 1px var(--tx-color-success);
    }

    .chip-label {
      font-size: 11px;
      color: var(--tx-text-color-secondary);
    }

    .chip-value {
      font-size: 13px;
      font-weight: 500;
      color: var(--tx-text-color-primary);
    }
  }
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px 12px;

  .detail {
    display: flex;
    flex-direction: column;
    gap: 2px;

    .detail-label {
      font-size: 11px;
      color: var(--tx-text-color-secondary);
      text-transform: uppercase;
    }

    .detail-value {
      font-size: 13px;
      color: var(--tx-text-color-primary);

      &.emphasize {
        font-weight: 600;
      }
    }
  }
}

.warnings {
  display: flex;
  flex-direction: column;
  gap: 6px;

  .warning {
    padding: 6px 10px;
    border-radius: 6px;
    background: var(--tx-color-warning-light-9);
    color: var(--tx-color-warning-dark-2);
    font-size: 12px;
  }
}
</style>
