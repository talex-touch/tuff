// @vitest-environment jsdom

import type { BrowserProtectionState } from '@talex-touch/utils/transport/sdk/domains/browser'
import { BrowserEvents } from '@talex-touch/utils/transport/sdk/domains/browser'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'

let pushListener: ((state: BrowserProtectionState) => void) | null = null
const unsubscribeSpy = vi.fn(() => {
  pushListener = null
})
const sendSpy = vi.fn()
const onSpy = vi.fn((event: unknown, listener: (state: BrowserProtectionState) => void) => {
  if (event === BrowserEvents.protectionChanged) pushListener = listener
  return unsubscribeSpy
})

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: sendSpy,
    on: onSpy
  })
}))

import {
  isHostInProtectionList,
  resetBrowserProtectionForTests,
  useBrowserProtection
} from './useBrowserProtection'

function makeProtectionState(
  revision: number,
  overrides: Partial<BrowserProtectionState> = {}
): BrowserProtectionState {
  return {
    revision,
    adblock: {
      enabled: true,
      disabledHosts: [],
      customRules: [],
      ruleCount: 100,
      blockedByTab: {},
      totalBlocked: 0,
      ...(overrides.adblock ?? {})
    },
    darkMode: {
      mode: 'auto',
      excludedHosts: [],
      hostDark: true,
      ...(overrides.darkMode ?? {})
    }
  }
}

describe('useBrowserProtection', () => {
  beforeEach(() => {
    resetBrowserProtectionForTests()
    pushListener = null
    sendSpy.mockReset()
    onSpy.mockClear()
    unsubscribeSpy.mockClear()
  })

  afterEach(() => {
    resetBrowserProtectionForTests()
  })

  it('orders state strictly by revision, applies live pushes, and tears down after the last consumer unmounts', async () => {
    let resolveInitial!: (value: BrowserProtectionState) => void
    sendSpy.mockImplementation((event: unknown) => {
      if (event === BrowserEvents.getProtectionState) {
        return new Promise<BrowserProtectionState>((resolve) => {
          resolveInitial = resolve
        })
      }
      if (event === BrowserEvents.setAdblockEnabled) {
        return Promise.resolve(
          makeProtectionState(4, {
            adblock: {
              enabled: false,
              disabledHosts: [],
              customRules: [],
              ruleCount: 100,
              blockedByTab: {},
              totalBlocked: 3
            }
          })
        )
      }
      return Promise.resolve(makeProtectionState(1))
    })

    const Probe = defineComponent({
      setup() {
        return useBrowserProtection()
      },
      template: '<div />'
    })

    const first = mount(Probe)
    const second = mount(Probe)

    expect(onSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy).toHaveBeenCalledTimes(1)

    // Newer push arrives before initial getProtectionState resolves.
    pushListener?.(
      makeProtectionState(3, {
        adblock: {
          enabled: true,
          disabledHosts: [],
          customRules: [],
          ruleCount: 100,
          blockedByTab: { 'tab-1': 5 },
          totalBlocked: 5
        }
      })
    )
    expect(first.vm.state?.revision).toBe(3)
    expect(first.vm.state?.adblock.blockedByTab['tab-1']).toBe(5)

    // Stale initial response (revision 1) must be ignored.
    resolveInitial(makeProtectionState(1))
    await flushPromises()
    expect(first.vm.state?.revision).toBe(3)

    // Mutation updates shared state across consumers.
    await expect(first.vm.setAdblockEnabled(false)).resolves.toBe(true)
    expect(second.vm.state?.adblock.enabled).toBe(false)
    expect(second.vm.state?.revision).toBe(4)

    // Unmounting first consumer keeps subscription alive; unmounting second cleans up.
    first.unmount()
    expect(unsubscribeSpy).not.toHaveBeenCalled()
    second.unmount()
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1)
  })

  it('matches exact hosts and subdomains cleanly via isHostInProtectionList', () => {
    expect(isHostInProtectionList('sub.example.com', ['example.com'])).toBe(true)
    expect(isHostInProtectionList('EXAMPLE.COM.', ['example.com'])).toBe(true)
    expect(isHostInProtectionList('notexample.com', ['example.com'])).toBe(false)
    expect(isHostInProtectionList('', ['example.com'])).toBe(false)
  })
})
