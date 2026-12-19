/**
 * @fileoverview Pre-compiled static numeric channel ID table (`1..255`) for hot built-in channels
 * @module @talex-touch/utils/transport/sdk/static-channel-ids
 *
 * @description
 * Zero-dependency, deterministic bidirectional mapping between hot built-in TuffTransport
 * channel names and compact 1-byte numeric IDs (`1..255`). IDs `256+` are reserved for
 * dynamic per-port channel interning (plugin channels, ad-hoc events, and cold channels).
 *
 * Both renderer and main share this exact static table so hot built-in channels transmit
 * only integer `cid` starting on Frame 1 — zero string channel names on the wire and zero
 * first-frame interning overhead.
 *
 * IMPORTANT: Never import `@talex-touch/utils/transport/events` here so bundlers never pull
 * the full event registry into lightweight transport consumers. Parity with canonical
 * `TuffEvent.toEventName()` definitions is enforced by unit tests.
 */

export const STATIC_CHANNEL_ID_MIN = 1 as const
export const STATIC_CHANNEL_ID_MAX = 255 as const
export const DYNAMIC_CHANNEL_ID_START = 256 as const

export type StaticChannelEntry = readonly [id: number, channel: string]

/**
 * Deterministic static channel table (`1..255`).
 *
 * IDs are grouped by domain with spare slots between blocks so future hot channels can be
 * added without shifting existing numeric assignments.
 */
