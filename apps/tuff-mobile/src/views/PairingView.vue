<script setup lang="ts">
import type { NativeDiscoveredLanHost } from '@/platform/native-bridge'
import type { PairingPayload } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { TxTag } from '@talex-touch/tuffex/tag'
import { TxMiko } from '@talex-touch/tuffex-ai/miko'
import { TxTouchSurface } from '@talex-touch/tuffex-fx/touch-surface'
import { hasWindow } from '@talex-touch/utils/env'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import QrScannerModal from '@/components/QrScannerModal.vue'
import { useTheme } from '@/composables/useMobileTheme'
import { setAppLocale } from '@/i18n'
import { discoverNativeLanHosts, isNativeApp, triggerHapticImpact } from '@/platform/native-bridge'
import { extractPairingUriFromUrl, isPairingExpired, parsePairingUri } from '@/protocol/pairing'
import { buildManualLanPairingPayload } from '@/services/companion-client'
import { isPwaRememberBrowserEnabled, setPwaRememberBrowser } from '@/services/pwa-credential-store'
import { useCompanionStore } from '@/stores/companion'
import '@talex-touch/tuffex-ai/miko/style.css'
import '@talex-touch/tuffex-fx/touch-surface/style.css'

const store = useCompanionStore()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const { isDark, toggleTheme } = useTheme()

const scannerOpen = ref(false)
const pairingInput = ref('')
const showManualLan = ref(false)
const manualLanUrl = ref('')
const manualCode = ref('')
const manualPublicKey = ref('')
const manualRoomId = ref('')
const connecting = ref(false)
const errorMessage = ref('')
const pasteInputWrapperRef = ref<HTMLElement | null>(null)
const pwaRemember = ref(isPwaRememberBrowserEnabled())
const lanHosts = ref<NativeDiscoveredLanHost[]>([])
const showPwaRemember = computed(() => !isNativeApp())

async function togglePwaRemember(next: boolean): Promise<void> {
  pwaRemember.value = next
  await setPwaRememberBrowser(next)
}

function hydratePairingInputFromQuery(): void {
  const queryPairUri = typeof route.query.pairUri === 'string' ? route.query.pairUri.trim() : ''
  const queryData = typeof route.query.d === 'string' ? route.query.d.trim() : ''
  if (queryPairUri) {
    pairingInput.value = queryPairUri
    return
  }
  if (queryData) {
    pairingInput.value = `tuff://pair?d=${encodeURIComponent(queryData)}`
    return
  }
  if (!hasWindow())
    return
  const extracted = extractPairingUriFromUrl(window.location.href)
  if (extracted?.uri && !pairingInput.value)
    pairingInput.value = extracted.uri
}

onMounted(async () => {
  hydratePairingInputFromQuery()
  if (store.lastError && !errorMessage.value)
    errorMessage.value = store.lastError
  lanHosts.value = await discoverNativeLanHosts()
})

watch(() => route.fullPath, () => {
  hydratePairingInputFromQuery()
})

function selectDiscoveredLanHost(host: NativeDiscoveredLanHost): void {
  showManualLan.value = true
  manualLanUrl.value = host.lanUrl
}

function formatPlatformLabel(platform: string): string {
  const normalized = platform.trim().toLowerCase()
  if (normalized === 'darwin' || normalized === 'macos')
    return 'macOS'
  if (normalized === 'win32' || normalized === 'windows')
    return 'Windows'
  if (normalized === 'linux')
    return 'Linux'
  return platform
}

const parsedPreview = computed<{ payload: PairingPayload | null, expired: boolean }>(() => {
  const raw = pairingInput.value.trim()
  if (!raw)
    return { payload: null, expired: false }
  try {
    const payload = parsePairingUri(raw, { allowExpired: true })
    return { payload, expired: isPairingExpired(payload) }
  }
  catch {
    return { payload: null, expired: false }
  }
})

const mikoState = computed(() => {
  if (connecting.value)
    return 'working'
  if (errorMessage.value)
    return 'alert'
  if (parsedPreview.value.payload && !parsedPreview.value.expired)
    return 'curious'
  return 'idle'
})

function toggleLocale(): void {
  setAppLocale(locale.value === 'zh-CN' ? 'en-US' : 'zh-CN')
}

async function handleQrDetected(rawValue: string): Promise<void> {
  pairingInput.value = rawValue
  await connectByUri()
}

