import type { AppPreviewChannel } from '@talex-touch/utils'
import type {
  EventHandler,
  EventHandlerWrapper,
  ITouchEvent,
  ITouchEventBus
} from '@talex-touch/utils/eventbus'
import type { PluginStatus } from '@talex-touch/utils/plugin'
import type { LogItem } from '@talex-touch/utils/plugin/log/types'

import type { Event, NotificationResponse } from 'electron'
import type { QuitIntent } from '../quit-intent'
import { EventType } from '@talex-touch/utils/eventbus'
import { createLogger } from '../../utils/logger'

const log = createLogger('TouchEvent')

export enum TalexEvents {
  BEFORE_APP_START = 'before-app-start',
  APP_START = 'app-start',
  AFTER_APP_START = 'after-app-start',
  APP_READY = 'app-ready',

  ALL_MODULES_LOADED = 'all-modules-loaded',

  // First step of the quit flow, ahead of renderer quiesce and BEFORE_APP_QUIT: stop native
  // file watchers whose streams must not outlive the Node environment
  // (core/before-quit-stop-watchers.ts).
  BEFORE_QUIT_STOP_WATCHERS = 'before-quit-stop-watchers',
  BEFORE_MODULES_UNLOAD = 'before-modules-unload',
  BEFORE_APP_QUIT = 'app-before-quit',
  WILL_QUIT = 'will-quit',
  WINDOW_ALL_CLOSED = 'window-all-closed',

  APP_SECONDARY_LAUNCH = 'app-secondary-launch',
  OPEN_EXTERNAL_URL = 'open-external-url',

  // File System Events
  FILE_ADDED = 'file-system/file-added',
  FILE_CHANGED = 'file-system/file-changed',
  FILE_UNLINKED = 'file-system/file-unlinked',
  DIRECTORY_ADDED = 'file-system/directory-added',
  DIRECTORY_UNLINKED = 'file-system/directory-unlinked',
  FILE_WATCH_ROOT_RECOVERED = 'file-system/watch-root-recovered',
  FILE_WATCH_SUBTREE_INVALIDATED = 'file-system/watch-subtree-invalidated',

  // System permission signal — emitted when permissions are (re)checked so the
  // file-system watcher can reconcile roots that just became accessible.
  PERMISSIONS_REFRESHED = 'system/permissions-refreshed',

  // Plugin Log Event
  PLUGIN_LOG_APPEND = 'plugin/log-append',

  // Plugin Storage Event
  PLUGIN_STORAGE_UPDATED = 'plugin/storage-updated',
  PLUGIN_INSTALL_COMPLETED = 'plugin/install-completed',

  // Plugin Status Event — a plugin's status changed (enabled, disabled, crashed, loaded…)
  PLUGIN_STATUS_CHANGED = 'plugin/status-changed',

  // Clipboard Events
  CLIPBOARD_CHANGE = 'clipboard/change',

  // Window Events
  WINDOW_HIDDEN = 'window/hidden',
  WINDOW_SHOWN = 'window/shown',
  COREBOX_WINDOW_HIDDEN = 'corebox/window-hidden',
  COREBOX_WINDOW_SHOWN = 'corebox/window-shown',

  // Language Events
  LANGUAGE_CHANGED = 'language/changed',

  // Download Events
  DOWNLOAD_TASK_CHANGED = 'download/task-changed',

  // Update Events
  UPDATE_AVAILABLE = 'update/available',

  // System Config Events
  SYSTEM_CONFIG_UPDATED = 'system/config-updated',

  // Search Engine Events
  PROVIDER_DEACTIVATED = 'search-engine/provider-deactivated',

  // Permission Events
  PERMISSION_GRANTED = 'permission/granted',
  PERMISSION_REVOKED = 'permission/revoked'
}

export class TouchEventHandlerWrapper implements EventHandlerWrapper {
  handler: EventHandler
  type?: EventType = EventType.PERSIST

  constructor(handler: EventHandler, type?: EventType) {
    this.handler = handler
    this.type = type
  }
}

export class TouchEventBus implements ITouchEventBus<TalexEvents> {
  map: Map<TalexEvents, Set<TouchEventHandlerWrapper>> = new Map()
  private onceConsumedCount = 0

