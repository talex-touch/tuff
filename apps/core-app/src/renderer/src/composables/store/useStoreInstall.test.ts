import type { StorePluginListItem } from './useStoreData'
import { PluginProviderType } from '@talex-touch/utils/plugin/providers/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  installFromSource: vi.fn(),
  enablePlugin: vi.fn(),
  getPlugin: vi.fn(),
  forTouchTip: vi.fn(),
  getTaskByPluginId: vi.fn(),
  isActiveStage: vi.fn(),
  getPluginVersionStatus: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({})
}))

vi.mock('@talex-touch/utils/transport/sdk/domains/plugin', () => ({
  createPluginSdk: () => ({
    installFromSource: mockState.installFromSource,
    enable: mockState.enablePlugin,
    get: mockState.getPlugin
  })
}))

vi.mock('vue-sonner', () => ({
  toast: {
    error: mockState.toastError
  }
}))

vi.mock('~/modules/auth/auth-env', () => ({
  getAuthBaseUrl: () => 'https://nexus.example.com'
}))

vi.mock('~/modules/install/install-manager', () => ({
  useInstallManager: () => ({
    getTaskByPluginId: mockState.getTaskByPluginId,
    isActiveStage: mockState.isActiveStage
  })
}))

vi.mock('~/modules/mention/dialog-mention', () => ({
  forTouchTip: mockState.forTouchTip
}))

vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  })
}))

vi.mock('./usePluginVersionStatus', () => ({
  usePluginVersionStatus: () => ({
    getPluginVersionStatus: mockState.getPluginVersionStatus
  })
}))

function createNpmPlugin(overrides: Partial<StorePluginListItem> = {}): StorePluginListItem {
  return {
    id: 'npm:@talex-touch/clipboard-history-plugin',
    name: 'Clipboard History',
    version: '1.2.0',
    description: 'Clipboard manager',
    downloadUrl:
      'https://registry.npmjs.org/@talex-touch/clipboard-history-plugin/-/clipboard-history-plugin-1.2.0.tgz',
    manifest: {
      id: 'com.talex.touch.clipboard-history',
      name: 'clipboard-history',
      sdkapi: 261011
    },
    install: {
      type: 'npm',
      packageName: '@talex-touch/clipboard-history-plugin',
      version: '1.2.0',
      registry: 'https://npm.example.com',
      ...({ distTag: 'latest' } as Record<string, unknown>)
    },
    metadata: {
      packageName: '@talex-touch/clipboard-history-plugin',
      registry: 'https://npm.example.com',
      distTag: 'latest',
      officialScope: true
    },
    providerId: 'npm-scope',
    providerName: 'NPM Package',
    providerType: 'npmPackage',
    providerTrustLevel: 'unverified',
    trusted: false,
    official: false,
    ...overrides
  }
}

