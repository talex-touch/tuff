// @vitest-environment jsdom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { homeMessageContextKey } from './composables/home-message-context'
import {
  addPassageAnnotation,
  beginPendingAnnotation,
  resetPassageAnnotations
} from './composables/usePassageSelection'
import HomeMessageRow from './HomeMessageRow.vue'

enableAutoUnmount(afterEach)
afterEach(() => {
  resetPassageAnnotations()
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    locale: ref('zh-CN')
  })
}))

vi.mock('@talex-touch/intelligence-uikit', () => ({
  formatTokenCount: (n: number) => String(n),
  TxAiAssistantTurn: {
    props: [
      'segments',
      'streaming',
      'elementProps',
      'groupWork',
      'workingStartedAt',
      'workingDurationMs',
      'workingLabels'
    ],
    template:
      '<div data-testid="ai-turn-stub" :data-reveal="elementProps?.reveal" :data-md-reveal="elementProps?.markdownProps?.reveal" :data-group-work="String(groupWork)" :data-working-label="workingLabels?.working" />'
  }
}))

vi.mock('@talex-touch/tuffex-ai/message-actions', () => ({
  TxMessageActions: {
    props: ['copyText'],
    template: '<div data-testid="msg-actions-stub" :data-copy="copyText" />'
  }
}))

vi.mock('@talex-touch/tuffex-ai/attachment-tray', () => ({
  TxAttachmentTray: { template: '<div />' }
}))

vi.mock('@talex-touch/tuffex-ai/voice-clip', () => ({
  TxVoiceClip: { template: '<div />' }
}))

function provideMessageContext() {
  return {
    [homeMessageContextKey as symbol]: {
      segmentsOf: () => [],
      submittedForms: new Set<string>(),
      formDrafts: new Map(),
      submitForm: vi.fn(),
      handleOpenUIAction: vi.fn(),
      showToolPayload: false,
      payloadFor: ref(null),
      toolCallLabels: {},
      workingLabels: ref({ working: 'home.working.working' }),
      markdownLabels: ref({}),
      codePartProps: {},
      chartProps: {},
      formProps: {},
      widgetProps: {},
      footerLabels: ref({}),
      attachPreviewProps: {},
      attachOpenLabel: () => 'Open',
      thinkingVerb: 'Thinking',
      thinkingLabel: 'Thinking...'
    }
  }
}

