import type {
  AccordionItemSpec,
  BreadcrumbItemSpec,
  RadioItemSpec,
  StandardSchemaV1,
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
import type { FormEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react'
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
  validateStandardSchema,
} from '@talex-touch/tuffex-v1-machines'
import { createElement, useEffect, useId, useRef, useState } from 'react'
import { toReactProps } from './adapter.js'
import { useTxFieldContext, useTxSurface } from './context.js'

// ---------------------------------------------------------------------------
// TxTextarea
// ---------------------------------------------------------------------------
export interface TxTextareaProps {
  id?: string
  name?: string
  value?: string
  defaultValue?: string
  size?: TxSize
  rows?: number
  resize?: TxTextareaResize
  validation?: TxValidationState
  disabled?: boolean
  readonly?: boolean
  required?: boolean
  placeholder?: string
  ariaLabel?: string
  className?: string
  onChange?: (value: string) => void
}

export function TxTextarea(props: TxTextareaProps) {
  const fieldCtx = useTxFieldContext()
  const [innerValue, setInnerValue] = useState(props.defaultValue ?? '')
  const currentValue = props.value !== undefined ? props.value : innerValue

  const api = connectTextarea({
    id: props.id ?? fieldCtx?.controlId,
    name: props.name,
    size: props.size,
    rows: props.rows,
    resize: props.resize,
    validation: props.validation ?? fieldCtx?.validation,
    disabled: props.disabled,
    readonly: props.readonly,
    required: props.required,
    placeholder: props.placeholder,
    describedBy: fieldCtx?.describedBy,
    ariaLabel: props.ariaLabel,
  })

  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('textarea', {
      ...toReactProps(api.controlProps),
      value: currentValue,
      onChange: (event: FormEvent<HTMLTextAreaElement>) => {
        const next = event.currentTarget.value
        setInnerValue(next)
        props.onChange?.(next)
      },
    }),
  )
}

// ---------------------------------------------------------------------------
// TxCheckbox
// ---------------------------------------------------------------------------
export interface TxCheckboxProps {
  id?: string
  checked?: TxCheckboxState
  defaultChecked?: TxCheckboxState
  disabled?: boolean
  required?: boolean
  size?: TxSize
  ariaLabel?: string
  className?: string
  children?: ReactNode
  onChange?: (checked: boolean) => void
}

export function TxCheckbox(props: TxCheckboxProps) {
  const fieldCtx = useTxFieldContext()
  const [innerChecked, setInnerChecked] = useState<TxCheckboxState>(props.defaultChecked ?? false)
  const current = props.checked !== undefined ? props.checked : innerChecked

  const api = connectCheckbox({
    id: props.id ?? fieldCtx?.controlId,
    checked: current,
    disabled: props.disabled,
    required: props.required,
    size: props.size,
    ariaLabel: props.ariaLabel,
    describedBy: fieldCtx?.describedBy,
  })

  const toggle = () => {
    if (props.disabled)
      return
    const next = current === 'indeterminate' ? true : !current
    setInnerChecked(next)
    props.onChange?.(next)
  }

  return createElement(
    'span',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'button',
      {
        ...toReactProps(api.controlProps),
        onClick: toggle,
        onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
          const res = handleCheckboxKeyDown(event.key, { checked: current, disabled: props.disabled })
          if (res.toggled) {
            event.preventDefault()
            setInnerChecked(res.nextChecked)
            props.onChange?.(res.nextChecked)
          }
        },
      },
      createElement(
        'span',
        toReactProps(api.indicatorProps),
        api.state === 'checked' ? '✓' : api.state === 'indeterminate' ? '−' : '',
      ),
    ),
    props.children ? createElement('span', { 'data-tx-part': 'label' }, props.children) : null,
  )
}

// ---------------------------------------------------------------------------
// TxRadioGroup
// ---------------------------------------------------------------------------
export interface TxRadioGroupProps {
  id?: string
  items: readonly RadioItemSpec[]
  value?: string
  defaultValue?: string
  orientation?: 'horizontal' | 'vertical'
  disabled?: boolean
  ariaLabel?: string
  className?: string
  onChange?: (value: string) => void
}

