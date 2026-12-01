import type { App, Component, ComponentInternalInstance, ComponentOptions, Ref, VNode } from 'vue'
import type { PropCoerceKind, PropSchema } from './coerce'
import {
  computed,
  defineComponent,
  defineCustomElement,
  getCurrentInstance,
  h,
  onBeforeUnmount,
  ref,
  useHost,
  watch,
} from 'vue'
import { coercePropsBySchema, coercePropValue } from './coerce'
import { dispatchHostEvent, toVueListenerProp } from './events'
import { getTuffexShadowStyles } from './styles'

export interface DefineTxElementOptions {
  /** Override the canonical `tx-*` custom element tag name. */
  tagName?: string
  /**
   * Use Shadow DOM instead of Light DOM.
   * Defaults to `false` so global `--tx-*` design tokens, `.dark` / high-contrast
   * themes, and TuffEx BEM styles work seamlessly without FOUC or selector breaks.
   */
  shadowRoot?: boolean
  /** Additional CSS text strings to inject when `shadowRoot: true`. */
  styles?: string[]
  /** Optional CustomElementRegistry (defaults to `globalThis.customElements`). */
  registry?: CustomElementRegistry
}

export interface TxCustomElementConstructor extends CustomElementConstructor {
  readonly def?: ComponentOptions
}

export interface ModelSyncConfig {
  /** Inner Vue component prop name (e.g. `'modelValue'` or `'visible'`). */
  prop: string
  /** Inner Vue component update event name (e.g. `'update:modelValue'` or `'update:visible'`). */
  event: string
  /** Optional alias prop accepted on the WC host (e.g. `'modelValue'` aliasing `'visible'`). */
  aliasProp?: string
  /** Additional DOM event names to emit alongside the primary update event. */
  extraDomEvents?: string[]
  /** Whether to mirror internal updates back onto the host element property. Defaults to `true`. */
  reflectToHost?: boolean
  /**
   * The wrapped component keeps its own state while the host leaves the prop unset (e.g.
   * `TxFoldCorner` `progress`, whose hover preview only runs uncontrolled). Inner updates are
   * still dispatched, but they are neither fed back nor reflected until the host supplies a value.
   */
  innerStateWhenUnset?: boolean
}

export interface TxWrapperConfig {
  /** Custom element tag name, e.g. `'tx-button'`. */
  tag: string
  /** Wrapped TuffEx Vue component. */
  component: Component
  /** Prop coercion schema matching the wrapped component's truthful props. */
  props: PropSchema
  /**
   * Values handed to the wrapped component while the host leaves a prop unset, for props it
   * requires (`series`, `text`, `modelValue`): an element declared before its data is set
   * mounts instead of throwing. Arrays and objects are copied per element, and the host
   * property keeps reading `undefined` until it is set.
   */
  propDefaults?: Record<string, unknown>
  /** Vue event names emitted by the wrapped component that should re-dispatch as bubbling, composed CustomEvents. */
  emits?: string[]
  /** Slot names supported by the wrapped component (`'default'`, `'header'`, etc.). */
  slots?: string[]
  /**
   * Prefixes of dynamically named slots (e.g. `'panel-'` for `TxFoldPage`'s `panel-${id}`):
   * every host slot whose name starts with one is passed through as well.
   */
  slotPrefixes?: string[]
  /** Controlled + uncontrolled two-way model binding configuration. */
  model?: ModelSyncConfig
  /**
   * Further two-way models for components with several `v-model:*` bindings
   * (e.g. `v-model:expanded` next to `v-model`). Each one syncs exactly like `model`.
   */
  models?: ModelSyncConfig[]
  /**
   * Native DOM event names to stop at the inner component root so the host
   * dispatches a single clean CustomEvent instead of firing both native + custom.
   */
  suppressNativeEvents?: string[]
  /** Method / property names exposed by the inner component to forward onto the custom element host. */
  exposeMethods?: string[]
  /**
   * Host names for exposed methods whose own name is taken by a prop, mapped to the inner
   * name (e.g. `{ playSequence: 'play' }` for `TxDiffTable`, which also has a `play` prop).
   */
  exposeAliases?: Record<string, string>
  /** Promote `provide()` keys from the wrapped child component onto the CE root instance for nested custom elements. */
  promoteProvides?: boolean
  /**
   * Use imperative Light DOM slot outlets (`display:contents` ref containers) instead of
   * `<slot>` tags so slots rendered inside child `<Teleport>` / `<Transition>` / `v-if`
   * subtrees (e.g. Dialog, Drawer, Tooltip, Popover) project reliably on every open/close cycle.
   * Always on for async components, which render after the element's one slot pass.
   */
  teleportSlots?: boolean
  /** Optional transform hook to adjust props before passing them to the wrapped component. */
  transformProps?: (
    coerced: Record<string, unknown>,
    ctx: { host: HTMLElement | null },
  ) => Record<string, unknown>
}

