/**
 * Real iOS Simulator (`xcrun simctl`) and Android Emulator (`adb` / `emulator`)
 * manager for IntelligentUI Device panel and `device_*` tools (`L044`).
 *
 * Security & cross-platform invariants:
 *   - Always invokes binaries via `execFile` with `shell: false`, explicit timeouts,
 *     and bounded output buffers (never concatenating user input into a shell string).
 *   - Honest cross-platform reporting: non-darwin hosts report iOS as `unsupported`;
 *     missing Xcode/Android SDK binaries degrade cleanly to `unavailable` without throwing.
 *   - Thread-scoped open-device tracking with pinned `agent-device` CLI invocation hints
 *     and clean teardown (`closeThreadDevices` / `dispose`).
 */

import { Buffer } from 'node:buffer'
import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectRasterImageMime } from './html-preview-service'

export const DEVICE_DEFAULT_HOST_ID = 'local'
export const DEVICE_COMMAND_TIMEOUT_MS = 15_000
export const DEVICE_BOOT_TIMEOUT_MS = 30_000
export const DEVICE_SCREENSHOT_MAX_BYTES = 16 * 1024 * 1024

export type DevicePlatform = 'ios' | 'android'
export type DeviceCapabilityStatus = 'available' | 'unavailable' | 'unsupported'

export interface DevicePlatformCapability {
  status: DeviceCapabilityStatus
  reason?: string
}

export interface SimulatorDeviceInfo {
  deviceId: string
  hostId: string
  platform: DevicePlatform
  name: string
  state: 'booted' | 'shutdown' | 'offline' | 'unknown'
  runtime?: string
  isVirtual: boolean
  openInThread?: boolean
}

export interface DeviceHostInfo {
  hostId: string
  platform: NodeJS.Platform
  capabilities: {
    ios: DevicePlatformCapability
    android: DevicePlatformCapability
  }
  devices: SimulatorDeviceInfo[]
}

export interface OpenDeviceRecord {
  threadId: string
  hostId: string
  deviceId: string
  platform: DevicePlatform
  name: string
  openedAt: number
  agentDeviceCli: string
}

export interface DeviceCommandResult {
  stdout: Buffer
  stderr: string
  exitCode: number
  timedOut?: boolean
  enoent?: boolean
}

export interface DeviceCommandRunner {
  execFile: (
    command: string,
    args: readonly string[],
    options: { timeoutMs: number; maxBufferBytes: number }
  ) => Promise<DeviceCommandResult>
  spawnDetached?: (command: string, args: readonly string[]) => Promise<void>
}

export interface DeviceListRequest {
  threadId: string
  hostId?: string
}

export interface DeviceListResult {
  ok: boolean
  hosts: DeviceHostInfo[]
  openDevices: OpenDeviceRecord[]
  error?: string
}

export interface DeviceOpenRequest {
  threadId: string
  deviceId?: string
  hostId?: string
  platform?: DevicePlatform
}

export interface DeviceOpenResult {
  ok: boolean
  hostId?: string
  deviceId?: string
  platform?: DevicePlatform
  name?: string
  state?: SimulatorDeviceInfo['state']
  booted?: boolean
  agentDeviceCli?: string
  errorCode?: string
  error?: string
}

export interface DeviceScreenshotRequest {
  threadId: string
  deviceId?: string
  hostId?: string
  save?: boolean
}

export interface DeviceScreenshotResult {
  ok: boolean
  hostId?: string
  deviceId?: string
  platform?: DevicePlatform
  pngBuffer?: Buffer
  pngDataUrl?: string
  screenshotPath?: string
  width?: number
  height?: number
  byteSize?: number
  errorCode?: string
  error?: string
}

export interface DeviceCloseRequest {
  threadId: string
  deviceId?: string
  hostId?: string
  shutdown?: boolean
}

export interface DeviceCloseResult {
  ok: boolean
  closed: boolean
  shutdownExecuted: boolean
  hostId?: string
  deviceId?: string
  platform?: DevicePlatform
  errorCode?: string
  error?: string
}

