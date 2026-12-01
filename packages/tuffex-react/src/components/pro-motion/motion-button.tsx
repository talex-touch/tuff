import type { HTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode, PointerEvent as ReactPointerEvent } from 'react'
import type { MotionSpringConfig, MotionTransitionSpec } from './_shared'
import { hasWindow } from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { cn } from '../../utils/cn'
import { cssVars, resolveMotionTransition, springSteps, useMotionActivity } from './_shared'

export const MOTION_BUTTON_VARIANTS = [
  'slide-arrow',
  'sparkle',
  'morph',
  'color-morph',
  'pulse',
  'rotate',
  'shake',
  'ring',
  'glare',
  'text-reveal',
  'magnetic',
  'expand-ring',
  'focus-blur',
] as const

export const MOTION_BUTTON_SOURCE_IDS = [
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '11',
  '12',
  '13',
  '14',
  '15',
  '16',
  '17',
  '18',
  '19',
  '20',
  '21',
  '22',
  '23',
  '24',
  '25',
  '26',
  '27',
  '28',
  '29',
  '30',
  '31',
  '32',
  '33',
  '34',
  '35',
] as const

export type MotionButtonVariant = typeof MOTION_BUTTON_VARIANTS[number]
export type MotionButtonSourceId = typeof MOTION_BUTTON_SOURCE_IDS[number]
export type MotionButtonSize = 'xs' | 'sm' | 'md' | 'lg'

export type MotionButtonIconNode = [string, Record<string, string>]
export type MotionButtonIconSource = string | readonly MotionButtonIconNode[]

export interface MotionButtonItem {
  label: string
  href?: string
  target?: string
  rel?: string
  disabled?: boolean
}

export interface MotionButtonCatalogEntry {
  sourceId: MotionButtonSourceId
  sourceLabel: string
  variant: MotionButtonVariant
  icon: string
  activeIcon?: string
  iconColor?: string
  activeIconColor?: string
  activeFill?: boolean
  holdDuration?: number
  sourceRef: string
}

export interface TxMotionButtonHandle {
  replay: () => void
  focus: () => void
}

export interface TxMotionButtonProps extends Omit<HTMLAttributes<HTMLElement>, 'onSelect' | 'onClick' | 'children'> {
  sourceId?: MotionButtonSourceId
  variant?: MotionButtonVariant
  label?: string
  activeLabel?: string
  ariaLabel?: string
  icon?: MotionButtonIconSource
  activeIcon?: MotionButtonIconSource
  iconColor?: string
  activeIconColor?: string
  activeFill?: boolean
  size?: MotionButtonSize
  disabled?: boolean
  animated?: boolean
  selected?: boolean
  count?: number
  burst?: boolean
  href?: string
  target?: string
  rel?: string
  type?: 'button' | 'submit' | 'reset'
  iconOnly?: boolean
  hoverBackground?: string
  holdDuration?: number
  spring?: MotionTransitionSpec
  magneticStrength?: number
  magneticRange?: number
  magneticSpring?: MotionSpringConfig
  items?: readonly MotionButtonItem[]
  blurAmount?: number
  opacityAmount?: number
  showBrackets?: boolean
  onClick?: (event: ReactMouseEvent<HTMLElement>) => void
  onSelect?: (item: MotionButtonItem, index: number, event: ReactMouseEvent<HTMLElement>) => void
  renderIcon?: (ctx: { active: boolean, selected: boolean }) => ReactNode
  renderActiveIcon?: (ctx: { active: boolean, selected: boolean }) => ReactNode
  renderItem?: (ctx: { item: MotionButtonItem, index: number, active: boolean }) => ReactNode
  renderReveal?: (ctx: { active: boolean }) => ReactNode
  children?: ReactNode | ((ctx: { active: boolean, selected: boolean, disabled: boolean }) => ReactNode)
}

const primary = 'var(--tx-color-primary)'
const success = 'var(--tx-color-success)'
const warning = 'var(--tx-color-warning)'
const danger = 'var(--tx-color-danger)'
const muted = 'var(--tx-text-color-placeholder)'

