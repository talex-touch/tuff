import type { TxDomAttrs } from './machines.js'
import type { TxSurface, TxSurfaceProviderConfig } from './vocab.js'
import { compactAttrs, createTxId } from './machines.js'
import { defineTxMeta } from './meta.js'
import { resolveSurface } from './vocab.js'

// ---------------------------------------------------------------------------
// Accordion
// ---------------------------------------------------------------------------
export const ACCORDION_META = defineTxMeta({
  name: 'TxAccordion',
  tagName: 'tx-accordion',
  category: 'navigation',
  surfaceRole: 'content',
  parts: ['root', 'item', 'trigger', 'content'],
  since: '1.0.0',
})

export interface AccordionItemSpec {
  readonly value: string
  readonly title: string
  readonly content?: string
  readonly disabled?: boolean
}

export interface AccordionMachineProps {
  id?: string
  items: readonly AccordionItemSpec[]
  value: readonly string[]
  multiple?: boolean
  collapsible?: boolean
}

export function toggleAccordionValue(
  current: readonly string[],
  target: string,
  options: { multiple?: boolean, collapsible?: boolean } = {},
): string[] {
  const multiple = options.multiple ?? false
  const collapsible = options.collapsible ?? true
  const isOpen = current.includes(target)
  if (multiple) {
    if (isOpen)
      return current.filter(v => v !== target)
    return [...current, target]
  }
  if (isOpen)
    return collapsible ? [] : [target]
  return [target]
}

export function handleAccordionKeyDown(
  key: string,
  items: readonly AccordionItemSpec[],
  focusedValue: string,
): string | null {
  const enabled = items.filter(i => !i.disabled)
  if (enabled.length === 0)
    return null
  const idx = enabled.findIndex(i => i.value === focusedValue)
  if (key === 'ArrowDown')
    return enabled[(idx + 1 + enabled.length) % enabled.length]?.value ?? null
  if (key === 'ArrowUp')
    return enabled[(idx - 1 + enabled.length) % enabled.length]?.value ?? null
  if (key === 'Home')
    return enabled[0]?.value ?? null
  if (key === 'End')
    return enabled[enabled.length - 1]?.value ?? null
  return null
}

