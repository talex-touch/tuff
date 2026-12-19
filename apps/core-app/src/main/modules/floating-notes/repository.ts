import type {
  FloatingNoteCreateRequest,
  FloatingNoteDocument,
  FloatingNoteSaveRequest,
  FloatingNoteSaveResponse,
  FloatingNoteSearchResult,
  FloatingNoteSummary
} from '../../../shared/events/floating-notes'
import { randomBytes } from 'node:crypto'
import { constants as fsConstants, promises as fs } from 'node:fs'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'

export const MAX_NOTE_FILE_BYTES = 512 * 1024
export const MAX_NOTES_COUNT = 1_000
const MAX_SUMMARY_READ_BYTES = 16 * 1024

interface NoteFileCandidate {
  readonly id: string
  readonly fileName: string
  readonly canonicalFile: string
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly size: number
  readonly ino: number
}

interface CachedNoteSummary {
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly size: number
  readonly ino: number
  readonly summary: FloatingNoteSummary
}

const SAFE_NOTE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/
const MTIME_TOLERANCE_MS = 1

function isWithinRoot(canonicalRoot: string, candidatePath: string): boolean {
  const relative = path.relative(canonicalRoot, candidatePath)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

function slugifyNoteTitle(title: string): string {
  const ascii = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  if (ascii.length > 0) return ascii
  return `note-${randomBytes(4).toString('hex')}`
}

function extractTitleAndExcerpt(
  content: string,
  fallbackId: string
): { title: string; excerpt: string } {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  let title = ''
  let titleLineIndex = -1

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (!trimmed) continue
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(trimmed)
    title = (heading?.[1] ?? trimmed).slice(0, 120)
    titleLineIndex = i
    break
  }

  const excerptLines: string[] = []
  for (let i = titleLineIndex + 1; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (!trimmed) continue
    excerptLines.push(trimmed)
    if (excerptLines.join(' ').length >= 160) break
  }

  return {
    title: title || fallbackId,
    excerpt: excerptLines.join(' ').slice(0, 160)
  }
}

function buildSearchSnippet(content: string, queryLower: string): string {
  const normalized = content.replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  const idx = normalized.toLowerCase().indexOf(queryLower)
  if (idx < 0) return normalized.slice(0, 140)
  const start = Math.max(0, idx - 36)
  const end = Math.min(normalized.length, idx + queryLower.length + 84)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < normalized.length ? '…' : ''
  return `${prefix}${normalized.slice(start, end)}${suffix}`
}

export class MarkdownNotesRepository {
  private notesDir: string
  private readonly summaryCache = new Map<string, CachedNoteSummary>()

  constructor(notesDir: string) {
    this.notesDir = path.resolve(notesDir)
  }

  getDirectory(): string {
    return this.notesDir
  }

  setDirectory(nextDir: string): string {
    const trimmed = String(nextDir ?? '').trim()
    if (!trimmed || /[\0\r\n]/.test(trimmed) || !path.isAbsolute(trimmed)) {
      throw new Error('INVALID_NOTES_DIRECTORY')
    }
    this.notesDir = path.resolve(trimmed)
    this.summaryCache.clear()
    return this.notesDir
  }

  private validateId(id: string): string {
    const trimmed = String(id ?? '').trim()
    if (
      !SAFE_NOTE_ID_RE.test(trimmed) ||
      trimmed.includes('..') ||
      trimmed.includes('/') ||
      trimmed.includes('\\')
    ) {
      throw new Error('INVALID_NOTE_ID')
    }
    return trimmed
  }

