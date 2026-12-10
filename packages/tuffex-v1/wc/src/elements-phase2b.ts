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
import {
  applyDomAttrs,
  resolveFieldContext,
  resolveSurfaceContext,
  TxElement,
} from './base.js'

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw)
    return fallback
  try {
    return JSON.parse(raw) as T
  }
  catch {
    return fallback
  }
}

function attachInternals(el: HTMLElement): ElementInternals | null {
  try {
    if (typeof el.attachInternals === 'function')
      return el.attachInternals()
  }
  catch {
    // Graceful fallback
  }
  return null
}

// ---------------------------------------------------------------------------
// Data & Display Elements
// ---------------------------------------------------------------------------
export class TxDataTableElement extends TxElement {
  static observedAttributes = ['id', 'columns', 'rows', 'sticky-header', 'dense', 'caption', 'empty-text']
  private readonly generatedId = createTxId('datatable')
  private sort: DataTableSortState | null = null

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const columns = parseJson<DataTableColumnSpec[]>(this.getAttribute('columns'), [])
    const rows = parseJson<Record<string, unknown>[]>(this.getAttribute('rows'), [])
    const api = connectDataTable({
      id: this.getStrAttr('id') ?? this.generatedId,
      columns,
      sort: this.sort,
      stickyHeader: this.getBoolAttr('sticky-header'),
      dense: this.getBoolAttr('dense'),
      caption: this.getStrAttr('caption'),
    })
    const sorted = sortDataTableRows(rows, this.sort)
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const table = doc.createElement('table')
    applyDomAttrs(table, api.tableProps)
    const thead = doc.createElement('thead')
    thead.setAttribute('data-tx-part', 'header')
    const headRow = doc.createElement('tr')
    for (const col of columns) {
      const th = doc.createElement('th')
      applyDomAttrs(th, api.getHeadCellProps(col))
      th.textContent = col.label
      if (col.sortable) {
        th.addEventListener('click', () => {
          this.sort = toggleDataTableSort(this.sort, col.key)
          this.render()
          this.dispatchEvent(new CustomEvent('tx-sort', { detail: this.sort, bubbles: true, composed: true }))
        })
      }
      headRow.append(th)
    }
    thead.append(headRow)
    const tbody = doc.createElement('tbody')
    if (sorted.length > 0) {
      for (const row of sorted) {
        const tr = doc.createElement('tr')
        applyDomAttrs(tr, api.getRowProps(false))
        for (const col of columns) {
          const td = doc.createElement('td')
          td.setAttribute('data-tx-part', 'cell')
          td.textContent = String(row[col.key] ?? '')
          tr.append(td)
        }
        tbody.append(tr)
      }
    }
    else {
      const tr = doc.createElement('tr')
      const td = doc.createElement('td')
      td.setAttribute('data-tx-part', 'empty')
      td.colSpan = Math.max(1, columns.length)
      td.textContent = this.getStrAttr('empty-text') ?? 'No data'
      tr.append(td)
      tbody.append(tr)
    }
    table.append(thead, tbody)
    root.append(table)
    this.container.replaceChildren(root)
  }
}

export class TxTableElement extends TxElement {
  static observedAttributes = ['striped', 'dense', 'caption']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectTable({ striped: this.getBoolAttr('striped'), dense: this.getBoolAttr('dense'), caption: this.getStrAttr('caption') })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const table = doc.createElement('table')
    applyDomAttrs(table, api.tableProps)
    table.append(doc.createElement('slot'))
    root.append(table)
    this.container.replaceChildren(root)
  }
}

export class TxPaginationElement extends TxElement {
  static observedAttributes = ['page', 'total-pages', 'aria-label']
  private currentPage = 1
  private hasUserChanged = false

  override connectedCallback(): void {
    if (!this.hasUserChanged)
      this.currentPage = Number(this.getAttribute('page') ?? '1')
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const totalPages = Number(this.getAttribute('total-pages') ?? '1')
    const api = connectPagination({ page: this.currentPage, totalPages, ariaLabel: this.getStrAttr('aria-label') })
    const go = (next: number) => {
      this.hasUserChanged = true
      this.currentPage = clampPage(next, api.totalPages)
      this.render()
      this.dispatchEvent(new CustomEvent('tx-change', { detail: { page: this.currentPage }, bubbles: true, composed: true }))
    }
    const nav = doc.createElement('nav')
    applyDomAttrs(nav, api.rootProps)
    const prev = doc.createElement('button')
    applyDomAttrs(prev, api.prevProps)
    prev.textContent = '‹'
    prev.addEventListener('click', () => go(api.page - 1))
    nav.append(prev)
    for (const num of api.pages) {
      const btn = doc.createElement('button')
      applyDomAttrs(btn, api.getPageProps(num))
      btn.textContent = String(num)
      btn.addEventListener('click', () => go(num))
      nav.append(btn)
    }
    const next = doc.createElement('button')
    applyDomAttrs(next, api.nextProps)
    next.textContent = '›'
    next.addEventListener('click', () => go(api.page + 1))
    nav.append(next)
    this.container.replaceChildren(nav)
  }
}

