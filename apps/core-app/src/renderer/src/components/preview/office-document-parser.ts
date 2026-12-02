/**
 * Zero-dependency, zero-XSS, zip-bomb-safe OOXML parser (.docx / .xlsx / .pptx)
 * and Office / Audio / Video preview format classifiers for WorkspaceFileViewer.
 *
 * Security invariants:
 * - Strict archive byte cap (default 25 MB) before touching any bytes.
 * - Strict per-entry decompressed byte cap (default 10 MB) and cumulative XML byte cap (40 MB)
 *   enforced BOTH on ZIP header metadata and streaming chunk-by-chunk during deflate-raw expansion.
 * - Pure-TS XML parser strips <!DOCTYPE> / <!ENTITY> declarations completely (zero XXE / billion-laughs)
 *   and decodes only standard XML built-in & numeric entities in a single pass.
 * - Output is strictly plain text / structured arrays rendered through Vue text bindings (never v-html).
 */

export type OfficeDocumentFormat = 'docx' | 'xlsx' | 'pptx'
export type LegacyOfficeFormat = 'doc' | 'xls' | 'ppt'
export type MediaKind = 'audio' | 'video'

export const OFFICE_MAX_ARCHIVE_BYTES = 25 * 1024 * 1024
export const OFFICE_MAX_ENTRY_UNCOMPRESSED_BYTES = 10 * 1024 * 1024
export const OFFICE_MAX_TOTAL_UNCOMPRESSED_BYTES = 40 * 1024 * 1024
export const OFFICE_MAX_ENTRIES = 2048
export const OFFICE_MAX_SHEETS = 100
export const OFFICE_MAX_SHEET_ROWS = 500
export const OFFICE_MAX_SHEET_COLS = 50
export const OFFICE_MAX_SHEET_TEXT_CHARS = 2 * 1024 * 1024
export const OFFICE_MAX_SLIDES = 200
export const OFFICE_MAX_DOCX_BLOCKS = 2000

const OOXML_EXTENSIONS = new Set<OfficeDocumentFormat>(['docx', 'xlsx', 'pptx'])
const LEGACY_OFFICE_EXTENSIONS = new Set<LegacyOfficeFormat>(['doc', 'xls', 'ppt'])

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  weba: 'audio/webm'
}

const VIDEO_MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  m4v: 'video/x-m4v'
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const
const ZIP_EOCD_SIG = 0x06054b50
const ZIP_CDH_SIG = 0x02014b50
const ZIP_LFH_SIG = 0x04034b50
const MAX_XML_DEPTH = 256
const MAX_XML_NODES = 250_000
const DEFLATE_WRITE_CHUNK_BYTES = 16 * 1024

export function normalizeExtension(ext: string): string {
  return ext.trim().replace(/^\./, '').toLowerCase()
}

export function isOoxmlExtension(ext: string): ext is OfficeDocumentFormat {
  return OOXML_EXTENSIONS.has(normalizeExtension(ext) as OfficeDocumentFormat)
}

export function isLegacyOfficeExtension(ext: string): ext is LegacyOfficeFormat {
  return LEGACY_OFFICE_EXTENSIONS.has(normalizeExtension(ext) as LegacyOfficeFormat)
}

export function isOfficeExtension(ext: string): boolean {
  const normalized = normalizeExtension(ext)
  return isOoxmlExtension(normalized) || isLegacyOfficeExtension(normalized)
}

export function resolveMediaKind(ext: string, mimeType?: string): MediaKind | null {
  const normalizedExt = normalizeExtension(ext)
  const normalizedMime = (mimeType ?? '').trim().toLowerCase()

  if (normalizedExt === 'webm') {
    return normalizedMime.startsWith('audio/') ? 'audio' : 'video'
  }
  if (Object.hasOwn(AUDIO_MIME_BY_EXT, normalizedExt)) {
    return 'audio'
  }
  if (Object.hasOwn(VIDEO_MIME_BY_EXT, normalizedExt)) {
    return 'video'
  }
  if (normalizedMime.startsWith('audio/')) {
    return 'audio'
  }
  if (normalizedMime.startsWith('video/')) {
    return 'video'
  }
  return null
}

export function resolveMediaMimeType(ext: string, fallbackMimeType?: string): string {
  const normalizedExt = normalizeExtension(ext)
  const trimmedFallback = (fallbackMimeType ?? '').trim().toLowerCase()
  if (
    trimmedFallback &&
    trimmedFallback !== 'application/octet-stream' &&
    (trimmedFallback.startsWith('audio/') || trimmedFallback.startsWith('video/'))
  ) {
    return trimmedFallback
  }
  if (Object.hasOwn(AUDIO_MIME_BY_EXT, normalizedExt)) {
    return AUDIO_MIME_BY_EXT[normalizedExt]!
  }
  if (Object.hasOwn(VIDEO_MIME_BY_EXT, normalizedExt)) {
    return VIDEO_MIME_BY_EXT[normalizedExt]!
  }
  return trimmedFallback || 'application/octet-stream'
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '')
  if (!cleaned) return new Uint8Array(0)
  const binary = atob(cleaned)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function columnIndexToLetter(index: number): string {
  if (!Number.isFinite(index) || index < 0) return 'A'
  let n = Math.floor(index) + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

// ── Public Parsed Document Types ───────────────────────────────────────────────────

export type DocxBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list-item'; text: string; ordered: boolean; level: number }
  | { type: 'table'; rows: string[][]; truncatedRows: boolean; truncatedCols: boolean }

export interface ParsedDocxDocument {
  format: 'docx'
  blocks: DocxBlock[]
  stats: {
    paragraphs: number
    headings: number
    listItems: number
    tables: number
    words: number
  }
  truncated: boolean
}

export interface ParsedXlsxSheet {
  name: string
  rows: string[][]
  totalRows: number
  totalCols: number
  renderedRows: number
  renderedCols: number
  truncatedRows: boolean
  truncatedCols: boolean
  truncatedText?: boolean
}

export interface ParsedXlsxWorkbook {
  format: 'xlsx'
  sheets: ParsedXlsxSheet[]
  totalSheets: number
  truncatedSheets: boolean
  stats: {
    sheetCount: number
    totalRows: number
    totalCells: number
  }
}

export interface ParsedPptxSlide {
  index: number
  title: string
  blocks: string[]
  tables: string[][][]
  notes: string
}

export interface ParsedPptxPresentation {
  format: 'pptx'
  slides: ParsedPptxSlide[]
  totalSlides: number
  truncated: boolean
}

export type ParsedOfficeDocument = ParsedDocxDocument | ParsedXlsxWorkbook | ParsedPptxPresentation

export type OfficeParseFailureCode =
  | 'legacy-format'
  | 'archive-too-large'
  | 'zip-bomb'
  | 'encrypted'
  | 'malformed'
  | 'empty'
  | 'unsupported'

export type OfficeParseResult =
  | { ok: true; document: ParsedOfficeDocument }
  | { ok: false; code: OfficeParseFailureCode; message: string }

export interface OfficeParseOptions {
  maxArchiveBytes?: number
  maxEntryUncompressedBytes?: number
  maxTotalUncompressedBytes?: number
  maxEntries?: number
  maxSheets?: number
  maxSheetRows?: number
  maxSheetCols?: number
  maxSheetTextChars?: number
  maxSlides?: number
  maxDocxBlocks?: number
}

interface ResolvedParseLimits {
  maxArchiveBytes: number
  maxEntryUncompressedBytes: number
  maxTotalUncompressedBytes: number
  maxEntries: number
  maxSheets: number
  maxSheetRows: number
  maxSheetCols: number
  maxSheetTextChars: number
  maxSlides: number
  maxDocxBlocks: number
}

class OfficeParseError extends Error {
  readonly code: OfficeParseFailureCode

  constructor(code: OfficeParseFailureCode, message: string) {
    super(message)
    this.name = 'OfficeParseError'
    this.code = code
  }
}

// ── Minimal Pure-TS Zip Reader with Streaming Zip-Bomb Protection ──────────────────

interface ZipEntryMeta {
  name: string
  flags: number
  compressionMethod: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

function hasOle2Magic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < OLE2_MAGIC.length) return false
  for (let i = 0; i < OLE2_MAGIC.length; i += 1) {
    if (bytes[i] !== OLE2_MAGIC[i]) return false
  }
  return true
}

function sanitizeZipEntryPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0')) return null
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized) return null
  const parts = normalized.split('/')
  const safeParts: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') return null
    safeParts.push(part)
  }
  return safeParts.length > 0 ? safeParts.join('/') : null
}

function resolveRelativeZipPath(baseFilePath: string, target: string): string | null {
  const cleanedTarget = target.trim().replace(/\\/g, '/')
  if (!cleanedTarget || cleanedTarget.includes('\0')) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleanedTarget)) return null

  const baseParts = cleanedTarget.startsWith('/')
    ? []
    : baseFilePath.replace(/\\/g, '/').split('/').slice(0, -1)
  const targetParts = cleanedTarget.replace(/^\/+/, '').split('/')

  const out: string[] = [...baseParts]
  for (const part of targetParts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.length > 0 ? out.join('/') : null
}

function findEocdOffset(view: DataView, byteLength: number): number {
  if (byteLength < 22) return -1
  const minOffset = Math.max(0, byteLength - 22 - 65535)
  for (let offset = byteLength - 22; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) === ZIP_EOCD_SIG) {
      const commentLen = view.getUint16(offset + 20, true)
      if (offset + 22 + commentLen === byteLength) {
        return offset
      }
    }
  }
  return -1
}

class SafeZipArchive {
  private readonly bytes: Uint8Array
  private readonly view: DataView
  private readonly entriesByPath = new Map<string, ZipEntryMeta>()
  private readonly entriesByLowerPath = new Map<string, ZipEntryMeta>()
  private readonly limits: ResolvedParseLimits
  private cumulativeUncompressedBytes = 0

  constructor(bytes: Uint8Array, limits: ResolvedParseLimits) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    this.limits = limits
    this.parseCentralDirectory()
  }

  private parseCentralDirectory(): void {
    const byteLength = this.bytes.byteLength
    const eocdOffset = findEocdOffset(this.view, byteLength)
    if (eocdOffset < 0) {
      throw new OfficeParseError(
        'malformed',
        'Invalid OOXML archive: missing ZIP end-of-central-directory record.'
      )
    }

    const totalEntries = this.view.getUint16(eocdOffset + 10, true)
    const centralDirSize = this.view.getUint32(eocdOffset + 12, true)
    const centralDirOffset = this.view.getUint32(eocdOffset + 16, true)

    if (
      totalEntries === 0xffff ||
      centralDirSize === 0xffffffff ||
      centralDirOffset === 0xffffffff
    ) {
      throw new OfficeParseError('archive-too-large', 'ZIP64 archives are not supported inline.')
    }

    if (totalEntries > this.limits.maxEntries) {
      throw new OfficeParseError(
        'zip-bomb',
        `Archive contains ${totalEntries} entries, exceeding the safety limit of ${this.limits.maxEntries}.`
      )
    }

    if (centralDirOffset + centralDirSize > byteLength) {
      throw new OfficeParseError('malformed', 'Corrupted ZIP central directory bounds.')
    }

    const decoder = new TextDecoder('utf-8', { fatal: false })
    let cursor = centralDirOffset
    const cdEnd = centralDirOffset + centralDirSize

    for (let i = 0; i < totalEntries; i += 1) {
      if (cursor + 46 > cdEnd) {
        throw new OfficeParseError('malformed', 'Truncated ZIP central directory header.')
      }
      if (this.view.getUint32(cursor, true) !== ZIP_CDH_SIG) {
        throw new OfficeParseError('malformed', 'Invalid ZIP central directory signature.')
      }

      const flags = this.view.getUint16(cursor + 8, true)
      const compressionMethod = this.view.getUint16(cursor + 10, true)
      const compressedSize = this.view.getUint32(cursor + 20, true)
      const uncompressedSize = this.view.getUint32(cursor + 24, true)
      const fileNameLen = this.view.getUint16(cursor + 28, true)
      const extraLen = this.view.getUint16(cursor + 30, true)
      const commentLen = this.view.getUint16(cursor + 32, true)
      const localHeaderOffset = this.view.getUint32(cursor + 42, true)

      const nameStart = cursor + 46
      const nextCursor = nameStart + fileNameLen + extraLen + commentLen
      if (nextCursor > cdEnd) {
        throw new OfficeParseError('malformed', 'Truncated ZIP central directory entry.')
      }

      const rawName = decoder.decode(this.bytes.subarray(nameStart, nameStart + fileNameLen))
      const safeName = sanitizeZipEntryPath(rawName)
      if (safeName && !rawName.endsWith('/')) {
        const meta: ZipEntryMeta = {
          name: safeName,
          flags,
          compressionMethod,
          compressedSize,
          uncompressedSize,
          localHeaderOffset
        }
        this.entriesByPath.set(safeName, meta)
        this.entriesByLowerPath.set(safeName.toLowerCase(), meta)
      }

      cursor = nextCursor
    }
  }

  listPaths(): string[] {
    return Array.from(this.entriesByPath.keys())
  }

  getEntry(entryPath: string): ZipEntryMeta | undefined {
    const safe = sanitizeZipEntryPath(entryPath)
    if (!safe) return undefined
    return this.entriesByPath.get(safe) ?? this.entriesByLowerPath.get(safe.toLowerCase())
  }

  async readText(entryPath: string): Promise<string | null> {
    const entry = this.getEntry(entryPath)
    if (!entry) return null
    const raw = await this.readEntryBytes(entry)
    return new TextDecoder('utf-8', { fatal: false }).decode(raw)
  }

  private async readEntryBytes(entry: ZipEntryMeta): Promise<Uint8Array> {
    if ((entry.flags & 0x0001) !== 0) {
      throw new OfficeParseError(
        'encrypted',
        'Password-protected Office archives cannot be previewed inline.'
      )
    }

    if (entry.uncompressedSize > this.limits.maxEntryUncompressedBytes) {
      throw new OfficeParseError(
        'zip-bomb',
        `Entry "${entry.name}" exceeds the ${Math.round(this.limits.maxEntryUncompressedBytes / (1024 * 1024))} MB safety cap.`
      )
    }

    if (
      this.cumulativeUncompressedBytes + entry.uncompressedSize >
      this.limits.maxTotalUncompressedBytes
    ) {
      throw new OfficeParseError('zip-bomb', 'Total decompressed XML size exceeds the safety cap.')
    }

    const lfh = entry.localHeaderOffset
    if (lfh + 30 > this.bytes.byteLength || this.view.getUint32(lfh, true) !== ZIP_LFH_SIG) {
      throw new OfficeParseError('malformed', `Corrupted local file header for "${entry.name}".`)
    }

    const localNameLen = this.view.getUint16(lfh + 26, true)
    const localExtraLen = this.view.getUint16(lfh + 28, true)
    const dataStart = lfh + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + entry.compressedSize
    if (dataStart > this.bytes.byteLength || dataEnd > this.bytes.byteLength) {
      throw new OfficeParseError('malformed', `Truncated compressed payload for "${entry.name}".`)
    }

    const compressedSlice = this.bytes.subarray(dataStart, dataEnd)

    if (entry.compressionMethod === 0) {
      if (
        compressedSlice.byteLength > this.limits.maxEntryUncompressedBytes ||
        this.cumulativeUncompressedBytes + compressedSlice.byteLength >
          this.limits.maxTotalUncompressedBytes
      ) {
        throw new OfficeParseError(
          'zip-bomb',
          `Entry "${entry.name}" exceeds decompression limits.`
        )
      }
      this.cumulativeUncompressedBytes += compressedSlice.byteLength
      return compressedSlice
    }

    if (entry.compressionMethod !== 8) {
      throw new OfficeParseError(
        'malformed',
        `Unsupported ZIP compression method (${entry.compressionMethod}) for "${entry.name}".`
      )
    }

    const inflated = await inflateRawBounded(
      compressedSlice,
      this.limits.maxEntryUncompressedBytes,
      this.limits.maxTotalUncompressedBytes - this.cumulativeUncompressedBytes,
      entry.name
    )
    this.cumulativeUncompressedBytes += inflated.byteLength
    return inflated
  }
}