interface VueElementInternals extends HTMLElement {
  _slots?: Record<string, Node[]>
  _props?: Record<string, unknown>
}

/**
 * Determine whether the host element actually has user-supplied content for a given slot name.
 * Checking this before passing slot functions preserves wrapped components' fallback content
 * (e.g. `TxTag`'s `label`, `TxBadge`'s `value`, `TxAvatar`'s `name`, `TxCard`'s optional header/footer).
 */
export function hasHostSlotContent(host: HTMLElement | null, slotName: string): boolean {
  if (!host)
    return false

  const internal = host as VueElementInternals
  // Light DOM mode (`shadowRoot: false`): Vue 3.5 populates `host._slots` before mount.
  if (internal._slots) {
    const nodes = internal._slots[slotName]
    if (!nodes || nodes.length === 0)
      return false
    if (slotName === 'default')
      return nodes.some(isMeaningfulSlotNode)
    return true
  }

  // Shadow DOM mode (`shadowRoot: true`): inspect host's direct childNodes.
  const childNodes = Array.from(host.childNodes)
  if (slotName === 'default') {
    return childNodes.some((node) => {
      if (node.nodeType === 1 && (node as Element).getAttribute('slot'))
        return false
      return isMeaningfulSlotNode(node)
    })
  }

  return childNodes.some(
    node => node.nodeType === 1 && (node as Element).getAttribute('slot') === slotName,
  )
}

function isMeaningfulSlotNode(node: Node): boolean {
  if (node.nodeType === 8) // Comment
    return false
  if (node.nodeType === 3) // Text
    return Boolean(node.textContent && node.textContent.trim().length > 0)
  return true
}

/**
 * Read raw slot nodes from a custom element host (works for both Light DOM and Shadow DOM).
 */
export function getHostSlotNodes(host: HTMLElement | null, slotName = 'default'): Node[] {
  if (!host)
    return []
  const internal = host as VueElementInternals
  if (internal._slots)
    return [...(internal._slots[slotName] ?? [])]

  const childNodes = Array.from(host.childNodes)
  if (slotName === 'default') {
    return childNodes.filter(
      node => !(node.nodeType === 1 && (node as Element).getAttribute('slot')),
    )
  }
  return childNodes.filter(
    node => node.nodeType === 1 && (node as Element).getAttribute('slot') === slotName,
  )
}

/** Names of the slots the host has content for (Light DOM and Shadow DOM). */
function getHostSlotNames(host: HTMLElement | null): string[] {
  if (!host)
    return []
  const internal = host as VueElementInternals
  if (internal._slots)
    return Object.keys(internal._slots)
  const names = new Set<string>()
  for (const node of Array.from(host.childNodes)) {
    const name = node.nodeType === 1 ? (node as Element).getAttribute('slot') : null
    if (name)
      names.add(name)
  }
  return [...names]
}

/**
 * Copy own `provides` (both string and symbol keys) from a child Vue component instance
 * onto the wrapper CE root instance so nested Vue custom elements inherit them via
 * Vue 3.5's `_inheritParentContext()`.
 */
export function promoteChildProvides(
  wrapperInstance: ComponentInternalInstance | null,
  childInstance: ComponentInternalInstance | null | undefined,
): void {
  if (!wrapperInstance || !childInstance)
    return
  const childProvides = (childInstance as unknown as { provides?: Record<PropertyKey, unknown> }).provides
  const wrapperProvides = (wrapperInstance as unknown as { provides?: Record<PropertyKey, unknown> }).provides
  if (!childProvides || !wrapperProvides || childProvides === wrapperProvides)
    return

  for (const key of Reflect.ownKeys(childProvides)) {
    wrapperProvides[key] = childProvides[key]
  }
}

/**
 * Complete static guard set covering standard Chromium/Firefox/Safari `HTMLElement.prototype`
 * properties (HTMLElement, HTMLOrForeignElement, ElementContentEditable, ElementCSSInlineStyle,
 * Animatable, Element, ARIAMixin, GlobalEventHandlers, Node, EventTarget).
 * Combined with a runtime `key in HTMLElement.prototype` check in `isNativeElementPropKey()`,
 * this ensures zero Vue 3.5 `defineCustomElement` dev prop-collision warnings across all browsers,
 * jsdom, and SSR environments.
 */
