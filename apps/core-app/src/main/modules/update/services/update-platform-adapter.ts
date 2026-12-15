import type { PreviousUpdateAsset, UpdateHandoffCommand } from './update-recovery-store'
import type { PreparedMacUpdate } from './macos-update-preparation'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { resolveWindowsInstallerCommand } from './windows-installer-strategy'

export interface PlatformInstallSpec {
  handoff: UpdateHandoffCommand
  recovery: UpdateHandoffCommand | null
  cleanupPaths: string[]
  previousVersion: string | null
  recoveryAvailable: boolean
  macosTransaction?: { appBundlePath: string; stageRoot: string }
}

export interface PlatformInstallSpecInput {
  platform: NodeJS.Platform
  packagePath: string
  currentVersion: string
  previousAsset: PreviousUpdateAsset | null
  rollbackFromVersion: string | null
  attemptRoot: string
  resourcesPath: string
  appPath: string
  appBundlePath: string | null
  allowRecovery: boolean
  preparedMacUpdate?: PreparedMacUpdate
  /** Optional overrides for deterministic cross-platform Linux handoff resolution in tests. */
  env?: NodeJS.ProcessEnv
  hasCommand?: (command: string) => boolean
}

export function buildPlatformInstallSpec(input: PlatformInstallSpecInput): PlatformInstallSpec {
  if (input.platform === 'darwin') return buildMacInstallSpec(input)
  if (input.platform === 'win32') return buildWindowsInstallSpec(input)
  if (input.platform === 'linux') return buildLinuxInstallSpec(input)
  throw new Error(`Unsupported update platform: ${input.platform}`)
}

export async function preparePlatformPackage(
  platform: NodeJS.Platform,
  packagePath: string
): Promise<void> {
  if (platform === 'linux' && path.extname(packagePath).toLowerCase() === '.appimage') {
    const linkStat = await fs.promises.lstat(packagePath)
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
      throw new Error('Linux AppImage update package must be a regular non-symlink file')
    }
    await fs.promises.chmod(packagePath, 0o755)
    const updatedStat = await fs.promises.stat(packagePath)
    if ((updatedStat.mode & 0o111) === 0) {
      throw new Error('Failed to mark Linux AppImage update package executable')
    }
  }
}

export function resolveCurrentMacAppBundlePath(executablePath: string): string | null {
  const appBundlePath = path.resolve(executablePath, '..', '..', '..')
  return appBundlePath.toLowerCase().endsWith('.app') ? appBundlePath : null
}

export type UpdateInstallPreflightErrorCode =
  | 'MAC_UPDATE_DESTINATION_NOT_WRITABLE'
  | 'MAC_UPDATE_BUILD_UNTRUSTED'

export class UpdateInstallPreflightError extends Error {
  constructor(
    readonly code: UpdateInstallPreflightErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'UpdateInstallPreflightError'
  }
}

export interface PlatformInstallPreflightInput {
  platform: NodeJS.Platform
  executablePath: string
  buildVerificationStatus: {
    isVerified: boolean
    isOfficialBuild: boolean
    verificationFailed: boolean
    hasOfficialKey: boolean
  }
}

export function assertPlatformInstallPreflight(
  input: PlatformInstallPreflightInput,
  access: (targetPath: fs.PathLike, mode?: number) => void = fs.accessSync
): void {
  if (input.platform !== 'darwin') return

  const status = input.buildVerificationStatus
  if (
    !status.isVerified ||
    !status.isOfficialBuild ||
    status.verificationFailed ||
    !status.hasOfficialKey
  ) {
    throw new UpdateInstallPreflightError(
      'MAC_UPDATE_BUILD_UNTRUSTED',
      'Silent macOS updates require an official verified Tuff build'
    )
  }

  const appBundlePath = resolveCurrentMacAppBundlePath(input.executablePath)
  if (!appBundlePath) {
    throw new UpdateInstallPreflightError(
      'MAC_UPDATE_DESTINATION_NOT_WRITABLE',
      'Unable to resolve the current macOS application bundle'
    )
  }

  try {
    access(appBundlePath, fs.constants.R_OK | fs.constants.X_OK)
    access(path.dirname(appBundlePath), fs.constants.W_OK | fs.constants.X_OK)
  } catch {
    throw new UpdateInstallPreflightError(
      'MAC_UPDATE_DESTINATION_NOT_WRITABLE',
      'Tuff cannot replace the current app without requesting administrator permission'
    )
  }
}

