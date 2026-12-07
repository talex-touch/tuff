import type { ModuleDestroyContext, ModuleInitContext, TuffQuery } from '@talex-touch/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import {
  DEFAULT_MAC_SHORTCUTS_SETTINGS,
  MacShortcutsModule,
  MacShortcutsRunner,
  parseShortcutsListOutput,
  validateShortcutName,
  type MacShortcutsSettings,
  type ShortcutsExecFileFn
} from './index'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeListener: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn()
}))

function createQuery(text: string): TuffQuery {
  return { text, inputs: [] }
}

const dummyInitCtx = {} as ModuleInitContext<TalexEvents>
const dummyDestroyCtx = {} as ModuleDestroyContext<TalexEvents>

describe('mac-shortcuts validation & parsing', () => {
  it('validates shortcut names and rejects control chars and leading-dash option injection', () => {
    expect(validateShortcutName('Morning Routine')).toEqual({ ok: true, name: 'Morning Routine' })
    expect(validateShortcutName('Toggle Dark Mode; $(whoami)')).toEqual({
      ok: true,
      name: 'Toggle Dark Mode; $(whoami)'
    })
    expect(validateShortcutName('')).toMatchObject({
      ok: false,
      reasonCode: 'MAC_SHORTCUTS_INVALID_NAME'
    })
    expect(validateShortcutName('--input-path')).toMatchObject({
      ok: false,
      reasonCode: 'MAC_SHORTCUTS_INVALID_NAME'
    })
    expect(validateShortcutName('Bad\u0000Name')).toMatchObject({
      ok: false,
      reasonCode: 'MAC_SHORTCUTS_INVALID_NAME'
    })
    expect(validateShortcutName('a'.repeat(300))).toMatchObject({
      ok: false,
      reasonCode: 'MAC_SHORTCUTS_NAME_TOO_LONG'
    })
  })

  it('parses and deduplicates `shortcuts list` stdout lines', () => {
    const parsed = parseShortcutsListOutput(
      '\nMorning Routine\r\nFocus Mode\nMorning Routine\n  \n'
    )
    expect(parsed.map((item) => item.name)).toEqual(['Morning Routine', 'Focus Mode'])
  })
})

describe('MacShortcutsRunner', () => {
  it('degrades cleanly to typed unsupported on Windows and Linux with zero subprocess calls', async () => {
    const execFileFn = vi.fn<ShortcutsExecFileFn>()
    const enabledSettings: MacShortcutsSettings = {
      ...DEFAULT_MAC_SHORTCUTS_SETTINGS,
      enabled: true
    }

    for (const platform of ['win32', 'linux'] as const) {
      const runner = new MacShortcutsRunner({ platform, execFileFn })
      const listRes = await runner.listShortcuts(enabledSettings)
      expect(listRes).toMatchObject({
        ok: false,
        status: 'unsupported',
        reasonCode: 'MAC_SHORTCUTS_UNSUPPORTED_PLATFORM'
      })

      const runRes = await runner.runShortcut('Focus Mode', enabledSettings)
      expect(runRes).toMatchObject({
        ok: false,
        status: 'unsupported',
        reasonCode: 'MAC_SHORTCUTS_UNSUPPORTED_PLATFORM'
      })
    }
    expect(execFileFn).not.toHaveBeenCalled()
  })

  it('returns disabled with zero subprocess calls when opt-in is false', async () => {
    const execFileFn = vi.fn<ShortcutsExecFileFn>()
    const runner = new MacShortcutsRunner({ platform: 'darwin', execFileFn })

    expect(await runner.listShortcuts(DEFAULT_MAC_SHORTCUTS_SETTINGS)).toMatchObject({
      ok: false,
      status: 'disabled'
    })
    expect(await runner.runShortcut('Focus Mode', DEFAULT_MAC_SHORTCUTS_SETTINGS)).toMatchObject({
      ok: false,
      status: 'disabled'
    })
    expect(execFileFn).not.toHaveBeenCalled()
  })

  it('discovers shortcuts asynchronously via execFile with TTL cache and single-flight dedupe', async () => {
    let clock = 1_700_000_000_000
    let resolveList!: (value: { stdout: string; stderr: string }) => void
    const execFileFn = vi.fn<ShortcutsExecFileFn>(
      () =>
        new Promise((resolve) => {
          resolveList = resolve
        })
    )

    const runner = new MacShortcutsRunner({
      platform: 'darwin',
      execFileFn,
      now: () => clock
    })
    const settings: MacShortcutsSettings = {
      ...DEFAULT_MAC_SHORTCUTS_SETTINGS,
      enabled: true,
      cacheTtlMs: 120_000
    }

    const p1 = runner.listShortcuts(settings)
    const p2 = runner.listShortcuts(settings)
    expect(execFileFn).toHaveBeenCalledTimes(1)
    expect(execFileFn.mock.calls[0]?.[0]).toBe('shortcuts')
    expect(execFileFn.mock.calls[0]?.[1]).toEqual(['list'])

    resolveList({ stdout: 'Focus Mode\nStart Standup\n', stderr: '' })
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.ok && r2.ok).toBe(true)
    if (r1.ok) expect(r1.shortcuts.map((s) => s.name)).toEqual(['Focus Mode', 'Start Standup'])

    clock += 30_000
    const cached = await runner.listShortcuts(settings)
    expect(cached.ok).toBe(true)
    if (cached.ok) expect(cached.cached).toBe(true)
    expect(execFileFn).toHaveBeenCalledTimes(1)

    // TTL expiry triggers fresh discovery.
    clock += 130_000
    execFileFn.mockResolvedValueOnce({ stdout: 'Focus Mode\nNight Owl\n', stderr: '' })
    const refreshed = await runner.listShortcuts(settings)
    expect(refreshed.ok).toBe(true)
    if (refreshed.ok) {
      expect(refreshed.cached).toBe(false)
      expect(refreshed.shortcuts.map((s) => s.name)).toEqual(['Focus Mode', 'Night Owl'])
    }
    expect(execFileFn).toHaveBeenCalledTimes(2)
  })

  it('runs shortcuts safely via execFile argv with zero shell interpolation', async () => {
    const execFileFn = vi.fn<ShortcutsExecFileFn>().mockResolvedValue({ stdout: 'ok', stderr: '' })
    const runner = new MacShortcutsRunner({ platform: 'darwin', execFileFn })
    const settings: MacShortcutsSettings = { ...DEFAULT_MAC_SHORTCUTS_SETTINGS, enabled: true }

    const weirdName = 'Deploy $(rm -rf /); "quoted" & pipe | test'
    const res = await runner.runShortcut(weirdName, settings)
    expect(res.ok).toBe(true)
    expect(execFileFn).toHaveBeenCalledWith(
      'shortcuts',
      ['run', weirdName],
      expect.objectContaining({
        timeout: settings.runTimeoutMs,
        killSignal: 'SIGTERM'
      })
    )
  })

  it('handles ENOENT and timeout failures cleanly', async () => {
    const enoentErr = Object.assign(new Error('spawn shortcuts ENOENT'), { code: 'ENOENT' })
    const timeoutErr = Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' })
    const execFileFn = vi
      .fn<ShortcutsExecFileFn>()
      .mockRejectedValueOnce(enoentErr)
      .mockRejectedValueOnce(timeoutErr)
    const runner = new MacShortcutsRunner({ platform: 'darwin', execFileFn })
    const settings: MacShortcutsSettings = { ...DEFAULT_MAC_SHORTCUTS_SETTINGS, enabled: true }

    expect(await runner.listShortcuts(settings)).toMatchObject({
      ok: false,
      status: 'unavailable',
      reasonCode: 'MAC_SHORTCUTS_CLI_UNAVAILABLE'
    })
    expect(await runner.runShortcut('Daily Note', settings)).toMatchObject({
      ok: false,
      status: 'error',
      reasonCode: 'MAC_SHORTCUTS_RUN_TIMEOUT'
    })
  })
})

