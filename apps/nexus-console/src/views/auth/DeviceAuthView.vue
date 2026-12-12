<script setup lang="ts">
import { TxSpinner } from '@talex-touch/tuffex/spinner'
import { hasNavigator, hasWindow } from '@talex-touch/utils/env'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { API_ROUTES, consoleApi } from '@/api/endpoints'
import { resolveErrorMessage } from '@/api/http'
import type { DeviceAuthInfoResponse } from '@/api/types'
import { useAuthShellState } from '@/composables/useAuthShellState'

type DeviceAuthState = 'manual' | 'loading' | 'ready' | 'approved' | 'expired' | 'cancelled' | 'error'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const shellState = useAuthShellState()

function pickFirstQueryValue(value: unknown): string {
  if (typeof value === 'string')
    return value.trim()
  if (Array.isArray(value) && typeof value[0] === 'string')
    return value[0].trim()
  return ''
}

function resolveInitialCode(): string {
  const direct = pickFirstQueryValue(route.query.code)
  if (direct)
    return direct
  const deviceCode = pickFirstQueryValue(route.query.device_code)
  if (deviceCode)
    return deviceCode
  return pickFirstQueryValue(route.query.user_code)
}

const codeInput = ref(resolveInitialCode())
const activeCode = ref(codeInput.value)
const state = ref<DeviceAuthState>(codeInput.value ? 'loading' : 'manual')
const info = ref<DeviceAuthInfoResponse | null>(null)
const grantType = ref<'short' | 'long'>('short')
const errorMessage = ref('')
const autoCloseRequested = ref(false)
const reauthRedirecting = ref(false)

let presenceHeartbeatTimer: ReturnType<typeof setInterval> | null = null
let closeTabTimer: ReturnType<typeof setTimeout> | null = null

const reauthReady = computed(() => pickFirstQueryValue(route.query.reauth) === '1')
const authParamLong = computed(() => pickFirstQueryValue(route.query.auth) === 'long')

// Backend allows long-term grant within 10 minutes of a fresh sign-in. Offer one reauth round-trip
// when expired so a stale return falls back cleanly to short grant instead of looping.
const longTermNeedsReauth = computed(() =>
  info.value?.longTermReason === 'session_window' && !reauthReady.value,
)
const longTermOptionEnabled = computed(() =>
  Boolean(info.value?.longTermAllowed || longTermNeedsReauth.value),
)
const reauthRequired = computed(() =>
  grantType.value === 'long' && longTermNeedsReauth.value,
)

const ipMismatchWarningText = computed(() => {
  if (info.value?.requestIp && info.value?.currentIp) {
    return t('auth.deviceAuthIpMismatchWarningWithIp', {
      requestIp: info.value.requestIp,
      currentIp: info.value.currentIp,
    })
  }
  return t('auth.deviceAuthIpMismatchWarning')
})

const longTermReasonText = computed(() => {
  const reason = info.value?.longTermReason
  if (reason === 'session_window')
    return t('auth.deviceAuthLongSessionWindow')
  if (reason === 'device')
    return t('auth.deviceAuthLongDeviceBlocked')
  if (reason === 'location')
    return t('auth.deviceAuthLongLocationBlocked')
  return t('auth.deviceAuthLongBlocked')
})

function buildReauthRedirectUrl(): string {
  const params = new URLSearchParams()
  params.set('code', activeCode.value)
  params.set('auth', 'long')
  params.set('reauth', '1')
  return `/device-auth?${params.toString()}`
}

function stopPresenceHeartbeat() {
  if (presenceHeartbeatTimer !== null) {
    clearInterval(presenceHeartbeatTimer)
    presenceHeartbeatTimer = null
  }
}

