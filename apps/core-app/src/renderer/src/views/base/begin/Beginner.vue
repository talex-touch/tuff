<script setup lang="ts" name="Beginner">
import type { Component, Ref } from 'vue'
import { sleep } from '@talex-touch/utils/common/utils'
import { TxButton } from '@talex-touch/tuffex/button'
import { computed, markRaw, onMounted, onUnmounted, provide, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBeginnerGuide } from '~/composables/useBeginnerGuide'
import { appSetting, storageManager } from '~/modules/storage/app-storage'
import LanguageSetup from './internal/LanguageSetup.vue'

const main: Ref<HTMLElement | null> = ref(null)
const content: Ref<HTMLElement | null> = ref(null)
const component = shallowRef<Component | null>(markRaw(LanguageSetup))
const historyStack = shallowRef<Component[]>([])
const isTransitioning = ref(false)
const isClosing = ref(false)
const isCompletionPending = ref(false)
const beginnerLanguagePicked = ref(false)
const { t } = useI18n()
const { close: closeBeginnerGuide } = useBeginnerGuide()

const canBack = computed(
  () => historyStack.value.length > 0 && !isClosing.value && !isCompletionPending.value
)
const canDismiss = computed(
  () => appSetting.beginner?.init === true && !isClosing.value && !isCompletionPending.value
)
const showTopBar = computed(() => canBack.value || canDismiss.value)

if (!appSetting.beginner) {
  appSetting.beginner = {
    init: false
  }
}

async function step(
  call: { comp: Component | null; rect?: { width: number; height: number } },
  dataAction?: (storage: unknown) => void,
  options: { pushHistory?: boolean } = { pushHistory: true }
): Promise<void> {
  if (isTransitioning.value || isClosing.value) return
  if (!content.value) return

  const { comp, rect } = call
  isTransitioning.value = true

  try {
    if (!comp) {
      dataAction?.(storageManager)
      isClosing.value = true
      await sleep(220)
      component.value = null
      historyStack.value = []
      closeBeginnerGuide()
      return
    }

    content.value.style.opacity = '0'
    await sleep(180)

    dataAction?.(storageManager)

    if (rect && main.value) {
      Object.assign(main.value.style, {
        width: `${rect.width}px`,
        height: `${rect.height}px`
      })
      await sleep(200)
    }

    const nextComp = markRaw(comp)
    if (options.pushHistory !== false && component.value) {
      historyStack.value = [...historyStack.value, component.value]
    }
    component.value = nextComp
    await sleep(40)

    if (content.value) {
      content.value.style.opacity = '1'
    }
  } finally {
    isTransitioning.value = false
  }
}

function back(): void {
  if (!canBack.value || isTransitioning.value || isCompletionPending.value) return
  const stack = [...historyStack.value]
  const previous = stack.pop()
  if (!previous) return
  historyStack.value = stack
  void step({ comp: previous }, undefined, { pushHistory: false })
}

function handleDismiss(): void {
  if (!canDismiss.value || isTransitioning.value || isCompletionPending.value) return
  void step({ comp: null })
}

function handleKeyDown(event: KeyboardEvent): void {
  if (
    event.key === 'Escape' &&
    canDismiss.value &&
    !isTransitioning.value &&
    !isCompletionPending.value
  ) {
    event.preventDefault()
    event.stopPropagation()
    handleDismiss()
  }
}

provide('step', step)
provide('back', back)
provide('beginnerLanguagePicked', beginnerLanguagePicked)
provide('beginnerCompletionPending', isCompletionPending)

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown, true)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown, true)
})
</script>

<template>
  <div class="Beginner" :class="{ 'is-closing': isClosing }" role="dialog" aria-modal="true">
    <div ref="main" class="Beginner-Main fake-background transition-cubic">
      <div v-if="showTopBar" class="Beginner-TopBar">
        <TxButton v-if="canBack" variant="bare" size="sm" :disabled="isTransitioning" @click="back">
          <i class="i-ri-arrow-left-line" />
          <span>{{ t('layout.back') }}</span>
        </TxButton>
        <span v-else class="Beginner-TopBarSpacer" aria-hidden="true" />

        <TxButton
          v-if="canDismiss"
          variant="bare"
          size="sm"
          class="Beginner-CloseBtn"
          :disabled="isTransitioning"
          :aria-label="t('common.close')"
          data-testid="beginner-close-btn"
          @click="handleDismiss"
        >
          <i class="i-ri-close-line" />
        </TxButton>
      </div>
      <div
        ref="content"
        class="Beginner-Content transition-cubic"
        :class="{ 'Beginner-Content--with-topbar': showTopBar }"
      >
        <component :is="component" />
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.Beginner {
  z-index: 11000;
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  // Chrome below still owns the window drag; the overlay reclaims only its own panel, below.
  background-color: color-mix(in srgb, var(--tx-bg-color, #ffffff) 58%, transparent);
  transition: opacity 0.22s ease;

  &.is-closing {
    opacity: 0;
    pointer-events: none;

    .Beginner-Main {
      transform: translate(-50%, -50%) scale(1.03);
    }
  }

  &-Content {
    position: absolute;
    padding: 2rem;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    border-radius: 8px;
    box-sizing: border-box;

    &--with-topbar {
      padding-top: 3.5rem;
    }
  }

  &-TopBar {
    position: absolute;
    top: 1rem;
    left: 1rem;
    right: 1rem;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: space-between;
    pointer-events: none;

    > * {
      pointer-events: auto;
    }
  }

  &-TopBarSpacer {
    width: 1px;
    height: 1px;
  }

  &-CloseBtn {
    width: 30px;
    height: 30px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
    color: var(--tx-text-color-secondary);
  }

  &-Main {
    position: absolute;
    padding: 2rem;
    width: 70%;
    height: 85%;
    left: 50%;
    top: 50%;
    animation: join 0.36s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1));
    --fake-inner-opacity: 0.98;
    box-sizing: border-box;
    transform: translate(-50%, -50%);
    backdrop-filter: saturate(180%) brightness(99%) blur(50px);
    max-width: 900px;
    max-height: 600px;

    /**
     * The shell sidebar underneath marks itself `-webkit-app-region: drag`. A drag region is
     * composited per window rather than per stacking context, and `none` - the initial value -
     * does not punch through it, so presses landing on this overlay were claimed by the OS as
     * window drags and the renderer never saw a click.
     *
     * The hole has to be cut on whatever surface actually takes the hit: declaring it on this
     * panel alone leaves every descendant back at `none`, still swallowed. Everything the
     * overlay renders is interactive content, never window chrome, so the whole subtree opts out.
     */
    &,
    * {
      -webkit-app-region: no-drag;
    }
  }
}

@keyframes join {
  from {
    opacity: 0;
    transform: translate(-50%, -50%) scale(1.04);
  }

  to {
    opacity: 1;
    transform: translate(-50%, -50%) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .Beginner,
  .Beginner-Main {
    animation: none;
    transition: none;
  }
}
</style>
