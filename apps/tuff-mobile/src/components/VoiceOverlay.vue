<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxVoiceRing } from '@talex-touch/tuffex-fx/voice-ring'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useTheme } from '@/composables/useMobileTheme'
import '@talex-touch/tuffex-fx/voice-ring/style.css'

const props = defineProps<{
  visible: boolean
  state: 'idle' | 'listening' | 'processing'
  level: number
  transcript: string
  simulated: boolean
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
          <span class="w-2 h-2 rounded-full bg-[var(--tx-color-primary)] tm-dot-pulse" aria-hidden="true" />
          <span>{{ state === 'processing' ? t('composer.voiceProcessing') : t('composer.voiceListening') }}</span>
          <span class="font-mono text-tx-primary">{{ formattedDuration }}</span>
        </div>

        <div class="py-1 flex items-center justify-center">
          <TxVoiceRing
            type="ring"
            :state="state === 'processing' ? 'processing' : 'listening'"
            :level="level"
            :size="132"
            :theme="isDark ? 'dark' : 'light'"
            :aria-label="t('composer.voiceListening')"
          />
        </div>

        <div class="w-full">
          <textarea
            :value="transcript"
            rows="3"
            class="w-full rounded-2xl bg-tx-recessed ring-tx-line border-0 px-3.5 py-2.5 text-[16px] leading-snug text-tx-primary resize-none outline-none"
            :placeholder="t('composer.voiceListening')"
            @input="emit('update:transcript', ($event.target as HTMLTextAreaElement).value)"
          />
          <p v-if="simulated" class="mt-1.5 text-xs text-tx-subtle text-center">
            {{ t('composer.voiceFallbackHint') }}
          </p>
        </div>

        <div class="w-full grid grid-cols-2 gap-2.5">
          <TxButton variant="ghost" size="lg" block @click="emit('cancel')">
            {{ t('composer.voiceCancel') }}
          </TxButton>
          <TxButton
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
