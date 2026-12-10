import type { SectionHeadingLevel, SectionProps, SectionSpacing, SectionSurface } from './src/types'
import { withInstall } from '../../../utils/withInstall'
import component from './src/TxSection.vue'
import { TX_SECTION_DEFAULTS, TX_SECTION_VARIANTS } from './src/types'

const TxSection = withInstall(component)

export { TX_SECTION_DEFAULTS, TX_SECTION_VARIANTS, TxSection }
export { TxSection as Section }
export type { SectionHeadingLevel, SectionProps, SectionSpacing, SectionSurface }
export type TxSectionInstance = InstanceType<typeof component>

export default TxSection
