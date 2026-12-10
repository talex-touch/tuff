import type { TxDomAttrs } from './machines.js'
import type { TxSurface, TxSurfaceProviderConfig, TxTone } from './vocab.js'
import { compactAttrs, createTxId } from './machines.js'
import { defineTxMeta } from './meta.js'
import { resolveSurface } from './vocab.js'

// ---------------------------------------------------------------------------
// CommandPalette (Modal Floating Chrome Surface)
// ---------------------------------------------------------------------------
export const COMMAND_PALETTE_META = defineTxMeta({
  name: 'TxCommandPalette',
  tagName: 'tx-command-palette',
  category: 'overlay',
  surfaceRole: 'chrome',
  parts: ['root', 'backdrop', 'panel', 'input', 'list', 'item'],
  since: '1.0.0',
})

export interface CommandItemSpec {
  readonly id: string
  readonly label: string
  readonly shortcut?: string
  readonly disabled?: boolean
}

export function filterCommandItems(items: readonly CommandItemSpec[], query: string): CommandItemSpec[] {
  const q = query.trim().toLowerCase()
  if (!q)
    return [...items]
  return items.filter(i => i.label.toLowerCase().includes(q) || i.id.toLowerCase().includes(q))
}

export function connectCommandPalette(
  props: {
    id?: string
    open: boolean
    highlightedIndex: number
    items: readonly CommandItemSpec[]
    placeholder?: string
    surface?: TxSurface
  },
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = createTxId('cmd', props.id)
  const listId = `${baseId}-list`
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  const highlighted = props.items[props.highlightedIndex]
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'command-palette',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
    }),
    backdropProps: compactAttrs({ 'data-tx-part': 'backdrop' }),
    panelProps: compactAttrs({
      'role': 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Command palette',
      'tabindex': -1,
      'data-tx-part': 'panel',
      'data-surface': resolvedSurface,
    }),
    inputProps: compactAttrs({
      'type': 'search',
      'role': 'combobox',
      'aria-expanded': props.open ? 'true' : 'false',
      'aria-controls': listId,
      'aria-activedescendant': highlighted ? `${baseId}-item-${highlighted.id}` : undefined,
      'placeholder': props.placeholder ?? 'Type a command…',
      'data-tx-part': 'input',
    }),
    listProps: compactAttrs({
      'id': listId,
      'role': 'listbox',
      'data-tx-part': 'list',
    }),
    getItemProps(item: CommandItemSpec, index: number): TxDomAttrs {
      return compactAttrs({
        'id': `${baseId}-item-${item.id}`,
        'role': 'option',
        'aria-selected': index === props.highlightedIndex ? 'true' : 'false',
        'aria-disabled': item.disabled ? 'true' : undefined,
        'data-tx-part': 'item',
        'data-highlighted': index === props.highlightedIndex ? 'true' : 'false',
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Menu & ContextMenu (Floating Chrome Surfaces)
// ---------------------------------------------------------------------------
export const MENU_META = defineTxMeta({
  name: 'TxMenu',
  tagName: 'tx-menu',
  category: 'overlay',
  surfaceRole: 'chrome',
  parts: ['root', 'trigger', 'content', 'item'],
  since: '1.0.0',
})

export interface MenuItemSpec {
  readonly id: string
  readonly label: string
  readonly disabled?: boolean
  readonly tone?: TxTone
}

export function handleMenuKeyDown(
  key: string,
  items: readonly MenuItemSpec[],
  highlightedIndex: number,
): { handled: boolean, nextIndex: number, selectedId?: string, shouldClose?: boolean } {
  const enabledIndices = items
    .map((item, idx) => (item.disabled ? -1 : idx))
    .filter(idx => idx >= 0)
  if (key === 'Escape')
    return { handled: true, nextIndex: highlightedIndex, shouldClose: true }
  if (enabledIndices.length === 0)
    return { handled: false, nextIndex: -1 }
  const pos = enabledIndices.indexOf(highlightedIndex)
  if (key === 'ArrowDown')
    return { handled: true, nextIndex: enabledIndices[(pos + 1) % enabledIndices.length]! }
  if (key === 'ArrowUp')
    return { handled: true, nextIndex: enabledIndices[(pos - 1 + enabledIndices.length) % enabledIndices.length]! }
  if (key === 'Home')
    return { handled: true, nextIndex: enabledIndices[0]! }
  if (key === 'End')
    return { handled: true, nextIndex: enabledIndices[enabledIndices.length - 1]! }
  if (key === 'Enter' || key === ' ') {
    const item = items[highlightedIndex]
    if (item && !item.disabled)
      return { handled: true, nextIndex: highlightedIndex, selectedId: item.id, shouldClose: true }
  }
  return { handled: false, nextIndex: highlightedIndex }
}

export function connectMenu(
  props: { id?: string, open: boolean, highlightedIndex: number, surface?: TxSurface, disabled?: boolean },
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = createTxId('menu', props.id)
  const contentId = `${baseId}-menu`
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'menu',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
    }),
    triggerProps: compactAttrs({
      'id': `${baseId}-trigger`,
      'type': 'button',
      'aria-haspopup': 'menu',
      'aria-expanded': props.open ? 'true' : 'false',
      'aria-controls': contentId,
      'disabled': props.disabled || undefined,
      'data-tx-part': 'trigger',
    }),
    contentProps: compactAttrs({
      'id': contentId,
      'role': 'menu',
      'hidden': props.open ? undefined : true,
      'data-tx-part': 'content',
      'data-surface': resolvedSurface,
    }),
    getItemProps(item: MenuItemSpec, index: number): TxDomAttrs {
      return compactAttrs({
        'type': 'button',
        'role': 'menuitem',
        'aria-disabled': item.disabled ? 'true' : undefined,
        'disabled': item.disabled || undefined,
        'data-tx-part': 'item',
        'data-tone': item.tone,
        'data-highlighted': index === props.highlightedIndex ? 'true' : 'false',
      })
    },
  }
}

