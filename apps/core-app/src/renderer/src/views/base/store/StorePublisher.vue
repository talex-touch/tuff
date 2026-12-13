<script setup lang="ts" name="StorePublisher">
import type {
  UserPluginChannel,
  UserPluginRecord,
  UserPluginTimelineEvent
} from '~/composables/store/useUserPlugins'
import type { StorePlugin } from '@talex-touch/utils/store'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxEmptyState } from '@talex-touch/tuffex/empty-state'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxSelect, TxSelectItem } from '@talex-touch/tuffex/select'
import { TxRowSkeleton, TxSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import FlipDialog from '~/components/base/dialog/FlipDialog.vue'
import StoreIcon from '~/components/store/StoreIcon.vue'
import { useUserPlugins } from '~/composables/store/useUserPlugins'
import { getAuthBaseUrl } from '~/modules/auth/auth-env'
import { forTouchTip } from '~/modules/mention/dialog-mention'
import { normalizeStoreIcon } from '~/modules/store/providers/store-icon-normalizer'
import { describeFailure, failureMessage } from '~/utils/failure-text'

type StatusFilter = 'all' | 'approved' | 'pending' | 'draft' | 'rejected'

const { t, locale } = useI18n()
const {
  records,
  stats,
  loading,
  error,
  loadUserPlugins,
  loadPluginTimeline,
  updatePlugin,
  updatePluginStatus,
  previewPackage,
  createPluginWithInitialVersion,
  publishVersion,
  reeditVersion,
  deleteVersion
} = useUserPlugins()

const searchQuery = ref('')
const statusFilter = ref<StatusFilter>('all')
const selected = ref<UserPluginRecord | null>(null)
const detailVisible = ref(false)
const detailSource = ref<HTMLElement | null>(null)
const timeline = ref<UserPluginTimelineEvent[]>([])
const timelineLoading = ref(false)

const TIMELINE_SKELETON_ROWS = 4
const showListSkeleton = useDeferredLoading(
  computed(() => loading.value && records.value.length === 0)
)
const showTimelineSkeleton = useDeferredLoading(timelineLoading)

const actionError = ref<string | null>(null)
const formVisible = ref(false)
const formMode = ref<'create' | 'edit' | 'version' | 'reedit'>('create')
const formSaving = ref(false)
const previewLoading = ref(false)
const previewError = ref<string | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)

const channels: UserPluginChannel[] = ['SNAPSHOT', 'BETA', 'RELEASE']

type PublisherAction = 'load' | 'timeline' | 'preview' | 'submit' | 'status' | 'deleteVersion'

const SIGN_IN_CODES = new Set(['NOT_AUTHENTICATED', 'NO_TOKEN', 'UNAUTHORIZED'])
const HTTP_STATUS_CODE = /^HTTP_ERROR_(\d{3})$/

function publisherFailureReason(failure: unknown): string {
  const message = failureMessage(failure)
  if (!message || message === 'UNKNOWN_ERROR') return ''
  if (SIGN_IN_CODES.has(message)) return t('store.publisher.failures.signInRequired')
  const status = HTTP_STATUS_CODE.exec(message)?.[1]
  if (status) return t('common.failures.httpStatus', { status })
  return describeFailure(message, t, '')
}

function describePublisherFailure(action: PublisherAction, failure: unknown): string {
  const what = t(`store.publisher.failures.${action}`)
  const reason = publisherFailureReason(failure)
  return reason ? t('store.publisher.failures.withReason', { action: what, reason }) : what
}

const loadError = computed(() => (error.value ? describePublisherFailure('load', error.value) : ''))

const form = reactive({
  slug: '',
  name: '',
  summary: '',
  category: 'productivity',
  homepage: '',
  readme: '',
  version: '',
  channel: 'SNAPSHOT' as UserPluginChannel,
  changelog: '',
  packageFile: null as File | null,
  versionId: ''
})

const rejectedCount = computed(
  () => records.value.filter((item) => item.status === 'rejected').length
)

const statusFilterTabs = computed<Array<{ key: StatusFilter; label: string; count: number }>>(
  () => {
    const items: Array<{ key: StatusFilter; label: string; count: number }> = [
      { key: 'all', label: t('store.publisher.total'), count: stats.value.total },
      { key: 'approved', label: t('store.publisher.approved'), count: stats.value.approved },
      { key: 'pending', label: t('store.publisher.pending'), count: stats.value.pending },
      { key: 'draft', label: t('store.publisher.draft'), count: stats.value.draft }
    ]
    if (rejectedCount.value > 0) {
      items.push({
        key: 'rejected',
        label: t('store.publisher.rejected'),
        count: rejectedCount.value
      })
    }
    return items
  }
)

