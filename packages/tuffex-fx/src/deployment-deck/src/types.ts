export type DeploymentDeckStageStatus = 'pending' | 'running' | 'success' | 'error'

export type DeploymentDeckTone = 'primary' | 'info' | 'warning' | 'success' | 'danger' | 'neutral'

export type DeploymentDeckTheme = 'auto' | 'dark' | 'light'

export interface DeploymentDeckStage {
  /** Stable stage identifier. */
  id: string
  /** Display title for the stage (e.g. "Initializing", "Building"). */
  title: string
  /** Current execution status of this stage. */
  status: DeploymentDeckStageStatus
  /** Elapsed duration in seconds (number) or pre-formatted label (e.g. "2.4s"). */
  duration?: number | string
  /** Optional deterministic progress in [0, 1]. When omitted while running, an indeterminate sweep plays. */
  progress?: number
  /** Optional monospace timestamp displayed before the active log line. */
  timestamp?: string
  /** Latest single-line status log displayed in the card footer. */
  log?: string
  /** Optional log history lines shown when inspecting a stage. */
  logs?: string[]
  /** Semantic color tone for the stage LED matrix and accent. */
  tone?: DeploymentDeckTone
  /** Optional explicit CSS hex color override for the LED dot matrix accent. */
  accent?: string
}

export interface DeploymentDeckProps {
  /** Ordered pipeline or deployment stages rendered as a perspective card deck. */
  stages?: DeploymentDeckStage[]
  /** Optional controlled index of the frontmost active/inspected stage. */
  activeIndex?: number
  /** Maximum number of preceding stages visible stacked above the front card. @default 4 */
  maxVisibleStack?: number
  /** Vertical peek offset in pixels per stacked card. @default 34 */
  stackOffset?: number
  /** Number of vertical LED rows in the dot-matrix display. @default 8 */
  matrixRows?: number
  /** Height of the dot-matrix canvas area in pixels. @default 62 */
  matrixHeight?: number
  /** Whether to render the LED dot-matrix telemetry canvas inside the front card. @default true */
  showMatrix?: boolean
  /** Allow clicking stacked cards to inspect them in front. @default true */
  interactive?: boolean
  /** Color surface theme override. @default 'auto' */
  theme?: DeploymentDeckTheme
  /** Pause the LED dot-matrix animation. @default false */
  paused?: boolean
  /** Accessible region label for screen readers. @default 'Deployment stages' */
  ariaLabel?: string
}

export interface DeploymentDeckSelectPayload {
  stage: DeploymentDeckStage
  index: number
}
