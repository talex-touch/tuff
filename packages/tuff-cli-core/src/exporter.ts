/* eslint-disable no-console */
import type { PluginPackagePolicyResult } from '@talex-touch/utils/plugin'
import type {
  WidgetPrecompiledManifestEntry,
  WidgetPrecompiledMeta,
  WidgetRuntime,
} from '@talex-touch/utils/plugin/widget'
import type { Plugin as EsbuildPlugin } from 'esbuild'
import type { Options } from './types'
import crypto from 'node:crypto'
import { posix as posixPath } from 'node:path'
import process from 'node:process'
import * as readline from 'node:readline'
import {
  formatPluginPackageViolation,
  validatePluginPackagePolicy,
} from '@talex-touch/utils/plugin'
import {
  isAllowedWidgetModule,
  makeSafeWidgetFileId,
  makeWidgetId,
  resolveWidgetRuntime,
  resolveWidgetRuntimeStage,
  WIDGET_ALLOWED_PACKAGE_PREFIXES,
  WIDGET_ALLOWED_PACKAGES,
  WIDGET_COMPILED_DIR,
  WIDGET_RUNTIMES,
} from '@talex-touch/utils/plugin/widget'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import cliProgress from 'cli-progress'
import fs from 'fs-extra'
import { globSync } from 'glob'
import path from 'pathe'
import { resolveBuildPackageFormat } from './args'
import { CompressLimit, TalexCompress } from './compress-util'
import { packNpmPlugin } from './npm-packager'
import { collectPackageEntries } from './package-files'
import {
  assertPluginSecurityScan,
  resolveSecurityScanWaivers,
  scanBuiltPluginPackage,
} from './security-scan'
import { generateFilesSha256, generateSignature } from './security-util'

type Chalk = (typeof import('chalk'))['default']

type OptionalOptionKeys
  = | 'assets'
    | 'versionSync'
    | 'manifestPath'
    | 'securityWaivers'
    | 'format'
    | 'npm'
    | 'npmPackageName'
    | 'npmAccess'

type ResolvedExporterOptions
  = Required<Omit<Options, OptionalOptionKeys>>
    & Pick<Options, Exclude<OptionalOptionKeys, 'manifestPath'>>

// Default configuration
const DEFAULT_OPTIONS: ResolvedExporterOptions = {
  root: process.cwd(),
  manifest: './manifest.json',
  outDir: 'dist',
  sourceDir: 'src',
  widgetsDir: 'widgets',
  publicDir: 'public',
  indexDir: 'index',
  sourcemap: false,
  minify: true,
  external: ['electron'],
  maxSizeMB: 200,
  includeExperimentalWidgets: false,
  assets: undefined,
  versionSync: undefined,
  // Undefined means "use the conventional security-waivers.json in the plugin root, if any".
  securityWaivers: undefined,
  format: undefined,
  npm: undefined,
  npmPackageName: undefined,
  npmAccess: undefined,
}

const GENERATED_PACKAGE_OUTPUT_DIRECTORIES = new Set(['out', 'build', 'npm'])

function isGeneratedPackageOutputEntry(entryName: string): boolean {
  const lower = entryName.toLowerCase()
  return (
    GENERATED_PACKAGE_OUTPUT_DIRECTORIES.has(entryName)
    || lower.endsWith('.tpex')
    || lower.endsWith('.tgz')
  )
}

interface IndexBuildConfig {
  entry: string
  format?: 'cjs' | 'esm'
  target?: string
  external?: string[]
  minify?: boolean
  sourcemap?: boolean
  source: 'manifest-prelude' | 'manifest-index' | 'src-prelude' | 'legacy-index'
}

type IndexConfigOverride = Partial<Omit<IndexBuildConfig, 'source'>>

interface WidgetFeatureManifest {
  id: string
  experimental?: boolean
  interaction?: {
    type?: string
    path?: string
    runtime?: WidgetRuntime
  }
}

interface WidgetCompileContext {
  root: string
  buildDir: string
  widgetsDir: string
  pluginName: string
  feature: WidgetFeatureManifest
  sourceRelativePath?: string
}

interface WidgetCompileTarget {
  feature: WidgetFeatureManifest
  sourceRelativePath: string
}

const WIDGET_SUPPORTED_EXTENSIONS = new Set([
  '.vue',
  '.ts',
  '.js',
  '.cjs',
  '.tsx',
  '.jsx',
])
const ARROW_WIDGET_SOURCE_PATTERN = /\.arrow\.(?:ts|js)$/i

function normalizeIndexConfig(
  source: unknown,
  label: string,
): IndexConfigOverride | null {
  if (!source || typeof source !== 'object')
    return null

  const config = source as Record<string, unknown>
  const result: IndexConfigOverride = {}

  if ('entry' in config) {
    if (typeof config.entry !== 'string')
      throw new Error(`${label}.entry must be a string`)
    result.entry = config.entry
  }

  if ('format' in config) {
    if (config.format !== 'cjs' && config.format !== 'esm')
      throw new Error(`${label}.format must be 'cjs' or 'esm'`)
    result.format = config.format
  }

  if ('target' in config) {
    if (typeof config.target !== 'string')
      throw new Error(`${label}.target must be a string`)
    result.target = config.target
  }

  if ('external' in config) {
    if (
      !Array.isArray(config.external)
      || config.external.some(item => typeof item !== 'string')
    ) {
      throw new Error(`${label}.external must be a string array`)
    }
    result.external = config.external as string[]
  }

  if ('minify' in config) {
    if (typeof config.minify !== 'boolean')
      throw new Error(`${label}.minify must be a boolean`)
    result.minify = config.minify
  }

  if ('sourcemap' in config) {
    if (typeof config.sourcemap !== 'boolean')
      throw new Error(`${label}.sourcemap must be a boolean`)
    result.sourcemap = config.sourcemap
  }

  return result
}

/**
 * Resolve options with defaults
 */
function resolveOptions(
  options?: Options,
): ResolvedExporterOptions {
  return {
    ...DEFAULT_OPTIONS,
    ...options,
    // Handle deprecated manifestPath
    manifest:
      options?.manifest || options?.manifestPath || DEFAULT_OPTIONS.manifest,
  }
}

/**
 * Prompt user for confirmation
 */
