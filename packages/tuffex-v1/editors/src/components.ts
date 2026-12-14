import type { TxSpace, TxSurface } from '@talex-touch/tuffex-v1-machines'
import type { PropType, VNodeChild } from 'vue'
import type { TxV1MarkdownInlineNode } from './parser.js'
import { compactAttrs, resolveSurface } from '@talex-touch/tuffex-v1-machines'
import { TxBadge, TxButton, useTxSurface } from '@talex-touch/tuffex-v1-vue'
import { defineComponent, h, onBeforeUnmount, ref } from 'vue'
import { parseSafeMarkdown, tokenizeCodeLine } from './parser.js'

// ---------------------------------------------------------------------------
// TxV1CodeBlock
// ---------------------------------------------------------------------------
export const TxV1CodeBlock = defineComponent({
  name: 'TxV1CodeBlock',
  props: {
    code: {
      type: String,
      required: true,
    },
    language: {
      type: String,
      default: 'text',
    },
    filename: {
      type: String,
      default: undefined,
    },
    showLineNumbers: {
      type: Boolean,
      default: true,
    },
    highlightLines: {
      type: Array as PropType<readonly number[]>,
      default: () => [],
    },
    copyable: {
      type: Boolean,
      default: true,
    },
    wrap: {
      type: Boolean,
      default: false,
    },
    surface: {
      type: String as PropType<TxSurface>,
      default: undefined,
    },
  },
  emits: ['copy'],
  setup(props, { emit }) {
    const surfaceConfig = useTxSurface()
    const copied = ref(false)
    let copyTimer: ReturnType<typeof setTimeout> | null = null

    onBeforeUnmount(() => {
      if (copyTimer !== null)
        clearTimeout(copyTimer)
    })

    const handleCopy = async () => {
      try {
        const clipboard = globalThis.navigator?.clipboard
        if (clipboard?.writeText)
          await clipboard.writeText(props.code)
      }
      catch {
        // Clipboard permission unavailable in headless/sandbox environments
      }
      copied.value = true
      emit('copy', props.code)
      if (copyTimer !== null)
        clearTimeout(copyTimer)
      copyTimer = setTimeout(() => {
        copied.value = false
      }, 1500)
    }

    return () => {
      const resolvedSurface = resolveSurface(props.surface, 'content', surfaceConfig.value, 'recessed')
      const lines = props.code.replace(/\r\n/g, '\n').split('\n')
      const highlighted = new Set(props.highlightLines)

      return h(
        'div',
        compactAttrs({
          'data-tx-component': 'code-block',
          'data-tx-part': 'root',
          'data-tx-squircle': '',
          'data-surface': resolvedSurface,
          'data-language': props.language,
          'data-wrap': props.wrap ? 'true' : undefined,
        }),
        [
          h('div', { 'data-tx-part': 'header' }, [
            h('div', { 'data-tx-part': 'meta' }, [
              props.filename ? h('span', { 'data-tx-part': 'filename' }, props.filename) : null,
              h(TxBadge, { tone: 'neutral', variant: 'outline', size: 'xs' }, () => props.language),
            ]),
            props.copyable
              ? h(
                  TxButton,
                  {
                    'data-tx-part': 'copy',
                    'variant': 'ghost',
                    'size': 'xs',
                    'ariaLabel': copied.value ? 'Copied code' : 'Copy code',
                    'onClick': handleCopy,
                  },
                  () => (copied.value ? 'Copied' : 'Copy'),
                )
              : null,
          ]),
          h('pre', { 'data-tx-part': 'pre' }, [
            h(
              'code',
              { 'data-tx-part': 'code' },
              lines.map((lineText, idx) => {
                const lineNumber = idx + 1
                const tokens = tokenizeCodeLine(lineText, props.language)
                return h(
                  'span',
                  compactAttrs({
                    'key': lineNumber,
                    'data-tx-part': 'line',
                    'data-line': lineNumber,
                    'data-highlighted': highlighted.has(lineNumber) ? 'true' : undefined,
                  }),
                  [
                    props.showLineNumbers
                      ? h('span', { 'data-tx-part': 'line-number', 'aria-hidden': 'true' }, String(lineNumber))
                      : null,
                    h(
                      'span',
                      { 'data-tx-part': 'line-content' },
                      tokens.map((tok, tokIdx) =>
                        h(
                          'span',
                          {
                            'key': tokIdx,
                            'data-tx-token': tok.kind,
                          },
                          tok.text,
                        ),
                      ),
                    ),
                  ],
                )
              }),
            ),
          ]),
        ],
      )
    }
  },
})

