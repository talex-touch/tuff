import type { ChildProcess } from 'node:child_process'
import type { RawData } from 'ws'
import type {
  LocalAsrEngine,
  LocalAudioInput,
  LocalEngineAvailability,
  LocalTranscribeOptions,
  LocalTranscribeResult,
  ResolvedLocalModel,
  SherpaOnnxFamily,
} from './types'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, readFile } from 'node:fs/promises'
import net from 'node:net'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import WebSocket from 'ws'
import { discardWorkDirectory, executableCandidates, findExecutable, materializePcmInput, runLocalProcess, withDecodeLock } from './decode'
import { resolveInstalledRuntimeSync } from './engine-provisioning'
import { narrowLanguageTag } from './language'
import { resolveAuxiliaryPath } from './model-store'
import { LocalEngineError } from './types'
import { pcmDurationMs } from './wav'

/**
 * sherpa-onnx as a decode backend.
 *
 * Where whisper.cpp is one multilingual model with one flag set, sherpa-onnx is a runtime that
 * hosts several unrelated model families, each with its own recognizer constructor and its own
 * flags. The descriptor therefore names the family (`sherpa.family`) and Tuff builds the flag
 * set from it: handing SenseVoice weights to `--paraformer` would not fail politely, it would
 * construct the wrong recognizer.
 *
 * This is the fast tier of the dictation pipeline. SenseVoice is non-autoregressive, so it
 * decodes an utterance in one step and cannot loop on silence the way a token-by-token decoder
 * can; it also emits its own punctuation and inverse text normalisation. Measured on this
 * machine through this exact CLI: ~60 ms for 4.2 s of Mandarin, RTF 0.014, CER 0 against the
 * AISHELL-1 reference.
 */

const SHERPA_BINARY = 'sherpa-onnx-offline'
const SHERPA_WEBSOCKET_BINARY = 'sherpa-onnx-offline-websocket-server'
const DEFAULT_RESIDENT_IDLE_TTL_MS = 5 * 60 * 1000
const DEFAULT_RESIDENT_STARTUP_TIMEOUT_MS = 30_000
const MAX_RESIDENT_WORKERS = 2
const WS_CHUNK_BYTES = 1024 * 1024

/**
 * Languages the SenseVoice recognizer accepts.
 *
 * The descriptor's language tags are BCP-47-ish while the CLI takes its own closed set, so an
 * unrecognised tag is not passed through as-is: `auto` lets the model detect the language, which
 * is strictly better than a flag value the CLI would reject.
 */
const SENSE_VOICE_LANGUAGES: ReadonlySet<string> = new Set(['auto', 'zh', 'en', 'ko', 'ja', 'yue'])

/** Overrides for the executable, for a host that keeps it outside PATH. */
export interface SherpaOnnxEngineOptions {
  binaryPath?: string
  /** Explicit override for the resident `sherpa-onnx-offline-websocket-server` binary. */
  websocketBinaryPath?: string
  /** Set `false` to disable the persistent idle-evictable resident worker and force one-shot CLI spawns. */
  useResidentWorker?: boolean
  /** Idle TTL before an unused resident worker is evicted to reclaim ONNX weight memory (default 5 min). */
  idleTtlMs?: number
  /** Maximum time to wait for a resident worker to load ONNX weights and bind its loopback port. */
  startupTimeoutMs?: number
  threads?: number
  timeoutMs?: number
}

/**
 * Locate the resident `sherpa-onnx-offline-websocket-server` shipped alongside `sherpa-onnx-offline`.
 * Keeping ONNX weights warm in one resident process eliminates ~556 ms cold dyld/model loads per
 * utterance, temp WAV disk writes, and `spawn EBADF` failures during rapid dictation partials.
 */
export async function findSherpaWebsocketBinary(
  offlineBinaryPath?: string,
  explicit?: string,
): Promise<string | undefined> {
  const binaryName = process.platform === 'win32'
    ? `${SHERPA_WEBSOCKET_BINARY}.exe`
    : SHERPA_WEBSOCKET_BINARY

  const overrideCandidates = [explicit, process.env.TUFF_SHERPA_WS_BIN?.trim()].filter(
    (candidate): candidate is string => Boolean(candidate),
  )
  if (overrideCandidates.length > 0) {
    const override = await findExecutable(overrideCandidates)
    if (override)
      return override
  }

  if (offlineBinaryPath) {
    const sibling = join(dirname(offlineBinaryPath), binaryName)
    const foundSibling = await findExecutable([sibling])
    if (foundSibling)
      return foundSibling
  }

  const provisionedOffline = resolveInstalledRuntimeSync('sherpa-onnx', SHERPA_BINARY)
  if (provisionedOffline) {
    const sibling = join(dirname(provisionedOffline), binaryName)
    const foundSibling = await findExecutable([sibling])
    if (foundSibling)
      return foundSibling
  }

  return await findExecutable(executableCandidates(SHERPA_WEBSOCKET_BINARY))
}