export class TxTreeElement extends TxElement {
  static observedAttributes = ['id', 'nodes', 'selected-id', 'aria-label']
  private readonly generatedId = createTxId('tree')
  private expandedIds = new Set<string>()
  private selectedId = ''
  private focusedId = ''

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const nodes = parseJson<TreeNodeSpec[]>(this.getAttribute('nodes'), [])
    const visible = flattenVisibleTree(nodes, this.expandedIds)
    const api = connectTree({ id: this.getStrAttr('id') ?? this.generatedId, selectedId: this.selectedId || this.getStrAttr('selected-id'), ariaLabel: this.getStrAttr('aria-label') })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const itemMap = new Map<string, HTMLDivElement>()

    root.addEventListener('keydown', (e: KeyboardEvent) => {
      const res = handleTreeKeyDown(e.key, visible, this.focusedId || visible[0]?.node.id || '')
      if (res.action === 'none' || !res.targetId)
        return
      e.preventDefault()
      if (res.action === 'focus') {
        this.focusedId = res.targetId
        itemMap.get(res.targetId)?.focus()
      }
      else if (res.action === 'expand') {
        this.expandedIds.add(res.targetId)
        this.render()
      }
      else if (res.action === 'collapse') {
        this.expandedIds.delete(res.targetId)
        this.render()
      }
    })

    visible.forEach((entry, idx) => {
      const row = doc.createElement('div')
      applyDomAttrs(row, api.getItemProps(entry, (this.focusedId || visible[0]?.node.id) === entry.node.id || (idx === 0 && !this.focusedId)))
      row.style.paddingInlineStart = `${(entry.depth - 1) * 16 + 8}px`
      if (entry.hasChildren) {
        const toggle = doc.createElement('span')
        toggle.setAttribute('data-tx-part', 'toggle')
        toggle.setAttribute('aria-hidden', 'true')
        toggle.textContent = entry.expanded ? '▾' : '▸'
        row.append(toggle)
      }
      const lbl = doc.createElement('span')
      lbl.setAttribute('data-tx-part', 'label')
      lbl.textContent = entry.node.label
      row.append(lbl)
      row.addEventListener('click', () => {
        if (entry.node.disabled)
          return
        this.focusedId = entry.node.id
        this.selectedId = entry.node.id
        if (entry.hasChildren) {
          if (this.expandedIds.has(entry.node.id))
            this.expandedIds.delete(entry.node.id)
          else
            this.expandedIds.add(entry.node.id)
        }
        this.render()
        this.dispatchEvent(new CustomEvent('tx-select', { detail: { id: entry.node.id }, bubbles: true, composed: true }))
      })
      itemMap.set(entry.node.id, row)
      root.append(row)
    })
    this.container.replaceChildren(root)
  }
}

export class TxTimelineElement extends TxElement {
  static observedAttributes = ['items']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const items = parseJson<TimelineItemSpec[]>(this.getAttribute('items'), [])
    const api = connectTimeline()
    const ol = doc.createElement('ol')
    applyDomAttrs(ol, api.rootProps)
    for (const item of items) {
      const li = doc.createElement('li')
      applyDomAttrs(li, api.getItemProps(item))
      const dot = doc.createElement('span')
      dot.setAttribute('data-tx-part', 'dot')
      dot.setAttribute('aria-hidden', 'true')
      const body = doc.createElement('div')
      body.setAttribute('data-tx-part', 'body')
      const title = doc.createElement('strong')
      title.setAttribute('data-tx-part', 'title')
      title.textContent = item.title
      body.append(title)
      if (item.description) {
        const p = doc.createElement('p')
        p.textContent = item.description
        body.append(p)
      }
      li.append(dot, body)
      ol.append(li)
    }
    this.container.replaceChildren(ol)
  }
}

export class TxStatCardElement extends TxElement {
  static observedAttributes = ['label', 'value', 'delta', 'tone', 'surface']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectStatCard({ tone: this.getStrAttr<TxTone>('tone'), surface: this.getStrAttr<TxSurface>('surface') }, resolveSurfaceContext(this))
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const lbl = doc.createElement('span')
    applyDomAttrs(lbl, api.labelProps)
    lbl.textContent = this.getStrAttr('label') ?? ''
    const val = doc.createElement('strong')
    applyDomAttrs(val, api.valueProps)
    val.textContent = this.getStrAttr('value') ?? ''
    root.append(lbl, val)
    const delta = this.getStrAttr('delta')
    if (delta) {
      const d = doc.createElement('span')
      applyDomAttrs(d, api.deltaProps)
      d.textContent = delta
      root.append(d)
    }
    this.container.replaceChildren(root)
  }
}

