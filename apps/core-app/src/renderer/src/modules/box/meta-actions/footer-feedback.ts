import { computed, shallowRef } from 'vue'

/**
 * The CoreBox footer's one-line execution feedback ("已复制", "已固定", …).
 *
 * CoreBox deliberately mounts no toast host (`AppEntrance.vue`), so an action's `toast.success`
 * never reached the screen and a copy or pin looked like it had done nothing. The footer is the
 * surface the user is already looking at: the action pipeline writes here, `CoreBoxFooter` reads,
 * and the message clears itself after `COREBOX_FOOTER_FEEDBACK_MS` (or
 * `COREBOX_FOOTER_ERROR_FEEDBACK_MS` for errors, which carry an optional action and dismiss control).
 * A newer message replaces an older one and restarts the clock.
 */

export type CoreBoxFooterFeedbackTone = 'success' | 'error'

export interface CoreBoxFooterFeedbackAction {
  label: string
  icon?: string
  onClick: () => void
}

export interface CoreBoxFooterFeedbackOptions {
  /** Short secondary hint shown beside the error title on the full-width error bar. */
  detail?: string
  /** Optional recovery action (e.g. open plugin details) shown on the full-width error bar. */
  action?: CoreBoxFooterFeedbackAction
  /** Custom dwell time in ms; defaults to 1200ms for success and 4500ms for error. */
  durationMs?: number
}

export interface CoreBoxFooterFeedback {
  /** Changes on every message, so repeating the same text still reads as a new event. */
  id: number
  tone: CoreBoxFooterFeedbackTone
  message: string
  detail?: string
  action?: CoreBoxFooterFeedbackAction
}

export const COREBOX_FOOTER_FEEDBACK_MS = 1200
export const COREBOX_FOOTER_ERROR_FEEDBACK_MS = 4500

const feedback = shallowRef<CoreBoxFooterFeedback | null>(null)
let clearTimer: ReturnType<typeof setTimeout> | null = null
let sequence = 0

export function showCoreBoxFooterFeedback(
  message: string,
  tone: CoreBoxFooterFeedbackTone = 'success',
  options?: CoreBoxFooterFeedbackOptions
): void {
  if (!message) return
  if (clearTimer) clearTimeout(clearTimer)
  sequence += 1
  feedback.value = {
    id: sequence,
    tone,
    message,
    detail: options?.detail,
    action: options?.action
  }
  const durationMs =
    options?.durationMs ??
    (tone === 'error' ? COREBOX_FOOTER_ERROR_FEEDBACK_MS : COREBOX_FOOTER_FEEDBACK_MS)
  clearTimer = setTimeout(() => {
    clearTimer = null
    feedback.value = null
  }, durationMs)
}

export function clearCoreBoxFooterFeedback(): void {
  if (clearTimer) clearTimeout(clearTimer)
  clearTimer = null
  feedback.value = null
}

export function useCoreBoxFooterFeedback() {
  return computed(() => feedback.value)
}
