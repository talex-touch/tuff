import path from 'node:path'
import { DEFAULT_WINDOW_AX_TIMEOUT_MS, defaultWindowAxExecRunner } from './exec-runner'
import {
  MAC_AX_SET_FRAME_SCRIPT,
  MAC_AX_SNAPSHOT_SCRIPT,
  MAC_AX_SPACE_SWITCH_SCRIPT,
  parseAxActionResult,
  parseAxSnapshot,
  WIN_WINDOW_SET_FRAME_SCRIPT,
  WIN_WINDOW_SNAPSHOT_SCRIPT
} from './mac-ax-scripts'
import { MenuBarAxService } from './menubar-ax'
import {
  type AxRect,
  type AxSystemSnapshot,
  type AxWindowInfo,
  type MenuBarEnumerationBudget,
  type MenuBarSearchHit,
  type MenuBarSnapshot,
  type WindowAxExecRunner,
  WindowAxUnsupportedError,
  type WindowGeometryCommandId,
  type WindowLayout,
  type WindowLayoutApplyResult,
  type WindowSwitchCandidate,
  type WindowSwitchDirection
} from './types'
import {
  clampRectToBounds,
  computeWindowCommandFrame,
  findDisplayForRect,
  isSpaceCommand,
  isWindowGeometryCommandId,
  WindowFrameHistory
} from './window-geometry'
import { planLayoutApplication, WindowLayoutStore } from './window-layouts'
import { searchSwitchableWindows, WindowMruTracker } from './window-switcher'

export interface WindowAxServiceOptions {
  readonly platform?: NodeJS.Platform
  readonly windowsDirectory?: string
  readonly execRunner?: WindowAxExecRunner
  readonly layoutFilePath?: string | null
  readonly menuBarBudget?: Partial<MenuBarEnumerationBudget>
  readonly timeoutMs?: number
}

export interface GeometryExecutionResult {
  readonly command: WindowGeometryCommandId
  readonly status: 'completed' | 'no-target' | 'no-history'
  readonly windowNativeId?: string
  readonly frame?: AxRect
}

function resolveWindowsPowerShell(windowsDirectory: string): {
  executable: string
  cwd: string
  env: Readonly<Record<string, string>>
} {
  const cwd = path.win32.join(windowsDirectory, 'System32', 'WindowsPowerShell', 'v1.0')
  return {
    executable: path.win32.join(cwd, 'powershell.exe'),
    cwd,
    env: Object.freeze({ SystemRoot: windowsDirectory, WINDIR: windowsDirectory })
  }
}

export class WindowAxService {
  readonly platform: NodeJS.Platform
  readonly frameHistory: WindowFrameHistory
  readonly mruTracker: WindowMruTracker
  readonly layoutStore: WindowLayoutStore
  readonly menuBar: MenuBarAxService
  private readonly execRunner: WindowAxExecRunner
  private readonly windowsDirectory: string
  private readonly timeoutMs: number

  constructor(options: WindowAxServiceOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.windowsDirectory = options.windowsDirectory ?? 'C:\\Windows'
    this.execRunner = options.execRunner ?? defaultWindowAxExecRunner
    this.timeoutMs = options.timeoutMs ?? DEFAULT_WINDOW_AX_TIMEOUT_MS
    this.frameHistory = new WindowFrameHistory()
    this.mruTracker = new WindowMruTracker()
    this.layoutStore = new WindowLayoutStore(options.layoutFilePath ?? null)
    this.menuBar = new MenuBarAxService({
      platform: this.platform,
      execRunner: this.execRunner,
      budget: options.menuBarBudget
    })
  }

  private assertSupportedPlatform(): void {
    if (this.platform !== 'darwin' && this.platform !== 'win32') {
      throw new WindowAxUnsupportedError('platform-unsupported')
    }
  }

