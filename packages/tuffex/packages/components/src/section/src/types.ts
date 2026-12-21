import type { TxLegacySurfaceMode, TxSurfaceMode } from '@talex-touch/tuffex-core'
import { defineTxVariants, TX_DEFAULT_SURFACE_MODE } from '@talex-touch/tuffex-core'

const sectionVariants = defineTxVariants(
  {
    surface: {
      refraction: { classes: 'tx-section--surface-refraction', description: 'Default optical refraction surface via @talex-touch/tuffex-fx (degrades cleanly to solid when unregistered)' },
      solid: { classes: 'tx-section--surface-solid', description: 'Semantic solid surface with 1px inset ring' },
      elevated: { classes: 'tx-section--surface-elevated', description: 'Elevated solid surface with subtle elevation shadow and 1px inset ring' },
      recessed: { classes: 'tx-section--surface-recessed', description: 'Subtle recessed band surface for secondary grouping' },
      plain: { classes: 'tx-section--surface-plain', description: 'Unframed content band (avoids nested card seams)' },
    },
    spacing: {
      compact: { classes: 'tx-section--spacing-compact', description: 'Compact internal band rhythm' },
      base: { classes: 'tx-section--spacing-base', description: 'Default band rhythm' },
      relaxed: { classes: 'tx-section--spacing-relaxed', description: 'Spacious band rhythm' },
    },
  },
  {
    surface: TX_DEFAULT_SURFACE_MODE as 'refraction',
    spacing: 'base',
  },
)

export const TX_SECTION_VARIANTS = sectionVariants.variants
export const TX_SECTION_DEFAULTS = sectionVariants.defaults

export type SectionSurface = keyof typeof TX_SECTION_VARIANTS.surface
export type SectionSpacing = keyof typeof TX_SECTION_VARIANTS.spacing
export type SectionHeadingLevel = 2 | 3 | 4

export interface SectionProps {
  /** Section heading rendered in the band header. */
  title?: string
  /** Optional concise description rendered under `title`. */
  description?: string
  /** Whether the section applies internal padding. Defaults to `true`. */
  padded?: boolean
  /** Surface presentation (`'refraction' | 'solid' | 'elevated' | 'recessed' | 'plain'`). Inherits `<TxSurfaceProvider>` when omitted (defaults to `'refraction'`). */
  surface?: SectionSurface | TxSurfaceMode | TxLegacySurfaceMode
  /** Internal spacing rhythm (`'compact' | 'base' | 'relaxed'`). */
  spacing?: SectionSpacing
  /** Semantic HTML heading level (`2`–`4`). Defaults to `2`. */
  headingLevel?: SectionHeadingLevel
  /** Adds a subtle divider between the section header and body. */
  divided?: boolean
}
