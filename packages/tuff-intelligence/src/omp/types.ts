import type {
  AcpAvailableCommand,
  AcpConfigOption,
  AcpPlanEntry,
  AcpPromptStreamOptions,
  AcpSessionCreateOptions,
  AcpSessionModeState,
  AcpSpawnOptions,
  AcpUsageUpdate,
  CliRuntimeToolCall,
} from '../acp/types'

export type {
  AcpAgentInfo,
  AcpAvailableCommand,
  AcpAvailableCommandInput,
  AcpClientCapabilities,
  AcpClientCapabilityMethod,
  AcpClientFsCapabilities,
  AcpClientInfo,
  AcpConfigOption,
  AcpFsReadTextFileParams,
  AcpFsReadTextFileResult,
  AcpFsWriteTextFileParams,
  AcpFsWriteTextFileResult,
  AcpInitializeParams,
  AcpInitializeResult,
  AcpKeyValueHeader,
  AcpMcpServerConfig,
  AcpPermissionOption,
  AcpPermissionRequestParams,
  AcpPermissionRequestResult,
  AcpPlanEntry,
  AcpPromptContent,
  AcpPromptResult,
  AcpPromptStreamOptions,
  AcpServerRequestHandler,
  AcpSessionCreateOptions,
  AcpSessionLoadParams,
  AcpSessionLoadResult,
  AcpSessionMode,
  AcpSessionModeState,
  AcpSessionNewParams,
  AcpSessionNewResult,
  AcpSessionPromptParams,
  AcpSessionUpdateNotification,
  AcpSessionUpdateType,
  AcpSetConfigOptionParams,
  AcpSetConfigOptionResult,
  AcpSpawnOptions,
  AcpTerminalCreateParams,
  AcpTerminalCreateResult,
  AcpTerminalEnvVar,
  AcpTerminalExitStatus,
  AcpTerminalKillParams,
  AcpTerminalKillResult,
  AcpTerminalOutputParams,
  AcpTerminalOutputResult,
  AcpTerminalReleaseParams,
  AcpTerminalReleaseResult,
  AcpTerminalWaitForExitParams,
  AcpTerminalWaitForExitResult,
  AcpUsageUpdate,
} from '../acp/types'

export type OmpStreamToolCall = CliRuntimeToolCall

export interface OmpStreamEvent {
  type:
    | 'thinking'
    | 'delta'
    | 'usage'
    | 'tool_call'
    | 'tool_result'
    | 'config_option_update'
    | 'current_mode_update'
    | 'available_commands_update'
    | 'plan'
    | 'status'
  text?: string
  status?: string
  usage?: AcpUsageUpdate
  toolCall?: OmpStreamToolCall
  configOptions?: AcpConfigOption[]
  currentModeId?: string
  modes?: AcpSessionModeState
  availableCommands?: AcpAvailableCommand[]
  entries?: AcpPlanEntry[]
  raw?: unknown
}

export interface OmpAcpSpawnOptions extends Omit<AcpSpawnOptions, 'executablePath'> {
  executablePath?: string
}

export type OmpPromptStreamOptions = AcpPromptStreamOptions

export type OmpSessionCreateOptions = AcpSessionCreateOptions
