import { afterEach, describe, expect, it } from 'vitest'
import {
  createBuiltinAppPriorCatalogPack,
  replaceActiveAppPriorCatalogRegistry,
  resetActiveAppPriorCatalogRegistry
} from '@talex-touch/utils/search'
import {
  APP_MATCH_RULES,
  EXACT_TERMINAL_NAMES,
  isApiClientApp,
  isBrowserApp,
  isCollaborationChatApp,
  isDeveloperTool,
  isDownloadToolApp,
  isEditorApp,
  isEntertainmentOrSocialApp,
  isFileManagerApp,
  isIDE,
  isImageApp,
  isJetBrainsIDE,
  isTerminalApp,
  isTextEditor,
  isVSCode,
  JETBRAINS_MATCH_RULES
} from './app-category-rules'
import { extractAppNameFromPath, isSameAppIdentity, matchesAppRule } from './app-identity-match'

const ideRule = {
  bundleIds: ['com.microsoft.VSCode', 'com.jetbrains'],
  names: ['visual studio code', 'intellij idea']
}

describe('extractAppNameFromPath', () => {
  it('takes the app name out of a path-form identifier', () => {
    expect(extractAppNameFromPath('/Applications/Visual Studio Code.app')).toBe(
      'visual studio code'
    )
    expect(extractAppNameFromPath('C:\\Program Files\\IntelliJ IDEA\\idea64.exe')).toBe('idea64')
  })

  it('returns null for bundle-id-form identifiers', () => {
    expect(extractAppNameFromPath('com.microsoft.VSCode')).toBeNull()
  })
})

describe('matchesAppRule', () => {
  it('matches bundle-id-form identifiers', () => {
    expect(matchesAppRule('com.microsoft.VSCode', ideRule)).toBe(true)
    expect(matchesAppRule('com.jetbrains.intellij', ideRule)).toBe(true)
  })

  it('matches path-form identifiers through the app name', () => {
    // The item id the app provider stores for scanned apps is the path, which
    // contains no bundle id at all.
    expect(matchesAppRule('/Applications/Visual Studio Code.app', ideRule)).toBe(true)
    expect(matchesAppRule('/Applications/IntelliJ IDEA.app', ideRule)).toBe(true)
  })

  it('does not match unrelated apps', () => {
    expect(matchesAppRule('/Applications/Spotify.app', ideRule)).toBe(false)
    expect(matchesAppRule('com.spotify.client', ideRule)).toBe(false)
    expect(matchesAppRule('', ideRule)).toBe(false)
  })

  it('ignores name candidates when the rule declares none', () => {
    expect(
      matchesAppRule('/Applications/Visual Studio Code.app', {
        bundleIds: ['com.microsoft.VSCode']
      })
    ).toBe(false)
  })
})

describe('isSameAppIdentity', () => {
  const foreground = { bundleId: 'com.microsoft.VSCode', name: 'Visual Studio Code' }

  it('matches a bundle-id candidate against the foreground bundle id', () => {
    expect(isSameAppIdentity('com.microsoft.VSCode', foreground)).toBe(true)
  })

  it('matches a path-form candidate against the foreground display name', () => {
    expect(isSameAppIdentity('/Applications/Visual Studio Code.app', foreground)).toBe(true)
  })

  it('does not match a different app with a similar path', () => {
    expect(isSameAppIdentity('/Applications/Visual Studio.app', foreground)).toBe(false)
    expect(isSameAppIdentity('/Applications/Spotify.app', foreground)).toBe(false)
  })

  it('needs a display name to compare a path-form candidate', () => {
    expect(
      isSameAppIdentity('/Applications/Visual Studio Code.app', {
        bundleId: 'com.microsoft.VSCode',
        name: ''
      })
    ).toBe(false)
  })
})

