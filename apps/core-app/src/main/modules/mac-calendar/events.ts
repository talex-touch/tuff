import { defineEvent } from '@talex-touch/utils/transport/event/builder'
import type {
  CalendarEventItem,
  MacCalendarResult,
  MacCalendarSettings,
  MacCalendarStateSnapshot,
  NextMeetingSummary
} from './types'

export interface MacCalendarScheduleRequest {
  forceRefresh?: boolean
}

export interface MacCalendarJoinResult {
  ok: boolean
  url?: string
  platform?: string
  reasonCode?: string
  message?: string
}

export interface MacCalendarCopyLinkResult {
  ok: boolean
  url?: string
  platform?: string
  reasonCode?: string
  message?: string
}

export const MacCalendarEvents = {
  getState: defineEvent('mac-calendar')
    .module('state')
    .event('get')
    .define<void, MacCalendarStateSnapshot>(),
  setSettings: defineEvent('mac-calendar')
    .module('settings')
    .event('set')
    .define<Partial<MacCalendarSettings>, MacCalendarStateSnapshot>(),
  getSchedule: defineEvent('mac-calendar')
    .module('schedule')
    .event('list')
    .define<MacCalendarScheduleRequest | undefined, MacCalendarResult<CalendarEventItem[]>>(),
  getNextMeeting: defineEvent('mac-calendar')
    .module('meeting')
    .event('next')
    .define<MacCalendarScheduleRequest | undefined, MacCalendarResult<NextMeetingSummary | null>>(),
  joinNextMeeting: defineEvent('mac-calendar')
    .module('meeting')
    .event('join-next')
    .define<void, MacCalendarJoinResult>(),
  copyMeetingLink: defineEvent('mac-calendar')
    .module('meeting')
    .event('copy-link')
    .define<{ eventId?: string } | undefined, MacCalendarCopyLinkResult>(),
  openPrivacySettings: defineEvent('mac-calendar')
    .module('permission')
    .event('open-settings')
    .define<void, { ok: boolean; reasonCode?: string }>()
} as const
