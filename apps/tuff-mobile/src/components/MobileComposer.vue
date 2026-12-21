<script setup lang="ts">
import type { RemoteAsrBridge } from '@/composables/useVoiceInput'
import type { MessageAttachment, MessageVoiceClip, SendMessageMode } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useVoiceInput } from '@/composables/useVoiceInput'
import { captureNativeCameraPhoto, triggerHapticImpact, triggerHapticNotification } from '@/platform/native-bridge'
import VoiceOverlay from './VoiceOverlay.vue'

const props = withDefaults(defineProps<{
  streaming?: boolean
  disabled?: boolean
  keyboardOpen?: boolean
  remoteAsr?: () => RemoteAsrBridge | null
}>(), {
  streaming: false,
  disabled: false,
  keyboardOpen: false,
  remoteAsr: undefined,
})

const emit = defineEmits<{
  send: [payload: { content: string, mode: SendMessageMode, attachments?: MessageAttachment[], voiceClip?: MessageVoiceClip }]
  cancel: []
}>()

const { t, locale } = useI18n()
const voice = useVoiceInput({ remoteAsr: props.remoteAsr })

const draft = ref('')
const attachments = ref<MessageAttachment[]>([])
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)

// Push-to-Talk hold gesture state (L091)
const pttHolding = ref(false)
const pttSlideCancel = ref(false)
let pttStartY = 0
let pttHoldTimer: ReturnType<typeof setTimeout> | null = null
let pttWasHold = false

const hasPayload = computed(() => draft.value.trim().length > 0 || attachments.value.length > 0)

function autoResize(): void {
  const el = textareaRef.value
  if (!el)
    return
  el.style.height = 'auto'
  el.style.height = `${Math.min(132, Math.max(40, el.scrollHeight))}px`
}

function revokePreviewUrl(url?: string): void {
  if (url && typeof URL.revokeObjectURL === 'function')
    URL.revokeObjectURL(url)
}

function submit(mode: SendMessageMode): void {
  if (!hasPayload.value || props.disabled)
    return
  const text = draft.value.trim()
  const files = attachments.value.length > 0
    ? attachments.value.map(({ previewUrl, ...rest }) => {
        revokePreviewUrl(previewUrl)
        return rest
      })
    : undefined
  draft.value = ''
  attachments.value = []
  void nextTick(autoResize)
  emit('send', {
    content: text,
    mode,
    attachments: files,
  })
}

function onPrimaryAction(): void {
  if (props.streaming && !hasPayload.value) {
    emit('cancel')
    return
  }
  submit(props.streaming ? 'steer' : 'send')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    if (hasPayload.value)
      submit(props.streaming ? 'steer' : 'send')
  }
}

function openFilePicker(): void {
  fileInputRef.value?.click()
}

async function captureCameraPhoto(): Promise<void> {
  const photo = await captureNativeCameraPhoto()
  if (!photo) {
    openFilePicker()
    return
  }
  const binary = atob(photo.base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1)
    bytes[i] = binary.charCodeAt(i)
  const file = new File([bytes], photo.name, { type: photo.mimeType })
  attachBlobFile(file)
}

