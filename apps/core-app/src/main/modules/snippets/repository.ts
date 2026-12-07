import type {
  MarkdownSnippet,
  SnippetCreateInput,
  SnippetUpdateInput
} from '../../../shared/events/snippets'
import { randomBytes } from 'node:crypto'
import { constants as fsConstants, promises as fs } from 'node:fs'
import path from 'node:path'
import {
  normalizeKeyword,
  normalizeTags,
  parseMarkdownSnippet,
  serializeMarkdownSnippet
} from './frontmatter'

export const MAX_SNIPPET_FILE_BYTES = 128 * 1024
export const MAX_SNIPPETS_COUNT = 512

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/

function slugifyTitle(title: string): string {
  const ascii = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  if (ascii.length > 0) return ascii
  return `snippet-${randomBytes(4).toString('hex')}`
}

function isWithinRoot(canonicalRoot: string, candidatePath: string): boolean {
  const relative = path.relative(canonicalRoot, candidatePath)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

function compareSnippets(left: MarkdownSnippet, right: MarkdownSnippet): number {
  if (left.pinned !== right.pinned) {
    return left.pinned ? -1 : 1
  }
  if (left.updatedAt !== right.updatedAt) {
    return right.updatedAt - left.updatedAt
  }
  return left.title.localeCompare(right.title)
}

export class MarkdownSnippetRepository {
  private snippetsDir: string

  constructor(snippetsDir: string) {
    this.snippetsDir = path.resolve(snippetsDir)
  }

  getDirectory(): string {
    return this.snippetsDir
  }

  setDirectory(nextDir: string): string {
    const trimmed = String(nextDir ?? '').trim()
    if (!trimmed || /[\0\r\n]/.test(trimmed) || !path.isAbsolute(trimmed)) {
      throw new Error('INVALID_SNIPPETS_DIRECTORY')
    }
    this.snippetsDir = path.resolve(trimmed)
    return this.snippetsDir
  }

  private async ensureRoot(createIfMissing: boolean): Promise<string | null> {
    if (createIfMissing) {
      await fs.mkdir(this.snippetsDir, { recursive: true })
    }
    try {
      const rootStat = await fs.lstat(this.snippetsDir)
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        throw new Error('SNIPPETS_DIRECTORY_INVALID')
      }
      return await fs.realpath(this.snippetsDir)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (!createIfMissing && code === 'ENOENT') {
        return null
      }
      throw error
    }
  }

  private validateSnippetId(id: string): string {
    const trimmed = id.trim()
    if (
      !SAFE_ID_RE.test(trimmed) ||
      trimmed.includes('..') ||
      trimmed.includes('/') ||
      trimmed.includes('\\')
    ) {
      throw new Error('INVALID_SNIPPET_ID')
    }
    return trimmed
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
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_SNIPPET_FILE_BYTES) {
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

  private async readSnippetFile(
    canonicalRoot: string,
    fileName: string
  ): Promise<MarkdownSnippet | null> {
    const safeFile = await this.resolveContainedFile(canonicalRoot, fileName, true)
    if (!safeFile) return null
    const id = fileName.slice(0, -3)
    if (!SAFE_ID_RE.test(id)) return null

    let handle: Awaited<ReturnType<typeof fs.open>> | null = null
    try {
      handle = await fs.open(safeFile, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > MAX_SNIPPET_FILE_BYTES) {
        return null
      }
      const raw = await handle.readFile({ encoding: 'utf8' })
      if (Buffer.byteLength(raw, 'utf8') > MAX_SNIPPET_FILE_BYTES) {
        return null
      }
      const parsed = parseMarkdownSnippet(raw, id)
      return {
        id,
        fileName,
        title: parsed.title,
        ...(parsed.keyword ? { keyword: parsed.keyword } : {}),
        tags: parsed.tags,
        pinned: parsed.pinned,
        content: parsed.content,
        updatedAt: Math.round(stat.mtimeMs),
        mtimeMs: stat.mtimeMs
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

  async list(): Promise<MarkdownSnippet[]> {
    const canonicalRoot = await this.ensureRoot(false)
    if (!canonicalRoot) return []

    const entries = await fs.readdir(canonicalRoot, { withFileTypes: true })
    const snippets: MarkdownSnippet[] = []

    for (const entry of entries) {
      if (snippets.length >= MAX_SNIPPETS_COUNT) break
      if (!entry.isFile() || entry.isSymbolicLink()) continue
      if (!entry.name.endsWith('.md') || entry.name.startsWith('.')) continue
      const snippet = await this.readSnippetFile(canonicalRoot, entry.name)
      if (snippet) snippets.push(snippet)
    }

    return snippets.sort(compareSnippets)
  }

  async get(id: string): Promise<MarkdownSnippet | null> {
    const safeId = this.validateSnippetId(id)
    const canonicalRoot = await this.ensureRoot(false)
    if (!canonicalRoot) return null
    return await this.readSnippetFile(canonicalRoot, `${safeId}.md`)
  }

  async create(input: SnippetCreateInput): Promise<MarkdownSnippet> {
    const title = String(input.title ?? '').trim()
    const content = String(input.content ?? '')
    if (!title) throw new Error('SNIPPET_TITLE_REQUIRED')
    if (!content.trim()) throw new Error('SNIPPET_CONTENT_REQUIRED')

    const canonicalRoot = await this.ensureRoot(true)
    if (!canonicalRoot) throw new Error('SNIPPETS_DIRECTORY_INVALID')

    const existing = await this.list()
    if (existing.length >= MAX_SNIPPETS_COUNT) {
      throw new Error('SNIPPETS_CAPACITY_REACHED')
    }

    const baseSlug = slugifyTitle(title)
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

    const serialized = serializeMarkdownSnippet({
      title,
      keyword: normalizeKeyword(input.keyword),
      tags: normalizeTags(input.tags),
      pinned: input.pinned === true,
      content
    })
    if (Buffer.byteLength(serialized, 'utf8') > MAX_SNIPPET_FILE_BYTES) {
      throw new Error('SNIPPET_TOO_LARGE')
    }

    const targetPath = await this.resolveContainedFile(canonicalRoot, `${id}.md`, false)
    if (!targetPath) throw new Error('INVALID_SNIPPET_ID')
    await this.atomicWrite(targetPath, serialized)

    const created = await this.readSnippetFile(canonicalRoot, `${id}.md`)
    if (!created) throw new Error('SNIPPET_WRITE_VERIFICATION_FAILED')
    return created
  }

  async update(input: SnippetUpdateInput): Promise<MarkdownSnippet | null> {
    const safeId = this.validateSnippetId(input.id)
    const canonicalRoot = await this.ensureRoot(false)
    if (!canonicalRoot) return null

    const existing = await this.readSnippetFile(canonicalRoot, `${safeId}.md`)
    if (!existing) return null

    const nextTitle =
      typeof input.title === 'string' && input.title.trim() ? input.title.trim() : existing.title
    const nextContent = typeof input.content === 'string' ? input.content : existing.content
    const nextKeyword =
      input.keyword === null
        ? undefined
        : typeof input.keyword === 'string'
          ? normalizeKeyword(input.keyword)
          : existing.keyword
    const nextTags = Array.isArray(input.tags) ? normalizeTags(input.tags) : [...existing.tags]
    const nextPinned = typeof input.pinned === 'boolean' ? input.pinned : existing.pinned

    const serialized = serializeMarkdownSnippet({
      title: nextTitle,
      keyword: nextKeyword,
      tags: nextTags,
      pinned: nextPinned,
      content: nextContent
    })
    if (Buffer.byteLength(serialized, 'utf8') > MAX_SNIPPET_FILE_BYTES) {
      throw new Error('SNIPPET_TOO_LARGE')
    }

    const targetPath = await this.resolveContainedFile(canonicalRoot, `${safeId}.md`, true)
    if (!targetPath) return null
    await this.atomicWrite(targetPath, serialized)
    return await this.readSnippetFile(canonicalRoot, `${safeId}.md`)
  }

  async togglePin(id: string): Promise<MarkdownSnippet | null> {
    const existing = await this.get(id)
    if (!existing) return null
    return await this.update({ id: existing.id, pinned: !existing.pinned })
  }

  async delete(id: string): Promise<boolean> {
    const safeId = this.validateSnippetId(id)
    const canonicalRoot = await this.ensureRoot(false)
    if (!canonicalRoot) return false

    const safeFile = await this.resolveContainedFile(canonicalRoot, `${safeId}.md`, true)
    if (!safeFile) return false
    await fs.unlink(safeFile)
    return true
  }

  async findByKeyword(keyword: string): Promise<MarkdownSnippet | null> {
    const normalized = normalizeKeyword(keyword)
    if (!normalized) return null
    const snippets = await this.list()
    return (
      snippets.find(
        (snippet) =>
          typeof snippet.keyword === 'string' &&
          snippet.keyword.toLowerCase() === normalized.toLowerCase()
      ) ?? null
    )
  }

  async search(query: string): Promise<MarkdownSnippet[]> {
    const snippets = await this.list()
    const needle = query.trim().toLowerCase()
    if (!needle) return snippets

    return snippets.filter((snippet) => {
      if (snippet.keyword && needle.startsWith(snippet.keyword.toLowerCase())) {
        return true
      }
      const haystack = [snippet.title, snippet.keyword ?? '', ...snippet.tags, snippet.content]
        .join('\n')
        .toLowerCase()
      return haystack.includes(needle)
    })
  }
}
