export interface QuiesceCandidateWindowLike {
  isDestroyed: () => boolean
  webContents?: {
    isDestroyed: () => boolean
    isCrashed?: () => boolean
    getURL: () => string
  } | null
}

/**
 * Determines whether a `BrowserWindow` hosts a live app renderer that can acknowledge
 * `AppEvents.lifecycle.beforeQuit`.
 *
 * Prewarmed/recycled overlay stubs (`about:blank` or empty URL), hibernated/unloaded windows,
 * DevTools windows, standalone `data:` overlays, and isolated vault prompt windows do not mount
 * a renderer `TuffTransport` listener and would otherwise stall shutdown for the full 1.5 s
 * quiesce timeout.
 */
export function shouldQuiesceRendererWindow(
  window: QuiesceCandidateWindowLike | null | undefined
): boolean {
  if (!window || window.isDestroyed()) return false
  const contents = window.webContents
  if (!contents || contents.isDestroyed()) return false
  if (typeof contents.isCrashed === 'function' && contents.isCrashed()) return false

  let rawUrl = ''
  try {
    rawUrl = typeof contents.getURL === 'function' ? contents.getURL() : ''
  } catch {
    return false
  }

  const normalizedUrl = rawUrl.trim().toLowerCase()
  if (
    !normalizedUrl ||
    normalizedUrl === 'about:blank' ||
    normalizedUrl.startsWith('about:') ||
    normalizedUrl.startsWith('devtools://') ||
    normalizedUrl.startsWith('data:') ||
    normalizedUrl.startsWith('tuff-vault-prompt://')
  ) {
    return false
  }

  return true
}

export function selectQuiesceRendererWindows<T extends QuiesceCandidateWindowLike>(
  windows: readonly T[]
): T[] {
  return windows.filter((window) => shouldQuiesceRendererWindow(window))
}
