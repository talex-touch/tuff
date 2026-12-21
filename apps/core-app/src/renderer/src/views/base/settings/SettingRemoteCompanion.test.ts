// @vitest-environment jsdom
import type {
  ActivePairingSession,
  RemoteCompanionState
} from '~/modules/remote-companion/useRemoteCompanionSdk'
import type { DOMWrapper, VueWrapper } from '@vue/test-utils'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const companionSdk = vi.hoisted(() => ({
  getState: vi.fn(),
  setEnabled: vi.fn(),
  setLanEnabled: vi.fn(),
  setRelayEnabled: vi.fn(),
  setPort: vi.fn(),
  createPairing: vi.fn(),
  revokeDevice: vi.fn(),
  rotateHostKey: vi.fn()
}))

const a2aHost = vi.hoisted(() => ({
  getState: vi.fn(),
  setEnabled: vi.fn(),
  setSkillEnabled: vi.fn(),
  setPort: vi.fn(),
  rotateToken: vi.fn()
}))

const mcpHost = vi.hoisted(() => ({
  getState: vi.fn(),
  setEnabled: vi.fn(),
  setToolEnabled: vi.fn(),
  setPort: vi.fn(),
  rotateToken: vi.fn()
}))

const clipboard = vi.hoisted(() => ({ writeText: vi.fn() }))
const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))

/**
 * Reduced motion disables TxButton `v-wave` ripple timers so no stray timer fires after teardown.
 */
vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true)
  }))
})

vi.mock('~/modules/remote-companion/useRemoteCompanionSdk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('~/modules/remote-companion/useRemoteCompanionSdk')>()
  return {
    ...actual,
    useRemoteCompanionSdk: () => companionSdk
  }
})

vi.mock('@talex-touch/utils/renderer', () => ({
  useIntelligenceSdk: () => ({
    orchestratorGetSnapshot: vi.fn().mockResolvedValue({ importedItems: [] }),
    orchestratorApplyImport: vi.fn(),
    orchestratorDeleteImportedItem: vi.fn()
  }),
  useMcpServersSdk: () => ({
    inventory: vi.fn().mockResolvedValue({
      scanId: 'scan-1',
      agents: [],
      unreadableSources: [],
      rows: []
    }),
    setServerEnabled: vi.fn(),
    probe: vi.fn().mockResolvedValue({ ok: true, toolCount: 0 }),
    upsertManual: vi.fn().mockResolvedValue({ itemId: 'manual:1' })
  }),
  useMcpHostSdk: () => mcpHost,
  useA2aHostSdk: () => a2aHost
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    te: () => true,
    locale: { value: 'en-US' }
  })
}))
vi.mock('vue-sonner', () => ({ toast: toastMock }))

import {
  createRemoteCompanionSdk,
  RemoteCompanionEvents,
  RemoteCompanionFailureCode
} from '~/modules/remote-companion/useRemoteCompanionSdk'
import IntelligenceMcpPage from '../intelligence/IntelligenceMcpPage.vue'
import SettingRemoteCompanion from './SettingRemoteCompanion.vue'

const LAN_URL = 'ws://192.168.1.42:43130/companion'
const RELAY_URL = 'wss://nexus.tuff.tagzxia.com/api/v1/companion/relay/rm_abc123'
const FINGERPRINT = 'SHA256:9F8E:7D6C:5B4A:3C2D:1E0F'
const PAIRING_URI = 'tuff://pair?d=eyJ2IjoxLCJob3N0SWQiOiJob3N0LTEiLCJwYWlyaW5nQ29kZSI6IjQ4MjkxNyJ9'

const STOPPED: RemoteCompanionState = {
  enabled: false,
  running: false,
  lanEnabled: true,
  relayEnabled: false,
  port: 43130,
  endpoint: null,
  relayEndpoint: null,
  hostId: 'host-mac-01',
  hostName: 'MacBook Pro',
  keyFingerprint: FINGERPRINT,
  pairedDevices: [],
  activePairing: null
}

