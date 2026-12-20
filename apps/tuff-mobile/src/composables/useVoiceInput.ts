import type { MessageVoiceClip } from '@/protocol/types'
import { hasWindow } from '@talex-touch/utils/env'
import { onBeforeUnmount, ref } from 'vue'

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

export function useVoiceInput() {
  const active = ref(false)
  const state = ref<'idle' | 'listening' | 'processing'>('idle')
  const transcript = ref('')
  const level = ref(0.18)
  const simulated = ref(false)
  const durationMs = ref(0)

  let recognition: SpeechRecognitionLike | null = null
  let levelTimer: ReturnType<typeof setInterval> | null = null
  let simTimer: ReturnType<typeof setTimeout> | null = null
  let startedAt = 0
  let peaks: number[] = []

  function clearTimers(): void {
    if (levelTimer) {
      clearInterval(levelTimer)
      levelTimer = null
    }
    if (simTimer) {
      clearTimeout(simTimer)
      simTimer = null
    }
  }

  function start(locale: string, sampleTranscript: string): void {
    cancel()
    active.value = true
    state.value = 'listening'
    transcript.value = ''
    simulated.value = false
    durationMs.value = 0
    startedAt = Date.now()
    peaks = []

    levelTimer = setInterval(() => {
      const elapsed = Date.now() - startedAt
      durationMs.value = elapsed
      const synthetic = 0.24 + Math.abs(Math.sin(elapsed / 210)) * 0.56 + (Math.random() * 0.14)
      level.value = Math.min(1, Number(synthetic.toFixed(2)))
      if (peaks.length < 36)
        peaks.push(level.value)
    }, 110)

    const SpeechCtor = hasWindow()
      ? ((window as unknown as { SpeechRecognition?: SpeechRecognitionCtor, webkitSpeechRecognition?: SpeechRecognitionCtor }).SpeechRecognition
        ?? (window as unknown as { webkitSpeechRecognition?: SpeechRecognitionCtor }).webkitSpeechRecognition)
      : undefined

    if (SpeechCtor) {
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
        rec.onerror = () => {
          activateSimulatedFallback(sampleTranscript)
        }
        rec.start()
        recognition = rec
        return
      }
      catch {
        // Fall through to simulated capture below.
      }
    }

    activateSimulatedFallback(sampleTranscript)
  }

  function activateSimulatedFallback(sampleTranscript: string): void {
    simulated.value = true
    const words = sampleTranscript.split('')
    let idx = 0
    const step = () => {
      if (!active.value)
        return
      idx = Math.min(words.length, idx + Math.max(2, Math.ceil(words.length / 12)))
      transcript.value = words.slice(0, idx).join('')
      if (idx < words.length)
        simTimer = setTimeout(step, 140)
    }
    simTimer = setTimeout(step, 260)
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
    const elapsed = Math.max(1200, Date.now() - startedAt)
    const clipPeaks = peaks.length >= 8
      ? peaks
      : [0.22, 0.45, 0.72, 0.58, 0.84, 0.66, 0.42, 0.76, 0.52, 0.34, 0.64, 0.38]

    active.value = false
    state.value = 'idle'
    level.value = 0.12

    if (!finalTranscript)
      return null

    return {
      transcript: finalTranscript,
      voiceClip: {
        durationMs: elapsed,
        peaks: clipPeaks,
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
    transcript.value = ''
    level.value = 0.12
    durationMs.value = 0
  }

  onBeforeUnmount(() => cancel())

  return {
    active,
    state,
    transcript,
    level,
    simulated,
    durationMs,
    start,
    finish,
    cancel,
  }
}
