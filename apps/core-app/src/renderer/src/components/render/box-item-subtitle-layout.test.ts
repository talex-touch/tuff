// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TuffItem, TuffRender } from '@talex-touch/utils'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import BoxItem from './BoxItem.vue'
import ItemSubtitle from './ItemSubtitle.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, fallback?: string) => fallback ?? key
  })
}))

vi.mock('~/modules/openers', () => ({
  getOpenerByExtension: vi.fn(() => null),
  useOpenerAutoResolve: vi.fn()
}))

vi.mock('@talex-touch/tuffex/icon', () => ({
  TxIcon: {
    name: 'TxIcon',
    props: ['icon', 'colorful', 'size', 'alt', 'empty', 'name'],
    template: '<span class="tx-icon-stub" />'
  }
}))

const DIR = path.dirname(fileURLToPath(import.meta.url))

function createAppItem(subtitle?: string): { item: TuffItem; render: TuffRender } {
  const render: TuffRender = {
    mode: 'default',
    basic: {
      title: '密码',
      ...(subtitle !== undefined ? { subtitle } : {}),
      icon: { type: 'class', value: 'i-ri-apps-line' }
    }
  } as TuffRender

  const item: TuffItem = {
    id: 'app-provider:/System/Applications/Passwords.app',
    source: { type: 'application', id: 'app-provider', name: 'Applications' },
    kind: 'app',
    render,
    meta: {}
  } as TuffItem

  return { item, render }
}

describe('BoxItem title & subtitle vertical alignment', () => {
  it('resets h5 default margin and centers BoxItem__content so titles align with icons and subtitles are not clipped', () => {
    const source = readFileSync(path.join(DIR, 'BoxItem.vue'), 'utf8')
    expect(source).toMatch(
      /\.BoxItem__content\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*justify-content:\s*center;/s
    )
    expect(source).toMatch(/\.BoxItemTitle\s*\{[^}]*margin:\s*0;/s)
  })

  it('omits empty ItemSubtitle markup when an item has no subtitle, file info, or recommendation badge', () => {
    const { item, render } = createAppItem('')
    const wrapper = mount(BoxItem, {
      props: { item, active: false, render }
    })

    expect(wrapper.find('.BoxItem__content').element.children).toHaveLength(1)
    expect(wrapper.find('.BoxItemTitle').text()).toBe('密码')
  })

  it('omits whitespace-only subtitles in ItemSubtitle', () => {
    const { item, render } = createAppItem('   ')
    const wrapper = mount(ItemSubtitle, {
      props: { item, render }
    })

    expect(wrapper.find('div').exists()).toBe(false)
  })

  it('renders ItemSubtitle when a subtitle is present', () => {
    const { item, render } = createAppItem('/System/Applications/Passwords.app')
    const wrapper = mount(BoxItem, {
      props: { item, active: false, render }
    })

    expect(wrapper.find('.BoxItem__content').element.children).toHaveLength(2)
    expect(wrapper.text()).toContain('/System/Applications/Passwords.app')
  })
})