export const NATIVE_ELEMENT_PROP_KEYS: ReadonlySet<string> = new Set([
  // Node constants
  'ATTRIBUTE_NODE',
  'CDATA_SECTION_NODE',
  'COMMENT_NODE',
  'DOCUMENT_FRAGMENT_NODE',
  'DOCUMENT_NODE',
  'DOCUMENT_POSITION_CONTAINED_BY',
  'DOCUMENT_POSITION_CONTAINS',
  'DOCUMENT_POSITION_DISCONNECTED',
  'DOCUMENT_POSITION_FOLLOWING',
  'DOCUMENT_POSITION_IMPLEMENTATION_SPECIFIC',
  'DOCUMENT_POSITION_PRECEDING',
  'DOCUMENT_TYPE_NODE',
  'ELEMENT_NODE',
  'ENTITY_NODE',
  'ENTITY_REFERENCE_NODE',
  'NOTATION_NODE',
  'PROCESSING_INSTRUCTION_NODE',
  'TEXT_NODE',
  // HTMLElement & HTMLOrForeignElement & ElementContentEditable & ElementCSSInlineStyle
  'accessKey',
  'accessKeyLabel',
  'attachInternals',
  'attributeStyleMap',
  'autocapitalize',
  'autocorrect',
  'autofocus',
  'blur',
  'click',
  'contentEditable',
  'dataset',
  'dir',
  'draggable',
  'editContext',
  'enterKeyHint',
  'focus',
  'hidden',
  'hidePopover',
  'inert',
  'innerText',
  'inputMode',
  'isContentEditable',
  'lang',
  'nonce',
  'offsetHeight',
  'offsetLeft',
  'offsetParent',
  'offsetTop',
  'offsetWidth',
  'outerText',
  'popover',
  'showPopover',
  'spellcheck',
  'style',
  'tabIndex',
  'title',
  'togglePopover',
  'translate',
  'virtualKeyboardPolicy',
  'writingSuggestions',
  // ARIAMixin
  'ariaActiveDescendantElement',
  'ariaAtomic',
  'ariaAutoComplete',
  'ariaBrailleLabel',
  'ariaBrailleRoleDescription',
  'ariaBusy',
  'ariaChecked',
  'ariaColCount',
  'ariaColIndex',
  'ariaColIndexText',
  'ariaColSpan',
  'ariaControlsElements',
  'ariaCurrent',
  'ariaDescribedByElements',
  'ariaDescription',
  'ariaDetailsElements',
  'ariaDisabled',
  'ariaErrorMessageElements',
  'ariaExpanded',
  'ariaFlowToElements',
  'ariaHasPopup',
  'ariaHidden',
  'ariaInvalid',
  'ariaKeyShortcuts',
  'ariaLabel',
  'ariaLabelledByElements',
  'ariaLabelledby',
  'ariaLevel',
  'ariaLive',
  'ariaModal',
  'ariaMultiLine',
  'ariaMultiSelectable',
  'ariaOrientation',
  'ariaOwnsElements',
  'ariaPlaceholder',
  'ariaPosInSet',
  'ariaPressed',
  'ariaReadOnly',
  'ariaRelevant',
  'ariaRequired',
  'ariaRoleDescription',
  'ariaRowCount',
  'ariaRowIndex',
  'ariaRowIndexText',
  'ariaRowSpan',
  'ariaSelected',
  'ariaSetSize',
  'ariaSort',
  'ariaValueMax',
  'ariaValueMin',
  'ariaValueNow',
  'ariaValueText',
  'role',
  // Element & Animatable & CSSOM View & Shadow DOM & Fullscreen & Pointer Events
  'after',
  'animate',
  'assignedSlot',
  'attachShadow',
  'attributes',
  'before',
  'checkVisibility',
  'childElementCount',
  'children',
  'classList',
  'className',
  'clientHeight',
  'clientLeft',
  'clientTop',
  'clientWidth',
  'closest',
  'computedStyleMap',
  'currentCSSZoom',
  'elementTiming',
  'firstElementChild',
  'getAnimations',
  'getAttribute',
  'getAttributeNS',
  'getAttributeNames',
  'getAttributeNode',
  'getAttributeNodeNS',
  'getBoundingClientRect',
  'getClientRects',
  'getElementsByClassName',
  'getElementsByTagName',
  'getElementsByTagNameNS',
  'getHTML',
  'hasAttribute',
  'hasAttributeNS',
  'hasAttributes',
  'hasPointerCapture',
  'id',
  'innerHTML',
  'insertAdjacentElement',
  'insertAdjacentHTML',
  'insertAdjacentText',
  'lastElementChild',
  'localName',
  'matches',
  'moveBefore',
  'namespaceURI',
  'nextElementSibling',
  'outerHTML',
  'part',
  'prefix',
  'prepend',
  'previousElementSibling',
  'querySelector',
  'querySelectorAll',
  'releasePointerCapture',
  'remove',
  'removeAttribute',
  'removeAttributeNS',
  'removeAttributeNode',
  'replaceChildren',
  'replaceWith',
  'requestFullscreen',
  'requestPointerLock',
  'scroll',
  'scrollBy',
  'scrollHeight',
  'scrollIntoView',
  'scrollIntoViewIfNeeded',
  'scrollLeft',
  'scrollTo',
  'scrollTop',
  'scrollWidth',
  'setAttribute',
  'setAttributeNS',
  'setAttributeNode',
  'setAttributeNodeNS',
  'setHTMLUnsafe',
  'setPointerCapture',
  'shadowRoot',
  'slot',
  'tagName',
  'toggleAttribute',
  'webkitMatchesSelector',
  'webkitRequestFullScreen',
  'webkitRequestFullscreen',
  // Node & EventTarget
  'addEventListener',
  'append',
  'appendChild',
  'baseURI',
  'childNodes',
  'cloneNode',
  'compareDocumentPosition',
  'constructor',
  'contains',
  'dispatchEvent',
  'firstChild',
  'getRootNode',
  'hasChildNodes',
  'insertBefore',
  'isConnected',
  'isDefaultNamespace',
  'isEqualNode',
  'isSameNode',
  'lastChild',
  'lookupNamespaceURI',
  'lookupPrefix',
  'nextSibling',
  'nodeName',
  'nodeType',
  'nodeValue',
  'normalize',
  'ownerDocument',
  'parentElement',
  'parentNode',
  'previousSibling',
  'removeChild',
  'removeEventListener',
  'replaceChild',
  'textContent',
  'when',
  // GlobalEventHandlers
  'onabort',
  'onanimationcancel',
  'onanimationend',
  'onanimationiteration',
  'onanimationstart',
  'onauxclick',
  'onbeforeinput',
  'onbeforematch',
  'onbeforetoggle',
  'onbeforexrselect',
  'onblur',
  'oncancel',
  'oncanplay',
  'oncanplaythrough',
  'onchange',
  'onclick',
  'onclose',
  'oncommand',
  'oncontentvisibilityautostatechange',
  'oncontextlost',
  'oncontextmenu',
  'oncontextrestored',
  'oncopy',
  'oncuechange',
  'oncut',
  'ondblclick',
  'ondrag',
  'ondragend',
  'ondragenter',
  'ondragleave',
  'ondragover',
  'ondragstart',
  'ondrop',
  'ondurationchange',
  'onemptied',
  'onended',
  'onerror',
  'onfocus',
  'onformdata',
  'onfullscreenchange',
  'onfullscreenerror',
  'ongotpointercapture',
  'oninput',
  'oninvalid',
  'onkeydown',
  'onkeypress',
  'onkeyup',
  'onload',
  'onloadeddata',
  'onloadedmetadata',
  'onloadstart',
  'onlostpointercapture',
  'onmousedown',
  'onmouseenter',
  'onmouseleave',
  'onmousemove',
  'onmouseout',
  'onmouseover',
  'onmouseup',
  'onmousewheel',
  'onpaste',
  'onpause',
  'onplay',
  'onplaying',
  'onpointercancel',
  'onpointerdown',
  'onpointerenter',
  'onpointerleave',
  'onpointermove',
  'onpointerout',
  'onpointerover',
  'onpointerrawupdate',
  'onpointerup',
  'onprogress',
  'onratechange',
  'onreset',
  'onresize',
  'onscroll',
  'onscrollend',
  'onscrollsnapchange',
  'onscrollsnapchanging',
  'onsearch',
  'onsecuritypolicyviolation',
  'onseeked',
  'onseeking',
  'onselect',
  'onselectionchange',
  'onselectstart',
  'onslotchange',
  'onstalled',
  'onsubmit',
  'onsuspend',
  'ontimeupdate',
  'ontoggle',
  'ontouchcancel',
  'ontouchend',
  'ontouchmove',
  'ontouchstart',
  'ontransitioncancel',
  'ontransitionend',
  'ontransitionrun',
  'ontransitionstart',
  'onvolumechange',
  'onwaiting',
  'onwebkitanimationend',
  'onwebkitanimationiteration',
  'onwebkitanimationstart',
  'onwebkittransitionend',
  'onwheel',
])

