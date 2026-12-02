<script setup lang="ts">
import type { DemoBackdropId } from '~/data/demo-backdrops'
import { computed, ref } from 'vue'
import DemoStage from '~/components/docs/DemoStage.vue'

const { locale } = useI18n()

const TRIGGER_SURFACES = ['glass', 'refraction', 'blur', 'base', 'solid', 'tinted', 'none'] as const
const PANEL_BACKGROUNDS = ['refraction', 'glass', 'blur', 'pure'] as const
const ALIGNMENTS = ['end', 'start'] as const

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
  children?: DemoMenuEntry[]
}

type DemoMenuEntry = DemoMenuItem | 'separator'

const backdrop = ref<DemoBackdropId>('sonoma')
const triggerSurface = ref<TriggerSurface>('glass')
const panelBackground = ref<PanelBackground>('refraction')
const align = ref<AlignOption>('end')
const lastSelected = ref('')

const copy = computed(() => {
  const isZh = locale.value === 'zh'
  return {
    stageHint: isZh
      ? '点击琉光按钮体验连续液态形变，悬停带箭头的条目可展开二级琉光菜单。'
      : 'Click any trigger for continuous liquid morphing, and hover items with arrows to cascade Level-2 submenus.',
    basicCaption: isZh ? '圆形省略号 · 二级菜单' : 'Circular · Submenu',
    richCaption: isZh ? 'G2 方圆 · 图标与嵌套' : 'G2 squircle · Nested',
    badgeCaption: isZh ? '角标通知 · 静默时段' : 'Badge · Snooze menu',
    cardTitle: isZh ? 'TuffEx 发布清单' : 'TuffEx Release Checklist',
    cardSubtitle: isZh ? '卡片角落入口 · 支持浅色/深色与二级菜单' : 'Card-corner trigger with Light/Dark & nested submenus',
    lastAction: isZh ? '最近选择：' : 'Last selected: ',
    noneYet: isZh ? '尚未触发' : 'None yet',
    surfaceLabel: isZh ? '触发器材质 (surface)' : 'Trigger surface',
    panelLabel: isZh ? '面板材质 (panelBackground)' : 'Panel background',
    alignLabel: isZh ? '展开对齐 (align)' : 'Alignment',
    basicItems: [
      { id: 'rename', label: isZh ? '重命名' : 'Rename' },
      { id: 'duplicate', label: isZh ? '创建副本' : 'Duplicate' },
      {
        id: 'share-export',
        label: isZh ? '分享与导出' : 'Share & Export',
        children: [
          { id: 'export-png', label: isZh ? '导出为 PNG' : 'Export PNG', icon: 'i-carbon-image', shortcut: '⌘1' },
          { id: 'export-svg', label: isZh ? '导出为 SVG' : 'Export SVG', icon: 'i-carbon-chart-venn-diagram', shortcut: '⌘2' },
          { id: 'copy-md', label: isZh ? '复制 Markdown' : 'Copy Markdown', icon: 'i-carbon-document' },
          'separator',
          { id: 'send-team', label: isZh ? '发送给协作成员' : 'Send to team', icon: 'i-carbon-send' },
        ],
      },
      {
        id: 'move-to',
        label: isZh ? '移动至' : 'Move to',
        children: [
          { id: 'folder-design', label: isZh ? '设计系统' : 'Design System', icon: 'i-carbon-folder' },
          { id: 'folder-release', label: isZh ? '发布清单' : 'Release Queue', icon: 'i-carbon-folder' },
          { id: 'folder-locked', label: isZh ? '归档库（只读）' : 'Archive (read-only)', icon: 'i-carbon-locked', disabled: true },
        ],
      },
      'separator',
      { id: 'remove', label: isZh ? '移至废纸篓' : 'Move to trash', destructive: true },
    ] as DemoMenuEntry[],
    richItems: [
      { id: 'edit', label: isZh ? '编辑内容' : 'Edit', icon: 'i-carbon-edit', shortcut: '⌘E' },
      { id: 'copy', label: isZh ? '复制链接' : 'Copy link', icon: 'i-carbon-link', shortcut: '⌘L' },
      {
        id: 'export',
        label: isZh ? '导出格式' : 'Export as',
        icon: 'i-carbon-share',
        children: [
          { id: 'png', label: isZh ? 'PNG 高清图' : 'PNG Image', icon: 'i-carbon-image', shortcut: '⌘1' },
          { id: 'svg', label: isZh ? 'SVG 矢量图' : 'SVG Vector', icon: 'i-carbon-chart-venn-diagram', shortcut: '⌘2' },
          'separator',
          { id: 'pdf', label: isZh ? 'PDF 审阅稿' : 'PDF Document', icon: 'i-carbon-document-pdf', shortcut: '⌘3' },
          { id: 'json', label: isZh ? 'Design Tokens (JSON)' : 'Design Tokens (JSON)', icon: 'i-carbon-code' },
        ],
      },
      {
        id: 'move',
        label: isZh ? '移动到分组' : 'Move to group',
        icon: 'i-carbon-folder-move-to',
        children: [
          { id: 'grp-core', label: isZh ? '核心基础组件' : 'Core Components', icon: 'i-carbon-cube' },
          { id: 'grp-motion', label: isZh ? '液态动效实验' : 'Liquid Motion Lab', icon: 'i-carbon-magic-wand' },
          'separator',
          { id: 'grp-new', label: isZh ? '新建分组…' : 'New Group…', icon: 'i-carbon-add' },
        ],
      },
      { id: 'archive', label: isZh ? '归档（已锁定）' : 'Archive (locked)', icon: 'i-carbon-archive', disabled: true },
      'separator',
      { id: 'delete', label: isZh ? '永久删除' : 'Delete', icon: 'i-carbon-trash-can', shortcut: '⌫', destructive: true },
    ] as DemoMenuEntry[],
    inboxItems: [
      { id: 'sync', label: isZh ? '刷新通知' : 'Refresh inbox', icon: 'i-carbon-renew', shortcut: '⌘R' },
      {
        id: 'snooze',
        label: isZh ? '静默提醒' : 'Snooze alerts',
        icon: 'i-carbon-alarm',
        children: [
          { id: 'snooze-1h', label: isZh ? '1 小时' : 'For 1 hour' },
          { id: 'snooze-today', label: isZh ? '今天剩余时间' : 'Rest of today' },
          { id: 'snooze-tomorrow', label: isZh ? '直到明早 9:00' : 'Until tomorrow 9:00' },
        ],
      },
      { id: 'prefs', label: isZh ? '通知偏好' : 'Preferences', icon: 'i-carbon-settings', shortcut: '⌘,' },
      'separator',
      { id: 'clear', label: isZh ? '清空全部未读' : 'Clear unread', icon: 'i-carbon-trash-can', destructive: true },
    ] as DemoMenuEntry[],
    cardItems: [
      { id: 'card-copy', label: isZh ? '复制清单' : 'Duplicate list', icon: 'i-carbon-copy', shortcut: '⌘D' },
      {
        id: 'card-share',
        label: isZh ? '分享清单' : 'Share checklist',
        icon: 'i-carbon-share',
        children: [
          { id: 'card-link', label: isZh ? '复制公开链接' : 'Copy public link', icon: 'i-carbon-link' },
          { id: 'card-md', label: isZh ? '下载 Markdown' : 'Download Markdown', icon: 'i-carbon-download' },
          { id: 'card-lark', label: isZh ? '同步到协作群' : 'Send to team chat', icon: 'i-carbon-send' },
        ],
      },
      { id: 'card-pin', label: isZh ? '固定到侧栏' : 'Pin to sidebar', icon: 'i-carbon-pin' },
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
    <DemoStage
      v-model="backdrop"
      default-backdrop="sonoma"
      :min-height="268"
      :hint="copy.stageHint"
    >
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

      <template #status>
        <span>{{ copy.lastAction }}<strong>{{ lastSelected || copy.noneYet }}</strong></span>
      </template>
    </DemoStage>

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

.surface-menu-demo__triggers {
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
  color: var(--demo-stage-ink);
  text-shadow: var(--demo-stage-text-shadow);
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
