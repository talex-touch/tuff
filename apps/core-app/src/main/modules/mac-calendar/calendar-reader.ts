import { execFile } from 'node:child_process'
import process from 'node:process'
import { enrichCalendarEvent } from './meeting-link-extractor'
import type {
  CalendarEventItem,
  MacCalendarPermissionState,
  MacCalendarResult,
  MacCalendarSettings,
  RawCalendarEventRecord
} from './types'

export const CALENDAR_EXEC_TIMEOUT_MS = 3_500
export const CALENDAR_EXEC_MAX_BUFFER = 2 * 1024 * 1024
export const CALENDAR_MAX_EVENTS = 100
export const MAC_CALENDAR_PRIVACY_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars'

/**
 * Static JXA EventKit reader script.
 *
 * Security & responsiveness invariants:
 * - Zero dynamic code interpolation: window bounds and event limits arrive strictly via `run(argv)`.
 * - Fail-closed permission check: inspects `EKEventStore.authorizationStatusForEntityType` first
 *   and returns immediately without prompting if Calendar access is not already granted.
 * - Executed asynchronously via `execFile('osascript', ...)` with bounded timeout and buffer so
 *   the Electron main thread never blocks.
 */
export const EVENTKIT_JXA_READ_SCRIPT = [
  'ObjC.import("EventKit");',
  'ObjC.import("Foundation");',
  'function run(argv) {',
  '  var nowMs = Number(argv[0] || Date.now());',
  '  var endMs = Number(argv[1] || (nowMs + 86400000));',
  '  var maxEvents = Math.max(1, Math.min(200, Number(argv[2] || 100)));',
  '  var status = Number($.EKEventStore.authorizationStatusForEntityType($.EKEntityTypeEvent));',
  '  if (status !== 3) {',
  '    var map = { 0: "not_determined", 1: "restricted", 2: "denied", 4: "write_only" };',
  '    return JSON.stringify({ permission: map[status] || "unknown", events: [] });',
  '  }',
  '  var store = $.EKEventStore.alloc.init;',
  '  var startDate = $.NSDate.dateWithTimeIntervalSince1970(nowMs / 1000);',
  '  var endDate = $.NSDate.dateWithTimeIntervalSince1970(endMs / 1000);',
  '  var predicate = store.predicateForEventsWithStartDateEndDateCalendars(startDate, endDate, $());',
  '  var nsEvents = store.eventsMatchingPredicate(predicate);',
  '  var items = [];',
  '  var count = nsEvents ? Number(nsEvents.count) : 0;',
  '  for (var i = 0; i < count && items.length < maxEvents; i++) {',
  '    var ev = nsEvents.objectAtIndex(i);',
  '    if (!ev) continue;',
  '    if (Number(ev.status) === 3) continue;',
  '    var evStart = Math.round(Number(ev.startDate.timeIntervalSince1970) * 1000);',
  '    var evEnd = Math.round(Number(ev.endDate.timeIntervalSince1970) * 1000);',
  '    var idVal = ev.eventIdentifier ? ObjC.unwrap(ev.eventIdentifier) : ("ev-" + i + "-" + evStart);',
  '    var titleVal = ev.title ? ObjC.unwrap(ev.title) : "Untitled Event";',
  '    var calVal = (ev.calendar && ev.calendar.title) ? ObjC.unwrap(ev.calendar.title) : "Calendar";',
  '    var locVal = ev.location ? ObjC.unwrap(ev.location) : undefined;',
  '    var notesVal = ev.notes ? ObjC.unwrap(ev.notes) : undefined;',
  '    var urlVal = (ev.URL && ev.URL.absoluteString) ? ObjC.unwrap(ev.URL.absoluteString) : undefined;',
  '    items.push({',
  '      id: String(idVal),',
  '      title: String(titleVal),',
  '      calendarName: String(calVal),',
  '      startMs: evStart,',
  '      endMs: evEnd,',
  '      isAllDay: Boolean(ev.allDay),',
  '      location: locVal ? String(locVal).slice(0, 1024) : undefined,',
  '      notes: notesVal ? String(notesVal).slice(0, 4096) : undefined,',
  '      url: urlVal ? String(urlVal).slice(0, 2048) : undefined',
  '    });',
  '  }',
  '  items.sort(function(a, b) { return a.startMs - b.startMs; });',
  '  return JSON.stringify({ permission: "granted", events: items });',
  '}'
].join('\n')

export interface ExecFileCommandResult {
  stdout: string
  stderr: string
}

