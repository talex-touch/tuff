import type { BuiltinDomainCatalogDeps } from '../ai/unified-tool-catalog'
import type { BuiltinDomainMcpDispatchersDeps } from '../mcp-host/orchestrator-mcp-tools'
import process from 'node:process'
import { DevOpsPreferencesStore } from '../ai/devops/devops-preflight-service'
import { GitForgeService, GitHubForgeHttpClient } from '../ai/devops/git-forge-service'
import { GitHubIssueTrackerClient, IssueTrackerService } from '../ai/devops/issue-tracker-service'
import { PrGuideService } from '../ai/devops/pr-guide-service'
import { PrWatchCoordinator } from '../ai/devops/pr-watch-coordinator'
import { AttachmentStagingService } from '../ai/intelligence-ui/attachment-staging-service'
import { DeviceSimulatorManager } from '../ai/intelligence-ui/device-simulator-manager'
import type { HtmlPreviewService } from '../ai/intelligence-ui/html-preview-service'
import type { PreviewTabManager } from '../ai/intelligence-ui/preview-tab-manager'
import { IntelligenceUiThemeService } from '../ai/intelligence-ui/theme-service'
import { CrossStackDiagnosticsService } from '../ai/tuffer-miko/lifecycle-diagnostics'
import { FederatedSkillCatalog } from '../ai/tuffer-miko/memory-skills-mcp-sync'
import { registerBuiltinDomainCatalogTools } from '../ai/unified-tool-catalog'
import { registerBuiltinDomainMcpTools } from '../mcp-host/orchestrator-mcp-tools'
import {
  RequestSecretBroker,
  type RequestSecretPromptHandler
} from '../secret-vault/request-secret'
import { SecretVaultError, SecretVaultErrorCode } from '../secret-vault/types'

export interface ProductionDomainRuntimeWiringOptions {
  readonly resolveGithubToken?: () => Promise<string | null>
  readonly resolveDefaultCwd?: () => string
  readonly htmlPreview?: HtmlPreviewService
  readonly previewTabs?: PreviewTabManager
  readonly promptSecretHandler?: RequestSecretPromptHandler
  readonly resolveVaultSecret?: (
    keyName: string,
    reason: string,
    signal?: AbortSignal
  ) => Promise<string>
  readonly isVaultKillSwitchActive?: () => boolean
  readonly onPrWatchWake?: (event: {
    threadId: string
    reason: string
    summary: string
  }) => void | Promise<void>
}

export interface WiredProductionDomainRuntimes {
  readonly services: {
    readonly devices: DeviceSimulatorManager
    readonly themes: IntelligenceUiThemeService
    readonly attachments: AttachmentStagingService
    readonly forgeService: GitForgeService
    readonly watchCoordinator: PrWatchCoordinator
    readonly guideService: PrGuideService
    readonly issueService: IssueTrackerService
    readonly preferencesStore: DevOpsPreferencesStore
    readonly diagnostics: CrossStackDiagnosticsService
    readonly skillCatalog: FederatedSkillCatalog
    readonly requestSecretBroker: RequestSecretBroker
  }
  readonly dispose: () => void
}

/**
 * Instantiates and registers all 4 production domain MCP & UnifiedToolCatalog tool packs
 * (`intelligence-ui`, `tuffer-miko`, `devops`, `secret-vault`) synchronously with zero
 * startup I/O awaits, and returns a single `dispose()` tearing down registrations and timers.
 */