async function promptConfirm(
  question: string,
  defaultValue = true,
): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  })

  return new Promise((resolve) => {
    const hint = defaultValue ? 'Y/n' : 'y/N'
    rl.question(`${question} (${hint}) `, (answer) => {
      rl.close()
      const value = answer.trim().toLowerCase()
      if (value === '') {
        resolve(defaultValue)
      }
      else {
        resolve(value === 'y' || value === 'yes')
      }
    })
  })
}

/**
 * Check and sync version from package.json to manifest.json
 */
async function checkVersionSync(
  opts: ReturnType<typeof resolveOptions>,
  chalk: Chalk,
): Promise<{ synced: boolean, version?: string }> {
  const packageJsonPath = path.join(opts.root, 'package.json')
  const manifestPath = path.join(opts.root, opts.manifest)

  if (!fs.existsSync(packageJsonPath)) {
    return { synced: false }
  }

  if (!fs.existsSync(manifestPath)) {
    return { synced: false }
  }

  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'))
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))

  const pkgVersion = packageJson.version
  const manifestVersion = manifest.version

  if (!pkgVersion) {
    return { synced: false }
  }

  if (pkgVersion === manifestVersion) {
    return { synced: false }
  }

  // Versions differ
  console.log('')
  console.info(
    chalk.bgYellow.black(' VERSION MISMATCH ')
    + chalk.yellow(
      ` package.json: ${pkgVersion} ≠ manifest.json: ${manifestVersion}`,
    ),
  )

  const versionSync = opts.versionSync
  let shouldSync = false

  if (versionSync?.enabled) {
    if (versionSync.auto) {
      shouldSync = true
      console.info(chalk.cyan('  → Auto-syncing version from package.json'))
    }
    else {
      shouldSync = await promptConfirm(
        chalk.cyan('  → Sync version from package.json to manifest.json?'),
        true,
      )
    }
  }
  else {
    // Not enabled, just inform
    console.info(
      chalk.gray(
        '  → Use --sync-version or set versionSync.enabled to auto-sync',
      ),
    )
    return { synced: false }
  }

  if (shouldSync) {
    manifest.version = pkgVersion
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
    console.info(
      chalk.bgGreen.black(' SYNCED ')
      + chalk.green(` manifest.json version updated to ${pkgVersion}`),
    )
    return { synced: true, version: pkgVersion }
  }

  return { synced: false }
}

/**
 * Check plugin size and warn if exceeds limit
 */
function checkPluginSize(
  tpexPath: string,
  maxSizeMB: number,
  chalk: Chalk,
): void {
  const stats = fs.statSync(tpexPath)
  const sizeMB = stats.size / (1024 * 1024)

  if (sizeMB > maxSizeMB) {
    console.log('')
    console.warn(
      chalk.bgYellow.black(' WARNING ')
      + chalk.yellow(
        ` Plugin size (${sizeMB.toFixed(2)} MB) exceeds ${maxSizeMB} MB limit!`,
      ),
    )
    console.warn(
      chalk.yellow(
        '  → Consider optimizing assets or splitting into smaller plugins',
      ),
    )
    console.warn(
      chalk.yellow('  → Large plugins may be rejected by the plugin store'),
    )
    console.log('')
  }
  else {
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.gray(` Plugin size: ${sizeMB.toFixed(2)} MB`),
    )
  }
}

/**
 * Detect index/ folder and find entry point
 */
function findIndexEntry(indexDirPath: string): string | null {
  if (!fs.existsSync(indexDirPath)) {
    return null
  }

  const entryFiles = ['main.ts', 'main.js', 'index.ts', 'index.js']
  for (const file of entryFiles) {
    const entryPath = path.join(indexDirPath, file)
    if (fs.existsSync(entryPath)) {
      return entryPath
    }
  }

  return null
}

function resolveIndexBundleConfig(
  opts: ReturnType<typeof resolveOptions>,
  manifestPreludeConfig: IndexConfigOverride | null,
  manifestIndexConfig: IndexConfigOverride | null,
): IndexBuildConfig | null {
  const rootIndexPath = path.resolve(opts.root, 'index.js')
  const preludeDirPath = path.resolve(opts.root, opts.sourceDir, 'prelude')
  const indexDirPath = path.resolve(opts.root, opts.indexDir)
  const override = manifestPreludeConfig ?? manifestIndexConfig
  const overrideSource = manifestPreludeConfig ? 'manifest-prelude' : 'manifest-index'

  if (override) {
    const defaultDir = manifestPreludeConfig ? preludeDirPath : indexDirPath
    const entryPath = override.entry
      ? path.resolve(opts.root, override.entry)
      : findIndexEntry(defaultDir)

    if (!entryPath || !fs.existsSync(entryPath)) {
      const label = manifestPreludeConfig ? 'manifest.build.prelude' : 'manifest.build.index'
      const defaultPath = manifestPreludeConfig
        ? `${opts.sourceDir}/prelude/(main|index).[jt]s`
        : `${opts.indexDir}/(main|index).[jt]s`
      throw new Error(`${label}.entry not found: ${override.entry || defaultPath}`)
    }

    return {
      entry: entryPath,
      format: override.format ?? 'cjs',
      target: override.target ?? 'node24',
      external: override.external ?? opts.external,
      minify: override.minify ?? opts.minify,
      sourcemap: override.sourcemap ?? opts.sourcemap,
      source: overrideSource,
    }
  }

  if (fs.existsSync(rootIndexPath))
    return null

  const preludeEntry = findIndexEntry(preludeDirPath)
  if (preludeEntry) {
    return {
      entry: preludeEntry,
      format: 'cjs',
      target: 'node24',
      external: opts.external,
      minify: opts.minify,
      sourcemap: opts.sourcemap,
      source: 'src-prelude',
    }
  }

  const legacyEntry = findIndexEntry(indexDirPath)
  if (!legacyEntry)
    return null

  return {
    entry: legacyEntry,
    format: 'cjs',
    target: 'node24',
    external: opts.external,
    minify: opts.minify,
    sourcemap: opts.sourcemap,
    source: 'legacy-index',
  }
}

function normalizeWidgetPath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const trimmed = normalized.replace(/^widgets\//, '')
  return trimmed ? posixPath.normalize(trimmed) : null
}

