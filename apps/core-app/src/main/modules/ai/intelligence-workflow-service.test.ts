import { describe, expect, it, vi } from 'vitest'
import type { WorkflowDefinition, WorkflowRunRecord } from '@talex-touch/tuff-intelligence'
import { dbWriteScheduler } from '../../db/db-write-scheduler'
import { databaseModule } from '../database'
import { IntelligenceWorkflowService } from './intelligence-workflow-service'

vi.mock('../database', () => ({
  databaseModule: {
    getClient: vi.fn(),
    getDb: vi.fn()
  }
}))

type WorkflowNormalizer = (
  workflow: WorkflowDefinition,
  existing?: WorkflowDefinition
) => WorkflowDefinition

function createServiceNormalizer(): WorkflowNormalizer {
  const service = new IntelligenceWorkflowService()
  return (
    service as unknown as {
      normalizeWorkflowDefinition: WorkflowNormalizer
    }
  ).normalizeWorkflowDefinition.bind(service)
}

function createRunNormalizer(): (run: WorkflowRunRecord) => WorkflowRunRecord {
  const service = new IntelligenceWorkflowService()
  return (
    service as unknown as {
      normalizeRunRecord: (run: WorkflowRunRecord) => WorkflowRunRecord
    }
  ).normalizeRunRecord.bind(service)
}

function createTemplateSeeder(existingWorkflows: WorkflowDefinition[] = []) {
  const service = new IntelligenceWorkflowService()
  const savedWorkflows: WorkflowDefinition[] = []
  const existingById = new Map(existingWorkflows.map((workflow) => [workflow.id, workflow]))
  const target = service as unknown as {
    getWorkflow: (workflowId: string) => Promise<WorkflowDefinition | null>
    saveWorkflow: (workflow: WorkflowDefinition) => Promise<WorkflowDefinition>
    seedBuiltinTemplates: () => Promise<void>
  }

  target.getWorkflow = vi.fn(async (workflowId: string) => existingById.get(workflowId) ?? null)
  target.saveWorkflow = vi.fn(async (workflow: WorkflowDefinition) => {
    savedWorkflows.push(workflow)
    return workflow
  })

  return {
    seedBuiltinTemplates: target.seedBuiltinTemplates.bind(service),
    savedWorkflows,
    getWorkflow: target.getWorkflow,
    saveWorkflow: target.saveWorkflow
  }
}

function createHydrators() {
  const service = new IntelligenceWorkflowService()
  const target = service as unknown as {
    hydrateDefinitions: (rows: unknown[], stepRows: unknown[]) => WorkflowDefinition[]
    hydrateRuns: (rows: unknown[], stepRows: unknown[]) => WorkflowRunRecord[]
  }
  return {
    hydrateDefinitions: target.hydrateDefinitions.bind(service),
    hydrateRuns: target.hydrateRuns.bind(service)
  }
}

function createWorkflow(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    id: 'workflow-test',
    name: 'Workflow Test',
    version: '1',
    enabled: true,
    triggers: [{ type: 'manual', enabled: true }],
    contextSources: [],
    toolSources: ['builtin'],
    steps: [
      {
        id: 'prompt-step',
        name: 'Prompt Step',
        kind: 'prompt',
        prompt: 'Summarize'
      }
    ],
    metadata: {},
    ...overrides
  }
}

function createWorkflowExecutionHarness(existingRun: WorkflowRunRecord | null = null) {
  const service = new IntelligenceWorkflowService()
  const target = service as unknown as {
    initialize: () => Promise<void>
    getRun: (runId: string) => Promise<WorkflowRunRecord | null>
    getWorkflow: (workflowId: string) => Promise<WorkflowDefinition | null>
    saveWorkflow: (workflow: WorkflowDefinition) => Promise<WorkflowDefinition>
    persistRun: (run: WorkflowRunRecord) => Promise<WorkflowRunRecord>
  }
  const executor = vi.fn(async (context) => ({
    ...context.run,
    status: 'completed' as const,
    outputs: { executed: true }
  }))

  target.initialize = vi.fn(async () => undefined)
  target.getRun = vi.fn(async () => existingRun)
  target.getWorkflow = vi.fn(async () => createWorkflow({ id: 'workflow-persisted' }))
  target.saveWorkflow = vi.fn(async (workflow) => workflow)
  target.persistRun = vi.fn(async (run) => run)
  service.setExecutor(executor)

  return { service, executor }
}

