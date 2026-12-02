// Adapted from voice-ring (https://github.com/Jakubantalik/Libraries.dev), MIT License © 2026 Jakub Antalik.
import type { CSSProperties, HTMLAttributes, PointerEvent } from 'react'
import { forwardRef, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { clampNumber, useAutoTheme, usePrefersReducedMotion } from './shared'

export type VoiceRingTheme = 'auto' | 'dark' | 'light'
export type VoiceRingState = 'idle' | 'listening' | 'speaking' | 'processing'
export type VoiceRingType = 'ring' | 'mono'
export type VoiceRingEmotion = 'positive' | 'negative' | 'calm'
export type VoiceRingAccent = 'green' | 'red' | 'blue'

export interface VoiceRingRgb {
  r: number
  g: number
  b: number
}

export const VOICE_RING_EMOTION_COLORS: Record<VoiceRingEmotion, VoiceRingRgb> = {
  positive: { r: 92, g: 224, b: 150 },
  negative: { r: 255, g: 104, b: 104 },
  calm: { r: 104, g: 162, b: 255 },
}

export const VOICE_RING_ACCENT_COLORS: Record<VoiceRingAccent, VoiceRingRgb> = {
  green: VOICE_RING_EMOTION_COLORS.positive,
  red: VOICE_RING_EMOTION_COLORS.negative,
  blue: VOICE_RING_EMOTION_COLORS.calm,
}

export interface VoiceRingLabels {
  idle: string
  listening: string
  speaking: string
  processing: string
}

export const VOICE_RING_DEFAULT_LABELS: Readonly<VoiceRingLabels> = Object.freeze({
  idle: 'Waiting',
  listening: 'Listening',
  speaking: 'Speaking',
  processing: 'Thinking',
})

export interface TxVoiceRingProps extends HTMLAttributes<HTMLDivElement> {
  type?: VoiceRingType
  state?: VoiceRingState
  size?: number
  stream?: MediaStream | null
  analyser?: AnalyserNode | null
  level?: number | (() => number)
  sensitivity?: number
  threshold?: number
  attack?: number
  release?: number
  idle?: number
  emotion?: VoiceRingEmotion | null
  emotionColors?: Partial<Record<VoiceRingEmotion, VoiceRingRgb>>
  saturation?: number
  accent?: VoiceRingAccent | null
  gradientAngle?: number
  gradientSpin?: number
  direction?: number | (() => number)
  hoverBend?: boolean | number
  theme?: VoiceRingTheme
  speed?: number
  paused?: boolean
  color?: string
  ariaLabel?: string
  labels?: Partial<VoiceRingLabels>
  onLevel?: (level: number) => void
}

function buildOrganicRingPath(
  cx: number,
  cy: number,
  baseR: number,
  amp: number,
  phase: number,
  bendX: number,
  bendY: number,
  harmonics: number,
): string {
  const segments = 64
  const pts: Array<{ x: number, y: number }> = []
  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2
    const wave = Math.sin(angle * 3 + phase * 2.1) * 0.55
      + Math.cos(angle * 5 - phase * 1.6) * 0.3
      + Math.sin(angle * 7 + phase * 2.9) * 0.15
    const r = baseR + wave * amp * harmonics
    const bx = Math.cos(angle) * bendX * 6
    const by = Math.sin(angle) * bendY * 6
    pts.push({
      x: cx + Math.cos(angle) * r + bx * 0.35,
      y: cy + Math.sin(angle) * r + by * 0.35,
    })
  }
  return `${pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ')} Z`
}

