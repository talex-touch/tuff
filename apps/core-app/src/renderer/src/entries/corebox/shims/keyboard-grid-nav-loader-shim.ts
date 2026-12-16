import type { KeyboardGridNavMod } from '~/modules/box/adapter/hooks/keyboard-grid-nav-loader'

let mod: KeyboardGridNavMod | null = null
let loading = false

export function getKeyboardGridNavSync(): KeyboardGridNavMod | null {
  if (!mod) warmKeyboardGridNav()
  return mod
}

export function warmKeyboardGridNav(): void {
  if (mod || loading) return
  loading = true
  void import('~/modules/box/adapter/hooks/keyboard-grid-nav')
    .then((m) => {
      mod = m
    })
    .catch(() => {})
}
