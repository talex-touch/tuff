// @vitest-environment jsdom
import type { SandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import enUS from '~/modules/lang/en-US.json'
import zhCN from '~/modules/lang/zh-CN.json'
import { homeMessageContextKey } from '~/views/base/home/composables/home-message-context'
import { useMessageParts } from '~/views/base/home/composables/useMessageParts'
import HomeMessageRow from '~/views/base/home/HomeMessageRow.vue'
import { useIntelligenceUiSandbox } from '../index'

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
    te: () => true,
    locale: activeLocale
  })
}))

vi.mock('@talex-touch/intelligence-uikit', () => ({
  formatTokenCount: (n: number) => String(n),
  TxAiAssistantTurn: {
    name: 'TxAiAssistantTurn',
    props: ['segments', 'streaming', 'sandboxUiRuntime', 'sandboxUiLabels'],
    emits: [
      'sandbox-ui-send-prompt',
      'sandbox-ui-open-link',
      'sandbox-ui-copy',
      'sandbox-ui-expand',
      'sandbox-ui-ask-fix',
      'sandbox-ui-image-click'
    ],
    template: '<div data-testid="turn-stub" />'
  },
  TxAiSandboxUI: {
    name: 'TxAiSandboxUI',
    props: ['spec', 'title', 'mode', 'runtime', 'labels'],
    emits: ['image-click'],
    template: '<div data-testid="expanded-sandbox-ui" :data-mode="mode" :data-title="title" />'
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

afterEach(() => {
  activeLocale.value = 'en-US'
  vi.restoreAllMocks()
})

describe('Home sandbox UI bridge wiring (useMessageParts + HomeMessageRow)', () => {
  it('routes sendPrompt, safe openLink, copy, and askFix through typed host callbacks and blocks unsafe URLs', async () => {
    const submit = vi.fn().mockResolvedValue(undefined)
    const openExternal = vi.fn().mockResolvedValue(undefined)
    const clearDraft = vi.fn()
    const onSubmitError = vi.fn()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const parts = useMessageParts({ submit, openExternal, clearDraft, onSubmitError })

    // Localized labels populated in both locales
    expect(parts.sandboxUiLabels.value.aiGenerated).toBe('AI generated')
    expect(parts.sandboxUiLabels.value.askFix).toBe('Ask AI to fix')
    activeLocale.value = 'zh-CN'
    expect(parts.sandboxUiLabels.value.aiGenerated).toBe('AI 生成')
    expect(parts.sandboxUiLabels.value.askFix).toBe('让 AI 修复')
    activeLocale.value = 'en-US'

    // sendPrompt trims, returns submission promise, and preserves user composer draft
    await parts.handleSandboxUiSendPrompt('  Compare options  ')
    expect(clearDraft).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledWith('Compare options', undefined)

    // openLink allows https: and blocks javascript: / file:
    parts.handleSandboxUiOpenLink('javascript:alert(1)')
    parts.handleSandboxUiOpenLink('file:///etc/passwd')
    expect(openExternal).not.toHaveBeenCalled()

    parts.handleSandboxUiOpenLink('https://tuff.tagzxia.com/')
    expect(openExternal).toHaveBeenCalledWith('https://tuff.tagzxia.com/')

    // copy writes to clipboard
    parts.handleSandboxUiCopy('copied text')
    expect(writeText).toHaveBeenCalledWith('copied text')

    // askFix submits a concise repair prompt naming title + error
    parts.handleSandboxUiAskFix({
      error: 'ReferenceError: x is not defined',
      spec: { title: 'Physics Lab', html: '<canvas></canvas>' }
    })
    expect(submit).toHaveBeenLastCalledWith(expect.stringContaining('Physics Lab'), undefined)
    expect(submit).toHaveBeenLastCalledWith(
      expect.stringContaining('ReferenceError: x is not defined'),
      undefined
    )
  })

  it('wires useIntelligenceUiSandbox and sandboxUiLabels into TxAiAssistantTurn and opens/closes expanded canvas modal on Escape', async () => {
    const submit = vi.fn().mockResolvedValue(undefined)
    const openExternal = vi.fn().mockResolvedValue(undefined)
    const clearDraft = vi.fn()
    const onSubmitError = vi.fn()
    const messageParts = useMessageParts({ submit, openExternal, clearDraft, onSubmitError })

    const wrapper = mount(HomeMessageRow, {
      props: {
        message: { id: 'a-sb-1', role: 'assistant', content: 'Ready', status: 'complete' },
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
      global: {
        provide: {
          [homeMessageContextKey as symbol]: {
            ...messageParts,
            attachPreviewProps: ref({}),
            attachOpenLabel: () => 'Open',
            thinkingVerb: ref('Thinking'),
            thinkingLabel: ref('Thinking...')
          }
        }
      }
    })

    const turn = wrapper.findComponent({ name: 'TxAiAssistantTurn' })
    expect(turn.props('sandboxUiRuntime')).toBe(useIntelligenceUiSandbox)
    expect(turn.props('sandboxUiLabels')).toMatchObject({
      aiGenerated: 'AI generated',
      statusSandboxed: 'Sandboxed'
    })

    const spec: SandboxUiSpec = { title: 'Wave Sim', html: '<canvas></canvas>' }
    turn.vm.$emit('sandbox-ui-expand', { spec, title: 'Wave Sim' })
    await wrapper.vm.$nextTick()

    const modal = document.body.querySelector('[data-testid="home-message-sandbox-ui-expanded"]')
    expect(modal).not.toBeNull()
    const expandedUi = document.body.querySelector('[data-testid="expanded-sandbox-ui"]')
    expect(expandedUi?.getAttribute('data-mode')).toBe('canvas')
    expect(expandedUi?.getAttribute('data-title')).toBe('Wave Sim')

    // Escape closes expanded dialog cleanly
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()
    expect(
      document.body.querySelector('[data-testid="home-message-sandbox-ui-expanded"]')
    ).toBeNull()

    // Image click opens Escape-dismissible lightbox for safe local raster data URIs only,
    // rejecting remote http(s) URLs (prevents host network exfiltration), SVG, and unsafe schemes.
    turn.vm.$emit('sandbox-ui-image-click', { src: 'javascript:alert(1)', alt: 'evil' })
    turn.vm.$emit('sandbox-ui-image-click', { src: 'data:text/html,<script>1</script>', alt: 'x' })
    turn.vm.$emit('sandbox-ui-image-click', { src: 'https://evil.example/leak.png', alt: 'remote' })
    turn.vm.$emit('sandbox-ui-image-click', { src: 'data:image/svg+xml,<svg/>', alt: 'svg' })
    await wrapper.vm.$nextTick()
    expect(
      document.body.querySelector('[data-testid="home-message-sandbox-ui-lightbox"]')
    ).toBeNull()
    expect(wrapper.emitted('sandbox-ui-image-click')).toBeUndefined()

    const safeDataUri = 'data:image/png;base64,iVBORw0KGgo='
    turn.vm.$emit('sandbox-ui-image-click', { src: safeDataUri, alt: 'Orbit chart' })
    await wrapper.vm.$nextTick()

    const lightbox = document.body.querySelector('[data-testid="home-message-sandbox-ui-lightbox"]')
    expect(lightbox).not.toBeNull()
    expect(lightbox?.querySelector('img')?.getAttribute('src')).toBe(safeDataUri)
    expect(lightbox?.textContent).toContain('Orbit chart')
    expect(wrapper.emitted('sandbox-ui-image-click')?.[0]?.[0]).toEqual({
      src: safeDataUri,
      alt: 'Orbit chart'
    })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()
    expect(
      document.body.querySelector('[data-testid="home-message-sandbox-ui-lightbox"]')
    ).toBeNull()
  })
})
