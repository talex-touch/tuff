'use strict'

const { Buffer } = require('node:buffer')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const process = require('node:process')
const { StringDecoder } = require('node:string_decoder')

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_IDLE_TTL_MS = 180_000
const MAX_FRAME_BYTES = 4 * 1024 * 1024
const MAX_CONCURRENT_SLOTS = 2
const HEALTH_PING_GRACE_MS = 120
const BINARY_FRAME_MAGIC = Buffer.from('TOCR', 'ascii')
const DISABLE_NATIVE_OCR_FLAG = 'TUFF_DISABLE_NATIVE_OCR'
const DISABLE_RUST_OCR_FLAG = 'TUFF_DISABLE_RUST_OCR'

const binaryName = process.platform === 'win32' ? 'tuff-native-ocr.exe' : 'tuff-native-ocr'
const defaultHelperPath = path.join(
  __dirname.replace(/app\.asar([\\/])/g, 'app.asar.unpacked$1'),
  'build',
  'Release',
  binaryName,
)

let activeProcess = null
const activeSlots = new Map()
const healthPings = new Map()
let idleTimer = null
const waiters = []

function createError(code, message) {
  const error = new Error(message || code)
  error.code = code
  return error
}

function resolveHelperPath() {
  const override = process.env.TUFF_RUST_OCR_HELPER_PATH
  return typeof override === 'string' && override.trim() ? override.trim() : defaultHelperPath
}

function getRustOcrHelperStatus() {
  const helperPath = resolveHelperPath()
  if (process.env[DISABLE_NATIVE_OCR_FLAG] === '1') {
    return { available: false, helperPath, reason: 'disabled-by-env' }
  }
  if (process.env[DISABLE_RUST_OCR_FLAG] === '1') {
    return { available: false, helperPath, reason: 'rust-ocr-disabled-by-env' }
  }
  try {
    const stats = fs.lstatSync(helperPath)
    if (!stats.isFile()) {
      return { available: false, helperPath, reason: 'helper-not-regular-file' }
    }
    if (process.platform !== 'win32') {
      fs.accessSync(helperPath, fs.constants.X_OK)
    }
    return { available: true, helperPath }
  }
  catch (error) {
    return {
      available: false,
      helperPath,
      reason: error instanceof Error ? error.message : 'helper-unavailable',
    }
  }
}

function clearIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function scheduleIdleShutdown(idleTtlMs) {
  clearIdleTimer()
  if (
    activeSlots.size > 0
    || waiters.length > 0
    || !activeProcess
    || activeProcess.closed
    || activeProcess.probing
  ) {
    return
  }
  const ttl = Number.isFinite(idleTtlMs) && idleTtlMs > 0 ? idleTtlMs : DEFAULT_IDLE_TTL_MS
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (activeSlots.size === 0 && waiters.length === 0 && activeProcess) {
      terminateProcess(activeProcess, 'OCR_PROCESS_ABORTED', 'OCR helper idle shutdown', true)
    }
  }, ttl)
  idleTimer.unref?.()
}

function writeBinaryFrame(proc, meta, rawImage, onError) {
  const stdin = proc?.child?.stdin
  if (!stdin || stdin.destroyed) {
    throw createError('OCR_PROCESS_EXITED', 'OCR helper stdin closed')
  }
  const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8')
  const header = Buffer.allocUnsafe(8)
  BINARY_FRAME_MAGIC.copy(header, 0)
  header.writeUInt32LE(metaBuf.byteLength, 4)

  const rawLen = rawImage ? rawImage.byteLength : 0
  const rawLenBuf = Buffer.allocUnsafe(4)
  rawLenBuf.writeUInt32LE(rawLen, 0)

  const cb = typeof onError === 'function' ? onError : () => {}
  stdin.cork?.()
  try {
    stdin.write(header)
    stdin.write(metaBuf)
    if (rawLen > 0) {
      stdin.write(rawLenBuf)
      stdin.write(rawImage, cb)
    }
    else {
      stdin.write(rawLenBuf, cb)
    }
  }
  finally {
    stdin.uncork?.()
  }
}

function sendCancelFrame(proc, targetId) {
  if (!proc || proc.closed || !proc.child.stdin || proc.child.stdin.destroyed) {
    return
  }
  try {
    writeBinaryFrame(
      proc,
      { id: `cancel:${targetId}`, operation: 'cancel', targetId },
      null,
      () => {},
    )
  }
  catch {}
}

