import type { PluginPreferenceField } from '@talex-touch/utils/plugin'
import type { CoreBoxPluginUiStatePayload } from '../../../shared/plugin-declarative-ui'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_HELP_MARKDOWN_BYTES,
  PluginDeclarativeUiCoordinator,
  pluginPreferenceSecretKey,
  PluginPreferencesService,
  PREFERENCES_FILE_NAME,
  type PluginPreferencesPluginLike
} from './plugin-preferences'

const warnSpy = vi.fn()

vi.mock('../../utils/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: (...args: unknown[]) => warnSpy(...args),
    error: vi.fn()
  })
}))

vi.mock('electron', () => ({
  app: { isReady: () => false },
  nativeImage: { createEmpty: () => ({}) },
  Tray: vi.fn(),
  BrowserWindow: { fromId: vi.fn(() => null) },
  Notification: Object.assign(vi.fn(), { isSupported: () => false })
}))

vi.mock('../box-tool/core-box/window', () => ({
  windowManager: { current: null }
}))

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-plugin-prefs-'))
  tempDirs.push(dir)
  return dir
}

const SAMPLE_SCHEMA: PluginPreferenceField[] = [
  {
    key: 'apiBaseUrl',
    type: 'text',
    title: 'API Base URL',
    required: true
  },
  {
    key: 'apiKey',
    type: 'secret',
    title: 'API Key',
    required: true
  },
  {
    key: 'timeoutMs',
    type: 'number',
    title: 'Timeout (ms)',
    default: 10000,
    min: 500,
    max: 60000
  },
  {
    key: 'enableSound',
    type: 'boolean',
    title: 'Enable Sound',
    default: true
  },
  {
    key: 'featureToken',
    type: 'secret',
    title: 'Feature Token',
    scope: 'feature',
    featureId: 'sync',
    required: true
  }
]

function createPluginFixture(
  options: {
    name?: string
    schema?: PluginPreferenceField[]
    helpFile?: string
    helpContent?: string
    onFormSubmit?: ReturnType<typeof vi.fn>
  } = {}
) {
  const root = makeTempDir()
  const pluginDir = path.join(root, 'plugin')
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })

  const manifest = {
    name: options.name ?? 'demo-plugin',
    version: '1.0.0',
    preferences: options.schema ?? SAMPLE_SCHEMA,
    ...(options.helpFile ? { helpFile: options.helpFile } : {})
  }
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  if (options.helpContent !== undefined) {
    fs.writeFileSync(
      path.join(pluginDir, options.helpFile ?? 'help.md'),
      options.helpContent,
      'utf8'
    )
  }

  const plugin: PluginPreferencesPluginLike = {
    name: options.name ?? 'demo-plugin',
    displayName: 'Demo Plugin',
    pluginPath: pluginDir,
    getDataPath: () => dataDir,
    getFeatureLifeCycle: () =>
      options.onFormSubmit ? { onFormSubmit: options.onFormSubmit } : null
  }

  return { root, pluginDir, dataDir, plugin }
}

