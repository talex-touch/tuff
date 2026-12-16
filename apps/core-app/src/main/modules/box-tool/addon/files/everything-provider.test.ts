import { afterEach, describe, expect, it, vi } from 'vitest'
import { t } from '../../../../utils/i18n-helper'

const {
  transportOn,
  appTaskWaitForIdle,
  iconWorkerExtract,
  iconServiceGetFileIconPath,
  execFileMock,
  spawnMock,
  accessMock,
  shellOpenPathMock,
  mkdirMock,
  readFileMock,
  readdirMock,
  writeFileMock,
  fileProviderOnSearch,
  downloadCenterAddTaskMock,
  downloadCenterGetTaskStatusMock,
  zipUncompressMock
} = vi.hoisted(() => ({
  transportOn: vi.fn(),
  appTaskWaitForIdle: vi.fn(() => Promise.resolve()),
  iconWorkerExtract: vi.fn(() => Promise.resolve<Buffer | null>(null)),
  iconServiceGetFileIconPath: vi.fn<(filePath: string, size?: number) => Promise<string | null>>(
    () => Promise.resolve(null)
  ),
  execFileMock: vi.fn(),
  spawnMock: vi.fn(() => ({
    once: vi.fn(),
    unref: vi.fn()
  })),
  accessMock: vi.fn(),
  shellOpenPathMock: vi.fn(),
  mkdirMock: vi.fn(() => Promise.resolve()),
  readFileMock: vi.fn(() => Promise.resolve(Buffer.from('fixture'))),
  readdirMock: vi.fn(),
  writeFileMock: vi.fn(() => Promise.resolve()),
  fileProviderOnSearch: vi.fn(() => Promise.resolve({ items: [] as Array<unknown> })),
  downloadCenterAddTaskMock: vi.fn(),
  downloadCenterGetTaskStatusMock: vi.fn(),
  zipUncompressMock: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: vi.fn(() => '/tmp/tuff-core-app'),
    getPath: vi.fn((name: string) => {
      const roots: Record<string, string> = {
        home: '/tmp/tuff-home',
        userData: '/tmp/tuff-user-data',
        temp: '/tmp/tuff-temp',
        cache: '/tmp/tuff-cache'
      }
      const resolved = roots[name]
      if (!resolved) throw new Error(`Unexpected Electron app path: ${name}`)
      return resolved
    })
  },
  shell: {
    openPath: shellOpenPathMock
  }
}))

vi.mock('node:child_process', () => ({
  execFile: execFileMock,
  spawn: spawnMock
}))

vi.mock('node:fs/promises', () => ({
  default: {
    access: accessMock,
    mkdir: mkdirMock,
    readFile: readFileMock,
    readdir: readdirMock,
    writeFile: writeFileMock
  },
  access: accessMock,
  mkdir: mkdirMock,
  readFile: readFileMock,
  readdir: readdirMock,
  writeFile: writeFileMock
}))

vi.mock('compressing', () => ({
  default: {
    zip: {
      uncompress: zipUncompressMock
    }
  }
}))

vi.mock('../../../download/download-center', () => ({
  downloadCenterModule: {
    addTask: downloadCenterAddTaskMock,
    getTaskStatus: downloadCenterGetTaskStatusMock
  }
}))

vi.mock('../../../storage', () => ({
  getMainConfig: vi.fn(() => ({ enabled: true })),
  saveMainConfig: vi.fn()
}))

vi.mock('@talex-touch/utils/common/logger', () => ({
  getLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn()
  }))
}))

vi.mock('@talex-touch/utils/transport/main', () => ({
  getTuffTransportMain: vi.fn(() => ({
    on: transportOn
  }))
}))

vi.mock('../../search-engine/search-logger', () => ({
  searchLogger: {
    logProviderSearch: vi.fn()
  }
}))

vi.mock('../../../../service/app-task-gate', () => ({
  appTaskGate: {
    waitForIdle: appTaskWaitForIdle
  }
}))

vi.mock('./workers/icon-worker-client', () => ({
  IconWorkerClient: vi.fn(function () {
    return {
      extract: iconWorkerExtract,
      getStatus: vi.fn(),
      shutdown: vi.fn()
    }
  })
}))

vi.mock('../../../../service/icon-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../service/icon-service')>()
  // Producing the icon is the domain service's job: it stages real bytes and returns the cache path
  // the renderer loads. Only that one call is replaced here — the rest of the service (and the
  // worker plumbing it is mocked against) stays real for every other test in this file.
  actual.iconService.getFileIconPath = iconServiceGetFileIconPath
  return actual
})

vi.mock('./file-provider', () => ({
  fileProvider: {
    onSearch: fileProviderOnSearch
  }
}))

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { everythingProvider } from './everything-provider'
import { EverythingBackendService } from './everything-backend-service'
import { EverythingInstallService } from './everything-install-service'
import {
  buildEverythingQuery,
  parseEverythingCliOutput,
  parseEverythingSdkOutput
} from './everything-parser'
import { DownloadStatus } from '@talex-touch/utils'
import { toTfileUrl } from '@talex-touch/utils/network'
import { configureAdditionalAllowedLocalFileRoots } from '../../../../utils/local-file-policy'
import {
  everythingSetCliPathEvent,
  everythingInstallStartEvent,
  everythingInstallStatusEvent,
  everythingStatusEvent,
  everythingTestEvent,
  everythingToggleEvent
} from '../../../../../shared/events/everything'

/**
 * A real 1x1 PNG. A generated icon reaches the renderer as the cache path it was written to, and the
 * item pipeline drops a path that cannot be read, so icon fixtures have to exist on disk.
 */
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64'
)

const initialManagedSdkDllPath = process.env.TALEX_EVERYTHING_DLL_PATH

interface MutableEverythingProvider {
  backend: string
  isAvailable: boolean
  isEnabled: boolean
  isSearchReady: () => boolean
  initializationError: Error | null
  lastBackendError: string | null
  backendAttemptErrors: Record<string, string>
  pathFilteringStatus: {
    enabled: boolean
    allowedRootCount: number
    lastRawResultCount: number | null
    lastFilteredResultCount: number | null
    lastDroppedResultCount: number | null
    lastChecked: number | null
    reason: string | null
  }
  installationStatus: {
    supported: boolean
    state: string
    recommendation: string
    everythingInstalled: boolean | null
    everythingRunning: boolean | null
    serviceRunning: boolean | null
    cliFound: boolean
    appPath: string | null
    cliPath: string | null
    checkedAt: number | null
    reason: string | null
  }
  diagnostics: { stages: Record<string, unknown>; lastUpdated: number | null }
  sdkAddon: unknown
  everythingVersion: string | null
  esPath: string | null
  configuredCliPath: string | null
  backendService: EverythingBackendService
  installService: EverythingInstallService
  installJob: unknown
  portableIndexRepairAttempted: boolean
  iconCache: Map<string, string>
  iconExtractions: Map<string, Promise<string | null>>
  searchEverything: (query: string, maxResults: number, signal?: AbortSignal) => Promise<unknown[]>
  searchEverythingWithSdk: (
    query: string,
    maxResults: number,
    signal?: AbortSignal
  ) => Promise<unknown[]>
  ensureCliFallback: () => Promise<void>
  searchEverythingWithCli: (
    query: string,
    maxResults: number,
    signal?: AbortSignal
  ) => Promise<unknown[]>
  tryInitializeSdkBackend: () => Promise<boolean>
  tryInitializeCliBackend: () => Promise<boolean>
  detectEverything: () => Promise<void>
  buildUnavailableNotice: (query: { text: string; inputs: unknown[] }) => unknown
  isEverythingProcessRunning: () => Promise<boolean | null>
  ensureEverythingAppRunning: () => Promise<boolean>
  shouldRepairPortableEmptyDatabase: () => Promise<boolean>
  repairPortableEverythingIndexForCli: () => Promise<boolean>
  runEverythingInstallJob: (job: unknown) => Promise<void>
  getStatusSnapshot: () => {
    pathFiltering: MutableEverythingProvider['pathFilteringStatus']
    installation?: MutableEverythingProvider['installationStatus']
  }
  refreshInstallationStatus: () => Promise<void>
  onSearch: (
    query: { text: string; inputs: unknown[] },
    signal: AbortSignal
  ) => Promise<{
    items?: Array<{
      render?: {
        basic?: {
          title?: string
          icon?: {
            type?: string
            value?: string
          }
        }
      }
      meta?: {
        fileSearchContext?: {
          path?: string
          source?: string
          backend?: string
          score?: number
        }
      }
    }>
  }>
  refreshBackendState: (reason: 'startup' | 'manual-check' | 'toggle-enable') => Promise<boolean>
  registerChannels: (context: { touchApp: { channel: unknown } }) => void
  onDestroy: () => void
  channelDisposers: Array<() => void>
  onLoad: (context: { touchApp: { channel: unknown } }) => Promise<void>
  startupRefreshPromise: Promise<void> | null
}

function buildResult(path: string) {
  return {
    path,
    name: 'demo.txt',
    extension: 'txt',
    size: 16,
    mtime: new Date('2026-01-01T00:00:00.000Z'),
    ctime: new Date('2026-01-01T00:00:00.000Z'),
    isDir: false
  }
}

