import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { build } from 'vite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgRoot = resolve(__dirname, '..')
const srcRoot = resolve(pkgRoot, 'src')
const distRoot = resolve(pkgRoot, 'dist')
const pkg = JSON.parse(readFileSync(resolve(pkgRoot, 'package.json'), 'utf-8'))

const externalDeps = Array.from(
  new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]),
)

async function main() {
  await mkdir(distRoot, { recursive: true })
  if (!existsSync(resolve(distRoot, 'style.css')))
    await writeFile(resolve(distRoot, 'style.css'), '')

  const dirents = await readdir(srcRoot, { withFileTypes: true })
  const entries = {}
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name === '__tests__')
      continue
    const entry = resolve(srcRoot, dirent.name, 'index.ts')
    if (existsSync(entry))
      entries[dirent.name] = entry
  }

  const componentNames = Object.keys(entries)
  if (componentNames.length === 0)
    return

  const result = await build({
    configFile: false,
    root: pkgRoot,
    logLevel: 'warn',
    build: {
      target: 'esnext',
      minify: false,
      cssMinify: true,
      cssCodeSplit: true,
      write: false,
      rollupOptions: {
        external: id => !/\.css(?:\?|$)/.test(id)
          && externalDeps.some(dep => id === dep || id.startsWith(`${dep}/`)),
        input: entries,
        preserveEntrySignatures: 'strict',
        output: {
          exports: 'named',
          format: 'es',
          entryFileNames: '[name].js',
        },
      },
    },
    plugins: [vue()],
  })

  const outputs = Array.isArray(result) ? result.flatMap(item => item.output) : result.output
  const cssAssets = new Map()
  const chunks = new Map()
  for (const output of outputs) {
    if (output.type === 'asset' && output.fileName?.endsWith('.css'))
      cssAssets.set(output.fileName, String(output.source))
    if (output.type === 'chunk' && output.fileName)
      chunks.set(output.fileName, output)
  }

  const CHARSET_RE = /@charset\s+"[^"]*";\s*/gi

  for (const output of outputs) {
    if (output.type !== 'chunk' || !output.isEntry || !output.name)
      continue
    const collected = []
    const visited = new Set()
    const seenCss = new Set()

    const walk = (fileName) => {
      if (visited.has(fileName))
        return
      visited.add(fileName)
      const chunk = chunks.get(fileName)
      if (!chunk)
        return
      for (const cssFile of chunk.viteMetadata?.importedCss ?? []) {
        if (typeof cssFile === 'string' && !seenCss.has(cssFile)) {
          seenCss.add(cssFile)
          const src = cssAssets.get(cssFile)
          if (typeof src === 'string' && src.trim().length > 0)
            collected.push(src)
        }
      }
      for (const imp of chunk.imports ?? [])
        walk(imp)
    }

    walk(output.fileName)

    const needsCharset = collected.some(part => CHARSET_RE.test(part))
    CHARSET_RE.lastIndex = 0
    const body = [...new Set(
      collected.map(part => part.replace(CHARSET_RE, '').trim()).filter(Boolean),
    )].join('\n')
    const finalCss = needsCharset && body.length > 0 ? `@charset "UTF-8";\n${body}` : body

    const compDist = resolve(distRoot, output.name)
    await mkdir(compDist, { recursive: true })
    await writeFile(resolve(compDist, 'style.css'), finalCss)
  }
}

await main()
