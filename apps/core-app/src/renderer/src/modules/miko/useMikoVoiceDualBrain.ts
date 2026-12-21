/**
 * L069: Miko Voice Dual-Brain Composable (ASR wake/PTT dictation + TTS spoken digest +
 * immediate barge-in cancellation + Miko pose telemetry synchronization).
 *
 * Security & privacy invariants (aligned with `voice-session-contracts.md`):
 * - Wake word (`['Miko', '米可']`) is strictly OPT-IN (`wakeEnabled: false` by default).
 * - Microphone permission check is fail-closed: denied/restricted permission never starts
 *   capture or allocates mic handles.
 * - Streaming ASR `partial` updates monotonically replace the live caption (never duplicate).
 * - Voice-originated transcripts routed to Lead Tuffer ALWAYS keep `requiresApprovalGate: true`
 *   so voice commands can never auto-approve high-risk write/execute tools.
 * - `bargeIn()` cancels active TTS playback synchronously (< 50ms) on Esc or new PTT.
 * - Disabled state holds 0 microphone streams, 0 wake listeners, and 0 active timers.
 */

import { getCurrentScope, onScopeDispose, readonly, ref } from 'vue'

export const MIKO_DEFAULT_WAKE_WORDS: readonly string[] = Object.freeze(['Miko', '米可'])

export type MikoVoiceMode = 'idle' | 'listening' | 'thinking' | 'speaking'

export type MicPermissionStatus = 'granted' | 'denied' | 'prompt' | 'restricted'

export interface VoiceAsrSessionHandle {
  stop(): Promise<string>
  abort(): Promise<void>
}

export interface MikoVoiceAsrAdapter {
  checkMicPermission(): Promise<MicPermissionStatus>
  startStream(callbacks: {
    onPartial: (text: string) => void
    onFinal: (text: string) => void
    onError: (code: string, message: string) => void
  }): Promise<VoiceAsrSessionHandle>
}

export interface MikoVoiceTtsAdapter {
  synthesize(
    text: string,
    signal: AbortSignal
  ): Promise<{ audioBytes: Uint8Array; cacheHit: boolean }>
  play(audioBytes: Uint8Array, signal: AbortSignal): Promise<void>
  stopImmediate(): void
}

export interface VoiceLeadDispatchPayload {
  transcript: string
  voiceOriginated: true
  requiresApprovalGate: true
  wakeWordMatched?: string
}

export interface UseMikoVoiceDualBrainOptions {
  asr: MikoVoiceAsrAdapter
  tts: MikoVoiceTtsAdapter
  onDispatchToLead?: (payload: VoiceLeadDispatchPayload) => Promise<void> | void
  onModeChanged?: (mode: MikoVoiceMode, caption: string) => void
  wakeWords?: readonly string[]
  ttsCacheMaxEntries?: number
  ttsCacheTtlMs?: number
  now?: () => number
}

interface TtsCacheEntry {
  audioBytes: Uint8Array
  cachedAt: number
}

/**
 * Splits a spoken digest into clean sentence chunks for responsive TTS synthesis.
 */
