import type { MessageVoiceClip } from '@/protocol/types'
import { hasNavigator, hasWindow } from '@talex-touch/utils/env'
import { onBeforeUnmount, ref } from 'vue'

export type VoiceInputError = 'unsupported' | 'permission-denied' | 'recognition-error' | null

interface SpeechRecognitionAlternativeLike {
  transcript: string
}

interface SpeechRecognitionResultLike {
  isFinal: boolean
  0?: SpeechRecognitionAlternativeLike
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>
}

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function resolveSpeechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  if (!hasWindow())
    return undefined
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return win.SpeechRecognition ?? win.webkitSpeechRecognition
}

export function isVoiceRecognitionSupported(): boolean {
  return Boolean(resolveSpeechRecognitionCtor())
}

export function useVoiceInput() {
  const active = ref(false)
  const state = ref<'idle' | 'listening' | 'processing' | 'error'>('idle')
  const transcript = ref('')
  const level = ref(0)
  const error = ref<VoiceInputError>(null)
  const durationMs = ref(0)

  let recognition: SpeechRecognitionLike | null = null
  let durationTimer: ReturnType<typeof setInterval> | null = null
  let meterRaf = 0
  let audioContext: AudioContext | null = null
  let mediaStream: MediaStream | null = null
  let startedAt = 0
  let peaks: number[] = []

  function stopAudioMeter(): void {
    if (meterRaf) {
      cancelAnimationFrame(meterRaf)
      meterRaf = 0
    }
    if (mediaStream) {
      for (const track of mediaStream.getTracks())
        track.stop()
      mediaStream = null
    }
    if (audioContext) {
      void audioContext.close().catch(() => {})
      audioContext = null
    }
  }

  function clearTimers(): void {
    if (durationTimer) {
      clearInterval(durationTimer)
      durationTimer = null
    }
    stopAudioMeter()
  }

  function startRealAudioMeter(): void {
    if (!hasWindow() || !hasNavigator() || !navigator.mediaDevices?.getUserMedia)
      return
    const AudioCtx = (window as unknown as { AudioContext?: typeof AudioContext, webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx)
      return

    void navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      .then((stream) => {
        if (!active.value || state.value !== 'listening') {
          for (const track of stream.getTracks())
            track.stop()
          return
        }
        mediaStream = stream
        const ctx = new AudioCtx()
        audioContext = ctx
        const source = ctx.createMediaStreamSource(stream)
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 256
        source.connect(analyser)
        const data = new Uint8Array(analyser.fftSize)
        let lastPeakAt = 0

        const sample = () => {
          if (!active.value || state.value !== 'listening' || !audioContext)
            return
          analyser.getByteTimeDomainData(data)
          let sumSq = 0
          for (let i = 0; i < data.length; i++) {
            const norm = (data[i]! - 128) / 128
            sumSq += norm * norm
          }
          const rms = Math.min(1, Math.sqrt(sumSq / data.length) * 2.6)
          const rounded = Number(rms.toFixed(2))
          level.value = rounded
          const now = Date.now()
          if (now - lastPeakAt >= 120 && peaks.length < 36) {
            peaks.push(rounded)
            lastPeakAt = now
          }
          meterRaf = requestAnimationFrame(sample)
        }
        meterRaf = requestAnimationFrame(sample)
      })
      .catch(() => {
        // Real mic amplitude meter is optional; SpeechRecognition continues without synthetic waveform.
      })
  }

  function start(locale: string): void {
    cancel()
    active.value = true
    transcript.value = ''
    error.value = null
    durationMs.value = 0
    level.value = 0
    startedAt = Date.now()
    peaks = []

    const SpeechCtor = resolveSpeechRecognitionCtor()
    if (!SpeechCtor) {
      state.value = 'error'
      error.value = 'unsupported'
      return
    }

    try {
      const rec = new SpeechCtor()
      rec.lang = locale
      rec.continuous = true
      rec.interimResults = true
      rec.onresult = (event) => {
        let combined = ''
        for (let i = 0; i < event.results.length; i++) {
          const text = event.results[i]?.[0]?.transcript ?? ''
          combined += text
        }
        transcript.value = combined.trim()
      }
      rec.onerror = (event) => {
        const code = event?.error ?? ''
        clearTimers()
        recognition = null
        level.value = 0
        state.value = 'error'
        if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
          error.value = 'permission-denied'
        }
        else {
          error.value = 'recognition-error'
        }
      }
      rec.onend = () => {
        if (state.value === 'listening') {
          clearTimers()
          level.value = 0
          state.value = 'idle'
        }
      }
      state.value = 'listening'
      durationTimer = setInterval(() => {
        durationMs.value = Date.now() - startedAt
      }, 150)
      rec.start()
      recognition = rec
      startRealAudioMeter()
    }
    catch {
      clearTimers()
      recognition = null
      state.value = 'error'
      error.value = 'recognition-error'
    }
  }

  function finish(): { transcript: string, voiceClip: MessageVoiceClip } | null {
    if (!active.value)
      return null
    state.value = 'processing'
    try {
      recognition?.stop()
    }
    catch {
      // Ignore stop error.
    }
    recognition = null
    clearTimers()

    const finalTranscript = transcript.value.trim()
    const elapsed = Math.max(0, Date.now() - startedAt)
    const recordedPeaks = [...peaks]

    active.value = false
    state.value = 'idle'
    error.value = null
    level.value = 0

    if (!finalTranscript)
      return null

    return {
      transcript: finalTranscript,
      voiceClip: {
        durationMs: elapsed,
        peaks: recordedPeaks,
        transcript: finalTranscript,
      },
    }
  }

  function cancel(): void {
    try {
      recognition?.abort()
    }
    catch {
      // Ignore abort error.
    }
    recognition = null
    clearTimers()
    active.value = false
    state.value = 'idle'
    error.value = null
    transcript.value = ''
    level.value = 0
    durationMs.value = 0
    peaks = []
  }

  onBeforeUnmount(() => cancel())

  return {
    active,
    state,
    transcript,
    level,
    error,
    durationMs,
    supported: isVoiceRecognitionSupported,
    start,
    finish,
    cancel,
  }
}
