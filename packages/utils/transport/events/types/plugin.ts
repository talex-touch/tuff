/**
 * @fileoverview Type definitions for Plugin domain events
 * @module @talex-touch/utils/transport/events/types/plugin
 */

// ============================================================================
// Plugin Lifecycle Types
// ============================================================================

/**
 * Plugin status enumeration.
 */
// ============================================================================
// Plugin Management (Renderer/Main) Types
// ============================================================================

import type {
  AppLocale,
  DomainLexiconMatch,
  DomainLexiconSearchOptions,
  LocalizedTextValue,
  PluginDomainLexiconEntryInput,
  PluginLexiconRegisterOptions,
  PluginLexiconRegisterResult,
  PluginLexiconResolveOptions,
  ResolvedDomainLexiconEntry,
} from "../../../i18n";
import type { ITouchPlugin } from "../../../plugin";
import type { PluginContentPackage } from "../../../types/cloud-share";
import type {
  PluginInstallConfirmRequest,
  PluginInstallConfirmResponse,
  PluginInstallProgressEvent,
} from "../../../plugin/install";
import type { PluginInstallRequest } from "../../../plugin/providers/types";
import type {
  InputChangedRequest,
  PluginFilters,
  PluginStateEvent,
  RegisterWidgetRequest,
  TriggerFeatureRequest,
} from "../../../plugin/sdk/types";
import type { SecureStoreHealthResponse } from "./app";

export enum PluginStatus {
  /**
   * Plugin is not loaded.
   */
  UNLOADED = "unloaded",

  /**
   * Plugin is currently loading.
   */
  LOADING = "loading",

  /**
   * Plugin is loaded and active.
   */
  ACTIVE = "active",

  /**
   * Plugin is loaded but disabled.
   */
  DISABLED = "disabled",

  /**
   * Plugin encountered an error.
   */
  ERROR = "error",
}

/**
 * Request to load a plugin.
 */
export interface PluginLoadRequest {
  /**
   * Plugin name to load.
   */
  name: string;
}

/**
 * Request to unload a plugin.
 */
export interface PluginUnloadRequest {
  /**
   * Plugin name to unload.
   */
  name: string;
}

/**
 * Request to reload a plugin.
 */
export interface PluginReloadRequest {
  /**
   * Plugin name to reload.
   */
  name: string;
}

/**
 * Request to enable a plugin.
 */
export interface PluginEnableRequest {
  /**
   * Plugin name to enable.
   */
  name: string;
}

/**
 * Request to disable a plugin.
 */
export interface PluginDisableRequest {
  /**
   * Plugin name to disable.
   */
  name: string;
}

// ============================================================================
// Plugin Localization SDK Types
// ============================================================================

export interface PluginI18nGetLocaleRequest {
  _sdkapi?: number;
}

export interface PluginI18nLocaleChangedRequest {
  _sdkapi?: number;
}

export interface PluginI18nResolveTextRequest {
  value: LocalizedTextValue;
  locale?: AppLocale;
  _sdkapi?: number;
}

export interface PluginLexiconResolveRequest {
  id: string;
  options?: PluginLexiconResolveOptions;
  _sdkapi?: number;
}

export interface PluginLexiconSearchRequest {
  query: string;
  options?: DomainLexiconSearchOptions;
  _sdkapi?: number;
}

export interface PluginLexiconRegisterRequest {
  entries: PluginDomainLexiconEntryInput[];
  options?: PluginLexiconRegisterOptions;
  _sdkapi?: number;
}

export type PluginI18nGetLocaleResponse = AppLocale;
export type PluginI18nLocaleChangedChunk = AppLocale;
export type PluginI18nResolveTextResponse = string;
export type PluginLexiconResolveResponse = ResolvedDomainLexiconEntry | null;
export type PluginLexiconSearchResponse = DomainLexiconMatch[];
export type PluginLexiconRegisterResponse = PluginLexiconRegisterResult;

/**
 * Plugin information returned after lifecycle operations.
 */
export interface PluginInfo {
  /**
   * Plugin name (unique identifier).
   */
  name: string;

  /**
   * Plugin version.
   */
  version: string;

  /**
   * Current plugin status.
   */
  status: PluginStatus;

  /**
   * Display name.
   */
  displayName?: string;

  /**
   * Plugin description.
   */
  description?: string;

  /**
   * Plugin author.
   */
  author?: string;

  /**
   * Plugin icon.
   */
  icon?: string;

