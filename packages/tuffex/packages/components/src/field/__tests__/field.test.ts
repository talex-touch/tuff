import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { useTxFormField } from '../../../../utils/form-field'
import { TX_FIELD_DEFAULTS, TX_FIELD_VARIANTS, TxField } from '../index'

const TestControl = defineComponent({
  name: 'TestControl',
  setup() {
    const field = useTxFormField('input')
    return () => h('input', {
      class: 'test-control',
      ...(field?.attrs() ?? {}),
    })
  },
})

const TestGroupControl = defineComponent({
  name: 'TestGroupControl',
  setup() {
    const field = useTxFormField('group')
    return () => h('div', {
      role: 'radiogroup',
      class: 'test-group-control',
      ...(field?.attrs() ?? {}),
    })
  },
})

describe('txField', () => {
  it('exports Kumo-style variant schema and canonical defaults', () => {
    expect(TX_FIELD_DEFAULTS).toEqual({
      validation: 'default',
      size: 'md',
      layout: 'stacked',
    })
    expect(Object.keys(TX_FIELD_VARIANTS.validation)).toEqual(['default', 'error', 'warning', 'success'])
    expect(Object.keys(TX_FIELD_VARIANTS.size)).toEqual(['xs', 'sm', 'md', 'lg'])
  })

  it('auto-generates accessible id, label binding, and aria-describedby via scoped slot and TX_FORM_FIELD_KEY', () => {
    const wrapper = mount(TxField, {
      props: {
        label: 'Workspace slug',
        required: true,
        hint: 'Lowercase letters and hyphens only.',
        error: 'Slug is already taken.',
      },
      slots: {
        default: () => h(TestControl),
      },
    })

    const root = wrapper.find('.tx-field')
    expect(root.attributes('data-validation')).toBe('error')
    expect(root.classes()).toContain('tx-field--validation-error')

    const label = wrapper.find('label.tx-field__label')
    const input = wrapper.find('input.test-control')
    const hint = wrapper.find('p.tx-field__hint')
    const error = wrapper.find('p.tx-field__message')

    const controlId = input.attributes('id')
    expect(controlId).toBeTruthy()
    expect(label.attributes('for')).toBe(controlId)
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(input.attributes('required')).toBeDefined()

    const describedBy = input.attributes('aria-describedby')
    expect(describedBy).toContain(error.attributes('id'))
    expect(describedBy).toContain(hint.attributes('id'))
    expect(error.attributes('role')).toBe('alert')
    expect(error.attributes('aria-live')).toBe('assertive')
    expect(wrapper.find('.tx-field__sr-only').text()).toBe('required')
  })

  it('respects explicit forId, scoped slot props, warning/success validation, and controlFirst layout', () => {
    const wrapper = mount(TxField, {
      props: {
        label: 'Enable automatic backups',
        forId: 'backup-toggle',
        hint: 'Runs nightly at 02:00 UTC.',
        error: 'Backup target is nearly full.',
        validation: 'warning',
        controlFirst: true,
        size: 'sm',
      },
      slots: {
        default: (slotProps: any) => h('input', {
          'type': 'checkbox',
          'class': 'raw-checkbox',
          'id': slotProps.id,
          'aria-describedby': slotProps.describedBy,
          'aria-invalid': slotProps.invalid || undefined,
        }),
      },
    })

    const root = wrapper.find('.tx-field')
    expect(root.classes()).toContain('tx-field--control-first')
    expect(root.classes()).toContain('tx-field--validation-warning')
    expect(root.classes()).toContain('tx-field--size-sm')
    expect(root.attributes('data-validation')).toBe('warning')

    const checkbox = wrapper.find('input.raw-checkbox')
    expect(checkbox.attributes('id')).toBe('backup-toggle')
    expect(wrapper.find('label').attributes('for')).toBe('backup-toggle')
    expect(checkbox.attributes('aria-invalid')).toBeUndefined()
    expect(checkbox.attributes('aria-describedby')).toBe('backup-toggle-error backup-toggle-hint')
    expect(wrapper.find('.tx-field__message').attributes('role')).toBe('status')
    expect(wrapper.find('.tx-field__message').attributes('aria-live')).toBe('polite')
    // Control sits before label in DOM order when controlFirst is true
    const inlineRowChildren = wrapper.find('.tx-field__inline-row').element.children
    expect(inlineRowChildren[0]?.classList.contains('tx-field__control')).toBe(true)
    expect(inlineRowChildren[1]?.classList.contains('tx-field__inline-meta')).toBe(true)
  })

  it('omits label[for] and links via aria-labelledby when adopted by a group control', async () => {
    const wrapper = mount(TxField, {
      props: {
        label: 'Billing interval',
        required: true,
      },
      slots: {
        default: () => h(TestGroupControl),
      },
    })

    await nextTick()

    const label = wrapper.find('label.tx-field__label')
    const group = wrapper.find('[role="radiogroup"].test-group-control')
    expect(label.attributes('for')).toBeUndefined()
    expect(group.attributes('aria-labelledby')).toBe(label.attributes('id'))
    expect(group.attributes('aria-required')).toBe('true')
  })

  it('registers through install()', () => {
    const app = { component: vi.fn() }
    TxField.install?.(app as any)
    expect(app.component).toHaveBeenCalledWith('TxField', TxField)
  })
})
