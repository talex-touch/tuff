import { beforeEach, describe, expect, it } from 'vitest'
import {
  IntelligenceProviderType,
  type IntelligenceInvokeOptions,
  type IntelligenceProviderConfig
} from '@talex-touch/tuff-intelligence'
import {
  AdaptiveProviderScorer,
  adaptiveProviderScorer,
  DefaultStrategyManager,
  strategyManager
} from './intelligence-strategy-manager'
import { TURN_TRACE_SCHEMA_VERSION, type TurnWaterfallTrace } from './turn-waterfall-trace'

const providers: IntelligenceProviderConfig[] = [
  {
    id: 'provider-third',
    type: IntelligenceProviderType.LOCAL,
    name: 'Third priority provider',
    enabled: true,
    priority: 30,
    models: [{ id: 'third-model' }]
  },
  {
    id: 'provider-first',
    type: IntelligenceProviderType.LOCAL,
    name: 'First priority provider',
    enabled: true,
    priority: 10,
    models: [{ id: 'first-model' }]
  },
  {
    id: 'provider-second',
    type: IntelligenceProviderType.LOCAL,
    name: 'Second priority provider',
    enabled: true,
    priority: 20,
    models: [{ id: 'second-model' }]
  }
]

async function selectProvider(
  capabilityId: string,
  options: IntelligenceInvokeOptions = {}
): Promise<string> {
  const result = await strategyManager.select({
    capabilityId,
    options,
    availableProviders: providers
  })

  return result.selectedProvider.id
}

