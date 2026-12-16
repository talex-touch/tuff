<script setup lang="ts" name="CoreBoxHeader">
import type { IProviderActivate, ITuffIcon } from '@talex-touch/utils'
import type { IBoxOptions } from '~/modules/box/adapter'
import type { IClipboardOptions } from '~/modules/box/adapter/hooks/types'
import type { CoreBoxFooterFeedback } from '~/modules/box/meta-actions/footer-feedback'
import { TxIcon as TuffIcon } from '@talex-touch/tuffex/icon'
import { TxPrismGlow } from '@talex-touch/tuffex-fx/prism-glow'
import { defineAsyncComponent, computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { BoxMode } from '~/modules/box/adapter'
import CoreBoxActionFeedback from '~/components/render/CoreBoxActionFeedback.vue'
import BoxInput from './BoxInput.vue'
import PrefixPart from './PrefixPart.vue'

const DivisionBoxHeader = defineAsyncComponent(() =>
  import('./DivisionBoxHeader.vue').then((m) => m.default)
)
const TagSection = defineAsyncComponent(() => import('./tag/TagSection.vue').then((m) => m.default))

const props = defineProps<{
  isDivisionBox: boolean
  showDivisionBoxHeader: boolean
  showInput: boolean
  inputPlaceholder?: string
  effectiveProviders: IProviderActivate[]
  activeActivations: IProviderActivate[] | null
  showSearchPulse: boolean
  wrapperEl: HTMLElement | null
  shouldShowInput: boolean
  boxOptions: IBoxOptions
  clipboardOptions: IClipboardOptions
  completionDisplay: string
  isUIMode: boolean
  headerActionFeedback: CoreBoxFooterFeedback | null
  shouldAnimate: () => boolean
  searchError: boolean
  showSearchProgress: boolean
  showSearchSettling: boolean
  searchPulseAnimated: boolean
  isSendModeActive: boolean
  canSubmitFeaturePrompt: boolean
  pinIcon: ITuffIcon
}>()

const searchVal = defineModel<string>('searchVal', { required: true })

const emit = defineEmits<{
  (e: 'paste'): void
  (e: 'close'): void
  (e: 'deactivate-provider', id?: string): void
  (e: 'retry-search'): void
  (e: 'submit-prompt'): void
  (e: 'toggle-pin'): void
}>()

const { t } = useI18n()
const boxInputRef = ref<InstanceType<typeof BoxInput> | null>(null)
const hasActiveTag = computed(
  () =>
    props.boxOptions.mode !== BoxMode.FEATURE &&
    (Boolean(props.clipboardOptions.last) ||
      (props.boxOptions.mode === BoxMode.FILE && (props.boxOptions.file?.paths?.length ?? 0) > 0) ||
      props.boxOptions.mode === BoxMode.COMMAND)
)

defineExpose({
  boxInputRef,
  focus: () => boxInputRef.value?.focus?.(),
  get inputEl() {
    return boxInputRef.value?.inputEl ?? null
  }
})
</script>

<template>
  <div class="CoreBox" @paste="emit('paste')">
    <!-- DivisionBox Mode Header -->
    <template v-if="isDivisionBox && showDivisionBoxHeader">
      <DivisionBoxHeader
        v-model:search-val="searchVal"
        :box-options="boxOptions"
        :show-input="showInput"
        :placeholder="inputPlaceholder"
        :providers="effectiveProviders"
        @deactivate-provider="emit('deactivate-provider', $event)"
      />
    </template>

    <!-- MainBox Mode Header -->
    <template v-else>
      <!-- The header never grows; the window does when results land, so the glow watches the
           wrapper and retracts the moment the box expands. -->
      <TxPrismGlow
        class="CoreBox-SearchGlow"
        :active="showSearchPulse"
        :intensity="0.85"
        :grow-target="wrapperEl"
      />

      <PrefixPart
        :providers="activeActivations"
        @close="emit('close')"
        @deactivate-provider="emit('deactivate-provider', $event)"
      />

      <BoxInput
        v-if="shouldShowInput"
        ref="boxInputRef"
        v-model="searchVal"
        :box-options="boxOptions"
      >
        <template #completion>
          <div class="text-sm truncate">
            {{ completionDisplay }}
          </div>
        </template>
      </BoxInput>

      <TagSection
        v-if="!isUIMode && hasActiveTag"
        :box-options="boxOptions"
        :clipboard-options="clipboardOptions"
      />

      <div
        class="CoreBox-Configure"
        :class="{ 'CoreBox-Configure--input-hidden': !shouldShowInput }"
      >
        <!-- The footer's outcome, header-sized. Kept mounted while messages change, as there. -->
        <Transition name="tx-status-hint">
          <CoreBoxActionFeedback
            v-if="headerActionFeedback"
            class="CoreBox-ActionFeedback"
            placement="header"
            :feedback="headerActionFeedback"
            :animated="shouldAnimate()"
          />
        </Transition>
        <div
          v-if="shouldShowInput && searchError"
          class="CoreBox-SearchStatus CoreBox-SearchStatus--error"
        >
          <span class="sr-only" role="alert">{{ t('corebox.searchFailed') }}</span>
          <button
            class="CoreBox-SearchRetry"
            type="button"
            :aria-label="t('corebox.retrySearch')"
            :title="t('corebox.retrySearch')"
            @click.stop="emit('retry-search')"
          >
            <TuffIcon :icon="{ type: 'class', value: 'i-carbon-renew' }" />
            <span>{{ t('corebox.searchFailed') }}</span>
          </button>
        </div>
        <!-- The status texts stand in for the glow when motion is degraded (reduced motion or low
             battery), and only then. Visual only: the announcer on the wrapper speaks for them. -->
        <div
          v-else-if="shouldShowInput && showSearchProgress && !searchPulseAnimated"
          class="CoreBox-SearchStatus CoreBox-SearchStatus--progress"
          aria-hidden="true"
        >
          {{ t('corebox.searching') }}
        </div>
        <!-- Rows are up and the files are still coming. -->
        <div
          v-else-if="shouldShowInput && showSearchSettling && !searchPulseAnimated"
          class="CoreBox-SearchStatus CoreBox-SearchStatus--settling"
          aria-hidden="true"
        >
          {{ t('corebox.searchingMore') }}
        </div>
        <button
          v-if="isSendModeActive"
          class="CoreBox-SendButton"
          type="button"
          :disabled="!canSubmitFeaturePrompt"
          :aria-label="t('corebox.send')"
          @click.stop="emit('submit-prompt')"
        >
          <TuffIcon :icon="{ type: 'class', value: 'i-ri-send-plane-2-fill' }" />
        </button>
        <TuffIcon v-else :icon="pinIcon" :alt="t('corebox.pin')" @click="emit('toggle-pin')" />
      </div>
    </template>
  </div>
</template>
