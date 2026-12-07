export type MacCalendarStatus =
  | 'supported'
  | 'disabled'
  | 'permission_required'
  | 'unsupported'
  | 'error'

export type MacCalendarPermissionState =
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'not_determined'
  | 'write_only'
  | 'unsupported'
  | 'unknown'

export type MeetingPlatform =
  | 'zoom'
  | 'google-meet'
  | 'teams'
  | 'feishu'
  | 'tencent-meeting'
  | 'webex'
  | 'other'

export interface CalendarMeetingLink {
  url: string
  platform: MeetingPlatform
  label: string
}

export interface RawCalendarEventRecord {
  id: string
  title: string
  calendarName: string
  startMs: number
  endMs: number
  isAllDay: boolean
  location?: string
  notes?: string
  url?: string
}

export interface CalendarEventItem extends RawCalendarEventRecord {
  meetingLink: CalendarMeetingLink | null
}

export type MeetingTimingStatus = 'in-progress' | 'starting-soon' | 'upcoming'

export interface NextMeetingSummary {
  event: CalendarEventItem
  startsInMs: number
  endsInMs: number
  status: MeetingTimingStatus
  countdownLabel: string
  menuBarTitle: string
}

export interface MacCalendarSettings {
  enabled: boolean
  showInMenuBar: boolean
  lookaheadHours: number
  cacheTtlMs: number
  refreshIntervalMs: number
}

export const MAC_CALENDAR_STORAGE_KEY = 'mac-calendar-settings'

export const DEFAULT_MAC_CALENDAR_SETTINGS: Readonly<MacCalendarSettings> = Object.freeze({
  enabled: false,
  showInMenuBar: false,
  lookaheadHours: 24,
  cacheTtlMs: 60_000,
  refreshIntervalMs: 30_000
})

export const MIN_CALENDAR_LOOKAHEAD_HOURS = 1
export const MAX_CALENDAR_LOOKAHEAD_HOURS = 168
export const MIN_CALENDAR_CACHE_TTL_MS = 10_000
export const MAX_CALENDAR_CACHE_TTL_MS = 15 * 60_000
export const MIN_CALENDAR_REFRESH_INTERVAL_MS = 15_000
export const MAX_CALENDAR_REFRESH_INTERVAL_MS = 5 * 60_000

export type MacCalendarResult<T> =
  | {
      ok: true
      status: 'supported'
      data: T
      cached: boolean
      fetchedAt: number
    }
  | {
      ok: false
      status: Exclude<MacCalendarStatus, 'supported'>
      reasonCode: string
      message: string
      permissionState?: MacCalendarPermissionState
      recoveryHint?: string
    }

export interface MacCalendarStateSnapshot {
  platform: NodeJS.Platform
  supported: boolean
  settings: MacCalendarSettings
  permissionState: MacCalendarPermissionState
  cachedEventCount: number
  lastFetchedAt: number | null
  nextMeeting: NextMeetingSummary | null
  menuBarTitle: string | null
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(max, Math.max(min, Math.floor(value)))
}

export function normalizeMacCalendarSettings(raw: unknown): MacCalendarSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_MAC_CALENDAR_SETTINGS }
  }
  const record = raw as Record<string, unknown>
  const enabled = record.enabled === true
  return {
    enabled,
    showInMenuBar: enabled && record.showInMenuBar === true,
    lookaheadHours: clampInteger(
      record.lookaheadHours,
      DEFAULT_MAC_CALENDAR_SETTINGS.lookaheadHours,
      MIN_CALENDAR_LOOKAHEAD_HOURS,
      MAX_CALENDAR_LOOKAHEAD_HOURS
    ),
    cacheTtlMs: clampInteger(
      record.cacheTtlMs,
      DEFAULT_MAC_CALENDAR_SETTINGS.cacheTtlMs,
      MIN_CALENDAR_CACHE_TTL_MS,
      MAX_CALENDAR_CACHE_TTL_MS
    ),
    refreshIntervalMs: clampInteger(
      record.refreshIntervalMs,
      DEFAULT_MAC_CALENDAR_SETTINGS.refreshIntervalMs,
      MIN_CALENDAR_REFRESH_INTERVAL_MS,
      MAX_CALENDAR_REFRESH_INTERVAL_MS
    )
  }
}