function buildMacInstallSpec(input: PlatformInstallSpecInput): PlatformInstallSpec {
  const prepared = input.preparedMacUpdate
  if (!prepared || prepared.appBundlePath !== input.appBundlePath) {
    throw new Error('macOS installation requires a verified prepared application')
  }
  const applyScript = path.join(input.attemptRoot, 'macos-apply-update.sh')
  const restoreScript = path.join(input.attemptRoot, 'macos-restore-update.sh')
  const swapHelper = path.join(input.attemptRoot, 'tuff-native-update')
  const preparedApp = path.join(prepared.stageRoot, 'prepared.app')
  const logPath = path.join(input.attemptRoot, 'macos-update.log')
  const recoveryAllowed = hasExpectedRollbackCurrent(input)
  return {
    handoff: {
      command: '/bin/bash',
      args: [
        applyScript,
        '--prepared',
        preparedApp,
        '--dest',
        prepared.appBundlePath,
        '--swap-helper',
        swapHelper,
        '--version',
        prepared.targetVersion,
        '--previous-version',
        input.currentVersion,
        '--pid',
        String(process.pid),
        '--log',
        logPath
      ],
      waitForExit: true
    },
    recovery: recoveryAllowed
      ? {
          command: '/bin/bash',
          args: [
            restoreScript,
            '--backup',
            preparedApp,
            '--dest',
            prepared.appBundlePath,
            '--swap-helper',
            swapHelper,
            '--version',
            input.currentVersion,
            '--failed-version',
            prepared.targetVersion,
            '--log',
            logPath
          ],
          waitForExit: true
        }
      : null,
    cleanupPaths: [applyScript, restoreScript, swapHelper],
    macosTransaction: { appBundlePath: prepared.appBundlePath, stageRoot: prepared.stageRoot },
    previousVersion: recoveryAllowed ? input.currentVersion : null,
    recoveryAvailable: recoveryAllowed
  }
}
function buildWindowsInstallSpec(input: PlatformInstallSpecInput): PlatformInstallSpec {
  const target = resolveWindowsInstallerCommand(input.packagePath)
  if (!target) throw new Error('Unsupported Windows update installer')
  const previous = hasExpectedPreviousAsset(input)
    ? resolvePreviousCommand('win32', input.previousAsset)
    : null

  return {
    handoff: { ...target, waitForExit: false },
    recovery: previous,
    cleanupPaths: [],
    previousVersion: previous ? input.previousAsset!.version : null,
    recoveryAvailable: previous !== null
  }
}

const DEFAULT_LINUX_BIN_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'

export function resolveLinuxExecutableOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const trimmed = command.trim()
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || /[\r\n\0]/.test(trimmed)) {
    return false
  }
  const dirs = (env.PATH?.trim() || DEFAULT_LINUX_BIN_PATH)
    .split(':')
    .map((entry) => entry.trim())
    .filter(Boolean)

  for (const dir of dirs) {
    const candidate = path.join(dir, trimmed)
    try {
      const stat = fs.statSync(candidate)
      if (!stat.isFile()) continue
      fs.accessSync(candidate, fs.constants.X_OK)
      return true
    } catch {
      // continue searching PATH
    }
  }
  return false
}

