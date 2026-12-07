import type {
  PreviewAbilityResult,
  PreviewAbilitySafetyPolicy,
  PreviewCardPayload
} from '@talex-touch/utils'
import type { PreviewAbilityContext } from '../preview-ability'
import { BasePreviewAbility } from '../preview-ability'

const MAX_INPUT_LENGTH = 160
const MAX_TOKENS = 128
const MAX_PARSE_DEPTH = 24
const MAX_SHIFT_BITS = 256n
const MAX_BIGINT_BITS = 256

type BitToken =
  | { type: 'int'; value: bigint; radix: 2 | 8 | 10 | 16 }
  | { type: 'op'; value: '&' | '|' | '^' | '~' | '<<' | '>>' | '>>>' | '(' | ')' }
  | { type: 'eof' }

const WORD_OP_MAP: Readonly<Record<string, '&' | '|' | '^' | '~' | '<<' | '>>' | '>>>'>> =
  Object.freeze({
    and: '&',
    or: '|',
    xor: '^',
    not: '~',
    shl: '<<',
    shr: '>>',
    ushr: '>>>'
  })

function tokenizeBitwise(raw: string): { tokens: BitToken[]; hasHexInput: boolean } | null {
  const tokens: BitToken[] = []
  let index = 0
  let hasHexInput = false
  let hasExplicitBitwiseOp = false
  let hasPrefixedLiteral = false

  const push = (token: BitToken): boolean => {
    tokens.push(token)
    return tokens.length <= MAX_TOKENS
  }

  while (index < raw.length) {
    const ch = raw[index]
    if (/\s/.test(ch)) {
      index += 1
      continue
    }

    if (raw.startsWith('>>>', index)) {
      if (!push({ type: 'op', value: '>>>' })) return null
      hasExplicitBitwiseOp = true
      index += 3
      continue
    }
    if (raw.startsWith('<<', index) || raw.startsWith('>>', index)) {
      const op = raw.slice(index, index + 2) as '<<' | '>>'
      if (!push({ type: 'op', value: op })) return null
      hasExplicitBitwiseOp = true
      index += 2
      continue
    }

    if (ch === '&' || ch === '|' || ch === '^' || ch === '~' || ch === '(' || ch === ')') {
      if (!push({ type: 'op', value: ch })) return null
      if (ch === '&' || ch === '|' || ch === '~') {
        hasExplicitBitwiseOp = true
      }
      index += 1
      continue
    }

    if (ch === '0' && index + 1 < raw.length && /[xXbBoO]/.test(raw[index + 1])) {
      const prefix = raw[index + 1].toLowerCase()
      const start = index + 2
      let end = start
      const matcher = prefix === 'x' ? /[0-9a-fA-F_]/ : prefix === 'b' ? /[01_]/ : /[0-7_]/
      while (end < raw.length && matcher.test(raw[end])) {
        end += 1
      }
      const digits = raw.slice(start, end).replace(/_/g, '')
      if (!digits || digits.length > 64) return null
      const value =
        prefix === 'x'
          ? BigInt(`0x${digits}`)
          : prefix === 'b'
            ? BigInt(`0b${digits}`)
            : BigInt(`0o${digits}`)
      const radix = prefix === 'x' ? 16 : prefix === 'b' ? 2 : 8
      if (radix === 16) hasHexInput = true
      hasPrefixedLiteral = true
      if (!push({ type: 'int', value, radix })) return null
      index = end
      continue
    }

    if (/[0-9]/.test(ch)) {
      const start = index
      while (index < raw.length && /[0-9_]/.test(raw[index])) {
        index += 1
      }
      const digits = raw.slice(start, index).replace(/_/g, '')
      if (!digits || digits.length > 64) return null
      if (!push({ type: 'int', value: BigInt(digits), radix: 10 })) return null
      continue
    }

    if (/[a-zA-Z]/.test(ch)) {
      const start = index
      while (index < raw.length && /[a-zA-Z]/.test(raw[index])) {
        index += 1
      }
      const word = raw.slice(start, index).toLowerCase()
      const mapped = WORD_OP_MAP[word]
      if (!mapped) return null
      hasExplicitBitwiseOp = true
      if (!push({ type: 'op', value: mapped })) return null
      continue
    }

    return null
  }

  // Require an unambiguous bitwise operator or prefixed literal with `^` so `2 ^ 8` stays power math.
  const hasCaret = tokens.some((token) => token.type === 'op' && token.value === '^')
  if (!hasExplicitBitwiseOp && !(hasCaret && hasPrefixedLiteral)) {
    return null
  }

  tokens.push({ type: 'eof' })
  return { tokens, hasHexInput }
}