// ---------------------------------------------------------------------------
// TxV1MarkdownPreview (AST -> Vue VNodes, zero v-html)
// ---------------------------------------------------------------------------
function renderInlineVNodes(
  nodes: readonly TxV1MarkdownInlineNode[],
  allowExternalLinks: boolean,
): VNodeChild[] {
  return nodes.map((node, idx) => {
    switch (node.type) {
      case 'text':
        return node.value
      case 'code':
        return h('code', { 'key': idx, 'data-tx-part': 'inline-code' }, node.value)
      case 'strong':
        return h('strong', { key: idx }, node.value)
      case 'em':
        return h('em', { key: idx }, node.value)
      case 'link': {
        if (!node.href) {
          return h(
            'span',
            {
              'key': idx,
              'data-tx-part': 'link',
              'data-sanitized-href': 'true',
            },
            node.label,
          )
        }
        const isExternal = /^https?:\/\//i.test(node.href)
        return h(
          'a',
          compactAttrs({
            'key': idx,
            'data-tx-part': 'link',
            'href': node.href,
            'target': isExternal && allowExternalLinks ? '_blank' : undefined,
            'rel': isExternal ? 'noopener noreferrer' : undefined,
          }),
          node.label,
        )
      }
      default:
        return null
    }
  })
}

export const TxV1MarkdownPreview = defineComponent({
  name: 'TxV1MarkdownPreview',
  props: {
    source: {
      type: String,
      required: true,
    },
    allowExternalLinks: {
      type: Boolean,
      default: true,
    },
    padding: {
      type: String as PropType<TxSpace>,
      default: 'md',
    },
    surface: {
      type: String as PropType<TxSurface>,
      default: undefined,
    },
  },
  setup(props) {
    const surfaceConfig = useTxSurface()

    return () => {
      const resolvedSurface = resolveSurface(props.surface, 'content', surfaceConfig.value, 'solid')
      const blocks = parseSafeMarkdown(props.source)

      return h(
        'div',
        compactAttrs({
          'data-tx-component': 'markdown-preview',
          'data-tx-part': 'root',
          'data-tx-squircle': '',
          'data-surface': resolvedSurface,
          'data-padding': props.padding,
        }),
        blocks.map((block, idx) => {
          switch (block.type) {
            case 'heading':
              return h(
                `h${block.level}`,
                { 'key': idx, 'data-tx-part': 'heading', 'data-level': block.level },
                renderInlineVNodes(block.children, props.allowExternalLinks),
              )
            case 'paragraph':
              return h(
                'p',
                { 'key': idx, 'data-tx-part': 'paragraph' },
                renderInlineVNodes(block.children, props.allowExternalLinks),
              )
            case 'blockquote':
              return h(
                'blockquote',
                { 'key': idx, 'data-tx-part': 'blockquote' },
                renderInlineVNodes(block.children, props.allowExternalLinks),
              )
            case 'hr':
              return h('hr', { 'key': idx, 'data-tx-part': 'hr' })
            case 'code':
              return h(
                'pre',
                { 'key': idx, 'data-tx-part': 'code-block', 'data-language': block.language },
                [h('code', block.code)],
              )
            case 'list':
              return h(
                block.ordered ? 'ol' : 'ul',
                { 'key': idx, 'data-tx-part': 'list' },
                block.items.map((item, itemIdx) =>
                  h('li', { key: itemIdx }, renderInlineVNodes(item, props.allowExternalLinks)),
                ),
              )
            default:
              return null
          }
        }),
      )
    }
  },
})