export function resolveLinuxAppImageDestination(
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath
): string {
  const fromEnv = env.APPIMAGE?.trim()
  if (fromEnv && !/[\r\n\0]/.test(fromEnv)) {
    return fromEnv
  }
  return execPath
}

export function resolveLinuxDebInstallCommand(
  packagePath: string,
  hasCommand: (command: string) => boolean = resolveLinuxExecutableOnPath
): UpdateHandoffCommand {
  if (hasCommand('pkexec')) {
    if (hasCommand('apt-get')) {
      return {
        command: 'pkexec',
        args: ['apt-get', 'install', '-y', packagePath],
        waitForExit: true
      }
    }
    if (hasCommand('dpkg')) {
      return {
        command: 'pkexec',
        args: ['dpkg', '-i', packagePath],
        waitForExit: true
      }
    }
  }
  if (hasCommand('xdg-open')) {
    return {
      command: 'xdg-open',
      args: [packagePath],
      waitForExit: false
    }
  }
  throw new Error(
    'Unable to install Linux .deb update package: neither pkexec (apt-get/dpkg) nor xdg-open is available'
  )
}

export function resolveLinuxRpmInstallCommand(
  packagePath: string,
  hasCommand: (command: string) => boolean = resolveLinuxExecutableOnPath
): UpdateHandoffCommand {
  if (hasCommand('pkexec')) {
    if (hasCommand('dnf')) {
      return {
        command: 'pkexec',
        args: ['dnf', 'install', '-y', packagePath],
        waitForExit: true
      }
    }
    if (hasCommand('zypper')) {
      return {
        command: 'pkexec',
        args: ['zypper', '--non-interactive', 'install', packagePath],
        waitForExit: true
      }
    }
    if (hasCommand('rpm')) {
      return {
        command: 'pkexec',
        args: ['rpm', '-Uvh', packagePath],
        waitForExit: true
      }
    }
  }
  if (hasCommand('xdg-open')) {
    return {
      command: 'xdg-open',
      args: [packagePath],
      waitForExit: false
    }
  }
  throw new Error(
    'Unable to install Linux .rpm update package: neither pkexec (dnf/zypper/rpm) nor xdg-open is available'
  )
}

function tryResolveBundledScript(
  name: string,
  resourcesPath: string,
  appPath: string
): string | null {
  try {
    return resolveBundledScript(name, resourcesPath, appPath)
  } catch {
    return null
  }
}

function buildLinuxInstallSpec(input: PlatformInstallSpecInput): PlatformInstallSpec {
  const extension = path.extname(input.packagePath).toLowerCase()
  const env = input.env ?? process.env
  const hasCommand =
    input.hasCommand ?? ((command: string) => resolveLinuxExecutableOnPath(command, env))
  const previous = hasExpectedPreviousAsset(input)
    ? resolvePreviousCommand('linux', input.previousAsset, hasCommand)
    : null
  const previousVersion = previous ? input.previousAsset!.version : null

  if (extension !== '.appimage' && extension !== '.deb' && extension !== '.rpm') {
    throw new Error('Unsupported Linux update package')
  }

  if (extension === '.rpm') {
    return {
      handoff: resolveLinuxRpmInstallCommand(input.packagePath, hasCommand),
      recovery: previous,
      cleanupPaths: [],
      previousVersion,
      recoveryAvailable: previous !== null
    }
  }

  const logPath = path.join(input.attemptRoot, 'linux-update.log')

  if (extension === '.appimage') {
    const applyScript = resolveBundledScript(
      'linux-apply-update.sh',
      input.resourcesPath,
      input.appPath
    )
    // Replace the *running* AppImage in place so the update actually lands. The
    // AppImage runtime exposes its real path via $APPIMAGE; fall back to execPath.
    const destAppImage = resolveLinuxAppImageDestination(env, process.execPath)
    const backupPath = path.join(input.attemptRoot, 'linux-backup.AppImage')
    return {
      handoff: {
        command: '/bin/bash',
        args: [
          applyScript,
          '--source',
          input.packagePath,
          '--dest',
          destAppImage,
          '--backup',
          backupPath,
          '--pid',
          String(process.pid),
          '--log',
          logPath
        ],
        waitForExit: true
      },
      recovery: previous,
      cleanupPaths: [backupPath],
      previousVersion,
      recoveryAvailable: previous !== null
    }
  }

  // .deb: prefer the bundled apply script (which handles exit-wait, pkexec elevation,
  // relaunch, and xdg-open fallback); fall back cleanly to direct pkexec/xdg-open if absent.
  const applyScript = tryResolveBundledScript(
    'linux-apply-update.sh',
    input.resourcesPath,
    input.appPath
  )
  if (!applyScript) {
    return {
      handoff: resolveLinuxDebInstallCommand(input.packagePath, hasCommand),
      recovery: previous,
      cleanupPaths: [],
      previousVersion,
      recoveryAvailable: previous !== null
    }
  }

  return {
    handoff: {
      command: '/bin/bash',
      args: [
        applyScript,
        '--deb',
        input.packagePath,
        '--dest',
        process.execPath,
        '--pid',
        String(process.pid),
        '--log',
        logPath
      ],
      waitForExit: true
    },
    recovery: previous,
    cleanupPaths: [],
    previousVersion,
    recoveryAvailable: previous !== null
  }
}

