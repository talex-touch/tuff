import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const BUGGY_COALESCER = code`
  export type Fetcher<T> = (key: string) => Promise<T>

  export interface Coalescer<T> {
    /** Resolves the value for key, sharing one in-flight fetch between concurrent callers. */
    get(key: string): Promise<T>
    /** The last value a current fetch settled with, if any. */
    peek(key: string): T | undefined
    /** Forgets the value and any in-flight fetch for key; the next get() fetches again. */
    invalidate(key: string): void
  }

  export function createCoalescer<T>(fetcher: Fetcher<T>): Coalescer<T> {
    const inflight = new Map<string, Promise<T>>()
    const settled = new Map<string, T>()

    return {
      get(key) {
        const existing = inflight.get(key)
        if (existing) return existing
        const pending = fetcher(key).then((value) => {
          settled.set(key, value)
          inflight.delete(key)
          return value
        })
        inflight.set(key, pending)
        return pending
      },
      peek(key) {
        return settled.get(key)
      },
      invalidate(key) {
        inflight.delete(key)
        settled.delete(key)
      }
    }
  }
`

const FIXED_COALESCER = code`
  export type Fetcher<T> = (key: string) => Promise<T>

  export interface Coalescer<T> {
    /** Resolves the value for key, sharing one in-flight fetch between concurrent callers. */
    get(key: string): Promise<T>
    /** The last value a current fetch settled with, if any. */
    peek(key: string): T | undefined
    /** Forgets the value and any in-flight fetch for key; the next get() fetches again. */
    invalidate(key: string): void
  }

  export function createCoalescer<T>(fetcher: Fetcher<T>): Coalescer<T> {
    const inflight = new Map<string, Promise<T>>()
    const settled = new Map<string, T>()

    return {
      get(key) {
        const existing = inflight.get(key)
        if (existing) return existing
        // Only the fetch that is still the current one for key may publish or clear state: a
        // fetch that was invalidated while it ran settles for its own callers and nothing else.
        const pending: Promise<T> = Promise.resolve()
          .then(() => fetcher(key))
          .then(
            (value) => {
              if (inflight.get(key) === pending) {
                inflight.delete(key)
                settled.set(key, value)
              }
              return value
            },
            (error: unknown) => {
              if (inflight.get(key) === pending) inflight.delete(key)
              throw error
            }
          )
        inflight.set(key, pending)
        return pending
      },
      peek(key) {
        return settled.get(key)
      },
      invalidate(key) {
        inflight.delete(key)
        settled.delete(key)
      }
    }
  }
`

