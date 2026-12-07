import type {
  MaybePromise,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey
} from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import { clipboard, shell } from 'electron'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { openValidatedExternalUrl } from '../../utils/external-url-policy'
import { createLogger } from '../../utils/logger'
import { BaseModule } from '../abstract-base-module'
import { isMainStorageReady, useMainStorage } from '../storage'
import { MacCalendarSearchProvider } from './calendar-provider'
import {
  MAC_CALENDAR_PRIVACY_SETTINGS_URL,
  MacCalendarReader,
  type CalendarExecFileFn
} from './calendar-reader'
import {
  MacCalendarEvents,
  type MacCalendarCopyLinkResult,
  type MacCalendarJoinResult,
  type MacCalendarScheduleRequest
} from './events'
import { selectNextMeeting } from './meeting-link-extractor'
import { CalendarTraySummaryBridge, type MenuBarSummaryTarget } from './tray-summary-bridge'
import {
  DEFAULT_MAC_CALENDAR_SETTINGS,
  MAC_CALENDAR_STORAGE_KEY,
  normalizeMacCalendarSettings,
  type CalendarEventItem,
  type MacCalendarResult,
  type MacCalendarSettings,
  type MacCalendarStateSnapshot,
  type NextMeetingSummary
} from './types'

export * from './calendar-provider'
export * from './calendar-reader'
export * from './events'
export * from './meeting-link-extractor'
export * from './tray-summary-bridge'
export * from './types'

const macCalendarLog = createLogger('MacCalendar')

export interface MacCalendarTransport {
  on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
}

export interface MacCalendarModuleDeps {
  platform?: NodeJS.Platform
  execFileFn?: CalendarExecFileFn
  now?: () => number
  storage?: {
    isReady: () => boolean
    getConfig: (key: string) => unknown
    saveConfig: (key: string, value: unknown) => void
  }
  openExternalUrl?: (url: string) => Promise<void>
  writeClipboardText?: (text: string) => void
  trayTarget?: MenuBarSummaryTarget
  registerSearchProvider?: (provider: MacCalendarSearchProvider) => void
  unregisterSearchProvider?: (providerId: string) => void
  transport?: MacCalendarTransport
}

function assertHostOwnedCalendar(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(`[MacCalendar] Plugin '${pluginId}' cannot control host calendar integration`)
  }
}

function createDefaultTrayTarget(): MenuBarSummaryTarget {
  return {
    setMeetingSummaryTitle: (title, tooltip) => {
      void import('../tray/tray-manager')
        .then(({ trayManagerModule }) => {
          trayManagerModule.setMeetingSummaryTitle?.(title, tooltip)
        })
        .catch(() => {})
    }
  }
}

