import type {
  ComboboxOptionSpec,
  CommandItemSpec,
  DataTableColumnSpec,
  DataTableSortState,
  MenuItemSpec,
  SegmentedItemSpec,
  StepSpec,
  TimelineItemSpec,
  TreeNodeSpec,
  TxLiveStatus,
  TxSize,
  TxSurface,
  TxTone,
  TxValidationState,
  TxVariant,
} from '@talex-touch/tuffex-v1-machines'
import type { ChangeEvent, DragEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react'
import {
  clampPage,
  connectCalendar,
  connectCode,
  connectCollapsible,
  connectColorSwatch,
  connectCombobox,
  connectCommandPalette,
  connectContextMenu,
  connectDataTable,
  connectDatePicker,
  connectFileDropzone,
  connectHoverCard,
  connectIconButton,
  connectKbd,
  connectLink,
  connectMenu,
  connectNumberInput,
  connectPagination,
  connectScrollArea,
  connectSearchInput,
  connectSegmentedControl,
  connectSplitter,
  connectStatCard,
  connectStatusBadge,
  connectStepper,
  connectTable,
  connectTimeline,
  connectToast,
  connectTree,
  filterComboboxOptions,
  filterCommandItems,
  flattenVisibleTree,
  focusDialogContainer,
  getDeepActiveElement,
  handleDialogKeyDown,
  handleMenuKeyDown,
  handleRadioGroupKeyDown,
  handleSelectKeyDown,
  handleSplitterKeyDown,
  handleTreeKeyDown,
  sortDataTableRows,
  stepNumberValue,
  toggleDataTableSort,
  trapDialogTabKey,
} from '@talex-touch/tuffex-v1-machines'
import { createElement, useEffect, useId, useMemo, useRef, useState } from 'react'
import { toReactProps } from './adapter.js'
import { useTxFieldContext, useTxSurface } from './context.js'

// ---------------------------------------------------------------------------
// Data & Display: DataTable, Table, Pagination, Tree, Timeline, StatCard, StatusBadge, Kbd, Code, Link
// ---------------------------------------------------------------------------
export interface TxDataTableProps<T extends Record<string, unknown> = Record<string, unknown>> {
  id?: string
  columns: readonly DataTableColumnSpec[]
  rows: readonly T[]
  rowKey?: string
  sort?: DataTableSortState | null
  stickyHeader?: boolean
  dense?: boolean
  caption?: string
  emptyText?: string
  className?: string
  onSortChange?: (sort: DataTableSortState) => void
}

export function TxDataTable<T extends Record<string, unknown>>(props: TxDataTableProps<T>) {
  const reactId = useId()
  const [innerSort, setInnerSort] = useState<DataTableSortState | null>(null)
  const sort = props.sort !== undefined ? props.sort : innerSort
  const api = connectDataTable({
    id: props.id ?? `tx-dt-${reactId.replace(/:/g, '')}`,
    columns: props.columns,
    sort,
    stickyHeader: props.stickyHeader,
    dense: props.dense,
    caption: props.caption,
  })
  const sortedRows = useMemo(() => sortDataTableRows(props.rows, sort), [props.rows, sort])

  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'table',
      toReactProps(api.tableProps),
      createElement(
        'thead',
        { 'data-tx-part': 'header' },
        createElement(
          'tr',
          null,
          props.columns.map(col =>
            createElement(
              'th',
              {
                ...toReactProps(api.getHeadCellProps(col)),
                key: col.key,
                onClick: col.sortable
                  ? () => {
                      const next = toggleDataTableSort(sort, col.key)
                      setInnerSort(next)
                      props.onSortChange?.(next)
                    }
                  : undefined,
              },
              col.label,
            ),
          ),
        ),
      ),
      createElement(
        'tbody',
        null,
        sortedRows.length > 0
          ? sortedRows.map((row, idx) =>
              createElement(
                'tr',
                { ...toReactProps(api.getRowProps(false)), key: String(row[props.rowKey ?? 'id'] ?? idx) },
                props.columns.map(col =>
                  createElement('td', { 'data-tx-part': 'cell', 'key': col.key }, String(row[col.key] ?? '')),
                ),
              ),
            )
          : createElement(
              'tr',
              null,
              createElement('td', { 'data-tx-part': 'empty', 'colSpan': Math.max(1, props.columns.length) }, props.emptyText ?? 'No data'),
            ),
      ),
    ),
  )
}