async function inflateRawBounded(
  compressed: Uint8Array,
  maxEntryBytes: number,
  remainingTotalBytes: number,
  entryName: string
): Promise<Uint8Array> {
  const effectiveCap = Math.min(maxEntryBytes, Math.max(0, remainingTotalBytes))
  if (typeof DecompressionStream !== 'function') {
    throw new OfficeParseError(
      'unsupported',
      'Browser DecompressionStream API is unavailable in this runtime.'
    )
  }

  const stream = new DecompressionStream('deflate-raw')
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()

  let abortedForLimit = false
  let writeError: unknown = null

  const pumpWrite = (async () => {
    try {
      for (let offset = 0; offset < compressed.byteLength; offset += DEFLATE_WRITE_CHUNK_BYTES) {
        if (abortedForLimit) return
        const chunk = new Uint8Array(
          compressed.subarray(
            offset,
            Math.min(compressed.byteLength, offset + DEFLATE_WRITE_CHUNK_BYTES)
          )
        )
        await writer.write(chunk)
      }
      if (!abortedForLimit) {
        await writer.close()
      }
    } catch (err) {
      if (!abortedForLimit) {
        writeError = err
      }
    }
  })()

  const chunks: Uint8Array[] = []
  let totalLength = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue

      totalLength += value.byteLength
      if (totalLength > effectiveCap) {
        abortedForLimit = true
        await Promise.allSettled([reader.cancel(), writer.abort()])
        await pumpWrite
        throw new OfficeParseError(
          'zip-bomb',
          `Decompressed entry "${entryName}" exceeded safety size limit.`
        )
      }
      chunks.push(value)
    }

    await pumpWrite
    if (writeError) {
      throw writeError
    }
  } catch (err) {
    if (err instanceof OfficeParseError) throw err
    abortedForLimit = true
    await Promise.allSettled([reader.cancel(), writer.abort(), pumpWrite])
    throw new OfficeParseError('malformed', `Failed to decompress "${entryName}".`)
  }

  const out = new Uint8Array(totalLength)
  let pos = 0
  for (const chunk of chunks) {
    out.set(chunk, pos)
    pos += chunk.byteLength
  }
  return out
}

// ── Zero-XXE Pure-TS XML Tree Parser ───────────────────────────────────────────────

interface XmlNode {
  tag: string
  localName: string
  attrs: Record<string, string>
  children: Array<XmlNode | string>
}

function localNameOf(tag: string): string {
  const colonIdx = tag.indexOf(':')
  return colonIdx >= 0 ? tag.slice(colonIdx + 1) : tag
}

function isValidXmlCodePoint(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  )
}

function decodeXmlEntitiesSinglePass(raw: string): string {
  if (!raw.includes('&')) return raw
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, token: string) => {
    switch (token) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default: {
        const cp =
          token.startsWith('#x') || token.startsWith('#X')
            ? Number.parseInt(token.slice(2), 16)
            : Number.parseInt(token.slice(1), 10)
        if (!Number.isFinite(cp) || !isValidXmlCodePoint(cp)) return match
        try {
          return String.fromCodePoint(cp)
        } catch {
          return match
        }
      }
    }
  })
}

function parseAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match: RegExpExecArray | null
  while ((match = attrRe.exec(attrSource)) !== null) {
    const key = match[1]!
    const rawVal = match[2] ?? match[3] ?? ''
    attrs[key] = decodeXmlEntitiesSinglePass(rawVal)
  }
  return attrs
}

function skipDoctypeDeclaration(xml: string, start: number): number {
  let i = start + 9 // past '<!DOCTYPE'
  let bracketDepth = 0
  let quote: string | null = null
  while (i < xml.length) {
    const ch = xml[i]!
    if (quote) {
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      i += 1
      continue
    }
    if (ch === '[') {
      bracketDepth += 1
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
    } else if (ch === '>' && bracketDepth === 0) {
      return i + 1
    }
    i += 1
  }
  return xml.length
}