export class MacCalendarModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('MacCalendar')
  name: ModuleKey = MacCalendarModule.key

  private readonly reader: MacCalendarReader
  private readonly provider: MacCalendarSearchProvider
  private readonly trayBridge: CalendarTraySummaryBridge
  private readonly now: () => number
  private readonly storage: NonNullable<MacCalendarModuleDeps['storage']>
  private readonly openExternalUrl: (url: string) => Promise<void>
  private readonly writeClipboardText: (text: string) => void
  private readonly registerSearchProvider: (provider: MacCalendarSearchProvider) => void
  private readonly unregisterSearchProvider: (providerId: string) => void
  private readonly transportOverride?: MacCalendarTransport

  private settings: MacCalendarSettings = { ...DEFAULT_MAC_CALENDAR_SETTINGS }
  private disposers: Array<() => void> = []
  private providerRegistered = false

  constructor(deps: MacCalendarModuleDeps = {}) {
    super(MacCalendarModule.key, { create: false })
    this.now = deps.now ?? Date.now
    this.reader = new MacCalendarReader({
      platform: deps.platform,
      execFileFn: deps.execFileFn,
      now: this.now
    })
    this.storage = deps.storage ?? {
      isReady: () => isMainStorageReady(),
      getConfig: (key) => useMainStorage().getConfig(key),
      saveConfig: (key, value) => {
        useMainStorage().saveConfig(key, value)
      }
    }
    this.openExternalUrl = deps.openExternalUrl ?? ((url) => shell.openExternal(url))
    this.writeClipboardText = deps.writeClipboardText ?? ((text) => clipboard.writeText(text))
    this.registerSearchProvider =
      deps.registerSearchProvider ??
      ((provider) => {
        void import('../box-tool/search-engine/search-core')
          .then(({ SearchEngineCore }) => {
            SearchEngineCore.getInstance().registerProvider(provider)
          })
          .catch((error) => {
            macCalendarLog.warn('Failed to register MacCalendar search provider', { error })
          })
      })
    this.unregisterSearchProvider =
      deps.unregisterSearchProvider ??
      ((providerId) => {
        void import('../box-tool/search-engine/search-core')
          .then(({ SearchEngineCore }) => {
            SearchEngineCore.getInstance().unregisterProvider(providerId)
          })
          .catch(() => {
            // SearchEngineCore may already be destroyed during shutdown.
          })
      })
    this.transportOverride = deps.transport

    this.provider = new MacCalendarSearchProvider({
      isSupportedPlatform: () => this.reader.isSupportedPlatform(),
      getSettings: () => this.getSettings(),
      getSchedule: (options) => this.getSchedule(options),
      joinUrl: (url) => this.openMeetingUrl(url),
      copyText: (text) => this.copyTextToClipboard(text),
      openPrivacySettings: () => this.openPrivacySettings(),
      now: this.now
    })

    this.trayBridge = new CalendarTraySummaryBridge({
      reader: this.reader,
      getSettings: () => this.getSettings(),
      target: deps.trayTarget ?? createDefaultTrayTarget(),
      now: this.now
    })
  }

  getSettings(): MacCalendarSettings {
    return { ...this.settings }
  }

  getSearchProvider(): MacCalendarSearchProvider {
    return this.provider
  }

  isTraySummaryActive(): boolean {
    return this.trayBridge.isActive()
  }

  getState(): MacCalendarStateSnapshot {
    const cached = this.reader.getCachedEvents()
    const nextMeeting = cached
      ? selectNextMeeting(cached.events, { nowMs: this.now() })
      : this.trayBridge.getLastSummary()
    return {
      platform: this.reader.getPlatform(),
      supported: this.reader.isSupportedPlatform(),
      settings: this.getSettings(),
      permissionState: this.reader.getPermissionState(),
      cachedEventCount: cached ? cached.events.length : 0,
      lastFetchedAt: cached ? cached.fetchedAt : null,
      nextMeeting,
      menuBarTitle: this.trayBridge.getLastTitle()
    }
  }

  updateSettings(patch: Partial<MacCalendarSettings>): MacCalendarStateSnapshot {
    const merged = normalizeMacCalendarSettings({
      ...this.settings,
      ...patch
    })
    this.settings = merged

    if (!merged.enabled) {
      this.reader.invalidateCache()
    }

    if (this.storage.isReady()) {
      try {
        this.storage.saveConfig(MAC_CALENDAR_STORAGE_KEY, merged)
      } catch (error) {
        macCalendarLog.warn('Failed to persist MacCalendar settings', { error })
      }
    }

    this.trayBridge.sync()
    return this.getState()
  }

  async getSchedule(
    options: MacCalendarScheduleRequest = {}
  ): Promise<MacCalendarResult<CalendarEventItem[]>> {
    return await this.reader.readUpcomingEvents(this.settings, {
      forceRefresh: options.forceRefresh === true
    })
  }

  async getNextMeeting(
    options: MacCalendarScheduleRequest & { requireMeetingLink?: boolean } = {}
  ): Promise<MacCalendarResult<NextMeetingSummary | null>> {
    const result = await this.getSchedule(options)
    if (!result.ok) {
      return result
    }
    const next = selectNextMeeting(result.data, {
      requireMeetingLink: options.requireMeetingLink,
      nowMs: this.now()
    })
    return {
      ok: true,
      status: 'supported',
      data: next,
      cached: result.cached,
      fetchedAt: result.fetchedAt
    }
  }

  async joinNextMeeting(): Promise<MacCalendarJoinResult> {
    const nextResult = await this.getNextMeeting({ requireMeetingLink: true })
    if (!nextResult.ok) {
      return {
        ok: false,
        reasonCode: nextResult.reasonCode,
        message: nextResult.message
      }
    }
    const link = nextResult.data?.event.meetingLink
    if (!link) {
      return {
        ok: false,
        reasonCode: 'MAC_CALENDAR_NO_UPCOMING_MEETING_LINK',
        message: 'No upcoming meeting with a supported video-conference link was found.'
      }
    }
    const opened = await this.openMeetingUrl(link.url)
    return {
      ok: opened.ok,
      url: link.url,
      platform: link.platform,
      reasonCode: opened.reasonCode,
      message: opened.ok ? undefined : 'Failed to open meeting link.'
    }
  }

  async copyMeetingLink(eventId?: string): Promise<MacCalendarCopyLinkResult> {
    const schedule = await this.getSchedule()
    if (!schedule.ok) {
      return {
        ok: false,
        reasonCode: schedule.reasonCode,
        message: schedule.message
      }
    }

    const targetEvent = eventId
      ? schedule.data.find((item) => item.id === eventId)
      : selectNextMeeting(schedule.data, { requireMeetingLink: true, nowMs: this.now() })?.event

    const link = targetEvent?.meetingLink
    if (!link) {
      return {
        ok: false,
        reasonCode: 'MAC_CALENDAR_NO_MEETING_LINK',
        message: 'No meeting link available to copy.'
      }
    }

    const copied = this.copyTextToClipboard(link.url)
    return {
      ok: copied,
      url: link.url,
      platform: link.platform,
      reasonCode: copied ? undefined : 'MAC_CALENDAR_CLIPBOARD_FAILED'
    }
  }

  async openPrivacySettings(): Promise<{ ok: boolean; reasonCode?: string }> {
    if (!this.reader.isSupportedPlatform()) {
      return { ok: false, reasonCode: 'MAC_CALENDAR_UNSUPPORTED_PLATFORM' }
    }
    try {
      await this.openExternalUrl(MAC_CALENDAR_PRIVACY_SETTINGS_URL)
      return { ok: true }
    } catch {
      return { ok: false, reasonCode: 'MAC_CALENDAR_OPEN_SETTINGS_FAILED' }
    }
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    this.hydrateSettingsFromStorage()
    this.registerTransportHandlers(ctx)
    if (!this.providerRegistered) {
      this.registerSearchProvider(this.provider)
      this.providerRegistered = true
    }

    // Strict zero-cost invariant (#20): only activate menu-bar countdown timer when
    // BOTH explicitly opted-in (`enabled`) AND `showInMenuBar` are true on macOS.
    if (this.settings.enabled && this.settings.showInMenuBar && this.reader.isSupportedPlatform()) {
      this.trayBridge.sync()
    }
  }

  onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): MaybePromise<void> {
    this.trayBridge.destroy()
    this.reader.invalidateCache()
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }
    if (this.providerRegistered) {
      this.unregisterSearchProvider(this.provider.id)
      this.providerRegistered = false
    }
  }

  private hydrateSettingsFromStorage(): void {
    if (!this.storage.isReady()) {
      this.settings = { ...DEFAULT_MAC_CALENDAR_SETTINGS }
      return
    }
    try {
      const raw = this.storage.getConfig(MAC_CALENDAR_STORAGE_KEY)
      this.settings = normalizeMacCalendarSettings(raw)
    } catch {
      this.settings = { ...DEFAULT_MAC_CALENDAR_SETTINGS }
    }
  }

  private resolveTransport(ctx: ModuleInitContext<TalexEvents>): MacCalendarTransport | null {
    if (this.transportOverride) return this.transportOverride
    if (!ctx || (!ctx.runtime && !ctx.app)) return null
    const runtime = resolveMainRuntime(ctx, 'MacCalendarModule.onInit')
    return runtime.transport as unknown as MacCalendarTransport
  }

  private registerTransportHandlers(ctx: ModuleInitContext<TalexEvents>): void {
    for (const dispose of this.disposers.splice(0)) dispose()
    const transport = this.resolveTransport(ctx)
    if (!transport) return

    this.disposers.push(
      transport.on(MacCalendarEvents.getState, ((_payload: void, context: HandlerContext) => {
        assertHostOwnedCalendar(context)
        return this.getState()
      }) as never),
      transport.on(MacCalendarEvents.setSettings, ((
        payload: Partial<MacCalendarSettings>,
        context: HandlerContext
      ) => {
        assertHostOwnedCalendar(context)
        return this.updateSettings(payload ?? {})
      }) as never),
      transport.on(MacCalendarEvents.getSchedule, (async (
        payload: MacCalendarScheduleRequest | undefined,
        context: HandlerContext
      ) => {
        assertHostOwnedCalendar(context)
        return await this.getSchedule(payload)
      }) as never),
      transport.on(MacCalendarEvents.getNextMeeting, (async (
        payload: MacCalendarScheduleRequest | undefined,
        context: HandlerContext
      ) => {
        assertHostOwnedCalendar(context)
        return await this.getNextMeeting(payload)
      }) as never),
      transport.on(MacCalendarEvents.joinNextMeeting, (async (
        _payload: void,
        context: HandlerContext
      ) => {
        assertHostOwnedCalendar(context)
        return await this.joinNextMeeting()
      }) as never),
      transport.on(MacCalendarEvents.copyMeetingLink, (async (
        payload: { eventId?: string } | undefined,
        context: HandlerContext
      ) => {
        assertHostOwnedCalendar(context)
        return await this.copyMeetingLink(payload?.eventId)
      }) as never),
      transport.on(MacCalendarEvents.openPrivacySettings, (async (
        _payload: void,
        context: HandlerContext
      ) => {
        assertHostOwnedCalendar(context)
        return await this.openPrivacySettings()
      }) as never)
    )
  }

  private async openMeetingUrl(rawUrl: string): Promise<{ ok: boolean; reasonCode?: string }> {
    try {
      let parsed: URL
      try {
        parsed = new URL(rawUrl.trim())
      } catch {
        return { ok: false, reasonCode: 'MAC_CALENDAR_URL_INVALID_URL' }
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { ok: false, reasonCode: 'MAC_CALENDAR_URL_BLOCKED_PROTOCOL' }
      }
      if (parsed.username || parsed.password) {
        return { ok: false, reasonCode: 'MAC_CALENDAR_URL_CREDENTIALS_DISALLOWED' }
      }
      const decision = await openValidatedExternalUrl(parsed.toString(), {
        opener: this.openExternalUrl
      })
      if (!decision.allowed) {
        return { ok: false, reasonCode: `MAC_CALENDAR_URL_${decision.reason.toUpperCase()}` }
      }
      return { ok: true }
    } catch {
      return { ok: false, reasonCode: 'MAC_CALENDAR_OPEN_URL_FAILED' }
    }
  }

  private copyTextToClipboard(text: string): boolean {
    try {
      this.writeClipboardText(text)
      return true
    } catch {
      return false
    }
  }
}

export const macCalendarModule = new MacCalendarModule()
