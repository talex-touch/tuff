<!--
  SettingRemoteCompanion Component

  Desktop pairing and transport control panel for Tuff Mobile Companion.
  Sits alongside SettingMcpHost and SettingA2aHost on the MCP/interop page:
  off by default, supports LAN direct WebSocket and E2EE Cloud Relay, generates
  a 5-minute expiring pure-SVG QR pairing code, and lists/revokes paired devices.
-->
<script lang="ts" name="SettingRemoteCompanion" setup>
import type {
  ActivePairingSession,
  PairedMobileDevice,
  RemoteCompanionSdk,
  RemoteCompanionState
} from '~/modules/remote-companion/useRemoteCompanionSdk'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxCard } from '@talex-touch/tuffex/card'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxRowSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { TxTag } from '@talex-touch/tuffex/tag'
import { hasDocument, hasNavigator } from '@talex-touch/utils/env'
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import SettingChip from '~/components/settings/SettingChip.vue'
import SettingRow from '~/components/settings/SettingRow.vue'
import { buildQrSvgModel } from '~/modules/remote-companion/qr-svg'
import {
  RemoteCompanionFailureCode,
  useRemoteCompanionSdk
} from '~/modules/remote-companion/useRemoteCompanionSdk'
import { describeFailure, failureMessage } from '~/utils/failure-text'
import { createRendererLogger } from '~/utils/renderer-log'

const FAILURE_KEYS: Record<string, string> = {
  [RemoteCompanionFailureCode.SecureStoreUnavailable]: 'secureStoreUnavailable',
  [RemoteCompanionFailureCode.SettingsNotSaved]: 'settingsNotSaved',
  [RemoteCompanionFailureCode.NotRunning]: 'pairingUnavailable',
  [RemoteCompanionFailureCode.PortInUse]: 'portInUse',
  [RemoteCompanionFailureCode.PortNotPermitted]: 'portNotPermitted',
  [RemoteCompanionFailureCode.ListenFailed]: 'listenFailed',
  [RemoteCompanionFailureCode.DeviceNotFound]: 'deviceNotFound',
  [RemoteCompanionFailureCode.PairingUnavailable]: 'pairingUnavailable'
}

const { t, locale } = useI18n()
const companionLog = createRendererLogger('SettingRemoteCompanion')
const headingId = useId()

let cachedSdk: RemoteCompanionSdk | null = null

function getRemoteCompanionSdk(): RemoteCompanionSdk {
  if (!cachedSdk) {
    if (typeof useRemoteCompanionSdk !== 'function') {
      throw new Error('Remote Companion SDK is unavailable')
    }
    cachedSdk = useRemoteCompanionSdk()
  }
  return cachedSdk
}

const companionState = ref<RemoteCompanionState | null>(null)
const busy = ref(false)
const pairingBusy = ref(false)
const rotatingKey = ref(false)
const revokingDeviceId = ref<string | null>(null)
const portDraft = ref('')
const loadFailed = ref(false)
const loaded = ref(false)
const showSkeleton = useDeferredLoading(() => !loaded.value)

const nowMs = ref(Date.now())
let countdownTimer: ReturnType<typeof setInterval> | null = null

const isRunning = computed(() => companionState.value?.running === true)
const companionReady = computed(() => !loadFailed.value && companionState.value?.enabled === true)
const pairedDevices = computed(() =>
  (companionState.value?.pairedDevices ?? []).filter((device) => !device.revokedAt)
)
const activePairing = computed<ActivePairingSession | null>(
  () => companionState.value?.activePairing ?? null
)

const remainingSeconds = computed(() => {
  const pairing = activePairing.value
  if (!pairing) return 0
  return Math.max(0, Math.ceil((pairing.expiresAt - nowMs.value) / 1000))
})

const pairingExpired = computed(() => activePairing.value !== null && remainingSeconds.value <= 0)

const formattedCountdown = computed(() => {
  const total = remainingSeconds.value
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
})

const formattedPairingCode = computed(() => {
  const raw = activePairing.value?.pairingCode?.trim() ?? ''
  if (/^\d{6}$/.test(raw)) {
    return `${raw.slice(0, 3)} ${raw.slice(3)}`
  }
  return raw
})

