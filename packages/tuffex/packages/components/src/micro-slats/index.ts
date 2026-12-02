import { withInstall } from '../../../utils/withInstall'
import TxMicroSlats from './src/TxMicroSlats.vue'

const MicroSlats = withInstall(TxMicroSlats)

export { MicroSlats, TxMicroSlats }
export { MICRO_SLATS_PRESETS, parseSlatHex, renderMicroSlats, sampleSlatWave } from './src/engine'
export type { MicroSlatsPreset, MicroSlatsProps } from './src/types'
export type TxMicroSlatsInstance = InstanceType<typeof TxMicroSlats>

export default MicroSlats
