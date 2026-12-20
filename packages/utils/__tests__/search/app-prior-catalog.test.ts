import type { AppCatalogMatchInput, AppPriorCatalogEntry, AppPriorCatalogPackV1, UserRankingContext } from '../../search/app-catalog'
import { Buffer } from 'node:buffer'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  APP_CATALOG_CATEGORY_IDS,
  APP_CATALOG_CONTEXT_TAGS,
  APP_CATALOG_PLATFORMS,
  APP_PRIOR_CATALOG_META,
  APP_PRIOR_CATALOG_SCHEMA_VERSION,
  APP_PRIOR_CATALOG_VERSION,
  APP_REGION_BUCKETS,

  AppPriorCatalogRegistry,
  BUILTIN_APP_PRIOR_CATALOG_ENTRIES,
  CATEGORY_ALIAS_MAP,
  countRegionalSignatureApps,
  createBuiltinAppPriorCatalogPack,
  createBuiltinAppPriorCatalogRegistry,
  DISALLOWED_BARE_GENERIC_NEEDLES,
  expandEnglishPlural,
  getActiveAppPriorCatalogRegistry,
  inferPersonaProfile,
  inferRegionMix,
  isSafeAppCatalogNeedle,
  NON_PLURALIZABLE_ALIASES,
  normalizeAppPriorCatalogPack,
  replaceActiveAppPriorCatalogRegistry,
  resetActiveAppPriorCatalogRegistry,
  resolveEffectivePriorScore,
  subscribeAppPriorCatalogChanges,
  USER_PERSONA_IDS,

} from '../../search/app-catalog'

const registry = createBuiltinAppPriorCatalogRegistry()

function sumWeights(record: Record<string, number | undefined>): number {
  return Object.values(record).reduce<number>((sum, val) => sum + (val ?? 0), 0)
}

describe('app-prior-catalog schema, metadata, and packaging integrity', () => {
  it('pins catalog metadata and AppPriorCatalogPackV1 contract fields', () => {
    expect(APP_PRIOR_CATALOG_SCHEMA_VERSION).toBe(1)
    expect(APP_PRIOR_CATALOG_VERSION).toBe(1)
    expect(APP_PRIOR_CATALOG_META).toEqual({
      schemaVersion: 1,
      catalogVersion: 1,
      revision: '2026-12',
      lastReviewedAt: '2026-12-19',
      reviewCycleDays: 30,
      nextReviewDueAt: '2027-01-18',
    })

    const pack = createBuiltinAppPriorCatalogPack()
    expect(pack.contractVersion).toBe(1)
    expect(pack.type).toBe('app-prior-catalog')
    expect(pack.schemaVersion).toBe(1)
    expect(pack.catalogVersion).toBe(1)
    expect(pack.revision).toBe('2026-12')
    expect(pack.lastReviewedAt).toBe('2026-12-19')
    expect(pack.reviewCycleDays).toBe(30)
    expect(pack.nextReviewDueAt).toBe('2027-01-18')
    expect(pack.packId).toBeTruthy()
    expect(pack.version).toBeTruthy()
    expect(pack.createdAt).toBeTruthy()
    expect(pack.entries.length).toBeGreaterThanOrEqual(350)

    // Serialized pack round-trips through strict normalizer and stays within CDN budget.
    const serialized = JSON.stringify(pack)
    const rawBytes = Buffer.byteLength(serialized, 'utf8')
    const gzipBytes = gzipSync(Buffer.from(serialized, 'utf8')).byteLength
    expect(rawBytes).toBeLessThan(512 * 1024)
    expect(gzipBytes).toBeLessThan(64 * 1024)

    const reparsed = normalizeAppPriorCatalogPack(JSON.parse(serialized))
    expect(reparsed).not.toBeNull()
    expect(reparsed?.entries.length).toBe(pack.entries.length)
  })

  it('enforces unique IDs, valid weights (0..100), non-empty identifiers, and safe needles', () => {
    const idSet = new Set<string>()
    const validCategories = new Set<string>(APP_CATALOG_CATEGORY_IDS)
    const validRegions = new Set<string>(APP_REGION_BUCKETS)
    const validPersonas = new Set<string>(USER_PERSONA_IDS)

    for (const entry of BUILTIN_APP_PRIOR_CATALOG_ENTRIES) {
      expect(entry.id).toMatch(/^app\.[a-z0-9_]+\.[a-z0-9_]+$/)
      expect(idSet.has(entry.id)).toBe(false)
      idSet.add(entry.id)

      expect(entry.canonicalName.trim().length).toBeGreaterThan(0)
      expect(entry.categories.length).toBeGreaterThan(0)
      for (const cat of entry.categories) {
        expect(validCategories.has(cat)).toBe(true)
      }

      // Weights in 0..100
      expect(entry.weights.globalBase).toBeGreaterThanOrEqual(0)
      expect(entry.weights.globalBase).toBeLessThanOrEqual(100)

      let hasPositivePlatform = false
      for (const platform of APP_CATALOG_PLATFORMS) {
        const score = entry.weights.platforms[platform]
        if (score !== undefined) {
          expect(score).toBeGreaterThanOrEqual(0)
          expect(score).toBeLessThanOrEqual(100)
          if (score > 0)
            hasPositivePlatform = true
        }
      }
      expect(hasPositivePlatform).toBe(true)

      if (entry.weights.regions) {
        for (const [region, score] of Object.entries(entry.weights.regions)) {
          expect(validRegions.has(region)).toBe(true)
          expect(score).toBeGreaterThanOrEqual(0)
          expect(score).toBeLessThanOrEqual(100)
        }
      }
      if (entry.weights.personas) {
        for (const [persona, score] of Object.entries(entry.weights.personas)) {
          expect(validPersonas.has(persona)).toBe(true)
          expect(score).toBeGreaterThanOrEqual(0)
          expect(score).toBeLessThanOrEqual(100)
        }
      }

      // At least one identifier must be configured
      const id = entry.identifiers
      const identifierCount
        = (id.darwin?.bundleIds?.length ?? 0)
          + (id.darwin?.appNames?.length ?? 0)
          + (id.win32?.aumids?.length ?? 0)
          + (id.win32?.executables?.length ?? 0)
          + (id.win32?.shortcutNames?.length ?? 0)
          + (id.linux?.desktopIds?.length ?? 0)
          + (id.linux?.binaries?.length ?? 0)
          + (id.commonNeedles?.length ?? 0)
      expect(identifierCount).toBeGreaterThan(0)

      // Disallowed bare generic single-token needles must never appear in commonNeedles
      for (const needle of id.commonNeedles ?? []) {
        expect(isSafeAppCatalogNeedle(needle)).toBe(true)
        expect(DISALLOWED_BARE_GENERIC_NEEDLES.has(needle.trim().toLowerCase())).toBe(false)
      }
    }

    // Validate replacedBy references exist
    for (const entry of BUILTIN_APP_PRIOR_CATALOG_ENTRIES) {
      if (entry.replacedBy) {
        expect(idSet.has(entry.replacedBy)).toBe(true)
      }
    }

    // Every entry must self-match cleanly with zero self-exclusion or cross-entry hijacking
    for (const entry of BUILTIN_APP_PRIOR_CATALOG_ENTRIES) {
      const sampleInput: AppCatalogMatchInput = {
        name: entry.canonicalName,
        bundleId: entry.identifiers.darwin?.bundleIds?.[0],
        aumid: entry.identifiers.win32?.aumids?.[0],
        desktopId: entry.identifiers.linux?.desktopIds?.[0],
        path: entry.identifiers.darwin?.appNames?.[0]
          ? `/Applications/${entry.identifiers.darwin.appNames[0]}`
          : entry.identifiers.win32?.executables?.[0]
            ? `C:\\Apps\\${entry.identifiers.win32.executables[0]}`
            : entry.identifiers.linux?.binaries?.[0]
              ? `/usr/bin/${entry.identifiers.linux.binaries[0]}`
              : undefined,
      }
      const matched = registry.resolveMatch(sampleInput)
      expect(matched?.entry.id, `Self-match failed for ${entry.id}`).toBe(entry.id)
    }
  })

  it('keeps NON_PLURALIZABLE_ALIASES free of structural skips (no trailing-s words)', () => {
    for (const word of NON_PLURALIZABLE_ALIASES) {
      expect(word).toMatch(/^[a-z]+$/)
      expect(word.length).toBeGreaterThan(2)
      expect(word.endsWith('s')).toBe(false)
    }
  })

  it('has broad coverage across all platforms, regions, personas, and context tags', () => {
    const stats = registry.getStats()
    expect(stats.totalEntries).toBeGreaterThanOrEqual(350)
    expect(stats.byPlatform.darwin).toBeGreaterThanOrEqual(250)
    expect(stats.byPlatform.win32).toBeGreaterThanOrEqual(250)
    expect(stats.byPlatform.linux).toBeGreaterThanOrEqual(150)

    const coveredTags = new Set<string>()
    for (const entry of BUILTIN_APP_PRIOR_CATALOG_ENTRIES) {
      for (const tag of entry.contextTags ?? []) coveredTags.add(tag)
    }
    for (const tag of APP_CATALOG_CONTEXT_TAGS) {
      expect(coveredTags.has(tag)).toBe(true)
    }
  })

  it('contains zero runtime dependencies outside search-charset.ts', () => {
    const catalogRoot = path.resolve(__dirname, '../../search/app-catalog')
    const collectTsFiles = (dir: string): string[] => {
      const files: string[] = []
      for (const dirent of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, dirent.name)
        if (dirent.isDirectory()) {
          files.push(...collectTsFiles(full))
        }
        else if (dirent.name.endsWith('.ts')) {
          files.push(full)
        }
      }
      return files
    }

    const fromSpecifierRegex = /\bfrom\s+['"]([^'"]+)['"]/g
    for (const file of collectTsFiles(catalogRoot)) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(fromSpecifierRegex)) {
        const specifier = match[1]!
        const isAllowed
          = specifier.startsWith('./')
            || specifier === '../types'
            || specifier === '../search-charset'
        expect(isAllowed, `Disallowed import "${specifier}" in ${file}`).toBe(true)
      }
    }
  })
})

