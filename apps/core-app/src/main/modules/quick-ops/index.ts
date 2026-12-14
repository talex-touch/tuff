import type {
  FlowSession,
  FlowTarget,
  MaybePromise,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey,
  ModuleStopContext
} from '@talex-touch/utils'
import type {
  QuickOpsAuditEntry,
  QuickOpsAuditGetRequest,
  QuickOpsAuditGetResponse
} from '@talex-touch/utils/transport/events/types'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { QuickOpsPolicyCategoryRule } from './services/quick-ops-flow-delivery-service'
import { QuickOpsEvents } from '@talex-touch/utils/transport/events'
import { clipboard, shell } from 'electron'
import { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { t } from '../../utils/i18n-helper'
import { BaseModule } from '../abstract-base-module'
import { notificationModule } from '../notification'
import { getQuickOpsFlowBusPort } from './quick-ops-ports'
import {
  createQuickOpsDeveloperPreviewResponse,
  QUICK_OPS_DEVELOPER_POLICY_REASON,
  saveQuickOpsDeveloperPreview
} from './quick-ops-developer-preview'
import { quickOpsRuntime } from './quick-ops-runtime-host'
import {
  dispatchQuickOpsFlowDelivery,
  findBlockedQuickOpsPolicyRule
} from './services/quick-ops-flow-delivery-service'
import {
  normalizeQuickOpsAuditLimit,
  QUICK_OPS_AUDIT_MAX_ENTRIES,
  resolveFlowClipboardPayload,
  resolveQuickOpsAuditDecision,
  resolveQuickOpsAuditReason
} from './services/quick-ops-payload-codec-service'
import {
  createQuickOpsBatteryStatusResponse,
  createQuickOpsCommonDirectoryResponse,
  createQuickOpsDiagnosticsResponse,
  createQuickOpsDirectoryUsageResponse,
  createQuickOpsDiskSpaceResponse,
  createQuickOpsDnsQueryResponse,
  createQuickOpsFileBase64Response,
  createQuickOpsFileHashResponse,
  createQuickOpsFormatTextResponse,
  createQuickOpsNetworkStatusResponse,
  createQuickOpsPathFormatResponse,
  createQuickOpsPortStatusResponse,
  createQuickOpsQueryLocalIpResponse,
  createQuickOpsRecentDownloadResponse,
  createQuickOpsSessionsResponse,
  createQuickOpsSystemInfoResponse,
  createQuickOpsSystemProxyResponse
} from './services/quick-ops-response-service'

const QUICK_OPS_FLOW_PLUGIN_ID = 'quickops'
const QUICK_OPS_CAPABILITIES_FLOW_TARGET_ID = 'capabilities'
const QUICK_OPS_SESSIONS_FLOW_TARGET_ID = 'sessions'
const QUICK_OPS_STOP_ALL_SESSIONS_FLOW_TARGET_ID = 'stop-all-sessions'
const QUICK_OPS_SYSTEM_INFO_FLOW_TARGET_ID = 'system-info'
const QUICK_OPS_TUFF_DIAGNOSTICS_FLOW_TARGET_ID = 'tuff-diagnostics'
const QUICK_OPS_DISK_SPACE_FLOW_TARGET_ID = 'disk-space'
const QUICK_OPS_DIRECTORY_USAGE_FLOW_TARGET_ID = 'directory-usage'
const QUICK_OPS_NETWORK_STATUS_FLOW_TARGET_ID = 'network-status'
const QUICK_OPS_BATTERY_STATUS_FLOW_TARGET_ID = 'battery-status'
const QUICK_OPS_SYSTEM_PROXY_FLOW_TARGET_ID = 'system-proxy'
const QUICK_OPS_PUBLIC_IP_FLOW_TARGET_ID = 'public-ip'
const QUICK_OPS_QUERY_LOCAL_IP_FLOW_TARGET_ID = 'query-local-ip'
const QUICK_OPS_PORT_STATUS_FLOW_TARGET_ID = 'port-status'
const QUICK_OPS_DNS_QUERY_FLOW_TARGET_ID = 'dns-query'
const QUICK_OPS_FILE_HASH_FLOW_TARGET_ID = 'file-hash'
const QUICK_OPS_FILE_BASE64_FLOW_TARGET_ID = 'file-base64'
const QUICK_OPS_RECENT_DOWNLOAD_FLOW_TARGET_ID = 'recent-download'
const QUICK_OPS_COMMON_DIRECTORY_FLOW_TARGET_ID = 'common-directory'
const QUICK_OPS_PATH_FORMAT_FLOW_TARGET_ID = 'path-format'
const QUICK_OPS_TEMP_TEXT_FILE_FLOW_TARGET_ID = 'temp-text-file'
const QUICK_OPS_TEMP_DIRECTORY_FLOW_TARGET_ID = 'temp-directory'
const QUICK_OPS_KEEP_AWAKE_FLOW_TARGET_ID = 'keep-awake'
const QUICK_OPS_STOP_KEEP_AWAKE_FLOW_TARGET_ID = 'stop-keep-awake'
const QUICK_OPS_SYSTEM_AWAKE_FLOW_TARGET_ID = 'system-awake'
const QUICK_OPS_STOP_SYSTEM_AWAKE_FLOW_TARGET_ID = 'stop-system-awake'
const QUICK_OPS_START_TIMER_FLOW_TARGET_ID = 'start-timer'
const QUICK_OPS_PAUSE_TIMER_FLOW_TARGET_ID = 'pause-timer'
const QUICK_OPS_RESUME_TIMER_FLOW_TARGET_ID = 'resume-timer'
const QUICK_OPS_STOP_TIMER_FLOW_TARGET_ID = 'stop-timer'
const QUICK_OPS_START_POMODORO_FLOW_TARGET_ID = 'start-pomodoro'
const QUICK_OPS_PAUSE_POMODORO_FLOW_TARGET_ID = 'pause-pomodoro'
const QUICK_OPS_RESUME_POMODORO_FLOW_TARGET_ID = 'resume-pomodoro'
const QUICK_OPS_STOP_POMODORO_FLOW_TARGET_ID = 'stop-pomodoro'
const QUICK_OPS_CLEAN_SCREEN_FLOW_TARGET_ID = 'clean-screen'
const QUICK_OPS_STOP_CLEAN_SCREEN_FLOW_TARGET_ID = 'stop-clean-screen'
const QUICK_OPS_START_STOPWATCH_FLOW_TARGET_ID = 'start-stopwatch'
const QUICK_OPS_PAUSE_STOPWATCH_FLOW_TARGET_ID = 'pause-stopwatch'
const QUICK_OPS_RESUME_STOPWATCH_FLOW_TARGET_ID = 'resume-stopwatch'
const QUICK_OPS_LAP_STOPWATCH_FLOW_TARGET_ID = 'lap-stopwatch'
const QUICK_OPS_RESET_STOPWATCH_FLOW_TARGET_ID = 'reset-stopwatch'
const QUICK_OPS_SHOW_NOTIFICATION_FLOW_TARGET_ID = 'show-notification'
const QUICK_OPS_COPY_TO_CLIPBOARD_FLOW_TARGET_ID = 'copy-to-clipboard'
const QUICK_OPS_FORMAT_TEXT_FLOW_TARGET_ID = 'format-text'
const QUICK_OPS_OPEN_FOLDER_FLOW_TARGET_ID = 'open-folder'
const QUICK_OPS_STATEFUL_POLICY_REASON = 'stateful-tools-disabled-by-policy'
const QUICK_OPS_NETWORK_POLICY_REASON = 'network-tools-disabled-by-policy'
const QUICK_OPS_FILE_POLICY_REASON = 'file-tools-disabled-by-policy'
const QUICK_OPS_SYSTEM_POLICY_REASON = 'system-tools-disabled-by-policy'
export const QUICK_OPS_CAPABILITIES_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_CAPABILITIES_FLOW_TARGET_ID}`
export const QUICK_OPS_SESSIONS_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_SESSIONS_FLOW_TARGET_ID}`
export const QUICK_OPS_STOP_ALL_SESSIONS_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_STOP_ALL_SESSIONS_FLOW_TARGET_ID}`
export const QUICK_OPS_SYSTEM_INFO_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_SYSTEM_INFO_FLOW_TARGET_ID}`
export const QUICK_OPS_TUFF_DIAGNOSTICS_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_TUFF_DIAGNOSTICS_FLOW_TARGET_ID}`
export const QUICK_OPS_DISK_SPACE_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_DISK_SPACE_FLOW_TARGET_ID}`
export const QUICK_OPS_DIRECTORY_USAGE_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_DIRECTORY_USAGE_FLOW_TARGET_ID}`
export const QUICK_OPS_NETWORK_STATUS_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_NETWORK_STATUS_FLOW_TARGET_ID}`
export const QUICK_OPS_BATTERY_STATUS_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_BATTERY_STATUS_FLOW_TARGET_ID}`
export const QUICK_OPS_SYSTEM_PROXY_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_SYSTEM_PROXY_FLOW_TARGET_ID}`
export const QUICK_OPS_PUBLIC_IP_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_PUBLIC_IP_FLOW_TARGET_ID}`
export const QUICK_OPS_QUERY_LOCAL_IP_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_QUERY_LOCAL_IP_FLOW_TARGET_ID}`
export const QUICK_OPS_PORT_STATUS_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_PORT_STATUS_FLOW_TARGET_ID}`
export const QUICK_OPS_DNS_QUERY_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_DNS_QUERY_FLOW_TARGET_ID}`
export const QUICK_OPS_FILE_HASH_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_FILE_HASH_FLOW_TARGET_ID}`
export const QUICK_OPS_FILE_BASE64_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_FILE_BASE64_FLOW_TARGET_ID}`
export const QUICK_OPS_RECENT_DOWNLOAD_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_RECENT_DOWNLOAD_FLOW_TARGET_ID}`
export const QUICK_OPS_COMMON_DIRECTORY_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_COMMON_DIRECTORY_FLOW_TARGET_ID}`
export const QUICK_OPS_PATH_FORMAT_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_PATH_FORMAT_FLOW_TARGET_ID}`
export const QUICK_OPS_TEMP_TEXT_FILE_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_TEMP_TEXT_FILE_FLOW_TARGET_ID}`
export const QUICK_OPS_TEMP_DIRECTORY_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_TEMP_DIRECTORY_FLOW_TARGET_ID}`
export const QUICK_OPS_KEEP_AWAKE_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_KEEP_AWAKE_FLOW_TARGET_ID}`
export const QUICK_OPS_STOP_KEEP_AWAKE_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_STOP_KEEP_AWAKE_FLOW_TARGET_ID}`
export const QUICK_OPS_SYSTEM_AWAKE_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_SYSTEM_AWAKE_FLOW_TARGET_ID}`
export const QUICK_OPS_STOP_SYSTEM_AWAKE_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_STOP_SYSTEM_AWAKE_FLOW_TARGET_ID}`
export const QUICK_OPS_START_TIMER_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_START_TIMER_FLOW_TARGET_ID}`
export const QUICK_OPS_PAUSE_TIMER_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_PAUSE_TIMER_FLOW_TARGET_ID}`
export const QUICK_OPS_RESUME_TIMER_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_RESUME_TIMER_FLOW_TARGET_ID}`
export const QUICK_OPS_STOP_TIMER_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_STOP_TIMER_FLOW_TARGET_ID}`
export const QUICK_OPS_START_POMODORO_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_START_POMODORO_FLOW_TARGET_ID}`
export const QUICK_OPS_PAUSE_POMODORO_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_PAUSE_POMODORO_FLOW_TARGET_ID}`
export const QUICK_OPS_RESUME_POMODORO_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_RESUME_POMODORO_FLOW_TARGET_ID}`
export const QUICK_OPS_STOP_POMODORO_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_STOP_POMODORO_FLOW_TARGET_ID}`
export const QUICK_OPS_CLEAN_SCREEN_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_CLEAN_SCREEN_FLOW_TARGET_ID}`
export const QUICK_OPS_STOP_CLEAN_SCREEN_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_STOP_CLEAN_SCREEN_FLOW_TARGET_ID}`
export const QUICK_OPS_START_STOPWATCH_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_START_STOPWATCH_FLOW_TARGET_ID}`
export const QUICK_OPS_PAUSE_STOPWATCH_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_PAUSE_STOPWATCH_FLOW_TARGET_ID}`
export const QUICK_OPS_RESUME_STOPWATCH_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_RESUME_STOPWATCH_FLOW_TARGET_ID}`
export const QUICK_OPS_LAP_STOPWATCH_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_LAP_STOPWATCH_FLOW_TARGET_ID}`
export const QUICK_OPS_RESET_STOPWATCH_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_RESET_STOPWATCH_FLOW_TARGET_ID}`
export const QUICK_OPS_SHOW_NOTIFICATION_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_SHOW_NOTIFICATION_FLOW_TARGET_ID}`
export const QUICK_OPS_COPY_TO_CLIPBOARD_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_COPY_TO_CLIPBOARD_FLOW_TARGET_ID}`
export const QUICK_OPS_FORMAT_TEXT_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_FORMAT_TEXT_FLOW_TARGET_ID}`
export const QUICK_OPS_OPEN_FOLDER_FLOW_TARGET_FULL_ID = `${QUICK_OPS_FLOW_PLUGIN_ID}.${QUICK_OPS_OPEN_FOLDER_FLOW_TARGET_ID}`

const QUICK_OPS_STATEFUL_FLOW_TARGET_IDS = new Set([
  QUICK_OPS_STOP_ALL_SESSIONS_FLOW_TARGET_ID,
  QUICK_OPS_TEMP_TEXT_FILE_FLOW_TARGET_ID,
  QUICK_OPS_TEMP_DIRECTORY_FLOW_TARGET_ID,
  QUICK_OPS_KEEP_AWAKE_FLOW_TARGET_ID,
  QUICK_OPS_STOP_KEEP_AWAKE_FLOW_TARGET_ID,
  QUICK_OPS_SYSTEM_AWAKE_FLOW_TARGET_ID,
  QUICK_OPS_STOP_SYSTEM_AWAKE_FLOW_TARGET_ID,
  QUICK_OPS_START_TIMER_FLOW_TARGET_ID,
  QUICK_OPS_PAUSE_TIMER_FLOW_TARGET_ID,
  QUICK_OPS_RESUME_TIMER_FLOW_TARGET_ID,
  QUICK_OPS_STOP_TIMER_FLOW_TARGET_ID,
  QUICK_OPS_START_POMODORO_FLOW_TARGET_ID,
  QUICK_OPS_PAUSE_POMODORO_FLOW_TARGET_ID,
  QUICK_OPS_RESUME_POMODORO_FLOW_TARGET_ID,
  QUICK_OPS_STOP_POMODORO_FLOW_TARGET_ID,
  QUICK_OPS_CLEAN_SCREEN_FLOW_TARGET_ID,
  QUICK_OPS_STOP_CLEAN_SCREEN_FLOW_TARGET_ID,
  QUICK_OPS_START_STOPWATCH_FLOW_TARGET_ID,
  QUICK_OPS_PAUSE_STOPWATCH_FLOW_TARGET_ID,
  QUICK_OPS_RESUME_STOPWATCH_FLOW_TARGET_ID,
  QUICK_OPS_LAP_STOPWATCH_FLOW_TARGET_ID,
  QUICK_OPS_RESET_STOPWATCH_FLOW_TARGET_ID,
  QUICK_OPS_SHOW_NOTIFICATION_FLOW_TARGET_ID,
  QUICK_OPS_COPY_TO_CLIPBOARD_FLOW_TARGET_ID,
  QUICK_OPS_OPEN_FOLDER_FLOW_TARGET_ID
])

const QUICK_OPS_NETWORK_FLOW_TARGET_IDS = new Set([
  QUICK_OPS_NETWORK_STATUS_FLOW_TARGET_ID,
  QUICK_OPS_SYSTEM_PROXY_FLOW_TARGET_ID,
  QUICK_OPS_PUBLIC_IP_FLOW_TARGET_ID,
  QUICK_OPS_QUERY_LOCAL_IP_FLOW_TARGET_ID,
  QUICK_OPS_PORT_STATUS_FLOW_TARGET_ID,
  QUICK_OPS_DNS_QUERY_FLOW_TARGET_ID
])

const QUICK_OPS_FILE_FLOW_TARGET_IDS = new Set([
  QUICK_OPS_FILE_HASH_FLOW_TARGET_ID,
  QUICK_OPS_FILE_BASE64_FLOW_TARGET_ID,
  QUICK_OPS_RECENT_DOWNLOAD_FLOW_TARGET_ID,
  QUICK_OPS_COMMON_DIRECTORY_FLOW_TARGET_ID,
  QUICK_OPS_PATH_FORMAT_FLOW_TARGET_ID,
  QUICK_OPS_TEMP_TEXT_FILE_FLOW_TARGET_ID,
  QUICK_OPS_TEMP_DIRECTORY_FLOW_TARGET_ID,
  QUICK_OPS_OPEN_FOLDER_FLOW_TARGET_ID
])

const QUICK_OPS_SYSTEM_FLOW_TARGET_IDS = new Set([
  QUICK_OPS_SYSTEM_INFO_FLOW_TARGET_ID,
  QUICK_OPS_TUFF_DIAGNOSTICS_FLOW_TARGET_ID,
  QUICK_OPS_DISK_SPACE_FLOW_TARGET_ID,
  QUICK_OPS_DIRECTORY_USAGE_FLOW_TARGET_ID,
  QUICK_OPS_BATTERY_STATUS_FLOW_TARGET_ID
])

const QUICK_OPS_DEVELOPER_FLOW_TARGET_IDS = new Set([QUICK_OPS_FORMAT_TEXT_FLOW_TARGET_ID])

const QUICK_OPS_POLICY_CATEGORY_RULES: readonly QuickOpsPolicyCategoryRule[] = [
  {
    targetIds: QUICK_OPS_STATEFUL_FLOW_TARGET_IDS,
    reason: QUICK_OPS_STATEFUL_POLICY_REASON,
    message: 'QuickOps stateful tools are disabled by policy'
  },
  {
    targetIds: QUICK_OPS_NETWORK_FLOW_TARGET_IDS,
    reason: QUICK_OPS_NETWORK_POLICY_REASON,
    message: 'QuickOps network tools are disabled by policy'
  },
  {
    targetIds: QUICK_OPS_FILE_FLOW_TARGET_IDS,
    reason: QUICK_OPS_FILE_POLICY_REASON,
    message: 'QuickOps file tools are disabled by policy'
  },
  {
    targetIds: QUICK_OPS_SYSTEM_FLOW_TARGET_IDS,
    reason: QUICK_OPS_SYSTEM_POLICY_REASON,
    message: 'QuickOps system tools are disabled by policy'
  },
  {
    targetIds: QUICK_OPS_DEVELOPER_FLOW_TARGET_IDS,
    reason: QUICK_OPS_DEVELOPER_POLICY_REASON,
    message: 'QuickOps developer tools are disabled by policy'
  }
]

/**
 * A QuickOps Flow target without its words. Its name and description live in the catalogs under
 * `quickOps.flowTargets.<id>` and are read each time the registry lists the target, so they follow
 * the app's language (`wordQuickOpsFlowTarget`).
 */
type QuickOpsFlowTargetDefinition = Omit<FlowTarget, 'name' | 'description'>

const QUICK_OPS_CAPABILITIES_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_CAPABILITIES_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:tools-line',
  actionId: QUICK_OPS_CAPABILITIES_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_SESSIONS_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_SESSIONS_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:pulse-line',
  actionId: QUICK_OPS_SESSIONS_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_STOP_ALL_SESSIONS_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_STOP_ALL_SESSIONS_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:stop-circle-line',
  actionId: QUICK_OPS_STOP_ALL_SESSIONS_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_SYSTEM_INFO_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_SYSTEM_INFO_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:computer-line',
  actionId: QUICK_OPS_SYSTEM_INFO_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_TUFF_DIAGNOSTICS_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_TUFF_DIAGNOSTICS_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:stethoscope-line',
  actionId: QUICK_OPS_TUFF_DIAGNOSTICS_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_DISK_SPACE_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_DISK_SPACE_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:hard-drive-line',
  actionId: QUICK_OPS_DISK_SPACE_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_DIRECTORY_USAGE_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_DIRECTORY_USAGE_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:folder-chart-line',
  actionId: QUICK_OPS_DIRECTORY_USAGE_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_NETWORK_STATUS_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_NETWORK_STATUS_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:router-line',
  actionId: QUICK_OPS_NETWORK_STATUS_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_BATTERY_STATUS_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_BATTERY_STATUS_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:battery-charge-line',
  actionId: QUICK_OPS_BATTERY_STATUS_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_SYSTEM_PROXY_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_SYSTEM_PROXY_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:exchange-line',
  actionId: QUICK_OPS_SYSTEM_PROXY_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_PUBLIC_IP_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_PUBLIC_IP_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:global-line',
  actionId: QUICK_OPS_PUBLIC_IP_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_QUERY_LOCAL_IP_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_QUERY_LOCAL_IP_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:global-line',
  actionId: QUICK_OPS_QUERY_LOCAL_IP_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_PORT_STATUS_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_PORT_STATUS_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:server-line',
  actionId: QUICK_OPS_PORT_STATUS_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_DNS_QUERY_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_DNS_QUERY_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:global-line',
  actionId: QUICK_OPS_DNS_QUERY_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_FILE_HASH_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_FILE_HASH_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:file-shield-line',
  actionId: QUICK_OPS_FILE_HASH_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_FILE_BASE64_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_FILE_BASE64_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:file-code-line',
  actionId: QUICK_OPS_FILE_BASE64_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 1024 * 1024 + 16 * 1024
  }
}

const QUICK_OPS_RECENT_DOWNLOAD_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_RECENT_DOWNLOAD_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:download-line',
  actionId: QUICK_OPS_RECENT_DOWNLOAD_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_COMMON_DIRECTORY_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_COMMON_DIRECTORY_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:folder-line',
  actionId: QUICK_OPS_COMMON_DIRECTORY_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_PATH_FORMAT_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_PATH_FORMAT_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:route-line',
  actionId: QUICK_OPS_PATH_FORMAT_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_TEMP_TEXT_FILE_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_TEMP_TEXT_FILE_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:file-text-line',
  actionId: QUICK_OPS_TEMP_TEXT_FILE_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 80 * 1024
  }
}

const QUICK_OPS_TEMP_DIRECTORY_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_TEMP_DIRECTORY_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:folder-add-line',
  actionId: QUICK_OPS_TEMP_DIRECTORY_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_STOP_KEEP_AWAKE_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_STOP_KEEP_AWAKE_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:moon-clear-line',
  actionId: QUICK_OPS_STOP_KEEP_AWAKE_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_STOP_SYSTEM_AWAKE_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_STOP_SYSTEM_AWAKE_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:shut-down-line',
  actionId: QUICK_OPS_STOP_SYSTEM_AWAKE_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_KEEP_AWAKE_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_KEEP_AWAKE_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:sun-line',
  actionId: QUICK_OPS_KEEP_AWAKE_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_SYSTEM_AWAKE_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_SYSTEM_AWAKE_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:cup-line',
  actionId: QUICK_OPS_SYSTEM_AWAKE_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_START_TIMER_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_START_TIMER_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:timer-line',
  actionId: QUICK_OPS_START_TIMER_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_PAUSE_TIMER_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_PAUSE_TIMER_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:pause-circle-line',
  actionId: QUICK_OPS_PAUSE_TIMER_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_RESUME_TIMER_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_RESUME_TIMER_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:play-circle-line',
  actionId: QUICK_OPS_RESUME_TIMER_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_STOP_TIMER_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_STOP_TIMER_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:stop-circle-line',
  actionId: QUICK_OPS_STOP_TIMER_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_START_POMODORO_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_START_POMODORO_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:timer-flash-line',
  actionId: QUICK_OPS_START_POMODORO_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_PAUSE_POMODORO_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_PAUSE_POMODORO_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:pause-circle-line',
  actionId: QUICK_OPS_PAUSE_POMODORO_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_RESUME_POMODORO_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_RESUME_POMODORO_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:play-circle-line',
  actionId: QUICK_OPS_RESUME_POMODORO_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_STOP_POMODORO_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_STOP_POMODORO_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:stop-circle-line',
  actionId: QUICK_OPS_STOP_POMODORO_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_CLEAN_SCREEN_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_CLEAN_SCREEN_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:fullscreen-line',
  actionId: QUICK_OPS_CLEAN_SCREEN_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_STOP_CLEAN_SCREEN_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_STOP_CLEAN_SCREEN_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:close-circle-line',
  actionId: QUICK_OPS_STOP_CLEAN_SCREEN_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_START_STOPWATCH_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_START_STOPWATCH_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:timer-line',
  actionId: QUICK_OPS_START_STOPWATCH_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_PAUSE_STOPWATCH_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_PAUSE_STOPWATCH_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:pause-circle-line',
  actionId: QUICK_OPS_PAUSE_STOPWATCH_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_RESUME_STOPWATCH_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_RESUME_STOPWATCH_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:play-circle-line',
  actionId: QUICK_OPS_RESUME_STOPWATCH_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_LAP_STOPWATCH_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_LAP_STOPWATCH_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:flag-line',
  actionId: QUICK_OPS_LAP_STOPWATCH_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_RESET_STOPWATCH_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_RESET_STOPWATCH_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:stop-circle-line',
  actionId: QUICK_OPS_RESET_STOPWATCH_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_SHOW_NOTIFICATION_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_SHOW_NOTIFICATION_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:notification-3-line',
  actionId: QUICK_OPS_SHOW_NOTIFICATION_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_COPY_TO_CLIPBOARD_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_COPY_TO_CLIPBOARD_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:clipboard-line',
  actionId: QUICK_OPS_COPY_TO_CLIPBOARD_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_FORMAT_TEXT_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_FORMAT_TEXT_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:text',
  actionId: QUICK_OPS_FORMAT_TEXT_FLOW_TARGET_FULL_ID,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_OPEN_FOLDER_FLOW_TARGET: QuickOpsFlowTargetDefinition = {
  id: QUICK_OPS_OPEN_FOLDER_FLOW_TARGET_ID,
  supportedTypes: ['json', 'text'],
  icon: 'ri:folder-open-line',
  actionId: QUICK_OPS_OPEN_FOLDER_FLOW_TARGET_FULL_ID,
  requireConfirm: true,
  capabilities: {
    maxPayloadSize: 16 * 1024
  }
}

const QUICK_OPS_ALL_FLOW_TARGETS: QuickOpsFlowTargetDefinition[] = [
  QUICK_OPS_CAPABILITIES_FLOW_TARGET,
  QUICK_OPS_SESSIONS_FLOW_TARGET,
  QUICK_OPS_STOP_ALL_SESSIONS_FLOW_TARGET,
  QUICK_OPS_SYSTEM_INFO_FLOW_TARGET,
  QUICK_OPS_TUFF_DIAGNOSTICS_FLOW_TARGET,
  QUICK_OPS_DISK_SPACE_FLOW_TARGET,
  QUICK_OPS_DIRECTORY_USAGE_FLOW_TARGET,
  QUICK_OPS_NETWORK_STATUS_FLOW_TARGET,
  QUICK_OPS_BATTERY_STATUS_FLOW_TARGET,
  QUICK_OPS_SYSTEM_PROXY_FLOW_TARGET,
  QUICK_OPS_PUBLIC_IP_FLOW_TARGET,
  QUICK_OPS_QUERY_LOCAL_IP_FLOW_TARGET,
  QUICK_OPS_PORT_STATUS_FLOW_TARGET,
  QUICK_OPS_DNS_QUERY_FLOW_TARGET,
  QUICK_OPS_FILE_HASH_FLOW_TARGET,
  QUICK_OPS_FILE_BASE64_FLOW_TARGET,
  QUICK_OPS_RECENT_DOWNLOAD_FLOW_TARGET,
  QUICK_OPS_COMMON_DIRECTORY_FLOW_TARGET,
  QUICK_OPS_PATH_FORMAT_FLOW_TARGET,
  QUICK_OPS_TEMP_TEXT_FILE_FLOW_TARGET,
  QUICK_OPS_TEMP_DIRECTORY_FLOW_TARGET,
  QUICK_OPS_KEEP_AWAKE_FLOW_TARGET,
  QUICK_OPS_STOP_KEEP_AWAKE_FLOW_TARGET,
  QUICK_OPS_SYSTEM_AWAKE_FLOW_TARGET,
  QUICK_OPS_STOP_SYSTEM_AWAKE_FLOW_TARGET,
  QUICK_OPS_START_TIMER_FLOW_TARGET,
  QUICK_OPS_PAUSE_TIMER_FLOW_TARGET,
  QUICK_OPS_RESUME_TIMER_FLOW_TARGET,
  QUICK_OPS_STOP_TIMER_FLOW_TARGET,
  QUICK_OPS_START_POMODORO_FLOW_TARGET,
  QUICK_OPS_PAUSE_POMODORO_FLOW_TARGET,
  QUICK_OPS_RESUME_POMODORO_FLOW_TARGET,
  QUICK_OPS_STOP_POMODORO_FLOW_TARGET,
  QUICK_OPS_CLEAN_SCREEN_FLOW_TARGET,
  QUICK_OPS_STOP_CLEAN_SCREEN_FLOW_TARGET,
  QUICK_OPS_START_STOPWATCH_FLOW_TARGET,
  QUICK_OPS_PAUSE_STOPWATCH_FLOW_TARGET,
  QUICK_OPS_RESUME_STOPWATCH_FLOW_TARGET,
  QUICK_OPS_LAP_STOPWATCH_FLOW_TARGET,
  QUICK_OPS_RESET_STOPWATCH_FLOW_TARGET,
  QUICK_OPS_SHOW_NOTIFICATION_FLOW_TARGET,
  QUICK_OPS_COPY_TO_CLIPBOARD_FLOW_TARGET,
  QUICK_OPS_FORMAT_TEXT_FLOW_TARGET,
  QUICK_OPS_OPEN_FOLDER_FLOW_TARGET
]

/** A QuickOps target's name and description, in the language the app shows now. */
function wordQuickOpsFlowTarget(targetId: string): Pick<FlowTarget, 'name' | 'description'> {
  return {
    name: t(`quickOps.flowTargets.${targetId}.name`),
    description: t(`quickOps.flowTargets.${targetId}.description`)
  }
}

export class QuickOpsModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('QuickOps')
  name: ModuleKey = QuickOpsModule.key
  private transport: ITuffTransportMain | null = null
  private transportDisposers: Array<() => void> = []
  private flowDeliveryDisposer: (() => void) | null = null
  private appQuitDisposers: Array<() => void> = []
  private flowTargetIds: string[] = []
  private auditEntries: QuickOpsAuditEntry[] = []
  private auditSeq = 0

  constructor() {
    super(QuickOpsModule.key, {
      create: false
    })
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    const runtime = resolveMainRuntime(ctx, 'QuickOpsModule.onInit')
    this.transport = runtime.transport
    this.registerTransportHandlers()
    this.registerFlowTarget()
    this.registerAppQuitCleanup(ctx)
  }

  stop(ctx: ModuleStopContext<TalexEvents>): MaybePromise<void> {
    this.disposeAppQuitCleanup()
    this.disposeTransportHandlers()
    this.disposeFlowTarget()
    quickOpsRuntime.cleanup(`module-stop:${ctx.reason}`)
  }

  onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): MaybePromise<void> {
    this.disposeAppQuitCleanup()
    this.disposeTransportHandlers()
    this.disposeFlowTarget()
    this.auditEntries = []
    this.transport = null
    quickOpsRuntime.cleanup('module-destroy')
  }

  getRuntime(): typeof quickOpsRuntime {
    return quickOpsRuntime
  }

  private registerAppQuitCleanup(ctx: ModuleInitContext<TalexEvents>): void {
    this.disposeAppQuitCleanup()
    this.appQuitDisposers.push(
      this.on(ctx, TalexEvents.BEFORE_APP_QUIT, () => {
        quickOpsRuntime.cleanup('app-before-quit')
      }),
      this.on(ctx, TalexEvents.WILL_QUIT, () => {
        quickOpsRuntime.cleanup('app-will-quit')
      })
    )
  }

  private disposeAppQuitCleanup(): void {
    for (const dispose of this.appQuitDisposers.splice(0)) {
      dispose()
    }
  }

  private registerTransportHandlers(): void {
    const transport = this.transport
    if (!transport) return

    this.transportDisposers.push(
      transport.on(QuickOpsEvents.capabilities.get, () => quickOpsRuntime.getCapabilityInfo()),
      transport.on(QuickOpsEvents.sessions.get, () => createQuickOpsSessionsResponse()),
      transport.on(QuickOpsEvents.audit.get, (request) =>
        this.createQuickOpsAuditResponse(request || undefined)
      ),
      transport.on(QuickOpsEvents.systemInfo.get, () => createQuickOpsSystemInfoResponse()),
      transport.on(QuickOpsEvents.tuffDiagnostics.get, () => createQuickOpsDiagnosticsResponse()),
      transport.on(QuickOpsEvents.diskSpace.get, () => createQuickOpsDiskSpaceResponse()),
      transport.on(QuickOpsEvents.directoryUsage.get, (request) =>
        createQuickOpsDirectoryUsageResponse(request)
      ),
      transport.on(QuickOpsEvents.queryLocalIp.get, () => createQuickOpsQueryLocalIpResponse()),
      transport.on(QuickOpsEvents.portStatus.get, (request) =>
        createQuickOpsPortStatusResponse(request)
      ),
      transport.on(QuickOpsEvents.dnsQuery.get, (request) =>
        createQuickOpsDnsQueryResponse(request)
      ),
      transport.on(QuickOpsEvents.fileHash.get, (request) =>
        createQuickOpsFileHashResponse(request)
      ),
      transport.on(QuickOpsEvents.fileBase64.get, (request) =>
        createQuickOpsFileBase64Response(request)
      ),
      transport.on(QuickOpsEvents.recentDownload.get, () => createQuickOpsRecentDownloadResponse()),
      transport.on(QuickOpsEvents.commonDirectory.get, (request) =>
        createQuickOpsCommonDirectoryResponse(request || undefined)
      ),
      transport.on(QuickOpsEvents.pathFormat.get, (request) =>
        createQuickOpsPathFormatResponse(request)
      ),
      transport.on(QuickOpsEvents.formatText.get, (request) =>
        createQuickOpsFormatTextResponse(request)
      ),
      transport.on(QuickOpsEvents.networkStatus.get, () => createQuickOpsNetworkStatusResponse()),
      transport.on(QuickOpsEvents.batteryStatus.get, () => createQuickOpsBatteryStatusResponse()),
      transport.on(QuickOpsEvents.systemProxy.get, () => createQuickOpsSystemProxyResponse()),
      transport.on(QuickOpsEvents.developerPreview.get, (request) =>
        createQuickOpsDeveloperPreviewResponse(request)
      ),
      transport.on(QuickOpsEvents.developerPreview.save, (request) =>
        saveQuickOpsDeveloperPreview(request)
      )
    )
  }

  private registerFlowTarget(): void {
    this.disposeFlowTarget()

    const flowPort = getQuickOpsFlowBusPort()
    if (!flowPort) return

    for (const definition of QUICK_OPS_ALL_FLOW_TARGETS) {
      const target: FlowTarget = { ...definition, ...wordQuickOpsFlowTarget(definition.id) }
      const registered = flowPort.registerTarget(QUICK_OPS_FLOW_PLUGIN_ID, target, {
        pluginName: 'QuickOps',
        pluginIcon: 'ri:tools-line',
        isEnabled: true,
        hasFlowHandler: true,
        wording: () => wordQuickOpsFlowTarget(definition.id)
      })
      if (registered) {
        this.flowTargetIds.push(`${QUICK_OPS_FLOW_PLUGIN_ID}.${target.id}`)
      }
    }

    if (this.flowTargetIds.length > 0) {
      this.flowDeliveryDisposer = flowPort.registerDeliveryHandler(
        QUICK_OPS_FLOW_PLUGIN_ID,
        async (session: FlowSession) => {
          await this.handleFlowDelivery(session)
        }
      )
    }
  }

  private async handleFlowDelivery(session: FlowSession): Promise<void> {
    const blockedPolicy = findBlockedQuickOpsPolicyRule(
      session.targetId,
      QUICK_OPS_POLICY_CATEGORY_RULES
    )
    if (blockedPolicy) {
      this.acknowledgeQuickOpsPolicyBlocked(session, blockedPolicy.reason, blockedPolicy.message)
      return
    }

    if (session.targetId === QUICK_OPS_COPY_TO_CLIPBOARD_FLOW_TARGET_ID) {
      const payload = resolveFlowClipboardPayload(session)
      if (!payload) {
        this.acknowledgeFlow(session, {
          kind: 'quickops.copyToClipboard',
          state: 'skipped',
          copied: false,
          degradedReason: 'missing-text'
        })
        return
      }

      clipboard.writeText(payload.text)
      this.acknowledgeFlow(session, {
        kind: 'quickops.copyToClipboard',
        state: 'copied',
        copied: true,
        charCount: payload.text.length,
        truncated: payload.truncated
      })
      return
    }

    await dispatchQuickOpsFlowDelivery(session, {
      acknowledgeFlow: (flowSession, ackPayload) => this.acknowledgeFlow(flowSession, ackPayload),
      acknowledgeDegraded: (flowSession, kind, degradedReason, message) =>
        this.acknowledgeQuickOpsDegraded(flowSession, kind, degradedReason, message),
      openPath: (targetPath) => shell.openPath(targetPath),
      showNotification: (request) => notificationModule.showInternalSystemNotification(request)
    })
  }

  private acknowledgeQuickOpsPolicyBlocked(
    session: FlowSession,
    degradedReason: string,
    text: string
  ): void {
    this.acknowledgeFlow(session, {
      kind: 'quickops.policyBlocked',
      state: 'blocked',
      blocked: true,
      targetId: session.targetId,
      degradedReason,
      text
    })
  }

  private acknowledgeQuickOpsDegraded(
    session: FlowSession,
    kind: string,
    degradedReason: string,
    message?: string
  ): void {
    this.acknowledgeFlow(session, {
      kind,
      state: 'degraded',
      degradedReason,
      message
    })
  }

  private acknowledgeFlow(session: FlowSession, ackPayload: Record<string, unknown>): void {
    getQuickOpsFlowBusPort()?.acknowledge(session.sessionId, ackPayload)
    this.recordFlowAudit(
      session,
      resolveQuickOpsAuditDecision(ackPayload),
      resolveQuickOpsAuditReason(ackPayload)
    )
  }

  private recordFlowAudit(
    session: FlowSession,
    decision: QuickOpsAuditEntry['decision'],
    reason?: string
  ): void {
    const now = Date.now()
    this.auditSeq += 1
    this.auditEntries.unshift({
      id: `quickops-audit-${now}-${this.auditSeq}`,
      at: now,
      source: 'flow',
      targetId: session.targetId,
      decision,
      reason,
      requiresConfirmation: isQuickOpsFlowTargetConfirmRequired(session.targetId),
      payloadKeys: getFlowPayloadKeys(session)
    })
    if (this.auditEntries.length > QUICK_OPS_AUDIT_MAX_ENTRIES) {
      this.auditEntries.length = QUICK_OPS_AUDIT_MAX_ENTRIES
    }
  }

  private createQuickOpsAuditResponse(request?: QuickOpsAuditGetRequest): QuickOpsAuditGetResponse {
    const limit = normalizeQuickOpsAuditLimit(request?.limit)
    const entries = this.auditEntries.slice(0, limit)
    return {
      state: entries.length > 0 ? 'ready' : 'empty',
      count: entries.length,
      limit,
      maxEntries: QUICK_OPS_AUDIT_MAX_ENTRIES,
      entries
    }
  }

  private disposeTransportHandlers(): void {
    while (this.transportDisposers.length > 0) {
      this.transportDisposers.pop()?.()
    }
  }

  private disposeFlowTarget(): void {
    this.flowDeliveryDisposer?.()
    this.flowDeliveryDisposer = null
    const flowPort = getQuickOpsFlowBusPort()
    while (this.flowTargetIds.length > 0) {
      flowPort?.unregisterTarget(this.flowTargetIds.pop()!)
    }
  }
}

export const quickOpsModule = new QuickOpsModule()

export { createQuickOpsDeveloperPreviewResponse, saveQuickOpsDeveloperPreview }

function isQuickOpsFlowTargetConfirmRequired(targetId: string): boolean {
  const target = QUICK_OPS_ALL_FLOW_TARGETS.find((item) => item.id === targetId)
  return target?.requireConfirm === true
}

function getFlowPayloadKeys(session: FlowSession): string[] {
  const data = session.payload?.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  return Object.keys(data).sort()
}
