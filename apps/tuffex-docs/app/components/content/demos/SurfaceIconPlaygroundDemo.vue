<script setup lang="ts">
import { computed, ref } from 'vue'

const { locale } = useI18n()

const BACKDROPS = ['sonoma', 'dusk', 'studio'] as const
const SURFACES = ['glass', 'refraction', 'blur', 'base', 'solid', 'tinted', 'none'] as const
const SURFACE_MODES = ['refraction', 'blur', 'acrylic', 'mica', 'pure'] as const
const LABEL_PLACEMENTS = ['bottom', 'top', 'start', 'end', 'inside-end', 'inside-start', 'inside-bottom'] as const
const BADGE_MODES = ['none', 'dot', 'count', 'text'] as const
const BADGE_PLACEMENTS = ['top-right', 'bottom-right', 'top-left', 'bottom-left'] as const
const BADGE_VARIANTS = ['default', 'primary', 'success', 'warning', 'error'] as const
const TONES = ['neutral', 'primary', 'success', 'warning', 'danger', 'info'] as const
const SIZES = ['sm', 'md', 'lg'] as const

type BackdropOption = (typeof BACKDROPS)[number]
type SurfaceOption = (typeof SURFACES)[number]
type SurfaceModeOption = (typeof SURFACE_MODES)[number]
type LabelPlacementOption = (typeof LABEL_PLACEMENTS)[number]
type BadgeModeOption = (typeof BADGE_MODES)[number]
type BadgePlacementOption = (typeof BADGE_PLACEMENTS)[number]
type BadgeVariantOption = (typeof BADGE_VARIANTS)[number]
type ToneOption = (typeof TONES)[number]
type SizeOption = (typeof SIZES)[number]

const backdrop = ref<BackdropOption>('sonoma')
const surface = ref<SurfaceOption>('glass')
const surfaceMode = ref<SurfaceModeOption>('acrylic')
const labelPlacement = ref<LabelPlacementOption>('bottom')
const badgeMode = ref<BadgeModeOption>('count')
const badgeCount = ref(3)
const badgePlacement = ref<BadgePlacementOption>('top-right')
const badgeVariant = ref<BadgeVariantOption>('error')
const tone = ref<ToneOption>('neutral')
const size = ref<SizeOption>('lg')
const touch = ref(true)
const interactive = ref(true)
const glow = ref(true)
const clickCount = ref(0)

const isDarkStage = computed(() => backdrop.value !== 'studio')
const showSurfaceMode = computed(() => surface.value === 'base')

const resolvedBadge = computed<boolean | number | string | undefined>(() => {
  if (badgeMode.value === 'none')
    return undefined
  if (badgeMode.value === 'dot')
    return true
  if (badgeMode.value === 'count')
    return badgeCount.value
  return 'NEW'
})

const copy = computed(() => (locale.value === 'zh'
  ? {
      hint: '全材质自带 TxTouchSurface 液态物理：悬停磁吸倾角、划动拉伸与按压膨胀回弹。',
      tileLabel: '琉光应用',
      clicks: '点击',
      bumpCount: '+1 计数',
      surface: '表面材质 (surface)',
      surfaceMode: 'Base 扩展材质 (surfaceMode)',
      labelPlacement: '标签位置 (labelPlacement)',
      badgeMode: '角标形态 (badge)',
      badgePlacement: '角标方位 (badgePlacement)',
      badgeVariant: '角标语义 (badgeVariant)',
      tone: '色调 (tone)',
      size: '尺寸 (size)',
      touch: '液态触控 (touch)',
      interactive: '交互态 (interactive)',
      glow: '高光反射 (glow)',
      backdrops: { sonoma: '碧浪壁纸', dusk: '暮色壁纸', studio: '纯色画布' },
    }
  : {
      hint: 'Built-in TxTouchSurface physics across every material: magnetic hover lean, velocity stretch, and spring swell.',
      tileLabel: 'Launcher',
      clicks: 'Clicks',
      bumpCount: '+1 count',
      surface: 'Surface material',
      surfaceMode: 'Base surface mode',
      labelPlacement: 'Label placement',
      badgeMode: 'Badge mode',
      badgePlacement: 'Badge placement',
      badgeVariant: 'Badge variant',
      tone: 'Tone',
      size: 'Size',
      touch: 'Liquid touch',
      interactive: 'Interactive',
      glow: 'Specular glow',
      backdrops: { sonoma: 'Sonoma', dusk: 'Dusk', studio: 'Studio' },
    }))

function handleTileClick() {
  clickCount.value += 1
}
</script>

