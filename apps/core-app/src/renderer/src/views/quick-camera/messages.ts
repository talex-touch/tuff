import { normalizeLocale, type AppLocale } from '@talex-touch/utils/i18n/locale'

export interface QuickCameraCopyCatalog {
  title: string
  liveBadge: string
  connecting: string
  deviceSelectLabel: string
  cameraFallbackName: string
  mirrorOn: string
  mirrorOff: string
  snapToClipboard: string
  snapping: string
  closeCamera: string
  copiedToast: string
  copyFailedToast: string
  permissionDeniedTitle: string
  permissionDeniedBody: string
  noCameraTitle: string
  noCameraBody: string
  genericErrorTitle: string
  retry: string
  openPrivacySettings: string
  shortcutHint: string
}

const EN_US_MESSAGES: QuickCameraCopyCatalog = {
  title: 'Quick Camera',
  liveBadge: 'LIVE',
  connecting: 'Connecting to camera…',
  deviceSelectLabel: 'Camera device',
  cameraFallbackName: 'Camera',
  mirrorOn: 'Mirrored',
  mirrorOff: 'Mirror Off',
  snapToClipboard: 'Snap Photo to Clipboard',
  snapping: 'Copying…',
  closeCamera: 'Close camera',
  copiedToast: 'Photo copied to clipboard',
  copyFailedToast: 'Could not copy photo to clipboard',
  permissionDeniedTitle: 'Camera access is blocked',
  permissionDeniedBody: 'Grant camera permission to Tuff in System Settings, then retry.',
  noCameraTitle: 'No camera detected',
  noCameraBody: 'Connect a webcam or built-in camera and click Retry.',
  genericErrorTitle: 'Camera preview unavailable',
  retry: 'Retry',
  openPrivacySettings: 'Open Privacy Settings',
  shortcutHint: 'Space: Snap · M: Mirror · Esc: Close'
}

const ZH_CN_MESSAGES: QuickCameraCopyCatalog = {
  title: '快速相机',
  liveBadge: '实时',
  connecting: '正在连接摄像头…',
  deviceSelectLabel: '选择摄像头',
  cameraFallbackName: '摄像头',
  mirrorOn: '镜像已开',
  mirrorOff: '镜像已关',
  snapToClipboard: '拍照并复制到剪贴板',
  snapping: '正在复制…',
  closeCamera: '关闭相机',
  copiedToast: '照片已复制到剪贴板',
  copyFailedToast: '复制照片到剪贴板失败',
  permissionDeniedTitle: '摄像头权限未开启',
  permissionDeniedBody: '请在系统设置中允许 Tuff 访问摄像头后重试。',
  noCameraTitle: '未检测到摄像头',
  noCameraBody: '请确认摄像头已连接后点击重试。',
  genericErrorTitle: '无法打开摄像头预览',
  retry: '重试',
  openPrivacySettings: '打开隐私设置',
  shortcutHint: '空格：拍照 · M：镜像 · Esc：关闭'
}

const CATALOG_BY_LOCALE: Readonly<Record<AppLocale, QuickCameraCopyCatalog>> = {
  'en-US': EN_US_MESSAGES,
  'zh-CN': ZH_CN_MESSAGES
}

export function resolveQuickCameraMessages(rawLocale: unknown): QuickCameraCopyCatalog {
  const normalized =
    normalizeLocale(typeof rawLocale === 'string' ? rawLocale : undefined) ?? 'en-US'
  return CATALOG_BY_LOCALE[normalized]
}
