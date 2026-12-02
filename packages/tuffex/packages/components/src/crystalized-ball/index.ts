import { withInstall } from '../../../utils/withInstall'
import TxCrystalizedBall from './src/TxCrystalizedBall.vue'

const CrystalizedBall = withInstall(TxCrystalizedBall)

export { CrystalizedBall, TxCrystalizedBall }
export {
  createDustPool,
  CRYSTALIZED_BALL_PRESETS,
  parseBallHex,
  renderCrystalizedBall,
  stepDustPool,
} from './src/engine'
export type {
  CrystalizedBallMotion,
  CrystalizedBallParticleShape,
  CrystalizedBallPreset,
  CrystalizedBallProps,
  CrystalizedBallTheme,
} from './src/types'
export type TxCrystalizedBallInstance = InstanceType<typeof TxCrystalizedBall>

export default CrystalizedBall
