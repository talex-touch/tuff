import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawnSafe } from '@talex-touch/utils/common/utils/safe-shell'
import { app, BrowserWindow, dialog, type SaveDialogOptions } from 'electron'
import fse from 'fs-extra'
import type { PluginAiSessionSourceEntry } from '../host/plugin-ai-sessions-capabilities'
import { createLocalAiSessionMetadataReader } from '../host/plugin-local-ai-session-metadata'
import type {
  PluginVscodeProjectIdentityProof,
  PluginVscodeProjectKind
} from '../host/plugin-vscode-projects-capabilities'
import { getPluginAiOrchestratorPort } from '../plugin-ports'
import {
  abortablePluginImageOperation,
  escapeAppleScriptString,
  quotePosixShellArgument,
  quotePowerShellLiteral,
  waitForFixedChildOutcome,
  waitForFixedChildProcess,
  waitForFixedChildSpawn
} from './plugin-host-support-service'

export interface HostsReplaceFileRequest {
  stagedPath: string
  targetPath: string
  expectedRevision: string
  replacementRevision: string
  mode: number
}

export interface HostsConfirmMutationRequest {
  operation: string
  hostname: string
  addresses?: readonly string[]
}

export function createPluginHostsDialogConfirm(mainWindowId: number) {
  return async (request: HostsConfirmMutationRequest, signal: AbortSignal): Promise<boolean> => {
    const parentWindow = BrowserWindow.fromId(mainWindowId)
    if (!parentWindow || parentWindow.isDestroyed() || signal.aborted) return false
    const result = await dialog.showMessageBox(parentWindow, {
      type: 'warning',
      title: 'Confirm Hosts Update',
      message:
        request.operation === 'remove'
          ? `Remove ${request.hostname}?`
          : `Update ${request.hostname}?`,
      detail:
        request.operation === 'remove'
          ? 'This removes the managed hostname from the system Hosts file.'
          : `Addresses: ${request.addresses?.join(', ') ?? ''}`,
      buttons: ['Cancel', 'Apply'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal
    })
    return !parentWindow.isDestroyed() && !signal.aborted && result.response === 1
  }
}

export function createPluginHostsFileReplacer(hostsBackupDirectory: string) {
  return async (request: HostsReplaceFileRequest, signal: AbortSignal): Promise<'committed'> => {
    if (
      signal.aborted ||
      !/^[a-f0-9]{64}$/.test(request.expectedRevision) ||
      !/^[a-f0-9]{64}$/.test(request.replacementRevision)
    ) {
      throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
    }
    const relativeStage = path.relative(hostsBackupDirectory, request.stagedPath)
    if (!relativeStage || relativeStage.startsWith('..') || path.isAbsolute(relativeStage)) {
      throw new Error('PLUGIN_HOSTS_STAGE_INVALID')
    }
    const mode = (request.mode & 0o777).toString(8).padStart(4, '0')
    if (process.platform === 'darwin') {
      if (request.targetPath !== '/private/etc/hosts') {
        throw new Error('PLUGIN_HOSTS_TARGET_INVALID')
      }
      const privilegedTemp = `/private/etc/.tuff-hosts-${randomUUID()}`
      const command = [
        `trap ${quotePosixShellArgument(`/bin/rm -f ${quotePosixShellArgument(privilegedTemp)}`)} EXIT`,
        `exec 3<${quotePosixShellArgument(request.stagedPath)}`,
        'umask 077',
        `/bin/cat <&3 > ${quotePosixShellArgument(privilegedTemp)}`,
        `staged=$(/usr/bin/shasum -a 256 ${quotePosixShellArgument(privilegedTemp)} | /usr/bin/awk '{print $1}')`,
        `[ "$staged" = ${quotePosixShellArgument(request.replacementRevision)} ]`,
        `/usr/sbin/chown root:wheel ${quotePosixShellArgument(privilegedTemp)}`,
        `/bin/chmod ${mode} ${quotePosixShellArgument(privilegedTemp)}`,
        `current=$(/usr/bin/shasum -a 256 ${quotePosixShellArgument(request.targetPath)} | /usr/bin/awk '{print $1}')`,
        `if [ "$current" != ${quotePosixShellArgument(request.expectedRevision)} ]; then printf revision-conflict; exit 0; fi`,
        `/bin/mv -f ${quotePosixShellArgument(privilegedTemp)} ${quotePosixShellArgument(request.targetPath)}`,
        'printf committed'
      ].join(' && ')
      const script = `do shell script "${escapeAppleScriptString(command)}" with administrator privileges`
      const child = spawnSafe('/usr/bin/osascript', ['-e', script], {
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      })
      const outcome = await waitForFixedChildOutcome(child, signal, 'PLUGIN_HOSTS_WRITE_FAILED')
      if (outcome === 'revision-conflict') throw new Error('revision-conflict')
      return 'committed'
    }
    if (process.platform === 'linux') {
      if (request.targetPath !== '/etc/hosts') throw new Error('PLUGIN_HOSTS_TARGET_INVALID')
      const pkexec = (await fse.pathExists('/usr/bin/pkexec')) ? '/usr/bin/pkexec' : '/bin/pkexec'
      if (!(await fse.pathExists(pkexec))) throw new Error('PLUGIN_HOSTS_ELEVATION_UNAVAILABLE')
      const sha256sum = (await fse.pathExists('/usr/bin/sha256sum'))
        ? '/usr/bin/sha256sum'
        : '/bin/sha256sum'
      const privilegedTemp = `/etc/.tuff-hosts-${randomUUID()}`
      const command = [
        `trap ${quotePosixShellArgument(`/bin/rm -f ${quotePosixShellArgument(privilegedTemp)}`)} EXIT`,
        `exec 3<${quotePosixShellArgument(request.stagedPath)}`,
        'umask 077',
        `/bin/cat <&3 > ${quotePosixShellArgument(privilegedTemp)}`,
        `staged=$(${quotePosixShellArgument(sha256sum)} ${quotePosixShellArgument(privilegedTemp)} | /usr/bin/cut -d ' ' -f 1)`,
        `[ "$staged" = ${quotePosixShellArgument(request.replacementRevision)} ]`,
        `/bin/chown root:root ${quotePosixShellArgument(privilegedTemp)}`,
        `/bin/chmod ${mode} ${quotePosixShellArgument(privilegedTemp)}`,
        `current=$(${quotePosixShellArgument(sha256sum)} ${quotePosixShellArgument(request.targetPath)} | /usr/bin/cut -d ' ' -f 1)`,
        `if [ "$current" != ${quotePosixShellArgument(request.expectedRevision)} ]; then printf revision-conflict; exit 0; fi`,
        `/bin/mv -f ${quotePosixShellArgument(privilegedTemp)} ${quotePosixShellArgument(request.targetPath)}`,
        'printf committed'
      ].join(' && ')
      const child = spawnSafe(pkexec, ['/bin/sh', '-c', command], {
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      })
      const outcome = await waitForFixedChildOutcome(child, signal, 'PLUGIN_HOSTS_WRITE_FAILED')
      if (outcome === 'revision-conflict') throw new Error('revision-conflict')
      return 'committed'
    }
    if (process.platform === 'win32') {
      const windowsRoot = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows'
      const powershellPath = path.win32.join(
        windowsRoot,
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe'
      )
      const expectedTarget = path.win32.join(windowsRoot, 'System32', 'drivers', 'etc', 'hosts')
      if (
        !(await fse.pathExists(powershellPath)) ||
        path.win32.normalize(request.targetPath).toLowerCase() !== expectedTarget.toLowerCase()
      ) {
        throw new Error('PLUGIN_HOSTS_TARGET_INVALID')
      }
      const privilegedTemp = `${expectedTarget}.tuff-${randomUUID()}`
      const innerScript = [
        `$ErrorActionPreference='Stop'`,
        `$source=[System.IO.File]::Open(${quotePowerShellLiteral(request.stagedPath)},[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,[System.IO.FileShare]::None)`,
        `$destination=[System.IO.File]::Open(${quotePowerShellLiteral(privilegedTemp)},[System.IO.FileMode]::CreateNew,[System.IO.FileAccess]::Write,[System.IO.FileShare]::None)`,
        `try { $source.CopyTo($destination); $destination.Flush($true) } finally { $destination.Dispose(); $source.Dispose() }`,
        `$staged=(Get-FileHash -Algorithm SHA256 -LiteralPath ${quotePowerShellLiteral(privilegedTemp)}).Hash.ToLowerInvariant()`,
        `if ($staged -ne ${quotePowerShellLiteral(request.replacementRevision)}) { Remove-Item -LiteralPath ${quotePowerShellLiteral(privilegedTemp)} -Force; exit 74 }`,
        `$current=(Get-FileHash -Algorithm SHA256 -LiteralPath ${quotePowerShellLiteral(expectedTarget)}).Hash.ToLowerInvariant()`,
        `if ($current -ne ${quotePowerShellLiteral(request.expectedRevision)}) { Remove-Item -LiteralPath ${quotePowerShellLiteral(privilegedTemp)} -Force; exit 73 }`,
        `Move-Item -LiteralPath ${quotePowerShellLiteral(privilegedTemp)} -Destination ${quotePowerShellLiteral(expectedTarget)} -Force`
      ].join('; ')
      const innerEncoded = Buffer.from(innerScript, 'utf16le').toString('base64')
      const elevate = `$p=Start-Process -FilePath ${quotePowerShellLiteral(powershellPath)} -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand',${quotePowerShellLiteral(innerEncoded)}); if ($p.ExitCode -eq 73) { Write-Output 'revision-conflict'; exit 0 }; if ($p.ExitCode -eq 0) { Write-Output 'committed'; exit 0 }; exit $p.ExitCode`
      const encoded = Buffer.from(elevate, 'utf16le').toString('base64')
      const child = spawnSafe(
        powershellPath,
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        {
          shell: false,
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true
        }
      )
      const outcome = await waitForFixedChildOutcome(child, signal, 'PLUGIN_HOSTS_WRITE_FAILED')
      if (outcome === 'revision-conflict') throw new Error('revision-conflict')
      return 'committed'
    }
    throw new Error('PLUGIN_HOSTS_PLATFORM_UNSUPPORTED')
  }
}

export function createPluginVscodeProjectOpener(
  authorizeCapability: (pluginName: string, permissionId: string) => boolean
) {
  return async (
    target: string,
    kind: PluginVscodeProjectKind,
    signal: AbortSignal,
    proof: PluginVscodeProjectIdentityProof
  ): Promise<void> => {
    if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
    let executable: string
    let args: string[]
    if (process.platform === 'darwin') {
      executable = '/usr/bin/open'
      args = [
        '-a',
        proof.channel === 'insiders' ? 'Visual Studio Code - Insiders' : 'Visual Studio Code',
        '--args',
        '--',
        target
      ]
    } else if (process.platform === 'win32') {
      const directory =
        proof.channel === 'insiders' ? 'Microsoft VS Code Insiders' : 'Microsoft VS Code'
      const binary = proof.channel === 'insiders' ? 'Code - Insiders.exe' : 'Code.exe'
      const candidates = [
        process.env.LOCALAPPDATA
          ? path.win32.join(process.env.LOCALAPPDATA, 'Programs', directory, binary)
          : '',
        process.env.ProgramFiles ? path.win32.join(process.env.ProgramFiles, directory, binary) : ''
      ]
      const resolved = (
        await Promise.all(
          candidates.map(async (candidate) =>
            candidate && (await fse.pathExists(candidate)) ? candidate : null
          )
        )
      ).find((candidate): candidate is string => Boolean(candidate))
      if (!resolved) throw new Error('PLUGIN_VSCODE_PROJECT_OPEN_FAILED')
      executable = resolved
      args = ['--', target]
    } else if (process.platform === 'linux') {
      const binary = proof.channel === 'insiders' ? 'code-insiders' : 'code'
      const candidates = [`/usr/bin/${binary}`, `/usr/local/bin/${binary}`]
      const resolved = (
        await Promise.all(
          candidates.map(async (candidate) =>
            (await fse.pathExists(candidate)) ? candidate : null
          )
        )
      ).find((candidate): candidate is string => Boolean(candidate))
      if (!resolved) throw new Error('PLUGIN_VSCODE_PROJECT_OPEN_FAILED')
      executable = resolved
      args = ['--', target]
    } else {
      throw new Error('PLUGIN_VSCODE_PROJECT_OPEN_FAILED')
    }
    if (signal.aborted || !authorizeCapability('touch-vscode-projects', 'system.shell')) {
      throw new Error('PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED')
    }
    const targetStats = await fse.lstat(target)
    const canonicalTarget = await fse.realpath(target)
    const afterStats = await fse.stat(canonicalTarget)
    if (
      targetStats.isSymbolicLink() ||
      kind !== proof.kind ||
      proof.canonicalPath !== canonicalTarget ||
      String(afterStats.dev) !== proof.dev ||
      String(afterStats.ino) !== proof.ino ||
      String(afterStats.birthtimeMs) !== proof.birthtimeMs ||
      (kind === 'folder' && !afterStats.isDirectory()) ||
      (kind !== 'folder' && !afterStats.isFile())
    ) {
      throw new Error('PLUGIN_VSCODE_PROJECT_REPLACED')
    }
    if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
    const child = spawnSafe(executable, args, {
      shell: false,
      stdio: 'ignore',
      windowsHide: true
    })
    await (process.platform === 'win32' ? waitForFixedChildSpawn : waitForFixedChildProcess)(
      child,
      signal,
      'PLUGIN_VSCODE_PROJECT_OPEN_FAILED'
    )
  }
}

export function createPluginWorkspaceScriptDialogs(mainWindowId: number) {
  return {
    selectWorkspace: async (signal: AbortSignal): Promise<string | null> => {
      const parentWindow = BrowserWindow.fromId(mainWindowId)
      if (!parentWindow || parentWindow.isDestroyed() || signal.aborted) return null
      const selection = dialog.showOpenDialog(parentWindow, {
        title: 'Select Workspace',
        buttonLabel: 'Select',
        properties: ['openDirectory', 'noResolveAliases']
      })
      void selection.catch(() => undefined)
      return await new Promise<string | null>((resolve, reject) => {
        let settled = false
        const finish = (value: string | null, error?: unknown): void => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onAbort)
          if (error !== undefined) reject(error)
          else resolve(value)
        }
        const onAbort = (): void => finish(null)
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) {
          finish(null)
          return
        }
        void selection.then(
          (result) => {
            if (signal.aborted || parentWindow.isDestroyed() || result.canceled) {
              finish(null)
              return
            }
            finish(typeof result.filePaths[0] === 'string' ? result.filePaths[0] : null)
          },
          (error) => finish(null, error)
        )
      })
    },
    confirmRun: async (
      input: { scriptName: string; workspaceName: string },
      signal: AbortSignal
    ): Promise<boolean> => {
      const parentWindow = BrowserWindow.fromId(mainWindowId)
      if (!parentWindow || parentWindow.isDestroyed() || signal.aborted) return false
      const result = await dialog.showMessageBox(parentWindow, {
        type: 'warning',
        title: 'Run Workspace Script',
        message: `Run "${input.scriptName}"?`,
        detail: `Workspace: ${input.workspaceName}\nThe package script is project-owned code and may perform arbitrary actions.`,
        buttons: ['Cancel', 'Run'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal
      })
      return !parentWindow.isDestroyed() && !signal.aborted && result.response === 1
    }
  }
}