  /**
   * Whether this is a dev mode plugin.
   */
  isDev?: boolean;

  /**
   * Plugin path on disk.
   */
  path?: string;

  /**
   * Error message if status is ERROR.
   */
  error?: string;
}

export type PluginInstallSource = "dev" | "tpex";

export type PluginInstallStatus = "success" | "exists" | "error";

export interface PluginInstallCompletedPayload {
  name?: string;
  source: PluginInstallSource;
  status: PluginInstallStatus;
  error?: string;
}

// ============================================================================
// Feature Types
// ============================================================================

/**
 * Request to trigger a plugin feature.
 */
export interface FeatureTriggerRequest {
  /**
   * Plugin name.
   */
  pluginName: string;

  /**
   * Feature ID to trigger.
   */
  featureId: string;

  /**
   * Query/input for the feature.
   */
  query?: unknown;

  /**
   * Additional context.
   */
  context?: Record<string, unknown>;
}

/**
 * Response from feature trigger.
 */
export interface FeatureTriggerResponse {
  /**
   * Whether the feature was triggered successfully.
   */
  success: boolean;

  /**
   * Result data from the feature.
   */
  data?: unknown;

  /**
   * Error message if not successful.
   */
  error?: string;
}

// ============================================================================
// Log Types
// ============================================================================

/**
 * Log level enumeration.
 */
export enum PluginLogLevel {
  DEBUG = "debug",
  INFO = "info",
  WARN = "warn",
  ERROR = "error",
}

/**
 * Plugin log entry.
 */
export interface PluginLogEntry {
  /**
   * Plugin name that generated this log.
   */
  pluginName: string;

  /**
   * Log level.
   */
  level: PluginLogLevel;

  /**
   * Log message.
   */
  message: string;

  /**
   * Timestamp when log was created.
   */
  timestamp: number;

  /**
   * Additional data.
   */
  data?: unknown;

  /**
   * Stack trace (for errors).
   */
  stack?: string;
}

// ============================================================================
// Message Transport Types
// ============================================================================

/**
 * Plugin message for inter-plugin or plugin-main communication.
 */
export interface PluginMessage {
  /**
   * Source plugin name.
   */
  from: string;

  /**
   * Target plugin name (or '*' for broadcast).
   */
  to: string;

  /**
   * Message type/event name.
   */
  type: string;

  /**
   * Message payload.
   */
  payload?: unknown;

  /**
   * Message ID for request-response correlation.
   */
  messageId?: string;

  /**
   * Whether this is a response to a previous message.
   */
  isResponse?: boolean;
}

/**
 * Response to a plugin message.
 */
export interface PluginMessageResponse {
  /**
   * Whether the message was delivered.
   */
  delivered: boolean;

  /**
   * Response data (if synchronous).
   */
  data?: unknown;

  /**
   * Error if delivery failed.
   */
  error?: string;
}

export interface PluginApiListRequest {
  filters?: PluginFilters;
}

export type PluginApiListResponse = ITouchPlugin[];

export interface PluginApiGetRequest {
  name: string;
}

export type PluginApiGetResponse = ITouchPlugin | null;

export interface PluginApiGetStatusRequest {
  name: string;
}

export type PluginApiGetStatusResponse = number;

export interface PluginApiOperationRequest {
  name: string;
}

export interface PluginApiOperationResponse {
  success: boolean;
  error?: string;
}

export type PluginApiInstallRequest = PluginInstallRequest;
export type PluginApiInstallResponse = PluginApiOperationResponse;

export type PluginApiTriggerFeatureRequest = TriggerFeatureRequest;
export type PluginApiTriggerFeatureResponse = unknown;

export type PluginApiRegisterWidgetRequest = RegisterWidgetRequest;
export type PluginApiRegisterWidgetResponse = PluginApiOperationResponse;

export type PluginApiFeatureInputChangedRequest = InputChangedRequest;

export interface PluginApiOpenFolderRequest {
  name: string;
}

export interface PluginApiGetOfficialListRequest {
  force?: boolean;
}

export interface PluginApiGetOfficialListResponse {
  plugins: unknown[];
}

export interface PluginApiGetManifestRequest {
  name: string;
}

export type PluginApiGetManifestResponse = Record<string, unknown> | null;

export interface PluginApiGetReadmeRequest {
  name: string;
}

export type PluginApiGetReadmeResponse = string;