const sortedRecords = computed(() =>
  records.value
    .slice()
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
)

const filteredRecords = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return sortedRecords.value.filter((plugin) => {
    if (statusFilter.value !== 'all' && plugin.status !== statusFilter.value) {
      return false
    }
    if (!q) return true
    return (
      plugin.name.toLowerCase().includes(q) ||
      plugin.slug.toLowerCase().includes(q) ||
      (plugin.summary ?? '').toLowerCase().includes(q) ||
      (plugin.category ?? '').toLowerCase().includes(q)
    )
  })
})

const hasActiveFilter = computed(
  () => statusFilter.value !== 'all' || searchQuery.value.trim().length > 0
)

function clearFilters(): void {
  statusFilter.value = 'all'
  searchQuery.value = ''
}

function toStorePlugin(plugin: UserPluginRecord): StorePlugin {
  const normalizedIcon = normalizeStoreIcon(plugin.iconUrl, getAuthBaseUrl())
  return {
    id: plugin.slug,
    name: plugin.name,
    icon: normalizedIcon.icon,
    iconUrl: normalizedIcon.iconUrl,
    providerId: 'nexus',
    providerName: 'Nexus',
    providerType: 'nexusStore',
    providerTrustLevel: plugin.isOfficial ? 'official' : 'verified',
    trusted: plugin.isOfficial
  }
}

function resetForm(): void {
  form.slug = ''
  form.name = ''
  form.summary = ''
  form.category = 'productivity'
  form.homepage = ''
  form.readme = ''
  form.version = ''
  form.channel = 'SNAPSHOT'
  form.changelog = ''
  form.packageFile = null
  form.versionId = ''
  previewError.value = null
  if (fileInputRef.value) {
    fileInputRef.value.value = ''
  }
}

function formatDate(value?: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString(locale.value, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
}

function formatDateTime(value?: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale.value)
}

function statusTone(status?: string | null): 'success' | 'danger' | 'warning' | 'muted' {
  if (status === 'approved') return 'success'
  if (status === 'rejected') return 'danger'
  if (status === 'pending') return 'warning'
  return 'muted'
}

function statusLabel(status?: string | null): string {
  if (status === 'approved') return t('store.publisher.approved')
  if (status === 'rejected') return t('store.publisher.rejected')
  if (status === 'pending') return t('store.publisher.pending')
  if (status === 'draft') return t('store.publisher.draft')
  return status || '-'
}

function timelineActorLabel(role: UserPluginTimelineEvent['actorRole']): string {
  if (role === 'owner') return t('store.publisher.timelineActors.owner')
  if (role === 'admin') return t('store.publisher.timelineActors.admin')
  if (role === 'system') return t('store.publisher.timelineActors.system')
  return role
}

function timelineEventLabel(item: UserPluginTimelineEvent): string {
  const version =
    typeof item.meta?.version === 'string' && item.meta.version ? item.meta.version : '-'
  switch (item.eventType) {
    case 'plugin.created':
      return t('store.publisher.timelineEvents.pluginCreated')
    case 'plugin.status.changed':
      return t('store.publisher.timelineEvents.pluginStatusChanged')
    case 'version.created':
      return t('store.publisher.timelineEvents.versionCreated', { version })
    case 'version.status.changed':
      return t('store.publisher.timelineEvents.versionStatusChanged', { version })
    case 'version.reedited':
      return t('store.publisher.timelineEvents.versionReedited', { version })
    default:
      return item.eventType
  }
}

function openDetail(plugin: UserPluginRecord, event?: MouseEvent): void {
  selected.value = plugin
  detailSource.value = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
  detailVisible.value = true
  void refreshTimeline(plugin.id)
}

async function refreshTimeline(pluginId: string): Promise<void> {
  timelineLoading.value = true
  try {
    timeline.value = await loadPluginTimeline(pluginId)
  } catch (err) {
    actionError.value = describePublisherFailure('timeline', err)
  } finally {
    timelineLoading.value = false
  }
}

function openCreateForm(): void {
  resetForm()
  formMode.value = 'create'
  formVisible.value = true
}

function openEditForm(plugin: UserPluginRecord): void {
  selected.value = plugin
  resetForm()
  formMode.value = 'edit'
  form.name = plugin.name
  form.summary = plugin.summary
  form.category = plugin.category
  form.homepage = plugin.homepage ?? ''
  form.readme = plugin.readmeMarkdown ?? ''
  formVisible.value = true
}

function openVersionForm(plugin: UserPluginRecord): void {
  selected.value = plugin
  resetForm()
  formMode.value = 'version'
  formVisible.value = true
}