export function TxTable({ striped, dense, caption, className, children }: { striped?: boolean, dense?: boolean, caption?: string, className?: string, children?: ReactNode }) {
  const api = connectTable({ striped, dense, caption })
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className },
    createElement('table', toReactProps(api.tableProps), children),
  )
}

export interface TxPaginationProps {
  page?: number
  defaultPage?: number
  totalPages: number
  ariaLabel?: string
  className?: string
  onChange?: (page: number) => void
}

export function TxPagination(props: TxPaginationProps) {
  const [innerPage, setInnerPage] = useState(props.defaultPage ?? 1)
  const current = props.page !== undefined ? props.page : innerPage
  const api = connectPagination({ page: current, totalPages: props.totalPages, ariaLabel: props.ariaLabel })
  const go = (next: number) => {
    const clamped = clampPage(next, api.totalPages)
    setInnerPage(clamped)
    props.onChange?.(clamped)
  }

  return createElement(
    'nav',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('button', { ...toReactProps(api.prevProps), onClick: () => go(api.page - 1) }, '‹'),
    api.pages.map(num =>
      createElement('button', { ...toReactProps(api.getPageProps(num)), key: num, onClick: () => go(num) }, String(num)),
    ),
    createElement('button', { ...toReactProps(api.nextProps), onClick: () => go(api.page + 1) }, '›'),
  )
}

export interface TxTreeProps {
  id?: string
  nodes: readonly TreeNodeSpec[]
  selectedId?: string
  defaultExpandedIds?: readonly string[]
  ariaLabel?: string
  className?: string
  onSelect?: (id: string) => void
}

export function TxTree(props: TxTreeProps) {
  const reactId = useId()
  const [expandedIds, setExpandedIds] = useState<string[]>(() => [...(props.defaultExpandedIds ?? [])])
  const [innerSelected, setInnerSelected] = useState('')
  const [focusedId, setFocusedId] = useState(() => props.nodes[0]?.id ?? '')
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const selectedId = props.selectedId !== undefined ? props.selectedId : innerSelected
  const visible = useMemo(() => flattenVisibleTree(props.nodes, new Set(expandedIds)), [props.nodes, expandedIds])
  const api = connectTree({ id: props.id ?? `tx-tree-${reactId.replace(/:/g, '')}`, selectedId, ariaLabel: props.ariaLabel })

  return createElement(
    'div',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        const res = handleTreeKeyDown(event.key, visible, focusedId || visible[0]?.node.id || '')
        if (res.action === 'none' || !res.targetId)
          return
        event.preventDefault()
        if (res.action === 'focus') {
          setFocusedId(res.targetId)
          itemRefs.current.get(res.targetId)?.focus()
        }
        else if (res.action === 'expand') {
          setExpandedIds(prev => (prev.includes(res.targetId!) ? prev : [...prev, res.targetId!]))
        }
        else if (res.action === 'collapse') {
          setExpandedIds(prev => prev.filter(id => id !== res.targetId))
        }
      },
    },
    visible.map((entry, idx) =>
      createElement(
        'div',
        {
          ...toReactProps(api.getItemProps(entry, (focusedId || visible[0]?.node.id) === entry.node.id || (idx === 0 && !focusedId))),
          key: entry.node.id,
          ref: (el: HTMLDivElement | null) => {
            if (el)
              itemRefs.current.set(entry.node.id, el)
            else
              itemRefs.current.delete(entry.node.id)
          },
          style: { paddingInlineStart: `${(entry.depth - 1) * 16 + 8}px` },
          onClick: () => {
            if (entry.node.disabled)
              return
            setFocusedId(entry.node.id)
            setInnerSelected(entry.node.id)
            props.onSelect?.(entry.node.id)
            if (entry.hasChildren) {
              setExpandedIds(prev => (prev.includes(entry.node.id) ? prev.filter(i => i !== entry.node.id) : [...prev, entry.node.id]))
            }
          },
        },
        entry.hasChildren ? createElement('span', { 'data-tx-part': 'toggle', 'aria-hidden': 'true' }, entry.expanded ? '▾' : '▸') : null,
        createElement('span', { 'data-tx-part': 'label' }, entry.node.label),
      ),
    ),
  )
}