function hasExpectedRollbackCurrent(input: PlatformInstallSpecInput): boolean {
  return (
    input.allowRecovery &&
    input.rollbackFromVersion !== null &&
    normalizeVersion(input.currentVersion) === normalizeVersion(input.rollbackFromVersion)
  )
}

function hasExpectedPreviousAsset(input: PlatformInstallSpecInput): boolean {
  return (
    hasExpectedRollbackCurrent(input) &&
    input.previousAsset !== null &&
    normalizeVersion(input.previousAsset.version) === normalizeVersion(input.rollbackFromVersion!)
  )
}

function normalizeVersion(value: string): string {
  return value.trim().replace(/^v/i, '')
}

function resolvePreviousCommand(
  platform: 'win32' | 'linux',
  asset: PreviousUpdateAsset | null,
  hasCommand?: (command: string) => boolean
): UpdateHandoffCommand | null {
  if (!asset || asset.platform !== platform) return null
  if (platform === 'win32') {
    const command = resolveWindowsInstallerCommand(asset.filePath)
    return command ? { ...command, waitForExit: false } : null
  }
  return resolveLinuxCommand(asset.filePath, hasCommand)
}

function resolveLinuxCommand(
  packagePath: string,
  hasCommand?: (command: string) => boolean
): UpdateHandoffCommand {
  const extension = path.extname(packagePath).toLowerCase()
  if (extension === '.appimage') {
    return { command: packagePath, args: [], waitForExit: false }
  }
  if (extension === '.deb') {
    try {
      return resolveLinuxDebInstallCommand(packagePath, hasCommand)
    } catch {
      return { command: 'xdg-open', args: [packagePath], waitForExit: false }
    }
  }
  if (extension === '.rpm') {
    try {
      return resolveLinuxRpmInstallCommand(packagePath, hasCommand)
    } catch {
      return { command: 'xdg-open', args: [packagePath], waitForExit: false }
    }
  }
  throw new Error('Unsupported Linux update package')
}

export function resolveBundledScript(name: string, resourcesPath: string, appPath: string): string {
  const candidates = [
    path.join(resourcesPath, 'resources', 'scripts', name),
    path.join(resourcesPath, 'scripts', name),
    path.join(appPath, 'resources', 'scripts', name),
    path.resolve(process.cwd(), 'resources', 'scripts', name)
  ]
  const resolved = candidates.find((candidate) => fs.existsSync(candidate))
  if (!resolved) throw new Error(`Bundled update script is missing: ${name}`)
  return resolved
}
