import type { OnBeforeRequestListenerDetails, Session } from 'electron'
import {
  MAX_BROWSER_ADBLOCK_CUSTOM_RULES,
  MAX_BROWSER_ADBLOCK_RULE_LENGTH,
  normalizeBrowserAdblockCustomRules,
  normalizeBrowserHost,
  normalizeBrowserHostList
} from '@talex-touch/utils/common/storage/entity/app-settings'
import { isAllowedGuestNavigationUrl } from './policy'

export type AdblockResourceType =
  | 'document'
  | 'subdocument'
  | 'stylesheet'
  | 'script'
  | 'image'
  | 'font'
  | 'object'
  | 'xmlhttprequest'
  | 'ping'
  | 'media'
  | 'websocket'
  | 'other'

export interface AdblockRequestDetails {
  url: string
  resourceType?: string
  webContentsId?: number
  referrer?: string
  /** Optional explicit first-party document URL (used when testing or overriding guest lookup). */
  documentUrl?: string
}

export interface BrowserAdblockSnapshot {
  enabled: boolean
  disabledHosts: string[]
  customRules: string[]
  ruleCount: number
  blockedByTab: Record<string, number>
  totalBlocked: number
}

export interface BrowserAdblockServiceOptions {
  enabled?: boolean
  disabledHosts?: string[]
  customRules?: string[]
  builtInRules?: readonly string[]
  featureEnabled?: boolean
  onCountsChanged?: () => void
}

export interface AttachAdblockSessionOptions {
  /**
   * When true (default), navigation requests (`mainFrame` / `subFrame`) are first
   * checked against `isAllowedGuestNavigationUrl` so attaching adblock never weakens
   * or overwrites the browser session's navigation security policy.
   */
  preserveNavigationPolicy?: boolean
}

interface CompiledAdblockRule {
  raw: string
  isException: boolean
  /** Exact anchor domain for `||domain...` rules with a concrete domain prefix. */
  anchorDomain: string | null
  /** Whether the pattern starts with `||` (used for generic `||` patterns with wildcards in host). */
  domainAnchored: boolean
  startAnchor: boolean
  endAnchor: boolean
  /** `*`-delimited pattern segments (lowercased unless `matchCase` is true). */
  segments: string[]
  matchCase: boolean
  allowedTypes: Set<AdblockResourceType> | null
  excludedTypes: Set<AdblockResourceType> | null
  /** `true` = third-party only, `false` = first-party only, `null` = both. */
  thirdParty: boolean | null
  includeDomains: string[] | null
  excludeDomains: string[] | null
}

interface CompiledRuleSet {
  blockByDomain: Map<string, CompiledAdblockRule[]>
  blockGeneric: CompiledAdblockRule[]
  allowByDomain: Map<string, CompiledAdblockRule[]>
  allowGeneric: CompiledAdblockRule[]
  ruleCount: number
}

interface TrackedAdblockGuest {
  tabId: string
  url: string
  host: string | null
}

/**
 * Curated, zero-network-on-startup EasyList-compatible ad & tracker rules.
 *
 * Multi-purpose domains are scoped with `$third-party` so visiting those
 * products directly in a tab remains unaffected.
 */