/**
 * Locate a usable sherpa-onnx CLI.
 *
 * A resolver for the explicit override and the environment first, then the runtime Tuff itself
 * provisioned: sherpa-onnx has no Homebrew formula, so for most users the only copy that exists
 * is the digest-verified one in the engine store, and a model that was downloaded and installed
 * must not report a missing binary the user cannot install. `PATH` stays the last resort for a
 * host that has its own build.
 */
export async function findSherpaBinary(explicit?: string): Promise<string | undefined> {
  const overrideCandidates = [explicit, process.env.TUFF_SHERPA_BIN?.trim()].filter(
    (candidate): candidate is string => Boolean(candidate),
  )
  if (overrideCandidates.length > 0) {
    const override = await findExecutable(overrideCandidates)
    if (override)
      return override
  }

  const provisioned = resolveInstalledRuntimeSync('sherpa-onnx', SHERPA_BINARY)
  if (provisioned)
    return provisioned

  return await findExecutable(executableCandidates(SHERPA_BINARY))
}

/** Language to hand the recognizer, narrowed to the values it accepts. */
export function resolveSherpaLanguage(model: ResolvedLocalModel, options: LocalTranscribeOptions): string {
  const descriptor = model.descriptor
  const requested = options.language ?? descriptor.defaultLanguage ?? descriptor.languages[0] ?? 'auto'
  return narrowLanguageTag(requested, SENSE_VOICE_LANGUAGES)
}

/**
 * The flag that names a family's weights file.
 *
 * sherpa-onnx hosts several unrelated recognisers behind one binary, and each is selected by its
 * own option — there is no generic `--model`. A family missing from this table is a family this
 * build cannot construct, which is why `SHERPA_ONNX_FAMILIES` and this map must stay in step.
 */
const FAMILY_MODEL_FLAGS: Record<SherpaOnnxFamily, string> = {
  'sense-voice': '--sense-voice-model',
  'paraformer': '--paraformer',
  'zipformer-ctc': '--zipformer-ctc-model',
  'dolphin-ctc': '--dolphin-model',
}

/**
 * Argument vector for one decode. Kept separate so it can be asserted without spawning.
 *
 * Inverse text normalisation is driven by the descriptor's own `capabilities.itn` rather than a
 * caller preference: a bundle that declares the capability is a bundle whose text is meant to
 * arrive with digits in it, and the polish stage downstream is a rewrite, not the place the
 * difference between "十五" and "15" should be decided. Only the sense-voice CLI takes the switch;
 * the other families have no ITN to turn on and are not passed a flag they do not know.
 *
 * The language flag is a `sense-voice` option too: `--sense-voice-language` on a paraformer run is
 * an unknown option and the CLI exits 255 rather than ignoring it, so it is emitted only for the
 * family that declares it.
 */
export function buildSherpaArgs(
  model: ResolvedLocalModel,
  audioPath: string,
  options: LocalTranscribeOptions,
  language = resolveSherpaLanguage(model, options),
): string[] {
  const family = model.descriptor.sherpa?.family
  if (!family || !(family in FAMILY_MODEL_FLAGS)) {
    throw new LocalEngineError(
      'LOCAL_ENGINE_UNSUPPORTED_MODEL',
      `This build cannot drive the sherpa-onnx family ${String(family)}.`,
    )
  }

  // Every family below is a CTC-style recogniser over the same token table, so the tokenizer is
  // required rather than optional — a bundle without one is a bundle that cannot decode.
  const tokens = resolveAuxiliaryPath(model, 'tokenizer')
  if (!tokens) {
    throw new LocalEngineError(
      'LOCAL_ENGINE_MODEL_DESCRIPTOR_INVALID',
      `${model.descriptor.id} declares no tokenizer file, which ${family} requires.`,
    )
  }

  const threads = options.threads ?? Math.max(1, Math.min(8, availableParallelism() - 1))
  const args = [
    `${FAMILY_MODEL_FLAGS[family]}=${model.weightsPath}`,
    `--tokens=${tokens}`,
    `--num-threads=${threads}`,
    '--debug=0',
  ]
  if (family === 'sense-voice') {
    args.push(`--sense-voice-language=${language}`)
    if (model.descriptor.capabilities.itn === true)
      args.push('--sense-voice-use-itn=1')
  }
  args.push(audioPath)
  return args
}

/**
 * Argument vector for the persistent loopback `sherpa-onnx-offline-websocket-server` worker.
 */