function withWidgetExtension(rawPath: string): string {
  return path.extname(rawPath) ? rawPath : `${rawPath}.vue`
}

function resolveWidgetRuntimeFromPath(
  feature: WidgetFeatureManifest,
  sourcePath?: string,
): WidgetRuntime {
  const declared = resolveWidgetRuntime(feature.interaction?.runtime)
  if (declared !== WIDGET_RUNTIMES.VUE) {
    return declared
  }
  return ARROW_WIDGET_SOURCE_PATTERN.test(sourcePath ?? '')
    ? WIDGET_RUNTIMES.ARROW
    : WIDGET_RUNTIMES.VUE
}

function toPosixPath(value: string): string {
  return value.split(path.sep).join('/')
}

function hashWidgetSource(source: string): string {
  return crypto.createHash('sha256').update(source).digest('hex')
}

function collectWidgetImports(source: string): string[] {
  const patterns = [
    /import\s+(?:(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+\w+|\w+))*\s+from\s+)?['"]([^'"]+)['"]/g,
    /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /(?:await\s+)?import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /export\s+(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g,
    /import\s+['"]([^'"]+)['"]/g,
  ]
  const imports = new Set<string>()
  for (const pattern of patterns) {
    let match = pattern.exec(source)
    while (match !== null) {
      imports.add(match[1])
      match = pattern.exec(source)
    }
  }
  return [...imports]
}

function validateWidgetDependencies(
  featureId: string,
  source: string,
): string[] {
  const imports = collectWidgetImports(source)
  const externalImports = imports.filter(
    moduleName => !moduleName.startsWith('.'),
  )
  const disallowed = externalImports.filter(
    moduleName => !isAllowedWidgetModule(moduleName),
  )
  if (disallowed.length) {
    throw new Error(
      `WIDGET_INVALID_DEPENDENCY: feature "${featureId}" imports unavailable module(s): ${disallowed.join(', ')}. Allowed packages: ${WIDGET_ALLOWED_PACKAGES.join(', ')}`,
    )
  }
  return externalImports
}

function ensureVueDependency(dependencies: string[]): string[] {
  return dependencies.includes('vue') ? dependencies : ['vue', ...dependencies]
}

function resolveWidgetSourceFile(context: WidgetCompileContext): {
  sourcePath: string
  sourceRelativePath: string
} {
  const sourceRelativePath
    = context.sourceRelativePath
      ?? resolveWidgetSourceRelativePath(context.feature)
  const sourcePath = path.resolve(context.buildDir, sourceRelativePath)
  assertWidgetSourceFile(context.feature.id, sourcePath, sourceRelativePath)

  return { sourcePath, sourceRelativePath }
}

function resolveWidgetSourceRelativePath(
  feature: WidgetFeatureManifest,
): string {
  const interactionPath = feature.interaction?.path
  if (typeof interactionPath !== 'string' || !interactionPath.trim()) {
    throw new Error(
      `WIDGET_PATH_MISSING: feature "${feature.id}" has no widget interaction.path`,
    )
  }

  const normalized = normalizeWidgetPath(interactionPath)
  if (
    !normalized
    || normalized.startsWith('../')
    || posixPath.isAbsolute(normalized)
  ) {
    throw new Error(
      `WIDGET_PATH_INVALID: feature "${feature.id}" widget path "${interactionPath}" is invalid`,
    )
  }

  return posixPath.join('widgets', withWidgetExtension(normalized))
}

function assertWidgetSourceFile(
  featureId: string,
  sourcePath: string,
  sourceRelativePath: string,
): void {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(
      `WIDGET_NOT_FOUND: feature "${featureId}" widget source "${sourceRelativePath}" does not exist`,
    )
  }

  const ext = path.extname(sourcePath).toLowerCase()
  if (!WIDGET_SUPPORTED_EXTENSIONS.has(ext)) {
    throw new Error(
      `WIDGET_UNSUPPORTED_TYPE: feature "${featureId}" uses unsupported widget extension "${ext}"`,
    )
  }
}

function resolveWidgetLoader(
  lang: string | undefined,
): 'js' | 'ts' | 'tsx' | 'jsx' {
  const normalized = lang?.toLowerCase()
  if (normalized === 'ts')
    return 'ts'
  if (normalized === 'tsx')
    return 'tsx'
  if (normalized === 'jsx')
    return 'jsx'
  return 'js'
}

function resolveScriptWidgetLoader(
  filePath: string,
): 'js' | 'ts' | 'tsx' | 'jsx' {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.ts')
    return 'ts'
  if (ext === '.tsx')
    return 'tsx'
  if (ext === '.jsx')
    return 'jsx'
  return 'js'
}

function resolveRelativeWidgetImport(
  importerPath: string,
  importPath: string,
  buildDir: string,
): string | null {
  if (!importPath.startsWith('.')) {
    return null
  }

  const widgetsRoot = path.resolve(buildDir, 'widgets')
  const importerDir = path.dirname(importerPath)
  const rawCandidate = path.resolve(importerDir, importPath)
  const candidates = path.extname(rawCandidate)
    ? [rawCandidate]
    : Array.from(WIDGET_SUPPORTED_EXTENSIONS).map(
        ext => `${rawCandidate}${ext}`,
      )

  for (const candidate of candidates) {
    const relative = path.relative(widgetsRoot, candidate)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(
        `WIDGET_PATH_INVALID: relative widget import "${importPath}" escapes widgets directory`,
      )
    }
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }

  return null
}

