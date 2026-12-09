import { withInstall } from '@talex-touch/tuffex/utils'
import TxMessageActions from './src/TxMessageActions.vue'

const MessageActions = withInstall(TxMessageActions)

export { MessageActions, TxMessageActions }
export type TxMessageActionsInstance = InstanceType<typeof TxMessageActions>

export default MessageActions
