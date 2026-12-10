import type {
  ButtonMachineProps,
  CardMachineProps,
  SelectOptionSpec,
  TabItemSpec,
  TxFieldLayout,
  TxSize,
  TxSpace,
  TxSurface,
  TxTone,
  TxValidationState,
} from '@talex-touch/tuffex-v1-machines'
import type { ChangeEvent, CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from 'react'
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
  focusDialogContainer,
  getDeepActiveElement,
  handleDialogKeyDown,
  handleSelectKeyDown,
  handleSwitchKeyDown,
  handleTabsKeyDown,
  trapDialogTabKey,
} from '@talex-touch/tuffex-v1-machines'
import { createElement, useEffect, useId, useMemo, useRef, useState } from 'react'
import { toReactProps } from './adapter.js'
import { TxFieldContext, useTxFieldContext, useTxSurface } from './context.js'

export interface TxButtonProps extends ButtonMachineProps {
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void
  className?: string
  children?: ReactNode
}

export function TxButton({ onClick, className, children, ...machineProps }: TxButtonProps) {
  const api = connectButton(machineProps)
  return createElement(
    'button',
    { ...toReactProps(api.rootProps), className, onClick },
    children,
  )
}

export interface TxCardProps extends CardMachineProps {
  as?: 'div' | 'section' | 'article'
  className?: string
  children?: ReactNode
}

export function TxCard({ as = 'div', className, children, ...machineProps }: TxCardProps) {
  const surfaceConfig = useTxSurface()
  const api = connectCard(machineProps, surfaceConfig)
  return createElement(as, { ...toReactProps(api.rootProps), className }, children)
}

export interface TxInputProps {
  id?: string
  name?: string
  type?: string
  value?: string
  defaultValue?: string
  size?: TxSize
  validation?: TxValidationState
  placeholder?: string
  disabled?: boolean
  readonly?: boolean
  required?: boolean
  describedBy?: string
  ariaLabel?: string
  onChange?: (value: string) => void
  className?: string
}

export function TxInput(props: TxInputProps) {
  const fieldCtx = useTxFieldContext()
  const [innerValue, setInnerValue] = useState(props.defaultValue ?? '')
  const currentValue = props.value !== undefined ? props.value : innerValue

  const api = connectInput({
    id: props.id ?? fieldCtx?.controlId,
    name: props.name,
    type: props.type,
    size: props.size,
    validation: props.validation ?? fieldCtx?.validation ?? 'default',
    placeholder: props.placeholder,
    disabled: props.disabled,
    readonly: props.readonly,
    required: props.required,
    describedBy: props.describedBy ?? fieldCtx?.describedBy,
    ariaLabel: props.ariaLabel,
  })

  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement('input', {
      ...toReactProps(api.controlProps),
      value: currentValue,
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const next = event.target.value
        setInnerValue(next)
        props.onChange?.(next)
      },
    }),
  )
}

export interface TxFieldProps {
  id?: string
  label?: string
  hint?: string
  error?: string
  layout?: TxFieldLayout
  validation?: TxValidationState
  required?: boolean
  className?: string
  children?: ReactNode
}

export function TxField(props: TxFieldProps) {
  const reactId = useId()
  const resolvedId = props.id ?? `tx-field-${reactId.replace(/:/g, '')}`
  const api = connectField({
    id: resolvedId,
    layout: props.layout,
    hasHint: Boolean(props.hint),
    error: props.error,
    validation: props.validation,
    required: props.required,
  })

  const ctxValue = useMemo(
    () => ({
      controlId: api.ids.controlId,
      validation: api.validation,
      describedBy: api.describedBy,
    }),
    [api.ids.controlId, api.validation, api.describedBy],
  )

  return createElement(
    TxFieldContext.Provider,
    { value: ctxValue },
    createElement(
      'div',
      { ...toReactProps(api.rootProps), className: props.className },
      props.label ? createElement('label', toReactProps(api.labelProps), props.label) : null,
      props.children,
      props.hint ? createElement('p', toReactProps(api.hintProps), props.hint) : null,
      props.error ? createElement('p', toReactProps(api.errorProps), props.error) : null,
    ),
  )
}

export interface TxSwitchProps {
  id?: string
  checked?: boolean
  defaultChecked?: boolean
  disabled?: boolean
  ariaLabel?: string
  ariaLabelledBy?: string
  describedBy?: string
  onChange?: (checked: boolean) => void
  className?: string
}

