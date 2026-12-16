import type { ITouchPlugin } from '../plugin'
import type { LogItem } from '../plugin/log/types'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginLoggerManager } from '../plugin/node/logger-manager'

function createPluginStub(name: string): ITouchPlugin {
  return {
    name,
    version: '1.0.0',
    desc: `${name} description`,
    icon: { type: 'emoji', value: '🔌' },
    platforms: {},
    status: 0,
    features: [],
  } as unknown as ITouchPlugin
}

function createLogItem(plugin: string, message: string): LogItem {
  return {
    timestamp: new Date().toISOString(),
    level: 'INFO',
    plugin,
    message,
    tags: [],
    data: [],
  }
}

describe('PluginLoggerManager global dirty-only flush scheduler', () => {
  const createdDirs: string[] = []
  const createdManagers: PluginLoggerManager[] = []

  afterEach(async () => {
    vi.useRealTimers()
    for (const manager of createdManagers.splice(0)) {
      await manager.destroy().catch(() => {})
    }
    for (const dir of createdDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('registers zero timers when constructing many idle plugin logger managers', async () => {
    vi.useFakeTimers()
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-logger-idle-'))
    createdDirs.push(baseDir)

    for (let i = 0; i < 40; i++) {
      createdManagers.push(new PluginLoggerManager(baseDir, createPluginStub(`plugin-${i}`)))
    }

    expect(PluginLoggerManager.hasActiveFlushTimer()).toBe(false)
    expect(PluginLoggerManager.getScheduledDirtyCount()).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses a single timer for multiple dirty managers and drops back to zero timers after flushing', async () => {
    vi.useFakeTimers()
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-logger-dirty-'))
    createdDirs.push(baseDir)

    const dirtyA = new PluginLoggerManager(baseDir, createPluginStub('dirty-a'))
    const dirtyB = new PluginLoggerManager(baseDir, createPluginStub('dirty-b'))
    const cleanC = new PluginLoggerManager(baseDir, createPluginStub('clean-c'))
    createdManagers.push(dirtyA, dirtyB, cleanC)

    const flushSpyA = vi.spyOn(dirtyA, 'flush')
    const flushSpyB = vi.spyOn(dirtyB, 'flush')
    const flushSpyC = vi.spyOn(cleanC, 'flush')

    dirtyA.append(createLogItem('dirty-a', 'hello from A'))
    dirtyB.append(createLogItem('dirty-b', 'hello from B'))

    expect(PluginLoggerManager.hasActiveFlushTimer()).toBe(true)
    expect(PluginLoggerManager.getScheduledDirtyCount()).toBe(2)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(5_000)

    expect(flushSpyA).toHaveBeenCalledTimes(1)
    expect(flushSpyB).toHaveBeenCalledTimes(1)
    expect(flushSpyC).not.toHaveBeenCalled()
    expect(PluginLoggerManager.hasActiveFlushTimer()).toBe(false)
    expect(PluginLoggerManager.getScheduledDirtyCount()).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    await Promise.all([flushSpyA.mock.results[0]?.value, flushSpyB.mock.results[0]?.value])

    expect(await fs.readFile(dirtyA.getSessionLogPath(), 'utf-8')).toContain('hello from A')
    expect(await fs.readFile(dirtyB.getSessionLogPath(), 'utf-8')).toContain('hello from B')
    expect(existsSync(cleanC.getSessionLogPath())).toBe(false)
  })

  it('cancels the pending timer when the only dirty manager is flushed or destroyed early', async () => {
    vi.useFakeTimers()
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-logger-destroy-'))
    createdDirs.push(baseDir)

    const manager = new PluginLoggerManager(baseDir, createPluginStub('early-destroy'))
    createdManagers.push(manager)

    manager.append(createLogItem('early-destroy', 'final log'))
    expect(PluginLoggerManager.hasActiveFlushTimer()).toBe(true)
    expect(vi.getTimerCount()).toBe(1)

    await manager.destroy()

    expect(PluginLoggerManager.hasActiveFlushTimer()).toBe(false)
    expect(PluginLoggerManager.getScheduledDirtyCount()).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(await fs.readFile(manager.getSessionLogPath(), 'utf-8')).toContain('final log')
  })
})
