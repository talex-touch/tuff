import type { TxDomAttrs } from './machines.js'
import type { TxSize, TxSurface, TxSurfaceProviderConfig, TxTone } from './vocab.js'
import { compactAttrs, createTxId } from './machines.js'
import { defineTxMeta } from './meta.js'
import { resolveSurface } from './vocab.js'

// ---------------------------------------------------------------------------
// DataTable
// ---------------------------------------------------------------------------
export const DATA_TABLE_META = defineTxMeta({
  name: 'TxDataTable',
  tagName: 'tx-data-table',
  category: 'display',
  surfaceRole: 'content',
  parts: ['root', 'table', 'header', 'head-cell', 'row', 'cell', 'empty'],
  since: '1.0.0',
})

export interface DataTableColumnSpec {
  readonly key: string
  readonly label: string
  readonly sortable?: boolean
}

export interface DataTableSortState {
  readonly key: string
  readonly direction: 'asc' | 'desc'
}

export interface DataTableMachineProps {
  id?: string
  columns: readonly DataTableColumnSpec[]
  sort?: DataTableSortState | null
  stickyHeader?: boolean
  dense?: boolean
  caption?: string
}

export function toggleDataTableSort(
  current: DataTableSortState | null | undefined,
  key: string,
): DataTableSortState {
  if (current && current.key === key)
    return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  return { key, direction: 'asc' }
}

export function sortDataTableRows<T extends Record<string, unknown>>(
  rows: readonly T[],
  sort: DataTableSortState | null | undefined,
): T[] {
  if (!sort)
    return [...rows]
  const factor = sort.direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const va = a[sort.key]
    const vb = b[sort.key]
    if (typeof va === 'number' && typeof vb === 'number')
      return (va - vb) * factor
    return String(va ?? '').localeCompare(String(vb ?? '')) * factor
  })
}

