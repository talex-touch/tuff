<script lang="ts" setup>
import type { TxScrollInfo } from './types'
import { computed, onUnmounted, ref } from 'vue'

defineOptions({
  name: 'TxScroll',
})
const props = withDefaults(
  defineProps<{
    noPadding?: boolean
    native?: boolean
    unified?: boolean
    nativeAutoFallback?: boolean
    scrollChaining?: boolean
    direction?: 'vertical' | 'horizontal' | 'both'
    scrollbar?: boolean
    scrollbarFade?: boolean
    scrollbarInteractive?: boolean
    scrollbarAlwaysVisible?: boolean
    scrollbarMinSize?: number
    probeType?: 0 | 1 | 2 | 3
    bounce?: boolean
    click?: boolean
    wheel?: boolean
    refreshOnContentChange?: boolean
    pullDownRefresh?: boolean | Record<string, unknown>
    pullDownThreshold?: number
    pullDownStop?: number
    pullUpLoad?: boolean | Record<string, unknown>
    pullUpThreshold?: number
    options?: Record<string, unknown>
  }>(),
  {
    noPadding: false,
    native: false,
    unified: false,
    nativeAutoFallback: true,
    scrollChaining: false,
    direction: 'vertical',
    scrollbar: true,
    scrollbarFade: true,
    scrollbarInteractive: true,
    scrollbarAlwaysVisible: false,
    scrollbarMinSize: 18,
    probeType: 3,
    bounce: true,
    click: true,
    wheel: true,
    refreshOnContentChange: true,
    pullDownRefresh: false,
    pullDownThreshold: 70,
    pullDownStop: 56,
    pullUpLoad: false,
    pullUpThreshold: 0,
    options: () => ({}),
  },
)
const emit = defineEmits<{
  'scroll': [scrollInfo: { scrollTop: number, scrollLeft: number }]
  'pulling-down': []
  'pulling-up': []
}>()
const nativeScrollRef = ref<HTMLElement | null>(null)
const isNativeMode = computed(() => true)

const isScrollXEnabled = computed(() => props.direction === 'horizontal' || props.direction === 'both')
const isScrollYEnabled = computed(() => props.direction === 'vertical' || props.direction === 'both')

const contentStyle = computed(() => {
  const style: Record<string, string> = {}
  if (props.noPadding)
    style.padding = '0'
  if (isScrollXEnabled.value)
    style.width = 'max-content'
  return style
})

const nativeScrollStyle = computed(() => {
  return {
    overflowY: isScrollYEnabled.value ? 'auto' : 'hidden',
    overflowX: isScrollXEnabled.value ? 'auto' : 'hidden',
    overscrollBehaviorY: isScrollYEnabled.value
      ? (props.scrollChaining ? 'auto' : 'contain')
      : 'auto',
    overscrollBehaviorX: isScrollXEnabled.value
      ? (props.scrollChaining ? 'auto' : 'contain')
      : 'auto',
  } as Record<string, string>
})

let nativeTouchStartY: number | null = null
let nativePullingDown = false
let nativePullingUp = false

function emitScroll(scrollTop: number, scrollLeft: number) {
  emit('scroll', { scrollTop, scrollLeft })
}

function handleNativeScroll(e: Event) {
  const target = e.target as HTMLElement
  const scrollTop = Math.max(0, target.scrollTop)
  const scrollLeft = Math.max(0, target.scrollLeft)
  emitScroll(scrollTop, scrollLeft)

  if (!props.pullUpLoad)
    return
  if (nativePullingUp)
    return

  const distanceToBottom = target.scrollHeight - (target.scrollTop + target.clientHeight)
  if (distanceToBottom <= props.pullUpThreshold) {
    nativePullingUp = true
    emit('pulling-up')
  }
}

function handleNativeTouchStart(e: TouchEvent) {
  if (!props.pullDownRefresh)
    return
  if (nativePullingDown)
    return
  if (!nativeScrollRef.value)
    return
  if (nativeScrollRef.value.scrollTop > 0)
    return

  const y = e.touches?.[0]?.clientY
  if (typeof y !== 'number')
    return
  nativeTouchStartY = y
}

