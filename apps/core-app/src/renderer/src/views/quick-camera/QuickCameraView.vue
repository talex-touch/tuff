<script setup lang="ts">
import { useTuffTransport } from '@talex-touch/utils/transport'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  CameraStreamController,
  type CameraDeviceInfo,
  type CameraErrorCode,
  type VideoSurfaceLike
} from './camera-stream-controller'
import { resolveQuickCameraMessages } from './messages'
import { QuickCameraEvents } from './quick-camera-events'

const transport = useTuffTransport()
const { locale } = useI18n()

const copy = computed(() => resolveQuickCameraMessages(locale.value))

const videoRef = ref<HTMLVideoElement | null>(null)
const devices = ref<CameraDeviceInfo[]>([])
const selectedDeviceId = ref<string>('')
const mirrored = ref(true)
const loading = ref(true)
const snapping = ref(false)
const flashVisible = ref(false)
const errorCode = ref<CameraErrorCode | null>(null)
const toastMessage = ref<string | null>(null)
const toastTone = ref<'success' | 'error'>('success')

let controller: CameraStreamController | null = null
let flashTimer: ReturnType<typeof setTimeout> | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null
let disposePrepareClose: (() => void) | null = null

const isReady = computed(() => !loading.value && errorCode.value === null)

const errorHeading = computed(() => {
  if (errorCode.value === 'PERMISSION_DENIED') return copy.value.permissionDeniedTitle
  if (errorCode.value === 'NOT_FOUND') return copy.value.noCameraTitle
  return copy.value.genericErrorTitle
})

const errorBody = computed(() => {
  if (errorCode.value === 'PERMISSION_DENIED') return copy.value.permissionDeniedBody
  if (errorCode.value === 'NOT_FOUND') return copy.value.noCameraBody
  return copy.value.permissionDeniedBody
})

function clearUiTimers(): void {
  if (flashTimer !== null) {
    clearTimeout(flashTimer)
    flashTimer = null
  }
  if (toastTimer !== null) {
    clearTimeout(toastTimer)
    toastTimer = null
  }
}

function showToast(message: string, tone: 'success' | 'error'): void {
  if (toastTimer !== null) {
    clearTimeout(toastTimer)
    toastTimer = null
  }
  toastMessage.value = message
  toastTone.value = tone
  toastTimer = setTimeout(() => {
    toastTimer = null
    toastMessage.value = null
  }, 2200)
}

function triggerFlash(): void {
  if (flashTimer !== null) {
    clearTimeout(flashTimer)
    flashTimer = null
  }
  flashVisible.value = true
  flashTimer = setTimeout(() => {
    flashTimer = null
    flashVisible.value = false
  }, 180)
}

async function startCamera(deviceId?: string): Promise<void> {
  if (!controller) return
  loading.value = true
  errorCode.value = null

  if (videoRef.value) {
    controller.attachVideoElement(videoRef.value as unknown as VideoSurfaceLike)
  }

  const outcome = await controller.start(deviceId || undefined)
  devices.value = outcome.devices
  if (outcome.activeDeviceId) {
    selectedDeviceId.value = outcome.activeDeviceId
  }

  if (!outcome.ok) {
    errorCode.value = outcome.errorCode ?? 'START_FAILED'
  }
  loading.value = false
}

async function handleDeviceChange(event: Event): Promise<void> {
  const select = event.target as HTMLSelectElement | null
  const nextDeviceId = select?.value ?? ''
  if (!nextDeviceId || nextDeviceId === selectedDeviceId.value) return
  selectedDeviceId.value = nextDeviceId
  await startCamera(nextDeviceId)
}

function toggleMirror(): void {
  mirrored.value = !mirrored.value
}

async function handleSnapPhoto(): Promise<void> {
  if (!controller || !isReady.value || snapping.value) return
  snapping.value = true
  try {
    const dataUrl = controller.capturePngDataUrl(mirrored.value)
    if (!dataUrl) {
      showToast(copy.value.copyFailedToast, 'error')
      return
    }
    triggerFlash()
    const result = await transport.send(QuickCameraEvents.copyPng, { dataUrl })
    if (result?.ok) {
      showToast(copy.value.copiedToast, 'success')
    } else {
      showToast(result?.message || copy.value.copyFailedToast, 'error')
    }
  } catch {
    showToast(copy.value.copyFailedToast, 'error')
  } finally {
    snapping.value = false
  }
}

