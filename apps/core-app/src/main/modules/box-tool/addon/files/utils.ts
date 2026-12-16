import type { TuffItem } from '@core-box/tuff'
import type { FileScanOptions } from '@talex-touch/utils/common/file-scan-constants'
import type { ScanDirectoryStats } from '@talex-touch/utils/common/file-scan-utils'
import type { files as filesSchema } from '../../../../db/schema'
import type { ScannedFileInfo } from './types'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { toTfileUrl } from '@talex-touch/utils/network'
import {
  isIndexableFile as globalIsIndexableFile,
  scanDirectory as globalScanDirectory,
  scanDirectoryBatches as globalScanDirectoryBatches
} from '@talex-touch/utils/common/file-scan-utils'
import { WHITELISTED_EXTENSIONS } from './constants'
import {
  THUMBNAIL_EXTENSIONS,
  THUMBNAIL_STATUS_EXTENSION_KEY,
  VIDEO_THUMBNAIL_EXTENSIONS,
  isThumbnailStatusCurrentVersion,
  normalizeExtension
} from './thumbnail-config'
import { isServableLocalFilePath } from '../../../../utils/local-file-policy'
import {
  FILE_ICON_META_EXTENSION_KEY,
  type FileIconCacheMeta
} from './services/file-provider-icon-cache-service'

export {
  getDirectoryLevelExclusionReason,
  getFileTraversalExclusionReason,
  getScanChildExclusionReason
} from './file-traversal-policy'

const DIRECT_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'svg', 'gif', 'bmp', 'webp', 'ico'])

const BASE64_MARKER = 'base64,'
const BASE64_PAYLOAD_PATTERN = /^[A-Za-z0-9+/=]+$/

export function isValidBase64DataUrl(value: string): boolean {
  const markerIndex = value.indexOf(BASE64_MARKER)
  if (markerIndex === -1) return true
  const payload = value.slice(markerIndex + BASE64_MARKER.length)
  return payload.length > 0 && BASE64_PAYLOAD_PATTERN.test(payload)
}

export function isIndexableFile(
  fullPath: string,
  extension: string,
  fileName: string,
  options?: FileScanOptions
): boolean {
  // 使用全局工具进行基础过滤
  if (!globalIsIndexableFile(fullPath, extension, fileName, options)) {
    return false
  }

  // 检查是否在白名单扩展名中（应用特定的白名单检查）
  if (!WHITELISTED_EXTENSIONS.has(extension)) {
    return false
  }

  return true
}

export async function scanDirectory(
  dirPath: string,
  excludePaths?: Set<string>,
  options?: FileScanOptions
): Promise<ScannedFileInfo[]> {
  // 使用全局扫描工具
  const globalFiles = await globalScanDirectory(dirPath, options, excludePaths)

  // 转换为本地 ScannedFileInfo 格式
  return globalFiles.map((file) => ({
    path: file.path,
    name: file.name,
    extension: file.extension,
    size: file.size,
    ctime: file.ctime,
    mtime: file.mtime
  }))
}

export async function scanDirectoryBatches(
  dirPath: string,
  onBatch: (batch: ScannedFileInfo[]) => Promise<void>,
  excludePaths?: Set<string>,
  options?: FileScanOptions,
  signal?: AbortSignal,
  batchSize = 500
): Promise<ScanDirectoryStats> {
  return await globalScanDirectoryBatches(
    dirPath,
    async (batch) => {
      await onBatch(
        batch.map((file) => ({
          path: file.path,
          name: file.name,
          extension: file.extension,
          size: file.size,
          ctime: file.ctime,
          mtime: file.mtime
        }))
      )
    },
    options,
    excludePaths,
    { batchSize, signal }
  )
}