function createWidgetBundlePlugin(
  buildDir: string,
  featureId: string,
  dependencies: Set<string>,
  styles: Map<string, string>,
): EsbuildPlugin {
  return {
    name: 'tuff-widget-bundle',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point' && path.isAbsolute(args.path)) {
          return { path: args.path }
        }

        if (isAllowedWidgetModule(args.path)) {
          dependencies.add(args.path)
          return {
            path: args.path,
            external: true,
          }
        }

        if (!args.path.startsWith('.')) {
          throw new Error(
            `WIDGET_INVALID_DEPENDENCY: feature "${featureId}" imports unavailable module "${args.path}". Allowed packages: ${WIDGET_ALLOWED_PACKAGES.join(', ')}`,
          )
        }

        const resolved = resolveRelativeWidgetImport(
          args.importer,
          args.path,
          buildDir,
        )
        if (!resolved) {
          throw new Error(
            `WIDGET_NOT_FOUND: feature "${featureId}" relative widget import "${args.path}" from "${args.importer}" does not exist`,
          )
        }

        return { path: resolved }
      })

      build.onLoad({ filter: /\.vue$/ }, async (args) => {
        const source = await fs.readFile(args.path, 'utf-8')
        const stableSourcePath = path.relative(buildDir, args.path).replace(/\\/g, '/')
        if (stableSourcePath.startsWith('../') || path.isAbsolute(stableSourcePath))
          throw new Error(`WIDGET_PATH_INVALID: feature "${featureId}" source escapes build directory`)
        const sourceId = hashWidgetSource(stableSourcePath)
        const parseResult = parse(source, { filename: stableSourcePath })
        if (parseResult.errors.length) {
          const details = parseResult.errors
            .map(error => String(error))
            .join('; ')
          throw new Error(
            `WIDGET_PARSE_ERROR: feature "${featureId}" Vue SFC parse failed for ${args.path}: ${details}`,
          )
        }

        const descriptor = parseResult.descriptor
        const styleContent = descriptor.styles
          .map(style => style.content || '')
          .join('\n')
          .trim()
        if (styleContent)
          styles.set(stableSourcePath, styleContent)

        let scriptCode = 'export default {}'
        if (descriptor.script || descriptor.scriptSetup) {
          scriptCode = compileScript(descriptor, {
            id: sourceId,
            inlineTemplate: false,
          }).content
        }

        const templateResult = descriptor.template
          ? compileTemplate({
              id: sourceId,
              filename: stableSourcePath,
              source: descriptor.template.content,
              compilerOptions: {
                mode: 'module',
              },
            })
          : null
        if (templateResult?.errors.length) {
          const details = templateResult.errors
            .map(error => String(error))
            .join('; ')
          throw new Error(
            `WIDGET_TEMPLATE_ERROR: feature "${featureId}" template compilation failed for ${args.path}: ${details}`,
          )
        }

        return {
          contents: `${scriptCode}\n${templateResult?.code ?? ''}`,
          loader: resolveWidgetLoader(
            descriptor.script?.lang ?? descriptor.scriptSetup?.lang,
          ),
        }
      })

      build.onLoad({ filter: /\.(ts|js|cjs|tsx|jsx)$/ }, async args => ({
        contents: await fs.readFile(args.path, 'utf-8'),
        loader: resolveScriptWidgetLoader(args.path),
      }))
    },
  }
}

function resolveWidgetCompiledAt(): number {
  const sourceDateEpoch = process.env.SOURCE_DATE_EPOCH?.trim()
  if (!sourceDateEpoch)
    return Date.now()
  if (!/^\d+$/.test(sourceDateEpoch))
    throw new Error('SOURCE_DATE_EPOCH must be a non-negative integer in seconds.')

  const seconds = Number(sourceDateEpoch)
  if (!Number.isSafeInteger(seconds))
    throw new Error('SOURCE_DATE_EPOCH exceeds the supported timestamp range.')
  return seconds * 1000
}

async function compileWidgetForPackage(
  context: WidgetCompileContext,
): Promise<WidgetPrecompiledManifestEntry> {
  const esbuild = await import('esbuild')
  const { sourcePath, sourceRelativePath } = resolveWidgetSourceFile(context)
  const source = fs.readFileSync(sourcePath, 'utf-8')
  const ext = path.extname(sourcePath).toLowerCase()
  const baseDependencies = validateWidgetDependencies(
    context.feature.id,
    source,
  )
  const dependencies
    = ext === '.vue' ? ensureVueDependency(baseDependencies) : baseDependencies
  const runtime = resolveWidgetRuntimeFromPath(
    context.feature,
    sourceRelativePath,
  )
  const runtimeStage = resolveWidgetRuntimeStage(runtime)
  const widgetId = makeWidgetId(context.pluginName, context.feature.id)
  const safeId = makeSafeWidgetFileId(widgetId)
  const compiledRelativePath = posixPath.join(
    'widgets',
    WIDGET_COMPILED_DIR,
    `${safeId}.cjs`,
  )
  const metaRelativePath = posixPath.join(
    'widgets',
    WIDGET_COMPILED_DIR,
    `${safeId}.meta.json`,
  )
  const compiledPath = path.resolve(context.buildDir, compiledRelativePath)
  const metaPath = path.resolve(context.buildDir, metaRelativePath)
  const compiledAt = resolveWidgetCompiledAt()
  const hash = hashWidgetSource(source)
  const bundledDependencies = new Set(dependencies)
  const bundledStyles = new Map<string, string>()

  if (ext === '.cjs') {
    const meta: WidgetPrecompiledMeta = {
      featureId: context.feature.id,
      widgetId,
      sourcePath: sourceRelativePath,
      compiledPath: compiledRelativePath,
      runtime,
      runtimeStage,
      hash,
      styles: '',
      dependencies: Array.from(bundledDependencies).sort((left, right) => left.localeCompare(right, 'en')),
      compiledAt,
    }
    const code = `
${source}
const __component = exports.default || module.exports || {}
module.exports = __component
`

    fs.ensureDirSync(path.dirname(compiledPath))
    fs.writeFileSync(compiledPath, code, 'utf-8')
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8')

    return {
      ...meta,
      metaPath: metaRelativePath,
    }
  }

  const result = await esbuild.build({
    entryPoints: [sourcePath],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: 'node24',
    external: [
      ...Array.from(WIDGET_ALLOWED_PACKAGES),
      ...WIDGET_ALLOWED_PACKAGE_PREFIXES.map(prefix => `${prefix}*`),
    ],
    plugins: [
      createWidgetBundlePlugin(
        context.buildDir,
        context.feature.id,
        bundledDependencies,
        bundledStyles,
      ),
    ],
    logLevel: 'silent',
  })
  const bundledCode = result.outputFiles?.[0]?.text ?? ''
  const styles = Array.from(bundledStyles.entries())
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .map(([, style]) => style)
    .join('\n')
    .trim()
  const finalBundle = `
${bundledCode}
const __component = exports.default || module.exports || {}
if (__component && exports.render) {
  __component.render = exports.render
}
module.exports = __component
`
  const meta: WidgetPrecompiledMeta = {
    featureId: context.feature.id,
    widgetId,
    sourcePath: sourceRelativePath,
    compiledPath: compiledRelativePath,
    runtime,
    runtimeStage,
    hash,
    styles,
    dependencies: Array.from(bundledDependencies).sort((left, right) => left.localeCompare(right, 'en')),
    compiledAt,
  }

  fs.ensureDirSync(path.dirname(compiledPath))
  fs.writeFileSync(compiledPath, finalBundle, 'utf-8')
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8')

  return {
    ...meta,
    metaPath: metaRelativePath,
  }
}

