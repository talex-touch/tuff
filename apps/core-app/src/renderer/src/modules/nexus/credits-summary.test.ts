/**
 * The signed-in account's credit state is the balance alone: what was granted, what has been
 * spent, and what is left.
 *
 * Prices are not part of it. The published rate card lives on the Nexus dashboard, so the
 * composable must never ask for one — a second request here would re-introduce the half-fetched
 * state where a balance renders beside a price list that failed to arrive — and its public state
 * must not carry a price list at all.
 *
 * The composable keeps module-scope state, so each test drives it through a fresh sign-in and
 * asserts the state a consumer would render.
 */
import { effectScope } from 'vue'
import type * as VueModule from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetCreditsSummaryStateForTest, useCreditsSummary } from './credits-summary'

const authState = vi.hoisted(() => {
  const { ref } = require('vue') as typeof VueModule
  return {
    isLoggedIn: ref(false),
    currentUser: ref<{ id?: string; email?: string } | null>(null)
  }
})

const fetchNexusWithAuthMock = vi.hoisted(() => vi.fn())

vi.mock('@talex-touch/utils/renderer', () => ({
  useAppSdk: () => ({ openExternal: vi.fn() })
}))

vi.mock('~/modules/auth/auth-env', () => ({
  getAuthBaseUrl: () => 'https://tuff.tagzxia.com'
}))

vi.mock('~/modules/auth/useAuth', () => ({
  useAuth: () => ({
    isLoggedIn: authState.isLoggedIn,
    currentUser: authState.currentUser
  })
}))

vi.mock('~/modules/store/nexus-auth-client', () => ({
  fetchNexusWithAuth: fetchNexusWithAuthMock
}))

interface FakeNexusResponse {
  ok: boolean
  status: number
  statusText: string
  headers: Record<string, string>
  url: string
  json: () => Promise<unknown>
  text: () => Promise<string>
}

function nexusResponse(status: number, body: unknown, statusText = ''): FakeNexusResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: {},
    url: '',
    json: async () => body,
    text: async () => JSON.stringify(body)
  }
}

type Route = () => unknown

/**
 * Every request the composable makes has to be one of the routes a test declared, so a
 * request for a path no test knows about fails the test rather than being answered.
 */
function serve(routes: Record<string, Route>): void {
  fetchNexusWithAuthMock.mockImplementation(async (path: string) => {
    const route = routes[path]
    if (!route) {
      throw new Error(`credits composable requested an undeclared path: ${path}`)
    }
    return await route()
  })
}

const SUMMARY = {
  month: '2026-09',
  user: { quota: 1000, used: 250 },
  team: { quota: 0, used: 0 },
  teamContext: null
}

beforeEach(() => {
  fetchNexusWithAuthMock.mockReset()
  authState.isLoggedIn.value = false
  authState.currentUser.value = null
  resetCreditsSummaryStateForTest()
})

afterEach(() => {
  resetCreditsSummaryStateForTest()
})