export type CalendarExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; killSignal: NodeJS.Signals }
) => Promise<ExecFileCommandResult>

export interface MacCalendarReaderDeps {
  platform?: NodeJS.Platform
  execFileFn?: CalendarExecFileFn
  now?: () => number
  timeoutMs?: number
  maxEvents?: number
}

interface ParsedJxaPayload {
  permission: MacCalendarPermissionState
  events: RawCalendarEventRecord[]
}

interface CacheEntry {
  events: CalendarEventItem[]
  fetchedAt: number
  lookaheadHours: number
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; killSignal: NodeJS.Signals }
): Promise<ExecFileCommandResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        killSignal: options.killSignal,
        encoding: 'utf8'
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error)
          return
        }
        resolve({
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          stderr: typeof stderr === 'string' ? stderr : String(stderr ?? '')
        })
      }
    )
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizePermissionState(value: unknown): MacCalendarPermissionState {
  switch (value) {
    case 'granted':
    case 'denied':
    case 'restricted':
    case 'not_determined':
    case 'write_only':
    case 'unsupported':
      return value
    default:
      return 'unknown'
  }
}

function normalizeRawEvent(value: unknown): RawCalendarEventRecord | null {
  if (!isRecord(value)) return null
  const id = typeof value.id === 'string' && value.id.trim() ? value.id.trim() : null
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  const calendarName =
    typeof value.calendarName === 'string' && value.calendarName.trim()
      ? value.calendarName.trim()
      : 'Calendar'
  const startMs =
    typeof value.startMs === 'number' && Number.isFinite(value.startMs) ? value.startMs : null
  const endMs = typeof value.endMs === 'number' && Number.isFinite(value.endMs) ? value.endMs : null
  if (!id || startMs === null || endMs === null) return null

  return {
    id,
    title: title || 'Untitled Event',
    calendarName,
    startMs,
    endMs: Math.max(startMs, endMs),
    isAllDay: value.isAllDay === true,
    location:
      typeof value.location === 'string' && value.location.trim()
        ? value.location.trim()
        : undefined,
    notes: typeof value.notes === 'string' && value.notes.trim() ? value.notes.trim() : undefined,
    url: typeof value.url === 'string' && value.url.trim() ? value.url.trim() : undefined
  }
}

export function parseEventKitJxaOutput(rawOutput: string): ParsedJxaPayload | null {
  const trimmed = rawOutput.trim()
  if (!trimmed) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }

  if (!isRecord(parsed)) return null
  const permission = normalizePermissionState(parsed.permission)
  const rawEvents = Array.isArray(parsed.events) ? parsed.events : []
  const events: RawCalendarEventRecord[] = []
  for (const candidate of rawEvents) {
    const normalized = normalizeRawEvent(candidate)
    if (normalized) events.push(normalized)
  }

  return { permission, events }
}

function classifyExecError(error: unknown): { reasonCode: string; message: string } {
  if (isRecord(error)) {
    if (error.killed === true || error.signal === 'SIGTERM' || error.code === 'ETIMEDOUT') {
      return {
        reasonCode: 'MAC_CALENDAR_READ_TIMEOUT',
        message: 'Timed out while reading macOS Calendar events.'
      }
    }
    if (error.code === 'ENOENT') {
      return {
        reasonCode: 'MAC_CALENDAR_HELPER_UNAVAILABLE',
        message: 'macOS osascript helper is unavailable.'
      }
    }
  }
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown error')
  return {
    reasonCode: 'MAC_CALENDAR_READ_FAILED',
    message: message || 'Failed to read macOS Calendar events.'
  }
}

export class MacCalendarReader {
  private readonly platform: NodeJS.Platform
  private readonly execFileFn: CalendarExecFileFn
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly maxEvents: number

  private cache: CacheEntry | null = null
  private inFlight: Promise<MacCalendarResult<CalendarEventItem[]>> | null = null
  private lastPermissionState: MacCalendarPermissionState

  constructor(deps: MacCalendarReaderDeps = {}) {
    this.platform = deps.platform ?? process.platform
    this.execFileFn = deps.execFileFn ?? defaultExecFile
    this.now = deps.now ?? Date.now
    this.timeoutMs = deps.timeoutMs ?? CALENDAR_EXEC_TIMEOUT_MS
    this.maxEvents = deps.maxEvents ?? CALENDAR_MAX_EVENTS
    this.lastPermissionState = this.platform === 'darwin' ? 'unknown' : 'unsupported'
  }

