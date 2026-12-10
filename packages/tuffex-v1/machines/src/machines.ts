import type {
  TxFieldLayout,
  TxSize,
  TxSpace,
  TxSurface,
  TxSurfaceProviderConfig,
  TxTone,
  TxValidationState,
  TxVariant,
} from './vocab.js'
import { defineTxMeta } from './meta.js'
import { resolveSurface } from './vocab.js'

export type TxDomAttrValue = string | number | boolean | undefined
export type TxDomAttrs = Record<string, TxDomAttrValue>

let idCounter = 0

export function createTxId(prefix: string, explicitId?: string): string {
  if (explicitId && explicitId.trim().length > 0)
    return explicitId.trim()
  idCounter += 1
  return `tx-${prefix}-${idCounter}`
}

export function resetTxIdCounterForTest(): void {
  idCounter = 0
}

export function compactAttrs(attrs: TxDomAttrs): TxDomAttrs {
  const out: TxDomAttrs = {}
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined)
      out[key] = value
  }
  return out
}

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------
export const BUTTON_META = defineTxMeta({
  name: 'TxButton',
  tagName: 'tx-button',
  category: 'action',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export interface ButtonMachineProps {
  variant?: TxVariant
  tone?: TxTone
  size?: TxSize
  type?: 'button' | 'submit' | 'reset'
  disabled?: boolean
  loading?: boolean
  block?: boolean
  ariaLabel?: string
}

export function connectButton(props: ButtonMachineProps = {}) {
  const variant = props.variant ?? 'solid'
  const tone = props.tone ?? 'neutral'
  const size = props.size ?? 'md'
  const disabled = Boolean(props.disabled)
  const loading = Boolean(props.loading)
  const isBlocked = disabled || loading
  const state = loading ? 'loading' : disabled ? 'disabled' : 'idle'

  return {
    state,
    isBlocked,
    rootProps: compactAttrs({
      'type': props.type ?? 'button',
      'data-tx-component': 'button',
      'data-tx-part': 'root',
      'data-tx-squircle': '',
      'data-variant': variant,
      'data-tone': tone,
      'data-size': size,
      'data-state': state,
      'data-block': props.block ? 'true' : undefined,
      'disabled': isBlocked || undefined,
      'aria-disabled': isBlocked ? 'true' : undefined,
      'aria-busy': loading ? 'true' : undefined,
      'aria-label': props.ariaLabel,
    }),
  }
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------
export const CARD_META = defineTxMeta({
  name: 'TxCard',
  tagName: 'tx-card',
  category: 'surface',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export interface CardMachineProps {
  surface?: TxSurface
  padding?: TxSpace
  interactive?: boolean
}

export function connectCard(
  props: CardMachineProps = {},
  provider?: Partial<TxSurfaceProviderConfig>,
) {
  const resolvedSurface = resolveSurface(props.surface, CARD_META.surfaceRole, provider, 'solid')
  const padding = props.padding ?? 'lg'
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'card',
      'data-tx-part': 'root',
      'data-tx-squircle': '',
      'data-surface': resolvedSurface,
      'data-padding': padding,
      'data-interactive': props.interactive ? 'true' : undefined,
    }),
  }
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
export const INPUT_META = defineTxMeta({
  name: 'TxInput',
  tagName: 'tx-input',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'control'],
  since: '1.0.0',
})

export interface InputMachineProps {
  id?: string
  name?: string
  type?: string
  size?: TxSize
  validation?: TxValidationState
  placeholder?: string
  disabled?: boolean
  readonly?: boolean
  required?: boolean
  describedBy?: string
  ariaLabel?: string
}

export function connectInput(props: InputMachineProps = {}) {
  const size = props.size ?? 'md'
  const validation = props.validation ?? 'default'
  const invalid = validation === 'error'
  return {
    invalid,
    rootProps: compactAttrs({
      'data-tx-component': 'input',
      'data-tx-part': 'root',
      'data-tx-squircle': '',
      'data-size': size,
      'data-validation': validation,
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
    controlProps: compactAttrs({
      'data-tx-part': 'control',
      'id': props.id,
      'name': props.name,
      'type': props.type ?? 'text',
      'placeholder': props.placeholder,
      'disabled': props.disabled || undefined,
      'readonly': props.readonly || undefined,
      'required': props.required || undefined,
      'aria-invalid': invalid ? 'true' : undefined,
      'aria-describedby': props.describedBy || undefined,
      'aria-label': props.ariaLabel,
    }),
  }
}

// ---------------------------------------------------------------------------
// Field
// ---------------------------------------------------------------------------
export const FIELD_META = defineTxMeta({
  name: 'TxField',
  tagName: 'tx-field',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'label', 'hint', 'error'],
  since: '1.0.0',
})

export interface FieldMachineProps {
  id?: string
  layout?: TxFieldLayout
  hasHint?: boolean
  error?: string
  validation?: TxValidationState
  required?: boolean
}

export function connectField(props: FieldMachineProps = {}) {
  const baseId = props.id && props.id.trim().length > 0 ? props.id.trim() : 'tx-field'
  const controlId = baseId
  const labelId = `${baseId}-label`
  const hintId = `${baseId}-hint`
  const errorId = `${baseId}-error`
  const hasError = Boolean(props.error && props.error.trim().length > 0)
  const validation: TxValidationState = hasError ? 'error' : (props.validation ?? 'default')
  const layout = props.layout ?? 'stacked'

  const describedByParts: string[] = []
  if (props.hasHint)
    describedByParts.push(hintId)
  if (hasError)
    describedByParts.push(errorId)

  return {
    ids: {
      controlId,
      labelId,
      hintId,
      errorId,
    },
    validation,
    describedBy: describedByParts.length > 0 ? describedByParts.join(' ') : undefined,
    rootProps: compactAttrs({
      'data-tx-component': 'field',
      'data-tx-part': 'root',
      'data-layout': layout,
      'data-validation': validation,
      'data-required': props.required ? 'true' : undefined,
    }),
    labelProps: compactAttrs({
      'id': labelId,
      'for': controlId,
      'data-tx-part': 'label',
    }),
    hintProps: compactAttrs({
      'id': hintId,
      'data-tx-part': 'hint',
    }),
    errorProps: compactAttrs({
      'id': errorId,
      'role': 'alert',
      'aria-live': 'polite',
      'data-tx-part': 'error',
    }),
  }
}

// ---------------------------------------------------------------------------
// Switch
// ---------------------------------------------------------------------------
export const SWITCH_META = defineTxMeta({
  name: 'TxSwitch',
  tagName: 'tx-switch',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'thumb'],
  since: '1.0.0',
})

export interface SwitchMachineProps {
  id?: string
  checked?: boolean
  disabled?: boolean
  ariaLabel?: string
  ariaLabelledBy?: string
  describedBy?: string
}

export function connectSwitch(props: SwitchMachineProps = {}) {
  const checked = Boolean(props.checked)
  const disabled = Boolean(props.disabled)
  const state = checked ? 'checked' : 'unchecked'
  return {
    checked,
    disabled,
    state,
    rootProps: compactAttrs({
      'id': props.id,
      'type': 'button',
      'role': 'switch',
      'data-tx-component': 'switch',
      'data-tx-part': 'root',
      'data-state': state,
      'aria-checked': checked ? 'true' : 'false',
      'aria-disabled': disabled ? 'true' : undefined,
      'aria-label': props.ariaLabel,
      'aria-labelledby': props.ariaLabelledBy,
      'aria-describedby': props.describedBy,
      'disabled': disabled || undefined,
    }),
    thumbProps: compactAttrs({
      'data-tx-part': 'thumb',
      'data-state': state,
      'aria-hidden': 'true',
    }),
  }
}

export function handleSwitchKeyDown(
  key: string,
  state: { checked: boolean, disabled?: boolean },
): { toggled: boolean, nextChecked: boolean } {
  if (state.disabled)
    return { toggled: false, nextChecked: state.checked }
  if (key === ' ' || key === 'Spacebar' || key === 'Enter')
    return { toggled: true, nextChecked: !state.checked }
  return { toggled: false, nextChecked: state.checked }
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------
export const TABS_META = defineTxMeta({
  name: 'TxTabs',
  tagName: 'tx-tabs',
  category: 'navigation',
  surfaceRole: 'content',
  parts: ['root', 'list', 'trigger', 'panel'],
  since: '1.0.0',
})

export interface TabItemSpec {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

export interface TabsMachineProps {
  id?: string
  value: string
  items: readonly TabItemSpec[]
  orientation?: 'horizontal' | 'vertical'
}

export function connectTabs(props: TabsMachineProps) {
  const baseId = props.id && props.id.trim().length > 0 ? props.id.trim() : 'tx-tabs'
  const orientation = props.orientation ?? 'horizontal'
  const activeItem
    = props.items.find(item => item.value === props.value && !item.disabled)
      ?? props.items.find(item => !item.disabled)
  const activeValue = activeItem?.value ?? ''

  return {
    activeValue,
    rootProps: compactAttrs({
      'data-tx-component': 'tabs',
      'data-tx-part': 'root',
      'data-orientation': orientation,
    }),
    listProps: compactAttrs({
      'role': 'tablist',
      'aria-orientation': orientation,
      'data-tx-part': 'list',
    }),
    getTriggerProps(item: TabItemSpec) {
      const selected = activeItem !== undefined && !item.disabled && item.value === activeItem.value
      const triggerId = `${baseId}-tab-${item.value}`
      const panelId = `${baseId}-panel-${item.value}`
      return compactAttrs({
        'id': triggerId,
        'type': 'button',
        'role': 'tab',
        'aria-selected': selected ? 'true' : 'false',
        'aria-controls': panelId,
        'aria-disabled': item.disabled ? 'true' : undefined,
        'disabled': item.disabled || undefined,
        'tabindex': selected ? 0 : -1,
        'data-tx-part': 'trigger',
        'data-value': item.value,
        'data-state': selected ? 'active' : 'inactive',
      })
    },
    getPanelProps(item: TabItemSpec) {
      const selected = activeItem !== undefined && !item.disabled && item.value === activeItem.value
      const triggerId = `${baseId}-tab-${item.value}`
      const panelId = `${baseId}-panel-${item.value}`
      return compactAttrs({
        'id': panelId,
        'role': 'tabpanel',
        'aria-labelledby': triggerId,
        'tabindex': 0,
        'hidden': selected ? undefined : true,
        'data-tx-part': 'panel',
        'data-value': item.value,
        'data-state': selected ? 'active' : 'inactive',
      })
    },
  }
}

export function handleTabsKeyDown(
  key: string,
  items: readonly TabItemSpec[],
  currentValue: string,
  orientation: 'horizontal' | 'vertical' = 'horizontal',
): string | null {
  const enabled = items.filter(item => !item.disabled)
  if (enabled.length === 0)
    return null

  const currentIdx = enabled.findIndex(item => item.value === currentValue)
  const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight'
  const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft'

  if (key === nextKey) {
    const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % enabled.length
    return enabled[nextIdx]?.value ?? null
  }
  if (key === prevKey) {
    const prevIdx = currentIdx <= 0 ? enabled.length - 1 : currentIdx - 1
    return enabled[prevIdx]?.value ?? null
  }
  if (key === 'Home')
    return enabled[0]?.value ?? null
  if (key === 'End')
    return enabled[enabled.length - 1]?.value ?? null

  return null
}

// ---------------------------------------------------------------------------
// Select (Floating chrome: adopts refraction under provider scope="chrome")
// ---------------------------------------------------------------------------
export const SELECT_META = defineTxMeta({
  name: 'TxSelect',
  tagName: 'tx-select',
  category: 'form',
  surfaceRole: 'chrome',
  parts: ['root', 'trigger', 'content', 'option'],
  since: '1.0.0',
})

export interface SelectOptionSpec {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

export interface SelectMachineProps {
  id?: string
  value?: string
  open: boolean
  highlightedIndex: number
  options: readonly SelectOptionSpec[]
  placeholder?: string
  disabled?: boolean
  surface?: TxSurface
  ariaLabel?: string
}

export function connectSelect(
  props: SelectMachineProps,
  provider?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = props.id && props.id.trim().length > 0 ? props.id.trim() : 'tx-select'
  const listboxId = `${baseId}-listbox`
  const resolvedSurface = resolveSurface(props.surface, SELECT_META.surfaceRole, provider, 'elevated')
  const selectedOption = props.options.find(opt => opt.value === props.value)
  const activeOption = props.open && props.highlightedIndex >= 0
    ? props.options[props.highlightedIndex]
    : undefined
  const activeDescendant = activeOption ? `${baseId}-opt-${props.highlightedIndex}` : undefined

  return {
    resolvedSurface,
    selectedOption,
    displayLabel: selectedOption?.label ?? props.placeholder ?? 'Select...',
    rootProps: compactAttrs({
      'data-tx-component': 'select',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
    triggerProps: compactAttrs({
      'id': baseId,
      'type': 'button',
      'role': 'combobox',
      'aria-haspopup': 'listbox',
      'aria-expanded': props.open ? 'true' : 'false',
      'aria-controls': listboxId,
      'aria-activedescendant': activeDescendant,
      'aria-label': props.ariaLabel,
      'disabled': props.disabled || undefined,
      'data-tx-part': 'trigger',
      'data-tx-squircle': '',
    }),
    contentProps: compactAttrs({
      'id': listboxId,
      'role': 'listbox',
      'hidden': props.open ? undefined : true,
      'data-tx-part': 'content',
      'data-tx-squircle': '',
      'data-surface': resolvedSurface,
      'data-state': props.open ? 'open' : 'closed',
    }),
    getOptionProps(option: SelectOptionSpec, index: number) {
      const selected = option.value === props.value
      const highlighted = index === props.highlightedIndex
      return compactAttrs({
        'id': `${baseId}-opt-${index}`,
        'role': 'option',
        'aria-selected': selected ? 'true' : 'false',
        'aria-disabled': option.disabled ? 'true' : undefined,
        'data-tx-part': 'option',
        'data-value': option.value,
        'data-selected': selected ? 'true' : undefined,
        'data-highlighted': highlighted ? 'true' : undefined,
      })
    },
  }
}

export interface SelectKeyResult {
  readonly open: boolean
  readonly highlightedIndex: number
  readonly selectedValue?: string
  readonly handled: boolean
}

function findNextEnabledOption(
  options: readonly SelectOptionSpec[],
  startIndex: number,
  step: 1 | -1,
): number {
  const total = options.length
  if (total === 0)
    return -1
  let idx = startIndex
  for (let i = 0; i < total; i += 1) {
    idx = (idx + step + total) % total
    if (!options[idx]?.disabled)
      return idx
  }
  return -1
}

export function handleSelectKeyDown(
  key: string,
  state: { open: boolean, highlightedIndex: number, value?: string, disabled?: boolean },
  options: readonly SelectOptionSpec[],
): SelectKeyResult {
  if (state.disabled)
    return { open: false, highlightedIndex: -1, handled: false }

  if (!state.open) {
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
      const selectedIdx = options.findIndex(o => o.value === state.value && !o.disabled)
      const firstEnabled = selectedIdx >= 0 ? selectedIdx : options.findIndex(o => !o.disabled)
      return { open: true, highlightedIndex: firstEnabled, handled: true }
    }
    return { open: false, highlightedIndex: state.highlightedIndex, handled: false }
  }

  if (key === 'Escape')
    return { open: false, highlightedIndex: state.highlightedIndex, handled: true }

  if (key === 'ArrowDown') {
    const next = findNextEnabledOption(options, state.highlightedIndex < 0 ? -1 : state.highlightedIndex, 1)
    return { open: true, highlightedIndex: next, handled: true }
  }

  if (key === 'ArrowUp') {
    const prev = findNextEnabledOption(options, state.highlightedIndex < 0 ? 0 : state.highlightedIndex, -1)
    return { open: true, highlightedIndex: prev, handled: true }
  }

  if (key === 'Home') {
    const first = options.findIndex(o => !o.disabled)
    return { open: true, highlightedIndex: first, handled: true }
  }

  if (key === 'End') {
    for (let i = options.length - 1; i >= 0; i -= 1) {
      if (!options[i]?.disabled)
        return { open: true, highlightedIndex: i, handled: true }
    }
    return { open: true, highlightedIndex: -1, handled: true }
  }

  if (key === 'Enter' || key === ' ') {
    const opt = options[state.highlightedIndex]
    if (opt && !opt.disabled)
      return { open: false, highlightedIndex: state.highlightedIndex, selectedValue: opt.value, handled: true }
    return { open: false, highlightedIndex: state.highlightedIndex, handled: true }
  }

  return { open: state.open, highlightedIndex: state.highlightedIndex, handled: false }
}

// ---------------------------------------------------------------------------
// Dialog (Floating chrome: adopts refraction under provider scope="chrome")
// ---------------------------------------------------------------------------
export const DIALOG_META = defineTxMeta({
  name: 'TxDialog',
  tagName: 'tx-dialog',
  category: 'overlay',
  surfaceRole: 'chrome',
  parts: ['root', 'backdrop', 'panel', 'title', 'description'],
  since: '1.0.0',
})

export interface DialogMachineProps {
  id?: string
  open: boolean
  surface?: TxSurface
  hasTitle?: boolean
  hasDescription?: boolean
}

export function connectDialog(
  props: DialogMachineProps,
  provider?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = props.id && props.id.trim().length > 0 ? props.id.trim() : 'tx-dialog'
  const titleId = `${baseId}-title`
  const descriptionId = `${baseId}-description`
  const resolvedSurface = resolveSurface(props.surface, DIALOG_META.surfaceRole, provider, 'elevated')

  return {
    resolvedSurface,
    ids: { titleId, descriptionId },
    rootProps: compactAttrs({
      'data-tx-component': 'dialog',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
      'hidden': props.open ? undefined : true,
    }),
    backdropProps: compactAttrs({
      'data-tx-part': 'backdrop',
      'data-state': props.open ? 'open' : 'closed',
    }),
    panelProps: compactAttrs({
      'role': 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': props.hasTitle ? titleId : undefined,
      'aria-describedby': props.hasDescription ? descriptionId : undefined,
      'tabindex': -1,
      'data-tx-part': 'panel',
      'data-tx-squircle': '',
      'data-surface': resolvedSurface,
      'data-state': props.open ? 'open' : 'closed',
    }),
    titleProps: compactAttrs({
      'id': titleId,
      'data-tx-part': 'title',
    }),
    descriptionProps: compactAttrs({
      'id': descriptionId,
      'data-tx-part': 'description',
    }),
  }
}

export function handleDialogKeyDown(key: string, open: boolean): { shouldClose: boolean } {
  return { shouldClose: open && key === 'Escape' }
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export function getDeepActiveElement(
  root: Document | ShadowRoot | null | undefined,
): Element | null {
  let current: Element | null = root?.activeElement ?? null
  const visited = new Set<Element>()
  while (current && !visited.has(current)) {
    visited.add(current)
    const shadowActive = current.shadowRoot?.activeElement ?? null
    if (!shadowActive || shadowActive === current)
      break
    current = shadowActive
  }
  return current
}

function isTabbableElement(el: HTMLElement): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('disabled'))
    return false
  const rawTabIndex = el.getAttribute('tabindex')
  if (rawTabIndex !== null) {
    const parsed = Number.parseInt(rawTabIndex, 10)
    if (Number.isNaN(parsed) || parsed < 0)
      return false
    return true
  }
  return el.matches(FOCUSABLE_SELECTOR)
}

function collectComposedFocusables(
  node: ParentNode,
  seen: Set<HTMLElement>,
  out: HTMLElement[],
): void {
  const children = Array.from(node.children ?? []) as HTMLElement[]
  for (const child of children) {
    if (child.hasAttribute('hidden') || child.getAttribute('aria-hidden') === 'true')
      continue
    if (child.tagName === 'SLOT' && typeof (child as HTMLSlotElement).assignedElements === 'function') {
      const assigned = (child as HTMLSlotElement).assignedElements({ flatten: true }) as HTMLElement[]
      for (const slotted of assigned) {
        if (slotted.hasAttribute('hidden') || slotted.getAttribute('aria-hidden') === 'true')
          continue
        if (isTabbableElement(slotted) && !seen.has(slotted)) {
          seen.add(slotted)
          out.push(slotted)
        }
        if (slotted.shadowRoot)
          collectComposedFocusables(slotted.shadowRoot, seen, out)
        collectComposedFocusables(slotted, seen, out)
      }
      continue
    }
    if (isTabbableElement(child) && !seen.has(child)) {
      seen.add(child)
      out.push(child)
    }
    if (child.shadowRoot)
      collectComposedFocusables(child.shadowRoot, seen, out)
    collectComposedFocusables(child, seen, out)
  }
}

export function getFocusableElements(roots: readonly (ParentNode | null | undefined)[]): HTMLElement[] {
  const seen = new Set<HTMLElement>()
  const collected: HTMLElement[] = []
  for (const root of roots) {
    if (!root)
      continue
    collectComposedFocusables(root, seen, collected)
  }
  // Sort by HTML sequential focus navigation order: positive tabindex ascending first, then 0 in DOM order.
  return collected
    .map((el, order) => {
      const raw = el.getAttribute('tabindex')
      const parsed = raw !== null ? Number.parseInt(raw, 10) : 0
      const tabOrder = !Number.isNaN(parsed) && parsed > 0 ? parsed : Number.POSITIVE_INFINITY
      return { el, order, tabOrder }
    })
    .sort((a, b) => (a.tabOrder - b.tabOrder) || (a.order - b.order))
    .map(entry => entry.el)
}

export function focusDialogContainer(
  panel: HTMLElement | null | undefined,
  extraRoots: readonly (ParentNode | null | undefined)[] = [],
): void {
  if (!panel)
    return
  const focusables = getFocusableElements([panel, ...extraRoots])
  const first = focusables[0]
  if (first)
    first.focus()
  else
    panel.focus()
}

export function trapDialogTabKey(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>,
  panel: HTMLElement | null | undefined,
  activeElement: Element | null,
  extraRoots: readonly (ParentNode | null | undefined)[] = [],
): boolean {
  if (event.key !== 'Tab' || !panel)
    return false
  const focusables = getFocusableElements([panel, ...extraRoots])
  if (focusables.length === 0) {
    event.preventDefault()
    panel.focus()
    return true
  }
  const first = focusables[0]!
  const last = focusables[focusables.length - 1]!
  const currentIdx = activeElement ? focusables.indexOf(activeElement as HTMLElement) : -1
  if (event.shiftKey) {
    if (currentIdx <= 0) {
      event.preventDefault()
      last.focus()
      return true
    }
  }
  else {
    if (currentIdx === -1 || currentIdx >= focusables.length - 1) {
      event.preventDefault()
      first.focus()
      return true
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// EmptyState
// ---------------------------------------------------------------------------
export const EMPTY_STATE_META = defineTxMeta({
  name: 'TxEmptyState',
  tagName: 'tx-empty-state',
  category: 'feedback',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export function connectEmptyState() {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'empty-state',
      'data-tx-part': 'root',
      'data-tx-squircle': '',
    }),
  }
}

// ---------------------------------------------------------------------------
// Layout Kit & Typography
// ---------------------------------------------------------------------------
export const PAGE_META = defineTxMeta({
  name: 'TxPage',
  tagName: 'tx-page',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export const PAGE_HEADER_META = defineTxMeta({
  name: 'TxPageHeader',
  tagName: 'tx-page-header',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export const SECTION_META = defineTxMeta({
  name: 'TxSection',
  tagName: 'tx-section',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export const GRID_META = defineTxMeta({
  name: 'TxGrid',
  tagName: 'tx-grid',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export const STACK_META = defineTxMeta({
  name: 'TxStack',
  tagName: 'tx-stack',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export const HEADING_META = defineTxMeta({
  name: 'TxHeading',
  tagName: 'tx-heading',
  category: 'typography',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export const TEXT_META = defineTxMeta({
  name: 'TxText',
  tagName: 'tx-text',
  category: 'typography',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export function connectPage() {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'page',
      'data-tx-part': 'root',
    }),
  }
}

export function connectPageHeader() {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'page-header',
      'data-tx-part': 'root',
    }),
  }
}

export function connectSection() {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'section',
      'data-tx-part': 'root',
    }),
  }
}

export function connectGrid(props: { cols?: number, gap?: TxSpace } = {}) {
  const cols = props.cols ?? 1
  const gap = props.gap ?? 'md'
  return {
    cols,
    rootProps: compactAttrs({
      'data-tx-component': 'grid',
      'data-tx-part': 'root',
      'data-gap': gap,
      'data-cols': String(cols),
    }),
  }
}

export function connectStack(props: { direction?: 'vertical' | 'horizontal', gap?: TxSpace } = {}) {
  const direction = props.direction ?? 'vertical'
  const gap = props.gap ?? 'md'
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'stack',
      'data-tx-part': 'root',
      'data-direction': direction,
      'data-gap': gap,
    }),
  }
}

export function connectHeading(props: { level?: 1 | 2 | 3 } = {}) {
  const level = props.level ?? 2
  return {
    level,
    rootProps: compactAttrs({
      'data-tx-component': 'heading',
      'data-tx-part': 'root',
      'data-level': String(level),
    }),
  }
}

export function connectText(props: { size?: 'xs' | 'sm' | 'md', tone?: TxTone } = {}) {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'text',
      'data-tx-part': 'root',
      'data-size': props.size ?? 'md',
      'data-tone': props.tone,
    }),
  }
}

export const TX_V1_PHASE1_COMPONENT_META = Object.freeze([
  BUTTON_META,
  CARD_META,
  INPUT_META,
  FIELD_META,
  SWITCH_META,
  TABS_META,
  SELECT_META,
  DIALOG_META,
  EMPTY_STATE_META,
  PAGE_META,
  PAGE_HEADER_META,
  SECTION_META,
  GRID_META,
  STACK_META,
  HEADING_META,
  TEXT_META,
] as const)
