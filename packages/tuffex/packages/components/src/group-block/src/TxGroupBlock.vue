<script setup lang="ts">
import type { TxIconSource } from '../../icon'
import type { GroupBlockEmits, GroupBlockProps } from './types'
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { hasWindow } from '../../../../utils/env'
import { useReducedMotion } from '../../../../utils/use-reduced-motion'
import { TuffIcon } from '../../icon'

defineOptions({
  name: 'TxGroupBlock',
})

const props = withDefaults(defineProps<GroupBlockProps>(), {
  description: '',
  iconSize: 22,
  collapsible: true,
  collapsed: false,
  // Intentionally undefined: lets resolveDefaultExpand() fall back to `!collapsed`
  // on first render when the host only supplies `collapsed`.
  defaultExpand: undefined,
  memoryName: '',
})

const emit = defineEmits<GroupBlockEmits>()

type IconValue = TxIconSource | string | null | undefined

const STORAGE_PREFIX = 'tuff-block-storage-'

const storedExpand = ref<boolean | null>(readStoredExpand())

function readStoredExpand(): boolean | null {
  if (!hasWindow() || !props.memoryName)
    return null
  try {
    const key = `${STORAGE_PREFIX}${props.memoryName}`
    const raw = localStorage.getItem(key)
    if (!raw)
      return null
    const parsed = JSON.parse(raw)
    if (typeof parsed?.expand === 'boolean')
      return parsed.expand
  }
  catch (error) {
    console.warn('[TxGroupBlock] Failed to read stored expand state', error)
  }
  return null
}

function persistState(state: boolean): void {
  if (!hasWindow() || !props.memoryName)
    return
  try {
    const payload = JSON.stringify({ expand: state })
    localStorage.setItem(`${STORAGE_PREFIX}${props.memoryName}`, payload)
    storedExpand.value = state
  }
  catch (error) {
    console.warn('[TxGroupBlock] Failed to persist expand state', error)
  }
}

function resolveDefaultExpand(): boolean {
  if (typeof props.defaultExpand === 'boolean')
    return props.defaultExpand
  return !props.collapsed
}

const hasUserInteracted = ref(false)
const expanded = ref(storedExpand.value ?? resolveDefaultExpand())

const contentRef = ref<HTMLElement | null>(null)
const isMounted = ref(false)
const contentId = `tx-group-block-content-${useId()}`
const reducedMotion = useReducedMotion()
let activeAnimation: Animation | null = null
let activeTimer: ReturnType<typeof setTimeout> | null = null

function cancelContentAnimation(): void {
  if (activeAnimation) {
    activeAnimation.cancel()
    activeAnimation = null
  }
  if (activeTimer != null) {
    clearTimeout(activeTimer)
    activeTimer = null
  }
}

function toIcon(icon?: IconValue): TxIconSource | null {
  if (!icon)
    return null
  if (typeof icon === 'string')
    return { type: 'class', value: icon }
  return icon
}

const defaultIcon = computed(() => {
  return toIcon(props.defaultIcon)
})

const activeIcon = computed(() => {
  if (props.activeIcon !== undefined)
    return toIcon(props.activeIcon)
  return null
})

const headerIcon = computed(() => {
  if (expanded.value)
    return activeIcon.value ?? defaultIcon.value
  return defaultIcon.value ?? activeIcon.value
})

function applyImmediate(state: boolean): void {
  const el = contentRef.value
  if (!el)
    return

  cancelContentAnimation()
  el.style.overflow = ''

  if (state) {
    el.style.display = 'block'
    el.style.height = 'auto'
    el.style.opacity = '1'
  }
  else {
    el.style.display = 'none'
    el.style.height = '0px'
    el.style.opacity = '0'
  }
}

