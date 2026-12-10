import type {
  SelectOptionSpec,
  TabItemSpec,
  TxFieldLayout,
  TxSize,
  TxSpace,
  TxSurface,
  TxTone,
  TxValidationState,
  TxVariant,
} from '@talex-touch/tuffex-v1-machines'
import type { TxFieldContextSnapshot } from './base.js'
import {
  connectButton,
  connectCard,
  connectDialog,
  connectEmptyState,
  connectField,
  connectGrid,
  connectHeading,
  connectInput,
  connectPage,
  connectPageHeader,
  connectSection,
  connectSelect,
  connectStack,
  connectSwitch,
  connectTabs,
  connectText,
  createTxId,
  focusDialogContainer,
  getDeepActiveElement,
  handleDialogKeyDown,
  handleSelectKeyDown,
  handleSwitchKeyDown,
  handleTabsKeyDown,
  trapDialogTabKey,
} from '@talex-touch/tuffex-v1-machines'
import {
  applyDomAttrs,
  BaseHTMLElement,
  resolveFieldContext,
  resolveSurfaceContext,
  TxElement,
} from './base.js'
import { TX_V1_PHASE2_ELEMENTS } from './elements-phase2.js'
import { TX_V1_PHASE2B_ELEMENTS } from './elements-phase2b.js'

function emitCustomEvent<T>(el: Element, name: string, detail: T): void {
  const EventCtor = globalThis.CustomEvent
  if (EventCtor)
    el.dispatchEvent(new EventCtor(name, { detail, bubbles: true, composed: true }))
}

function parseJsonAttr<T>(raw: string | null): T[] | null {
  if (!raw)
    return null
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : null
  }
  catch {
    return null
  }
}

function attachFormInternals(host: HTMLElement): ElementInternals | null {
  try {
    if (typeof host.attachInternals === 'function')
      return host.attachInternals()
  }
  catch {
    // Environments without ElementInternals support degrade cleanly.
  }
  return null
}

// ---------------------------------------------------------------------------
// <tx-surface-provider>
// ---------------------------------------------------------------------------
export class TxSurfaceProviderElement extends BaseHTMLElement {
  static observedAttributes = ['mode', 'scope']

  attributeChangedCallback(): void {
    this.notifyDescendants()
  }

  private notifyDescendants(): void {
    for (const el of Array.from(this.querySelectorAll('*'))) {
      if ('refreshFromContext' in el && typeof (el as TxElement).refreshFromContext === 'function')
        (el as TxElement).refreshFromContext()
    }
  }
}

// ---------------------------------------------------------------------------
// <tx-button>
// ---------------------------------------------------------------------------
export class TxButtonElement extends TxElement {
  static formAssociated = true
  static observedAttributes = ['variant', 'tone', 'size', 'type', 'disabled', 'loading', 'block', 'aria-label']
  private readonly internals: ElementInternals | null
  private buttonEl: HTMLButtonElement | null = null
  private fieldsetDisabled = false

  constructor() {
    super()
    this.internals = attachFormInternals(this)
  }

  formDisabledCallback(disabled: boolean): void {
    this.fieldsetDisabled = disabled
    if (this.isConnected)
      this.render()
  }

  private resolveForm(): HTMLFormElement | null {
    if (this.internals && 'form' in this.internals)
      return this.internals.form
    if (this.hasAttribute('form'))
      return null
    return this.closest('form')
  }

