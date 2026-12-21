import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import AdminAiProviderDrawer from '@/components/AdminAiProviderDrawer.vue'
import { en } from '@/i18n/en'
import { zh } from '@/i18n/zh'
import type { AdminAiProvider } from '@/api/types'

function createTestI18n() {
  return createI18n({
    legacy: false,
    locale: 'zh',
    fallbackLocale: 'en',
    messages: { en, zh },
  })
}

const TxDrawerStub = {
  name: 'TxDrawer',
  props: ['visible', 'title', 'size', 'direction'],
  emits: ['update:visible'],
  template: '<div v-if="visible" class="tx-drawer-stub"><h2>{{ title }}</h2><slot /><div class="drawer-footer"><slot name="footer" /></div></div>',
}

const TxSelectStub = {
  name: 'TxSelect',
  props: ['modelValue', 'options'],
  emits: ['update:modelValue'],
  template: `<select :value="modelValue" @change="$emit('update:modelValue', $event.target.value)"><option v-for="o in options" :key="o.value" :value="o.value">{{ o.label }}</option></select>`,
}

const TxInputStub = {
  name: 'TxInput',
  props: ['modelValue', 'id', 'type', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<input :id="id" :type="type || 'text'" :placeholder="placeholder" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
}

const TxTextareaStub = {
  name: 'TxTextarea',
  props: ['modelValue', 'id', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<textarea :id="id" :placeholder="placeholder" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
}

const TxButtonStub = {
  name: 'TxButton',
  props: ['disabled', 'loading', 'variant'],
  emits: ['click'],
  template: `<button :disabled="disabled" @click="$emit('click')"><slot /></button>`,
}

const TxSwitchStub = {
  name: 'TxSwitch',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<input type="checkbox" :checked="modelValue" @change="$emit('update:modelValue', $event.target.checked)" />`,
}

const TxAlertStub = {
  name: 'TxAlert',
  props: ['type', 'message'],
  template: '<div class="tx-alert-stub" :data-type="type">{{ message }}</div>',
}

const TxTagStub = {
  name: 'TxTag',
  props: ['label'],
  template: '<span class="tx-tag-stub">{{ label }}</span>',
}

const TxStatusBadgeStub = {
  name: 'TxStatusBadge',
  props: ['text', 'status'],
  template: '<span class="tx-badge-stub" :data-status="status">{{ text }}</span>',
}

function mountDrawer(props: { open: boolean, provider: AdminAiProvider | null }) {
  return mount(AdminAiProviderDrawer, {
    props,
    global: {
      plugins: [createTestI18n()],
      stubs: {
        TxDrawer: TxDrawerStub,
        TxSelect: TxSelectStub,
        TuffSelect: TxSelectStub,
        TxInput: TxInputStub,
        TuffInput: TxInputStub,
        TxTextarea: TxTextareaStub,
        TxButton: TxButtonStub,
        TxSwitch: TxSwitchStub,
        TxAlert: TxAlertStub,
        TxTag: TxTagStub,
        TxStatusBadge: TxStatusBadgeStub,
      },
    },
  })
}

describe('AdminAiProviderDrawer', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('preserves registered metadata.adapterKey instead of sending vendor when editing an existing provider', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      provider: { id: 'prv_1' },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const existing: AdminAiProvider = {
      id: 'prv_1',
      name: 'openai-main',
      displayName: 'OpenAI Main',
      vendor: 'openai',
      endpoint: 'https://api.openai.com/v1',
      authType: 'api_key',
      status: 'enabled',
      hasCredential: true,
      capabilities: [{ capability: 'text.chat' }],
      metadata: {
        adapterKey: 'openai-compatible',
        models: ['gpt-4o-mini'],
        defaultModel: 'gpt-4o-mini',
        customExtra: 'keep-me',
      },
      quota: { requestsPerMinute: 60, requestsPerDay: 5000 },
    }

    const wrapper = mountDrawer({ open: true, provider: existing })
    expect(wrapper.find('.tx-drawer-stub').exists()).toBe(true)

    const saveBtn = wrapper.findAll('.drawer-footer button').at(1)!
    await saveBtn.trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/admin/ai/providers/prv_1')
    expect((init as RequestInit).method).toBe('PATCH')

    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.name).toBe('openai-main')
    expect(body.vendor).toBe('openai')
    expect(body.metadata.adapterKey).toBe('openai-compatible')
    expect(body.metadata.customExtra).toBe('keep-me')
    expect(body.quota).toEqual({ requestsPerMinute: 60, requestsPerDay: 5000 })
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('fetches models, tests connection with auto-detected Responses protocol, and saves resolvedProtocol', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === '/api/admin/ai/providers/models') {
        return new Response(JSON.stringify({
          models: ['gpt-5-mini', 'claude-sonnet-4-5'],
          endpoint: 'https://relay.example.com/v1/models',
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/api/admin/ai/providers/test') {
        return new Response(JSON.stringify({
          success: true,
          protocol: 'openai-responses',
          endpoint: 'https://relay.example.com/v1/responses',
          model: 'gpt-5-mini',
          latency: 142,
          output: 'pong',
          attempts: [
            { protocol: 'openai-compatible', endpoint: 'https://relay.example.com/v1/chat/completions', ok: false, status: 404, latencyMs: 30, error: 'Not Found' },
            { protocol: 'openai-responses', endpoint: 'https://relay.example.com/v1/responses', ok: true, status: 200, latencyMs: 142 },
          ],
          message: 'Connected via openai-responses (142 ms).',
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/api/admin/ai/providers') {
        return new Response(JSON.stringify({ provider: { id: 'prv_new' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('{}', { status: 500 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountDrawer({ open: true, provider: null })

    await wrapper.find('#ai-drawer-name').setValue('My Relay')
    await wrapper.find('#ai-drawer-url').setValue('https://relay.example.com/v1')
    await wrapper.find('#ai-drawer-apikey').setValue('sk-live-test')

    // 1. Fetch models
    const fetchBtn = wrapper.findAll('button').find(b => b.text().includes('拉取模型'))!
    await fetchBtn.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.ModelPicker-Item')).toHaveLength(2)
    // Toggle second model on
    await wrapper.findAll('.ModelPicker-Item input')[1]!.trigger('change')

    // 2. Run test
    const testBtn = wrapper.findAll('button').find(b => b.text().includes('测试连接'))!
    await testBtn.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Responses (/responses)')
    expect(wrapper.text()).toContain('pong')
    expect(wrapper.findAll('.TestResultCard-AttemptItem')).toHaveLength(2)

    // 3. Save provider -> sends llm-auto + resolvedProtocol: 'openai-responses' + selected models
    const saveBtn = wrapper.findAll('.drawer-footer button').at(1)!
    await saveBtn.trigger('click')
    await flushPromises()

    const saveCall = fetchMock.mock.calls.find(([url]) => url === '/api/admin/ai/providers')!
    const body = JSON.parse(String((saveCall[1] as RequestInit).body))
    expect(body.metadata.adapterKey).toBe('llm-auto')
    expect(body.metadata.resolvedProtocol).toBe('openai-responses')
    expect(body.metadata.models).toEqual(['gpt-5-mini', 'claude-sonnet-4-5'])
    expect(body.credentials).toEqual({ apiKey: 'sk-live-test' })
  })

  it('rejects partial secret_pair credentials cleanly without calling API', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountDrawer({ open: true, provider: null })
    await wrapper.find('#ai-drawer-name').setValue('Tencent MT')
    await wrapper.find('select').setValue('tencent-translation')
    await flushPromises()

    await wrapper.find('#ai-drawer-secret-id').setValue('AKID-only')
    const saveBtn = wrapper.findAll('.drawer-footer button').at(1)!
    await saveBtn.trigger('click')
    await flushPromises()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(wrapper.find('.tx-alert-stub[data-type="error"]').exists()).toBe(true)
  })
})