function openReeditForm(
  plugin: UserPluginRecord,
  versionId: string,
  changelog?: string | null
): void {
  selected.value = plugin
  resetForm()
  formMode.value = 'reedit'
  form.versionId = versionId
  form.changelog = changelog ?? ''
  formVisible.value = true
}

function triggerFilePick(): void {
  fileInputRef.value?.click()
}

async function handlePackageChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  form.packageFile = file
  previewError.value = null
  if (!file) return
  previewLoading.value = true
  try {
    const result = await previewPackage(file)
    const manifest = result.manifest ?? {}
    if (typeof manifest.id === 'string' && !form.slug) form.slug = manifest.id
    if (typeof manifest.name === 'string' && !form.name) form.name = manifest.name
    if (typeof manifest.description === 'string' && !form.summary)
      form.summary = manifest.description
    if (typeof manifest.homepage === 'string' && !form.homepage) form.homepage = manifest.homepage
    if (typeof manifest.version === 'string' && !form.version) form.version = manifest.version
    if (typeof manifest.category === 'string') form.category = manifest.category
    if (typeof manifest.changelog === 'string' && !form.changelog)
      form.changelog = manifest.changelog
    if (result.readmeMarkdown && !form.readme) form.readme = result.readmeMarkdown
  } catch (err) {
    previewError.value = describePublisherFailure('preview', err)
  } finally {
    previewLoading.value = false
  }
}

function validateMetadataFields(): string | null {
  if (!form.name.trim()) return t('store.publisher.validation.nameRequired')
  if (!form.summary.trim()) return t('store.publisher.validation.summaryRequired')
  if (!form.category.trim()) return t('store.publisher.validation.categoryRequired')
  if (!form.readme.trim()) return t('store.publisher.validation.readmeRequired')
  return null
}

function validateForm(): string | null {
  if (formMode.value !== 'edit' && !form.packageFile) {
    return t('store.publisher.validation.packageRequired')
  }
  if (formMode.value === 'create') {
    if (!form.slug.trim()) return t('store.publisher.validation.slugRequired')
    const metadataReason = validateMetadataFields()
    if (metadataReason) return metadataReason
  }
  if (formMode.value === 'edit') {
    const metadataReason = validateMetadataFields()
    if (metadataReason) return metadataReason
  }
  if (formMode.value !== 'edit' && formMode.value !== 'reedit' && !form.version.trim()) {
    return t('store.publisher.validation.versionRequired')
  }
  if (formMode.value !== 'edit' && !form.changelog.trim()) {
    return t('store.publisher.validation.changelogRequired')
  }
  return null
}

async function submitForm(): Promise<void> {
  const invalidReason = validateForm()
  if (invalidReason) {
    previewError.value = invalidReason
    return
  }
  formSaving.value = true
  previewError.value = null
  try {
    if (formMode.value === 'edit' && selected.value) {
      const updated = await updatePlugin({
        pluginId: selected.value.id,
        name: form.name.trim(),
        summary: form.summary.trim(),
        category: form.category.trim(),
        homepage: form.homepage.trim() || undefined,
        readme: form.readme.trim()
      })
      selected.value = updated
    } else if (formMode.value === 'create') {
      await createPluginWithInitialVersion({
        slug: form.slug.trim(),
        name: form.name.trim(),
        summary: form.summary.trim(),
        category: form.category.trim(),
        homepage: form.homepage.trim() || undefined,
        readme: form.readme.trim(),
        packageFile: form.packageFile!,
        initialVersion: form.version.trim(),
        initialChannel: form.channel,
        initialChangelog: form.changelog.trim() || `Initial release v${form.version.trim()}`
      })
    } else if (formMode.value === 'reedit' && selected.value) {
      await reeditVersion({
        pluginId: selected.value.id,
        versionId: form.versionId,
        changelog: form.changelog.trim(),
        packageFile: form.packageFile!
      })
    } else if (selected.value) {
      await publishVersion({
        pluginId: selected.value.id,
        version: form.version.trim(),
        channel: form.channel,
        changelog: form.changelog.trim(),
        packageFile: form.packageFile!
      })
    }
    formVisible.value = false
    resetForm()
  } catch (err) {
    previewError.value = describePublisherFailure('submit', err)
  } finally {
    formSaving.value = false
  }
}

async function setStatus(plugin: UserPluginRecord, status: 'draft' | 'pending'): Promise<void> {
  actionError.value = null
  try {
    await updatePluginStatus(plugin.id, status)
    if (selected.value?.id === plugin.id) selected.value.status = status
  } catch (err) {
    actionError.value = describePublisherFailure('status', err)
  }
}

