import type {
  HerdrSendResult,
  HerdrSessionEventKind,
  HerdrSessionView,
  HerdrStreamAttachRequest,
  HerdrTerminalControlRequest,
  HerdrTerminalControlResult,
  HerdrTerminalKeysRequest,
  HerdrTerminalKeysResult,
  HerdrTerminalPutRequest,
  HerdrTerminalPutResult,
  HerdrTerminalReadRequest,
  HerdrTerminalReadResult,
  HerdrTerminalRunRequest,
  HerdrTerminalSendRequest
} from '@talex-touch/utils/transport/events/herdr'
import type { WebContents } from 'electron'
import type { PtySessionCore, PtySessionOwner } from '../terminal/pty-session-core'
import type { HerdrAttachedStream, HerdrAttachedStreamCallbacks } from './runtime-plane'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { buildDefaultPtyEnv, ptySessionCore } from '../terminal/pty-session-core'
import { HERDR_LABEL_BACKEND } from './external-cli-launcher'

export const LOCAL_PTY_ADDRESS_PREFIX = 'local-pty-'
const MAX_SCROLLBACK_BYTES = 256 * 1024
const MAX_PUT_BYTES = 8 * 1024 * 1024
const DEFAULT_ACTIVITY_PULSE_MS = 1_500
const DEFAULT_COLS = 100
const DEFAULT_ROWS = 30

export function isLocalPtyAddress(address: string | null | undefined): boolean {
  return typeof address === 'string' && address.startsWith(LOCAL_PTY_ADDRESS_PREFIX)
}

export interface LocalPtyUpsertEvent {
  kind: HerdrSessionEventKind
  address: string
  session: HerdrSessionView | null
}

interface AttachedViewer {
  readonly id: number
  readonly callbacks: HerdrAttachedStreamCallbacks
  detached: boolean
}

interface LocalPtyRecord {
  readonly address: string
  readonly ptyId: string
  session: HerdrSessionView
  scrollbackChunks: string[]
  scrollbackBytes: number
  viewers: Map<number, AttachedViewer>
  activityTimer: ReturnType<typeof setTimeout> | null
  explicitKill: boolean
}

export interface HerdrLocalPtyAdapterOptions {
  ptyCore?: PtySessionCore
  scope?: string
  now?: () => number
  activityPulseMs?: number
  uploadBaseDir?: string
}

function cloneSession(session: HerdrSessionView): HerdrSessionView {
  return {
    ...session,
    argv: [...session.argv],
    labels: { ...session.labels },
    status: session.status ? { ...session.status } : null,
    ...(session.records
      ? {
          records: Object.fromEntries(
            Object.entries(session.records).map(([key, value]) => [key, { ...value }])
          )
        }
      : {})
  }
}

function sanitizeUploadName(rawName: string): string {
  const leaf = rawName.replace(/\\/g, '/').split('/').pop() ?? ''
  const cleaned = Array.from(leaf)
    .filter((ch) => {
      const code = ch.charCodeAt(0)
      return code >= 0x20 && code !== 0x7f && ch !== '/' && ch !== '\\'
    })
    .join('')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'attachment.bin'
  }
  return cleaned
}

function resolveDefaultShell(): string {
  return process.platform === 'win32'
    ? process.env.COMSPEC || 'powershell.exe'
    : process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
}

function resolveCommandAndArgs(request: HerdrTerminalRunRequest): {
  command: string
  args: string[]
  argv: string[]
  appName: string
} {
  if (Array.isArray(request.argv) && request.argv.length > 0) {
    const command = String(request.argv[0] ?? '').trim()
    if (!command) {
      throw new Error('HERDR_LOCAL_PTY_COMMAND_INVALID')
    }
    const args = request.argv.slice(1).map((item) => String(item))
    const appName = path.basename(command).replace(/\.exe$/iu, '') || command
    return { command, args, argv: [command, ...args], appName }
  }

  const shell = resolveDefaultShell()
  const shellName = path.basename(shell).replace(/\.exe$/iu, '') || shell
  if (typeof request.line === 'string' && request.line.trim()) {
    const args = process.platform === 'win32' ? ['/c', request.line] : ['-lc', request.line]
    return { command: shell, args, argv: [shell, ...args], appName: shellName }
  }
  return { command: shell, args: [], argv: [shell], appName: shellName }
}

