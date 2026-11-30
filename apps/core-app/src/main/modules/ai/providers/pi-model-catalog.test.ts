import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IntelligenceProviderType } from '@talex-touch/utils/types/intelligence'
import { resolveEffectiveModel } from '@talex-touch/utils/intelligence/model-binding'
import { planReasoningEffortForSupport } from '@talex-touch/utils/intelligence/reasoning-effort'
import {
  listClaudeCliModels,
  listCodexCliModels,
  listOmpCliModels,
  listPiCliModels,
  readOmpCliModelCatalog,
  resetCliModelCatalogCache,
  resetPiModelCatalogCache
} from './pi-model-catalog'

/**
 * Real directories on purpose: the module's whole job is reading files pi
 * owns, and a stubbed fs would only test the stub (the same stance as
 * skill-local-sources.test.ts).
 */

const mocks = vi.hoisted(() => ({
  warn: vi.fn()
}))

vi.mock('../../../utils/logger', () => ({
  createLogger: () => ({
    child: () => ({ info: vi.fn(), warn: mocks.warn, error: vi.fn(), debug: vi.fn() })
  })
}))

/** A value that must never escape the module, wherever it rides in the file. */
const FAKE_KEY = 'sk-fake-credential-must-not-leak'

let agentDir: string
let previousAgentDir: string | undefined

/** Distinct mtimes even when writes land in the same millisecond. */
let clock = 1_700_000_000
function writeCatalog(name: string, content: string): void {
  const path = join(agentDir, name)
  writeFileSync(path, content)
  clock += 10
  utimesSync(path, clock, clock)
}

function writeDefaultFixtures(): void {
  writeCatalog(
    'models.json',
    JSON.stringify({
      providers: {
        Custom: {
          baseUrl: 'https://example.invalid',
          apiKey: FAKE_KEY,
          models: [{ id: 'model-b', name: 'Model B' }, { id: 'model-a' }, { notAnId: true }]
        },
        '': { models: [{ id: 'nameless-provider-model' }] },
        Broken: 'not an object'
      }
    })
  )
  writeCatalog(
    'models-store.json',
    JSON.stringify({
      anthropic: { models: [{ id: 'claude-x' }, { missing: 'id' }], checkedAt: 1 },
      Custom: { models: [{ id: 'model-b' }] }
    })
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  agentDir = mkdtempSync(join(tmpdir(), 'pi-agent-'))
  previousAgentDir = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = agentDir
  resetPiModelCatalogCache()
})

afterEach(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir
  rmSync(agentDir, { recursive: true, force: true })
})

