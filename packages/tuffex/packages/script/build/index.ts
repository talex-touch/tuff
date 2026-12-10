import { series, dest, src, parallel } from 'gulp'
import type { TaskFunction } from 'gulp'
import autoPrefixer from 'gulp-autoprefixer'
import * as sassLang from 'sass'
import { Buffer } from 'node:buffer'
import { Transform } from 'node:stream'
import { copyFile, mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { delPath } from './del.ts'
import { distPath, publishedDistPath } from './dist-path.ts'
import { replaceTree } from './replace-tree.ts'
import run from './run.ts'
import { buildComponentStyles } from './component-styles.ts'
import { fixComponentDeclarations } from './component-declarations.ts'
import '../../../config/env.ts'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const componentPath = resolve(__dirname, '../../components')
const baseStyleSourcePath = resolve(componentPath, 'style/index.scss')
const tokensStyleSourcePath = resolve(componentPath, 'style/tokens.scss')
const mixinsStyleSourcePath = resolve(componentPath, 'style/mixins.scss')

/**
 * Every step writes into a staging directory, whose files are moved over `dist`
 * only once the whole build has passed.
 *
 * Building in place deleted `dist` first and took ~30 s to write it back, so the
 * Nexus dev server answering from it 500ed on every page that needed a file not
 * written yet (`base.css` lands last), and a step that failed left the package
 * with no usable dist until the next successful build. The pid keeps two
 * concurrent builds out of each other's way.
 */
const stagingRoot = resolve(publishedDistPath, '../.cache')
const stagingPath = resolve(stagingRoot, `dist-next-${process.pid}`)

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Staging left behind by a build that was killed before it could clean up. */
async function removeAbandonedStaging() {
  const names = await readdir(stagingRoot).catch(() => [] as string[])
  await Promise.all(names.map(async (name) => {
    const pid = Number(/^dist-next-(\d+)$/.exec(name)?.[1])
    if (pid && !isRunning(pid))
      await delPath(resolve(stagingRoot, name))
  }))
}

/** This build's staging, and the directory holding it once no other build uses it. */
async function removeStaging() {
  await delPath(stagingPath)
  await rmdir(stagingRoot).catch(() => {})
}

export const prepareDist = async () => {
  await removeAbandonedStaging()
  await delPath(stagingPath)
  process.env.TUFFEX_DIST_DIR = stagingPath
}

/** File by file rather than as one directory; `replaceTree` says why. */
export const publishDist = async () => {
  await replaceTree(stagingPath, publishedDistPath)
  delete process.env.TUFFEX_DIST_DIR
  await removeStaging()
}

/**
 * gulp-sass 5.x only speaks Dart Sass's legacy render/renderSync API, which is
 * deprecated and slated for removal in Sass 2.0 — bumping the sass catalog entry
 * past that would break the build outright with "renderSync is not a function".
 * This is the same pipeline stage on the modern compile() API, as a plain stream
 * so no replacement gulp plugin is needed.
 */
function sass() {
  return new Transform({
    objectMode: true,
    transform(file: any, _encoding, done) {
      // Partials are only ever @use'd by an entry file; compiling one directly
      // would emit a stray stylesheet, which gulp-sass also skipped.
      if (file.isNull() || basename(file.path).startsWith('_')) {
        done(null, undefined)
        return
      }

      try {
        // Compressed for the same reason the component build minifies its CSS:
        // this stylesheet ships as-is, and no consumer tree-shakes it.
        const result = sassLang.compile(file.path, { loadPaths: [dirname(file.path)], style: 'compressed' })
        file.contents = Buffer.from(result.css)
        file.path = file.path.replace(/\.s[ac]ss$/, '.css')
        done(null, file)
      }
      catch (error) {
        done(error as Error)
      }
    },
  })
}

export const buildStyle = () => {
  return src(`${componentPath}/src/**/src/style/**/*.scss`)
    .pipe(sass())
    .pipe(autoPrefixer())
    .pipe(dest(`${distPath()}/es`))
}

export const buildBaseStyle = () => {
  return src([`${componentPath}/style/index.scss`, `${componentPath}/style/tokens.scss`])
    .pipe(sass())
    .pipe(autoPrefixer())
    .pipe(dest(`${distPath()}/es`))
}

export const buildComponent = async () => {
  return run("pnpm run build", componentPath);
}

/**
 * Ships the on-demand style plugin as `@talex-touch/tuffex/vite`.
 *
 * Component stylesheets carry only their own rules, so a consumer needs the
 * dependency closure imported alongside them. The plugin is what works that out
 * — publishing it is what makes the documented setup something a consumer
 * outside this repo can actually follow.
 */
export const buildVitePlugin = async () => {
  const outDir = resolve(distPath(), 'vite')
  await mkdir(outDir, { recursive: true })

  const source = resolve(__dirname, 'on-demand-style-plugin.ts')
  const { build: viteBuild } = await import('vite')

  // Baked in rather than looked up at runtime: a published plugin that has to
  // locate a JSON file inside its own package is at the mercy of the consumer's
  // resolution rules, and when it comes up empty it injects one stylesheet
  // instead of the closure — a silently under-styled page, with no error.
  const styleDeps = await readFile(resolve(distPath(), 'es/style-deps.json'), 'utf-8')
  const lazyStyleDeps = await readFile(resolve(distPath(), 'es/style-lazy-deps.json'), 'utf-8')

  await viteBuild({
    configFile: false,
    logLevel: 'warn',
    define: { __TUFFEX_STYLE_DEPS__: styleDeps.trim(), __TUFFEX_LAZY_STYLE_DEPS__: lazyStyleDeps.trim() },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'node20',
      minify: false,
      lib: { entry: source, formats: ['es'], fileName: () => 'index.js' },
      rollupOptions: {
        // Vite is the host's own; everything else here is a node builtin.
        external: (id: string) => id === 'vite' || id.startsWith('node:'),
      },
    },
  })

  await writeFile(
    resolve(outDir, 'index.d.ts'),
    [
      `import type { Plugin } from 'vite'`,
      ``,
      `export interface TuffexOnDemandStylePluginOptions {`,
      `  enabled?: boolean`,
      `  styleDeps?: Record<string, string[]>`,
      `  lazyStyleDeps?: Record<string, string[]>`,
      `  componentDistRoot?: string`,
      `}`,
      ``,
      `export declare function expandStyleClosure(componentNames: string[], styleDeps: Record<string, string[]>): string[]`,
      `export declare function tuffexOnDemandStylePlugin(options?: TuffexOnDemandStylePluginOptions): Plugin`,
      `export default tuffexOnDemandStylePlugin`,
      ``,
    ].join('\n'),
  )
}