export const TxVoiceRing = forwardRef<HTMLDivElement, TxVoiceRingProps>((
  {
    type = 'ring',
    state = 'idle',
    size = 120,
    stream = null,
    analyser: externalAnalyser = null,
    level = 0,
    sensitivity = 2.4,
    threshold = 0.015,
    attack = 0.18,
    release = 0.42,
    idle = 0.18,
    emotion = null,
    emotionColors,
    accent = null,
    gradientAngle = 35,
    gradientSpin = 28,
    hoverBend = true,
    theme = 'auto',
    speed = 1,
    paused = false,
    color,
    ariaLabel,
    labels,
    onLevel,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const uid = useId().replace(/:/g, '')
  const rootRef = useRef<HTMLDivElement | null>(null)
  const resolvedTheme = useAutoTheme(theme)
  const reducedMotion = usePrefersReducedMotion()
  const mergedLabels = useMemo(() => ({ ...VOICE_RING_DEFAULT_LABELS, ...labels }), [labels])

  const [bend, setBend] = useState({ x: 0, y: 0 })
  const [frame, setFrame] = useState({ energy: idle, phase: 0, spin: gradientAngle })

  const levelRef = useRef(level)
  levelRef.current = level
  const onLevelRef = useRef(onLevel)
  onLevelRef.current = onLevel
  const envRef = useRef(idle)

  useEffect(() => {
    if (paused)
      return

    let analyser = externalAnalyser
    let audioCtx: AudioContext | null = null
    if (!analyser && stream && typeof AudioContext !== 'undefined') {
      try {
        audioCtx = new AudioContext()
        const src = audioCtx.createMediaStreamSource(stream)
        analyser = audioCtx.createAnalyser()
        analyser.fftSize = 256
        src.connect(analyser)
      }
      catch {
        analyser = null
      }
    }
    const freqData = analyser ? new Uint8Array(analyser.frequencyBinCount) : null

    if (reducedMotion) {
      const raw = typeof levelRef.current === 'function' ? levelRef.current() : levelRef.current
      const clamped = clampNumber(Math.max(idle, raw), 0, 1)
      setFrame({ energy: clamped, phase: 0, spin: gradientAngle })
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
      const stateMul = state === 'speaking' ? 1.7 : state === 'processing' ? 1.45 : state === 'listening' ? 1.2 : 0.65
      clock += dt * speed * stateMul

      let raw = typeof levelRef.current === 'function' ? levelRef.current() : levelRef.current
      if (analyser && freqData) {
        analyser.getByteFrequencyData(freqData)
        let sum = 0
        for (let i = 0; i < freqData.length; i += 1)
          sum += freqData[i]!
        raw = clampNumber((sum / (freqData.length * 255)) * sensitivity, 0, 1)
      }
      if (raw < threshold)
        raw = 0

      const baseTarget = state === 'speaking'
        ? Math.max(0.45, raw)
        : state === 'listening'
          ? Math.max(0.28, raw)
          : state === 'processing'
            ? 0.38
            : Math.max(idle * (0.8 + 0.2 * Math.sin(clock * 1.4)), raw)

      const tau = baseTarget > envRef.current ? Math.max(0.02, attack) : Math.max(0.02, release)
      envRef.current += (baseTarget - envRef.current) * (1 - Math.exp(-dt / tau))
      onLevelRef.current?.(envRef.current)

      setFrame({
        energy: envRef.current,
        phase: clock,
        spin: gradientAngle + clock * gradientSpin,
      })
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(rafId)
      void audioCtx?.close()
    }
  }, [paused, stream, externalAnalyser, state, sensitivity, threshold, attack, release, idle, speed, gradientAngle, gradientSpin, reducedMotion])

  const primaryTint = useMemo(() => {
    if (color)
      return color
    if (emotion) {
      const rgb = emotionColors?.[emotion] ?? VOICE_RING_EMOTION_COLORS[emotion]
      return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`
    }
    if (accent) {
      const rgb = VOICE_RING_ACCENT_COLORS[accent]
      return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`
    }
    if (type === 'mono')
      return resolvedTheme === 'dark' ? 'var(--tx-text-color-primary, #e5eaf3)' : 'var(--tx-text-color-primary, #303133)'
    return 'var(--tx-color-primary, #409eff)'
  }, [color, emotion, emotionColors, accent, type, resolvedTheme])

  const secondaryTint = type === 'mono'
    ? 'var(--tx-text-color-secondary, #909399)'
    : 'var(--tx-chart-categorical-4, #8d58ee)'

  const tertiaryTint = type === 'mono'
    ? 'var(--tx-border-color, #dcdfe6)'
    : 'var(--tx-chart-categorical-5, #50c3b6)'

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!hoverBend || paused)
      return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0)
      return
    const weight = typeof hoverBend === 'number' ? hoverBend : 1
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2 * weight
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2 * weight
    setBend({ x: clampNumber(nx, -1.5, 1.5), y: clampNumber(ny, -1.5, 1.5) })
  }

  const vb = 120
  const cx = vb / 2
  const cy = vb / 2
  const baseR = 40
  const amp = 2 + frame.energy * 9
  const harmonics = state === 'speaking' ? 1.25 : state === 'listening' ? 0.95 : state === 'processing' ? 0.65 : 0.45

  const outerPath = buildOrganicRingPath(cx, cy, baseR, amp, frame.phase, bend.x, bend.y, harmonics)
  const innerPath = buildOrganicRingPath(cx, cy, baseR - 5.5, amp * 0.72, -frame.phase * 1.15, bend.x * 0.7, bend.y * 0.7, harmonics)

  const rootStyle: CSSProperties = {
    width: `${size}px`,
    height: `${size}px`,
    ...style,
  }

  const accessibleLabel = ariaLabel ?? mergedLabels[state]

  return (
    <div
      ref={mergeRefs(ref, rootRef)}
      className={cn(
        'tx-voice-ring',
        `tx-voice-ring--${type}`,
        `tx-voice-ring--${state}`,
        `tx-voice-ring--${resolvedTheme}`,
        { 'is-paused': paused },
        className,
      )}
      data-state={state}
      data-type={type}
      style={rootStyle}
      role="img"
      aria-label={accessibleLabel}
      onPointerMove={handlePointerMove}
      onPointerLeave={() => setBend({ x: 0, y: 0 })}
      {...rest}
    >
      <svg className="tx-voice-ring__svg" viewBox={`0 0 ${vb} ${vb}`} aria-hidden="true">
        <defs>
          <linearGradient id={`tx-vr-g-${uid}`} gradientTransform={`rotate(${Math.round(frame.spin)} 0.5 0.5)`}>
            <stop offset="0%" stopColor={primaryTint} />
            <stop offset="55%" stopColor={secondaryTint} />
            <stop offset="100%" stopColor={tertiaryTint} />
          </linearGradient>
          <filter id={`tx-vr-glow-${uid}`} x="-35%" y="-35%" width="170%" height="170%">
            <feGaussianBlur stdDeviation="4.5" />
          </filter>
        </defs>

        {type === 'ring' && (
          <path
            className="tx-voice-ring__halo"
            d={outerPath}
            fill="none"
            stroke={`url(#tx-vr-g-${uid})`}
            strokeWidth={7 + frame.energy * 4}
            strokeOpacity={0.28 + frame.energy * 0.25}
            filter={`url(#tx-vr-glow-${uid})`}
          />
        )}

        <path
          className="tx-voice-ring__outer"
          d={outerPath}
          fill="none"
          stroke={`url(#tx-vr-g-${uid})`}
          strokeWidth={type === 'mono' ? 3.2 : 3.6}
          strokeDasharray={state === 'processing' ? '18 10' : undefined}
          strokeLinecap="round"
        />

        <path
          className="tx-voice-ring__inner"
          d={innerPath}
          fill="none"
          stroke={`url(#tx-vr-g-${uid})`}
          strokeWidth={type === 'mono' ? 1.8 : 2}
          strokeOpacity={0.55}
        />

        <circle
          className="tx-voice-ring__core"
          cx={cx + bend.x * 2}
          cy={cy + bend.y * 2}
          r={14 + frame.energy * 6}
          fill={`url(#tx-vr-g-${uid})`}
          fillOpacity={type === 'mono' ? 0.08 : 0.14 + frame.energy * 0.14}
        />
      </svg>
    </div>
  )
})

TxVoiceRing.displayName = 'TxVoiceRing'