function normalizeDimension(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const floored = Math.floor(value)
  if (floored < 1 || floored > 1000) return fallback
  return floored
}

function translateKeyToken(token: string): string {
  const trimmed = token.trim()
  const lower = trimmed.toLowerCase()
  switch (lower) {
    case 'esc':
    case 'escape':
      return '\x1b'
    case 'enter':
    case 'return':
    case 'cr':
      return '\r'
    case 'tab':
      return '\t'
    case 'space':
      return ' '
    case 'backspace':
    case 'bs':
      return '\x7f'
    case 'up':
      return '\x1b[A'
    case 'down':
      return '\x1b[B'
    case 'right':
      return '\x1b[C'
    case 'left':
      return '\x1b[D'
    default: {
      const ctrlMatch = /^(?:ctrl|control)\+([a-z])$/iu.exec(lower)
      if (ctrlMatch) {
        const code = ctrlMatch[1]!.toUpperCase().charCodeAt(0) - 64
        if (code >= 1 && code <= 26) {
          return String.fromCharCode(code)
        }
      }
      return token
    }
  }
}

function createHostLifecycleOwner(
  scope: string,
  isDisposed: () => boolean
): { owner: PtySessionOwner; emitter: EventEmitter } {
  const emitter = new EventEmitter()
  emitter.setMaxListeners(0)
  const sender = Object.assign(emitter, {
    id: 0,
    isDestroyed: isDisposed
  }) as unknown as WebContents
  return {
    owner: { scope, sender },
    emitter
  }
}

/**
 * Unified local `node-pty` fallback adapter backed by `PtySessionCore`.
 *
 * Exposes `HerdrSessionView` sessions (`local-pty-<n>`) with multi-viewer
 * attach/detach, bounded scrollback replay, and full `terminals.*` control so
 * external CLIs work seamlessly even when `herdr-core` daemon is unavailable.
 */
export class HerdrLocalPtyAdapter {
  private readonly ptyCore: PtySessionCore
  private readonly scope: string
  private readonly now: () => number
  private readonly activityPulseMs: number
  private readonly uploadBaseDir: string
  private readonly owner: PtySessionOwner
  private readonly ownerEmitter: EventEmitter
  private readonly lifecycle = new AbortController()

  private readonly sessions = new Map<string, LocalPtyRecord>()
  private readonly upsertListeners = new Set<(event: LocalPtyUpsertEvent) => void>()
  private readonly changeListeners = new Set<() => void>()

  private nextAddressSeq = 0
  private nextChannelSeq = 10_000
  private disposed = false

  constructor(options: HerdrLocalPtyAdapterOptions = {}) {
    this.ptyCore = options.ptyCore ?? ptySessionCore
    this.scope = options.scope ?? `herdr-local-pty-${randomUUID()}`
    this.now = options.now ?? (() => Date.now())
    this.activityPulseMs = options.activityPulseMs ?? DEFAULT_ACTIVITY_PULSE_MS
    this.uploadBaseDir = options.uploadBaseDir ?? path.join(tmpdir(), 'tuff-herdr-local-uploads')
    const hostOwner = createHostLifecycleOwner(this.scope, () => this.disposed)
    this.owner = hostOwner.owner
    this.ownerEmitter = hostOwner.emitter
  }

  has(address: string): boolean {
    return this.sessions.has(address)
  }

  hasLiveSessions(): boolean {
    for (const record of this.sessions.values()) {
      if (record.session.state === 'live') return true
    }
    return false
  }

  get(address: string): HerdrSessionView | null {
    const found = this.sessions.get(address)
    return found ? cloneSession(found.session) : null
  }

