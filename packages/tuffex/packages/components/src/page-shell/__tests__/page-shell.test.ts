import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { TX_PAGE_SHELL_DEFAULTS, TX_PAGE_SHELL_VARIANTS, TxPageShell } from '../index'

describe('txPageShell', () => {
  it('exports Kumo-style variant schema and defaults', () => {
    expect(TX_PAGE_SHELL_DEFAULTS).toEqual({ maxWidth: 'xl', padding: 'md' })
    expect(Object.keys(TX_PAGE_SHELL_VARIANTS.maxWidth)).toEqual(['sm', 'md', 'lg', 'xl', '2xl', 'full'])
    expect(Object.keys(TX_PAGE_SHELL_VARIANTS.padding)).toEqual(['none', 'sm', 'md', 'lg'])
  })

  it('renders built-in header, landmarks, and all slots with semantic elements', () => {
    const wrapper = mount(TxPageShell, {
      props: {
        title: 'API tokens',
        description: 'Manage programmatic credentials.',
        maxWidth: 'lg',
        padding: 'lg',
        navLabel: 'Settings sections',
        asideLabel: 'Token summary',
      },
      slots: {
        actions: '<button type="button">Create token</button>',
        filters: '<input placeholder="Filter tokens" />',
        nav: '<a href="#general">General</a>',
        default: '<div class="main-content">Table</div>',
        aside: '<div class="aside-content">Help</div>',
        footer: '<span>Updated just now</span>',
      },
    })

    const root = wrapper.find('.tx-page-shell')
    expect(root.classes()).toContain('tx-page-shell--max-lg')
    expect(root.classes()).toContain('tx-page-shell--pad-lg')
    expect(root.classes()).toContain('tx-page-shell--has-nav')
    expect(root.classes()).toContain('tx-page-shell--has-aside')
    expect(root.attributes('style')).toContain('--tx-page-shell-max-width: 1200px')

    expect(wrapper.find('header h1.tx-page-shell__title').text()).toBe('API tokens')
    expect(wrapper.find('header p.tx-page-shell__description').text()).toBe('Manage programmatic credentials.')
    expect(wrapper.find('.tx-page-shell__actions button').text()).toBe('Create token')
    expect(wrapper.find('.tx-page-shell__filters input').exists()).toBe(true)
    expect(wrapper.find('nav[aria-label="Settings sections"]').text()).toContain('General')
    expect(wrapper.find('main .main-content').text()).toBe('Table')
    expect(wrapper.find('aside[aria-label="Token summary"] .aside-content').text()).toBe('Help')
    expect(wrapper.find('footer').text()).toBe('Updated just now')
  })

  it('supports custom #header slot, custom maxWidth, and padded=false', () => {
    const wrapper = mount(TxPageShell, {
      props: {
        title: 'Ignored when #header is provided',
        maxWidth: 960,
        padded: false,
      },
      slots: {
        header: '<div class="custom-header">Custom Header</div>',
        default: '<p>Body</p>',
      },
    })

    const root = wrapper.find('.tx-page-shell')
    expect(root.attributes('data-padding')).toBe('none')
    expect(root.classes()).toContain('tx-page-shell--pad-none')
    expect(root.attributes('style')).toContain('--tx-page-shell-max-width: 960px')
    expect(wrapper.find('.custom-header').text()).toBe('Custom Header')
    expect(wrapper.find('.tx-page-shell__title').exists()).toBe(false)
  })

  it('registers through install()', () => {
    const app = { component: vi.fn() }
    TxPageShell.install?.(app as any)
    expect(app.component).toHaveBeenCalledWith('TxPageShell', TxPageShell)
  })
})
