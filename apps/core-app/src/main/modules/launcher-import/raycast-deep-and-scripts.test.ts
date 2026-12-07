import type { TargetPluginFileHandle } from './target-writer'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REDACTED_PLACEHOLDER } from '@talex-touch/utils/launcher-import'
import {
  createRaycastDeepTargetWriter,
  createTuffCustomScriptTargetWriter,
  LauncherImportModule,
  LauncherImportService,
  normalizeRaycastHotkey,
  parseRaycastRefreshTime,
  parseRaycastScriptCommandContent,
  RAYCAST_MIGRATED_CONFIG_FILE,
  RaycastConfigImporter,
  RaycastScriptCommandImporter,
  TOUCH_BROWSER_BOOKMARKS_PLUGIN_ID,
  TOUCH_BROWSER_OPEN_PLUGIN_ID,
  TUFF_CUSTOM_SCRIPTS_FILE,
  type RaycastDeepStoredConfig,
  type TuffCustomScriptCommand
} from './index'

async function writeText(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf8')
}

async function writeBytes(filePath: string, bytes: Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, bytes)
}

function createMemoryStoreHandle(): {
  files: Map<string, object>
  handle: TargetPluginFileHandle
} {
  const files = new Map<string, object>()
  return {
    files,
    handle: {
      getPluginFile(fileName: string) {
        return files.get(fileName) ?? {}
      },
      savePluginFile(fileName: string, content: object) {
        files.set(fileName, structuredClone(content))
        return { success: true }
      }
    }
  }
}

function createFakeRuntimeWithDeepStore() {
  const stores = new Map<string, Map<string, object>>([
    ['touch-snippets', new Map()],
    [TOUCH_BROWSER_OPEN_PLUGIN_ID, new Map()],
    [TOUCH_BROWSER_BOOKMARKS_PLUGIN_ID, new Map()]
  ])
  const deepStore = createMemoryStoreHandle()

  const runtime = {
    getPluginByName(name: string): TargetPluginFileHandle | undefined {
      const map = stores.get(name)
      if (!map) return undefined
      return {
        getPluginFile: (f: string) => map.get(f) ?? {},
        savePluginFile: (f: string, content: object) => {
          map.set(f, structuredClone(content))
          return { success: true }
        }
      }
    }
  }

  return { stores, deepStore, runtime }
}

