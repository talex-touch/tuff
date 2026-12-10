import type {
  AccordionItemSpec,
  BreadcrumbItemSpec,
  RadioItemSpec,
  TxAvatarStatus,
  TxCheckboxState,
  TxDrawerPlacement,
  TxSize,
  TxSkeletonShape,
  TxSpace,
  TxSurface,
  TxTextareaResize,
  TxTone,
  TxValidationState,
  TxVariant,
} from '@talex-touch/tuffex-v1-machines'
import {
  applyPinInputChar,
  connectAccordion,
  connectAlert,
  connectAppShell,
  connectAvatar,
  connectBadge,
  connectBreadcrumb,
  connectCheckbox,
  connectDivider,
  connectDrawer,
  connectForm,
  connectPinInput,
  connectPopover,
  connectProgress,
  connectRadioGroup,
  connectSkeleton,
  connectSlider,
  connectSpinner,
  connectTag,
  connectTextarea,
  connectTooltip,
  createTxId,
  focusDialogContainer,
  getDeepActiveElement,
  handleAccordionKeyDown,
  handleCheckboxKeyDown,
  handleDrawerKeyDown,
  handlePinInputKeyDown,
  handlePopoverKeyDown,
  handleRadioGroupKeyDown,
  handleSliderKeyDown,
  handleTooltipKeyDown,
  toggleAccordionValue,
  trapDialogTabKey,
} from '@talex-touch/tuffex-v1-machines'
import {
  applyDomAttrs,
  resolveFieldContext,
  resolveSurfaceContext,
  TxElement,
} from './base.js'

function attachFormInternals(el: HTMLElement): ElementInternals | null {
  try {
    if (typeof el.attachInternals === 'function')
      return el.attachInternals()
  }
  catch {
    // Environments without ElementInternals fall back gracefully.
  }
  return null
}

function parseJsonAttr<T>(raw: string | null, fallback: T): T {
  if (!raw)
    return fallback
  try {
    return JSON.parse(raw) as T
  }
  catch {
    return fallback
  }
}

// ---------------------------------------------------------------------------
// <tx-textarea> (Form-associated)
// ---------------------------------------------------------------------------
export class TxTextareaElement extends TxElement {
  static formAssociated = true
  static observedAttributes = [
    'id',
    'name',
    'value',
    'size',
    'rows',
    'resize',
    'validation',
    'placeholder',
    'disabled',
    'readonly',
    'required',
    'described-by',
    'aria-label',
  ]

  private readonly internals: ElementInternals | null
  private wrapperEl: HTMLDivElement | null = null
  private textareaEl: HTMLTextAreaElement | null = null
  private defaultValue = ''
  private currentValue = ''
  private hasUserEdited = false
  private fieldsetDisabled = false

  constructor() {
    super()
    this.internals = attachFormInternals(this)
  }

  get value(): string {
    return this.currentValue
  }

  set value(next: string) {
    this.hasUserEdited = true
    this.currentValue = String(next ?? '')
    if (this.textareaEl && this.textareaEl.value !== this.currentValue)
      this.textareaEl.value = this.currentValue
    this.internals?.setFormValue?.(this.currentValue)
    this.syncValidity()
  }

  override focus(options?: FocusOptions): void {
    this.textareaEl?.focus(options)
  }

  formDisabledCallback(disabled: boolean): void {
    this.fieldsetDisabled = disabled
    if (this.isConnected)
      this.render()
  }

  formResetCallback(): void {
    this.hasUserEdited = false
    if (this.textareaEl) {
      this.textareaEl.value = this.defaultValue
      this.currentValue = this.textareaEl.value
    }
    else {
      this.currentValue = this.defaultValue
    }
    this.internals?.setFormValue?.(this.currentValue)
    this.syncValidity()
  }

  override connectedCallback(): void {
    this.defaultValue = this.getAttribute('value') ?? ''
    if (!this.hasUserEdited)
      this.currentValue = this.defaultValue
    super.connectedCallback()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'value') {
      this.defaultValue = newValue ?? ''
      if (!this.hasUserEdited)
        this.currentValue = this.defaultValue
    }
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  private syncValidity(): void {
    if (!this.textareaEl || !this.internals || typeof this.internals.setValidity !== 'function')
      return
    const v = this.textareaEl.validity
    if (v.valid) {
      this.internals.setValidity({})
    }
    else {
      this.internals.setValidity(
        {
          valueMissing: v.valueMissing,
          tooShort: v.tooShort,
          tooLong: v.tooLong,
          customError: v.customError,
        },
        this.textareaEl.validationMessage || 'Invalid value',
        this.textareaEl,
      )
    }
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const fieldCtx = resolveFieldContext(this)
    if (!this.wrapperEl || !this.textareaEl) {
      this.wrapperEl = doc.createElement('div')
      this.textareaEl = doc.createElement('textarea')
      this.textareaEl.addEventListener('input', () => {
        this.hasUserEdited = true
        this.currentValue = this.textareaEl?.value ?? ''
        this.internals?.setFormValue?.(this.currentValue)
        this.syncValidity()
        this.dispatchEvent(new CustomEvent('tx-input', { detail: { value: this.currentValue }, bubbles: true, composed: true }))
      })
      this.wrapperEl.append(this.textareaEl)
      this.container.replaceChildren(this.wrapperEl)
    }

    const rawRows = Number(this.getAttribute('rows') ?? '3')
    const api = connectTextarea({
      id: this.getStrAttr('id') ?? fieldCtx?.controlId,
      name: this.getStrAttr('name'),
      size: this.getStrAttr<TxSize>('size'),
      rows: Number.isFinite(rawRows) && rawRows > 0 ? rawRows : 3,
      resize: this.getStrAttr<TxTextareaResize>('resize'),
      validation: this.getStrAttr<TxValidationState>('validation') ?? fieldCtx?.validation,
      placeholder: this.getStrAttr('placeholder'),
      disabled: this.getBoolAttr('disabled') || this.fieldsetDisabled,
      readonly: this.getBoolAttr('readonly'),
      required: this.getBoolAttr('required'),
      describedBy: this.getStrAttr('described-by') ?? fieldCtx?.describedBy,
      ariaLabel: this.getStrAttr('aria-label') ?? fieldCtx?.label,
    })

    applyDomAttrs(this.wrapperEl, api.rootProps)
    applyDomAttrs(this.textareaEl, api.controlProps)
    if (this.textareaEl.value !== this.currentValue)
      this.textareaEl.value = this.currentValue
    this.internals?.setFormValue?.(this.currentValue)
    this.syncValidity()
  }
}