export const MOTION_BUTTON_CATALOG: readonly MotionButtonCatalogEntry[] = [
  { sourceId: '1', sourceLabel: 'Download for Mac', variant: 'slide-arrow', icon: 'apple', activeIcon: 'arrow-right', sourceRef: 'src/data/buttons.tsx:43' },
  { sourceId: '2', sourceLabel: 'Star on GitHub', variant: 'sparkle', icon: 'github', activeIcon: 'star', activeIconColor: warning, sourceRef: 'src/data/buttons.tsx:44' },
  { sourceId: '3', sourceLabel: 'Deploy App', variant: 'morph', icon: 'cloud', activeIcon: 'cloud-upload', activeIconColor: primary, sourceRef: 'src/data/buttons.tsx:45' },
  { sourceId: '4', sourceLabel: 'Copy Hash', variant: 'morph', icon: 'copy', activeIcon: 'check', activeIconColor: success, holdDuration: 500, sourceRef: 'src/data/buttons.tsx:46' },
  { sourceId: '5', sourceLabel: 'Sponsor', variant: 'pulse', icon: 'heart', iconColor: danger, activeFill: true, sourceRef: 'src/data/buttons.tsx:47' },
  { sourceId: '6', sourceLabel: 'Share', variant: 'morph', icon: 'link', activeIcon: 'send', activeIconColor: primary, sourceRef: 'src/data/buttons.tsx:48' },
  { sourceId: '7', sourceLabel: 'Preview', variant: 'morph', icon: 'play', activeIcon: 'pause', activeIconColor: success, sourceRef: 'src/data/buttons.tsx:49' },
  { sourceId: '8', sourceLabel: 'Settings', variant: 'rotate', icon: 'settings', sourceRef: 'src/data/buttons.tsx:50' },
  { sourceId: '9', sourceLabel: 'Delete', variant: 'shake', icon: 'trash', iconColor: danger, sourceRef: 'src/data/buttons.tsx:51' },
  { sourceId: '10', sourceLabel: 'Subscribe', variant: 'ring', icon: 'bell', activeIcon: 'bell-ring', activeIconColor: warning, sourceRef: 'src/data/buttons.tsx:52' },
  { sourceId: '11', sourceLabel: 'Search', variant: 'morph', icon: 'search', activeIcon: 'close', sourceRef: 'src/data/buttons.tsx:53' },
  { sourceId: '12', sourceLabel: 'Theme', variant: 'morph', icon: 'moon', activeIcon: 'sun', activeIconColor: warning, sourceRef: 'src/data/buttons.tsx:54' },
  { sourceId: '13', sourceLabel: 'Microphone', variant: 'morph', icon: 'mic', activeIcon: 'mic-off', activeIconColor: danger, sourceRef: 'src/data/buttons.tsx:55' },
  { sourceId: '14', sourceLabel: 'Camera', variant: 'morph', icon: 'video', activeIcon: 'video-off', activeIconColor: danger, sourceRef: 'src/data/buttons.tsx:56' },
  { sourceId: '15', sourceLabel: 'Volume', variant: 'morph', icon: 'volume', activeIcon: 'volume-off', activeIconColor: muted, sourceRef: 'src/data/buttons.tsx:57' },
  { sourceId: '16', sourceLabel: 'Lock', variant: 'morph', icon: 'lock', activeIcon: 'unlock', activeIconColor: success, sourceRef: 'src/data/buttons.tsx:58' },
  { sourceId: '17', sourceLabel: 'Directory', variant: 'morph', icon: 'folder', activeIcon: 'folder-open', activeIconColor: primary, sourceRef: 'src/data/buttons.tsx:59' },
  { sourceId: '18', sourceLabel: 'Visibility', variant: 'morph', icon: 'eye', activeIcon: 'eye-off', activeIconColor: muted, sourceRef: 'src/data/buttons.tsx:60' },
  { sourceId: '19', sourceLabel: 'Save Later', variant: 'color-morph', icon: 'bookmark', activeIcon: 'bookmark', activeIconColor: primary, activeFill: true, sourceRef: 'src/data/buttons.tsx:61' },
  { sourceId: '20', sourceLabel: 'Like', variant: 'color-morph', icon: 'thumbs-up', activeIcon: 'thumbs-up', activeIconColor: primary, activeFill: true, sourceRef: 'src/data/buttons.tsx:62' },
  { sourceId: '21', sourceLabel: 'Download', variant: 'morph', icon: 'download', activeIcon: 'check', activeIconColor: success, holdDuration: 500, sourceRef: 'src/data/buttons.tsx:63' },
  { sourceId: '22', sourceLabel: 'Upload', variant: 'morph', icon: 'upload', activeIcon: 'check', activeIconColor: primary, holdDuration: 500, sourceRef: 'src/data/buttons.tsx:64' },
  { sourceId: '23', sourceLabel: 'Account', variant: 'morph', icon: 'user', activeIcon: 'user-check', activeIconColor: success, sourceRef: 'src/data/buttons.tsx:65' },
  { sourceId: '24', sourceLabel: 'Submit', variant: 'morph', icon: 'send', activeIcon: 'check', activeIconColor: success, holdDuration: 500, sourceRef: 'src/data/buttons.tsx:66' },
  { sourceId: '25', sourceLabel: 'Edit', variant: 'morph', icon: 'pen', activeIcon: 'check', activeIconColor: success, holdDuration: 500, sourceRef: 'src/data/buttons.tsx:67' },
  { sourceId: '26', sourceLabel: 'Network', variant: 'morph', icon: 'wifi', activeIcon: 'wifi-off', activeIconColor: danger, sourceRef: 'src/data/buttons.tsx:68' },
  { sourceId: '27', sourceLabel: 'Power', variant: 'morph', icon: 'battery', activeIcon: 'battery-charging', activeIconColor: success, sourceRef: 'src/data/buttons.tsx:69' },
  { sourceId: '28', sourceLabel: 'Expand', variant: 'morph', icon: 'maximize', activeIcon: 'minimize', sourceRef: 'src/data/buttons.tsx:70' },
  { sourceId: '29', sourceLabel: 'Reload', variant: 'rotate', icon: 'refresh', sourceRef: 'src/data/buttons.tsx:71' },
  { sourceId: '30', sourceLabel: 'Favorite', variant: 'color-morph', icon: 'star', activeIcon: 'star', activeIconColor: warning, activeFill: true, sourceRef: 'src/data/buttons.tsx:72' },
  { sourceId: '31', sourceLabel: 'Glare Shine', variant: 'glare', icon: 'star', sourceRef: 'src/data/buttons.tsx:73' },
  { sourceId: '32', sourceLabel: 'Text Reveal', variant: 'text-reveal', icon: 'arrow-right', sourceRef: 'src/data/buttons.tsx:74' },
  { sourceId: '33', sourceLabel: 'Magnetic Field', variant: 'magnetic', icon: 'github', sourceRef: 'src/data/buttons.tsx:75' },
  { sourceId: '34', sourceLabel: 'Expand Ring', variant: 'expand-ring', icon: 'link', sourceRef: 'src/data/buttons.tsx:76' },
  { sourceId: '35', sourceLabel: 'Focus Blur Links', variant: 'focus-blur', icon: 'link', sourceRef: 'src/data/buttons.tsx:77' },
]

