import { hasDocument } from '@talex-touch/utils/env'
import { readonly, shallowRef } from 'vue'

const FROZEN_CLASS = 'tuff-compositor-frozen'

const frozenState = shallowRef(false)
let explicitHiddenOverride: boolean | null = null
let installed = false

function computeFrozen(): boolean {
  if (explicitHiddenOverride !== null) {
    return explicitHiddenOverride
  }
  return hasDocument() && document.hidden === true
}

function applyFreezeState(): void {
  const next = computeFrozen()
  frozenState.value = next
  if (hasDocument() && document.documentElement) {
    document.documentElement.classList.toggle(FROZEN_CLASS, next)
  }
}

function handleVisibilityChange(): void {
  if (hasDocument() && document.hidden === false && explicitHiddenOverride === true) {
    // Chromium just reported the window visible again — clear any stale hidden override so
    // reveal animations (CoreBox summon, DivisionBox entrance) are never stuck frozen.
    explicitHiddenOverride = null
  }
  applyFreezeState()
}

/**
 * Installs a lightweight document-level visibility freeze that marks
 * `html.tuff-compositor-frozen` whenever the window is hidden/occluded so
 * CSS animations, transitions, and backdrop effects stop consuming GPU/CPU cycles.
 */
export function installCompositorFreeze(): () => void {
  if (!hasDocument()) return () => {}
  if (!installed) {
    installed = true
    document.addEventListener('visibilitychange', handleVisibilityChange)
    applyFreezeState()
  }
  return () => {
    if (!installed) return
    installed = false
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    document.documentElement?.classList.remove(FROZEN_CLASS)
  }
}

/**
 * Allows native window visibility events (e.g. CoreBox `ui.summon` / `ui.trigger`)
 * to freeze/unfreeze the compositor immediately without waiting for Chromium's
 * page visibility transition.
 */
export function setCompositorFrozen(frozen: boolean): void {
  explicitHiddenOverride = frozen
  applyFreezeState()
}

/**
 * Clears any explicit visibility override so the freeze state follows Chromium's
 * `document.hidden` lifecycle directly (used by DivisionBox windows that do not receive
 * CoreBox's explicit hide trigger).
 */
export function resetCompositorFreezeOverride(): void {
  explicitHiddenOverride = null
  applyFreezeState()
}

export const isCompositorFrozen = readonly(frozenState)