afterEach(() => {
  warnSpy.mockReset()
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('PluginPreferencesService', () => {
  it('separates non-secret settings into preferences.json and routes secrets exclusively to secureStore', async () => {
    const fixture = createPluginFixture({ helpContent: '# Setup Guide\nEnter your API key.' })
    const secretMap = new Map<string, string>()
    const service = new PluginPreferencesService({
      resolvePlugin: (name) => (name === fixture.plugin.name ? fixture.plugin : undefined),
      secureStoreRootPath: '/secure-root',
      secureStore: {
        get: vi.fn(async (_root, key) => secretMap.get(key) ?? null),
        set: vi.fn(async (_root, key, value) => {
          if (value === null) secretMap.delete(key)
          else secretMap.set(key, value)
          return true
        })
      }
    })

    const initial = await service.getSchema('demo-plugin')
    expect(initial.schema).toHaveLength(SAMPLE_SCHEMA.length)
    expect(initial.helpMarkdown).toBe('# Setup Guide\nEnter your API key.')
    expect(initial.settings).toEqual({ timeoutMs: 10000, enableSound: true })
    expect(initial.secretPresence).toEqual({ apiKey: false, featureToken: false })
    expect(initial.missingRequired.map((f) => f.key)).toEqual(['apiBaseUrl', 'apiKey'])

    const saved = await service.save('demo-plugin', {
      apiBaseUrl: 'https://api.example.com',
      apiKey: 'sk-super-secret-123',
      timeoutMs: 15000
    })
    expect(saved.ok).toBe(true)
    expect(saved.settings).toEqual({
      apiBaseUrl: 'https://api.example.com',
      timeoutMs: 15000,
      enableSound: true
    })
    expect(saved.secretPresence).toEqual({ apiKey: true, featureToken: false })
    expect(Object.hasOwn(saved.settings, 'apiKey')).toBe(false)

    // Plaintext preferences.json must NEVER contain secret values or secret keys
    const diskJson = fs.readFileSync(path.join(fixture.dataDir, PREFERENCES_FILE_NAME), 'utf8')
    expect(diskJson).not.toContain('sk-super-secret-123')
    expect(diskJson).not.toContain('apiKey')
    expect(JSON.parse(diskJson)).toEqual({
      apiBaseUrl: 'https://api.example.com',
      timeoutMs: 15000,
      enableSound: true
    })

    // Secret must live in secureStore under the plugin-scoped preference key
    expect(secretMap.get(pluginPreferenceSecretKey('demo-plugin', 'apiKey'))).toBe(
      'sk-super-secret-123'
    )

    // Plugin runtime can read both non-secret and decrypted secret values
    expect(await service.getPreferenceValue('demo-plugin', 'apiKey')).toEqual({
      found: true,
      value: 'sk-super-secret-123'
    })
    expect(await service.hasSecret('demo-plugin', 'apiKey')).toBe(true)
    expect(await service.getAllPreferenceValues('demo-plugin')).toEqual({
      apiBaseUrl: 'https://api.example.com',
      apiKey: 'sk-super-secret-123',
      timeoutMs: 15000,
      enableSound: true
    })

    // Feature-scoped check detects feature-only required secret
    const pluginCheck = await service.checkRequired('demo-plugin')
    expect(pluginCheck.ready).toBe(true)
    const featureCheck = await service.checkRequired('demo-plugin', 'sync')
    expect(featureCheck.ready).toBe(false)
    expect(featureCheck.missing.map((f) => f.key)).toEqual(['featureToken'])
  })

  it('fails closed and rolls back secrets without writing partial preferences.json on secret store failure', async () => {
    const fixture = createPluginFixture()
    const secretMap = new Map<string, string>([
      [pluginPreferenceSecretKey('demo-plugin', 'apiKey'), 'old-secret']
    ])
    let writeAttempts = 0
    const service = new PluginPreferencesService({
      resolvePlugin: (name) => (name === fixture.plugin.name ? fixture.plugin : undefined),
      secureStoreRootPath: '/secure-root',
      secureStore: {
        get: vi.fn(async (_root, key) => secretMap.get(key) ?? null),
        set: vi.fn(async (_root, key, value) => {
          writeAttempts += 1
          if (writeAttempts === 2) {
            return false
          }
          if (value === null) secretMap.delete(key)
          else secretMap.set(key, value)
          return true
        })
      }
    })

    const saved = await service.save('demo-plugin', {
      apiBaseUrl: 'https://new.example.com',
      apiKey: 'new-secret',
      featureToken: 'token-that-fails'
    })
    expect(saved.ok).toBe(false)
    expect(saved.error).toContain('secret')
    // Rolled back first secret write
    expect(secretMap.get(pluginPreferenceSecretKey('demo-plugin', 'apiKey'))).toBe('old-secret')
    // Never persisted partial preferences.json
    expect(fs.existsSync(path.join(fixture.dataDir, PREFERENCES_FILE_NAME))).toBe(false)
  })

  it('confines help.md inside plugin directory and enforces 64 KiB cap', async () => {
    const outsideRoot = makeTempDir()
    const secretOutside = path.join(outsideRoot, 'outside.md')
    fs.writeFileSync(secretOutside, 'TOP SECRET OUTSIDE', 'utf8')

    // Traversal path rejected
    const traversal = createPluginFixture({ helpFile: '../outside.md' })
    const service = new PluginPreferencesService({
      resolvePlugin: () => traversal.plugin,
      secureStoreRootPath: '/secure-root',
      secureStore: { get: async () => null, set: async () => true }
    })
    expect(await service.readHelpMarkdown(traversal.plugin, '../outside.md')).toBeNull()

    // Symlink escape rejected
    const symlinkFixture = createPluginFixture({ helpFile: 'linked.md' })
    fs.symlinkSync(secretOutside, path.join(symlinkFixture.pluginDir, 'linked.md'))
    expect(await service.readHelpMarkdown(symlinkFixture.plugin, 'linked.md')).toBeNull()

    // Oversized help.md (> 64 KiB) rejected fail-closed
    const oversizedFixture = createPluginFixture({
      helpContent: 'x'.repeat(MAX_HELP_MARKDOWN_BYTES + 1)
    })
    expect(await service.readHelpMarkdown(oversizedFixture.plugin, 'help.md')).toBeNull()
  })

  it('emits lazy onboarding setup emptyState on missing require() and routes openPreferences()', async () => {
    const fixture = createPluginFixture()
    const emitted: Array<{ pluginName: string; featureId: string | null; kind: string }> = []
    const openedRoutes: string[] = []
    const service = new PluginPreferencesService({
      resolvePlugin: (name) => (name === fixture.plugin.name ? fixture.plugin : undefined),
      secureStoreRootPath: '/secure-root',
      secureStore: { get: async () => null, set: async () => true },
      openMainWindowRoute: (route) => {
        openedRoutes.push(route)
        return true
      },
      onOnboardingEmptyState: (pluginName, featureId, emptyState) => {
        emitted.push({ pluginName, featureId, kind: emptyState.kind })
      }
    })

    const missing = await service.requirePreference('demo-plugin', 'apiKey', 'search')
    expect(missing).toEqual({ ready: false, found: false })
    expect(emitted).toEqual([{ pluginName: 'demo-plugin', featureId: 'search', kind: 'setup' }])

    const opened = await service.openPreferences('demo-plugin', 'search')
    expect(opened).toEqual({ ok: true })
    expect(openedRoutes).toEqual(['/plugin/demo-plugin?tab=preferences&featureId=search'])
  })
})

describe('PluginDeclarativeUiCoordinator', () => {
  it('pushes sanitized CoreBox UI state, redacts secrets on form submit errors, and clears state cleanly', async () => {
    const onFormSubmit = vi.fn(async (_formId: string, values: Record<string, unknown>) => {
      if (values.seed === 'FAIL_ME') {
        throw Object.assign(new Error('invalid seed FAIL_ME'), { code: 'INVALID_SEED' })
      }
      return { saved: true }
    })
    const fixture = createPluginFixture({ onFormSubmit })
    const pushed: CoreBoxPluginUiStatePayload[] = []

    const coordinator = new PluginDeclarativeUiCoordinator({
      resolvePlugin: (name) => (name === fixture.plugin.name ? fixture.plugin : undefined),
      pushState: (payload) => {
        pushed.push(payload)
      }
    })

    expect(
      await coordinator.setLayout(
        'demo-plugin',
        { mode: 'grid', columns: 4, aspectRatio: '1:1', showDetail: true },
        'palette'
      )
    ).toBe(true)
    expect(pushed.at(-1)).toMatchObject({
      pluginName: 'demo-plugin',
      featureId: 'palette',
      layout: { mode: 'grid', columns: 4, aspectRatio: '1:1', showDetail: true }
    })

    expect(
      await coordinator.showForm('demo-plugin', {
        kind: 'form',
        id: 'add-totp',
        title: 'Add 2FA Account',
        fields: [
          { key: 'issuer', type: 'text', title: 'Issuer', required: true },
          { key: 'seed', type: 'secret', title: 'Base32 Seed', required: true }
        ]
      })
    ).toBe(true)

    const okRes = await coordinator.submitForm({
      pluginName: 'demo-plugin',
      featureId: 'palette',
      formId: 'add-totp',
      values: { issuer: 'GitHub', seed: 'JBSWY3DPEHPK3PXP' }
    })
    expect(okRes).toEqual({ ok: true, result: { saved: true } })
    expect(onFormSubmit).toHaveBeenCalledWith(
      'add-totp',
      { issuer: 'GitHub', seed: 'JBSWY3DPEHPK3PXP' },
      { pluginName: 'demo-plugin', featureId: 'palette' }
    )

    // Secret field must be redacted in warning logs on error
    const errRes = await coordinator.submitForm({
      pluginName: 'demo-plugin',
      featureId: 'palette',
      formId: 'add-totp',
      values: { issuer: 'GitHub', seed: 'FAIL_ME' }
    })
    expect(errRes).toEqual({ ok: false, error: 'INVALID_SEED' })
    const serializedWarnings = JSON.stringify(warnSpy.mock.calls)
    expect(serializedWarnings).not.toContain('FAIL_ME')
    expect(serializedWarnings).toContain('[REDACTED]')

    // Clear state removes layout/form/emptyState/menuBar and notifies CoreBox
    expect(coordinator.setMenuBar('demo-plugin', { visible: true, title: '25:00' })).toBe(true)
    await coordinator.clearPluginState('demo-plugin')
    expect(coordinator.getActiveState('demo-plugin')).toBeNull()
    expect(coordinator.menuBarBridge.getMenuBar('demo-plugin')).toBeNull()
    expect(pushed.at(-1)).toEqual({
      pluginName: 'demo-plugin',
      featureId: null,
      layout: null,
      form: null,
      emptyState: null
    })

    coordinator.dispose()
  })
})