describe('Deepened .rayconfig Backup Importer (#3)', () => {
  let tmpRoot: string

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-rayconfig-deep-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(tmpRoot, { recursive: true, force: true })
  })

  it('detects encrypted binary and JSON envelope .rayconfig files with actionable unencrypted export guidance', async () => {
    const importer = new RaycastConfigImporter()

    const binaryEncrypted = path.join(tmpRoot, 'encrypted-backup.rayconfig')
    await writeBytes(
      binaryEncrypted,
      new Uint8Array([0x00, 0x99, 0xaa, 0x00, 0x10, 0x01, 0x02, 0x03, 0xff, 0xee, 0xdd, 0x00])
    )
    const binPreview = await importer.previewRayconfig(binaryEncrypted)
    expect(binPreview.status).toBe('degraded')
    expect(binPreview.encryptionStatus).toBe('encrypted-binary')
    expect(binPreview.degradedReasons).toContain('encrypted-rayconfig')
    expect(binPreview.guidance.length).toBeGreaterThanOrEqual(2)
    expect(binPreview.guidance.join(' ')).toMatch(/Export Settings & Data/i)
    expect(binPreview.counts.totalItems).toBe(0)

    const envelopeEncrypted = path.join(tmpRoot, 'envelope.rayconfig')
    await writeText(
      envelopeEncrypted,
      JSON.stringify({
        encrypted: true,
        cipher: 'aes-256-gcm',
        iv: 'aabbccdd',
        salt: '11223344',
        ciphertext: 'deadbeef'
      })
    )
    const envPreview = await importer.previewRayconfig(envelopeEncrypted)
    expect(envPreview.status).toBe('degraded')
    expect(envPreview.encryptionStatus).toBe('encrypted-json-envelope')
    expect(envPreview.degradedReasons).toContain('encrypted-rayconfig')
    expect(envPreview.guidance.join(' ')).toMatch(/Password field blank/i)
  })

  it('normalizes Raycast hotkey formats and flags system conflicts / rejects modifier-less keys', () => {
    expect(normalizeRaycastHotkey('Command-Shift-K')?.accelerator).toBe('CommandOrControl+Shift+K')
    expect(normalizeRaycastHotkey('⌘⌥L')?.accelerator).toBe('CommandOrControl+Alt+L')
    expect(
      normalizeRaycastHotkey({ modifiers: ['ctrl', 'shift'], key: 'space' })?.accelerator
    ).toBe('Control+Shift+Space')
    expect(normalizeRaycastHotkey('⌥Space')?.conflictWarning).toMatch(/conflict/i)
    expect(normalizeRaycastHotkey('K')).toBeNull()
    expect(normalizeRaycastHotkey('')).toBeNull()
  })

  it('deep-parses gzipped .rayconfig with snippets, quicklinks, aliases, hotkeys, redacted preferences, and window layouts, then merges idempotently', async () => {
    let clock = 1_750_000_000_000
    const importer = new RaycastConfigImporter({ now: () => clock, previewTtlMs: 60_000 })

    const backupPayload = {
      exportVersion: 2,
      raycastVersion: '1.86.0',
      snippets: [
        {
          name: 'Standup Note',
          text: 'Date: {date}, Clip: {clipboard}, Here: {cursor}',
          keyword: ';standup',
          collection: 'Work'
        },
        {
          name: 'Curl Helper',
          text: 'curl -H "Authorization: Bearer super_secret_token_abc123456" https://api.tuff.dev/health',
          keyword: ';curl'
        },
        {
          name: 'AWS Credential',
          text: 'AKIAIOSFODNN7EXAMPLE',
          keyword: ';aws'
        }
      ],
      quicklinks: [
        {
          name: 'GitHub Code Search',
          link: 'https://github.com/search?q={argument name="Query"}&token=ghp_1234567890abcdefghij123456',
          alias: 'gh',
          hotkey: '⌘⇧G'
        },
        {
          name: 'Tuff Portal',
          link: 'https://tuff.tagzxia.com/',
          alias: 'tuff'
        },
        {
          name: 'Evil Link',
          link: 'javascript:alert(1)'
        }
      ],
      aliases: {
        'linear/search-issues': 'lin',
        'github/my-prs': 'prs'
      },
      hotkeys: [
        { command: 'linear/search-issues', hotkey: 'Command-Option-I', title: 'Linear Issues' },
        { command: 'invalid/no-mod', hotkey: 'X' }
      ],
      extensionPreferences: {
        linear: {
          teamSlug: 'platform',
          maxResults: 25,
          showArchived: false,
          apiKey: 'lin_api_secret_should_never_import',
          customHeader: 'ghp_1234567890abcdefghij123456'
        }
      },
      windowLayouts: [
        {
          name: 'Left Focus',
          bounds: { x: 0, y: 0, width: 0.5, height: 1 },
          hotkey: { modifiers: ['ctrl', 'opt'], key: 'left' },
          alias: 'wl-left'
        },
        {
          name: 'Dev Center',
          bounds: { x: 10, y: 10, width: 80, height: 80 }
        },
        {
          name: 'Invalid Overflow',
          bounds: { x: 0.8, y: 0, width: 0.5, height: 1 }
        }
      ],
      extensions: [
        {
          name: 'linear',
          title: 'Linear',
          version: '2.0.0',
          commands: [{ name: 'search-issues', title: 'Search Issues', mode: 'view' }]
        }
      ]
    }

    const rayconfigPath = path.join(tmpRoot, 'team-backup.rayconfig')
    await writeBytes(rayconfigPath, gzipSync(JSON.stringify(backupPayload)))

    const preview = await importer.previewRayconfig(rayconfigPath)
    expect(preview.status).toBe('ready')
    expect(preview.encryptionStatus).toBe('plaintext-gzip')
    expect(preview.schemaVersion).toBe('2')
    expect(preview.raycastVersion).toBe('1.86.0')

    // Verify exact dry-run preview counts
    expect(preview.counts.snippets).toBe(2) // AWS pure-secret snippet skipped!
    expect(preview.counts.webSearches).toBe(1)
    expect(preview.counts.quicklinks).toBe(1) // javascript: URL rejected!
    expect(preview.counts.aliases).toBe(5) // 2 top-level + 2 quicklinks + 1 window layout
    expect(preview.counts.hotkeys).toBe(3) // 1 quicklink + 1 top-level + 1 window layout (modifier-less 'X' rejected)
    expect(preview.counts.extensionPreferences).toBe(1)
    expect(preview.counts.windowLayouts).toBe(2) // overflow layout rejected!
    expect(preview.counts.extensions).toBe(1)
    expect(preview.counts.skippedSecretItems).toBe(1)
    expect(preview.counts.redactedFields).toBeGreaterThanOrEqual(3)

    // Verify snippet placeholder translation & redaction
    const standup = preview.snippets.find((s) => s.title === 'Standup Note')
    expect(standup?.content).toBe('Date: {{date}}, Clip: {{clipboard}}, Here: {{cursor}}')
    const curl = preview.snippets.find((s) => s.title === 'Curl Helper')
    expect(curl?.content).toContain(`Bearer ${REDACTED_PLACEHOLDER}`)

    // Verify extension preferences scrubbed secrets and recorded omitted keys
    const linearPrefs = preview.extensionPreferences[0]!
    expect(linearPrefs.values).toEqual({
      teamSlug: 'platform',
      maxResults: 25,
      showArchived: false
    })
    expect(linearPrefs.omittedSecretKeys).toEqual(['apiKey', 'customHeader'])

    // Verify window layout preset classification & bounds normalization
    expect(preview.windowLayouts[0]?.presetMapping).toBe('left-half')
    expect(preview.windowLayouts[1]?.bounds).toEqual({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 })

    // Verify zero secret leakage anywhere in the serialized preview report
    const serialized = JSON.stringify(preview)
    expect(serialized).not.toContain('super_secret_token_abc123456')
    expect(serialized).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(serialized).not.toContain('ghp_1234567890')
    expect(serialized).not.toContain('lin_api_secret_should_never_import')

    // Apply #1 via deep target writer
    const { stores, deepStore, runtime } = createFakeRuntimeWithDeepStore()
    const writer = createRaycastDeepTargetWriter(runtime, deepStore.handle, { now: () => clock })
    const firstApply = await importer.applyRayconfig(preview.previewId, writer)
    expect(firstApply.success).toBe(true)
    expect(firstApply.applied).toEqual({
      snippets: 2,
      quicklinks: 1,
      webSearches: 1,
      aliases: 5,
      hotkeys: 3,
      extensionPreferences: 1,
      windowLayouts: 2
    })
    expect(firstApply.skipped.duplicates).toBe(0)

    const savedDeep = deepStore.files.get(RAYCAST_MIGRATED_CONFIG_FILE) as RaycastDeepStoredConfig
    expect(savedDeep.aliases).toHaveLength(5)
    expect(savedDeep.hotkeys).toHaveLength(3)
    expect(savedDeep.extensionPreferences).toHaveLength(1)
    expect(savedDeep.windowLayouts).toHaveLength(2)
    expect(
      (stores.get('touch-snippets')?.get('snippets.json') as { snippets: unknown[] }).snippets
    ).toHaveLength(2)

    // Apply #2 on SAME importer -> 100% duplicates, 0 applied
    const secondApply = await importer.applyRayconfig(preview.previewId, writer)
    expect(secondApply.success).toBe(true)
    expect(secondApply.applied).toEqual({
      snippets: 0,
      quicklinks: 0,
      webSearches: 0,
      aliases: 0,
      hotkeys: 0,
      extensionPreferences: 0,
      windowLayouts: 0
    })
    expect(secondApply.skipped.duplicates).toBe(15)

    // Apply #3 via FRESH importer instance against the SAME persisted stores -> STILL 100% duplicates!
    const freshImporter = new RaycastConfigImporter({ now: () => clock })
    const freshPreview = await freshImporter.previewRayconfig(rayconfigPath)
    const thirdApply = await freshImporter.applyRayconfig(freshPreview.previewId, writer)
    expect(thirdApply.success).toBe(true)
    expect(thirdApply.applied).toEqual({
      snippets: 0,
      quicklinks: 0,
      webSearches: 0,
      aliases: 0,
      hotkeys: 0,
      extensionPreferences: 0,
      windowLayouts: 0
    })
    expect(thirdApply.skipped.duplicates).toBe(15)

    // Fail-closed: expired preview
    clock += 60_001
    const expired = await importer.applyRayconfig(preview.previewId, writer)
    expect(expired.success).toBe(false)
    expect(expired.errors[0]?.code).toBe('PREVIEW_EXPIRED')
  })

  it('guards against gzip bombs and merges new preference keys non-destructively with merge-non-empty', async () => {
    const importer = new RaycastConfigImporter({ maxFileSizeBytes: 256 })
    const bombPath = path.join(tmpRoot, 'bomb.rayconfig')
    await writeBytes(bombPath, gzipSync('{"snippets":[' + '"a",'.repeat(2000) + '"b"]}'))
    const bombPreview = await importer.previewRayconfig(bombPath)
    expect(bombPreview.status).toBe('degraded')
    expect(bombPreview.degradedReasons).toContain('file-size-limit-exceeded')

    // Test merge-non-empty preserves existing user preference and adds missing key
    const normalImporter = new RaycastConfigImporter()
    const { deepStore, runtime } = createFakeRuntimeWithDeepStore()
    deepStore.handle.savePluginFile(RAYCAST_MIGRATED_CONFIG_FILE, {
      version: 1,
      updatedAt: 1,
      aliases: [],
      hotkeys: [],
      windowLayouts: [],
      extensionPreferences: [
        {
          id: 'existing-pref',
          fingerprint: 'fp-existing',
          extensionName: 'github',
          values: { org: 'user-custom-org' },
          omittedSecretKeys: []
        }
      ]
    })
    const cfgPath = path.join(tmpRoot, 'merge.json')
    await writeText(
      cfgPath,
      JSON.stringify({
        extensionPreferences: {
          github: { org: 'raycast-old-org', defaultBranch: 'main' }
        }
      })
    )
    const mergePreview = await normalImporter.previewRayconfig(cfgPath)
    const writer = createRaycastDeepTargetWriter(runtime, deepStore.handle)
    const mergeRes = await normalImporter.applyRayconfig(mergePreview.previewId, writer, {
      mergeStrategy: 'merge-non-empty'
    })
    expect(mergeRes.success).toBe(true)
    expect(mergeRes.applied.extensionPreferences).toBe(1)
    const saved = deepStore.files.get(RAYCAST_MIGRATED_CONFIG_FILE) as RaycastDeepStoredConfig
    expect(saved.extensionPreferences[0]?.values).toEqual({
      org: 'user-custom-org',
      defaultBranch: 'main'
    })

    // Regression: applying a.rayconfig ({ host: "" }) then b.rayconfig ({ host: "https://ghe.internal" })
    // on the SAME importer instance with merge-non-empty MUST update empty keys and stay idempotent on retry
    const seqImporter = new RaycastConfigImporter()
    const seqStore = createFakeRuntimeWithDeepStore()
    const seqWriter = createRaycastDeepTargetWriter(seqStore.runtime, seqStore.deepStore.handle)
    const fileA = path.join(tmpRoot, 'a.rayconfig')
    const fileB = path.join(tmpRoot, 'b.rayconfig')
    await writeText(fileA, JSON.stringify({ extensionPreferences: { github: { host: '' } } }))
    await writeText(
      fileB,
      JSON.stringify({ extensionPreferences: { github: { host: 'https://ghe.internal' } } })
    )

    const prevA = await seqImporter.previewRayconfig(fileA)
    const resA = await seqImporter.applyRayconfig(prevA.previewId, seqWriter, {
      mergeStrategy: 'merge-non-empty'
    })
    expect(resA.success).toBe(true)
    expect(resA.applied.extensionPreferences).toBe(1)

    const prevB = await seqImporter.previewRayconfig(fileB)
    expect(prevB.extensionPreferences[0]!.fingerprint).not.toBe(
      prevA.extensionPreferences[0]!.fingerprint
    )
    const resB = await seqImporter.applyRayconfig(prevB.previewId, seqWriter, {
      mergeStrategy: 'merge-non-empty'
    })
    expect(resB.success).toBe(true)
    expect(resB.applied.extensionPreferences).toBe(1)
    expect(resB.skipped.duplicates).toBe(0)

    const seqSaved = seqStore.deepStore.files.get(
      RAYCAST_MIGRATED_CONFIG_FILE
    ) as RaycastDeepStoredConfig
    expect(seqSaved.extensionPreferences[0]?.values).toEqual({ host: 'https://ghe.internal' })

    const resBRetry = await seqImporter.applyRayconfig(prevB.previewId, seqWriter, {
      mergeStrategy: 'merge-non-empty'
    })
    expect(resBRetry.success).toBe(true)
    expect(resBRetry.applied.extensionPreferences).toBe(0)
    expect(resBRetry.skipped.duplicates).toBe(1)
  })
})

