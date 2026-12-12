<script setup lang="ts">
import { TxSpinner } from '@talex-touch/tuffex/spinner'
import { hasNavigator, hasWindow } from '@talex-touch/utils/env'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { API_ROUTES, consoleApi } from '@/api/endpoints'
import { resolveErrorMessage } from '@/api/http'
import AuthStepCarousel from '@/components/auth/AuthStepCarousel.vue'
import LinuxdoIcon from '@/components/auth/LinuxdoIcon.vue'
import TuffBrandLogo from '@/components/auth/TuffBrandLogo.vue'
import { useAuthShellState } from '@/composables/useAuthShellState'
import { useSession } from '@/composables/useSession'
import { resolveSafeRedirectUrl } from '@/utils/redirect'
import {
  base64UrlToUint8Array,
  isWebAuthnSupported,
  serializeAssertionCredential,
} from '@/utils/webauthn'

type AuthStep = 'email' | 'passkey' | 'oauth' | 'success' | 'bind-email'
type LoginMethod = 'passkey' | 'magic' | 'github' | 'linuxdo'
type OauthProvider = 'github' | 'linuxdo'

const LAST_LOGIN_METHOD_KEY = 'tuff_last_login_method'
const OAUTH_ATTEMPT_KEY = 'tuff_oauth_attempt_provider'
const VALID_METHODS: LoginMethod[] = ['passkey', 'magic', 'github', 'linuxdo']

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const session = useSession()
const shellState = useAuthShellState()

const step = ref<AuthStep>('email')
const email = ref('')
const bindEmail = ref('')
const lastLoginMethod = ref<LoginMethod | null>(null)
const supportsPasskey = ref(false)

const emailCheckLoading = ref(false)
const emailError = ref<string | null>(null)

const passkeyLoading = ref(false)
const passkeyPhase = ref<'idle' | 'prepare' | 'prompt' | 'verifying' | 'error'>('idle')
const passkeyError = ref('')

const oauthProvider = ref<OauthProvider | null>(null)
const oauthPhase = ref<'idle' | 'redirect' | 'verifying' | 'error'>('idle')
const oauthError = ref('')

const bindLoading = ref(false)
const bindError = ref<string | null>(null)

let passkeyTimer: ReturnType<typeof setTimeout> | null = null
let successTimer: ReturnType<typeof setTimeout> | null = null

function pickFirstQueryValue(value: unknown): string {
  if (typeof value === 'string')
    return value.trim()
  if (Array.isArray(value) && typeof value[0] === 'string')
    return value[0].trim()
  return ''
}

const isReauth = computed(() =>
  pickFirstQueryValue(route.query.force_reauth) === '1'
  || pickFirstQueryValue(route.query.reason) === 'reauth',
)

const redirectTarget = computed(() =>
  resolveSafeRedirectUrl(route.query.redirect_url ?? route.query.callbackUrl, '/dashboard'),
)

const lastMethodBadge = computed<'linuxdo' | 'github' | 'passkey' | 'email' | null>(() => {
  if (lastLoginMethod.value === 'magic')
    return 'email'
  return lastLoginMethod.value
})

const authLoading = computed(() =>
  emailCheckLoading.value
  || passkeyLoading.value
  || bindLoading.value
  || (step.value === 'oauth' && (oauthPhase.value === 'redirect' || oauthPhase.value === 'verifying'))
  || step.value === 'success',
)

const oauthProviderLabel = computed(() => {
  if (oauthProvider.value === 'github')
    return t('auth.oauthGithub')
  if (oauthProvider.value === 'linuxdo')
    return t('auth.oauthLinuxdo')
  return t('auth.oauthProvider')
})

const stepTitle = computed(() => {
  if (step.value === 'passkey')
    return t('auth.passkeyTitle')
  if (step.value === 'oauth')
    return t('auth.oauthTitle', { provider: oauthProviderLabel.value })
  if (step.value === 'bind-email')
    return t('auth.bindEmailTitle')
  if (step.value === 'success')
    return t('auth.signInSuccess')
  if (isReauth.value)
    return t('auth.reauthTitle')
  return t('auth.brandTitle')
})

