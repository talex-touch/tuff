import type { EventOptions, TuffEvent } from '@talex-touch/utils/transport/event/types'

const S1: EventOptions = { stream: { enabled: true } }
const B16: EventOptions = { batch: { enabled: true, windowMs: 16, maxSize: 20 } }
const B100L: EventOptions = { batch: { enabled: true, windowMs: 100, mergeStrategy: 'latest' } }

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

export const TransportEvents = {
  port: /*#__PURE__*/ group('transport:port', {
    upgrade: 'upgrade',
    confirm: 'confirm',
    close: 'close',
    error: 'error'
  })
}

export const StorageEvents = {
  app: /*#__PURE__*/ group('storage:app', {
    get: ['get', B16],
    getVersioned: ['get-versioned', B16],
    set: ['set', B100L],
    save: 'save',
    delete: 'delete',
    updated: ['updated', S1]
  }),
  plugin: /*#__PURE__*/ group('storage:plugin', {
    get: ['get', { batch: { enabled: true, windowMs: 16 } }],
    set: ['set', B100L],
    delete: 'delete'
  })
}

export const BoxItemEvents = {
  crud: /*#__PURE__*/ group('box-item:crud', {
    create: 'create',
    update: 'update',
    upsert: ['upsert', { batch: { enabled: true, windowMs: 50, maxSize: 100 } }],
    delete: ['delete', { batch: { enabled: true, windowMs: 50 } }]
  }),
  batch: /*#__PURE__*/ group('box-item:batch', {
    upsert: 'upsert',
    delete: 'delete',
    clear: 'clear'
  }),
  sync: /*#__PURE__*/ group('box-item:sync', { request: 'request', response: ['response', S1] })
}

export const ClipboardEvents = /*#__PURE__*/ group('clipboard', {
  change: ['monitor:change', { stream: { enabled: true, bufferSize: 10 } }],
  getHistory: ['history:get', { batch: { enabled: true, windowMs: 50, mergeStrategy: 'dedupe' } }],
  queryMeta: 'history:query-meta',
  getLatest: 'history:latest',
  apply: 'action:apply',
  delete: 'history:delete',
  setFavorite: 'history:set-favorite',
  clearHistory: 'history:clear',
  getImageUrl: 'history:image-url',
  annotate: 'history:annotate',
  previewImage: 'history:preview-image',
  write: 'action:write',
  read: 'action:read',
  readImage: 'action:read-image',
  readFiles: 'action:read-files',
  clear: 'action:clear',
  copyAndPaste: 'action:copy-and-paste',
  getStatus: 'monitor:status'
})

export const DivisionBoxEvents = /*#__PURE__*/ group('division-box', {
  open: 'session:open',
  close: 'session:close',
  getState: 'session:get-state',
  updateState: 'session:update-state',
  getActiveSessions: 'session:get-active-sessions',
  stateChanged: 'session:state-changed',
  sessionDestroyed: 'session:session-destroyed',
  togglePin: 'window:toggle-pin',
  setOpacity: 'window:set-opacity',
  toggleDevTools: 'window:toggle-devtools',
  getWindowState: 'window:get-window-state',
  inputChange: 'ui:input-change'
})

export const OpenerEvents = {
  plugin: /*#__PURE__*/ group('plugin:opener', { open: 'open' }),
  install: /*#__PURE__*/ group('plugin:install', { request: 'request', dev: 'dev' }),
  drop: /*#__PURE__*/ group('plugin:drop', { install: 'install' }),
  app: /*#__PURE__*/ group('opener:app', { resolve: 'resolve' })
}

export const AuthEvents = {
  session: /*#__PURE__*/ group('auth:session', {
    getState: 'get-state',
    stateChanged: 'state-changed'
  })
}

export const AppEvents = {
  fileIndex: /*#__PURE__*/ group('app:file-index', {
    status: 'status',
    stats: 'stats',
    settingsGet: 'settings-get',
    settingsUpdate: 'settings-update',
    rebuild: 'rebuild',
    batteryLevel: 'battery-level',
    progress: ['progress', S1],
    failedFiles: 'failed-files',
    previewResource: 'preview-resource',
    defaultApplication: 'default-application',
    openWith: 'open-with',
    addPath: 'add-path',
    quickLook: 'quick-look',
    showPackageContents: 'show-package-contents',
    getInfo: 'get-info',
    openInTerminal: 'open-in-terminal',
    systemShare: 'system-share'
  }),
  lifecycle: /*#__PURE__*/ group('app:lifecycle', { beforeQuit: 'before-quit' }),
  deviceIdle: /*#__PURE__*/ group('app:device-idle', {
    getSettings: 'settings.get',
    updateSettings: 'settings.update',
    getDiagnostic: 'diagnostic.get'
  }),
  analytics: /*#__PURE__*/ group('app:analytics', { perfReport: 'perf-report' }),
  power: /*#__PURE__*/ group('power', { batteryStatus: 'battery-status' }),
  security: /*#__PURE__*/ group('app:security', {
    reportCspViolation: 'report-csp-violation',
    reportComponentError: 'report-component-error'
  }),
  system: /*#__PURE__*/ group('app:system', {
    getOS: 'get-os',
    getPackage: 'get-package',
    accessibilitySupportGet: 'accessibility-support.get',
    accessibilitySupportChanged: 'accessibility-support.changed',
    fileAction: 'file-action',
    openExternal: 'open-external',
    showInFolder: 'show-in-folder',
    openApp: 'open-app',
    executeCommand: 'execute-command',
    getCwd: 'get-cwd',
    getPath: 'get-path',
    getActiveApp: 'get-active-app',
    resolveApplication: 'resolve-application',
    captureSelection: 'capture-selection',
    getSecureValue: 'get-secure-value',
    setSecureValue: 'set-secure-value',
    readFile: 'read-file',
    startup: 'startup'
  }),
  window: /*#__PURE__*/ group('app:window', {
    close: 'close',
    minimize: 'minimize',
    hide: 'hide',
    show: 'show',
    focus: 'focus',
    maximize: 'maximize',
    unmaximize: 'unmaximize',
    toggleMaximize: 'toggle-maximize',
    isMaximized: 'is-maximized',
    maximizedChanged: 'maximized-changed',
    navigate: 'navigate',
    rendererReady: 'renderer-ready',
    openDownloadCenter: 'open-download-center',
    openSettings: 'open-settings',
    openUsageLimits: 'open-usage-limits'
  })
}

