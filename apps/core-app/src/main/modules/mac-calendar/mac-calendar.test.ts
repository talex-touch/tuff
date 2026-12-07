import type { ModuleDestroyContext, ModuleInitContext, TuffQuery } from '@talex-touch/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import {
  CalendarTraySummaryBridge,
  DEFAULT_MAC_CALENDAR_SETTINGS,
  MacCalendarModule,
  MacCalendarReader,
  extractMeetingLink,
  formatMeetingCountdown,
  formatMenuBarMeetingSummary,
  selectNextMeeting,
  type CalendarExecFileFn,
  type MacCalendarSettings
} from './index'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false },
  clipboard: { writeText: vi.fn() },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeListener: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn(),
  shell: { openExternal: vi.fn(async () => {}) }
}))

function createTextQuery(text: string): TuffQuery {
  return { text, inputs: [] }
}

const dummyInitCtx = {} as ModuleInitContext<TalexEvents>
const dummyDestroyCtx = {} as ModuleDestroyContext<TalexEvents>

describe('mac-calendar meeting-link-extractor', () => {
  it('extracts Zoom, Google Meet, Teams, Feishu, Tencent Meeting, and Webex links', () => {
    expect(
      extractMeetingLink({ notes: 'Join Zoom: https://company.zoom.us/j/123456789?pwd=abc.' })
    ).toEqual({
      url: 'https://company.zoom.us/j/123456789?pwd=abc',
      platform: 'zoom',
      label: 'Zoom'
    })

    expect(extractMeetingLink({ location: 'https://meet.google.com/abc-defg-hij)' })).toEqual({
      url: 'https://meet.google.com/abc-defg-hij',
      platform: 'google-meet',
      label: 'Google Meet'
    })

    expect(
      extractMeetingLink({
        notes: 'Link: https://teams.microsoft.com/l/meetup-join/19%3ameeting_xyz'
      })
    ).toMatchObject({ platform: 'teams', label: 'Microsoft Teams' })

    expect(extractMeetingLink({ location: 'https://vc.feishu.cn/j/987654321' })).toMatchObject({
      platform: 'feishu',
      label: 'Feishu / Lark'
    })

    expect(
      extractMeetingLink({ notes: '腾讯会议 https://meeting.tencent.com/dm/abcd1234' })
    ).toMatchObject({
      platform: 'tencent-meeting',
      label: 'Tencent Meeting'
    })

    expect(extractMeetingLink({ url: 'https://acme.webex.com/meet/room1' })).toMatchObject({
      platform: 'webex',
      label: 'Webex'
    })
  })

  it('prioritizes explicit url over location and notes and rejects unsafe schemes', () => {
    expect(
      extractMeetingLink({
        url: 'https://meet.google.com/aaa-bbbb-ccc',
        notes: 'https://zoom.us/j/999999999'
      })?.platform
    ).toBe('google-meet')

    expect(
      extractMeetingLink({
        url: 'javascript:alert(1)',
        location: 'file:///etc/passwd',
        notes: 'ftp://zoom.us/j/12345 https://alice:secret@zoom.us/j/99999'
      })
    ).toBeNull()
  })

  it('formats countdowns and bounded menu-bar summaries accurately', () => {
    const now = 1_700_000_000_000
    expect(
      formatMeetingCountdown({ startMs: now - 5 * 60_000, endMs: now + 25 * 60_000 }, now)
    ).toMatchObject({
      status: 'in-progress',
      countdownLabel: 'In progress · 25m left'
    })

    expect(
      formatMeetingCountdown({ startMs: now + 10 * 60_000, endMs: now + 40 * 60_000 }, now)
    ).toMatchObject({
      status: 'starting-soon',
      countdownLabel: 'In 10m'
    })

    const summary = formatMenuBarMeetingSummary(
      {
        title: 'Quarterly Architecture & Engineering Roadmap Sync',
        startMs: now + 14 * 60_000,
        endMs: now + 74 * 60_000
      },
      now
    )
    expect(summary.startsWith('14m · ')).toBe(true)
    expect(summary.length).toBeLessThanOrEqual(28)
  })

  it('selects active meeting first, skipping all-day and past events', () => {
    const now = 1_700_000_000_000
    const next = selectNextMeeting(
      [
        {
          id: 'allday',
          title: 'Holiday',
          calendarName: 'Home',
          startMs: now - 3600_000,
          endMs: now + 20 * 3600_000,
          isAllDay: true,
          meetingLink: null
        },
        {
          id: 'past',
          title: 'Done',
          calendarName: 'Work',
          startMs: now - 7200_000,
          endMs: now - 3600_000,
          isAllDay: false,
          meetingLink: null
        },
        {
          id: 'upcoming',
          title: 'Later',
          calendarName: 'Work',
          startMs: now + 30 * 60_000,
          endMs: now + 60 * 60_000,
          isAllDay: false,
          meetingLink: {
            url: 'https://zoom.us/j/111',
            platform: 'zoom',
            label: 'Zoom'
          }
        },
        {
          id: 'active',
          title: 'Standup',
          calendarName: 'Work',
          startMs: now - 5 * 60_000,
          endMs: now + 10 * 60_000,
          isAllDay: false,
          meetingLink: {
            url: 'https://meet.google.com/aaa-bbbb-ccc',
            platform: 'google-meet',
            label: 'Google Meet'
          }
        }
      ],
      { nowMs: now }
    )
    expect(next?.event.id).toBe('active')
    expect(next?.status).toBe('in-progress')
  })
})

