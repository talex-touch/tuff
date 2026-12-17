import type { IconGlyphPayload } from '@talex-touch/utils/transport/events/types/app'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { promisify } from 'node:util'
import { brotliDecompress } from 'node:zlib'

const brotliDecompressAsync = promisify(brotliDecompress)

export type IconAtlasCollectionPrefix = 'ri' | 'carbon' | 'simple-icons'

export const MAX_ICON_GLYPH_BATCH_SIZE = 64
const MAX_ALIAS_HOPS = 4

const ICON_CLASS_RE = /^(?:i-)?(ri|carbon|simple-icons)-([a-z0-9-]+)$/

const COLLECTION_DEV_PACKAGES: Record<IconAtlasCollectionPrefix, string> = {
  ri: '@iconify-json/ri/icons.json',
  carbon: '@iconify-json/carbon/icons.json',
  'simple-icons': '@iconify-json/simple-icons/icons.json'
}

interface CompactIconCollection {
  w: number
  h: number
  icons: Record<string, string | [number, number, string]>
  aliases: Record<string, string>
}

interface RawIconifyJson {
  width?: number
  height?: number
  icons?: Record<string, { body?: string; width?: number; height?: number }>
  aliases?: Record<string, { parent?: string }>
}

const collectionCache = new Map<IconAtlasCollectionPrefix, CompactIconCollection | null>()
const inFlightLoads = new Map<IconAtlasCollectionPrefix, Promise<CompactIconCollection | null>>()

let customAtlasDir: string | null = null

export function setIconAtlasDirForTesting(dir: string | null): void {
  customAtlasDir = dir
  collectionCache.clear()
  inFlightLoads.clear()
}

export function resetIconAtlasCache(): void {
  collectionCache.clear()
  inFlightLoads.clear()
}

export function parseIconClassName(
  raw: unknown
): { prefix: IconAtlasCollectionPrefix; name: string } | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 128) return null
  const match = ICON_CLASS_RE.exec(trimmed)
  if (!match) return null
  return {
    prefix: match[1] as IconAtlasCollectionPrefix,
    name: match[2]!
  }
}

