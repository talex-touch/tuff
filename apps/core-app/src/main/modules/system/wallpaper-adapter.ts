import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { withOSAdapter } from '@talex-touch/utils/electron/env-tool'

const execFileAsync = promisify(execFile)
const WALLPAPER_CACHE_TTL_MS = 60_000

export interface WallpaperAdapter {
  getDesktopWallpaperPath(): Promise<string | null>
  peekDesktopWallpaperPath?(): { cached: boolean; path: string | null }
  primeDesktopWallpaperPath?(): void
}

async function execFileOutput(command: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: 2_000,
      maxBuffer: 64 * 1024,
      windowsHide: true
    })
    return typeof stdout === 'string' ? stdout.trim() : null
  } catch {
    return null
  }
}

class DesktopWallpaperAdapter implements WallpaperAdapter {
  private cache: { path: string | null; expiresAt: number } | null = null
  private inFlight: Promise<string | null> | null = null

  async getDesktopWallpaperPath(): Promise<string | null> {
    if (this.cache && Date.now() < this.cache.expiresAt) return this.cache.path

    if (!this.inFlight) {
      this.inFlight = this.resolveDesktopWallpaperPath()
        .catch(() => null)
        .then((path) => {
          // Cache absence/failure too, otherwise an unavailable desktop spawns a query per caller.
          this.cache = { path, expiresAt: Date.now() + WALLPAPER_CACHE_TTL_MS }
          return path
        })
        .finally(() => {
          this.inFlight = null
        })
    }

    // Cold reads share one query. Warm readers never wait on an OS refresh.
    return this.cache ? this.cache.path : await this.inFlight
  }

  peekDesktopWallpaperPath(): { cached: boolean; path: string | null } {
    if (!this.cache) {
      return { cached: false, path: null }
    }
    return { cached: true, path: this.cache.path }
  }

  primeDesktopWallpaperPath(): void {
    if (this.inFlight) return
    if (this.cache && Date.now() < this.cache.expiresAt) return
    void this.getDesktopWallpaperPath().catch(() => null)
  }

  private async resolveDesktopWallpaperPath(): Promise<string | null> {
    const resolver = withOSAdapter<void, Promise<string | null>>({
      win32: () => this.getWindowsWallpaperPath(),
      darwin: () => this.getMacOSWallpaperPath(),
      linux: () => this.getLinuxWallpaperPath()
    })

    return resolver ? await resolver : null
  }

  private async getWindowsWallpaperPath(): Promise<string | null> {
    const output = await execFileOutput('reg', [
      'query',
      'HKCU\\Control Panel\\Desktop',
      '/v',
      'WallPaper'
    ])
    if (!output) return null

    const line = output
      .split(/\r?\n/)
      .map((item) => item.trim())
      .find((item) => item.toLowerCase().startsWith('wallpaper'))
    if (!line) return null

    const parts = line.split(/\s{2,}/)
    return parts[parts.length - 1] || null
  }

  private async getMacOSWallpaperPath(): Promise<string | null> {
    const output = await execFileOutput('osascript', [
      '-e',
      'tell application "System Events" to get POSIX path of (get picture of item 1 of desktops)'
    ])
    return output || null
  }

  private async getLinuxWallpaperPath(): Promise<string | null> {
    const output = await execFileOutput('gsettings', [
      'get',
      'org.gnome.desktop.background',
      'picture-uri'
    ])
    if (!output) return null

    const cleaned = output.replace(/^'+|'+$/g, '')
    if (!cleaned || cleaned === 'none') return null
    if (cleaned.startsWith('file://')) {
      return decodeURI(cleaned.replace('file://', ''))
    }
    return cleaned
  }
}

export const wallpaperAdapter: WallpaperAdapter = new DesktopWallpaperAdapter()
