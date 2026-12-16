import {
  clearImplicitClipboardState,
  isClipboardDismissed,
  isClipboardFreshForAutoPaste
} from './clipboard-autopaste'
import { getLatestClipboard } from './useClipboardChannel'

export interface VisibilityClipboardTools {
  getLatestClipboard: typeof getLatestClipboard
  clearImplicitClipboardState: typeof clearImplicitClipboardState
  isClipboardDismissed: typeof isClipboardDismissed
  isClipboardFreshForAutoPaste: typeof isClipboardFreshForAutoPaste
}

const syncTools: VisibilityClipboardTools = {
  getLatestClipboard,
  clearImplicitClipboardState,
  isClipboardDismissed,
  isClipboardFreshForAutoPaste
}

export function getVisibilityClipboardToolsSync(): VisibilityClipboardTools | null {
  return syncTools
}

export function loadVisibilityClipboardTools(): Promise<VisibilityClipboardTools> {
  return Promise.resolve(syncTools)
}
