import type { OnBeforeRequestListenerDetails, Session } from 'electron'
import {
  MAX_BROWSER_ADBLOCK_CUSTOM_RULES,
  MAX_BROWSER_ADBLOCK_RULE_LENGTH,
  normalizeBrowserAdblockCustomRules,
  normalizeBrowserDarkMode,
  normalizeBrowserHost,
  normalizeBrowserHostList,
  normalizeBrowserWorkspaceSettings
} from '@talex-touch/utils/common/storage/entity/app-settings'
import { describe, expect, it, vi } from 'vitest'
import {
  BrowserAdblockService,
  BUILT_IN_ADBLOCK_RULES,
  compileAdblockRule,
  getRegistrableDomain
} from './adblock-service'
import { secureBrowserSession } from './policy'

type BeforeRequestListener = (
  details: OnBeforeRequestListenerDetails,
  callback: (response: { cancel?: boolean }) => void
) => void

function createFakeSession() {
  let listener: BeforeRequestListener | null = null
  const onBeforeRequest = vi.fn((next: BeforeRequestListener | null) => {
    listener = next
  })
  const downloadListeners = new Set<(...args: unknown[]) => void>()
  const fakeSession = {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(),
    webRequest: { onBeforeRequest },
    on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      if (event === 'will-download') downloadListeners.add(fn)
    }),
    removeListener: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      if (event === 'will-download') downloadListeners.delete(fn)
    })
  }

  function invokeBeforeRequest(partial: Partial<OnBeforeRequestListenerDetails>): boolean {
    if (!listener) throw new Error('No onBeforeRequest listener registered')
    let canceled = false
    listener(
      {
        id: 1,
        url: 'https://example.com/',
        method: 'GET',
        timestamp: Date.now(),
        resourceType: 'script',
        referrer: '',
        ...partial
      } as OnBeforeRequestListenerDetails,
      (res) => {
        canceled = res.cancel === true
      }
    )
    return canceled
  }

  return {
    session: fakeSession as unknown as Session,
    onBeforeRequest,
    hasListener: () => listener !== null,
    invokeBeforeRequest
  }
}