export function buildSherpaWebsocketServerArgs(
  model: ResolvedLocalModel,
  port: number,
  options: LocalTranscribeOptions,
  language = resolveSherpaLanguage(model, options),
): string[] {
  const family = model.descriptor.sherpa?.family
  if (!family || !(family in FAMILY_MODEL_FLAGS)) {
    throw new LocalEngineError(
      'LOCAL_ENGINE_UNSUPPORTED_MODEL',
      `This build cannot drive the sherpa-onnx family ${String(family)}.`,
    )
  }

  const tokens = resolveAuxiliaryPath(model, 'tokenizer')
  if (!tokens) {
    throw new LocalEngineError(
      'LOCAL_ENGINE_MODEL_DESCRIPTOR_INVALID',
      `${model.descriptor.id} declares no tokenizer file, which ${family} requires.`,
    )
  }

  const threads = options.threads ?? Math.max(1, Math.min(8, availableParallelism() - 1))
  const logFile = process.platform === 'win32' ? 'NUL' : '/dev/null'
  const args = [
    `--port=${port}`,
    '--num-io-threads=1',
    '--num-work-threads=1',
    '--max-batch-size=2',
    `--log-file=${logFile}`,
    `${FAMILY_MODEL_FLAGS[family]}=${model.weightsPath}`,
    `--tokens=${tokens}`,
    `--num-threads=${threads}`,
    '--debug=0',
  ]
  if (family === 'sense-voice') {
    args.push(`--sense-voice-language=${language}`)
    if (model.descriptor.capabilities.itn === true)
      args.push('--sense-voice-use-itn=1')
  }
  return args
}

/**
 * Encodes 16-bit signed LE PCM into `sherpa-onnx-offline-websocket-server`'s binary wire format:
 * `[sampleRate: int32LE][float32ByteLength: int32LE][float32LE samples in [-1, 1]...]`.
 * Stereo PCM is downmixed to mono in-place without writing any temporary WAV file to disk.
 */
export function encodeSherpaOfflineWebsocketFrame(
  pcm: Uint8Array,
  sampleRate: number,
  channels: 1 | 2 = 1,
): Buffer {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new LocalEngineError('LOCAL_ENGINE_AUDIO_INVALID', 'PCM sample rate must be positive.')
  }
  const bytesPerFrame = channels * 2
  const sampleCount = Math.floor(pcm.byteLength / bytesPerFrame)
  const payloadBytes = sampleCount * 4
  const frame = Buffer.allocUnsafe(8 + payloadBytes)
  frame.writeInt32LE(Math.round(sampleRate), 0)
  frame.writeInt32LE(payloadBytes, 4)

  const view = new DataView(pcm.buffer, pcm.byteOffset, sampleCount * bytesPerFrame)
  if (channels === 1) {
    for (let i = 0; i < sampleCount; i += 1) {
      frame.writeFloatLE(view.getInt16(i * 2, true) / 32768, 8 + i * 4)
    }
  }
  else {
    for (let i = 0; i < sampleCount; i += 1) {
      const left = view.getInt16(i * 4, true)
      const right = view.getInt16(i * 4 + 2, true)
      frame.writeFloatLE(((left + right) * 0.5) / 32768, 8 + i * 4)
    }
  }
  return frame
}

/**
 * Extracts raw 16-bit PCM samples from a standard RIFF/WAVE file in memory so file uploads can
 * also stream directly over the resident WebSocket worker without spawning the CLI.
 * Returns `null` for non-PCM or unsupported bit depths so callers fall back to the CLI cleanly.
 */
export function extractPcmFromWav(
  wav: Uint8Array,
): { pcm: Uint8Array, sampleRate: number, channels: 1 | 2 } | null {
  if (wav.byteLength < 44)
    return null
  const buf = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength)
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE')
    return null

  let offset = 12
  let audioFormat = 0
  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let dataStart = -1
  let dataLength = 0

  while (offset + 8 <= buf.byteLength) {
    const chunkId = buf.toString('ascii', offset, offset + 4)
    const chunkSize = buf.readUInt32LE(offset + 4)
    const payloadOffset = offset + 8
    if (chunkId === 'fmt ' && chunkSize >= 16 && payloadOffset + 16 <= buf.byteLength) {
      audioFormat = buf.readUInt16LE(payloadOffset)
      channels = buf.readUInt16LE(payloadOffset + 2)
      sampleRate = buf.readUInt32LE(payloadOffset + 4)
      bitsPerSample = buf.readUInt16LE(payloadOffset + 14)
    }
    else if (chunkId === 'data') {
      dataStart = payloadOffset
      dataLength = Math.min(chunkSize, Math.max(0, buf.byteLength - payloadOffset))
      break
    }
    offset = payloadOffset + chunkSize + (chunkSize & 1)
  }

  if (
    audioFormat !== 1
    || (channels !== 1 && channels !== 2)
    || bitsPerSample !== 16
    || sampleRate <= 0
    || dataStart < 0
  ) {
    return null
  }

  return {
    pcm: wav.subarray(dataStart, dataStart + dataLength),
    sampleRate,
    channels,
  }
}

