import type { RefObject } from 'react'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { useEffect, useRef, useState } from 'react'

/**
 * Returns `true` for `durationMs` whenever `source` changes after initial mount.
 * Used to gate state-driven colour transitions onto `.is-morphing` so hover colour
 * repaints remain instantaneous per TuffEx design rules.
 */
export function useMorphWindow(source: unknown, durationMs = 180): boolean {
  const [morphing, setMorphing] = useState(false)
  const initializedRef = useRef(false)
  const prevRef = useRef(source)

  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true
      prevRef.current = source
      return
    }
    if (Object.is(prevRef.current, source))
      return
    prevRef.current = source
    setMorphing(true)
    const timer = setTimeout(() => {
      setMorphing(false)
    }, Math.max(0, durationMs))
    return () => clearTimeout(timer)
  }, [source, durationMs])

  return morphing
}

/**
 * Tracks `(prefers-reduced-motion: reduce)` reactively with SSR safety.
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (!hasWindow() || typeof window.matchMedia !== 'function')
      return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  })

  useEffect(() => {
    if (!hasWindow() || typeof window.matchMedia !== 'function')
      return
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduced(mql.matches)
    const handler = (event: MediaQueryListEvent) => setReduced(event.matches)
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handler)
      return () => mql.removeEventListener('change', handler)
    }
    mql.addListener(handler)
    return () => mql.removeListener(handler)
  }, [])

  return reduced
}

export function resolveHostTheme(): 'light' | 'dark' {
  if (!hasDocument())
    return 'light'
  const root = document.documentElement
  const body = document.body
  const attr = root.getAttribute('data-theme') || body?.getAttribute('data-theme')
  if (attr === 'dark')
    return 'dark'
  if (attr === 'light')
    return 'light'
  if (root.classList.contains('dark') || body?.classList.contains('dark'))
    return 'dark'
  if (hasWindow() && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(prefers-color-scheme: dark)').matches)
      return 'dark'
  }
  return 'light'
}

export function useAutoTheme(theme: 'auto' | 'light' | 'dark' = 'auto'): 'light' | 'dark' {
  const [autoTheme, setAutoTheme] = useState<'light' | 'dark'>(() => resolveHostTheme())

  useEffect(() => {
    if (theme !== 'auto' || !hasDocument())
      return
    setAutoTheme(resolveHostTheme())
    if (typeof MutationObserver === 'undefined')
      return
    const observer = new MutationObserver(() => {
      setAutoTheme(resolveHostTheme())
    })
    const init: MutationObserverInit = { attributes: true, attributeFilter: ['class', 'data-theme'] }
    observer.observe(document.documentElement, init)
    if (document.body)
      observer.observe(document.body, init)
    return () => observer.disconnect()
  }, [theme])

  if (theme === 'dark')
    return 'dark'
  if (theme === 'light')
    return 'light'
  return autoTheme
}

export interface MeasuredBox {
  width: number
  height: number
}

/**
 * Observes container dimensions via `ResizeObserver`, falling back cleanly to
 * explicit dimensions or sensible defaults in SSR/jsdom where layout is 0.
 */
export function useElementSize(
  ref: RefObject<HTMLElement | null>,
  explicitWidth?: number,
  explicitHeight?: number,
  fallbackWidth = 480,
  fallbackHeight = 280,
): MeasuredBox {
  const [measured, setMeasured] = useState<MeasuredBox>({
    width: explicitWidth ?? fallbackWidth,
    height: explicitHeight ?? fallbackHeight,
  })

  useEffect(() => {
    const el = ref.current
    if (!el)
      return

    const read = () => {
      const rect = el.getBoundingClientRect()
      const w = explicitWidth ?? (rect.width > 0 ? Math.round(rect.width) : el.clientWidth > 0 ? el.clientWidth : fallbackWidth)
      const h = explicitHeight ?? (rect.height > 0 ? Math.round(rect.height) : el.clientHeight > 0 ? el.clientHeight : fallbackHeight)
      setMeasured(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }))
    }

    read()

    if (typeof ResizeObserver === 'undefined')
      return
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, explicitWidth, explicitHeight, fallbackWidth, fallbackHeight])

  return {
    width: explicitWidth ?? measured.width,
    height: explicitHeight ?? measured.height,
  }
}

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