export const BUILT_IN_ADBLOCK_RULES: readonly string[] = Object.freeze([
  // Google Ads / DoubleClick / Analytics
  '||doubleclick.net^',
  '||googlesyndication.com^',
  '||googleadservices.com^',
  '||adservice.google.com^',
  '||google-analytics.com^',
  '||analytics.google.com^',
  '||googletagmanager.com^$third-party',
  '||pagead2.googlesyndication.com^',
  '||tpc.googlesyndication.com^',
  '/pagead/js/adsbygoogle.js',
  '/doubleclick/dartiframe',

  // Social & Platform Trackers
  '||connect.facebook.net/en_US/fbevents.js',
  '||connect.facebook.net/signals/',
  '||pixel.facebook.com^',
  '||tr.snapchat.com^',
  '||analytics.tiktok.com^',
  '||ads-api.twitter.com^',
  '||static.ads-twitter.com^',
  '||analytics.twitter.com^',
  '||px.ads.linkedin.com^',
  '||ct.pinterest.com^',
  '||events.reddit.com^',
  '||bat.bing.com^',

  // Programmatic Ad Networks & SSPs
  '||adnxs.com^',
  '||adsrvr.org^',
  '||amazon-adsystem.com^',
  '||criteo.com^$third-party',
  '||criteo.net^$third-party',
  '||taboola.com^$third-party',
  '||outbrain.com^$third-party',
  '||pubmatic.com^$third-party',
  '||rubiconproject.com^$third-party',
  '||openx.net^$third-party',
  '||casalemedia.com^$third-party',
  '||media.net^$third-party',
  '||bidswitch.net^',
  '||sharethrough.com^$third-party',
  '||indexww.com^$third-party',
  '||3lift.com^$third-party',
  '||smartadserver.com^$third-party',
  '||yieldmo.com^$third-party',
  '||moatads.com^',
  '||adsafeprotected.com^',
  '||doubleverify.com^$third-party',
  '||serving-sys.com^',
  '||adform.net^$third-party',
  '||zedo.com^',
  '||revcontent.com^$third-party',
  '||mgid.com^$third-party',
  '||popads.net^',
  '||popcash.net^',
  '||propellerads.com^',
  '||exoclick.com^',
  '||juicyads.com^',
  '||trafficjunky.net^',
  '||adsterra.com^',

  // Regional / APAC Ad & Tracker Networks
  '||pos.baidu.com^',
  '||cpro.baidu.com^',
  '||hm.baidu.com^',
  '||eclick.baidu.com^',
  '||cbjs.baidu.com^',
  '||tanx.com^$third-party',
  '||mmstat.com^$third-party',
  '||cnzz.com^$third-party',
  '||umeng.com^$third-party',
  '||gdt.qq.com^',
  '||l.qq.com^$third-party',
  '||beacon.qq.com^$third-party',
  '||trace.qq.com^$third-party',
  '||ad.163.com^',
  '||nex.163.com^',
  '||pangolin-sdk-toutiao.com^',
  '||ad.toutiao.com^',
  '||log.mmstat.com^',
  '||gm.mmstat.com^',
  '||mc.yandex.ru^',
  '||an.yandex.ru^',

  // Telemetry, Session Replay & Audience Brokers
  '||hotjar.com^$third-party',
  '||static.hotjar.com^',
  '||fullstory.com^$third-party',
  '||edge.fullstory.com^',
  '||mixpanel.com^$third-party',
  '||api-js.mixpanel.com^',
  '||cdn.mxpnl.com^',
  '||segment.io^$third-party',
  '||cdn.segment.com^$third-party',
  '||api.segment.io^',
  '||amplitude.com^$third-party',
  '||api.amplitude.com^',
  '||api2.amplitude.com^',
  '||heapanalytics.com^$third-party',
  '||clarity.ms^$third-party',
  '||scorecardresearch.com^',
  '||quantserve.com^',
  '||bam.nr-data.net^',
  '||js-agent.newrelic.com^',
  '||ingest.sentry.io^$third-party',
  '||chartbeat.com^$third-party',
  '||static.chartbeat.com^',
  '||kissmetrics.com^$third-party',
  '||crazyegg.com^$third-party',
  '||mouseflow.com^$third-party',
  '||luckyorange.com^$third-party',
  '||logx.optimizely.com^',
  '||omtrdc.net^$third-party',
  '||demdex.net^',
  '||everesttech.net^',
  '||krxd.net^',
  '||bluekai.com^',
  '||rlcdn.com^',
  '||tapad.com^',
  '||liadm.com^',
  '||crwdcntrl.net^',
  '||exelator.com^',
  '||mathtag.com^',
  '||rfihub.com^',
  '||pippio.com^',
  '||eyeota.net^'
])

/**
 * Curated offline two-label ccTLD public-suffix heuristic for zero-dependency,
 * linear-time `$third-party` / `$first-party` classification.
 * Note: This covers common multi-label ccTLDs (including `co.il`, `co.uk`, `com.cn`, etc.)
 * rather than embedding the full Mozilla Public Suffix List (PSL).
 */
const TWO_LABEL_PUBLIC_SUFFIXES = new Set([
  'ac.il',
  'ac.jp',
  'ac.kr',
  'ac.uk',
  'co.id',
  'co.il',
  'co.in',
  'co.jp',
  'co.ke',
  'co.kr',
  'co.nz',
  'co.th',
  'co.tz',
  'co.uk',
  'co.za',
  'com.ar',
  'com.au',
  'com.br',
  'com.cn',
  'com.co',
  'com.eg',
  'com.es',
  'com.hk',
  'com.mx',
  'com.my',
  'com.ng',
  'com.pe',
  'com.ph',
  'com.pk',
  'com.pl',
  'com.sa',
  'com.sg',
  'com.tr',
  'com.tw',
  'com.ua',
  'com.ve',
  'com.vn',
  'edu.au',
  'edu.br',
  'edu.cn',
  'edu.hk',
  'edu.tw',
  'go.jp',
  'go.kr',
  'gov.au',
  'gov.br',
  'gov.cn',
  'gov.hk',
  'gov.il',
  'gov.in',
  'gov.sg',
  'gov.tw',
  'gov.uk',
  'ltd.uk',
  'me.uk',
  'ne.jp',
  'net.au',
  'net.br',
  'net.cn',
  'net.hk',
  'net.il',
  'net.nz',
  'net.tw',
  'net.uk',
  'or.jp',
  'or.kr',
  'org.au',
  'org.br',
  'org.cn',
  'org.hk',
  'org.il',
  'org.in',
  'org.nz',
  'org.sg',
  'org.tw',
  'org.uk',
  'org.za',
  'plc.uk',
  'sch.uk'
])

