import type { AiImportCandidate } from '@talex-touch/utils/types/ai-orchestrator'
import type { AiPreparedImportItem } from './ai-import-types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const storeMocks = vi.hoisted(() => {
  const imports: Array<Record<string, unknown>> = []
  const scans: Array<Record<string, unknown>> = []
  const revisions: Array<Record<string, unknown>> = []
  const profiles: Array<Record<string, unknown>> = []
  const secrets = new Map<string, string>()
  let rejectSecretRemovalFor: string | undefined

  const currentImports = () => imports.filter((item) => item.current === true)
  const tableName = (table: object) => {
    const symbolValues = table as Record<symbol, unknown>
    return Object.getOwnPropertySymbols(table)
      .map((symbol) => symbolValues[symbol])
      .find(
        (value): value is string =>
          value === 'ai_import_scans' ||
          value === 'ai_import_items' ||
          value === 'ai_import_revisions' ||
          value === 'ai_agent_profiles'
      )
  }
  const rowsFor = (table: object) => {
    if (tableName(table) === 'ai_import_scans') return scans
    if (tableName(table) === 'ai_import_items') return imports
    if (tableName(table) === 'ai_import_revisions') return revisions
    if (tableName(table) === 'ai_agent_profiles') return profiles
    return []
  }
  const extractEqStringValue = (
    condition: unknown,
    seen = new Set<object>()
  ): string | undefined => {
    if (!condition || typeof condition !== 'object' || seen.has(condition)) return undefined
    seen.add(condition)
    const record = condition as Record<string, unknown>
    if ('value' in record && typeof record.value === 'string') return record.value
    for (const value of Object.values(record)) {
      const found = extractEqStringValue(value, seen)
      if (found !== undefined) return found
    }
    return undefined
  }
  const conditionReferencesCurrent = (condition: unknown, seen = new Set<object>()): boolean => {
    if (!condition || typeof condition !== 'object' || seen.has(condition)) return false
    seen.add(condition)
    if ('name' in condition && condition.name === 'current') return true
    return Object.values(condition).some((value) => conditionReferencesCurrent(value, seen))
  }
  const query = (table: object) => {
    const rows = rowsFor(table)
    const filteredRows = (condition: unknown) => {
      if (tableName(table) === 'ai_import_items' && conditionReferencesCurrent(condition)) {
        return currentImports()
      }
      if (tableName(table) === 'ai_agent_profiles') {
        const idValue = extractEqStringValue(condition)
        return idValue !== undefined ? rows.filter((row) => row.id === idValue) : rows
      }
      return rows
    }
    const awaitableRows = (selectedRows: Array<Record<string, unknown>>) => ({
      limit: async (limit: number) => selectedRows.slice(0, limit),
      orderBy: async () => selectedRows,
      then: <TResult1 = Array<Record<string, unknown>>, TResult2 = never>(
        onfulfilled?:
          | ((value: Array<Record<string, unknown>>) => TResult1 | PromiseLike<TResult1>)
          | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
      ) => Promise.resolve(selectedRows).then(onfulfilled, onrejected)
    })
    return {
      where: (condition: unknown) => awaitableRows(filteredRows(condition)),
      orderBy: async () => rows
    }
  }
  const db = {
    select: () => ({ from: query }),
    insert: (table: object) => ({
      values: (values: Record<string, unknown> | Array<Record<string, unknown>>) => {
        const target = rowsFor(table)
        const list = Array.isArray(values) ? values : [values]
        const commitInsert = () => {
          if (tableName(table) === 'ai_agent_profiles') {
            for (const entry of list) {
              const existingIdx = target.findIndex((row) => row.id === entry.id)
              if (existingIdx >= 0) target[existingIdx] = { ...target[existingIdx], ...entry }
              else target.push({ ...entry })
            }
          } else {
            target.push(...list)
          }
        }
        let committed = false
        const ensureCommitted = () => {
          if (!committed) {
            committed = true
            commitInsert()
          }
        }
        return {
          onConflictDoUpdate: async (opts: { set: Record<string, unknown> }) => {
            if (tableName(table) === 'ai_agent_profiles' && list.length === 1) {
              const entry = list[0]!
              const existingIdx = target.findIndex((row) => row.id === entry.id)
              if (existingIdx >= 0) {
                target[existingIdx] = { ...target[existingIdx], ...opts.set }
              } else {
                target.push({ ...entry })
              }
              committed = true
              return undefined
            }
            ensureCommitted()
            return undefined
          },
          then: <TResult1 = void, TResult2 = never>(
            onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
            onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
          ) => {
            ensureCommitted()
            return Promise.resolve().then(onfulfilled, onrejected)
          }
        }
      }
    }),
    update: (table: object) => ({
      set: (values: Record<string, unknown>) => ({
        where: async (condition: unknown) => {
          if (tableName(table) === 'ai_import_items') {
            for (const row of currentImports()) Object.assign(row, values)
            return
          }
          if (tableName(table) === 'ai_agent_profiles') {
            const idValue = extractEqStringValue(condition)
            for (const row of profiles) {
              if (idValue === undefined || row.id === idValue) {
                Object.assign(row, values)
              }
            }
          }
        }
      })
    }),
    delete: (table: object) => ({
      where: async () => {
        if (tableName(table) !== 'ai_import_items') return
        const current = new Set(currentImports())
        const survivors = imports.filter((row) => !current.has(row))
        imports.splice(0, imports.length, ...survivors)
      }
    }),
    // `typeof db` inside db's own initializer is a circular reference, which is what made the
    // whole object implicitly any (#548). The callback receives db itself either way, so the
    // parameter is typed by what callers actually do with it rather than by db's own shape.
    transaction: async (operation: (tx: unknown) => Promise<void>) => await operation(db)
  }

  return {
    imports,
    scans,
    revisions,
    profiles,
    secrets,
    get rejectSecretRemovalFor() {
      return rejectSecretRemovalFor
    },
    set rejectSecretRemovalFor(value: string | undefined) {
      rejectSecretRemovalFor = value
    },
    db
  }
})

