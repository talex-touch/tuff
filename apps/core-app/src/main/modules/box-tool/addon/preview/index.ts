import path from 'node:path'
import { app } from 'electron'
import { registerDefaultPreviewAbilities } from './abilities'
import { CalculationHistoryStore } from './calculation-history'
import {
  listPreviewAbilityInventory,
  listPreviewDynamicExecutionInventory
} from './preview-inventory'
import { PreviewProvider } from './preview-provider'
import { PreviewAbilityRegistry, previewSdk, registerPreviewAbility } from './preview-registry'

registerDefaultPreviewAbilities({ register: registerPreviewAbility })

function resolveCalculationHistoryPath(): string | null {
  try {
    const userData = typeof app?.getPath === 'function' ? app.getPath('userData') : ''
    return userData ? path.join(userData, 'preview-calculation-history.json') : null
  } catch {
    return null
  }
}

export const calculationHistoryStore = new CalculationHistoryStore({
  storagePath: resolveCalculationHistoryPath
})

export const previewProvider = new PreviewProvider(previewSdk, calculationHistoryStore)

export {
  CalculationHistoryStore,
  PreviewAbilityRegistry,
  listPreviewAbilityInventory,
  listPreviewDynamicExecutionInventory,
  registerPreviewAbility
}