export const STATIC_CHANNEL_TABLE: readonly StaticChannelEntry[] = [
  // =========================================================================
  // CoreBox Search, UI, Layout, Input, Items, Providers & MetaOverlay (1..64)
  // =========================================================================
  [1, 'core-box:search:session'],
  [2, 'core-box:search:query'],
  [3, 'core-box:search:cancel'],
  [4, 'core-box:search:update'],
  [5, 'core-box:search:end'],
  [6, 'core-box:search:no-results'],
  [7, 'core-box:search:index-committed'],
  [8, 'core-box:search:indexing-diagnostics'],
  [9, 'core-box:search:cache-telemetry'],
  [10, 'core-box:ui:summon'],
  [11, 'core-box:ui:trigger'],
  [12, 'core-box:ui:show'],
  [13, 'core-box:ui:hide'],
  [14, 'core-box:ui:expand'],
  [15, 'core-box:ui:focus-window'],
  [16, 'core-box:ui:focus-session'],
  [17, 'core-box:ui:focus-probe'],
  [18, 'core-box:ui:focus-probe-result'],
  [19, 'core-box:ui:focus-failure'],
  [20, 'core-box:ui:forward-key-event'],
  [21, 'core-box:ui:get-ui-view-state'],
  [22, 'core-box:ui:get-visibility'],
  [23, 'core-box:ui:set-pinned'],
  [24, 'core-box:ui:shortcut-triggered'],
  [25, 'core-box:ui:mode-exited'],
  [26, 'core-box:ui:hide-input'],
  [27, 'core-box:ui:show-input'],
  [28, 'core-box:ui:resume'],
  [29, 'core-box:layout:update'],
  [30, 'core-box:layout:set-height'],
  [31, 'core-box:layout:set-position-offset'],
  [32, 'core-box:layout:get-bounds'],
  [33, 'core-box:input:change'],
  [34, 'core-box:input:focus'],
  [35, 'core-box:input:get'],
  [36, 'core-box:input:set'],
  [37, 'core-box:input:clear'],
  [38, 'core-box:input:set-visibility'],
  [39, 'core-box:input:request-value'],
  [40, 'core-box:input:set-query'],
  [41, 'core-box:item:execute'],
  [42, 'core-box:item:usage-changed'],
  [43, 'core-box:item:clear'],
  [44, 'core-box:item:toggle-pin'],
  [45, 'core-box:provider:deactivate'],
  [46, 'core-box:provider:deactivate-all'],
  [47, 'core-box:provider:get-activated'],
  [48, 'core-box:provider:activation-changed'],
  [49, 'core-box:provider:get-details'],
  [50, 'core-box:ui-mode:enter'],
  [51, 'core-box:ui-mode:detach'],
  [52, 'core-box:ui-mode:exit'],
  [53, 'core-box:recommendation:get'],
  [54, 'core-box:recommendation:report-exposure'],
  [55, 'core-box:recommendation:is-pinned'],
  [56, 'core-box:action-panel:open'],
  [57, 'core-box:preview:copy'],
  [58, 'core-box:meta-overlay:action-executed'],
  [59, 'core-box:meta-overlay:item-action'],
  [60, 'core-box:meta-overlay:flow-transfer'],
  [61, 'core-box:meta-overlay:panel-state'],
  [62, 'core-box:clipboard:allow'],
  [63, 'core-box:clipboard:change'],
  [64, 'core-box:context-actions:open'],

  // =========================================================================
  // MetaOverlay & DivisionBox (65..79)
  // =========================================================================
  [65, 'meta-overlay:ui:show'],
  [66, 'meta-overlay:ui:ready'],
  [67, 'meta-overlay:ui:hide'],
  [68, 'meta-overlay:ui:is-visible'],
  [69, 'meta-overlay:ui:page'],
  [70, 'meta-overlay:action:execute'],
  [71, 'division-box:session:open'],
  [72, 'division-box:session:close'],
  [73, 'division-box:session:get-state'],
  [74, 'division-box:session:update-state'],
  [75, 'division-box:session:state-changed'],
  [76, 'division-box:session:session-destroyed'],
  [77, 'division-box:ui:input-change'],

  // =========================================================================
  // Clipboard (80..99)
  // =========================================================================
  [80, 'clipboard:monitor:change'],
  [81, 'clipboard:monitor:status'],
  [82, 'clipboard:history:get'],
  [83, 'clipboard:history:latest'],
  [84, 'clipboard:history:query-meta'],
  [85, 'clipboard:history:delete'],
  [86, 'clipboard:history:set-favorite'],
  [87, 'clipboard:history:clear'],
  [88, 'clipboard:history:image-url'],
  [89, 'clipboard:history:annotate'],
  [90, 'clipboard:history:preview-image'],
  [91, 'clipboard:action:apply'],
  [92, 'clipboard:action:write'],
  [93, 'clipboard:action:read'],
  [94, 'clipboard:action:read-image'],
  [95, 'clipboard:action:read-files'],
  [96, 'clipboard:action:clear'],
  [97, 'clipboard:action:copy-and-paste'],

  // =========================================================================
  // App, File Index & Storage (100..134)
  // =========================================================================
  [100, 'app:file-index:progress'],
  [101, 'app:file-index:status'],
  [102, 'app:file-index:stats'],
  [103, 'app:file-index:rebuild'],
  [104, 'app:file-index:battery-level'],
  [105, 'app:file-index:preview-resource'],
  [106, 'app:file-index:add-path'],
  [107, 'app:system:startup'],
  [108, 'app:system:get-os'],
  [109, 'app:system:get-package'],
  [110, 'app:system:get-active-app'],
  [111, 'app:system:open-external'],
  [112, 'app:system:show-in-folder'],
  [113, 'app:system:open-app'],
  [114, 'app:system:execute-command'],
  [115, 'app:window:show'],
  [116, 'app:window:hide'],
  [117, 'app:window:focus'],
  [118, 'app:window:close'],
  [119, 'app:window:minimize'],
  [120, 'app:window:navigate'],
  [121, 'app:window:renderer-ready'],
  [122, 'app:window:open-settings'],
  [123, 'app:lifecycle:before-quit'],
  [124, 'power:battery-status'],
  [125, 'storage:app:get'],
  [126, 'storage:app:get-versioned'],
  [127, 'storage:app:set'],
  [128, 'storage:app:save'],
  [129, 'storage:app:delete'],
  [130, 'storage:app:updated'],
  [131, 'storage:plugin:get'],
  [132, 'storage:plugin:set'],
  [133, 'storage:plugin:delete'],
  [134, 'app:icon:resolve-glyph'],

  // =========================================================================
  // Intelligence & AI Streaming (135..159)
  // =========================================================================
  [135, 'intelligence:api:stream'],
  [136, 'intelligence:api:invoke'],
  [137, 'intelligence:api:tts-speak'],
  [138, 'intelligence:api:chat-langchain'],
  [139, 'intelligence:api:get-capability-status'],
  [140, 'intelligence:api:get-provider-model-options'],
  [141, 'intelligence:context:stream'],
  [142, 'intelligence:context:execute'],
  [143, 'intelligence:context:prepare-turn'],
  [144, 'intelligence:knowledge:search'],
  [145, 'intelligence:knowledge:build-context'],
  [146, 'intelligence:knowledge:index-document'],
  [147, 'intelligence:knowledge:index-chunk'],
  [148, 'intelligence:orchestrator:execute'],
  [149, 'intelligence:orchestrator:cancel'],
  [150, 'intelligence:orchestrator:approve'],
  [151, 'intelligence:orchestrator:snapshot'],
  [152, 'intelligence:agent:session:start'],
  [153, 'intelligence:agent:session:heartbeat'],
  [154, 'intelligence:agent:session:cancel'],
  [155, 'intelligence:agent:plan'],
  [156, 'intelligence:agent:execute'],

  // =========================================================================
  // Voice (160..179)
  // =========================================================================
  [160, 'voice:api:asr-stream'],
  [161, 'voice:api:dictate'],
  [162, 'voice:api:speak'],
  [163, 'voice:api:transcribe-upload'],
  [164, 'voice:api:transcribe-file'],
  [165, 'voice:api:get-recognition-status'],
  [166, 'voice:api:recovery-status'],
  [167, 'voice:api:retry-last-failure'],
  [168, 'voice:api:discard-recovery'],
  [169, 'voice:api:transcribe-recording'],
  [170, 'voice:api:discard-recording'],
  [171, 'voice:api:get-recognition-records'],
  [172, 'voice:api:recognition-records-changed'],
  [173, 'voice:api:get-speech-model-progress'],
  [174, 'voice:api:get-insights'],

  // =========================================================================
  // Screenshot & Native Media / File Index (180..199)
  // =========================================================================
  [180, 'screenshot-session:lifecycle:start'],
  [181, 'screenshot-session:lifecycle:wait-result'],
  [182, 'screenshot-session:overlay:ready'],
  [183, 'screenshot-session:overlay:state'],
  [184, 'screenshot-session:overlay:command'],
  [185, 'native:screenshot:capture'],
  [186, 'native:screenshot:list-displays'],
  [187, 'native:screenshot:get-support'],
  [188, 'native:file-index:query'],
  [189, 'native:file-index:progress'],
  [190, 'native:file-index:get-status'],
  [191, 'native:file-index:get-stats'],
  [192, 'native:file:stat'],
  [193, 'native:file:get-icon'],
  [194, 'native:file:get-thumbnail'],
  [195, 'native:file:to-tfile'],
  [196, 'native:media:probe'],
  [197, 'native:media:get-thumbnail'],

  // =========================================================================
  // Plugin API, Lifecycle, Storage & SQLite (200..239)
  // =========================================================================
  [200, 'plugin:api:list'],
  [201, 'plugin:api:get'],
  [202, 'plugin:api:get-status'],
  [203, 'plugin:api:enable'],
  [204, 'plugin:api:disable'],
  [205, 'plugin:api:reload'],
  [206, 'plugin:api:install'],
  [207, 'plugin:api:uninstall'],
  [208, 'plugin:api:trigger-feature'],
  [209, 'plugin:api:register-widget'],
  [210, 'plugin:api:feature-input-changed'],
  [211, 'plugin:api:open-folder'],
  [212, 'plugin:api:get-official-list'],
  [213, 'plugin:api:get-manifest'],
  [214, 'plugin:api:get-readme'],
  [215, 'plugin:api:save-manifest'],
  [216, 'plugin:api:save-widget-file'],
  [217, 'plugin:api:get-paths'],
  [218, 'plugin:api:get-file-tree'],
  [219, 'plugin:api:open-path'],
  [220, 'plugin:api:reveal-path'],
  [221, 'plugin:api:get-performance'],
  [222, 'plugin:api:get-runtime-stats'],
  [223, 'plugin:lifecycle:before-close'],
  [224, 'plugin:lifecycle:active'],
  [225, 'plugin:lifecycle:inactive'],
  [226, 'plugin:storage:get-file'],
  [227, 'plugin:storage:set-file'],
  [228, 'plugin:storage:delete-file'],
  [229, 'plugin:storage:get-stats'],
  [230, 'plugin:storage:update'],
  [231, 'plugin:sqlite:query'],
  [232, 'plugin:sqlite:execute'],
  [233, 'plugin:sqlite:transaction'],
  [234, 'plugin:log:write'],
  [235, 'plugin:feature:trigger'],
  [236, 'plugin:i18n:get-locale'],
  [237, 'plugin:i18n:locale-changed'],
  [238, 'plugin:i18n:resolve-text'],

  // =========================================================================
  // Terminal, BoxItem, Push & Transport Control (240..255)
  // =========================================================================
  [240, 'terminal:session:create'],
  [241, 'terminal:session:write'],
  [242, 'terminal:session:resize'],
  [243, 'terminal:session:close'],
  [244, 'terminal:session:data'],
  [245, 'terminal:session:ack'],
  [246, 'terminal:session:exit'],
  [247, 'box-item:crud:upsert'],
  [248, 'box-item:crud:delete'],
  [249, 'box-item:crud:create'],
  [250, 'box-item:crud:update'],
  [251, 'download:push:task-updated'],
  [252, 'download:push:task-progress'],
  [253, 'notification:push:notify'],
  [254, 'transport:batch:dispatch'],
  [255, 'transport:port:confirm'],
] as const