export function TxRadioGroup(props: TxRadioGroupProps) {
  const reactId = useId()
  const [innerValue, setInnerValue] = useState(
    () => props.defaultValue ?? props.items.find(i => !i.disabled)?.value ?? '',
  )
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const pendingFocusRef = useRef<string | null>(null)
  const currentValue = props.value !== undefined ? props.value : innerValue

  const api = connectRadioGroup({
    id: props.id ?? `tx-radio-${reactId.replace(/:/g, '')}`,
    items: props.items,
    value: currentValue,
    orientation: props.orientation,
    disabled: props.disabled,
    ariaLabel: props.ariaLabel,
  })

  useEffect(() => {
    const target = pendingFocusRef.current
    if (!target)
      return
    pendingFocusRef.current = null
    if (api.selectedValue === target)
      itemRefs.current.get(target)?.focus()
  })

  const select = (next: string, moveFocus = false) => {
    if (props.disabled)
      return
    if (moveFocus)
      pendingFocusRef.current = next
    setInnerValue(next)
    props.onChange?.(next)
  }

  return createElement(
    'div',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        const next = handleRadioGroupKeyDown(event.key, props.items, api.selectedValue, props.disabled)
        if (next) {
          event.preventDefault()
          select(next, true)
        }
      },
    },
    props.items.map(item =>
      createElement(
        'button',
        {
          ...toReactProps(api.getItemProps(item)),
          key: item.value,
          ref: (el: HTMLButtonElement | null) => {
            if (el)
              itemRefs.current.set(item.value, el)
            else
              itemRefs.current.delete(item.value)
          },
          onClick: () => {
            if (!item.disabled && !props.disabled)
              select(item.value)
          },
        },
        createElement('span', { 'data-tx-part': 'indicator', 'aria-hidden': 'true' }),
        createElement('span', { 'data-tx-part': 'label' }, item.label),
      ),
    ),
  )
}

// ---------------------------------------------------------------------------
// TxSlider
// ---------------------------------------------------------------------------
export interface TxSliderProps {
  id?: string
  value?: number
  defaultValue?: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  ariaLabel?: string
  className?: string
  onChange?: (value: number) => void
}

export function TxSlider(props: TxSliderProps) {
  const fieldCtx = useTxFieldContext()
  const [innerValue, setInnerValue] = useState(props.defaultValue ?? props.min ?? 0)
  const current = props.value !== undefined ? props.value : innerValue

  const api = connectSlider({
    id: props.id ?? fieldCtx?.controlId,
    value: current,
    min: props.min,
    max: props.max,
    step: props.step,
    disabled: props.disabled,
    ariaLabel: props.ariaLabel,
    describedBy: fieldCtx?.describedBy,
  })

  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'div',
      toReactProps(api.trackProps),
      createElement('div', { ...toReactProps(api.rangeProps), style: { width: `${api.percent}%` } }),
      createElement('div', {
        ...toReactProps(api.thumbProps),
        style: { insetInlineStart: `${api.percent}%` },
        onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
          const res = handleSliderKeyDown(event.key, {
            value: api.value,
            min: api.min,
            max: api.max,
            step: api.step,
            disabled: props.disabled,
          })
          if (res.handled) {
            event.preventDefault()
            setInnerValue(res.nextValue)
            props.onChange?.(res.nextValue)
          }
        },
      }),
    ),
  )
}

// ---------------------------------------------------------------------------
// TxPinInput
// ---------------------------------------------------------------------------
export interface TxPinInputProps {
  id?: string
  length?: number
  value?: string
  defaultValue?: string
  mask?: boolean
  disabled?: boolean
  ariaLabel?: string
  className?: string
  onChange?: (value: string) => void
  onComplete?: (value: string) => void
}

export function TxPinInput(props: TxPinInputProps) {
  const reactId = useId()
  const [innerValue, setInnerValue] = useState(props.defaultValue ?? '')
  const cellRefs = useRef<Array<HTMLInputElement | null>>([])
  const currentValue = props.value !== undefined ? props.value : innerValue

  const api = connectPinInput({
    id: props.id ?? `tx-pin-${reactId.replace(/:/g, '')}`,
    length: props.length,
    value: currentValue,
    mask: props.mask,
    disabled: props.disabled,
    ariaLabel: props.ariaLabel,
  })

  const commit = (nextValue: string, nextFocusIndex: number, completed: boolean) => {
    setInnerValue(nextValue)
    props.onChange?.(nextValue)
    if (completed)
      props.onComplete?.(nextValue)
    cellRefs.current[nextFocusIndex]?.focus()
  }

  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    api.cells.map((cellVal, idx) =>
      createElement('input', {
        ...toReactProps(api.getCellProps(idx)),
        key: idx,
        ref: (el: HTMLInputElement | null) => {
          cellRefs.current[idx] = el
        },
        value: cellVal,
        onChange: (event: FormEvent<HTMLInputElement>) => {
          const res = applyPinInputChar(currentValue, idx, event.currentTarget.value, api.length)
          commit(res.nextValue, res.nextFocusIndex, res.completed)
        },
        onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
          const res = handlePinInputKeyDown(event.key, idx, currentValue, api.length, props.disabled)
          if (res.handled) {
            event.preventDefault()
            if (res.nextValue !== undefined) {
              setInnerValue(res.nextValue)
              props.onChange?.(res.nextValue)
            }
            if (res.nextFocusIndex !== undefined)
              cellRefs.current[res.nextFocusIndex]?.focus()
          }
        },
      }),
    ),
  )
}