function getTransportHandler<THandler>(event: { toEventName: () => string }): THandler {
  const handler = transportOn.mock.calls.find(([registeredEvent]) => {
    return registeredEvent?.toEventName?.() === event.toEventName()
  })?.[1] as THandler | undefined

  expect(handler).toBeTypeOf('function')
  return handler as THandler
}

async function withPlatform<T>(platform: NodeJS.Platform, run: () => Promise<T> | T): Promise<T> {
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true
  })
  try {
    return await run()
  } finally {
    Object.defineProperty(process, 'platform', {
      value: originalPlatform,
      configurable: true
    })
  }
}

afterEach(() => {
  const provider = everythingProvider as unknown as MutableEverythingProvider
  provider.backend = 'unavailable'
  provider.isAvailable = false
  provider.isEnabled = true
  provider.initializationError = null
  provider.lastBackendError = null
  provider.backendAttemptErrors = {}
  provider.pathFilteringStatus = {
    enabled: false,
    allowedRootCount: 0,
    lastRawResultCount: null,
    lastFilteredResultCount: null,
    lastDroppedResultCount: null,
    lastChecked: null,
    reason: 'everything-independent-backend'
  }
  provider.installationStatus = {
    supported: true,
    state: 'unknown',
    recommendation: 'check-manually',
    everythingInstalled: null,
    everythingRunning: null,
    serviceRunning: null,
    cliFound: false,
    appPath: null,
    cliPath: null,
    checkedAt: null,
    reason: null
  }
  provider.diagnostics = { stages: {}, lastUpdated: null }
  provider.sdkAddon = null
  provider.everythingVersion = null
  provider.esPath = null
  provider.configuredCliPath = null
  provider.installJob = null
  provider.portableIndexRepairAttempted = false
  provider.startupRefreshPromise = null
  provider.iconCache.clear()
  provider.iconExtractions.clear()

  transportOn.mockReset()
  appTaskWaitForIdle.mockReset()
  appTaskWaitForIdle.mockResolvedValue(undefined)
  iconWorkerExtract.mockReset()
  iconWorkerExtract.mockResolvedValue(null)
  iconServiceGetFileIconPath.mockReset()
  iconServiceGetFileIconPath.mockResolvedValue(null)
  execFileMock.mockReset()
  spawnMock.mockReset()
  spawnMock.mockReturnValue({
    once: vi.fn(),
    unref: vi.fn()
  })
  accessMock.mockReset()
  accessMock.mockResolvedValue(undefined)
  mkdirMock.mockReset()
  mkdirMock.mockResolvedValue(undefined)
  readFileMock.mockReset()
  readFileMock.mockResolvedValue(Buffer.from('fixture'))
  readdirMock.mockReset()
  shellOpenPathMock.mockReset()
  shellOpenPathMock.mockResolvedValue('')
  writeFileMock.mockReset()
  writeFileMock.mockResolvedValue(undefined)
  fileProviderOnSearch.mockReset()
  fileProviderOnSearch.mockResolvedValue({ items: [] as Array<unknown> })
  downloadCenterAddTaskMock.mockReset()
  downloadCenterGetTaskStatusMock.mockReset()
  zipUncompressMock.mockReset()
  zipUncompressMock.mockResolvedValue(undefined)
  vi.restoreAllMocks()
  if (initialManagedSdkDllPath === undefined) {
    delete process.env.TALEX_EVERYTHING_DLL_PATH
  } else {
    process.env.TALEX_EVERYTHING_DLL_PATH = initialManagedSdkDllPath
  }
})