const stepSubtitle = computed(() => {
  if (step.value === 'passkey')
    return t('auth.passkeySubtitle')
  if (step.value === 'oauth') {
    if (oauthPhase.value === 'error')
      return t('auth.oauthErrorSubtitle')
    if (oauthPhase.value === 'verifying')
      return t('auth.oauthVerifyingSubtitle')
    return t('auth.oauthRedirectSubtitle', { provider: oauthProviderLabel.value })
  }
  if (step.value === 'bind-email')
    return t('auth.bindEmailSubtitle')
  if (step.value === 'success')
    return t('auth.signInSuccessSubtitle')
  if (isReauth.value)
    return t('auth.reauthSubtitle')
  return t('auth.loginStepSubtitle')
})

const passkeyMessage = computed(() => {
  if (passkeyPhase.value === 'prepare')
    return t('auth.passkeyPreparing')
  if (passkeyPhase.value === 'prompt')
    return t('auth.passkeyPrompt')
  if (passkeyPhase.value === 'error')
    return passkeyError.value || t('auth.passkeyError')
  return ''
})

function clearTimers() {
  if (passkeyTimer !== null) {
    clearTimeout(passkeyTimer)
    passkeyTimer = null
  }
  if (successTimer !== null) {
    clearTimeout(successTimer)
    successTimer = null
  }
}

function readStoredLoginMethod(): LoginMethod | null {
  if (!hasWindow())
    return null
  try {
    const stored = window.localStorage.getItem(LAST_LOGIN_METHOD_KEY) as LoginMethod | null
    return stored && VALID_METHODS.includes(stored) ? stored : null
  }
  catch {
    return null
  }
}

function recordLoginMethod(method: LoginMethod) {
  lastLoginMethod.value = method
  if (!hasWindow())
    return
  try {
    window.localStorage.setItem(LAST_LOGIN_METHOD_KEY, method)
  }
  catch {
    // Ignore private-mode storage restrictions.
  }
}

function readAttemptedOauthProvider(): OauthProvider | null {
  const fromQuery = pickFirstQueryValue(route.query.provider).toLowerCase()
  if (fromQuery === 'github' || fromQuery === 'linuxdo')
    return fromQuery
  if (!hasWindow())
    return null
  try {
    const stored = window.sessionStorage.getItem(OAUTH_ATTEMPT_KEY)
    return stored === 'github' || stored === 'linuxdo' ? stored : null
  }
  catch {
    return null
  }
}

function writeAttemptedOauthProvider(provider: OauthProvider | null) {
  if (!hasWindow())
    return
  try {
    if (provider)
      window.sessionStorage.setItem(OAUTH_ATTEMPT_KEY, provider)
    else
      window.sessionStorage.removeItem(OAUTH_ATTEMPT_KEY)
  }
  catch {
    // Ignore storage restrictions.
  }
}

function resolveRouteOauthError(rawError: string, rawDescription: string): string {
  const normalized = rawError.toLowerCase()
  if (normalized.includes('accessdenied') || normalized.includes('access_denied'))
    return t('auth.oauthCancelled')
  if (normalized.includes('oauthaccountnotlinked'))
    return t('auth.oauthAccountNotLinked')
  if (
    normalized.includes('oauthsignin')
    || normalized.includes('oauthcallback')
    || normalized.includes('oauthstatemismatch')
    || normalized.includes('oauthprofileerror')
    || normalized.includes('oauthnotconfigured')
  ) {
    return t('auth.oauthProviderError')
  }
  if (rawDescription)
    return rawDescription
  return t('auth.oauthError')
}

function resetToEmailStep() {
  clearTimers()
  passkeyLoading.value = false
  passkeyPhase.value = 'idle'
  passkeyError.value = ''
  oauthPhase.value = 'idle'
  oauthError.value = ''
  oauthProvider.value = null
  bindError.value = null
  writeAttemptedOauthProvider(null)
  step.value = 'email'
}

function handleBackAction() {
  if (step.value !== 'email' && step.value !== 'success') {
    resetToEmailStep()
    return
  }
  if (hasWindow() && window.history.length > 1) {
    router.back()
    return
  }
  if (hasWindow())
    window.location.assign('https://tuff.tagzxia.com/')
}

