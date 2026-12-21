<script setup lang="ts">
import type { ThemePreference } from '@/composables/useMobileTheme'
import type { SupportedLocale } from '@/i18n'
import type { CompanionTransportPreference } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { toast } from '@talex-touch/tuffex/utils'
import { hasNavigator } from '@talex-touch/utils/env'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useTheme } from '@/composables/useMobileTheme'
import { setAppLocale } from '@/i18n'
import { isNativeApp, triggerHapticImpact } from '@/platform/native-bridge'
import { mobileTelemetry } from '@/services/mobile-telemetry'
import { isPwaRememberBrowserEnabled, setPwaRememberBrowser } from '@/services/pwa-credential-store'
import { useCompanionStore } from '@/stores/companion'

const store = useCompanionStore()
const router = useRouter()
const { t, locale } = useI18n()
const { preference: themePref, highContrast, setTheme, setHighContrast } = useTheme()

const pwaRemember = ref(isPwaRememberBrowserEnabled())
const flushingOutbox = ref(false)
const showNativeOnlyToggle = computed(() => !isNativeApp())

const visible = computed({
  get: () => store.settingsOpen,
  set: (v: boolean) => { store.settingsOpen = v },
})

const hapticsModel = computed({
  get: () => store.hapticsEnabled,
  set: (v: boolean) => store.setHapticsEnabled(v),
})

const highContrastModel = computed({
  get: () => highContrast.value,
  set: (v: boolean) => setHighContrast(v),
})

const followDesktopThemeModel = computed({
  get: () => store.followDesktopTheme,
  set: (v: boolean) => store.setFollowDesktopTheme(v),
})

async function onPwaRememberToggle(next: boolean): Promise<void> {
  pwaRemember.value = next
  await setPwaRememberBrowser(next)
  toast({
    title: next ? t('settings.pwaRememberEnabled') : t('settings.pwaRememberDisabled'),
    variant: 'default',
  })
}

const themeOptions = computed<Array<{ value: ThemePreference, label: string }>>(() => [
  { value: 'system', label: t('settings.themeSystem') },
  { value: 'light', label: t('settings.themeLight') },
  { value: 'dark', label: t('settings.themeDark') },
])

const languageOptions = computed<Array<{ value: SupportedLocale, label: string }>>(() => [
  { value: 'zh-CN', label: t('settings.langZh') },
  { value: 'en-US', label: t('settings.langEn') },
])

const transportOptions = computed<Array<{ value: CompanionTransportPreference, label: string }>>(() => [
  { value: 'auto', label: t('transport.auto') },
  { value: 'lan', label: t('transport.lanOnly') },
  { value: 'relay', label: t('transport.relayOnly') },
])

const appBuildMeta = computed(() => {
  const version = typeof __TUFF_MOBILE_VERSION__ !== 'undefined' ? __TUFF_MOBILE_VERSION__ : '1.0.0'
  const build = typeof __TUFF_MOBILE_BUILD__ !== 'undefined' ? __TUFF_MOBILE_BUILD__ : '1'
  const channel = typeof __TUFF_MOBILE_CHANNEL__ !== 'undefined' ? __TUFF_MOBILE_CHANNEL__ : 'pwa'
  return { version, build, channel }
})

async function chooseTheme(next: ThemePreference): Promise<void> {
  await triggerHapticImpact('light', store.hapticsEnabled)
  setTheme(next)
  toast({ title: t('settings.toastThemeChanged'), variant: 'default' })
}

async function chooseLocale(next: SupportedLocale): Promise<void> {
  await triggerHapticImpact('light', store.hapticsEnabled)
  setAppLocale(next)
  toast({ title: t('settings.toastLangChanged'), variant: 'default' })
}

async function chooseTransport(next: CompanionTransportPreference): Promise<void> {
  await triggerHapticImpact('light', store.hapticsEnabled)
  store.setTransportPreference(next)
}

async function manualFlushOutbox(): Promise<void> {
  if (flushingOutbox.value)
    return
  flushingOutbox.value = true
  try {
    await store.flushOfflineOutbox()
  }
  finally {
    flushingOutbox.value = false
  }
}

async function exportDiagnostics(): Promise<void> {
  const bundle = mobileTelemetry.exportRedactedDiagnosticBundle()
  if (hasNavigator() && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(bundle)
      toast({ title: t('settings.diagnosticsCopied'), variant: 'success' })
      return
    }
    catch {
      // Fallback to Blob download below.
    }
  }
  toast({ title: t('settings.diagnosticsReady'), variant: 'info' })
}

