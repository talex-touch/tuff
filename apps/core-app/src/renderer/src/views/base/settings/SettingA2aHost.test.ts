// @vitest-environment jsdom
import type { A2aHostState } from '@talex-touch/utils/transport/sdk/domains/a2a-host'
import type { DOMWrapper, VueWrapper } from '@vue/test-utils'
import { A2aHostFailureCode } from '@talex-touch/utils/transport/sdk/domains/a2a-host'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
 * Reduced motion disables the TxButton `v-wave` ripple directive timers so no
 * stray timers fire after jsdom tears down.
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

vi.mock('@talex-touch/utils/renderer', () => ({
  useIntelligenceSdk: () => ({
    orchestratorGetSnapshot: vi.fn().mockResolvedValue({ importedItems: [] }),
    orchestratorApplyImport: vi.fn(),
    orchestratorDeleteImportedItem: vi.fn()
  }),
  useMcpServersSdk: () => ({
    inventory: vi.fn().mockResolvedValue({
      scanId: 'scan-1',
      agents: [{ agentId: 'claude', label: 'Claude Code', skillCount: null, mcpServerCount: 1 }],
      unreadableSources: [],
      rows: [
        {
          key: 'mcp:fs',
          name: 'fs',
          transport: 'stdio',
          summary: 'npx',
          detail: { command: 'npx', args: [], envNames: [], headerNames: [] },
          hasSecrets: false,
          agents: [],
          tuff: {
            state: 'enabled',
            itemId: 'manual:1',
            profileId: 'manual.1',
            origin: 'manual',
            provider: 'manual'
          }
        }
      ]
    }),
    setServerEnabled: vi.fn(),
    probe: vi.fn().mockResolvedValue({ ok: true, toolCount: 2 }),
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

import IntelligenceMcpPage from '../intelligence/IntelligenceMcpPage.vue'
import SettingA2aHost from './SettingA2aHost.vue'

const TOKEN = 'b7e4d1c9'.repeat(8)
const ENDPOINT = 'http://127.0.0.1:43120/a2a'
const AGENT_CARD_URL = 'http://127.0.0.1:43120/.well-known/agent-card.json'

const STOPPED: A2aHostState = {
  enabled: false,
  running: false,
  endpoint: null,
  agentCardUrl: null,
  port: 43120,
  token: '',
  tokenConfigured: false,
  skills: [
    {
      id: 'tuff.search.files',
      name: 'Search Local File Index',
      description: 'Search local files after user confirmation.',
      risk: 'read',
      enabled: true
    },
    {
      id: 'tuff.files.write',
      name: 'Create Local Text File',
      description: 'Create a new local UTF-8 file (disabled by default).',
      risk: 'write',
      enabled: false
    },
    {
      id: 'tuff.system.open',
      name: 'Open Path in Default App',
      description: 'Open a local file or folder in the default application.',
      risk: 'execute',
      enabled: false
    }
  ]
}

const LISTENING: A2aHostState = {
  ...STOPPED,
  enabled: true,
  running: true,
  endpoint: ENDPOINT,
  agentCardUrl: AGENT_CARD_URL,
  token: TOKEN,
  tokenConfigured: true
}

function hostAnsweringSkill(skillId: string, enabled: boolean): A2aHostState {
  return {
    ...LISTENING,
    skills: LISTENING.skills.map((skill) => (skill.id === skillId ? { ...skill, enabled } : skill))
  }
}

async function mountSection(state: A2aHostState): Promise<VueWrapper> {
  a2aHost.getState.mockResolvedValue(state)
  const wrapper = mount(SettingA2aHost)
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

function blockNamed(wrapper: VueWrapper, title: string): DOMWrapper<Element> {
  const block = wrapper
    .findAll('.SettingA2aHost-Config')
    .find((candidate) => candidate.find('h3').text() === title)
  if (!block) throw new Error(`no config block titled ${title}`)
  return block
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
  for (const call of Object.values(a2aHost)) call.mockReset()
  for (const call of Object.values(mcpHost)) call.mockReset()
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

describe('settingA2aHost local A2A host section', () => {
  it('renders a deferred TxRowSkeleton while initial state is pending and replaces it once loaded', async () => {
    vi.useFakeTimers()
    let resolveState!: (state: A2aHostState) => void
    a2aHost.getState.mockReturnValue(
      new Promise<A2aHostState>((resolve) => {
        resolveState = resolve
      })
    )

    const wrapper = mount(SettingA2aHost)
    // Before useDeferredLoading's 150ms delay, no skeleton flashes.
    expect(wrapper.find('.SettingA2aHost-Card[aria-hidden="true"]').exists()).toBe(false)

    // Advance past the 150ms delay so TxRowSkeleton is visible while pending.
    await vi.advanceTimersByTimeAsync(200)

    const skeletonCard = wrapper.find('.SettingA2aHost-Card[aria-hidden="true"]')
    expect(skeletonCard.exists()).toBe(true)
    expect(wrapper.findAll('.SettingRow')).toHaveLength(0)

    resolveState(STOPPED)
    await flushPromises()
    // Advance past useDeferredLoading's 400ms minDuration so the skeleton transitions out cleanly.
    await vi.advanceTimersByTimeAsync(450)
    await flushPromises()

    expect(wrapper.find('.SettingA2aHost-Card[aria-hidden="true"]').exists()).toBe(false)
    expect(
      switchOf(rowNamed(wrapper, 'settings.skillsMcp.a2aHost.enableTitle')).attributes(
        'aria-checked'
      )
    ).toBe('false')
    wrapper.unmount()
  })

  it('shows off state cleanly without exposing listener rows or snippet until enabled', async () => {
    const wrapper = await mountSection(STOPPED)
    const enableRow = rowNamed(wrapper, 'settings.skillsMcp.a2aHost.enableTitle')

    expect(enableRow.text()).toContain('settings.skillsMcp.a2aHost.stopped')
    expect(enableRow.find('.SettingRow-Desc').text()).toBe('settings.skillsMcp.a2aHost.enableDesc')
    expect(switchOf(enableRow).attributes('aria-checked')).toBe('false')
    expect(wrapper.findAll('.SettingRow')).toHaveLength(1)
    expect(wrapper.find('.SettingA2aHost-Config').exists()).toBe(false)
  })

  it('shows running Agent Card URL, RPC endpoint, skills, and copies URLs cleanly', async () => {
    const wrapper = await mountSection(LISTENING)

    const cardRow = rowNamed(wrapper, 'settings.skillsMcp.a2aHost.agentCardTitle')
    expect(cardRow.find('.SettingRow-Trailing').text()).toContain(AGENT_CARD_URL)
    await buttonLabelled(cardRow, 'settings.skillsMcp.a2aHost.copy').trigger('click')
    await flushPromises()
    expect(clipboard.writeText).toHaveBeenLastCalledWith(AGENT_CARD_URL)

    const endpointRow = rowNamed(wrapper, 'settings.skillsMcp.a2aHost.endpointTitle')
    expect(endpointRow.find('.SettingRow-Trailing').text()).toContain(ENDPOINT)
    await buttonLabelled(endpointRow, 'settings.skillsMcp.a2aHost.copy').trigger('click')
    await flushPromises()
    expect(clipboard.writeText).toHaveBeenLastCalledWith(ENDPOINT)

    for (const skill of LISTENING.skills) {
      const row = rowNamed(wrapper, skill.id)
      expect(row.find('.SettingRow-Desc').text()).toBe(skill.description)
      expect(row.text()).toContain(`settings.skillsMcp.a2aHost.risk.${skill.risk}`)
      expect(switchOf(row).attributes('aria-checked')).toBe(String(skill.enabled))
    }
  })

  it('toggles host enabled state and per-skill switches via the typed SDK', async () => {
    const wrapper = await mountSection(STOPPED)
    a2aHost.setEnabled.mockResolvedValue(LISTENING)

    await switchOf(rowNamed(wrapper, 'settings.skillsMcp.a2aHost.enableTitle')).trigger('click')
    await flushPromises()

    expect(a2aHost.setEnabled).toHaveBeenCalledWith(true)
    expect(wrapper.text()).toContain(AGENT_CARD_URL)

    a2aHost.setSkillEnabled.mockImplementation(async (skillId: string, enabled: boolean) =>
      hostAnsweringSkill(skillId, enabled)
    )
    await switchOf(rowNamed(wrapper, 'tuff.files.write')).trigger('click')
    await flushPromises()

    expect(a2aHost.setSkillEnabled).toHaveBeenCalledWith('tuff.files.write', true)
    expect(switchOf(rowNamed(wrapper, 'tuff.files.write')).attributes('aria-checked')).toBe('true')
  })

  it('validates port bounds and saves valid ports via setPort', async () => {
    const wrapper = await mountSection(LISTENING)
    const portRow = rowNamed(wrapper, 'settings.skillsMcp.a2aHost.portTitle')
    const input = portRow.find('input')

    // Reject privileged/out-of-range port without calling main.
    await input.setValue('80')
    await buttonLabelled(portRow, 'settings.skillsMcp.a2aHost.apply').trigger('click')
    await flushPromises()

    expect(a2aHost.setPort).not.toHaveBeenCalled()
    expect(toastMock.error).toHaveBeenCalledWith('settings.skillsMcp.a2aHost.portInvalid')
    expect((input.element as HTMLInputElement).value).toBe('43120')

    // Accept valid loopback port and reflect new listener coordinates.
    const rebound: A2aHostState = {
      ...LISTENING,
      port: 44120,
      endpoint: 'http://127.0.0.1:44120/a2a',
      agentCardUrl: 'http://127.0.0.1:44120/.well-known/agent-card.json'
    }
    a2aHost.setPort.mockResolvedValue(rebound)

    await input.setValue('44120')
    await buttonLabelled(portRow, 'settings.skillsMcp.a2aHost.apply').trigger('click')
    await flushPromises()

    expect(a2aHost.setPort).toHaveBeenCalledWith(44120)
    expect(wrapper.text()).toContain('http://127.0.0.1:44120/.well-known/agent-card.json')
  })

  it('keeps the Bearer token masked until revealed, copies real snippet JSON, and re-masks on rotate', async () => {
    const wrapper = await mountSection(LISTENING)
    const tokenRow = rowNamed(wrapper, 'settings.skillsMcp.a2aHost.tokenTitle')
    const snippetBlock = blockNamed(wrapper, 'settings.skillsMcp.a2aHost.configTitle')

    // Plaintext token never appears on screen initially (neither token row nor snippet).
    expect(wrapper.text()).not.toContain(TOKEN)
    expect(tokenRow.find('.SettingRow-Trailing').text()).toContain('•')
    expect(snippetBlock.find('pre').text()).toContain('Bearer •')
    expect(snippetBlock.find('pre').text()).toContain(AGENT_CARD_URL)

    // Copying snippet while masked writes real runnable JSON for OpenClaw / Tuffer.
    await buttonLabelled(snippetBlock, 'settings.skillsMcp.a2aHost.copy').trigger('click')
    await flushPromises()
    const copiedSnippet = String(clipboard.writeText.mock.calls[0]?.[0] ?? '')
    expect(copiedSnippet).not.toContain('•')
    const parsed = JSON.parse(copiedSnippet) as {
      a2aAgents: {
        tuff: {
          protocol: string
          agentCardUrl: string
          url: string
          authentication: { scheme: string; token: string }
          headers: { Authorization: string }
        }
      }
    }
    expect(parsed.a2aAgents.tuff).toEqual({
      protocol: 'a2a',
      agentCardUrl: AGENT_CARD_URL,
      url: ENDPOINT,
      authentication: { scheme: 'Bearer', token: TOKEN },
      headers: { Authorization: `Bearer ${TOKEN}` }
    })

    // Reveal shows real token, and Rotate immediately re-arms the mask for the new token.
    await buttonLabelled(tokenRow, 'settings.skillsMcp.a2aHost.reveal').trigger('click')
    expect(wrapper.text()).toContain(TOKEN)

    const rotatedToken = '9f8e7d6c'.repeat(8)
    a2aHost.rotateToken.mockResolvedValue({ ...LISTENING, token: rotatedToken })
    await buttonLabelled(tokenRow, 'settings.skillsMcp.a2aHost.rotate').trigger('click')
    await flushPromises()

    expect(a2aHost.rotateToken).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).not.toContain(rotatedToken)
    expect(wrapper.text()).not.toContain(TOKEN)

    await buttonLabelled(tokenRow, 'settings.skillsMcp.a2aHost.reveal').trigger('click')
    expect(wrapper.text()).toContain(rotatedToken)
  })

  it('surfaces listener bind errors and load failures clearly instead of pretending to be off', async () => {
    const errorWrapper = await mountSection({
      ...STOPPED,
      lastError: `${A2aHostFailureCode.PortInUse}: port is already in use`
    })
    const desc = rowNamed(errorWrapper, 'settings.skillsMcp.a2aHost.enableTitle')
      .find('.SettingRow-Desc')
      .text()
    expect(desc).toContain('settings.skillsMcp.a2aHost.failures.portInUse')
    expect(desc).not.toContain('settings.skillsMcp.a2aHost.startingDesc')

    a2aHost.getState.mockRejectedValueOnce(new Error('ipc closed'))
    const failWrapper = mount(SettingA2aHost)
    await flushPromises()

    const card = failWrapper.find('.SettingA2aHost-Card')
    expect(card.text()).toContain('settings.skillsMcp.a2aHost.loadFailed')
    expect(card.find('button[role="switch"]').exists()).toBe(false)
    expect(card.text()).not.toContain('settings.skillsMcp.a2aHost.stopped')

    // Retry recovers cleanly.
    a2aHost.getState.mockResolvedValueOnce(STOPPED)
    await buttonLabelled(card, 'settings.skillsMcp.retry').trigger('click')
    await flushPromises()
    expect(
      switchOf(rowNamed(failWrapper, 'settings.skillsMcp.a2aHost.enableTitle')).attributes(
        'aria-checked'
      )
    ).toBe('false')
  })

  it('mounts alongside SettingMcpHost on IntelligenceMcpPage with Beta badge and section isolation', async () => {
    a2aHost.getState.mockResolvedValue(STOPPED)
    const wrapper = mount(IntelligenceMcpPage)
    await flushPromises()

    const section = wrapper.find('section.SettingA2aHost')
    expect(section.exists()).toBe(true)
    const heading = section.find('h2')
    expect(section.attributes('aria-labelledby')).toBe(heading.attributes('id'))
    expect(heading.text()).toBe('settings.skillsMcp.a2aHost.label')
    expect(section.find('.SettingA2aHost-Title .SettingChip').text()).toBe(
      'settings.platformTags.beta'
    )

    // Turning on A2A host leaves neighbouring MCP host section intact.
    const mcpBefore = wrapper.find('section.SettingMcpHost').html()
    a2aHost.setEnabled.mockResolvedValue(LISTENING)
    await switchOf(rowNamed(wrapper, 'settings.skillsMcp.a2aHost.enableTitle')).trigger('click')
    await flushPromises()

    expect(wrapper.find('section.SettingA2aHost').text()).toContain(AGENT_CARD_URL)
    expect(wrapper.find('section.SettingMcpHost').html()).toBe(mcpBefore)
  })
})

describe('settingA2aHost: test hygiene', () => {
  it('draws no button ripple under reduced motion, so no timer outlives the test', async () => {
    const wrapper = await mountSection(LISTENING)
    const reveal = buttonLabelled(
      rowNamed(wrapper, 'settings.skillsMcp.a2aHost.tokenTitle'),
      'settings.skillsMcp.a2aHost.reveal'
    )
    await vi.waitFor(() => expect(reveal.attributes('data-v-wave-boundary')).toBe('true'), {
      timeout: 5000,
      interval: 10
    })

    await reveal.trigger('click')
    expect(reveal.element.querySelector('[data-v-wave-container-internal]')).toBeNull()
    wrapper.unmount()
  })
})