function parseXmlSafe(xmlInput: string): XmlNode {
  const xml = xmlInput.charCodeAt(0) === 0xfeff ? xmlInput.slice(1) : xmlInput
  const root: XmlNode = { tag: '#root', localName: '#root', attrs: {}, children: [] }
  const stack: XmlNode[] = [root]
  let nodeCount = 0
  let i = 0
  const len = xml.length

  while (i < len) {
    const lt = xml.indexOf('<', i)
    if (lt < 0) {
      const tail = xml.slice(i)
      if (tail) {
        stack[stack.length - 1]!.children.push(decodeXmlEntitiesSinglePass(tail))
      }
      break
    }

    if (lt > i) {
      const textChunk = xml.slice(i, lt)
      stack[stack.length - 1]!.children.push(decodeXmlEntitiesSinglePass(textChunk))
    }

    // Comment <!-- ... -->
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4)
      i = end < 0 ? len : end + 3
      continue
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9)
      const cdata = end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end)
      if (cdata) {
        stack[stack.length - 1]!.children.push(cdata)
      }
      i = end < 0 ? len : end + 3
      continue
    }

    // Processing instruction <? ... ?>
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2)
      i = end < 0 ? len : end + 2
      continue
    }

    // DOCTYPE / ENTITY / declaration — intentionally stripped without entity expansion (zero XXE)
    if (xml.startsWith('<!DOCTYPE', lt) || xml.startsWith('<!doctype', lt)) {
      i = skipDoctypeDeclaration(xml, lt)
      continue
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2)
      i = end < 0 ? len : end + 1
      continue
    }

    // Find closing '>' outside quoted attribute values
    let gt = lt + 1
    let quote: string | null = null
    while (gt < len) {
      const ch = xml[gt]!
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      gt += 1
    }
    if (gt >= len) break

    const rawTag = xml.slice(lt + 1, gt).trim()
    i = gt + 1
    if (!rawTag) continue

    // Closing tag </...>
    if (rawTag.startsWith('/')) {
      const closingLocal = localNameOf(rawTag.slice(1).trim())
      for (let s = stack.length - 1; s >= 1; s -= 1) {
        if (stack[s]!.localName === closingLocal) {
          stack.length = s
          break
        }
      }
      continue
    }

    const selfClosing = rawTag.endsWith('/')
    const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag
    const spaceMatch = /^([A-Za-z_][\w:.-]*)([\s\S]*)$/.exec(body)
    if (!spaceMatch) continue

    nodeCount += 1
    if (nodeCount > MAX_XML_NODES) {
      throw new OfficeParseError('zip-bomb', 'XML node count exceeded the safety cap.')
    }

    const tagName = spaceMatch[1]!
    const attrPart = spaceMatch[2] ?? ''
    const node: XmlNode = {
      tag: tagName,
      localName: localNameOf(tagName),
      attrs: attrPart.trim() ? parseAttributes(attrPart) : {},
      children: []
    }

    stack[stack.length - 1]!.children.push(node)

    if (!selfClosing) {
      if (stack.length >= MAX_XML_DEPTH) {
        throw new OfficeParseError('malformed', 'XML nesting depth exceeded safety cap.')
      }
      stack.push(node)
    }
  }

  return root
}

function childElements(node: XmlNode, localName?: string): XmlNode[] {
  const out: XmlNode[] = []
  for (const child of node.children) {
    if (typeof child === 'string') continue
    if (!localName || child.localName === localName) {
      out.push(child)
    }
  }
  return out
}

function firstChildElement(node: XmlNode, localName: string): XmlNode | undefined {
  for (const child of node.children) {
    if (typeof child !== 'string' && child.localName === localName) {
      return child
    }
  }
  return undefined
}

function findDescendants(
  node: XmlNode,
  localName: string,
  skipTags?: ReadonlySet<string>
): XmlNode[] {
  const out: XmlNode[] = []
  const stack: XmlNode[] = [...childElements(node)].reverse()
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (skipTags?.has(cur.localName)) continue
    if (cur.localName === localName) {
      out.push(cur)
    }
    const kids = childElements(cur)
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      stack.push(kids[i]!)
    }
  }
  return out
}

const RELATIONSHIPS_NS_RE =
  /^https?:\/\/(?:schemas\.openxmlformats\.org|purl\.oclc\.org\/ooxml)\/officeDocument\/(?:2006\/)?relationships$/i

function collectRelationshipPrefixes(node: XmlNode, out: Set<string>): void {
  for (const [key, value] of Object.entries(node.attrs)) {
    if (key.startsWith('xmlns:') && RELATIONSHIPS_NS_RE.test(value.trim())) {
      out.add(key.slice('xmlns:'.length))
    }
  }
}

function getRelationshipIdAttr(node: XmlNode, docRoot?: XmlNode): string | undefined {
  const prefixes = new Set<string>(['r'])
  if (docRoot) {
    for (const child of childElements(docRoot)) {
      collectRelationshipPrefixes(child, prefixes)
    }
  }
  collectRelationshipPrefixes(node, prefixes)
  for (const prefix of prefixes) {
    const qualified = `${prefix}:id`
    if (Object.hasOwn(node.attrs, qualified)) return node.attrs[qualified]
  }
  for (const [key, value] of Object.entries(node.attrs)) {
    const colonIdx = key.indexOf(':')
    if (colonIdx > 0 && key.slice(colonIdx + 1) === 'id') {
      return value
    }
  }
  return undefined
}

function getAttr(node: XmlNode, localName: string): string | undefined {
  if (Object.hasOwn(node.attrs, localName)) return node.attrs[localName]
  for (const [key, value] of Object.entries(node.attrs)) {
    if (localNameOf(key) === localName) return value
  }
  return undefined
}

function textContentOf(node: XmlNode): string {
  let out = ''
  for (const child of node.children) {
    if (typeof child === 'string') {
      out += child
    } else {
      out += textContentOf(child)
    }
  }
  return out
}

function parseRelationships(relsXml: string | null): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>()
  if (!relsXml) return map
  const root = parseXmlSafe(relsXml)
  for (const rel of findDescendants(root, 'Relationship')) {
    const id = getAttr(rel, 'Id')
    const target = getAttr(rel, 'Target')
    const type = getAttr(rel, 'Type') ?? ''
    const targetMode = (getAttr(rel, 'TargetMode') ?? '').toLowerCase()
    if (!id || !target || targetMode === 'external') continue
    map.set(id, { target, type })
  }
  return map
}

function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  const cjkMatches = trimmed.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g)
  const cjkCount = cjkMatches ? cjkMatches.length : 0
  const nonCjk = trimmed
    .replace(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g, ' ')
    .trim()
  const latinWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0
  return cjkCount + latinWords
}

// ── DOCX Extractor ─────────────────────────────────────────────────────────────────

