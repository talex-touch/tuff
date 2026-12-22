import type { MessageVoiceClip } from '@/protocol/types'
import { hasNavigator, hasWindow } from '@talex-touch/utils/env'
import { onBeforeUnmount, ref } from 'vue'
import {
  isNativeSpeechRecognitionAvailable,
  startNativeSpeechRecognition,
} from '@/platform/native-bridge'

export type VoiceInputError = 'unsupported' | 'permission-denied' | 'recognition-error' | null

export interface RemoteAsrBridge {
  transcribeChunk: (input: { streamId: string, locale: string, pcmBase64: string }) => Promise<{ transcript?: string }>
  finish: (input: { streamId: string, locale: string }) => Promise<{ transcript?: string }>
}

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

export function isVoiceRecognitionSupported(hasRemoteAsr = false): boolean {
  return isNativeSpeechRecognitionAvailable() || Boolean(resolveSpeechRecognitionCtor()) || hasRemoteAsr
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(new Error('VOICE_CHUNK_ENCODE_FAILED'))
    reader.readAsDataURL(blob)
  })
}

/**
 * Dual-tier mobile voice & Push-to-Talk ASR engine (L091):
 * 1. Native Capacitor SpeechRecognition (`SFSpeechRecognizer` / Android `SpeechRecognizer`) for iOS WKWebView & Android.
 * 2. Browser `SpeechRecognition` when supported.
 * 3. Encrypted audio-chunk streaming to desktop `tuff-voice` / Nexus Qwen Realtime ASR via `remoteAsr`.
 * Also captures local playable audio clip URL so sent `TxVoiceClip` bubbles play back cleanly.
 */
