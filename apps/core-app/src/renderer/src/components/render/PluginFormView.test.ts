// @vitest-environment jsdom
import type { TuffFormSpec } from '@talex-touch/utils/core-box'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { COREBOX_PLUGIN_UI_FORM_SUBMIT_CHANNEL } from '~/modules/plugin/plugin-declarative-ui-events'
import PluginFormView from './PluginFormView.vue'

const sendMock = vi.fn(async () => ({ ok: true, result: { saved: true } }))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: sendMock
  })
}))

vi.mock('@talex-touch/tuffex/scroll', () => ({
  TxScroll: {
    name: 'TxScroll',
    template: '<div class="tx-scroll-stub"><slot /></div>'
  }
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

const sampleForm: TuffFormSpec = {
  kind: 'form',
  id: 'add-totp',
  title: 'Add 2FA Account',
  subtitle: 'Credentials are stored encrypted.',
  submitLabel: 'Save Account',
  fields: [
    { key: 'issuer', type: 'text', title: 'Issuer', required: true },
    { key: 'secretKey', type: 'secret', title: 'Base32 Secret', required: true },
    { key: 'period', type: 'number', title: 'Period', min: 15, max: 120, default: 30 },
    {
      key: 'algorithm',
      type: 'select',
      title: 'Algorithm',
      default: 'SHA1',
      options: [
        { label: 'SHA1', value: 'SHA1' },
        { label: 'SHA256', value: 'SHA256' }
      ]
    },
    { key: 'pin', type: 'boolean', title: 'Pin to top', default: true },
    { key: 'notes', type: 'textarea', title: 'Notes', maxLength: 50 }
  ]
}

describe('PluginFormView', () => {
  beforeEach(() => {
    sendMock.mockReset()
    sendMock.mockResolvedValue({ ok: true, result: { saved: true } })
  })

  it('masks secret input by default, supports show/hide eye toggle, and validates required fields', async () => {
    const wrapper = mount(PluginFormView, {
      props: {
        form: sampleForm,
        pluginName: 'touch-totp-vault',
        featureId: 'totp-add'
      }
    })

    const secretInput = wrapper.get('[data-form-field="secretKey"] input')
    expect(secretInput.attributes('type')).toBe('password')
    expect(secretInput.attributes('autocomplete')).toBe('new-password')

    await wrapper.get('[data-testid="secret-toggle-secretKey"]').trigger('click')
    expect(wrapper.get('[data-form-field="secretKey"] input').attributes('type')).toBe('text')

    await wrapper.get('[data-testid="secret-toggle-secretKey"]').trigger('click')
    expect(wrapper.get('[data-form-field="secretKey"] input').attributes('type')).toBe('password')

    // Submitting with empty required fields blocks IPC and shows field errors
    await wrapper.get('form').trigger('submit')
    expect(sendMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="field-error-issuer"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="field-error-secretKey"]').exists()).toBe(true)

    wrapper.unmount()
  })

  it('submits valid values via corebox:plugin-ui:form-submit on Cmd+Enter and cancels on Esc', async () => {
    const wrapper = mount(PluginFormView, {
      props: {
        form: sampleForm,
        pluginName: 'touch-totp-vault',
        featureId: 'totp-add'
      }
    })

    await wrapper.get('[data-form-field="issuer"] input').setValue('GitHub')
    await wrapper.get('[data-form-field="secretKey"] input').setValue('JBSWY3DPEHPK3PXP')

    await wrapper.get('.PluginFormView').trigger('keydown', { key: 'Enter', metaKey: true })
    await nextTick()

    expect(sendMock).toHaveBeenCalledTimes(1)
    const [eventDef, payload] = sendMock.mock.calls[0] as unknown as [
      { toEventName: () => string },
      Record<string, unknown>
    ]
    expect(eventDef.toEventName()).toBe(COREBOX_PLUGIN_UI_FORM_SUBMIT_CHANNEL)
    expect(payload).toEqual({
      pluginName: 'touch-totp-vault',
      featureId: 'totp-add',
      formId: 'add-totp',
      values: {
        issuer: 'GitHub',
        secretKey: 'JBSWY3DPEHPK3PXP',
        period: 30,
        algorithm: 'SHA1',
        pin: true,
        notes: ''
      }
    })
    expect(wrapper.emitted('submitted')).toHaveLength(1)

    await wrapper.get('.PluginFormView').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('cancel')).toHaveLength(1)

    wrapper.unmount()
  })
})