// ---------------------------------------------------------------------------
// <tx-checkbox> (Form-associated, tri-state)
// ---------------------------------------------------------------------------
export class TxCheckboxElement extends TxElement {
  static formAssociated = true
  static observedAttributes = ['id', 'checked', 'indeterminate', 'disabled', 'required', 'size', 'aria-label', 'described-by']

  private readonly internals: ElementInternals | null
  private rootEl: HTMLSpanElement | null = null
  private controlEl: HTMLButtonElement | null = null
  private indicatorEl: HTMLSpanElement | null = null
  private defaultChecked: TxCheckboxState = false
  private currentChecked: TxCheckboxState = false
  private hasUserToggled = false
  private fieldsetDisabled = false

  constructor() {
    super()
    this.internals = attachFormInternals(this)
  }

  get checked(): TxCheckboxState {
    return this.currentChecked
  }

  set checked(next: TxCheckboxState) {
    this.hasUserToggled = true
    this.currentChecked = next
    if (this.isConnected)
      this.render()
  }

  override focus(options?: FocusOptions): void {
    this.controlEl?.focus(options)
  }

  formDisabledCallback(disabled: boolean): void {
    this.fieldsetDisabled = disabled
    if (this.isConnected)
      this.render()
  }

  formResetCallback(): void {
    this.hasUserToggled = false
    this.currentChecked = this.defaultChecked
    if (this.isConnected)
      this.render()
  }

  private readDefaultState(): TxCheckboxState {
    if (this.getBoolAttr('indeterminate'))
      return 'indeterminate'
    return this.getBoolAttr('checked')
  }

  override connectedCallback(): void {
    this.defaultChecked = this.readDefaultState()
    if (!this.hasUserToggled)
      this.currentChecked = this.defaultChecked
    super.connectedCallback()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'checked' || name === 'indeterminate') {
      this.defaultChecked = this.readDefaultState()
      if (!this.hasUserToggled)
        this.currentChecked = this.defaultChecked
    }
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  private commit(next: boolean): void {
    this.hasUserToggled = true
    this.currentChecked = next
    this.render()
    this.dispatchEvent(new CustomEvent('tx-change', { detail: { checked: next }, bubbles: true, composed: true }))
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const fieldCtx = resolveFieldContext(this)
    if (!this.rootEl || !this.controlEl || !this.indicatorEl) {
      this.rootEl = doc.createElement('span')
      this.controlEl = doc.createElement('button')
      this.indicatorEl = doc.createElement('span')
      this.controlEl.append(this.indicatorEl)
      this.controlEl.addEventListener('click', () => {
        if (this.getBoolAttr('disabled') || this.fieldsetDisabled)
          return
        this.commit(this.currentChecked === 'indeterminate' ? true : !this.currentChecked)
      })
      this.controlEl.addEventListener('keydown', (event: KeyboardEvent) => {
        const res = handleCheckboxKeyDown(event.key, {
          checked: this.currentChecked,
          disabled: this.getBoolAttr('disabled') || this.fieldsetDisabled,
        })
        if (res.toggled) {
          event.preventDefault()
          this.commit(res.nextChecked)
        }
      })
      const labelSlotWrap = doc.createElement('span')
      labelSlotWrap.setAttribute('data-tx-part', 'label')
      labelSlotWrap.append(doc.createElement('slot'))
      this.rootEl.append(this.controlEl, labelSlotWrap)
      this.container.replaceChildren(this.rootEl)
    }

    const api = connectCheckbox({
      id: this.getStrAttr('id') ?? fieldCtx?.controlId,
      checked: this.currentChecked,
      disabled: this.getBoolAttr('disabled') || this.fieldsetDisabled,
      required: this.getBoolAttr('required'),
      size: this.getStrAttr<TxSize>('size'),
      ariaLabel: this.getStrAttr('aria-label') ?? fieldCtx?.label,
      describedBy: this.getStrAttr('described-by') ?? fieldCtx?.describedBy,
    })

    applyDomAttrs(this.rootEl, api.rootProps)
    applyDomAttrs(this.controlEl, api.controlProps)
    applyDomAttrs(this.indicatorEl, api.indicatorProps)
    this.indicatorEl.textContent = api.state === 'checked' ? '✓' : api.state === 'indeterminate' ? '−' : ''
    this.internals?.setFormValue?.(api.state === 'checked' ? 'on' : null)
  }
}

