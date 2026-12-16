import type { FlowSession } from '@talex-touch/utils'
import type {
  QuickOpsAuditEntry,
  QuickOpsCommonDirectoryGetRequest,
  QuickOpsDnsQueryGetRequest,
  QuickOpsFileBase64GetRequest,
  QuickOpsFileHashGetRequest,
  QuickOpsFormatTextGetRequest,
  QuickOpsFormatTextMode,
  QuickOpsPathFormatGetRequest,
  QuickOpsPortStatusGetRequest,
  QuickOpsSessionSnapshot
} from '@talex-touch/utils/transport/events/types'
import type { QuickOpsScreenCleanMode, QuickOpsSession } from '../quick-ops-session-manager'
import { t } from '../../../utils/i18n-helper'
import {
  parseDnsQuery,
  parseDurationMs,
  parsePortQuery,
  parseQuickOpsQuery,
  resolveFileBase64Path,
  resolveFileHashPath,
  resolveFilePathTarget
} from '../quick-ops-runtime-host'
import {
  formatDuration,
  formatInterfaceDuration,
  getQuickOpsSessionTitle,
  getSessionDisplayDurationMs
} from '../quick-ops-session-manager'

export const QUICK_OPS_AUDIT_MAX_ENTRIES = 100
export const QUICK_OPS_AUDIT_DEFAULT_LIMIT = 20
export const QUICK_OPS_AUDIT_MAX_LIMIT = 100

export interface FlowPomodoroOptions {
  durationMs?: number
  breakDurationMs?: number
  cycles?: number
  longBreakDurationMs?: number
  longBreakEveryCycles?: number
  mode: 'focus-only' | 'cycle'
}

export interface FlowScreenCleanOptions {
  durationMs?: number
  screenMode?: QuickOpsScreenCleanMode
}

export type FlowNotificationLevel = 'info' | 'success' | 'warning' | 'error'

export interface FlowNotificationRequest {
  title?: string
  message: string
  level?: FlowNotificationLevel
  system?: {
    silent?: boolean
  }
}

export interface FlowClipboardPayload {
  text: string
  truncated: boolean
}

export interface FlowFormatTextPayload {
  text: string
  mode: QuickOpsFormatTextMode
  truncated: boolean
}

export function normalizeQuickOpsAuditLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return QUICK_OPS_AUDIT_DEFAULT_LIMIT
  return Math.min(QUICK_OPS_AUDIT_MAX_LIMIT, Math.max(1, Math.floor(value)))
}

export function resolveQuickOpsAuditDecision(
  ackPayload: Record<string, unknown>
): QuickOpsAuditEntry['decision'] {
  if (ackPayload.blocked === true || ackPayload.state === 'blocked') return 'blocked'
  if (ackPayload.degradedReason || ackPayload.state === 'degraded') return 'degraded'
  return 'delivered'
}

export function resolveQuickOpsAuditReason(
  ackPayload: Record<string, unknown>
): string | undefined {
  const reason = ackPayload.degradedReason
  return typeof reason === 'string' ? reason : undefined
}

export function createQuickOpsSessionSnapshot(session: QuickOpsSession): QuickOpsSessionSnapshot {
  const displayDurationMs = getSessionDisplayDurationMs(session)
  const laps = session.laps ?? []
  const lastLapMs = laps[laps.length - 1]

  return {
    id: session.id,
    kind: session.kind,
    title: getQuickOpsSessionTitle(session),
    state: session.pausedAt ? 'paused' : 'running',
    startedAt: session.startedAt,
    durationMs: session.durationMs,
    displayDurationMs,
    displayDurationText: formatInterfaceDuration(displayDurationMs),
    expiresAt: session.expiresAt,
    pausedAt: session.pausedAt,
    screenMode: session.screenMode,
    windowCount: session.windows?.length,
    lapCount: session.kind === 'stopwatch' ? laps.length : undefined,
    lastLapMs,
    lastLapText: typeof lastLapMs === 'number' ? formatInterfaceDuration(lastLapMs) : undefined,
    pomodoro: session.pomodoro
  }
}

export function resolveFlowDurationMs(session: FlowSession): number | undefined {
  const data = session.payload.data
  if (typeof data === 'object' && data) {
    const payload = data as Record<string, unknown>
    const durationMs = readPositiveNumber(payload.durationMs)
    if (durationMs) return durationMs

    const durationSeconds = readPositiveNumber(payload.durationSeconds)
    if (durationSeconds) return durationSeconds * 1000

    const durationMinutes = readPositiveNumber(payload.durationMinutes)
    if (durationMinutes) return durationMinutes * 60 * 1000

    if (typeof payload.text === 'string') {
      return parseDurationMs(payload.text) ?? undefined
    }
  }

  if (typeof data === 'string') {
    return parseDurationMs(data) ?? undefined
  }

  return undefined
}