export const bugfixCoalescerOrdering: BenchmarkTask = {
  id: 'bugfix-coalescer-ordering',
  title: 'Fix stale-settle and poisoned-rejection races in the request coalescer',
  category: 'bugfix',
  difficulty: 'medium',
  tags: ['async', 'race-condition', 'promises'],
  prompt: [
    '`src/coalescer.ts` deduplicates concurrent fetches per key (used by `src/profile-service.ts`).',
    'Production shows two bugs:',
    '',
    '1. When a fetch rejects, every later `get()` for that key returns the same rejection forever,',
    '   even after the backend recovers.',
    '2. After `invalidate(key)` a fetch that was already running still lands: when it finally',
    '   settles it overwrites `peek(key)` with the stale value and drops the newer in-flight fetch,',
    '   so the next caller starts a duplicate request.',
    '',
    'Fix the coalescer so that concurrent `get()` calls for a key share one fetch; a rejected fetch',
    'is not cached (the next `get()` fetches again); and a fetch that was invalidated while running',
    'resolves only for the callers that were waiting on it — it must neither change `peek()` nor',
    'disturb the newer in-flight fetch. Keep the public API unchanged.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('profile-cache'),
    'src/coalescer.ts': BUGGY_COALESCER,
    'src/profile-service.ts': code`
      import { createCoalescer } from './coalescer.ts'

      export interface Profile {
        id: string
        name: string
      }

      export function createProfileService(load: (id: string) => Promise<Profile>) {
        const profiles = createCoalescer(load)
        return {
          profile: (id: string) => profiles.get(id),
          cached: (id: string) => profiles.peek(id),
          refresh: (id: string) => {
            profiles.invalidate(id)
            return profiles.get(id)
          }
        }
      }
    `,
  },
  verifier: nodeVerifier(code`
    function scripted() {
      const calls = []
      const fetcher = (key) => {
        const d = deferred()
        calls.push({ key, d })
        return d.promise
      }
      return { calls, fetcher }
    }

    check('concurrent gets share one fetch', async () => {
      const { createCoalescer } = await load('src/coalescer.ts')
      const { calls, fetcher } = scripted()
      const c = createCoalescer(fetcher)
      const a = c.get('k')
      const b = c.get('k')
      await flush()
      assert.equal(calls.length, 1)
      calls[0].d.resolve('v1')
      assert.deepEqual(await Promise.all([a, b]), ['v1', 'v1'])
      assert.equal(c.peek('k'), 'v1')
    })

    check('a rejection is not cached', async () => {
      const { createCoalescer } = await load('src/coalescer.ts')
      const { calls, fetcher } = scripted()
      const c = createCoalescer(fetcher)
      const first = c.get('k')
      await flush()
      calls[0].d.reject(new Error('backend down'))
      await assert.rejects(first, /backend down/)
      await flush()
      const second = c.get('k')
      await flush()
      assert.equal(calls.length, 2, 'the second get must start a new fetch')
      calls[1].d.resolve('recovered')
      assert.equal(await second, 'recovered')
      assert.equal(c.peek('k'), 'recovered')
    })

    check('an invalidated fetch never lands', async () => {
      const { createCoalescer } = await load('src/coalescer.ts')
      const { calls, fetcher } = scripted()
      const c = createCoalescer(fetcher)
      const old = c.get('k')
      await flush()
      c.invalidate('k')
      const fresh = c.get('k')
      await flush()
      assert.equal(calls.length, 2)
      calls[0].d.resolve('stale')
      assert.equal(await old, 'stale', 'callers of the old fetch still get its value')
      await flush()
      assert.equal(c.peek('k'), undefined, 'stale value must not be published')
      const joined = c.get('k')
      await flush()
      assert.equal(calls.length, 2, 'the newer in-flight fetch must still be shared')
      calls[1].d.resolve('fresh')
      assert.deepEqual(await Promise.all([fresh, joined]), ['fresh', 'fresh'])
      assert.equal(c.peek('k'), 'fresh')
    })

    check('an invalidated fetch that rejects does not drop the newer one', async () => {
      const { createCoalescer } = await load('src/coalescer.ts')
      const { calls, fetcher } = scripted()
      const c = createCoalescer(fetcher)
      const old = c.get('k')
      await flush()
      c.invalidate('k')
      const fresh = c.get('k')
      await flush()
      calls[0].d.reject(new Error('old failed'))
      await assert.rejects(old, /old failed/)
      await flush()
      const joined = c.get('k')
      await flush()
      assert.equal(calls.length, 2)
      calls[1].d.resolve('fresh')
      assert.deepEqual(await Promise.all([fresh, joined]), ['fresh', 'fresh'])
    })

    check('keys are independent and the service still works', async () => {
      const { createProfileService } = await load('src/profile-service.ts')
      let n = 0
      const service = createProfileService(async (id) => ({ id, name: id + '#' + ++n }))
      const [a, b] = await Promise.all([service.profile('a'), service.profile('b')])
      assert.equal(a.name, 'a#1')
      assert.equal(b.name, 'b#2')
      const refreshed = await service.refresh('a')
      assert.equal(refreshed.name, 'a#3')
      assert.equal(service.cached('a').name, 'a#3')
    })
  `),
  oracleSolution: {
    files: { 'src/coalescer.ts': FIXED_COALESCER },
  },
}