export function isNativeElementPropKey(key: string): boolean {
  if (NATIVE_ELEMENT_PROP_KEYS.has(key))
    return true
  if (typeof HTMLElement !== 'undefined' && key in HTMLElement.prototype)
    return true
  return false
}

const CAMEL_TO_ATTR_RE = /([a-z0-9])([A-Z])/g

function propKeyToAttrName(key: string): string {
  return key.replace(CAMEL_TO_ATTR_RE, '$1-$2').toLowerCase()
}

/**
 * Host attributes that stay on the custom element. Vue CE hands every host attribute to
 * the wrapper (camelized), and passing these on as well would duplicate the `id`, apply the
 * user's class and inline style a second time (doubling margins, padding and borders), and
 * copy slot placement, `data-*` and inline handlers onto the inner root.
 */
const HOST_ONLY_ATTRS: ReadonlySet<string> = new Set(['id', 'class', 'style', 'slot'])
const DATA_ATTR_RE = /^data[A-Z-]/

function isHostOnlyAttr(key: string): boolean {
  return HOST_ONLY_ATTRS.has(key)
    || DATA_ATTR_RE.test(key)
    // Inline handlers (`onclick="…"`) already run on the host, which inner events bubble to.
    || (key.startsWith('on') && isNativeElementPropKey(key))
}