class SafeBitwiseParser {
  private index = 0

  constructor(private readonly tokens: readonly BitToken[]) {}

  parse(): bigint | null {
    const value = this.parseOr(0)
    if (value === null || this.peek().type !== 'eof') return null
    const abs = value < 0n ? -value : value
    if (abs.toString(2).length > MAX_BIGINT_BITS) return null
    return value
  }

  private parseOr(depth: number): bigint | null {
    if (depth > MAX_PARSE_DEPTH) return null
    let left = this.parseXor(depth + 1)
    if (left === null) return null
    while (this.matches('|')) {
      this.index += 1
      const right = this.parseXor(depth + 1)
      if (right === null) return null
      left = left | right
    }
    return left
  }

  private parseXor(depth: number): bigint | null {
    if (depth > MAX_PARSE_DEPTH) return null
    let left = this.parseAnd(depth + 1)
    if (left === null) return null
    while (this.matches('^')) {
      this.index += 1
      const right = this.parseAnd(depth + 1)
      if (right === null) return null
      left = left ^ right
    }
    return left
  }

  private parseAnd(depth: number): bigint | null {
    if (depth > MAX_PARSE_DEPTH) return null
    let left = this.parseShift(depth + 1)
    if (left === null) return null
    while (this.matches('&')) {
      this.index += 1
      const right = this.parseShift(depth + 1)
      if (right === null) return null
      left = left & right
    }
    return left
  }

  private parseShift(depth: number): bigint | null {
    if (depth > MAX_PARSE_DEPTH) return null
    let left = this.parseUnary(depth + 1)
    if (left === null) return null
    while (this.matches('<<') || this.matches('>>') || this.matches('>>>')) {
      const token = this.peek() as Extract<BitToken, { type: 'op' }>
      this.index += 1
      const right = this.parseUnary(depth + 1)
      if (right === null || right < 0n || right > MAX_SHIFT_BITS) return null
      if (token.value === '<<') {
        left = left << right
        const abs = left < 0n ? -left : left
        if (abs.toString(2).length > MAX_BIGINT_BITS) return null
      } else if (token.value === '>>') {
        left = left >> right
      } else {
        const unsigned32 = BigInt.asUintN(32, left)
        left = unsigned32 >> (right & 31n)
      }
    }
    return left
  }

  private parseUnary(depth: number): bigint | null {
    if (depth > MAX_PARSE_DEPTH) return null
    if (this.matches('~')) {
      this.index += 1
      const value = this.parseUnary(depth + 1)
      return value === null ? null : ~value
    }
    return this.parsePrimary(depth + 1)
  }

  private parsePrimary(depth: number): bigint | null {
    if (depth > MAX_PARSE_DEPTH) return null
    const token = this.peek()
    if (token.type === 'int') {
      this.index += 1
      return token.value
    }
    if (this.matches('(')) {
      this.index += 1
      const inner = this.parseOr(depth + 1)
      if (inner === null || !this.matches(')')) return null
      this.index += 1
      return inner
    }
    return null
  }

  private peek(): BitToken {
    return this.tokens[this.index] ?? { type: 'eof' }
  }

  private matches(op: Extract<BitToken, { type: 'op' }>['value']): boolean {
    const token = this.peek()
    return token.type === 'op' && token.value === op
  }
}

