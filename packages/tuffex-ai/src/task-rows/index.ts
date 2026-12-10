import type {
  TaskRowDetail,
  TaskRowItem,
  TaskRowsProps,
  TaskRowStatus,
  TaskRowsVariant,
} from './src/types'
import { withInstall } from '@talex-touch/tuffex/utils'
import component from './src/TxTaskRows.vue'

const TxTaskRows = withInstall(component)

export { TxTaskRows }
export type {
  TaskRowDetail,
  TaskRowItem,
  TaskRowsProps,
  TaskRowStatus,
  TaskRowsVariant,
}
export type TxTaskRowsInstance = InstanceType<typeof component>

export default TxTaskRows
