import type { ITuffIcon } from '@talex-touch/utils/types/icon'
import type {
  RaycastColorLike,
  RaycastImageAsset,
  RaycastImageLike,
  RaycastImageSource
} from './types'
import {
  sanitizeDeclarativeIcon,
  sanitizePluginSvg,
  validateSwatchColor
} from '@talex-touch/utils/core-box'
import { validateExternalUrl } from '../../../utils/external-url-policy'

/**
 * Raycast `@raycast/api` Color palette mapped onto strict, CSS-injection-safe hex colors.
 */
export const RaycastColor = Object.freeze({
  Blue: '#007AFF',
  Green: '#34C759',
  Magenta: '#AF52DE',
  Orange: '#FF9500',
  Purple: '#5856D6',
  Red: '#FF3B30',
  Yellow: '#FFCC00',
  PrimaryText: '#1F2937',
  SecondaryText: '#6B7280'
} as const)

const RAYCAST_COLOR_BY_NAME: Readonly<Record<string, string>> = Object.freeze({
  blue: RaycastColor.Blue,
  green: RaycastColor.Green,
  magenta: RaycastColor.Magenta,
  orange: RaycastColor.Orange,
  purple: RaycastColor.Purple,
  red: RaycastColor.Red,
  yellow: RaycastColor.Yellow,
  primarytext: RaycastColor.PrimaryText,
  secondarytext: RaycastColor.SecondaryText,
  'raycast-blue': RaycastColor.Blue,
  'raycast-green': RaycastColor.Green,
  'raycast-magenta': RaycastColor.Magenta,
  'raycast-orange': RaycastColor.Orange,
  'raycast-purple': RaycastColor.Purple,
  'raycast-red': RaycastColor.Red,
  'raycast-yellow': RaycastColor.Yellow,
  'raycast-primary-text': RaycastColor.PrimaryText,
  'raycast-secondary-text': RaycastColor.SecondaryText
})

/**
 * Core Raycast `@raycast/api` Icon tokens mapped onto Tuff's RemixIcon (`i-ri-*`) icon classes.
 */
export const RaycastIcon = Object.freeze({
  Alarm: 'alarm-16',
  AppWindow: 'app-window-16',
  AppWindowGrid3x3: 'app-window-grid-3x3-16',
  AppWindowList: 'app-window-list-16',
  AppWindowSidebarLeft: 'app-window-sidebar-left-16',
  ArrowClockwise: 'arrow-clockwise-16',
  ArrowDown: 'arrow-down-16',
  ArrowLeft: 'arrow-left-16',
  ArrowNe: 'arrow-ne-16',
  ArrowRight: 'arrow-right-16',
  ArrowUp: 'arrow-up-16',
  AtSymbol: 'at-symbol-16',
  Bell: 'bell-16',
  Bolt: 'bolt-16',
  Book: 'book-16',
  Bookmark: 'bookmark-16',
  Box: 'box-16',
  Bug: 'bug-16',
  Calendar: 'calendar-16',
  Check: 'check-16',
  CheckCircle: 'check-circle-16',
  Circle: 'circle-16',
  Clipboard: 'clipboard-16',
  Clock: 'clock-16',
  Cloud: 'cloud-16',
  Code: 'code-16',
  Cog: 'cog-16',
  CopyClipboard: 'copy-clipboard-16',
  Desktop: 'desktop-16',
  Document: 'document-16',
  Download: 'download-16',
  Envelope: 'envelope-16',
  ExclamationMark: 'exclamationmark-16',
  Eye: 'eye-16',
  EyeDisabled: 'eye-disabled-16',
  Filter: 'filter-16',
  Finder: 'finder-16',
  Folder: 'folder-16',
  Gear: 'gear-16',
  Globe: 'globe-16',
  Hammer: 'hammer-16',
  HardDrive: 'hard-drive-16',
  Heart: 'heart-16',
  House: 'house-16',
  Image: 'image-16',
  Info: 'info-16',
  Key: 'key-16',
  Link: 'link-16',
  List: 'list-16',
  Lock: 'lock-16',
  MagnifyingGlass: 'magnifying-glass-16',
  MemoryChip: 'memory-chip-16',
  Message: 'message-16',
  Minus: 'minus-16',
  Moon: 'moon-16',
  Music: 'music-16',
  Network: 'network-16',
  Paperclip: 'paperclip-16',
  Pause: 'pause-16',
  Pencil: 'pencil-16',
  Person: 'person-16',
  Pin: 'pin-16',
  Play: 'play-16',
  Plus: 'plus-16',
  QuestionMarkCircle: 'question-mark-circle-16',
  Rocket: 'rocket-16',
  Sidebar: 'sidebar-16',
  Sparkles: 'sparkles-16',
  Star: 'star-16',
  Stop: 'stop-16',
  Sun: 'sun-16',
  Tag: 'tag-16',
  Terminal: 'terminal-16',
  Text: 'text-16',
  Trash: 'trash-16',
  TwoPeople: 'two-people-16',
  Upload: 'upload-16',
  Video: 'video-16',
  Wand: 'wand-16',
  Warning: 'warning-16',
  Window: 'window-16',
  WrenchScrewdriver: 'wrench-screwdriver-16',
  XMarkCircle: 'xmark-circle-16'
} as const)

