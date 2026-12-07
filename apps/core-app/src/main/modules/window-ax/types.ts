export const MACOS_ACCESSIBILITY_PERMISSION = 'accessibility' as const

export const MACOS_ACCESSIBILITY_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'

export const DEFAULT_MACOS_ACCESSIBILITY_GUIDANCE =
  'macOS Accessibility permission is required to enumerate or control application windows and menu bar items. Enable it in System Settings > Privacy & Security > Accessibility.'

export interface AxRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface NormalizedRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface DisplayBounds {
  readonly id: string
  readonly index: number
  readonly isPrimary: boolean
  readonly frame: AxRect
  readonly visibleFrame: AxRect
}

export interface AxWindowInfo {
  readonly nativeId: string
  readonly pid: number
  readonly startTime: string
  readonly appName: string
  readonly bundleId: string | null
  readonly appPath: string | null
  readonly title: string
  readonly frame: AxRect
  readonly isFront: boolean
  readonly isMinimized: boolean
  readonly hasUnsavedDocument: boolean
}

export interface AxSystemSnapshot {
  readonly displays: readonly DisplayBounds[]
  readonly windows: readonly AxWindowInfo[]
}

export type WindowCommandCategory =
  | 'halves'
  | 'thirds'
  | 'quarters'
  | 'sixths'
  | 'sizing'
  | 'history'
  | 'resize'
  | 'nudge'
  | 'edges'
  | 'display'
  | 'spaces'

export const WINDOW_GEOMETRY_COMMAND_IDS = Object.freeze([
  // Halves (4)
  'left-half',
  'right-half',
  'top-half',
  'bottom-half',
  // Thirds (5)
  'first-third',
  'center-third',
  'last-third',
  'first-two-thirds',
  'last-two-thirds',
  // Quarters (4)
  'top-left-quarter',
  'top-right-quarter',
  'bottom-left-quarter',
  'bottom-right-quarter',
  // Sixths (6)
  'top-left-sixth',
  'top-center-sixth',
  'top-right-sixth',
  'bottom-left-sixth',
  'bottom-center-sixth',
  'bottom-right-sixth',
  // Sizing & Centering (7)
  'center',
  'center-three-quarters',
  'reasonable-size',
  'maximize',
  'almost-maximize',
  'maximize-height',
  'maximize-width',
  // Restore / History (1)
  'restore-frame',
  // Incremental Resize (4)
  'make-larger',
  'make-smaller',
  'make-wider',
  'make-narrower',
  // Nudge (4)
  'nudge-up',
  'nudge-down',
  'nudge-left',
  'nudge-right',
  // Snap to Edges (4)
  'snap-top-edge',
  'snap-bottom-edge',
  'snap-left-edge',
  'snap-right-edge',
  // Multi-Display (2)
  'next-display',
  'previous-display',
  // Spaces (2)
  'next-space',
  'previous-space'
] as const)

export type WindowGeometryCommandId = (typeof WINDOW_GEOMETRY_COMMAND_IDS)[number]

export interface WindowCommandDescriptor {
  readonly id: WindowGeometryCommandId
  readonly title: string
  readonly titleZh: string
  readonly category: WindowCommandCategory
  readonly keywords: readonly string[]
  readonly shortcutHint?: string
  readonly macOnly?: boolean
}

export interface WindowLayoutDisplay {
  readonly id: string
  readonly index: number
  readonly isPrimary: boolean
  readonly frame: AxRect
  readonly visibleFrame: AxRect
}

export interface WindowLayoutEntry {
  readonly appName: string
  readonly bundleId: string | null
  readonly titleHint: string
  readonly displayIndex: number
  readonly displayKey: string
  readonly frame: AxRect
  readonly relativeFrame: NormalizedRect
  readonly isFront: boolean
}

export interface WindowLayout {
  readonly version: 1
  readonly id: string
  readonly name: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly displays: readonly WindowLayoutDisplay[]
  readonly windows: readonly WindowLayoutEntry[]
}

