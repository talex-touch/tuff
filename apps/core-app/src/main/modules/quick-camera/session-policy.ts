import type { Event as ElectronEvent } from 'electron'

/**
 * Ephemeral (non-persistent) Electron session partition dedicated strictly to the
 * Quick Camera floating preview window. Keeping video access isolated here preserves
 * `default-session-permissions.ts`'s blanket video denial for every other window.
 */
export const QUICK_CAMERA_SESSION_PARTITION = 'tuff-quick-camera'

export interface QuickCameraMediaDetails {
  mediaTypes?: readonly string[]
  mediaType?: string
}

export interface QuickCameraPermissionSessionLike {
  setPermissionCheckHandler: (
    handler:
      | ((
          webContents: { id?: number } | null,
          permission: string,
          requestingOrigin: string,
          details: unknown
        ) => boolean)
      | null
  ) => void
  setPermissionRequestHandler: (
    handler:
      | ((
          webContents: { id?: number } | null,
          permission: string,
          callback: (granted: boolean) => void,
          details: unknown
        ) => void)
      | null
  ) => void
  setDevicePermissionHandler?: (handler: (() => boolean) | null) => void
  setDisplayMediaRequestHandler?: (
    handler: ((request: unknown, callback: (streams: Record<string, never>) => void) => void) | null
  ) => void
  on?: (event: 'will-download', listener: (event: ElectronEvent) => void) => void
  removeListener?: (event: 'will-download', listener: (event: ElectronEvent) => void) => void
}

/**
 * Allows ONLY video-only `'media'` access from the currently active Quick Camera webContents.
 * Microphone (`audio`), geolocation, notifications, clipboard, display-capture, and any other
 * window are denied fail-closed.
 */
export function isQuickCameraPermissionAllowed(
  permission: string,
  details: QuickCameraMediaDetails | undefined,
  senderWebContentsId: number | null | undefined,
  allowedWebContentsId: number | null
): boolean {
  if (allowedWebContentsId === null || senderWebContentsId !== allowedWebContentsId) {
    return false
  }
  if (permission !== 'media') {
    return false
  }

  const mediaTypes = details?.mediaTypes
  if (Array.isArray(mediaTypes)) {
    if (mediaTypes.includes('audio')) return false
    return mediaTypes.includes('video')
  }

  if (typeof details?.mediaType === 'string') {
    return details.mediaType === 'video'
  }

  // Chromium's synchronous permission check may omit mediaTypes when probing camera enumeration.
  return true
}

export function installQuickCameraSessionPolicy(
  targetSession: QuickCameraPermissionSessionLike,
  getAllowedWebContentsId: () => number | null
): () => void {
  const decide = (
    webContents: { id?: number } | null,
    permission: string,
    details: unknown
  ): boolean => {
    return isQuickCameraPermissionAllowed(
      permission,
      details as QuickCameraMediaDetails | undefined,
      webContents?.id,
      getAllowedWebContentsId()
    )
  }

  targetSession.setPermissionCheckHandler((webContents, permission, _origin, details) =>
    decide(webContents, permission, details)
  )
  targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(decide(webContents, permission, details))
  })
  targetSession.setDevicePermissionHandler?.(() => false)
  targetSession.setDisplayMediaRequestHandler?.((_request, callback) => callback({}))

  const preventDownload = (event: ElectronEvent): void => {
    event.preventDefault()
  }
  targetSession.on?.('will-download', preventDownload)

  return () => {
    targetSession.removeListener?.('will-download', preventDownload)
  }
}
