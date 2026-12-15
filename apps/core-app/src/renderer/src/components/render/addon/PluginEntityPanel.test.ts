// @vitest-environment jsdom
import type { TuffItem } from '@talex-touch/utils'
import type { PluginEntitySnapshot } from '../../../../../shared/plugin-entity'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h, inject, provide } from 'vue'
import { PLUGIN_ENTITY_ACTION_IDS as actions } from '../../../../../shared/plugin-entity'
import PluginEntityPanel from './PluginEntityPanel.vue'

const transportState = vi.hoisted(() => ({
  send: vi.fn()
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: { value: 'zh-CN' } })
}))
vi.mock('~/modules/platform/renderer-platform', () => ({
  getCurrentRendererPlatformState: () => ({ isMac: false })
}))
vi.mock('@talex-touch/utils/env', () => ({
  isElectronRenderer: () => true
}))
vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({ send: transportState.send })
}))
vi.mock('@talex-touch/tuffex/alert', () => ({
  TxAlert: {
    props: ['type', 'title', 'message'],
    template:
      '<div class="tx-alert-stub" :data-alert-type="type"><span v-if="title">{{ title }}</span><span v-if="message">{{ message }}</span><slot /></div>'
  }
}))
vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    props: ['disabled', 'loading'],
    emits: ['click'],
    template:
      '<button type="button" :disabled="disabled" @click="$emit(\'click\', $event)"><slot /></button>'
  }
}))
vi.mock('@talex-touch/tuffex/card-item', () => ({
  TxCardItem: {
    props: ['title', 'description', 'clickable', 'disabled'],
    emits: ['click'],
    template:
      '<div class="tx-card-item-stub" :data-disabled="String(Boolean(disabled))" @click="!disabled && clickable && $emit(\'click\', $event)"><slot name="avatar" /><span>{{ title }}</span><span>{{ description }}</span><slot name="right" /></div>'
  }
}))
vi.mock('@talex-touch/tuffex/icon', () => ({ TxIcon: { template: '<i />' } }))
vi.mock('@talex-touch/tuffex/markdown-view', () => ({
  TxMarkdownView: {
    props: ['content'],
    template: '<article class="tx-markdown-stub">{{ content }}</article>'
  }
}))
vi.mock('@talex-touch/tuffex/scroll', () => ({ TxScroll: { template: '<div><slot /></div>' } }))
vi.mock('@talex-touch/tuffex/skeleton', () => ({
  TxSkeleton: { template: '<div class="tx-skeleton-stub" />' }
}))
vi.mock('@talex-touch/tuffex/status-badge', () => ({
  TxStatusBadge: {
    props: ['status', 'text'],
    template: '<span class="tx-status-badge-stub" :data-tone="status">{{ text }}</span>'
  }
}))
vi.mock('@talex-touch/tuffex/tag', () => ({
  TxTag: {
    props: ['label'],
    template: '<span class="tx-tag-stub">{{ label }}</span>'
  }
}))
vi.mock('@talex-touch/tuffex/tabs', () => {
  const TAB_CTX = Symbol('tab-ctx')
  return {
    TxTabs: {
      name: 'TxTabs',
      props: { modelValue: { type: String, default: '' } },
      emits: ['update:modelValue'],
      setup(
        props: { modelValue: string },
        {
          emit,
          slots
        }: {
          emit: (event: 'update:modelValue', value: string) => void
          slots: { default?: () => unknown }
        }
      ) {
        provide(TAB_CTX, {
          isActive: (name: string) => props.modelValue === name,
          select: (name: string) => emit('update:modelValue', name)
        })
        return () => h('div', { class: 'tx-tabs-stub' }, slots.default?.() as never)
      }
    },
    TxTabItem: {
      name: 'TxTabItem',
      props: { name: { type: String, required: true } },
      setup(
        props: { name: string },
        { slots }: { slots: { name?: () => unknown; default?: () => unknown } }
      ) {
        const ctx = inject<{ isActive: (name: string) => boolean; select: (name: string) => void }>(
          TAB_CTX
        )!
        return () =>
          h('div', { class: 'tx-tab-item-stub', 'data-tab-name': props.name }, [
            h(
              'button',
              {
                type: 'button',
                'data-tab-trigger': props.name,
                onClick: () => ctx.select(props.name)
              },
              slots.name?.() as never
            ),
            ctx.isActive(props.name)
              ? h('div', { class: 'tx-tab-panel-stub' }, slots.default?.() as never)
              : null
          ])
      }
    }
  }
})

let wrapper: VueWrapper | undefined

