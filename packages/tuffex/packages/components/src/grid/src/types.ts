import { defineTxVariants } from '@talex-touch/tuffex-core'

const gridVariants = defineTxVariants(
  {
    variant: {
      '2up': { classes: 'tx-grid--variant-2up', description: 'Responsive 2-column equal grid (1 col narrow, 2 cols >= 640px)' },
      '3up': { classes: 'tx-grid--variant-3up', description: 'Responsive 3-column equal grid (1 col narrow, 2 cols >= 640px, 3 cols >= 960px)' },
      '4up': { classes: 'tx-grid--variant-4up', description: 'Responsive 4-column equal grid (1 col narrow, 2 cols >= 640px, 4 cols >= 1024px)' },
      '2-1': { classes: 'tx-grid--variant-2-1', description: 'Asymmetric 2:1 primary/secondary split (stacks below 768px)' },
      '1-2': { classes: 'tx-grid--variant-1-2', description: 'Asymmetric 1:2 sidebar/main split (stacks below 768px)' },
      'side-by-side': { classes: 'tx-grid--variant-side-by-side', description: 'Balanced 2-column split (stacks below 520px)' },
    },
    gap: {
      none: { classes: 'tx-grid--gap-none', description: '0px grid gap' },
      xs: { classes: 'tx-grid--gap-xs', description: '4px grid gap' },
      sm: { classes: 'tx-grid--gap-sm', description: '8px grid gap' },
      md: { classes: 'tx-grid--gap-md', description: '16px grid gap' },
      lg: { classes: 'tx-grid--gap-lg', description: '24px grid gap' },
      xl: { classes: 'tx-grid--gap-xl', description: '32px grid gap' },
    },
  },
  {
    gap: 'md',
  },
)

export const TX_GRID_VARIANTS = gridVariants.variants
export const TX_GRID_DEFAULTS = gridVariants.defaults

export type GridVariant = keyof typeof TX_GRID_VARIANTS.variant
export type GridGapToken = keyof typeof TX_GRID_VARIANTS.gap

export type Breakpoint = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

export type Responsive<T> = Partial<Record<Breakpoint, T>>

export type GridAlign = 'start' | 'end' | 'center' | 'stretch'

export type GridGap
  = | GridGapToken
    | number
    | string
    | { row?: number | string, col?: number | string }
    | Responsive<number | string>

export interface GridProps {
  /** Pure CSS responsive layout preset (`'2up' | '3up' | '4up' | '2-1' | '1-2' | 'side-by-side'`). Needs zero window resize listeners. */
  variant?: GridVariant
  /** Legacy numeric or breakpoint-mapped column count. Ignored when `variant` is set. */
  cols?: number | Responsive<number>
  rows?: number
  /** Semantic gap token (`'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl'`), CSS length/number, `{ row, col }`, or legacy responsive map. */
  gap?: GridGap
  minItemWidth?: string
  justify?: GridAlign
  align?: GridAlign
}

export interface GridItemProps {
  colSpan?: number
  rowSpan?: number
  justifySelf?: GridAlign
  alignSelf?: GridAlign
}