export const MOTION_BUTTON_PRESETS: Readonly<Record<MotionButtonSourceId, MotionButtonCatalogEntry>>
  = Object.fromEntries(MOTION_BUTTON_CATALOG.map(entry => [entry.sourceId, entry])) as Record<MotionButtonSourceId, MotionButtonCatalogEntry>

const ICON_PATHS: Readonly<Record<string, readonly MotionButtonIconNode[]>> = {
  'arrow-right': [['path', { d: 'M5 12h14' }], ['path', { d: 'm12 5 7 7-7 7' }]],
  'github': [['path', { d: 'M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4' }], ['path', { d: 'M9 18c-4.51 2-5-2-7-2' }]],
  'star': [['path', { d: 'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2 2 9.3l6.9-1z' }]],
  'cloud': [['path', { d: 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z' }]],
  'cloud-upload': [['path', { d: 'M12 13v8' }], ['path', { d: 'M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2' }], ['path', { d: 'm8 17 4-4 4 4' }]],
  'copy': [['rect', { width: '14', height: '14', x: '8', y: '8', rx: '2' }], ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }]],
  'check': [['path', { d: 'M20 6 9 17l-5-5' }]],
  'heart': [['path', { d: 'M2 9.5a5.5 5.5 0 0 1 9.6-3.7.6.6 0 0 0 .8 0A5.5 5.5 0 0 1 22 9.5c0 2.3-1.5 4-3 5.5l-5.5 5.3a2 2 0 0 1-3 0L5 15c-1.5-1.5-3-3.2-3-5.5' }]],
  'link': [['path', { d: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7' }], ['path', { d: 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7' }]],
  'send': [['path', { d: 'M22 2 11 13' }], ['path', { d: 'm22 2-7 20-4-9-9-4Z' }]],
  'play': [['path', { d: 'M6 4l14 8-14 8z' }]],
  'pause': [['rect', { x: '14', y: '4', width: '4', height: '16', rx: '1' }], ['rect', { x: '6', y: '4', width: '4', height: '16', rx: '1' }]],
  'settings': [['circle', { cx: '12', cy: '12', r: '3' }], ['path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' }]],
  'trash': [['path', { d: 'M3 6h18' }], ['path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6' }], ['path', { d: 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }]],
  'bell': [['path', { d: 'M10.3 21a2 2 0 0 0 3.4 0' }], ['path', { d: 'M4 17h16a1 1 0 0 0 .7-1.7C19.4 14 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.4 6-2.7 7.3A1 1 0 0 0 4 17Z' }]],
  'bell-ring': [['path', { d: 'M10.3 21a2 2 0 0 0 3.4 0' }], ['path', { d: 'M4 17h16c-1.5-1.5-2-3.5-2-9a6 6 0 0 0-12 0c0 5.5-.5 7.5-2 9Z' }], ['path', { d: 'M22 8c0-2.3-.8-4.3-2-6M4 2C2.8 3.7 2 5.7 2 8' }]],
  'search': [['circle', { cx: '11', cy: '11', r: '8' }], ['path', { d: 'm21 21-4.3-4.3' }]],
  'close': [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
  'moon': [['path', { d: 'M21 12.5A9 9 0 1 1 11.5 3a7 7 0 0 0 9.5 9.5Z' }]],
  'sun': [['circle', { cx: '12', cy: '12', r: '4' }], ['path', { d: 'M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4' }]],
  'mic': [['rect', { x: '9', y: '2', width: '6', height: '13', rx: '3' }], ['path', { d: 'M19 10v2a7 7 0 0 1-14 0v-2M12 19v3' }]],
  'mic-off': [['path', { d: 'm2 2 20 20M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V5a3 3 0 0 0-5.7-1.3M17 17A7 7 0 0 1 5 12v-2M12 19v3' }]],
  'video': [['rect', { x: '2', y: '6', width: '14', height: '12', rx: '2' }], ['path', { d: 'm16 13 6 3.5v-9L16 11' }]],
  'video-off': [['path', { d: 'M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2M10.7 6H14a2 2 0 0 1 2 2v2.5l6-3.5v9M2 2l20 20' }]],
  'volume': [['path', { d: 'M11 5 6 9H3v6h3l5 4V5ZM16 9a5 5 0 0 1 0 6M19.4 5.6a9 9 0 0 1 0 12.8' }]],
  'volume-off': [['path', { d: 'M11 5 6 9H3v6h3l5 4V5Z' }], ['line', { x1: '22', x2: '16', y1: '9', y2: '15' }], ['line', { x1: '16', x2: '22', y1: '9', y2: '15' }]],
  'lock': [['rect', { width: '18', height: '11', x: '3', y: '11', rx: '2' }], ['path', { d: 'M7 11V7a5 5 0 0 1 10 0v4' }]],
  'unlock': [['rect', { width: '18', height: '11', x: '3', y: '11', rx: '2' }], ['path', { d: 'M7 11V7a5 5 0 0 1 9.9-1' }]],
  'folder': [['path', { d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9l-2.5-2.1A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z' }]],
  'folder-open': [['path', { d: 'm6 14 1.5-2.9A2 2 0 0 1 9.2 10H20a2 2 0 0 1 1.9 2.5l-1.5 6a2 2 0 0 1-2 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9l2.5 2.1H18a2 2 0 0 1 2 2v2' }]],
  'eye': [['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z' }], ['circle', { cx: '12', cy: '12', r: '3' }]],
  'eye-off': [['path', { d: 'm2 2 20 20M10.7 5.1A10.7 10.7 0 0 1 22 12a10.7 10.7 0 0 1-1.4 2.5M17.5 17.5A10.7 10.7 0 0 1 2 12a10.7 10.7 0 0 1 4.4-5.1' }]],
  'bookmark': [['path', { d: 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z' }]],
  'thumbs-up': [['path', { d: 'M7 10v12M15 5.9 14 10h5.8a2 2 0 0 1 1.9 2.6l-2.3 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.8L12 2a3.1 3.1 0 0 1 3 3.9Z' }]],
  'download': [['path', { d: 'M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5' }]],
  'upload': [['path', { d: 'M12 3v12m5-7-5-5-5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }]],
  'user': [['path', { d: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2' }], ['circle', { cx: '12', cy: '7', r: '4' }]],
  'user-check': [['path', { d: 'm16 11 2 2 4-4M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }], ['circle', { cx: '9', cy: '7', r: '4' }]],
  'pen': [['path', { d: 'M21.2 6.8a1 1 0 0 0-4-4L3.8 16.2 2.5 21.5l5.3-1.3Z' }]],
  'wifi': [['path', { d: 'M12 20h.01M2 8.8a15 15 0 0 1 20 0M5 12.9a10 10 0 0 1 14 0M8.5 16.4a5 5 0 0 1 7 0' }]],
  'wifi-off': [['path', { d: 'M12 20h.01M2 2l20 20M8.5 16.4a5 5 0 0 1 7 0M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8a15 15 0 0 0-11.3-3.8' }]],
  'battery': [['rect', { x: '2', y: '6', width: '16', height: '12', rx: '2' }], ['path', { d: 'M22 14v-4' }]],
  'battery-charging': [['path', { d: 'm11 7-3 5h4l-3 5M14.9 6H16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.9M22 14v-4M5.1 18H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2.9' }]],
  'maximize': [['path', { d: 'M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3' }]],
  'minimize': [['path', { d: 'M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3' }]],
  'refresh': [['path', { d: 'M3 12a9 9 0 0 1 15.7-6L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.7 6L3 16M8 16H3v5' }]],
}

const APPLE_PATH = 'M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z'

function ButtonGlyph({ icon, filled = false }: { icon?: MotionButtonIconSource, filled?: boolean }) {
  if (!icon)
    return null
  if (icon === 'apple') {
    return (
      <svg viewBox="0 0 384 512" width="16" height="16" fill="currentColor" aria-hidden="true">
        <path d={APPLE_PATH} />
      </svg>
    )
  }
  const nodes = typeof icon === 'string' ? ICON_PATHS[icon] : icon
  if (!nodes)
    return <span aria-hidden="true">{typeof icon === 'string' ? icon : ''}</span>
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {nodes.map(([tag, attrs], idx) => {
        if (tag === 'circle')
          return <circle key={idx} cx={attrs.cx} cy={attrs.cy} r={attrs.r} />
        if (tag === 'rect')
          return <rect key={idx} x={attrs.x} y={attrs.y} width={attrs.width} height={attrs.height} rx={attrs.rx} ry={attrs.ry} />
        if (tag === 'line')
          return <line key={idx} x1={attrs.x1} y1={attrs.y1} x2={attrs.x2} y2={attrs.y2} />
        return <path key={idx} d={attrs.d} />
      })}
    </svg>
  )
}

export const TxMotionButton = forwardRef<TxMotionButtonHandle, TxMotionButtonProps>(
  (
    {
      sourceId,
      variant: variantProp,
      label = '',
      activeLabel,
      ariaLabel,
      icon: iconProp,
      activeIcon: activeIconProp,
      iconColor,
      activeIconColor,
      activeFill,
      size = 'md',
      disabled = false,
      animated = true,
      selected,
      count,
      burst = false,
      href,
      target,
      rel,
      type = 'button',
      iconOnly = false,
      hoverBackground,
      holdDuration: holdDurationProp,
      spring: springProp,
      magneticStrength = 0.35,
      magneticRange,
      magneticSpring,
      items = [],
      blurAmount = 4,
      opacityAmount = 0.4,
      showBrackets = true,
      onClick,
      onSelect,
      renderIcon,
      renderActiveIcon,
      renderItem,
      renderReveal,
      className,
      style,
      children,
      ...rest
    },
    ref,
  ) => {
    const rootRef = useRef<HTMLElement | null>(null)
    const { active: motionActive } = useMotionActivity(rootRef, animated && !disabled)
    const preset = sourceId ? MOTION_BUTTON_PRESETS[sourceId] : undefined
    const variant: MotionButtonVariant = variantProp ?? preset?.variant ?? 'morph'
    const icon = iconProp ?? preset?.icon
    const activeIcon = activeIconProp ?? preset?.activeIcon ?? icon

    const [hovered, setHovered] = useState(false)
    const [focused, setFocused] = useState(false)
    const [pressed, setPressed] = useState(false)
    const [linger, setLinger] = useState(false)
    const [replaying, setReplaying] = useState(false)
    const [replayPhase, setReplayPhase] = useState(false)
    const [replayReset, setReplayReset] = useState(false)
    const [replayIndex, setReplayIndex] = useState<number | null>(null)
    const [morphPhase, setMorphPhase] = useState<'a' | 'b' | undefined>(undefined)
    const [pointerIndex, setPointerIndex] = useState<number | null>(null)
    const [focusIndex, setFocusIndex] = useState<number | null>(null)

    const holdTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const replayTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const replayRafRef = useRef<number | undefined>(undefined)
    const magRafRef = useRef<number | undefined>(undefined)
    const magStateRef = useRef({ x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, last: undefined as number | undefined, center: undefined as { x: number, y: number } | undefined })
    const burstAnimsRef = useRef<Animation[]>([])

    const interacting = !disabled && !replayReset && (hovered || focused || pressed || replaying)
    const iconActive = !disabled && !replayReset && (interacting || linger || selected === true)
    const displayLabel = selected && activeLabel !== undefined ? activeLabel : label
    const firstColor = iconColor ?? preset?.iconColor ?? 'currentColor'
    const secondColor = activeIconColor ?? preset?.activeIconColor ?? firstColor
    const fillActive = activeFill ?? preset?.activeFill ?? false
    const holdDuration = Math.max(0, holdDurationProp ?? preset?.holdDuration ?? 0)

    const springSpec = useMemo<MotionTransitionSpec>(() => {
      if (springProp)
        return springProp
      if (variant === 'rotate' || variant === 'text-reveal')
        return { stiffness: 400, damping: 25 }
      if (variant === 'expand-ring')
        return { stiffness: 400, damping: 20 }
      if (variant === 'focus-blur')
        return { stiffness: 350, damping: 20 }
      return { stiffness: 600, damping: 25 }
    }, [springProp, variant])

    const timing = useMemo(() => resolveMotionTransition(springSpec, !motionActive), [motionActive, springSpec])
    const layoutTiming = useMemo(() => resolveMotionTransition(springProp ?? { stiffness: 500, damping: 25 }, !motionActive), [motionActive, springProp])
    const dotTiming = useMemo(() => resolveMotionTransition(springProp ?? { stiffness: 600, damping: 15 }, !motionActive), [motionActive, springProp])

    const clearHold = useCallback(() => {
      if (holdTimerRef.current !== undefined) {
        clearTimeout(holdTimerRef.current)
        holdTimerRef.current = undefined
      }
      setLinger(false)
    }, [])

    const retainIcon = useCallback((dur = holdDuration) => {
      clearHold()
      if (!motionActive || dur <= 0 || disabled)
        return
      setLinger(true)
      holdTimerRef.current = setTimeout(() => {
        holdTimerRef.current = undefined
        setLinger(false)
      }, dur)
    }, [clearHold, disabled, holdDuration, motionActive])

    const stopMagnet = useCallback(() => {
      if (magRafRef.current !== undefined && hasWindow()) {
        window.cancelAnimationFrame(magRafRef.current)
        magRafRef.current = undefined
      }
      magStateRef.current = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, last: undefined, center: undefined }
      if (rootRef.current)
        rootRef.current.style.translate = '0px 0px'
    }, [])

    const moveMagnet = useCallback((nx: number, ny: number) => {
      const m = magStateRef.current
      m.tx = nx
      m.ty = ny
      if (!motionActive || variant !== 'magnetic' || !hasWindow())
        return
      if (magRafRef.current !== undefined)
        return
      const step = (now: number) => {
        magRafRef.current = undefined
        const dt = Math.min(0.1, m.last === undefined ? 1 / 60 : Math.max(0, (now - m.last) / 1000))
        m.last = now
        const cfg = magneticSpring ?? { stiffness: 500, damping: 25 }
        ;[m.x, m.vx] = springSteps(m.x, m.vx, m.tx, cfg, dt)
        ;[m.y, m.vy] = springSteps(m.y, m.vy, m.ty, cfg, dt)
        const settled = Math.abs(m.x - m.tx) + Math.abs(m.y - m.ty) + Math.abs(m.vx) + Math.abs(m.vy) < 0.02
        if (settled) {
          m.x = m.tx
          m.y = m.ty
          m.vx = 0
          m.vy = 0
        }
        if (rootRef.current)
          rootRef.current.style.translate = `${m.x}px ${m.y}px`
        if (!settled)
          magRafRef.current = window.requestAnimationFrame(step)
        else
          m.last = undefined
      }
      magRafRef.current = window.requestAnimationFrame(step)
    }, [magneticSpring, motionActive, variant])

    const cancelReplay = useCallback(() => {
      if (replayTimerRef.current !== undefined) {
        clearTimeout(replayTimerRef.current)
        replayTimerRef.current = undefined
      }
      if (replayRafRef.current !== undefined && hasWindow()) {
        window.cancelAnimationFrame(replayRafRef.current)
        replayRafRef.current = undefined
      }
      setReplaying(false)
      setReplayReset(false)
      setReplayIndex(null)
    }, [])

    const stopBurst = useCallback(() => {
      for (const anim of burstAnimsRef.current)
        anim.cancel()
      burstAnimsRef.current = []
    }, [])

    const prevSelectedRef = useRef(selected)
    useEffect(() => {
      const was = prevSelectedRef.current
      prevSelectedRef.current = selected
      if (selected === true && was !== true && burst && motionActive && rootRef.current) {
        stopBurst()
        rootRef.current.querySelectorAll<HTMLElement>('.tx-motion-button__particle').forEach((particle) => {
          if (typeof particle.animate !== 'function')
            return
          const rad = (Number(particle.dataset.angle) * Math.PI) / 180
          const anim = particle.animate(
            [
              { transform: 'translate(0, 0) scale(0.25)', opacity: 0 },
              { transform: `translate(${Math.cos(rad) * 16}px, ${Math.sin(rad) * 16}px) scale(1)`, opacity: 1, offset: 0.3 },
              { transform: `translate(${Math.cos(rad) * 24}px, ${Math.sin(rad) * 24}px) scale(0.25)`, opacity: 0 },
            ],
            { duration: 480, easing: 'ease-out' },
          )
          burstAnimsRef.current.push(anim)
        })
      }
    }, [burst, motionActive, selected, stopBurst])

    const prevIconActiveRef = useRef(iconActive)
    useEffect(() => {
      if (prevIconActiveRef.current === iconActive)
        return
      prevIconActiveRef.current = iconActive
      if (motionActive && (variant === 'morph' || variant === 'color-morph'))
        setMorphPhase(p => (p === 'a' ? 'b' : 'a'))
    }, [iconActive, motionActive, variant])

    const replay = useCallback(() => {
      if (disabled || !motionActive)
        return
      cancelReplay()
      clearHold()
      setReplayPhase(p => !p)
      setReplayReset(true)
      const kick = () => {
        setReplayReset(false)
        setReplaying(true)
        if (variant === 'focus-blur') {
          const idx = items.findIndex(item => !item.disabled)
          setReplayIndex(idx < 0 ? null : idx)
        }
        if (variant === 'magnetic' && rootRef.current) {
          const rect = rootRef.current.getBoundingClientRect()
          const reach = magneticRange === undefined ? Infinity : Math.max(0, magneticRange / 2)
          moveMagnet(Math.min(rect.width / 4, reach) * magneticStrength, Math.min(rect.height / 4, reach) * magneticStrength)
        }
        replayTimerRef.current = setTimeout(() => {
          replayTimerRef.current = undefined
          setReplaying(false)
          setReplayIndex(null)
          if (variant === 'magnetic')
            moveMagnet(0, 0)
        }, Math.max(600, timing.duration))
      }
      if (hasWindow() && typeof window.requestAnimationFrame === 'function') {
        replayRafRef.current = window.requestAnimationFrame(() => {
          replayRafRef.current = window.requestAnimationFrame(kick)
        })
      }
      else {
        kick()
      }
    }, [cancelReplay, clearHold, disabled, items, magneticRange, magneticStrength, motionActive, moveMagnet, timing.duration, variant])

    useImperativeHandle(ref, () => ({
      replay,
      focus: () => {
        if (variant === 'focus-blur')
          rootRef.current?.querySelector<HTMLElement>('a[href], button:not(:disabled)')?.focus()
        else
          rootRef.current?.focus()
      },
    }), [replay, variant])

    useEffect(() => {
      return () => {
        clearHold()
        cancelReplay()
        stopMagnet()
        stopBurst()
      }
    }, [cancelReplay, clearHold, stopBurst, stopMagnet])

    const styles = cssVars({
      '--tx-motion-button-duration': `${timing.duration}ms`,
      '--tx-motion-button-ease': timing.easing,
      '--tx-motion-button-layout-duration': `${layoutTiming.duration}ms`,
      '--tx-motion-button-layout-ease': layoutTiming.easing,
      '--tx-motion-button-dot-duration': `${dotTiming.duration}ms`,
      '--tx-motion-button-dot-ease': dotTiming.easing,
      '--tx-motion-button-hover-bg': hoverBackground ?? 'var(--tx-fill-color)',
      '--tx-motion-button-icon-color': iconActive ? secondColor : 'currentColor',
      '--tx-motion-button-blur': `${Math.max(0, blurAmount)}px`,
      '--tx-motion-button-dim': Math.min(1, Math.max(0, opacityAmount)),
    }, style)

    if (variant === 'focus-blur') {
      const focusedItem = disabled || replayReset ? null : (pointerIndex ?? focusIndex ?? replayIndex)
      return (
        <span
          {...rest}
          ref={(el) => { rootRef.current = el }}
          className={cn(
            'tx-motion-button tx-motion-button--focus-blur',
            `tx-motion-button--${size}`,
            { 'is-animated': motionActive, 'is-disabled': disabled },
            className,
          )}
          style={styles}
          role="group"
          aria-label={ariaLabel || label || undefined}
          data-source-id={sourceId}
          data-variant={variant}
        >
          {items.map((item, idx) => {
            const isDis = disabled || item.disabled
            const cls = cn('tx-motion-button__item', {
              'is-focused': focusedItem === idx,
              'is-inactive': focusedItem !== null && focusedItem !== idx,
              'is-disabled': isDis,
            })
            const content = (
              <>
                <span className="tx-motion-button__item-label">
                  {renderItem ? renderItem({ item, index: idx, active: focusedItem === idx }) : item.label}
                </span>
                {showBrackets && <span className="tx-motion-button__brackets" aria-hidden="true" />}
              </>
            )
            const handleItemClick = (e: ReactMouseEvent<HTMLElement>) => {
              if (isDis) {
                e.preventDefault()
                e.stopPropagation()
                return
              }
              onSelect?.(item, idx, e)
            }
            if (item.href) {
              return (
                <a
                  key={`${idx}:${item.href}`}
                  className={cls}
                  href={isDis ? undefined : item.href}
                  target={item.target}
                  rel={item.rel ?? (item.target === '_blank' ? 'noopener noreferrer' : undefined)}
                  aria-disabled={isDis ? 'true' : undefined}
                  role={isDis ? 'link' : undefined}
                  tabIndex={isDis ? -1 : undefined}
                  onPointerEnter={() => !isDis && setPointerIndex(idx)}
                  onPointerLeave={() => setPointerIndex(null)}
                  onFocus={() => {
                    if (!isDis) {
                      setFocusIndex(idx)
                      setPointerIndex(null)
                    }
                  }}
                  onBlur={() => setFocusIndex(null)}
                  onClick={handleItemClick}
                >
                  {content}
                </a>
              )
            }
            return (
              <button
                key={`${idx}:${item.label}`}
                type="button"
                className={cls}
                disabled={isDis}
                aria-disabled={isDis ? 'true' : undefined}
                onPointerEnter={() => !isDis && setPointerIndex(idx)}
                onPointerLeave={() => setPointerIndex(null)}
                onFocus={() => {
                  if (!isDis) {
                    setFocusIndex(idx)
                    setPointerIndex(null)
                  }
                }}
                onBlur={() => setFocusIndex(null)}
                onClick={handleItemClick}
              >
                {content}
              </button>
            )
          })}
          {items.length === 0 && (typeof children === 'function' ? children({ active: false, selected: selected === true, disabled }) : (children ?? label))}
        </span>
      )
    }

    const bodyNode = typeof children === 'function'
      ? children({ active: iconActive, selected: selected === true, disabled })
      : (children ?? displayLabel)

    const innerContent = (
      <>
        <span className="tx-motion-button__content">
          {(icon || renderIcon) && (
            <span className="tx-motion-button__leading" aria-hidden="true">
              {(variant === 'morph' || variant === 'color-morph')
                ? (
                    <span
                      className={cn('tx-motion-button__glyph tx-motion-button__morph', morphPhase ? `is-morph-${morphPhase}` : undefined)}
                      style={{ color: iconActive ? secondColor : 'currentColor' }}
                    >
                      {renderActiveIcon
                        ? (
                            <>
                              <span className="tx-motion-button__glyph tx-motion-button__glyph--first">
                                {renderIcon ? renderIcon({ active: false, selected: selected === true }) : <ButtonGlyph icon={icon} />}
                              </span>
                              <span className="tx-motion-button__glyph tx-motion-button__glyph--second">
                                {renderActiveIcon({ active: true, selected: selected === true })}
                              </span>
                            </>
                          )
                        : renderIcon
                          ? renderIcon({ active: iconActive, selected: selected === true })
                          : <ButtonGlyph icon={iconActive ? activeIcon : icon} filled={iconActive && fillActive} />}
                    </span>
                  )
                : (
                    <>
                      <span
                        className="tx-motion-button__glyph tx-motion-button__glyph--first"
                        style={{ color: interacting && (variant === 'pulse' || variant === 'shake') ? firstColor : 'currentColor' }}
                      >
                        {renderIcon ? renderIcon({ active: false, selected: selected === true }) : <ButtonGlyph icon={icon} filled={interacting && fillActive} />}
                      </span>
                      {(variant === 'sparkle' || variant === 'ring') && (
                        <span className="tx-motion-button__glyph tx-motion-button__glyph--second" style={{ color: secondColor }}>
                          {renderActiveIcon ? renderActiveIcon({ active: true, selected: selected === true }) : <ButtonGlyph icon={activeIcon} />}
                          {variant === 'sparkle' && (
                            <>
                              <svg className="tx-motion-button__spark tx-motion-button__spark--one" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.4 7.6H22l-6.2 4.5 2.4 7.6-6.2-4.5-6.2 4.5 2.4-7.6L2 9.6h7.6z" /></svg>
                              <svg className="tx-motion-button__spark tx-motion-button__spark--two" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.4 7.6H22l-6.2 4.5 2.4 7.6-6.2-4.5-6.2 4.5 2.4-7.6L2 9.6h7.6z" /></svg>
                            </>
                          )}
                          {variant === 'ring' && <span className="tx-motion-button__notification" />}
                        </span>
                      )}
                    </>
                  )}
              {burst && (
                <span className="tx-motion-button__particles" aria-hidden="true">
                  {[1, 2, 3, 4, 5, 6, 7, 8].map(i => (
                    <i key={i} className="tx-motion-button__particle" data-angle={i * 45} />
                  ))}
                </span>
              )}
            </span>
          )}
          {!iconOnly && (
            <span className={cn('tx-motion-button__label', { 'tx-motion-button__label--reveal': variant === 'text-reveal' })}>
              {variant === 'text-reveal'
                ? (
                    <span className="tx-motion-button__label-track">
                      <span>{bodyNode}</span>
                      <span aria-hidden="true">{renderReveal ? renderReveal({ active: iconActive }) : bodyNode}</span>
                    </span>
                  )
                : bodyNode}
            </span>
          )}
          {!iconOnly && count !== undefined && <span className="tx-motion-button__count">{count}</span>}
          {variant === 'slide-arrow' && (
            <span className="tx-motion-button__trailing" aria-hidden="true">
              <span className="tx-motion-button__glyph" style={{ color: secondColor }}>
                {renderActiveIcon ? renderActiveIcon({ active: true, selected: selected === true }) : <ButtonGlyph icon={activeIcon} />}
              </span>
            </span>
          )}
        </span>
        {variant === 'glare' && <span className="tx-motion-button__glare" aria-hidden="true" />}
        {variant === 'expand-ring' && <span className="tx-motion-button__expansion" aria-hidden="true" />}
      </>
    )

    const sharedEvents = {
      onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
        if (disabled || event.pointerType === 'touch')
          return
        clearHold()
        setHovered(true)
        if (variant === 'magnetic' && rootRef.current) {
          const rect = rootRef.current.getBoundingClientRect()
          magStateRef.current.center = {
            x: rect.left + rect.width / 2 - magStateRef.current.x,
            y: rect.top + rect.height / 2 - magStateRef.current.y,
          }
        }
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        if (disabled || !motionActive || variant !== 'magnetic' || !magStateRef.current.center || event.pointerType === 'touch')
          return
        const dx = event.clientX - magStateRef.current.center.x
        const dy = event.clientY - magStateRef.current.center.y
        const inRange = magneticRange === undefined || Math.hypot(dx, dy) < Math.max(0, magneticRange)
        moveMagnet(inRange ? dx * magneticStrength : 0, inRange ? dy * magneticStrength : 0)
      },
      onPointerLeave: () => {
        setHovered(false)
        setPressed(false)
        retainIcon()
        if (variant === 'magnetic')
          moveMagnet(0, 0)
      },
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (!disabled && event.button === 0)
          setPressed(true)
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        setPressed(false)
        if (event.pointerType === 'touch')
          retainIcon(Math.max(500, holdDuration))
      },
      onPointerCancel: () => {
        setPressed(false)
        clearHold()
      },
      onFocus: () => {
        if (!disabled) {
          clearHold()
          setFocused(true)
        }
      },
      onBlur: () => {
        setFocused(false)
        setPressed(false)
        retainIcon()
      },
      onClick: (event: ReactMouseEvent<HTMLElement>) => {
        if (disabled) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        onClick?.(event)
      },
    }

    const rootClass = cn(
      'tx-motion-button',
      `tx-motion-button--${size}`,
      `tx-motion-button--${variant}`,
      replayPhase ? 'is-phase-b' : 'is-phase-a',
      {
        'is-interacting': interacting,
        'is-icon-active': iconActive,
        'is-selected': selected === true,
        'is-pressed': pressed,
        'is-disabled': disabled,
        'is-animated': motionActive,
        'is-icon-only': iconOnly,
      },
      className,
    )

    if (href) {
      return (
        <a
          {...rest}
          ref={(el) => { rootRef.current = el }}
          className={rootClass}
          style={styles}
          href={disabled ? undefined : href}
          target={target}
          rel={rel ?? (target === '_blank' ? 'noopener noreferrer' : undefined)}
          role={disabled ? 'link' : undefined}
          tabIndex={disabled ? -1 : rest.tabIndex}
          aria-label={ariaLabel || (iconOnly ? displayLabel : undefined)}
          aria-disabled={disabled ? 'true' : undefined}
          data-source-id={sourceId}
          data-variant={variant}
          {...sharedEvents}
        >
          {innerContent}
        </a>
      )
    }

    return (
      <button
        {...rest}
        ref={(el) => { rootRef.current = el }}
        type={type}
        className={rootClass}
        style={styles}
        disabled={disabled}
        aria-label={ariaLabel || (iconOnly ? displayLabel : undefined)}
        aria-disabled={disabled ? 'true' : undefined}
        aria-pressed={selected !== undefined ? selected : undefined}
        data-source-id={sourceId}
        data-variant={variant}
        {...sharedEvents}
      >
        {innerContent}
      </button>
    )
  },
)
