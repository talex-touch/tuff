<script setup lang="ts">
import type { BaseAnchorAnimationOptions } from '../../base-anchor/src/types'
import type { PopoverPlacement } from '../../popover/src/types'
import type { SurfaceIconPresetSize } from '../../surface-icon/src/types'
import type { SurfaceMenuEmits, SurfaceMenuItem, SurfaceMenuProps } from './types'
import { computed, nextTick, onBeforeUnmount, ref, useId, useSlots, watch } from 'vue'
import { hasDocument } from '../../../../utils/env'
import { createRovingFocus } from '../../../../utils/roving-focus'
import { useReducedMotion } from '../../../../utils/use-reduced-motion'
import TxIcon from '../../icon/src/TxIcon.vue'
import TxPopover from '../../popover/src/TxPopover.vue'
import TxSurfaceIcon from '../../surface-icon/src/TxSurfaceIcon.vue'

defineOptions({
  name: 'TxSurfaceMenu',
})

const props = withDefaults(defineProps<SurfaceMenuProps>(), {
  modelValue: undefined,
  items: () => [],
  disabled: false,
  closeOnSelect: true,
  trigger: 'click',
  initialFocus: 'first-item',

  icon: null,
  name: '',
  iconSize: undefined,
  colorful: false,
  surface: 'glass',
  surfaceMode: 'refraction',
  touch: true,
  touchProps: undefined,
  flowLight: false,
  surfaceProps: undefined,
  size: 'sm',
  radius: undefined,
  tone: 'neutral',
  badge: undefined,
  badgeDot: false,
  badgeVariant: 'default',
  badgeColor: undefined,
  badgePlacement: 'top-right',
  badgeOffset: 0,
  label: '',
  labelPlacement: 'bottom',
  glow: true,
  glowColor: undefined,
  ariaLabel: undefined,
  menuAriaLabel: undefined,

  align: 'end',
  placement: undefined,
  offset: 6,
  width: 0,
  minWidth: 188,
  maxWidth: 320,
  maxHeight: 360,
  animation: undefined,
  panelBackground: 'refraction',
  panelVariant: 'solid',
  panelShadow: 'soft',
  panelRadius: 16,
  panelPadding: 6,
  panelCard: undefined,
  referenceClass: undefined,
  closeOnClickOutside: true,
  closeOnEsc: true,
})

const emit = defineEmits<SurfaceMenuEmits>()
const slots = useSlots()
const reducedMotion = useReducedMotion()

const uid = useId()
const menuId = `tx-surface-menu-${uid}`

const PRESET_PX: Record<SurfaceIconPresetSize, number> = {
  sm: 36,
  md: 48,
  lg: 60,
}

const DEFAULT_SURFACE_MENU_ANIMATION: BaseAnchorAnimationOptions = {
  type: 'expand',
  duration: 360,
  closeDuration: 200,
  scale: 0.86,
  distance: 8,
  opacity: 0,
  exit: {
    scale: 0.9,
    distance: 6,
    opacity: 0,
  },
}

const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'
const FOCUSABLE_TRIGGER_SELECTOR = 'button:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'

const popoverRef = ref<InstanceType<typeof TxPopover> | null>(null)
const triggerWrapRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const internalOpen = ref(false)
const morphPhase = ref<'a' | 'b' | null>(null)

interface HighlightState {
  y: number
  h: number
  destructive: boolean
  visible: boolean
  animated: boolean
}

const highlight = ref<HighlightState>({
  y: 0,
  h: 0,
  destructive: false,
  visible: false,
  animated: false,
})

let pendingOpenFocus: 'first' | 'last' | null = null
let escapeListenerAttached = false

const isOpen = computed({
  get: () => (typeof props.modelValue === 'boolean' ? props.modelValue : internalOpen.value),
  set: (value: boolean) => {
    if (props.disabled && value)
      return

    const current = typeof props.modelValue === 'boolean' ? props.modelValue : internalOpen.value
    if (current === value)
      return

    internalOpen.value = value
    emit('update:modelValue', value)
    if (value)
      emit('open')
    else
      emit('close')
  },
})

const resolvedPlacement = computed<PopoverPlacement>(() => {
  if (props.placement)
    return props.placement
  if (props.align === 'start')
    return 'bottom-start'
  if (props.align === 'center')
    return 'bottom'
  return 'bottom-end'
})