// ---------------------------------------------------------------------------
// TxForm (Standard Schema v1 orchestrator)
// ---------------------------------------------------------------------------
export interface TxFormProps<TInput = Record<string, unknown>, TOutput = TInput> {
  id?: string
  schema?: StandardSchemaV1<TInput, TOutput>
  values?: TInput
  disabled?: boolean
  className?: string
  children?: ReactNode
  onSubmit?: (value: TOutput) => void
  onValidationError?: (fieldErrors: Record<string, string>) => void
}

export function TxForm<TInput = Record<string, unknown>, TOutput = TInput>(props: TxFormProps<TInput, TOutput>) {
  const api = connectForm({ id: props.id, disabled: props.disabled })
  return createElement(
    'form',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onSubmit: async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (props.disabled)
          return
        if (props.schema) {
          const result = await validateStandardSchema(props.schema, props.values)
          if (result.ok)
            props.onSubmit?.(result.value)
          else
            props.onValidationError?.(result.fieldErrors)
        }
        else {
          props.onSubmit?.(props.values as unknown as TOutput)
        }
      },
    },
    props.children,
  )
}

// ---------------------------------------------------------------------------
// Display & Feedback: Badge, Tag, Alert, Progress, Spinner, Skeleton, Avatar, Divider, AppShell
// ---------------------------------------------------------------------------
export interface TxBadgeProps {
  tone?: TxTone
  variant?: Extract<TxVariant, 'solid' | 'soft' | 'outline'>
  size?: Extract<TxSize, 'xs' | 'sm' | 'md'>
  dot?: boolean
  className?: string
  children?: ReactNode
}

export function TxBadge(props: TxBadgeProps) {
  const api = connectBadge(props)
  return createElement(
    'span',
    { ...toReactProps(api.rootProps), className: props.className },
    props.dot ? createElement('span', toReactProps(api.dotProps)) : null,
    props.children,
  )
}

export interface TxTagProps {
  tone?: TxTone
  variant?: Extract<TxVariant, 'solid' | 'soft' | 'outline'>
  size?: Extract<TxSize, 'xs' | 'sm' | 'md'>
  removable?: boolean
  removeLabel?: string
  className?: string
  children?: ReactNode
  onRemove?: () => void
}

export function TxTag(props: TxTagProps) {
  const api = connectTag(props)
  return createElement(
    'span',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('span', { 'data-tx-part': 'label' }, props.children),
    props.removable
      ? createElement('button', { ...toReactProps(api.closeProps), onClick: props.onRemove }, '×')
      : null,
  )
}

export interface TxAlertProps {
  tone?: TxTone
  title?: string
  description?: string
  dismissible?: boolean
  dismissLabel?: string
  className?: string
  children?: ReactNode
  onDismiss?: () => void
}

export function TxAlert(props: TxAlertProps) {
  const api = connectAlert(props)
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'div',
      null,
      props.title ? createElement('p', toReactProps(api.titleProps), props.title) : null,
      props.description ? createElement('p', toReactProps(api.descriptionProps), props.description) : null,
      props.children,
    ),
    props.dismissible
      ? createElement('button', { ...toReactProps(api.closeProps), onClick: props.onDismiss }, '×')
      : null,
  )
}

export interface TxProgressProps {
  value?: number
  max?: number
  indeterminate?: boolean
  tone?: TxTone
  size?: Extract<TxSize, 'xs' | 'sm' | 'md'>
  ariaLabel?: string
  className?: string
}

export function TxProgress(props: TxProgressProps) {
  const api = connectProgress(props)
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'div',
      toReactProps(api.trackProps),
      createElement('div', {
        ...toReactProps(api.indicatorProps),
        style: api.percent !== undefined ? { width: `${api.percent}%` } : { width: '40%' },
      }),
    ),
  )
}

export interface TxSpinnerProps {
  size?: TxSize
  tone?: TxTone
  ariaLabel?: string
  className?: string
}

export function TxSpinner(props: TxSpinnerProps) {
  const api = connectSpinner(props)
  return createElement(
    'span',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('span', toReactProps(api.ringProps)),
  )
}

