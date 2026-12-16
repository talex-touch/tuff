import type {
  FileParser,
  FileParserContext,
  FileParserProgress,
  FileParserResult,
} from '../types'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const PDF_EXTENSIONS = ['.pdf']
const PDF_TIMEOUT_MS = 30_000
const PDF_MAX_BYTES = 50 * 1024 * 1024
const PDF_MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const PDF_MAX_CHUNKS = 4096
const PDF_MAX_PAGES = 2000
const PDF_WORKER_POOL_SIZE = 2
const PDF_WORKER_IDLE_MS = 60_000

// Persistent PDF worker script: imports `pdfjs-dist` once per worker and handles sequential
// parse requests over `parentPort`. Timeout/abort terminates only the stuck worker slot and
// replaces it on demand, eliminating per-PDF V8 isolate & pdfjs-dist cold-load overhead.
const PDF_WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs/promises');
const path = require('node:path');

function fail(reason, code) {
  throw Object.assign(new Error(reason), { code });
}
const OUTPUT_LIMIT = Symbol('output-limit');

let getDocumentPromise = null;
function loadGetDocument() {
  if (!getDocumentPromise) {
    getDocumentPromise = import(workerData.moduleUrl).then((mod) => mod.getDocument);
  }
  return getDocumentPromise;
}

class NoRenderingCanvasFactory {
  create() { fail('pdf-rendering-disabled', 'PDF_RENDERING_DISABLED'); }
}

async function handleRequest(req) {
  let handle;
  let loadingTask;
  let totalBytes = 0;
  let processedBytes = 0;
  try {
    handle = await fs.open(req.filePath, 'r');
    const stat = await handle.stat();
    totalBytes = stat.size;
    if (!stat.isFile()) fail('not-a-regular-file', 'FILE_NOT_REGULAR');
    if (totalBytes > req.maxBytes) fail('file-too-large', 'FILE_TOO_LARGE');
    const data = new Uint8Array(totalBytes + 1);
    while (processedBytes < data.length) {
      const { bytesRead } = await handle.read(
        data, processedBytes, Math.min(65536, data.length - processedBytes), null,
      );
      if (!bytesRead) break;
      processedBytes += bytesRead;
      if (processedBytes > totalBytes) fail('file-changed-during-read', 'FILE_CHANGED');
    }
    const finalStat = await handle.stat();
    if (processedBytes !== totalBytes || finalStat.size !== stat.size || finalStat.mtimeMs !== stat.mtimeMs) {
      fail('file-changed-during-read', 'FILE_CHANGED');
    }
    await handle.close();
    handle = undefined;

    const getDocument = await loadGetDocument();
    loadingTask = getDocument({
      data: data.subarray(0, processedBytes),
      cMapUrl: path.join(workerData.assetsPath, 'cmaps') + path.sep,
      cMapPacked: true,
      standardFontDataUrl: path.join(workerData.assetsPath, 'standard_fonts') + path.sep,
      useWorkerFetch: false,
      CanvasFactory: NoRenderingCanvasFactory,
      disableFontFace: true,
      useSystemFonts: false,
      useWasm: false,
      isOffscreenCanvasSupported: false,
      isImageDecoderSupported: false,
      maxImageSize: 0,
      enableXfa: false,
      stopAtErrors: true,
      verbosity: 0,
    });
    const document = await loadingTask.promise;
    const pageCount = Math.min(document.numPages, req.maxPages);
    const chunks = [];
    const pages = [];
    let outputBytes = 0;
    let emptyPages = 0;
    let stopped = false;
    let part = '';
    let pageParts = [];
    function append(text, pageNumber) {
      let offset = 0;
      while (offset < text.length) {
        let end = Math.min(offset + 4000 - part.length, text.length);
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
        if (end === offset) {
          flush(pageNumber);
          continue;
        }
        const piece = text.slice(offset, end);
        const bytes = 2 * Buffer.byteLength(piece, 'utf8') + (pages.length && !part && !pageParts.length ? 2 : 0);
        if (outputBytes + bytes > req.maxOutputBytes || (!part && chunks.length >= req.maxChunks)) {
          throw OUTPUT_LIMIT;
        }
        outputBytes += bytes;
        part += piece;
        offset = end;
        if (part.length === 4000) flush(pageNumber);
      }
    }
    function flush(pageNumber) {
      if (!part) return;
      chunks.push({ text: part, pageNumber });
      pageParts.push(part);
      part = '';
    }

    for (let pageNumber = 1; pageNumber <= pageCount && !stopped; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const reader = page.streamTextContent({ includeMarkedContent: false }).getReader();
      let hasText = false;
      let lastCharacter = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (typeof item.str !== 'string') continue;
            if (item.str) {
              append(item.str, pageNumber);
              hasText ||= /\S/u.test(item.str);
              lastCharacter = item.str.slice(-1);
            }
            if (item.hasEOL && hasText && lastCharacter !== '\n') {
              append('\n', pageNumber);
              lastCharacter = '\n';
            }
          }
        }
      } catch (error) {
        if (error !== OUTPUT_LIMIT) throw error;
        stopped = true;
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
        page.cleanup();
      }
      flush(pageNumber);
      const text = pageParts.join('');
      if (/\S/u.test(text)) pages.push(text);
      else if (!stopped) emptyPages++;
      pageParts = [];
      parentPort.postMessage({ type: 'progress', requestId: req.requestId, progress: {
        processedBytes, totalBytes, percentage: pageNumber / pageCount,
        message: 'pdf-page:' + pageNumber + '/' + document.numPages,
      } });
    }
    const truncated = stopped || pageCount < document.numPages;
    const metadata = { source: 'pdfjs', pageCount: document.numPages, emptyPages };
    await loadingTask?.destroy().catch(() => {});
    loadingTask = undefined;
    parentPort.postMessage({ type: 'result', requestId: req.requestId, result: pages.length || truncated ? {
      status: 'success', content: pages.join('\n\n'), chunks, metadata, processedBytes, totalBytes,
      ...(truncated ? { truncated } : {}),
    } : {
      status: 'skipped', reason: 'empty-or-scanned-pdf', metadata, processedBytes, totalBytes,
    } });
  } catch (error) {
    await loadingTask?.destroy().catch(() => {});
    loadingTask = undefined;
    parentPort.postMessage({ type: 'result', requestId: req.requestId, result: {
      status: 'failed',
      reason: error?.name === 'PasswordException' ? 'password-protected-pdf' : error?.message || 'pdf-parse-failed',
      errorCode: error?.name === 'PasswordException' ? 'PDF_PASSWORD_REQUIRED' : error?.code || 'PDF_PARSE_FAILED',
      processedBytes, totalBytes,
    } });
  } finally {
    await handle?.close().catch(() => {});
    await loadingTask?.destroy().catch(() => {});
  }
}

