import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  QuicklinkCreateInput,
  QuicklinkEntry,
  QuicklinkExportBundle,
  QuicklinkImportResult,
  QuicklinkUpdatePatch
} from './quicklink-types'
import { validateTargetAppName } from './quicklink-launcher'
import { validateQuicklinkTemplate } from './quicklink-template'

const MAX_QUICKLINKS = 500
const MAX_JSON_BYTES = 2 * 1024 * 1024
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i

export interface QuicklinkStoreOptions {
  storagePath?: string | (() => string | null)
  platform?: NodeJS.Platform
  now?: () => number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeId(raw: string | undefined, fallbackSeed: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (cleaned && ID_PATTERN.test(cleaned)) return cleaned
  const hash = crypto.createHash('sha1').update(fallbackSeed).digest('hex').slice(0, 10)
  return `ql-${hash}`
}

function sanitizeTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const tags = Array.from(
    new Set(
      raw
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, 32))
        .filter(Boolean)
    )
  ).slice(0, 12)
  return tags.length > 0 ? tags : undefined
}

export class QuicklinkStore {
  private readonly resolvePath: () => string | null
  private readonly platform: NodeJS.Platform
  private readonly now: () => number
  private entries: QuicklinkEntry[] = []
  private loaded = false

  constructor(options: QuicklinkStoreOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.now = options.now ?? (() => Date.now())
    if (typeof options.storagePath === 'function') {
      this.resolvePath = options.storagePath
    } else if (typeof options.storagePath === 'string' && options.storagePath.trim()) {
      const fixed = options.storagePath.trim()
      this.resolvePath = () => fixed
    } else {
      this.resolvePath = () => null
    }
  }

  public list(): QuicklinkEntry[] {
    this.ensureLoaded()
    return this.entries.map((entry) => ({ ...entry }))
  }

  public getById(id: string): QuicklinkEntry | null {
    this.ensureLoaded()
    const found = this.entries.find((entry) => entry.id === id)
    return found ? { ...found } : null
  }

  public create(input: QuicklinkCreateInput): QuicklinkEntry {
    this.ensureLoaded()
    if (this.entries.length >= MAX_QUICKLINKS) {
      throw new Error(`Quicklink limit reached (${MAX_QUICKLINKS}).`)
    }

    const name = input.name.trim().slice(0, 80)
    const keyword = input.keyword.trim().slice(0, 48)
    const urlTemplate = input.urlTemplate.trim()
    if (!name) throw new Error('Quicklink name is required.')
    if (!keyword) throw new Error('Quicklink keyword is required.')
    if (!validateQuicklinkTemplate(urlTemplate)) {
      throw new Error('Quicklink URL template is invalid.')
    }

    let targetApp: string | undefined
    if (input.targetApp && input.targetApp.trim()) {
      const validated = validateTargetAppName(input.targetApp, this.platform)
      if (!validated) {
        throw new Error('Quicklink target application is invalid.')
      }
      targetApp = validated
    }

    const ts = this.now()
    const baseId = sanitizeId(input.id, `${name}:${keyword}:${urlTemplate}:${ts}`)
    const id = this.makeUniqueId(baseId)
    const tags = sanitizeTags(input.tags)
    const icon =
      typeof input.icon === 'string' && input.icon.trim()
        ? input.icon.trim().slice(0, 64)
        : undefined

    const entry: QuicklinkEntry = {
      id,
      name,
      keyword,
      urlTemplate,
      ...(targetApp ? { targetApp } : {}),
      ...(icon ? { icon } : {}),
      ...(tags ? { tags } : {}),
      enabled: input.enabled !== false,
      createdAt: ts,
      updatedAt: ts
    }

    this.entries.push(entry)
    this.persist()
    return { ...entry }
  }

  public update(id: string, patch: QuicklinkUpdatePatch): QuicklinkEntry | null {
    this.ensureLoaded()
    const index = this.entries.findIndex((entry) => entry.id === id)
    if (index < 0) return null

    const current = this.entries[index]
    const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 80) : current.name
    const nextKeyword =
      patch.keyword !== undefined ? patch.keyword.trim().slice(0, 48) : current.keyword
    const nextTemplate =
      patch.urlTemplate !== undefined ? patch.urlTemplate.trim() : current.urlTemplate