export const PluginEvents = {
  api: /*#__PURE__*/ group('plugin:api', {
    list: 'list',
    get: 'get',
    getStatus: 'get-status',
    enable: 'enable',
    disable: 'disable',
    reload: 'reload',
    install: 'install',
    uninstall: 'uninstall',
    triggerFeature: 'trigger-feature',
    registerWidget: 'register-widget',
    featureInputChanged: 'feature-input-changed',
    openFolder: 'open-folder',
    getManifest: 'get-manifest',
    saveManifest: 'save-manifest',
    getPaths: 'get-paths',
    getFileTree: 'get-file-tree',
    openPath: 'open-path',
    revealPath: 'reveal-path',
    getReadme: 'get-readme'
  }),
  install: /*#__PURE__*/ group('plugin', {
    progress: 'install-progress',
    confirm: 'install-confirm',
    confirmResponse: 'install-confirm-response',
    source: 'install-source',
    completed: 'install-completed'
  }),
  tempFile: /*#__PURE__*/ group('temp-file', { create: 'create', delete: 'delete' }),
  widget: /*#__PURE__*/ group('plugin:widget', {
    register: 'register',
    update: 'update',
    failed: 'failed',
    unregister: 'unregister'
  }),
  i18n: /*#__PURE__*/ group('plugin:i18n', { localeChanged: ['locale-changed', S1] }),
  log: /*#__PURE__*/ group('plugin:log', {
    write: ['write', { batch: { enabled: true, windowMs: 100, maxSize: 50 } }]
  })
}

export const PermissionEvents = {
  api: /*#__PURE__*/ group('permission', {
    getPlugin: 'get-plugin',
    getStatus: 'get-status',
    grant: 'grant',
    revoke: 'revoke',
    grantMultiple: 'grant-multiple',
    grantSession: 'grant-session',
    revokeAll: 'revoke-all',
    check: 'check',
    getAll: 'get-all',
    getRegistry: 'get-registry',
    getAuditLogs: 'get-audit-logs',
    clearAuditLogs: 'clear-audit-logs',
    getPerformance: 'get-performance',
    resetPerformance: 'reset-performance'
  }),
  push: /*#__PURE__*/ group('permission', { updated: 'updated', startupRequest: 'startup-request' })
}

export const DownloadEvents = {
  task: /*#__PURE__*/ group('download:task', {
    add: 'add',
    pause: 'pause',
    resume: 'resume',
    cancel: 'cancel',
    retry: 'retry',
    remove: 'remove',
    getStatus: 'get-status',
    updatePriority: 'update-priority',
    pauseAll: 'pause-all',
    resumeAll: 'resume-all',
    cancelAll: 'cancel-all'
  }),
  list: /*#__PURE__*/ group('download:list', { getAll: 'get', getByStatus: 'get-by-status' }),
  config: /*#__PURE__*/ group('download:config', {
    get: 'get',
    update: 'update',
    getNotification: 'get-notification',
    updateNotification: 'update-notification'
  }),
  history: /*#__PURE__*/ group('download:history', {
    get: 'get',
    clear: 'clear',
    clearItem: 'clear-item'
  }),
  file: /*#__PURE__*/ group('download:file', {
    open: 'open',
    showInFolder: 'show-in-folder',
    delete: 'delete'
  }),
  maintenance: /*#__PURE__*/ group('download:maintenance', { cleanupTemp: 'cleanup-temp' }),
  logs: /*#__PURE__*/ group('download:logs', {
    get: 'get',
    getErrorStats: 'get-error-stats',
    clear: 'clear'
  }),
  temp: /*#__PURE__*/ group('download:temp', { getStats: 'get-stats' }),
  stats: /*#__PURE__*/ group('download:stats', { get: 'get' }),
  migration: /*#__PURE__*/ group('download:migration', {
    checkNeeded: 'check-needed',
    start: 'start',
    retry: 'retry',
    status: 'status',
    progress: 'progress',
    result: 'result'
  }),
  push: /*#__PURE__*/ group('download:push', {
    taskAdded: 'task-added',
    taskProgress: 'task-progress',
    taskCompleted: 'task-completed',
    taskFailed: 'task-failed',
    taskUpdated: 'task-updated',
    taskRetrying: 'task-retrying',
    notificationClicked: 'notification-clicked'
  })
}

export const NetworkEvents = {
  api: /*#__PURE__*/ group('network', {
    request: 'request',
    readText: 'read-text',
    readBinary: 'read-binary',
    toTfileUrl: 'to-tfile-url',
    getConfig: 'get-config',
    updateConfig: 'update-config',
    clearCooldown: 'clear-cooldown'
  }),
  lifecycle: /*#__PURE__*/ group('network:lifecycle', {
    status: 'status',
    online: 'online',
    offline: 'offline'
  })
}
