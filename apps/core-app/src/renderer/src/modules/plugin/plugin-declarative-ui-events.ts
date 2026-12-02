import {
  COREBOX_PLUGIN_UI_CHANNELS,
  coreBoxPluginFormSubmitEvent,
  coreBoxPluginUiStateEvent,
  PLUGIN_PREFERENCES_CHANNELS,
  pluginPreferencesCheckRequiredEvent,
  pluginPreferencesGetSchemaEvent,
  pluginPreferencesOpenEvent,
  pluginPreferencesSaveEvent
} from '../../../../shared/plugin-declarative-ui'

export type {
  CoreBoxPluginFormSubmitRequest,
  CoreBoxPluginFormSubmitResponse,
  CoreBoxPluginUiStatePayload,
  PluginMenuBarStatusEntry,
  PluginPreferenceResolvedValues,
  PluginPreferencesCheckRequiredRequest,
  PluginPreferencesCheckRequiredResponse,
  PluginPreferencesGetSchemaRequest,
  PluginPreferencesGetSchemaResponse,
  PluginPreferencesOpenRequest,
  PluginPreferencesOpenResponse,
  PluginPreferencesSaveRequest,
  PluginPreferencesSaveResponse
} from '../../../../shared/plugin-declarative-ui'

export {
  COREBOX_PLUGIN_UI_CHANNELS,
  coreBoxPluginFormSubmitEvent,
  coreBoxPluginUiStateEvent,
  PLUGIN_PREFERENCES_CHANNELS,
  pluginPreferencesCheckRequiredEvent,
  pluginPreferencesGetSchemaEvent,
  pluginPreferencesOpenEvent,
  pluginPreferencesSaveEvent
}

/** Single-source channel string aliases re-exported from src/shared/plugin-declarative-ui.ts */
export const PLUGIN_PREFERENCES_GET_SCHEMA_CHANNEL = PLUGIN_PREFERENCES_CHANNELS.getSchema
export const PLUGIN_PREFERENCES_SAVE_CHANNEL = PLUGIN_PREFERENCES_CHANNELS.save
export const PLUGIN_PREFERENCES_CHECK_REQUIRED_CHANNEL = PLUGIN_PREFERENCES_CHANNELS.checkRequired
export const PLUGIN_PREFERENCES_OPEN_CHANNEL = PLUGIN_PREFERENCES_CHANNELS.open
export const COREBOX_PLUGIN_UI_STATE_CHANNEL = COREBOX_PLUGIN_UI_CHANNELS.state
export const COREBOX_PLUGIN_UI_FORM_SUBMIT_CHANNEL = COREBOX_PLUGIN_UI_CHANNELS.formSubmit

/** Backward-compatible renderer alias for coreBoxPluginFormSubmitEvent */
export const coreBoxPluginUiFormSubmitEvent = coreBoxPluginFormSubmitEvent