const RESOURCE_TYPE_MAP: Record<string, AdblockResourceType> = {
  mainframe: 'document',
  document: 'document',
  subframe: 'subdocument',
  subdocument: 'subdocument',
  frame: 'subdocument',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  script: 'script',
  image: 'image',
  font: 'font',
  object: 'object',
  'object-subrequest': 'object',
  xhr: 'xmlhttprequest',
  xmlhttprequest: 'xmlhttprequest',
  fetch: 'xmlhttprequest',
  ping: 'ping',
  beacon: 'ping',
  media: 'media',
  websocket: 'websocket',
  cspreport: 'other',
  other: 'other'
}

const COSMETIC_MARKERS = ['##', '#@#', '#?#', '#$#', '#%#']

function isSeparatorCode(code: number): boolean {
  // EasyList separator `^` matches anything except a-z, A-Z, 0-9, `_`, `-`, `.`, `%`.
  if (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 45 || // -
    code === 46 || // .
    code === 37 // %
  ) {
    return false
  }
  return true
}

function isIpv4OrIpv6(host: string): boolean {
  if (host.startsWith('[') && host.endsWith(']')) return true
  if (host.includes(':')) return true
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
}

export function getRegistrableDomain(host: string): string {
  const normalized = host.toLowerCase().replace(/\.+$/, '')
  if (!normalized || isIpv4OrIpv6(normalized)) return normalized
  const parts = normalized.split('.')
  if (parts.length <= 2) return normalized
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`
  if (TWO_LABEL_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`
  }
  return lastTwo
}

export function isHostMatchedByList(
  host: string | null | undefined,
  list: Iterable<string>
): boolean {
  if (!host) return false
  const normalized = host.toLowerCase().replace(/\.+$/, '')
  if (!normalized) return false
  for (const entry of list) {
    if (normalized === entry || normalized.endsWith(`.${entry}`)) return true
  }
  return false
}

function isDomainOrSubdomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

export function normalizeResourceType(resourceType: string | undefined): AdblockResourceType {
  if (!resourceType) return 'other'
  return RESOURCE_TYPE_MAP[resourceType.toLowerCase()] ?? 'other'
}

function extractUrlParts(
  rawUrl: string
): { host: string; hostEnd: number; lowerUrl: string } | null {
  try {
    const parsed = new URL(rawUrl)
    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'ws:' &&
      parsed.protocol !== 'wss:'
    ) {
      return null
    }
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
    if (!host) return null

    const lowerUrl = rawUrl.toLowerCase()
    const schemeEnd = lowerUrl.indexOf('://')
    if (schemeEnd < 0) return null

    const authorityStart = schemeEnd + 3
    let authorityEnd = lowerUrl.length
    for (let i = authorityStart; i < lowerUrl.length; i++) {
      const ch = lowerUrl.charCodeAt(i)
      if (ch === 47 || ch === 63 || ch === 35) {
        // '/', '?', '#'
        authorityEnd = i
        break
      }
    }

    // Strip optional userinfo (`user:pass@`) and `:port` to locate the exact end of the hostname.
    const atIndex = lowerUrl.lastIndexOf('@', authorityEnd - 1)
    const hostStart = atIndex >= authorityStart ? atIndex + 1 : authorityStart
    let hostEnd = authorityEnd
    if (lowerUrl.charCodeAt(hostStart) === 91) {
      // '[' IPv6
      const closeBracket = lowerUrl.indexOf(']', hostStart)
      if (closeBracket >= hostStart && closeBracket < authorityEnd) hostEnd = closeBracket + 1
    } else {
      const colonIndex = lowerUrl.indexOf(':', hostStart)
      if (colonIndex >= hostStart && colonIndex < authorityEnd) hostEnd = colonIndex
    }

    return { host, hostEnd, lowerUrl }
  } catch {
    return null
  }
}

function extractHostFromUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null
  return normalizeBrowserHost(rawUrl)
}