export function TxTimeline({ items, className }: { items: readonly TimelineItemSpec[], className?: string }) {
  const api = connectTimeline()
  return createElement(
    'ol',
    { ...toReactProps(api.rootProps), className },
    items.map(item =>
      createElement(
        'li',
        { ...toReactProps(api.getItemProps(item)), key: item.id },
        createElement('span', { 'data-tx-part': 'dot', 'aria-hidden': 'true' }),
        createElement(
          'div',
          { 'data-tx-part': 'body' },
          createElement('strong', { 'data-tx-part': 'title' }, item.title),
          item.time ? createElement('span', { 'data-tx-part': 'time' }, ` · ${item.time}`) : null,
          item.description ? createElement('p', null, item.description) : null,
        ),
      ),
    ),
  )
}

export function TxStatCard({ label, value, delta, tone, surface, className }: { label: string, value: string | number, delta?: string, tone?: TxTone, surface?: TxSurface, className?: string }) {
  const surfaceConfig = useTxSurface()
  const api = connectStatCard({ tone, surface }, surfaceConfig)
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className },
    createElement('span', toReactProps(api.labelProps), label),
    createElement('strong', toReactProps(api.valueProps), String(value)),
    delta ? createElement('span', toReactProps(api.deltaProps), delta) : null,
  )
}

export function TxStatusBadge({ status = 'online', size, label, className, children }: { status?: TxLiveStatus, size?: Extract<TxSize, 'xs' | 'sm' | 'md'>, label?: string, className?: string, children?: ReactNode }) {
  const api = connectStatusBadge({ status, size })
  return createElement(
    'span',
    { ...toReactProps(api.rootProps), className },
    createElement('span', toReactProps(api.dotProps)),
    createElement('span', { 'data-tx-part': 'label' }, children ?? label ?? status),
  )
}

export function TxKbd({ size, className, children }: { size?: Extract<TxSize, 'xs' | 'sm' | 'md'>, className?: string, children?: ReactNode }) {
  return createElement('kbd', { ...toReactProps(connectKbd({ size }).rootProps), className }, children)
}

export function TxCode({ block, className, children }: { block?: boolean, className?: string, children?: ReactNode }) {
  return createElement('code', { ...toReactProps(connectCode({ block }).rootProps), className }, children)
}

export function TxLink({ href, tone, external, underline, className, children }: { href?: string, tone?: TxTone, external?: boolean, underline?: boolean, className?: string, children?: ReactNode }) {
  return createElement('a', { ...toReactProps(connectLink({ href, tone, external, underline }).rootProps), className }, children)
}

// ---------------------------------------------------------------------------
// Controls: IconButton, SearchInput, NumberInput, SegmentedControl, Combobox, Calendar, DatePicker, ColorSwatch, FileDropzone, Stepper
// ---------------------------------------------------------------------------
export function TxIconButton(props: { ariaLabel: string, variant?: TxVariant, tone?: TxTone, size?: TxSize, disabled?: boolean, loading?: boolean, className?: string, children?: ReactNode, onClick?: (e: MouseEvent<HTMLButtonElement>) => void }) {
  const api = connectIconButton(props)
  return createElement('button', { ...toReactProps(api.rootProps), className: props.className, onClick: props.onClick }, props.children)
}

export function TxSearchInput(props: { id?: string, value?: string, defaultValue?: string, placeholder?: string, size?: TxSize, disabled?: boolean, ariaLabel?: string, className?: string, onChange?: (v: string) => void }) {
  const fieldCtx = useTxFieldContext()
  const [inner, setInner] = useState(props.defaultValue ?? '')
  const val = props.value !== undefined ? props.value : inner
  const api = connectSearchInput({
    id: props.id ?? fieldCtx?.controlId,
    value: val,
    placeholder: props.placeholder,
    size: props.size,
    disabled: props.disabled,
    ariaLabel: props.ariaLabel,
    describedBy: fieldCtx?.describedBy,
  })
  const update = (next: string) => {
    setInner(next)
    props.onChange?.(next)
  }
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('input', {
      ...toReactProps(api.controlProps),
      value: val,
      onChange: (e: ChangeEvent<HTMLInputElement>) => update(e.target.value),
      onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Escape' && val) {
          e.preventDefault()
          update('')
        }
      },
    }),
    api.hasValue ? createElement('button', { ...toReactProps(api.clearProps), onClick: () => update('') }, '×') : null,
  )
}