  listSessions(options?: { all?: boolean; labels?: Record<string, string> }): HerdrSessionView[] {
    const includeFinished = options?.all !== false
    const filterLabels = options?.labels
    const result: HerdrSessionView[] = []
    for (const record of this.sessions.values()) {
      if (!includeFinished && record.session.state !== 'live') continue
      if (filterLabels) {
        let matches = true
        for (const [key, expected] of Object.entries(filterLabels)) {
          if (record.session.labels[key] !== expected) {
            matches = false
            break
          }
        }
        if (!matches) continue
      }
      result.push(cloneSession(record.session))
    }
    return result.sort((a, b) => {
      if (a.state !== b.state) return a.state === 'live' ? -1 : 1
      return a.createdMs - b.createdMs || a.address.localeCompare(b.address)
    })
  }

  onSessionUpsert(listener: (event: LocalPtyUpsertEvent) => void): () => void {
    this.upsertListeners.add(listener)
    return () => {
      this.upsertListeners.delete(listener)
    }
  }

  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  async run(request: HerdrTerminalRunRequest): Promise<HerdrSessionView> {
    if (this.disposed) {
      throw new Error('HERDR_LOCAL_PTY_DISPOSED')
    }
    const { command, args, argv, appName } = resolveCommandAndArgs(request)
    const cwd = request.cwd?.trim() || homedir() || process.cwd()
    const cols = normalizeDimension(request.cols, DEFAULT_COLS)
    const rows = normalizeDimension(request.rows, DEFAULT_ROWS)
    const env: Record<string, string> = {
      ...buildDefaultPtyEnv(),
      ...(request.env ?? {})
    }

    const address = `${LOCAL_PTY_ADDRESS_PREFIX}${++this.nextAddressSeq}`
    const createdMs = this.now()
    const labels: Record<string, string> = {
      ...(request.labels ?? {}),
      [HERDR_LABEL_BACKEND]: 'local-pty'
    }

    let record: LocalPtyRecord | null = null
    let earlyExit: { exitCode: number | null; signal?: number } | null = null

    const created = await this.ptyCore.create({
      owner: this.owner,
      command,
      args,
      cwd,
      env,
      cols,
      rows,
      signal: this.lifecycle.signal,
      onData: (_id, data) => {
        if (!record) return
        this.handlePtyData(record, data)
      },
      onExit: (_id, exit) => {
        if (!record) {
          earlyExit = exit
          return
        }
        this.handlePtyExit(record, exit)
      }
    })

    const session: HerdrSessionView = {
      address,
      machine: null,
      name: request.name?.trim() || null,
      title: request.name?.trim() || appName,
      argv,
      cwd,
      foregroundName: appName,
      foregroundCwd: cwd,
      foregroundPid: null,
      state: 'live',
      status: { state: 'idle', app: appName },
      statusMs: createdMs,
      reported: false,
      turn: 0,
      keep: request.keep === true,
      template: null,
      parent: request.parent ?? null,
      labels,
      cols,
      rows,
      pid: null,
      exitCode: null,
      signal: null,
      reason: null,
      screen: 'exact',
      createdMs,
      finishedMs: null
    }

    record = {
      address,
      ptyId: created.id,
      session,
      scrollbackChunks: [],
      scrollbackBytes: 0,
      viewers: new Map(),
      activityTimer: null,
      explicitKill: false
    }

    this.sessions.set(address, record)
    this.emitUpsert('created', address, session)
    this.emitChanged()

    if (earlyExit) {
      this.handlePtyExit(record, earlyExit)
    }

    return cloneSession(record.session)
  }