describe('MacShortcutsModule + CoreBox provider', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('spawns zero subprocesses and allocates zero timers on init when disabled by default', async () => {
    vi.useFakeTimers()
    const execFileFn = vi.fn<ShortcutsExecFileFn>()
    const mod = new MacShortcutsModule({
      platform: 'darwin',
      execFileFn,
      storage: { isReady: () => true, getConfig: () => undefined, saveConfig: vi.fn() },
      registerSearchProvider: vi.fn(),
      unregisterSearchProvider: vi.fn()
    })

    await mod.onInit(dummyInitCtx)
    expect(vi.getTimerCount()).toBe(0)
    expect(execFileFn).not.toHaveBeenCalled()

    const search = await mod
      .getSearchProvider()
      .onSearch(createQuery('focus'), new AbortController().signal)
    expect(search.items).toHaveLength(0)
    expect(execFileFn).not.toHaveBeenCalled()

    await mod.onDestroy(dummyDestroyCtx)
  })

  it('searches and runs shortcuts directly inside CoreBox once opted in', async () => {
    const execFileFn = vi
      .fn<ShortcutsExecFileFn>()
      .mockResolvedValueOnce({ stdout: 'Focus Mode\nStart Standup\nQuick Timer\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: 'done', stderr: '' })

    const mod = new MacShortcutsModule({
      platform: 'darwin',
      execFileFn,
      storage: { isReady: () => true, getConfig: () => undefined, saveConfig: vi.fn() },
      registerSearchProvider: vi.fn(),
      unregisterSearchProvider: vi.fn()
    })

    await mod.onInit(dummyInitCtx)
    mod.updateSettings({ enabled: true })

    // Still zero subprocess calls until the user actually queries.
    expect(execFileFn).not.toHaveBeenCalled()

    const provider = mod.getSearchProvider()
    const res = await provider.onSearch(createQuery('focus'), new AbortController().signal)
    expect(res.items).toHaveLength(1)
    expect(res.items[0]?.render.basic?.title).toBe('Focus Mode')

    await provider.onExecute({ item: res.items[0]!, searchResult: res })
    expect(execFileFn).toHaveBeenLastCalledWith(
      'shortcuts',
      ['run', 'Focus Mode'],
      expect.any(Object)
    )

    await mod.onDestroy(dummyDestroyCtx)
  })

  it('rejects plugin callers on host-only MacShortcuts transport handlers', async () => {
    const handlers = new Map<string, (payload: unknown, ctx: unknown) => unknown>()
    const transport = {
      on: (event: unknown, handler: (payload: never, ctx: never) => unknown) => {
        const key = (event as { toEventName: () => string }).toEventName()
        handlers.set(key, handler as (payload: unknown, ctx: unknown) => unknown)
        return () => handlers.delete(key)
      }
    }
    const mod = new MacShortcutsModule({
      platform: 'darwin',
      execFileFn: vi.fn(),
      storage: { isReady: () => true, getConfig: () => undefined, saveConfig: vi.fn() },
      registerSearchProvider: vi.fn(),
      unregisterSearchProvider: vi.fn(),
      transport
    })
    await mod.onInit(dummyInitCtx)

    const getStateHandler = handlers.get('mac-shortcuts:state:get')!
    expect(() => getStateHandler(undefined, { plugin: { name: 'untrusted' } })).toThrow(
      /cannot control host Apple Shortcuts/i
    )
    await mod.onDestroy(dummyDestroyCtx)
  })
})