parentPort.on('message', (req) => {
  if (!req || req.type !== 'parse') return;
  void handleRequest(req);
});
`

interface PdfWorkerMessage {
  type: 'progress' | 'result'
  requestId: number
  progress?: FileParserProgress
  result?: FileParserResult
}

interface PdfParseJob {
  requestId: number
  filePath: string
  size: number
  maxBytes: number
  maxOutputBytes: number
  maxChunks: number
  maxPages: number
  signal?: AbortSignal
  onProgress?: (progress: FileParserProgress) => void
  resolve: (result: FileParserResult) => void
  detachQueuedAbort?: () => void
}

interface PooledPdfWorker {
  worker: Worker
  busy: boolean
  idleTimer: ReturnType<typeof setTimeout> | null
  activeJob: PdfParseJob | null
}

function boundedLimit(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), fallback)
    : fallback
}

class PdfWorkerPool {
  private readonly workers = new Set<PooledPdfWorker>()
  private readonly queue: PdfParseJob[] = []
  private nextRequestId = 1
  private resolvedAssets: { moduleUrl: string; assetsPath: string } | null = null

  private resolveAssets(): { moduleUrl: string; assetsPath: string } {
    if (this.resolvedAssets) return this.resolvedAssets
    // core-app's file-index worker is CJS; published utils are ESM.
    const require = createRequire(typeof __filename === 'string' ? __filename : import.meta.url)
    const moduleUrl = pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href
    const assetsPath = path.dirname(require.resolve('pdfjs-dist/package.json'))
    this.resolvedAssets = { moduleUrl, assetsPath }
    return this.resolvedAssets
  }

  public run(jobInput: Omit<PdfParseJob, 'requestId' | 'resolve'>): Promise<FileParserResult> {
    if (jobInput.signal?.aborted) {
      return Promise.resolve({ status: 'failed', reason: 'aborted', errorCode: 'ABORT_ERR' })
    }
    // Validate pdfjs-dist resolution upfront before queuing so unavailable errors surface fast.
    this.resolveAssets()

    return new Promise<FileParserResult>((resolve) => {
      const job: PdfParseJob = {
        ...jobInput,
        requestId: this.nextRequestId++,
        resolve,
      }
      if (job.signal) {
        const signal = job.signal
        const onQueuedAbort = (): void => {
          job.detachQueuedAbort = undefined
          const idx = this.queue.indexOf(job)
          if (idx >= 0) {
            this.queue.splice(idx, 1)
            job.resolve({
              status: 'failed',
              reason: 'aborted',
              errorCode: 'ABORT_ERR',
              processedBytes: 0,
              totalBytes: job.size,
            })
          }
        }
        job.detachQueuedAbort = () => {
          signal.removeEventListener('abort', onQueuedAbort)
          job.detachQueuedAbort = undefined
        }
        signal.addEventListener('abort', onQueuedAbort, { once: true })
        if (signal.aborted) {
          onQueuedAbort()
          return
        }
      }
      this.queue.push(job)
      this.dispatch()
    })
  }

  public async dispose(): Promise<void> {
    while (this.queue.length > 0) {
      const job = this.queue.shift()!
      job.detachQueuedAbort?.()
      job.resolve({
        status: 'failed',
        reason: 'aborted',
        errorCode: 'ABORT_ERR',
        processedBytes: 0,
        totalBytes: job.size,
      })
    }
    const slots = Array.from(this.workers)
    this.workers.clear()
    await Promise.all(
      slots.map(async (slot) => {
        if (slot.idleTimer) {
          clearTimeout(slot.idleTimer)
          slot.idleTimer = null
        }
        await slot.worker.terminate().catch(() => undefined)
      }),
    )
  }

  private spawnSlot(): PooledPdfWorker {
    const assets = this.resolveAssets()
    const worker = new Worker(PDF_WORKER_SOURCE, {
      eval: true,
      name: 'tuff-pdf-parser',
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
      workerData: assets,
    })
    worker.unref()
    const slot: PooledPdfWorker = {
      worker,
      busy: false,
      idleTimer: null,
      activeJob: null,
    }
    // Always catch idle worker crashes/exits (e.g. lingering pdfjs-dist stream callbacks)
    // so a dead worker is removed cleanly and never causes an unhandled exception or hang.
    worker.on('error', () => {
      if (!slot.activeJob && this.workers.has(slot)) {
        void this.retireSlot(slot)
      }
    })
    worker.on('exit', () => {
      if (!slot.activeJob && this.workers.has(slot)) {
        void this.retireSlot(slot)
      }
    })
    this.workers.add(slot)
    return slot
  }

  private retireSlot(slot: PooledPdfWorker): Promise<void> {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer)
      slot.idleTimer = null
    }
    slot.activeJob = null
    slot.busy = false
    this.workers.delete(slot)
    return slot.worker.terminate().then(
      () => undefined,
      () => undefined,
    )
  }

  private scheduleIdleReclaim(slot: PooledPdfWorker): void {
    if (slot.idleTimer) clearTimeout(slot.idleTimer)
    slot.idleTimer = setTimeout(() => {
      slot.idleTimer = null
      if (!slot.busy && this.workers.has(slot)) {
        void this.retireSlot(slot)
      }
    }, PDF_WORKER_IDLE_MS)
    slot.idleTimer.unref?.()
  }

  private dispatch(): void {
    while (this.queue.length > 0) {
      let slot: PooledPdfWorker | undefined
      for (const candidate of this.workers) {
        if (!candidate.busy) {
          slot = candidate
          break
        }
      }
      if (!slot) {
        if (this.workers.size >= PDF_WORKER_POOL_SIZE) return
        slot = this.spawnSlot()
      }
      const job = this.queue.shift()!
      job.detachQueuedAbort?.()
      if (job.signal?.aborted) {
        job.resolve({
          status: 'failed',
          reason: 'aborted',
          errorCode: 'ABORT_ERR',
          processedBytes: 0,
          totalBytes: job.size,
        })
        continue
      }
      this.executeOnSlot(slot, job)
    }
  }

  private executeOnSlot(slot: PooledPdfWorker, job: PdfParseJob): void {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer)
      slot.idleTimer = null
    }
    slot.busy = true
    slot.activeJob = job

    let settled = false
    let processedBytes = 0
    let totalBytes = job.size

    const cleanupListeners = (): void => {
      clearTimeout(timer)
      job.signal?.removeEventListener('abort', onAbort)
      slot.worker.off('message', onMessage)
      slot.worker.off('error', onError)
      slot.worker.off('exit', onExit)
    }

    const finishReusable = (result: FileParserResult): void => {
      if (settled) return
      settled = true
      cleanupListeners()
      slot.activeJob = null
      slot.busy = false
      job.resolve(result)
      if (this.queue.length > 0) {
        this.dispatch()
      } else {
        this.scheduleIdleReclaim(slot)
      }
    }

    const finishAndTerminate = (result: FileParserResult): void => {
      if (settled) return
      settled = true
      cleanupListeners()
      void this.retireSlot(slot).then(() => {
        job.resolve(result)
        this.dispatch()
      })
    }

    const fail = (reason: string, errorCode: string): void => {
      finishAndTerminate({ status: 'failed', reason, errorCode, processedBytes, totalBytes })
    }

    const onAbort = (): void => fail('aborted', 'ABORT_ERR')
    const timer = setTimeout(() => fail('pdf-timeout', 'PDF_TIMEOUT'), PDF_TIMEOUT_MS)
    timer.unref?.()

    const onMessage = (message: PdfWorkerMessage): void => {
      if (settled || message.requestId !== job.requestId) return
      if (message.type === 'progress' && message.progress) {
        processedBytes = message.progress.processedBytes ?? processedBytes
        totalBytes = message.progress.totalBytes ?? totalBytes
        try {
          job.onProgress?.(message.progress)
        } catch (error) {
          fail(
            error instanceof Error ? error.message : 'progress-callback-failed',
            'PDF_PROGRESS_FAILED',
          )
        }
      } else if (message.type === 'result' && message.result) {
        const finalResult: FileParserResult = {
          ...message.result,
          metadata: { ...message.result.metadata, basename: path.basename(job.filePath) },
        }
        // Recycle the worker slot if pdfjs-dist had to abort/cancel a stream mid-page or failed,
        // so lingering stream callbacks cannot poison the next request.
        if (finalResult.status === 'failed' || finalResult.truncated) {
          finishAndTerminate(finalResult)
        } else {
          finishReusable(finalResult)
        }
      }
    }

    const onError = (error: Error): void => fail(error.message, 'PDF_WORKER_FAILED')
    const onExit = (): void => {
      if (!settled) fail('pdf-worker-exited-without-result', 'PDF_WORKER_EXITED')
    }

    job.signal?.addEventListener('abort', onAbort, { once: true })
    slot.worker.on('message', onMessage)
    slot.worker.once('error', onError)
    slot.worker.once('exit', onExit)

    if (job.signal?.aborted) {
      onAbort()
      return
    }

    slot.worker.postMessage({
      type: 'parse',
      requestId: job.requestId,
      filePath: job.filePath,
      maxBytes: job.maxBytes,
      maxOutputBytes: job.maxOutputBytes,
      maxChunks: job.maxChunks,
      maxPages: job.maxPages,
    })
  }
}

const pdfWorkerPool = new PdfWorkerPool()

export async function disposePdfWorkerPool(): Promise<void> {
  await pdfWorkerPool.dispose()
}

export class PdfFileParser implements FileParser {
  readonly id = 'pdf-file-parser'
  readonly priority = 120
  readonly supportedExtensions = PDF_EXTENSIONS

  async parse(
    context: FileParserContext,
    onProgress?: (progress: FileParserProgress) => void,
  ): Promise<FileParserResult> {
    const { filePath, extension, signal } = context
    if (!PDF_EXTENSIONS.includes(extension.toLowerCase())) {
      return { status: 'skipped', reason: 'unsupported-extension' }
    }
    if (signal?.aborted) {
      return { status: 'failed', reason: 'aborted', errorCode: 'ABORT_ERR' }
    }

    try {
      return await pdfWorkerPool.run({
        filePath,
        size: context.size,
        maxBytes: boundedLimit(context.maxBytes, PDF_MAX_BYTES),
        maxOutputBytes: boundedLimit(context.maxOutputBytes, PDF_MAX_OUTPUT_BYTES),
        maxChunks: boundedLimit(context.maxChunks, PDF_MAX_CHUNKS),
        maxPages: PDF_MAX_PAGES,
        signal,
        onProgress,
      })
    } catch (error) {
      return {
        status: 'failed',
        reason: error instanceof Error ? error.message : 'pdf-parser-unavailable',
        errorCode: 'PDF_PARSER_UNAVAILABLE',
      }
    }
  }
}

export const pdfFileParser = new PdfFileParser()
