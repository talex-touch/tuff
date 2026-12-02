<script setup lang="ts">
import { computed, ref } from 'vue'

const { locale } = useI18n()

const BACKDROPS = ['sonoma', 'dusk', 'studio'] as const
const TRIGGER_SURFACES = ['glass', 'refraction', 'blur', 'base', 'solid', 'tinted', 'none'] as const
const PANEL_BACKGROUNDS = ['refraction', 'glass', 'blur', 'pure'] as const
const ALIGNMENTS = ['end', 'start'] as const

type BackdropOption = (typeof BACKDROPS)[number]
type TriggerSurface = (typeof TRIGGER_SURFACES)[number]
type PanelBackground = (typeof PANEL_BACKGROUNDS)[number]
type AlignOption = (typeof ALIGNMENTS)[number]

interface DemoMenuItem {
  id?: string
  label: string
  icon?: string
  shortcut?: string
  destructive?: boolean
  disabled?: boolean
}

type DemoMenuEntry = DemoMenuItem | 'separator'

const backdrop = ref<BackdropOption>('sonoma')
const triggerSurface = ref<TriggerSurface>('glass')
const panelBackground = ref<PanelBackground>('refraction')
const align = ref<AlignOption>('end')
const lastSelected = ref('')

const isDarkStage = computed(() => backdrop.value !== 'studio')

const copy = computed(() => {
  const isZh = locale.value === 'zh'
  return {
    stageHint: isZh
      ? '点击琉光图标按钮，体验同心圆角、原点弹簧展开与滑动高亮胶囊。'
      : 'Click any surface trigger to inspect origin-locked spring morphing and the sliding highlight pill.',
    basicCaption: isZh ? '圆形省略号菜单' : 'Circular ellipsis',
    richCaption: isZh ? 'G2 方圆 · 图标与快捷键' : 'G2 squircle · icons & keys',
    badgeCaption: isZh ? '角标通知菜单' : 'Badge trigger',
    cardTitle: isZh ? 'TuffEx 发布清单' : 'TuffEx Release Checklist',
    cardSubtitle: isZh ? '卡片角落操作入口 · 中性卡片适配' : 'Card-corner action trigger on a neutral surface',
    lastAction: isZh ? '最近选择：' : 'Last selected: ',
    noneYet: isZh ? '尚未触发' : 'None yet',
    surfaceLabel: isZh ? '触发器材质 (surface)' : 'Trigger surface',
    panelLabel: isZh ? '面板材质 (panelBackground)' : 'Panel background',
    alignLabel: isZh ? '展开对齐 (align)' : 'Alignment',
    backdrops: isZh
      ? { sonoma: '碧浪壁纸', dusk: '暮色壁纸', studio: '纯色画布' }
      : { sonoma: 'Sonoma', dusk: 'Dusk', studio: 'Studio' },
    basicItems: [
      { id: 'rename', label: isZh ? '重命名' : 'Rename' },
      { id: 'duplicate', label: isZh ? '创建副本' : 'Duplicate' },
      { id: 'pin', label: isZh ? '置顶项目' : 'Pin to top' },
      'separator',
      { id: 'remove', label: isZh ? '移至废纸篓' : 'Move to trash', destructive: true },
    ] as DemoMenuEntry[],
    richItems: [
      { id: 'edit', label: isZh ? '编辑内容' : 'Edit', icon: 'i-carbon-edit', shortcut: '⌘E' },
      { id: 'copy', label: isZh ? '复制链接' : 'Copy link', icon: 'i-carbon-link', shortcut: '⌘L' },
      { id: 'share', label: isZh ? '分享协作' : 'Share', icon: 'i-carbon-share', shortcut: '⇧⌘S' },
      { id: 'archive', label: isZh ? '归档（已锁定）' : 'Archive (locked)', icon: 'i-carbon-archive', disabled: true },
      'separator',
      { id: 'delete', label: isZh ? '永久删除' : 'Delete', icon: 'i-carbon-trash-can', shortcut: '⌫', destructive: true },
    ] as DemoMenuEntry[],
    inboxItems: [
      { id: 'sync', label: isZh ? '刷新通知' : 'Refresh inbox', icon: 'i-carbon-renew', shortcut: '⌘R' },
      { id: 'download', label: isZh ? '导出摘要' : 'Export digest', icon: 'i-carbon-download' },
      { id: 'prefs', label: isZh ? '通知偏好' : 'Preferences', icon: 'i-carbon-settings', shortcut: '⌘,' },
      'separator',
      { id: 'clear', label: isZh ? '清空全部未读' : 'Clear unread', icon: 'i-carbon-trash-can', destructive: true },
    ] as DemoMenuEntry[],
    cardItems: [
      { id: 'card-copy', label: isZh ? '复制清单' : 'Duplicate list', icon: 'i-carbon-copy', shortcut: '⌘D' },
      { id: 'card-pin', label: isZh ? '固定到侧栏' : 'Pin to sidebar', icon: 'i-carbon-pin' },
      { id: 'card-export', label: isZh ? '下载 Markdown' : 'Download Markdown', icon: 'i-carbon-download' },
      'separator',
      { id: 'card-delete', label: isZh ? '删除清单' : 'Delete list', icon: 'i-carbon-trash-can', destructive: true },
    ] as DemoMenuEntry[],
  }
})

