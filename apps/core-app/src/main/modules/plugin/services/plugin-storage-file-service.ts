import path from 'node:path'
import fse from 'fs-extra'
import { resolveSafePath } from '@talex-touch/utils/common/utils/safe-path'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import {
  PluginStorageUpdatedEvent,
  TalexEvents,
  touchEventBus
} from '../../../core/eventbus/touch-event'
import type { Logger } from '../../../utils/logger'

/**
 * Per-plugin config storage quota. Caps both a single write and the directory total, so a plugin
 * cannot get around it by splitting one oversized payload across many files.
 *
 * Exported so quota tests derive their fixtures from it; a hard-coded payload count stops
 * reaching the ceiling the moment the quota moves and the test then passes without testing.
 */
export const PLUGIN_CONFIG_MAX_SIZE = 100 * 1024 * 1024
export const PLUGIN_CONFIG_MAX_FILES = 1_000

export interface StorageTreeNode {
  name: string
  path: string
  type: 'file' | 'directory'
  size: number
  modified: number
  children?: StorageTreeNode[]
}

export type PluginStorageRootKind = 'config' | 'runtimeLogs' | 'dataLogs' | 'temp'

export interface PluginStorageRoot {
  kind: PluginStorageRootKind
  name: string
  path: string
}

export interface PluginStorageFileDetails {
  name: string
  path: string
  size: number
  created: number
  modified: number
  type: string
  content?: unknown
  truncated?: boolean
}

export interface PluginStorageStats {
  totalSize: number
  fileCount: number
  dirCount: number
  maxSize: number
  usagePercent: number
}

export interface PluginStorageFileServiceOptions {
  getPluginName: () => string
  getConfigPath: () => string
  getStorageRoots: () => PluginStorageRoot[]
  resolveTransport: () => ITuffTransportMain
  log: Logger
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function getFileType(ext: string): string {
  const typeMap: Record<string, string> = {
    '.json': 'json',
    '.log': 'log',
    '.txt': 'text',
    '.md': 'text',
    '.png': 'image',
    '.jpg': 'image',
    '.jpeg': 'image',
    '.gif': 'image',
    '.webp': 'image',
    '.svg': 'image'
  }
  return typeMap[ext] || 'other'
}

function getMaxPreviewSize(fileType: string): number {
  const sizeMap: Record<string, number> = {
    json: 100 * 1024, // 100KB
    text: 50 * 1024, // 50KB
    log: 50 * 1024, // 50KB
    image: 5 * 1024 * 1024, // 5MB
    other: 0 // No preview
  }
  return sizeMap[fileType] || 0
}

/**
 * Owns per-plugin JSON config reads/writes, projected storage quota enforcement,
 * storage tree/stat inspection, preview loading, and storage-update broadcasts.
 */
export class PluginStorageFileService {
  constructor(private readonly options: PluginStorageFileServiceOptions) {}

  getPluginFile(fileName: string): object {
    const pluginName = this.options.getPluginName()
    const configPath = this.options.getConfigPath()
    const safePath = resolveSafePath(configPath, fileName)
    if (!safePath.resolvedPath) {
      this.options.log.warn(`[Plugin ${pluginName}] Invalid file path`, {
        meta: { fileName },
        error: safePath.error
      })
      return {}
    }
    const targetPath = safePath.resolvedPath
    fse.ensureDirSync(configPath)
    return fse.existsSync(targetPath) ? JSON.parse(fse.readFileSync(targetPath, 'utf-8')) : {}
  }

  private projectConfigStorage(
    configPath: string,
    targetPath: string,
    nextBytes: number
  ): { totalBytes: number; fileCount: number } {
    let totalBytes = nextBytes
    let fileCount = 1

    const walk = (dirPath: string): void => {
      for (const name of fse.readdirSync(dirPath)) {
        const entryPath = path.join(dirPath, name)
        const entry = fse.lstatSync(entryPath)
        if (entry.isDirectory()) {
          walk(entryPath)
          continue
        }
        if (!entry.isFile() || entryPath === targetPath) continue
        fileCount += 1
        totalBytes += entry.size
      }
    }

    if (fse.existsSync(configPath)) walk(configPath)
    return { totalBytes, fileCount }
  }