export const CONTEXT_MENU_META = defineTxMeta({
  name: 'TxContextMenu',
  tagName: 'tx-context-menu',
  category: 'overlay',
  surfaceRole: 'chrome',
  parts: ['root', 'trigger', 'content', 'item'],
  since: '1.0.0',
})

export function connectContextMenu(
  props: { id?: string, open: boolean, highlightedIndex: number, surface?: TxSurface },
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = createTxId('ctxmenu', props.id)
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'context-menu',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
    }),
    triggerProps: compactAttrs({ 'data-tx-part': 'trigger' }),
    contentProps: compactAttrs({
      'id': `${baseId}-menu`,
      'role': 'menu',
      'hidden': props.open ? undefined : true,
      'data-tx-part': 'content',
      'data-surface': resolvedSurface,
    }),
    getItemProps(item: MenuItemSpec, index: number): TxDomAttrs {
      return compactAttrs({
        'type': 'button',
        'role': 'menuitem',
        'aria-disabled': item.disabled ? 'true' : undefined,
        'disabled': item.disabled || undefined,
        'data-tx-part': 'item',
        'data-tone': item.tone,
        'data-highlighted': index === props.highlightedIndex ? 'true' : 'false',
      })
    },
  }
}

// ---------------------------------------------------------------------------
// HoverCard & Toast (Floating Chrome Surfaces)
// ---------------------------------------------------------------------------
export const HOVER_CARD_META = defineTxMeta({
  name: 'TxHoverCard',
  tagName: 'tx-hover-card',
  category: 'overlay',
  surfaceRole: 'chrome',
  parts: ['root', 'trigger', 'content'],
  since: '1.0.0',
})

export function connectHoverCard(
  props: { id?: string, open: boolean, surface?: TxSurface },
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = createTxId('hovercard', props.id)
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'hover-card',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
    }),
    triggerProps: compactAttrs({ 'data-tx-part': 'trigger' }),
    contentProps: compactAttrs({
      'id': `${baseId}-content`,
      'role': 'region',
      'hidden': props.open ? undefined : true,
      'data-tx-part': 'content',
      'data-surface': resolvedSurface,
    }),
  }
}

export const TOAST_META = defineTxMeta({
  name: 'TxToast',
  tagName: 'tx-toast',
  category: 'feedback',
  surfaceRole: 'chrome',
  parts: ['root', 'title', 'description', 'close'],
  since: '1.0.0',
})

export function connectToast(
  props: { open?: boolean, tone?: TxTone, surface?: TxSurface, dismissLabel?: string } = {},
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const open = props.open !== false
  const tone = props.tone ?? 'neutral'
  const urgent = tone === 'danger' || tone === 'warning'
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'role': urgent ? 'alert' : 'status',
      'aria-live': urgent ? 'assertive' : 'polite',
      'hidden': open ? undefined : true,
      'data-tx-component': 'toast',
      'data-tx-part': 'root',
      'data-tone': tone,
      'data-surface': resolvedSurface,
      'data-state': open ? 'open' : 'closed',
    }),
    titleProps: compactAttrs({ 'data-tx-part': 'title' }),
    descriptionProps: compactAttrs({ 'data-tx-part': 'description' }),
    closeProps: compactAttrs({
      'type': 'button',
      'aria-label': props.dismissLabel ?? 'Dismiss notification',
      'data-tx-part': 'close',
    }),
  }
}

