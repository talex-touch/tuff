<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { consoleApi } from '@/api/endpoints'
import { resolveErrorMessage } from '@/api/http'
import TuffBrandLogo from '@/components/auth/TuffBrandLogo.vue'
import { useAuthShellState } from '@/composables/useAuthShellState'
import { resolveSafeRedirectUrl } from '@/utils/redirect'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const shellState = useAuthShellState()

const email = computed(() => (typeof route.query.email === 'string' ? route.query.email.trim() : ''))
const emailHint = computed(() => {
  if (!email.value)
    return t('auth.verifyWaitingDesc')
  return t('auth.verifyWaitingEmail', { email: email.value })
})

const resending = ref(false)
const resent = ref(false)
const errorMessage = ref<string | null>(null)

async function resend() {
  if (!email.value || resending.value)
    return
  resending.value = true
  resent.value = false
  errorMessage.value = null
  shellState.setAuthShellState({ loading: true })
  try {
    await consoleApi.requestEmailSignIn({
      email: email.value,
      callbackUrl: resolveSafeRedirectUrl(route.query.redirect_url, '/dashboard'),
    })
    resent.value = true
  }
  catch (cause) {
    errorMessage.value = resolveErrorMessage(cause, t('common.unknownError'))
  }
  finally {
    resending.value = false
    shellState.setAuthShellState({ loading: false })
  }
}

function goSignIn() {
  void router.push('/sign-in')
}

onMounted(() => {
  shellState.setAuthShellState({
    showAgreement: false,
    onBack: goSignIn,
  })
})

onBeforeUnmount(() => {
  shellState.resetAuthShellState()
})
</script>

<template>
  <div class="VerifyWaiting">
    <div class="VerifyWaiting-Header">
      <div class="VerifyWaiting-LogoBadge">
        <TuffBrandLogo :size="30" />
      </div>
      <div class="VerifyWaiting-Copy">
        <h1 class="VerifyWaiting-Title">
          {{ t('auth.verifyWaitingTitle') }}
        </h1>
        <p class="VerifyWaiting-Desc">
          {{ emailHint }}
        </p>
      </div>
    </div>

    <p class="VerifyWaiting-Tip">
      {{ t('auth.verifyWaitingTip') }}
    </p>

    <div v-if="resent" class="VerifyWaiting-Banner VerifyWaiting-Banner--success" role="status">
      <span class="i-carbon-checkmark-filled VerifyWaiting-BannerIcon" aria-hidden="true" />
      <span>{{ t('auth.resendSuccess') }}</span>
    </div>
    <div v-if="errorMessage" class="VerifyWaiting-Banner VerifyWaiting-Banner--error" role="alert">
      <span class="i-carbon-warning-alt VerifyWaiting-BannerIcon" aria-hidden="true" />
      <span>{{ errorMessage }}</span>
    </div>

    <div class="VerifyWaiting-Actions">
      <button
        v-if="email"
        type="button"
        class="VerifyWaiting-Btn VerifyWaiting-Btn--primary"
        :disabled="resending"
        :aria-busy="resending"
        @click="resend"
      >
        <span v-if="resending" class="VerifyWaiting-Spinner" aria-hidden="true" />
        <span>{{ t('auth.resendLink') }}</span>
      </button>
      <button
        type="button"
        class="VerifyWaiting-Btn VerifyWaiting-Btn--ghost"
        @click="goSignIn"
      >
        {{ email ? t('auth.changeEmail') : t('auth.backToSignIn') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.VerifyWaiting {
  width: 100%;
  max-width: 440px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
  text-align: center;
  margin-bottom: 4rem;
}

.VerifyWaiting-Header {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
}

.VerifyWaiting-LogoBadge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.08);
  box-shadow: 0 18px 45px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(12px);
}

.VerifyWaiting-Copy {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.VerifyWaiting-Title {
  margin: 0;
  font-size: 30px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: #fff;
}

.VerifyWaiting-Desc {
  margin: 0;
  font-size: 14px;
  line-height: 1.55;
  color: rgba(255, 255, 255, 0.64);
  word-break: break-word;
}

.VerifyWaiting-Tip {
  margin: 0;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.46);
}

.VerifyWaiting-Banner {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 13px;
}

.VerifyWaiting-Banner--success {
  border: 1px solid rgba(52, 211, 153, 0.35);
  background: rgba(16, 185, 129, 0.12);
  color: rgba(209, 250, 229, 0.95);
}

.VerifyWaiting-Banner--error {
  border: 1px solid rgba(248, 113, 113, 0.35);
  background: rgba(248, 113, 113, 0.12);
  color: rgba(254, 226, 226, 0.95);
}

.VerifyWaiting-BannerIcon {
  font-size: 16px;
  flex-shrink: 0;
}

.VerifyWaiting-Actions {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 4px;
}

.VerifyWaiting-Btn {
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
  transition: background-color 0.16s ease, border-color 0.16s ease, opacity 0.16s ease;
}

.VerifyWaiting-Btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.VerifyWaiting-Btn--primary {
  border: 1px solid rgba(255, 255, 255, 0.92);
  background: #fff;
  color: #09090b;
  font-weight: 600;
}

.VerifyWaiting-Btn--primary:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.9);
}

.VerifyWaiting-Btn--ghost {
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: rgba(255, 255, 255, 0.9);
}

.VerifyWaiting-Btn--ghost:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.24);
  background: rgba(255, 255, 255, 0.1);
}

.VerifyWaiting-Spinner {
  width: 15px;
  height: 15px;
  border: 2px solid rgba(9, 9, 11, 0.25);
  border-top-color: #09090b;
  border-radius: 999px;
  animation: verify-waiting-spin 0.75s linear infinite;
}

@keyframes verify-waiting-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