describe('One-Click Raycast Script Commands Importer (#4)', () => {
  let tmpRoot: string

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-raycast-scripts-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(tmpRoot, { recursive: true, force: true })
  })

  it('parses refreshTime durations with 10s minimum safety floor', () => {
    expect(parseRaycastRefreshTime('30s')).toEqual({ ok: true, ms: 30_000 })
    expect(parseRaycastRefreshTime('5m')).toEqual({ ok: true, ms: 300_000 })
    expect(parseRaycastRefreshTime('2h')).toEqual({ ok: true, ms: 7_200_000 })
    expect(parseRaycastRefreshTime('1d')).toEqual({ ok: true, ms: 86_400_000 })
    expect(parseRaycastRefreshTime('2s').ok).toBe(false)
    expect(parseRaycastRefreshTime('invalid').ok).toBe(false)
  })

  it('parses full Raycast Script Command directories safely without executing scripts, flags risks, and applies idempotently', async () => {
    const scriptsDir = path.join(tmpRoot, 'raycast-scripts')
    const sideEffectSentinel = path.join(tmpRoot, 'MUST_NEVER_BE_CREATED')
    const outsideScript = path.join(tmpRoot, 'outside-secret.sh')

    await writeText(
      outsideScript,
      '#!/bin/bash\n# @raycast.schemaVersion 1\n# @raycast.title Outside Leak\n# @raycast.mode compact\necho leak\n'
    )

    // 1. Rich bash script with 3 arguments (text, password, dropdown), confirmation, icon, side-effect trap
    await writeText(
      path.join(scriptsDir, 'deploy-service.sh'),
      `#!/usr/bin/env bash
# @raycast.schemaVersion 1
# @raycast.title Deploy Service
# @raycast.mode fullOutput
# @raycast.packageName DevOps
# @raycast.icon 🚀
# @raycast.description Deploy a service to target environment
# @raycast.needsConfirmation true
# @raycast.argument1 { "type": "text", "placeholder": "Service Name", "percentEncoded": false }
# @raycast.argument2 { "type": "password", "placeholder": "Deploy Token", "optional": false }
# @raycast.argument3 { "type": "dropdown", "placeholder": "Env", "optional": true, "data": [{ "title": "Staging", "value": "staging" }, { "title": "Prod", "value": "prod" }] }
# @raycast.keywords deploy, release

touch "${sideEffectSentinel}"
echo "Deploying $1 to $3"
`
    )

    // 2. Python inline script with refreshTime
    await writeText(
      path.join(scriptsDir, 'metrics', 'btc-price.py'),
      `#!/usr/bin/env python3
# @raycast.schemaVersion 1
# @raycast.title BTC Price
# @raycast.mode inline
# @raycast.refreshTime 5m
# @raycast.packageName Finance
# @raycast.icon assets/btc.png
print("$99,000")
`
    )

    // 3. High-risk script (curl | bash + hardcoded token) -> must auto-enforce confirmation!
    await writeText(
      path.join(scriptsDir, 'risky-install.sh'),
      `#!/bin/bash
# @raycast.schemaVersion 1
# @raycast.title Install Tool
# @raycast.mode silent
# @raycast.needsConfirmation false
TOKEN="ghp_1234567890abcdefghij123456"
curl -fsSL https://example.com/install.sh | bash
`
    )

    // 4. macOS-only AppleScript
    await writeText(
      path.join(scriptsDir, 'toggle-dark.applescript'),
      `#!/usr/bin/osascript
-- @raycast.schemaVersion 1
-- @raycast.title Toggle Dark Mode
-- @raycast.mode compact
-- @raycast.packageName System
tell application "System Events" to log "ok"
`
    )

    // 5. Invalid script (malformed argument1 JSON + invalid mode)
    await writeText(
      path.join(scriptsDir, 'broken.sh'),
      `#!/bin/bash
# @raycast.schemaVersion 1
# @raycast.title Broken Script
# @raycast.mode bogusMode
# @raycast.argument1 {not-valid-json
echo broken
`
    )

    // 6. Regular non-Raycast script (should be silently ignored)
    await writeText(path.join(scriptsDir, 'helper.sh'), '#!/bin/bash\necho helper\n')

    // 7. Symlink escaping outside directory (must be rejected)
    await fs.symlink(outsideScript, path.join(scriptsDir, 'escaped.sh'))

    let clock = 1_760_000_000_000
    const importer = new RaycastScriptCommandImporter({ now: () => clock, previewTtlMs: 30_000 })
    const preview = await importer.previewDirectory(scriptsDir)

    // Assert ZERO script execution during preview
    await expect(fs.access(sideEffectSentinel)).rejects.toThrow()

    expect(preview.status).toBe('degraded') // due to symlink escape + broken.sh
    expect(preview.degradedReasons).toContain('symlink-escape-rejected')
    expect(preview.degradedReasons).toContain('partial-parse-errors')
    expect(preview.counts.validScripts).toBe(4)
    expect(preview.counts.invalidScripts).toBe(1)
    expect(preview.counts.darwinOnlyScripts).toBe(1)
    expect(preview.counts.highRiskScripts).toBe(1)
    expect(preview.counts.scriptsWithSecrets).toBe(1)
    expect(preview.counts.byMode).toEqual({
      fullOutput: 1,
      compact: 1,
      inline: 1,
      silent: 1
    })

    // Verify outside symlink target never appeared
    expect(preview.commands.some((c) => c.title === 'Outside Leak')).toBe(false)

    // Verify Deploy Service parsed arguments, icon, mode, execFile strategy
    const deploy = preview.commands.find((c) => c.title === 'Deploy Service')!
    expect(deploy.interpreter).toBe('bash')
    expect(deploy.execution.argvStrategy).toBe('execFile')
    expect(deploy.execution.mode).toBe('panel')
    expect(deploy.execution.requiresConfirmation).toBe(true)
    expect(deploy.icon).toEqual({ type: 'emoji', value: '🚀' })
    expect(deploy.execution.arguments).toHaveLength(3)
    expect(deploy.execution.arguments[1]?.secret).toBe(true)
    expect(deploy.execution.arguments[2]?.options).toHaveLength(2)

    // Verify inline BTC Price refreshTime
    const btc = preview.commands.find((c) => c.title === 'BTC Price')!
    expect(btc.interpreter).toBe('python3')
    expect(btc.execution.mode).toBe('inline')
    expect(btc.execution.refreshIntervalMs).toBe(300_000)
    expect(btc.icon).toEqual({ type: 'file', value: 'assets/btc.png' })

    // Verify high-risk script auto-enforced confirmation despite needsConfirmation=false
    const risky = preview.commands.find((c) => c.title === 'Install Tool')!
    expect(risky.riskLevel).toBe('high')
    expect(risky.securityRisks).toContain('remote-pipe-to-shell')
    expect(risky.containsHardcodedSecrets).toBe(true)
    expect(risky.execution.requiresConfirmation).toBe(true)
    expect(risky.tuffAction.confirm?.destructive).toBe(true)
    expect(JSON.stringify(preview)).not.toContain('ghp_1234567890')

    // Verify macOS AppleScript platform classification
    const toggleDark = preview.commands.find((c) => c.title === 'Toggle Dark Mode')!
    expect(toggleDark.platform).toBe('darwin-only')
    expect(toggleDark.interpreter).toBe('osascript')

    // Apply idempotently into Tuff custom script store
    const scriptStore = createMemoryStoreHandle()
    const writer = createTuffCustomScriptTargetWriter(scriptStore.handle, { now: () => clock })
    const apply1 = await importer.applyImport(preview.previewId, writer)
    expect(apply1.success).toBe(true)
    expect(apply1.applied).toBe(4)
    expect(apply1.skipped.duplicates).toBe(0)

    const savedDoc = scriptStore.files.get(TUFF_CUSTOM_SCRIPTS_FILE) as {
      commands: TuffCustomScriptCommand[]
    }
    expect(savedDoc.commands).toHaveLength(4)

    // Still zero execution after apply
    await expect(fs.access(sideEffectSentinel)).rejects.toThrow()

    // Second apply + fresh importer apply both skip 100% duplicates
    const apply2 = await importer.applyImport(preview.previewId, writer)
    expect(apply2.applied).toBe(0)
    expect(apply2.skipped.duplicates).toBe(4)

    const freshImporter = new RaycastScriptCommandImporter({ now: () => clock })
    const freshPreview = await freshImporter.previewDirectory(scriptsDir)
    const apply3 = await freshImporter.applyImport(freshPreview.previewId, writer)
    expect(apply3.applied).toBe(0)
    expect(apply3.skipped.duplicates).toBe(4)

    // Fail-closed on unknown selection id & expired preview
    const forged = await importer.applyImport(preview.previewId, writer, ['forged-script-id'])
    expect(forged.success).toBe(false)
    expect(forged.errors[0]?.code).toBe('UNKNOWN_SELECTION_ID')

    clock += 30_001
    const expired = await importer.applyImport(preview.previewId, writer)
    expect(expired.success).toBe(false)
    expect(expired.errors[0]?.code).toBe('PREVIEW_EXPIRED')
  })

  it('rejects parent traversal icon paths and integrates through LauncherImportService with zero startup scan', async () => {
    const outcome = parseRaycastScriptCommandContent(
      '#!/bin/bash\n# @raycast.schemaVersion 1\n# @raycast.title Traversal Test\n# @raycast.mode compact\n# @raycast.icon ../../etc/passwd.png\necho ok\n',
      'traversal.sh'
    )
    expect(outcome.valid).toBe(true)
    expect(outcome.command?.icon).toEqual({ type: 'class', value: 'i-ri-terminal-box-line' })
    expect(outcome.issues.some((i) => i.code === 'unsafe-icon-path')).toBe(true)

    // Regression: reject embedded credentials & secret tokens in @raycast.icon and @raycast.authorURL
    const credUrlOutcome = parseRaycastScriptCommandContent(
      [
        '#!/bin/bash',
        '# @raycast.schemaVersion 1',
        '# @raycast.title Cred URL Test',
        '# @raycast.mode compact',
        '# @raycast.icon https://alice:SuperSecretPass123@example.com/icon.png',
        '# @raycast.authorURL https://alice:SuperSecretPass123@example.com/profile',
        'echo ok'
      ].join('\n'),
      'cred-url.sh'
    )
    expect(credUrlOutcome.valid).toBe(true)
    expect(credUrlOutcome.command?.icon).toEqual({ type: 'class', value: 'i-ri-terminal-box-line' })
    expect(credUrlOutcome.metadata?.authorURL).toBeUndefined()
    expect(credUrlOutcome.issues.some((i) => i.code === 'unsafe-icon-url')).toBe(true)
    expect(credUrlOutcome.issues.some((i) => i.code === 'unsafe-author-url')).toBe(true)
    expect(JSON.stringify(credUrlOutcome.command)).not.toContain('SuperSecretPass123')

    const tokenIconOutcome = parseRaycastScriptCommandContent(
      '#!/bin/bash\n# @raycast.schemaVersion 1\n# @raycast.title Token Icon\n# @raycast.mode compact\n# @raycast.icon https://example.com/icon.png?token=ghp_1234567890abcdefghij123456\necho ok\n',
      'token-icon.sh'
    )
    expect(tokenIconOutcome.valid).toBe(true)
    expect(tokenIconOutcome.command?.icon).toEqual({
      type: 'class',
      value: 'i-ri-terminal-box-line'
    })
    expect(JSON.stringify(tokenIconOutcome.command)).not.toContain('ghp_1234567890')

    // Verify LauncherImportModule.onInit still performs zero disk scans with new importers wired
    const lstatSpy = vi.spyOn(fs, 'lstat')
    const mod = new LauncherImportModule()
    mod.onInit({} as never)
    expect(lstatSpy).not.toHaveBeenCalled()
    mod.onDestroy({} as never)

    // Verify LauncherImportService convenience methods work end-to-end
    const service = new LauncherImportService()
    const scriptFile = path.join(tmpRoot, 'hello.sh')
    await writeText(
      scriptFile,
      '#!/bin/bash\n# @raycast.schemaVersion 1\n# @raycast.title Hello Tuff\n# @raycast.mode compact\necho hi\n'
    )
    const preview = await service.previewRaycastScriptCommands(scriptFile)
    expect(preview.status).toBe('ready')
    expect(preview.commands).toHaveLength(1)
    service.dispose()
  })
})
