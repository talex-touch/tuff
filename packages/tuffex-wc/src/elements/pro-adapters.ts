import type { Component, PropType, VNode } from 'vue'
import { createTextVNode, defineComponent, h, ref } from 'vue'
import { getHostSlotNodes } from '../runtime/factory'

/**
 * Pass the custom element host to an adapter below. The adapters place the host's
 * Light DOM nodes themselves, because the generic slot outlet renders them in
 * exactly one place and gives them no box of their own.
 */
export function withWcHost(
  coerced: Record<string, unknown>,
  ctx: { host: HTMLElement | null },
): Record<string, unknown> {
  return { ...coerced, wcHost: ctx.host }
}

const wcHostProp = {
  type: Object as PropType<HTMLElement | null>,
  default: null,
}

function isMeaningfulNode(node: Node): boolean {
  if (node.nodeType === 8)
    return false
  if (node.nodeType === 3)
    return Boolean(node.textContent?.trim())
  return true
}

function adoptNodes(el: unknown, nodes: readonly Node[]): void {
  if (!(el instanceof HTMLElement))
    return
  for (const node of nodes) {
    if (node.parentNode !== el)
      el.appendChild(node)
  }
}

/**
 * A real box holding host content. Transitions animate the element they wrap, and a
 * `<slot>` or `display:contents` outlet has no box, so the enter/leave classes would
 * land on something that is never drawn. Under Shadow DOM a native slot does the work.
 */
function renderContentBox(
  host: HTMLElement | null,
  className: string,
  key: string | number,
  nodes?: readonly Node[],
): VNode {
  if (host?.shadowRoot)
    return h('div', { key, class: className }, [h('slot')])
  const content = nodes ?? getHostSlotNodes(host, 'default')
  return h('div', {
    key,
    class: className,
    ref: (el: unknown) => adoptNodes(el, content),
  })
}

/**
 * Wrap a TuffEx transition so its content can enter and leave: the host's children
 * mount in one `.tx-wc-transition-content` box, rendered while `show` is true.
 */
export function createWcTransitionAdapter(inner: Component, name: string): Component {
  return defineComponent({
    name,
    inheritAttrs: false,
    props: {
      show: { type: Boolean, default: true },
      wcHost: wcHostProp,
    },
    setup(props, { attrs }) {
      return () => h(inner, attrs, {
        default: () => (props.show ? [renderContentBox(props.wcHost, 'tx-wc-transition-content', 'content')] : []),
      })
    },
  })
}

/**
 * Wrap `TxStagger` so each child of the host gets its own keyed box, which is what
 * the inner `TransitionGroup` needs to give every child its own delay. Under Shadow
 * DOM the children share one box, as a single native slot cannot be split.
 */
export function createWcStaggerAdapter(inner: Component): Component {
  return defineComponent({
    name: 'WcTxStagger',
    inheritAttrs: false,
    props: {
      wcHost: wcHostProp,
    },
    setup(props, { attrs }) {
      return () => {
        const host = props.wcHost
        const items = !host || host.shadowRoot
          ? [renderContentBox(host, 'tx-wc-stagger-item', 0)]
          : getHostSlotNodes(host, 'default')
              .filter(isMeaningfulNode)
              .map((node, index) => renderContentBox(host, 'tx-wc-stagger-item', index, [node]))
        return h(inner, attrs, { default: () => items })
      }
    },
  })
}

function renderListItem(content: unknown): VNode {
  if (typeof Node !== 'undefined' && content instanceof Node) {
    return h('div', {
      class: 'tx-wc-virtual-list-item',
      ref: (el: unknown) => {
        if (el instanceof HTMLElement && (el.childNodes.length !== 1 || el.firstChild !== content))
          el.replaceChildren(content)
      },
    })
  }
  return createTextVNode(content == null ? '' : String(content))
}

/**
 * Wrap `TxVirtualList`, whose rows come from a scoped slot that Light DOM cannot
 * repeat. `renderItem(item, index)` returns the row as text or a DOM node; without
 * it each row shows the item itself.
 */
export function createWcVirtualListAdapter(inner: Component): Component {
  return defineComponent({
    name: 'WcTxVirtualList',
    inheritAttrs: false,
    props: {
      renderItem: {
        type: Function as PropType<(item: unknown, index: number) => unknown>,
        default: undefined,
      },
    },
    setup(props, { attrs, expose }) {
      const listRef = ref<Record<string, unknown> | null>(null)
      const forward = (method: string) => (...args: unknown[]): unknown => {
        const target = listRef.value?.[method]
        return typeof target === 'function' ? (target as (...a: unknown[]) => unknown)(...args) : undefined
      }
      expose({
        scrollToIndex: forward('scrollToIndex'),
        scrollToTop: forward('scrollToTop'),
        scrollToBottom: forward('scrollToBottom'),
      })
      return () => {
        const renderItem = props.renderItem
        return h(
          inner,
          { ...attrs, ref: listRef },
          renderItem
            ? { item: ({ item, index }: { item: unknown, index: number }) => [renderListItem(renderItem(item, index))] }
            : undefined,
        )
      }
    },
  })
}
