// @vitest-environment jsdom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

enableAutoUnmount(afterEach)

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('@talex-touch/tuffex/dropdown-menu', () => ({
  TxDropdownMenu: {
    name: 'TxDropdownMenu',
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template: `
      <div class="tx-dropdown-stub" :data-open="String(Boolean(modelValue))">
        <div class="tx-dropdown-trigger" @click="$emit('update:modelValue', !modelValue)">
          <slot name="trigger" />
        </div>
        <div v-if="modelValue" class="tx-dropdown-panel">
          <slot />
        </div>
      </div>
    `
  }
}))

vi.mock('@talex-touch/intelligence-uikit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/intelligence-uikit')>()
  return {
    ...actual,
    TxAiTurnMetricsCard: {
      name: 'TxAiTurnMetricsCard',
      props: ['metrics', 'sessionMetrics', 'labels'],
      template: `
        <div
          data-testid="tx-ai-turn-metrics-card"
          :data-has-session="String(Boolean(sessionMetrics))"
          :data-has-last="String(Boolean(metrics))"
          :data-session-tab="labels?.sessionTotalTab"
        />
      `
    }
  }
})

import HomeSessionMetricsMenu from './HomeSessionMetricsMenu.vue'

describe('HomeSessionMetricsMenu', () => {
  it('renders TxAiTurnMetricsCard directly when session or turn metrics exist', async () => {
    const wrapper = mount(HomeSessionMetricsMenu, {
      props: {
        sessionMetrics: {
          promptTokens: 18_700,
          completionTokens: 106,
          totalTokens: 18_806,
          cacheReadTokens: 9_300,
          modelCalls: 6
        },
        lastTurnMetrics: {
          promptTokens: 4_100,
          completionTokens: 118,
          totalTokens: 4_218,
          model: 'claude-opus-4-6',
          provider: 'claude-config'
        },
        messageCount: 12
      }
    })

    await wrapper.get('[data-testid="session-metrics-trigger"]').trigger('click')
    await nextTick()

    const card = wrapper.get('[data-testid="tx-ai-turn-metrics-card"]')
    expect(card.attributes('data-has-session')).toBe('true')
    expect(card.attributes('data-has-last')).toBe('true')
    expect(card.attributes('data-session-tab')).toBe(
      'home.workspace.activity.metrics.sessionTotalTab'
    )
    expect(wrapper.find('[data-testid="session-metrics-empty"]').exists()).toBe(false)
  })

  it('renders clean empty state with message count and active runtime/model when no metrics exist', async () => {
    const wrapper = mount(HomeSessionMetricsMenu, {
      props: {
        messageCount: 0,
        runtimeLabel: 'Claude Code',
        modelLabel: 'claude-opus-4-6'
      }
    })

    await wrapper.get('[data-testid="session-metrics-trigger"]').trigger('click')
    await nextTick()

    expect(wrapper.find('[data-testid="tx-ai-turn-metrics-card"]').exists()).toBe(false)
    const empty = wrapper.get('[data-testid="session-metrics-empty"]')
    expect(empty.text()).toContain('home.panel.noTurn')
    expect(wrapper.get('[data-testid="session-metrics-empty-count"]').text()).toBe('0')
    expect(empty.text()).toContain('Claude Code')
    expect(empty.text()).toContain('claude-opus-4-6')
  })

  it('closes on Escape and restores focus to the trigger button', async () => {
    const wrapper = mount(HomeSessionMetricsMenu, {
      attachTo: document.body,
      props: { messageCount: 0 }
    })

    const trigger = wrapper.get('[data-testid="session-metrics-trigger"]')
    await trigger.trigger('click')
    await nextTick()

    expect(wrapper.find('[data-testid="session-metrics-popover"]').exists()).toBe(true)

    await wrapper.get('[data-testid="session-metrics-popover"]').trigger('keydown', {
      key: 'Escape'
    })
    await nextTick()

    expect(wrapper.find('[data-testid="session-metrics-popover"]').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger.element)
  })
})
