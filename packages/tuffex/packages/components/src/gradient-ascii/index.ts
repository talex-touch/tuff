import { withInstall } from '../../../utils/withInstall'
import TxGradientAscii from './src/TxGradientAscii.vue'

const GradientAscii = withInstall(TxGradientAscii)

export { GradientAscii, TxGradientAscii }
export { GRADIENT_ASCII_PRESETS, parseColorList, renderGradientAscii, sampleAsciiField, sampleRamp } from './src/engine'
export type {
  GradientAsciiClickEffect,
  GradientAsciiPreset,
  GradientAsciiProps,
  GradientAsciiShape,
  GradientAsciiTheme,
} from './src/types'
export type TxGradientAsciiInstance = InstanceType<typeof TxGradientAscii>

export default GradientAscii
