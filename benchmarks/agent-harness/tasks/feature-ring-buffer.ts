import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const STUB_RING_BUFFER = code`
  /**
   * Fixed-capacity FIFO ring buffer used by the in-memory log tail (src/recent-log.ts).
   * TODO: implement. Every member currently throws.
   */
  export class RingBuffer<T> {
    constructor(capacity: number) {
      throw new Error('not implemented')
    }

    get capacity(): number {
      throw new Error('not implemented')
    }

    get size(): number {
      throw new Error('not implemented')
    }

    get evictedCount(): number {
      throw new Error('not implemented')
    }

    push(item: T): T | undefined {
      throw new Error('not implemented')
    }

    at(index: number): T | undefined {
      throw new Error('not implemented')
    }

    toArray(): T[] {
      throw new Error('not implemented')
    }

    compact(keep: (item: T) => boolean): number {
      throw new Error('not implemented')
    }

    clear(): void {
      throw new Error('not implemented')
    }
  }
`

const ORACLE_RING_BUFFER = code`
  /**
   * Fixed-capacity FIFO ring buffer used by the in-memory log tail (src/recent-log.ts).
   */
  export class RingBuffer<T> {
    #slots: Array<T | undefined>
    #head = 0
    #size = 0
    #evicted = 0

    constructor(capacity: number) {
      if (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity <= 0) {
        throw new RangeError('RingBuffer capacity must be a positive integer, got ' + String(capacity))
      }
      this.#slots = new Array<T | undefined>(capacity).fill(undefined)
    }

    get capacity(): number {
      return this.#slots.length
    }

    get size(): number {
      return this.#size
    }

    get evictedCount(): number {
      return this.#evicted
    }

    #slot(offset: number): number {
      return (this.#head + offset) % this.#slots.length
    }

    push(item: T): T | undefined {
      if (this.#size < this.#slots.length) {
        this.#slots[this.#slot(this.#size)] = item
        this.#size += 1
        return undefined
      }
      const evicted = this.#slots[this.#head] as T
      this.#slots[this.#head] = item
      this.#head = this.#slot(1)
      this.#evicted += 1
      return evicted
    }

    at(index: number): T | undefined {
      if (!Number.isInteger(index)) return undefined
      const offset = index < 0 ? this.#size + index : index
      if (offset < 0 || offset >= this.#size) return undefined
      return this.#slots[this.#slot(offset)] as T
    }

    toArray(): T[] {
      const out: T[] = []
      for (let i = 0; i < this.#size; i++) out.push(this.#slots[this.#slot(i)] as T)
      return out
    }

    compact(keep: (item: T) => boolean): number {
      const kept = this.toArray().filter((item) => keep(item))
      const removed = this.#size - kept.length
      this.#slots.fill(undefined)
      kept.forEach((item, i) => {
        this.#slots[i] = item
      })
      this.#head = 0
      this.#size = kept.length
      return removed
    }

    clear(): void {
      this.#slots.fill(undefined)
      this.#head = 0
      this.#size = 0
    }

    *[Symbol.iterator](): IterableIterator<T> {
      yield* this.toArray()
    }
  }
`

