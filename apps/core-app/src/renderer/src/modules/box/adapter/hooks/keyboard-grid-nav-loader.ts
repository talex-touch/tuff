import * as gridNav from './keyboard-grid-nav'

export type KeyboardGridNavMod = typeof gridNav

export function getKeyboardGridNavSync(): KeyboardGridNavMod | null {
  return gridNav
}

export function warmKeyboardGridNav(): void {
  // Already loaded synchronously in default/test builds.
}
