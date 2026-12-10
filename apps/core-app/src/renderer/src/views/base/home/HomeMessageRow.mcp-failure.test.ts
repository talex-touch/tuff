// @vitest-environment jsdom
import type { AiMessagePart, AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import { describeToolCallError, toMessageSegments } from '@talex-touch/intelligence-uikit/utils'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import { ref } from 'vue'
import enUS from '~/modules/lang/en-US.json'
import zhCN from '~/modules/lang/zh-CN.json'
import type { ConversationMessage } from '~/modules/conversation/useHomeConversation'
import { homeMessageContextKey } from './composables/home-message-context'
import HomeMessageRow from './HomeMessageRow.vue'
import HomePreviewActivity from './preview/HomePreviewActivity.vue'

enableAutoUnmount(afterEach)

const i18nHolder = vi.hoisted(() => ({
  current: null as ReturnType<typeof createI18n> | null
}))

vi.mock('vue-i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-i18n')>()
  return {
    ...actual,
    useI18n: () => i18nHolder.current!.global
  }
})

vi.mock('@talex-touch/intelligence-uikit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/intelligence-uikit')>()
  return {
    ...actual,
    TxAiAssistantTurn: {
      props: {
        segments: { type: Array, required: true },
        hasToolFace: { type: Function, default: undefined },
        toolCallProps: { type: Object, default: () => ({}) }
      },
      template: `
        <div data-testid="ai-turn">
          <template v-for="seg in segments" :key="seg.id">
            <slot
              v-if="seg.kind === 'tool' && $slots.tool && (!hasToolFace || hasToolFace(seg.part))"
              name="tool"
              :segment="seg"
            />
            <div
              v-else-if="seg.kind === 'tool'"
              data-testid="default-tool-card"
              :data-tool-id="seg.part.id"
            >
              {{ seg.part.error }}
            </div>
          </template>
        </div>
      `
    }
  }
})

