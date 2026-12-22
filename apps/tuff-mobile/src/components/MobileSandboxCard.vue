<script setup lang="ts">
import type { OiuCardPayload } from '@/protocol/types'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxTag } from '@talex-touch/tuffex/tag'
import { hasWindow } from '@talex-touch/utils/env'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
const expandedFrameRef = ref<HTMLIFrameElement | null>(null)
const frameHeight = ref(240)
const timedOut = ref(false)
const nonce = `m_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`
let readyTimer: ReturnType<typeof setTimeout> | null = null
const bootstrapBlobUrl = ref<string | null>(null)

const isStructuredData = computed(() =>
  props.card.kind === 'chart' || props.card.kind === 'table' || props.card.kind === 'form',
)

function escapeHtmlText(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&#39;')
}

function escapeStyleClose(rawCss: string): string {
  return rawCss.replace(/<\/style/gi, '<\\/style')
}

function sanitizeMobileSandboxHtml(rawHtml: string): string {
  return rawHtml
    .replace(/<(script|iframe|object|embed|style|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(script|iframe|object|embed|meta|base|link|style|form)\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(?:href|src|action|formaction|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript):[^"]*"|'\s*(?:javascript|vbscript):[^']*')/gi, '')
}

function buildMobileBootstrapScript(cardNonce: string): string {
  return `(function(){
  'use strict';
  var N=${JSON.stringify(cardNonce)};
  var fnCall=Function.prototype.call;
  var navUaDesc=(typeof Navigator!=='undefined'&&Navigator.prototype)?Object.getOwnPropertyDescriptor(Navigator.prototype,'userActivation'):null;
  var navUaGet=navUaDesc&&typeof navUaDesc.get==='function'?navUaDesc.get:null;
  var uaActiveDesc=(typeof UserActivation!=='undefined'&&UserActivation.prototype)?Object.getOwnPropertyDescriptor(UserActivation.prototype,'isActive'):null;
  var uaActiveGet=uaActiveDesc&&typeof uaActiveDesc.get==='function'?uaActiveDesc.get:null;
  function hasActivation(){
    try{
      if(typeof navigator!=='undefined'&&navUaGet){
        var ua=fnCall.call(navUaGet,navigator);
        if(ua&&uaActiveGet){return fnCall.call(uaActiveGet,ua)===true;}
        return Boolean(ua&&ua.isActive===true);
      }
    }catch(_){return false;}
    return false;
  }
  var api=Object.freeze({
    invokeAction:function(action,payload){
      if(!hasActivation()){return Promise.resolve({ok:false,error:'USER_ACTIVATION_REQUIRED'});}
      if(typeof action!=='string'||!action.trim()){return Promise.resolve({ok:false,error:'INVALID_ACTION'});}
      parent.postMessage({channel:'tuff-mobile-oiu',nonce:N,type:'action',action:action.trim(),payload:payload&&typeof payload==='object'?payload:{},userActivated:true},'*');
      return Promise.resolve({ok:true});
    },
    setState:function(state){
      parent.postMessage({channel:'tuff-mobile-oiu',nonce:N,type:'state',state:state&&typeof state==='object'?state:{}},'*');
    }
  });
  try{Object.defineProperty(window,'tuffUI',{configurable:false,enumerable:true,writable:false,value:api});}catch(_){window.tuffUI=api;}
  function report(){
    parent.postMessage({channel:'tuff-mobile-oiu',nonce:N,type:'ready',height:Math.min(360,Math.max(120,document.body.scrollHeight+16))},'*');
  }
  window.addEventListener('load',report);
  setTimeout(report,60);
})();`
}

function revokeBootstrapBlob(): void {
  if (bootstrapBlobUrl.value && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(bootstrapBlobUrl.value)
  }
  bootstrapBlobUrl.value = null
}

function ensureBootstrapBlob(): string | null {
  if (bootstrapBlobUrl.value)
    return bootstrapBlobUrl.value
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof Blob === 'undefined')
    return null
  const blob = new Blob([buildMobileBootstrapScript(nonce)], { type: 'text/javascript' })
  bootstrapBlobUrl.value = URL.createObjectURL(blob)
  return bootstrapBlobUrl.value
}

function isDeclaredReadOnlyAction(actionName: string): boolean {
  const rawList = props.card.spec.readOnlyActions
  if (!Array.isArray(rawList))
    return false
  return rawList.some(entry => typeof entry === 'string' && entry === actionName)
}

const sandboxSrcdoc = computed(() => {
  const fallbackSummary = escapeHtmlText(String(props.card.spec.summary ?? props.card.title ?? 'Interactive Card'))
  const html = typeof props.card.spec.html === 'string'
    ? sanitizeMobileSandboxHtml(props.card.spec.html)
    : `<div style="padding:12px;font-family:system-ui;font-size:13px;">${fallbackSummary}</div>`
  const css = typeof props.card.spec.css === 'string' ? escapeStyleClose(props.card.spec.css) : ''
  const bg = isDark.value ? '#141414' : '#ffffff'
  const fg = isDark.value ? '#f5f5f7' : '#0f172a'
  const scriptUrl = isStructuredData.value ? null : ensureBootstrapBlob()
  const scriptTag = scriptUrl ? `<script src="${escapeHtmlText(scriptUrl)}"><\/script>` : ''
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src blob:; img-src data: blob:; form-action 'none'; base-uri 'none';"><style>html,body{margin:0;padding:10px;background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,sans-serif;overflow-x:auto;}${css}</style></head><body>${html}${scriptTag}</body></html>`
})

function isKnownCardFrameSource(source: MessageEventSource | null): boolean {
  if (!source)
    return false
  const inlineWin = frameRef.value?.contentWindow ?? null
  const expandedWin = expandedFrameRef.value?.contentWindow ?? null
  return (inlineWin !== null && source === inlineWin) || (expandedWin !== null && source === expandedWin)
}

function onMessage(event: MessageEvent): void {
  if (!isKnownCardFrameSource(event.source))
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
    if (data.userActivated !== true)
      return
    const actionName = data.action.trim()
    if (!actionName)
      return
    // Host-side fail-closed policy: never trust guest-supplied `sideEffect: false`.
    const hostSideEffect = !isDeclaredReadOnlyAction(actionName)
    emit('action', {
      cardId: props.card.id,
      action: actionName,
      payload: (data.payload && typeof data.payload === 'object' ? data.payload : {}) as Record<string, unknown>,
      sideEffect: hostSideEffect,
    })
  }
  else if (data.type === 'state' && data.state && typeof data.state === 'object') {
    emit('stateSync', {
      cardId: props.card.id,
      state: data.state as Record<string, unknown>,
    })
  }
}

watch(isStructuredData, (structured) => {
  if (structured)
    revokeBootstrapBlob()
})

onMounted(() => {
  if (!isStructuredData.value && hasWindow()) {
    window.addEventListener('message', onMessage)
    readyTimer = setTimeout(() => {
      timedOut.value = true
    }, 5000)
  }
})

onBeforeUnmount(() => {
  if (readyTimer) {
    clearTimeout(readyTimer)
    readyTimer = null
  }
  revokeBootstrapBlob()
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
        ref="expandedFrameRef"
        :srcdoc="sandboxSrcdoc"
        sandbox="allow-scripts"
        class="w-full h-[76dvh] border-0 rounded-2xl bg-tx-canvas"
        :title="card.title || 'IntelligentUI Fullscreen'"
        data-testid="mobile-sandbox-fullscreen-iframe"
      />
    </TxDrawer>
  </section>
</template>
