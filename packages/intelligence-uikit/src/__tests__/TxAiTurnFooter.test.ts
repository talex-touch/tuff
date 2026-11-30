import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, ref } from 'vue'
import TxAiTurnFooter from '../components/conversation/TxAiTurnFooter.vue'
import TxAiTurnMetricsCard from '../components/conversation/TxAiTurnMetricsCard.vue'
import {
  aggregateTurnMetrics,
  formatCacheHitRate,
  formatCompactMetricTokens,
  resolveTurnTokenBreakdown,
  useTurnFooterState,
} from '../index'

enableAutoUnmount(afterEach)
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('txAiTurnFooter host-owned actions', () => {
  it('emits exact copy text and action intents without writing to the clipboard', async () => {
    const writeText = vi.fn()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const wrapper = mount(TxAiTurnFooter, { props: {
      content: 'Answer\nwith **markup**', resting: false, regenerable: true, branchable: true,
      labels: { copy: 'Copy response', regenerate: 'Generate again', speak: 'Read response', branch: 'Branch response' },
    } })
    for (const label of ['Copy response', 'Generate again', 'Read response', 'Branch response']) await wrapper.get(`button[aria-label="${label}"]`).trigger('click')
    expect(wrapper.emitted('copy')).toEqual([['Answer\nwith **markup**']])
    for (const event of ['regenerate', 'speak', 'branch']) expect(wrapper.emitted(event)).toEqual([[]])
    expect(writeText).not.toHaveBeenCalled()
  })

  it('honors host playback/branch busy states and removes unavailable controls', async () => {
    const wrapper = mount(TxAiTurnFooter, { props: {
      content: 'Speak this', speakState: 'loading', regenerable: false, branchable: true, branching: true,
      labels: { copy: 'Copy response', regenerate: 'Generate again', speak: 'Read response', speakStop: 'Stop playback', branch: 'Branch response' },
    } })
    await wrapper.get('button[aria-label="Branch response"]').trigger('click')
    await wrapper.get('button[aria-label="Read response"]').trigger('click')
    expect(wrapper.emitted('branch')).toBeUndefined()
    expect(wrapper.emitted('speak')).toEqual([[]])
    expect(wrapper.find('button[aria-label="Generate again"]').exists()).toBe(false)
    await wrapper.setProps({ speakState: 'speaking', branching: false })
    await wrapper.get('button[aria-label="Stop playback"]').trigger('click')
    await wrapper.get('button[aria-label="Branch response"]').trigger('click')
    expect(wrapper.emitted('speak')).toEqual([[], []])
    expect(wrapper.emitted('branch')).toEqual([[]])
    await wrapper.setProps({ content: undefined, branchable: false })
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('keeps only latency inline and folds tokens, cache, model, reasoning and coordinator into the metrics card', async () => {
    const TxPopoverStub = defineComponent({
      name: 'TxPopover',
      props: { modelValue: { type: Boolean, default: false } },
      emits: ['update:modelValue'],
      setup(props, { slots, emit }) {
        return () => h('div', { class: 'tx-popover-stub' }, [
          h('div', { onClick: () => emit('update:modelValue', !props.modelValue) }, slots.reference?.()),
          props.modelValue ? h('div', { class: 'tx-popover-stub__panel' }, slots.default?.()) : null,
        ])
      },
    })

    const wrapper = mount(TxAiTurnFooter, {
      props: {
        resting: true,
        metrics: {
          latencyMs: 2500,
          ttftMs: 125,
          promptTokens: 29501,
          completionTokens: 84,
          totalTokens: 29585,
          cacheReadTokens: 29300,
          model: 'magpie/auto/hy4-preview-f',
          provider: 'omp-config',
          reasoning: 'Max',
          reasoningTitle: 'Max (this model strongest: Extra high)',
          coordinator: 'host-router',
        },
        sessionMetrics: {
          promptTokens: 59000,
          completionTokens: 98,
          totalTokens: 59098,
          cacheReadTokens: 29300,
          modelCalls: 2,
          latencyMs: 5200,
        },
        showMetrics: true,
        labels: {
          totalLatency: 'Elapsed',
          ttft: 'First byte',
          speed: 'Speed',
          input: 'Prompt',
          output: 'Answer',
          total: 'All',
          cacheHitRate: 'Cache hit rate',
          cacheHit: 'Cache hit',
          cacheWrite: 'Cache write',
          sessionTotalTab: 'Session total',
          currentMessageTab: 'Current message',
          sessionTokens: 'Session tokens',
          messageTokens: 'Message tokens',
          modelCalls: '{count} model calls',
          modelCallSingle: '1 model call',
          moreParams: 'More parameters',
          cardTrigger: 'Inspect usage',
          model: 'Engine',
          provider: 'Endpoint',
          reasoning: 'Effort',
          coordinator: 'Router',
        },
      },
      global: {
        stubs: { TxPopover: TxPopoverStub },
      },
    })

    // Only latency stays inline on the footer row.
    const tags = wrapper.findAll('.tx-ai-turn-footer-Tag')
    expect(tags.map(tag => [tag.text(), tag.attributes('title')])).toEqual([
      ['2.5s', 'Elapsed: 2.5s · First byte: 125ms'],
    ])
    expect(wrapper.find('.tx-ai-turn-footer-MetricsBtn').attributes('aria-label')).toBe('Inspect usage')
    expect(wrapper.find('.tx-ai-metrics-card').exists()).toBe(false)

    // Opening the card keeps a resting footer expanded and defaults to Session total.
    await wrapper.get('.tx-ai-turn-footer-MetricsBtn').trigger('click')
    expect(wrapper.classes()).toContain('is-popover-open')
    expect(wrapper.get('.tx-ai-metrics-card__title').text()).toBe('Session tokens')
    expect(wrapper.get('.tx-ai-metrics-card__calls').text()).toBe('2 model calls')
    expect(wrapper.get('.tx-ai-metrics-card__hit-rate').text()).toBe('49.7%')
    expect(wrapper.get('.tx-ai-metrics-card__total').text()).toBe('59.1K')
    expect(wrapper.get('.tx-ai-metrics-card__prompt-line').text()).toContain('59K')
    expect(wrapper.findAll('.tx-ai-metrics-card__legend-value').map(n => n.text())).toEqual([
      '29.7K',
      '29.3K',
      '--',
      '98',
    ])

    // Switching to Current message updates the breakdown to the turn's own usage.
    const tabs = wrapper.findAll('.tx-flat-radio-item')
    expect(tabs.map(t => t.text())).toEqual(['Session total', 'Current message'])
    await tabs[1].trigger('click')
    expect(wrapper.get('.tx-ai-metrics-card__title').text()).toBe('Message tokens')
    expect(wrapper.get('.tx-ai-metrics-card__calls').text()).toBe('1 model call')
    expect(wrapper.get('.tx-ai-metrics-card__hit-rate').text()).toBe('99.3%')
    expect(wrapper.get('.tx-ai-metrics-card__total').text()).toBe('29.6K')
    expect(wrapper.findAll('.tx-ai-metrics-card__legend-value').map(n => n.text())).toEqual([
      '201',
      '29.3K',
      '--',
      '84',
    ])

    // More parameters starts collapsed and reveals model, reasoning, provider, speed, TTFT, latency, coordinator.
    const moreBtn = wrapper.get('.tx-ai-metrics-card__more-toggle')
    expect(moreBtn.attributes('aria-expanded')).toBe('false')
    await moreBtn.trigger('click')
    expect(moreBtn.attributes('aria-expanded')).toBe('true')
    const paramRows = wrapper.findAll('.tx-ai-metrics-card__param-row').map(row => [
      row.get('.tx-ai-metrics-card__param-key').text(),
      row.get('.tx-ai-metrics-card__param-value').text(),
    ])
    expect(paramRows).toEqual([
      ['Engine', 'magpie/auto/hy4-preview-f'],
      ['Effort', 'Max'],
      ['Endpoint', 'omp-config'],
      ['Speed', '34 t/s'],
      ['First byte', '125ms'],
      ['Elapsed', '2.5s'],
      ['Router', 'host-router'],
    ])
    expect(wrapper.get('.tx-ai-metrics-card__param-prefix').text()).toBe('magpie/')

    await wrapper.setProps({ showMetrics: false })
    expect(wrapper.find('.tx-ai-turn-footer-Metrics').exists()).toBe(false)
  })

  it('shows model parameters directly when a turn reports model/coordinator metadata without token counts', () => {
    const wrapper = mount(TxAiTurnMetricsCard, {
      props: {
        metrics: {
          model: 'openai/gpt-5',
          provider: 'herdr',
          coordinator: 'herdr',
        },
      },
    })
    expect(wrapper.find('.tx-ai-metrics-card__hero').exists()).toBe(false)
    expect(wrapper.find('.tx-ai-metrics-card__more-toggle').exists()).toBe(false)
    expect(wrapper.find('.tx-ai-metrics-card__more').classes()).toContain('is-standalone')
    expect(wrapper.text()).toContain('openai/gpt-5')
    expect(wrapper.text()).toContain('herdr')
  })
})

describe('turn token breakdown and session aggregation', () => {
  it('normalizes inclusive-prompt and exclusive-prompt providers without double-counting', () => {
    // Inclusive (OpenAI / Codex / Claude CLI): promptTokens includes cached tokens.
    const openai = resolveTurnTokenBreakdown({
      promptTokens: 18800,
      completionTokens: 63,
      totalTokens: 18863,
      cacheReadTokens: 18000,
    })
    expect(openai).toMatchObject({
      hasTokens: true,
      inputTokens: 800,
      cacheReadTokens: 18000,
      cacheWriteTokens: 0,
      promptTokens: 18800,
      outputTokens: 63,
      totalTokens: 18863,
      modelCalls: 1,
    })
    expect(formatCacheHitRate(openai.cacheHitRate)).toBe('95.7%')

    // Exclusive (Pi CLI): promptTokens is uncached input only, totalTokens sums all buckets.
    const pi = resolveTurnTokenBreakdown({
      promptTokens: 965,
      completionTokens: 5,
      cacheReadTokens: 3840,
      totalTokens: 4810,
    })
    expect(pi).toMatchObject({
      hasTokens: true,
      inputTokens: 965,
      cacheReadTokens: 3840,
      cacheWriteTokens: 0,
      promptTokens: 4805,
      outputTokens: 5,
      totalTokens: 4810,
      modelCalls: 1,
    })
    expect(formatCacheHitRate(pi.cacheHitRate)).toBe('79.9%')

    // Exclusive where uncached input > cacheRead, disambiguated via totalTokens.
    const piLargeInput = resolveTurnTokenBreakdown({
      promptTokens: 5000,
      completionTokens: 100,
      cacheReadTokens: 2000,
      totalTokens: 7100,
    })
    expect(piLargeInput).toMatchObject({
      inputTokens: 5000,
      cacheReadTokens: 2000,
      promptTokens: 7000,
      outputTokens: 100,
      totalTokens: 7100,
    })

    // Zero / missing input stays safe.
    expect(resolveTurnTokenBreakdown(undefined)).toMatchObject({
      hasTokens: false,
      totalTokens: 0,
      cacheHitRate: null,
      modelCalls: 0,
    })
    expect(formatCacheHitRate(null)).toBe('--')
    expect(formatCacheHitRate(0)).toBe('0%')
    expect(formatCacheHitRate(100)).toBe('100%')
    expect(formatCompactMetricTokens(999_950)).toBe('1M')
    expect(formatCompactMetricTokens(59_000)).toBe('59K')
    expect(formatCompactMetricTokens(59_098)).toBe('59.1K')
  })

  it('aggregates mixed-provider assistant turns while skipping user and streaming messages', () => {
    const session = aggregateTurnMetrics([
      { role: 'user', status: 'complete', meta: { promptTokens: 9999 } },
      {
        role: 'assistant',
        status: 'complete',
        meta: { promptTokens: 29499, completionTokens: 14, totalTokens: 29513, latencyMs: 1200 },
      },
      {
        role: 'assistant',
        status: 'complete',
        meta: {
          promptTokens: 201,
          cacheReadTokens: 29300,
          completionTokens: 84,
          totalTokens: 29585,
          latencyMs: 2400,
        },
      },
      {
        role: 'assistant',
        status: 'streaming',
        meta: { promptTokens: 100, completionTokens: 10, totalTokens: 110 },
      },
    ])

    expect(session).toEqual({
      promptTokens: 59000,
      completionTokens: 98,
      totalTokens: 59098,
      cacheReadTokens: 29300,
      modelCalls: 2,
      latencyMs: 3600,
    })

    const breakdown = resolveTurnTokenBreakdown(session)
    expect(breakdown.inputTokens).toBe(29700)
    expect(breakdown.cacheReadTokens).toBe(29300)
    expect(formatCacheHitRate(breakdown.cacheHitRate)).toBe('49.7%')
    expect(formatCompactMetricTokens(breakdown.totalTokens)).toBe('59.1K')
  })
})

describe('turn footer completion visibility', () => {
  it('keeps the latest settled assistant turn expanded by default and folds earlier turns when a new turn arrives', async () => {
    vi.useFakeTimers()
    const messages = ref([
      { id: 'u1', role: 'user', status: 'complete' },
      { id: 'a1', role: 'assistant', status: 'complete' },
      { id: 'u2', role: 'user', status: 'complete' },
      { id: 'a2', role: 'assistant', status: 'complete' },
    ])
    const Host = defineComponent({ setup() {
      const { isTurnFooterResting } = useTurnFooterState(computed(() => messages.value))
      return () => h('section', messages.value.map(message => h(TxAiTurnFooter, {
        key: message.id, 'data-turn': message.id, content: message.id, motion: 'none', resting: isTurnFooterResting(message),
      })))
    } })
    const wrapper = mount(Host)
    expect(wrapper.get('[data-turn="a1"]').classes()).toContain('is-resting')
    expect(wrapper.get('[data-turn="a2"]').classes()).not.toContain('is-resting')

    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.get('[data-turn="a2"]').classes()).not.toContain('is-resting')

    messages.value = [
      ...messages.value,
      { id: 'u3', role: 'user', status: 'complete' },
      { id: 'a3', role: 'assistant', status: 'streaming' },
    ]
    await nextTick()
    expect(wrapper.get('[data-turn="a2"]').classes()).toContain('is-resting')

    messages.value = messages.value.map(message => message.id === 'a3' ? { ...message, status: 'complete' } : message)
    await nextTick()
    expect(wrapper.get('[data-turn="a3"]').classes()).not.toContain('is-resting')
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.get('[data-turn="a3"]').classes()).not.toContain('is-resting')
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reveals a non-tail newly completed assistant turn for 4500ms without extending on unrelated updates', async () => {
    vi.useFakeTimers()
    const messages = ref([
      { id: 'historic', role: 'assistant', status: 'complete' },
      { id: 'answer', role: 'assistant', status: 'streaming' },
      { id: 'user', role: 'user', status: 'pending' },
    ])
    const Host = defineComponent({ setup() {
      const { isTurnFooterResting } = useTurnFooterState(computed(() => messages.value))
      return () => h('section', messages.value.map(message => h(TxAiTurnFooter, {
        key: message.id, 'data-turn': message.id, content: message.id, motion: 'none', resting: isTurnFooterResting(message),
      })))
    } })
    const wrapper = mount(Host)
    messages.value = messages.value.map(message => ({ ...message, status: 'complete' }))
    await nextTick()
    expect(wrapper.get('[data-turn="answer"]').classes()).not.toContain('is-resting')
    expect(wrapper.get('[data-turn="historic"]').classes()).toContain('is-resting')
    expect(wrapper.get('[data-turn="user"]').classes()).toContain('is-resting')
    await vi.advanceTimersByTimeAsync(4499)
    messages.value = messages.value.map(message => ({ ...message }))
    await nextTick()
    expect(wrapper.get('[data-turn="answer"]').classes()).not.toContain('is-resting')
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.get('[data-turn="answer"]').classes()).toContain('is-resting')
    messages.value = messages.value.map(message => message.id === 'answer' ? { ...message, status: 'streaming' } : message)
    await nextTick()
    messages.value = messages.value.map(message => ({ ...message, status: 'complete' }))
    await nextTick()
    expect(wrapper.get('[data-turn="answer"]').classes()).not.toContain('is-resting')
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('restarts the reveal window when a non-tail turn finishes again before the old window expires', async () => {
    vi.useFakeTimers()
    const messages = ref([
      { id: 'answer', role: 'assistant', status: 'streaming' },
      { id: 'follow-up', role: 'user', status: 'complete' },
    ])
    const Host = defineComponent({ setup() {
      const { isTurnFooterResting } = useTurnFooterState(computed(() => messages.value))
      return () => h(TxAiTurnFooter, { resting: isTurnFooterResting(messages.value[0]), motion: 'none' })
    } })
    const wrapper = mount(Host)
    messages.value[0].status = 'complete'
    await nextTick()
    await vi.advanceTimersByTimeAsync(3000)
    messages.value[0].status = 'streaming'
    await nextTick()
    messages.value[0].status = 'complete'
    await nextTick()
    await vi.advanceTimersByTimeAsync(1500)
    expect(wrapper.classes()).not.toContain('is-resting')
    await vi.advanceTimersByTimeAsync(2999)
    expect(wrapper.classes()).not.toContain('is-resting')
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.classes()).toContain('is-resting')
  })
})