async function reportPresence(nextState: 'opened' | 'heartbeat' | 'closed', keepalive = false) {
  const code = activeCode.value.trim()
  if (!code)
    return
  const payload = { code, state: nextState }
  try {
    const beacon = keepalive && hasNavigator() ? navigator.sendBeacon : undefined
    if (typeof beacon === 'function') {
      const sent = beacon.call(
        navigator,
        API_ROUTES.deviceAuth.presence,
        new Blob([JSON.stringify(payload)], { type: 'application/json' }),
      )
      if (sent)
        return
    }
    await consoleApi.sendDeviceAuthPresence(payload)
  }
  catch {
    // Presence is advisory; never block device approval on it.
  }
}

function startPresenceHeartbeat() {
  stopPresenceHeartbeat()
  void reportPresence('opened')
  presenceHeartbeatTimer = setInterval(() => {
    if (state.value === 'ready')
      void reportPresence('heartbeat')
  }, 10000)
}

function requestCloseTab() {
  if (autoCloseRequested.value)
    return
  autoCloseRequested.value = true
  stopPresenceHeartbeat()
  void reportPresence('closed', true)
  if (!hasWindow())
    return
  closeTabTimer = setTimeout(() => {
    try {
      window.open('', '_self')
      window.close()
    }
    catch {
      window.close()
    }
  }, 400)
}

function handlePageHide() {
  if (reauthRedirecting.value)
    return
  stopPresenceHeartbeat()
  void reportPresence('closed', true)
}

async function requestReauth() {
  reauthRedirecting.value = true
  stopPresenceHeartbeat()
  void reportPresence('heartbeat')
  await router.push({
    path: '/sign-in',
    query: {
      reason: 'reauth',
      force_reauth: '1',
      redirect_url: buildReauthRedirectUrl(),
    },
  })
}

async function loadInfo(targetCode: string) {
  const trimmed = targetCode.trim()
  if (!trimmed) {
    state.value = 'manual'
    return
  }

  activeCode.value = trimmed
  state.value = 'loading'
  errorMessage.value = ''
  startPresenceHeartbeat()

  try {
    const res = await consoleApi.getDeviceAuthInfo(trimmed)
    info.value = res

    if (res.status === 'expired') {
      state.value = 'expired'
      requestCloseTab()
      return
    }
    if (res.status === 'cancelled') {
      state.value = 'cancelled'
      requestCloseTab()
      return
    }
    if (res.status === 'approved') {
      state.value = 'approved'
      requestCloseTab()
      return
    }
    if (res.status === 'rejected') {
      stopPresenceHeartbeat()
      state.value = 'error'
      errorMessage.value = res.rejectReason === 'ip_mismatch'
        ? t('auth.deviceAuthIpMismatch')
        : (res.rejectMessage || t('auth.authFailed'))
      return
    }
    if (res.ipMismatch) {
      stopPresenceHeartbeat()
      state.value = 'error'
      errorMessage.value = t('auth.deviceAuthIpMismatch')
      return
    }

    const wantsLong = authParamLong.value || res.grantType === 'long'
    const canPickLong = Boolean(res.longTermAllowed || (res.longTermReason === 'session_window' && !reauthReady.value))
    grantType.value = wantsLong && canPickLong ? 'long' : 'short'
    state.value = 'ready'
  }
  catch (cause) {
    stopPresenceHeartbeat()
    info.value = null
    state.value = 'error'
    errorMessage.value = resolveErrorMessage(cause, t('common.unknownError'))
  }
}

async function handleManualLookup() {
  const trimmed = codeInput.value.trim()
  if (!trimmed)
    return
  await loadInfo(trimmed)
}

async function approve() {
  if (state.value !== 'ready' || !activeCode.value)
    return
  if (reauthRequired.value) {
    await requestReauth()
    return
  }
  state.value = 'loading'
  errorMessage.value = ''
  try {
    await consoleApi.approveDeviceAuth({
      code: activeCode.value,
      grantType: grantType.value,
    })
    state.value = 'approved'
    requestCloseTab()
  }
  catch (cause) {
    stopPresenceHeartbeat()
    state.value = 'error'
    errorMessage.value = resolveErrorMessage(cause, t('common.unknownError'))
  }
}

