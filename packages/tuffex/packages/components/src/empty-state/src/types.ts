import type { TxLegacySize, TxSize } from '@talex-touch/tuffex-core'
import type { TxButtonProps } from '../../button'
import type { TxIconSource } from '../../icon'
import { defineTxVariants } from '@talex-touch/tuffex-core'

const emptyStateVariants = defineTxVariants(
  {
    preset: {
      'empty': { classes: 'tx-empty-state--variant-empty', description: 'Generic empty state' },
      'no-data': { classes: 'tx-empty-state--variant-no-data', description: 'No data available state' },
      'no-selection': { classes: 'tx-empty-state--variant-no-selection', description: 'Prompt to select an item' },
      'search-empty': { classes: 'tx-empty-state--variant-search-empty', description: 'Zero search results state' },
      'error': { classes: 'tx-empty-state--variant-error', description: 'Recoverable error state' },
      'offline': { classes: 'tx-empty-state--variant-offline', description: 'Network offline state' },
      'permission': { classes: 'tx-empty-state--variant-permission', description: 'Access denied / locked state' },
      'loading': { classes: 'tx-empty-state--variant-loading', description: 'Loading placeholder state' },
      'guide': { classes: 'tx-empty-state--variant-guide', description: 'Onboarding or next-step guide state' },
    },
    size: {
      xs: { classes: 'tx-empty-state--size-xs', description: 'Extra-small compact empty state' },
      sm: { classes: 'tx-empty-state--size-sm', description: 'Small empty state' },
      md: { classes: 'tx-empty-state--size-md', description: 'Default empty state size' },
      lg: { classes: 'tx-empty-state--size-lg', description: 'Large full-canvas empty state' },
    },
    layout: {
      vertical: { classes: 'tx-empty-state--layout-vertical', description: 'Stacked icon above copy' },
      horizontal: { classes: 'tx-empty-state--layout-horizontal', description: 'Inline icon beside copy' },
    },
    align: {
      start: { classes: 'tx-empty-state--align-start', description: 'Start-aligned content' },
      center: { classes: 'tx-empty-state--align-center', description: 'Centered content' },
      end: { classes: 'tx-empty-state--align-end', description: 'End-aligned content' },
    },
    surface: {
      plain: { classes: '', description: 'Transparent unframed empty state' },
      card: { classes: 'tx-empty-state--card', description: 'Framed recessed surface card' },
    },
  },
  {
    preset: 'empty',
    size: 'md',
    layout: 'vertical',
    align: 'center',
    surface: 'plain',
  },
)

export const TX_EMPTY_STATE_VARIANTS = emptyStateVariants.variants
export const TX_EMPTY_STATE_DEFAULTS = emptyStateVariants.defaults

export type EmptyStatePreset = keyof typeof TX_EMPTY_STATE_VARIANTS.preset

export type EmptyStateVariant = EmptyStatePreset | 'blank-slate' | 'custom'

export type EmptyStateLayout = keyof typeof TX_EMPTY_STATE_VARIANTS.layout

export type EmptyStateAlign = keyof typeof TX_EMPTY_STATE_VARIANTS.align

/** Canonical `TxSize` (`xs | sm | md | lg`) with runtime-normalized legacy size compatibility. */
export type EmptyStateSize = TxSize | TxLegacySize

export type EmptyStateSurface = keyof typeof TX_EMPTY_STATE_VARIANTS.surface

export interface EmptyStateAction {
  label: string
  type?: TxButtonProps['type']
  variant?: TxButtonProps['variant']
  size?: TxButtonProps['size']
  disabled?: boolean
  icon?: string
}

export interface EmptyStateProps {
  /** Preferred semantic empty-state preset (`'empty' | 'no-data' | 'no-selection' | 'search-empty' | 'error' | 'offline' | 'permission' | 'loading' | 'guide'`). Takes precedence over `variant`. */
  preset?: EmptyStatePreset
  /** Legacy alias for `preset`, plus `'blank-slate'` and `'custom'`. */
  variant?: EmptyStateVariant
  title?: string
  description?: string
  icon?: TxIconSource | string | null
  iconSize?: number
  layout?: EmptyStateLayout
  align?: EmptyStateAlign
  /** Canonical `TxSize` (`'xs' | 'sm' | 'md' | 'lg'`). Legacy `'small' | 'medium' | 'large'` are normalized via `normalizeTxSize`. */
  size?: EmptyStateSize
  surface?: EmptyStateSurface
  primaryAction?: EmptyStateAction
  secondaryAction?: EmptyStateAction
  actionSize?: TxButtonProps['size']
  loading?: boolean
}

export interface EmptyStateEmits {
  (e: 'primary'): void
  (e: 'secondary'): void
}
