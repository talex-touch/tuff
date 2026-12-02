import type { SpinnerProps, SpinnerVariant } from './src/types'
import { withInstall } from '../../../utils/withInstall'
import TxSpinner from './src/TxSpinner.vue'

const Spinner = withInstall(TxSpinner)

export { Spinner, TxSpinner }
export type { SpinnerProps, SpinnerVariant }
export type TxSpinnerInstance = InstanceType<typeof TxSpinner>

export default Spinner
