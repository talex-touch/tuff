import { withInstall } from '@talex-touch/tuffex/utils'
import TxDeploymentDeck from './src/TxDeploymentDeck.vue'

const DeploymentDeck = withInstall(TxDeploymentDeck)

export { DeploymentDeck, TxDeploymentDeck }
export { formatStageDuration, renderDeploymentMatrix, sampleMatrixIntensity } from './src/matrix'
export type {
  DeploymentDeckProps,
  DeploymentDeckSelectPayload,
  DeploymentDeckStage,
  DeploymentDeckStageStatus,
  DeploymentDeckTheme,
  DeploymentDeckTone,
} from './src/types'
export type TxDeploymentDeckInstance = InstanceType<typeof TxDeploymentDeck>

export default DeploymentDeck
