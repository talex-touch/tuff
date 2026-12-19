import type {
  LauncherWidgetPlatform,
  LauncherWidgetRuntimeContext
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { UsageDelta } from '../../ai/usage-ledger/global-deltas'
import type { QuickOpsSession } from '../../quick-ops/quick-ops-session-manager'
import { validateLauncherWidgetSnapshot } from '@talex-touch/utils/core-box/launcher-widgets'
import { describe, expect, it, vi } from 'vitest'
import { HostMetricsSampler } from '../host-metrics-sampler'
import type { LauncherWidgetNavigator } from '../host-navigation'
import { createAgendaAdapter } from './agenda'
import { createAiSessionsAdapter } from './ai-sessions'
import { createAiUsageAdapter } from './ai-usage'
import { createFloatingNotesAdapter } from './floating-notes'
import {
  createCpuUsageAdapter,
  createMemoryUsageAdapter,
  createNetworkSpeedAdapter
} from './hardware-metrics'
import { createBuiltinLauncherWidgetAdapters } from './index'
import { createQuickOpsSessionsAdapter, type QuickOpsSessionsBackend } from './quick-ops-sessions'
import { createWorldClocksAdapter } from './world-clocks'

function makeCtx(
  widgetType: string,
  overrides: Partial<LauncherWidgetRuntimeContext> = {}
): LauncherWidgetRuntimeContext {
  return {
    cardId: `card-${widgetType}`,
    widgetType,
    span: 4,
    density: 'medium',
    pageIndex: 0,
    maskTitles: false,
    settings: {},
    platform: 'darwin',
    locale: 'en-US',
    ...overrides
  }
}

function makeNavigator(): LauncherWidgetNavigator & {
  openDestination: ReturnType<typeof vi.fn>
  openConversation: ReturnType<typeof vi.fn>
  openManageWidgets: ReturnType<typeof vi.fn>
} {
  return {
    openDestination: vi.fn(() => true),
    openConversation: vi.fn(() => true),
    openManageWidgets: vi.fn(() => true)
  }
}

describe('Built-in Launcher Widget Adapters', () => {
  it('world-clocks: renders offline paged cities and copies requested city time', async () => {
    const clipboardWrites: string[] = []
    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0)
    const adapter = createWorldClocksAdapter({
      now: () => nowMs,
      localTimeZone: () => 'UTC',
      writeClipboardText: (text) => clipboardWrites.push(text)
    })

    const settings = {
      cities: ['tokyo', 'london', 'new-york', 'shanghai', 'paris', 'sydney']
    }

    const page0 = await adapter.readSnapshot(makeCtx('world-clocks', { settings, pageIndex: 0 }))
    expect(validateLauncherWidgetSnapshot(page0).ok).toBe(true)
    expect(page0.status).toBe('ready')
    expect(page0.pageCount).toBe(2)
    expect(page0.body.kind).toBe('clocks')
    if (page0.body.kind === 'clocks') {
      expect(page0.body.items.map((item) => item.id)).toEqual(['tokyo', 'london', 'new-york'])
    }

    const page1 = await adapter.readSnapshot(makeCtx('world-clocks', { settings, pageIndex: 1 }))
    expect(validateLauncherWidgetSnapshot(page1).ok).toBe(true)
    if (page1.body.kind === 'clocks') {
      expect(page1.body.items.map((item) => item.id)).toEqual(['shanghai', 'paris', 'sydney'])
    }

    const copyResult = await adapter.invokeAction(
      makeCtx('world-clocks', { settings }),
      'copy-city',
      { cityId: 'paris' }
    )
    expect(copyResult.ok).toBe(true)
    expect(clipboardWrites[0]).toContain('Paris')
  })

  it('hardware adapters: share HostMetricsSampler and honestly degrade network when counters fail', async () => {
    const nav = makeNavigator()
    const clipboardWrites: string[] = []
    const sampler = new HostMetricsSampler({
      platform: 'darwin',
      now: () => 5_000,
      readCpus: () => [
        { model: 'M4', speed: 3500, times: { user: 400, nice: 0, sys: 100, idle: 500, irq: 0 } }
      ],
      readTotalMem: () => 32 * 1024 ** 3,
      readFreeMem: () => 16 * 1024 ** 3,
      readLoadAvg: () => [2.5, 2.0, 1.5],
      readLocalIps: () => [{ name: 'en0', family: 'IPv4', address: '192.168.1.42' }],
      execFileFn: async (cmd) => {
        if (cmd === 'vm_stat') {
          return {
            stdout:
              'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages wired down: 200000.\nAnonymous pages: 400000.\nPages occupied by compressor: 100000.\n',
            stderr: ''
          }
        }
        throw new Error('netstat blocked')
      }
    })

    const cpu = createCpuUsageAdapter({
      sampler,
      navigator: nav,
      writeClipboardText: (t) => clipboardWrites.push(t)
    })
    const mem = createMemoryUsageAdapter({
      sampler,
      navigator: nav,
      writeClipboardText: (t) => clipboardWrites.push(t)
    })
    const net = createNetworkSpeedAdapter({
      sampler,
      navigator: nav,
      writeClipboardText: (t) => clipboardWrites.push(t)
    })

    const cpuSnap = await cpu.readSnapshot(makeCtx('cpu-usage'))
    const memSnap = await mem.readSnapshot(makeCtx('memory-usage'))
    const netSnap = await net.readSnapshot(makeCtx('network-speed'))

    expect(validateLauncherWidgetSnapshot(cpuSnap).ok).toBe(true)
    expect(validateLauncherWidgetSnapshot(memSnap).ok).toBe(true)
    expect(validateLauncherWidgetSnapshot(netSnap).ok).toBe(true)

    expect(cpuSnap.status).toBe('ready')
    expect(memSnap.status).toBe('ready')
    expect(netSnap.status).toBe('degraded')
    expect(netSnap.reasonCode).toBe('NETWORK_COUNTERS_UNAVAILABLE')
    expect(netSnap.reasonMessageKey).toBe('corebox.widgets.degraded.networkCountersUnavailable')

    const navRes = await cpu.invokeAction(makeCtx('cpu-usage'), 'open-performance')
    expect(navRes.ok).toBe(true)
    expect(navRes.closeCoreBox).toBe(true)
    expect(nav.openDestination).toHaveBeenCalledWith('settings-performance')

    const copyRes = await mem.invokeAction(makeCtx('memory-usage'), 'copy-snapshot')
    expect(copyRes.ok).toBe(true)
    expect(clipboardWrites[0]).toContain('Memory')
  })

  it('quick-ops-sessions: handles empty -> start Pomodoro -> pause -> resume -> extend -> stop', async () => {
    let active: QuickOpsSession | null = null
    const nowMs = 100_000

    const backend: QuickOpsSessionsBackend = {
      listSessions: () => (active ? [active] : []),
      startPomodoro: (durationMs = 25 * 60_000) => {
        active = {
          id: 'quick-ops:pomodoro:1',
          kind: 'pomodoro',
          startedAt: nowMs,
          durationMs,
          expiresAt: nowMs + durationMs,
          pomodoro: {
            mode: 'focus-only',
            phase: 'focus',
            cycle: 1,
            focusDurationMs: durationMs,
            breakDurationMs: 5 * 60_000
          }
        }
        return active
      },
      pausePomodoro: () => {
        if (!active || active.pausedAt) return null
        active = { ...active, pausedAt: nowMs, remainingMs: 20 * 60_000, expiresAt: undefined }
        return active
      },
      resumePomodoro: () => {
        if (!active?.pausedAt) return null
        active = {
          ...active,
          pausedAt: undefined,
          expiresAt: nowMs + (active.remainingMs ?? 20 * 60_000),
          remainingMs: undefined
        }
        return active
      },
      extendPomodoro: (extraMs: number) => {
        if (!active) return null
        if (active.pausedAt) {
          active = {
            ...active,
            durationMs: active.durationMs + extraMs,
            remainingMs: (active.remainingMs ?? 0) + extraMs
          }
          return active
        }
        if (!active.expiresAt) return null
        active = {
          ...active,
          durationMs: active.durationMs + extraMs,
          expiresAt: active.expiresAt + extraMs
        }
        return active
      },
      stopPomodoro: () => {
        active = null
        return true
      },
      startTimer: vi.fn() as never,
      pauseTimer: vi.fn(() => null),
      resumeTimer: vi.fn(() => null),
      extendTimer: vi.fn(() => null),
      stopTimer: vi.fn(() => false),
      startKeepAwake: vi.fn() as never,
      extendKeepAwake: vi.fn(() => null),
      stopKeepAwake: vi.fn(() => false),
      startSystemAwake: vi.fn() as never,
      extendSystemAwake: vi.fn(() => null),
      stopSystemAwake: vi.fn(() => false),
      pauseStopwatch: vi.fn(() => null),
      resumeStopwatch: vi.fn(() => null),
      resetStopwatch: vi.fn(() => false)
    }

    const adapter = createQuickOpsSessionsAdapter({ backend, now: () => nowMs })

    const empty = await adapter.readSnapshot(makeCtx('quick-ops-sessions'))
    expect(validateLauncherWidgetSnapshot(empty).ok).toBe(true)
    expect(empty.status).toBe('empty')
    expect(empty.primaryAction?.id).toBe('start-pomodoro')

    const started = await adapter.invokeAction(makeCtx('quick-ops-sessions'), 'start-pomodoro')
    expect(started.ok).toBe(true)
    expect(started.snapshot?.status).toBe('ready')
    expect(validateLauncherWidgetSnapshot(started.snapshot!).ok).toBe(true)

    const paused = await adapter.invokeAction(makeCtx('quick-ops-sessions'), 'pause')
    expect(paused.ok).toBe(true)
    expect(paused.snapshot?.body.kind === 'session' && paused.snapshot.body.state).toBe('paused')

    const resumed = await adapter.invokeAction(makeCtx('quick-ops-sessions'), 'resume')
    expect(resumed.ok).toBe(true)
    expect(resumed.snapshot?.body.kind === 'session' && resumed.snapshot.body.state).toBe('running')

    const extended = await adapter.invokeAction(makeCtx('quick-ops-sessions'), 'extend-5m')
    expect(extended.ok).toBe(true)

    const stopped = await adapter.invokeAction(makeCtx('quick-ops-sessions'), 'stop')
    expect(stopped.ok).toBe(true)
    expect(stopped.snapshot?.status).toBe('empty')
  })

  it('floating-notes: lists recent notes, opens note, and redacts titles when maskTitles=true', async () => {
    const showWindow = vi.fn(async () => undefined)
    const adapter = createFloatingNotesAdapter({
      now: () => 200_000,
      backend: {
        listNotes: async () => [
          {
            id: 'secret-plan',
            fileName: 'secret-plan.md',
            title: 'Top Secret Q4 Acquisition',
            excerpt: 'Confidential numbers',
            updatedAt: 140_000,
            mtimeMs: 140_000,
            byteLength: 120
          }
        ],
        showWindow
      }
    })

    const unmasked = await adapter.readSnapshot(makeCtx('floating-notes', { maskTitles: false }))
    expect(validateLauncherWidgetSnapshot(unmasked).ok).toBe(true)
    expect(unmasked.status).toBe('ready')
    if (unmasked.body.kind === 'list') {
      expect(unmasked.body.items[0]?.title).toBe('Top Secret Q4 Acquisition')
    }

    const masked = await adapter.readSnapshot(makeCtx('floating-notes', { maskTitles: true }))
    expect(validateLauncherWidgetSnapshot(masked).ok).toBe(true)
    expect(masked.masked).toBe(true)
    expect(JSON.stringify(masked)).not.toContain('Top Secret Q4 Acquisition')
    expect(JSON.stringify(masked)).not.toContain('Confidential numbers')
    if (masked.body.kind === 'list') {
      expect(masked.body.items[0]?.maskedTitleKey).toBe('corebox.widgets.labels.maskedNote')
    }

    const openRes = await adapter.invokeAction(makeCtx('floating-notes'), 'open-note', {
      noteId: 'secret-plan'
    })
    expect(openRes.ok).toBe(true)
    expect(openRes.closeCoreBox).toBe(true)
    expect(showWindow).toHaveBeenCalledWith({ noteId: 'secret-plan' })
  })

  it('ai-sessions: surfaces orchestration approval badge, respects maskTitles, and navigates', async () => {
    const nav = makeNavigator()
    const adapter = createAiSessionsAdapter({
      navigator: nav,
      now: () => 500_000,
      backend: {
        listConversations: async () => [
          {
            id: 'conv-1',
            title: 'Private HR Salary Review',
            projectId: null,
            createdAt: 400_000,
            updatedAt: 440_000
          }
        ],
        getOrchestrationSummary: async () => ({
          activeRuns: 2,
          pendingApprovals: 1
        })
      }
    })

    const masked = await adapter.readSnapshot(makeCtx('ai-sessions', { maskTitles: true }))
    expect(validateLauncherWidgetSnapshot(masked).ok).toBe(true)
    expect(masked.status).toBe('ready')
    expect(JSON.stringify(masked)).not.toContain('Private HR Salary Review')
    expect(masked.primaryAction?.id).toBe('open-inbox')
    if (masked.body.kind === 'list') {
      expect(masked.body.headerBadgeCount).toBe(1)
      expect(masked.body.headerBadgeKey).toBe('corebox.widgets.labels.pendingApprovals')
    }

    const openConv = await adapter.invokeAction(makeCtx('ai-sessions'), 'open-conversation', {
      conversationId: 'conv-1'
    })
    expect(openConv.ok).toBe(true)
    expect(nav.openConversation).toHaveBeenCalledWith('conv-1')
  })

  it('ai-usage: never fabricates % when no limits are configured, and renders real % when configured', async () => {
    const nav = makeNavigator()
    const nowMs = Date.UTC(2026, 11, 19, 10, 0, 0)

    const deltaMap = (tokens: number, cost: number): Map<string, UsageDelta> => {
      const entry: UsageDelta = {
        requestCount: 12,
        successCount: 12,
        failureCount: 0,
        promptTokens: Math.round(tokens * 0.7),
        completionTokens: Math.round(tokens * 0.3),
        totalTokens: tokens,
        totalCost: cost,
        latencySum: 1200
      }
      const map = new Map<string, UsageDelta>()
      map.set('day:2026-12-19', entry)
      map.set('month:2026-12', entry)
      return map
    }

    // 1. No limits set -> percent MUST be null
    const noLimitsAdapter = createAiUsageAdapter({
      navigator: nav,
      now: () => nowMs,
      backend: {
        buildUsageLimitsStatus: async () => ({
          limits: {
            requestsPerDay: null,
            requestsPerMonth: null,
            tokensPerDay: null,
            tokensPerMonth: null,
            costUsdPerDay: null,
            costUsdPerMonth: null
          },
          items: []
        }),
        readGlobalUsage: async () => deltaMap(24_500, 0.35)
      }
    })

    const noLimitSnap = await noLimitsAdapter.readSnapshot(makeCtx('ai-usage'))
    expect(validateLauncherWidgetSnapshot(noLimitSnap).ok).toBe(true)
    expect(noLimitSnap.body.kind).toBe('gauge')
    if (noLimitSnap.body.kind === 'gauge') {
      expect(noLimitSnap.body.percent).toBeNull()
      expect(noLimitSnap.body.detailKey).toBe('corebox.widgets.labels.noLimitSet')
    }

    // 2. Limit configured -> real % & warn tone
    const limitedAdapter = createAiUsageAdapter({
      navigator: nav,
      now: () => nowMs,
      backend: {
        buildUsageLimitsStatus: async () => ({
          limits: {
            requestsPerDay: null,
            requestsPerMonth: null,
            tokensPerDay: 100_000,
            tokensPerMonth: null,
            costUsdPerDay: null,
            costUsdPerMonth: null
          },
          items: [
            {
              key: 'tokensPerDay',
              period: 'day',
              metric: 'tokens',
              max: 100_000,
              used: 85_000,
              ratio: 0.85,
              state: 'warn',
              resetsAt: nowMs + 6 * 3_600_000
            }
          ]
        }),
        readGlobalUsage: async () => deltaMap(85_000, 1.2)
      }
    })

    const limitedSnap = await limitedAdapter.readSnapshot(makeCtx('ai-usage', { pageIndex: 0 }))
    expect(validateLauncherWidgetSnapshot(limitedSnap).ok).toBe(true)
    if (limitedSnap.body.kind === 'gauge') {
      expect(limitedSnap.body.percent).toBe(85)
      expect(limitedSnap.body.valueText).toBe('85%')
      expect(limitedSnap.body.tone).toBe('warning')
    }

    const openAudit = await limitedAdapter.invokeAction(makeCtx('ai-usage'), 'open-ai-usage')
    expect(openAudit.ok).toBe(true)
    expect(nav.openDestination).toHaveBeenCalledWith('settings-audit')
  })

  it('agenda: honest unsupported on Win/Linux, permission-required and live join on macOS', async () => {
    const nowMs = Date.UTC(2026, 11, 19, 14, 0, 0)
    const joinNextMeeting = vi.fn(async () => ({
      ok: true,
      url: 'https://meet.google.com/abc-defg-hij',
      platform: 'google-meet' as const
    }))
    const copyMeetingLink = vi.fn(async () => ({
      ok: true,
      url: 'https://meet.google.com/abc-defg-hij',
      platform: 'google-meet' as const
    }))

    const adapter = createAgendaAdapter({
      now: () => nowMs,
      backend: {
        getSchedule: async () => ({
          ok: true,
          status: 'supported',
          cached: false,
          fetchedAt: nowMs,
          data: [
            {
              id: 'evt-1',
              title: 'Board Confidential Review',
              calendarName: 'Executive',
              startMs: nowMs + 10 * 60_000,
              endMs: nowMs + 70 * 60_000,
              isAllDay: false,
              meetingLink: {
                url: 'https://meet.google.com/abc-defg-hij',
                platform: 'google-meet',
                label: 'Google Meet'
              }
            }
          ]
        }),
        joinNextMeeting,
        copyMeetingLink,
        openPrivacySettings: vi.fn(async () => ({ ok: true })),
        enableCalendar: vi.fn()
      }
    })

    // Non-macOS honest unsupported
    for (const platform of ['win32', 'linux'] as LauncherWidgetPlatform[]) {
      expect(adapter.checkAvailability(platform)).toEqual({
        availability: 'unsupported',
        reasonKey: 'corebox.widgets.unavailable.agendaUnsupportedPlatform'
      })
      const snap = await adapter.readSnapshot(makeCtx('agenda', { platform }))
      expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
      expect(snap.status).toBe('unavailable')
      expect(snap.reasonMessageKey).toBe('corebox.widgets.unavailable.agendaUnsupportedPlatform')
    }

    // macOS ready + privacy masking + Google Meet -> 'meet' mapping
    const macMasked = await adapter.readSnapshot(
      makeCtx('agenda', { platform: 'darwin', maskTitles: true })
    )
    expect(validateLauncherWidgetSnapshot(macMasked).ok).toBe(true)
    expect(macMasked.status).toBe('ready')
    expect(JSON.stringify(macMasked)).not.toContain('Board Confidential Review')
    expect(JSON.stringify(macMasked)).not.toContain('Executive')
    if (macMasked.body.kind === 'agenda') {
      expect(macMasked.body.items[0]?.meetingProvider).toBe('meet')
      expect(macMasked.body.items[0]?.maskedTitleKey).toBe('corebox.widgets.labels.maskedMeeting')
    }

    const joinRes = await adapter.invokeAction(
      makeCtx('agenda', { platform: 'darwin' }),
      'join-meeting'
    )
    expect(joinRes.ok).toBe(true)
    expect(joinRes.closeCoreBox).toBe(true)
    expect(joinNextMeeting).toHaveBeenCalledTimes(1)

    const copyRes = await adapter.invokeAction(
      makeCtx('agenda', { platform: 'darwin' }),
      'copy-meeting-link',
      { eventId: 'evt-1' }
    )
    expect(copyRes.ok).toBe(true)
    expect(copyMeetingLink).toHaveBeenCalledWith('evt-1')

    // Permission required path
    const permAdapter = createAgendaAdapter({
      now: () => nowMs,
      backend: {
        getSchedule: async () => ({
          ok: false,
          status: 'permission_required',
          reasonCode: 'MAC_CALENDAR_PERMISSION_DENIED',
          message: 'denied'
        }),
        joinNextMeeting,
        copyMeetingLink,
        openPrivacySettings: vi.fn(async () => ({ ok: true })),
        enableCalendar: vi.fn()
      }
    })
    const permSnap = await permAdapter.readSnapshot(makeCtx('agenda', { platform: 'darwin' }))
    expect(validateLauncherWidgetSnapshot(permSnap).ok).toBe(true)
    expect(permSnap.status).toBe('permission-required')
    expect(permSnap.primaryAction?.id).toBe('open-calendar-settings')
  })

  it('registers all 12 real built-in widget adapters with zero Phase 2 coming-soon placeholders', () => {
    const sampler = new HostMetricsSampler({ platform: 'darwin' })
    const adapters = createBuiltinLauncherWidgetAdapters({
      sampler,
      navigator: makeNavigator(),
      writeClipboardText: vi.fn(),
      openExternal: vi.fn(async () => undefined)
    })

    expect(adapters.map((a) => a.widgetType)).toEqual([
      'world-clocks',
      'cpu-usage',
      'memory-usage',
      'network-speed',
      'quick-ops-sessions',
      'floating-notes',
      'ai-sessions',
      'ai-usage',
      'agenda',
      'now-playing',
      'weather',
      'flight-tracker'
    ])

    for (const adapter of adapters) {
      const report = adapter.checkAvailability('darwin')
      expect(report.availability).toBe('available')
      expect(report.reasonKey).not.toBe('corebox.widgets.unavailable.comingSoon')
    }
    sampler.dispose()
  })

  it('emits unique per-item action IDs for world-clocks, floating-notes, and ai-sessions and invokes both prefixed and base IDs', async () => {
    const copied: string[] = []
    const worldClocks = createWorldClocksAdapter({
      now: () => Date.UTC(2026, 6, 15, 12, 0, 0),
      localTimeZone: () => 'UTC',
      writeClipboardText: (text) => copied.push(text)
    })
    const clocksCtx = makeCtx('world-clocks', {
      settings: {
        cities: [
          { id: 'tokyo', city: 'Tokyo', timeZone: 'Asia/Tokyo' },
          { id: 'london', city: 'London', timeZone: 'Europe/London' },
          { id: 'nyc', city: 'New York', timeZone: 'America/New_York' }
        ]
      }
    })
    const clocksSnap = await worldClocks.readSnapshot(clocksCtx)
    expect(validateLauncherWidgetSnapshot(clocksSnap).ok).toBe(true)
    const clockActionIds = (clocksSnap.actions ?? []).map((a) => a.id)
    expect(new Set(clockActionIds).size).toBe(3)
    expect(clocksSnap.primaryAction?.id).toBe(clockActionIds[0])
    expect(clockActionIds[1]).toBe('copy-city:london')
    expect(clockActionIds[2]).toBe('copy-city:nyc')

    // Prefixed ID works even without payload, and bare ID still works with payload
    const prefixedClockRes = await worldClocks.invokeAction(clocksCtx, clockActionIds[2]!)
    expect(prefixedClockRes.ok).toBe(true)
    expect(copied[0]).toContain('New York')
    const bareClockRes = await worldClocks.invokeAction(clocksCtx, 'copy-city', {
      cityId: 'london'
    })
    expect(bareClockRes.ok).toBe(true)
    expect(copied[1]).toContain('London')

    // floating-notes unique action IDs
    const showWindow = vi.fn(async () => ({ ok: true }))
    const notesAdapter = createFloatingNotesAdapter({
      now: () => 200_000,
      backend: {
        listNotes: async () => [
          {
            id: 'note-1',
            fileName: 'note-1.md',
            title: 'Alpha',
            excerpt: 'First',
            updatedAt: 190_000,
            mtimeMs: 190_000,
            byteLength: 10
          },
          {
            id: 'note-2',
            fileName: 'note-2.md',
            title: 'Beta',
            excerpt: 'Second',
            updatedAt: 180_000,
            mtimeMs: 180_000,
            byteLength: 12
          }
        ],
        showWindow
      }
    })
    const notesSnap = await notesAdapter.readSnapshot(makeCtx('floating-notes'))
    expect(validateLauncherWidgetSnapshot(notesSnap).ok).toBe(true)
    const openNoteActions = (notesSnap.actions ?? []).filter((a) => a.id.startsWith('open-note:'))
    expect(openNoteActions.map((a) => a.id)).toEqual(['open-note:note-1', 'open-note:note-2'])
    expect(notesSnap.primaryAction?.id).toBe('open-note:note-1')

    await notesAdapter.invokeAction(makeCtx('floating-notes'), 'open-note:note-2')
    expect(showWindow).toHaveBeenCalledWith({ noteId: 'note-2' })
    await notesAdapter.invokeAction(makeCtx('floating-notes'), 'open-note', { noteId: 'note-1' })
    expect(showWindow).toHaveBeenCalledWith({ noteId: 'note-1' })

    // ai-sessions unique action IDs
    const openConversation = vi.fn(() => true)
    const aiSessionsAdapter = createAiSessionsAdapter({
      now: () => 300_000,
      navigator: {
        openDestination: vi.fn(() => true),
        openConversation,
        openManageWidgets: vi.fn(() => true)
      },
      backend: {
        listConversations: async () => [
          {
            id: 'conv-1',
            title: 'Design Review',
            projectId: null,
            createdAt: 100,
            updatedAt: 290_000
          },
          {
            id: 'conv-2',
            title: 'Perf Audit',
            projectId: null,
            createdAt: 100,
            updatedAt: 280_000
          }
        ],
        getOrchestrationSummary: async () => ({ activeRuns: 0, pendingApprovals: 0 })
      }
    })
    const aiSnap = await aiSessionsAdapter.readSnapshot(makeCtx('ai-sessions'))
    expect(validateLauncherWidgetSnapshot(aiSnap).ok).toBe(true)
    const openConvActions = (aiSnap.actions ?? []).filter((a) =>
      a.id.startsWith('open-conversation:')
    )
    expect(openConvActions.map((a) => a.id)).toEqual([
      'open-conversation:conv-1',
      'open-conversation:conv-2'
    ])
    expect(aiSnap.primaryAction?.id).toBe('open-conversation:conv-1')

    await aiSessionsAdapter.invokeAction(makeCtx('ai-sessions'), 'open-conversation:conv-2')
    expect(openConversation).toHaveBeenCalledWith('conv-2')
    await aiSessionsAdapter.invokeAction(makeCtx('ai-sessions'), 'open-conversation', {
      conversationId: 'conv-1'
    })
    expect(openConversation).toHaveBeenCalledWith('conv-1')
  })

  it('sanitizes empty titles and control characters (\\t, \\r, \\n) so snapshots always pass schema validation', async () => {
    const nowMs = Date.UTC(2026, 6, 15, 10, 0, 0)

    // 1. world-clocks with control chars in custom city label
    const clocks = createWorldClocksAdapter({
      now: () => nowMs,
      localTimeZone: () => 'UTC',
      writeClipboardText: vi.fn()
    })
    const clocksSnap = await clocks.readSnapshot(
      makeCtx('world-clocks', {
        settings: {
          cities: [
            { id: 'custom-1', city: 'New\tYork\r\nHQ', timeZone: 'America/New_York' },
            { id: 'custom-2', city: '\n\t  ', timeZone: 'Asia/Tokyo' }
          ]
        }
      })
    )
    expect(validateLauncherWidgetSnapshot(clocksSnap).ok).toBe(true)
    if (clocksSnap.body.kind === 'clocks') {
      expect(clocksSnap.body.items[0]?.city).toBe('New York HQ')
      expect(clocksSnap.body.items[1]?.city).toBe('Tokyo')
    }

    // 2. floating-notes with empty title (untitled note), newline title, and whitespace-only/newline excerpts
    const notes = createFloatingNotesAdapter({
      now: () => nowMs,
      backend: {
        listNotes: async () => [
          {
            id: 'untitled-1',
            fileName: 'untitled-1.md',
            title: '',
            excerpt: '\n\t  ',
            updatedAt: nowMs - 1_000,
            mtimeMs: nowMs - 1_000,
            byteLength: 4
          },
          {
            id: 'multiline-2',
            fileName: 'multiline-2.md',
            title: 'Sprint\tNotes\nDay 2',
            excerpt: 'Line 1\r\nLine 2\tEnd',
            updatedAt: nowMs - 2_000,
            mtimeMs: nowMs - 2_000,
            byteLength: 32
          }
        ],
        showWindow: vi.fn(async () => ({ ok: true }))
      }
    })
    const notesSnap = await notes.readSnapshot(makeCtx('floating-notes'))
    expect(validateLauncherWidgetSnapshot(notesSnap).ok).toBe(true)
    if (notesSnap.body.kind === 'list') {
      expect(notesSnap.body.items[0]?.title).toBe('untitled-1')
      expect(notesSnap.body.items[0]?.subtitle).toBeUndefined()
      expect(notesSnap.body.items[1]?.title).toBe('Sprint Notes Day 2')
      expect(notesSnap.body.items[1]?.subtitle).toBe('Line 1 Line 2 End')
    }

    // 3. ai-sessions with empty & multiline titles
    const aiSessions = createAiSessionsAdapter({
      now: () => nowMs,
      navigator: {
        openDestination: vi.fn(() => true),
        openConversation: vi.fn(() => true),
        openManageWidgets: vi.fn(() => true)
      },
      backend: {
        listConversations: async () => [
          {
            id: 'conv-empty',
            title: '\r\n\t',
            projectId: null,
            createdAt: 1,
            updatedAt: nowMs - 1_000
          },
          {
            id: 'conv-nl',
            title: 'Refactor\nCoreBox\tWidgets',
            projectId: null,
            createdAt: 1,
            updatedAt: nowMs - 2_000
          }
        ],
        getOrchestrationSummary: async () => ({ activeRuns: 0, pendingApprovals: 0 })
      }
    })
    const aiSnap = await aiSessions.readSnapshot(makeCtx('ai-sessions'))
    expect(validateLauncherWidgetSnapshot(aiSnap).ok).toBe(true)
    if (aiSnap.body.kind === 'list') {
      expect(aiSnap.body.items[0]?.title).toBe('conv-empty')
      expect(aiSnap.body.items[1]?.title).toBe('Refactor CoreBox Widgets')
    }

    // 4. agenda with control chars in title & calendarName
    const agenda = createAgendaAdapter({
      now: () => nowMs,
      backend: {
        getSchedule: async () => ({
          ok: true,
          status: 'supported',
          cached: false,
          fetchedAt: nowMs,
          data: [
            {
              id: 'evt-ctrl',
              title: 'Quarterly\nSync\tQ3',
              calendarName: 'Work\r\nTeam',
              startMs: nowMs + 15 * 60_000,
              endMs: nowMs + 45 * 60_000,
              isAllDay: false,
              meetingLink: null
            },
            {
              id: 'evt-empty-cal',
              title: '\t\n',
              calendarName: '\r\n ',
              startMs: nowMs + 60 * 60_000,
              endMs: nowMs + 90 * 60_000,
              isAllDay: false,
              meetingLink: null
            }
          ]
        }),
        joinNextMeeting: vi.fn(async () => ({ ok: true })),
        copyMeetingLink: vi.fn(async () => ({ ok: true })),
        openPrivacySettings: vi.fn(async () => ({ ok: true })),
        enableCalendar: vi.fn()
      }
    })
    const agendaSnap = await agenda.readSnapshot(makeCtx('agenda', { platform: 'darwin' }))
    expect(validateLauncherWidgetSnapshot(agendaSnap).ok).toBe(true)
    if (agendaSnap.body.kind === 'agenda') {
      expect(agendaSnap.body.items[0]?.title).toBe('Quarterly Sync Q3')
      expect(agendaSnap.body.items[0]?.calendarName).toBe('Work Team')
      expect(agendaSnap.body.items[1]?.title).toBe('evt-empty-cal')
      expect(agendaSnap.body.items[1]?.calendarName).toBeUndefined()
    }
  })

  it('agenda: joins the focused page meeting by exact eventId via openValidatedExternalUrl and never falls back to a different meeting', async () => {
    const nowMs = Date.UTC(2026, 11, 19, 14, 0, 0)
    const openedUrls: string[] = []
    const joinNextMeeting = vi.fn(async () => ({
      ok: true,
      url: 'https://zoom.us/j/111111111',
      platform: 'zoom' as const
    }))
    let events = [
      {
        id: 'evt-a',
        title: 'Event A (Page 0)',
        calendarName: 'Work',
        startMs: nowMs + 10 * 60_000,
        endMs: nowMs + 40 * 60_000,
        isAllDay: false,
        meetingLink: {
          url: 'https://zoom.us/j/111111111',
          platform: 'zoom' as const,
          label: 'Zoom'
        }
      },
      {
        id: 'evt-b',
        title: 'Event B (Page 1)',
        calendarName: 'Work',
        startMs: nowMs + 60 * 60_000,
        endMs: nowMs + 120 * 60_000,
        isAllDay: false,
        meetingLink: {
          url: 'https://meet.google.com/bbb-cccc-ddd',
          platform: 'google-meet' as const,
          label: 'Google Meet'
        }
      },
      {
        id: 'evt-unsafe',
        title: 'Unsafe Link Event',
        calendarName: 'Work',
        startMs: nowMs + 180 * 60_000,
        endMs: nowMs + 210 * 60_000,
        isAllDay: false,
        meetingLink: {
          url: 'javascript:alert(1)',
          platform: 'other' as const,
          label: 'Unsafe'
        }
      }
    ]

    const adapter = createAgendaAdapter({
      now: () => nowMs,
      openExternal: async (url) => {
        openedUrls.push(url)
      },
      backend: {
        getSchedule: async () => ({
          ok: true,
          status: 'supported',
          cached: false,
          fetchedAt: nowMs,
          data: events
        }),
        joinNextMeeting,
        copyMeetingLink: vi.fn(async () => ({ ok: true })),
        openPrivacySettings: vi.fn(async () => ({ ok: true })),
        enableCalendar: vi.fn()
      }
    })

    // Page 1 focuses evt-b: BOTH primaryAction and actions join descriptor carry payload.eventId = 'evt-b'
    const page1 = await adapter.readSnapshot(
      makeCtx('agenda', { platform: 'darwin', pageIndex: 1 })
    )
    expect(validateLauncherWidgetSnapshot(page1).ok).toBe(true)
    expect(page1.primaryAction).toMatchObject({
      id: 'join-meeting',
      payload: { eventId: 'evt-b' }
    })
    expect(page1.actions?.find((a) => a.id === 'join-meeting')?.payload).toEqual({
      eventId: 'evt-b'
    })

    // Joining page 1 opens evt-b's Google Meet link directly, NOT evt-a via joinNextMeeting()
    const joinB = await adapter.invokeAction(
      makeCtx('agenda', { platform: 'darwin', pageIndex: 1 }),
      'join-meeting',
      page1.primaryAction?.payload
    )
    expect(joinB.ok).toBe(true)
    expect(joinB.closeCoreBox).toBe(true)
    expect(openedUrls).toEqual(['https://meet.google.com/bbb-cccc-ddd'])
    expect(joinNextMeeting).not.toHaveBeenCalled()

    // Disallowed URL protocol fails closed without invoking openExternal
    const unsafeJoin = await adapter.invokeAction(
      makeCtx('agenda', { platform: 'darwin' }),
      'join-meeting',
      { eventId: 'evt-unsafe' }
    )
    expect(unsafeJoin.ok).toBe(false)
    expect(openedUrls).toHaveLength(1)

    // If evt-b disappeared from the schedule, MUST return ok: false instead of joining evt-a
    events = [events[0]!]
    const disappearedJoin = await adapter.invokeAction(
      makeCtx('agenda', { platform: 'darwin' }),
      'join-meeting',
      { eventId: 'evt-b' }
    )
    expect(disappearedJoin.ok).toBe(false)
    expect(disappearedJoin.code).toBe('MAC_CALENDAR_NO_MEETING_LINK')
    expect(disappearedJoin.messageKey).toBe('corebox.widgets.feedback.noMeetingLink')
    expect(openedUrls).toHaveLength(1)
    expect(joinNextMeeting).not.toHaveBeenCalled()
  })

  it('floating-notes: uses bounded listRecentNotes(limit) when available instead of full listNotes()', async () => {
    const listNotes = vi.fn(async () => [])
    const listRecentNotes = vi.fn(async (limit: number) => [
      {
        id: 'recent-1',
        fileName: 'recent-1.md',
        title: `Bounded Top ${limit}`,
        excerpt: 'Fast summary',
        updatedAt: 190_000,
        mtimeMs: 190_000,
        byteLength: 42
      }
    ])

    const adapter = createFloatingNotesAdapter({
      now: () => 200_000,
      backend: {
        listNotes,
        listRecentNotes,
        showWindow: vi.fn(async () => undefined)
      }
    })

    const snap = await adapter.readSnapshot(makeCtx('floating-notes'))
    expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
    expect(listRecentNotes).toHaveBeenCalledWith(8)
    expect(listNotes).not.toHaveBeenCalled()
    if (snap.body.kind === 'list') {
      expect(snap.body.items[0]?.title).toBe('Bounded Top 8')
    }
  })

  it('quick-ops-sessions: enforces exact sessionId matching on stale sessions and extends Pomodoro breaks in place', async () => {
    const nowMs = 500_000
    let sessions: QuickOpsSession[] = [
      {
        id: 'quick-ops:pomodoro:cycle2-break',
        kind: 'pomodoro',
        startedAt: nowMs - 60_000,
        durationMs: 5 * 60_000,
        pausedAt: nowMs - 10_000,
        remainingMs: 4 * 60_000,
        pomodoro: {
          mode: 'cycle',
          phase: 'break',
          cycle: 2,
          totalCycles: 4,
          focusDurationMs: 25 * 60_000,
          breakDurationMs: 5 * 60_000
        }
      }
    ]

    const startPomodoro = vi.fn(() => {
      throw new Error('extend-5m must never restart Pomodoro via startPomodoro')
    })
    const pauseTimer = vi.fn(() => null)
    const stopTimer = vi.fn(() => true)
    let allowExtend = true
    const extendPomodoro = vi.fn((extraMs: number) => {
      if (!allowExtend) return null
      const current = sessions.find((s) => s.kind === 'pomodoro')
      if (!current) return null
      const updated: QuickOpsSession = {
        ...current,
        durationMs: current.durationMs + extraMs,
        remainingMs: (current.remainingMs ?? 0) + extraMs
      }
      sessions = [updated]
      return updated
    })

    const backend: QuickOpsSessionsBackend = {
      listSessions: () => sessions,
      startPomodoro,
      pausePomodoro: vi.fn(() => null),
      resumePomodoro: vi.fn(() => null),
      extendPomodoro,
      stopPomodoro: vi.fn(() => true),
      startTimer: vi.fn() as never,
      pauseTimer,
      resumeTimer: vi.fn(() => null),
      extendTimer: vi.fn(() => null),
      stopTimer,
      startKeepAwake: vi.fn() as never,
      extendKeepAwake: vi.fn(() => null),
      stopKeepAwake: vi.fn(() => false),
      startSystemAwake: vi.fn() as never,
      extendSystemAwake: vi.fn(() => null),
      stopSystemAwake: vi.fn(() => false),
      pauseStopwatch: vi.fn(() => null),
      resumeStopwatch: vi.fn(() => null),
      resetStopwatch: vi.fn(() => false)
    }

    const adapter = createQuickOpsSessionsAdapter({ backend, now: () => nowMs })
    const snap = await adapter.readSnapshot(makeCtx('quick-ops-sessions'))
    expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)

    // Every per-session action descriptor carries the exact session.id
    expect(snap.primaryAction?.payload).toEqual({
      sessionId: 'quick-ops:pomodoro:cycle2-break',
      kind: 'pomodoro'
    })
    for (const actionId of ['resume', 'extend-5m', 'stop']) {
      expect(snap.actions?.find((a) => a.id === actionId)?.payload).toEqual({
        sessionId: 'quick-ops:pomodoro:cycle2-break',
        kind: 'pomodoro'
      })
    }

    // In-place Pomodoro break extend preserves sessionId, break phase, cycle 2, and paused state
    const extended = await adapter.invokeAction(
      makeCtx('quick-ops-sessions'),
      'extend-5m',
      snap.actions?.find((a) => a.id === 'extend-5m')?.payload
    )
    expect(extended.ok).toBe(true)
    expect(extendPomodoro).toHaveBeenCalledWith(5 * 60_000)
    expect(startPomodoro).not.toHaveBeenCalled()
    expect(sessions[0]?.id).toBe('quick-ops:pomodoro:cycle2-break')
    expect(sessions[0]?.pausedAt).toBe(nowMs - 10_000)
    expect(sessions[0]?.pomodoro?.phase).toBe('break')
    expect(sessions[0]?.pomodoro?.cycle).toBe(2)
    expect(sessions[0]?.remainingMs).toBe(9 * 60_000)

    // If backend extend returns null, adapter MUST report ok: false
    allowExtend = false
    const failedExtend = await adapter.invokeAction(makeCtx('quick-ops-sessions'), 'extend-5m', {
      sessionId: 'quick-ops:pomodoro:cycle2-break',
      kind: 'pomodoro'
    })
    expect(failedExtend.ok).toBe(false)
    expect(failedExtend.code).toBe('EXTEND_FAILED')

    // Session expires and a different session (timer) becomes active -> stale sessionId MUST be rejected
    sessions = [
      {
        id: 'quick-ops:timer:different',
        kind: 'timer',
        startedAt: nowMs,
        durationMs: 10 * 60_000,
        expiresAt: nowMs + 10 * 60_000
      }
    ]
    for (const actionId of ['pause', 'resume', 'extend-5m', 'stop']) {
      const staleRes = await adapter.invokeAction(makeCtx('quick-ops-sessions'), actionId, {
        sessionId: 'quick-ops:pomodoro:cycle2-break',
        kind: 'pomodoro'
      })
      expect(staleRes.ok).toBe(false)
      expect(staleRes.code).toBe('SESSION_NOT_FOUND')
    }
    expect(pauseTimer).not.toHaveBeenCalled()
    expect(stopTimer).not.toHaveBeenCalled()
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.id).toBe('quick-ops:timer:different')
  })
})
