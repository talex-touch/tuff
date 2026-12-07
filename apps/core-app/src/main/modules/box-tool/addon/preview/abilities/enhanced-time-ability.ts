import type {
  PreviewAbilityResult,
  PreviewAbilitySafetyPolicy,
  PreviewCardPayload
} from '@talex-touch/utils'
import type { PreviewAbilityContext } from '../preview-ability'
import { BasePreviewAbility } from '../preview-ability'

const MAX_INPUT_LENGTH = 160

const TIMEZONE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  utc: 'UTC',
  gmt: 'UTC',
  z: 'UTC',
  beijing: 'Asia/Shanghai',
  shanghai: 'Asia/Shanghai',
  china: 'Asia/Shanghai',
  cst_cn: 'Asia/Shanghai',
  bjt: 'Asia/Shanghai',
  北京: 'Asia/Shanghai',
  上海: 'Asia/Shanghai',
  中国: 'Asia/Shanghai',
  hongkong: 'Asia/Hong_Kong',
  'hong kong': 'Asia/Hong_Kong',
  hk: 'Asia/Hong_Kong',
  hkt: 'Asia/Hong_Kong',
  香港: 'Asia/Hong_Kong',
  taipei: 'Asia/Taipei',
  台北: 'Asia/Taipei',
  tokyo: 'Asia/Tokyo',
  japan: 'Asia/Tokyo',
  jst: 'Asia/Tokyo',
  东京: 'Asia/Tokyo',
  日本: 'Asia/Tokyo',
  seoul: 'Asia/Seoul',
  korea: 'Asia/Seoul',
  kst: 'Asia/Seoul',
  首尔: 'Asia/Seoul',
  singapore: 'Asia/Singapore',
  sgt: 'Asia/Singapore',
  新加坡: 'Asia/Singapore',
  london: 'Europe/London',
  uk: 'Europe/London',
  bst: 'Europe/London',
  伦敦: 'Europe/London',
  paris: 'Europe/Paris',
  cet: 'Europe/Paris',
  cest: 'Europe/Paris',
  巴黎: 'Europe/Paris',
  berlin: 'Europe/Berlin',
  柏林: 'Europe/Berlin',
  newyork: 'America/New_York',
  'new york': 'America/New_York',
  nyc: 'America/New_York',
  est: 'America/New_York',
  edt: 'America/New_York',
  纽约: 'America/New_York',
  chicago: 'America/Chicago',
  cst: 'America/Chicago',
  cdt: 'America/Chicago',
  denver: 'America/Denver',
  mst: 'America/Denver',
  mdt: 'America/Denver',
  sf: 'America/Los_Angeles',
  la: 'America/Los_Angeles',
  'los angeles': 'America/Los_Angeles',
  'san francisco': 'America/Los_Angeles',
  pst: 'America/Los_Angeles',
  pdt: 'America/Los_Angeles',
  洛杉矶: 'America/Los_Angeles',
  旧金山: 'America/Los_Angeles',
  sydney: 'Australia/Sydney',
  aest: 'Australia/Sydney',
  悉尼: 'Australia/Sydney',
  dubai: 'Asia/Dubai',
  迪拜: 'Asia/Dubai',
  kolkata: 'Asia/Kolkata',
  ist: 'Asia/Kolkata',
  india: 'Asia/Kolkata'
})

const FIXED_TZ_OFFSET_MINUTES: Readonly<Record<string, number>> = Object.freeze({
  utc: 0,
  gmt: 0,
  z: 0,
  bjt: 480,
  hkt: 480,
  sgt: 480,
  jst: 540,
  kst: 540,
  cet: 60,
  cest: 120,
  bst: 60,
  est: -300,
  edt: -240,
  cst: -360,
  cdt: -300,
  mst: -420,
  mdt: -360,
  pst: -480,
  pdt: -420,
  ist: 330,
  aest: 600
})

export function resolveTimezoneId(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  const compact = lower.replace(/\s+/g, '')
  if (Object.hasOwn(TIMEZONE_ALIASES, lower)) return TIMEZONE_ALIASES[lower]
  if (Object.hasOwn(TIMEZONE_ALIASES, compact)) return TIMEZONE_ALIASES[compact]

  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions()
      .timeZone
    return resolved || trimmed
  } catch {
    return null
  }
}