/**
 * Parses a transcript message returned by `sherpa-onnx-offline-websocket-server` (JSON object
 * with `text` + optional `lang`, or plain text on older server builds).
 */
export function parseSherpaWebsocketResponse(raw: string): { text: string, language?: string } {
  const trimmed = raw.trim()
  if (trimmed.startsWith('{')) {
    const parsed = pickTranscript(trimmed)
    if (parsed)
      return parsed
  }
  return { text: trimmed }
}

/** Shape of one result line, limited to what the runtime consumes. */
interface SherpaJsonResult {
  text?: unknown
  lang?: unknown
}

/** `<|zh|>` is the model's language token; the runtime speaks plain tags. */
function normalizeLanguageTag(value: unknown): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const tag = value.trim()
  if (!tag)
    return undefined
  const match = /^<\|(.+)\|>$/.exec(tag)
  return (match?.[1] ?? tag).toLowerCase()
}

/**
 * Pull the transcript out of the CLI's stdout.
 *
 * The CLI writes one JSON object per input file, delimited by the file's own path line and a
 * `----` separator, followed by a human-readable summary. Only the recognition line is JSON, so
 * the parse is anchored on that rather than on line positions, which the CLI's banner and
 * summary would otherwise shift.
 *
 * An object with an empty `text` is a valid silence result, not a missing one: SenseVoice is
 * non-autoregressive and reports nothing for nothing, which is exactly the behaviour dictation
 * wants. Returning `undefined` is therefore reserved for "no result line at all".
 */
export function pickTranscript(stdout: string): { text: string, language?: string } | undefined {
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{'))
      continue
    let payload: SherpaJsonResult
    try {
      payload = JSON.parse(trimmed) as SherpaJsonResult
    }
    catch {
      continue
    }
    if (typeof payload.text !== 'string')
      continue
    const language = normalizeLanguageTag(payload.lang)
    return {
      text: payload.text.trim(),
      ...(language ? { language } : {}),
    }
  }
  return undefined
}

function allocateLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr)
          return
        }
        if (port <= 0) {
          reject(new Error('Failed to allocate loopback port for sherpa-onnx worker'))
          return
        }
        resolve(port)
      })
    })
  })
}

function rawDataToUtf8(data: RawData): string {
  if (typeof data === 'string')
    return data
  if (Buffer.isBuffer(data))
    return data.toString('utf8')
  if (data instanceof ArrayBuffer)
    return Buffer.from(data).toString('utf8')
  if (Array.isArray(data))
    return Buffer.concat(data).toString('utf8')
  return Buffer.from(data as Uint8Array).toString('utf8')
}

function probeTcpPort(port: number, timeoutMs = 150): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    let done = false
    let timer: NodeJS.Timeout | null = null
    const finish = (ok: boolean): void => {
      if (done)
        return
      done = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      socket.destroy()
      resolve(ok)
    }
    timer = setTimeout(() => finish(false), timeoutMs)
    timer.unref?.()
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

class SherpaResidentWorker {
  readonly key: string
  private readonly serverBinary: string
  private readonly argsBuilder: (port: number) => string[]
  private readonly idleTtlMs: number
  private readonly startupTimeoutMs: number
  private readonly onDispose?: (worker: SherpaResidentWorker) => void
  private child: ChildProcess | null = null
  private port = 0
  private readyPromise: Promise<void> | null = null
  private disposed = false
  private inFlight = 0
  private idleTimer: NodeJS.Timeout | null = null
  private lastUsedAt = Date.now()

  constructor(params: {
    key: string
    serverBinary: string
    argsBuilder: (port: number) => string[]
    idleTtlMs: number
    startupTimeoutMs: number
    onDispose?: (worker: SherpaResidentWorker) => void
  }) {
    this.key = params.key
    this.serverBinary = params.serverBinary
    this.argsBuilder = params.argsBuilder
    this.idleTtlMs = params.idleTtlMs
    this.startupTimeoutMs = params.startupTimeoutMs
    this.onDispose = params.onDispose
  }

  get isAlive(): boolean {
    return !this.disposed && (this.child === null || this.child.exitCode === null)
  }

  get isIdle(): boolean {
    return this.inFlight === 0
  }

