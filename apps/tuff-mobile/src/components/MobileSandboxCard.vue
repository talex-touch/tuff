<script setup lang="ts">
import type { OiuCardPayload } from '@/protocol/types'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxTag } from '@talex-touch/tuffex/tag'
import { hasWindow } from '@talex-touch/utils/env'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useTheme } from '@/composables/useMobileTheme'
import MobileDataRenderer from './MobileDataRenderer.vue'

const props = defineProps<{
  card: OiuCardPayload
}>()

const emit = defineEmits<{
  action: [payload: { cardId: string, action: string, payload: Record<string, unknown>, sideEffect?: boolean }]
  stateSync: [payload: { cardId: string, state: Record<string, unknown> }]
}>()

const { t } = useI18n()
const { isDark } = useTheme()

const expanded = ref(false)
const frameRef = ref<HTMLIFrameElement | null>(null)
const frameHeight = ref(240)
const timedOut = ref(false)
const nonce = `m_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`
let readyTimer: ReturnType<typeof setTimeout> | null = null

const isStructuredData = computed(() =>
  props.card.kind === 'chart' || props.card.kind === 'table' || props.card.kind === 'form',
)

const sandboxSrcdoc = computed(() => {
  const html = typeof props.card.spec.html === 'string'
    ? props.card.spec.html
    : `<div style="padding:12px;font-family:system-ui;font-size:13px;">${String(props.card.spec.summary ?? props.card.title ?? 'Interactive Card')}</div>`
  const css = typeof props.card.spec.css === 'string' ? props.card.spec.css : ''
  const bg = isDark.value ? '#141414' : '#ffffff'
  const fg = isDark.value ? '#f5f5f7' : '#0f172a'
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:;"><style>html,body{margin:0;padding:10px;background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,sans-serif;overflow-x:auto;}${css}</style></head><body>${html}<script>(function(){var N=${JSON.stringify(nonce)};window.tuffUI={invokeAction:function(action,payload,sideEffect){parent.postMessage({channel:'tuff-mobile-oiu',nonce:N,type:'action',action:action,payload:payload||{},sideEffect:Boolean(sideEffect)},'*');},setState:function(state){parent.postMessage({channel:'tuff-mobile-oiu',nonce:N,type:'state',state:state||{}},'*');}};function report(){parent.postMessage({channel:'tuff-mobile-oiu',nonce:N,type:'ready',height:Math.min(360,Math.max(120,document.body.scrollHeight+16))},'*');}window.addEventListener('load',report);setTimeout(report,60);})();<\/script></body></html>`
})

function onMessage(event: MessageEvent): void {
  if (!frameRef.value || event.source !== frameRef.value.contentWindow)
    return
  const data = event.data as Record<string, unknown> | null
  if (!data || data.channel !== 'tuff-mobile-oiu' || data.nonce !== nonce)
    return
  if (data.type === 'ready') {
    if (readyTimer) {
      clearTimeout(readyTimer)
      readyTimer = null
    }
    timedOut.value = false
    const nextH = Number(data.height ?? 240)
    if (Number.isFinite(nextH))
      frameHeight.value = Math.min(360, Math.max(120, Math.round(nextH)))
  }
  else if (data.type === 'action' && typeof data.action === 'string') {
    emit('action', {
      cardId: props.card.id,
      action: data.action,
      payload: (data.payload && typeof data.payload === 'object' ? data.payload : {}) as Record<string, unknown>,
      sideEffect: data.sideEffect === true,
    })
  }
  else if (data.type === 'state' && data.state && typeof data.state === 'object') {
    emit('stateSync', {
      cardId: props.card.id,
      state: data.state as Record<string, unknown>,
    })
  }
}

onMounted(() => {
  if (!isStructuredData.value && hasWindow()) {
    window.addEventListener('message', onMessage)
    readyTimer = setTimeout(() => {
      timedOut.value = true
    }, 5000)
  }
})

onBeforeUnmount(() => {
  if (readyTimer)
    clearTimeout(readyTimer)
  if (hasWindow())
    window.removeEventListener('message', onMessage)
})
</script>

<template>
  <section class="tm-surface-card overflow-hidden" data-testid="mobile-sandbox-card" data-no-edge-swipe="true">
    <header class="px-3.5 py-2.5 border-b border-tx-subtle flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <span class="i-carbon-application text-sm text-tx-brand shrink-0" aria-hidden="true" />
        <span class="text-xs font-semibold text-tx-primary truncate">
          {{ card.title || t('oiu.defaultTitle') }}
        </span>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <TxTag
          :label="card.streaming ? t('oiu.streaming') : card.kind"
          variant="soft"
          size="sm"
          pill
          color="var(--tx-color-info)"
        />
        <button
          v-if="!isStructuredData"
          type="button"
          class="min-w-[36px] min-h-[36px] rounded-lg bg-tx-recessed border-0 text-tx-primary flex items-center justify-center cursor-pointer"
          :aria-label="t('oiu.expand')"
          @click="expanded = true"
        >
          <span class="i-carbon-maximize text-xs" aria-hidden="true" />
        </button>
      </div>
    </header>

    <div class="p-3">
      <MobileDataRenderer
        v-if="isStructuredData"
        :card="card"
        @action="emit('action', $event)"
      />

      <div v-else class="relative">
        <iframe
          ref="frameRef"
          :srcdoc="sandboxSrcdoc"
          sandbox="allow-scripts"
          :style="{ height: `${frameHeight}px` }"
          class="w-full border-0 rounded-xl bg-tx-canvas"
          :title="card.title || 'IntelligentUI Card'"
          data-testid="mobile-sandbox-iframe"
        />
        <p v-if="timedOut" class="text-[11px] text-tx-subtle mt-1.5 mb-0">
          {{ t('oiu.sandboxFallbackHint') }}
        </p>
      </div>
    </div>

    <TxDrawer
      v-model:visible="expanded"
      direction="bottom"
      size="92%"
      surface="refraction"
      :title="card.title || t('oiu.defaultTitle')"
      :show-footer="false"
      :close-label="t('scanner.close')"
    >
      <iframe
        v-if="expanded"
        :srcdoc="sandboxSrcdoc"
        sandbox="allow-scripts"
        class="w-full h-[76dvh] border-0 rounded-2xl bg-tx-canvas"
        :title="card.title || 'IntelligentUI Fullscreen'"
      />
    </TxDrawer>
  </section>
</template>
