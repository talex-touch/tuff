import type {
  Breakpoint,
  GridAlign,
  GridGap,
  GridGapToken,
  GridItemProps,
  GridProps,
  GridVariant,
  Responsive,
} from './src/types'
import { withInstall } from '../../../utils/withInstall'
import TxGrid from './src/TxGrid.vue'
import TxGridItem from './src/TxGridItem.vue'
import { TX_GRID_DEFAULTS, TX_GRID_VARIANTS } from './src/types'

withInstall(TxGrid)
withInstall(TxGridItem)

export { TX_GRID_DEFAULTS, TX_GRID_VARIANTS, TxGrid, TxGridItem }
export { TxGrid as Grid, TxGridItem as GridItem }
export type {
  Breakpoint,
  GridAlign,
  GridGap,
  GridGapToken,
  GridItemProps,
  GridProps,
  GridVariant,
  Responsive,
}
export type TxGridInstance = InstanceType<typeof TxGrid>
export type TxGridItemInstance = InstanceType<typeof TxGridItem>

export default TxGrid