const pairingQrModel = computed(() => {
  const uri = activePairing.value?.uri?.trim()
  if (!uri || pairingExpired.value) return null
  try {
    return buildQrSvgModel(uri, { ecc: 'M', quietZone: 4 })
  } catch (error) {
    companionLog.error('Failed to encode pairing QR matrix', error)
    return null
  }
})

function extractFailureKey(failure: string): string | undefined {
  const code = failure.trim().split(':', 1)[0] ?? ''
  return Object.hasOwn(FAILURE_KEYS, code) ? FAILURE_KEYS[code] : undefined
}

function isCompanionFailureCode(failure: string): boolean {
  return extractFailureKey(failure) !== undefined
}

function describeCompanionFailure(failure: string): string {
  const reason = failure.trim()
  const key = extractFailureKey(reason)
  if (key === 'listenFailed') {
    const detail = reason
      .slice(RemoteCompanionFailureCode.ListenFailed.length)
      .replace(/^:\s*/, '')
      .trim()
    return detail || t('settingRemoteCompanion.failures.listenFailed')
  }
  return key ? t(`settingRemoteCompanion.failures.${key}`) : reason
}

const statusDescription = computed(() => {
  const state = companionState.value
  if (!state) return t('settingRemoteCompanion.loading')
  if (state.lastError) {
    return t('settingRemoteCompanion.errorDesc', {
      reason: describeCompanionFailure(state.lastError)
    })
  }
  if (!state.enabled) return t('settingRemoteCompanion.enableDesc')
  if (!state.running) return t('settingRemoteCompanion.startingDesc')
  return t(
    'settingRemoteCompanion.runningDesc',
    { host: state.hostName || state.hostId, count: pairedDevices.value.length },
    pairedDevices.value.length
  )
})

function platformLabel(platform: PairedMobileDevice['platform']): string {
  const normalized = String(platform || '')
    .trim()
    .toLowerCase()
  if (normalized === 'ios') return t('settingRemoteCompanion.platform.ios')
  if (normalized === 'android') return t('settingRemoteCompanion.platform.android')
  if (normalized === 'web') return t('settingRemoteCompanion.platform.web')
  return t('settingRemoteCompanion.platform.unknown')
}

function transportBadge(device: PairedMobileDevice): {
  label: string
  variant: 'soft' | 'plain'
  color?: string
  dot?: string
} {
  const offline = device.connected === false || device.transport === 'offline' || !device.transport
  if (offline) {
    return {
      label: t('settingRemoteCompanion.transport.offline'),
      variant: 'plain'
    }
  }
  if (device.transport === 'lan') {
    return {
      label: t('settingRemoteCompanion.transport.onlineLan'),
      variant: 'soft',
      color: 'var(--tx-color-success)',
      dot: 'var(--tx-color-success)'
    }
  }
  return {
    label: t('settingRemoteCompanion.transport.onlineRelay'),
    variant: 'soft',
    color: 'var(--tx-color-primary)',
    dot: 'var(--tx-color-primary)'
  }
}

function formatLastConnected(timestamp?: number | null): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
    return t('settingRemoteCompanion.neverConnected')
  }
  try {
    const formatted = new Intl.DateTimeFormat(locale.value || undefined, {
      dateStyle: 'short',
      timeStyle: 'short'
    }).format(new Date(timestamp))
    return t('settingRemoteCompanion.lastConnected', { time: formatted })
  } catch {
    return t('settingRemoteCompanion.lastConnected', {
      time: new Date(timestamp).toISOString()
    })
  }
}

