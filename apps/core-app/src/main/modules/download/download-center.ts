import type {
  DownloadConfig,
  DownloadHistory,
  DownloadProgress,
  DownloadRequest,
  DownloadTask,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey
} from '@talex-touch/utils'
import type { NotificationConfig } from './notification-service'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { defaultDownloadConfig, DownloadStatus } from '@talex-touch/utils'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import type { TuffEvent } from '@talex-touch/utils/transport'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { DownloadEvents } from '@talex-touch/utils/transport/events'
import { and, desc, eq, inArray, lt } from 'drizzle-orm'
import { app, shell } from 'electron'
import {
  evaluateDownloadTarget,
  isAllowedDownloadTempDir,
  isDangerousDownloadOpenFile,
  isSafeDownloadTaskId
} from '../../utils/download-target-policy'
import { isHttpUrl } from '../../utils/network-target-policy'
import { downloadChunks, downloadHistory, downloadTasks } from '../../db/schema'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { idleBudgetCoordinator, isStatePausedFor } from '../../service/idle-budget-coordinator'
import { enterPerfContext } from '../../utils/perf-context'
import { BaseModule } from '../abstract-base-module'
import { databaseModule } from '../database'
import { ChunkManager } from './chunk-manager'
import { ConcurrencyAdjuster } from './concurrency-adjuster'
import { DownloadWorker } from './download-worker'
import { ErrorLogger } from './error-logger'
import { DownloadErrorClass } from './error-types'
import { NetworkMonitor } from './network-monitor'
import { NotificationService } from './notification-service'
import { PriorityCalculator } from './priority-calculator'
import { RetryStrategy } from './retry-strategy'
import { TaskQueue } from './task-queue'
import { safeOpHandler, toErrorMessage } from '../../utils/safe-handler'
import { downloadCenterLog } from './logger'

/**
 * DownloadCenterModule - Unified download management system
 *
 * This module provides centralized download management for all download tasks
 * including application updates, plugin installations, and user downloads.
 *
 * Key Features:
 * - Priority-based task queue
 * - Chunk-based downloading with resume support
 * - Real-time progress tracking
 * - Automatic retry with exponential backoff
 * - Database persistence
 * - Network monitoring and adaptive concurrency
 * - Error logging and recovery
 * - Data migration from old systems
 *
 * @see API.md for complete API documentation
 * @see MIGRATION_GUIDE.md for migration details
 * @see PERFORMANCE_OPTIMIZATIONS.md for performance details
 */
export class DownloadCenterModule extends BaseModule {
  static key: symbol = Symbol.for('DownloadCenter')
  name: ModuleKey = DownloadCenterModule.key

  constructor() {
    super(DownloadCenterModule.key, {
      create: true,
      dirName: 'download-center'
    })
  }

  // Core components
  private taskQueue!: TaskQueue
  private downloadWorkers!: DownloadWorker[]
  private taskWorkerMap: Map<string, DownloadWorker> = new Map() // Track which worker is handling which task
  private chunkManager!: ChunkManager
  private networkMonitor!: NetworkMonitor
  private priorityCalculator!: PriorityCalculator
  private concurrencyAdjuster!: ConcurrencyAdjuster
  private notificationService!: NotificationService
  private errorLogger!: ErrorLogger
  private retryStrategy!: RetryStrategy

  // Configuration and state
  private config!: DownloadConfig // Download configuration
  private isRunning = false // Module running state
  private readonly pollingService = PollingService.getInstance()
  private readonly networkMonitorTaskId = 'download-center.network-monitor'
  private readonly progressUpdateTaskId = 'download-center.progress-update'
  private networkMonitorInFlight = false

  private transport: ReturnType<typeof getTuffTransportMain> | null = null
  private transportDisposers: Array<() => void> = []
  private startupBackgroundTimer: NodeJS.Timeout | null = null
  private cleanupStartupTimer: NodeJS.Timeout | null = null
  private schedulerTimer: NodeJS.Timeout | null = null
  private schedulerTickInFlight = false
  private idlePaused = false
  private idleBudgetUnsubscribe: (() => void) | null = null
  private errorLoggerInitInFlight: Promise<void> | null = null

  // Performance optimizations
  private taskCache: Map<string, DownloadTask> = new Map() // In-memory task cache
  private lastProgressBroadcast: Map<string, number> = new Map() // Progress throttling
  private progressThrottleMs = 1000 // Throttle to 1 update/second

  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    const moduleDir = ctx.file.dirPath
    if (!moduleDir) {
      throw new Error('DownloadCenterModule requires a module directory but none was provided')
    }

    const t0 = performance.now()

    // 初始化配置
    const candidateTempDir = path.join(moduleDir, 'temp')
    const safeTempDir = isAllowedDownloadTempDir(candidateTempDir)
      ? candidateTempDir
      : path.join(app.getPath('temp'), 'tuff-downloads')
    this.config = {
      ...defaultDownloadConfig,
      storage: {
        ...defaultDownloadConfig.storage,
        // Resolved here rather than in the shared default, which cannot reach Electron's paths.
        defaultDestination: app.getPath('downloads'),
        tempDir: safeTempDir
      }
    }

    // 初始化组件
    this.taskQueue = new TaskQueue()
    this.networkMonitor = new NetworkMonitor()
    this.chunkManager = new ChunkManager(this.config.chunk.size, this.config.storage.tempDir)
    this.priorityCalculator = new PriorityCalculator()
    this.concurrencyAdjuster = new ConcurrencyAdjuster(this.config, this.networkMonitor)
    this.notificationService = new NotificationService()
    this.errorLogger = new ErrorLogger(path.join(moduleDir, 'logs'))
    this.retryStrategy = new RetryStrategy(
      {
        maxRetries: this.config.network.maxRetries,
        initialDelay: this.config.network.retryDelay
      },
      this.errorLogger
    )

    const t1 = performance.now()

    // 错误日志初始化改为后台启动，避免阻塞模块加载关键路径
    this.startErrorLoggerInitialization()

    const t2 = performance.now()

    // Set up notification click handler
    this.notificationService.setNotificationClickCallback((taskId, action) => {
      this.handleNotificationClick(taskId, action)
    })

    // 初始化下载工作器
    this.downloadWorkers = []
    this.initializeWorkers()

    const channel = resolveMainRuntime(ctx, 'DownloadCenterModule.onInit').channel
    const keyManager =
      (channel as { keyManager?: unknown } | null | undefined)?.keyManager ?? channel
    this.transport = getTuffTransportMain(channel, keyManager)

    // 注册Transport通道
    this.registerTransportHandlers()

    this.scheduleStartupBackgroundTasks()

    const t3 = performance.now()

    // Don't await cleanupTempFiles during init — defer to avoid blocking
    // module loading pipeline. Temp cleanup is non-critical and can run later.
    this.cleanupStartupTimer = setTimeout(() => {
      this.cleanupStartupTimer = null
      if (!this.isRunning) return
      void this.cleanupTempFiles()
      void this.pruneExpiredHistory()
    }, 30_000)
    this.cleanupStartupTimer.unref?.()

    const t4 = performance.now()