describe('BrowserAdblockService', () => {
  it('matches domain-anchored rules accurately without false positives on spoofed suffixes', () => {
    const service = new BrowserAdblockService({
      builtInRules: ['||doubleclick.net^', '||ads.example.com/pixel*']
    })

    expect(
      service.matchesRequest({
        url: 'https://doubleclick.net/gampad/ads',
        resourceType: 'script',
        documentUrl: 'https://news.site/'
      })
    ).toBe(true)
    expect(
      service.matchesRequest({
        url: 'https://pubads.g.doubleclick.net:443/tag/js/gpt.js',
        resourceType: 'script',
        documentUrl: 'https://news.site/'
      })
    ).toBe(true)
    expect(
      service.matchesRequest({
        url: 'https://doubleclick.net',
        resourceType: 'xhr',
        documentUrl: 'https://news.site/'
      })
    ).toBe(true)

    // Suffix or prefix spoofs must NOT match domain anchor `||doubleclick.net^`.
    expect(
      service.matchesRequest({
        url: 'https://notdoubleclick.net/app.js',
        resourceType: 'script',
        documentUrl: 'https://news.site/'
      })
    ).toBe(false)
    expect(
      service.matchesRequest({
        url: 'https://doubleclick.net.legit.org/app.js',
        resourceType: 'script',
        documentUrl: 'https://news.site/'
      })
    ).toBe(false)

    // Domain + path wildcard rule.
    expect(
      service.matchesRequest({
        url: 'https://sub.ads.example.com/pixel.gif?id=1',
        resourceType: 'image',
        documentUrl: 'https://news.site/'
      })
    ).toBe(true)
    expect(
      service.matchesRequest({
        url: 'https://sub.ads.example.com/content/logo.png',
        resourceType: 'image',
        documentUrl: 'https://news.site/'
      })
    ).toBe(false)
  })

  it('supports wildcard host domain anchors, start/end anchors, and substring path patterns', () => {
    const service = new BrowserAdblockService({
      builtInRules: [
        '||ads*.tracker.example^',
        '|https://exact.example/beacon.js|',
        '/pagead/js/adsbygoogle.js'
      ]
    })

    expect(
      service.matchesRequest({
        url: 'https://ads42.tracker.example/v1/hit',
        resourceType: 'script'
      })
    ).toBe(true)
    expect(
      service.matchesRequest({
        url: 'https://sub.ads9.tracker.example?ping=1',
        resourceType: 'ping'
      })
    ).toBe(true)
    expect(
      service.matchesRequest({
        url: 'https://cdn.tracker.example/v1/hit',
        resourceType: 'script'
      })
    ).toBe(false)

    expect(
      service.matchesRequest({
        url: 'https://exact.example/beacon.js',
        resourceType: 'script'
      })
    ).toBe(true)
    expect(
      service.matchesRequest({
        url: 'https://exact.example/beacon.js?v=2',
        resourceType: 'script'
      })
    ).toBe(false)

    expect(
      service.matchesRequest({
        url: 'https://any-cdn.example/pagead/js/adsbygoogle.js?client=ca-pub-1',
        resourceType: 'script'
      })
    ).toBe(true)
  })

  it('honors exception rules (@@), resource type filters, third-party checks, and $domain scoping', () => {
    const service = new BrowserAdblockService({
      builtInRules: [
        '||tracker.net^$script,image,third-party',
        '||beacon.org^$xmlhttprequest,domain=news.example.co.uk|~safe.news.example.co.uk',
        '||metrics.app^$~image',
        '@@||allow.tracker.net^$script'
      ]
    })

    // Third-party script matches.
    expect(
      service.matchesRequest({
        url: 'https://cdn.tracker.net/tag.js',
        resourceType: 'script',
        documentUrl: 'https://blog.example.com/post'
      })
    ).toBe(true)

    // First-party request to same registrable domain does NOT match `$third-party`.
    expect(
      service.matchesRequest({
        url: 'https://cdn.tracker.net/tag.js',
        resourceType: 'script',
        documentUrl: 'https://www.tracker.net/dashboard'
      })
    ).toBe(false)

    // Non-matching resource type (`stylesheet`) does NOT match `$script,image`.
    expect(
      service.matchesRequest({
        url: 'https://cdn.tracker.net/style.css',
        resourceType: 'stylesheet',
        documentUrl: 'https://blog.example.com/post'
      })
    ).toBe(false)

    // Exception rule overrides blocking rule.
    expect(
      service.matchesRequest({
        url: 'https://allow.tracker.net/safe.js',
        resourceType: 'script',
        documentUrl: 'https://blog.example.com/post'
      })
    ).toBe(false)
    // Exception rule scoped to `$script` does NOT exempt `image`.
    expect(
      service.matchesRequest({
        url: 'https://allow.tracker.net/pixel.png',
        resourceType: 'image',
        documentUrl: 'https://blog.example.com/post'
      })
    ).toBe(true)

    // `$domain=` inclusion and exclusion with multi-label public suffix eTLD+1.
    expect(getRegistrableDomain('sub.news.example.co.uk')).toBe('example.co.uk')
    expect(
      service.matchesRequest({
        url: 'https://beacon.org/collect',
        resourceType: 'xhr',
        documentUrl: 'https://world.news.example.co.uk/article'
      })
    ).toBe(true)
    expect(
      service.matchesRequest({
        url: 'https://beacon.org/collect',
        resourceType: 'xhr',
        documentUrl: 'https://safe.news.example.co.uk/article'
      })
    ).toBe(false)
    expect(
      service.matchesRequest({
        url: 'https://beacon.org/collect',
        resourceType: 'xhr',
        documentUrl: 'https://other.org/'
      })
    ).toBe(false)

    // Negated resource type (`$~image`).
    expect(
      service.matchesRequest({
        url: 'https://metrics.app/event',
        resourceType: 'ping'
      })
    ).toBe(true)
    expect(
      service.matchesRequest({
        url: 'https://metrics.app/logo.png',
        resourceType: 'image'
      })
    ).toBe(false)
  })

  it('safely ignores comments, cosmetic rules, regex rules, and unsupported positive modifiers', () => {
    expect(compileAdblockRule('! Comment line')).toBeNull()
    expect(compileAdblockRule('[Adblock Plus 2.0]')).toBeNull()
    expect(compileAdblockRule('example.com##.ad-slot')).toBeNull()
    expect(compileAdblockRule('example.com#@#.ad-slot')).toBeNull()
    expect(compileAdblockRule('/^https:\\/\\/ads\\./')).toBeNull()
    expect(compileAdblockRule('||example.com^$popup')).toBeNull()
    expect(compileAdblockRule('||example.com^$csp=script-src none')).toBeNull()
    expect(BUILT_IN_ADBLOCK_RULES.length).toBeGreaterThan(50)
  })

  it('tracks per-tab blocked counts, resets on mainFrame navigation, and respects global/per-site allowlists', () => {
    const onCountsChanged = vi.fn()
    const service = new BrowserAdblockService({
      builtInRules: ['||doubleclick.net^', '||google-analytics.com^'],
      onCountsChanged
    })

    const unregisterTab1 = service.registerGuest(101, 'tab-1', 'https://news.example.com/story')
    const unregisterTab2 = service.registerGuest(102, 'tab-2', 'https://docs.example.org/guide')

    // Never blocks mainFrame navigations even if the host is in the blocklist.
    expect(
      service.shouldBlockRequest({
        url: 'https://doubleclick.net/',
        resourceType: 'mainFrame',
        webContentsId: 101
      })
    ).toBe(false)

    // Restore tab-1 URL and block two trackers on tab-1, one on tab-2.
    service.updateGuestUrl(101, 'https://news.example.com/story', false)
    expect(
      service.shouldBlockRequest({
        url: 'https://ad.doubleclick.net/slot.js',
        resourceType: 'script',
        webContentsId: 101
      })
    ).toBe(true)
    expect(
      service.shouldBlockRequest({
        url: 'https://www.google-analytics.com/collect',
        resourceType: 'ping',
        webContentsId: 101
      })
    ).toBe(true)
    expect(
      service.shouldBlockRequest({
        url: 'https://ad.doubleclick.net/pixel.gif',
        resourceType: 'image',
        webContentsId: 102
      })
    ).toBe(true)

    expect(service.getTabBlockedCount('tab-1')).toBe(2)
    expect(service.getTabBlockedCount('tab-2')).toBe(1)
    expect(service.getState().totalBlocked).toBe(3)
    expect(onCountsChanged).toHaveBeenCalledTimes(3)

    // Per-host allowlist pauses blocking on news.example.com (and subdomains) while leaving tab-2 protected.
    expect(service.toggleHost('example.com', true)).toEqual({ host: 'example.com', disabled: true })
    expect(
      service.shouldBlockRequest({
        url: 'https://ad.doubleclick.net/another.js',
        resourceType: 'script',
        webContentsId: 101
      })
    ).toBe(false)
    expect(
      service.shouldBlockRequest({
        url: 'https://ad.doubleclick.net/another.js',
        resourceType: 'script',
        webContentsId: 102
      })
    ).toBe(true)

    // Re-enabling on subdomain clears the covering parent entry.
    expect(service.toggleHost('news.example.com', false)).toEqual({
      host: 'news.example.com',
      disabled: false
    })
    expect(service.isHostDisabled('news.example.com')).toBe(false)

    // Main-frame navigation resets per-tab count for tab-1 only.
    expect(
      service.shouldBlockRequest({
        url: 'https://another.site/home',
        resourceType: 'mainFrame',
        webContentsId: 101
      })
    ).toBe(false)
    expect(service.getTabBlockedCount('tab-1')).toBe(0)
    expect(service.getTabBlockedCount('tab-2')).toBe(2)

    // Global disable stops blocking immediately.
    service.setEnabled(false)
    expect(
      service.shouldBlockRequest({
        url: 'https://ad.doubleclick.net/disabled.js',
        resourceType: 'script',
        webContentsId: 102
      })
    ).toBe(false)

    unregisterTab1()
    unregisterTab2()
    expect(service.getTrackedGuestCount()).toBe(0)
    service.dispose()
  })

  it('has zero runtime impact when betaFeatures.browserWorkspace is disabled', () => {
    const service = new BrowserAdblockService({ featureEnabled: false })
    expect(service.isCompiled()).toBe(false)

    service.registerGuest(50, 'tab-50', 'https://news.example.com/')
    expect(
      service.shouldBlockRequest({
        url: 'https://doubleclick.net/ads.js',
        resourceType: 'script',
        webContentsId: 50
      })
    ).toBe(false)
    // Rules are lazily compiled and must remain uncompiled while feature is disabled.
    expect(service.isCompiled()).toBe(false)
    expect(service.getTabBlockedCount('tab-50')).toBe(0)

    // Enabling compiles on demand; disabling tears down compiled rules and counts.
    service.setFeatureEnabled(true)
    expect(
      service.shouldBlockRequest({
        url: 'https://doubleclick.net/ads.js',
        resourceType: 'script',
        webContentsId: 50
      })
    ).toBe(true)
    expect(service.isCompiled()).toBe(true)
    expect(service.getTabBlockedCount('tab-50')).toBe(1)

    service.setFeatureEnabled(false)
    expect(service.isCompiled()).toBe(false)
    expect(service.getTabBlockedCount('tab-50')).toBe(0)
    expect(service.getState().totalBlocked).toBe(0)
    service.dispose()
  })

  it('composes cleanly with secureBrowserSession without weakening navigation policy and cleans up on dispose', () => {
    const service = new BrowserAdblockService({
      builtInRules: ['||doubleclick.net^']
    })
    service.registerGuest(77, 'tab-77', 'https://example.com/')
    const fake = createFakeSession()

    const disposeSecurity = secureBrowserSession(fake.session, {
      shouldBlockRequest: (details) => service.shouldBlockRequest(details)
    })

    // Navigation security policy STILL blocks disallowed schemes even for mainFrame/subFrame.
    expect(
      fake.invokeBeforeRequest({
        url: 'file:///etc/passwd',
        resourceType: 'mainFrame',
        webContentsId: 77
      })
    ).toBe(true)
    expect(
      fake.invokeBeforeRequest({
        url: 'javascript:alert(1)',
        resourceType: 'subFrame',
        webContentsId: 77
      })
    ).toBe(true)
    // Legitimate navigation is allowed.
    expect(
      fake.invokeBeforeRequest({
        url: 'https://example.com/article',
        resourceType: 'mainFrame',
        webContentsId: 77
      })
    ).toBe(false)
    // Tracker subresource is blocked by adblock.
    expect(
      fake.invokeBeforeRequest({
        url: 'https://ad.doubleclick.net/slot.js',
        resourceType: 'script',
        webContentsId: 77
      })
    ).toBe(true)

    // Even when adblock is turned off, navigation security policy stays active.
    service.setEnabled(false)
    expect(
      fake.invokeBeforeRequest({
        url: 'file:///etc/passwd',
        resourceType: 'mainFrame',
        webContentsId: 77
      })
    ).toBe(true)
    expect(
      fake.invokeBeforeRequest({
        url: 'https://ad.doubleclick.net/slot.js',
        resourceType: 'script',
        webContentsId: 77
      })
    ).toBe(false)

    disposeSecurity()
    expect(fake.hasListener()).toBe(false)

    // Direct attachSession also preserves navigation policy and tears down on service.dispose().
    service.setEnabled(true)
    service.attachSession(fake.session)
    expect(fake.hasListener()).toBe(true)
    expect(
      fake.invokeBeforeRequest({
        url: 'file:///secret',
        resourceType: 'mainFrame',
        webContentsId: 77
      })
    ).toBe(true)
    expect(
      fake.invokeBeforeRequest({
        url: 'https://ad.doubleclick.net/slot.js',
        resourceType: 'script',
        webContentsId: 77
      })
    ).toBe(true)

    service.dispose()
    expect(fake.hasListener()).toBe(false)
  })

  it('normalizes and bounds custom rules and browser workspace settings strictly', () => {
    const oversized = `||${'a'.repeat(MAX_BROWSER_ADBLOCK_RULE_LENGTH + 10)}.com^`
    const manyRules = Array.from(
      { length: MAX_BROWSER_ADBLOCK_CUSTOM_RULES + 25 },
      (_, i) => `||ad-${i}.example^`
    )
    const normalizedRules = normalizeBrowserAdblockCustomRules([
      '  ||custom-tracker.test^  ',
      '||custom-tracker.test^',
      '',
      oversized,
      ...manyRules
    ])
    expect(normalizedRules[0]).toBe('||custom-tracker.test^')
    expect(normalizedRules).toHaveLength(MAX_BROWSER_ADBLOCK_CUSTOM_RULES)
    expect(normalizedRules).not.toContain(oversized)

    expect(normalizeBrowserHost('HTTPS://Docs.Example.COM./guide')).toBe('docs.example.com')
    expect(normalizeBrowserHost(`https://LongPath.Example.COM/${'x'.repeat(2400)}`)).toBe(
      'longpath.example.com'
    )
    expect(normalizeBrowserHost('Example.COM')).toBe('example.com')
    expect(normalizeBrowserHost('javascript:alert(1)')).toBeNull()
    expect(normalizeBrowserHost('file:///etc/passwd')).toBeNull()
    expect(normalizeBrowserHost('bad host')).toBeNull()
    expect(normalizeBrowserHost('example.com/path')).toBeNull()

    expect(getRegistrableDomain('example.co.il')).toBe('example.co.il')
    expect(getRegistrableDomain('sub.another.co.il')).toBe('another.co.il')
    expect(getRegistrableDomain('example.co.il')).not.toBe(getRegistrableDomain('another.co.il'))

    expect(normalizeBrowserHostList(['Example.com', 'https://example.com/', 'bad host'])).toEqual([
      'example.com'
    ])
    expect(normalizeBrowserDarkMode('force')).toBe('force')
    expect(normalizeBrowserDarkMode('invalid')).toBe('auto')

    expect(
      normalizeBrowserWorkspaceSettings({
        adblock: {
          enabled: false,
          disabledHosts: ['Example.COM.', 'file:///bad'],
          customRules: ['||ads.custom.test^\n']
        },
        darkMode: {
          mode: 'force',
          excludedHosts: ['https://Light.Site/page']
        }
      })
    ).toEqual({
      adblock: {
        enabled: false,
        disabledHosts: ['example.com'],
        customRules: ['||ads.custom.test^']
      },
      darkMode: {
        mode: 'force',
        excludedHosts: ['light.site']
      }
    })
  })
})
