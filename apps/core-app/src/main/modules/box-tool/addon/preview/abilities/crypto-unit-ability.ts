import type {
  PreviewAbilityResult,
  PreviewAbilitySafetyPolicy,
  PreviewCardPayload
} from '@talex-touch/utils'
import type { PreviewAbilityContext } from '../preview-ability'
import { BasePreviewAbility } from '../preview-ability'
import { fxRateProvider } from '../providers'

const MAX_INPUT_LENGTH = 120

type CryptoFamily = 'BTC' | 'ETH'

interface CryptoSubUnitSpec {
  code: string
  family: CryptoFamily
  /** Exact denominator per 1 base coin (e.g. 1 BTC = 1e8 sat). */
  perBaseCoin: number
  display: string
}

const CRYPTO_SUBUNITS: Readonly<Record<string, CryptoSubUnitSpec>> = Object.freeze({
  btc: { code: 'BTC', family: 'BTC', perBaseCoin: 1, display: 'BTC' },
  bitcoin: { code: 'BTC', family: 'BTC', perBaseCoin: 1, display: 'BTC' },
  '₿': { code: 'BTC', family: 'BTC', perBaseCoin: 1, display: 'BTC' },
  mbtc: { code: 'mBTC', family: 'BTC', perBaseCoin: 1_000, display: 'mBTC' },
  ubtc: { code: 'μBTC', family: 'BTC', perBaseCoin: 1_000_000, display: 'μBTC' },
  μbtc: { code: 'μBTC', family: 'BTC', perBaseCoin: 1_000_000, display: 'μBTC' },
  sat: { code: 'sat', family: 'BTC', perBaseCoin: 100_000_000, display: 'satoshi' },
  sats: { code: 'sat', family: 'BTC', perBaseCoin: 100_000_000, display: 'satoshi' },
  satoshi: { code: 'sat', family: 'BTC', perBaseCoin: 100_000_000, display: 'satoshi' },
  satoshis: { code: 'sat', family: 'BTC', perBaseCoin: 100_000_000, display: 'satoshi' },
  聪: { code: 'sat', family: 'BTC', perBaseCoin: 100_000_000, display: 'satoshi' },
  eth: { code: 'ETH', family: 'ETH', perBaseCoin: 1, display: 'ETH' },
  ether: { code: 'ETH', family: 'ETH', perBaseCoin: 1, display: 'ETH' },
  Ξ: { code: 'ETH', family: 'ETH', perBaseCoin: 1, display: 'ETH' },
  gwei: { code: 'gwei', family: 'ETH', perBaseCoin: 1_000_000_000, display: 'gwei' },
  wei: { code: 'wei', family: 'ETH', perBaseCoin: 1_000_000_000_000_000_000, display: 'wei' }
})

const SUBUNIT_ONLY_KEYS = new Set([
  'mbtc',
  'ubtc',
  'μbtc',
  'sat',
  'sats',
  'satoshi',
  'satoshis',
  '聪',
  'gwei',
  'wei'
])

const CRYPTO_QUERY_PATTERN =
  /^\s*([-+]?(?:\d+(?:\.\d+)?|\.\d+))\s*([a-zμ₿Ξ\u4E00-\u9FA5]+)\s+(?:to|in|as|->|=|转|换成)\s+([a-zμ₿Ξ\u4E00-\u9FA5]+)\s*$/i

export interface CryptoUnitQuery {
  amount: number
  fromKey: string
  toKey: string
  fromCrypto: CryptoSubUnitSpec | null
  toCrypto: CryptoSubUnitSpec | null
  fromFiat: string | null
  toFiat: string | null
}

function resolveFiatCode(raw: string): string | null {
  const lower = raw.trim().toLowerCase()
  if (Object.hasOwn(CRYPTO_SUBUNITS, lower)) return null
  const normalized = fxRateProvider.normalizeCurrency(raw)
  if (!normalized || normalized === 'BTC' || normalized === 'ETH') return null
  return normalized
}