function stopCountdownTimer(): void {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

function syncCountdownTimer(): void {
  stopCountdownTimer()
  const hidden = hasDocument() && document.hidden
  if (hidden || !activePairing.value || pairingExpired.value) return
  countdownTimer = setInterval(() => {
    nowMs.value = Date.now()
    if (pairingExpired.value) {
      stopCountdownTimer()
    }
  }, 1000)
}

function handleVisibilityChange(): void {
  nowMs.value = Date.now()
  syncCountdownTimer()
}

function showCommandError(error: unknown, titleKey: string): void {
  const failure = failureMessage(error)
  toast.error(t(titleKey), {
    description: isCompanionFailureCode(failure)
      ? describeCompanionFailure(failure)
      : describeFailure(error, t, '') || undefined
  })
}

async function loadState(): Promise<void> {
  try {
    companionState.value = await getRemoteCompanionSdk().getState()
    loadFailed.value = false
    nowMs.value = Date.now()
  } catch (error) {
    loadFailed.value = true
    companionLog.error('Failed to load Remote Companion state', error)
  } finally {
    loaded.value = true
  }
}

async function runCommand(
  command: (sdk: RemoteCompanionSdk) => Promise<RemoteCompanionState>,
  failureKey: string
): Promise<boolean> {
  if (busy.value) return false
  busy.value = true
  try {
    companionState.value = await command(getRemoteCompanionSdk())
    nowMs.value = Date.now()
    return true
  } catch (error) {
    companionLog.error('Remote Companion command failed', error)
    showCommandError(error, failureKey)
    return false
  } finally {
    busy.value = false
  }
}

function toggleEnabled(enabled: boolean): void {
  void runCommand((sdk) => sdk.setEnabled(enabled), 'settingRemoteCompanion.errors.toggleFailed')
}

function toggleLanEnabled(enabled: boolean): void {
  void runCommand(
    (sdk) => sdk.setLanEnabled(enabled),
    'settingRemoteCompanion.errors.lanToggleFailed'
  )
}

function toggleRelayEnabled(enabled: boolean): void {
  void runCommand(
    (sdk) => sdk.setRelayEnabled(enabled),
    'settingRemoteCompanion.errors.relayToggleFailed'
  )
}

function applyPort(): void {
  const port = Number(portDraft.value)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    toast.error(t('settingRemoteCompanion.portInvalid'))
    portDraft.value = String(companionState.value?.port ?? '')
    return
  }
  void runCommand((sdk) => sdk.setPort(port), 'settingRemoteCompanion.errors.portFailed')
}

async function startPairing(): Promise<void> {
  if (pairingBusy.value || busy.value) return
  pairingBusy.value = true
  try {
    const session = await getRemoteCompanionSdk().createPairing()
    nowMs.value = Date.now()
    if (companionState.value) {
      companionState.value = {
        ...companionState.value,
        activePairing: session
      }
    }
  } catch (error) {
    companionLog.error('Failed to create Remote Companion pairing session', error)
    showCommandError(error, 'settingRemoteCompanion.errors.pairingFailed')
  } finally {
    pairingBusy.value = false
  }
}

async function revokeDevice(deviceId: string): Promise<void> {
  if (busy.value || revokingDeviceId.value !== null) return
  revokingDeviceId.value = deviceId
  try {
    companionState.value = await getRemoteCompanionSdk().revokeDevice(deviceId)
    toast.success(t('settingRemoteCompanion.deviceRevoked'))
  } catch (error) {
    companionLog.error('Failed to revoke Remote Companion device', error)
    showCommandError(error, 'settingRemoteCompanion.errors.revokeFailed')
  } finally {
    revokingDeviceId.value = null
  }
}

async function rotateHostKey(): Promise<void> {
  if (busy.value || rotatingKey.value) return
  rotatingKey.value = true
  try {
    companionState.value = await getRemoteCompanionSdk().rotateHostKey()
    nowMs.value = Date.now()
    toast.success(t('settingRemoteCompanion.rotateHostKeyConfirm'))
  } catch (error) {
    companionLog.error('Failed to rotate Remote Companion host key', error)
    showCommandError(error, 'settingRemoteCompanion.errors.rotateKeyFailed')
  } finally {
    rotatingKey.value = false
  }
}

async function copyValue(value: string, successKey: string): Promise<void> {
  if (!value) return
  if (!hasNavigator() || !navigator.clipboard?.writeText) {
    toast.error(t('settingRemoteCompanion.copyFailed'))
    return
  }
  try {
    await navigator.clipboard.writeText(value)
    toast.success(t(successKey))
  } catch (error) {
    companionLog.error('Clipboard write failed', error)
    toast.error(t('settingRemoteCompanion.copyFailed'))
  }
}

watch(
  () => companionState.value?.port,
  (port) => {
    if (typeof port === 'number') portDraft.value = String(port)
  },
  { immediate: true }
)

watch(
  () => [activePairing.value?.expiresAt ?? null, pairingExpired.value] as const,
  () => {
    syncCountdownTimer()
  },
  { immediate: true }
)

