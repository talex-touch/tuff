import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter,
  LauncherWidgetAgendaItem
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { MacCalendarCopyLinkResult, MacCalendarJoinResult } from '../../mac-calendar/events'
import type {
  CalendarEventItem,
  MacCalendarResult,
  MacCalendarSettings,
  MeetingPlatform
} from '../../mac-calendar/types'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'
import {
  formatEventTimeRange,
  formatMeetingCountdown,
  selectNextMeeting
} from '../../mac-calendar/meeting-link-extractor'
import { openValidatedExternalUrl } from '../../../utils/external-url-policy'
import { sanitizeInlineText } from '../text-utils'

const AGENDA_MAX_VISIBLE_PER_PAGE = 2
const MASKED_PLACEHOLDER = '••••••'

export interface AgendaCalendarBackend {
  getSchedule: (options?: {
    forceRefresh?: boolean
  }) => Promise<MacCalendarResult<CalendarEventItem[]>>
  joinNextMeeting: () => Promise<MacCalendarJoinResult>
  copyMeetingLink: (eventId?: string) => Promise<MacCalendarCopyLinkResult>
  openPrivacySettings: () => Promise<{ ok: boolean; reasonCode?: string }>
  enableCalendar: () => Promise<void> | void
}

export interface AgendaAdapterDeps {
  backend?: AgendaCalendarBackend
  openExternal?: (url: string) => Promise<void>
  now?: () => number
}

async function defaultOpenExternalUrl(url: string): Promise<void> {
  const { shell } = await import('electron')
  await shell.openExternal(url)
}

function createDefaultAgendaBackend(): AgendaCalendarBackend {
  return {
    async getSchedule(options) {
      const { macCalendarModule } = await import('../../mac-calendar')
      return await macCalendarModule.getSchedule(options)
    },
    async joinNextMeeting() {
      const { macCalendarModule } = await import('../../mac-calendar')
      return await macCalendarModule.joinNextMeeting()
    },
    async copyMeetingLink(eventId) {
      const { macCalendarModule } = await import('../../mac-calendar')
      return await macCalendarModule.copyMeetingLink(eventId)
    },
    async openPrivacySettings() {
      const { macCalendarModule } = await import('../../mac-calendar')
      return await macCalendarModule.openPrivacySettings()
    },
    async enableCalendar() {
      const { macCalendarModule } = await import('../../mac-calendar')
      const patch: Partial<MacCalendarSettings> = { enabled: true }
      macCalendarModule.updateSettings(patch)
    }
  }
}

function mapMeetingProvider(
  platform: MeetingPlatform | undefined
): LauncherWidgetAgendaItem['meetingProvider'] {
  switch (platform) {
    case 'zoom':
      return 'zoom'
    case 'google-meet':
      return 'meet'
    case 'teams':
      return 'teams'
    case 'feishu':
      return 'feishu'
    case 'webex':
      return 'webex'
    case 'tencent-meeting':
    case 'other':
      return 'other'
    default:
      return undefined
  }
}

function sortUpcomingEvents(
  events: readonly CalendarEventItem[],
  nowMs: number
): CalendarEventItem[] {
  return events
    .filter((event) => !event.isAllDay && event.endMs > nowMs)
    .sort((a, b) => {
      const aActive = a.startMs <= nowMs && a.endMs > nowMs
      const bActive = b.startMs <= nowMs && b.endMs > nowMs
      if (aActive !== bActive) return aActive ? -1 : 1
      if (a.startMs !== b.startMs) return a.startMs - b.startMs
      return a.endMs - b.endMs
    })
}