/**
 * Pick the host attributes to pass to the wrapped component. Schema keys are left out:
 * they arrive coerced (native-colliding ones such as `blur` or `draggable` through
 * `useNativeAttrProps`), and the raw attribute string must not override that value.
 * The rest (`aria-*`, `role`, attributes the component reads from `$attrs`) keep their
 * attribute names.
 */
function pickForwardedAttrs(attrs: Record<string, unknown>, schema: PropSchema): Record<string, unknown> {
  const forwarded: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(attrs)) {
    if (isHostOnlyAttr(key) || Object.prototype.hasOwnProperty.call(schema, key))
      continue
    forwarded[propKeyToAttrName(key)] = value
  }
  return forwarded
}

function isAsyncComponent(component: Component): boolean {
  return typeof component === 'object' && component !== null && '__asyncLoader' in component
}

/** Give each element its own copy of an array or object fallback, so instances never share one. */
function copyFallback(value: unknown): unknown {
  return value !== null && typeof value === 'object' ? structuredClone(value) : value
}

/**
 * Create a slot VNode for the wrapped component.
 * - For standard Light DOM & Shadow DOM slots, returns a native `<slot>` VNode handled by
 *   Vue 3.5's `VueElement._renderSlots` / native Shadow DOM.
 * - When `teleportSafe` is `true` in Light DOM (`shadowRoot: false`), returns a zero-box
 *   `display:contents` outlet whose `ref` mounts `host._slots[slotName]` cleanly inside any
 *   `<Teleport>` / `<Transition>` / `v-if` subtree without colliding with `_renderSlots`.
 */
export function createSlotVNode(
  host: HTMLElement | null,
  slotName: string,
  teleportSafe = false,
): VNode {
  const isLightDom = Boolean(host && !host.shadowRoot)
  if (teleportSafe && isLightDom && host) {
    return h('span', {
      'class': 'tx-wc-slot-outlet',
      'data-tx-slot': slotName,
      'style': 'display:contents',
      'ref': (el: unknown) => {
        if (!(el instanceof HTMLElement))
          return
        const nodes = (host as VueElementInternals)._slots?.[slotName]
        if (!nodes || nodes.length === 0)
          return
        for (const node of nodes) {
          if (node.parentNode !== el && !node.contains(el))
            el.appendChild(node)
        }
      },
    })
  }

  return h('slot', slotName === 'default' ? undefined : { name: slotName })
}

/**
 * Observe HTML attributes for schema keys that collide with built-in HTMLElement properties
 * (e.g. `title`, `ariaLabel`, `role`, `blur`, `autofocus`) so Vue CE does not overwrite native
 * properties or emit dev warnings while attributes remain fully reactive.
 */
export function useNativeAttrProps(
  host: HTMLElement | null,
  schema: PropSchema,
): { nativeValues: Record<string, unknown>, cleanup: () => void } {
  const nativeEntries = Object.entries(schema).filter(([key]) => isNativeElementPropKey(key))
  const state = ref<Record<string, unknown>>({})

  if (!host || nativeEntries.length === 0) {
    return {
      get nativeValues() {
        return state.value
      },
      cleanup: () => {},
    }
  }

  const attrToKey = new Map<string, [string, PropCoerceKind]>()
  for (const [key, kind] of nativeEntries) {
    attrToKey.set(propKeyToAttrName(key), [key, kind])
  }

  const readAll = () => {
    const next: Record<string, unknown> = {}
    for (const [attrName, [key, kind]] of attrToKey.entries()) {
      if (host.hasAttribute(attrName)) {
        const coerced = coercePropValue(kind, host.getAttribute(attrName))
        if (coerced !== undefined)
          next[key] = coerced
      }
    }
    state.value = next
  }

  readAll()

  let observer: MutationObserver | null = null
  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => readAll())
    observer.observe(host, {
      attributes: true,
      attributeFilter: Array.from(attrToKey.keys()),
    })
  }

  return {
    get nativeValues() {
      return state.value
    },
    cleanup: () => {
      observer?.disconnect()
      observer = null
    },
  }
}

