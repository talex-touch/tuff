import { validateExternalUrl } from '../../utils/external-url-policy'
import type {
  CalendarEventItem,
  CalendarMeetingLink,
  MeetingPlatform,
  MeetingTimingStatus,
  NextMeetingSummary,
  RawCalendarEventRecord
} from './types'

interface MeetingProviderRule {
  platform: MeetingPlatform
  label: string
  hostMatches: (hostname: string, pathname: string) => boolean
}

const MEETING_PROVIDER_RULES: readonly MeetingProviderRule[] = [
  {
    platform: 'zoom',
    label: 'Zoom',
    hostMatches: (host, pathname) =>
      (host === 'zoom.us' ||
        host.endsWith('.zoom.us') ||
        host === 'zoom.com' ||
        host.endsWith('.zoom.com')) &&
      (/^\/(?:j|my|w|s)\//i.test(pathname) || pathname.length > 1)
  },
  {
    platform: 'google-meet',
    label: 'Google Meet',
    hostMatches: (host, pathname) => host === 'meet.google.com' && pathname.length > 1
  },
  {
    platform: 'teams',
    label: 'Microsoft Teams',
    hostMatches: (host, pathname) =>
      (host === 'teams.microsoft.com' || host === 'teams.live.com') &&
      (/^\/l\/meetup-join\//i.test(pathname) || /^\/meet\//i.test(pathname))
  },
  {
    platform: 'feishu',
    label: 'Feishu / Lark',
    hostMatches: (host, pathname) =>
      (host === 'vc.feishu.cn' ||
        host === 'meetings.feishu.cn' ||
        host === 'vc.larksuite.com' ||
        host === 'meetings.larksuite.com') &&
      pathname.length > 1
  },
  {
    platform: 'tencent-meeting',
    label: 'Tencent Meeting',
    hostMatches: (host, pathname) =>
      (host === 'meeting.tencent.com' || host === 'voovmeeting.com') && pathname.length > 1
  },
  {
    platform: 'webex',
    label: 'Webex',
    hostMatches: (host, pathname) =>
      (host === 'webex.com' || host.endsWith('.webex.com')) &&
      /^\/(?:meet|join|e\.php)/i.test(pathname)
  }
]

const URL_CANDIDATE_PATTERN = /https?:\/\/[^\s<>"'`)\]]+/gi
const TRAILING_PUNCTUATION_PATTERN = /[.,;:!?'"\])>}]+$/
const STARTING_SOON_WINDOW_MS = 15 * 60_000
const MENU_BAR_MAX_TITLE_LENGTH = 28
const MAX_MEETING_TEXT_SCAN_LENGTH = 16_384

function sanitizeUrlCandidate(raw: string): string {
  return raw.trim().replace(TRAILING_PUNCTUATION_PATTERN, '')
}

function classifyMeetingUrl(rawUrl: string): CalendarMeetingLink | null {
  const cleaned = sanitizeUrlCandidate(rawUrl)
  if (!cleaned) return null

  const decision = validateExternalUrl(cleaned)
  if (!decision.allowed) return null
  if (decision.protocol !== 'https:' && decision.protocol !== 'http:') return null

  let parsed: URL
  try {
    parsed = new URL(decision.url)
  } catch {
    return null
  }

  // Reject URLs carrying embedded credentials (e.g. `https://user:pass@zoom.us/...`).
  if (parsed.username || parsed.password) {
    return null
  }

  const hostname = parsed.hostname.toLowerCase()
  const pathname = parsed.pathname

  for (const rule of MEETING_PROVIDER_RULES) {
    if (rule.hostMatches(hostname, pathname)) {
      return {
        url: parsed.toString(),
        platform: rule.platform,
        label: rule.label
      }
    }
  }

  return null
}

function extractCandidatesFromText(text: string | undefined): string[] {
  if (!text) return []
  const bounded =
    text.length > MAX_MEETING_TEXT_SCAN_LENGTH ? text.slice(0, MAX_MEETING_TEXT_SCAN_LENGTH) : text
  const matches = bounded.match(URL_CANDIDATE_PATTERN)
  return matches ? [...matches] : []
}

/**
 * Extracts the highest-confidence video-conference URL from an event's URL, location, or notes.
 * Rejects non-HTTP(S) schemes so untrusted calendar invites cannot smuggle `javascript:` or `file:` links.
 */
export function extractMeetingLink(
  event: Pick<RawCalendarEventRecord, 'url' | 'location' | 'notes'>
): CalendarMeetingLink | null {
  const orderedSources: Array<string | undefined> = [event.url, event.location, event.notes]
  for (const source of orderedSources) {
    if (!source) continue
    const direct = classifyMeetingUrl(source)
    if (direct) return direct

    for (const candidate of extractCandidatesFromText(source)) {
      const matched = classifyMeetingUrl(candidate)
      if (matched) return matched
    }
  }

  return null
}

export function enrichCalendarEvent(raw: RawCalendarEventRecord): CalendarEventItem {
  return {
    ...raw,
    meetingLink: extractMeetingLink(raw)
  }
}

export function formatDurationCompact(ms: number): string {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60_000))
  if (totalMinutes <= 0) return 'now'
  if (totalMinutes < 60) return `${totalMinutes}m`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours < 24) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  }
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`
}

export function formatMeetingCountdown(
  event: Pick<CalendarEventItem, 'startMs' | 'endMs'>,
  nowMs: number
): { status: MeetingTimingStatus; countdownLabel: string; startsInMs: number; endsInMs: number } {
  const startsInMs = event.startMs - nowMs
  const endsInMs = Math.max(0, event.endMs - nowMs)

  if (startsInMs <= 0 && endsInMs > 0) {
    const remaining = formatDurationCompact(endsInMs)
    return {
      status: 'in-progress',
      countdownLabel: remaining === 'now' ? 'Ending now' : `In progress · ${remaining} left`,
      startsInMs,
      endsInMs
    }
  }

  if (startsInMs <= 60_000) {
    return {
      status: 'starting-soon',
      countdownLabel: 'Starting now',
      startsInMs: Math.max(0, startsInMs),
      endsInMs
    }
  }

  const status: MeetingTimingStatus =
    startsInMs <= STARTING_SOON_WINDOW_MS ? 'starting-soon' : 'upcoming'
  return {
    status,
    countdownLabel: `In ${formatDurationCompact(startsInMs)}`,
    startsInMs,
    endsInMs
  }
}

export function formatMenuBarMeetingSummary(
  event: Pick<CalendarEventItem, 'title' | 'startMs' | 'endMs'>,
  nowMs: number
): string {
  const timing = formatMeetingCountdown(event, nowMs)
  const prefix =
    timing.status === 'in-progress'
      ? 'Now'
      : timing.startsInMs <= 60_000
        ? 'Now'
        : formatDurationCompact(timing.startsInMs)
  const cleanTitle = event.title.trim().replace(/\s+/g, ' ') || 'Meeting'
  const full = `${prefix} · ${cleanTitle}`
  if (full.length <= MENU_BAR_MAX_TITLE_LENGTH) {
    return full
  }
  return `${full.slice(0, MENU_BAR_MAX_TITLE_LENGTH - 1).trimEnd()}…`
}

export interface SelectNextMeetingOptions {
  requireMeetingLink?: boolean
  nowMs?: number
}

/**
 * Selects the most actionable active or upcoming timed calendar event.
 * Active meetings still in progress take precedence over later meetings; among upcoming events
 * the earliest start time wins.
 */
export function selectNextMeeting(
  events: readonly CalendarEventItem[],
  options: SelectNextMeetingOptions = {}
): NextMeetingSummary | null {
  const nowMs = options.nowMs ?? Date.now()
  const requireMeetingLink = options.requireMeetingLink === true

  const candidates = events
    .filter((event) => {
      if (event.isAllDay) return false
      if (event.endMs <= nowMs) return false
      if (requireMeetingLink && !event.meetingLink) return false
      return true
    })
    .sort((a, b) => {
      const aActive = a.startMs <= nowMs && a.endMs > nowMs
      const bActive = b.startMs <= nowMs && b.endMs > nowMs
      if (aActive !== bActive) return aActive ? -1 : 1
      if (a.startMs !== b.startMs) return a.startMs - b.startMs
      return a.endMs - b.endMs
    })

  const chosen = candidates[0]
  if (!chosen) return null

  const timing = formatMeetingCountdown(chosen, nowMs)
  return {
    event: chosen,
    startsInMs: timing.startsInMs,
    endsInMs: timing.endsInMs,
    status: timing.status,
    countdownLabel: timing.countdownLabel,
    menuBarTitle: formatMenuBarMeetingSummary(chosen, nowMs)
  }
}

export function formatEventTimeRange(
  event: Pick<CalendarEventItem, 'startMs' | 'endMs' | 'isAllDay'>,
  locale?: string
): string {
  if (event.isAllDay) return 'All day'
  try {
    const formatter = new Intl.DateTimeFormat(locale || undefined, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
    return `${formatter.format(new Date(event.startMs))}–${formatter.format(new Date(event.endMs))}`
  } catch {
    return `${new Date(event.startMs).toISOString().slice(11, 16)}–${new Date(event.endMs).toISOString().slice(11, 16)}`
  }
}