export function evaluateBitwiseExpression(
  input: string
): { value: bigint; hasHexInput: boolean } | null {
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > MAX_INPUT_LENGTH) return null
  const tokenized = tokenizeBitwise(trimmed)
  if (!tokenized) return null
  const value = new SafeBitwiseParser(tokenized.tokens).parse()
  if (value === null) return null
  return { value, hasHexInput: tokenized.hasHexInput }
}

interface DataUnitSpec {
  symbol: string
  family: 'size' | 'rate'
  standard: 'iec' | 'si' | 'base'
  bytesFactor: number
}

const DATA_UNIT_SPECS: Readonly<Record<string, DataUnitSpec>> = Object.freeze({
  b: { symbol: 'B', family: 'size', standard: 'base', bytesFactor: 1 },
  byte: { symbol: 'B', family: 'size', standard: 'base', bytesFactor: 1 },
  bytes: { symbol: 'B', family: 'size', standard: 'base', bytesFactor: 1 },
  bit: { symbol: 'bit', family: 'size', standard: 'base', bytesFactor: 0.125 },
  bits: { symbol: 'bit', family: 'size', standard: 'base', bytesFactor: 0.125 },
  kib: { symbol: 'KiB', family: 'size', standard: 'iec', bytesFactor: 1024 },
  mib: { symbol: 'MiB', family: 'size', standard: 'iec', bytesFactor: 1024 ** 2 },
  gib: { symbol: 'GiB', family: 'size', standard: 'iec', bytesFactor: 1024 ** 3 },
  tib: { symbol: 'TiB', family: 'size', standard: 'iec', bytesFactor: 1024 ** 4 },
  pib: { symbol: 'PiB', family: 'size', standard: 'iec', bytesFactor: 1024 ** 5 },
  eib: { symbol: 'EiB', family: 'size', standard: 'iec', bytesFactor: 1024 ** 6 },
  kb: { symbol: 'KB', family: 'size', standard: 'si', bytesFactor: 1000 },
  mb: { symbol: 'MB', family: 'size', standard: 'si', bytesFactor: 1000 ** 2 },
  gb: { symbol: 'GB', family: 'size', standard: 'si', bytesFactor: 1000 ** 3 },
  tb: { symbol: 'TB', family: 'size', standard: 'si', bytesFactor: 1000 ** 4 },
  pb: { symbol: 'PB', family: 'size', standard: 'si', bytesFactor: 1000 ** 5 },
  eb: { symbol: 'EB', family: 'size', standard: 'si', bytesFactor: 1000 ** 6 },
  bps: { symbol: 'bps', family: 'rate', standard: 'si', bytesFactor: 0.125 },
  kbps: { symbol: 'Kbps', family: 'rate', standard: 'si', bytesFactor: 125 },
  mbps: { symbol: 'Mbps', family: 'rate', standard: 'si', bytesFactor: 125_000 },
  gbps: { symbol: 'Gbps', family: 'rate', standard: 'si', bytesFactor: 125_000_000 },
  'b/s': { symbol: 'B/s', family: 'rate', standard: 'base', bytesFactor: 1 },
  'kb/s': { symbol: 'KB/s', family: 'rate', standard: 'si', bytesFactor: 1000 },
  'mb/s': { symbol: 'MB/s', family: 'rate', standard: 'si', bytesFactor: 1000 ** 2 },
  'gb/s': { symbol: 'GB/s', family: 'rate', standard: 'si', bytesFactor: 1000 ** 3 },
  'kib/s': { symbol: 'KiB/s', family: 'rate', standard: 'iec', bytesFactor: 1024 },
  'mib/s': { symbol: 'MiB/s', family: 'rate', standard: 'iec', bytesFactor: 1024 ** 2 },
  'gib/s': { symbol: 'GiB/s', family: 'rate', standard: 'iec', bytesFactor: 1024 ** 3 }
})

const EXTENDED_DATA_TRIGGER_UNITS = new Set([
  'kib',
  'mib',
  'gib',
  'tib',
  'pib',
  'eib',
  'pb',
  'eb',
  'bps',
  'kbps',
  'mbps',
  'gbps',
  'b/s',
  'kb/s',
  'mb/s',
  'gb/s',
  'kib/s',
  'mib/s',
  'gib/s'
])