export function TxSkeleton({ shape, className }: { shape?: TxSkeletonShape, className?: string }) {
  return createElement('span', { ...toReactProps(connectSkeleton({ shape }).rootProps), className })
}

export interface TxAvatarProps {
  name?: string
  src?: string
  alt?: string
  size?: TxSize
  status?: TxAvatarStatus
  className?: string
}

export function TxAvatar(props: TxAvatarProps) {
  const [imgError, setImgError] = useState(false)
  const api = connectAvatar(props)
  return createElement(
    'span',
    { ...toReactProps(api.rootProps), className: props.className },
    props.src && !imgError
      ? createElement('img', { ...toReactProps(api.imageProps), onError: () => setImgError(true) })
      : createElement('span', toReactProps(api.fallbackProps), api.initials),
    props.status ? createElement('span', toReactProps(api.statusProps)) : null,
  )
}

export function TxDivider({ orientation, spacing, className }: { orientation?: 'horizontal' | 'vertical', spacing?: TxSpace, className?: string }) {
  return createElement('div', { ...toReactProps(connectDivider({ orientation, spacing }).rootProps), className })
}

export interface TxAppShellProps {
  sidebarCollapsed?: boolean
  sidebarLabel?: string
  asideLabel?: string
  header?: ReactNode
  sidebar?: ReactNode
  aside?: ReactNode
  className?: string
  children?: ReactNode
}

export function TxAppShell(props: TxAppShellProps) {
  const api = connectAppShell({
    sidebarCollapsed: props.sidebarCollapsed,
    hasAside: Boolean(props.aside),
    sidebarLabel: props.sidebarLabel,
    asideLabel: props.asideLabel,
  })
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    props.header ? createElement('header', toReactProps(api.headerProps), props.header) : null,
    props.sidebar ? createElement('nav', toReactProps(api.sidebarProps), props.sidebar) : null,
    createElement('main', toReactProps(api.mainProps), props.children),
    props.aside ? createElement('aside', toReactProps(api.asideProps), props.aside) : null,
  )
}

// ---------------------------------------------------------------------------
// Navigation & Overlays: Accordion, Breadcrumb, Drawer, Popover, Tooltip
// ---------------------------------------------------------------------------
export interface TxAccordionProps {
  id?: string
  items: readonly AccordionItemSpec[]
  value?: readonly string[]
  defaultValue?: readonly string[]
  multiple?: boolean
  collapsible?: boolean
  className?: string
  onChange?: (value: string[]) => void
}

export function TxAccordion(props: TxAccordionProps) {
  const reactId = useId()
  const [innerValue, setInnerValue] = useState<string[]>(() => [...(props.defaultValue ?? [])])
  const triggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const currentValue = props.value ?? innerValue

  const api = connectAccordion({
    id: props.id ?? `tx-acc-${reactId.replace(/:/g, '')}`,
    items: props.items,
    value: currentValue,
    multiple: props.multiple,
    collapsible: props.collapsible,
  })

  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    props.items.map(item =>
      createElement(
        'div',
        { ...toReactProps(api.getItemProps(item)), key: item.value },
        createElement(
          'button',
          {
            ...toReactProps(api.getTriggerProps(item)),
            ref: (el: HTMLButtonElement | null) => {
              if (el)
                triggerRefs.current.set(item.value, el)
              else
                triggerRefs.current.delete(item.value)
            },
            onClick: () => {
              if (item.disabled)
                return
              const next = toggleAccordionValue(currentValue, item.value, {
                multiple: props.multiple,
                collapsible: props.collapsible,
              })
              setInnerValue(next)
              props.onChange?.(next)
            },
            onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
              const target = handleAccordionKeyDown(event.key, props.items, item.value)
              if (target) {
                event.preventDefault()
                triggerRefs.current.get(target)?.focus()
              }
            },
          },
          item.title,
        ),
        createElement('div', toReactProps(api.getContentProps(item)), item.content ?? null),
      ),
    ),
  )
}

export interface TxBreadcrumbProps {
  items: readonly BreadcrumbItemSpec[]
  separator?: string
  ariaLabel?: string
  className?: string
}

export function TxBreadcrumb(props: TxBreadcrumbProps) {
  const api = connectBreadcrumb({ items: props.items, ariaLabel: props.ariaLabel })
  const sep = props.separator ?? '/'
  return createElement(
    'nav',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'ol',
      toReactProps(api.listProps),
      props.items.map((item, idx) =>
        createElement(
          'li',
          { ...toReactProps(api.getItemProps(idx)), key: item.value ?? item.label },
          idx < props.items.length - 1 && item.href
            ? createElement('a', toReactProps(api.getLinkProps(item, idx)), item.label)
            : createElement('span', toReactProps(api.getLinkProps(item, idx)), item.label),
          idx < props.items.length - 1 ? createElement('span', toReactProps(api.separatorProps), sep) : null,
        ),
      ),
    ),
  )
}