beforeEach(() => {
  transportState.send.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

function entityItem(overrides: Partial<PluginEntitySnapshot> = {}): TuffItem {
  return {
    id: 'plugin-entity:notes',
    kind: 'plugin',
    source: { id: 'plugin-entities', type: 'system' },
    render: { mode: 'default', basic: { title: 'Notes' } },
    actions: [
      { id: actions.runFeature, type: 'execute', label: 'Run feature' },
      { id: actions.disable, type: 'execute', label: 'Disable' },
      { id: actions.reload, type: 'execute', label: 'Reload' },
      { id: actions.openFolder, type: 'execute', label: 'Open folder' },
      { id: actions.openDetail, type: 'execute', label: 'Open detail' }
    ],
    meta: {
      extension: {
        pluginEntity: {
          name: 'notes',
          displayName: 'Notes',
          version: '1.0.0',
          description: 'Quick notes plugin',
          dev: false,
          hasReadme: false,
          state: 'enabled',
          primaryAction: actions.runFeature,
          features: [],
          ...overrides
        }
      }
    }
  } as TuffItem
}

describe('installed plugin inspection pane', () => {
  it('deduplicates header identity and updates status badge and problem alert when the row changes', async () => {
    wrapper = mount(PluginEntityPanel, {
      props: { item: entityItem({ name: 'touch-image', displayName: 'touch-image' }) }
    })
    expect(wrapper.get('.PluginEntityPanel-Meta').text()).toContain(
      'corebox.pluginEntity.installedPlugin'
    )
    expect(wrapper.get('.PluginEntityPanel-Meta').text()).not.toContain('touch-image')
    expect(wrapper.get('[data-state]').attributes('data-state')).toBe('enabled')
    expect(wrapper.find('[data-alert-type="error"]').exists()).toBe(false)

    await wrapper.setProps({
      item: entityItem({
        name: 'touch-image',
        displayName: 'Image Tools',
        state: 'failed',
        primaryAction: actions.reload,
        problem: { type: 'error', code: 'LOADER_FATAL', message: 'Broken entry' }
      })
    })
    expect(wrapper.get('.PluginEntityPanel-Meta').text()).toContain('touch-image')
    expect(wrapper.get('[data-state]').attributes('data-state')).toBe('failed')
    expect(wrapper.get('[data-alert-type="error"]').text()).toContain('Broken entry')
  })

  it('offers Run only for executable feature rows and emits the selected feature, not the plugin entity', async () => {
    const runnable = {
      id: 'notes/write',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: 'Write' } }
    } as TuffItem
    wrapper = mount(PluginEntityPanel, {
      props: {
        item: entityItem({
          features: [
            { id: 'write', name: 'Write', desc: '', item: runnable },
            { id: 'unavailable', name: 'Unavailable', desc: '' }
          ]
        })
      }
    })
    expect(wrapper.get('[data-plugin-entity-feature="unavailable"]').find('button').exists()).toBe(
      false
    )
    await wrapper.get('[data-plugin-entity-feature="write"] button').trigger('click')
    expect(wrapper.emitted('runFeature')).toEqual([[runnable]])

    await wrapper.setProps({
      item: entityItem({
        state: 'disabled',
        primaryAction: actions.enable,
        features: [{ id: 'write', name: 'Write', desc: '' }]
      })
    })
    expect(wrapper.get('[data-plugin-entity-feature="write"]').find('button').exists()).toBe(false)
    expect(
      wrapper
        .get('[data-plugin-entity-feature="write"] .tx-card-item-stub')
        .attributes('data-disabled')
    ).toBe('true')
    expect(wrapper.find('[data-alert-type="info"]').exists()).toBe(true)
  })

  it('shows the README tab only when hasReadme is true, fetches lazily, and drops stale responses on plugin switch', async () => {
    wrapper = mount(PluginEntityPanel, { props: { item: entityItem({ hasReadme: false }) } })
    expect(wrapper.find('[data-tab-trigger="readme"]').exists()).toBe(false)
    expect(transportState.send).not.toHaveBeenCalled()

    const firstFetch = Promise.withResolvers<{ readme: string }>()
    transportState.send.mockReturnValueOnce(firstFetch.promise)

    await wrapper.setProps({
      item: entityItem({ name: 'touch-image', displayName: 'touch-image', hasReadme: true })
    })
    expect(wrapper.find('[data-tab-trigger="readme"]').exists()).toBe(true)
    expect(transportState.send).not.toHaveBeenCalled()

    await wrapper.get('[data-tab-trigger="readme"]').trigger('click')
    expect(transportState.send).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.tx-skeleton-stub').exists()).toBe(true)

    // Switch to another plugin before the first README resolves: stale response must be dropped.
    await wrapper.setProps({
      item: entityItem({ name: 'touch-notes', displayName: 'touch-notes', hasReadme: true })
    })
    firstFetch.resolve({ readme: '# Stale README' })
    await flushPromises()
    expect(wrapper.find('.tx-markdown-stub').exists()).toBe(false)

    // Opening README on the new plugin loads its own README cleanly.
    transportState.send.mockResolvedValueOnce({ readme: '# Touch Notes\n\nHello' })
    await wrapper.get('[data-tab-trigger="readme"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.tx-markdown-stub').text()).toBe('# Touch Notes\n\nHello')
  })

  it('invalidates cached README when the same plugin snapshot is replaced and allows mouse selection in README body', async () => {
    transportState.send.mockResolvedValueOnce({ readme: '# v1 README' })
    wrapper = mount(PluginEntityPanel, {
      props: {
        item: entityItem({
          name: 'touch-image',
          displayName: 'touch-image',
          version: '1.0.0',
          hasReadme: true
        })
      }
    })

    await wrapper.get('[data-tab-trigger="readme"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.tx-markdown-stub').text()).toBe('# v1 README')

    // Mouse-down inside README body keeps default selection behavior; tab trigger keeps preventDefault.
    const readmeEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    wrapper.get('.PluginEntityPanel-ReadmeBody').element.dispatchEvent(readmeEvent)
    expect(readmeEvent.defaultPrevented).toBe(false)

    const tabEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    wrapper.get('[data-tab-trigger="features"]').element.dispatchEvent(tabEvent)
    expect(tabEvent.defaultPrevented).toBe(true)

    // Reloading the same plugin while on the README tab immediately fetches the updated README.
    const reloadFetch = Promise.withResolvers<{ readme: string }>()
    transportState.send.mockReturnValueOnce(reloadFetch.promise)
    await wrapper.setProps({
      item: entityItem({
        name: 'touch-image',
        displayName: 'touch-image',
        version: '1.0.1',
        hasReadme: true
      })
    })
    expect(transportState.send).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.tx-skeleton-stub').exists()).toBe(true)

    // A second snapshot replacement before the first reload finishes drops the stale response.
    transportState.send.mockResolvedValueOnce({ readme: '# v1.0.2 README' })
    await wrapper.setProps({
      item: entityItem({
        name: 'touch-image',
        displayName: 'touch-image',
        version: '1.0.2',
        hasReadme: true
      })
    })
    reloadFetch.resolve({ readme: '# Stale v1.0.1 README' })
    await flushPromises()
    expect(wrapper.get('.tx-markdown-stub').text()).toBe('# v1.0.2 README')
  })

  it('draws no panel for a malformed IPC snapshot', () => {
    const item = entityItem()
    item.meta!.extension!.pluginEntity = {
      name: 'notes',
      state: 'enabled',
      primaryAction: actions.runFeature,
      features: [null]
    }
    wrapper = mount(PluginEntityPanel, { props: { item } })
    expect(wrapper.find('.PluginEntityPanel').exists()).toBe(false)
    expect(wrapper.findAll('button')).toEqual([])
  })

  it('renders feature and plugin shortcuts cleanly in the features tab without extra IPC', () => {
    const runnable = {
      id: 'clipboard-history/clipboard-history',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin' },
      render: { mode: 'default', basic: { title: 'Clipboard History' } }
    } as TuffItem
    wrapper = mount(PluginEntityPanel, {
      props: {
        item: entityItem({
          name: 'clipboard-history',
          displayName: 'clipboard-history',
          features: [
            {
              id: 'clipboard-history',
              name: 'Clipboard History',
              desc: 'View clipboard history',
              shortcut: { accelerator: 'Alt+V', state: 'active' },
              item: runnable
            }
          ],
          shortcuts: [
            {
              id: 'clipboard-history.paste-plain',
              label: 'Paste plain text',
              accelerator: 'CommandOrControl+Shift+V',
              state: 'conflict'
            }
          ]
        })
      }
    })

    const featureKbd = wrapper.get('[data-plugin-entity-feature="clipboard-history"] kbd')
    expect(featureKbd.text()).toBe('Alt+V')
    expect(featureKbd.attributes('data-shortcut-state')).toBe('active')

    const pluginShortcutRow = wrapper.get(
      '[data-plugin-entity-shortcut="clipboard-history.paste-plain"]'
    )
    expect(pluginShortcutRow.text()).toContain('Paste plain text')
    const pluginKbd = pluginShortcutRow.get('kbd')
    expect(pluginKbd.text()).toBe('Ctrl+Shift+V')
    expect(pluginKbd.attributes('data-shortcut-state')).toBe('conflict')
    expect(transportState.send).not.toHaveBeenCalled()
  })
})