export function resolveFlowPortRequest(session: FlowSession): QuickOpsPortStatusGetRequest {
  const data = session.payload.data
  if (typeof data === 'number') return { port: data }
  if (typeof data === 'string') return { text: data }
  if (typeof data !== 'object' || !data) return {}

  const payload = data as Record<string, unknown>
  return {
    port:
      typeof payload.port === 'number' || typeof payload.port === 'string'
        ? payload.port
        : undefined,
    text: typeof payload.text === 'string' ? payload.text : undefined
  }
}

export function resolveQuickOpsPortStatusPort(
  request: QuickOpsPortStatusGetRequest
): number | null {
  if (typeof request.port === 'number') return request.port
  if (typeof request.port === 'string') {
    const port = Number(request.port.trim())
    return Number.isInteger(port) ? port : parsePortQuery(request.port)
  }
  return typeof request.text === 'string' ? parsePortQuery(request.text) : null
}

export function resolveFlowDnsQueryRequest(session: FlowSession): QuickOpsDnsQueryGetRequest {
  const data = session.payload.data
  if (typeof data === 'string') return { text: data }
  if (typeof data !== 'object' || !data) return {}

  const payload = data as Record<string, unknown>
  return {
    hostname: typeof payload.hostname === 'string' ? payload.hostname : undefined,
    text: typeof payload.text === 'string' ? payload.text : undefined,
    deep: typeof payload.deep === 'boolean' ? payload.deep : undefined
  }
}

export function resolveQuickOpsDnsQueryRequest(
  request: QuickOpsDnsQueryGetRequest
): { hostname: string; deep: boolean } | null {
  if (typeof request.text === 'string') return parseDnsQuery(request.text)
  if (typeof request.hostname === 'string') {
    const command = `${request.deep === true ? 'deep ' : ''}dns ${request.hostname}`
    return parseDnsQuery(command)
  }
  return null
}

export function resolveFlowFileHashRequest(session: FlowSession): QuickOpsFileHashGetRequest {
  const data = session.payload.data
  if (typeof data === 'string') return { text: data }
  if (typeof data !== 'object' || !data) return {}

  const payload = data as Record<string, unknown>
  return {
    path: typeof payload.path === 'string' ? payload.path : undefined,
    filePath: typeof payload.filePath === 'string' ? payload.filePath : undefined,
    text: typeof payload.text === 'string' ? payload.text : undefined
  }
}

export function resolveQuickOpsFileHashPath(request: QuickOpsFileHashGetRequest): string | null {
  const candidate = typeof request.path === 'string' ? request.path : request.filePath
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  if (typeof request.text === 'string') {
    return resolveFileHashPath(request.text, { text: request.text, inputs: [] })
  }
  return null
}

export function resolveFlowFileBase64Request(session: FlowSession): QuickOpsFileBase64GetRequest {
  const data = session.payload.data
  if (typeof data === 'string') return { text: data }
  if (typeof data !== 'object' || !data) return {}

  const payload = data as Record<string, unknown>
  return {
    path: typeof payload.path === 'string' ? payload.path : undefined,
    filePath: typeof payload.filePath === 'string' ? payload.filePath : undefined,
    text: typeof payload.text === 'string' ? payload.text : undefined
  }
}

export function resolveQuickOpsFileBase64Path(
  request: QuickOpsFileBase64GetRequest
): string | null {
  const candidate = typeof request.path === 'string' ? request.path : request.filePath
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  if (typeof request.text === 'string') {
    return resolveFileBase64Path(request.text, { text: request.text, inputs: [] })
  }
  return null
}

export function resolveFlowCommonDirectoryRequest(
  session: FlowSession
): QuickOpsCommonDirectoryGetRequest {
  const data = session.payload.data
  if (typeof data === 'string') return { text: data }
  if (typeof data !== 'object' || !data) return {}

  const payload = data as Record<string, unknown>
  return {
    folder: typeof payload.folder === 'string' ? payload.folder : undefined,
    directory: typeof payload.directory === 'string' ? payload.directory : undefined,
    query: typeof payload.query === 'string' ? payload.query : undefined,
    id: typeof payload.id === 'string' ? payload.id : undefined,
    text: typeof payload.text === 'string' ? payload.text : undefined
  }
}