async function goPair(): Promise<void> {
  store.settingsOpen = false
  await router.push({ name: 'pair' })
}

async function unpair(): Promise<void> {
  store.settingsOpen = false
  store.disconnectAndUnpair()
  await router.push({ name: 'pair' })
}
</script>

<template>
  <TxDrawer
    v-model:visible="visible"
    direction="bottom"
    size="88%"
    surface="refraction"
    :title="t('settings.title')"
    :show-footer="false"
    :close-label="t('scanner.close')"
  >
    <div
      class="flex flex-col gap-5 pb-6"
      style="padding-bottom: calc(24px + var(--tx-safe-bottom));"
      data-testid="settings-sheet"
    >
      <!-- Theme -->
      <section class="space-y-2.5">
        <div class="text-xs font-semibold text-tx-subtle">
          {{ t('settings.appearance') }}
        </div>
        <div class="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-tx-recessed">
          <button
            v-for="opt in themeOptions"
            :key="opt.value"
            type="button"
            class="min-h-[44px] rounded-xl text-xs font-medium border-0 cursor-pointer tm-pressable"
            :class="themePref === opt.value
              ? 'bg-tx-base text-tx-primary ring-tx-line font-semibold'
              : 'bg-transparent text-tx-subtle'"
            :data-testid="`settings-theme-${opt.value}`"
            @click="chooseTheme(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>

        <div class="tm-surface-recessed px-3.5 py-2.5 flex items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="text-xs font-medium text-tx-primary">
              {{ t('settings.highContrastTitle') }}
            </div>
            <div class="text-[11px] text-tx-subtle mt-0.5">
              {{ t('settings.highContrastDesc') }}
            </div>
          </div>
          <TxSwitch v-model="highContrastModel" size="small" :aria-label="t('settings.highContrastTitle')" />
        </div>

        <div class="tm-surface-recessed px-3.5 py-2.5 flex items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="text-xs font-medium text-tx-primary">
              {{ t('settings.followDesktopThemeTitle') }}
            </div>
            <div class="text-[11px] text-tx-subtle mt-0.5">
              {{ t('settings.followDesktopThemeDesc') }}
            </div>
          </div>
          <TxSwitch v-model="followDesktopThemeModel" size="small" :aria-label="t('settings.followDesktopThemeTitle')" />
        </div>
      </section>

      <!-- Language -->
      <section>
        <div class="text-xs font-semibold text-tx-subtle mb-2">
          {{ t('settings.language') }}
        </div>
        <div class="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-tx-recessed">
          <button
            v-for="opt in languageOptions"
            :key="opt.value"
            type="button"
            class="min-h-[44px] rounded-xl text-xs font-medium border-0 cursor-pointer tm-pressable"
            :class="locale === opt.value
              ? 'bg-tx-base text-tx-primary ring-tx-line font-semibold'
              : 'bg-transparent text-tx-subtle'"
            :data-testid="`settings-lang-${opt.value}`"
            @click="chooseLocale(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
      </section>

      <!-- Transport Preference -->
      <section>
        <div class="text-xs font-semibold text-tx-subtle mb-2">
          {{ t('settings.transportTitle') }}
        </div>
        <div class="space-y-1.5">
          <button
            v-for="opt in transportOptions"
            :key="opt.value"
            type="button"
            class="w-full min-h-[44px] px-3.5 py-2 rounded-xl border-0 text-left flex items-center justify-between text-sm cursor-pointer tm-pressable"
            :class="store.transportPreference === opt.value
              ? 'bg-tx-base ring-tx-strong text-tx-primary font-medium'
              : 'bg-tx-recessed text-tx-regular'"
            @click="chooseTransport(opt.value)"
          >
            <span>{{ opt.label }}</span>
            <span
              v-if="store.transportPreference === opt.value"
              class="i-carbon-checkmark text-tx-brand text-base"
              aria-hidden="true"
            />
          </button>
        </div>
      </section>

      <!-- Offline Outbox Status (L077) -->
      <section class="tm-surface-recessed px-3.5 py-3 flex items-center justify-between gap-3">
        <div class="min-w-0 flex-1">
          <div class="text-sm font-medium text-tx-primary">
            {{ t('settings.outboxTitle') }}
          </div>
          <div class="text-xs text-tx-subtle mt-0.5">
            {{ t('settings.outboxPending', { count: store.pendingOutboxCount }) }}
          </div>
        </div>
        <TxButton
          variant="secondary"
          size="sm"
          :loading="flushingOutbox"
          :disabled="store.pendingOutboxCount === 0"
          data-testid="settings-flush-outbox-btn"
          @click="manualFlushOutbox"
        >
          {{ t('settings.outboxFlush') }}
        </TxButton>
      </section>

      <!-- Haptics & Push Status (L084, L095) -->
      <section class="space-y-2">
        <div class="tm-surface-recessed px-3.5 py-3 flex items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="text-sm font-medium text-tx-primary">
              {{ t('settings.hapticsTitle') }}
            </div>
            <div class="text-xs text-tx-subtle mt-0.5">
              {{ t('settings.hapticsDesc') }}
            </div>
          </div>
          <TxSwitch v-model="hapticsModel" :aria-label="t('settings.hapticsTitle')" />
        </div>

        <div class="tm-surface-recessed px-3.5 py-3 flex items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="text-sm font-medium text-tx-primary">
              {{ t('settings.pushTitle') }}
            </div>
            <div class="text-xs text-tx-subtle mt-0.5">
              {{ t('settings.pushDesc') }}
            </div>
          </div>
          <TxStatusBadge
            :text="store.pushRegistered ? t('settings.pushActive') : t('settings.pushInactive')"
            :status="store.pushRegistered ? 'success' : 'warning'"
            size="sm"
          />
        </div>

        <!-- Opt-in PWA Encrypted Vault Persistence (L078) -->
        <div
          v-if="showNativeOnlyToggle"
          class="tm-surface-recessed px-3.5 py-3 flex items-center justify-between gap-3"
          data-testid="settings-pwa-remember-row"
        >
          <div class="min-w-0 flex-1">
            <div class="text-sm font-medium text-tx-primary">
              {{ t('settings.pwaRememberTitle') }}
            </div>
            <div class="text-xs text-tx-subtle mt-0.5">
              {{ t('settings.pwaRememberDesc') }}
            </div>
          </div>
          <TxSwitch
            :model-value="pwaRemember"
            :aria-label="t('settings.pwaRememberTitle')"
            @update:model-value="onPwaRememberToggle"
          />
        </div>
      </section>

      <!-- E2EE Security Fingerprint -->
      <section v-if="store.activeHost" class="tm-surface-card p-3.5 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-tx-primary">{{ t('settings.securityTitle') }}</span>
          <TxStatusBadge :text="t('app.e2eeShort')" status="success" size="sm" />
        </div>

        <div class="tm-surface-recessed px-3 py-2">
          <div class="text-[11px] text-tx-subtle">
            {{ t('settings.fingerprintLabel') }}
          </div>
          <div class="mt-0.5 text-sm font-mono font-semibold text-tx-primary tracking-wider">
            {{ store.activeHost.keyFingerprint }}
          </div>
        </div>

        <div class="text-xs text-tx-subtle">
          {{ t('settings.protocolValue') }}
        </div>
        <div class="flex items-center gap-1.5 text-xs text-tx-success">
          <span class="i-carbon-security text-sm shrink-0" aria-hidden="true" />
          <span>{{ t('settings.vaultInvariant') }}</span>
        </div>
      </section>

      <!-- Diagnostics & Host Management Actions (L098) -->
      <section class="space-y-2">
        <div class="text-xs font-semibold text-tx-subtle">
          {{ t('settings.hostsTitle') }}
        </div>
        <TxButton variant="ghost" size="md" block data-testid="settings-export-diagnostics-btn" @click="exportDiagnostics">
          {{ t('settings.exportDiagnostics') }}
        </TxButton>
        <TxButton variant="secondary" size="md" block @click="goPair">
          {{ t('settings.pairNewHost') }}
        </TxButton>
        <TxButton v-if="store.activeHost" variant="danger" plain size="md" block @click="unpair">
          {{ t('settings.unpairHost') }}
        </TxButton>
      </section>

      <!-- Minimalist Build & Release Metadata Footer -->
      <footer
        class="pt-3 border-t border-tx-subtle flex items-center justify-between gap-2 text-[11px] text-tx-muted tm-tabular"
        data-testid="settings-build-meta"
      >
        <span>{{ t('settings.versionLabel', { version: appBuildMeta.version, build: appBuildMeta.build }) }}</span>
        <span class="uppercase tracking-wider">{{ appBuildMeta.channel }}</span>
      </footer>
    </div>
  </TxDrawer>
</template>
