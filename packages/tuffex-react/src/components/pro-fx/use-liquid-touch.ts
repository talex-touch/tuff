import type { RefObject } from 'react'
import { createFrameLoop, hasWindow, stepSpring } from '@talex-touch/tuffex-core'
import { useEffect, useRef, useState } from 'react'
import { useReducedMotion } from './shared/motion'

export interface LiquidTouchOptions {
  disabled?: boolean
  /** How far it leans toward the pointer, as a share of half its size. @default 0.1 */
  lean?: number
  /** The most it leans, px. @default 12 */
  maxLean?: number
  /** Lift under a hovering mouse or pen, 0 to 1; a press is 1. @default 0.3 */
  hoverLift?: number
  /** How much larger a full lift makes it, as a share of its size. @default 0.06 */
  pressGrow?: number
  /** Spring stiffness. @default 150 */
  stiffness?: number
  /** Spring damping. @default 19 */
  damping?: number
  /** Stretch along an axis per px/s of pointer speed. @default 0.0001 */
  stretch?: number
  /** Max stretch along one axis. @default 0.2 */
  maxStretch?: number
  /** Width swell per unit of speed while lift changes. @default 0.016 */
  swell?: number
}

export interface LiquidTouchState {
  hovered: boolean
  pressed: boolean
}

interface Axis {
  value: number
  speed: number
  target: number
  tolerance: number
}

const MIN_STEP_S = 1 / 240
const VELOCITY_FOLLOW = 20

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function tidy(value: number): number {
  return Math.round(value * 10000) / 10000
}

function makeAxis(tolerance: number): Axis {
  return { value: 0, speed: 0, target: 0, tolerance }
}