async function handleDeleteVersion(plugin: UserPluginRecord, versionId: string): Promise<void> {
  let confirmed = false
  await forTouchTip(
    t('store.publisher.deleteVersionConfirmTitle'),
    t('store.publisher.deleteVersionConfirmMessage'),
    [
      { content: t('common.cancel'), type: 'info', onClick: () => true },
      {
        content: t('common.confirm'),
        type: 'error',
        onClick: () => {
          confirmed = true
          return true
        }
      }
    ]
  )
  if (!confirmed) return

  actionError.value = null
  try {
    await deleteVersion(plugin.id, versionId)
    selected.value = records.value.find((item) => item.id === plugin.id) ?? selected.value
  } catch (err) {
    actionError.value = describePublisherFailure('deleteVersion', err)
  }
}

function openInNexus(plugin?: UserPluginRecord | null): void {
  const suffix = plugin ? `?query=${encodeURIComponent(plugin.slug)}` : ''
  window.open(`${getAuthBaseUrl()}/dashboard/assets${suffix}`, '_blank', 'noopener,noreferrer')
}

onMounted(() => {
  void loadUserPlugins()
})
</script>

<template>
  <section class="StorePublisher">
    <div class="StorePublisher-Inner">
      <!-- Compact Header -->
      <header class="StorePublisher-Header">
        <div class="StorePublisher-Heading">
          <h2>{{ t('store.publisher.title') }}</h2>
          <p>{{ t('store.publisher.subtitle') }}</p>
        </div>
        <div class="StorePublisher-Actions">
          <TxButton size="sm" variant="flat" :loading="loading" @click="loadUserPlugins()">
            <i v-if="!loading" class="i-ri-refresh-line" aria-hidden="true" />
            <span>{{ t('store.refresh') }}</span>
          </TxButton>
          <TxButton size="sm" variant="primary" @click="openCreateForm">
            <i class="i-ri-upload-cloud-2-line" aria-hidden="true" />
            <span>{{ t('store.publisher.newPlugin') }}</span>
          </TxButton>
        </div>
      </header>

      <!-- Compact Filter & Search Toolbar (replaces bloated stat cards) -->
      <div class="StorePublisher-Toolbar">
        <div
          class="StorePublisher-FilterBar"
          role="tablist"
          :aria-label="t('store.publisher.title')"
        >
          <button
            v-for="tab in statusFilterTabs"
            :key="tab.key"
            type="button"
            role="tab"
            :aria-selected="statusFilter === tab.key"
            class="StorePublisher-FilterChip"
            :class="{ 'is-active': statusFilter === tab.key }"
            @click="statusFilter = tab.key"
          >
            <span>{{ tab.label }}</span>
            <span class="StorePublisher-FilterCount">{{ tab.count }}</span>
          </button>
        </div>

        <div class="StorePublisher-SearchWrap">
          <TxInput
            v-model="searchQuery"
            size="sm"
            clearable
            :placeholder="t('store.publisher.searchPlaceholder')"
          >
            <template #prefix>
              <i class="i-ri-search-line StorePublisher-SearchIcon" aria-hidden="true" />
            </template>
          </TxInput>
        </div>
      </div>

      <!-- Error Banners -->
      <div v-if="loadError || actionError" class="StorePublisher-Alert" role="alert">
        <i class="i-ri-error-warning-line" aria-hidden="true" />
        <span>{{ loadError || actionError }}</span>
      </div>

      <!-- Loading Skeleton -->
      <div v-if="showListSkeleton" class="StorePublisher-Surface is-padded" aria-hidden="true">
        <TxRowSkeleton :rows="5" leading trailing title-width="34%" />
      </div>

      <!-- Empty States -->
      <div v-else-if="!records.length && !loading" class="StorePublisher-Surface is-empty">
        <TxEmptyState preset="no-data" size="sm" :title="t('store.publisher.empty')">
          <template #actions>
            <TxButton size="sm" variant="primary" @click="openCreateForm">
              <i class="i-ri-upload-cloud-2-line" aria-hidden="true" />
              <span>{{ t('store.publisher.newPlugin') }}</span>
            </TxButton>
          </template>
        </TxEmptyState>
      </div>

      <div v-else-if="!filteredRecords.length" class="StorePublisher-Surface is-empty">
        <TxEmptyState
          preset="search-empty"
          size="sm"
          :title="t('store.publisher.filterEmpty')"
          :description="t('store.publisher.filterEmptyDesc')"
        >
          <template v-if="hasActiveFilter" #actions>
            <TxButton size="sm" variant="flat" @click="clearFilters">
              {{ t('store.publisher.clearFilters') }}
            </TxButton>
          </template>
        </TxEmptyState>
      </div>

      <!-- Unified Plugin List Surface -->
      <div v-else class="StorePublisher-Surface">
        <article
          v-for="plugin in filteredRecords"
          :key="plugin.id"
          class="StorePublisher-Row"
          @click="openDetail(plugin, $event)"
        >
          <StoreIcon
            class="StorePublisher-RowIcon"
            :item="toStorePlugin(plugin)"
            :box-size="38"
            :size="20"
          />

          <div class="StorePublisher-RowBody">
            <div class="StorePublisher-RowTop">
              <h3 class="StorePublisher-RowName" :title="plugin.name">{{ plugin.name }}</h3>
              <TxStatusBadge
                size="sm"
                :status="statusTone(plugin.status)"
                :text="statusLabel(plugin.status)"
              />
              <span v-if="plugin.latestVersion" class="StorePublisher-VersionPill">
                v{{ plugin.latestVersion.version }}
              </span>
            </div>

            <p class="StorePublisher-RowSummary" :title="plugin.summary || plugin.slug">
              {{ plugin.summary || plugin.slug }}
            </p>

            <div class="StorePublisher-RowMeta">
              <span class="StorePublisher-CategoryText">{{ plugin.category }}</span>
              <span class="StorePublisher-MetaDot" aria-hidden="true">·</span>
              <span class="StorePublisher-MetaItem">
                <i class="i-ri-download-2-line" aria-hidden="true" />
                <span>{{
                  t('store.publisher.installs', { count: plugin.installs }, plugin.installs)
                }}</span>
              </span>
              <span class="StorePublisher-MetaDot" aria-hidden="true">·</span>
              <span class="StorePublisher-MetaItem" :title="formatDateTime(plugin.updatedAt)">
                {{ formatDate(plugin.updatedAt) }}
              </span>
            </div>
          </div>

          <div class="StorePublisher-RowActions" @click.stop>
            <TxButton size="sm" variant="flat" @click="openDetail(plugin, $event)">
              {{ t('store.publisher.details') }}
            </TxButton>
            <TxButton size="sm" variant="flat" @click="openVersionForm(plugin)">
              {{ t('store.publisher.publishVersion') }}
            </TxButton>
          </div>
        </article>
      </div>
    </div>

    <!-- Detail Dialog -->
    <FlipDialog v-model="detailVisible" :reference="detailSource" size="lg">
      <template #header-display>
        <div v-if="selected" class="StorePublisher-DialogHead">
          <StoreIcon :item="toStorePlugin(selected)" :box-size="34" :size="18" />
          <div class="StorePublisher-DialogHeadCopy">
            <div class="StorePublisher-DialogHeadTitle">
              <h3>{{ selected.name }}</h3>
              <TxStatusBadge
                size="sm"
                :status="statusTone(selected.status)"
                :text="statusLabel(selected.status)"
              />
            </div>
            <p>{{ selected.slug }}</p>
          </div>
        </div>
      </template>

      <template #default>
        <div v-if="selected" class="StorePublisher-Detail">
          <div class="StorePublisher-DetailActions">
            <TxButton
              v-if="selected.status === 'draft' || selected.status === 'rejected'"
              size="sm"
              variant="primary"
              @click="setStatus(selected, 'pending')"
            >
              {{ t('store.publisher.submitReview') }}
            </TxButton>
            <TxButton
              v-if="selected.status === 'pending'"
              size="sm"
              variant="flat"
              @click="setStatus(selected, 'draft')"
            >
              {{ t('store.publisher.withdrawReview') }}
            </TxButton>
            <TxButton size="sm" variant="flat" @click="openVersionForm(selected)">
              {{ t('store.publisher.publishVersion') }}
            </TxButton>
            <TxButton size="sm" variant="flat" @click="openEditForm(selected)">
              {{ t('store.publisher.editMetadata') }}
            </TxButton>
            <TxButton size="sm" variant="flat" @click="openInNexus(selected)">
              <i class="i-ri-external-link-line" aria-hidden="true" />
              <span>{{ t('store.publisher.openNexus') }}</span>
            </TxButton>
          </div>

          <section class="StorePublisher-DetailSection">
            <h4>{{ t('store.publisher.versions') }}</h4>
            <div v-if="selected.versions?.length" class="StorePublisher-SubList">
              <div
                v-for="version in selected.versions"
                :key="version.id"
                class="StorePublisher-VersionRow"
              >
                <div class="StorePublisher-VersionMain">
                  <div class="StorePublisher-VersionTop">
                    <span class="StorePublisher-VersionCode">v{{ version.version }}</span>
                    <TxTag :label="version.channel" size="sm" />
                    <TxStatusBadge
                      size="sm"
                      :status="statusTone(version.status)"
                      :text="statusLabel(version.status)"
                    />
                    <span class="StorePublisher-VersionDate">{{
                      formatDateTime(version.createdAt)
                    }}</span>
                  </div>
                  <p v-if="version.rejectReason" class="StorePublisher-RejectReason">
                    {{ version.rejectReason }}
                  </p>
                </div>
                <div class="StorePublisher-VersionBtns">
                  <TxButton
                    v-if="version.status === 'rejected'"
                    size="sm"
                    variant="flat"
                    @click="openReeditForm(selected, version.id, version.changelog)"
                  >
                    {{ t('store.publisher.reeditVersion') }}
                  </TxButton>
                  <TxButton
                    v-if="version.status !== 'approved'"
                    size="sm"
                    variant="flat"
                    @click="handleDeleteVersion(selected, version.id)"
                  >
                    {{ t('store.publisher.deleteVersion') }}
                  </TxButton>
                </div>
              </div>
            </div>
            <p v-else class="StorePublisher-Muted">{{ t('store.publisher.noVersions') }}</p>
          </section>

          <section class="StorePublisher-DetailSection">
            <h4>{{ t('store.publisher.timeline') }}</h4>
            <div v-if="showTimelineSkeleton" class="StorePublisher-SubList" aria-hidden="true">
              <div v-for="i in TIMELINE_SKELETON_ROWS" :key="i" class="StorePublisher-TimelineRow">
                <TxSkeleton :width="120" :height="13" :radius="4" />
                <TxSkeleton :width="160" :height="11" :radius="4" />
              </div>
            </div>
            <div v-else class="StorePublisher-SubList">
              <div v-for="item in timeline" :key="item.id" class="StorePublisher-TimelineRow">
                <div class="StorePublisher-TimelineHead">
                  <span class="StorePublisher-TimelineEvent">{{ timelineEventLabel(item) }}</span>
                  <span class="StorePublisher-TimelineTime">{{
                    formatDateTime(item.createdAt)
                  }}</span>
                </div>
                <div class="StorePublisher-TimelineMeta">
                  <span>{{ timelineActorLabel(item.actorRole) }}</span>
                  <span aria-hidden="true">·</span>
                  <span>{{ statusLabel(item.fromStatus) }} → {{ statusLabel(item.toStatus) }}</span>
                </div>
                <p v-if="item.reason" class="StorePublisher-TimelineReason">{{ item.reason }}</p>
              </div>
            </div>
          </section>
        </div>
      </template>
    </FlipDialog>

    <!-- Create / Edit / Publish Form Dialog -->
    <FlipDialog
      v-model="formVisible"
      size="lg"
      :header-title="
        formMode === 'create'
          ? t('store.publisher.newPlugin')
          : formMode === 'edit'
            ? t('store.publisher.editMetadata')
            : formMode === 'reedit'
              ? t('store.publisher.reeditVersion')
              : t('store.publisher.publishVersion')
      "
    >
      <template #default>
        <form class="StorePublisher-Form" @submit.prevent="submitForm">
          <div v-if="formMode !== 'edit'" class="StorePublisher-Field">
            <span class="StorePublisher-Label">.tpex</span>
            <input
              ref="fileInputRef"
              class="StorePublisher-FileInput"
              type="file"
              accept=".tpex"
              @change="handlePackageChange"
            />
            <button type="button" class="StorePublisher-DropBtn" @click="triggerFilePick">
              <i class="i-ri-file-zip-line" aria-hidden="true" />
              <span class="StorePublisher-DropText">
                {{ form.packageFile ? form.packageFile.name : t('store.publisher.selectPackage') }}
              </span>
              <span v-if="form.packageFile" class="StorePublisher-DropReplace">
                {{ t('store.publisher.replacePackage') }}
              </span>
            </button>
          </div>

          <p v-if="previewLoading" class="StorePublisher-Muted">
            {{ t('store.publisher.previewing') }}
          </p>
          <div v-if="previewError" class="StorePublisher-Alert" role="alert">
            <i class="i-ri-error-warning-line" aria-hidden="true" />
            <span>{{ previewError }}</span>
          </div>

          <template v-if="formMode === 'create' || formMode === 'edit'">
            <div class="StorePublisher-FormGrid">
              <div v-if="formMode === 'create'" class="StorePublisher-Field">
                <label class="StorePublisher-Label">Slug</label>
                <TxInput v-model="form.slug" size="sm" placeholder="com.example.plugin" />
              </div>
              <div class="StorePublisher-Field">
                <label class="StorePublisher-Label">{{ t('store.publisher.name') }}</label>
                <TxInput v-model="form.name" size="sm" :placeholder="t('store.publisher.name')" />
              </div>
              <div class="StorePublisher-Field">
                <label class="StorePublisher-Label">{{ t('store.publisher.category') }}</label>
                <TxInput
                  v-model="form.category"
                  size="sm"
                  :placeholder="t('store.publisher.category')"
                />
              </div>
              <div class="StorePublisher-Field">
                <label class="StorePublisher-Label">{{ t('store.publisher.homepage') }}</label>
                <TxInput v-model="form.homepage" size="sm" placeholder="https://" />
              </div>
            </div>

            <div class="StorePublisher-Field">
              <label class="StorePublisher-Label">{{ t('store.publisher.summary') }}</label>
              <TxInput
                v-model="form.summary"
                size="sm"
                :placeholder="t('store.publisher.summary')"
              />
            </div>

            <div class="StorePublisher-Field">
              <label class="StorePublisher-Label">README</label>
              <textarea
                v-model="form.readme"
                class="StorePublisher-Textarea"
                placeholder="README (Markdown)"
                rows="5"
              />
            </div>
          </template>

          <div v-if="formMode !== 'reedit' && formMode !== 'edit'" class="StorePublisher-FormGrid">
            <div class="StorePublisher-Field">
              <label class="StorePublisher-Label">Version</label>
              <TxInput v-model="form.version" size="sm" placeholder="1.0.0" />
            </div>
            <div class="StorePublisher-Field">
              <label class="StorePublisher-Label">{{ t('store.publisher.channel') }}</label>
              <TxSelect v-model="form.channel" class="w-full">
                <TxSelectItem
                  v-for="channel in channels"
                  :key="channel"
                  :value="channel"
                  :label="channel"
                />
              </TxSelect>
            </div>
          </div>

          <div v-if="formMode !== 'edit'" class="StorePublisher-Field">
            <label class="StorePublisher-Label">{{ t('store.publisher.changelog') }}</label>
            <textarea
              v-model="form.changelog"
              class="StorePublisher-Textarea"
              :placeholder="t('store.publisher.changelog')"
              rows="4"
            />
          </div>

          <div class="StorePublisher-FormActions">
            <TxButton native-type="button" size="sm" variant="flat" @click="formVisible = false">
              {{ t('common.cancel') }}
            </TxButton>
            <TxButton
              native-type="submit"
              size="sm"
              variant="primary"
              :loading="formSaving"
              :disabled="formSaving || previewLoading"
            >
              {{ t('store.publisher.submit') }}
            </TxButton>
          </div>
        </form>
      </template>
    </FlipDialog>
  </section>
