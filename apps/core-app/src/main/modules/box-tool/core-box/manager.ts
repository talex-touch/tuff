import type { IProviderActivate, TuffQuery as TuffQueryBase } from '@talex-touch/utils'
import type { IPluginFeature } from '@talex-touch/utils/plugin'
import type { ProviderDeactivatedEvent } from '../../../core/eventbus/touch-event'
import type { TouchPlugin } from '../../plugin/plugin'
import type { TuffQuery, TuffSearchResult } from '../search-engine/types'
import { TuffSearchResultBuilder } from '@talex-touch/utils'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { maybeGetRegisteredMainRuntime } from '../../../core/runtime-accessor'
import { TalexEvents, touchEventBus } from '../../../core/eventbus/touch-event'
import type { OnboardingGateDecision } from '../../storage'
import { OnboardingGateError, onboardingGate } from '../../storage'
import { createLogger } from '../../../utils/logger'
import { SearchEngineCore } from '../search-engine/search-core'
import { searchLogger } from '../search-engine/search-logger'
import type { SearchRequestContext } from '../search-engine/search-session'
import { windowManager } from './window'

const coreBoxManagerLog = createLogger('CoreBox').child('Manager')
const COREBOX_PRESSURE_REASON = 'corebox-active'
const COREBOX_PRESSURE_TTL_MS = 30_000

const resolveKeyManager = (channel: { keyManager?: unknown }): unknown =>
  channel.keyManager ?? channel

const getCoreBoxRuntimeOrNull = () => maybeGetRegisteredMainRuntime('core-box')

interface ExpandOptions {
  length?: number
  forceMax?: boolean
}

/**
 * Options for triggering CoreBox visibility
 */
interface TriggerOptions {
  /** Whether the trigger was initiated by a keyboard shortcut */
  triggeredByShortcut?: boolean
  /** Hide the CoreBox window synchronously before continuing follow-up work. */
  immediate?: boolean
  /** Target screen for positioning */
  screen?: Electron.Display
}

export class CoreBoxManager {
  private _searchEngine: SearchEngineCore | null = null
  private static instance: CoreBoxManager
  private _show: boolean = false
  private _isCollapsed = true
  private _expandState: ExpandOptions = {}
  private lastTrigger: number = -1
  private _isUIMode: boolean = false // Rename to private property
  private currentFeature: IPluginFeature | null = null
  private currentPluginName: string | null = null
  private uiModeSessionId: number = 0
  private readonly pollingService = PollingService.getInstance()
  private readonly visibilityListeners = new Set<(visible: boolean) => void>()

  private constructor() {
    // Lazy initialization to avoid circular dependency
    // Set up event listeners
    this.setupEventListeners()
  }

  private setupEventListeners(): void {
    // Listen for provider deactivation events
    touchEventBus.on(TalexEvents.PROVIDER_DEACTIVATED, (event) => {
      const deactivationEvent = event as ProviderDeactivatedEvent

      if (searchLogger.isEnabled()) {
        searchLogger.logSearchPhase(
          'CoreBoxManager Event',
          `Provider deactivated: ${deactivationEvent.providerId}, isPluginFeature: ${deactivationEvent.isPluginFeature}, allDeactivated: ${deactivationEvent.allProvidersDeactivated}`
        )
      }

      // If a plugin feature was deactivated or all providers were deactivated, exit UI mode
      if (
        (deactivationEvent.isPluginFeature || deactivationEvent.allProvidersDeactivated) &&
        this.isUIMode
      ) {
        if (searchLogger.isEnabled()) {
          searchLogger.logSearchPhase('CoreBoxManager Event', 'Exiting UI mode')
        }
        this.exitUIMode()
      }
    })
  }

  public get searchEngine(): SearchEngineCore {
    if (!this._searchEngine) {
      this._searchEngine = SearchEngineCore.getInstance()
    }
    return this._searchEngine
  }

  public static getInstance(): CoreBoxManager {
    if (!CoreBoxManager.instance) {
      CoreBoxManager.instance = new CoreBoxManager()
    }
    return CoreBoxManager.instance
  }

  public destroy(): void {
    this.notifyVisibilityChange(false)
    windowManager.destroy()
  }

  public onVisibilityChange(listener: (visible: boolean) => void): () => void {
    this.visibilityListeners.add(listener)
    return () => {
      this.visibilityListeners.delete(listener)
    }
  }

