<script setup lang="ts">
import type { TuffItem } from '@talex-touch/utils'
import type {
  MetaActionExecuteRequest,
  MetaPageChangeRequest,
  MetaShowRequest
} from '@talex-touch/utils/transport/events/types/meta-overlay'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { MetaOverlayEvents } from '@talex-touch/utils/transport/events/meta-overlay'
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import MetaPanelCard from '~/components/meta/MetaPanelCard.vue'
import { useMotionGate } from '~/modules/box/adapter/hooks/useMotionGate'
import { useMetaPanelController } from '~/modules/box/meta-actions/useMetaPanelController'
import { getCurrentRendererPlatformState } from '~/modules/platform/renderer-platform'
import { createRendererLogger } from '~/utils/renderer-log'
import { COREBOX_FLOW_TRANSFER_ACTION_ID } from '../../../../shared/events/corebox-scenes'

/**
 * The ⌘K action panel `WebContentsView` host: floats above attached plugin UI views in a
 * full-window transparent overlay document. Shared page stack, Open-With lookup, Flow integration,
 * filtering, and keyboard logic live in `useMetaPanelController` + `MetaPanelCard`.
 */

const { t } = useI18n()
const transport = useTuffTransport()
const metaOverlayLog = createRendererLogger('MetaOverlay')
const { platform, isMac } = getCurrentRendererPlatformState()

const META_OVERLAY_READY_RETRY_DELAYS_MS = [250, 1_000, 3_000] as const
let readyRetryIndex = 0
let readyRetryTimer: ReturnType<typeof setTimeout> | null = null
let rendererMounted = false

const visible = ref(false)
// Opaque transport record: a deep ref would proxy `item`, and a Proxy cannot be structured-cloned
// on the way back to main (channel-transport-contracts).
const request = shallowRef<MetaShowRequest | null>(null)
// The overlay is a separate lightweight window, with one motion gate of its own.
const { shouldAnimate } = useMotionGate()

function sendActionExecute(payload: MetaActionExecuteRequest): void {
  void transport
    .send(MetaOverlayEvents.action.execute, payload)
    .then((response) => {
      if (response && response.success === false) {
        throw new Error(response.error || 'MetaOverlay action failed')
      }
    })
    .catch((error) => {
      metaOverlayLog.error('Failed to execute action', error)
    })
}

const controller = useMetaPanelController({
  listId: 'meta-panel-list',
  transport,
  t,
  platform,
  isMac,
  visible,
  request,
  isolateHostKeyboard: false,
  onPageChange(report: MetaPageChangeRequest) {
    void transport.send(MetaOverlayEvents.ui.page, report).catch((error) => {
      metaOverlayLog.error('Failed to report the panel page', error)
    })
  },
  onClose() {
    void transport.send(MetaOverlayEvents.ui.hide).catch((error) => {
      metaOverlayLog.error('Failed to hide', error)
    })
  },
  onExecuteAction({ row, item }) {
    visible.value = false
    const payload: MetaActionExecuteRequest & { item?: TuffItem } = {
      actionId: row.id,
      itemId: item?.id ?? '',
      item: item ?? undefined
    }
    // Dispatch is observed asynchronously, but the UI lock belongs only to this click.
    sendActionExecute(payload)
  },
  onExecuteFlowTransfer({ selection, item }) {
    visible.value = false
    sendActionExecute({
      actionId: COREBOX_FLOW_TRANSFER_ACTION_ID,
      itemId: item?.id ?? '',
      item: item ?? undefined,
      flow: selection
    })
  }
})

// Listen for show/hide messages from main process via IPC
const unregShow = transport.on(MetaOverlayEvents.ui.show, (data: MetaShowRequest) => {
  request.value = data
  controller.openRequest(data)
  visible.value = true
  return { accepted: true }
})

const unregHide = transport.on(MetaOverlayEvents.ui.hide, () => {
  visible.value = false
  controller.resetOnHide()
})

function scheduleReadyRetry(): void {
  const delay = META_OVERLAY_READY_RETRY_DELAYS_MS[readyRetryIndex]
  if (!rendererMounted || delay === undefined) return
  readyRetryIndex += 1
  readyRetryTimer = setTimeout(announceReady, delay)
}

function announceReady(): void {
  if (!rendererMounted) return
  try {
    void transport
      .send(MetaOverlayEvents.ui.ready)
      .then((response) => {
        if (response?.accepted === false) scheduleReadyRetry()
      })
      .catch((error) => {
        metaOverlayLog.error('Failed to announce MetaOverlay readiness', error)
        scheduleReadyRetry()
      })
  } catch (error) {
    metaOverlayLog.error('Failed to announce MetaOverlay readiness', error)
    scheduleReadyRetry()
  }
}

// Register keyboard handling before announcing readiness. Main can release a queued show request
// as soon as the ready call reaches it, so every listener needed by the visible panel must exist.
onMounted(() => {
  rendererMounted = true
  window.addEventListener('keydown', controller.handleKeyDown, true)
  announceReady()
})

onBeforeUnmount(() => {
  rendererMounted = false
  if (readyRetryTimer) {
    clearTimeout(readyRetryTimer)
    readyRetryTimer = null
  }
  unregShow()
  unregHide()
  window.removeEventListener('keydown', controller.handleKeyDown, true)
})
</script>

<template>
  <Transition name="meta-panel" @leave="controller.endLeave">
    <div
      v-if="visible"
      class="MetaOverlay"
      :style="controller.overlayStyle.value"
      @click.self="controller.handleClose"
    >
      <MetaPanelCard :controller="controller" :should-animate="shouldAnimate" />
    </div>
  </Transition>
</template>

<style scoped lang="scss">
/**
 * The light dim over the launcher: from the overlay token, on every platform and in both themes.
 * No backdrop blur on the dim layer, because a transparent child WebContentsView cannot sample
 * views underneath on macOS (electron#45206).
 */
.MetaOverlay {
  position: fixed;
  inset: 0;
  z-index: 10000;
  background: color-mix(in srgb, var(--tx-overlay-color) 20%, transparent);
}

// Entering only: the card leaves at once (`endLeave`).
.meta-panel-enter-active {
  transition: opacity 0.12s ease-out;
}

.meta-panel-enter-active :deep(.MetaPanel) {
  transition:
    opacity 0.12s ease-out,
    transform 0.12s ease-out;
}

.meta-panel-enter-from {
  opacity: 0;
}

.meta-panel-enter-from :deep(.MetaPanel) {
  opacity: 0;
  transform: translateY(4px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .meta-panel-enter-active :deep(.MetaPanel) {
    transition: opacity 0.12s ease-out;
  }

  .meta-panel-enter-from :deep(.MetaPanel) {
    transform: none;
  }
}
</style>
