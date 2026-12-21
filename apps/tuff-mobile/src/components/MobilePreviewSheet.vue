<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCompanionStore } from '@/stores/companion'

const store = useCompanionStore()
const { t } = useI18n()

const visible = computed({
  get: () => store.previewSheetOpen,
  set: (v: boolean) => { store.previewSheetOpen = v },
})

const selectedPreviewId = ref('')
const loadingSnap = ref(false)
const zoomed = ref(false)
const pin = ref<{ xRatio: number, yRatio: number } | null>(null)
const pinNote = ref('')
const sendingPin = ref(false)

const snapDataUrl = computed(() => {
  const s = store.activePreviewSnapshot
  if (!s?.imageBase64)
    return ''
  return `data:${s.mimeType || 'image/png'};base64,${s.imageBase64}`
})

async function refreshSnapshot(previewId?: string): Promise<void> {
  loadingSnap.value = true
  try {
    await store.capturePreviewSnapshot(previewId || selectedPreviewId.value || undefined)
  }
  finally {
    loadingSnap.value = false
  }
}

watch(visible, async (open) => {
  if (!open)
    return
  pin.value = null
  pinNote.value = ''
  await store.refreshPreviews()
  selectedPreviewId.value = store.previews[0]?.id ?? ''
  await refreshSnapshot(selectedPreviewId.value)
})

function onImageTap(event: MouseEvent): void {
  const target = event.currentTarget as HTMLElement | null
  if (!target)
    return
  const rect = target.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0)
    return
  const xRatio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  const yRatio = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
  pin.value = { xRatio, yRatio }
}

async function submitPinSteer(): Promise<void> {
  if (!pin.value || !pinNote.value.trim() || sendingPin.value)
    return
  sendingPin.value = true
  try {
    const pid = store.activePreviewSnapshot?.previewId || selectedPreviewId.value || 'preview-active'
    await store.annotatePreviewAndSteer(pid, pin.value.xRatio, pin.value.yRatio, pinNote.value)
    pin.value = null
    pinNote.value = ''
    store.previewSheetOpen = false
  }
  finally {
    sendingPin.value = false
  }
}
</script>

<template>
  <TxDrawer
    v-model:visible="visible"
    direction="bottom"
    size="88%"
    surface="refraction"
    :title="t('preview.title')"
    :show-footer="false"
    :close-label="t('scanner.close')"
  >
    <div
      class="flex flex-col gap-3.5 pb-5"
      style="padding-bottom: calc(20px + var(--tx-safe-bottom));"
      data-testid="mobile-preview-sheet"
    >
      <!-- Preview tab selector -->
      <div v-if="store.previews.length > 0" class="flex items-center gap-1.5 overflow-x-auto pb-0.5">
        <button
          v-for="tab in store.previews"
          :key="tab.id"
          type="button"
          class="shrink-0 min-h-[40px] px-3 rounded-full border-0 text-xs cursor-pointer flex items-center gap-1.5"
          :class="selectedPreviewId === tab.id ? 'bg-tx-base ring-tx-strong text-tx-primary font-semibold' : 'bg-tx-recessed text-tx-subtle'"
          @click="selectedPreviewId = tab.id; refreshSnapshot(tab.id)"
        >
          <span class="truncate max-w-[160px]">{{ tab.title }}</span>
          <TxTag
            v-if="tab.consoleErrorCount > 0"
            :label="String(tab.consoleErrorCount)"
            color="var(--tx-color-danger)"
            variant="soft"
            size="sm"
            pill
          />
        </button>
      </div>

      <!-- Toolbar -->
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs text-tx-subtle">{{ t('preview.tapToPinHint') }}</span>
        <div class="flex items-center gap-1.5">
          <TxButton variant="ghost" size="sm" @click="zoomed = !zoomed">
            {{ zoomed ? t('preview.zoomFit') : t('preview.zoomIn') }}
          </TxButton>
          <TxButton variant="secondary" size="sm" :loading="loadingSnap" @click="refreshSnapshot()">
            {{ t('preview.refresh') }}
          </TxButton>
        </div>
      </div>

      <!-- Interactive Pinch/Tap Screenshot Stage -->
      <div
        class="relative rounded-2xl overflow-auto bg-tx-recessed ring-tx-line max-h-[44dvh]"
        data-no-edge-swipe="true"
      >
        <div
          v-if="snapDataUrl"
          class="relative inline-block cursor-crosshair"
          :style="{ width: zoomed ? '160%' : '100%' }"
          data-testid="preview-snapshot-stage"
          @click="onImageTap"
        >
          <img :src="snapDataUrl" :alt="store.activePreviewSnapshot?.title || 'Preview'" class="block w-full h-auto">
          <span
            v-if="pin"
            class="absolute w-6 h-6 -ml-3 -mt-3 rounded-full bg-[var(--tx-color-danger)] ring-2 ring-white flex items-center justify-center text-[10px] text-white font-bold pointer-events-none"
            :style="{ left: `${pin.xRatio * 100}%`, top: `${pin.yRatio * 100}%` }"
            data-testid="preview-pin-marker"
          >
            !
          </span>
        </div>
        <div v-else class="py-12 text-center text-xs text-tx-subtle">
          {{ loadingSnap ? t('preview.capturing') : t('preview.empty') }}
        </div>
      </div>

      <!-- Console Errors -->
      <div
        v-if="store.activePreviewSnapshot?.consoleErrors?.length"
        class="tm-surface-recessed p-3 space-y-1"
      >
        <div class="text-xs font-semibold text-tx-danger">
          {{ t('preview.consoleErrors', { count: store.activePreviewSnapshot.consoleErrors.length }) }}
        </div>
        <p
          v-for="(err, idx) in store.activePreviewSnapshot.consoleErrors"
          :key="idx"
          class="text-[11px] font-mono text-tx-regular m-0 break-all"
        >
          {{ err }}
        </p>
      </div>

      <!-- Pin Annotation -> Steer composer -->
      <div v-if="pin" class="tm-surface-card p-3 space-y-2.5" data-testid="preview-pin-composer">
        <div class="text-xs font-medium text-tx-primary">
          {{ t('preview.pinCoords', { x: Math.round(pin.xRatio * 100), y: Math.round(pin.yRatio * 100) }) }}
        </div>
        <TxInput v-model="pinNote" :placeholder="t('preview.pinPlaceholder')" data-testid="preview-pin-input" />
        <div class="grid grid-cols-2 gap-2">
          <TxButton variant="ghost" size="md" block @click="pin = null; pinNote = ''">
            {{ t('newSession.cancel') }}
          </TxButton>
          <TxButton
            variant="warning"
            size="md"
            block
            :loading="sendingPin"
            :disabled="!pinNote.trim()"
            data-testid="preview-pin-send"
            @click="submitPinSteer"
          >
            {{ t('preview.sendPinSteer') }}
          </TxButton>
        </div>
      </div>
    </div>
  </TxDrawer>
</template>
