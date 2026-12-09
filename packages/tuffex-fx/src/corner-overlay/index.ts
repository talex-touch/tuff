import type { CornerOverlayPlacement, CornerOverlayProps } from './src/types'
import { withInstall } from '@talex-touch/tuffex/utils'
import TxCornerOverlay from './src/TxCornerOverlay.vue'

export type { CornerOverlayPlacement, CornerOverlayProps }

const CornerOverlay = withInstall(TxCornerOverlay)

export { CornerOverlay, TxCornerOverlay }
export type TxCornerOverlayInstance = InstanceType<typeof TxCornerOverlay>

export default CornerOverlay