const FILE_MIME_TYPES: Readonly<Record<string, string>> = {
  aac: 'audio/aac',
  avi: 'video/x-msvideo',
  bmp: 'image/bmp',
  cjs: 'text/javascript',
  conf: 'text/plain',
  csv: 'text/csv',
  env: 'text/plain',
  flac: 'audio/flac',
  gif: 'image/gif',
  gz: 'application/gzip',
  htm: 'text/html',
  html: 'text/html',
  ico: 'image/x-icon',
  ini: 'text/plain',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  js: 'text/javascript',
  json: 'application/json',
  jsx: 'text/javascript',
  log: 'text/plain',
  md: 'text/markdown',
  mjs: 'text/javascript',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  ogg: 'audio/ogg',
  pdf: 'application/pdf',
  png: 'image/png',
  ps1: 'text/plain',
  sh: 'text/x-shellscript',
  svg: 'image/svg+xml',
  tar: 'application/x-tar',
  toml: 'application/toml',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  txt: 'text/plain',
  wav: 'audio/wav',
  webm: 'video/webm',
  webp: 'image/webp',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  zip: 'application/zip'
}

function resolveFileMimeType(extension: string): string {
  return FILE_MIME_TYPES[extension] ?? 'application/octet-stream'
}

export function mapFileToTuffItem(
  file: typeof filesSchema.$inferSelect,
  _extensions: Record<string, string>,
  providerId: string,
  providerName: string,
  onMissingIcon?: (file: typeof filesSchema.$inferSelect) => void,
  onMissingThumbnail?: (file: typeof filesSchema.$inferSelect) => void
): TuffItem {
  const extension = normalizeExtension(file.extension || path.extname(file.name) || '')
  let cachedIcon = _extensions.icon
  const rawIconMeta = _extensions[FILE_ICON_META_EXTENSION_KEY]
  // A cached icon whose metadata no longer describes the file is out of date, but it is still a
  // picture of *this* file's type. Dropping it for the duration of an asynchronous re-extraction
  // is what made a row blink from its native icon to the generic glyph on every touch; the row
  // keeps rendering the old icon and the refresh lands in the database behind it.
  let iconNeedsRefresh = false
  if (cachedIcon && rawIconMeta) {
    try {
      if (rawIconMeta.length > 1024) cachedIcon = ''
      else {
        const meta = JSON.parse(rawIconMeta) as FileIconCacheMeta
        if (meta.mtime !== file.mtime.getTime() || meta.size !== (file.size ?? null))
          iconNeedsRefresh = true
      }
    } catch {
      cachedIcon = ''
    }
  }

  const isDir = Boolean(file.isDir || file.type === 'directory')
  let icon: { type: 'file' | 'url' | 'class' | 'emoji'; value: string; colorful?: boolean }

  const thumbnail = _extensions.thumbnail
  // A stored thumbnail is only usable when its encoder version is current: the bytes of an older
  // one do not describe the same picture the current encoder would produce, so the row asks for a
  // new one instead of showing the old.
  if (
    !isDir &&
    thumbnail &&
    isThumbnailStatusCurrentVersion(_extensions[THUMBNAIL_STATUS_EXTENSION_KEY])
  ) {
    // Use pre-generated thumbnail for fast display
    const thumbnailSource = thumbnail.startsWith('data:') ? thumbnail : toTfileUrl(thumbnail)
    // Raster thumbnails carry the picture's own alpha and colors, so they must not be run through
    // the monochrome-SVG path.
    icon = { type: 'url', value: thumbnailSource, colorful: true }
  } else if (!isDir && THUMBNAIL_EXTENSIONS.has(extension) && onMissingThumbnail) {
    // Prefer placeholder until thumbnail is ready to avoid blocking IO
    onMissingThumbnail?.(file)
    icon = {
      type: 'class',
      value: VIDEO_THUMBNAIL_EXTENSIONS.has(extension) ? 'i-ri-video-line' : 'i-ri-image-line'
    }
  } else if (
    !isDir &&
    DIRECT_IMAGE_EXTENSIONS.has(extension) &&
    isServableLocalFilePath(file.path)
  ) {
    // The picture itself, but only where tfile will serve it: for a screenshot under ~/Pictures
    // the request is refused and the renderer shows its "image failed" square, so such a file
    // takes the OS icon or the glyph below like any other.
    //
    // `colorful` keeps the renderer from treating the SVG as a monochrome icon template: an SVG
    // with no color attributes of its own is otherwise masked and painted with `currentColor`,
    // which turns a real picture into a silhouette.
    icon = {
      type: 'file',
      value: file.path,
      colorful: true
    }
  } else if (cachedIcon) {
    // The cached icon renders whether or not its metadata is current; a mismatch only asks for a
    // background refresh so the value eventually catches up with the file.
    if (iconNeedsRefresh) onMissingIcon?.(file)
    icon = {
      type: 'url',
      value: cachedIcon.startsWith('data:') ? cachedIcon : toTfileUrl(cachedIcon)
    }
  } else {
    // Trigger lazy load if callback provided
    onMissingIcon?.(file)
    // Return default/empty icon while loading
    icon = {
      type: 'class',
      value: isDir ? 'i-ri-folder-line' : 'i-ri-file-line' // Default folder/file icon
    }
  }
  return {
    id: file.path,
    source: {
      type: 'file',
      id: providerId,
      name: providerName
    },
    kind: 'file',
    render: {
      mode: 'default',
      basic: {
        title: file.name,
        subtitle: file.path,
        icon
      }
    },
    actions: buildFileItemActions(file.path),
    meta: {
      file: {
        path: file.path,
        size: file.size ?? undefined,
        mime_type: isDir ? 'inode/directory' : resolveFileMimeType(extension),
        created_at: file.ctime.toISOString(),
        modified_at: file.mtime.toISOString(),
        extension: (file.extension || path.extname(file.name) || '')
          .replace(/^\./, '')
          .toLowerCase(),
        ...(isDir ? { isDir: true } : {})
      }
    }
  }
}

