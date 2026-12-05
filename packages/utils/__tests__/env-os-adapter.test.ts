import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OS_ADAPTER_UNSUPPORTED_REASON_CODE,
  osAdapterDegraded,
  osAdapterUnsupported,
  withOSAdapterResult,
  type OSAdapterResult,
  type OSAdapterStatus
} from '../electron'

async function loadAdapter(platform: NodeJS.Platform) {
  vi.resetModules()
  vi.doMock('node:process', () => ({ default: { platform }, platform }))
  return await import('../electron/env-tool')
}

afterEach(() => {
  vi.doUnmock('node:process')
  vi.resetModules()
})

describe('withOSAdapter', () => {
  it.each([
    { platform: 'win32' as const, expected: 'Windows result' },
    { platform: 'darwin' as const, expected: 'macOS result' },
    { platform: 'linux' as const, expected: 'Linux result' }
  ])('dispatches the prepared payload to the $platform implementation', async ({ platform, expected }) => {
    const { withOSAdapter } = await loadAdapter(platform)
    const calls: string[] = []

    const result = withOSAdapter({
      onBeforeExecute: () => {
        calls.push('prepare')
        return 'prepared payload'
      },
      win32: (payload) => {
        calls.push(`win32:${payload}`)
        return 'Windows result'
      },
      darwin: (payload) => {
        calls.push(`darwin:${payload}`)
        return 'macOS result'
      },
      linux: (payload) => {
        calls.push(`linux:${payload}`)
        return 'Linux result'
      }
    })

    expect(result).toBe(expected)
    expect(calls).toEqual(['prepare', `${platform}:prepared payload`])
  })

  it('returns no result when the current OS has no adapter while preserving preparation lifecycle', async () => {
    const { withOSAdapter } = await loadAdapter('freebsd' as NodeJS.Platform)
    const calls: string[] = []

    const result = withOSAdapter({
      onBeforeExecute: () => {
        calls.push('prepare')
        return 'prepared payload'
      },
      win32: () => {
        calls.push('win32')
        return 'should not run'
      }
    })

    expect(result).toBeUndefined()
    expect(calls).toEqual(['prepare'])
  })
})

describe('withOSAdapterResult', () => {
  it.each([
    { platform: 'darwin' as const, expected: 'macOS:prepared' },
    { platform: 'win32' as const, expected: 'win32:prepared' },
    { platform: 'linux' as const, expected: 'linux:prepared' }
  ])('returns supported discriminated result for $platform using pure platform override', ({ platform, expected }) => {
    const calls: string[] = []

    const result: OSAdapterResult<string> = withOSAdapterResult({
      platform,
      onBeforeExecute: () => {
        calls.push('prepare')
        return 'prepared'
      },
      darwin: (payload) => {
        calls.push(`darwin:${payload}`)
        return `macOS:${payload}`
      },
      win32: (payload) => {
        calls.push(`win32:${payload}`)
        return `win32:${payload}`
      },
      linux: (payload) => {
        calls.push(`linux:${payload}`)
        return `linux:${payload}`
      }
    })

    const status: OSAdapterStatus = result.status
    expect(status).toBe('supported')
    expect(result).toEqual({
      status: 'supported',
      platform,
      value: expected
    })
    expect(calls).toEqual(['prepare', `${platform}:prepared`])
  })

  it.each([0, false, '', null])('preserves falsy supported return value %s', (falsyValue) => {
    const result = withOSAdapterResult<void, typeof falsyValue>({
      platform: 'darwin',
      darwin: () => falsyValue
    })

    expect(result).toEqual({
      status: 'supported',
      platform: 'darwin',
      value: falsyValue
    })
  })

  it('does not misclassify domain objects whose own status property has no reasonCode', () => {
    const domainPayload = {
      status: 'unsupported',
      canRequest: false,
      message: 'domain-level status'
    }

    const result = withOSAdapterResult({
      platform: 'linux',
      linux: () => domainPayload
    })

    expect(result).toEqual({
      status: 'supported',
      platform: 'linux',
      value: domainPayload
    })
  })

  it('returns degraded result with reasonCode, optional value, and optional recovery', () => {
    const helperDegraded = withOSAdapterResult<void, { mode: string }>({
      platform: 'darwin',
      darwin: () =>
        osAdapterDegraded('DEV_BUILD_UNVERIFIABLE', {
          value: { mode: 'fallback' },
          recovery: 'Check System Settings manually.'
        })
    })

    expect(helperDegraded).toEqual({
      status: 'degraded',
      platform: 'darwin',
      value: { mode: 'fallback' },
      reasonCode: 'DEV_BUILD_UNVERIFIABLE',
      recovery: 'Check System Settings manually.'
    })

    const plainDegraded = withOSAdapterResult<void, string>({
      platform: 'linux',
      linux: () => ({
        status: 'degraded',
        reasonCode: 'LINUX_SETTINGS_LAUNCHER_PARTIAL'
      })
    })

    expect(plainDegraded).toEqual({
      status: 'degraded',
      platform: 'linux',
      reasonCode: 'LINUX_SETTINGS_LAUNCHER_PARTIAL'
    })
  })

  it('fails closed with unsupported and stable reasonCode when no handler exists', () => {
    const missingForWin32 = withOSAdapterResult<void, string>({
      platform: 'win32',
      darwin: () => 'only-mac'
    })

    expect(missingForWin32).toEqual({
      status: 'unsupported',
      platform: 'win32',
      reasonCode: OS_ADAPTER_UNSUPPORTED_REASON_CODE
    })

    const customUnsupported = withOSAdapterResult<void, string>({
      platform: 'freebsd' as NodeJS.Platform,
      darwin: () => 'mac',
      unsupportedReasonCode: 'ACCESSIBILITY_MACOS_ONLY',
      unsupportedRecovery: 'Accessibility check only applies on macOS.'
    })

    expect(customUnsupported).toEqual({
      status: 'unsupported',
      platform: 'freebsd',
      reasonCode: 'ACCESSIBILITY_MACOS_ONLY',
      recovery: 'Accessibility check only applies on macOS.'
    })

    const prototypeKey = withOSAdapterResult<void, string>({
      platform: 'toString' as NodeJS.Platform,
      darwin: () => 'mac'
    })

    expect(prototypeKey).toEqual({
      status: 'unsupported',
      platform: 'toString',
      reasonCode: OS_ADAPTER_UNSUPPORTED_REASON_CODE
    })
  })

  it('supports handler-returned osAdapterUnsupported with explicit reasonCode and recovery', () => {
    const result = withOSAdapterResult<void, string>({
      platform: 'win32',
      win32: () =>
        osAdapterUnsupported(
          'WINDOWS_NOTIFICATIONS_UNVERIFIABLE',
          'Open Windows Settings > Notifications to confirm.'
        )
    })

    expect(result).toEqual({
      status: 'unsupported',
      platform: 'win32',
      reasonCode: 'WINDOWS_NOTIFICATIONS_UNVERIFIABLE',
      recovery: 'Open Windows Settings > Notifications to confirm.'
    })
  })
})
