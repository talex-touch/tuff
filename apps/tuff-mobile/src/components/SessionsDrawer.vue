<script setup lang="ts">
import type { CompanionSession, PairedHostRecord } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useTheme } from '@/composables/useMobileTheme'
import { triggerHapticImpact } from '@/platform/native-bridge'
import { useCompanionStore } from '@/stores/companion'

const store = useCompanionStore()
const router = useRouter()
const { t } = useI18n()
const { isDark, toggleTheme } = useTheme()

const collapsedParents = ref<Record<string, boolean>>({})

const visible = computed({
  get: () => store.drawerOpen,
  set: (v: boolean) => { store.drawerOpen = v },
})

const filteredLeads = computed(() =>
  store.filteredSessions.filter(s => s.role === 'lead'),
)

const filteredWorkers = computed(() =>
  store.filteredSessions.filter(s => s.role === 'worker'),
)

const filteredRecent = computed(() =>
  store.filteredSessions.filter(s => s.role === 'recent'),
)

function childWorkersFor(parentId: string): CompanionSession[] {
  return filteredWorkers.value.filter(w => w.parentSessionId === parentId)
}

const standaloneWorkers = computed(() => {
  const leadIds = new Set(filteredLeads.value.map(l => l.id))
  return filteredWorkers.value.filter(w => !w.parentSessionId || !leadIds.has(w.parentSessionId))
})

function toggleParentFold(parentId: string): void {
  collapsedParents.value = {
    ...collapsedParents.value,
    [parentId]: !collapsedParents.value[parentId],
  }
}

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
  try {
    // Persistent ECDSA-P256 device identity reconnect + Bonjour LAN discovery (L075).
    const sid = await store.reconnectPairedHost(host)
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
    surface="refraction"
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

      <!-- Search & Project / Worktree Filter (L083) -->
      <div class="px-3 pt-2.5 pb-2 border-b border-tx-subtle space-y-2">
        <TxInput
          v-model="store.searchQuery"
          :placeholder="t('drawer.searchPlaceholder')"
          clearable
          data-testid="drawer-search-input"
        />
        <div v-if="store.projects.length > 0" class="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <button
            type="button"
            class="shrink-0 min-h-[32px] px-2.5 rounded-full border-0 text-[11px] font-medium cursor-pointer"
            :class="!store.selectedProjectId ? 'bg-tx-base ring-tx-strong text-tx-primary' : 'bg-tx-recessed text-tx-subtle'"
            @click="store.selectedProjectId = ''"
          >
            {{ t('drawer.allProjects') }}
          </button>
          <button
            v-for="proj in store.projects"
            :key="proj.id"
            type="button"
            class="shrink-0 min-h-[32px] px-2.5 rounded-full border-0 text-[11px] font-medium cursor-pointer truncate max-w-[140px]"
            :class="store.selectedProjectId === proj.id ? 'bg-tx-base ring-tx-strong text-tx-primary' : 'bg-tx-recessed text-tx-subtle'"
            @click="store.selectedProjectId = proj.id"
          >
            {{ proj.name }}
          </button>
        </div>
      </div>

      <!-- Grouped Session Lists + Parent->Child DAG Tree (L080) -->
      <div class="flex-1 overflow-y-auto px-3 py-3 space-y-5">
        <!-- Lead Tuffer & Nested Workers -->
        <section v-if="filteredLeads.length > 0">
          <div class="px-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-tx-subtle">
            {{ t('drawer.groupLead') }}
          </div>
          <div class="space-y-1">
            <div v-for="session in filteredLeads" :key="session.id" class="space-y-1">
              <div class="flex items-center gap-1">
                <button
                  v-if="childWorkersFor(session.id).length > 0"
                  type="button"
                  class="w-7 h-7 rounded-lg bg-transparent border-0 text-tx-subtle flex items-center justify-center cursor-pointer shrink-0"
                  :aria-label="t('drawer.toggleChildren')"
                  @click="toggleParentFold(session.id)"
                >
                  <span :class="collapsedParents[session.id] ? 'i-carbon-chevron-right' : 'i-carbon-chevron-down'" class="text-xs" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="flex-1 min-w-0 min-h-[48px] px-3 py-2 rounded-xl border-0 text-left flex items-center justify-between gap-2 cursor-pointer tm-pressable"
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

              <!-- Nested Child Worker Branches (DAG indentation) -->
              <div
                v-if="childWorkersFor(session.id).length > 0 && !collapsedParents[session.id]"
                class="pl-5 ml-3 border-l border-tx-subtle space-y-1"
                :data-testid="`drawer-dag-children-${session.id}`"
              >
                <button
                  v-for="child in childWorkersFor(session.id)"
                  :key="child.id"
                  type="button"
                  class="w-full min-h-[48px] px-2.5 py-2 rounded-xl border-0 text-left flex items-center justify-between gap-2 cursor-pointer tm-pressable"
                  :class="child.id === store.activeSessionId
                    ? 'bg-tx-base ring-tx-strong text-tx-primary'
                    : 'bg-transparent text-tx-regular tm-hover-surface'"
                  :data-testid="`drawer-session-${child.id}`"
                  @click="openSession(child.id)"
                >
                  <div class="flex items-start gap-2 min-w-0 flex-1">
                    <span
                      class="w-2 h-2 rounded-full mt-1.5 shrink-0"
                      :class="{ 'tm-dot-pulse': isStatusPulsing(child.status) }"
                      :style="statusDotStyle(child.status)"
                      aria-hidden="true"
                    />
                    <div class="min-w-0 flex-1">
                      <div class="text-xs font-medium text-tx-primary truncate">
                        {{ child.title }}
                      </div>
                      <div class="mt-0.5 flex items-center gap-1.5 min-w-0">
                        <span class="text-[11px] text-tx-subtle shrink-0">{{ child.executor }}</span>
                        <span
                          v-if="child.branch"
                          class="px-1.5 py-0.5 rounded bg-tx-recessed text-[10px] font-mono text-tx-subtle truncate"
                        >
                          {{ child.branch }}
                        </span>
                      </div>
                      <div v-if="child.blockedReason" class="text-[10.5px] text-tx-warning truncate mt-0.5">
                        {{ child.blockedReason }}
                      </div>
                    </div>
                  </div>
                  <TxTag
                    v-if="child.pendingInboxCount && child.pendingInboxCount > 0"
                    :label="String(child.pendingInboxCount)"
                    color="var(--tx-color-warning)"
                    variant="soft"
                    size="sm"
                    pill
                  />
                </button>
              </div>
            </div>
          </div>
        </section>

        <!-- Standalone Active Workers -->
        <section v-if="standaloneWorkers.length > 0">
          <div class="px-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-tx-subtle">
            {{ t('drawer.groupWorkers') }}
          </div>
          <div class="space-y-1">
            <button
              v-for="session in standaloneWorkers"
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
                  <div v-if="session.blockedReason" class="text-[10.5px] text-tx-warning truncate mt-0.5">
                    {{ session.blockedReason }}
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
        <section v-if="filteredRecent.length > 0">
          <div class="px-2 mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-tx-subtle">
            {{ t('drawer.groupRecent') }}
          </div>
          <div class="space-y-1">
            <button
              v-for="session in filteredRecent"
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