export function buildFileItemActions(filePath: string): NonNullable<TuffItem['actions']> {
  return [
    {
      id: 'open-file',
      type: 'open',
      label: 'Open',
      primary: true,
      payload: {
        path: filePath
      }
    },
    {
      id: 'open-folder',
      type: 'open',
      label: 'Open Folder',
      payload: {
        path: path.dirname(filePath)
      }
    },
    ...buildFilePathCopyActions(filePath)
  ]
}

function buildFilePathCopyActions(filePath: string): NonNullable<TuffItem['actions']> {
  const windowsPath = convertWslPathToWindowsPath(filePath)
  const wslPath = convertWindowsPathToWslPath(filePath)
  const actions: NonNullable<TuffItem['actions']> = [
    {
      id: 'file-copy-path',
      type: 'copy',
      label: 'Copy Path',
      payload: {
        text: filePath
      }
    },
    {
      id: 'file-copy-shell-path',
      type: 'copy',
      label: 'Copy Shell Path',
      payload: {
        text: escapeShellPath(filePath)
      }
    },
    {
      id: 'file-copy-url',
      type: 'copy',
      label: 'Copy File URL',
      payload: {
        text: pathToFileURL(filePath).href
      }
    }
  ]

  if (windowsPath) {
    actions.push({
      id: 'file-copy-windows-path',
      type: 'copy',
      label: 'Copy Windows Path',
      payload: {
        text: windowsPath
      }
    })
  }

  if (wslPath) {
    actions.push({
      id: 'file-copy-wsl-path',
      type: 'copy',
      label: 'Copy WSL Path',
      payload: {
        text: wslPath
      }
    })
  }

  return actions
}

function escapeShellPath(filePath: string): string {
  return `'${filePath.replace(/'/g, "'\\''")}'`
}

function convertWindowsPathToWslPath(filePath: string): string | undefined {
  const match = /^([a-zA-Z]):[\\/](.*)$/.exec(filePath)
  if (!match) return undefined

  const drive = match[1].toLowerCase()
  const rest = match[2].replace(/\\/g, '/')
  return `/mnt/${drive}/${rest}`
}

function convertWslPathToWindowsPath(filePath: string): string | undefined {
  const match = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(filePath)
  if (!match) return undefined

  const drive = match[1].toUpperCase()
  const rest = match[2]?.replace(/\//g, '\\') ?? ''
  return rest ? `${drive}:\\${rest}` : `${drive}:\\`
}
