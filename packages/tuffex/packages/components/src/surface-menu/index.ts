import type {
  SurfaceMenuAlign,
  SurfaceMenuEmits,
  SurfaceMenuEntry,
  SurfaceMenuItem,
  SurfaceMenuPanelBackground,
  SurfaceMenuProps,
} from './src/types'
import { withInstall } from '../../../utils/withInstall'
import TxSurfaceMenuComponent from './src/TxSurfaceMenu.vue'

/**
 * TxSurfaceMenu — standalone morphing liquid-glass action menu composing `TxSurfaceIcon`
 * and `TxPopover` with origin-matched spring expand motion, concentric sliding item highlight,
 * full WAI-ARIA keyboard navigation, and data-driven or slotted menu bodies.
 */
const TxSurfaceMenu = withInstall(TxSurfaceMenuComponent)
const SurfaceMenu = TxSurfaceMenu

export { SurfaceMenu, TxSurfaceMenu }
export type {
  SurfaceMenuAlign,
  SurfaceMenuEmits,
  SurfaceMenuEntry,
  SurfaceMenuItem,
  SurfaceMenuPanelBackground,
  SurfaceMenuProps,
}
export type TxSurfaceMenuInstance = InstanceType<typeof TxSurfaceMenuComponent>

export default TxSurfaceMenu