async function readBaseStyle(): Promise<string> {
  const generatedCandidates = [
    resolve(distPath(), 'es/index.css'),
    resolve(distPath(), 'es/base.css'),
  ]

  for (const candidate of generatedCandidates) {
    try {
      return await readFile(candidate, 'utf-8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  return sassLang.compile(baseStyleSourcePath, { style: 'compressed' }).css
}

async function readTokensStyle(): Promise<string> {
  const generatedCandidates = [
    resolve(distPath(), 'es/tokens.css'),
  ]

  for (const candidate of generatedCandidates) {
    try {
      return await readFile(candidate, 'utf-8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  return sassLang.compile(tokensStyleSourcePath, { style: 'compressed' }).css
}

export const buildStyleEntry = async () => {
  const dist = distPath()
  await mkdir(resolve(dist, 'es'), { recursive: true })
  const [baseStyle, tokensStyle] = await Promise.all([readBaseStyle(), readTokensStyle()])
  await Promise.all([
    writeFile(resolve(dist, 'es/base.css'), baseStyle),
    writeFile(resolve(dist, 'es/tokens.css'), tokensStyle),
    copyFile(mixinsStyleSourcePath, resolve(dist, 'es/mixins.scss')),
    rm(resolve(dist, 'es/index.css'), { force: true }),
  ])
  await writeFile(resolve(dist, 'style.css'), '@import "./es/components.css";\n')
}

const steps: TaskFunction = series(
  async () => prepareDist(),
  parallel(
    async () => buildStyle(),
    async () => buildBaseStyle(),
    async () => buildComponent()
  ),
  async () => fixComponentDeclarations(),
  async () => buildComponentStyles(),
  async () => buildStyleEntry(),
  async () => buildVitePlugin(),
  async () => publishDist(),
)

/** A failed step leaves `dist` as it was and takes only its own staging directory with it. */
const build: TaskFunction = done => steps((error?: Error | null) => {
  if (error)
    void removeStaging()
  done(error)
})

export default build
