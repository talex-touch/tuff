<script setup lang="ts" name="StoreDiscoverStrip">
import type { StorePluginListItem } from '~/composables/store/useStoreData'
import type { PluginVersionStatus } from '~/composables/store/usePluginVersionStatus'
import type { PluginInstallProgressEvent } from '@talex-touch/utils/plugin'
import { TxCard } from '@talex-touch/tuffex/card'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import StoreHorizontalShelf from '~/components/store/StoreHorizontalShelf.vue'
import StoreIcon from '~/components/store/StoreIcon.vue'
import StoreInstallButton from '~/components/store/StoreInstallButton.vue'
import StoreSilkShader, { type StoreSilkPalette } from '~/components/store/StoreSilkShader.vue'
import {
  parseStoreTimestamp,
  resolveCardStatusBadge,
  resolveStoreCategoryLabel,
  resolveStoreDownloadsText,
  resolveStorePopularityScore
} from './store-card-badges'

interface PluginEntry {
  item: StorePluginListItem
  status: PluginVersionStatus
  installTask?: PluginInstallProgressEvent
}

interface HeroCardModel {
  entry: PluginEntry
  eyebrow: string
  palette: StoreSilkPalette
  seed: number
}

interface EditorialCardModel {
  entry: PluginEntry
  eyebrow: string
  palette: StoreSilkPalette
}

const props = defineProps<{
  entries: PluginEntry[]
}>()

const emit = defineEmits<{
  install: [plugin: StorePluginListItem]
  'open-detail': [plugin: StorePluginListItem, source: HTMLElement | null]
}>()

const { t } = useI18n()

function resolvePopularityScore(item: StorePluginListItem): number {
  return resolveStorePopularityScore(item, { officialBoost: 500, iconBoost: 20 })
}

const SILK_PALETTES: StoreSilkPalette[] = ['periwinkle', 'rose', 'celadon', 'amber']

const heroCards = computed<HeroCardModel[]>(() => {
  if (props.entries.length === 0) return []
  const ranked = [...props.entries].sort((a, b) => {
    const scoreDiff = resolvePopularityScore(b.item) - resolvePopularityScore(a.item)
    if (scoreDiff !== 0) return scoreDiff
    return (b.item.description?.length ?? 0) - (a.item.description?.length ?? 0)
  })
  const eyebrows = [
    t('store.discover.featured'),
    t('store.discover.editorsPick'),
    t('store.discover.trendingNow'),
    t('store.discover.essentials')
  ]
  return ranked.slice(0, 4).map((entry, idx) => ({
    entry,
    eyebrow: eyebrows[idx % eyebrows.length]!,
    palette: SILK_PALETTES[idx % SILK_PALETTES.length]!,
    seed: idx * 1.7 + 0.5
  }))
})

const editorialCards = computed<EditorialCardModel[]>(() => {
  if (props.entries.length < 2) return []
  const byDate = [...props.entries].sort(
    (a, b) => parseStoreTimestamp(b.item.timestamp) - parseStoreTimestamp(a.item.timestamp)
  )
  const heroFirstKey = heroCards.value[0]
    ? `${heroCards.value[0].entry.item.providerId}::${heroCards.value[0].entry.item.id}`
    : ''
  const ordered = [
    ...byDate.filter((e) => `${e.item.providerId}::${e.item.id}` !== heroFirstKey),
    ...byDate.filter((e) => `${e.item.providerId}::${e.item.id}` === heroFirstKey)
  ]
  const eyebrows = [
    t('store.discover.pluginsWeLove'),
    t('store.discover.getStarted'),
    t('store.discover.recentlyUpdated'),
    t('store.discover.productivityBoost')
  ]
  return ordered.slice(0, Math.min(6, ordered.length)).map((entry, idx) => ({
    entry,
    eyebrow: eyebrows[idx % eyebrows.length]!,
    palette: SILK_PALETTES[(idx + 1) % SILK_PALETTES.length]!
  }))
})

function resolveStatus(entry: PluginEntry) {
  return resolveCardStatusBadge(
    {
      isInstalled: entry.status.isInstalled,
      hasUpgrade: entry.status.hasUpgrade,
      isCompatible: entry.status.isCompatible,
      isBundledManaged: entry.status.isBundledManaged,
      installTask: entry.installTask
    },
    t
  )
}