</template>

<style scoped lang="scss">
.StorePublisher {
  height: 100%;
  overflow-y: auto;
  padding: 16px 22px 28px;
  box-sizing: border-box;
}

.StorePublisher-Inner {
  max-width: 980px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.StorePublisher-Header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.StorePublisher-Heading {
  min-width: 0;

  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--tx-text-color-primary);
  }

  p {
    margin: 3px 0 0;
    font-size: 12px;
    line-height: 1.45;
    color: var(--tx-text-color-secondary);
  }
}

.StorePublisher-Actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.StorePublisher-Toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.StorePublisher-FilterBar {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: var(--tx-fill-color-lighter);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
}

.StorePublisher-FilterChip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--tx-text-color-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;

  &:hover:not(.is-active) {
    color: var(--tx-text-color-primary);
    background: color-mix(in srgb, var(--tx-fill-color) 60%, transparent);
  }

  &.is-active {
    background: var(--tx-bg-color-overlay);
    color: var(--tx-text-color-primary);
    box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 1px;
  }
}

.StorePublisher-FilterCount {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-placeholder);

  .is-active & {
    color: var(--tx-text-color-secondary);
  }
}

.StorePublisher-SearchWrap {
  width: 220px;
  max-width: 100%;
  flex-shrink: 0;
}

