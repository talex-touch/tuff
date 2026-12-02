// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_PREFERENCES_GET_SCHEMA_CHANNEL,
  PLUGIN_PREFERENCES_SAVE_CHANNEL
} from '~/modules/plugin/plugin-declarative-ui-events'
import PluginEmptyState from './PluginEmptyState.vue'

const sendMock = vi.fn()
const grantMock = vi.fn()

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: sendMock
  })
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  usePermissionSdk: () => ({
    grant: grantMock
  })
}))

vi.mock('@talex-touch/tuffex/markdown-view', () => ({
  TxMarkdownView: {
    name: 'TxMarkdownView',
    props: ['content', 'sanitize'],
    template: '<div class="tx-md-stub">{{ content }}</div>'
  }
}))

vi.mock('@talex-touch/tuffex/scroll', () => ({
  TxScroll: {
    name: 'TxScroll',
    template: '<div class="tx-scroll-stub"><slot /></div>'
  }
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (!params) return key
      return Object.entries(params).reduce(
        (acc, [k, v]) => acc.replace(`{${k}}`, String(v)),
        `${key}:${JSON.stringify(params)}`
      )
    },
    locale: { value: 'zh-CN' }
  })
}))

describe('PluginEmptyState', () => {
  beforeEach(() => {
    sendMock.mockReset()
    grantMock.mockReset()
  })

  it('grants missing permission with 1 click on permission empty state', async () => {
    grantMock.mockResolvedValue({ success: true })

    const wrapper = mount(PluginEmptyState, {
      props: {
        pluginName: 'touch-api-lens',
        emptyState: {
          kind: 'permission',
          title: 'Network permission required',
          description: 'Allow requests to your configured API host.',
          permissionId: 'network.internet'
        }
      }
    })

    await wrapper.get('[data-testid="empty-grant-permission-btn"]').trigger('click')
    await flushPromises()

    expect(grantMock).toHaveBeenCalledWith({
      pluginId: 'touch-api-lens',
      permissionId: 'network.internet',
      grantedBy: 'user'
    })
    expect(wrapper.emitted('permission-granted')?.[0]).toEqual(['network.internet'])
    wrapper.unmount()
  })

  it('renders lazy onboarding setup card with inline preferences save and collapsible help.md', async () => {
    sendMock.mockImplementation(async (eventDef: { toEventName: () => string }) => {
      if (eventDef.toEventName() === PLUGIN_PREFERENCES_GET_SCHEMA_CHANNEL) {
        return {
          schema: [
            {
              key: 'apiKey',
              type: 'secret',
              title: { 'zh-CN': 'API 密钥', 'en-US': 'API Key' },
              required: true
            }
          ],
          helpMarkdown: '## How to get a key\nVisit dashboard.',
          settings: {},
          secretPresence: { apiKey: false },
          missingRequired: [
            {
              key: 'apiKey',
              type: 'secret',
              title: { 'zh-CN': 'API 密钥', 'en-US': 'API Key' },
              required: true
            }
          ]
        }
      }
      if (eventDef.toEventName() === PLUGIN_PREFERENCES_SAVE_CHANNEL) {
        return {
          ok: true,
          settings: {},
          secretPresence: { apiKey: true }
        }
      }
      return { ok: true }
    })

    const wrapper = mount(PluginEmptyState, {
      props: {
        pluginName: 'touch-translation',
        featureId: 'translate',
        emptyState: {
          kind: 'setup',
          title: 'Complete quick setup',
          description: 'Add your API key to start translating.',
          openPreferences: true
        }
      }
    })

    await flushPromises()

    // Collapsible help.md starts collapsed and expands on click
    expect(wrapper.find('[data-testid="setup-help-body"]').exists()).toBe(false)
    await wrapper.get('[data-testid="setup-help-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="setup-help-body"]').text()).toContain('How to get a key')

    // Fill secret inline and save right inside CoreBox
    const input = wrapper.get('[data-setup-field="apiKey"] input')
    expect(input.attributes('type')).toBe('password')
    await input.setValue('sk-live-secret-123')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    const saveCall = sendMock.mock.calls.find(
      (call) =>
        (call[0] as { toEventName: () => string }).toEventName() === PLUGIN_PREFERENCES_SAVE_CHANNEL
    )
    expect(saveCall?.[1]).toEqual({
      pluginName: 'touch-translation',
      values: { apiKey: 'sk-live-secret-123' }
    })
    expect(wrapper.emitted('setup-complete')).toHaveLength(1)

    wrapper.unmount()
  })

  it('localizes host-default setup heading and missing preference labels using active locale', async () => {
    sendMock.mockResolvedValue({
      schema: [
        {
          key: 'apiBaseUrl',
          type: 'text',
          title: {
            default: 'Music API Base URL',
            locales: { 'zh-CN': '音乐 API 服务地址', 'en-US': 'Music API Base URL' }
          },
          required: true
        }
      ],
      helpMarkdown: '## 配置说明',
      settings: {},
      secretPresence: {},
      missingRequired: [
        {
          key: 'apiBaseUrl',
          type: 'text',
          title: {
            default: 'Music API Base URL',
            locales: { 'zh-CN': '音乐 API 服务地址', 'en-US': 'Music API Base URL' }
          },
          required: true
        }
      ]
    })

    const wrapper = mount(PluginEmptyState, {
      props: {
        pluginName: 'touch-music',
        featureId: 'touch-music',
        emptyState: {
          kind: 'setup',
          title: 'Configure touch-music',
          description: 'Missing required preferences: Music API Base URL',
          openPreferences: true
        }
      }
    })

    await flushPromises()

    expect(wrapper.get('.PluginEmptyState-Title').text()).toContain(
      'corebox.declarative.setupTitle'
    )
    expect(wrapper.get('.PluginEmptyState-Title').text()).toContain('touch-music')
    expect(wrapper.get('.PluginEmptyState-Description').text()).toContain(
      'corebox.declarative.setupMissingDescription'
    )
    expect(wrapper.get('.PluginEmptyState-Description').text()).toContain('音乐 API 服务地址')

    // Switching plugins clears stale fields and hides host-default English description while loading,
    // and falls back to localized catalog copy if schema loading fails
    let rejectNext: ((error: Error) => void) | undefined
    sendMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectNext = reject
        })
    )
    await wrapper.setProps({
      pluginName: 'touch-translation',
      featureId: 'translate',
      emptyState: {
        kind: 'setup',
        title: 'Configure touch-translation',
        description: 'Missing required preferences: OpenAI API Key',
        openPreferences: true
      }
    })
    expect(wrapper.find('.PluginEmptyState-Description').exists()).toBe(false)

    rejectNext?.(new Error('network'))
    await flushPromises()
    expect(wrapper.get('.PluginEmptyState-Description').text()).toBe(
      'corebox.declarative.setupMissingFallback'
    )

    wrapper.unmount()
  })
})
