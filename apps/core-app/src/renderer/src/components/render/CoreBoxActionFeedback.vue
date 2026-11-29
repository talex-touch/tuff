<script setup lang="ts">
import type { CoreBoxFooterFeedback } from '~/modules/box/meta-actions/footer-feedback'
import { TxStatusHint } from '@talex-touch/tuffex/status-hint'
import { computed } from 'vue'

/**
 * What an action did ("已复制", "固定失败"), drawn as TuffEx's status hint: across the unified
 * full-width footer while the footer is on screen, and header-sized in the header's status slot
 * while it is not. CoreBox decides which.
 *
 * Visual only. CoreBox announces the message from one always-mounted live region on its wrapper, so
 * the hint carries none (`live=false`) and moving between the footer and the header never
 * announces it twice. Hosts keep it mounted while messages change: the next message's words morph
 * out of the last one's, and its id replays the emphasis when the same words come again.
 */
defineOptions({ name: 'CoreBoxActionFeedback' })

const props = defineProps<{
  feedback: CoreBoxFooterFeedback
  placement: 'footer' | 'header'
  /** CoreBox's motion gate (`shouldAnimate()`). False lands the hint in place, with no morph. */
  animated: boolean
}>()

const isError = computed(() => props.feedback.tone === 'error')
</script>

<template>
  <TxStatusHint
    class="CoreBoxActionFeedback"
    :class="[`is-${placement}`, isError ? 'is-error' : 'is-success']"
    :text="feedback.message"
    :tone="isError ? 'danger' : 'success'"
    :size="placement === 'footer' ? 'md' : 'sm'"
    :pulse-key="feedback.id"
    :animated="animated"
    :live="false"
  >
    <!-- The glyphs CoreBox pairs with the words, so colour alone never carries the outcome. -->
    <template #icon>
      <i
        class="CoreBoxActionFeedback-Icon"
        :class="isError ? 'i-ri-error-warning-line' : 'i-ri-checkbox-circle-line'"
      />
    </template>
  </TxStatusHint>
</template>

<style scoped lang="scss">
// Across the whole unified footer, the full height of the bar, so the wash rises out of the
// footer's own edge. The footer (`.CoreBoxFooter-Sticky`) is positioned, so it is the containing
// block. The footer drops its key hints while an outcome shows, so the words get the full width.
// It takes no pointer, since right-side interactive controls sit in a sibling container above it.
.CoreBoxActionFeedback.is-footer {
  --tx-status-hint-radius: 0;
  // The footer's `px-3`: the glyph lines up with the item icon it stands in for.
  --tx-status-hint-pad-x: 12px;

  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  inset-inline-end: 0;
  pointer-events: none;
}

// High-contrast full-width error banner (Option C): opaque-backed danger surface + inset left
// indicator strip + WCAG AA danger-mixed ink (55% danger into primary text clears >= 4.58:1 across
// light, dark and both high-contrast theme blocks per tuffex-design-rules.md).
.CoreBoxActionFeedback.is-footer.is-error {
  --tx-status-hint-wash-strength: 0.34;

  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--tx-color-danger, #f56c6c) 18%, var(--tx-bg-color, #ffffff)) 0%,
    var(--tx-color-danger-light-9, #fef0f0) 52%,
    color-mix(in srgb, var(--tx-color-danger-light-9, #fef0f0) 86%, var(--tx-bg-color, #ffffff))
      100%
  );
  box-shadow: inset 3.5px 0 0 var(--tx-status-chip-danger, var(--tx-color-danger, #f56c6c));
  color: color-mix(
    in srgb,
    var(--tx-color-danger, #f56c6c) 55%,
    var(--tx-text-color-primary, #303133)
  );
}

.CoreBoxActionFeedback.is-footer.is-error.has-controls {
  padding-inline-end: 260px;
}

// First in the header's Configure row: it gives up width before the buttons beside it do.
.CoreBoxActionFeedback.is-header {
  flex: 0 1 auto;
  min-width: 0;
}
</style>