    if (!nextName) throw new Error('Quicklink name cannot be empty.')
    if (!nextKeyword) throw new Error('Quicklink keyword cannot be empty.')
    if (!validateQuicklinkTemplate(nextTemplate)) {
      throw new Error('Quicklink URL template is invalid.')
    }

    let nextTargetApp = current.targetApp
    if (patch.targetApp === null || patch.targetApp === '') {
      nextTargetApp = undefined
    } else if (typeof patch.targetApp === 'string') {
      const validated = validateTargetAppName(patch.targetApp, this.platform)
      if (!validated) throw new Error('Quicklink target application is invalid.')
      nextTargetApp = validated
    }

    let nextIcon = current.icon
    if (patch.icon === null || patch.icon === '') {
      nextIcon = undefined
    } else if (typeof patch.icon === 'string') {
      nextIcon = patch.icon.trim().slice(0, 64)
    }

    const nextTags = patch.tags !== undefined ? sanitizeTags(patch.tags) : current.tags
    const updated: QuicklinkEntry = {
      ...current,
      name: nextName,
      keyword: nextKeyword,
      urlTemplate: nextTemplate,
      ...(nextTargetApp ? { targetApp: nextTargetApp } : { targetApp: undefined }),
      ...(nextIcon ? { icon: nextIcon } : { icon: undefined }),
      ...(nextTags ? { tags: nextTags } : { tags: undefined }),
      enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
      updatedAt: this.now()
    }
    if (!updated.targetApp) delete updated.targetApp
    if (!updated.icon) delete updated.icon
    if (!updated.tags) delete updated.tags