describe('IntelligenceWorkflowService direct execution governance', () => {
  it.each([
    {
      name: 'a fresh persisted run',
      existingRun: null,
      request: {
        workflow: createWorkflow({ id: 'workflow-fresh' }),
        inputs: { source: 'fresh' },
        metadata: { requestId: 'fresh-request' }
      },
      expectedMetadata: { requestId: 'fresh-request' }
    },
    {
      name: 'a resumed persisted run',
      existingRun: {
        id: 'run-resumed',
        workflowId: 'workflow-persisted',
        workflowName: 'Persisted Workflow',
        status: 'waiting_approval' as const,
        triggerType: 'manual' as const,
        inputs: { source: 'previous' },
        outputs: {},
        steps: [],
        startedAt: 1,
        metadata: { retained: true }
      },
      request: {
        workflowId: 'workflow-persisted',
        inputs: { source: 'resumed' },
        metadata: { requestId: 'resumed-request' }
      },
      expectedMetadata: { requestId: 'resumed-request' }
    }
  ])(
    'passes self-governance and request metadata for $name',
    async ({ existingRun, request, expectedMetadata }) => {
      const { service, executor } = createWorkflowExecutionHarness(existingRun)

      await service.runWorkflow(request)

      expect(executor).toHaveBeenCalledOnce()
      expect(executor.mock.calls[0]?.[0]).toMatchObject({
        providerGovernance: 'self',
        metadata: expectedMetadata
      })
    }
  )
})