function startOAuth(provider: OauthProvider) {
  if (!hasWindow())
    return
  emailError.value = null
  oauthProvider.value = provider
  oauthError.value = ''
  oauthPhase.value = 'redirect'
  step.value = 'oauth'
  recordLoginMethod(provider)
  writeAttemptedOauthProvider(provider)
  const endpoint = provider === 'github' ? API_ROUTES.auth.oauthGitHub : API_ROUTES.auth.oauthLinuxDo
  const url = `${endpoint}?callbackUrl=${encodeURIComponent(redirectTarget.value)}`
  window.location.assign(url)
}

function handleOauthRetry() {
  if (oauthProvider.value) {
    startOAuth(oauthProvider.value)
    return
  }
  resetToEmailStep()
}

async function handleEmailNext() {
  const trimmed = email.value.trim().toLowerCase()
  if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    emailError.value = t('auth.invalidEmail')
    return
  }
  emailCheckLoading.value = true
  emailError.value = null
  try {
    await consoleApi.requestEmailSignIn({
      email: trimmed,
      callbackUrl: redirectTarget.value,
    })
    recordLoginMethod('magic')
    await router.push({
      path: '/verify-waiting',
      query: { email: trimmed, redirect_url: redirectTarget.value },
    })
  }
  catch (cause) {
    emailError.value = resolveErrorMessage(cause, t('common.unknownError'))
  }
  finally {
    emailCheckLoading.value = false
  }
}

function classifyPasskeyPromptError(cause: unknown): 'cancelled' | 'unavailable' | null {
  if (!cause || typeof cause !== 'object')
    return null
  const name = 'name' in cause ? (cause as { name?: unknown }).name : undefined
  if (name === 'AbortError')
    return 'cancelled'
  if (name === 'NotAllowedError')
    return 'unavailable'
  return null
}

async function handlePasskeySignIn() {
  if (!supportsPasskey.value || !hasNavigator()) {
    emailError.value = t('auth.passkeyUnsupported')
    return
  }
  clearTimers()
  emailError.value = null
  passkeyLoading.value = true
  passkeyError.value = ''
  passkeyPhase.value = 'prepare'
  step.value = 'passkey'

  try {
    const rawOptions = await consoleApi.getPasskeyOptions(email.value.trim() || undefined)
    const allowList = Array.isArray(rawOptions.allowCredentials)
      ? rawOptions.allowCredentials.map((item: Record<string, unknown>) => ({
          id: base64UrlToUint8Array(String(item.id)),
          type: 'public-key' as const,
          transports: Array.isArray(item.transports) ? item.transports as AuthenticatorTransport[] : undefined,
        }))
      : undefined

    passkeyTimer = setTimeout(() => {
      if (passkeyPhase.value === 'prepare')
        passkeyPhase.value = 'prompt'
    }, 180)

    const credential = await navigator.credentials.get({
      publicKey: {
        challenge: base64UrlToUint8Array(String(rawOptions.challenge ?? '')),
        rpId: typeof rawOptions.rpId === 'string' ? rawOptions.rpId : undefined,
        timeout: typeof rawOptions.timeout === 'number' ? rawOptions.timeout : 60000,
        userVerification: (rawOptions.userVerification as UserVerificationRequirement) || 'preferred',
        ...(allowList ? { allowCredentials: allowList } : {}),
      },
    }) as PublicKeyCredential | null

    clearTimers()
    if (!credential)
      throw new Error(t('auth.passkeyUnavailable'))

    passkeyPhase.value = 'verifying'
    const verified = await consoleApi.verifyPasskey(serializeAssertionCredential(credential))
    await consoleApi.signInWithLoginToken({
      loginToken: verified.token,
      callbackUrl: redirectTarget.value,
    })
    recordLoginMethod('passkey')
    const me = await session.refresh()

    if (!isReauth.value && me?.emailState === 'missing') {
      step.value = 'bind-email'
      return
    }

    step.value = 'success'
    successTimer = setTimeout(() => {
      void router.replace(redirectTarget.value)
    }, 280)
  }
  catch (cause) {
    clearTimers()
    const classified = classifyPasskeyPromptError(cause)
    if (classified === 'cancelled')
      passkeyError.value = t('auth.passkeyCancelled')
    else if (classified === 'unavailable')
      passkeyError.value = t('auth.passkeyUnavailable')
    else
      passkeyError.value = resolveErrorMessage(cause, t('auth.passkeyError'))
    passkeyPhase.value = 'error'
  }
  finally {
    passkeyLoading.value = false
  }
}

