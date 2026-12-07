import { PollingService } from '@talex-touch/utils/common/utils/polling'
import type { AppSetting } from '@talex-touch/utils/common/storage/entity/app-settings'
import { isBetaFeatureEnabled } from '../../shared/beta-features'
import { createLogger } from '../utils/logger'

const lazyGuardLog = createLogger('StartupLazyGuard')

export type OptInFeatureId =
  | 'browserWorkspace'
  | 'screenshot'
  | 'voiceDictation'
  | 'omniPanel'
  | 'secretVault'
  | 'mcpHost'
  | 'a2aHost'
  | 'macCalendar'
  | 'macShortcuts'
  | 'quickCamera'
  | 'floatingNotes'

export type StartupLazyViolationKind =
  | 'polling-registered'
  | 'background-timer'
  | 'eager-helper-process'
  | 'renderer-prewarm'

export interface StartupLazyAppSettingsLike {
  betaFeatures?: Partial<AppSetting['betaFeatures']>
  dev?: { advancedSettings?: unknown } | null
  voiceInput?: { enabled?: unknown } | null
}

export interface StartupLazySettingsContext {
  appSettings?: StartupLazyAppSettingsLike | null
  mcpHost?: { enabled?: boolean } | null
  a2aHost?: { enabled?: boolean } | null
  macCalendar?: { enabled?: boolean; showInMenuBar?: boolean } | null
  macShortcuts?: { enabled?: boolean } | null
  floatingNotes?: { enabled?: boolean } | null
}

export interface OptInFeatureLazyContract {
  readonly featureId: OptInFeatureId
  readonly moduleNames: readonly string[]
  readonly defaultEnabled: boolean
  readonly forbiddenPollingTaskIds: readonly string[]
  readonly allowBackgroundTimersWhenDisabled: false
  readonly allowPollingWhenDisabled: false
  readonly allowEagerHelperWhenDisabled: false
  readonly allowRendererPrewarmWhenDisabled: false
  readonly resolveEnabled: (context: StartupLazySettingsContext) => boolean
}

export interface OptInFeatureStartupDecision {
  featureId: OptInFeatureId
  enabled: boolean
  allowBackgroundTimers: boolean
  allowPolling: boolean
  allowEagerHelper: boolean
  allowRendererPrewarm: boolean
  reason: string
}

export interface StartupLazyRuntimeSnapshot {
  isPollingTaskRegistered?: (taskId: string) => boolean
  activeBackgroundTimersByFeature?: Partial<Record<OptInFeatureId, number>>
  activeHelperProcessesByFeature?: Partial<Record<OptInFeatureId, readonly string[]>>
  prewarmedWindowsByFeature?: Partial<Record<OptInFeatureId, readonly string[]>>
}

export interface StartupLazyViolation {
  featureId: OptInFeatureId
  kind: StartupLazyViolationKind
  detail: string
}

export interface StartupLazyAuditReport {
  passed: boolean
  auditedAt: number
  disabledFeatures: OptInFeatureId[]
  enabledFeatures: OptInFeatureId[]
  violations: StartupLazyViolation[]
}

function isVoiceEnabled(context: StartupLazySettingsContext): boolean {
  const settings = context.appSettings
  if (!settings) return false
  const voiceInputEnabled =
    (settings as { voiceInput?: { enabled?: unknown } }).voiceInput?.enabled === true
  return (
    voiceInputEnabled ||
    isBetaFeatureEnabled(settings, 'voiceDictation') ||
    isBetaFeatureEnabled(settings, 'voiceQuickEdit')
  )
}

/**
 * Canonical startup lazy-load contract for every optional / Beta feature in CoreApp (#20).
 *
 * Every feature listed here MUST allocate:
 * - ZERO background timers (`setInterval` / `setTimeout`),
 * - ZERO `PollingService` tasks,
 * - ZERO eager helper subprocesses or local listeners, and
 * - ZERO hidden renderer pre-warming windows
 * while disabled.
 */
export const OPT_IN_FEATURE_LAZY_CONTRACTS: Readonly<
  Record<OptInFeatureId, OptInFeatureLazyContract>
