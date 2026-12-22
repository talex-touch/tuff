import type { InjectionKey, Ref } from 'vue'
import type {
  PartialSandboxUiState,
  SandboxUiBridgeHandlers,
  SandboxUiMode,
  SandboxUiRuntimeFactory,
  SandboxUiSpec,
} from '@talex-touch/utils/intelligence/intelligence-ui'

export interface TxAiSandboxUiLabels {
  /** Out-of-frame provenance badge identifying AI-generated sandbox content. */
  aiGenerated?: string
  /** Fallback title when no explicit or spec title is provided. */
  untitled?: string
  /** Live status chip wording per lifecycle phase. */
  statusPlaceholder?: string
  statusStreaming?: string
  statusLoading?: string
  statusSandboxed?: string
  statusBlocked?: string
  statusTimedOut?: string
  statusError?: string
  /** Default placeholder status copy when `placeholderMessages` is empty. */
  buildingPlaceholder?: string
  /** Read-only streaming preview indicator copy. */
  streamingPreview?: string
  /** Out-of-frame toolbar button labels and accessible names. */
  expand?: string
  collapse?: string
  close?: string
  zoomIn?: string
  zoomOut?: string
  zoomReset?: string
  reload?: string
  viewSource?: string
  viewRendered?: string
  exportHtml?: string
  copiedHtml?: string
  dockCanvas?: string
  detachWindow?: string
  pinCorebox?: string
  exportPng?: string
  exportPdf?: string
  statusSuspended?: string
  suspendedTitle?: string
  suspendedMessage?: string
  resumeView?: string
  /** Source viewer tab labels and copy action. */
  tabHtml?: string
  tabCss?: string
  tabJs?: string
  tabStandalone?: string
  copyCode?: string
  copiedCode?: string
  /** Error, timeout, blocked, and no-runtime fallback alerts. */
  errorTitle?: string
  blockedTitle?: string
  timedOutTitle?: string
  timedOutMessage?: string
  noRuntimeTitle?: string
  noRuntimeMessage?: string
  askFix?: string
  inspectSource?: string
}

export interface TxAiSandboxUiProps {
  spec?: SandboxUiSpec | null
  streaming?: PartialSandboxUiState | null
  runtime?: SandboxUiRuntimeFactory | null
  handlers?: SandboxUiBridgeHandlers
  mode?: SandboxUiMode
  title?: string
  loading?: boolean
  suspended?: boolean
  labels?: TxAiSandboxUiLabels
}

export const DEFAULT_SANDBOX_UI_LABELS: Required<TxAiSandboxUiLabels> = {
  aiGenerated: 'AI generated',
  untitled: 'Interactive view',
  statusPlaceholder: 'Streaming',
  statusStreaming: 'Streaming',
  statusLoading: 'Loading',
  statusSandboxed: 'Sandboxed',
  statusBlocked: 'Blocked',
  statusTimedOut: 'Error',
  statusError: 'Error',
  buildingPlaceholder: 'Preparing interactive view…',
  streamingPreview: 'Live preview · read-only while streaming',
  expand: 'Expand',
  collapse: 'Collapse',
  close: 'Close',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  zoomReset: 'Reset zoom',
  reload: 'Reload',
  viewSource: 'View source',
  viewRendered: 'View rendered',
  exportHtml: 'Export HTML',
  copiedHtml: 'Copied HTML',
  dockCanvas: 'Open in canvas',
  detachWindow: 'Detach window',
  pinCorebox: 'Pin to CoreBox',
  exportPng: 'Export PNG',
  exportPdf: 'Export PDF',
  statusSuspended: 'Suspended',
  suspendedTitle: 'Interactive view paused offscreen',
  suspendedMessage: 'Paused to conserve memory while offscreen. Your interactive state is preserved.',
  resumeView: 'Resume interactive view',
  tabHtml: 'HTML',
  tabCss: 'CSS',
  tabJs: 'JS',
  tabStandalone: 'Standalone',
  copyCode: 'Copy',
  copiedCode: 'Copied',
  errorTitle: 'Unable to render sandboxed view',
  blockedTitle: 'Blocked by sandbox policy',
  timedOutTitle: 'Sandbox view timed out',
  timedOutMessage: 'The sandboxed view did not finish initializing in time.',
  noRuntimeTitle: 'Sandbox runtime unavailable',
  noRuntimeMessage: 'Connect a host sandbox runtime to execute this interactive view, or inspect and export its HTML source.',
  askFix: 'Ask AI to fix',
  inspectSource: 'Inspect source',
}

/**
 * Internal coordination key used by `TxAiAssistantTurn` so `TxAiSandboxUI` knows
 * whether an outer host bound `@sandbox-ui-expand` without suppressing turn emits.
 */
export const SANDBOX_UI_EXTERNAL_EXPAND_KEY: InjectionKey<Ref<boolean>> = Symbol('tx-ai-sandbox-ui-external-expand')