  get touchedAt(): number {
    return this.lastUsedAt
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private armIdleTimer(): void {
    this.clearIdleTimer()
    if (this.disposed || this.inFlight > 0 || this.idleTtlMs <= 0)
      return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.inFlight === 0) {
        this.dispose()
      }
    }, this.idleTtlMs)
    this.idleTimer.unref?.()
  }

  private ensureReady(): Promise<void> {
    if (this.disposed) {
      return Promise.reject(
        new LocalEngineError('LOCAL_ENGINE_RESIDENT_DISPOSED', 'Resident sherpa-onnx worker has been disposed.'),
      )
    }
    if (!this.readyPromise) {
      this.readyPromise = this.boot().catch((error) => {
        this.dispose()
        throw error
      })
    }
    return this.readyPromise
  }

  private async boot(): Promise<void> {
    const port = await allocateLoopbackPort()
    this.port = port
    const args = this.argsBuilder(port)

    await new Promise<void>((resolve, reject) => {
      let settled = false
      let stderrTail = ''
      let probeTimer: NodeJS.Timeout | null = null
      let startupTimer: NodeJS.Timeout | null = null

      const cleanupTimers = (): void => {
        if (probeTimer) {
          clearTimeout(probeTimer)
          probeTimer = null
        }
        if (startupTimer) {
          clearTimeout(startupTimer)
          startupTimer = null
        }
      }

      const finish = (error?: Error): void => {
        if (settled)
          return
        settled = true
        cleanupTimers()
        if (error)
          reject(error)
        else resolve()
      }

      const child = spawn(this.serverBinary, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      this.child = child

      const inspectBanner = (chunk: string): void => {
        stderrTail = (stderrTail + chunk).slice(-4_000)
        if (!settled && /Listening on:\s*\d+|Started!/i.test(chunk)) {
          finish()
        }
      }

      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', inspectBanner)
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', inspectBanner)

      child.once('error', (error) => {
        finish(
          new LocalEngineError(
            'LOCAL_ENGINE_SPAWN_FAILED',
            `Could not start ${SHERPA_WEBSOCKET_BINARY}: ${error.message}`,
            { cause: error },
          ),
        )
      })

      child.once('close', (code) => {
        this.onDispose?.(this)
        this.disposed = true
        this.clearIdleTimer()
        if (!settled) {
          finish(
            new LocalEngineError(
              'LOCAL_ENGINE_RESIDENT_START_FAILED',
              `${SHERPA_WEBSOCKET_BINARY} exited with code ${code} before ready. ${stderrTail.trim()}`.trim(),
            ),
          )
        }
      })

      startupTimer = setTimeout(() => {
        finish(
          new LocalEngineError(
            'LOCAL_ENGINE_RESIDENT_START_FAILED',
            `${SHERPA_WEBSOCKET_BINARY} did not become ready within ${this.startupTimeoutMs} ms.`,
            { retryable: true },
          ),
        )
      }, this.startupTimeoutMs)
      startupTimer.unref?.()

      // Loopback TCP readiness probe so servers that buffer or suppress banner logs still resolve quickly.
      const scheduleProbe = (): void => {
        if (settled || this.disposed)
          return
        probeTimer = setTimeout(() => {
          probeTimer = null
          void probeTcpPort(port).then((open) => {
            if (open)
              finish()
            else
              scheduleProbe()
          })
        }, 40)
        probeTimer.unref?.()
      }
      scheduleProbe()
    })
  }

  async decodePcm(
    pcm: Uint8Array,
    sampleRate: number,
    channels: 1 | 2,
    options: { timeoutMs: number, signal?: AbortSignal },
  ): Promise<{ text: string, language?: string }> {
    if (options.signal?.aborted) {
      throw new LocalEngineError('LOCAL_ENGINE_ABORTED', 'Local transcription was cancelled.')
    }

    this.lastUsedAt = Date.now()
    this.clearIdleTimer()
    this.inFlight += 1
    try {
      await awaitPromiseWithAbort(this.ensureReady(), options.signal)
      const frame = encodeSherpaOfflineWebsocketFrame(pcm, sampleRate, channels)
      return await this.sendFrame(frame, options.timeoutMs, options.signal)
    }
    finally {
      this.inFlight = Math.max(0, this.inFlight - 1)
      this.lastUsedAt = Date.now()
      this.armIdleTimer()
    }
  }

  private sendFrame(
    frame: Buffer,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ text: string, language?: string }> {
    return new Promise<{ text: string, language?: string }>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new LocalEngineError('LOCAL_ENGINE_ABORTED', 'Local transcription was cancelled.'))
        return
      }

      const ws = new WebSocket(`ws://127.0.0.1:${this.port}`)
      let settled = false
      let timer: NodeJS.Timeout | null = null
      let onAbort: (() => void) | null = null

      const finish = (
        result?: { text: string, language?: string },
        error?: Error,
      ): void => {
        if (settled)
          return
        settled = true
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        if (onAbort) {
          signal?.removeEventListener('abort', onAbort)
        }
        if (error) {
          try {
            ws.terminate()
          }
          catch {
            // ignore teardown error
          }
          reject(error)
        }
        else {
          try {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send('Done')
              ws.close(1000)
            }
          }
          catch {
            // ignore clean close error
          }
          resolve(result!)
        }
      }

      // Aborting one utterance terminates ONLY this WebSocket connection and leaves the warm
      // resident server + loaded ONNX weights intact for the next decode.
      onAbort = (): void => {
        finish(
          undefined,
          new LocalEngineError('LOCAL_ENGINE_ABORTED', 'Local transcription was cancelled.'),
        )
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      timer = setTimeout(() => {
        finish(
          undefined,
          new LocalEngineError(
            'LOCAL_ENGINE_TIMEOUT',
            `Local transcription exceeded ${timeoutMs} ms.`,
            { retryable: true },
          ),
        )
      }, timeoutMs)
      timer.unref?.()

      ws.once('open', () => {
        try {
          for (let offset = 0; offset < frame.byteLength; offset += WS_CHUNK_BYTES) {
            const end = Math.min(offset + WS_CHUNK_BYTES, frame.byteLength)
            ws.send(frame.subarray(offset, end))
          }
        }
        catch (error) {
          finish(
            undefined,
            new LocalEngineError(
              'LOCAL_ENGINE_DECODE_FAILED',
              `Failed to send audio to resident sherpa-onnx worker: ${error instanceof Error ? error.message : String(error)}`,
              { retryable: true, cause: error },
            ),
          )
        }
      })

      ws.once('message', (data) => {
        finish(parseSherpaWebsocketResponse(rawDataToUtf8(data)))
      })

      ws.once('error', (error) => {
        finish(
          undefined,
          new LocalEngineError(
            'LOCAL_ENGINE_DECODE_FAILED',
            `Resident sherpa-onnx worker socket error: ${error.message}`,
            { retryable: true, cause: error },
          ),
        )
      })

      ws.once('close', (code) => {
        if (!settled) {
          finish(
            undefined,
            new LocalEngineError(
              'LOCAL_ENGINE_DECODE_FAILED',
              `Resident sherpa-onnx worker closed connection before responding (code ${code}).`,
              { retryable: true },
            ),
          )
        }
      })
    })
  }

  dispose(): void {
    if (this.disposed)
      return
    this.disposed = true
    this.clearIdleTimer()
    this.onDispose?.(this)
    const child = this.child
    this.child = null
    if (child && child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM')
      }
      catch {
        // ignore kill race
      }
      const killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill('SIGKILL')
          }
          catch {
            // ignore kill race
          }
        }
      }, 2_000)
      killTimer.unref?.()
    }
  }
}

function awaitPromiseWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal)
    return promise
  if (signal.aborted) {
    return Promise.reject(
      new LocalEngineError('LOCAL_ENGINE_ABORTED', 'Local transcription was cancelled.'),
    )
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = (): void => {
      if (settled)
        return
      settled = true
      reject(new LocalEngineError('LOCAL_ENGINE_ABORTED', 'Local transcription was cancelled.'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      (value) => {
        if (settled)
          return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        if (settled)
          return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

const residentWorkers = new Map<string, SherpaResidentWorker>()
let processExitHookRegistered = false

function ensureProcessExitHook(): void {
  if (processExitHookRegistered)
    return
  processExitHookRegistered = true
  process.once('exit', () => {
    disposeSherpaOnnxWorkers()
  })
}

function acquireResidentWorker(params: {
  serverBinary: string
  model: ResolvedLocalModel
  options: LocalTranscribeOptions
  idleTtlMs: number
  startupTimeoutMs: number
}): SherpaResidentWorker {
  const family = params.model.descriptor.sherpa?.family
  const tokens = resolveAuxiliaryPath(params.model, 'tokenizer') ?? ''
  const language = resolveSherpaLanguage(params.model, params.options)
  const itn = params.model.descriptor.capabilities.itn === true ? '1' : '0'
  const threads = params.options.threads ?? Math.max(1, Math.min(8, availableParallelism() - 1))
  const key = [
    params.serverBinary,
    String(family ?? ''),
    params.model.weightsPath,
    tokens,
    language,
    itn,
    String(threads),
  ].join('|')

  const existing = residentWorkers.get(key)
  if (existing && existing.isAlive) {
    return existing
  }
  if (existing) {
    existing.dispose()
  }

  // Keep memory bounded when the user switches models by evicting the oldest idle worker.
  if (residentWorkers.size >= MAX_RESIDENT_WORKERS) {
    let oldestIdle: SherpaResidentWorker | undefined
    for (const candidate of residentWorkers.values()) {
      if (candidate.isIdle && (!oldestIdle || candidate.touchedAt < oldestIdle.touchedAt)) {
        oldestIdle = candidate
      }
    }
    oldestIdle?.dispose()
  }

  ensureProcessExitHook()
  const worker = new SherpaResidentWorker({
    key,
    serverBinary: params.serverBinary,
    argsBuilder: port => buildSherpaWebsocketServerArgs(params.model, port, params.options, language),
    idleTtlMs: params.idleTtlMs,
    startupTimeoutMs: params.startupTimeoutMs,
    onDispose: (instance) => {
      if (residentWorkers.get(instance.key) === instance) {
        residentWorkers.delete(instance.key)
      }
    },
  })
  residentWorkers.set(key, worker)
  return worker
}

/** Terminates all warm resident `sherpa-onnx` ASR workers immediately (for shutdown/tests). */
export function disposeSherpaOnnxWorkers(): void {
  for (const worker of Array.from(residentWorkers.values())) {
    worker.dispose()
  }
  residentWorkers.clear()
}

export class SherpaOnnxLocalEngine implements LocalAsrEngine {
  readonly id = 'sherpa-onnx' as const

  private readonly options: SherpaOnnxEngineOptions

  constructor(options: SherpaOnnxEngineOptions = {}) {
    this.options = options
  }

  /**
   * Engine-level thread and deadline settings are defaults for a caller that supplies neither.
   *
   * They live on the instance because a host configures its engine once, and they are folded in
   * here rather than at construction so a per-call value still wins.
   */
  private effectiveOptions(options: LocalTranscribeOptions): LocalTranscribeOptions {
    return {
      ...options,
      ...(options.threads === undefined && this.options.threads !== undefined ? { threads: this.options.threads } : {}),
      ...(options.timeoutMs === undefined && this.options.timeoutMs !== undefined ? { timeoutMs: this.options.timeoutMs } : {}),
    }
  }

  async checkAvailability(model: ResolvedLocalModel, binaryPath?: string): Promise<LocalEngineAvailability> {
    const binary = await findSherpaBinary(binaryPath ?? this.options.binaryPath)
    if (!binary) {
      return {
        available: false,
        reason: {
          code: 'LOCAL_ENGINE_BINARY_MISSING',
          message: 'sherpa-onnx-offline was not found. Install sherpa-onnx or set TUFF_SHERPA_BIN.',
        },
      }
    }

    // The tokenizer is as load-bearing as the weights: the recognizer cannot map its own output
    // without it. A bundle that ships none is unavailable here rather than at decode time, and a
    // descriptor whose auxiliary path escapes its bundle is the same answer — a structured
    // unavailability, not a thrown error, because this method's whole job is to not throw.
    let tokenizer: string | undefined
    try {
      tokenizer = resolveAuxiliaryPath(model, 'tokenizer')
    }
    catch {
      return {
        available: false,
        binaryPath: binary,
        model,
        reason: {
          code: 'LOCAL_ENGINE_MODEL_DESCRIPTOR_INVALID',
          message: `${model.descriptor.id} declares an auxiliary file outside its own bundle.`,
        },
      }
    }
    if (!tokenizer) {
      return {
        available: false,
        binaryPath: binary,
        model,
        reason: {
          code: 'LOCAL_ENGINE_MODEL_DESCRIPTOR_INVALID',
          message: `${model.descriptor.id} declares no tokenizer file, which its family requires.`,
        },
      }
    }

    for (const path of [model.weightsPath, tokenizer]) {
      try {
        await access(path, constants.R_OK)
      }
      catch {
        return {
          available: false,
          binaryPath: binary,
          model,
          reason: {
            code: 'LOCAL_ENGINE_MODEL_MISSING',
            message: `Model files are missing at ${path}.`,
          },
        }
      }
    }
    return { available: true, binaryPath: binary, model }
  }

  async transcribe(
    audio: LocalAudioInput,
    model: ResolvedLocalModel,
    options: LocalTranscribeOptions = {},
  ): Promise<LocalTranscribeResult> {
    const effective = this.effectiveOptions(options)
    return withDecodeLock(() => this.decodeOnce(audio, model, effective))
  }

  private async decodeOnce(
    audio: LocalAudioInput,
    model: ResolvedLocalModel,
    options: LocalTranscribeOptions,
  ): Promise<LocalTranscribeResult> {
    const binary = await findSherpaBinary(this.options.binaryPath)
    if (!binary && !this.options.websocketBinaryPath) {
      throw new LocalEngineError('LOCAL_ENGINE_BINARY_MISSING', 'sherpa-onnx-offline was not found in PATH.', {
        retryable: false,
      })
    }

    const timeoutMs = options.timeoutMs ?? this.options.timeoutMs ?? 120_000
    const startedAt = Date.now()

    // Prefer the persistent idle-evictable resident WebSocket worker (eliminates cold 556 ms
    // dyld/ONNX loads, temp WAV writes, and `spawn EBADF` on rapid dictation partials).
    if (this.options.useResidentWorker !== false) {
      const wsBinary = await findSherpaWebsocketBinary(binary, this.options.websocketBinaryPath)
      if (wsBinary) {
        const pcmInput = await this.resolvePcmForResidentWorker(audio)
        if (pcmInput) {
          const worker = acquireResidentWorker({
            serverBinary: wsBinary,
            model,
            options,
            idleTtlMs: this.options.idleTtlMs ?? DEFAULT_RESIDENT_IDLE_TTL_MS,
            startupTimeoutMs: this.options.startupTimeoutMs ?? DEFAULT_RESIDENT_STARTUP_TIMEOUT_MS,
          })
          try {
            const parsed = await worker.decodePcm(
              pcmInput.pcm,
              pcmInput.sampleRate,
              pcmInput.channels,
              {
                timeoutMs,
                ...(options.signal ? { signal: options.signal } : {}),
              },
            )
            const elapsedMs = Date.now() - startedAt
            const durationMs = audio.kind === 'pcm'
              ? pcmDurationMs(audio.bytes.byteLength, { sampleRate: audio.sampleRate, channels: audio.channels, bitsPerSample: 16 })
              : pcmDurationMs(pcmInput.pcm.byteLength, { sampleRate: pcmInput.sampleRate, channels: pcmInput.channels, bitsPerSample: 16 })
            return {
              text: parsed.text,
              ...(parsed.language ? { language: parsed.language } : {}),
              durationMs,
              elapsedMs,
            }
          }
          catch (error) {
            if (
              error instanceof LocalEngineError
              && (error.code === 'LOCAL_ENGINE_ABORTED' || error.code === 'LOCAL_ENGINE_TIMEOUT')
            ) {
              throw error
            }
            worker.dispose()
            // Fall through to one-shot CLI when the resident server binary cannot start or answer,
            // provided the CLI binary is available.
            if (!binary) {
              throw error
            }
          }
        }
      }
    }

    if (!binary) {
      throw new LocalEngineError('LOCAL_ENGINE_BINARY_MISSING', 'sherpa-onnx-offline was not found in PATH.', {
        retryable: false,
      })
    }

    const workDirectory = await mkdtemp(join(tmpdir(), 'tuff-sherpa-'))
    try {
      const audioPath = audio.kind === 'file'
        ? audio.path
        : await materializePcmInput(workDirectory, audio)

      const cliStartedAt = Date.now()
      const { stdout } = await runLocalProcess(binary, buildSherpaArgs(model, audioPath, options), {
        timeoutMs,
        label: SHERPA_BINARY,
        ...(options.signal ? { signal: options.signal } : {}),
      })
      const elapsedMs = Date.now() - cliStartedAt

      const parsed = pickTranscript(stdout)
      if (!parsed) {
        throw new LocalEngineError(
          'LOCAL_ENGINE_DECODE_FAILED',
          'sherpa-onnx-offline exited successfully but produced no result line.',
        )
      }

      // The CLI decodes the whole file as one utterance and reports per-token times, which is
      // not the segmentation the result contract describes; only a PCM capture has an exact
      // duration the runtime can state on its own.
      const durationMs = audio.kind === 'pcm'
        ? pcmDurationMs(audio.bytes.byteLength, { sampleRate: audio.sampleRate, channels: audio.channels, bitsPerSample: 16 })
        : undefined

      return {
        text: parsed.text,
        ...(parsed.language ? { language: parsed.language } : {}),
        ...(durationMs === undefined ? {} : { durationMs }),
        elapsedMs,
      }
    }
    finally {
      await discardWorkDirectory(workDirectory)
    }
  }

  private async resolvePcmForResidentWorker(
    audio: LocalAudioInput,
  ): Promise<{ pcm: Uint8Array, sampleRate: number, channels: 1 | 2 } | null> {
    if (audio.kind === 'pcm') {
      return { pcm: audio.bytes, sampleRate: audio.sampleRate, channels: audio.channels }
    }
    try {
      const fileBytes = await readFile(audio.path)
      return extractPcmFromWav(fileBytes)
    }
    catch {
      return null
    }
  }
}
