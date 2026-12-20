import type { AppPriorCatalogPackV1 } from '@talex-touch/utils/search'
import { afterEach, describe, expect, it } from 'vitest'
import {
  APP_PRIOR_CATALOG_VERSION,
  createBuiltinAppPriorCatalogPack,
  replaceActiveAppPriorCatalogRegistry,
  resetActiveAppPriorCatalogRegistry
} from '@talex-touch/utils/search'
import {
  APP_SEMANTIC_ALIAS_CATALOG_VERSION,
  expandEnglishPlural,
  resolveAppSemanticAliases
} from './app-semantic-catalog'
import {
  getAppToolSourceCatalogSummary,
  resolveAppToolSourceAliases,
  resolveAppToolSourceIds,
  resolveAppToolSourceMatches
} from './app-tool-source-catalog'

describe('app semantic alias catalog', () => {
  afterEach(() => {
    resetActiveAppPriorCatalogRegistry()
  })
  it('resolves AI and local LLM app aliases', () => {
    expect(
      resolveAppSemanticAliases({
        name: 'ChatGPT',
        bundleId: 'com.openai.chatgpt',
        path: '/Applications/ChatGPT.app'
      })
    ).toEqual(expect.arrayContaining(['ai', 'agent', 'llm', 'assistant', 'chatgpt']))

    expect(
      resolveAppSemanticAliases({
        name: 'LM Studio',
        path: '/Applications/LM Studio.app'
      })
    ).toEqual(expect.arrayContaining(['ai', 'llm', 'local llm', '本地模型']))
  })

  it('recognizes terminal and workspace development app aliases', () => {
    expect(resolveAppSemanticAliases({ name: 'Ghostty' })).toEqual(
      expect.arrayContaining(['terminal', 'shell', 'cli', 'command line'])
    )
    expect(resolveAppSemanticAliases({ name: 'cmux' })).toEqual(
      expect.arrayContaining(['terminal', 'shell', 'cli', 'command line'])
    )
    expect(resolveAppSemanticAliases({ name: 'Orca' })).toEqual(
      expect.arrayContaining(['dev', 'developer', 'worktree', 'workspace', 'ai tool'])
    )
  })

  it('gives terminal aliases to the Warp terminal but not to Cloudflare WARP', () => {
    // A bare `warp` needle matched the standalone token in "Cloudflare WARP", so the VPN client
    // answered searches for 终端 / terminal.
    expect(
      resolveAppSemanticAliases({
        name: 'Cloudflare WARP',
        bundleId: 'com.cloudflare.1dot1dot1dot1.macos',
        path: '/Applications/Cloudflare WARP.app'
      })
    ).not.toEqual(expect.arrayContaining(['terminal']))

    expect(
      resolveAppSemanticAliases({
        name: 'Warp',
        bundleId: 'dev.warp.Warp-Stable',
        path: '/Applications/Warp.app'
      })
    ).toEqual(expect.arrayContaining(['terminal', '终端']))
  })

  it('recognizes cross-platform terminal emulators without leaking onto unrelated Rio or Wave apps', () => {
    expect(
      resolveAppSemanticAliases({
        name: 'WezTerm',
        bundleId: 'com.github.wez.wezterm',
        path: '/Applications/WezTerm.app'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell', '终端']))
    expect(
      resolveAppSemanticAliases({
        name: 'WezTerm',
        path: 'C:\\Program Files\\WezTerm\\wezterm-gui.exe'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell']))
    expect(
      resolveAppSemanticAliases({
        name: 'kitty',
        bundleId: 'net.kovidgoyal.kitty',
        path: '/Applications/kitty.app'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell', '终端']))
    expect(
      resolveAppSemanticAliases({
        name: 'Alacritty',
        bundleId: 'org.alacritty',
        path: '/Applications/Alacritty.app'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell', '终端']))
    expect(
      resolveAppSemanticAliases({
        name: 'Rio',
        bundleId: 'com.raphaelamorim.rio',
        path: '/Applications/Rio.app'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell', '终端']))
    expect(
      resolveAppSemanticAliases({
        name: 'Rio Terminal',
        path: '/Applications/Rio Terminal.app'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell']))
    expect(
      resolveAppSemanticAliases({
        name: 'Wave',
        bundleId: 'dev.waveterm.waveterm',
        path: '/Applications/Wave.app'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell', '终端']))
    expect(
      resolveAppSemanticAliases({
        name: 'Wave',
        bundleId: 'dev.commandline.waveterm',
        path: '/Applications/Wave.app'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell']))
    expect(resolveAppSemanticAliases({ name: 'WaveTerm' })).toEqual(
      expect.arrayContaining(['terminal', 'shell'])
    )
    expect(resolveAppSemanticAliases({ name: 'WindTerm' })).toEqual(
      expect.arrayContaining(['terminal', 'ssh', 'remote', 'windterm', '终端'])
    )
    expect(resolveAppSemanticAliases({ name: 'Electerm' })).toEqual(
      expect.arrayContaining(['terminal', 'ssh', 'remote', 'electerm', '终端'])
    )
    expect(
      resolveAppSemanticAliases({
        name: 'Windows Terminal',
        bundleId: 'Microsoft.WindowsTerminal_8wekyb3d8bbwe'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell', '终端']))
    expect(
      resolveAppSemanticAliases({
        name: '终端',
        bundleId: 'Microsoft.WindowsTerminal_8wekyb3d8bbwe',
        path: 'C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell', 'command line']))
    expect(
      resolveAppSemanticAliases({
        name: 'PowerShell 7',
        path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell']))
    expect(
      resolveAppSemanticAliases({
        name: 'Git Bash',
        path: 'C:\\Program Files\\Git\\git-bash.exe'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell']))

    // Negative controls: unrelated apps containing "Rio" or "Wave" must never inherit terminal aliases.
    expect(
      resolveAppSemanticAliases({
        name: 'Angry Birds Rio',
        bundleId: 'com.rovio.angrybirdsrio',
        path: '/Applications/Angry Birds Rio.app'
      })
    ).not.toContain('terminal')
    expect(
      resolveAppSemanticAliases({
        name: 'Rio',
        bundleId: 'com.example.rio',
        path: '/Applications/Rio.app'
      })
    ).not.toContain('terminal')
    expect(
      resolveAppSemanticAliases({
        name: 'Wave',
        bundleId: 'com.waveapps.wave',
        path: '/Applications/Wave.app'
      })
    ).not.toContain('terminal')
    expect(
      resolveAppSemanticAliases({
        name: 'Sound Wave',
        bundleId: 'com.audio.soundwave',
        path: '/Applications/Sound Wave.app'
      })
    ).not.toContain('terminal')
    expect(
      resolveAppSemanticAliases({
        name: 'Hello Kitty',
        bundleId: 'com.sanrio.hellokitty',
        path: '/Applications/Hello Kitty.app'
      })
    ).not.toContain('terminal')
    expect(
      resolveAppSemanticAliases({
        name: 'Kitty Terminal',
        path: '/Applications/Kitty Terminal.app'
      })
    ).toEqual(expect.arrayContaining(['terminal', 'shell']))
  })

  it('resolves database, API and DevOps aliases without assigning git to IDEs', () => {
    expect(resolveAppSemanticAliases({ name: 'TablePlus' })).toEqual(
      expect.arrayContaining(['db', 'database', 'sql', '数据库'])
    )
    expect(resolveAppSemanticAliases({ name: 'Apifox' })).toEqual(
      expect.arrayContaining(['api', 'http', '接口'])
    )
    expect(resolveAppSemanticAliases({ name: 'Docker Desktop' })).toEqual(
      expect.arrayContaining(['devops', 'container', 'docker', '容器'])
    )
    expect(resolveAppSemanticAliases({ name: 'Visual Studio Code' })).not.toContain('git')
  })

  it('resolves screenshot, media, archive and transfer aliases', () => {
    expect(resolveAppSemanticAliases({ name: 'Snipaste' })).toEqual(
      expect.arrayContaining(['screenshot', 'capture', 'ocr', '截图'])
    )
    expect(resolveAppSemanticAliases({ name: 'DaVinci Resolve' })).toEqual(
      expect.arrayContaining(['video', 'edit video', '剪辑', '调色'])
    )
    expect(resolveAppSemanticAliases({ name: 'Keka' })).toEqual(
      expect.arrayContaining(['zip', 'archive', 'compress', '解压'])
    )
    expect(resolveAppSemanticAliases({ name: 'FileZilla' })).toEqual(
      expect.arrayContaining(['ftp', 'sftp', 'transfer', '传输'])
    )
  })

  it('resolves security, network, remote and virtualization aliases', () => {
    expect(resolveAppSemanticAliases({ name: '1Password' })).toEqual(
      expect.arrayContaining(['password', 'secret', '2fa', '密码'])
    )
    expect(resolveAppSemanticAliases({ name: 'Tailscale' })).toEqual(
      expect.arrayContaining(['vpn', 'network', 'remote', '远程'])
    )
    expect(resolveAppSemanticAliases({ name: 'Termius' })).toEqual(
      expect.arrayContaining(['terminal', 'ssh', 'remote'])
    )
    expect(resolveAppSemanticAliases({ name: 'Parallels Desktop' })).toEqual(
      expect.arrayContaining(['vm', 'virtual', '虚拟机'])
    )
  })

  it('resolves China-focused browser, cloud and product design apps', () => {
    expect(resolveAppSemanticAliases({ name: '夸克浏览器' })).toEqual(
      expect.arrayContaining(['browser', '浏览器', 'quark'])
    )
    expect(resolveAppSemanticAliases({ name: '阿里云盘' })).toEqual(
      expect.arrayContaining(['cloud', 'drive', '云盘', 'aliyun drive'])
    )
    expect(resolveAppSemanticAliases({ name: '即时设计' })).toEqual(
      expect.arrayContaining(['design', 'prototype', '产品设计', '原型'])
    )
  })

  it('resolves tool-only source aliases for high frequency CoreBox tools', () => {
    const cases = [
      {
        app: {
          name: 'Adobe Photoshop 2026',
          bundleId: 'com.adobe.Photoshop',
          path: '/Applications/Adobe Photoshop 2026.app'
        },
        sourceIds: ['design'],
        aliases: ['design', 'ps', 'photoshop']
      },
      {
        app: {
          name: 'Codex',
          bundleId: 'OpenAI.Codex_2p2nqsd0c76g0',
          launchTarget: 'OpenAI.Codex_2p2nqsd0c76g0!App'
        },
        sourceIds: ['dev'],
        aliases: ['dev', 'codex', 'code']
      },
      {
        app: {
          name: 'Visual Studio Code',
          bundleId: 'com.microsoft.VSCode',
          path: '/Applications/Visual Studio Code.app'
        },
        sourceIds: ['dev'],
        aliases: ['dev', 'vscode', 'code']
      },
      {
        app: { name: '飞书', bundleId: 'com.bytedance.feishu' },
        sourceIds: ['im'],
        aliases: ['im', 'feishu', '飞书']
      },
      {
        app: { name: '微信', bundleId: 'com.tencent.xin' },
        sourceIds: ['im'],
        aliases: ['im', 'wechat', '微信']
      },
      {
        app: { name: 'Telegram', bundleId: 'org.telegram.desktop' },
        sourceIds: ['im'],
        aliases: ['im', 'telegram', 'tg']
      }
    ]

    for (const entry of cases) {
      expect(resolveAppToolSourceIds(entry.app)).toEqual(entry.sourceIds)
      expect(resolveAppSemanticAliases(entry.app)).toEqual(expect.arrayContaining(entry.aliases))
    }

    const summary = getAppToolSourceCatalogSummary()
    const summaryById = new Map(summary.map((entry) => [entry.sourceId, entry]))
    expect(summaryById.get('dev')?.appCount).toBeGreaterThan(50)
    expect(summaryById.get('im')?.appCount).toBeGreaterThan(20)
    expect(summaryById.get('design')?.appCount).toBeGreaterThan(20)
    // Tool source catalog now delegates to the full 500+ entry catalog-core registry.
    expect(resolveAppToolSourceIds({ name: 'Figma', bundleId: 'com.figma.Desktop' })).toEqual([
      'design'
    ])
    expect(
      resolveAppToolSourceIds({ name: 'Cursor', bundleId: 'com.todesktop.230313mzl4w4u92' })
    ).toEqual(['dev'])
    expect(
      resolveAppToolSourceMatches({ name: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' })
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'im',
          label: 'Messaging tools'
        })
      ])
    )
    expect(
      resolveAppToolSourceAliases({ name: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' })
    ).toEqual(expect.arrayContaining(['im', 'chat', 'slack']))
  })

  it('requires token boundaries so short needles cannot attach through substrings', () => {
    const postgres = resolveAppSemanticAliases({
      name: 'Postgres',
      bundleId: 'com.postgresapp.Postgres2',
      path: '/Applications/Postgres.app'
    })
    expect(postgres).not.toContain('telegram')
    expect(postgres).not.toContain('im')
    expect(
      resolveAppToolSourceIds({ name: 'Postgres', path: '/Applications/Postgres.app' })
    ).toEqual([])

    const homeDirApp = resolveAppSemanticAliases({
      name: 'Some Editor',
      path: '/Users/tim/Applications/Some Editor.app'
    })
    expect(homeDirApp).not.toContain('im')
    expect(homeDirApp).not.toContain('聊天')

    expect(
      resolveAppSemanticAliases({ name: 'Telegram', bundleId: 'org.telegram.desktop' })
    ).toEqual(expect.arrayContaining(['im', 'telegram', 'tg']))
    expect(resolveAppSemanticAliases({ name: 'TIM', bundleId: 'com.tencent.tim' })).toEqual(
      expect.arrayContaining(['im', 'tim'])
    )
    expect(resolveAppSemanticAliases({ name: 'UTM', path: '/Applications/UTM.app' })).toEqual(
      expect.arrayContaining(['vm', 'virtual', 'utm'])
    )
  })

  it('derives English plurals with the naive rules', () => {
    expect(expandEnglishPlural('browser')).toEqual(['browser', 'browsers'])
    expect(expandEnglishPlural('inbox')).toEqual(['inbox', 'inboxes'])
    expect(expandEnglishPlural('repository')).toEqual(['repository', 'repositories'])
    expect(expandEnglishPlural('proxy')).toEqual(['proxy', 'proxies'])
    expect(expandEnglishPlural('todo')).toEqual(['todo', 'todos'])
  })

  it('skips aliases that have no natural plural', () => {
    expect(expandEnglishPlural('notes')).toEqual(['notes'])
    expect(expandEnglishPlural('db')).toEqual(['db'])
    expect(expandEnglishPlural('sql')).toEqual(['sql'])
    expect(expandEnglishPlural('security')).toEqual(['security'])
    expect(expandEnglishPlural('edit video')).toEqual(['edit video'])
    expect(expandEnglishPlural('2fa')).toEqual(['2fa'])
    expect(expandEnglishPlural('浏览器')).toEqual(['浏览器'])
  })

  it('resolves plural category aliases next to the singular forms', () => {
    expect(
      resolveAppSemanticAliases({
        name: 'Google Chrome',
        bundleId: 'com.google.Chrome',
        path: '/Applications/Google Chrome.app'
      })
    ).toEqual(expect.arrayContaining(['browser', 'browsers', '浏览器', '上网']))

    expect(resolveAppSemanticAliases({ name: 'iTerm', path: '/Applications/iTerm.app' })).toEqual(
      expect.arrayContaining(['terminal', 'terminals', 'shell', 'shells', 'command line'])
    )

    expect(resolveAppSemanticAliases({ name: 'TablePlus' })).toEqual(
      expect.arrayContaining(['database', 'databases'])
    )
  })

  it('merges derived plurals with the handwritten ones exactly once', () => {
    const wechat = resolveAppSemanticAliases({ name: 'WeChat', bundleId: 'com.tencent.xin' })
    expect(wechat.filter((alias) => alias === 'messages')).toHaveLength(1)
    expect(wechat.filter((alias) => alias === 'chats')).toHaveLength(1)

    const obsidian = resolveAppSemanticAliases({ name: 'Obsidian' })
    expect(obsidian.filter((alias) => alias === 'notes')).toHaveLength(1)
  })

  it('resolves email app aliases without attaching to unrelated names', () => {
    expect(
      resolveAppSemanticAliases({
        name: 'Mail',
        bundleId: 'com.apple.mail',
        path: '/Applications/Mail.app'
      })
    ).toEqual(
      expect.arrayContaining(['email', 'emails', 'mail', 'inbox', 'inboxes', '邮件', 'apple mail'])
    )

    expect(
      resolveAppSemanticAliases({ name: 'Microsoft Outlook', bundleId: 'com.microsoft.Outlook' })
    ).toEqual(expect.arrayContaining(['email', 'mail', '邮箱', 'outlook']))

    const thunderbird = resolveAppSemanticAliases({
      name: 'Thunderbird',
      bundleId: 'org.mozilla.thunderbird'
    })
    expect(thunderbird).toEqual(expect.arrayContaining(['email', 'thunderbird']))
    expect(thunderbird).not.toContain('download')

    expect(resolveAppSemanticAliases({ name: '网易邮箱大师' })).toEqual(
      expect.arrayContaining(['email', '邮件', 'mailmaster'])
    )

    expect(resolveAppSemanticAliases({ name: 'Spark AR Studio' })).not.toContain('email')
  })

  it('resolves download app aliases', () => {
    expect(resolveAppSemanticAliases({ name: 'Motrix', path: '/Applications/Motrix.app' })).toEqual(
      expect.arrayContaining(['download', 'downloads', 'downloader', '下载', 'motrix'])
    )

    expect(resolveAppSemanticAliases({ name: '迅雷', bundleId: 'com.xunlei.download' })).toEqual(
      expect.arrayContaining(['download', '下载', 'thunder', '迅雷'])
    )

    expect(resolveAppSemanticAliases({ name: 'Free Download Manager' })).toEqual(
      expect.arrayContaining(['download', 'downloader', 'free download manager'])
    )
  })

  it('pins the catalog version so stored keywords refresh on the next scan', () => {
    expect(APP_SEMANTIC_ALIAS_CATALOG_VERSION).toBe(6 + APP_PRIOR_CATALOG_VERSION)
    expect(APP_SEMANTIC_ALIAS_CATALOG_VERSION).toBeGreaterThanOrEqual(7)
  })

  it('reflects hot-swapped active catalog packs immediately', () => {
    const builtinPack = createBuiltinAppPriorCatalogPack()
    const customPack: AppPriorCatalogPackV1 = {
      ...builtinPack,
      packId: 'test-hot-swap-v2',
      version: '2026-12.2',
      catalogVersion: builtinPack.catalogVersion + 1,
      entries: [
        ...builtinPack.entries,
        {
          id: 'app.dev.synthetic_hotswap',
          canonicalName: 'Synthetic HotSwap IDE',
          categories: ['dev.ide'],
          identifiers: {
            darwin: { bundleIds: ['com.example.synthetic.hotswap'] },
            commonNeedles: ['synthetic hotswap ide']
          },
          aliases: {
            common: ['hotswapide', 'magic-ide']
          },
          weights: {
            globalBase: 70,
            platforms: { darwin: 80, win32: 80, linux: 80 },
            regions: { GLOBAL: 70 },
            personas: { developer: 90, general: 30 }
          }
        }
      ]
    }

    expect(
      resolveAppSemanticAliases({
        name: 'Synthetic HotSwap IDE',
        bundleId: 'com.example.synthetic.hotswap'
      })
    ).toEqual([])

    replaceActiveAppPriorCatalogRegistry(customPack, 'remote')

    expect(
      resolveAppSemanticAliases({
        name: 'Synthetic HotSwap IDE',
        bundleId: 'com.example.synthetic.hotswap'
      })
    ).toEqual(expect.arrayContaining(['dev', 'ide', 'hotswapide', 'magic-ide']))
    expect(
      resolveAppToolSourceIds({
        name: 'Synthetic HotSwap IDE',
        bundleId: 'com.example.synthetic.hotswap'
      })
    ).toEqual(['dev'])
  })

  it('keeps ambiguous Illustrator away from the AI alias', () => {
    const aliases = resolveAppSemanticAliases({
      name: 'Adobe Illustrator',
      bundleId: 'com.adobe.illustrator'
    })

    expect(aliases).toEqual(expect.arrayContaining(['design', 'illustrator', '矢量']))
    expect(aliases).not.toContain('ai')
  })
})
