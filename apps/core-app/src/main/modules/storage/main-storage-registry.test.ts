import { StorageList } from '@talex-touch/utils'
import { describe, expect, it } from 'vitest'
import {
  omitMainOwnedAuthSettings,
  preserveMainOwnedAuthSettings,
  resolveMainStorageValue
} from './main-storage-registry'

describe('main storage app settings normalization', () => {
  it('fills only missing or non-boolean target fields while preserving historical data', () => {
    const normalized = resolveMainStorageValue(StorageList.APP_SETTING, {
      customLegacyField: 'kept',
      setup: { showTray: false, hideDock: 'invalid' },
      window: { closeToTray: false },
      omniPanel: { enableShortcut: true, autoMountFirstFeatureOnPluginInstall: null }
    })

    expect(normalized).toMatchObject({
      customLegacyField: 'kept',
      setup: { showTray: false, hideDock: true },
      window: { closeToTray: false, startSilent: true },
      omniPanel: { enableShortcut: true, autoMountFirstFeatureOnPluginInstall: true }
    })
  })

  it('preserves explicit false values at the storage boundary', () => {
    const normalized = resolveMainStorageValue(StorageList.APP_SETTING, {
      setup: { hideDock: false },
      window: { startSilent: false },
      omniPanel: { autoMountFirstFeatureOnPluginInstall: false }
    })

    expect(normalized.setup.hideDock).toBe(false)
    expect(normalized.window.startSilent).toBe(false)
    expect(normalized.omniPanel.autoMountFirstFeatureOnPluginInstall).toBe(false)
  })

  it('normalizes historical strength without reviving an explicitly disabled polish mode', () => {
    const selected = resolveMainStorageValue(StorageList.APP_SETTING, {
      voiceInput: {
        enabled: true,
        language: 'fr-FR',
        polishEnabled: false,
        polishStrength: 'natural',
        historyEnabled: true,
        customLegacyField: 'kept'
      }
    })
    const malformed = resolveMainStorageValue(StorageList.APP_SETTING, {
      voiceInput: { enabled: true, language: 'fr-FR', polishEnabled: false, polishStrength: 'raw' }
    })

    expect(selected.voiceInput).toMatchObject({
      enabled: true,
      language: 'fr-FR',
      polishEnabled: false,
      polishStrength: 'natural',
      historyEnabled: true,
      customLegacyField: 'kept'
    })
    expect(malformed.voiceInput).toMatchObject({
      polishEnabled: false,
      polishStrength: 'deep'
    })
  })

  it('keeps noise suppression off unless the stored value says otherwise', () => {
    // Suppression changes what the recogniser hears, so anything unreadable has to land on
    // off rather than on the more "helpful" interpretation.
    const absent = resolveMainStorageValue(StorageList.APP_SETTING, {
      voiceInput: { enabled: true, language: 'fr-FR', polishEnabled: true, polishStrength: 'deep' }
    })
    const enabled = resolveMainStorageValue(StorageList.APP_SETTING, {
      voiceInput: {
        enabled: true,
        language: 'fr-FR',
        polishEnabled: true,
        polishStrength: 'deep',
        noiseSuppression: true
      }
    })
    const malformed = resolveMainStorageValue(StorageList.APP_SETTING, {
      voiceInput: {
        enabled: true,
        language: 'fr-FR',
        polishEnabled: false,
        polishStrength: 'natural',
        historyEnabled: true,
        noiseSuppression: 'yes',
        customLegacyField: 'kept'
      }
    })

    expect(absent.voiceInput.noiseSuppression).not.toBe(true)
    expect(enabled.voiceInput.noiseSuppression).toBe(true)
    expect(malformed.voiceInput).toMatchObject({
      noiseSuppression: false,
      // Failing closed on one field must not disturb any of its neighbours.
      polishEnabled: false,
      polishStrength: 'natural',
      historyEnabled: true,
      customLegacyField: 'kept'
    })
  })

  it('keeps voice input off unless the stored profile opts in or both legacy gates were on', () => {
    const fresh = resolveMainStorageValue(StorageList.APP_SETTING, null)
    const empty = resolveMainStorageValue(StorageList.APP_SETTING, {})
    // An unreadable value must not be read as consent: only the explicit user switch enables input.
    const malformed = resolveMainStorageValue(StorageList.APP_SETTING, {
      voiceInput: { enabled: 'yes' },
      assistant: { enabled: true },
      voiceWake: { enabled: true }
    })

    expect(fresh.voiceInput.enabled).toBe(false)
    expect(empty.voiceInput.enabled).toBe(false)
    expect(malformed.voiceInput.enabled).toBe(false)

    // The preserved prior choice: a profile that only ever had the combined voice gate on.
    const legacyBothOn = resolveMainStorageValue(StorageList.APP_SETTING, {
      assistant: { enabled: true },
      voiceWake: { enabled: true, language: 'fr-FR' }
    })
    const legacyHalfOn = resolveMainStorageValue(StorageList.APP_SETTING, {
      assistant: { enabled: true },
      voiceWake: { enabled: false }
    })

    expect(legacyBothOn.voiceInput).toMatchObject({ enabled: true, language: 'fr-FR' })
    expect(legacyHalfOn.voiceInput.enabled).toBe(false)
  })

  it('drops the floating ball and its Assistant switch once the voice input migration has read them', () => {
    const migrated = resolveMainStorageValue(StorageList.APP_SETTING, {
      assistant: { enabled: true },
      voiceWake: { enabled: true, language: 'fr-FR' },
      floatingBall: {
        enabled: true,
        size: 56,
        opacity: 1,
        edgePadding: 24,
        position: { x: 316, y: 293 }
      }
    }) as unknown as Record<string, unknown>

    // The legacy gate still decides the migrated switch before the keys go.
    expect(migrated.voiceInput).toMatchObject({ enabled: true, language: 'fr-FR' })
    expect(migrated).not.toHaveProperty('assistant')
    expect(migrated).not.toHaveProperty('floatingBall')
    expect(migrated.voiceWake).toMatchObject({ enabled: true, language: 'fr-FR' })
  })

  it('removes legacy auth preference overrides while retaining the main-owned marker', () => {
    const normalized = resolveMainStorageValue(StorageList.APP_SETTING, {
      auth: {
        deviceId: 'device-1',
        requiresReauthenticationOnNextStartup: true,
        useSecureStorage: false,
        secureStorageUserOverridden: true,
        secureStorageReminderShown: true,
        secureStorageUnavailable: true
      }
    })

    expect(normalized.auth).toEqual({
      deviceId: 'device-1',
      requiresReauthenticationOnNextStartup: true
    })
  })

  it('omits the marker from renderer and sync projections and preserves it on external writes', () => {
    const current = {
      auth: {
        deviceId: 'device-1',
        requiresReauthenticationOnNextStartup: true
      }
    }
    const projection = omitMainOwnedAuthSettings(current) as { auth?: Record<string, unknown> }
    const externalWrite = preserveMainOwnedAuthSettings(
      {
        auth: {
          deviceId: 'device-2',
          requiresReauthenticationOnNextStartup: false,
          useSecureStorage: false
        }
      },
      current
    ) as { auth?: Record<string, unknown> }

    expect(projection.auth).toEqual({ deviceId: 'device-1' })
    expect(externalWrite.auth).toEqual({
      deviceId: 'device-2',
      requiresReauthenticationOnNextStartup: true
    })
  })

  it('backfills new localAiCli providers on legacy 4-key settings and retains new provider defaults', () => {
    const migrated = resolveMainStorageValue(StorageList.APP_SETTING, {
      localAiCli: {
        enabled: true,
        defaultProvider: 'codex',
        terminalFontFamily: 'Menlo',
        providers: {
          pi: { enabled: true, executableOverride: ' /usr/local/bin/pi ' },
          codex: { enabled: true, executableOverride: '' },
          claude: { enabled: false, executableOverride: '' },
          'oh-my-pi': { enabled: false, executableOverride: '' }
        }
      }
    })

    expect(migrated.localAiCli).toMatchObject({
      enabled: true,
      defaultProvider: 'codex',
      terminalFontFamily: 'Menlo',
      providers: {
        pi: { enabled: true, executableOverride: '/usr/local/bin/pi' },
        codex: { enabled: true, executableOverride: '' },
        claude: { enabled: false, executableOverride: '' },
        'oh-my-pi': { enabled: false, executableOverride: '' },
        antigravity: { enabled: false, executableOverride: '' },
        opencode: { enabled: false, executableOverride: '' },
        gemini: { enabled: false, executableOverride: '' },
        kiro: { enabled: false, executableOverride: '' },
        cursor: { enabled: false, executableOverride: '' }
      }
    })

    const withNewDefault = resolveMainStorageValue(StorageList.APP_SETTING, {
      localAiCli: {
        enabled: true,
        defaultProvider: 'opencode',
        providers: {
          opencode: { enabled: true, executableOverride: '/opt/homebrew/bin/opencode' }
        }
      }
    })
    expect(withNewDefault.localAiCli.defaultProvider).toBe('opencode')
    expect(withNewDefault.localAiCli.providers.opencode).toEqual({
      enabled: true,
      executableOverride: '/opt/homebrew/bin/opencode'
    })
    expect(
      resolveMainStorageValue(StorageList.APP_SETTING, {
        localAiCli: { defaultProvider: 'unknown-provider' }
      }).localAiCli.defaultProvider
    ).toBeNull()
  })

  it('normalizes workspace custom project scripts entries', () => {
    expect(resolveMainStorageValue(StorageList.WORKSPACE_PROJECT_SCRIPTS, null)).toEqual({})
    expect(
      resolveMainStorageValue(StorageList.WORKSPACE_PROJECT_SCRIPTS, {
        ' /workspace/demo ': [
          { id: 's1', name: 'unit', command: ' pnpm test ' },
          { id: '', name: '', command: 'pnpm lint' },
          { id: 'blank', name: 'ignored', command: '   ' },
          null
        ],
        '': [{ id: 'x', name: 'x', command: 'echo x' }],
        bad: 'not-an-array'
      })
    ).toEqual({
      '/workspace/demo': [
        { id: 's1', name: 'unit', command: 'pnpm test' },
        { id: '/workspace/demo-1', name: 'pnpm lint', command: 'pnpm lint' }
      ]
    })
  })
})
