import type { TxSize, TxSpace, TxTone, TxVariant } from './vocab.js'
import { compactAttrs } from './machines.js'
import { defineTxMeta } from './meta.js'

// ---------------------------------------------------------------------------
// Badge
// ---------------------------------------------------------------------------
export const BADGE_META = defineTxMeta({
  name: 'TxBadge',
  tagName: 'tx-badge',
  category: 'display',
  surfaceRole: 'content',
  parts: ['root', 'dot'],
  since: '1.0.0',
})

export interface BadgeMachineProps {
  tone?: TxTone
  variant?: Extract<TxVariant, 'solid' | 'soft' | 'outline'>
  size?: Extract<TxSize, 'xs' | 'sm' | 'md'>
  dot?: boolean
}

export function connectBadge(props: BadgeMachineProps = {}) {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'badge',
      'data-tx-part': 'root',
      'data-tone': props.tone ?? 'neutral',
      'data-variant': props.variant ?? 'soft',
      'data-size': props.size ?? 'sm',
      'data-dot': props.dot ? 'true' : undefined,
    }),
    dotProps: compactAttrs({
      'data-tx-part': 'dot',
      'aria-hidden': 'true',
    }),
  }
}

// ---------------------------------------------------------------------------
// Tag
// ---------------------------------------------------------------------------
export const TAG_META = defineTxMeta({
  name: 'TxTag',
  tagName: 'tx-tag',
  category: 'display',
  surfaceRole: 'content',
  parts: ['root', 'label', 'close'],
  since: '1.0.0',
})

export interface TagMachineProps {
  tone?: TxTone
  variant?: Extract<TxVariant, 'solid' | 'soft' | 'outline'>
  size?: Extract<TxSize, 'xs' | 'sm' | 'md'>
  removable?: boolean
  removeLabel?: string
}

export function connectTag(props: TagMachineProps = {}) {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'tag',
      'data-tx-part': 'root',
      'data-tone': props.tone ?? 'neutral',
      'data-variant': props.variant ?? 'soft',
      'data-size': props.size ?? 'sm',
    }),
    closeProps: compactAttrs({
      'type': 'button',
      'aria-label': props.removeLabel ?? 'Remove',
      'data-tx-part': 'close',
    }),
  }
}

// ---------------------------------------------------------------------------
// Alert
// ---------------------------------------------------------------------------
export const ALERT_META = defineTxMeta({
  name: 'TxAlert',
  tagName: 'tx-alert',
  category: 'feedback',
  surfaceRole: 'content',
  parts: ['root', 'title', 'description', 'close'],
  since: '1.0.0',
})

export interface AlertMachineProps {
  tone?: TxTone
  dismissible?: boolean
  dismissLabel?: string
}