async function cancelRequest() {
  if (state.value !== 'ready' || !activeCode.value)
    return
  state.value = 'loading'
  errorMessage.value = ''
  try {
    await consoleApi.cancelDeviceAuth({ code: activeCode.value })
    state.value = 'cancelled'
    requestCloseTab()
  }
  catch (cause) {
    stopPresenceHeartbeat()
    state.value = 'error'
    errorMessage.value = resolveErrorMessage(cause, t('common.unknownError'))
  }
}

function goDashboard() {
  void router.push('/dashboard')
}

function resetToManual() {
  stopPresenceHeartbeat()
  info.value = null
  errorMessage.value = ''
  state.value = 'manual'
}

watch(state, (value) => {
  shellState.setAuthShellState({ loading: value === 'loading' })
}, { immediate: true })

onMounted(() => {
  shellState.setAuthShellState({
    showAgreement: false,
    onBack: goDashboard,
  })
  if (hasWindow()) {
    window.addEventListener('pagehide', handlePageHide)
    window.addEventListener('beforeunload', handlePageHide)
  }
  if (activeCode.value)
    void loadInfo(activeCode.value)
})

onBeforeUnmount(() => {
  if (closeTabTimer !== null) {
    clearTimeout(closeTabTimer)
    closeTabTimer = null
  }
  if (hasWindow()) {
    window.removeEventListener('pagehide', handlePageHide)
    window.removeEventListener('beforeunload', handlePageHide)
  }
  stopPresenceHeartbeat()
  if (!reauthRedirecting.value && state.value === 'ready')
    void reportPresence('closed', true)
  shellState.resetAuthShellState()
})
</script>

