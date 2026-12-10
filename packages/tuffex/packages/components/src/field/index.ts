import type { FieldProps, FieldSize, FieldSlotProps, FieldValidation } from './src/types'
import { withInstall } from '../../../utils/withInstall'
import component from './src/TxField.vue'
import { TX_FIELD_DEFAULTS, TX_FIELD_VARIANTS } from './src/types'

const TxField = withInstall(component)

export { TX_FIELD_DEFAULTS, TX_FIELD_VARIANTS, TxField }
export { TxField as Field }
export type { FieldProps, FieldSize, FieldSlotProps, FieldValidation }
export type TxFieldInstance = InstanceType<typeof component>

export default TxField