describe('useStoreInstall', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockState.getTaskByPluginId.mockReturnValue(undefined)
    mockState.isActiveStage.mockReturnValue(false)
    mockState.getPluginVersionStatus.mockReturnValue({
      isInstalled: false,
      installedVersion: undefined,
      storeVersion: '1.2.0',
      hasUpgrade: false,
      sdkapi: 261011,
      isCompatible: true,
      isBundledManaged: false,
      compatibilityWarning: undefined
    })
    mockState.installFromSource.mockResolvedValue({ status: 'success' })
    mockState.enablePlugin.mockResolvedValue({ success: true })
    mockState.getPlugin.mockResolvedValue(null)
    mockState.forTouchTip.mockResolvedValue(undefined)
  })

  it('dispatches canonical npm:<pkg>@<version> source with PluginProviderType.NPM and registry metadata instead of tarball downloadUrl', async () => {
    const { useStoreInstall } = await import('./useStoreInstall')
    const { handleInstall } = useStoreInstall()

    await handleInstall(createNpmPlugin())

    expect(mockState.installFromSource).toHaveBeenCalledTimes(1)
    expect(mockState.installFromSource).toHaveBeenCalledWith({
      source: 'npm:@talex-touch/clipboard-history-plugin@1.2.0',
      hintType: PluginProviderType.NPM,
      metadata: expect.objectContaining({
        packageName: '@talex-touch/clipboard-history-plugin',
        version: '1.2.0',
        registry: 'https://npm.example.com',
        distTag: 'latest',
        officialScope: true,
        official: false,
        pluginId: 'com.talex.touch.clipboard-history',
        providerId: 'npm-scope',
        providerName: 'NPM Package',
        providerType: 'npmPackage',
        forceUpdate: false,
        autoReEnable: true
      }),
      clientMetadata: {
        pluginId: 'npm:@talex-touch/clipboard-history-plugin',
        pluginName: 'Clipboard History',
        providerId: 'npm-scope',
        providerName: 'NPM Package',
        packageName: '@talex-touch/clipboard-history-plugin'
      }
    })
  })

  it('installs npm plugins even when downloadUrl is empty and falls back to distTag when version is omitted', async () => {
    const { useStoreInstall } = await import('./useStoreInstall')
    const { handleInstall } = useStoreInstall()

    await handleInstall(
      createNpmPlugin({
        id: 'npm:tuff-plugin-weather',
        name: 'Weather',
        version: undefined,
        downloadUrl: '',
        install: {
          type: 'npm',
          packageName: 'tuff-plugin-weather',
          registry: 'https://registry.npmjs.org'
        },
        metadata: {
          distTag: 'beta',
          officialScope: false
        }
      })
    )

    expect(mockState.installFromSource).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'npm:tuff-plugin-weather@beta',
        hintType: PluginProviderType.NPM,
        metadata: expect.objectContaining({
          packageName: 'tuff-plugin-weather',
          registry: 'https://registry.npmjs.org',
          distTag: 'beta',
          providerType: 'npmPackage',
          official: false
        })
      })
    )
  })

  it('passes forceUpdate=true when upgrading an npm plugin after user confirmation', async () => {
    mockState.forTouchTip.mockImplementationOnce(
      async (
        _title: string,
        _message: string,
        actions: Array<{ onClick: () => Promise<boolean> }>
      ) => {
        await actions[0]?.onClick()
      }
    )

    const { useStoreInstall } = await import('./useStoreInstall')
    const { handleInstall } = useStoreInstall()

    await handleInstall(createNpmPlugin(), { isUpgrade: true, autoReEnable: true })

    expect(mockState.installFromSource).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'npm:@talex-touch/clipboard-history-plugin@1.2.0',
        hintType: PluginProviderType.NPM,
        metadata: expect.objectContaining({
          forceUpdate: true,
          autoReEnable: true
        })
      })
    )
  })

  it('preserves TPEX dispatch for tpexApi plugins', async () => {
    const { useStoreInstall } = await import('./useStoreInstall')
    const { handleInstall } = useStoreInstall()

    await handleInstall({
      id: 'com.tuffex.clipboard',
      name: 'Clipboard',
      version: '2.0.0',
      downloadUrl: '/api/downloads/clipboard.tpex',
      install: {
        type: 'url',
        url: '/api/downloads/clipboard.tpex',
        format: 'tpex'
      },
      providerId: 'tuff-nexus',
      providerName: 'Tuff Nexus',
      providerType: 'tpexApi',
      providerTrustLevel: 'official',
      trusted: true,
      official: true
    })

    expect(mockState.installFromSource).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'tpex:com.tuffex.clipboard@2.0.0',
        hintType: PluginProviderType.TPEX,
        metadata: expect.objectContaining({
          officialId: 'com.tuffex.clipboard',
          officialVersion: '2.0.0',
          official: true,
          providerType: 'tpexApi'
        })
      })
    )
  })

  it('surfaces failure dialog without calling installFromSource when npm package name is invalid', async () => {
    const { useStoreInstall } = await import('./useStoreInstall')
    const { handleInstall } = useStoreInstall()

    await handleInstall(
      createNpmPlugin({
        install: {
          type: 'npm',
          packageName: '../bad/package'
        }
      })
    )

    expect(mockState.installFromSource).not.toHaveBeenCalled()
    expect(mockState.forTouchTip).toHaveBeenCalledWith(
      'store.installation.failureTitle',
      expect.stringContaining('store.installation.reasons.sourceInvalid'),
      expect.any(Array)
    )
  })

  it('dispatches GitHub git-fallback plugins with GITHUB hintType via handleInstall', async () => {
    const { useStoreInstall } = await import('./useStoreInstall')
    const { handleInstall } = useStoreInstall()

    await handleInstall({
      id: 'github:alice/tuff-plugin-hello',
      name: 'Hello',
      version: '1.0.0',
      install: {
        type: 'git',
        repo: 'https://github.com/alice/tuff-plugin-hello',
        ref: 'v1.0.0'
      },
      providerId: 'github-releases',
      providerName: 'GitHub',
      providerType: 'repository',
      providerTrustLevel: 'unverified',
      trusted: false,
      official: false
    })

    expect(mockState.installFromSource).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'https://github.com/alice/tuff-plugin-hello/tree/v1.0.0',
        hintType: PluginProviderType.GITHUB,
        metadata: expect.objectContaining({
          official: false,
          officialSource: undefined,
          providerType: 'repository'
        })
      })
    )
  })

  it('asks whether to enable a newly installed plugin and enables it on confirmation', async () => {
    mockState.installFromSource.mockResolvedValue({
      status: 'success',
      manifest: { name: 'touch-music' }
    })
    mockState.getPlugin.mockResolvedValue({ name: 'touch-music', status: 2 })
    mockState.forTouchTip.mockImplementationOnce(
      async (
        _title: string,
        _message: string,
        actions: Array<{ content: string; onClick: () => Promise<boolean> }>
      ) => {
        expect(actions).toHaveLength(2)
        expect(actions[0]?.content).toBe('store.installation.enableNow')
        expect(actions[1]?.content).toBe('store.installation.enableLater')
        await actions[0]?.onClick()
      }
    )

    const { useStoreInstall } = await import('./useStoreInstall')
    const { handleInstall } = useStoreInstall()

    await handleInstall(createNpmPlugin({ name: 'touch-music' }))

    expect(mockState.enablePlugin).toHaveBeenCalledWith({ name: 'touch-music' })
  })

  it('asks whether to enable an updated plugin when it is not yet enabled after upgrade', async () => {
    mockState.installFromSource.mockResolvedValue({
      status: 'success',
      manifest: { name: 'touch-browser-open' }
    })
    mockState.getPlugin.mockResolvedValue({ name: 'touch-browser-open', status: 2 })
    mockState.forTouchTip
      // First dialog: confirm upgrade
      .mockImplementationOnce(
        async (
          _title: string,
          _message: string,
          actions: Array<{ onClick: () => Promise<boolean> }>
        ) => {
          await actions[0]?.onClick()
        }
      )
      // Second dialog: post-upgrade enable prompt
      .mockImplementationOnce(
        async (
          title: string,
          message: string,
          actions: Array<{ content: string; onClick: () => Promise<boolean> }>
        ) => {
          expect(title).toBe('store.upgradeDialog.successTitle')
          expect(message).toContain('store.upgradeDialog.enablePromptMessage')
          expect(actions).toHaveLength(2)
          await actions[0]?.onClick()
        }
      )

    const { useStoreInstall } = await import('./useStoreInstall')
    const { handleInstall } = useStoreInstall()

    await handleInstall(createNpmPlugin({ name: 'touch-browser-open' }), {
      isUpgrade: true,
      autoReEnable: true
    })

    expect(mockState.enablePlugin).toHaveBeenCalledWith({ name: 'touch-browser-open' })
  })
})