describe('MacCalendarReader', () => {
  it('gracefully degrades with typed unsupported on Windows and Linux without spawning helpers', async () => {
    const execFileFn = vi.fn<CalendarExecFileFn>()
    const enabledSettings: MacCalendarSettings = { ...DEFAULT_MAC_CALENDAR_SETTINGS, enabled: true }

    for (const platform of ['win32', 'linux'] as const) {
      const reader = new MacCalendarReader({ platform, execFileFn })
      const res = await reader.readUpcomingEvents(enabledSettings)
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.status).toBe('unsupported')
        expect(res.reasonCode).toBe('MAC_CALENDAR_UNSUPPORTED_PLATFORM')
      }
    }
    expect(execFileFn).not.toHaveBeenCalled()
  })

  it('does not spawn osascript when opt-in is disabled', async () => {
    const execFileFn = vi.fn<CalendarExecFileFn>()
    const reader = new MacCalendarReader({ platform: 'darwin', execFileFn })
    const res = await reader.readUpcomingEvents(DEFAULT_MAC_CALENDAR_SETTINGS)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.status).toBe('disabled')
    }
    expect(execFileFn).not.toHaveBeenCalled()
  })

  it('fails closed with permission_required when EventKit access is not granted', async () => {
    const execFileFn = vi.fn<CalendarExecFileFn>().mockResolvedValue({
      stdout: JSON.stringify({ permission: 'denied', events: [] }),
      stderr: ''
    })
    const reader = new MacCalendarReader({ platform: 'darwin', execFileFn })
    const res = await reader.readUpcomingEvents({
      ...DEFAULT_MAC_CALENDAR_SETTINGS,
      enabled: true
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.status).toBe('permission_required')
      expect(res.permissionState).toBe('denied')
    }
  })

  it('caches EventKit reads within TTL and deduplicates concurrent in-flight reads', async () => {
    let clock = 1_700_000_000_000
    let resolveExec!: (val: { stdout: string; stderr: string }) => void
    const execFileFn = vi.fn<CalendarExecFileFn>(
      () =>
        new Promise((resolve) => {
          resolveExec = resolve
        })
    )

    const reader = new MacCalendarReader({
      platform: 'darwin',
      execFileFn,
      now: () => clock
    })
    const settings: MacCalendarSettings = {
      ...DEFAULT_MAC_CALENDAR_SETTINGS,
      enabled: true,
      cacheTtlMs: 60_000
    }

    const first = reader.readUpcomingEvents(settings)
    const second = reader.readUpcomingEvents(settings)
    expect(execFileFn).toHaveBeenCalledTimes(1)
    expect(execFileFn.mock.calls[0]?.[0]).toBe('osascript')
    expect(execFileFn.mock.calls[0]?.[1].slice(0, 3)).toEqual(['-l', 'JavaScript', '-e'])

    resolveExec({
      stdout: JSON.stringify({
        permission: 'granted',
        events: [
          {
            id: 'e1',
            title: 'Design Review',
            calendarName: 'Work',
            startMs: clock + 10 * 60_000,
            endMs: clock + 40 * 60_000,
            isAllDay: false,
            notes: 'Join: https://vc.feishu.cn/j/123456'
          }
        ]
      }),
      stderr: ''
    })

    const [r1, r2] = await Promise.all([first, second])
    expect(r1.ok && r2.ok).toBe(true)
    if (r1.ok) {
      expect(r1.data[0]?.meetingLink?.platform).toBe('feishu')
    }

    clock += 10_000
    const cachedRes = await reader.readUpcomingEvents(settings)
    expect(cachedRes.ok).toBe(true)
    if (cachedRes.ok) expect(cachedRes.cached).toBe(true)
    expect(execFileFn).toHaveBeenCalledTimes(1)
  })
})