  private activateFormAction(): void {
    if (this.getBoolAttr('disabled') || this.fieldsetDisabled || this.getBoolAttr('loading'))
      return
    const kind = this.getStrAttr<'button' | 'submit' | 'reset'>('type') ?? 'button'
    if (kind !== 'submit' && kind !== 'reset')
      return
    const form = this.resolveForm()
    if (!form)
      return
    const formProto = globalThis.HTMLFormElement?.prototype
    if (kind === 'submit') {
      if (typeof formProto?.requestSubmit === 'function')
        formProto.requestSubmit.call(form)
    }
    else {
      if (typeof formProto?.reset === 'function')
        formProto.reset.call(form)
      else
        form.reset()
    }
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    if (!this.buttonEl) {
      this.buttonEl = doc.createElement('button')
      this.buttonEl.append(doc.createElement('slot'))
      this.buttonEl.addEventListener('click', (innerEvent: MouseEvent) => {
        if (innerEvent.defaultPrevented)
          return
        if (this.getBoolAttr('disabled') || this.fieldsetDisabled || this.getBoolAttr('loading'))
          return
        // Append a one-shot host bubble listener after any user click listeners so callers can preventDefault().
        const onHostClick = (hostEvent: Event) => {
          if (hostEvent.defaultPrevented)
            return
          this.activateFormAction()
        }
        this.addEventListener('click', onHostClick, { once: true })
      })
      this.container.replaceChildren(this.buttonEl)
    }

    const api = connectButton({
      variant: this.getStrAttr<TxVariant>('variant'),
      tone: this.getStrAttr<TxTone>('tone'),
      size: this.getStrAttr<TxSize>('size'),
      type: this.getStrAttr<'button' | 'submit' | 'reset'>('type'),
      disabled: this.getBoolAttr('disabled') || this.fieldsetDisabled,
      loading: this.getBoolAttr('loading'),
      block: this.getBoolAttr('block'),
      ariaLabel: this.getStrAttr('aria-label'),
    })
    applyDomAttrs(this.buttonEl, api.rootProps)
  }
}

// ---------------------------------------------------------------------------
// <tx-card>
// ---------------------------------------------------------------------------
export class TxCardElement extends TxElement {
  static observedAttributes = ['surface', 'padding', 'interactive']
  private cardEl: HTMLDivElement | null = null

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    if (!this.cardEl) {
      this.cardEl = doc.createElement('div')
      this.cardEl.append(doc.createElement('slot'))
      this.container.replaceChildren(this.cardEl)
    }

    const api = connectCard(
      {
        surface: this.getStrAttr<TxSurface>('surface'),
        padding: this.getStrAttr<TxSpace>('padding'),
        interactive: this.getBoolAttr('interactive'),
      },
      resolveSurfaceContext(this),
    )
    applyDomAttrs(this.cardEl, api.rootProps)
  }
}

// ---------------------------------------------------------------------------
// <tx-input> (Form-associated via ElementInternals)
// ---------------------------------------------------------------------------
export class TxInputElement extends TxElement {
  static formAssociated = true
  static observedAttributes = [
    'id',
    'name',
    'type',
    'value',
    'size',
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
  private inputEl: HTMLInputElement | null = null
  private defaultValue = ''
  private currentValue = ''
  private hasUserEdited = false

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
    if (this.inputEl && this.inputEl.value !== this.currentValue)
      this.inputEl.value = this.currentValue
    this.internals?.setFormValue?.(this.currentValue)
    this.syncValidity()
  }

  override focus(options?: FocusOptions): void {
    this.inputEl?.focus(options)
  }

