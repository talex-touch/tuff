import type { TxDomAttrs } from './machines.js'
import type { TxSize, TxValidationState } from './vocab.js'
import { compactAttrs, createTxId } from './machines.js'
import { defineTxMeta } from './meta.js'

// ---------------------------------------------------------------------------
// Textarea
// ---------------------------------------------------------------------------
export const TEXTAREA_META = defineTxMeta({
  name: 'TxTextarea',
  tagName: 'tx-textarea',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'control'],
  since: '1.0.0',
})

export type TxTextareaResize = 'none' | 'vertical' | 'both'

export interface TextareaMachineProps {
  id?: string
  name?: string
  size?: TxSize
  rows?: number
  resize?: TxTextareaResize
  validation?: TxValidationState
  disabled?: boolean
  readonly?: boolean
  required?: boolean
  placeholder?: string
  describedBy?: string
  ariaLabel?: string
}

export function connectTextarea(props: TextareaMachineProps = {}) {
  const validation = props.validation ?? 'default'
  const size = props.size ?? 'md'
  const resize = props.resize ?? 'vertical'
  const rows = props.rows && props.rows > 0 ? Math.floor(props.rows) : 3
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'textarea',
      'data-tx-part': 'root',
      'data-size': size,
      'data-resize': resize,
      'data-validation': validation,
      'data-disabled': props.disabled ? 'true' : undefined,
      'data-readonly': props.readonly ? 'true' : undefined,
    }),
    controlProps: compactAttrs({
      'id': props.id,
      'name': props.name,
      'rows': rows,
      'placeholder': props.placeholder,
      'disabled': props.disabled || undefined,
      'readonly': props.readonly || undefined,
      'required': props.required || undefined,
      'aria-invalid': validation === 'error' ? 'true' : undefined,
      'aria-required': props.required ? 'true' : undefined,
      'aria-describedby': props.describedBy,
      'aria-label': props.ariaLabel,
      'data-tx-part': 'control',
    }),
  }
}

// ---------------------------------------------------------------------------
// Checkbox (tri-state: checked | unchecked | indeterminate)
// ---------------------------------------------------------------------------
export const CHECKBOX_META = defineTxMeta({
  name: 'TxCheckbox',
  tagName: 'tx-checkbox',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'control', 'indicator', 'label'],
  since: '1.0.0',
})

export type TxCheckboxState = boolean | 'indeterminate'

export interface CheckboxMachineProps {
  id?: string
  checked?: TxCheckboxState
  disabled?: boolean
  required?: boolean
  size?: TxSize
  ariaLabel?: string
  describedBy?: string
}