.StorePublisher-SearchIcon {
  font-size: 14px;
  color: var(--tx-text-color-placeholder);
}

.StorePublisher-Alert {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--tx-color-danger) 10%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-danger) 28%, transparent);
  color: var(--tx-color-danger);
  font-size: 12.5px;
  line-height: 1.4;
}

.StorePublisher-Surface {
  border-radius: 12px;
  background: var(--tx-bg-color-overlay);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  overflow: hidden;

  &.is-padded {
    padding: 12px 16px;
  }

  &.is-empty {
    padding: 36px 20px;
  }
}

.StorePublisher-Row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  cursor: pointer;

  & + & {
    border-top: 1px solid var(--tx-border-color-extra-light);
  }

  &:hover {
    background: color-mix(in srgb, var(--tx-fill-color-lighter) 72%, transparent);
  }
}

.StorePublisher-RowIcon {
  flex-shrink: 0;
}

.StorePublisher-RowBody {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.StorePublisher-RowTop {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.StorePublisher-RowName {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.StorePublisher-VersionPill {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-secondary);
  font-family: var(--tx-font-mono, ui-monospace, 'SF Mono', monospace);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.StorePublisher-RowSummary {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--tx-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.StorePublisher-RowMeta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11.5px;
  line-height: 1.3;
  color: var(--tx-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}

.StorePublisher-CategoryText {
  color: var(--tx-text-color-secondary);
  font-weight: 500;
}

.StorePublisher-MetaDot {
  opacity: 0.55;
}

.StorePublisher-MetaItem {
  display: inline-flex;
  align-items: center;
  gap: 3px;

  i {
    font-size: 12px;
  }
}

.StorePublisher-RowActions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* ==================== Detail & Form Dialogs ==================== */
.StorePublisher-DialogHead {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.StorePublisher-DialogHeadCopy {
  min-width: 0;

  h3 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    color: var(--tx-text-color-primary);
  }

  p {
    margin: 2px 0 0;
    font-size: 12px;
    font-family: var(--tx-font-mono, ui-monospace, 'SF Mono', monospace);
    color: var(--tx-text-color-secondary);
  }
}

.StorePublisher-DialogHeadTitle {
  display: flex;
  align-items: center;
  gap: 8px;
}

.StorePublisher-Detail {
  width: min(740px, 86vw);
  max-height: 76vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 2px;
}

.StorePublisher-DetailActions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.StorePublisher-DetailSection {
  border-radius: 12px;
  padding: 12px 14px;
  background: var(--tx-bg-color-page);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);

  h4 {
    margin: 0 0 10px;
    font-size: 13px;
    font-weight: 600;
    color: var(--tx-text-color-primary);
  }
}

.StorePublisher-SubList {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.StorePublisher-VersionRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--tx-bg-color-overlay);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-extra-light);
}

.StorePublisher-VersionMain {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.StorePublisher-VersionTop {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.StorePublisher-VersionCode {
  font-family: var(--tx-font-mono, ui-monospace, 'SF Mono', monospace);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.StorePublisher-VersionDate {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-secondary);
}

.StorePublisher-RejectReason {
  margin: 0;
  font-size: 12px;
  color: var(--tx-color-danger);
}

.StorePublisher-VersionBtns {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.StorePublisher-TimelineRow {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--tx-bg-color-overlay);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-extra-light);
}

.StorePublisher-TimelineHead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.StorePublisher-TimelineEvent {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.StorePublisher-TimelineTime {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-placeholder);
}

.StorePublisher-TimelineMeta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--tx-text-color-secondary);
}

