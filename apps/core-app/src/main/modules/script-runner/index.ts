import type {
  MaybePromise,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey
} from '@talex-touch/utils'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type {
  ScriptOutputChunk,
  ScriptRunnerCancelResponse,
  ScriptRunnerStartRequest,
  ScriptRunnerStartResponse,
  ScriptRunSnapshot
} from '../../../shared/events/script-runner'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import path from 'node:path'
import process from 'node:process'
import { buildWindowArgs } from '@talex-touch/utils/renderer/window-role'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { app } from 'electron'
import {
  scriptRunnerCancelEvent,
  scriptRunnerChunkEvent,
  scriptRunnerCloseWindowEvent,
  scriptRunnerGetRunEvent,
  scriptRunnerListRunsEvent,
  scriptRunnerOpenWindowEvent,
  scriptRunnerStartEvent,
  scriptRunnerStateEvent
} from '../../../shared/events/script-runner'
import { AppName } from '../../config/default'
import { TouchWindow } from '../../core/touch-window'
import { buildWindowWebPreferences } from '../../core/window-security-profile'
import { createLogger } from '../../utils/logger'
import { getCoreBoxRendererUrl } from '../../utils/renderer-url'
import { BaseModule } from '../abstract-base-module'
import { ScriptStreamController, type ScriptStreamControllerOptions } from './stream-controller'

const scriptRunnerLog = createLogger('ScriptRunnerModule')

export function assertHostOwnedScriptRunner(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(
      `[ScriptRunner] Plugin '${pluginId}' cannot access host script runner control plane`
    )
  }
}

export interface ScriptRunnerNavigationGuardWebContents {
  setWindowOpenHandler: (handler: () => { action: 'deny' }) => void
  on: (event: 'will-navigate', listener: (event: { preventDefault: () => void }) => void) => void
}

export function installScriptRunnerNavigationGuards(
  webContents: ScriptRunnerNavigationGuardWebContents
): void {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
}

function resolvePreloadPath(): string {
  const root = app?.getAppPath?.() ?? process.cwd()
  return path.join(root, 'out', 'preload', 'index.js')
}

export interface ScriptRunnerModuleOptions {
  controllerOptions?: Omit<ScriptStreamControllerOptions, 'onChunk' | 'onStateChange'>
}

/**
 * Bounded real-time script output runner module.
 *
 * Resource discipline:
 * - Zero startup window creation and zero background timers.
 * - Opens a compact floating `TouchWindow` on demand when a script runs with `outputMode: 'window'`.
 * - Terminates all active child processes cleanly on destroy (`SIGTERM` -> `SIGKILL`).
 */
