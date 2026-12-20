<script setup lang="ts">
import type { CompanionSession, PairedHostRecord } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useTheme } from '@/composables/useMobileTheme'
import { triggerHapticImpact } from '@/platform/native-bridge'
import { useCompanionStore } from '@/stores/companion'

const store = useCompanionStore()
const router = useRouter()
const { t } = useI18n()
const { isDark, toggleTheme } = useTheme()

const visible = computed({
  get: () => store.drawerOpen,
  set: (v: boolean) => { store.drawerOpen = v },
})

function statusDotStyle(status: CompanionSession['status']): Record<string, string> {
  if (status === 'streaming' || status === 'running')
    return { backgroundColor: 'var(--tx-color-success)' }
  if (status === 'waiting_input')
    return { backgroundColor: 'var(--tx-color-warning)' }
  if (status === 'completed')
    return { backgroundColor: 'var(--tx-color-success)', opacity: '0.55' }
  if (status === 'error')
    return { backgroundColor: 'var(--tx-color-danger)' }
  return { backgroundColor: 'var(--tx-text-color-placeholder)', opacity: '0.72' }
}

function isStatusPulsing(status: CompanionSession['status']): boolean {
  return status === 'streaming' || status === 'running' || status === 'waiting_input'
}

function statusLabel(status: CompanionSession['status']): string {
  const map: Record<CompanionSession['status'], string> = {
    streaming: t('drawer.statusStreaming'),
    running: t('drawer.statusRunning'),
    waiting_input: t('drawer.statusWaiting'),
    idle: t('drawer.statusIdle'),
    completed: t('drawer.statusCompleted'),
    error: t('drawer.statusError'),
  }
  return map[status]
}

async function openSession(sessionId: string): Promise<void> {
  await triggerHapticImpact('light', store.hapticsEnabled)
  await store.selectSession(sessionId)
  store.drawerOpen = false
  await router.push({ name: 'session', params: { id: sessionId } })
}

async function switchHost(host: PairedHostRecord): Promise<void> {
  await triggerHapticImpact('light', store.hapticsEnabled)
  store.drawerOpen = false
  if (host.mode === 'demo') {
    const sid = await store.connectDemo()
    await router.push({ name: 'session', params: { id: sid } })
    return
  }
  try {
    const sid = await store.connectLive({
      v: 1,
      hostId: host.hostId,
      hostName: host.hostName,
      platform: host.platform,
      lanUrl: host.lanUrl,
      relayUrl: host.relayUrl,
      roomId: host.roomId,
      hostPublicKeyB64: host.hostPublicKeyB64,
      pairingCode: host.pairingCode,
      expiresAt: Date.now() + 3_600_000,
    })
    await router.push({ name: 'session', params: { id: sid } })
  }
  catch {
    await router.push({ name: 'pair' })
  }
}

function openNewSession(): void {
  store.drawerOpen = false
  store.newSessionOpen = true
}

function openQuickCapture(): void {
  store.drawerOpen = false
  store.quickCaptureOpen = true
}

function openSettings(): void {
  store.drawerOpen = false
  store.settingsOpen = true
}

async function openPair(): Promise<void> {
  store.drawerOpen = false
  await router.push({ name: 'pair' })
}
</script>

