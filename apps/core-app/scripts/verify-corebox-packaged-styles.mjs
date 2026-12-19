import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import { parse as parseSfc } from '@vue/compiler-sfc'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const coreAppRoot = path.resolve(__dirname, '..')
const defaultRendererOutDir = path.resolve(coreAppRoot, 'out', 'renderer')
const defaultMainOutDir = path.resolve(coreAppRoot, 'out', 'main')

/**
 * Required selectors in the eager CoreBox entry stylesheet (`corebox.html` -> `<link>`).
 * Covers TuffEx base tokens, Shell tokens, shared renderer styles (`styles/index.scss`),
 * and first-paint CoreBox TuffEx primitives (`TxBaseSurface`, `TxPrismGlow`, `TxIcon`, `TxScroll`).
 */
export const REQUIRED_COREBOX_ENTRY_CSS_SELECTORS = [
  '--tx-color-primary',
  '--tx-fill-color',
  '--shell-surface',
  '--shell-border',
  '.fake-background',
  '.transition-cubic',
  'body>:not(#app)',
  'html.tuff-compositor-frozen',
  '.tx-base-surface',
  '.tx-prism-glow',
  '.tuff-icon',
  '.tx-scroll',
  '.i-ri-fire-line',
  '.i-ri-lightbulb-line'
]

/**
 * Required TuffEx component selectors across all emitted `corebox-*.css` chunks (entry + lazy).
 * Prevents `tuffexOnDemandStylePlugin` regressions where packaged CoreBox strips component CSS.
 */
export const REQUIRED_COREBOX_TUFFEX_COMPONENT_SELECTORS = [
  '.tx-button',
  '.tx-input',
  '.tuff-switch',
  '.tuff-select',
  '.tx-popover',
  '.tx-alert',
  '.tx-tabs',
  '.tx-tag',
  '.tx-spinner',
  '.tx-skeleton',
  '.tx-markdown-view',
  '.tx-dropdown__panel',
  '.tx-card-item',
  '.tx-status-badge',
  '.tx-code-editor',
  '.tx-kbd',
  '.tx-divider',
  '.tx-status-hint'
]

/**
 * MainWindow-only stylesheets that must never leak into CoreBox entry CSS.
 */
export const FORBIDDEN_COREBOX_ENTRY_CSS_SELECTORS = ['.katex', '.ShellSidebar', '.HomeStageBlurs']

/**
 * Upper bound on the eager CoreBox entry CSS stylesheet (guards against accidentally pulling
 * MainWindow's ~633 KB stylesheet or 500+ MainWindow-only icon safelist rules into CoreBox).
 */
export const MAX_COREBOX_ENTRY_CSS_BYTES = 220_000

const COREBOX_SOURCE_DIRS = [
  path.join(coreAppRoot, 'src/renderer/src/views/box'),
  path.join(coreAppRoot, 'src/renderer/src/views/meta'),
  path.join(coreAppRoot, 'src/renderer/src/components/render'),
  path.join(coreAppRoot, 'src/renderer/src/entries/corebox')
]

const EXPECTED_ATLAS_PREFIXES = ['ri', 'carbon', 'simple-icons']

function normalizeSelectorWhitespace(css) {
  return css.replace(/\s*>\s*/g, '>')
}

function walkVueFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkVueFiles(full, out)
    } else if (entry.name.endsWith('.vue')) {
      out.push(full)
    }
  }
  return out
}

function extractCssClassNames(css) {
  const classes = new Set()
  const re = /\.((?:\\.|[a-zA-Z0-9_-])+)/g
  let match
  while ((match = re.exec(css)) !== null) {
    classes.add(match[1].replace(/\\/g, ''))
  }
  return classes
}

/**
 * Verifies built `out/renderer` (CoreBox CSS completeness + TuffEx styles + UnoCSS parity)
 * and `out/main/icon-atlas` (Brotli runtime Icon Atlas) produced by `electron-vite build`.
 *
 * @param {string} [rendererOutDir]
 * @param {string} [mainOutDir]
 */