export function TxNumberInput(props: { id?: string, value?: number, defaultValue?: number, min?: number, max?: number, step?: number, size?: TxSize, validation?: TxValidationState, disabled?: boolean, ariaLabel?: string, className?: string, onChange?: (v: number) => void }) {
  const fieldCtx = useTxFieldContext()
  const [inner, setInner] = useState(props.defaultValue ?? props.min ?? 0)
  const val = props.value !== undefined ? props.value : inner
  const api = connectNumberInput({
    id: props.id ?? fieldCtx?.controlId,
    value: val,
    min: props.min,
    max: props.max,
    step: props.step,
    size: props.size,
    validation: props.validation ?? fieldCtx?.validation,
    disabled: props.disabled,
    ariaLabel: props.ariaLabel,
    describedBy: fieldCtx?.describedBy,
  })
  const commit = (next: number) => {
    setInner(next)
    props.onChange?.(next)
  }
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('button', { ...toReactProps(api.decrementProps), onClick: () => commit(stepNumberValue(api.value, -1, props)) }, '−'),
    createElement('input', {
      ...toReactProps(api.controlProps),
      value: String(api.value),
      onChange: (e: ChangeEvent<HTMLInputElement>) => {
        const parsed = Number(e.target.value)
        if (!Number.isNaN(parsed))
          commit(stepNumberValue(parsed, 0, props))
      },
      onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          commit(stepNumberValue(api.value, 1, props))
        }
        else if (e.key === 'ArrowDown') {
          e.preventDefault()
          commit(stepNumberValue(api.value, -1, props))
        }
      },
    }),
    createElement('button', { ...toReactProps(api.incrementProps), onClick: () => commit(stepNumberValue(api.value, 1, props)) }, '+'),
  )
}

export function TxSegmentedControl(props: { id?: string, items: readonly SegmentedItemSpec[], value?: string, defaultValue?: string, size?: TxSize, ariaLabel?: string, className?: string, onChange?: (v: string) => void }) {
  const reactId = useId()
  const [inner, setInner] = useState(() => props.defaultValue ?? props.items.find(i => !i.disabled)?.value ?? '')
  const val = props.value !== undefined ? props.value : inner
  const api = connectSegmentedControl({ id: props.id ?? `tx-seg-${reactId.replace(/:/g, '')}`, items: props.items, value: val, size: props.size, ariaLabel: props.ariaLabel })
  const select = (next: string) => {
    setInner(next)
    props.onChange?.(next)
  }
  return createElement(
    'div',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
        const next = handleRadioGroupKeyDown(e.key, props.items, api.activeValue)
        if (next) {
          e.preventDefault()
          select(next)
        }
      },
    },
    props.items.map(item =>
      createElement('button', {
        ...toReactProps(api.getItemProps(item)),
        key: item.value,
        onClick: () => {
          if (!item.disabled)
            select(item.value)
        },
      }, item.label),
    ),
  )
}