const RUNNING: RemoteCompanionState = {
  ...STOPPED,
  enabled: true,
  running: true,
  lanEnabled: true,
  relayEnabled: true,
  endpoint: LAN_URL,
  relayEndpoint: RELAY_URL,
  pairedDevices: [
    {
      id: 'dev-iphone',
      name: 'iPhone 17 Pro',
      publicKeyFingerprint: '1111-2222-3333-4444',
      platform: 'ios',
      pairedAt: 1797600000000,
      lastSeenAt: 1797689000000,
      connected: true,
      transport: 'lan'
    },
    {
      id: 'dev-pixel',
      name: 'Pixel 10',
      publicKeyFingerprint: '5555-6666-7777-8888',
      platform: 'android',
      pairedAt: 1797600100000,
      lastSeenAt: 1797688000000,
      connected: true,
      transport: 'relay'
    },
    {
      id: 'dev-pwa',
      name: 'iPad Safari',
      publicKeyFingerprint: '9999-AAAA-BBBB-CCCC',
      platform: 'web',
      pairedAt: 1797600200000,
      connected: false,
      transport: 'offline'
    }
  ]
}

async function mountSection(state: RemoteCompanionState): Promise<VueWrapper> {
  companionSdk.getState.mockResolvedValue(state)
  const wrapper = mount(SettingRemoteCompanion)
  await flushPromises()
  return wrapper
}

function rowNamed(wrapper: VueWrapper, title: string): DOMWrapper<Element> {
  const row = wrapper
    .findAll('.SettingRow')
    .find((candidate) => candidate.find('.SettingRow-Title').text() === title)
  if (!row) throw new Error(`no settings row titled ${title}`)
  return row
}

function switchOf(row: DOMWrapper<Element>): DOMWrapper<Element> {
  const control = row.find('button[role="switch"]')
  if (!control.exists()) throw new Error('row has no switch')
  return control
}

function buttonLabelled(container: DOMWrapper<Element>, label: string): DOMWrapper<Element> {
  const button = container.findAll('button').find((candidate) => candidate.text() === label)
  if (!button) throw new Error(`no button labelled ${label}`)
  return button
}