describe('useCreditsSummary', () => {
  it('reads the balance from the summary endpoint and never asks for a price list', async () => {
    serve({ '/api/credits/summary': () => nexusResponse(200, SUMMARY) })

    const credits = useCreditsSummary()
    authState.isLoggedIn.value = true

    await vi.waitFor(() => expect(credits.summary.value?.user.remaining).toBe(750))
    expect(credits.personalQuota.value).toBe(1000)
    expect(credits.personalUsed.value).toBe(250)
    expect(credits.error.value).toBe('')

    // Every request went to the summary endpoint. `serve` also refuses undeclared paths, so a
    // resurrected price-list read fails the balance assertions above instead of being answered.
    expect(
      fetchNexusWithAuthMock.mock.calls.every(([path]) => path === '/api/credits/summary')
    ).toBe(true)
    expect('pricing' in credits).toBe(false)
  })

  /**
   * A balance read that cannot be served must say so and leave no balance behind: a number
   * left over from an earlier read would look like a fresh one next to the error.
   */
  const FAILED_SUMMARY: Array<{ name: string; route: Route; error: string }> = [
    {
      name: 'a timeout',
      route: () => {
        throw new Error('request timeout')
      },
      error: '积分信息获取失败。'
    },
    {
      name: 'a transport failure',
      route: () => {
        throw new Error('net::ERR_CONNECTION_CLOSED')
      },
      error: '积分信息获取失败。'
    },
    {
      name: 'an active network cooldown',
      route: () => {
        throw new Error('Network guard cooldown active for key "credits"')
      },
      error: '积分信息获取失败。'
    },
    {
      name: 'an expired session',
      route: () => nexusResponse(401, { message: 'unauthenticated' }, 'Unauthorized'),
      error: '登录状态已失效，请重新登录后刷新。'
    },
    {
      name: 'a forbidden session',
      route: () => nexusResponse(403, { message: 'forbidden' }, 'Forbidden'),
      error: '登录状态已失效，请重新登录后刷新。'
    },
    {
      name: 'a gateway failure',
      route: () => nexusResponse(502, { message: 'bad gateway' }, 'Bad Gateway'),
      error: '积分信息获取失败：502 Bad Gateway'
    },
    {
      name: 'an unreachable endpoint',
      route: () => {
        throw new Error('summary unreachable')
      },
      error: 'summary unreachable'
    }
  ]

  it.each(FAILED_SUMMARY)(
    'reports $name as an error and no balance at all',
    async ({ route, error }) => {
      serve({ '/api/credits/summary': route })

      const credits = useCreditsSummary()
      authState.isLoggedIn.value = true

      await vi.waitFor(() => expect(credits.error.value).toBe(error))
      expect(credits.summary.value).toBeNull()
    }
  )

  it('clears a stale balance when a later refresh cannot be served', async () => {
    serve({ '/api/credits/summary': () => nexusResponse(200, SUMMARY) })

    const credits = useCreditsSummary()
    authState.isLoggedIn.value = true
    await vi.waitFor(() => expect(credits.summary.value?.user.remaining).toBe(750))

    // The next refresh loses the endpoint. Keeping the previous number would show a balance
    // the account may already have spent, beside an error that says the read failed.
    serve({
      '/api/credits/summary': () => nexusResponse(502, { message: 'bad gateway' }, 'Bad Gateway')
    })

    await credits.refresh()

    await vi.waitFor(() => expect(credits.summary.value).toBeNull())
    expect(credits.error.value).toBe('积分信息获取失败：502 Bad Gateway')
  })

  it('clears the balance and the error when the account signs out', async () => {
    serve({ '/api/credits/summary': () => nexusResponse(200, SUMMARY) })

    const credits = useCreditsSummary()
    authState.isLoggedIn.value = true
    await vi.waitFor(() => expect(credits.summary.value?.user.remaining).toBe(750))

    authState.isLoggedIn.value = false

    await vi.waitFor(() => expect(credits.summary.value).toBeNull())
    expect(credits.error.value).toBe('')
  })

  it('coalesces concurrent refresh calls into a single network request', async () => {
    let requestCount = 0
    serve({
      '/api/credits/summary': async () => {
        requestCount += 1
        return nexusResponse(200, SUMMARY)
      }
    })

    const credits = useCreditsSummary()
    authState.isLoggedIn.value = true

    await vi.waitFor(() => expect(credits.summary.value?.user.remaining).toBe(750))
    const baseCount = requestCount

    // 并发触发 3 次 refresh
    await Promise.all([credits.refresh(), credits.refresh(), credits.refresh()])

    // 只应该增加 1 次网络请求
    expect(requestCount - baseCount).toBe(1)
  })

  it('keeps the auth watcher alive across consumer unmount, sign-out, and re-sign-in', async () => {
    const accountASummary = {
      month: '2026-09',
      user: { quota: 1000, used: 100 },
      team: { quota: 0, used: 0 },
      teamContext: null
    }
    const accountBSummary = {
      month: '2026-09',
      user: { quota: 500, used: 50 },
      team: { quota: 0, used: 0 },
      teamContext: null
    }

    let currentSummary = accountASummary
    serve({ '/api/credits/summary': () => nexusResponse(200, currentSummary) })

    const firstScope = effectScope()
    const firstCredits = firstScope.run(() => useCreditsSummary())!
    authState.isLoggedIn.value = true
    await vi.waitFor(() => expect(firstCredits.summary.value?.user.remaining).toBe(900))

    // Simulate CreditsSummaryBlock unmounting on sign-out.
    firstScope.stop()
    authState.isLoggedIn.value = false
    await vi.waitFor(() => expect(firstCredits.summary.value).toBeNull())

    // Signing in as a different account must trigger a fresh fetch rather than showing stale data.
    currentSummary = accountBSummary
    const secondScope = effectScope()
    const secondCredits = secondScope.run(() => useCreditsSummary())!
    authState.isLoggedIn.value = true
    await vi.waitFor(() => expect(secondCredits.summary.value?.user.remaining).toBe(450))
    expect(secondCredits.personalQuota.value).toBe(500)

    secondScope.stop()
  })

  it('refreshes immediately when the signed-in account changes without signing out', async () => {
    const balances: Record<string, typeof SUMMARY> = {
      'user-a': {
        month: '2026-09',
        user: { quota: 1000, used: 200 },
        team: { quota: 0, used: 0 },
        teamContext: null
      },
      'user-b': {
        month: '2026-09',
        user: { quota: 400, used: 100 },
        team: { quota: 0, used: 0 },
        teamContext: null
      }
    }

    serve({
      '/api/credits/summary': () =>
        nexusResponse(200, balances[authState.currentUser.value?.id ?? 'user-a'])
    })

    authState.currentUser.value = { id: 'user-a' }
    authState.isLoggedIn.value = true
    const credits = useCreditsSummary()
    await vi.waitFor(() => expect(credits.summary.value?.user.remaining).toBe(800))

    authState.currentUser.value = { id: 'user-b' }
    await vi.waitFor(() => expect(credits.summary.value?.user.remaining).toBe(300))
    expect(credits.personalQuota.value).toBe(400)
  })

  it('releases obsolete in-flight requests on sign-out and ignores late response.json commits', async () => {
    let resolveAccountAJson!: (value: unknown) => void
    let callCount = 0
    serve({
      '/api/credits/summary': async () => {
        callCount += 1
        if (callCount === 1) {
          return {
            ok: true,
            status: 200,
            statusText: '',
            headers: {},
            url: '',
            json: () =>
              new Promise((resolve) => {
                resolveAccountAJson = resolve
              }),
            text: async () => ''
          }
        }
        return nexusResponse(200, {
          month: '2026-09',
          user: { quota: 600, used: 120 },
          team: { quota: 0, used: 0 },
          teamContext: null
        })
      }
    })

    const credits = useCreditsSummary()
    authState.currentUser.value = { id: 'user-a' }
    authState.isLoggedIn.value = true
    await vi.waitFor(() => expect(callCount).toBe(1))

    // Sign out while account A's response.json() is still pending, then sign in as account B.
    authState.isLoggedIn.value = false
    authState.currentUser.value = null
    await vi.waitFor(() => expect(credits.summary.value).toBeNull())

    authState.currentUser.value = { id: 'user-b' }
    authState.isLoggedIn.value = true
    await vi.waitFor(() => expect(credits.summary.value?.user.remaining).toBe(480))
    expect(callCount).toBe(2)

    // Resolving account A's obsolete json() must not overwrite account B's balance.
    resolveAccountAJson({
      month: '2026-09',
      user: { quota: 9999, used: 0 },
      team: { quota: 0, used: 0 },
      teamContext: null
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(credits.summary.value?.user.remaining).toBe(480)
    expect(credits.personalQuota.value).toBe(600)
  })
})
