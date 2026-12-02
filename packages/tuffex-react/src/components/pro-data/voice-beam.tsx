// Adapted from voice-glow (https://github.com/Jakubantalik/Libraries), MIT License © 2026 Jakub Antalik.
import type { CSSProperties, HTMLAttributes } from 'react'
import { forwardRef, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { clampNumber, useAutoTheme, usePrefersReducedMotion } from './shared'

export type VoiceBeamType = 'default' | 'pill' | 'mobile'
export type VoiceBeamTheme = 'dark' | 'light' | 'auto'
export type VoiceBeamColorVariant
  = | 'colorful'
    | 'mono'
    | 'ocean'
    | 'sunset'
    | 'forest'
    | 'candy'
    | 'ice'
    | 'gold'
export type VoiceBeamLevel = number | (() => number)

export interface VoiceLobe {
  x: number
  w: number
  h: number
  band: 0 | 1 | 2
}

export interface VoiceThemeColors {
  strokeOpacity: number
  innerOpacity: number
  bloomOpacity: number
  innerShadow: string
  saturation: number
  brightness: number
}

export const voiceBeamThemePresets: Record<'dark' | 'light', VoiceThemeColors> = {
  dark: {
    strokeOpacity: 1.16,
    innerOpacity: 0.47,
    bloomOpacity: 0.89,
    innerShadow: 'rgba(255, 255, 255, 0.1)',
    saturation: 1.2,
    brightness: 1.1,
  },
  light: {
    strokeOpacity: 1.2,
    innerOpacity: 0.85,
    bloomOpacity: 0.5,
    innerShadow: 'rgba(0, 0, 0, 0.08)',
    saturation: 1.6,
    brightness: 0.95,
  },
}

export const voiceLobes: readonly VoiceLobe[] = [
  { x: 0, w: 74, h: 46, band: 0 },
  { x: -36, w: 54, h: 40, band: 1 },
  { x: 36, w: 54, h: 40, band: 1 },
  { x: -72, w: 48, h: 32, band: 2 },
  { x: 72, w: 48, h: 32, band: 2 },
  { x: -108, w: 42, h: 26, band: 1 },
  { x: 108, w: 42, h: 26, band: 1 },
]

export const LOBE_SPACING = 36
export const LOBE_SPAN = LOBE_SPACING * voiceLobes.length

export const voicePalettes: Record<VoiceBeamColorVariant, { dark: string[], light: string[] }> = {
  colorful: {
    dark: ['rgb(255, 70, 120)', 'rgb(60, 190, 255)', 'rgb(175, 70, 255)', 'rgb(60, 220, 130)', 'rgb(255, 150, 40)', 'rgb(90, 100, 255)', 'rgb(40, 200, 190)'],
    light: ['rgb(255, 201, 21)', 'rgb(126, 196, 255)', 'rgb(180, 40, 230)', 'rgb(235, 100, 160)', 'rgb(255, 176, 122)', 'rgb(154, 160, 255)', 'rgb(127, 217, 238)'],
  },
  mono: {
    dark: ['rgb(215, 215, 215)', 'rgb(180, 180, 180)', 'rgb(190, 190, 190)', 'rgb(160, 160, 160)', 'rgb(170, 170, 170)', 'rgb(150, 150, 150)', 'rgb(155, 155, 155)'],
    light: ['rgb(60, 60, 60)', 'rgb(90, 90, 90)', 'rgb(85, 85, 85)', 'rgb(110, 110, 110)', 'rgb(105, 105, 105)', 'rgb(125, 125, 125)', 'rgb(120, 120, 120)'],
  },
  ocean: {
    dark: ['rgb(80, 140, 255)', 'rgb(40, 200, 230)', 'rgb(120, 90, 255)', 'rgb(30, 170, 210)', 'rgb(160, 80, 240)', 'rgb(60, 110, 255)', 'rgb(40, 190, 180)'],
    light: ['rgb(40, 100, 240)', 'rgb(20, 160, 200)', 'rgb(90, 60, 230)', 'rgb(20, 130, 180)', 'rgb(130, 50, 220)', 'rgb(40, 80, 230)', 'rgb(20, 150, 150)'],
  },
  sunset: {
    dark: ['rgb(255, 110, 60)', 'rgb(255, 180, 40)', 'rgb(255, 60, 90)', 'rgb(255, 210, 80)', 'rgb(240, 70, 140)', 'rgb(255, 140, 50)', 'rgb(230, 50, 110)'],
    light: ['rgb(235, 80, 30)', 'rgb(230, 150, 10)', 'rgb(230, 30, 70)', 'rgb(225, 175, 30)', 'rgb(215, 40, 110)', 'rgb(235, 110, 20)', 'rgb(205, 30, 90)'],
  },
  forest: {
    dark: ['rgb(70, 220, 120)', 'rgb(40, 200, 180)', 'rgb(140, 230, 80)', 'rgb(30, 170, 140)', 'rgb(190, 235, 70)', 'rgb(50, 190, 110)', 'rgb(30, 150, 120)'],
    light: ['rgb(30, 170, 80)', 'rgb(20, 150, 130)', 'rgb(90, 180, 30)', 'rgb(20, 130, 100)', 'rgb(130, 180, 20)', 'rgb(30, 150, 80)', 'rgb(20, 120, 90)'],
  },
  candy: {
    dark: ['rgb(255, 90, 170)', 'rgb(255, 120, 220)', 'rgb(210, 80, 255)', 'rgb(255, 150, 190)', 'rgb(180, 110, 255)', 'rgb(255, 70, 140)', 'rgb(230, 100, 240)'],
    light: ['rgb(235, 40, 140)', 'rgb(230, 70, 190)', 'rgb(180, 40, 230)', 'rgb(235, 100, 160)', 'rgb(150, 70, 230)', 'rgb(230, 30, 110)', 'rgb(200, 60, 210)'],
  },
  ice: {
    dark: ['rgb(150, 230, 255)', 'rgb(90, 200, 255)', 'rgb(190, 240, 255)', 'rgb(120, 190, 255)', 'rgb(160, 220, 250)', 'rgb(80, 170, 255)', 'rgb(200, 235, 255)'],
    light: ['rgb(30, 160, 220)', 'rgb(20, 130, 210)', 'rgb(60, 180, 230)', 'rgb(40, 120, 220)', 'rgb(50, 160, 220)', 'rgb(20, 110, 220)', 'rgb(70, 170, 230)'],
  },
  gold: {
    dark: ['rgb(255, 200, 70)', 'rgb(255, 170, 40)', 'rgb(255, 220, 110)', 'rgb(240, 150, 30)', 'rgb(255, 235, 140)', 'rgb(230, 160, 40)', 'rgb(250, 210, 90)'],
    light: ['rgb(200, 140, 10)', 'rgb(190, 120, 0)', 'rgb(210, 160, 30)', 'rgb(180, 110, 0)', 'rgb(205, 170, 40)', 'rgb(175, 115, 5)', 'rgb(195, 150, 20)'],
  },
}

export interface TxVoiceBeamProps extends HTMLAttributes<HTMLDivElement> {
  type?: VoiceBeamType
  scale?: number
  stream?: MediaStream | null
  level?: VoiceBeamLevel
  sensitivity?: number
  threshold?: number
  attack?: number
  release?: number
  idle?: number
  breatheDuration?: number
  reach?: number
  spread?: number
  bands?: boolean
  flow?: number
  organic?: number
  processing?: boolean
  processingDuration?: number
  processingLevel?: number
  colorVariant?: VoiceBeamColorVariant
  colors?: string[]
  theme?: VoiceBeamTheme
  staticColors?: boolean
  active?: boolean
  paused?: boolean
  borderRadius?: number
  strength?: number
  ariaLabel?: string
}

function buildWavePath(width: number, height: number, amp: number, phase: number, centerRatio: number, organic: number): string {
  const samples = 44
  const pts: string[] = []
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples
    const x = t * width
    const dist = (t - centerRatio) / 0.28
    const bell = Math.exp(-(dist * dist))
    const ripple = organic > 0
      ? (Math.sin(t * 14 + phase * 2.4) * 0.16 + Math.cos(t * 23 - phase * 1.7) * 0.1) * organic
      : 0
    const y = height - 4 - bell * Math.max(4, amp * (height * 0.72)) * (1 + ripple)
    pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${clampNumber(y, 2, height - 2).toFixed(1)}`)
  }
  return pts.join(' ')
}

export const TxVoiceBeam = forwardRef<HTMLDivElement, TxVoiceBeamProps>((
  {
    type = 'default',
    scale,
    stream = null,
    level = 0,
    sensitivity = 3.1,
    threshold = 0.015,
    attack = 0.325,
    release = 0.86,
    idle = 0.23,
    breatheDuration = 5.2,
    organic = 0.25,
    processing = false,
    processingDuration = 1.1,
    processingLevel = 0.55,
    colorVariant = 'colorful',
    colors: customColors,
    theme = 'dark',
    active = true,
    paused = false,
    borderRadius = 18,
    strength = 1,
    ariaLabel,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const uid = useId().replace(/:/g, '')
  const rootRef = useRef<HTMLDivElement | null>(null)
  const resolvedTheme = useAutoTheme(theme)
  const reducedMotion = usePrefersReducedMotion()
  const resolvedScale = scale ?? (type === 'pill' ? 0.45 : 1)

  const palette = useMemo(() => {
    const base = voicePalettes[colorVariant][resolvedTheme]
    return base.map((c, i) => customColors?.[i] ?? c)
  }, [colorVariant, resolvedTheme, customColors])

  const [frame, setFrame] = useState({ energy: idle, phase: 0, sweepX: 0.5 })
  const levelRef = useRef(level)
  levelRef.current = level
  const envRef = useRef(idle)

  useEffect(() => {
    if (!active || paused)
      return

    let analyser: AnalyserNode | null = null
    let audioCtx: AudioContext | null = null
    let freqData: Uint8Array | null = null
    if (stream && typeof AudioContext !== 'undefined') {
      try {
        audioCtx = new AudioContext()
        const src = audioCtx.createMediaStreamSource(stream)
        analyser = audioCtx.createAnalyser()
        analyser.fftSize = 256
        src.connect(analyser)
        freqData = new Uint8Array(analyser.frequencyBinCount)
      }
      catch {
        analyser = null
      }
    }

    if (reducedMotion) {
      const raw = typeof levelRef.current === 'function' ? levelRef.current() : levelRef.current
      setFrame({ energy: clampNumber(processing ? processingLevel : Math.max(idle, raw), 0, 1), phase: 0, sweepX: 0.5 })
      return () => {
        void audioCtx?.close()
      }
    }

    let rafId = 0
    let lastTs = performance.now()
    let clock = 0

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000))
      lastTs = now
      clock += dt

      let raw = typeof levelRef.current === 'function' ? levelRef.current() : levelRef.current
      if (analyser && freqData) {
        analyser.getByteFrequencyData(freqData as Uint8Array<ArrayBuffer>)
        let sum = 0
        for (let i = 0; i < freqData.length; i += 1)
          sum += freqData[i]!
        raw = clampNumber((sum / (freqData.length * 255)) * sensitivity, 0, 1)
      }
      if (raw < threshold)
        raw = 0

      const breathe = idle * (0.75 + 0.25 * Math.sin((clock / Math.max(0.5, breatheDuration)) * Math.PI * 2))
      const target = processing ? Math.max(processingLevel, raw) : Math.max(breathe, clampNumber(raw, 0, 1))
      const tau = target > envRef.current ? Math.max(0.02, attack) : Math.max(0.02, release)
      envRef.current += (target - envRef.current) * (1 - Math.exp(-dt / tau))

      const sweepT = processing ? 0.5 + 0.36 * Math.sin((clock / Math.max(0.3, processingDuration)) * Math.PI) : 0.5
      setFrame({ energy: envRef.current, phase: clock, sweepX: sweepT })
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(rafId)
      void audioCtx?.close()
    }
  }, [active, paused, stream, sensitivity, threshold, attack, release, idle, breatheDuration, processing, processingLevel, processingDuration, reducedMotion])

  const vbW = 320
  const vbH = Math.round(72 * resolvedScale)
  const waveD = buildWavePath(vbW, vbH, frame.energy, frame.phase, frame.sweepX, processing ? 0 : organic)
  const areaD = `${waveD} L ${vbW} ${vbH} L 0 ${vbH} Z`

  const rootStyle = {
    'borderRadius': `${borderRadius}px`,
    '--tx-voice-beam-strength': String(clampNumber(strength, 0, 1)),
    ...style,
  } as CSSProperties

  return (
    <div
      ref={mergeRefs(ref, rootRef)}
      className={cn(
        'tx-voice-beam',
        `tx-voice-beam--${type}`,
        `tx-voice-beam--${resolvedTheme}`,
        {
          'is-active': active,
          'is-paused': paused,
          'is-processing': processing,
        },
        className,
      )}
      data-active={active ? '' : undefined}
      data-paused={paused ? '' : undefined}
      data-processing={processing ? '' : undefined}
      data-variant={colorVariant}
      style={rootStyle}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
      {...rest}
    >
      <div className="tx-voice-beam__content">{children}</div>

      {active && (
        <div className="tx-voice-beam__layer" aria-hidden="true">
          <svg
            className="tx-voice-beam__svg"
            viewBox={`0 0 ${vbW} ${vbH}`}
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id={`tx-vb-grad-${uid}`} x1="0" y1="0" x2="1" y2="0">
                {palette.map((color, idx) => (
                  <stop key={idx} offset={`${Math.round((idx / Math.max(1, palette.length - 1)) * 100)}%`} stopColor={color} />
                ))}
              </linearGradient>
              <filter id={`tx-vb-blur-${uid}`} x="-20%" y="-40%" width="140%" height="180%">
                <feGaussianBlur stdDeviation={Math.max(2, 6 * resolvedScale)} />
              </filter>
            </defs>

            <path
              className="tx-voice-beam__bloom"
              d={areaD}
              fill={`url(#tx-vb-grad-${uid})`}
              fillOpacity={clampNumber(0.24 + frame.energy * 0.52, 0.12, 0.85)}
              filter={`url(#tx-vb-blur-${uid})`}
            />
            <path
              className="tx-voice-beam__ridge"
              d={waveD}
              fill="none"
              stroke={`url(#tx-vb-grad-${uid})`}
              strokeWidth={Math.max(1.5, 2.4 * resolvedScale)}
              strokeLinecap="round"
            />
          </svg>
        </div>
      )}
    </div>
  )
})

TxVoiceBeam.displayName = 'TxVoiceBeam'