describe('pluralization and localized category vocabulary', () => {
  it('derives English plurals and respects structural skips', () => {
    expect(expandEnglishPlural('browser')).toEqual(['browser', 'browsers'])
    expect(expandEnglishPlural('inbox')).toEqual(['inbox', 'inboxes'])
    expect(expandEnglishPlural('repository')).toEqual(['repository', 'repositories'])
    expect(expandEnglishPlural('proxy')).toEqual(['proxy', 'proxies'])
    expect(expandEnglishPlural('todo')).toEqual(['todo', 'todos'])

    expect(expandEnglishPlural('notes')).toEqual(['notes'])
    expect(expandEnglishPlural('db')).toEqual(['db'])
    expect(expandEnglishPlural('sql')).toEqual(['sql'])
    expect(expandEnglishPlural('security')).toEqual(['security'])
    expect(expandEnglishPlural('edit video')).toEqual(['edit video'])
    expect(expandEnglishPlural('2fa')).toEqual(['2fa'])
    expect(expandEnglishPlural('浏览器')).toEqual(['浏览器'])
  })

  it('provides localized vocabulary (en/zh/ja/ko) for every AppCatalogCategoryId', () => {
    for (const category of APP_CATALOG_CATEGORY_IDS) {
      const aliases = CATEGORY_ALIAS_MAP[category]
      expect(aliases.length, `Missing aliases for category ${category}`).toBeGreaterThan(0)
    }

    // Japanese and Korean category aliases resolve cleanly
    expect(registry.resolveAliases({ name: 'Google Chrome', bundleId: 'com.google.Chrome' })).toEqual(
      expect.arrayContaining(['browser', 'browsers', '浏览器', 'ブラウザ', '브라우저']),
    )
    expect(registry.resolveAliases({ name: 'LINE', bundleId: 'jp.naver.line.mac' })).toEqual(
      expect.arrayContaining(['im', 'chat', 'チャット', '메신저', 'ライン', '라인']),
    )
  })

  it('merges derived plurals with handwritten plurals without duplicates', () => {
    const wechat = registry.resolveAliases({ name: 'WeChat', bundleId: 'com.tencent.xin' })
    expect(wechat.filter(a => a === 'messages')).toHaveLength(1)
    expect(wechat.filter(a => a === 'chats')).toHaveLength(1)

    const obsidian = registry.resolveAliases({ name: 'Obsidian' })
    expect(obsidian.filter(a => a === 'notes')).toHaveLength(1)
  })
})