vi.mock('@talex-touch/tuffex-ai/tool-call-card', () => ({
  TxToolCallCard: {
    props: {
      toolCall: { type: Object, required: true },
      errorLabel: { type: String, default: 'Failed' }
    },
    template:
      '<div data-testid="tx-tool-call-card" :data-status="toolCall.status">{{ toolCall.name }}: {{ toolCall.error }}</div>'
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

function createAssistantMessage(id: string, parts: AiMessagePart[]): ConversationMessage {
  return {
    id,
    role: 'assistant',
    content: '',
    status: 'complete',
    createdAt: 1000,
    parts
  }
}

function createContext(t: (key: string) => string) {
  return {
    [homeMessageContextKey as symbol]: {
      segmentsOf: (message: ConversationMessage) =>
        toMessageSegments(message.parts ?? [], false, {
          toolError: (error) => describeToolCallError(error, t)
        }),
      submittedForms: new Set<string>(),
      formDrafts: new Map(),
      submitForm: vi.fn(),
      handleOpenUIAction: vi.fn(),
      showToolPayload: false,
      payloadFor: ref(null),
      toolCallLabels: { errorLabel: 'Failed' },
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

describe('#971 MCP disconnect vs tool-failed end-to-end surfacing', () => {
  it('distinguishes MCP_SERVER_UNAVAILABLE from MCP_TOOL_FAILED across UI cards and Activity view in en-US and zh-CN', () => {
    const unavailablePart: AiToolCallPart & { type: 'tool-call' } = {
      type: 'tool-call',
      id: 'call-unavailable',
      name: 'mcp.github.search',
      status: 'error',
      error: 'MCP_SERVER_UNAVAILABLE: MCP server is unavailable.'
    }
    const toolFailedPart: AiToolCallPart & { type: 'tool-call' } = {
      type: 'tool-call',
      id: 'call-tool-failed',
      name: 'mcp.github.create_issue',
      status: 'error',
      error: 'MCP_TOOL_FAILED: MCP tool execution failed.'
    }
    const plainToolPart: AiToolCallPart & { type: 'tool-call' } = {
      type: 'tool-call',
      id: 'call-plain',
      name: 'read_file',
      status: 'error',
      error: 'TOOL_NOT_FOUND: Tool is not available.'
    }

    for (const locale of ['en-US', 'zh-CN'] as const) {
      const i18n = createI18n({
        legacy: false,
        locale,
        messages: { 'en-US': enUS, 'zh-CN': zhCN }
      })
      i18nHolder.current = i18n as never
      const t = (key: string) => i18n.global.t(key)

      const rowWrapper = mount(HomeMessageRow, {
        props: {
          message: createAssistantMessage(`msg-${locale}`, [
            unavailablePart,
            toolFailedPart,
            plainToolPart
          ]),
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
          provide: createContext(t)
        }
      })

      const mcpBlocks = rowWrapper.findAll('[data-testid="home-message-mcp-tool-failure"]')
      expect(mcpBlocks).toHaveLength(2)

      const disconnectedBlock = mcpBlocks[0]
      expect(disconnectedBlock.attributes('data-mcp-failure-reason')).toBe('server-unavailable')
      expect(disconnectedBlock.text()).toContain(t('home.toolErrors.mcpServerUnavailable'))
      expect(disconnectedBlock.text()).toContain(t('home.toolErrors.mcpServerUnavailableBadge'))
      expect(disconnectedBlock.text()).toContain(t('home.toolErrors.mcpServerUnavailableHint'))

      const toolFailedBlock = mcpBlocks[1]
      expect(toolFailedBlock.attributes('data-mcp-failure-reason')).toBe('tool-failed')
      expect(toolFailedBlock.text()).toContain(t('home.toolErrors.mcpToolFailed'))
      expect(toolFailedBlock.text()).toContain(t('home.toolErrors.mcpToolFailedBadge'))
      expect(toolFailedBlock.text()).toContain(t('home.toolErrors.mcpToolFailedHint'))

      expect(disconnectedBlock.text()).not.toBe(toolFailedBlock.text())

      // Non-MCP failures still flow through the standard tool card slot without MCP hint.
      const plainCards = rowWrapper.findAll('[data-testid="default-tool-card"]')
      expect(plainCards).toHaveLength(1)
      expect(plainCards[0].attributes('data-tool-id')).toBe('call-plain')

      // Activity panel also surfaces distinct hints for disconnected vs tool-failed MCP errors.
      const activityWrapper = mount(HomePreviewActivity, {
        props: {
          loading: false,
          gateway: [],
          turns: [
            {
              messageId: `msg-${locale}`,
              messageIndex: 0,
              status: 'failed',
              request: {
                prompt: 'run mcp tools'
              },
              response: {
                messageId: `msg-${locale}`,
                status: 'failed',
                content: ''
              },
              rawPayload: {},
              tools: [
                {
                  key: 'call-unavailable',
                  callId: 'call-unavailable',
                  name: 'mcp.github.search',
                  status: 'error',
                  error: unavailablePart.error
                },
                {
                  key: 'call-tool-failed',
                  callId: 'call-tool-failed',
                  name: 'mcp.github.create_issue',
                  status: 'error',
                  error: toolFailedPart.error
                }
              ]
            }
          ]
        }
      })

      const activityHints = activityWrapper.findAll('[data-testid="home-preview-mcp-failure-hint"]')
      expect(activityHints).toHaveLength(2)
      expect(activityHints[0].attributes('data-mcp-failure-reason')).toBe('server-unavailable')
      expect(activityHints[0].text()).toContain(t('home.toolErrors.mcpServerUnavailableHint'))
      expect(activityHints[1].attributes('data-mcp-failure-reason')).toBe('tool-failed')
      expect(activityHints[1].text()).toContain(t('home.toolErrors.mcpToolFailedHint'))
    }
  })
})
