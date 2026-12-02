import type { ComputedRef, Ref } from 'vue'
import { onBeforeUnmount, ref, watch } from 'vue'
import { stepSpring } from '../../../../utils/animation/spring'
import { hasWindow } from '../../../../utils/env'
import { createFrameLoop } from '../../../../utils/frame-loop'
import { useReducedMotion } from '../../../../utils/use-reduced-motion'

export interface UseButtonMotionOptions {
  autoWidth: ComputedRef<boolean>
  showInlineSpinner: ComputedRef<boolean>
  /** Immediately unmount the inline spinner slot (e.g. when a status glyph or bar sweep takes over). */
  immediateCollapse: ComputedRef<boolean>
  /** Reactive state signals that can change the button's natural width. */
  layoutDeps: () => readonly unknown[]
}

export interface UseButtonMotionReturn {
  spinnerSlotMounted: Ref<boolean>
  isWidthMorphing: Ref<boolean>
}

/**
 * Shared spring for button width and spinner-slot expansion:
 * ζ ≈ 0.795 — silky deceleration with a subtle ~1.6% cushion, settling in ~300ms.
 * Using the same linear spring on both width and slot progress keeps the outer
 * pill edge and inner spinner footprint in 1:1 lockstep on every frame.
 */
const BUTTON_SPRING = { stiffness: 380, damping: 31, mass: 1 } as const
const SPINNER_SETTLE_DIST = 0.002
const SPINNER_SETTLE_VEL = 0.02
const WIDTH_SETTLE_DIST = 0.2
const WIDTH_SETTLE_VEL = 4
const MIN_WIDTH_DELTA = 0.5

/** Layout width unaffected by CSS `transform` / `scale` (such as `:active` press scale). */
function layoutWidth(el: HTMLElement): number {
  const computed = Number.parseFloat(getComputedStyle(el).width)
  if (!Number.isNaN(computed) && computed > 0)
    return computed
  return el.getBoundingClientRect().width
}

