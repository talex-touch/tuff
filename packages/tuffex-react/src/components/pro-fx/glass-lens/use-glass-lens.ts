import type { RefObject } from 'react'
import type { LensParams, LensParamsInput } from './params'
import type { LensFieldImage } from './render'
import { hasWindow } from '@talex-touch/tuffex-core'
import { useEffect, useRef, useState } from 'react'
import { resolveLensParams } from './params'
import { renderLensField, renderLensRim, renderLensZoom } from './render'
import { supportsLensRefraction } from './support'

export type GlassLensInput = Omit<LensParamsInput, 'width' | 'height'>

export interface GlassLensState {
  params: LensParams | null
  field: LensFieldImage | null
  zoom: LensFieldImage | null
  rim: string | null
}

const EMPTY_LENS: GlassLensState = {
  params: null,
  field: null,
  zoom: null,
  rim: null,
}

export function useGlassLens(
  elementRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  input: GlassLensInput,
): GlassLensState {
  const [state, setState] = useState<GlassLensState>(EMPTY_LENS)

  const inputRef = useRef(input)
  inputRef.current = input

  const {
    borderRadius,
    bezel,
    thickness,
    ior,
    refraction,
    zoom,
    profile,
    rimLight,
    rimSaturation,
    dispersion,
  } = input

  useEffect(() => {
    if (!enabled) {
      setState(prev => (prev.params === null && prev.field === null ? prev : EMPTY_LENS))
      return
    }

    const supported = supportsLensRefraction()
    if (!supported) {
      setState(prev => (prev.params === null && prev.field === null ? prev : EMPTY_LENS))
      return
    }

    let width = 0
    let height = 0
    let frame = 0
    let disposed = false

    const measure = (box: { inlineSize: number, blockSize: number } | null): boolean => {
      const target = elementRef.current
      const nextWidth = Math.round(box ? box.inlineSize : target?.offsetWidth ?? 0)
      const nextHeight = Math.round(box ? box.blockSize : target?.offsetHeight ?? 0)
      if (nextWidth === width && nextHeight === height)
        return false
      width = nextWidth
      height = nextHeight
      return true
    }

    const rebuild = () => {
      frame = 0
      if (disposed)
        return
      if (width < 1 || height < 1) {
        measure(null)
      }
      if (width < 1 || height < 1) {
        setState(prev => (prev.params === null && prev.field === null ? prev : EMPTY_LENS))
        return
      }
      const resolved = resolveLensParams({ ...inputRef.current, width, height })
      const ratio = hasWindow() ? window.devicePixelRatio || 1 : 1
      const image = renderLensField(resolved, ratio)
      if (!image) {
        setState(prev => (prev.params === null && prev.field === null ? prev : EMPTY_LENS))
        return
      }
      setState({
        params: resolved,
        field: image,
        zoom: renderLensZoom(resolved),
        rim: renderLensRim(resolved, ratio),
      })
    }

    const schedule = () => {
      if (frame || disposed)
        return
      if (typeof requestAnimationFrame === 'function')
        frame = requestAnimationFrame(rebuild)
      else
        rebuild()
    }

    let observer: ResizeObserver | null = null
    const target = elementRef.current
    if (target && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1]
        if (measure(entry?.borderBoxSize?.[0] ?? null))
          schedule()
      })
      observer.observe(target)
    }

    measure(null)
    rebuild()

    return () => {
      disposed = true
      observer?.disconnect()
      if (frame && typeof cancelAnimationFrame === 'function')
        cancelAnimationFrame(frame)
    }
  }, [
    elementRef,
    enabled,
    borderRadius,
    bezel,
    thickness,
    ior,
    refraction,
    zoom,
    profile,
    rimLight,
    rimSaturation,
    dispersion,
  ])

  return state
}