  private notifyVisibilityChange(visible: boolean): void {
    for (const listener of [...this.visibilityListeners]) {
      try {
        listener(visible)
      } catch (error) {
        coreBoxManagerLog.warn('CoreBox visibility listener failed', { error })
      }
    }
  }

  public get showCoreBox(): boolean {
    return this._show
  }

  public get isCollapsed(): boolean {
    return this._isCollapsed
  }

  public get isUIMode(): boolean {
    // Public getter for _isUIMode
    return this._isUIMode
  }

  public syncVisibility(visible: boolean): void {
    if (this._show === visible) {
      return
    }

    this._show = visible
    if (visible) {
      this.applyActivePressure()
    } else {
      this.pollingService.clearGlobalPressure(COREBOX_PRESSURE_REASON)
    }
    this.notifyVisibilityChange(visible)
  }

  /**
   * Showing the main window IS the recovery path: it renders the onboarding wizard whenever
   * `beginner.init` is unset, which is the only way the user can lift the gate. When no window
   * exists to show (tray-only launch, main window closed) the block is completely invisible to
   * the user, so that case is escalated instead of silently returning.
   */
  public routeAdmissionFailure(
    decision: Exclude<OnboardingGateDecision, { state: 'allowed' }>
  ): void {
    const mainWindow = getCoreBoxRuntimeOrNull()?.app.window.window
    const surfaced = Boolean(mainWindow && !mainWindow.isDestroyed())

    coreBoxManagerLog.warn('CoreBox activation blocked by onboarding gate', {
      meta: {
        state: decision.state,
        reason: decision.reason,
        recoverable: decision.recoverable,
        surfaced
      }
    })

    if (!surfaced) {
      coreBoxManagerLog.error('Onboarding gate blocked with no window to surface it', {
        meta: { reason: decision.reason }
      })
      return
    }

    mainWindow!.show()
    mainWindow!.focus()
  }

  private buildBlockedSearchResult(query: TuffQuery): TuffSearchResult {
    return new TuffSearchResultBuilder(query).setItems([]).setDuration(0).setSources([]).build()
  }

  /**
   * Toggle CoreBox visibility
   * @param show - Whether to show or hide CoreBox
   * @param options - Trigger options including shortcut flag
   */
  public trigger(show: boolean, options?: TriggerOptions): boolean {
    if (show) {
      const decision = onboardingGate.evaluate()
      if (decision.state !== 'allowed') {
        this.routeAdmissionFailure(decision)
        return false
      }
    }

    const now = Date.now()
    const currentWindow = windowManager.current?.window
    const realVisible =
      currentWindow && !currentWindow.isDestroyed() ? currentWindow.isVisible() : false
    if (now - this.lastTrigger < 200 && this._show === show && realVisible === show) {
      return true
    }
    this.lastTrigger = now

    const previousVisible = this._show
    this._show = show

    if (show) {
      this.applyActivePressure()
      this.applyExpandState()
      windowManager.show(options?.triggeredByShortcut ?? false, undefined, options?.screen)
    } else {
      if (!this._isUIMode) {
        this._isCollapsed = true
        this._expandState = {}
      }
      windowManager.hide({ immediate: options?.immediate === true })
      this.pollingService.clearGlobalPressure(COREBOX_PRESSURE_REASON)
    }

    if (previousVisible !== show) {
      this.notifyVisibilityChange(show)
    }

    return true
  }

  private applyActivePressure(): void {
    this.pollingService.setGlobalPressure({
      reason: COREBOX_PRESSURE_REASON,
      until: Date.now() + COREBOX_PRESSURE_TTL_MS,
      laneMultipliers: {
        realtime: 2,
        io: 4,
        maintenance: 8,
        serial: 6
      },
      concurrencyCaps: {
        realtime: 1,
        io: 1,
        maintenance: 1,
        serial: 1
      }
    })
  }

  public expand(options: ExpandOptions = {}): void {
    this._isCollapsed = false
    this._expandState = { ...options }
    windowManager.expand(this._expandState, this.isUIMode)
  }

  public shrink(): void {
    this._isCollapsed = true
    this._expandState = {}
    windowManager.shrink()
  }