const DATA_CONVERSION_PATTERN =
  /^\s*([-+]?(?:\d+(?:\.\d+)?|\.\d+))\s*([a-z]+(?:\/s)?)\s+(?:to|in|as|->|=|转|换成)\s+([a-z]+(?:\/s)?)\s*$/i

interface ParsedDataConversion {
  amount: number
  from: DataUnitSpec
  to: DataUnitSpec
  result: number
  bytes: number
}

export function parseExtendedDataConversion(input: string): ParsedDataConversion | null {
  const match = DATA_CONVERSION_PATTERN.exec(input.trim())
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount)) return null

  const fromKey = match[2].toLowerCase()
  const toKey = match[3].toLowerCase()
  if (!EXTENDED_DATA_TRIGGER_UNITS.has(fromKey) && !EXTENDED_DATA_TRIGGER_UNITS.has(toKey)) {
    return null
  }

  const from = DATA_UNIT_SPECS[fromKey]
  const to = DATA_UNIT_SPECS[toKey]
  if (!from || !to || from.family !== to.family) return null

  const bytes = amount * from.bytesFactor
  const result = bytes / to.bytesFactor
  if (!Number.isFinite(result)) return null
  return { amount, from, to, result, bytes }
}

function formatNumberClean(value: number): string {
  if (!Number.isFinite(value)) return '0'
  if (Math.abs(value) >= 1) {
    return Number(value.toFixed(6)).toString()
  }
  return Number(value.toPrecision(6)).toString()
}

function formatBigIntBase(value: bigint, base: 2 | 8 | 10 | 16): string {
  const negative = value < 0n
  const magnitude = negative ? -value : value
  const prefix = base === 16 ? '0x' : base === 2 ? '0b' : base === 8 ? '0o' : ''
  const digits = base === 16 ? magnitude.toString(16).toUpperCase() : magnitude.toString(base)
  return `${negative ? '-' : ''}${prefix}${digits}`
}

export class DeveloperConversionAbility extends BasePreviewAbility {
  readonly id = 'preview.developer.conversion'
  override readonly label = 'Developer Bitwise & Data Conversion'
  readonly priority = 18
  override readonly safety: PreviewAbilitySafetyPolicy = {
    input: {
      maxLength: MAX_INPUT_LENGTH,
      syntax:
        'bitwise ops (0xff & 0x0f, 1 << 10, ~0xff, 12 xor 5) and IEC/SI data sizes/rates (1 GiB to MB, 100 Mbps to MB/s)',
      notes:
        'Deterministic recursive-descent BigInt parser and fixed-factor data converter; zero dynamic execution.'
    },
    dependencies: ['parser'],
    usesDynamicExecution: false,
    usesNetwork: false,
    usesCache: false
  }

  override canHandle(query: { text?: string }): boolean {
    const text = query.text?.trim() ?? ''
    if (!text || text.length > MAX_INPUT_LENGTH) return false
    return evaluateBitwiseExpression(text) !== null || parseExtendedDataConversion(text) !== null
  }

