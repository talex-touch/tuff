<script lang="ts" name="StoreDetail" setup>
import type { PluginContentPackage } from '@talex-touch/utils/types/cloud-share'
import type { StorePluginListItem } from '~/composables/store/useStoreData'
/**
 * StoreDetail - Full-page macOS App Store plugin detail view.
 *
 * Layout mirrors macOS App Store:
 * 1. Floating gradient-blur top bar with circular `<` back button & right share/open button
 * 2. Hero block: 96px squircle icon + title + author/subtitle + blue pill CTA & 2-line caption
 * 3. Full-width hairline-bounded horizontal metrics strip with vertical dividers
 * 4. Optional full-bleed horizontal screenshot carousel (bleeds smoothly under sidebar)
 * 5. Platform compatibility line (`Tuff Desktop · SDK`) + declared permissions
 * 6. Two-column Description / README (left) + right-aligned Developer & Links column (right)
 * 7. Calm Rating & structured Information footer
 */
import { TOUCH_SNIPPETS_PLUGIN_ID } from '@talex-touch/utils/cloud-share'
import {
  renderMarkdownToSafeHtml,
  SharedPluginDetailReadme,
  useAppSdk
} from '@talex-touch/utils/renderer'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxFlowLight } from '@talex-touch/tuffex-fx/flow-light'
import { TxRating } from '@talex-touch/tuffex/rating'
import { TxSpinner } from '@talex-touch/tuffex/spinner'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxTouchSurface } from '@talex-touch/tuffex-fx/touch-surface'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import StoreDetailSkeleton from '~/components/store/StoreDetailSkeleton.vue'
import StoreHorizontalShelf from '~/components/store/StoreHorizontalShelf.vue'
import StoreIcon from '~/components/store/StoreIcon.vue'
import StoreInstallButton from '~/components/store/StoreInstallButton.vue'
import {
  resolveCategoryBadge,
  resolveStoreDownloadsText
} from '~/components/store/store-card-badges'
import { resolvePluginContentErrorReason } from '~/composables/store/plugin-content-error-utils'
import { usePluginContentPackages } from '~/composables/store/usePluginContentPackages'
import { useStoreData } from '~/composables/store/useStoreData'
import { useStoreDetail } from '~/composables/store/useStoreDetail'
import { resolveStoreRatingErrorMessage } from '~/composables/store/store-rating-error-utils'
import { useStoreRating } from '~/composables/store/useStoreRating'
import { useStoreReadme } from '~/composables/store/useStoreReadme'
import { usePluginVersionStatus } from '~/composables/store/usePluginVersionStatus'
import { useStoreInstall } from '~/composables/store/useStoreInstall'
import { getAuthBaseUrl } from '~/modules/auth/auth-env'
import { useAuth } from '~/modules/auth/useAuth'
import { forTouchTip } from '~/modules/mention/dialog-mention'

const props = withDefaults(
  defineProps<{
    pluginId: string | null
    providerId?: string | null
  }>(),
  {
    providerId: null
  }
)

const emit = defineEmits<{
  close: []
}>()

const { t, locale } = useI18n()
const { isLoggedIn } = useAuth()
const appSdk = useAppSdk()

const { plugins: storePlugins, loading, loadStorePlugins } = useStoreData()
const { usePluginStatus } = usePluginVersionStatus()
const { handleInstall, getInstallTask } = useStoreInstall()

const scrollRef = ref<HTMLElement | null>(null)
const isScrolled = ref(false)
const showCompactTopTitle = ref(false)
const copiedId = ref(false)
const copiedShare = ref(false)
let copiedResetTimer: ReturnType<typeof setTimeout> | null = null
let shareResetTimer: ReturnType<typeof setTimeout> | null = null

const activePlugin = computed<StorePluginListItem | null>(() => {
  return (
    storePlugins.value.find(
      (p) => p.id === props.pluginId && (!props.providerId || p.providerId === props.providerId)
    ) || null
  )
})

const notFound = computed(
  () => Boolean(props.pluginId) && !activePlugin.value && storePlugins.value.length > 0
)

const pluginStatus = usePluginStatus(activePlugin)
const activeInstallTask = computed(() =>
  activePlugin.value
    ? getInstallTask(activePlugin.value.id, activePlugin.value.providerId)
    : undefined
)
const { compatibilityHint } = useStoreDetail(activePlugin, t, pluginStatus)
const readmeUrl = computed(() => activePlugin.value?.readmeUrl)
const { readmeMarkdown, readmeLoading, readmeError } = useStoreReadme(readmeUrl, t)

const isSnippetsPlugin = computed(() => {
  const plugin = activePlugin.value
  if (!plugin) return false
  return (
    plugin.id === TOUCH_SNIPPETS_PLUGIN_ID ||
    plugin.name === TOUCH_SNIPPETS_PLUGIN_ID ||
    plugin.manifest?.name === TOUCH_SNIPPETS_PLUGIN_ID
  )
})

const contentPluginId = computed(() =>
  isSnippetsPlugin.value ? (activePlugin.value?.id ?? null) : null
)
const {
  packages: contentPackages,
  loading: contentLoading,
  error: contentError,
  installingPackageId,
  installError,
  load: loadContentPackages,
  installPackage
} = usePluginContentPackages(contentPluginId)

const showContentSection = computed(
  () => isSnippetsPlugin.value || contentPackages.value.length > 0 || contentLoading.value
)

const canRate = computed(() => {
  return (
    activePlugin.value?.providerId === 'tuff-nexus' &&
    activePlugin.value?.providerType === 'tpexApi'
  )
})

const ratingSlug = computed(() => (canRate.value ? activePlugin.value?.id : undefined))
const canSubmitRating = computed(() => canRate.value && isLoggedIn.value)

type ExternalAction = {
  key: string
  label: string
  icon: string
  url: string
}

