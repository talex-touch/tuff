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
import type { PropType } from 'vue'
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
  createTxId,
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
import { computed, defineComponent, h, nextTick, ref, watch } from 'vue'
import { useTxFieldContext, useTxSurface } from './context.js'

// ---------------------------------------------------------------------------
// Data & Display
// ---------------------------------------------------------------------------
export const TxDataTable = defineComponent({
  name: 'TxDataTable',
  props: {
    id: { type: String, default: undefined },
    columns: { type: Array as PropType<readonly DataTableColumnSpec[]>, required: true },
    rows: { type: Array as PropType<readonly Record<string, unknown>[]>, required: true },
    rowKey: { type: String, default: 'id' },
    sort: { type: Object as PropType<DataTableSortState | null>, default: undefined },
    stickyHeader: { type: Boolean, default: false },
    dense: { type: Boolean, default: false },
    caption: { type: String, default: undefined },
    emptyText: { type: String, default: 'No data' },
  },
  emits: ['update:sort'],
  setup(props, { emit }) {
    const generatedId = createTxId('datatable', props.id)
    const innerSort = ref<DataTableSortState | null>(null)
    return () => {
      const sort = props.sort !== undefined ? props.sort : innerSort.value
      const api = connectDataTable({
        id: props.id ?? generatedId,
        columns: props.columns,
        sort,
        stickyHeader: props.stickyHeader,
        dense: props.dense,
        caption: props.caption,
      })
      const sorted = sortDataTableRows(props.rows, sort)
      return h('div', api.rootProps, [
        h('table', api.tableProps, [
          h('thead', { 'data-tx-part': 'header' }, [
            h(
              'tr',
              props.columns.map(col =>
                h('th', {
                  ...api.getHeadCellProps(col),
                  key: col.key,
                  onClick: col.sortable
                    ? () => {
                        const next = toggleDataTableSort(sort, col.key)
                        innerSort.value = next
                        emit('update:sort', next)
                      }
                    : undefined,
                }, col.label),
              ),
            ),
          ]),
          h(
            'tbody',
            sorted.length > 0
              ? sorted.map((row, idx) =>
                  h('tr', { ...api.getRowProps(false), key: String(row[props.rowKey] ?? idx) }, props.columns.map(col =>
                    h('td', { 'data-tx-part': 'cell', 'key': col.key }, String(row[col.key] ?? '')),
                  )),
                )
              : [h('tr', [h('td', { 'data-tx-part': 'empty', 'colspan': Math.max(1, props.columns.length) }, props.emptyText)])],
          ),
        ]),
      ])
    }
  },
})

export const TxTable = defineComponent({
  name: 'TxTable',
  props: { striped: Boolean, dense: Boolean, caption: { type: String, default: undefined } },
  setup(props, { slots }) {
    return () => {
      const api = connectTable(props)
      return h('div', api.rootProps, [h('table', api.tableProps, slots.default?.())])
    }
  },
})