function releaseCameraImmediately(): void {
  clearUiTimers()
  controller?.stopAllTracks()
}

function handleClose(): void {
  releaseCameraImmediately()
  void transport.send(QuickCameraEvents.close, undefined).catch(() => {
    window.close()
  })
}

async function handleOpenPrivacySettings(): Promise<void> {
  await transport.send(QuickCameraEvents.openPrivacySettings, undefined).catch(() => {})
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    handleClose()
    return
  }

  const target = event.target as HTMLElement | null
  const inSelect = target?.tagName === 'SELECT'
  if (inSelect) return

  if (event.key === 'm' || event.key === 'M') {
    event.preventDefault()
    toggleMirror()
    return
  }

  if (
    event.code === 'Space' ||
    ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's')
  ) {
    event.preventDefault()
    void handleSnapPhoto()
  }
}

onMounted(() => {
  controller = new CameraStreamController({
    fallbackLabelPrefix: copy.value.cameraFallbackName
  })

  disposePrepareClose = transport.on(QuickCameraEvents.prepareClose, () => {
    releaseCameraImmediately()
  })

  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('beforeunload', releaseCameraImmediately)
  window.addEventListener('pagehide', releaseCameraImmediately)

  void startCamera()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('beforeunload', releaseCameraImmediately)
  window.removeEventListener('pagehide', releaseCameraImmediately)
  disposePrepareClose?.()
  disposePrepareClose = null
  clearUiTimers()
  controller?.dispose()
  controller = null
})
</script>

<template>
  <main class="QuickCamera" :aria-label="copy.title">
    <header class="QuickCamera-Header">
      <div class="QuickCamera-TitleGroup">
        <span class="QuickCamera-LiveDot" :class="{ 'is-live': isReady }" aria-hidden="true" />
        <span class="QuickCamera-Title">{{ copy.title }}</span>
        <span v-if="isReady" class="QuickCamera-Badge">{{ copy.liveBadge }}</span>
      </div>

      <div class="QuickCamera-HeaderActions">
        <select
          v-if="devices.length > 0"
          class="QuickCamera-DeviceSelect"
          :aria-label="copy.deviceSelectLabel"
          :value="selectedDeviceId"
          @change="handleDeviceChange"
        >
          <option v-for="device in devices" :key="device.deviceId" :value="device.deviceId">
            {{ device.label }}
          </option>
        </select>

        <button
          type="button"
          class="QuickCamera-IconButton"
          :aria-label="copy.closeCamera"
          :title="copy.closeCamera"
          @click="handleClose"
        >
          <span class="i-carbon-close" aria-hidden="true" />
        </button>
      </div>
    </header>

    <section class="QuickCamera-Stage">
      <video
        ref="videoRef"
        class="QuickCamera-Video"
        :class="{ 'is-mirrored': mirrored, 'is-hidden': !isReady }"
        autoplay
        playsinline
        muted
      />

      <div v-if="flashVisible" class="QuickCamera-Flash" aria-hidden="true" />

      <div v-if="loading" class="QuickCamera-StateOverlay" role="status" aria-live="polite">
        <span class="QuickCamera-Spinner" aria-hidden="true" />
        <p class="QuickCamera-StateText">{{ copy.connecting }}</p>
      </div>

      <div v-else-if="errorCode" class="QuickCamera-StateOverlay" role="alert">
        <span class="i-carbon-video-off QuickCamera-ErrorIcon" aria-hidden="true" />
        <p class="QuickCamera-ErrorHeading">{{ errorHeading }}</p>
        <p class="QuickCamera-StateText">{{ errorBody }}</p>
        <div class="QuickCamera-ErrorActions">
          <button
            type="button"
            class="QuickCamera-SecondaryButton"
            @click="startCamera(selectedDeviceId || undefined)"
          >
            {{ copy.retry }}
          </button>
          <button
            v-if="errorCode === 'PERMISSION_DENIED'"
            type="button"
            class="QuickCamera-PrimaryButton"
            @click="handleOpenPrivacySettings"
          >
            {{ copy.openPrivacySettings }}
          </button>
        </div>
      </div>

      <div
        v-if="toastMessage"
        class="QuickCamera-Toast"
        :class="toastTone === 'error' ? 'is-error' : 'is-success'"
        role="status"
        aria-live="polite"
      >
        {{ toastMessage }}
      </div>
    </section>

    <footer class="QuickCamera-Footer">
      <button
        type="button"
        class="QuickCamera-SecondaryButton"
        :aria-pressed="mirrored"
        @click="toggleMirror"
      >
        <span class="i-carbon-reflect-horizontal" aria-hidden="true" />
        <span>{{ mirrored ? copy.mirrorOn : copy.mirrorOff }}</span>
      </button>

      <button
        type="button"
        class="QuickCamera-PrimaryButton"
        :disabled="!isReady || snapping"
        @click="handleSnapPhoto"
      >
        <span class="i-carbon-camera" aria-hidden="true" />
        <span>{{ snapping ? copy.snapping : copy.snapToClipboard }}</span>
      </button>
    </footer>

    <div class="QuickCamera-Hint">{{ copy.shortcutHint }}</div>
  </main>