beforeEach(() => {
  for (const fn of Object.values(companionSdk)) fn.mockReset()
  for (const fn of Object.values(a2aHost)) fn.mockReset()
  for (const fn of Object.values(mcpHost)) fn.mockReset()

  a2aHost.getState.mockResolvedValue({
    enabled: false,
    running: false,
    endpoint: null,
    agentCardUrl: null,
    port: 43120,
    token: '',
    tokenConfigured: false,
    skills: []
  })
  mcpHost.getState.mockResolvedValue({
    enabled: false,
    running: false,
    endpoint: null,
    port: 43110,
    token: '',
    tools: []
  })

  clipboard.writeText.mockReset()
  clipboard.writeText.mockResolvedValue(undefined)
  toastMock.error.mockReset()
  toastMock.success.mockReset()
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText: clipboard.writeText },
    configurable: true
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('settingRemoteCompanion desktop pairing settings section', () => {
  it('renders deferred TxRowSkeleton while initial state is pending and replaces it cleanly', async () => {
    vi.useFakeTimers()
    let resolveState!: (state: RemoteCompanionState) => void
    companionSdk.getState.mockReturnValue(
      new Promise<RemoteCompanionState>((resolve) => {
        resolveState = resolve
      })
    )

    const wrapper = mount(SettingRemoteCompanion)
    expect(wrapper.find('.SettingRemoteCompanion-Card[aria-hidden="true"]').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(200)
    expect(wrapper.find('.SettingRemoteCompanion-Card[aria-hidden="true"]').exists()).toBe(true)
    expect(wrapper.findAll('.SettingRow')).toHaveLength(0)

    resolveState(STOPPED)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(450)
    await flushPromises()

    expect(wrapper.find('.SettingRemoteCompanion-Card[aria-hidden="true"]').exists()).toBe(false)
    expect(
      switchOf(rowNamed(wrapper, 'settingRemoteCompanion.enableTitle')).attributes('aria-checked')
    ).toBe('false')
    wrapper.unmount()
  })

  it('shows off-by-default state and prominent E2EE desktop-only security badge', async () => {
    const wrapper = await mountSection(STOPPED)
    const enableRow = rowNamed(wrapper, 'settingRemoteCompanion.enableTitle')

    expect(wrapper.find('[data-testid="security-badge"]').text()).toContain(
      'settingRemoteCompanion.securityBadge'
    )
    expect(enableRow.text()).toContain('settingRemoteCompanion.stopped')
    expect(switchOf(enableRow).attributes('aria-checked')).toBe('false')
    expect(wrapper.findAll('.SettingRow')).toHaveLength(1)
    expect(wrapper.find('[data-testid="paired-devices"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('toggles master, LAN direct mode, and E2EE Cloud Relay switches and copies URLs', async () => {
    const wrapper = await mountSection(STOPPED)
    companionSdk.setEnabled.mockResolvedValue(RUNNING)

    await switchOf(rowNamed(wrapper, 'settingRemoteCompanion.enableTitle')).trigger('click')
    await flushPromises()

    expect(companionSdk.setEnabled).toHaveBeenCalledWith(true)
    expect(wrapper.text()).toContain(LAN_URL)
    expect(wrapper.text()).toContain(RELAY_URL)

    const lanRow = rowNamed(wrapper, 'settingRemoteCompanion.lanTitle')
    await buttonLabelled(lanRow, 'settingRemoteCompanion.copy').trigger('click')
    await flushPromises()
    expect(clipboard.writeText).toHaveBeenLastCalledWith(LAN_URL)

    companionSdk.setLanEnabled.mockResolvedValue({ ...RUNNING, lanEnabled: false, endpoint: null })
    await switchOf(lanRow).trigger('click')
    await flushPromises()
    expect(companionSdk.setLanEnabled).toHaveBeenCalledWith(false)

    const relayRow = rowNamed(wrapper, 'settingRemoteCompanion.relayTitle')
    companionSdk.setRelayEnabled.mockResolvedValue({
      ...RUNNING,
      lanEnabled: false,
      endpoint: null,
      relayEnabled: false,
      relayEndpoint: null
    })
    await switchOf(relayRow).trigger('click')
    await flushPromises()
    expect(companionSdk.setRelayEnabled).toHaveBeenCalledWith(false)

    wrapper.unmount()
  })

  it('validates port bounds and saves valid LAN port via setPort', async () => {
    const wrapper = await mountSection(RUNNING)
    const portRow = rowNamed(wrapper, 'settingRemoteCompanion.portTitle')
    const input = portRow.find('input')

    await input.setValue('80')
    await buttonLabelled(portRow, 'settingRemoteCompanion.savePort').trigger('click')
    await flushPromises()

    expect(companionSdk.setPort).not.toHaveBeenCalled()
    expect(toastMock.error).toHaveBeenCalledWith('settingRemoteCompanion.portInvalid')
    expect((input.element as HTMLInputElement).value).toBe('43130')

    companionSdk.setPort.mockResolvedValue({
      ...RUNNING,
      port: 43188,
      endpoint: 'ws://192.168.1.42:43188/companion'
    })
    await input.setValue('43188')
    await buttonLabelled(portRow, 'settingRemoteCompanion.savePort').trigger('click')
    await flushPromises()

    expect(companionSdk.setPort).toHaveBeenCalledWith(43188)
    expect(wrapper.text()).toContain('ws://192.168.1.42:43188/companion')
    wrapper.unmount()
  })

  it('generates a 5-minute expiring QR code SVG, pairing URI, 6-digit code, fingerprint, and live countdown', async () => {
    vi.useFakeTimers()
    const baseTime = new Date('2026-12-19T14:00:00Z').getTime()
    vi.setSystemTime(baseTime)

    const pairingSession: ActivePairingSession = {
      uri: PAIRING_URI,
      pairingCode: '482917',
      roomId: 'rm_abc123',
      keyFingerprint: FINGERPRINT,
      expiresAt: baseTime + 5 * 60 * 1000
    }
    companionSdk.createPairing.mockResolvedValue(pairingSession)

    const wrapper = await mountSection(RUNNING)
    const pairingRow = rowNamed(wrapper, 'settingRemoteCompanion.pairingTitle')

    await buttonLabelled(pairingRow, 'settingRemoteCompanion.pairNewDevice').trigger('click')
    await flushPromises()

    expect(companionSdk.createPairing).toHaveBeenCalledTimes(1)
    const card = wrapper.find('[data-testid="pairing-card"]')
    expect(card.exists()).toBe(true)

    const qrSvg = card.find('[data-testid="pairing-qr-svg"]')
    expect(qrSvg.exists()).toBe(true)
    expect(qrSvg.attributes('shape-rendering')).toBe('crispEdges')
    expect(qrSvg.find('path').attributes('d')).toContain('M4,4')

    expect(card.find('[data-testid="pairing-code"]').text()).toBe('482 917')
    expect(card.find('[data-testid="pairing-fingerprint"]').text()).toBe(FINGERPRINT)
    expect(card.find('[data-testid="pairing-uri"]').text()).toBe(PAIRING_URI)
    expect(card.find('[data-testid="pairing-countdown"]').text()).toContain('"countdown":"05:00"')

    // Copies raw 6-digit code and full pairing URI
    const copyButtons = card
      .findAll('button')
      .filter((b) => b.text() === 'settingRemoteCompanion.copy')
    expect(copyButtons).toHaveLength(3)
    await copyButtons[0]!.trigger('click')
    await flushPromises()
    expect(clipboard.writeText).toHaveBeenLastCalledWith('482917')

    await copyButtons[2]!.trigger('click')
    await flushPromises()
    expect(clipboard.writeText).toHaveBeenLastCalledWith(PAIRING_URI)

    // Live countdown ticks down and expires cleanly at 5 minutes
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(card.find('[data-testid="pairing-countdown"]').text()).toContain('"countdown":"04:55"')

    await vi.advanceTimersByTimeAsync(296_000)
    await flushPromises()
    expect(card.find('[data-testid="pairing-qr-svg"]').exists()).toBe(false)
    expect(card.text()).toContain('settingRemoteCompanion.pairingExpired')

    wrapper.unmount()
  })

  it('lists paired devices with platform badges, transport statuses, and revokes devices cleanly', async () => {
    const wrapper = await mountSection(RUNNING)
    const iphoneRow = wrapper.find('[data-device-id="dev-iphone"]')
    const pixelRow = wrapper.find('[data-device-id="dev-pixel"]')
    const pwaRow = wrapper.find('[data-device-id="dev-pwa"]')

    expect(iphoneRow.text()).toContain('iPhone 17 Pro')
    expect(iphoneRow.text()).toContain('settingRemoteCompanion.platform.ios')
    expect(iphoneRow.text()).toContain('settingRemoteCompanion.transport.onlineLan')

    expect(pixelRow.text()).toContain('Pixel 10')
    expect(pixelRow.text()).toContain('settingRemoteCompanion.platform.android')
    expect(pixelRow.text()).toContain('settingRemoteCompanion.transport.onlineRelay')

    expect(pwaRow.text()).toContain('iPad Safari')
    expect(pwaRow.text()).toContain('settingRemoteCompanion.platform.web')
    expect(pwaRow.text()).toContain('settingRemoteCompanion.transport.offline')
    expect(pwaRow.text()).toContain('settingRemoteCompanion.neverConnected')

    companionSdk.revokeDevice.mockResolvedValue({
      ...RUNNING,
      pairedDevices: RUNNING.pairedDevices.filter((d) => d.id !== 'dev-iphone')
    })

    await buttonLabelled(iphoneRow, 'settingRemoteCompanion.revoke').trigger('click')
    await flushPromises()

    expect(companionSdk.revokeDevice).toHaveBeenCalledWith('dev-iphone')
    expect(toastMock.success).toHaveBeenCalledWith('settingRemoteCompanion.deviceRevoked')
    expect(wrapper.find('[data-device-id="dev-iphone"]').exists()).toBe(false)
    expect(wrapper.find('[data-device-id="dev-pixel"]').exists()).toBe(true)

    wrapper.unmount()
  })

  it('surfaces listener error codes and load failures clearly with retry recovery', async () => {
    const errWrapper = await mountSection({
      ...STOPPED,
      lastError: `${RemoteCompanionFailureCode.PortInUse}: EADDRINUSE`
    })
    const desc = rowNamed(errWrapper, 'settingRemoteCompanion.enableTitle')
      .find('.SettingRow-Desc')
      .text()
    expect(desc).toContain('settingRemoteCompanion.failures.portInUse')
    errWrapper.unmount()

    companionSdk.getState.mockRejectedValueOnce(new Error('ipc closed'))
    const failWrapper = mount(SettingRemoteCompanion)
    await flushPromises()

    const card = failWrapper.find('.SettingRemoteCompanion-Card')
    expect(card.text()).toContain('settingRemoteCompanion.loadFailed')
    expect(card.find('button[role="switch"]').exists()).toBe(false)

    companionSdk.getState.mockResolvedValueOnce(STOPPED)
    await buttonLabelled(card, 'settingRemoteCompanion.retry').trigger('click')
    await flushPromises()
    expect(
      switchOf(rowNamed(failWrapper, 'settingRemoteCompanion.enableTitle')).attributes(
        'aria-checked'
      )
    ).toBe('false')
    failWrapper.unmount()
  })

  it('mounts cleanly alongside SettingMcpHost and SettingA2aHost on IntelligenceMcpPage', async () => {
    companionSdk.getState.mockResolvedValue(STOPPED)
    const wrapper = mount(IntelligenceMcpPage)
    await flushPromises()

    const section = wrapper.find('section.SettingRemoteCompanion')
    expect(section.exists()).toBe(true)
    const heading = section.find('h2')
    expect(section.attributes('aria-labelledby')).toBe(heading.attributes('id'))
    expect(heading.text()).toBe('settingRemoteCompanion.label')
    expect(section.find('[data-testid="security-badge"]').text()).toContain(
      'settingRemoteCompanion.securityBadge'
    )

    // Enabling Mobile Companion leaves SettingA2aHost and SettingMcpHost untouched.
    const a2aBefore = wrapper.find('section.SettingA2aHost').html()
    const mcpBefore = wrapper.find('section.SettingMcpHost').html()

    companionSdk.setEnabled.mockResolvedValue(RUNNING)
    await switchOf(rowNamed(wrapper, 'settingRemoteCompanion.enableTitle')).trigger('click')
    await flushPromises()

    expect(wrapper.find('section.SettingRemoteCompanion').text()).toContain(LAN_URL)
    expect(wrapper.find('section.SettingA2aHost').html()).toBe(a2aBefore)
    expect(wrapper.find('section.SettingMcpHost').html()).toBe(mcpBefore)
    wrapper.unmount()
  })
})

describe('useRemoteCompanionSdk transport event contract', () => {
  it('binds all remote-companion:api:* events with exact names and payloads', async () => {
    const send = vi.fn().mockResolvedValue(STOPPED)
    const sdk = createRemoteCompanionSdk({ send })

    expect(RemoteCompanionEvents.getState.toEventName()).toBe('remote-companion:api:get-state')
    expect(RemoteCompanionEvents.setEnabled.toEventName()).toBe('remote-companion:api:set-enabled')
    expect(RemoteCompanionEvents.setLanEnabled.toEventName()).toBe(
      'remote-companion:api:set-lan-enabled'
    )
    expect(RemoteCompanionEvents.setRelayEnabled.toEventName()).toBe(
      'remote-companion:api:set-relay-enabled'
    )
    expect(RemoteCompanionEvents.setPort.toEventName()).toBe('remote-companion:api:set-port')
    expect(RemoteCompanionEvents.createPairing.toEventName()).toBe(
      'remote-companion:api:create-pairing'
    )
    expect(RemoteCompanionEvents.revokeDevice.toEventName()).toBe(
      'remote-companion:api:revoke-device'
    )

    await sdk.getState()
    expect(send).toHaveBeenLastCalledWith(RemoteCompanionEvents.getState, undefined)

    await sdk.setEnabled(true)
    expect(send).toHaveBeenLastCalledWith(RemoteCompanionEvents.setEnabled, { enabled: true })

    await sdk.setLanEnabled(false)
    expect(send).toHaveBeenLastCalledWith(RemoteCompanionEvents.setLanEnabled, { enabled: false })

    await sdk.setRelayEnabled(true)
    expect(send).toHaveBeenLastCalledWith(RemoteCompanionEvents.setRelayEnabled, { enabled: true })

    await sdk.setPort(43188)
    expect(send).toHaveBeenLastCalledWith(RemoteCompanionEvents.setPort, { port: 43188 })

    await sdk.createPairing()
    expect(send).toHaveBeenLastCalledWith(RemoteCompanionEvents.createPairing, undefined)

    await sdk.revokeDevice('dev-iphone')
    expect(send).toHaveBeenLastCalledWith(RemoteCompanionEvents.revokeDevice, {
      deviceId: 'dev-iphone'
    })
  })
})