export function useButtonMotion(
  buttonRef: Ref<HTMLButtonElement | null>,
  innerRef: Ref<HTMLElement | null>,
  options: UseButtonMotionOptions,
): UseButtonMotionReturn {
  const reduced = useReducedMotion()
  const spinnerSlotMounted = ref(options.showInlineSpinner.value)
  const isWidthMorphing = ref(false)

  let spinnerPos = options.showInlineSpinner.value ? 1 : 0
  let spinnerVel = 0
  let spinnerTarget = spinnerPos
  let spinnerActive = false

  let widthPos = 0
  let widthVel = 0
  let widthTarget = 0
  let widthActive = false

  let pendingBeforeWidth = 0
  let pendingMeasure = false

  function prefersReduced(): boolean {
    if (reduced.value)
      return true
    return hasWindow() && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  }

  function clearWidthStyle() {
    widthActive = false
    widthVel = 0
    isWidthMorphing.value = false
    if (buttonRef.value)
      buttonRef.value.style.width = ''
  }

  function writeSpinnerProgress(value: number) {
    innerRef.value?.style.setProperty('--tx-button-spinner-p', `${Math.max(0, value)}`)
  }

  function clearSpinnerProgress() {
    innerRef.value?.style.removeProperty('--tx-button-spinner-p')
  }

  function step(dt: number): boolean {
    let keepRunning = false

    if (spinnerActive) {
      ;[spinnerPos, spinnerVel] = stepSpring(spinnerPos, spinnerVel, spinnerTarget, BUTTON_SPRING, dt)
      if (Math.abs(spinnerPos - spinnerTarget) <= SPINNER_SETTLE_DIST && Math.abs(spinnerVel) <= SPINNER_SETTLE_VEL) {
        spinnerPos = spinnerTarget
        spinnerVel = 0
        spinnerActive = false
        if (spinnerTarget === 0)
          spinnerSlotMounted.value = false
        clearSpinnerProgress()
      }
      else {
        keepRunning = true
        writeSpinnerProgress(spinnerPos)
      }
    }

    if (widthActive) {
      ;[widthPos, widthVel] = stepSpring(widthPos, widthVel, widthTarget, BUTTON_SPRING, dt)
      if (Math.abs(widthPos - widthTarget) <= WIDTH_SETTLE_DIST && Math.abs(widthVel) <= WIDTH_SETTLE_VEL) {
        widthPos = widthTarget
        clearWidthStyle()
      }
      else {
        keepRunning = true
        if (buttonRef.value)
          buttonRef.value.style.width = `${widthPos}px`
      }
    }

    return keepRunning
  }

  const loop = createFrameLoop(step, { firstStep: 1 / 60 })

  function landAll() {
    pendingMeasure = false
    pendingBeforeWidth = 0
    loop.stop()
    clearWidthStyle()
    spinnerActive = false
    spinnerVel = 0
    spinnerTarget = options.showInlineSpinner.value ? 1 : 0
    spinnerPos = spinnerTarget
    spinnerSlotMounted.value = options.showInlineSpinner.value
    clearSpinnerProgress()
  }

  const triggerSource = () => [
    options.showInlineSpinner.value,
    options.immediateCollapse.value,
    ...options.layoutDeps(),
  ] as const

  // Pre-patch: snapshot the button's width before Vue updates the DOM and arm
  // the inline spinner slot at its starting progress so frame 0 never snaps.
  watch(
    triggerSource,
    ([nextInlineSpinner, nextImmediateCollapse]) => {
      if (prefersReduced() || !hasWindow()) {
        landAll()
        return
      }

      const el = buttonRef.value
      pendingBeforeWidth = options.autoWidth.value && el
        ? (widthActive ? widthPos : layoutWidth(el))
        : 0
      pendingMeasure = true

      if (nextInlineSpinner) {
        if (!spinnerSlotMounted.value) {
          spinnerSlotMounted.value = true
          spinnerPos = 0
          spinnerVel = 0
        }
        spinnerTarget = 1
        spinnerActive = true
        writeSpinnerProgress(spinnerPos)
      }
      else if (nextImmediateCollapse) {
        spinnerSlotMounted.value = false
        spinnerPos = 0
        spinnerVel = 0
        spinnerTarget = 0
        spinnerActive = false
        clearSpinnerProgress()
      }
      else if (spinnerSlotMounted.value) {
        spinnerTarget = 0
        spinnerActive = true
        writeSpinnerProgress(spinnerPos)
      }
    },
    { flush: 'pre' },
  )

  // Post-patch (still before browser paint): measure the true target width with
  // the new slot/label DOM in place, pin back to `beforeWidth`, and launch the
  // unified spring loop.
  watch(
    triggerSource,
    () => {
      if (!pendingMeasure)
        return
      pendingMeasure = false

      if (prefersReduced() || !hasWindow()) {
        landAll()
        return
      }

      const targetEl = buttonRef.value
      if (!targetEl) {
        landAll()
        return
      }

      const beforeWidth = pendingBeforeWidth
      pendingBeforeWidth = 0

      if (options.autoWidth.value && beforeWidth > 0) {
        targetEl.style.width = ''
        if (spinnerActive)
          writeSpinnerProgress(spinnerTarget)

        const measuredTarget = layoutWidth(targetEl)

        if (spinnerActive)
          writeSpinnerProgress(spinnerPos)
        else
          clearSpinnerProgress()

        if (measuredTarget > 0 && (Math.abs(measuredTarget - beforeWidth) >= MIN_WIDTH_DELTA || widthActive)) {
          widthPos = beforeWidth
          widthTarget = measuredTarget
          widthActive = true
          isWidthMorphing.value = true
          targetEl.style.width = `${widthPos}px`
        }
        else {
          clearWidthStyle()
        }
      }
      else {
        clearWidthStyle()
      }

      if (spinnerActive || widthActive)
        loop.start()
    },
    { flush: 'post' },
  )

  watch(reduced, (isReduced) => {
    if (isReduced)
      landAll()
  })

  watch(options.autoWidth, (enabled) => {
    if (!enabled)
      clearWidthStyle()
  })

  onBeforeUnmount(() => {
    pendingMeasure = false
    loop.stop()
  })

  return {
    spinnerSlotMounted,
    isWidthMorphing,
  }
}
