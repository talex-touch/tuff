import type { PageHeaderHeadingLevel, PageHeaderProps, PageHeaderSpacing } from './src/types'
import { withInstall } from '../../../utils/withInstall'
import component from './src/TxPageHeader.vue'
import { TX_PAGE_HEADER_DEFAULTS, TX_PAGE_HEADER_VARIANTS } from './src/types'

const TxPageHeader = withInstall(component)

export { TX_PAGE_HEADER_DEFAULTS, TX_PAGE_HEADER_VARIANTS, TxPageHeader }
export { TxPageHeader as PageHeader }
export type { PageHeaderHeadingLevel, PageHeaderProps, PageHeaderSpacing }
export type TxPageHeaderInstance = InstanceType<typeof component>

export default TxPageHeader