export function connectAccordion(props: AccordionMachineProps) {
  const baseId = createTxId('accordion', props.id)
  const openSet = new Set(props.value)
  return {
    rootProps: compactAttrs({
      'id': baseId,
      'data-tx-component': 'accordion',
      'data-tx-part': 'root',
    }),
    getItemProps(item: AccordionItemSpec): TxDomAttrs {
      const open = !item.disabled && openSet.has(item.value)
      return compactAttrs({
        'data-tx-part': 'item',
        'data-value': item.value,
        'data-state': open ? 'open' : 'closed',
        'data-disabled': item.disabled ? 'true' : undefined,
      })
    },
    getTriggerProps(item: AccordionItemSpec): TxDomAttrs {
      const open = !item.disabled && openSet.has(item.value)
      return compactAttrs({
        'id': `${baseId}-trigger-${item.value}`,
        'type': 'button',
        'aria-expanded': open ? 'true' : 'false',
        'aria-controls': `${baseId}-panel-${item.value}`,
        'aria-disabled': item.disabled ? 'true' : undefined,
        'disabled': item.disabled || undefined,
        'data-tx-part': 'trigger',
        'data-value': item.value,
        'data-state': open ? 'open' : 'closed',
      })
    },
    getContentProps(item: AccordionItemSpec): TxDomAttrs {
      const open = !item.disabled && openSet.has(item.value)
      return compactAttrs({
        'id': `${baseId}-panel-${item.value}`,
        'role': 'region',
        'aria-labelledby': `${baseId}-trigger-${item.value}`,
        'hidden': open ? undefined : true,
        'data-tx-part': 'content',
        'data-value': item.value,
        'data-state': open ? 'open' : 'closed',
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Breadcrumb
// ---------------------------------------------------------------------------
export const BREADCRUMB_META = defineTxMeta({
  name: 'TxBreadcrumb',
  tagName: 'tx-breadcrumb',
  category: 'navigation',
  surfaceRole: 'content',
  parts: ['root', 'list', 'item', 'link', 'separator'],
  since: '1.0.0',
})

export interface BreadcrumbItemSpec {
  readonly label: string
  readonly href?: string
  readonly value?: string
}

export interface BreadcrumbMachineProps {
  items: readonly BreadcrumbItemSpec[]
  ariaLabel?: string
}

export function connectBreadcrumb(props: BreadcrumbMachineProps) {
  const lastIndex = props.items.length - 1
  return {
    rootProps: compactAttrs({
      'aria-label': props.ariaLabel ?? 'Breadcrumb',
      'data-tx-component': 'breadcrumb',
      'data-tx-part': 'root',
    }),
    listProps: compactAttrs({
      'data-tx-part': 'list',
    }),
    getItemProps(index: number): TxDomAttrs {
      return compactAttrs({
        'data-tx-part': 'item',
        'data-current': index === lastIndex ? 'true' : undefined,
      })
    },
    getLinkProps(item: BreadcrumbItemSpec, index: number): TxDomAttrs {
      const isCurrent = index === lastIndex
      return compactAttrs({
        'href': isCurrent ? undefined : item.href,
        'aria-current': isCurrent ? 'page' : undefined,
        'data-tx-part': 'link',
        'data-current': isCurrent ? 'true' : undefined,
      })
    },
    separatorProps: compactAttrs({
      'aria-hidden': 'true',
      'data-tx-part': 'separator',
    }),
  }
}

// ---------------------------------------------------------------------------
// Drawer (Floating Chrome Surface — obeys structural chrome/content isolation)
// ---------------------------------------------------------------------------
export const DRAWER_META = defineTxMeta({
  name: 'TxDrawer',
  tagName: 'tx-drawer',
  category: 'overlay',
  surfaceRole: 'chrome',
  parts: ['root', 'backdrop', 'panel', 'title', 'description'],
  since: '1.0.0',
})

export type TxDrawerPlacement = 'right' | 'left' | 'bottom'

export interface DrawerMachineProps {
  id?: string
  open: boolean
  placement?: TxDrawerPlacement
  surface?: TxSurface
  hasTitle?: boolean
  hasDescription?: boolean
}

export function connectDrawer(
  props: DrawerMachineProps,
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = createTxId('drawer', props.id)
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  const placement = props.placement ?? 'right'

  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'drawer',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
      'data-placement': placement,
    }),
    backdropProps: compactAttrs({
      'data-tx-part': 'backdrop',
      'data-state': props.open ? 'open' : 'closed',
      'data-placement': placement,
    }),
    panelProps: compactAttrs({
      'role': 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': props.hasTitle ? `${baseId}-title` : undefined,
      'aria-describedby': props.hasDescription ? `${baseId}-desc` : undefined,
      'tabindex': -1,
      'data-tx-part': 'panel',
      'data-surface': resolvedSurface,
      'data-placement': placement,
      'data-state': props.open ? 'open' : 'closed',
    }),
    titleProps: compactAttrs({
      'id': `${baseId}-title`,
      'data-tx-part': 'title',
    }),
    descriptionProps: compactAttrs({
      'id': `${baseId}-desc`,
      'data-tx-part': 'description',
    }),
  }
}

export function handleDrawerKeyDown(key: string, open: boolean): { shouldClose: boolean } {
  return { shouldClose: open && key === 'Escape' }
}

// ---------------------------------------------------------------------------
// Popover (Floating Chrome Surface)
// ---------------------------------------------------------------------------
export const POPOVER_META = defineTxMeta({
  name: 'TxPopover',
  tagName: 'tx-popover',
  category: 'overlay',
  surfaceRole: 'chrome',
  parts: ['root', 'trigger', 'content'],
  since: '1.0.0',
})

export interface PopoverMachineProps {
  id?: string
  open: boolean
  surface?: TxSurface
  disabled?: boolean
}

export function connectPopover(
  props: PopoverMachineProps,
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = createTxId('popover', props.id)
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  const contentId = `${baseId}-content`
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'popover',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
    }),
    triggerProps: compactAttrs({
      'id': `${baseId}-trigger`,
      'type': 'button',
      'aria-haspopup': 'dialog',
      'aria-expanded': props.open ? 'true' : 'false',
      'aria-controls': contentId,
      'disabled': props.disabled || undefined,
      'data-tx-part': 'trigger',
    }),
    contentProps: compactAttrs({
      'id': contentId,
      'role': 'dialog',
      'hidden': props.open ? undefined : true,
      'data-tx-part': 'content',
      'data-surface': resolvedSurface,
      'data-state': props.open ? 'open' : 'closed',
    }),
  }
}

export function handlePopoverKeyDown(key: string, open: boolean): { shouldClose: boolean } {
  return { shouldClose: open && key === 'Escape' }
}

// ---------------------------------------------------------------------------
// Tooltip (Floating Chrome Surface)
// ---------------------------------------------------------------------------
export const TOOLTIP_META = defineTxMeta({
  name: 'TxTooltip',
  tagName: 'tx-tooltip',
  category: 'overlay',
  surfaceRole: 'chrome',
  parts: ['root', 'trigger', 'content'],
  since: '1.0.0',
})

export interface TooltipMachineProps {
  id?: string
  open: boolean
  surface?: TxSurface
}

export function connectTooltip(
  props: TooltipMachineProps,
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = createTxId('tooltip', props.id)
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  const tooltipId = `${baseId}-content`
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'tooltip',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
    }),
    triggerProps: compactAttrs({
      'aria-describedby': props.open ? tooltipId : undefined,
      'data-tx-part': 'trigger',
    }),
    contentProps: compactAttrs({
      'id': tooltipId,
      'role': 'tooltip',
      'hidden': props.open ? undefined : true,
      'data-tx-part': 'content',
      'data-surface': resolvedSurface,
      'data-state': props.open ? 'open' : 'closed',
    }),
  }
}

export function handleTooltipKeyDown(key: string, open: boolean): { shouldClose: boolean } {
  return { shouldClose: open && key === 'Escape' }
}

export const TX_V1_OVERLAY_EXTRA_META = Object.freeze([
  ACCORDION_META,
  BREADCRUMB_META,
  DRAWER_META,
  POPOVER_META,
  TOOLTIP_META,
] as const)
