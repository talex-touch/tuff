import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import type {
  CaptureFunction as DistortionWaveCaptureFunction,
  CaptureRequest as DistortionWaveCaptureRequest,
  Snapshot as DistortionWaveSnapshot,
  SnapshotOptions as DistortionWaveSnapshotOptions,
} from './distortion-wave/capture'
import type {
  WaveOptions as DistortionWaveOptions,
  PaletteLike as DistortionWavePaletteLike,
  PlayOptions as DistortionWavePlayOptions,
  SourceLike as DistortionWaveSourceLike,
  WaveStyleInput as DistortionWaveStyleInput,
} from './distortion-wave/controller'
import type {
  Front as DistortionWaveFront,
  Palette as DistortionWavePalette,
  PaletteName as DistortionWavePaletteName,
  Particle as DistortionWaveParticle,
  Point as DistortionWavePoint,
  Rect as DistortionWaveRect,
  RGB as DistortionWaveRgb,
  Spot as DistortionWaveSpot,
  WaveStyle as DistortionWaveStyle,
  WaveType as DistortionWaveType,
} from './distortion-wave/model'
import type {
  DotBuffer as DistortionWaveDotBuffer,
  FrameOptions as DistortionWaveFrameOptions,
  RendererOptions as DistortionWaveRendererOptions,
  ScreenSlot as DistortionWaveScreenSlot,
} from './distortion-wave/renderer'
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react'
import { cn } from '../../utils/cn'
import { backgroundOf as distortionWaveBackgroundOf, snapshot as distortionWaveSnapshot } from './distortion-wave/capture'
import { WaveController } from './distortion-wave/controller'
import {
  defaultStyle as defaultDistortionWaveStyle,
  PALETTES as DISTORTION_WAVE_PALETTES,
  duration as distortionWaveDuration,
  waveFront as distortionWaveFront,
  particleAt as distortionWaveParticleAt,
  rimLumps as distortionWaveRimLumps,
  makeParticles as makeDistortionWaveParticles,
  newFront as newDistortionWaveFront,
  singlePalette as singleDistortionWavePalette,
} from './distortion-wave/model'
import { WaveRenderer } from './distortion-wave/renderer'

export {
  defaultDistortionWaveStyle,
  DISTORTION_WAVE_PALETTES,
  distortionWaveBackgroundOf,
  distortionWaveDuration,
  distortionWaveFront,
  distortionWaveParticleAt,
  distortionWaveRimLumps,
  distortionWaveSnapshot,
  makeDistortionWaveParticles,
  newDistortionWaveFront,
  singleDistortionWavePalette,
  WaveController,
  WaveRenderer,
}

export type {
  DistortionWaveCaptureFunction,
  DistortionWaveCaptureRequest,
  DistortionWaveDotBuffer,
  DistortionWaveFrameOptions,
  DistortionWaveFront,
  DistortionWaveOptions,
  DistortionWavePalette,
  DistortionWavePaletteLike,
  DistortionWavePaletteName,
  DistortionWaveParticle,
  DistortionWavePlayOptions,
  DistortionWavePoint,
  DistortionWaveRect,
  DistortionWaveRendererOptions,
  DistortionWaveRgb,
  DistortionWaveScreenSlot,
  DistortionWaveSnapshot,
  DistortionWaveSnapshotOptions,
  DistortionWaveSourceLike,
  DistortionWaveSpot,
  DistortionWaveStyle,
  DistortionWaveStyleInput,
  DistortionWaveType,
}

export interface TxDistortionWaveHandle {
  play: (options?: DistortionWavePlayOptions) => void
  reverse: () => void
  reset: () => void
  prepare: () => Promise<void>
  readonly element: HTMLDivElement | null
  readonly controller: WaveController | null
}

export interface TxDistortionWaveProps
  extends Omit<DistortionWaveOptions, 'onFinish'>,
  Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** Primary (initial) view content. */
  children?: ReactNode
  /** Secondary (revealed) view content (Vue `#revealed` slot). */
  revealedContent?: ReactNode
  /** Overlay content rendered above the distortion layers (Vue `#overlay` slot). */
  overlay?: ReactNode
  /** Fired when a wave finishes settling onto a view. */
  onFinish?: (revealed: boolean) => void
}