// ---------------------------------------------------------------------------
// Collapsible, ScrollArea, Splitter
// ---------------------------------------------------------------------------
export const COLLAPSIBLE_META = defineTxMeta({
  name: 'TxCollapsible',
  tagName: 'tx-collapsible',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root', 'trigger', 'content'],
  since: '1.0.0',
})

export function connectCollapsible(props: { id?: string, open: boolean, disabled?: boolean }) {
  const baseId = createTxId('collapsible', props.id)
  const contentId = `${baseId}-content`
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'collapsible',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
    }),
    triggerProps: compactAttrs({
      'type': 'button',
      'aria-expanded': props.open ? 'true' : 'false',
      'aria-controls': contentId,
      'disabled': props.disabled || undefined,
      'data-tx-part': 'trigger',
    }),
    contentProps: compactAttrs({
      'id': contentId,
      'hidden': props.open ? undefined : true,
      'data-tx-part': 'content',
      'data-state': props.open ? 'open' : 'closed',
    }),
  }
}

export const SCROLL_AREA_META = defineTxMeta({
  name: 'TxScrollArea',
  tagName: 'tx-scroll-area',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root', 'viewport'],
  since: '1.0.0',
})

export function connectScrollArea(props: { orientation?: 'vertical' | 'horizontal' | 'both' } = {}) {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'scroll-area',
      'data-tx-part': 'root',
      'data-orientation': props.orientation ?? 'vertical',
    }),
    viewportProps: compactAttrs({
      'tabindex': 0,
      'data-tx-part': 'viewport',
    }),
  }
}

export const SPLITTER_META = defineTxMeta({
  name: 'TxSplitter',
  tagName: 'tx-splitter',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root', 'pane-a', 'handle', 'pane-b'],
  since: '1.0.0',
})

export function clampSplitterRatio(ratio: number, min = 15, max = 85): number {
  const safeMin = Math.max(5, Math.min(45, min))
  const safeMax = Math.min(95, Math.max(safeMin + 10, max))
  return Math.min(safeMax, Math.max(safeMin, Number.isFinite(ratio) ? ratio : 50))
}

export function handleSplitterKeyDown(
  key: string,
  state: { ratio: number, orientation?: 'horizontal' | 'vertical', min?: number, max?: number, step?: number },
): { handled: boolean, nextRatio: number } {
  const step = state.step ?? 5
  const orientation = state.orientation ?? 'horizontal'
  const decKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft'
  const incKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight'
  if (key === decKey)
    return { handled: true, nextRatio: clampSplitterRatio(state.ratio - step, state.min, state.max) }
  if (key === incKey)
    return { handled: true, nextRatio: clampSplitterRatio(state.ratio + step, state.min, state.max) }
  if (key === 'Home')
    return { handled: true, nextRatio: clampSplitterRatio(state.min ?? 15, state.min, state.max) }
  if (key === 'End')
    return { handled: true, nextRatio: clampSplitterRatio(state.max ?? 85, state.min, state.max) }
  return { handled: false, nextRatio: state.ratio }
}

export function connectSplitter(props: {
  ratio?: number
  min?: number
  max?: number
  orientation?: 'horizontal' | 'vertical'
} = {}) {
  const orientation = props.orientation ?? 'horizontal'
  const ratio = clampSplitterRatio(props.ratio ?? 50, props.min, props.max)
  return {
    ratio,
    rootProps: compactAttrs({
      'data-tx-component': 'splitter',
      'data-tx-part': 'root',
      'data-orientation': orientation,
    }),
    paneAProps: compactAttrs({ 'data-tx-part': 'pane-a' }),
    paneBProps: compactAttrs({ 'data-tx-part': 'pane-b' }),
    handleProps: compactAttrs({
      'role': 'separator',
      'tabindex': 0,
      'aria-orientation': orientation === 'horizontal' ? 'vertical' : 'horizontal',
      'aria-valuemin': props.min ?? 15,
      'aria-valuemax': props.max ?? 85,
      'aria-valuenow': Math.round(ratio),
      'aria-label': 'Resize split pane',
      'data-tx-part': 'handle',
    }),
  }
}

export const TX_V1_PHASE2B_OVERLAYS_META = Object.freeze([
  COMMAND_PALETTE_META,
  MENU_META,
  CONTEXT_MENU_META,
  HOVER_CARD_META,
  TOAST_META,
  COLLAPSIBLE_META,
  SCROLL_AREA_META,
  SPLITTER_META,
] as const)