function matchSegmentAt(segment: string, text: string, startIndex: number): number {
  let cursor = startIndex
  for (let i = 0; i < segment.length; i++) {
    const ch = segment.charCodeAt(i)
    if (ch === 94) {
      // '^'
      if (cursor === text.length) {
        if (i === segment.length - 1) return cursor
        return -1
      }
      if (!isSeparatorCode(text.charCodeAt(cursor))) return -1
      cursor++
    } else {
      if (cursor >= text.length || text.charCodeAt(cursor) !== ch) return -1
      cursor++
    }
  }
  return cursor
}

function findSegment(segment: string, text: string, fromIndex: number): number {
  if (segment.length === 0) return fromIndex
  const endsWithSeparator = segment.charCodeAt(segment.length - 1) === 94
  const maxStart = endsWithSeparator
    ? text.length - segment.length + 1
    : text.length - segment.length
  for (let pos = fromIndex; pos <= maxStart; pos++) {
    const end = matchSegmentAt(segment, text, pos)
    if (end !== -1) return end
  }
  return -1
}

function matchSegmentAtEnd(segment: string, text: string, minStart: number): boolean {
  if (segment.length === 0) return true
  const candidates: number[] = []
  const exactStart = text.length - segment.length
  if (exactStart >= minStart) candidates.push(exactStart)
  if (segment.charCodeAt(segment.length - 1) === 94) {
    const eolStart = text.length - segment.length + 1
    if (eolStart >= minStart) candidates.push(eolStart)
  }
  for (const start of candidates) {
    if (matchSegmentAt(segment, text, start) === text.length) return true
  }
  return false
}

function matchSegments(
  segments: readonly string[],
  text: string,
  startAnchor: boolean,
  endAnchor: boolean
): boolean {
  if (segments.length === 0) return true
  if (segments.length === 1) {
    const seg = segments[0]!
    if (seg.length === 0) return true
    if (startAnchor && endAnchor) {
      return matchSegmentAt(seg, text, 0) === text.length
    }
    if (startAnchor) {
      return matchSegmentAt(seg, text, 0) !== -1
    }
    if (endAnchor) {
      return matchSegmentAtEnd(seg, text, 0)
    }
    return findSegment(seg, text, 0) !== -1
  }

  let cursor = 0
  const first = segments[0]!
  if (startAnchor) {
    const end = matchSegmentAt(first, text, 0)
    if (end === -1) return false
    cursor = end
  } else if (first.length > 0) {
    const end = findSegment(first, text, 0)
    if (end === -1) return false
    cursor = end
  }

  for (let i = 1; i < segments.length - 1; i++) {
    const seg = segments[i]!
    if (seg.length === 0) continue
    const end = findSegment(seg, text, cursor)
    if (end === -1) return false
    cursor = end
  }

  const last = segments[segments.length - 1]!
  if (endAnchor) {
    return matchSegmentAtEnd(last, text, cursor)
  }
  if (last.length === 0) return true
  return findSegment(last, text, cursor) !== -1
}

function splitRuleOptions(ruleBody: string): { pattern: string; optionsRaw: string | null } {
  const dollarIndex = ruleBody.lastIndexOf('$')
  if (dollarIndex <= 0 || dollarIndex === ruleBody.length - 1) {
    return { pattern: ruleBody, optionsRaw: null }
  }
  const candidate = ruleBody.slice(dollarIndex + 1)
  const tokens = candidate.split(',').map((token) => token.trim())
  if (
    tokens.length === 0 ||
    tokens.some((token) => !/^~?[a-z0-9][a-z0-9_-]*(?:=.*)?$/i.test(token))
  ) {
    return { pattern: ruleBody, optionsRaw: null }
  }
  return {
    pattern: ruleBody.slice(0, dollarIndex),
    optionsRaw: candidate
  }
}