async function handleBindEmail() {
  const trimmed = bindEmail.value.trim().toLowerCase()
  if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    bindError.value = t('auth.invalidEmail')
    return
  }
  bindLoading.value = true
  bindError.value = null
  try {
    await consoleApi.bindEmail({ email: trimmed })
    await session.refresh()
    await router.push({
      path: '/verify-waiting',
      query: { email: trimmed, redirect_url: redirectTarget.value },
    })
  }
  catch (cause) {
    bindError.value = resolveErrorMessage(cause, t('common.unknownError'))
  }
  finally {
    bindLoading.value = false
  }
}

async function handleSkipBind() {
  bindLoading.value = true
  bindError.value = null
  try {
    await consoleApi.bindEmail({ skip: true })
    await session.refresh()
    await router.replace(redirectTarget.value)
  }
  catch (cause) {
    bindError.value = resolveErrorMessage(cause, t('common.unknownError'))
  }
  finally {
    bindLoading.value = false
  }
}

watch(authLoading, (value) => {
  shellState.setAuthShellState({ loading: value })
}, { immediate: true })

onMounted(() => {
  supportsPasskey.value = isWebAuthnSupported()
  lastLoginMethod.value = readStoredLoginMethod()
  shellState.setAuthShellState({
    showAgreement: true,
    onBack: handleBackAction,
  })

  const rawError = pickFirstQueryValue(route.query.error)
  const rawDescription = pickFirstQueryValue(route.query.error_description)
  if (rawError || rawDescription) {
    const provider = readAttemptedOauthProvider()
    if (provider || rawError.toLowerCase().includes('oauth') || rawError.toLowerCase().includes('accessdenied')) {
      oauthProvider.value = provider
      oauthError.value = resolveRouteOauthError(rawError, rawDescription)
      oauthPhase.value = 'error'
      step.value = 'oauth'
    }
    else {
      emailError.value = rawDescription || rawError
    }
  }
  else {
    writeAttemptedOauthProvider(null)
  }
})

onBeforeUnmount(() => {
  clearTimers()
  shellState.resetAuthShellState()
})
</script>

