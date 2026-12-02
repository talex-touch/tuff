import type { Component, PropType, VNode } from 'vue'
import { createTextVNode, defineComponent, h, ref } from 'vue'
import { getHostSlotNodes } from '../runtime/factory'

function renderNodeOrText(content: unknown, className: string): VNode {
  if (typeof Node !== 'undefined' && content instanceof Node) {
    return h('div', {
      class: className,
      ref: (el: unknown) => {
        if (el instanceof HTMLElement && (el.childNodes.length !== 1 || el.firstChild !== content))
          el.replaceChildren(content)
      },
    })
  }
  return createTextVNode(content == null ? '' : String(content))
}

function defaultStreamItemText(item: unknown): string {
  if (item == null)
    return ''
  if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
    return String(item)
  if (typeof item === 'object') {
    const record = item as Record<string, unknown>
    for (const key of ['content', 'text', 'label', 'title', 'name', 'id']) {
      const value = record[key]
      if (typeof value === 'string' && value.length > 0)
        return value
    }
  }
  return String(item)
}

/**
 * Fallback `transformProps` helper for Markdown / streaming text elements whose primary
 * string prop (`content`) can also be authored as Light DOM text content.
 */
export function withTextSlotFallback(
  propKey: string,
  options?: { skipWhen?: string, trim?: boolean },
): (coerced: Record<string, unknown>, ctx: { host: HTMLElement | null }) => Record<string, unknown> {
  return (coerced, { host }) => {
    if (coerced[propKey] !== undefined)
      return coerced
    if (options?.skipWhen && coerced[options.skipWhen] !== undefined)
      return coerced
    const raw = getHostSlotNodes(host, 'default')
      .map(n => n.textContent ?? '')
      .join('')
    const text = options?.trim === false ? raw : raw.trim()
    if (!text)
      return coerced
    return {
      ...coerced,
      [propKey]: text,
    }
  }
}

/**
 * Fallback `transformProps` helper for code/diagram blocks (`tx-code-stream`, `tx-code-block`,
 * `tx-mermaid-block`). Preserves internal indentation while stripping outer blank newlines.
 */
export function withCodeSlotFallback(
  propKey = 'code',
): (coerced: Record<string, unknown>, ctx: { host: HTMLElement | null }) => Record<string, unknown> {
  return (coerced, { host }) => {
    if (coerced[propKey] !== undefined)
      return coerced
    const raw = getHostSlotNodes(host, 'default')
      .map(n => n.textContent ?? '')
      .join('')
    if (!raw.trim())
      return coerced
    return {
      ...coerced,
      [propKey]: raw.replace(/^\r?\n+|\r?\n+$/g, ''),
    }
  }
}

/**
 * Wrap `TxConversationStream`, whose rows come from a scoped `#item` slot that Light DOM
 * cannot repeat. `renderItem(item, index)` returns each row as a DOM node or text; without
 * it, each row displays `item.content` / `item.text` / `String(item)`.
 */
export function createWcConversationStreamAdapter(inner: Component): Component {
  return defineComponent({
    name: 'WcTxConversationStream',
    inheritAttrs: false,
    props: {
      renderItem: {
        type: Function as PropType<(item: unknown, index: number) => unknown>,
        default: undefined,
      },
    },
    setup(props, { attrs, slots, expose }) {
      const streamRef = ref<Record<string, unknown> | null>(null)
      const forward = (method: string) => (...args: unknown[]): unknown => {
        const target = streamRef.value?.[method]
        return typeof target === 'function' ? (target as (...a: unknown[]) => unknown)(...args) : target
      }
      expose({
        scrollToBottom: forward('scrollToBottom'),
        scrollToIndex: forward('scrollToIndex'),
        tweenToBottom: forward('tweenToBottom'),
        atBottom: () => Boolean(streamRef.value?.atBottom ?? true),
        following: () => Boolean(streamRef.value?.following ?? true),
      })
      return () => {
        const renderItem = props.renderItem
        return h(
          inner,
          { ...attrs, ref: streamRef },
          {
            ...slots,
            item: ({ item, index }: { item: unknown, index: number }) => [
              renderItem
                ? renderNodeOrText(renderItem(item, index), 'tx-wc-conversation-stream-item')
                : h('div', { class: 'tx-wc-conversation-stream-item' }, defaultStreamItemText(item)),
            ],
          },
        )
      }
    },
  })
}

/**
 * Wrap `TxChatList`, adding an optional `renderItem(message, index)` callback for custom
 * per-message rendering while preserving built-in `TxChatMessage` rendering by default.
 */