  formResetCallback(): void {
    this.hasUserEdited = false
    if (this.inputEl) {
      this.inputEl.value = this.defaultValue
      this.currentValue = this.inputEl.value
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
    if (!this.inputEl || !this.internals || typeof this.internals.setValidity !== 'function')
      return
    const v = this.inputEl.validity
    if (v.valid) {
      this.internals.setValidity({})
    }
    else {
      this.internals.setValidity(
        {
          valueMissing: v.valueMissing,
          typeMismatch: v.typeMismatch,
          patternMismatch: v.patternMismatch,
          tooLong: v.tooLong,
          tooShort: v.tooShort,
          rangeUnderflow: v.rangeUnderflow,
          rangeOverflow: v.rangeOverflow,
          stepMismatch: v.stepMismatch,
          badInput: v.badInput,
          customError: v.customError,
        },
        this.inputEl.validationMessage || 'Invalid value',
        this.inputEl,
      )
    }
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document

    if (!this.wrapperEl || !this.inputEl) {
      this.wrapperEl = doc.createElement('div')
      this.inputEl = doc.createElement('input')
      this.inputEl.addEventListener('input', () => {
        const next = this.inputEl?.value ?? ''
        this.hasUserEdited = true
        this.currentValue = next
        this.internals?.setFormValue?.(next)
        this.syncValidity()
        emitCustomEvent(this, 'tx-input', { value: next })
      })
      this.inputEl.addEventListener('change', () => {
        const next = this.inputEl?.value ?? ''
        this.hasUserEdited = true
        this.currentValue = next
        this.internals?.setFormValue?.(next)
        this.syncValidity()
        emitCustomEvent(this, 'tx-change', { value: next })
      })
      this.wrapperEl.append(this.inputEl)
      this.container.replaceChildren(this.wrapperEl)
    }

    const fieldCtx = resolveFieldContext(this)
    const api = connectInput({
      id: this.getStrAttr('id') ?? fieldCtx?.controlId,
      name: this.getStrAttr('name'),
      type: this.getStrAttr('type'),
      size: this.getStrAttr<TxSize>('size'),
      validation: this.getStrAttr<TxValidationState>('validation') ?? fieldCtx?.validation ?? 'default',
      placeholder: this.getStrAttr('placeholder'),
      disabled: this.getBoolAttr('disabled'),
      readonly: this.getBoolAttr('readonly'),
      required: this.getBoolAttr('required'),
      describedBy: this.getStrAttr('described-by') ?? fieldCtx?.describedBy,
      ariaLabel: this.getStrAttr('aria-label') ?? fieldCtx?.label,
    })

    applyDomAttrs(this.wrapperEl, api.rootProps)
    applyDomAttrs(this.inputEl, api.controlProps)
    if (this.inputEl.value !== this.currentValue)
      this.inputEl.value = this.currentValue
    this.internals?.setFormValue?.(this.currentValue)
    this.syncValidity()
  }
}

// ---------------------------------------------------------------------------
// <tx-field>
// ---------------------------------------------------------------------------
export class TxFieldElement extends TxElement {
  static observedAttributes = ['id', 'label', 'hint', 'error', 'layout', 'validation', 'required']
  private readonly generatedId = createTxId('field')
  private rootEl: HTMLDivElement | null = null
  private latestContext: TxFieldContextSnapshot = {
    controlId: this.generatedId,
    validation: 'default',
  }

  public getFieldContext(): TxFieldContextSnapshot {
    return this.latestContext
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const labelText = this.getStrAttr('label')
    const hintText = this.getStrAttr('hint')
    const errorText = this.getStrAttr('error')

    const api = connectField({
      id: this.getStrAttr('id') ?? this.generatedId,
      layout: this.getStrAttr<TxFieldLayout>('layout'),
      hasHint: Boolean(hintText),
      error: errorText,
      validation: this.getStrAttr<TxValidationState>('validation'),
      required: this.getBoolAttr('required'),
    })

    this.latestContext = {
      controlId: api.ids.controlId,
      validation: api.validation,
      describedBy: api.describedBy,
      label: labelText,
    }

    this.rootEl = doc.createElement('div')
    applyDomAttrs(this.rootEl, api.rootProps)

    if (labelText) {
      const labelEl = doc.createElement('label')
      applyDomAttrs(labelEl, api.labelProps)
      labelEl.textContent = labelText
      labelEl.addEventListener('click', () => {
        const targetId = this.latestContext?.controlId
        const byId = targetId
          ? Array.from(this.querySelectorAll<HTMLElement>('[id]')).find(el => el.id === targetId) ?? null
          : null
        const control = byId ?? this.querySelector<HTMLElement>('tx-input, tx-textarea, tx-checkbox, tx-switch, tx-select, tx-slider, input, select, textarea')
        control?.focus()
      })
      this.rootEl.append(labelEl)
    }

    this.rootEl.append(doc.createElement('slot'))

    if (hintText) {
      const hintEl = doc.createElement('p')
      applyDomAttrs(hintEl, api.hintProps)
      hintEl.textContent = hintText
      this.rootEl.append(hintEl)
    }

    if (errorText) {
      const errEl = doc.createElement('p')
      applyDomAttrs(errEl, api.errorProps)
      errEl.textContent = errorText
      this.rootEl.append(errEl)
    }

    this.container.replaceChildren(this.rootEl)

    for (const child of Array.from(this.querySelectorAll('*'))) {
      if ('refreshFromContext' in child && typeof (child as TxElement).refreshFromContext === 'function')
        (child as TxElement).refreshFromContext()
    }
  }
}

// ---------------------------------------------------------------------------
// <tx-switch> (Form-associated via ElementInternals)
// ---------------------------------------------------------------------------
export class TxSwitchElement extends TxElement {
  static formAssociated = true
  static observedAttributes = ['id', 'checked', 'disabled', 'aria-label', 'aria-labelledby', 'described-by']
  private readonly internals: ElementInternals | null
  private buttonEl: HTMLButtonElement | null = null
  private thumbEl: HTMLSpanElement | null = null
  private defaultChecked = false
  private internalChecked = false
  private hasUserToggled = false