export interface PluginApiSaveManifestRequest {
  name: string;
  manifest: Record<string, unknown>;
  reload?: boolean;
}

export interface PluginApiSaveManifestResponse {
  success: boolean;
  error?: string;
}

export interface PluginApiSaveWidgetFileRequest {
  name: string;
  widgetPath: string;
  source: string;
  overwrite?: boolean;
}

export interface PluginApiSaveWidgetFileResponse {
  success: boolean;
  error?: string;
  relativePath?: string;
}

export interface PluginApiGetPathsRequest {
  name: string;
}

export interface PluginApiGetPathsResponse {
  pluginPath: string;
  dataPath: string;
  configPath: string;
  logsPath: string;
  tempPath: string;
}

export interface PluginFileTreeNode {
  name: string;
  path: string;
  type: "file" | "directory";
  size: number;
  modified: number;
  children?: PluginFileTreeNode[];
}

export interface PluginApiGetFileTreeRequest {
  name: string;
}

export type PluginApiGetFileTreeResponse = PluginFileTreeNode[];

export interface PluginApiOpenPathRequest {
  name: string;
  pathType: "plugin" | "data" | "config" | "logs" | "temp";
}

export interface PluginTempFileCreateRequest {
  namespace?: string;
  ext?: string;
  text?: string;
  base64?: string;
  prefix?: string;
  retentionMs?: number;
}

export interface PluginTempFileCreateResponse {
  url: string;
  path?: string;
  sizeBytes: number;
  createdAt: number;
}

export interface PluginTempFileDeleteRequest {
  url: string;
}

export interface PluginTempFileDeleteResponse {
  success: boolean;
}

export interface PluginApiOpenPathResponse {
  success: boolean;
  path?: string;
  error?: string;
}

export interface PluginApiRevealPathRequest {
  name: string;
  path: string;
}

export interface PluginApiRevealPathResponse {
  success: boolean;
  path?: string;
  error?: string;
}

export interface PluginApiGetPerformanceRequest {
  name: string;
}

export type PluginApiGetPerformanceResponse = unknown;

export interface PluginApiGetRuntimeStatsRequest {
  name: string;
}

export type PluginApiGetRuntimeStatsResponse = unknown;

export interface PluginReconnectDevServerRequest {
  pluginName: string;
}

export interface PluginReconnectDevServerResponse {
  success: boolean;
  error?: string;
}

export type PluginPushStateChangedPayload = PluginStateEvent;

export interface PluginPushStatusUpdatedPayload {
  plugin: string;
  status: number;
}

export interface PluginPushReloadReadmePayload {
  source?: string;
  plugin: string;
  readme: string;
}

export interface PluginPushCrashedPayload {
  plugin?: string;
  message?: string;
  stack?: string;
  [key: string]: unknown;
}

export type PluginInstallProgressPayload = PluginInstallProgressEvent;
export type PluginInstallConfirmPayload = PluginInstallConfirmRequest;
export type PluginInstallConfirmResponsePayload = PluginInstallConfirmResponse;

export interface PluginInstallSourceRequest {
  source: string;
  hintType?: unknown;
  metadata?: Record<string, unknown>;
  clientMetadata?: Record<string, unknown>;
}

export interface PluginInstallSourceResponse {
  status: "success" | "error";
  manifest?: unknown;
  provider?: unknown;
  official?: boolean;
  message?: string;
  error?: string;
}

export interface PluginContentInstallRequest {
  packageId: string;
  targetPluginName: string;
  contentPackage: PluginContentPackage;
}

export interface PluginContentInstallResponse {
  success: boolean;
  importedCount?: number;
  skippedCount?: number;
  error?: string;
}

export interface PluginStorageOpenInEditorRequest {
  pluginName: string;
}

export interface PluginDevServerStatusRequest {
  pluginName: string;
}

export interface PluginDevServerStatusResponse {
  monitoring: boolean;
  connected: boolean;
  error?: string;
}

export interface PluginPushReloadPayload {
  source?: string;
  plugin: unknown;
}

export interface PluginStorageFileRequest {
  pluginName: string;
  fileName: string;
}

export interface PluginStorageSetFileRequest extends PluginStorageFileRequest {
  content: unknown;
}