const {
  loading: ratingLoading,
  submitting: ratingSubmitting,
  error: ratingError,
  average: ratingAverage,
  count: ratingCount,
  userRating,
  submit: submitRating
} = useStoreRating(ratingSlug)

const ratingErrorText = computed(() => resolveStoreRatingErrorMessage(ratingError.value, t))
const contentErrorText = computed(() =>
  contentError.value ? resolvePluginContentErrorReason(contentError.value, t) : null
)
const installErrorText = computed(() =>
  installError.value ? resolvePluginContentErrorReason(installError.value, t) : null
)

const categoryBadge = computed(() => resolveCategoryBadge(activePlugin.value?.category, t))
const downloadsText = computed(() =>
  activePlugin.value ? resolveStoreDownloadsText(activePlugin.value) : ''
)

const declaredPermissions = computed<string[]>(() => {
  const perms = activePlugin.value?.manifest?.permissions
  if (!perms) return []
  const list = [...(perms.required ?? []), ...(perms.optional ?? [])]
  return [
    ...new Set(list.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
  ]
})

const screenshotUrls = computed<string[]>(() => {
  const raw = activePlugin.value?.metadata?.screenshots
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (item): item is string => typeof item === 'string' && /^https?:\/\//i.test(item)
  )
})

const versionSummary = computed(() => {
  const version = activePlugin.value?.version
  if (!version) return '—'
  if (pluginStatus.value.hasUpgrade && pluginStatus.value.installedVersion) {
    return `v${pluginStatus.value.installedVersion} → v${version}`
  }
  return `v${version}`
})

const compatibilityBadge = computed(() => {
  const sdkapi = activePlugin.value?.manifest?.sdkapi
  if (sdkapi === undefined) {
    return {
      text: t('store.detailDialog.compatibilityUnknown'),
      status: 'muted' as const
    }
  }
  if (pluginStatus.value.isCompatible) {
    return {
      text: t('store.detailDialog.compatible'),
      status: 'success' as const
    }
  }
  return {
    text: t('store.detailDialog.incompatible'),
    status: 'danger' as const
  }
})

const updatedDateText = computed(() => {
  const timestamp = activePlugin.value?.timestamp
  if (!timestamp) return ''
  const date =
    typeof timestamp === 'number'
      ? new Date(timestamp > 1e12 ? timestamp : timestamp * 1000)
      : new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(locale.value, {
    year: 'numeric',
    month: 'short',
    day: '2-digit'
  }).format(date)
})

const heroSubtitle = computed(() => {
  const plugin = activePlugin.value
  if (!plugin) return ''
  if (plugin.author) return plugin.author
  if (plugin.providerName) return plugin.providerName
  return plugin.id
})

const filledStarCount = computed(() => {
  if (ratingAverage.value === null) return 0
  return Math.max(0, Math.min(5, Math.round(ratingAverage.value)))
})

function resolveSafeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}

const releasePageUrl = computed(() => {
  const plugin = activePlugin.value
  if (!plugin) return null
  const homepage = resolveSafeHttpUrl(plugin.homepage)
  if (homepage) return homepage
  if (plugin.providerId === 'tuff-nexus' && plugin.providerType === 'tpexApi') {
    const base = getAuthBaseUrl().replace(/\/+$/, '')
    return `${base}/store/${encodeURIComponent(plugin.id)}`
  }
  return null
})

const repositoryUrl = computed(() => {
  const plugin = activePlugin.value
  if (!plugin) return null
  const candidates = [
    plugin.metadata?.repositoryUrl,
    plugin.metadata?.repository,
    plugin.metadata?.repoUrl
  ]
  for (const item of candidates) {
    const valid = resolveSafeHttpUrl(item)
    if (valid && valid !== releasePageUrl.value) return valid
  }
  return null
})

const versionsPageUrl = computed(() => {
  const plugin = activePlugin.value
  if (!plugin) return null
  if (plugin.providerId === 'tuff-nexus' && plugin.providerType === 'tpexApi') {
    const base = getAuthBaseUrl().replace(/\/+$/, '')
    return `${base}/store/${encodeURIComponent(plugin.id)}#versions`
  }
  return null
})

const reviewsPageUrl = computed(() => {
  const plugin = activePlugin.value
  if (!plugin) return null
  if (plugin.providerId === 'tuff-nexus' && plugin.providerType === 'tpexApi') {
    const base = getAuthBaseUrl().replace(/\/+$/, '')
    return `${base}/store/${encodeURIComponent(plugin.id)}#reviews`
  }
  return null
})

const externalActions = computed<ExternalAction[]>(
  () =>
    [
      releasePageUrl.value
        ? {
            key: 'release',
            label: t('store.detailDialog.openPublishPage'),
            icon: 'i-ri-compass-3-line',
            url: releasePageUrl.value
          }
        : null,
      repositoryUrl.value
        ? {
            key: 'repository',
            label: t('store.detailDialog.openRepository'),
            icon: 'i-ri-git-branch-line',
            url: repositoryUrl.value
          }
        : null,
      versionsPageUrl.value
        ? {
            key: 'versions',
            label: t('store.detailDialog.viewVersions'),
            icon: 'i-ri-history-line',
            url: versionsPageUrl.value
          }
        : null,
      reviewsPageUrl.value
        ? {
            key: 'reviews',
            label: t('store.detailDialog.viewReviews'),
            icon: 'i-ri-chat-3-line',
            url: reviewsPageUrl.value
          }
        : null
    ].filter(Boolean) as ExternalAction[]
)

