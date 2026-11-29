<script setup lang="ts" name="StoreHorizontalShelf">
import { hasWindow } from '@talex-touch/utils/env'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(
  defineProps<{
    gap?: number
    scrollStep?: number
    ariaLabel?: string
  }>(),
  {
    gap: 14,
    scrollStep: 420,
    ariaLabel: ''
  }
)

const { t } = useI18n()
const trackRef = ref<HTMLElement | null>(null)
const canScrollLeft = ref(false)
const canScrollRight = ref(false)

let resizeObserver: ResizeObserver | null = null
let rafId: number | null = null

function updateScrollBounds(): void {
  const el = trackRef.value
  if (!el) {
    canScrollLeft.value = false
    canScrollRight.value = false
    return
  }
  const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
  canScrollLeft.value = el.scrollLeft > 4
  canScrollRight.value = maxScroll - el.scrollLeft > 4
}

function scheduleBoundsUpdate(): void {
  if (!hasWindow()) {
    updateScrollBounds()
    return
  }
  if (rafId !== null) return
  rafId = window.requestAnimationFrame(() => {
    rafId = null
    updateScrollBounds()
  })
}

function scrollByStep(direction: -1 | 1): void {
  const el = trackRef.value
  if (!el) return
  const dynamicStep = Math.max(280, Math.round(el.clientWidth * 0.65))
  const delta = Math.min(props.scrollStep * 1.5, dynamicStep) * direction
  const reduced =
    hasWindow() &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollBy({
    left: delta,
    behavior: reduced ? 'auto' : 'smooth'
  })
}

onMounted(() => {
  updateScrollBounds()
  if (typeof ResizeObserver !== 'undefined' && trackRef.value) {
    resizeObserver = new ResizeObserver(() => {
      scheduleBoundsUpdate()
    })
    resizeObserver.observe(trackRef.value)
    if (trackRef.value.firstElementChild) {
      resizeObserver.observe(trackRef.value.firstElementChild)
    }
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (rafId !== null && hasWindow()) {
    window.cancelAnimationFrame(rafId)
    rafId = null
  }
})
</script>

<template>
  <div class="StoreShelf" :style="{ '--shelf-gap': `${gap}px` }">
    <div class="StoreShelf-Mask">
      <div
        ref="trackRef"
        class="StoreShelf-Track"
        :aria-label="ariaLabel || undefined"
        @scroll.passive="scheduleBoundsUpdate"
      >
        <slot />
      </div>
    </div>

    <button
      v-if="canScrollLeft"
      type="button"
      class="StoreShelf-Nav is-prev"
      :aria-label="t('store.discover.scrollLeft')"
      @click="scrollByStep(-1)"
    >
      <i class="i-ri-arrow-left-s-line" aria-hidden="true" />
    </button>

    <button
      v-if="canScrollRight"
      type="button"
      class="StoreShelf-Nav is-next"
      :aria-label="t('store.discover.scrollRight')"
      @click="scrollByStep(1)"
    >
      <i class="i-ri-arrow-right-s-line" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped lang="scss">
.StoreShelf {
  position: relative;
  width: 100%;
  min-width: 0;
}

/**
 * Progressive left-edge dissolve pinned to the non-scrolling viewport so horizontally scrolled
 * cards melt softly into the frosted sidebar edge without leaking sharp text over sidebar labels
 * (Chromium's `transparent: true` compositor composites `backdrop-filter` src-over translucent
 * backdrops, leaving unblurred strokes visible if left at full alpha under the sidebar).
 * Content to the right of `--shell-sidebar-safe-left` stays 100% opaque and crisp.
 */
.StoreShelf-Mask {
  width: 100%;
  min-width: 0;
  -webkit-mask-image: linear-gradient(
    to right,
    rgba(0, 0, 0, 0) 0px,
    rgba(0, 0, 0, 0.02) calc(var(--shell-sidebar-safe-left, 0px) * 0.55),
    rgba(0, 0, 0, 0.14) calc(var(--shell-sidebar-safe-left, 0px) * 0.82),
    rgba(0, 0, 0, 0.56) calc(var(--shell-sidebar-safe-left, 0px) * 0.96),
    rgba(0, 0, 0, 0.94) var(--shell-sidebar-safe-left, 0px),
    rgba(0, 0, 0, 1) calc(var(--shell-sidebar-safe-left, 0px) + 10px)
  );
  mask-image: linear-gradient(
    to right,
    rgba(0, 0, 0, 0) 0px,
    rgba(0, 0, 0, 0.02) calc(var(--shell-sidebar-safe-left, 0px) * 0.55),
    rgba(0, 0, 0, 0.14) calc(var(--shell-sidebar-safe-left, 0px) * 0.82),
    rgba(0, 0, 0, 0.56) calc(var(--shell-sidebar-safe-left, 0px) * 0.96),
    rgba(0, 0, 0, 0.94) var(--shell-sidebar-safe-left, 0px),
    rgba(0, 0, 0, 1) calc(var(--shell-sidebar-safe-left, 0px) + 10px)
  );
}

/**
 * Full-bleed horizontal rail extending to left: 0 underneath the floating translucent ShellSidebar.
 * Track start padding aligns the first item cleanly to the right of the sidebar at rest; scrolling
 * horizontally lets trailing cards glide underneath the sidebar glass.
 */
.StoreShelf-Track {
  display: flex;
  align-items: stretch;
  gap: var(--shelf-gap, 14px);
  width: 100%;
  overflow-x: auto;
  overflow-y: visible;
  padding-inline-start: var(--store-safe-left, calc(var(--shell-sidebar-safe-left, 0px) + 22px));
  padding-inline-end: var(--store-safe-right, 22px);
  padding-block: 4px 8px;
  scroll-padding-inline-start: var(
    --store-safe-left,
    calc(var(--shell-sidebar-safe-left, 0px) + 22px)
  );
  box-sizing: border-box;
  scrollbar-width: none;
  -ms-overflow-style: none;
  overscroll-behavior-x: contain;
  transition: padding-inline-start 0.2s cubic-bezier(0.32, 0.72, 0, 1);

  &::-webkit-scrollbar {
    display: none;
  }
}

:global(.AppShell.is-resizing) .StoreShelf-Track {
  transition: none;
}

.StoreShelf-Nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 4;
  width: 30px;
  height: 44px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--tx-border-color) 75%, transparent);
  background: color-mix(in srgb, var(--tx-bg-color-overlay) 84%, transparent);
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  color: var(--tx-text-color-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0.78;
  box-shadow: 0 4px 16px -6px color-mix(in srgb, var(--tx-text-color-primary) 24%, transparent);
  transition:
    opacity 0.16s ease,
    transform 0.16s ease;

  i {
    font-size: 18px;
  }

  &.is-prev {
    left: calc(var(--shell-sidebar-safe-left, 0px) + 8px);
  }

  &.is-next {
    right: 10px;
  }

  &:hover {
    opacity: 1;
    transform: translateY(-50%) scale(1.04);
  }

  &:active {
    transform: translateY(-50%) scale(0.96);
  }

  &:focus-visible {
    opacity: 1;
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 2px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .StoreShelf-Track,
  .StoreShelf-Nav {
    transition: none;
  }
}
</style>