  savePluginFile(
    fileName: string,
    content: unknown,
    options?: { broadcast?: boolean }
  ): { success: boolean; error?: string } {
    const pluginName = this.options.getPluginName()
    const configPath = this.options.getConfigPath()
    const safePath = resolveSafePath(configPath, fileName)
    if (!safePath.resolvedPath) {
      return { success: false, error: safePath.error ?? 'Invalid file path' }
    }
    const configData = JSON.stringify(content)
    if (typeof configData !== 'string') {
      return { success: false, error: 'Invalid content' }
    }

    const nextBytes = Buffer.byteLength(configData, 'utf-8')
    if (nextBytes > PLUGIN_CONFIG_MAX_SIZE) {
      return {
        success: false,
        error: `File size exceeds the ${PLUGIN_CONFIG_MAX_SIZE} limit for plugin ${pluginName}`
      }
    }

    const targetPath = safePath.resolvedPath
    const projected = this.projectConfigStorage(configPath, targetPath, nextBytes)
    if (
      projected.totalBytes > PLUGIN_CONFIG_MAX_SIZE ||
      projected.fileCount > PLUGIN_CONFIG_MAX_FILES
    ) {
      return {
        success: false,
        error:
          `Storage quota exceeded for plugin ${pluginName}: ` +
          `${projected.fileCount} file(s), ${projected.totalBytes} bytes would exceed ` +
          `${PLUGIN_CONFIG_MAX_FILES} files / ${PLUGIN_CONFIG_MAX_SIZE} bytes`
      }
    }

    fse.ensureDirSync(configPath)
    fse.writeFileSync(targetPath, configData)

    if (options?.broadcast !== false) {
      this.broadcastStorageUpdate(fileName)
    }

    return { success: true }
  }

  deletePluginFile(
    fileName: string,
    options?: { broadcast?: boolean }
  ): { success: boolean; error?: string } {
    const configPath = this.options.getConfigPath()
    const safePath = resolveSafePath(configPath, fileName)
    if (!safePath.resolvedPath) {
      return { success: false, error: safePath.error ?? 'Invalid file path' }
    }
    const targetPath = safePath.resolvedPath

    if (fse.existsSync(targetPath)) {
      fse.removeSync(targetPath)
      if (options?.broadcast !== false) {
        this.broadcastStorageUpdate(fileName)
      }
      return { success: true }
    }

    return { success: false, error: 'File not found' }
  }

  listPluginFiles(): string[] {
    const configPath = this.options.getConfigPath()
    if (!fse.existsSync(configPath)) return []
    return fse.readdirSync(configPath).filter((file) => file.endsWith('.json'))
  }

  getStorageStats(): PluginStorageStats {
    const maxSize = PLUGIN_CONFIG_MAX_SIZE
    let totalSize = 0
    let fileCount = 0
    let dirCount = 0

    const calculateSize = (dirPath: string): void => {
      const items = fse.readdirSync(dirPath)
      for (const item of items) {
        const itemPath = path.join(dirPath, item)
        const stats = fse.statSync(itemPath)

        if (stats.isDirectory()) {
          dirCount++
          calculateSize(itemPath)
        } else {
          fileCount++
          totalSize += stats.size
        }
      }
    }

    for (const root of this.options.getStorageRoots()) {
      if (!fse.existsSync(root.path)) continue
      dirCount++
      calculateSize(root.path)
    }

    return {
      totalSize,
      fileCount,
      dirCount,
      maxSize,
      usagePercent: Math.min(100, (totalSize / maxSize) * 100)
    }
  }