describe('IntelligenceWorkflowService workflow normalization', () => {
  it('seeds all P0 builtin workflow templates with stable model steps', async () => {
    const { seedBuiltinTemplates, savedWorkflows } = createTemplateSeeder()

    await seedBuiltinTemplates()

    expect(savedWorkflows.map((workflow) => workflow.id)).toEqual([
      'builtin.organize-recent-clipboard',
      'builtin.meeting-summary',
      'builtin.batch-text-processing'
    ])
    expect(
      Object.fromEntries(
        savedWorkflows.map((workflow) => [
          workflow.id,
          workflow.triggers.map((trigger) => trigger.type)
        ])
      )
    ).toEqual({
      'builtin.organize-recent-clipboard': ['manual', 'clipboard.batch'],
      'builtin.meeting-summary': ['manual'],
      'builtin.batch-text-processing': ['manual', 'clipboard.batch']
    })
    expect(savedWorkflows.map((workflow) => workflow.metadata)).toMatchObject([
      {
        builtin: true,
        template: true,
        category: 'clipboard',
        templateVersion: 1
      },
      {
        builtin: true,
        template: true,
        category: 'meeting',
        templateVersion: 1
      },
      {
        builtin: true,
        template: true,
        category: 'batch-text',
        templateVersion: 1
      }
    ])
    expect(savedWorkflows.flatMap((workflow) => workflow.steps)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'model',
          input: expect.objectContaining({ capabilityId: 'text.chat' })
        }),
        expect.objectContaining({
          kind: 'model',
          input: expect.objectContaining({ capabilityId: 'text.summarize' })
        })
      ])
    )
    expect(
      savedWorkflows.flatMap((workflow) => workflow.steps).every((step) => step.kind === 'model')
    ).toBe(true)
    expect(
      savedWorkflows
        .flatMap((workflow) => workflow.steps)
        .every((step) => {
          return step.output?.reviewPolicy === 'preview'
        })
    ).toBe(true)
  })

  it('updates existing builtin templates while preserving user-owned workflows', async () => {
    const existingBuiltin = createWorkflow({
      id: 'builtin.meeting-summary',
      name: 'Old Meeting Template',
      createdAt: 123,
      metadata: {
        builtin: true,
        template: true,
        category: 'meeting',
        templateVersion: 0
      }
    })
    const userOwnedSameId = createWorkflow({
      id: 'builtin.batch-text-processing',
      name: 'User Copy With Reserved ID',
      createdAt: 456,
      metadata: {
        builtin: false,
        template: true,
        category: 'batch-text'
      }
    })
    const { seedBuiltinTemplates, savedWorkflows } = createTemplateSeeder([
      existingBuiltin,
      userOwnedSameId
    ])

    await seedBuiltinTemplates()

    expect(savedWorkflows.map((workflow) => workflow.id)).toEqual([
      'builtin.organize-recent-clipboard',
      'builtin.meeting-summary'
    ])
    expect(
      savedWorkflows.find((workflow) => workflow.id === 'builtin.meeting-summary')
    ).toMatchObject({
      name: '会议纪要 / 摘要',
      createdAt: 123,
      metadata: {
        builtin: true,
        template: true,
        category: 'meeting',
        templateVersion: 1
      }
    })
    expect(savedWorkflows.some((workflow) => workflow.id === 'builtin.batch-text-processing')).toBe(
      false
    )
  })

  it('rejects unsupported workflow step kinds instead of coercing to prompt', () => {
    const normalizeWorkflowDefinition = createServiceNormalizer()

    expect(() =>
      normalizeWorkflowDefinition(
        createWorkflow({
          steps: [
            {
              id: 'retired-step',
              name: 'Retired Step',
              kind: 'capability'
            }
          ]
        })
      )
    ).toThrow('Unsupported workflow step kind: capability')
  })

  it('rejects unsupported tool sources on workflow and tool steps', () => {
    const normalizeWorkflowDefinition = createServiceNormalizer()

    expect(() =>
      normalizeWorkflowDefinition(
        createWorkflow({
          toolSources: ['builtin', 'remote' as never]
        })
      )
    ).toThrow('Unsupported workflow tool source: remote')

    expect(() =>
      normalizeWorkflowDefinition(
        createWorkflow({
          steps: [
            {
              id: 'tool-step',
              name: 'Tool Step',
              kind: 'tool',
              toolId: 'clipboard.read',
              toolSource: 'remote'
            }
          ]
        })
      )
    ).toThrow('Unsupported workflow tool source: remote')
  })

  it('rejects tool and agent steps with missing required identifiers', () => {
    const normalizeWorkflowDefinition = createServiceNormalizer()

    expect(() =>
      normalizeWorkflowDefinition(
        createWorkflow({
          steps: [
            {
              id: 'tool-step',
              name: 'Tool Step',
              kind: 'tool',
              toolSource: 'builtin'
            }
          ]
        })
      )
    ).toThrow('Workflow tool step tool-step requires toolId')

    expect(() =>
      normalizeWorkflowDefinition(
        createWorkflow({
          steps: [
            {
              id: 'agent-step',
              name: 'Agent Step',
              kind: 'agent'
            }
          ]
        })
      )
    ).toThrow('Workflow agent step agent-step requires agentId')
  })

  it('strips tool-only fields from prompt and agent steps', () => {
    const normalizeWorkflowDefinition = createServiceNormalizer()

    const workflow = normalizeWorkflowDefinition(
      createWorkflow({
        steps: [
          {
            id: 'prompt-step',
            name: 'Prompt Step',
            kind: 'prompt',
            prompt: 'Summarize',
            toolId: 'clipboard.read',
            toolSource: 'mcp',
            agentId: 'builtin.workflow-agent'
          },
          {
            id: 'agent-step',
            name: 'Agent Step',
            kind: 'agent',
            agentId: 'builtin.workflow-agent',
            toolId: 'clipboard.read',
            toolSource: 'mcp',
            prompt: 'Should not be kept'
          },
          {
            id: 'model-step',
            name: 'Use Model',
            kind: 'model',
            prompt: 'Summarize',
            toolId: 'clipboard.read',
            toolSource: 'mcp',
            agentId: 'builtin.workflow-agent',
            input: {
              capabilityId: 'text.summarize',
              text: 'hello'
            }
          }
        ]
      })
    )

    expect(workflow.steps).toMatchObject([
      {
        id: 'prompt-step',
        kind: 'prompt',
        prompt: 'Summarize',
        toolId: undefined,
        toolSource: undefined,
        agentId: undefined
      },
      {
        id: 'agent-step',
        kind: 'agent',
        agentId: 'builtin.workflow-agent',
        toolId: undefined,
        toolSource: undefined,
        prompt: undefined
      },
      {
        id: 'model-step',
        kind: 'model',
        prompt: 'Summarize',
        toolId: undefined,
        toolSource: undefined,
        agentId: undefined,
        input: {
          capabilityId: 'text.summarize',
          text: 'hello'
        }
      }
    ])
  })

  it('normalizes model input refs and output contract into metadata', () => {
    const normalizeWorkflowDefinition = createServiceNormalizer()

    const workflow = normalizeWorkflowDefinition(
      createWorkflow({
        steps: [
          {
            id: 'model-step',
            name: 'Use Model',
            kind: 'model',
            prompt: 'Summarize',
            input: {
              capabilityId: 'text.summarize',
              outputFormat: 'markdown'
            },
            inputSources: [
              {
                type: 'workflow.input',
                key: 'text',
                label: 'Input Text'
              },
              {
                type: '',
                key: 'ignored'
              }
            ],
            output: {
              format: 'json',
              schema: { type: 'object' },
              reviewPolicy: 'approval',
              riskLevel: 'medium'
            }
          }
        ]
      })
    )

    expect(workflow.steps[0]).toMatchObject({
      kind: 'model',
      inputSources: [
        {
          type: 'workflow.input',
          key: 'text',
          label: 'Input Text'
        }
      ],
      output: {
        format: 'json',
        schema: { type: 'object' },
        reviewPolicy: 'approval',
        riskLevel: 'medium'
      },
      metadata: {
        modelContract: {
          inputSources: [
            {
              type: 'workflow.input',
              key: 'text',
              label: 'Input Text'
            }
          ],
          output: {
            format: 'json',
            schema: { type: 'object' },
            reviewPolicy: 'approval',
            riskLevel: 'medium'
          }
        }
      }
    })
  })

  it('persists review queue item state in run metadata', async () => {
    const runs: Array<Record<string, unknown>> = [
      {
        id: 'run-1',
        workflowId: 'workflow-1',
        workflowName: 'Workflow',
        triggerType: 'manual',
        status: 'completed',
        inputs: '{}',
        outputs: '{}',
        error: null,
        contextSnapshot: '{}',
        metadata: '{}',
        startedAt: new Date(1),
        completedAt: new Date(2)
      }
    ]
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => runs.slice(0, 1),
            orderBy: async () => []
          })
        })
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            Object.assign(runs[0]!, values)
          }
        })
      })
    }
    vi.mocked(databaseModule.getDb).mockReturnValue({
      transaction: async (op: (transaction: typeof tx) => Promise<unknown>) => await op(tx)
    } as never)

    const service = new IntelligenceWorkflowService()
    ;(service as unknown as { initialize: () => Promise<void> }).initialize = vi.fn(
      async () => undefined
    )

    const result = await service.updateReviewQueueItem({
      runId: 'run-1',
      itemId: 'run-1:model-step',
      status: 'copied'
    })

    expect(result.metadata).toMatchObject({
      reviewQueue: {
        items: {
          'run-1:model-step': {
            status: 'copied'
          }
        }
      }
    })
    expect(JSON.parse(String(runs[0]!.metadata))).toMatchObject(result.metadata ?? {})
  })

  it('rejects unsupported run step kinds and invalid tool run steps', () => {
    const normalizeRunRecord = createRunNormalizer()
    const baseRun: WorkflowRunRecord = {
      id: 'run-test',
      workflowId: 'workflow-test',
      workflowName: 'Workflow Test',
      status: 'running',
      triggerType: 'manual',
      inputs: {},
      steps: [],
      startedAt: 1,
      metadata: {}
    }

    expect(() =>
      normalizeRunRecord({
        ...baseRun,
        steps: [
          {
            id: 'run-step-retired',
            workflowStepId: 'retired-step',
            kind: 'capability',
            name: 'Retired',
            status: 'pending'
          }
        ]
      })
    ).toThrow('Unsupported workflow step kind: capability')

    expect(() =>
      normalizeRunRecord({
        ...baseRun,
        steps: [
          {
            id: 'run-tool-step',
            workflowStepId: 'tool-step',
            kind: 'tool',
            name: 'Tool',
            status: 'pending'
          }
        ]
      })
    ).toThrow('Workflow run tool step run-tool-step requires toolId')
  })

  it('applies strict step normalization when hydrating workflow rows', () => {
    const { hydrateDefinitions } = createHydrators()
    const rows = [
      {
        id: 'workflow-row',
        name: 'Workflow Row',
        description: null,
        version: '1',
        enabled: true,
        triggers: '[]',
        contextSources: '[]',
        toolSources: '["builtin"]',
        approvalPolicy: '{}',
        metadata: '{}',
        createdAt: new Date(1),
        updatedAt: new Date(1)
      }
    ]

    expect(() =>
      hydrateDefinitions(rows, [
        {
          id: 'row-step',
          workflowId: 'workflow-row',
          name: 'Row Step',
          kind: 'tool',
          description: null,
          prompt: null,
          toolId: null,
          toolSource: 'builtin',
          agentId: null,
          input: '{}',
          continueOnError: false,
          metadata: '{}'
        }
      ])
    ).toThrow('Workflow tool step row-step requires toolId')
  })

  it('applies strict step normalization when hydrating workflow run rows', () => {
    const { hydrateRuns } = createHydrators()
    const rows = [
      {
        id: 'run-row',
        workflowId: 'workflow-row',
        workflowName: 'Workflow Row',
        triggerType: 'manual',
        status: 'running',
        inputs: '{}',
        outputs: '{}',
        error: null,
        contextSnapshot: '{}',
        metadata: '{}',
        startedAt: new Date(1),
        completedAt: null
      }
    ]

    expect(() =>
      hydrateRuns(rows, [
        {
          id: 'run-row-step',
          runId: 'run-row',
          workflowStepId: 'row-step',
          stepOrder: 0,
          name: 'Run Row Step',
          kind: 'capability',
          status: 'pending',
          toolId: null,
          toolSource: null,
          input: '{}',
          output: null,
          error: null,
          metadata: '{}',
          startedAt: null,
          completedAt: null
        }
      ])
    ).toThrow('Unsupported workflow step kind: capability')
  })
})