function onSelect(item: { label: string }) {
  lastSelected.value = item.label
}
</script>

<template>
  <div class="surface-menu-demo not-prose">
    <div
      class="surface-menu-demo__stage"
      :class="[
        `surface-menu-demo__stage--${backdrop}`,
        { 'is-dark-stage': isDarkStage },
      ]"
      :data-theme="isDarkStage ? 'dark' : undefined"
    >
      <div class="surface-menu-demo__stage-bar">
        <p class="surface-menu-demo__hint">
          {{ copy.stageHint }}
        </p>
        <div class="surface-menu-demo__swatches" role="radiogroup" aria-label="Stage backdrop">
          <button
            v-for="item in BACKDROPS"
            :key="item"
            type="button"
            class="surface-menu-demo__swatch"
            :class="[`surface-menu-demo__swatch--${item}`, { 'is-active': backdrop === item }]"
            :title="copy.backdrops[item]"
            :aria-label="copy.backdrops[item]"
            :aria-pressed="backdrop === item"
            @click="backdrop = item"
          />
        </div>
      </div>

      <div class="surface-menu-demo__triggers">
        <div class="surface-menu-demo__slot">
          <TxSurfaceMenu
            :items="copy.basicItems"
            :surface="triggerSurface"
            :panel-background="panelBackground"
            :align="align"
            size="md"
            radius="999px"
            @select="onSelect"
          />
          <span class="surface-menu-demo__caption">{{ copy.basicCaption }}</span>
        </div>

        <div class="surface-menu-demo__slot">
          <TxSurfaceMenu
            :items="copy.richItems"
            :surface="triggerSurface"
            :panel-background="panelBackground"
            :align="align"
            size="md"
            @select="onSelect"
          />
          <span class="surface-menu-demo__caption">{{ copy.richCaption }}</span>
        </div>

        <div class="surface-menu-demo__slot">
          <TxSurfaceMenu
            :items="copy.inboxItems"
            name="i-carbon-notification"
            :surface="triggerSurface"
            :panel-background="panelBackground"
            :align="align"
            size="md"
            :badge="4"
            badge-variant="error"
            badge-placement="top-right"
            @select="onSelect"
          />
          <span class="surface-menu-demo__caption">{{ copy.badgeCaption }}</span>
        </div>
      </div>

      <div class="surface-menu-demo__status">
        {{ copy.lastAction }}<strong>{{ lastSelected || copy.noneYet }}</strong>
      </div>
    </div>

    <div class="surface-menu-demo__card">
      <div class="surface-menu-demo__card-meta">
        <span class="surface-menu-demo__card-title">{{ copy.cardTitle }}</span>
        <span class="surface-menu-demo__card-sub">{{ copy.cardSubtitle }}</span>
      </div>
      <TxSurfaceMenu
        :items="copy.cardItems"
        surface="solid"
        :panel-background="panelBackground"
        align="end"
        size="sm"
        @select="onSelect"
      />
    </div>

    <div class="surface-menu-demo__controls">
      <div class="surface-menu-demo__group">
        <span class="surface-menu-demo__label">{{ copy.surfaceLabel }}</span>
        <TxRadioGroup v-model="triggerSurface" type="button" size="sm">
          <TxRadio v-for="item in TRIGGER_SURFACES" :key="item" :value="item">
            {{ item }}
          </TxRadio>
        </TxRadioGroup>
      </div>

      <div class="surface-menu-demo__row">
        <div class="surface-menu-demo__group">
          <span class="surface-menu-demo__label">{{ copy.panelLabel }}</span>
          <TxRadioGroup v-model="panelBackground" type="button" size="sm">
            <TxRadio v-for="item in PANEL_BACKGROUNDS" :key="item" :value="item">
              {{ item }}
            </TxRadio>
          </TxRadioGroup>
        </div>

        <div class="surface-menu-demo__group">
          <span class="surface-menu-demo__label">{{ copy.alignLabel }}</span>
          <TxRadioGroup v-model="align" type="button" size="sm">
            <TxRadio v-for="item in ALIGNMENTS" :key="item" :value="item">
              {{ item }}
            </TxRadio>
          </TxRadioGroup>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.surface-menu-demo {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.surface-menu-demo__stage {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 218px;
  padding: 50px 20px 44px;
  border-radius: 18px;
  overflow: hidden;
  background: var(--tx-fill-color-lighter, #fafafa);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.surface-menu-demo__stage--sonoma {
  background:
    radial-gradient(125% 95% at 14% 96%, rgb(90 176 112 / 0.88) 0%, rgb(46 118 92 / 0.56) 36%, transparent 66%),
    radial-gradient(100% 85% at 88% 12%, rgb(104 92 162 / 0.72) 0%, rgb(42 54 114 / 0.45) 44%, transparent 74%),
    linear-gradient(148deg, #1a2452 0%, #243b68 38%, #215262 68%, #2e6d57 100%);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.12);
}

.surface-menu-demo__stage--dusk {
  background:
    radial-gradient(115% 90% at 82% 88%, rgb(212 124 88 / 0.78) 0%, rgb(156 76 92 / 0.44) 40%, transparent 70%),
    radial-gradient(95% 80% at 16% 18%, rgb(78 88 158 / 0.72) 0%, transparent 64%),
    linear-gradient(142deg, #1b1d36 0%, #34294d 46%, #663d52 82%, #8e5246 100%);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.12);
}

.surface-menu-demo__stage.is-dark-stage {
  --tx-text-color-primary: #f8fafc;
  --tx-text-color-regular: rgb(248 250 252 / 0.84);
  --tx-text-color-secondary: rgb(248 250 252 / 0.66);
  --tx-bg-color: #16181d;
  --tx-bg-color-overlay: #20232a;
  --tx-surface-raised: #242830;
  --tx-border-color: rgb(255 255 255 / 0.16);
}

.surface-menu-demo__stage-bar {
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

.surface-menu-demo__hint {
  margin: 0;
  font-size: 12px;
  color: var(--tx-text-color-secondary, #909399);
}

.surface-menu-demo__swatches {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px;
  border-radius: 999px;
  background: rgb(15 23 42 / 0.18);
  backdrop-filter: blur(10px);
}

.surface-menu-demo__stage--studio .surface-menu-demo__swatches {
  background: color-mix(in srgb, var(--tx-fill-color, #f0f2f5) 85%, transparent);
}

.surface-menu-demo__swatch {
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  cursor: pointer;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.35);
  transition: transform 140ms ease, box-shadow 140ms ease;
}

.surface-menu-demo__swatch--sonoma {
  background: linear-gradient(135deg, #27407a 0%, #3d926c 100%);
}

.surface-menu-demo__swatch--dusk {
  background: linear-gradient(135deg, #322b52 0%, #c96f53 100%);
}

.surface-menu-demo__swatch--studio {
  background: linear-gradient(135deg, #f3f4f6 0%, #cbd5e1 100%);
  box-shadow: inset 0 0 0 1px rgb(15 23 42 / 0.18);
}

.surface-menu-demo__swatch.is-active {
  transform: scale(1.12);
  box-shadow: 0 0 0 1.5px #fff, 0 0 0 3px rgb(15 23 42 / 0.35);
}

.surface-menu-demo__triggers {
  position: relative;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: center;
  gap: 28px 40px;
}

.surface-menu-demo__slot {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.surface-menu-demo__caption {
  font-size: 12px;
  color: var(--tx-text-color-regular, #606266);
}

.surface-menu-demo__status {
  position: absolute;
  right: 16px;
  bottom: 10px;
  z-index: 2;
  font-size: 12px;
  color: var(--tx-text-color-regular, #606266);
}

.surface-menu-demo__card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 14px;
  background: var(--tx-bg-color-overlay, #ffffff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.surface-menu-demo__card-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.surface-menu-demo__card-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--tx-text-color-primary, #303133);
}

.surface-menu-demo__card-sub {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #909399);
}

.surface-menu-demo__controls {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--tx-bg-color-overlay, #ffffff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.surface-menu-demo__group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.surface-menu-demo__label {
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-secondary, #909399);
}

.surface-menu-demo__row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px 20px;
}
</style>
