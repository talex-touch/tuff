import type {
  BaseSurfaceMode,
  BaseSurfacePreset,
  BaseSurfaceProps,
  BaseSurfaceRefractionProfile,
  BaseSurfaceRefractionRenderer,
  BaseSurfaceRefractionTone,
} from './src/types'
import { registerTxSurfaceRenderer, TX_FX_SURFACE_MODES, withInstall  } from '@talex-touch/tuffex/utils'
import TxFlowLight from '../flow-light/src/TxFlowLight.vue'
import TxBaseSurface from './src/TxBaseSurface.vue'

const BaseSurface = withInstall(TxBaseSurface)

/**
 * Registers `TxBaseSurface` (and `TxFlowLight`) as the optical FX surface renderer
 * for `<TxSurfaceProvider mode="refraction">` and descendant Layer 1 containers.
 */
export function registerBaseSurfaceRenderer(): () => void {
  return registerTxSurfaceRenderer({
    id: 'tuffex-fx-base-surface',
    modes: TX_FX_SURFACE_MODES,
    component: TxBaseSurface,
    flowLightComponent: TxFlowLight,
    priority: 10,
  })
}

export { BaseSurface, TxBaseSurface }
export {
  getSurfaceEnvironment,
  getSurfacePerformanceMode,
  notifySurfaceWindowMotion,
  setSurfacePerformanceMode,
  setSurfacePowerSaving,
  SURFACE_LOW_BATTERY_LEVEL,
  SURFACE_MOTION_SETTLE_MS,
  SURFACE_POINTER_SPEED_THRESHOLD,
  useSurfaceMotionGuard,
} from './src/surface-environment'
export type { SurfaceFrameTier, SurfacePerformanceMode } from './src/surface-environment'
export type {
  BaseSurfaceMode,
  BaseSurfacePreset,
  BaseSurfaceProps,
  BaseSurfaceRefractionProfile,
  BaseSurfaceRefractionRenderer,
  BaseSurfaceRefractionTone,
}
export type TxBaseSurfaceInstance = InstanceType<typeof TxBaseSurface>

export default BaseSurface
