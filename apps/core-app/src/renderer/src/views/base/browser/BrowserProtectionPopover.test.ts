// @vitest-environment jsdom

import type { BrowserProtectionState } from '@talex-touch/utils/transport/sdk/domains/browser'
import { BrowserEvents } from '@talex-touch/utils/transport/sdk/domains/browser'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

enableAutoUnmount(afterEach)

let protectionState: BrowserProtectionState
const listeners = new Set<(state: BrowserProtectionState) => void>()

function emitProtectionPush(next: BrowserProtectionState) {
  protectionState = structuredClone(next)
  for (const listener of listeners) listener(structuredClone(next))
}

const sendMock = vi.fn(async (event: unknown, payload?: Record<string, unknown>) => {
  if (event === BrowserEvents.getProtectionState) {
    return structuredClone(protectionState)
  }
  if (event === BrowserEvents.setAdblockEnabled) {
    protectionState = {
      ...protectionState,
      revision: protectionState.revision + 1,
      adblock: { ...protectionState.adblock, enabled: Boolean(payload?.enabled) }
    }
    return structuredClone(protectionState)
  }
  if (event === BrowserEvents.toggleAdblockHost) {
    const host = String(payload?.host ?? '')
    const disabled = Boolean(payload?.disabled)
    const nextHosts = disabled
      ? Array.from(new Set([...protectionState.adblock.disabledHosts, host]))
      : protectionState.adblock.disabledHosts.filter((entry) => entry !== host)
    protectionState = {
      ...protectionState,
      revision: protectionState.revision + 1,
      adblock: { ...protectionState.adblock, disabledHosts: nextHosts }
    }
    return structuredClone(protectionState)
  }
  if (event === BrowserEvents.setDarkMode) {
    protectionState = {
      ...protectionState,
      revision: protectionState.revision + 1,
      darkMode: {
        ...protectionState.darkMode,
        mode: payload?.mode as BrowserProtectionState['darkMode']['mode']
      }
    }
    return structuredClone(protectionState)
  }
  if (event === BrowserEvents.toggleDarkModeHost) {
    const host = String(payload?.host ?? '')
    const excluded = Boolean(payload?.excluded)
    const nextHosts = excluded
      ? Array.from(new Set([...protectionState.darkMode.excludedHosts, host]))
      : protectionState.darkMode.excludedHosts.filter((entry) => entry !== host)
    protectionState = {
      ...protectionState,
      revision: protectionState.revision + 1,
      darkMode: { ...protectionState.darkMode, excludedHosts: nextHosts }
    }
    return structuredClone(protectionState)
  }
  return structuredClone(protectionState)
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: sendMock,
    on: vi.fn((event: unknown, listener: (state: BrowserProtectionState) => void) => {
      if (event === BrowserEvents.protectionChanged) listeners.add(listener)
      return () => {
        if (event === BrowserEvents.protectionChanged) listeners.delete(listener)
      }
    })
  })
}))

vi.mock('@talex-touch/tuffex/popover', () => ({
  TxPopover: {
    name: 'TxPopover',
    props: ['modelValue', 'disabled'],
    emits: ['update:modelValue'],
    template: '<div><slot name="reference" /><div v-if="modelValue"><slot /></div></div>'
  }
}))

vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    name: 'TxButton',
    emits: ['click'],
    template: '<button type="button" @click="$emit(\'click\', $event)"><slot /></button>'
  }
}))

vi.mock('@talex-touch/tuffex/switch', () => ({
  TxSwitch: {
    name: 'TxSwitch',
    props: ['modelValue', 'disabled', 'ariaLabel'],
    emits: ['update:modelValue'],
    template:
      '<button type="button" role="switch" :aria-checked="String(Boolean(modelValue))" :aria-label="ariaLabel" :disabled="disabled" @click="$emit(\'update:modelValue\', !modelValue)" />'
  }
}))

import { resetBrowserProtectionForTests } from '~/modules/browser-workspace/useBrowserProtection'
import BrowserProtectionPopover from './BrowserProtectionPopover.vue'

