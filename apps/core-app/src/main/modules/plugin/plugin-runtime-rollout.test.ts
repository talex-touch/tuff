import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { shouldInstallPluginRuntimeServiceByDefault } from './plugin-runtime-rollout'

const workspaceRoot = path.resolve(__dirname, '../../../../../..')
const pluginsRoot = path.join(workspaceRoot, 'plugins')

/**
 * The preludes this suite scans for privileged APIs.
 *
 * It used to be exported from plugin-runtime-rollout.ts and read as a production gate, which
 * nothing consulted (#536). It is a test inventory, so it lives with the test; adding a name
 * here opts a prelude into being scanned, not into the runtime.
 */
const COMPATIBLE_OFFICIAL_PRELUDES = Object.freeze([
  'clipboard-history',
  'json-formatter',
  'touch-ai-sessions',
  'touch-api-lens',
  'touch-batch-rename',
  'touch-browser-bookmarks',
  'touch-browser-data',
  'touch-browser-open',
  'touch-calc-pad',
  'touch-color-studio',
  'touch-cron-craft',
  'touch-dev-toolbox',
  'touch-dev-utils',
  'touch-diagram-sketch',
  'touch-dictation',
  'touch-docs-atlas',
  'touch-emoji-symbols',
  'touch-hosts',
  'touch-image',
  'touch-intelligence',
  'touch-markdown-craft',
  'touch-music',
  'touch-orca',
  'touch-pomodoro-zen',
  'touch-quick-actions',
  'touch-quickops',
  'touch-regex-lab',
  'touch-snipaste',
  'touch-snippets',
  'touch-svg-craft',
  'touch-system-actions',
  'touch-text-tools',
  'touch-totp-vault',
  'touch-translation',
  'touch-vscode-projects',
  'touch-window-manager',
  'touch-window-presets',
  'touch-workspace-scripts',
  'touch-world-time'
] as const)

const EXPECTED_UNMIGRATED = Object.freeze({})

interface OfficialManifest {
  build?: { index?: { entry?: unknown } }
  main?: unknown
  name?: unknown
  permissions?: { required?: unknown; optional?: unknown }
}

function readOfficialManifests(): Map<string, OfficialManifest> {
  return new Map(
    fs
      .readdirSync(pluginsRoot)
      .flatMap((directory) => {
        const manifestPath = path.join(pluginsRoot, directory, 'manifest.json')
        if (!fs.existsSync(manifestPath)) return []
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as OfficialManifest
        return typeof manifest.name === 'string' ? [[manifest.name, manifest] as const] : []
      })
      .sort(([left], [right]) => left.localeCompare(right))
  )
}

function officialManifestNames(): string[] {
  return [...readOfficialManifests().keys()]
}