export const featureRingBuffer: BenchmarkTask = {
  id: 'feature-ring-buffer',
  title: 'Implement a fixed-capacity ring buffer with eviction, indexing and compaction',
  category: 'feature',
  difficulty: 'medium',
  tags: ['data-structure', 'generics', 'iterators'],
  prompt: [
    'The in-memory log tail (`src/recent-log.ts`) is built on `RingBuffer<T>` in `src/ring-buffer.ts`,',
    'which is only a stub. Implement it as a fixed-capacity FIFO ring buffer (O(1) `push`) with this API:',
    '',
    '- `new RingBuffer<T>(capacity)` — throws a `RangeError` unless `capacity` is a positive integer',
    '  number (0, negatives, 1.5, NaN and Infinity are all rejected).',
    '- `capacity` (read-only getter) and `size` (getter: number of items currently held).',
    '- `push(item)` appends `item` as the newest entry. When the buffer is already full it first drops',
    '  the oldest entry and returns that evicted item; otherwise it returns `undefined`.',
    '- `evictedCount` (getter) — total number of items dropped by `push` overflow over the buffer\'s',
    '  lifetime. Items removed by `compact()` or `clear()` are NOT counted, and `clear()` does not reset it.',
    '- `toArray()` — a new array of the items from oldest to newest (mutating it must not affect the buffer).',
    '- The buffer is iterable (`[...buffer]`, `for…of`), yielding oldest to newest.',
    '- `at(index)` — `0` is the oldest item, `size - 1` the newest; negative indexes count back from the',
    '  newest (`-1` is the newest). Out-of-range indexes return `undefined`.',
    '- `compact(keep)` — calls `keep(item)` for each item and removes the items for which it returns',
    '  false, preserving the order of the rest; returns the number of removed items. The freed slots are',
    '  reusable: subsequent pushes do not evict anything until the buffer is full again.',
    '- `clear()` — removes every item (capacity unchanged).',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('log-tail'),
    'src/ring-buffer.ts': STUB_RING_BUFFER,
    'src/recent-log.ts': code`
      import { RingBuffer } from './ring-buffer.ts'

      /** Keeps the most recent log lines in memory for the diagnostics panel. */
      export class RecentLog {
        #buffer: RingBuffer<string>

        constructor(limit = 200) {
          this.#buffer = new RingBuffer<string>(limit)
        }

        record(line: string): void {
          this.#buffer.push(line)
        }

        lines(): string[] {
          return this.#buffer.toArray()
        }

        latest(): string | undefined {
          return this.#buffer.at(-1)
        }

        dropDebug(): number {
          return this.#buffer.compact((line) => !line.startsWith('[debug]'))
        }

        get dropped(): number {
          return this.#buffer.evictedCount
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

    check('constructor validates capacity', async () => {
      const { RingBuffer } = await load('src/ring-buffer.ts')
      for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.throws(() => new RingBuffer(bad), RangeError, 'capacity ' + String(bad))
      }
      assert.equal(new RingBuffer(1).capacity, 1)
      const rb = new RingBuffer(5)
      assert.equal(rb.capacity, 5)
      assert.equal(rb.size, 0)
      assert.equal(rb.evictedCount, 0)
      assert.deepEqual(rb.toArray(), [])
    })
    check('push evicts and returns the oldest item once full', async () => {
      const { RingBuffer } = await load('src/ring-buffer.ts')
      const rb = new RingBuffer(3)
      assert.equal(rb.push(1), undefined)
      assert.equal(rb.push(2), undefined)
      assert.equal(rb.push(3), undefined)
      assert.equal(rb.push(4), 1)
      assert.equal(rb.push(5), 2)
      assert.deepEqual(rb.toArray(), [3, 4, 5])
      assert.equal(rb.size, 3)
      assert.equal(rb.evictedCount, 2)
    })
    check('at() indexes from the oldest, negatives from the newest', async () => {
      const { RingBuffer } = await load('src/ring-buffer.ts')
      const rb = new RingBuffer(3)
      for (const n of [1, 2, 3, 4]) rb.push(n)
      assert.equal(rb.at(0), 2)
      assert.equal(rb.at(2), 4)
      assert.equal(rb.at(-1), 4)
      assert.equal(rb.at(-3), 2)
      assert.equal(rb.at(3), undefined)
      assert.equal(rb.at(-4), undefined)
    })
    check('toArray returns a copy and iteration runs oldest to newest', async () => {
      const { RingBuffer } = await load('src/ring-buffer.ts')
      const rb = new RingBuffer(4)
      for (const n of [1, 2, 3, 4, 5, 6]) rb.push(n)
      const copy = rb.toArray()
      copy.push(99)
      copy[0] = -1
      assert.deepEqual(rb.toArray(), [3, 4, 5, 6])
      assert.deepEqual([...rb], [3, 4, 5, 6])
      const seen = []
      for (const item of rb) seen.push(item)
      assert.deepEqual(seen, [3, 4, 5, 6])
    })
    check('compact keeps matching items in order and frees their slots', async () => {
      const { RingBuffer } = await load('src/ring-buffer.ts')
      const rb = new RingBuffer(5)
      for (let n = 1; n <= 7; n++) rb.push(n)
      assert.equal(rb.evictedCount, 2)
      assert.equal(rb.compact((n) => n % 2 === 1), 2)
      assert.deepEqual(rb.toArray(), [3, 5, 7])
      assert.equal(rb.size, 3)
      assert.equal(rb.evictedCount, 2)
      assert.equal(rb.push(8), undefined)
      assert.equal(rb.push(9), undefined)
      assert.equal(rb.push(10), 3)
      assert.deepEqual(rb.toArray(), [5, 7, 8, 9, 10])
      assert.equal(rb.evictedCount, 3)
    })
    check('clear empties the buffer but keeps capacity and evictedCount', async () => {
      const { RingBuffer } = await load('src/ring-buffer.ts')
      const rb = new RingBuffer(2)
      for (const n of [1, 2, 3]) rb.push(n)
      rb.clear()
      assert.equal(rb.size, 0)
      assert.equal(rb.capacity, 2)
      assert.equal(rb.evictedCount, 1)
      assert.deepEqual(rb.toArray(), [])
      assert.equal(rb.at(0), undefined)
      assert.equal(rb.push(7), undefined)
      assert.equal(rb.push(8), undefined)
      assert.equal(rb.push(9), 7)
    })
    check('randomized operations match a reference model', async () => {
      const { RingBuffer } = await load('src/ring-buffer.ts')
      for (const seed of [1, 2, 3]) {
        for (const capacity of [1, 2, 5, 8]) {
          const rnd = lcg(seed * 100 + capacity)
          const rb = new RingBuffer(capacity)
          let model = []
          let evicted = 0
          let next = 0
          for (let step = 0; step < 600; step++) {
            const where = 'seed=' + seed + ' cap=' + capacity + ' step=' + step
            const r = rnd()
            if (r < 0.65) {
              const item = next++
              model.push(item)
              let expected
              if (model.length > capacity) {
                expected = model.shift()
                evicted += 1
              }
              assert.equal(rb.push(item), expected, where + ' push')
            } else if (r < 0.75) {
              const m = 2 + Math.floor(rnd() * 3)
              const k = Math.floor(rnd() * m)
              const keep = (x) => x % m !== k
              const before = model.length
              model = model.filter(keep)
              assert.equal(rb.compact(keep), before - model.length, where + ' compact')
            } else if (r < 0.78) {
              rb.clear()
              model = []
            }
            assert.equal(rb.size, model.length, where + ' size')
            assert.equal(rb.evictedCount, evicted, where + ' evictedCount')
            assert.deepEqual(rb.toArray(), model, where + ' toArray')
            assert.deepEqual([...rb], model, where + ' iterator')
            for (let i = -model.length - 1; i <= model.length; i++) {
              const expected = i < 0 ? model[model.length + i] : model[i]
              assert.equal(rb.at(i), expected, where + ' at(' + i + ')')
            }
          }
        }
      }
    })
    check('RecentLog keeps the latest lines', async () => {
      const { RecentLog } = await load('src/recent-log.ts')
      const log = new RecentLog(3)
      for (const line of ['[info] a', '[debug] b', '[info] c', '[debug] d']) log.record(line)
      assert.deepEqual(log.lines(), ['[debug] b', '[info] c', '[debug] d'])
      assert.equal(log.latest(), '[debug] d')
      assert.equal(log.dropped, 1)
      assert.equal(log.dropDebug(), 2)
      assert.deepEqual(log.lines(), ['[info] c'])
    })
  `),
  oracleSolution: {
    files: { 'src/ring-buffer.ts': ORACLE_RING_BUFFER },
  },
}