describe('intelligence strategy manager', () => {
  beforeEach(() => {
    adaptiveProviderScorer.reset()
    strategyManager.setDefaultStrategy('adaptive-default')
  })

  it('rotates same-capability selections through providers in ascending priority order', async () => {
    strategyManager.setDefaultStrategy('round-robin')

    const selectedProviderIds: string[] = []
    for (let index = 0; index < 4; index += 1) {
      selectedProviderIds.push(await selectProvider('strategy-test.round-robin-default'))
    }

    expect(selectedProviderIds).toEqual([
      'provider-first',
      'provider-second',
      'provider-third',
      'provider-first'
    ])
  })

  it('uses a per-call round-robin strategy instead of the configured default', async () => {
    strategyManager.setDefaultStrategy('priority')

    const selectedProviderIds: string[] = []
    for (let index = 0; index < 3; index += 1) {
      selectedProviderIds.push(
        await selectProvider('strategy-test.round-robin-override', { strategy: 'round-robin' })
      )
    }

    expect(selectedProviderIds).toEqual(['provider-first', 'provider-second', 'provider-third'])
  })

  it('honors an explicit provider preference before round-robin selection', async () => {
    strategyManager.setDefaultStrategy('round-robin')

    await expect(
      selectProvider('strategy-test.explicit-provider', { preferredProviderId: 'provider-third' })
    ).resolves.toBe('provider-third')
  })

  it('honors a model preference before round-robin selection', async () => {
    strategyManager.setDefaultStrategy('round-robin')

    await expect(
      selectProvider('strategy-test.model-preference', { modelPreference: ['second-model'] })
    ).resolves.toBe('provider-second')
  })

  it('selects Nexus first when Nexus has priority 1 and local CLI has priority 99', async () => {
    const providersWithCli: IntelligenceProviderConfig[] = [
      {
        id: 'pi-cli-default',
        type: IntelligenceProviderType.LOCAL,
        name: 'Pi (local CLI)',
        enabled: true,
        priority: 99
      },
      {
        id: 'tuff-nexus-default',
        type: IntelligenceProviderType.CUSTOM,
        name: 'Tuff Nexus',
        enabled: true,
        priority: 1
      }
    ]

    const result = await strategyManager.select({
      capabilityId: 'text.chat',
      options: {},
      availableProviders: providersWithCli
    })

    expect(result.selectedProvider.id).toBe('tuff-nexus-default')
  })

  it('selects local CLI first when user reordered capability so CLI is priority 1', async () => {
    const reorderedProviders: IntelligenceProviderConfig[] = [
      {
        id: 'tuff-nexus-default',
        type: IntelligenceProviderType.CUSTOM,
        name: 'Tuff Nexus',
        enabled: true,
        priority: 2
      },
      {
        id: 'pi-cli-default',
        type: IntelligenceProviderType.LOCAL,
        name: 'Pi (local CLI)',
        enabled: true,
        priority: 1
      }
    ]

    const result = await strategyManager.select({
      capabilityId: 'text.chat',
      options: {},
      availableProviders: reorderedProviders
    })

    expect(result.selectedProvider.id).toBe('pi-cli-default')
  })

  it('never cascades through multiple local CLI providers in fallback list', async () => {
    const cliProviders: IntelligenceProviderConfig[] = [
      {
        id: 'omp-cli',
        type: IntelligenceProviderType.LOCAL,
        name: 'OMP (local CLI)',
        enabled: true,
        priority: 1,
        metadata: { isLocalCli: true }
      },
      {
        id: 'pi-cli-default',
        type: IntelligenceProviderType.LOCAL,
        name: 'Pi (local CLI)',
        enabled: true,
        priority: 2,
        metadata: { isLocalCli: true }
      },
      {
        id: 'codex-cli',
        type: IntelligenceProviderType.LOCAL,
        name: 'Codex (local CLI)',
        enabled: true,
        priority: 3,
        metadata: { isLocalCli: true }
      },
      {
        id: 'openai-default',
        type: IntelligenceProviderType.OPENAI,
        name: 'OpenAI',
        enabled: true,
        priority: 4
      }
    ]

    const result = await strategyManager.select({
      capabilityId: 'text.chat',
      options: {},
      availableProviders: cliProviders
    })

    expect(result.selectedProvider.id).toBe('omp-cli')
    // pi-cli-default and codex-cli are local CLIs and must not be in the fallback list after omp-cli
    expect(result.fallbackProviders.map((p) => p.id)).toEqual(['openai-default'])
  })

  it('demotes a degraded API endpoint within 3 failures (>30% error rate) and recovers via cooldown probe', async () => {
    let clock = 50_000
    const scorer = new AdaptiveProviderScorer({
      now: () => clock,
      circuitErrorRateThreshold: 0.3,
      circuitMinFailures: 3,
      circuitCooldownMs: 20_000
    })
    const manager = new DefaultStrategyManager(scorer)

    const endpoints: IntelligenceProviderConfig[] = [
      {
        id: 'api-primary',
        type: IntelligenceProviderType.OPENAI,
        name: 'Primary API',
        enabled: true,
        priority: 1
      },
      {
        id: 'api-backup',
        type: IntelligenceProviderType.ANTHROPIC,
        name: 'Backup API',
        enabled: true,
        priority: 2
      }
    ]

    // Baseline healthy backup + 3 failures on primary
    scorer.recordOutcome({ providerId: 'api-backup', ok: true, ttftMs: 180, cacheHitRate: 0.85 })
    for (let i = 0; i < 3; i += 1) {
      scorer.recordOutcome({
        providerId: 'api-primary',
        ok: false,
        ttftMs: 4200,
        cacheHitRate: 0.2
      })
    }

    expect(scorer.getMetrics('api-primary').circuitState).toBe('open')

    const duringOutage = await manager.select({
      capabilityId: 'text.chat',
      options: {},
      availableProviders: endpoints
    })
    expect(duringOutage.selectedProvider.id).toBe('api-backup')
    expect(duringOutage.fallbackProviders.map((p) => p.id)).toEqual(['api-primary'])

    // Explicit preference STILL overrides adaptive demotion
    const explicit = await manager.select({
      capabilityId: 'text.chat',
      options: { preferredProviderId: 'api-primary' },
      availableProviders: endpoints
    })
    expect(explicit.selectedProvider.id).toBe('api-primary')

    // After cooldown expires, primary enters half-open and gets probed
    clock += 20_001
    expect(scorer.getMetrics('api-primary').circuitState).toBe('half-open')
    const probeSelection = await manager.select({
      capabilityId: 'text.chat',
      options: {},
      availableProviders: endpoints
    })
    expect(probeSelection.selectedProvider.id).toBe('api-primary')

    // Recording healthy probe outcome closes the circuit and restores primary
    scorer.recordOutcome({ providerId: 'api-primary', ok: true, ttftMs: 140, cacheHitRate: 0.92 })
    expect(scorer.getMetrics('api-primary').circuitState).toBe('closed')
  })

  it('uses Layer 1 TurnWaterfallTrace telemetry and Layer 4 Pareto priors to prefer faster cost-efficient endpoints', async () => {
    let clock = 200_000
    const scorer = new AdaptiveProviderScorer({ now: () => clock })
    const manager = new DefaultStrategyManager(scorer)

    const slowTrace: TurnWaterfallTrace = {
      schemaVersion: TURN_TRACE_SCHEMA_VERSION,
      turnId: 'trace-slow',
      conversationIdHash: 'aaaaaaaaaaaaaaaa',
      executor: 'pi',
      provider: 'endpoint-slow',
      model: 'model-a',
      status: 'completed',
      errorCode: null,
      recovered: false,
      startedAt: clock - 4000,
      endedAt: clock - 100,
      admitMs: 5,
      contextPrepMs: 20,
      runtimeReadyMs: 10,
      warmPoolHit: true,
      ttftMs: 3800,
      totalMs: 3900,
      approvalWaitMs: 0,
      modelSteps: 1,
      toolCallCount: 0,
      steps: [],
      mainLoopLagMaxMs: 10,
      coalescedFrames: 5,
      rawDeltas: 20,
      persistFlushCount: 1,
      persistMaxMs: 5
    }
    const fastTrace: TurnWaterfallTrace = {
      ...slowTrace,
      turnId: 'trace-fast',
      provider: 'endpoint-fast',
      ttftMs: 180,
      totalMs: 600
    }
    expect(scorer.ingestTurnTraces([slowTrace, fastTrace])).toBe(2)
    scorer.ingestParetoReport({
      harnesses: [
        {
          provider: 'endpoint-fast',
          passAt1: 0.92,
          costPerPassUsd: 0.04,
          isParetoFrontier: true
        },
        {
          provider: 'endpoint-slow',
          passAt1: 0.75,
          costPerPassUsd: 0.25,
          isParetoFrontier: false
        }
      ]
    })

    const selection = await manager.select({
      capabilityId: 'text.chat',
      options: {},
      availableProviders: [
        {
          id: 'endpoint-slow',
          type: IntelligenceProviderType.OPENAI,
          name: 'Slow Endpoint',
          enabled: true,
          priority: 1
        },
        {
          id: 'endpoint-fast',
          type: IntelligenceProviderType.ANTHROPIC,
          name: 'Fast Pareto Endpoint',
          enabled: true,
          priority: 2
        }
      ]
    })

    expect(selection.selectedProvider.id).toBe('endpoint-fast')
  })

  it('strictly preserves scheduler-decides-executor invariant: never promotes a local CLI over a degraded API endpoint', async () => {
    const scorer = new AdaptiveProviderScorer()
    const manager = new DefaultStrategyManager(scorer)

    for (let i = 0; i < 5; i += 1) {
      scorer.recordOutcome({ providerId: 'openai-primary', ok: false, ttftMs: 5000 })
    }
    scorer.recordOutcome({ providerId: 'codex-cli', ok: true, ttftMs: 100, cacheHitRate: 0.99 })

    const selection = await manager.select({
      capabilityId: 'text.chat',
      options: {},
      availableProviders: [
        {
          id: 'openai-primary',
          type: IntelligenceProviderType.OPENAI,
          name: 'OpenAI API',
          enabled: true,
          priority: 1
        },
        {
          id: 'codex-cli',
          type: IntelligenceProviderType.LOCAL,
          name: 'Codex CLI',
          enabled: true,
          priority: 2,
          metadata: { isLocalCli: true }
        }
      ]
    })

    // Must NOT implicitly switch an API task onto a third-party CLI binary
    expect(selection.selectedProvider.id).toBe('openai-primary')
  })
})
