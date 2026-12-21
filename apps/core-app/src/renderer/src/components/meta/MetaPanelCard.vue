<script setup lang="ts">
import type {
  MetaFlowConfirmHandle,
  MetaPanelController,
  MetaPanelFilterHandle,
  MetaPanelListHandle,
  MetaPanelRow
} from '~/modules/box/meta-actions/useMetaPanelController'
import { TxKbd } from '@talex-touch/tuffex/kbd'
import { TxSpinner } from '@talex-touch/tuffex/spinner'
import { useI18n } from 'vue-i18n'
import MetaActionItem from '~/components/meta/MetaActionItem.vue'
import MetaFlowConfirm from '~/components/meta/MetaFlowConfirm.vue'
import MetaPanel from '~/components/meta/MetaPanel.vue'
import MetaPanelFilter from '~/components/meta/MetaPanelFilter.vue'
import MetaPanelList from '~/components/meta/MetaPanelList.vue'
import { META_FLOW_LIST_ID } from '~/modules/box/meta-actions/meta-flow-page'

/**
 * Shared ⌘K card body consumed by both `CoreBoxMetaDrawer.vue` (inline CoreBox DOM) and
 * `views/meta/MetaOverlay.vue` (`WebContentsView` above plugin UI). Renders `<MetaPanel>` as its
 * single root element so each host's enter transition reaches `.MetaPanel` directly.
 */
const props = defineProps<{
  controller: MetaPanelController<MetaPanelRow>
  shouldAnimate: () => boolean
}>()

const { t } = useI18n()

function bindActionsList(el: unknown): void {
  props.controller.setActionsListRef((el as MetaPanelListHandle | null) ?? null)
}

function bindActionsFilter(el: unknown): void {
  props.controller.setActionsFilterRef((el as MetaPanelFilterHandle | null) ?? null)
}

function bindFlowList(el: unknown): void {
  props.controller.setFlowListRef((el as MetaPanelListHandle | null) ?? null)
}

function bindFlowFilter(el: unknown): void {
  props.controller.setFlowFilterRef((el as MetaPanelFilterHandle | null) ?? null)
}

function bindConfirm(el: unknown): void {
  props.controller.setConfirmRef((el as MetaFlowConfirmHandle | null) ?? null)
}
</script>