export class TxStatusBadgeElement extends TxElement {
  static observedAttributes = ['status', 'size', 'label']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const status = this.getStrAttr<TxLiveStatus>('status') ?? 'online'
    const api = connectStatusBadge({ status, size: this.getStrAttr<Extract<TxSize, 'xs' | 'sm' | 'md'>>('size') })
    const root = doc.createElement('span')
    applyDomAttrs(root, api.rootProps)
    const dot = doc.createElement('span')
    applyDomAttrs(dot, api.dotProps)
    const lbl = doc.createElement('span')
    lbl.setAttribute('data-tx-part', 'label')
    const explicitLabel = this.getStrAttr('label')
    if (explicitLabel)
      lbl.textContent = explicitLabel
    else
      lbl.append(doc.createElement('slot'))
    root.append(dot, lbl)
    this.container.replaceChildren(root)
  }
}

export class TxKbdElement extends TxElement {
  static observedAttributes = ['size']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const el = doc.createElement('kbd')
    applyDomAttrs(el, connectKbd({ size: this.getStrAttr<Extract<TxSize, 'xs' | 'sm' | 'md'>>('size') }).rootProps)
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export class TxCodeElement extends TxElement {
  static observedAttributes = ['block']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const el = doc.createElement('code')
    applyDomAttrs(el, connectCode({ block: this.getBoolAttr('block') }).rootProps)
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export class TxLinkElement extends TxElement {
  static observedAttributes = ['href', 'tone', 'external', 'underline']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const el = doc.createElement('a')
    applyDomAttrs(el, connectLink({ href: this.getStrAttr('href'), tone: this.getStrAttr<TxTone>('tone'), external: this.getBoolAttr('external'), underline: this.getBoolAttr('underline') }).rootProps)
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

// ---------------------------------------------------------------------------
// Controls Elements
// ---------------------------------------------------------------------------
export class TxIconButtonElement extends TxElement {
  static observedAttributes = ['aria-label', 'variant', 'tone', 'size', 'disabled', 'loading']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const btn = doc.createElement('button')
    applyDomAttrs(btn, connectIconButton({
      ariaLabel: this.getStrAttr('aria-label') ?? 'Action',
      variant: this.getStrAttr<TxVariant>('variant'),
      tone: this.getStrAttr<TxTone>('tone'),
      size: this.getStrAttr<TxSize>('size'),
      disabled: this.getBoolAttr('disabled'),
      loading: this.getBoolAttr('loading'),
    }).rootProps)
    btn.append(doc.createElement('slot'))
    this.container.replaceChildren(btn)
  }
}

export class TxSearchInputElement extends TxElement {
  static formAssociated = true
  static observedAttributes = ['id', 'value', 'placeholder', 'size', 'disabled', 'aria-label']
  private readonly internals = attachInternals(this)
  private currentValue = ''
  private hasUserEdited = false

  get value(): string {
    return this.currentValue
  }

  set value(next: string) {
    this.hasUserEdited = true
    this.currentValue = String(next ?? '')
    if (this.isConnected)
      this.render()
  }

  formResetCallback(): void {
    this.hasUserEdited = false
    this.currentValue = this.getAttribute('value') ?? ''
    if (this.isConnected)
      this.render()
  }

  override connectedCallback(): void {
    if (!this.hasUserEdited)
      this.currentValue = this.getAttribute('value') ?? ''
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const fieldCtx = resolveFieldContext(this)
    const api = connectSearchInput({
      id: this.getStrAttr('id') ?? fieldCtx?.controlId,
      value: this.currentValue,
      placeholder: this.getStrAttr('placeholder'),
      size: this.getStrAttr<TxSize>('size'),
      disabled: this.getBoolAttr('disabled'),
      ariaLabel: this.getStrAttr('aria-label') ?? fieldCtx?.label,
      describedBy: fieldCtx?.describedBy,
    })
    this.internals?.setFormValue?.(this.currentValue)
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const input = doc.createElement('input')
    applyDomAttrs(input, api.controlProps)
    input.value = this.currentValue
    input.addEventListener('input', () => {
      this.hasUserEdited = true
      this.currentValue = input.value
      this.internals?.setFormValue?.(this.currentValue)
      this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: this.currentValue }, bubbles: true, composed: true }))
    })
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.currentValue) {
        e.preventDefault()
        this.currentValue = ''
        this.render()
        this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: '' }, bubbles: true, composed: true }))
      }
    })
    root.append(input)
    if (api.hasValue) {
      const clear = doc.createElement('button')
      applyDomAttrs(clear, api.clearProps)
      clear.textContent = '×'
      clear.addEventListener('click', () => {
        this.currentValue = ''
        this.render()
        this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: '' }, bubbles: true, composed: true }))
      })
      root.append(clear)
    }
    this.container.replaceChildren(root)
  }
}

export class TxNumberInputElement extends TxElement {
  static formAssociated = true
  static observedAttributes = ['id', 'value', 'min', 'max', 'step', 'size', 'validation', 'disabled', 'aria-label']
  private readonly internals = attachInternals(this)
  private currentValue = 0
  private hasUserEdited = false

  get value(): number {
    return this.currentValue
  }

  set value(next: number) {
    this.hasUserEdited = true
    this.currentValue = Number(next)
    if (this.isConnected)
      this.render()
  }