  emit<T extends ITouchEvent<TalexEvents>>(event: TalexEvents, data: T): void {
    const handlers = this.map.get(event)
    if (!handlers || handlers.size === 0) return

    for (const wrapper of [...handlers]) {
      try {
        wrapper.handler(data)
      } catch (error) {
        log.error('TouchEvent handler failed', {
          meta: {
            event,
            mode: 'sync'
          },
          error
        })
      } finally {
        this.consumeOnceHandler(event, handlers, wrapper)
      }
    }
  }

  async emitAsync<T extends ITouchEvent<TalexEvents>>(event: TalexEvents, data: T): Promise<void> {
    const handlers = this.map.get(event)
    if (!handlers || handlers.size === 0) return

    for (const wrapper of [...handlers]) {
      try {
        await Promise.resolve(wrapper.handler(data))
      } catch (error) {
        log.error('TouchEvent handler failed', {
          meta: {
            event,
            mode: 'async'
          },
          error
        })
      } finally {
        this.consumeOnceHandler(event, handlers, wrapper)
      }
    }
  }

  on(event: TalexEvents, handler: EventHandler): boolean | void {
    const handlers = this.map.get(event) || new Set<TouchEventHandlerWrapper>()

    if ([...handlers].filter((h) => h.handler === handler).length)
      throw new Error('EventHandler already exists (Repeat on)')

    handlers.add(new TouchEventHandlerWrapper(handler))

    this.map.set(event, handlers)
  }

  once(event: TalexEvents, handler: EventHandler): boolean | void {
    const handlers = this.map.get(event) || new Set<TouchEventHandlerWrapper>()

    if ([...handlers].filter((h) => h.handler === handler).length)
      throw new Error('EventHandler already exists (Repeat once)')

    handlers.add(new TouchEventHandlerWrapper(handler, EventType.CONSUME))

    this.map.set(event, handlers)
  }

  off(event: TalexEvents, handler: EventHandler): boolean {
    const handlers = this.map.get(event)
    if (!handlers || handlers.size === 0) {
      return false
    }

    const l = [...handlers].filter((h) => h.handler === handler)

    l.forEach((h) => handlers.delete(h))

    if (handlers.size === 0) {
      this.map.delete(event)
    }

    return !!l.length
  }

  offAll(event: TalexEvents): boolean {
    return this.map.delete(event)
  }

  getDiagnostics(): {
    totalHandlers: number
    totalEvents: number
    onceConsumedCount: number
    handlersByEvent: Array<{ event: string; handlers: number }>
  } {
    const handlersByEvent = Array.from(this.map.entries()).map(([event, handlers]) => ({
      event: String(event),
      handlers: handlers.size
    }))

    const totalHandlers = handlersByEvent.reduce((sum, item) => sum + item.handlers, 0)

    return {
      totalHandlers,
      totalEvents: handlersByEvent.length,
      onceConsumedCount: this.onceConsumedCount,
      handlersByEvent
    }
  }

  private consumeOnceHandler(
    event: TalexEvents,
    handlers: Set<TouchEventHandlerWrapper>,
    wrapper: TouchEventHandlerWrapper
  ): void {
    if (wrapper.type !== EventType.CONSUME) return

    if (handlers.delete(wrapper)) {
      this.onceConsumedCount += 1
    }
    if (handlers.size === 0) {
      this.map.delete(event)
    }
  }
}

export class BeforeAppStartEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.BEFORE_APP_START
}

export class AfterAppStartEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.AFTER_APP_START
}

export class AppStartEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.APP_START
}

export class AppReadyEvent implements ITouchEvent<TalexEvents> {
  /**
   * Emitted once, when Electron has finished initializing. On macOS, `launchInfo`
   * holds the `userInfo` of the `NSUserNotification` or information from
   * `UNNotificationResponse` that was used to open the application, if it was
   * launched from Notification Center. You can also call `app.isReady()` to check if
   * this event has already fired and `app.whenReady()` to get a Promise that is
   * fulfilled when Electron is initialized.
   */
  name: TalexEvents = TalexEvents.APP_READY

  /**
   * Electron's `Event` object
   */
  event: Event

  /**
   * Ready state & Launch info
   */
  launchInfo: Record<string, unknown> | NotificationResponse

  constructor(event: Event, launchInfo: Record<string, unknown> | NotificationResponse) {
    this.event = event
    this.launchInfo = launchInfo
  }
}

export class AllModulesLoadedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.ALL_MODULES_LOADED
}