<template>
  <div class="auth-shell" :class="{ 'is-loading': authLoading }">
    <div class="auth-header">
      <div class="auth-logo">
        <TuffBrandLogo :size="48" />
      </div>
      <div class="auth-heading">
        <AuthStepCarousel
          class="auth-carousel auth-carousel--header"
          :active-key="`${step}-${oauthPhase}-${isReauth}`"
          :duration="200"
          :distance="20"
        >
          <div class="auth-heading__content">
            <h1 class="auth-title">
              {{ stepTitle }}
            </h1>
            <p v-if="stepSubtitle" class="auth-subtitle">
              {{ stepSubtitle }}
            </p>
          </div>
        </AuthStepCarousel>
      </div>
    </div>

    <AuthStepCarousel
      class="auth-carousel"
      :active-key="step"
      :duration="260"
      :distance="36"
    >
      <div class="auth-step-shell">
        <div class="auth-form">
          <!-- Step 1: Primary sign-in methods -->
          <div v-if="step === 'email'" class="auth-step">
            <div v-if="emailError" class="auth-inline-error" role="alert">
              <span class="i-carbon-warning-alt auth-inline-error__icon" aria-hidden="true" />
              <span class="auth-inline-error__text">{{ emailError }}</span>
              <button
                type="button"
                class="auth-inline-error__close"
                :aria-label="t('common.close')"
                @click="emailError = null"
              >
                <span class="i-carbon-close" aria-hidden="true" />
              </button>
            </div>

            <div class="auth-method auth-method--full">
              <button
                type="button"
                class="auth-button auth-button--ghost"
                :disabled="emailCheckLoading"
                :aria-label="t('auth.oauthLinuxdo')"
                @click="startOAuth('linuxdo')"
              >
                <LinuxdoIcon :size="18" />
                <span>{{ t('auth.oauthLinuxdo') }}</span>
              </button>
              <span v-if="lastMethodBadge === 'linuxdo'" class="auth-last-badge">
                {{ t('auth.lastUsed') }}
              </span>
            </div>

            <div class="auth-method auth-method--full">
              <button
                type="button"
                class="auth-button auth-button--ghost"
                :disabled="emailCheckLoading"
                :aria-label="t('auth.oauthGithub')"
                @click="startOAuth('github')"
              >
                <span class="i-carbon-logo-github auth-icon-md" aria-hidden="true" />
                <span>{{ t('auth.oauthGithub') }}</span>
              </button>
              <span v-if="lastMethodBadge === 'github'" class="auth-last-badge">
                {{ t('auth.lastUsed') }}
              </span>
            </div>

            <div class="auth-method auth-method--full">
              <button
                type="button"
                class="auth-button auth-button--ghost"
                :disabled="!supportsPasskey || passkeyLoading || emailCheckLoading"
                :aria-busy="passkeyLoading"
                @click="handlePasskeySignIn"
              >
                <span v-if="passkeyLoading" class="auth-button__spinner" aria-hidden="true" />
                <span v-else class="i-carbon-fingerprint-recognition auth-icon-md" aria-hidden="true" />
                <span>{{ t('auth.passkeyLogin') }}</span>
              </button>
              <span v-if="lastMethodBadge === 'passkey'" class="auth-last-badge">
                {{ t('auth.lastUsed') }}
              </span>
            </div>

            <div class="auth-divider">
              <span class="auth-divider__line" />
              <span>{{ t('auth.orShort') }}</span>
              <span class="auth-divider__line" />
            </div>

            <form class="auth-email-form" @submit.prevent="handleEmailNext">
              <input
                id="signin-email"
                v-model="email"
                type="email"
                autocomplete="email"
                :placeholder="t('auth.email')"
                :disabled="emailCheckLoading"
                class="auth-input"
              >

              <div class="auth-method auth-method--full">
                <button
                  type="submit"
                  class="auth-button auth-button--primary"
                  :disabled="emailCheckLoading"
                  :aria-busy="emailCheckLoading"
                >
                  <span v-if="emailCheckLoading" class="auth-button__spinner auth-button__spinner--dark" aria-hidden="true" />
                  <span>{{ t('auth.continueWithEmail') }}</span>
                </button>
                <span v-if="lastMethodBadge === 'email'" class="auth-last-badge auth-last-badge--on-light">
                  {{ t('auth.lastUsed') }}
                </span>
              </div>
            </form>
          </div>

          <!-- Step 2: Passkey challenge flow -->
          <div v-else-if="step === 'passkey'" class="auth-step auth-status-step">
            <div class="auth-status-hero">
              <div class="auth-status-visual">
                <div
                  class="auth-status-tile"
                  :class="{
                    'is-hidden': passkeyPhase === 'verifying',
                    'is-blur': passkeyPhase === 'prepare',
                  }"
                >
                  <span class="i-carbon-fingerprint-recognition auth-icon-lg" aria-hidden="true" />
                </div>
                <div
                  class="auth-status-spinner"
                  :class="{ 'is-visible': passkeyPhase === 'verifying' }"
                >
                  <TxSpinner :size="26" />
                </div>
              </div>

              <p
                class="auth-status-text"
                :class="{
                  'is-hidden': passkeyPhase === 'verifying',
                  'is-error': passkeyPhase === 'error',
                }"
              >
                {{ passkeyMessage }}
              </p>
            </div>

            <div class="auth-status-actions" :class="{ 'is-visible': passkeyPhase === 'error' }">
              <button
                type="button"
                class="auth-button auth-button--primary"
                @click="handlePasskeySignIn"
              >
                {{ t('auth.passkeyRetry') }}
              </button>
              <button
                type="button"
                class="auth-text-button"
                @click="resetToEmailStep"
              >
                {{ t('auth.backToMethods') }}
              </button>
            </div>
          </div>

          <!-- Step 3: OAuth redirect / error -->
          <div v-else-if="step === 'oauth'" class="auth-step auth-status-step">
            <div class="auth-status-hero">
              <div class="auth-status-visual">
                <div class="auth-status-tile" :class="{ 'is-hidden': oauthPhase !== 'error' }">
                  <span v-if="oauthProvider === 'github'" class="i-carbon-logo-github auth-icon-lg" aria-hidden="true" />
                  <LinuxdoIcon v-else-if="oauthProvider === 'linuxdo'" :size="22" />
                  <span v-else class="i-carbon-user auth-icon-lg" aria-hidden="true" />
                </div>
                <div class="auth-status-spinner" :class="{ 'is-visible': oauthPhase !== 'error' }">
                  <TxSpinner :size="26" />
                </div>
              </div>

              <p v-if="oauthPhase === 'error'" class="auth-status-text is-error">
                {{ oauthError || t('auth.oauthError') }}
              </p>
            </div>

            <div v-if="oauthPhase === 'error'" class="auth-status-actions is-visible">
              <button
                type="button"
                class="auth-button auth-button--primary"
                @click="handleOauthRetry"
              >
                {{ t('auth.oauthRetry') }}
              </button>
              <button
                type="button"
                class="auth-text-button"
                @click="resetToEmailStep"
              >
                {{ t('auth.backToMethods') }}
              </button>
            </div>
          </div>

          <!-- Step 4: Sign-in success transition -->
          <div v-else-if="step === 'success'" class="auth-step auth-success-step">
            <TxSpinner :size="26" />
          </div>

          <!-- Step 5: Optional bind-email prompt -->
          <form v-else class="auth-step" @submit.prevent="handleBindEmail">
            <div v-if="bindError" class="auth-inline-error" role="alert">
              <span class="i-carbon-warning-alt auth-inline-error__icon" aria-hidden="true" />
              <span class="auth-inline-error__text">{{ bindError }}</span>
            </div>

            <input
              id="signin-bind-email"
              v-model="bindEmail"
              type="email"
              autocomplete="email"
              :placeholder="t('auth.email')"
              :disabled="bindLoading"
              class="auth-input"
            >
            <button
              type="submit"
              class="auth-button auth-button--primary"
              :disabled="bindLoading"
              :aria-busy="bindLoading"
            >
              <span v-if="bindLoading" class="auth-button__spinner auth-button__spinner--dark" aria-hidden="true" />
              <span>{{ t('auth.bindEmailConfirm') }}</span>
            </button>
            <button
              type="button"
              class="auth-button auth-button--ghost"
              :disabled="bindLoading"
              @click="handleSkipBind"
            >
              {{ t('auth.bindEmailSkip') }}
            </button>
          </form>
        </div>
      </div>
    </AuthStepCarousel>
  </div>