    this.entries[index] = updated
    this.persist()
    return { ...updated }
  }

  public duplicate(id: string): QuicklinkEntry | null {
    this.ensureLoaded()
    const source = this.entries.find((entry) => entry.id === id)
    if (!source) return null

    return this.create({
      id: `${source.id}-copy`,
      name: `${source.name} (Copy)`,
      keyword: `${source.keyword}-copy`,
      urlTemplate: source.urlTemplate,
      targetApp: source.targetApp,
      icon: source.icon,
      tags: source.tags,
      enabled: source.enabled
    })
  }

  public remove(id: string): boolean {
    this.ensureLoaded()
    const before = this.entries.length
    this.entries = this.entries.filter((entry) => entry.id !== id)
    if (this.entries.length === before) return false
    this.persist()
    return true
  }

  public exportBundle(): QuicklinkExportBundle {
    this.ensureLoaded()
    return {
      schemaVersion: 1,
      kind: 'tuff-quicklinks-export',
      exportedAt: this.now(),
      count: this.entries.length,
      quicklinks: this.list()
    }
  }

  public exportToJson(): string {
    return `${JSON.stringify(this.exportBundle(), null, 2)}\n`
  }

  public importFromJson(
    rawJson: string,
    options?: { mode?: 'merge' | 'replace'; persist?: boolean }
  ): QuicklinkImportResult {
    this.ensureLoaded()
    if (typeof rawJson !== 'string' || Buffer.byteLength(rawJson, 'utf8') > MAX_JSON_BYTES) {
      return {
        ok: false,
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        errors: ['Quicklinks JSON payload exceeds size limit or is invalid.']
      }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawJson) as unknown
    } catch {
      return {
        ok: false,
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        errors: ['Malformed JSON payload.']
      }
    }

    let rawList: unknown[] | null = null
    if (Array.isArray(parsed)) {
      rawList = parsed
    } else if (isRecord(parsed)) {
      if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) {
        return {
          ok: false,
          importedCount: 0,
          updatedCount: 0,
          skippedCount: 0,
          errors: ['Unsupported quicklinks export schemaVersion.']
        }
      }
      if (Array.isArray(parsed.quicklinks)) {
        rawList = parsed.quicklinks
      } else if (Array.isArray(parsed.hotEntries)) {
        rawList = parsed.hotEntries
      }
    }

    if (!rawList) {
      return {
        ok: false,
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        errors: ['Expected a quicklinks array or export bundle.']
      }
    }

    const mode = options?.mode ?? 'merge'
    const workingEntries = mode === 'replace' ? [] : [...this.entries]
    const byId = new Map<string, number>(workingEntries.map((entry, idx) => [entry.id, idx]))

    let importedCount = 0
    let updatedCount = 0
    let skippedCount = 0
    const errors: string[] = []
    const ts = this.now()

    for (const rawItem of rawList.slice(0, MAX_QUICKLINKS)) {
      if (!isRecord(rawItem)) {
        skippedCount += 1
        continue
      }
      const name = typeof rawItem.name === 'string' ? rawItem.name.trim().slice(0, 80) : ''
      const urlTemplate =
        typeof rawItem.urlTemplate === 'string'
          ? rawItem.urlTemplate.trim()
          : typeof rawItem.link === 'string'
            ? rawItem.link.trim()
            : typeof rawItem.url === 'string'
              ? rawItem.url.trim()
              : ''
      const keyword =
        typeof rawItem.keyword === 'string' && rawItem.keyword.trim()
          ? rawItem.keyword.trim().slice(0, 48)
          : name.toLowerCase().replace(/\s+/g, '-').slice(0, 32)

      if (!name || !keyword || !validateQuicklinkTemplate(urlTemplate)) {
        skippedCount += 1
        errors.push(`Skipped invalid quicklink "${name || '(unnamed)'}".`)
        continue
      }

      const rawTarget =
        typeof rawItem.targetApp === 'string'
          ? rawItem.targetApp.trim()
          : typeof rawItem.openWith === 'string'
            ? rawItem.openWith.trim()
            : ''
      let targetApp: string | undefined
      if (rawTarget) {
        const validated = validateTargetAppName(rawTarget, this.platform)
        if (!validated) {
          skippedCount += 1
          errors.push(`Skipped quicklink "${name}" due to invalid targetApp.`)
          continue
        }
        targetApp = validated
      }

      const id = sanitizeId(
        typeof rawItem.id === 'string' ? rawItem.id : undefined,
        `${name}:${keyword}:${urlTemplate}`
      )
      const tags = sanitizeTags(rawItem.tags)
      const icon =
        typeof rawItem.icon === 'string' && rawItem.icon.trim()
          ? rawItem.icon.trim().slice(0, 64)
          : undefined

      const entry: QuicklinkEntry = {
        id,
        name,
        keyword,
        urlTemplate,
        ...(targetApp ? { targetApp } : {}),
        ...(icon ? { icon } : {}),
        ...(tags ? { tags } : {}),
        enabled: rawItem.enabled !== false,
        createdAt:
          typeof rawItem.createdAt === 'number' && Number.isFinite(rawItem.createdAt)
            ? rawItem.createdAt
            : ts,
        updatedAt:
          options?.persist === false &&
          typeof rawItem.updatedAt === 'number' &&
          Number.isFinite(rawItem.updatedAt)
            ? rawItem.updatedAt
            : ts
      }

      const existingIdx = byId.get(id)
      if (existingIdx !== undefined) {
        workingEntries[existingIdx] = entry
        updatedCount += 1
      } else if (workingEntries.length < MAX_QUICKLINKS) {
        byId.set(id, workingEntries.length)
        workingEntries.push(entry)
        importedCount += 1
      } else {
        skippedCount += 1
      }
    }

    this.entries = workingEntries
    if (options?.persist !== false) {
      this.persist()
    }

    return {
      ok: true,
      importedCount,
      updatedCount,
      skippedCount,
      errors
    }
  }

  private makeUniqueId(baseId: string): string {
    if (!this.entries.some((entry) => entry.id === baseId)) {
      return baseId
    }
    for (let suffix = 2; suffix < 1000; suffix += 1) {
      const candidate = `${baseId.slice(0, 56)}-${suffix}`
      if (!this.entries.some((entry) => entry.id === candidate)) {
        return candidate
      }
    }
    return `${baseId.slice(0, 48)}-${crypto.randomBytes(4).toString('hex')}`
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true

    const filePath = this.resolvePath()
    if (!filePath) return

    try {
      if (!fs.existsSync(filePath)) return
      const stat = fs.lstatSync(filePath)
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_JSON_BYTES) return
      const raw = fs.readFileSync(filePath, 'utf8')
      this.importFromJson(raw, { mode: 'replace', persist: false })
    } catch {
      this.entries = []
    }
  }

  private persist(): void {
    const filePath = this.resolvePath()
    if (!filePath) return
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      const tempPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
      fs.writeFileSync(tempPath, this.exportToJson(), 'utf8')
      fs.renameSync(tempPath, filePath)
    } catch {
      // ignore persistence error so runtime calls remain resilient
    }
  }
}
