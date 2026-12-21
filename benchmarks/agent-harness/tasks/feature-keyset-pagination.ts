import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const STUB_PAGINATE = code`
  /**
   * Keyset ("cursor") pagination for the activity feed API.
   */
  export interface FeedItem {
    id: string
    createdAt: number
  }

  export interface PaginateOptions {
    limit: number
    after?: string | null
  }

  export interface Page<T extends FeedItem> {
    items: T[]
    nextCursor: string | null
  }

  export function paginate<T extends FeedItem>(items: readonly T[], options: PaginateOptions): Page<T> {
    throw new Error('not implemented')
  }
`

const ORACLE_PAGINATE = code`
  /**
   * Keyset ("cursor") pagination for the activity feed API.
   */
  export interface FeedItem {
    id: string
    createdAt: number
  }

  export interface PaginateOptions {
    limit: number
    after?: string | null
  }

  export interface Page<T extends FeedItem> {
    items: T[]
    nextCursor: string | null
  }

  export class InvalidCursorError extends Error {
    constructor(message = 'Invalid pagination cursor') {
      super(message)
      this.name = 'InvalidCursorError'
    }
  }

  interface SortKey {
    createdAt: number
    id: string
  }

  /** Feed order: newest first, ties broken by id descending. Negative = a comes first. */
  function compareKeys(a: SortKey, b: SortKey): number {
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt
    if (a.id === b.id) return 0
    return a.id < b.id ? 1 : -1
  }

  function encodeCursor(item: SortKey): string {
    return Buffer.from(JSON.stringify([item.createdAt, item.id]), 'utf8').toString('base64url')
  }

  function decodeCursor(cursor: string): SortKey {
    if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new InvalidCursorError()
    let parsed: unknown
    try {
      parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    } catch {
      throw new InvalidCursorError()
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== 'number' ||
      !Number.isFinite(parsed[0]) ||
      typeof parsed[1] !== 'string'
    ) {
      throw new InvalidCursorError()
    }
    return { createdAt: parsed[0], id: parsed[1] }
  }

  function clampLimit(limit: number): number {
    if (!Number.isFinite(limit)) return 1
    return Math.min(100, Math.max(1, Math.floor(limit)))
  }

  export function paginate<T extends FeedItem>(items: readonly T[], options: PaginateOptions): Page<T> {
    const limit = clampLimit(options.limit)
    const sorted = [...items].sort(compareKeys)
    let rest = sorted
    if (options.after !== undefined && options.after !== null) {
      const key = decodeCursor(options.after)
      rest = sorted.filter((item) => compareKeys(item, key) > 0)
    }
    const page = rest.slice(0, limit)
    const last = page[page.length - 1]
    return { items: page, nextCursor: rest.length > limit && last ? encodeCursor(last) : null }
  }
`

