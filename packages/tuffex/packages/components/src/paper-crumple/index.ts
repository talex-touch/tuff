import { withInstall } from '../../../utils/withInstall'
import TxPaperCrumple from './src/TxPaperCrumple.vue'

const PaperCrumple = withInstall(TxPaperCrumple)

export { PaperCrumple, TxPaperCrumple }
export { createPaperMesh, parsePaperHex, renderPaperCrumple } from './src/engine'
export type {
  PaperCrumpleImageFit,
  PaperCrumpleProps,
  PaperCrumpleReleaseMode,
} from './src/types'
export type TxPaperCrumpleInstance = InstanceType<typeof TxPaperCrumple>

export default PaperCrumple