export const TxPagination = defineComponent({
  name: 'TxPagination',
  props: {
    page: { type: Number, default: undefined },
    defaultPage: { type: Number, default: 1 },
    totalPages: { type: Number, required: true },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:page', 'change'],
  setup(props, { emit }) {
    const innerPage = ref(props.defaultPage)
    return () => {
      const current = props.page !== undefined ? props.page : innerPage.value
      const api = connectPagination({ page: current, totalPages: props.totalPages, ariaLabel: props.ariaLabel })
      const go = (next: number) => {
        const clamped = clampPage(next, api.totalPages)
        innerPage.value = clamped
        emit('update:page', clamped)
        emit('change', clamped)
      }
      return h('nav', api.rootProps, [
        h('button', { ...api.prevProps, onClick: () => go(api.page - 1) }, '‹'),
        ...api.pages.map(num => h('button', { ...api.getPageProps(num), key: num, onClick: () => go(num) }, String(num))),
        h('button', { ...api.nextProps, onClick: () => go(api.page + 1) }, '›'),
      ])
    }
  },
})

export const TxTree = defineComponent({
  name: 'TxTree',
  props: {
    id: { type: String, default: undefined },
    nodes: { type: Array as PropType<readonly TreeNodeSpec[]>, required: true },
    selectedId: { type: String, default: undefined },
    defaultExpandedIds: { type: Array as PropType<readonly string[]>, default: () => [] },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['select'],
  setup(props, { emit }) {
    const generatedId = createTxId('tree', props.id)
    const expandedIds = ref<string[]>([...props.defaultExpandedIds])
    const innerSelected = ref('')
    const focusedId = ref(props.nodes[0]?.id ?? '')
    const itemRefs = new Map<string, HTMLElement>()
    const visible = computed(() => flattenVisibleTree(props.nodes, new Set(expandedIds.value)))

    return () => {
      const selected = props.selectedId !== undefined ? props.selectedId : innerSelected.value
      const api = connectTree({ id: props.id ?? generatedId, selectedId: selected, ariaLabel: props.ariaLabel })
      const rows = visible.value
      return h('div', {
        ...api.rootProps,
        onKeydown: (e: KeyboardEvent) => {
          const res = handleTreeKeyDown(e.key, rows, focusedId.value || rows[0]?.node.id || '')
          if (res.action === 'none' || !res.targetId)
            return
          e.preventDefault()
          if (res.action === 'focus') {
            focusedId.value = res.targetId
            itemRefs.get(res.targetId)?.focus()
          }
          else if (res.action === 'expand' && !expandedIds.value.includes(res.targetId)) {
            expandedIds.value = [...expandedIds.value, res.targetId]
          }
          else if (res.action === 'collapse') {
            expandedIds.value = expandedIds.value.filter(id => id !== res.targetId)
          }
        },
      }, rows.map((entry, idx) =>
        h('div', {
          ...api.getItemProps(entry, (focusedId.value || rows[0]?.node.id) === entry.node.id || (idx === 0 && !focusedId.value)),
          key: entry.node.id,
          ref: (el: unknown) => {
            if (el)
              itemRefs.set(entry.node.id, el as HTMLElement)
            else
              itemRefs.delete(entry.node.id)
          },
          style: { paddingInlineStart: `${(entry.depth - 1) * 16 + 8}px` },
          onClick: () => {
            if (entry.node.disabled)
              return
            focusedId.value = entry.node.id
            innerSelected.value = entry.node.id
            emit('select', entry.node.id)
            if (entry.hasChildren) {
              expandedIds.value = expandedIds.value.includes(entry.node.id)
                ? expandedIds.value.filter(i => i !== entry.node.id)
                : [...expandedIds.value, entry.node.id]
            }
          },
        }, [
          entry.hasChildren ? h('span', { 'data-tx-part': 'toggle', 'aria-hidden': 'true' }, entry.expanded ? '▾' : '▸') : null,
          h('span', { 'data-tx-part': 'label' }, entry.node.label),
        ]),
      ))
    }
  },
})

export const TxTimeline = defineComponent({
  name: 'TxTimeline',
  props: { items: { type: Array as PropType<readonly TimelineItemSpec[]>, required: true } },
  setup(props) {
    return () => {
      const api = connectTimeline()
      return h('ol', api.rootProps, props.items.map(item =>
        h('li', { ...api.getItemProps(item), key: item.id }, [
          h('span', { 'data-tx-part': 'dot', 'aria-hidden': 'true' }),
          h('div', { 'data-tx-part': 'body' }, [
            h('strong', { 'data-tx-part': 'title' }, item.title),
            item.time ? h('span', { 'data-tx-part': 'time' }, ` · ${item.time}`) : null,
            item.description ? h('p', item.description) : null,
          ]),
        ]),
      ))
    }
  },
})

export const TxStatCard = defineComponent({
  name: 'TxStatCard',
  props: {
    label: { type: String, required: true },
    value: { type: [String, Number], required: true },
    delta: { type: String, default: undefined },
    tone: { type: String as PropType<TxTone>, default: undefined },
    surface: { type: String as PropType<TxSurface>, default: undefined },
  },
  setup(props) {
    const surfaceConfig = useTxSurface()
    return () => {
      const api = connectStatCard({ tone: props.tone, surface: props.surface }, surfaceConfig.value)
      return h('div', api.rootProps, [
        h('span', api.labelProps, props.label),
        h('strong', api.valueProps, String(props.value)),
        props.delta ? h('span', api.deltaProps, props.delta) : null,
      ])
    }
  },
})

export const TxStatusBadge = defineComponent({
  name: 'TxStatusBadge',
  props: {
    status: { type: String as PropType<TxLiveStatus>, default: 'online' },
    size: { type: String as PropType<Extract<TxSize, 'xs' | 'sm' | 'md'>>, default: undefined },
    label: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    return () => {
      const api = connectStatusBadge({ status: props.status, size: props.size })
      return h('span', api.rootProps, [
        h('span', api.dotProps),
        h('span', { 'data-tx-part': 'label' }, slots.default ? slots.default() : (props.label ?? props.status)),
      ])
    }
  },
})

export const TxKbd = defineComponent({
  name: 'TxKbd',
  props: { size: { type: String as PropType<Extract<TxSize, 'xs' | 'sm' | 'md'>>, default: undefined } },
  setup(props, { slots }) {
    return () => h('kbd', connectKbd({ size: props.size }).rootProps, slots.default?.())
  },
})

export const TxCode = defineComponent({
  name: 'TxCode',
  props: { block: { type: Boolean, default: false } },
  setup(props, { slots }) {
    return () => h('code', connectCode({ block: props.block }).rootProps, slots.default?.())
  },
})

export const TxLink = defineComponent({
  name: 'TxLink',
  props: {
    href: { type: String, default: undefined },
    tone: { type: String as PropType<TxTone>, default: undefined },
    external: { type: Boolean, default: false },
    underline: { type: Boolean, default: false },
  },
  setup(props, { slots }) {
    return () => h('a', connectLink(props).rootProps, slots.default?.())
  },
})

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
export const TxIconButton = defineComponent({
  name: 'TxIconButton',
  props: {
    ariaLabel: { type: String, required: true },
    variant: { type: String as PropType<TxVariant>, default: undefined },
    tone: { type: String as PropType<TxTone>, default: undefined },
    size: { type: String as PropType<TxSize>, default: undefined },
    disabled: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
  },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () => h('button', { ...connectIconButton(props).rootProps, onClick: (e: MouseEvent) => emit('click', e) }, slots.default?.())
  },
})

export const TxSearchInput = defineComponent({
  name: 'TxSearchInput',
  props: {
    id: { type: String, default: undefined },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: '' },
    placeholder: { type: String, default: undefined },
    size: { type: String as PropType<TxSize>, default: undefined },
    disabled: { type: Boolean, default: false },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const fieldCtx = useTxFieldContext()
    const inner = ref(props.defaultValue)
    const update = (next: string) => {
      inner.value = next
      emit('update:modelValue', next)
      emit('change', next)
    }
    return () => {
      const val = props.modelValue !== undefined ? props.modelValue : inner.value
      const api = connectSearchInput({
        id: props.id ?? fieldCtx?.value.controlId,
        value: val,
        placeholder: props.placeholder,
        size: props.size,
        disabled: props.disabled,
        ariaLabel: props.ariaLabel,
        describedBy: fieldCtx?.value.describedBy,
      })
      return h('div', api.rootProps, [
        h('input', {
          ...api.controlProps,
          value: val,
          onInput: (e: Event) => update((e.target as HTMLInputElement).value),
          onKeydown: (e: KeyboardEvent) => {
            if (e.key === 'Escape' && val) {
              e.preventDefault()
              update('')
            }
          },
        }),
        api.hasValue ? h('button', { ...api.clearProps, onClick: () => update('') }, '×') : null,
      ])
    }
  },
})