const resolvedAlignment = computed<'start' | 'end' | 'center'>(() => {
  const part = resolvedPlacement.value.split('-')[1]
  if (part === 'start' || part === 'end')
    return part
  return 'center'
})

const resolvedAnimation = computed<BaseAnchorAnimationOptions>(() => {
  if (!props.animation)
    return DEFAULT_SURFACE_MENU_ANIMATION
  return {
    ...DEFAULT_SURFACE_MENU_ANIMATION,
    ...props.animation,
    exit: {
      ...DEFAULT_SURFACE_MENU_ANIMATION.exit,
      ...(props.animation.exit ?? {}),
    },
  }
})

const useDefaultEllipsis = computed(() =>
  !props.icon && !props.name?.trim() && !slots['trigger-icon'],
)

const triggerBoxPx = computed(() => {
  if (typeof props.size === 'number' && Number.isFinite(props.size))
    return Math.max(20, Math.round(props.size))
  return PRESET_PX[props.size as SurfaceIconPresetSize] ?? PRESET_PX.sm
})

const triggerIconPx = computed(() => {
  if (typeof props.iconSize === 'number' && props.iconSize > 0)
    return props.iconSize
  return Math.max(14, Math.min(64, Math.round(triggerBoxPx.value * 0.5)))
})

const resolvedTriggerAriaLabel = computed(() => {
  if (props.ariaLabel)
    return props.ariaLabel
  if (props.label)
    return undefined
  return 'Open menu'
})

const hasCustomBody = computed(() => Boolean(slots.default))

const panelBaseStyle = computed<Record<string, string>>(() => ({
  '--tx-sm-panel-radius': `${Math.max(0, props.panelRadius)}px`,
  '--tx-sm-panel-padding': `${Math.max(0, props.panelPadding)}px`,
}))

const highlightStyle = computed<Record<string, string>>(() => ({
  '--_sm-hl-y': `${highlight.value.y}px`,
  '--_sm-hl-h': `${highlight.value.h}px`,
}))

function resolvePanelOrigin(side?: string): string {
  const activeSide = side || resolvedPlacement.value.split('-')[0] || 'bottom'
  const cross = resolvedAlignment.value === 'start'
    ? '0%'
    : resolvedAlignment.value === 'end'
      ? '100%'
      : '50%'
  switch (activeSide) {
    case 'top':
      return `${cross} 100%`
    case 'left':
      return `100% ${cross}`
    case 'right':
      return `0% ${cross}`
    default:
      return `${cross} 0%`
  }
}

const roving = createRovingFocus(
  () => Array.from(panelRef.value?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? [])
    .filter(item =>
      item.closest('[role="menu"]') === panelRef.value
      && !(item as HTMLButtonElement).disabled,
    ),
  { skipDisabled: true, editableKeepsHomeEnd: true },
)

function moveHighlightToElement(el: HTMLElement | null, destructive = false): void {
  if (!el) {
    clearHighlight()
    return
  }
  const height = el.offsetHeight
  if (height <= 0) {
    highlight.value = { y: 0, h: 0, destructive, visible: false, animated: false }
    return
  }
  const shouldAnimate = highlight.value.visible && !reducedMotion.value
  highlight.value = {
    y: el.offsetTop,
    h: height,
    destructive,
    visible: true,
    animated: shouldAnimate,
  }
}

function clearHighlight(): void {
  if (!highlight.value.visible)
    return
  highlight.value = {
    ...highlight.value,
    visible: false,
    animated: false,
  }
}

function focusTrigger(): void {
  const wrap = triggerWrapRef.value
  if (!wrap)
    return
  const focusable = wrap.querySelector<HTMLElement>(FOCUSABLE_TRIGGER_SELECTOR)
  focusable?.focus()
}

function openMenu(): void {
  isOpen.value = true
}

function closeMenu(): void {
  isOpen.value = false
}

function toggleMenu(): void {
  isOpen.value = !isOpen.value
}

function closeAndFocusTrigger(): void {
  closeMenu()
  focusTrigger()
}

function attachEscapeListener(): void {
  if (escapeListenerAttached || !hasDocument())
    return
  document.addEventListener('keydown', handleDocumentKeydown)
  escapeListenerAttached = true
}

function detachEscapeListener(): void {
  if (!escapeListenerAttached || !hasDocument())
    return
  document.removeEventListener('keydown', handleDocumentKeydown)
  escapeListenerAttached = false
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !props.closeOnEsc)
    return
  event.preventDefault()
  closeAndFocusTrigger()
}

