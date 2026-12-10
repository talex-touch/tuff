<script setup lang="ts">
// Shared stage for the Templates tab. A template is a page-level composition,
// so it needs two sizes: the ~784px docs column and a near-fullscreen view.
// Expanding moves the *same* instance into an overlay through a Teleport whose
// `disabled` flag flips, so whatever the reader did inside (a selected row, a
// half-streamed answer, a filter) survives the round trip.
//
// Contract for the templates that sit in it:
// - Lay out with `@container template (…)` — the stage, not the viewport, is
//   what changes width. Numeric props a query cannot reach (chart heights,
//   flowchart coordinates, table max-height) read the slot's `width`/`height`.
// - Start scripted playback on `@enter`, not in `onMounted`: the docs wrapper
//   mounts demos 240px before they scroll into view.
// - A template that handles Escape itself calls `preventDefault()`, otherwise
//   the same key press also collapses the overlay. An always-open combobox
//   (an inline result list) marks an ancestor `data-template-esc="self"`: it
//   is not a popup that closes on Escape, so once it lets a press through the
//   overlay collapses instead of treating it as a menu that is still open.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(defineProps<{
  /** Names the overlay: its header text and its accessible name. */
  title: string
  /** Stage height in the docs column, in px. */
  height?: number
}>(), {
  height: 540,
})

const emit = defineEmits<{
  /** Fires once, the first time at least 35% of the stage is on screen. */
  enter: []
}>()

defineSlots<{
  default: (props: { expanded: boolean, width: number, height: number }) => unknown
}>()

const { locale } = useI18n()
const zh = computed(() => locale.value.startsWith('zh'))

const copy = computed(() => zh.value
  ? {
      expand: '展开',
      expandLabel: `全屏查看「${props.title}」`,
      collapse: '收起',
      collapseLabel: `退出「${props.title}」全屏`,
      placeholder: '模板正在全屏中显示',
    }
  : {
      expand: 'Expand',
      expandLabel: `View ${props.title} full screen`,
      collapse: 'Collapse',
      collapseLabel: `Exit ${props.title} full screen`,
      placeholder: 'This template is open full screen',
    })

// Just under the tuffex allocator's floor (DEFAULT_Z_INDEX_SEED = 2000), so every
// popover, dialog and drawer a template opens still stacks above the overlay.
// Not taken from the allocator on purpose: in a production build the
// auto-registered components compile from tuffex source while
// `@talex-touch/tuffex/utils` resolves to dist, so the two sides hold separate
// allocators and a number taken from one says nothing about the other. The site
// header's z-index 10000 does not compete: it lives inside `.docs-layout-root`,
// which isolates, so the whole docs layout paints below a body-level layer.
const OVERLAY_Z_INDEX = 1900
const ENTER_RATIO = 0.35

const expanded = ref(false)
const width = ref(0)
const bodyHeight = ref(0)

const stageRef = ref<HTMLElement | null>(null)
const bodyRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const expandButtonRef = ref<HTMLButtonElement | null>(null)
const collapseButtonRef = ref<HTMLButtonElement | null>(null)

let resizeObserver: ResizeObserver | null = null
let visibilityObserver: IntersectionObserver | null = null
let entered = false
let lockedRoot: { overflow: string, paddingRight: string } | null = null

function markEntered() {
  if (entered)
    return
  entered = true
  visibilityObserver?.disconnect()
  visibilityObserver = null
  emit('enter')
}

function lockScroll() {
  const root = document.documentElement
  if (lockedRoot)
    return
  lockedRoot = { overflow: root.style.overflow, paddingRight: root.style.paddingRight }
  // Hiding the scrollbar widens the page; pad it back so the column underneath
  // does not jump sideways behind the backdrop.
  const scrollbar = window.innerWidth - root.clientWidth
  root.style.overflow = 'hidden'
  if (scrollbar > 0)
    root.style.paddingRight = `${scrollbar}px`
}

