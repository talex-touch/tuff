<script setup lang="ts">
import type { TabBarItem, TabBarValue } from '@talex-touch/tuffex/tab-bar'
import { TxTabBar } from '@talex-touch/tuffex/tab-bar'
import { TxToastHost } from '@talex-touch/tuffex/toast'
import { TxSurfaceProvider } from '@talex-touch/tuffex-fx/surface-provider'
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import MobilePreviewSheet from '@/components/MobilePreviewSheet.vue'
import ModelConfigSheet from '@/components/ModelConfigSheet.vue'
import NewSessionSheet from '@/components/NewSessionSheet.vue'
import QuickCaptureSheet from '@/components/QuickCaptureSheet.vue'
import SessionsDrawer from '@/components/SessionsDrawer.vue'
import SettingsSheet from '@/components/SettingsSheet.vue'
import TufferPulseSheet from '@/components/TufferPulseSheet.vue'
import { useMobileViewport } from '@/composables/useMobileViewport'
import { subscribeNativeAppUrlOpen, triggerHapticImpact } from '@/platform/native-bridge'
import { extractPairingUriFromUrl } from '@/protocol/pairing'
import { useCompanionStore } from '@/stores/companion'

const store = useCompanionStore()
const route = useRoute()
const router = useRouter()
const { t } = useI18n()

const { isKeyboardOpen } = useMobileViewport({
  onForegroundResume: () => {
    void store.resumeForeground()
  },
})

const showTabBar = computed(() => {
  return store.isPaired && route.name !== 'pair' && !isKeyboardOpen.value
})

const activeTab = computed<TabBarValue>(() => {
  if (route.name === 'inbox')
    return 'inbox'
  return 'stream'
})

const tabItems = computed<TabBarItem[]>(() => [
  {
    value: 'stream',
    label: t('nav.stream'),
    iconClass: 'i-carbon-chat',
  },
  {
    value: 'inbox',
    label: t('nav.inbox'),
    iconClass: 'i-carbon-notification',
    badge: store.pendingInboxCount > 0 ? store.pendingInboxCount : undefined,
  },
  {
    value: 'capture',
    label: t('nav.capture'),
    iconClass: 'i-carbon-pen',
  },
])

async function handleTabChange(next: TabBarValue): Promise<void> {
  await triggerHapticImpact('light', store.hapticsEnabled)
  if (next === 'capture') {
    store.quickCaptureOpen = true
    return
  }
  if (next === 'inbox') {
    await router.push({ name: 'inbox' })
    return
  }
  const sid = store.activeSessionId || store.leadSessions[0]?.id || store.sessions[0]?.id
  await router.push({ name: 'session', params: { id: sid || undefined } })
}

let disposeAppUrlOpen: (() => void) | null = null

async function handleNativeDeepLink(rawUrl: string): Promise<void> {
  // Support Siri Shortcuts / App Intents / Home Widget deep links (L094).
  const normalized = rawUrl.trim()
  if (normalized.startsWith('tuff://action/capture')) {
    store.quickCaptureOpen = true
    return
  }
  if (normalized.startsWith('tuff://action/inbox')) {
    await router.push({ name: 'inbox' })
    return
  }
  if (normalized.startsWith('tuff://action/pulse')) {
    store.pulseSheetOpen = true
    return
  }
  if (normalized.startsWith('tuff://action/voice')) {
    const sid = store.activeSessionId || store.leadSessions[0]?.id || store.sessions[0]?.id
    await router.push({ name: 'session', params: { id: sid || undefined }, query: { voice: '1' } })
    return
  }
  if (normalized.startsWith('tuff://session/')) {
    const targetSession = normalized.slice('tuff://session/'.length).split(/[?#]/)[0]
    if (targetSession) {
      await store.selectSession(targetSession)
      await router.push({ name: 'session', params: { id: targetSession } })
      return
    }
  }

  const extracted = extractPairingUriFromUrl(rawUrl)
  if (!extracted)
    return
  try {
    const sessionId = await store.connectFromDeepLink(rawUrl)
    if (sessionId) {
      await router.replace({ name: 'session', params: { id: sessionId } })
      return
    }
  }
  catch {
    // Fall through to pairing screen with URI prefilled and error visible.
  }
  await router.replace({ name: 'pair', query: { pairUri: extracted.uri } })
}

onMounted(async () => {
  await store.hydratePersistedState()
  disposeAppUrlOpen = subscribeNativeAppUrlOpen((url) => {
    void handleNativeDeepLink(url)
  })
  try {
    const autoSessionId = await store.connectFromUrlQuery()
    if (autoSessionId) {
      await router.replace({ name: 'session', params: { id: autoSessionId } })
      return
    }
  }
  catch {
    // Stay on pairing screen with lastError visible when autoConnect fails.
  }

  if (!store.isPaired && route.name !== 'pair')
    await router.replace({ name: 'pair' })
})

onBeforeUnmount(() => {
  disposeAppUrlOpen?.()
  disposeAppUrlOpen = null
})
</script>

<template>
  <TxSurfaceProvider mode="refraction">
    <div class="tm-shell">
      <TxToastHost position="top-center" :offset="14" />

      <RouterView v-slot="{ Component }">
        <Transition name="tm-view" mode="out-in">
          <component :is="Component" />
        </Transition>
      </RouterView>

      <TxTabBar
        v-if="showTabBar"
        :model-value="activeTab"
        :items="tabItems"
        fixed
        safe-area-bottom
        indicator="pill"
        size="md"
        data-testid="mobile-tab-bar"
        @change="handleTabChange"
      />

      <!-- Global Mobile Overlays (always mounted & toggled via visible prop) -->
      <SessionsDrawer />
      <QuickCaptureSheet />
      <SettingsSheet />
      <NewSessionSheet />
      <ModelConfigSheet />
      <MobilePreviewSheet />
      <TufferPulseSheet />
    </div>
  </TxSurfaceProvider>
</template>