function handleTriggerKeydown(event: KeyboardEvent): void {
  if (props.disabled)
    return
  if (!isOpen.value && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault()
    pendingOpenFocus = event.key === 'ArrowUp' ? 'last' : 'first'
    openMenu()
    return
  }
  if (isOpen.value && event.key === 'Escape' && props.closeOnEsc) {
    event.preventDefault()
    event.stopPropagation()
    closeAndFocusTrigger()
  }
}

function handlePanelKeydown(event: KeyboardEvent): void {
  const eventTarget = event.target instanceof HTMLElement ? event.target : null
  if (eventTarget?.closest('[role="menu"]') !== panelRef.value)
    return

  if (event.key === 'Escape' && props.closeOnEsc) {
    event.preventDefault()
    event.stopPropagation()
    closeAndFocusTrigger()
    return
  }

  if (event.key === 'Tab') {
    closeMenu()
    return
  }

  if (roving.move(event, eventTarget?.closest(MENU_ITEM_SELECTOR))) {
    const active = hasDocument() && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    if (active && panelRef.value?.contains(active))
      moveHighlightToElement(active, active.dataset.destructive === 'true')
  }
}

function handleItemPointerEnter(event: MouseEvent, item: SurfaceMenuItem): void {
  if (item.disabled)
    return
  const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  moveHighlightToElement(target, Boolean(item.destructive))
}

function handleListPointerLeave(): void {
  clearHighlight()
}

function handleItemSelect(item: SurfaceMenuItem): void {
  if (item.disabled)
    return
  const focusWasInMenu = Boolean(
    hasDocument()
    && panelRef.value
    && document.activeElement
    && panelRef.value.contains(document.activeElement),
  )

  item.onSelect?.()
  emit('select', item)

  if (props.closeOnSelect) {
    closeMenu()
    if (
      focusWasInMenu
      && hasDocument()
      && (!document.activeElement
        || panelRef.value?.contains(document.activeElement)
        || document.activeElement === document.body)
    ) {
      focusTrigger()
    }
  }
}

function handleItemKeydown(event: KeyboardEvent, item: SurfaceMenuItem): void {
  if (event.repeat || item.disabled)
    return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    handleItemSelect(item)
  }
}

watch(
  isOpen,
  (openNow) => {
    if (!openNow) {
      pendingOpenFocus = null
      detachEscapeListener()
      clearHighlight()
      return
    }

    attachEscapeListener()
    if (!reducedMotion.value)
      morphPhase.value = morphPhase.value === 'a' ? 'b' : 'a'

    const focusRequest = pendingOpenFocus
    const fromKeyboard = focusRequest === 'first' || focusRequest === 'last'
    const mode = focusRequest ?? (props.initialFocus === 'none' ? 'none' : 'first')
    pendingOpenFocus = null

    if (mode !== 'none') {
      nextTick(() => {
        const list = roving.items()
        const target = mode === 'last' ? list[list.length - 1] : list[0]
        target?.focus()
        if (fromKeyboard && target)
          moveHighlightToElement(target, target.dataset.destructive === 'true')
      })
    }
  },
  { immediate: true },
)

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled)
      isOpen.value = false
  },
)

onBeforeUnmount(() => {
  detachEscapeListener()
})

defineExpose({
  open: openMenu,
  close: closeMenu,
  toggle: toggleMenu,
  updatePosition: () => popoverRef.value?.updatePosition?.(),
})
</script>