describe('HomeMessageRow quote card & monochrome AI stream', () => {
  it('renders quoted user messages with TxContextChunk and keeps raw text for copying', () => {
    const raw = ['`无名.md`', '> 被抹除。”', '>', '> 我扶着舱沿站起来。', '', '优化'].join('\n')

    const wrapper = mount(HomeMessageRow, {
      props: {
        message: { id: 'u-quote-1', role: 'user', content: raw, status: 'complete' },
        entering: false,
        latest: true,
        streaming: false,
        compacting: false,
        resting: false,
        branchable: false,
        branching: false,
        speakState: 'idle',
        showMetrics: false
      },
      global: { provide: provideMessageContext() }
    })

    const bubble = wrapper.get('.HomePage-UserBubble')
    expect(bubble.classes()).toContain('is-quoted')
    const chunk = wrapper.get('[data-testid="home-user-quote-chunk"]')
    expect(chunk.text()).toContain('被抹除。”')
    expect(chunk.text()).toContain('我扶着舱沿站起来。')
    expect(chunk.text()).toContain('无名.md')
    expect(chunk.text()).toContain('MD')
    expect(wrapper.get('.HomePage-UserBubblePrompt').text()).toBe('优化')
    expect(wrapper.get('[data-testid="msg-actions-stub"]').attributes('data-copy')).toBe(raw)
  })

  it('keeps plain non-quoted user messages verbatim without TxContextChunk', () => {
    const wrapper = mount(HomeMessageRow, {
      props: {
        message: {
          id: 'u-plain-1',
          role: 'user',
          content: '给我写一篇科幻小说',
          status: 'complete'
        },
        entering: false,
        latest: true,
        streaming: false,
        compacting: false,
        resting: false,
        branchable: false,
        branching: false,
        speakState: 'idle',
        showMetrics: false
      },
      global: { provide: provideMessageContext() }
    })

    expect(wrapper.find('[data-testid="home-user-quote-chunk"]').exists()).toBe(false)
    expect(wrapper.get('.HomePage-UserBubble').text()).toBe('给我写一篇科幻小说')
  })

  it('passes monochrome blur reveal preset to TxAiAssistantTurn and delegated markdown', () => {
    const wrapper = mount(HomeMessageRow, {
      props: {
        message: { id: 'a-1', role: 'assistant', content: 'Hello', status: 'streaming' },
        entering: false,
        latest: true,
        streaming: true,
        compacting: false,
        resting: false,
        branchable: false,
        branching: false,
        speakState: 'idle',
        showMetrics: false
      },
      global: { provide: provideMessageContext() }
    })

    const turn = wrapper.get('[data-testid="ai-turn-stub"]')
    expect(turn.attributes('data-reveal')).toBe('blur')
    expect(turn.attributes('data-md-reveal')).toBe('blur')
    expect(turn.attributes('data-group-work')).toBe('true')
    expect(turn.attributes('data-working-label')).toBe('home.working.working')
  })

  it('supports inline annotation editor, persistent chips, ask-AI, and batch context send', async () => {
    const wrapper = mount(HomeMessageRow, {
      props: {
        message: {
          id: 'a-ann-1',
          role: 'assistant',
          content: 'Detailed explanation',
          status: 'complete'
        },
        conversationId: 'conv-1',
        entering: false,
        latest: true,
        streaming: false,
        compacting: false,
        resting: false,
        branchable: false,
        branching: false,
        speakState: 'idle',
        showMetrics: false
      },
      global: { provide: provideMessageContext() }
    })

    // No annotation UI rendered when empty
    expect(wrapper.find('[data-testid="home-message-annotation-editor"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="home-message-annotations"]').exists()).toBe(false)

    // Opening a pending annotation for this message renders the inline editor
    beginPendingAnnotation({
      conversationId: 'conv-1',
      messageId: 'a-ann-1',
      quote: 'Detailed explanation'
    })
    await nextTick()

    const input = wrapper.get('[data-testid="home-message-annotation-input"]')
    await input.setValue('Clarify step 2')
    await wrapper.get('[data-testid="home-message-annotation-save"]').trigger('click')
    await nextTick()

    expect(wrapper.find('[data-testid="home-message-annotation-editor"]').exists()).toBe(false)
    expect(wrapper.emitted('annotation-save')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="home-message-annotation-chip"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="home-message-annotations"]').text()).toContain(
      'Clarify step 2'
    )

    // Add a second annotation and send batch context
    addPassageAnnotation({
      conversationId: 'conv-1',
      messageId: 'a-ann-1',
      quote: 'Second highlight',
      note: 'Compare with v1'
    })
    await nextTick()
    expect(wrapper.findAll('[data-testid="home-message-annotation-chip"]')).toHaveLength(2)

    await wrapper.get('[data-testid="home-message-annotations-send-batch"]').trigger('click')
    const batchEvents = wrapper.emitted('annotations-send-batch')
    expect(batchEvents).toHaveLength(1)
    const batchPayload = batchEvents![0]![0] as { formatted: string; annotations: unknown[] }
    expect(batchPayload.annotations).toHaveLength(2)
    expect(batchPayload.formatted).toContain('Clarify step 2')
    expect(batchPayload.formatted).toContain('Compare with v1')

    // Click Ask AI on the first chip
    await wrapper.findAll('[data-testid="home-message-annotation-chip-ask"]')[0]!.trigger('click')
    expect(wrapper.emitted('annotation-ask')).toHaveLength(1)

    // Remove the first chip
    await wrapper
      .findAll('[data-testid="home-message-annotation-chip-remove"]')[0]!
      .trigger('click')
    await nextTick()
    expect(wrapper.findAll('[data-testid="home-message-annotation-chip"]')).toHaveLength(1)

    // Clear remaining chips
    await wrapper.get('[data-testid="home-message-annotations-clear"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="home-message-annotations"]').exists()).toBe(false)
  })
})
