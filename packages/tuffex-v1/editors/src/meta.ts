import { defineTxVerticalComponentMeta, defineTxVerticalPackageMeta } from '@talex-touch/tuffex-v1-machines'

export const TX_V1_CODE_BLOCK_META = defineTxVerticalComponentMeta({
  name: 'TxV1CodeBlock',
  tagName: 'tx-v1-code-block',
  vertical: 'editors',
  packageName: '@talex-touch/tuffex-v1-editors',
  category: 'editors',
  surfaceRole: 'content',
  parts: ['root', 'header', 'filename', 'language', 'copy', 'pre', 'code', 'line', 'line-number'],
  description: 'Zero-v-html syntax-tokenized code block with line numbers, highlighted lines, and clipboard copy.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_MARKDOWN_PREVIEW_META = defineTxVerticalComponentMeta({
  name: 'TxV1MarkdownPreview',
  tagName: 'tx-v1-markdown-preview',
  vertical: 'editors',
  packageName: '@talex-touch/tuffex-v1-editors',
  category: 'editors',
  surfaceRole: 'content',
  parts: ['root', 'heading', 'paragraph', 'list', 'blockquote', 'code-block', 'link', 'hr'],
  description: 'AST-rendered XSS-safe markdown preview with strict URL protocol sanitization and zero raw HTML execution.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_EDITORS_COMPONENT_META = Object.freeze([
  TX_V1_CODE_BLOCK_META,
  TX_V1_MARKDOWN_PREVIEW_META,
])

export const TX_V1_EDITORS_PACKAGE_META = defineTxVerticalPackageMeta({
  id: 'editors',
  packageName: '@talex-touch/tuffex-v1-editors',
  layer: 2,
  version: '1.0.0-alpha.0',
  license: 'MIT',
  description: 'Safe syntax-tokenized code blocks and sanitized AST markdown previews with zero heavy runtime deps.',
  dependencies: [
    '@talex-touch/tuffex-v1-machines',
    '@talex-touch/tuffex-v1-vue',
  ],
  components: TX_V1_EDITORS_COMPONENT_META,
})