onMounted(() => {
  if (hasDocument()) {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }
  void loadState()
})

onBeforeUnmount(() => {
  stopCountdownTimer()
  if (hasDocument()) {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }
})
</script>

<template>
  <section
    class="SettingRemoteCompanion"
    :aria-labelledby="headingId"
    data-testid="remote-companion"
  >
    <header class="SettingRemoteCompanion-Head">
      <div class="SettingRemoteCompanion-Title">
        <h2 :id="headingId">{{ t('settingRemoteCompanion.label') }}</h2>
        <SettingChip tone="info">{{ t('settings.platformTags.beta') }}</SettingChip>
        <TxTag
          variant="soft"
          size="sm"
          color="var(--tx-color-success)"
          icon="i-ri-shield-keyhole-line"
          :label="t('settingRemoteCompanion.securityBadge')"
          data-testid="security-badge"
        />
      </div>
      <p>{{ t('settingRemoteCompanion.sectionDesc') }}</p>
    </header>

    <div v-if="showSkeleton" class="SettingRemoteCompanion-Card" aria-hidden="true">
      <TxRowSkeleton :rows="1" description trailing />
    </div>

    <div v-else class="SettingRemoteCompanion-Card">
      <SettingRow
        v-if="loadFailed"
        :title="t('settingRemoteCompanion.loadFailed')"
        :description="t('settingRemoteCompanion.loadFailedDesc')"
      >
        <template #trailing>
          <TxButton variant="secondary" size="sm" @click="loadState">
            {{ t('settingRemoteCompanion.retry') }}
          </TxButton>
        </template>
      </SettingRow>

      <SettingRow
        v-else
        :title="t('settingRemoteCompanion.enableTitle')"
        :description="statusDescription"
      >
        <template #trailing>
          <TxTag
            :variant="isRunning ? 'soft' : 'plain'"
            size="sm"
            :color="isRunning ? 'var(--tx-color-success)' : undefined"
            :dot="isRunning ? 'var(--tx-color-success)' : undefined"
            :label="
              isRunning ? t('settingRemoteCompanion.running') : t('settingRemoteCompanion.stopped')
            "
          />
          <TxSwitch
            :model-value="companionState?.enabled ?? false"
            :disabled="busy"
            @update:model-value="(value) => toggleEnabled(Boolean(value))"
          />
        </template>
      </SettingRow>

      <SettingRow
        v-if="companionReady"
        :title="t('settingRemoteCompanion.lanTitle')"
        :description="t('settingRemoteCompanion.lanDesc')"
      >
        <template #trailing>
          <code v-if="companionState?.endpoint" class="SettingRemoteCompanion-Code">
            {{ companionState.endpoint }}
          </code>
          <TxButton
            v-if="companionState?.endpoint"
            variant="secondary"
            size="sm"
            @click="copyValue(companionState.endpoint, 'settingRemoteCompanion.lanUrlCopied')"
          >
            {{ t('settingRemoteCompanion.copy') }}
          </TxButton>
          <TxSwitch
            :model-value="companionState?.lanEnabled ?? false"
            :disabled="busy"
            @update:model-value="(value) => toggleLanEnabled(Boolean(value))"
          />
        </template>
      </SettingRow>

      <SettingRow
        v-if="companionReady"
        :title="t('settingRemoteCompanion.relayTitle')"
        :description="t('settingRemoteCompanion.relayDesc')"
      >
        <template #trailing>
          <code v-if="companionState?.relayEndpoint" class="SettingRemoteCompanion-Code">
            {{ companionState.relayEndpoint }}
          </code>
          <TxButton
            v-if="companionState?.relayEndpoint"
            variant="secondary"
            size="sm"
            @click="
              copyValue(companionState.relayEndpoint, 'settingRemoteCompanion.relayUrlCopied')
            "
          >
            {{ t('settingRemoteCompanion.copy') }}
          </TxButton>
          <TxSwitch
            :model-value="companionState?.relayEnabled ?? false"
            :disabled="busy"
            @update:model-value="(value) => toggleRelayEnabled(Boolean(value))"
          />
        </template>
      </SettingRow>

      <SettingRow
        v-if="companionReady"
        :title="t('settingRemoteCompanion.portTitle')"
        :description="t('settingRemoteCompanion.portDesc')"
      >
        <template #trailing>
          <TxInput
            v-model="portDraft"
            class="SettingRemoteCompanion-Port"
            @keyup.enter="applyPort"
          />
          <TxButton size="sm" :loading="busy" @click="applyPort">
            {{ t('settingRemoteCompanion.savePort') }}
          </TxButton>
        </template>
      </SettingRow>

      <SettingRow
        v-if="companionReady && companionState?.keyFingerprint"
        :title="t('settingRemoteCompanion.hostIdentityTitle')"
        :description="t('settingRemoteCompanion.hostIdentityDesc')"
      >
        <template #trailing>
          <code class="SettingRemoteCompanion-Code">{{ companionState.keyFingerprint }}</code>
          <TxButton
            variant="secondary"
            size="sm"
            @click="
              copyValue(companionState.keyFingerprint, 'settingRemoteCompanion.fingerprintCopied')
            "
          >
            {{ t('settingRemoteCompanion.copy') }}
          </TxButton>
          <TxButton
            variant="secondary"
            size="sm"
            :loading="rotatingKey"
            :disabled="busy"
            data-testid="rotate-host-key-btn"
            @click="rotateHostKey"
          >
            {{ t('settingRemoteCompanion.rotateHostKey') }}
          </TxButton>
        </template>
      </SettingRow>

      <SettingRow
        v-if="companionReady"
        :title="t('settingRemoteCompanion.pairingTitle')"
        :description="t('settingRemoteCompanion.pairingDesc')"
      >
        <template #trailing>
          <TxButton
            variant="primary"
            size="sm"
            :loading="pairingBusy"
            :disabled="busy"
            @click="startPairing"
          >
            {{
              activePairing
                ? t('settingRemoteCompanion.regeneratePairing')
                : t('settingRemoteCompanion.pairNewDevice')
            }}
          </TxButton>
        </template>
      </SettingRow>

      <div v-if="companionReady && activePairing" class="SettingRemoteCompanion-PairingWrap">
        <TxCard
          surface="recessed"
          variant="solid"
          shadow="none"
          size="md"
          :radius="12"
          class="SettingRemoteCompanion-PairingCard"
          data-testid="pairing-card"
        >
          <div v-if="pairingExpired" class="SettingRemoteCompanion-Expired">
            <div class="SettingRemoteCompanion-ExpiredBody">
              <TxTag
                variant="soft"
                size="sm"
                color="var(--tx-color-warning)"
                :label="t('settingRemoteCompanion.pairingExpired')"
              />
              <p class="SettingRemoteCompanion-ExpiredDesc">
                {{ t('settingRemoteCompanion.pairingExpiredDesc') }}
              </p>
            </div>
            <TxButton variant="primary" size="sm" :loading="pairingBusy" @click="startPairing">
              {{ t('settingRemoteCompanion.regeneratePairing') }}
            </TxButton>
          </div>

          <div v-else class="SettingRemoteCompanion-PairingGrid">
            <div class="SettingRemoteCompanion-QrFrame">
              <svg
                v-if="pairingQrModel"
                class="SettingRemoteCompanion-QrSvg"
                :viewBox="`0 0 ${pairingQrModel.viewBoxSize} ${pairingQrModel.viewBoxSize}`"
                shape-rendering="crispEdges"
                role="img"
                :aria-label="t('settingRemoteCompanion.pairingQrAlt')"
                data-testid="pairing-qr-svg"
              >
                <rect
                  :width="pairingQrModel.viewBoxSize"
                  :height="pairingQrModel.viewBoxSize"
                  class="SettingRemoteCompanion-QrBg"
                />
                <path :d="pairingQrModel.pathData" class="SettingRemoteCompanion-QrFg" />
              </svg>
            </div>

            <div class="SettingRemoteCompanion-PairingDetails">
              <div class="SettingRemoteCompanion-PairingMeta">
                <TxTag
                  variant="soft"
                  size="sm"
                  :color="
                    remainingSeconds <= 60 ? 'var(--tx-color-warning)' : 'var(--tx-color-primary)'
                  "
                  :label="
                    t('settingRemoteCompanion.pairingExpiresIn', {
                      countdown: formattedCountdown
                    })
                  "
                  data-testid="pairing-countdown"
                />
              </div>

              <div class="SettingRemoteCompanion-Field">
                <span class="SettingRemoteCompanion-FieldLabel">
                  {{ t('settingRemoteCompanion.pairingCodeLabel') }}
                </span>
                <div class="SettingRemoteCompanion-FieldValue">
                  <code class="SettingRemoteCompanion-PairingCode" data-testid="pairing-code">
                    {{ formattedPairingCode }}
                  </code>
                  <TxButton
                    variant="secondary"
                    size="sm"
                    @click="
                      copyValue(
                        activePairing.pairingCode,
                        'settingRemoteCompanion.pairingCodeCopied'
                      )
                    "
                  >
                    {{ t('settingRemoteCompanion.copy') }}
                  </TxButton>
                </div>
              </div>

              <div class="SettingRemoteCompanion-Field">
                <span class="SettingRemoteCompanion-FieldLabel">
                  {{ t('settingRemoteCompanion.pairingFingerprintLabel') }}
                </span>
                <div class="SettingRemoteCompanion-FieldValue">
                  <code class="SettingRemoteCompanion-Code" data-testid="pairing-fingerprint">
                    {{ activePairing.keyFingerprint }}
                  </code>
                  <TxButton
                    variant="secondary"
                    size="sm"
                    @click="
                      copyValue(
                        activePairing.keyFingerprint,
                        'settingRemoteCompanion.fingerprintCopied'
                      )
                    "
                  >
                    {{ t('settingRemoteCompanion.copy') }}
                  </TxButton>
                </div>
              </div>

              <div class="SettingRemoteCompanion-Field">
                <span class="SettingRemoteCompanion-FieldLabel">
                  {{ t('settingRemoteCompanion.pairingUriLabel') }}
                </span>
                <div class="SettingRemoteCompanion-FieldValue">
                  <code
                    class="SettingRemoteCompanion-Code SettingRemoteCompanion-Uri"
                    data-testid="pairing-uri"
                  >
                    {{ activePairing.uri }}
                  </code>
                  <TxButton
                    variant="secondary"
                    size="sm"
                    @click="copyValue(activePairing.uri, 'settingRemoteCompanion.pairingUriCopied')"
                  >
                    {{ t('settingRemoteCompanion.copy') }}
                  </TxButton>
                </div>
              </div>
            </div>
          </div>
        </TxCard>
      </div>

      <div
        v-if="companionReady"
        class="SettingRemoteCompanion-Devices"
        data-testid="paired-devices"
      >
        <div class="SettingRemoteCompanion-DevicesHead">
          <div class="SettingRemoteCompanion-DevicesText">
            <h3>{{ t('settingRemoteCompanion.devicesTitle') }}</h3>
            <p>{{ t('settingRemoteCompanion.devicesDesc') }}</p>
          </div>
          <TxTag
            variant="plain"
            size="sm"
            :label="t('settingRemoteCompanion.devicesCount', { count: pairedDevices.length })"
          />
        </div>

        <p
          v-if="pairedDevices.length === 0"
          class="SettingRemoteCompanion-Empty"
          data-testid="devices-empty"
        >
          {{ t('settingRemoteCompanion.noDevices') }}
        </p>

        <ul v-else class="SettingRemoteCompanion-DeviceList">
          <li
            v-for="device in pairedDevices"
            :key="device.id"
            class="SettingRemoteCompanion-DeviceItem"
            :data-device-id="device.id"
          >
            <div class="SettingRemoteCompanion-DeviceInfo">
              <div class="SettingRemoteCompanion-DeviceTitle">
                <span class="SettingRemoteCompanion-DeviceName">{{ device.name }}</span>
                <TxTag variant="plain" size="sm" :label="platformLabel(device.platform)" />
              </div>
              <span class="SettingRemoteCompanion-DeviceMeta">
                {{ formatLastConnected(device.lastSeenAt ?? null) }}
              </span>
            </div>

            <div class="SettingRemoteCompanion-DeviceActions">
              <TxTag
                :variant="transportBadge(device).variant"
                size="sm"
                :color="transportBadge(device).color"
                :dot="transportBadge(device).dot"
                :label="transportBadge(device).label"
              />
              <TxButton
                variant="danger"
                size="sm"
                plain
                :loading="revokingDeviceId === device.id"
                :disabled="busy || revokingDeviceId !== null"
                @click="revokeDevice(device.id)"
              >
                {{ t('settingRemoteCompanion.revoke') }}
              </TxButton>
            </div>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>

