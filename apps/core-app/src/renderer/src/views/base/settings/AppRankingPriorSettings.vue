<script lang="ts">
export type AppPriorCatalogActionOutcome =
  | 'activated'
  | 'no-update'
  | 'not-modified'
  | 'update-available'
  | 'rolled-back'
  | 'failed'

export interface AppPriorCatalogActionResult {
  outcome: AppPriorCatalogActionOutcome
  errorCode?: string | null
}

export interface AppPriorCatalogActions {
  checkAndSync?: () => Promise<AppPriorCatalogActionResult>
  rollbackToBuiltin?: () => Promise<AppPriorCatalogActionResult>
}
</script>

<script setup lang="ts" name="AppRankingPriorSettings">
import type {
  AppSearchRankingRegion,
  AppSearchRankingSettings
} from '@talex-touch/utils/common/storage/entity/app-settings'
import type { AppRegionBucket, UserPersonaId } from '@talex-touch/utils/search'
import type { TuffEvent } from '@talex-touch/utils/transport'
import type { SearchRankingProfileSnapshot } from '@talex-touch/utils/transport/events/types/search-ranking'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxSelectItem } from '@talex-touch/tuffex/select'
import { TxRowSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { TxTag } from '@talex-touch/tuffex/tag'
import {
  MAX_APP_SEARCH_RANKING_PERSONAS,
  normalizeAppSearchRankingRegion,
  normalizeAppSearchRankingSettings
} from '@talex-touch/utils/common/storage/entity/app-settings'
import { APP_REGION_BUCKETS, USER_PERSONA_IDS } from '@talex-touch/utils/search'
import { isTuffEvent, useTuffTransport } from '@talex-touch/utils/transport'
import { CatalogEvents, SearchRankingEvents } from '@talex-touch/utils/transport/events'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import TuffBlockSelect from '~/components/tuff/TuffBlockSelect.vue'
import TuffBlockSlot from '~/components/tuff/TuffBlockSlot.vue'
import TuffBlockSwitch from '~/components/tuff/TuffBlockSwitch.vue'
import TuffGroupBlock from '~/components/tuff/TuffGroupBlock.vue'
import { appSetting } from '~/modules/storage/app-storage'

const props = withDefaults(
  defineProps<{
    catalogActions?: AppPriorCatalogActions
  }>(),
  {
    catalogActions: undefined
  }
)

type PendingAction =
  | 'load'
  | 'priorEnabled'
  | 'region'
  | 'personas'
  | 'catalogAutoUpdate'
  | 'check'
  | 'rollback'
  | null

interface DynamicCatalogAppPriorEvents {
  sync?: TuffEvent<void, { outcome?: string; errorCode?: string | null }>
  rollback?: TuffEvent<{ reason?: 'manual' }, { outcome?: string; errorCode?: string | null }>
}

const REGION_OPTIONS: readonly AppRegionBucket[] = [
  'CN',
  'HK_TW',
  'US_GLOBAL',
  'JP',
  'KR',
  'EU',
  'GLOBAL'
]
const VALID_REGION_SET: ReadonlySet<string> = new Set(APP_REGION_BUCKETS)

const { t, locale } = useI18n()
const transport = useTuffTransport()

const profile = ref<SearchRankingProfileSnapshot | null>(null)
const fallbackSettings = ref<AppSearchRankingSettings>(
  normalizeAppSearchRankingSettings(appSetting.search?.ranking)
)
const initialLoading = ref(true)
const showSkeleton = useDeferredLoading(initialLoading)
const loadFailed = ref(false)
const pendingAction = ref<PendingAction>(null)
let disposed = false

const settings = computed<AppSearchRankingSettings>(() => {
  if (profile.value) {
    return normalizeAppSearchRankingSettings(profile.value.settings)
  }
  return fallbackSettings.value
})

const controlsDisabled = computed(() => initialLoading.value || pendingAction.value !== null)
const isAutoPersona = computed(() => settings.value.personas.length === 0)
const isRemoteCatalog = computed(() => profile.value?.catalog.source === 'remote')

const timeFormat = computed(
  () =>
    new Intl.DateTimeFormat(locale.value, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
)

function getRegionLabel(bucket: AppRegionBucket): string {
  switch (bucket) {
    case 'CN':
      return t('settingAppRanking.region.options.CN')
    case 'HK_TW':
      return t('settingAppRanking.region.options.HK_TW')
    case 'US_GLOBAL':
      return t('settingAppRanking.region.options.US_GLOBAL')
    case 'JP':
      return t('settingAppRanking.region.options.JP')
    case 'KR':
      return t('settingAppRanking.region.options.KR')
    case 'EU':
      return t('settingAppRanking.region.options.EU')
    case 'GLOBAL':
      return t('settingAppRanking.region.options.GLOBAL')
  }
}

function getPersonaLabel(persona: UserPersonaId): string {
  switch (persona) {
    case 'general':
      return t('settingAppRanking.persona.options.general')
    case 'developer':
      return t('settingAppRanking.persona.options.developer')
    case 'designer':
      return t('settingAppRanking.persona.options.designer')
    case 'product_ops':
      return t('settingAppRanking.persona.options.product_ops')
    case 'creator':
      return t('settingAppRanking.persona.options.creator')
    case 'student_researcher':
      return t('settingAppRanking.persona.options.student_researcher')
    case 'gamer_entertainment':
      return t('settingAppRanking.persona.options.gamer_entertainment')
  }
}

function formatReadableList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  try {
    return new Intl.ListFormat(locale.value, { style: 'short', type: 'conjunction' }).format(items)
  } catch {
    return items.join(' · ')
  }
}

const autoRegionOptionLabel = computed(() => {
  const detected = profile.value?.detectedRegion
  if (!detected || !VALID_REGION_SET.has(detected)) {
    return t('settingAppRanking.region.auto')
  }
  return t('settingAppRanking.region.autoWithDetected', {
    region: getRegionLabel(detected)
  })
})

const regionDescription = computed(() => {
  const mix = profile.value?.effectiveRegionMix
  if (!mix) return t('settingAppRanking.region.description')
  const parts = Object.entries(mix)
    .filter(
      (entry): entry is [AppRegionBucket, number] =>
        VALID_REGION_SET.has(entry[0]) &&
        typeof entry[1] === 'number' &&
        Number.isFinite(entry[1]) &&
        entry[1] > 0
    )
    .sort((a, b) => b[1] - a[1])
    .map(([bucket, weight]) => `${getRegionLabel(bucket)} ${Math.round(weight * 100)}%`)

  if (parts.length === 0) return t('settingAppRanking.region.description')
  return t('settingAppRanking.region.descriptionWithMix', {
    mix: parts.join(' · ')
  })
})

const personaDescription = computed(() => {
  const selectedCount = settings.value.personas.length
  if (selectedCount > 0) {
    return t('settingAppRanking.persona.descriptionExplicit', {
      count: selectedCount,
      max: MAX_APP_SEARCH_RANKING_PERSONAS
    })
  }

  const detected = profile.value?.detectedPersonas ?? []
  if (detected.length > 0) {
    return t('settingAppRanking.persona.descriptionDetected', {
      personas: formatReadableList(detected.map((persona) => getPersonaLabel(persona))),
      max: MAX_APP_SEARCH_RANKING_PERSONAS
    })
  }

  return t('settingAppRanking.persona.descriptionAuto', {
    max: MAX_APP_SEARCH_RANKING_PERSONAS
  })
})

const catalogSourceBadge = computed(() => {
  if (pendingAction.value === 'check') {
    return {
      label: t('settingAppRanking.catalog.badge.checking'),
      variant: 'outline' as const
    }
  }
  const catalog = profile.value?.catalog
  if (!catalog) return null
  if (catalog.source === 'remote') {
    return {
      label: t('settingAppRanking.catalog.badge.remote'),
      variant: 'soft' as const
    }
  }
  return {
    label: t('settingAppRanking.catalog.badge.builtin'),
    variant: 'outline' as const
  }
})

const catalogDescription = computed(() => {
  const catalog = profile.value?.catalog
  if (!catalog) {
    return loadFailed.value
      ? t('settingAppRanking.catalog.unavailable')
      : t('settingAppRanking.catalog.loading')
  }

  const parts: string[] = [
    t('settingAppRanking.catalog.version', {
      version: catalog.version,
      revision: catalog.revision
    }),
    t('settingAppRanking.catalog.matchedApps', {
      matched: catalog.matchedAppCount,
      total: catalog.totalAppCount
    })
  ]

  if (catalog.lastReviewedAt) {
    parts.push(t('settingAppRanking.catalog.lastReviewed', { date: catalog.lastReviewedAt }))
  }

  if (typeof catalog.lastCheckedAt === 'number' && Number.isFinite(catalog.lastCheckedAt)) {
    parts.push(
      t('settingAppRanking.catalog.lastChecked', {
        time: timeFormat.value.format(catalog.lastCheckedAt)
      })
    )
  } else {
    parts.push(t('settingAppRanking.catalog.neverChecked'))
  }

  return parts.join(' · ')
})

function isPersonaSelected(persona: UserPersonaId): boolean {
  return settings.value.personas.includes(persona)
}

function isPersonaDisabled(persona: UserPersonaId): boolean {
  if (controlsDisabled.value || !settings.value.priorEnabled) return true
  if (isPersonaSelected(persona)) return false
  return settings.value.personas.length >= MAX_APP_SEARCH_RANKING_PERSONAS
}

function applyProfileSnapshot(snapshot: SearchRankingProfileSnapshot): void {
  const normalizedSettings = normalizeAppSearchRankingSettings(snapshot.settings)
  profile.value = {
    ...snapshot,
    settings: normalizedSettings
  }
  fallbackSettings.value = normalizedSettings
  loadFailed.value = false
}

function resolveCatalogAppPriorEvents(): DynamicCatalogAppPriorEvents | null {
  const catalogRecord = CatalogEvents as unknown as Record<string, unknown>
  const appPrior = catalogRecord.appPrior
  if (!appPrior || typeof appPrior !== 'object') return null
  const record = appPrior as Record<string, unknown>
  const syncEvent = isTuffEvent(record.sync)
    ? (record.sync as unknown as TuffEvent<void, { outcome?: string; errorCode?: string | null }>)
    : undefined
  const rollbackEvent = isTuffEvent(record.rollback)
    ? (record.rollback as unknown as TuffEvent<
        { reason?: 'manual' },
        { outcome?: string; errorCode?: string | null }
      >)
    : undefined
  return {
    sync: syncEvent,
    rollback: rollbackEvent
  }
}

async function loadProfile(options: { initial?: boolean } = {}): Promise<void> {
  if (options.initial) {
    initialLoading.value = true
  } else {
    pendingAction.value = 'load'
  }
  try {
    const snapshot = await transport.send(SearchRankingEvents.rankingProfile.get)
    if (disposed) return
    applyProfileSnapshot(snapshot)
  } catch {
    if (disposed) return
    loadFailed.value = true
  } finally {
    if (!disposed) {
      if (options.initial) {
        initialLoading.value = false
      } else if (pendingAction.value === 'load') {
        pendingAction.value = null
      }
    }
  }
}

async function updateRankingSettings(
  action: Exclude<PendingAction, null | 'load' | 'check' | 'rollback'>,
  patch: Partial<AppSearchRankingSettings>
): Promise<void> {
  if (controlsDisabled.value) return
  pendingAction.value = action
  try {
    const updated = await transport.send(SearchRankingEvents.rankingProfile.update, patch)
    if (disposed) return
    applyProfileSnapshot(updated)
  } catch {
    if (disposed) return
    toast.error(t('settingAppRanking.messages.saveFailed'))
  } finally {
    if (!disposed && pendingAction.value === action) {
      pendingAction.value = null
    }
  }
}

function onTogglePriorEnabled(enabled: boolean): void {
  void updateRankingSettings('priorEnabled', { priorEnabled: enabled })
}

function onSelectRegion(value: string | number): void {
  const region: AppSearchRankingRegion = normalizeAppSearchRankingRegion(String(value))
  if (region === settings.value.region) return
  void updateRankingSettings('region', { region })
}

function onResetPersonaAuto(): void {
  if (isAutoPersona.value) return
  void updateRankingSettings('personas', { personas: [] })
}

function onTogglePersona(persona: UserPersonaId): void {
  const current = settings.value.personas
  if (current.includes(persona)) {
    const next = current.filter((item) => item !== persona)
    void updateRankingSettings('personas', { personas: next })
    return
  }
  if (current.length >= MAX_APP_SEARCH_RANKING_PERSONAS) return
  void updateRankingSettings('personas', {
    personas: [...current, persona].slice(0, MAX_APP_SEARCH_RANKING_PERSONAS)
  })
}

function onToggleCatalogAutoUpdate(enabled: boolean): void {
  void updateRankingSettings('catalogAutoUpdate', { catalogAutoUpdate: enabled })
}

async function refreshProfileSilently(): Promise<void> {
  try {
    const snapshot = await transport.send(SearchRankingEvents.rankingProfile.get)
    if (!disposed) applyProfileSnapshot(snapshot)
  } catch {
    // Keep existing profile snapshot visible if refresh fails after a catalog action.
  }
}

async function checkCatalogUpdates(): Promise<void> {
  if (controlsDisabled.value) return
  const customAction = props.catalogActions?.checkAndSync
  const transportEvent = resolveCatalogAppPriorEvents()?.sync

  if (!customAction && !transportEvent) {
    toast.error(t('settingAppRanking.catalog.messages.unavailable'))
    return
  }

  pendingAction.value = 'check'
  try {
    const response = customAction ? await customAction() : await transport.send(transportEvent!)
    if (disposed) return

    if (response?.outcome === 'activated') {
      toast.success(t('settingAppRanking.catalog.messages.updated'))
    } else if (response?.outcome === 'no-update' || response?.outcome === 'not-modified') {
      toast.success(t('settingAppRanking.catalog.messages.upToDate'))
    } else if (response?.outcome === 'update-available') {
      toast.success(t('settingAppRanking.catalog.messages.updateAvailable'))
    } else {
      toast.error(t('settingAppRanking.catalog.messages.checkFailed'))
    }
    await refreshProfileSilently()
  } catch {
    if (disposed) return
    toast.error(t('settingAppRanking.catalog.messages.checkFailed'))
  } finally {
    if (!disposed && pendingAction.value === 'check') {
      pendingAction.value = null
    }
  }
}

async function restoreBuiltinCatalog(): Promise<void> {
  if (controlsDisabled.value || !isRemoteCatalog.value) return
  const customAction = props.catalogActions?.rollbackToBuiltin
  const transportEvent = resolveCatalogAppPriorEvents()?.rollback

  if (!customAction && !transportEvent) {
    toast.error(t('settingAppRanking.catalog.messages.unavailable'))
    return
  }

  pendingAction.value = 'rollback'
  try {
    const response = customAction
      ? await customAction()
      : await transport.send(transportEvent!, { reason: 'manual' })
    if (disposed) return

    if (response?.outcome === 'rolled-back') {
      toast.success(t('settingAppRanking.catalog.messages.rolledBack'))
    } else {
      toast.error(t('settingAppRanking.catalog.messages.rollbackFailed'))
    }
    await refreshProfileSilently()
  } catch {
    if (disposed) return
    toast.error(t('settingAppRanking.catalog.messages.rollbackFailed'))
  } finally {
    if (!disposed && pendingAction.value === 'rollback') {
      pendingAction.value = null
    }
  }
}

onMounted(() => {
  void loadProfile({ initial: true })
})

onBeforeUnmount(() => {
  disposed = true
})
</script>

<template>
  <TuffGroupBlock
    :name="t('settingAppRanking.title')"
    :description="t('settingAppRanking.description')"
    default-icon="i-carbon-sort-ascending"
    active-icon="i-carbon-sort-ascending"
    memory-name="app-ranking-prior"
    data-testid="app-ranking-prior-settings"
  >
    <TxRowSkeleton
      v-if="showSkeleton"
      :rows="5"
      leading
      description
      trailing
      separated
      aria-hidden="true"
      data-testid="app-ranking-skeleton"
    />

    <template v-else>
      <TuffBlockSwitch
        :model-value="settings.priorEnabled"
        :title="t('settingAppRanking.priorEnabled.title')"
        :description="t('settingAppRanking.priorEnabled.description')"
        default-icon="i-carbon-chart-bar"
        active-icon="i-carbon-chart-bar"
        :disabled="controlsDisabled"
        :loading="pendingAction === 'priorEnabled'"
        data-testid="app-ranking-prior-enabled"
        @update:model-value="onTogglePriorEnabled"
      />

      <TuffBlockSelect
        :model-value="settings.region"
        :title="t('settingAppRanking.region.title')"
        :description="regionDescription"
        default-icon="i-carbon-earth-filled"
        active-icon="i-carbon-earth-filled"
        :disabled="controlsDisabled || !settings.priorEnabled"
        data-testid="app-ranking-region-select"
        @update:model-value="onSelectRegion"
      >
        <TxSelectItem value="auto">
          {{ autoRegionOptionLabel }}
        </TxSelectItem>
        <TxSelectItem v-for="bucket in REGION_OPTIONS" :key="bucket" :value="bucket">
          {{ getRegionLabel(bucket) }}
        </TxSelectItem>
      </TuffBlockSelect>

      <TuffBlockSlot
        :title="t('settingAppRanking.persona.title')"
        :description="personaDescription"
        default-icon="i-carbon-user-profile"
        active-icon="i-carbon-user-profile"
        :disabled="controlsDisabled || !settings.priorEnabled"
        data-testid="app-ranking-persona-row"
      >
        <div
          class="flex flex-wrap items-center justify-end gap-1.5 max-w-[440px] py-2"
          role="group"
          :aria-label="t('settingAppRanking.persona.groupAriaLabel')"
        >
          <TxButton
            size="sm"
            :variant="isAutoPersona ? 'primary' : 'secondary'"
            :disabled="controlsDisabled || !settings.priorEnabled"
            :aria-pressed="isAutoPersona"
            data-testid="app-ranking-persona-auto"
            @click.stop="onResetPersonaAuto"
          >
            {{ t('settingAppRanking.persona.auto') }}
          </TxButton>
          <TxButton
            v-for="persona in USER_PERSONA_IDS"
            :key="persona"
            size="sm"
            :variant="isPersonaSelected(persona) ? 'primary' : 'secondary'"
            :disabled="isPersonaDisabled(persona)"
            :aria-pressed="isPersonaSelected(persona)"
            :data-testid="`app-ranking-persona-${persona}`"
            @click.stop="onTogglePersona(persona)"
          >
            {{ getPersonaLabel(persona) }}
          </TxButton>
        </div>
      </TuffBlockSlot>

      <TuffBlockSwitch
        :model-value="settings.catalogAutoUpdate"
        :title="t('settingAppRanking.catalog.autoUpdate.title')"
        :description="t('settingAppRanking.catalog.autoUpdate.description')"
        default-icon="i-carbon-renew"
        active-icon="i-carbon-renew"
        :disabled="controlsDisabled"
        :loading="pendingAction === 'catalogAutoUpdate'"
        data-testid="app-ranking-catalog-auto-update"
        @update:model-value="onToggleCatalogAutoUpdate"
      />

      <TuffBlockSlot
        :title="t('settingAppRanking.catalog.title')"
        :description="catalogDescription"
        default-icon="i-carbon-cloud-download"
        active-icon="i-carbon-cloud-download"
        data-testid="app-ranking-catalog-status"
      >
        <template v-if="catalogSourceBadge" #tags>
          <TxTag
            size="sm"
            :variant="catalogSourceBadge.variant"
            data-testid="app-ranking-catalog-source-badge"
          >
            {{ catalogSourceBadge.label }}
          </TxTag>
        </template>

        <div class="flex flex-wrap items-center justify-end gap-2 py-1">
          <TxButton
            size="sm"
            variant="ghost"
            :disabled="controlsDisabled"
            :loading="pendingAction === 'check'"
            data-testid="app-ranking-catalog-check"
            @click.stop="checkCatalogUpdates"
          >
            {{ t('settingAppRanking.catalog.actions.check') }}
          </TxButton>
          <TxButton
            size="sm"
            variant="ghost"
            :disabled="controlsDisabled || !isRemoteCatalog"
            :loading="pendingAction === 'rollback'"
            data-testid="app-ranking-catalog-rollback"
            @click.stop="restoreBuiltinCatalog"
          >
            {{ t('settingAppRanking.catalog.actions.rollback') }}
          </TxButton>
        </div>
      </TuffBlockSlot>
    </template>
  </TuffGroupBlock>
</template>