  async captureSnapshot(signal?: AbortSignal): Promise<AxSystemSnapshot> {
    this.assertSupportedPlatform()
    if (this.platform === 'darwin') {
      const result = await this.execRunner(
        '/usr/bin/osascript',
        ['-l', 'JavaScript', '-e', MAC_AX_SNAPSHOT_SCRIPT],
        {
          timeoutMs: this.timeoutMs,
          cwd: '/usr/bin',
          env: { PATH: '/usr/bin:/bin' },
          signal
        }
      )
      return parseAxSnapshot(result.stdout, 'darwin')
    }
    const ps = resolveWindowsPowerShell(this.windowsDirectory)
    const result = await this.execRunner(
      ps.executable,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        WIN_WINDOW_SNAPSHOT_SCRIPT
      ],
      {
        timeoutMs: this.timeoutMs,
        cwd: ps.cwd,
        env: ps.env,
        signal
      }
    )
    return parseAxSnapshot(result.stdout, 'win32')
  }

  async applyFrame(window: AxWindowInfo, targetFrame: AxRect, signal?: AbortSignal): Promise<void> {
    this.assertSupportedPlatform()
    const x = String(Math.round(targetFrame.x))
    const y = String(Math.round(targetFrame.y))
    const w = String(Math.max(1, Math.round(targetFrame.width)))
    const h = String(Math.max(1, Math.round(targetFrame.height)))

    if (this.platform === 'darwin') {
      const result = await this.execRunner(
        '/usr/bin/osascript',
        [
          '-l',
          'JavaScript',
          '-e',
          MAC_AX_SET_FRAME_SCRIPT,
          String(window.pid),
          window.startTime,
          window.bundleId ?? '',
          window.nativeId,
          x,
          y,
          w,
          h
        ],
        {
          timeoutMs: this.timeoutMs,
          cwd: '/usr/bin',
          env: { PATH: '/usr/bin:/bin' },
          signal
        }
      )
      parseAxActionResult(result.stdout, 'darwin')
      return
    }

    const ps = resolveWindowsPowerShell(this.windowsDirectory)
    const result = await this.execRunner(
      ps.executable,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        WIN_WINDOW_SET_FRAME_SCRIPT,
        window.nativeId,
        String(window.pid),
        window.startTime,
        x,
        y,
        w,
        h
      ],
      {
        timeoutMs: this.timeoutMs,
        cwd: ps.cwd,
        env: ps.env,
        signal
      }
    )
    parseAxActionResult(result.stdout, 'win32')
  }

  async switchSpace(direction: 'next' | 'previous', signal?: AbortSignal): Promise<void> {
    if (this.platform !== 'darwin') {
      throw new WindowAxUnsupportedError('space-control-unsupported')
    }
    const result = await this.execRunner(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', MAC_AX_SPACE_SWITCH_SCRIPT, direction],
      {
        timeoutMs: this.timeoutMs,
        cwd: '/usr/bin',
        env: { PATH: '/usr/bin:/bin' },
        signal
      }
    )
    parseAxActionResult(result.stdout, 'darwin')
  }

  async executeGeometryCommand(
    command: WindowGeometryCommandId,
    options: { windowNativeId?: string; signal?: AbortSignal } = {}
  ): Promise<GeometryExecutionResult> {
    if (!isWindowGeometryCommandId(command)) {
      throw new TypeError(`Unknown window geometry command: ${String(command)}`)
    }
    if (isSpaceCommand(command)) {
      await this.switchSpace(command === 'next-space' ? 'next' : 'previous', options.signal)
      return Object.freeze({ command, status: 'completed' })
    }

    const snapshot = await this.captureSnapshot(options.signal)
    if (snapshot.displays.length === 0 || snapshot.windows.length === 0) {
      return Object.freeze({ command, status: 'no-target' })
    }

    const targetWindow = options.windowNativeId
      ? snapshot.windows.find((win) => win.nativeId === options.windowNativeId)
      : (snapshot.windows.find((win) => win.isFront && !win.isMinimized) ??
        snapshot.windows.find((win) => !win.isMinimized) ??
        snapshot.windows[0])

    if (!targetWindow) {
      return Object.freeze({ command, status: 'no-target' })
    }

    if (command === 'restore-frame') {
      const previousFrame = this.frameHistory.pop(targetWindow.nativeId)
      if (!previousFrame) {
        return Object.freeze({
          command,
          status: 'no-history',
          windowNativeId: targetWindow.nativeId
        })
      }
      const display = findDisplayForRect(previousFrame, snapshot.displays)
      const clamped = clampRectToBounds(previousFrame, display.visibleFrame)
      await this.applyFrame(targetWindow, clamped, options.signal)
      return Object.freeze({
        command,
        status: 'completed',
        windowNativeId: targetWindow.nativeId,
        frame: clamped
      })
    }

    const targetFrame = computeWindowCommandFrame(command, targetWindow.frame, snapshot.displays)
    if (!targetFrame) {
      return Object.freeze({ command, status: 'no-target' })
    }

    this.frameHistory.record(targetWindow.nativeId, targetWindow.frame)
    try {
      await this.applyFrame(targetWindow, targetFrame, options.signal)
    } catch (error) {
      // Undo speculative history entry if frame mutation failed.
      this.frameHistory.pop(targetWindow.nativeId)
      throw error
    }
    this.mruTracker.recordFocus(targetWindow.nativeId)
    return Object.freeze({
      command,
      status: 'completed',
      windowNativeId: targetWindow.nativeId,
      frame: targetFrame
    })
  }

  async saveLayout(name: string, signal?: AbortSignal): Promise<WindowLayout> {
    const snapshot = await this.captureSnapshot(signal)
    return this.layoutStore.save(name, snapshot.windows, snapshot.displays)
  }

  async listLayouts(): Promise<readonly WindowLayout[]> {
    return this.layoutStore.list()
  }

  async deleteLayout(idOrName: string): Promise<boolean> {
    return this.layoutStore.delete(idOrName)
  }

  async applyLayout(
    idOrName: string,
    signal?: AbortSignal
  ): Promise<WindowLayoutApplyResult | null> {
    const layout = await this.layoutStore.get(idOrName)
    if (!layout) return null
    const snapshot = await this.captureSnapshot(signal)
    const plan = planLayoutApplication(layout, snapshot.windows, snapshot.displays)

    let applied = 0
    let failed = 0
    for (const move of plan.moves) {
      this.frameHistory.record(move.targetWindow.nativeId, move.targetWindow.frame)
      try {
        await this.applyFrame(move.targetWindow, move.targetFrame, signal)
        applied += 1
      } catch (error) {
        this.frameHistory.pop(move.targetWindow.nativeId)
        if (
          error &&
          typeof error === 'object' &&
          'reason' in error &&
          (error as { reason?: unknown }).reason === 'permission-required'
        ) {
          throw error
        }
        failed += 1
      }
    }

    return Object.freeze({
      layoutId: layout.id,
      layoutName: layout.name,
      applied,
      skipped: plan.skippedEntries.length,
      failed,
      total: layout.windows.length
    })
  }

  async listSwitchableWindows(
    query: string,
    options: { direction?: WindowSwitchDirection; signal?: AbortSignal } = {}
  ): Promise<readonly WindowSwitchCandidate[]> {
    const snapshot = await this.captureSnapshot(options.signal)
    return searchSwitchableWindows(snapshot.windows, query, {
      direction: options.direction ?? 'forward',
      mruIds: this.mruTracker.snapshot()
    })
  }

  recordFocus(windowNativeId: string): void {
    this.mruTracker.recordFocus(windowNativeId)
  }

  async listMenuBarItems(
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {}
  ): Promise<MenuBarSnapshot> {
    return this.menuBar.enumerateFrontmost(options)
  }

  async searchMenuBarItems(
    query: string,
    options: { forceRefresh?: boolean; limit?: number; signal?: AbortSignal } = {}
  ): Promise<{ readonly snapshot: MenuBarSnapshot; readonly hits: readonly MenuBarSearchHit[] }> {
    return this.menuBar.searchFrontmost(query, options)
  }

  async pressMenuBarItem(
    target: {
      readonly pid: number
      readonly startTime: string
      readonly bundleId: string | null
      readonly path: readonly string[]
    },
    signal?: AbortSignal
  ): Promise<void> {
    return this.menuBar.pressItem(target, { signal })
  }
}