function attachBlobFile(file: File): void {
  const previewUrl = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined
  attachments.value.push({
    id: `att-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    name: file.name,
    mimeType: file.type || 'image/png',
    previewUrl,
    sizeBytes: file.size,
    file,
    uploadStatus: 'local',
  })
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = input.files
  if (!files || files.length === 0)
    return
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i]
    if (file)
      attachBlobFile(file)
  }
  input.value = ''
}

function removeAttachment(id: string): void {
  const target = attachments.value.find(a => a.id === id)
  revokePreviewUrl(target?.previewUrl)
  attachments.value = attachments.value.filter(a => a.id !== id)
}

onBeforeUnmount(() => {
  if (pttHoldTimer)
    clearTimeout(pttHoldTimer)
  for (const item of attachments.value)
    revokePreviewUrl(item.previewUrl)
})

function startVoice(): void {
  if (pttWasHold) {
    pttWasHold = false
    return
  }
  voice.start(locale.value)
}

function onVoicePointerDown(event: PointerEvent): void {
  if (props.disabled)
    return
  pttStartY = event.clientY
  pttSlideCancel.value = false
  pttWasHold = false
  if (pttHoldTimer)
    clearTimeout(pttHoldTimer)
  pttHoldTimer = setTimeout(() => {
    pttHolding.value = true
    pttWasHold = true
    void triggerHapticImpact('medium', true)
    voice.start(locale.value)
  }, 240)
}

function onVoicePointerMove(event: PointerEvent): void {
  if (!pttHolding.value)
    return
  pttSlideCancel.value = pttStartY - event.clientY >= 64
}

function onVoicePointerUp(): void {
  if (pttHoldTimer) {
    clearTimeout(pttHoldTimer)
    pttHoldTimer = null
  }
  if (!pttHolding.value)
    return
  const shouldCancel = pttSlideCancel.value
  pttHolding.value = false
  pttSlideCancel.value = false
  if (shouldCancel) {
    void triggerHapticNotification('warning', true)
    voice.cancel()
    return
  }
  if (voice.transcript.value.trim()) {
    sendVoice()
  }
}

function sendVoice(): void {
  const result = voice.finish()
  if (!result)
    return
  emit('send', {
    content: result.transcript,
    mode: props.streaming ? 'steer' : 'send',
    voiceClip: result.voiceClip,
  })
}
</script>

<template>
  <div
    class="w-full px-3 pt-2 pb-2.5 tm-frosted-chrome border-t border-tx-subtle"
    :style="{
      marginBottom: keyboardOpen
        ? 'var(--tx-kb-height)'
        : 'calc(var(--tm-tab-height) + var(--tx-safe-bottom))',
    }"
    data-testid="mobile-composer"
  >
    <!-- Push-to-Talk slide-up hint banner -->
    <div
      v-if="pttHolding"
      class="mb-2 px-3 py-1.5 rounded-xl text-center text-xs font-medium"
      :class="pttSlideCancel ? 'bg-[var(--tx-color-danger)] text-white' : 'bg-tx-primary-soft text-tx-brand'"
      data-testid="ptt-status-pill"
    >
      {{ pttSlideCancel ? t('composer.pttReleaseCancel') : t('composer.pttSlideCancel') }}
    </div>

    <!-- Attachment preview chips -->
    <div v-if="attachments.length > 0" class="flex items-center gap-2 mb-2 overflow-x-auto pb-0.5">
      <div
        v-for="item in attachments"
        :key="item.id"
        class="inline-flex items-center gap-1.5 pl-1.5 pr-1 py-1 rounded-xl bg-tx-base ring-tx-line text-xs text-tx-primary shrink-0"
      >
        <img
          v-if="item.previewUrl && item.mimeType?.startsWith('image/')"
          :src="item.previewUrl"
          :alt="item.name"
          class="w-6 h-6 rounded-lg object-cover"
        >
        <span v-else :class="item.mimeType?.startsWith('image/') ? 'i-carbon-image' : 'i-carbon-document'" class="text-sm text-tx-subtle" aria-hidden="true" />
        <span class="max-w-[120px] truncate">{{ item.name }}</span>
        <button
          type="button"
          class="w-6 h-6 rounded-lg border-0 bg-transparent text-tx-subtle flex items-center justify-center cursor-pointer"
          :aria-label="t('composer.removeAttachment')"
          @click="removeAttachment(item.id)"
        >
          <span class="i-carbon-close text-xs" aria-hidden="true" />
        </button>
      </div>
    </div>

    <!-- Main composer pill -->
    <div class="flex items-end gap-1.5 rounded-2xl bg-tx-base ring-tx-line px-1.5 py-1.5">
      <input
        ref="fileInputRef"
        type="file"
        accept="image/*,.pdf,.txt,.md,.json,.csv,.log"
        multiple
        class="hidden"
        @change="onFileChange"
      >

      <button
        type="button"
        class="tm-touch-target w-11 h-11 rounded-xl border-0 bg-transparent text-tx-subtle cursor-pointer tm-pressable tm-hover-surface shrink-0"
        :aria-label="t('composer.attachImage')"
        :disabled="disabled"
        @click="openFilePicker"
        @contextmenu.prevent="captureCameraPhoto"
      >
        <span class="i-carbon-attachment text-lg" aria-hidden="true" />
      </button>

      <textarea
        ref="textareaRef"
        v-model="draft"
        rows="1"
        :disabled="disabled"
        :placeholder="streaming ? t('composer.placeholderStreaming') : t('composer.placeholder')"
        class="flex-1 min-w-0 min-h-[44px] bg-transparent border-0 outline-none resize-none py-[11px] px-1 text-[16px] leading-[22px] text-tx-primary placeholder:text-tx-muted max-h-[132px]"
        data-testid="composer-input"
        @input="autoResize"
        @keydown="onKeydown"
      />

      <button
        v-if="!hasPayload && !streaming"
        type="button"
        class="tm-touch-target w-11 h-11 rounded-xl border-0 bg-tx-recessed text-tx-primary cursor-pointer tm-pressable shrink-0"
        :aria-label="t('composer.holdToTalk')"
        :disabled="disabled"
        data-testid="composer-voice-btn"
        @click="startVoice"
        @pointerdown="onVoicePointerDown"
        @pointermove="onVoicePointerMove"
        @pointerup="onVoicePointerUp"
        @pointercancel="onVoicePointerUp"
      >
        <span class="i-carbon-microphone text-lg" aria-hidden="true" />
      </button>

      <!-- Mid-turn Queue & Restart secondary pills when streaming & user typed text (L081) -->
      <TxButton
        v-if="streaming && hasPayload"
        variant="ghost"
        size="md"
        round
        class="shrink-0 min-h-[44px]"
        data-testid="composer-queue-btn"
        @click="submit('queue')"
      >
        {{ t('composer.queue') }}
      </TxButton>

      <!-- Primary Send / Steer / Stop button -->
      <TxButton
        v-if="streaming && hasPayload"
        variant="warning"
        size="md"
        round
        class="shrink-0 min-h-[44px] px-3.5"
        data-testid="composer-steer-btn"
        @click="onPrimaryAction"
      >
        <span class="i-carbon-direction-fork mr-1 text-sm" aria-hidden="true" />
        {{ t('composer.steer') }}
      </TxButton>

      <TxButton
        v-else-if="streaming && !hasPayload"
        variant="danger"
        size="md"
        circle
        class="shrink-0 min-w-[44px] min-h-[44px]"
        :aria-label="t('composer.stop')"
        data-testid="composer-stop-btn"
        @click="onPrimaryAction"
      >
        <span class="i-carbon-stop-filled text-sm" aria-hidden="true" />
      </TxButton>

      <TxButton
        v-else
        variant="primary"
        size="md"
        circle
        class="shrink-0 min-w-[44px] min-h-[44px]"
        :disabled="disabled || !hasPayload"
        :aria-label="t('composer.send')"
        data-testid="composer-send-btn"
        @click="onPrimaryAction"
      >
        <span class="i-carbon-arrow-up text-base" aria-hidden="true" />
      </TxButton>
    </div>

    <VoiceOverlay
      :visible="voice.active.value"
      :state="voice.state.value"
      :level="voice.level.value"
      :transcript="voice.transcript.value"
      :error="voice.error.value"
      :duration-ms="voice.durationMs.value"
      @update:transcript="voice.transcript.value = $event"
      @cancel="voice.cancel()"
      @send="sendVoice"
    />
  </div>
</template>