// ---------------------------------------------------------------------------
// <tx-radio-group> (Form-associated)
// ---------------------------------------------------------------------------
export class TxRadioGroupElement extends TxElement {
  static formAssociated = true
  static observedAttributes = ['id', 'items', 'value', 'orientation', 'disabled', 'aria-label']

  private readonly internals: ElementInternals | null
  private readonly generatedId = createTxId('radiogroup')
  private currentValue = ''
  private hasUserSelected = false
  private fieldsetDisabled = false
  private pendingFocusValue: string | null = null

  constructor() {
    super()
    this.internals = attachFormInternals(this)
  }

  get value(): string {
    return this.currentValue
  }

  set value(next: string) {
    this.hasUserSelected = true
    this.currentValue = next
    if (this.isConnected)
      this.render()
  }

  formDisabledCallback(disabled: boolean): void {
    this.fieldsetDisabled = disabled
    if (this.isConnected)
      this.render()
  }

  formResetCallback(): void {
    this.hasUserSelected = false
    this.currentValue = this.getAttribute('value') ?? ''
    if (this.isConnected)
      this.render()
  }

  override connectedCallback(): void {
    if (!this.hasUserSelected)
      this.currentValue = this.getAttribute('value') ?? ''
    super.connectedCallback()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'value' && !this.hasUserSelected)
      this.currentValue = newValue ?? ''
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const items = parseJsonAttr<RadioItemSpec[]>(this.getAttribute('items'), [])
    const disabled = this.getBoolAttr('disabled') || this.fieldsetDisabled
    const api = connectRadioGroup({
      id: this.getStrAttr('id') ?? this.generatedId,
      items,
      value: this.currentValue,
      orientation: this.getStrAttr<'horizontal' | 'vertical'>('orientation'),
      disabled,
      ariaLabel: this.getStrAttr('aria-label'),
    })
    this.internals?.setFormValue?.(api.selectedValue || null)

    const rootEl = doc.createElement('div')
    applyDomAttrs(rootEl, api.rootProps)
    rootEl.addEventListener('keydown', (event: KeyboardEvent) => {
      const next = handleRadioGroupKeyDown(event.key, items, api.selectedValue, disabled)
      if (next) {
        event.preventDefault()
        this.hasUserSelected = true
        this.currentValue = next
        this.pendingFocusValue = next
        this.render()
        this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: next }, bubbles: true, composed: true }))
      }
    })

    for (const item of items) {
      const btn = doc.createElement('button')
      applyDomAttrs(btn, api.getItemProps(item))
      const ind = doc.createElement('span')
      ind.setAttribute('data-tx-part', 'indicator')
      ind.setAttribute('aria-hidden', 'true')
      const lbl = doc.createElement('span')
      lbl.setAttribute('data-tx-part', 'label')
      lbl.textContent = item.label
      btn.append(ind, lbl)
      btn.addEventListener('click', () => {
        if (item.disabled || disabled)
          return
        this.hasUserSelected = true
        this.currentValue = item.value
        this.render()
        this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: item.value }, bubbles: true, composed: true }))
      })
      rootEl.append(btn)
    }

    this.container.replaceChildren(rootEl)
    if (this.pendingFocusValue) {
      const focusTarget = this.pendingFocusValue
      this.pendingFocusValue = null
      const match = Array.from(rootEl.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
        .find(el => el.getAttribute('data-value') === focusTarget)
      match?.focus()
    }
  }
}

// ---------------------------------------------------------------------------
// <tx-slider> (Form-associated)
// ---------------------------------------------------------------------------
export class TxSliderElement extends TxElement {
  static formAssociated = true
  static observedAttributes = ['id', 'value', 'min', 'max', 'step', 'disabled', 'aria-label', 'described-by']

  private readonly internals: ElementInternals | null
  private rootEl: HTMLDivElement | null = null
  private trackEl: HTMLDivElement | null = null
  private rangeEl: HTMLDivElement | null = null
  private thumbEl: HTMLDivElement | null = null
  private currentValue = 0
  private hasUserEdited = false
  private fieldsetDisabled = false

  constructor() {
    super()
    this.internals = attachFormInternals(this)
  }

  get value(): number {
    return this.currentValue
  }

  set value(next: number) {
    this.hasUserEdited = true
    this.currentValue = Number(next)
    if (this.isConnected)
      this.render()
  }

  override focus(options?: FocusOptions): void {
    this.thumbEl?.focus(options)
  }

  formDisabledCallback(disabled: boolean): void {
    this.fieldsetDisabled = disabled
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

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'value' && !this.hasUserEdited)
      this.currentValue = Number(newValue ?? this.getAttribute('min') ?? '0')
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const fieldCtx = resolveFieldContext(this)
    const min = Number(this.getAttribute('min') ?? '0')
    const max = Number(this.getAttribute('max') ?? '100')
    const step = Number(this.getAttribute('step') ?? '1')
    const disabled = this.getBoolAttr('disabled') || this.fieldsetDisabled