function unlockScroll() {
  if (!lockedRoot)
    return
  const root = document.documentElement
  root.style.overflow = lockedRoot.overflow
  root.style.paddingRight = lockedRoot.paddingRight
  lockedRoot = null
}

// Moving the body between parents, which the Teleport does whenever `disabled`
// flips, drops every scroll offset inside it without firing a scroll event: a
// list read halfway down would be back at its top after each toggle. A scroller
// that sat at its end (a chat, a log) goes back to its end instead, because the
// old offset means something else once the viewport height changes.
type ScrollSnapshot = Array<{ element: Element, top: number, left: number, atEnd: boolean }>

function snapshotScroll(): ScrollSnapshot {
  const body = bodyRef.value
  if (!body)
    return []
  const snapshot: ScrollSnapshot = []
  for (const element of [body, ...body.querySelectorAll('*')]) {
    const { scrollTop: top, scrollLeft: left } = element
    if (top || left)
      snapshot.push({ element, top, left, atEnd: top + element.clientHeight >= element.scrollHeight - 2 })
  }
  return snapshot
}

// Once right after the move, so the first painted frame is already in place,
// and once more a frame later for content that re-rendered at the new size.
function restoreScroll(snapshot: ScrollSnapshot) {
  if (!snapshot.length)
    return
  const apply = () => {
    for (const { element, top, left, atEnd } of snapshot) {
      if (!element.isConnected)
        continue
      element.scrollTop = atEnd ? element.scrollHeight : top
      element.scrollLeft = left
    }
  }
  apply()
  requestAnimationFrame(apply)
}

async function expand() {
  if (expanded.value)
    return
  const scroll = snapshotScroll()
  lockScroll()
  expanded.value = true
  await nextTick()
  restoreScroll(scroll)
  collapseButtonRef.value?.focus({ preventScroll: true })
}

async function collapse() {
  if (!expanded.value)
    return
  const scroll = snapshotScroll()
  expanded.value = false
  unlockScroll()
  await nextTick()
  restoreScroll(scroll)
  expandButtonRef.value?.focus({ preventScroll: true })
}

function onOverlayKeydown(event: KeyboardEvent) {
  if (!expanded.value || event.key !== 'Escape' || event.defaultPrevented)
    return
  // A menu or combobox trigger with its popup open closes that popup on
  // Escape; closing the overlay on the same press would take both down. The
  // state lives on the trigger's wrapper (`.tx-popover__reference`), not on the
  // button that holds focus, hence `closest`.
  const target = event.target as HTMLElement | null
  if (target?.closest('[aria-expanded="true"]:is([aria-haspopup], [role="combobox"])')
    && !target.closest('[data-template-esc="self"]'))
    return
  event.preventDefault()
  void collapse()
}

onMounted(() => {
  const body = bodyRef.value
  if (body && 'ResizeObserver' in window) {
    resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect)
        return
      width.value = Math.round(rect.width)
      bodyHeight.value = Math.round(rect.height)
    })
    resizeObserver.observe(body)
  }

  const stage = stageRef.value
  if (!stage || !('IntersectionObserver' in window)) {
    markEntered()
    return
  }
  visibilityObserver = new IntersectionObserver((entries) => {
    if (entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= ENTER_RATIO))
      markEntered()
  }, { threshold: [0, ENTER_RATIO] })
  visibilityObserver.observe(stage)
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  visibilityObserver?.disconnect()
  visibilityObserver = null
  unlockScroll()
})
</script>