</template>

<style scoped lang="scss">
.QuickCamera {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: var(--tx-bg-color-page, #0e1116);
  color: var(--tx-text-color-primary, #f3f5fa);
  user-select: none;
  overflow: hidden;
}

.QuickCamera-Header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  background: rgba(15, 18, 24, 0.92);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  -webkit-app-region: drag;
}

.QuickCamera-TitleGroup {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.QuickCamera-LiveDot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.32);
  flex-shrink: 0;

  &.is-live {
    background: #22c55e;
    box-shadow: 0 0 8px rgba(34, 197, 94, 0.7);
  }
}

.QuickCamera-Title {
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}

.QuickCamera-Badge {
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(34, 197, 94, 0.16);
  color: #86efac;
}

.QuickCamera-HeaderActions {
  display: flex;
  align-items: center;
  gap: 6px;
  -webkit-app-region: no-drag;
}

.QuickCamera-DeviceSelect {
  max-width: 180px;
  height: 28px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.07);
  color: inherit;
  font-size: 12px;
  outline: none;

  &:focus-visible {
    box-shadow: 0 0 0 2px rgba(96, 165, 250, 0.7);
  }
}

.QuickCamera-IconButton {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  color: inherit;
  cursor: pointer;

  &:hover {
    background: rgba(255, 255, 255, 0.14);
  }

  &:focus-visible {
    outline: 2px solid rgba(96, 165, 250, 0.8);
    outline-offset: 1px;
  }
}

.QuickCamera-Stage {
  position: relative;
  flex: 1;
  min-height: 0;
  background: #07090d;
  overflow: hidden;
}

.QuickCamera-Video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;

  &.is-mirrored {
    transform: scaleX(-1);
  }

  &.is-hidden {
    opacity: 0;
  }
}

.QuickCamera-Flash {
  position: absolute;
  inset: 0;
  background: rgba(255, 255, 255, 0.85);
  pointer-events: none;
}

.QuickCamera-StateOverlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 20px;
  text-align: center;
  background: rgba(10, 12, 17, 0.86);
}

.QuickCamera-ErrorIcon {
  font-size: 28px;
  color: #f87171;
}

.QuickCamera-ErrorHeading {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.QuickCamera-StateText {
  margin: 0;
  max-width: 320px;
  font-size: 13px;
  color: rgba(243, 245, 250, 0.72);
}

.QuickCamera-ErrorActions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.QuickCamera-Spinner {
  width: 22px;
  height: 22px;
  border: 2px solid rgba(255, 255, 255, 0.2);
  border-top-color: #60a5fa;
  border-radius: 999px;
}

.QuickCamera-Toast {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;

  &.is-success {
    background: rgba(22, 163, 74, 0.92);
    color: #ffffff;
  }

  &.is-error {
    background: rgba(220, 38, 38, 0.92);
    color: #ffffff;
  }
}

.QuickCamera-Footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px 6px;
  background: rgba(15, 18, 24, 0.96);
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.QuickCamera-PrimaryButton,
.QuickCamera-SecondaryButton {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  &:focus-visible {
    outline: 2px solid rgba(96, 165, 250, 0.85);
    outline-offset: 1px;
  }
}

.QuickCamera-PrimaryButton {
  border: none;
  background: #2563eb;
  color: #ffffff;

  &:hover:not(:disabled) {
    background: #1d4ed8;
  }
}

.QuickCamera-SecondaryButton {
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.07);
  color: inherit;

  &:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.14);
  }
}

.QuickCamera-Hint {
  padding: 2px 12px 8px;
  background: rgba(15, 18, 24, 0.96);
  font-size: 11px;
  text-align: center;
  color: rgba(243, 245, 250, 0.5);
}
</style>
