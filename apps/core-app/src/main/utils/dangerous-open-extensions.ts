import path from 'node:path'

/**
 * Shared blocklist of executable, script, installer, shortcut, and macOS package extensions
 * that must never be launched directly through `shell.openPath`.
 *
 * Kept free of Electron imports so both download-target-policy and tool-gateway can share one
 * source of truth in pure-Node test environments as well as the main process.
 */
export const DANGEROUS_OPEN_EXTENSIONS: ReadonlySet<string> = new Set([
  '.action',
  '.app',
  '.appex',
  '.appimage',
  '.applescript',
  '.bash',
  '.bat',
  '.bin',
  '.bundle',
  '.cmd',
  '.com',
  '.command',
  '.component',
  '.cpl',
  '.csh',
  '.deb',
  '.desktop',
  '.dext',
  '.dmg',
  '.exe',
  '.framework',
  '.hta',
  '.inetloc',
  '.inf',
  '.jar',
  '.js',
  '.jse',
  '.kext',
  '.ksh',
  '.lnk',
  '.mpkg',
  '.msi',
  '.msp',
  '.msu',
  '.osascript',
  '.php',
  '.pif',
  '.pkg',
  '.pl',
  '.plugin',
  '.prefpane',
  '.ps1',
  '.psd1',
  '.psm1',
  '.py',
  '.rb',
  '.reg',
  '.rpm',
  '.run',
  '.saver',
  '.scpt',
  '.scptd',
  '.scr',
  '.sh',
  '.systemextension',
  '.terminal',
  '.vbe',
  '.vbs',
  '.wdgt',
  '.webloc',
  '.workflow',
  '.wsf',
  '.wsh',
  '.xpc',
  '.zsh'
])

/**
 * Returns true if `filePath` has an extension that causes OS-level execution, installation,
 * or script invocation when handed to `shell.openPath`.
 */
export function isDangerousOpenFilePath(filePath: string): boolean {
  const trimmed = typeof filePath === 'string' ? filePath.trim() : ''
  if (!trimmed) return false
  const cleaned = trimmed.replace(/[\\/]+$/, '')
  const ext = path.extname(cleaned).toLowerCase()
  return Boolean(ext) && DANGEROUS_OPEN_EXTENSIONS.has(ext)
}
