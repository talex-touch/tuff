import type { ChildProcess } from 'node:child_process'
import type {
  AcpConfigOption,
  AcpMcpServerConfig,
  AcpSessionLoadParams,
  AcpSessionModeState,
  OmpAcpSpawnOptions,
  OmpSessionCreateOptions,
} from './types'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { AcpClient, AcpSession, DEFAULT_ACP_CLIENT_INFO } from '../acp/acp-client'
import { buildSpawnEnv } from '../acp/process-utils'

export class OmpAcpSession extends AcpSession {
  constructor(
    sessionId: string,
    client: OmpAcpClient,
    configOptions: AcpConfigOption[] = [],
    modes?: AcpSessionModeState,
    supportsSteering?: boolean,
  ) {
    super(sessionId, client, configOptions, modes, supportsSteering)
  }
}

export class OmpAcpClient extends AcpClient {
  constructor(proc: ChildProcess) {
    super(proc, { label: 'OMP ACP' })
  }

  protected override createSessionInstance(
    sessionId: string,
    configOptions: AcpConfigOption[],
    modes?: AcpSessionModeState,
    supportsSteering?: boolean,
  ): OmpAcpSession {
    return new OmpAcpSession(sessionId, this, configOptions, modes, supportsSteering)
  }

  override async loadSession(
    sessionId: string,
    cwd: string,
    mcpServers?: AcpMcpServerConfig[],
  ): Promise<OmpAcpSession>
  override async loadSession(
    options: AcpSessionLoadParams & { model?: string, reasoningEffort?: string },
  ): Promise<OmpAcpSession>
  override async loadSession(
    sessionIdOrOptions:
      | string
      | (AcpSessionLoadParams & { model?: string, reasoningEffort?: string }),
    cwd?: string,
    mcpServers?: AcpMcpServerConfig[],
  ): Promise<OmpAcpSession> {
    if (typeof sessionIdOrOptions === 'string') {
      return (await super.loadSession(sessionIdOrOptions, cwd || process.cwd(), mcpServers)) as OmpAcpSession
    }
    return (await super.loadSession(sessionIdOrOptions)) as OmpAcpSession
  }

  override async createSession(options: OmpSessionCreateOptions = {}): Promise<OmpAcpSession> {
    return (await super.createSession(options)) as OmpAcpSession
  }

  static override async spawn(options: OmpAcpSpawnOptions = {}): Promise<OmpAcpClient> {
    const executable = options.executablePath || 'omp'
    const extraArgs = options.args ?? []
    const args = extraArgs[0] === 'acp' ? [...extraArgs] : ['acp', ...extraArgs]
    const proc = spawn(executable, args, {
      cwd: options.cwd || process.cwd(),
      env: buildSpawnEnv(options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const client = new OmpAcpClient(proc)
    if (options.onRequest) {
      client.setRequestHandler(options.onRequest)
    }
    if (options.onPermission) {
      client.setPermissionHandler(options.onPermission)
    }
    try {
      await client.initialize(
        options.clientInfo || options.protocolVersion !== undefined
          ? {
              clientInfo: options.clientInfo ?? DEFAULT_ACP_CLIENT_INFO,
              ...(options.protocolVersion !== undefined
                ? { protocolVersion: options.protocolVersion }
                : {}),
              ...(options.clientCapabilities !== undefined
                ? { clientCapabilities: options.clientCapabilities }
                : {}),
            }
          : undefined,
        options.initTimeoutMs,
        options.clientCapabilities,
      )
      return client
    }
    catch (error) {
      await client.close().catch(() => undefined)
      throw error
    }
  }
}