  formResetCallback(): void {
    this.hasUserEdited = false
    this.currentValue = Number(this.getAttribute('value') ?? this.getAttribute('min') ?? '0')
    if (this.isConnected)
      this.render()
  }

  override connectedCallback(): void {
    if (!this.hasUserEdited)
      this.currentValue = Number(this.getAttribute('value') ?? this.getAttribute('min') ?? '0')
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const fieldCtx = resolveFieldContext(this)
    const min = this.hasAttribute('min') ? Number(this.getAttribute('min')) : undefined
    const max = this.hasAttribute('max') ? Number(this.getAttribute('max')) : undefined
    const step = this.hasAttribute('step') ? Number(this.getAttribute('step')) : 1
    const api = connectNumberInput({
      id: this.getStrAttr('id') ?? fieldCtx?.controlId,
      value: this.currentValue,
      min,
      max,
      step,
      size: this.getStrAttr<TxSize>('size'),
      validation: this.getStrAttr<TxValidationState>('validation') ?? fieldCtx?.validation,
      disabled: this.getBoolAttr('disabled'),
      ariaLabel: this.getStrAttr('aria-label') ?? fieldCtx?.label,
      describedBy: fieldCtx?.describedBy,
    })
    this.currentValue = api.value
    this.internals?.setFormValue?.(String(api.value))
    const commit = (next: number) => {
      this.hasUserEdited = true
      this.currentValue = next
      this.render()
      this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: next }, bubbles: true, composed: true }))
    }
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const dec = doc.createElement('button')
    applyDomAttrs(dec, api.decrementProps)
    dec.textContent = '−'
    dec.addEventListener('click', () => commit(stepNumberValue(api.value, -1, { min, max, step })))
    const input = doc.createElement('input')
    applyDomAttrs(input, api.controlProps)
    input.value = String(api.value)
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        commit(stepNumberValue(api.value, 1, { min, max, step }))
      }
      else if (e.key === 'ArrowDown') {
        e.preventDefault()
        commit(stepNumberValue(api.value, -1, { min, max, step }))
      }
    })
    const inc = doc.createElement('button')
    applyDomAttrs(inc, api.incrementProps)
    inc.textContent = '+'
    inc.addEventListener('click', () => commit(stepNumberValue(api.value, 1, { min, max, step })))
    root.append(dec, input, inc)
    this.container.replaceChildren(root)
  }
}

export class TxSegmentedControlElement extends TxElement {
  static observedAttributes = ['id', 'items', 'value', 'size', 'aria-label']
  private readonly generatedId = createTxId('segmented')
  private currentValue = ''

  override connectedCallback(): void {
    this.currentValue = this.getAttribute('value') ?? ''
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const items = parseJson<SegmentedItemSpec[]>(this.getAttribute('items'), [])
    const api = connectSegmentedControl({ id: this.getStrAttr('id') ?? this.generatedId, items, value: this.currentValue, size: this.getStrAttr<TxSize>('size'), ariaLabel: this.getStrAttr('aria-label') })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    root.addEventListener('keydown', (e: KeyboardEvent) => {
      const next = handleRadioGroupKeyDown(e.key, items, api.activeValue)
      if (next) {
        e.preventDefault()
        this.currentValue = next
        this.render()
        this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: next }, bubbles: true, composed: true }))
      }
    })
    for (const item of items) {
      const btn = doc.createElement('button')
      applyDomAttrs(btn, api.getItemProps(item))
      btn.textContent = item.label
      btn.addEventListener('click', () => {
        if (!item.disabled) {
          this.currentValue = item.value
          this.render()
          this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: item.value }, bubbles: true, composed: true }))
        }
      })
      root.append(btn)
    }
    this.container.replaceChildren(root)
  }
}

export class TxComboboxElement extends TxElement {
  static observedAttributes = ['id', 'options', 'value', 'placeholder', 'disabled', 'surface', 'aria-label', 'open']
  private readonly generatedId = createTxId('combobox')
  private isOpen = false
  private query = ''
  private currentValue = ''
  private highlightedIndex = 0

  override connectedCallback(): void {
    this.isOpen = this.getBoolAttr('open')
    this.currentValue = this.getAttribute('value') ?? ''
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const allOptions = parseJson<ComboboxOptionSpec[]>(this.getAttribute('options'), [])
    const filtered = filterComboboxOptions(allOptions, this.query)
    const api = connectCombobox(
      { id: this.getStrAttr('id') ?? this.generatedId, open: this.isOpen, value: this.currentValue, highlightedIndex: this.highlightedIndex, options: filtered, placeholder: this.getStrAttr('placeholder'), disabled: this.getBoolAttr('disabled'), surface: this.getStrAttr<TxSurface>('surface'), ariaLabel: this.getStrAttr('aria-label') },
      resolveSurfaceContext(this),
    )
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const input = doc.createElement('input')
    applyDomAttrs(input, api.inputProps)
    input.value = this.query
    input.addEventListener('input', () => {
      this.query = input.value
      this.isOpen = true
      this.highlightedIndex = 0
      this.render()
    })
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      const res = handleSelectKeyDown(e.key, { open: this.isOpen, highlightedIndex: this.highlightedIndex }, filtered)
      if (res.handled) {
        e.preventDefault()
        this.isOpen = res.open
        this.highlightedIndex = res.highlightedIndex
        if (res.selectedValue)
          this.currentValue = res.selectedValue
        this.render()
      }
    })
    const listbox = doc.createElement('div')
    applyDomAttrs(listbox, api.listboxProps)
    filtered.forEach((opt, idx) => {
      const el = doc.createElement('div')
      applyDomAttrs(el, api.getOptionProps(opt, idx))
      el.textContent = opt.label
      el.addEventListener('click', () => {
        if (!opt.disabled) {
          this.currentValue = opt.value
          this.query = opt.label
          this.isOpen = false
          this.render()
          this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: opt.value }, bubbles: true, composed: true }))
        }
      })
      listbox.append(el)
    })
    root.append(input, listbox)
    this.container.replaceChildren(root)
  }
}