const RAYCAST_ICON_TO_REMIX_CLASS: Readonly<Record<string, string>> = Object.freeze({
  'alarm-16': 'i-ri-alarm-line',
  'app-window-16': 'i-ri-window-line',
  'app-window-grid-3x3-16': 'i-ri-layout-grid-line',
  'app-window-list-16': 'i-ri-list-check-2',
  'app-window-sidebar-left-16': 'i-ri-side-bar-line',
  'arrow-clockwise-16': 'i-ri-refresh-line',
  'arrow-down-16': 'i-ri-arrow-down-line',
  'arrow-left-16': 'i-ri-arrow-left-line',
  'arrow-ne-16': 'i-ri-arrow-right-up-line',
  'arrow-right-16': 'i-ri-arrow-right-line',
  'arrow-up-16': 'i-ri-arrow-up-line',
  'at-symbol-16': 'i-ri-at-line',
  'bell-16': 'i-ri-notification-3-line',
  'bolt-16': 'i-ri-flashlight-line',
  'book-16': 'i-ri-book-2-line',
  'bookmark-16': 'i-ri-bookmark-line',
  'box-16': 'i-ri-archive-line',
  'bug-16': 'i-ri-bug-line',
  'calendar-16': 'i-ri-calendar-line',
  'check-16': 'i-ri-check-line',
  'check-circle-16': 'i-ri-checkbox-circle-line',
  'circle-16': 'i-ri-checkbox-blank-circle-line',
  'clipboard-16': 'i-ri-clipboard-line',
  'clock-16': 'i-ri-time-line',
  'cloud-16': 'i-ri-cloud-line',
  'code-16': 'i-ri-code-s-slash-line',
  'cog-16': 'i-ri-settings-3-line',
  'copy-clipboard-16': 'i-ri-file-copy-line',
  'desktop-16': 'i-ri-computer-line',
  'document-16': 'i-ri-file-text-line',
  'download-16': 'i-ri-download-line',
  'envelope-16': 'i-ri-mail-line',
  'exclamationmark-16': 'i-ri-error-warning-line',
  'eye-16': 'i-ri-eye-line',
  'eye-disabled-16': 'i-ri-eye-off-line',
  'filter-16': 'i-ri-filter-3-line',
  'finder-16': 'i-ri-folder-open-line',
  'folder-16': 'i-ri-folder-line',
  'gear-16': 'i-ri-settings-3-line',
  'globe-16': 'i-ri-global-line',
  'hammer-16': 'i-ri-hammer-line',
  'hard-drive-16': 'i-ri-hard-drive-2-line',
  'heart-16': 'i-ri-heart-line',
  'house-16': 'i-ri-home-4-line',
  'image-16': 'i-ri-image-line',
  'info-16': 'i-ri-information-line',
  'key-16': 'i-ri-key-2-line',
  'link-16': 'i-ri-link',
  'list-16': 'i-ri-list-unordered',
  'lock-16': 'i-ri-lock-line',
  'magnifying-glass-16': 'i-ri-search-line',
  'memory-chip-16': 'i-ri-cpu-line',
  'message-16': 'i-ri-chat-3-line',
  'minus-16': 'i-ri-subtract-line',
  'moon-16': 'i-ri-moon-line',
  'music-16': 'i-ri-music-2-line',
  'network-16': 'i-ri-wifi-line',
  'paperclip-16': 'i-ri-attachment-2',
  'pause-16': 'i-ri-pause-line',
  'pencil-16': 'i-ri-edit-line',
  'person-16': 'i-ri-user-line',
  'pin-16': 'i-ri-pushpin-line',
  'play-16': 'i-ri-play-line',
  'plus-16': 'i-ri-add-line',
  'question-mark-circle-16': 'i-ri-question-line',
  'rocket-16': 'i-ri-rocket-line',
  'sidebar-16': 'i-ri-layout-left-line',
  'sparkles-16': 'i-ri-sparkling-line',
  'star-16': 'i-ri-star-line',
  'stop-16': 'i-ri-stop-line',
  'sun-16': 'i-ri-sun-line',
  'tag-16': 'i-ri-price-tag-3-line',
  'terminal-16': 'i-ri-terminal-box-line',
  'text-16': 'i-ri-text',
  'trash-16': 'i-ri-delete-bin-line',
  'two-people-16': 'i-ri-group-line',
  'upload-16': 'i-ri-upload-line',
  'video-16': 'i-ri-video-line',
  'wand-16': 'i-ri-magic-line',
  'warning-16': 'i-ri-alert-line',
  'window-16': 'i-ri-window-2-line',
  'wrench-screwdriver-16': 'i-ri-tools-line',
  'xmark-circle-16': 'i-ri-close-circle-line'
})