/**
 * Build Vue prop declarations with no implicit Vue Boolean/Number casting so our
 * explicit schema coercer handles `attr="false"`, `attr=""`, JSON, and defaults accurately.
 * Excludes keys that collide with built-in HTMLElement properties (handled via `useNativeAttrProps`).
 */
export function buildRawVueProps(schema: PropSchema): Record<string, { default: undefined }> {
  const defs: Record<string, { default: undefined }> = {}
  for (const key of Object.keys(schema)) {
    if (isNativeElementPropKey(key))
      continue
    defs[key] = { default: undefined }
  }
  return defs
}

interface ModelState {
  config: ModelSyncConfig
  hasLocal: Ref<boolean>
  local: Ref<unknown>
  /** The value this wrapper last wrote onto the host's primary prop. */
  reflected: { value: unknown } | null
  /** Whether the caller set the primary prop itself, rather than this wrapper reflecting into it. */
  callerOwnsPrimary: boolean
}

export function createTxWrapperComponent(config: TxWrapperConfig): ComponentOptions {
  const propSchema: PropSchema = { ...config.props }
  const modelConfigs: ModelSyncConfig[] = [
    ...(config.model ? [config.model] : []),
    ...(config.models ?? []),
  ]
  for (const modelConfig of modelConfigs) {
    if (modelConfig.aliasProp && !(modelConfig.aliasProp in propSchema))
      propSchema[modelConfig.aliasProp] = (propSchema[modelConfig.prop] ?? 'any') as PropCoerceKind
  }

  const teleportSlots = Boolean(config.teleportSlots) || isAsyncComponent(config.component)
  const exposedNames: Array<[hostName: string, innerName: string]> = [
    ...(config.exposeMethods ?? []).map((name): [string, string] => [name, name]),
    ...Object.entries(config.exposeAliases ?? {}),
  ]

  return defineComponent({
    name: `Wc_${config.tag}`,
    // Host attributes are passed on selectively in render (see `pickForwardedAttrs`).
    inheritAttrs: false,
    props: buildRawVueProps(propSchema),
    setup(rawProps, { attrs, expose }) {
      const host = useHost()
      const wrapperInstance = getCurrentInstance()
      const innerRef = ref<Record<string, unknown> | null>(null)
      const suppressedCleanup: Array<() => void> = []
      const nativeAttrs = useNativeAttrProps(host, propSchema)
      const propFallbacks = Object.entries(config.propDefaults ?? {})
        .map(([key, value]): [string, unknown] => [key, copyFallback(value)])

      // What the caller set on the host, coerced: unlike `coercedProps`, free of `transformProps`
      // defaults (`modelValue: false`) and alias resolution, so the model sync can tell them apart.
      const schemaProps = computed(() => ({
        ...nativeAttrs.nativeValues,
        ...coercePropsBySchema(rawProps as Record<string, unknown>, propSchema),
      }))
      const coercedProps = computed(() => config.transformProps
        ? config.transformProps({ ...schemaProps.value }, { host })
        : schemaProps.value)

      // Controlled + uncontrolled two-way model state, one entry per model
      const modelStates: ModelState[] = modelConfigs.map(modelConfig => ({
        config: modelConfig,
        hasLocal: ref(false),
        local: ref<unknown>(undefined),
        reflected: null,
        callerOwnsPrimary: false,
      }))

      function writeHostProp(key: string, value: unknown): void {
        const hostObj = host as unknown as Record<string, unknown> | null
        if (hostObj && hostObj[key] !== value)
          hostObj[key] = value
      }

      for (const state of modelStates) {
        const modelConfig = state.config
        const { prop, aliasProp } = modelConfig
        watch(
          [
            () => coercedProps.value[prop],
            () => schemaProps.value[prop],
            () => (aliasProp ? schemaProps.value[aliasProp] : undefined),
            () => (aliasProp ? coercedProps.value[aliasProp] : undefined),
          ] as const,
          ([primary, hostPrimary, hostAlias, aliasValue], previous: readonly unknown[] | undefined) => {
            const [prevPrimary, prevHostPrimary, prevHostAlias, prevAliasValue] = previous ?? []

            // A primary value this wrapper did not reflect itself is the caller's, and takes
            // precedence over the alias until the caller clears it.
            if (hostPrimary === undefined)
              state.callerOwnsPrimary = false
            else if (!Object.is(hostPrimary, prevHostPrimary) && !(state.reflected && Object.is(hostPrimary, state.reflected.value)))
              state.callerOwnsPrimary = true

            if (modelConfig.innerStateWhenUnset && hostPrimary === undefined && hostAlias === undefined) {
              state.hasLocal.value = false
              state.local.value = undefined
              return
            }

            // The alias drives the model while the caller leaves the primary to this wrapper,
            // including after an inner update reflected into it.
            const aliasDrives = hostAlias !== undefined && !state.callerOwnsPrimary && (
              !Object.is(hostAlias, prevHostAlias)
              || !Object.is(aliasValue, prevAliasValue)
              || (hostPrimary === undefined && prevHostPrimary !== undefined)
            )
            if (aliasDrives) {
              const next = aliasValue !== undefined ? aliasValue : hostAlias
              state.hasLocal.value = true
              state.local.value = next
              if (hostPrimary !== undefined && modelConfig.reflectToHost !== false) {
                state.reflected = { value: next }
                writeHostProp(prop, next)
              }
              return
            }

            if (primary !== undefined && !Object.is(primary, prevPrimary)) {
              state.hasLocal.value = true
              state.local.value = primary
            }
          },
          { immediate: true },
        )
      }

      function syncHostModel(state: ModelState, nextValue: unknown): void {
        const { prop, aliasProp } = state.config
        const hostAlias = aliasProp ? schemaProps.value[aliasProp] : undefined
        // Left unset, the model stays the wrapped component's own: the update is only dispatched.
        if (state.config.innerStateWhenUnset && schemaProps.value[prop] === undefined && hostAlias === undefined)
          return
        state.hasLocal.value = true
        state.local.value = nextValue
        if (state.config.reflectToHost === false)
          return
        state.reflected = { value: nextValue }
        writeHostProp(prop, nextValue)
        // A caller driving the model through the alias reads the update there as well, and
        // writing the alias back to its former value (reopening through `open`) is a change again.
        if (aliasProp && hostAlias !== undefined)
          writeHostProp(aliasProp, nextValue)
      }

      // Build Vue event listeners for the inner component
      const eventListeners: Record<string, (...args: unknown[]) => void> = {}
      const declaredEmits = new Set(config.emits ?? [])
      for (const state of modelStates)
        declaredEmits.add(state.config.event)

      for (const emitName of declaredEmits) {
        const listenerKey = toVueListenerProp(emitName)
        const modelState = modelStates.find(state => state.config.event === emitName)
        eventListeners[listenerKey] = (...args: unknown[]) => {
          const payload = args.length <= 1 ? args[0] : args

          // Prevent duplicate native DOM click bubbling when inner click emits MouseEvent
          if (emitName === 'click' && typeof Event !== 'undefined' && args[0] instanceof Event) {
            args[0].stopPropagation()
          }

          if (modelState) {
            syncHostModel(modelState, args[0])
            dispatchHostEvent(host, emitName, args[0])
            for (const extra of modelState.config.extraDomEvents ?? [])
              dispatchHostEvent(host, extra, args[0])
            return
          }

          dispatchHostEvent(host, emitName, payload)
        }
      }

      // Forward exposed methods/refs from inner TuffEx component onto the custom element host
      if (exposedNames.length) {
        const exposedObj: Record<string, unknown> = {}
        for (const [hostName, innerName] of exposedNames) {
          exposedObj[hostName] = (...args: unknown[]) => {
            const target = innerRef.value?.[innerName]
            if (typeof target === 'function')
              return (target as (...a: unknown[]) => unknown)(...args)
            return target
          }
        }
        expose(exposedObj)
      }

      function attachNativeSuppressors(el: unknown): void {
        while (suppressedCleanup.length)
          suppressedCleanup.pop()?.()
        if (!config.suppressNativeEvents?.length || !(el instanceof EventTarget))
          return
        for (const nativeEvent of config.suppressNativeEvents) {
          const handler = (event: Event) => {
            if (!(event instanceof CustomEvent))
              event.stopPropagation()
          }
          el.addEventListener(nativeEvent, handler)
          suppressedCleanup.push(() => el.removeEventListener(nativeEvent, handler))
        }
      }

      onBeforeUnmount(() => {
        nativeAttrs.cleanup()
        while (suppressedCleanup.length)
          suppressedCleanup.pop()?.()
      })

      return () => {
        const forwardedProps: Record<string, unknown> = { ...coercedProps.value }
        for (const state of modelStates) {
          if (state.config.aliasProp)
            delete forwardedProps[state.config.aliasProp]
          if (state.hasLocal.value)
            forwardedProps[state.config.prop] = state.local.value
        }
        for (const [key, value] of propFallbacks) {
          if (forwardedProps[key] === undefined)
            forwardedProps[key] = value
        }

        const vnodeProps: Record<string, unknown> = {
          ...pickForwardedAttrs(attrs, propSchema),
          ...forwardedProps,
          ...eventListeners,
          ref: innerRef,
          onVnodeBeforeMount: (vnode: VNode) => {
            if (config.promoteProvides)
              promoteChildProvides(wrapperInstance, vnode.component)
          },
          onVnodeMounted: (vnode: VNode) => {
            if (config.promoteProvides)
              promoteChildProvides(wrapperInstance, vnode.component)
            attachNativeSuppressors(vnode.el)
          },
          onVnodeUpdated: (vnode: VNode) => {
            if (config.promoteProvides)
              promoteChildProvides(wrapperInstance, vnode.component)
            attachNativeSuppressors(vnode.el)
          },
        }

        const slotNames = new Set(config.slots ?? [])
        if (config.slotPrefixes?.length) {
          for (const name of getHostSlotNames(host)) {
            if (config.slotPrefixes.some(prefix => name.startsWith(prefix)))
              slotNames.add(name)
          }
        }
        const slotMap: Record<string, () => VNode> = {}
        for (const slotName of slotNames) {
          if (hasHostSlotContent(host, slotName)) {
            slotMap[slotName] = () => createSlotVNode(host, slotName, teleportSlots)
          }
        }

        return h(
          config.component,
          vnodeProps,
          Object.keys(slotMap).length > 0 ? slotMap : undefined,
        )
      }
    },
  })
}