export function useLiquidTouch(
  targetRef: RefObject<HTMLElement | null>,
  options: LiquidTouchOptions = {},
): LiquidTouchState {
  const reduced = useReducedMotion()
  const [hovered, setHovered] = useState(false)
  const [pressed, setPressed] = useState(false)

  const optsRef = useRef(options)
  optsRef.current = options
  const reducedRef = useRef(reduced)
  reducedRef.current = reduced

  const loopRef = useRef<ReturnType<typeof createFrameLoop> | null>(null)
  const stateRef = useRef({
    hovered: false,
    pressed: false,
    pointerId: -1,
    pointerX: 0,
    pointerY: 0,
    lastX: 0,
    lastY: 0,
    velocityX: 0,
    velocityY: 0,
    unitX: 0,
    unitY: 0,
    halfWidth: 0,
    halfHeight: 0,
    lift: makeAxis(0.001),
    leanX: makeAxis(0.01),
    leanY: makeAxis(0.01),
    stretchX: makeAxis(0.0005),
    stretchY: makeAxis(0.0005),
  })

  useEffect(() => {
    const element = targetRef.current
    if (!element)
      return

    const s = stateRef.current
    const axes = [s.lift, s.leanX, s.leanY, s.stretchX, s.stretchY]

    const setPointer = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect()
      s.halfWidth = element.offsetWidth / 2
      s.halfHeight = element.offsetHeight / 2
      const centerX = rect.left + rect.width / 2 - s.leanX.value
      const centerY = rect.top + rect.height / 2 - s.leanY.value
      s.unitX = s.halfWidth > 0 ? clamp((event.clientX - centerX) / s.halfWidth, -1, 1) : 0
      s.unitY = s.halfHeight > 0 ? clamp((event.clientY - centerY) / s.halfHeight, -1, 1) : 0
      s.pointerX = event.clientX
      s.pointerY = event.clientY
    }

    const settlePointer = () => {
      s.lastX = s.pointerX
      s.lastY = s.pointerY
      s.velocityX = 0
      s.velocityY = 0
    }

    const aim = () => {
      const opts = optsRef.current
      const engaged = s.hovered || s.pressed
      const hoverLift = clamp(opts.hoverLift ?? 0.3, 0, 1)
      s.lift.target = s.pressed ? 1 : s.hovered ? hoverLift : 0

      if (!engaged || reducedRef.current) {
        s.leanX.target = 0
        s.leanY.target = 0
        s.stretchX.target = 0
        s.stretchY.target = 0
        return
      }
      const lean = opts.lean ?? 0.1
      const maxLean = opts.maxLean ?? 12
      const stretchRate = opts.stretch ?? 0.0001
      const maxStretch = opts.maxStretch ?? 0.2
      s.leanX.target = s.unitX * Math.min(lean * s.halfWidth, maxLean)
      s.leanY.target = s.unitY * Math.min(lean * s.halfHeight, maxLean)
      s.stretchX.target = Math.min(maxStretch, stretchRate * Math.abs(s.velocityX))
      s.stretchY.target = Math.min(maxStretch, stretchRate * Math.abs(s.velocityY))
    }

    const integrate = (dt: number) => {
      if (reducedRef.current) {
        for (const each of axes) {
          each.value = each.target
          each.speed = 0
        }
        return
      }
      const opts = optsRef.current
      const spring = { stiffness: opts.stiffness ?? 150, damping: opts.damping ?? 19 }
      for (const each of axes) {
        const [value, speed] = stepSpring(each.value, each.speed, each.target, spring, dt)
        each.value = value
        each.speed = speed
      }
    }

    const draw = () => {
      const opts = optsRef.current
      const swell = opts.swell ?? 0.016
      const pressGrow = opts.pressGrow ?? 0.06
      const grow = 1 + pressGrow * s.lift.value
      const scaleX = grow * (1 + swell * s.lift.speed) * (1 + s.stretchX.value) * (1 - s.stretchY.value)
      const scaleY = grow * (1 + s.stretchY.value) * (1 - s.stretchX.value)
      element.style.setProperty('translate', `${tidy(s.leanX.value)}px ${tidy(s.leanY.value)}px`)
      element.style.setProperty('scale', `${tidy(scaleX)} ${tidy(scaleY)}`)
      element.style.setProperty('--tx-glass-lift', String(tidy(s.lift.value)))
    }

    const clear = () => {
      element.style.removeProperty('translate')
      element.style.removeProperty('scale')
      element.style.removeProperty('--tx-glass-lift')
    }

    const settled = () =>
      axes.every(each => Math.abs(each.value - each.target) < each.tolerance && Math.abs(each.speed) < each.tolerance * 10)
      && Math.abs(s.velocityX) < 1
      && Math.abs(s.velocityY) < 1

    const loop = createFrameLoop((frame) => {
      const dt = Math.max(frame, MIN_STEP_S)
      const follow = Math.min(1, VELOCITY_FOLLOW * dt)
      if (s.hovered || s.pressed) {
        s.velocityX += ((s.pointerX - s.lastX) / dt - s.velocityX) * follow
        s.velocityY += ((s.pointerY - s.lastY) / dt - s.velocityY) * follow
      }
      else {
        s.velocityX -= s.velocityX * follow
        s.velocityY -= s.velocityY * follow
      }
      s.lastX = s.pointerX
      s.lastY = s.pointerY

      aim()
      integrate(dt)
      draw()
      if (!settled())
        return true

      for (const each of axes) {
        each.value = each.target
        each.speed = 0
      }
      s.velocityX = 0
      s.velocityY = 0
      if (s.hovered || s.pressed)
        draw()
      else
        clear()
      return false
    }, { maxStep: 1 / 30, firstStep: 1 / 60 })
    loopRef.current = loop

    const stopListening = () => {
      if (!hasWindow())
        return
      window.removeEventListener('pointermove', onWindowMove)
      window.removeEventListener('pointerup', onPointerEnd)
      window.removeEventListener('pointercancel', onPointerEnd)
    }

    function onWindowMove(event: PointerEvent): void {
      if (!s.pressed || event.pointerId !== s.pointerId)
        return
      if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
        onPointerEnd(event)
        return
      }
      setPointer(event)
      loop.start()
    }

    function onPointerEnd(event: PointerEvent): void {
      if (!s.pressed || event.pointerId !== s.pointerId)
        return
      s.pressed = false
      setPressed(false)
      s.pointerId = -1
      stopListening()
      loop.start()
    }

    const engage = (event: PointerEvent) => {
      const wasEngaged = s.hovered || s.pressed
      setPointer(event)
      if (!wasEngaged)
        settlePointer()
    }

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || optsRef.current.disabled)
        return
      if (!s.pressed)
        engage(event)
      if (!s.hovered) {
        s.hovered = true
        setHovered(true)
      }
      loop.start()
    }

    const onPointerLeave = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || !s.hovered)
        return
      s.hovered = false
      setHovered(false)
      loop.start()
    }

    const onPointerDown = (event: PointerEvent) => {
      if (s.pressed || !event.isPrimary || optsRef.current.disabled)
        return
      if (event.pointerType === 'mouse' && (event.button !== 0 || event.ctrlKey))
        return
      engage(event)
      s.pointerId = event.pointerId
      s.pressed = true
      setPressed(true)
      if (hasWindow()) {
        window.addEventListener('pointermove', onWindowMove)
        window.addEventListener('pointerup', onPointerEnd)
        window.addEventListener('pointercancel', onPointerEnd)
      }
      loop.start()
    }

    element.addEventListener('pointerenter', onPointerOver)
    element.addEventListener('pointermove', onPointerOver)
    element.addEventListener('pointerleave', onPointerLeave)
    element.addEventListener('pointerdown', onPointerDown)

    return () => {
      loop.stop()
      loopRef.current = null
      s.hovered = false
      s.pressed = false
      s.pointerId = -1
      stopListening()
      element.removeEventListener('pointerenter', onPointerOver)
      element.removeEventListener('pointermove', onPointerOver)
      element.removeEventListener('pointerleave', onPointerLeave)
      element.removeEventListener('pointerdown', onPointerDown)
      clear()
      for (const each of axes) {
        each.value = 0
        each.speed = 0
        each.target = 0
      }
      s.velocityX = 0
      s.velocityY = 0
    }
  }, [targetRef])

  useEffect(() => {
    if (options.disabled && (stateRef.current.hovered || stateRef.current.pressed)) {
      stateRef.current.hovered = false
      stateRef.current.pressed = false
      setHovered(false)
      setPressed(false)
      loopRef.current?.start()
    }
  }, [options.disabled])

  useEffect(() => {
    if (stateRef.current.hovered || stateRef.current.pressed)
      loopRef.current?.start()
  }, [options.pressGrow, options.hoverLift, options.lean, options.maxLean])

  return { hovered, pressed }
}
