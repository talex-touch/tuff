import type {
  SurfaceIconBadgePlacement,
  SurfaceIconEmits,
  SurfaceIconLabelPlacement,
  SurfaceIconPresetSize,
  SurfaceIconProps,
  SurfaceIconSize,
  SurfaceIconSurface,
  SurfaceIconTone,
} from './src/types'
import { withInstall } from '../../../utils/withInstall'
import TxSurfaceIconComponent from './src/TxSurfaceIcon.vue'

/**
 * TxSurfaceIcon — standalone multi-surface icon tile combining `TxIcon`, calibrated surfaces
 * (`none` / `solid` / `tinted` / `TxBaseSurface` / `TxGlassSurface` lens / `TxTouchSurface`),
 * 4-corner anchored `TxBadge`, flexible outside/inside labels, and tactile hover/touch/click glow FX.
 */
const TxSurfaceIcon = withInstall(TxSurfaceIconComponent)
const SurfaceIcon = TxSurfaceIcon

export { SurfaceIcon, TxSurfaceIcon }
export type {
  SurfaceIconBadgePlacement,
  SurfaceIconEmits,
  SurfaceIconLabelPlacement,
  SurfaceIconPresetSize,
  SurfaceIconProps,
  SurfaceIconSize,
  SurfaceIconSurface,
  SurfaceIconTone,
}
export type TxSurfaceIconInstance = InstanceType<typeof TxSurfaceIconComponent>

export default TxSurfaceIcon
