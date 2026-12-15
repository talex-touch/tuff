import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const showMessageBoxMock = vi.fn(async () => ({ response: 1 }))
const showSaveDialogMock = vi.fn(async () => ({ canceled: false, filePath: '/tmp/out.png' }))
const fromIdMock = vi.fn(() => ({ isDestroyed: () => false }))
const listOrchestratorRunsMock = vi.fn(async () => [
  {
    sessionId: 'sess-1',
    cwd: '/workspace/tuff',
    status: 'completed',
    runtimeProvider: 'pi-core',
    updatedAt: 1_750_000_000_000
  }
])

vi.mock('electron', () => ({
  app: { getPath: vi.fn((key: string) => (key === 'pictures' ? '/tmp/pics' : os.tmpdir())) },
  BrowserWindow: { fromId: (...args: unknown[]) => fromIdMock(...(args as [])) },
  dialog: {
    showMessageBox: (...args: unknown[]) => showMessageBoxMock(...(args as [])),
    showSaveDialog: (...args: unknown[]) => showSaveDialogMock(...(args as [])),
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] }))
  },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn()
}))

vi.mock('../../../core/touch-window', () => ({ TouchWindow: class {} }))
vi.mock('../widget/widget-manager', () => ({ widgetManager: {} }))
vi.mock('../../box-tool/addon/apps/app-provider', () => ({ appProvider: {} }))

vi.mock('../plugin-ports', () => ({
  getPluginAiOrchestratorPort: () => ({
    listOrchestratorRuns: listOrchestratorRunsMock
  })
}))

vi.mock('../host/plugin-local-ai-session-metadata', () => ({
  createLocalAiSessionMetadataReader: () => async () => ({
    entries: [],
    incomplete: false
  })
}))

import {
  createPluginAiSessionsMetadataLister,
  createPluginHostsDialogConfirm,
  createPluginHostsFileReplacer,
  createPluginImageToolsHostAdapters
} from './plugin-elevated-host-adapters'

describe('plugin-elevated-host-adapters', () => {
  it('rejects hosts file replacement when revisions are malformed or staged path escapes backup root', async () => {
    const backupDir = path.join(os.tmpdir(), 'tuff-hosts-backups')
    const replacer = createPluginHostsFileReplacer(backupDir)
    const signal = new AbortController().signal

    await expect(
      replacer(
        {
          stagedPath: path.join(backupDir, 'stage.txt'),
          targetPath: '/private/etc/hosts',
          expectedRevision: 'not-a-sha256',
          replacementRevision: 'a'.repeat(64),
          mode: 0o644
        },
        signal
      )
    ).rejects.toThrow('PLUGIN_HOST_CAPABILITY_CANCELLED')

    await expect(
      replacer(
        {
          stagedPath: path.join(backupDir, '..', 'escape.txt'),
          targetPath: '/private/etc/hosts',
          expectedRevision: 'a'.repeat(64),
          replacementRevision: 'b'.repeat(64),
          mode: 0o644
        },
        signal
      )
    ).rejects.toThrow('PLUGIN_HOSTS_STAGE_INVALID')
  })

  it('prompts for hosts confirmation and image save dialogs via the main window', async () => {
    const confirm = createPluginHostsDialogConfirm(1)
    await expect(
      confirm(
        { operation: 'update', hostname: 'local.test', addresses: ['127.0.0.1'] },
        new AbortController().signal
      )
    ).resolves.toBe(true)

    const { nativeSaveDialog } = createPluginImageToolsHostAdapters(1)
    await expect(
      nativeSaveDialog.save(
        { defaultName: 'chart.png', format: 'png' },
        new AbortController().signal
      )
    ).resolves.toEqual({ cancelled: false, filePath: '/tmp/out.png' })
  })

  it('aggregates orchestrator runs into AI session metadata entries', async () => {
    const listMetadata = createPluginAiSessionsMetadataLister(os.tmpdir())
    const snapshot = await listMetadata(new AbortController().signal)

    expect(snapshot.incomplete).toBe(false)
    expect(snapshot.entries).toEqual([
      {
        platform: 'trellis',
        project: 'tuff',
        updatedAt: new Date(1_750_000_000_000).toISOString(),
        state: 'completed',
        turnCount: 1,
        sourceId: 'sess-1'
      }
    ])
  })
})