export function resolveQuickOpsCommonDirectoryQuery(
  request?: QuickOpsCommonDirectoryGetRequest
): string {
  if (!request) return ''
  return request.folder ?? request.directory ?? request.query ?? request.id ?? request.text ?? ''
}

export function resolveFlowPathFormatRequest(session: FlowSession): QuickOpsPathFormatGetRequest {
  const data = session.payload.data
  if (typeof data === 'string') return { text: data }
  if (typeof data !== 'object' || !data) return {}

  const payload = data as Record<string, unknown>
  return {
    path: typeof payload.path === 'string' ? payload.path : undefined,
    filePath: typeof payload.filePath === 'string' ? payload.filePath : undefined,
    text: typeof payload.text === 'string' ? payload.text : undefined
  }
}

export function resolveQuickOpsPathFormatTarget(
  request: QuickOpsPathFormatGetRequest
): string | null {
  const candidate = typeof request.path === 'string' ? request.path : request.filePath
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  if (typeof request.text === 'string') {
    return resolveFilePathTarget(request.text, { text: request.text, inputs: [] })
  }
  return null
}

export function resolveFlowPomodoroOptions(session: FlowSession): FlowPomodoroOptions {
  const data = session.payload.data
  if (typeof data !== 'object' || !data) {
    const parsed = typeof data === 'string' ? resolveTextPomodoroOptions(data) : null
    if (parsed) return parsed
    return {
      durationMs: typeof data === 'string' ? (parseDurationMs(data) ?? undefined) : undefined,
      mode: 'focus-only'
    }
  }

  const payload = data as Record<string, unknown>
  const text = readString(payload.text) ?? readString(payload.query)
  const parsed = text ? resolveTextPomodoroOptions(text) : null
  const durationMs =
    readPositiveNumber(payload.focusDurationMs) ??
    readPositiveNumber(payload.durationMs) ??
    readDurationVariant(payload, 'focusDuration') ??
    readDurationVariant(payload, 'duration') ??
    parsed?.durationMs ??
    (text ? (parseDurationMs(text) ?? undefined) : undefined)
  const breakDurationMs =
    readPositiveNumber(payload.breakDurationMs) ??
    readDurationVariant(payload, 'breakDuration') ??
    parsed?.breakDurationMs
  const cycles =
    readBoundedInteger(payload.cycles, 1, 12) ??
    readBoundedInteger(payload.pomodoroCycles, 1, 12) ??
    readBoundedInteger(payload.totalCycles, 1, 12) ??
    parsed?.cycles
  const longBreakDurationMs =
    readPositiveNumber(payload.longBreakDurationMs) ??
    readDurationVariant(payload, 'longBreakDuration') ??
    parsed?.longBreakDurationMs
  const longBreakEveryCycles =
    readBoundedInteger(payload.longBreakEveryCycles, 1, 12) ?? parsed?.longBreakEveryCycles
  const explicitMode =
    payload.mode === 'cycle' || payload.mode === 'focus-only' ? payload.mode : null
  const mode =
    explicitMode ??
    parsed?.mode ??
    (breakDurationMs || cycles || longBreakDurationMs || longBreakEveryCycles
      ? 'cycle'
      : 'focus-only')

  return {
    durationMs,
    breakDurationMs,
    cycles,
    longBreakDurationMs,
    longBreakEveryCycles,
    mode
  }
}

export function resolveFlowScreenCleanOptions(session: FlowSession): FlowScreenCleanOptions {
  const data = session.payload.data
  if (typeof data !== 'object' || !data) {
    return {
      durationMs: typeof data === 'string' ? (parseDurationMs(data) ?? undefined) : undefined,
      screenMode: typeof data === 'string' ? readScreenCleanMode(data) : undefined
    }
  }

  const payload = data as Record<string, unknown>
  const durationMs =
    readPositiveNumber(payload.durationMs) ??
    readDurationVariant(payload, 'duration') ??
    (typeof payload.text === 'string' ? (parseDurationMs(payload.text) ?? undefined) : undefined)
  const screenMode =
    readScreenCleanMode(payload.screenMode) ??
    readScreenCleanMode(payload.mode) ??
    readScreenCleanMode(payload.color) ??
    (typeof payload.text === 'string' ? readScreenCleanMode(payload.text) : undefined)

  return {
    durationMs,
    screenMode
  }
}

