import path from 'node:path'
import type { TalexTouch } from '@talex-touch/utils'
import { buildWindowArgs } from '@talex-touch/utils/renderer/window-role'
import { app, session } from 'electron'
import { TouchWindow } from '../../core/touch-window'
import { buildWindowWebPreferences } from '../../core/window-security-profile'
import { getCoreBoxRendererPath, getCoreBoxRendererUrl, isDevMode } from '../../utils/renderer-url'
import { QUICK_CAMERA_SESSION_PARTITION, installQuickCameraSessionPolicy } from './session-policy'

export const QUICK_CAMERA_WINDOW_WIDTH = 480
export const QUICK_CAMERA_WINDOW_HEIGHT = 380
export const QUICK_CAMERA_SURFACE_QUERY = 'surface=quick-camera'
export const QUICK_CAMERA_HASH_ROUTE = '/quick-camera'

export interface QuickCameraWindowHandle {
  webContentsId: number
  load: () => Promise<void>
  show: () => void
  focus: () => void
  destroy: () => void
  isDestroyed: () => boolean
  onClosed: (listener: () => void) => () => void
}

export interface QuickCameraWindowFactory {
  createWindow: (onWebContentsCreated?: (webContentsId: number) => void) => QuickCameraWindowHandle
  dispose?: () => void
}

function resolvePreloadPath(): string {
  const appRoot = app?.getAppPath?.() ?? process.cwd()
  return path.join(appRoot, 'out', 'preload', 'index.js')
}

export function buildQuickCameraWindowOptions(
  targetSession: Electron.Session
): TalexTouch.TouchWindowConstructorOptions {
  return {
    title: 'Tuff Quick Camera',
    width: QUICK_CAMERA_WINDOW_WIDTH,
    height: QUICK_CAMERA_WINDOW_HEIGHT,
    minWidth: 320,
    minHeight: 260,
    frame: false,
    movable: true,
    resizable: true,
    alwaysOnTop: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    autoHideMenuBar: true,
    show: false,
    transparent: false,
    disableVibrancy: true,
    backgroundColor: '#0e1116',
    webPreferences: buildWindowWebPreferences('app', {
      preload: resolvePreloadPath(),
      session: targetSession,
      scrollBounce: false,
      additionalArguments: buildWindowArgs({ touchType: 'assistant' })
    })
  }
}

export function createElectronQuickCameraWindowFactory(): QuickCameraWindowFactory {
  let allowedWebContentsId: number | null = null
  let sessionPolicyDisposer: (() => void) | null = null

  const ensureSession = (): Electron.Session => {
    const cameraSession = session.fromPartition(QUICK_CAMERA_SESSION_PARTITION)
    if (!sessionPolicyDisposer) {
      sessionPolicyDisposer = installQuickCameraSessionPolicy(
        cameraSession,
        () => allowedWebContentsId
      )
    }
    return cameraSession
  }

  return {
    createWindow: (onWebContentsCreated) => {
      const cameraSession = ensureSession()
      const touchWindow = new TouchWindow(buildQuickCameraWindowOptions(cameraSession))
      const browserWindow = touchWindow.window
      const webContentsId = browserWindow.webContents.id

      allowedWebContentsId = webContentsId
      onWebContentsCreated?.(webContentsId)

      browserWindow.setAlwaysOnTop(true, 'floating')
      browserWindow.setFullScreenable(false)
      browserWindow.setSkipTaskbar(true)
      browserWindow.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }))

      browserWindow.once('closed', () => {
        if (allowedWebContentsId === webContentsId) {
          allowedWebContentsId = null
        }
      })

      return {
        webContentsId,
        load: async () => {
          if (isDevMode()) {
            const baseUrl = getCoreBoxRendererUrl()
            const separator = baseUrl.includes('?') ? '&' : '?'
            await touchWindow.loadURL(
              `${baseUrl}${separator}${QUICK_CAMERA_SURFACE_QUERY}#${QUICK_CAMERA_HASH_ROUTE}`
            )
          } else {
            await touchWindow.loadFile(getCoreBoxRendererPath(), {
              query: { surface: 'quick-camera' },
              hash: QUICK_CAMERA_HASH_ROUTE
            })
          }
        },
        show: () => {
          if (!browserWindow.isDestroyed()) {
            browserWindow.setAlwaysOnTop(true, 'floating')
            browserWindow.show()
          }
        },
        focus: () => {
          if (!browserWindow.isDestroyed()) {
            browserWindow.setAlwaysOnTop(true, 'floating')
            browserWindow.focus()
          }
        },
        destroy: () => {
          if (allowedWebContentsId === webContentsId) {
            allowedWebContentsId = null
          }
          if (!browserWindow.isDestroyed()) {
            browserWindow.destroy()
          }
        },
        isDestroyed: () => browserWindow.isDestroyed(),
        onClosed: (listener) => {
          browserWindow.on('closed', listener)
          return () => browserWindow.removeListener('closed', listener)
        }
      }
    },
    dispose: () => {
      allowedWebContentsId = null
      sessionPolicyDisposer?.()
      sessionPolicyDisposer = null
    }
  }
}
