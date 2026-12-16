import type { TuffItem } from '@talex-touch/utils'
import { describe, expect, it } from 'vitest'
import { buildFileItemActions } from '../addon/files/utils'
import {
  hydrateWireTuffItemForExecute,
  projectWireTuffItem,
  projectWireTuffItems
} from './wire-item-projector'

function makeHeavyFileItem(): TuffItem {
  const filePath = '/Users/demo/Documents/Projects/Tuff/2026-Q4-Financial-Architecture-Report.pdf'
  return {
    id: filePath,
    kind: 'file',
    source: { id: 'file-provider', name: 'Files', type: 'file' },
    render: {
      mode: 'default',
      basic: {
        title: '2026-Q4-Financial-Architecture-Report.pdf',
        subtitle: filePath,
        icon: { type: 'class', value: 'i-ri-file-pdf-line' }
      }
    },
    actions: [
      ...buildFileItemActions(filePath),
      {
        id: 'open-with:preview',
        type: 'open',
        label: 'Open with Preview',
        payload: { path: filePath }
      }
    ],
    meta: {
      file: { path: filePath, extension: 'pdf', size: 102400 },
      extension: {
        searchTokens: Array.from({ length: 40 }, (_, i) => `pinyin-token-${i}`),
        commands: [{ type: 'over', match: 'pdf' }],
        featureId: 'feat-keep',
        matchResult: [{ start: 0, end: 7 }]
      },
      usageStats: {
        executeCount: 9,
        searchCount: 25,
        cancelCount: 0,
        lastExecuted: '2026-12-16T00:00:00.000Z',
        lastSearched: '2026-12-16T00:00:00.000Z',
        executeCount30: 5,
        executeCount7: 2,
        activeDays30: 4,
        activeDays7: 2,
        lastExecutedAt: Date.now(),
        decayedExecuteScore30: 3.5,
        hourDistribution30: Array.from({ length: 24 }, (_, i) => i),
        dayOfWeekDistribution30: Array.from({ length: 7 }, (_, i) => i),
        timeSlotDistribution30: { morning: 2, afternoon: 1, evening: 2, night: 0 }
      }
    }
  }
}

describe('wire-item-projector', () => {
  it('strips searchTokens, 24+7 histograms, and boilerplate file actions for core-box wire DTO', () => {
    const heavy = makeHeavyFileItem()
    const projected = projectWireTuffItem(heavy, 'core-box')

    // Keeps custom open-with action, strips boilerplate open/copy actions
    expect(projected.actions?.map((a) => a.id)).toEqual(['open-with:preview'])
    // Strips searchTokens, preserves commands, featureId, matchResult
    expect(projected.meta?.extension?.searchTokens).toBeUndefined()
    expect(projected.meta?.extension?.commands).toEqual([{ type: 'over', match: 'pdf' }])
    expect(projected.meta?.extension?.featureId).toBe('feat-keep')
    expect(projected.meta?.extension?.matchResult).toEqual([{ start: 0, end: 7 }])
    // Strips histograms, preserves counts and decayed score
    expect(projected.meta?.usageStats?.executeCount).toBe(9)
    expect(projected.meta?.usageStats?.executeCount30).toBe(5)
    expect(projected.meta?.usageStats?.hourDistribution30).toBeUndefined()
    expect(projected.meta?.usageStats?.dayOfWeekDistribution30).toBeUndefined()
    expect(projected.meta?.usageStats?.timeSlotDistribution30).toBeUndefined()

    // Substantial wire size reduction
    const rawBytes = Buffer.byteLength(JSON.stringify(heavy))
    const wireBytes = Buffer.byteLength(JSON.stringify(projected))
    expect(wireBytes).toBeLessThan(rawBytes * 0.65)
  })

  it('retains usage histograms for application-index caller (AppDetail.vue)', () => {
    const heavy = makeHeavyFileItem()
    const projected = projectWireTuffItem(heavy, 'application-index')

    expect(projected.meta?.extension?.searchTokens).toBeUndefined()
    expect(projected.meta?.usageStats?.hourDistribution30).toHaveLength(24)
    expect(projected.meta?.usageStats?.dayOfWeekDistribution30).toHaveLength(7)
    expect(projected.meta?.usageStats?.timeSlotDistribution30).toBeDefined()
  })

  it('leaves non-UI internal callers (ai-agent / background) untouched', () => {
    const heavy = makeHeavyFileItem()
    expect(projectWireTuffItems([heavy], 'ai-agent')[0]).toBe(heavy)
    expect(projectWireTuffItems([heavy], 'background')[0]).toBe(heavy)
  })

  it('lazily hydrates standard file actions back on main-process execute', () => {
    const heavy = makeHeavyFileItem()
    const slim = projectWireTuffItem(heavy, 'core-box')
    expect(slim.actions?.map((a) => a.id)).toEqual(['open-with:preview'])

    const hydrated = hydrateWireTuffItemForExecute(slim)
    const ids = hydrated.actions?.map((a) => a.id) ?? []
    expect(ids).toContain('open-file')
    expect(ids).toContain('open-folder')
    expect(ids).toContain('file-copy-path')
    expect(ids).toContain('file-copy-shell-path')
    expect(ids).toContain('file-copy-url')
    expect(ids).toContain('open-with:preview')
  })
})