export function splitSpokenSentences(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return []
  const parts = normalized
    .split(/(?<=[。！？.!?])\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
  return parts.length > 0 ? parts : [normalized]
}

export function matchMikoWakeWord(
  transcript: string,
  wakeWords: readonly string[] = MIKO_DEFAULT_WAKE_WORDS
): { matched: boolean; wakeWord?: string; remainder: string } {
  const trimmed = transcript.trim()
  const lower = trimmed.toLowerCase()
  for (const word of wakeWords) {
    const lw = word.toLowerCase()
    if (lower.startsWith(lw)) {
      const remainder = trimmed
        .slice(word.length)
        .replace(/^[\s,，:：!！]+/, '')
        .trim()
      return { matched: true, wakeWord: word, remainder }
    }
  }
  return { matched: false, remainder: trimmed }
}

export function useMikoVoiceDualBrain(options: UseMikoVoiceDualBrainOptions) {
  const now = options.now ?? (() => Date.now())
  const wakeWords = options.wakeWords ?? MIKO_DEFAULT_WAKE_WORDS
  const ttsCacheTtlMs = options.ttsCacheTtlMs ?? 30 * 60 * 1000
  const ttsCacheMaxEntries = options.ttsCacheMaxEntries ?? 32

  const mode = ref<MikoVoiceMode>('idle')
  const liveCaption = ref('')
  const lastFinalTranscript = ref('')
  const lastError = ref<string | null>(null)
  const wakeEnabled = ref(false) // strictly opt-in!
  const ttsEnabled = ref(false)
  const micHandleCount = ref(0)
  const lastTtsCacheHit = ref(false)
  const lastBargeInMs = ref<number | null>(null)

  let activeAsrHandle: VoiceAsrSessionHandle | null = null
  let activeTtsAbort: AbortController | null = null
  const ttsCache = new Map<string, TtsCacheEntry>()

  function setMode(next: MikoVoiceMode, caption = liveCaption.value): void {
    mode.value = next
    liveCaption.value = caption
    options.onModeChanged?.(next, caption)
  }

  /**
   * Immediately aborts in-flight TTS playback (< 50ms) and resets speaking state.
   */
  function bargeIn(): number {
    const t0 = now()
    if (activeTtsAbort) {
      activeTtsAbort.abort()
      activeTtsAbort = null
    }
    options.tts.stopImmediate()
    if (mode.value === 'speaking') {
      setMode('idle', '')
    }
    const elapsed = Math.max(0, now() - t0)
    lastBargeInMs.value = elapsed
    return elapsed
  }

  async function enableWakeMode(): Promise<boolean> {
    const perm = await options.asr.checkMicPermission()
    if (perm !== 'granted') {
      wakeEnabled.value = false
      lastError.value = `MIC_PERMISSION_${perm.toUpperCase()}`
      return false
    }
    wakeEnabled.value = true
    lastError.value = null
    return true
  }

  function disableWakeMode(): void {
    wakeEnabled.value = false
  }

  /**
   * Starts Push-To-Talk dictation. Automatically barges in if Miko is currently speaking,
   * verifies microphone permission fail-closed, and streams monotonic partial replacements.
   */
  async function startPtt(): Promise<boolean> {
    if (mode.value === 'speaking') {
      bargeIn()
    }
    if (activeAsrHandle) return true

    const perm = await options.asr.checkMicPermission()
    if (perm !== 'granted') {
      lastError.value = `MIC_PERMISSION_${perm.toUpperCase()}`
      setMode('idle', '')
      return false
    }

    lastError.value = null
    setMode('listening', '')
    micHandleCount.value = 1

    try {
      activeAsrHandle = await options.asr.startStream({
        onPartial: (partialText) => {
          // Monotonic partial replacement (never append/duplicate partial text)
          liveCaption.value = partialText
          options.onModeChanged?.(mode.value, partialText)
        },
        onFinal: (finalText) => {
          lastFinalTranscript.value = finalText.trim()
          liveCaption.value = finalText.trim()
        },
        onError: (code, message) => {
          lastError.value = `${code}: ${message}`
          micHandleCount.value = 0
          activeAsrHandle = null
          setMode('idle', '')
        }
      })
      return true
    } catch (err) {
      micHandleCount.value = 0
      activeAsrHandle = null
      lastError.value = err instanceof Error ? err.message : String(err)
      setMode('idle', '')
      return false
    }
  }

  /**
   * Finalizes PTT capture and dispatches transcript to Lead Tuffer with mandatory approval gate.
   */
  async function stopPttAndDispatch(optionsArg?: {
    requireWakeWord?: boolean
  }): Promise<string | null> {
    const handle = activeAsrHandle
    if (!handle) return null
    activeAsrHandle = null
    micHandleCount.value = 0
    setMode('thinking', liveCaption.value)

    try {
      const finalized = (await handle.stop()).trim() || lastFinalTranscript.value.trim()
      if (!finalized) {
        setMode('idle', '')
        return null
      }

      let dispatchText = finalized
      let wakeWordMatched: string | undefined
      const wakeMatch = matchMikoWakeWord(finalized, wakeWords)
      if (optionsArg?.requireWakeWord) {
        if (!wakeEnabled.value || !wakeMatch.matched) {
          setMode('idle', '')
          return null
        }
        wakeWordMatched = wakeMatch.wakeWord
        dispatchText = wakeMatch.remainder
      } else if (wakeMatch.matched && wakeMatch.remainder) {
        wakeWordMatched = wakeMatch.wakeWord
        dispatchText = wakeMatch.remainder
      }

      if (!dispatchText) {
        setMode('idle', '')
        return null
      }

      lastFinalTranscript.value = dispatchText
      await options.onDispatchToLead?.({
        transcript: dispatchText,
        voiceOriginated: true,
        requiresApprovalGate: true,
        wakeWordMatched
      })
      setMode('idle', dispatchText)
      return dispatchText
    } catch (err) {
      lastError.value = err instanceof Error ? err.message : String(err)
      setMode('idle', '')
      return null
    }
  }

  async function cancelPtt(): Promise<void> {
    const handle = activeAsrHandle
    activeAsrHandle = null
    micHandleCount.value = 0
    if (handle) {
      await handle.abort().catch(() => undefined)
    }
    setMode('idle', '')
  }

  /**
   * Synthesizes and plays spoken digest sentence-by-sentence with 30-min LRU cache and
   * instant barge-in support.
   */
  async function speakDigest(text: string): Promise<{ playedSentences: number; aborted: boolean }> {
    if (!ttsEnabled.value) {
      return { playedSentences: 0, aborted: false }
    }
    const sentences = splitSpokenSentences(text)
    if (sentences.length === 0) {
      return { playedSentences: 0, aborted: false }
    }

    bargeIn()
    const controller = new AbortController()
    activeTtsAbort = controller
    let playedSentences = 0

    setMode('speaking', sentences[0]!)
    try {
      for (const sentence of sentences) {
        if (controller.signal.aborted) {
          return { playedSentences, aborted: true }
        }
        liveCaption.value = sentence
        options.onModeChanged?.('speaking', sentence)

        const cached = ttsCache.get(sentence)
        let audioBytes: Uint8Array
        if (cached && now() - cached.cachedAt < ttsCacheTtlMs) {
          audioBytes = cached.audioBytes
          lastTtsCacheHit.value = true
          // LRU touch
          ttsCache.delete(sentence)
          ttsCache.set(sentence, cached)
        } else {
          const synth = await options.tts.synthesize(sentence, controller.signal)
          if (controller.signal.aborted) {
            return { playedSentences, aborted: true }
          }
          audioBytes = synth.audioBytes
          lastTtsCacheHit.value = synth.cacheHit
          ttsCache.set(sentence, { audioBytes, cachedAt: now() })
          if (ttsCache.size > ttsCacheMaxEntries) {
            const oldestKey = ttsCache.keys().next().value
            if (oldestKey !== undefined) ttsCache.delete(oldestKey)
          }
        }

        await options.tts.play(audioBytes, controller.signal)
        if (controller.signal.aborted) {
          return { playedSentences, aborted: true }
        }
        playedSentences += 1
      }
      return { playedSentences, aborted: false }
    } catch {
      return { playedSentences, aborted: controller.signal.aborted }
    } finally {
      if (activeTtsAbort === controller) {
        activeTtsAbort = null
      }
      if (mode.value === 'speaking') {
        setMode('idle', '')
      }
    }
  }

  async function dispose(): Promise<void> {
    disableWakeMode()
    bargeIn()
    await cancelPtt()
    ttsCache.clear()
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      void dispose()
    })
  }

  return {
    mode: readonly(mode),
    liveCaption: readonly(liveCaption),
    lastFinalTranscript: readonly(lastFinalTranscript),
    lastError: readonly(lastError),
    wakeEnabled: readonly(wakeEnabled),
    ttsEnabled,
    micHandleCount: readonly(micHandleCount),
    lastTtsCacheHit: readonly(lastTtsCacheHit),
    lastBargeInMs: readonly(lastBargeInMs),
    wakeWords,
    enableWakeMode,
    disableWakeMode,
    startPtt,
    stopPttAndDispatch,
    cancelPtt,
    speakDigest,
    bargeIn,
    dispose
  }
}