export function createPluginImageToolsHostAdapters(mainWindowId: number) {
  const filesystem = Object.freeze({
    lstat: (filePath: string) => fsp.lstat(filePath),
    realpath: (filePath: string) => fsp.realpath(filePath),
    open: (filePath: string, flags: number, mode?: number) => fsp.open(filePath, flags, mode),
    rename: (oldPath: string, newPath: string) => fsp.rename(oldPath, newPath),
    unlink: (filePath: string) => fsp.unlink(filePath)
  })
  const nativeSaveDialog = Object.freeze({
    async save(
      request: Readonly<{ defaultName: string; format: 'png' | 'webp' | 'jpeg' | 'ico' }>,
      signal: AbortSignal
    ): Promise<Readonly<{ cancelled: boolean; filePath?: string }>> {
      if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
      const extensions = request.format === 'jpeg' ? ['jpg', 'jpeg'] : [request.format]
      const options: SaveDialogOptions = {
        defaultPath: path.join(app.getPath('pictures'), request.defaultName),
        filters: [{ name: request.format.toUpperCase(), extensions }],
        properties: ['createDirectory', 'showOverwriteConfirmation']
      }
      const owner = BrowserWindow.fromId(mainWindowId)
      if (!owner || owner.isDestroyed()) return Object.freeze({ cancelled: true })
      const result = await abortablePluginImageOperation(
        dialog.showSaveDialog(owner, options),
        signal
      )
      if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
      if (result.canceled || !result.filePath) return Object.freeze({ cancelled: true })
      return Object.freeze({ cancelled: false, filePath: result.filePath })
    }
  })
  return { filesystem, nativeSaveDialog }
}

