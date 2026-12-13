<script setup lang="ts" name="StoreItemCard">
import type { PluginInstallProgressEvent } from '@talex-touch/utils/plugin'
import type { ComponentPublicInstance } from 'vue'
/**
 * StoreItemCard - Compact Apple Store-inspired plugin card built on TuffEx TxCard & TxStatusBadge.
 *
 * Shows plugin icon, title with verified checkmark, author/source, top-right status badge or
 * install button, full-width 2-line description with hover preview, and compact bottom meta strip.
 */
import { TxCard } from '@talex-touch/tuffex/card'
import { TxPopover } from '@talex-touch/tuffex/popover'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import StoreIcon from '~/components/store/StoreIcon.vue'
import StoreInstallButton from '~/components/store/StoreInstallButton.vue'
import {
  resolveCardStatusBadge,
  resolveCategoryBadge,
  resolveExtraStoreBadges,
  resolveStoreDownloadsText,
  resolveStoreRatingText
} from './store-card-badges'

interface StoreItem {
  id?: string
  name: string
  description?: string
  version?: string
  author?: string
  downloads?: string | number
  rating?: number
  icon?: string
  iconUrl?: string
  category?: string
  official?: boolean
  providerName?: string
  providerType?: string
  providerTrustLevel?: string
  metadata?: Record<string, unknown>
}

interface StoreItemCardProps {
  /** Plugin item data */
  item: StoreItem
  /** Card index in list (for animations) */
  index?: number
  /** Current installation task progress */
  installTask?: PluginInstallProgressEvent
  /** Whether plugin is already installed locally */
  isInstalled?: boolean
  /** Installed version (if installed) */
  installedVersion?: string
  /** Whether a newer version is available in store */
  hasUpgrade?: boolean
  /** Whether the catalog manifest targets a host-supported SDK marker */
  isCompatible?: boolean
  /** Whether the plugin runtime is updated only with the client. */
  isBundledManaged?: boolean
}

const props = withDefaults(defineProps<StoreItemCardProps>(), {
  isInstalled: false,
  hasUpgrade: false,
  isCompatible: true,
  isBundledManaged: false
})

const emit = defineEmits<{
  /** Emitted when install button is clicked */
  (e: 'install'): void
  /** Emitted when card is clicked to open details */
  (e: 'open', source: HTMLElement | null): void
}>()

const { t } = useI18n()
const cardRef = ref<ComponentPublicInstance | HTMLElement | null>(null)

const displayTitle = computed(() => props.item.name || t('store.unnamedItem'))
const descriptionText = computed(() => props.item.description || t('store.noDescription'))
const subtitleText = computed(() => props.item.author || props.item.providerName || '')

const categoryBadge = computed(() => resolveCategoryBadge(props.item.category, t))

const extraBadges = computed(() =>
  resolveExtraStoreBadges(props.item, categoryBadge.value?.text ?? '', 1)
)

const statusBadge = computed(() =>
  resolveCardStatusBadge(
    {
      isInstalled: props.isInstalled,
      hasUpgrade: props.hasUpgrade,
      isCompatible: props.isCompatible,
      isBundledManaged: props.isBundledManaged,
      installTask: props.installTask
    },
    t
  )
)

const versionText = computed(() => (props.item.version ? `v${props.item.version}` : ''))
const downloadsText = computed(() => resolveStoreDownloadsText(props.item))
const ratingText = computed(() => resolveStoreRatingText(props.item))

function resolveCardElement(event?: MouseEvent | KeyboardEvent): HTMLElement | null {
  if (cardRef.value instanceof HTMLElement) {
    return cardRef.value
  }
  const componentEl = (cardRef.value as ComponentPublicInstance | null)?.$el
  if (componentEl instanceof HTMLElement) {
    return componentEl
  }
  return event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
}

function handleOpen(event: MouseEvent | KeyboardEvent): void {
  emit('open', resolveCardElement(event))
}

function handleInstall(): void {
  emit('install')
}
</script>

