import { defineEvent } from '@talex-touch/utils/transport/event/builder'

export interface QuickCameraState {
  open: boolean
  webContentsId: number | null
  platform: string
}

export interface QuickCameraOpenResult {
  ok: boolean
  status: 'opened' | 'focused' | 'permission_denied' | 'error'
  reasonCode?: string
  message?: string
  recoveryHint?: string
}

export interface QuickCameraCopyPngRequest {
  dataUrl: string
}

export interface QuickCameraCopyPngResult {
  ok: boolean
  width?: number
  height?: number
  bytes?: number
  reasonCode?: string
  message?: string
}

/**
 * Renderer mirror of `apps/core-app/src/main/modules/quick-camera/events.ts`.
 * Parity is locked by `quick-camera.test.ts`.
 */
export const QuickCameraEvents = {
  open: defineEvent('quick-camera')
    .module('window')
    .event('open')
    .define<void, QuickCameraOpenResult>(),
  close: defineEvent('quick-camera')
    .module('window')
    .event('close')
    .define<void, { ok: boolean }>(),
  getState: defineEvent('quick-camera')
    .module('window')
    .event('get-state')
    .define<void, QuickCameraState>(),
  prepareClose: defineEvent('quick-camera')
    .module('window')
    .event('prepare-close')
    .define<void, void>(),
  copyPng: defineEvent('quick-camera')
    .module('capture')
    .event('copy-png')
    .define<QuickCameraCopyPngRequest, QuickCameraCopyPngResult>(),
  openPrivacySettings: defineEvent('quick-camera')
    .module('permission')
    .event('open-settings')
    .define<void, { ok: boolean; reasonCode?: string }>()
} as const
