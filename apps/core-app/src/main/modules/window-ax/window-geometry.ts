import type {
  AxRect,
  DisplayBounds,
  NormalizedRect,
  WindowCommandDescriptor,
  WindowGeometryCommandId
} from './types'
import { WINDOW_GEOMETRY_COMMAND_IDS } from './types'

export const MIN_WINDOW_WIDTH = 320
export const MIN_WINDOW_HEIGHT = 240
export const DEFAULT_NUDGE_PX = 48
export const DEFAULT_RESIZE_RATIO = 0.08
export const MAX_HISTORY_WINDOWS = 256
export const MAX_HISTORY_PER_WINDOW = 16

export interface GeometryComputeOptions {
  readonly nudgePx?: number
  readonly resizeStepRatio?: number
  readonly minWidth?: number
  readonly minHeight?: number
}

const GEOMETRY_COMMAND_SET = new Set<string>(WINDOW_GEOMETRY_COMMAND_IDS)

export function isWindowGeometryCommandId(value: unknown): value is WindowGeometryCommandId {
  return typeof value === 'string' && GEOMETRY_COMMAND_SET.has(value)
}

export function isSpaceCommand(
  command: WindowGeometryCommandId
): command is 'next-space' | 'previous-space' {
  return command === 'next-space' || command === 'previous-space'
}

