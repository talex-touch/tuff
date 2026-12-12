<script setup lang="ts">
import { hasWindow } from '@talex-touch/utils/env'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useAuthShellState } from '@/composables/useAuthShellState'
import { toggleConsoleLocale } from '@/i18n'

const { t } = useI18n()
const router = useRouter()
const shellState = useAuthShellState()

const blockMessage = computed(() => shellState.blockText.value?.trim() || '')

function handleBack() {
  if (shellState.backHandler.value) {
    shellState.backHandler.value()
    return
  }
  if (hasWindow() && window.history.length > 1) {
    router.back()
    return
  }
  if (hasWindow())
    window.location.assign('https://tuff.tagzxia.com/')
}
</script>

<template>
  <div
    class="dark AuthVisualShell"
    :class="{ 'is-loading': shellState.loading.value }"
  >
    <div class="AuthVisualShell-Backdrop" aria-hidden="true">
      <div class="AuthVisualShell-Glow AuthVisualShell-Glow--top" />
      <div class="AuthVisualShell-Glow AuthVisualShell-Glow--left" />
      <div class="AuthVisualShell-Glow AuthVisualShell-Glow--right" />
      <div class="AuthVisualShell-Aurora" />
    </div>

    <div
      v-if="blockMessage"
      class="AuthVisualShell-Lock"
      aria-live="polite"
      aria-busy="true"
    >
      <p class="AuthVisualShell-LockText">
        {{ blockMessage }}
      </p>
    </div>

    <header class="AuthTopbar">
      <button type="button" class="AuthTopbar-Button" @click="handleBack">
        <span class="i-carbon-arrow-left" aria-hidden="true" />
        <span>{{ t('auth.backToPrevious') }}</span>
      </button>
      <button type="button" class="AuthTopbar-Button AuthTopbar-Locale" @click="toggleConsoleLocale()">
        <span class="i-carbon-translate" aria-hidden="true" />
        <span>{{ t('app.switchLocale') }}</span>
      </button>
    </header>

    <main class="AuthVisualShell-Main">
      <slot />
    </main>

    <footer class="AuthFooter">
      <div class="AuthFooter-Inner">
        <div class="AuthFooter-Row">
          <span>{{ t('auth.copyright') }}</span>
          <div v-if="!shellState.showAgreement.value" class="AuthFooter-Links">
            <a href="/privacy" class="AuthFooter-Link">
              {{ t('auth.privacyPolicy') }}
            </a>
            <span class="AuthFooter-Dot" aria-hidden="true">·</span>
            <a href="/license" class="AuthFooter-Link">
              {{ t('auth.termsOfService') }}
            </a>
          </div>
        </div>

        <div class="AuthFooter-Meta">
          <div class="AuthFooter-Designed">
            {{ t('auth.designedBy') }}
          </div>
          <div v-if="shellState.showAgreement.value" class="AuthFooter-Legal">
            <span>{{ t('auth.loginAgreementPrefix') }}</span>
            <a href="/license" class="AuthFooter-Link">
              {{ t('auth.termsOfService') }}
            </a>
            <span>{{ t('auth.loginAgreementAnd') }}</span>
            <a href="/privacy" class="AuthFooter-Link">
              {{ t('auth.privacyPolicy') }}
            </a>
            <span>.</span>
          </div>
        </div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.AuthVisualShell {
  position: relative;
  min-height: 100vh;
  min-height: 100dvh;
  overflow: hidden;
  background: #08080d;
  color: #fff;
}