export function createStopwatchFlowState(session: QuickOpsSession | null): Record<string, unknown> {
  if (!session) return {}

  const elapsedMs = getSessionDisplayDurationMs(session)
  const lastLapMs = session.laps?.at(-1)
  return {
    elapsedMs,
    elapsedText: formatDuration(elapsedMs),
    paused: Boolean(session.pausedAt),
    lapCount: session.laps?.length ?? 0,
    lastLapMs,
    lastLapText: typeof lastLapMs === 'number' ? formatDuration(lastLapMs) : undefined
  }
}

export function resolveFlowDirectoryUsageOptions(session: FlowSession): { deep: boolean } {
  const data = session.payload?.data
  if (typeof data === 'string') {
    return { deep: readDirectoryUsageDeep(data) }
  }
  if (typeof data !== 'object' || !data) {
    return { deep: false }
  }

  const payload = data as Record<string, unknown>
  return {
    deep:
      payload.deep === true ||
      payload.recursive === true ||
      readDirectoryUsageDeep(payload.mode) ||
      readDirectoryUsageDeep(payload.text)
  }
}

export function resolveFlowNotificationRequest(session: FlowSession): FlowNotificationRequest {
  const data = session.payload.data
  if (typeof data !== 'object' || !data) {
    return {
      title: 'QuickOps',
      message: readBoundedText(data, 1000) ?? t('notifications.quickOps.flowFallbackBody'),
      level: 'info'
    }
  }

  const payload = data as Record<string, unknown>
  return {
    title: readBoundedText(payload.title, 120) ?? 'QuickOps',
    message:
      readBoundedText(payload.message, 1000) ??
      readBoundedText(payload.text, 1000) ??
      t('notifications.quickOps.flowFallbackBody'),
    level: readNotificationLevel(payload.level) ?? 'info',
    system: typeof payload.silent === 'boolean' ? { silent: payload.silent } : undefined
  }
}

export function resolveFlowClipboardPayload(session: FlowSession): FlowClipboardPayload | null {
  const data = session.payload.data
  if (typeof data !== 'object' || !data) {
    return readBoundedClipboardText(data)
  }

  const payload = data as Record<string, unknown>
  return (
    readBoundedClipboardText(payload.text) ??
    readBoundedClipboardText(payload.value) ??
    readBoundedClipboardText(payload.content)
  )
}

export function resolveFlowFormatTextRequest(session: FlowSession): QuickOpsFormatTextGetRequest {
  const data = session.payload.data
  if (typeof data === 'string') return { text: data }
  if (typeof data !== 'object' || !data) return {}

  const payload = data as Record<string, unknown>
  return {
    text: typeof payload.text === 'string' ? payload.text : undefined,
    value: typeof payload.value === 'string' ? payload.value : undefined,
    content: typeof payload.content === 'string' ? payload.content : undefined,
    mode: typeof payload.mode === 'string' ? payload.mode : undefined,
    format: typeof payload.format === 'string' ? payload.format : undefined
  }
}

export function resolveQuickOpsFormatTextPayload(
  request: QuickOpsFormatTextGetRequest
): FlowFormatTextPayload | null {
  const text =
    readBoundedFormatText(request.text) ??
    readBoundedFormatText(request.value) ??
    readBoundedFormatText(request.content)
  if (!text) return null

  return {
    ...text,
    mode: readFormatTextMode(request.mode) ?? readFormatTextMode(request.format) ?? 'snake'
  }
}

export function formatQuickOpsText(text: string, mode: QuickOpsFormatTextMode): string {
  if (mode === 'upper') return text.toLocaleUpperCase()
  if (mode === 'lower') return text.toLocaleLowerCase()

  const tokens = tokenizeFormatText(text)
  if (mode === 'camel') {
    return tokens
      .map((token, index) =>
        index === 0 ? token : `${token.charAt(0).toLocaleUpperCase()}${token.slice(1)}`
      )
      .join('')
  }

  return tokens.join(mode === 'snake' ? '_' : '-')
}

export function resolveFlowCommonDirectoryQuery(session: FlowSession): string {
  const data = session.payload.data
  if (typeof data === 'string') return data
  if (typeof data !== 'object' || !data) return ''

  const payload = data as Record<string, unknown>
  return (
    readString(payload.folder) ??
    readString(payload.directory) ??
    readString(payload.query) ??
    readString(payload.id) ??
    readString(payload.text) ??
    ''
  )
}

export function resolveFlowTempTextContent(session: FlowSession): string {
  const data = session.payload.data
  if (typeof data === 'string') return data
  if (typeof data !== 'object' || !data) return ''

  const payload = data as Record<string, unknown>
  return readString(payload.content) ?? readString(payload.text) ?? readString(payload.value) ?? ''
}

