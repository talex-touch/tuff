import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const currentDir = dirname(fileURLToPath(import.meta.url))
const pkgRoot = resolve(currentDir, '..')

const STYLE_PARTS = [
  'base',
  'button',
  'card',
  'input-field',
  'forms-extra',
  'interactive',
  'display',
  'overlay-extra',
  'phase2b-data',
  'phase2b-controls',
  'phase2b-overlays',
  'layout',
]

export function buildStyles(rootDir = pkgRoot) {
  const srcDir = join(rootDir, 'src')
  const outDir = join(rootDir, 'dist')
  mkdirSync(outDir, { recursive: true })

  const chunks = {}
  const combinedParts = []

  for (const name of STYLE_PARTS) {
    const css = readFileSync(join(srcDir, `${name}.css`), 'utf8').trim()
    chunks[name] = css
    writeFileSync(join(outDir, `${name}.css`), `${css}\n`)
    combinedParts.push(css)
  }

  const combinedCss = `${combinedParts.join('\n\n')}\n`
  writeFileSync(join(outDir, 'style.css'), combinedCss)

  const indexJs = [
    `export const STYLES_CSS = ${JSON.stringify(combinedCss)};`,
    `export const STYLE_PARTS = ${JSON.stringify(chunks, null, 2)};`,
    'export default STYLES_CSS;',
    '',
  ].join('\n')

  const indexDts = [
    'export declare const STYLES_CSS: string',
    'export declare const STYLE_PARTS: Readonly<Record<string, string>>',
    'export default STYLES_CSS',
    '',
  ].join('\n')

  writeFileSync(join(outDir, 'index.js'), indexJs)
  writeFileSync(join(outDir, 'index.d.ts'), indexDts)

  return { combinedCss, chunks }
}

const currentFile = fileURLToPath(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === currentFile) {
  const { combinedCss } = buildStyles(pkgRoot)
  console.log(`[tuffex-v1-styles] Built ${STYLE_PARTS.length} pure CSS modules (${combinedCss.length} bytes)`)
}