<template>
  <div class="DeviceAuthShell">
    <!-- Loading -->
    <div v-if="state === 'loading'" class="DeviceAuthShell-State">
      <TxSpinner :size="30" />
      <p class="DeviceAuthShell-Heading">
        {{ t('auth.oauthVerifying') }}
      </p>
    </div>

    <!-- Manual code entry when opened without ?code= -->
    <form v-else-if="state === 'manual'" class="DeviceAuthShell-State" @submit.prevent="handleManualLookup">
      <span class="i-carbon-login DeviceAuthShell-Icon DeviceAuthShell-Icon--cyan" aria-hidden="true" />
      <h1 class="DeviceAuthShell-Title">
        {{ t('auth.deviceAuthTitle') }}
      </h1>
      <p class="DeviceAuthShell-Meta">
        {{ t('auth.deviceAuthSubtitle') }}
      </p>

      <div class="DeviceAuthShell-Form">
        <input
          id="device-auth-code"
          v-model="codeInput"
          type="text"
          autocomplete="off"
          :placeholder="t('auth.deviceCodePlaceholder')"
          class="DeviceAuthShell-Input"
        >
        <button
          type="submit"
          class="DeviceAuthShell-Btn DeviceAuthShell-Btn--primary"
          :disabled="!codeInput.trim()"
        >
          {{ t('auth.lookupDevice') }}
        </button>
      </div>
    </form>

    <!-- Expired -->
    <div v-else-if="state === 'expired'" class="DeviceAuthShell-State">
      <span class="i-carbon-warning-filled DeviceAuthShell-Icon DeviceAuthShell-Icon--amber" aria-hidden="true" />
      <p class="DeviceAuthShell-Heading">
        {{ t('auth.deviceExpired') }}
      </p>
      <button type="button" class="DeviceAuthShell-TextBtn" @click="goDashboard">
        {{ t('app.backToDashboard') }}
      </button>
    </div>

    <!-- Approved -->
    <div v-else-if="state === 'approved'" class="DeviceAuthShell-State">
      <span class="i-carbon-checkmark-filled DeviceAuthShell-Icon DeviceAuthShell-Icon--emerald" aria-hidden="true" />
      <p class="DeviceAuthShell-Heading">
        {{ t('auth.redirectSuccess') }}
      </p>
      <p class="DeviceAuthShell-Meta">
        {{ t('auth.deviceApproved') }}
      </p>
      <button type="button" class="DeviceAuthShell-TextBtn" @click="goDashboard">
        {{ t('app.backToDashboard') }}
      </button>
    </div>

    <!-- Cancelled -->
    <div v-else-if="state === 'cancelled'" class="DeviceAuthShell-State">
      <span class="i-carbon-close-filled DeviceAuthShell-Icon DeviceAuthShell-Icon--amber" aria-hidden="true" />
      <p class="DeviceAuthShell-Heading">
        {{ t('auth.deviceCancelled') }}
      </p>
      <button type="button" class="DeviceAuthShell-TextBtn" @click="goDashboard">
        {{ t('app.backToDashboard') }}
      </button>
    </div>

    <!-- Ready to approve / cancel -->
    <div v-else-if="state === 'ready' && info" class="DeviceAuthShell-State">
      <span class="i-carbon-login DeviceAuthShell-Icon DeviceAuthShell-Icon--cyan" aria-hidden="true" />
      <h1 class="DeviceAuthShell-Title">
        {{ t('auth.deviceAuthTitle') }}
      </h1>
      <p class="DeviceAuthShell-Meta">
        <span>{{ info.deviceName || t('auth.deviceUnknown') }}</span>
        <span v-if="info.devicePlatform"> · {{ info.devicePlatform }}</span>
      </p>
      <p class="DeviceAuthShell-Code">
        {{ activeCode }}
      </p>

      <div v-if="info.ipMismatchWarning" class="DeviceAuthShell-Warning" role="alert">
        <span class="i-carbon-warning-alt DeviceAuthShell-WarningIcon" aria-hidden="true" />
        <span>{{ ipMismatchWarningText }}</span>
      </div>

      <div class="DeviceAuthShell-ToggleGroup">
        <button
          type="button"
          class="DeviceAuthShell-Btn"
          :class="grantType === 'short' ? 'DeviceAuthShell-Btn--selected' : 'DeviceAuthShell-Btn--ghost'"
          @click="grantType = 'short'"
        >
          {{ t('auth.deviceAuthShort') }}
        </button>
        <button
          v-if="longTermOptionEnabled"
          type="button"
          class="DeviceAuthShell-Btn"
          :class="grantType === 'long' ? 'DeviceAuthShell-Btn--selected' : 'DeviceAuthShell-Btn--ghost'"
          @click="grantType = 'long'"
        >
          {{ t('auth.deviceAuthLong') }}
        </button>
      </div>

      <p v-if="longTermNeedsReauth" class="DeviceAuthShell-Hint">
        {{ longTermReasonText }}
      </p>
      <p v-else-if="!info.longTermAllowed && info.longTermReason" class="DeviceAuthShell-Hint DeviceAuthShell-Hint--warn">
        {{ longTermReasonText }}
      </p>

      <div class="DeviceAuthShell-Actions">
        <button
          type="button"
          class="DeviceAuthShell-Btn DeviceAuthShell-Btn--primary"
          @click="approve"
        >
          {{ reauthRequired ? t('auth.deviceAuthVerify') : t('common.confirm') }}
        </button>
        <button
          type="button"
          class="DeviceAuthShell-Btn DeviceAuthShell-Btn--ghost"
          @click="cancelRequest"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </div>

    <!-- Error -->
    <div v-else class="DeviceAuthShell-State">
      <span class="i-carbon-warning-filled DeviceAuthShell-Icon DeviceAuthShell-Icon--red" aria-hidden="true" />
      <p class="DeviceAuthShell-Heading">
        {{ t('auth.authFailed') }}
      </p>
      <p class="DeviceAuthShell-ErrorText">
        {{ errorMessage }}
      </p>
      <div class="DeviceAuthShell-ErrorActions">
        <button type="button" class="DeviceAuthShell-Btn DeviceAuthShell-Btn--ghost" @click="resetToManual">
          {{ t('auth.lookupDevice') }}
        </button>
        <button type="button" class="DeviceAuthShell-TextBtn" @click="goDashboard">
          {{ t('app.backToDashboard') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.DeviceAuthShell {
  width: 100%;
  max-width: 440px;
  margin-bottom: 4rem;
  text-align: center;
}

.DeviceAuthShell-State {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  width: 100%;
}

.DeviceAuthShell-Icon {
  font-size: 38px;
}

.DeviceAuthShell-Icon--cyan {
  color: #67e8f9;
}

.DeviceAuthShell-Icon--amber {
  color: #facc15;
}

.DeviceAuthShell-Icon--emerald {
  color: #34d399;
}

.DeviceAuthShell-Icon--red {
  color: #f87171;
}

.DeviceAuthShell-Title {
  margin: 0;
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: #fff;
}

.DeviceAuthShell-Heading {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.92);
}

.DeviceAuthShell-Meta {
  margin: 0;
  font-size: 14px;
  color: rgba(255, 255, 255, 0.65);
}

.DeviceAuthShell-Code {
  margin: 0;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  letter-spacing: 0.08em;
  color: rgba(255, 255, 255, 0.82);
}

.DeviceAuthShell-Warning {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid rgba(253, 224, 71, 0.25);
  background: rgba(250, 204, 21, 0.1);
  color: rgba(254, 249, 195, 0.95);
  text-align: left;
  font-size: 12px;
  line-height: 1.5;
}

.DeviceAuthShell-WarningIcon {
  margin-top: 2px;
  flex-shrink: 0;
  font-size: 16px;
  color: #fef08a;
}

.DeviceAuthShell-Form {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 4px;
}

.DeviceAuthShell-Input {
  width: 100%;
  height: 44px;
  padding: 0 14px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.05);
  color: #fff;
  font: inherit;
  font-size: 14px;
  text-align: center;
  letter-spacing: 0.06em;
  outline: none;
  transition: border-color 0.16s ease, background-color 0.16s ease;
}