function resolveDesc(item: StorePluginListItem): string {
  return item.description?.trim() || t('store.noDescription')
}

function handleOpen(plugin: StorePluginListItem, event: MouseEvent | KeyboardEvent): void {
  const source = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  emit('open-detail', plugin, source)
}
</script>

<template>
  <section v-if="heroCards.length" class="StoreDiscover" :aria-label="t('store.discover.title')">
    <header class="StoreDiscover-PageHeader">
      <h1 class="StoreDiscover-PageTitle">{{ t('store.discover.title') }}</h1>
    </header>

    <!-- Shelf 1: Seamless Liquid-Silk Shader Hero Spotlight Carousel (bleeds under floating sidebar) -->
    <StoreHorizontalShelf
      class="StoreDiscover-HeroShelf"
      :gap="16"
      :scroll-step="540"
      :aria-label="t('store.discover.featured')"
    >
      <TxCard
        v-for="hero in heroCards"
        :key="`hero::${hero.entry.item.providerId}::${hero.entry.item.id}`"
        class="StoreDiscover-HeroCard"
        variant="solid"
        background="pure"
        shadow="none"
        :radius="18"
        :padding="0"
        clickable
        :aria-label="t('store.openPluginDetails', { name: hero.entry.item.name })"
        @click="handleOpen(hero.entry.item, $event)"
      >
        <StoreSilkShader :palette="hero.palette" :seed="hero.seed" :speed="0.22" />

        <div class="StoreDiscover-HeroCanvas">
          <div class="StoreDiscover-HeroCopy">
            <div class="StoreDiscover-HeroTopLine">
              <span class="StoreDiscover-HeroEyebrow">{{ hero.eyebrow }}</span>
              <span v-if="hero.entry.item.category" class="StoreDiscover-HeroTag">
                {{ resolveStoreCategoryLabel(hero.entry.item.category, t) }}
              </span>
              <span
                v-if="resolveStoreDownloadsText(hero.entry.item)"
                class="StoreDiscover-HeroTag is-mono"
              >
                ↓ {{ resolveStoreDownloadsText(hero.entry.item) }}
              </span>
            </div>

            <div class="StoreDiscover-HeroTitleRow">
              <h2 class="StoreDiscover-HeroTitle" :title="hero.entry.item.name">
                {{ hero.entry.item.name }}
              </h2>
              <i
                v-if="hero.entry.item.official"
                class="i-ri-verified-badge-fill StoreDiscover-Verified"
                :title="t('store.officialBadge')"
                aria-hidden="true"
              />
            </div>

            <p class="StoreDiscover-HeroDesc">{{ resolveDesc(hero.entry.item) }}</p>

            <div class="StoreDiscover-HeroFooter">
              <div class="StoreDiscover-HeroActions">
                <TxStatusBadge
                  v-if="resolveStatus(hero.entry)"
                  class="StoreDiscover-HeroStatus"
                  :text="resolveStatus(hero.entry)!.text"
                  :status="resolveStatus(hero.entry)!.status"
                  :icon="resolveStatus(hero.entry)!.icon"
                  :title="resolveStatus(hero.entry)!.title"
                  size="sm"
                />
                <StoreInstallButton
                  v-else
                  :plugin-name="hero.entry.item.name"
                  :is-installed="hero.entry.status.isInstalled"
                  :has-upgrade="hero.entry.status.hasUpgrade"
                  :is-compatible="hero.entry.status.isCompatible"
                  :is-bundled-managed="hero.entry.status.isBundledManaged"
                  :installed-version="hero.entry.status.installedVersion"
                  :store-version="hero.entry.item.version"
                  :install-task="hero.entry.installTask"
                  @install="emit('install', hero.entry.item)"
                />
                <button
                  type="button"
                  class="StoreDiscover-HeroDetailPill"
                  @click.stop="handleOpen(hero.entry.item, $event)"
                >
                  {{ t('store.details') }}
                </button>
              </div>

              <div class="StoreDiscover-HeroMeta">
                <span v-if="hero.entry.item.author">{{ hero.entry.item.author }}</span>
                <span v-if="hero.entry.item.version" class="is-mono"
                  >v{{ hero.entry.item.version }}</span
                >
              </div>
            </div>
          </div>

          <div class="StoreDiscover-HeroEmblem" aria-hidden="true">
            <div class="StoreDiscover-HeroIconGlow" />
            <div class="StoreDiscover-HeroIconPodium">
              <StoreIcon :item="hero.entry.item" :box-size="54" :size="30" />
            </div>
          </div>
        </div>
      </TxCard>
    </StoreHorizontalShelf>

    <!-- Shelf 2: Airy Silk-Tinted 2-Up Editorial Cards (bleeds under floating sidebar) -->
    <StoreHorizontalShelf
      v-if="editorialCards.length"
      class="StoreDiscover-EditorialShelf"
      :gap="14"
      :scroll-step="380"
      :aria-label="t('store.discover.pluginsWeLove')"
    >
      <TxCard
        v-for="card in editorialCards"
        :key="`editorial::${card.entry.item.providerId}::${card.entry.item.id}`"
        class="StoreDiscover-EditorialCard"
        :class="`is-silk-${card.palette}`"
        variant="solid"
        background="pure"
        flow-light="aurora"
        :flow-light-intensity="0.7"
        shadow="none"
        :radius="16"
        :padding="16"
        clickable
        :aria-label="t('store.openPluginDetails', { name: card.entry.item.name })"
        @click="handleOpen(card.entry.item, $event)"
      >
        <div class="StoreDiscover-EditorialBody">
          <div class="StoreDiscover-EditorialCopy">
            <span class="StoreDiscover-EditorialEyebrow">{{ card.eyebrow }}</span>
            <div class="StoreDiscover-EditorialTitleRow">
              <h3 class="StoreDiscover-EditorialTitle" :title="card.entry.item.name">
                {{ card.entry.item.name }}
              </h3>
              <i
                v-if="card.entry.item.official"
                class="i-ri-verified-badge-fill StoreDiscover-Verified is-sm"
                aria-hidden="true"
              />
            </div>
            <p class="StoreDiscover-EditorialDesc">{{ resolveDesc(card.entry.item) }}</p>
          </div>
          <div class="StoreDiscover-EditorialMedallion" aria-hidden="true">
            <StoreIcon :item="card.entry.item" :box-size="42" :size="23" />
          </div>
        </div>
      </TxCard>
    </StoreHorizontalShelf>
  </section>
