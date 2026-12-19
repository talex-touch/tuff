import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const SHARD_SOURCES = [
  { file: 'communication', exportName: 'COMMUNICATION_CATALOG_ENTRIES' },
  { file: 'browsers', exportName: 'BROWSERS_CATALOG_ENTRIES' },
  { file: 'dev-engineering', exportName: 'DEV_ENGINEERING_CATALOG_ENTRIES' },
  { file: 'design-creative', exportName: 'DESIGN_CREATIVE_CATALOG_ENTRIES' },
  { file: 'office-productivity', exportName: 'OFFICE_PRODUCTIVITY_CATALOG_ENTRIES' },
  { file: 'ai-assistants', exportName: 'AI_ASSISTANTS_CATALOG_ENTRIES' },
  { file: 'media-gaming', exportName: 'MEDIA_GAMING_CATALOG_ENTRIES' },
  { file: 'utilities-system', exportName: 'UTILITIES_SYSTEM_CATALOG_ENTRIES' },
]

function parseArgs(argv) {
  const options = {
    outDir: null,
    sourceDir: null,
    validate: true,
    sign: null,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--') {
      continue
    }
    if (arg === '--out' && argv[index + 1]) {
      options.outDir = path.resolve(argv[index + 1])
      index += 1
    }
    else if (arg === '--source' && argv[index + 1]) {
      options.sourceDir = path.resolve(argv[index + 1])
      index += 1
    }
    else if (arg === '--no-validate') {
      options.validate = false
    }
    else if (arg === '--sign') {
      options.sign = true
    }
    else if (arg === '--no-sign') {
      options.sign = false
    }
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        [
          'Usage: node tooling/tuff-app-catalog-repo/scripts/export-from-core.mjs [options]',
          '',
          'Options:',
          '  --out <dir>      Target catalog repository root (default: TUFF_CATALOG_ROOT or tooling/tuff-app-catalog-repo)',
          '  --source <dir>   Source core catalog directory (default: TUFF_CORE_CATALOG_DIR or packages/utils/search/app-catalog)',
          '  --no-validate    Skip running validate-catalog.mjs after export',
          '  --sign           Run build-and-sign.mjs (requires TUFF_CATALOG_SIGNING_PRIVATE_KEY)',
          '  --no-sign        Skip build-and-sign.mjs even if TUFF_CATALOG_SIGNING_PRIVATE_KEY is set',
          '',
        ].join('\n'),
      )
      process.exit(0)
    }
    else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return options
}

async function importTsModule(filePath) {
  return await import(pathToFileURL(filePath).href)
}

async function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url))
  const defaultRepoRoot = path.resolve(scriptDir, '..')
  const defaultCoreCatalogDir = path.resolve(scriptDir, '../../../packages/utils/search/app-catalog')
  const args = parseArgs(process.argv.slice(2))

  const targetRoot = args.outDir
    ?? (process.env.TUFF_CATALOG_ROOT ? path.resolve(process.env.TUFF_CATALOG_ROOT) : defaultRepoRoot)
  const coreCatalogDir = args.sourceDir
    ?? (process.env.TUFF_CORE_CATALOG_DIR ? path.resolve(process.env.TUFF_CORE_CATALOG_DIR) : defaultCoreCatalogDir)

  const metaMod = await importTsModule(path.join(coreCatalogDir, 'catalog-meta.ts'))
  const vocabMod = await importTsModule(path.join(coreCatalogDir, 'category-vocabulary.ts'))
  const catalogMeta = metaMod.APP_PRIOR_CATALOG_META
  if (!catalogMeta || typeof catalogMeta !== 'object') {
    throw new Error('APP_PRIOR_CATALOG_META not found in catalog-meta.ts')
  }

  const shardsDir = path.join(targetRoot, 'shards')
  const vocabDir = path.join(targetRoot, 'vocabulary')
  await mkdir(shardsDir, { recursive: true })
  await mkdir(vocabDir, { recursive: true })

  let totalEntries = 0
  for (const shard of SHARD_SOURCES) {
    const shardMod = await importTsModule(path.join(coreCatalogDir, 'shards', `${shard.file}.ts`))
    const entries = shardMod[shard.exportName]
    if (!Array.isArray(entries)) {
      throw new TypeError(`Expected array export ${shard.exportName} in shards/${shard.file}.ts`)
    }
    totalEntries += entries.length
    const payload = {
      shard: shard.file,
      schemaVersion: catalogMeta.schemaVersion,
      entryCount: entries.length,
      entries,
    }
    await writeFile(
      path.join(shardsDir, `${shard.file}.json`),
      `${JSON.stringify(payload, null, 2)}\n`,
      'utf8',
    )
  }

  await writeFile(
    path.join(targetRoot, 'catalog-meta.json'),
    `${JSON.stringify(catalogMeta, null, 2)}\n`,
    'utf8',
  )

  const categoriesPayload = {
    schemaVersion: catalogMeta.schemaVersion,
    locales: [...(vocabMod.APP_CATALOG_ALIAS_LOCALES ?? ['en', 'zh', 'ja', 'ko'])],
    nonPluralizableAliases: [...(vocabMod.NON_PLURALIZABLE_ALIASES ?? [])].sort(),
    categories: vocabMod.CATEGORY_ALIAS_MAP ?? {},
  }
  await writeFile(
    path.join(vocabDir, 'categories.json'),
    `${JSON.stringify(categoriesPayload, null, 2)}\n`,
    'utf8',
  )

  process.stdout.write(
    `exported ${SHARD_SOURCES.length} shards (${totalEntries} entries), catalog-meta.json, and vocabulary/categories.json to ${targetRoot}\n`,
  )

  const childEnv = {
    ...process.env,
    TUFF_CATALOG_ROOT: targetRoot,
  }

  if (args.validate) {
    const validateScript = path.join(scriptDir, 'validate-catalog.mjs')
    const { stdout, stderr } = await execFileAsync(process.execPath, [validateScript], {
      env: childEnv,
    })
    if (stdout)
      process.stdout.write(stdout)
    if (stderr)
      process.stderr.write(stderr)
  }

  const shouldSign = args.sign === true || (args.sign !== false && Boolean(process.env.TUFF_CATALOG_SIGNING_PRIVATE_KEY))
  if (shouldSign) {
    if (!process.env.TUFF_CATALOG_SIGNING_PRIVATE_KEY) {
      throw new Error('TUFF_CATALOG_SIGNING_PRIVATE_KEY is required when --sign is enabled')
    }
    const buildAndSignScript = path.join(scriptDir, 'build-and-sign.mjs')
    const { stdout, stderr } = await execFileAsync(process.execPath, [buildAndSignScript], {
      env: childEnv,
    })
    if (stdout)
      process.stdout.write(stdout)
    if (stderr)
      process.stderr.write(stderr)
  }
}

await main()