export const PLUGIN_STORAGE_ERROR_CODES = {
  CALLER_UNVERIFIED: "PLUGIN_STORAGE_CALLER_UNVERIFIED",
  PERMISSION_UNAVAILABLE: "PLUGIN_STORAGE_PERMISSION_UNAVAILABLE",
  PERMISSION_DENIED: "PLUGIN_STORAGE_PERMISSION_DENIED",
  SDKAPI_MISMATCH: "PLUGIN_STORAGE_SDKAPI_MISMATCH",
  PLUGIN_UNAVAILABLE: "PLUGIN_STORAGE_PLUGIN_UNAVAILABLE",
  PATH_OUTSIDE_ROOT: "PLUGIN_SQLITE_PATH_OUTSIDE_ROOT",
  SYMLINK_DENIED: "PLUGIN_SQLITE_SYMLINK_DENIED",
  SQL_INVALID: "PLUGIN_SQLITE_SQL_INVALID",
  SQL_TOO_LARGE: "PLUGIN_SQLITE_SQL_TOO_LARGE",
  STATEMENT_DENIED: "PLUGIN_SQLITE_STATEMENT_DENIED",
  STATEMENT_LIMIT: "PLUGIN_SQLITE_STATEMENT_LIMIT",
  PARAMS_TOO_LARGE: "PLUGIN_SQLITE_PARAMS_TOO_LARGE",
  ROW_LIMIT: "PLUGIN_SQLITE_ROW_LIMIT",
  RESULT_TOO_LARGE: "PLUGIN_SQLITE_RESULT_TOO_LARGE",
  CONCURRENCY_LIMIT: "PLUGIN_SQLITE_CONCURRENCY_LIMIT",
  TIMEOUT: "PLUGIN_SQLITE_TIMEOUT",
  DISK_QUOTA: "PLUGIN_SQLITE_DISK_QUOTA",
  WORKER_UNAVAILABLE: "PLUGIN_SQLITE_WORKER_UNAVAILABLE",
  SQLITE_UNAVAILABLE: "PLUGIN_SQLITE_UNAVAILABLE",
  SECRET_KEY_INVALID: "PLUGIN_SECRET_KEY_INVALID",
  SECRET_UNAVAILABLE: "PLUGIN_SECRET_UNAVAILABLE",
} as const;

export type PluginStorageErrorCode =
  (typeof PLUGIN_STORAGE_ERROR_CODES)[keyof typeof PLUGIN_STORAGE_ERROR_CODES];

export interface PluginStorageSecretRequest {
  pluginName?: string;
  key: string;
}

export interface PluginStorageSetSecretRequest extends PluginStorageSecretRequest {
  value: string | null;
}

export interface PluginStorageSetSecretBatchRequest {
  pluginName?: string;
  entries: Array<{ key: string; value: string | null }>;
}

export type PluginStorageSecretValueResponse =
  | string
  | null
  | PluginStorageSecretFailure;

export type PluginStorageSecretHealthResponse =
  | SecureStoreHealthResponse
  | PluginStorageSecretFailure;

export interface PluginStorageSecretFailure {
  success: false;
  code: PluginStorageErrorCode;
  error: string;
}

export interface PluginStorageSecretMutationResponse {
  success: boolean;
  code?: PluginStorageErrorCode;
  error?: string;
}

export interface PluginStorageListFilesRequest {
  pluginName: string;
}

export interface PluginStorageStatsRequest {
  pluginName: string;
}

export interface PluginStorageTreeRequest {
  pluginName: string;
}

export interface PluginStorageFileDetailsRequest extends PluginStorageFileRequest {}

export interface PluginStorageClearRequest {
  pluginName: string;
}

export interface PluginStorageOpenFolderRequest {
  pluginName: string;
}

export interface PluginStorageUpdatePayload {
  name: string;
  fileName?: string;
}

export interface PluginStorageSyncItem {
  pluginName: string;
  fileName: string;
  qualifiedName: string;
  content: unknown;
}

export interface PluginStorageListSyncItemsRequest {
  pluginName?: string;
  qualifiedNames?: string[];
}

export interface PluginStorageApplySyncItemRequest {
  pluginName: string;
  fileName: string;
  content: unknown;
}

export interface PluginStorageDeleteSyncItemRequest {
  pluginName: string;
  fileName: string;
}

export interface PluginSqliteExecuteRequest {
  pluginName?: string;
  sql: string;
  params?: unknown[];
}

export interface PluginSqliteExecuteResponse {
  success: boolean;
  rowsAffected?: number;
  lastInsertRowId?: number | null;
  code?: PluginStorageErrorCode;
  error?: string;
}

