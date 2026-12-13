// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import StoreInstallButton from './StoreInstallButton.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) =>
      ({
        'store.install': '安装',
        'store.upgrade': '升级',
        'store.installed': '已安装',
        'store.installation.status.queued': '排队中',
        'store.installation.status.downloading': '下载中'
      })[key] ?? key
  })
}))

vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    name: 'TxButton',
    props: [
      'variant',
      'type',
      'size',
      'title',
      'disabled',
      'loading',
      'progress',
      'showProgress',
      'status',
      'icon'
    ],
    template:
      '<button type="button" class="tx-button-stub" :data-progress="progress" :data-show-progress="String(showProgress)" :data-type="type" :data-size="size" :data-icon="icon" :disabled="disabled"><slot /></button>'
  }
}))

describe('StoreInstallButton', () => {
  it('renders pure percentage without "下载中" text during downloading', () => {
    const wrapper = mount(StoreInstallButton, {
      props: {
        pluginName: 'touch-music',
        installTask: {
          taskId: 't1',
          stage: 'downloading',
          progress: 21
        } as never
      }
    })

    const btn = wrapper.get('button.tx-button-stub')
    expect(btn.text().trim()).toBe('21%')
    expect(btn.text()).not.toContain('下载中')
    expect(btn.attributes('data-progress')).toBe('21')
    expect(btn.attributes('data-show-progress')).toBe('false')
    expect(btn.classes()).toContain('is-mini')
    expect(btn.classes()).toContain('is-downloading')
  })

  it('uses the same mini pill StoreInstallButton structure for queued and install/upgrade states', () => {
    const queued = mount(StoreInstallButton, {
      props: {
        pluginName: 'touch-intelligence',
        installTask: {
          taskId: 't2',
          stage: 'queued'
        } as never
      }
    })
    const upgrade = mount(StoreInstallButton, {
      props: {
        pluginName: 'touch-snippets',
        isInstalled: true,
        hasUpgrade: true
      }
    })

    const queuedBtn = queued.get('button.tx-button-stub')
    const upgradeBtn = upgrade.get('button.tx-button-stub')

    expect(queuedBtn.text().trim()).toBe('排队中')
    expect(upgradeBtn.text().trim()).toBe('升级')
    expect(queuedBtn.attributes('data-size')).toBe(upgradeBtn.attributes('data-size'))
    expect(queuedBtn.attributes('data-type')).toBe('primary')
    expect(upgradeBtn.attributes('data-type')).toBe('primary')
    expect(queuedBtn.classes()).toContain('is-mini')
    expect(upgradeBtn.classes()).toContain('is-mini')
  })
})