</template>

<style scoped lang="scss">
.StoreDiscover {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 18px;
}

.StoreDiscover-PageHeader {
  padding-inline-start: var(--store-safe-left, calc(var(--shell-sidebar-safe-left, 0px) + 22px));
  padding-inline-end: var(--store-safe-right, 22px);
  padding-top: 8px;
  transition: padding-inline-start 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

:global(.AppShell.is-resizing) .StoreDiscover-PageHeader {
  transition: none;
}

.StoreDiscover-PageTitle {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.15;
  color: var(--tx-text-color-primary);
}

/* ==================== Seamless Liquid-Silk Hero Cards ==================== */
.StoreDiscover-HeroCard {
  flex: 0 0 clamp(440px, 56vw, 620px);
  height: 204px;
}

.StoreDiscover-HeroCard :deep(.tx-card__body) {
  position: relative;
  flex: 1;
  height: 100%;
  display: flex;
  border-radius: 17px;
  overflow: hidden;
}

.StoreDiscover-HeroCanvas {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  padding: 20px 24px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  box-sizing: border-box;
}

.StoreDiscover-HeroCopy {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.StoreDiscover-HeroTopLine {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.StoreDiscover-HeroEyebrow {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--tx-color-primary);
  background: color-mix(in srgb, var(--tx-bg-color-overlay) 78%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-primary) 22%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
}

.StoreDiscover-HeroTag {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--tx-text-color-secondary);
  background: color-mix(in srgb, var(--tx-bg-color-overlay) 66%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);

  &.is-mono {
    font-variant-numeric: tabular-nums;
  }
}

.StoreDiscover-HeroTitleRow {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin-top: 4px;
}

.StoreDiscover-HeroTitle {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.2;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.StoreDiscover-Verified {
  flex-shrink: 0;
  font-size: 15px;
  color: var(--tx-color-success);

  &.is-sm {
    font-size: 13px;
  }
}

.StoreDiscover-HeroDesc {
  margin: 0;
  max-width: 360px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--tx-text-color-regular);
  text-wrap: pretty;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.StoreDiscover-HeroFooter {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 8px;
}

.StoreDiscover-HeroActions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.StoreDiscover-HeroStatus {
  height: 28px;
  min-width: 78px;
  padding-inline: 10px;
  border-radius: 999px;
  justify-content: center;
}

.StoreDiscover-HeroDetailPill {
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--tx-border-color) 65%, transparent);
  background: color-mix(in srgb, var(--tx-bg-color-overlay) 82%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: var(--tx-text-color-primary);
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;

  &:hover {
    background: var(--tx-bg-color-overlay);
  }
}

.StoreDiscover-HeroMeta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;

  .is-mono {
    font-family: var(--tx-font-mono, ui-monospace, 'SF Mono', monospace);
  }
}