export function createWcChatListAdapter(inner: Component): Component {
  return defineComponent({
    name: 'WcTxChatList',
    inheritAttrs: false,
    props: {
      renderItem: {
        type: Function as PropType<(message: unknown, index: number) => unknown>,
        default: undefined,
      },
    },
    setup(props, { attrs, slots, expose }) {
      const listRef = ref<Record<string, unknown> | null>(null)
      const forward = (method: string) => (...args: unknown[]): unknown => {
        const target = listRef.value?.[method]
        return typeof target === 'function' ? (target as (...a: unknown[]) => unknown)(...args) : target
      }
      expose({
        scrollToBottom: forward('scrollToBottom'),
        scrollToIndex: forward('scrollToIndex'),
        tweenToBottom: forward('tweenToBottom'),
        atBottom: () => Boolean(listRef.value?.atBottom ?? true),
        following: () => Boolean(listRef.value?.following ?? true),
      })
      return () => {
        const renderItem = props.renderItem
        const mergedSlots: Record<string, (...args: never[]) => unknown> = {
          ...(slots as Record<string, (...args: never[]) => unknown>),
        }
        if (renderItem) {
          mergedSlots.item = (({ item, index }: { item: unknown, index: number }) => [
            renderNodeOrText(renderItem(item, index), 'tx-wc-chat-list-item'),
          ]) as (...args: never[]) => unknown
        }
        return h(
          inner,
          { ...attrs, ref: listRef },
          Object.keys(mergedSlots).length > 0 ? mergedSlots : undefined,
        )
      }
    },
  })
}

/**
 * Wrap `TxFlowchart`, adding an optional `renderNode(node, index)` callback for custom node
 * bodies while falling back to `TxFlowchart`'s built-in card fields (`title`, `description`,
 * `meta`, `badge`) when `renderNode` is unset.
 */
export function createWcFlowchartAdapter(inner: Component): Component {
  return defineComponent({
    name: 'WcTxFlowchart',
    inheritAttrs: false,
    props: {
      renderNode: {
        type: Function as PropType<(node: unknown, index: number) => unknown>,
        default: undefined,
      },
    },
    setup(props, { attrs, slots, expose }) {
      const flowRef = ref<Record<string, unknown> | null>(null)
      const forward = (method: string) => (...args: unknown[]): unknown => {
        const target = flowRef.value?.[method]
        return typeof target === 'function' ? (target as (...a: unknown[]) => unknown)(...args) : target
      }
      expose({
        fitView: forward('fitView'),
        zoomIn: forward('zoomIn'),
        zoomOut: forward('zoomOut'),
        resetView: forward('resetView'),
        centerOn: forward('centerOn'),
        getViewport: forward('getViewport'),
      })
      return () => {
        const renderNode = props.renderNode
        const mergedSlots: Record<string, (...args: never[]) => unknown> = {
          ...(slots as Record<string, (...args: never[]) => unknown>),
        }
        if (renderNode) {
          mergedSlots.node = (({ node, index }: { node: unknown, index: number }) => [
            renderNodeOrText(renderNode(node, index), 'tx-wc-flowchart-node'),
          ]) as (...args: never[]) => unknown
        }
        return h(
          inner,
          { ...attrs, ref: flowRef },
          Object.keys(mergedSlots).length > 0 ? mergedSlots : undefined,
        )
      }
    },
  })
}

/**
 * Wrap `TxInsightCards`, adding an optional `renderPage(page, index)` callback so multi-page
 * card bodies can be rendered dynamically from JS when a static default slot is not enough.
 */
export function createWcInsightCardsAdapter(inner: Component): Component {
  return defineComponent({
    name: 'WcTxInsightCards',
    inheritAttrs: false,
    props: {
      renderPage: {
        type: Function as PropType<(page: unknown, index: number) => unknown>,
        default: undefined,
      },
    },
    setup(props, { attrs, slots, expose }) {
      const cardsRef = ref<Record<string, unknown> | null>(null)
      const forward = (method: string) => (...args: unknown[]): unknown => {
        const target = cardsRef.value?.[method]
        return typeof target === 'function' ? (target as (...a: unknown[]) => unknown)(...args) : target
      }
      expose({
        previous: forward('previous'),
        next: forward('next'),
        goTo: forward('goTo'),
      })
      return () => {
        const renderPage = props.renderPage
        const mergedSlots: Record<string, (...args: never[]) => unknown> = {
          ...(slots as Record<string, (...args: never[]) => unknown>),
        }
        if (renderPage) {
          mergedSlots.default = (({ page, index }: { page: unknown, index: number }) => [
            renderNodeOrText(renderPage(page, index), 'tx-wc-insight-page'),
          ]) as (...args: never[]) => unknown
        }
        return h(
          inner,
          { ...attrs, ref: cardsRef },
          Object.keys(mergedSlots).length > 0 ? mergedSlots : undefined,
        )
      }
    },
  })
}