export function createAgendaAdapter(deps: AgendaAdapterDeps = {}): LauncherWidgetAdapter<'agenda'> {
  const backend = deps.backend ?? createDefaultAgendaBackend()
  const openExternal = deps.openExternal ?? defaultOpenExternalUrl
  const now = deps.now ?? Date.now

  return defineLauncherWidget({
    widgetType: 'agenda',
    checkAvailability(platform) {
      if (platform !== 'darwin') {
        return {
          availability: 'unsupported',
          reasonKey: 'corebox.widgets.unavailable.agendaUnsupportedPlatform'
        }
      }
      return { availability: 'available' }
    },
    async readSnapshot(ctx) {
      const timestamp = now()
      if (ctx.platform !== 'darwin') {
        return createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'agenda',
          source: 'builtin',
          status: 'unavailable',
          reasonCode: 'UNSUPPORTED_PLATFORM',
          reasonMessageKey: 'corebox.widgets.unavailable.agendaUnsupportedPlatform',
          updatedAt: timestamp
        })
      }

      let schedule: MacCalendarResult<CalendarEventItem[]>
      try {
        schedule = await backend.getSchedule()
      } catch {
        return createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'agenda',
          source: 'builtin',
          status: 'degraded',
          reasonCode: 'MAC_CALENDAR_READ_FAILED',
          reasonMessageKey: 'corebox.widgets.degraded.calendarReadFailed',
          ctaActionId: 'refresh',
          ctaLabelKey: 'corebox.widgets.actions.refresh',
          updatedAt: timestamp
        })
      }

      if (!schedule.ok) {
        if (schedule.status === 'unsupported') {
          return createStatusWidgetSnapshot({
            cardId: ctx.cardId,
            widgetType: 'agenda',
            source: 'builtin',
            status: 'unavailable',
            reasonCode: schedule.reasonCode,
            reasonMessageKey: 'corebox.widgets.unavailable.agendaUnsupportedPlatform',
            updatedAt: timestamp
          })
        }
        if (schedule.status === 'disabled') {
          return createStatusWidgetSnapshot({
            cardId: ctx.cardId,
            widgetType: 'agenda',
            source: 'builtin',
            status: 'unavailable',
            reasonCode: schedule.reasonCode,
            reasonMessageKey: 'corebox.widgets.unavailable.calendarDisabled',
            ctaActionId: 'enable-calendar',
            ctaLabelKey: 'corebox.widgets.actions.enableCalendar',
            updatedAt: timestamp
          })
        }
        if (schedule.status === 'permission_required') {
          return createStatusWidgetSnapshot({
            cardId: ctx.cardId,
            widgetType: 'agenda',
            source: 'builtin',
            status: 'permission-required',
            reasonCode: schedule.reasonCode,
            reasonMessageKey: 'corebox.widgets.permission.calendarRequired',
            ctaActionId: 'open-calendar-settings',
            ctaLabelKey: 'corebox.widgets.actions.openCalendarSettings',
            updatedAt: timestamp
          })
        }
        return createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'agenda',
          source: 'builtin',
          status: 'degraded',
          reasonCode: schedule.reasonCode,
          reasonMessageKey: 'corebox.widgets.degraded.calendarReadFailed',
          ctaActionId: 'refresh',
          ctaLabelKey: 'corebox.widgets.actions.refresh',
          updatedAt: timestamp
        })
      }

      const upcoming = sortUpcomingEvents(schedule.data, timestamp)
      if (upcoming.length === 0) {
        return {
          cardId: ctx.cardId,
          widgetType: 'agenda',
          status: 'empty',
          updatedAt: timestamp,
          pageIndex: 0,
          pageCount: 1,
          body: {
            kind: 'agenda',
            items: [],
            emptyMessageKey: 'corebox.widgets.body.noUpcomingEvents'
          },
          primaryAction: {
            id: 'refresh',
            labelKey: 'corebox.widgets.actions.refresh'
          },
          actions: [
            {
              id: 'refresh',
              labelKey: 'corebox.widgets.actions.refresh',
              icon: 'i-ri-refresh-line'
            }
          ]
        }
      }

      const pageCount = upcoming.length
      const safePage = ((Math.floor(ctx.pageIndex) % pageCount) + pageCount) % pageCount
      const windowEvents = upcoming.slice(safePage, safePage + AGENDA_MAX_VISIBLE_PER_PAGE)
      const focused =
        windowEvents[0] ?? selectNextMeeting(upcoming, { nowMs: timestamp })?.event ?? upcoming[0]!

      const items: LauncherWidgetAgendaItem[] = windowEvents.map((event, idx) => {
        const timing = formatMeetingCountdown(event, timestamp)
        const provider = mapMeetingProvider(event.meetingLink?.platform)
        const safeId = sanitizeInlineText(event.id, 120) || `event-${safePage + idx + 1}`
        const safeTitle = sanitizeInlineText(event.title, 120) || safeId
        const safeCalendarName = sanitizeInlineText(event.calendarName, 120)
        const safeTimeText =
          sanitizeInlineText(formatEventTimeRange(event, ctx.locale), 120) || '--:--'
        const safeCountdown = sanitizeInlineText(timing.countdownLabel, 64)
        return {
          id: safeId,
          title: ctx.maskTitles ? MASKED_PLACEHOLDER : safeTitle,
          ...(ctx.maskTitles ? { maskedTitleKey: 'corebox.widgets.labels.maskedMeeting' } : {}),
          timeText: safeTimeText,
          ...(safeCountdown ? { countdownText: safeCountdown } : {}),
          ...(!ctx.maskTitles && safeCalendarName ? { calendarName: safeCalendarName } : {}),
          ...(provider ? { meetingProvider: provider } : {}),
          hasMeetingLink: Boolean(event.meetingLink),
          inProgress: timing.status === 'in-progress'
        }
      })

      const hasLink = Boolean(focused.meetingLink)
      const actions: LauncherWidgetActionDescriptor[] = [
        ...(hasLink
          ? [
              {
                id: 'join-meeting',
                labelKey: 'corebox.widgets.actions.joinMeeting',
                icon: 'i-ri-video-chat-line',
                payload: { eventId: focused.id }
              },
              {
                id: 'copy-meeting-link',
                labelKey: 'corebox.widgets.actions.copyMeetingLink',
                icon: 'i-ri-link',
                payload: { eventId: focused.id }
              }
            ]
          : []),
        {
          id: 'refresh',
          labelKey: 'corebox.widgets.actions.refresh',
          icon: 'i-ri-refresh-line'
        },
        {
          id: 'open-calendar-settings',
          labelKey: 'corebox.widgets.actions.openCalendarSettings',
          icon: 'i-ri-shield-keyhole-line'
        }
      ]

      return {
        cardId: ctx.cardId,
        widgetType: 'agenda',
        status: 'ready',
        updatedAt: timestamp,
        pageIndex: safePage,
        pageCount,
        body: {
          kind: 'agenda',
          items
        },
        primaryAction: hasLink
          ? {
              id: 'join-meeting',
              labelKey: 'corebox.widgets.actions.joinMeeting',
              payload: { eventId: focused.id }
            }
          : { id: 'refresh', labelKey: 'corebox.widgets.actions.refresh' },
        actions
      }
    },
    async invokeAction(ctx, actionId, payload) {
      if (ctx.platform !== 'darwin') {
        return {
          ok: false,
          code: 'UNSUPPORTED_PLATFORM',
          messageKey: 'corebox.widgets.unavailable.agendaUnsupportedPlatform'
        }
      }

      if (actionId === 'join-meeting') {
        const eventId =
          typeof payload?.eventId === 'string' && payload.eventId.trim()
            ? payload.eventId.trim()
            : undefined

        if (eventId) {
          let schedule: MacCalendarResult<CalendarEventItem[]>
          try {
            schedule = await backend.getSchedule()
          } catch {
            return {
              ok: false,
              code: 'MAC_CALENDAR_READ_FAILED',
              messageKey: 'corebox.widgets.feedback.actionFailed'
            }
          }

          if (!schedule.ok) {
            return {
              ok: false,
              code: schedule.reasonCode ?? 'JOIN_FAILED',
              messageKey: 'corebox.widgets.feedback.actionFailed'
            }
          }

          const upcoming = sortUpcomingEvents(schedule.data, now())
          const targetEvent = upcoming.find((event) => event.id === eventId)
          const rawUrl = targetEvent?.meetingLink?.url
          if (!rawUrl) {
            return {
              ok: false,
              code: 'MAC_CALENDAR_NO_MEETING_LINK',
              messageKey: 'corebox.widgets.feedback.noMeetingLink'
            }
          }

          let parsed: URL
          try {
            parsed = new URL(rawUrl.trim())
          } catch {
            return {
              ok: false,
              code: 'MAC_CALENDAR_URL_INVALID_URL',
              messageKey: 'corebox.widgets.feedback.actionFailed'
            }
          }
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return {
              ok: false,
              code: 'MAC_CALENDAR_URL_BLOCKED_PROTOCOL',
              messageKey: 'corebox.widgets.feedback.actionFailed'
            }
          }
          if (parsed.username || parsed.password) {
            return {
              ok: false,
              code: 'MAC_CALENDAR_URL_CREDENTIALS_DISALLOWED',
              messageKey: 'corebox.widgets.feedback.actionFailed'
            }
          }

          try {
            const decision = await openValidatedExternalUrl(parsed.toString(), {
              opener: openExternal
            })
            if (!decision.allowed) {
              return {
                ok: false,
                code: 'MAC_CALENDAR_URL_BLOCKED',
                messageKey: 'corebox.widgets.feedback.actionFailed'
              }
            }
            return { ok: true, closeCoreBox: true }
          } catch {
            return {
              ok: false,
              code: 'MAC_CALENDAR_OPEN_URL_FAILED',
              messageKey: 'corebox.widgets.feedback.actionFailed'
            }
          }
        }

        const result = await backend.joinNextMeeting()
        if (result.ok) {
          return { ok: true, closeCoreBox: true }
        }
        return {
          ok: false,
          code: result.reasonCode ?? 'JOIN_FAILED',
          messageKey:
            result.reasonCode === 'MAC_CALENDAR_NO_UPCOMING_MEETING_LINK'
              ? 'corebox.widgets.feedback.noMeetingLink'
              : 'corebox.widgets.feedback.actionFailed'
        }
      }

      if (actionId === 'copy-meeting-link') {
        const eventId = typeof payload?.eventId === 'string' ? payload.eventId : undefined
        const result = await backend.copyMeetingLink(eventId)
        if (result.ok) {
          return { ok: true, messageKey: 'corebox.widgets.feedback.copied' }
        }
        return {
          ok: false,
          code: result.reasonCode ?? 'COPY_LINK_FAILED',
          messageKey:
            result.reasonCode === 'MAC_CALENDAR_NO_MEETING_LINK'
              ? 'corebox.widgets.feedback.noMeetingLink'
              : 'corebox.widgets.feedback.actionFailed'
        }
      }

      if (actionId === 'enable-calendar') {
        await backend.enableCalendar()
        return { ok: true, messageKey: 'corebox.widgets.feedback.calendarEnabled' }
      }

      if (actionId === 'open-calendar-settings') {
        const result = await backend.openPrivacySettings()
        return result.ok
          ? {
              ok: true,
              closeCoreBox: true,
              messageKey: 'corebox.widgets.feedback.calendarPermissionOpened'
            }
          : {
              ok: false,
              code: result.reasonCode ?? 'OPEN_SETTINGS_FAILED',
              messageKey: 'corebox.widgets.feedback.actionFailed'
            }
      }

      if (actionId === 'refresh') {
        await backend.getSchedule({ forceRefresh: true })
        return { ok: true, messageKey: 'corebox.widgets.feedback.refreshed' }
      }

      return {
        ok: false,
        code: 'ACTION_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }
  })
}