function getTimezoneOffsetMinutesAt(date: Date, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  })
  const parts = formatter.formatToParts(date)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second')
  )
  return Math.round((asUtc - date.getTime()) / 60_000)
}

function formatOffsetLabel(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const hours = String(Math.floor(abs / 60)).padStart(2, '0')
  const minutes = String(abs % 60).padStart(2, '0')
  return `UTC${sign}${hours}:${minutes}`
}

function formatDateInTimezone(date: Date, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).format(date)
}

function getIsoWeekNumber(date: Date): number {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const dayNum = copy.getUTCDay() || 7
  copy.setUTCDate(copy.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(copy.getUTCFullYear(), 0, 1))
  return Math.ceil(((copy.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
}

function parseIsoCalendarDate(
  raw: string,
  now: Date
): { year: number; month: number; day: number } | null {
  const lower = raw.trim().toLowerCase()
  if (lower === 'today' || lower === '今天') {
    return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() }
  }
  if (lower === 'tomorrow' || lower === '明天') {
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    return { year: next.getFullYear(), month: next.getMonth() + 1, day: next.getDate() }
  }
  if (lower === 'yesterday' || lower === '昨天') {
    const prev = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
    return { year: prev.getFullYear(), month: prev.getMonth() + 1, day: prev.getDate() }
  }

  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function countBusinessDays(startUtcMs: number, endUtcMs: number): number {
  const step = startUtcMs <= endUtcMs ? 1 : -1
  const current = new Date(startUtcMs)
  const target = new Date(endUtcMs)
  let count = 0
  let safety = 0
  while (
    (step > 0 ? current.getTime() < target.getTime() : current.getTime() > target.getTime()) &&
    safety < 100_000
  ) {
    current.setUTCDate(current.getUTCDate() + step)
    const day = current.getUTCDay()
    if (day !== 0 && day !== 6) {
      count += 1
    }
    safety += 1
  }
  return count
}

interface CalendarOffset {
  years: number
  months: number
  weeks: number
  days: number
  hours: number
  minutes: number
}

function parseCalendarOffset(raw: string): CalendarOffset | null {
  const source = raw.trim().toLowerCase()
  if (!source) return null
  const regex =
    /(\d+)\s*(years?|yrs?|y|年|months?|mos?|mo|个月|月|weeks?|wks?|w|周|星期|days?|d|天|日|hours?|hrs?|h|小时|minutes?|mins?|m|分钟)/gi
  const offset: CalendarOffset = { years: 0, months: 0, weeks: 0, days: 0, hours: 0, minutes: 0 }
  let matched = false
  let lastIndex = 0
  const leftover: string[] = []

  for (let m = regex.exec(source); m !== null; m = regex.exec(source)) {
    leftover.push(source.slice(lastIndex, m.index))
    lastIndex = regex.lastIndex
    const amount = Number.parseInt(m[1], 10)
    const unit = m[2].toLowerCase()
    if (!Number.isSafeInteger(amount) || amount > 10_000) return null
    if (unit.startsWith('y') || unit === '年') offset.years += amount
    else if (unit.startsWith('mo') || unit.includes('月')) offset.months += amount
    else if (unit.startsWith('w') || unit === '周' || unit === '星期') offset.weeks += amount
    else if (unit.startsWith('d') || unit === '天' || unit === '日') offset.days += amount
    else if (unit.startsWith('h') || unit === '小时') offset.hours += amount
    else if (unit.startsWith('m') || unit === '分钟') offset.minutes += amount
    matched = true
  }
  leftover.push(source.slice(lastIndex))
  if (!matched || leftover.join('').replace(/[,+\s]+/g, '').length > 0) return null
  return offset
}

const TIME_IN_ZONE_PATTERN =
  /^(?:now|time|current\s+time|现在|当前时间|时间)\s+(?:in|at|@)\s+(.+)$/i
const TIME_CONVERSION_PATTERN =
  /^(?:(\d{4}-\d{2}-\d{2})\s+)?(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*(am|pm)?\s+([a-zA-Z/_+\-\u4E00-\u9FA5 ]+?)\s+(?:to|in|->|转|换成)\s+([a-zA-Z/_+\-\u4E00-\u9FA5 ]+)$/i
const DATE_ARITHMETIC_PATTERN =
  /^(today|tomorrow|yesterday|今天|明天|昨天|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\s*([+-])\s*(.+)$/i
const DAYS_UNTIL_PATTERN = /^(days|weeks|business\s+days|weekdays)\s+(?:until|to|since)\s+(.+)$/i
const DAYS_BETWEEN_PATTERN =
  /^(days|weeks|business\s+days|weekdays)\s+between\s+(.+?)\s+(?:and|to|-)\s+(.+)$/i
const WEEK_INFO_PATTERN = /^(?:weekday|day\s+of\s+week|week(?:\s+number)?)\s+(?:of|for)\s+(.+)$/i
const UNIX_PATTERN = /^(?:unix|epoch|timestamp)(?:\s*[:：]\s*|\s+)(now|\d{9,13})$/i

export class EnhancedTimeAbility extends BasePreviewAbility {
  readonly id = 'preview.time.enhanced'
  override readonly label = 'Date Arithmetic & Timezone'
  readonly priority = 28
  override readonly safety: PreviewAbilitySafetyPolicy = {
    input: {
      maxLength: MAX_INPUT_LENGTH,
      syntax:
        'timezone conversions (14:30 UTC to Tokyo, now in London), date arithmetic (2026-12-07 + 90 days), business days between dates, unix timestamps',
      notes:
        'Pure Intl.DateTimeFormat and deterministic calendar arithmetic; zero network or dynamic execution.'
    },
    dependencies: ['parser'],
    usesDynamicExecution: false,
    usesNetwork: false,
    usesCache: false
  }

  constructor(private readonly nowProvider: () => Date = () => new Date()) {
    super()
  }

  override canHandle(query: { text?: string }): boolean {
    const text = query.text?.trim() ?? ''
    if (!text || text.length > MAX_INPUT_LENGTH) return false
    return this.matchKind(text) !== null
  }

  override async execute(context: PreviewAbilityContext): Promise<PreviewAbilityResult | null> {
    const startedAt = Date.now()
    const text = this.getNormalizedQuery(context.query)
    if (!text || !this.isInputWithinLimit(context)) return null
    this.throwIfAborted(context.signal)

    const locale = context.locale ?? 'zh-CN'
    const isZh = locale.startsWith('zh')
    const now = this.nowProvider()

    const payload =
      this.tryTimeInZone(text, now, locale, isZh) ??
      this.tryTimezoneConversion(text, now, locale, isZh) ??
      this.tryDateArithmetic(text, now, locale, isZh) ??
      this.tryDaysUntil(text, now, isZh) ??
      this.tryDaysBetween(text, now, isZh) ??
      this.tryWeekInfo(text, now, locale, isZh) ??
      this.tryUnixTimestamp(text, now, locale, isZh)

    if (!payload) return null
    return {
      abilityId: this.id,
      confidence: 0.88,
      payload,
      durationMs: Date.now() - startedAt
    }
  }

  private matchKind(text: string): string | null {
    const now = this.nowProvider()
    if (this.tryTimeInZone(text, now, 'en-US', false)) return 'time-in-zone'
    if (this.tryTimezoneConversion(text, now, 'en-US', false)) return 'tz-convert'
    if (this.tryDateArithmetic(text, now, 'en-US', false)) return 'date-arith'
    if (this.tryDaysUntil(text, now, false)) return 'days-until'
    if (this.tryDaysBetween(text, now, false)) return 'days-between'
    if (this.tryWeekInfo(text, now, 'en-US', false)) return 'week-info'
    if (this.tryUnixTimestamp(text, now, 'en-US', false)) return 'unix'
    return null
  }

  private tryTimeInZone(
    text: string,
    now: Date,
    locale: string,
    isZh: boolean
  ): PreviewCardPayload | null {
    const match = TIME_IN_ZONE_PATTERN.exec(text)
    if (!match) return null
    const tz = resolveTimezoneId(match[1])
    if (!tz) return null

    const formatted = formatDateInTimezone(now, tz, locale)
    const offsetMinutes = getTimezoneOffsetMinutesAt(now, tz)
    const offsetLabel = formatOffsetLabel(offsetMinutes)
    const weekday = new Intl.DateTimeFormat(locale, { timeZone: tz, weekday: 'long' }).format(now)

    return {
      abilityId: this.id,
      title: text,
      subtitle: isZh ? '时区当前时间' : 'World Clock',
      primaryLabel: tz,
      primaryValue: formatted,
      secondaryLabel: offsetLabel,
      secondaryValue: weekday,
      badges: [tz, offsetLabel],
      chips: [
        { label: 'UTC', value: formatDateInTimezone(now, 'UTC', locale) },
        { label: 'ISO', value: now.toISOString() }
      ]
    }
  }

  private tryTimezoneConversion(
    text: string,
    now: Date,
    locale: string,
    isZh: boolean
  ): PreviewCardPayload | null {
    const match = TIME_CONVERSION_PATTERN.exec(text)
    if (!match) return null
    const [, datePart, hourRaw, minuteRaw, secondRaw, meridiem, fromTzRaw, toTzRaw] = match

    const fromTz = resolveTimezoneId(fromTzRaw)
    const toTz = resolveTimezoneId(toTzRaw)
    if (!fromTz || !toTz) return null

    let hours = Number.parseInt(hourRaw, 10)
    const minutes = minuteRaw ? Number.parseInt(minuteRaw, 10) : 0
    const seconds = secondRaw ? Number.parseInt(secondRaw, 10) : 0
    if (minutes > 59 || seconds > 59) return null

    if (meridiem) {
      if (hours < 1 || hours > 12) return null
      const lowerM = meridiem.toLowerCase()
      if (lowerM === 'pm' && hours < 12) hours += 12
      if (lowerM === 'am' && hours === 12) hours = 0
    } else if (hours > 23) {
      return null
    }

    const baseDate = datePart
      ? parseIsoCalendarDate(datePart, now)
      : { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() }
    if (!baseDate) return null

    const approxUtc = new Date(
      Date.UTC(baseDate.year, baseDate.month - 1, baseDate.day, hours, minutes, seconds)
    )
    const fromKey = fromTzRaw.trim().toLowerCase()
    const fromOffsetMinutes = Object.hasOwn(FIXED_TZ_OFFSET_MINUTES, fromKey)
      ? FIXED_TZ_OFFSET_MINUTES[fromKey]
      : getTimezoneOffsetMinutesAt(approxUtc, fromTz)

    const instant = new Date(approxUtc.getTime() - fromOffsetMinutes * 60_000)
    const targetOffsetMinutes = getTimezoneOffsetMinutesAt(instant, toTz)
    const diffHours = (targetOffsetMinutes - fromOffsetMinutes) / 60
    const diffLabel = `${diffHours >= 0 ? '+' : ''}${Number(diffHours.toFixed(2))}h`
    const targetFormatted = formatDateInTimezone(instant, toTz, locale)
    const sourceFormatted = formatDateInTimezone(instant, fromTz, locale)

    return {
      abilityId: this.id,
      title: `${sourceFormatted} (${fromTz}) → ${toTz}`,
      subtitle: isZh ? '时区换算' : 'Timezone Conversion',
      primaryLabel: toTz,
      primaryValue: targetFormatted,
      secondaryLabel: isZh ? '时差' : 'Offset Diff',
      secondaryValue: `${diffLabel} (${formatOffsetLabel(targetOffsetMinutes)})`,
      badges: [fromTz, toTz],
      chips: [
        { label: fromTz, value: sourceFormatted },
        { label: toTz, value: targetFormatted },
        { label: 'UTC', value: formatDateInTimezone(instant, 'UTC', locale) }
      ]
    }
  }

  private tryDateArithmetic(
    text: string,
    now: Date,
    locale: string,
    isZh: boolean
  ): PreviewCardPayload | null {
    const match = DATE_ARITHMETIC_PATTERN.exec(text)
    if (!match) return null
    const [, baseRaw, operator, offsetRaw] = match
    const base = parseIsoCalendarDate(baseRaw, now)
    if (!base) return null
    const offset = parseCalendarOffset(offsetRaw)
    if (!offset) return null

    const sign = operator === '-' ? -1 : 1
    const resultDate = new Date(
      Date.UTC(
        base.year + sign * offset.years,
        base.month - 1 + sign * offset.months,
        base.day + sign * (offset.weeks * 7 + offset.days),
        sign * offset.hours,
        sign * offset.minutes
      )
    )
    if (Number.isNaN(resultDate.getTime())) return null

    const hasTimeOffset = offset.hours !== 0 || offset.minutes !== 0
    const ymd = formatYmd(
      resultDate.getUTCFullYear(),
      resultDate.getUTCMonth() + 1,
      resultDate.getUTCDate()
    )
    const primaryValue = hasTimeOffset
      ? `${ymd} ${String(resultDate.getUTCHours()).padStart(2, '0')}:${String(resultDate.getUTCMinutes()).padStart(2, '0')}`
      : ymd
    const weekday = new Intl.DateTimeFormat(locale, {
      timeZone: 'UTC',
      weekday: 'long'
    }).format(resultDate)
    const weekNumber = getIsoWeekNumber(resultDate)

    return {
      abilityId: this.id,
      title: text,
      subtitle: isZh ? '日期加减' : 'Date Arithmetic',
      primaryLabel: isZh ? '目标日期' : 'Target Date',
      primaryValue,
      secondaryLabel: isZh ? '星期 / 周数' : 'Weekday / ISO Week',
      secondaryValue: `${weekday} · W${String(weekNumber).padStart(2, '0')}`,
      badges: [`W${String(weekNumber).padStart(2, '0')}`],
      chips: [
        { label: 'ISO', value: resultDate.toISOString() },
        { label: isZh ? '星期' : 'Weekday', value: weekday }
      ]
    }
  }

  private tryDaysUntil(text: string, now: Date, isZh: boolean): PreviewCardPayload | null {
    const match = DAYS_UNTIL_PATTERN.exec(text)
    if (!match) return null
    const unitKind = match[1].toLowerCase()
    const target = parseIsoCalendarDate(match[2], now)
    if (!target) return null

    const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
    const targetUtc = Date.UTC(target.year, target.month - 1, target.day)
    const diffDays = Math.round((targetUtc - todayUtc) / 86_400_000)
    const businessDays = countBusinessDays(todayUtc, targetUtc)

    const isBusiness = unitKind.includes('business') || unitKind.includes('weekday')
    const isWeeks = unitKind.startsWith('week') && !isBusiness
    const primaryValue = isBusiness
      ? `${businessDays}`
      : isWeeks
        ? `${Number((Math.abs(diffDays) / 7).toFixed(2))}`
        : `${Math.abs(diffDays)}`
    const primaryUnit = isBusiness
      ? isZh
        ? '工作日'
        : 'business days'
      : isWeeks
        ? isZh
          ? '周'
          : 'weeks'
        : isZh
          ? '天'
          : 'days'

    return {
      abilityId: this.id,
      title: text,
      subtitle: isZh ? '日期间隔' : 'Date Interval',
      primaryLabel: diffDays >= 0 ? (isZh ? '距离目标' : 'Until') : isZh ? '已过去' : 'Since',
      primaryValue,
      primaryUnit,
      secondaryLabel: isZh ? '工作日' : 'Business Days',
      secondaryValue: `${businessDays} ${isZh ? '天' : 'days'}`,
      chips: [
        { label: isZh ? '总天数' : 'Total Days', value: `${Math.abs(diffDays)}` },
        { label: isZh ? '周数' : 'Weeks', value: `${(Math.abs(diffDays) / 7).toFixed(2)}` },
        { label: isZh ? '工作日' : 'Business Days', value: `${businessDays}` }
      ]
    }
  }

  private tryDaysBetween(text: string, now: Date, isZh: boolean): PreviewCardPayload | null {
    const match = DAYS_BETWEEN_PATTERN.exec(text)
    if (!match) return null
    const unitKind = match[1].toLowerCase()
    const start = parseIsoCalendarDate(match[2], now)
    const end = parseIsoCalendarDate(match[3], now)
    if (!start || !end) return null

    const startUtc = Date.UTC(start.year, start.month - 1, start.day)
    const endUtc = Date.UTC(end.year, end.month - 1, end.day)
    const totalDays = Math.abs(Math.round((endUtc - startUtc) / 86_400_000))
    const businessDays = countBusinessDays(startUtc, endUtc)
    const isBusiness = unitKind.includes('business') || unitKind.includes('weekday')
    const isWeeks = unitKind.startsWith('week') && !isBusiness

    return {
      abilityId: this.id,
      title: `${formatYmd(start.year, start.month, start.day)} → ${formatYmd(end.year, end.month, end.day)}`,
      subtitle: isZh ? '日期差计算' : 'Date Span',
      primaryLabel: isBusiness
        ? isZh
          ? '工作日'
          : 'Business Days'
        : isWeeks
          ? isZh
            ? '周数'
            : 'Weeks'
          : isZh
            ? '相隔天数'
            : 'Total Days',
      primaryValue: isBusiness
        ? `${businessDays}`
        : isWeeks
          ? `${Number((totalDays / 7).toFixed(2))}`
          : `${totalDays}`,
      primaryUnit: isBusiness
        ? isZh
          ? '工作日'
          : 'business days'
        : isWeeks
          ? isZh
            ? '周'
            : 'weeks'
          : isZh
            ? '天'
            : 'days',
      secondaryLabel: isZh ? '日历天数' : 'Calendar Days',
      secondaryValue: `${totalDays} ${isZh ? '天' : 'days'} (${businessDays} ${isZh ? '工作日' : 'business'})`,
      chips: [
        { label: isZh ? '总天数' : 'Days', value: `${totalDays}` },
        { label: isZh ? '工作日' : 'Business Days', value: `${businessDays}` },
        { label: isZh ? '周数' : 'Weeks', value: `${(totalDays / 7).toFixed(2)}` }
      ]
    }
  }

  private tryWeekInfo(
    text: string,
    now: Date,
    locale: string,
    isZh: boolean
  ): PreviewCardPayload | null {
    const match = WEEK_INFO_PATTERN.exec(text)
    if (!match) return null
    const date = parseIsoCalendarDate(match[1], now)
    if (!date) return null

    const utcDate = new Date(Date.UTC(date.year, date.month - 1, date.day))
    const weekday = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'long' }).format(
      utcDate
    )
    const weekNumber = getIsoWeekNumber(utcDate)
    const askWeekNumber = /^week(?:\s+number)?/i.test(text) && !/^weekday/i.test(text)

    return {
      abilityId: this.id,
      title: formatYmd(date.year, date.month, date.day),
      subtitle: isZh ? '日历查询' : 'Calendar Lookup',
      primaryLabel: askWeekNumber ? 'ISO Week' : isZh ? '星期' : 'Weekday',
      primaryValue: askWeekNumber ? `W${String(weekNumber).padStart(2, '0')}` : weekday,
      secondaryLabel: askWeekNumber ? (isZh ? '星期' : 'Weekday') : 'ISO Week',
      secondaryValue: askWeekNumber ? weekday : `W${String(weekNumber).padStart(2, '0')}`,
      chips: [
        { label: isZh ? '日期' : 'Date', value: formatYmd(date.year, date.month, date.day) },
        { label: 'ISO Week', value: `W${String(weekNumber).padStart(2, '0')}` }
      ]
    }
  }

  private tryUnixTimestamp(
    text: string,
    now: Date,
    locale: string,
    isZh: boolean
  ): PreviewCardPayload | null {
    const match = UNIX_PATTERN.exec(text)
    if (!match) return null

    const arg = match[1].toLowerCase()
    const isNow = arg === 'now'
    const rawNum = isNow ? now.getTime() : Number.parseInt(arg, 10)
    if (!Number.isFinite(rawNum)) return null

    const isMillis = isNow || arg.length >= 12
    const date = new Date(isMillis ? rawNum : rawNum * 1000)
    if (Number.isNaN(date.getTime())) return null

    const unixSec = Math.floor(date.getTime() / 1000)
    const unixMs = date.getTime()
    const utcFormatted = formatDateInTimezone(date, 'UTC', locale)

    return {
      abilityId: this.id,
      title: text,
      subtitle: isZh ? 'Unix 时间戳' : 'Unix Timestamp',
      primaryLabel: isNow ? (isZh ? '当前秒级时间戳' : 'Unix Seconds') : 'ISO 8601',
      primaryValue: isNow ? String(unixSec) : date.toISOString(),
      secondaryLabel: isNow ? 'ISO 8601' : 'UTC',
      secondaryValue: isNow ? date.toISOString() : utcFormatted,
      chips: [
        { label: 'Seconds', value: String(unixSec) },
        { label: 'Milliseconds', value: String(unixMs) },
        { label: 'UTC', value: utcFormatted }
      ]
    }
  }
}
