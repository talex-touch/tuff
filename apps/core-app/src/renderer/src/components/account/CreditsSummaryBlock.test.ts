// @vitest-environment jsdom
import type * as VueModule from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CreditsSummaryBlock from './CreditsSummaryBlock.vue'

/**
 * The block shows the balance alone. The published rate card moved to the Nexus dashboard, so
 * no capability name and no price may be rendered here again.
 *
 * The mocked composable still carries the retired `pricing` list on purpose: a component that
 * starts reading it — the regression this test exists to catch — renders its capability names
 * and rates, and every absence assertion below fails.
 */
const creditsMock = vi.hoisted(() => {
  const { computed, ref } = require('vue') as typeof VueModule

  const isLoggedIn = ref(true)
  const loading = ref(false)
  const error = ref('')
  const balance = ref({ quota: 900, used: 120, remaining: 780 })
  const teamBalance = ref({ quota: 0, used: 0, remaining: 0 })
  const hasTeamPool = ref(false)
  const teamName = ref('')
  const hasSummary = ref(true)
  const refresh = vi.fn(async () => {})
  const openCreditsDashboard = vi.fn()

  return {
    isLoggedIn,
    loading,
    error,
    balance,
    teamBalance,
    hasTeamPool,
    teamName,
    hasSummary,
    refresh,
    openCreditsDashboard,
    pricing: computed(() => [
      {
        capability: 'vision.ocr',
        unit: 'image',
        creditsPerUnit: 2000,
        secondaryUnit: null,
        secondaryCreditsPerUnit: null,
        minCredits: 1
      },
      {
        capability: 'image.translate.e2e',
        unit: 'image',
        creditsPerUnit: 3000,
        secondaryUnit: null,
        secondaryCreditsPerUnit: null,
        minCredits: 1
      }
    ]),
    state: {
      isLoggedIn: computed(() => isLoggedIn.value),
      loading: computed(() => loading.value),
      error: computed(() => error.value),
      summary: computed(() =>
        hasSummary.value
          ? {
              month: '2026-09',
              user: balance.value,
              team: teamBalance.value,
              teamContext: hasTeamPool.value
                ? {
                    id: 'team-1',
                    name: teamName.value,
                    type: 'organization' as const,
                    hasTeamPool: true
                  }
                : null
            }
          : null
      ),
      personalRemaining: computed(() => balance.value.remaining),
      personalUsed: computed(() => balance.value.used),
      personalQuota: computed(() => balance.value.quota),
      hasTeamPool: computed(() => hasTeamPool.value),
      teamRemaining: computed(() => teamBalance.value.remaining),
      teamUsed: computed(() => teamBalance.value.used),
      teamQuota: computed(() => teamBalance.value.quota),
      refresh,
      openCreditsDashboard
    }
  }
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key),
    locale: { value: 'en-US' }
  })
}))

vi.mock('~/modules/nexus/credits-summary', () => ({
  useCreditsSummary: () => ({ ...creditsMock.state, pricing: creditsMock.pricing })
}))

const stubs = {
  TuffGroupBlock: {
    template: '<section><slot /></section>',
    props: ['name', 'description']
  },
  SettingChip: {
    template: '<span class="setting-chip"><slot /></span>',
    props: ['mono', 'tone']
  },
  TxButton: {
    template: '<button type="button" @click="$emit(\'click\', $event)"><slot /></button>',
    emits: ['click']
  },
  TxProgressBar: {
    props: ['percentage', 'status', 'ariaLabel', 'height'],
    template:
      '<div role="progressbar" :aria-label="ariaLabel" :aria-valuenow="percentage" :data-status="status" />'
  },
  TxSkeleton: {
    template: '<div class="tx-skeleton-stub" />'
  }
}

let mounted: Array<{ unmount: () => void }> = []

