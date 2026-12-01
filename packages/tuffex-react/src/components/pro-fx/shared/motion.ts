import type { RefObject } from 'react'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { useEffect, useLayoutEffect, useState } from 'react'

export const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

export function readPrefersReducedMotion(): boolean {
  if (!hasWindow() || typeof window.matchMedia !== 'function')
    return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Tracks `(prefers-reduced-motion: reduce)` reactively with SSR-safe initialization.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => readPrefersReducedMotion())

  useEffect(() => {
    if (!hasWindow() || typeof window.matchMedia !== 'function')
      return
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(mql.matches)
    sync()
    mql.addEventListener?.('change', sync)
    return () => {
      mql.removeEventListener?.('change', sync)
    }
  }, [])

  return reduced
}

export interface MotionActivityState {
  /** Mounted, intersecting and in a visible document, even with reduced motion. */
  present: boolean
  /** Motion may run only while mounted, visible, enabled and not reduced. */
  active: boolean
  reduced: boolean
  visible: boolean
}

/**
 * Suspension boundary for ambient effects: pauses when scrolled offscreen,
 * hidden tab, disabled, or under reduced motion.
 */
export function useMotionActivity(
  targetRef: RefObject<HTMLElement | null>,
  enabled = true,
): MotionActivityState {
  const reduced = useReducedMotion()
  const [mounted, setMounted] = useState(false)
  const [visible, setVisible] = useState(false)
  const [documentVisible, setDocumentVisible] = useState(() => (
    hasDocument() ? document.visibilityState === 'visible' : false
  ))

  useEffect(() => {
    setMounted(true)
    if (!hasDocument())
      return
    const syncDoc = () => setDocumentVisible(document.visibilityState === 'visible')
    syncDoc()
    document.addEventListener('visibilitychange', syncDoc)
    return () => {
      document.removeEventListener('visibilitychange', syncDoc)
    }
  }, [])

  useEffect(() => {
    if (!mounted)
      return
    const element = targetRef.current
    if (!element) {
      setVisible(false)
      return
    }
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === element)
          setVisible(entry.isIntersecting && entry.intersectionRatio > 0)
      }
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [mounted, targetRef])

  const present = mounted && documentVisible && visible
  const active = present && enabled && !reduced

  return { present, active, reduced, visible }
}
