export type SpinnerVariant = 'ring' | 'spokes'

export interface SpinnerProps {
  size?: number
  strokeWidth?: number
  /** Visual style of the spinner. Defaults to `'ring'`. */
  variant?: SpinnerVariant
  fallback?: boolean
  visible?: boolean
  /** Accessible name announced by the status region while the spinner is shown. */
  label?: string
}