export function TxCombobox(props: { id?: string, options: readonly ComboboxOptionSpec[], value?: string, defaultValue?: string, placeholder?: string, disabled?: boolean, surface?: TxSurface, ariaLabel?: string, className?: string, onChange?: (v: string) => void }) {
  const reactId = useId()
  const surfaceConfig = useTxSurface()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [innerValue, setInnerValue] = useState(props.defaultValue ?? '')
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const value = props.value !== undefined ? props.value : innerValue
  const filtered = useMemo(() => filterComboboxOptions(props.options, query), [props.options, query])
  const api = connectCombobox(
    { id: props.id ?? `tx-cb-${reactId.replace(/:/g, '')}`, open, value, highlightedIndex, options: filtered, placeholder: props.placeholder, disabled: props.disabled, surface: props.surface, ariaLabel: props.ariaLabel },
    surfaceConfig,
  )
  const choose = (opt: ComboboxOptionSpec) => {
    if (opt.disabled)
      return
    setInnerValue(opt.value)
    setQuery(opt.label)
    setOpen(false)
    props.onChange?.(opt.value)
  }
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('input', {
      ...toReactProps(api.inputProps),
      value: query,
      onFocus: () => setOpen(true),
      onChange: (e: ChangeEvent<HTMLInputElement>) => {
        setQuery(e.target.value)
        setOpen(true)
        setHighlightedIndex(0)
      },
      onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
        const res = handleSelectKeyDown(e.key, { open, highlightedIndex }, filtered)
        if (res.handled) {
          e.preventDefault()
          setOpen(res.open)
          setHighlightedIndex(res.highlightedIndex)
          if (res.selectedValue) {
            const match = filtered.find(o => o.value === res.selectedValue)
            if (match)
              choose(match)
          }
        }
      },
    }),
    createElement(
      'div',
      toReactProps(api.listboxProps),
      filtered.map((opt, idx) =>
        createElement('div', { ...toReactProps(api.getOptionProps(opt, idx)), key: opt.value, onClick: () => choose(opt) }, opt.label),
      ),
    ),
  )
}

export function TxCalendar(props: { year?: number, month?: number, value?: string, defaultValue?: string, className?: string, onChange?: (iso: string) => void }) {
  const [year, setYear] = useState(props.year ?? 2026)
  const [month, setMonth] = useState(props.month ?? 12)
  const [inner, setInner] = useState(props.defaultValue ?? '')
  const val = props.value !== undefined ? props.value : inner
  const api = connectCalendar({ year, month, value: val })
  const shiftMonth = (delta: number) => {
    const next = month + delta
    if (next < 1) {
      setYear(y => y - 1)
      setMonth(12)
    }
    else if (next > 12) {
      setYear(y => y + 1)
      setMonth(1)
    }
    else {
      setMonth(next)
    }
  }
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'div',
      { 'data-tx-part': 'header' },
      createElement('button', { 'type': 'button', 'data-tx-part': 'prev', 'aria-label': 'Previous month', 'onClick': () => shiftMonth(-1) }, '‹'),
      createElement('span', { 'data-tx-part': 'title' }, api.label),
      createElement('button', { 'type': 'button', 'data-tx-part': 'next', 'aria-label': 'Next month', 'onClick': () => shiftMonth(1) }, '›'),
    ),
    createElement(
      'div',
      toReactProps(api.gridProps),
      api.cells.map(cell =>
        createElement('button', {
          ...toReactProps(api.getDayProps(cell)),
          key: cell.iso,
          onClick: () => {
            setInner(cell.iso)
            props.onChange?.(cell.iso)
          },
        }, String(cell.day)),
      ),
    ),
  )
}

export function TxDatePicker(props: { id?: string, value?: string, defaultValue?: string, open?: boolean, placeholder?: string, surface?: TxSurface, disabled?: boolean, className?: string, onChange?: (iso: string) => void }) {
  const reactId = useId()
  const surfaceConfig = useTxSurface()
  const [innerOpen, setInnerOpen] = useState(false)
  const [innerValue, setInnerValue] = useState(props.defaultValue ?? '')
  const open = props.open !== undefined ? props.open : innerOpen
  const value = props.value !== undefined ? props.value : innerValue
  const api = connectDatePicker(
    { id: props.id ?? `tx-dp-${reactId.replace(/:/g, '')}`, open, value, placeholder: props.placeholder, surface: props.surface, disabled: props.disabled },
    surfaceConfig,
  )
  return createElement(
    'div',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          setInnerOpen(false)
        }
      },
    },
    createElement('button', { ...toReactProps(api.triggerProps), onClick: () => setInnerOpen(o => !o) }, api.displayValue),
    createElement(
      'div',
      toReactProps(api.contentProps),
      createElement(TxCalendar, {
        value,
        onChange: (iso: string) => {
          setInnerValue(iso)
          setInnerOpen(false)
          props.onChange?.(iso)
        },
      }),
    ),
  )
}

