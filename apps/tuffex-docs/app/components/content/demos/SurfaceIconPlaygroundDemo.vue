<script setup lang="ts">
import type { DemoBackdropId } from '~/data/demo-backdrops'
import { computed, ref } from 'vue'
import DemoStage from '~/components/docs/DemoStage.vue'

const { locale } = useI18n()

const SURFACES = ['glass', 'refraction', 'blur', 'base', 'solid', 'tinted', 'none'] as const
const SURFACE_MODES = ['refraction', 'blur', 'acrylic', 'mica', 'pure'] as const
const LABEL_PLACEMENTS = ['bottom', 'top', 'start', 'end', 'inside-end', 'inside-start', 'inside-bottom'] as const
const BADGE_MODES = ['none', 'dot', 'count', 'text'] as const
const BADGE_PLACEMENTS = ['top-right', 'bottom-right', 'top-left', 'bottom-left'] as const
const BADGE_VARIANTS = ['default', 'primary', 'success', 'warning', 'error'] as const
const TONES = ['neutral', 'primary', 'success', 'warning', 'danger', 'info'] as const
const SIZES = ['sm', 'md', 'lg'] as const

type SurfaceOption = (typeof SURFACES)[number]
type SurfaceModeOption = (typeof SURFACE_MODES)[number]
type LabelPlacementOption = (typeof LABEL_PLACEMENTS)[number]
type BadgeModeOption = (typeof BADGE_MODES)[number]
type BadgePlacementOption = (typeof BADGE_PLACEMENTS)[number]
type BadgeVariantOption = (typeof BADGE_VARIANTS)[number]
type ToneOption = (typeof TONES)[number]
type SizeOption = (typeof SIZES)[number]

const backdrop = ref<DemoBackdropId>('sonoma')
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
    }))

function handleTileClick() {
  clickCount.value += 1
}
</script>

<template>
  <div class="surface-icon-playground not-prose">
    <DemoStage
      v-model="backdrop"
      default-backdrop="sonoma"
      :min-height="232"
      :hint="copy.hint"
    >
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

      <template #status>
        <span class="surface-icon-playground__counter">
          {{ copy.clicks }}: <strong>{{ clickCount }}</strong>
        </span>
        <button
          v-if="badgeMode === 'count'"
          type="button"
          class="surface-icon-playground__bump"
          @click="badgeCount = (badgeCount % 99) + 1"
        >
          {{ copy.bumpCount }}
        </button>
      </template>
    </DemoStage>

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

.surface-icon-playground__preview {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 96px;
}

.surface-icon-playground__counter {
  font-variant-numeric: tabular-nums;
}

.surface-icon-playground__bump {
  padding: 3px 10px;
  border: 0;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.2);
  color: var(--demo-stage-ink);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  backdrop-filter: blur(10px);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.24);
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