export function compileAdblockRule(rawInput: string): CompiledAdblockRule | null {
  const raw = rawInput.trim()
  if (!raw || raw.length > MAX_BROWSER_ADBLOCK_RULE_LENGTH) return null
  if (raw.startsWith('!') || raw.startsWith('[')) return null
  for (const marker of COSMETIC_MARKERS) {
    if (raw.includes(marker)) return null
  }

  let body = raw
  let isException = false
  if (body.startsWith('@@')) {
    isException = true
    body = body.slice(2)
  }
  if (!body) return null

  const { pattern: rawPattern, optionsRaw } = splitRuleOptions(body)
  let pattern = rawPattern.trim()
  // Skip regex rules `/.../` to guarantee deterministic linear-time matching with zero ReDoS risk.
  if (pattern.length >= 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
    return null
  }

  let matchCase = false
  let allowedTypes: Set<AdblockResourceType> | null = null
  let excludedTypes: Set<AdblockResourceType> | null = null
  let thirdParty: boolean | null = null
  let includeDomains: string[] | null = null
  let excludeDomains: string[] | null = null

  if (optionsRaw) {
    const tokens = optionsRaw
      .split(',')
      .map((token) => token.trim())
      .filter(Boolean)
    for (const token of tokens) {
      const lowerToken = token.toLowerCase()
      if (lowerToken === 'match-case') {
        matchCase = true
        continue
      }
      if (lowerToken === 'important') {
        continue
      }
      if (lowerToken === 'third-party' || lowerToken === '3p') {
        thirdParty = true
        continue
      }
      if (
        lowerToken === '~third-party' ||
        lowerToken === '~3p' ||
        lowerToken === 'first-party' ||
        lowerToken === '1p'
      ) {
        thirdParty = false
        continue
      }
      if (lowerToken.startsWith('domain=')) {
        const domainSpec = lowerToken.slice('domain='.length)
        const parts = domainSpec
          .split('|')
          .map((item) => item.trim())
          .filter(Boolean)
        for (const item of parts) {
          const negated = item.startsWith('~')
          const clean = normalizeBrowserHost(negated ? item.slice(1) : item)
          if (!clean) continue
          if (negated) {
            excludeDomains ??= []
            excludeDomains.push(clean)
          } else {
            includeDomains ??= []
            includeDomains.push(clean)
          }
        }
        continue
      }

      const negated = lowerToken.startsWith('~')
      const typeKey = negated ? lowerToken.slice(1) : lowerToken
      const mappedType = RESOURCE_TYPE_MAP[typeKey]
      if (mappedType) {
        if (negated) {
          excludedTypes ??= new Set()
          excludedTypes.add(mappedType)
        } else {
          allowedTypes ??= new Set()
          allowedTypes.add(mappedType)
        }
        continue
      }

      // Skip rules relying on unsupported positive modifiers (e.g., $csp, $popup, $redirect, $badfilter)
      // so we never degrade into over-blocking unrelated requests.
      if (!negated) {
        return null
      }
    }
  }

  let domainAnchored = false
  let startAnchor = false
  let endAnchor = false
  let anchorDomain: string | null = null

  if (pattern.startsWith('||')) {
    domainAnchored = true
    pattern = pattern.slice(2)
  } else if (pattern.startsWith('|')) {
    startAnchor = true
    pattern = pattern.slice(1)
  }

  if (pattern.endsWith('|')) {
    endAnchor = true
    pattern = pattern.slice(0, -1)
  }

  if (!pattern) return null

  if (domainAnchored) {
    // Split concrete domain prefix from remainder (`doubleclick.net^`, `example.com/ads/*`).
    // Stop only at host-boundary delimiters so wildcards inside the host (`ads*.example.com^`)
    // fall through to the generic domain-anchored matcher instead of matching a partial label.
    let splitAt = pattern.length
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i]!
      if (ch === '^' || ch === '/' || ch === ':' || ch === '?' || ch === '#') {
        splitAt = i
        break
      }
    }
    const domainCandidate = pattern.slice(0, splitAt)
    const remainder = pattern.slice(splitAt)
    const normalizedDomain =
      domainCandidate && !domainCandidate.includes('*')
        ? normalizeBrowserHost(domainCandidate)
        : null

    if (normalizedDomain) {
      anchorDomain = normalizedDomain
      const effectiveRemainder = matchCase ? remainder : remainder.toLowerCase()
      const segments = effectiveRemainder.length > 0 ? effectiveRemainder.split('*') : []
      return {
        raw,
        isException,
        anchorDomain,
        domainAnchored: true,
        startAnchor: true,
        endAnchor,
        segments,
        matchCase,
        allowedTypes,
        excludedTypes,
        thirdParty,
        includeDomains,
        excludeDomains
      }
    }
  }

  const effectivePattern = matchCase ? pattern : pattern.toLowerCase()
  const segments = effectivePattern.split('*')
  if (segments.every((seg) => seg.length === 0)) return null

  return {
    raw,
    isException,
    anchorDomain: null,
    domainAnchored,
    startAnchor,
    endAnchor,
    segments,
    matchCase,
    allowedTypes,
    excludedTypes,
    thirdParty,
    includeDomains,
    excludeDomains
  }
}

function addDomainIndexedRule(
  index: Map<string, CompiledAdblockRule[]>,
  domain: string,
  rule: CompiledAdblockRule
): void {
  const bucket = index.get(domain)
  if (bucket) {
    bucket.push(rule)
  } else {
    index.set(domain, [rule])
  }
}

