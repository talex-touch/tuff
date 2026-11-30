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

import { AiOrchestratorStore } from './ai-orchestrator-store'
import {
  CODEX_CLI_PROFILE_ID,
  LOCAL_CLI_PROFILE_SPECS,
  OMP_CLI_PROFILE_ID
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
})