<template>
  <div class="template-frame not-prose flex flex-col gap-2.5">
    <div class="flex items-center justify-between gap-3">
      <span class="inline-flex items-center gap-1.5 text-tx-muted font-mono text-xs tabular-nums" aria-hidden="true">
        <span class="i-carbon-screen text-[13px]" />
        {{ width }} × {{ bodyHeight }}
      </span>
      <button
        ref="expandButtonRef"
        type="button"
        class="inline-flex items-center gap-1.5 border-0 rounded-full bg-transparent px-2.5 py-[5px] text-xs font-medium leading-[1.4] text-tx-subtle cursor-pointer transition-colors enabled:hover:bg-tx-tint enabled:hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--tx-color-primary)] disabled:cursor-default disabled:opacity-45"
        :aria-label="copy.expandLabel"
        :disabled="expanded"
        @click="expand"
      >
        <span class="i-carbon-maximize text-[13px]" aria-hidden="true" />
        {{ copy.expand }}
      </button>
    </div>

    <div ref="stageRef" class="relative" :style="{ height: `${props.height}px` }">
      <div
        v-if="expanded"
        class="flex h-full flex-col items-center justify-center gap-2.5 rounded-[14px] text-[13px] text-tx-subtle shadow-[inset_0_0_0_1px_var(--tx-border-color-lighter)]"
      >
        <span>{{ copy.placeholder }}</span>
        <button
          type="button"
          class="inline-flex items-center gap-1.5 border-0 rounded-full bg-transparent px-2.5 py-[5px] text-xs font-medium leading-[1.4] text-tx-subtle cursor-pointer transition-colors hover:bg-tx-tint hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--tx-color-primary)]"
          @click="collapse"
        >
          <span class="i-carbon-minimize text-[13px]" aria-hidden="true" />
          {{ copy.collapse }}
        </button>
      </div>

      <Teleport to="body" :disabled="!expanded">
        <div
          class="not-prose"
          :class="expanded ? 'fixed inset-0 flex justify-center p-3 sm:p-6' : 'h-full'"
          :style="expanded ? { zIndex: OVERLAY_Z_INDEX } : undefined"
          @keydown="onOverlayKeydown"
        >
          <div
            v-if="expanded"
            class="absolute inset-0 bg-[color-mix(in_srgb,var(--tx-bg-color-page)_86%,transparent)] backdrop-blur-[12px]"
            aria-hidden="true"
            @click="collapse"
          />
          <div
            ref="panelRef"
            :class="expanded ? 'relative flex h-full w-full max-w-[1440px] flex-col gap-2.5 outline-none' : 'flex h-full flex-col'"
            :role="expanded ? 'dialog' : undefined"
            :aria-modal="expanded ? 'true' : undefined"
            :aria-label="expanded ? props.title : undefined"
            :tabindex="expanded ? -1 : undefined"
          >
            <div v-if="expanded" class="flex items-center gap-3 px-1">
              <span class="mr-auto text-sm font-semibold text-tx-primary">{{ props.title }}</span>
              <span class="inline-flex items-center gap-1.5 text-tx-muted font-mono text-xs tabular-nums" aria-hidden="true">
                <span class="i-carbon-screen text-[13px]" />
                {{ width }} × {{ bodyHeight }}
              </span>
              <button
                ref="collapseButtonRef"
                type="button"
                class="inline-flex items-center gap-1.5 border-0 rounded-full bg-transparent px-2.5 py-[5px] text-xs font-medium leading-[1.4] text-tx-subtle cursor-pointer transition-colors hover:bg-tx-tint hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--tx-color-primary)]"
                :aria-label="copy.collapseLabel"
                @click="collapse"
              >
                <span class="i-carbon-minimize text-[13px]" aria-hidden="true" />
                {{ copy.collapse }}
                <kbd class="rounded px-[5px] py-px text-[11px] leading-[1.4] text-tx-muted ring-tx-line">Esc</kbd>
              </button>
            </div>
            <div
              ref="bodyRef"
              class="template-frame__body relative min-h-0 flex-1 overflow-hidden rounded-[14px] bg-tx-base"
              :class="expanded ? 'shadow-[var(--tx-elevation-5,6px_14px_40px_rgba(0,0,0,0.11))]' : 'shadow-[0_0_0_1px_var(--tx-border-color-lighter)]'"
              :style="{ containerName: 'template', containerType: 'inline-size' }"
            >
              <slot :expanded="expanded" :width="width" :height="bodyHeight" />
            </div>
          </div>
        </div>
      </Teleport>
    </div>
  </div>
</template>