.DeviceAuthShell-Input::placeholder {
  color: rgba(255, 255, 255, 0.42);
  letter-spacing: normal;
}

.DeviceAuthShell-Input:focus {
  border-color: rgba(167, 139, 250, 0.72);
  background: rgba(255, 255, 255, 0.08);
}

.DeviceAuthShell-ToggleGroup {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 4px;
}

.DeviceAuthShell-Actions {
  width: 100%;
  display: flex;
  gap: 12px;
  margin-top: 4px;
}

.DeviceAuthShell-ErrorActions {
  width: min(280px, 100%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
}

.DeviceAuthShell-Btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 0 18px;
  border-radius: 12px;
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease, opacity 0.16s ease;
}

.DeviceAuthShell-Btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.DeviceAuthShell-Btn:focus-visible {
  outline: 2px solid rgba(167, 139, 250, 0.8);
  outline-offset: 2px;
}

.DeviceAuthShell-Btn--primary {
  border: 1px solid rgba(255, 255, 255, 0.92);
  background: #fff;
  color: #09090b;
  font-weight: 600;
}

.DeviceAuthShell-Btn--primary:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.9);
}

.DeviceAuthShell-Btn--selected {
  border: 1px solid rgba(167, 139, 250, 0.72);
  background: rgba(139, 92, 246, 0.22);
  color: #fff;
  font-weight: 600;
}

.DeviceAuthShell-Btn--ghost {
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: rgba(255, 255, 255, 0.9);
}

.DeviceAuthShell-Btn--ghost:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.24);
  background: rgba(255, 255, 255, 0.1);
}

.DeviceAuthShell-Hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: rgba(255, 255, 255, 0.6);
}

.DeviceAuthShell-Hint--warn {
  color: rgba(254, 240, 138, 0.9);
}

.DeviceAuthShell-ErrorText {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: rgba(252, 165, 165, 0.92);
}

.DeviceAuthShell-TextBtn {
  border: 0;
  background: transparent;
  color: rgba(255, 255, 255, 0.68);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  padding: 6px 12px;
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 0.16s ease, color 0.16s ease;
}

.DeviceAuthShell-TextBtn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}
</style>