export const featureKeysetPagination: BenchmarkTask = {
  id: 'feature-keyset-pagination',
  title: 'Implement keyset (cursor) pagination with stable tie-breaking',
  category: 'feature',
  difficulty: 'medium',
  tags: ['pagination', 'api', 'sorting', 'cursor'],
  prompt: [
    'The activity feed endpoint (`src/feed-api.ts`) calls `paginate()` from `src/paginate.ts`, which is',
    'still a stub that throws. Implement it as keyset (cursor) pagination — not offset pagination — so',
    'that clients paging through a live feed never see an item twice when new events arrive.',
    '',
    '`paginate(items, { limit, after })` takes items shaped `{ id: string; createdAt: number }` (the',
    'input array may be in any order and must not be mutated) and returns `{ items, nextCursor }`:',
    '- Order is `createdAt` descending (newest first); items with equal `createdAt` are ordered by `id`',
    '  descending using plain JavaScript string comparison (`<` / `>`).',
    '- `limit` is floored to an integer and clamped to the range 1..100 (0 or negative → 1, 1000 → 100).',
    '- `nextCursor` is an opaque, URL-safe string (base64url: only `A-Z a-z 0-9 - _`, no padding) that',
    '  encodes the sort key (`createdAt` + `id`) of the last item on the page. It is `null` exactly when',
    '  no items remain after this page (so the last page never has a cursor, and a page is never empty',
    '  unless the whole input is empty).',
    '- Passing `after: <cursor>` returns the items that come strictly after that sort key in feed order.',
    '  This must keep working when items newer than the cursor were inserted, or when the item the',
    '  cursor was taken from has since been deleted. `after` omitted or `null` means the first page.',
    '- A malformed `after` (not base64url, or not decoding to a valid sort key with a finite numeric',
    '  `createdAt` and a string `id`) throws an exported `InvalidCursorError` class that extends `Error`',
    '  and has `name === \'InvalidCursorError\'`. `src/feed-api.ts` already maps that to HTTP 400.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('activity-feed'),
    'src/paginate.ts': STUB_PAGINATE,
    'src/feed-api.ts': code`
      import { paginate } from './paginate.ts'
      import type { FeedItem, Page } from './paginate.ts'

      export interface FeedEvent extends FeedItem {
        kind: string
      }

      export interface FeedQuery {
        limit?: string
        cursor?: string
      }

      export interface FeedResponse {
        status: number
        body: Page<FeedEvent> | { error: string }
      }

      export function handleFeedRequest(events: readonly FeedEvent[], query: FeedQuery): FeedResponse {
        const limit = query.limit === undefined ? 20 : Number.parseInt(query.limit, 10)
        try {
          return { status: 200, body: paginate(events, { limit, after: query.cursor ?? null }) }
        } catch (error) {
          if (error instanceof Error && error.name === 'InvalidCursorError') {
            return { status: 400, body: { error: 'invalid cursor' } }
          }
          throw error
        }
      }
    `,
  },
  verifier: nodeVerifier(code`
    function lcg(seed) {
      let s = seed >>> 0
      return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0
        return s / 4294967296
      }
    }
    function makeItems(n, seed, distinctTimes, base = 1700000000000) {
      const rnd = lcg(seed)
      const out = []
      for (let i = 0; i < n; i++) {
        out.push({
          id: 'evt-' + Math.floor(rnd() * 1e6).toString(36) + '-' + i.toString(36),
          createdAt: base + Math.floor(rnd() * distinctTimes) * 1000,
          kind: 'k' + (i % 3)
        })
      }
      return out
    }
    function sortFeed(items) {
      return [...items].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    }
    const ids = (list) => list.map((item) => item.id)
    function collect(paginate, items, limit, after = null) {
      const pages = []
      for (let i = 0; i < 2000; i++) {
        const page = paginate(items, { limit, after })
        assert.ok(page && Array.isArray(page.items), 'paginate must return { items, nextCursor }')
        pages.push(page)
        if (page.nextCursor === null) return pages
        assert.equal(typeof page.nextCursor, 'string', 'nextCursor must be a string or null')
        after = page.nextCursor
      }
      throw new Error('pagination did not terminate')
    }
    const b64url = (text) => Buffer.from(text, 'utf8').toString('base64url')

    check('pages walk the feed newest-first with id tie-breaks, no duplicates or gaps', async () => {
      const { paginate } = await load('src/paginate.ts')
      const items = makeItems(57, 7, 4)
      const expected = ids(sortFeed(items))
      for (const limit of [1, 5, 7, 10, 57, 100]) {
        const pages = collect(paginate, items, limit)
        assert.deepEqual(pages.flatMap((page) => ids(page.items)), expected, 'limit=' + limit)
        pages.slice(0, -1).forEach((page) => assert.equal(page.items.length, limit, 'full pages at limit=' + limit))
        assert.ok(pages[pages.length - 1].items.length > 0, 'last page must not be empty (limit=' + limit + ')')
      }
    })
    check('nextCursor is null exactly when nothing remains', async () => {
      const { paginate } = await load('src/paginate.ts')
      const items = makeItems(56, 3, 5)
      const pages = collect(paginate, items, 8)
      assert.equal(pages.length, 7, 'expected exactly 7 pages of 8')
      assert.equal(pages[6].items.length, 8)
      const single = paginate(items.slice(0, 5), { limit: 5 })
      assert.equal(single.items.length, 5)
      assert.equal(single.nextCursor, null)
      assert.deepEqual(paginate([], { limit: 10 }), { items: [], nextCursor: null })
    })
    check('cursors are opaque URL-safe base64url strings', async () => {
      const { paginate } = await load('src/paginate.ts')
      const pages = collect(paginate, makeItems(30, 5, 2), 4)
      for (const page of pages.slice(0, -1)) {
        assert.match(page.nextCursor, /^[A-Za-z0-9_-]+$/)
      }
    })
    check('keyset: newer items inserted between fetches cause no duplicates', async () => {
      const { paginate } = await load('src/paginate.ts')
      const base = makeItems(40, 11, 3)
      const first = paginate(base, { limit: 10 })
      const newest = Math.max(...base.map((item) => item.createdAt))
      const live = [...makeItems(15, 99, 4, newest + 1000), ...base]
      const rest = collect(paginate, live, 10, first.nextCursor)
      const seen = [...ids(first.items), ...rest.flatMap((page) => ids(page.items))]
      assert.equal(new Set(seen).size, seen.length, 'an item was returned twice')
      assert.deepEqual(seen, ids(sortFeed(base)))
    })
    check('cursor still works after the boundary item is deleted', async () => {
      const { paginate } = await load('src/paginate.ts')
      const base = makeItems(33, 21, 3)
      const first = paginate(base, { limit: 10 })
      const boundary = first.items[first.items.length - 1].id
      const remaining = base.filter((item) => item.id !== boundary)
      const rest = collect(paginate, remaining, 10, first.nextCursor)
      assert.deepEqual(rest.flatMap((page) => ids(page.items)), ids(sortFeed(base)).slice(10))
    })
    check('limit is floored and clamped to 1..100', async () => {
      const { paginate } = await load('src/paginate.ts')
      const items = makeItems(250, 4, 50)
      assert.equal(paginate(items, { limit: 0 }).items.length, 1)
      assert.equal(paginate(items, { limit: -5 }).items.length, 1)
      assert.equal(paginate(items, { limit: 1000 }).items.length, 100)
      assert.equal(paginate(items, { limit: 100 }).items.length, 100)
      assert.equal(paginate(items, { limit: 2.9 }).items.length, 2)
    })
    check('does not mutate the input array', async () => {
      const { paginate } = await load('src/paginate.ts')
      const items = makeItems(20, 8, 3)
      const snapshot = JSON.parse(JSON.stringify(items))
      collect(paginate, items, 6)
      assert.deepEqual(items, snapshot)
    })
    check('malformed cursors throw InvalidCursorError', async () => {
      const mod = await load('src/paginate.ts')
      assert.equal(typeof mod.InvalidCursorError, 'function', 'InvalidCursorError must be exported')
      const items = makeItems(10, 2, 2)
      for (const bad of ['not a cursor!!', b64url('hello'), b64url('{"x":1}'), b64url('[1]'), 'Zm9v']) {
        let caught
        try {
          mod.paginate(items, { limit: 3, after: bad })
        } catch (error) {
          caught = error
        }
        assert.ok(caught, 'no error for cursor ' + JSON.stringify(bad))
        assert.ok(caught instanceof Error && caught instanceof mod.InvalidCursorError, 'wrong error type for ' + JSON.stringify(bad))
        assert.equal(caught.name, 'InvalidCursorError')
      }
    })
    check('feed API pages and maps bad cursors to 400', async () => {
      const { handleFeedRequest } = await load('src/feed-api.ts')
      const events = makeItems(45, 13, 6)
      const ok = handleFeedRequest(events, {})
      assert.equal(ok.status, 200)
      assert.deepEqual(ids(ok.body.items), ids(sortFeed(events)).slice(0, 20))
      const next = handleFeedRequest(events, { cursor: ok.body.nextCursor, limit: '30' })
      assert.deepEqual(ids(next.body.items), ids(sortFeed(events)).slice(20))
      assert.equal(next.body.nextCursor, null)
      assert.equal(handleFeedRequest(events, { cursor: '%%%' }).status, 400)
    })
  `),
  oracleSolution: {
    files: { 'src/paginate.ts': ORACLE_PAGINATE },
  },
}