const DOCX_SKIP_RUN_CONTAINERS = new Set(['del', 'instrText', 'moveFrom', 'proofErr'])

function extractDocxParagraphText(pNode: XmlNode): string {
  let out = ''
  const walk = (node: XmlNode): void => {
    for (const child of node.children) {
      if (typeof child === 'string') continue
      if (DOCX_SKIP_RUN_CONTAINERS.has(child.localName)) continue
      if (child.localName === 't' || child.localName === 'delText') {
        if (child.localName === 't') out += textContentOf(child)
        continue
      }
      if (child.localName === 'tab') {
        out += '\t'
        continue
      }
      if (child.localName === 'br' || child.localName === 'cr') {
        out += '\n'
        continue
      }
      if (child.localName === 'pPr' || child.localName === 'rPr') {
        continue
      }
      walk(child)
    }
  }
  walk(pNode)
  return out.replace(/\r\n/g, '\n').trim()
}

function detectDocxHeadingLevel(pPr: XmlNode | undefined): (1 | 2 | 3 | 4 | 5 | 6) | null {
  if (!pPr) return null
  const pStyle = firstChildElement(pPr, 'pStyle')
  const styleVal = (pStyle ? getAttr(pStyle, 'val') : undefined)?.trim() ?? ''
  if (styleVal) {
    if (/^title$/i.test(styleVal)) return 1
    if (/^subtitle$/i.test(styleVal)) return 2
    const m = /^(?:heading|标题|h)\s*([1-6])$/i.exec(styleVal) ?? /^([1-6])$/.exec(styleVal)
    if (m) {
      const lvl = Number.parseInt(m[1]!, 10)
      if (lvl >= 1 && lvl <= 6) return lvl as 1 | 2 | 3 | 4 | 5 | 6
    }
  }
  const outlineLvl = firstChildElement(pPr, 'outlineLvl')
  const outlineVal = outlineLvl ? getAttr(outlineLvl, 'val') : undefined
  if (outlineVal !== undefined && /^\d+$/.test(outlineVal)) {
    const lvl = Number.parseInt(outlineVal, 10) + 1
    if (lvl >= 1 && lvl <= 6) return lvl as 1 | 2 | 3 | 4 | 5 | 6
  }
  return null
}

function parseDocxNumberingFormats(numberingXml: string | null): Map<string, boolean> {
  // Maps `${numId}:${ilvl}` -> true when ordered (decimal/letter/roman), false when bullet.
  const orderedMap = new Map<string, boolean>()
  if (!numberingXml) return orderedMap

  const root = parseXmlSafe(numberingXml)
  const abstractFormats = new Map<string, Map<string, boolean>>()

  for (const abs of findDescendants(root, 'abstractNum')) {
    const absId = getAttr(abs, 'abstractNumId')
    if (!absId) continue
    const lvlMap = new Map<string, boolean>()
    for (const lvl of childElements(abs, 'lvl')) {
      const ilvl = getAttr(lvl, 'ilvl') ?? '0'
      const numFmtNode = firstChildElement(lvl, 'numFmt')
      const fmt = (numFmtNode ? getAttr(numFmtNode, 'val') : 'bullet')?.toLowerCase() ?? 'bullet'
      lvlMap.set(ilvl, fmt !== 'bullet' && fmt !== 'none')
    }
    abstractFormats.set(absId, lvlMap)
  }

  for (const num of findDescendants(root, 'num')) {
    const numId = getAttr(num, 'numId')
    const absRef = firstChildElement(num, 'abstractNumId')
    const absId = absRef ? getAttr(absRef, 'val') : undefined
    if (!numId || !absId) continue
    const lvlMap = abstractFormats.get(absId)
    if (!lvlMap) continue
    for (const [ilvl, isOrdered] of lvlMap.entries()) {
      orderedMap.set(`${numId}:${ilvl}`, isOrdered)
    }
  }

  return orderedMap
}

async function parseDocxArchive(
  zip: SafeZipArchive,
  limits: ResolvedParseLimits
): Promise<ParsedDocxDocument> {
  const rootRels = parseRelationships(await zip.readText('_rels/.rels'))
  let documentPath = 'word/document.xml'
  for (const rel of rootRels.values()) {
    if (rel.type.toLowerCase().includes('officedocument')) {
      const resolved = resolveRelativeZipPath('', rel.target)
      if (resolved && zip.getEntry(resolved)) {
        documentPath = resolved
        break
      }
    }
  }

  const docXml = await zip.readText(documentPath)
  if (!docXml) {
    throw new OfficeParseError('malformed', 'DOCX archive is missing word/document.xml.')
  }

  const numberingXml = await zip.readText('word/numbering.xml')
  const numberingOrdered = parseDocxNumberingFormats(numberingXml)

  const docRoot = parseXmlSafe(docXml)
  const body = findDescendants(docRoot, 'body')[0] ?? docRoot

  const blocks: DocxBlock[] = []
  let headings = 0
  let paragraphs = 0
  let listItems = 0
  let tables = 0
  let words = 0
  let truncated = false

  const bodyBlocks: XmlNode[] = []
  const collectDocxBodyBlocks = (container: XmlNode, depth: number): void => {
    if (depth > 16) return
    for (const child of childElements(container)) {
      if (child.localName === 'p' || child.localName === 'tbl') {
        bodyBlocks.push(child)
      } else if (child.localName === 'sdt') {
        const sdtContent = firstChildElement(child, 'sdtContent')
        if (sdtContent) {
          collectDocxBodyBlocks(sdtContent, depth + 1)
        }
      }
    }
  }
  collectDocxBodyBlocks(body, 0)

  for (const child of bodyBlocks) {
    if (blocks.length >= limits.maxDocxBlocks) {
      truncated = true
      break
    }

    if (child.localName === 'p') {
      const text = extractDocxParagraphText(child)
      if (!text) continue
      const pPr = firstChildElement(child, 'pPr')
      const headingLevel = detectDocxHeadingLevel(pPr)
      const numPr = pPr ? firstChildElement(pPr, 'numPr') : undefined

      if (headingLevel !== null) {
        blocks.push({ type: 'heading', level: headingLevel, text })
        headings += 1
      } else if (numPr) {
        const ilvlNode = firstChildElement(numPr, 'ilvl')
        const numIdNode = firstChildElement(numPr, 'numId')
        const ilvlStr = (ilvlNode ? getAttr(ilvlNode, 'val') : '0') ?? '0'
        const numId = numIdNode ? getAttr(numIdNode, 'val') : undefined
        const level = Math.max(0, Math.min(5, Number.parseInt(ilvlStr, 10) || 0))
        const ordered = numId ? (numberingOrdered.get(`${numId}:${ilvlStr}`) ?? false) : false
        blocks.push({ type: 'list-item', text, ordered, level })
        listItems += 1
      } else {
        blocks.push({ type: 'paragraph', text })
        paragraphs += 1
      }
      words += countWords(text)
      continue
    }

    if (child.localName === 'tbl') {
      const trNodes = childElements(child, 'tr')
      const rows: string[][] = []
      let truncatedRows = false
      let truncatedCols = false

      for (let rIdx = 0; rIdx < trNodes.length; rIdx += 1) {
        if (rIdx >= limits.maxSheetRows) {
          truncatedRows = true
          break
        }
        const tcNodes = childElements(trNodes[rIdx]!, 'tc')
        const rowCells: string[] = []
        for (let cIdx = 0; cIdx < tcNodes.length; cIdx += 1) {
          if (cIdx >= limits.maxSheetCols) {
            truncatedCols = true
            break
          }
          const cellParagraphs = findDescendants(tcNodes[cIdx]!, 'p')
            .map((p) => extractDocxParagraphText(p))
            .filter(Boolean)
          const cellText = cellParagraphs.join('\n')
          rowCells.push(cellText)
          words += countWords(cellText)
        }
        if (rowCells.length > 0) {
          rows.push(rowCells)
        }
      }

      if (rows.length > 0) {
        const maxWidth = rows.reduce((acc, row) => Math.max(acc, row.length), 0)
        for (const row of rows) {
          while (row.length < maxWidth) row.push('')
        }
        blocks.push({ type: 'table', rows, truncatedRows, truncatedCols })
        tables += 1
      }
    }
  }

  return {
    format: 'docx',
    blocks,
    stats: { paragraphs, headings, listItems, tables, words },
    truncated
  }
}