export function createPluginAiSessionsMetadataLister(homeDirectory: string) {
  const localAiSessionMetadata = createLocalAiSessionMetadataReader({ homeDirectory })
  return async (signal: AbortSignal) => {
    if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
    const [runs, localSnapshot] = await Promise.all([
      getPluginAiOrchestratorPort().listOrchestratorRuns({ limit: 200 }),
      localAiSessionMetadata(signal)
    ])
    const bySession = new Map<string, PluginAiSessionSourceEntry>()
    const counts = new Map<string, number>()
    for (const run of runs) {
      if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
      const key = run.sessionId
      counts.set(key, (counts.get(key) ?? 0) + 1)
      const project = path.basename(run.cwd).replace(/[\\/]/g, '').slice(0, 96) || '未命名项目'
      const state =
        run.status === 'completed'
          ? 'completed'
          : run.status === 'failed'
            ? 'failed'
            : run.status === 'cancelled' || run.status === 'interrupted'
              ? 'cancelled'
              : 'active'
      const current = bySession.get(key)
      if (!current || run.updatedAt > Date.parse(current.updatedAt)) {
        bySession.set(key, {
          platform: run.runtimeProvider === 'pi-core' ? 'trellis' : 'other',
          project,
          updatedAt: new Date(run.updatedAt).toISOString(),
          state,
          turnCount: 0,
          sourceId: key
        })
      }
    }
    const tuffEntries = [...bySession.entries()].map(([key, entry]) =>
      Object.freeze({ ...entry, turnCount: counts.get(key) ?? 0 })
    )
    return Object.freeze({
      entries: Object.freeze([...localSnapshot.entries, ...tuffEntries]),
      incomplete: localSnapshot.incomplete || runs.length >= 200
    })
  }
}