export class TxCalendarElement extends TxElement {
  static observedAttributes = ['year', 'month', 'value']
  private year = 2026
  private month = 12
  private currentValue = ''

  override connectedCallback(): void {
    this.year = Number(this.getAttribute('year') ?? '2026')
    this.month = Number(this.getAttribute('month') ?? '12')
    this.currentValue = this.getAttribute('value') ?? ''
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectCalendar({ year: this.year, month: this.month, value: this.currentValue })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const grid = doc.createElement('div')
    applyDomAttrs(grid, api.gridProps)
    for (const cell of api.cells) {
      const btn = doc.createElement('button')
      applyDomAttrs(btn, api.getDayProps(cell))
      btn.textContent = String(cell.day)
      btn.addEventListener('click', () => {
        this.currentValue = cell.iso
        this.render()
        this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: cell.iso }, bubbles: true, composed: true }))
      })
      grid.append(btn)
    }
    root.append(grid)
    this.container.replaceChildren(root)
  }
}

export class TxDatePickerElement extends TxElement {
  static observedAttributes = ['id', 'open', 'value', 'placeholder', 'surface', 'disabled']
  private readonly generatedId = createTxId('datepicker')
  private isOpen = false
  private currentValue = ''

  override connectedCallback(): void {
    this.isOpen = this.getBoolAttr('open')
    this.currentValue = this.getAttribute('value') ?? ''
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectDatePicker(
      { id: this.getStrAttr('id') ?? this.generatedId, open: this.isOpen, value: this.currentValue, placeholder: this.getStrAttr('placeholder'), surface: this.getStrAttr<TxSurface>('surface'), disabled: this.getBoolAttr('disabled') },
      resolveSurfaceContext(this),
    )
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const trigger = doc.createElement('button')
    applyDomAttrs(trigger, api.triggerProps)
    trigger.textContent = api.displayValue
    trigger.addEventListener('click', () => {
      this.isOpen = !this.isOpen
      this.render()
    })
    const content = doc.createElement('div')
    applyDomAttrs(content, api.contentProps)
    root.append(trigger, content)
    this.container.replaceChildren(root)
  }
}

export class TxColorSwatchElement extends TxElement {
  static observedAttributes = ['tone', 'selected', 'size', 'aria-label']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const btn = doc.createElement('button')
    applyDomAttrs(btn, connectColorSwatch({ tone: this.getStrAttr<TxTone>('tone'), selected: this.getBoolAttr('selected'), size: this.getStrAttr<TxSize>('size'), ariaLabel: this.getStrAttr('aria-label') }).rootProps)
    this.container.replaceChildren(btn)
  }
}

export class TxFileDropzoneElement extends TxElement {
  static observedAttributes = ['accept', 'multiple', 'disabled', 'aria-label']
  private dragging = false

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectFileDropzone({ dragging: this.dragging, disabled: this.getBoolAttr('disabled'), accept: this.getStrAttr('accept'), multiple: this.getBoolAttr('multiple'), ariaLabel: this.getStrAttr('aria-label') })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const input = doc.createElement('input')
    applyDomAttrs(input, api.inputProps)
    const prompt = doc.createElement('span')
    prompt.setAttribute('data-tx-part', 'prompt')
    prompt.append(doc.createElement('slot'))
    root.append(input, prompt)
    this.container.replaceChildren(root)
  }
}

export class TxStepperElement extends TxElement {
  static observedAttributes = ['steps', 'active-step', 'orientation']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const steps = parseJson<StepSpec[]>(this.getAttribute('steps'), [])
    const api = connectStepper({ steps, activeStep: Number(this.getAttribute('active-step') ?? '0'), orientation: this.getStrAttr<'horizontal' | 'vertical'>('orientation') })
    const ol = doc.createElement('ol')
    applyDomAttrs(ol, api.rootProps)
    steps.forEach((step, idx) => {
      const li = doc.createElement('li')
      applyDomAttrs(li, api.getStepProps(idx))
      const num = doc.createElement('span')
      num.setAttribute('data-tx-part', 'index')
      num.textContent = String(idx + 1)
      const lbl = doc.createElement('span')
      lbl.setAttribute('data-tx-part', 'label')
      lbl.textContent = step.label
      li.append(num, lbl)
      ol.append(li)
    })
    this.container.replaceChildren(ol)
  }
}

