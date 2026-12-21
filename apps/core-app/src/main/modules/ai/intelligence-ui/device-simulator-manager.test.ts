import { Buffer } from 'node:buffer'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEVICE_DEFAULT_HOST_ID,
  DeviceSimulatorManager,
  formatAgentDeviceCli,
  type DeviceCommandResult,
  type DeviceCommandRunner
} from './device-simulator-manager'

const VALID_PNG = Buffer.from([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0x00,
  0x00,
  0x00,
  0x0d,
  0x49,
  0x48,
  0x44,
  0x52,
  0x00,
  0x00,
  0x01,
  0x86, // width = 390
  0x00,
  0x00,
  0x03,
  0x4c // height = 844
])

const SIMCTL_LIST_JSON = JSON.stringify({
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
      {
        udid: 'IOS-UDID-1111',
        name: 'iPhone 16 Pro',
        state: 'Shutdown',
        isAvailable: true
      },
      {
        udid: 'IOS-UDID-2222',
        name: 'iPad Air',
        state: 'Booted',
        isAvailable: true
      },
      {
        udid: 'IOS-UNAVAIL',
        name: 'Old Device',
        state: 'Shutdown',
        isAvailable: false
      }
    ]
  }
})

const ADB_DEVICES_OUT = [
  'List of devices attached',
  'emulator-5554          device product:sdk_gphone64_arm64 model:Pixel_8_Pro device:emu64a transport_id:1',
  'offline-9999           offline'
].join('\n')

const AVD_LIST_OUT = 'Pixel_8_Pro_API_35\nMedium_Tablet_API_34\n'