function compileRuleSet(rules: readonly string[]): CompiledRuleSet {
  const blockByDomain = new Map<string, CompiledAdblockRule[]>()
  const blockGeneric: CompiledAdblockRule[] = []
  const allowByDomain = new Map<string, CompiledAdblockRule[]>()
  const allowGeneric: CompiledAdblockRule[] = []
  let ruleCount = 0

  for (const raw of rules) {
    const compiled = compileAdblockRule(raw)
    if (!compiled) continue
    ruleCount++
    if (compiled.isException) {
      if (compiled.anchorDomain)
        addDomainIndexedRule(allowByDomain, compiled.anchorDomain, compiled)
      else allowGeneric.push(compiled)
    } else if (compiled.anchorDomain) {
      addDomainIndexedRule(blockByDomain, compiled.anchorDomain, compiled)
    } else {
      blockGeneric.push(compiled)
    }
  }

  return {
    blockByDomain,
    blockGeneric,
    allowByDomain,
    allowGeneric,
    ruleCount
  }
}

function matchesRuleOptions(
  rule: CompiledAdblockRule,
  resourceType: AdblockResourceType,
  isThirdParty: boolean,
  documentHost: string | null
): boolean {
  if (rule.allowedTypes && !rule.allowedTypes.has(resourceType)) return false
  if (rule.excludedTypes && rule.excludedTypes.has(resourceType)) return false
  if (rule.thirdParty !== null && rule.thirdParty !== isThirdParty) return false
  if (rule.includeDomains) {
    if (
      !documentHost ||
      !rule.includeDomains.some((domain) => isDomainOrSubdomain(documentHost, domain))
    )
      return false
  }
  if (rule.excludeDomains && documentHost) {
    if (rule.excludeDomains.some((domain) => isDomainOrSubdomain(documentHost, domain)))
      return false
  }
  return true
}

function matchesRuleUrl(
  rule: CompiledAdblockRule,
  rawUrl: string,
  lowerUrl: string,
  requestHost: string,
  hostEnd: number
): boolean {
  if (rule.anchorDomain) {
    if (!isDomainOrSubdomain(requestHost, rule.anchorDomain)) return false
    if (rule.segments.length === 0) return !rule.endAnchor || hostEnd === rawUrl.length
    const remainder = (rule.matchCase ? rawUrl : lowerUrl).slice(hostEnd)
    return matchSegments(rule.segments, remainder, true, rule.endAnchor)
  }

  const target = rule.matchCase ? rawUrl : lowerUrl
  if (rule.domainAnchored) {
    // Generic `||` rule with wildcard in host (e.g. `||ads*.example.com/pixel`).
    const schemeEnd = target.indexOf('://')
    const authorityStart = schemeEnd >= 0 ? schemeEnd + 3 : 0
    const hostSlice = target.slice(authorityStart)
    if (matchSegments(rule.segments, hostSlice, true, rule.endAnchor)) return true
    // Also allow matching at subdomain label boundaries (`sub.` prefix).
    let dotPos = hostSlice.indexOf('.')
    const hostBoundary = Math.max(0, hostEnd - authorityStart)
    while (dotPos >= 0 && dotPos < hostBoundary) {
      if (matchSegments(rule.segments, hostSlice.slice(dotPos + 1), true, rule.endAnchor))
        return true
      dotPos = hostSlice.indexOf('.', dotPos + 1)
    }
    return false
  }

  return matchSegments(rule.segments, target, rule.startAnchor, rule.endAnchor)
}

function matchesAnyRule(
  byDomain: Map<string, CompiledAdblockRule[]>,
  generic: readonly CompiledAdblockRule[],
  rawUrl: string,
  lowerUrl: string,
  requestHost: string,
  hostEnd: number,
  resourceType: AdblockResourceType,
  isThirdParty: boolean,
  documentHost: string | null
): boolean {
  // O(hostname labels) domain-anchored lookup: check `a.b.c`, `b.c`, `c`.
  let suffix = requestHost
  while (suffix) {
    const bucket = byDomain.get(suffix)
    if (bucket) {
      for (const rule of bucket) {
        if (
          matchesRuleOptions(rule, resourceType, isThirdParty, documentHost) &&
          matchesRuleUrl(rule, rawUrl, lowerUrl, requestHost, hostEnd)
        ) {
          return true
        }
      }
    }
    const nextDot = suffix.indexOf('.')
    if (nextDot < 0) break
    suffix = suffix.slice(nextDot + 1)
  }

  for (const rule of generic) {
    if (
      matchesRuleOptions(rule, resourceType, isThirdParty, documentHost) &&
      matchesRuleUrl(rule, rawUrl, lowerUrl, requestHost, hostEnd)
    ) {
      return true
    }
  }

  return false
}