// ---------------------------------------------------------------------------
// Overlays & Layout Elements
// ---------------------------------------------------------------------------
export class TxCommandPaletteElement extends TxElement {
  static observedAttributes = ['id', 'open', 'items', 'placeholder', 'surface']
  private readonly generatedId = createTxId('cmd')
  private query = ''
  private highlightedIndex = 0
  private previouslyFocused: HTMLElement | null = null
  private wasOpen = false

  private close(): void {
    this.removeAttribute('open')
    this.dispatchEvent(new CustomEvent('tx-close', { bubbles: true, composed: true }))
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const open = this.getBoolAttr('open')
    const allItems = parseJson<CommandItemSpec[]>(this.getAttribute('items'), [])
    const filtered = filterCommandItems(allItems, this.query)
    if (open && !this.wasOpen) {
      const active = getDeepActiveElement(doc)
      if (active instanceof globalThis.HTMLElement && active !== this)
        this.previouslyFocused = active
    }
    const api = connectCommandPalette(
      { id: this.getStrAttr('id') ?? this.generatedId, open, highlightedIndex: this.highlightedIndex, items: filtered, placeholder: this.getStrAttr('placeholder'), surface: this.getStrAttr<TxSurface>('surface') },
      resolveSurfaceContext(this),
    )
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    let panelEl: HTMLDivElement | null = null
    if (open) {
      const backdrop = doc.createElement('div')
      applyDomAttrs(backdrop, api.backdropProps)
      backdrop.addEventListener('keydown', (e: KeyboardEvent) => {
        if (handleDialogKeyDown(e.key, open).shouldClose) {
          e.preventDefault()
          this.close()
          return
        }
        trapDialogTabKey(e, panelEl, getDeepActiveElement(this.shadow) ?? getDeepActiveElement(doc), [this])
      })
      panelEl = doc.createElement('div')
      applyDomAttrs(panelEl, api.panelProps)
      const input = doc.createElement('input')
      applyDomAttrs(input, api.inputProps)
      input.value = this.query
      input.addEventListener('input', () => {
        this.query = input.value
        this.highlightedIndex = 0
        this.render()
      })
      input.addEventListener('keydown', (e: KeyboardEvent) => {
        const res = handleMenuKeyDown(e.key, filtered, this.highlightedIndex)
        if (res.handled) {
          e.preventDefault()
          this.highlightedIndex = res.nextIndex
          if (res.selectedId)
            this.dispatchEvent(new CustomEvent('tx-select', { detail: { id: res.selectedId }, bubbles: true, composed: true }))
          if (res.shouldClose)
            this.close()
          else
            this.render()
        }
      })
      const list = doc.createElement('div')
      applyDomAttrs(list, api.listProps)
      filtered.forEach((item, idx) => {
        const el = doc.createElement('div')
        applyDomAttrs(el, api.getItemProps(item, idx))
        el.textContent = item.label
        el.addEventListener('click', () => {
          if (!item.disabled) {
            this.dispatchEvent(new CustomEvent('tx-select', { detail: { id: item.id }, bubbles: true, composed: true }))
            this.close()
          }
        })
        list.append(el)
      })
      panelEl.append(input, list)
      backdrop.append(panelEl)
      root.append(backdrop)
    }
    this.container.replaceChildren(root)
    if (open && !this.wasOpen && panelEl) {
      this.wasOpen = true
      focusDialogContainer(panelEl, [this])
    }
    else if (!open && this.wasOpen) {
      this.wasOpen = false
      const prev = this.previouslyFocused
      this.previouslyFocused = null
      if (prev && prev.isConnected)
        prev.focus()
    }
  }
}

export class TxMenuElement extends TxElement {
  static observedAttributes = ['id', 'items', 'open', 'trigger-label', 'surface', 'disabled']
  private readonly generatedId = createTxId('menu')
  private isOpen = false
  private highlightedIndex = 0