export function TxSwitch(props: TxSwitchProps) {
  const fieldCtx = useTxFieldContext()
  const [innerChecked, setInnerChecked] = useState(Boolean(props.defaultChecked))
  const current = props.checked !== undefined ? props.checked : innerChecked

  const api = connectSwitch({
    id: props.id ?? fieldCtx?.controlId,
    checked: current,
    disabled: props.disabled,
    ariaLabel: props.ariaLabel,
    ariaLabelledBy: props.ariaLabelledBy,
    describedBy: props.describedBy ?? fieldCtx?.describedBy,
  })

  const commit = (next: boolean) => {
    setInnerChecked(next)
    props.onChange?.(next)
  }

  return createElement(
    'button',
    {
      ...toReactProps(api.rootProps),
      className: props.className,
      onClick: () => {
        if (!props.disabled)
          commit(!current)
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        const res = handleSwitchKeyDown(event.key, { checked: current, disabled: props.disabled })
        if (res.toggled) {
          event.preventDefault()
          commit(res.nextChecked)
        }
      },
    },
    createElement('span', toReactProps(api.thumbProps)),
  )
}

export interface TxTabsProps {
  id?: string
  items: readonly TabItemSpec[]
  value?: string
  defaultValue?: string
  orientation?: 'horizontal' | 'vertical'
  onChange?: (value: string) => void
  renderPanel?: (item: TabItemSpec, active: boolean) => ReactNode
  className?: string
}

export function TxTabs(props: TxTabsProps) {
  const reactId = useId()
  const resolvedId = props.id ?? `tx-tabs-${reactId.replace(/:/g, '')}`
  const [innerValue, setInnerValue] = useState(
    () => props.defaultValue ?? props.items.find(i => !i.disabled)?.value ?? '',
  )
  const triggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const pendingFocusRef = useRef<string | null>(null)
  const currentValue = props.value !== undefined ? props.value : innerValue

  const api = connectTabs({
    id: resolvedId,
    items: props.items,
    value: currentValue,
    orientation: props.orientation,
  })

  useEffect(() => {
    const target = pendingFocusRef.current
    if (!target)
      return
    pendingFocusRef.current = null
    if (api.activeValue === target)
      triggerRefs.current.get(api.activeValue)?.focus()
  })

  const selectTab = (next: string, moveFocus = false) => {
    if (moveFocus)
      pendingFocusRef.current = next
    setInnerValue(next)
    props.onChange?.(next)
  }

  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'div',
      {
        ...toReactProps(api.listProps),
        onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
          const next = handleTabsKeyDown(event.key, props.items, api.activeValue, props.orientation)
          if (next) {
            event.preventDefault()
            selectTab(next, true)
          }
        },
      },
      props.items.map(item =>
        createElement(
          'button',
          {
            ...toReactProps(api.getTriggerProps(item)),
            key: item.value,
            ref: (el: HTMLButtonElement | null) => {
              if (el)
                triggerRefs.current.set(item.value, el)
              else
                triggerRefs.current.delete(item.value)
            },
            onClick: () => {
              if (!item.disabled)
                selectTab(item.value)
            },
          },
          item.label,
        ),
      ),
    ),
    ...props.items.map(item =>
      createElement(
        'div',
        {
          ...toReactProps(api.getPanelProps(item)),
          key: `panel-${item.value}`,
        },
        props.renderPanel ? props.renderPanel(item, item.value === api.activeValue) : item.label,
      ),
    ),
  )
}

export interface TxSelectProps {
  id?: string
  options: readonly SelectOptionSpec[]
  value?: string
  defaultValue?: string
  placeholder?: string
  disabled?: boolean
  surface?: TxSurface
  ariaLabel?: string
  onChange?: (value: string) => void
  className?: string
}