export const RaycastImageMask = Object.freeze({
  Circle: 'circle',
  RoundedRectangle: 'roundedRectangle'
} as const)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (proto === Object.prototype || proto === null) return true
  // Support plain objects constructed inside a sandboxed vm.Context realm
  return (
    Object.getPrototypeOf(proto) === null &&
    Object.prototype.toString.call(value) === '[object Object]'
  )
}

function looksLikeEmoji(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 16) return false
  // Must not look like a path, URL, icon id, or markup
  if (/[/.<>:\\]/.test(trimmed)) return false
  return /\p{Extended_Pictographic}/u.test(trimmed)
}

function isSafeRelativeAsset(value: string): boolean {
  if (!value || value.length > 512) return false
  if (
    value.startsWith('/') ||
    value.startsWith('\\') ||
    value.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) ||
    /^[a-zA-Z]:[\\/]/.test(value)
  ) {
    return false
  }
  const parts = value.split(/[\\/]+/)
  return !parts.includes('..') && !parts.includes('.')
}

/**
 * Resolves a Raycast `ColorLike` onto a strictly validated CSS swatch color string.
 * Returns `undefined` for any invalid or CSS-injection payload.
 */
export function resolveRaycastColor(
  raw: RaycastColorLike | null | undefined,
  appearance: 'light' | 'dark' = 'dark'
): string | undefined {
  if (raw === null || raw === undefined) return undefined

  let candidate: string
  if (typeof raw === 'string') {
    candidate = raw.trim()
  } else if (isPlainRecord(raw)) {
    const picked = appearance === 'dark' ? raw.dark : raw.light
    if (typeof picked !== 'string') return undefined
    candidate = picked.trim()
  } else {
    return undefined
  }

  if (!candidate) return undefined

  const named = RAYCAST_COLOR_BY_NAME[candidate.toLowerCase()]
  if (named) return named

  const validated = validateSwatchColor(candidate)
  return validated.ok ? validated.color : undefined
}

function pickSourceByAppearance(
  source: RaycastImageSource,
  appearance: 'light' | 'dark'
): string | undefined {
  if (typeof source === 'string') return source.trim()
  if (isPlainRecord(source)) {
    const picked = appearance === 'dark' ? source.dark : source.light
    return typeof picked === 'string' ? picked.trim() : undefined
  }
  return undefined
}