describe('resolveStoreInstallTarget', () => {
  it('routes tpexApi plugins to tpex registry source', async () => {
    const { resolveStoreInstallTarget } = await import('./useStoreInstall')
    const target = resolveStoreInstallTarget(
      {
        id: 'clipboard-history',
        name: 'Clipboard History',
        version: '1.2.0',
        downloadUrl: 'https://tuff.tagzxia.com/downloads/clipboard-history.tpex',
        providerId: 'tuff-nexus',
        providerName: 'Tuff Nexus',
        providerType: 'tpexApi',
        providerTrustLevel: 'official',
        trusted: true
      },
      'https://tuff.tagzxia.com'
    )

    expect(target).toEqual({
      source: 'tpex:clipboard-history@1.2.0',
      hintType: PluginProviderType.TPEX
    })
  })

  it('routes npmPackage plugins through NpmPluginProvider with optional custom registry', async () => {
    const { resolveStoreInstallTarget } = await import('./useStoreInstall')
    const target = resolveStoreInstallTarget(
      {
        id: 'npm:@tuff/demo',
        name: '@tuff/demo',
        version: '0.5.0',
        downloadUrl: 'https://registry.npmmirror.com/@tuff/demo/-/demo-0.5.0.tgz',
        install: {
          type: 'npm',
          packageName: '@tuff/demo',
          version: '0.5.0',
          registry: 'https://registry.npmmirror.com'
        },
        providerId: 'npm-scope',
        providerName: 'NPM Mirror',
        providerType: 'npmPackage',
        providerTrustLevel: 'unverified',
        trusted: false
      },
      'https://tuff.tagzxia.com'
    )

    expect(target).toEqual({
      source: 'npm:@tuff/demo@0.5.0',
      hintType: PluginProviderType.NPM,
      registry: 'https://registry.npmmirror.com'
    })
  })

  it('routes GitHub repository plugins with git fallback when no release asset exists', async () => {
    const { resolveStoreInstallTarget } = await import('./useStoreInstall')
    const target = resolveStoreInstallTarget(
      {
        id: 'github:alice/tuff-plugin-hello',
        name: 'Hello',
        version: '1.0.0',
        install: {
          type: 'git',
          repo: 'https://github.com/alice/tuff-plugin-hello',
          ref: 'v1.0.0'
        },
        providerId: 'github-releases',
        providerName: 'GitHub',
        providerType: 'repository',
        providerTrustLevel: 'unverified',
        trusted: false
      },
      'https://tuff.tagzxia.com'
    )

    expect(target).toEqual({
      source: 'https://github.com/alice/tuff-plugin-hello/tree/v1.0.0',
      hintType: PluginProviderType.GITHUB
    })
  })

  it('routes GitHub release download URLs with GITHUB hintType', async () => {
    const { resolveStoreInstallTarget } = await import('./useStoreInstall')
    const target = resolveStoreInstallTarget(
      {
        id: 'github:alice/tuff-plugin-hello',
        name: 'Hello',
        version: '1.1.0',
        downloadUrl:
          'https://github.com/alice/tuff-plugin-hello/releases/download/v1.1.0/hello.tpex',
        providerId: 'github-releases',
        providerName: 'GitHub',
        providerType: 'repository',
        providerTrustLevel: 'unverified',
        trusted: false
      },
      'https://tuff.tagzxia.com'
    )

    expect(target).toEqual({
      source: 'https://github.com/alice/tuff-plugin-hello/releases/download/v1.1.0/hello.tpex',
      hintType: PluginProviderType.GITHUB
    })
  })
})