    if (!this.rootEl || !this.trackEl || !this.rangeEl || !this.thumbEl) {
      this.rootEl = doc.createElement('div')
      this.trackEl = doc.createElement('div')
      this.rangeEl = doc.createElement('div')
      this.thumbEl = doc.createElement('div')
      this.thumbEl.addEventListener('keydown', (event: KeyboardEvent) => {
        const res = handleSliderKeyDown(event.key, {
          value: this.currentValue,
          min: Number(this.getAttribute('min') ?? '0'),
          max: Number(this.getAttribute('max') ?? '100'),
          step: Number(this.getAttribute('step') ?? '1'),
          disabled: this.getBoolAttr('disabled') || this.fieldsetDisabled,
        })
        if (res.handled) {
          event.preventDefault()
          this.hasUserEdited = true
          this.currentValue = res.nextValue
          this.render()
          this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: res.nextValue }, bubbles: true, composed: true }))
        }
      })
      this.trackEl.append(this.rangeEl, this.thumbEl)
      this.rootEl.append(this.trackEl)
      this.container.replaceChildren(this.rootEl)
    }

    const api = connectSlider({
      id: this.getStrAttr('id') ?? fieldCtx?.controlId,
      value: this.currentValue,
      min,
      max,
      step,
      disabled,
      ariaLabel: this.getStrAttr('aria-label') ?? fieldCtx?.label,
      describedBy: this.getStrAttr('described-by') ?? fieldCtx?.describedBy,
    })

    this.currentValue = api.value
    applyDomAttrs(this.rootEl, api.rootProps)
    applyDomAttrs(this.trackEl, api.trackProps)
    applyDomAttrs(this.rangeEl, api.rangeProps)
    applyDomAttrs(this.thumbEl, api.thumbProps)
    this.rangeEl.style.width = `${api.percent}%`
    this.thumbEl.style.insetInlineStart = `${api.percent}%`
    this.internals?.setFormValue?.(String(api.value))
  }
}

// ---------------------------------------------------------------------------
// <tx-pin-input> (Form-associated)
// ---------------------------------------------------------------------------
export class TxPinInputElement extends TxElement {
  static formAssociated = true
  static observedAttributes = ['id', 'length', 'value', 'mask', 'disabled', 'aria-label']

  private readonly internals: ElementInternals | null
  private readonly generatedId = createTxId('pin')
  private currentValue = ''
  private hasUserEdited = false
  private fieldsetDisabled = false
  private pendingFocusIndex: number | null = null

  constructor() {
    super()
    this.internals = attachFormInternals(this)
  }

  get value(): string {
    return this.currentValue
  }

  set value(next: string) {
    this.hasUserEdited = true
    this.currentValue = String(next ?? '')
    if (this.isConnected)
      this.render()
  }

  formDisabledCallback(disabled: boolean): void {
    this.fieldsetDisabled = disabled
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

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'value' && !this.hasUserEdited)
      this.currentValue = newValue ?? ''
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const rawLen = Number(this.getAttribute('length') ?? '6')
    const disabled = this.getBoolAttr('disabled') || this.fieldsetDisabled
    const api = connectPinInput({
      id: this.getStrAttr('id') ?? this.generatedId,
      length: Number.isFinite(rawLen) && rawLen > 0 ? rawLen : 6,
      value: this.currentValue,
      mask: this.getBoolAttr('mask'),
      disabled,
      ariaLabel: this.getStrAttr('aria-label'),
    })
    this.internals?.setFormValue?.(this.currentValue)

    const rootEl = doc.createElement('div')
    applyDomAttrs(rootEl, api.rootProps)
    const inputs: HTMLInputElement[] = []

    api.cells.forEach((cellVal, idx) => {
      const input = doc.createElement('input')
      applyDomAttrs(input, api.getCellProps(idx))
      input.value = cellVal
      input.addEventListener('input', () => {
        const res = applyPinInputChar(this.currentValue, idx, input.value, api.length)
        this.hasUserEdited = true
        this.currentValue = res.nextValue
        this.pendingFocusIndex = res.nextFocusIndex
        this.render()
        this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: res.nextValue }, bubbles: true, composed: true }))
        if (res.completed)
          this.dispatchEvent(new CustomEvent('tx-complete', { detail: { value: res.nextValue }, bubbles: true, composed: true }))
      })
      input.addEventListener('keydown', (event: KeyboardEvent) => {
        const res = handlePinInputKeyDown(event.key, idx, this.currentValue, api.length, disabled)
        if (res.handled) {
          event.preventDefault()
          if (res.nextValue !== undefined) {
            this.hasUserEdited = true
            this.currentValue = res.nextValue
            this.pendingFocusIndex = res.nextFocusIndex ?? idx
            this.render()
            this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: res.nextValue }, bubbles: true, composed: true }))
          }
          else if (res.nextFocusIndex !== undefined) {
            inputs[res.nextFocusIndex]?.focus()
          }
        }
      })
      inputs.push(input)
      rootEl.append(input)
    })

    this.container.replaceChildren(rootEl)
    if (this.pendingFocusIndex !== null) {
      const targetIdx = this.pendingFocusIndex
      this.pendingFocusIndex = null
      inputs[targetIdx]?.focus()
    }
  }
}

// ---------------------------------------------------------------------------
// <tx-form>
// ---------------------------------------------------------------------------
export class TxFormElement extends TxElement {
  static observedAttributes = ['id', 'disabled']
  private formEl: HTMLFormElement | null = null

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    if (!this.formEl) {
      this.formEl = doc.createElement('form')
      this.formEl.append(doc.createElement('slot'))
      this.formEl.addEventListener('submit', (event: Event) => {
        event.preventDefault()
        if (!this.getBoolAttr('disabled'))
          this.dispatchEvent(new CustomEvent('tx-submit', { bubbles: true, composed: true }))
      })
      this.container.replaceChildren(this.formEl)
    }
    applyDomAttrs(this.formEl, connectForm({ id: this.getStrAttr('id'), disabled: this.getBoolAttr('disabled') }).rootProps)
  }
}