  attach(
    request: HerdrStreamAttachRequest,
    callbacks: HerdrAttachedStreamCallbacks
  ): HerdrAttachedStream {
    const record = this.requireRecord(request.terminal)
    const channel = ++this.nextChannelSeq
    const cols = normalizeDimension(request.cols, record.session.cols || DEFAULT_COLS)
    const rows = normalizeDimension(request.rows, record.session.rows || DEFAULT_ROWS)

    if (record.session.state === 'live' && !request.observe) {
      this.resizeRecord(record, cols, rows)
    }

    const viewer: AttachedViewer = {
      id: channel,
      callbacks,
      detached: false
    }

    // Replay bounded scrollback before streaming live output.
    if (request.history !== 0 && record.scrollbackChunks.length > 0) {
      const historyText = record.scrollbackChunks.join('')
      if (historyText) {
        callbacks.onData(Buffer.from(historyText, 'utf8'))
      }
    }

    if (record.session.state === 'finished') {
      viewer.detached = true
      queueMicrotask(() => {
        callbacks.onClose?.('exited')
      })
    } else {
      record.viewers.set(channel, viewer)
    }

    const writeData = (data: Buffer | Uint8Array | string): void => {
      if (viewer.detached || record.session.state !== 'live') {
        throw new Error('HERDR_STREAM_CLOSED')
      }
      const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8')
      this.ptyCore.write(record.ptyId, this.owner, text)
    }

    return {
      channel,
      terminal: cloneSession(record.session),
      automaticInput: false,
      resizeNotifications: false,
      write: writeData,
      sendAutoInput: writeData,
      resize: (nextCols, nextRows) => {
        if (viewer.detached || record.session.state !== 'live') {
          throw new Error('HERDR_STREAM_CLOSED')
        }
        this.resizeRecord(record, nextCols, nextRows)
      },
      focus: () => {
        if (viewer.detached) {
          throw new Error('HERDR_STREAM_CLOSED')
        }
      },
      ack: () => undefined,
      sendFacts: () => undefined,
      detach: () => {
        if (viewer.detached) return
        viewer.detached = true
        record.viewers.delete(channel)
      }
    }
  }

  send(request: HerdrTerminalSendRequest): HerdrSendResult {
    const record = this.requireRecord(request.terminal)
    if (record.session.state !== 'live') {
      throw new Error('HERDR_LOCAL_PTY_NOT_LIVE')
    }
    const payload =
      request.text.endsWith('\r') || request.text.endsWith('\n')
        ? request.text
        : `${request.text}\r`
    this.ptyCore.write(record.ptyId, this.owner, payload)

    const now = this.now()
    record.session = {
      ...record.session,
      turn: record.session.turn + 1,
      status: {
        ...(record.session.status ?? { state: 'working' }),
        state: 'working'
      },
      statusMs: now
    }
    this.emitUpsert('turn', record.address, record.session)
    this.emitChanged()
    return {
      turn: record.session.turn,
      status: 'working',
      started: true
    }
  }

  keys(request: HerdrTerminalKeysRequest): HerdrTerminalKeysResult {
    const record = this.requireRecord(request.terminal)
    if (record.session.state !== 'live') {
      throw new Error('HERDR_LOCAL_PTY_NOT_LIVE')
    }
    const sequence = request.keys.map(translateKeyToken).join('')
    if (sequence) {
      this.ptyCore.write(record.ptyId, this.owner, sequence)
    }
    return {
      turn: record.session.turn,
      status: record.session.status?.state ?? null
    }
  }