</template>

<style scoped>
.auth-shell {
  width: 100%;
  max-width: 460px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  text-align: center;
  margin-bottom: 4rem;
  align-self: flex-start;
  margin-top: max(0px, calc(50vh - 370px));
}

.auth-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  text-align: center;
}

.auth-logo {
  display: flex;
  align-items: center;
  justify-content: center;
}

.auth-heading {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.auth-heading__content {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.auth-title {
  margin: 0;
  font-size: 30px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: -0.02em;
  color: #fff;
}

.auth-subtitle {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: rgba(255, 255, 255, 0.6);
}

.auth-carousel {
  width: 100%;
}

.auth-step-shell {
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  position: relative;
}

.auth-form {
  margin-top: 4px;
  text-align: left;
}

.auth-step {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.auth-email-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.auth-inline-error {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(248, 113, 113, 0.32);
  background: rgba(248, 113, 113, 0.12);
  color: rgba(254, 226, 226, 0.95);
  font-size: 13px;
  line-height: 1.45;
}

.auth-inline-error__icon {
  margin-top: 2px;
  flex-shrink: 0;
  font-size: 16px;
  color: #fca5a5;
}

.auth-inline-error__text {
  flex: 1;
  min-width: 0;
}

.auth-inline-error__close {
  border: 0;
  padding: 2px;
  background: transparent;
  color: rgba(254, 226, 226, 0.72);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
}

.auth-inline-error__close:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
}

.auth-method {
  position: relative;
  display: flex;
  align-items: center;
}

.auth-method--full {
  width: 100%;
}

.auth-icon-md {
  font-size: 17px;
}

.auth-icon-lg {
  font-size: 24px;
}

.auth-button {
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
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease,
    opacity 0.16s ease,
    transform 0.12s ease;
}

.auth-button:active:not(:disabled) {
  transform: scale(0.99);
}

.auth-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.auth-button:focus-visible {
  outline: 2px solid rgba(167, 139, 250, 0.8);
  outline-offset: 2px;
}

.auth-button--ghost {
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: rgba(255, 255, 255, 0.92);
}

.auth-button--ghost:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.24);
  background: rgba(255, 255, 255, 0.1);
}

