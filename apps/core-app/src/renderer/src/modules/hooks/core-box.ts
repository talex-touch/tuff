import type { DivisionBoxConfig, SessionMeta } from '@talex-touch/utils'
import { isDivisionBox as checkIsDivisionBox } from '@talex-touch/utils/renderer'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { reactive } from 'vue'
import { devLog } from '~/utils/dev-log'
import {
  resetCompositorFreezeOverride,
  setCompositorFrozen
} from '~/modules/platform/compositor-freeze'
import { coreBoxSummonEvent } from '~/modules/box/adapter/hooks/summon-event'
import { useStartupInfo } from './useStartupInfo'

/**
 * DivisionBox initial data from unified channel
 */
export interface DivisionBoxInitialData {
  type: 'division-box'
  sessionId: string
  config: DivisionBoxConfig
  meta: SessionMeta
  theme: { dark: boolean }
}

/**
 * Window type state
 * Uses arg-mapper protocol for initial detection
 */
function detectDivisionBox(): boolean {
  try {
    return checkIsDivisionBox()
  } catch {
    return false
  }
}

const initialType = detectDivisionBox() ? 'division-box' : 'corebox'
const transport = useTuffTransport()
const { startupInfo } = useStartupInfo()

export const windowState = reactive<{
  type: 'corebox' | 'division-box'
  divisionBox: DivisionBoxInitialData | null
}>({
  type: initialType,
  divisionBox: null
})

if (initialType === 'division-box') {
  document.body.classList.add('core-box', 'division-box')
}

try {
  transport.on(CoreBoxEvents.ui.trigger, (payload) => {
    if (!payload || typeof payload !== 'object') return

    const message = payload as Record<string, unknown>
    const type = message.type
    const sessionId = typeof message.sessionId === 'string' ? message.sessionId : undefined
    const config = message.config as DivisionBoxConfig | undefined
    const meta = message.meta as SessionMeta | undefined
    const show = message.show
    const id = message.id

    devLog('[core-box.ts] Received CoreBox UI trigger', {
      show,
      id,
      type,
      startupInfoId: startupInfo.value?.id
    })

    if (type === 'division-box') {
      devLog('[DivisionBox] entrance', {
        sessionId,
        title: meta?.title,
        pluginId: meta?.pluginId,
        keepAlive: meta?.keepAlive,
        size: meta?.size
      })
      windowState.type = 'division-box'
      if (sessionId && config && meta) {
        windowState.divisionBox = {
          type: 'division-box',
          sessionId,
          config,
          meta,
          theme: { dark: document.documentElement.classList.contains('dark') }
        }
      }
      document.body.classList.add('core-box', 'division-box')
      resetCompositorFreezeOverride()
      return
    }

    if (
      typeof id === 'number' &&
      startupInfo.value?.id !== undefined &&
      id !== startupInfo.value.id
    ) {
      devLog('[core-box.ts] ID mismatch, skipping', {
        receivedId: id,
        startupInfoId: startupInfo.value.id
      })
      return
    }

    // Always keep core-box class - CoreBox is a separate window,
    // visibility is controlled by the window itself, not CSS class
    if (!document.body.classList.contains('core-box')) {
      devLog('[core-box.ts] Adding core-box class to body')
      document.body.classList.add('core-box')
    }

    if (show === true) {
      // Unfreeze compositor BEFORE dispatching corebox:shown so reveal/entrance animations run on Frame 0.
      setCompositorFrozen(false)
      // CoreBox.vue owns the input ref and performs the focus after its next render.
      window.dispatchEvent(new CustomEvent('corebox:shown'))
    }
    // Note: We no longer remove core-box class on hide - the window visibility
    // is controlled by the main process, not by CSS class
  })
  transport.on(coreBoxSummonEvent, (payload) => {
    if (!payload || typeof payload !== 'object') return
    if (
      typeof payload.id === 'number' &&
      startupInfo.value?.id !== undefined &&
      payload.id !== startupInfo.value.id
    ) {
      return
    }
    if (!document.body.classList.contains('core-box')) {
      document.body.classList.add('core-box')
    }
    if (payload.show === true) {
      // Unfreeze compositor BEFORE dispatching corebox:shown so reveal/entrance animations run on Frame 0.
      setCompositorFrozen(false)
      window.dispatchEvent(new CustomEvent('corebox:shown'))
    }
  })
} catch {
  /* ignore */
}

/**
 * Check if running in DivisionBox mode
 */
export function isDivisionBoxMode(): boolean {
  return windowState.type === 'division-box'
}

/**
 * Get DivisionBox config
 */
export function getDivisionBoxConfig(): DivisionBoxConfig | null {
  return windowState.divisionBox?.config ?? null
}

export function useCoreBox(): void {
  // Trigger listener already registered at module load
}
