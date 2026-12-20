// @vitest-environment jsdom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

enableAutoUnmount(afterEach)

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  })
}))

vi.mock('~/components/shell/ShellAccountAvatar.vue', () => ({
  default: { name: 'ShellAccountAvatar', template: '<div data-testid="account-avatar" />' }
}))

vi.mock('~/components/shell/MetaHintBadge.vue', () => ({
  default: { name: 'MetaHintBadge', template: '<span />' }
}))

vi.mock('./HomeWorkspaceContextMenu.vue', () => ({
  default: {
    name: 'HomeWorkspaceContextMenu',
    props: [
      'cwd',
      'conversationId',
      'projectName',
      'contextOccupancyTokens',
      'contextWindowTokens',
      'contextShare',
      'runtimeLabel',
      'modelLabel'
    ],
    setup() {
      const open = ref(false)
      return { open }
    },
    template: `
      <div
        data-testid="workspace-context-menu-stub"
        :data-cwd="cwd"
        :data-project-name="projectName"
        :data-occupancy="String(contextOccupancyTokens ?? '')"
        :data-window="String(contextWindowTokens ?? '')"
        :data-runtime="runtimeLabel ?? ''"
        :data-model="modelLabel ?? ''"
      >
        <div @click="open = !open"><slot name="trigger" :open="open" /></div>
        <div v-if="open" data-testid="workspace-context-popover-stub" />
      </div>
    `
  }
}))

vi.mock('./HomeSessionMetricsMenu.vue', () => ({
  default: {
    name: 'HomeSessionMetricsMenu',
    props: ['sessionMetrics', 'lastTurnMetrics', 'messageCount', 'runtimeLabel', 'modelLabel'],
    setup() {
      const open = ref(false)
      return { open }
    },
    template: `
      <div
        data-testid="session-metrics-menu-stub"
        :data-message-count="String(messageCount ?? 0)"
        :data-total-tokens="String(sessionMetrics?.totalTokens ?? '')"
        :data-last-model="lastTurnMetrics?.model ?? ''"
      >
        <div @click="open = !open"><slot name="trigger" :open="open" /></div>
        <div v-if="open" data-testid="session-metrics-popover-stub" />
      </div>
    `
  }
}))

import HomeTopBar from './HomeTopBar.vue'

describe('HomeTopBar', () => {
  it('renders dual workspace-context and session-metrics icons instead of legacy more button', async () => {
    const wrapper = mount(HomeTopBar, {
      props: {
        title: 'Header redesign',
        projectName: 'talex-touch',
        projectPath: '/workspace/talex-touch',
        workspaceCwd: '/workspace/talex-touch',
        conversationId: 'conv-42',
        messageCount: 6,
        contextOccupancyTokens: 345_000,
        contextWindowTokens: 1_000_000,
        contextShare: 35,
        runtimeLabel: 'Claude Code',
        modelLabel: 'claude-opus-4-6',
        sessionMetrics: {
          promptTokens: 18_700,
          completionTokens: 106,
          totalTokens: 18_806,
          modelCalls: 6
        },
        lastTurnMetrics: {
          promptTokens: 4_100,
          completionTokens: 118,
          totalTokens: 4_218,
          model: 'claude-opus-4-6'
        },
        canBranch: true,
        panelOpen: false
      }
    })

    // Legacy ⋯ icon is completely gone.
    expect(wrapper.find('.i-ri-more-line').exists()).toBe(false)

    // Both new icon buttons are mounted with their expected icons & testids.
    const wsBtn = wrapper.get('[data-testid="topbar-workspace-context-btn"]')
    const metricsBtn = wrapper.get('[data-testid="topbar-session-metrics-btn"]')
    expect(wsBtn.find('.i-ri-article-line').exists()).toBe(true)
    expect(metricsBtn.find('.i-ri-bar-chart-box-line').exists()).toBe(true)

    // Props forward cleanly to both menus.
    const wsMenu = wrapper.get('[data-testid="workspace-context-menu-stub"]')
    expect(wsMenu.attributes('data-cwd')).toBe('/workspace/talex-touch')
    expect(wsMenu.attributes('data-occupancy')).toBe('345000')
    expect(wsMenu.attributes('data-window')).toBe('1000000')
    expect(wsMenu.attributes('data-runtime')).toBe('Claude Code')
    expect(wsMenu.attributes('data-model')).toBe('claude-opus-4-6')

    const metricsMenu = wrapper.get('[data-testid="session-metrics-menu-stub"]')
    expect(metricsMenu.attributes('data-message-count')).toBe('6')
    expect(metricsMenu.attributes('data-total-tokens')).toBe('18806')
    expect(metricsMenu.attributes('data-last-model')).toBe('claude-opus-4-6')

    // Clicking each icon opens its popover and marks the trigger active.
    await wsBtn.trigger('click')
    await nextTick()
    expect(wsBtn.classes()).toContain('is-active')
    expect(wrapper.find('[data-testid="workspace-context-popover-stub"]').exists()).toBe(true)

    await metricsBtn.trigger('click')
    await nextTick()
    expect(metricsBtn.classes()).toContain('is-active')
    expect(wrapper.find('[data-testid="session-metrics-popover-stub"]').exists()).toBe(true)

    // Branch and panel toggle still emit expected events.
    await wrapper.get('button[aria-label="home.workspace.fork.conversation"]').trigger('click')
    await wrapper.get('button[aria-label="home.openPanel"]').trigger('click')
    expect(wrapper.emitted('branch')).toHaveLength(1)
    expect(wrapper.emitted('toggle-panel')).toHaveLength(1)
  })
})
