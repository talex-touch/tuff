import { defineTxVariants } from '@talex-touch/tuffex-core'

const pageShellVariants = defineTxVariants(
  {
    maxWidth: {
      'sm': { classes: 'tx-page-shell--max-sm', description: 'Narrow reading or auth shell (768px)' },
      'md': { classes: 'tx-page-shell--max-md', description: 'Standard settings or form shell (1024px)' },
      'lg': { classes: 'tx-page-shell--max-lg', description: 'Balanced dashboard shell (1200px)' },
      'xl': { classes: 'tx-page-shell--max-xl', description: 'Wide console workspace shell (1360px)' },
      '2xl': { classes: 'tx-page-shell--max-2xl', description: 'Extra-wide data workspace shell (1536px)' },
      'full': { classes: 'tx-page-shell--max-full', description: 'Fluid full-width shell (100%)' },
    },
    padding: {
      none: { classes: 'tx-page-shell--pad-none', description: 'No outer page padding' },
      sm: { classes: 'tx-page-shell--pad-sm', description: 'Compact outer padding (16px)' },
      md: { classes: 'tx-page-shell--pad-md', description: 'Standard outer padding (24px)' },
      lg: { classes: 'tx-page-shell--pad-lg', description: 'Generous outer padding (32px)' },
    },
  },
  {
    maxWidth: 'xl',
    padding: 'md',
  },
)

export const TX_PAGE_SHELL_VARIANTS = pageShellVariants.variants
export const TX_PAGE_SHELL_DEFAULTS = pageShellVariants.defaults

export type PageShellMaxWidth = keyof typeof TX_PAGE_SHELL_VARIANTS.maxWidth
export type PageShellPadding = keyof typeof TX_PAGE_SHELL_VARIANTS.padding

export interface PageShellProps {
  /** Optional page heading rendered when the `#header` slot is not overridden. */
  title?: string
  /** Optional supporting page description rendered under `title`. */
  description?: string
  /** Maximum content width preset or custom CSS length (e.g. `'1280px'` or `1280`). */
  maxWidth?: PageShellMaxWidth | number | (string & {})
  /** Outer padding scale (`'none' | 'sm' | 'md' | 'lg'`). */
  padding?: PageShellPadding
  /** Convenience toggle for outer padding. Setting `false` collapses padding to `0`. */
  padded?: boolean
  /** Accessible label for the `#nav` landmark region. */
  navLabel?: string
  /** Accessible label for the `#aside` complementary landmark region. */
  asideLabel?: string
}