function makeDirectoryWidgetFeatureId(widgetRelativePath: string): string {
  const withoutExtension = widgetRelativePath.replace(/\.[^.]+$/, '')
  return `widget.${withoutExtension.replace(/[^\w.-]+/g, '.')}`
}

function isPrivateWidgetSourcePath(widgetRelativePath: string): boolean {
  return widgetRelativePath
    .split('/')
    .some(pathSegment => pathSegment.startsWith('_'))
}

function collectWidgetDirectoryCompileTargets(
  buildDir: string,
  knownSourcePaths: Set<string>,
): WidgetCompileTarget[] {
  const widgetsRoot = path.resolve(buildDir, 'widgets')
  if (!fs.existsSync(widgetsRoot)) {
    return []
  }

  const targets: WidgetCompileTarget[] = []
  const files = globSync('**/*', { cwd: widgetsRoot, nodir: true })
    .map(file => file.replace(/\\/g, '/'))
    .filter((file) => {
      if (file.startsWith(`${WIDGET_COMPILED_DIR}/`))
        return false
      if (isPrivateWidgetSourcePath(file))
        return false

      return WIDGET_SUPPORTED_EXTENSIONS.has(path.extname(file).toLowerCase())
    })
    .sort()

  for (const file of files) {
    const sourceRelativePath = posixPath.join('widgets', file)
    if (knownSourcePaths.has(sourceRelativePath))
      continue

    targets.push({
      feature: {
        id: makeDirectoryWidgetFeatureId(file),
        interaction: {
          type: 'widget',
          path: file,
        },
      },
      sourceRelativePath,
    })
  }

  return targets
}

async function compilePackageWidgets(
  manifest: IManifest,
  buildDir: string,
  opts: ReturnType<typeof resolveOptions>,
  chalk: Chalk,
): Promise<WidgetPrecompiledManifestEntry[]> {
  const features = Array.isArray(manifest.features) ? manifest.features : []
  const widgetFeatures = features.filter(
    (feature): feature is WidgetFeatureManifest =>
      Boolean(feature?.id)
      && feature.interaction?.type === 'widget'
      && typeof feature.interaction?.path === 'string',
  )

  const knownSourcePaths = new Set<string>()
  const compileTargets = widgetFeatures.map((feature) => {
    const sourceRelativePath = resolveWidgetSourceRelativePath(feature)
    knownSourcePaths.add(sourceRelativePath)
    return { feature, sourceRelativePath }
  })
  compileTargets.push(
    ...collectWidgetDirectoryCompileTargets(buildDir, knownSourcePaths),
  )

  if (!compileTargets.length) {
    return []
  }

  console.info(
    chalk.bgBlack.white(' Talex-Touch ')
    + chalk.blueBright(` Precompiling ${compileTargets.length} widget(s)...`),
  )

  const entries: WidgetPrecompiledManifestEntry[] = []
  for (const { feature, sourceRelativePath } of compileTargets) {
    const entry = await compileWidgetForPackage({
      root: opts.root,
      buildDir,
      widgetsDir: opts.widgetsDir,
      pluginName: manifest.name,
      feature,
      sourceRelativePath,
    })
    entries.push(entry)
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.gray(
        ` Precompiled widget ${feature.id} -> ${toPosixPath(entry.compiledPath)}`,
      ),
    )
  }

  return entries
}

/**
 * Bundle index/ folder into a single index.js using esbuild
 */
async function bundleIndexFolder(
  config: IndexBuildConfig,
  buildDir: string,
  manifest: { name: string, version: string },
  root: string,
  chalk: Chalk,
): Promise<boolean> {
  try {
    const esbuild = await import('esbuild')
    const sourcePath = path.relative(root, config.entry).replace(/\\/g, '/')

    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.blueBright(` Bundling ${sourcePath} to index.js...`),
    )

    const startTime = Date.now()
    const aliasRoot = path.dirname(config.entry)
    const result = await esbuild.build({
      entryPoints: [config.entry],
      bundle: true,
      format: config.format || 'cjs',
      target: config.target || 'node24',
      platform: 'node',
      outfile: path.join(buildDir, 'index.js'),
      external: config.external || ['electron'],
      minify: config.minify ?? true,
      sourcemap: config.sourcemap ?? false,
      banner: {
        js: `/* Tuff Prelude bundle: ${config.source} -> index.js */`,
      },
      define: {
        __PLUGIN_NAME__: JSON.stringify(manifest.name),
        __PLUGIN_VERSION__: JSON.stringify(manifest.version),
      },
      alias: {
        '@': aliasRoot,
        '~': aliasRoot,
      },
      logLevel: 'warning',
    })

    const duration = Date.now() - startTime
    if (result.errors.length > 0) {
      console.error(
        chalk.bgRed.white(' ERROR ')
        + chalk.red(' Prelude bundling failed:'),
      )
      result.errors.forEach(err => console.error(chalk.red(`  - ${err.text}`)))
      return false
    }

    const outputPath = path.join(buildDir, 'index.js')
    const stats = fs.statSync(outputPath)
    const sizeKb = (stats.size / 1024).toFixed(1)
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.greenBright(` Prelude bundled successfully (${sizeKb}kb) in ${duration}ms`),
    )
    return true
  }
  catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(
      chalk.bgRed.white(' ERROR ')
      + chalk.red(` Failed to bundle Prelude: ${message}`),
    )
    return false
  }
}

function assertPluginPackagePolicy(
  result: PluginPackagePolicyResult,
  phase: string,
): asserts result is Extract<PluginPackagePolicyResult, { ok: true }> {
  if (result.ok)
    return
  throw new Error(
    `Plugin package policy failed during ${phase}: ${result.violations
      .map(formatPluginPackageViolation)
      .join('; ')}`,
  )
}