describe('listPiCliModels', () => {
  it('merges both catalogue files into sorted provider/id patterns', () => {
    writeDefaultFixtures()

    expect(listPiCliModels()).toEqual(['anthropic/claude-x', 'Custom/model-a', 'Custom/model-b'])
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  it('lists one pattern once when both files declare it', () => {
    writeDefaultFixtures()

    const duplicates = listPiCliModels().filter((pattern) => pattern === 'Custom/model-b')
    expect(duplicates).toHaveLength(1)
  })

  it('returns nothing for a machine without an agent dir, silently', () => {
    process.env.PI_CODING_AGENT_DIR = join(agentDir, 'does-not-exist')

    expect(listPiCliModels()).toEqual([])
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  it('degrades a corrupt file to an absent source and warns once for the run', () => {
    writeCatalog('models.json', '{ definitely not json')
    writeCatalog('models-store.json', '[1, 2, 3]')

    expect(listPiCliModels()).toEqual([])
    expect(mocks.warn).toHaveBeenCalledTimes(1)

    // Still degraded on the next read, still only the one warning.
    resetPiModelCatalogCacheKeepWarn()
    expect(listPiCliModels()).toEqual([])
    expect(mocks.warn).toHaveBeenCalledTimes(1)
  })

  it('keeps the healthy file when the other is corrupt', () => {
    writeCatalog('models.json', '{ broken')
    writeCatalog('models-store.json', JSON.stringify({ xai: { models: [{ id: 'grok-x' }] } }))

    expect(listPiCliModels()).toEqual(['xai/grok-x'])
  })

  it('serves the memoised list until a file changes on disk', () => {
    writeDefaultFixtures()
    const first = listPiCliModels()
    expect(listPiCliModels()).toBe(first)

    writeCatalog(
      'models-store.json',
      JSON.stringify({ anthropic: { models: [{ id: 'claude-y' }] } })
    )
    expect(listPiCliModels()).toEqual(['anthropic/claude-y', 'Custom/model-a', 'Custom/model-b'])
  })

  it('never lets a credential out — not in patterns, not in warnings', () => {
    writeDefaultFixtures()
    // Provoke the warn path too, with the key riding in the corrupt content.
    writeCatalog('models-store.json', `{"apiKey": "${FAKE_KEY}", "broken": `)

    const serialized = JSON.stringify(listPiCliModels())
    const warnings = mocks.warn.mock.calls.flat().map(String).join('\n')

    expect(serialized).not.toContain(FAKE_KEY)
    expect(warnings).not.toContain(FAKE_KEY)
  })
})

describe('listOmpCliModels', () => {
  it('parses YAML models and prioritizes enabledModels', () => {
    const ompDir = join(agentDir, 'omp')
    process.env.TUFF_OMP_AGENT_DIR = ompDir
    const { mkdirSync } = require('node:fs')
    mkdirSync(ompDir, { recursive: true })
    writeFileSync(
      join(ompDir, 'models.yml'),
      'providers:\n  codex:\n    models:\n      - id: gpt-5.6-luna\n      - id: gpt-5.6-sol\n  cpa:\n    models:\n      - id: grok-4.5\n'
    )
    writeFileSync(join(ompDir, 'config.yml'), 'enabledModels:\n  - codex/gpt-5.6-sol\n')
    resetCliModelCatalogCache()

    const models = listOmpCliModels()
    expect(models).toEqual(['codex/gpt-5.6-sol', 'codex/gpt-5.6-luna', 'cpa/grok-4.5'])
  })

  it('reads thinking.efforts arrays in readOmpCliModelCatalog so max effort is preserved', () => {
    const ompDir = join(agentDir, 'omp-thinking')
    process.env.TUFF_OMP_AGENT_DIR = ompDir
    const { mkdirSync } = require('node:fs')
    mkdirSync(ompDir, { recursive: true })
    writeFileSync(
      join(ompDir, 'models.yml'),
      [
        'providers:',
        '  magpie:',
        '    models:',
        '      - id: office/auto/gpt-6.2-astra',
        '        reasoning: true',
        '        thinking:',
        '          efforts:',
        '            - low',
        '            - medium',
        '            - high',
        '            - xhigh',
        '            - max',
        '          mode: effort',
        '      - id: office/explicit-map',
        '        reasoning: true',
        '        thinkingLevelMap:',
        '          high: high',
        '          max: null',
        '        thinking:',
        '          efforts:',
        '            - low',
        '            - max'
      ].join('\n')
    )
    resetCliModelCatalogCache()

    const catalog = readOmpCliModelCatalog()
    const astraEntry = catalog.get('magpie/office/auto/gpt-6.2-astra')
    expect(astraEntry).toEqual({
      reasoning: true,
      thinkingLevelMap: {
        low: 'low',
        medium: 'medium',
        high: 'high',
        xhigh: 'xhigh',
        max: 'max'
      }
    })
    const effective = resolveEffectiveModel(
      {
        id: 'omp-cli',
        type: IntelligenceProviderType.LOCAL,
        metadata: { origin: 'omp-cli' },
        models: [{ id: 'magpie/office/auto/gpt-6.2-astra' }]
      },
      'magpie/office/auto/gpt-6.2-astra',
      astraEntry
    )
    expect(effective.thinking.levels).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(planReasoningEffortForSupport('max', effective.thinking).decision).toEqual({
      requested: 'max',
      applied: 'max',
      status: 'applied'
    })
    // Explicit thinkingLevelMap takes precedence (preserving explicit null disables)
    expect(catalog.get('magpie/office/explicit-map')).toEqual({
      reasoning: true,
      thinkingLevelMap: {
        high: 'high',
        max: null
      }
    })
  })
})

describe('listCodexCliModels', () => {
  it('reads configured model from config.toml and falls back to standard models when model_catalog_json is absent', () => {
    const codexDir = join(agentDir, 'codex')
    process.env.CODEX_HOME = codexDir
    const { mkdirSync } = require('node:fs')
    mkdirSync(codexDir, { recursive: true })
    writeFileSync(join(codexDir, 'config.toml'), 'model = "gpt-5.5"\n')
    resetCliModelCatalogCache()

    const models = listCodexCliModels()
    expect(models[0]).toBe('gpt-5.5')
    expect(models).toContain('gpt-4o')
  })

  it('reads model_catalog_json from config.toml when present, omits hardcoded fallback, and refreshes on catalog file change', () => {
    const codexDir = join(agentDir, 'codex-catalog')
    process.env.CODEX_HOME = codexDir
    const { mkdirSync } = require('node:fs')
    mkdirSync(codexDir, { recursive: true })
    const catalogPath = join(codexDir, 'custom-models.json')
    writeFileSync(
      catalogPath,
      JSON.stringify({
        models: [
          { slug: 'office/codex/gpt-6.2-astra', visibility: 'list', supported_in_api: true },
          { slug: 'office/codex/gpt-6.2-sol', visibility: 'list', supported_in_api: true },
          { slug: 'hidden-model', visibility: 'hide', supported_in_api: true },
          { slug: 'api-disabled-model', visibility: 'list', supported_in_api: false },
          { id: 'office/codex/id-fallback-model' }
        ]
      })
    )
    clock += 10
    utimesSync(catalogPath, clock, clock)
    writeFileSync(
      join(codexDir, 'config.toml'),
      `model = "office/codex/gpt-6.2-astra"\nmodel_catalog_json = "${catalogPath}"\n`
    )
    resetCliModelCatalogCache()

    const first = listCodexCliModels()
    expect(first).toEqual([
      'office/codex/gpt-6.2-astra',
      'office/codex/gpt-6.2-sol',
      'office/codex/id-fallback-model'
    ])
    expect(first).not.toContain('gpt-4o')
    expect(listCodexCliModels()).toBe(first)

    // Updating the referenced catalog file invalidates the cache without touching config.toml
    writeFileSync(
      catalogPath,
      JSON.stringify({
        models: [{ slug: 'office/codex/gpt-6.3-astra', visibility: 'list', supported_in_api: true }]
      })
    )
    clock += 10
    utimesSync(catalogPath, clock, clock)
    expect(listCodexCliModels()).toEqual([
      'office/codex/gpt-6.2-astra',
      'office/codex/gpt-6.3-astra'
    ])
  })

  it('falls back cleanly to standard Codex models when model_catalog_json is unreadable or corrupt', () => {
    const codexDir = join(agentDir, 'codex-broken-catalog')
    process.env.CODEX_HOME = codexDir
    const { mkdirSync } = require('node:fs')
    mkdirSync(codexDir, { recursive: true })
    const brokenPath = join(codexDir, 'broken.json')
    writeFileSync(brokenPath, `{"apiKey": "${FAKE_KEY}", broken`)
    writeFileSync(
      join(codexDir, 'config.toml'),
      `model = "office/codex/gpt-6.2-astra"\nmodel_catalog_json = "broken.json"\n`
    )
    resetCliModelCatalogCache()

    const models = listCodexCliModels()
    expect(models[0]).toBe('office/codex/gpt-6.2-astra')
    expect(models).toContain('gpt-4o')
    expect(mocks.warn.mock.calls.flat().map(String).join('\n')).not.toContain(FAKE_KEY)
  })
})

describe('listClaudeCliModels', () => {
  it('reads configured model from settings.json and standard models', () => {
    const claudeDir = join(agentDir, 'claude')
    process.env.CLAUDE_HOME = claudeDir
    const { mkdirSync } = require('node:fs')
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ model: 'claude-opus-4-8' }))
    resetCliModelCatalogCache()

    const models = listClaudeCliModels()
    expect(models[0]).toBe('claude-opus-4-8')
    // The built-ins are the CLI's own aliases: the versioned ids they replaced are retired and come
    // back as an unknown-provider error.
    expect(models).toEqual(['claude-opus-4-8', 'opus', 'sonnet', 'haiku'])
  })
})

/**
 * Every read ends in the same funnel, so one malformed value per provider pins the boundary for all
 * of them: these are config strings the user owns, and each one is offered in a model menu, passed
 * as an argv and written into log lines.
 */
describe('catalogue value boundary', () => {
  it('drops values that could never be handed to a CLI as a model', () => {
    const ompDir = join(agentDir, 'omp')
    const claudeDir = join(agentDir, 'claude')
    const codexDir = join(agentDir, 'codex')
    const { mkdirSync } = require('node:fs')
    for (const dir of [ompDir, claudeDir, codexDir]) mkdirSync(dir, { recursive: true })
    process.env.TUFF_OMP_AGENT_DIR = ompDir
    process.env.CLAUDE_HOME = claudeDir
    process.env.CODEX_HOME = codexDir

    writeFileSync(
      join(ompDir, 'config.yml'),
      'enabledModels:\n  - "codex/gpt-5.6-sol\\nINFO forged log line"\n  - codex/gpt-5.6-luna\n'
    )
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ model: 'sonnet haiku' }))
    writeFileSync(join(codexDir, 'config.toml'), 'model = "gpt-5.5\ngpt-4o"\n')
    resetCliModelCatalogCache()

    expect(listOmpCliModels()).toEqual(['codex/gpt-5.6-luna'])
    expect(listClaudeCliModels()).toEqual(['opus', 'sonnet', 'haiku'])
    expect(listCodexCliModels()).not.toContain('gpt-5.5\ngpt-4o')
  })

  it('reads modern OMP thinking.efforts and thinking.mode into the catalog entry', () => {
    const ompDir = join(agentDir, 'omp-efforts')
    const { mkdirSync } = require('node:fs')
    mkdirSync(ompDir, { recursive: true })
    process.env.TUFF_OMP_AGENT_DIR = ompDir
    writeFileSync(
      join(ompDir, 'models.yml'),
      [
        'providers:',
        '  magpie:',
        '    baseUrl: https://gateway.example/v1',
        '    models:',
        '      - id: office/auto/gpt-6.2-astra',
        '        api: openai-responses',
        '        contextWindow: 922000',
        '        reasoning: true',
        '        thinking:',
        '          efforts: [low, medium, high, xhigh, max]',
        '          mode: effort',
        '      - id: claude-adaptive',
        '        reasoning: true',
        '        thinking:',
        '          efforts: [low, medium, high, max]',
        '          mode: adaptive'
      ].join('\n')
    )
    resetCliModelCatalogCache()

    const catalog = readOmpCliModelCatalog()
    expect(catalog.get('magpie/office/auto/gpt-6.2-astra')).toEqual({
      contextWindow: 922000,
      reasoning: true,
      thinkingLevelMap: {
        low: 'low',
        medium: 'medium',
        high: 'high',
        xhigh: 'xhigh',
        max: 'max'
      }
    })
    expect(catalog.get('magpie/claude-adaptive')).toEqual({
      reasoning: true,
      thinkingProtocol: 'adaptive',
      thinkingLevelMap: {
        low: 'low',
        medium: 'medium',
        high: 'high',
        max: 'max'
      }
    })
  })
})

/** Drops the cache but keeps the warn-once marker — mirrors two reads in one app run. */
function resetPiModelCatalogCacheKeepWarn(): void {
  const path = join(agentDir, 'models.json')
  clock += 10
  utimesSync(path, clock, clock)
}
