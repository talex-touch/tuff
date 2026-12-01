import { describe, expect, it, vi } from 'vitest'

const storageMocks = vi.hoisted(() => {
  let readyDeferred = Promise.withResolvers<void>()
  return {
    reset() {
      readyDeferred = Promise.withResolvers<void>()
      this.subscribeMainConfig.mockClear()
      this.getConfig.mockClear()
      this.saveConfigDurable.mockClear()
    },
    resolveReady() {
      readyDeferred.resolve()
    },
    waitForMainStorageReady: vi.fn(() => readyDeferred.promise),
    subscribeMainConfig: vi.fn(() => vi.fn()),
    getMainConfig: vi.fn(() => ({ betaFeatures: { secretVault: true } })),
    getConfig: vi.fn(() => ({ killSwitchActive: false })),
    saveConfigDurable: vi.fn(async () => ({ success: true, version: 1 }))
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/tuff-vault-lifecycle' },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeListener: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn(),
  powerMonitor: {
    on: vi.fn(),
    removeListener: vi.fn()
  }
}))

vi.mock('../../utils/app-root-path', () => ({
  resolveRuntimeRootPath: () => '/tmp/tuff-vault-lifecycle'
}))

vi.mock('../../core/runtime-accessor', () => ({
  resolveMainRuntime: (ctx: { runtime?: { transport?: unknown } }) => ({
    transport: ctx.runtime?.transport
  })
}))

vi.mock('../storage', () => ({
  getMainConfig: storageMocks.getMainConfig,
  subscribeMainConfig: storageMocks.subscribeMainConfig,
  waitForMainStorageReady: storageMocks.waitForMainStorageReady,
  useMainStorage: () => ({
    getConfig: storageMocks.getConfig,
    saveConfigDurable: storageMocks.saveConfigDurable
  })
}))

import { SecretVaultModule } from './index'

function makeFakeContext() {
  const registered = new Set<string>()
  return {
    registered,
    ctx: {
      runtime: {
        transport: {
          on: (event: { toEventName: () => string }) => {
            const name = event.toEventName()
            registered.add(name)
            return () => registered.delete(name)
          }
        }
      }
    } as never
  }
}

describe('SecretVaultModule lifecycle teardown races', () => {
  it('does not subscribe or start the CLI bridge when onDestroy runs before storage becomes ready', async () => {
    storageMocks.reset()
    const startBridge = vi.fn()
    const mod = new SecretVaultModule({
      resolveRootPath: () => '/tmp/tuff-vault-lifecycle',
      isEnabled: () => true,
      startBridge: startBridge as never,
      promptPort: { prompt: async () => ({ approved: false }) }
    })

    const { ctx, registered } = makeFakeContext()
    mod.onInit(ctx)
    expect(registered.size).toBeGreaterThan(0)

    await mod.onDestroy()
    expect(registered.size).toBe(0)

    storageMocks.resolveReady()
    await Promise.resolve()
    await new Promise((resolve) => setImmediate(resolve))

    expect(storageMocks.subscribeMainConfig).not.toHaveBeenCalled()
    expect(startBridge).not.toHaveBeenCalled()
  })

  it('closes an in-flight bridge handle immediately if onDestroy runs while startBridge is pending', async () => {
    storageMocks.reset()
    const bridgeDeferred = Promise.withResolvers<{
      url: string
      port: number
      token: string
      descriptorPath: string | null
      close: () => Promise<void>
    }>()
    const closeSpy = vi.fn(async () => undefined)
    const startBridge = vi.fn(() => bridgeDeferred.promise)

    const mod = new SecretVaultModule({
      resolveRootPath: () => '/tmp/tuff-vault-lifecycle',
      isEnabled: () => true,
      startBridge: startBridge as never,
      promptPort: { prompt: async () => ({ approved: false }) }
    })

    const { ctx } = makeFakeContext()
    mod.onInit(ctx)
    storageMocks.resolveReady()
    await Promise.resolve()
    await new Promise((resolve) => setImmediate(resolve))

    expect(startBridge).toHaveBeenCalledTimes(1)

    const destroyPromise = mod.onDestroy()
    bridgeDeferred.resolve({
      url: 'http://127.0.0.1:45555',
      port: 45555,
      token: 'tok',
      descriptorPath: null,
      close: closeSpy
    })
    await destroyPromise

    expect(closeSpy).toHaveBeenCalledTimes(1)
  })
})