  constructor() {
    super()
    this.internals = attachFormInternals(this)
  }

  get checked(): boolean {
    return this.internalChecked
  }

  set checked(next: boolean) {
    this.hasUserToggled = true
    this.internalChecked = Boolean(next)
    this.internals?.setFormValue?.(this.internalChecked ? 'on' : null)
    this.render()
  }

  override focus(options?: FocusOptions): void {
    this.buttonEl?.focus(options)
  }

  formResetCallback(): void {
    this.hasUserToggled = false
    this.internalChecked = this.defaultChecked
    this.internals?.setFormValue?.(this.internalChecked ? 'on' : null)
    this.render()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'checked') {
      this.defaultChecked = this.getBoolAttr('checked')
      if (!this.hasUserToggled)
        this.internalChecked = this.defaultChecked
    }
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  override connectedCallback(): void {
    this.defaultChecked = this.getBoolAttr('checked')
    if (!this.hasUserToggled)
      this.internalChecked = this.defaultChecked
    super.connectedCallback()
  }

  private commitToggle(next: boolean): void {
    this.hasUserToggled = true
    this.internalChecked = next
    this.internals?.setFormValue?.(next ? 'on' : null)
    this.render()
    emitCustomEvent(this, 'tx-change', { checked: next })
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    if (!this.buttonEl || !this.thumbEl) {
      this.buttonEl = doc.createElement('button')
      this.thumbEl = doc.createElement('span')
      this.buttonEl.append(this.thumbEl)
      this.buttonEl.addEventListener('click', () => {
        if (!this.getBoolAttr('disabled'))
          this.commitToggle(!this.internalChecked)
      })
      this.buttonEl.addEventListener('keydown', (event: KeyboardEvent) => {
        const res = handleSwitchKeyDown(event.key, {
          checked: this.internalChecked,
          disabled: this.getBoolAttr('disabled'),
        })
        if (res.toggled) {
          event.preventDefault()
          this.commitToggle(res.nextChecked)
        }
      })
      this.container.replaceChildren(this.buttonEl)
    }

    const fieldCtx = resolveFieldContext(this)
    const explicitLabelledBy = this.getStrAttr('aria-labelledby')
    const api = connectSwitch({
      id: this.getStrAttr('id') ?? fieldCtx?.controlId,
      checked: this.internalChecked,
      disabled: this.getBoolAttr('disabled'),
      ariaLabel: this.getStrAttr('aria-label') ?? (!explicitLabelledBy ? fieldCtx?.label : undefined),
      ariaLabelledBy: explicitLabelledBy,
      describedBy: this.getStrAttr('described-by') ?? fieldCtx?.describedBy,
    })

    applyDomAttrs(this.buttonEl, api.rootProps)
    applyDomAttrs(this.thumbEl, api.thumbProps)
    this.internals?.setFormValue?.(this.internalChecked ? 'on' : null)
  }
}

// ---------------------------------------------------------------------------
// <tx-tabs>
// ---------------------------------------------------------------------------
export class TxTabsElement extends TxElement {
  static observedAttributes = ['id', 'value', 'items', 'orientation']
  private readonly generatedId = createTxId('tabs')
  private itemsProp: readonly TabItemSpec[] = []
  private currentValue = ''

  get items(): readonly TabItemSpec[] {
    return this.itemsProp
  }

  set items(next: readonly TabItemSpec[]) {
    this.itemsProp = Array.isArray(next) ? next : []
    if (!this.currentValue)
      this.currentValue = this.itemsProp.find(i => !i.disabled)?.value ?? ''
    if (this.isConnected)
      this.render()
  }

  get value(): string {
    return this.currentValue
  }

  set value(next: string) {
    this.currentValue = next
    if (this.isConnected)
      this.render()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'items') {
      const parsed = parseJsonAttr<TabItemSpec>(this.getAttribute('items'))
      if (parsed)
        this.itemsProp = parsed
    }
    if (name === 'value') {
      const v = this.getStrAttr('value')
      if (v !== undefined)
        this.currentValue = v
    }
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  override connectedCallback(): void {
    const parsed = parseJsonAttr<TabItemSpec>(this.getAttribute('items'))
    if (parsed && this.itemsProp.length === 0)
      this.itemsProp = parsed
    const attrVal = this.getStrAttr('value')
    if (attrVal !== undefined)
      this.currentValue = attrVal
    else if (!this.currentValue)
      this.currentValue = this.itemsProp.find(i => !i.disabled)?.value ?? ''
    super.connectedCallback()
  }