export function parseCryptoUnitQuery(input: string): CryptoUnitQuery | null {
  const match = CRYPTO_QUERY_PATTERN.exec(input.trim())
  if (!match) return null

  const amount = Number(match[1])
  if (!Number.isFinite(amount)) return null

  const fromKey = match[2].trim().toLowerCase()
  const toKey = match[3].trim().toLowerCase()
  const fromCrypto = CRYPTO_SUBUNITS[fromKey] ?? null
  const toCrypto = CRYPTO_SUBUNITS[toKey] ?? null

  // Let CurrencyPreviewAbility handle plain BTC <-> fiat unless a crypto subunit (sat/mbtc/gwei/wei) is involved.
  const usesSubunit = SUBUNIT_ONLY_KEYS.has(fromKey) || SUBUNIT_ONLY_KEYS.has(toKey)
  if (!usesSubunit) {
    return null
  }

  if (fromCrypto && toCrypto) {
    if (fromCrypto.family !== toCrypto.family) return null
    return {
      amount,
      fromKey,
      toKey,
      fromCrypto,
      toCrypto,
      fromFiat: null,
      toFiat: null
    }
  }

  if (fromCrypto && !toCrypto) {
    const toFiat = resolveFiatCode(match[3])
    if (!toFiat) return null
    return {
      amount,
      fromKey,
      toKey,
      fromCrypto,
      toCrypto: null,
      fromFiat: null,
      toFiat
    }
  }

  if (!fromCrypto && toCrypto) {
    const fromFiat = resolveFiatCode(match[2])
    if (!fromFiat) return null
    return {
      amount,
      fromKey,
      toKey,
      fromCrypto: null,
      toCrypto,
      fromFiat,
      toFiat: null
    }
  }

  return null
}

function formatCryptoNumber(value: number): string {
  if (!Number.isFinite(value)) return '0'
  if (Math.abs(value) === 0) return '0'
  if (Number.isInteger(value) && Math.abs(value) < 1e15) {
    return value.toString()
  }
  if (Math.abs(value) >= 1) {
    return value.toFixed(8).replace(/\.?0+$/, '')
  }
  return value.toFixed(12).replace(/\.?0+$/, '')
}

export class CryptoUnitAbility extends BasePreviewAbility {
  readonly id = 'preview.crypto.unit'
  override readonly label = 'Crypto Unit Conversion'
  readonly priority = 36
  override readonly safety: PreviewAbilitySafetyPolicy = {
    input: {
      maxLength: MAX_INPUT_LENGTH,
      syntax:
        'sat/BTC/mBTC/gwei/wei/ETH unit conversions and optional fiat lookup (e.g. 100000 sats to BTC, 50000 sats to USD)',
      notes:
        'Exact unit ratio math offline; uses cached FxRateProvider rates only when fiat target is requested.'
    },
    dependencies: ['parser', 'cache'],
    usesDynamicExecution: false,
    usesNetwork: false,
    usesCache: true
  }

  override canHandle(query: { text?: string }): boolean {
    const text = query.text?.trim() ?? ''
    if (!text || text.length > MAX_INPUT_LENGTH) return false
    return parseCryptoUnitQuery(text) !== null
  }