<template>
  <MetaPanel
    :title="controller.headerTitle.value"
    :icon="controller.headerIcon.value"
    :should-animate="shouldAnimate"
    :page="controller.page.value"
    :direction="controller.direction.value"
    :can-go-back="controller.canGoBack.value"
    @back="controller.handleBack"
  >
    <template v-if="controller.page.value !== 'actions' && controller.itemTitle.value" #header-meta>
      {{
        controller.pendingActionConfirm.value
          ? t('corebox.actions.confirmAction')
          : t('flow.selectTarget')
      }}
    </template>

    <div v-if="controller.page.value === 'actions'" key="actions" class="MetaPanel-Page">
      <MetaPanelList
        :ref="bindActionsList"
        :list-id="controller.listId"
        :list-label="t('corebox.actions.title')"
        :active-index="controller.activeIndex.value"
        :highlight="controller.activeRowHighlighted.value"
        :layout-key="controller.sections.value"
        :should-animate="shouldAnimate"
      >
        <div
          v-for="section in controller.sections.value"
          :key="section.key"
          class="MetaPanel-Section"
          role="group"
          :aria-labelledby="section.title ? section.titleId : undefined"
        >
          <div v-if="section.title" :id="section.titleId" class="MetaPanel-SectionTitle">
            {{ section.title }}
          </div>
          <MetaActionItem
            v-for="entry in section.rows"
            :id="entry.domId"
            :key="entry.row.id"
            :data-meta-row-index="entry.index"
            :label="entry.label"
            :subtitle="entry.subtitle"
            :glyph="'glyph' in entry.row.icon ? entry.row.icon.glyph : undefined"
            :icon="'icon' in entry.row.icon ? entry.row.icon.icon : undefined"
            :shortcuts="entry.shortcuts"
            :active="entry.index === controller.activeIndex.value"
            :disabled="entry.row.disabled"
            :danger="entry.row.danger"
            @run="controller.handleEntryExecute(entry)"
            @hover="controller.hoverRow(entry.index)"
          />
        </div>
        <p v-if="controller.flatRows.value.length === 0" class="MetaPanel-Empty">
          {{ t('corebox.actions.empty') }}
        </p>
      </MetaPanelList>
      <MetaPanelFilter
        :ref="bindActionsFilter"
        :query="controller.searchQuery.value"
        :list-id="controller.listId"
        :placeholder="t('corebox.meta.searchPlaceholder')"
        :active-descendant="controller.activeRow.value?.domId"
        @update:query="controller.setSearchQuery"
        @composition="controller.setComposing"
      >
        <template #key>
          <TxKbd class="MetaPanel-FilterKey">{{ controller.toggleKeyLabel }}</TxKbd>
        </template>
      </MetaPanelFilter>
    </div>

    <div v-else-if="controller.page.value === 'flow'" key="flow" class="MetaPanel-Page">
      <MetaPanelList
        :ref="bindFlowList"
        :list-id="META_FLOW_LIST_ID"
        :list-label="t('flow.selectTarget')"
        :active-index="controller.flow.activeIndex"
        :highlight="controller.flow.activeRowHighlighted"
        :layout-key="controller.flow.sections"
        :should-animate="shouldAnimate"
      >
        <div
          v-for="section in controller.flow.sections"
          :key="section.key"
          class="MetaPanel-Section"
          role="group"
          :aria-labelledby="section.titleId"
        >
          <div :id="section.titleId" class="MetaPanel-SectionTitle">
            {{ section.title }}
          </div>
          <MetaActionItem
            v-for="row in section.rows"
            :id="row.domId"
            :key="row.target.fullId"
            class="FlowTargetItem"
            :data-meta-row-index="row.index"
            :label="row.target.name"
            :subtitle="row.subtitle"
            :icon="row.icon"
            :shortcuts="[]"
            :active="row.index === controller.flow.activeIndex"
            :disabled="row.target.isEnabled === false"
            @run="controller.selectFlowRow(row)"
            @hover="controller.hoverFlowRow(row.index)"
          >
            <template v-if="row.target.requireConfirm" #trailing>
              <i
                class="FlowTargetItem-Confirm i-ri-shield-check-line"
                role="img"
                :aria-label="t('flow.requiresConfirmation')"
                :title="t('flow.requiresConfirmation')"
              />
            </template>
          </MetaActionItem>
        </div>
        <!-- Holds the one row the page was sized for while targets load; says so only after the
             deferral, so a fast answer never flashes it. -->
        <p
          v-if="
            controller.flow.loading ||
            (controller.flow.showLoading && controller.flow.flatRows.length === 0)
          "
          class="MetaPanel-Empty MetaOverlay-FlowStatus"
        >
          <template v-if="controller.flow.showLoading">
            <TxSpinner :size="12" :label="t('common.loading')" />
            <span aria-hidden="true">{{ t('common.loading') }}</span>
          </template>
        </p>
        <p v-else-if="controller.flow.flatRows.length === 0" class="MetaPanel-Empty">
          {{ t('flow.noTargets') }}
        </p>
      </MetaPanelList>
      <MetaPanelFilter
        :ref="bindFlowFilter"
        :query="controller.flow.query"
        :list-id="META_FLOW_LIST_ID"
        :placeholder="t('flow.searchTargets')"
        :active-descendant="controller.flow.activeRow?.domId"
        @update:query="controller.setFlowQuery"
        @composition="controller.setFlowComposing"
      >
        <template #key>
          <TxKbd class="MetaPanel-FilterKey">Esc</TxKbd>
        </template>
      </MetaPanelFilter>
    </div>

    <div v-else key="flow-confirm" class="MetaPanel-Page">
      <MetaFlowConfirm
        v-if="controller.pendingActionConfirm.value?.confirm"
        :ref="bindConfirm"
        :title="controller.pendingActionConfirm.value.confirm.title"
        :description="controller.pendingActionConfirm.value.confirm.message || ''"
        :deny-label="t('common.cancel')"
        once-label=""
        :show-once="false"
        :primary-label="
          controller.pendingActionConfirm.value.confirm.confirmLabel || t('common.confirm')
        "
        :loading="false"
        :danger="
          controller.pendingActionConfirm.value.confirm.destructive === true ||
          controller.pendingActionConfirm.value.confirm.danger === true ||
          controller.pendingActionConfirm.value.danger
        "
        @deny="controller.cancelPendingAction"
        @once="controller.confirmPendingAction"
        @primary="controller.confirmPendingAction"
      />
      <MetaFlowConfirm
        v-else
        :ref="bindConfirm"
        :title="controller.flow.confirmTitle"
        :description="controller.flow.confirmDescription"
        :deny-label="t('flow.consentDeny')"
        :once-label="controller.flow.onceLabel"
        :show-once="controller.flow.showAlwaysAction"
        :primary-label="controller.flow.primaryLabel"
        :loading="controller.flow.consentLoading"
        @deny="controller.denyConsent"
        @once="controller.grantConsent('once')"
        @primary="controller.grantConsent(controller.flow.primaryMode)"
      />
    </div>
  </MetaPanel>
</template>

<style scoped lang="scss">
.FlowTargetItem-Confirm {
  display: inline-block;
  width: 14px;
  height: 14px;
  font-size: 14px;
  color: var(--tx-text-color-secondary);
}

.MetaOverlay-FlowStatus {
  gap: 8px;
}
</style>
