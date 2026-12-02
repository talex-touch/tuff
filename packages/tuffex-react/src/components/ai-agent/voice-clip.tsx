import type { CSSProperties, HTMLAttributes, KeyboardEvent, PointerEvent } from 'react'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'

// ============================================================================
// Geometry & clock helpers
// ============================================================================

export const CLIP_MIN_WIDTH = 140
export const CLIP_MAX_WIDTH = 300
export const CLIP_FULL_WIDTH_MS = 60_000
export const BAR_WIDTH = 3
export const BAR_GAP = 2
export const CLIP_CHROME_WIDTH = 90
export const MIN_BARS = 4

export function clipWidthFor(durationMs: number | undefined): number {
  if (!(typeof durationMs === 'number' && durationMs > 0))
    return CLIP_MIN_WIDTH
  const share = Math.sqrt(Math.min(durationMs, CLIP_FULL_WIDTH_MS) / CLIP_FULL_WIDTH_MS)
  return Math.round(CLIP_MIN_WIDTH + (CLIP_MAX_WIDTH - CLIP_MIN_WIDTH) * share)
}

export function barCountFor(waveWidth: number): number {
  if (!(waveWidth > 0))
    return MIN_BARS
  return Math.max(MIN_BARS, Math.floor((waveWidth + BAR_GAP) / (BAR_WIDTH + BAR_GAP)))
}

export function wholeSeconds(seconds: number): number {
  if (!(Number.isFinite(seconds) && seconds > 0))
    return 0
  return Math.max(1, Math.round(seconds))
}

export function remainingSeconds(total: number, position: number): number {
  const played = Number.isFinite(position) && position > 0 ? Math.floor(position + 1e-6) : 0
  return Math.max(0, wholeSeconds(total) - played)
}