export function TxColorSwatch(props: { tone?: TxTone, selected?: boolean, size?: TxSize, ariaLabel?: string, className?: string, onClick?: () => void }) {
  return createElement('button', { ...toReactProps(connectColorSwatch(props).rootProps), className: props.className, onClick: props.onClick })
}

export function TxFileDropzone(props: { accept?: string, multiple?: boolean, disabled?: boolean, ariaLabel?: string, className?: string, children?: ReactNode, onFiles?: (files: File[]) => void }) {
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const api = connectFileDropzone({ dragging, disabled: props.disabled, accept: props.accept, multiple: props.multiple, ariaLabel: props.ariaLabel })
  return createElement(
    'div',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onClick: () => {
        if (!props.disabled)
          inputRef.current?.click()
      },
      onDragOver: (e: DragEvent<HTMLDivElement>) => {
        e.preventDefault()
        if (!props.disabled)
          setDragging(true)
      },
      onDragLeave: () => setDragging(false),
      onDrop: (e: DragEvent<HTMLDivElement>) => {
        e.preventDefault()
        setDragging(false)
        if (!props.disabled && e.dataTransfer?.files)
          props.onFiles?.(Array.from(e.dataTransfer.files))
      },
    },
    createElement('input', {
      ...toReactProps(api.inputProps),
      ref: inputRef,
      onChange: (e: ChangeEvent<HTMLInputElement>) => {
        if (e.target.files)
          props.onFiles?.(Array.from(e.target.files))
      },
    }),
    createElement('span', { 'data-tx-part': 'prompt' }, props.children ?? 'Drop files here or click to browse'),
  )
}

export function TxStepper({ steps, activeStep = 0, orientation, className }: { steps: readonly StepSpec[], activeStep?: number, orientation?: 'horizontal' | 'vertical', className?: string }) {
  const api = connectStepper({ steps, activeStep, orientation })
  return createElement(
    'ol',
    { ...toReactProps(api.rootProps), className },
    steps.map((step, idx) =>
      createElement(
        'li',
        { ...toReactProps(api.getStepProps(idx)), key: step.id },
        createElement('span', { 'data-tx-part': 'index' }, String(idx + 1)),
        createElement('span', { 'data-tx-part': 'label' }, step.label),
      ),
    ),
  )
}

// ---------------------------------------------------------------------------
// Overlays & Layout: CommandPalette, Menu, ContextMenu, HoverCard, Toast, Collapsible, ScrollArea, Splitter
// ---------------------------------------------------------------------------
export function TxCommandPalette(props: { id?: string, open: boolean, items: readonly CommandItemSpec[], placeholder?: string, surface?: TxSurface, className?: string, onSelect?: (id: string) => void, onClose?: () => void }) {
  const reactId = useId()
  const surfaceConfig = useTxSurface()
  const [query, setQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const filtered = useMemo(() => filterCommandItems(props.items, query), [props.items, query])

  useEffect(() => {
    if (props.open && !wasOpenRef.current) {
      wasOpenRef.current = true
      const active = getDeepActiveElement(globalThis.document)
      openerRef.current = active instanceof globalThis.HTMLElement ? active : null
      focusDialogContainer(panelRef.current)
    }
    else if (!props.open && wasOpenRef.current) {
      wasOpenRef.current = false
      const prev = openerRef.current
      openerRef.current = null
      if (prev && prev.isConnected)
        prev.focus()
    }
  }, [props.open])

  const api = connectCommandPalette(
    { id: props.id ?? `tx-cmd-${reactId.replace(/:/g, '')}`, open: props.open, highlightedIndex, items: filtered, placeholder: props.placeholder, surface: props.surface },
    surfaceConfig,
  )

  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    props.open
      ? createElement(
          'div',
          {
            ...toReactProps(api.backdropProps),
            onClick: (e: MouseEvent<HTMLDivElement>) => {
              if (e.target === e.currentTarget)
                props.onClose?.()
            },
            onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
              if (handleDialogKeyDown(e.key, props.open).shouldClose) {
                e.preventDefault()
                props.onClose?.()
                return
              }
              const domRoot = (panelRef.current?.getRootNode?.() ?? globalThis.document) as Document | ShadowRoot | null
              trapDialogTabKey(e, panelRef.current, getDeepActiveElement(domRoot))
            },
          },
          createElement(
            'div',
            { ...toReactProps(api.panelProps), ref: panelRef },
            createElement('input', {
              ...toReactProps(api.inputProps),
              value: query,
              onChange: (e: ChangeEvent<HTMLInputElement>) => {
                setQuery(e.target.value)
                setHighlightedIndex(0)
              },
              onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
                const res = handleMenuKeyDown(e.key, filtered, highlightedIndex)
                if (res.handled) {
                  e.preventDefault()
                  setHighlightedIndex(res.nextIndex)
                  if (res.selectedId)
                    props.onSelect?.(res.selectedId)
                  if (res.shouldClose)
                    props.onClose?.()
                }
              },
            }),
            createElement(
              'div',
              toReactProps(api.listProps),
              filtered.map((item, idx) =>
                createElement('div', {
                  ...toReactProps(api.getItemProps(item, idx)),
                  key: item.id,
                  onClick: () => {
                    if (!item.disabled) {
                      props.onSelect?.(item.id)
                      props.onClose?.()
                    }
                  },
                }, item.label),
              ),
            ),
          ),
        )
      : null,
  )
}

