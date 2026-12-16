import { describe, expect, it } from 'vitest'
import { sanitizeItemDetail, ui } from '../../core-box/declarative-view'
import {
  DECLARATIVE_ACTION_BAR_MAX_ACTIONS,
  DECLARATIVE_CODE_BLOCK_MAX_CHARS,
  DECLARATIVE_JSON_TREE_MAX_DEPTH,
  DECLARATIVE_SPLIT_DETAIL_MAX_ITEMS,
  DECLARATIVE_TAB_FILTER_MAX_TABS,
  declarativePrimitives,
  parseSafeJsonTree,
  sanitizeActionBar,
  sanitizeCodeBlock,
  sanitizeSplitDetail,
  sanitizeTabFilter,
} from '../../plugin/sdk/declarative-ui'

describe('plugin/sdk/declarative-ui extended TuffView IR primitives', () => {
  describe('sanitizeCodeBlock', () => {
    it('accepts formatted JSON/YAML/XML codeBlock with jsonTree and bounded options', () => {
      const block = sanitizeCodeBlock({
        title: 'Formatted Output',
        language: 'JSON',
        content: '{\n  "ok": true\n}',
        lineNumbers: true,
        wrap: false,
        maxLines: 120,
        copyable: true,
        jsonTree: true,
        formatMode: 'tree',
      })
      expect(block).toEqual({
        title: 'Formatted Output',
        language: 'json',
        content: '{\n  "ok": true\n}',
        lineNumbers: true,
        wrap: false,
        maxLines: 120,
        copyable: true,
        jsonTree: true,
        formatMode: 'tree',
      })
    })

    it('rejects null bytes, empty content, oversized payloads, and invalid language/formatMode', () => {
      expect(sanitizeCodeBlock({ content: '' })).toBeNull()
      expect(sanitizeCodeBlock({ content: 'abc\u0000def' })).toBeNull()
      expect(sanitizeCodeBlock({ content: 'a'.repeat(DECLARATIVE_CODE_BLOCK_MAX_CHARS + 1) })).toBeNull()

      const stripped = sanitizeCodeBlock({
        content: 'hello',
        language: '<script>alert(1)</script>',
        formatMode: 'eval' as never,
        maxLines: 99999,
      })
      expect(stripped).toEqual({
        content: 'hello',
        maxLines: 500,
      })
    })
  })

  describe('sanitizeTabFilter', () => {
    it('enforces safe ids, deduplicates tabs, caps count, and falls back activeTabId safely', () => {
      const tabs = Array.from({ length: DECLARATIVE_TAB_FILTER_MAX_TABS + 4 }, (_, idx) => ({
        id: `tab-${idx}`,
        label: `Tab ${idx}`,
        count: idx,
        icon: { type: 'class', value: 'i-ri-code-line' },
      }))
      const result = sanitizeTabFilter({
        id: 'filter-main',
        tabs: [
          ...tabs,
          { id: '__proto__', label: 'Evil' },
          { id: 'tab-0', label: 'Duplicate' },
        ],
        activeTabId: 'non-existent',
        ariaLabel: 'Category filter',
        keyboardCycle: true,
      })
      expect(result).not.toBeNull()
      expect(result!.tabs).toHaveLength(DECLARATIVE_TAB_FILTER_MAX_TABS)
      expect(result!.activeTabId).toBe('tab-0')
      expect(result!.keyboardCycle).toBe(true)
    })

    it('strips unsafe icon classes and rejects empty tab filters', () => {
      expect(sanitizeTabFilter({ id: '__proto__', tabs: [{ id: 'a', label: 'A' }] })).toBeNull()
      expect(sanitizeTabFilter({ id: 'ok', tabs: [] })).toBeNull()

      const res = sanitizeTabFilter({
        id: 'ok',
        tabs: [
          {
            id: 'all',
            label: 'All',
            icon: { type: 'class', value: 'i-ri-a" onclick="alert(1)' },
          },
        ],
      })
      expect(res?.tabs[0]?.icon).toBeUndefined()
    })
  })

  describe('sanitizeActionBar', () => {
    it('allows valid copy/open/format/execute/toggle/danger actions and rejects hostile URLs', () => {
      const bar = sanitizeActionBar({
        id: 'json-actions',
        align: 'between',
        actions: [
          { id: 'copy', label: 'Copy JSON', kind: 'copy', actionId: 'copy-pretty', shortcut: '⌘C', primary: true },
          { id: 'docs', label: 'Open Docs', kind: 'open', url: 'https://example.com/docs?q=1' },
          { id: 'evil-js', label: 'XSS', kind: 'open', url: 'javascript:alert(1)' },
          { id: 'evil-file', label: 'File', kind: 'open', url: 'file:///etc/passwd' },
          { id: 'evil-creds', label: 'Creds', kind: 'open', url: 'https://user:pass@example.com' },
          { id: 'evil-data', label: 'Data', kind: 'open', url: 'data:text/html,<script>alert(1)</script>' },
          { id: 'unknown-kind', label: 'Nope', kind: 'eval' as never },
        ],
      })

      expect(bar).not.toBeNull()
      expect(bar!.actions.map(a => a.id)).toEqual(['copy', 'docs'])
      expect(bar!.actions[1]!.url).toBe('https://example.com/docs?q=1')
    })

    it('bounds action count to DECLARATIVE_ACTION_BAR_MAX_ACTIONS', () => {
      const actions = Array.from({ length: DECLARATIVE_ACTION_BAR_MAX_ACTIONS + 5 }, (_, i) => ({
        id: `act-${i}`,
        label: `Action ${i}`,
        kind: 'execute',
      }))
      const bar = sanitizeActionBar({ actions })
      expect(bar?.actions).toHaveLength(DECLARATIVE_ACTION_BAR_MAX_ACTIONS)
    })
  })

  describe('sanitizeSplitDetail', () => {
    it('sanitizes master list, tabFilter, detail codeBlock, metadata, swatch, image, and actionBar', () => {
      const split = sanitizeSplitDetail({
        id: 'clip-split',
        title: 'Clipboard Quick Browse',
        ratio: '40-60',
        tabFilter: {
          id: 'clip-tabs',
          tabs: [
            { id: 'all', label: 'All', count: 2 },
            { id: 'color', label: 'Colors', count: 1 },
          ],
          activeTabId: 'all',
        },
        items: [
          {
            id: 'entry-1',
            title: '#0ea5e9',
            subtitle: 'Color · 1m ago',
            tabId: 'color',
            section: 'Today',
            detail: {
              title: 'Sky 500',
              swatch: { color: '#0ea5e9', contrast: '7.4:1 AAA' },
              codeBlock: { language: 'json', content: '{"color":"#0ea5e9"}', jsonTree: true },
              metadata: [
                { label: 'HEX', value: '#0ea5e9', color: '#0ea5e9', copyable: true },
                { label: 'BadColor', value: 'x', color: 'red; background:url(javascript:alert(1))' },
              ],
              image: 'javascript:alert(1)',
              actionBar: {
                actions: [
                  { id: 'paste', label: 'Paste', kind: 'execute', actionId: 'paste-entry', primary: true },
                ],
              },
            },
          },
        ],
      })

      expect(split).not.toBeNull()
      expect(split!.items).toHaveLength(1)
      expect(split!.selectedId).toBe('entry-1')
      expect(split!.items[0]!.detail!.swatch?.color).toBe('#0ea5e9')
      expect(split!.items[0]!.detail!.metadata?.[1]?.color).toBeUndefined()
      expect(split!.items[0]!.detail!.image).toBeUndefined()
      expect(split!.items[0]!.detail!.codeBlock?.jsonTree).toBe(true)
    })

    it('caps items at DECLARATIVE_SPLIT_DETAIL_MAX_ITEMS and accepts emptyMessage-only state', () => {
      const many = Array.from({ length: DECLARATIVE_SPLIT_DETAIL_MAX_ITEMS + 20 }, (_, i) => ({
        id: `item-${i}`,
        title: `Row ${i}`,
      }))
      const split = sanitizeSplitDetail({ items: many })
      expect(split?.items).toHaveLength(DECLARATIVE_SPLIT_DETAIL_MAX_ITEMS)

      const empty = sanitizeSplitDetail({ items: [], emptyMessage: 'Nothing to show' })
      expect(empty?.emptyMessage).toBe('Nothing to show')
      expect(sanitizeSplitDetail({ items: [] })).toBeNull()
    })
  })

  describe('parseSafeJsonTree', () => {
    it('builds syntax-free tree IR, strips forbidden prototype keys, and bounds depth/nodeCount', () => {
      const raw = '{"user":{"name":"<script>alert(1)</script>","tags":["a","b"],"active":true,"score":42,"empty":null},"__proto__":{"polluted":true}}'
      const res = parseSafeJsonTree(raw)
      expect(res.ok).toBe(true)
      if (!res.ok)
        return
      expect(res.root.kind).toBe('object')
      expect(res.root.children?.some(c => c.key === '__proto__')).toBe(false)
      const userNode = res.root.children?.find(c => c.key === 'user')
      expect(userNode?.kind).toBe('object')
      expect(userNode?.children?.find(c => c.key === 'name')?.rawValue).toBe('<script>alert(1)</script>')

      // Depth bound
      let deep = '{"v":1}'
      for (let i = 0; i < DECLARATIVE_JSON_TREE_MAX_DEPTH + 4; i += 1) {
        deep = `{"d":${deep}}`
      }
      const deepRes = parseSafeJsonTree(deep)
      expect(deepRes.ok).toBe(true)
      if (deepRes.ok) {
        expect(deepRes.truncated).toBe(true)
        expect(deepRes.maxDepthReached).toBeLessThanOrEqual(DECLARATIVE_JSON_TREE_MAX_DEPTH)
      }

      expect(parseSafeJsonTree('{invalid')).toEqual({ ok: false, reason: 'json-parse-failed' })

      // Fail-closed on NaN / Infinity / negative bounds
      const nanBound = parseSafeJsonTree(deep, { maxDepth: Number.NaN, maxNodes: Number.NaN })
      expect(nanBound.ok).toBe(true)
      if (nanBound.ok) {
        expect(nanBound.truncated).toBe(true)
        expect(nanBound.maxDepthReached).toBeLessThanOrEqual(DECLARATIVE_JSON_TREE_MAX_DEPTH)
      }

      // Rejects non-whitespace control characters in codeBlock and bogus color expressions in splitDetail
      expect(sanitizeCodeBlock({ content: 'hello\u001b[31mworld' })).toBeNull()
      const badColorSplit = sanitizeSplitDetail({
        items: [
          {
            id: 'c1',
            title: 'Bad color',
            detail: { swatch: { color: 'rgb(expression)' } },
          },
        ],
      })
      expect(badColorSplit?.items[0]?.detail?.swatch).toBeUndefined()
    })
  })

  describe('core-box/declarative-view integration', () => {
    it('preserves extended primitives through sanitizeItemDetail and ui builders', () => {
      const detail = ui.detail({
        title: 'JSON Inspector',
        codeBlock: ui.codeBlock({ language: 'json', content: '{"a":1}', jsonTree: true }),
        tabFilter: ui.tabFilter({
          id: 'views',
          tabs: [
            { id: 'tree', label: 'Tree' },
            { id: 'raw', label: 'Raw' },
          ],
        }),
        actionBar: ui.actionBar({
          actions: [{ id: 'copy', label: 'Copy', kind: 'copy', actionId: 'copy-json' }],
        }),
      })
      const sanitized = sanitizeItemDetail(detail)
      expect(sanitized?.codeBlock?.jsonTree).toBe(true)
      expect(sanitized?.tabFilter?.tabs).toHaveLength(2)
      expect(sanitized?.actionBar?.actions[0]?.actionId).toBe('copy-json')
      expect(() => declarativePrimitives.codeBlock({ content: '' })).toThrow(TypeError)
    })
  })
})