export function formatClipTime(seconds: number): string {
  const whole = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const rest = String(whole % 60).padStart(2, '0')
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}`
    : `${minutes}:${rest}`
}

// ============================================================================
// Waveform peaks & LRU cache
// ============================================================================

export const PEAK_BUCKETS = 96
export const PEAK_CACHE_SIZE = 24
const DECODE_SAMPLE_RATE = 8000
const LOCAL_SOURCE = /^(?:blob|data|tfile|file):/i

const peakCache = new Map<string, Promise<number[] | null>>()

type OfflineContextConstructor = new (channels: number, length: number, sampleRate: number) => {
  decodeAudioData: (data: ArrayBuffer) => Promise<AudioBuffer>
}

function offlineContext(): OfflineContextConstructor | undefined {
  const scope = globalThis as unknown as {
    OfflineAudioContext?: OfflineContextConstructor
    webkitOfflineAudioContext?: OfflineContextConstructor
  }
  return scope.OfflineAudioContext ?? scope.webkitOfflineAudioContext
}

export function computePeaks(samples: Float32Array, buckets = PEAK_BUCKETS): number[] {
  const count = Math.max(1, Math.floor(buckets))
  if (samples.length === 0)
    return Array.from({ length: count }, () => 0)

  const energy: number[] = []
  for (let bucket = 0; bucket < count; bucket++) {
    const start = Math.floor((bucket * samples.length) / count)
    const end = Math.max(start + 1, Math.floor(((bucket + 1) * samples.length) / count))
    let sum = 0
    for (let index = start; index < end && index < samples.length; index++) {
      const sample = samples[index] ?? 0
      sum += sample * sample
    }
    energy.push(Math.sqrt(sum / (end - start)))
  }

  const sorted = [...energy].sort((a, b) => a - b)
  const loudest = sorted[sorted.length - 1] ?? 0
  const floor = sorted[Math.floor((sorted.length - 1) * 0.1)] ?? 0
  if (!(loudest > floor))
    return energy.map(() => 0)
  return energy.map(value => Math.min(1, Math.max(0, (value - floor) / (loudest - floor))))
}

export function resamplePeaks(peaks: readonly number[], bars: number): number[] {
  const count = Math.max(0, Math.floor(bars))
  if (count === 0)
    return []
  if (peaks.length === 0)
    return Array.from({ length: count }, () => 0)

  const out: number[] = []
  for (let bar = 0; bar < count; bar++) {
    const start = Math.floor((bar * peaks.length) / count)
    const end = Math.max(start + 1, Math.floor(((bar + 1) * peaks.length) / count))
    let sum = 0
    let taken = 0
    for (let index = start; index < end && index < peaks.length; index++) {
      const value = peaks[index] ?? 0
      sum += Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
      taken += 1
    }
    out.push(taken > 0 ? sum / taken : 0)
  }
  return out
}

export function fillPeaks(bars: readonly number[]): number[] {
  const tallest = Math.max(0, ...bars)
  return tallest > 0 ? bars.map(value => value / tallest) : bars.map(() => 0)
}

export function canDecodeSource(src: string): boolean {
  return LOCAL_SOURCE.test(src)
}

async function decodePeaks(src: string): Promise<number[] | null> {
  const Context = offlineContext()
  if (!Context || typeof fetch !== 'function' || !canDecodeSource(src))
    return null
  try {
    // Reads a local recording (LOCAL_SOURCE) already owned by the audio element.
    const response = await fetch(src)
    if (!response.ok)
      return null
    const data = await response.arrayBuffer()
    const audio = await new Context(1, 1, DECODE_SAMPLE_RATE).decodeAudioData(data)
    return computePeaks(audio.getChannelData(0))
  }
  catch {
    return null
  }
}

export function loadPeaks(src: string): Promise<number[] | null> {
  const cached = peakCache.get(src)
  if (cached) {
    peakCache.delete(src)
    peakCache.set(src, cached)
    return cached
  }
  const pending = decodePeaks(src)
  peakCache.set(src, pending)
  while (peakCache.size > PEAK_CACHE_SIZE) {
    const oldest = peakCache.keys().next().value
    if (oldest === undefined)
      break
    peakCache.delete(oldest)
  }
  return pending
}

export function clearPeakCache(): void {
  peakCache.clear()
}

// ============================================================================
// Single active playback coordinator
// ============================================================================

export interface PlaybackOwner {
  pause: () => void
}

let activePlaybackOwner: PlaybackOwner | null = null

export function claimPlayback(owner: PlaybackOwner): void {
  if (activePlaybackOwner === owner)
    return
  const previous = activePlaybackOwner
  activePlaybackOwner = owner
  previous?.pause()
}

export function releasePlayback(owner: PlaybackOwner): void {
  if (activePlaybackOwner === owner)
    activePlaybackOwner = null
}

export function currentPlaybackOwner(): PlaybackOwner | null {
  return activePlaybackOwner
}

// ============================================================================
// TxVoiceClip component
// ============================================================================

export interface VoiceClipExpose {
  play: () => Promise<void>
  pause: () => void
  toggle: () => void
}

export type TxVoiceClipHandle = VoiceClipExpose

export interface TxVoiceClipProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onPlay' | 'onPause' | 'onEnded' | 'onError'> {
  src?: string
  durationMs?: number
  peaks?: readonly number[]
  disabled?: boolean
  playLabel?: string
  pauseLabel?: string
  seekLabel?: string
  unavailableLabel?: string
  onPlay?: () => void
  onPause?: () => void
  onEnded?: () => void
  onError?: (error: unknown) => void
}

export type VoiceClipProps = TxVoiceClipProps

const tenths = (seconds: number) => Math.round(seconds * 10) / 10

function safePauseAudio(audio: HTMLAudioElement | null): void {
  if (!audio || audio.paused)
    return
  try {
    audio.pause()
  }
  catch {
    // Environments such as jsdom do not implement HTMLMediaElement.prototype.pause.
  }
}

export const TxVoiceClip = forwardRef<TxVoiceClipHandle, TxVoiceClipProps>((
  {
    src = '',
    durationMs,
    peaks,
    disabled = false,
    playLabel = 'Play voice message',
    pauseLabel = 'Pause voice message',
    seekLabel = 'Playback position',
    unavailableLabel = 'Recording unavailable',
    onPlay,
    onPause,
    onEnded,
    onError,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const waveRef = useRef<HTMLDivElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const [playing, setPlaying] = useState(false)
  const [mediaFailed, setMediaFailed] = useState(false)
  const [mediaDuration, setMediaDuration] = useState<number | null>(null)
  const [position, setPosition] = useState(0)
  const [decodedPeaks, setDecodedPeaks] = useState<number[] | null>(null)
  const [waveWidth, setWaveWidth] = useState(0)

  const playingRef = useRef(playing)
  playingRef.current = playing
  const positionRef = useRef(position)
  positionRef.current = position

  const unavailable = !src || mediaFailed
  const inert = unavailable || disabled

  const knownDurationMs = typeof durationMs === 'number' && durationMs > 0 ? durationMs : undefined
  const durationSeconds = mediaDuration !== null
    ? mediaDuration
    : knownDurationMs !== undefined
      ? knownDurationMs / 1000
      : 0
  const durationSecondsRef = useRef(durationSeconds)
  durationSecondsRef.current = durationSeconds

  const width = clipWidthFor(knownDurationMs ?? (mediaDuration !== null ? mediaDuration * 1000 : undefined))
  const barCount = barCountFor(waveWidth > 0 ? waveWidth : width - CLIP_CHROME_WIDTH)
  const sourcePeaks = peaks ?? decodedPeaks

  const bars = useMemo(() => {
    if (peaks)
      return resamplePeaks(peaks, barCount)
    if (decodedPeaks)
      return fillPeaks(resamplePeaks(decodedPeaks, barCount))
    return Array.from({ length: barCount }, () => 0)
  }, [peaks, decodedPeaks, barCount])

  const started = playing || position > 0
  const timeText = durationSeconds > 0
    ? formatClipTime(started ? remainingSeconds(durationSeconds, position) : wholeSeconds(durationSeconds))
    : ''
  const valueText = `${formatClipTime(position)} / ${formatClipTime(wholeSeconds(durationSeconds))}`

  const ownerRef = useRef<PlaybackOwner>({ pause: () => safePauseAudio(audioRef.current) })
  const frameRef = useRef(0)

  const writeProgress = useCallback((ratio: number) => {
    const value = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0
    rootRef.current?.style.setProperty('--tx-voice-clip-progress', String(value))
  }, [])

  const syncPosition = useCallback((force: boolean) => {
    const element = audioRef.current
    if (!element)
      return
    const total = durationSecondsRef.current
    const now = Number.isFinite(element.currentTime) ? element.currentTime : 0
    writeProgress(total > 0 ? now / total : 0)
    if (force || Math.floor(now) !== Math.floor(positionRef.current))
      setPosition(now)
  }, [writeProgress])

  const stopTicker = useCallback(() => {
    if (frameRef.current && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(frameRef.current)
    frameRef.current = 0
  }, [])

  const startTicker = useCallback(() => {
    if (frameRef.current || typeof requestAnimationFrame !== 'function')
      return
    const tick = () => {
      syncPosition(false)
      frameRef.current = requestAnimationFrame(tick)
    }
    frameRef.current = requestAnimationFrame(tick)
  }, [syncPosition])

  const resetPlayback = useCallback(() => {
    stopTicker()
    setPlaying(false)
    releasePlayback(ownerRef.current)
    setPosition(0)
    writeProgress(0)
  }, [stopTicker, writeProgress])

  const play = useCallback(async () => {
    const element = audioRef.current
    if (!element || inert)
      return
    const total = durationSecondsRef.current
    if (element.ended || (total > 0 && element.currentTime >= total - 0.05)) {
      try {
        element.currentTime = 0
      }
      catch {
        // Ignore non-seekable state before metadata loads.
      }
    }
    try {
      await element.play()
    }
    catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError')
        return
      onError?.(error)
    }
  }, [inert, onError])

  const pause = useCallback(() => {
    safePauseAudio(audioRef.current)
  }, [])

  const toggle = useCallback(() => {
    if (playingRef.current)
      pause()
    else
      void play()
  }, [pause, play])

  useImperativeHandle(ref, () => ({ play, pause, toggle }), [play, pause, toggle])

  const seekTo = useCallback((seconds: number) => {
    const element = audioRef.current
    const total = durationSecondsRef.current
    if (!element || inert || !(total > 0))
      return
    const target = Math.min(Math.max(seconds, 0), total)
    try {
      element.currentTime = target
    }
    catch {
      return
    }
    setPosition(target)
    writeProgress(target / total)
  }, [inert, writeProgress])

  const ratioAt = useCallback((clientX: number) => {
    const rect = waveRef.current?.getBoundingClientRect()
    if (!rect || !(rect.width > 0))
      return 0
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
  }, [])

  const draggingRef = useRef(false)

  const onWavePointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (inert || event.button !== 0)
      return
    draggingRef.current = true
    event.preventDefault()
    waveRef.current?.focus({ preventScroll: true })
    waveRef.current?.setPointerCapture?.(event.pointerId)
    seekTo(ratioAt(event.clientX) * durationSecondsRef.current)
  }, [inert, ratioAt, seekTo])

  const onWavePointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (draggingRef.current)
      seekTo(ratioAt(event.clientX) * durationSecondsRef.current)
  }, [ratioAt, seekTo])

  const onWavePointerEnd = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current)
      return
    draggingRef.current = false
    if (waveRef.current?.hasPointerCapture?.(event.pointerId))
      waveRef.current.releasePointerCapture(event.pointerId)
  }, [])

  const onWaveKeydown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const total = durationSecondsRef.current
    if (inert || !(total > 0))
      return
    const current = audioRef.current?.currentTime ?? positionRef.current
    const page = Math.max(1, total / 10)
    let next: number
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = current + 1
        break
      case 'ArrowLeft':
      case 'ArrowDown':
        next = current - 1
        break
      case 'PageUp':
        next = current + page
        break
      case 'PageDown':
        next = current - page
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = total
        break
      default:
        return
    }
    event.preventDefault()
    seekTo(next)
  }, [inert, seekTo])

  // Reset state on src change
  useEffect(() => {
    setMediaFailed(false)
    setMediaDuration(null)
    resetPlayback()
  }, [src, resetPlayback])

  // Decode local peaks when peaks prop is absent
  useEffect(() => {
    let cancelled = false
    setDecodedPeaks(null)
    if (peaks || !src)
      return
    void loadPeaks(src).then((result) => {
      if (!cancelled)
        setDecodedPeaks(result)
    })
    return () => {
      cancelled = true
    }
  }, [src, peaks])

  // Pause when disabled
  useEffect(() => {
    if (disabled)
      pause()
  }, [disabled, pause])

  // Observe waveform width
  useEffect(() => {
    const el = waveRef.current
    if (!el || typeof ResizeObserver === 'undefined')
      return
    const observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect
      if (box)
        setWaveWidth(box.width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [unavailable])

  // Initial progress + unmount cleanup
  useEffect(() => {
    writeProgress(0)
    const audio = audioRef.current
    const owner = ownerRef.current
    return () => {
      stopTicker()
      releasePlayback(owner)
      safePauseAudio(audio)
    }
  }, [writeProgress, stopTicker])

  const rootStyle: CSSProperties = {
    ...(unavailable ? { minWidth: `${width}px` } : { width: `${width}px` }),
    ...style,
  }

  return (
    <div
      ref={rootRef}
      className={cn(
        'tx-voice-clip',
        {
          'is-playing': playing,
          'is-unavailable': unavailable,
          'is-disabled': disabled,
          'is-flat': !sourcePeaks,
        },
        className,
      )}
      style={rootStyle}
      {...rest}
    >
      <button
        type="button"
        className="tx-voice-clip__toggle"
        aria-label={playing ? pauseLabel : playLabel}
        disabled={inert}
        onClick={toggle}
      >
        {playing
          ? (
              <svg className="tx-voice-clip__glyph" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="4" y="3" width="2.75" height="10" rx="1" />
                <rect x="9.25" y="3" width="2.75" height="10" rx="1" />
              </svg>
            )
          : (
              <svg className="tx-voice-clip__glyph" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5.25 3.47v9.06a.9.9 0 0 0 1.37.77l7.18-4.53a.9.9 0 0 0 0-1.54L6.62 2.7a.9.9 0 0 0-1.37.77Z" />
              </svg>
            )}
      </button>

      {unavailable
        ? <span className="tx-voice-clip__note">{unavailableLabel}</span>
        : (
            <div
              ref={waveRef}
              className="tx-voice-clip__wave"
              role="slider"
              tabIndex={inert ? -1 : 0}
              aria-label={seekLabel}
              aria-valuemin={0}
              aria-valuemax={tenths(durationSeconds)}
              aria-valuenow={tenths(position)}
              aria-valuetext={valueText}
              aria-disabled={inert || undefined}
              onPointerDown={onWavePointerDown}
              onPointerMove={onWavePointerMove}
              onPointerUp={onWavePointerEnd}
              onPointerCancel={onWavePointerEnd}
              onKeyDown={onWaveKeydown}
            >
              <span className="tx-voice-clip__bars" aria-hidden="true">
                {bars.map((level, index) => (
                  <span
                    key={index}
                    className="tx-voice-clip__bar"
                    style={{ '--tx-voice-clip-level': level } as CSSProperties}
                  />
                ))}
              </span>
              <span className="tx-voice-clip__bars tx-voice-clip__bars--played" aria-hidden="true">
                {bars.map((level, index) => (
                  <span
                    key={index}
                    className="tx-voice-clip__bar"
                    style={{ '--tx-voice-clip-level': level } as CSSProperties}
                  />
                ))}
              </span>
            </div>
          )}

      <span className="tx-voice-clip__time" aria-hidden="true">{timeText}</span>

      <audio
        ref={audioRef}
        className="tx-voice-clip__media"
        src={src || undefined}
        preload="metadata"
        hidden
        onLoadedMetadata={() => {
          const duration = audioRef.current?.duration
          setMediaDuration(typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null)
        }}
        onDurationChange={() => {
          const duration = audioRef.current?.duration
          setMediaDuration(typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null)
        }}
        onTimeUpdate={() => {
          if (playingRef.current)
            syncPosition(false)
        }}
        onPlay={() => {
          setPlaying(true)
          claimPlayback(ownerRef.current)
          startTicker()
          onPlay?.()
        }}
        onPause={() => {
          setPlaying(false)
          stopTicker()
          syncPosition(true)
          releasePlayback(ownerRef.current)
          onPause?.()
        }}
        onEnded={() => {
          const element = audioRef.current
          if (element) {
            try {
              element.currentTime = 0
            }
            catch {
              // Ignore
            }
          }
          resetPlayback()
          onEnded?.()
        }}
        onError={() => {
          setMediaFailed(true)
          resetPlayback()
          onError?.(audioRef.current?.error ?? new Error('TX_VOICE_CLIP_MEDIA_ERROR'))
        }}
      />
    </div>
  )
})

TxVoiceClip.displayName = 'TxVoiceClip'