export function TxMenu(props: { id?: string, items: readonly MenuItemSpec[], open?: boolean, triggerLabel?: string, surface?: TxSurface, disabled?: boolean, className?: string, onSelect?: (id: string) => void }) {
  const reactId = useId()
  const surfaceConfig = useTxSurface()
  const [innerOpen, setInnerOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const open = props.open !== undefined ? props.open : innerOpen
  const api = connectMenu(
    { id: props.id ?? `tx-menu-${reactId.replace(/:/g, '')}`, open, highlightedIndex, surface: props.surface, disabled: props.disabled },
    surfaceConfig,
  )
  return createElement(
    'div',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
        if (!open)
          return
        const res = handleMenuKeyDown(e.key, props.items, highlightedIndex)
        if (res.handled) {
          e.preventDefault()
          setHighlightedIndex(res.nextIndex)
          if (res.selectedId)
            props.onSelect?.(res.selectedId)
          if (res.shouldClose)
            setInnerOpen(false)
        }
      },
    },
    createElement('button', { ...toReactProps(api.triggerProps), onClick: () => setInnerOpen(o => !o) }, props.triggerLabel ?? 'Menu'),
    createElement(
      'div',
      toReactProps(api.contentProps),
      props.items.map((item, idx) =>
        createElement('button', {
          ...toReactProps(api.getItemProps(item, idx)),
          key: item.id,
          onClick: () => {
            if (!item.disabled) {
              props.onSelect?.(item.id)
              setInnerOpen(false)
            }
          },
        }, item.label),
      ),
    ),
  )
}

export function TxContextMenu(props: { id?: string, items: readonly MenuItemSpec[], open?: boolean, surface?: TxSurface, className?: string, children?: ReactNode, onSelect?: (id: string) => void }) {
  const reactId = useId()
  const surfaceConfig = useTxSurface()
  const [innerOpen, setInnerOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const open = props.open !== undefined ? props.open : innerOpen
  const api = connectContextMenu(
    { id: props.id ?? `tx-ctx-${reactId.replace(/:/g, '')}`, open, highlightedIndex, surface: props.surface },
    surfaceConfig,
  )
  return createElement(
    'div',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onContextMenu: (e: MouseEvent<HTMLDivElement>) => {
        e.preventDefault()
        setInnerOpen(true)
      },
      onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
        if (!open)
          return
        const res = handleMenuKeyDown(e.key, props.items, highlightedIndex)
        if (res.handled) {
          e.preventDefault()
          setHighlightedIndex(res.nextIndex)
          if (res.selectedId)
            props.onSelect?.(res.selectedId)
          if (res.shouldClose)
            setInnerOpen(false)
        }
      },
    },
    createElement('div', toReactProps(api.triggerProps), props.children),
    createElement(
      'div',
      toReactProps(api.contentProps),
      props.items.map((item, idx) =>
        createElement('button', {
          ...toReactProps(api.getItemProps(item, idx)),
          key: item.id,
          onClick: () => {
            if (!item.disabled) {
              props.onSelect?.(item.id)
              setInnerOpen(false)
            }
          },
        }, item.label),
      ),
    ),
  )
}