// ---------------------------------------------------------------------------
// Display & Feedback Elements
// ---------------------------------------------------------------------------
export class TxBadgeElement extends TxElement {
  static observedAttributes = ['tone', 'variant', 'size', 'dot']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectBadge({
      tone: this.getStrAttr<TxTone>('tone'),
      variant: this.getStrAttr<Extract<TxVariant, 'solid' | 'soft' | 'outline'>>('variant'),
      size: this.getStrAttr<Extract<TxSize, 'xs' | 'sm' | 'md'>>('size'),
      dot: this.getBoolAttr('dot'),
    })
    const el = doc.createElement('span')
    applyDomAttrs(el, api.rootProps)
    if (this.getBoolAttr('dot')) {
      const dot = doc.createElement('span')
      applyDomAttrs(dot, api.dotProps)
      el.append(dot)
    }
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export class TxTagElement extends TxElement {
  static observedAttributes = ['tone', 'variant', 'size', 'removable', 'remove-label']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectTag({
      tone: this.getStrAttr<TxTone>('tone'),
      variant: this.getStrAttr<Extract<TxVariant, 'solid' | 'soft' | 'outline'>>('variant'),
      size: this.getStrAttr<Extract<TxSize, 'xs' | 'sm' | 'md'>>('size'),
      removable: this.getBoolAttr('removable'),
      removeLabel: this.getStrAttr('remove-label'),
    })
    const el = doc.createElement('span')
    applyDomAttrs(el, api.rootProps)
    const label = doc.createElement('span')
    label.setAttribute('data-tx-part', 'label')
    label.append(doc.createElement('slot'))
    el.append(label)
    if (this.getBoolAttr('removable')) {
      const close = doc.createElement('button')
      applyDomAttrs(close, api.closeProps)
      close.textContent = '×'
      close.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('tx-remove', { bubbles: true, composed: true }))
      })
      el.append(close)
    }
    this.container.replaceChildren(el)
  }
}

export class TxAlertElement extends TxElement {
  static observedAttributes = ['tone', 'title', 'description', 'dismissible', 'dismiss-label']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectAlert({
      tone: this.getStrAttr<TxTone>('tone'),
      dismissible: this.getBoolAttr('dismissible'),
      dismissLabel: this.getStrAttr('dismiss-label'),
    })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const body = doc.createElement('div')
    const title = this.getStrAttr('title')
    const desc = this.getStrAttr('description')
    if (title) {
      const t = doc.createElement('p')
      applyDomAttrs(t, api.titleProps)
      t.textContent = title
      body.append(t)
    }
    if (desc) {
      const d = doc.createElement('p')
      applyDomAttrs(d, api.descriptionProps)
      d.textContent = desc
      body.append(d)
    }
    body.append(doc.createElement('slot'))
    root.append(body)
    if (this.getBoolAttr('dismissible')) {
      const close = doc.createElement('button')
      applyDomAttrs(close, api.closeProps)
      close.textContent = '×'
      close.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('tx-dismiss', { bubbles: true, composed: true }))
      })
      root.append(close)
    }
    this.container.replaceChildren(root)
  }
}

export class TxProgressElement extends TxElement {
  static observedAttributes = ['value', 'max', 'indeterminate', 'tone', 'size', 'aria-label']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectProgress({
      value: Number(this.getAttribute('value') ?? '0'),
      max: Number(this.getAttribute('max') ?? '100'),
      indeterminate: this.getBoolAttr('indeterminate'),
      tone: this.getStrAttr<TxTone>('tone'),
      size: this.getStrAttr<Extract<TxSize, 'xs' | 'sm' | 'md'>>('size'),
      ariaLabel: this.getStrAttr('aria-label'),
    })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const track = doc.createElement('div')
    applyDomAttrs(track, api.trackProps)
    const indicator = doc.createElement('div')
    applyDomAttrs(indicator, api.indicatorProps)
    indicator.style.width = api.percent !== undefined ? `${api.percent}%` : '40%'
    track.append(indicator)
    root.append(track)
    this.container.replaceChildren(root)
  }
}

export class TxSpinnerElement extends TxElement {
  static observedAttributes = ['size', 'tone', 'aria-label']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const api = connectSpinner({
      size: this.getStrAttr<TxSize>('size'),
      tone: this.getStrAttr<TxTone>('tone'),
      ariaLabel: this.getStrAttr('aria-label'),
    })
    const root = doc.createElement('span')
    applyDomAttrs(root, api.rootProps)
    const ring = doc.createElement('span')
    applyDomAttrs(ring, api.ringProps)
    root.append(ring)
    this.container.replaceChildren(root)
  }
}

export class TxSkeletonElement extends TxElement {
  static observedAttributes = ['shape']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const root = doc.createElement('span')
    applyDomAttrs(root, connectSkeleton({ shape: this.getStrAttr<TxSkeletonShape>('shape') }).rootProps)
    this.container.replaceChildren(root)
  }
}