describe('zero vocabulary/alias loss vs legacy app-semantic-catalog.ts', () => {
  const legacyCases: Array<{
    label: string
    input: AppCatalogMatchInput
    requiredAliases: readonly string[]
  }> = [
    {
      label: 'WeChat',
      input: { name: '微信', bundleId: 'com.tencent.xin' },
      requiredAliases: ['im', 'chat', 'chats', 'messenger', 'messengers', 'message', 'messages', '即时通讯', '聊天', '通讯', 'wechat', 'weixin', 'wx', '微信'],
    },
    {
      label: 'WeCom',
      input: { name: '企业微信', bundleId: 'com.tencent.wework' },
      requiredAliases: ['im', 'chat', '即时通讯', '聊天', 'wecom', 'wxwork', '企业微信'],
    },
    {
      label: 'Feishu',
      input: { name: '飞书', bundleId: 'com.bytedance.feishu' },
      requiredAliases: ['im', 'chat', 'office', 'work', 'document', 'documents', 'docs', '办公', '文档', 'feishu', 'lark', '飞书'],
    },
    {
      label: 'DingTalk',
      input: { name: '钉钉', bundleId: 'com.alibaba.dingtalk' },
      requiredAliases: ['im', 'chat', 'meeting', 'meetings', 'meet', 'conference', 'conferences', 'video meeting', '会议', '视频会议', '开会', 'dingtalk', 'ding', '钉钉'],
    },
    {
      label: 'Telegram',
      input: { name: 'Telegram', bundleId: 'org.telegram.desktop' },
      requiredAliases: ['im', 'chat', 'telegram', 'tg'],
    },
    {
      label: 'WhatsApp',
      input: { name: 'WhatsApp' },
      requiredAliases: ['im', 'chat', 'whatsapp'],
    },
    {
      label: 'Discord',
      input: { name: 'Discord' },
      requiredAliases: ['im', 'chat', 'discord'],
    },
    {
      label: 'Slack',
      input: { name: 'Slack' },
      requiredAliases: ['im', 'chat', 'slack'],
    },
    {
      label: 'QQ',
      input: { name: 'QQ', bundleId: 'com.tencent.qq' },
      requiredAliases: ['im', 'chat', 'qq'],
    },
    {
      label: 'TIM',
      input: { name: 'TIM', bundleId: 'com.tencent.tim' },
      requiredAliases: ['im', 'chat', 'tim'],
    },
    {
      label: 'Adobe Photoshop',
      input: { name: 'Adobe Photoshop 2026', bundleId: 'com.adobe.Photoshop' },
      requiredAliases: ['design', 'designs', 'designer', 'designers', 'creative', 'graphics', 'image', 'images', '设计', '作图', 'photoshop', 'adobe photoshop', 'ps', '修图'],
    },
    {
      label: 'Adobe Illustrator',
      input: { name: 'Adobe Illustrator', bundleId: 'com.adobe.illustrator' },
      requiredAliases: ['design', 'creative', 'graphics', '设计', 'illustrator', '矢量'],
    },
    {
      label: 'Figma',
      input: { name: 'Figma' },
      requiredAliases: ['design', '设计', 'figma', 'ui', 'ux'],
    },
    {
      label: 'Sketch',
      input: { name: 'Sketch' },
      requiredAliases: ['design', '设计', 'sketch', 'ui', 'ux'],
    },
    {
      label: 'Affinity Designer',
      input: { name: 'Affinity Designer' },
      requiredAliases: ['design', '设计', 'affinity designer'],
    },
    {
      label: 'Blender',
      input: { name: 'Blender' },
      requiredAliases: ['design', '设计', 'blender', '3d', 'modeling', '建模'],
    },
    {
      label: 'Canva',
      input: { name: 'Canva' },
      requiredAliases: ['design', '设计', 'canva'],
    },
    {
      label: 'MasterGo',
      input: { name: 'MasterGo' },
      requiredAliases: ['design', 'prototype', 'prototypes', 'wireframe', 'wireframes', 'product design', '产品设计', '原型', 'mastergo'],
    },
    {
      label: 'JS.Design',
      input: { name: '即时设计' },
      requiredAliases: ['design', 'prototype', '产品设计', '原型', '即时设计'],
    },
    {
      label: 'Pixso',
      input: { name: 'Pixso' },
      requiredAliases: ['design', 'prototype', '产品设计', '原型', 'pixso'],
    },
    {
      label: 'Modao',
      input: { name: '墨刀' },
      requiredAliases: ['design', 'prototype', '产品设计', '原型', '墨刀'],
    },
    {
      label: 'Lanhu',
      input: { name: '蓝湖' },
      requiredAliases: ['design', 'prototype', '产品设计', '原型', '蓝湖'],
    },
    {
      label: 'VS Code',
      input: { name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' },
      requiredAliases: ['dev', 'develop', 'developer', 'developers', 'code', 'coding', 'ide', '开发', '编程', 'vscode', 'vsc', 'vs code', 'visual studio code'],
    },
    {
      label: 'Codex',
      input: { name: 'Codex', bundleId: 'OpenAI.Codex_2p2nqsd0c76g0', launchTarget: 'OpenAI.Codex_2p2nqsd0c76g0!App' },
      requiredAliases: ['dev', 'code', 'codex', 'openai codex', 'agent'],
    },
    {
      label: 'Cursor',
      input: { name: 'Cursor' },
      requiredAliases: ['dev', 'code', 'cursor'],
    },
    {
      label: 'Windsurf',
      input: { name: 'Windsurf' },
      requiredAliases: ['dev', 'code', 'windsurf'],
    },
    {
      label: 'IntelliJ IDEA',
      input: { name: 'IntelliJ IDEA', bundleId: 'com.jetbrains.intellij' },
      requiredAliases: ['dev', 'ide', 'jetbrains', 'intellij'],
    },
    {
      label: 'WebStorm',
      input: { name: 'WebStorm' },
      requiredAliases: ['dev', 'ide', 'jetbrains', 'webstorm'],
    },
    {
      label: 'PyCharm',
      input: { name: 'PyCharm' },
      requiredAliases: ['dev', 'ide', 'jetbrains', 'pycharm'],
    },
    {
      label: 'GoLand',
      input: { name: 'GoLand' },
      requiredAliases: ['dev', 'ide', 'jetbrains', 'goland'],
    },
    {
      label: 'CLion',
      input: { name: 'CLion' },
      requiredAliases: ['dev', 'ide', 'jetbrains', 'clion'],
    },
    {
      label: 'RubyMine',
      input: { name: 'RubyMine' },
      requiredAliases: ['dev', 'ide', 'jetbrains', 'rubymine'],
    },
    {
      label: 'PhpStorm',
      input: { name: 'PhpStorm' },
      requiredAliases: ['dev', 'ide', 'jetbrains', 'phpstorm'],
    },
    {
      label: 'Xcode',
      input: { name: 'Xcode', bundleId: 'com.apple.dt.Xcode' },
      requiredAliases: ['dev', 'ide', 'xcode', 'ios dev', 'apple dev'],
    },
    {
      label: 'Terminals (Ghostty, iTerm2, Warp, WezTerm, Kitty, Alacritty, Rio, Wave, cmux, Tabby, Hyper, Windows Terminal, PowerShell, Git Bash, Command Prompt)',
      input: { name: 'Ghostty' },
      requiredAliases: ['dev', 'terminal', 'terminals', 'shell', 'shells', 'cli', 'console', 'consoles', 'term', 'command line', '终端', '命令行'],
    },
    {
      label: 'Orca',
      input: { name: 'Orca' },
      requiredAliases: ['dev', 'developer', 'orca', 'worktree', 'workspace', 'ai tool', '智能工具'],
    },
    {
      label: 'Apifox',
      input: { name: 'Apifox' },
      requiredAliases: ['dev', 'api', 'http', 'request', 'requests', 'rest', '接口', '调试', 'apifox'],
    },
    {
      label: 'Postman',
      input: { name: 'Postman' },
      requiredAliases: ['dev', 'api', 'http', '接口', 'postman'],
    },
    {
      label: 'Insomnia',
      input: { name: 'Insomnia' },
      requiredAliases: ['dev', 'api', 'insomnia'],
    },
    {
      label: 'Hoppscotch',
      input: { name: 'Hoppscotch' },
      requiredAliases: ['dev', 'api', 'hoppscotch'],
    },
    {
      label: 'TablePlus',
      input: { name: 'TablePlus' },
      requiredAliases: ['dev', 'db', 'database', 'databases', 'sql', '数据库', 'tableplus'],
    },
    {
      label: 'DBeaver',
      input: { name: 'DBeaver' },
      requiredAliases: ['dev', 'db', 'database', 'sql', 'dbeaver'],
    },
    {
      label: 'DataGrip',
      input: { name: 'DataGrip' },
      requiredAliases: ['dev', 'db', 'database', 'sql', 'datagrip'],
    },
    {
      label: 'Navicat',
      input: { name: 'Navicat' },
      requiredAliases: ['dev', 'db', 'database', 'sql', 'navicat'],
    },
    {
      label: 'Docker Desktop',
      input: { name: 'Docker Desktop' },
      requiredAliases: ['dev', 'devops', 'infra', 'container', 'containers', 'docker', 'k8s', 'kubernetes', '运维', '容器'],
    },
    {
      label: 'OrbStack',
      input: { name: 'OrbStack' },
      requiredAliases: ['dev', 'devops', 'container', 'orbstack'],
    },
    {
      label: 'Lens',
      input: { name: 'Lens' },
      requiredAliases: ['dev', 'devops', 'k8s', 'lens', 'kubernetes lens'],
    },
    {
      label: 'GitHub Desktop',
      input: { name: 'GitHub Desktop' },
      requiredAliases: ['git', 'repo', 'repos', 'repository', 'repositories', 'github', '代码仓库', '仓库', 'github desktop'],
    },
    {
      label: 'Sourcetree',
      input: { name: 'Sourcetree' },
      requiredAliases: ['git', 'repo', 'sourcetree'],
    },
    {
      label: 'GitKraken',
      input: { name: 'GitKraken' },
      requiredAliases: ['git', 'repo', 'gitkraken'],
    },
    {
      label: 'Tower',
      input: { name: 'Tower', path: '/Applications/Tower.app' },
      requiredAliases: ['git', 'repo', 'tower'],
    },
    {
      label: 'Fork',
      input: { name: 'Fork', path: '/Applications/Fork.app' },
      requiredAliases: ['git', 'repo', 'fork'],
    },
    {
      label: 'FinalShell',
      input: { name: 'FinalShell' },
      requiredAliases: ['dev', 'terminal', 'remote', 'ssh', 'rdp', '远程', 'finalshell'],
    },
    {
      label: 'MobaXterm',
      input: { name: 'MobaXterm' },
      requiredAliases: ['dev', 'terminal', 'remote', 'ssh', 'mobaxterm'],
    },
    {
      label: 'WindTerm',
      input: { name: 'WindTerm' },
      requiredAliases: ['dev', 'terminal', 'remote', 'ssh', 'windterm', '终端'],
    },
    {
      label: 'Electerm',
      input: { name: 'Electerm' },
      requiredAliases: ['dev', 'terminal', 'remote', 'ssh', 'electerm', '终端'],
    },
    {
      label: 'Xshell',
      input: { name: 'Xshell' },
      requiredAliases: ['terminal', 'remote', 'ssh', 'xshell'],
    },
    {
      label: 'Xftp',
      input: { name: 'Xftp' },
      requiredAliases: ['ftp', 'sftp', 'transfer', 'transfers', 'file transfer', '传输', '文件传输', 'remote', 'xftp'],
    },
    {
      label: 'Termius',
      input: { name: 'Termius' },
      requiredAliases: ['terminal', 'remote', 'ssh', 'termius'],
    },
    {
      label: 'Royal TSX',
      input: { name: 'Royal TSX' },
      requiredAliases: ['remote', 'ssh', 'rdp', 'royal tsx'],
    },
    {
      label: 'Microsoft Remote Desktop',
      input: { name: 'Microsoft Remote Desktop' },
      requiredAliases: ['remote', 'rdp', 'remote desktop'],
    },
    {
      label: 'ChatGPT',
      input: { name: 'ChatGPT', bundleId: 'com.openai.chatgpt' },
      requiredAliases: ['ai', 'agent', 'agents', 'chatbot', 'chatbots', 'llm', 'assistant', 'assistants', '智能', '助手', 'chatgpt', 'openai'],
    },
    {
      label: 'Claude',
      input: { name: 'Claude' },
      requiredAliases: ['ai', 'llm', 'claude', 'anthropic'],
    },
    {
      label: 'Gemini',
      input: { name: 'Google Gemini' },
      requiredAliases: ['ai', 'llm', 'gemini'],
    },
    {
      label: 'Perplexity',
      input: { name: 'Perplexity' },
      requiredAliases: ['ai', 'llm', 'perplexity'],
    },
    {
      label: 'DeepSeek',
      input: { name: 'DeepSeek' },
      requiredAliases: ['ai', 'llm', 'deepseek', '深度求索'],
    },
    {
      label: 'Kimi',
      input: { name: 'Kimi' },
      requiredAliases: ['ai', 'llm', 'kimi', 'moonshot'],
    },
    {
      label: 'Doubao',
      input: { name: '豆包' },
      requiredAliases: ['ai', 'llm', 'doubao', '豆包'],
    },
    {
      label: 'Tongyi Qianwen',
      input: { name: '通义千问' },
      requiredAliases: ['ai', 'llm', 'tongyi', 'qwen', '通义千问'],
    },
    {
      label: 'Ollama',
      input: { name: 'Ollama' },
      requiredAliases: ['ai', 'llm', 'ollama', 'local llm', '本地模型'],
    },
    {
      label: 'LM Studio',
      input: { name: 'LM Studio' },
      requiredAliases: ['ai', 'llm', 'lm studio', 'local llm', '本地模型'],
    },
    {
      label: 'WPS',
      input: { name: 'WPS Office' },
      requiredAliases: ['office', 'document', '办公', 'wps'],
    },
    {
      label: 'Word',
      input: { name: 'Microsoft Word' },
      requiredAliases: ['office', 'word', 'doc', 'docx'],
    },
    {
      label: 'Excel',
      input: { name: 'Microsoft Excel' },
      requiredAliases: ['office', 'excel', 'xls', 'xlsx', 'sheet', 'spreadsheet', '表格'],
    },
    {
      label: 'PowerPoint',
      input: { name: 'Microsoft PowerPoint' },
      requiredAliases: ['office', 'powerpoint', 'ppt', 'slides', '幻灯片'],
    },
    {
      label: 'Pages',
      input: { name: 'Pages', bundleId: 'com.apple.Pages', path: '/Applications/Pages.app' },
      requiredAliases: ['office', 'pages'],
    },
    {
      label: 'Numbers',
      input: { name: 'Numbers', bundleId: 'com.apple.Numbers', path: '/Applications/Numbers.app' },
      requiredAliases: ['office', 'numbers', 'spreadsheet', '表格'],
    },
    {
      label: 'Keynote',
      input: { name: 'Keynote', bundleId: 'com.apple.Keynote', path: '/Applications/Keynote.app' },
      requiredAliases: ['office', 'keynote', 'slides', '幻灯片'],
    },
    {
      label: 'Notion',
      input: { name: 'Notion' },
      requiredAliases: ['office', 'notes', 'note', 'memo', 'memos', '笔记', '备忘录', 'notion', 'knowledge base'],
    },
    {
      label: 'Linear',
      input: { name: 'Linear' },
      requiredAliases: ['pm', 'task', 'tasks', 'todo', 'todos', 'kanban', 'project', 'projects', '项目', '任务', '待办', 'linear'],
    },
    {
      label: 'Jira',
      input: { name: 'Jira' },
      requiredAliases: ['pm', 'task', 'jira'],
    },
    {
      label: 'Trello',
      input: { name: 'Trello' },
      requiredAliases: ['pm', 'task', 'trello'],
    },
    {
      label: 'Asana',
      input: { name: 'Asana' },
      requiredAliases: ['pm', 'task', 'asana'],
    },
    {
      label: 'Things',
      input: { name: 'Things', path: '/Applications/Things.app' },
      requiredAliases: ['pm', 'task', 'things'],
    },
    {
      label: 'Todoist',
      input: { name: 'Todoist' },
      requiredAliases: ['pm', 'task', 'todoist'],
    },
    {
      label: 'Microsoft To Do',
      input: { name: 'Microsoft To Do' },
      requiredAliases: ['pm', 'task', 'microsoft to do'],
    },
    {
      label: 'TickTick',
      input: { name: '滴答清单' },
      requiredAliases: ['pm', 'task', 'ticktick', '滴答清单'],
    },
    {
      label: 'Chrome',
      input: { name: 'Google Chrome', bundleId: 'com.google.Chrome' },
      requiredAliases: ['browser', 'browsers', 'web', 'internet', '浏览器', '网页', '上网', 'chrome'],
    },
    {
      label: 'Edge',
      input: { name: 'Microsoft Edge' },
      requiredAliases: ['browser', 'browsers', 'edge'],
    },
    {
      label: 'Safari',
      input: { name: 'Safari', bundleId: 'com.apple.Safari' },
      requiredAliases: ['browser', 'safari'],
    },
    {
      label: 'Firefox',
      input: { name: 'Firefox' },
      requiredAliases: ['browser', 'firefox'],
    },
    {
      label: 'Arc',
      input: { name: 'Arc', bundleId: 'company.thebrowser.Browser', path: '/Applications/Arc.app' },
      requiredAliases: ['browser', 'arc'],
    },
    {
      label: 'Brave',
      input: { name: 'Brave Browser', bundleId: 'com.brave.Browser' },
      requiredAliases: ['browser', 'brave'],
    },
    {
      label: 'Quark Browser',
      input: { name: '夸克浏览器' },
      requiredAliases: ['browser', '浏览器', 'quark', '夸克'],
    },
    {
      label: '360 Browser',
      input: { name: '360浏览器' },
      requiredAliases: ['browser', '360 browser', '360浏览器'],
    },
    {
      label: 'QQ Browser',
      input: { name: 'QQ浏览器' },
      requiredAliases: ['browser', 'qq browser', 'qq浏览器'],
    },
    {
      label: 'Sogou Browser',
      input: { name: '搜狗浏览器' },
      requiredAliases: ['browser', 'sogou', '搜狗浏览器'],
    },
    {
      label: 'Obsidian',
      input: { name: 'Obsidian' },
      requiredAliases: ['notes', 'note', '笔记', 'obsidian', 'markdown', 'md'],
    },
    {
      label: 'OneNote',
      input: { name: 'OneNote' },
      requiredAliases: ['notes', 'onenote'],
    },
    {
      label: 'Zoom',
      input: { name: 'Zoom' },
      requiredAliases: ['meeting', 'conference', '会议', 'zoom'],
    },
    {
      label: 'Teams',
      input: { name: 'Microsoft Teams' },
      requiredAliases: ['im', 'chat', 'meeting', 'teams'],
    },
    {
      label: 'Tencent Meeting',
      input: { name: '腾讯会议' },
      requiredAliases: ['meeting', 'tencent meeting', 'voov', '腾讯会议'],
    },
    {
      label: 'OneDrive',
      input: { name: 'OneDrive' },
      requiredAliases: ['cloud', 'drive', 'drives', 'sync', 'storage', '云盘', '网盘', '同步', 'onedrive'],
    },
    {
      label: 'Dropbox',
      input: { name: 'Dropbox' },
      requiredAliases: ['cloud', 'drive', 'dropbox'],
    },
    {
      label: 'Google Drive',
      input: { name: 'Google Drive' },
      requiredAliases: ['cloud', 'drive', 'google drive'],
    },
    {
      label: 'Baidu Netdisk',
      input: { name: '百度网盘' },
      requiredAliases: ['cloud', 'drive', '百度网盘', 'baidu netdisk'],
    },
    {
      label: 'Aliyun Drive',
      input: { name: '阿里云盘' },
      requiredAliases: ['cloud', 'drive', '云盘', '阿里云盘', 'aliyun drive'],
    },
    {
      label: 'Quark Drive',
      input: { name: '夸克网盘' },
      requiredAliases: ['cloud', 'drive', '夸克网盘', 'quark drive'],
    },
    {
      label: 'Jianguoyun',
      input: { name: '坚果云' },
      requiredAliases: ['cloud', 'drive', '坚果云', 'jianguoyun'],
    },
    {
      label: 'Snipaste',
      input: { name: 'Snipaste' },
      requiredAliases: ['screenshot', 'screenshots', 'capture', 'ocr', 'screen', 'screens', 'recording', 'recordings', '截图', '录屏', '识别', 'snipaste'],
    },
    {
      label: 'Shottr',
      input: { name: 'Shottr' },
      requiredAliases: ['screenshot', 'shottr'],
    },
    {
      label: 'CleanShot',
      input: { name: 'CleanShot X' },
      requiredAliases: ['screenshot', 'cleanshot'],
    },
    {
      label: 'Xnip',
      input: { name: 'Xnip' },
      requiredAliases: ['screenshot', 'xnip'],
    },
    {
      label: 'ShareX',
      input: { name: 'ShareX' },
      requiredAliases: ['screenshot', 'sharex'],
    },
    {
      label: 'OBS Studio',
      input: { name: 'OBS Studio' },
      requiredAliases: ['screenshot', 'video', 'videos', 'audio', 'music', 'player', 'players', 'media', 'movie', 'movies', 'edit video', 'obs', 'streaming'],
    },
    {
      label: 'Kap',
      input: { name: 'Kap', path: '/Applications/Kap.app' },
      requiredAliases: ['screenshot', 'kap'],
    },
    {
      label: 'Screen Studio',
      input: { name: 'Screen Studio' },
      requiredAliases: ['screenshot', 'screen studio'],
    },
    {
      label: 'VLC',
      input: { name: 'VLC' },
      requiredAliases: ['video', 'audio', 'player', 'media', '播放器', 'vlc'],
    },
    {
      label: 'IINA',
      input: { name: 'IINA' },
      requiredAliases: ['video', 'player', 'iina'],
    },
    {
      label: 'QuickTime',
      input: { name: 'QuickTime Player' },
      requiredAliases: ['video', 'player', 'quicktime'],
    },
    {
      label: 'NetEase Music',
      input: { name: '网易云音乐' },
      requiredAliases: ['music', 'audio', 'netease music', '网易云音乐'],
    },
    {
      label: 'Spotify',
      input: { name: 'Spotify' },
      requiredAliases: ['music', 'audio', 'spotify'],
    },
    {
      label: 'Apple Music',
      input: { name: 'Apple Music', path: '/System/Applications/Music.app' },
      requiredAliases: ['music', 'apple music'],
    },
    {
      label: 'CapCut / Jianying',
      input: { name: '剪映专业版' },
      requiredAliases: ['video', 'edit video', 'capcut', '剪映'],
    },
    {
      label: 'Premiere',
      input: { name: 'Adobe Premiere Pro' },
      requiredAliases: ['video', 'edit video', 'premiere', 'pr', '剪辑'],
    },
    {
      label: 'Final Cut Pro',
      input: { name: 'Final Cut Pro' },
      requiredAliases: ['video', 'edit video', 'final cut pro', 'fcp', '剪辑'],
    },
    {
      label: 'DaVinci Resolve',
      input: { name: 'DaVinci Resolve' },
      requiredAliases: ['video', 'edit video', 'davinci resolve', 'resolve', '剪辑', '调色'],
    },
    {
      label: 'Audition',
      input: { name: 'Adobe Audition' },
      requiredAliases: ['audio', 'audition', 'au', '音频编辑'],
    },
    {
      label: 'Keka',
      input: { name: 'Keka' },
      requiredAliases: ['zip', 'archive', 'archives', 'compress', 'extract', '压缩', '解压', 'keka'],
    },
    {
      label: 'The Unarchiver',
      input: { name: 'The Unarchiver' },
      requiredAliases: ['zip', 'archive', 'the unarchiver'],
    },
    {
      label: 'WinRAR',
      input: { name: 'WinRAR' },
      requiredAliases: ['zip', 'archive', 'winrar', 'rar'],
    },
    {
      label: '7-Zip',
      input: { name: '7-Zip' },
      requiredAliases: ['zip', 'archive', '7zip', '7-zip'],
    },
    {
      label: 'Bandizip',
      input: { name: 'Bandizip' },
      requiredAliases: ['zip', 'archive', 'bandizip'],
    },
    {
      label: 'FileZilla',
      input: { name: 'FileZilla' },
      requiredAliases: ['ftp', 'sftp', 'transfer', 'file transfer', '传输', 'filezilla'],
    },
    {
      label: 'Transmit',
      input: { name: 'Transmit', path: '/Applications/Transmit.app' },
      requiredAliases: ['ftp', 'sftp', 'transmit'],
    },
    {
      label: 'Cyberduck',
      input: { name: 'Cyberduck' },
      requiredAliases: ['ftp', 'sftp', 'cyberduck'],
    },
    {
      label: '1Password',
      input: { name: '1Password' },
      requiredAliases: ['password', 'passwords', 'secret', 'secrets', '2fa', 'auth', 'security', '密码', '验证器', '安全', '1password'],
    },
    {
      label: 'Bitwarden',
      input: { name: 'Bitwarden' },
      requiredAliases: ['password', 'security', 'bitwarden'],
    },
    {
      label: 'KeePassXC',
      input: { name: 'KeePassXC' },
      requiredAliases: ['password', 'security', 'keepassxc'],
    },
    {
      label: 'Authy',
      input: { name: 'Authy' },
      requiredAliases: ['2fa', 'auth', 'authy'],
    },
    {
      label: 'Authenticator',
      input: { name: 'Authenticator' },
      requiredAliases: ['2fa', 'auth', 'authenticator'],
    },
    {
      label: 'Tailscale',
      input: { name: 'Tailscale' },
      requiredAliases: ['vpn', 'proxy', 'proxies', 'network', 'networks', '网络', '代理', 'remote', '远程', 'tailscale'],
    },
    {
      label: 'WireGuard',
      input: { name: 'WireGuard' },
      requiredAliases: ['vpn', 'network', 'wireguard'],
    },
    {
      label: 'Clash',
      input: { name: 'Clash Verge' },
      requiredAliases: ['vpn', 'proxy', 'clash'],
    },
    {
      label: 'Surge',
      input: { name: 'Surge' },
      requiredAliases: ['vpn', 'proxy', 'surge'],
    },
    {
      label: 'Parallels',
      input: { name: 'Parallels Desktop' },
      requiredAliases: ['vm', 'virtual', 'virtualization', '虚拟机', 'parallels'],
    },
    {
      label: 'VMware',
      input: { name: 'VMware Fusion' },
      requiredAliases: ['vm', 'virtual', 'vmware'],
    },
    {
      label: 'VirtualBox',
      input: { name: 'VirtualBox' },
      requiredAliases: ['vm', 'virtual', 'virtualbox'],
    },
    {
      label: 'UTM',
      input: { name: 'UTM', path: '/Applications/UTM.app' },
      requiredAliases: ['vm', 'virtual', 'utm'],
    },
    {
      label: 'Apple Mail (bundleId)',
      input: { name: 'Mail', bundleId: 'com.apple.mail', path: '/System/Applications/Mail.app' },
      requiredAliases: ['email', 'emails', 'mail', 'inbox', 'inboxes', '邮件', '邮箱', 'apple mail'],
    },
    {
      label: 'Apple Mail (basename fallback)',
      input: { name: 'Mail', path: '/System/Applications/Mail.app' },
      requiredAliases: ['email', 'emails', 'mail', 'inbox', 'inboxes', '邮件', '邮箱'],
    },
    {
      label: 'Outlook',
      input: { name: 'Microsoft Outlook', bundleId: 'com.microsoft.Outlook' },
      requiredAliases: ['email', 'mail', '邮箱', 'outlook'],
    },
    {
      label: 'Thunderbird',
      input: { name: 'Thunderbird', bundleId: 'org.mozilla.thunderbird' },
      requiredAliases: ['email', 'thunderbird'],
    },
    {
      label: 'Spark Mail',
      input: { name: 'Spark Desktop', bundleId: 'com.readdle.smartemail-Mac' },
      requiredAliases: ['email', 'spark'],
    },
    {
      label: 'Foxmail',
      input: { name: 'Foxmail' },
      requiredAliases: ['email', 'foxmail'],
    },
    {
      label: 'MailMaster',
      input: { name: '网易邮箱大师' },
      requiredAliases: ['email', '邮件', 'mailmaster', '网易邮箱大师'],
    },
    {
      label: 'Motrix',
      input: { name: 'Motrix', path: '/Applications/Motrix.app' },
      requiredAliases: ['download', 'downloads', 'downloader', 'downloaders', '下载', '下载器', 'motrix'],
    },
    {
      label: 'Aria2',
      input: { name: 'Aria2' },
      requiredAliases: ['download', 'aria2'],
    },
    {
      label: 'Xunlei / Thunder',
      input: { name: '迅雷', bundleId: 'com.xunlei.download' },
      requiredAliases: ['download', '下载', 'thunder', '迅雷'],
    },
    {
      label: 'Free Download Manager',
      input: { name: 'Free Download Manager' },
      requiredAliases: ['download', 'downloader', 'free download manager'],
    },
    {
      label: 'Folx',
      input: { name: 'Folx' },
      requiredAliases: ['download', 'folx'],
    },
  ]

  it('preserves 100% of legacy aliases across all migrated catalog apps', () => {
    for (const tc of legacyCases) {
      const aliases = registry.resolveAliases(tc.input)
      expect(aliases, `Missing aliases for ${tc.label}`).toEqual(
        expect.arrayContaining([...tc.requiredAliases]),
      )
    }
  })

  it('preserves tool-source mappings and boundary exclusions', () => {
    expect(registry.resolveToolSourceIds({ name: 'Adobe Photoshop 2026', bundleId: 'com.adobe.Photoshop' })).toEqual(['design'])
    expect(registry.resolveToolSourceIds({ name: 'Codex', bundleId: 'OpenAI.Codex_2p2nqsd0c76g0' })).toEqual(['dev'])
    expect(registry.resolveToolSourceIds({ name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' })).toEqual(['dev'])
    expect(registry.resolveToolSourceIds({ name: '飞书', bundleId: 'com.bytedance.feishu' })).toEqual(['im'])
    expect(registry.resolveToolSourceIds({ name: '微信', bundleId: 'com.tencent.xin' })).toEqual(['im'])
    expect(registry.resolveToolSourceIds({ name: 'Telegram', bundleId: 'org.telegram.desktop' })).toEqual(['im'])

    // Boundary exclusions
    expect(registry.resolveAliases({ name: 'Visual Studio Code' })).not.toContain('git')
    expect(
      registry.resolveAliases({ name: 'Adobe Illustrator', bundleId: 'com.adobe.illustrator' }),
    ).not.toContain('ai')
    expect(
      registry.resolveAliases({ name: 'Thunderbird', bundleId: 'org.mozilla.thunderbird' }),
    ).not.toContain('download')
  })
})

describe('3-tier safe identity matcher and negative controls', () => {
  it('matches across macOS, Windows, and Linux strong IDs and binaries', () => {
    // Tier 1 macOS bundleId prefix
    const warp = registry.resolveMatch(
      { name: 'Warp', bundleId: 'dev.warp.Warp-Stable', path: '/Applications/Warp.app' },
      'darwin',
    )
    expect(warp?.entry.id).toBe('app.dev.warp')
    expect(warp?.tier).toBe('tier1-strong-id')

    // Tier 1 Windows AUMID + Tier 2 .exe
    const wt = registry.resolveMatch(
      {
        name: '终端',
        bundleId: 'Microsoft.WindowsTerminal_8wekyb3d8bbwe',
        path: 'C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
      },
      'win32',
    )
    expect(wt?.entry.id).toBe('app.dev.windows_terminal')
    expect(wt?.tier).toBe('tier1-strong-id')

    // Tier 2 WeChat 4.0 Weixin.exe rename
    const weixin = registry.resolveMatch(
      { name: 'WeChat', path: 'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe' },
      'win32',
    )
    expect(weixin?.entry.id).toBe('app.im.wechat')
    expect(weixin?.tier).toBe('tier2-platform-binary')

    // Tier 1 Linux desktopId & Tier 2 Linux binary
    const konsole = registry.resolveMatch(
      { name: 'Konsole', desktopId: 'org.kde.konsole.desktop', path: '/usr/bin/konsole' },
      'linux',
    )
    expect(konsole?.entry.id).toBe('app.dev.konsole')
    expect(konsole?.tier).toBe('tier1-strong-id')

    const flatpakFirefox = registry.resolveMatch(
      { name: 'Firefox', path: '/var/lib/flatpak/exports/share/applications/org.mozilla.firefox.desktop' },
      'linux',
    )
    expect(flatpakFirefox?.entry.id).toBe('app.browser.firefox')
    expect(flatpakFirefox?.tier).toBe('tier1-strong-id')

    // Terminal variants from legacy tests
    expect(
      registry.resolveAliases({ name: 'Rio', bundleId: 'com.raphaelamorim.rio', path: '/Applications/Rio.app' }),
    ).toEqual(expect.arrayContaining(['terminal', 'shell', '终端']))
    expect(
      registry.resolveAliases({ name: 'Wave', bundleId: 'dev.commandline.waveterm', path: '/Applications/Wave.app' }),
    ).toEqual(expect.arrayContaining(['terminal', 'shell', '终端']))
    expect(
      registry.resolveAliases({ name: 'kitty', bundleId: 'net.kovidgoyal.kitty', path: '/Applications/kitty.app' }),
    ).toEqual(expect.arrayContaining(['terminal', 'shell', '终端']))
    expect(registry.resolveAliases({ name: 'Kitty Terminal', path: '/Applications/Kitty Terminal.app' })).toEqual(
      expect.arrayContaining(['terminal', 'shell']),
    )
    expect(registry.resolveAliases({ name: 'PowerShell 7', path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' })).toEqual(
      expect.arrayContaining(['terminal', 'shell']),
    )
    expect(registry.resolveAliases({ name: 'Git Bash', path: 'C:\\Program Files\\Git\\git-bash.exe' })).toEqual(
      expect.arrayContaining(['terminal', 'shell']),
    )
  })

  it('rejects negative controls without false matches or directory/description leaks', () => {
    const negatives: AppCatalogMatchInput[] = [
      {
        name: 'Cloudflare WARP',
        bundleId: 'com.cloudflare.1dot1dot1dot1.macos',
        path: '/Applications/Cloudflare WARP.app',
      },
      {
        name: 'Spark AR Studio',
        bundleId: 'com.facebook.sparkarstudio',
        path: '/Applications/Spark AR Studio.app',
      },
      {
        name: 'Mailchimp',
        bundleId: 'com.mailchimp.desktop',
        path: '/Applications/Mailchimp.app',
      },
      {
        name: 'Angry Birds Rio',
        bundleId: 'com.rovio.angrybirdsrio',
        path: '/Applications/Angry Birds Rio.app',
      },
      {
        name: 'Rio',
        bundleId: 'com.example.rio',
        path: '/Applications/Rio.app',
      },
      {
        name: 'Wave',
        bundleId: 'com.waveapps.wave',
        path: '/Applications/Wave.app',
      },
      {
        name: 'Sound Wave',
        bundleId: 'com.audio.soundwave',
        path: '/Applications/Sound Wave.app',
      },
      {
        name: 'Hello Kitty',
        bundleId: 'com.sanrio.hellokitty',
        path: '/Applications/Hello Kitty.app',
      },
      {
        name: 'HyperX NGENUITY',
        path: 'C:\\Program Files\\HyperX\\NGENUITY.exe',
      },
      {
        name: 'HyperX',
        path: '/Applications/HyperX.app',
      },
      {
        name: 'MyApp',
        path: '/Users/tim/MyApp.app',
      },
      {
        name: 'Some Editor',
        path: '/Users/tim/Applications/Some Editor.app',
      },
      {
        name: 'Postgres',
        bundleId: 'com.postgresapp.Postgres2',
        path: '/Applications/Postgres.app',
      },
      {
        name: 'Unrelated App',
        description: 'Better than Slack, Telegram, WeChat, Visual Studio Code, and Figma',
      },
    ]

    for (const input of negatives) {
      expect(registry.resolveMatch(input), `Unexpected match for ${input.name}`).toBeNull()
      expect(registry.resolveAliases(input), `Unexpected aliases for ${input.name}`).toEqual([])
    }
  })

  it('matches recommendation contextTags consistently', () => {
    expect(registry.matchesContextTag({ name: 'Google Chrome', bundleId: 'com.google.Chrome' }, 'browser')).toBe(true)
    expect(registry.matchesContextTag({ name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' }, 'vscode')).toBe(true)
    expect(registry.matchesContextTag({ name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' }, 'ide')).toBe(true)
    expect(registry.matchesContextTag({ name: 'iTerm', bundleId: 'com.googlecode.iterm2' }, 'terminal')).toBe(true)
    expect(registry.matchesContextTag({ name: 'Postman' }, 'apiClient')).toBe(true)
    expect(registry.matchesContextTag({ name: 'Figma' }, 'image')).toBe(true)
    expect(registry.matchesContextTag({ name: 'Finder', bundleId: 'com.apple.finder' }, 'fileManager')).toBe(true)
    expect(registry.matchesContextTag({ name: 'Motrix' }, 'downloadTool')).toBe(true)
    expect(registry.matchesContextTag({ name: 'WeChat', bundleId: 'com.tencent.xinWeChat' }, 'collaborationChat')).toBe(true)
    expect(registry.matchesContextTag({ name: 'Spotify' }, 'entertainment')).toBe(true)
  })
})

describe('effective prior score formula and regional/persona/platform differentiation', () => {
  it('computes the exact PRD §6.1 formula and enforces bounds and kill switches', () => {
    const sample: AppPriorCatalogEntry = {
      id: 'app.test.sample',
      canonicalName: 'Sample',
      categories: ['im'],
      identifiers: { commonNeedles: ['sample app'] },
      aliases: { common: ['sample'] },
      weights: {
        globalBase: 80,
        platforms: { darwin: 100, win32: 50, linux: 0 },
        regions: { GLOBAL: 40, CN: 90 },
        personas: { general: 60, developer: 100 },
      },
    }

    // 0.30*80 + 0.15*100 + 0.30*90 + 0.25*100 = 24 + 15 + 27 + 25 = 91
    expect(
      resolveEffectivePriorScore(sample, {
        platform: 'darwin',
        regions: { CN: 1 },
        personas: { developer: 1 },
      }),
    ).toBe(91)

    // Fallback to GLOBAL (40) and general (60) on win32:
    // 0.30*80 + 0.15*50 + 0.30*40 + 0.25*60 = 24 + 7.5 + 12 + 15 = 58.5
    expect(
      resolveEffectivePriorScore(sample, {
        platform: 'win32',
        regions: { JP: 1 },
        personas: { designer: 1 },
      }),
    ).toBe(58.5)

    // Platform explicitly 0 -> 0
    expect(
      resolveEffectivePriorScore(sample, {
        platform: 'linux',
        regions: { CN: 1 },
        personas: { developer: 1 },
      }),
    ).toBe(0)

    // Kill switch priorEnabled: false -> 0
    expect(
      resolveEffectivePriorScore(sample, {
        platform: 'darwin',
        regions: { CN: 1 },
        personas: { developer: 1 },
        priorEnabled: false,
      }),
    ).toBe(0)
  })

  it('produces intuitive regional, persona, and OS differentiation', () => {
    const cnGeneralMac: UserRankingContext = {
      platform: 'darwin',
      regions: { CN: 1 },
      personas: { general: 1 },
    }
    const wechatCn = registry.resolvePriorScore({ name: 'WeChat', bundleId: 'com.tencent.xinWeChat' }, cnGeneralMac)
    const qqCn = registry.resolvePriorScore({ name: 'QQ', bundleId: 'com.tencent.qq' }, cnGeneralMac)
    const wpsCn = registry.resolvePriorScore({ name: 'WPS Office' }, cnGeneralMac)
    const whatsappCn = registry.resolvePriorScore({ name: 'WhatsApp' }, cnGeneralMac)
    const slackCn = registry.resolvePriorScore({ name: 'Slack' }, cnGeneralMac)
    expect(wechatCn).toBeGreaterThan(whatsappCn + 25)
    expect(wechatCn).toBeGreaterThan(slackCn + 25)
    expect(qqCn).toBeGreaterThan(whatsappCn + 15)
    expect(wpsCn).toBeGreaterThan(whatsappCn + 15)

    const usDevMac: UserRankingContext = {
      platform: 'darwin',
      regions: { US_GLOBAL: 1 },
      personas: { developer: 1 },
    }
    const slackUsDev = registry.resolvePriorScore({ name: 'Slack' }, usDevMac)
    const vscodeUsDev = registry.resolvePriorScore({ name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' }, usDevMac)
    const cursorUsDev = registry.resolvePriorScore({ name: 'Cursor' }, usDevMac)
    const wechatUsDev = registry.resolvePriorScore({ name: 'WeChat', bundleId: 'com.tencent.xinWeChat' }, usDevMac)
    const qqUsDev = registry.resolvePriorScore({ name: 'QQ', bundleId: 'com.tencent.qq' }, usDevMac)
    expect(slackUsDev).toBeGreaterThan(wechatUsDev + 25)
    expect(vscodeUsDev).toBeGreaterThan(wechatUsDev + 30)
    expect(cursorUsDev).toBeGreaterThan(qqUsDev + 35)

    const usDesignerMac: UserRankingContext = {
      platform: 'darwin',
      regions: { US_GLOBAL: 1 },
      personas: { designer: 1 },
    }
    const figmaDesign = registry.resolvePriorScore({ name: 'Figma' }, usDesignerMac)
    const psDesign = registry.resolvePriorScore({ name: 'Adobe Photoshop', bundleId: 'com.adobe.Photoshop' }, usDesignerMac)
    const fontBookDesign = registry.resolvePriorScore({ name: 'Font Book', bundleId: 'com.apple.FontBook' }, usDesignerMac)
    const vlcDesign = registry.resolvePriorScore({ name: 'VLC' }, usDesignerMac)
    expect(figmaDesign).toBeGreaterThan(fontBookDesign + 45)
    expect(psDesign).toBeGreaterThan(fontBookDesign + 45)
    expect(figmaDesign).toBeGreaterThan(vlcDesign + 15)

    // JP: LINE
    const jpGeneral: UserRankingContext = { platform: 'darwin', regions: { JP: 1 }, personas: { general: 1 } }
    const lineJp = registry.resolvePriorScore({ name: 'LINE', bundleId: 'jp.naver.line.mac' }, jpGeneral)
    const kakaoJp = registry.resolvePriorScore({ name: 'KakaoTalk', bundleId: 'com.kakao.KakaoTalkMac' }, jpGeneral)
    expect(lineJp).toBeGreaterThan(75)
    expect(lineJp).toBeGreaterThan(kakaoJp + 20)

    // KR: KakaoTalk & Bandizip
    const krGeneralWin: UserRankingContext = { platform: 'win32', regions: { KR: 1 }, personas: { general: 1 } }
    const kakaoKr = registry.resolvePriorScore({ name: 'KakaoTalk', path: 'C:\\Program Files\\Kakao\\KakaoTalk.exe' }, krGeneralWin)
    const bandizipKr = registry.resolvePriorScore({ name: 'Bandizip', path: 'C:\\Program Files\\Bandizip\\Bandizip.exe' }, krGeneralWin)
    const qqKr = registry.resolvePriorScore({ name: 'QQ', path: 'C:\\Program Files\\Tencent\\QQ\\QQ.exe' }, krGeneralWin)
    expect(kakaoKr).toBeGreaterThan(75)
    expect(bandizipKr).toBeGreaterThan(70)
    expect(kakaoKr).toBeGreaterThan(qqKr + 20)

    // win32 native utilities: Everything, 7-Zip, PotPlayer
    const winCnGeneral: UserRankingContext = { platform: 'win32', regions: { CN: 1 }, personas: { general: 1 } }
    expect(registry.resolvePriorScore({ name: 'Everything', path: 'C:\\Program Files\\Everything\\Everything.exe' }, winCnGeneral)).toBeGreaterThan(75)
    expect(registry.resolvePriorScore({ name: '7-Zip', path: 'C:\\Program Files\\7-Zip\\7zFM.exe' }, winCnGeneral)).toBeGreaterThan(75)
    expect(registry.resolvePriorScore({ name: 'PotPlayer', path: 'C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe' }, winCnGeneral)).toBeGreaterThan(75)
    expect(registry.resolvePriorScore({ name: 'PotPlayer' }, { platform: 'darwin', regions: { CN: 1 }, personas: { general: 1 } })).toBe(0)

    // linux native apps: Konsole, GIMP, LibreOffice; Photoshop disabled on linux
    const linuxUsDev: UserRankingContext = { platform: 'linux', regions: { US_GLOBAL: 1 }, personas: { developer: 1 } }
    expect(registry.resolvePriorScore({ name: 'Konsole', desktopId: 'org.kde.konsole' }, linuxUsDev)).toBeGreaterThan(75)
    expect(registry.resolvePriorScore({ name: 'GIMP', desktopId: 'org.gimp.GIMP' }, { platform: 'linux', regions: { US_GLOBAL: 1 }, personas: { designer: 1 } })).toBeGreaterThan(70)
    expect(registry.resolvePriorScore({ name: 'LibreOffice', desktopId: 'org.libreoffice.LibreOffice' }, { platform: 'linux', regions: { EU: 1 }, personas: { general: 1 } })).toBeGreaterThan(75)
    expect(registry.resolvePriorScore({ name: 'Adobe Photoshop' }, linuxUsDev)).toBe(0)
  })
})

describe('region and persona inference', () => {
  it('infers region mixes accurately including English-UI China devs and overseas dual-region users', () => {
    // Explicit override always wins
    expect(inferRegionMix({ explicitRegion: 'JP', countryCode: 'US', timeZone: 'America/New_York' })).toEqual({ JP: 1 })

    // Chinese developer with English macOS UI in Asia/Shanghai + CN country code
    const enCnDev = inferRegionMix({
      countryCode: 'CN',
      timeZone: 'Asia/Shanghai',
      locale: 'en-US',
    })
    expect(enCnDev).toEqual({ CN: 1 })

    // English UI in Asia/Shanghai without countryCode still resolves CN
    expect(inferRegionMix({ timeZone: 'Asia/Shanghai', locale: 'en-US' })).toEqual({ CN: 1 })

    // Overseas Chinese in US with CN signature apps installed (WeChat + Feishu + WPS)
    const cnApps = [
      registry.getEntryById('app.im.wechat')!,
      registry.getEntryById('app.im.feishu')!,
      registry.getEntryById('app.office.wps')!,
      registry.getEntryById('app.browser.chrome')!,
      registry.getEntryById('app.dev.vscode')!,
    ]
    const sigCounts = countRegionalSignatureApps(cnApps)
    expect(sigCounts.CN).toBe(3)

    const overseasMix = inferRegionMix({
      countryCode: 'US',
      timeZone: 'America/Los_Angeles',
      locale: 'en-US',
      installedRegionalAppCounts: sigCounts,
    })
    expect(overseasMix.US_GLOBAL).toBeGreaterThan(0.6)
    expect(overseasMix.CN).toBeGreaterThanOrEqual(0.25)
    expect(sumWeights(overseasMix)).toBeCloseTo(1, 5)

    // Other markets & empty fallback
    expect(inferRegionMix({ countryCode: 'JP' })).toEqual({ JP: 1 })
    expect(inferRegionMix({ timeZone: 'Asia/Seoul' })).toEqual({ KR: 1 })
    expect(inferRegionMix({ locale: 'zh-TW' })).toEqual({ HK_TW: 1 })
    expect(inferRegionMix({ countryCode: 'DE' })).toEqual({ EU: 1 })
    expect(inferRegionMix({})).toEqual({ GLOBAL: 1 })
  })

  it('infers multi-role persona profiles without letting ubiquitous general apps dominate', () => {
    const pick = (...ids: string[]) => ids.map(id => registry.getEntryById(id)!)

    // Ubiquitous general apps only -> falls back to general: 1.0
    const generalProfile = inferPersonaProfile(
      pick('app.browser.chrome', 'app.im.wechat', 'app.system.finder', 'app.system.calculator', 'app.office.apple_notes'),
    )
    expect(generalProfile.primaryPersona).toBe('general')
    expect(generalProfile.weights).toEqual({ general: 1 })

    // Developer stack (even alongside Chrome & WeChat) -> developer
    const devProfile = inferPersonaProfile(
      pick(
        'app.browser.chrome',
        'app.im.wechat',
        'app.dev.vscode',
        'app.dev.cursor',
        'app.dev.iterm2',
        'app.dev.docker',
        'app.dev.postman',
        'app.dev.tableplus',
      ),
    )
    expect(devProfile.mode).toBe('auto')
    expect(devProfile.primaryPersona).toBe('developer')
    expect(devProfile.weights.developer).toBeGreaterThan(0.7)
    expect(sumWeights(devProfile.weights)).toBeCloseTo(1, 4)

    // Designer stack -> designer
    const designerProfile = inferPersonaProfile(
      pick(
        'app.browser.chrome',
        'app.design.figma',
        'app.design.photoshop',
        'app.design.illustrator',
        'app.design.sketch',
        'app.design.blender',
      ),
    )
    expect(designerProfile.primaryPersona).toBe('designer')
    expect(designerProfile.weights.designer).toBeGreaterThan(0.45)
    expect(sumWeights(designerProfile.weights)).toBeCloseTo(1, 4)

    // Usage evolution: Xcode + VS Code installed (unlaunched), Figma + Photoshop heavily used -> designer wins
    const usageDriven = inferPersonaProfile(
      pick('app.dev.xcode', 'app.dev.vscode', 'app.design.figma', 'app.design.photoshop'),
      { 'app.design.figma': 25, 'app.design.photoshop': 18 },
    )
    expect(usageDriven.primaryPersona).toBe('designer')

    // Explicit override: 1 persona -> 0.85 / 0.15; 2 personas -> 0.425 / 0.425 / 0.15
    const explicitSingle = inferPersonaProfile([], null, ['developer'])
    expect(explicitSingle.mode).toBe('explicit')
    expect(explicitSingle.weights).toEqual({ developer: 0.85, general: 0.15 })

    const explicitDual = inferPersonaProfile([], null, ['developer', 'designer'])
    expect(explicitDual.mode).toBe('explicit')
    expect(explicitDual.weights).toEqual({ developer: 0.425, designer: 0.425, general: 0.15 })
    expect(sumWeights(explicitDual.weights)).toBeCloseTo(1, 5)
  })
})

describe('active registry hot-swap, subscriber isolation, and fail-closed pack normalization', () => {
  afterEach(() => {
    resetActiveAppPriorCatalogRegistry()
  })

  it('atomically hot-swaps the active registry and notifies subscribers', () => {
    const events: Array<{ prev: number, next: number, source: string, packId: string }> = []
    const faulty = vi.fn(() => {
      throw new Error('listener boom')
    })
    const unsubscribeFaulty = subscribeAppPriorCatalogChanges(faulty)
    const unsubscribe = subscribeAppPriorCatalogChanges((event) => {
      events.push({
        prev: event.previousMeta.catalogVersion,
        next: event.nextMeta.catalogVersion,
        source: event.source,
        packId: event.packId,
      })
    })

    const builtin = getActiveAppPriorCatalogRegistry()
    expect(builtin.meta.catalogVersion).toBe(APP_PRIOR_CATALOG_VERSION)

    const updatedPack: AppPriorCatalogPackV1 = {
      ...createBuiltinAppPriorCatalogPack(),
      packId: 'remote-app-prior-v2',
      version: '2027-01.2',
      catalogVersion: 2,
      revision: '2027-01',
      entries: [
        ...BUILTIN_APP_PRIOR_CATALOG_ENTRIES,
        {
          id: 'app.ai.hot_updated_demo',
          canonicalName: 'HotUpdatedAI',
          categories: ['ai.assistant'],
          identifiers: { commonNeedles: ['hotupdatedai'] },
          aliases: { common: ['hotupdatedai'] },
          weights: {
            globalBase: 90,
            platforms: { darwin: 95, win32: 95, linux: 95 },
            regions: { GLOBAL: 90 },
            personas: { general: 90 },
          },
        },
      ],
    }

    replaceActiveAppPriorCatalogRegistry(updatedPack, 'remote')
    expect(faulty).toHaveBeenCalledTimes(1)
    expect(events).toEqual([
      { prev: 1, next: 2, source: 'remote', packId: 'remote-app-prior-v2' },
    ])
    expect(getActiveAppPriorCatalogRegistry().meta.catalogVersion).toBe(2)
    expect(
      getActiveAppPriorCatalogRegistry().resolveMatch({ name: 'HotUpdatedAI' })?.entry.id,
    ).toBe('app.ai.hot_updated_demo')

    unsubscribe()
    unsubscribeFaulty()
    resetActiveAppPriorCatalogRegistry()
    expect(events).toHaveLength(1)
    expect(getActiveAppPriorCatalogRegistry().meta.catalogVersion).toBe(1)
  })

  it('rejects malformed or incompatible packs fail-closed', () => {
    expect(normalizeAppPriorCatalogPack(null)).toBeNull()
    expect(normalizeAppPriorCatalogPack({})).toBeNull()
    expect(
      normalizeAppPriorCatalogPack({
        ...createBuiltinAppPriorCatalogPack(),
        contractVersion: 2,
      }),
    ).toBeNull()
    expect(
      normalizeAppPriorCatalogPack({
        ...createBuiltinAppPriorCatalogPack(),
        type: 'wrong-type',
      }),
    ).toBeNull()
    expect(
      normalizeAppPriorCatalogPack({
        ...createBuiltinAppPriorCatalogPack(),
        entries: [],
      }),
    ).toBeNull()
  })

  it('constructs custom AppPriorCatalogRegistry instances cleanly', () => {
    const custom = new AppPriorCatalogRegistry(createBuiltinAppPriorCatalogPack())
    expect(custom.entries.length).toBe(BUILTIN_APP_PRIOR_CATALOG_ENTRIES.length)
  })
})