function handleNativeTouchEnd(e: TouchEvent) {
  if (!props.pullDownRefresh)
    return
  if (nativePullingDown)
    return
  if (!nativeScrollRef.value)
    return
  if (nativeScrollRef.value.scrollTop > 0)
    return

  const startY = nativeTouchStartY
  nativeTouchStartY = null
  const y = e.changedTouches?.[0]?.clientY
  if (typeof startY !== 'number' || typeof y !== 'number')
    return

  const delta = y - startY
  if (delta >= props.pullDownThreshold) {
    nativePullingDown = true
    emit('pulling-down')
  }
}

defineExpose({
  nativeScrollRef,
  scrollTo(x: number, y: number, _time = 0) {
    const el = nativeScrollRef.value
    if (!el)
      return
    if (typeof el.scrollTo === 'function') {
      el.scrollTo(x, y)
    }
    else {
      el.scrollLeft = x
      el.scrollTop = y
    }
  },
  getScrollInfo(): TxScrollInfo {
    const el = nativeScrollRef.value
    if (el) {
      return {
        scrollTop: el.scrollTop,
        scrollLeft: el.scrollLeft,
        scrollHeight: el.scrollHeight,
        scrollWidth: el.scrollWidth,
        clientHeight: el.clientHeight,
        clientWidth: el.clientWidth,
      }
    }

    return {
      scrollTop: 0,
      scrollLeft: 0,
      scrollHeight: 0,
      scrollWidth: 0,
      clientHeight: 0,
      clientWidth: 0,
    }
  },
  refresh() {},
  finishPullDown() {
    nativePullingDown = false
  },
  finishPullUp() {
    nativePullingUp = false
  },
})

onUnmounted(() => {
  nativeTouchStartY = null
  nativePullingDown = false
  nativePullingUp = false
})
</script>

<template>
  <div class="tx-scroll" :class="{ 'is-native': isNativeMode }">
    <div
      ref="nativeScrollRef"
      class="tx-scroll__native"
      :style="nativeScrollStyle"
      @scroll="handleNativeScroll"
      @touchstart="handleNativeTouchStart"
      @touchend="handleNativeTouchEnd"
    >
      <slot name="header" />
      <div class="tx-scroll__content" :style="contentStyle">
        <slot />
        <slot name="footer" />
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.tx-scroll {
  display: block;
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.tx-scroll__native {
  width: 100%;
  height: 100%;
  overflow: auto;
}

.tx-scroll__wrapper {
  position: relative;
  z-index: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.tx-scroll__content {
  padding: 8px 12px;
  min-height: 100%;
}

.tx-scroll__wrapper :deep(.bscroll-vertical-scrollbar) {
  position: absolute !important;
  top: 4px;
  bottom: 4px;
  right: 2px;
  width: 6px;
  pointer-events: none;
  z-index: 1;
}

.tx-scroll__wrapper :deep(.bscroll-horizontal-scrollbar) {
  position: absolute !important;
  left: 4px;
  right: 4px;
  bottom: 2px;
  height: 6px;
  pointer-events: none;
  z-index: 1;
}

.tx-scroll__wrapper :deep(.bscroll-indicator) {
  pointer-events: auto;
  min-height: var(--tx-scrollbar-min-size);
  min-width: var(--tx-scrollbar-min-size);
  border-radius: 999px;
  background-color: rgba(0, 0, 0, 0.35);
}

.tx-scroll__wrapper--always-visible :deep(.bscroll-vertical-scrollbar),
.tx-scroll__wrapper--always-visible :deep(.bscroll-horizontal-scrollbar) {
  opacity: 1 !important;
  display: block !important;
}

.tx-scroll__wrapper--wheeling :deep(.bscroll-vertical-scrollbar),
.tx-scroll__wrapper--wheeling :deep(.bscroll-horizontal-scrollbar) {
  opacity: 1 !important;
  display: block !important;
}
</style>