function focusPasteArea(): void {
  pasteInputWrapperRef.value?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

async function connectByUri(): Promise<void> {
  errorMessage.value = ''
  const raw = pairingInput.value.trim()
  if (!raw) {
    errorMessage.value = t('pairing.errorInvalidUri')
    return
  }

  let payload: PairingPayload
  try {
    payload = parsePairingUri(raw)
  }
  catch {
    errorMessage.value = t('pairing.errorInvalidUri')
    return
  }

  if (isPairingExpired(payload)) {
    errorMessage.value = t('pairing.previewExpired')
    return
  }

  connecting.value = true
  try {
    await triggerHapticImpact('medium', store.hapticsEnabled)
    const sessionId = await store.connectLive(payload)
    await router.push({ name: 'session', params: { id: sessionId } })
  }
  catch (error) {
    errorMessage.value = t('pairing.errorConnectFailed', {
      message: error instanceof Error ? error.message : String(error),
    })
  }
  finally {
    connecting.value = false
  }
}

async function connectManualLan(): Promise<void> {
  errorMessage.value = ''
  const url = manualLanUrl.value.trim()
  const code = manualCode.value.trim()
  const hostPubKey = manualPublicKey.value.trim()
  const roomId = manualRoomId.value.trim() || undefined
  if (!url || !code || !hostPubKey) {
    errorMessage.value = t('pairing.errorManualMissing')
    return
  }

  connecting.value = true
  try {
    await triggerHapticImpact('medium', store.hapticsEnabled)
    const payload = buildManualLanPairingPayload(url, code, hostPubKey, roomId)
    const sessionId = await store.connectLive(payload)
    await router.push({ name: 'session', params: { id: sessionId } })
  }
  catch (error) {
    errorMessage.value = t('pairing.errorConnectFailed', {
      message: error instanceof Error ? error.message : String(error),
    })
  }
  finally {
    connecting.value = false
  }
}
</script>

<template>
  <main
    class="flex-1 overflow-y-auto px-5 flex flex-col justify-between bg-tx-canvas text-tx-primary"
    style="padding-top: calc(14px + var(--tx-safe-top)); padding-bottom: calc(20px + var(--tx-safe-bottom));"
    data-testid="pairing-view"
  >
    <!-- Top minimal utility bar -->
    <div class="flex items-center justify-between gap-2">
      <div class="inline-flex items-center gap-2">
        <img src="/icons/icon-192.svg" alt="Tuff" class="w-7 h-7 rounded-lg">
        <span class="text-sm font-semibold tracking-tight text-tx-primary">{{ t('app.companion') }}</span>
      </div>

      <div class="flex items-center gap-1.5">
        <button
          type="button"
          class="min-h-[44px] min-w-[44px] px-3 rounded-full bg-tx-base ring-tx-line border-0 text-xs font-medium text-tx-regular cursor-pointer tm-pressable"
          data-testid="pair-lang-toggle"
          @click="toggleLocale"
        >
          {{ locale === 'zh-CN' ? 'EN' : '中文' }}
        </button>
        <button
          type="button"
          class="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-tx-base ring-tx-line border-0 text-tx-primary flex items-center justify-center cursor-pointer tm-pressable"
          :aria-label="t('settings.appearance')"
          data-testid="pair-theme-toggle"
          @click="toggleTheme"
        >
          <span :class="isDark ? 'i-carbon-sun' : 'i-carbon-moon'" class="text-sm" aria-hidden="true" />
        </button>
      </div>
    </div>

    <!-- Center Hero + Pairing Actions -->
    <div class="w-full max-w-[420px] mx-auto my-6 space-y-5">
      <!-- Breathing TxMiko presence + clean title -->
      <div class="flex flex-col items-center text-center gap-3">
        <div class="w-16 h-16 rounded-2xl bg-tx-base ring-tx-line flex items-center justify-center">
          <TxMiko :state="mikoState" size="md" :aria-label="t('app.companion')" />
        </div>
        <div>
          <h1 class="text-xl font-semibold text-tx-primary m-0 leading-snug">
            {{ t('pairing.title') }}
          </h1>
          <p class="text-xs text-tx-subtle mt-1.5 mb-0 max-w-[300px] mx-auto leading-relaxed">
            {{ t('pairing.subtitle') }}
          </p>
        </div>
      </div>

      <!-- Discovered LAN Hosts via Bonjour / mDNS (L075) -->
      <section v-if="lanHosts.length > 0" class="tm-surface-card p-3.5 space-y-2" data-testid="pair-discovered-lan-hosts">
        <div class="text-xs font-semibold text-tx-subtle">
          {{ t('pairing.discoveredLanHosts') }}
        </div>
        <button
          v-for="host in lanHosts"
          :key="host.lanUrl"
          type="button"
          class="w-full min-h-[44px] px-3 py-2 rounded-xl bg-tx-recessed border-0 text-left flex items-center justify-between gap-2 cursor-pointer tm-pressable"
          @click="selectDiscoveredLanHost(host)"
        >
          <div class="min-w-0">
            <div class="text-xs font-semibold text-tx-primary truncate">
              {{ host.hostName }}
            </div>
            <div class="text-[11px] font-mono text-tx-subtle truncate">
              {{ host.lanUrl }}
            </div>
          </div>
          <TxTag :label="t('transport.lan')" color="var(--tx-color-success)" variant="soft" size="sm" pill />
        </button>
      </section>

      <!-- Primary QR Scan Surface -->
      <TxTouchSurface surface="base" class="rounded-2xl">
        <button
          type="button"
          class="w-full p-4 rounded-2xl bg-tx-base ring-tx-line border-0 flex items-center gap-3.5 text-left cursor-pointer tm-pressable"
          data-testid="pair-scan-qr-btn"
          @click="scannerOpen = true"
        >
          <span class="w-12 h-12 rounded-xl bg-tx-primary-soft text-tx-brand flex items-center justify-center shrink-0">
            <span class="i-carbon-qr-code text-2xl" aria-hidden="true" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="text-sm font-semibold text-tx-primary">
              {{ t('pairing.scanQr') }}
            </div>
            <div class="text-xs text-tx-subtle mt-0.5 leading-snug">
              {{ t('pairing.scanHint') }}
            </div>
          </div>
          <span class="i-carbon-chevron-right text-tx-subtle shrink-0" aria-hidden="true" />
        </button>
      </TxTouchSurface>

      <!-- Paste Pairing URI / Code -->
      <section ref="pasteInputWrapperRef" class="tm-surface-card p-4 space-y-3">
        <div class="text-xs font-semibold text-tx-subtle">
          {{ t('pairing.pasteLabel') }}
        </div>

        <TxInput
          v-model="pairingInput"
          :placeholder="t('pairing.pastePlaceholder')"
          clearable
          data-testid="pair-uri-input"
        />

        <!-- Decoded Pairing Preview Pill -->
        <div v-if="parsedPreview.payload" class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-tx-recessed text-xs">
          <span class="truncate text-tx-primary font-medium">
            {{ t('pairing.previewHost', { host: parsedPreview.payload.hostName }) }}
          </span>
          <TxTag
            :label="parsedPreview.expired ? t('transport.error') : formatPlatformLabel(parsedPreview.payload.platform)"
            :color="parsedPreview.expired ? 'var(--tx-color-danger)' : 'var(--tx-color-success)'"
            variant="soft"
            size="sm"
            pill
          />
        </div>

        <!-- Opt-in PWA Encrypted Persistence Switch (L078) -->
        <div
          v-if="showPwaRemember"
          class="tm-surface-recessed px-3 py-2 flex items-center justify-between gap-2"
          data-testid="pair-pwa-remember"
        >
          <span class="text-xs text-tx-regular">{{ t('settings.pwaRememberTitle') }}</span>
          <TxSwitch
            :model-value="pwaRemember"
            size="small"
            :aria-label="t('settings.pwaRememberTitle')"
            @update:model-value="togglePwaRemember"
          />
        </div>

        <TxButton
          variant="primary"
          size="lg"
          block
          :loading="connecting"
          :disabled="!pairingInput.trim()"
          data-testid="pair-connect-uri-btn"
          @click="connectByUri"
        >
          {{ t('pairing.connectUri') }}
        </TxButton>

        <!-- Manual LAN Host toggle -->
        <button
          type="button"
          class="w-full min-h-[44px] bg-transparent border-0 text-xs font-medium text-tx-subtle flex items-center justify-center gap-1 cursor-pointer"
          data-testid="pair-manual-toggle"
          @click="showManualLan = !showManualLan"
        >
          <span>{{ t('pairing.manualToggle') }}</span>
          <span :class="showManualLan ? 'i-carbon-chevron-up' : 'i-carbon-chevron-down'" aria-hidden="true" />
        </button>

        <div v-if="showManualLan" class="pt-2 border-t border-tx-subtle space-y-2.5">
          <div>
            <label class="block text-xs text-tx-subtle mb-1">{{ t('pairing.lanHostLabel') }}</label>
            <TxInput v-model="manualLanUrl" :placeholder="t('pairing.lanHostPlaceholder')" />
          </div>
          <div>
            <label class="block text-xs text-tx-subtle mb-1">{{ t('pairing.pairingCodeLabel') }}</label>
            <TxInput v-model="manualCode" :placeholder="t('pairing.pairingCodePlaceholder')" />
          </div>
          <div>
            <label class="block text-xs text-tx-subtle mb-1">{{ t('pairing.hostPubKeyLabel') }}</label>
            <TxInput v-model="manualPublicKey" :placeholder="t('pairing.hostPubKeyPlaceholder')" />
          </div>
          <TxButton
            variant="secondary"
            size="md"
            block
            :loading="connecting"
            @click="connectManualLan"
          >
            {{ t('pairing.connectManual') }}
          </TxButton>
        </div>

        <p v-if="errorMessage" class="text-xs text-tx-danger m-0 leading-snug" role="alert">
          {{ errorMessage }}
        </p>
      </section>
    </div>

    <!-- Bottom E2EE security note -->
    <footer class="text-center text-[11px] text-tx-muted flex items-center justify-center gap-1.5 whitespace-nowrap">
      <span class="i-carbon-locked text-xs shrink-0" aria-hidden="true" />
      <span class="truncate">{{ t('pairing.securityFoot') }}</span>
    </footer>

    <QrScannerModal
      v-model="scannerOpen"
      @detected="handleQrDetected"
      @fallback-paste="focusPasteArea"
    />
  </main>
</template>
