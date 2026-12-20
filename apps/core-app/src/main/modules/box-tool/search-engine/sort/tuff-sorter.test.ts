import type { TuffItem, TuffQuery } from '@talex-touch/utils'
import { describe, expect, it } from 'vitest'
import { APP_PRIOR_SCORE_MAX, calculateSortScore, tuffSorter } from './tuff-sorter'

type UsageStats = NonNullable<NonNullable<TuffItem['meta']>['usageStats']>

function createItem(input: {
  id: string
  kind: string
  title: string
  sourceId: string
  searchTokens?: string[]
  matchResult?: Array<{ start: number; end: number }>
  matchSource?: string
  usageStats?: UsageStats
  recency?: number
  priorScore?: number
  priorCategory?: string
  pinned?: boolean
  pathAction?: { kind: string; ordinal: number; path: string }
}): TuffItem {
  return {
    id: input.id,
    kind: input.kind,
    source: {
      type: 'system',
      id: input.sourceId,
      name: input.sourceId
    },
    render: {
      mode: 'default',
      basic: {
        title: input.title
      }
    },
    meta: {
      extension: {
        searchTokens: input.searchTokens,
        matchResult: input.matchResult,
        source: input.matchSource,
        pathAction: input.pathAction,
        ...(input.priorScore !== undefined ? { priorScore: input.priorScore } : {}),
        ...(input.priorCategory !== undefined ? { priorCategory: input.priorCategory } : {})
      },
      ...(input.pinned ? { pinned: { isPinned: true } } : {}),
      usageStats: input.usageStats
    },
    scoring:
      input.recency === undefined
        ? undefined
        : {
            recency: input.recency
          }
  }
}

