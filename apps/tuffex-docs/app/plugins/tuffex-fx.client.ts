import { registerTuffexFxSurface } from '@talex-touch/tuffex-fx/surface-provider'
import '@talex-touch/tuffex-fx/base-surface/style.css'
import '@talex-touch/tuffex-fx/glass-surface/style.css'
import '@talex-touch/tuffex-fx/flow-light/style.css'

/**
 * Registers the optical refraction / glass surface renderer on client boot so
 * component docs demos and gallery specimens render default `refraction` surfaces optically.
 */
export default defineNuxtPlugin(() => {
  registerTuffexFxSurface()
})