// ── XLSX Extractor ─────────────────────────────────────────────────────────────────

function parseCellColumnIndex(cellRef: string): number | null {
  const match = /^([A-Za-z]+)\d*$/.exec(cellRef.trim())
  if (!match) return null
  const letters = match[1]!.toUpperCase()
  let col = 0
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64)
  }
  return col - 1
}

const XLSX_SKIP_PHONETIC_TAGS = new Set(['rPh'])

function parseSharedStrings(sharedStringsXml: string | null): string[] {
  if (!sharedStringsXml) return []
  const root = parseXmlSafe(sharedStringsXml)
  const out: string[] = []
  for (const si of findDescendants(root, 'si')) {
    const tNodes = findDescendants(si, 't', XLSX_SKIP_PHONETIC_TAGS)
    out.push(tNodes.map((t) => textContentOf(t)).join(''))
  }
  return out
}

function extractXlsxCellValue(cell: XmlNode, sharedStrings: readonly string[]): string {
  const type = (getAttr(cell, 't') ?? '').trim()
  if (type === 'inlineStr') {
    const isNode = firstChildElement(cell, 'is')
    if (!isNode) return ''
    return findDescendants(isNode, 't', XLSX_SKIP_PHONETIC_TAGS)
      .map((t) => textContentOf(t))
      .join('')
  }
  const vNode = firstChildElement(cell, 'v')
  const rawV = vNode ? textContentOf(vNode) : ''
  if (type === 's') {
    const idx = Number.parseInt(rawV.trim(), 10)
    return Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : ''
  }
  if (type === 'b') {
    return rawV.trim() === '1' ? 'TRUE' : 'FALSE'
  }
  if (rawV !== '') {
    return rawV
  }
  const fNode = firstChildElement(cell, 'f')
  if (fNode) {
    const formula = textContentOf(fNode).trim()
    return formula ? `=${formula}` : ''
  }
  return ''
}

function parseXlsxSheet(
  name: string,
  sheetXml: string,
  sharedStrings: readonly string[],
  limits: ResolvedParseLimits
): ParsedXlsxSheet {
  const root = parseXmlSafe(sheetXml)
  const sheetData = findDescendants(root, 'sheetData')[0]
  if (!sheetData) {
    return {
      name,
      rows: [],
      totalRows: 0,
      totalCols: 0,
      renderedRows: 0,
      renderedCols: 0,
      truncatedRows: false,
      truncatedCols: false
    }
  }

  const rowNodes = childElements(sheetData, 'row')
  const sparseRows = new Map<number, Map<number, string>>()
  let maxSeenRow = -1
  let maxSeenCol = -1
  let maxRenderedRow = -1
  let maxRenderedCol = -1
  let truncatedRows = false
  let truncatedCols = false
  let truncatedText = false
  let materializedTextChars = 0
  let fallbackRowIdx = 0

  for (const rowNode of rowNodes) {
    const rAttr = getAttr(rowNode, 'r')
    const rowIdx =
      rAttr && /^\d+$/.test(rAttr) ? Math.max(0, Number.parseInt(rAttr, 10) - 1) : fallbackRowIdx
    fallbackRowIdx = rowIdx + 1

    const cellNodes = childElements(rowNode, 'c')
    let fallbackColIdx = 0

    for (const cellNode of cellNodes) {
      const refAttr = getAttr(cellNode, 'r')
      const parsedCol = refAttr ? parseCellColumnIndex(refAttr) : null
      const colIdx = parsedCol !== null ? parsedCol : fallbackColIdx
      fallbackColIdx = colIdx + 1

      const val = extractXlsxCellValue(cellNode, sharedStrings)
      if (val === '') continue

      if (rowIdx > maxSeenRow) maxSeenRow = rowIdx
      if (colIdx > maxSeenCol) maxSeenCol = colIdx

      const rowOutOfBounds = rowIdx >= limits.maxSheetRows
      const colOutOfBounds = colIdx >= limits.maxSheetCols
      if (rowOutOfBounds) truncatedRows = true
      if (colOutOfBounds) truncatedCols = true
      if (rowOutOfBounds || colOutOfBounds) continue

      let cellValue = val
      const remainingChars = limits.maxSheetTextChars - materializedTextChars
      if (remainingChars <= 0) {
        truncatedText = true
        continue
      }
      if (cellValue.length > remainingChars) {
        cellValue =
          remainingChars > 1
            ? `${cellValue.slice(0, remainingChars - 1)}…`
            : cellValue.slice(0, remainingChars)
        truncatedText = true
      }
      materializedTextChars += cellValue.length

      let rowMap = sparseRows.get(rowIdx)
      if (!rowMap) {
        rowMap = new Map<number, string>()
        sparseRows.set(rowIdx, rowMap)
      }
      rowMap.set(colIdx, cellValue)
      if (rowIdx > maxRenderedRow) maxRenderedRow = rowIdx
      if (colIdx > maxRenderedCol) maxRenderedCol = colIdx
    }
  }

  const totalRows = maxSeenRow >= 0 ? maxSeenRow + 1 : 0
  const totalCols = maxSeenCol >= 0 ? maxSeenCol + 1 : 0
  const renderedRowsCount = maxRenderedRow >= 0 ? maxRenderedRow + 1 : 0
  const renderedColsCount = maxRenderedCol >= 0 ? maxRenderedCol + 1 : 0

  const rows: string[][] = []
  for (let r = 0; r < renderedRowsCount; r += 1) {
    const rowMap = sparseRows.get(r)
    const denseRow = new Array<string>(renderedColsCount).fill('')
    if (rowMap) {
      for (const [c, val] of rowMap.entries()) {
        denseRow[c] = val
      }
    }
    rows.push(denseRow)
  }

  return {
    name,
    rows,
    totalRows,
    totalCols,
    renderedRows: renderedRowsCount,
    renderedCols: renderedColsCount,
    truncatedRows,
    truncatedCols,
    ...(truncatedText ? { truncatedText: true } : {})
  }
}