  private async ensureRoot(createIfMissing: boolean): Promise<string | null> {
    if (createIfMissing) {
      await fs.mkdir(this.notesDir, { recursive: true })
    }
    try {
      const rootStat = await fs.lstat(this.notesDir)
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        throw new Error('NOTES_DIRECTORY_INVALID')
      }
      return await fs.realpath(this.notesDir)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (!createIfMissing && code === 'ENOENT') {
        return null
      }
      throw error
    }
  }

  private async resolveContainedFile(
    canonicalRoot: string,
    fileName: string,
    mustExist: boolean
  ): Promise<string | null> {
    if (
      !fileName.endsWith('.md') ||
      fileName.startsWith('.') ||
      fileName.includes('/') ||
      fileName.includes('\\') ||
      fileName.includes('\0')
    ) {
      return null
    }
    const candidate = path.resolve(canonicalRoot, fileName)
    if (!isWithinRoot(canonicalRoot, candidate)) {
      return null
    }
    if (!mustExist) {
      return candidate
    }
    try {
      const stat = await fs.lstat(candidate)
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_NOTE_FILE_BYTES) {
        return null
      }
      const canonicalFile = await fs.realpath(candidate)
      if (!isWithinRoot(canonicalRoot, canonicalFile)) {
        return null
      }
      return canonicalFile
    } catch {
      return null
    }
  }

  private async statContainedCandidate(
    canonicalRoot: string,
    fileName: string
  ): Promise<NoteFileCandidate | null> {
    if (
      !fileName.endsWith('.md') ||
      fileName.startsWith('.') ||
      fileName.includes('/') ||
      fileName.includes('\\') ||
      fileName.includes('\0')
    ) {
      return null
    }
    const id = fileName.slice(0, -3)
    if (!SAFE_NOTE_ID_RE.test(id)) return null

    const candidate = path.resolve(canonicalRoot, fileName)
    if (!isWithinRoot(canonicalRoot, candidate)) {
      return null
    }
    try {
      const stat = await fs.lstat(candidate)
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_NOTE_FILE_BYTES) {
        return null
      }
      const canonicalFile = await fs.realpath(candidate)
      if (!isWithinRoot(canonicalRoot, canonicalFile)) {
        return null
      }
      return {
        id,
        fileName,
        canonicalFile,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        size: stat.size,
        ino: stat.ino
      }
    } catch {
      return null
    }
  }

  private async readNoteSummary(candidate: NoteFileCandidate): Promise<FloatingNoteSummary | null> {
    const cached = this.summaryCache.get(candidate.canonicalFile)
    if (
      cached &&
      cached.mtimeMs === candidate.mtimeMs &&
      cached.ctimeMs === candidate.ctimeMs &&
      cached.size === candidate.size &&
      cached.ino === candidate.ino
    ) {
      return cached.summary
    }

    let handle: Awaited<ReturnType<typeof fs.open>> | null = null
    try {
      handle = await fs.open(
        candidate.canonicalFile,
        fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
      )
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > MAX_NOTE_FILE_BYTES) {
        this.summaryCache.delete(candidate.canonicalFile)
        return null
      }

      let raw = ''
      if (stat.size > 0) {
        const readLength = Math.min(stat.size, MAX_SUMMARY_READ_BYTES)
        const buffer = Buffer.allocUnsafe(readLength)
        let offset = 0
        while (offset < readLength) {
          const { bytesRead } = await handle.read(buffer, offset, readLength - offset, offset)
          if (bytesRead <= 0) break
          offset += bytesRead
        }
        const slice = buffer.subarray(0, offset)
        raw = offset < stat.size ? new StringDecoder('utf8').write(slice) : slice.toString('utf8')
        if (offset < stat.size && !raw.trim()) {
          raw = await handle.readFile({ encoding: 'utf8' })
        }
      }

      const { title, excerpt } = extractTitleAndExcerpt(raw, candidate.id)
      const summary: FloatingNoteSummary = {
        id: candidate.id,
        fileName: candidate.fileName,
        title,
        excerpt,
        updatedAt: Math.round(stat.mtimeMs),
        mtimeMs: stat.mtimeMs,
        byteLength: stat.size
      }
      this.summaryCache.set(candidate.canonicalFile, {
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        size: stat.size,
        ino: stat.ino,
        summary
      })
      return summary
    } catch {
      this.summaryCache.delete(candidate.canonicalFile)
      return null
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  private async readNoteFile(
    canonicalRoot: string,
    fileName: string
  ): Promise<FloatingNoteDocument | null> {
    const safeFile = await this.resolveContainedFile(canonicalRoot, fileName, true)
    if (!safeFile) return null
    const id = fileName.slice(0, -3)
    if (!SAFE_NOTE_ID_RE.test(id)) return null

    let handle: Awaited<ReturnType<typeof fs.open>> | null = null
    try {
      handle = await fs.open(safeFile, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > MAX_NOTE_FILE_BYTES) {
        return null
      }
      const raw = await handle.readFile({ encoding: 'utf8' })
      const byteLength = Buffer.byteLength(raw, 'utf8')
      if (byteLength > MAX_NOTE_FILE_BYTES) {
        return null
      }
      const { title, excerpt } = extractTitleAndExcerpt(raw, id)
      const summary: FloatingNoteSummary = {
        id,
        fileName,
        title,
        excerpt,
        updatedAt: Math.round(stat.mtimeMs),
        mtimeMs: stat.mtimeMs,
        byteLength
      }
      this.summaryCache.set(safeFile, {
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        size: stat.size,
        ino: stat.ino,
        summary
      })
      return {
        ...summary,
        content: raw
      }
    } catch {
      return null
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  private async atomicWrite(targetPath: string, content: string): Promise<void> {
    const tempPath = `${targetPath}.${randomBytes(6).toString('hex')}.tmp`
    try {
      await fs.writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 })
      await fs.rename(tempPath, targetPath)
    } catch (error) {
      await fs.unlink(tempPath).catch(() => undefined)
      throw error
    }
  }

  /**
   * Stat-first bounded summary listing for high-frequency polling surfaces (e.g. CoreBox widgets).
   * Preserves strict symlink/path-escape containment checks while opening only the newest top-K
   * candidates and caching parsed summaries by `(canonicalPath, mtimeMs, ctimeMs, size, ino)` so
   * repeated polls perform O(1) disk reads for unchanged files.
   */
  async listRecentSummaries(limit: number): Promise<FloatingNoteSummary[]> {
    const safeLimit = Math.max(0, Math.min(MAX_NOTES_COUNT, Math.floor(limit)))
    if (safeLimit === 0) return []

    const canonicalRoot = await this.ensureRoot(false)
    if (!canonicalRoot) return []

    const entries = await fs.readdir(canonicalRoot, { withFileTypes: true })
    const candidates: NoteFileCandidate[] = []
    const livePaths = new Set<string>()

    for (const entry of entries) {
      if (candidates.length >= MAX_NOTES_COUNT) break
      if (!entry.isFile() || entry.isSymbolicLink()) continue
      if (!entry.name.endsWith('.md') || entry.name.startsWith('.')) continue
      const candidate = await this.statContainedCandidate(canonicalRoot, entry.name)
      if (!candidate) continue
      candidates.push(candidate)
      livePaths.add(candidate.canonicalFile)
    }

    for (const cachedPath of Array.from(this.summaryCache.keys())) {
      if (!livePaths.has(cachedPath)) {
        this.summaryCache.delete(cachedPath)
      }
    }

    candidates.sort(
      (left, right) =>
        Math.round(right.mtimeMs) - Math.round(left.mtimeMs) ||
        left.fileName.localeCompare(right.fileName)
    )

    const tieWindowCap = Math.max(safeLimit * 2, 16)
    const summaries: FloatingNoteSummary[] = []
    let cutoffUpdatedAt: number | null = null

    for (const candidate of candidates) {
      const candidateUpdatedAt = Math.round(candidate.mtimeMs)
      if (
        cutoffUpdatedAt !== null &&
        (summaries.length >= tieWindowCap || candidateUpdatedAt < cutoffUpdatedAt)
      ) {
        break
      }
      const summary = await this.readNoteSummary(candidate)
      if (!summary) continue
      summaries.push(summary)
      if (summaries.length === safeLimit) {
        cutoffUpdatedAt = summary.updatedAt
      }
    }

    return summaries
      .sort(
        (left, right) => right.updatedAt - left.updatedAt || left.title.localeCompare(right.title)
      )
      .slice(0, safeLimit)
  }

  async list(): Promise<FloatingNoteSummary[]> {
    const canonicalRoot = await this.ensureRoot(false)
    if (!canonicalRoot) return []

    const entries = await fs.readdir(canonicalRoot, { withFileTypes: true })
    const notes: FloatingNoteSummary[] = []

    for (const entry of entries) {
      if (notes.length >= MAX_NOTES_COUNT) break
      if (!entry.isFile() || entry.isSymbolicLink()) continue
      if (!entry.name.endsWith('.md') || entry.name.startsWith('.')) continue
      const doc = await this.readNoteFile(canonicalRoot, entry.name)
      if (!doc) continue
      const { content: _content, ...summary } = doc
      notes.push(summary)
    }

    return notes.sort(
      (left, right) => right.updatedAt - left.updatedAt || left.title.localeCompare(right.title)
    )
  }

  async read(id: string): Promise<FloatingNoteDocument | null> {
    const safeId = this.validateId(id)
    const canonicalRoot = await this.ensureRoot(false)
    if (!canonicalRoot) return null
    return await this.readNoteFile(canonicalRoot, `${safeId}.md`)
  }

  async create(request: FloatingNoteCreateRequest = {}): Promise<FloatingNoteDocument> {
    const canonicalRoot = await this.ensureRoot(true)
    if (!canonicalRoot) throw new Error('NOTES_DIRECTORY_INVALID')

    const existing = await this.list()
    if (existing.length >= MAX_NOTES_COUNT) {
      throw new Error('NOTES_CAPACITY_REACHED')
    }

    const rawTitle =
      typeof request.title === 'string' ? request.title.replace(/[\0\r\n]/g, ' ').trim() : ''
    const title = rawTitle || `Note ${new Date().toISOString().slice(0, 10)}`
    const initialContent = typeof request.content === 'string' ? request.content : `# ${title}\n\n`

    if (Buffer.byteLength(initialContent, 'utf8') > MAX_NOTE_FILE_BYTES) {
      throw new Error('NOTE_TOO_LARGE')
    }

    const baseSlug = slugifyNoteTitle(title)
    let id = baseSlug
    let attempt = 1
    while (true) {
      const candidate = path.resolve(canonicalRoot, `${id}.md`)
      try {
        await fs.lstat(candidate)
        attempt += 1
        id = `${baseSlug}-${attempt}`
      } catch {
        break
      }
    }

    const targetPath = await this.resolveContainedFile(canonicalRoot, `${id}.md`, false)
    if (!targetPath) throw new Error('INVALID_NOTE_ID')

    await this.atomicWrite(targetPath, initialContent)
    const created = await this.readNoteFile(canonicalRoot, `${id}.md`)
    if (!created) throw new Error('NOTE_WRITE_VERIFICATION_FAILED')
    return created
  }

  /**
   * Saves a Markdown note atomically with an mtime conflict guard.
   * If `expectedMtimeMs` disagrees with disk mtime and `force !== true`, returns a conflict payload
   * containing the disk version without overwriting external modifications.
   */
  async save(request: FloatingNoteSaveRequest): Promise<FloatingNoteSaveResponse> {
    let safeId: string
    try {
      safeId = this.validateId(request.id)
    } catch {
      return { ok: false, reason: 'invalid-note-id' }
    }

    const content = typeof request.content === 'string' ? request.content : ''
    if (Buffer.byteLength(content, 'utf8') > MAX_NOTE_FILE_BYTES) {
      return { ok: false, reason: 'note-too-large' }
    }

    const canonicalRoot = await this.ensureRoot(true)
    if (!canonicalRoot) {
      return { ok: false, reason: 'notes-directory-invalid' }
    }

    const fileName = `${safeId}.md`
    const existingPath = await this.resolveContainedFile(canonicalRoot, fileName, true)
    if (existingPath) {
      const currentStat = await fs.stat(existingPath)
      if (
        request.force !== true &&
        typeof request.expectedMtimeMs === 'number' &&
        Number.isFinite(request.expectedMtimeMs) &&
        Math.abs(currentStat.mtimeMs - request.expectedMtimeMs) > MTIME_TOLERANCE_MS
      ) {
        const diskContent = await fs.readFile(existingPath, 'utf8')
        return {
          ok: false,
          conflict: true,
          currentMtimeMs: currentStat.mtimeMs,
          diskContent
        }
      }
      await this.atomicWrite(existingPath, content)
    } else {
      const targetPath = await this.resolveContainedFile(canonicalRoot, fileName, false)
      if (!targetPath) {
        return { ok: false, reason: 'invalid-note-id' }
      }
      await this.atomicWrite(targetPath, content)
    }

    const updated = await this.readNoteFile(canonicalRoot, fileName)
    if (!updated) {
      return { ok: false, reason: 'save-verification-failed' }
    }
    return { ok: true, note: updated }
  }

  async delete(id: string): Promise<boolean> {
    const safeId = this.validateId(id)
    const canonicalRoot = await this.ensureRoot(false)
    if (!canonicalRoot) return false

    const safeFile = await this.resolveContainedFile(canonicalRoot, `${safeId}.md`, true)
    if (!safeFile) return false
    await fs.unlink(safeFile)
    this.summaryCache.delete(safeFile)
    return true
  }

  async search(query: string): Promise<FloatingNoteSearchResult[]> {
    const canonicalRoot = await this.ensureRoot(false)
    if (!canonicalRoot) return []

    const needle = query.trim().toLowerCase()
    const entries = await fs.readdir(canonicalRoot, { withFileTypes: true })
    const results: FloatingNoteSearchResult[] = []

    for (const entry of entries) {
      if (results.length >= MAX_NOTES_COUNT) break
      if (!entry.isFile() || entry.isSymbolicLink()) continue
      if (!entry.name.endsWith('.md') || entry.name.startsWith('.')) continue
      const doc = await this.readNoteFile(canonicalRoot, entry.name)
      if (!doc) continue

      const { content, ...summary } = doc
      if (!needle) {
        results.push({
          note: summary,
          snippet: summary.excerpt,
          score: 1
        })
        continue
      }

      const titleMatch = doc.title.toLowerCase().includes(needle)
      const idMatch = doc.id.toLowerCase().includes(needle)
      const bodyMatch = content.toLowerCase().includes(needle)
      if (!titleMatch && !idMatch && !bodyMatch) continue

      const score = (titleMatch ? 3 : 0) + (idMatch ? 2 : 0) + (bodyMatch ? 1 : 0)
      results.push({
        note: summary,
        snippet: buildSearchSnippet(content, needle),
        score
      })
    }

    return results.sort(
      (left, right) => right.score - left.score || right.note.updatedAt - left.note.updatedAt
    )
  }
}