describe('plugin runtime production rollout gate', () => {
  it('enables the production default only after all 39 manifested activations are compatible', () => {
    const official = officialManifestNames()
    const compatible = new Set<string>(COMPATIBLE_OFFICIAL_PRELUDES)
    const unmigrated = official.filter((name) => !compatible.has(name))

    expect(official).toHaveLength(39)
    // The inventory used to be compared against a hardcoded copy of itself here, which was
    // already a tautology when both lived in production. Now that the list is this file's own
    // constant, the meaningful direction is the other one: every plugin on disk must be in it,
    // which `unmigrated` asserts below, and nothing may be in it that is not on disk.
    expect([...COMPATIBLE_OFFICIAL_PRELUDES].sort()).toEqual([...official].sort())
    expect(unmigrated).toEqual(Object.keys(EXPECTED_UNMIGRATED).sort())
    expect(unmigrated).toHaveLength(0)
    expect(shouldInstallPluginRuntimeServiceByDefault()).toBe(true)
  })

  it('requires every official plugin directory to ship a manifest and keeps touch-music off legacy preload.js', () => {
    const directories = fs
      .readdirSync(pluginsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
    const manifestless = directories.filter(
      (name) => !fs.existsSync(path.join(pluginsRoot, name, 'manifest.json'))
    )
    expect(manifestless).toEqual([])
    expect(fs.existsSync(path.join(pluginsRoot, 'touch-music', 'manifest.json'))).toBe(true)
    expect(fs.existsSync(path.join(pluginsRoot, 'touch-music', 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(pluginsRoot, 'touch-music', 'preload.js'))).toBe(false)
  })

  it('requires clipboard-history canonical build input and declared root scripts for Batch A', () => {
    const manifests = readOfficialManifests()
    const clipboardManifest = manifests.get('clipboard-history')
    expect(clipboardManifest?.main).toBeUndefined()
    expect(clipboardManifest?.build?.index?.entry).toBe('index/main.ts')
    const clipboardPrelude = fs.readFileSync(
      path.join(pluginsRoot, 'clipboard-history', 'index', 'main.ts'),
      'utf8'
    )
    expect(clipboardPrelude).toContain('clipboard-quick-browse')
    expect(clipboardPrelude).toContain('onFeatureTriggered')
    expect(clipboardPrelude).toContain('onItemAction')
    expect(clipboardPrelude).toContain('cjsModule.exports = pluginLifecycle')

    for (const name of [
      'touch-batch-rename',
      'touch-browser-bookmarks',
      'touch-browser-data',
      'touch-browser-open',
      'touch-dev-toolbox',
      'touch-dev-utils',
      'touch-dictation',
      'touch-emoji-symbols',
      'touch-image',
      'touch-quick-actions',
      'touch-quickops',
      'touch-snipaste',
      'touch-snippets',
      'touch-system-actions',
      'touch-text-tools',
      'touch-window-manager',
      'touch-window-presets',
      'touch-workspace-scripts'
    ]) {
      expect(manifests.get(name)?.main).toBe('index.js')
      expect(fs.existsSync(path.join(pluginsRoot, name, 'index.js'))).toBe(true)
    }
  })

  it('keeps migrated scripts free of child-side privileged or test-only surfaces', () => {
    const forbidden = [
      /\b__test\b/,
      /\bfetch\s*\(/,
      /(?:^|[^.\w])process\s*(?:\.|\[)/m,
      /\btypeof\s+process\b/,
      /(?:^|[^.\w])require\s*\(/m,
      /\bnode:(?:fs(?:\/promises)?|child_process|sqlite|worker_threads)\b/,
      /\belectron\b/
    ]
    for (const name of COMPATIBLE_OFFICIAL_PRELUDES) {
      const sourcePath =
        name === 'clipboard-history'
          ? path.join(pluginsRoot, name, 'index', 'main.ts')
          : path.join(pluginsRoot, name, 'index.js')
      const source = fs.readFileSync(sourcePath, 'utf8')
      for (const pattern of forbidden) expect(source).not.toMatch(pattern)
    }

    const intelligenceSource = fs.readFileSync(
      path.join(pluginsRoot, 'touch-intelligence', 'index.js'),
      'utf8'
    )
    expect(intelligenceSource).not.toMatch(/\btouchChannel\b/)
    expect(intelligenceSource).not.toMatch(/\bpermission\s*\.\s*request\s*\(/)
  })

  it('declares every capability permission used by compatible Preludes', () => {
    const manifests = readOfficialManifests()
    for (const name of [
      'touch-batch-rename',
      'touch-browser-bookmarks',
      'touch-dev-toolbox',
      'touch-snippets'
    ]) {
      const permissions = manifests.get(name)?.permissions
      const declared = [
        ...(Array.isArray(permissions?.required) ? permissions.required : []),
        ...(Array.isArray(permissions?.optional) ? permissions.optional : [])
      ]
      expect(declared, `${name} must explicitly declare storage.plugin`).toContain('storage.plugin')
    }

    const browserData = manifests.get('touch-browser-data')?.permissions
    const browserDataPermissions = [
      ...(Array.isArray(browserData?.required) ? browserData.required : []),
      ...(Array.isArray(browserData?.optional) ? browserData.optional : [])
    ]
    expect(browserDataPermissions).toEqual(
      expect.arrayContaining(['fs.read', 'fs.index', 'search.root-results'])
    )

    const imageTools = manifests.get('touch-image')?.permissions
    const imageToolsPermissions = [
      ...(Array.isArray(imageTools?.required) ? imageTools.required : []),
      ...(Array.isArray(imageTools?.optional) ? imageTools.optional : [])
    ]
    expect(imageToolsPermissions).toEqual(
      expect.arrayContaining(['fs.read', 'fs.write', 'search.root-results'])
    )

    const browserOpen = manifests.get('touch-browser-open')?.permissions
    const browserOpenPermissions = [
      ...(Array.isArray(browserOpen?.required) ? browserOpen.required : []),
      ...(Array.isArray(browserOpen?.optional) ? browserOpen.optional : [])
    ]
    expect(browserOpenPermissions).toEqual(
      expect.arrayContaining([
        'storage.plugin',
        'system.shell',
        'network.internet',
        'clipboard.write',
        'search.root-results'
      ])
    )

    const intelligence = manifests.get('touch-intelligence')?.permissions
    const intelligencePermissions = [
      ...(Array.isArray(intelligence?.required) ? intelligence.required : []),
      ...(Array.isArray(intelligence?.optional) ? intelligence.optional : [])
    ]
    expect(intelligencePermissions).toEqual(
      expect.arrayContaining([
        'intelligence.basic',
        'intelligence.context',
        'search.root-results',
        'storage.plugin',
        'clipboard.write'
      ])
    )

    const translation = manifests.get('touch-translation')?.permissions
    const translationPermissions = [
      ...(Array.isArray(translation?.required) ? translation.required : []),
      ...(Array.isArray(translation?.optional) ? translation.optional : [])
    ]
    expect(translationPermissions).toEqual(
      expect.arrayContaining([
        'network.internet',
        'intelligence.basic',
        'storage.plugin',
        'clipboard.write'
      ])
    )
    expect(translationPermissions).not.toEqual(
      expect.arrayContaining(['window.create', 'clipboard.read'])
    )

    const snippets = manifests.get('touch-snippets')?.permissions
    const snippetPermissions = [
      ...(Array.isArray(snippets?.required) ? snippets.required : []),
      ...(Array.isArray(snippets?.optional) ? snippets.optional : [])
    ]
    expect(snippetPermissions).toContain('network.internet')

    const quickOps = manifests.get('touch-quickops')?.permissions
    const quickOpsPermissions = [
      ...(Array.isArray(quickOps?.required) ? quickOps.required : []),
      ...(Array.isArray(quickOps?.optional) ? quickOps.optional : [])
    ]
    expect(quickOpsPermissions).toContain('storage.shared')

    const quickActions = manifests.get('touch-quick-actions')?.permissions
    const quickActionPermissions = [
      ...(Array.isArray(quickActions?.required) ? quickActions.required : []),
      ...(Array.isArray(quickActions?.optional) ? quickActions.optional : [])
    ]
    expect(quickActionPermissions).toContain('system.shell')

    const snipaste = manifests.get('touch-snipaste')?.permissions
    const snipastePermissions = [
      ...(Array.isArray(snipaste?.required) ? snipaste.required : []),
      ...(Array.isArray(snipaste?.optional) ? snipaste.optional : [])
    ]
    expect(snipastePermissions).toContain('system.shell')

    const windowManager = manifests.get('touch-window-manager')?.permissions
    const windowManagerPermissions = [
      ...(Array.isArray(windowManager?.required) ? windowManager.required : []),
      ...(Array.isArray(windowManager?.optional) ? windowManager.optional : [])
    ]
    expect(windowManagerPermissions).toContain('system.shell')

    const windowPresets = manifests.get('touch-window-presets')?.permissions
    const windowPresetPermissions = [
      ...(Array.isArray(windowPresets?.required) ? windowPresets.required : []),
      ...(Array.isArray(windowPresets?.optional) ? windowPresets.optional : [])
    ]
    expect(windowPresetPermissions).toContain('system.shell')

    const workspaceScripts = manifests.get('touch-workspace-scripts')?.permissions
    const workspaceScriptPermissions = [
      ...(Array.isArray(workspaceScripts?.required) ? workspaceScripts.required : []),
      ...(Array.isArray(workspaceScripts?.optional) ? workspaceScripts.optional : [])
    ]
    expect(workspaceScriptPermissions).toEqual(
      expect.arrayContaining(['fs.read', 'system.shell', 'search.root-results'])
    )

    const systemActions = manifests.get('touch-system-actions')?.permissions
    expect(systemActions?.required).not.toContain('system.shell')
    expect(systemActions?.optional).toContain('system.shell')

    const dictation = manifests.get('touch-dictation')?.permissions
    const dictationPermissions = [
      ...(Array.isArray(dictation?.required) ? dictation.required : []),
      ...(Array.isArray(dictation?.optional) ? dictation.optional : [])
    ]
    expect(dictationPermissions).toEqual(
      expect.arrayContaining(['voice.dictation', 'search.root-results', 'clipboard.read'])
    )
  })

  it('keeps every current top-level require plugin in the explicit failure inventory', () => {
    const manifests = readOfficialManifests()
    const requirePlugins = [...manifests].flatMap(([name, manifest]) => {
      if (typeof manifest.main !== 'string') return []
      const source = fs.readFileSync(path.join(pluginsRoot, name, manifest.main), 'utf8')
      return /(?:^|[^.\w])require\s*\(/m.test(source) ? [name] : []
    })

    expect(requirePlugins.sort()).toEqual(
      Object.entries(EXPECTED_UNMIGRATED)
        .filter(([, reason]) => reason === 'top-level require')
        .map(([name]) => name)
        .sort()
    )
  })
})
