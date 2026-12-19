<script setup lang="ts" name="CoreBoxResultList">
import type { TuffItem } from '@talex-touch/utils'
import type { ComponentPublicInstance } from 'vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
  if (viewport.matches('.tx-scroll__native, .tx-scroll__wrapper, .tx-scroll__wrap')) {
    return viewport
  }
  return (
    viewport.querySelector<HTMLElement>(
      '.tx-scroll__native, .tx-scroll__wrapper, .tx-scroll__wrap, .tx-scroll-wrap, .el-scrollbar__wrap'
    ) ?? viewport
  )
}

const itemsRef = computed(() => props.items)

// Normal CoreBox searches cap at ~80 results and `useListFlip` already bisects only rows near the
// viewport. Keep virtualization above normal search lists while `resultTransitionEnabled` is on so
// FLIP transitions aren't silently disabled past 18 rows; very large lists (> 100) still virtualize.
const virtualList = useVirtualList({
  items: itemsRef,
  getScrollElement: resolveScrollContainer,
  virtualizeThreshold: () => (props.resultTransitionEnabled ? 100 : 18)
})

// Suppress stagger entrance animations on rows that are only revealed by scrolling mid-batch.
const scrolledDuringBatch = ref(false)
let scrollListenerTarget: HTMLElement | null = null

function handleBatchScroll(): void {
  if (props.newItemIds.size > 0) {
    scrolledDuringBatch.value = true
  }
}

function attachBatchScrollListener(): void {
  const nextEl = resolveScrollContainer()
  if (nextEl === scrollListenerTarget) return
  if (scrollListenerTarget) {
    scrollListenerTarget.removeEventListener('scroll', handleBatchScroll)
    scrollListenerTarget = null
  }
  if (nextEl) {
    nextEl.addEventListener('scroll', handleBatchScroll, { passive: true })
    scrollListenerTarget = nextEl
  }
}

watch(
  () => props.newItemIds,
  () => {
    scrolledDuringBatch.value = false
  }
)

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

const effectiveListFlipEnabled = computed(
  () => props.listFlipEnabled && !virtualList.isVirtualized.value
)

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
  attachBatchScrollListener()
})

onBeforeUnmount(() => {
  if (scrollListenerTarget) {
    scrollListenerTarget.removeEventListener('scroll', handleBatchScroll)
    scrollListenerTarget = null
  }
})

watch(
  () => props.items.length,
  () => {
    virtualList.syncScrollElement()
    attachBatchScrollListener()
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
      'result-layout-motion': resultTransitionEnabled && !staggerEnabled,
      'item-list--flip': effectiveListFlipEnabled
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
        :is-new="staggerEnabled && !scrolledDuringBatch && newItemIds.has(entry.item.id)"
        :stagger-delay-sec="staggerEnabled ? getStaggerDelay(entry.index, items.length) : undefined"
        @trigger="(idx, it) => emit('trigger', idx, it)"
      />
    </template>
    <CoreBoxSelectionBlock ref="selectionBlockRef" />
  </div>
</template>

<style lang="scss">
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

.item-list > .CoreBoxRender {
  animation: none;
}

.item-list > .CoreBoxRender.is-new-item {
  animation: item-stagger-in 0.16s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1));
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
  .item-list > .CoreBoxRender.is-new-item {
    animation: none;
  }
}

html[data-low-battery-motion='1'] .item-list > .CoreBoxRender.is-new-item {
  animation: none;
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