function probeHelperHealth(proc, graceMs = HEALTH_PING_GRACE_MS) {
  if (!proc || proc.closed || !proc.child.stdin || proc.child.stdin.destroyed) {
    return Promise.resolve(false)
  }
  const pingId = `ping:${randomUUID()}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      healthPings.delete(pingId)
      resolve(false)
    }, graceMs)
    timer.unref?.()
    healthPings.set(pingId, {
      proc,
      done: (ok) => {
        clearTimeout(timer)
        healthPings.delete(pingId)
        resolve(ok)
      },
    })
    try {
      writeBinaryFrame(proc, { id: pingId, operation: 'ping' }, null, (err) => {
        if (err) {
          const entry = healthPings.get(pingId)
          entry?.done(false)
        }
      })
    }
    catch {
      const entry = healthPings.get(pingId)
      entry?.done(false)
    }
  })
}

function ensureHealthProbe(proc, errorMessage, idleTtlMs) {
  if (!proc || proc.closed) {
    return
  }
  if (proc.probePromise) {
    return
  }
  proc.probing = true
  const probe = probeHelperHealth(proc).then((healthy) => {
    if (proc.probePromise === probe) {
      proc.probePromise = null
    }
    proc.probing = false
    if (proc.closed) {
      return
    }
    if (!healthy) {
      terminateProcess(proc, 'OCR_PROCESS_TIMEOUT', errorMessage)
      return
    }
    scheduleIdleShutdown(idleTtlMs)
    drainQueue()
  })
  proc.probePromise = probe
}

function parseNativeResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  if (typeof raw.text !== 'string') {
    return null
  }
  if (
    raw.engine !== 'apple-vision'
    && raw.engine !== 'windows-ocr'
    && raw.engine !== 'tesseract'
  ) {
    return null
  }
  if (typeof raw.durationMs !== 'number' || !Number.isFinite(raw.durationMs)) {
    return null
  }
  const result = {
    text: raw.text,
    engine: raw.engine,
    durationMs: raw.durationMs,
  }
  if (typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)) {
    result.confidence = raw.confidence
  }
  if (typeof raw.language === 'string' && raw.language.length > 0) {
    result.language = raw.language
  }
  if (Array.isArray(raw.blocks)) {
    result.blocks = raw.blocks
  }
  return result
}

function terminateProcess(proc, errorCode, errorMessage, gracefulIfIdle = false) {
  if (!proc || proc.closed) {
    return
  }
  const wasProbing = Boolean(proc.probing)
  proc.closed = true
  proc.probing = false
  proc.probePromise = null
  if (activeProcess === proc) {
    activeProcess = null
  }
  clearIdleTimer()

  for (const [pingId, ping] of Array.from(healthPings.entries())) {
    if (ping.proc === proc) {
      healthPings.delete(pingId)
      ping.done(false)
    }
  }

  const pendingSlots = []
  for (const [reqId, slot] of Array.from(activeSlots.entries())) {
    if (slot.proc === proc) {
      activeSlots.delete(reqId)
      pendingSlots.push(slot)
    }
  }

  try {
    if (gracefulIfIdle && !wasProbing && pendingSlots.length === 0 && proc.child.stdin && !proc.child.stdin.destroyed) {
      writeBinaryFrame(proc, { id: 'shutdown', operation: 'shutdown' }, null, () => {})
      proc.child.stdin.end()
      const forceKill = setTimeout(() => {
        if (proc.child.exitCode === null && proc.child.signalCode === null) {
          proc.child.kill('SIGKILL')
        }
      }, 300)
      forceKill.unref?.()
    }
    else if (proc.child.exitCode === null && proc.child.signalCode === null) {
      proc.child.kill('SIGKILL')
    }
  }
  catch {}

  for (const slot of pendingSlots) {
    slot.reject(createError(errorCode, errorMessage))
  }
  if (waiters.length > 0) {
    drainQueue()
  }
}

function handleLine(proc, line) {
  let payload
  try {
    payload = JSON.parse(line)
  }
  catch {
    terminateProcess(proc, 'OCR_PROCESS_INVALID_RESPONSE', 'OCR helper returned malformed JSON')
    return
  }

  if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string') {
    terminateProcess(proc, 'OCR_PROCESS_INVALID_RESPONSE', 'OCR helper returned an invalid frame')
    return
  }

  const ping = healthPings.get(payload.id)
  if (ping && ping.proc === proc) {
    ping.done(payload.ok === true)
    return
  }

  const slot = activeSlots.get(payload.id)
  if (!slot || slot.proc !== proc) {
    // Late response for an already-cancelled/timed-out request or cancel ack: safely ignore.
    return
  }

  activeSlots.delete(payload.id)
  if (payload.ok === true) {
    const parsed = parseNativeResult(payload)
    if (!parsed) {
      slot.reject(
        createError('OCR_PROCESS_INVALID_RESPONSE', 'OCR helper returned a malformed result'),
      )
      return
    }
    slot.resolve(parsed)
    return
  }

  const code = typeof payload.code === 'string' && payload.code.length > 0
    ? payload.code
    : 'ERR_OCR_RECOGNIZE_FAILED'
  const message = typeof payload.message === 'string' && payload.message.length > 0
    ? payload.message
    : 'Native OCR recognition failed'
  const error = createError(code, message)
  if (typeof payload.reasonCode === 'string' && payload.reasonCode.length > 0) {
    error.reasonCode = payload.reasonCode
  }
  if (typeof payload.recovery === 'string' && payload.recovery.length > 0) {
    error.recovery = payload.recovery
  }
  slot.reject(error)
}

function ensureHelperProcess(helperPath) {
  if (activeProcess && !activeProcess.closed) {
    return activeProcess
  }
  const child = spawn(helperPath, [], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  })
  const proc = {
    child,
    closed: false,
    probing: false,
    probePromise: null,
    spawned: child.pid !== undefined,
    decoder: new StringDecoder('utf8'),
    buffer: '',
  }
  activeProcess = proc

  child.once('spawn', () => {
    proc.spawned = true
  })

  child.stdout.on('data', (chunk) => {
    if (proc.closed) {
      return
    }
    proc.buffer += proc.decoder.write(chunk)
    if (Buffer.byteLength(proc.buffer) > MAX_FRAME_BYTES) {
      terminateProcess(
        proc,
        'OCR_PROCESS_INVALID_RESPONSE',
        'OCR helper response exceeded the frame size limit',
      )
      return
    }
    let newlineIndex = proc.buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = proc.buffer.slice(0, newlineIndex)
      proc.buffer = proc.buffer.slice(newlineIndex + 1)
      if (line.length > 0) {
        handleLine(proc, line)
      }
      if (proc.closed) {
        return
      }
      newlineIndex = proc.buffer.indexOf('\n')
    }
  })

  child.on('error', (error) => {
    const code = proc.spawned ? 'OCR_PROCESS_EXITED' : 'OCR_HELPER_SPAWN_FAILED'
    terminateProcess(
      proc,
      code,
      error instanceof Error ? error.message : 'OCR helper failed to start',
    )
  })

  child.on('exit', (exitCode) => {
    const code = proc.spawned ? 'OCR_PROCESS_EXITED' : 'OCR_HELPER_SPAWN_FAILED'
    terminateProcess(
      proc,
      code,
      `OCR helper exited unexpectedly (code ${String(exitCode)})`,
    )
  })

  child.stdin.on('error', () => {
    const code = proc.spawned ? 'OCR_PROCESS_EXITED' : 'OCR_HELPER_SPAWN_FAILED'
    terminateProcess(proc, code, 'OCR helper stdin closed')
  })

  return proc
}

function drainQueue() {
  while (activeSlots.size < MAX_CONCURRENT_SLOTS && waiters.length > 0) {
    if (activeProcess && !activeProcess.closed && activeProcess.probing) {
      break
    }
    const next = waiters.shift()
    if (!next || next.settled) {
      continue
    }

    const status = getRustOcrHelperStatus()
    if (!status.available) {
      next.reject(
        createError('OCR_HELPER_UNAVAILABLE', `Rust OCR helper unavailable: ${status.reason}`),
      )
      continue
    }

    clearIdleTimer()
    let proc
    try {
      proc = ensureHelperProcess(status.helperPath)
    }
    catch (error) {
      next.reject(
        createError(
          'OCR_HELPER_SPAWN_FAILED',
          error instanceof Error ? error.message : 'OCR helper failed to start',
        ),
      )
      continue
    }
    const requestId = randomUUID()
    next.proc = proc
    next.requestId = requestId
    activeSlots.set(requestId, next)

    const wireMeta = {
      id: requestId,
      operation: 'ocr',
      ...(next.options.filePath ? { filePath: next.options.filePath } : {}),
      ...(typeof next.options.languageHint === 'string' && next.options.languageHint
        ? { languageHint: next.options.languageHint }
        : {}),
      includeLayout: Boolean(next.options.includeLayout),
      maxBlocks: typeof next.options.maxBlocks === 'number' ? next.options.maxBlocks : 120,
      ...(next.options.quality ? { quality: next.options.quality } : {}),
    }

    try {
      writeBinaryFrame(proc, wireMeta, next.options.rawImage ?? null, (error) => {
        if (error && activeSlots.get(requestId) === next) {
          const code = proc.spawned ? 'OCR_PROCESS_EXITED' : 'OCR_HELPER_SPAWN_FAILED'
          terminateProcess(proc, code, error.message || 'Failed to write OCR request')
        }
      })
    }
    catch (error) {
      if (activeSlots.get(requestId) === next) {
        const code = proc.spawned ? 'OCR_PROCESS_EXITED' : 'OCR_HELPER_SPAWN_FAILED'
        terminateProcess(
          proc,
          code,
          error instanceof Error ? error.message : 'Failed to write OCR request',
        )
      }
    }
  }
}

function normalizeWireOptions(options) {
  if (!options || typeof options !== 'object') {
    throw createError('ERR_OCR_INVALID_REQUEST', 'OCR options must be an object')
  }
  let quality
  if (options.quality !== undefined) {
    if (options.quality !== 'fast' && options.quality !== 'accurate') {
      throw createError('ERR_OCR_INVALID_REQUEST', `Unsupported OCR quality: ${String(options.quality)}`)
    }
    quality = options.quality
  }
  const normalized = {
    languageHint: options.languageHint,
    includeLayout: options.includeLayout,
    maxBlocks: options.maxBlocks,
    quality,
    rawImage: null,
  }
  if (typeof options.filePath === 'string' && options.filePath.trim().length > 0) {
    normalized.filePath = options.filePath.trim()
    return normalized
  }
  if (options.image instanceof Uint8Array) {
    if (options.image.byteLength === 0) {
      throw createError('ERR_OCR_DECODE_FAILED', 'Image payload is empty')
    }
    normalized.rawImage = Buffer.isBuffer(options.image)
      ? options.image
      : Buffer.from(options.image.buffer, options.image.byteOffset, options.image.byteLength)
    return normalized
  }
  throw createError('ERR_OCR_INVALID_REQUEST', 'OCR request requires filePath or image Buffer')
}

async function recognizeImageTextViaRustHelper(options, invocation = {}) {
  const signal = invocation?.signal
  if (signal?.aborted) {
    throw createError('OCR_PROCESS_ABORTED', 'OCR process request was aborted before it started')
  }

  const status = getRustOcrHelperStatus()
  if (!status.available) {
    throw createError('OCR_HELPER_UNAVAILABLE', `Rust OCR helper unavailable: ${status.reason}`)
  }

  const wireOptions = normalizeWireOptions(options)
  const timeoutMs
    = typeof invocation?.timeoutMs === 'number'
      && Number.isFinite(invocation.timeoutMs)
      && invocation.timeoutMs > 0
      ? invocation.timeoutMs
      : DEFAULT_TIMEOUT_MS
  const idleTtlMs = invocation?.idleTtlMs ?? DEFAULT_IDLE_TTL_MS

  return await new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    let entry = null

    const onAbort = () => {
      if (settled) {
        return
      }
      const err = createError('OCR_PROCESS_ABORTED', 'OCR process request was aborted')
      if (entry && entry.requestId && activeSlots.get(entry.requestId) === entry && entry.proc) {
        activeSlots.delete(entry.requestId)
        sendCancelFrame(entry.proc, entry.requestId)
        entry.reject(err)
      }
      else {
        const index = entry ? waiters.indexOf(entry) : -1
        if (index !== -1) {
          waiters.splice(index, 1)
        }
        entry?.reject(err)
      }
    }

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      signal?.removeEventListener('abort', onAbort)
    }

    entry = {
      options: wireOptions,
      proc: null,
      requestId: null,
      get settled() {
        return settled
      },
      resolve: (value) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        resolve(value)
        scheduleIdleShutdown(idleTtlMs)
        drainQueue()
      },
      reject: (error) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        reject(error)
        scheduleIdleShutdown(idleTtlMs)
        drainQueue()
      },
    }

    timer = setTimeout(() => {
      if (settled) {
        return
      }
      const message = `OCR process timed out after ${timeoutMs}ms`
      if (entry.requestId && activeSlots.get(entry.requestId) === entry && entry.proc) {
        const proc = entry.proc
        const reqId = entry.requestId
        activeSlots.delete(reqId)
        sendCancelFrame(proc, reqId)
        // Gate drainQueue() before rejecting so queued/immediate followers wait for health
        // verification instead of being dispatched onto a potentially wedged helper process.
        ensureHealthProbe(proc, message, idleTtlMs)
        entry.reject(createError('OCR_PROCESS_TIMEOUT', message))
      }
      else {
        const index = waiters.indexOf(entry)
        if (index !== -1) {
          waiters.splice(index, 1)
        }
        entry.reject(createError('OCR_PROCESS_TIMEOUT', message))
      }
    }, timeoutMs)

    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      return
    }

    waiters.push(entry)
    drainQueue()
  })
}

function closeRustOcrHelper() {
  clearIdleTimer()
  const abortError = createError('OCR_PROCESS_ABORTED', 'OCR helper closed')
  while (waiters.length > 0) {
    const waiting = waiters.shift()
    waiting?.reject(abortError)
  }
  if (activeProcess) {
    terminateProcess(activeProcess, 'OCR_PROCESS_ABORTED', 'OCR helper closed', true)
  }
}

process.once('exit', closeRustOcrHelper)

module.exports = {
  getRustOcrHelperStatus,
  recognizeImageTextViaRustHelper,
  closeRustOcrHelper,
}