export const TxNumberInput = defineComponent({
  name: 'TxNumberInput',
  props: {
    id: { type: String, default: undefined },
    modelValue: { type: Number, default: undefined },
    defaultValue: { type: Number, default: 0 },
    min: { type: Number, default: undefined },
    max: { type: Number, default: undefined },
    step: { type: Number, default: 1 },
    size: { type: String as PropType<TxSize>, default: undefined },
    validation: { type: String as PropType<TxValidationState>, default: undefined },
    disabled: { type: Boolean, default: false },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const fieldCtx = useTxFieldContext()
    const inner = ref(props.defaultValue)
    const commit = (next: number) => {
      inner.value = next
      emit('update:modelValue', next)
      emit('change', next)
    }
    return () => {
      const val = props.modelValue !== undefined ? props.modelValue : inner.value
      const api = connectNumberInput({
        id: props.id ?? fieldCtx?.value.controlId,
        value: val,
        min: props.min,
        max: props.max,
        step: props.step,
        size: props.size,
        validation: props.validation ?? fieldCtx?.value.validation,
        disabled: props.disabled,
        ariaLabel: props.ariaLabel,
        describedBy: fieldCtx?.value.describedBy,
      })
      return h('div', api.rootProps, [
        h('button', { ...api.decrementProps, onClick: () => commit(stepNumberValue(api.value, -1, props)) }, '−'),
        h('input', {
          ...api.controlProps,
          value: String(api.value),
          onInput: (e: Event) => {
            const parsed = Number((e.target as HTMLInputElement).value)
            if (!Number.isNaN(parsed))
              commit(stepNumberValue(parsed, 0, props))
          },
          onKeydown: (e: KeyboardEvent) => {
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
        h('button', { ...api.incrementProps, onClick: () => commit(stepNumberValue(api.value, 1, props)) }, '+'),
      ])
    }
  },
})

export const TxSegmentedControl = defineComponent({
  name: 'TxSegmentedControl',
  props: {
    id: { type: String, default: undefined },
    items: { type: Array as PropType<readonly SegmentedItemSpec[]>, required: true },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: undefined },
    size: { type: String as PropType<TxSize>, default: undefined },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const generatedId = createTxId('segmented', props.id)
    const inner = ref(props.defaultValue ?? props.items.find(i => !i.disabled)?.value ?? '')
    const select = (next: string) => {
      inner.value = next
      emit('update:modelValue', next)
      emit('change', next)
    }
    return () => {
      const val = props.modelValue !== undefined ? props.modelValue : inner.value
      const api = connectSegmentedControl({ id: props.id ?? generatedId, items: props.items, value: val, size: props.size, ariaLabel: props.ariaLabel })
      return h('div', {
        ...api.rootProps,
        onKeydown: (e: KeyboardEvent) => {
          const next = handleRadioGroupKeyDown(e.key, props.items, api.activeValue)
          if (next) {
            e.preventDefault()
            select(next)
          }
        },
      }, props.items.map(item =>
        h('button', {
          ...api.getItemProps(item),
          key: item.value,
          onClick: () => {
            if (!item.disabled)
              select(item.value)
          },
        }, item.label),
      ))
    }
  },
})

export const TxCombobox = defineComponent({
  name: 'TxCombobox',
  props: {
    id: { type: String, default: undefined },
    options: { type: Array as PropType<readonly ComboboxOptionSpec[]>, required: true },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: '' },
    placeholder: { type: String, default: undefined },
    disabled: { type: Boolean, default: false },
    surface: { type: String as PropType<TxSurface>, default: undefined },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('combobox', props.id)
    const open = ref(false)
    const query = ref('')
    const inner = ref(props.defaultValue)
    const highlightedIndex = ref(0)

    const choose = (opt: ComboboxOptionSpec) => {
      if (opt.disabled)
        return
      inner.value = opt.value
      query.value = opt.label
      open.value = false
      emit('update:modelValue', opt.value)
      emit('change', opt.value)
    }

    return () => {
      const value = props.modelValue !== undefined ? props.modelValue : inner.value
      const filtered = filterComboboxOptions(props.options, query.value)
      const api = connectCombobox(
        { id: props.id ?? generatedId, open: open.value, value, highlightedIndex: highlightedIndex.value, options: filtered, placeholder: props.placeholder, disabled: props.disabled, surface: props.surface, ariaLabel: props.ariaLabel },
        surfaceConfig.value,
      )
      return h('div', api.rootProps, [
        h('input', {
          ...api.inputProps,
          value: query.value,
          onFocus: () => {
            open.value = true
          },
          onInput: (e: Event) => {
            query.value = (e.target as HTMLInputElement).value
            open.value = true
            highlightedIndex.value = 0
          },
          onKeydown: (e: KeyboardEvent) => {
            const res = handleSelectKeyDown(e.key, { open: open.value, highlightedIndex: highlightedIndex.value }, filtered)
            if (res.handled) {
              e.preventDefault()
              open.value = res.open
              highlightedIndex.value = res.highlightedIndex
              if (res.selectedValue) {
                const match = filtered.find(o => o.value === res.selectedValue)
                if (match)
                  choose(match)
              }
            }
          },
        }),
        h('div', api.listboxProps, filtered.map((opt, idx) =>
          h('div', { ...api.getOptionProps(opt, idx), key: opt.value, onClick: () => choose(opt) }, opt.label),
        )),
      ])
    }
  },
})

export const TxCalendar = defineComponent({
  name: 'TxCalendar',
  props: {
    year: { type: Number, default: 2026 },
    month: { type: Number, default: 12 },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: '' },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const year = ref(props.year)
    const month = ref(props.month)
    const inner = ref(props.defaultValue)
    const shiftMonth = (delta: number) => {
      const next = month.value + delta
      if (next < 1) {
        year.value -= 1
        month.value = 12
      }
      else if (next > 12) {
        year.value += 1
        month.value = 1
      }
      else {
        month.value = next
      }
    }
    return () => {
      const val = props.modelValue !== undefined ? props.modelValue : inner.value
      const api = connectCalendar({ year: year.value, month: month.value, value: val })
      return h('div', api.rootProps, [
        h('div', { 'data-tx-part': 'header' }, [
          h('button', { 'type': 'button', 'data-tx-part': 'prev', 'aria-label': 'Previous month', 'onClick': () => shiftMonth(-1) }, '‹'),
          h('span', { 'data-tx-part': 'title' }, api.label),
          h('button', { 'type': 'button', 'data-tx-part': 'next', 'aria-label': 'Next month', 'onClick': () => shiftMonth(1) }, '›'),
        ]),
        h('div', api.gridProps, api.cells.map(cell =>
          h('button', {
            ...api.getDayProps(cell),
            key: cell.iso,
            onClick: () => {
              inner.value = cell.iso
              emit('update:modelValue', cell.iso)
              emit('change', cell.iso)
            },
          }, String(cell.day)),
        )),
      ])
    }
  },
})