vi.mock('electron', () => ({ app: {} }))
vi.mock('../../db/db-write-scheduler', () => ({
  dbWriteScheduler: {
    schedule: async (_label: string, operation: () => Promise<void>) => await operation()
  }
}))
vi.mock('../database', () => ({ databaseModule: { getDb: () => storeMocks.db } }))
vi.mock('../../utils/app-root-path', () => ({ resolveRuntimeRootPath: () => '/isolated-profile' }))
vi.mock('../../utils/secure-store', () => ({
  getSecureStoreValue: vi.fn(
    async (_root: string, authRef: string) => storeMocks.secrets.get(authRef) ?? null
  ),
  setSecureStoreValue: vi.fn(async (_root: string, authRef: string, value: string | null) => {
    if (value === null && authRef === storeMocks.rejectSecretRemovalFor) return false
    if (value === null) storeMocks.secrets.delete(authRef)
    else storeMocks.secrets.set(authRef, value)
    return true
  })
}))

import type { AppSetting } from '@talex-touch/utils/common/storage/entity/app-settings'
import {
  isExplicitLocalAiCliProviderPreference,
  LOCAL_AI_CLI_PROVIDER_PREFERENCE_VERSION,
  normalizeLocalAiCliSetting
} from '@talex-touch/utils/common/storage/entity/app-settings'
import {
  AiOrchestratorStore,
  createStorageLocalAiCliPreferenceBridge,
  projectLocalAiCliPreferences
} from './ai-orchestrator-store'
import {
  ANTIGRAVITY_CLI_PROFILE_ID,
  CLAUDE_CLI_PROFILE_ID,
  CODEX_CLI_PROFILE_ID,
  CURSOR_CLI_PROFILE_ID,
  GEMINI_CLI_PROFILE_ID,
  LOCAL_CLI_PROFILE_SPECS,
  OMP_CLI_PROFILE_ID,
  OPENCODE_CLI_PROFILE_ID
} from './providers/pi-cli-runtime'

function candidate(overrides: Partial<AiImportCandidate> = {}): AiImportCandidate {
  return {
    id: 'candidate-release',
    sourceId: 'pi:project:release',
    provider: 'pi',
    scope: 'project',
    targetScope: 'workspace',
    canonicalRootId: '/workspace/release',
    sourceKey: 'skill:release',
    kind: 'skill',
    name: 'release',
    path: '/workspace/release/.pi/skills/release/SKILL.md',
    fingerprint: 'fingerprint-v1',
    state: 'changed',
    warnings: [],
    ignoredFields: [],
    blockingIssues: [],
    description: 'Release procedure',
    manifestPath: '/workspace/release/.pi/skills/release/SKILL.md',
    ...overrides
  } as AiImportCandidate
}

function prepared(
  input: AiImportCandidate,
  overrides: Partial<AiPreparedImportItem> = {}
): AiPreparedImportItem {
  return {
    candidate: input,
    targetScope: input.targetScope,
    workspaceRoot: '/workspace/release',
    contentRef: `content:${input.id}`,
    projection: { description: input.name },
    secrets: [],
    mcpProfiles: [],
    ...overrides
  }
}

function seedScan(candidates: AiImportCandidate[]): void {
  storeMocks.scans.push({
    id: 'scan-release',
    createdAt: 1,
    cwd: '/workspace/release',
    sources: '[]',
    candidates: JSON.stringify(candidates)
  })
}

