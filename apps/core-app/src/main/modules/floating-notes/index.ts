import type {
  MaybePromise,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey
} from '@talex-touch/utils'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type {
  FloatingNoteCreateRequest,
  FloatingNoteDocument,
  FloatingNoteSaveRequest,
  FloatingNoteSaveResponse,
  FloatingNoteSearchResult,
  FloatingNotesShowRequest,
  FloatingNotesWindowState,
  FloatingNoteSummary
} from '../../../shared/events/floating-notes'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import path from 'node:path'
import process from 'node:process'
import { buildWindowArgs } from '@talex-touch/utils/renderer/window-role'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { app, dialog, shell } from 'electron'
import {
  floatingNotesCreateEvent,
  floatingNotesDeleteEvent,
  floatingNotesFocusNoteEvent,
  floatingNotesGetStateEvent,
  floatingNotesHideEvent,
  floatingNotesListEvent,
  floatingNotesQuitGuardPromptEvent,
  floatingNotesReadEvent,
  floatingNotesSaveEvent,
  floatingNotesSearchEvent,
  floatingNotesSetDraftStateEvent,
  floatingNotesSetPinnedEvent,
  floatingNotesShowEvent,
  floatingNotesStatePushEvent
} from '../../../shared/events/floating-notes'
import { AppName } from '../../config/default'
import { TalexEvents as MainEvents, touchEventBus } from '../../core/eventbus/touch-event'
import { getCurrentTouchApp } from '../../core/main-runtime-state'
import { TouchWindow } from '../../core/touch-window'
import { buildWindowWebPreferences } from '../../core/window-security-profile'
import { createLogger } from '../../utils/logger'
import { openValidatedExternalUrl } from '../../utils/external-url-policy'
import { getCoreBoxRendererUrl } from '../../utils/renderer-url'
import { BaseModule } from '../abstract-base-module'
import searchEngineCore from '../box-tool/search-engine/search-core'
import { FloatingNotesSearchProvider } from './provider'
import { FloatingNotesQuitGuard, type QuitGuardDecision } from './quit-guard'
import { MarkdownNotesRepository } from './repository'

const notesLog = createLogger('FloatingNotesModule')

export function assertHostOwnedFloatingNotes(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(
      `[FloatingNotes] Plugin '${pluginId}' cannot access floating notes control plane`
    )
  }
}

export interface UtilityNavigationGuardWebContents {
  setWindowOpenHandler: (handler: (details: { url: string }) => { action: 'deny' }) => void
  on: (
    event: 'will-navigate',
    listener: (event: { preventDefault: () => void }, url: string) => void
  ) => void
}

function isSafeBrowserExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password
    )
  } catch {
    return false
  }
}

export function installFloatingNotesNavigationGuards(
  webContents: UtilityNavigationGuardWebContents,
  openExternal: (url: string) => Promise<void> = (url) => shell.openExternal(url)
): void {
  webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeBrowserExternalUrl(url)) {
      void openValidatedExternalUrl(url, { opener: openExternal }).catch(() => undefined)
    }
    return { action: 'deny' }
  })
  webContents.on('will-navigate', (event, url) => {
    event.preventDefault()
    if (isSafeBrowserExternalUrl(url)) {
      void openValidatedExternalUrl(url, { opener: openExternal }).catch(() => undefined)
    }
  })
}

export interface FloatingNotesModuleOptions {
  notesDir?: string
  registerSearchProvider?: boolean
  confirmUnsavedQuit?: (reason: 'cmd-q' | 'window-close') => Promise<QuitGuardDecision>
}

function defaultNotesDirectory(): string {
  try {
    return path.join(app.getPath('userData'), 'notes')
  } catch {
    return path.resolve(process.cwd(), 'notes')
  }
}

function resolvePreloadPath(): string {
  const root = app?.getAppPath?.() ?? process.cwd()
  return path.join(root, 'out', 'preload', 'index.js')
}

/**
 * Opt-in Lightweight Floating Markdown Notes Module.
 *
 * Resource discipline:
 * - Zero startup window creation, zero startup disk scan, zero startup timers.
 * - Creates its floating `TouchWindow` strictly on demand (`Show Notes`, `Create Note`, `Search Notes`).
 * - Protects unsaved drafts against accidental `⌘Q` / window close via `FloatingNotesQuitGuard`.
 */