export class TxAvatarElement extends TxElement {
  static observedAttributes = ['name', 'src', 'alt', 'size', 'status']
  private imgFailed = false

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'src' && oldValue !== newValue)
      this.imgFailed = false
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const src = this.getStrAttr('src')
    const status = this.getStrAttr<TxAvatarStatus>('status')
    const api = connectAvatar({
      name: this.getStrAttr('name'),
      src,
      alt: this.getStrAttr('alt'),
      size: this.getStrAttr<TxSize>('size'),
      status,
    })
    const root = doc.createElement('span')
    applyDomAttrs(root, api.rootProps)
    if (src && !this.imgFailed) {
      const img = doc.createElement('img')
      applyDomAttrs(img, api.imageProps)
      img.addEventListener('error', () => {
        this.imgFailed = true
        this.render()
      })
      root.append(img)
    }
    else {
      const fb = doc.createElement('span')
      applyDomAttrs(fb, api.fallbackProps)
      fb.textContent = api.initials
      root.append(fb)
    }
    if (status) {
      const dot = doc.createElement('span')
      applyDomAttrs(dot, api.statusProps)
      root.append(dot)
    }
    this.container.replaceChildren(root)
  }
}

export class TxDividerElement extends TxElement {
  static observedAttributes = ['orientation', 'spacing']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const el = doc.createElement('div')
    applyDomAttrs(
      el,
      connectDivider({
        orientation: this.getStrAttr<'horizontal' | 'vertical'>('orientation'),
        spacing: this.getStrAttr<TxSpace>('spacing'),
      }).rootProps,
    )
    this.container.replaceChildren(el)
  }
}

export class TxAppShellElement extends TxElement {
  static observedAttributes = ['sidebar-collapsed', 'has-aside', 'sidebar-label', 'aside-label']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const hasAside = this.getBoolAttr('has-aside') || Boolean(this.querySelector('[slot="aside"]'))
    const api = connectAppShell({
      sidebarCollapsed: this.getBoolAttr('sidebar-collapsed'),
      hasAside,
      sidebarLabel: this.getStrAttr('sidebar-label'),
      asideLabel: this.getStrAttr('aside-label'),
    })
    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)

    const header = doc.createElement('header')
    applyDomAttrs(header, api.headerProps)
    const headerSlot = doc.createElement('slot')
    headerSlot.name = 'header'
    header.append(headerSlot)

    const sidebar = doc.createElement('nav')
    applyDomAttrs(sidebar, api.sidebarProps)
    const sidebarSlot = doc.createElement('slot')
    sidebarSlot.name = 'sidebar'
    sidebar.append(sidebarSlot)

    const main = doc.createElement('main')
    applyDomAttrs(main, api.mainProps)
    main.append(doc.createElement('slot'))

    root.append(header, sidebar, main)
    if (hasAside) {
      const aside = doc.createElement('aside')
      applyDomAttrs(aside, api.asideProps)
      const asideSlot = doc.createElement('slot')
      asideSlot.name = 'aside'
      aside.append(asideSlot)
      root.append(aside)
    }
    this.container.replaceChildren(root)
  }
}

// ---------------------------------------------------------------------------
// Navigation & Overlays: Accordion, Breadcrumb, Drawer, Popover, Tooltip
// ---------------------------------------------------------------------------
export class TxAccordionElement extends TxElement {
  static observedAttributes = ['id', 'items', 'value', 'multiple', 'collapsible']
  private readonly generatedId = createTxId('accordion')
  private openValues: string[] = []
  private hasUserToggled = false
  private pendingFocusValue: string | null = null

  override connectedCallback(): void {
    if (!this.hasUserToggled)
      this.openValues = parseJsonAttr<string[]>(this.getAttribute('value'), [])
    super.connectedCallback()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'value' && !this.hasUserToggled)
      this.openValues = parseJsonAttr<string[]>(newValue, [])
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const items = parseJsonAttr<AccordionItemSpec[]>(this.getAttribute('items'), [])
    const multiple = this.getBoolAttr('multiple')
    const collapsible = this.getAttribute('collapsible') !== 'false'
    const api = connectAccordion({
      id: this.getStrAttr('id') ?? this.generatedId,
      items,
      value: this.openValues,
      multiple,
      collapsible,
    })

    const root = doc.createElement('div')
    applyDomAttrs(root, api.rootProps)
    const triggers = new Map<string, HTMLButtonElement>()

    for (const item of items) {
      const itemEl = doc.createElement('div')
      applyDomAttrs(itemEl, api.getItemProps(item))
      const trigger = doc.createElement('button')
      applyDomAttrs(trigger, api.getTriggerProps(item))
      trigger.textContent = item.title
      trigger.addEventListener('click', () => {
        if (item.disabled)
          return
        this.hasUserToggled = true
        this.openValues = toggleAccordionValue(this.openValues, item.value, { multiple, collapsible })
        this.pendingFocusValue = item.value
        this.render()
        this.dispatchEvent(new CustomEvent('tx-change', { detail: { value: this.openValues }, bubbles: true, composed: true }))
      })
      trigger.addEventListener('keydown', (event: KeyboardEvent) => {
        const target = handleAccordionKeyDown(event.key, items, item.value)
        if (target) {
          event.preventDefault()
          triggers.get(target)?.focus()
        }
      })
      triggers.set(item.value, trigger)
      const content = doc.createElement('div')
      applyDomAttrs(content, api.getContentProps(item))
      content.textContent = item.content ?? ''
      itemEl.append(trigger, content)
      root.append(itemEl)
    }

    this.container.replaceChildren(root)
    if (this.pendingFocusValue) {
      const target = this.pendingFocusValue
      this.pendingFocusValue = null
      triggers.get(target)?.focus()
    }
  }
}