  /**
   * Mark as expanded without triggering window animation.
   * Used by set-height IPC to avoid double animation.
   */
  public markExpanded(): void {
    this._isCollapsed = false
  }

  public enterUIMode(
    url: string,
    plugin?: TouchPlugin,
    feature?: IPluginFeature,
    query?: TuffQueryBase
  ): void {
    const sessionId = ++this.uiModeSessionId
    this._isUIMode = true
    this.currentFeature = feature || null
    this.currentPluginName = plugin?.name || null
    this.expand({ length: 10 })
    void Promise.resolve(windowManager.attachUIView(url, plugin, query, feature)).catch((error) => {
      coreBoxManagerLog.error('Failed to attach UI view during enterUIMode', {
        meta: { plugin: plugin?.name, featureId: feature?.id },
        error
      })
      if (this._isUIMode && this.uiModeSessionId === sessionId) {
        this.exitUIMode()
      }
    })
    this.trigger(true)
  }

  public exitUIMode(): void {
    this.uiModeSessionId += 1
    const runtime = getCoreBoxRuntimeOrNull()
    if (runtime?.app.isQuitting === true) {
      this._isUIMode = false
      this.currentFeature = null
      this.currentPluginName = null
      return
    }

    if (this._isUIMode) {
      this._isUIMode = false
      this.currentFeature = null
      this.currentPluginName = null
      windowManager.detachUIView()
      this.shrink()

      const coreBoxWindow = windowManager.current?.window
      if (coreBoxWindow && !coreBoxWindow.isDestroyed() && runtime) {
        const keyManager = resolveKeyManager(runtime.channel as { keyManager?: unknown })
        const transport = getTuffTransportMain(runtime.channel, keyManager)
        void transport.sendTo(coreBoxWindow.webContents, CoreBoxEvents.ui.uiModeExited, {
          resetInput: true
        })

        setTimeout(() => {
          if (!coreBoxWindow.isDestroyed()) {
            coreBoxWindow.focus()
          }
        }, 100)
      }
    }
  }

  public getCurrentFeature(): IPluginFeature | null {
    return this.currentFeature
  }

  public getCurrentPluginName(): string | null {
    return this.currentPluginName
  }

  /**
   * Push full provider activation state from main to the CoreBox renderer so main-initiated
   * activations (such as plugin feature global shortcuts) enter FEATURE / UI mode identically
   * to selecting the feature inside CoreBox.
   */
  public syncActivationState(activations: IProviderActivate[] | null): void {
    const runtime = getCoreBoxRuntimeOrNull()
    const coreBoxWindow = windowManager.current?.window
    if (!coreBoxWindow || coreBoxWindow.isDestroyed() || !runtime) {
      return
    }
    const keyManager = resolveKeyManager(runtime.channel as { keyManager?: unknown })
    const transport = getTuffTransportMain(runtime.channel, keyManager)
    let plainActivations: IProviderActivate[] = []
    if (activations && activations.length > 0) {
      try {
        plainActivations = JSON.parse(JSON.stringify(activations)) as IProviderActivate[]
      } catch {
        plainActivations = activations.map((item) => ({
          id: item.id,
          name: item.name,
          hideResults: item.hideResults,
          showInput: item.showInput,
          forceMax: item.forceMax
        }))
      }
    }
    void transport.sendTo(coreBoxWindow.webContents, CoreBoxEvents.provider.activationChanged, {
      activations: plainActivations
    })
  }

  private applyExpandState(): void {
    if (this._isCollapsed) {
      windowManager.shrink()
      return
    }

    windowManager.expand(this._expandState, this.isUIMode)
  }

  public async search(query: TuffQuery, context?: SearchRequestContext): Promise<TuffSearchResult> {
    const decision = onboardingGate.evaluate()
    if (decision.state !== 'allowed') {
      this.routeAdmissionFailure(decision)
      return this.buildBlockedSearchResult(query)
    }

    try {
      return await this.searchEngine.search(query, context)
    } catch (error) {
      if (error instanceof OnboardingGateError) {
        this.routeAdmissionFailure(error.decision)
        return this.buildBlockedSearchResult(query)
      }
      coreBoxManagerLog.error('Search failed', { error })
      return this.buildBlockedSearchResult(query)
    }
  }
}

export const coreBoxManager = CoreBoxManager.getInstance()