const LAYER_BASE: CSSProperties = {
  gridArea: '1 / 1',
  minWidth: '0',
  minHeight: '0',
  isolation: 'isolate',
}

const LAYER_HIDDEN: CSSProperties = {
  ...LAYER_BASE,
  opacity: 0,
  pointerEvents: 'none',
}

export const TxDistortionWave = forwardRef<TxDistortionWaveHandle, TxDistortionWaveProps>((
  {
    revealed,
    type = 'vertical',
    source,
    focus,
    waveStyle,
    palette,
    scale = 'auto',
    cornerRadius,
    scrub,
    capture = true,
    live = true,
    prewarm = true,
    resolution,
    reducedMotion = 'system',
    onFinish,
    revealedContent,
    overlay,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const firstRef = useRef<HTMLDivElement | null>(null)
  const secondRef = useRef<HTMLDivElement | null>(null)
  const controllerRef = useRef<WaveController | null>(null)
  const onFinishRef = useRef(onFinish)
  onFinishRef.current = onFinish

  const hasRevealedLayer = revealedContent !== undefined && revealedContent !== null
  const hasOverlay = overlay !== undefined && overlay !== null

  const initialStylesRef = useRef<{ first: CSSProperties, second: CSSProperties } | null>(null)
  if (!initialStylesRef.current) {
    const startRevealed = Boolean(revealed)
    initialStylesRef.current = {
      first: hasRevealedLayer && startRevealed ? LAYER_HIDDEN : LAYER_BASE,
      second: startRevealed ? LAYER_BASE : LAYER_HIDDEN,
    }
  }

  const options = useMemo<DistortionWaveOptions>(() => ({
    revealed,
    type,
    source,
    focus,
    waveStyle,
    palette,
    scale,
    cornerRadius,
    scrub,
    capture,
    live,
    prewarm,
    resolution,
    reducedMotion,
    onFinish: (isRevealed: boolean) => onFinishRef.current?.(isRevealed),
  }), [
    revealed,
    type,
    source,
    focus,
    waveStyle,
    palette,
    scale,
    cornerRadius,
    scrub,
    capture,
    live,
    prewarm,
    resolution,
    reducedMotion,
  ])

  const optionsRef = useRef(options)
  optionsRef.current = options

  useEffect(() => {
    if (!rootRef.current || !firstRef.current)
      return
    const controller = new WaveController(rootRef.current, firstRef.current, secondRef.current)
    controllerRef.current = controller
    controller.update(optionsRef.current)
    return () => {
      controller.destroy()
      controllerRef.current = null
    }
  }, [])

  useEffect(() => {
    const controller = controllerRef.current
    if (!controller)
      return
    controller.setRevealedLayer(secondRef.current)
    controller.update(options)
  }, [options, hasRevealedLayer])

  useImperativeHandle(ref, () => ({
    play: (playOpts?: DistortionWavePlayOptions) => controllerRef.current?.play(playOpts),
    reverse: () => controllerRef.current?.reverse(),
    reset: () => controllerRef.current?.reset(),
    prepare: () => (controllerRef.current ? controllerRef.current.prepare() : Promise.resolve()),
    get element() {
      return rootRef.current
    },
    get controller() {
      return controllerRef.current
    },
  }), [])

  return (
    <div ref={rootRef} {...rest} className={cn('tx-distortion-wave', className)} data-distortion-wave="">
      <div
        ref={firstRef}
        className="tx-distortion-wave__layer"
        data-dw-layer="content"
        style={initialStylesRef.current.first}
      >
        {children}
      </div>
      {hasRevealedLayer
        ? (
            <div
              ref={secondRef}
              className="tx-distortion-wave__layer"
              data-dw-layer="revealed"
              style={initialStylesRef.current.second}
            >
              {revealedContent}
            </div>
          )
        : null}
      {hasOverlay
        ? (
            <div className="tx-distortion-wave__overlay" data-dw-layer="overlay" data-dw-skip="">
              {overlay}
            </div>
          )
        : null}
    </div>
  )
})
TxDistortionWave.displayName = 'TxDistortionWave'