  getStorageTree(): StorageTreeNode[] {
    const buildTree = (dirPath: string, relativePath: string = ''): StorageTreeNode[] => {
      const items = fse.readdirSync(dirPath)
      const result: StorageTreeNode[] = []

      for (const item of items) {
        const itemPath = path.join(dirPath, item)
        const itemRelativePath = relativePath ? path.join(relativePath, item) : item
        const stats = fse.statSync(itemPath)

        if (stats.isDirectory()) {
          const children = buildTree(itemPath, itemRelativePath)
          const dirSize = children.reduce((sum, child) => sum + child.size, 0)

          result.push({
            name: item,
            path: itemRelativePath,
            type: 'directory' as const,
            size: dirSize,
            modified: stats.mtimeMs,
            children
          })
        } else {
          result.push({
            name: item,
            path: itemRelativePath,
            type: 'file' as const,
            size: stats.size,
            modified: stats.mtimeMs
          })
        }
      }

      return result
    }

    return this.options
      .getStorageRoots()
      .filter((root) => fse.existsSync(root.path))
      .map((root) => {
        const children = buildTree(root.path, root.name)
        const stats = fse.statSync(root.path)
        return {
          name: root.name,
          path: root.name,
          type: 'directory' as const,
          size: children.reduce((sum, child) => sum + child.size, 0),
          modified: stats.mtimeMs,
          children
        }
      })
  }

  getFileDetails(fileName: string): PluginStorageFileDetails | null {
    const pluginName = this.options.getPluginName()
    const configPath = this.options.getConfigPath()
    const safePath = resolveSafePath(configPath, fileName)
    if (!safePath.resolvedPath) {
      this.options.log.warn(`[Plugin ${pluginName}] Invalid file path`, {
        meta: { fileName },
        error: safePath.error
      })
      return null
    }
    const filePath = safePath.resolvedPath

    if (!fse.existsSync(filePath)) {
      return null
    }

    const stats = fse.statSync(filePath)
    if (stats.isDirectory()) {
      return null
    }

    const ext = path.extname(fileName).toLowerCase()
    const fileType = getFileType(ext)

    const result: PluginStorageFileDetails = {
      name: path.basename(fileName),
      path: fileName,
      size: stats.size,
      created: stats.birthtimeMs,
      modified: stats.mtimeMs,
      type: fileType
    }

    const maxPreviewSize = getMaxPreviewSize(fileType)
    if (stats.size <= maxPreviewSize) {
      try {
        if (fileType === 'json' || fileType === 'text') {
          if (fileType === 'json') {
            const text = fse.readFileSync(filePath, 'utf-8')
            try {
              result.content = JSON.parse(text)
            } catch {
              result.content = text
            }
          } else {
            result.content = fse.readFileSync(filePath, 'utf-8')
          }
        } else if (fileType === 'image') {
          const buffer = fse.readFileSync(filePath)
          result.content = `data:image/${ext.slice(1)};base64,${buffer.toString('base64')}`
        }
      } catch (error) {
        this.options.log.error(`Failed to read file content: ${fileName}`, {
          error: toError(error)
        })
      }
    } else {
      result.truncated = true
    }

    return result
  }

  clearStorage(): { success: boolean; error?: string } {
    const pluginName = this.options.getPluginName()
    try {
      for (const root of this.options.getStorageRoots()) {
        if (fse.existsSync(root.path)) {
          fse.emptyDirSync(root.path)
        } else if (root.kind !== 'runtimeLogs') {
          fse.ensureDirSync(root.path)
        }
      }
      try {
        this.broadcastStorageUpdate()
      } catch (error) {
        this.options.log.warn(`[Plugin ${pluginName}] Failed to broadcast storage cleanup`, {
          error: toError(error)
        })
      }
      return { success: true }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      }
    }
  }

  getPluginConfig(): object {
    return this.getPluginFile('config.json')
  }

  savePluginConfig(content: object): { success: boolean; error?: string } {
    return this.savePluginFile('config.json', content)
  }

  broadcastStorageUpdate(fileName?: string): void {
    const pluginName = this.options.getPluginName()
    const transport = this.options.resolveTransport()
    transport.broadcast(PluginEvents.storage.update, {
      name: pluginName,
      fileName
    })

    touchEventBus.emit(
      TalexEvents.PLUGIN_STORAGE_UPDATED,
      new PluginStorageUpdatedEvent(pluginName, fileName)
    )
  }
}
