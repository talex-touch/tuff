import { withInstall } from '@talex-touch/tuffex/utils'
import TxToolConfirmation from './src/TxToolConfirmation.vue'

const ToolConfirmation = withInstall(TxToolConfirmation)

export { ToolConfirmation, TxToolConfirmation }
export type TxToolConfirmationInstance = InstanceType<typeof TxToolConfirmation>

export default ToolConfirmation
