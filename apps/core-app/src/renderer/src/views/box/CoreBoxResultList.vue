<script setup lang="ts" name="CoreBoxResultList">
import type { TuffItem } from '@talex-touch/utils'
import type { ComponentPublicInstance } from 'vue'
import { computed, onMounted, ref, watch } from 'vue'
import CoreBoxSelectionBlock from '~/components/render/CoreBoxSelectionBlock.vue'
import { useListFlip } from '~/modules/box/adapter/hooks/useListFlip'
import { useSelectionBlock } from '~/modules/box/adapter/hooks/useSelectionBlock'
import { useVirtualList } from '~/modules/box/adapter/hooks/useVirtualList'
import CoreBoxResultItem from './CoreBoxResultItem.vue'
import { getStaggerDelay } from './stagger-delay'

const props = defineProps<{
  items: readonly TuffItem[]
  focus: number
  compact: boolean
  resultTransitionEnabled: boolean
  listFlipEnabled: boolean
  staggerEnabled: boolean
  newItemIds: ReadonlySet<string>
  activePluginName: string | null
  shouldAnimate: () => boolean
  getViewportEl: () => HTMLElement | undefined
  getPointerIdleHost: () => HTMLElement | null
  registerItem: (el: Element | ComponentPublicInstance | null, index: number) => void
}>()

const emit = defineEmits<{
  (e: 'trigger', index: number, item: TuffItem): void
}>()

const listRef = ref<HTMLElement | null>(null)
const selectionBlockRef = ref<ComponentPublicInstance | null>(null)

function resolveScrollContainer(): HTMLElement | null {
  const viewport = props.getViewportEl()
  if (!viewport) return null
  if (
    viewport.matches('.tx-scroll__native, .tx-scroll__wrapper, .tx-scroll__wrap, .corebox-scroll')
  ) {
    return viewport
  }
  return (
    viewport.querySelector<HTMLElement>(
      '.tx-scroll__native, .tx-scroll__wrapper, .tx-scroll__wrap, .tx-scroll-wrap, .el-scrollbar__wrap, .corebox-scroll'
    ) ?? viewport
  )
}

const itemsRef = computed(() => props.items)

const virtualList = useVirtualList({
  items: itemsRef,
  getScrollElement: resolveScrollContainer
})

const listStyle = computed(() => {
  const top = virtualList.paddingTop.value
  const bottom = virtualList.paddingBottom.value
  if (top <= 0 && bottom <= 0) return undefined
  return {
    paddingTop: top > 0 ? `${top}px` : undefined,
    paddingBottom: bottom > 0 ? `${bottom}px` : undefined
  }
})

function shouldHideSourceBadge(item: TuffItem): boolean {
  if (props.compact) return true
  if (!props.activePluginName) return false
  return (
    item.meta?.pluginName === props.activePluginName || item.source?.name === props.activePluginName
  )
}

const pointerIdleHostRef = computed(() => props.getPointerIdleHost())

const selectionBlock = useSelectionBlock({
  container: listRef,
  block: () => selectionBlockRef.value?.$el as HTMLElement | undefined,
  focus: () => props.focus,
  items: () => props.items,
  shouldAnimate: props.shouldAnimate,
  pointerIdleHost: pointerIdleHostRef
})

useListFlip({
  container: listRef,
  viewport: props.getViewportEl,
  items: () => props.items,
  enabled: () => props.resultTransitionEnabled && !virtualList.isVirtualized.value,
  shouldAnimate: props.shouldAnimate,
  follower: selectionBlock.follower
})

onMounted(() => {
  virtualList.syncScrollElement()
})

watch(
  () => props.items.length,
  () => {
    virtualList.syncScrollElement()
  },
  { flush: 'post' }
)

defineExpose({
  listRef,
  getItemOffset: virtualList.getItemOffset,
  getItemHeight: virtualList.getItemHeight,
  isVirtualized: virtualList.isVirtualized,
  syncScrollElement: virtualList.syncScrollElement
})
</script>

<template>
  <div
    ref="listRef"
    class="item-list"
    :class="{
      'result-layout-motion': resultTransitionEnabled,
      'item-list--flip': listFlipEnabled
    }"
    :style="listStyle"
  >
    <template v-for="entry in virtualList.visibleEntries.value" :key="entry.key">
      <div
        v-if="entry.sectionHeader"
        class="CoreBox-ListSectionHeader"
        role="presentation"
        data-testid="list-section-header"
      >
        <span class="CoreBox-ListSectionTitle">
          {{ entry.sectionHeader.title }}
        </span>
        <span v-if="entry.sectionHeader.subtitle" class="CoreBox-ListSectionSubtitle">
          {{ entry.sectionHeader.subtitle }}
        </span>
      </div>
      <CoreBoxResultItem
        :ref="(el) => registerItem(el, entry.index)"
        :active="focus === entry.index"
        :item="entry.item"
        :index="entry.index"
        :compact="compact"
        :hide-source-badge="shouldHideSourceBadge(entry.item)"
        :is-new="staggerEnabled && newItemIds.has(entry.item.id)"
        :stagger-delay-sec="staggerEnabled ? getStaggerDelay(entry.index, items.length) : undefined"
        @trigger="(idx, it) => emit('trigger', idx, it)"
      />
    </template>
    <CoreBoxSelectionBlock ref="selectionBlockRef" />
  </div>
</template>

<style lang="scss">
div.CoreBoxRes.CoreBoxRes--widget {
  overflow: hidden;

  .CoreBoxRes-Main {
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .CoreBoxRes-Widget {
    flex: 1;
    width: 100%;
    height: 100%;
    display: flex;
  }

  .CoreBoxRender-Widget {
    width: 100%;
    height: 100%;
  }

  .CoreBoxRender-Custom {
    margin: 0;
    height: 100%;
    border-radius: 0;
    border-color: transparent;
  }
}

.CoreBoxRes-Main > .scroll-area .item-list {
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  width: 100%;
}

.CoreBoxRes-Main > .scroll-area .item-list.item-list--flip {
  overflow-anchor: none;
}

.result-layout-motion {
  animation: result-layout-in 0.12s ease-out;
  animation-fill-mode: both;
}

@keyframes result-layout-in {
  0% {
    transform: translateY(8px);
  }
  100% {
    transform: translateY(0);
  }
}

.item-list > .CoreBoxRender {
  animation: none;
}

.item-list > .CoreBoxRender.is-new-item {
  animation: item-stagger-in 0.14s ease-out;
  animation-fill-mode: both;
  animation-delay: var(--stagger-delay, 0s);
}

@keyframes item-stagger-in {
  0% {
    transform: translateY(10px);
  }
  100% {
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .result-layout-motion,
  .item-list > .CoreBoxRender.is-new-item {
    animation: none;
  }
}

.CoreBox-ListSectionHeader {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 16px 3px;
  user-select: none;
  pointer-events: none;
}

.CoreBox-ListSectionTitle {
  font-size: 11px;
  font-weight: 600;
  color: var(--tx-text-color-secondary);
  letter-spacing: 0.02em;
}

.CoreBox-ListSectionSubtitle {
  font-size: 11px;
  color: var(--tx-text-color-placeholder);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