export class TxBreadcrumbElement extends TxElement {
  static observedAttributes = ['items', 'separator', 'aria-label']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const items = parseJsonAttr<BreadcrumbItemSpec[]>(this.getAttribute('items'), [])
    const sepText = this.getStrAttr('separator') ?? '/'
    const api = connectBreadcrumb({ items, ariaLabel: this.getStrAttr('aria-label') })

    const nav = doc.createElement('nav')
    applyDomAttrs(nav, api.rootProps)
    const ol = doc.createElement('ol')
    applyDomAttrs(ol, api.listProps)

    items.forEach((item, idx) => {
      const li = doc.createElement('li')
      applyDomAttrs(li, api.getItemProps(idx))
      const link = idx < items.length - 1 && item.href ? doc.createElement('a') : doc.createElement('span')
      applyDomAttrs(link, api.getLinkProps(item, idx))
      link.textContent = item.label
      li.append(link)
      if (idx < items.length - 1) {
        const sep = doc.createElement('span')
        applyDomAttrs(sep, api.separatorProps)
        sep.textContent = sepText
        li.append(sep)
      }
      ol.append(li)
    })

    nav.append(ol)
    this.container.replaceChildren(nav)
  }
}

export class TxDrawerElement extends TxElement {
  static observedAttributes = ['id', 'open', 'placement', 'title', 'description', 'surface']
  private readonly generatedId = createTxId('drawer')
  private previouslyFocused: HTMLElement | null = null
  private wasOpen = false
  private rootEl: HTMLDivElement | null = null
  private backdropEl: HTMLDivElement | null = null
  private panelEl: HTMLDivElement | null = null
  private titleEl: HTMLHeadingElement | null = null
  private descEl: HTMLParagraphElement | null = null
  private slotEl: HTMLSlotElement | null = null

  private restoreFocus(): void {
    const target = this.previouslyFocused
    this.previouslyFocused = null
    if (target && target.isConnected)
      target.focus()
  }

  private close(): void {
    this.removeAttribute('open')
    this.dispatchEvent(new CustomEvent('tx-close', { bubbles: true, composed: true }))
  }

  disconnectedCallback(): void {
    if (this.wasOpen) {
      this.wasOpen = false
      this.restoreFocus()
    }
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const open = this.getBoolAttr('open')
    const titleText = this.getStrAttr('title')
    const descText = this.getStrAttr('description')

    if (open && !this.wasOpen) {
      const deepActive = getDeepActiveElement(doc)
      if (deepActive instanceof globalThis.HTMLElement && deepActive !== this)
        this.previouslyFocused = deepActive
    }

    const api = connectDrawer(
      {
        id: this.getStrAttr('id') ?? this.generatedId,
        open,
        placement: this.getStrAttr<TxDrawerPlacement>('placement'),
        surface: this.getStrAttr<TxSurface>('surface'),
        hasTitle: Boolean(titleText),
        hasDescription: Boolean(descText),
      },
      resolveSurfaceContext(this),
    )

    if (!this.rootEl) {
      this.rootEl = doc.createElement('div')
      this.container.replaceChildren(this.rootEl)
    }
    applyDomAttrs(this.rootEl, api.rootProps)

    if (open) {
      if (!this.backdropEl || !this.panelEl || !this.slotEl) {
        this.backdropEl = doc.createElement('div')
        this.backdropEl.addEventListener('click', (event: MouseEvent) => {
          if (event.target === event.currentTarget)
            this.close()
        })
        this.backdropEl.addEventListener('keydown', (event: KeyboardEvent) => {
          if (handleDrawerKeyDown(event.key, this.getBoolAttr('open')).shouldClose) {
            event.preventDefault()
            this.close()
            return
          }
          const active = getDeepActiveElement(this.shadow) ?? getDeepActiveElement(doc)
          trapDialogTabKey(event, this.panelEl, active, [this])
        })
        this.panelEl = doc.createElement('div')
        this.slotEl = doc.createElement('slot')
        this.panelEl.append(this.slotEl)
        this.backdropEl.append(this.panelEl)
        this.rootEl.replaceChildren(this.backdropEl)
      }

      applyDomAttrs(this.backdropEl, api.backdropProps)
      applyDomAttrs(this.panelEl, api.panelProps)

      if (titleText) {
        if (!this.titleEl) {
          this.titleEl = doc.createElement('h2')
          this.panelEl.insertBefore(this.titleEl, this.descEl ?? this.slotEl)
        }
        applyDomAttrs(this.titleEl, api.titleProps)
        this.titleEl.textContent = titleText
      }
      else if (this.titleEl) {
        this.titleEl.remove()
        this.titleEl = null
      }

      if (descText) {
        if (!this.descEl) {
          this.descEl = doc.createElement('p')
          this.panelEl.insertBefore(this.descEl, this.slotEl)
        }
        applyDomAttrs(this.descEl, api.descriptionProps)
        this.descEl.textContent = descText
      }
      else if (this.descEl) {
        this.descEl.remove()
        this.descEl = null
      }
    }
    else {
      this.rootEl.replaceChildren()
      this.backdropEl = null
      this.panelEl = null
      this.titleEl = null
      this.descEl = null
      this.slotEl = null
    }

    if (open && !this.wasOpen && this.panelEl) {
      this.wasOpen = true
      focusDialogContainer(this.panelEl, [this])
    }
    else if (!open && this.wasOpen) {
      this.wasOpen = false
      this.restoreFocus()
    }
  }
}