  isSupportedPlatform(): boolean {
    return this.platform === 'darwin'
  }

  getPlatform(): NodeJS.Platform {
    return this.platform
  }

  getPermissionState(): MacCalendarPermissionState {
    return this.lastPermissionState
  }

  getCachedEvents(): { events: CalendarEventItem[]; fetchedAt: number } | null {
    if (!this.cache) return null
    return {
      events: [...this.cache.events],
      fetchedAt: this.cache.fetchedAt
    }
  }

  invalidateCache(): void {
    this.cache = null
  }

  async readUpcomingEvents(
    settings: MacCalendarSettings,
    options: { forceRefresh?: boolean } = {}
  ): Promise<MacCalendarResult<CalendarEventItem[]>> {
    if (!this.isSupportedPlatform()) {
      this.lastPermissionState = 'unsupported'
      return {
        ok: false,
        status: 'unsupported',
        reasonCode: 'MAC_CALENDAR_UNSUPPORTED_PLATFORM',
        message: `Native macOS Calendar is not supported on ${this.platform}.`,
        permissionState: 'unsupported'
      }
    }

    if (!settings.enabled) {
      return {
        ok: false,
        status: 'disabled',
        reasonCode: 'MAC_CALENDAR_DISABLED',
        message: 'Native macOS Calendar integration is disabled (opt-in required).',
        recoveryHint:
          'Enable macOS Calendar integration in Tuff settings to view upcoming meetings.'
      }
    }

    const currentMs = this.now()
    if (
      !options.forceRefresh &&
      this.cache &&
      this.cache.lookaheadHours === settings.lookaheadHours &&
      currentMs - this.cache.fetchedAt < settings.cacheTtlMs
    ) {
      return {
        ok: true,
        status: 'supported',
        data: [...this.cache.events],
        cached: true,
        fetchedAt: this.cache.fetchedAt
      }
    }

    if (this.inFlight && !options.forceRefresh) {
      return await this.inFlight
    }

    const runFetch = this.executeEventKitRead(settings)
    this.inFlight = runFetch
    try {
      return await runFetch
    } finally {
      if (this.inFlight === runFetch) {
        this.inFlight = null
      }
    }
  }

  private async executeEventKitRead(
    settings: MacCalendarSettings
  ): Promise<MacCalendarResult<CalendarEventItem[]>> {
    const startMs = this.now()
    const endMs = startMs + settings.lookaheadHours * 60 * 60 * 1000
    // Look 15 minutes back so a meeting currently in progress is included.
    const windowStartMs = startMs - 15 * 60_000

    let result: ExecFileCommandResult
    try {
      result = await this.execFileFn(
        'osascript',
        [
          '-l',
          'JavaScript',
          '-e',
          EVENTKIT_JXA_READ_SCRIPT,
          String(windowStartMs),
          String(endMs),
          String(this.maxEvents)
        ],
        {
          timeout: this.timeoutMs,
          maxBuffer: CALENDAR_EXEC_MAX_BUFFER,
          killSignal: 'SIGTERM'
        }
      )
    } catch (error) {
      const classified = classifyExecError(error)
      return {
        ok: false,
        status: 'error',
        reasonCode: classified.reasonCode,
        message: classified.message,
        permissionState: this.lastPermissionState
      }
    }

    const payload = parseEventKitJxaOutput(result.stdout)
    if (!payload) {
      return {
        ok: false,
        status: 'error',
        reasonCode: 'MAC_CALENDAR_INVALID_RESPONSE',
        message: 'Failed to parse EventKit calendar response.',
        permissionState: this.lastPermissionState
      }
    }

    this.lastPermissionState = payload.permission
    if (payload.permission !== 'granted') {
      this.cache = null
      return {
        ok: false,
        status: 'permission_required',
        reasonCode: 'MAC_CALENDAR_PERMISSION_REQUIRED',
        message: `macOS Calendar access is ${payload.permission}.`,
        permissionState: payload.permission,
        recoveryHint:
          'Grant Calendar access to Tuff in System Settings > Privacy & Security > Calendars.'
      }
    }

    const enriched = payload.events.map(enrichCalendarEvent)
    const fetchedAt = this.now()
    this.cache = {
      events: enriched,
      fetchedAt,
      lookaheadHours: settings.lookaheadHours
    }

    return {
      ok: true,
      status: 'supported',
      data: [...enriched],
      cached: false,
      fetchedAt
    }
  }
}