<template>
  <TxDrawer
    v-model:visible="visible"
    direction="left"
    size="84%"
    surface="solid"
    :mobile-adapt="false"
    :show-header="false"
    :show-footer="false"
    :close-label="t('scanner.close')"
  >
    <div
      class="h-full flex flex-col bg-tx-canvas text-tx-primary"
      style="padding-top: var(--tx-safe-top); padding-bottom: var(--tx-safe-bottom);"
      data-testid="sessions-drawer"
    >
      <!-- Top Header -->
      <div class="px-4 pt-3 pb-3 border-b border-tx-subtle flex items-center justify-between gap-2">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class="text-sm font-semibold text-tx-primary truncate">
              {{ store.activeHost?.hostName || t('app.companion') }}
            </span>
          </div>
          <div class="mt-0.5 flex items-center gap-1.5 text-xs text-tx-subtle">
            <span class="w-1.5 h-1.5 rounded-full bg-[var(--tx-color-success)]" aria-hidden="true" />
            <span>{{ store.transportMode ? t(`transport.${store.transportMode}`) : t('transport.disconnected') }}</span>
            <span v-if="store.latencyMs">· {{ t('transport.latency', { ms: store.latencyMs }) }}</span>
            <span class="inline-flex items-center gap-0.5 text-tx-subtle">
              · <span class="i-carbon-locked text-[11px]" aria-hidden="true" /> {{ t('app.e2eeShort') }}
            </span>
          </div>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          <button
            type="button"
            class="tm-touch-target w-11 h-11 rounded-xl border-0 bg-tx-base ring-tx-line text-tx-primary cursor-pointer tm-pressable"
            :aria-label="t('settings.appearance')"
            data-testid="drawer-theme-toggle"
            @click="toggleTheme"
          >
            <span :class="isDark ? 'i-carbon-sun' : 'i-carbon-moon'" class="text-base" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="tm-touch-target w-11 h-11 rounded-xl border-0 bg-tx-base ring-tx-line text-tx-primary cursor-pointer tm-pressable"
            :aria-label="t('drawer.newSession')"
            data-testid="drawer-new-session-btn"
            @click="openNewSession"
          >
            <span class="i-carbon-add text-lg" aria-hidden="true" />
          </button>
        </div>
      </div>

      <!-- Grouped Session Lists -->
      <div class="flex-1 overflow-y-auto px-3 py-3 space-y-5">
        <!-- Lead Tuffer -->
        <section v-if="store.leadSessions.length > 0">
          <div class="px-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-tx-subtle">
            {{ t('drawer.groupLead') }}
          </div>
          <div class="space-y-1">
            <button
              v-for="session in store.leadSessions"
              :key="session.id"
              type="button"
              class="w-full min-h-[48px] px-3 py-2 rounded-xl border-0 text-left flex items-center justify-between gap-2 cursor-pointer tm-pressable"
              :class="session.id === store.activeSessionId
                ? 'bg-tx-base ring-tx-strong text-tx-primary'
                : 'bg-transparent text-tx-regular tm-hover-surface'"
              :data-testid="`drawer-session-${session.id}`"
              @click="openSession(session.id)"
            >
              <div class="flex items-center gap-2.5 min-w-0 flex-1">
                <span
                  class="w-2 h-2 rounded-full shrink-0"
                  :class="{ 'tm-dot-pulse': isStatusPulsing(session.status) }"
                  :style="statusDotStyle(session.status)"
                  aria-hidden="true"
                />
                <div class="min-w-0 flex-1">
                  <div class="text-sm font-medium text-tx-primary truncate">
                    {{ session.title }}
                  </div>
                  <div class="text-xs text-tx-subtle truncate">
                    {{ session.executor }} · {{ statusLabel(session.status) }}
                  </div>
                </div>
              </div>
              <TxTag
                v-if="session.pendingInboxCount && session.pendingInboxCount > 0"
                :label="String(session.pendingInboxCount)"
                color="var(--tx-color-warning)"
                variant="soft"
                size="sm"
                pill
              />
            </button>
          </div>
        </section>

        <!-- Active Workers -->
        <section v-if="store.workerSessions.length > 0">
          <div class="px-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-tx-subtle">
            {{ t('drawer.groupWorkers') }}
          </div>
          <div class="space-y-1">
            <button
              v-for="session in store.workerSessions"
              :key="session.id"
              type="button"
              class="w-full min-h-[52px] px-3 py-2 rounded-xl border-0 text-left flex items-center justify-between gap-2 cursor-pointer tm-pressable"
              :class="session.id === store.activeSessionId
                ? 'bg-tx-base ring-tx-strong text-tx-primary'
                : 'bg-transparent text-tx-regular tm-hover-surface'"
              :data-testid="`drawer-session-${session.id}`"
              @click="openSession(session.id)"
            >
              <div class="flex items-start gap-2.5 min-w-0 flex-1">
                <span
                  class="w-2 h-2 rounded-full mt-1.5 shrink-0"
                  :class="{ 'tm-dot-pulse': isStatusPulsing(session.status) }"
                  :style="statusDotStyle(session.status)"
                  aria-hidden="true"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="text-sm font-medium text-tx-primary truncate">{{ session.title }}</span>
                  </div>
                  <div class="mt-0.5 flex items-center gap-1.5 min-w-0">
                    <span class="text-[11px] font-medium text-tx-subtle shrink-0">{{ session.executor }}</span>
                    <span
                      v-if="session.branch"
                      class="px-1.5 py-0.5 rounded bg-tx-recessed text-[10.5px] font-mono text-tx-subtle truncate"
                    >
                      {{ session.branch }}
                    </span>
                  </div>
                </div>
              </div>
              <TxTag
                v-if="session.pendingInboxCount && session.pendingInboxCount > 0"
                :label="String(session.pendingInboxCount)"
                color="var(--tx-color-warning)"
                variant="soft"
                size="sm"
                pill
              />
            </button>
          </div>
        </section>

        <!-- Recent Sessions -->
        <section v-if="store.recentSessions.length > 0">
          <div class="px-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-tx-subtle">
            {{ t('drawer.groupRecent') }}
          </div>
          <div class="space-y-1">
            <button
              v-for="session in store.recentSessions"
              :key="session.id"
              type="button"
              class="w-full min-h-[44px] px-3 py-2 rounded-xl border-0 text-left flex items-center gap-2.5 cursor-pointer tm-pressable"
              :class="session.id === store.activeSessionId
                ? 'bg-tx-base ring-tx-strong text-tx-primary'
                : 'bg-transparent text-tx-regular tm-hover-surface'"
              @click="openSession(session.id)"
            >
              <span
                class="w-2 h-2 rounded-full shrink-0"
                :class="{ 'tm-dot-pulse': isStatusPulsing(session.status) }"
                :style="statusDotStyle(session.status)"
                aria-hidden="true"
              />
              <span class="text-sm truncate flex-1">{{ session.title }}</span>
            </button>
          </div>
        </section>

        <!-- Linked Hosts Switcher -->
        <section>
          <div class="px-2 mb-1.5 flex items-center justify-between">
            <span class="text-[11px] font-semibold uppercase tracking-wide text-tx-subtle">
              {{ t('drawer.groupHosts') }}
            </span>
            <button
              type="button"
              class="min-h-[44px] px-2 text-xs font-medium text-tx-brand bg-transparent border-0 cursor-pointer"
              @click="openPair"
            >
              + {{ t('drawer.pairAnother') }}
            </button>
          </div>

          <div class="space-y-1.5">
            <button
              v-for="host in store.pairedHosts"
              :key="host.hostId"
              type="button"
              class="w-full min-h-[50px] px-3 py-2 rounded-xl border-0 text-left flex items-center justify-between gap-2 cursor-pointer tm-pressable"
              :class="host.hostId === store.activeHost?.hostId
                ? 'bg-tx-base ring-tx-line'
                : 'bg-tx-recessed'"
              @click="switchHost(host)"
            >
              <div class="min-w-0 flex-1">
                <div class="text-xs font-semibold text-tx-primary truncate">
                  {{ host.hostName }}
                </div>
                <div class="text-[11px] font-mono text-tx-subtle truncate mt-0.5">
                  {{ host.keyFingerprint }}
                </div>
              </div>
              <TxTag
                :label="t(`transport.${host.mode}`)"
                size="sm"
                variant="soft"
                pill
                :color="host.mode === 'lan' ? 'var(--tx-color-success)' : 'var(--tx-color-primary)'"
              />
            </button>
          </div>
        </section>
      </div>

      <!-- Footer Actions -->
      <div class="px-3 py-3 border-t border-tx-subtle grid grid-cols-2 gap-2">
        <TxButton variant="secondary" size="md" block data-testid="drawer-quick-capture-btn" @click="openQuickCapture">
          <span class="i-carbon-pen mr-1.5 text-sm" aria-hidden="true" />
          {{ t('drawer.quickCapture') }}
        </TxButton>
        <TxButton variant="ghost" size="md" block data-testid="drawer-settings-btn" @click="openSettings">
          <span class="i-carbon-settings mr-1.5 text-sm" aria-hidden="true" />
          {{ t('drawer.settings') }}
        </TxButton>
      </div>
    </div>
  </TxDrawer>
</template>