describe('device-simulator-manager', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  function createMockRunner(
    handler: (command: string, args: readonly string[]) => DeviceCommandResult
  ): {
    runner: DeviceCommandRunner
    execCalls: Array<{ command: string; args: readonly string[] }>
    spawned: Array<{ command: string; args: readonly string[] }>
  } {
    const execCalls: Array<{ command: string; args: readonly string[] }> = []
    const spawned: Array<{ command: string; args: readonly string[] }> = []
    const runner: DeviceCommandRunner = {
      async execFile(command, args) {
        execCalls.push({ command, args })
        return handler(command, args)
      },
      async spawnDetached(command, args) {
        spawned.push({ command, args })
      }
    }
    return { runner, execCalls, spawned }
  }

  it('lists macOS iOS Simulators and Android Emulators cleanly', async () => {
    const { runner } = createMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[0] === 'simctl') {
        return { stdout: Buffer.from(SIMCTL_LIST_JSON), stderr: '', exitCode: 0 }
      }
      if (cmd === 'adb') {
        return { stdout: Buffer.from(ADB_DEVICES_OUT), stderr: '', exitCode: 0 }
      }
      if (cmd === 'emulator') {
        return { stdout: Buffer.from(AVD_LIST_OUT), stderr: '', exitCode: 0 }
      }
      return { stdout: Buffer.alloc(0), stderr: 'unknown', exitCode: 1 }
    })

    const manager = new DeviceSimulatorManager({ hostPlatform: 'darwin', runner })
    const res = await manager.listDevices({ threadId: 't1' })

    expect(res.ok).toBe(true)
    expect(res.hosts).toHaveLength(1)
    const host = res.hosts[0]!
    expect(host.hostId).toBe(DEVICE_DEFAULT_HOST_ID)
    expect(host.capabilities.ios.status).toBe('available')
    expect(host.capabilities.android.status).toBe('available')
    expect(host.devices.map((d) => d.deviceId)).toEqual([
      'IOS-UDID-1111',
      'IOS-UDID-2222',
      'emulator-5554',
      'offline-9999',
      'avd:Pixel_8_Pro_API_35',
      'avd:Medium_Tablet_API_34'
    ])
    expect(host.devices.find((d) => d.deviceId === 'IOS-UNAVAIL')).toBeUndefined()
  })

  it('reports iOS as unsupported on Linux/Windows and degrades cleanly when Android binaries are missing', async () => {
    const { runner, execCalls } = createMockRunner(() => ({
      stdout: Buffer.alloc(0),
      stderr: 'ENOENT',
      exitCode: 1,
      enoent: true
    }))

    const manager = new DeviceSimulatorManager({ hostPlatform: 'linux', runner })
    const res = await manager.listDevices({ threadId: 't-linux' })

    expect(res.ok).toBe(true)
    expect(res.hosts[0]!.capabilities.ios.status).toBe('unsupported')
    expect(res.hosts[0]!.capabilities.ios.reason).toContain('macOS')
    expect(res.hosts[0]!.capabilities.android.status).toBe('unavailable')
    expect(res.hosts[0]!.devices).toEqual([])
    // Never invokes xcrun on non-darwin
    expect(execCalls.some((c) => c.command === 'xcrun')).toBe(false)
  })

  it('supports full iOS open -> boot -> screenshot (saved PNG) -> close with shutdown lifecycle', async () => {
    const screenshotDir = await mkdtemp(join(tmpdir(), 'tuff-dev-shots-'))
    tempDirs.push(screenshotDir)

    const { runner, execCalls } = createMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: Buffer.from(SIMCTL_LIST_JSON), stderr: '', exitCode: 0 }
      }
      if (cmd === 'xcrun' && args[1] === 'boot') {
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 }
      }
      if (cmd === 'xcrun' && args[1] === 'io' && args[3] === 'screenshot') {
        return { stdout: VALID_PNG, stderr: '', exitCode: 0 }
      }
      if (cmd === 'xcrun' && args[1] === 'shutdown') {
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 }
      }
      if (cmd === 'adb' || cmd === 'emulator') {
        return { stdout: Buffer.alloc(0), stderr: 'not found', exitCode: 1, enoent: true }
      }
      return { stdout: Buffer.alloc(0), stderr: 'unexpected', exitCode: 1 }
    })

    const manager = new DeviceSimulatorManager({
      hostPlatform: 'darwin',
      runner,
      screenshotDir
    })

    // Open cold iPhone simulator -> triggers simctl boot
    const opened = await manager.openDevice({ threadId: 'thread-1', deviceId: 'IOS-UDID-1111' })
    expect(opened.ok).toBe(true)
    expect(opened.booted).toBe(true)
    expect(opened.platform).toBe('ios')
    expect(opened.agentDeviceCli).toBe(formatAgentDeviceCli('ios', 'IOS-UDID-1111', 'local'))
    expect(
      execCalls.some(
        (c) => c.command === 'xcrun' && c.args.join(' ') === 'simctl boot IOS-UDID-1111'
      )
    ).toBe(true)

    // Screenshot without deviceId resolves the sole open device in thread-1
    const shot = await manager.screenshotDevice({ threadId: 'thread-1', save: true })
    expect(shot.ok).toBe(true)
    expect(shot.width).toBe(390)
    expect(shot.height).toBe(844)
    expect(shot.pngDataUrl?.startsWith('data:image/png;base64,')).toBe(true)
    expect(shot.screenshotPath).toBeTruthy()
    const savedBytes = await readFile(shot.screenshotPath!)
    expect(savedBytes.equals(VALID_PNG)).toBe(true)

    // Close with shutdown=true calls simctl shutdown
    const closed = await manager.closeDevice({ threadId: 'thread-1', shutdown: true })
    expect(closed.ok).toBe(true)
    expect(closed.closed).toBe(true)
    expect(closed.shutdownExecuted).toBe(true)
    expect(manager.getOpenDevices('thread-1')).toHaveLength(0)
    expect(
      execCalls.some(
        (c) => c.command === 'xcrun' && c.args.join(' ') === 'simctl shutdown IOS-UDID-1111'
      )
    ).toBe(true)
  })

  it('requires platform when both iOS and Android exist and supports Android AVD launch, screencap, and emu kill', async () => {
    const { runner, execCalls, spawned } = createMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: Buffer.from(SIMCTL_LIST_JSON), stderr: '', exitCode: 0 }
      }
      if (cmd === 'adb' && args[0] === 'devices') {
        return { stdout: Buffer.from(ADB_DEVICES_OUT), stderr: '', exitCode: 0 }
      }
      if (cmd === 'emulator' && args[0] === '-list-avds') {
        return { stdout: Buffer.from(AVD_LIST_OUT), stderr: '', exitCode: 0 }
      }
      if (cmd === 'adb' && args.includes('screencap')) {
        return { stdout: VALID_PNG, stderr: '', exitCode: 0 }
      }
      if (cmd === 'adb' && args.includes('kill')) {
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 }
      }
      return { stdout: Buffer.alloc(0), stderr: 'unexpected', exitCode: 1 }
    })

    const manager = new DeviceSimulatorManager({ hostPlatform: 'darwin', runner })

    const ambiguous = await manager.openDevice({ threadId: 't-both' })
    expect(ambiguous.ok).toBe(false)
    expect(ambiguous.errorCode).toBe('DEVICE_PLATFORM_REQUIRED')

    // Rejects shell-unsafe deviceId
    const unsafe = await manager.openDevice({ threadId: 't-both', deviceId: '; rm -rf /' })
    expect(unsafe.ok).toBe(false)
    expect(unsafe.errorCode).toBe('DEVICE_INVALID_ID')

    // Open running Android emulator
    const openAndroid = await manager.openDevice({ threadId: 't-both', platform: 'android' })
    expect(openAndroid.ok).toBe(true)
    expect(openAndroid.deviceId).toBe('emulator-5554')
    expect(openAndroid.booted).toBe(false)
    expect(openAndroid.agentDeviceCli).toContain('--serial emulator-5554')

    const shot = await manager.screenshotDevice({ threadId: 't-both' })
    expect(shot.ok).toBe(true)
    expect(shot.byteSize).toBe(VALID_PNG.byteLength)

    // Close with shutdown=true calls adb -s emulator-5554 emu kill
    const closed = await manager.closeDevice({ threadId: 't-both', shutdown: true })
    expect(closed.ok).toBe(true)
    expect(closed.shutdownExecuted).toBe(true)
    expect(
      execCalls.some((c) => c.command === 'adb' && c.args.join(' ') === '-s emulator-5554 emu kill')
    ).toBe(true)

    // Opening cold AVD spawns emulator detached
    const openAvd = await manager.openDevice({
      threadId: 't-avd',
      deviceId: 'avd:Pixel_8_Pro_API_35'
    })
    expect(openAvd.ok).toBe(true)
    expect(openAvd.booted).toBe(true)
    expect(spawned).toEqual([
      { command: 'emulator', args: ['-avd', 'Pixel_8_Pro_API_35', '-no-snapshot-load'] }
    ])

    expect(manager.closeThreadDevices('t-avd')).toBe(1)
    manager.dispose()
    expect(manager.getOpenDevices('t-avd')).toEqual([])
  })

  it('rejects screenshot when device is not open or returns corrupt non-PNG bytes', async () => {
    const { runner } = createMockRunner((cmd, args) => {
      if (cmd === 'adb' && args[0] === 'devices') {
        return { stdout: Buffer.from(ADB_DEVICES_OUT), stderr: '', exitCode: 0 }
      }
      if (cmd === 'emulator') {
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 }
      }
      if (cmd === 'adb' && args.includes('screencap')) {
        return { stdout: Buffer.from('not png bytes'), stderr: '', exitCode: 0 }
      }
      return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 }
    })

    const manager = new DeviceSimulatorManager({ hostPlatform: 'linux', runner })
    const notOpen = await manager.screenshotDevice({ threadId: 'empty' })
    expect(notOpen.ok).toBe(false)
    expect(notOpen.errorCode).toBe('DEVICE_NOT_OPEN')

    await manager.openDevice({ threadId: 't1', deviceId: 'emulator-5554' })
    const badPng = await manager.screenshotDevice({ threadId: 't1' })
    expect(badPng.ok).toBe(false)
    expect(badPng.errorCode).toBe('DEVICE_SCREENSHOT_INVALID_PNG')
    vi.restoreAllMocks()
  })
})