export const TxDatePicker = defineComponent({
  name: 'TxDatePicker',
  props: {
    id: { type: String, default: undefined },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: '' },
    open: { type: Boolean, default: undefined },
    placeholder: { type: String, default: undefined },
    surface: { type: String as PropType<TxSurface>, default: undefined },
    disabled: { type: Boolean, default: false },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('datepicker', props.id)
    const innerOpen = ref(false)
    const innerValue = ref(props.defaultValue)
    return () => {
      const isOpen = props.open !== undefined ? props.open : innerOpen.value
      const val = props.modelValue !== undefined ? props.modelValue : innerValue.value
      const api = connectDatePicker(
        { id: props.id ?? generatedId, open: isOpen, value: val, placeholder: props.placeholder, surface: props.surface, disabled: props.disabled },
        surfaceConfig.value,
      )
      return h('div', {
        ...api.rootProps,
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Escape' && isOpen) {
            e.preventDefault()
            innerOpen.value = false
          }
        },
      }, [
        h('button', {
          ...api.triggerProps,
          onClick: () => {
            innerOpen.value = !isOpen
          },
        }, api.displayValue),
        h('div', api.contentProps, [
          h(TxCalendar, {
            modelValue: val,
            onChange: (iso: string) => {
              innerValue.value = iso
              innerOpen.value = false
              emit('update:modelValue', iso)
              emit('change', iso)
            },
          }),
        ]),
      ])
    }
  },
})