<template>
  <div class="surface-icon-playground not-prose">
    <div
      class="surface-icon-playground__stage"
      :class="[
        `surface-icon-playground__stage--${backdrop}`,
        { 'is-dark-stage': isDarkStage },
      ]"
      :data-theme="isDarkStage ? 'dark' : undefined"
    >
      <div class="surface-icon-playground__stage-bar">
        <p class="surface-icon-playground__hint">
          {{ copy.hint }}
        </p>
        <div class="surface-icon-playground__swatches" role="radiogroup" aria-label="Stage backdrop">
          <button
            v-for="item in BACKDROPS"
            :key="item"
            type="button"
            class="surface-icon-playground__swatch"
            :class="[`surface-icon-playground__swatch--${item}`, { 'is-active': backdrop === item }]"
            :title="copy.backdrops[item]"
            :aria-label="copy.backdrops[item]"
            :aria-pressed="backdrop === item"
            @click="backdrop = item"
          />
        </div>
      </div>

      <div class="surface-icon-playground__preview">
        <TxSurfaceIcon
          name="i-carbon-rocket"
          :surface="surface"
          :surface-mode="surfaceMode"
          :touch="touch"
          :tone="tone"
          :size="size"
          :label="copy.tileLabel"
          :label-placement="labelPlacement"
          :badge="resolvedBadge"
          :badge-dot="badgeMode === 'dot'"
          :badge-variant="badgeVariant"
          :badge-placement="badgePlacement"
          :interactive="interactive"
          :glow="glow"
          @click="handleTileClick"
        />
      </div>

      <div class="surface-icon-playground__meta">
        <span class="surface-icon-playground__counter">
          {{ copy.clicks }}: <strong>{{ clickCount }}</strong>
        </span>
        <TxButton
          v-if="badgeMode === 'count'"
          size="sm"
          variant="ghost"
          @click="badgeCount = (badgeCount % 99) + 1"
        >
          {{ copy.bumpCount }}
        </TxButton>
      </div>
    </div>

    <div class="surface-icon-playground__controls">
      <div class="surface-icon-playground__group">
        <span class="surface-icon-playground__label">{{ copy.surface }}</span>
        <TxRadioGroup v-model="surface" type="button" size="sm">
          <TxRadio v-for="item in SURFACES" :key="item" :value="item">
            {{ item }}
          </TxRadio>
        </TxRadioGroup>
      </div>

      <div v-if="showSurfaceMode" class="surface-icon-playground__group">
        <span class="surface-icon-playground__label">{{ copy.surfaceMode }}</span>
        <TxRadioGroup v-model="surfaceMode" type="button" size="sm">
          <TxRadio v-for="item in SURFACE_MODES" :key="item" :value="item">
            {{ item }}
          </TxRadio>
        </TxRadioGroup>
      </div>

      <div class="surface-icon-playground__group">
        <span class="surface-icon-playground__label">{{ copy.labelPlacement }}</span>
        <TxRadioGroup v-model="labelPlacement" type="button" size="sm">
          <TxRadio v-for="item in LABEL_PLACEMENTS" :key="item" :value="item">
            {{ item }}
          </TxRadio>
        </TxRadioGroup>
      </div>

      <div class="surface-icon-playground__group">
        <span class="surface-icon-playground__label">{{ copy.badgeMode }}</span>
        <TxRadioGroup v-model="badgeMode" type="button" size="sm">
          <TxRadio v-for="item in BADGE_MODES" :key="item" :value="item">
            {{ item }}
          </TxRadio>
        </TxRadioGroup>
      </div>

      <div v-if="badgeMode !== 'none'" class="surface-icon-playground__group">
        <span class="surface-icon-playground__label">{{ copy.badgePlacement }}</span>
        <TxRadioGroup v-model="badgePlacement" type="button" size="sm">
          <TxRadio v-for="item in BADGE_PLACEMENTS" :key="item" :value="item">
            {{ item }}
          </TxRadio>
        </TxRadioGroup>
      </div>

      <div v-if="badgeMode !== 'none'" class="surface-icon-playground__group">
        <span class="surface-icon-playground__label">{{ copy.badgeVariant }}</span>
        <TxRadioGroup v-model="badgeVariant" type="button" size="sm">
          <TxRadio v-for="item in BADGE_VARIANTS" :key="item" :value="item">
            {{ item }}
          </TxRadio>
        </TxRadioGroup>
      </div>

      <div class="surface-icon-playground__group">
        <span class="surface-icon-playground__label">{{ copy.tone }}</span>
        <TxRadioGroup v-model="tone" type="button" size="sm">
          <TxRadio v-for="item in TONES" :key="item" :value="item">
            {{ item }}
          </TxRadio>
        </TxRadioGroup>
      </div>

      <div class="surface-icon-playground__row">
        <div class="surface-icon-playground__group">
          <span class="surface-icon-playground__label">{{ copy.size }}</span>
          <TxRadioGroup v-model="size" type="button" size="sm">
            <TxRadio v-for="item in SIZES" :key="item" :value="item">
              {{ item }}
            </TxRadio>
          </TxRadioGroup>
        </div>

        <div class="surface-icon-playground__toggles">
          <TuffSwitch v-model="touch" size="small" :label="copy.touch" />
          <TuffSwitch v-model="interactive" size="small" :label="copy.interactive" />
          <TuffSwitch v-model="glow" size="small" :label="copy.glow" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.surface-icon-playground {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
}

