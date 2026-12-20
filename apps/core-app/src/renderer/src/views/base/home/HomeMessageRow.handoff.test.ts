// @vitest-environment jsdom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import enUS from '~/modules/lang/en-US.json'
import zhCN from '~/modules/lang/zh-CN.json'
import { homeMessageContextKey } from './composables/home-message-context'
import { describeProviderHandoffChip } from './composables/provider-handoff-chip'
import HomeMessageRow from './HomeMessageRow.vue'

enableAutoUnmount(afterEach)

function makeCatalogTranslator(catalog: Record<string, unknown>) {
  return (key: string, params?: Record<string, unknown>): string => {
    const raw = key
      .split('.')
      .reduce<unknown>(
        (acc, seg) =>
          acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[seg] : undefined,
        catalog
      )
    if (typeof raw !== 'string') return key
    if (!params) return raw
    return raw.replace(/\{(\w+)\}/g, (_, k: string) =>
      params[k] !== undefined ? String(params[k]) : `{${k}}`
    )
  }
}

const activeLocale = ref<'en-US' | 'zh-CN'>('en-US')
const translateEn = makeCatalogTranslator(enUS as Record<string, unknown>)
const translateZh = makeCatalogTranslator(zhCN as Record<string, unknown>)

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      activeLocale.value === 'zh-CN' ? translateZh(key, params) : translateEn(key, params),
    locale: activeLocale
  })
}))

vi.mock('@talex-touch/intelligence-uikit', () => ({
  formatTokenCount: (n: number) => String(n),
  TxAiAssistantTurn: {
    props: ['segments', 'streaming', 'elementProps'],
    template: '<div data-testid="ai-turn-stub" />'
  }
}))

vi.mock('@talex-touch/tuffex-ai/message-actions', () => ({
  TxMessageActions: { template: '<div />' }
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
      workingLabels: ref({}),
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

describe('HomeMessageRow inline timeline switch boundary chip', () => {
  it('formats switch, delta sync, recovery, and cliSwitch fallback labels across en-US and zh-CN catalogs', () => {
    const switchEn = describeProviderHandoffChip(
      {
        providerHandoff: {
          toProfileId: 'profile:cli:codex',
          fromProfileId: 'profile:cli:claude',
          fromLabel: 'Claude Code',
          toLabel: 'Codex',
          fromModel: 'claude-sonnet-4-5',
          toModel: 'gpt-5.4',
          kind: 'cli_switch',
          mode: 'portable',
          summary: 'Switched from Claude Code -> Codex',
          unsyncedCount: 4,
          at: 1
        }
      },
      translateEn
    )
    expect(switchEn).toEqual({
      kind: 'cli_switch',
      mode: 'portable',
      label: 'Switched from Claude Code → Codex',
      modeBadge: 'Context handoff',
      title: 'claude-sonnet-4-5 → gpt-5.4 · Handoff window: 4 new message(s)'
    })

    const deltaZh = describeProviderHandoffChip(
      {
        providerHandoff: {
          toProfileId: 'profile:cli:claude',
          fromProfileId: 'profile:cli:codex',
          fromLabel: 'Codex',
          toLabel: 'Claude Code',
          kind: 'cli_switch',
          mode: 'delta',
          summary: 'Switched from Codex -> Claude Code',
          unsyncedCount: 2,
          at: 2
        }
      },
      translateZh
    )
    expect(deltaZh).toEqual({
      kind: 'cli_switch',
      mode: 'delta',
      label: '已从 Codex 切换至 Claude Code',
      modeBadge: '增量同步',
      title: '交接窗口包含 2 条新消息'
    })

    const recoveryEn = describeProviderHandoffChip(
      {
        providerHandoff: {
          toProfileId: 'profile:cli:claude',
          fromProfileId: 'profile:cli:claude',
          fromLabel: 'Claude Code',
          toLabel: 'Claude Code',
          kind: 'cli_recovery',
          mode: 'portable',
          summary: 'Resumed Claude Code context',
          at: 3
        }
      },
      translateEn
    )
    expect(recoveryEn).toEqual({
      kind: 'cli_recovery',
      mode: 'portable',
      label: 'Resumed Claude Code context',
      modeBadge: 'Context handoff'
    })

    const fallbackSwitch = describeProviderHandoffChip(
      {
        cliSwitch: {
          from: 'Claude Code',
          to: 'Codex',
          mode: 'delta',
          at: 4
        }
      },
      translateEn
    )
    expect(fallbackSwitch).toEqual({
      kind: 'cli_switch',
      mode: 'delta',
      label: 'Switched from Claude Code → Codex',
      modeBadge: 'Delta sync'
    })

    expect(describeProviderHandoffChip(undefined, translateEn)).toBeNull()
    expect(
      describeProviderHandoffChip({ provider: 'openai', model: 'gpt-5.4' }, translateEn)
    ).toBeNull()
  })

  it('mounts inline divider chip on assistant messages with providerHandoff and omits it on normal/user messages', () => {
    activeLocale.value = 'en-US'
    const switchedWrapper = mount(HomeMessageRow, {
      props: {
        message: {
          id: 'a-switch-1',
          role: 'assistant',
          content: 'Continued on Codex.',
          status: 'complete',
          meta: {
            providerHandoff: {
              toProfileId: 'profile:cli:codex',
              fromProfileId: 'profile:cli:claude',
              fromLabel: 'Claude Code',
              toLabel: 'Codex',
              kind: 'cli_switch',
              mode: 'portable',
              summary: 'Switched from Claude Code -> Codex',
              at: 100
            }
          }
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

    const boundary = switchedWrapper.get('[data-testid="home-message-handoff-boundary"]')
    expect(boundary.attributes('role')).toBe('separator')
    expect(boundary.attributes('data-handoff-kind')).toBe('cli_switch')
    expect(boundary.attributes('data-handoff-mode')).toBe('portable')
    expect(boundary.text()).toContain('Switched from Claude Code → Codex')
    expect(switchedWrapper.get('[data-testid="home-message-handoff-mode"]').text()).toBe(
      'Context handoff'
    )

    // Normal assistant turn without handoff metadata renders no boundary chip.
    const plainWrapper = mount(HomeMessageRow, {
      props: {
        message: {
          id: 'a-plain-1',
          role: 'assistant',
          content: 'Regular reply.',
          status: 'complete',
          meta: { provider: 'claude-cli' }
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
    expect(plainWrapper.find('[data-testid="home-message-handoff-boundary"]').exists()).toBe(false)

    // zh-CN locale renders localized label.
    activeLocale.value = 'zh-CN'
    const zhWrapper = mount(HomeMessageRow, {
      props: {
        message: {
          id: 'a-switch-zh',
          role: 'assistant',
          content: '已由 Codex 接手。',
          status: 'complete',
          meta: {
            providerHandoff: {
              toProfileId: 'profile:cli:codex',
              fromProfileId: 'profile:cli:claude',
              fromLabel: 'Claude Code',
              toLabel: 'Codex',
              kind: 'cli_switch',
              mode: 'delta',
              summary: 'Switched from Claude Code -> Codex',
              at: 200
            }
          }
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
    expect(zhWrapper.get('[data-testid="home-message-handoff-boundary"]').text()).toContain(
      '已从 Claude Code 切换至 Codex'
    )
    expect(zhWrapper.get('[data-testid="home-message-handoff-mode"]').text()).toBe('增量同步')
  })
})