export function TxHoverCard(props: { id?: string, open?: boolean, surface?: TxSurface, content?: ReactNode, className?: string, children?: ReactNode }) {
  const reactId = useId()
  const surfaceConfig = useTxSurface()
  const [innerOpen, setInnerOpen] = useState(false)
  const open = props.open !== undefined ? props.open : innerOpen
  const api = connectHoverCard({ id: props.id ?? `tx-hc-${reactId.replace(/:/g, '')}`, open, surface: props.surface }, surfaceConfig)
  return createElement(
    'span',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onMouseEnter: () => setInnerOpen(true),
      onMouseLeave: () => setInnerOpen(false),
    },
    createElement('span', toReactProps(api.triggerProps), props.children),
    createElement('div', toReactProps(api.contentProps), props.content),
  )
}

export function TxToast(props: { open?: boolean, tone?: TxTone, title?: string, description?: string, surface?: TxSurface, dismissible?: boolean, className?: string, children?: ReactNode, onDismiss?: () => void }) {
  const surfaceConfig = useTxSurface()
  const api = connectToast({ open: props.open, tone: props.tone, surface: props.surface }, surfaceConfig)
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'div',
      null,
      props.title ? createElement('strong', toReactProps(api.titleProps), props.title) : null,
      props.description ? createElement('p', toReactProps(api.descriptionProps), props.description) : null,
      props.children,
    ),
    props.dismissible ? createElement('button', { ...toReactProps(api.closeProps), onClick: props.onDismiss }, '×') : null,
  )
}

export function TxCollapsible(props: { id?: string, open?: boolean, defaultOpen?: boolean, triggerLabel?: string, disabled?: boolean, className?: string, children?: ReactNode, onOpenChange?: (open: boolean) => void }) {
  const reactId = useId()
  const [innerOpen, setInnerOpen] = useState(props.defaultOpen ?? false)
  const open = props.open !== undefined ? props.open : innerOpen
  const api = connectCollapsible({ id: props.id ?? `tx-col-${reactId.replace(/:/g, '')}`, open, disabled: props.disabled })
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('button', {
      ...toReactProps(api.triggerProps),
      onClick: () => {
        if (props.disabled)
          return
        const next = !open
        setInnerOpen(next)
        props.onOpenChange?.(next)
      },
    }, props.triggerLabel ?? 'Toggle'),
    createElement('div', toReactProps(api.contentProps), props.children),
  )
}

export function TxScrollArea({ orientation, className, children }: { orientation?: 'vertical' | 'horizontal' | 'both', className?: string, children?: ReactNode }) {
  const api = connectScrollArea({ orientation })
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className },
    createElement('div', toReactProps(api.viewportProps), children),
  )
}

export function TxSplitter(props: { ratio?: number, defaultRatio?: number, min?: number, max?: number, orientation?: 'horizontal' | 'vertical', paneA?: ReactNode, paneB?: ReactNode, className?: string, onRatioChange?: (ratio: number) => void }) {
  const [innerRatio, setInnerRatio] = useState(props.defaultRatio ?? 50)
  const ratio = props.ratio !== undefined ? props.ratio : innerRatio
  const api = connectSplitter({ ratio, min: props.min, max: props.max, orientation: props.orientation })
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('div', { ...toReactProps(api.paneAProps), style: { flexBasis: `${api.ratio}%` } }, props.paneA),
    createElement('div', {
      ...toReactProps(api.handleProps),
      onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
        const res = handleSplitterKeyDown(e.key, { ratio: api.ratio, orientation: props.orientation, min: props.min, max: props.max })
        if (res.handled) {
          e.preventDefault()
          setInnerRatio(res.nextRatio)
          props.onRatioChange?.(res.nextRatio)
        }
      },
    }),
    createElement('div', { ...toReactProps(api.paneBProps), style: { flex: 1 } }, props.paneB),
  )
}
