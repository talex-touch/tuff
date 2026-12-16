<script setup lang="ts">
import { ref } from 'vue'

defineProps<{
  noPadding?: boolean
  native?: boolean
  nativeAutoFallback?: boolean
}>()

const wrapRef = ref<HTMLElement | null>(null)

function scrollTo(xOrOptions: number | ScrollToOptions, y?: number): void {
  const el = wrapRef.value
  if (!el) return
  if (typeof xOrOptions === 'object') {
    el.scrollTo(xOrOptions)
  } else {
    el.scrollTo(xOrOptions, y ?? 0)
  }
}

function getScrollInfo(): { clientHeight: number; scrollTop: number; scrollHeight: number } {
  const el = wrapRef.value
  if (!el) return { clientHeight: 0, scrollTop: 0, scrollHeight: 0 }
  return {
    clientHeight: el.clientHeight,
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight
  }
}

defineExpose({
  wrapRef,
  nativeScrollRef: wrapRef,
  scrollTo,
  getScrollInfo
})
</script>

<template>
  <div ref="wrapRef" class="corebox-scroll tx-scroll__native">
    <slot />
  </div>
</template>

<style scoped>
.corebox-scroll {
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: thin;
}
</style>