describe('IntelligenceWorkflowService scheduled DB write contracts', () => {
  function tableName(table: object): string | undefined {
    const record = table as Record<symbol, unknown>
    return Object.getOwnPropertySymbols(table)
      .map((sym) => record[sym])
      .find(
        (value): value is string =>
          value === 'intelligence_workflow_definitions' ||
          value === 'intelligence_workflow_steps' ||
          value === 'intelligence_workflow_runs' ||
          value === 'intelligence_workflow_run_steps'
      )
  }

  function extractEqString(condition: unknown, seen = new Set<object>()): string | undefined {
    if (!condition || typeof condition !== 'object' || seen.has(condition)) return undefined
    seen.add(condition)
    const rec = condition as Record<string, unknown>
    if ('value' in rec && typeof rec.value === 'string') return rec.value
    for (const val of Object.values(rec)) {
      const found = extractEqString(val, seen)
      if (found !== undefined) return found
    }
    return undefined
  }

  function createMockDb(
    options: {
      failFirstTransactionBusy?: boolean
      onBeforeTransaction?: (callNumber: number) => void
    } = {}
  ) {
    let transactionCalls = 0
    const executedSql: string[] = []
    const definitions: Array<Record<string, unknown>> = []
    const steps: Array<Record<string, unknown>> = []
    const runs: Array<Record<string, unknown>> = []
    const runSteps: Array<Record<string, unknown>> = []

    const rowsFor = (table: object) => {
      const name = tableName(table)
      if (name === 'intelligence_workflow_definitions') return definitions
      if (name === 'intelligence_workflow_steps') return steps
      if (name === 'intelligence_workflow_runs') return runs
      if (name === 'intelligence_workflow_run_steps') return runSteps
      return []
    }

    const filterRows = (table: object, condition: unknown) => {
      const rows = rowsFor(table)
      const id = extractEqString(condition)
      if (id === undefined) return rows
      const name = tableName(table)
      if (name === 'intelligence_workflow_steps') return rows.filter((r) => r.workflowId === id)
      if (name === 'intelligence_workflow_run_steps') return rows.filter((r) => r.runId === id)
      return rows.filter((r) => r.id === id)
    }

    const makeQueryable = () => ({
      select: () => ({
        from: (table: object) => ({
          where: (condition: unknown) => {
            const matched = filterRows(table, condition)
            return {
              limit: async (n: number) => matched.slice(0, n),
              orderBy: async () => matched
            }
          },
          orderBy: async () => rowsFor(table)
        })
      }),
      insert: (table: object) => ({
        values: (values: Record<string, unknown> | Array<Record<string, unknown>>) => {
          const target = rowsFor(table)
          const list = Array.isArray(values) ? values : [values]
          let committed = false
          const commit = () => {
            if (committed) return
            committed = true
            for (const entry of list) {
              const idx = target.findIndex((row) => row.id === entry.id)
              if (idx >= 0) target[idx] = { ...target[idx], ...entry }
              else target.push({ ...entry })
            }
          }
          return {
            onConflictDoUpdate: async (opts: { set: Record<string, unknown> }) => {
              committed = true
              for (const entry of list) {
                const idx = target.findIndex((row) => row.id === entry.id)
                if (idx >= 0) target[idx] = { ...target[idx], ...opts.set }
                else target.push({ ...entry })
              }
            },
            then: <TResult1 = void, TResult2 = never>(
              onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
              onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
            ) => {
              commit()
              return Promise.resolve().then(onfulfilled, onrejected)
            }
          }
        }
      }),
      update: (table: object) => ({
        set: (values: Record<string, unknown>) => ({
          where: async (condition: unknown) => {
            for (const row of filterRows(table, condition)) {
              Object.assign(row, values)
            }
          }
        })
      }),
      delete: (table: object) => ({
        where: async (condition: unknown) => {
          const target = rowsFor(table)
          const toRemove = new Set(filterRows(table, condition))
          const kept = target.filter((row) => !toRemove.has(row))
          target.splice(0, target.length, ...kept)
        }
      })
    })

    const tx = makeQueryable()
    const db = {
      ...makeQueryable(),
      transaction: vi.fn(
        async <T>(operation: (transaction: typeof tx) => Promise<T>): Promise<T> => {
          transactionCalls += 1
          options.onBeforeTransaction?.(transactionCalls)
          if (options.failFirstTransactionBusy && transactionCalls === 1) {
            throw Object.assign(new Error('SQLITE_BUSY: database is locked'), {
              code: 'SQLITE_BUSY'
            })
          }
          return await operation(tx)
        }
      )
    }
    const client = {
      execute: vi.fn(async (statement: string) => {
        executedSql.push(statement)
        return { rows: [] }
      })
    }
    return { db, client, executedSql, definitions, steps, runs, runSteps }
  }

  it('routes ensureTables, saveWorkflow, deleteWorkflow, and persistRun through scheduleDbWrite and recovers from startup SQLITE_BUSY', async () => {
    const { db, client, executedSql } = createMockDb({ failFirstTransactionBusy: true })
    vi.mocked(databaseModule.getClient).mockReturnValue(client as never)
    vi.mocked(databaseModule.getDb).mockReturnValue(db as never)
    const scheduleSpy = vi.spyOn(dbWriteScheduler, 'schedule')

    try {
      const service = new IntelligenceWorkflowService()

      await service.initialize()

      // First builtin save hit SQLITE_BUSY once and retried cleanly through DbWriteScheduler.
      expect(executedSql.length).toBeGreaterThanOrEqual(4)
      expect(db.transaction).toHaveBeenCalledTimes(4)
      expect(scheduleSpy).toHaveBeenCalledWith(
        'intelligence.workflow.ensure-tables',
        expect.any(Function),
        expect.objectContaining({ priority: 'critical' })
      )
      expect(scheduleSpy).toHaveBeenCalledWith(
        'intelligence.workflow.save',
        expect.any(Function),
        expect.objectContaining({ priority: 'critical' })
      )

      // Ordinary user save keeps default priority (never inherits critical).
      await service.saveWorkflow(createWorkflow({ id: 'user-workflow-1', name: 'User Workflow' }))
      expect(scheduleSpy).toHaveBeenCalledWith(
        'intelligence.workflow.save',
        expect.any(Function),
        undefined
      )

      const deleteResult = await service.deleteWorkflow('user-workflow-1')
      expect(deleteResult).toEqual({ deleted: true })
      expect(scheduleSpy).toHaveBeenCalledWith(
        'intelligence.workflow.delete',
        expect.any(Function),
        undefined
      )

      await service.persistRun({
        id: 'run-scheduled-1',
        workflowId: 'user-workflow-1',
        workflowName: 'User Workflow',
        status: 'completed',
        triggerType: 'manual',
        inputs: {},
        outputs: {},
        steps: [],
        startedAt: 1,
        completedAt: 2,
        metadata: {}
      })
      expect(scheduleSpy).toHaveBeenCalledWith(
        'intelligence.workflow.run.persist',
        expect.any(Function),
        undefined
      )
    } finally {
      scheduleSpy.mockRestore()
    }
  })

  it('fails a retried workflow edit when the workflow was deleted or modified concurrently instead of recreating it', async () => {
    let deleteDuringBusy = false
    const { db, client, definitions } = createMockDb({
      onBeforeTransaction: (callNumber) => {
        if (deleteDuringBusy && callNumber === 2) {
          deleteDuringBusy = false
          // Delete the row before the first edit attempt hits SQLITE_BUSY.
          const idx = definitions.findIndex((row) => row.id === 'wf-edit-race')
          if (idx >= 0) definitions.splice(idx, 1)
          throw Object.assign(new Error('SQLITE_BUSY: database is locked'), {
            code: 'SQLITE_BUSY'
          })
        }
      }
    })
    vi.mocked(databaseModule.getClient).mockReturnValue(client as never)
    vi.mocked(databaseModule.getDb).mockReturnValue(db as never)

    const service = new IntelligenceWorkflowService()
    ;(service as unknown as { initialized: boolean }).initialized = true

    const created = await service.saveWorkflow(createWorkflow({ id: 'wf-edit-race', name: 'V1' }))
    expect(created.name).toBe('V1')

    deleteDuringBusy = true
    await expect(
      service.saveWorkflow(createWorkflow({ id: 'wf-edit-race', name: 'V2' }))
    ).rejects.toThrow('Workflow not found')
    expect(definitions.some((row) => row.id === 'wf-edit-race')).toBe(false)
  })

  it('checks builtin status atomically inside deleteWorkflow and uses interactive priority for terminal run writes', async () => {
    const { db, client, definitions } = createMockDb()
    vi.mocked(databaseModule.getClient).mockReturnValue(client as never)
    vi.mocked(databaseModule.getDb).mockReturnValue(db as never)
    const scheduleSpy = vi.spyOn(dbWriteScheduler, 'schedule')

    try {
      const service = new IntelligenceWorkflowService()
      ;(service as unknown as { initialized: boolean }).initialized = true

      // Pre-check sees no row, then a builtin template row appears before the queued delete runs.
      const originalSelect = db.select.bind(db)
      let topLevelSelects = 0
      db.select = (() => {
        topLevelSelects += 1
        if (topLevelSelects === 1) {
          definitions.push({
            id: 'builtin.race-template',
            name: 'Builtin',
            description: null,
            version: '1',
            enabled: true,
            triggers: '[]',
            contextSources: '[]',
            toolSources: '["builtin"]',
            approvalPolicy: '{}',
            metadata: JSON.stringify({ builtin: true }),
            createdAt: new Date(1),
            updatedAt: new Date(1)
          })
          return {
            from: () => ({
              where: () => ({
                limit: async () => [],
                orderBy: async () => []
              }),
              orderBy: async () => []
            })
          }
        }
        return originalSelect()
      }) as typeof db.select

      await expect(service.deleteWorkflow('builtin.race-template')).resolves.toEqual({
        deleted: false
      })
      expect(definitions.some((row) => row.id === 'builtin.race-template')).toBe(true)

      // Terminal run writes in runWorkflow use non-shedding interactive priority.
      service.setExecutor(async () => {
        throw new Error('boom')
      })
      const failedRun = await service.runWorkflow({
        workflow: createWorkflow({ id: 'wf-terminal', name: 'Terminal' })
      })
      expect(failedRun.status).toBe('failed')
      expect(scheduleSpy).toHaveBeenCalledWith(
        'intelligence.workflow.run.persist',
        expect.any(Function),
        expect.objectContaining({ priority: 'interactive' })
      )
    } finally {
      scheduleSpy.mockRestore()
    }
  })

  it('merges review queue item updates against the current run on retry so concurrent item dismissals are preserved', async () => {
    let failFirstItemABusy = true
    const { db, client, runs } = createMockDb({
      onBeforeTransaction: () => {
        if (failFirstItemABusy) {
          failFirstItemABusy = false
          // Simulate item B committing while item A's first attempt hits SQLITE_BUSY.
          const current = JSON.parse(String(runs[0]!.metadata)) as Record<string, unknown>
          runs[0]!.metadata = JSON.stringify({
            ...current,
            reviewQueue: {
              items: {
                'item-b': { status: 'dismissed', updatedAt: 100 }
              }
            }
          })
          throw Object.assign(new Error('SQLITE_BUSY: database is locked'), {
            code: 'SQLITE_BUSY'
          })
        }
      }
    })
    runs.push({
      id: 'run-merge',
      workflowId: 'wf-1',
      workflowName: 'WF',
      triggerType: 'manual',
      status: 'completed',
      inputs: '{}',
      outputs: '{}',
      error: null,
      contextSnapshot: '{}',
      metadata: '{}',
      startedAt: new Date(1),
      completedAt: new Date(2)
    })
    vi.mocked(databaseModule.getClient).mockReturnValue(client as never)
    vi.mocked(databaseModule.getDb).mockReturnValue(db as never)

    const service = new IntelligenceWorkflowService()
    ;(service as unknown as { initialized: boolean }).initialized = true

    const updated = await service.updateReviewQueueItem({
      runId: 'run-merge',
      itemId: 'item-a',
      status: 'copied'
    })

    expect(updated.metadata).toMatchObject({
      reviewQueue: {
        items: {
          'item-a': { status: 'copied' },
          'item-b': { status: 'dismissed' }
        }
      }
    })
  })
})