describe('BrowserProtectionPopover', () => {
  beforeEach(() => {
    resetBrowserProtectionForTests()
    listeners.clear()
    sendMock.mockClear()
    protectionState = {
      revision: 1,
      adblock: {
        enabled: true,
        disabledHosts: [],
        customRules: [],
        ruleCount: 112,
        blockedByTab: { 'tab-1': 7 },
        totalBlocked: 19
      },
      darkMode: {
        mode: 'auto',
        excludedHosts: [],
        hostDark: true
      }
    }
  })

  afterEach(() => {
    resetBrowserProtectionForTests()
  })

  it('displays live per-tab blocked counts, suspends overlay synchronously, and updates adblock & dark mode controls', async () => {
    const wrapper = mount(BrowserProtectionPopover, {
      props: {
        active: true,
        tabId: 'tab-1',
        currentHost: 'news.example.com'
      }
    })
    await flushPromises()

    // Shows live per-tab blocked count badge.
    expect(wrapper.get('[data-testid="browser-protection-badge"]').text()).toBe('7')

    // Caps badge display at 99+ when a live push arrives.
    emitProtectionPush({
      ...protectionState,
      revision: 2,
      adblock: {
        ...protectionState.adblock,
        blockedByTab: { 'tab-1': 125 },
        totalBlocked: 140
      }
    })
    await nextTick()
    expect(wrapper.get('[data-testid="browser-protection-badge"]').text()).toBe('99+')

    // Opening popover emits overlay-change(true) synchronously.
    await wrapper.get('[data-testid="browser-protection-trigger"]').trigger('click')
    expect(wrapper.emitted('overlay-change')?.at(-1)).toEqual([true])
    expect(wrapper.find('[data-testid="browser-protection-panel"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="browser-protection-host"]').text()).toBe('news.example.com')

    // Per-site adblock toggle pauses protection on news.example.com.
    await wrapper.get('[data-testid="browser-adblock-site-switch"]').trigger('click')
    await flushPromises()
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.toggleAdblockHost, {
      host: 'news.example.com',
      disabled: true
    })
    expect(
      wrapper.get('[data-testid="browser-adblock-site-switch"]').attributes('aria-checked')
    ).toBe('false')

    // Global adblock toggle disables blocker globally.
    await wrapper.get('[data-testid="browser-adblock-global-switch"]').trigger('click')
    await flushPromises()
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.setAdblockEnabled, { enabled: false })
    expect(wrapper.find('[data-testid="browser-adblock-site-switch"]').exists()).toBe(false)

    // Smart dark mode radio group switches to Force and supports per-site exclusion.
    await wrapper.get('[data-testid="browser-dark-mode-force"]').trigger('click')
    await flushPromises()
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.setDarkMode, { mode: 'force' })
    expect(wrapper.get('[data-testid="browser-dark-mode-force"]').attributes('aria-checked')).toBe(
      'true'
    )

    await wrapper.get('[data-testid="browser-dark-mode-site-switch"]').trigger('click')
    await flushPromises()
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.toggleDarkModeHost, {
      host: 'news.example.com',
      excluded: true
    })

    // Pressing Escape inside panel closes popover and notifies overlay-change(false).
    await wrapper.get('[data-testid="browser-protection-panel"]').trigger('keydown', {
      key: 'Escape'
    })
    expect(wrapper.find('[data-testid="browser-protection-panel"]').exists()).toBe(false)
    expect(wrapper.emitted('overlay-change')?.at(-1)).toEqual([false])
  })

  it('closes popover and clears overlay state when route becomes inactive', async () => {
    const wrapper = mount(BrowserProtectionPopover, {
      props: {
        active: true,
        tabId: 'tab-1',
        currentHost: 'example.com'
      }
    })
    await flushPromises()

    await wrapper.get('[data-testid="browser-protection-trigger"]').trigger('click')
    expect(wrapper.find('[data-testid="browser-protection-panel"]').exists()).toBe(true)

    await wrapper.setProps({ active: false })
    expect(wrapper.find('[data-testid="browser-protection-panel"]').exists()).toBe(false)
    expect(wrapper.emitted('overlay-change')?.at(-1)).toEqual([false])
  })

  it('shows loading state and disables mutations until the initial protection snapshot arrives', async () => {
    let resolveState!: (value: BrowserProtectionState) => void
    sendMock.mockImplementationOnce(
      () =>
        new Promise<BrowserProtectionState>((resolve) => {
          resolveState = resolve
        })
    )

    const wrapper = mount(BrowserProtectionPopover, {
      props: {
        active: true,
        tabId: 'tab-1',
        currentHost: 'example.com'
      }
    })
    await nextTick()

    await wrapper.get('[data-testid="browser-protection-trigger"]').trigger('click')
    expect(wrapper.get('[data-testid="browser-protection-adblock-summary"]').text()).toBe(
      'browser.protection.loading'
    )
    expect(
      wrapper.get('[data-testid="browser-adblock-global-switch"]').attributes('disabled')
    ).toBeDefined()
    expect(
      wrapper.get('[data-testid="browser-dark-mode-auto"]').attributes('disabled')
    ).toBeDefined()
    expect(wrapper.get('[data-testid="browser-dark-mode-auto"]').attributes('aria-checked')).toBe(
      'false'
    )

    // Mutations while unloaded are ignored.
    await wrapper.get('[data-testid="browser-dark-mode-force"]').trigger('click')
    expect(sendMock).toHaveBeenCalledTimes(1)

    // Once snapshot resolves, controls unlock cleanly.
    resolveState(structuredClone(protectionState))
    await flushPromises()
    expect(
      wrapper.get('[data-testid="browser-adblock-global-switch"]').attributes('disabled')
    ).toBeUndefined()
    expect(wrapper.get('[data-testid="browser-dark-mode-auto"]').attributes('aria-checked')).toBe(
      'true'
    )
  })
})