export function connectAlert(props: AlertMachineProps = {}) {
  const tone = props.tone ?? 'info'
  const urgent = tone === 'danger' || tone === 'warning'
  return {
    rootProps: compactAttrs({
      'role': urgent ? 'alert' : 'status',
      'aria-live': urgent ? 'assertive' : 'polite',
      'data-tx-component': 'alert',
      'data-tx-part': 'root',
      'data-tone': tone,
    }),
    titleProps: compactAttrs({
      'data-tx-part': 'title',
    }),
    descriptionProps: compactAttrs({
      'data-tx-part': 'description',
    }),
    closeProps: compactAttrs({
      'type': 'button',
      'aria-label': props.dismissLabel ?? 'Dismiss alert',
      'data-tx-part': 'close',
    }),
  }
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------
export const PROGRESS_META = defineTxMeta({
  name: 'TxProgress',
  tagName: 'tx-progress',
  category: 'feedback',
  surfaceRole: 'content',
  parts: ['root', 'track', 'indicator'],
  since: '1.0.0',
})

export interface ProgressMachineProps {
  value?: number
  max?: number
  indeterminate?: boolean
  tone?: TxTone
  size?: Extract<TxSize, 'xs' | 'sm' | 'md'>
  ariaLabel?: string
}

export function connectProgress(props: ProgressMachineProps = {}) {
  const max = props.max && props.max > 0 ? props.max : 100
  const clamped = props.indeterminate
    ? undefined
    : Math.min(max, Math.max(0, props.value ?? 0))
  const percent = clamped !== undefined ? Math.round((clamped / max) * 1000) / 10 : undefined

  return {
    percent,
    rootProps: compactAttrs({
      'role': 'progressbar',
      'aria-valuemin': 0,
      'aria-valuemax': max,
      'aria-valuenow': clamped,
      'aria-label': props.ariaLabel ?? 'Progress',
      'data-tx-component': 'progress',
      'data-tx-part': 'root',
      'data-tone': props.tone ?? 'primary',
      'data-size': props.size ?? 'md',
      'data-state': props.indeterminate ? 'indeterminate' : (clamped === max ? 'complete' : 'loading'),
    }),
    trackProps: compactAttrs({
      'data-tx-part': 'track',
    }),
    indicatorProps: compactAttrs({
      'data-tx-part': 'indicator',
    }),
  }
}

// ---------------------------------------------------------------------------
// Spinner
// ---------------------------------------------------------------------------
export const SPINNER_META = defineTxMeta({
  name: 'TxSpinner',
  tagName: 'tx-spinner',
  category: 'feedback',
  surfaceRole: 'content',
  parts: ['root', 'ring'],
  since: '1.0.0',
})

export interface SpinnerMachineProps {
  size?: TxSize
  tone?: TxTone
  ariaLabel?: string
}

export function connectSpinner(props: SpinnerMachineProps = {}) {
  return {
    rootProps: compactAttrs({
      'role': 'status',
      'aria-live': 'polite',
      'aria-label': props.ariaLabel ?? 'Loading',
      'data-tx-component': 'spinner',
      'data-tx-part': 'root',
      'data-size': props.size ?? 'md',
      'data-tone': props.tone ?? 'primary',
    }),
    ringProps: compactAttrs({
      'data-tx-part': 'ring',
      'aria-hidden': 'true',
    }),
  }
}

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------
export const SKELETON_META = defineTxMeta({
  name: 'TxSkeleton',
  tagName: 'tx-skeleton',
  category: 'display',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export type TxSkeletonShape = 'text' | 'rect' | 'circle'

export interface SkeletonMachineProps {
  shape?: TxSkeletonShape
}

export function connectSkeleton(props: SkeletonMachineProps = {}) {
  return {
    rootProps: compactAttrs({
      'aria-hidden': 'true',
      'data-tx-component': 'skeleton',
      'data-tx-part': 'root',
      'data-shape': props.shape ?? 'rect',
    }),
  }
}

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------
export const AVATAR_META = defineTxMeta({
  name: 'TxAvatar',
  tagName: 'tx-avatar',
  category: 'display',
  surfaceRole: 'content',
  parts: ['root', 'image', 'fallback', 'status'],
  since: '1.0.0',
})

export type TxAvatarStatus = 'online' | 'busy' | 'offline'

export interface AvatarMachineProps {
  name?: string
  src?: string
  alt?: string
  size?: TxSize
  status?: TxAvatarStatus
}

export function getAvatarInitials(name?: string): string {
  if (!name || name.trim().length === 0)
    return '?'
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 1)
    return Array.from(parts[0]!).slice(0, 2).join('').toUpperCase()
  return `${Array.from(parts[0]!)[0] ?? ''}${Array.from(parts[parts.length - 1]!)[0] ?? ''}`.toUpperCase()
}

export function connectAvatar(props: AvatarMachineProps = {}) {
  const initials = getAvatarInitials(props.name)
  return {
    initials,
    rootProps: compactAttrs({
      'role': 'img',
      'aria-label': props.alt ?? props.name ?? 'Avatar',
      'data-tx-component': 'avatar',
      'data-tx-part': 'root',
      'data-size': props.size ?? 'md',
    }),
    imageProps: compactAttrs({
      'src': props.src,
      'alt': props.alt ?? props.name ?? '',
      'data-tx-part': 'image',
    }),
    fallbackProps: compactAttrs({
      'data-tx-part': 'fallback',
      'aria-hidden': 'true',
    }),
    statusProps: compactAttrs({
      'data-tx-part': 'status',
      'data-status': props.status,
      'aria-hidden': 'true',
    }),
  }
}

// ---------------------------------------------------------------------------
// Divider
// ---------------------------------------------------------------------------
export const DIVIDER_META = defineTxMeta({
  name: 'TxDivider',
  tagName: 'tx-divider',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root'],
  since: '1.0.0',
})

export interface DividerMachineProps {
  orientation?: 'horizontal' | 'vertical'
  spacing?: TxSpace
}

export function connectDivider(props: DividerMachineProps = {}) {
  const orientation = props.orientation ?? 'horizontal'
  return {
    rootProps: compactAttrs({
      'role': 'separator',
      'aria-orientation': orientation,
      'data-tx-component': 'divider',
      'data-tx-part': 'root',
      'data-orientation': orientation,
      'data-spacing': props.spacing ?? 'md',
    }),
  }
}

// ---------------------------------------------------------------------------
// AppShell (1.0 Flagship Zero-CSS Application Shell)
// ---------------------------------------------------------------------------
export const APP_SHELL_META = defineTxMeta({
  name: 'TxAppShell',
  tagName: 'tx-app-shell',
  category: 'layout',
  surfaceRole: 'content',
  parts: ['root', 'header', 'sidebar', 'main', 'aside'],
  since: '1.0.0',
})

export interface AppShellMachineProps {
  sidebarCollapsed?: boolean
  hasAside?: boolean
  sidebarLabel?: string
  asideLabel?: string
}

export function connectAppShell(props: AppShellMachineProps = {}) {
  return {
    rootProps: compactAttrs({
      'data-tx-component': 'app-shell',
      'data-tx-part': 'root',
      'data-sidebar-collapsed': props.sidebarCollapsed ? 'true' : 'false',
      'data-has-aside': props.hasAside ? 'true' : 'false',
    }),
    headerProps: compactAttrs({
      'data-tx-part': 'header',
    }),
    sidebarProps: compactAttrs({
      'aria-label': props.sidebarLabel ?? 'Navigation',
      'data-tx-part': 'sidebar',
    }),
    mainProps: compactAttrs({
      'data-tx-part': 'main',
    }),
    asideProps: compactAttrs({
      'aria-label': props.asideLabel ?? 'Details',
      'data-tx-part': 'aside',
    }),
  }
}

export const TX_V1_DISPLAY_EXTRA_META = Object.freeze([
  BADGE_META,
  TAG_META,
  ALERT_META,
  PROGRESS_META,
  SPINNER_META,
  SKELETON_META,
  AVATAR_META,
  DIVIDER_META,
  APP_SHELL_META,
] as const)
