<script setup lang="ts" name="CoreBoxWidgetRow">
import type { LauncherWidgetResizeDelta } from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  CoreBoxFocusZone,
  CoreBoxFooterWidgetContext,
  CoreBoxWidgetMetaExecutePayload,
  CoreBoxWidgetMetaRequest,
  CoreBoxWidgetRowExposed
} from './types'
import { computed, toRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { isCoreBoxFooterShown } from '~/modules/box/adapter/hooks/useKeyboard'
import CoreBoxWidgetCard from './CoreBoxWidgetCard.vue'
import { useCoreBoxWidgets } from './useCoreBoxWidgets'

const props = defineProps<{
  active: boolean
  focusZone: CoreBoxFocusZone
  shouldAnimate: () => boolean
}>()

const emit = defineEmits<{
  (e: 'update:focus-zone', zone: CoreBoxFocusZone): void
  (e: 'update:footer-widget', widget: CoreBoxFooterWidgetContext | null): void
  (e: 'open-meta', request: CoreBoxWidgetMetaRequest): void
  (e: 'close-corebox'): void
  (e: 'manage-widgets'): void
}>()

const { t } = useI18n()

const widgets = useCoreBoxWidgets({
  active: toRef(props, 'active'),
  onCloseCoreBox: () => emit('close-corebox'),
  onManageWidgets: () => emit('manage-widgets')
})

const animated = computed(() => props.shouldAnimate())

const footerWidget = computed<CoreBoxFooterWidgetContext | null>(() => {
  if (props.focusZone !== 'widgets') return null
  return widgets.buildFooterWidgetContext()
})

watch(
  footerWidget,
  (next) => {
    emit('update:footer-widget', next)
  },
  { immediate: true }
)

function handleCardActivate(cardId: string): void {
  widgets.selectCardById(cardId)
  if (props.focusZone !== 'widgets') {
    emit('update:focus-zone', 'widgets')
  }
  widgets.runPrimaryAction(cardId)
}

function handleCardContextMenu(cardId: string): void {
  widgets.selectCardById(cardId)
  if (props.focusZone !== 'widgets') {
    emit('update:focus-zone', 'widgets')
  }
  openCardMeta(cardId)
}

function openCardMeta(cardId?: string): void {
  const targetId = cardId ?? widgets.focusedCardId.value ?? widgets.cards.value[0]?.id
  if (!targetId) return
  const request = widgets.buildWidgetMetaRequest(targetId, isCoreBoxFooterShown())
  if (request) {
    emit('open-meta', request)
  }
}

async function executeMetaAction(payload: CoreBoxWidgetMetaExecutePayload): Promise<void> {
  if (payload.kind === 'widget') {
    await widgets.invokeCardAction(payload.cardId, payload.actionId, payload.payload)
    return
  }

  if (payload.kind === 'layout') {
    switch (payload.actionId) {
      case 'widen':
        await widgets.resizeCard(payload.cardId, 'widen')
        return
      case 'shrink':
        await widgets.resizeCard(payload.cardId, 'shrink')
        return
      case 'move-left':
        await widgets.moveCard(payload.cardId, 'left')
        return
      case 'move-right':
        await widgets.moveCard(payload.cardId, 'right')
        return
      case 'remove':
        await widgets.removeCard(payload.cardId)
        return
      default:
        return
    }
  }

  if (payload.kind === 'row') {
    if (payload.actionId === 'manage') {
      emit('manage-widgets')
      return
    }
    if (payload.actionId === 'hide') {
      await widgets.hideWidgetRow()
    }
  }
}

const exposed: CoreBoxWidgetRowExposed = {
  enterFromResults: (preferredColumnFraction?: number) => {
    const entered = widgets.enterFromResults(preferredColumnFraction)
    if (entered) {
      emit('update:focus-zone', 'widgets')
    }
    return entered
  },
  exitToResults: () => {
    if (props.focusZone !== 'results') {
      emit('update:focus-zone', 'results')
    }
  },
  stepCard: (delta: -1 | 1) => widgets.stepCard(delta),
  runPrimaryAction: () => widgets.runPrimaryAction(),
  resizeFocusedCard: (delta: LauncherWidgetResizeDelta) => {
    const id = widgets.focusedCardId.value
    if (id) void widgets.resizeCard(id, delta)
  },
  cycleFocusedCardPage: (delta: -1 | 1) => {
    const id = widgets.focusedCardId.value
    if (id) widgets.cycleCardPage(id, delta)
  },
  openFocusedCardMeta: () => openCardMeta(),
  executeMetaAction,
  getFocusedCardId: () => widgets.focusedCardId.value
}

defineExpose(exposed)
</script>

<template>
  <section
    v-if="widgets.cards.value.length > 0"
    class="CoreBoxWidgetRow"
    :class="{ 'is-animated': animated }"
    role="region"
    :aria-label="t('corebox.widgets.rowLabel')"
    data-testid="corebox-widget-row"
  >
    <div class="CoreBoxWidgetRow-Grid">
      <CoreBoxWidgetCard
        v-for="card in widgets.cards.value"
        :key="card.id"
        :card="card"
        :title="widgets.getCardTitle(card)"
        :icon="widgets.getCardIcon(card)"
        :snapshot="widgets.snapshots[card.id] ?? null"
        :focused="focusZone === 'widgets' && widgets.focusedCardId.value === card.id"
        :page-index="widgets.pageIndices[card.id] ?? 0"
        :animated="animated"
        @activate="handleCardActivate"
        @context-menu="handleCardContextMenu"
      />
    </div>
  </section>
</template>

<style scoped lang="scss">
.CoreBoxWidgetRow {
  flex: 0 0 auto;
  width: 100%;
  height: 92px;
  padding: 8px 12px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--tx-border-color-lighter);
  overflow: hidden;

  &.is-animated {
    animation: corebox-widget-row-in 0.14s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1));
    animation-fill-mode: both;
  }
}

.CoreBoxWidgetRow-Grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
  height: 76px;
}

@keyframes corebox-widget-row-in {
  0% {
    opacity: 0;
    transform: translateY(-4px);
  }
  100% {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .CoreBoxWidgetRow.is-animated {
    animation: none;
  }
}

html[data-low-battery-motion='1'] .CoreBoxWidgetRow.is-animated {
  animation: none;
}
</style>