<style lang="scss" scoped>
.SettingRemoteCompanion {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: var(--shell-space-3);
  margin-top: var(--shell-space-4);
}

.SettingRemoteCompanion-Head {
  display: flex;
  flex-direction: column;
  gap: var(--shell-space-1);
}

.SettingRemoteCompanion-Title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--shell-space-2);
}

.SettingRemoteCompanion-Title h2 {
  margin: 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-lg);
  font-weight: 600;
  text-wrap: balance;
}

.SettingRemoteCompanion-Head p {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.5;
  text-wrap: pretty;
}

.SettingRemoteCompanion-Card {
  overflow: hidden;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
  --tx-skeleton-base-color: var(--shell-surface-2);
  --tx-skeleton-row-separator-color: var(--shell-border);

  > * + * {
    border-top: 1px solid var(--shell-border);
  }
}

.SettingRemoteCompanion-Code {
  max-width: 300px;
  overflow-x: auto;
  padding: 3px 8px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: var(--shell-fs-sm);
  white-space: nowrap;
}

.SettingRemoteCompanion-Port {
  width: 104px;
}

.SettingRemoteCompanion-PairingWrap {
  padding: 12px 16px;
}

.SettingRemoteCompanion-PairingGrid {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 16px;
}

.SettingRemoteCompanion-QrFrame {
  flex: 0 0 auto;
  padding: 8px;
  border-radius: var(--shell-radius-md);
  background: var(--tx-color-white, #ffffff);
  box-shadow: inset 0 0 0 1px var(--shell-border);
}

.SettingRemoteCompanion-QrSvg {
  display: block;
  width: 156px;
  height: 156px;
}

.SettingRemoteCompanion-QrBg {
  fill: var(--tx-color-white, #ffffff);
}

.SettingRemoteCompanion-QrFg {
  fill: var(--tx-color-black, #000000);
}

.SettingRemoteCompanion-PairingDetails {
  display: flex;
  flex: 1 1 240px;
  min-width: 0;
  flex-direction: column;
  gap: 10px;
}

.SettingRemoteCompanion-PairingMeta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.SettingRemoteCompanion-Field {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.SettingRemoteCompanion-FieldLabel {
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  font-weight: 500;
}

.SettingRemoteCompanion-FieldValue {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
}

.SettingRemoteCompanion-PairingCode {
  padding: 4px 10px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface-2);
  color: var(--shell-text-primary);
  font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.SettingRemoteCompanion-Uri {
  flex: 1 1 auto;
  max-width: 100%;
  min-width: 0;
}

.SettingRemoteCompanion-Expired {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.SettingRemoteCompanion-ExpiredBody {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.SettingRemoteCompanion-ExpiredDesc {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.5;
}

.SettingRemoteCompanion-Devices {
  padding: 12px 16px;
}

.SettingRemoteCompanion-DevicesHead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.SettingRemoteCompanion-DevicesText {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;

  h3 {
    margin: 0;
    color: var(--shell-text-primary);
    font-size: 13.5px;
    font-weight: 500;
  }

  p {
    margin: 0;
    color: var(--shell-text-secondary);
    font-size: var(--shell-fs-sm);
    line-height: 1.5;
    text-wrap: pretty;
  }
}

.SettingRemoteCompanion-Empty {
  margin: 10px 0 2px;
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-sm);
}

.SettingRemoteCompanion-DeviceList {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}

.SettingRemoteCompanion-DeviceItem {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px var(--shell-border);
}

.SettingRemoteCompanion-DeviceInfo {
  display: flex;
  min-width: 0;
  flex: 1 1 180px;
  flex-direction: column;
  gap: 4px;
}

.SettingRemoteCompanion-DeviceTitle {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.SettingRemoteCompanion-DeviceName {
  color: var(--shell-text-primary);
  font-size: 13.5px;
  font-weight: 500;
}

.SettingRemoteCompanion-DeviceMeta {
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
}

.SettingRemoteCompanion-DeviceActions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
}
</style>