export const WINDOW_GEOMETRY_CATALOG: readonly WindowCommandDescriptor[] = Object.freeze([
  // Halves (4)
  {
    id: 'left-half',
    title: 'Left Half',
    titleZh: '左半屏',
    category: 'halves',
    keywords: ['left', 'half', 'split', 'snap', '左半', '贴左', '二分之一'],
    shortcutHint: '⌃⌥←'
  },
  {
    id: 'right-half',
    title: 'Right Half',
    titleZh: '右半屏',
    category: 'halves',
    keywords: ['right', 'half', 'split', 'snap', '右半', '贴右', '二分之一'],
    shortcutHint: '⌃⌥→'
  },
  {
    id: 'top-half',
    title: 'Top Half',
    titleZh: '上半屏',
    category: 'halves',
    keywords: ['top', 'upper', 'half', 'split', '上半', '顶部'],
    shortcutHint: '⌃⌥↑'
  },
  {
    id: 'bottom-half',
    title: 'Bottom Half',
    titleZh: '下半屏',
    category: 'halves',
    keywords: ['bottom', 'lower', 'half', 'split', '下半', '底部'],
    shortcutHint: '⌃⌥↓'
  },
  // Thirds (5)
  {
    id: 'first-third',
    title: 'First Third',
    titleZh: '左三分之一',
    category: 'thirds',
    keywords: ['first', 'left', 'third', '1/3', '三栏', '左三分之一'],
    shortcutHint: '⌃⌥D'
  },
  {
    id: 'center-third',
    title: 'Center Third',
    titleZh: '中三分之一',
    category: 'thirds',
    keywords: ['center', 'middle', 'third', '1/3', '三栏', '中三分之一'],
    shortcutHint: '⌃⌥F'
  },
  {
    id: 'last-third',
    title: 'Last Third',
    titleZh: '右三分之一',
    category: 'thirds',
    keywords: ['last', 'right', 'third', '1/3', '三栏', '右三分之一'],
    shortcutHint: '⌃⌥G'
  },
  {
    id: 'first-two-thirds',
    title: 'First Two Thirds',
    titleZh: '左三分之二',
    category: 'thirds',
    keywords: ['first', 'two', 'thirds', '2/3', '左三分之二'],
    shortcutHint: '⌃⌥E'
  },
  {
    id: 'last-two-thirds',
    title: 'Last Two Thirds',
    titleZh: '右三分之二',
    category: 'thirds',
    keywords: ['last', 'two', 'thirds', '2/3', '右三分之二'],
    shortcutHint: '⌃⌥T'
  },
  // Quarters (4)
  {
    id: 'top-left-quarter',
    title: 'Top Left Quarter',
    titleZh: '左上四分之一',
    category: 'quarters',
    keywords: ['top', 'left', 'quarter', 'corner', '1/4', '左上角', '四分之一'],
    shortcutHint: '⌃⌥U'
  },
  {
    id: 'top-right-quarter',
    title: 'Top Right Quarter',
    titleZh: '右上四分之一',
    category: 'quarters',
    keywords: ['top', 'right', 'quarter', 'corner', '1/4', '右上角', '四分之一'],
    shortcutHint: '⌃⌥I'
  },
  {
    id: 'bottom-left-quarter',
    title: 'Bottom Left Quarter',
    titleZh: '左下四分之一',
    category: 'quarters',
    keywords: ['bottom', 'left', 'quarter', 'corner', '1/4', '左下角', '四分之一'],
    shortcutHint: '⌃⌥J'
  },
  {
    id: 'bottom-right-quarter',
    title: 'Bottom Right Quarter',
    titleZh: '右下四分之一',
    category: 'quarters',
    keywords: ['bottom', 'right', 'quarter', 'corner', '1/4', '右下角', '四分之一'],
    shortcutHint: '⌃⌥K'
  },
  // Sixths (6)
  {
    id: 'top-left-sixth',
    title: 'Top Left Sixth',
    titleZh: '左上六分之一',
    category: 'sixths',
    keywords: ['top', 'left', 'sixth', '1/6', '六宫格', '左上六分之一']
  },
  {
    id: 'top-center-sixth',
    title: 'Top Center Sixth',
    titleZh: '中上六分之一',
    category: 'sixths',
    keywords: ['top', 'center', 'middle', 'sixth', '1/6', '六宫格', '中上六分之一']
  },
  {
    id: 'top-right-sixth',
    title: 'Top Right Sixth',
    titleZh: '右上六分之一',
    category: 'sixths',
    keywords: ['top', 'right', 'sixth', '1/6', '六宫格', '右上六分之一']
  },
  {
    id: 'bottom-left-sixth',
    title: 'Bottom Left Sixth',
    titleZh: '左下六分之一',
    category: 'sixths',
    keywords: ['bottom', 'left', 'sixth', '1/6', '六宫格', '左下六分之一']
  },
  {
    id: 'bottom-center-sixth',
    title: 'Bottom Center Sixth',
    titleZh: '中下六分之一',
    category: 'sixths',
    keywords: ['bottom', 'center', 'middle', 'sixth', '1/6', '六宫格', '中下六分之一']
  },
  {
    id: 'bottom-right-sixth',
    title: 'Bottom Right Sixth',
    titleZh: '右下六分之一',
    category: 'sixths',
    keywords: ['bottom', 'right', 'sixth', '1/6', '六宫格', '右下六分之一']
  },
  // Sizing & Centering (7)
  {
    id: 'center',
    title: 'Center Window',
    titleZh: '居中窗口',
    category: 'sizing',
    keywords: ['center', 'middle', '居中'],
    shortcutHint: '⌃⌥C'
  },
  {
    id: 'center-three-quarters',
    title: 'Center Three Quarters',
    titleZh: '居中四分之三',
    category: 'sizing',
    keywords: ['center', 'three', 'quarters', '75%', '居中四分之三']
  },
  {
    id: 'reasonable-size',
    title: 'Reasonable Size',
    titleZh: '舒适尺寸',
    category: 'sizing',
    keywords: ['reasonable', 'comfortable', 'reading', 'ergonomic', '舒适', '适中尺寸']
  },
  {
    id: 'maximize',
    title: 'Maximize',
    titleZh: '最大化',
    category: 'sizing',
    keywords: ['maximize', 'full', 'fill', '最大化', '全屏填充'],
    shortcutHint: '⌃⌥↵'
  },
  {
    id: 'almost-maximize',
    title: 'Almost Maximize',
    titleZh: '近似最大化',
    category: 'sizing',
    keywords: ['almost', 'maximize', 'margin', '90%', '近似最大化', '留边最大化']
  },
  {
    id: 'maximize-height',
    title: 'Maximize Height',
    titleZh: '垂直最大化',
    category: 'sizing',
    keywords: ['maximize', 'height', 'tall', 'vertical', '垂直最大化', '拉满高度']
  },
  {
    id: 'maximize-width',
    title: 'Maximize Width',
    titleZh: '水平最大化',
    category: 'sizing',
    keywords: ['maximize', 'width', 'wide', 'horizontal', '水平最大化', '拉满宽度']
  },
  // Restore / History (1)
  {
    id: 'restore-frame',
    title: 'Restore Previous Frame',
    titleZh: '恢复上次窗口位置',
    category: 'history',
    keywords: ['restore', 'undo', 'previous', 'back', '恢复', '撤销位置'],
    shortcutHint: '⌃⌥⌫'
  },
  // Incremental Resize (4)
  {
    id: 'make-larger',
    title: 'Make Larger',
    titleZh: '放大窗口',
    category: 'resize',
    keywords: ['larger', 'bigger', 'grow', 'expand', '放大', '增大'],
    shortcutHint: '⌃⌥+'
  },
  {
    id: 'make-smaller',
    title: 'Make Smaller',
    titleZh: '缩小窗口',
    category: 'resize',
    keywords: ['smaller', 'shrink', 'reduce', '缩小', '减小'],
    shortcutHint: '⌃⌥-'
  },
  {
    id: 'make-wider',
    title: 'Make Wider',
    titleZh: '加宽窗口',
    category: 'resize',
    keywords: ['wider', 'expand', 'width', '加宽']
  },
  {
    id: 'make-narrower',
    title: 'Make Narrower',
    titleZh: '变窄窗口',
    category: 'resize',
    keywords: ['narrower', 'shrink', 'width', '变窄']
  },
  // Nudge (4)
  {
    id: 'nudge-up',
    title: 'Nudge Up',
    titleZh: '向上微调',
    category: 'nudge',
    keywords: ['nudge', 'move', 'up', '微调', '上移']
  },
  {
    id: 'nudge-down',
    title: 'Nudge Down',
    titleZh: '向下微调',
    category: 'nudge',
    keywords: ['nudge', 'move', 'down', '微调', '下移']
  },
  {
    id: 'nudge-left',
    title: 'Nudge Left',
    titleZh: '向左微调',
    category: 'nudge',
    keywords: ['nudge', 'move', 'left', '微调', '左移']
  },
  {
    id: 'nudge-right',
    title: 'Nudge Right',
    titleZh: '向右微调',
    category: 'nudge',
    keywords: ['nudge', 'move', 'right', '微调', '右移']
  },
  // Snap to Edges (4)
  {
    id: 'snap-top-edge',
    title: 'Snap to Top Edge',
    titleZh: '贴合上边缘',
    category: 'edges',
    keywords: ['snap', 'edge', 'top', '贴顶', '上边缘']
  },
  {
    id: 'snap-bottom-edge',
    title: 'Snap to Bottom Edge',
    titleZh: '贴合下边缘',
    category: 'edges',
    keywords: ['snap', 'edge', 'bottom', '贴底', '下边缘']
  },
  {
    id: 'snap-left-edge',
    title: 'Snap to Left Edge',
    titleZh: '贴合左边缘',
    category: 'edges',
    keywords: ['snap', 'edge', 'left', '贴左边缘', '左边缘']
  },
  {
    id: 'snap-right-edge',
    title: 'Snap to Right Edge',
    titleZh: '贴合右边缘',
    category: 'edges',
    keywords: ['snap', 'edge', 'right', '贴右边缘', '右边缘']
  },
  // Multi-Display (2)
  {
    id: 'next-display',
    title: 'Move to Next Display',
    titleZh: '移至下一显示器',
    category: 'display',
    keywords: ['next', 'display', 'screen', 'monitor', '下一显示器', '切屏'],
    shortcutHint: '⌃⌥⌘→'
  },
  {
    id: 'previous-display',
    title: 'Move to Previous Display',
    titleZh: '移至上一显示器',
    category: 'display',
    keywords: ['previous', 'prev', 'display', 'screen', 'monitor', '上一显示器', '切屏'],
    shortcutHint: '⌃⌥⌘←'
  },
  // Spaces (2)
  {
    id: 'next-space',
    title: 'Next Space',
    titleZh: '切换至下一桌面空间',
    category: 'spaces',
    keywords: ['next', 'space', 'desktop', 'mission control', '下一空间', '桌面空间'],
    shortcutHint: '⌃→',
    macOnly: true
  },
  {
    id: 'previous-space',
    title: 'Previous Space',
    titleZh: '切换至上一桌面空间',
    category: 'spaces',
    keywords: ['previous', 'prev', 'space', 'desktop', 'mission control', '上一空间', '桌面空间'],
    shortcutHint: '⌃←',
    macOnly: true
  }
])