describe('tuff-sorter ranking strategy', () => {
  const signal = new AbortController().signal

  it('匹配更强的 feature 不应被 app 类型强制压制', () => {
    const appItem = createItem({
      id: 'app-photo-booth',
      kind: 'app',
      title: 'Photo Booth',
      sourceId: 'app-provider'
    })

    const featureItem = createItem({
      id: 'feature-clipboard-history',
      kind: 'feature',
      title: '剪贴板历史记录',
      sourceId: 'plugin-features',
      searchTokens: ['clipboard', 'clipboard-history']
    })

    const sorted = tuffSorter.sort([appItem, featureItem], { text: 'clipbo' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('feature-clipboard-history')
  })

  it('曝光量与取消不再替代真实使用参与搜索排序', () => {
    // R3: 搜索结果发布量与取消记录只作诊断，不得为频率加分或扣分；只有真实执行事实参与。
    const base = {
      id: 'feature-clipboard-history',
      kind: 'feature',
      title: 'Clipboard History',
      sourceId: 'plugin-features',
      searchTokens: ['clipboard-history']
    }
    const usage = (overrides: Partial<UsageStats>): UsageStats => ({
      executeCount: 0,
      searchCount: 0,
      cancelCount: 0,
      lastExecuted: null,
      lastSearched: null,
      ...overrides
    })

    const unused = createItem({ ...base, usageStats: usage({}) })
    const exposed = createItem({ ...base, usageStats: usage({ searchCount: 5_000 }) })
    // A real habit is the full dated behaviour fact set, not a raw lifetime count: without the
    // 30-day windows and distributions the behavior term reads 0 and a heavy count ranks exactly
    // like an unused row (R9).
    const datedBehavior = {
      executeCount: 10,
      executeCount30: 12,
      executeCount7: 4,
      activeDays30: 4,
      decayedExecuteScore30: 8,
      lastExecutedAt: Date.now(),
      hourDistribution30: Array.from({ length: 24 }, () => 0),
      dayOfWeekDistribution30: Array.from({ length: 7 }, () => 0),
      timeSlotDistribution30: { morning: 0, afternoon: 0, evening: 0, night: 0 }
    }
    const used = createItem({ ...base, usageStats: usage(datedBehavior) })
    const cancelled = createItem({
      ...base,
      usageStats: usage({ ...datedBehavior, cancelCount: 9_999 })
    })

    // 展示量不改变分数；取消不扣分。
    expect(calculateSortScore(exposed, 'clipboard')).toBe(calculateSortScore(unused, 'clipboard'))
    expect(calculateSortScore(cancelled, 'clipboard')).toBe(calculateSortScore(used, 'clipboard'))
    // 真实执行仍然抬升排序。
    expect(calculateSortScore(used, 'clipboard')).toBeGreaterThan(
      calculateSortScore(unused, 'clipboard')
    )
  })

  it('app 标题前缀命中应优先于中等频次 feature 可见标题命中', () => {
    const appItem = createItem({
      id: 'app-claude',
      kind: 'app',
      title: 'Claude',
      sourceId: 'app-provider'
    })

    const featureItem = createItem({
      id: 'feature-claude-helper',
      kind: 'feature',
      title: 'Claude Helper',
      sourceId: 'plugin-features',
      usageStats: {
        executeCount: 12,
        searchCount: 8,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: new Date().toISOString(),
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort([featureItem, appItem], { text: 'clau' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('app-claude')
  })

  it('中文 app 标题命中应优先于中等频次 plugin feature 可见标题命中', () => {
    const appItem = createItem({
      id: 'app-chatapp',
      kind: 'app',
      title: '聊天应用',
      sourceId: 'app-provider'
    })

    const featureItem = createItem({
      id: 'feature-chatapp-tools',
      kind: 'feature',
      title: '聊天应用工具箱',
      sourceId: 'plugin-features',
      usageStats: {
        executeCount: 12,
        searchCount: 8,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: new Date().toISOString(),
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort(
      [featureItem, appItem],
      { text: '聊天应用' } as TuffQuery,
      signal
    )
    expect(sorted[0]?.id).toBe('app-chatapp')
  })

  it('匹配差距明显时仍以匹配分为主', () => {
    const appItem = createItem({
      id: 'app-clipboard',
      kind: 'app',
      title: 'clipboard',
      sourceId: 'app-provider'
    })

    const featureItem = createItem({
      id: 'feature-clipboard-history',
      kind: 'feature',
      title: '剪贴板历史记录',
      sourceId: 'plugin-features',
      searchTokens: ['clipboard-history'],
      usageStats: {
        executeCount: 260,
        searchCount: 0,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: null,
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort(
      [featureItem, appItem],
      { text: 'clipboard' } as TuffQuery,
      signal
    )
    expect(sorted[0]?.id).toBe('app-clipboard')
  })

  it('app 标题前缀命中应优先于 plugin feature 的隐藏 token 命中', () => {
    const appItem = createItem({
      id: 'app-claude',
      kind: 'app',
      title: 'Claude',
      sourceId: 'app-provider'
    })

    const featureItem = createItem({
      id: 'feature-claude-chat',
      kind: 'feature',
      title: 'AI Chat',
      sourceId: 'plugin-features',
      searchTokens: ['claude', 'claude-chat', 'chat'],
      matchResult: [{ start: 0, end: 'AI Chat'.length }],
      matchSource: 'token',
      usageStats: {
        executeCount: 20,
        searchCount: 12,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: new Date().toISOString(),
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort([featureItem, appItem], { text: 'clau' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('app-claude')
  })

  it('app 标题子串命中也应优先于 plugin feature 的隐藏 token 命中', () => {
    const appItem = createItem({
      id: 'app-visual-studio-code',
      kind: 'app',
      title: 'Visual Studio Code',
      sourceId: 'app-provider'
    })

    const featureItem = createItem({
      id: 'feature-code-helper',
      kind: 'feature',
      title: 'Developer Assistant',
      sourceId: 'plugin-features',
      searchTokens: ['code', 'code-helper'],
      matchResult: [{ start: 0, end: 'Developer Assistant'.length }],
      matchSource: 'token',
      usageStats: {
        executeCount: 120,
        searchCount: 40,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: new Date().toISOString(),
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort([featureItem, appItem], { text: 'code' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('app-visual-studio-code')
  })

  it('app 标题单词前缀命中应优先于中等频次 plugin feature 可见标题命中', () => {
    const appItem = createItem({
      id: 'app-visual-studio-code',
      kind: 'app',
      title: 'Visual Studio Code',
      sourceId: 'app-provider'
    })

    const featureItem = createItem({
      id: 'feature-code-snippets',
      kind: 'feature',
      title: 'Code Snippets',
      sourceId: 'plugin-features',
      usageStats: {
        executeCount: 12,
        searchCount: 8,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: new Date().toISOString(),
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort([featureItem, appItem], { text: 'code' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('app-visual-studio-code')
  })

  it('app 精确别名 token 命中应优先于中等频次 plugin feature 可见标题前缀命中', () => {
    const appItem = createItem({
      id: 'app-visual-studio-code',
      kind: 'app',
      title: 'Visual Studio Code',
      sourceId: 'app-provider',
      searchTokens: ['vsc', 'vscode', 'visual-studio-code']
    })

    const featureItem = createItem({
      id: 'feature-vsc-snippets',
      kind: 'feature',
      title: 'VSC Snippets',
      sourceId: 'plugin-features',
      usageStats: {
        executeCount: 12,
        searchCount: 8,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: new Date().toISOString(),
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort([featureItem, appItem], { text: 'vsc' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('app-visual-studio-code')
  })

  it('app 别名 token 前缀命中应优先于中等频次 plugin feature 可见标题前缀命中', () => {
    const appItem = createItem({
      id: 'app-visual-studio-code',
      kind: 'app',
      title: 'Visual Studio Code',
      sourceId: 'app-provider',
      searchTokens: ['vscode', 'visual-studio-code']
    })

    const featureItem = createItem({
      id: 'feature-vscod-tools',
      kind: 'feature',
      title: 'Vscod Tools',
      sourceId: 'plugin-features',
      usageStats: {
        executeCount: 12,
        searchCount: 8,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: new Date().toISOString(),
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort([featureItem, appItem], { text: 'vscod' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('app-visual-studio-code')
  })

  it('app 精确别名 token 命中优先于极高频 plugin feature 可见标题前缀命中', () => {
    const appItem = createItem({
      id: 'app-visual-studio-code',
      kind: 'app',
      title: 'Visual Studio Code',
      sourceId: 'app-provider',
      searchTokens: ['vsc', 'vscode', 'visual-studio-code']
    })

    const featureItem = createItem({
      id: 'feature-vsc-snippets',
      kind: 'feature',
      title: 'VSC Snippets',
      sourceId: 'plugin-features',
      // A raw lifetime count is not evidence: with no dated fields the feature scores no
      // frequency, and the plugin's only other lever — a self-declared priority — is capped ≤5.
      usageStats: {
        executeCount: 10000,
        searchCount: 5000,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: new Date().toISOString(),
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort([appItem, featureItem], { text: 'vsc' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('app-visual-studio-code')
  })

  it('极高频 plugin feature 隐藏 token 召回不应压过 app 标题命中', () => {
    const appItem = createItem({
      id: 'app-linear',
      kind: 'app',
      title: 'Linear',
      sourceId: 'app-provider'
    })

    const featureItem = createItem({
      id: 'feature-linear-helper',
      kind: 'feature',
      title: 'Issue Assistant',
      sourceId: 'plugin-features',
      searchTokens: ['linear', 'linear-helper'],
      matchResult: [{ start: 0, end: 'Issue Assistant'.length }],
      matchSource: 'token',
      usageStats: {
        executeCount: 10000,
        searchCount: 5000,
        cancelCount: 0,
        lastExecuted: new Date().toISOString(),
        lastSearched: new Date().toISOString(),
        lastCancelled: null
      }
    })

    const sorted = tuffSorter.sort([featureItem, appItem], { text: 'linear' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('app-linear')
  })

  it('极高 recency 的 plugin feature 隐藏 token 召回不应压过 app 标题命中', () => {
    const appItem = createItem({
      id: 'app-raycast',
      kind: 'app',
      title: 'Raycast',
      sourceId: 'app-provider'
    })

    const featureItem = createItem({
      id: 'feature-raycast-helper',
      kind: 'feature',
      title: 'Launcher Assistant',
      sourceId: 'plugin-features',
      searchTokens: ['raycast', 'raycast-helper'],
      matchResult: [{ start: 0, end: 'Launcher Assistant'.length }],
      matchSource: 'token',
      recency: 10000
    })

    const sorted = tuffSorter.sort([featureItem, appItem], { text: 'raycast' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('app-raycast')
  })

  it('低置信 app fuzzy 命中不应压过 plugin token 命中', () => {
    const appItem = createItem({
      id: 'app-managed-client',
      kind: 'app',
      title: 'ManagedClient',
      sourceId: 'app-provider',
      matchResult: [{ start: 7, end: 10 }],
      matchSource: 'name-fuzzy'
    })

    const featureItem = createItem({
      id: 'feature-clipboard-history',
      kind: 'feature',
      title: '剪贴板历史记录',
      sourceId: 'plugin-features',
      searchTokens: ['clipboard', 'clipboard-history', 'clipb'],
      matchResult: [{ start: 0, end: '剪贴板历史记录'.length }],
      matchSource: 'token'
    })

    const sorted = tuffSorter.sort([appItem, featureItem], { text: 'clipb' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('feature-clipboard-history')
  })

  it('别名/tag 伪高亮不应压过真实标题命中', () => {
    const aliasMatchedItem = createItem({
      id: 'app-erase-assistant',
      kind: 'app',
      title: 'Erase Assistant',
      sourceId: 'app-provider',
      matchSource: 'tag',
      matchResult: [{ start: 0, end: 7 }]
    })

    const directTitleMatchedItem = createItem({
      id: 'app-cleaner',
      kind: 'app',
      title: 'App Cleaner 8',
      sourceId: 'app-provider',
      matchSource: 'name',
      matchResult: [{ start: 4, end: 11 }]
    })

    const sorted = tuffSorter.sort(
      [aliasMatchedItem, directTitleMatchedItem],
      {
        text: 'cleaner'
      } as TuffQuery,
      signal
    )
    expect(sorted[0]?.id).toBe('app-cleaner')
  })

  it('补全命中的 item 应在其余打分相等时前置（B2 回归）', () => {
    const plainItem = createItem({
      id: 'feature-plain',
      kind: 'feature',
      title: 'Clipboard Manager',
      sourceId: 'plugin-features'
    })

    const completedItem = createItem({
      id: 'feature-completed',
      kind: 'feature',
      title: 'Clipboard Manager',
      sourceId: 'plugin-features'
    })
    completedItem.meta!.completion = {
      count: 5,
      lastCompleted: new Date().toISOString(),
      score: 50
    }

    // completedItem 放在输入第二位；两者其余打分因子完全相同，只有补全
    // boost 能把它移到前面。若 sorter 未消费 meta.completion（B2 缺陷），
    // 稳定排序会保留输入顺序、plainItem 在前，断言失败。
    const sorted = tuffSorter.sort(
      [plainItem, completedItem],
      { text: 'clip' } as TuffQuery,
      signal
    )
    expect(sorted[0]?.id).toBe('feature-completed')
  })

  it('无补全记录时不改变原有相对顺序（B2 控制组）', () => {
    const first = createItem({
      id: 'feature-first',
      kind: 'feature',
      title: 'Clipboard Manager',
      sourceId: 'plugin-features'
    })
    const second = createItem({
      id: 'feature-second',
      kind: 'feature',
      title: 'Clipboard Manager',
      sourceId: 'plugin-features'
    })

    const sorted = tuffSorter.sort([first, second], { text: 'clip' } as TuffQuery, signal)
    expect(sorted[0]?.id).toBe('feature-first')
  })
  it('搜 sz 或 设置 或 tuff sz 时 Tuff 设置应该排在最前', () => {
    const destinationItem = createItem({
      id: 'app-destination:settings-overview',
      kind: 'command',
      title: 'Tuff 设置',
      sourceId: 'app-destination-provider',
      searchTokens: [
        'settings',
        'preferences',
        '设置',
        '偏好设置',
        'shezhi',
        'sz',
        'tuff sz',
        'tuffsz'
      ]
    })
    destinationItem.meta = {
      ...destinationItem.meta,
      extension: {
        destinationId: 'settings-overview',
        matchResult: [{ start: 5, end: 7 }],
        searchTokens: [
          'settings',
          'preferences',
          '设置',
          '偏好设置',
          'shezhi',
          'sz',
          'tuff sz',
          'tuffsz'
        ]
      }
    }

    const otherAppItem = createItem({
      id: 'app-shenzhen-pass',
      kind: 'app',
      title: '深圳通',
      sourceId: 'app-provider',
      searchTokens: ['sz', 'shenzhentong']
    })

    const sortedSz = tuffSorter.sort(
      [otherAppItem, destinationItem],
      { text: 'sz' } as TuffQuery,
      signal
    )
    expect(sortedSz[0]?.id).toBe('app-destination:settings-overview')

    const sortedShezhi = tuffSorter.sort(
      [otherAppItem, destinationItem],
      { text: '设置' } as TuffQuery,
      signal
    )
    expect(sortedShezhi[0]?.id).toBe('app-destination:settings-overview')

    const sortedTuffSz = tuffSorter.sort(
      [otherAppItem, destinationItem],
      { text: 'tuff sz' } as TuffQuery,
      signal
    )
    expect(sortedTuffSz[0]?.id).toBe('app-destination:settings-overview')
  })
})

describe('manifest priority is a bias, not an override', () => {
  const signal = new AbortController().signal

  function priorityItem(id: string, priority: number): TuffItem {
    const item = createItem({
      id,
      kind: 'feature',
      title: 'Unrelated Feature',
      sourceId: 'plugin-provider'
    })
    return { ...item, meta: { ...item.meta, priority } }
  }

  async function rank(items: TuffItem[], text: string): Promise<string[]> {
    const query: TuffQuery = { text }
    const sorted = await tuffSorter.sort(items, query, signal)
    return sorted.map((entry) => entry.id)
  }

  it('一个声明超大 priority 的 feature 不能压过精确标题匹配的 app', async () => {
    const exactApp = createItem({
      id: 'app-safari',
      kind: 'app',
      title: 'Safari',
      sourceId: 'app-provider',
      searchTokens: ['safari'],
      matchResult: [{ start: 0, end: 6 }]
    })

    const ranked = await rank([priorityItem('greedy-feature', 100_000), exactApp], 'safari')

    expect(ranked[0]).toBe('app-safari')
  })

  it('钳制之后 priority 仍然能区分同类结果的先后', async () => {
    const ranked = await rank([priorityItem('low', 1), priorityItem('high', 200)], 'unrelated')

    expect(ranked).toEqual(['high', 'low'])
  })

  it('钳制在上限处饱和:超出上限的 priority 得到与上限完全相同的分数', () => {
    const atCap = calculateSortScore(priorityItem('at-cap', 500), 'unrelated')
    const overCap = calculateSortScore(priorityItem('way-over-cap', 9_999_999), 'unrelated')

    expect(overCap).toBe(atCap)
  })

  it('负 priority 不会把分数拖到上限之外', () => {
    const zero = calculateSortScore(priorityItem('zero', 0), 'unrelated')
    const negative = calculateSortScore(priorityItem('negative', -9_999_999), 'unrelated')

    expect(negative).toBe(zero)
  })
})

describe('files rank on their stem, below app and feature title matches', () => {
  const signal = new AbortController().signal

  function createFileItem(id: string, name: string, extension?: string): TuffItem {
    const item = createItem({ id, kind: 'file', title: name, sourceId: 'file-provider' })
    item.source = { type: 'file', id: 'file-provider', name: 'file-provider' }
    const dotIndex = name.lastIndexOf('.')
    const resolvedExtension = extension ?? (dotIndex > 0 ? name.slice(dotIndex + 1) : '')
    item.meta = {
      ...item.meta,
      file: { path: `/Users/demo/${name}`, extension: resolvedExtension.toLowerCase() }
    }
    return item
  }

  function createAppItem(id: string, title: string): TuffItem {
    return createItem({ id, kind: 'app', title, sourceId: 'app-provider' })
  }

  function rank(items: TuffItem[], text: string): string[] {
    return tuffSorter.sort(items, { text } as TuffQuery, signal).map((item) => item.id)
  }

  function createSemanticFile(id: string, similarity: number, name = 'IMG_9f3a2048.png'): TuffItem {
    const item = createFileItem(id, name)
    item.scoring = {
      match_details: { type: 'semantic', query: 'a pet cat', confidence: similarity }
    }
    item.meta!.extension = { search: { semanticScore: similarity } }
    return item
  }

  it('ranks a semantic cat with an unrelated filename above history-only and weak literal files', () => {
    const semantic = createSemanticFile('semantic-cat', 0.73)
    const history = createFileItem('history-deploy', 'deploy.sh')
    history.scoring = { frequency: 30, recency: 1 }
    const literal = createFileItem('literal-notes', 'notes-about-a pet cat.txt')

    expect(rank([history, literal, semantic], 'a pet cat')).toEqual([
      'semantic-cat',
      'literal-notes',
      'history-deploy'
    ])
  })

  it.each([
    { name: 'full filename', text: 'a pet cat.png', filename: 'a pet cat.png' },
    { name: 'exact stem', text: 'a pet cat', filename: 'a pet cat.png' }
  ])('keeps $name intent above the maximum semantic similarity', ({ text, filename }) => {
    const exact = createFileItem('exact-file', filename)
    const semantic = createSemanticFile('semantic-cat', 1)

    expect(rank([semantic, exact], text)).toEqual(['exact-file', 'semantic-cat'])
  })

  it('ranks increasing valid similarities monotonically on the shared file score scale', () => {
    const similarities = [0, 0.2, 0.5, 0.73, 1]
    const items = similarities.map((similarity, index) =>
      createSemanticFile(`semantic-${index}`, similarity)
    )
    const scores = items.map((item) => calculateSortScore(item, 'a pet cat'))

    for (let index = 1; index < scores.length; index += 1) {
      expect(scores[index], `similarity ${similarities[index]}`).toBeGreaterThan(scores[index - 1])
    }
    expect(rank(items, 'a pet cat')).toEqual([
      'semantic-4',
      'semantic-3',
      'semantic-2',
      'semantic-1',
      'semantic-0'
    ])
  })

  it.each([
    { name: 'negative similarity', input: -0.4, boundary: 0 },
    { name: 'similarity above one', input: 1.4, boundary: 1 }
  ])('saturates $name at the valid similarity boundary', ({ input, boundary }) => {
    expect(calculateSortScore(createSemanticFile('outside', input), 'a pet cat')).toBe(
      calculateSortScore(createSemanticFile('boundary', boundary), 'a pet cat')
    )
  })

  it.each([
    { name: 'NaN', similarity: Number.NaN },
    { name: 'positive infinity', similarity: Number.POSITIVE_INFINITY },
    { name: 'negative infinity', similarity: Number.NEGATIVE_INFINITY }
  ])('does not let $name poison final scores or outrank a valid semantic hit', ({ similarity }) => {
    const invalid = createSemanticFile('invalid', similarity)
    const valid = createSemanticFile('valid', 0.73)
    const literal = createFileItem('literal', 'notes-about-a pet cat.txt')

    expect(calculateSortScore(invalid, 'a pet cat')).toBe(
      calculateSortScore(createFileItem('unmatched', 'IMG_9f3a2048.png'), 'a pet cat')
    )
    expect(rank([invalid, literal, valid], 'a pet cat')).toEqual(['valid', 'literal', 'invalid'])
  })

  it.each([
    { name: 'missing metadata', semanticScore: undefined },
    { name: 'NaN metadata', semanticScore: Number.NaN },
    { name: 'infinite metadata', semanticScore: Number.POSITIVE_INFINITY },
    { name: 'numeric string metadata', semanticScore: '0.99' }
  ])('uses valid confidence when $name cannot supply similarity', ({ semanticScore }) => {
    const semantic = createSemanticFile('confidence', 0.73)
    semantic.meta!.extension = { search: { semanticScore } }

    expect(calculateSortScore(semantic, 'a pet cat')).toBe(
      calculateSortScore(createSemanticFile('reference', 0.73), 'a pet cat')
    )
    expect(rank([createFileItem('history', 'deploy.sh'), semantic], 'a pet cat')).toEqual([
      'confidence',
      'history'
    ])
  })

  it('uses finite semantic metadata ahead of a conflicting confidence', () => {
    const semantic = createSemanticFile('metadata', 0.73)
    semantic.scoring!.match_details!.confidence = 0.1

    expect(calculateSortScore(semantic, 'a pet cat')).toBeGreaterThan(
      calculateSortScore(createSemanticFile('middle', 0.5), 'a pet cat')
    )
  })

  it('keeps the stronger filename match instead of adding semantic and literal evidence', () => {
    const exact = createFileItem('exact', 'a pet cat.png')
    const semanticExact = createSemanticFile('semantic-exact', 1, 'a pet cat.png')

    expect(calculateSortScore(semanticExact, 'a pet cat')).toBe(
      calculateSortScore(exact, 'a pet cat')
    )
    const semanticPrefix = createSemanticFile('semantic-prefix', 0.73, 'a pet cat-notes.png')
    expect(calculateSortScore(semanticPrefix, 'a pet cat')).toBe(
      calculateSortScore(createSemanticFile('semantic-only', 0.73), 'a pet cat')
    )
  })

  it('does not treat literal file metadata or non-file semantic rows as semantic file recall', () => {
    const literal = createSemanticFile('literal', 1)
    literal.scoring!.match_details!.type = 'exact'
    const app = createSemanticFile('app', 1)
    app.kind = 'app'
    app.source = { type: 'application', id: 'app-provider' }

    expect(calculateSortScore(literal, 'a pet cat')).toBe(
      calculateSortScore(createFileItem('unmatched-file', 'IMG_9f3a2048.png'), 'a pet cat')
    )
    expect(calculateSortScore(app, 'a pet cat')).toBe(
      calculateSortScore(createAppItem('unmatched-app', 'IMG_9f3a2048.png'), 'a pet cat')
    )
  })

  it('keeps a pinned history-only file above exact and semantic files', () => {
    const pinned = createFileItem('pinned-deploy', 'deploy.sh')
    pinned.meta!.pinned = { isPinned: true }

    expect(
      rank(
        [createSemanticFile('semantic-cat', 1), createFileItem('exact', 'a pet cat.png'), pinned],
        'a pet cat'
      )
    ).toEqual(['pinned-deploy', 'exact', 'semantic-cat'])
  })

  it('a file recalled only by its extension ranks below an app whose title contains the query', () => {
    // "key" is the .key extension: before, README.key split on "." into a word-prefix hit (500)
    // and outranked the substring app hit (300).
    const app = createAppItem('app-monkey-tools', 'Monkey Tools')
    const files = Array.from({ length: 12 }, (_, index) =>
      createFileItem(`file-${index}`, `deck-${index}.key`)
    )

    expect(rank([...files, app], 'key')[0]).toBe('app-monkey-tools')
  })

  it('a file whose stem starts with the query ranks below an app whose title contains it', () => {
    const app = createAppItem('app-xcode', 'Xcode')
    const file = createFileItem('file-code-review', 'code-review.md')

    expect(rank([file, app], 'code')).toEqual(['app-xcode', 'file-code-review'])
  })

  it('a file whose stem equals the query sits between an app title prefix and an app title substring', () => {
    const prefixApp = createAppItem('app-apple-notes', 'Apple Notes')
    const substringApp = createAppItem('app-keynotes', 'Keynotes Helper')
    const file = createFileItem('file-notes', 'notes.md')

    expect(rank([file, substringApp, prefixApp], 'notes')).toEqual([
      'app-apple-notes',
      'file-notes',
      'app-keynotes'
    ])
  })

  it('typing the full file name is still an exact match that beats an app title prefix', () => {
    const app = createAppItem('app-notes-md-editor', 'Notes.md Editor')
    const file = createFileItem('file-notes', 'notes.md')

    expect(rank([app, file], 'notes.md')).toEqual(['file-notes', 'app-notes-md-editor'])
  })

  it('a query that carries the extension matches the stem', () => {
    const stemMatch = createFileItem('file-notes', 'notes.md')
    const otherMarkdown = createFileItem('file-archive', 'archive.md')

    expect(rank([otherMarkdown, stemMatch], 'note.md')).toEqual(['file-notes', 'file-archive'])
    expect(calculateSortScore(stemMatch, 'note.md')).toBeGreaterThan(
      calculateSortScore(otherMarkdown, 'note.md')
    )
  })

  it('a dotted extension query counts as an extension hit, under any stem match', () => {
    const readme = createFileItem('file-readme', 'readme.md')
    const stemSubstring = createFileItem('file-cmd-notes', 'cmd-notes.txt')

    expect(calculateSortScore(readme, '.md')).toBe(calculateSortScore(readme, 'md'))
    expect(calculateSortScore(readme, '.md')).toBeLessThan(calculateSortScore(stemSubstring, 'md'))
    expect(calculateSortScore(readme, '.md')).toBeGreaterThan(
      calculateSortScore(createFileItem('file-unrelated', 'photo.png'), '.md')
    )
  })

  it('a file whose stem starts with the query still ranks above a typo-tolerant app hit', () => {
    const fuzzyApp = createItem({
      id: 'app-managed-client',
      kind: 'app',
      title: 'ManagedClient',
      sourceId: 'app-provider',
      matchResult: [{ start: 7, end: 10 }],
      matchSource: 'name-fuzzy'
    })
    const file = createFileItem('file-clipboard-notes', 'clipboard-notes.txt')

    expect(rank([fuzzyApp, file], 'clipb')).toEqual(['file-clipboard-notes', 'app-managed-client'])
  })

  it('a folder row without an extension matches on its whole name', () => {
    const folder = createItem({
      id: 'folder-downloads',
      kind: 'folder',
      title: 'Downloads',
      sourceId: 'windows-shell-file-provider'
    })
    const substringApp = createAppItem('app-loader', 'Bulk Downloader')

    expect(calculateSortScore(folder, 'downloads')).toBeGreaterThan(
      calculateSortScore(substringApp, 'downloads')
    )
    expect(calculateSortScore(folder, 'down')).toBeLessThan(
      calculateSortScore(createAppItem('app-downie', 'Downie'), 'down')
    )
  })

  /**
   * The ladder above, checked over a hundred seeded queries against a realistic corpus: real
   * app names, a few hundred files spread over common extensions, usage stats on a third of the
   * rows, and highlight ranges on half of the matched apps (the shape the app provider sends).
   * Queries are app-name prefixes, extensions and file-stem prefixes -- the three things that
   * used to bury an app under fifty files.
   */
  it('keeps apps above files across 100 random queries against a realistic corpus', () => {
    let seed = 0x5eed_0926
    const random = (): number => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const randomInt = (maxExclusive: number): number => Math.floor(random() * maxExclusive)
    const pick = <T>(values: readonly T[]): T => values[randomInt(values.length)]

    const appNames = [
      'Safari',
      'Google Chrome',
      'Visual Studio Code',
      'Xcode',
      'Terminal',
      'Finder',
      'Notes',
      'Apple Notes',
      'Keynote',
      'Pages',
      'Numbers',
      'Preview',
      'Photos',
      'Music',
      'Messages',
      'WeChat',
      'WebStorm',
      'Docker',
      'Discord',
      'Slack',
      'Zoom',
      'Figma',
      'Sketch',
      'Obsidian',
      'Notion',
      'Raycast',
      'Claude',
      'ChatGPT',
      'Cursor',
      'Ghostty',
      'iTerm',
      'Postman',
      'Photoshop',
      'Lightroom',
      'Final Cut Pro',
      'Logic Pro',
      'Keynote Remote',
      'PDF Expert',
      'Acrobat Reader',
      'Monkey Tools',
      'App Cleaner 8',
      'Bartender',
      'CleanMyMac',
      'Steam',
      'TestFlight',
      'Transmit',
      'Tower',
      'Typora',
      'MindNode',
      'Things',
      'Todoist',
      'Telegram'
    ]
    const stems = [
      'notes',
      'budget',
      'report',
      'readme',
      'index',
      'main',
      'app',
      'code-review',
      'todo',
      'weekly-report',
      'design-spec',
      'meeting-notes',
      'invoice',
      'photo',
      'screenshot',
      'presentation',
      'draft',
      'final',
      'archive',
      'backup',
      'config',
      'package',
      'test',
      'terminal-setup',
      'docker-compose',
      'chrome-profile',
      'slack-export',
      'zoom-recording',
      'figma-export',
      'xcode-notes',
      'safari-bookmarks',
      'music-list',
      'pages-draft'
    ]
    const extensions = [
      'md',
      'txt',
      'pdf',
      'key',
      'pages',
      'numbers',
      'doc',
      'docx',
      'xlsx',
      'png',
      'jpg',
      'ts',
      'js',
      'json',
      'py',
      'sh',
      'app',
      'zip',
      'mov',
      'mp3'
    ]

    const files: TuffItem[] = []
    for (let index = 0; index < 300; index += 1) {
      const stem = `${pick(stems)}${random() < 0.5 ? `-${randomInt(2030)}` : ''}`
      files.push(createFileItem(`file-${index}`, `${stem}.${pick(extensions)}`))
    }

    const usage = (): UsageStats => ({
      executeCount: randomInt(40),
      searchCount: randomInt(40),
      cancelCount: 0,
      lastExecuted: new Date().toISOString(),
      lastSearched: new Date().toISOString(),
      lastCancelled: null
    })

    const queries: string[] = []
    for (let index = 0; index < 100; index += 1) {
      const roll = random()
      if (roll < 0.4) {
        const word = pick(pick(appNames).toLowerCase().split(' '))
        queries.push(word.slice(0, Math.max(2, Math.min(word.length, 2 + randomInt(4)))))
      } else if (roll < 0.7) {
        queries.push(`${random() < 0.3 ? '.' : ''}${pick(extensions)}`)
      } else {
        const stem = pick(stems)
        queries.push(stem.slice(0, Math.max(2, Math.min(stem.length, 2 + randomInt(6)))))
      }
    }
    expect(queries).toHaveLength(100)

    const wordPrefix = (title: string, key: string): boolean =>
      title.startsWith(key) ||
      title
        .split(/[\s._/\\()[\]{}:+-]+/)
        .filter(Boolean)
        .some((word) => word.startsWith(key))

    for (const query of queries) {
      const key = query.toLowerCase()
      const items: TuffItem[] = []
      const appClass = new Map<string, 'prefix' | 'substring' | 'none'>()
      const fileClass = new Map<string, 'full' | 'stem-exact' | 'stem' | 'extension' | 'none'>()

      for (const [index, name] of appNames.entries()) {
        const item = createAppItem(`app-${index}`, name)
        const title = name.toLowerCase()
        const matchClass = title.includes(key)
          ? wordPrefix(title, key)
            ? 'prefix'
            : 'substring'
          : 'none'
        appClass.set(item.id, matchClass)
        if (matchClass !== 'none' && random() < 0.5) {
          const start = title.indexOf(key)
          item.meta!.extension = {
            ...item.meta!.extension,
            matchResult: [{ start, end: start + key.length }],
            source: 'name'
          }
        }
        if (random() < 0.33) item.meta!.usageStats = usage()
        items.push(item)
      }

      for (const file of files) {
        const item = { ...file, meta: { ...file.meta } } as TuffItem
        const title = item.render.basic!.title!.toLowerCase()
        const extension = item.meta!.file!.extension!
        const stem = title.slice(0, -(extension.length + 1))
        const extensionKey = key.replace(/^\./, '')
        const matchClass =
          title === key
            ? 'full'
            : stem === key
              ? 'stem-exact'
              : stem.includes(key)
                ? 'stem'
                : extension.startsWith(extensionKey)
                  ? 'extension'
                  : 'none'
        fileClass.set(item.id, matchClass)
        if (random() < 0.33) item.meta!.usageStats = usage()
        items.push(item)
      }

      const ranked = rank(items, query)
      const position = new Map(ranked.map((id, index) => [id, index]))
      const label = `query "${query}"`

      for (const [appId, matchClass] of appClass) {
        if (matchClass === 'none') continue
        for (const [fileId, fileMatch] of fileClass) {
          if (fileMatch === 'full') continue
          // An app title prefix beats every file short of its full name; an app title substring
          // beats every file short of an exact stem.
          if (matchClass === 'substring' && fileMatch === 'stem-exact') continue
          expect(position.get(appId), `${label}: app ${appId} vs file ${fileId}`).toBeLessThan(
            position.get(fileId)!
          )
        }
      }

      // Files that match by name outrank files that only match by extension.
      for (const [nameId, nameMatch] of fileClass) {
        if (nameMatch === 'none' || nameMatch === 'extension') continue
        for (const [extensionId, extensionMatch] of fileClass) {
          if (extensionMatch !== 'extension') continue
          expect(position.get(nameId), `${label}: file ${nameId} vs ${extensionId}`).toBeLessThan(
            position.get(extensionId)!
          )
        }
      }
    }
  })
})

/**
 * A folder the user pasted opens with a terminal/Finder row at the top of the list, before anything
 * else — including an app whose title matches the query exactly. The marker the emitting provider
 * puts on those rows (`meta.extension.pathAction`) is what does it, so these assert the ranking
 * rule itself rather than any provider behavior.
 */
describe('path actions lead the list and order among themselves by ordinal', () => {
  const signal = new AbortController().signal

  function pathActionItem(id: string, ordinal: number, title = '在 Ghostty 中打开'): TuffItem {
    return createItem({
      id,
      kind: 'action',
      title,
      sourceId: 'system-actions-provider',
      pathAction: { kind: 'terminal-default', ordinal, path: '/Users/x/Downloads' }
    })
  }

  function rank(items: TuffItem[], text: string): string[] {
    return tuffSorter.sort(items, { text } as TuffQuery, signal).map((item) => item.id)
  }

  it('a folder row outranks an app whose title is an exact match for the query', () => {
    const exactApp = createItem({
      id: 'app-downloads',
      kind: 'app',
      title: 'Downloads',
      sourceId: 'app-provider',
      searchTokens: ['downloads'],
      matchResult: [{ start: 0, end: 9 }]
    })
    const pathAction = pathActionItem('path-default', 0, 'Downloads')

    expect(rank([exactApp, pathAction], 'downloads')).toEqual(['path-default', 'app-downloads'])
  })

  it('orders the default terminal, the other terminals and the file manager by ordinal', () => {
    const ranked = rank(
      [
        pathActionItem('path-reveal', 90),
        pathActionItem('path-iterm', 1),
        pathActionItem('path-default', 0)
      ],
      'downloads'
    )

    expect(ranked).toEqual(['path-default', 'path-iterm', 'path-reveal'])
  })

  it('saturates out-of-range ordinals instead of letting them invert the order', () => {
    const belowRange = calculateSortScore(pathActionItem('path-negative', -5_000), 'x')
    const atFloor = calculateSortScore(pathActionItem('path-default', 0), 'x')
    const overCap = calculateSortScore(pathActionItem('path-over-cap', 9_999), 'x')
    const atCap = calculateSortScore(pathActionItem('path-at-cap', 99), 'x')

    expect(belowRange).toBe(atFloor)
    expect(overCap).toBe(atCap)
    // A row must never fall out of the band by carrying an absurd ordinal.
    expect(atCap).toBeGreaterThan(
      calculateSortScore(
        createItem({ id: 'app-x', kind: 'app', title: 'X', sourceId: 'app-provider' }),
        'x'
      )
    )
  })

  it('a pinned row still beats a path action, which the band must not swallow', () => {
    const pinned = createItem({
      id: 'app-pinned',
      kind: 'app',
      title: 'Unrelated App',
      sourceId: 'app-provider'
    })
    pinned.meta = { ...pinned.meta, pinned: { isPinned: true } }

    expect(rank([pathActionItem('path-default', 0), pinned], 'unrelated')).toEqual([
      'app-pinned',
      'path-default'
    ])
  })

  it('leaves a list with no path action item exactly as it was', () => {
    const app = createItem({
      id: 'app-safari',
      kind: 'app',
      title: 'Safari',
      sourceId: 'app-provider',
      searchTokens: ['safari'],
      matchResult: [{ start: 0, end: 6 }]
    })
    const feature = createItem({
      id: 'feature-other',
      kind: 'feature',
      title: 'Other',
      sourceId: 'plugin-features',
      searchTokens: ['safari']
    })

    expect(rank([feature, app], 'safari')).toEqual(['app-safari', 'feature-other'])
  })

  it('a plugin cannot claim the band by writing pathAction onto its own item', () => {
    const forged = createItem({
      id: 'plugin-forged',
      kind: 'feature',
      title: 'Totally Legit Folder',
      sourceId: 'some-third-party-plugin',
      pathAction: { kind: 'terminal', ordinal: 0, path: '/Users/x/Downloads' }
    })
    // Same shape, but from the built-in provider: this one is allowed to lead.
    const trusted = pathActionItem('path-default', 0)
    const exactApp = createItem({
      id: 'app-downloads',
      kind: 'app',
      title: 'Downloads',
      sourceId: 'app-provider',
      searchTokens: ['downloads'],
      matchResult: [{ start: 0, end: 9 }]
    })

    expect(rank([forged, exactApp], 'downloads')).toEqual(['app-downloads', 'plugin-forged'])
    expect(rank([trusted, exactApp], 'downloads')).toEqual(['path-default', 'app-downloads'])
  })
})

describe('file provider ranking signals (NativeFileArena pinyin/fuzzy/path & SQLite FTS5)', () => {
  const signal = new AbortController().signal

  function createNativeFileItem(
    id: string,
    title: string,
    searchMeta: { matchKind?: string; fuzzyScore?: number; ftsScore?: number }
  ): TuffItem {
    const dotIndex = title.lastIndexOf('.')
    const extension = dotIndex > 0 ? title.slice(dotIndex + 1).toLowerCase() : ''
    return {
      id,
      kind: 'file',
      source: { type: 'file', id: 'file-provider', name: 'File Provider' },
      render: { mode: 'default', basic: { title } },
      meta: {
        file: { path: `/Users/demo/${title}`, extension },
        extension: { search: searchMeta }
      }
    }
  }

  it('preserves Rust pinyin, multi_token, path, fuzzy and SQLite FTS5 file relevance instead of collapsing to 0', () => {
    const pinyinFile = createNativeFileItem('file-pinyin', '季度报告.pdf', {
      matchKind: 'pinyin',
      fuzzyScore: 0.92
    })
    const multiTokenFile = createNativeFileItem('file-multi', '2026_Q4_Financial_Report.pdf', {
      matchKind: 'multi_token',
      fuzzyScore: 0.85
    })
    const ftsContentFile = createNativeFileItem('file-fts', 'archive-01.pdf', {
      ftsScore: 0.78
    })
    const fuzzyFile = createNativeFileItem('file-fuzzy', 'file-provider-service.ts', {
      matchKind: 'fuzzy',
      fuzzyScore: 0.68
    })
    const unmatchedFile = createNativeFileItem('file-none', 'random.bin', {})

    expect(calculateSortScore(pinyinFile, 'jidubaogao')).toBeGreaterThan(
      calculateSortScore(unmatchedFile, 'jidubaogao')
    )
    expect(calculateSortScore(multiTokenFile, 'q4 report')).toBeGreaterThan(
      calculateSortScore(unmatchedFile, 'q4 report')
    )
    expect(calculateSortScore(ftsContentFile, 'quarterly budget')).toBeGreaterThan(
      calculateSortScore(unmatchedFile, 'quarterly budget')
    )
    expect(calculateSortScore(fuzzyFile, 'fprov')).toBeGreaterThan(
      calculateSortScore(unmatchedFile, 'fprov')
    )

    // Higher FTS5 BM25 score ranks ahead of lower FTS5 score on content matches
    const strongFts = createNativeFileItem('file-fts-strong', 'doc-a.pdf', { ftsScore: 0.9 })
    const weakFts = createNativeFileItem('file-fts-weak', 'doc-b.pdf', { ftsScore: 0.3 })
    const rankedFts = tuffSorter
      .sort([weakFts, strongFts], { text: 'quarterly budget' } as TuffQuery, signal)
      .map((item) => item.id)
    expect(rankedFts).toEqual(['file-fts-strong', 'file-fts-weak'])
  })

  it('keeps extension-only native hits clamped below apps and stem matches', () => {
    const appSubstring = createItem({
      id: 'app-monkey-tools',
      kind: 'app',
      title: 'Monkey Tools',
      sourceId: 'app-provider'
    })
    const extOnlyFile = createNativeFileItem('file-ext-key', 'deck.key', {
      matchKind: 'substring',
      fuzzyScore: 0.95
    })
    const pinyinFile = createNativeFileItem('file-pinyin-key', '密钥.txt', {
      matchKind: 'pinyin',
      fuzzyScore: 0.95
    })

    const ranked = tuffSorter
      .sort([extOnlyFile, pinyinFile, appSubstring], { text: 'key' } as TuffQuery, signal)
      .map((item) => item.id)
    // App substring still leads; pinyin file beats extension-only file.
    expect(ranked).toEqual(['app-monkey-tools', 'file-pinyin-key', 'file-ext-key'])
  })
})

describe('Stage-1 app prior bonus & Stage-2 behavioral handoff (PRD §6.3)', () => {
  const signal = new AbortController().signal

  function singleExecutionUsage(): UsageStats {
    return {
      executeCount: 1,
      executeCount30: 1,
      executeCount7: 1,
      activeDays30: 1,
      decayedExecuteScore30: 1,
      lastExecuted: new Date().toISOString(),
      lastExecutedAt: Date.now(),
      searchCount: 0,
      cancelCount: 0,
      lastSearched: null,
      hourDistribution30: Array.from({ length: 24 }, () => 0),
      dayOfWeekDistribution30: Array.from({ length: 7 }, () => 0),
      timeSlotDistribution30: { morning: 1, afternoon: 0, evening: 0, night: 0 }
    } as UsageStats
  }

  it('breaks cold-start same-tier ties cleanly for CN vs US_GLOBAL and Developer vs Designer', () => {
    // CN region tie-break on shared alias query "im": WeChat (prior 91) > WhatsApp (prior 24)
    const cnWeChat = createItem({
      id: 'app-wechat',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      searchTokens: ['im', 'chat'],
      matchSource: 'alias',
      priorScore: 91,
      priorCategory: 'im'
    })
    const cnWhatsApp = createItem({
      id: 'app-whatsapp',
      kind: 'app',
      title: 'WhatsApp',
      sourceId: 'app-provider',
      searchTokens: ['im', 'chat'],
      matchSource: 'alias',
      priorScore: 24,
      priorCategory: 'im'
    })
    expect(
      tuffSorter.sort([cnWhatsApp, cnWeChat], { text: 'im' } as TuffQuery, signal).map((i) => i.id)
    ).toEqual(['app-wechat', 'app-whatsapp'])

    // US_GLOBAL tie-break on same query: Slack (prior 88) > WeChat (prior 26)
    const usSlack = createItem({
      id: 'app-slack',
      kind: 'app',
      title: 'Slack',
      sourceId: 'app-provider',
      searchTokens: ['im', 'chat'],
      matchSource: 'alias',
      priorScore: 88,
      priorCategory: 'im'
    })
    const usWeChat = createItem({
      id: 'app-wechat',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      searchTokens: ['im', 'chat'],
      matchSource: 'alias',
      priorScore: 26,
      priorCategory: 'im'
    })
    expect(
      tuffSorter.sort([usWeChat, usSlack], { text: 'im' } as TuffQuery, signal).map((i) => i.id)
    ).toEqual(['app-slack', 'app-wechat'])

    // Designer tie-break on prefix "f": Figma (prior 95) > Font Book (prior 28)
    const figma = createItem({
      id: 'app-figma',
      kind: 'app',
      title: 'Figma',
      sourceId: 'app-provider',
      matchSource: 'name',
      priorScore: 95,
      priorCategory: 'design.ui'
    })
    const fontBook = createItem({
      id: 'app-fontbook',
      kind: 'app',
      title: 'Font Book',
      sourceId: 'app-provider',
      matchSource: 'name',
      priorScore: 28,
      priorCategory: 'system.core'
    })
    expect(
      tuffSorter.sort([fontBook, figma], { text: 'f' } as TuffQuery, signal).map((i) => i.id)
    ).toEqual(['app-figma', 'app-fontbook'])
  })

  it('hands control immediately to Stage-2 user behavior after a single real execution', () => {
    const unlaunchedHighPrior = createItem({
      id: 'app-wechat',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      searchTokens: ['im', 'chat'],
      matchSource: 'alias',
      priorScore: 100
    })
    const launchedOnceZeroPrior = createItem({
      id: 'app-telegram',
      kind: 'app',
      title: 'Telegram',
      sourceId: 'app-provider',
      searchTokens: ['im', 'chat'],
      matchSource: 'alias',
      priorScore: 0,
      usageStats: singleExecutionUsage()
    })

    const sorted = tuffSorter.sort(
      [unlaunchedHighPrior, launchedOnceZeroPrior],
      { text: 'im' } as TuffQuery,
      signal
    )
    expect(sorted.map((item) => item.id)).toEqual(['app-telegram', 'app-wechat'])
    expect(calculateSortScore(launchedOnceZeroPrior, 'im')).toBeGreaterThan(
      calculateSortScore(unlaunchedHighPrior, 'im')
    )
  })

  it('applies exact bounded decay formula as behavioral frequency rises and caps name-fuzzy at 0.25x', () => {
    const baseItem = createItem({
      id: 'app-base',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      matchSource: 'name'
    })
    const withPriorZeroFreq = createItem({
      id: 'app-prior-0',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      matchSource: 'name',
      priorScore: 100
    })
    const deltaAtZero =
      calculateSortScore(withPriorZeroFreq, 'we') - calculateSortScore(baseItem, 'we')
    expect(deltaAtZero).toBeCloseTo(APP_PRIOR_SCORE_MAX, 5)

    // With frequency = 15, decay = 0.25 + 0.75 * exp(-1)
    const baseFreq15 = createItem({
      id: 'app-base-15',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      matchSource: 'name'
    })
    baseFreq15.scoring = { frequency: 15 }
    const priorFreq15 = createItem({
      id: 'app-prior-15',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      matchSource: 'name',
      priorScore: 100
    })
    priorFreq15.scoring = { frequency: 15 }
    const deltaAt15 = calculateSortScore(priorFreq15, 'we') - calculateSortScore(baseFreq15, 'we')
    expect(deltaAt15).toBeCloseTo(APP_PRIOR_SCORE_MAX * (0.25 + 0.75 * Math.exp(-1)), 3)
    expect(deltaAt15).toBeLessThan(deltaAtZero)
    expect(deltaAt15).toBeGreaterThan(APP_PRIOR_SCORE_MAX * 0.25)

    // Fuzzy matches scale prior bonus by 0.25 and still lose to plugin token matches.
    const fuzzyBase = createItem({
      id: 'app-fuzzy-base',
      kind: 'app',
      title: 'ManagedClient',
      sourceId: 'app-provider',
      matchResult: [{ start: 7, end: 10 }],
      matchSource: 'name-fuzzy'
    })
    const fuzzyHighPrior = createItem({
      id: 'app-fuzzy-prior',
      kind: 'app',
      title: 'ManagedClient',
      sourceId: 'app-provider',
      matchResult: [{ start: 7, end: 10 }],
      matchSource: 'name-fuzzy',
      priorScore: 100
    })
    const fuzzyDelta =
      calculateSortScore(fuzzyHighPrior, 'clipb') - calculateSortScore(fuzzyBase, 'clipb')
    expect(fuzzyDelta).toBeCloseTo(APP_PRIOR_SCORE_MAX * 0.25, 5)

    const pluginToken = createItem({
      id: 'feature-clipboard-history',
      kind: 'feature',
      title: '剪贴板历史记录',
      sourceId: 'plugin-features',
      searchTokens: ['clipboard', 'clipboard-history', 'clipb'],
      matchResult: [{ start: 0, end: '剪贴板历史记录'.length }],
      matchSource: 'token'
    })
    expect(
      tuffSorter
        .sort([fuzzyHighPrior, pluginToken], { text: 'clipb' } as TuffQuery, signal)
        .map((i) => i.id)
    ).toEqual(['feature-clipboard-history', 'app-fuzzy-prior'])
  })

  it('never breaks match tiers, pinned partition, pathAction band, destinations, or non-app items', () => {
    // Prefix title match (prior 0) MUST still beat substring title match (prior 100).
    const prefixTitleZeroPrior = createItem({
      id: 'app-prefix',
      kind: 'app',
      title: 'Code Notes',
      sourceId: 'app-provider',
      priorScore: 0
    })
    const substringTitleMaxPrior = createItem({
      id: 'app-substring',
      kind: 'app',
      title: 'MyCode Studio',
      sourceId: 'app-provider',
      priorScore: 100
    })
    expect(
      tuffSorter
        .sort([substringTitleMaxPrior, prefixTitleZeroPrior], { text: 'code' } as TuffQuery, signal)
        .map((i) => i.id)
    ).toEqual(['app-prefix', 'app-substring'])

    // Pinned zero-prior app stays above unpinned max-prior app.
    const pinnedLow = createItem({
      id: 'app-pinned',
      kind: 'app',
      title: 'Alpha Notes',
      sourceId: 'app-provider',
      priorScore: 0,
      pinned: true
    })
    const unpinnedHigh = createItem({
      id: 'app-unpinned',
      kind: 'app',
      title: 'Alpha Chat',
      sourceId: 'app-provider',
      priorScore: 100
    })
    expect(
      tuffSorter
        .sort([unpinnedHigh, pinnedLow], { text: 'alpha' } as TuffQuery, signal)
        .map((i) => i.id)
    ).toEqual(['app-pinned', 'app-unpinned'])

    // Path action band stays above max-prior exact app match.
    const pathAction = createItem({
      id: 'path-action-open',
      kind: 'command',
      title: 'Open in Terminal',
      sourceId: 'system-actions-provider',
      pathAction: { kind: 'terminal', ordinal: 0, path: '/Users/demo/Downloads' }
    })
    const exactMaxPrior = createItem({
      id: 'app-downloads',
      kind: 'app',
      title: 'Downloads',
      sourceId: 'app-provider',
      priorScore: 100
    })
    expect(
      tuffSorter
        .sort([exactMaxPrior, pathAction], { text: 'downloads' } as TuffQuery, signal)
        .map((i) => i.id)
    ).toEqual(['path-action-open', 'app-downloads'])

    // Non-app items ignore meta.extension.priorScore completely.
    const featureWithoutPrior = createItem({
      id: 'feature-plain',
      kind: 'feature',
      title: 'Clipboard Manager',
      sourceId: 'plugin-features'
    })
    const featureWithForgedPrior = createItem({
      id: 'feature-forged',
      kind: 'feature',
      title: 'Clipboard Manager',
      sourceId: 'plugin-features',
      priorScore: 100
    })
    expect(calculateSortScore(featureWithForgedPrior, 'clip')).toBe(
      calculateSortScore(featureWithoutPrior, 'clip')
    )

    // Unmatched apps (matchScore === 0) and invalid/out-of-range priorScore stay bounded and finite.
    const unmatchedApp = createItem({
      id: 'app-unmatched',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      priorScore: 100
    })
    const unmatchedZero = createItem({
      id: 'app-unmatched-zero',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      priorScore: 0
    })
    expect(calculateSortScore(unmatchedApp, 'zzzzz')).toBe(
      calculateSortScore(unmatchedZero, 'zzzzz')
    )

    const overCap = createItem({
      id: 'app-over-cap',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      priorScore: 9999
    })
    const atCap = createItem({
      id: 'app-at-cap',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      priorScore: 100
    })
    const nanPrior = createItem({
      id: 'app-nan',
      kind: 'app',
      title: 'WeChat',
      sourceId: 'app-provider',
      priorScore: Number.NaN
    })
    expect(calculateSortScore(overCap, 'we')).toBe(calculateSortScore(atCap, 'we'))
    expect(calculateSortScore(nanPrior, 'we')).toBe(
      calculateSortScore(
        createItem({ id: 'app-zero', kind: 'app', title: 'WeChat', sourceId: 'app-provider' }),
        'we'
      )
    )
  })
})