  override connectedCallback(): void {
    this.isOpen = this.getBoolAttr('open')
    super.connectedCallback()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'open')
      this.isOpen = newValue !== null && newValue !== 'false'
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const items = parseJson<MenuItemSpec[]>(this.getAttribute('items'), [])
    const api = connectMenu(
      { id: this.getStrAttr('id') ?? this.generatedId, open: this.isOpen, highlightedIndex: this.highlightedIndex, surface: this.getStrAttr<TxSurface>('surface'), disabled: this.getBoolAttr('disabled') },
      resolveSurfaceContext(this),
    )
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    root.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!this.isOpen)
        return
      const res = handleMenuKeyDown(e.key, items, this.highlightedIndex)
      if (res.handled) {
        e.preventDefault()
        this.highlightedIndex = res.nextIndex
        if (res.selectedId)
          this.dispatchEvent(new CustomEvent('tx-select', { detail: { id: res.selectedId }, bubbles: true, composed: true }))
        if (res.shouldClose)
          this.isOpen = false
        this.render()
      }
    })
    const trigger = doc.createElement('button')
    applyDomAttrs(trigger, api.triggerProps)
    trigger.textContent = this.getStrAttr('trigger-label') ?? 'Menu'
    trigger.addEventListener('click', () => {
      this.isOpen = !this.isOpen
      this.render()
    })
    const content = doc.createElement('div')
    applyDomAttrs(content, api.contentProps)
    items.forEach((item, idx) => {
      const btn = doc.createElement('button')
      applyDomAttrs(btn, api.getItemProps(item, idx))
      btn.textContent = item.label
      btn.addEventListener('click', () => {
        if (!item.disabled) {
          this.isOpen = false
          this.render()
          this.dispatchEvent(new CustomEvent('tx-select', { detail: { id: item.id }, bubbles: true, composed: true }))
        }
      })
      content.append(btn)
    })
    root.append(trigger, content)
    this.container.replaceChildren(root)
  }
}

export class TxContextMenuElement extends TxElement {
  static observedAttributes = ['id', 'items', 'open', 'surface']
  private readonly generatedId = createTxId('ctxmenu')
  private isOpen = false
  private highlightedIndex = 0

  override connectedCallback(): void {
    this.isOpen = this.getBoolAttr('open')
    super.connectedCallback()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'open')
      this.isOpen = newValue !== null && newValue !== 'false'
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const items = parseJson<MenuItemSpec[]>(this.getAttribute('items'), [])
    const api = connectContextMenu({ id: this.getStrAttr('id') ?? this.generatedId, open: this.isOpen, highlightedIndex: this.highlightedIndex, surface: this.getStrAttr<TxSurface>('surface') }, resolveSurfaceContext(this))
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    root.addEventListener('contextmenu', (e: MouseEvent) => {
      e.preventDefault()
      this.isOpen = true
      this.render()
    })
    root.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!this.isOpen)
        return
      const res = handleMenuKeyDown(e.key, items, this.highlightedIndex)
      if (res.handled) {
        e.preventDefault()
        this.highlightedIndex = res.nextIndex
        if (res.selectedId)
          this.dispatchEvent(new CustomEvent('tx-select', { detail: { id: res.selectedId }, bubbles: true, composed: true }))
        if (res.shouldClose)
          this.isOpen = false
        this.render()
      }
    })
    const trigger = doc.createElement('div')
    applyDomAttrs(trigger, api.triggerProps)
    trigger.append(doc.createElement('slot'))
    const content = doc.createElement('div')
    applyDomAttrs(content, api.contentProps)
    items.forEach((item, idx) => {
      const btn = doc.createElement('button')
      applyDomAttrs(btn, api.getItemProps(item, idx))
      btn.textContent = item.label
      btn.addEventListener('click', () => {
        if (!item.disabled) {
          this.isOpen = false
          this.render()
          this.dispatchEvent(new CustomEvent('tx-select', { detail: { id: item.id }, bubbles: true, composed: true }))
        }
      })
      content.append(btn)
    })
    root.append(trigger, content)
    this.container.replaceChildren(root)
  }
}

export class TxHoverCardElement extends TxElement {
  static observedAttributes = ['id', 'open', 'surface']
  private readonly generatedId = createTxId('hovercard')
  private isOpen = false

  override connectedCallback(): void {
    this.isOpen = this.getBoolAttr('open')
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectHoverCard({ id: this.getStrAttr('id') ?? this.generatedId, open: this.isOpen, surface: this.getStrAttr<TxSurface>('surface') }, resolveSurfaceContext(this))
    const root = doc.createElement('span')
    applyDomAttrs(root, api.rootProps)
    const trigger = doc.createElement('span')
    applyDomAttrs(trigger, api.triggerProps)
    trigger.append(doc.createElement('slot'))
    const content = doc.createElement('div')
    applyDomAttrs(content, api.contentProps)
    const slot = doc.createElement('slot')
    slot.name = 'content'
    content.append(slot)
    root.append(trigger, content)
    this.container.replaceChildren(root)
  }
}

export class TxToastElement extends TxElement {
  static observedAttributes = ['open', 'tone', 'title', 'description', 'surface', 'dismissible']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const open = this.getAttribute('open') !== 'false'
    const api = connectToast({ open, tone: this.getStrAttr<TxTone>('tone'), surface: this.getStrAttr<TxSurface>('surface') }, resolveSurfaceContext(this))
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const body = doc.createElement('div')
    const title = this.getStrAttr('title')
    if (title) {
      const t = doc.createElement('strong')
      applyDomAttrs(t, api.titleProps)
      t.textContent = title
      body.append(t)
    }
    const desc = this.getStrAttr('description')
    if (desc) {
      const d = doc.createElement('p')
      applyDomAttrs(d, api.descriptionProps)
      d.textContent = desc
      body.append(d)
    }
    body.append(doc.createElement('slot'))
    root.append(body)
    if (this.getBoolAttr('dismissible')) {
      const btn = doc.createElement('button')
      applyDomAttrs(btn, api.closeProps)
      btn.textContent = '×'
      btn.addEventListener('click', () => this.dispatchEvent(new CustomEvent('tx-dismiss', { bubbles: true, composed: true })))
      root.append(btn)
    }
    this.container.replaceChildren(root)
  }
}

