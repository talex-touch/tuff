import type {
  NeonTextEmits,
  NeonTextExpose,
  NeonTextFlicker,
  NeonTextIgnition,
  NeonTextProps,
  NeonTextTheme,
} from './src/types'
import { withInstall } from '../../../utils/withInstall'
import TxNeonText from './src/TxNeonText.vue'

const NeonText = withInstall(TxNeonText)

export { NeonText, TxNeonText }
export type { NeonTextEmits, NeonTextExpose, NeonTextFlicker, NeonTextIgnition, NeonTextProps, NeonTextTheme }
export type TxNeonTextInstance = InstanceType<typeof TxNeonText>

export default NeonText
