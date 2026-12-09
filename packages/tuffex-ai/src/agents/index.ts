import type { AgentItemProps, AgentsListGroup, AgentsListProps } from './src/types'
import { withInstall } from '@talex-touch/tuffex/utils'
import TxAgentItem from './src/TxAgentItem.vue'
import TxAgentsList from './src/TxAgentsList.vue'

const AgentItem = withInstall(TxAgentItem)
const AgentsList = withInstall(TxAgentsList)

export { AgentItem, AgentsList, TxAgentItem, TxAgentsList }
export type { AgentItemProps, AgentsListGroup, AgentsListProps }

export default AgentsList
