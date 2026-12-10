import { defineTxVariants } from '@talex-touch/tuffex-core'

const pageHeaderVariants = defineTxVariants(
  {
    spacing: {
      compact: { classes: 'tx-page-header--spacing-compact', description: 'Tight header rhythm for dense tools' },
      base: { classes: 'tx-page-header--spacing-base', description: 'Default header rhythm' },
      relaxed: { classes: 'tx-page-header--spacing-relaxed', description: 'Spacious header rhythm for overview pages' },
    },
  },
  {
    spacing: 'base',
  },
)

export const TX_PAGE_HEADER_VARIANTS = pageHeaderVariants.variants
export const TX_PAGE_HEADER_DEFAULTS = pageHeaderVariants.defaults

export type PageHeaderSpacing = keyof typeof TX_PAGE_HEADER_VARIANTS.spacing
export type PageHeaderHeadingLevel = 1 | 2 | 3 | 4

export interface PageHeaderProps {
  /** Primary page heading text. */
  title?: string
  /** Optional concise supporting description. */
  description?: string
  /** Vertical spacing scale (`'compact' | 'base' | 'relaxed'`). */
  spacing?: PageHeaderSpacing
  /** Semantic HTML heading level (`1`–`4`). Defaults to `1`. */
  headingLevel?: PageHeaderHeadingLevel
  /** Renders a bottom structural hairline divider. */
  bordered?: boolean
  /** Accessible label for the `#breadcrumbs` navigation landmark. */
  breadcrumbsLabel?: string
}