export interface TxDrawerProps {
  id?: string
  open: boolean
  placement?: TxDrawerPlacement
  title?: string
  description?: string
  surface?: TxSurface
  className?: string
  children?: ReactNode
  onClose?: () => void
}

export function TxDrawer(props: TxDrawerProps) {
  const reactId = useId()
  const surfaceConfig = useTxSurface()
  const panelRef = useRef<HTMLDivElement | null>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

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

  useEffect(() => {
    return () => {
      const prev = openerRef.current
      openerRef.current = null
      if (wasOpenRef.current && prev && prev.isConnected)
        prev.focus()
    }
  }, [])

  const api = connectDrawer(
    {
      id: props.id ?? `tx-drawer-${reactId.replace(/:/g, '')}`,
      open: props.open,
      placement: props.placement,
      surface: props.surface,
      hasTitle: Boolean(props.title),
      hasDescription: Boolean(props.description),
    },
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
            onClick: (event: MouseEvent<HTMLDivElement>) => {
              if (event.target === event.currentTarget)
                props.onClose?.()
            },
            onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
              if (handleDrawerKeyDown(event.key, props.open).shouldClose) {
                event.preventDefault()
                props.onClose?.()
                return
              }
              const domRoot = (panelRef.current?.getRootNode?.() ?? globalThis.document) as Document | ShadowRoot | null
              trapDialogTabKey(event, panelRef.current, getDeepActiveElement(domRoot))
            },
          },
          createElement(
            'div',
            { ...toReactProps(api.panelProps), ref: panelRef },
            props.title ? createElement('h2', toReactProps(api.titleProps), props.title) : null,
            props.description ? createElement('p', toReactProps(api.descriptionProps), props.description) : null,
            props.children,
          ),
        )
      : null,
  )
}

export interface TxPopoverProps {
  id?: string
  open?: boolean
  defaultOpen?: boolean
  triggerLabel?: string
  surface?: TxSurface
  disabled?: boolean
  className?: string
  children?: ReactNode
  onOpenChange?: (open: boolean) => void
}

export function TxPopover(props: TxPopoverProps) {
  const reactId = useId()
  const surfaceConfig = useTxSurface()
  const [innerOpen, setInnerOpen] = useState(props.defaultOpen ?? false)
  const open = props.open !== undefined ? props.open : innerOpen

  const setOpen = (next: boolean) => {
    setInnerOpen(next)
    props.onOpenChange?.(next)
  }

  const api = connectPopover(
    {
      id: props.id ?? `tx-popover-${reactId.replace(/:/g, '')}`,
      open,
      surface: props.surface,
      disabled: props.disabled,
    },
    surfaceConfig,
  )

  return createElement(
    'div',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (handlePopoverKeyDown(event.key, open).shouldClose) {
          event.preventDefault()
          setOpen(false)
        }
      },
    },
    createElement(
      'button',
      {
        ...toReactProps(api.triggerProps),
        onClick: () => {
          if (!props.disabled)
            setOpen(!open)
        },
      },
      props.triggerLabel ?? 'Open',
    ),
    createElement('div', toReactProps(api.contentProps), props.children),
  )
}

export interface TxTooltipProps {
  id?: string
  content: string
  open?: boolean
  surface?: TxSurface
  className?: string
  children?: ReactNode
}

export function TxTooltip(props: TxTooltipProps) {
  const reactId = useId()
  const surfaceConfig = useTxSurface()
  const [innerOpen, setInnerOpen] = useState(false)
  const open = props.open !== undefined ? props.open : innerOpen

  const api = connectTooltip(
    {
      id: props.id ?? `tx-tooltip-${reactId.replace(/:/g, '')}`,
      open,
      surface: props.surface,
    },
    surfaceConfig,
  )

  return createElement(
    'span',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onMouseEnter: () => setInnerOpen(true),
      onMouseLeave: () => setInnerOpen(false),
      onFocus: () => setInnerOpen(true),
      onBlur: () => setInnerOpen(false),
      onKeyDown: (event: KeyboardEvent<HTMLSpanElement>) => {
        if (handleTooltipKeyDown(event.key, open).shouldClose) {
          event.preventDefault()
          setInnerOpen(false)
        }
      },
    },
    createElement('span', toReactProps(api.triggerProps), props.children),
    createElement('span', toReactProps(api.contentProps), props.content),
  )
}