describe('everything-provider fallback chain', () => {
  // transportOn is a bare vi.fn() elsewhere, so it returns undefined and the provider collects
  // nothing — which is why the pre-existing 51 cases pass either way. These two hand it a real
  // disposer, which is the only shape in which the leak is observable.
  it('releases every transport listener it registered when the provider is destroyed', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      vi.spyOn(provider, 'refreshBackendState').mockResolvedValue(false)
      appTaskWaitForIdle.mockImplementation(() => new Promise(() => {}))
      const disposers: Array<() => void> = []
      transportOn.mockImplementation(() => {
        const dispose = vi.fn()
        disposers.push(dispose)
        return dispose
      })

      await provider.onLoad({ touchApp: { channel: {} } })
      expect(disposers).toHaveLength(6)
      expect(provider.channelDisposers).toHaveLength(6)

      provider.onDestroy()

      for (const dispose of disposers) expect(dispose).toHaveBeenCalledTimes(1)
      expect(provider.channelDisposers).toHaveLength(0)
    })
  })

  // registerChannels runs from onLoad, and onLoad can run again on a provider reload. Without the
  // release at the top of registerChannels the second pass would stack a second set of six on the
  // same events, and the first set would be unreachable — a leak that only shows up after a reload.
  it('does not stack listeners when channels are registered twice', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      const disposers: Array<() => void> = []
      transportOn.mockImplementation(() => {
        const dispose = vi.fn()
        disposers.push(dispose)
        return dispose
      })

      provider.registerChannels({ touchApp: { channel: {} } })
      provider.registerChannels({ touchApp: { channel: {} } })

      expect(disposers).toHaveLength(12)
      expect(provider.channelDisposers).toHaveLength(6)
      for (const dispose of disposers.slice(0, 6)) expect(dispose).toHaveBeenCalledTimes(1)
      for (const dispose of disposers.slice(6)) expect(dispose).not.toHaveBeenCalled()
    })
  })

  it('loads settings and channels without blocking on startup backend detection', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      const refreshSpy = vi.spyOn(provider, 'refreshBackendState').mockResolvedValue(false)
      appTaskWaitForIdle.mockImplementation(() => new Promise(() => {}))

      await provider.onLoad({ touchApp: { channel: {} } })

      expect(transportOn).toHaveBeenCalledTimes(6)
      expect(refreshSpy).not.toHaveBeenCalled()
      expect(provider.startupRefreshPromise).toBeInstanceOf(Promise)
    })
  })

  it('falls back to CLI when SDK runtime search fails', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'sdk-napi'
    provider.isAvailable = true

    const sdkError = new Error('sdk runtime failed')
    const cliResults = [buildResult('C:/demo.txt')]

    const sdkSearchSpy = vi.spyOn(provider, 'searchEverythingWithSdk').mockRejectedValue(sdkError)

    const ensureCliSpy = vi.spyOn(provider, 'ensureCliFallback').mockImplementation(async () => {
      provider.backend = 'cli'
      provider.isAvailable = true
    })

    const cliSearchSpy = vi.spyOn(provider, 'searchEverythingWithCli').mockResolvedValue(cliResults)

    const results = await provider.searchEverything('demo', 10)

    expect(sdkSearchSpy).toHaveBeenCalledWith('demo', 10, undefined)
    expect(ensureCliSpy).toHaveBeenCalledTimes(1)
    expect(cliSearchSpy).toHaveBeenCalledWith('demo', 10, undefined)
    expect(provider.lastBackendError).toBe('sdk runtime failed')
    expect(provider.backend).toBe('cli')
    expect(results).toEqual(cliResults)
  })

  it('configures the managed SDK path without replacing an explicit path', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      const managedSdkPath = provider.installService.resolvePaths().sdkDllPath
      appTaskWaitForIdle.mockImplementation(() => new Promise(() => {}))

      delete process.env.TALEX_EVERYTHING_DLL_PATH
      await provider.onLoad({ touchApp: { channel: {} } })
      expect(process.env.TALEX_EVERYTHING_DLL_PATH).toBe(managedSdkPath)

      process.env.TALEX_EVERYTHING_DLL_PATH = 'D:\\Custom\\Everything.dll'
      await provider.onLoad({ touchApp: { channel: {} } })
      expect(process.env.TALEX_EVERYTHING_DLL_PATH).toBe('D:\\Custom\\Everything.dll')
    })
  })

  it('starts Everything and retries CLI search when IPC window is missing', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.backend = 'cli'
      provider.isAvailable = true
      provider.esPath = 'C:\\Users\\demo\\AppData\\Local\\Tuff\\EverythingCLI\\es.exe'

      vi.spyOn(provider, 'isEverythingProcessRunning').mockResolvedValue(false)
      vi.spyOn(provider.installService, 'findExistingPath').mockResolvedValue(
        'C:\\Users\\demo\\AppData\\Local\\Tuff\\Everything\\Everything.exe'
      )
      const startSpy = vi
        .spyOn(provider.installService, 'startPortableAndWait')
        .mockResolvedValue(undefined)
      vi.spyOn(provider, 'refreshInstallationStatus').mockResolvedValue(undefined)

      execFileMock
        .mockImplementationOnce((_file, _args, _options, callback) => {
          callback(
            Object.assign(
              new Error(
                'Error 8: Everything IPC window not found. Please make sure Everything is running.'
              ),
              { code: 8 }
            )
          )
        })
        .mockImplementationOnce((_file, _args, _options, callback) => {
          callback(null, {
            stdout: 'C:\\Reports\\demo.txt,16,2026-01-01T00:00:00.000Z,2026-01-01T00:00:00.000Z'
          })
        })

      const results = await provider.searchEverythingWithCli('TXT', 10)

      expect(startSpy).toHaveBeenCalledWith(
        'C:\\Users\\demo\\AppData\\Local\\Tuff\\Everything\\Everything.exe'
      )
      expect(execFileMock).toHaveBeenCalledTimes(2)
      expect(execFileMock).toHaveBeenNthCalledWith(
        2,
        'C:\\Users\\demo\\AppData\\Local\\Tuff\\EverythingCLI\\es.exe',
        [
          'TXT',
          '-n',
          '10',
          '-sort',
          'path',
          '-full-path-and-name',
          '-size',
          '-dm',
          '-dc',
          '-csv',
          '-no-header'
        ],
        expect.objectContaining({
          timeout: 5000,
          windowsHide: true
        }),
        expect.any(Function)
      )
      expect(results).toEqual([expect.objectContaining({ path: 'C:\\Reports\\demo.txt' })])
      expect(provider.backend).toBe('cli')
      expect(provider.isAvailable).toBe(true)
    })
  })

  it.each([
    { name: 'x64 hosts', environment: {}, sdkDllName: 'Everything64.dll' },
    {
      name: 'x86 hosts',
      environment: { PROCESSOR_ARCHITECTURE: 'x86' },
      sdkDllName: 'Everything32.dll'
    },
    {
      name: 'ARM64 hosts detected through WoW64',
      environment: {
        PROCESSOR_ARCHITECTURE: 'x86',
        PROCESSOR_ARCHITEW6432: 'ARM64'
      },
      sdkDllName: 'EverythingARM64.dll'
    }
  ])('resolves the managed SDK DLL for $name', ({ environment, sdkDllName }) => {
    const service = new EverythingInstallService({
      env: { ...environment, LOCALAPPDATA: '/fixtures/local-app-data' }
    })

    const paths = service.resolvePaths()

    expect(paths.sdkDir).toContain('EverythingSDK')
    expect(paths.sdkDllPath).toContain(paths.sdkDir)
    expect(paths.sdkDllPath).toMatch(/[\\/]dll[\\/]/)
    expect(paths.sdkDllPath.endsWith(sdkDllName)).toBe(true)
  })

  it('resolves the portable Everything executable case-insensitively', async () => {
    await withPlatform('win32', async () => {
      const installService = new EverythingInstallService({ platform: 'win32' })

      accessMock.mockRejectedValue(new Error('ENOENT'))
      readdirMock.mockImplementation(async (dir: string) => {
        if (dir === 'C:\\Users\\demo\\AppData\\Local\\Tuff\\Everything') {
          return [{ name: 'everything.exe' }]
        }
        return []
      })

      await expect(
        installService.findExistingPath([
          'C:\\Users\\demo\\AppData\\Local\\Tuff\\Everything\\Everything.exe'
        ])
      ).resolves.toBe('C:\\Users\\demo\\AppData\\Local\\Tuff\\Everything\\everything.exe')
    })
  })

  it('starts only managed portable Everything with the Tuff config file', async () => {
    await withPlatform('win32', async () => {
      const installService = new EverythingInstallService({ platform: 'win32' })
      const paths = installService.resolvePaths()

      installService.startPortable(paths.everythingExe)
      installService.startPortable('C:\\Program Files\\Everything\\Everything.exe')

      expect(spawnMock).toHaveBeenNthCalledWith(
        1,
        paths.everythingExe,
        ['-config', paths.configPath, '-startup'],
        expect.objectContaining({
          detached: true,
          windowsHide: true
        })
      )
      expect(spawnMock).toHaveBeenNthCalledWith(
        2,
        'C:\\Program Files\\Everything\\Everything.exe',
        ['-startup'],
        expect.objectContaining({
          detached: true,
          windowsHide: true
        })
      )
    })
  })

  it('writes portable Everything folder index config without quoting Windows roots', async () => {
    await withPlatform('win32', async () => {
      const installService = new EverythingInstallService({ platform: 'win32' })

      const config = installService.buildPortableConfig(['C:\\Users\\demo\\Desktop', 'D:\\Work'])

      expect(config).toContain('folders=C:\\Users\\demo\\Desktop,D:\\Work')
      expect(config).toContain('folder_monitor_changes=1,1')
      expect(config).toContain('folder_buffer_size_list=65536,65536')
      expect(config.split(/\r?\n/).find((line) => line.startsWith('folders='))).not.toContain(
        'folders="'
      )
    })
  })

  it('repairs an empty portable Everything database and retries the query once', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.backend = 'cli'
      provider.isAvailable = true
      provider.esPath = provider.installService.resolvePaths().cliPath

      vi.spyOn(provider.installService, 'isPortableConfigStale').mockResolvedValue(false)
      const repairSpy = vi
        .spyOn(provider.installService, 'repairPortableIndex')
        .mockResolvedValue(true)

      execFileMock
        .mockImplementationOnce((_file, _args, _options, callback) => {
          callback(null, { stdout: '' })
        })
        .mockImplementationOnce((_file, _args, _options, callback) => {
          callback(null, { stdout: '0' })
        })
        .mockImplementationOnce((_file, _args, _options, callback) => {
          callback(null, {
            stdout: '"C:\\Users\\demo\\Desktop\\aaa.txt",38,2026/06/20 02:30,2026/06/20 02:29'
          })
        })

      const results = await provider.searchEverythingWithCli('aaa', 10)

      expect(repairSpy).toHaveBeenCalledTimes(1)
      expect(execFileMock).toHaveBeenNthCalledWith(
        2,
        provider.esPath,
        ['-timeout', '2000', '-get-result-count', '*'],
        expect.objectContaining({ timeout: 3500, windowsHide: true }),
        expect.any(Function)
      )
      expect(results).toEqual([
        expect.objectContaining({ path: 'C:\\Users\\demo\\Desktop\\aaa.txt' })
      ])
    })
  })

  it('repairs a stale managed portable Everything config before retrying zero results', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.backend = 'cli'
      provider.isAvailable = true
      provider.esPath = provider.installService.resolvePaths().cliPath

      vi.spyOn(provider.installService, 'isPortableConfigStale').mockResolvedValue(true)
      const repairSpy = vi
        .spyOn(provider.installService, 'repairPortableIndex')
        .mockResolvedValue(true)

      execFileMock
        .mockImplementationOnce((_file, _args, _options, callback) => {
          callback(null, { stdout: '' })
        })
        .mockImplementationOnce((_file, _args, _options, callback) => {
          callback(null, {
            stdout: '"C:\\Users\\demo\\Desktop\\aaa.txt",38,2026/06/20 02:30,2026/06/20 02:29'
          })
        })

      const results = await provider.searchEverythingWithCli('aaa', 10)

      expect(repairSpy).toHaveBeenCalledTimes(1)
      expect(execFileMock).toHaveBeenCalledTimes(2)
      expect(results).toEqual([
        expect.objectContaining({ path: 'C:\\Users\\demo\\Desktop\\aaa.txt' })
      ])
    })
  })

  it('switches to unavailable when SDK fails and CLI fallback cannot initialize', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'sdk-napi'
    provider.isAvailable = true

    vi.spyOn(provider, 'searchEverythingWithSdk').mockRejectedValue(new Error('sdk exploded'))
    const cliSearchSpy = vi.spyOn(provider, 'searchEverythingWithCli').mockResolvedValue([])
    const tryCliSpy = vi.spyOn(provider, 'tryInitializeCliBackend').mockResolvedValue(false)

    await expect(provider.searchEverything('demo', 10)).rejects.toMatchObject({
      name: 'EverythingSearchFallbackError',
      message: 'sdk exploded'
    })

    expect(tryCliSpy).toHaveBeenCalledTimes(1)
    expect(cliSearchSpy).not.toHaveBeenCalled()
    expect(provider.backend).toBe('unavailable')
    expect(provider.isAvailable).toBe(false)
    expect(provider.initializationError).toBeInstanceOf(Error)
    expect(provider.lastBackendError).toBe('sdk exploded')
  })

  it('builds an explicit unavailable notice when Everything is disabled', () => {
    return withPlatform('win32', () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.isEnabled = false
      provider.isAvailable = false

      const item = provider.buildUnavailableNotice({ text: 'report', inputs: [] }) as {
        render?: { basic?: { title?: string; description?: string } }
        actions?: Array<{
          id?: string
          type?: string
          payload?: {
            path?: string
          }
        }>
      } | null

      expect(item?.render?.basic?.title).toBe(t('coreBox.everythingNotice.title'))
      expect(item?.render?.basic?.description).toBe(t('coreBox.everythingNotice.disabled'))
      expect(item?.actions).toEqual([
        expect.objectContaining({
          id: 'open-everything-settings',
          type: 'navigate',
          payload: expect.objectContaining({ path: '/setting?section=everything' })
        })
      ])
    })
  })

  it('keeps multi-word queries unquoted unless the user provided quotes', () => {
    expect(buildEverythingQuery('quarterly report')).toBe('quarterly report')
    expect(buildEverythingQuery('"quarterly report"')).toBe('"quarterly report"')
    expect(buildEverythingQuery(' ext:pdf report ')).toBe('ext:pdf report')
  })

  it('parses CLI CSV output with commas, quotes and non-ASCII paths', () => {
    const rows = parseEverythingCliOutput(
      [
        String.raw`"C:\Reports, FY26\roadmap ""final"".txt","42","2026-01-02T03:04:05.000Z","2026-01-01T00:00:00.000Z"`,
        String.raw`"C:\用户\计划,草案.md","","bad-date",""`
      ].join('\n')
    )

    expect(rows).toHaveLength(2)
    expect(rows[0].path).toBe('C:\\Reports, FY26\\roadmap "final".txt')
    expect(rows[0].name).toBe('roadmap "final".txt')
    expect(rows[0].size).toBe(42)
    expect(rows[1].path).toBe('C:\\用户\\计划,草案.md')
    expect(rows[1].size).toBe(0)
  })

  it('preserves folder metadata from SDK results', () => {
    const rows = parseEverythingSdkOutput([
      {
        fullPath: 'C:\\Projects\\Tuff',
        name: 'Tuff',
        isFolder: true,
        size: 0,
        dateModified: '2026-01-01T00:00:00.000Z'
      }
    ])

    expect(rows).toEqual([
      expect.objectContaining({
        path: 'C:\\Projects\\Tuff',
        isDir: true
      })
    ])
  })

  it('returns Everything backend results independently from File Index roots', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'cli'
    provider.isAvailable = true

    const allowed = buildResult('C:\\Users\\demo\\Documents\\allowed.txt')
    const systemResult = buildResult('C:\\Windows\\not-filtered-by-everything.txt')
    vi.spyOn(provider, 'searchEverythingWithCli').mockResolvedValue([allowed, systemResult])

    const results = await provider.searchEverything('demo', 10)

    expect(results).toEqual([allowed, systemResult])
    expect(provider.pathFilteringStatus).toEqual(
      expect.objectContaining({
        enabled: false,
        allowedRootCount: 0,
        lastRawResultCount: null,
        lastFilteredResultCount: null,
        lastDroppedResultCount: null,
        reason: 'everything-independent-backend'
      })
    )
  })

  it('keeps Everything path filtering status disabled in status snapshots', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'cli'
    provider.isAvailable = true

    expect(provider.getStatusSnapshot().pathFiltering).toEqual(
      expect.objectContaining({
        enabled: false,
        allowedRootCount: 0,
        lastRawResultCount: null,
        lastFilteredResultCount: null,
        lastDroppedResultCount: null,
        reason: 'everything-independent-backend'
      })
    )
  })

  it('attaches AI-safe file context metadata to Everything results', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'cli'
    provider.isAvailable = true
    provider.isEnabled = true

    vi.spyOn(provider, 'searchEverything').mockResolvedValue([buildResult('C:/demo.txt')])

    const result = await withPlatform('win32', () =>
      provider.onSearch({ text: 'demo', inputs: [] }, new AbortController().signal)
    )

    expect(result.items?.[0]?.meta?.fileSearchContext).toEqual(
      expect.objectContaining({
        path: 'C:/demo.txt',
        source: 'everything',
        backend: 'cli',
        score: expect.any(Number)
      })
    )
  })

  it('filters internal metadata before Everything item construction', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'cli'
    provider.isAvailable = true
    provider.isEnabled = true

    const searchSpy = vi
      .spyOn(provider, 'searchEverything')
      .mockResolvedValue([
        buildResult('C:/Users/demo/Music/Library.tvdb'),
        buildResult('C:/Users/demo/Music/Genius.itdb'),
        buildResult('C:/Users/demo/Music/Media.localized'),
        buildResult('C:/Users/demo/Downloads/WeTypeInstaller_3000.zip'),
        buildResult('C:/Users/demo/Pictures/Screenshot.png')
      ])

    const result = await withPlatform('win32', () =>
      provider.onSearch({ text: 'demo', inputs: [] }, new AbortController().signal)
    )

    expect(result.items?.map((item) => item.meta?.fileSearchContext?.path)).toEqual([
      'C:/Users/demo/Downloads/WeTypeInstaller_3000.zip',
      'C:/Users/demo/Pictures/Screenshot.png'
    ])
    expect(searchSpy).toHaveBeenCalledWith(expect.any(String), 100, expect.any(AbortSignal))
  })

  it('returns slim Everything results and reuses warmed icons after initial placeholder', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'cli'
    provider.isAvailable = true
    provider.isEnabled = true

    vi.spyOn(provider, 'searchEverything').mockResolvedValue([buildResult('C:/demo.txt')])

    // Icon production belongs to the domain service: it stages the image and hands back the cache
    // path. That path is only usable if the file is really there, so the fixture is a real PNG.
    const iconDir = fs.mkdtempSync(path.join(os.tmpdir(), 'everything-icons-'))
    const iconPath = path.join(iconDir, 'demo.png')
    fs.writeFileSync(iconPath, ONE_PIXEL_PNG)
    iconServiceGetFileIconPath.mockResolvedValue(iconPath)
    const releaseAllowedRoots = configureAdditionalAllowedLocalFileRoots([iconDir])

    try {
      const first = await withPlatform('win32', () =>
        provider.onSearch({ text: 'demo', inputs: [] }, new AbortController().signal)
      )

      const icon = first.items?.[0]?.render?.basic?.icon
      expect(icon).toEqual({
        type: 'class',
        value: 'i-ri-file-line'
      })

      // Once the icon exists, later queries serve it, and the warm-up is not repeated.
      await vi.waitFor(async () => {
        const warmed = await withPlatform('win32', () =>
          provider.onSearch({ text: 'demo', inputs: [] }, new AbortController().signal)
        )

        // Built the way the renderer receives it: a Windows temp path comes back drive-encoded
        // (`tfile://C%3A/…`), which raw concatenation only matches on POSIX.
        expect(warmed.items?.[0]?.render?.basic?.icon).toEqual({
          type: 'url',
          value: toTfileUrl(iconPath)
        })
      })

      expect(iconServiceGetFileIconPath).toHaveBeenCalledTimes(1)
      expect(appTaskWaitForIdle).toHaveBeenCalledTimes(1)
    } finally {
      releaseAllowedRoots()
      fs.rmSync(iconDir, { recursive: true, force: true })
    }
  })

  it('aborts SDK search without switching backend state', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'sdk-napi'
    provider.isAvailable = true
    provider.sdkAddon = {
      search: () => new Promise(() => {})
    }
    const controller = new AbortController()
    const searchPromise = provider.searchEverythingWithSdk('demo', 10, controller.signal)

    controller.abort()

    await expect(searchPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(provider.backend).toBe('sdk-napi')
    expect(provider.isAvailable).toBe(true)
  })

  it('records SDK query diagnostics when SDK runtime search fails', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'sdk-napi'
    provider.isAvailable = true
    provider.sdkAddon = {
      search: vi.fn(() => {
        throw new Error('sdk runtime failed')
      })
    }

    vi.spyOn(provider, 'ensureCliFallback').mockRejectedValue(new Error('fallback blocked'))

    await expect(provider.searchEverything('demo', 10)).rejects.toThrow('fallback blocked')

    expect(provider.diagnostics.stages['sdk-query']).toEqual(
      expect.objectContaining({
        stage: 'sdk-query',
        status: 'failed',
        backend: 'sdk-napi',
        target: 'demo',
        error: 'sdk runtime failed'
      })
    )
  })

  it('refreshes backend state when status request asks for manual recheck', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      const refreshSpy = vi.spyOn(provider, 'refreshBackendState').mockResolvedValue(true)

      provider.registerChannels({ touchApp: { channel: {} } })

      const statusHandler =
        getTransportHandler<(payload?: { refresh?: boolean }) => Promise<unknown>>(
          everythingStatusEvent
        )

      await statusHandler?.({ refresh: true })

      expect(refreshSpy).toHaveBeenCalledWith('manual-check')
    })
  })

  it('rechecks backend when enabling Everything from settings', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.isEnabled = false
    const refreshSpy = vi.spyOn(provider, 'refreshBackendState').mockResolvedValue(true)

    provider.registerChannels({ touchApp: { channel: {} } })

    const toggleHandler =
      getTransportHandler<
        (payload: { enabled: boolean }) => Promise<{ success: boolean; enabled: boolean }>
      >(everythingToggleEvent)

    const result = await toggleHandler?.({ enabled: true })

    expect(refreshSpy).toHaveBeenCalledWith('toggle-enable')
    expect(result).toEqual({ success: true, enabled: true })
  })

  it('queues and installs the SDK alongside Everything and CLI downloads on Windows', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      const expectedHashes: Record<string, string> = {
        'Everything-1.4.1.1032.x64.zip':
          '698df475ec44e638f66f1b6a32d28fea613cec78d3b6310e6abe53431eeb940c',
        'Everything-SDK.zip': 'f5716d9513cce6b462b5170a0a2e7e081e191d9bcac6774f5decc061497df443',
        'ES-1.1.0.30.x64.zip': '30147feadae528d4bbfb3bcb4597a4c7d9f52a0f9f708ea6577b6028bd8dd268'
      }
      vi.spyOn(provider.installService, 'calculateSha256').mockImplementation(async (filePath) => {
        return expectedHashes[String(filePath).split(/[\\/]/).at(-1) || ''] || ''
      })
      vi.spyOn(provider.installService, 'ensureUserPathContains').mockResolvedValue(undefined)
      const startSpy = vi
        .spyOn(provider.installService, 'startPortableAndWait')
        .mockResolvedValue(undefined)
      vi.spyOn(provider, 'refreshBackendState').mockResolvedValue(true)

      execFileMock.mockImplementation((_file, _args, _options, callback) => {
        callback(null, { stdout: '1.1.0.30' })
      })
      downloadCenterAddTaskMock
        .mockResolvedValueOnce('everything-task')
        .mockResolvedValueOnce('sdk-task')
        .mockResolvedValueOnce('cli-task')
      const taskFilenames: Record<string, string> = {
        'everything-task': 'Everything-1.4.1.1032.x64.zip',
        'sdk-task': 'Everything-SDK.zip',
        'cli-task': 'ES-1.1.0.30.x64.zip'
      }
      downloadCenterGetTaskStatusMock.mockImplementation((taskId: string) => ({
        id: taskId,
        filename: taskFilenames[taskId],
        status: DownloadStatus.COMPLETED,
        progress: { percentage: 100, downloadedSize: 1, speed: 0 },
        metadata: {}
      }))

      provider.registerChannels({ touchApp: { channel: {} } })
      const installHandler = getTransportHandler<
        () => Promise<{ success: boolean; status: { jobId: string | null } }>
      >(everythingInstallStartEvent)

      const result = await installHandler()
      expect(result.success).toBe(true)
      expect(result.status.jobId).toBeTruthy()

      await (provider.installJob as { promise: Promise<void> }).promise

      expect(downloadCenterAddTaskMock).toHaveBeenCalledTimes(3)
      expect(execFileMock).toHaveBeenCalledWith(
        expect.stringContaining('EverythingCLI'),
        ['-version'],
        expect.objectContaining({
          timeout: 3000,
          windowsHide: true
        }),
        expect.any(Function)
      )
      expect(downloadCenterAddTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://www.voidtools.com/Everything-1.4.1.1032.x64.zip',
          filename: 'Everything-1.4.1.1032.x64.zip',
          module: 'resource_download',
          metadata: expect.objectContaining({
            source: 'everything-install',
            assetType: 'everything',
            sha256: expectedHashes['Everything-1.4.1.1032.x64.zip']
          })
        })
      )
      expect(downloadCenterAddTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://www.voidtools.com/Everything-SDK.zip',
          filename: 'Everything-SDK.zip',
          checksum: expectedHashes['Everything-SDK.zip'],
          metadata: expect.objectContaining({
            source: 'everything-install',
            assetType: 'sdk',
            sha256: expectedHashes['Everything-SDK.zip']
          })
        })
      )
      expect(downloadCenterAddTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://www.voidtools.com/ES-1.1.0.30.x64.zip',
          filename: 'ES-1.1.0.30.x64.zip',
          module: 'resource_download',
          metadata: expect.objectContaining({
            source: 'everything-install',
            assetType: 'cli',
            sha256: expectedHashes['ES-1.1.0.30.x64.zip']
          })
        })
      )
      expect(zipUncompressMock).toHaveBeenCalledWith(
        expect.stringContaining('Everything-SDK.zip'),
        expect.stringContaining('EverythingSDK')
      )
      expect(writeFileMock).toHaveBeenCalledWith(
        expect.stringContaining('Everything.ini'),
        expect.stringContaining('folders='),
        'utf8'
      )
      expect(startSpy).toHaveBeenCalledWith(expect.stringContaining('Everything.exe'))
      expect(provider.configuredCliPath).toContain('EverythingCLI')
      expect((provider.installJob as { phase: string }).phase).toBe('completed')

      const installStatusHandler = getTransportHandler<
        () => Promise<{
          taskIds: { everything: string | null; sdk: string | null; cli: string | null }
        }>
      >(everythingInstallStatusEvent)
      await expect(installStatusHandler()).resolves.toEqual(
        expect.objectContaining({
          taskIds: {
            everything: 'everything-task',
            sdk: 'sdk-task',
            cli: 'cli-task'
          }
        })
      )
    })
  })

  it('fails closed when the extracted SDK is missing the target architecture DLL', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      const expectedHashes: Record<string, string> = {
        'Everything-1.4.1.1032.x64.zip':
          '698df475ec44e638f66f1b6a32d28fea613cec78d3b6310e6abe53431eeb940c',
        'Everything-SDK.zip': 'f5716d9513cce6b462b5170a0a2e7e081e191d9bcac6774f5decc061497df443',
        'ES-1.1.0.30.x64.zip': '30147feadae528d4bbfb3bcb4597a4c7d9f52a0f9f708ea6577b6028bd8dd268'
      }
      vi.spyOn(provider.installService, 'calculateSha256').mockImplementation(async (filePath) => {
        return expectedHashes[String(filePath).split(/[\\/]/).at(-1) || ''] || ''
      })
      const refreshSpy = vi.spyOn(provider, 'refreshBackendState').mockResolvedValue(true)
      accessMock.mockImplementation(async (filePath) => {
        if (String(filePath).includes('EverythingSDK')) {
          throw new Error('Everything64.dll is missing')
        }
      })
      downloadCenterAddTaskMock
        .mockResolvedValueOnce('everything-task')
        .mockResolvedValueOnce('sdk-task')
        .mockResolvedValueOnce('cli-task')
      downloadCenterGetTaskStatusMock.mockImplementation((taskId: string) => ({
        id: taskId,
        filename: `${taskId}.zip`,
        status: DownloadStatus.COMPLETED,
        progress: { percentage: 100, downloadedSize: 1, speed: 0 },
        metadata: {}
      }))

      provider.registerChannels({ touchApp: { channel: {} } })
      const installHandler = getTransportHandler<
        () => Promise<{ status: { jobId: string | null } }>
      >(everythingInstallStartEvent)

      await installHandler()
      await (provider.installJob as { promise: Promise<void> }).promise

      expect(zipUncompressMock).toHaveBeenCalledWith(
        expect.stringContaining('Everything-SDK.zip'),
        expect.stringContaining('EverythingSDK')
      )
      expect((provider.installJob as { phase: string; error: string }).phase).toBe('failed')
      expect((provider.installJob as { phase: string; error: string }).error).toContain(
        'Everything64.dll is missing'
      )
      expect(refreshSpy).not.toHaveBeenCalled()
    })
  })

  it('probes Everything CLI with -version instead of unsupported -v', async () => {
    const backendService = new EverythingBackendService()
    execFileMock.mockImplementation((_file, _args, _options, callback) => {
      callback(null, { stdout: '1.1.0.30' })
    })

    const result = await backendService.probeCli('C:/Tools/EverythingCLI/es.exe')

    expect(result.version).toBe('1.1.0.30')
    expect(execFileMock).toHaveBeenCalledWith(
      'C:/Tools/EverythingCLI/es.exe',
      ['-version'],
      expect.objectContaining({
        timeout: 3000,
        windowsHide: true
      }),
      expect.any(Function)
    )
  })

  it('rejects a version-reporting executable when the selected file is not es.exe', async () => {
    const backendService = new EverythingBackendService()
    execFileMock.mockImplementation((_file, _args, _options, callback) => {
      callback(null, { stdout: '1.1.0.30' })
    })

    await expect(backendService.probeCli('C:\\Tools\\EverythingCLI\\not-es.exe')).rejects.toThrow(
      'Selected file is not Everything CLI (es.exe)'
    )
  })

  it('returns unsupported install status outside Windows', async () => {
    await withPlatform('darwin', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.registerChannels({ touchApp: { channel: {} } })

      const installHandler = getTransportHandler<
        () => Promise<{ success: boolean; status: { phase: string } }>
      >(everythingInstallStartEvent)
      const result = await installHandler()

      expect(result.success).toBe(false)
      expect(result.status.phase).toBe('unsupported')
      expect(downloadCenterAddTaskMock).not.toHaveBeenCalled()
    })
  })

  it('registers install status channels on non-Windows load', async () => {
    await withPlatform('darwin', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider

      await provider.onLoad({ touchApp: { channel: {} } })

      const installHandler = getTransportHandler<
        () => Promise<{ success: boolean; status: { phase: string } }>
      >(everythingInstallStartEvent)
      const result = await installHandler()

      expect(result.success).toBe(false)
      expect(result.status.phase).toBe('unsupported')
      expect(downloadCenterAddTaskMock).not.toHaveBeenCalled()
      expect(provider.startupRefreshPromise).toBeNull()
    })
  })

  it('reuses an active Everything install job instead of creating duplicate downloads', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      vi.spyOn(provider, 'runEverythingInstallJob').mockImplementation(() => new Promise(() => {}))

      provider.registerChannels({ touchApp: { channel: {} } })
      const installHandler = getTransportHandler<
        () => Promise<{ success: boolean; status: { jobId: string | null } }>
      >(everythingInstallStartEvent)

      const first = await installHandler()
      const second = await installHandler()

      expect(first.status.jobId).toBe(second.status.jobId)
      expect(downloadCenterAddTaskMock).not.toHaveBeenCalled()
    })
  })

  it('exposes Everything install status through transport', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.registerChannels({ touchApp: { channel: {} } })

      const statusHandler = getTransportHandler<
        () => Promise<{ phase: string; assets: unknown[] }>
      >(everythingInstallStatusEvent)
      const status = await statusHandler()

      expect(status.phase).toBe('idle')
      expect(status.assets).toHaveLength(3)
      expect(status.assets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ filename: 'Everything-SDK.zip', type: 'sdk' })
        ])
      )
    })
  })

  it('marks Everything install failed when a downloaded asset hash mismatches', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      vi.spyOn(provider.installService, 'calculateSha256').mockResolvedValue('bad-hash')
      downloadCenterAddTaskMock
        .mockResolvedValueOnce('everything-task')
        .mockResolvedValueOnce('sdk-task')
        .mockResolvedValueOnce('cli-task')
      downloadCenterGetTaskStatusMock.mockImplementation((taskId: string) => ({
        id: taskId,
        filename: `${taskId}.zip`,
        status: DownloadStatus.COMPLETED,
        progress: { percentage: 100, downloadedSize: 1, speed: 0 },
        metadata: {}
      }))

      provider.registerChannels({ touchApp: { channel: {} } })
      const installHandler = getTransportHandler<
        () => Promise<{ status: { jobId: string | null } }>
      >(everythingInstallStartEvent)

      await installHandler()
      await (provider.installJob as { promise: Promise<void> }).promise

      expect((provider.installJob as { phase: string; error: string }).phase).toBe('failed')
      expect((provider.installJob as { phase: string; error: string }).error).toContain(
        'Checksum mismatch'
      )
      expect(provider.configuredCliPath).toBeNull()
      expect(zipUncompressMock).not.toHaveBeenCalled()
    })
  })

  it('marks Everything install failed when a Download Center task fails', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      downloadCenterAddTaskMock
        .mockResolvedValueOnce('everything-task')
        .mockResolvedValueOnce('sdk-task')
        .mockResolvedValueOnce('cli-task')
      downloadCenterGetTaskStatusMock.mockImplementation((taskId: string) => ({
        id: taskId,
        filename: `${taskId}.zip`,
        status: taskId === 'cli-task' ? DownloadStatus.FAILED : DownloadStatus.COMPLETED,
        error: taskId === 'cli-task' ? 'network failed' : null,
        progress: { percentage: 100, downloadedSize: 1, speed: 0 },
        metadata: {}
      }))

      provider.registerChannels({ touchApp: { channel: {} } })
      const installHandler = getTransportHandler<
        () => Promise<{ status: { jobId: string | null } }>
      >(everythingInstallStartEvent)

      await installHandler()
      await (provider.installJob as { promise: Promise<void> }).promise

      expect((provider.installJob as { phase: string; error: string }).phase).toBe('failed')
      expect((provider.installJob as { phase: string; error: string }).error).toContain(
        'network failed'
      )
      expect(provider.configuredCliPath).toBeNull()
      expect(zipUncompressMock).not.toHaveBeenCalled()
    })
  })

  it('marks Everything install failed when extraction fails', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      vi.spyOn(provider.installService, 'calculateSha256').mockImplementation(async (filePath) => {
        if (String(filePath).includes('ES-1.1.0.30.x64.zip')) {
          return '30147feadae528d4bbfb3bcb4597a4c7d9f52a0f9f708ea6577b6028bd8dd268'
        }
        if (String(filePath).includes('Everything-SDK.zip')) {
          return 'f5716d9513cce6b462b5170a0a2e7e081e191d9bcac6774f5decc061497df443'
        }
        return '698df475ec44e638f66f1b6a32d28fea613cec78d3b6310e6abe53431eeb940c'
      })
      zipUncompressMock.mockRejectedValueOnce(new Error('extract failed'))
      downloadCenterAddTaskMock
        .mockResolvedValueOnce('everything-task')
        .mockResolvedValueOnce('sdk-task')
        .mockResolvedValueOnce('cli-task')
      downloadCenterGetTaskStatusMock.mockImplementation((taskId: string) => ({
        id: taskId,
        filename: `${taskId}.zip`,
        status: DownloadStatus.COMPLETED,
        progress: { percentage: 100, downloadedSize: 1, speed: 0 },
        metadata: {}
      }))

      provider.registerChannels({ touchApp: { channel: {} } })
      const installHandler = getTransportHandler<
        () => Promise<{ status: { jobId: string | null } }>
      >(everythingInstallStartEvent)

      await installHandler()
      await (provider.installJob as { promise: Promise<void> }).promise

      expect((provider.installJob as { phase: string; error: string }).phase).toBe('failed')
      expect((provider.installJob as { phase: string; error: string }).error).toContain(
        'extract failed'
      )
      expect(provider.configuredCliPath).toBeNull()
    })
  })

  it('marks Everything install failed when es.exe probing fails', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      vi.spyOn(provider.installService, 'calculateSha256').mockImplementation(async (filePath) => {
        if (String(filePath).includes('ES-1.1.0.30.x64.zip')) {
          return '30147feadae528d4bbfb3bcb4597a4c7d9f52a0f9f708ea6577b6028bd8dd268'
        }
        if (String(filePath).includes('Everything-SDK.zip')) {
          return 'f5716d9513cce6b462b5170a0a2e7e081e191d9bcac6774f5decc061497df443'
        }
        return '698df475ec44e638f66f1b6a32d28fea613cec78d3b6310e6abe53431eeb940c'
      })
      const ensurePathSpy = vi
        .spyOn(provider.installService, 'ensureUserPathContains')
        .mockResolvedValue(undefined)
      vi.spyOn(provider.backendService, 'probeCli').mockRejectedValue(new Error('probe failed'))
      downloadCenterAddTaskMock
        .mockResolvedValueOnce('everything-task')
        .mockResolvedValueOnce('sdk-task')
        .mockResolvedValueOnce('cli-task')
      downloadCenterGetTaskStatusMock.mockImplementation((taskId: string) => ({
        id: taskId,
        filename: `${taskId}.zip`,
        status: DownloadStatus.COMPLETED,
        progress: { percentage: 100, downloadedSize: 1, speed: 0 },
        metadata: {}
      }))

      provider.registerChannels({ touchApp: { channel: {} } })
      const installHandler = getTransportHandler<
        () => Promise<{ status: { jobId: string | null } }>
      >(everythingInstallStartEvent)

      await installHandler()
      await (provider.installJob as { promise: Promise<void> }).promise

      expect((provider.installJob as { phase: string; error: string }).phase).toBe('failed')
      expect((provider.installJob as { phase: string; error: string }).error).toContain(
        'probe failed'
      )
      expect(provider.configuredCliPath).toBeNull()
      expect(ensurePathSpy).not.toHaveBeenCalled()
    })
  })

  it('does not duplicate the CLI directory in the current process PATH', async () => {
    const installService = new EverythingInstallService()
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') || 'Path'
    const originalPath = process.env[pathKey]
    const cliDir = 'C:\\Users\\demo\\AppData\\Local\\Tuff\\EverythingCLI'

    execFileMock.mockImplementation((_file, _args, _options, callback) => {
      callback(null, 'already')
    })

    try {
      process.env[pathKey] = `C:\\Tools;${cliDir}\\`

      await installService.ensureUserPathContains(cliDir)

      const normalizedParts = (process.env[pathKey] || '')
        .split(';')
        .filter(Boolean)
        .map((part) =>
          part
            .trim()
            .replace(/[\\/]+$/, '')
            .toLowerCase()
        )
      expect(normalizedParts.filter((part) => part === cliDir.toLowerCase())).toHaveLength(1)
    } finally {
      process.env[pathKey] = originalPath
    }
  })

  it('saves a manually selected Everything CLI path after probing it', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.isEnabled = true
      const refreshSpy = vi.spyOn(provider, 'refreshBackendState').mockResolvedValue(true)

      execFileMock.mockImplementation((_file, _args, _options, callback) => {
        callback(null, { stdout: '1.1.0.30' })
      })

      provider.registerChannels({ touchApp: { channel: {} } })

      const setCliPathHandler = getTransportHandler<
        (payload: { path?: string | null }) => Promise<{
          success: boolean
          cliPath: string | null
          status: { configuredCliPath: string | null }
        }>
      >(everythingSetCliPathEvent)

      const result = await setCliPathHandler({ path: '  D:/Tools/Everything/es.exe  ' })

      expect(execFileMock).toHaveBeenCalledWith(
        'D:/Tools/Everything/es.exe',
        ['-version'],
        expect.objectContaining({
          timeout: 3000,
          windowsHide: true
        }),
        expect.any(Function)
      )
      expect(refreshSpy).toHaveBeenCalledWith('manual-check')
      expect(result).toEqual(
        expect.objectContaining({
          success: true,
          cliPath: 'D:/Tools/Everything/es.exe',
          status: expect.objectContaining({
            configuredCliPath: 'D:/Tools/Everything/es.exe'
          })
        })
      )
      expect(provider.configuredCliPath).toBe('D:/Tools/Everything/es.exe')
    })
  })

  it('detects Everything CLI from the configured path before fallback locations', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.configuredCliPath = 'D:/Tools/Everything/es.exe'

      execFileMock.mockImplementation((_file, _args, _options, callback) => {
        callback(null, { stdout: 'Everything ES 1.1.0' })
      })

      await provider.detectEverything()

      expect(execFileMock).toHaveBeenCalledTimes(1)
      expect(execFileMock.mock.calls[0]?.[0]).toBe('D:/Tools/Everything/es.exe')
      expect(provider.esPath).toBe('D:/Tools/Everything/es.exe')
    })
  })

  it('probes Everything CLI candidates from Windows registry Path when inherited PATH misses', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      const registryPathSpy = vi
        .spyOn(provider.backendService, 'readRegistryPathValues')
        .mockResolvedValue(['C:\\Tools\\Everything;C:\\Other'])
      const probeSpy = vi
        .spyOn(provider.backendService, 'probeCli')
        .mockImplementation(async (file) => {
          if (file === 'C:\\Tools\\Everything\\es.exe') return { version: '1.1.0' }
          throw new Error(`not found: ${file}`)
        })

      await provider.detectEverything()

      expect(registryPathSpy).toHaveBeenCalledTimes(1)
      expect(probeSpy.mock.calls.map(([file]) => file)).toEqual(
        expect.arrayContaining(['es.exe', 'C:\\Tools\\Everything\\es.exe'])
      )
      expect(provider.esPath).toBe('C:\\Tools\\Everything\\es.exe')
    })
  })

  it('falls back to reg.exe for Windows registry Path discovery and records diagnostics when PowerShell is unavailable (#350)', async () => {
    const { EverythingBackendService } = await import('./everything-backend-service')
    type ExecFileAsyncFn = NonNullable<
      ConstructorParameters<typeof EverythingBackendService>[0]
    >['execFileAsync']
    const execMock = vi.fn(async (file: string, args: string[]) => {
      if (file === 'powershell') {
        expect(args.at(-1)).not.toContain("${'$'}")
        throw Object.assign(new Error('spawn powershell ENOENT'), { code: 'ENOENT' })
      }
      if (file === 'reg' && args[1]?.includes('Session Manager')) {
        return {
          stdout: [
            'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
            '    Path    REG_EXPAND_SZ    C:\\Windows\\System32;C:\\Tools\\Everything'
          ].join('\r\n'),
          stderr: ''
        }
      }
      if (file === 'reg' && args[1] === 'HKCU\\Environment') {
        return {
          stdout: [
            'HKEY_CURRENT_USER\\Environment',
            '    Path    REG_SZ    C:\\Users\\demo\\bin'
          ].join('\r\n'),
          stderr: ''
        }
      }
      throw new Error(`Unexpected command: ${file}`)
    })
    const onError = vi.fn()
    const service = new EverythingBackendService({
      execFileAsync: execMock as unknown as ExecFileAsyncFn,
      platform: 'win32'
    })

    const paths = await service.readRegistryPathValues(onError)

    expect(paths).toEqual(['C:\\Windows\\System32;C:\\Tools\\Everything', 'C:\\Users\\demo\\bin'])
    expect(onError).toHaveBeenCalledTimes(1)
    expect(service.getRegistryPathDiagnostics()).toMatchObject({
      status: 'degraded',
      backend: 'reg-query',
      fallbackUsed: true,
      reasonCode: 'powershell-not-found'
    })
  })

  it('summarizes missing Everything installation when app, service and CLI are absent', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.isEnabled = true
      provider.isAvailable = false
      provider.backend = 'unavailable'
      provider.esPath = null
      vi.spyOn(provider.installService, 'findExistingPath').mockResolvedValue(null)

      execFileMock.mockImplementation((file, _args, _options, callback) => {
        const error = Object.assign(new Error(`${file} failed`), {
          stdout:
            file === 'sc.exe'
              ? 'The specified service does not exist as an installed service.'
              : '',
          stderr: ''
        })
        callback(error)
      })

      await provider.refreshInstallationStatus()

      expect(provider.installationStatus).toEqual(
        expect.objectContaining({
          supported: true,
          state: 'missing-everything',
          recommendation: 'install-everything',
          everythingInstalled: false,
          everythingRunning: false,
          cliFound: false,
          appPath: null,
          cliPath: null,
          checkedAt: expect.any(Number)
        })
      )
      expect(provider.getStatusSnapshot().installation).toEqual(provider.installationStatus)
    })
  })

  it('summarizes running Everything with missing CLI as a CLI install action', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.isEnabled = true
      provider.isAvailable = false
      provider.backend = 'unavailable'
      provider.esPath = null

      execFileMock.mockImplementation((file, _args, _options, callback) => {
        if (file === 'tasklist') {
          callback(null, { stdout: '"Everything.exe","1234","Console","1","42,000 K"' })
          return
        }
        if (file === 'sc.exe') {
          callback(null, { stdout: 'STATE              : 4  RUNNING' })
          return
        }
        callback(Object.assign(new Error(`${file} failed`), { code: 'ENOENT' }))
      })

      await provider.refreshInstallationStatus()

      expect(provider.installationStatus).toEqual(
        expect.objectContaining({
          state: 'missing-cli',
          recommendation: 'install-cli',
          everythingInstalled: true,
          everythingRunning: true,
          serviceRunning: true,
          cliFound: false
        })
      )
    })
  })

  it('rejects an invalid manually selected CLI path without saving it', async () => {
    await withPlatform('win32', async () => {
      const provider = everythingProvider as unknown as MutableEverythingProvider
      provider.configuredCliPath = null

      execFileMock.mockImplementation((_file, _args, _options, callback) => {
        callback(null, { stdout: 'not the expected binary' })
      })

      provider.registerChannels({ touchApp: { channel: {} } })

      const setCliPathHandler =
        getTransportHandler<(payload: { path?: string | null }) => Promise<unknown>>(
          everythingSetCliPathEvent
        )

      await expect(setCliPathHandler({ path: 'D:\\Tools\\not-es.exe' })).rejects.toThrow(
        'Selected file is not Everything CLI (es.exe)'
      )

      expect(provider.configuredCliPath).toBeNull()
    })
  })

  it('degrades to file-provider during the same query when CLI runtime fails', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'cli'
    provider.isAvailable = true
    provider.isEnabled = true
    provider.esPath = 'es.exe'
    fileProviderOnSearch.mockResolvedValue({
      items: [
        {
          render: {
            basic: {
              title: 'Fallback file result'
            }
          }
        }
      ]
    })

    execFileMock.mockImplementation((_file, _args, _options, callback) => {
      callback(Object.assign(new Error('spawn failed'), { code: 'ENOENT' }))
    })

    const signal = new AbortController().signal
    const results = (await withPlatform('win32', () =>
      provider.onSearch({ text: 'demo', inputs: [] }, signal)
    )) as {
      items?: Array<{ render?: { basic?: { title?: string } } }>
    }

    expect(fileProviderOnSearch).toHaveBeenCalledWith({ text: 'demo', inputs: [] }, signal)
    expect(results.items?.[0]?.render?.basic?.title).toBe('Fallback file result')
    expect(provider.backend).toBe('unavailable')
    expect(provider.isAvailable).toBe(false)
    expect(provider.isSearchReady()).toBe(false)
    expect(provider.initializationError?.message).toBe('spawn failed')
    expect(provider.lastBackendError).toBe('spawn failed')
  })

  it('degrades to file-provider when SDK search fails and CLI runtime also fails', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'sdk-napi'
    provider.isAvailable = true
    provider.isEnabled = true
    provider.sdkAddon = {
      search: vi.fn()
    }
    fileProviderOnSearch.mockResolvedValue({
      items: [
        {
          render: {
            basic: {
              title: 'Fallback after SDK + CLI failure'
            }
          }
        }
      ]
    })

    vi.spyOn(provider, 'searchEverythingWithSdk').mockRejectedValue(new Error('sdk runtime failed'))
    vi.spyOn(provider, 'tryInitializeCliBackend').mockImplementation(async () => {
      provider.backend = 'cli'
      provider.isAvailable = true
      provider.esPath = 'es.exe'
      return true
    })

    execFileMock.mockImplementation((_file, _args, _options, callback) => {
      callback(Object.assign(new Error('spawn failed'), { code: 'ENOENT' }))
    })

    const signal = new AbortController().signal
    const results = (await withPlatform('win32', () =>
      provider.onSearch({ text: 'demo', inputs: [] }, signal)
    )) as {
      items?: Array<{ render?: { basic?: { title?: string } } }>
    }

    expect(fileProviderOnSearch).toHaveBeenCalledWith({ text: 'demo', inputs: [] }, signal)
    expect(results.items?.[0]?.render?.basic?.title).toBe('Fallback after SDK + CLI failure')
    expect(provider.backend).toBe('unavailable')
    expect(provider.isAvailable).toBe(false)
    expect(provider.initializationError?.message).toBe('spawn failed')
    expect(provider.lastBackendError).toBe('spawn failed')
  })

  it('runs everything:test with a custom query payload', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'cli'
    provider.isAvailable = true
    provider.isEnabled = true
    provider.esPath = 'es.exe'

    const sample = {
      ...buildResult('C:\\Reports\\demo.pdf'),
      name: 'demo.pdf',
      extension: 'pdf'
    }
    const searchSpy = vi.spyOn(provider, 'searchEverythingWithCli').mockResolvedValue([sample])

    provider.registerChannels({ touchApp: { channel: {} } })

    const testHandler = getTransportHandler<
      (payload?: { query?: string | null }) => Promise<{
        success: boolean
        query?: string
        resultCount?: number
        sample?: {
          path?: string
          name?: string
          extension?: string
        } | null
      }>
    >(everythingTestEvent)

    const result = await testHandler({ query: '  report pdf  ' })

    expect(searchSpy).toHaveBeenCalledWith('report pdf', 10)
    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        query: 'report pdf',
        resultCount: 1,
        sample: expect.objectContaining({
          path: 'C:\\Reports\\demo.pdf',
          name: 'demo.pdf',
          extension: 'pdf'
        })
      })
    )
  })

  it('runs everything:test against the raw Everything backend before File Index filtering', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'cli'
    provider.isAvailable = true
    provider.isEnabled = true
    provider.esPath = 'es.exe'

    const rawSample = {
      ...buildResult('C:\\Users\\demo\\Desktop\\aaa.txt'),
      name: 'aaa.txt'
    }
    const cliSearchSpy = vi
      .spyOn(provider, 'searchEverythingWithCli')
      .mockResolvedValue([rawSample])
    const filteredSearchSpy = vi.spyOn(provider, 'searchEverything')

    provider.registerChannels({ touchApp: { channel: {} } })

    const testHandler = getTransportHandler<
      (payload?: { query?: string | null }) => Promise<{
        success: boolean
        resultCount?: number
        sample?: { path?: string; name?: string } | null
      }>
    >(everythingTestEvent)

    const result = await testHandler({ query: 'aaa' })

    expect(cliSearchSpy).toHaveBeenCalledWith('aaa', 10)
    expect(filteredSearchSpy).not.toHaveBeenCalled()
    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        resultCount: 1,
        sample: expect.objectContaining({
          path: 'C:\\Users\\demo\\Desktop\\aaa.txt',
          name: 'aaa.txt'
        })
      })
    )
  })

  it('returns failed everything:test status when runtime search falls back', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    provider.backend = 'cli'
    provider.isAvailable = true
    provider.isEnabled = true
    provider.esPath = 'es.exe'

    execFileMock.mockImplementation((_file, _args, _options, callback) => {
      callback(Object.assign(new Error('spawn failed'), { code: 'ENOENT' }))
    })

    provider.registerChannels({ touchApp: { channel: {} } })

    const testHandler = getTransportHandler<
      (payload?: { query?: string | null }) => Promise<{
        success: boolean
        error?: string
        backend?: string
        query?: string
        pathFiltering?: unknown
        backendAttempts?: unknown
        durationByStage?: unknown
      }>
    >(everythingTestEvent)

    const result = await testHandler?.()

    expect(result).toEqual(
      expect.objectContaining({
        success: false,
        error: 'spawn failed',
        backend: 'unavailable',
        query: '*.txt',
        backendAttempts: expect.objectContaining({
          stages: expect.objectContaining({
            'cli-query': expect.objectContaining({
              status: 'failed',
              error: 'spawn failed'
            })
          })
        }),
        durationByStage: expect.objectContaining({
          'cli-query': expect.any(Number)
        })
      })
    )
  })
  it('opens an existing Everything result but never delegates a missing path to the shell', async () => {
    const item = {
      meta: { file: { path: 'C:\\Reports\\monthly.txt' } }
    }

    accessMock.mockResolvedValueOnce(undefined)
    await everythingProvider.onExecute({ item } as never)

    expect(shellOpenPathMock).toHaveBeenCalledWith('C:\\Reports\\monthly.txt')

    accessMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { code: 'ENOENT' }))
    await everythingProvider.onExecute({ item } as never)

    expect(shellOpenPathMock).toHaveBeenCalledTimes(1)
  })

  it('rejects an SDK wrapper whose getVersion returns null (missing DLL or unloaded binding)', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    vi.spyOn(provider.backendService, 'sdkCandidates').mockReturnValue([
      '@talex-touch/tuff-native/everything'
    ])
    vi.spyOn(provider.backendService, 'loadSdkAddon').mockResolvedValue({
      search: vi.fn(() => []),
      getVersion: vi.fn(() => null)
    })

    await expect(provider.tryInitializeSdkBackend()).resolves.toBe(false)
    expect(provider.backend).toBe('unavailable')
    expect(provider.isAvailable).toBe(false)
    expect(provider.sdkAddon).toBeNull()
    expect(provider.everythingVersion).toBeNull()
    expect(provider.diagnostics.stages['sdk-load']).toEqual(
      expect.objectContaining({
        stage: 'sdk-load',
        status: 'failed',
        backend: 'sdk-napi',
        errorCode: 'ERR_EVERYTHING_SDK_UNAVAILABLE'
      })
    )
    expect(provider.diagnostics.stages['sdk-query']).toBeUndefined()
  })

  it('rejects an SDK wrapper whose getVersion returns 0.0.0.0', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    vi.spyOn(provider.backendService, 'sdkCandidates').mockReturnValue([
      '@talex-touch/tuff-native/everything'
    ])
    vi.spyOn(provider.backendService, 'loadSdkAddon').mockResolvedValue({
      search: vi.fn(() => []),
      getVersion: vi.fn(() => '0.0.0.0')
    })

    await expect(provider.tryInitializeSdkBackend()).resolves.toBe(false)
    expect(provider.backend).toBe('unavailable')
    expect(provider.isAvailable).toBe(false)
    expect(provider.sdkAddon).toBeNull()
    expect(provider.everythingVersion).toBeNull()
    expect(provider.diagnostics.stages['sdk-load']).toEqual(
      expect.objectContaining({
        stage: 'sdk-load',
        status: 'failed',
        errorCode: 'ERR_EVERYTHING_SDK_UNAVAILABLE'
      })
    )
    expect(provider.diagnostics.stages['sdk-query']).toBeUndefined()
  })

  it('rejects an SDK wrapper when the runtime IPC probe fails', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    vi.spyOn(provider.backendService, 'sdkCandidates').mockReturnValue([
      '@talex-touch/tuff-native/everything'
    ])
    vi.spyOn(provider.backendService, 'loadSdkAddon').mockResolvedValue({
      search: vi.fn(() => {
        throw Object.assign(new Error('Everything query failed, error code: 2'), {
          code: 'ERR_EVERYTHING_QUERY_FAILED'
        })
      }),
      getVersion: vi.fn(() => '1.4.1.1032')
    })

    await expect(provider.tryInitializeSdkBackend()).resolves.toBe(false)
    expect(provider.backend).toBe('unavailable')
    expect(provider.isAvailable).toBe(false)
    expect(provider.sdkAddon).toBeNull()
    expect(provider.lastBackendError).toBe('Everything query failed, error code: 2')
    expect(provider.diagnostics.stages['sdk-load']).toEqual(
      expect.objectContaining({
        stage: 'sdk-load',
        status: 'failed',
        errorCode: 'ERR_EVERYTHING_QUERY_FAILED'
      })
    )
    expect(provider.diagnostics.stages['sdk-query']).toBeUndefined()
  })

  it('accepts an operational SDK wrapper and supports minimal mocked addons without getVersion', async () => {
    const provider = everythingProvider as unknown as MutableEverythingProvider
    const liveSearch = vi.fn(() => [])
    vi.spyOn(provider.backendService, 'sdkCandidates').mockReturnValue([
      '@talex-touch/tuff-native/everything'
    ])
    vi.spyOn(provider.backendService, 'loadSdkAddon').mockResolvedValueOnce({
      search: liveSearch,
      getVersion: vi.fn(() => '1.4.1.1032')
    })

    await expect(provider.tryInitializeSdkBackend()).resolves.toBe(true)
    expect(liveSearch).toHaveBeenCalledWith('*.txt', { maxResults: 1 })
    expect(provider.backend).toBe('sdk-napi')
    expect(provider.isAvailable).toBe(true)
    expect(provider.everythingVersion).toBe('1.4.1.1032')
    expect(provider.diagnostics.stages['sdk-load']).toEqual(
      expect.objectContaining({
        stage: 'sdk-load',
        status: 'success',
        backend: 'sdk-napi'
      })
    )
    expect(provider.diagnostics.stages['sdk-query']).toBeUndefined()

    const minimalSearch = vi.fn(() => [])
    vi.spyOn(provider.backendService, 'loadSdkAddon').mockResolvedValueOnce({
      search: minimalSearch
    })

    await expect(provider.tryInitializeSdkBackend()).resolves.toBe(true)
    expect(minimalSearch).toHaveBeenCalledWith('*.txt', { maxResults: 1 })
    expect(provider.backend).toBe('sdk-napi')
    expect(provider.isAvailable).toBe(true)
  })
})