  private selectTab(next: string, moveFocus = false): void {
    this.currentValue = next
    this.setAttribute('value', next)
    this.render(moveFocus ? next : undefined)
    emitCustomEvent(this, 'tx-change', { value: next })
  }

  protected render(focusValue?: string): void {
    const doc = this.ownerDocument ?? globalThis.document
    const prevActive = this.shadow.activeElement as HTMLElement | null
    const prevFocusedTabValue = prevActive?.getAttribute?.('data-tx-part') === 'trigger'
      ? prevActive.getAttribute('data-value') ?? undefined
      : undefined
    const desiredFocusValue = focusValue ?? prevFocusedTabValue

    const orientation = this.getStrAttr<'horizontal' | 'vertical'>('orientation') ?? 'horizontal'
    const api = connectTabs({
      id: this.getStrAttr('id') ?? this.generatedId,
      items: this.itemsProp,
      value: this.currentValue,
      orientation,
    })

    const rootEl = doc.createElement('div')
    applyDomAttrs(rootEl, api.rootProps)

    const listEl = doc.createElement('div')
    applyDomAttrs(listEl, api.listProps)
    listEl.addEventListener('keydown', (event: KeyboardEvent) => {
      const next = handleTabsKeyDown(event.key, this.itemsProp, api.activeValue, orientation)
      if (next) {
        event.preventDefault()
        this.selectTab(next, true)
      }
    })

    let triggerToFocus: HTMLButtonElement | null = null
    for (const item of this.itemsProp) {
      const triggerEl = doc.createElement('button')
      applyDomAttrs(triggerEl, api.getTriggerProps(item))
      triggerEl.textContent = item.label
      triggerEl.addEventListener('click', () => {
        if (!item.disabled)
          this.selectTab(item.value)
      })
      if (desiredFocusValue && item.value === desiredFocusValue)
        triggerToFocus = triggerEl
      listEl.append(triggerEl)
    }

    rootEl.append(listEl)

    for (const item of this.itemsProp) {
      const panelEl = doc.createElement('div')
      applyDomAttrs(panelEl, api.getPanelProps(item))
      const slotEl = doc.createElement('slot')
      slotEl.setAttribute('name', `panel-${item.value}`)
      slotEl.textContent = item.label
      panelEl.append(slotEl)
      rootEl.append(panelEl)
    }

    this.container.replaceChildren(rootEl)
    triggerToFocus?.focus()
  }
}

// ---------------------------------------------------------------------------
// <tx-select>
// ---------------------------------------------------------------------------
export class TxSelectElement extends TxElement {
  static observedAttributes = ['id', 'value', 'options', 'placeholder', 'disabled', 'surface', 'aria-label']
  private readonly generatedId = createTxId('select')
  private optionsProp: readonly SelectOptionSpec[] = []
  private currentValue: string | undefined
  private isOpen = false
  private highlightedIndex = -1

  get options(): readonly SelectOptionSpec[] {
    return this.optionsProp
  }

  set options(next: readonly SelectOptionSpec[]) {
    this.optionsProp = Array.isArray(next) ? next : []
    if (this.isConnected)
      this.render()
  }

  get value(): string | undefined {
    return this.currentValue
  }

  set value(next: string | undefined) {
    this.currentValue = next
    if (this.isConnected)
      this.render()
  }

