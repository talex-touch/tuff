<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxModal } from '@talex-touch/tuffex/modal'
import { hasNavigator, hasWindow } from '@talex-touch/utils/env'
import { onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { scanNativeQrCode } from '@/platform/native-bridge'

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'detected': [rawValue: string]
  'fallbackPaste': []
}>()

const { t } = useI18n()
const videoRef = ref<HTMLVideoElement | null>(null)
const statusMessage = ref('')
const cameraActive = ref(false)

let stream: MediaStream | null = null
let scanRaf = 0

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>
}
type BarcodeDetectorCtor = new (opts?: { formats?: string[] }) => BarcodeDetectorLike

function stopCamera(): void {
  if (scanRaf) {
    cancelAnimationFrame(scanRaf)
    scanRaf = 0
  }
  if (stream) {
    for (const track of stream.getTracks())
      track.stop()
    stream = null
  }
  cameraActive.value = false
}

async function startScan(): Promise<void> {
  statusMessage.value = t('scanner.starting')
  cameraActive.value = false

  // 1. Prefer native Capacitor BarcodeScanner when inside iOS/Android container
  const nativeScan = await scanNativeQrCode()
  if (nativeScan) {
    emit('detected', nativeScan)
    emit('update:modelValue', false)
    return
  }

  // 2. Web BarcodeDetector + rear camera stream
  const DetectorCtor = hasWindow()
    ? (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
    : undefined

  if (!DetectorCtor || !hasNavigator() || !navigator.mediaDevices?.getUserMedia) {
    statusMessage.value = t('scanner.unsupported')
    return
  }

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    })
    const video = videoRef.value
    if (!video) {
      stopCamera()
      return
    }
    video.srcObject = stream
    await video.play()
    cameraActive.value = true
    statusMessage.value = t('scanner.hint')

    const detector = new DetectorCtor({ formats: ['qr_code'] })
    const tick = async () => {
      if (!props.modelValue || !cameraActive.value || !videoRef.value)
        return
      try {
        const codes = await detector.detect(videoRef.value)
        const hit = codes.find(c => c.rawValue?.trim())
        if (hit?.rawValue) {
          stopCamera()
          emit('detected', hit.rawValue.trim())
          emit('update:modelValue', false)
          return
        }
      }
      catch {
        // Frame not ready yet.
      }
      scanRaf = requestAnimationFrame(() => { void tick() })
    }
    scanRaf = requestAnimationFrame(() => { void tick() })
  }
  catch {
    statusMessage.value = t('scanner.permissionDenied')
    stopCamera()
  }
}

watch(() => props.modelValue, (open) => {
  if (open)
    void startScan()
  else
    stopCamera()
})

onBeforeUnmount(() => stopCamera())

function onUsePaste(): void {
  stopCamera()
  emit('update:modelValue', false)
  emit('fallbackPaste')
}
</script>

<template>
  <TxModal
    :model-value="modelValue"
    :title="t('scanner.title')"
    width="min(92vw, 400px)"
    surface="refraction"
    :close-label="t('scanner.close')"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex flex-col items-center gap-3.5">
      <div class="relative w-full aspect-square max-h-[280px] rounded-2xl overflow-hidden bg-tx-recessed ring-tx-line flex items-center justify-center">
        <video
          v-show="cameraActive"
          ref="videoRef"
          playsinline
          muted
          class="w-full h-full object-cover"
        />
        <div
          v-if="!cameraActive"
          class="flex flex-col items-center justify-center gap-2 px-6 text-center text-tx-subtle"
        >
          <span class="i-carbon-qr-code text-4xl opacity-60" aria-hidden="true" />
          <p class="text-xs leading-relaxed m-0">
            {{ statusMessage }}
          </p>
        </div>

        <!-- Subtle viewfinder corners when camera is active -->
        <div v-if="cameraActive" class="pointer-events-none absolute inset-8 rounded-2xl border-2 border-tx-primary opacity-80" />
      </div>

      <p v-if="cameraActive" class="text-xs text-tx-subtle text-center m-0">
        {{ statusMessage }}
      </p>

      <TxButton variant="secondary" size="md" block @click="onUsePaste">
        {{ t('scanner.usePaste') }}
      </TxButton>
    </div>
  </TxModal>
</template>