export function wireProductionDomainToolRuntimes(
  options: ProductionDomainRuntimeWiringOptions = {}
): WiredProductionDomainRuntimes {
  const devices = new DeviceSimulatorManager()
  const themes = new IntelligenceUiThemeService()
  const attachments = new AttachmentStagingService()

  const resolveToken =
    options.resolveGithubToken ??
    (async () => {
      const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim() || ''
      return token || null
    })

  const forgeClient = new GitHubForgeHttpClient({ resolveToken })
  const forgeService = new GitForgeService({ client: forgeClient })
  const watchCoordinator = new PrWatchCoordinator({
    forgeService,
    onWake: async (events) => {
      for (const event of events) {
        await options.onPrWatchWake?.({
          threadId: event.threadId,
          reason: event.kind,
          summary: event.summary
        })
      }
    }
  })
  const guideService = new PrGuideService({ forgeService })
  const issueClient = new GitHubIssueTrackerClient({ resolveToken })
  const issueService = new IssueTrackerService({ client: issueClient })
  const preferencesStore = new DevOpsPreferencesStore()

  const diagnostics = new CrossStackDiagnosticsService()
  const skillCatalog = new FederatedSkillCatalog()
  let imPaused = false
  let imPauseReason: string | undefined

  const promptHandler: RequestSecretPromptHandler =
    options.promptSecretHandler ??
    (async () => {
      throw new SecretVaultError(
        SecretVaultErrorCode.PromptUnavailable,
        'Desktop Secret Vault interactive prompt window is not attached.'
      )
    })

  const requestSecretBroker = new RequestSecretBroker({
    promptHandler,
    isKillSwitchActive: options.isVaultKillSwitchActive ?? (() => false)
  })

  const resolveVaultSecret =
    options.resolveVaultSecret ??
    (async (keyName: string) => {
      throw new SecretVaultError(
        SecretVaultErrorCode.MasterLocked,
        `Secret Vault runtime secret resolver is locked or unavailable for "${keyName}".`
      )
    })

  const sharedDeps: BuiltinDomainMcpDispatchersDeps & BuiltinDomainCatalogDeps = {
    intelligenceUi: {
      ...(options.htmlPreview ? { htmlPreview: options.htmlPreview } : {}),
      ...(options.previewTabs ? { previewTabs: options.previewTabs } : {}),
      devices,
      themes,
      attachments,
      defaultWorkspaceRoot: options.resolveDefaultCwd?.()
    },
    tufferMiko: {
      getStatus: ({ includeChannels }) => ({
        connected: false,
        imPaused,
        ...(imPauseReason ? { imPauseReason } : {}),
        ...(includeChannels !== false ? { activeChannels: [] } : {})
      }),
      getTrace: ({ correlationId }) => {
        const trace = diagnostics.getTrace(correlationId)
        return trace ? (trace as unknown as Record<string, unknown>) : null
      },
      syncMemory: async ({ scopeRef }) => ({
        scopeRef,
        synced: false,
        reason: 'Dream memory workspace directory is not paired yet.'
      }),
      listFederatedSkills: async ({ onlyApproved }) => {
        const scanned = await skillCatalog.scan({ roots: [] })
        const filtered = onlyApproved
          ? scanned.entries.filter((entry) => entry.enabled && entry.approvalStatus === 'approved')
          : scanned.entries
        return { skills: filtered, total: filtered.length }
      },
      setImPaused: async ({ paused, reason }) => {
        imPaused = paused
        imPauseReason = paused ? reason : undefined
        return { paused: imPaused, ...(imPauseReason ? { reason: imPauseReason } : {}) }
      }
    },
    devops: {
      forgeService,
      watchCoordinator,
      guideService,
      issueService,
      preferencesStore,
      getDefaultContext: () => ({
        threadId: 'default',
        cwd: options.resolveDefaultCwd?.() ?? process.cwd(),
        caller: {
          isHostOrFullAccess: false
        }
      })
    },
    secretVault: {
      requestSecretBroker,
      httpProxyDeps: {
        resolveSecret: resolveVaultSecret,
        isKillSwitchActive: options.isVaultKillSwitchActive ?? (() => false)
      }
    }
  }

  const disposeMcp = registerBuiltinDomainMcpTools(sharedDeps)
  let disposeCatalog: () => void
  try {
    disposeCatalog = registerBuiltinDomainCatalogTools(sharedDeps)
  } catch (error) {
    disposeMcp()
    throw error
  }

  let disposed = false
  return {
    services: {
      devices,
      themes,
      attachments,
      forgeService,
      watchCoordinator,
      guideService,
      issueService,
      preferencesStore,
      diagnostics,
      skillCatalog,
      requestSecretBroker
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      disposeCatalog()
      disposeMcp()
      watchCoordinator.dispose()
      void requestSecretBroker.purgeAll()
      attachments.dispose()
    }
  }
}