.AuthVisualShell-Backdrop {
  pointer-events: none;
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.AuthVisualShell-Glow {
  position: absolute;
  animation: auth-glow-float 18s ease-in-out infinite;
  animation-play-state: paused;
}

.AuthVisualShell-Glow--top {
  inset: 0;
  background: radial-gradient(circle at top, rgba(120, 90, 255, 0.2), transparent 55%);
  animation-duration: 20s;
}

.AuthVisualShell-Glow--left {
  left: -160px;
  top: 18%;
  width: 420px;
  height: 420px;
  border-radius: 9999px;
  background: radial-gradient(circle at center, rgba(255, 120, 155, 0.18), transparent 70%);
  filter: blur(64px);
  animation-duration: 22s;
}

.AuthVisualShell-Glow--right {
  right: -192px;
  bottom: 8%;
  width: 520px;
  height: 520px;
  border-radius: 9999px;
  background: radial-gradient(circle at center, rgba(88, 190, 255, 0.2), transparent 70%);
  filter: blur(64px);
  animation-duration: 26s;
}

.AuthVisualShell-Aurora {
  position: absolute;
  inset: -12% -10% auto;
  height: 58%;
  opacity: 0.16;
  background:
    radial-gradient(60% 80% at 24% 25%, #574bdd 0%, transparent 62%),
    radial-gradient(55% 85% at 54% 18%, #8727ce 0%, transparent 64%),
    radial-gradient(60% 80% at 82% 28%, #057ccf 0%, transparent 62%);
  filter: blur(56px);
  transform: translate3d(0, 0, 0);
}

.AuthVisualShell.is-loading .AuthVisualShell-Glow {
  animation-play-state: running;
}

.AuthVisualShell-Lock {
  position: absolute;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  background:
    radial-gradient(circle at 24% 18%, rgba(255, 255, 255, 0.16), transparent 36%),
    radial-gradient(circle at 72% 72%, rgba(148, 196, 255, 0.2), transparent 42%),
    rgba(8, 8, 13, 0.64);
  backdrop-filter: blur(18px) saturate(130%);
  -webkit-backdrop-filter: blur(18px) saturate(130%);
  pointer-events: auto;
}

.AuthVisualShell-LockText {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.01em;
  color: rgba(255, 255, 255, 0.92);
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.32);
}

.AuthTopbar {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 24px 24px 0;
}

.AuthTopbar-Button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.85);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.16s ease, color 0.16s ease, border-color 0.16s ease;
}

.AuthTopbar-Button:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
}

.AuthTopbar-Button:focus-visible {
  outline: 2px solid rgba(167, 139, 250, 0.75);
  outline-offset: 2px;
}

.AuthVisualShell-Main {
  position: relative;
  z-index: 10;
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 80px 24px 104px;
  box-sizing: border-box;
}

.AuthFooter {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 8px;
  z-index: 20;
}

.AuthFooter-Inner {
  width: 100%;
  padding: 0 24px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.4);
}

.AuthFooter-Row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 28px;
  gap: 16px;
  line-height: 1.2;
}

.AuthFooter-Links {
  display: flex;
  align-items: center;
  gap: 8px;
}

.AuthFooter-Dot {
  color: rgba(255, 255, 255, 0.2);
}

.AuthFooter-Meta {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  text-align: center;
}

.AuthFooter-Designed {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.35);
}

.AuthFooter-Legal {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px;
  color: rgba(255, 255, 255, 0.55);
}

.AuthFooter-Link {
  display: inline-flex;
  align-items: center;
  padding: 4px 8px;
  border-radius: 6px;
  color: rgba(255, 255, 255, 0.72);
  font-size: 12px;
  line-height: 1.2;
  transition: background-color 0.16s ease, color 0.16s ease;
}

.AuthFooter-Link:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.AuthFooter-Link:focus-visible {
  outline: 2px solid rgba(167, 139, 250, 0.75);
  outline-offset: 2px;
}

@keyframes auth-glow-float {
  0%,
  100% {
    transform: translate3d(0, 0, 0);
  }

  50% {
    transform: translate3d(0, -10px, 0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .AuthVisualShell-Glow {
    animation: none;
  }
}

@media (max-width: 640px) {
  .AuthTopbar {
    padding: 16px 16px 0;
  }

  .AuthVisualShell-Main {
    padding: 72px 18px 116px;
  }

  .AuthFooter-Row {
    flex-direction: column;
    gap: 4px;
    text-align: center;
  }
}
</style>