  async control(request: HerdrTerminalControlRequest): Promise<HerdrTerminalControlResult> {
    const record = this.requireRecord(request.terminal)
    switch (request.action) {
      case 'interrupt': {
        if (record.session.state === 'live') {
          this.ptyCore.write(record.ptyId, this.owner, '\x03')
          record.session = {
            ...record.session,
            status: {
              ...(record.session.status ?? { state: 'idle' }),
              state: 'idle'
            },
            statusMs: this.now()
          }
          this.emitUpsert('status', record.address, record.session)
          this.emitChanged()
        }
        return {
          terminal: record.address,
          action: 'interrupt',
          outcome: record.session.state === 'live' ? 'stopped' : 'exited',
          key: 'ctrl+c'
        }
      }
      case 'kill': {
        if (record.session.state === 'live') {
          record.explicitKill = true
          await this.ptyCore.close(record.ptyId, this.owner)
          if (record.session.state === 'live') {
            this.handlePtyExit(record, { exitCode: null })
          }
        }
        return {
          terminal: record.address,
          action: 'kill',
          session: cloneSession(record.session)
        }
      }
      case 'rm': {
        if (record.session.state === 'live') {
          record.explicitKill = true
          await this.ptyCore.close(record.ptyId, this.owner).catch(() => undefined)
        }
        this.clearActivityTimer(record)
        this.closeViewers(record, 'exited')
        this.sessions.delete(record.address)
        this.emitUpsert('removed', record.address, null)
        this.emitChanged()
        return {
          terminal: record.address,
          action: 'rm',
          removed: record.address
        }
      }
      case 'keep-on':
      case 'keep-off': {
        record.session = {
          ...record.session,
          keep: request.action === 'keep-on'
        }
        this.emitUpsert('keep', record.address, record.session)
        this.emitChanged()
        return {
          terminal: record.address,
          action: request.action,
          session: cloneSession(record.session)
        }
      }
      default:
        throw new Error(`Unsupported local-pty control action: ${String(request.action)}`)
    }
  }

  read(request: HerdrTerminalReadRequest): HerdrTerminalReadResult {
    const record = this.requireRecord(request.terminal)
    const raw = record.scrollbackChunks.join('')
    if (!raw) {
      return { text: '', complete: true, how: 'history', why: null }
    }
    const maxLines =
      typeof request.lines === 'number' && Number.isFinite(request.lines) && request.lines > 0
        ? Math.floor(request.lines)
        : 200
    const allLines = raw.split(/\r?\n/u)
    const sliced =
      allLines.length > maxLines ? allLines.slice(allLines.length - maxLines) : allLines
    return {
      text: sliced.join('\n'),
      complete: allLines.length <= maxLines,
      how: 'history',
      why: null
    }
  }

  async put(request: HerdrTerminalPutRequest): Promise<HerdrTerminalPutResult> {
    const record = this.requireRecord(request.terminal)
    const buffer = Buffer.from(request.data, 'base64')
    if (buffer.byteLength > MAX_PUT_BYTES) {
      throw new Error('HERDR_LOCAL_PTY_PUT_TOO_LARGE')
    }
    const safeAddress = record.address.replace(/[^A-Za-z0-9._-]/gu, '_')
    const safeName = sanitizeUploadName(request.name)
    const targetDir = path.join(this.uploadBaseDir, safeAddress)
    await mkdir(targetDir, { recursive: true })
    const targetPath = path.join(targetDir, `${this.now()}-${safeName}`)
    await writeFile(targetPath, buffer)
    return {
      path: targetPath,
      bytes: buffer.byteLength
    }
  }

  label(address: string, labels: Record<string, string>): HerdrSessionView {
    const record = this.requireRecord(address)
    record.session = {
      ...record.session,
      labels: {
        ...record.session.labels,
        ...labels,
        [HERDR_LABEL_BACKEND]: 'local-pty'
      }
    }
    this.emitUpsert('labels', record.address, record.session)
    this.emitChanged()
    return cloneSession(record.session)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.lifecycle.abort()
    for (const record of this.sessions.values()) {
      this.clearActivityTimer(record)
      this.closeViewers(record, 'detached')
    }
    this.sessions.clear()
    this.ownerEmitter.emit('destroyed')
    this.ownerEmitter.removeAllListeners()
    this.upsertListeners.clear()
    this.changeListeners.clear()
    void this.ptyCore.closeScope(this.scope).catch(() => undefined)
  }

  private requireRecord(address: string): LocalPtyRecord {
    const record = this.sessions.get(address)
    if (!record) {
      throw new Error(`HERDR_LOCAL_PTY_NOT_FOUND: ${address}`)
    }
    return record
  }

  private resizeRecord(record: LocalPtyRecord, cols: number, rows: number): void {
    const safeCols = normalizeDimension(cols, record.session.cols || DEFAULT_COLS)
    const safeRows = normalizeDimension(rows, record.session.rows || DEFAULT_ROWS)
    this.ptyCore.resize(record.ptyId, this.owner, safeCols, safeRows)
    if (record.session.cols !== safeCols || record.session.rows !== safeRows) {
      record.session = {
        ...record.session,
        cols: safeCols,
        rows: safeRows
      }
      this.emitUpsert('size', record.address, record.session)
      this.emitChanged()
    }
  }