const readmeAssetBaseUrl = computed<string | null>(() => {
  const url = readmeUrl.value
  if (url && /\.md(?:[?#].*)?$/i.test(url)) {
    try {
      return new URL('./', url).toString()
    } catch {
      // Fall through to repository fallback.
    }
  }
  const repo = repositoryUrl.value
  if (repo) {
    const match = repo.match(
      /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)\/(.+))?\/?$/i
    )
    if (match) {
      const [, owner, repoName, branch = 'main', subPath = ''] = match
      const prefix = subPath ? `${subPath.replace(/\/+$/, '')}/` : ''
      return `https://raw.githubusercontent.com/${owner}/${repoName}/${branch}/${prefix}`
    }
  }
  const plugin = activePlugin.value
  if (plugin?.official && plugin.name) {
    return `https://raw.githubusercontent.com/talex-touch/tuff/main/plugins/${encodeURIComponent(plugin.name)}/`
  }
  return null
})

function renderReadmeHtml(markdown: string): string {
  const html = renderMarkdownToSafeHtml(markdown)
  const base = readmeAssetBaseUrl.value
  if (!base || !html.includes('<img')) return html
  return html.replace(
    /(<img\b[^>]*?\bsrc=")(\.\/[^"]+|\.\.\/[^"]+)(")/gi,
    (_m, prefix, relPath, suffix) => {
      try {
        const resolved = new URL(relPath, base).toString()
        return `${prefix}${resolved}${suffix}`
      } catch {
        return `${prefix}${relPath}${suffix}`
      }
    }
  )
}

function handleScroll(): void {
  const el = scrollRef.value
  const top = el?.scrollTop ?? 0
  isScrolled.value = top > 8
  showCompactTopTitle.value = top > 110
}

function openExternalUrl(url: string): void {
  void appSdk.openExternal(url)
}

async function handleShareAction(): Promise<void> {
  if (releasePageUrl.value) {
    openExternalUrl(releasePageUrl.value)
    return
  }
  const shareText = activePlugin.value?.id
  if (!shareText || !navigator.clipboard?.writeText) return
  try {
    await navigator.clipboard.writeText(shareText)
    copiedShare.value = true
    if (shareResetTimer) clearTimeout(shareResetTimer)
    shareResetTimer = setTimeout(() => {
      copiedShare.value = false
    }, 1600)
  } catch {
    // Ignore clipboard errors.
  }
}

async function copyPluginId(id: string): Promise<void> {
  if (!id || !navigator.clipboard?.writeText) return
  try {
    await navigator.clipboard.writeText(id)
    copiedId.value = true
    if (copiedResetTimer) clearTimeout(copiedResetTimer)
    copiedResetTimer = setTimeout(() => {
      copiedId.value = false
    }, 1600)
  } catch {
    // Ignore clipboard unavailability.
  }
}

function formatContentPackageDate(value: string | null | undefined): string {
  if (!value) return t('store.detailDialog.contentUnknownDate')
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return t('store.detailDialog.contentUnknownDate')
  return new Intl.DateTimeFormat(locale.value, {
    year: 'numeric',
    month: 'short',
    day: '2-digit'
  }).format(date)
}

async function onInstallActivePlugin(): Promise<void> {
  if (!activePlugin.value) return
  await handleInstall(
    activePlugin.value,
    pluginStatus.value.hasUpgrade ? { isUpgrade: true, autoReEnable: true } : undefined
  )
}

async function onInstallContentPackage(contentPackage: PluginContentPackage): Promise<void> {
  const result = await installPackage(contentPackage)
  if (result.success) {
    await forTouchTip(
      t('store.detailDialog.contentInstallSuccessTitle'),
      t('store.detailDialog.contentInstallSuccessMessage', {
        title: contentPackage.title,
        count: result.importedCount ?? 0
      }),
      [{ content: t('common.confirm'), type: 'info', onClick: async () => true }]
    )
    return
  }

  await forTouchTip(
    t('store.detailDialog.contentInstallFailedTitle'),
    resolvePluginContentErrorReason(result.error, t),
    [{ content: t('common.confirm'), type: 'info', onClick: async () => true }]
  )
}

async function onRatingChange(value: number): Promise<void> {
  if (!canSubmitRating.value) return

  const previous = userRating.value
  await submitRating(value)

  if (ratingError.value === 'NOT_AUTHENTICATED' || ratingError.value === 'UNAUTHORIZED') {
    userRating.value = previous
    await forTouchTip(t('store.rating.loginRequiredTitle'), t('store.rating.loginRequired'), [
      { content: t('common.confirm'), type: 'info', onClick: async () => true }
    ])
    return
  }

  if (ratingError.value) {
    userRating.value = previous
    await forTouchTip(
      t('store.rating.submitFailedTitle'),
      ratingErrorText.value ?? ratingError.value,
      [{ content: t('common.confirm'), type: 'info', onClick: async () => true }]
    )
  }
}

watch(notFound, (isNotFound) => {
  if (isNotFound) {
    emit('close')
  }
})

watch(
  () => props.pluginId,
  () => {
    isScrolled.value = false
    showCompactTopTitle.value = false
    if (scrollRef.value) {
      scrollRef.value.scrollTop = 0
    }
  }
)

onMounted(() => {
  void loadStorePlugins()
})

onBeforeUnmount(() => {
  if (copiedResetTimer) clearTimeout(copiedResetTimer)
  if (shareResetTimer) clearTimeout(shareResetTimer)
})
</script>

