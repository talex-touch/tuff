import type {
  IExecuteArgs,
  IProviderActivate,
  ISearchProvider,
  TuffItem,
  TuffQuery,
  TuffSearchResult
} from '@talex-touch/utils'
import { TuffInputType, TuffItemBuilder, TuffSearchResultBuilder } from '@talex-touch/utils'
import { performance } from 'node:perf_hooks'
import type { ProviderContext } from '../box-tool/search-engine/types'
import {
  formatEventTimeRange,
  formatMeetingCountdown,
  selectNextMeeting
} from './meeting-link-extractor'
import type {
  CalendarEventItem,
  MacCalendarResult,
  MacCalendarSettings,
  NextMeetingSummary
} from './types'

type CalendarActionKind =
  | 'join-meeting'
  | 'copy-meeting-link'
  | 'open-privacy-settings'
  | 'schedule-event'

interface CalendarActionMeta {
  kind: CalendarActionKind
  eventId?: string
  url?: string
  platform?: string
  countdownLabel?: string
}

export interface MacCalendarProviderDeps {
  isSupportedPlatform: () => boolean
  getSettings: () => MacCalendarSettings
  getSchedule: (options?: {
    forceRefresh?: boolean
  }) => Promise<MacCalendarResult<CalendarEventItem[]>>
  joinUrl: (url: string) => Promise<{ ok: boolean; reasonCode?: string }>
  copyText: (text: string) => boolean
  openPrivacySettings: () => Promise<{ ok: boolean }>
  now?: () => number
}

const SCHEDULE_KEYWORDS = [
  'my schedule',
  'schedule',
  'calendar',
  'agenda',
  'upcoming',
  '日程',
  '日历',
  '我的日程'
]

const JOIN_MEETING_KEYWORDS = [
  'join next meeting',
  'next meeting',
  'join meeting',
  'meeting',
  'zoom',
  'meet',
  'teams',
  'feishu',
  'tencent',
  '加入会议',
  '下一场会议',
  '会议'
]

const COPY_LINK_KEYWORDS = [
  'copy meeting link',
  'meeting link',
  'copy link',
  '复制会议链接',
  '会议链接'
]

const MAX_SCHEDULE_ITEMS = 6

function matchesAnyKeyword(query: string, keywords: readonly string[]): boolean {
  return keywords.some((kw) => query.includes(kw) || (query.length >= 3 && kw.includes(query)))
}

export class MacCalendarSearchProvider implements ISearchProvider<ProviderContext> {
  readonly id = 'mac-calendar-provider'
  readonly type = 'system' as const
  readonly name = 'macOS Calendar'
  readonly supportedInputTypes = [TuffInputType.Text]
  readonly priority = 'fast' as const

  private readonly now: () => number

  constructor(private readonly deps: MacCalendarProviderDeps) {
    this.now = deps.now ?? Date.now
  }

  async onLoad(_context: ProviderContext): Promise<void> {
    // Strict lazy-load invariant (#20): never probe EventKit or spawn helpers during startup.
  }

  async onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    const startedAt = performance.now()
    if (signal.aborted) {
      return this.createResult(query, startedAt, [])
    }

    const rawText = (query.text ?? '').trim().toLowerCase()
    if (!rawText) {
      return this.createResult(query, startedAt, [])
    }

    const wantsSchedule = matchesAnyKeyword(rawText, SCHEDULE_KEYWORDS)
    const wantsJoin = matchesAnyKeyword(rawText, JOIN_MEETING_KEYWORDS)
    const wantsCopy = matchesAnyKeyword(rawText, COPY_LINK_KEYWORDS)
    if (!wantsSchedule && !wantsJoin && !wantsCopy) {
      return this.createResult(query, startedAt, [])
    }

    const settings = this.deps.getSettings()
    // Strict opt-in invariant: when disabled, never spawn helpers or touch EventKit.
    if (!settings.enabled) {
      return this.createResult(query, startedAt, [])
    }

    if (!this.deps.isSupportedPlatform()) {
      return this.createResult(query, startedAt, [
        this.buildInfoItem(
          `${this.id}:unsupported`,
          'My Schedule (macOS Only)',
          'Native macOS Calendar integration is unsupported on this platform.',
          'i-carbon-calendar'
        )
      ])
    }

    const scheduleResult = await this.deps.getSchedule()
    if (signal.aborted) {
      return this.createResult(query, startedAt, [])
    }

    if (!scheduleResult.ok) {
      if (scheduleResult.status === 'permission_required') {
        return this.createResult(query, startedAt, [
          this.buildActionItem({
            id: `${this.id}:permission-required`,
            title: 'Grant Calendar Access for My Schedule',
            subtitle:
              scheduleResult.recoveryHint ??
              'Open System Settings > Privacy & Security > Calendars to enable meeting countdowns.',
            iconClass: 'i-carbon-locked',
            actionLabel: 'Open Privacy Settings',
            meta: { kind: 'open-privacy-settings' }
          })
        ])
      }
      return this.createResult(query, startedAt, [])
    }

    const nowMs = this.now()
    const events = scheduleResult.data
    const nextWithLink = selectNextMeeting(events, { requireMeetingLink: true, nowMs })
    const nextAny = selectNextMeeting(events, { requireMeetingLink: false, nowMs })
    const items: TuffItem[] = []

    if ((wantsJoin || wantsSchedule) && nextWithLink) {
      items.push(this.buildJoinNextMeetingItem(nextWithLink))
    } else if (wantsJoin && nextAny) {
      items.push(this.buildUpcomingMeetingCard(nextAny))
    }

    if ((wantsCopy || wantsJoin) && nextWithLink?.event.meetingLink) {
      items.push(this.buildCopyMeetingLinkItem(nextWithLink))
    }