export function useVoiceInput(options: { remoteAsr?: () => RemoteAsrBridge | null } = {}) {
  const active = ref(false)
  const state = ref<'idle' | 'listening' | 'processing' | 'error'>('idle')
  const transcript = ref('')
  const level = ref(0)
  const error = ref<VoiceInputError>(null)
  const durationMs = ref(0)
  const engineKind = ref<'native' | 'web' | 'remote_asr' | 'none'>('none')

  let recognition: SpeechRecognitionLike | null = null
  let nativeStop: (() => Promise<void>) | null = null
  let recorder: MediaRecorder | null = null
  let recordedChunks: Blob[] = []
  let activeStreamId = ''
  let activeLocale = 'zh-CN'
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
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop()
      }
      catch {
        // Ignore stop errors.
      }
    }
    recorder = null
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

  function startAudioCaptureAndMeter(remoteBridge: RemoteAsrBridge | null): void {
    if (!hasWindow() || !hasNavigator() || !navigator.mediaDevices?.getUserMedia)
      return
    const AudioCtx = (window as unknown as { AudioContext?: typeof AudioContext, webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext

    void navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      .then((stream) => {
        if (!active.value || state.value !== 'listening') {
          for (const track of stream.getTracks())
            track.stop()
          return
        }
        mediaStream = stream

        // Capture real audio for local playback (`MessageVoiceClip.src`) & remote ASR streaming.
        if (typeof MediaRecorder !== 'undefined') {
          try {
            const mr = new MediaRecorder(stream)
            recorder = mr
            mr.ondataavailable = (evt) => {
              if (!evt.data || evt.data.size === 0)
                return
              recordedChunks.push(evt.data)
              if (remoteBridge && activeStreamId) {
                void blobToBase64(evt.data)
                  .then(pcmBase64 => remoteBridge.transcribeChunk({
                    streamId: activeStreamId,
                    locale: activeLocale,
                    pcmBase64,
                  }))
                  .then((res) => {
                    if (res?.transcript && active.value)
                      transcript.value = res.transcript
                  })
                  .catch((error) => {
                    console.warn('[voice-input] remote ASR chunk transcription failed', error)
                  })
              }
            }
            mr.start(remoteBridge ? 400 : 1000)
          }
          catch {
            // Optional local recorder fallback.
          }
        }

        if (!AudioCtx)
          return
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
        if (engineKind.value === 'remote_asr') {
          clearTimers()
          state.value = 'error'
          error.value = 'permission-denied'
        }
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
    activeLocale = locale
    activeStreamId = `v_${startedAt.toString(36)}`
    peaks = []
    recordedChunks = []

    // 1. Prefer native iOS/Android Capacitor speech recognition (fixes iOS WKWebView unsupported error).
    if (isNativeSpeechRecognitionAvailable()) {
      engineKind.value = 'native'
      state.value = 'listening'
      durationTimer = setInterval(() => {
        durationMs.value = Date.now() - startedAt
      }, 150)
      void startNativeSpeechRecognition(locale, (partial) => {
        if (active.value)
          transcript.value = partial.trim()
      }).then((handle) => {
        if (!handle && active.value) {
          clearTimers()
          state.value = 'error'
          error.value = 'permission-denied'
          return
        }
        nativeStop = handle?.stop ?? null
      })
      startAudioCaptureAndMeter(null)
      return
    }

    // 2. Web SpeechRecognition API when supported.
    const SpeechCtor = resolveSpeechRecognitionCtor()
    if (SpeechCtor) {
      engineKind.value = 'web'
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
        startAudioCaptureAndMeter(null)
        return
      }
      catch {
        clearTimers()
        recognition = null
        state.value = 'error'
        error.value = 'recognition-error'
        return
      }
    }

    // 3. Remote desktop/Nexus streaming ASR fallback (when connected & MediaRecorder exists).
    const remoteBridge = options.remoteAsr?.() ?? null
    if (remoteBridge && hasNavigator() && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== 'undefined') {
      engineKind.value = 'remote_asr'
      state.value = 'listening'
      durationTimer = setInterval(() => {
        durationMs.value = Date.now() - startedAt
      }, 150)
      startAudioCaptureAndMeter(remoteBridge)
      return
    }

    engineKind.value = 'none'
    state.value = 'error'
    error.value = 'unsupported'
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
    if (nativeStop) {
      const stopFn = nativeStop
      nativeStop = null
      void stopFn()
    }
    if (engineKind.value === 'remote_asr') {
      const remoteBridge = options.remoteAsr?.() ?? null
      if (remoteBridge && activeStreamId) {
        void remoteBridge.finish({ streamId: activeStreamId, locale: activeLocale }).catch((error) => {
          console.warn('[voice-input] remote ASR finish failed', error)
        })
      }
    }
    clearTimers()

    const finalTranscript = transcript.value.trim()
    const elapsed = Math.max(0, Date.now() - startedAt)
    const recordedPeaks = [...peaks]
    let clipUrl: string | undefined
    if (recordedChunks.length > 0 && typeof URL.createObjectURL === 'function') {
      try {
        clipUrl = URL.createObjectURL(new Blob(recordedChunks, { type: recordedChunks[0]?.type || 'audio/webm' }))
      }
      catch {
        // Ignore blob creation failures in jsdom.
      }
    }
    recordedChunks = []

    active.value = false
    state.value = 'idle'
    error.value = null
    level.value = 0

    if (!finalTranscript)
      return null

    return {
      transcript: finalTranscript,
      voiceClip: {
        ...(clipUrl ? { src: clipUrl } : {}),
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
    if (nativeStop) {
      const stopFn = nativeStop
      nativeStop = null
      void stopFn()
    }
    clearTimers()
    active.value = false
    state.value = 'idle'
    error.value = null
    transcript.value = ''
    level.value = 0
    durationMs.value = 0
    peaks = []
    recordedChunks = []
  }

  onBeforeUnmount(() => cancel())

  return {
    active,
    state,
    transcript,
    level,
    error,
    durationMs,
    engineKind,
    supported: isVoiceRecognitionSupported,
    start,
    finish,
    cancel,
  }
}