  override async execute(context: PreviewAbilityContext): Promise<PreviewAbilityResult | null> {
    const startedAt = Date.now()
    const text = this.getNormalizedQuery(context.query)
    if (!text || !this.isInputWithinLimit(context)) return null
    this.throwIfAborted(context.signal)

    const parsed = parseCryptoUnitQuery(text)
    if (!parsed) return null

    const isZh = (context.locale ?? 'zh-CN').startsWith('zh')

    if (parsed.fromCrypto && parsed.toCrypto) {
      const baseCoins = parsed.amount / parsed.fromCrypto.perBaseCoin
      const converted = baseCoins * parsed.toCrypto.perBaseCoin
      if (!Number.isFinite(converted)) return null

      const formatted = formatCryptoNumber(converted)
      const chips =
        parsed.fromCrypto.family === 'BTC'
          ? [
              { label: 'BTC', value: formatCryptoNumber(baseCoins) },
              { label: 'mBTC', value: formatCryptoNumber(baseCoins * 1_000) },
              { label: 'satoshi', value: formatCryptoNumber(baseCoins * 100_000_000) }
            ]
          : [
              { label: 'ETH', value: formatCryptoNumber(baseCoins) },
              { label: 'gwei', value: formatCryptoNumber(baseCoins * 1_000_000_000) },
              { label: 'wei', value: formatCryptoNumber(baseCoins * 1e18) }
            ]

      const usdConv = fxRateProvider.convert(baseCoins, parsed.fromCrypto.family, 'USD')
      const payload: PreviewCardPayload = {
        abilityId: this.id,
        title: `${parsed.amount} ${parsed.fromCrypto.code} → ${parsed.toCrypto.code}`,
        subtitle: isZh ? '加密货币单位换算' : 'Crypto Unit Conversion',
        primaryLabel: `${parsed.fromCrypto.code} → ${parsed.toCrypto.code}`,
        primaryValue: formatted,
        primaryUnit: parsed.toCrypto.code,
        ...(usdConv
          ? {
              secondaryLabel: isZh ? '约合 USD' : 'Approx. USD',
              secondaryValue: `$${usdConv.result.toFixed(2)}`
            }
          : {}),
        badges: [parsed.fromCrypto.family, isZh ? '精确换算' : 'Exact'],
        chips,
        sections: [
          {
            title: isZh ? '换算基准' : 'Reference',
            rows: [
              {
                label: isZh ? '基准比例' : 'Ratio',
                value:
                  parsed.fromCrypto.family === 'BTC'
                    ? '1 BTC = 100,000,000 sat'
                    : '1 ETH = 1,000,000,000 gwei = 10^18 wei'
              }
            ]
          }
        ]
      }

      return {
        abilityId: this.id,
        confidence: 0.9,
        payload,
        durationMs: Date.now() - startedAt
      }
    }

    if (parsed.fromCrypto && parsed.toFiat) {
      const baseCoins = parsed.amount / parsed.fromCrypto.perBaseCoin
      const fiatConv = fxRateProvider.convert(baseCoins, parsed.fromCrypto.family, parsed.toFiat)
      if (!fiatConv?.rate) return null

      const status = fxRateProvider.getStatus()
      const payload: PreviewCardPayload = {
        abilityId: this.id,
        title: `${parsed.amount} ${parsed.fromCrypto.code} → ${parsed.toFiat}`,
        subtitle: isZh ? '加密货币法币估算' : 'Crypto to Fiat Estimate',
        primaryLabel: `${parsed.fromCrypto.code} → ${parsed.toFiat}`,
        primaryValue: fiatConv.result.toFixed(4),
        primaryUnit: parsed.toFiat,
        secondaryLabel: parsed.fromCrypto.family,
        secondaryValue: `${formatCryptoNumber(baseCoins)} ${parsed.fromCrypto.family}`,
        badges: [parsed.fromCrypto.family, status.source.toUpperCase()],
        chips: [
          { label: parsed.fromCrypto.family, value: formatCryptoNumber(baseCoins) },
          {
            label: isZh ? '参考汇率' : 'Rate',
            value: `1 ${parsed.fromCrypto.family} = ${fiatConv.rate.rate.toFixed(2)} ${parsed.toFiat}`
          }
        ]
      }

      return {
        abilityId: this.id,
        confidence: 0.84,
        payload,
        durationMs: Date.now() - startedAt
      }
    }

    if (parsed.fromFiat && parsed.toCrypto) {
      const coinConv = fxRateProvider.convert(
        parsed.amount,
        parsed.fromFiat,
        parsed.toCrypto.family
      )
      if (!coinConv) return null

      const subAmount = coinConv.result * parsed.toCrypto.perBaseCoin
      const status = fxRateProvider.getStatus()
      const payload: PreviewCardPayload = {
        abilityId: this.id,
        title: `${parsed.amount} ${parsed.fromFiat} → ${parsed.toCrypto.code}`,
        subtitle: isZh ? '法币换算加密货币单位' : 'Fiat to Crypto Unit Estimate',
        primaryLabel: `${parsed.fromFiat} → ${parsed.toCrypto.code}`,
        primaryValue: formatCryptoNumber(subAmount),
        primaryUnit: parsed.toCrypto.code,
        secondaryLabel: parsed.toCrypto.family,
        secondaryValue: `${formatCryptoNumber(coinConv.result)} ${parsed.toCrypto.family}`,
        badges: [parsed.toCrypto.family, status.source.toUpperCase()],
        chips: [
          { label: parsed.toCrypto.family, value: formatCryptoNumber(coinConv.result) },
          {
            label: parsed.toCrypto.code,
            value: `${formatCryptoNumber(subAmount)} ${parsed.toCrypto.code}`
          }
        ]
      }

      return {
        abilityId: this.id,
        confidence: 0.84,
        payload,
        durationMs: Date.now() - startedAt
      }
    }

    return null
  }
}