async function parseXlsxArchive(
  zip: SafeZipArchive,
  limits: ResolvedParseLimits
): Promise<ParsedXlsxWorkbook> {
  const sharedStrings = parseSharedStrings(await zip.readText('xl/sharedStrings.xml'))
  const workbookXml = await zip.readText('xl/workbook.xml')
  const workbookRels = parseRelationships(await zip.readText('xl/_rels/workbook.xml.rels'))

  const sheetSpecs: Array<{ name: string; path: string }> = []

  if (workbookXml) {
    const wbRoot = parseXmlSafe(workbookXml)
    const sheetNodes = findDescendants(wbRoot, 'sheet')
    for (let i = 0; i < sheetNodes.length; i += 1) {
      const sheetNode = sheetNodes[i]!
      const name = getAttr(sheetNode, 'name')?.trim() || `Sheet ${i + 1}`
      const relId = getRelationshipIdAttr(sheetNode, wbRoot) ?? getAttr(sheetNode, 'id')
      const rel = relId ? workbookRels.get(relId) : undefined
      let resolvedPath: string | null = null
      if (rel) {
        resolvedPath = resolveRelativeZipPath('xl/workbook.xml', rel.target)
      }
      if (!resolvedPath || !zip.getEntry(resolvedPath)) {
        const fallback = `xl/worksheets/sheet${i + 1}.xml`
        if (zip.getEntry(fallback)) {
          resolvedPath = fallback
        }
      }
      if (resolvedPath && zip.getEntry(resolvedPath)) {
        sheetSpecs.push({ name, path: resolvedPath })
      }
    }
  }

  if (sheetSpecs.length === 0) {
    const discovered = zip
      .listPaths()
      .map((entryPath) => {
        const match = /^xl\/worksheets\/sheet(\d+)\.xml$/i.exec(entryPath)
        return match ? { path: entryPath, num: Number.parseInt(match[1]!, 10) } : null
      })
      .filter((item): item is { path: string; num: number } => item !== null)
      .sort((a, b) => a.num - b.num)

    for (const item of discovered) {
      sheetSpecs.push({ name: `Sheet ${item.num}`, path: item.path })
    }
  }

  if (sheetSpecs.length === 0) {
    throw new OfficeParseError('malformed', 'XLSX archive contains no readable worksheets.')
  }

  const totalSheets = sheetSpecs.length
  const truncatedSheets = totalSheets > limits.maxSheets
  const limitedSpecs = sheetSpecs.slice(0, limits.maxSheets)

  const sheets: ParsedXlsxSheet[] = []
  let totalRows = 0
  let totalCells = 0

  for (const spec of limitedSpecs) {
    const sheetXml = await zip.readText(spec.path)
    if (!sheetXml) continue
    const parsed = parseXlsxSheet(spec.name, sheetXml, sharedStrings, limits)
    sheets.push(parsed)
    totalRows += parsed.totalRows
    totalCells += parsed.renderedRows * parsed.renderedCols
  }

  return {
    format: 'xlsx',
    sheets,
    totalSheets,
    truncatedSheets,
    stats: {
      sheetCount: sheets.length,
      totalRows,
      totalCells
    }
  }
}

// ── PPTX Extractor ─────────────────────────────────────────────────────────────────

function extractDrawingParagraphs(container: XmlNode): string[] {
  const out: string[] = []
  for (const pNode of findDescendants(container, 'p')) {
    let text = ''
    const walk = (node: XmlNode): void => {
      for (const child of node.children) {
        if (typeof child === 'string') continue
        if (child.localName === 't') {
          text += textContentOf(child)
        } else if (child.localName === 'br') {
          text += '\n'
        } else if (
          child.localName !== 'pPr' &&
          child.localName !== 'rPr' &&
          child.localName !== 'endParaRPr'
        ) {
          walk(child)
        }
      }
    }
    walk(pNode)
    const cleaned = text.replace(/\r\n/g, '\n').trim()
    if (cleaned) out.push(cleaned)
  }
  return out
}

function getShapePlaceholderType(spNode: XmlNode): string {
  const nvSpPr = firstChildElement(spNode, 'nvSpPr')
  const nvPr = nvSpPr ? firstChildElement(nvSpPr, 'nvPr') : undefined
  const ph = nvPr ? firstChildElement(nvPr, 'ph') : undefined
  return (ph ? getAttr(ph, 'type') : '')?.trim().toLowerCase() ?? ''
}

function extractPptxSlideTables(slideRoot: XmlNode, limits: ResolvedParseLimits): string[][][] {
  const tables: string[][][] = []
  for (const tblNode of findDescendants(slideRoot, 'tbl')) {
    const trNodes = childElements(tblNode, 'tr').slice(0, limits.maxSheetRows)
    const rows: string[][] = []
    for (const tr of trNodes) {
      const tcNodes = childElements(tr, 'tc').slice(0, limits.maxSheetCols)
      const row = tcNodes.map((tc) => extractDrawingParagraphs(tc).join('\n'))
      if (row.length > 0) rows.push(row)
    }
    if (rows.length > 0) tables.push(rows)
  }
  return tables
}

function extractNotesText(notesXml: string | null): string {
  if (!notesXml) return ''
  const root = parseXmlSafe(notesXml)
  const parts: string[] = []
  for (const sp of findDescendants(root, 'sp')) {
    const phType = getShapePlaceholderType(sp)
    if (phType === 'sldnum' || phType === 'hdr' || phType === 'ftr' || phType === 'dt') continue
    const txBody = firstChildElement(sp, 'txBody')
    if (!txBody) continue
    const paragraphs = extractDrawingParagraphs(txBody)
    if (paragraphs.length > 0) {
      parts.push(paragraphs.join('\n'))
    }
  }
  return parts.join('\n\n').trim()
}

