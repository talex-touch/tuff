import type { TxSize, TxValidationState } from '@talex-touch/tuffex-core'
import { defineTxVariants } from '@talex-touch/tuffex-core'

const fieldVariants = defineTxVariants(
  {
    validation: {
      default: { classes: 'tx-field--validation-default', description: 'Neutral field state' },
      error: { classes: 'tx-field--validation-error', description: 'Validation error state' },
      warning: { classes: 'tx-field--validation-warning', description: 'Validation warning state' },
      success: { classes: 'tx-field--validation-success', description: 'Validation success state' },
    },
    size: {
      xs: { classes: 'tx-field--size-xs', description: 'Extra-small field density' },
      sm: { classes: 'tx-field--size-sm', description: 'Small field density' },
      md: { classes: 'tx-field--size-md', description: 'Default field density' },
      lg: { classes: 'tx-field--size-lg', description: 'Large field density' },
    },
    layout: {
      'stacked': { classes: 'tx-field--stacked', description: 'Label stacked above control' },
      'control-first': { classes: 'tx-field--control-first', description: 'Inline control before label (switch/checkbox)' },
    },
  },
  {
    validation: 'default',
    size: 'md',
    layout: 'stacked',
  },
)

export const TX_FIELD_VARIANTS = fieldVariants.variants
export const TX_FIELD_DEFAULTS = fieldVariants.defaults

export type FieldValidation = TxValidationState
export type FieldSize = TxSize

export interface FieldProps {
  /** Visible label text bound to the control via `<label for>` and `aria-labelledby`. */
  label?: string
  /** Explicit control `id`. Defaults to an SSR-safe auto-generated `useId()`. */
  forId?: string
  /** Marks the field as required with a visual indicator and screen-reader label. */
  required?: boolean
  /** Screen-reader text announced for required fields. Defaults to `'required'`. */
  requiredLabel?: string
  /** Concise helper or constraint line rendered alongside the field. */
  hint?: string
  /** Validation error or status message rendered below the control and bound via `aria-describedby`. */
  error?: string
  /** Validation state (`'default' | 'error' | 'warning' | 'success'`). Automatically promotes to `'error'` when `error` text is provided. */
  validation?: TxValidationState
  /** Places the control inline before the label (ideal for checkboxes and switches). */
  controlFirst?: boolean
  /** Marks the field visually and semantically disabled for descendant TuffEx controls. */
  disabled?: boolean
  /** Marks the field read-only for descendant TuffEx controls. */
  readonly?: boolean
  /** Canonical TuffEx size (`'xs' | 'sm' | 'md' | 'lg'`). */
  size?: TxSize
}

export interface FieldSlotProps {
  id: string
  labelId: string | undefined
  hintId: string | undefined
  errorId: string | undefined
  describedBy: string | undefined
  invalid: boolean
  validation: TxValidationState
  required: boolean
  disabled: boolean
  readonly: boolean
}