function seedCurrentImport(overrides: Record<string, unknown> = {}): void {
  storeMocks.imports.push({
    id: 'candidate-release:revision-old',
    candidateId: 'candidate-release',
    sourceId: 'pi:project:release',
    provider: 'pi',
    scope: 'project',
    targetScope: 'workspace',
    workspaceRoot: '/workspace/release',
    kind: 'skill',
    name: 'release',
    alias: 'release',
    sourceKey: 'skill:release',
    path: '/workspace/release/.pi/skills/release/SKILL.md',
    fingerprint: 'fingerprint-v1',
    snapshot: '{}',
    contentRef: 'content:candidate-release',
    projection: JSON.stringify({ description: 'release' }),
    secrets: '[]',
    state: 'active',
    revisionId: 'revision-old',
    current: true,
    active: false,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  })
}

describe('AiOrchestratorStore imported configuration lifecycle', () => {
  beforeEach(() => {
    storeMocks.imports.length = 0
    storeMocks.scans.length = 0
    storeMocks.revisions.length = 0
    storeMocks.profiles.length = 0
    storeMocks.secrets.clear()
    storeMocks.rejectSecretRemovalFor = undefined
    vi.clearAllMocks()
  })

  it('replaces a current item when alias or scope changes despite an unchanged source fingerprint and preserves disabled state', async () => {
    const scanned = candidate()
    seedScan([scanned])
    seedCurrentImport()
    const store = new AiOrchestratorStore()

    const result = await store.applyPreparedImportScan('scan-release', [
      prepared(scanned, { targetScope: 'global', workspaceRoot: undefined, alias: 'ship' })
    ])

    expect(result).toMatchObject({ imported: 1, unchanged: 0 })
    const current = await store.listImportedItems()
    expect(current).toHaveLength(1)
    expect(current[0]).toMatchObject({
      candidateId: 'candidate-release',
      targetScope: 'global',
      alias: 'ship',
      active: false
    })
    const allRevisions = await store.listImportedItems(true)
    expect(allRevisions.filter((item) => item.candidateId === 'candidate-release')).toHaveLength(2)
  })

  it('rejects duplicate aliases in the same effective scope before creating either imported item', async () => {
    const first = candidate({ id: 'candidate-one', name: 'one', sourceKey: 'skill:one' })
    const second = candidate({ id: 'candidate-two', name: 'two', sourceKey: 'skill:two' })
    seedScan([first, second])
    const store = new AiOrchestratorStore()

    await expect(
      store.applyPreparedImportScan('scan-release', [
        prepared(first, { alias: 'shared' }),
        prepared(second, { alias: 'shared' })
      ])
    ).rejects.toThrow('Import alias shared is already assigned')

    expect(await store.listImportedItems()).toEqual([])
    expect(storeMocks.revisions).toEqual([])
  })

  it('removes a superseded auth reference only after the replacement retains a different reference', async () => {
    const scanned = candidate({
      kind: 'mcp',
      name: 'release-mcp',
      sourceKey: 'mcp:release'
    } as Partial<AiImportCandidate>)
    seedScan([scanned])
    seedCurrentImport({
      kind: 'mcp',
      sourceKey: 'mcp:release',
      fingerprint: 'fingerprint-old',
      secrets: JSON.stringify([{ keyPath: 'env.RELEASE_TOKEN', authRef: 'auth-old' }])
    })
    storeMocks.secrets.set('auth-old', 'old-secret')
    storeMocks.secrets.set('auth-new', 'new-secret')
    const store = new AiOrchestratorStore()

    await store.applyPreparedImportScan('scan-release', [
      prepared(scanned, {
        secrets: [{ keyPath: 'env.RELEASE_TOKEN', authRef: 'auth-new' }]
      })
    ])

    expect(storeMocks.secrets.has('auth-old')).toBe(false)
    expect(storeMocks.secrets.get('auth-new')).toBe('new-secret')
  })

  it('versions a source-missing current item once while retaining its enabled state, content, and secrets', async () => {
    const missing = candidate({ state: 'source-missing' })
    seedScan([missing])
    seedCurrentImport({
      active: true,
      contentRef: 'content:release-preserved',
      secrets: JSON.stringify([{ keyPath: 'env.RELEASE_TOKEN', authRef: 'auth-release' }])
    })
    storeMocks.secrets.set('auth-release', 'release-secret')
    const store = new AiOrchestratorStore()

    const first = await store.applyPreparedImportScan('scan-release', [])
    expect(first).toMatchObject({ imported: 0, unchanged: 0, removed: 1 })
    expect(storeMocks.revisions.at(-1)).toMatchObject({ removedCount: 1 })
    await expect(store.listImportedItems()).resolves.toEqual([
      expect.objectContaining({
        candidateId: 'candidate-release',
        state: 'source-missing',
        active: true,
        contentRef: 'content:release-preserved',
        secrets: [{ keyPath: 'env.RELEASE_TOKEN', authRef: 'auth-release' }]
      })
    ])
    expect(storeMocks.secrets.get('auth-release')).toBe('release-secret')

    const second = await store.applyPreparedImportScan('scan-release', [])
    expect(second).toMatchObject({ imported: 0, unchanged: 0, removed: 0 })
    expect(storeMocks.revisions.at(-1)).toMatchObject({ removedCount: 0 })
    expect(await store.listImportedItems(true)).toHaveLength(2)
    expect(await store.listImportedItems()).toHaveLength(1)
  })

  it('restores earlier secrets and leaves the item current when serial verified deletion cannot remove a later secret', async () => {
    seedCurrentImport({
      secrets: JSON.stringify([
        { keyPath: 'env.FIRST', authRef: 'auth-first' },
        { keyPath: 'env.SECOND', authRef: 'auth-second' }
      ])
    })
    storeMocks.secrets.set('auth-first', 'first-secret')
    storeMocks.secrets.set('auth-second', 'second-secret')
    storeMocks.rejectSecretRemovalFor = 'auth-second'
    const store = new AiOrchestratorStore()

    await expect(store.deleteImportedItem('candidate-release:revision-old')).rejects.toThrow(
      'Failed to remove imported secret reference auth-second'
    )

    expect(storeMocks.secrets).toEqual(
      new Map([
        ['auth-first', 'first-secret'],
        ['auth-second', 'second-secret']
      ])
    )
    expect(await store.getImportedItem('candidate-release:revision-old')).toMatchObject({
      active: false,
      candidateId: 'candidate-release'
    })
  })
})

