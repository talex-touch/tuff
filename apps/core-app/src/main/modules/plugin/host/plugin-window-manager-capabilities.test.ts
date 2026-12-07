import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import vm from 'node:vm'
import type { PluginActivationIdentity } from '@talex-touch/utils/transport'
import { issuePluginSecurityContext } from '@talex-touch/utils/transport/security/plugin-identity'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getLocale, setLocale } from '../../../utils/i18n-helper'
import { PluginHostCapabilityRegistry } from './plugin-host-capabilities'
import {
  createFixedPluginWindowManagerService,
  createPluginWindowManagerCapabilities,
  createPluginWindowManagerProcess,
  PLUGIN_WINDOW_MANAGER_ACTION_IDS,
  PLUGIN_WINDOW_MANAGER_MAX_STDOUT_BYTES,
  PLUGIN_WINDOW_MANAGER_TOKEN_TTL_MS,
  type PluginWindowManagerProcess
} from './plugin-window-manager-capabilities'

const activation: PluginActivationIdentity = Object.freeze({
  name: 'touch-window-manager',
  pluginInstanceId: 'window-manager-instance',
  activationGeneration: 1,
  key: 'window-manager-key'
})

const INVENTORY = JSON.stringify({
  windows: [
    {
      name: 'Terminal',
      title: 'Workspace',
      pid: 11,
      nativeId: '100',
      startTime: '638900000000000000',
      appPath: 'C:\\Program Files\\Terminal\\terminal.exe',
      topmost: false,
      isFront: true
    },
    {
      name: 'Browser',
      title: 'Docs',
      pid: 22,
      nativeId: '200',
      startTime: '638900000000000001',
      appPath: 'C:\\Program Files\\Browser\\browser.exe',
      topmost: true,
      isFront: false
    }
  ],
  apps: [
    {
      name: 'Terminal',
      pid: 11,
      nativeId: 'terminal-app',
      startTime: '638900000000000000',
      appPath: 'C:\\Program Files\\Terminal\\terminal.exe',
      running: true
    }
  ]
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((next, fail) => {
    resolve = next
    reject = fail
  })
  return { promise, reject, resolve }
}

function completedProcess(stdout: string, code = 0): PluginWindowManagerProcess {
  return Object.freeze({
    started: async () => undefined,
    wait: async () => ({ code, stdout }),
    kill: async () => undefined
  })
}

function controlledProcess(stdout = '{"success":true}') {
  const started = deferred<void>()
  const exit = deferred<{ code: number | null; stdout: string }>()
  const process: PluginWindowManagerProcess = Object.freeze({
    started: vi.fn(() => started.promise),
    wait: vi.fn(() => exit.promise),
    kill: vi.fn(async () => {
      exit.resolve({ code: null, stdout })
      await exit.promise
    })
  })
  return { exit, process, started }
}

function createHarness(
  options: {
    allowed?: boolean
    outputs?: readonly string[]
    processFactory?: (index: number) => PluginWindowManagerProcess
  } = {}
) {
  let current: PluginActivationIdentity | undefined = activation
  let hostGeneration = 7
  const revokeWatchers = new Set<() => void>()
  const outputs = [...(options.outputs ?? [INVENTORY, INVENTORY, '{"success":true}'])]
  let index = 0
  const spawn = vi.fn((_executable: string, _args: readonly string[], _options: unknown) => {
    const currentIndex = index++
    return options.processFactory?.(currentIndex) ?? completedProcess(outputs[currentIndex] ?? '')
  })
  const service = createFixedPluginWindowManagerService({
    platform: 'win32',
    windowsDirectory: 'C:\\Windows',
    spawn
  })
  const capability = createPluginWindowManagerCapabilities({
    activation,
    platform: 'win32',
    resolveCurrentActivation: () => current,
    resolveHostGeneration: () => hostGeneration,
    authorizeShell: () => options.allowed ?? true,
    watchShellPermissionRevoked: (_pluginName, onRevoke) => {
      revokeWatchers.add(onRevoke)
      return () => revokeWatchers.delete(onRevoke)
    },
    service
  })
  const registry = new PluginHostCapabilityRegistry({
    owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
    activation,
    resolveCurrentActivation: () => current,
    authorize: () => options.allowed ?? true,
    watchPermissionRevoked: (_pluginName, _permissionId, onRevoke) => {
      revokeWatchers.add(onRevoke)
      return () => revokeWatchers.delete(onRevoke)
    },
    isActive: () => true,
    onFatalViolation() {}
  })
  registry.register(capability.definitions[0])
  return {
    capability,
    registry,
    service,
    spawn,
    revoke() {
      for (const watcher of [...revokeWatchers]) watcher()
    },
    rotate() {
      current = { ...activation, activationGeneration: 2, key: 'rotated-key' }
    },
    rotateHost() {
      hostGeneration = 8
    }
  }
}

/** Serializes a result with token values blanked, so a redaction scan cannot match random token text. */
function withoutTokens(result: unknown): string {
  return JSON.stringify(result).replace(/"token":"[^"]*"/g, '"token":""')
}

function firstToken(result: unknown, kind: 'window' | 'app' = 'window'): string {
  const items = (result as { items: Array<{ kind: string; token: string }> }).items
  const item = items.find((entry) => entry.kind === kind)
  if (!item) throw new Error(`missing ${kind} token`)
  return item.token
}

describe('isolated window manager capability', () => {
  const initialLocale = getLocale()

  beforeEach(() => {
    vi.useRealTimers()
    setLocale('en-US')
  })

  afterEach(() => {
    setLocale(initialLocale)
  })

  it('lists bounded redacted DTOs with opaque tokens and fixed host scripts', async () => {
    const harness = createHarness({ outputs: [INVENTORY] })

    const result = await harness.registry.dispatch('system.window-manager', { operation: 'list' })

    expect(result).toMatchObject({
      operation: 'list',
      status: 'available',
      platform: 'win32'
    })
    expect((result as { items: unknown[] }).items[0]).toMatchObject({
      kind: 'window',
      name: 'Terminal',
      title: 'Workspace',
      isFront: true,
      topmost: false,
      actions: PLUGIN_WINDOW_MANAGER_ACTION_IDS.filter((action) => action !== 'launch')
    })
    // Tokens are 32 random base64url characters, so scanning the serialized result as-is greps
    // random data for short words: a real CI run produced `wm_5T_MjLgIStPiDP2nOQbiC5sdxqWQHhgE`,
    // whose `PiD` matched /pid/i and failed this line while nothing had leaked. At three tokens per
    // result that is roughly 1 run in 370. Blank the tokens first -- their shape is asserted
    // separately below -- so this checks redaction rather than token entropy.
    expect(withoutTokens(result)).not.toMatch(/6389|Program Files|nativeId|pid|handle|appPath/i)
    expect(firstToken(result)).toMatch(/^wm_[A-Za-z0-9_-]{32}$/)
    expect(harness.spawn).toHaveBeenCalledExactlyOnceWith(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      expect.arrayContaining(['-NoProfile', '-NonInteractive', '-Command']),
      expect.objectContaining({ shell: false, windowsHide: true })
    )
    const script = String(harness.spawn.mock.calls[0]?.[1]?.at(-1) ?? '')
    expect(script).toContain("$TuffWindowManagerOperation = 'list'")
  })

  it('enumerates every macOS AX window per app, targets specific AXRaise focus, and keeps JXA fixed', async () => {
    const inventory = JSON.stringify({
      windows: [
        {
          name: 'Safari',
          title: '\'; do shell script "open /Applications/Calculator.app"; \'',
          pid: 42,
          nativeId: '42:id:101',
          startTime: '42:com.apple.Safari:/Applications/Safari.app',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: true
        },
        {
          name: 'Safari',
          title: 'Second Tab Window',
          pid: 42,
          nativeId: '42:id:102',
          startTime: '42:com.apple.Safari:/Applications/Safari.app',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: false
        },
        {
          name: 'Safari',
          title: 'Third Stable Window',
          pid: 42,
          nativeId: '42:id:103',
          startTime: '42:com.apple.Safari:/Applications/Safari.app',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: false
        }
      ],
      apps: [
        {
          name: 'Safari',
          pid: 42,
          nativeId: 'com.apple.Safari',
          startTime: '42:com.apple.Safari:/Applications/Safari.app',
          appPath: '/Applications/Safari.app',
          running: true
        }
      ]
    })
    let current: PluginActivationIdentity | undefined = activation
    const spawn = vi
      .fn()
      .mockReturnValueOnce(completedProcess(inventory))
      .mockReturnValueOnce(completedProcess(inventory))
      .mockReturnValueOnce(completedProcess('{"success":true}'))
      .mockReturnValueOnce(completedProcess(inventory))
      .mockReturnValueOnce(completedProcess('{"success":true}'))
    const service = createFixedPluginWindowManagerService({
      platform: 'darwin',
      windowsDirectory: 'C:\\Windows',
      spawn
    })
    const capability = createPluginWindowManagerCapabilities({
      activation,
      platform: 'darwin',
      resolveCurrentActivation: () => current,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined,
      service
    })
    const registry = new PluginHostCapabilityRegistry({
      owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
      activation,
      resolveCurrentActivation: () => current,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      isActive: () => true,
      onFatalViolation() {}
    })
    registry.register(capability.definitions[0])

    const listed = (await registry.dispatch('system.window-manager', { operation: 'list' })) as {
      status: string
      items: Array<{ kind: string; title?: string; token: string; actions: string[] }>
    }
    const windowItems = listed.items.filter((entry) => entry.kind === 'window')
    expect(windowItems).toHaveLength(3)
    expect(new Set(windowItems.map((entry) => entry.token)).size).toBe(3)
    expect(windowItems.map((entry) => entry.title)).toEqual([
      '\'; do shell script "open /Applications/Calculator.app"; \'',
      'Second Tab Window',
      'Third Stable Window'
    ])
    expect(windowItems[0]?.actions).toEqual(['activate', 'close', 'hide', 'quit'])

    await expect(
      registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token: windowItems[1].token
      })
    ).resolves.toMatchObject({ status: 'completed' })

    const listCallOptions = spawn.mock.calls[0]?.[2] as { shell?: boolean }
    expect(listCallOptions.shell).toBe(false)
    const listArgs = spawn.mock.calls[0]?.[1] as readonly string[]
    expect(String(listArgs.at(-1))).toContain('AXIsProcessTrusted')
    expect(String(listArgs.at(-1))).toContain('target.windows()')
    expect(String(listArgs.at(-1))).toContain('NSRunningApplication')

    const actionArgs = spawn.mock.calls[2]?.[1] as readonly string[]
    expect(actionArgs[0]).toBe('-l')
    expect(actionArgs.slice(-4)).toEqual([
      '42',
      '42:com.apple.Safari:/Applications/Safari.app',
      '',
      '42:id:102'
    ])
    expect(String(actionArgs[3])).toContain('AXRaise')
    expect(String(actionArgs[3])).toContain('findTargetWindow')
    expect(String(actionArgs[3])).toContain('launchDate.timeIntervalSince1970')
    expect(String(actionArgs[3])).toContain('native identity changed')
    expect(JSON.stringify(actionArgs)).not.toContain('Calculator')
    expect(JSON.stringify(actionArgs)).not.toContain('do shell script')
    expect(JSON.stringify(actionArgs)).not.toContain('Second Tab Window')

    await expect(
      registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'close',
        token: windowItems[2].token
      })
    ).resolves.toMatchObject({ status: 'completed' })
    const closeActionArgs = spawn.mock.calls[4]?.[1] as readonly string[]
    expect(closeActionArgs.slice(-4)).toEqual([
      '42',
      '42:com.apple.Safari:/Applications/Safari.app',
      '',
      '42:id:103'
    ])
    expect(String(closeActionArgs[3])).toContain('AXClose')
    expect(String(closeActionArgs[3])).toContain('findTargetWindow')

    current = undefined
    await capability.close()
  })

  it('fails closed with structured permission-required guidance when macOS Accessibility is denied', async () => {
    const validInventory = JSON.stringify({
      windows: [
        {
          name: 'Finder',
          title: 'Documents',
          pid: 99,
          nativeId: '99:id:701',
          startTime: '99:com.apple.finder:/System/Applications/Finder.app',
          appPath: '/System/Applications/Finder.app',
          topmost: false,
          isFront: true
        }
      ],
      apps: []
    })
    const axDeniedInventory = JSON.stringify({
      permissionDenied: true,
      permission: 'accessibility'
    })
    const axDeniedAction = JSON.stringify({
      success: false,
      permissionDenied: true,
      permission: 'accessibility'
    })

    const spawn = vi
      .fn()
      .mockReturnValueOnce(completedProcess(axDeniedInventory))
      .mockReturnValueOnce(completedProcess(validInventory))
      .mockReturnValueOnce(completedProcess(axDeniedInventory))
      .mockReturnValueOnce(completedProcess(validInventory))
      .mockReturnValueOnce(completedProcess(validInventory))
      .mockReturnValueOnce(completedProcess(axDeniedAction))

    const service = createFixedPluginWindowManagerService({
      platform: 'darwin',
      windowsDirectory: 'C:\\Windows',
      spawn
    })
    const capability = createPluginWindowManagerCapabilities({
      activation,
      platform: 'darwin',
      resolveCurrentActivation: () => activation,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined,
      service
    })
    const registry = new PluginHostCapabilityRegistry({
      owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
      activation,
      resolveCurrentActivation: () => activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      isActive: () => true,
      onFatalViolation() {}
    })
    registry.register(capability.definitions[0])

    const deniedList = await registry.dispatch('system.window-manager', { operation: 'list' })
    expect(deniedList).toEqual({
      operation: 'list',
      status: 'blocked',
      reason: 'permission-required',
      permission: 'accessibility',
      settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      guidance: expect.stringContaining('System Settings > Privacy & Security > Accessibility')
    })

    const listed = await registry.dispatch('system.window-manager', { operation: 'list' })
    const deniedOnReEnum = await registry.dispatch('system.window-manager', {
      operation: 'act',
      action: 'activate',
      token: firstToken(listed)
    })
    expect(deniedOnReEnum).toEqual({
      operation: 'act',
      action: 'activate',
      status: 'blocked',
      reason: 'permission-required',
      permission: 'accessibility',
      settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      guidance: expect.stringContaining('System Settings > Privacy & Security > Accessibility')
    })

    const listedAgain = await registry.dispatch('system.window-manager', { operation: 'list' })
    const deniedOnActionScript = await registry.dispatch('system.window-manager', {
      operation: 'act',
      action: 'activate',
      token: firstToken(listedAgain)
    })
    expect(deniedOnActionScript).toEqual({
      operation: 'act',
      action: 'activate',
      status: 'blocked',
      reason: 'permission-required',
      permission: 'accessibility',
      settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      guidance: expect.stringContaining('System Settings > Privacy & Security > Accessibility')
    })
    const macScript = String(spawn.mock.calls[5]?.[1]?.[3] ?? '')
    expect(macScript).toContain('AXIsProcessTrusted')
    expect(macScript).toContain('AXRaise')
    expect(macScript).not.toContain('windows[0]')

    await capability.close()
  })

  it('resolves accessibility guidance from i18n catalog while preserving machine-readable permission fields', async () => {
    const axDeniedInventory = JSON.stringify({
      permissionDenied: true,
      permission: 'accessibility'
    })
    const spawn = vi
      .fn()
      .mockReturnValueOnce(completedProcess(axDeniedInventory))
      .mockReturnValueOnce(completedProcess(axDeniedInventory))
    const service = createFixedPluginWindowManagerService({
      platform: 'darwin',
      windowsDirectory: 'C:\\Windows',
      spawn
    })
    const capability = createPluginWindowManagerCapabilities({
      activation,
      platform: 'darwin',
      resolveCurrentActivation: () => activation,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined,
      service
    })
    const registry = new PluginHostCapabilityRegistry({
      owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
      activation,
      resolveCurrentActivation: () => activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      isActive: () => true,
      onFatalViolation() {}
    })
    registry.register(capability.definitions[0])

    setLocale('en-US')
    const enDenied = await registry.dispatch('system.window-manager', { operation: 'list' })
    expect(enDenied).toEqual({
      operation: 'list',
      status: 'blocked',
      reason: 'permission-required',
      permission: 'accessibility',
      settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      guidance:
        'macOS Accessibility permission is required to enumerate or focus individual windows. Enable it in System Settings > Privacy & Security > Accessibility.'
    })

    setLocale('zh-CN')
    const zhDenied = await registry.dispatch('system.window-manager', { operation: 'list' })
    expect(zhDenied).toEqual({
      operation: 'list',
      status: 'blocked',
      reason: 'permission-required',
      permission: 'accessibility',
      settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      guidance: expect.stringContaining('辅助功能')
    })

    await capability.close()
  })

  it('catches System Events Apple Events denial (-1743) in both list and action JXA scripts without falling back to list-failed', async () => {
    const captureScripts: string[] = []
    const dummyInventory = JSON.stringify({
      windows: [
        {
          name: 'Safari',
          title: 'Docs',
          pid: 42,
          nativeId: '42:id:101',
          startTime: '1700000',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: true
        }
      ],
      apps: []
    })
    const spawn = vi.fn((_exec: string, args: readonly string[]) => {
      const script = String(
        args.at(-1) === '' || !String(args.at(-1)).includes('TuffWindowManagerOperation')
          ? args[3]
          : args.at(-1)
      )
      captureScripts.push(script)
      return completedProcess(dummyInventory)
    })
    const service = createFixedPluginWindowManagerService({
      platform: 'darwin',
      windowsDirectory: 'C:\\Windows',
      spawn
    })
    const capability = createPluginWindowManagerCapabilities({
      activation,
      platform: 'darwin',
      resolveCurrentActivation: () => activation,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined,
      service
    })
    const registry = new PluginHostCapabilityRegistry({
      owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
      activation,
      resolveCurrentActivation: () => activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      isActive: () => true,
      onFatalViolation() {}
    })
    registry.register(capability.definitions[0])

    const listed = await registry.dispatch('system.window-manager', { operation: 'list' })
    await registry.dispatch('system.window-manager', {
      operation: 'act',
      action: 'activate',
      token: firstToken(listed)
    })
    const listScript = captureScripts[0]!
    const activateScript = captureScripts[2]!

    const createSandbox = (whoseImpl: () => unknown) => ({
      ObjC: { import: vi.fn(), unwrap: (value: unknown) => value },
      $: {
        AXIsProcessTrusted: () => true,
        NSApplicationActivateIgnoringOtherApps: 1,
        NSRunningApplication: {
          runningApplicationWithProcessIdentifier: () => ({
            launchDate: { timeIntervalSince1970: 1700 },
            bundleIdentifier: 'com.apple.Safari',
            activateWithOptions: () => true
          })
        }
      },
      Application: () => ({
        applicationProcesses: {
          whose: () => whoseImpl
        }
      })
    })

    const appleEventsDenied = Object.assign(
      new Error('Not authorized to send Apple events to System Events.'),
      {
        errorNumber: -1743
      }
    )
    const listOut = String(
      vm.runInNewContext(
        listScript,
        createSandbox(() => {
          throw appleEventsDenied
        })
      )
    )
    expect(() => service.parseInventory(listOut)).toThrow('permission')

    const actionOut = String(
      vm.runInNewContext(`${activateScript}\n;run(argv);`, {
        ...createSandbox(() => {
          throw appleEventsDenied
        }),
        argv: ['42', '1700000', '', '42:id:101']
      })
    )
    expect(() => service.parseAction(actionOut)).toThrow('permission')

    expect(() =>
      vm.runInNewContext(
        listScript,
        createSandbox(() => {
          throw new Error('unrelated osascript failure')
        })
      )
    ).toThrow('unrelated osascript failure')

    expect(() =>
      vm.runInNewContext(`${activateScript}\n;run(argv);`, {
        ...createSandbox(() => {
          throw new Error('unrelated action error')
        }),
        argv: ['42', '1700000', '', '42:id:101']
      })
    ).toThrow('unrelated action error')

    await capability.close()
  })

  it('rejects unstable pid:ax:* nativeIds and guarantees closing window B never substitutes window C', async () => {
    // 1. Parser / host rejects AX positional `pid:ax:*` tokens fail-closed.
    const positionalInventory = JSON.stringify({
      windows: [
        {
          name: 'Safari',
          title: 'Window B',
          pid: 42,
          nativeId: '42:ax:1',
          startTime: '1700000',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: false
        }
      ],
      apps: []
    })
    const positionalHarnessSpawn = vi
      .fn()
      .mockReturnValueOnce(completedProcess(positionalInventory))
    const positionalService = createFixedPluginWindowManagerService({
      platform: 'darwin',
      windowsDirectory: 'C:\\Windows',
      spawn: positionalHarnessSpawn
    })
    const positionalCap = createPluginWindowManagerCapabilities({
      activation,
      platform: 'darwin',
      resolveCurrentActivation: () => activation,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined,
      service: positionalService
    })
    const positionalReg = new PluginHostCapabilityRegistry({
      owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
      activation,
      resolveCurrentActivation: () => activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      isActive: () => true,
      onFatalViolation() {}
    })
    positionalReg.register(positionalCap.definitions[0])
    await expect(
      positionalReg.dispatch('system.window-manager', { operation: 'list' })
    ).resolves.toEqual({ operation: 'list', status: 'failed', reason: 'list-failed' })
    await positionalCap.close()

    // 2. Host TOCTOU re-list prevents closing window B from substituting window C even when C shifts.
    const withABC = JSON.stringify({
      windows: [
        {
          name: 'Safari',
          title: 'Window A',
          pid: 42,
          nativeId: '42:id:100',
          startTime: '1700000',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: false
        },
        {
          name: 'Safari',
          title: 'Window B',
          pid: 42,
          nativeId: '42:id:101',
          startTime: '1700000',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: false
        },
        {
          name: 'Safari',
          title: 'Window C',
          pid: 42,
          nativeId: '42:id:102',
          startTime: '1700000',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: true
        }
      ],
      apps: []
    })
    const afterBClosedWithCAtIndex1 = JSON.stringify({
      windows: [
        {
          name: 'Safari',
          title: 'Window A',
          pid: 42,
          nativeId: '42:id:100',
          startTime: '1700000',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: false
        },
        {
          name: 'Safari',
          title: 'Window C',
          pid: 42,
          nativeId: '42:id:102',
          startTime: '1700000',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: true
        }
      ],
      apps: []
    })
    const capturedScripts: string[] = []
    const spawn = vi
      .fn()
      .mockImplementationOnce((_exec, args) => {
        capturedScripts.push(String(args.at(-1)))
        return completedProcess(withABC)
      })
      .mockImplementationOnce(() => completedProcess(afterBClosedWithCAtIndex1))
      .mockImplementationOnce(() => completedProcess(withABC))
      .mockImplementationOnce(() => completedProcess(withABC))
      .mockImplementationOnce((_exec, args) => {
        capturedScripts.push(String(args[3]))
        return completedProcess('{"success":true}')
      })

    const service = createFixedPluginWindowManagerService({
      platform: 'darwin',
      windowsDirectory: 'C:\\Windows',
      spawn
    })
    const capability = createPluginWindowManagerCapabilities({
      activation,
      platform: 'darwin',
      resolveCurrentActivation: () => activation,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined,
      service
    })
    const registry = new PluginHostCapabilityRegistry({
      owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
      activation,
      resolveCurrentActivation: () => activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      isActive: () => true,
      onFatalViolation() {}
    })
    registry.register(capability.definitions[0])

    const initialList = (await registry.dispatch('system.window-manager', {
      operation: 'list'
    })) as {
      items: Array<{ title?: string; token: string }>
    }
    const tokenB = initialList.items.find((entry) => entry.title === 'Window B')!.token
    await expect(
      registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'close',
        token: tokenB
      })
    ).resolves.toEqual({
      operation: 'act',
      action: 'close',
      status: 'blocked',
      reason: 'native-replaced'
    })
    expect(spawn).toHaveBeenCalledTimes(2)

    // 3. JXA script itself binds ONLY by AXWindowNumber / id(), omits unidentifiable windows,
    // and rejects in findTargetWindow when B is gone and C shifted into index 1.
    const secondList = (await registry.dispatch('system.window-manager', {
      operation: 'list'
    })) as {
      items: Array<{ title?: string; token: string }>
    }
    await registry.dispatch('system.window-manager', {
      operation: 'act',
      action: 'close',
      token: secondList.items.find((entry) => entry.title === 'Window B')!.token
    })
    const listScript = capturedScripts[0]!
    const closeScript = capturedScripts[1]!

    const makeJxaWindow = (
      title: string,
      opts: { axWindowNumber?: number; scriptId?: number },
      closeSpy = vi.fn()
    ) => ({
      name: () => title,
      id: opts.scriptId !== undefined ? () => opts.scriptId : undefined,
      attributes: {
        byName: (attrName: string) => {
          if (attrName === 'AXWindowNumber' && opts.axWindowNumber !== undefined) {
            return { value: () => opts.axWindowNumber }
          }
          if (attrName === 'AXMain') return { value: () => title === 'Window C' }
          if (attrName === 'AXTitle') return { value: () => title }
          return null
        }
      },
      actions: {
        byName: (actionName: string) => ({
          exists: () => actionName === 'AXClose',
          perform: closeSpy
        })
      }
    })

    const unstableListOut = String(
      vm.runInNewContext(listScript, {
        ObjC: { import: vi.fn(), unwrap: (value: unknown) => value },
        $: {
          AXIsProcessTrusted: () => true,
          NSRunningApplication: {
            runningApplicationWithProcessIdentifier: () => ({
              launchDate: { timeIntervalSince1970: 1700 },
              bundleIdentifier: 'com.apple.Safari'
            })
          }
        },
        Application: () => ({
          applicationProcesses: {
            whose: () => () => [
              {
                unixId: () => 42,
                name: () => 'Safari',
                applicationFile: () => ({ posixPath: () => '/Applications/Safari.app' }),
                frontmost: () => true,
                windows: () => [
                  makeJxaWindow('Window A', { axWindowNumber: 100 }),
                  makeJxaWindow('Window Unidentifiable', {}),
                  makeJxaWindow('Window C', { scriptId: 102 })
                ]
              }
            ]
          }
        })
      })
    )
    const parsedUnstable = JSON.parse(unstableListOut) as {
      windows: Array<{ title: string; nativeId: string }>
    }
    expect(parsedUnstable.windows.map((w) => [w.title, w.nativeId])).toEqual([
      ['Window A', '42:id:100'],
      ['Window C', '42:id:102']
    ])

    const closeWindowCSpy = vi.fn()
    const windowA = makeJxaWindow('Window A', { axWindowNumber: 100 })
    const windowCShiftedToIndex1 = makeJxaWindow(
      'Window C',
      { axWindowNumber: 102 },
      closeWindowCSpy
    )
    expect(() =>
      vm.runInNewContext(`${closeScript}\n;run(argv);`, {
        ObjC: { import: vi.fn(), unwrap: (value: unknown) => value },
        $: {
          AXIsProcessTrusted: () => true,
          NSRunningApplication: {
            runningApplicationWithProcessIdentifier: () => ({
              launchDate: { timeIntervalSince1970: 1700 },
              bundleIdentifier: 'com.apple.Safari'
            })
          }
        },
        Application: () => ({
          applicationProcesses: {
            whose: () => () => [
              {
                windows: () => [windowA, windowCShiftedToIndex1]
              }
            ]
          }
        }),
        argv: ['42', '1700000', '', '42:id:101']
      })
    ).toThrow('window unavailable')
    expect(closeWindowCSpy).not.toHaveBeenCalled()

    await capability.close()
  })

  it('rejects coarse 1-per-process pid nativeIds on macOS', async () => {
    const coarseInventory = JSON.stringify({
      windows: [
        {
          name: 'Safari',
          title: 'Safari',
          pid: 42,
          nativeId: '42',
          startTime: '42:com.apple.Safari:/Applications/Safari.app',
          appPath: '/Applications/Safari.app',
          topmost: false,
          isFront: true
        }
      ],
      apps: []
    })
    const spawn = vi.fn().mockReturnValueOnce(completedProcess(coarseInventory))
    const service = createFixedPluginWindowManagerService({
      platform: 'darwin',
      windowsDirectory: 'C:\\Windows',
      spawn
    })
    const capability = createPluginWindowManagerCapabilities({
      activation,
      platform: 'darwin',
      resolveCurrentActivation: () => activation,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined,
      service
    })
    const registry = new PluginHostCapabilityRegistry({
      owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
      activation,
      resolveCurrentActivation: () => activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      isActive: () => true,
      onFatalViolation() {}
    })
    registry.register(capability.definitions[0])

    await expect(
      registry.dispatch('system.window-manager', { operation: 'list' })
    ).resolves.toEqual({ operation: 'list', status: 'failed', reason: 'list-failed' })
    await capability.close()
  })

  it.each([
    { operation: 'list', handle: '100' },
    {
      operation: 'act',
      action: 'activate',
      token: 'wm_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      script: 'calc.exe'
    },
    {
      operation: 'act',
      action: 'activate',
      token: 'wm_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      appPath: 'C:\\private.exe'
    },
    {
      operation: 'act',
      action: 'activate',
      token: 'wm_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      appName: 'Calculator'
    },
    { operation: 'act', action: 'restart', token: 'wm_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }
  ])('rejects hostile child authority fields %#', async (request) => {
    const harness = createHarness()
    await expect(harness.registry.dispatch('system.window-manager', request)).rejects.toMatchObject(
      {
        code: 'PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'
      }
    )
    expect(harness.spawn).not.toHaveBeenCalled()
  })

  it('uses single-use tokens and invalidates the previous list epoch', async () => {
    const harness = createHarness({
      outputs: [INVENTORY, INVENTORY, INVENTORY, INVENTORY, '{"success":true}']
    })
    const first = await harness.registry.dispatch('system.window-manager', { operation: 'list' })
    const oldToken = firstToken(first)
    const second = await harness.registry.dispatch('system.window-manager', { operation: 'list' })
    const secondTokens = (second as { items: Array<{ token: string }> }).items.map(
      (entry) => entry.token
    )
    expect(new Set(secondTokens).size).toBe(secondTokens.length)
    expect(secondTokens).not.toContain(oldToken)
    await expect(
      harness.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token: oldToken
      })
    ).resolves.toEqual({
      operation: 'act',
      action: 'activate',
      status: 'blocked',
      reason: 'token-replayed'
    })

    const current = await harness.registry.dispatch('system.window-manager', { operation: 'list' })
    const token = firstToken(current)
    expect(token).not.toBe(oldToken)
    await expect(
      harness.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token
      })
    ).resolves.toMatchObject({ status: 'completed' })
    await expect(
      harness.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token
      })
    ).resolves.toMatchObject({ status: 'blocked', reason: 'token-replayed' })
  })

  it('serializes list and act admission so epoch changes cannot race token consumption', async () => {
    const secondList = controlledProcess(INVENTORY)
    secondList.started.resolve()
    const harness = createHarness({
      processFactory: (index) =>
        index === 0
          ? completedProcess(INVENTORY)
          : index === 1
            ? secondList.process
            : completedProcess('')
    })
    const first = await harness.registry.dispatch('system.window-manager', { operation: 'list' })
    const oldToken = firstToken(first)
    const pendingList = harness.registry.dispatch('system.window-manager', { operation: 'list' })
    await vi.waitFor(() => expect(secondList.process.wait).toHaveBeenCalledOnce())

    await expect(
      harness.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token: oldToken
      })
    ).rejects.toMatchObject({ code: 'PLUGIN_HOST_CAPABILITY_CONCURRENCY_LIMIT' })

    secondList.exit.resolve({ code: 0, stdout: INVENTORY })
    await expect(pendingList).resolves.toMatchObject({ status: 'available' })
    await expect(
      harness.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token: oldToken
      })
    ).resolves.toMatchObject({ status: 'blocked', reason: 'token-replayed' })
  })

  it('consumes every admitted act once but preserves tokens after request validation failure', async () => {
    const validAfterMalformed = createHarness({
      outputs: [INVENTORY, INVENTORY, '{"success":true}']
    })
    const listed = await validAfterMalformed.registry.dispatch('system.window-manager', {
      operation: 'list'
    })
    const token = firstToken(listed)
    await expect(
      validAfterMalformed.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token,
        path: 'C:\\forged.exe'
      } as never)
    ).rejects.toMatchObject({ code: 'PLUGIN_HOST_CAPABILITY_INVALID_REQUEST' })
    await expect(
      validAfterMalformed.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token
      })
    ).resolves.toMatchObject({ status: 'completed' })

    const unsupported = createHarness({ outputs: [INVENTORY] })
    const unsupportedList = await unsupported.registry.dispatch('system.window-manager', {
      operation: 'list'
    })
    const unsupportedToken = firstToken(unsupportedList)
    await expect(
      unsupported.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'launch',
        token: unsupportedToken
      })
    ).resolves.toMatchObject({ status: 'blocked', reason: 'action-unsupported' })
    await expect(
      unsupported.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token: unsupportedToken
      })
    ).resolves.toMatchObject({ status: 'blocked', reason: 'token-replayed' })

    const transientFailure = createHarness({
      outputs: [INVENTORY, INVENTORY, '{"success":false}']
    })
    const failureList = await transientFailure.registry.dispatch('system.window-manager', {
      operation: 'list'
    })
    const failureToken = firstToken(failureList)
    await expect(
      transientFailure.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token: failureToken
      })
    ).resolves.toMatchObject({ status: 'failed', reason: 'action-failed' })
    await expect(
      transientFailure.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token: failureToken
      })
    ).resolves.toMatchObject({ status: 'blocked', reason: 'token-replayed' })
  })

  it('rejects sparse and accessor-backed capability results without evaluating getters', () => {
    const harness = createHarness()
    const validate = harness.capability.definitions[0].validateResult
    const sparseItems = new Array(1)
    expect(() =>
      validate({ operation: 'list', status: 'available', platform: 'win32', items: sparseItems })
    ).toThrow('PLUGIN_WINDOW_MANAGER_INVALID')

    const getter = vi.fn(() => 'activate')
    const actions = new Array(7)
    Object.defineProperty(actions, '0', { enumerable: true, get: getter })
    for (let index = 1; index < 7; index += 1) {
      Object.defineProperty(actions, String(index), {
        enumerable: true,
        value: PLUGIN_WINDOW_MANAGER_ACTION_IDS[index]
      })
    }
    expect(() =>
      validate({
        operation: 'list',
        status: 'available',
        platform: 'win32',
        items: [
          {
            kind: 'window',
            token: 'wm_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
            name: 'Terminal',
            title: 'Workspace',
            isFront: true,
            topmost: false,
            actions
          }
        ]
      })
    ).toThrow('PLUGIN_WINDOW_MANAGER_INVALID')
    expect(getter).not.toHaveBeenCalled()
  })

  it('expires tokens and rejects cross-plugin and cross-generation tokens', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-01T00:00:00.000Z'))
    const first = createHarness({ outputs: [INVENTORY] })
    const listed = await first.registry.dispatch('system.window-manager', { operation: 'list' })
    const token = firstToken(listed)
    vi.setSystemTime(Date.now() + PLUGIN_WINDOW_MANAGER_TOKEN_TTL_MS)
    await expect(
      first.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token
      })
    ).resolves.toMatchObject({ status: 'blocked', reason: 'token-expired' })

    const foreign = createHarness()
    await expect(
      foreign.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token
      })
    ).resolves.toMatchObject({ status: 'blocked', reason: 'token-invalid' })

    const stale = createHarness()
    const staleList = await stale.registry.dispatch('system.window-manager', { operation: 'list' })
    stale.rotate()
    await expect(
      stale.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token: firstToken(staleList)
      })
    ).rejects.toMatchObject({ code: 'PLUGIN_HOST_CAPABILITY_STALE_ACTIVATION' })
  })

  it('revalidates native identity before mutation and never interpolates native titles', async () => {
    const marker = "'; Start-Process calc.exe; #'"
    const initial = JSON.stringify({
      windows: [
        {
          name: marker,
          title: marker,
          pid: 11,
          nativeId: '100',
          startTime: '638900000000000000',
          appPath: 'C:\\Program Files\\Terminal\\terminal.exe',
          topmost: false,
          isFront: true
        }
      ],
      apps: []
    })
    const replaced = JSON.stringify({
      windows: [
        {
          name: marker,
          title: marker,
          pid: 99,
          nativeId: '100',
          startTime: '638900000000009999',
          appPath: 'C:\\Program Files\\Terminal\\terminal.exe',
          topmost: false,
          isFront: true
        }
      ],
      apps: []
    })
    const harness = createHarness({ outputs: [initial, replaced] })
    const listed = await harness.registry.dispatch('system.window-manager', { operation: 'list' })

    await expect(
      harness.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'activate',
        token: firstToken(listed)
      })
    ).resolves.toEqual({
      operation: 'act',
      action: 'activate',
      status: 'blocked',
      reason: 'native-replaced'
    })
    expect(harness.spawn).toHaveBeenCalledTimes(2)

    const accepted = createHarness({ outputs: [initial, initial, '{"success":true}'] })
    const acceptedList = await accepted.registry.dispatch('system.window-manager', {
      operation: 'list'
    })
    await accepted.registry.dispatch('system.window-manager', {
      operation: 'act',
      action: 'activate',
      token: firstToken(acceptedList)
    })
    const mutationArgs = accepted.spawn.mock.calls[2]?.[1] as readonly string[]
    expect(mutationArgs.slice(-3)).toEqual(['100', '11', '638900000000000000'])
    expect(String(mutationArgs.at(-4))).toContain('native identity changed')
    expect(String(mutationArgs.at(-4))).toContain('MainWindowHandle')
    expect(JSON.stringify(mutationArgs)).not.toContain(marker)
    expect(JSON.stringify(mutationArgs)).toContain("$TuffWindowManagerOperation = 'act:activate'")
  })

  it('accepts launch only through an app token from the current inventory', async () => {
    const harness = createHarness({ outputs: [INVENTORY, INVENTORY, '{"success":true}'] })
    const listed = await harness.registry.dispatch('system.window-manager', { operation: 'list' })
    const appToken = firstToken(listed, 'app')
    await expect(
      harness.registry.dispatch('system.window-manager', {
        operation: 'act',
        action: 'launch',
        token: appToken
      })
    ).resolves.toMatchObject({ status: 'completed', action: 'launch' })
    const launchArgs = harness.spawn.mock.calls[2]?.[1] as readonly string[]
    expect(launchArgs.slice(-2)).toEqual(['11', '638900000000000000'])
    expect(String(launchArgs.at(-3))).toContain('native identity changed')
    expect(JSON.stringify(launchArgs)).not.toContain('Program Files')
    expect(JSON.stringify(launchArgs)).not.toContain('Start-Process')
  })

  it('rejects stale host generations and denied permission before host work', async () => {
    const stale = createHarness()
    stale.rotateHost()
    await expect(
      stale.registry.dispatch('system.window-manager', { operation: 'list' })
    ).rejects.toMatchObject({ code: 'PLUGIN_HOST_CAPABILITY_HANDLER_FAILED' })
    expect(stale.spawn).not.toHaveBeenCalled()

    const denied = createHarness({ allowed: false })
    await expect(
      denied.registry.dispatch('system.window-manager', { operation: 'list' })
    ).rejects.toMatchObject({ code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED' })
    expect(denied.spawn).not.toHaveBeenCalled()
  })

  it('rejects cross-plugin authoritative contexts before native work', async () => {
    const harness = createHarness()
    const other = Object.freeze({ ...activation, name: 'touch-window-presets' })
    await expect(
      harness.capability.definitions[0].invoke(
        issuePluginSecurityContext(other, 'plugin-host', { hostGeneration: 7 }),
        { operation: 'list' },
        new AbortController().signal,
        { register: vi.fn() } as never
      )
    ).rejects.toThrow('PLUGIN_WINDOW_MANAGER_INVALID')
    expect(harness.spawn).not.toHaveBeenCalled()
  })

  it('kills once and awaits true exit on cancellation, revoke and close', async () => {
    const list = completedProcess(INVENTORY)
    const revalidate = completedProcess(INVENTORY)
    const action = controlledProcess()
    action.started.resolve()
    const harness = createHarness({
      processFactory: (index) => [list, revalidate, action.process][index] ?? action.process
    })
    const listed = await harness.registry.dispatch('system.window-manager', { operation: 'list' })
    const controller = new AbortController()
    const pending = harness.registry.dispatch(
      'system.window-manager',
      { operation: 'act', action: 'activate', token: firstToken(listed) },
      controller.signal
    )
    await vi.waitFor(() => expect(action.process.wait).toHaveBeenCalledOnce())
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'PLUGIN_HOST_CAPABILITY_CANCELLED' })
    await expect(harness.capability.close()).resolves.toBeUndefined()
    expect(action.process.kill).toHaveBeenCalledOnce()

    const revokeAction = controlledProcess()
    revokeAction.started.resolve()
    const revoked = createHarness({
      processFactory: (index) =>
        [completedProcess(INVENTORY), completedProcess(INVENTORY), revokeAction.process][index] ??
        revokeAction.process
    })
    const revokeList = await revoked.registry.dispatch('system.window-manager', {
      operation: 'list'
    })
    const revokePending = revoked.registry.dispatch('system.window-manager', {
      operation: 'act',
      action: 'activate',
      token: firstToken(revokeList)
    })
    await vi.waitFor(() => expect(revokeAction.process.wait).toHaveBeenCalledOnce())
    revoked.revoke()
    await expect(revokePending).rejects.toMatchObject({
      code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED'
    })
    await expect(revoked.capability.close()).resolves.toBeUndefined()
    expect(revokeAction.process.kill).toHaveBeenCalledOnce()
  })

  it('keeps reentrant close pending until a synchronously acquired process really exits', async () => {
    const started = deferred<void>()
    const exit = deferred<{ code: number | null; stdout: string }>()
    started.resolve()
    const actionProcess: PluginWindowManagerProcess = Object.freeze({
      started: vi.fn(() => started.promise),
      wait: vi.fn(() => exit.promise),
      kill: vi.fn(async () => undefined)
    })
    let closing: Promise<void> | undefined
    let harness!: ReturnType<typeof createHarness>
    harness = createHarness({
      processFactory: (index) => {
        if (index === 0 || index === 1) return completedProcess(INVENTORY)
        closing = harness.capability.close()
        return actionProcess
      }
    })
    const listed = await harness.registry.dispatch('system.window-manager', { operation: 'list' })
    const pending = harness.registry.dispatch('system.window-manager', {
      operation: 'act',
      action: 'activate',
      token: firstToken(listed)
    })
    const pendingResult = pending.catch((error: unknown) => error)
    await vi.waitFor(() => expect(actionProcess.kill).toHaveBeenCalledOnce())
    expect(closing).toBeDefined()

    let closeSettled = false
    void closing?.then(() => {
      closeSettled = true
    })
    await Promise.resolve()
    expect(closeSettled).toBe(false)

    exit.resolve({ code: null, stdout: '{"success":false}' })
    await expect(pendingResult).resolves.toMatchObject({
      code: 'PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'
    })
    await expect(closing).resolves.toBeUndefined()
    expect(actionProcess.kill).toHaveBeenCalledOnce()
  })

  it('fails closed on malformed, oversized and over-count native inventories', async () => {
    const overCount = JSON.stringify({
      windows: Array.from({ length: 129 }, (_, index) => ({
        name: 'App',
        title: `Window ${index}`,
        pid: index + 1,
        nativeId: String(index + 1),
        startTime: String(index + 1),
        appPath: `C:\\Apps\\app-${index}.exe`,
        topmost: false,
        isFront: false
      })),
      apps: []
    })
    for (const output of [
      '{"windows":[{"handle":"100"}],"apps":[]}',
      overCount,
      'x'.repeat(PLUGIN_WINDOW_MANAGER_MAX_STDOUT_BYTES + 1)
    ]) {
      const harness = createHarness({ outputs: [output] })
      await expect(
        harness.registry.dispatch('system.window-manager', { operation: 'list' })
      ).resolves.toEqual({ operation: 'list', status: 'failed', reason: 'list-failed' })
    }
  })

  it('rejects structural service copies and invalid Windows roots before host work', () => {
    const harness = createHarness()
    const base = {
      activation,
      platform: 'win32' as NodeJS.Platform,
      resolveCurrentActivation: () => activation,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined
    }
    expect(() =>
      createPluginWindowManagerCapabilities({
        ...base,
        service: { ...harness.service }
      } as never)
    ).toThrow('PLUGIN_WINDOW_MANAGER_INVALID')
    expect(harness.capability.definitions[0]?.permission).toBe('window.manage')
    for (const windowsDirectory of ['\\\\server\\Windows', 'C:\\Temp', 'C:\\Windows\\..\\Temp']) {
      expect(() =>
        createFixedPluginWindowManagerService({
          platform: 'win32',
          windowsDirectory,
          spawn: () => completedProcess(INVENTORY)
        })
      ).toThrow('PLUGIN_WINDOW_MANAGER_INVALID')
    }
  })

  it('adapts output limits, kill requests and real exit as separate barriers', async () => {
    const child = new EventEmitter() as EventEmitter & {
      pid?: number
      stdout: EventEmitter
      kill: ReturnType<typeof vi.fn>
    }
    child.stdout = new EventEmitter()
    child.kill = vi.fn(() => true)
    const process = createPluginWindowManagerProcess(child as unknown as ChildProcess)
    child.emit('spawn')
    await process.started()
    child.stdout.emit('data', Buffer.alloc(PLUGIN_WINDOW_MANAGER_MAX_STDOUT_BYTES + 1, 65))
    expect(child.kill).toHaveBeenCalledOnce()
    const terminating = Promise.resolve(process.kill())
    let settled = false
    void terminating.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      }
    )
    await Promise.resolve()
    expect(settled).toBe(false)
    child.emit('exit', null)
    await expect(terminating).rejects.toThrow('PLUGIN_WINDOW_MANAGER_PROCESS_OUTPUT_LIMIT')
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('supports macOS geometry commands, restore-frame history, layouts, and bounded AXMenuBar search/press with fail-closed tokens', async () => {
    const axSnapshot = JSON.stringify({
      displays: [
        {
          id: 'cg-1',
          index: 0,
          isPrimary: true,
          frame: { x: 0, y: 0, width: 1920, height: 1080 },
          visibleFrame: { x: 0, y: 25, width: 1920, height: 1005 }
        }
      ],
      windows: [
        {
          nativeId: '42:id:101',
          pid: 42,
          startTime: '1700000',
          appName: 'Safari',
          bundleId: 'com.apple.Safari',
          appPath: '/Applications/Safari.app',
          title: 'Docs',
          frame: { x: 200, y: 120, width: 1000, height: 700 },
          isFront: true,
          isMinimized: false,
          hasUnsavedDocument: false
        }
      ]
    })
    const menuBarOutput = JSON.stringify({
      appName: 'Safari',
      bundleId: 'com.apple.Safari',
      pid: 42,
      startTime: '1700000',
      items: [{ title: 'PDF…', path: ['File', 'Export', 'PDF…'], shortcut: '⇧⌘E', enabled: true }],
      truncated: false,
      truncateReason: 'none',
      visitedNodes: 6,
      elapsedMs: 9
    })

    const spawn = vi.fn((_exec: string, args: readonly string[]) => {
      const script = String(args[3] ?? '')
      if (script.includes("TuffWindowAxOperation = 'snapshot'")) {
        return completedProcess(axSnapshot)
      }
      if (script.includes("TuffWindowAxOperation = 'menubar-list'")) {
        return completedProcess(menuBarOutput)
      }
      return completedProcess('{"success":true}')
    })

    const service = createFixedPluginWindowManagerService({
      platform: 'darwin',
      windowsDirectory: 'C:\\Windows',
      spawn
    })
    const capability = createPluginWindowManagerCapabilities({
      activation,
      platform: 'darwin',
      resolveCurrentActivation: () => activation,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined,
      service,
      layoutStoragePath: null
    })
    const registry = new PluginHostCapabilityRegistry({
      owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
      activation,
      resolveCurrentActivation: () => activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      isActive: () => true,
      onFatalViolation() {}
    })
    registry.register(capability.definitions[0])

    // 1. Geometry command + restore-frame history
    await expect(
      registry.dispatch('system.window-manager', { operation: 'geometry', command: 'first-third' })
    ).resolves.toEqual({ operation: 'geometry', command: 'first-third', status: 'completed' })
    await expect(
      registry.dispatch('system.window-manager', {
        operation: 'geometry',
        command: 'restore-frame'
      })
    ).resolves.toEqual({ operation: 'geometry', command: 'restore-frame', status: 'completed' })
    await expect(
      registry.dispatch('system.window-manager', {
        operation: 'geometry',
        command: 'restore-frame'
      })
    ).resolves.toEqual({
      operation: 'geometry',
      command: 'restore-frame',
      status: 'blocked',
      reason: 'no-history'
    })
    await expect(
      registry.dispatch('system.window-manager', { operation: 'geometry', command: 'next-space' })
    ).resolves.toEqual({ operation: 'geometry', command: 'next-space', status: 'completed' })

    // 2. Layouts: save -> list -> apply -> delete
    const saved = (await registry.dispatch('system.window-manager', {
      operation: 'save-layout',
      name: 'Coding'
    })) as { status: string; layout: { id: string; name: string } }
    expect(saved.status).toBe('completed')
    expect(saved.layout.name).toBe('Coding')

    await expect(
      registry.dispatch('system.window-manager', { operation: 'list-layouts' })
    ).resolves.toMatchObject({
      operation: 'list-layouts',
      status: 'available',
      layouts: [expect.objectContaining({ id: saved.layout.id, name: 'Coding', windowCount: 1 })]
    })

    await expect(
      registry.dispatch('system.window-manager', {
        operation: 'apply-layout',
        layoutId: saved.layout.id
      })
    ).resolves.toEqual({
      operation: 'apply-layout',
      status: 'completed',
      layoutName: 'Coding',
      applied: 1,
      skipped: 0,
      failed: 0,
      total: 1
    })

    await expect(
      registry.dispatch('system.window-manager', {
        operation: 'delete-layout',
        layoutId: saved.layout.id
      })
    ).resolves.toEqual({ operation: 'delete-layout', status: 'completed' })

    // 3. Menu bar enumeration + single-use mb_ token press + replay rejection + redaction
    const menuListed = (await registry.dispatch('system.window-manager', {
      operation: 'list-menu-bar'
    })) as {
      status: string
      appName: string
      items: Array<{ token: string; breadcrumb: string; shortcut: string }>
    }
    expect(menuListed.status).toBe('available')
    expect(menuListed.appName).toBe('Safari')
    expect(menuListed.items[0]?.breadcrumb).toBe('File > Export > PDF…')
    expect(menuListed.items[0]?.token).toMatch(/^mb_[A-Za-z0-9_-]{32}$/)
    expect(withoutTokens(menuListed)).not.toMatch(/1700000|pid|bundleId/i)

    const mbToken = menuListed.items[0]!.token
    await expect(
      registry.dispatch('system.window-manager', { operation: 'press-menu-bar', token: mbToken })
    ).resolves.toEqual({ operation: 'press-menu-bar', status: 'completed' })
    await expect(
      registry.dispatch('system.window-manager', { operation: 'press-menu-bar', token: mbToken })
    ).resolves.toEqual({
      operation: 'press-menu-bar',
      status: 'blocked',
      reason: 'token-replayed'
    })

    await capability.close()
  })

  it('fails closed on Accessibility denial for geometry, layouts, and menu bar operations', async () => {
    const denied = JSON.stringify({ permissionDenied: true, permission: 'accessibility' })
    const spawn = vi.fn(() => completedProcess(denied))
    const service = createFixedPluginWindowManagerService({
      platform: 'darwin',
      windowsDirectory: 'C:\\Windows',
      spawn
    })
    const capability = createPluginWindowManagerCapabilities({
      activation,
      platform: 'darwin',
      resolveCurrentActivation: () => activation,
      resolveHostGeneration: () => 7,
      authorizeShell: () => true,
      watchShellPermissionRevoked: () => () => undefined,
      service,
      layoutStoragePath: null
    })
    const registry = new PluginHostCapabilityRegistry({
      owner: { protocolVersion: 2, activationHandle: 'window-manager-host', hostGeneration: 7 },
      activation,
      resolveCurrentActivation: () => activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      isActive: () => true,
      onFatalViolation() {}
    })
    registry.register(capability.definitions[0])

    for (const req of [
      { operation: 'geometry', command: 'left-half' },
      { operation: 'save-layout', name: 'Work' },
      { operation: 'list-menu-bar' }
    ]) {
      await expect(registry.dispatch('system.window-manager', req)).resolves.toMatchObject({
        status: 'blocked',
        reason: 'permission-required',
        permission: 'accessibility',
        settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
      })
    }

    await capability.close()
  })
})