function resolveStringIconSource(source: string, tintColor?: string): ITuffIcon | undefined {
  const trimmed = source.trim()
  if (!trimmed) return undefined

  // 1. Known Raycast Icon token -> Tuff RemixIcon class
  const mappedClass = RAYCAST_ICON_TO_REMIX_CLASS[trimmed.toLowerCase()]
  if (mappedClass) {
    return (
      sanitizeDeclarativeIcon({
        type: 'class',
        value: mappedClass,
        ...(tintColor ? { color: tintColor } : {})
      }) ?? undefined
    )
  }

  // 2. Direct RemixIcon class passthrough if already formatted as `i-ri-*`
  if (/^i-[a-z0-9-]+$/i.test(trimmed)) {
    return (
      sanitizeDeclarativeIcon({
        type: 'class',
        value: trimmed,
        ...(tintColor ? { color: tintColor } : {})
      }) ?? undefined
    )
  }

  // 3. Inline SVG markup (strictly sanitized against XSS)
  if (trimmed.startsWith('<svg') || trimmed.startsWith('<?xml')) {
    const sanitized = sanitizePluginSvg(trimmed)
    if (!sanitized.ok) return undefined
    return (
      sanitizeDeclarativeIcon({
        type: 'svg',
        value: sanitized.svg,
        ...(tintColor ? { color: tintColor } : {})
      }) ?? undefined
    )
  }

  // 4. Emoji character
  if (looksLikeEmoji(trimmed)) {
    return sanitizeDeclarativeIcon({ type: 'emoji', value: trimmed }) ?? undefined
  }

  // 5. Strict HTTPS image URL (reject javascript:, file:, data:text/html, embedded creds)
  if (/^https:\/\//i.test(trimmed)) {
    const decision = validateExternalUrl(trimmed)
    if (!decision.allowed || decision.protocol !== 'https:') return undefined
    try {
      const parsed = new URL(decision.url)
      if (parsed.username || parsed.password) return undefined
      return {
        type: 'url',
        value: parsed.toString(),
        ...(tintColor ? { color: tintColor } : {})
      }
    } catch {
      return undefined
    }
  }

  // 6. Safe relative asset path inside extension assets folder
  if (isSafeRelativeAsset(trimmed) && /\.(?:png|jpe?g|webp|gif|svg|ico)$/i.test(trimmed)) {
    return (
      sanitizeDeclarativeIcon({
        type: 'file',
        value: trimmed,
        ...(tintColor ? { color: tintColor } : {})
      }) ?? undefined
    )
  }

  // 7. Color string passed directly as Grid/List content -> declarative swatch
  const swatchColor = resolveRaycastColor(trimmed)
  if (swatchColor) {
    return sanitizeDeclarativeIcon({ type: 'swatch', value: swatchColor }) ?? undefined
  }

  return undefined
}

/**
 * Resolves a Raycast `Image.ImageLike` into a strictly sanitized Tuff `ITuffIcon`.
 * Host file paths (`fileIcon`) are mapped to a safe generic file class icon rather
 * than exposing arbitrary filesystem probes.
 */
export function resolveRaycastIcon(
  raw: RaycastImageLike | null | undefined,
  appearance: 'light' | 'dark' = 'dark'
): ITuffIcon | undefined {
  if (raw === null || raw === undefined) return undefined

  if (typeof raw === 'string') {
    return resolveStringIconSource(raw)
  }

  if (!isPlainRecord(raw)) return undefined

  // `{ fileIcon: "/path/..." }` -> never leak host filesystem existence; render safe generic icon
  if ('fileIcon' in raw && typeof raw.fileIcon === 'string') {
    return sanitizeDeclarativeIcon({ type: 'class', value: 'i-ri-file-line' }) ?? undefined
  }

  // `{ light, dark }` source without wrapper
  if ('light' in raw && 'dark' in raw && !('source' in raw)) {
    const picked = pickSourceByAppearance(raw as unknown as RaycastImageSource, appearance)
    return picked ? resolveStringIconSource(picked) : undefined
  }

  // `ImageAsset` (`{ source, fallback?, tintColor?, mask? }`)
  if ('source' in raw) {
    const asset = raw as unknown as RaycastImageAsset
    const tint = resolveRaycastColor(asset.tintColor, appearance)
    const primarySource = pickSourceByAppearance(asset.source, appearance)
    const primary = primarySource ? resolveStringIconSource(primarySource, tint) : undefined
    if (primary) return primary

    if (asset.fallback) {
      const fallbackSource = pickSourceByAppearance(asset.fallback, appearance)
      if (fallbackSource) {
        return resolveStringIconSource(fallbackSource, tint)
      }
    }
  }

  return undefined
}
