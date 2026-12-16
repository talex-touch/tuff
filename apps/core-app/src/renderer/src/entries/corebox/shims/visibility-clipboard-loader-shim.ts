import type { VisibilityClipboardTools } from '~/modules/box/adapter/hooks/visibility-clipboard-loader'

let cached: VisibilityClipboardTools | null = null
let pending: Promise<VisibilityClipboardTools> | null = null

export function getVisibilityClipboardToolsSync(): VisibilityClipboardTools | null {
  return cached
}

export function loadVisibilityClipboardTools(): Promise<VisibilityClipboardTools> {
  if (cached) return Promise.resolve(cached)
  if (!pending) {
    pending = Promise.all([
      import('~/modules/box/adapter/hooks/useClipboardChannel'),
      import('~/modules/box/adapter/hooks/clipboard-autopaste')
    ]).then(([ch, ap]) => {
      cached = {
        getLatestClipboard: ch.getLatestClipboard,
        clearImplicitClipboardState: ap.clearImplicitClipboardState,
        isClipboardDismissed: ap.isClipboardDismissed,
        isClipboardFreshForAutoPaste: ap.isClipboardFreshForAutoPaste
      }
      return cached
    })
  }
  return pending
}