/**
 * Converts a macOS AppKit Cocoa rect (bottom-left origin relative to primary screen bottom)
 * into an Accessibility (AX) / Quartz top-left origin rect.
 */
export function cocoaRectToAxRect(cocoaRect: AxRect, primaryScreenHeight: number): AxRect {
  return Object.freeze({
    x: Math.round(cocoaRect.x),
    y: Math.round(primaryScreenHeight - (cocoaRect.y + cocoaRect.height)),
    width: Math.max(1, Math.round(cocoaRect.width)),
    height: Math.max(1, Math.round(cocoaRect.height))
  })
}

export function axRectToCocoaRect(axRect: AxRect, primaryScreenHeight: number): AxRect {
  return Object.freeze({
    x: Math.round(axRect.x),
    y: Math.round(primaryScreenHeight - (axRect.y + axRect.height)),
    width: Math.max(1, Math.round(axRect.width)),
    height: Math.max(1, Math.round(axRect.height))
  })
}

export function normalizeRect(rect: AxRect): AxRect {
  return Object.freeze({
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height))
  })
}

export function intersectionArea(a: AxRect, b: AxRect): number {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= left || bottom <= top) return 0
  return (right - left) * (bottom - top)
}

export function orderDisplays(displays: readonly DisplayBounds[]): readonly DisplayBounds[] {
  return Object.freeze(
    [...displays].sort((left, right) => {
      if (left.frame.x !== right.frame.x) return left.frame.x - right.frame.x
      if (left.frame.y !== right.frame.y) return left.frame.y - right.frame.y
      return left.index - right.index
    })
  )
}