<template>
  <TxCard
    ref="cardRef"
    class="store-item-card"
    variant="solid"
    background="refraction"
    shadow="none"
    :radius="14"
    :padding="12"
    clickable
    :aria-label="t('store.openPluginDetails', { name: displayTitle })"
    @click="handleOpen"
  >
    <div class="StoreItemCard-Inner">
      <div class="StoreItemCard-Header">
        <div class="StoreItemCard-Identity">
          <StoreIcon
            v-shared-element:plugin-store-icon
            class="StoreItemCard-Icon"
            :item="item"
            :box-size="34"
            :size="18"
            :view-transition-name="`store-icon-${item.id}`"
          />
          <div class="StoreItemCard-Heading">
            <div class="StoreItemCard-TitleRow">
              <h3 class="StoreItemCard-Title" :title="displayTitle">
                {{ displayTitle }}
              </h3>
              <i
                v-if="item.official"
                class="i-ri-verified-badge-fill StoreItemCard-Verified"
                :title="t('store.officialBadge')"
                aria-hidden="true"
              />
            </div>
            <p v-if="subtitleText" class="StoreItemCard-Subtitle" :title="subtitleText">
              {{ subtitleText }}
            </p>
          </div>
        </div>

        <div class="StoreItemCard-Action">
          <TxStatusBadge
            v-if="statusBadge"
            class="StoreItemCard-StatusBadge"
            :text="statusBadge.text"
            :status="statusBadge.status"
            :icon="statusBadge.icon"
            :title="statusBadge.title"
            size="sm"
          />
          <StoreInstallButton
            v-else
            class="StoreItemCard-InstallButton"
            :plugin-name="item.name"
            :is-installed="isInstalled"
            :has-upgrade="hasUpgrade"
            :is-compatible="isCompatible"
            :is-bundled-managed="isBundledManaged"
            :installed-version="installedVersion"
            :store-version="item.version"
            :install-task="installTask"
            @install="handleInstall"
          />
        </div>
      </div>

      <TxPopover
        class="StoreItemCard-DescWrap"
        trigger="hover"
        placement="bottom-start"
        :max-width="340"
        :width="300"
        :open-delay="240"
        :close-delay="80"
        reference-full-width
        panel-background="refraction"
        panel-shadow="soft"
      >
        <template #reference>
          <p class="StoreItemCard-Description">
            {{ descriptionText }}
          </p>
        </template>
        <p class="StoreItemCard-DescriptionPopover">
          {{ descriptionText }}
        </p>
      </TxPopover>

      <div class="StoreItemCard-Footer">
        <div class="StoreItemCard-Badges">
          <TxStatusBadge
            v-if="categoryBadge"
            :text="categoryBadge.text"
            :status="categoryBadge.status"
            :icon="categoryBadge.icon"
            size="sm"
          />
          <TxStatusBadge
            v-for="badge in extraBadges"
            :key="badge.key"
            :text="badge.text"
            :status="badge.status"
            :icon="badge.icon"
            size="sm"
          />
        </div>

        <div class="StoreItemCard-Metrics">
          <span v-if="downloadsText" class="StoreItemCard-Metric">
            <i class="i-ri-download-2-line" aria-hidden="true" />
            <span>{{ downloadsText }}</span>
          </span>
          <span v-if="ratingText" class="StoreItemCard-Metric">
            <i class="i-ri-star-fill" aria-hidden="true" />
            <span>{{ ratingText }}</span>
          </span>
          <span v-if="versionText" class="StoreItemCard-Version">
            {{ versionText }}
          </span>
        </div>
      </div>
    </div>
  </TxCard>
</template>

<style lang="scss" scoped>
.store-item-card {
  height: 100%;
  min-height: 126px;
}

.StoreItemCard-Inner {
  height: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.StoreItemCard-Header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.StoreItemCard-Identity {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.StoreItemCard-Icon {
  flex-shrink: 0;
}

.StoreItemCard-Heading {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.StoreItemCard-TitleRow {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.StoreItemCard-Title {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--tx-text-color-primary);
}

.StoreItemCard-Verified {
  flex-shrink: 0;
  font-size: 14px;
  line-height: 1;
  color: var(--tx-color-success);
}

.StoreItemCard-Subtitle {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  line-height: 1.25;
  color: var(--tx-text-color-secondary);
}

.StoreItemCard-Action {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.StoreItemCard-StatusBadge,
.StoreItemCard-InstallButton {
  flex-shrink: 0;
}

.StoreItemCard-StatusBadge {
  height: 28px;
  min-width: 78px;
  padding-inline: 10px;
  border-radius: 999px;
  justify-content: center;
}

.StoreItemCard-Description {
  margin: 0;
  color: var(--tx-text-color-regular);
  font-size: 12px;
  line-height: 1.45;
  text-wrap: pretty;
  min-height: 2.9em;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.StoreItemCard-DescriptionPopover {
  margin: 0;
  max-width: 320px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--tx-text-color-primary);
  word-break: break-word;
}

.StoreItemCard-Footer {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.StoreItemCard-Badges {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
}

.StoreItemCard-Metrics {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-secondary);
}

.StoreItemCard-Metric {
  display: inline-flex;
  align-items: center;
  gap: 3px;

  i {
    font-size: 12px;
  }
}

.StoreItemCard-Version {
  font-family: var(--tx-font-mono, ui-monospace, 'SF Mono', monospace);
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}
</style>