function animateContent(state: boolean): void {
  const el = contentRef.value
  if (!el)
    return

  cancelContentAnimation()
  if (reducedMotion.value || typeof el.animate !== 'function') {
    applyImmediate(state)
    return
  }

  el.style.overflow = 'hidden'

  if (state) {
    el.style.display = 'block'
    const target = el.scrollHeight || 0
    el.style.height = `${target}px`
    el.style.opacity = '1'

    const anim = el.animate(
      [
        { height: '0px', opacity: 0.2 },
        { height: `${target}px`, opacity: 1 },
      ],
      { duration: 350, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    )
    activeAnimation = anim
    anim.onfinish = () => {
      if (activeAnimation !== anim)
        return
      activeAnimation = null
      el.style.height = 'auto'
      el.style.overflow = ''
    }
  }
  else {
    const current = el.scrollHeight || el.offsetHeight || 0
    el.style.height = '0px'
    el.style.opacity = '0'

    const anim = el.animate(
      [
        { height: `${current}px`, opacity: 1 },
        { height: '0px', opacity: 0 },
      ],
      { duration: 260, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
    )
    activeAnimation = anim
    anim.onfinish = () => {
      if (activeAnimation !== anim)
        return
      activeAnimation = null
      el.style.display = 'none'
      el.style.overflow = ''
    }
  }
}

function toggle(): void {
  if (!props.collapsible)
    return
  expanded.value = !expanded.value
  hasUserInteracted.value = true
  persistState(expanded.value)
  emit('update:expanded', expanded.value)
  emit('toggle', expanded.value)
}

watch(
  () => props.collapsed,
  (value) => {
    if (storedExpand.value !== null || hasUserInteracted.value)
      return
    expanded.value = !value
  },
)

watch(
  () => props.defaultExpand,
  (value) => {
    if (storedExpand.value !== null || hasUserInteracted.value)
      return
    if (typeof value === 'boolean')
      expanded.value = value
  },
)

watch(
  expanded,
  (value) => {
    if (!isMounted.value)
      return
    animateContent(value)
  },
  { flush: 'post' },
)

onMounted(() => {
  applyImmediate(expanded.value)
  isMounted.value = true
})

onBeforeUnmount(() => {
  cancelContentAnimation()
})
</script>

<template>
  <div
    class="tx-group-block"
    :class="{ 'tx-group-block--expanded': expanded, 'expand': expanded }"
  >
    <div
      class="tx-group-block__header fake-background index-fix"
      :class="{ 'tx-group-block__header--static': !collapsible, 'is-static': !collapsible }"
    >
      <button
        v-if="collapsible"
        type="button"
        class="tx-group-block__trigger"
        :aria-label="name"
        :aria-expanded="expanded"
        :aria-controls="contentId"
        @click="toggle"
      />

      <div class="tx-group-block__content">
        <slot name="icon" :active="expanded">
          <TuffIcon v-if="headerIcon" :icon="headerIcon" :size="iconSize" />
        </slot>
        <div class="tx-group-block__label">
          <h3 class="tx-group-block__name">
            {{ name }}
          </h3>
          <p class="tx-group-block__description">
            {{ description }}
          </p>
        </div>
      </div>

      <div v-if="$slots['header-extra']" class="tx-group-block__header-extra">
        <slot name="header-extra" :active="expanded" />
      </div>

      <TuffIcon
        v-if="collapsible"
        name="chevron-down"
        class="tx-group-block__toggle"
        :class="{ 'is-expanded': expanded }"
      />
    </div>

    <div :id="contentId" ref="contentRef" class="tx-group-block__body">
      <slot />
    </div>
  </div>
</template>

<style lang="scss">
.tx-group-block {
  position: relative;
  width: 100%;
  margin-bottom: 0.7rem;
  overflow: hidden;
  border-radius: 12px;
  border: 1px solid var(--tx-border-color-lighter, #ebeef5);
  transition: border-color 0.25s ease;

  &--expanded,
  &.expand {
    overflow: visible;
  }

  &__header {
    position: relative;
    padding: 4px 22px 4px 12px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    width: 100%;
    height: 56px;
    cursor: pointer;
    user-select: none;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tx-border-color-lighter, #ebeef5);
    --fake-color: var(--tx-fill-color-dark, #e4e7ed);
    --fake-inner-opacity: 0.5;
    --fake-radius: 12px 12px 0 0;
    transition:
      background-color 0.25s ease,
      border-color 0.25s ease;

    // The rounded top is for the header's own fake background. Custom
    // properties inherit, so it stops here: a control in `header-extra` or the
    // icon slot keeps its own corners.
    > * {
      --fake-radius: initial;
    }

    &--static,
    &.is-static {
      cursor: default;

      &:hover {
        --fake-color: var(--tx-fill-color-dark, #e4e7ed);
      }
    }

    &:not(.is-static):not(.tx-group-block__header--static):hover {
      --fake-color: var(--tx-fill-color, #f0f2f5);
    }

    &:not(.is-static):not(.tx-group-block__header--static):active {
      --fake-color: var(--tx-fill-color-dark, #e4e7ed);
    }
  }

  &__header > &__trigger {
    appearance: none;
    position: absolute;
    inset: 0;
    z-index: 1;
    width: 100%;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: inherit;
    color: inherit;
    font: inherit;
    background: transparent;
    cursor: pointer;

    &:focus-visible {
      outline: 2px solid var(--tx-focus-ring-color, var(--tx-color-primary, #409eff));
      outline-offset: -2px;
    }
  }

  &__header > &__content {
    position: relative;
    z-index: 2;
    display: flex;
    justify-content: space-between;
    align-items: center;
    height: 100%;
    pointer-events: none;

    > * {
      margin-right: 12px;
      font-size: 24px;
    }
  }

  &__label {
    flex: 1;
    min-width: 0;
  }

  & &__name {
    margin: 0 !important;
    font-size: 14px;
    font-weight: var(--tx-font-weight-medium, 500);
    line-height: 18px;
    color: var(--tx-text-color-primary, #303133);
  }

  & &__description {
    margin: 4px 0 0 !important;
    font-size: 12px;
    font-weight: 400;
    line-height: 16px !important;
    opacity: 0.5;
    color: var(--tx-text-color-secondary, #909399);
  }

  &__header > &__toggle {
    position: relative;
    z-index: 2;
    font-size: 18px;
    color: var(--tx-text-color-secondary, #909399);
    pointer-events: none;
    transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);

    &.is-expanded {
      transform: rotate(180deg);
    }
  }

  &__header > &__header-extra {
    position: relative;
    z-index: 2;
    flex: 0 0 auto;
  }

  &__body {
    padding: 0;
    overflow: visible;

    // NOT `:deep()`: this <style> block is unscoped, so Vue leaves `:deep(...)`
    // in the output verbatim and the browser drops the whole rule as an unknown
    // pseudo-class. That silently un-did every reset below — rows kept the 12px
    // `--fake-radius` they set on themselves, which showed up as stray rounded
    // corners inside a group. `.tx-block-slot` covers switch/input/select too,
    // since each of those renders a TxBlockSlot carrying both class names. The
    // 0 squares the row itself; TxBlockSlot keeps it from reaching the controls
    // in the row.
    .tx-block-slot,
    .tx-block-switch {
      margin: 0;
      border-radius: 0 !important;
      --fake-radius: 0 !important;
      --fake-inner-opacity: 0.5;

      .tx-block-slot__content > * {
        font-size: 20px;
      }

      .tx-block-slot__slot {
        margin-right: 32px;
      }
    }
  }
}

.touch-blur .tx-group-block__header {
  --fake-color: var(--tx-fill-color, #f0f2f5);

  &:not(.is-static):not(.tx-group-block__header--static):hover {
    --fake-color: var(--tx-fill-color-light, #f5f7fa);
  }
}

.touch-blur .tx-group-block__body .tx-block-slot,
.touch-blur .tx-group-block__body .tx-block-switch {
  &:hover {
    --fake-color: var(--tx-fill-color-light, #f5f7fa) !important;
  }
}
</style>