export class FloatingNotesModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('FloatingNotes')
  name: ModuleKey = FloatingNotesModule.key

  private readonly repository: MarkdownNotesRepository
  private readonly quitGuard: FloatingNotesQuitGuard
  private readonly shouldRegisterSearchProvider: boolean

  private transport: ITuffTransportMain | null = null
  private transportDisposers: Array<() => void> = []
  private eventDisposers: Array<() => void> = []
  private searchProvider: FloatingNotesSearchProvider | null = null
  private notesWindow: TouchWindow | null = null
  private ensureWindowPromise: Promise<TouchWindow> | null = null
  private pinned = false
  private activeNoteId: string | null = null
  private destroying = false

  constructor(options: FloatingNotesModuleOptions = {}) {
    super(FloatingNotesModule.key, { create: false })
    this.repository = new MarkdownNotesRepository(options.notesDir ?? defaultNotesDirectory())
    this.shouldRegisterSearchProvider = options.registerSearchProvider !== false

    this.quitGuard = new FloatingNotesQuitGuard({
      confirmUnsavedQuit:
        options.confirmUnsavedQuit ?? ((reason) => this.showNativeQuitGuardDialog(reason)),
      onPromptRenderer: (reason, activeNoteId) => {
        this.pushQuitGuardPrompt(reason, activeNoteId)
      },
      onProceedQuit: () => {
        app.quit()
      },
      onProceedClose: () => {
        if (this.notesWindow && !this.notesWindow.window.isDestroyed()) {
          this.notesWindow.window.close()
        }
      }
    })
  }

  getRepository(): MarkdownNotesRepository {
    return this.repository
  }

  getQuitGuard(): FloatingNotesQuitGuard {
    return this.quitGuard
  }

  getWindowState(): FloatingNotesWindowState {
    const visible = Boolean(
      this.notesWindow &&
      !this.notesWindow.window.isDestroyed() &&
      this.notesWindow.window.isVisible()
    )
    return {
      visible,
      pinned: this.pinned,
      notesDir: this.repository.getDirectory(),
      activeNoteId: this.activeNoteId,
      hasUnsavedDraft: this.quitGuard.hasUnsavedDraft()
    }
  }

  async listNotes(): Promise<FloatingNoteSummary[]> {
    return await this.repository.list()
  }

  async listRecentNotes(limit: number): Promise<FloatingNoteSummary[]> {
    return await this.repository.listRecentSummaries(limit)
  }

  async readNote(id: string): Promise<FloatingNoteDocument | null> {
    const doc = await this.repository.read(id)
    if (doc) {
      this.activeNoteId = doc.id
    }
    return doc
  }

  async createNote(request?: FloatingNoteCreateRequest): Promise<FloatingNoteDocument> {
    const created = await this.repository.create(request)
    this.activeNoteId = created.id
    this.pushWindowState()
    return created
  }

  async saveNote(request: FloatingNoteSaveRequest): Promise<FloatingNoteSaveResponse> {
    const response = await this.repository.save(request)
    if (response.ok) {
      this.activeNoteId = response.note.id
      this.quitGuard.setDraftState(false, response.note.id)
      this.pushWindowState()
    }
    return response
  }

  async deleteNote(id: string): Promise<{ ok: boolean }> {
    const deleted = await this.repository.delete(id)
    if (deleted && this.activeNoteId === id) {
      this.activeNoteId = null
      this.quitGuard.setDraftState(false, null)
      this.pushWindowState()
    }
    return { ok: deleted }
  }

  async searchNotes(query: string): Promise<FloatingNoteSearchResult[]> {
    return await this.repository.search(query)
  }

  setPinned(pinned: boolean): FloatingNotesWindowState {
    const nextPinned = Boolean(pinned)
    this.pinned = nextPinned
    if (this.notesWindow && !this.notesWindow.window.isDestroyed()) {
      if (process.platform === 'darwin') {
        this.notesWindow.window.setAlwaysOnTop(nextPinned, 'floating')
      } else {
        this.notesWindow.window.setAlwaysOnTop(nextPinned)
      }
    }
    this.pushWindowState()
    return this.getWindowState()
  }

  async showWindow(request?: FloatingNotesShowRequest): Promise<FloatingNotesWindowState> {
    let targetNoteId = request?.noteId
    if (request && typeof request.createTitle === 'string') {
      const created = await this.createNote({ title: request.createTitle || undefined })
      targetNoteId = created.id
    }

    const targetWindow = await this.ensureWindow()
    if (process.platform === 'darwin') {
      targetWindow.window.setAlwaysOnTop(this.pinned, 'floating')
    } else {
      targetWindow.window.setAlwaysOnTop(this.pinned)
    }

    targetWindow.window.show()
    targetWindow.window.focus()

    if (targetNoteId) {
      this.activeNoteId = targetNoteId
    }
    this.pushWindowState()

    if (
      this.transport &&
      !targetWindow.window.isDestroyed() &&
      (targetNoteId || request?.searchQuery !== undefined)
    ) {
      void this.transport
        .sendTo(targetWindow.window.webContents, floatingNotesFocusNoteEvent, {
          ...(targetNoteId ? { noteId: targetNoteId } : {}),
          ...(request?.searchQuery !== undefined ? { searchQuery: request.searchQuery } : {})
        })
        .catch(() => undefined)
    }

    return this.getWindowState()
  }

  hideWindow(): void {
    if (!this.notesWindow || this.notesWindow.window.isDestroyed()) return
    this.notesWindow.window.hide()
    this.pushWindowState()
  }

  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    this.destroying = false
    const channel =
      ctx.runtime?.channel ?? (ctx.app as { channel?: unknown } | null | undefined)?.channel
    const keyManager =
      (channel as { keyManager?: unknown } | null | undefined)?.keyManager ?? channel
    if (channel) {
      this.transport = getTuffTransportMain(channel, keyManager)
      this.registerTransportHandlers()
    }

    const beforeQuitHandler = () => {
      this.quitGuard.setDraftState(false)
    }
    touchEventBus.on(MainEvents.BEFORE_APP_QUIT, beforeQuitHandler)
    this.eventDisposers.push(() => {
      touchEventBus.off(MainEvents.BEFORE_APP_QUIT, beforeQuitHandler)
    })

    if (this.shouldRegisterSearchProvider) {
      this.searchProvider = new FloatingNotesSearchProvider({
        showNotes: async (options) => {
          await this.showWindow(options)
        },
        searchNotes: (query) => this.searchNotes(query)
      })
      searchEngineCore.registerProvider(this.searchProvider)
    }

    notesLog.info('Floating Notes module initialized (lazy, zero startup window)')
  }

  onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): MaybePromise<void> {
    this.destroying = true
    this.quitGuard.setDraftState(false)

    for (const dispose of this.transportDisposers) {
      try {
        dispose()
      } catch {
        // Ignore teardown errors.
      }
    }
    this.transportDisposers = []

    for (const dispose of this.eventDisposers) {
      try {
        dispose()
      } catch {
        // Ignore teardown errors.
      }
    }
    this.eventDisposers = []
    this.transport = null

    if (this.searchProvider) {
      searchEngineCore.unregisterProvider(this.searchProvider.id)
      this.searchProvider = null
    }

    if (this.notesWindow && !this.notesWindow.window.isDestroyed()) {
      this.notesWindow.window.destroy()
    }
    this.notesWindow = null
    this.ensureWindowPromise = null
  }

  private registerTransportHandlers(): void {
    if (!this.transport) return

    this.transportDisposers.push(
      this.transport.on(floatingNotesListEvent, async (_payload, context) => {
        assertHostOwnedFloatingNotes(context)
        return await this.listNotes()
      }),
      this.transport.on(floatingNotesReadEvent, async (payload, context) => {
        assertHostOwnedFloatingNotes(context)
        return await this.readNote(payload.id)
      }),
      this.transport.on(floatingNotesCreateEvent, async (payload, context) => {
        assertHostOwnedFloatingNotes(context)
        return await this.createNote(payload)
      }),
      this.transport.on(floatingNotesSaveEvent, async (payload, context) => {
        assertHostOwnedFloatingNotes(context)
        return await this.saveNote(payload)
      }),
      this.transport.on(floatingNotesDeleteEvent, async (payload, context) => {
        assertHostOwnedFloatingNotes(context)
        return await this.deleteNote(payload.id)
      }),
      this.transport.on(floatingNotesSearchEvent, async (payload, context) => {
        assertHostOwnedFloatingNotes(context)
        return await this.searchNotes(payload.query)
      }),
      this.transport.on(floatingNotesShowEvent, async (payload, context) => {
        assertHostOwnedFloatingNotes(context)
        return await this.showWindow(payload)
      }),
      this.transport.on(floatingNotesHideEvent, (_payload, context) => {
        assertHostOwnedFloatingNotes(context)
        this.hideWindow()
      }),
      this.transport.on(floatingNotesSetPinnedEvent, (payload, context) => {
        assertHostOwnedFloatingNotes(context)
        return this.setPinned(payload.pinned)
      }),
      this.transport.on(floatingNotesGetStateEvent, (_payload, context) => {
        assertHostOwnedFloatingNotes(context)
        return this.getWindowState()
      }),
      this.transport.on(floatingNotesSetDraftStateEvent, (payload, context) => {
        assertHostOwnedFloatingNotes(context)
        this.quitGuard.setDraftState(payload.dirty, payload.activeNoteId)
        if (payload.activeNoteId !== undefined) {
          this.activeNoteId = payload.activeNoteId
        }
      })
    )
  }

  private async ensureWindow(): Promise<TouchWindow> {
    if (this.destroying) {
      throw new Error('FloatingNotesModule is destroying')
    }
    if (this.notesWindow && !this.notesWindow.window.isDestroyed()) {
      return this.notesWindow
    }
    if (this.ensureWindowPromise) {
      return await this.ensureWindowPromise
    }

    const creating = (async (): Promise<TouchWindow> => {
      const win = new TouchWindow({
        title: `${AppName} Notes`,
        width: 720,
        height: 520,
        minWidth: 440,
        minHeight: 340,
        show: false,
        frame: false,
        titleBarStyle: 'hiddenInset',
        autoHideMenuBar: true,
        alwaysOnTop: this.pinned,
        transparent: true,
        webPreferences: buildWindowWebPreferences('app', {
          preload: resolvePreloadPath(),
          scrollBounce: true,
          additionalArguments: buildWindowArgs({ touchType: 'main' })
        })
      })

      try {
        installFloatingNotesNavigationGuards(win.window.webContents)
        win.window.webContents.on('before-input-event', (event, input) => {
          this.quitGuard.handleBeforeInputEvent(input, () => event.preventDefault())
        })
        win.window.on('close', (event) => {
          const isAppQuitting = this.destroying || getCurrentTouchApp()?.isQuitting === true
          this.quitGuard.handleWindowClose(() => event.preventDefault(), isAppQuitting)
        })
        win.window.on('closed', () => {
          this.quitGuard.setDraftState(false)
          if (this.notesWindow === win) {
            this.notesWindow = null
          }
        })

        const baseUrl = getCoreBoxRendererUrl()
        await win.loadURL(`${baseUrl}#/floating-notes`)

        if (this.destroying || win.window.isDestroyed()) {
          if (!win.window.isDestroyed()) {
            win.window.destroy()
          }
          throw new Error('FloatingNotesModule destroyed while creating window')
        }

        this.notesWindow = win
        return win
      } catch (error) {
        if (!win.window.isDestroyed()) {
          win.window.destroy()
        }
        if (this.notesWindow === win) {
          this.notesWindow = null
        }
        throw error
      }
    })()

    this.ensureWindowPromise = creating
    try {
      return await creating
    } finally {
      if (this.ensureWindowPromise === creating) {
        this.ensureWindowPromise = null
      }
    }
  }

  private async showNativeQuitGuardDialog(
    reason: 'cmd-q' | 'window-close'
  ): Promise<QuitGuardDecision> {
    const owner =
      this.notesWindow && !this.notesWindow.window.isDestroyed()
        ? this.notesWindow.window
        : undefined
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      title: 'Unsaved Floating Note Draft',
      message:
        reason === 'cmd-q'
          ? 'You have unsaved changes in Floating Notes. Quit anyway?'
          : 'You have unsaved changes in Floating Notes. Close anyway?',
      detail: 'Press Stay to return to your note and let autosave finish.',
      buttons: ['Stay & Keep Editing', 'Discard & Continue'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    }
    const response = owner
      ? await dialog.showMessageBox(owner, options)
      : await dialog.showMessageBox(options)
    return response.response === 1 ? 'discard' : 'stay'
  }

  private pushWindowState(): void {
    if (!this.transport || !this.notesWindow || this.notesWindow.window.isDestroyed()) return
    void this.transport
      .sendTo(
        this.notesWindow.window.webContents,
        floatingNotesStatePushEvent,
        this.getWindowState()
      )
      .catch(() => undefined)
  }

  private pushQuitGuardPrompt(reason: 'cmd-q' | 'window-close', activeNoteId: string | null): void {
    if (!this.transport || !this.notesWindow || this.notesWindow.window.isDestroyed()) return
    void this.transport
      .sendTo(this.notesWindow.window.webContents, floatingNotesQuitGuardPromptEvent, {
        reason,
        activeNoteId
      })
      .catch(() => undefined)
  }
}

export const floatingNotesModule = new FloatingNotesModule()

export { MarkdownNotesRepository } from './repository'
export { FloatingNotesQuitGuard } from './quit-guard'
export { FloatingNotesSearchProvider } from './provider'