export class TxPopoverElement extends TxElement {
  static observedAttributes = ['id', 'open', 'trigger-label', 'surface', 'disabled']
  private readonly generatedId = createTxId('popover')
  private rootEl: HTMLDivElement | null = null
  private triggerEl: HTMLButtonElement | null = null
  private contentEl: HTMLDivElement | null = null
  private isOpen = false

  override connectedCallback(): void {
    this.isOpen = this.getBoolAttr('open')
    super.connectedCallback()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'open')
      this.isOpen = this.getBoolAttr('open')
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    if (!this.rootEl || !this.triggerEl || !this.contentEl) {
      this.rootEl = doc.createElement('div')
      this.triggerEl = doc.createElement('button')
      this.contentEl = doc.createElement('div')
      this.contentEl.append(doc.createElement('slot'))
      this.triggerEl.addEventListener('click', () => {
        if (this.getBoolAttr('disabled'))
          return
        this.isOpen = !this.isOpen
        this.render()
        this.dispatchEvent(new CustomEvent('tx-open-change', { detail: { open: this.isOpen }, bubbles: true, composed: true }))
      })
      this.rootEl.addEventListener('keydown', (event: KeyboardEvent) => {
        if (handlePopoverKeyDown(event.key, this.isOpen).shouldClose) {
          event.preventDefault()
          this.isOpen = false
          this.render()
          this.dispatchEvent(new CustomEvent('tx-open-change', { detail: { open: false }, bubbles: true, composed: true }))
        }
      })
      this.rootEl.append(this.triggerEl, this.contentEl)
      this.container.replaceChildren(this.rootEl)
    }

    const api = connectPopover(
      {
        id: this.getStrAttr('id') ?? this.generatedId,
        open: this.isOpen,
        surface: this.getStrAttr<TxSurface>('surface'),
        disabled: this.getBoolAttr('disabled'),
      },
      resolveSurfaceContext(this),
    )

    applyDomAttrs(this.rootEl, api.rootProps)
    applyDomAttrs(this.triggerEl, api.triggerProps)
    this.triggerEl.textContent = this.getStrAttr('trigger-label') ?? 'Open'
    applyDomAttrs(this.contentEl, api.contentProps)
  }
}

export class TxTooltipElement extends TxElement {
  static observedAttributes = ['id', 'content', 'open', 'surface']
  private readonly generatedId = createTxId('tooltip')
  private rootEl: HTMLSpanElement | null = null
  private triggerEl: HTMLSpanElement | null = null
  private contentEl: HTMLSpanElement | null = null
  private isOpen = false

  override connectedCallback(): void {
    this.isOpen = this.getBoolAttr('open')
    super.connectedCallback()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'open')
      this.isOpen = this.getBoolAttr('open')
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    if (!this.rootEl || !this.triggerEl || !this.contentEl) {
      this.rootEl = doc.createElement('span')
      this.triggerEl = doc.createElement('span')
      this.triggerEl.append(doc.createElement('slot'))
      this.contentEl = doc.createElement('span')
      this.rootEl.addEventListener('mouseenter', () => {
        this.isOpen = true
        this.render()
      })
      this.rootEl.addEventListener('mouseleave', () => {
        this.isOpen = false
        this.render()
      })
      this.rootEl.addEventListener('focusin', () => {
        this.isOpen = true
        this.render()
      })
      this.rootEl.addEventListener('focusout', () => {
        this.isOpen = false
        this.render()
      })
      this.rootEl.addEventListener('keydown', (event: KeyboardEvent) => {
        if (handleTooltipKeyDown(event.key, this.isOpen).shouldClose) {
          event.preventDefault()
          this.isOpen = false
          this.render()
        }
      })
      this.rootEl.append(this.triggerEl, this.contentEl)
      this.container.replaceChildren(this.rootEl)
    }

    const api = connectTooltip(
      {
        id: this.getStrAttr('id') ?? this.generatedId,
        open: this.isOpen,
        surface: this.getStrAttr<TxSurface>('surface'),
      },
      resolveSurfaceContext(this),
    )
    applyDomAttrs(this.rootEl, api.rootProps)
    applyDomAttrs(this.triggerEl, api.triggerProps)
    applyDomAttrs(this.contentEl, api.contentProps)
    this.contentEl.textContent = this.getStrAttr('content') ?? ''
  }
}

export const TX_V1_PHASE2_ELEMENTS: Readonly<Record<string, CustomElementConstructor>> = {
  'tx-textarea': TxTextareaElement,
  'tx-checkbox': TxCheckboxElement,
  'tx-radio-group': TxRadioGroupElement,
  'tx-slider': TxSliderElement,
  'tx-pin-input': TxPinInputElement,
  'tx-form': TxFormElement,
  'tx-badge': TxBadgeElement,
  'tx-tag': TxTagElement,
  'tx-alert': TxAlertElement,
  'tx-progress': TxProgressElement,
  'tx-spinner': TxSpinnerElement,
  'tx-skeleton': TxSkeletonElement,
  'tx-avatar': TxAvatarElement,
  'tx-divider': TxDividerElement,
  'tx-app-shell': TxAppShellElement,
  'tx-accordion': TxAccordionElement,
  'tx-breadcrumb': TxBreadcrumbElement,
  'tx-drawer': TxDrawerElement,
  'tx-popover': TxPopoverElement,
  'tx-tooltip': TxTooltipElement,
}
