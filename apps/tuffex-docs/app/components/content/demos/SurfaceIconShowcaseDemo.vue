<script setup lang="ts">
import { computed, ref } from 'vue'

const { locale } = useI18n()

type SurfaceMode = 'none' | 'solid' | 'tinted' | 'blur' | 'glass' | 'refraction' | 'base'
type ToneMode = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info'
type BadgeVariant = 'default' | 'primary' | 'success' | 'warning' | 'error'
type BadgeCorner = 'top-right' | 'bottom-right' | 'top-left' | 'bottom-left'
type LabelSide = 'bottom' | 'top' | 'start' | 'end' | 'inside-end' | 'inside-start' | 'inside-bottom'

interface SurfaceItem {
  surface: SurfaceMode
  surfaceMode?: 'acrylic' | 'mica' | 'refraction'
  icon: string
  label: string
  tone: ToneMode
}

interface BadgeItem {
  icon: string
  label: string
  badge: boolean | number | string
  dot?: boolean
  variant: BadgeVariant
  placement: BadgeCorner
}

interface LabelItem {
  placement: LabelSide
  icon: string
  label: string
}

interface ToneItem {
  tone: ToneMode
  icon: string
  label: string
}

const lastActivated = ref('')
const wallpaperStage = ref(true)

const surfaceItems: SurfaceItem[] = [
  { surface: 'none', icon: 'i-carbon-star', label: 'None', tone: 'neutral' },
  { surface: 'solid', icon: 'i-carbon-settings', label: 'Solid', tone: 'neutral' },
  { surface: 'tinted', icon: 'i-carbon-magic-wand', label: 'Tinted', tone: 'primary' },
  { surface: 'blur', icon: 'i-carbon-cloud', label: 'Blur', tone: 'neutral' },
  { surface: 'base', surfaceMode: 'acrylic', icon: 'i-carbon-layers', label: 'Base · Acrylic', tone: 'neutral' },
  { surface: 'glass', icon: 'i-carbon-compass', label: 'Glass', tone: 'neutral' },
  { surface: 'refraction', icon: 'i-carbon-aperture', label: 'Refraction', tone: 'neutral' },
]

const toneItems: ToneItem[] = [
  { tone: 'neutral', icon: 'i-carbon-home', label: 'Neutral' },
  { tone: 'primary', icon: 'i-carbon-rocket', label: 'Primary' },
  { tone: 'success', icon: 'i-carbon-checkmark-filled', label: 'Success' },
  { tone: 'warning', icon: 'i-carbon-warning-alt', label: 'Warning' },
  { tone: 'danger', icon: 'i-carbon-fire', label: 'Danger' },
  { tone: 'info', icon: 'i-carbon-information', label: 'Info' },
]

const copy = computed(() => {
  const isZh = locale.value === 'zh'
  const badgeItems: BadgeItem[] = [
    { icon: 'i-carbon-notification', label: isZh ? '收件箱' : 'Inbox', badge: 12, variant: 'error', placement: 'top-right' },
    { icon: 'i-carbon-cloud', label: isZh ? '已同步' : 'Synced', badge: true, dot: true, variant: 'success', placement: 'bottom-right' },
    { icon: 'i-carbon-plug', label: isZh ? '插件库' : 'Plugins', badge: 'NEW', variant: 'primary', placement: 'top-left' },
    { icon: 'i-carbon-security', label: isZh ? '待审核' : 'Review', badge: true, dot: true, variant: 'warning', placement: 'bottom-left' },
  ]
  const outsideLabels: LabelItem[] = [
    { placement: 'bottom', icon: 'i-carbon-folder', label: isZh ? '底部' : 'Bottom' },
    { placement: 'top', icon: 'i-carbon-terminal', label: isZh ? '顶部' : 'Top' },
    { placement: 'start', icon: 'i-carbon-search', label: isZh ? '前置' : 'Start' },
    { placement: 'end', icon: 'i-carbon-code', label: isZh ? '后置' : 'End' },
  ]
  const insideLabels: LabelItem[] = [
    { placement: 'inside-end', icon: 'i-carbon-flash', label: isZh ? '快捷指令' : 'Quick Run' },
    { placement: 'inside-start', icon: 'i-carbon-share', label: isZh ? '分享' : 'Share' },
    { placement: 'inside-bottom', icon: 'i-carbon-dashboard', label: isZh ? '工作台' : 'Console' },
  ]

  return {
    surfacesTitle: isZh ? '七种可切换材质（均自带 TxTouchSurface 液态触控）' : 'Seven switchable materials (all with built-in TxTouchSurface)',
    stageToggle: wallpaperStage.value ? (isZh ? '切到纯色底' : 'Studio') : (isZh ? '切到壁纸底' : 'Wallpaper'),
    badgesTitle: isZh ? '四角状态角标（始终锚定图标框四角）' : 'Four-corner badges (anchored to the icon surface box)',
    labelsTitle: isZh ? '外置与内置标签布局' : 'Outside and inside label placements',
    tonesTitle: isZh ? '语义色调与高光反射' : 'Semantic tones & specular feedback',
    activatedPrefix: isZh ? '最近触发：' : 'Last clicked: ',
    badgeItems,
    outsideLabels,
    insideLabels,
  }
})