export class BrowserAdblockService {
  private enabled: boolean
  private featureEnabled: boolean
  private disabledHosts: Set<string>
  private customRules: string[]
  private readonly builtInRules: readonly string[]
  private compiled: CompiledRuleSet | null = null
  private readonly guests = new Map<number, TrackedAdblockGuest>()
  private readonly blockedByTab = new Map<string, number>()
  private totalBlocked = 0
  private readonly sessionDisposers = new Set<() => void>()
  private readonly onCountsChanged?: () => void
  private disposed = false

  constructor(options: BrowserAdblockServiceOptions = {}) {
    this.enabled = options.enabled ?? true
    this.featureEnabled = options.featureEnabled ?? true
    this.disabledHosts = new Set(normalizeBrowserHostList(options.disabledHosts ?? []))
    this.customRules = normalizeBrowserAdblockCustomRules(
      options.customRules ?? [],
      MAX_BROWSER_ADBLOCK_CUSTOM_RULES
    )
    this.builtInRules = options.builtInRules ?? BUILT_IN_ADBLOCK_RULES
    this.onCountsChanged = options.onCountsChanged
  }

  private ensureCompiled(): CompiledRuleSet {
    if (!this.compiled) {
      this.compiled = compileRuleSet([...this.builtInRules, ...this.customRules])
    }
    return this.compiled
  }

  private invalidateCompiled(): void {
    this.compiled = null
  }

  isCompiled(): boolean {
    return this.compiled !== null
  }

  isEnabled(): boolean {
    return this.enabled
  }

  isFeatureEnabled(): boolean {
    return this.featureEnabled
  }

  setFeatureEnabled(enabled: boolean): void {
    if (this.featureEnabled === enabled) return
    this.featureEnabled = enabled
    if (!enabled) {
      this.invalidateCompiled()
      if (this.blockedByTab.size > 0 || this.totalBlocked > 0) {
        this.blockedByTab.clear()
        this.totalBlocked = 0
        this.onCountsChanged?.()
      }
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) {
      this.invalidateCompiled()
    }
  }

  isHostDisabled(hostOrUrl: string | null | undefined): boolean {
    const host = normalizeBrowserHost(hostOrUrl)
    if (!host) return false
    return isHostMatchedByList(host, this.disabledHosts)
  }

  setDisabledHosts(hosts: readonly string[]): void {
    this.disabledHosts = new Set(normalizeBrowserHostList(hosts))
  }

  toggleHost(hostOrUrl: string, disabled?: boolean): { host: string; disabled: boolean } | null {
    const host = normalizeBrowserHost(hostOrUrl)
    if (!host) return null

    const currentlyDisabled = isHostMatchedByList(host, this.disabledHosts)
    const nextDisabled = disabled ?? !currentlyDisabled
    if (nextDisabled) {
      this.disabledHosts.add(host)
    } else {
      // Remove both the exact host and any covering parent domain entry so re-enabling
      // on a subdomain takes effect immediately.
      for (const entry of Array.from(this.disabledHosts)) {
        if (host === entry || host.endsWith(`.${entry}`)) {
          this.disabledHosts.delete(entry)
        }
      }
    }
    return { host, disabled: nextDisabled }
  }

  setCustomRules(rules: readonly string[]): void {
    this.customRules = normalizeBrowserAdblockCustomRules(rules, MAX_BROWSER_ADBLOCK_CUSTOM_RULES)
    this.invalidateCompiled()
  }

  registerGuest(webContentsId: number, tabId: string, url = ''): () => void {
    const host = extractHostFromUrl(url)
    const entry: TrackedAdblockGuest = { tabId, url, host }
    this.guests.set(webContentsId, entry)

    let active = true
    return () => {
      if (!active) return
      active = false
      if (this.guests.get(webContentsId) === entry) {
        this.guests.delete(webContentsId)
      }
    }
  }

  updateGuestUrl(webContentsId: number, url: string, resetCount = false): void {
    const entry = this.guests.get(webContentsId)
    if (!entry) return
    entry.url = url
    entry.host = extractHostFromUrl(url)
    if (resetCount) {
      this.resetTabCount(entry.tabId)
    }
  }

  resetTabCount(tabId: string): void {
    if (!this.blockedByTab.has(tabId)) return
    this.blockedByTab.delete(tabId)
    this.onCountsChanged?.()
  }