export const TxColorSwatch = defineComponent({
  name: 'TxColorSwatch',
  props: {
    tone: { type: String as PropType<TxTone>, default: undefined },
    selected: { type: Boolean, default: false },
    size: { type: String as PropType<TxSize>, default: undefined },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['click'],
  setup(props, { emit }) {
    return () => h('button', { ...connectColorSwatch(props).rootProps, onClick: () => emit('click') })
  },
})

export const TxFileDropzone = defineComponent({
  name: 'TxFileDropzone',
  props: {
    accept: { type: String, default: undefined },
    multiple: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['files'],
  setup(props, { emit, slots }) {
    const dragging = ref(false)
    const inputRef = ref<HTMLInputElement | null>(null)
    return () => {
      const api = connectFileDropzone({ dragging: dragging.value, disabled: props.disabled, accept: props.accept, multiple: props.multiple, ariaLabel: props.ariaLabel })
      return h('div', {
        ...api.rootProps,
        onClick: () => {
          if (!props.disabled)
            inputRef.value?.click()
        },
        onDragover: (e: DragEvent) => {
          e.preventDefault()
          if (!props.disabled)
            dragging.value = true
        },
        onDragleave: () => {
          dragging.value = false
        },
        onDrop: (e: DragEvent) => {
          e.preventDefault()
          dragging.value = false
          if (!props.disabled && e.dataTransfer?.files)
            emit('files', Array.from(e.dataTransfer.files))
        },
      }, [
        h('input', {
          ...api.inputProps,
          ref: (el: unknown) => {
            inputRef.value = (el as HTMLInputElement | null) ?? null
          },
          onChange: (e: Event) => {
            const files = (e.target as HTMLInputElement).files
            if (files)
              emit('files', Array.from(files))
          },
        }),
        h('span', { 'data-tx-part': 'prompt' }, slots.default ? slots.default() : 'Drop files here or click to browse'),
      ])
    }
  },
})

export const TxStepper = defineComponent({
  name: 'TxStepper',
  props: {
    steps: { type: Array as PropType<readonly StepSpec[]>, required: true },
    activeStep: { type: Number, default: 0 },
    orientation: { type: String as PropType<'horizontal' | 'vertical'>, default: 'horizontal' },
  },
  setup(props) {
    return () => {
      const api = connectStepper(props)
      return h('ol', api.rootProps, props.steps.map((step, idx) =>
        h('li', { ...api.getStepProps(idx), key: step.id }, [
          h('span', { 'data-tx-part': 'index' }, String(idx + 1)),
          h('span', { 'data-tx-part': 'label' }, step.label),
        ]),
      ))
    }
  },
})

// ---------------------------------------------------------------------------
// Overlays & Layout
// ---------------------------------------------------------------------------
export const TxCommandPalette = defineComponent({
  name: 'TxCommandPalette',
  props: {
    id: { type: String, default: undefined },
    open: { type: Boolean, default: false },
    items: { type: Array as PropType<readonly CommandItemSpec[]>, required: true },
    placeholder: { type: String, default: undefined },
    surface: { type: String as PropType<TxSurface>, default: undefined },
  },
  emits: ['select', 'close', 'update:open'],
  setup(props, { emit }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('cmd', props.id)
    const query = ref('')
    const highlightedIndex = ref(0)
    const panelRef = ref<HTMLElement | null>(null)
    let previouslyFocused: HTMLElement | null = null

    const close = () => {
      emit('update:open', false)
      emit('close')
    }

    watch(() => props.open, (isOpen, wasOpen) => {
      if (isOpen && !wasOpen) {
        const active = getDeepActiveElement(globalThis.document)
        previouslyFocused = active instanceof globalThis.HTMLElement ? active : null
        void nextTick(() => focusDialogContainer(panelRef.value))
      }
      else if (!isOpen && wasOpen) {
        const prev = previouslyFocused
        previouslyFocused = null
        if (prev && prev.isConnected)
          void nextTick(() => prev.focus())
      }
    }, { immediate: true })

    return () => {
      const filtered = filterCommandItems(props.items, query.value)
      const api = connectCommandPalette(
        { id: props.id ?? generatedId, open: props.open, highlightedIndex: highlightedIndex.value, items: filtered, placeholder: props.placeholder, surface: props.surface },
        surfaceConfig.value,
      )
      return h('div', api.rootProps, props.open
        ? [
            h('div', {
              ...api.backdropProps,
              onClick: (e: MouseEvent) => {
                if (e.target === e.currentTarget)
                  close()
              },
              onKeydown: (e: KeyboardEvent) => {
                if (handleDialogKeyDown(e.key, props.open).shouldClose) {
                  e.preventDefault()
                  close()
                  return
                }
                const domRoot = (panelRef.value?.getRootNode?.() ?? globalThis.document) as Document | ShadowRoot | null
                trapDialogTabKey(e, panelRef.value, getDeepActiveElement(domRoot))
              },
            }, [
              h('div', {
                ...api.panelProps,
                ref: (el: unknown) => {
                  panelRef.value = (el as HTMLElement | null) ?? null
                },
              }, [
                h('input', {
                  ...api.inputProps,
                  value: query.value,
                  onInput: (e: Event) => {
                    query.value = (e.target as HTMLInputElement).value
                    highlightedIndex.value = 0
                  },
                  onKeydown: (e: KeyboardEvent) => {
                    const res = handleMenuKeyDown(e.key, filtered, highlightedIndex.value)
                    if (res.handled) {
                      e.preventDefault()
                      highlightedIndex.value = res.nextIndex
                      if (res.selectedId)
                        emit('select', res.selectedId)
                      if (res.shouldClose)
                        close()
                    }
                  },
                }),
                h('div', api.listProps, filtered.map((item, idx) =>
                  h('div', {
                    ...api.getItemProps(item, idx),
                    key: item.id,
                    onClick: () => {
                      if (!item.disabled) {
                        emit('select', item.id)
                        close()
                      }
                    },
                  }, item.label),
                )),
              ]),
            ]),
          ]
        : [])
    }
  },
})

export const TxMenu = defineComponent({
  name: 'TxMenu',
  props: {
    id: { type: String, default: undefined },
    items: { type: Array as PropType<readonly MenuItemSpec[]>, required: true },
    open: { type: Boolean, default: undefined },
    triggerLabel: { type: String, default: 'Menu' },
    surface: { type: String as PropType<TxSurface>, default: undefined },
    disabled: { type: Boolean, default: false },
  },
  emits: ['select', 'update:open'],
  setup(props, { emit }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('menu', props.id)
    const innerOpen = ref(false)
    const highlightedIndex = ref(0)
    return () => {
      const isOpen = props.open !== undefined ? props.open : innerOpen.value
      const api = connectMenu({ id: props.id ?? generatedId, open: isOpen, highlightedIndex: highlightedIndex.value, surface: props.surface, disabled: props.disabled }, surfaceConfig.value)
      return h('div', {
        ...api.rootProps,
        onKeydown: (e: KeyboardEvent) => {
          if (!isOpen)
            return
          const res = handleMenuKeyDown(e.key, props.items, highlightedIndex.value)
          if (res.handled) {
            e.preventDefault()
            highlightedIndex.value = res.nextIndex
            if (res.selectedId)
              emit('select', res.selectedId)
            if (res.shouldClose) {
              innerOpen.value = false
              emit('update:open', false)
            }
          }
        },
      }, [
        h('button', {
          ...api.triggerProps,
          onClick: () => {
            innerOpen.value = !isOpen
            emit('update:open', innerOpen.value)
          },
        }, props.triggerLabel),
        h('div', api.contentProps, props.items.map((item, idx) =>
          h('button', {
            ...api.getItemProps(item, idx),
            key: item.id,
            onClick: () => {
              if (!item.disabled) {
                emit('select', item.id)
                innerOpen.value = false
                emit('update:open', false)
              }
            },
          }, item.label),
        )),
      ])
    }
  },
})

export const TxContextMenu = defineComponent({
  name: 'TxContextMenu',
  props: {
    id: { type: String, default: undefined },
    items: { type: Array as PropType<readonly MenuItemSpec[]>, required: true },
    open: { type: Boolean, default: undefined },
    surface: { type: String as PropType<TxSurface>, default: undefined },
  },
  emits: ['select'],
  setup(props, { emit, slots }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('ctxmenu', props.id)
    const innerOpen = ref(false)
    const highlightedIndex = ref(0)
    return () => {
      const isOpen = props.open !== undefined ? props.open : innerOpen.value
      const api = connectContextMenu({ id: props.id ?? generatedId, open: isOpen, highlightedIndex: highlightedIndex.value, surface: props.surface }, surfaceConfig.value)
      return h('div', {
        ...api.rootProps,
        onContextmenu: (e: MouseEvent) => {
          e.preventDefault()
          innerOpen.value = true
        },
        onKeydown: (e: KeyboardEvent) => {
          if (!isOpen)
            return
          const res = handleMenuKeyDown(e.key, props.items, highlightedIndex.value)
          if (res.handled) {
            e.preventDefault()
            highlightedIndex.value = res.nextIndex
            if (res.selectedId)
              emit('select', res.selectedId)
            if (res.shouldClose)
              innerOpen.value = false
          }
        },
      }, [
        h('div', api.triggerProps, slots.default?.()),
        h('div', api.contentProps, props.items.map((item, idx) =>
          h('button', {
            ...api.getItemProps(item, idx),
            key: item.id,
            onClick: () => {
              if (!item.disabled) {
                emit('select', item.id)
                innerOpen.value = false
              }
            },
          }, item.label),
        )),
      ])
    }
  },
})

export const TxHoverCard = defineComponent({
  name: 'TxHoverCard',
  props: {
    id: { type: String, default: undefined },
    open: { type: Boolean, default: undefined },
    surface: { type: String as PropType<TxSurface>, default: undefined },
  },
  setup(props, { slots }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('hovercard', props.id)
    const innerOpen = ref(false)
    return () => {
      const isOpen = props.open !== undefined ? props.open : innerOpen.value
      const api = connectHoverCard({ id: props.id ?? generatedId, open: isOpen, surface: props.surface }, surfaceConfig.value)
      return h('span', {
        ...api.rootProps,
        onMouseenter: () => {
          innerOpen.value = true
        },
        onMouseleave: () => {
          innerOpen.value = false
        },
      }, [
        h('span', api.triggerProps, slots.default?.()),
        h('div', api.contentProps, slots.content?.()),
      ])
    }
  },
})

export const TxToast = defineComponent({
  name: 'TxToast',
  props: {
    open: { type: Boolean, default: true },
    tone: { type: String as PropType<TxTone>, default: undefined },
    title: { type: String, default: undefined },
    description: { type: String, default: undefined },
    surface: { type: String as PropType<TxSurface>, default: undefined },
    dismissible: { type: Boolean, default: false },
  },
  emits: ['dismiss'],
  setup(props, { emit, slots }) {
    const surfaceConfig = useTxSurface()
    return () => {
      const api = connectToast({ open: props.open, tone: props.tone, surface: props.surface }, surfaceConfig.value)
      return h('div', api.rootProps, [
        h('div', [
          props.title ? h('strong', api.titleProps, props.title) : null,
          props.description ? h('p', api.descriptionProps, props.description) : null,
          slots.default?.(),
        ]),
        props.dismissible ? h('button', { ...api.closeProps, onClick: () => emit('dismiss') }, '×') : null,
      ])
    }
  },
})

export const TxCollapsible = defineComponent({
  name: 'TxCollapsible',
  props: {
    id: { type: String, default: undefined },
    open: { type: Boolean, default: undefined },
    defaultOpen: { type: Boolean, default: false },
    triggerLabel: { type: String, default: 'Toggle' },
    disabled: { type: Boolean, default: false },
  },
  emits: ['update:open'],
  setup(props, { emit, slots }) {
    const generatedId = createTxId('collapsible', props.id)
    const inner = ref(props.defaultOpen)
    return () => {
      const isOpen = props.open !== undefined ? props.open : inner.value
      const api = connectCollapsible({ id: props.id ?? generatedId, open: isOpen, disabled: props.disabled })
      return h('div', api.rootProps, [
        h('button', {
          ...api.triggerProps,
          onClick: () => {
            if (props.disabled)
              return
            inner.value = !isOpen
            emit('update:open', inner.value)
          },
        }, props.triggerLabel),
        h('div', api.contentProps, slots.default?.()),
      ])
    }
  },
})

export const TxScrollArea = defineComponent({
  name: 'TxScrollArea',
  props: { orientation: { type: String as PropType<'vertical' | 'horizontal' | 'both'>, default: 'vertical' } },
  setup(props, { slots }) {
    return () => {
      const api = connectScrollArea(props)
      return h('div', api.rootProps, [h('div', api.viewportProps, slots.default?.())])
    }
  },
})

export const TxSplitter = defineComponent({
  name: 'TxSplitter',
  props: {
    ratio: { type: Number, default: undefined },
    defaultRatio: { type: Number, default: 50 },
    min: { type: Number, default: 15 },
    max: { type: Number, default: 85 },
    orientation: { type: String as PropType<'horizontal' | 'vertical'>, default: 'horizontal' },
  },
  emits: ['update:ratio'],
  setup(props, { emit, slots }) {
    const inner = ref(props.defaultRatio)
    return () => {
      const val = props.ratio !== undefined ? props.ratio : inner.value
      const api = connectSplitter({ ratio: val, min: props.min, max: props.max, orientation: props.orientation })
      return h('div', api.rootProps, [
        h('div', { ...api.paneAProps, style: { flexBasis: `${api.ratio}%` } }, slots.a?.()),
        h('div', {
          ...api.handleProps,
          onKeydown: (e: KeyboardEvent) => {
            const res = handleSplitterKeyDown(e.key, { ratio: api.ratio, orientation: props.orientation, min: props.min, max: props.max })
            if (res.handled) {
              e.preventDefault()
              inner.value = res.nextRatio
              emit('update:ratio', res.nextRatio)
            }
          },
        }),
        h('div', { ...api.paneBProps, style: { flex: 1 } }, slots.b?.()),
      ])
    }
  },
})