export async function build(userOptions?: Options) {
  const opts = resolveOptions(userOptions)
  const { default: chalk } = await import('chalk')
  const sourceManifestPath = path.resolve(opts.root, opts.manifest)
  if (!fs.existsSync(sourceManifestPath)) {
    throw new Error(`Manifest not found: ${sourceManifestPath}`)
  }
  const sourceManifest = JSON.parse(
    fs.readFileSync(sourceManifestPath, 'utf-8'),
  ) as IManifest
  assertPluginPackagePolicy(
    validatePluginPackagePolicy({
      profile: 'source-manifest',
      manifest: sourceManifest,
    }),
    'source validation',
  )

  const distPath = path.resolve(opts.root, opts.outDir)
  const outDir = path.resolve(opts.root, opts.outDir, 'out')
  const buildDir = path.resolve(opts.root, opts.outDir, 'build')

  console.log('\n\n\n')

  // Check version sync before building
  const versionSyncResult = await checkVersionSync(opts, chalk)
  if (versionSyncResult.synced && versionSyncResult.version) {
    sourceManifest.version = versionSyncResult.version
  }

  // 步骤1：备份 Vite 构建产物到 dist/out
  // Prior package artifacts are not build output, so none of them feed back into the next package.
  const viteOutputEntries = fs.existsSync(distPath)
    ? fs.readdirSync(distPath).filter(entry => !isGeneratedPackageOutputEntry(entry))
    : []
  // `tuff builder` run again without a new Vite build, as after a failed security scan, finds
  // nothing new in dist/: the build is still what the last run moved into dist/out, and clearing
  // that would package the plugin without its pages and report success.
  if (viteOutputEntries.length === 0 && fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    console.warn(
      chalk.bgYellow.black(' WARNING ')
      + chalk.yellow(
        ` No new Vite output in ${opts.outDir}/, packaging the previous run's ${opts.outDir}/out/ again`,
      ),
    )
  }
  else {
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.blueBright(
        ` Backing up Vite build output to ${opts.outDir}/out/...`,
      ),
    )

    fs.rmSync(outDir, { recursive: true, force: true })
    fs.mkdirSync(outDir, { recursive: true })
    for (const entry of viteOutputEntries) {
      fs.moveSync(path.join(distPath, entry), path.join(outDir, entry), { overwrite: true })
    }

    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.greenBright(` Vite output backed up to ${opts.outDir}/out/`),
    )
  }

  // 步骤2：收集文件到 dist/build
  console.info(
    chalk.bgBlack.white(' Talex-Touch ')
    + chalk.blueBright(` Collecting files to ${opts.outDir}/build/...`),
  )

  fs.rmSync(buildDir, { recursive: true, force: true })
  fs.mkdirSync(buildDir, { recursive: true })

  // 2.1 复制 Vite 产物
  if (fs.existsSync(outDir)) {
    fs.copySync(outDir, buildDir)
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.greenBright(` Vite output copied to ${opts.outDir}/build/`),
    )
  }

  // 2.2 复制插件文件
  const filesToCopy = [
    { from: opts.widgetsDir, to: 'widgets' },
    { from: 'preload.js', to: 'preload.js' },
    { from: 'README.md', to: 'README.md' },
    { from: 'help.md', to: 'help.md' },
  ]
  const rawHelpFile = (sourceManifest as { helpFile?: unknown } | undefined)?.helpFile
  const declaredHelpFile = typeof rawHelpFile === 'string' ? rawHelpFile.trim() : ''
  if (declaredHelpFile && declaredHelpFile !== 'help.md' && !path.isAbsolute(declaredHelpFile) && !declaredHelpFile.includes('..')) {
    const resolvedHelp = path.resolve(opts.root, declaredHelpFile)
    const rootWithSep = opts.root.endsWith(path.sep) ? opts.root : `${opts.root}${path.sep}`
    if (resolvedHelp.startsWith(rootWithSep)) {
      filesToCopy.push({ from: declaredHelpFile, to: declaredHelpFile })
    }
  }

  for (const file of filesToCopy) {
    const source = path.resolve(opts.root, file.from)
    const destination = path.join(buildDir, file.to)
    if (fs.existsSync(source)) {
      fs.copySync(source, destination)
      console.info(
        chalk.bgBlack.white(' Talex-Touch ')
        + chalk.gray(` Copied ${file.from}`),
      )
    }
  }

  // 2.2.1 Handle custom assets copy
  if (opts.assets?.copy && opts.assets.copy.length > 0) {
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.blueBright(' Copying custom assets...'),
    )
    for (const pattern of opts.assets.copy) {
      const files = globSync(pattern, {
        cwd: opts.root,
        nodir: true,
        ignore: opts.assets.exclude || [],
      })
      for (const file of files) {
        const source = path.resolve(opts.root, file)
        const destination = path.join(buildDir, file)
        fs.ensureDirSync(path.dirname(destination))
        fs.copySync(source, destination)
      }
      if (files.length > 0) {
        console.info(
          chalk.bgBlack.white(' Talex-Touch ')
          + chalk.gray(` Copied ${files.length} files from ${pattern}`),
        )
      }
    }
  }

  // 2.2.2 Handle index.js: root index wins unless manifest explicitly selects Prelude/index.
  const manifestData = sourceManifest
  const manifestPreludeConfig = normalizeIndexConfig(
    manifestData?.build?.prelude,
    'manifest.build.prelude',
  )
  const manifestIndexConfig = normalizeIndexConfig(
    manifestData?.build?.index,
    'manifest.build.index',
  )
  const indexConfig = resolveIndexBundleConfig(
    opts,
    manifestPreludeConfig,
    manifestIndexConfig,
  )

  if (indexConfig) {
    const bundleSuccess = await bundleIndexFolder(
      indexConfig,
      buildDir,
      manifestData,
      opts.root,
      chalk,
    )
    if (!bundleSuccess)
      throw new Error('Failed to bundle Prelude')
  }
  else {
    // Fallback: copy existing index.js (root index.js has higher precedence by default)
    const indexSource = path.resolve(opts.root, 'index.js')
    const indexDest = path.join(buildDir, 'index.js')
    if (fs.existsSync(indexSource)) {
      fs.copySync(indexSource, indexDest)
      console.info(
        chalk.bgBlack.white(' Talex-Touch ') + chalk.gray(' Copied index.js'),
      )
    }
  }

  // 2.3 合并 assets 目录（三方合并）
  await mergeAssets(chalk, buildDir, opts)

  // 2.4 生成配置文件
  console.info(
    chalk.bgBlack.white(' Talex-Touch ')
    + chalk.blueBright(' Generating manifest.json ...'),
  )

  const manifest = structuredClone(sourceManifest)
  const compiledWidgets = await compilePackageWidgets(
    manifest,
    buildDir,
    opts,
    chalk,
  )
  if (compiledWidgets.length) {
    manifest.build = {
      ...(manifest.build ?? {}),
      widgets: compiledWidgets,
    }
  }

  console.info(
    chalk.bgBlack.white(' Talex-Touch ')
    + chalk.greenBright(' Manifest.json generated successfully!'),
  )

  // 步骤3：生成目标格式包（tpex / npm / both）
  const packageFormat = resolveBuildPackageFormat({
    format: opts.format,
    npm: opts.npm,
  })
  const shouldEmitTpex = packageFormat === 'tpex' || packageFormat === 'both'
  const shouldEmitNpm = packageFormat === 'npm' || packageFormat === 'both'

  finalizeBuildManifest(manifest, buildDir)

  if (shouldEmitTpex) {
    const tpexPath = await compressPlugin(manifest, buildDir, opts, chalk)
    assertPluginPackagePolicy(
      validatePluginPackagePolicy({
        profile: 'staged-package',
        manifest,
        entries: collectPackageEntries(buildDir),
        archiveSize: fs.statSync(tpexPath).size,
      }),
      'archive size validation',
    )
    const securityWaivers = resolveSecurityScanWaivers({
      root: opts.root,
      waiversPath: opts.securityWaivers,
    })
    const securityScan = scanBuiltPluginPackage({
      packagePath: tpexPath,
      waivers: securityWaivers,
    })
    assertPluginSecurityScan(securityScan, securityWaivers)
    const waivedFindings = securityScan.findings.filter(finding => finding.waiver)
    for (const finding of waivedFindings) {
      // Waived findings must stay visible: a package that ships with accepted risk should say so
      // on every build, not only in the file nobody opens.
      console.warn(
        `Security finding waived: ${finding.code} ${finding.location.path}`
        + ` [by ${finding.waiver?.owner}, expires ${finding.waiver?.expiresAt}]`,
      )
    }
    if (securityScan.decision === 'review-required') {
      console.warn(
        `Plugin security scan requires review (${securityScan.findings.length} finding(s)).`,
      )
    }

    // Check plugin size
    checkPluginSize(tpexPath, opts.maxSizeMB, chalk)

    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.greenBright(
        ` Export plugin ${manifest.name}-${manifest.version}.tpex successfully!`,
      ),
    )
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.cyan(` Output path: ${chalk.yellow(tpexPath)}`),
    )
  }

  if (shouldEmitNpm) {
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.blueBright(` Staging npm plugin package in ${opts.outDir}/npm/...`),
    )
    const npmResult = await packNpmPlugin({
      root: opts.root,
      outDir: opts.outDir,
      buildDir,
      manifest: opts.manifest,
      packageName: opts.npmPackageName,
      access: opts.npmAccess,
      securityWaivers: opts.securityWaivers,
    })
    const waivedFindings = npmResult.securityScan.findings.filter(finding => finding.waiver)
    for (const finding of waivedFindings) {
      console.warn(
        `Security finding waived: ${finding.code} ${finding.location.path}`
        + ` [by ${finding.waiver?.owner}, expires ${finding.waiver?.expiresAt}]`,
      )
    }
    if (npmResult.securityScan.decision === 'review-required') {
      console.warn(
        `NPM plugin security scan requires review (${npmResult.securityScan.findings.length} finding(s)).`,
      )
    }
    if (npmResult.tarballPath) {
      checkPluginSize(npmResult.tarballPath, opts.maxSizeMB, chalk)
    }
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.greenBright(
        ` Export npm plugin ${npmResult.packageName}@${npmResult.version} successfully!`,
      ),
    )
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.cyan(` NPM staging dir: ${chalk.yellow(npmResult.npmDir)}`),
    )
    if (npmResult.tarballPath) {
      console.info(
        chalk.bgBlack.white(' Talex-Touch ')
        + chalk.cyan(` NPM tarball: ${chalk.yellow(npmResult.tarballPath)}`),
      )
    }
  }

  console.log('\n\n\n')
}