export function TxSelect(props: TxSelectProps) {
  const surfaceConfig = useTxSurface()
  const reactId = useId()
  const resolvedId = props.id ?? `tx-select-${reactId.replace(/:/g, '')}`
  const [innerValue, setInnerValue] = useState(props.defaultValue)
  const [open, setOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const currentValue = props.value !== undefined ? props.value : innerValue

  const choose = (val: string) => {
    setInnerValue(val)
    setOpen(false)
    props.onChange?.(val)
  }

  const api = connectSelect(
    {
      id: resolvedId,
      options: props.options,
      value: currentValue,
      open,
      highlightedIndex,
      placeholder: props.placeholder,
      disabled: props.disabled,
      surface: props.surface,
      ariaLabel: props.ariaLabel,
    },
    surfaceConfig,
  )

  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    createElement(
      'button',
      {
        ...toReactProps(api.triggerProps),
        onClick: () => {
          if (props.disabled)
            return
          const nextOpen = !open
          setOpen(nextOpen)
          if (nextOpen) {
            const idx = props.options.findIndex(o => o.value === currentValue && !o.disabled)
            setHighlightedIndex(idx >= 0 ? idx : props.options.findIndex(o => !o.disabled))
          }
        },
        onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
          const res = handleSelectKeyDown(
            event.key,
            { open, highlightedIndex, value: currentValue, disabled: props.disabled },
            props.options,
          )
          if (res.handled) {
            event.preventDefault()
            setOpen(res.open)
            setHighlightedIndex(res.highlightedIndex)
            if (res.selectedValue !== undefined)
              choose(res.selectedValue)
          }
        },
      },
      api.displayLabel,
    ),
    createElement(
      'div',
      toReactProps(api.contentProps),
      props.options.map((opt, idx) =>
        createElement(
          'div',
          {
            ...toReactProps(api.getOptionProps(opt, idx)),
            key: opt.value,
            onMouseEnter: () => {
              if (!opt.disabled)
                setHighlightedIndex(idx)
            },
            onClick: () => {
              if (!opt.disabled)
                choose(opt.value)
            },
          },
          opt.label,
        ),
      ),
    ),
  )
}

export interface TxDialogProps {
  id?: string
  open: boolean
  title?: string
  description?: string
  surface?: TxSurface
  onClose?: () => void
  className?: string
  children?: ReactNode
}

export function TxDialog(props: TxDialogProps) {
  const surfaceConfig = useTxSurface()
  const reactId = useId()
  const resolvedId = props.id ?? `tx-dialog-${reactId.replace(/:/g, '')}`
  const panelRef = useRef<HTMLDivElement | null>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!props.open)
      return
    const doc = globalThis.document
    if (doc?.activeElement instanceof globalThis.HTMLElement)
      previouslyFocusedRef.current = doc.activeElement
    focusDialogContainer(panelRef.current)
    return () => {
      const target = previouslyFocusedRef.current
      previouslyFocusedRef.current = null
      if (target && target.isConnected && typeof target.focus === 'function')
        target.focus()
    }
  }, [props.open])

  const api = connectDialog(
    {
      id: resolvedId,
      open: props.open,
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
              if (handleDialogKeyDown(event.key, props.open).shouldClose) {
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

export interface TxEmptyStateProps {
  title?: string
  description?: string
  className?: string
  children?: ReactNode
}

export function TxEmptyState(props: TxEmptyStateProps) {
  const api = connectEmptyState()
  return createElement(
    'div',
    { ...toReactProps(api.rootProps), className: props.className },
    props.title ? createElement('h3', { 'data-tx-component': 'heading', 'data-level': '3' }, props.title) : null,
    props.description ? createElement('p', { 'data-tx-component': 'text', 'data-size': 'sm', 'data-tone': 'neutral' }, props.description) : null,
    props.children,
  )
}

export function TxPage({ className, children }: { className?: string, children?: ReactNode }) {
  return createElement('main', { ...toReactProps(connectPage().rootProps), className }, children)
}

export function TxPageHeader({ className, children }: { className?: string, children?: ReactNode }) {
  return createElement('header', { ...toReactProps(connectPageHeader().rootProps), className }, children)
}

export function TxSection({ className, children }: { className?: string, children?: ReactNode }) {
  return createElement('section', { ...toReactProps(connectSection().rootProps), className }, children)
}

export function TxGrid({ cols = 1, gap = 'md', className, children }: { cols?: number, gap?: TxSpace, className?: string, children?: ReactNode }) {
  const api = connectGrid({ cols, gap })
  const style = { '--tx-grid-cols': String(api.cols) } as CSSProperties
  return createElement('div', { ...toReactProps(api.rootProps), className, style }, children)
}

export function TxStack({ direction = 'vertical', gap = 'md', className, children }: { direction?: 'vertical' | 'horizontal', gap?: TxSpace, className?: string, children?: ReactNode }) {
  return createElement('div', { ...toReactProps(connectStack({ direction, gap }).rootProps), className }, children)
}

export function TxHeading({ level = 2, className, children }: { level?: 1 | 2 | 3, className?: string, children?: ReactNode }) {
  const api = connectHeading({ level })
  return createElement(`h${api.level}`, { ...toReactProps(api.rootProps), className }, children)
}

export function TxText({ size = 'md', tone, as = 'p', className, children }: { size?: 'xs' | 'sm' | 'md', tone?: TxTone, as?: 'p' | 'span' | 'div', className?: string, children?: ReactNode }) {
  return createElement(as, { ...toReactProps(connectText({ size, tone }).rootProps), className }, children)
}