export function resolveFlowTempDirectoryName(session: FlowSession): string {
  const data = session.payload.data
  if (typeof data === 'string') return data
  if (typeof data !== 'object' || !data) return ''

  const payload = data as Record<string, unknown>
  return (
    readString(payload.directoryName) ?? readString(payload.name) ?? readString(payload.text) ?? ''
  )
}

export function resolveFlowPublicIpOptIn(session: FlowSession): boolean {
  const data = session.payload.data
  if (typeof data !== 'object' || !data) return false

  const payload = data as Record<string, unknown>
  return (
    payload.allowLookup === true ||
    payload.allowPublicIpLookup === true ||
    payload.optIn === true ||
    payload.confirmed === true
  )
}

function readPositiveNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return value
}

function resolveTextPomodoroOptions(text: string): FlowPomodoroOptions | null {
  const parsed = parseQuickOpsQuery(text)
  if (parsed?.action !== 'pomodoro-start') return null

  return {
    durationMs: parsed.durationMs,
    breakDurationMs: parsed.breakDurationMs,
    cycles: parsed.pomodoroCycles,
    longBreakDurationMs: parsed.pomodoroLongBreakMs,
    longBreakEveryCycles: parsed.pomodoroLongBreakEvery,
    mode:
      parsed.pomodoroMode ??
      (parsed.breakDurationMs ||
      parsed.pomodoroCycles ||
      parsed.pomodoroLongBreakMs ||
      parsed.pomodoroLongBreakEvery
        ? 'cycle'
        : 'focus-only')
  }
}

function readDurationVariant(
  payload: Record<string, unknown>,
  fieldPrefix: string
): number | undefined {
  const seconds = readPositiveNumber(payload[`${fieldPrefix}Seconds`])
  if (seconds) return seconds * 1000

  const minutes = readPositiveNumber(payload[`${fieldPrefix}Minutes`])
  if (minutes) return minutes * 60 * 1000

  return undefined
}

function readBoundedInteger(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined
  if (value < min || value > max) return undefined
  return value
}

function readScreenCleanMode(value: unknown): QuickOpsScreenCleanMode | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim().toLowerCase()
  if (text === 'black' || text.includes('黑色') || text.includes('黑底')) return 'black'
  if (text === 'white' || text.includes('白色') || text.includes('白底')) return 'white'
  if (text === 'red' || text.includes('红色') || text.includes('红屏')) return 'red'
  if (text === 'green' || text.includes('绿色') || text.includes('绿屏')) return 'green'
  if (text === 'blue' || text.includes('蓝色') || text.includes('蓝屏')) return 'blue'
  return undefined
}

function readDirectoryUsageDeep(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const text = value.trim().toLowerCase()
  return text === 'deep' || text === 'recursive' || text.includes('深度')
}

function readNotificationLevel(value: unknown): FlowNotificationLevel | undefined {
  if (value === 'info' || value === 'success' || value === 'warning' || value === 'error') {
    return value
  }
  return undefined
}

function readBoundedText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text) return undefined
  return text.length > maxLength ? text.slice(0, maxLength) : text
}

function readBoundedClipboardText(value: unknown): FlowClipboardPayload | null {
  if (typeof value !== 'string') return null
  if (value.length === 0) return null

  const maxLength = 16 * 1024
  return {
    text: value.length > maxLength ? value.slice(0, maxLength) : value,
    truncated: value.length > maxLength
  }
}

function readFormatTextMode(value: unknown): QuickOpsFormatTextMode | null {
  if (typeof value !== 'string') return null
  const mode = value.trim().toLowerCase()
  if (mode === 'upper' || mode === 'uppercase' || mode === '大写') return 'upper'
  if (mode === 'lower' || mode === 'lowercase' || mode === '小写') return 'lower'
  if (mode === 'camel' || mode === 'camelcase' || mode === '驼峰') return 'camel'
  if (mode === 'kebab' || mode === 'kebab-case' || mode === '短横线') return 'kebab'
  if (mode === 'snake' || mode === 'snake_case' || mode === '蛇形') return 'snake'
  return null
}

function readBoundedFormatText(value: unknown): Omit<FlowFormatTextPayload, 'mode'> | null {
  if (typeof value !== 'string') return null
  if (value.length === 0) return null

  const maxLength = 16 * 1024
  return {
    text: value.length > maxLength ? value.slice(0, maxLength) : value,
    truncated: value.length > maxLength
  }
}

function tokenizeFormatText(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Z0-9]+/i)
    .map((token) => token.trim().toLocaleLowerCase())
    .filter(Boolean)
}

function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
