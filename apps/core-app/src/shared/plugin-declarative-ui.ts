import type {
  TuffDeclarativeLayout,
  TuffEmptyStateSpec,
  TuffFormSpec,
  TuffMenuBarSpec
} from '@talex-touch/utils/core-box'
import type { PluginPreferenceField, PluginPreferenceValues } from '@talex-touch/utils/plugin'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'

/**
 * Shared IPC channel names and typed event definitions for Declarative Plugin Preferences
 * and CoreBox Declarative Middle-Layer UI (`TuffView` JSON IR).
 *
 * Defined once under `apps/core-app/src/shared/` so main-process handlers and renderer
 * views (`PluginPreferences`, `PluginFormView`, `PluginEmptyState`, `CoreBox`) stay in
 * exact lockstep.
 */
export const PLUGIN_PREFERENCES_CHANNELS = Object.freeze({
  getSchema: 'plugin:preferences:get-schema',
  save: 'plugin:preferences:save',
  checkRequired: 'plugin:preferences:check-required',
  open: 'plugin:preferences:open'
} as const)

export const COREBOX_PLUGIN_UI_CHANNELS = Object.freeze({
  state: 'corebox:plugin-ui:state',
  formSubmit: 'corebox:plugin-ui:form-submit'
} as const)

export interface PluginPreferencesGetSchemaRequest {
  pluginName: string
}

export interface PluginPreferencesGetSchemaResponse {
  schema: PluginPreferenceField[]
  helpMarkdown: string | null
  settings: Record<string, unknown>
  secretPresence: Record<string, boolean>
  missingRequired: PluginPreferenceField[]
}

export interface PluginPreferencesSaveRequest {
  pluginName: string
  values: Record<string, unknown>
}

export interface PluginPreferencesSaveResponse {
  ok: boolean
  settings: Record<string, unknown>
  secretPresence: Record<string, boolean>
  error?: string
}

export interface PluginPreferencesCheckRequiredRequest {
  pluginName: string
  featureId?: string
}

export interface PluginPreferencesCheckRequiredResponse {
  ready: boolean
  missing: PluginPreferenceField[]
  helpMarkdown: string | null
}

export interface PluginPreferencesOpenRequest {
  pluginName: string
  featureId?: string
}

export interface PluginPreferencesOpenResponse {
  ok: boolean
  error?: string
}

export interface CoreBoxPluginUiStatePayload {
  pluginName: string
  featureId: string | null
  layout?: TuffDeclarativeLayout | null
  form?: TuffFormSpec | null
  emptyState?: TuffEmptyStateSpec | null
}

export interface CoreBoxPluginFormSubmitRequest {
  pluginName: string
  featureId?: string | null
  formId: string
  values: Record<string, unknown>
}

export interface CoreBoxPluginFormSubmitResponse {
  ok: boolean
  result?: unknown
  error?: string
}

export interface PluginMenuBarStatusEntry {
  pluginName: string
  spec: TuffMenuBarSpec
  renderedTitle: string
  updatedAt: number
}

export type PluginPreferenceResolvedValues = PluginPreferenceValues

export const pluginPreferencesGetSchemaEvent = defineRawEvent<
  PluginPreferencesGetSchemaRequest,
  PluginPreferencesGetSchemaResponse
>(PLUGIN_PREFERENCES_CHANNELS.getSchema)

export const pluginPreferencesSaveEvent = defineRawEvent<
  PluginPreferencesSaveRequest,
  PluginPreferencesSaveResponse
>(PLUGIN_PREFERENCES_CHANNELS.save)

export const pluginPreferencesCheckRequiredEvent = defineRawEvent<
  PluginPreferencesCheckRequiredRequest,
  PluginPreferencesCheckRequiredResponse
>(PLUGIN_PREFERENCES_CHANNELS.checkRequired)

export const pluginPreferencesOpenEvent = defineRawEvent<
  PluginPreferencesOpenRequest,
  PluginPreferencesOpenResponse
>(PLUGIN_PREFERENCES_CHANNELS.open)

export const coreBoxPluginUiStateEvent = defineRawEvent<CoreBoxPluginUiStatePayload, void>(
  COREBOX_PLUGIN_UI_CHANNELS.state
)

export const coreBoxPluginFormSubmitEvent = defineRawEvent<
  CoreBoxPluginFormSubmitRequest,
  CoreBoxPluginFormSubmitResponse
>(COREBOX_PLUGIN_UI_CHANNELS.formSubmit)