.StoreDiscover-HeroEmblem {
  position: relative;
  flex-shrink: 0;
  width: 112px;
  height: 112px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.StoreDiscover-HeroIconGlow {
  position: absolute;
  inset: 6px;
  border-radius: 50%;
  background: radial-gradient(
    circle,
    color-mix(in srgb, var(--tx-bg-color-overlay) 78%, transparent) 0%,
    transparent 72%
  );
  filter: blur(8px);
}

.StoreDiscover-HeroIconPodium {
  position: relative;
  z-index: 1;
  padding: 12px;
  border-radius: 24px;
  background: color-mix(in srgb, var(--tx-bg-color-overlay) 68%, transparent);
  box-shadow:
    0 16px 36px -14px color-mix(in srgb, var(--tx-text-color-primary) 26%, transparent),
    inset 0 1px 0 color-mix(in srgb, var(--tx-bg-color-overlay) 90%, transparent),
    inset 0 0 0 1px color-mix(in srgb, var(--tx-bg-color-overlay) 55%, transparent);
  backdrop-filter: blur(18px) saturate(140%);
  -webkit-backdrop-filter: blur(18px) saturate(140%);
}

/* ==================== Editorial 2-Up Cards ==================== */
.StoreDiscover-EditorialCard {
  flex: 0 0 clamp(300px, 34vw, 390px);
  min-height: 116px;
}

.StoreDiscover-EditorialBody {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  height: 100%;
  min-width: 0;
}

.StoreDiscover-EditorialCopy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.StoreDiscover-EditorialEyebrow {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--tx-text-color-secondary);
}

.StoreDiscover-EditorialTitleRow {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.StoreDiscover-EditorialTitle {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.25;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.StoreDiscover-EditorialDesc {
  margin: 0;
  font-size: 12px;
  line-height: 1.42;
  color: var(--tx-text-color-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.StoreDiscover-EditorialMedallion {
  flex-shrink: 0;
  width: 72px;
  height: 72px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-border-color-lighter) 75%, transparent);
}

.StoreDiscover-EditorialCard.is-silk-periwinkle .StoreDiscover-EditorialMedallion {
  background: radial-gradient(
    circle at 30% 25%,
    color-mix(in srgb, var(--tx-color-primary) 26%, transparent),
    color-mix(in srgb, var(--tx-fill-color-lighter) 90%, transparent)
  );
}

.StoreDiscover-EditorialCard.is-silk-rose .StoreDiscover-EditorialMedallion {
  background: radial-gradient(
    circle at 30% 25%,
    color-mix(in srgb, var(--tx-color-danger) 22%, var(--tx-color-primary) 12%),
    color-mix(in srgb, var(--tx-fill-color-lighter) 90%, transparent)
  );
}

.StoreDiscover-EditorialCard.is-silk-celadon .StoreDiscover-EditorialMedallion {
  background: radial-gradient(
    circle at 30% 25%,
    color-mix(in srgb, var(--tx-color-success) 24%, transparent),
    color-mix(in srgb, var(--tx-fill-color-lighter) 90%, transparent)
  );
}

.StoreDiscover-EditorialCard.is-silk-amber .StoreDiscover-EditorialMedallion {
  background: radial-gradient(
    circle at 30% 25%,
    color-mix(in srgb, var(--tx-color-warning) 24%, transparent),
    color-mix(in srgb, var(--tx-fill-color-lighter) 90%, transparent)
  );
}
</style>