.StorePublisher-TimelineReason {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--tx-text-color-regular);
}

.StorePublisher-Muted {
  margin: 0;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.StorePublisher-Form {
  width: min(640px, 86vw);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.StorePublisher-FormGrid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.StorePublisher-Field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.StorePublisher-Label {
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-secondary);
}

.StorePublisher-FileInput {
  display: none;
}

.StorePublisher-DropBtn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 40px;
  padding: 8px 12px;
  border: 1px dashed var(--tx-border-color);
  border-radius: 10px;
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-primary);
  font-size: 12.5px;
  cursor: pointer;

  i {
    font-size: 16px;
    color: var(--tx-color-primary);
    flex-shrink: 0;
  }

  &:hover {
    border-color: var(--tx-color-primary);
    background: var(--tx-fill-color-light);
  }
}

.StorePublisher-DropText {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.StorePublisher-DropReplace {
  flex-shrink: 0;
  font-size: 11.5px;
  color: var(--tx-color-primary);
}

.StorePublisher-Textarea {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  background: var(--tx-bg-color);
  color: var(--tx-text-color-primary);
  font-size: 12.5px;
  line-height: 1.5;
  resize: vertical;
  box-sizing: border-box;

  &:focus {
    outline: none;
    border-color: var(--tx-color-primary);
  }
}

.StorePublisher-FormActions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

@media (max-width: 680px) {
  .StorePublisher-Row {
    flex-wrap: wrap;
  }

  .StorePublisher-RowActions {
    width: 100%;
    justify-content: flex-end;
  }

  .StorePublisher-FormGrid {
    grid-template-columns: 1fr;
  }
}
</style>