describe('AiOrchestratorStore local CLI profile control-plane convergence', () => {
  beforeEach(() => {
    storeMocks.profiles.length = 0
    vi.clearAllMocks()
  })

  it('preserves user-disabled external CLI profiles across startup sync and listProfiles even when binaries are installed', async () => {
    const codexSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === CODEX_CLI_PROFILE_ID)!
    const ompSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === OMP_CLI_PROFILE_ID)!
    const codexSpy = vi.spyOn(codexSpec, 'getExecutable').mockReturnValue('/mock/bin/codex')
    const ompSpy = vi.spyOn(ompSpec, 'getExecutable').mockReturnValue('/mock/bin/omp')

    try {
      const store = new AiOrchestratorStore(undefined, { read: () => null })

      // Initial seed creates available profiles as enabled=true
      await store.syncLocalCliProfiles()
      const seededCodex = await store.getProfile(CODEX_CLI_PROFILE_ID)
      expect(seededCodex?.enabled).toBe(true)
      expect(store.isLocalCliProfileAvailable(CODEX_CLI_PROFILE_ID)).toBe(true)

      // User disables Codex profile
      await store.saveProfile({ ...seededCodex!, enabled: false })
      expect((await store.getProfile(CODEX_CLI_PROFILE_ID))?.enabled).toBe(false)

      // Subsequent startup sync & listProfiles MUST NOT clobber enabled back to true!
      await store.syncLocalCliProfiles()
      const listed = await store.listProfiles()
      expect(listed.find((p) => p.id === CODEX_CLI_PROFILE_ID)?.enabled).toBe(false)
      expect(listed.find((p) => p.id === OMP_CLI_PROFILE_ID)?.enabled).toBe(true)
      expect(store.isLocalCliProfileAvailable(CODEX_CLI_PROFILE_ID)).toBe(true)
    } finally {
      codexSpy.mockRestore()
      ompSpy.mockRestore()
    }
  })

  it('converges ai_agent_profiles.enabled with localAiCli.providers.*.enabled in both directions', async () => {
    const codexSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === CODEX_CLI_PROFILE_ID)!
    const ompSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === OMP_CLI_PROFILE_ID)!
    const codexSpy = vi.spyOn(codexSpec, 'getExecutable').mockReturnValue('/mock/bin/codex')
    const ompSpy = vi.spyOn(ompSpec, 'getExecutable').mockReturnValue('/mock/bin/omp')

    const settingsState = {
      enabled: true,
      providers: {
        codex: { enabled: false },
        'oh-my-pi': { enabled: true }
      }
    }
    const writeProviderEnabled = vi.fn((providerId: string, enabled: boolean) => {
      ;(settingsState.providers as Record<string, { enabled: boolean }>)[providerId] = { enabled }
    })

    try {
      const store = new AiOrchestratorStore(undefined, {
        read: () => settingsState,
        writeProviderEnabled
      })

      // First seed honors localAiCli.providers.*.enabled (codex=false, oh-my-pi=true)
      await store.syncLocalCliProfiles()
      expect((await store.getProfile(CODEX_CLI_PROFILE_ID))?.enabled).toBe(false)
      expect((await store.getProfile(OMP_CLI_PROFILE_ID))?.enabled).toBe(true)

      // Turning codex ON in Settings converges profile:cli:codex to enabled=true
      settingsState.providers.codex.enabled = true
      await store.syncLocalCliProfiles()
      expect((await store.getProfile(CODEX_CLI_PROFILE_ID))?.enabled).toBe(true)

      // Disabling OMP via saveProfile mirrors back to localAiCli.providers['oh-my-pi'].enabled
      const ompProfile = (await store.getProfile(OMP_CLI_PROFILE_ID))!
      await store.saveProfile({ ...ompProfile, enabled: false })
      expect(writeProviderEnabled).toHaveBeenCalledWith('oh-my-pi', false)
      expect(settingsState.providers['oh-my-pi'].enabled).toBe(false)

      // Next sync keeps OMP disabled
      await store.syncLocalCliProfiles()
      expect((await store.getProfile(OMP_CLI_PROFILE_ID))?.enabled).toBe(false)
    } finally {
      codexSpy.mockRestore()
      ompSpy.mockRestore()
    }
  })

  it('reconciles legacy default-false localAiCli.providers once without hiding installed CLIs, while keeping subsequent explicit disables', async () => {
    const installedPaths: Record<string, string | null> = {
      'default-pi': '/mock/bin/pi',
      [CLAUDE_CLI_PROFILE_ID]: '/mock/bin/claude',
      [CODEX_CLI_PROFILE_ID]: '/mock/bin/codex',
      [OMP_CLI_PROFILE_ID]: '/mock/bin/omp',
      [ANTIGRAVITY_CLI_PROFILE_ID]: '/mock/bin/agy',
      [OPENCODE_CLI_PROFILE_ID]: '/mock/bin/opencode',
      [CURSOR_CLI_PROFILE_ID]: '/mock/bin/cursor-agent',
      [GEMINI_CLI_PROFILE_ID]: null,
      'profile:cli:kiro': null
    }
    const spies = LOCAL_CLI_PROFILE_SPECS.map((spec) =>
      vi.spyOn(spec, 'getExecutable').mockImplementation(() => installedPaths[spec.id] ?? null)
    )

    // Pre-fix tuff-dev DB state: PR #2377 wrongly flipped installed CLIs to enabled=false
    // because app-setting.ini had localAiCli.enabled=true and historical default false entries.
    const seedProfileRow = (id: string, name: string, enabled: boolean) => {
      storeMocks.profiles.push({
        id,
        name,
        description: name,
        runtimeProvider: 'pi-core',
        enabled,
        systemPrompt: '',
        modelPreference: '[]',
        allowedToolIds: '[]',
        enabledSkillIds: '[]',
        permissionPolicy: JSON.stringify({ mode: 'manual', allowedPermissions: [] }),
        timeoutMs: 600_000,
        createdAt: 1,
        updatedAt: 2
      })
    }
    seedProfileRow('default-pi', 'Tuff Pi Coordinator', true)
    seedProfileRow(OMP_CLI_PROFILE_ID, 'OMP', true)
    seedProfileRow(CLAUDE_CLI_PROFILE_ID, 'Claude Code', false)
    seedProfileRow(CODEX_CLI_PROFILE_ID, 'Codex', false)
    seedProfileRow(CURSOR_CLI_PROFILE_ID, 'Cursor', false)
    seedProfileRow(OPENCODE_CLI_PROFILE_ID, 'OpenCode', false)
    seedProfileRow(ANTIGRAVITY_CLI_PROFILE_ID, 'Antigravity', false)

    let persistedAppSetting = {
      localAiCli: {
        enabled: true,
        defaultProvider: null,
        terminalFontFamily: '',
        providers: {
          pi: { enabled: false, executableOverride: '' },
          codex: { enabled: false, executableOverride: '' },
          claude: { enabled: false, executableOverride: '' },
          'oh-my-pi': { enabled: true, executableOverride: '' },
          antigravity: { enabled: false, executableOverride: '' },
          opencode: { enabled: false, executableOverride: '' },
          gemini: { enabled: false, executableOverride: '' },
          kiro: { enabled: false, executableOverride: '' },
          cursor: { enabled: false, executableOverride: '' }
        }
      }
    } as unknown as AppSetting

    const createBridge = () =>
      createStorageLocalAiCliPreferenceBridge({
        getAppSetting: () => persistedAppSetting,
        saveAppSetting: (next) => {
          persistedAppSetting = next
        }
      })

    try {
      const store = new AiOrchestratorStore(undefined, createBridge())

      // First boot after upgrade reconciles installed CLIs whose legacy localAiCli entries
      // were untouched defaults (no enabledSource='user').
      await store.syncLocalCliProfiles()

      expect((await store.getProfile('default-pi'))?.enabled).toBe(true)
      expect((await store.getProfile(OMP_CLI_PROFILE_ID))?.enabled).toBe(true)
      expect((await store.getProfile(CLAUDE_CLI_PROFILE_ID))?.enabled).toBe(true)
      expect((await store.getProfile(CODEX_CLI_PROFILE_ID))?.enabled).toBe(true)
      expect((await store.getProfile(CURSOR_CLI_PROFILE_ID))?.enabled).toBe(true)
      expect((await store.getProfile(OPENCODE_CLI_PROFILE_ID))?.enabled).toBe(true)
      expect((await store.getProfile(ANTIGRAVITY_CLI_PROFILE_ID))?.enabled).toBe(true)
      expect(await store.getProfile(GEMINI_CLI_PROFILE_ID)).toBeNull()

      // Migration stamps providerPreferenceVersion and preserves untouched false entries without
      // marking them as explicit user disables.
      expect(persistedAppSetting.localAiCli.providerPreferenceVersion).toBe(
        LOCAL_AI_CLI_PROVIDER_PREFERENCE_VERSION
      )
      expect(persistedAppSetting.localAiCli.providers['oh-my-pi'].enabledSource).toBe('user')
      expect(persistedAppSetting.localAiCli.providers.claude.enabledSource).toBeUndefined()
      expect(persistedAppSetting.localAiCli.providers.codex.enabledSource).toBeUndefined()

      // User explicitly disables Codex and Antigravity in Home scheduler.
      const codexProfile = (await store.getProfile(CODEX_CLI_PROFILE_ID))!
      const agyProfile = (await store.getProfile(ANTIGRAVITY_CLI_PROFILE_ID))!
      await store.saveProfile({ ...codexProfile, enabled: false })
      await store.saveProfile({ ...agyProfile, enabled: false })

      expect(persistedAppSetting.localAiCli.providers.codex).toMatchObject({
        enabled: false,
        enabledSource: 'user'
      })
      expect(persistedAppSetting.localAiCli.providers.antigravity).toMatchObject({
        enabled: false,
        enabledSource: 'user'
      })

      // Simulated restart: explicit disables MUST stay disabled, while Claude/OMP stay enabled.
      const restartedStore = new AiOrchestratorStore(undefined, createBridge())
      await restartedStore.syncLocalCliProfiles()
      const listed = await restartedStore.listProfiles()

      expect(listed.find((p) => p.id === CODEX_CLI_PROFILE_ID)?.enabled).toBe(false)
      expect(listed.find((p) => p.id === ANTIGRAVITY_CLI_PROFILE_ID)?.enabled).toBe(false)
      expect(listed.find((p) => p.id === CLAUDE_CLI_PROFILE_ID)?.enabled).toBe(true)
      expect(listed.find((p) => p.id === OMP_CLI_PROFILE_ID)?.enabled).toBe(true)

      // Later installing Gemini (still default enabled=false, no enabledSource) seeds enabled=true.
      installedPaths[GEMINI_CLI_PROFILE_ID] = '/mock/bin/gemini'
      await restartedStore.syncLocalCliProfiles()
      expect((await restartedStore.getProfile(GEMINI_CLI_PROFILE_ID))?.enabled).toBe(true)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  it('waits until legacy candidate executables are probed before marking reconciliation complete', async () => {
    const spies = LOCAL_CLI_PROFILE_SPECS.map((spec) =>
      vi.spyOn(spec, 'getExecutable').mockReturnValue(undefined)
    )
    const markLegacyDefaultsReconciled = vi.fn()

    try {
      const store = new AiOrchestratorStore(undefined, {
        read: () => ({
          enabled: true,
          providers: {},
          legacyDefaultDisabledProviders: ['claude', 'codex']
        }),
        markLegacyDefaultsReconciled
      })

      // Unprobed (undefined): must not stamp reconciliation complete yet.
      await store.syncLocalCliProfiles()
      expect(markLegacyDefaultsReconciled).not.toHaveBeenCalled()

      // Once probed, reconciliation completes and stamps the marker.
      for (const spy of spies) spy.mockReturnValue('/mock/bin/cli')
      await store.syncLocalCliProfiles()
      expect(markLegacyDefaultsReconciled).toHaveBeenCalledTimes(1)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  it('records explicit disable provenance even while localAiCli master switch is off and preserves round-trip normalization', async () => {
    const claudeSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === CLAUDE_CLI_PROFILE_ID)!
    const codexSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === CODEX_CLI_PROFILE_ID)!
    const claudeSpy = vi.spyOn(claudeSpec, 'getExecutable').mockReturnValue('/mock/bin/claude')
    const codexSpy = vi.spyOn(codexSpec, 'getExecutable').mockReturnValue('/mock/bin/codex')

    let persistedAppSetting = {
      localAiCli: normalizeLocalAiCliSetting({ enabled: false })
    } as unknown as AppSetting

    const bridge = createStorageLocalAiCliPreferenceBridge({
      getAppSetting: () => persistedAppSetting,
      saveAppSetting: (next) => {
        persistedAppSetting = next
      }
    })

    try {
      expect(
        isExplicitLocalAiCliProviderPreference(persistedAppSetting.localAiCli.providers.codex)
      ).toBe(false)

      const store = new AiOrchestratorStore(undefined, bridge)
      await store.syncLocalCliProfiles()
      expect((await store.getProfile(CLAUDE_CLI_PROFILE_ID))?.enabled).toBe(true)
      expect((await store.getProfile(CODEX_CLI_PROFILE_ID))?.enabled).toBe(true)

      // User disables Codex while localAiCli master switch is off.
      const codex = (await store.getProfile(CODEX_CLI_PROFILE_ID))!
      await store.saveProfile({ ...codex, enabled: false })
      expect(persistedAppSetting.localAiCli.enabled).toBe(false)
      expect(persistedAppSetting.localAiCli.providers.codex).toMatchObject({
        enabled: false,
        enabledSource: 'user'
      })
      expect(
        isExplicitLocalAiCliProviderPreference(persistedAppSetting.localAiCli.providers.codex)
      ).toBe(true)

      // Round-tripping through normalizeLocalAiCliSetting preserves enabledSource='user'.
      const roundTripped = normalizeLocalAiCliSetting({
        ...persistedAppSetting.localAiCli,
        enabled: true,
        providerPreferenceVersion: LOCAL_AI_CLI_PROVIDER_PREFERENCE_VERSION
      })
      expect(roundTripped.providerPreferenceVersion).toBe(LOCAL_AI_CLI_PROVIDER_PREFERENCE_VERSION)
      expect(roundTripped.providers.codex.enabledSource).toBe('user')
      expect(roundTripped.providers.claude.enabledSource).toBeUndefined()

      // Enabling localAiCli later honors explicit Codex disable while keeping Claude enabled.
      persistedAppSetting = { ...persistedAppSetting, localAiCli: roundTripped }
      const projected = projectLocalAiCliPreferences(persistedAppSetting.localAiCli)
      expect(projected?.providers.codex).toEqual({ enabled: false })
      expect(projected?.providers.claude).toBeUndefined()

      await store.syncLocalCliProfiles()
      expect((await store.getProfile(CODEX_CLI_PROFILE_ID))?.enabled).toBe(false)
      expect((await store.getProfile(CLAUDE_CLI_PROFILE_ID))?.enabled).toBe(true)

      // Re-enabling Codex while master switch is off clears explicit-disable provenance without
      // opting Codex into Local AI CLI.
      persistedAppSetting = {
        ...persistedAppSetting,
        localAiCli: { ...persistedAppSetting.localAiCli, enabled: false }
      }
      const disabledCodex = (await store.getProfile(CODEX_CLI_PROFILE_ID))!
      await store.saveProfile({ ...disabledCodex, enabled: true })
      expect(persistedAppSetting.localAiCli.providers.codex.enabled).toBe(false)
      expect(persistedAppSetting.localAiCli.providers.codex.enabledSource).toBeUndefined()
    } finally {
      claudeSpy.mockRestore()
      codexSpy.mockRestore()
    }
  })

  it('re-checks current preferences inside queued legacy reconciliation so a concurrent disable is never undone', async () => {
    const claudeSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === CLAUDE_CLI_PROFILE_ID)!
    const codexSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === CODEX_CLI_PROFILE_ID)!
    const claudeSpy = vi.spyOn(claudeSpec, 'getExecutable').mockReturnValue('/mock/bin/claude')
    const codexSpy = vi.spyOn(codexSpec, 'getExecutable').mockReturnValue('/mock/bin/codex')

    const seedDisabledRow = (id: string, name: string) => {
      storeMocks.profiles.push({
        id,
        name,
        description: `${name} desc`,
        runtimeProvider: 'pi-core',
        enabled: false,
        systemPrompt: null,
        modelPreference: JSON.stringify([id]),
        allowedToolIds: '[]',
        enabledSkillIds: '[]',
        permissionPolicy: JSON.stringify({ mode: 'manual', allowedPermissions: [] }),
        timeoutMs: 600_000,
        createdAt: 1,
        updatedAt: 2
      })
    }
    seedDisabledRow(CLAUDE_CLI_PROFILE_ID, 'Claude Code')
    seedDisabledRow(CODEX_CLI_PROFILE_ID, 'Codex')

    let persistedAppSetting = {
      localAiCli: {
        enabled: true,
        defaultProvider: null,
        terminalFontFamily: '',
        providers: {
          pi: { enabled: false, executableOverride: '' },
          codex: { enabled: false, executableOverride: '' },
          claude: { enabled: false, executableOverride: '' },
          'oh-my-pi': { enabled: false, executableOverride: '' },
          antigravity: { enabled: false, executableOverride: '' },
          opencode: { enabled: false, executableOverride: '' },
          gemini: { enabled: false, executableOverride: '' },
          kiro: { enabled: false, executableOverride: '' },
          cursor: { enabled: false, executableOverride: '' }
        }
      }
    } as unknown as AppSetting

    const baseBridge = createStorageLocalAiCliPreferenceBridge({
      getAppSetting: () => persistedAppSetting,
      saveAppSetting: (next) => {
        persistedAppSetting = next
      }
    })
    let readCount = 0
    const store = new AiOrchestratorStore(undefined, {
      ...baseBridge,
      read: () => {
        readCount += 1
        const snapshot = baseBridge.read()
        // Simulate a user disabling Codex via saveProfile after the initial sync read but
        // before the queued legacy re-enable write executes (even with master switch off).
        if (readCount === 1) {
          persistedAppSetting = {
            ...persistedAppSetting,
            localAiCli: {
              ...persistedAppSetting.localAiCli,
              enabled: false,
              providers: {
                ...persistedAppSetting.localAiCli.providers,
                codex: {
                  ...persistedAppSetting.localAiCli.providers.codex,
                  enabled: false,
                  enabledSource: 'user'
                }
              }
            }
          }
        }
        return snapshot
      }
    })

    try {
      await store.syncLocalCliProfiles()

      // Codex's explicit disable saved during the race window is preserved;
      // Claude still gets its legacy restore.
      expect((await store.getProfile(CODEX_CLI_PROFILE_ID))?.enabled).toBe(false)
      expect((await store.getProfile(CLAUDE_CLI_PROFILE_ID))?.enabled).toBe(true)
    } finally {
      claudeSpy.mockRestore()
      codexSpy.mockRestore()
    }
  })

  it('seeds external CLI profiles without unused Pi allowedToolIds or systemPrompt while keeping default-pi seeded', async () => {
    const codexSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === CODEX_CLI_PROFILE_ID)!
    const claudeSpec = LOCAL_CLI_PROFILE_SPECS.find((s) => s.id === CLAUDE_CLI_PROFILE_ID)!
    const codexSpy = vi.spyOn(codexSpec, 'getExecutable').mockReturnValue('/mock/bin/codex')
    const claudeSpy = vi.spyOn(claudeSpec, 'getExecutable').mockReturnValue('/mock/bin/claude')

    try {
      const store = new AiOrchestratorStore(undefined, { read: () => null })
      await store.syncLocalCliProfiles()

      const defaultPi = await store.getProfile('default-pi')
      const codex = await store.getProfile(CODEX_CLI_PROFILE_ID)
      const claude = await store.getProfile(CLAUDE_CLI_PROFILE_ID)

      expect(defaultPi?.allowedToolIds.length).toBeGreaterThan(0)
      expect(defaultPi?.systemPrompt).toBeTruthy()
      expect(defaultPi?.runtimeProvider).toBe('pi-core')
      expect(codex?.allowedToolIds).toEqual([])
      expect(codex?.systemPrompt).toBeUndefined()
      expect(codex?.runtimeProvider).toBe('cli-codex-app-server')
      expect(claude?.allowedToolIds).toEqual([])
      expect(claude?.systemPrompt).toBeUndefined()
      expect(claude?.runtimeProvider).toBe('cli-claude-stream')
    } finally {
      codexSpy.mockRestore()
      claudeSpy.mockRestore()
    }
  })

  it('seeds expanded CLI runtimeProvider values matching CLI_DRIVER_REGISTRY across all external CLI profiles', async () => {
    const spies = LOCAL_CLI_PROFILE_SPECS.map((spec) =>
      vi.spyOn(spec, 'getExecutable').mockReturnValue(`/mock/bin/${spec.id}`)
    )

    try {
      const store = new AiOrchestratorStore(undefined, { read: () => null })
      await store.syncLocalCliProfiles()

      expect((await store.getProfile('default-pi'))?.runtimeProvider).toBe('pi-core')
      expect((await store.getProfile(CODEX_CLI_PROFILE_ID))?.runtimeProvider).toBe(
        'cli-codex-app-server'
      )
      expect((await store.getProfile(CLAUDE_CLI_PROFILE_ID))?.runtimeProvider).toBe(
        'cli-claude-stream'
      )
      expect((await store.getProfile(OMP_CLI_PROFILE_ID))?.runtimeProvider).toBe('cli-acp')
      expect((await store.getProfile(ANTIGRAVITY_CLI_PROFILE_ID))?.runtimeProvider).toBe('cli-acp')
      expect((await store.getProfile(OPENCODE_CLI_PROFILE_ID))?.runtimeProvider).toBe('cli-acp')
      expect((await store.getProfile(GEMINI_CLI_PROFILE_ID))?.runtimeProvider).toBe('cli-acp')
      expect((await store.getProfile('profile:cli:kiro'))?.runtimeProvider).toBe('cli-acp')
      expect((await store.getProfile(CURSOR_CLI_PROFILE_ID))?.runtimeProvider).toBe('cli-acp')
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
})