async function parsePptxArchive(
  zip: SafeZipArchive,
  limits: ResolvedParseLimits
): Promise<ParsedPptxPresentation> {
  const slidePaths: string[] = []

  const presXml = await zip.readText('ppt/presentation.xml')
  const presRels = parseRelationships(await zip.readText('ppt/_rels/presentation.xml.rels'))

  if (presXml) {
    const presRoot = parseXmlSafe(presXml)
    for (const sldId of findDescendants(presRoot, 'sldId')) {
      const relId = getRelationshipIdAttr(sldId, presRoot)
      const rel = relId ? presRels.get(relId) : undefined
      if (!rel) continue
      const resolved = resolveRelativeZipPath('ppt/presentation.xml', rel.target)
      if (resolved && zip.getEntry(resolved) && !slidePaths.includes(resolved)) {
        slidePaths.push(resolved)
      }
    }
  }

  if (slidePaths.length === 0) {
    const discovered = zip
      .listPaths()
      .map((entryPath) => {
        const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(entryPath)
        return match ? { path: entryPath, num: Number.parseInt(match[1]!, 10) } : null
      })
      .filter((item): item is { path: string; num: number } => item !== null)
      .sort((a, b) => a.num - b.num)
    for (const item of discovered) {
      slidePaths.push(item.path)
    }
  }

  if (slidePaths.length === 0) {
    throw new OfficeParseError('malformed', 'PPTX archive contains no readable slides.')
  }

  const totalSlides = slidePaths.length
  const truncated = totalSlides > limits.maxSlides
  const limitedPaths = slidePaths.slice(0, limits.maxSlides)
  const slides: ParsedPptxSlide[] = []

  for (let i = 0; i < limitedPaths.length; i += 1) {
    const slidePath = limitedPaths[i]!
    const slideXml = await zip.readText(slidePath)
    if (!slideXml) continue

    const slideRoot = parseXmlSafe(slideXml)
    let title = ''
    const blocks: string[] = []

    for (const sp of findDescendants(slideRoot, 'sp')) {
      const phType = getShapePlaceholderType(sp)
      if (phType === 'sldnum') continue
      const txBody = firstChildElement(sp, 'txBody')
      if (!txBody) continue
      const paragraphs = extractDrawingParagraphs(txBody)
      if (paragraphs.length === 0) continue

      if (!title && (phType === 'title' || phType === 'ctrtitle')) {
        title = paragraphs.join(' ')
      } else {
        blocks.push(...paragraphs)
      }
    }

    if (!title && blocks.length > 0) {
      const candidate = blocks[0]!
      if (candidate.length <= 140 && !candidate.includes('\n')) {
        title = blocks.shift()!
      }
    }

    const tables = extractPptxSlideTables(slideRoot, limits)

    // Locate speaker notes via slide relationships (never guess by filename number).
    let notes = ''
    const slideBase = slidePath.split('/').pop() ?? ''
    const slideDir = slidePath.includes('/') ? slidePath.slice(0, slidePath.lastIndexOf('/')) : ''
    const slideRelsPath = slideDir
      ? `${slideDir}/_rels/${slideBase}.rels`
      : `_rels/${slideBase}.rels`
    const slideRels = parseRelationships(await zip.readText(slideRelsPath))
    let notesPath: string | null = null
    for (const rel of slideRels.values()) {
      if (rel.type.toLowerCase().includes('notesslide') || /notesslide/i.test(rel.target)) {
        const resolved = resolveRelativeZipPath(slidePath, rel.target)
        if (resolved && zip.getEntry(resolved)) {
          notesPath = resolved
          break
        }
      }
    }
    if (notesPath) {
      notes = extractNotesText(await zip.readText(notesPath))
    }

    slides.push({
      index: i + 1,
      title,
      blocks,
      tables,
      notes
    })
  }

  return {
    format: 'pptx',
    slides,
    totalSlides,
    truncated
  }
}

// ── Public Entry Point ─────────────────────────────────────────────────────────────

export async function parseOfficeDocument(
  bytes: Uint8Array,
  ext: string,
  options: OfficeParseOptions = {}
): Promise<OfficeParseResult> {
  const normalizedExt = normalizeExtension(ext)

  if (isLegacyOfficeExtension(normalizedExt)) {
    return {
      ok: false,
      code: 'legacy-format',
      message: `Legacy binary .${normalizedExt} format cannot be previewed inline. Convert to .${normalizedExt}x or open externally.`
    }
  }

  if (!isOoxmlExtension(normalizedExt)) {
    return {
      ok: false,
      code: 'unsupported',
      message: `Unsupported Office document extension ".${normalizedExt || 'unknown'}".`
    }
  }

  const limits: ResolvedParseLimits = {
    maxArchiveBytes: options.maxArchiveBytes ?? OFFICE_MAX_ARCHIVE_BYTES,
    maxEntryUncompressedBytes:
      options.maxEntryUncompressedBytes ?? OFFICE_MAX_ENTRY_UNCOMPRESSED_BYTES,
    maxTotalUncompressedBytes:
      options.maxTotalUncompressedBytes ?? OFFICE_MAX_TOTAL_UNCOMPRESSED_BYTES,
    maxEntries: options.maxEntries ?? OFFICE_MAX_ENTRIES,
    maxSheets: options.maxSheets ?? OFFICE_MAX_SHEETS,
    maxSheetRows: options.maxSheetRows ?? OFFICE_MAX_SHEET_ROWS,
    maxSheetCols: options.maxSheetCols ?? OFFICE_MAX_SHEET_COLS,
    maxSheetTextChars: options.maxSheetTextChars ?? OFFICE_MAX_SHEET_TEXT_CHARS,
    maxSlides: options.maxSlides ?? OFFICE_MAX_SLIDES,
    maxDocxBlocks: options.maxDocxBlocks ?? OFFICE_MAX_DOCX_BLOCKS
  }

  if (bytes.byteLength === 0) {
    return {
      ok: false,
      code: 'empty',
      message: 'Document file is empty.'
    }
  }

  if (bytes.byteLength > limits.maxArchiveBytes) {
    return {
      ok: false,
      code: 'archive-too-large',
      message: `Archive exceeds the ${Math.round(limits.maxArchiveBytes / (1024 * 1024))} MB inline preview limit.`
    }
  }

  if (hasOle2Magic(bytes)) {
    return {
      ok: false,
      code: 'encrypted',
      message:
        'This file appears to be password-protected (encrypted OLE container) or a renamed legacy binary document.'
    }
  }

  try {
    const zip = new SafeZipArchive(bytes, limits)
    if (normalizedExt === 'docx') {
      return { ok: true, document: await parseDocxArchive(zip, limits) }
    }
    if (normalizedExt === 'xlsx') {
      return { ok: true, document: await parseXlsxArchive(zip, limits) }
    }
    return { ok: true, document: await parsePptxArchive(zip, limits) }
  } catch (err) {
    if (err instanceof OfficeParseError) {
      return { ok: false, code: err.code, message: err.message }
    }
    return {
      ok: false,
      code: 'malformed',
      message: err instanceof Error ? err.message : 'Unable to parse Office archive.'
    }
  }
}
