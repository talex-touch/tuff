import { describe, expect, it, vi } from 'vitest'

vi.mock('../providers', () => ({
  fxRateProvider: {
    normalizeCurrency: vi.fn((raw: string) => {
      const upper = raw.trim().toUpperCase()
      const map: Record<string, string> = {
        USD: 'USD',
        CNY: 'CNY',
        EUR: 'EUR',
        美元: 'USD',
        人民币: 'CNY'
      }
      return map[raw.trim()] ?? map[upper] ?? null
    }),
    convert: vi.fn((amount: number, from: string, to: string) => {
      if (from === 'BTC' && to === 'USD') {
        return {
          result: amount * 100_000,
          rate: {
            base: 'BTC',
            quote: 'USD',
            rate: 100_000,
            updatedAt: 1700000000000,
            source: 'default'
          },
          formatted: `${amount * 100_000} USD`
        }
      }
      if (from === 'USD' && to === 'BTC') {
        return {
          result: amount / 100_000,
          rate: {
            base: 'USD',
            quote: 'BTC',
            rate: 0.00001,
            updatedAt: 1700000000000,
            source: 'default'
          },
          formatted: `${amount / 100_000} BTC`
        }
      }
      return null
    }),
    getStatus: vi.fn(() => ({
      lastRefresh: 1700000000000,
      source: 'default',
      isStale: false,
      currencyCount: 3
    }))
  }
}))

import { ChemistryMolarMassAbility } from './chemistry-molar-mass-ability'
import { CryptoUnitAbility } from './crypto-unit-ability'
import {
  DeveloperConversionAbility,
  evaluateBitwiseExpression,
  parseExtendedDataConversion
} from './developer-conversion-ability'
import { EnhancedTimeAbility } from './enhanced-time-ability'

function ctx(text: string, locale: 'en-US' | 'zh-CN' = 'en-US') {
  return {
    query: { text, inputs: [] },
    signal: new AbortController().signal,
    locale
  }
}

describe('DeveloperConversionAbility', () => {
  const ability = new DeveloperConversionAbility()

  it('evaluates bitwise expressions safely without dynamic execution', async () => {
    expect(evaluateBitwiseExpression('0xff & 0x0f')?.value).toBe(15n)
    expect(evaluateBitwiseExpression('1 << 10')?.value).toBe(1024n)
    expect(evaluateBitwiseExpression('12 xor 5')?.value).toBe(9n)
    expect(evaluateBitwiseExpression('~0xff')?.value).toBe(-256n)
    expect(evaluateBitwiseExpression('0b1010 | 0b0101')?.value).toBe(15n)
    // Power math stays out of bitwise parser
    expect(evaluateBitwiseExpression('2 ^ 8')).toBeNull()

    const result = await ability.execute(ctx('0xff & 0x0f'))
    expect(result?.payload.primaryValue).toBe('0xF')
    expect(result?.payload.secondaryValue).toBe('15')
  })

  it('converts IEC binary vs SI decimal data sizes and transfer rates', async () => {
    const gibToMb = parseExtendedDataConversion('1 GiB to MB')
    expect(gibToMb?.result).toBeCloseTo(1073.741824, 4)

    const rate = parseExtendedDataConversion('100 Mbps to MB/s')
    expect(rate?.result).toBeCloseTo(12.5, 4)

    const result = await ability.execute(ctx('1 TiB to GB'))
    expect(result?.payload.primaryUnit).toBe('GB')
    expect(Number(result?.payload.primaryValue)).toBeCloseTo(1099.511628, 3)
  })
})

describe('CryptoUnitAbility', () => {
  const ability = new CryptoUnitAbility()

  it('converts BTC/satoshi/mBTC and ETH/gwei/wei offline accurately', async () => {
    const satResult = await ability.execute(ctx('100000 sats to btc'))
    expect(satResult?.payload.primaryValue).toBe('0.001')
    expect(satResult?.payload.primaryUnit).toBe('BTC')

    const toSat = await ability.execute(ctx('0.25 btc to sat'))
    expect(toSat?.payload.primaryValue).toBe('25000000')

    const ethResult = await ability.execute(ctx('25 gwei to eth'))
    expect(ethResult?.payload.primaryValue).toBe('0.000000025')
  })

  it('converts satoshis to and from fiat when fxRateProvider has rates', async () => {
    const toUsd = await ability.execute(ctx('100000 sats to usd'))
    expect(toUsd?.payload.primaryValue).toBe('100.0000')
    expect(toUsd?.payload.primaryUnit).toBe('USD')

    const fromUsd = await ability.execute(ctx('50 usd to sats'))
    expect(fromUsd?.payload.primaryValue).toBe('50000')
    expect(fromUsd?.payload.primaryUnit).toBe('sat')
  })
})

describe('ChemistryMolarMassAbility', () => {
  const ability = new ChemistryMolarMassAbility()

  it('calculates molar mass for formulas, nested groups, and hydrates', async () => {
    const water = await ability.execute(ctx('H2O'))
    expect(Number(water?.payload.primaryValue)).toBeCloseTo(18.015, 2)
    expect(water?.payload.primaryUnit).toBe('g/mol')

    const glucose = await ability.execute(ctx('C6H12O6'))
    expect(Number(glucose?.payload.primaryValue)).toBeCloseTo(180.156, 2)

    const calciumHydroxide = await ability.execute(ctx('Ca(OH)2'))
    expect(Number(calciumHydroxide?.payload.primaryValue)).toBeCloseTo(74.092, 2)

    const hydrate = await ability.execute(ctx('CuSO4·5H2O'))
    expect(Number(hydrate?.payload.primaryValue)).toBeCloseTo(249.681, 1)

    const explicit = await ability.execute(ctx('molar mass Fe'))
    expect(Number(explicit?.payload.primaryValue)).toBeCloseTo(55.845, 2)
  })

  it('does not false-positive on normal English words or code identifiers', () => {
    for (const nonFormula of ['No', 'He', 'In', 'TypeScript', 'GitHub', 'V8', 'S3', 'MacOS']) {
      expect(ability.canHandle({ text: nonFormula })).toBe(false)
    }
  })
})

describe('EnhancedTimeAbility', () => {
  const fixedNow = new Date('2026-12-07T12:00:00.000Z')
  const ability = new EnhancedTimeAbility(() => new Date(fixedNow.getTime()))

  it('converts times across timezones and resolves world clock queries', async () => {
    const tzConv = await ability.execute(ctx('2026-12-07 14:30 UTC to Tokyo'))
    expect(tzConv?.payload.primaryValue).toContain('23:30:00')
    expect(tzConv?.payload.secondaryValue).toContain('+9h')

    const worldClock = await ability.execute(ctx('now in London'))
    expect(worldClock?.payload.primaryLabel).toBe('Europe/London')
    expect(worldClock?.payload.primaryValue).toContain('12:00:00')
  })

  it('computes calendar date arithmetic, business days, and unix timestamps', async () => {
    const addDays = await ability.execute(ctx('2026-12-07 + 90 days'))
    expect(addDays?.payload.primaryValue).toBe('2027-03-07')

    const bizDays = await ability.execute(ctx('business days between 2026-12-07 and 2026-12-14'))
    expect(bizDays?.payload.primaryValue).toBe('5')

    const unix = await ability.execute(ctx('unix 1700000000'))
    expect(unix?.payload.primaryValue).toBe('2023-11-14T22:13:20.000Z')
  })
})