  private handlePtyData(record: LocalPtyRecord, data: string): void {
    if (!data || this.disposed) return
    const chunkBytes = Buffer.byteLength(data, 'utf8')
    record.scrollbackChunks.push(data)
    record.scrollbackBytes += chunkBytes
    while (record.scrollbackBytes > MAX_SCROLLBACK_BYTES && record.scrollbackChunks.length > 1) {
      const removed = record.scrollbackChunks.shift()!
      record.scrollbackBytes -= Buffer.byteLength(removed, 'utf8')
    }
    if (record.scrollbackBytes > MAX_SCROLLBACK_BYTES && record.scrollbackChunks.length === 1) {
      const buf = Buffer.from(record.scrollbackChunks[0]!, 'utf8')
      let start = buf.length - MAX_SCROLLBACK_BYTES
      while (start < buf.length && (buf[start]! & 0xc0) === 0x80) {
        start += 1
      }
      const trimmed = buf.subarray(start).toString('utf8')
      record.scrollbackChunks[0] = trimmed
      record.scrollbackBytes = Buffer.byteLength(trimmed, 'utf8')
    }

    const buffer = Buffer.from(data, 'utf8')
    for (const viewer of [...record.viewers.values()]) {
      if (viewer.detached) continue
      viewer.callbacks.onData(buffer)
    }

    // Throttle sync pulses so HerdrNativeSessionProjector discovers freshly written JSONL logs.
    if (!record.activityTimer && this.activityPulseMs > 0) {
      record.activityTimer = setTimeout(() => {
        record.activityTimer = null
        if (this.disposed || record.session.state !== 'live') return
        this.emitUpsert('sync', record.address, record.session)
      }, this.activityPulseMs)
      record.activityTimer.unref?.()
    }
  }

  private handlePtyExit(
    record: LocalPtyRecord,
    exit: { exitCode: number | null; signal?: number }
  ): void {
    if (record.session.state === 'finished') return
    this.clearActivityTimer(record)
    const finishedMs = this.now()
    const failed =
      !record.explicitKill &&
      ((typeof exit.exitCode === 'number' && exit.exitCode !== 0) ||
        (typeof exit.signal === 'number' && exit.signal > 0))
    record.session = {
      ...record.session,
      state: 'finished',
      exitCode: exit.exitCode ?? null,
      signal: typeof exit.signal === 'number' ? exit.signal : null,
      reason: record.explicitKill ? 'killed' : 'exited',
      finishedMs,
      status: {
        ...(record.session.status ?? { state: failed ? 'error' : 'done' }),
        state: failed ? 'error' : 'done'
      },
      statusMs: finishedMs
    }
    this.closeViewers(record, 'exited')
    this.emitUpsert('finished', record.address, record.session)
    this.emitChanged()
  }

  private clearActivityTimer(record: LocalPtyRecord): void {
    if (record.activityTimer) {
      clearTimeout(record.activityTimer)
      record.activityTimer = null
    }
  }

  private closeViewers(record: LocalPtyRecord, reason: string): void {
    for (const viewer of [...record.viewers.values()]) {
      if (viewer.detached) continue
      viewer.detached = true
      record.viewers.delete(viewer.id)
      viewer.callbacks.onClose?.(reason)
    }
  }

  private emitUpsert(
    kind: HerdrSessionEventKind,
    address: string,
    session: HerdrSessionView | null
  ): void {
    const payload: LocalPtyUpsertEvent = {
      kind,
      address,
      session: session ? cloneSession(session) : null
    }
    for (const listener of [...this.upsertListeners]) {
      listener(payload)
    }
  }

  private emitChanged(): void {
    for (const listener of [...this.changeListeners]) {
      listener()
    }
  }
}