interface IManifest {
  name: string
  version: string
  description: string
  features?: WidgetFeatureManifest[]
  _files?: Record<string, string>
  _signature?: string
  dev: {
    enable: boolean
    address: string
    source: boolean
  }
  build?: {
    files?: string[]
    prelude?: IndexConfigOverride
    index?: IndexConfigOverride
    widgets?: WidgetPrecompiledManifestEntry[]
    secret?: {
      pos: string
      addon: string[]
    }
    verify?: {
      enable: boolean
      online: 'custom' | 'always' | 'once'
    }
    version?: {
      update: 'auto' | 'ask' | 'readable'
      downgrade: boolean
    }
  }
}

async function mergeAssets(
  chalk: Chalk,
  buildDir: string,
  opts: ReturnType<typeof resolveOptions>,
) {
  const assetsDir = path.resolve(opts.root, 'assets')
  const srcAssetsDir = path.resolve(opts.root, opts.sourceDir, 'assets')
  const buildAssetsDir = path.join(buildDir, 'assets')

  const assetsExists = fs.existsSync(assetsDir)
  const srcAssetsExists = fs.existsSync(srcAssetsDir)
  const buildAssetsExists = fs.existsSync(buildAssetsDir)

  if (!assetsExists && !srcAssetsExists) {
    // 没有额外的 assets 目录需要合并
    if (buildAssetsExists) {
      console.info(
        chalk.bgBlack.white(' Talex-Touch ')
        + chalk.gray(' Using Vite assets only'),
      )
    }

    return
  }

  console.info(
    chalk.bgBlack.white(' Talex-Touch ')
    + chalk.blueBright(' Merging assets directories...'),
  )

  // 获取所有三个目录的文件列表
  const buildAssets = buildAssetsExists
    ? globSync('**/*', { cwd: buildAssetsDir, nodir: true })
    : []
  const userAssets = assetsExists
    ? globSync('**/*', { cwd: assetsDir, nodir: true })
    : []
  const srcAssets = srcAssetsExists
    ? globSync('**/*', { cwd: srcAssetsDir, nodir: true })
    : []

  // 检测所有冲突（三方冲突检测）
  const conflicts: Array<{ file: string, sources: string[] }> = []

  // 检查 buildAssets 与 userAssets 的冲突
  for (const file of userAssets) {
    if (buildAssets.includes(file)) {
      const existing = conflicts.find(c => c.file === file)
      if (existing) {
        existing.sources.push('assets/')
      }
      else {
        conflicts.push({
          file,
          sources: [`${opts.outDir}/build/assets/`, 'assets/'],
        })
      }
    }
  }

  // 检查 buildAssets 与 srcAssets 的冲突
  for (const file of srcAssets) {
    if (buildAssets.includes(file)) {
      const existing = conflicts.find(c => c.file === file)
      if (existing) {
        if (!existing.sources.includes(`${opts.sourceDir}/assets/`))
          existing.sources.push(`${opts.sourceDir}/assets/`)
      }
      else {
        conflicts.push({
          file,
          sources: [
            `${opts.outDir}/build/assets/`,
            `${opts.sourceDir}/assets/`,
          ],
        })
      }
    }
  }

  // 检查 userAssets 与 srcAssets 的冲突
  for (const file of srcAssets) {
    if (userAssets.includes(file)) {
      const existing = conflicts.find(c => c.file === file)
      if (existing) {
        if (!existing.sources.includes(`${opts.sourceDir}/assets/`))
          existing.sources.push(`${opts.sourceDir}/assets/`)
      }
      else {
        conflicts.push({
          file,
          sources: ['assets/', `${opts.sourceDir}/assets/`],
        })
      }
    }
  }

  if (conflicts.length > 0) {
    console.error(
      chalk.bgRed.white(' ERROR ')
      + chalk.red(' Assets merge conflict detected:'),
    )
    for (const conflict of conflicts) {
      console.error(
        chalk.red(`  - ${conflict.file} (in: ${conflict.sources.join(', ')})`),
      )
    }

    throw new Error(
      'Assets merge conflict: same file exists in multiple asset directories',
    )
  }

  // 创建 assets 目录（如果不存在）
  if (!buildAssetsExists)
    fs.mkdirSync(buildAssetsDir, { recursive: true })

  // 复制 assets
  if (assetsExists) {
    fs.copySync(assetsDir, buildAssetsDir)
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.greenBright(` Merged assets/ into ${opts.outDir}/build/assets/`),
    )
  }

  // 复制 src/assets
  if (srcAssetsExists) {
    fs.copySync(srcAssetsDir, buildAssetsDir)
    console.info(
      chalk.bgBlack.white(' Talex-Touch ')
      + chalk.greenBright(
        ` Merged ${opts.sourceDir}/assets/ into ${opts.outDir}/build/assets/`,
      ),
    )
  }

  console.info(
    chalk.bgBlack.white(' Talex-Touch ')
    + chalk.greenBright(' Assets merged successfully!'),
  )
}