.auth-button--primary {
  border: 1px solid rgba(255, 255, 255, 0.92);
  background: #fff;
  color: #09090b;
  font-weight: 600;
}

.auth-button--primary:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.9);
}

.auth-text-button {
  align-self: center;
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

.auth-text-button:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.auth-divider {
  display: flex;
  align-items: center;
  gap: 16px;
  margin: 2px 0;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.32em;
  color: rgba(255, 255, 255, 0.32);
}

.auth-divider__line {
  height: 1px;
  flex: 1;
  background: rgba(255, 255, 255, 0.1);
}

.auth-input {
  width: 100%;
  height: 44px;
  padding: 0 14px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.05);
  color: #fff;
  font: inherit;
  font-size: 14px;
  outline: none;
  transition: border-color 0.16s ease, background-color 0.16s ease;
}

.auth-input::placeholder {
  color: rgba(255, 255, 255, 0.42);
}

.auth-input:focus {
  border-color: rgba(167, 139, 250, 0.72);
  background: rgba(255, 255, 255, 0.08);
}

.auth-input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.auth-button__spinner {
  width: 15px;
  height: 15px;
  border: 2px solid rgba(255, 255, 255, 0.28);
  border-top-color: #fff;
  border-radius: 999px;
  animation: auth-btn-spin 0.75s linear infinite;
}

.auth-button__spinner--dark {
  border-color: rgba(9, 9, 11, 0.25);
  border-top-color: #09090b;
}

@keyframes auth-btn-spin {
  to {
    transform: rotate(360deg);
  }
}

.auth-last-badge {
  position: absolute;
  top: 50%;
  right: 10px;
  transform: translateY(-50%);
  z-index: 2;
  display: inline-flex;
  align-items: center;
  border: 1px solid rgba(167, 139, 250, 0.45);
  border-radius: 999px;
  background: rgba(167, 139, 250, 0.2);
  color: rgba(229, 220, 255, 0.95);
  font-size: 10px;
  font-weight: 500;
  line-height: 1.2;
  padding: 3px 7px;
  letter-spacing: 0.02em;
  pointer-events: none;
}

.auth-last-badge--on-light {
  border-color: rgba(109, 40, 217, 0.24);
  background: rgba(109, 40, 217, 0.12);
  color: #5b21b6;
}

.auth-status-step {
  text-align: center;
  min-height: 184px;
  align-items: center;
  justify-content: space-between;
  padding-top: 8px;
}

.auth-status-hero {
  display: flex;
  flex-direction: column;
  gap: 14px;
  align-items: center;
  min-height: 92px;
}

.auth-status-visual {
  position: relative;
  width: 48px;
  height: 48px;
}

.auth-status-tile,
.auth-status-spinner {
  width: 48px;
  height: 48px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.92);
  transition: filter 0.2s ease, opacity 0.2s ease, transform 0.2s ease;
  position: absolute;
  left: 0;
  top: 0;
}

.auth-status-tile.is-blur {
  filter: blur(6px);
  opacity: 0.65;
}

.auth-status-tile.is-hidden {
  opacity: 0;
  transform: scale(0.95);
}

.auth-status-spinner {
  opacity: 0;
  transform: scale(0.9);
}

.auth-status-spinner.is-visible {
  opacity: 1;
  transform: scale(1);
}

.auth-status-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: rgba(255, 255, 255, 0.68);
  max-width: 340px;
  min-height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.2s ease;
}

.auth-status-text.is-error {
  color: rgba(252, 165, 165, 0.92);
}

.auth-status-text.is-hidden {
  opacity: 0;
}

.auth-status-actions {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  width: min(320px, 100%);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s ease;
}

.auth-status-actions.is-visible {
  opacity: 1;
  pointer-events: auto;
}

.auth-success-step {
  align-items: center;
  justify-content: center;
  padding: 18px 0;
}
</style>