/**
 * Picks the display containing the largest portion of `rect`, falling back to nearest center.
 */
export function findDisplayForRect(
  rect: AxRect,
  displays: readonly DisplayBounds[]
): DisplayBounds {
  if (displays.length === 0) {
    throw new Error('WINDOW_AX_NO_DISPLAYS')
  }
  let bestDisplay = displays[0]!
  let bestArea = -1
  for (const display of displays) {
    const area = intersectionArea(rect, display.frame)
    if (area > bestArea) {
      bestArea = area
      bestDisplay = display
    }
  }
  if (bestArea > 0) return bestDisplay

  const centerX = rect.x + rect.width / 2
  const centerY = rect.y + rect.height / 2
  let nearestDisplay = displays[0]!
  let nearestDistSq = Number.POSITIVE_INFINITY
  for (const display of displays) {
    const dcx = display.frame.x + display.frame.width / 2
    const dcy = display.frame.y + display.frame.height / 2
    const distSq = (centerX - dcx) ** 2 + (centerY - dcy) ** 2
    if (distSq < nearestDistSq) {
      nearestDistSq = distSq
      nearestDisplay = display
    }
  }
  return nearestDisplay
}

export function clampRectToBounds(
  rect: AxRect,
  bounds: AxRect,
  minWidth = MIN_WINDOW_WIDTH,
  minHeight = MIN_WINDOW_HEIGHT
): AxRect {
  const effectiveMinWidth = Math.min(minWidth, Math.max(1, bounds.width))
  const effectiveMinHeight = Math.min(minHeight, Math.max(1, bounds.height))
  const width = Math.min(Math.max(Math.round(rect.width), effectiveMinWidth), bounds.width)
  const height = Math.min(Math.max(Math.round(rect.height), effectiveMinHeight), bounds.height)
  const maxX = bounds.x + bounds.width - width
  const maxY = bounds.y + bounds.height - height
  const x = Math.min(Math.max(Math.round(rect.x), bounds.x), maxX)
  const y = Math.min(Math.max(Math.round(rect.y), bounds.y), maxY)
  return Object.freeze({ x, y, width, height })
}

export function toNormalizedRect(rect: AxRect, bounds: AxRect): NormalizedRect {
  const safeW = Math.max(1, bounds.width)
  const safeH = Math.max(1, bounds.height)
  const clamp01 = (value: number): number => Math.min(1, Math.max(0, Number(value.toFixed(6))))
  return Object.freeze({
    x: clamp01((rect.x - bounds.x) / safeW),
    y: clamp01((rect.y - bounds.y) / safeH),
    width: clamp01(rect.width / safeW),
    height: clamp01(rect.height / safeH)
  })
}