export function connectCheckbox(props: CheckboxMachineProps = {}) {
  const state = props.checked === 'indeterminate'
    ? 'indeterminate'
    : props.checked
      ? 'checked'
      : 'unchecked'
  const ariaChecked = state === 'indeterminate' ? 'mixed' : state === 'checked' ? 'true' : 'false'
  return {
    state,
    rootProps: compactAttrs({
      'data-tx-component': 'checkbox',
      'data-tx-part': 'root',
      'data-size': props.size ?? 'md',
      'data-state': state,
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
    controlProps: compactAttrs({
      'id': props.id,
      'type': 'button',
      'role': 'checkbox',
      'aria-checked': ariaChecked,
      'aria-disabled': props.disabled ? 'true' : undefined,
      'aria-required': props.required ? 'true' : undefined,
      'aria-label': props.ariaLabel,
      'aria-describedby': props.describedBy,
      'disabled': props.disabled || undefined,
      'data-tx-part': 'control',
      'data-state': state,
    }),
    indicatorProps: compactAttrs({
      'data-tx-part': 'indicator',
      'data-state': state,
      'aria-hidden': 'true',
    }),
  }
}

export function handleCheckboxKeyDown(
  key: string,
  state: { checked?: TxCheckboxState, disabled?: boolean },
): { toggled: boolean, nextChecked: boolean } {
  const current = state.checked === true
  if (state.disabled)
    return { toggled: false, nextChecked: current }
  if (key === ' ')
    return { toggled: true, nextChecked: state.checked === 'indeterminate' ? true : !current }
  return { toggled: false, nextChecked: current }
}

// ---------------------------------------------------------------------------
// RadioGroup
// ---------------------------------------------------------------------------
export const RADIO_GROUP_META = defineTxMeta({
  name: 'TxRadioGroup',
  tagName: 'tx-radio-group',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'item', 'indicator', 'label'],
  since: '1.0.0',
})

export interface RadioItemSpec {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

export interface RadioGroupMachineProps {
  id?: string
  value?: string
  items: readonly RadioItemSpec[]
  orientation?: 'horizontal' | 'vertical'
  disabled?: boolean
  ariaLabel?: string
}

export function connectRadioGroup(props: RadioGroupMachineProps) {
  const baseId = createTxId('radiogroup', props.id)
  const orientation = props.orientation ?? 'vertical'
  const selectedItem = props.items.find(i => i.value === props.value && !i.disabled && !props.disabled)
  const firstEnabled = props.items.find(i => !i.disabled && !props.disabled)
  const tabStopValue = selectedItem?.value ?? firstEnabled?.value

  return {
    selectedValue: selectedItem?.value ?? '',
    rootProps: compactAttrs({
      'id': baseId,
      'role': 'radiogroup',
      'aria-orientation': orientation,
      'aria-label': props.ariaLabel,
      'aria-disabled': props.disabled ? 'true' : undefined,
      'data-tx-component': 'radio-group',
      'data-tx-part': 'root',
      'data-orientation': orientation,
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
    getItemProps(item: RadioItemSpec): TxDomAttrs {
      const itemDisabled = Boolean(props.disabled || item.disabled)
      const checked = selectedItem !== undefined && !itemDisabled && item.value === selectedItem.value
      const tabbable = !itemDisabled && item.value === tabStopValue
      return compactAttrs({
        'id': `${baseId}-radio-${item.value}`,
        'type': 'button',
        'role': 'radio',
        'aria-checked': checked ? 'true' : 'false',
        'aria-disabled': itemDisabled ? 'true' : undefined,
        'disabled': itemDisabled || undefined,
        'tabindex': tabbable ? 0 : -1,
        'data-tx-part': 'item',
        'data-value': item.value,
        'data-state': checked ? 'checked' : 'unchecked',
      })
    },
  }
}

export function handleRadioGroupKeyDown(
  key: string,
  items: readonly RadioItemSpec[],
  currentValue: string,
  disabled = false,
): string | null {
  if (disabled)
    return null
  const enabled = items.filter(i => !i.disabled)
  if (enabled.length === 0)
    return null
  const idx = enabled.findIndex(i => i.value === currentValue)
  if (key === 'ArrowRight' || key === 'ArrowDown')
    return enabled[(idx + 1 + enabled.length) % enabled.length]?.value ?? null
  if (key === 'ArrowLeft' || key === 'ArrowUp')
    return enabled[(idx - 1 + enabled.length) % enabled.length]?.value ?? null
  if (key === 'Home')
    return enabled[0]?.value ?? null
  if (key === 'End')
    return enabled[enabled.length - 1]?.value ?? null
  return null
}

// ---------------------------------------------------------------------------
// Slider
// ---------------------------------------------------------------------------
export const SLIDER_META = defineTxMeta({
  name: 'TxSlider',
  tagName: 'tx-slider',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'track', 'range', 'thumb'],
  since: '1.0.0',
})

export interface SliderMachineProps {
  id?: string
  value?: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  ariaLabel?: string
  describedBy?: string
}

export function clampSliderValue(value: number, min: number, max: number, step: number): number {
  const safeMin = Number.isFinite(min) ? min : 0
  const safeMax = Number.isFinite(max) && max > safeMin ? max : safeMin + 100
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1
  const clamped = Math.min(safeMax, Math.max(safeMin, Number.isFinite(value) ? value : safeMin))
  const stepped = Math.round((clamped - safeMin) / safeStep) * safeStep + safeMin
  const precision = Math.max(0, (String(safeStep).split('.')[1] ?? '').length)
  return Number(Math.min(safeMax, Math.max(safeMin, stepped)).toFixed(precision))
}

export function connectSlider(props: SliderMachineProps = {}) {
  const min = props.min ?? 0
  const max = props.max ?? 100
  const step = props.step ?? 1
  const value = clampSliderValue(props.value ?? min, min, max, step)
  const percent = max > min ? ((value - min) / (max - min)) * 100 : 0

  return {
    value,
    min,
    max,
    step,
    percent,
    rootProps: compactAttrs({
      'data-tx-component': 'slider',
      'data-tx-part': 'root',
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
    trackProps: compactAttrs({
      'data-tx-part': 'track',
    }),
    rangeProps: compactAttrs({
      'data-tx-part': 'range',
    }),
    thumbProps: compactAttrs({
      'id': props.id,
      'role': 'slider',
      'tabindex': props.disabled ? -1 : 0,
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': value,
      'aria-disabled': props.disabled ? 'true' : undefined,
      'aria-label': props.ariaLabel,
      'aria-describedby': props.describedBy,
      'data-tx-part': 'thumb',
    }),
  }
}

export function handleSliderKeyDown(
  key: string,
  state: { value: number, min?: number, max?: number, step?: number, disabled?: boolean },
): { handled: boolean, nextValue: number } {
  const min = state.min ?? 0
  const max = state.max ?? 100
  const step = state.step ?? 1
  const current = clampSliderValue(state.value, min, max, step)
  if (state.disabled)
    return { handled: false, nextValue: current }

  const largeStep = step * 10
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return { handled: true, nextValue: clampSliderValue(current + step, min, max, step) }
    case 'ArrowLeft':
    case 'ArrowDown':
      return { handled: true, nextValue: clampSliderValue(current - step, min, max, step) }
    case 'PageUp':
      return { handled: true, nextValue: clampSliderValue(current + largeStep, min, max, step) }
    case 'PageDown':
      return { handled: true, nextValue: clampSliderValue(current - largeStep, min, max, step) }
    case 'Home':
      return { handled: true, nextValue: min }
    case 'End':
      return { handled: true, nextValue: max }
    default:
      return { handled: false, nextValue: current }
  }
}

// ---------------------------------------------------------------------------
// PinInput (1.0 Flagship OTP / Verification Code Input)
// ---------------------------------------------------------------------------
export const PIN_INPUT_META = defineTxMeta({
  name: 'TxPinInput',
  tagName: 'tx-pin-input',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'cell'],
  since: '1.0.0',
})

export interface PinInputMachineProps {
  id?: string
  length?: number
  value?: string
  mask?: boolean
  disabled?: boolean
  ariaLabel?: string
}

export function normalizePinCells(value: string, length: number): string[] {
  const chars = Array.from(value).slice(0, length)
  while (chars.length < length)
    chars.push('')
  return chars
}

export function applyPinInputChar(
  value: string,
  index: number,
  rawInput: string,
  length: number,
): { nextValue: string, nextFocusIndex: number, completed: boolean } {
  const cells = normalizePinCells(value, length)
  const chars = Array.from(rawInput.replace(/\s+/g, ''))
  if (chars.length === 0) {
    cells[index] = ''
    const nextValue = cells.join('')
    return { nextValue, nextFocusIndex: index, completed: nextValue.length === length }
  }
  let cursor = index
  for (const ch of chars) {
    if (cursor >= length)
      break
    cells[cursor] = ch
    cursor += 1
  }
  const nextValue = cells.join('')
  const nextFocusIndex = Math.min(length - 1, cursor)
  const completed = cells.every(c => c.length > 0)
  return { nextValue, nextFocusIndex, completed }
}

export function handlePinInputKeyDown(
  key: string,
  index: number,
  value: string,
  length: number,
  disabled = false,
): { handled: boolean, nextValue?: string, nextFocusIndex?: number } {
  if (disabled)
    return { handled: false }
  const cells = normalizePinCells(value, length)
  if (key === 'ArrowLeft')
    return { handled: true, nextFocusIndex: Math.max(0, index - 1) }
  if (key === 'ArrowRight')
    return { handled: true, nextFocusIndex: Math.min(length - 1, index + 1) }
  if (key === 'Home')
    return { handled: true, nextFocusIndex: 0 }
  if (key === 'End')
    return { handled: true, nextFocusIndex: length - 1 }
  if (key === 'Backspace') {
    if (cells[index]) {
      cells[index] = ''
      return { handled: true, nextValue: cells.join(''), nextFocusIndex: index }
    }
    if (index > 0) {
      cells[index - 1] = ''
      return { handled: true, nextValue: cells.join(''), nextFocusIndex: index - 1 }
    }
    return { handled: true, nextFocusIndex: 0 }
  }
  return { handled: false }
}

export function connectPinInput(props: PinInputMachineProps = {}) {
  const length = Math.max(2, Math.min(12, Math.floor(props.length ?? 6)))
  const baseId = createTxId('pin', props.id)
  const cells = normalizePinCells(props.value ?? '', length)

  return {
    length,
    cells,
    rootProps: compactAttrs({
      'id': baseId,
      'role': 'group',
      'aria-label': props.ariaLabel ?? 'Verification code',
      'data-tx-component': 'pin-input',
      'data-tx-part': 'root',
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
    getCellProps(index: number): TxDomAttrs {
      return compactAttrs({
        'id': `${baseId}-cell-${index}`,
        'type': props.mask ? 'password' : 'text',
        'inputmode': 'numeric',
        'autocomplete': index === 0 ? 'one-time-code' : 'off',
        'maxlength': 1,
        'disabled': props.disabled || undefined,
        'aria-label': `Digit ${index + 1} of ${length}`,
        'data-tx-part': 'cell',
        'data-index': index,
        'data-filled': cells[index] ? 'true' : 'false',
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Form (Standard Schema v1 container)
// ---------------------------------------------------------------------------
export const FORM_META = defineTxMeta({
  name: 'TxForm',
  tagName: 'tx-form',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export interface FormMachineProps {
  id?: string
  disabled?: boolean
  novalidate?: boolean
}

export function connectForm(props: FormMachineProps = {}) {
  return {
    rootProps: compactAttrs({
      'id': props.id,
      'novalidate': props.novalidate !== false ? true : undefined,
      'data-tx-component': 'form',
      'data-tx-part': 'root',
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
  }
}

export const TX_V1_FORMS_EXTRA_META = Object.freeze([
  TEXTAREA_META,
  CHECKBOX_META,
  RADIO_GROUP_META,
  SLIDER_META,
  PIN_INPUT_META,
  FORM_META,
] as const)
