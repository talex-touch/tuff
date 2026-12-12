<script setup lang="ts">
import { TxSpinner } from '@talex-touch/tuffex/spinner'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { consoleApi } from '@/api/endpoints'
import { resolveErrorMessage } from '@/api/http'
import TuffBrandLogo from '@/components/auth/TuffBrandLogo.vue'
import { useAuthShellState } from '@/composables/useAuthShellState'
import { useSession } from '@/composables/useSession'
import { resolveSafeRedirectUrl } from '@/utils/redirect'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const session = useSession()
const shellState = useAuthShellState()

const email = ref(typeof route.query.email === 'string' ? route.query.email.trim() : '')
const token = ref(typeof route.query.token === 'string' ? route.query.token.trim() : '')
const submitting = ref(false)
const verified = ref(false)
const errorMessage = ref<string | null>(null)

async function submitVerification() {
  const cleanEmail = email.value.trim().toLowerCase()
  const cleanToken = token.value.trim()
  if (!cleanEmail || !cleanToken) {
    errorMessage.value = t('auth.verifyMissing')
    return
  }
  submitting.value = true
  errorMessage.value = null
  shellState.setAuthShellState({ loading: true })
  try {
    await consoleApi.verifyEmail({
      email: cleanEmail,
      token: cleanToken,
    })
    verified.value = true
    await session.refresh()
  }
  catch (cause) {
    errorMessage.value = resolveErrorMessage(cause, t('auth.verifyFailed'))
  }
  finally {
    submitting.value = false
    shellState.setAuthShellState({ loading: false })
  }
}

function proceed() {
  const target = resolveSafeRedirectUrl(route.query.redirect_url, '/dashboard')
  void router.replace(target)
}

function goSignIn() {
  void router.push('/sign-in')
}

onMounted(() => {
  shellState.setAuthShellState({
    showAgreement: false,
    onBack: goSignIn,
  })
  if (email.value && token.value)
    void submitVerification()
})

onBeforeUnmount(() => {
  shellState.resetAuthShellState()
})
</script>

<template>
  <div class="VerifyView">
    <!-- Auto-verifying spinner -->
    <div v-if="submitting" class="VerifyView-State">
      <TxSpinner :size="30" />
      <p class="VerifyView-StatusText">
        {{ t('auth.verifying') }}
      </p>
    </div>

    <!-- Verified -->
    <div v-else-if="verified" class="VerifyView-State">
      <span class="i-carbon-checkmark-filled VerifyView-Icon VerifyView-Icon--emerald" aria-hidden="true" />
      <h1 class="VerifyView-Title">
        {{ t('auth.verifyTitle') }}
      </h1>
      <p class="VerifyView-Subtitle">
        {{ t('auth.verifySuccess') }}
      </p>
      <div class="VerifyView-Actions">
        <button type="button" class="VerifyView-Btn VerifyView-Btn--primary" @click="proceed">
          {{ session.isAuthenticated.value ? t('app.backToDashboard') : t('auth.signIn') }}
        </button>
      </div>
    </div>

    <!-- Manual input / retry form -->
    <div v-else class="VerifyView-FormShell">
      <div class="VerifyView-Header">
        <TuffBrandLogo :size="44" />
        <h1 class="VerifyView-Title">
          {{ t('auth.verifyTitle') }}
        </h1>
        <p class="VerifyView-Subtitle">
          {{ t('auth.verifySubtitle') }}
        </p>
      </div>

      <div v-if="errorMessage" class="VerifyView-Error" role="alert">
        <span class="i-carbon-warning-alt VerifyView-ErrorIcon" aria-hidden="true" />
        <span>{{ errorMessage }}</span>
      </div>

      <form class="VerifyView-Form" @submit.prevent="submitVerification">
        <input
          id="verify-email"
          v-model="email"
          type="email"
          autocomplete="email"
          :placeholder="t('auth.emailPlaceholder')"
          class="VerifyView-Input"
        >
        <input
          id="verify-token"
          v-model="token"
          type="text"
          autocomplete="off"
          :placeholder="t('auth.tokenPlaceholder')"
          class="VerifyView-Input"
        >
        <button
          type="submit"
          class="VerifyView-Btn VerifyView-Btn--primary"
          :disabled="!email.trim() || !token.trim()"
        >
          {{ t('auth.verifyButton') }}
        </button>
        <button
          type="button"
          class="VerifyView-Btn VerifyView-Btn--ghost"
          @click="goSignIn"
        >
          {{ t('auth.backToSignIn') }}
        </button>
      </form>
    </div>
  </div>
</template>

<style scoped>
.VerifyView {
  width: 100%;
  max-width: 440px;
  margin-bottom: 4rem;
  text-align: center;
}

.VerifyView-State,
.VerifyView-FormShell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  width: 100%;
}

.VerifyView-Header {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.VerifyView-Icon {
  font-size: 38px;
}

.VerifyView-Icon--emerald {
  color: #34d399;
}

.VerifyView-Title {
  margin: 0;
  font-size: 28px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: #fff;
}

.VerifyView-Subtitle,
.VerifyView-StatusText {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  color: rgba(255, 255, 255, 0.64);
}

.VerifyView-Error {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(248, 113, 113, 0.35);
  background: rgba(248, 113, 113, 0.12);
  color: rgba(254, 226, 226, 0.95);
  text-align: left;
  font-size: 13px;
  line-height: 1.45;
}

.VerifyView-ErrorIcon {
  margin-top: 2px;
  flex-shrink: 0;
  font-size: 16px;
  color: #fca5a5;
}

.VerifyView-Form,
.VerifyView-Actions {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 4px;
}

.VerifyView-Input {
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

.VerifyView-Input::placeholder {
  color: rgba(255, 255, 255, 0.42);
}

.VerifyView-Input:focus {
  border-color: rgba(167, 139, 250, 0.72);
  background: rgba(255, 255, 255, 0.08);
}

.VerifyView-Btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 44px;
  padding: 0 18px;
  border-radius: 12px;
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.16s ease, border-color 0.16s ease, opacity 0.16s ease;
}

.VerifyView-Btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.VerifyView-Btn--primary {
  border: 1px solid rgba(255, 255, 255, 0.92);
  background: #fff;
  color: #09090b;
  font-weight: 600;
}

.VerifyView-Btn--primary:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.9);
}

.VerifyView-Btn--ghost {
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: rgba(255, 255, 255, 0.9);
}

.VerifyView-Btn--ghost:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.24);
  background: rgba(255, 255, 255, 0.1);
}
</style>