export interface WindowLayoutSummary {
  readonly id: string
  readonly name: string
  readonly windowCount: number
  readonly displayCount: number
  readonly updatedAt: string
}

export interface WindowLayoutPlannedMove {
  readonly entry: WindowLayoutEntry
  readonly targetWindow: AxWindowInfo
  readonly targetDisplay: DisplayBounds
  readonly targetFrame: AxRect
  readonly matchScore: number
}

export interface WindowLayoutApplyPlan {
  readonly moves: readonly WindowLayoutPlannedMove[]
  readonly skippedEntries: readonly WindowLayoutEntry[]
}

export interface WindowLayoutApplyResult {
  readonly layoutId: string
  readonly layoutName: string
  readonly applied: number
  readonly skipped: number
  readonly failed: number
  readonly total: number
}

export type WindowSwitchDirection = 'forward' | 'backward'

export interface QuitSafetyAssessment {
  readonly highRisk: boolean
  readonly requiresConfirmation: boolean
  readonly reason: string
  readonly shortcutHint: string
}

export interface WindowSwitchCandidate {
  readonly window: AxWindowInfo
  readonly score: number
  readonly mruRank: number
  readonly quitSafety: QuitSafetyAssessment
}

export interface MenuBarEnumerationBudget {
  readonly maxDepth: number
  readonly maxNodes: number
  readonly maxItems: number
  readonly maxChildrenPerMenu: number
  readonly timeBudgetMs: number
  readonly timeoutMs: number
}

export interface MenuBarItemRecord {
  readonly title: string
  readonly path: readonly string[]
  readonly breadcrumb: string
  readonly shortcut: string
  readonly enabled: boolean
}

export interface MenuBarSnapshot {
  readonly appName: string
  readonly bundleId: string | null
  readonly pid: number
  readonly startTime: string
  readonly items: readonly MenuBarItemRecord[]
  readonly truncated: boolean
  readonly truncateReason: 'none' | 'depth-limit' | 'node-budget' | 'item-budget' | 'time-budget'
  readonly visitedNodes: number
  readonly elapsedMs: number
  readonly capturedAt: number
}

export interface MenuBarSearchHit {
  readonly item: MenuBarItemRecord
  readonly score: number
}

export interface WindowAxExecOptions {
  readonly timeoutMs: number
  readonly maxBufferBytes?: number
  readonly signal?: AbortSignal
  readonly cwd?: string
  readonly env?: Readonly<Record<string, string>>
}

export interface WindowAxExecResult {
  readonly stdout: string
  readonly stderr: string
}

export type WindowAxExecRunner = (
  executable: string,
  args: readonly string[],
  options: WindowAxExecOptions
) => Promise<WindowAxExecResult>

export class WindowAxPermissionError extends Error {
  readonly reason = 'permission-required' as const
  readonly permission = MACOS_ACCESSIBILITY_PERMISSION
  readonly settingsUrl = MACOS_ACCESSIBILITY_SETTINGS_URL
  readonly guidance: string

  constructor(guidance = DEFAULT_MACOS_ACCESSIBILITY_GUIDANCE) {
    super(guidance)
    this.name = 'WindowAxPermissionError'
    this.guidance = guidance
  }
}

export class WindowAxUnsupportedError extends Error {
  readonly reason: 'platform-unsupported' | 'space-control-unsupported' | 'action-unsupported'

  constructor(
    reason: 'platform-unsupported' | 'space-control-unsupported' | 'action-unsupported',
    message?: string
  ) {
    super(message ?? reason)
    this.name = 'WindowAxUnsupportedError'
    this.reason = reason
  }
}

export class WindowAxIdentityChangedError extends Error {
  readonly reason = 'native-replaced' as const

  constructor(message = 'Target window or application identity changed') {
    super(message)
    this.name = 'WindowAxIdentityChangedError'
  }
}