export class AppSecondaryLaunch implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.APP_SECONDARY_LAUNCH

  /**
   * Electron's `Event` object
   */
  event: Event

  /**
   * The command line arguments passed when the second instance was executed.
   * An array of the second instance's command line arguments, starting with the executable path.
   */
  argv: string[]

  /**
   * Working directory
   */
  cwd: string

  /**
   * A JSON object of additional data passed from the second instance.
   */
  data: Record<string, unknown>

  constructor(event: Event, argv: string[], cwd: string, data: Record<string, unknown>) {
    this.event = event
    this.argv = argv
    this.cwd = cwd
    this.data = data

    log.info('AppSecondaryLaunch', {
      meta: {
        argvLength: this.argv.length,
        cwd: this.cwd
      }
    })
  }
}

export class BeforeAppQuitEvent implements ITouchEvent<TalexEvents> {
  /**
   * Emitted before the application starts closing its windows. Calling
   * `event.preventDefault()` prevents termination until asynchronous cleanup completes.
   *
   * **Note:** On Windows, this event will not be emitted if the app is closed due to
   * a shutdown/restart of the system or a user logout.
   */
  name: TalexEvents = TalexEvents.BEFORE_APP_QUIT

  /**
   * Electron's `Event` object
   */
  event: Event
  intent: QuitIntent

  constructor(event: Event, intent: QuitIntent) {
    this.event = event
    this.intent = intent
  }
}

export class AppQuitEvent implements ITouchEvent<TalexEvents> {
  /**
   * Emitted when all windows have been closed and the application will quit. Calling
   * `event.preventDefault()` will prevent the default behavior, which is terminating
   * the application.
   *
   * See the description of the `window-all-closed` event for the differences between
   * the `will-quit` and `window-all-closed` events.
   *
   * **Note:** On Windows, this event will not be emitted if the app is closed due to
   * a shutdown/restart of the system or a user logout.
   */
  name: TalexEvents = TalexEvents.WILL_QUIT

  /**
   * Electron's `Event` object
   */
  event: Event
  intent: QuitIntent

  constructor(event: Event, intent: QuitIntent) {
    this.event = event
    this.intent = intent
  }
}

export class WindowAllClosedEvent implements ITouchEvent<TalexEvents> {
  /**
   * Emitted when all windows have been closed.
   *
   * If you do not subscribe to this event and all windows are closed, the default
   * behavior is to quit the app; however, if you subscribe, you control whether the
   * app quits or not. If the user pressed `Cmd + Q`, or the developer called
   * `app.quit()`, Electron will first try to close all the windows and then emit the
   * `will-quit` event, and in this case the `window-all-closed` event would not be
   * emitted.
   */
  name: TalexEvents = TalexEvents.WINDOW_ALL_CLOSED

  constructor() {}
}

export class BeforeQuitStopWatchersEvent implements ITouchEvent<TalexEvents> {
  /**
   * Emitted first in the before-quit flow and again from the dev force-exit path; both go
   * through one shared promise, so handlers run a single time per process.
   *
   * Handlers stop native event sources. An FSEvents stream keeps delivering into a threadsafe
   * function that Node closes during environment teardown, and one late event trips the
   * `fse_handle_events` CHECK in fsevents and aborts the process. Module unload would close the
   * streams too, but it runs after every BEFORE_MODULES_UNLOAD listener and is the first thing
   * the before-quit budget or the dev force-exit cuts off.
   */
  name: TalexEvents = TalexEvents.BEFORE_QUIT_STOP_WATCHERS

  constructor() {}
}

export class OpenExternalUrlEvent implements ITouchEvent<TalexEvents> {
  /**
   * Called before creating a window a new window is requested by the renderer, e.g.
   * by `window.open()`, a link with `target="_blank"`, shift+clicking on a link, or
   * submitting a form with `<form target="_blank">`. See `window.open()` for more
   * details and how to use this in conjunction with `did-create-window`.
   */
  name: TalexEvents = TalexEvents.OPEN_EXTERNAL_URL

  data: string

  constructor(details: string) {
    this.data = details
  }
}

// File System Event Classes
export class FileAddedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.FILE_ADDED
  filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }
}

export class FileChangedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.FILE_CHANGED
  filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }
}

export class FileUnlinkedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.FILE_UNLINKED
  filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }
}

export class DirectoryAddedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.DIRECTORY_ADDED
  filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }
}

export class DirectoryUnlinkedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.DIRECTORY_UNLINKED
  filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }
}

export class FileWatchRootRecoveredEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.FILE_WATCH_ROOT_RECOVERED
  filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }
}

export class FileWatchSubtreeInvalidatedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.FILE_WATCH_SUBTREE_INVALIDATED

  constructor(
    public readonly filePath: string,
    public readonly rootPath: string,
    public readonly reason: 'directory-change' | 'event-loss' | 'overflow' | 'symlink-change'
  ) {}
}

export class PermissionsRefreshedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.PERMISSIONS_REFRESHED
}

export class PluginLogAppendEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.PLUGIN_LOG_APPEND
  log: LogItem

  constructor(log: LogItem) {
    this.log = log
  }
}

export class PluginStorageUpdatedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.PLUGIN_STORAGE_UPDATED
  pluginName: string
  fileName?: string

  constructor(pluginName: string, fileName?: string) {
    this.pluginName = pluginName
    this.fileName = fileName
  }
}

export class PluginStatusChangedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.PLUGIN_STATUS_CHANGED
  pluginName: string
  status: PluginStatus
  previousStatus: PluginStatus

  constructor(pluginName: string, status: PluginStatus, previousStatus: PluginStatus) {
    this.pluginName = pluginName
    this.status = status
    this.previousStatus = previousStatus
  }
}

export class PluginInstallCompletedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.PLUGIN_INSTALL_COMPLETED
  pluginName: string
  source: string
  installedAt: number

  constructor(pluginName: string, source: string, installedAt: number) {
    this.pluginName = pluginName
    this.source = source
    this.installedAt = installedAt
  }
}

export class ClipboardChangeEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.CLIPBOARD_CHANGE
  payload: unknown

  constructor(payload: unknown) {
    this.payload = payload
  }
}

// Window Event Classes
export class WindowHiddenEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.WINDOW_HIDDEN

  constructor() {}
}

export class WindowShownEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.WINDOW_SHOWN

  constructor() {}
}

export class CoreBoxWindowHiddenEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.COREBOX_WINDOW_HIDDEN

  constructor() {}
}

export class CoreBoxWindowShownEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.COREBOX_WINDOW_SHOWN

  constructor() {}
}

// Language Event Classes
export class LanguageChangedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.LANGUAGE_CHANGED
  language: string

  constructor(language: string) {
    this.language = language
  }
}

// Download Event Classes
export class DownloadTaskChangedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.DOWNLOAD_TASK_CHANGED
  activeCount: number

  constructor(activeCount: number) {
    this.activeCount = activeCount
  }
}

// Update Event Classes
export class UpdateAvailableEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.UPDATE_AVAILABLE
  version: string
  channel: AppPreviewChannel

  constructor(version: string, channel: AppPreviewChannel) {
    this.version = version
    this.channel = channel
  }
}

export class SystemConfigUpdatedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.SYSTEM_CONFIG_UPDATED
  key: string
  payload: unknown
  updatedAt: number

  constructor(key: string, payload: unknown, updatedAt: number) {
    this.key = key
    this.payload = payload
    this.updatedAt = updatedAt
  }
}

// Search Engine Event Classes
export class ProviderDeactivatedEvent implements ITouchEvent<TalexEvents> {
  name: TalexEvents = TalexEvents.PROVIDER_DEACTIVATED
  providerId: string
  isPluginFeature: boolean
  allProvidersDeactivated: boolean

  constructor(providerId: string, isPluginFeature: boolean, allProvidersDeactivated: boolean) {
    this.providerId = providerId
    this.isPluginFeature = isPluginFeature
    this.allProvidersDeactivated = allProvidersDeactivated
  }
}

// Permission Event Classes
export class PermissionGrantedEvent implements ITouchEvent<TalexEvents> {
  readonly name: TalexEvents = TalexEvents.PERMISSION_GRANTED
  readonly pluginId: string
  readonly permissionIds: readonly string[]

  constructor(pluginId: string, permissionIds: readonly string[] = []) {
    this.pluginId = pluginId
    this.permissionIds = Object.freeze([...permissionIds])
    Object.freeze(this)
  }
}

export class PermissionRevokedEvent implements ITouchEvent<TalexEvents> {
  readonly name: TalexEvents = TalexEvents.PERMISSION_REVOKED
  readonly pluginId: string
  readonly permissionIds: readonly string[]
  readonly all: boolean

  constructor(pluginId: string, permissionIds: readonly string[], all: boolean) {
    this.pluginId = pluginId
    this.permissionIds = Object.freeze([...permissionIds])
    this.all = all
    Object.freeze(this)
  }
}

export const touchEventBus = new TouchEventBus()