> = Object.freeze({
  browserWorkspace: {
    featureId: 'browserWorkspace',
    moduleNames: ['Browser', 'BrowserConnection'],
    defaultEnabled: true,
    forbiddenPollingTaskIds: ['browser.workspace.poll', 'browser-connection.poll'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: (ctx) => isBetaFeatureEnabled(ctx.appSettings, 'browserWorkspace')
  },
  screenshot: {
    featureId: 'screenshot',
    moduleNames: ['ScreenshotSessionModule'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['screenshot.poll', 'screenshot-session.cleanup'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: (ctx) => isBetaFeatureEnabled(ctx.appSettings, 'screenshot')
  },
  voiceDictation: {
    featureId: 'voiceDictation',
    moduleNames: ['Voice', 'Assistant'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['voice-records.retention-cleanup'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: isVoiceEnabled
  },
  omniPanel: {
    featureId: 'omniPanel',
    moduleNames: ['OmniPanel'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['omni-panel.poll'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: (ctx) => isBetaFeatureEnabled(ctx.appSettings, 'omniPanel')
  },
  secretVault: {
    featureId: 'secretVault',
    moduleNames: ['SecretVault'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['secret-vault.poll'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: (ctx) => isBetaFeatureEnabled(ctx.appSettings, 'secretVault')
  },
  mcpHost: {
    featureId: 'mcpHost',
    moduleNames: ['McpHost'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['mcp-host.poll'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: (ctx) => ctx.mcpHost?.enabled === true
  },
  a2aHost: {
    featureId: 'a2aHost',
    moduleNames: ['A2AHost'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['a2a-host.poll'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: (ctx) => ctx.a2aHost?.enabled === true
  },
  macCalendar: {
    featureId: 'macCalendar',
    moduleNames: ['MacCalendar'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['mac-calendar.refresh', 'mac-calendar.tray-summary'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: (ctx) => ctx.macCalendar?.enabled === true
  },
  macShortcuts: {
    featureId: 'macShortcuts',
    moduleNames: ['MacShortcuts'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['mac-shortcuts.refresh'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: (ctx) => ctx.macShortcuts?.enabled === true
  },
  quickCamera: {
    featureId: 'quickCamera',
    moduleNames: ['QuickCamera'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['quick-camera.poll'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    // Quick Camera is strictly on-demand: never active during startup even when available.
    resolveEnabled: () => false
  },
  floatingNotes: {
    featureId: 'floatingNotes',
    moduleNames: ['FloatingNotes'],
    defaultEnabled: false,
    forbiddenPollingTaskIds: ['floating-notes.autosave', 'floating-notes.sync'],
    allowBackgroundTimersWhenDisabled: false,
    allowPollingWhenDisabled: false,
    allowEagerHelperWhenDisabled: false,
    allowRendererPrewarmWhenDisabled: false,
    resolveEnabled: (ctx) => ctx.floatingNotes?.enabled === true
  }
})

export function evaluateOptInFeatureStartup(
  featureId: OptInFeatureId,
  context: StartupLazySettingsContext
): OptInFeatureStartupDecision {
  const contract = OPT_IN_FEATURE_LAZY_CONTRACTS[featureId]
  const enabled = contract.resolveEnabled(context)
  if (!enabled) {
    return {
      featureId,
      enabled: false,
      allowBackgroundTimers: false,
      allowPolling: false,
      allowEagerHelper: false,
      allowRendererPrewarm: false,
      reason: `Feature '${featureId}' is disabled at startup; zero background allocation allowed.`
    }
  }
  return {
    featureId,
    enabled: true,
    allowBackgroundTimers: true,
    allowPolling: true,
    allowEagerHelper: true,
    // Even enabled optional surfaces must open on demand instead of pre-warming hidden renderers.
    allowRendererPrewarm: false,
    reason: `Feature '${featureId}' is explicitly enabled; renderer windows remain on-demand.`
  }
}

export function shouldAllowOptionalModuleBackgroundWork(
  featureId: OptInFeatureId,
  context: StartupLazySettingsContext
): boolean {
  return evaluateOptInFeatureStartup(featureId, context).allowBackgroundTimers
}

export class StartupLazyGuard {
  private lastReport: StartupLazyAuditReport | null = null

  getLastReport(): StartupLazyAuditReport | null {
    return this.lastReport
  }

  auditAfterBootstrap(
    settingsContext: StartupLazySettingsContext,
    runtime: StartupLazyRuntimeSnapshot = {}
  ): StartupLazyAuditReport {
    const isPollingRegistered =
      runtime.isPollingTaskRegistered ??
      ((taskId: string) => {
        try {
          return PollingService.getInstance().isRegistered(taskId)
        } catch {
          return false
        }
      })

    const disabledFeatures: OptInFeatureId[] = []
    const enabledFeatures: OptInFeatureId[] = []
    const violations: StartupLazyViolation[] = []

    const featureIds = Object.keys(OPT_IN_FEATURE_LAZY_CONTRACTS) as OptInFeatureId[]
    for (const featureId of featureIds) {
      const contract = OPT_IN_FEATURE_LAZY_CONTRACTS[featureId]
      const decision = evaluateOptInFeatureStartup(featureId, settingsContext)
      if (decision.enabled) {
        enabledFeatures.push(featureId)
      } else {
        disabledFeatures.push(featureId)

        for (const taskId of contract.forbiddenPollingTaskIds) {
          if (isPollingRegistered(taskId)) {
            violations.push({
              featureId,
              kind: 'polling-registered',
              detail: `Polling task '${taskId}' registered while '${featureId}' is disabled`
            })
          }
        }

        const timerCount = runtime.activeBackgroundTimersByFeature?.[featureId] ?? 0
        if (timerCount > 0) {
          violations.push({
            featureId,
            kind: 'background-timer',
            detail: `${timerCount} active background timer(s) while '${featureId}' is disabled`
          })
        }

        const helpers = runtime.activeHelperProcessesByFeature?.[featureId] ?? []
        for (const helperName of helpers) {
          violations.push({
            featureId,
            kind: 'eager-helper-process',
            detail: `Helper process '${helperName}' started while '${featureId}' is disabled`
          })
        }
      }

      // Renderer pre-warming is disallowed for all optional/on-demand surfaces (CoreBox is the sole prewarmed window).
      const prewarmed = runtime.prewarmedWindowsByFeature?.[featureId] ?? []
      for (const windowLabel of prewarmed) {
        violations.push({
          featureId,
          kind: 'renderer-prewarm',
          detail: `Hidden renderer '${windowLabel}' pre-warmed for optional feature '${featureId}'`
        })
      }
    }

    const report: StartupLazyAuditReport = {
      passed: violations.length === 0,
      auditedAt: Date.now(),
      disabledFeatures,
      enabledFeatures,
      violations
    }
    this.lastReport = report

    if (!report.passed) {
      lazyGuardLog.warn('Startup lazy-load discipline violation(s) detected', {
        meta: {
          violationCount: report.violations.length,
          violations: report.violations
            .map((v) => `${v.featureId}:${v.kind}:${v.detail}`)
            .join('; ')
        }
      })
    }

    return report
  }
}

export const startupLazyGuard = new StartupLazyGuard()