  override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === 'options') {
      const parsed = parseJsonAttr<SelectOptionSpec>(this.getAttribute('options'))
      if (parsed)
        this.optionsProp = parsed
    }
    if (name === 'value')
      this.currentValue = this.getStrAttr('value')
    super.attributeChangedCallback(name, oldValue, newValue)
  }

  override connectedCallback(): void {
    const parsed = parseJsonAttr<SelectOptionSpec>(this.getAttribute('options'))
    if (parsed && this.optionsProp.length === 0)
      this.optionsProp = parsed
    const attrVal = this.getStrAttr('value')
    if (attrVal !== undefined)
      this.currentValue = attrVal
    super.connectedCallback()
  }

  private choose(val: string): void {
    this.currentValue = val
    this.isOpen = false
    this.setAttribute('value', val)
    this.render()
    emitCustomEvent(this, 'tx-change', { value: val })
  }

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const prevActive = this.shadow.activeElement as HTMLElement | null
    const restoreTriggerFocus = prevActive?.getAttribute?.('data-tx-part') === 'trigger'
    const disabled = this.getBoolAttr('disabled')
    const api = connectSelect(
      {
        id: this.getStrAttr('id') ?? this.generatedId,
        options: this.optionsProp,
        value: this.currentValue,
        open: this.isOpen,
        highlightedIndex: this.highlightedIndex,
        placeholder: this.getStrAttr('placeholder') ?? 'Select...',
        disabled,
        surface: this.getStrAttr<TxSurface>('surface'),
        ariaLabel: this.getStrAttr('aria-label'),
      },
      resolveSurfaceContext(this),
    )

    const rootEl = doc.createElement('div')
    applyDomAttrs(rootEl, api.rootProps)

    const triggerEl = doc.createElement('button')
    applyDomAttrs(triggerEl, api.triggerProps)
    triggerEl.textContent = api.displayLabel
    triggerEl.addEventListener('click', () => {
      if (disabled)
        return
      this.isOpen = !this.isOpen
      if (this.isOpen) {
        const idx = this.optionsProp.findIndex(o => o.value === this.currentValue && !o.disabled)
        this.highlightedIndex = idx >= 0 ? idx : this.optionsProp.findIndex(o => !o.disabled)
      }
      this.render()
    })
    triggerEl.addEventListener('keydown', (event: KeyboardEvent) => {
      const res = handleSelectKeyDown(
        event.key,
        {
          open: this.isOpen,
          highlightedIndex: this.highlightedIndex,
          value: this.currentValue,
          disabled,
        },
        this.optionsProp,
      )
      if (res.handled) {
        event.preventDefault()
        this.isOpen = res.open
        this.highlightedIndex = res.highlightedIndex
        if (res.selectedValue !== undefined)
          this.choose(res.selectedValue)
        else
          this.render()
      }
    })

    const contentEl = doc.createElement('div')
    applyDomAttrs(contentEl, api.contentProps)

    this.optionsProp.forEach((opt, idx) => {
      const optEl = doc.createElement('div')
      applyDomAttrs(optEl, api.getOptionProps(opt, idx))
      optEl.textContent = opt.label
      optEl.addEventListener('mouseenter', () => {
        if (!opt.disabled) {
          this.highlightedIndex = idx
          this.render()
        }
      })
      optEl.addEventListener('click', () => {
        if (!opt.disabled)
          this.choose(opt.value)
      })
      contentEl.append(optEl)
    })

    rootEl.append(triggerEl, contentEl)
    this.container.replaceChildren(rootEl)
    if (restoreTriggerFocus)
      triggerEl.focus()
  }
}

// ---------------------------------------------------------------------------
// <tx-dialog>
// ---------------------------------------------------------------------------
export class TxDialogElement extends TxElement {
  static observedAttributes = ['id', 'open', 'title', 'description', 'surface']
  private readonly generatedId = createTxId('dialog')
  private wasOpen = false
  private previouslyFocused: HTMLElement | null = null

  private restoreFocus(): void {
    const target = this.previouslyFocused
    this.previouslyFocused = null
    if (target && target.isConnected && typeof target.focus === 'function')
      target.focus()
  }

  private close(): void {
    this.removeAttribute('open')
    emitCustomEvent(this, 'tx-close', { open: false })
  }

  private rootEl: HTMLDivElement | null = null
  private backdropEl: HTMLDivElement | null = null
  private panelEl: HTMLDivElement | null = null
  private titleEl: HTMLHeadingElement | null = null
  private descEl: HTMLParagraphElement | null = null
  private slotEl: HTMLSlotElement | null = null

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