    const totalMs = Math.round(t4 - t0)
    if (totalMs > 500) {
      downloadCenterLog.warn('Slow init', {
        meta: {
          totalMs,
          componentsMs: Math.round(t1 - t0),
          errorLoggerKickoffMs: Math.round(t2 - t1),
          setupMs: Math.round(t3 - t2),
          cleanupMs: Math.round(t4 - t3)
        }
      })
    }
    downloadCenterLog.info('Initialized')
  }

  async onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): Promise<void> {
    this.isRunning = false

    this.idleBudgetUnsubscribe?.()
    this.idleBudgetUnsubscribe = null
    this.idlePaused = false

    if (this.startupBackgroundTimer) {
      clearTimeout(this.startupBackgroundTimer)
      this.startupBackgroundTimer = null
    }
    if (this.cleanupStartupTimer) {
      clearTimeout(this.cleanupStartupTimer)
      this.cleanupStartupTimer = null
    }
    this.clearSchedulerTimer()

    this.pollingService.unregister(this.networkMonitorTaskId)
    this.pollingService.unregister(this.progressUpdateTaskId)

    for (const dispose of this.transportDisposers) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }
    this.transportDisposers = []
    this.transport = null

    downloadCenterLog.debug('Stopping workers', {
      meta: { workerCount: this.downloadWorkers.length }
    })

    if (this.errorLoggerInitInFlight) {
      await this.errorLoggerInitInFlight
    }

    // Destroy error logger
    await this.errorLogger.destroy()

    downloadCenterLog.info('Destroyed')
  }

  // 获取主数据库连接
  private getDb() {
    return databaseModule.getDb()
  }

  private startErrorLoggerInitialization(): void {
    if (this.errorLoggerInitInFlight) {
      return
    }

    const startedAt = performance.now()
    this.errorLoggerInitInFlight = this.errorLogger
      .initialize()
      .then(() => {
        const durationMs = Math.round(performance.now() - startedAt)
        if (durationMs > 300) {
          downloadCenterLog.warn('Error logger init slow', { meta: { durationMs } })
        }
      })
      .finally(() => {
        this.errorLoggerInitInFlight = null
      })
  }

  private scheduleStartupBackgroundTasks(): void {
    if (this.startupBackgroundTimer) {
      return
    }

    this.startupBackgroundTimer = setTimeout(() => {
      this.startupBackgroundTimer = null
      this.startNetworkMonitoring()
      this.startTaskScheduler()
    }, 0)
  }

  /**
   * Drops history and finished tasks older than `storage.historyRetention` days.
   *
   * `DatabaseService.cleanupExpiredData` implements the same sweep but was never called from
   * anywhere, and it opens its own libsql client while this module runs on the shared
   * `databaseModule` connection — so the retention setting had no effect at all. This runs on the
   * shared connection instead of adopting a second one.
   */
  private async pruneExpiredHistory(): Promise<void> {
    const days = this.config.storage.historyRetention
    if (!Number.isFinite(days) || days <= 0) {
      return
    }

    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000

    try {
      const db = this.getDb()
      await db.delete(downloadHistory).where(lt(downloadHistory.createdAt, cutoff))

      const staleTasks = await db
        .select({ id: downloadTasks.id })
        .from(downloadTasks)
        .where(
          and(
            eq(downloadTasks.status, DownloadStatus.COMPLETED),
            lt(downloadTasks.completedAt, cutoff)
          )
        )

      if (staleTasks.length === 0) {
        return
      }

      const ids = staleTasks.map((task) => task.id)
      // Chunks first: they reference the task, and an interrupted sweep should not strand them.
      await db.delete(downloadChunks).where(inArray(downloadChunks.taskId, ids))
      await db.delete(downloadTasks).where(inArray(downloadTasks.id, ids))

      downloadCenterLog.info('Pruned expired download history', {
        meta: { days, tasks: ids.length }
      })
    } catch (error) {
      downloadCenterLog.warn('Failed to prune expired download history', { error })
    }
  }

  // 添加下载任务
  async addTask(request: DownloadRequest): Promise<string> {
    if (!isHttpUrl(request.url)) {
      downloadCenterLog.warn('Rejected download task with unsupported URL protocol', {
        meta: { module: request.module }
      })
      throw new Error('Download URL must use http or https protocol')
    }

    if (request.id !== undefined && !isSafeDownloadTaskId(request.id)) {
      downloadCenterLog.warn('Rejected download task with unsafe task id', {
        meta: { module: request.module }
      })
      throw new Error('Download task id is invalid')
    }

    const taskId = request.id || randomUUID()
    const now = new Date()
    // Callers that do not care where the file lands get the configured download folder.
    const requestedDestination = request.destination || this.config.storage.defaultDestination
    const requestedFilename = request.filename || path.basename(request.url)

    // Both fields arrive over IPC, and transport.on registers on the plugin channel, so
    // without this a plugin could write an attacker's HTTP response into
    // ~/Library/LaunchAgents or the Windows Startup folder — arbitrary file write dressed up
    // as a download (#905). Checked together because a `../../..` filename defeats a fixed
    // destination just as effectively as a hostile destination does.
    const target = evaluateDownloadTarget(requestedDestination, requestedFilename)
    if (!target.allowed) {
      downloadCenterLog.warn('Rejected download task target', {
        meta: { reason: target.reason, module: request.module }
      })
      throw new Error(`Download target rejected: ${target.reason}`)
    }

    const destination = target.destination

    // 计算优先级
    const priority = this.priorityCalculator.calculatePriority(request)

    // 创建任务对象
    const task: DownloadTask = {
      id: taskId,
      url: request.url,
      destination,
      filename: target.filename,
      priority,
      module: request.module,
      status: DownloadStatus.PENDING,
      progress: {
        totalSize: undefined,
        downloadedSize: 0,
        speed: 0,
        percentage: 0
      },
      chunks: [],
      metadata: request.metadata || {},
      createdAt: now,
      updatedAt: now
    }

    // 保存到数据库
    await this.getDb()
      .insert(downloadTasks)
      .values({
        id: taskId,
        url: request.url,
        destination,
        filename: task.filename,
        priority,
        module: request.module,
        status: DownloadStatus.PENDING,
        metadata: JSON.stringify(request.metadata || {}),
        createdAt: now.getTime(),
        updatedAt: now.getTime()
      })

    // 添加到队列
    this.taskQueue.enqueue(task)

    // 添加到缓存
    this.taskCache.set(taskId, task)

    // 广播任务添加事件
    this.broadcastTaskAdded(task)
    this.syncIdleSchedulers(true)

    return taskId
  }

  // 暂停任务
  async pauseTask(taskId: string): Promise<void> {
    const task = this.taskQueue.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    if (task.status === DownloadStatus.DOWNLOADING) {
      const worker = this.taskWorkerMap.get(taskId)
      if (worker) {
        await worker.pauseTask(taskId)
      }
      this.taskWorkerMap.delete(taskId)
    }

    task.status = DownloadStatus.PAUSED
    task.updatedAt = new Date()
    await this.getDb()
      .update(downloadTasks)
      .set({
        status: DownloadStatus.PAUSED,
        updatedAt: Date.now()
      })
      .where(eq(downloadTasks.id, taskId))

    this.updateTaskCache(task) // Ensure cache is updated
    this.broadcastTaskUpdated(task)
    this.syncIdleSchedulers()
  }

  // 恢复任务
  async resumeTask(taskId: string): Promise<void> {
    const task = this.taskQueue.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    if (task.status === DownloadStatus.COMPLETED || task.status === DownloadStatus.CANCELLED) {
      throw new Error(`Task ${taskId} is not resumable`)
    }

    for (const worker of this.downloadWorkers) {
      await worker.resumeTask(taskId)
    }

    task.status = DownloadStatus.PENDING
    task.updatedAt = new Date()
    await this.getDb()
      .update(downloadTasks)
      .set({
        status: DownloadStatus.PENDING,
        updatedAt: Date.now()
      })
      .where(eq(downloadTasks.id, taskId))

    this.updateTaskCache(task) // Ensure cache is updated
    this.broadcastTaskUpdated(task)
    this.syncIdleSchedulers(true)
  }

  // 取消任务
  async cancelTask(taskId: string): Promise<void> {
    const task = this.taskQueue.getTask(taskId) || this.taskQueue.remove(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    // If task is actively downloading, cancel it in the worker
    const worker = this.taskWorkerMap.get(taskId)
    if (worker) {
      try {
        await worker.cancelTask(taskId)
      } catch (error) {
        downloadCenterLog.warn('Error cancelling task in worker', { error, meta: { taskId } })
      }
      this.taskWorkerMap.delete(taskId)
    }

    // Remove from queue if it's still there
    if (this.taskQueue.getTask(taskId)) {
      this.taskQueue.remove(taskId)
    }

    task.status = DownloadStatus.CANCELLED
    task.updatedAt = new Date()
    await this.updateTaskStatusInDb(taskId, DownloadStatus.CANCELLED)

    // 立即清理切片文件和任务临时目录
    try {
      await this.chunkManager.cleanupChunks(task.chunks)
      await this.chunkManager.cleanupTaskTempDir(task, this.config.storage.tempDir)
    } catch (cleanupError) {
      // Log cleanup errors but don't fail the cancellation
      downloadCenterLog.warn('Cleanup error during cancellation', {
        error: cleanupError,
        meta: { taskId }
      })
    }

    // Clear from cache
    this.clearTaskCache(taskId)

    this.broadcastTaskUpdated(task)
    this.syncIdleSchedulers()
  }

  // 重试任务
  async retryTask(taskId: string): Promise<void> {
    const task = this.taskQueue.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    // 只有失败的任务才能重试
    if (task.status !== DownloadStatus.FAILED) {
      throw new Error(`Task ${taskId} is not in failed state`)
    }

    // 重置任务状态
    task.status = DownloadStatus.PENDING
    task.error = undefined
    task.progress = {
      totalSize: task.progress.totalSize,
      downloadedSize: 0,
      speed: 0,
      percentage: 0
    }
    task.updatedAt = new Date()

    // 更新数据库
    await this.updateTaskStatusInDb(taskId, DownloadStatus.PENDING)
    await this.updateTaskErrorInDb(taskId, '')

    // 清理旧的切片和临时目录
    try {
      await this.chunkManager.cleanupChunks(task.chunks)
      await this.chunkManager.cleanupTaskTempDir(task, this.config.storage.tempDir)
    } catch (cleanupError) {
      // Log cleanup errors but don't fail the retry
      downloadCenterLog.warn('Cleanup error during retry', {
        error: cleanupError,
        meta: { taskId }
      })
    }
    task.chunks = []

    this.updateTaskCache(task) // Ensure cache is updated
    this.broadcastTaskUpdated(task)
    this.syncIdleSchedulers(true)
  }

  // 批量暂停所有任务
  async pauseAllTasks(): Promise<void> {
    const activeTasks = this.taskQueue.getActiveTasks()
    const pendingTasks = this.taskQueue.getPendingTasks()
    const allTasks = [...activeTasks, ...pendingTasks]

    for (const task of allTasks) {
      try {
        await this.pauseTask(task.id)
      } catch (error) {
        downloadCenterLog.error('Failed to pause task', { error, meta: { taskId: task.id } })
      }
    }
  }

  // 批量恢复所有任务
  async resumeAllTasks(): Promise<void> {
    const pausedTasks = this.getAllTasks().filter((task) => task.status === DownloadStatus.PAUSED)

    for (const task of pausedTasks) {
      try {
        await this.resumeTask(task.id)
      } catch (error) {
        downloadCenterLog.error('Failed to resume task', { error, meta: { taskId: task.id } })
      }
    }
  }

  // 批量取消所有任务
  async cancelAllTasks(): Promise<void> {
    const allTasks = this.getAllTasks().filter(
      (task) => task.status !== DownloadStatus.COMPLETED && task.status !== DownloadStatus.CANCELLED
    )

    for (const task of allTasks) {
      try {
        await this.cancelTask(task.id)
      } catch (error) {
        downloadCenterLog.error('Failed to cancel task', { error, meta: { taskId: task.id } })
      }
    }
  }

  // 获取按状态筛选的任务
  getTasksByStatus(status: DownloadStatus): DownloadTask[] {
    return this.getAllTasks().filter((task) => task.status === status)
  }

  // 更新任务优先级
  async updateTaskPriority(taskId: string, priority: number): Promise<void> {
    const task = this.taskQueue.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    // Update in queue (handles heap reordering)
    this.taskQueue.updatePriority(taskId, priority)
    task.updatedAt = new Date()

    await this.getDb()
      .update(downloadTasks)
      .set({
        priority,
        updatedAt: Date.now()
      })
      .where(eq(downloadTasks.id, taskId))

    this.broadcastTaskUpdated(task)
  }

  // 移除任务（不删除文件）
  async removeTask(taskId: string): Promise<void> {
    const task = this.taskQueue.remove(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    // 清理切片文件和临时目录
    await this.chunkManager.cleanupChunks(task.chunks)
    await this.chunkManager.cleanupTaskTempDir(task, this.config.storage.tempDir)

    // 从数据库删除
    await this.deleteTaskFromDb(taskId)

    // 清除缓存
    this.clearTaskCache(taskId)

    this.broadcastTaskUpdated({ ...task, status: DownloadStatus.CANCELLED })
  }

  // 获取下载历史
  async getTaskHistory(limit?: number): Promise<DownloadHistory[]> {
    const rows = await this.getDb()
      .select()
      .from(downloadHistory)
      .orderBy(desc(downloadHistory.createdAt))
      .limit(limit || 50)

    return rows.map((row) => ({
      id: row.id,
      taskId: row.taskId,
      url: row.url,
      filename: row.filename,
      module: row.module as DownloadTask['module'],
      status: row.status as DownloadTask['status'],
      totalSize: row.totalSize ?? undefined,
      downloadedSize: row.downloadedSize ?? 0,
      duration: row.duration ?? undefined,
      averageSpeed: row.averageSpeed ?? undefined,
      destination: '',
      createdAt: new Date(row.createdAt),
      completedAt: row.completedAt ? new Date(row.completedAt) : undefined
    }))
  }

  // 清除历史记录
  async clearHistory(): Promise<void> {
    await this.getDb().delete(downloadHistory)
  }

  // 清除单个历史记录
  async clearHistoryItem(historyId: string): Promise<void> {
    await this.getDb().delete(downloadHistory).where(eq(downloadHistory.id, historyId))
  }

  // 打开文件
  async openFile(taskId: string): Promise<void> {
    const task = this.taskQueue.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    if (task.status !== DownloadStatus.COMPLETED) {
      throw new Error(`Task ${taskId} is not completed`)
    }

    const target = evaluateDownloadTarget(task.destination, task.filename)
    if (!target.allowed) {
      throw new Error(`Download file path rejected: ${target.reason}`)
    }

    const filePath = path.join(target.destination, target.filename)
    const canonicalPath = await fs.realpath(filePath)
    const canonicalCheck = evaluateDownloadTarget(
      path.dirname(canonicalPath),
      path.basename(canonicalPath)
    )
    if (!canonicalCheck.allowed) {
      throw new Error(`Download file path rejected: ${canonicalCheck.reason}`)
    }

    const stats = await fs.stat(canonicalPath)
    if (!stats.isFile()) {
      throw new Error('Opening non-file download targets is blocked')
    }
    const ext = path.extname(canonicalPath)
    if (
      isDangerousDownloadOpenFile(canonicalPath) ||
      (process.platform !== 'win32' && !ext && (stats.mode & 0o111) !== 0)
    ) {
      throw new Error('Opening executable or script downloads is blocked')
    }

    await shell.openPath(canonicalPath)
  }

  // 在文件夹中显示文件
  async showInFolder(taskId: string): Promise<void> {
    const task = this.taskQueue.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    if (task.status !== DownloadStatus.COMPLETED) {
      throw new Error(`Task ${taskId} is not completed`)
    }

    const target = evaluateDownloadTarget(task.destination, task.filename)
    if (!target.allowed) {
      throw new Error(`Download file path rejected: ${target.reason}`)
    }

    const filePath = path.join(target.destination, target.filename)
    shell.showItemInFolder(filePath)
  }

  // 删除文件
  async deleteFile(taskId: string): Promise<void> {
    const task = this.taskQueue.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    if (task.status !== DownloadStatus.COMPLETED) {
      throw new Error(`Task ${taskId} is not completed`)
    }

    const target = evaluateDownloadTarget(task.destination, task.filename)
    if (!target.allowed) {
      throw new Error(`Download file path rejected: ${target.reason}`)
    }

    const filePath = path.join(target.destination, target.filename)
    await fs.unlink(filePath)

    await this.deleteTaskFromDb(taskId)
    this.taskQueue.remove(taskId)
    this.broadcastTaskUpdated(task)
  }

  // 清理临时文件
  async cleanupTempFiles(): Promise<void> {
    const dispose = enterPerfContext('DownloadCenter.cleanupTempFiles')
    const tempDir = this.config.storage.tempDir

    try {
      if (!isAllowedDownloadTempDir(tempDir)) {
        downloadCenterLog.warn('Refused temp cleanup on unapproved tempDir', {
          meta: { pathLength: String(tempDir ?? '').length }
        })
        return
      }
      await fs.mkdir(tempDir, { recursive: true })

      const allTasks = this.getAllTasks()
      const activeTaskIds = new Set(
        allTasks
          .filter(
            (task) =>
              task.status === DownloadStatus.DOWNLOADING ||
              task.status === DownloadStatus.PENDING ||
              task.status === DownloadStatus.PAUSED
          )
          .map((task) => task.id)
      )

      const entries = await fs.readdir(tempDir, { withFileTypes: true })
      let cleanedCount = 0
      let cleanedSize = 0

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        if (entry.isDirectory()) {
          if (!activeTaskIds.has(entry.name)) {
            const dirPath = path.join(tempDir, entry.name)

            try {
              const size = await this.getDirectorySize(dirPath)
              cleanedSize += size
            } catch (_error) {
              // Ignore size calculation errors
            }

            await fs.rm(dirPath, { recursive: true, force: true })
            cleanedCount++
            downloadCenterLog.debug('Cleaned up orphaned temp directory', {
              meta: { pathLength: dirPath.length }
            })
          }
        } else if (entry.isFile()) {
          const filePath = path.join(tempDir, entry.name)
          try {
            const stats = await fs.stat(filePath)
            cleanedSize += stats.size
            await fs.unlink(filePath)
            cleanedCount++
            downloadCenterLog.debug('Cleaned up orphaned temp file', {
              meta: { pathLength: filePath.length }
            })
          } catch (error) {
            downloadCenterLog.error('Failed to cleanup temp file', {
              error,
              meta: { pathLength: filePath.length }
            })
          }
        }

        // 每 10 个文件让出事件循环
        if ((i + 1) % 10 === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
      }

      if (cleanedCount > 0) {
        downloadCenterLog.info('Temp cleanup completed', {
          meta: { cleanedCount, cleanedSize }
        })
      }
    } catch (error) {
      downloadCenterLog.error('Failed to cleanup temp files', { error })
    } finally {
      dispose()
    }
  }

  // 计算目录大小
  private async getDirectorySize(dirPath: string): Promise<number> {
    let totalSize = 0

    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true })

      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name)

        if (entry.isDirectory()) {
          totalSize += await this.getDirectorySize(fullPath)
        } else if (entry.isFile()) {
          const stats = await fs.stat(fullPath)
          totalSize += stats.size
        }
      }
    } catch (_error) {
      // Ignore errors, return current size
    }

    return totalSize
  }

  // 获取配置
  getConfig(): DownloadConfig {
    return this.config
  }

  // 更新配置
  updateConfig(config: Partial<DownloadConfig>): void {
    const nextStorage = config.storage
      ? {
          ...this.config.storage,
          ...config.storage
        }
      : this.config.storage

    if (config.storage?.defaultDestination !== undefined) {
      const target = evaluateDownloadTarget(config.storage.defaultDestination, 'probe.tmp')
      if (!target.allowed) {
        throw new Error(`Download defaultDestination rejected: ${target.reason}`)
      }
      nextStorage.defaultDestination = target.destination
    }

    if (config.storage?.tempDir !== undefined) {
      const normalizedTempDir = path.resolve(config.storage.tempDir)
      const currentTempDir = path.resolve(this.config.storage.tempDir)
      if (normalizedTempDir !== currentTempDir && !isAllowedDownloadTempDir(normalizedTempDir)) {
        throw new Error(
          'Download tempDir must be a dedicated subdirectory inside an allowed temporary root'
        )
      }
      nextStorage.tempDir = normalizedTempDir
    }

    this.config = {
      ...this.config,
      ...config,
      storage: nextStorage
    }
    if (config.concurrency?.maxConcurrent) {
      this.concurrencyAdjuster.setMaxConcurrency(config.concurrency.maxConcurrent)
    }
    if (typeof config.concurrency?.autoAdjust === 'boolean') {
      this.concurrencyAdjuster.setAutoAdjust(config.concurrency.autoAdjust)
    }
    if (typeof config.concurrency?.networkAware === 'boolean') {
      this.concurrencyAdjuster.setNetworkAware(config.concurrency.networkAware)
    }
    // 如果临时目录配置改变，更新 ChunkManager
    if (config.storage?.tempDir) {
      this.chunkManager.setBaseTempDir(nextStorage.tempDir)
    }
    // Without this the switch would only take effect after a restart, which is how the three
    // concurrency booleans used to behave before their controls were removed.
    if (typeof config.notifyOnComplete === 'boolean') {
      this.notificationService.updateConfig({ downloadComplete: config.notifyOnComplete })
    }
  }

  // 获取临时文件统计信息
  async getTempFileStats(): Promise<{
    totalSize: number
    fileCount: number
    directoryCount: number
    orphanedCount: number
  }> {
    const fs = await import('node:fs/promises')
    const tempDir = this.config.storage.tempDir

    let totalSize = 0
    let fileCount = 0
    let directoryCount = 0
    let orphanedCount = 0

    try {
      // 确保临时目录存在
      await fs.mkdir(tempDir, { recursive: true })

      // 获取所有活跃任务ID
      const allTasks = this.getAllTasks()
      const activeTaskIds = new Set(
        allTasks
          .filter(
            (task) =>
              task.status === DownloadStatus.DOWNLOADING ||
              task.status === DownloadStatus.PENDING ||
              task.status === DownloadStatus.PAUSED
          )
          .map((task) => task.id)
      )

      // 读取临时目录
      const entries = await fs.readdir(tempDir, { withFileTypes: true })

      for (const entry of entries) {
        const fullPath = path.join(tempDir, entry.name)

        if (entry.isDirectory()) {
          directoryCount++
          if (!activeTaskIds.has(entry.name)) {
            orphanedCount++
          }
          const size = await this.getDirectorySize(fullPath)
          totalSize += size
        } else if (entry.isFile()) {
          fileCount++
          orphanedCount++ // 顶层文件都是孤立的
          const stats = await fs.stat(fullPath)
          totalSize += stats.size
        }
      }
    } catch (error) {
      downloadCenterLog.error('Failed to get temp file stats', { error })
    }

    return {
      totalSize,
      fileCount,
      directoryCount,
      orphanedCount
    }
  }

  // 更新通知配置
  updateNotificationConfig(config: Partial<NotificationConfig>): void {
    this.notificationService.updateConfig(config)
  }

  // 获取通知配置
  getNotificationConfig(): NotificationConfig {
    return this.notificationService.getConfig()
  }

  // 获取通知服务实例（供UpdateSystem使用）
  getNotificationService(): NotificationService {
    return this.notificationService
  }

  // 获取任务状态
  getTaskStatus(taskId: string): DownloadTask | null {
    // Try cache first
    if (this.taskCache.has(taskId)) {
      return this.taskCache.get(taskId)!
    }
    const task = this.taskQueue.getTask(taskId)
    if (task) {
      this.taskCache.set(taskId, task)
    }
    return task
  }

  // 获取所有任务
  getAllTasks(): DownloadTask[] {
    return this.taskQueue.getAllTasks()
  }

  // 清除任务缓存
  private clearTaskCache(taskId: string): void {
    this.taskCache.delete(taskId)
    this.lastProgressBroadcast.delete(taskId)
  }

  // 更新任务缓存
  private updateTaskCache(task: DownloadTask): void {
    this.taskCache.set(task.id, task)
  }

  // 更新任务状态到数据库
  private async updateTaskStatusInDb(taskId: string, status: DownloadStatus): Promise<void> {
    await this.getDb()
      .update(downloadTasks)
      .set({
        status,
        updatedAt: Date.now(),
        completedAt: status === DownloadStatus.COMPLETED ? Date.now() : undefined
      })
      .where(eq(downloadTasks.id, taskId))
  }

  // 更新任务错误信息到数据库
  private async updateTaskErrorInDb(taskId: string, error: string): Promise<void> {
    await this.getDb()
      .update(downloadTasks)
      .set({
        error,
        updatedAt: Date.now()
      })
      .where(eq(downloadTasks.id, taskId))
  }

  // 更新下载进度到数据库
  private async updateProgressInDb(
    taskId: string,
    downloadedSize: number,
    totalSize?: number
  ): Promise<void> {
    await this.getDb()
      .update(downloadTasks)
      .set({
        downloadedSize,
        totalSize,
        updatedAt: Date.now()
      })
      .where(eq(downloadTasks.id, taskId))
  }

  // 删除任务及其相关数据
  private async deleteTaskFromDb(taskId: string): Promise<void> {
    await this.getDb().delete(downloadChunks).where(eq(downloadChunks.taskId, taskId))
    await this.getDb().delete(downloadTasks).where(eq(downloadTasks.id, taskId))
  }

  // 保存任务到历史记录
  private async saveToHistoryDb(task: DownloadTask): Promise<void> {
    const now = Date.now()
    const createdAtMs = task.createdAt instanceof Date ? task.createdAt.getTime() : now
    const completedAtMs = now
    const duration = Math.round((completedAtMs - createdAtMs) / 1000)
    const avgSpeed =
      task.progress.downloadedSize && duration > 0
        ? Math.round(task.progress.downloadedSize / duration)
        : undefined

    await this.getDb()
      .insert(downloadHistory)
      .values({
        id: `${task.id}_history_${now}`,
        taskId: task.id,
        url: task.url,
        filename: task.filename,
        module: task.module,
        status: task.status,
        totalSize: task.progress.totalSize,
        downloadedSize: task.progress.downloadedSize,
        duration,
        averageSpeed: avgSpeed,
        createdAt: createdAtMs,
        completedAt: completedAtMs
      })
  }

  private shouldSuppressHistory(task: DownloadTask): boolean {
    return Boolean(task.metadata?.hidden)
  }

  // 初始化下载工作器
  private initializeWorkers(): void {
    const workerCount = this.config.concurrency.maxConcurrent

    for (let i = 0; i < workerCount; i++) {
      const worker = new DownloadWorker(
        workerCount,
        this.networkMonitor,
        this.chunkManager,
        this.config
      )
      this.downloadWorkers.push(worker)
    }
  }

  private registerTransportHandlers(): void {
    if (!this.transport) {
      return
    }

    const tx = this.transport

    const registerSafeHandler = <
      TReq,
      TExtra extends Record<string, unknown> = Record<string, never>
    >(
      event: TuffEvent<TReq, unknown>,
      handler: (payload: TReq) => Promise<void | TExtra> | void | TExtra
    ) => {
      return tx.on(
        event,
        safeOpHandler<TReq, TExtra>(
          async (payload) => {
            return await handler(payload)
          },
          {
            onError: (error) => {
              downloadCenterLog.warn('Handler failed', {
                error,
                meta: { eventName: event.toEventName(), message: toErrorMessage(error) }
              })
            }
          }
        )
      )
    }

    this.transportDisposers.push(
      registerSafeHandler(DownloadEvents.task.add, async (request) => {
        const taskId = await this.addTask(request)
        return { taskId }
      }),
      registerSafeHandler(DownloadEvents.task.pause, async (payload) => {
        await this.pauseTask(payload.taskId)
      }),
      registerSafeHandler(DownloadEvents.task.resume, async (payload) => {
        await this.resumeTask(payload.taskId)
      }),
      registerSafeHandler(DownloadEvents.task.cancel, async (payload) => {
        await this.cancelTask(payload.taskId)
      }),
      registerSafeHandler(DownloadEvents.list.getAll, async () => {
        return { tasks: this.getAllTasks() }
      }),
      registerSafeHandler(DownloadEvents.task.getStatus, async (payload) => {
        return { task: this.getTaskStatus(payload.taskId) }
      }),
      registerSafeHandler(DownloadEvents.config.update, async (payload) => {
        const nextConfig = payload?.config
        if (
          nextConfig?.storage?.tempDir !== undefined &&
          path.resolve(String(nextConfig.storage.tempDir)) !==
            path.resolve(this.config.storage.tempDir)
        ) {
          throw new Error('Modifying download tempDir over IPC is not allowed')
        }
        this.updateConfig(nextConfig)
      }),
      registerSafeHandler(DownloadEvents.task.retry, async (payload) => {
        await this.retryTask(payload.taskId)
      }),
      registerSafeHandler(DownloadEvents.task.pauseAll, async () => {
        await this.pauseAllTasks()
      }),
      registerSafeHandler(DownloadEvents.task.resumeAll, async () => {
        await this.resumeAllTasks()
      }),
      registerSafeHandler(DownloadEvents.task.cancelAll, async () => {
        await this.cancelAllTasks()
      }),
      registerSafeHandler(DownloadEvents.list.getByStatus, async (payload) => {
        return { tasks: this.getTasksByStatus(payload.status) }
      }),
      registerSafeHandler(DownloadEvents.task.updatePriority, async (payload) => {
        await this.updateTaskPriority(payload.taskId, payload.priority)
      }),
      registerSafeHandler(DownloadEvents.task.remove, async (payload) => {
        await this.removeTask(payload.taskId)
      }),
      registerSafeHandler(DownloadEvents.history.get, async (payload) => {
        return { history: await this.getTaskHistory(payload?.limit) }
      }),
      registerSafeHandler(DownloadEvents.history.clear, async () => {
        await this.clearHistory()
      }),
      registerSafeHandler(DownloadEvents.history.clearItem, async (payload) => {
        await this.clearHistoryItem(payload.historyId)
      }),
      registerSafeHandler(DownloadEvents.file.open, async (payload) => {
        await this.openFile(payload.taskId)
      }),
      registerSafeHandler(DownloadEvents.file.showInFolder, async (payload) => {
        await this.showInFolder(payload.taskId)
      }),
      registerSafeHandler(DownloadEvents.file.delete, async (payload) => {
        await this.deleteFile(payload.taskId)
      }),
      registerSafeHandler(DownloadEvents.maintenance.cleanupTemp, async () => {
        await this.cleanupTempFiles()
      }),
      registerSafeHandler(DownloadEvents.config.get, async () => {
        return { config: this.getConfig() }
      }),
      registerSafeHandler(DownloadEvents.config.updateNotification, async (payload) => {
        this.updateNotificationConfig(payload.config as Partial<NotificationConfig>)
      }),
      registerSafeHandler(DownloadEvents.config.getNotification, async () => {
        return { config: this.getNotificationConfig() }
      }),
      registerSafeHandler(DownloadEvents.logs.get, async (payload) => {
        return { logs: await this.errorLogger.readLogs(payload?.limit) }
      }),
      registerSafeHandler(DownloadEvents.logs.getErrorStats, async () => {
        return { stats: await this.errorLogger.getErrorStats() }
      }),
      registerSafeHandler(DownloadEvents.logs.clear, async () => {
        await this.errorLogger.clearLogs()
      }),
      registerSafeHandler(DownloadEvents.temp.getStats, async () => {
        return { stats: await this.getTempFileStats() }
      }),
      registerSafeHandler(DownloadEvents.stats.get, async () => {
        const tasks = this.getAllTasks()
        const active = tasks.filter((t) => t.status === DownloadStatus.DOWNLOADING)
        return {
          stats: {
            totalTasks: tasks.length,
            completedTasks: tasks.filter((t) => t.status === DownloadStatus.COMPLETED).length,
            failedTasks: tasks.filter((t) => t.status === DownloadStatus.FAILED).length,
            totalDownloaded: tasks.reduce((sum, t) => sum + (t.progress?.downloadedSize ?? 0), 0),
            averageSpeed: active.length
              ? active.reduce((sum, t) => sum + (t.progress?.speed ?? 0), 0) / active.length
              : 0
          }
        }
      }),
      registerSafeHandler(DownloadEvents.migration.checkNeeded, async () => {
        return { needed: false }
      }),
      registerSafeHandler(DownloadEvents.migration.start, async () => {
        return { result: { migrated: true } }
      }),
      registerSafeHandler(DownloadEvents.migration.retry, async () => {
        return { result: { migrated: true } }
      }),
      registerSafeHandler(DownloadEvents.migration.status, async () => {
        return { currentVersion: 1, appliedMigrations: [] }
      })
    )
  }

  private hasWorkInFlight(): boolean {
    return (
      this.taskWorkerMap.size > 0 ||
      this.taskQueue.getActiveTasks().length > 0 ||
      this.taskQueue.getPendingTasks().length > 0
    )
  }

  private shouldRunIdlePollers(): boolean {
    return this.isRunning && (!this.idlePaused || this.hasWorkInFlight())
  }

  private clearSchedulerTimer(): void {
    if (!this.schedulerTimer) return
    clearTimeout(this.schedulerTimer)
    this.schedulerTimer = null
  }

  private ensureNetworkMonitorPolling(): void {
    if (this.pollingService.isRegistered(this.networkMonitorTaskId)) {
      return
    }
    const getMonitorOptions = () => {
      const hasActiveTasks = this.taskQueue.getActiveTasks().length > 0
      return {
        cacheTtlMs: hasActiveTasks ? 5000 : 120000,
        mode: hasActiveTasks ? 'full' : 'light'
      } as const
    }

    const applyDiagnosticsMeta = () => {
      const diagnostics = this.networkMonitor.getLastDiagnostics()
      if (!diagnostics) return
      this.pollingService.setTaskMeta(this.networkMonitorTaskId, {
        cacheHit: diagnostics.cacheHit,
        mode: diagnostics.mode,
        phaseDurations: diagnostics.phaseDurations
      })
    }

    this.pollingService.register(
      this.networkMonitorTaskId,
      async () => {
        if (this.networkMonitorInFlight) {
          this.pollingService.setTaskMeta(this.networkMonitorTaskId, {
            skipped: 'in-flight',
            cacheHit: true,
            mode: 'light'
          })
          return
        }

        this.networkMonitorInFlight = true
        try {
          const status = await this.networkMonitor.monitorNetwork(getMonitorOptions())
          this.priorityCalculator.setNetworkStatus(status)
          applyDiagnosticsMeta()
        } finally {
          this.networkMonitorInFlight = false
        }

        // 根据网络状况调整并发数
        if (this.config.concurrency.autoAdjust) {
          const previous = this.concurrencyAdjuster.getCurrentConcurrency()
          const next = this.concurrencyAdjuster.adjustConcurrency()
          if (next > previous && this.taskQueue.getPendingTasks().length > 0) {
            this.scheduleNextTaskTick(0)
          }
        }
      },
      { interval: 30, unit: 'seconds', initialDelayMs: 1000 + Math.floor(Math.random() * 5000) }
    )
    this.pollingService.start()
  }

  private ensureProgressUpdatePolling(): void {
    if (this.pollingService.isRegistered(this.progressUpdateTaskId)) {
      return
    }
    this.pollingService.register(this.progressUpdateTaskId, () => this.updateProgress(), {
      interval: 1,
      unit: 'seconds'
    })
    this.pollingService.start()
  }

  private scheduleNextTaskTick(delayMs: number): void {
    if (!this.shouldRunIdlePollers()) {
      this.clearSchedulerTimer()
      return
    }
    if (this.schedulerTimer) {
      if (delayMs > 0) return
      clearTimeout(this.schedulerTimer)
      this.schedulerTimer = null
    }
    this.schedulerTimer = setTimeout(
      () => {
        this.schedulerTimer = null
        void this.runSchedulerTick()
      },
      Math.max(0, delayMs)
    )
    this.schedulerTimer.unref?.()
  }

  private syncIdleSchedulers(immediate = false): void {
    if (!this.isRunning) {
      this.clearSchedulerTimer()
      this.pollingService.unregister(this.progressUpdateTaskId)
      this.pollingService.unregister(this.networkMonitorTaskId)
      return
    }

    if (!this.shouldRunIdlePollers()) {
      this.clearSchedulerTimer()
      this.pollingService.unregister(this.progressUpdateTaskId)
      this.pollingService.unregister(this.networkMonitorTaskId)
      return
    }

    this.ensureNetworkMonitorPolling()
    this.ensureProgressUpdatePolling()
    if (!this.schedulerTickInFlight) {
      this.scheduleNextTaskTick(immediate ? 0 : 1000)
    }
  }

  // 启动网络监控
  private startNetworkMonitoring(): void {
    const applyDiagnosticsMeta = () => {
      const diagnostics = this.networkMonitor.getLastDiagnostics()
      if (!diagnostics) return
      this.pollingService.setTaskMeta(this.networkMonitorTaskId, {
        cacheHit: diagnostics.cacheHit,
        mode: diagnostics.mode,
        phaseDurations: diagnostics.phaseDurations
      })
    }

    // 初始网络状态检查只使用 light mode，避免首屏阶段触发外部测速请求。
    void this.networkMonitor
      .monitorNetwork({ cacheTtlMs: 120000, mode: 'light' })
      .then((status) => {
        this.priorityCalculator.setNetworkStatus(status)
        applyDiagnosticsMeta()
      })

    if (!this.idlePaused || this.hasWorkInFlight()) {
      this.ensureNetworkMonitorPolling()
    }
  }

  // 启动任务调度器
  private startTaskScheduler(): void {
    this.isRunning = true
    this.idlePaused = idleBudgetCoordinator.isPausedFor('background-hidden')

    if (!this.idleBudgetUnsubscribe) {
      this.idleBudgetUnsubscribe = idleBudgetCoordinator.subscribe((snapshot) => {
        this.idlePaused = isStatePausedFor(snapshot.state, 'background-hidden')
        this.syncIdleSchedulers(false)
      })
    }

    this.syncIdleSchedulers(true)
  }

  // 任务调度循环（可取消定时器，空闲且无活动任务时降至 0 Hz）
  private async runSchedulerTick(): Promise<void> {
    if (!this.isRunning || this.schedulerTickInFlight) {
      return
    }
    this.schedulerTickInFlight = true
    let nextDelayMs = 1000
    try {
      // 获取等待中的任务
      const pendingTasks = this.taskQueue.getPendingTasks()

      // 分配任务给可用的工作器
      for (const task of pendingTasks) {
        if (this.taskWorkerMap.has(task.id)) {
          continue
        }

        const availableWorker = this.findAvailableWorker()
        if (availableWorker) {
          // 启动下载任务
          void this.startDownloadTask(task, availableWorker)
        }
      }
    } catch (error) {
      downloadCenterLog.error('Task scheduler error', { error })
      nextDelayMs = 5000
    } finally {
      this.schedulerTickInFlight = false
      if (this.shouldRunIdlePollers()) {
        this.scheduleNextTaskTick(nextDelayMs)
      } else {
        this.syncIdleSchedulers(false)
      }
    }
  }

  private getEffectiveMaxConcurrency(): number {
    const configuredMax = this.config.concurrency.maxConcurrent
    if (!this.config.concurrency.autoAdjust) {
      return configuredMax
    }
    return Math.max(1, Math.min(configuredMax, this.concurrencyAdjuster.getCurrentConcurrency()))
  }

  // 查找可用的工作器
  private findAvailableWorker(): DownloadWorker | null {
    if (this.taskWorkerMap.size >= this.getEffectiveMaxConcurrency()) {
      return null
    }
    return this.downloadWorkers.find((worker) => worker.canAcceptTask()) || null
  }

  // 启动下载任务
  private async startDownloadTask(task: DownloadTask, worker: DownloadWorker): Promise<void> {
    // Track which worker is handling this task
    this.taskWorkerMap.set(task.id, worker)

    try {
      task.status = DownloadStatus.DOWNLOADING
      task.updatedAt = new Date()
      await this.updateTaskStatusInDb(task.id, DownloadStatus.DOWNLOADING)
      this.updateTaskCache(task) // Ensure cache is updated
      this.broadcastTaskUpdated(task) // Broadcast status change

      // 使用重试策略启动下载
      const result = await this.retryStrategy.executeWithRetry(
        () =>
          worker.startTask(task, (taskId, progress) => {
            this.handleTaskProgress(taskId, progress)
          }),
        {
          taskId: task.id,
          url: task.url,
          filename: task.filename,
          module: task.module
        },
        (attempt, error, delay) => {
          // 广播重试事件
          this.transport?.broadcast(DownloadEvents.push.taskRetrying, {
            taskId: task.id,
            attempt,
            error: error.userMessage,
            delay
          })
        }
      )

      if (result.success) {
        // 下载完成
        task.status = DownloadStatus.COMPLETED
        task.updatedAt = new Date()
        task.completedAt = new Date()
        await this.updateTaskStatusInDb(task.id, DownloadStatus.COMPLETED)
        this.updateTaskCache(task) // Ensure cache is updated

        if (!this.shouldSuppressHistory(task)) {
          await this.saveToHistoryDb(task)
        }

        this.broadcastTaskCompleted(task)
      } else {
        throw result.error || new Error('Download failed')
      }
    } catch (error) {
      // Check if error is due to cancellation
      const isCancelled = error instanceof Error && error.message.includes('cancelled')

      if (!isCancelled) {
        // 转换为 DownloadErrorClass
        const normalizedError = error instanceof Error ? error : new Error(String(error))
        const downloadError =
          error instanceof DownloadErrorClass
            ? error
            : DownloadErrorClass.fromError(normalizedError, {
                taskId: task.id,
                url: task.url,
                filename: task.filename,
                module: task.module,
                timestamp: Date.now()
              })

        // 记录单次终止错误；重试尝试由 RetryStrategy 记录。
        downloadCenterLog.error('Download task failed', {
          error: downloadError,
          meta: { taskId: task.id, errorType: downloadError.type }
        })
        await this.errorLogger.logError(downloadError.toErrorObject())

        // 更新任务状态
        task.status = DownloadStatus.FAILED
        task.error = downloadError.userMessage
        task.updatedAt = new Date()
        await this.updateTaskStatusInDb(task.id, DownloadStatus.FAILED)
        await this.updateTaskErrorInDb(task.id, downloadError.userMessage)
        this.updateTaskCache(task) // Ensure cache is updated

        this.broadcastTaskFailed(task)
      }
    } finally {
      // Remove from worker map when task completes or fails
      this.taskWorkerMap.delete(task.id)
      this.syncIdleSchedulers(false)
    }
  }

  private handleTaskProgress(taskId: string, progress: DownloadProgress): void {
    const task = this.taskQueue.getTask(taskId)
    if (!task) return

    task.progress = {
      totalSize: progress.totalSize,
      downloadedSize: progress.downloadedSize,
      speed: progress.speed || 0,
      remainingTime: progress.remainingTime,
      percentage: progress.percentage
    }

    task.updatedAt = new Date()

    // Update cache
    this.updateTaskCache(task)

    this.updateProgressInDb(taskId, progress.downloadedSize, progress.totalSize)

    // Throttle progress broadcasts
    this.broadcastTaskProgressThrottled(task)
  }

  private broadcastTaskProgressThrottled(task: DownloadTask): void {
    const now = Date.now()
    const lastBroadcast = this.lastProgressBroadcast.get(task.id) || 0

    // Only broadcast if enough time has passed since last broadcast
    if (now - lastBroadcast >= this.progressThrottleMs) {
      this.lastProgressBroadcast.set(task.id, now)
      this.broadcastTaskProgress(task)
    }
  }

  private updateProgress(): void {
    const activeTasks = this.taskQueue.getActiveTasks()

    for (const task of activeTasks) {
      // 这里可以实现更复杂的进度计算逻辑
      this.broadcastTaskProgress(task)
    }
  }

  private broadcastTaskAdded(task: DownloadTask): void {
    this.transport?.broadcast(DownloadEvents.push.taskAdded, task)
  }

  private broadcastTaskProgress(task: DownloadTask): void {
    this.transport?.broadcast(DownloadEvents.push.taskProgress, task)
  }

  private broadcastTaskCompleted(task: DownloadTask): void {
    this.transport?.broadcast(DownloadEvents.push.taskCompleted, task)

    // Show notification for completed download
    this.notificationService.showDownloadCompleteNotification(task)
  }

  private broadcastTaskFailed(task: DownloadTask): void {
    this.transport?.broadcast(DownloadEvents.push.taskFailed, task)

    // Show notification for failed download
    this.notificationService.showDownloadFailedNotification(task)
  }

  private broadcastTaskUpdated(task: DownloadTask): void {
    this.transport?.broadcast(DownloadEvents.push.taskUpdated, task)
  }

  /**
   * Handle notification click events
   */
  private handleNotificationClick(taskId: string, action: string): void {
    downloadCenterLog.debug('Notification clicked', { meta: { taskId, action } })

    // Broadcast notification click event to renderer
    this.transport?.broadcast(DownloadEvents.push.notificationClicked, {
      taskId,
      action
    })
  }

  /**
   * Health check for the download module
   * Returns diagnostic information about the module's state
   */
  getHealthStatus(): {
    healthy: boolean
    status: string
    details: {
      isRunning: boolean
      workerCount: number
      activeTasks: number
      pendingTasks: number
      failedTasks: number
      completedTasks: number
      networkStatus: string
      cacheSize: number
      workerMapSize: number
      issues: string[]
    }
  } {
    const issues: string[] = []
    const activeTasks = this.taskQueue.getActiveTasks()
    const pendingTasks = this.taskQueue.getPendingTasks()
    const allTasks = this.taskQueue.getAllTasks()
    const failedTasks = allTasks.filter((t) => t.status === DownloadStatus.FAILED)
    const completedTasks = allTasks.filter((t) => t.status === DownloadStatus.COMPLETED)

    // Check for issues
    if (!this.isRunning) {
      issues.push('Module is not running')
    }

    if (this.downloadWorkers.length === 0) {
      issues.push('No download workers initialized')
    }

    if (this.taskWorkerMap.size > this.config.concurrency.maxConcurrent) {
      issues.push('Task-worker mapping size exceeds expected limit')
    }

    const networkStatus = this.networkMonitor.getNetworkQuality()
    if (networkStatus === 'poor') {
      issues.push('Network quality is poor')
    }

    // Check for stuck tasks (downloading for more than 1 hour)
    const now = Date.now()
    const stuckTasks = activeTasks.filter((task) => {
      const startTime = task.updatedAt instanceof Date ? task.updatedAt.getTime() : task.updatedAt
      return now - startTime > 60 * 60 * 1000 // 1 hour
    })
    if (stuckTasks.length > 0) {
      issues.push(`${stuckTasks.length} task(s) appear to be stuck`)
    }

    const healthy = issues.length === 0

    return {
      healthy,
      status: healthy ? 'healthy' : 'degraded',
      details: {
        isRunning: this.isRunning,
        workerCount: this.downloadWorkers.length,
        activeTasks: activeTasks.length,
        pendingTasks: pendingTasks.length,
        failedTasks: failedTasks.length,
        completedTasks: completedTasks.length,
        networkStatus,
        cacheSize: this.taskCache.size,
        workerMapSize: this.taskWorkerMap.size,
        issues
      }
    }
  }

  /**
   * Diagnostic method to help troubleshoot download issues
   */
  async diagnose(): Promise<{
    health: ReturnType<DownloadCenterModule['getHealthStatus']>
    taskDetails: Array<{
      id: string
      status: string
      url: string
      filename: string
      progress: number
      error?: string
      worker?: string
      createdAt: number
      updatedAt: number
    }>
    workerStats: Array<{
      index: number
      activeTasks: number
      canAcceptTask: boolean
      stats: ReturnType<DownloadWorker['getDownloadStats']>
    }>
    networkDiagnostics: {
      quality: string
      status: ReturnType<NetworkMonitor['getCurrentStatus']>
    }
    recentErrors: Array<{
      timestamp: number
      message: string
      taskId?: string
    }>
  }> {
    const health = this.getHealthStatus()
    const allTasks = this.taskQueue.getAllTasks()

    const taskDetails = allTasks.map((task) => ({
      id: task.id,
      status: task.status,
      url: task.url,
      filename: task.filename,
      progress: task.progress.percentage || 0,
      error: task.error,
      worker: this.taskWorkerMap.has(task.id) ? 'assigned' : 'none',
      createdAt: task.createdAt instanceof Date ? task.createdAt.getTime() : task.createdAt,
      updatedAt: task.updatedAt instanceof Date ? task.updatedAt.getTime() : task.updatedAt
    }))

    const workerStats = this.downloadWorkers.map((worker, index) => ({
      index,
      activeTasks: worker.getActiveTasks().length,
      canAcceptTask: worker.canAcceptTask(),
      stats: worker.getDownloadStats()
    }))

    const networkDiagnostics = {
      quality: this.networkMonitor.getNetworkQuality(),
      status: this.networkMonitor.getCurrentStatus()
    }

    // Get recent errors from error logger
    const recentErrors: Array<{ timestamp: number; message: string; taskId?: string }> = []
    try {
      const errorLogs = await this.errorLogger.readLogs(10)
      const now = Date.now()
      recentErrors.push(
        ...errorLogs
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
          .map((line) => {
            const match = line.match(
              /^\[(?<timestamp>[^\]]+)\]\s+\[(?<level>[^\]]+)\]\s*(?<message>.*)$/
            )
            if (!match?.groups) {
              return { timestamp: now, message: line }
            }

            const parsedTime = Date.parse(match.groups.timestamp)
            return {
              timestamp: Number.isNaN(parsedTime) ? now : parsedTime,
              message: match.groups.message || line
            }
          })
      )
    } catch (error) {
      downloadCenterLog.warn('Failed to get recent errors', { error })
    }

    return {
      health,
      taskDetails,
      workerStats,
      networkDiagnostics,
      recentErrors
    }
  }
}

export const downloadCenterModule = new DownloadCenterModule()