export function fromNormalizedRect(
  normalized: NormalizedRect,
  bounds: AxRect,
  minWidth = MIN_WINDOW_WIDTH,
  minHeight = MIN_WINDOW_HEIGHT
): AxRect {
  return clampRectToBounds(
    {
      x: bounds.x + normalized.x * bounds.width,
      y: bounds.y + normalized.y * bounds.height,
      width: normalized.width * bounds.width,
      height: normalized.height * bounds.height
    },
    bounds,
    minWidth,
    minHeight
  )
}

function fractionalSlot(
  bounds: AxRect,
  xStart: number,
  xEnd: number,
  yStart: number,
  yEnd: number
): AxRect {
  const left = Math.round(bounds.x + bounds.width * xStart)
  const right = Math.round(bounds.x + bounds.width * xEnd)
  const top = Math.round(bounds.y + bounds.height * yStart)
  const bottom = Math.round(bounds.y + bounds.height * yEnd)
  return Object.freeze({
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top)
  })
}

function centerWithin(bounds: AxRect, width: number, height: number): AxRect {
  const clampedWidth = Math.min(Math.max(1, Math.round(width)), bounds.width)
  const clampedHeight = Math.min(Math.max(1, Math.round(height)), bounds.height)
  return Object.freeze({
    x: Math.round(bounds.x + (bounds.width - clampedWidth) / 2),
    y: Math.round(bounds.y + (bounds.height - clampedHeight) / 2),
    width: clampedWidth,
    height: clampedHeight
  })
}

/**
 * Computes the target AX frame for a geometry or multi-display window command.
 * Returns `null` for `restore-frame` (handled via `WindowFrameHistory`) and space commands.
 */