describe('app-category-rules catalog SoT consolidation', () => {
  afterEach(() => {
    resetActiveAppPriorCatalogRegistry()
  })

  it('preserves exported rule tables and exact terminal name guards', () => {
    expect(APP_MATCH_RULES.browser.bundleIds).toContain('com.google.Chrome')
    expect(APP_MATCH_RULES.terminal.bundleIds).toContain('com.apple.Terminal')
    expect(JETBRAINS_MATCH_RULES.pycharm.bundleIds).toContain('com.jetbrains.pycharm')
    expect(EXACT_TERMINAL_NAMES.has('warp')).toBe(true)
    expect(EXACT_TERMINAL_NAMES.has('rio')).toBe(true)
    expect(EXACT_TERMINAL_NAMES.has('kitty')).toBe(true)
  })

  it('resolves cross-platform categories via AppPriorCatalogRegistry contextTags', () => {
    expect(isBrowserApp('com.google.Chrome')).toBe(true)
    expect(isBrowserApp('/Applications/Arc.app')).toBe(true)
    expect(isIDE('/Applications/Cursor.app')).toBe(true)
    expect(isEditorApp('/Applications/Zed.app')).toBe(true)
    expect(isVSCode('com.microsoft.VSCode')).toBe(true)
    expect(isVSCode('/Applications/Code.app')).toBe(true)
    expect(isVSCode('/Applications/Xcode.app')).toBe(false)
    expect(isJetBrainsIDE('com.jetbrains.goland', ['goland'])).toBe(true)
    expect(isJetBrainsIDE('/Applications/WebStorm.app', ['webstorm'])).toBe(true)
    expect(isImageApp('com.figma.Desktop')).toBe(true)
    expect(isTextEditor('/Applications/Typora.app')).toBe(true)
    expect(isFileManagerApp('com.apple.finder')).toBe(true)
    expect(isApiClientApp('postman')).toBe(true)
    expect(isApiClientApp('/Applications/Apifox.app')).toBe(true)
    expect(isDeveloperTool('/Applications/Apifox.app')).toBe(true)
    expect(isDownloadToolApp('/Applications/Motrix.app')).toBe(true)
    expect(isCollaborationChatApp('com.tencent.xinWeChat WeChat')).toBe(true)
    expect(isCollaborationChatApp('/Applications/飞书.app')).toBe(true)
    expect(isEntertainmentOrSocialApp('/Applications/微信.app')).toBe(true)
    expect(isEntertainmentOrSocialApp('com.spotify.client')).toBe(true)
  })

  it('guards ambiguous terminal lookalikes while matching real terminals', () => {
    expect(isTerminalApp('/Applications/Warp.app')).toBe(true)
    expect(isTerminalApp('/Applications/Rio.app')).toBe(true)
    expect(isTerminalApp('/Applications/kitty.app')).toBe(true)
    expect(isTerminalApp('C:\\Windows\\System32\\cmd.exe')).toBe(true)
    expect(isTerminalApp('/Applications/Cloudflare WARP.app')).toBe(false)
    expect(isTerminalApp('com.cloudflare.1dot1dot1dot1.macos Cloudflare WARP')).toBe(false)
    expect(isTerminalApp('/Applications/Angry Birds Rio.app')).toBe(false)
    expect(isTerminalApp('com.example.rio Rio')).toBe(false)
    expect(isTerminalApp('/Applications/Hello Kitty.app')).toBe(false)
    expect(isTerminalApp('C:\\Program Files\\Tool\\mycmd.exe')).toBe(false)
  })

  it('picks up hot-swapped catalog entries immediately through the active registry', () => {
    const customBundle = 'com.example.future-browser-2027'
    expect(isBrowserApp(customBundle)).toBe(false)

    const builtin = createBuiltinAppPriorCatalogPack()
    replaceActiveAppPriorCatalogRegistry(
      {
        ...builtin,
        catalogVersion: builtin.catalogVersion + 1,
        entries: [
          ...builtin.entries,
          {
            id: 'app.browser.future_2027',
            canonicalName: 'Future Browser 2027',
            categories: ['browser'],
            identifiers: {
              darwin: { bundleIds: [customBundle], appNames: ['Future Browser 2027.app'] },
              commonNeedles: ['future browser 2027']
            },
            aliases: { common: ['future browser 2027'] },
            weights: { globalBase: 70, platforms: { darwin: 70 } },
            contextTags: ['browser']
          }
        ]
      },
      'custom'
    )

    expect(isBrowserApp(customBundle)).toBe(true)
    expect(isBrowserApp('/Applications/Future Browser 2027.app')).toBe(true)
  })
})
