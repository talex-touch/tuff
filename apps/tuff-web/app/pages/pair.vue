<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxCard } from '@talex-touch/tuffex/card'
import { hasDocument, hasNavigator, hasWindow } from '@talex-touch/utils/env'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { detectBrowserPreferredLocale, type SupportedLocale } from '~/utils/web-route'

definePageMeta({
  layout: false,
})

const BASE64URL_TOKEN_RE = /^[A-Za-z0-9_-]{8,4096}$/

const route = useRoute()
const activeLocale = ref<SupportedLocale>('en')
const isZh = computed(() => activeLocale.value === 'zh')

const rawPayload = ref('')
const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

function extractToken(raw: unknown): string {
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? first.trim() : ''
}

function readPairingToken(): string {
  const fromRoute = extractToken(route.query.d)
  if (fromRoute)
    return fromRoute
  if (import.meta.client && hasWindow()) {
    try {
      return new URLSearchParams(window.location.search).get('d')?.trim() || ''
    }
    catch {
      return ''
    }
  }
  return ''
}

const isValidToken = computed(() => BASE64URL_TOKEN_RE.test(rawPayload.value))
const deepLinkUri = computed(() => (isValidToken.value ? `tuff://pair?d=${rawPayload.value}` : ''))

const copy = computed(() => (isZh.value
  ? {
      pageTitle: '配对 Tuff Mobile | Tuff',
      badge: 'Tuff Mobile 伴侣端配对',
      title: '在 Tuff Mobile 中打开配对',
      subtitle: '此通用链接包含来自桌面端的端到端加密配对凭据。点击下方按钮唤起 Tuff Mobile 完成安全配对。',
      openButton: '在 Tuff Mobile 中打开',
      copyButton: '复制配对链接',
      copiedButton: '已复制',
      uriLabel: '配对 URI 备用链接',
      fallbackHint: '如果未自动跳转，请复制上方链接并在 Tuff Mobile「手动粘贴配对链接」中粘贴。',
      missingTitle: '缺少或无效的配对参数',
      missingSubtitle: '链接中未检测到有效的 `?d=...` 配对凭据。请在桌面端打开「设置 → 远程伴侣（Remote Companion）」重新生成配对二维码或链接。',
      backHome: '返回 Tuff 首页',
      toggleLocale: 'English',
    }
  : {
      pageTitle: 'Pair with Tuff Mobile | Tuff',
      badge: 'Tuff Mobile Companion Pairing',
      title: 'Open pairing in Tuff Mobile',
      subtitle: 'This universal link carries an end-to-end encrypted pairing payload from your desktop. Tap below to launch Tuff Mobile.',
      openButton: 'Open in Tuff Mobile',
      copyButton: 'Copy pairing URI',
      copiedButton: 'Copied',
      uriLabel: 'Pairing URI fallback',
      fallbackHint: 'If the app does not open automatically, copy the URI above and paste it in Tuff Mobile.',
      missingTitle: 'Missing or invalid pairing payload',
      missingSubtitle: 'No valid `?d=...` pairing token was found in this link. Open Tuff Desktop Settings → Remote Companion to generate a fresh QR code or link.',
      backHome: 'Back to Tuff Home',
      toggleLocale: '中文',
    }))

useHead(() => ({
  title: copy.value.pageTitle,
  meta: [
    { name: 'robots', content: 'noindex, nofollow' },
    { name: 'referrer', content: 'no-referrer' },
  ],
}))

function toggleLocale() {
  activeLocale.value = isZh.value ? 'en' : 'zh'
}

function scheduleResetCopied() {
  if (copiedTimer)
    clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copied.value = false
    copiedTimer = null
  }, 2000)
}

async function copyDeepLink() {
  if (!deepLinkUri.value || !import.meta.client)
    return

  if (hasNavigator() && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(deepLinkUri.value)
      copied.value = true
      scheduleResetCopied()
      return
    }
    catch {
      // Fall through to selection fallback below.
    }
  }

  if (hasDocument()) {
    const textarea = document.createElement('textarea')
    textarea.value = deepLinkUri.value
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    try {
      document.execCommand('copy')
      copied.value = true
      scheduleResetCopied()
    }
    finally {
      document.body.removeChild(textarea)
    }
  }
}