.surface-icon-playground__stage {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 224px;
  padding: 50px 20px 44px;
  border-radius: 18px;
  overflow: hidden;
  background: var(--tx-fill-color-lighter, #fafafa);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.surface-icon-playground__stage--sonoma {
  background:
    radial-gradient(125% 95% at 14% 96%, rgb(90 176 112 / 0.88) 0%, rgb(46 118 92 / 0.56) 36%, transparent 66%),
    radial-gradient(100% 85% at 88% 12%, rgb(104 92 162 / 0.72) 0%, rgb(42 54 114 / 0.45) 44%, transparent 74%),
    linear-gradient(148deg, #1a2452 0%, #243b68 38%, #215262 68%, #2e6d57 100%);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.12);
}

.surface-icon-playground__stage--dusk {
  background:
    radial-gradient(115% 90% at 82% 88%, rgb(212 124 88 / 0.78) 0%, rgb(156 76 92 / 0.44) 40%, transparent 70%),
    radial-gradient(95% 80% at 16% 18%, rgb(78 88 158 / 0.72) 0%, transparent 64%),
    linear-gradient(142deg, #1b1d36 0%, #34294d 46%, #663d52 82%, #8e5246 100%);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.12);
}

.surface-icon-playground__stage.is-dark-stage {
  --tx-text-color-primary: #f8fafc;
  --tx-text-color-regular: rgb(248 250 252 / 0.84);
  --tx-text-color-secondary: rgb(248 250 252 / 0.66);
  --tx-bg-color: #16181d;
  --tx-bg-color-overlay: #20232a;
  --tx-surface-raised: #242830;
  --tx-fill-color: rgb(255 255 255 / 0.14);
  --tx-fill-color-light: rgb(255 255 255 / 0.1);
  --tx-fill-color-lighter: rgb(255 255 255 / 0.08);
  --tx-border-color: rgb(255 255 255 / 0.18);
  --tx-border-color-light: rgb(255 255 255 / 0.14);
}

.surface-icon-playground__stage-bar {
  position: absolute;
  top: 12px;
  right: 14px;
  left: 16px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.surface-icon-playground__hint {
  margin: 0;
  font-size: 12px;
  color: var(--tx-text-color-secondary, #909399);
}

.surface-icon-playground__swatches {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px;
  border-radius: 999px;
  background: rgb(15 23 42 / 0.18);
  backdrop-filter: blur(10px);
}

.surface-icon-playground__stage--studio .surface-icon-playground__swatches {
  background: color-mix(in srgb, var(--tx-fill-color, #f0f2f5) 85%, transparent);
}

.surface-icon-playground__swatch {
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  cursor: pointer;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.35);
  transition: transform 140ms ease, box-shadow 140ms ease;
}

.surface-icon-playground__swatch--sonoma {
  background: linear-gradient(135deg, #27407a 0%, #3d926c 100%);
}

.surface-icon-playground__swatch--dusk {
  background: linear-gradient(135deg, #322b52 0%, #c96f53 100%);
}

.surface-icon-playground__swatch--studio {
  background: linear-gradient(135deg, #f3f4f6 0%, #cbd5e1 100%);
  box-shadow: inset 0 0 0 1px rgb(15 23 42 / 0.18);
}

.surface-icon-playground__swatch.is-active {
  transform: scale(1.12);
  box-shadow: 0 0 0 1.5px #fff, 0 0 0 3px rgb(15 23 42 / 0.35);
}

.surface-icon-playground__preview {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 96px;
}

.surface-icon-playground__meta {
  position: absolute;
  right: 14px;
  bottom: 10px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 10px;
}

.surface-icon-playground__counter {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-regular, #606266);
}

.surface-icon-playground__controls {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--tx-bg-color-overlay, #ffffff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.surface-icon-playground__group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.surface-icon-playground__label {
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-secondary, #909399);
}

.surface-icon-playground__row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px 20px;
}

.surface-icon-playground__toggles {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  padding-bottom: 4px;
}
</style>
