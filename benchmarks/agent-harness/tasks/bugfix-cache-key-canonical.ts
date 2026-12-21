import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const BUGGY_CACHE_KEY = code`
  export interface CompletionRequest {
    model: string
    messages: Array<{ role: string; content: string }>
    tools?: Array<Record<string, unknown>>
    headers?: Record<string, string>
    options?: Record<string, unknown>
  }

  /** Key under which a completion is memoised; equal requests must map to the same key. */
  export function cacheKey(request: CompletionRequest): string {
    return 'v1:' + JSON.stringify(request)
  }
`

const FIXED_CACHE_KEY = code`
  export interface CompletionRequest {
    model: string
    messages: Array<{ role: string; content: string }>
    tools?: Array<Record<string, unknown>>
    headers?: Record<string, string>
    options?: Record<string, unknown>
  }

  function canonical(value: unknown): unknown {
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : canonical(item)))
    const source = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (source[key] !== undefined) out[key] = canonical(source[key])
    }
    return out
  }

  /** Key under which a completion is memoised; equal requests must map to the same key. */
  export function cacheKey(request: CompletionRequest): string {
    const headers = request.headers
      ? Object.fromEntries(
          Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value])
        )
      : undefined
    return 'v1:' + JSON.stringify(canonical({ ...request, headers }))
  }
`

export const bugfixCacheKeyCanonical: BenchmarkTask = {
  id: 'bugfix-cache-key-canonical',
  title: 'Canonicalize memoisation cache keys (key order, undefined, header case)',
  category: 'bugfix',
  difficulty: 'medium',
  tags: ['caching', 'canonical-json', 'prompt-cache'],
  prompt: [
    'Our completion memoiser (`src/memo.ts`) almost never hits: identical requests built by',
    'different call sites produce different keys from `cacheKey()` in `src/cache-key.ts`.',
    '',
    'Make `cacheKey(request)` canonical:',
    '- object keys are ordered deterministically at every nesting level (plain code-unit order),',
    '  so `{ a, b }` and `{ b, a }` give the same key — including inside `tools` and `options`;',
    '- a property whose value is `undefined` is treated exactly like a missing property;',
    '- header names are case-insensitive (`Content-Type` equals `content-type`); header values are not;',
    '- array order is significant (message order and tool order matter), and different values',
    '  must still produce different keys.',
    '',
    'Keep the `v1:` prefix and the function signature; `src/memo.ts` should start hitting.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('completion-memo'),
    'src/cache-key.ts': BUGGY_CACHE_KEY,
    'src/memo.ts': code`
      import { cacheKey, type CompletionRequest } from './cache-key.ts'

      export function memoizeCompletions(complete: (request: CompletionRequest) => Promise<string>) {
        const cache = new Map<string, Promise<string>>()
        let hits = 0
        return {
          complete(request: CompletionRequest): Promise<string> {
            const key = cacheKey(request)
            const cached = cache.get(key)
            if (cached) {
              hits += 1
              return cached
            }
            const pending = complete(request)
            cache.set(key, pending)
            return pending
          },
          stats: () => ({ hits, size: cache.size })
        }
      }
    `,
  },
  verifier: nodeVerifier(code`
    const base = () => ({
      model: 'm-1',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'hi' }
      ],
      tools: [{ name: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }],
      headers: { 'Content-Type': 'application/json', 'X-Trace': 'abc' },
      options: { temperature: 0, stop: ['\n\n'], extra: { b: 2, a: 1 } }
    })

    check('key order does not matter at any depth', async () => {
      const { cacheKey } = await load('src/cache-key.ts')
      const a = base()
      const b = {
        options: { extra: { a: 1, b: 2 }, stop: ['\n\n'], temperature: 0 },
        headers: { 'X-Trace': 'abc', 'Content-Type': 'application/json' },
        tools: [{ parameters: { required: ['path'], properties: { path: { type: 'string' } }, type: 'object' }, name: 'read' }],
        messages: [
          { content: 'be brief', role: 'system' },
          { content: 'hi', role: 'user' }
        ],
        model: 'm-1'
      }
      assert.equal(cacheKey(a), cacheKey(b))
      assert.ok(cacheKey(a).startsWith('v1:'))
    })
    check('undefined equals missing', async () => {
      const { cacheKey } = await load('src/cache-key.ts')
      const a = base()
      const b = { ...base(), tools: undefined }
      const c = base()
      delete c.tools
      assert.equal(cacheKey(b), cacheKey(c))
      assert.notEqual(cacheKey(a), cacheKey(c))
      assert.equal(cacheKey({ ...base(), options: { ...base().options, seed: undefined } }), cacheKey(base()))
    })
    check('header names are case-insensitive, values are not', async () => {
      const { cacheKey } = await load('src/cache-key.ts')
      const lower = { ...base(), headers: { 'content-type': 'application/json', 'x-trace': 'abc' } }
      assert.equal(cacheKey(lower), cacheKey(base()))
      const otherValue = { ...base(), headers: { 'content-type': 'APPLICATION/JSON', 'x-trace': 'abc' } }
      assert.notEqual(cacheKey(otherValue), cacheKey(base()))
    })
    check('array order and values still distinguish requests', async () => {
      const { cacheKey } = await load('src/cache-key.ts')
      const swapped = { ...base(), messages: [...base().messages].reverse() }
      assert.notEqual(cacheKey(swapped), cacheKey(base()))
      assert.notEqual(cacheKey({ ...base(), model: 'm-2' }), cacheKey(base()))
      assert.notEqual(cacheKey({ ...base(), options: { temperature: 1 } }), cacheKey({ ...base(), options: { temperature: 0 } }))
      assert.notEqual(cacheKey({ ...base(), options: { n: '1' } }), cacheKey({ ...base(), options: { n: 1 } }))
    })
    check('memo hits for equivalent requests', async () => {
      const { memoizeCompletions } = await load('src/memo.ts')
      let calls = 0
      const memo = memoizeCompletions(async () => 'answer-' + ++calls)
      const first = await memo.complete(base())
      const second = await memo.complete({ ...base(), headers: { 'x-trace': 'abc', 'content-type': 'application/json' }, tools: base().tools.map((t) => ({ parameters: t.parameters, name: t.name })) })
      assert.equal(first, 'answer-1')
      assert.equal(second, 'answer-1')
      assert.deepEqual(memo.stats(), { hits: 1, size: 1 })
    })
  `),
  oracleSolution: {
    files: { 'src/cache-key.ts': FIXED_CACHE_KEY },
  },
}