onMounted(() => {
  activeLocale.value = detectBrowserPreferredLocale()
  rawPayload.value = readPairingToken()
})

onBeforeUnmount(() => {
  if (copiedTimer) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
})
</script>

<template>
  <main class="tuff-pair">
    <TxCard surface="refraction" shadow="soft" :radius="22" :padding="28" class="tuff-pair__card">
      <div class="tuff-pair__top">
        <span class="tuff-pair__badge">
          <span class="i-carbon-mobile" aria-hidden="true" />
          <span>{{ copy.badge }}</span>
        </span>
        <TxButton variant="ghost" size="sm" native-type="button" @click="toggleLocale">
          {{ copy.toggleLocale }}
        </TxButton>
      </div>

      <template v-if="isValidToken">
        <h1 class="tuff-pair__title">
          {{ copy.title }}
        </h1>
        <p class="tuff-pair__desc">
          {{ copy.subtitle }}
        </p>

        <div class="tuff-pair__actions">
          <a :href="deepLinkUri" class="tuff-pair__primary-link">
            <span class="i-carbon-launch" aria-hidden="true" />
            <span>{{ copy.openButton }}</span>
          </a>
          <TxButton variant="secondary" size="md" native-type="button" @click="copyDeepLink">
            <span :class="copied ? 'i-carbon-checkmark' : 'i-carbon-copy'" aria-hidden="true" />
            <span>{{ copied ? copy.copiedButton : copy.copyButton }}</span>
          </TxButton>
        </div>

        <div class="tuff-pair__fallback">
          <label class="tuff-pair__label" for="tuff-pair-uri">
            {{ copy.uriLabel }}
          </label>
          <input
            id="tuff-pair-uri"
            type="text"
            readonly
            :value="deepLinkUri"
            class="tuff-pair__uri"
            @focus="($event.target as HTMLInputElement)?.select?.()"
          >
          <p class="tuff-pair__hint">
            {{ copy.fallbackHint }}
          </p>
        </div>
      </template>

      <template v-else>
        <h1 class="tuff-pair__title">
          {{ copy.missingTitle }}
        </h1>
        <p class="tuff-pair__desc">
          {{ copy.missingSubtitle }}
        </p>
        <div class="tuff-pair__actions">
          <NuxtLink :to="`/${activeLocale}`" class="tuff-pair__primary-link">
            <span class="i-carbon-home" aria-hidden="true" />
            <span>{{ copy.backHome }}</span>
          </NuxtLink>
        </div>
      </template>
    </TxCard>
  </main>
</template>

<style scoped>
.tuff-pair {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--docs-surface, var(--tx-bg-color-page, #ffffff));
  color: var(--docs-ink, var(--tx-text-color-primary, #1f2328));
}

.tuff-pair__card {
  width: 100%;
  max-width: 520px;
}

.tuff-pair__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}

.tuff-pair__badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--tx-color-primary, #409eff);
}

.tuff-pair__title {
  margin: 0 0 10px;
  font-size: 22px;
  font-weight: 600;
  line-height: 1.3;
}

.tuff-pair__desc {
  margin: 0 0 20px;
  font-size: 14px;
  line-height: 1.65;
  color: var(--docs-muted, var(--tx-text-color-secondary, #6e7781));
}

.tuff-pair__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.tuff-pair__primary-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 38px;
  padding: 0 18px;
  border-radius: 999px;
  background: var(--tx-color-primary, #409eff);
  color: var(--tx-color-on-primary, #ffffff);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
}

.tuff-pair__fallback {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 22px;
  padding-top: 18px;
  border-top: 1px solid var(--docs-border-light, var(--tx-border-color-lighter, #ebeef5));
}

.tuff-pair__label {
  font-size: 12px;
  font-weight: 600;
  color: var(--docs-muted, var(--tx-text-color-secondary, #6e7781));
}

.tuff-pair__uri {
  width: 100%;
  padding: 10px 12px;
  border: 0;
  border-radius: 10px;
  background: var(--docs-surface-subtle, var(--tx-fill-color-light, #f5f7fa));
  box-shadow: inset 0 0 0 1px var(--docs-border, var(--tx-border-color-light, #e4e7ed));
  color: inherit;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.tuff-pair__hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--docs-muted, var(--tx-text-color-secondary, #6e7781));
}
</style>