  getTabBlockedCount(tabId: string): number {
    return this.blockedByTab.get(tabId) ?? 0
  }

  getTrackedGuestCount(): number {
    return this.guests.size
  }

  /**
   * Pure evaluation against compiled rules (without mutating counters).
   */
  matchesRequest(details: AdblockRequestDetails): boolean {
    if (this.disposed || !this.featureEnabled || !this.enabled) return false

    const resourceType = normalizeResourceType(details.resourceType)
    if (resourceType === 'document') return false

    const urlParts = extractUrlParts(details.url)
    if (!urlParts) return false

    const guest =
      typeof details.webContentsId === 'number' ? this.guests.get(details.webContentsId) : undefined
    const documentHost =
      extractHostFromUrl(details.documentUrl) ?? guest?.host ?? extractHostFromUrl(details.referrer)

    if (documentHost && isHostMatchedByList(documentHost, this.disabledHosts)) return false

    const compiled = this.ensureCompiled()
    const isThirdParty = documentHost
      ? getRegistrableDomain(urlParts.host) !== getRegistrableDomain(documentHost)
      : false

    if (
      matchesAnyRule(
        compiled.allowByDomain,
        compiled.allowGeneric,
        details.url,
        urlParts.lowerUrl,
        urlParts.host,
        urlParts.hostEnd,
        resourceType,
        isThirdParty,
        documentHost
      )
    ) {
      return false
    }

    return matchesAnyRule(
      compiled.blockByDomain,
      compiled.blockGeneric,
      details.url,
      urlParts.lowerUrl,
      urlParts.host,
      urlParts.hostEnd,
      resourceType,
      isThirdParty,
      documentHost
    )
  }

  /**
   * Evaluates a network request from `session.webRequest.onBeforeRequest`,
   * resets per-tab count on `mainFrame` navigations, and increments counters on blocks.
   */
  shouldBlockRequest(details: AdblockRequestDetails): boolean {
    if (this.disposed || !this.featureEnabled) return false

    const resourceType = normalizeResourceType(details.resourceType)
    if (resourceType === 'document') {
      if (typeof details.webContentsId === 'number') {
        this.updateGuestUrl(details.webContentsId, details.url, true)
      }
      return false
    }

    if (!this.enabled) return false

    const blocked = this.matchesRequest(details)
    if (!blocked) return false

    this.totalBlocked++
    if (typeof details.webContentsId === 'number') {
      const guest = this.guests.get(details.webContentsId)
      if (guest) {
        this.blockedByTab.set(guest.tabId, (this.blockedByTab.get(guest.tabId) ?? 0) + 1)
      }
    }
    this.onCountsChanged?.()
    return true
  }

  /**
   * Attaches a single composed `onBeforeRequest` listener to an Electron session.
   * Returns an idempotent disposer that tears down the listener cleanly.
   */
  attachSession(
    targetSession: Pick<Session, 'webRequest'>,
    options: AttachAdblockSessionOptions = {}
  ): () => void {
    const preserveNavigationPolicy = options.preserveNavigationPolicy ?? true
    const listener = (
      details: OnBeforeRequestListenerDetails,
      callback: (response: { cancel?: boolean }) => void
    ) => {
      if (
        preserveNavigationPolicy &&
        (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') &&
        !isAllowedGuestNavigationUrl(details.url)
      ) {
        callback({ cancel: true })
        return
      }
      callback({ cancel: this.shouldBlockRequest(details) })
    }

    targetSession.webRequest.onBeforeRequest(listener)

    let active = true
    const disposeSession = () => {
      if (!active) return
      active = false
      this.sessionDisposers.delete(disposeSession)
      try {
        targetSession.webRequest.onBeforeRequest(null)
      } catch {
        // Session may already be destroyed during app teardown.
      }
    }

    this.sessionDisposers.add(disposeSession)
    return disposeSession
  }

  getState(): BrowserAdblockSnapshot {
    const ruleCount = this.compiled
      ? this.compiled.ruleCount
      : this.builtInRules.length + this.customRules.length
    const blockedByTab: Record<string, number> = {}
    for (const [tabId, count] of this.blockedByTab.entries()) {
      if (count > 0) blockedByTab[tabId] = count
    }
    return {
      enabled: this.enabled,
      disabledHosts: Array.from(this.disabledHosts),
      customRules: [...this.customRules],
      ruleCount,
      blockedByTab,
      totalBlocked: this.totalBlocked
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const disposeSession of Array.from(this.sessionDisposers)) {
      disposeSession()
    }
    this.sessionDisposers.clear()
    this.guests.clear()
    this.blockedByTab.clear()
    this.compiled = null
  }
}