    const api = connectDialog(
      {
        id: this.getStrAttr('id') ?? this.generatedId,
        open,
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
          if (handleDialogKeyDown(event.key, this.getBoolAttr('open')).shouldClose) {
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

// ---------------------------------------------------------------------------
// <tx-empty-state> + Layout Kit + Typography
// ---------------------------------------------------------------------------
export class TxEmptyStateElement extends TxElement {
  static observedAttributes = ['title', 'description']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const rootEl = doc.createElement('div')
    applyDomAttrs(rootEl, connectEmptyState().rootProps)
    const title = this.getStrAttr('title')
    const description = this.getStrAttr('description')
    if (title) {
      const h3 = doc.createElement('h3')
      h3.setAttribute('data-tx-component', 'heading')
      h3.setAttribute('data-level', '3')
      h3.textContent = title
      rootEl.append(h3)
    }
    if (description) {
      const p = doc.createElement('p')
      p.setAttribute('data-tx-component', 'text')
      p.setAttribute('data-size', 'sm')
      p.setAttribute('data-tone', 'neutral')
      p.textContent = description
      rootEl.append(p)
    }
    rootEl.append(doc.createElement('slot'))
    this.container.replaceChildren(rootEl)
  }
}

export class TxPageElement extends TxElement {
  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const el = doc.createElement('main')
    applyDomAttrs(el, connectPage().rootProps)
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export class TxPageHeaderElement extends TxElement {
  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const el = doc.createElement('header')
    applyDomAttrs(el, connectPageHeader().rootProps)
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export class TxSectionElement extends TxElement {
  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const el = doc.createElement('section')
    applyDomAttrs(el, connectSection().rootProps)
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export class TxGridElement extends TxElement {
  static observedAttributes = ['cols', 'gap']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const rawCols = Number(this.getAttribute('cols') ?? '1')
    const api = connectGrid({
      cols: Number.isFinite(rawCols) && rawCols > 0 ? rawCols : 1,
      gap: this.getStrAttr<TxSpace>('gap'),
    })
    const el = doc.createElement('div')
    applyDomAttrs(el, api.rootProps)
    el.style.setProperty('--tx-grid-cols', String(api.cols))
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export class TxStackElement extends TxElement {
  static observedAttributes = ['direction', 'gap']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const el = doc.createElement('div')
    applyDomAttrs(
      el,
      connectStack({
        direction: this.getStrAttr<'vertical' | 'horizontal'>('direction'),
        gap: this.getStrAttr<TxSpace>('gap'),
      }).rootProps,
    )
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export class TxHeadingElement extends TxElement {
  static observedAttributes = ['level']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const raw = Number(this.getAttribute('level') ?? '2')
    const level: 1 | 2 | 3 = raw === 1 ? 1 : raw === 3 ? 3 : 2
    const api = connectHeading({ level })
    const el = doc.createElement(`h${api.level}`)
    applyDomAttrs(el, api.rootProps)
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export class TxTextElement extends TxElement {
  static observedAttributes = ['size', 'tone']

  protected render(): void {
    const doc = this.ownerDocument ?? globalThis.document
    const el = doc.createElement('p')
    applyDomAttrs(
      el,
      connectText({
        size: this.getStrAttr<'xs' | 'sm' | 'md'>('size'),
        tone: this.getStrAttr<TxTone>('tone'),
      }).rootProps,
    )
    el.append(doc.createElement('slot'))
    this.container.replaceChildren(el)
  }
}

export const TX_V1_ELEMENTS: Readonly<Record<string, CustomElementConstructor>> = {
  'tx-surface-provider': TxSurfaceProviderElement,
  'tx-button': TxButtonElement,
  'tx-card': TxCardElement,
  'tx-input': TxInputElement,
  'tx-field': TxFieldElement,
  'tx-switch': TxSwitchElement,
  'tx-tabs': TxTabsElement,
  'tx-select': TxSelectElement,
  'tx-dialog': TxDialogElement,
  'tx-empty-state': TxEmptyStateElement,
  'tx-page': TxPageElement,
  'tx-page-header': TxPageHeaderElement,
  'tx-section': TxSectionElement,
  'tx-grid': TxGridElement,
  'tx-stack': TxStackElement,
  'tx-heading': TxHeadingElement,
  'tx-text': TxTextElement,
  ...TX_V1_PHASE2_ELEMENTS,
  ...TX_V1_PHASE2B_ELEMENTS,
}

export function registerTuffexV1Elements(registry: CustomElementRegistry | undefined = globalThis.customElements): void {
  if (!registry)
    return
  for (const [tag, ctor] of Object.entries(TX_V1_ELEMENTS)) {
    if (!registry.get(tag))
      registry.define(tag, ctor)
  }
}