export function connectDataTable(props: DataTableMachineProps) {
  const baseId = createTxId('datatable', props.id)
  return {
    rootProps: compactAttrs({
      'id': baseId,
      'data-tx-component': 'data-table',
      'data-tx-part': 'root',
      'data-sticky-header': props.stickyHeader ? 'true' : undefined,
      'data-dense': props.dense ? 'true' : undefined,
    }),
    tableProps: compactAttrs({
      'role': 'grid',
      'aria-label': props.caption ?? 'Data table',
      'data-tx-part': 'table',
    }),
    getHeadCellProps(col: DataTableColumnSpec): TxDomAttrs {
      const sorted = props.sort?.key === col.key ? props.sort.direction : undefined
      return compactAttrs({
        'scope': 'col',
        'aria-sort': col.sortable
          ? (sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none')
          : undefined,
        'data-tx-part': 'head-cell',
        'data-sortable': col.sortable ? 'true' : undefined,
        'data-sort': sorted,
      })
    },
    getRowProps(selected = false): TxDomAttrs {
      return compactAttrs({
        'aria-selected': selected ? 'true' : undefined,
        'data-tx-part': 'row',
        'data-selected': selected ? 'true' : undefined,
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------
export const TABLE_META = defineTxMeta({
  name: 'TxTable',
  tagName: 'tx-table',
  category: 'display',
  surfaceRole: 'content',
  parts: ['root', 'table'],
  since: '1.0.0',
})

export interface TableMachineProps {
  striped?: boolean
  dense?: boolean
  caption?: string
}

export function connectTable(props: TableMachineProps = {}) {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'table',
      'data-tx-part': 'root',
      'data-striped': props.striped ? 'true' : undefined,
      'data-dense': props.dense ? 'true' : undefined,
    }),
    tableProps: compactAttrs({
      'aria-label': props.caption,
      'data-tx-part': 'table',
    }),
  }
}

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------
export const PAGINATION_META = defineTxMeta({
  name: 'TxPagination',
  tagName: 'tx-pagination',
  category: 'navigation',
  surfaceRole: 'content',
  parts: ['root', 'list', 'prev', 'page', 'next'],
  since: '1.0.0',
})

export interface PaginationMachineProps {
  page?: number
  totalPages?: number
  ariaLabel?: string
}

export function clampPage(page: number, totalPages: number): number {
  const safeTotal = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1))
  return Math.min(safeTotal, Math.max(1, Math.floor(Number.isFinite(page) ? page : 1)))
}

export function connectPagination(props: PaginationMachineProps = {}) {
  const totalPages = Math.max(1, Math.floor(props.totalPages ?? 1))
  const page = clampPage(props.page ?? 1, totalPages)
  const pages = Array.from({ length: totalPages }, (_, idx) => idx + 1)
  return {
    page,
    totalPages,
    pages,
    canPrev: page > 1,
    canNext: page < totalPages,
    rootProps: compactAttrs({
      'aria-label': props.ariaLabel ?? 'Pagination',
      'data-tx-component': 'pagination',
      'data-tx-part': 'root',
    }),
    prevProps: compactAttrs({
      'type': 'button',
      'aria-label': 'Previous page',
      'disabled': page <= 1 ? true : undefined,
      'data-tx-part': 'prev',
    }),
    nextProps: compactAttrs({
      'type': 'button',
      'aria-label': 'Next page',
      'disabled': page >= totalPages ? true : undefined,
      'data-tx-part': 'next',
    }),
    getPageProps(num: number): TxDomAttrs {
      const current = num === page
      return compactAttrs({
        'type': 'button',
        'aria-current': current ? 'page' : undefined,
        'aria-label': `Page ${num}`,
        'data-tx-part': 'page',
        'data-page': num,
        'data-state': current ? 'active' : 'inactive',
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------
export const TREE_META = defineTxMeta({
  name: 'TxTree',
  tagName: 'tx-tree',
  category: 'display',
  surfaceRole: 'content',
  parts: ['root', 'item', 'toggle', 'label', 'children'],
  since: '1.0.0',
})

export interface TreeNodeSpec {
  readonly id: string
  readonly label: string
  readonly disabled?: boolean
  readonly children?: readonly TreeNodeSpec[]
}

export interface FlatTreeNode {
  readonly node: TreeNodeSpec
  readonly depth: number
  readonly hasChildren: boolean
  readonly expanded: boolean
}

export function flattenVisibleTree(
  nodes: readonly TreeNodeSpec[],
  expandedIds: ReadonlySet<string>,
  depth = 1,
): FlatTreeNode[] {
  const out: FlatTreeNode[] = []
  for (const node of nodes) {
    const hasChildren = Boolean(node.children && node.children.length > 0)
    const expanded = hasChildren && expandedIds.has(node.id)
    out.push({ node, depth, hasChildren, expanded })
    if (expanded && node.children)
      out.push(...flattenVisibleTree(node.children, expandedIds, depth + 1))
  }
  return out
}

export function handleTreeKeyDown(
  key: string,
  visible: readonly FlatTreeNode[],
  focusedId: string,
): { action: 'focus' | 'expand' | 'collapse' | 'none', targetId?: string } {
  const idx = visible.findIndex(v => v.node.id === focusedId)
  if (idx === -1)
    return { action: 'none' }
  const current = visible[idx]!
  if (key === 'ArrowDown') {
    for (let i = idx + 1; i < visible.length; i += 1) {
      if (!visible[i]!.node.disabled)
        return { action: 'focus', targetId: visible[i]!.node.id }
    }
    return { action: 'none' }
  }
  if (key === 'ArrowUp') {
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (!visible[i]!.node.disabled)
        return { action: 'focus', targetId: visible[i]!.node.id }
    }
    return { action: 'none' }
  }
  if (key === 'ArrowRight' && current.hasChildren && !current.expanded)
    return { action: 'expand', targetId: current.node.id }
  if (key === 'ArrowLeft' && current.hasChildren && current.expanded)
    return { action: 'collapse', targetId: current.node.id }
  if (key === 'Home')
    return { action: 'focus', targetId: visible.find(v => !v.node.disabled)?.node.id }
  if (key === 'End') {
    for (let i = visible.length - 1; i >= 0; i -= 1) {
      if (!visible[i]!.node.disabled)
        return { action: 'focus', targetId: visible[i]!.node.id }
    }
  }
  return { action: 'none' }
}

export function connectTree(props: { id?: string, selectedId?: string, ariaLabel?: string } = {}) {
  const baseId = createTxId('tree', props.id)
  return {
    rootProps: compactAttrs({
      'id': baseId,
      'role': 'tree',
      'aria-label': props.ariaLabel ?? 'Tree',
      'data-tx-component': 'tree',
      'data-tx-part': 'root',
    }),
    getItemProps(entry: FlatTreeNode, isTabStop: boolean): TxDomAttrs {
      const selected = props.selectedId === entry.node.id
      return compactAttrs({
        'id': `${baseId}-item-${entry.node.id}`,
        'role': 'treeitem',
        'aria-level': entry.depth,
        'aria-expanded': entry.hasChildren ? (entry.expanded ? 'true' : 'false') : undefined,
        'aria-selected': selected ? 'true' : 'false',
        'aria-disabled': entry.node.disabled ? 'true' : undefined,
        'tabindex': isTabStop && !entry.node.disabled ? 0 : -1,
        'data-tx-part': 'item',
        'data-id': entry.node.id,
        'data-depth': entry.depth,
        'data-state': selected ? 'selected' : 'idle',
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------
export const TIMELINE_META = defineTxMeta({
  name: 'TxTimeline',
  tagName: 'tx-timeline',
  category: 'display',
  surfaceRole: 'content',
  parts: ['root', 'item', 'dot', 'title', 'time', 'body'],
  since: '1.0.0',
})

export interface TimelineItemSpec {
  readonly id: string
  readonly title: string
  readonly time?: string
  readonly description?: string
  readonly tone?: TxTone
}

export function connectTimeline() {
  return {
    rootProps: compactAttrs({
      'role': 'list',
      'data-tx-component': 'timeline',
      'data-tx-part': 'root',
    }),
    getItemProps(item: TimelineItemSpec): TxDomAttrs {
      return compactAttrs({
        'role': 'listitem',
        'data-tx-part': 'item',
        'data-tone': item.tone ?? 'neutral',
      })
    },
  }
}

// ---------------------------------------------------------------------------
// StatCard (content solid surface by default)
// ---------------------------------------------------------------------------
export const STAT_CARD_META = defineTxMeta({
  name: 'TxStatCard',
  tagName: 'tx-stat-card',
  category: 'display',
  surfaceRole: 'content',
  parts: ['root', 'label', 'value', 'delta'],
  since: '1.0.0',
})

export interface StatCardMachineProps {
  tone?: TxTone
  surface?: TxSurface
}

export function connectStatCard(
  props: StatCardMachineProps = {},
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const resolvedSurface = resolveSurface(props.surface, 'content', providerConfig, 'solid')
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'stat-card',
      'data-tx-part': 'root',
      'data-surface': resolvedSurface,
      'data-tone': props.tone ?? 'neutral',
    }),
    labelProps: compactAttrs({ 'data-tx-part': 'label' }),
    valueProps: compactAttrs({ 'data-tx-part': 'value' }),
    deltaProps: compactAttrs({ 'data-tx-part': 'delta', 'data-tone': props.tone ?? 'neutral' }),
  }
}

// ---------------------------------------------------------------------------
// StatusBadge
// ---------------------------------------------------------------------------
export const STATUS_BADGE_META = defineTxMeta({
  name: 'TxStatusBadge',
  tagName: 'tx-status-badge',
  category: 'feedback',
  surfaceRole: 'content',
  parts: ['root', 'dot', 'label'],
  since: '1.0.0',
})

export type TxLiveStatus = 'online' | 'degraded' | 'offline' | 'idle' | 'busy'

const STATUS_TO_TONE: Readonly<Record<TxLiveStatus, TxTone>> = {
  online: 'success',
  degraded: 'warning',
  offline: 'danger',
  idle: 'neutral',
  busy: 'info',
}

export function connectStatusBadge(props: { status?: TxLiveStatus, size?: Extract<TxSize, 'xs' | 'sm' | 'md'> } = {}) {
  const status = props.status ?? 'online'
  return {
    tone: STATUS_TO_TONE[status],
    rootProps: compactAttrs({
      'role': 'status',
      'data-tx-component': 'status-badge',
      'data-tx-part': 'root',
      'data-status': status,
      'data-tone': STATUS_TO_TONE[status],
      'data-size': props.size ?? 'sm',
    }),
    dotProps: compactAttrs({ 'data-tx-part': 'dot', 'aria-hidden': 'true' }),
  }
}

// ---------------------------------------------------------------------------
// Kbd, Code, Link
// ---------------------------------------------------------------------------
export const KBD_META = defineTxMeta({
  name: 'TxKbd',
  tagName: 'tx-kbd',
  category: 'typography',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export function connectKbd(props: { size?: Extract<TxSize, 'xs' | 'sm' | 'md'> } = {}) {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'kbd',
      'data-tx-part': 'root',
      'data-size': props.size ?? 'sm',
    }),
  }
}

export const CODE_META = defineTxMeta({
  name: 'TxCode',
  tagName: 'tx-code',
  category: 'typography',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export function connectCode(props: { block?: boolean } = {}) {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'code',
      'data-tx-part': 'root',
      'data-block': props.block ? 'true' : undefined,
    }),
  }
}

export const LINK_META = defineTxMeta({
  name: 'TxLink',
  tagName: 'tx-link',
  category: 'navigation',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export function connectLink(props: { href?: string, tone?: TxTone, external?: boolean, underline?: boolean } = {}) {
  return {
    rootProps: compactAttrs({
      'href': props.href,
      'target': props.external ? '_blank' : undefined,
      'rel': props.external ? 'noopener noreferrer' : undefined,
      'data-tx-component': 'link',
      'data-tx-part': 'root',
      'data-tone': props.tone ?? 'primary',
      'data-underline': props.underline ? 'true' : undefined,
    }),
  }
}

export const TX_V1_PHASE2B_DATA_META = Object.freeze([
  DATA_TABLE_META,
  TABLE_META,
  PAGINATION_META,
  TREE_META,
  TIMELINE_META,
  STAT_CARD_META,
  STATUS_BADGE_META,
  KBD_META,
  CODE_META,
  LINK_META,
] as const)
