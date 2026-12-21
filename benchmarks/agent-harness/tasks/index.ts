import type { BenchmarkTask } from '../types'
import { bugfixCacheKeyCanonical } from './bugfix-cache-key-canonical'
import { bugfixCoalescerOrdering } from './bugfix-coalescer-ordering'
import { bugfixUtf16Truncate } from './bugfix-utf16-truncate'
import { featureKeysetPagination } from './feature-keyset-pagination'
import { featureRedactBeforeTruncate } from './feature-redact-before-truncate'
import { featureRingBuffer } from './feature-ring-buffer'
import { refactorCallbackToAbortSignal } from './refactor-callback-to-abortsignal'
import { refactorExtractSharedModule } from './refactor-extract-shared-module'
import { refactorSplitConfigSchema } from './refactor-split-config-schema'
import { toolingCircularDependency } from './tooling-circular-dependency'
import { toolingEsmExports } from './tooling-esm-exports'
import { toolingMergeConflictJson } from './tooling-merge-conflict-json'

/**
 * The built-in suite: 12 self-contained TypeScript/Node/Git tasks, 3 per category. Every task
 * fails on its untouched fixture and passes with its oracle solution (`tasks/self-check.ts`,
 * enforced by `sandbox.test.ts`).
 */
export const ALL_TASKS: readonly BenchmarkTask[] = [
  bugfixUtf16Truncate,
  bugfixCoalescerOrdering,
  bugfixCacheKeyCanonical,
  refactorExtractSharedModule,
  refactorCallbackToAbortSignal,
  refactorSplitConfigSchema,
  featureKeysetPagination,
  featureRingBuffer,
  featureRedactBeforeTruncate,
  toolingEsmExports,
  toolingCircularDependency,
  toolingMergeConflictJson,
]

export function getTask(id: string): BenchmarkTask {
  const task = ALL_TASKS.find(candidate => candidate.id === id)
  if (!task)
    throw new Error(`Unknown task: ${id}`)
  return task
}