<template>
  <div class="StoreDetail-Root">
    <!-- Floating Gradient-Blur App Store Top Navigation Bar -->
    <header class="StoreDetail-TopBar">
      <div
        class="StoreDetail-TopBarBackdrop"
        :class="{ 'is-scrolled': isScrolled }"
        aria-hidden="true"
      />
      <div class="StoreDetail-TopBarInner">
        <TxTouchSurface
          class="StoreDetail-GlassOrb"
          surface="glass"
          engine="lens"
          :width="40"
          :height="40"
          :border-radius="20"
          :frost="14"
          :bezel="8"
          :thickness="16"
          :background-opacity="0.72"
          :rim-light="0.9"
          :lean="0.08"
          :max-lean="4"
          :hover-lift="0.28"
          :press-grow="0.05"
        >
          <button
            type="button"
            class="StoreDetail-CircleBtn"
            :aria-label="t('common.back')"
            @click="emit('close')"
          >
            <i class="i-ri-arrow-left-s-line" aria-hidden="true" />
          </button>
        </TxTouchSurface>

        <div
          v-if="activePlugin"
          class="StoreDetail-CompactTitle"
          :class="{ 'is-visible': showCompactTopTitle }"
        >
          <StoreIcon :item="activePlugin" :box-size="22" :size="13" />
          <span class="StoreDetail-CompactTitleText">{{ activePlugin.name }}</span>
        </div>

        <TxTouchSurface
          class="StoreDetail-GlassOrb shell-chrome-safe-inline-end"
          surface="glass"
          engine="lens"
          :width="40"
          :height="40"
          :border-radius="20"
          :frost="14"
          :bezel="8"
          :thickness="16"
          :background-opacity="0.72"
          :rim-light="0.9"
          :lean="0.08"
          :max-lean="4"
          :hover-lift="0.28"
          :press-grow="0.05"
        >
          <button
            type="button"
            class="StoreDetail-CircleBtn"
            :title="releasePageUrl ? t('store.detailDialog.openPublishPage') : activePlugin?.id"
            :aria-label="
              releasePageUrl ? t('store.detailDialog.openPublishPage') : t('common.copy')
            "
            @click="handleShareAction"
          >
            <i
              :class="copiedShare ? 'i-ri-check-line is-copied' : 'i-ri-share-2-line'"
              aria-hidden="true"
            />
          </button>
        </TxTouchSurface>
      </div>
    </header>

    <div ref="scrollRef" class="StoreDetail-Scroll" @scroll.passive="handleScroll">
      <div class="StoreDetail-ScrollInner">
        <div v-if="loading" class="StoreDetail-SafeWrap StoreDetail-SkeletonWrap">
          <StoreDetailSkeleton />
        </div>

        <template v-else-if="activePlugin">
          <!-- 1. macOS App Store Hero Header Band with soft TuffEx Aurora -->
          <section class="StoreDetail-HeroBand">
            <div class="StoreDetail-HeroAurora" aria-hidden="true">
              <TxFlowLight variant="aurora" :intensity="0.65" />
            </div>

            <div class="StoreDetail-Hero StoreDetail-SafeWrap">
              <div class="StoreDetail-HeroLeft">
                <div class="StoreDetail-HeroIconFrame">
                  <StoreIcon :item="activePlugin" :box-size="92" :size="50" />
                </div>

                <div class="StoreDetail-HeroBody">
                  <div class="StoreDetail-HeroTitleRow">
                    <h1 class="StoreDetail-HeroTitle">{{ activePlugin.name }}</h1>
                    <i
                      v-if="activePlugin.official"
                      class="i-ri-verified-badge-fill StoreDetail-Verified"
                      :title="t('store.officialBadge')"
                      aria-hidden="true"
                    />
                  </div>

                  <p class="StoreDetail-HeroSubtitle">{{ heroSubtitle }}</p>

                  <p v-if="activePlugin.description" class="StoreDetail-HeroDesc">
                    {{ activePlugin.description }}
                  </p>
                </div>
              </div>

              <div class="StoreDetail-HeroRightAction">
                <StoreInstallButton
                  class="StoreDetail-HeroInstallBtn"
                  :plugin-name="activePlugin.name"
                  :is-installed="pluginStatus.isInstalled"
                  :has-upgrade="pluginStatus.hasUpgrade"
                  :is-compatible="pluginStatus.isCompatible"
                  :is-bundled-managed="pluginStatus.isBundledManaged"
                  :installed-version="pluginStatus.installedVersion"
                  :store-version="activePlugin.version"
                  :install-task="activeInstallTask"
                  :mini="false"
                  @install="onInstallActivePlugin"
                />
              </div>
            </div>
          </section>

          <!-- 2. Full-Width Hairline Horizontal Metrics Strip (App Store 3-line columns) -->
          <section class="StoreDetail-SafeWrap">
            <div class="StoreDetail-MetricsRail">
              <div v-if="canRate" class="StoreDetail-MetricCell">
                <span class="StoreDetail-MetricEyebrow">
                  {{
                    ratingCount > 0
                      ? `${ratingCount} ${t('store.rating.title')}`
                      : t('store.rating.title')
                  }}
                </span>
                <span class="StoreDetail-MetricPrimary is-mono">
                  {{ ratingAverage !== null ? ratingAverage.toFixed(1) : '—' }}
                </span>
                <span class="StoreDetail-MetricStars" aria-hidden="true">
                  <i
                    v-for="idx in 5"
                    :key="idx"
                    :class="idx <= filledStarCount ? 'i-ri-star-fill is-filled' : 'i-ri-star-fill'"
                  />
                </span>
              </div>

              <div class="StoreDetail-MetricCell">
                <span class="StoreDetail-MetricEyebrow">{{
                  t('store.discover.categoryLabel')
                }}</span>
                <span class="StoreDetail-MetricIcon">
                  <i :class="categoryBadge?.icon || 'i-ri-apps-2-line'" aria-hidden="true" />
                </span>
                <span class="StoreDetail-MetricSub">{{ categoryBadge?.text || '—' }}</span>
              </div>

              <div class="StoreDetail-MetricCell">
                <span class="StoreDetail-MetricEyebrow">{{
                  t('store.detailDialog.sdkCompatibility')
                }}</span>
                <span class="StoreDetail-MetricPrimary is-mono">
                  {{ activePlugin.manifest?.sdkapi ?? '—' }}
                </span>
                <span class="StoreDetail-MetricSub" :class="`is-${compatibilityBadge.status}`">
                  {{ compatibilityBadge.text }}
                </span>
              </div>

              <div class="StoreDetail-MetricCell">
                <span class="StoreDetail-MetricEyebrow">{{ t('store.detailDialog.author') }}</span>
                <span class="StoreDetail-MetricIcon">
                  <i class="i-ri-account-box-line" aria-hidden="true" />
                </span>
                <span
                  class="StoreDetail-MetricSub"
                  :title="activePlugin.author || activePlugin.providerName"
                >
                  {{ activePlugin.author || activePlugin.providerName || '—' }}
                </span>
              </div>

              <div v-if="downloadsText" class="StoreDetail-MetricCell">
                <span class="StoreDetail-MetricEyebrow">{{
                  t('store.discover.downloadsLabel')
                }}</span>
                <span class="StoreDetail-MetricPrimary is-mono">{{ downloadsText }}</span>
                <span class="StoreDetail-MetricSub">{{ t('store.discover.downloadsLabel') }}</span>
              </div>

              <div class="StoreDetail-MetricCell">
                <span class="StoreDetail-MetricEyebrow">{{ t('store.detailDialog.version') }}</span>
                <span class="StoreDetail-MetricPrimary is-mono">{{ versionSummary }}</span>
                <span class="StoreDetail-MetricSub">{{ updatedDateText || '—' }}</span>
              </div>

              <div class="StoreDetail-MetricCell">
                <span class="StoreDetail-MetricEyebrow">{{
                  t('store.detailDialog.provider')
                }}</span>
                <span class="StoreDetail-MetricIcon">
                  <i class="i-ri-global-line" aria-hidden="true" />
                </span>
                <span class="StoreDetail-MetricSub" :title="activePlugin.providerName">
                  {{ activePlugin.providerName || activePlugin.providerId }}
                </span>
              </div>
            </div>
          </section>

          <!-- Optional Compatibility / Policy Notices -->
          <div
            v-if="compatibilityHint || pluginStatus.isBundledManaged"
            class="StoreDetail-Notices StoreDetail-SafeWrap"
          >
            <p v-if="compatibilityHint" class="StoreDetail-Notice is-warning" role="status">
              {{ compatibilityHint }}
            </p>
            <p v-if="pluginStatus.isBundledManaged" class="StoreDetail-Notice">
              {{ t('store.clientManagedHint') }}
            </p>
          </div>

          <!-- 3. Optional Full-Bleed Screenshot Preview Carousel (bleeds under floating sidebar) -->
          <section v-if="screenshotUrls.length" class="StoreDetail-GallerySection">
            <StoreHorizontalShelf :gap="16" :scroll-step="460" :aria-label="activePlugin.name">
              <div v-for="(url, idx) in screenshotUrls" :key="url" class="StoreDetail-GalleryShot">
                <img :src="url" :alt="`${activePlugin.name} ${idx + 1}`" loading="lazy" />
              </div>
            </StoreHorizontalShelf>
          </section>

          <!-- 4. Declared Permissions Strip (rendered only when permissions exist) -->
          <section
            v-if="declaredPermissions.length"
            class="StoreDetail-PermissionsRow StoreDetail-SafeWrap"
          >
            <div class="StoreDetail-PermList">
              <TxStatusBadge
                v-for="perm in declaredPermissions"
                :key="perm"
                :text="perm"
                status="muted"
                size="sm"
              />
            </div>
          </section>

          <!-- 5. Two-Column App Store README + Right Developer/Links Split -->
          <section class="StoreDetail-MainSplit StoreDetail-SafeWrap">
            <div class="StoreDetail-ContentCol">
              <div class="StoreDetail-ReadmeSection">
                <div v-if="readmeLoading" class="readme-state">
                  <TxSpinner :size="16" />
                  <span>{{ t('store.detailDialog.readmeLoading') }}</span>
                </div>
                <div v-else-if="readmeError" class="readme-state error">
                  <i class="i-ri-error-warning-line" />
                  <span>{{ readmeError }}</span>
                </div>
                <SharedPluginDetailReadme
                  v-else
                  :readme="{ markdown: readmeMarkdown }"
                  :render-markdown="renderReadmeHtml"
                  title=""
                  :empty-text="t('store.detailDialog.readmeEmpty')"
                  content-class="readme-content"
                />
              </div>

              <!-- Shared Content Packages (only when snippets or non-empty) -->
              <section v-if="showContentSection" class="StoreDetail-ContentPackages">
                <div class="content-section-header">
                  <div>
                    <h3>{{ t('store.detailDialog.contentTitle') }}</h3>
                    <p>{{ t('store.detailDialog.contentSubtitle') }}</p>
                  </div>
                  <TxButton
                    variant="flat"
                    size="sm"
                    :loading="contentLoading"
                    @click="loadContentPackages"
                  >
                    <i class="i-ri-refresh-line" />
                    {{ t('store.detailDialog.contentRefresh') }}
                  </TxButton>
                </div>

                <div v-if="contentLoading && contentPackages.length === 0" class="content-state">
                  <TxSpinner :size="16" />
                  <span>{{ t('store.detailDialog.contentLoading') }}</span>
                </div>
                <div v-else-if="contentErrorText" class="content-state error">
                  <i class="i-ri-error-warning-line" />
                  <span>{{ contentErrorText }}</span>
                </div>
                <div v-else-if="contentPackages.length === 0" class="content-state">
                  <i class="i-ri-inbox-line" />
                  <span>{{ t('store.detailDialog.contentEmpty') }}</span>
                </div>

                <div v-else class="content-package-list">
                  <article
                    v-for="contentPackage in contentPackages"
                    :key="contentPackage.id"
                    class="content-package"
                  >
                    <div class="content-package-main">
                      <div class="content-package-title-row">
                        <h4>{{ contentPackage.title }}</h4>
                        <TxStatusBadge :text="contentPackage.kind" status="muted" size="sm" />
                      </div>
                      <p v-if="contentPackage.summary" class="content-package-summary">
                        {{ contentPackage.summary }}
                      </p>
                      <div class="content-package-meta">
                        <span>{{ contentPackage.manifest.format }}</span>
                        <span>
                          {{
                            t('store.detailDialog.contentInstalls', {
                              count: contentPackage.installCount
                            })
                          }}
                        </span>
                        <span>
                          {{
                            t('store.detailDialog.contentUpdatedAt', {
                              date: formatContentPackageDate(contentPackage.updatedAt)
                            })
                          }}
                        </span>
                      </div>
                    </div>

                    <div class="content-package-actions">
                      <TxButton
                        v-if="!pluginStatus.isInstalled"
                        variant="flat"
                        size="sm"
                        :disabled="pluginStatus.isBundledManaged || !pluginStatus.isCompatible"
                        @click="onInstallActivePlugin"
                      >
                        <i class="i-ri-plug-line" />
                        {{ t('store.detailDialog.contentInstallPluginFirst') }}
                      </TxButton>
                      <TxButton
                        v-else
                        variant="flat"
                        type="primary"
                        size="sm"
                        :loading="installingPackageId === contentPackage.id"
                        :disabled="Boolean(installingPackageId)"
                        @click="onInstallContentPackage(contentPackage)"
                      >
                        <i class="i-ri-download-cloud-2-line" />
                        {{
                          installingPackageId === contentPackage.id
                            ? t('store.detailDialog.contentInstalling')
                            : t('store.detailDialog.contentInstall')
                        }}
                      </TxButton>
                    </div>
                  </article>
                </div>

                <p v-if="installErrorText" class="content-install-error">
                  {{ installErrorText }}
                </p>
              </section>
            </div>

            <!-- Right-aligned App Store Developer & External Links column -->
            <aside class="StoreDetail-SideLinks">
              <button
                v-if="releasePageUrl && (activePlugin.author || activePlugin.providerName)"
                type="button"
                class="StoreDetail-DeveloperLink"
                @click="openExternalUrl(releasePageUrl)"
              >
                {{ activePlugin.author || activePlugin.providerName }}
              </button>
              <span
                v-else-if="activePlugin.author || activePlugin.providerName"
                class="StoreDetail-DeveloperText"
              >
                {{ activePlugin.author || activePlugin.providerName }}
              </span>

              <button
                v-for="action in externalActions"
                :key="action.key"
                type="button"
                class="StoreDetail-SideLinkItem"
                @click="openExternalUrl(action.url)"
              >
                <span>{{ action.label }}</span>
                <i :class="action.icon" aria-hidden="true" />
              </button>

              <button
                type="button"
                class="StoreDetail-SideLinkItem is-subtle"
                :title="activePlugin.id"
                @click="copyPluginId(activePlugin.id)"
              >
                <span class="is-mono">{{ copiedId ? t('common.copied') : activePlugin.id }}</span>
                <i
                  :class="copiedId ? 'i-ri-check-line is-copied' : 'i-ri-file-copy-line'"
                  aria-hidden="true"
                />
              </button>
            </aside>
          </section>

          <!-- 6. Bottom Ratings Section (only when ratable) -->
          <section v-if="canRate" class="StoreDetail-FooterSection StoreDetail-SafeWrap">
            <div class="StoreDetail-RatingBlock">
              <div class="StoreDetail-SectionHead">
                <h3>{{ t('store.rating.title') }}</h3>
                <span v-if="ratingAverage !== null" class="rating-meta">
                  {{ ratingAverage.toFixed(1) }} · {{ ratingCount }}
                </span>
                <span v-else-if="ratingLoading" class="rating-meta">
                  {{ t('store.rating.loading') }}
                </span>
              </div>
              <div class="rating-row">
                <TxRating
                  v-model="userRating"
                  :disabled="ratingSubmitting || !canSubmitRating"
                  @change="onRatingChange"
                />
              </div>
              <p v-if="ratingErrorText" class="rating-error">
                {{ ratingErrorText }}
              </p>
              <p v-else-if="!isLoggedIn" class="rating-hint">
                {{ t('store.rating.loginRequired') }}
              </p>
            </div>
          </section>
        </template>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.StoreDetail-Root {
  --store-safe-left: calc(var(--shell-sidebar-safe-left, 0px) + 32px);
  --store-safe-right: 32px;

  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: transparent;
}