export class TxCollapsibleElement extends TxElement {
  static observedAttributes = ['id', 'open', 'trigger-label', 'disabled']
  private readonly generatedId = createTxId('collapsible')
  private isOpen = false

  override connectedCallback(): void {
    this.isOpen = this.getBoolAttr('open')
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectCollapsible({ id: this.getStrAttr('id') ?? this.generatedId, open: this.isOpen, disabled: this.getBoolAttr('disabled') })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const trigger = doc.createElement('button')
    applyDomAttrs(trigger, api.triggerProps)
    trigger.textContent = this.getStrAttr('trigger-label') ?? 'Toggle'
    trigger.addEventListener('click', () => {
      if (!this.getBoolAttr('disabled')) {
        this.isOpen = !this.isOpen
        this.render()
      }
    })
    const content = doc.createElement('div')
    applyDomAttrs(content, api.contentProps)
    content.append(doc.createElement('slot'))
    root.append(trigger, content)
    this.container.replaceChildren(root)
  }
}

export class TxScrollAreaElement extends TxElement {
  static observedAttributes = ['orientation']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectScrollArea({ orientation: this.getStrAttr<'vertical' | 'horizontal' | 'both'>('orientation') })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const vp = doc.createElement('div')
    applyDomAttrs(vp, api.viewportProps)
    vp.append(doc.createElement('slot'))
    root.append(vp)
    this.container.replaceChildren(root)
  }
}

export class TxSplitterElement extends TxElement {
  static observedAttributes = ['ratio', 'min', 'max', 'orientation']
  private ratio = 50

  override connectedCallback(): void {
    this.ratio = Number(this.getAttribute('ratio') ?? '50')
    super.connectedCallback()
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const orientation = this.getStrAttr<'horizontal' | 'vertical'>('orientation') ?? 'horizontal'
    const min = Number(this.getAttribute('min') ?? '15')
    const max = Number(this.getAttribute('max') ?? '85')
    const api = connectSplitter({ ratio: this.ratio, min, max, orientation })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const paneA = doc.createElement('div')
    applyDomAttrs(paneA, api.paneAProps)
    paneA.style.flexBasis = `${api.ratio}%`
    const slotA = doc.createElement('slot')
    slotA.name = 'a'
    paneA.append(slotA)
    const handle = doc.createElement('div')
    applyDomAttrs(handle, api.handleProps)
    handle.addEventListener('keydown', (e: KeyboardEvent) => {
      const res = handleSplitterKeyDown(e.key, { ratio: api.ratio, orientation, min, max })
      if (res.handled) {
        e.preventDefault()
        this.ratio = res.nextRatio
        this.render()
        this.dispatchEvent(new CustomEvent('tx-ratio-change', { detail: { ratio: res.nextRatio }, bubbles: true, composed: true }))
      }
    })
    const paneB = doc.createElement('div')
    applyDomAttrs(paneB, api.paneBProps)
    paneB.style.flex = '1'
    const slotB = doc.createElement('slot')
    slotB.name = 'b'
    paneB.append(slotB)
    root.append(paneA, handle, paneB)
    this.container.replaceChildren(root)
  }
}

export const TX_V1_PHASE2B_ELEMENTS: Readonly<Record<string, CustomElementConstructor>> = {
  'tx-data-table': TxDataTableElement,
  'tx-table': TxTableElement,
  'tx-pagination': TxPaginationElement,
  'tx-tree': TxTreeElement,
  'tx-timeline': TxTimelineElement,
  'tx-stat-card': TxStatCardElement,
  'tx-status-badge': TxStatusBadgeElement,
  'tx-kbd': TxKbdElement,
  'tx-code': TxCodeElement,
  'tx-link': TxLinkElement,
  'tx-icon-button': TxIconButtonElement,
  'tx-search-input': TxSearchInputElement,
  'tx-number-input': TxNumberInputElement,
  'tx-segmented-control': TxSegmentedControlElement,
  'tx-combobox': TxComboboxElement,
  'tx-calendar': TxCalendarElement,
  'tx-date-picker': TxDatePickerElement,
  'tx-color-swatch': TxColorSwatchElement,
  'tx-file-dropzone': TxFileDropzoneElement,
  'tx-stepper': TxStepperElement,
  'tx-command-palette': TxCommandPaletteElement,
  'tx-menu': TxMenuElement,
  'tx-context-menu': TxContextMenuElement,
  'tx-hover-card': TxHoverCardElement,
  'tx-toast': TxToastElement,
  'tx-collapsible': TxCollapsibleElement,
  'tx-scroll-area': TxScrollAreaElement,
  'tx-splitter': TxSplitterElement,
}
