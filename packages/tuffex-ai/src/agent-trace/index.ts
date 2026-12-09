import type {
  AgentTraceProps,
  AgentTraceRow,
  AgentTraceRowStatus,
  AgentTraceVariant,
} from './src/types'
import { withInstall } from '@talex-touch/tuffex/utils'
import component from './src/TxAgentTrace.vue'

const TxAgentTrace = withInstall(component)

export { TxAgentTrace }
export type {
  AgentTraceProps,
  AgentTraceRow,
  AgentTraceRowStatus,
  AgentTraceVariant,
}
export type TxAgentTraceInstance = InstanceType<typeof component>

export default TxAgentTrace