    if (wantsSchedule) {
      const visible = events.filter((event) => event.endMs > nowMs).slice(0, MAX_SCHEDULE_ITEMS)

      if (visible.length === 0) {
        items.push(
          this.buildInfoItem(
            `${this.id}:schedule:empty`,
            'My Schedule — Clear',
            `No upcoming events in the next ${settings.lookaheadHours}h.`,
            'i-carbon-calendar'
          )
        )
      } else {
        for (const event of visible) {
          items.push(this.buildScheduleEventItem(event, nowMs))
        }
      }
    }

    return this.createResult(query, startedAt, items)
  }

  async onExecute(args: IExecuteArgs): Promise<IProviderActivate | null> {
    const ext = args.item.meta?.extension as { macCalendar?: CalendarActionMeta } | undefined
    const meta = ext?.macCalendar
    if (!meta) return null

    switch (meta.kind) {
      case 'join-meeting':
      case 'schedule-event': {
        if (meta.url) {
          await this.deps.joinUrl(meta.url)
        }
        return null
      }
      case 'copy-meeting-link': {
        if (meta.url) {
          this.deps.copyText(meta.url)
        }
        return null
      }
      case 'open-privacy-settings': {
        await this.deps.openPrivacySettings()
        return null
      }
    }
  }

  private buildJoinNextMeetingItem(summary: NextMeetingSummary): TuffItem {
    const link = summary.event.meetingLink
    const platformLabel = link ? link.label : 'Meeting'
    return this.buildActionItem({
      id: `${this.id}:join-next:${summary.event.id}`,
      title: `Join Next Meeting: ${summary.event.title}`,
      subtitle: `${summary.countdownLabel} · ${platformLabel} · ${formatEventTimeRange(summary.event)}`,
      iconClass: 'i-carbon-video-chat',
      actionLabel: `Join ${platformLabel}`,
      meta: {
        kind: 'join-meeting',
        eventId: summary.event.id,
        url: link?.url,
        platform: link?.platform,
        countdownLabel: summary.countdownLabel
      }
    })
  }

  private buildUpcomingMeetingCard(summary: NextMeetingSummary): TuffItem {
    return this.buildInfoItem(
      `${this.id}:next-no-link:${summary.event.id}`,
      `Next Event: ${summary.event.title}`,
      `${summary.countdownLabel} · ${summary.event.calendarName} · ${formatEventTimeRange(summary.event)} (no meeting URL)`,
      'i-carbon-calendar'
    )
  }

  private buildCopyMeetingLinkItem(summary: NextMeetingSummary): TuffItem {
    const link = summary.event.meetingLink!
    return this.buildActionItem({
      id: `${this.id}:copy-link:${summary.event.id}`,
      title: `Copy Meeting Link: ${summary.event.title}`,
      subtitle: `${link.label} · ${summary.countdownLabel} · ${link.url}`,
      iconClass: 'i-carbon-copy-link',
      actionLabel: 'Copy Link',
      meta: {
        kind: 'copy-meeting-link',
        eventId: summary.event.id,
        url: link.url,
        platform: link.platform,
        countdownLabel: summary.countdownLabel
      }
    })
  }

  private buildScheduleEventItem(event: CalendarEventItem, nowMs: number): TuffItem {
    const timing = formatMeetingCountdown(event, nowMs)
    const parts = [formatEventTimeRange(event), event.calendarName]
    if (!event.isAllDay) {
      parts.unshift(timing.countdownLabel)
    }
    if (event.meetingLink) {
      parts.push(event.meetingLink.label)
    } else if (event.location) {
      parts.push(event.location)
    }

    return this.buildActionItem({
      id: `${this.id}:event:${event.id}`,
      title: event.title,
      subtitle: parts.join(' · '),
      iconClass: event.meetingLink ? 'i-carbon-video' : 'i-carbon-calendar',
      actionLabel: event.meetingLink ? `Join ${event.meetingLink.label}` : 'Schedule Event',
      meta: {
        kind: 'schedule-event',
        eventId: event.id,
        url: event.meetingLink?.url,
        platform: event.meetingLink?.platform,
        countdownLabel: timing.countdownLabel
      }
    })
  }

  private buildInfoItem(id: string, title: string, subtitle: string, iconClass: string): TuffItem {
    return new TuffItemBuilder(id)
      .setSource(this.type, this.id, this.name, undefined, 'system')
      .setKind('action')
      .setTitle(title)
      .setSubtitle(subtitle)
      .setIcon({ type: 'class', value: iconClass })
      .build()
  }

  private buildActionItem(input: {
    id: string
    title: string
    subtitle: string
    iconClass: string
    actionLabel: string
    meta: CalendarActionMeta
  }): TuffItem {
    return new TuffItemBuilder(input.id)
      .setSource(this.type, this.id, this.name, undefined, 'system')
      .setKind('action')
      .setTitle(input.title)
      .setSubtitle(input.subtitle)
      .setIcon({ type: 'class', value: input.iconClass })
      .setActions([
        {
          id: `mac-calendar-${input.meta.kind}`,
          type: 'execute',
          label: input.actionLabel,
          primary: true
        }
      ])
      .setMeta({
        extension: {
          macCalendar: input.meta
        }
      })
      .build()
  }

  private createResult(query: TuffQuery, startedAt: number, items: TuffItem[]): TuffSearchResult {
    const duration = performance.now() - startedAt
    return new TuffSearchResultBuilder(query)
      .setItems(items)
      .setDuration(duration)
      .setSources([
        {
          providerId: this.id,
          providerName: this.name,
          duration,
          resultCount: items.length,
          status: 'success'
        }
      ])
      .build()
  }
}