describe('MacCalendarModule + CoreBox provider + TraySummaryBridge', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('allocates zero timers and spawns zero helpers when initialized with default disabled settings', async () => {
    vi.useFakeTimers()
    const execFileFn = vi.fn<CalendarExecFileFn>()
    const setTitle = vi.fn()

    const mod = new MacCalendarModule({
      platform: 'darwin',
      execFileFn,
      storage: { isReady: () => true, getConfig: () => undefined, saveConfig: vi.fn() },
      trayTarget: { setMeetingSummaryTitle: setTitle },
      registerSearchProvider: vi.fn(),
      unregisterSearchProvider: vi.fn()
    })

    await mod.onInit(dummyInitCtx)
    expect(mod.isTraySummaryActive()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(execFileFn).not.toHaveBeenCalled()
    expect(setTitle).not.toHaveBeenCalled()

    const searchResult = await mod
      .getSearchProvider()
      .onSearch(createTextQuery('join next meeting'), new AbortController().signal)
    expect(searchResult.items).toHaveLength(0)
    expect(execFileFn).not.toHaveBeenCalled()

    await mod.onDestroy(dummyDestroyCtx)
  })

  it('surfaces My Schedule, Join Next Meeting, Copy Meeting Link and updates tray summary only when opted in', async () => {
    vi.useFakeTimers()
    const now = 1_700_000_000_000
    const execFileFn = vi.fn<CalendarExecFileFn>().mockResolvedValue({
      stdout: JSON.stringify({
        permission: 'granted',
        events: [
          {
            id: 'm1',
            title: 'Weekly Sync',
            calendarName: 'Engineering',
            startMs: now + 12 * 60_000,
            endMs: now + 42 * 60_000,
            isAllDay: false,
            location: 'https://meeting.tencent.com/dm/abc999'
          }
        ]
      }),
      stderr: ''
    })
    const openExternalUrl = vi.fn(async () => {})
    const writeClipboardText = vi.fn()
    const setTitle = vi.fn()

    const mod = new MacCalendarModule({
      platform: 'darwin',
      execFileFn,
      now: () => now,
      storage: { isReady: () => true, getConfig: () => undefined, saveConfig: vi.fn() },
      openExternalUrl,
      writeClipboardText,
      trayTarget: { setMeetingSummaryTitle: setTitle },
      registerSearchProvider: vi.fn(),
      unregisterSearchProvider: vi.fn()
    })

    await mod.onInit(dummyInitCtx)
    mod.updateSettings({ enabled: true, showInMenuBar: true })
    expect(mod.isTraySummaryActive()).toBe(true)

    await vi.advanceTimersByTimeAsync(0)
    expect(setTitle).toHaveBeenCalledWith('12m · Weekly Sync', 'Weekly Sync (In 12m)')

    const provider = mod.getSearchProvider()
    const joinSearch = await provider.onSearch(
      createTextQuery('join next meeting'),
      new AbortController().signal
    )
    expect(
      joinSearch.items.some((item) => item.render.basic?.title.includes('Join Next Meeting'))
    ).toBe(true)
    expect(
      joinSearch.items.some((item) => item.render.basic?.title.includes('Copy Meeting Link'))
    ).toBe(true)

    const joinItem = joinSearch.items.find((item) =>
      item.render.basic?.title.includes('Join Next Meeting')
    )!
    await provider.onExecute({ item: joinItem, searchResult: joinSearch })
    expect(openExternalUrl).toHaveBeenCalledWith('https://meeting.tencent.com/dm/abc999')

    const copyItem = joinSearch.items.find((item) =>
      item.render.basic?.title.includes('Copy Meeting Link')
    )!
    await provider.onExecute({ item: copyItem, searchResult: joinSearch })
    expect(writeClipboardText).toHaveBeenCalledWith('https://meeting.tencent.com/dm/abc999')

    // Disabling immediately clears timers & menu-bar title.
    mod.updateSettings({ enabled: false, showInMenuBar: false })
    expect(mod.isTraySummaryActive()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(setTitle).toHaveBeenLastCalledWith(null, null)

    await mod.onDestroy(dummyDestroyCtx)
  })

  it('CalendarTraySummaryBridge never creates a timer on non-macOS even if showInMenuBar is true', () => {
    vi.useFakeTimers()
    const reader = new MacCalendarReader({ platform: 'linux', execFileFn: vi.fn() })
    const bridge = new CalendarTraySummaryBridge({
      reader,
      getSettings: () => ({ ...DEFAULT_MAC_CALENDAR_SETTINGS, enabled: true, showInMenuBar: true }),
      target: { setMeetingSummaryTitle: vi.fn() }
    })
    bridge.sync()
    expect(bridge.isActive()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    bridge.destroy()
  })
})
