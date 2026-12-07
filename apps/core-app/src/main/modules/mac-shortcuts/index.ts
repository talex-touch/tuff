import type {
  MaybePromise,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey
} from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { createLogger } from '../../utils/logger'
import { BaseModule } from '../abstract-base-module'
import { isMainStorageReady, useMainStorage } from '../storage'
import { MacShortcutsEvents } from './events'
import { MacShortcutsSearchProvider } from './shortcuts-provider'
import { MacShortcutsRunner, type ShortcutsExecFileFn } from './shortcuts-runner'
import {
  DEFAULT_MAC_SHORTCUTS_SETTINGS,
  MAC_SHORTCUTS_STORAGE_KEY,
  normalizeMacShortcutsSettings,
  type MacShortcutsListResult,
  type MacShortcutsRunResult,
  type MacShortcutsSettings,
  type MacShortcutsStateSnapshot
} from './types'

export * from './events'
export * from './shortcuts-provider'
export * from './shortcuts-runner'
export * from './types'

const macShortcutsLog = createLogger('MacShortcuts')

export interface MacShortcutsTransport {
  on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
}

export interface MacShortcutsModuleDeps {
  platform?: NodeJS.Platform
  execFileFn?: ShortcutsExecFileFn
  now?: () => number
  storage?: {
    isReady: () => boolean
    getConfig: (key: string) => unknown
    saveConfig: (key: string, value: unknown) => void
  }
  registerSearchProvider?: (provider: MacShortcutsSearchProvider) => void
  unregisterSearchProvider?: (providerId: string) => void
  transport?: MacShortcutsTransport
}

function assertHostOwnedShortcuts(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(`[MacShortcuts] Plugin '${pluginId}' cannot control host Apple Shortcuts`)
  }
}

export class MacShortcutsModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('MacShortcuts')
  name: ModuleKey = MacShortcutsModule.key

  private readonly runner: MacShortcutsRunner
  private readonly provider: MacShortcutsSearchProvider
  private readonly storage: NonNullable<MacShortcutsModuleDeps['storage']>
  private readonly registerSearchProvider: (provider: MacShortcutsSearchProvider) => void
  private readonly unregisterSearchProvider: (providerId: string) => void
  private readonly transportOverride?: MacShortcutsTransport

  private settings: MacShortcutsSettings = { ...DEFAULT_MAC_SHORTCUTS_SETTINGS }
  private disposers: Array<() => void> = []
  private providerRegistered = false

  constructor(deps: MacShortcutsModuleDeps = {}) {
    super(MacShortcutsModule.key, { create: false })
    this.runner = new MacShortcutsRunner({
      platform: deps.platform,
      execFileFn: deps.execFileFn,
      now: deps.now
    })
    this.storage = deps.storage ?? {
      isReady: () => isMainStorageReady(),
      getConfig: (key) => useMainStorage().getConfig(key),
      saveConfig: (key, value) => {
        useMainStorage().saveConfig(key, value)
      }
    }
    this.registerSearchProvider =
      deps.registerSearchProvider ??
      ((provider) => {
        void import('../box-tool/search-engine/search-core')
          .then(({ SearchEngineCore }) => {
            SearchEngineCore.getInstance().registerProvider(provider)
          })
          .catch((error) => {
            macShortcutsLog.warn('Failed to register MacShortcuts search provider', { error })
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

    this.provider = new MacShortcutsSearchProvider({
      isSupportedPlatform: () => this.runner.isSupportedPlatform(),
      getSettings: () => this.getSettings(),
      listShortcuts: (options) => this.listShortcuts(options),
      runShortcut: (name) => this.runShortcut(name)
    })
  }

  getSettings(): MacShortcutsSettings {
    return { ...this.settings }
  }

  getSearchProvider(): MacShortcutsSearchProvider {
    return this.provider
  }

  getState(): MacShortcutsStateSnapshot {
    const cached = this.runner.getCachedSnapshot()
    return {
      platform: this.runner.getPlatform(),
      supported: this.runner.isSupportedPlatform(),
      settings: this.getSettings(),
      cachedCount: cached ? cached.shortcuts.length : 0,
      lastFetchedAt: cached ? cached.fetchedAt : null
    }
  }

  updateSettings(patch: Partial<MacShortcutsSettings>): MacShortcutsStateSnapshot {
    const merged = normalizeMacShortcutsSettings({
      ...this.settings,
      ...patch
    })
    this.settings = merged

    if (!merged.enabled) {
      this.runner.invalidateCache()
    }

    if (this.storage.isReady()) {
      try {
        this.storage.saveConfig(MAC_SHORTCUTS_STORAGE_KEY, merged)
      } catch (error) {
        macShortcutsLog.warn('Failed to persist MacShortcuts settings', { error })
      }
    }

    return this.getState()
  }

  async listShortcuts(options: { forceRefresh?: boolean } = {}): Promise<MacShortcutsListResult> {
    return await this.runner.listShortcuts(this.settings, options)
  }

  async runShortcut(name: string): Promise<MacShortcutsRunResult> {
    return await this.runner.runShortcut(name, this.settings)
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    this.hydrateSettingsFromStorage()
    this.registerTransportHandlers(ctx)
    if (!this.providerRegistered) {
      this.registerSearchProvider(this.provider)
      this.providerRegistered = true
    }
    // Strict lazy-load invariant (#20): zero eager `shortcuts list`, zero timers, zero polling.
  }

  onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): MaybePromise<void> {
    this.runner.invalidateCache()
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
      this.settings = { ...DEFAULT_MAC_SHORTCUTS_SETTINGS }
      return
    }
    try {
      const raw = this.storage.getConfig(MAC_SHORTCUTS_STORAGE_KEY)
      this.settings = normalizeMacShortcutsSettings(raw)
    } catch {
      this.settings = { ...DEFAULT_MAC_SHORTCUTS_SETTINGS }
    }
  }

  private resolveTransport(ctx: ModuleInitContext<TalexEvents>): MacShortcutsTransport | null {
    if (this.transportOverride) return this.transportOverride
    if (!ctx || (!ctx.runtime && !ctx.app)) return null
    const runtime = resolveMainRuntime(ctx, 'MacShortcutsModule.onInit')
    return runtime.transport as unknown as MacShortcutsTransport
  }

  private registerTransportHandlers(ctx: ModuleInitContext<TalexEvents>): void {
    for (const dispose of this.disposers.splice(0)) dispose()
    const transport = this.resolveTransport(ctx)
    if (!transport) return

    this.disposers.push(
      transport.on(MacShortcutsEvents.getState, ((_payload: void, context: HandlerContext) => {
        assertHostOwnedShortcuts(context)
        return this.getState()
      }) as never),
      transport.on(MacShortcutsEvents.setSettings, ((
        payload: Partial<MacShortcutsSettings>,
        context: HandlerContext
      ) => {
        assertHostOwnedShortcuts(context)
        return this.updateSettings(payload ?? {})
      }) as never),
      transport.on(MacShortcutsEvents.list, (async (
        payload: { forceRefresh?: boolean } | undefined,
        context: HandlerContext
      ) => {
        assertHostOwnedShortcuts(context)
        return await this.listShortcuts(payload)
      }) as never),
      transport.on(MacShortcutsEvents.run, (async (
        payload: { name: string },
        context: HandlerContext
      ) => {
        assertHostOwnedShortcuts(context)
        return await this.runShortcut(payload?.name ?? '')
      }) as never)
    )
  }
}

export const macShortcutsModule = new MacShortcutsModule()
