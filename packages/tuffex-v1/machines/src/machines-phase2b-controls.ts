import type { TxDomAttrs } from './machines.js'
import type {
  TxSize,
  TxSurface,
  TxSurfaceProviderConfig,
  TxTone,
  TxValidationState,
  TxVariant,
} from './vocab.js'
import { compactAttrs, createTxId } from './machines.js'
import { defineTxMeta } from './meta.js'
import { resolveSurface } from './vocab.js'

// ---------------------------------------------------------------------------
// IconButton
// ---------------------------------------------------------------------------
export const ICON_BUTTON_META = defineTxMeta({
  name: 'TxIconButton',
  tagName: 'tx-icon-button',
  category: 'action',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export interface IconButtonMachineProps {
  ariaLabel: string
  variant?: TxVariant
  tone?: TxTone
  size?: TxSize
  disabled?: boolean
  loading?: boolean
}

export function connectIconButton(props: IconButtonMachineProps) {
  const isDisabled = Boolean(props.disabled || props.loading)
  return {
    rootProps: compactAttrs({
      'type': 'button',
      'aria-label': props.ariaLabel,
      'aria-busy': props.loading ? 'true' : undefined,
      'aria-disabled': isDisabled ? 'true' : undefined,
      'disabled': isDisabled || undefined,
      'data-tx-component': 'icon-button',
      'data-tx-part': 'root',
      'data-variant': props.variant ?? 'ghost',
      'data-tone': props.tone ?? 'neutral',
      'data-size': props.size ?? 'md',
      'data-state': props.loading ? 'loading' : (props.disabled ? 'disabled' : 'idle'),
    }),
  }
}

// ---------------------------------------------------------------------------
// SearchInput
// ---------------------------------------------------------------------------
export const SEARCH_INPUT_META = defineTxMeta({
  name: 'TxSearchInput',
  tagName: 'tx-search-input',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'control', 'clear'],
  since: '1.0.0',
})

export interface SearchInputMachineProps {
  id?: string
  value?: string
  placeholder?: string
  size?: TxSize
  disabled?: boolean
  ariaLabel?: string
  describedBy?: string
}

export function connectSearchInput(props: SearchInputMachineProps = {}) {
  const hasValue = Boolean(props.value && props.value.length > 0)
  return {
    hasValue,
    rootProps: compactAttrs({
      'data-tx-component': 'search-input',
      'data-tx-part': 'root',
      'data-size': props.size ?? 'md',
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
    controlProps: compactAttrs({
      'id': props.id,
      'type': 'search',
      'placeholder': props.placeholder ?? 'Search…',
      'disabled': props.disabled || undefined,
      'aria-label': props.ariaLabel ?? 'Search',
      'aria-describedby': props.describedBy,
      'data-tx-part': 'control',
    }),
    clearProps: compactAttrs({
      'type': 'button',
      'aria-label': 'Clear search',
      'data-tx-part': 'clear',
    }),
  }
}

// ---------------------------------------------------------------------------
// NumberInput
// ---------------------------------------------------------------------------
export const NUMBER_INPUT_META = defineTxMeta({
  name: 'TxNumberInput',
  tagName: 'tx-number-input',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'decrement', 'control', 'increment'],
  since: '1.0.0',
})

export interface NumberInputMachineProps {
  id?: string
  value?: number
  min?: number
  max?: number
  step?: number
  size?: TxSize
  validation?: TxValidationState
  disabled?: boolean
  ariaLabel?: string
  describedBy?: string
}

export function clampNumberValue(value: number, min?: number, max?: number): number {
  let next = Number.isFinite(value) ? value : (min ?? 0)
  if (min !== undefined && Number.isFinite(min))
    next = Math.max(min, next)
  if (max !== undefined && Number.isFinite(max))
    next = Math.min(max, next)
  return next
}

export function stepNumberValue(
  current: number,
  deltaSteps: number,
  options: { min?: number, max?: number, step?: number } = {},
): number {
  const step = options.step && options.step > 0 ? options.step : 1
  const precision = Math.max(0, (String(step).split('.')[1] ?? '').length)
  const raw = Number((current + deltaSteps * step).toFixed(precision))
  return clampNumberValue(raw, options.min, options.max)
}

export function connectNumberInput(props: NumberInputMachineProps = {}) {
  const value = clampNumberValue(props.value ?? 0, props.min, props.max)
  const step = props.step && props.step > 0 ? props.step : 1
  const atMin = props.min !== undefined && value <= props.min
  const atMax = props.max !== undefined && value >= props.max
  return {
    value,
    step,
    rootProps: compactAttrs({
      'data-tx-component': 'number-input',
      'data-tx-part': 'root',
      'data-size': props.size ?? 'md',
      'data-validation': props.validation ?? 'default',
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
    controlProps: compactAttrs({
      'id': props.id,
      'type': 'text',
      'role': 'spinbutton',
      'inputmode': 'decimal',
      'aria-valuenow': value,
      'aria-valuemin': props.min,
      'aria-valuemax': props.max,
      'aria-invalid': props.validation === 'error' ? 'true' : undefined,
      'aria-label': props.ariaLabel ?? 'Number input',
      'aria-describedby': props.describedBy,
      'disabled': props.disabled || undefined,
      'data-tx-part': 'control',
    }),
    decrementProps: compactAttrs({
      'type': 'button',
      'tabindex': -1,
      'aria-label': 'Decrease value',
      'disabled': Boolean(props.disabled || atMin) || undefined,
      'data-tx-part': 'decrement',
    }),
    incrementProps: compactAttrs({
      'type': 'button',
      'tabindex': -1,
      'aria-label': 'Increase value',
      'disabled': Boolean(props.disabled || atMax) || undefined,
      'data-tx-part': 'increment',
    }),
  }
}

// ---------------------------------------------------------------------------
// SegmentedControl
// ---------------------------------------------------------------------------
export const SEGMENTED_CONTROL_META = defineTxMeta({
  name: 'TxSegmentedControl',
  tagName: 'tx-segmented-control',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'item'],
  since: '1.0.0',
})

export interface SegmentedItemSpec {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

export function connectSegmentedControl(props: {
  id?: string
  items: readonly SegmentedItemSpec[]
  value?: string
  size?: TxSize
  ariaLabel?: string
}) {
  const baseId = createTxId('segmented', props.id)
  const active = props.items.find(i => i.value === props.value && !i.disabled)
    ?? props.items.find(i => !i.disabled)
  return {
    activeValue: active?.value ?? '',
    rootProps: compactAttrs({
      'id': baseId,
      'role': 'radiogroup',
      'aria-label': props.ariaLabel ?? 'Segmented control',
      'data-tx-component': 'segmented-control',
      'data-tx-part': 'root',
      'data-size': props.size ?? 'md',
    }),
    getItemProps(item: SegmentedItemSpec): TxDomAttrs {
      const selected = active !== undefined && !item.disabled && item.value === active.value
      return compactAttrs({
        'type': 'button',
        'role': 'radio',
        'aria-checked': selected ? 'true' : 'false',
        'aria-disabled': item.disabled ? 'true' : undefined,
        'disabled': item.disabled || undefined,
        'tabindex': selected ? 0 : -1,
        'data-tx-part': 'item',
        'data-value': item.value,
        'data-state': selected ? 'active' : 'inactive',
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Combobox (Floating Chrome Popup)
// ---------------------------------------------------------------------------
export const COMBOBOX_META = defineTxMeta({
  name: 'TxCombobox',
  tagName: 'tx-combobox',
  category: 'form',
  surfaceRole: 'chrome',
  parts: ['root', 'input', 'listbox', 'option'],
  since: '1.0.0',
})

export interface ComboboxOptionSpec {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

export function filterComboboxOptions(
  options: readonly ComboboxOptionSpec[],
  query: string,
): ComboboxOptionSpec[] {
  const q = query.trim().toLowerCase()
  if (!q)
    return [...options]
  return options.filter(o => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q))
}

export function connectCombobox(
  props: {
    id?: string
    open: boolean
    value?: string
    highlightedIndex: number
    options: readonly ComboboxOptionSpec[]
    placeholder?: string
    disabled?: boolean
    surface?: TxSurface
    ariaLabel?: string
  },
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = createTxId('combobox', props.id)
  const listboxId = `${baseId}-listbox`
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  const highlightedOpt = props.open ? props.options[props.highlightedIndex] : undefined
  return {
    resolvedSurface,
    rootProps: compactAttrs({
      'data-tx-component': 'combobox',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
    }),
    inputProps: compactAttrs({
      'id': baseId,
      'type': 'text',
      'role': 'combobox',
      'aria-autocomplete': 'list',
      'aria-expanded': props.open ? 'true' : 'false',
      'aria-controls': listboxId,
      'aria-activedescendant': highlightedOpt ? `${baseId}-opt-${highlightedOpt.value}` : undefined,
      'aria-label': props.ariaLabel ?? 'Combobox',
      'placeholder': props.placeholder ?? 'Search options…',
      'disabled': props.disabled || undefined,
      'data-tx-part': 'input',
    }),
    listboxProps: compactAttrs({
      'id': listboxId,
      'role': 'listbox',
      'hidden': props.open ? undefined : true,
      'data-tx-part': 'listbox',
      'data-surface': resolvedSurface,
    }),
    getOptionProps(option: ComboboxOptionSpec, index: number): TxDomAttrs {
      const selected = option.value === props.value
      const highlighted = index === props.highlightedIndex
      return compactAttrs({
        'id': `${baseId}-opt-${option.value}`,
        'role': 'option',
        'aria-selected': selected ? 'true' : 'false',
        'aria-disabled': option.disabled ? 'true' : undefined,
        'data-tx-part': 'option',
        'data-value': option.value,
        'data-selected': selected ? 'true' : 'false',
        'data-highlighted': highlighted ? 'true' : 'false',
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Calendar & DatePicker
// ---------------------------------------------------------------------------
export const CALENDAR_META = defineTxMeta({
  name: 'TxCalendar',
  tagName: 'tx-calendar',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'header', 'prev', 'title', 'next', 'grid', 'day'],
  since: '1.0.0',
})

export interface CalendarDayCell {
  readonly iso: string
  readonly day: number
  readonly inMonth: boolean
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function buildCalendarMonth(year: number, month: number): CalendarDayCell[] {
  const safeMonth = Math.min(12, Math.max(1, Math.floor(month)))
  const firstDay = new Date(Date.UTC(year, safeMonth - 1, 1))
  const startWeekday = firstDay.getUTCDay()
  const daysInMonth = new Date(Date.UTC(year, safeMonth, 0)).getUTCDate()
  const cells: CalendarDayCell[] = []
  for (let i = 0; i < startWeekday; i += 1) {
    const prevDate = new Date(Date.UTC(year, safeMonth - 1, -(startWeekday - 1 - i)))
    cells.push({
      iso: `${prevDate.getUTCFullYear()}-${pad2(prevDate.getUTCMonth() + 1)}-${pad2(prevDate.getUTCDate())}`,
      day: prevDate.getUTCDate(),
      inMonth: false,
    })
  }
  for (let d = 1; d <= daysInMonth; d += 1) {
    cells.push({
      iso: `${year}-${pad2(safeMonth)}-${pad2(d)}`,
      day: d,
      inMonth: true,
    })
  }
  return cells
}

export function connectCalendar(props: { year?: number, month?: number, value?: string } = {}) {
  const year = props.year ?? 2026
  const month = props.month ?? 12
  const cells = buildCalendarMonth(year, month)
  const label = `${year}-${pad2(month)}`
  return {
    year,
    month,
    label,
    cells,
    rootProps: compactAttrs({
      'data-tx-component': 'calendar',
      'data-tx-part': 'root',
    }),
    gridProps: compactAttrs({
      'role': 'grid',
      'aria-label': label,
      'data-tx-part': 'grid',
    }),
    getDayProps(cell: CalendarDayCell): TxDomAttrs {
      const selected = props.value === cell.iso
      return compactAttrs({
        'type': 'button',
        'aria-pressed': selected ? 'true' : 'false',
        'aria-label': cell.iso,
        'data-tx-part': 'day',
        'data-iso': cell.iso,
        'data-outside': cell.inMonth ? undefined : 'true',
        'data-selected': selected ? 'true' : 'false',
      })
    },
  }
}

export const DATE_PICKER_META = defineTxMeta({
  name: 'TxDatePicker',
  tagName: 'tx-date-picker',
  category: 'form',
  surfaceRole: 'chrome',
  parts: ['root', 'trigger', 'content'],
  since: '1.0.0',
})

export function connectDatePicker(
  props: { id?: string, open: boolean, value?: string, placeholder?: string, surface?: TxSurface, disabled?: boolean },
  providerConfig?: Partial<TxSurfaceProviderConfig>,
) {
  const baseId = createTxId('datepicker', props.id)
  const contentId = `${baseId}-calendar`
  const resolvedSurface = resolveSurface(props.surface, 'chrome', providerConfig, 'elevated')
  return {
    resolvedSurface,
    displayValue: props.value || (props.placeholder ?? 'Select date'),
    rootProps: compactAttrs({
      'data-tx-component': 'date-picker',
      'data-tx-part': 'root',
      'data-state': props.open ? 'open' : 'closed',
    }),
    triggerProps: compactAttrs({
      'id': baseId,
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
    }),
  }
}

// ---------------------------------------------------------------------------
// ColorSwatch, FileDropzone, Stepper
// ---------------------------------------------------------------------------
export const COLOR_SWATCH_META = defineTxMeta({
  name: 'TxColorSwatch',
  tagName: 'tx-color-swatch',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export function connectColorSwatch(props: { tone?: TxTone, selected?: boolean, size?: TxSize, ariaLabel?: string } = {}) {
  return {
    rootProps: compactAttrs({
      'type': 'button',
      'aria-pressed': props.selected ? 'true' : 'false',
      'aria-label': props.ariaLabel ?? `Color ${props.tone ?? 'primary'}`,
      'data-tx-component': 'color-swatch',
      'data-tx-part': 'root',
      'data-tone': props.tone ?? 'primary',
      'data-size': props.size ?? 'md',
      'data-selected': props.selected ? 'true' : 'false',
    }),
  }
}

export const FILE_DROPZONE_META = defineTxMeta({
  name: 'TxFileDropzone',
  tagName: 'tx-file-dropzone',
  category: 'form',
  surfaceRole: 'content',
  parts: ['root', 'input', 'prompt'],
  since: '1.0.0',
})

export function connectFileDropzone(props: { dragging?: boolean, disabled?: boolean, accept?: string, multiple?: boolean, ariaLabel?: string } = {}) {
  return {
    rootProps: compactAttrs({
      'role': 'button',
      'tabindex': props.disabled ? -1 : 0,
      'aria-label': props.ariaLabel ?? 'Drop files here or click to browse',
      'aria-disabled': props.disabled ? 'true' : undefined,
      'data-tx-component': 'file-dropzone',
      'data-tx-part': 'root',
      'data-state': props.dragging ? 'dragging' : 'idle',
      'data-disabled': props.disabled ? 'true' : undefined,
    }),
    inputProps: compactAttrs({
      'type': 'file',
      'accept': props.accept,
      'multiple': props.multiple || undefined,
      'disabled': props.disabled || undefined,
      'hidden': true,
      'data-tx-part': 'input',
    }),
  }
}

export const STEPPER_META = defineTxMeta({
  name: 'TxStepper',
  tagName: 'tx-stepper',
  category: 'navigation',
  surfaceRole: 'content',
  parts: ['root', 'step', 'index', 'label'],
  since: '1.0.0',
})

export interface StepSpec {
  readonly id: string
  readonly label: string
  readonly description?: string
}

export function connectStepper(props: { steps: readonly StepSpec[], activeStep?: number, orientation?: 'horizontal' | 'vertical' }) {
  const activeStep = Math.max(0, Math.min(props.steps.length - 1, props.activeStep ?? 0))
  return {
    activeStep,
    rootProps: compactAttrs({
      'role': 'list',
      'aria-label': 'Progress steps',
      'data-tx-component': 'stepper',
      'data-tx-part': 'root',
      'data-orientation': props.orientation ?? 'horizontal',
    }),
    getStepProps(index: number): TxDomAttrs {
      const state = index < activeStep ? 'complete' : index === activeStep ? 'current' : 'upcoming'
      return compactAttrs({
        'role': 'listitem',
        'aria-current': state === 'current' ? 'step' : undefined,
        'data-tx-part': 'step',
        'data-state': state,
      })
    },
  }
}

export const TX_V1_PHASE2B_CONTROLS_META = Object.freeze([
  ICON_BUTTON_META,
  SEARCH_INPUT_META,
  NUMBER_INPUT_META,
  SEGMENTED_CONTROL_META,
  COMBOBOX_META,
  CALENDAR_META,
  DATE_PICKER_META,
  COLOR_SWATCH_META,
  FILE_DROPZONE_META,
  STEPPER_META,
] as const)