export class ScriptRunnerModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('ScriptRunner')
  name: ModuleKey = ScriptRunnerModule.key

  private readonly controller: ScriptStreamController
  private transport: ITuffTransportMain | null = null
  private transportDisposers: Array<() => void> = []
  private runnerWindow: TouchWindow | null = null
  private ensureWindowPromise: Promise<TouchWindow> | null = null
  private destroying = false

  constructor(options: ScriptRunnerModuleOptions = {}) {
    super(ScriptRunnerModule.key, { create: false })
    this.controller = new ScriptStreamController({
      ...options.controllerOptions,
      onChunk: (chunk) => this.pushChunk(chunk),
      onStateChange: (snapshot) => this.pushState(snapshot)
    })
  }

  getController(): ScriptStreamController {
    return this.controller
  }

  async startRun(request: ScriptRunnerStartRequest): Promise<ScriptRunnerStartResponse> {
    const result = await this.controller.start(request)
    if (result.ok && result.run && request.outputMode !== 'silent') {
      await this.openOutputWindow(result.run.runId)
    }
    return result
  }

  cancelRun(runId: string): ScriptRunnerCancelResponse {
    return this.controller.cancel(runId)
  }

  getRun(runId?: string): ScriptRunSnapshot | null {
    return this.controller.getRun(runId)
  }

  listRuns(): ScriptRunSnapshot[] {
    return this.controller.listRuns()
  }

  async openOutputWindow(runId?: string): Promise<void> {
    const targetWindow = await this.ensureWindow()
    targetWindow.window.show()
    targetWindow.window.focus()
    const snapshot = this.controller.getRun(runId)
    if (snapshot) {
      this.pushState(snapshot)
    }
  }

  closeOutputWindow(): void {
    if (!this.runnerWindow || this.runnerWindow.window.isDestroyed()) return
    this.runnerWindow.window.close()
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
    scriptRunnerLog.info('ScriptRunner module initialized (lazy, zero startup window)')
  }

  onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): MaybePromise<void> {
    this.destroying = true
    this.controller.disposeAll()

    for (const dispose of this.transportDisposers) {
      try {
        dispose()
      } catch {
        // Ignore teardown errors.
      }
    }
    this.transportDisposers = []
    this.transport = null

    if (this.runnerWindow && !this.runnerWindow.window.isDestroyed()) {
      this.runnerWindow.window.destroy()
    }
    this.runnerWindow = null
    this.ensureWindowPromise = null
  }

  private registerTransportHandlers(): void {
    if (!this.transport) return

    this.transportDisposers.push(
      this.transport.on(scriptRunnerStartEvent, async (payload, context) => {
        assertHostOwnedScriptRunner(context)
        return await this.startRun(payload)
      }),
      this.transport.on(scriptRunnerCancelEvent, (payload, context) => {
        assertHostOwnedScriptRunner(context)
        return this.cancelRun(payload.runId)
      }),
      this.transport.on(scriptRunnerGetRunEvent, (payload, context) => {
        assertHostOwnedScriptRunner(context)
        return this.getRun(payload?.runId)
      }),
      this.transport.on(scriptRunnerListRunsEvent, (_payload, context) => {
        assertHostOwnedScriptRunner(context)
        return this.listRuns()
      }),
      this.transport.on(scriptRunnerOpenWindowEvent, async (payload, context) => {
        assertHostOwnedScriptRunner(context)
        await this.openOutputWindow(payload?.runId)
      }),
      this.transport.on(scriptRunnerCloseWindowEvent, (_payload, context) => {
        assertHostOwnedScriptRunner(context)
        this.closeOutputWindow()
      })
    )
  }

  private async ensureWindow(): Promise<TouchWindow> {
    if (this.destroying) {
      throw new Error('ScriptRunnerModule is destroying')
    }
    if (this.runnerWindow && !this.runnerWindow.window.isDestroyed()) {
      return this.runnerWindow
    }
    if (this.ensureWindowPromise) {
      return await this.ensureWindowPromise
    }

    const creating = (async (): Promise<TouchWindow> => {
      const win = new TouchWindow({
        title: `${AppName} Script Output`,
        width: 680,
        height: 440,
        minWidth: 460,
        minHeight: 300,
        show: false,
        frame: false,
        titleBarStyle: 'hiddenInset',
        autoHideMenuBar: true,
        alwaysOnTop: true,
        transparent: true,
        webPreferences: buildWindowWebPreferences('app', {
          preload: resolvePreloadPath(),
          scrollBounce: true,
          additionalArguments: buildWindowArgs({ touchType: 'main' })
        })
      })

      try {
        installScriptRunnerNavigationGuards(win.window.webContents)
        if (process.platform === 'darwin') {
          win.window.setAlwaysOnTop(true, 'floating')
        }
        win.window.on('closed', () => {
          if (this.runnerWindow === win) {
            this.runnerWindow = null
          }
        })

        const baseUrl = getCoreBoxRendererUrl()
        await win.loadURL(`${baseUrl}#/script-runner`)

        if (this.destroying || win.window.isDestroyed()) {
          if (!win.window.isDestroyed()) {
            win.window.destroy()
          }
          throw new Error('ScriptRunnerModule destroyed while creating window')
        }

        this.runnerWindow = win
        return win
      } catch (error) {
        if (!win.window.isDestroyed()) {
          win.window.destroy()
        }
        if (this.runnerWindow === win) {
          this.runnerWindow = null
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

  private pushChunk(chunk: ScriptOutputChunk): void {
    if (!this.transport || !this.runnerWindow || this.runnerWindow.window.isDestroyed()) return
    void this.transport
      .sendTo(this.runnerWindow.window.webContents, scriptRunnerChunkEvent, chunk)
      .catch(() => undefined)
  }

  private pushState(snapshot: ScriptRunSnapshot): void {
    if (!this.transport || !this.runnerWindow || this.runnerWindow.window.isDestroyed()) return
    void this.transport
      .sendTo(this.runnerWindow.window.webContents, scriptRunnerStateEvent, snapshot)
      .catch(() => undefined)
  }
}

export const scriptRunnerModule = new ScriptRunnerModule()

export { ScriptStreamController, extractProgressHint } from './stream-controller'
