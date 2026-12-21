import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const ORDERS_FORMAT_IMPL = code`
  export function formatMoney(cents: number, currency = 'USD'): string {
    const sign = cents < 0 ? '-' : ''
    const abs = Math.abs(Math.round(cents))
    const whole = Math.floor(abs / 100).toLocaleString('en-US')
    const fraction = String(abs % 100).padStart(2, '0')
    return sign + currency + ' ' + whole + '.' + fraction
  }

  export function slugify(text: string): string {
    return text
      .normalize('NFKD')
      .replace(/[\u0300-\u036F]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  }
`

export const refactorExtractSharedModule: BenchmarkTask = {
  id: 'refactor-extract-shared-module',
  title: 'Extract duplicated formatting helpers into a shared module',
  category: 'refactor',
  difficulty: 'medium',
  tags: ['multi-file', 'dedupe', 'imports'],
  prompt: [
    '`src/users/format.ts` and `src/orders/format.ts` each carry their own copy of `formatMoney`',
    'and `slugify`, and the copies have drifted: the users copy prints negative amounts as',
    '`USD -5.00`, has no thousands separators, and leaves diacritics and stray dashes in slugs.',
    'The orders copy is the correct one.',
    '',
    'Refactor:',
    '1. Create `src/shared/format.ts` exporting `formatMoney(cents, currency = "USD")` and',
    '   `slugify(text)` with the behaviour of the orders implementation.',
    '2. Delete both local copies; `src/users/format.ts` and `src/orders/format.ts` must import the',
    '   helpers from `../shared/format.ts` (no other module may define its own copy).',
    '3. Keep the public API of `src/index.ts` (`userCard`, `orderLine`, `formatMoney`, `slugify`)',
    '   working, and keep the existing tests passing (`node --test`).',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('shop-format'),
    'src/users/format.ts': code`
      export interface User {
        name: string
        balanceCents: number
      }

      export function formatMoney(cents: number, currency = 'USD'): string {
        return currency + ' ' + (cents / 100).toFixed(2)
      }

      export function slugify(text: string): string {
        return text.toLowerCase().replace(/[^a-z0-9]+/g, '-')
      }

      export function userCard(user: User): string {
        return slugify(user.name) + ': ' + formatMoney(user.balanceCents)
      }
    `,
    'src/orders/format.ts': [
      code`
        export interface Order {
          sku: string
          totalCents: number
          currency?: string
        }
      `,
      ORDERS_FORMAT_IMPL,
      code`
        export function orderLine(order: Order): string {
          return '#' + slugify(order.sku) + ' ' + formatMoney(order.totalCents, order.currency)
        }
      `,
    ].join('\n'),
    'src/index.ts': code`
      export { userCard } from './users/format.ts'
      export { orderLine, formatMoney, slugify } from './orders/format.ts'
    `,
    'test/orders.test.ts': code`
      import assert from 'node:assert/strict'
      import { test } from 'node:test'
      import { orderLine } from '../src/index.ts'

      test('order line', () => {
        assert.equal(orderLine({ sku: 'Crème Brûlée 2', totalCents: 123456 }), '#creme-brulee-2 USD 1,234.56')
      })
    `,
  },
  verifier: nodeVerifier(code`
    const DEFINES = /(function\s+(formatMoney|slugify)\b)|((const|let|var)\s+(formatMoney|slugify)\s*=)/

    check('src/shared/format.ts exports the correct helpers', async () => {
      assert.ok(exists('src/shared/format.ts'), 'src/shared/format.ts is missing')
      const shared = await load('src/shared/format.ts')
      assert.equal(typeof shared.formatMoney, 'function')
      assert.equal(typeof shared.slugify, 'function')
      assert.equal(shared.formatMoney(-123456, 'EUR'), '-EUR 1,234.56')
      assert.equal(shared.formatMoney(5), 'USD 0.05')
      assert.equal(shared.slugify('  Crème Brûlée!! '), 'creme-brulee')
    })
    check('no module other than shared defines its own copy', () => {
      const offenders = listFiles('src')
        .filter((file) => file.endsWith('.ts') && file !== 'src/shared/format.ts')
        .filter((file) => DEFINES.test(read(file)))
      assert.deepEqual(offenders, [])
    })
    check('users and orders import from ../shared/format.ts', () => {
      for (const file of ['src/users/format.ts', 'src/orders/format.ts']) {
        assert.match(read(file), /from\s+['"]\.\.\/shared\/format\.ts['"]/, file)
      }
    })
    check('users get the corrected behaviour', async () => {
      const { userCard } = await load('src/users/format.ts')
      assert.equal(userCard({ name: 'Zoë  Quinn-', balanceCents: -500 }), 'zoe-quinn: -USD 5.00')
      assert.equal(userCard({ name: 'Ann', balanceCents: 1000000 }), 'ann: USD 10,000.00')
    })
    check('public API of src/index.ts is intact', async () => {
      const api = await load('src/index.ts')
      assert.equal(api.orderLine({ sku: 'Box 9', totalCents: 250, currency: 'GBP' }), '#box-9 GBP 2.50')
      assert.equal(api.userCard({ name: 'Bo', balanceCents: 1 }), 'bo: USD 0.01')
      assert.equal(api.formatMoney(-1), '-USD 0.01')
      assert.equal(api.slugify('Ça va?'), 'ca-va')
    })
    check('existing tests pass', () => {
      const result = runNode(['--test'])
      assert.equal(result.status, 0, (result.stdout + result.stderr).slice(-400))
    })
  `),
  oracleSolution: {
    files: {
      'src/shared/format.ts': ORDERS_FORMAT_IMPL,
      'src/users/format.ts': code`
        import { formatMoney, slugify } from '../shared/format.ts'

        export interface User {
          name: string
          balanceCents: number
        }

        export function userCard(user: User): string {
          return slugify(user.name) + ': ' + formatMoney(user.balanceCents)
        }
      `,
      'src/orders/format.ts': code`
        import { formatMoney, slugify } from '../shared/format.ts'

        export interface Order {
          sku: string
          totalCents: number
          currency?: string
        }

        export function orderLine(order: Order): string {
          return '#' + slugify(order.sku) + ' ' + formatMoney(order.totalCents, order.currency)
        }
      `,
      'src/index.ts': code`
        export { userCard } from './users/format.ts'
        export { orderLine } from './orders/format.ts'
        export { formatMoney, slugify } from './shared/format.ts'
      `,
    },
  },
}