const STATIC_NAME_TO_ID = new Map<string, number>()
const STATIC_ID_TO_NAME: Array<string | undefined> = new Array(STATIC_CHANNEL_ID_MAX + 1)

for (let i = 0; i < STATIC_CHANNEL_TABLE.length; i += 1) {
  const [id, channel] = STATIC_CHANNEL_TABLE[i]
  STATIC_NAME_TO_ID.set(channel, id)
  STATIC_ID_TO_NAME[id] = channel
}

export const STATIC_CHANNEL_COUNT = STATIC_NAME_TO_ID.size

/**
 * Resolves the pre-compiled static numeric ID (`1..255`) for a hot built-in channel,
 * or `undefined` if the channel should use dynamic `256+` interning.
 */
export function getStaticChannelId(channel: string): number | undefined {
  return STATIC_NAME_TO_ID.get(channel)
}

/**
 * Resolves a pre-compiled static numeric ID (`1..255`) to its built-in channel name
 * in O(1) via direct dense-array indexing, or `undefined` if out of range or unassigned.
 */
export function getStaticChannelName(cid: number): string | undefined {
  if (!Number.isInteger(cid) || cid < STATIC_CHANNEL_ID_MIN || cid > STATIC_CHANNEL_ID_MAX) {
    return undefined
  }
  return STATIC_ID_TO_NAME[cid]
}

/**
 * Returns `true` when `cid` is an assigned static built-in channel ID (`1..255`).
 */
export function isStaticChannelId(cid: number): boolean {
  return getStaticChannelName(cid) !== undefined
}

/**
 * Returns `true` when `channel` has a pre-compiled static numeric ID (`1..255`).
 */
export function isStaticChannelName(channel: string): boolean {
  return STATIC_NAME_TO_ID.has(channel)
}