export interface PluginSqliteQueryRequest extends PluginSqliteExecuteRequest {}

export interface PluginSqliteQueryResponse {
  success: boolean;
  rows?: Array<Record<string, unknown>>;
  columns?: string[];
  code?: PluginStorageErrorCode;
  error?: string;
}

export interface PluginSqliteTransactionStatement {
  sql: string;
  params?: unknown[];
}

export interface PluginSqliteTransactionRequest {
  pluginName?: string;
  statements: PluginSqliteTransactionStatement[];
}

export interface PluginSqliteTransactionResponse {
  success: boolean;
  results?: Array<{
    rowsAffected: number;
    lastInsertRowId: number | null;
  }>;
  code?: PluginStorageErrorCode;
  error?: string;
}

export type PluginPerformanceGetMetricsResponse = unknown;

export type PluginPerformanceGetPathsResponse = PluginApiGetPathsResponse;

export const PLUGIN_WINDOW_ERROR_CODES = {
  PERMISSION_UNAVAILABLE: "PLUGIN_WINDOW_PERMISSION_UNAVAILABLE",
  PERMISSION_DENIED: "PLUGIN_WINDOW_PERMISSION_DENIED",
  REMOTE_URL_DENIED: "PLUGIN_WINDOW_REMOTE_URL_DENIED",
  PATH_OUTSIDE_ROOT: "PLUGIN_WINDOW_PATH_OUTSIDE_ROOT",
  TARGET_INVALID: "PLUGIN_WINDOW_TARGET_INVALID",
  OPTIONS_INVALID: "PLUGIN_WINDOW_OPTIONS_INVALID",
  COMMAND_REMOVED: "PLUGIN_WINDOW_COMMAND_REMOVED",
  LEGACY_RUNTIME_UNSUPPORTED: "PLUGIN_WINDOW_LEGACY_RUNTIME_UNSUPPORTED",
  NOT_FOUND: "PLUGIN_WINDOW_NOT_FOUND",
} as const;

export type PluginWindowErrorCode =
  (typeof PLUGIN_WINDOW_ERROR_CODES)[keyof typeof PLUGIN_WINDOW_ERROR_CODES];

export interface PluginWindowErrorData {
  code: PluginWindowErrorCode | "SDKAPI_MISMATCH";
  message: string;
}

export type PluginWindowResponseError = PluginWindowErrorData | string;

export interface PluginWindowOptions {
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  title?: string;
  resizable?: boolean;
  alwaysOnTop?: boolean;
  visible?: boolean;
}

export interface PluginWindowNewRequest {
  file: string;
  options?: PluginWindowOptions;
  _sdkapi?: number;
}

export interface PluginWindowNewResponse {
  id?: number;
  error?: PluginWindowResponseError;
}

export interface PluginWindowVisibleRequest {
  id: number;
  visible?: boolean;
  _sdkapi?: number;
}

export interface PluginWindowVisibleResponse {
  visible?: boolean;
  error?: PluginWindowResponseError;
}

export interface PluginWindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

export type PluginWindowCommand =
  | { type: "focus" }
  | { type: "close" }
  | { type: "setBounds"; bounds: PluginWindowBounds }
  | { type: "setAlwaysOnTop"; value: boolean };

export interface PluginWindowCommandRequest {
  id: number;
  command: PluginWindowCommand;
  _sdkapi?: number;
}

export interface PluginWindowCommandResponse {
  success?: boolean;
  error?: PluginWindowResponseError;
}

export interface LegacyPluginWindowProperties {
  window?: {
    focus?: [];
    close?: [];
    setBounds?: [PluginWindowBounds];
    setAlwaysOnTop?: [boolean];
  };
}

export interface PluginWindowPropertyRequest {
  id: number;
  property: LegacyPluginWindowProperties;
  _sdkapi?: number;
}

export interface PluginWindowPropertyResponse {
  success?: boolean;
  error?: PluginWindowResponseError;
}

export interface PluginServiceRequest {
  service: string;
}

export interface PluginServiceHandlePayload {
  data: Record<string, unknown>;
}

export interface PluginShortcutRegisterRequest {
  key: string;
  id?: string;
  description?: string;
  desc?: string;
}

export interface PluginShortcutTriggerPayload {
  id: string;
}

export interface PluginIndexCommunicateRequest {
  key: string;
  info?: unknown;
}

export interface PluginIndexCommunicateResponse {
  status?: string;
  error?: string;
}
