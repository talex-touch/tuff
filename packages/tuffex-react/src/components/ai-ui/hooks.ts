import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { useEffect, useRef, useState } from 'react'

export function readReducedMotion(): boolean {
  if (!hasWindow() || typeof window.matchMedia !== 'function')
    return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => readReducedMotion())

  useEffect(() => {
    if (!hasWindow() || typeof window.matchMedia !== 'function')
      return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduced(mq.matches)
    const onChange = (event: MediaQueryListEvent): void => {
      setReduced(event.matches)
    }
    mq.addEventListener('change', onChange)
    return () => {
      mq.removeEventListener('change', onChange)
    }
  }, [])

  return reduced
}

function detectDocumentTheme(): 'light' | 'dark' {
  if (!hasDocument())
    return 'light'
  const root = document.documentElement
  const body = document.body
  const dataTheme = root.getAttribute('data-theme') || body?.getAttribute('data-theme')
  if (dataTheme === 'dark')
    return 'dark'
  if (dataTheme === 'light')
    return 'light'
  if (root.classList.contains('dark') || body?.classList.contains('dark'))
    return 'dark'
  return 'light'
}

export function useAutoTheme(theme: 'light' | 'dark' | 'auto'): 'light' | 'dark' {
  const [autoTheme, setAutoTheme] = useState<'light' | 'dark'>(() => detectDocumentTheme())

  useEffect(() => {
    if (theme !== 'auto')
      return
    setAutoTheme(detectDocumentTheme())
    if (!hasDocument() || typeof MutationObserver === 'undefined')
      return
    const observer = new MutationObserver(() => {
      setAutoTheme(detectDocumentTheme())
    })
    const init: MutationObserverInit = {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    }
    observer.observe(document.documentElement, init)
    if (document.body)
      observer.observe(document.body, init)
    return () => {
      observer.disconnect()
    }
  }, [theme])

  return theme === 'auto' ? autoTheme : theme
}

/**
 * Turns true for `durationMs` whenever `depsKey` changes (after initial mount),
 * letting state transitions ease colour while pointer hover stays immediate.
 */
export function useMorphWindow(depsKey: string, durationMs: number): boolean {
  const [morphing, setMorphing] = useState(false)
  const prevRef = useRef<string>(depsKey)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (prevRef.current === depsKey)
      return
    prevRef.current = depsKey

    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }

    if (readReducedMotion() || durationMs <= 0) {
      setMorphing(false)
      return
    }

    setMorphing(true)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setMorphing(false)
    }, durationMs)
  }, [depsKey, durationMs])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  return morphing
}