function onActivate(name: string) {
  lastActivated.value = name
}
</script>

<template>
  <div class="surface-icon-showcase not-prose">
    <section
      class="surface-icon-showcase__panel"
      :class="{ 'surface-icon-showcase__panel--wallpaper': wallpaperStage }"
      :data-theme="wallpaperStage ? 'dark' : undefined"
    >
      <div class="surface-icon-showcase__head">
        <span>{{ copy.surfacesTitle }}</span>
        <div class="surface-icon-showcase__head-actions">
          <span v-if="lastActivated" class="surface-icon-showcase__status">
            {{ copy.activatedPrefix }}{{ lastActivated }}
          </span>
          <button
            type="button"
            class="surface-icon-showcase__toggle"
            @click="wallpaperStage = !wallpaperStage"
          >
            {{ copy.stageToggle }}
          </button>
        </div>
      </div>
      <div class="surface-icon-showcase__row">
        <TxSurfaceIcon
          v-for="item in surfaceItems"
          :key="item.surface"
          :name="item.icon"
          :surface="item.surface"
          :surface-mode="item.surfaceMode"
          :tone="item.tone"
          :label="item.label"
          size="lg"
          @click="onActivate(item.label)"
        />
      </div>
    </section>

    <section class="surface-icon-showcase__panel">
      <div class="surface-icon-showcase__head">
        <span>{{ copy.badgesTitle }}</span>
      </div>
      <div class="surface-icon-showcase__row">
        <TxSurfaceIcon
          v-for="item in copy.badgeItems"
          :key="item.placement"
          :name="item.icon"
          surface="solid"
          :label="item.label"
          label-placement="bottom"
          :badge="item.badge"
          :badge-dot="Boolean(item.dot)"
          :badge-variant="item.variant"
          :badge-placement="item.placement"
          size="md"
          @click="onActivate(item.label)"
        />
      </div>
    </section>

    <section class="surface-icon-showcase__panel">
      <div class="surface-icon-showcase__head">
        <span>{{ copy.labelsTitle }}</span>
      </div>
      <div class="surface-icon-showcase__row">
        <TxSurfaceIcon
          v-for="item in copy.outsideLabels"
          :key="item.placement"
          :name="item.icon"
          surface="solid"
          :label="item.label"
          :label-placement="item.placement"
          size="md"
          @click="onActivate(item.label)"
        />
      </div>
      <div class="surface-icon-showcase__divider" />
      <div class="surface-icon-showcase__row">
        <TxSurfaceIcon
          v-for="item in copy.insideLabels"
          :key="item.placement"
          :name="item.icon"
          surface="tinted"
          tone="primary"
          :label="item.label"
          :label-placement="item.placement"
          size="md"
          @click="onActivate(item.label)"
        />
      </div>
    </section>

    <section class="surface-icon-showcase__panel">
      <div class="surface-icon-showcase__head">
        <span>{{ copy.tonesTitle }}</span>
      </div>
      <div class="surface-icon-showcase__row">
        <TxSurfaceIcon
          v-for="item in toneItems"
          :key="item.tone"
          :name="item.icon"
          surface="tinted"
          :tone="item.tone"
          :label="item.label"
          size="md"
          @click="onActivate(item.label)"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.surface-icon-showcase {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.surface-icon-showcase__panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 18px 20px;
  border-radius: 16px;
  background: var(--tx-bg-color-overlay, #ffffff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.surface-icon-showcase__panel--wallpaper {
  --tx-text-color-primary: #f8fafc;
  --tx-text-color-regular: rgb(248 250 252 / 0.84);
  --tx-text-color-secondary: rgb(248 250 252 / 0.68);
  --tx-bg-color: #16181d;
  --tx-bg-color-overlay: #20232a;
  --tx-surface-raised: #242830;
  --tx-border-color: rgb(255 255 255 / 0.16);

  background:
    radial-gradient(125% 95% at 14% 96%, rgb(90 176 112 / 0.86) 0%, rgb(46 118 92 / 0.54) 36%, transparent 66%),
    radial-gradient(100% 85% at 88% 12%, rgb(104 92 162 / 0.7) 0%, rgb(42 54 114 / 0.44) 44%, transparent 74%),
    linear-gradient(148deg, #1a2452 0%, #243b68 38%, #215262 68%, #2e6d57 100%);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.12);
}

.surface-icon-showcase__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-secondary, #909399);
}

.surface-icon-showcase__head-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.surface-icon-showcase__toggle {
  padding: 3px 9px;
  border: 0;
  border-radius: 999px;
  background: color-mix(in srgb, var(--tx-text-color-primary, #303133) 10%, transparent);
  color: var(--tx-text-color-regular, #606266);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.surface-icon-showcase__status {
  color: var(--tx-text-color-regular, #606266);
}

.surface-icon-showcase__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 20px 24px;
}

.surface-icon-showcase__divider {
  height: 1px;
  background: var(--tx-border-color-extra-light, #f2f6fc);
}
</style>