  override async execute(context: PreviewAbilityContext): Promise<PreviewAbilityResult | null> {
    const startedAt = Date.now()
    const text = this.getNormalizedQuery(context.query)
    if (!text || !this.isInputWithinLimit(context)) return null
    this.throwIfAborted(context.signal)

    const isZh = (context.locale ?? 'zh-CN').startsWith('zh')

    const bitwise = evaluateBitwiseExpression(text)
    if (bitwise) {
      const { value, hasHexInput } = bitwise
      const hex = formatBigIntBase(value, 16)
      const dec = value.toString(10)
      const bin = formatBigIntBase(value, 2)
      const oct = formatBigIntBase(value, 8)
      const unsigned32 = BigInt.asUintN(32, value)
      const magnitude = value < 0n ? -value : value
      const bitWidth = magnitude === 0n ? 1 : magnitude.toString(2).length

      const rows = [
        { label: isZh ? '位宽' : 'Bit Width', value: `${bitWidth} bit` },
        {
          label: isZh ? '无符号 32 位' : 'Uint32',
          value: `${unsigned32.toString(10)} (0x${unsigned32.toString(16).toUpperCase()})`
        }
      ]

      const payload: PreviewCardPayload = {
        abilityId: this.id,
        title: text,
        subtitle: isZh ? '位运算' : 'Bitwise Math',
        primaryLabel: hasHexInput ? 'HEX' : 'DEC',
        primaryValue: hasHexInput ? hex : dec,
        secondaryLabel: hasHexInput ? 'DEC' : 'HEX',
        secondaryValue: hasHexInput ? dec : hex,
        badges: ['safe-parser', 'BigInt'],
        chips: [
          { label: 'DEC', value: dec },
          { label: 'HEX', value: hex },
          { label: 'BIN', value: bin },
          { label: 'OCT', value: oct }
        ],
        sections: [
          {
            title: isZh ? '详情' : 'Details',
            rows
          }
        ]
      }

      return {
        abilityId: this.id,
        confidence: 0.88,
        payload,
        durationMs: Date.now() - startedAt
      }
    }

    const dataConv = parseExtendedDataConversion(text)
    if (!dataConv) return null

    const formattedResult = formatNumberClean(dataConv.result)
    const isRate = dataConv.from.family === 'rate'
    const unitSuffix = isRate ? '/s' : ''
    const chips = isRate
      ? [
          { label: 'MB/s (SI)', value: `${formatNumberClean(dataConv.bytes / 1e6)} MB/s` },
          { label: 'MiB/s (IEC)', value: `${formatNumberClean(dataConv.bytes / 1024 ** 2)} MiB/s` },
          { label: 'Mbps', value: `${formatNumberClean((dataConv.bytes * 8) / 1e6)} Mbps` }
        ]
      : [
          { label: 'Bytes', value: `${formatNumberClean(dataConv.bytes)} B` },
          { label: 'MB (SI 1000)', value: `${formatNumberClean(dataConv.bytes / 1e6)} MB` },
          {
            label: 'MiB (IEC 1024)',
            value: `${formatNumberClean(dataConv.bytes / 1024 ** 2)} MiB`
          },
          { label: 'GiB (IEC 1024)', value: `${formatNumberClean(dataConv.bytes / 1024 ** 3)} GiB` }
        ]

    const payload: PreviewCardPayload = {
      abilityId: this.id,
      title: `${dataConv.amount} ${dataConv.from.symbol} → ${dataConv.to.symbol}`,
      subtitle: isRate
        ? isZh
          ? '传输速率换算'
          : 'Transfer Rate'
        : isZh
          ? 'IEC / SI 存储换算'
          : 'IEC / SI Data Size',
      primaryLabel: `${dataConv.from.symbol} → ${dataConv.to.symbol}`,
      primaryValue: formattedResult,
      primaryUnit: dataConv.to.symbol,
      secondaryLabel: isRate ? `B${unitSuffix}` : 'Bytes',
      secondaryValue: `${formatNumberClean(dataConv.bytes)} B${unitSuffix}`,
      badges: [dataConv.from.standard.toUpperCase(), dataConv.to.standard.toUpperCase()],
      chips,
      sections: [
        {
          title: isZh ? '标准说明' : 'Standards',
          rows: [
            {
              label: isZh ? '来源标准' : 'Source Base',
              value:
                dataConv.from.standard === 'iec'
                  ? 'IEC binary (1024)'
                  : dataConv.from.standard === 'si'
                    ? 'SI decimal (1000)'
                    : 'Base byte/bit'
            },
            {
              label: isZh ? '目标标准' : 'Target Base',
              value:
                dataConv.to.standard === 'iec'
                  ? 'IEC binary (1024)'
                  : dataConv.to.standard === 'si'
                    ? 'SI decimal (1000)'
                    : 'Base byte/bit'
            }
          ]
        }
      ]
    }

    return {
      abilityId: this.id,
      confidence: 0.86,
      payload,
      durationMs: Date.now() - startedAt
    }
  }
}