beforeEach(() => {
  creditsMock.isLoggedIn.value = true
  creditsMock.loading.value = false
  creditsMock.error.value = ''
  creditsMock.balance.value = { quota: 900, used: 120, remaining: 780 }
  creditsMock.teamBalance.value = { quota: 0, used: 0, remaining: 0 }
  creditsMock.hasTeamPool.value = false
  creditsMock.teamName.value = ''
  creditsMock.hasSummary.value = true
  creditsMock.refresh.mockClear()
  creditsMock.openCreditsDashboard.mockClear()
})

afterEach(() => {
  for (const wrapper of mounted) wrapper.unmount()
  mounted = []
})

describe('credits summary block', () => {
  it('renders the remaining, used and granted balance with progress and no capability or price', () => {
    const wrapper = mount(CreditsSummaryBlock, { global: { stubs } })
    mounted.push(wrapper)

    const text = wrapper.text()
    // Match the mocked i18n locale (`en-US`) so assertions do not depend on the host locale.
    const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
    expect(text).toContain(amount.format(780))
    expect(text).toContain(amount.format(120))
    expect(text).toContain(amount.format(900))
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(true)

    expect(text).not.toContain('vision.ocr')
    expect(text).not.toContain('image.translate.e2e')
    expect(text).not.toContain('2000')
    expect(text).not.toContain('3000')
  })

  it('renders team pool remaining and quota when an organization pool is active', () => {
    creditsMock.hasTeamPool.value = true
    creditsMock.teamName.value = 'Tuff Labs'
    creditsMock.teamBalance.value = { quota: 4_000_000, used: 25_674, remaining: 3_974_326 }

    const wrapper = mount(CreditsSummaryBlock, { global: { stubs } })
    mounted.push(wrapper)

    const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
    expect(wrapper.text()).toContain('Tuff Labs')
    expect(wrapper.text()).toContain(amount.format(3_974_326))
    expect(wrapper.text()).toContain(amount.format(4_000_000))
    const bars = wrapper.findAll('[role="progressbar"]')
    expect(bars).toHaveLength(2)
    expect(bars[1]!.attributes('aria-label')).toBe('creditsSummary.teamUsed')
  })

  it('hides the block when signed out and renders error retry when signed in', async () => {
    creditsMock.isLoggedIn.value = false
    const signedOut = mount(CreditsSummaryBlock, { global: { stubs } })
    mounted.push(signedOut)
    expect(signedOut.find('section').exists()).toBe(false)
    expect(signedOut.text()).toBe('')

    creditsMock.isLoggedIn.value = true
    creditsMock.hasSummary.value = false
    creditsMock.error.value = 'Network timeout'
    const errored = mount(CreditsSummaryBlock, { global: { stubs } })
    mounted.push(errored)
    expect(errored.get('[role="alert"]').text()).toContain('Network timeout')
    await errored.findAll('button')[0]!.trigger('click')
    expect(creditsMock.refresh).toHaveBeenCalledOnce()
  })

  it('shows billing notice only in intelligence context', () => {
    const settingsWrapper = mount(CreditsSummaryBlock, {
      props: { context: 'settings' },
      global: { stubs }
    })
    mounted.push(settingsWrapper)
    expect(settingsWrapper.text()).not.toContain('creditsSummary.billingNoticeTitle')

    const intelWrapper = mount(CreditsSummaryBlock, {
      props: { context: 'intelligence' },
      global: { stubs }
    })
    mounted.push(intelWrapper)
    expect(intelWrapper.text()).toContain('creditsSummary.billingNoticeTitle')
  })

  it('preserves summary-shaped layout during initial loading delay before falling back to empty state', async () => {
    creditsMock.hasSummary.value = false
    creditsMock.loading.value = true

    const wrapper = mount(CreditsSummaryBlock, { global: { stubs } })
    mounted.push(wrapper)

    expect(wrapper.find('.credits-panel[aria-busy="true"]').exists()).toBe(true)
    expect(wrapper.find('.credits-state').exists()).toBe(false)

    creditsMock.loading.value = false
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.credits-panel[aria-busy="true"]').exists()).toBe(false)
    expect(wrapper.find('.credits-state').text()).toContain('creditsSummary.empty')
  })
})
