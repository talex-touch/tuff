<script setup lang="ts">
import type { VoiceInputError } from '@/composables/useVoiceInput'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxVoiceRing } from '@talex-touch/tuffex-fx/voice-ring'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useTheme } from '@/composables/useMobileTheme'
import '@talex-touch/tuffex-fx/voice-ring/style.css'

const props = defineProps<{
  visible: boolean
  state: 'idle' | 'listening' | 'processing' | 'error'
  level: number
  transcript: string
  error: VoiceInputError
  durationMs: number
}>()

const emit = defineEmits<{
  'update:transcript': [value: string]
  'cancel': []
  'send': []
}>()

const { t } = useI18n()
const { isDark } = useTheme()

const formattedDuration = computed(() => {
  const sec = Math.floor(props.durationMs / 1000)
  const mm = String(Math.floor(sec / 60)).padStart(2, '0')
  const ss = String(sec % 60).padStart(2, '0')
  return `${mm}:${ss}`
})

const errorMessage = computed(() => {
  if (props.error === 'unsupported')
    return t('composer.voiceUnsupported')
  if (props.error === 'permission-denied')
    return t('composer.voicePermissionDenied')
  if (props.error === 'recognition-error')
    return t('composer.voiceError')
  return ''
})

const ringState = computed(() => {
  if (props.state === 'processing')
    return 'processing'
  if (props.state === 'listening')
    return 'listening'
  return 'idle'
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="fixed inset-0 z-[2200] flex flex-col justify-end"
      style="background-color: rgba(0, 0, 0, 0.56);"
      role="dialog"
      aria-modal="true"
      :aria-label="t('composer.holdToTalk')"
    >
      <div
        class="w-full rounded-t-3xl bg-tx-base ring-tx-line px-5 pt-5 flex flex-col items-center gap-4"
        style="padding-bottom: calc(20px + var(--tx-safe-bottom));"
      >
        <div class="w-10 h-1 rounded-full bg-tx-tint" aria-hidden="true" />

        <div class="flex items-center gap-2 text-xs font-medium text-tx-subtle">
          <span
            class="w-2 h-2 rounded-full"
            :class="error ? 'bg-[var(--tx-color-danger)]' : 'bg-[var(--tx-color-primary)] tm-dot-pulse'"
            aria-hidden="true"
          />
          <span v-if="error">{{ t('transport.error') }}</span>
          <span v-else>{{ state === 'processing' ? t('composer.voiceProcessing') : t('composer.voiceListening') }}</span>
          <span v-if="!error" class="font-mono text-tx-primary">{{ formattedDuration }}</span>
        </div>

        <div v-if="!error" class="py-1 flex items-center justify-center">
          <TxVoiceRing
            type="ring"
            :state="ringState"
            :level="level"
            :size="132"
            :theme="isDark ? 'dark' : 'light'"
            :aria-label="t('composer.voiceListening')"
          />
        </div>

        <div
          v-if="error"
          class="w-full rounded-2xl bg-tx-recessed ring-tx-line px-4 py-3 text-center space-y-1.5"
          role="alert"
          data-testid="voice-error-banner"
        >
          <span class="i-carbon-microphone-off text-xl text-tx-danger" aria-hidden="true" />
          <p class="text-xs text-tx-danger m-0 leading-relaxed">
            {{ errorMessage }}
          </p>
        </div>

        <div v-if="error !== 'unsupported'" class="w-full">
          <textarea
            :value="transcript"
            rows="3"
            class="w-full rounded-2xl bg-tx-recessed ring-tx-line border-0 px-3.5 py-2.5 text-[16px] leading-snug text-tx-primary resize-none outline-none"
            :placeholder="t('composer.voiceListening')"
            @input="emit('update:transcript', ($event.target as HTMLTextAreaElement).value)"
          />
        </div>

        <div class="w-full grid gap-2.5" :class="error === 'unsupported' ? 'grid-cols-1' : 'grid-cols-2'">
          <TxButton variant="ghost" size="lg" block @click="emit('cancel')">
            {{ t('composer.voiceCancel') }}
          </TxButton>
          <TxButton
            v-if="error !== 'unsupported'"
            variant="primary"
            size="lg"
            block
            :disabled="!transcript.trim()"
            @click="emit('send')"
          >
            {{ t('composer.voiceSend') }}
          </TxButton>
        </div>
      </div>
    </div>
  </Teleport>
</template>
