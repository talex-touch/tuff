import { registerTuffexFxSurface } from '@talex-touch/tuffex-fx/surface-provider'
import '@talex-touch/tuffex-fx/base-surface/style.css'
import '@talex-touch/tuffex-fx/glass-surface/style.css'
import '@talex-touch/tuffex-fx/flow-light/style.css'

/**
 * Registers the optical refraction / glass surface renderer on client boot so
 * Layer 1 TuffEx containers (`TxCard`, `TxModal`, `TxDrawer`, etc.) render real
 * refraction surfaces instead of degrading to solid fallback.
 */
export default defineNuxtPlugin(() => {
  registerTuffexFxSurface()
})
