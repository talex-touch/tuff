import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { TX_PAGE_HEADER_DEFAULTS, TX_PAGE_HEADER_VARIANTS, TxPageHeader } from '../index'

describe('txPageHeader', () => {
  it('exports Kumo-style spacing variants and defaults', () => {
    expect(TX_PAGE_HEADER_DEFAULTS).toEqual({ spacing: 'base' })
    expect(Object.keys(TX_PAGE_HEADER_VARIANTS.spacing)).toEqual(['compact', 'base', 'relaxed'])
  })

  it('renders breadcrumbs, title, description, meta, actions, and tabs', () => {
    const wrapper = mount(TxPageHeader, {
      props: {
        title: 'Team settings',
        description: 'Configure workspace roles and SSO.',
        spacing: 'relaxed',
        bordered: true,
        headingLevel: 2,
      },
      slots: {
        breadcrumbs: '<span>Workspace / Settings</span>',
        actions: '<button type="button">Save changes</button>',
        tabs: '<div role="tablist">General</div>',
        default: '<span class="badge">Pro plan</span>',
      },
    })

    const header = wrapper.find('header.tx-page-header')
    expect(header.classes()).toContain('tx-page-header--spacing-relaxed')
    expect(header.classes()).toContain('tx-page-header--bordered')
    expect(header.attributes('data-spacing')).toBe('relaxed')

    expect(wrapper.find('nav[aria-label="Breadcrumb"]').text()).toContain('Workspace / Settings')
    expect(wrapper.find('h2.tx-page-header__title').text()).toBe('Team settings')
    expect(wrapper.find('p.tx-page-header__description').text()).toBe('Configure workspace roles and SSO.')
    expect(wrapper.find('.tx-page-header__meta .badge').text()).toBe('Pro plan')
    expect(wrapper.find('.tx-page-header__actions button').text()).toBe('Save changes')
    expect(wrapper.find('.tx-page-header__tabs [role="tablist"]').text()).toBe('General')
  })

  it('omits optional landmarks when slots are unused and registers via install()', () => {
    const wrapper = mount(TxPageHeader, {
      props: {
        title: 'Overview',
        spacing: 'compact',
      },
    })

    expect(wrapper.find('h1.tx-page-header__title').text()).toBe('Overview')
    expect(wrapper.find('.tx-page-header__breadcrumbs').exists()).toBe(false)
    expect(wrapper.find('.tx-page-header__actions').exists()).toBe(false)
    expect(wrapper.find('.tx-page-header__tabs').exists()).toBe(false)

    const app = { component: vi.fn() }
    TxPageHeader.install?.(app as any)
    expect(app.component).toHaveBeenCalledWith('TxPageHeader', TxPageHeader)
  })
})