export interface DeviceSimulatorManagerOptions {
  hostId?: string
  hostPlatform?: NodeJS.Platform
  runner?: DeviceCommandRunner
  screenshotDir?: string
  now?: () => number
}

const SAFE_DEVICE_ID_RE = /^[A-Za-z0-9._:@/-]{1,128}$/

function isSafeDeviceIdentifier(value: string): boolean {
  return SAFE_DEVICE_ID_RE.test(value) && !value.startsWith('-')
}

function readPngDimensions(buffer: Buffer): { width?: number; height?: number } {
  if (buffer.byteLength < 24) return {}
  if (detectRasterImageMime(buffer) !== 'image/png') return {}
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20)
  }
}

function createNodeDeviceCommandRunner(): DeviceCommandRunner {
  return {
    execFile(command, args, options) {
      return new Promise<DeviceCommandResult>((resolve) => {
        nodeExecFile(
          command,
          [...args],
          {
            shell: false,
            encoding: 'buffer',
            timeout: options.timeoutMs,
            maxBuffer: options.maxBufferBytes,
            windowsHide: true
          },
          (error, stdout, stderr) => {
            const outBuf = Buffer.isBuffer(stdout)
              ? stdout
              : Buffer.from(stdout ? String(stdout) : '', 'utf8')
            const errStr = Buffer.isBuffer(stderr)
              ? stderr.toString('utf8')
              : stderr
                ? String(stderr)
                : ''
            if (!error) {
              resolve({ stdout: outBuf, stderr: errStr, exitCode: 0 })
              return
            }
            const errObj = error as NodeJS.ErrnoException & {
              code?: string | number
              killed?: boolean
              signal?: string
            }
            const enoent = errObj.code === 'ENOENT'
            const timedOut = Boolean(errObj.killed && errObj.signal)
            const exitCode = typeof errObj.code === 'number' ? errObj.code : 1
            resolve({
              stdout: outBuf,
              stderr: errStr || errObj.message,
              exitCode,
              enoent,
              timedOut
            })
          }
        )
      })
    },
    async spawnDetached(command, args) {
      const child = nodeSpawn(command, [...args], {
        shell: false,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      child.unref()
    }
  }
}

function parseSimctlDevicesJson(raw: string, hostId: string): SimulatorDeviceInfo[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const devicesMap = (parsed as Record<string, unknown>).devices
  if (!devicesMap || typeof devicesMap !== 'object') return []

  const results: SimulatorDeviceInfo[] = []
  for (const [runtimeKey, list] of Object.entries(devicesMap as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue
    const runtimeLabel = runtimeKey
      .replace(/^com\.apple\.CoreSimulator\.SimRuntime\./i, '')
      .replace(/-/g, '.')
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (rec.isAvailable === false) continue
      const udid = typeof rec.udid === 'string' ? rec.udid.trim() : ''
      const name = typeof rec.name === 'string' ? rec.name.trim() : ''
      if (!udid || !name || !isSafeDeviceIdentifier(udid)) continue
      const rawState = typeof rec.state === 'string' ? rec.state.toLowerCase() : ''
      const state: SimulatorDeviceInfo['state'] =
        rawState === 'booted' ? 'booted' : rawState === 'shutdown' ? 'shutdown' : 'unknown'
      results.push({
        deviceId: udid,
        hostId,
        platform: 'ios',
        name,
        state,
        runtime: runtimeLabel,
        isVirtual: true
      })
    }
  }
  return results
}

function parseAdbDevicesOutput(raw: string, hostId: string): SimulatorDeviceInfo[] {
  const lines = raw.split(/\r?\n/)
  const devices: SimulatorDeviceInfo[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('List of devices') || trimmed.startsWith('*')) {
      continue
    }
    const parts = trimmed.split(/\s+/)
    const serial = parts[0] ?? ''
    const rawState = parts[1] ?? ''
    if (!serial || !rawState || !isSafeDeviceIdentifier(serial)) continue

    const modelToken = parts.find((p) => p.startsWith('model:'))
    const deviceToken = parts.find((p) => p.startsWith('device:'))
    const name =
      (modelToken ? modelToken.slice('model:'.length).replace(/_/g, ' ') : '') ||
      (deviceToken ? deviceToken.slice('device:'.length) : '') ||
      serial

    const state: SimulatorDeviceInfo['state'] =
      rawState === 'device'
        ? 'booted'
        : rawState === 'offline' || rawState === 'unauthorized'
          ? 'offline'
          : 'unknown'

    devices.push({
      deviceId: serial,
      hostId,
      platform: 'android',
      name,
      state,
      isVirtual: serial.startsWith('emulator-'),
      runtime: 'Android'
    })
  }

  return devices
}

function parseAndroidAvdListOutput(
  raw: string,
  hostId: string,
  existingIds: Set<string>
): SimulatorDeviceInfo[] {
  const lines = raw.split(/\r?\n/)
  const devices: SimulatorDeviceInfo[] = []
  for (const line of lines) {
    const avdName = line.trim()
    if (!avdName || avdName.startsWith('INFO') || avdName.startsWith('WARNING')) continue
    const deviceId = `avd:${avdName}`
    if (!isSafeDeviceIdentifier(avdName) || existingIds.has(deviceId)) continue
    devices.push({
      deviceId,
      hostId,
      platform: 'android',
      name: avdName,
      state: 'shutdown',
      isVirtual: true,
      runtime: 'Android AVD'
    })
  }
  return devices
}

export function formatAgentDeviceCli(
  platform: DevicePlatform,
  deviceId: string,
  hostId: string
): string {
  const idFlag = platform === 'ios' ? '--udid' : '--serial'
  return `agent-device --host ${hostId} --platform ${platform} ${idFlag} ${deviceId}`
}

export class DeviceSimulatorManager {
  private readonly hostId: string
  private readonly hostPlatform: NodeJS.Platform
  private readonly runner: DeviceCommandRunner
  private readonly screenshotDir: string
  private readonly now: () => number
  private readonly threadOpenDevices = new Map<string, Map<string, OpenDeviceRecord>>()

  constructor(options: DeviceSimulatorManagerOptions = {}) {
    this.hostId = options.hostId ?? DEVICE_DEFAULT_HOST_ID
    this.hostPlatform = options.hostPlatform ?? process.platform
    this.runner = options.runner ?? createNodeDeviceCommandRunner()
    this.screenshotDir = options.screenshotDir ?? join(tmpdir(), 'tuff-device-screenshots')
    this.now = options.now ?? (() => Date.now())
  }

  private getThreadDeviceMap(threadId: string): Map<string, OpenDeviceRecord> {
    let map = this.threadOpenDevices.get(threadId)
    if (!map) {
      map = new Map<string, OpenDeviceRecord>()
      this.threadOpenDevices.set(threadId, map)
    }
    return map
  }

  private deviceKey(hostId: string, deviceId: string): string {
    return `${hostId}:${deviceId}`
  }

  private async probeIosDevices(): Promise<{
    capability: DevicePlatformCapability
    devices: SimulatorDeviceInfo[]
  }> {
    if (this.hostPlatform !== 'darwin') {
      return {
        capability: {
          status: 'unsupported',
          reason: `iOS Simulator requires macOS (current host platform: ${this.hostPlatform}).`
        },
        devices: []
      }
    }

    const res = await this.runner.execFile(
      'xcrun',
      ['simctl', 'list', '-j', 'devices', 'available'],
      { timeoutMs: DEVICE_COMMAND_TIMEOUT_MS, maxBufferBytes: 4 * 1024 * 1024 }
    )

    if (res.enoent) {
      return {
        capability: {
          status: 'unavailable',
          reason: 'xcrun binary not found; install Xcode Command Line Tools.'
        },
        devices: []
      }
    }
    if (res.timedOut) {
      return {
        capability: {
          status: 'unavailable',
          reason: 'xcrun simctl timed out while listing iOS Simulators.'
        },
        devices: []
      }
    }
    if (res.exitCode !== 0) {
      return {
        capability: {
          status: 'unavailable',
          reason: res.stderr.trim() || `xcrun simctl exited with code ${res.exitCode}.`
        },
        devices: []
      }
    }

    const devices = parseSimctlDevicesJson(res.stdout.toString('utf8'), this.hostId)
    return {
      capability: { status: 'available' },
      devices
    }
  }

  private async probeAndroidDevices(): Promise<{
    capability: DevicePlatformCapability
    devices: SimulatorDeviceInfo[]
  }> {
    const [adbRes, avdRes] = await Promise.all([
      this.runner.execFile('adb', ['devices', '-l'], {
        timeoutMs: DEVICE_COMMAND_TIMEOUT_MS,
        maxBufferBytes: 1024 * 1024
      }),
      this.runner.execFile('emulator', ['-list-avds'], {
        timeoutMs: DEVICE_COMMAND_TIMEOUT_MS,
        maxBufferBytes: 1024 * 1024
      })
    ])

    const adbAvailable = !adbRes.enoent && !adbRes.timedOut && adbRes.exitCode === 0
    const avdAvailable = !avdRes.enoent && !avdRes.timedOut && avdRes.exitCode === 0

    if (!adbAvailable && !avdAvailable) {
      const reasons: string[] = []
      if (adbRes.enoent) reasons.push('adb not found')
      else if (adbRes.timedOut) reasons.push('adb timed out')
      else if (adbRes.exitCode !== 0)
        reasons.push(`adb failed: ${adbRes.stderr.trim() || adbRes.exitCode}`)

      if (avdRes.enoent) reasons.push('emulator binary not found')
      else if (avdRes.timedOut) reasons.push('emulator -list-avds timed out')
      else if (avdRes.exitCode !== 0) {
        reasons.push(`emulator failed: ${avdRes.stderr.trim() || avdRes.exitCode}`)
      }

      return {
        capability: {
          status: 'unavailable',
          reason: reasons.join('; ') || 'Android SDK tools (adb/emulator) are unavailable.'
        },
        devices: []
      }
    }

    const devices: SimulatorDeviceInfo[] = []
    const existingIds = new Set<string>()
    if (adbAvailable) {
      for (const dev of parseAdbDevicesOutput(adbRes.stdout.toString('utf8'), this.hostId)) {
        devices.push(dev)
        existingIds.add(dev.deviceId)
      }
    }
    if (avdAvailable) {
      for (const avd of parseAndroidAvdListOutput(
        avdRes.stdout.toString('utf8'),
        this.hostId,
        existingIds
      )) {
        devices.push(avd)
      }
    }

    return {
      capability: {
        status: 'available',
        ...(!adbAvailable
          ? { reason: 'emulator AVDs available; adb not found for live device attachment.' }
          : !avdAvailable
            ? { reason: 'adb available; Android emulator binary not found in PATH.' }
            : {})
      },
      devices
    }
  }

  async listDevices(request: DeviceListRequest): Promise<DeviceListResult> {
    if (request.hostId && request.hostId !== this.hostId) {
      return {
        ok: true,
        hosts: [],
        openDevices: []
      }
    }

    const [ios, android] = await Promise.all([this.probeIosDevices(), this.probeAndroidDevices()])

    const openMap = this.threadOpenDevices.get(request.threadId)
    const openKeys = new Set(openMap ? openMap.keys() : [])
    const allDevices = [...ios.devices, ...android.devices].map((dev) => ({
      ...dev,
      openInThread: openKeys.has(this.deviceKey(dev.hostId, dev.deviceId))
    }))

    return {
      ok: true,
      hosts: [
        {
          hostId: this.hostId,
          platform: this.hostPlatform,
          capabilities: {
            ios: ios.capability,
            android: android.capability
          },
          devices: allDevices
        }
      ],
      openDevices: openMap ? Array.from(openMap.values()) : []
    }
  }

  async openDevice(request: DeviceOpenRequest): Promise<DeviceOpenResult> {
    const targetHost = request.hostId ?? this.hostId
    if (targetHost !== this.hostId) {
      return {
        ok: false,
        errorCode: 'DEVICE_HOST_NOT_FOUND',
        error: `DEVICE_HOST_NOT_FOUND: unknown device host "${targetHost}".`
      }
    }

    if (request.deviceId !== undefined && !isSafeDeviceIdentifier(request.deviceId)) {
      return {
        ok: false,
        errorCode: 'DEVICE_INVALID_ID',
        error: 'DEVICE_INVALID_ID: deviceId contains forbidden characters.'
      }
    }

    const listed = await this.listDevices({ threadId: request.threadId, hostId: targetHost })
    const host = listed.hosts[0]
    if (!host) {
      return {
        ok: false,
        errorCode: 'DEVICE_HOST_UNAVAILABLE',
        error: 'DEVICE_HOST_UNAVAILABLE: local device host is unavailable.'
      }
    }

    let selected: SimulatorDeviceInfo | undefined
    if (request.deviceId) {
      selected = host.devices.find(
        (d) =>
          d.deviceId === request.deviceId && (!request.platform || d.platform === request.platform)
      )
      if (!selected) {
        return {
          ok: false,
          errorCode: 'DEVICE_NOT_FOUND',
          error: `DEVICE_NOT_FOUND: device "${request.deviceId}" was not found on host "${targetHost}".`
        }
      }
    } else {
      const hasIos = host.devices.some((d) => d.platform === 'ios')
      const hasAndroid = host.devices.some((d) => d.platform === 'android')
      if (!request.platform && hasIos && hasAndroid) {
        return {
          ok: false,
          errorCode: 'DEVICE_PLATFORM_REQUIRED',
          error:
            'DEVICE_PLATFORM_REQUIRED: both iOS and Android devices are available; specify platform ("ios" | "android") or deviceId.'
        }
      }
      const candidates = request.platform
        ? host.devices.filter((d) => d.platform === request.platform)
        : host.devices
      // Prefer an already-booted simulator/emulator over a cold one
      selected = candidates.find((d) => d.state === 'booted') ?? candidates[0]
      if (!selected) {
        const capReason =
          request.platform === 'ios'
            ? host.capabilities.ios.reason
            : request.platform === 'android'
              ? host.capabilities.android.reason
              : [host.capabilities.ios.reason, host.capabilities.android.reason]
                  .filter(Boolean)
                  .join(' ')
        return {
          ok: false,
          errorCode: 'DEVICE_UNAVAILABLE',
          error: `DEVICE_UNAVAILABLE: no matching simulator or emulator found.${capReason ? ` (${capReason})` : ''}`
        }
      }
    }

    let bootedNow = false
    if (selected.state !== 'booted') {
      if (selected.platform === 'ios') {
        const bootRes = await this.runner.execFile('xcrun', ['simctl', 'boot', selected.deviceId], {
          timeoutMs: DEVICE_BOOT_TIMEOUT_MS,
          maxBufferBytes: 512 * 1024
        })
        const alreadyBooted =
          bootRes.exitCode !== 0 && /current state:\s*booted/i.test(bootRes.stderr)
        if (bootRes.exitCode !== 0 && !alreadyBooted) {
          return {
            ok: false,
            errorCode: 'DEVICE_BOOT_FAILED',
            error: `DEVICE_BOOT_FAILED: ${bootRes.stderr.trim() || `xcrun simctl boot exited ${bootRes.exitCode}`}`
          }
        }
        bootedNow = !alreadyBooted
      } else if (selected.deviceId.startsWith('avd:')) {
        const avdName = selected.deviceId.slice('avd:'.length)
        if (!isSafeDeviceIdentifier(avdName)) {
          return {
            ok: false,
            errorCode: 'DEVICE_INVALID_ID',
            error: 'DEVICE_INVALID_ID: invalid AVD name.'
          }
        }
        if (this.runner.spawnDetached) {
          await this.runner.spawnDetached('emulator', ['-avd', avdName, '-no-snapshot-load'])
          bootedNow = true
        } else {
          const bootRes = await this.runner.execFile(
            'emulator',
            ['-avd', avdName, '-no-snapshot-load'],
            { timeoutMs: DEVICE_BOOT_TIMEOUT_MS, maxBufferBytes: 512 * 1024 }
          )
          if (bootRes.exitCode !== 0 && !bootRes.timedOut) {
            return {
              ok: false,
              errorCode: 'DEVICE_BOOT_FAILED',
              error: `DEVICE_BOOT_FAILED: ${bootRes.stderr.trim() || `emulator exited ${bootRes.exitCode}`}`
            }
          }
          bootedNow = true
        }
      }
    }

    const agentDeviceCli = formatAgentDeviceCli(selected.platform, selected.deviceId, targetHost)
    const record: OpenDeviceRecord = {
      threadId: request.threadId,
      hostId: targetHost,
      deviceId: selected.deviceId,
      platform: selected.platform,
      name: selected.name,
      openedAt: this.now(),
      agentDeviceCli
    }

    this.getThreadDeviceMap(request.threadId).set(
      this.deviceKey(targetHost, selected.deviceId),
      record
    )

    return {
      ok: true,
      hostId: targetHost,
      deviceId: selected.deviceId,
      platform: selected.platform,
      name: selected.name,
      state: 'booted',
      booted: bootedNow,
      agentDeviceCli
    }
  }

  private resolveOpenDevice(
    threadId: string,
    deviceId?: string,
    hostId?: string
  ): { ok: true; record: OpenDeviceRecord } | { ok: false; errorCode: string; error: string } {
    const openMap = this.threadOpenDevices.get(threadId)
    const openList = openMap ? Array.from(openMap.values()) : []
    const filtered = openList.filter(
      (entry) => (!hostId || entry.hostId === hostId) && (!deviceId || entry.deviceId === deviceId)
    )

    if (filtered.length === 0) {
      return {
        ok: false,
        errorCode: 'DEVICE_NOT_OPEN',
        error: deviceId
          ? `DEVICE_NOT_OPEN: device "${deviceId}" is not open in this thread's Device panel.`
          : "DEVICE_NOT_OPEN: no device is open in this thread's Device panel. Call device_open first."
      }
    }
    if (filtered.length > 1) {
      return {
        ok: false,
        errorCode: 'DEVICE_AMBIGUOUS',
        error:
          'DEVICE_AMBIGUOUS: multiple devices are open in this thread; specify deviceId and hostId.'
      }
    }

    return { ok: true, record: filtered[0]! }
  }

  async screenshotDevice(request: DeviceScreenshotRequest): Promise<DeviceScreenshotResult> {
    const resolved = this.resolveOpenDevice(request.threadId, request.deviceId, request.hostId)
    if (!resolved.ok) {
      return { ok: false, errorCode: resolved.errorCode, error: resolved.error }
    }

    const { record } = resolved
    let res: DeviceCommandResult

    if (record.platform === 'ios') {
      res = await this.runner.execFile(
        'xcrun',
        ['simctl', 'io', record.deviceId, 'screenshot', '--type=png', '-'],
        {
          timeoutMs: DEVICE_COMMAND_TIMEOUT_MS,
          maxBufferBytes: DEVICE_SCREENSHOT_MAX_BYTES
        }
      )
    } else {
      const serial = record.deviceId.startsWith('avd:') ? '' : record.deviceId
      const adbArgs = serial
        ? ['-s', serial, 'exec-out', 'screencap', '-p']
        : ['exec-out', 'screencap', '-p']
      res = await this.runner.execFile('adb', adbArgs, {
        timeoutMs: DEVICE_COMMAND_TIMEOUT_MS,
        maxBufferBytes: DEVICE_SCREENSHOT_MAX_BYTES
      })
    }

    if (res.enoent || res.timedOut || res.exitCode !== 0) {
      return {
        ok: false,
        hostId: record.hostId,
        deviceId: record.deviceId,
        platform: record.platform,
        errorCode: res.timedOut ? 'DEVICE_SCREENSHOT_TIMEOUT' : 'DEVICE_SCREENSHOT_FAILED',
        error: `DEVICE_SCREENSHOT_FAILED: ${res.stderr.trim() || `exit code ${res.exitCode}`}`
      }
    }

    const pngBuffer = res.stdout
    if (detectRasterImageMime(pngBuffer) !== 'image/png') {
      return {
        ok: false,
        hostId: record.hostId,
        deviceId: record.deviceId,
        platform: record.platform,
        errorCode: 'DEVICE_SCREENSHOT_INVALID_PNG',
        error: 'DEVICE_SCREENSHOT_INVALID_PNG: device did not return a valid PNG image.'
      }
    }

    const { width, height } = readPngDimensions(pngBuffer)
    let screenshotPath: string | undefined
    if (request.save) {
      await mkdir(this.screenshotDir, { recursive: true })
      const safeId = record.deviceId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)
      const finalPath = join(
        this.screenshotDir,
        `device-${safeId}-${this.now()}-${randomBytes(3).toString('hex')}.png`
      )
      const tempPath = `${finalPath}.tmp`
      await writeFile(tempPath, pngBuffer)
      await rename(tempPath, finalPath)
      screenshotPath = finalPath
    }

    return {
      ok: true,
      hostId: record.hostId,
      deviceId: record.deviceId,
      platform: record.platform,
      pngBuffer,
      pngDataUrl: `data:image/png;base64,${pngBuffer.toString('base64')}`,
      ...(screenshotPath ? { screenshotPath } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      byteSize: pngBuffer.byteLength
    }
  }

  async closeDevice(request: DeviceCloseRequest): Promise<DeviceCloseResult> {
    const resolved = this.resolveOpenDevice(request.threadId, request.deviceId, request.hostId)
    if (!resolved.ok) {
      return {
        ok: false,
        closed: false,
        shutdownExecuted: false,
        errorCode: resolved.errorCode,
        error: resolved.error
      }
    }

    const { record } = resolved
    const map = this.threadOpenDevices.get(request.threadId)
    map?.delete(this.deviceKey(record.hostId, record.deviceId))
    if (map && map.size === 0) {
      this.threadOpenDevices.delete(request.threadId)
    }

    let shutdownExecuted = false
    if (request.shutdown === true) {
      if (record.platform === 'ios') {
        const res = await this.runner.execFile('xcrun', ['simctl', 'shutdown', record.deviceId], {
          timeoutMs: DEVICE_COMMAND_TIMEOUT_MS,
          maxBufferBytes: 256 * 1024
        })
        const alreadyShutdown = res.exitCode !== 0 && /current state:\s*shutdown/i.test(res.stderr)
        if (res.exitCode !== 0 && !alreadyShutdown) {
          return {
            ok: false,
            closed: true,
            shutdownExecuted: false,
            hostId: record.hostId,
            deviceId: record.deviceId,
            platform: record.platform,
            errorCode: 'DEVICE_SHUTDOWN_FAILED',
            error: `DEVICE_SHUTDOWN_FAILED: ${res.stderr.trim() || `exit code ${res.exitCode}`}`
          }
        }
        shutdownExecuted = true
      } else {
        const serial = record.deviceId.startsWith('avd:') ? '' : record.deviceId
        const args = serial ? ['-s', serial, 'emu', 'kill'] : ['emu', 'kill']
        const res = await this.runner.execFile('adb', args, {
          timeoutMs: DEVICE_COMMAND_TIMEOUT_MS,
          maxBufferBytes: 256 * 1024
        })
        if (res.exitCode !== 0) {
          return {
            ok: false,
            closed: true,
            shutdownExecuted: false,
            hostId: record.hostId,
            deviceId: record.deviceId,
            platform: record.platform,
            errorCode: 'DEVICE_SHUTDOWN_FAILED',
            error: `DEVICE_SHUTDOWN_FAILED: ${res.stderr.trim() || `exit code ${res.exitCode}`}`
          }
        }
        shutdownExecuted = true
      }
    }

    return {
      ok: true,
      closed: true,
      shutdownExecuted,
      hostId: record.hostId,
      deviceId: record.deviceId,
      platform: record.platform
    }
  }

  getOpenDevices(threadId: string): OpenDeviceRecord[] {
    const map = this.threadOpenDevices.get(threadId)
    return map ? Array.from(map.values()) : []
  }

  closeThreadDevices(threadId: string): number {
    const map = this.threadOpenDevices.get(threadId)
    if (!map) return 0
    const count = map.size
    this.threadOpenDevices.delete(threadId)
    return count
  }

  dispose(): void {
    this.threadOpenDevices.clear()
  }
}