export function computeWindowCommandFrame(
  command: WindowGeometryCommandId,
  currentFrame: AxRect,
  displays: readonly DisplayBounds[],
  options: GeometryComputeOptions = {}
): AxRect | null {
  if (command === 'restore-frame' || isSpaceCommand(command)) {
    return null
  }
  const ordered = orderDisplays(displays)
  const currentDisplay = findDisplayForRect(currentFrame, ordered)
  const area = currentDisplay.visibleFrame
  const nudgePx = options.nudgePx ?? DEFAULT_NUDGE_PX
  const resizeRatio = options.resizeStepRatio ?? DEFAULT_RESIZE_RATIO
  const minWidth = options.minWidth ?? MIN_WINDOW_WIDTH
  const minHeight = options.minHeight ?? MIN_WINDOW_HEIGHT

  switch (command) {
    // Halves
    case 'left-half':
      return fractionalSlot(area, 0, 0.5, 0, 1)
    case 'right-half':
      return fractionalSlot(area, 0.5, 1, 0, 1)
    case 'top-half':
      return fractionalSlot(area, 0, 1, 0, 0.5)
    case 'bottom-half':
      return fractionalSlot(area, 0, 1, 0.5, 1)

    // Thirds
    case 'first-third':
      return fractionalSlot(area, 0, 1 / 3, 0, 1)
    case 'center-third':
      return fractionalSlot(area, 1 / 3, 2 / 3, 0, 1)
    case 'last-third':
      return fractionalSlot(area, 2 / 3, 1, 0, 1)
    case 'first-two-thirds':
      return fractionalSlot(area, 0, 2 / 3, 0, 1)
    case 'last-two-thirds':
      return fractionalSlot(area, 1 / 3, 1, 0, 1)

    // Quarters
    case 'top-left-quarter':
      return fractionalSlot(area, 0, 0.5, 0, 0.5)
    case 'top-right-quarter':
      return fractionalSlot(area, 0.5, 1, 0, 0.5)
    case 'bottom-left-quarter':
      return fractionalSlot(area, 0, 0.5, 0.5, 1)
    case 'bottom-right-quarter':
      return fractionalSlot(area, 0.5, 1, 0.5, 1)

    // Sixths
    case 'top-left-sixth':
      return fractionalSlot(area, 0, 1 / 3, 0, 0.5)
    case 'top-center-sixth':
      return fractionalSlot(area, 1 / 3, 2 / 3, 0, 0.5)
    case 'top-right-sixth':
      return fractionalSlot(area, 2 / 3, 1, 0, 0.5)
    case 'bottom-left-sixth':
      return fractionalSlot(area, 0, 1 / 3, 0.5, 1)
    case 'bottom-center-sixth':
      return fractionalSlot(area, 1 / 3, 2 / 3, 0.5, 1)
    case 'bottom-right-sixth':
      return fractionalSlot(area, 2 / 3, 1, 0.5, 1)

    // Sizing & Centering
    case 'center':
      return centerWithin(area, currentFrame.width, currentFrame.height)
    case 'center-three-quarters':
      return centerWithin(area, area.width * 0.75, area.height * 0.75)
    case 'reasonable-size': {
      const targetWidth = Math.min(Math.round(area.width * 0.72), 1280)
      const targetHeight = Math.min(Math.round(area.height * 0.84), 860)
      return centerWithin(area, Math.max(targetWidth, minWidth), Math.max(targetHeight, minHeight))
    }
    case 'maximize':
      return normalizeRect(area)
    case 'almost-maximize':
      return centerWithin(area, area.width * 0.9, area.height * 0.9)
    case 'maximize-height':
      return clampRectToBounds(
        { x: currentFrame.x, y: area.y, width: currentFrame.width, height: area.height },
        area,
        minWidth,
        minHeight
      )
    case 'maximize-width':
      return clampRectToBounds(
        { x: area.x, y: currentFrame.y, width: area.width, height: currentFrame.height },
        area,
        minWidth,
        minHeight
      )

    // Incremental Resize (centered around current window center)
    case 'make-larger': {
      const dx = Math.max(24, Math.round(area.width * resizeRatio))
      const dy = Math.max(20, Math.round(area.height * resizeRatio))
      return clampRectToBounds(
        {
          x: currentFrame.x - Math.round(dx / 2),
          y: currentFrame.y - Math.round(dy / 2),
          width: currentFrame.width + dx,
          height: currentFrame.height + dy
        },
        area,
        minWidth,
        minHeight
      )
    }
    case 'make-smaller': {
      const dx = Math.max(24, Math.round(area.width * resizeRatio))
      const dy = Math.max(20, Math.round(area.height * resizeRatio))
      const nextWidth = Math.max(minWidth, currentFrame.width - dx)
      const nextHeight = Math.max(minHeight, currentFrame.height - dy)
      return clampRectToBounds(
        {
          x: currentFrame.x + Math.round((currentFrame.width - nextWidth) / 2),
          y: currentFrame.y + Math.round((currentFrame.height - nextHeight) / 2),
          width: nextWidth,
          height: nextHeight
        },
        area,
        minWidth,
        minHeight
      )
    }
    case 'make-wider': {
      const dx = Math.max(24, Math.round(area.width * resizeRatio))
      return clampRectToBounds(
        {
          x: currentFrame.x - Math.round(dx / 2),
          y: currentFrame.y,
          width: currentFrame.width + dx,
          height: currentFrame.height
        },
        area,
        minWidth,
        minHeight
      )
    }
    case 'make-narrower': {
      const dx = Math.max(24, Math.round(area.width * resizeRatio))
      const nextWidth = Math.max(minWidth, currentFrame.width - dx)
      return clampRectToBounds(
        {
          x: currentFrame.x + Math.round((currentFrame.width - nextWidth) / 2),
          y: currentFrame.y,
          width: nextWidth,
          height: currentFrame.height
        },
        area,
        minWidth,
        minHeight
      )
    }

    // Nudge
    case 'nudge-up':
      return clampRectToBounds(
        { ...currentFrame, y: currentFrame.y - nudgePx },
        area,
        minWidth,
        minHeight
      )
    case 'nudge-down':
      return clampRectToBounds(
        { ...currentFrame, y: currentFrame.y + nudgePx },
        area,
        minWidth,
        minHeight
      )
    case 'nudge-left':
      return clampRectToBounds(
        { ...currentFrame, x: currentFrame.x - nudgePx },
        area,
        minWidth,
        minHeight
      )
    case 'nudge-right':
      return clampRectToBounds(
        { ...currentFrame, x: currentFrame.x + nudgePx },
        area,
        minWidth,
        minHeight
      )

    // Snap to Edges
    case 'snap-top-edge':
      return clampRectToBounds({ ...currentFrame, y: area.y }, area, minWidth, minHeight)
    case 'snap-bottom-edge':
      return clampRectToBounds(
        { ...currentFrame, y: area.y + area.height - currentFrame.height },
        area,
        minWidth,
        minHeight
      )
    case 'snap-left-edge':
      return clampRectToBounds({ ...currentFrame, x: area.x }, area, minWidth, minHeight)
    case 'snap-right-edge':
      return clampRectToBounds(
        { ...currentFrame, x: area.x + area.width - currentFrame.width },
        area,
        minWidth,
        minHeight
      )

    // Multi-Display
    case 'next-display':
    case 'previous-display': {
      if (ordered.length <= 1) {
        return clampRectToBounds(currentFrame, area, minWidth, minHeight)
      }
      const currentIdx = ordered.findIndex((d) => d.id === currentDisplay.id)
      const delta = command === 'next-display' ? 1 : -1
      const nextIdx = (currentIdx + delta + ordered.length) % ordered.length
      const targetDisplay = ordered[nextIdx]!
      const normalized = toNormalizedRect(currentFrame, area)
      return fromNormalizedRect(normalized, targetDisplay.visibleFrame, minWidth, minHeight)
    }
  }
}