<template>
  <TxPopover
    ref="popoverRef"
    v-model="isOpen"
    class="tx-surface-menu"
    :disabled="disabled"
    :placement="resolvedPlacement"
    :trigger="trigger"
    :offset="offset"
    :width="width"
    :min-width="minWidth"
    :max-width="maxWidth"
    :max-height="maxHeight"
    :match-reference-width="false"
    :animation="resolvedAnimation"
    :reference-class="referenceClass"
    :panel-variant="panelVariant"
    :panel-background="panelBackground"
    :panel-shadow="panelShadow"
    :panel-radius="panelRadius"
    :panel-padding="panelPadding"
    :panel-card="panelCard"
    :close-on-click-outside="closeOnClickOutside"
    :close-on-esc="closeOnEsc"
  >
    <template #reference>
      <span
        ref="triggerWrapRef"
        class="tx-surface-menu__trigger-wrap"
        @keydown="handleTriggerKeydown"
      >
        <slot name="trigger" :open="isOpen" :disabled="disabled">
          <TxSurfaceIcon
            class="tx-surface-menu__trigger"
            :class="{ 'is-open': isOpen }"
            :icon="icon"
            :name="name"
            :icon-size="iconSize"
            :colorful="colorful"
            :surface="surface"
            :surface-mode="surfaceMode"
            :touch="touch"
            :touch-props="touchProps"
            :flow-light="flowLight"
            :surface-props="surfaceProps"
            :size="size"
            :radius="radius"
            :tone="tone"
            :badge="badge"
            :badge-dot="badgeDot"
            :badge-variant="badgeVariant"
            :badge-color="badgeColor"
            :badge-placement="badgePlacement"
            :badge-offset="badgeOffset"
            :label="label"
            :label-placement="labelPlacement"
            :glow="glow"
            :glow-color="glowColor"
            :disabled="disabled"
            :aria-label="resolvedTriggerAriaLabel"
            aria-haspopup="menu"
            :aria-expanded="isOpen ? 'true' : 'false'"
            :aria-controls="isOpen ? menuId : undefined"
          >
            <template v-if="useDefaultEllipsis" #icon>
              <svg
                class="tx-surface-menu__ellipsis"
                :width="triggerIconPx"
                :height="triggerIconPx"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="5.5" cy="12" r="1.9" />
                <circle cx="12" cy="12" r="1.9" />
                <circle cx="18.5" cy="12" r="1.9" />
              </svg>
            </template>
            <template v-else-if="$slots['trigger-icon']" #icon>
              <slot name="trigger-icon" />
            </template>
          </TxSurfaceIcon>
        </slot>
      </span>
    </template>

    <template #default="{ side }">
      <div
        :id="menuId"
        ref="panelRef"
        class="tx-surface-menu__panel"
        :class="{
          'is-open': isOpen,
          'is-morph-a': morphPhase === 'a',
          'is-morph-b': morphPhase === 'b',
        }"
        :style="[panelBaseStyle, { '--tx-sm-origin': resolvePanelOrigin(side) }]"
        role="menu"
        :aria-label="menuAriaLabel"
        :data-side="side"
        @keydown="handlePanelKeydown"
      >
        <div
          class="tx-surface-menu__list"
          :class="{ 'has-floating-highlight': highlight.visible }"
          @pointerleave="handleListPointerLeave"
        >
          <span
            v-if="!hasCustomBody"
            class="tx-surface-menu__highlight"
            :class="{
              'is-visible': highlight.visible,
              'is-animated': highlight.animated,
              'is-destructive': highlight.destructive,
            }"
            :style="highlightStyle"
            aria-hidden="true"
          />

          <slot v-if="hasCustomBody" :close="closeMenu" :side="side" />

          <template v-else>
            <template v-for="(entry, index) in items" :key="entry === 'separator' ? `sep-${index}` : (entry.id ?? `item-${index}`)">
              <div
                v-if="entry === 'separator'"
                class="tx-surface-menu__separator"
                role="separator"
              />
              <button
                v-else
                type="button"
                role="menuitem"
                class="tx-surface-menu__item"
                :class="{
                  'is-destructive': entry.destructive,
                  'is-disabled': entry.disabled,
                }"
                :data-destructive="entry.destructive ? 'true' : undefined"
                :disabled="Boolean(entry.disabled)"
                :aria-disabled="entry.disabled ? 'true' : undefined"
                :tabindex="entry.disabled ? -1 : 0"
                @pointerenter="handleItemPointerEnter($event, entry)"
                @click="handleItemSelect(entry)"
                @keydown="handleItemKeydown($event, entry)"
              >
                <slot name="item" :item="entry" :index="index">
                  <span v-if="entry.icon" class="tx-surface-menu__item-icon" aria-hidden="true">
                    <TxIcon
                      :icon="typeof entry.icon === 'object' ? entry.icon : null"
                      :name="typeof entry.icon === 'string' ? entry.icon : ''"
                      :size="16"
                    />
                  </span>
                  <span class="tx-surface-menu__item-label">{{ entry.label }}</span>
                  <span v-if="entry.shortcut" class="tx-surface-menu__item-shortcut" aria-hidden="true">
                    {{ entry.shortcut }}
                  </span>
                </slot>
              </button>
            </template>
          </template>
        </div>
      </div>
    </template>
  </TxPopover>
</template>

<style lang="scss">
@use '../style/index.scss';

.tx-surface-menu__item {
  cursor: pointer;
}
</style>
