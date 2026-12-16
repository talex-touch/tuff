import type { EventOptions, TuffEvent } from '@talex-touch/utils/transport/event/types'
export {
  AppEvents,
  AuthEvents,
  BoxItemEvents,
  ClipboardEvents,
  DivisionBoxEvents,
  DownloadEvents,
  NetworkEvents,
  OpenerEvents,
  PermissionEvents,
  PluginEvents,
  StorageEvents,
  TransportEvents
} from './extra-events-shim'

const S1: EventOptions = { stream: { enabled: true } }

function ev(name: string, options?: EventOptions): TuffEvent<unknown, unknown> {
  const parts = name.split(':')
  return Object.freeze({
    __brand: 'TuffEvent' as const,
    namespace: parts[0] || 'raw',
    module: parts[1] || 'event',
    action: parts.slice(2).join(':') || name,
    _batch: options?.batch,
    _stream: options?.stream,
    _request: undefined,
    _response: undefined,
    toString: () => name,
    toEventName: () => name
  }) as unknown as TuffEvent<unknown, unknown>
}

type Spec = Record<string, string | [string, EventOptions]>
function group<T extends Spec>(
  prefix: string,
  spec: T
): Record<keyof T, TuffEvent<unknown, unknown>> {
  const out: Record<string, TuffEvent<unknown, unknown>> = {}
  for (const [k, v] of Object.entries(spec)) {
    const [suffix, opts] = Array.isArray(v) ? v : [v, undefined]
    out[k] = ev(prefix ? `${prefix}:${suffix}` : suffix, opts)
  }
  return out as Record<keyof T, TuffEvent<unknown, unknown>>
}

export const CoreBoxEvents = {
  beginner: /*#__PURE__*/ group('beginner:shortcut', { shortcutTriggered: 'triggered' }),
  ui: /*#__PURE__*/ group('core-box:ui', {
    show: 'show',
    hide: 'hide',
    summon: 'summon',
    setPinned: 'set-pinned',
    expand: 'expand',
    focusWindow: 'focus-window',
    focusSession: 'focus-session',
    focusProbe: 'focus-probe',
    forwardKeyEvent: 'forward-key-event',
    getUIViewState: 'get-ui-view-state',
    getVisibility: 'get-visibility',
    trigger: 'trigger',
    shortcutTriggered: 'shortcut-triggered',
    uiModeExited: 'mode-exited',
    hideInput: 'hide-input',
    showInput: 'show-input',
    resume: 'resume',
    focusProbeResult: 'focus-probe-result',
    focusFailure: 'focus-failure'
  }),
  layout: /*#__PURE__*/ group('core-box:layout', {
    update: ['update', { batch: { enabled: true, windowMs: 16, mergeStrategy: 'latest' } }],
    setHeight: 'set-height',
    setPositionOffset: 'set-position-offset',
    getBounds: 'get-bounds'
  }),
  search: /*#__PURE__*/ group('core-box:search', {
    query: 'query',
    session: ['session', { stream: { enabled: true, bufferSize: 100 } }],
    cancel: 'cancel',
    update: 'update',
    indexCommitted: ['index-committed', S1],
    end: 'end',
    noResults: 'no-results',
    indexingDiagnostics: 'indexing-diagnostics',
    cacheTelemetry: 'cache-telemetry'
  }),
  input: /*#__PURE__*/ group('core-box:input', {
    focus: 'focus',
    get: 'get',
    set: 'set',
    clear: 'clear',
    setVisibility: 'set-visibility',
    change: 'change',
    requestValue: 'request-value',
    setQuery: 'set-query'
  }),
  contextActions: /*#__PURE__*/ group('core-box:context-actions', { open: 'open' }),
  item: /*#__PURE__*/ group('core-box:item', {
    execute: 'execute',
    usageChanged: 'usage-changed',
    clear: 'clear',
    togglePin: 'toggle-pin'
  }),
  provider: /*#__PURE__*/ group('core-box:provider', {
    deactivate: 'deactivate',
    deactivateAll: 'deactivate-all',
    getActivated: 'get-activated',
    activationChanged: 'activation-changed',
    getDetails: ['get-details', { batch: { enabled: true, windowMs: 50, mergeStrategy: 'dedupe' } }]
  }),
  uiMode: /*#__PURE__*/ group('core-box:ui-mode', {
    enter: 'enter',
    detach: 'detach',
    exit: 'exit'
  }),
  clipboard: /*#__PURE__*/ group('core-box:clipboard', { allow: 'allow', change: 'change' }),
  inputMonitoring: /*#__PURE__*/ group('core-box:input-monitoring', { allow: 'allow' }),
  recommendation: /*#__PURE__*/ group('core-box:recommendation', {
    get: 'get',
    aggregateTimeStats: 'aggregate-time-stats',
    isPinned: 'is-pinned',
    reportExposure: 'report-exposure'
  }),
  preview: /*#__PURE__*/ group('core-box:preview', { copy: 'copy' }),
  actionPanel: /*#__PURE__*/ group('core-box:action-panel', { open: 'open' }),
  metaOverlay: /*#__PURE__*/ group('core-box:meta-overlay', {
    actionExecuted: 'action-executed',
    itemAction: 'item-action',
    flowTransfer: 'flow-transfer',
    panelState: 'panel-state'
  })
}

export const FlowEvents = /*#__PURE__*/ group('flow', {
  dispatch: 'bus:dispatch',
  getTargets: 'bus:get-targets',
  cancel: 'bus:cancel',
  acknowledge: 'bus:acknowledge',
  reportError: 'bus:report-error',
  selectTarget: 'bus:select-target',
  checkConsent: 'consent:check',
  grantConsent: 'consent:grant',
  sessionUpdate: 'session:update',
  deliver: 'session:deliver',
  triggerTransfer: 'ui:trigger-transfer',
  triggerDetach: 'ui:trigger-detach',
  registerTargets: 'plugin:register-targets',
  unregisterTargets: 'plugin:unregister-targets',
  setPluginEnabled: 'plugin:set-plugin-enabled',
  setPluginHandler: 'plugin:set-plugin-handler',
  nativeShare: 'native:share'
})

export const MetaOverlayEvents = {
  ui: /*#__PURE__*/ group('meta-overlay:ui', {
    show: 'show',
    hide: 'hide',
    page: 'page',
    isVisible: 'is-visible',
    ready: 'ready'
  }),
  action: /*#__PURE__*/ group('meta-overlay:action', {
    execute: 'execute',
    register: 'register',
    unregister: 'unregister'
  })
}