function finalizeBuildManifest(manifest: IManifest, buildDir: string): void {
  // Generate file hashes and signature
  const filesInBuild = globSync('**/*', {
    cwd: buildDir,
    nodir: true,
    absolute: true,
    dot: true,
  })
  const filesToHash = filesInBuild.filter((file) => {
    const relPath = path.relative(buildDir, file).replace(/\\/g, '/')
    return relPath !== 'manifest.json' && relPath !== 'key.talex'
  })

  manifest._files = generateFilesSha256(filesToHash, buildDir)
  manifest._signature = generateSignature(manifest._files)

  manifest.dev = {
    ...manifest.dev,
    enable: false,
    address: '',
    source: false,
  }

  // Write the final manifest with signature
  fs.writeFileSync(
    path.join(buildDir, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
  )

  assertPluginPackagePolicy(
    validatePluginPackagePolicy({
      profile: 'staged-package',
      manifest,
      entries: collectPackageEntries(buildDir),
    }),
    'staged package validation',
  )
}

async function compressPlugin(
  manifest: IManifest,
  buildDir: string,
  opts: ReturnType<typeof resolveOptions>,
  chalk: Chalk,
): Promise<string> {
  const buildConfig = manifest.build || {
    files: [],
    secret: {
      pos: 'TalexTouch',
      addon: ['windows', 'darwin', 'linux'],
    },
    version: {
      update: 'auto',
      downgrade: false,
    },
  }

  buildConfig.files = [buildDir]

  const buildPath = path.resolve(
    opts.root,
    opts.outDir,
    `${manifest.name.replace(/\//g, '-')}-${manifest.version}.tpex`,
  )

  const tCompress = new TalexCompress(buildConfig.files, buildPath)

  const p = new cliProgress.SingleBar({
    format: '{step} | {bar} | {percentage}% | {value}/{total} Chunks',
    barCompleteChar: '\u2588',
    barIncompleteChar: '\u2591',
    hideCursor: true,
  })

  tCompress.on('progress', (bytes: number) => p.update(bytes))
  tCompress.on('stats', (e: any) => {
    if (e.type === 'start') {
      p.start(e.totalFiles, 0, { step: 'Calculating file sizes' })
    }
    else if (e === -1) {
      p.stop()
      p.start(tCompress.totalBytes, 0, { step: 'Compressing files' })
    }
    else if (e.type === 'progress') {
      p.increment()
    }
  })
  tCompress.on('err', (msg: any) => console.error(msg))
  tCompress.on('flush', () => {
    p.stop()
    // 不清理 dist/build 目录，保留用于调试
  })

  tCompress.setLimit(new CompressLimit(0, 0))

  console.log('\n')
  console.info(
    chalk.bgBlack.white(' Talex-Touch ')
    + chalk.greenBright(' Start compressing plugin files...'),
  )
  console.log('\n')

  await tCompress.compress()

  return path.resolve(buildPath)
}
