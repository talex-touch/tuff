// @vitest-environment jsdom
import type { ITouchPlugin, PluginPreferenceField } from '@talex-touch/utils/plugin'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_PREFERENCES_GET_SCHEMA_CHANNEL,
  PLUGIN_PREFERENCES_SAVE_CHANNEL
} from '~/modules/plugin/plugin-declarative-ui-events'
import PluginPreferences from './PluginPreferences.vue'

const sendMock = vi.fn()

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: sendMock
  })
}))

vi.mock('@talex-touch/tuffex/markdown-view', () => ({
  TxMarkdownView: {
    name: 'TxMarkdownView',
    props: ['content', 'sanitize'],
    template: '<div class="tx-md-stub">{{ content }}</div>'
  }
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    locale: { value: 'zh-CN' }
  })
}))

const schema: PluginPreferenceField[] = [
  { key: 'apiKey', type: 'secret', title: 'API Key', required: true },
  { key: 'endpoint', type: 'text', title: 'Endpoint', default: 'https://api.example.com' },
  { key: 'timeout', type: 'number', title: 'Timeout', min: 1, max: 60, default: 10 },
  { key: 'autoCopy', type: 'boolean', title: 'Auto Copy', default: true },
  {
    key: 'format',
    type: 'select',
    title: 'Format',
    default: 'json',
    options: [
      { label: 'JSON', value: 'json' },
      { label: 'YAML', value: 'yaml' }
    ]
  },
  { key: 'extraPrimaryOverflow', type: 'text', title: 'Overflow Field' },
  { key: 'debugMode', type: 'boolean', title: 'Debug Mode', advanced: true, default: false }
]

const mockPlugin = {
  name: 'touch-api-lens',
  version: '1.0.0',
  desc: 'API Lens',
  icon: { type: 'class', value: 'i-ri-code-line' },
  preferences: schema
} as unknown as ITouchPlugin

describe('PluginPreferences', () => {
  beforeEach(() => {
    sendMock.mockReset()
    sendMock.mockImplementation(async (eventDef: { toEventName: () => string }) => {
      if (eventDef.toEventName() === PLUGIN_PREFERENCES_GET_SCHEMA_CHANNEL) {
        return {
          schema,
          helpMarkdown: '# Setup\nConfigure API key.',
          settings: { endpoint: 'https://custom.example.com', timeout: 20, autoCopy: false },
          secretPresence: { apiKey: true },
          missingRequired: []
        }
      }
      if (eventDef.toEventName() === PLUGIN_PREFERENCES_SAVE_CHANNEL) {
        return {
          ok: true,
          settings: { endpoint: 'https://updated.example.com', timeout: 20, autoCopy: false },
          secretPresence: { apiKey: false }
        }
      }
      return { ok: true }
    })
  })

  it('caps primary view to 5 fields, collapses advanced fields, renders secret masked badge without plaintext, and shows help.md', async () => {
    const wrapper = mount(PluginPreferences, { props: { plugin: mockPlugin } })
    await flushPromises()

    // Jobs restraint: primary section renders strictly <= 5 fields
    const primaryFields = wrapper.findAll(
      '[data-testid="preferences-primary-section"] .PluginPreferences-Field'
    )
    expect(primaryFields).toHaveLength(5)

    // Advanced section starts collapsed and contains overflow + advanced:true fields
    expect(wrapper.find('[data-testid="preferences-advanced-body"]').exists()).toBe(false)
    await wrapper.get('[data-testid="preferences-advanced-toggle"]').trigger('click')
    const advancedFields = wrapper.findAll(
      '[data-testid="preferences-advanced-body"] .PluginPreferences-Field'
    )
    expect(advancedFields).toHaveLength(2)

    // Secret field renders configured badge + Update/Clear buttons, NEVER echoes plaintext
    expect(wrapper.get('[data-testid="secret-configured-apiKey"]').text()).toContain(
      'plugin.preferences.secretConfigured'
    )
    expect(wrapper.find('[data-pref-key="apiKey"] input').exists()).toBe(false)

    // Help markdown renders alongside
    expect(wrapper.get('[data-testid="preferences-help-panel"]').text()).toContain(
      'Configure API key.'
    )

    // Clicking Clear invokes save with explicit null deletion
    await wrapper.get('[data-testid="secret-clear-apiKey"]').trigger('click')
    await flushPromises()

    const clearCall = sendMock.mock.calls.find(
      (call) =>
        (call[0] as { toEventName: () => string }).toEventName() === PLUGIN_PREFERENCES_SAVE_CHANNEL
    )
    expect(clearCall?.[1]).toEqual({
      pluginName: 'touch-api-lens',
      values: { apiKey: null }
    })

    wrapper.unmount()
  })

  it('allows updating a secret via masked input and saves non-secret + updated secret values', async () => {
    sendMock.mockImplementation(async (eventDef: { toEventName: () => string }) => {
      if (eventDef.toEventName() === PLUGIN_PREFERENCES_GET_SCHEMA_CHANNEL) {
        return {
          schema,
          helpMarkdown: null,
          settings: { endpoint: 'https://api.example.com' },
          secretPresence: { apiKey: true },
          missingRequired: []
        }
      }
      return {
        ok: true,
        settings: { endpoint: 'https://api.v2.example.com' },
        secretPresence: { apiKey: true }
      }
    })

    const wrapper = mount(PluginPreferences, { props: { plugin: mockPlugin } })
    await flushPromises()

    await wrapper.get('[data-testid="secret-update-apiKey"]').trigger('click')
    const secretInput = wrapper.get('[data-pref-key="apiKey"] input')
    expect(secretInput.attributes('type')).toBe('password')
    await secretInput.setValue('new-super-secret')

    await wrapper.get('[data-pref-key="endpoint"] input').setValue('https://api.v2.example.com')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    const saveCall = sendMock.mock.calls.find(
      (call) =>
        (call[0] as { toEventName: () => string }).toEventName() === PLUGIN_PREFERENCES_SAVE_CHANNEL
    )
    expect(saveCall?.[1]).toMatchObject({
      pluginName: 'touch-api-lens',
      values: {
        apiKey: 'new-super-secret',
        endpoint: 'https://api.v2.example.com'
      }
    })
    expect(wrapper.find('[data-testid="preferences-saved"]').exists()).toBe(true)

    wrapper.unmount()
  })
})