/**
 * Bounded per-window frame history keyed by stable native window ID (`<pid>:id:<windowNumber>`).
 */
export class WindowFrameHistory {
  private readonly stacks = new Map<string, AxRect[]>()
  private readonly maxWindows: number
  private readonly maxDepth: number

  constructor(maxWindows = MAX_HISTORY_WINDOWS, maxDepth = MAX_HISTORY_PER_WINDOW) {
    this.maxWindows = Math.max(1, maxWindows)
    this.maxDepth = Math.max(1, maxDepth)
  }

  record(windowNativeId: string, frame: AxRect): void {
    const normalized = normalizeRect(frame)
    let stack = this.stacks.get(windowNativeId)
    if (stack) {
      // Refresh LRU position.
      this.stacks.delete(windowNativeId)
    } else {
      stack = []
    }
    const top = stack.at(-1)
    if (
      top &&
      top.x === normalized.x &&
      top.y === normalized.y &&
      top.width === normalized.width &&
      top.height === normalized.height
    ) {
      this.stacks.set(windowNativeId, stack)
      return
    }
    stack.push(normalized)
    while (stack.length > this.maxDepth) {
      stack.shift()
    }
    this.stacks.set(windowNativeId, stack)
    while (this.stacks.size > this.maxWindows) {
      const oldest = this.stacks.keys().next().value
      if (typeof oldest !== 'string') break
      this.stacks.delete(oldest)
    }
  }

  pop(windowNativeId: string): AxRect | null {
    const stack = this.stacks.get(windowNativeId)
    if (!stack || stack.length === 0) return null
    const popped = stack.pop() ?? null
    if (stack.length === 0) {
      this.stacks.delete(windowNativeId)
    }
    return popped
  }

  peek(windowNativeId: string): AxRect | null {
    return this.stacks.get(windowNativeId)?.at(-1) ?? null
  }

  clear(): void {
    this.stacks.clear()
  }

  get size(): number {
    return this.stacks.size
  }
}

export function searchWindowCommands(
  query: string,
  platform: NodeJS.Platform = process.platform
): readonly WindowCommandDescriptor[] {
  const available = WINDOW_GEOMETRY_CATALOG.filter(
    (entry) => !entry.macOnly || platform === 'darwin'
  )
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return available

  const tokens = trimmed.split(/\s+/).filter(Boolean)
  const scored: Array<{ descriptor: WindowCommandDescriptor; score: number }> = []

  for (const descriptor of available) {
    const haystack = [
      descriptor.id,
      descriptor.title,
      descriptor.titleZh,
      descriptor.category,
      ...descriptor.keywords
    ]
      .join(' ')
      .toLowerCase()

    if (!tokens.every((token) => haystack.includes(token))) continue

    let score = 10
    const lowerTitle = descriptor.title.toLowerCase()
    const lowerTitleZh = descriptor.titleZh.toLowerCase()
    if (descriptor.id === trimmed || lowerTitle === trimmed || lowerTitleZh === trimmed) {
      score += 100
    } else if (lowerTitle.startsWith(trimmed) || lowerTitleZh.startsWith(trimmed)) {
      score += 60
    } else if (descriptor.id.startsWith(trimmed)) {
      score += 50
    } else if (descriptor.keywords.some((kw) => kw.toLowerCase().startsWith(trimmed))) {
      score += 35
    }
    scored.push({ descriptor, score })
  }

  scored.sort((left, right) => right.score - left.score)
  return scored.map((entry) => entry.descriptor)
}