export interface TxElementBundle {
  readonly tag: string
  readonly ElementClass: TxCustomElementConstructor
  readonly createClass: (options?: Pick<DefineTxElementOptions, 'shadowRoot' | 'styles'>) => TxCustomElementConstructor
  readonly define: (options?: DefineTxElementOptions) => TxCustomElementConstructor
}

/**
 * Create a TuffEx custom element class + idempotent `define*()` helper powered by
 * Vue 3.5 `defineCustomElement` (`shadowRoot: false` by default, with optional `shadowRoot: true`).
 */
export function createTxCustomElement(
  config: TxWrapperConfig,
): TxElementBundle {
  const wrapperComponent = createTxWrapperComponent(config)
  return createTxCustomElementFromComponent(config.tag, wrapperComponent)
}

let elementAppSequence = 0

/**
 * Every custom element mounts its own Vue app, and `useId()` counts per app, so two
 * elements would hand out the same ids and cross-wire `aria-labelledby` / `<label for>`
 * pairs. A per-app prefix keeps the ids unique on the page.
 */
function configureElementApp(app: App): void {
  app.config.idPrefix = `tx-wc-${++elementAppSequence}`
}

export function createTxCustomElementFromComponent(
  defaultTag: string,
  wrapperComponent: ComponentOptions,
): TxElementBundle {
  const createClass = (
    options?: Pick<DefineTxElementOptions, 'shadowRoot' | 'styles'>,
  ): TxCustomElementConstructor => {
    const useShadow = options?.shadowRoot === true
    if (useShadow) {
      return defineCustomElement(wrapperComponent, {
        shadowRoot: true,
        styles: getTuffexShadowStyles(options?.styles),
        configureApp: configureElementApp,
      }) as unknown as TxCustomElementConstructor
    }
    return defineCustomElement(wrapperComponent, {
      shadowRoot: false,
      configureApp: configureElementApp,
    }) as unknown as TxCustomElementConstructor
  }

  const ElementClass = createClass({ shadowRoot: false })

  const define = (options?: DefineTxElementOptions): TxCustomElementConstructor => {
    const tagName = options?.tagName ?? defaultTag
    const registry = options?.registry ?? (typeof customElements !== 'undefined' ? customElements : undefined)
    if (!registry)
      return options?.shadowRoot ? createClass(options) : ElementClass

    const existing = registry.get(tagName)
    if (existing)
      return existing as TxCustomElementConstructor

    const ctor = (tagName !== defaultTag || options?.shadowRoot || options?.styles?.length)
      ? createClass(options)
      : ElementClass
    registry.define(tagName, ctor)
    return ctor
  }

  return {
    tag: defaultTag,
    ElementClass,
    createClass,
    define,
  }
}