export function verifyPackagedCoreBoxStyles(
  rendererOutDir = defaultRendererOutDir,
  mainOutDir = defaultMainOutDir
) {
  const errors = []
  const coreboxHtmlPath = path.join(rendererOutDir, 'corebox.html')
  const assetsDir = path.join(rendererOutDir, 'assets')

  if (!existsSync(coreboxHtmlPath)) {
    return {
      ok: false,
      errors: [`Missing built CoreBox HTML entry: ${coreboxHtmlPath}`],
      stats: {
        entryCssFiles: [],
        totalCoreboxCssFiles: 0,
        entryCssBytes: 0,
        totalCoreboxCssBytes: 0,
        checkedVueFiles: 0,
        missingUtilityClasses: 0,
        missingStaticIcons: 0,
        iconAtlasCollections: 0
      }
    }
  }

  const html = readFileSync(coreboxHtmlPath, 'utf8')
  const linkedCssHrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map(
    (m) => m[1]
  )

  if (linkedCssHrefs.length === 0) {
    errors.push('corebox.html does not link any entry stylesheet.')
  }

  let entryCss = ''
  const entryCssFiles = []
  for (const href of linkedCssHrefs) {
    const resolved = path.resolve(rendererOutDir, href)
    if (!existsSync(resolved)) {
      errors.push(`Linked CoreBox stylesheet missing on disk: ${href}`)
      continue
    }
    entryCssFiles.push(path.basename(resolved))
    entryCss += `\n${readFileSync(resolved, 'utf8')}`
  }

  const entryCssBytes = Buffer.byteLength(entryCss, 'utf8')
  if (entryCssBytes > MAX_COREBOX_ENTRY_CSS_BYTES) {
    errors.push(
      `CoreBox entry CSS exceeded budget (${entryCssBytes} bytes > ${MAX_COREBOX_ENTRY_CSS_BYTES} bytes)`
    )
  }

  const normalizedEntryCss = normalizeSelectorWhitespace(entryCss)
  for (const selector of REQUIRED_COREBOX_ENTRY_CSS_SELECTORS) {
    if (!normalizedEntryCss.includes(selector)) {
      errors.push(`CoreBox entry CSS is missing required selector/token: ${selector}`)
    }
  }

  for (const forbidden of FORBIDDEN_COREBOX_ENTRY_CSS_SELECTORS) {
    if (normalizedEntryCss.includes(forbidden)) {
      errors.push(`CoreBox entry CSS leaked MainWindow-only style: ${forbidden}`)
    }
  }

  const assetNames = existsSync(assetsDir) ? readdirSync(assetsDir) : []
  const allCoreboxCssFiles = assetNames.filter(
    (name) => name.startsWith('corebox-') && name.endsWith('.css')
  )

  let allCoreboxCss = entryCss
  let totalCoreboxCssBytes = 0
  for (const fileName of allCoreboxCssFiles) {
    const content = readFileSync(path.join(assetsDir, fileName), 'utf8')
    totalCoreboxCssBytes += Buffer.byteLength(content, 'utf8')
    allCoreboxCss += `\n${content}`
  }

  for (const selector of REQUIRED_COREBOX_TUFFEX_COMPONENT_SELECTORS) {
    if (!allCoreboxCss.includes(selector)) {
      errors.push(
        `Built CoreBox CSS assets are missing TuffEx component style: ${selector} (check tuffexOnDemandStylePlugin)`
      )
    }
  }

  // Verify UnoCSS parity: every utility class and static icon referenced by CoreBox SFCs that
  // MainWindow's UnoCSS generated must also exist in CoreBox's built CSS assets.
  const mainCssFile = assetNames.find((name) => name.startsWith('main-') && name.endsWith('.css'))
  const vueFiles = COREBOX_SOURCE_DIRS.flatMap((dir) => walkVueFiles(dir))
  const coreboxClassSet = extractCssClassNames(allCoreboxCss)
  const missingUtilityClasses = new Set()
  const missingStaticIcons = new Set()

  if (mainCssFile) {
    const mainCss = readFileSync(path.join(assetsDir, mainCssFile), 'utf8')
    const mainClassSet = extractCssClassNames(mainCss)

    for (const file of vueFiles) {
      const source = readFileSync(file, 'utf8')
      const { descriptor } = parseSfc(source, { filename: file })
      const template = descriptor.template?.content
      if (!template) continue

      for (const m of template.matchAll(/\bclass="([^"]+)"/g)) {
        for (const cls of m[1].split(/\s+/).filter(Boolean)) {
          if (mainClassSet.has(cls) && !coreboxClassSet.has(cls)) {
            missingUtilityClasses.add(cls)
          }
        }
      }

      for (const m of template.matchAll(/\b(i-(?:ri|carbon|simple-icons)-[a-z0-9-]+)\b/g)) {
        const iconClass = m[1]
        if (!allCoreboxCss.includes(`.${iconClass}`)) {
          missingStaticIcons.add(iconClass)
        }
      }
    }

    if (missingUtilityClasses.size > 0) {
      errors.push(
        `Built CoreBox CSS is missing ${missingUtilityClasses.size} UnoCSS utility classes present in main CSS: ${[...missingUtilityClasses].slice(0, 15).join(', ')}`
      )
    }
    if (missingStaticIcons.size > 0) {
      errors.push(
        `Built CoreBox CSS is missing ${missingStaticIcons.size} static template icon classes: ${[...missingStaticIcons].slice(0, 15).join(', ')}`
      )
    }
  }

  // Verify compiled UnoCSS icon manifest was injected into CoreBox JS chunks (so packaged file://
  // windows never fall back to IPC + Brotli for built-in CoreBox icons).
  const coreboxJsFiles = assetNames.filter(
    (name) => name.startsWith('corebox-') && name.endsWith('.js')
  )
  let foundUnreplacedIconManifest = false
  let foundInjectedIconManifest = false
  for (const fileName of coreboxJsFiles) {
    const js = readFileSync(path.join(assetsDir, fileName), 'utf8')
    if (js.includes('__TUFF_COMPILED_ICON_CLASSES_MANIFEST__')) {
      foundUnreplacedIconManifest = true
    }
    if (js.includes('i-ri-fire-line') && js.includes('i-ri-lightbulb-line')) {
      foundInjectedIconManifest = true
    }
  }
  if (foundUnreplacedIconManifest) {
    errors.push(
      'CoreBox JS chunks still contain unreplaced __TUFF_COMPILED_ICON_CLASSES_MANIFEST__ placeholder.'
    )
  }
  if (!foundInjectedIconManifest) {
    errors.push(
      'CoreBox JS chunks are missing injected compiled UnoCSS icon manifest (expected i-ri-fire-line & i-ri-lightbulb-line).'
    )
  }

  // Verify Brotli Icon Atlas artifacts emitted alongside out/main/index.js.
  const atlasDir = path.join(mainOutDir, 'icon-atlas')
  let verifiedAtlasCollections = 0
  for (const prefix of EXPECTED_ATLAS_PREFIXES) {
    const atlasFile = path.join(atlasDir, `${prefix}.json.br`)
    if (!existsSync(atlasFile)) {
      errors.push(`Missing runtime Icon Atlas artifact: ${atlasFile}`)
      continue
    }
    const stat = statSync(atlasFile)
    if (stat.size < 50_000) {
      errors.push(
        `Runtime Icon Atlas artifact unexpectedly small (${stat.size} bytes): ${atlasFile}`
      )
      continue
    }
    try {
      const parsed = JSON.parse(brotliDecompressSync(readFileSync(atlasFile)).toString('utf8'))
      const iconCount = Object.keys(parsed.icons || {}).length
      if (iconCount < 1000) {
        errors.push(`Runtime Icon Atlas '${prefix}' has too few icons (${iconCount})`)
      } else {
        verifiedAtlasCollections += 1
      }
    } catch (error) {
      errors.push(`Runtime Icon Atlas '${prefix}' failed to decompress/parse: ${String(error)}`)
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      entryCssFiles,
      totalCoreboxCssFiles: allCoreboxCssFiles.length,
      entryCssBytes,
      totalCoreboxCssBytes,
      checkedVueFiles: vueFiles.length,
      missingUtilityClasses: missingUtilityClasses.size,
      missingStaticIcons: missingStaticIcons.size,
      iconAtlasCollections: verifiedAtlasCollections
    }
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)

if (isDirectExecution) {
  const customRendererDir = process.argv[2] ? path.resolve(process.argv[2]) : defaultRendererOutDir
  const customMainDir = process.argv[3] ? path.resolve(process.argv[3]) : defaultMainOutDir
  const result = verifyPackagedCoreBoxStyles(customRendererDir, customMainDir)
  if (!result.ok) {
    console.error('[verify-corebox-packaged-styles] FAILED:')
    for (const err of result.errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }
  console.log('[verify-corebox-packaged-styles] OK:', JSON.stringify(result.stats))
}
