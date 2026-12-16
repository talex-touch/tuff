import { defineTxVerticalComponentMeta, defineTxVerticalPackageMeta } from '@talex-touch/tuffex-v1-machines'

export const TX_V1_CHAT_MESSAGE_META = defineTxVerticalComponentMeta({
  name: 'TxV1ChatMessage',
  tagName: 'tx-v1-chat-message',
  vertical: 'ai',
  packageName: '@talex-touch/tuffex-v1-ai',
  category: 'ai',
  surfaceRole: 'content',
  parts: ['root', 'header', 'author', 'timestamp', 'body', 'cursor', 'footer'],
  description: 'Accessible AI chat message bubble with role semantics, streaming live region, and solid content surface.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_TOOL_CALL_CARD_META = defineTxVerticalComponentMeta({
  name: 'TxV1ToolCallCard',
  tagName: 'tx-v1-tool-call-card',
  vertical: 'ai',
  packageName: '@talex-touch/tuffex-v1-ai',
  category: 'ai',
  surfaceRole: 'content',
  parts: ['root', 'trigger', 'name', 'status', 'duration', 'details', 'payload'],
  description: 'Collapsible AI tool invocation inspector with status tone badge, latency readout, and safe payload serialization.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_THINKING_BLOCK_META = defineTxVerticalComponentMeta({
  name: 'TxV1ThinkingBlock',
  tagName: 'tx-v1-thinking-block',
  vertical: 'ai',
  packageName: '@talex-touch/tuffex-v1-ai',
  category: 'ai',
  surfaceRole: 'content',
  parts: ['root', 'trigger', 'indicator', 'title', 'duration', 'content', 'steps'],
  description: 'Disclosure block for chain-of-thought reasoning traces with live thinking state and step list.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_AI_COMPOSER_META = defineTxVerticalComponentMeta({
  name: 'TxV1AiComposer',
  tagName: 'tx-v1-ai-composer',
  vertical: 'ai',
  packageName: '@talex-touch/tuffex-v1-ai',
  category: 'ai',
  surfaceRole: 'content',
  parts: ['root', 'textarea', 'toolbar', 'counter', 'actions'],
  description: 'Keyboard-driven AI prompt composer supporting Enter submission, Shift+Enter newline, and streaming stop.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_AI_COMPONENT_META = Object.freeze([
  TX_V1_CHAT_MESSAGE_META,
  TX_V1_TOOL_CALL_CARD_META,
  TX_V1_THINKING_BLOCK_META,
  TX_V1_AI_COMPOSER_META,
])

export const TX_V1_AI_PACKAGE_META = defineTxVerticalPackageMeta({
  id: 'ai',
  packageName: '@talex-touch/tuffex-v1-ai',
  layer: 2,
  version: '1.0.0-alpha.0',
  license: 'MIT',
  description: 'AI conversation, reasoning disclosure, tool-call inspector, and prompt composer primitives.',
  dependencies: [
    '@talex-touch/tuffex-v1-machines',
    '@talex-touch/tuffex-v1-vue',
  ],
  components: TX_V1_AI_COMPONENT_META,
})