function resolveAtlasFilePath(prefix: IconAtlasCollectionPrefix): string | null {
  const fileName = `${prefix}.json.br`
  if (customAtlasDir) {
    const candidate = path.join(customAtlasDir, fileName)
    return existsSync(candidate) ? candidate : null
  }
  const candidates = [
    path.join(__dirname, 'icon-atlas', fileName),
    path.join(__dirname, '..', 'icon-atlas', fileName)
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

function normalizeRawIconify(raw: RawIconifyJson): CompactIconCollection {
  const defaultWidth = typeof raw.width === 'number' ? raw.width : 24
  const defaultHeight = typeof raw.height === 'number' ? raw.height : 24
  const icons: Record<string, string | [number, number, string]> = {}
  for (const [name, entry] of Object.entries(raw.icons ?? {})) {
    if (!entry || typeof entry.body !== 'string' || !entry.body) continue
    const w = typeof entry.width === 'number' ? entry.width : defaultWidth
    const h = typeof entry.height === 'number' ? entry.height : defaultHeight
    icons[name] = w === defaultWidth && h === defaultHeight ? entry.body : [w, h, entry.body]
  }
  const aliases: Record<string, string> = {}
  for (const [name, entry] of Object.entries(raw.aliases ?? {})) {
    if (entry && typeof entry.parent === 'string' && entry.parent) {
      aliases[name] = entry.parent
    }
  }
  return { w: defaultWidth, h: defaultHeight, icons, aliases }
}

async function loadCollection(
  prefix: IconAtlasCollectionPrefix
): Promise<CompactIconCollection | null> {
  if (collectionCache.has(prefix)) {
    return collectionCache.get(prefix) ?? null
  }
  const existing = inFlightLoads.get(prefix)
  if (existing) return existing

  const promise = (async (): Promise<CompactIconCollection | null> => {
    const atlasPath = resolveAtlasFilePath(prefix)
    if (atlasPath) {
      try {
        const compressed = await readFile(atlasPath)
        const rawJson = (await brotliDecompressAsync(compressed)).toString('utf8')
        const parsed = JSON.parse(rawJson) as CompactIconCollection
        if (
          parsed &&
          typeof parsed === 'object' &&
          parsed.icons &&
          typeof parsed.icons === 'object'
        ) {
          collectionCache.set(prefix, parsed)
          return parsed
        }
      } catch {
        // Fall through to dev package lookup when available.
      }
    }

    // Dev / test fallback: resolve directly from workspace devDependency `@iconify-json/*`.
    try {
      const localRequire = createRequire(import.meta.url)
      const pkgPath = localRequire.resolve(COLLECTION_DEV_PACKAGES[prefix])
      const raw = JSON.parse(await readFile(pkgPath, 'utf8')) as RawIconifyJson
      const normalized = normalizeRawIconify(raw)
      collectionCache.set(prefix, normalized)
      return normalized
    } catch {
      collectionCache.set(prefix, null)
      return null
    }
  })()

  inFlightLoads.set(prefix, promise)
  try {
    return await promise
  } finally {
    inFlightLoads.delete(prefix)
  }
}

function lookupGlyphInCollection(
  collection: CompactIconCollection,
  rawName: string
): IconGlyphPayload | null {
  let name = rawName
  for (let hop = 0; hop < MAX_ALIAS_HOPS; hop += 1) {
    if (Object.hasOwn(collection.icons, name)) {
      const direct = collection.icons[name]
      if (typeof direct === 'string') {
        return { w: collection.w, h: collection.h, body: direct }
      }
      if (Array.isArray(direct) && direct.length === 3) {
        return { w: direct[0], h: direct[1], body: direct[2] }
      }
      return null
    }
    if (!Object.hasOwn(collection.aliases, name)) {
      return null
    }
    const nextAlias = collection.aliases[name]
    if (typeof nextAlias !== 'string' || !nextAlias || nextAlias === name) {
      return null
    }
    name = nextAlias
  }
  return null
}

/**
 * Resolves a bounded batch of Iconify class names (e.g. `i-ri-apps-line`, `i-carbon-code`)
 * against the local Brotli Icon Atlas (or dev `@iconify-json/*` fallback).
 */
export async function resolveIconGlyphs(
  classes: readonly unknown[]
): Promise<Record<string, IconGlyphPayload | null>> {
  if (!Array.isArray(classes) || classes.length === 0) {
    return {}
  }

  const glyphs: Record<string, IconGlyphPayload | null> = {}
  const parsedRequests: Array<{ key: string; prefix: IconAtlasCollectionPrefix; name: string }> = []
  const neededPrefixes = new Set<IconAtlasCollectionPrefix>()
  const seen = new Set<string>()

  for (const entry of classes) {
    if (seen.size >= MAX_ICON_GLYPH_BATCH_SIZE) break
    if (typeof entry !== 'string') continue
    const key = entry.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)

    const parsed = parseIconClassName(key)
    if (!parsed) {
      glyphs[key] = null
      continue
    }
    neededPrefixes.add(parsed.prefix)
    parsedRequests.push({ key, prefix: parsed.prefix, name: parsed.name })
  }

  if (neededPrefixes.size === 0) {
    return glyphs
  }

  const loadedPairs = await Promise.all(
    [...neededPrefixes].map(async (prefix) => [prefix, await loadCollection(prefix)] as const)
  )
  const loadedByPrefix = new Map(loadedPairs)

  for (const req of parsedRequests) {
    const collection = loadedByPrefix.get(req.prefix)
    glyphs[req.key] = collection ? lookupGlyphInCollection(collection, req.name) : null
  }

  return glyphs
}
