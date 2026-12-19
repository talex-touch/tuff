import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const defaultOutDir = path.resolve(__dirname, '..', 'out', 'main', 'icon-atlas')

export const ICON_ATLAS_COLLECTIONS = [
  { prefix: 'ri', pkg: '@iconify-json/ri/icons.json' },
  { prefix: 'carbon', pkg: '@iconify-json/carbon/icons.json' },
  { prefix: 'simple-icons', pkg: '@iconify-json/simple-icons/icons.json' }
]

/**
 * Compiles `@iconify-json/{ri,carbon,simple-icons}/icons.json` into compact brotli-compressed
 * per-collection runtime lookup blobs under `out/main/icon-atlas/*.json.br`.
 *
 * Each collection is lazily decompressed by the main process on first dynamic-icon miss, so idle
 * RAM stays 0 bytes while all 9,700+ icons remain available offline to CoreBox, MainWindow, and
 * every official or third-party plugin without bloating CSS bundles.
 *
 * @param {string} [outputDir]
 * @returns {{ outputDir: string, collections: Array<{ prefix: string, icons: number, aliases: number, compressedBytes: number, skipped: boolean }> }}
 */
export function buildIconAtlas(outputDir = defaultOutDir) {
  const localRequire = createRequire(import.meta.url)
  mkdirSync(outputDir, { recursive: true })

  const results = []

  for (const { prefix, pkg } of ICON_ATLAS_COLLECTIONS) {
    const sourcePath = localRequire.resolve(pkg)
    const targetPath = path.join(outputDir, `${prefix}.json.br`)
    const sourceStat = statSync(sourcePath)

    if (existsSync(targetPath)) {
      const targetStat = statSync(targetPath)
      if (targetStat.mtimeMs >= sourceStat.mtimeMs && targetStat.size > 0) {
        results.push({
          prefix,
          icons: -1,
          aliases: -1,
          compressedBytes: targetStat.size,
          skipped: true
        })
        continue
      }
    }

    const raw = JSON.parse(readFileSync(sourcePath, 'utf8'))
    const defaultWidth = typeof raw.width === 'number' ? raw.width : 24
    const defaultHeight = typeof raw.height === 'number' ? raw.height : 24

    const icons = {}
    let iconCount = 0
    for (const [name, entry] of Object.entries(raw.icons || {})) {
      if (!entry || typeof entry.body !== 'string' || !entry.body) continue
      const w = typeof entry.width === 'number' ? entry.width : defaultWidth
      const h = typeof entry.height === 'number' ? entry.height : defaultHeight
      icons[name] = w === defaultWidth && h === defaultHeight ? entry.body : [w, h, entry.body]
      iconCount += 1
    }

    const aliases = {}
    let aliasCount = 0
    for (const [name, entry] of Object.entries(raw.aliases || {})) {
      if (entry && typeof entry.parent === 'string' && entry.parent) {
        aliases[name] = entry.parent
        aliasCount += 1
      }
    }

    const payload = Buffer.from(
      JSON.stringify({ w: defaultWidth, h: defaultHeight, icons, aliases }),
      'utf8'
    )
    const compressed = brotliCompressSync(payload, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 6
      }
    })
    writeFileSync(targetPath, compressed)

    results.push({
      prefix,
      icons: iconCount,
      aliases: aliasCount,
      compressedBytes: compressed.length,
      skipped: false
    })
  }

  return { outputDir, collections: results }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)

if (isDirectExecution) {
  const customDir = process.argv[2] ? path.resolve(process.argv[2]) : defaultOutDir
  const summary = buildIconAtlas(customDir)
  console.log('[build-icon-atlas] OK:', JSON.stringify(summary))
}