/* ==================== Floating Gradient-Blur Top Navigation Bar ==================== */
.StoreDetail-TopBar {
  position: absolute;
  top: 0;
  left: var(--shell-sidebar-safe-left, 0px);
  right: 0;
  z-index: 6;
  pointer-events: none;
  transition: left 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

:global(.AppShell.is-resizing) .StoreDetail-TopBar {
  transition: none;
}

.StoreDetail-TopBarBackdrop {
  position: absolute;
  inset: 0 0 -16px 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.2s ease;
  background: linear-gradient(
    to bottom,
    color-mix(in srgb, var(--shell-bg) 92%, transparent) 0%,
    color-mix(in srgb, var(--shell-bg) 56%, transparent) 60%,
    transparent 100%
  );
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 58%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0%, #000 58%, transparent 100%);

  &.is-scrolled {
    opacity: 1;
  }
}

.StoreDetail-TopBarInner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 24px 8px;
  pointer-events: auto;
  -webkit-app-region: drag;
}

.StoreDetail-GlassOrb {
  -webkit-app-region: no-drag;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.StoreDetail-CircleBtn {
  -webkit-app-region: no-drag;
  width: 40px;
  height: 40px;
  padding: 0;
  border-radius: 50%;
  border: none;
  background: transparent;
  color: var(--tx-text-color-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;

  i {
    font-size: 21px;
  }

  .is-copied {
    color: var(--tx-color-success);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 2px;
  }
}

.StoreDetail-CompactTitle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  opacity: 0;
  transform: translateY(4px);
  pointer-events: none;
  transition:
    opacity 0.18s ease,
    transform 0.18s ease;

  &.is-visible {
    opacity: 1;
    transform: translateY(0);
  }
}

.StoreDetail-CompactTitleText {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ==================== Scroll Body & Safe Insets ==================== */
.StoreDetail-Scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

.StoreDetail-ScrollInner {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding-bottom: 44px;
}

.StoreDetail-SafeWrap {
  padding-inline-start: var(--store-safe-left);
  padding-inline-end: var(--store-safe-right);
  box-sizing: border-box;
  transition: padding-inline-start 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

:global(.AppShell.is-resizing) .StoreDetail-SafeWrap {
  transition: none;
}

.StoreDetail-SkeletonWrap {
  padding-top: 76px;
}

/* ==================== 1. macOS App Store Hero Header Band + Aurora ==================== */
.StoreDetail-HeroBand {
  position: relative;
  flex-shrink: 0;
  padding-top: 76px;
  padding-bottom: 16px;
  overflow: hidden;
}

.StoreDetail-HeroAurora {
  position: absolute;
  top: 0;
  left: var(--shell-sidebar-safe-left, 0px);
  right: 0;
  bottom: 0;
  z-index: 0;
  pointer-events: none;
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 62%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0%, #000 62%, transparent 100%);
  transition: left 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

:global(.AppShell.is-resizing) .StoreDetail-HeroAurora {
  transition: none;
}

.StoreDetail-Hero {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding-top: 6px;
}

.StoreDetail-HeroLeft {
  display: flex;
  align-items: center;
  gap: 22px;
  min-width: 0;
  flex: 1;
}

.StoreDetail-HeroIconFrame {
  flex-shrink: 0;
  border-radius: 22px;
  overflow: hidden;
  box-shadow:
    0 12px 28px -14px color-mix(in srgb, var(--tx-text-color-primary) 24%, transparent),
    0 0 0 1px color-mix(in srgb, var(--tx-border-color) 65%, transparent);
}

.StoreDetail-HeroBody {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.StoreDetail-HeroTitleRow {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.StoreDetail-HeroTitle {
  margin: 0;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.18;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.StoreDetail-Verified {
  flex-shrink: 0;
  font-size: 18px;
  color: var(--tx-color-primary);
}

.StoreDetail-HeroSubtitle {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.3;
  color: var(--tx-text-color-secondary);
}

.StoreDetail-HeroDesc {
  margin: 4px 0 0;
  font-size: 13.5px;
  line-height: 1.48;
  color: var(--tx-text-color-regular);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.StoreDetail-HeroRightAction {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.StoreDetail-HeroInstallBtn :deep(button) {
  min-width: 84px;
  border-radius: 999px;
}

/* ==================== 2. App Store Horizontal Metrics Strip ==================== */
.StoreDetail-MetricsRail {
  display: flex;
  align-items: stretch;
  overflow-x: auto;
  scrollbar-width: none;
  border-top: 1px solid var(--tx-border-color-lighter);
  border-bottom: 1px solid var(--tx-border-color-lighter);
  padding: 14px 0;

  &::-webkit-scrollbar {
    display: none;
  }
}

.StoreDetail-MetricCell {
  flex: 1 0 112px;
  min-width: 104px;
  padding: 0 14px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  position: relative;
  text-align: center;

  & + &::before {
    content: '';
    position: absolute;
    left: 0;
    top: 14%;
    bottom: 14%;
    width: 1px;
    background: var(--tx-border-color-lighter);
  }
}

.StoreDetail-MetricEyebrow {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--tx-text-color-secondary);
  white-space: nowrap;
}

.StoreDetail-MetricPrimary {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-primary);
  white-space: nowrap;

  &.is-mono {
    font-family: var(--tx-font-mono, ui-monospace, 'SF Mono', monospace);
    font-size: 18px;
  }
}

.StoreDetail-MetricIcon {
  font-size: 20px;
  line-height: 1.15;
  color: var(--tx-text-color-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.StoreDetail-MetricStars {
  display: inline-flex;
  align-items: center;
  gap: 1.5px;
  font-size: 10.5px;
  color: color-mix(in srgb, var(--tx-text-color-secondary) 32%, transparent);

  .is-filled {
    color: var(--tx-text-color-secondary);
  }
}

.StoreDetail-MetricSub {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 1.25;
  color: var(--tx-text-color-secondary);

  &.is-success {
    color: var(--tx-color-success);
  }

  &.is-danger {
    color: var(--tx-color-danger);
  }
}

/* ==================== Notices, Gallery & Platform Row ==================== */
.StoreDetail-Notices {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.StoreDetail-Notice {
  margin: 0;
  padding: 9px 14px;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--tx-text-color-secondary);
  background: var(--tx-fill-color-lighter);
  border: 1px solid var(--tx-border-color-lighter);

  &.is-warning {
    color: var(--tx-color-warning);
    background: color-mix(in srgb, var(--tx-color-warning) 10%, transparent);
    border-color: color-mix(in srgb, var(--tx-color-warning) 28%, transparent);
  }
}

.StoreDetail-GallerySection {
  width: 100%;
  min-width: 0;
}

.StoreDetail-GalleryShot {
  flex: 0 0 clamp(340px, 44vw, 520px);
  aspect-ratio: 16 / 10;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
  box-shadow: 0 10px 26px -18px color-mix(in srgb, var(--tx-text-color-primary) 26%, transparent);

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
}

.StoreDetail-PermissionsRow {
  display: flex;
  align-items: center;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
}

.StoreDetail-PermList {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

/* ==================== 5. Two-Column Description + Right Developer Links ==================== */
.StoreDetail-MainSplit {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 32px;
}

.StoreDetail-ContentCol {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.StoreDetail-SideLinks {
  flex: 0 0 208px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  text-align: right;
  padding-left: 22px;
  border-left: 1px solid var(--tx-border-color-lighter);
}

.StoreDetail-DeveloperLink,
.StoreDetail-DeveloperText {
  display: block;
  width: 100%;
  border: none;
  background: transparent;
  padding: 2px 0 11px;
  border-bottom: 1px solid color-mix(in srgb, var(--tx-border-color-lighter) 85%, transparent);
  font-size: 13.5px;
  font-weight: 600;
  text-align: right;
}

.StoreDetail-DeveloperLink {
  color: var(--tx-color-primary);
  cursor: pointer;

  &:hover {
    text-decoration: underline;
  }
}

.StoreDetail-DeveloperText {
  color: var(--tx-text-color-primary);
}

.StoreDetail-SideLinkItem {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 7px;
  width: 100%;
  border: none;
  background: transparent;
  padding: 10px 0;
  border-bottom: 1px solid color-mix(in srgb, var(--tx-border-color-lighter) 80%, transparent);
  font-size: 13px;
  color: var(--tx-color-primary);
  cursor: pointer;
  transition: opacity 0.15s ease;

  &:last-child {
    border-bottom: none;
  }

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  i {
    flex-shrink: 0;
    font-size: 15px;
  }

  &:hover {
    opacity: 0.78;
  }

  &.is-subtle {
    font-size: 11.5px;
    color: var(--tx-text-color-secondary);

    .is-mono {
      font-family: var(--tx-font-mono, ui-monospace, 'SF Mono', monospace);
    }

    .is-copied {
      color: var(--tx-color-success);
    }
  }
}

/* ==================== README Typography ==================== */
.StoreDetail-ReadmeSection {
  min-width: 0;
}

.readme-state {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.85rem;
  color: var(--tx-text-color-secondary);

  &.error {
    color: var(--tx-color-danger);
  }
}

.StoreDetail-ReadmeSection :deep(.readme-content) {
  line-height: 1.68;
  font-size: 0.885rem;
  color: var(--tx-text-color-primary);
  word-break: break-word;

  h1,
  h2,
  h3,
  h4 {
    margin: 1.15rem 0 0.5rem;
    font-weight: 650;
    color: var(--tx-text-color-primary);
  }

  h1 {
    font-size: 1.15rem;
  }

  h2 {
    font-size: 1.02rem;
  }

  h3 {
    font-size: 0.94rem;
  }

  p {
    margin: 0.45rem 0 0.72rem;
  }

  ul,
  ol {
    margin: 0.45rem 0 0.72rem;
    padding-left: 1.3rem;
  }

  pre {
    padding: 0.75rem 0.9rem;
    border-radius: 10px;
    background: var(--tx-fill-color-lighter);
    border: 1px solid var(--tx-border-color-lighter);
    overflow-x: auto;
    font-size: 0.8rem;
  }

  code {
    font-family: var(--tx-font-mono, ui-monospace, 'SF Mono', monospace);
    font-size: 0.82em;
  }

  img {
    max-width: 100%;
    margin: 0.75rem 0;
    border-radius: 12px;
    border: 1px solid var(--tx-border-color-lighter);
    box-shadow: 0 10px 26px -18px color-mix(in srgb, var(--tx-text-color-primary) 28%, transparent);
    display: block;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    margin: 0.75rem 0 1rem;
    font-size: 0.82rem;
  }

  th,
  td {
    padding: 0.5rem 0.7rem;
    text-align: left;
    border-bottom: 1px solid var(--tx-border-color-lighter);
  }

  th {
    font-weight: 600;
    color: var(--tx-text-color-secondary);
  }
}

/* ==================== Content Packages ==================== */
.StoreDetail-ContentPackages {
  padding-top: 14px;
  border-top: 1px solid var(--tx-border-color-lighter);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.content-section-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;

  h3 {
    margin: 0;
    font-size: 14.5px;
    font-weight: 600;
    color: var(--tx-text-color-primary);
  }

  p {
    margin: 3px 0 0;
    font-size: 12px;
    color: var(--tx-text-color-secondary);
  }
}

.content-state {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--tx-text-color-secondary);

  &.error {
    color: var(--tx-color-danger);
  }
}

.content-package-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.content-package {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--tx-fill-color-lighter);
  border: 1px solid var(--tx-border-color-lighter);
}

.content-package-main {
  min-width: 0;
  flex: 1;
}

.content-package-title-row {
  display: flex;
  align-items: center;
  gap: 8px;

  h4 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--tx-text-color-primary);
  }
}

.content-package-summary {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.content-package-meta {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.content-package-actions {
  flex-shrink: 0;
}

.content-install-error {
  margin: 0;
  font-size: 12px;
  color: var(--tx-color-danger);
}

/* ==================== 6. Bottom Rating Section ==================== */
.StoreDetail-FooterSection {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-top: 18px;
  border-top: 1px solid var(--tx-border-color-lighter);
}

.StoreDetail-RatingBlock {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.StoreDetail-SectionHead {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;

  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--tx-text-color-primary);
  }
}

.rating-meta {
  font-size: 12.5px;
  color: var(--tx-text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.rating-row {
  display: flex;
  align-items: center;
}

.rating-hint,
.rating-error {
  margin: 0;
  font-size: 12px;
}

.rating-hint {
  color: var(--tx-text-color-secondary);
}

.rating-error {
  color: var(--tx-color-danger);
}

@media (max-width: 780px) {
  .StoreDetail-MainSplit {
    flex-direction: column;
    gap: 20px;
  }

  .StoreDetail-SideLinks {
    flex: 1 1 auto;
    width: 100%;
    padding-left: 0;
    padding-top: 12px;
    border-left: none;
    border-top: 1px solid var(--tx-border-color-lighter);
    text-align: left;
  }

  .StoreDetail-DeveloperLink,
  .StoreDetail-DeveloperText {
    text-align: left;
  }

  .StoreDetail-SideLinkItem {
    justify-content: flex-start;
  }
}

@media (prefers-reduced-motion: reduce) {
  .StoreDetail-TopBar,
  .StoreDetail-HeroAurora,
  .StoreDetail-SafeWrap,
  .StoreDetail-CompactTitle,
  .StoreDetail-CircleBtn {
    transition: none;
  }
}
</style>
