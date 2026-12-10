import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  defineConfig,
  presetAttributify,
  presetIcons,
  presetWind,
  transformerDirectives,
  transformerVariantGroup,
} from 'unocss'
import { MARKDOWN_EDITOR_ICON_CLASSES } from '../../packages/tuffex-editors/src/markdown-editor/src/toolbar-icons'
import { presetTuffex } from '../../packages/tuffex/packages/utils/unocss-preset'

const appRootDir = fileURLToPath(new URL('./app', import.meta.url))
const markdownEditorToolbarIcons = fileURLToPath(
  new URL('../../packages/tuffex-editors/src/markdown-editor/src/toolbar-icons.ts', import.meta.url),
)

const ICON_TOKEN_RE = /\bi-(?:carbon|logos)-[a-z0-9-]+\b/g
const UNO_SOURCE_RE = /\.(?:vue|[jt]sx?|mdx?|html)$/

function collectDemoOnlyIconClasses(): Set<string> {
  if (!existsSync(appRootDir))
    return new Set()

  const appIcons = new Set<string>()
  const demoIcons = new Set<string>()

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
        continue
      }
      if (!entry.isFile() || !UNO_SOURCE_RE.test(entry.name))
        continue

      const rel = relative(appRootDir, fullPath).replace(/\\/g, '/')
      const source = readFileSync(fullPath, 'utf8')
      const target = rel.startsWith('components/content/demos/') ? demoIcons : appIcons
      for (const match of source.matchAll(ICON_TOKEN_RE))
        target.add(match[0])
    }
  }

  walk(appRootDir)
  for (const token of appIcons)
    demoIcons.delete(token)
  return demoIcons
}

const demoOnlyIconClasses = collectDemoOnlyIconClasses()

export default defineConfig({
  // Block retired icon collections and template interpolation placeholders.
  blocklist: [/^m\[pascalCase\(component\)\]$/, /^i-cib-/, /^i-twemoji-/],
  content: {
    pipeline: {
      // Strictly scan only apps/tuffex-docs/app/** and apps/tuffex-docs/content/** (including compiled .mdc SFCs).
      include: [
        /\/apps\/tuffex-docs\/(?:app|content)\/.*\.(?:vue|[jt]sx?|md[cx]?|html)($|\?)/,
        /\/(?:app|content)\/.*\.(?:vue|md[cx]?|html)($|\?)/,
      ],
      exclude: [
        /\/apps\/nexus\//,
        /\/node_modules\//,
        /\/\.output\//,
        /\/\.dist-cf\//,
      ],
    },
  },
  configDeps: [markdownEditorToolbarIcons],
  safelist: [...MARKDOWN_EDITOR_ICON_CLASSES],
  shortcuts: [
    ['btn', 'px-4 py-1 rounded inline-block bg-teal-600 text-white cursor-pointer hover:bg-teal-700 disabled:cursor-default disabled:bg-gray-600 disabled:opacity-50'],
    ['icon-btn', 'inline-block cursor-pointer select-none opacity-75 transition duration-200 ease-in-out hover:opacity-100 hover:text-teal-600'],
    ['apple-card', 'rounded-2xl border border-black/[0.04] bg-white/80 shadow-sm dark:border-white/[0.06] dark:bg-white/[0.04]'],
    ['apple-card-lg', 'rounded-3xl border border-black/[0.04] bg-white/80 shadow-sm dark:border-white/[0.06] dark:bg-white/[0.04]'],
    ['apple-section-title', 'text-[11px] font-semibold uppercase tracking-wider text-black/40 dark:text-white/40'],
    ['apple-body', 'text-[15px] leading-relaxed text-black/70 dark:text-white/70'],
    ['apple-heading-lg', 'text-3xl font-bold tracking-tight text-black dark:text-white sm:text-4xl'],
    ['apple-heading-md', 'text-xl font-semibold tracking-tight text-black dark:text-white'],
    ['apple-heading-sm', 'text-base font-semibold text-black dark:text-white'],
  ],
  theme: {
    colors: {
      primary: '#1BB5F4',
      dark: '#121212',
      light: '#FAFAFA',
    },
  },
  preflights: [
    {
      getCSS: () => `[class^="i-"],[class*=" i-"]{width:1.2em;height:1.2em}`,
    },
    {
      getCSS: () => `
        html.contrast .text-primary,
        html.dark.contrast .text-primary {
          color: var(--tx-color-primary);
        }
        @media (prefers-contrast: more) {
          html:not([data-tx-contrast='normal']) .text-primary {
            color: var(--tx-color-primary);
          }
        }
      `,
    },
  ],
  postprocess: [
    (util) => {
      const isIcon = util.entries.some(([property, value]) => property === '--un-icon'
        || (property === 'background' && typeof value === 'string' && value.startsWith('url("data:image/svg+xml')))
      if (isIcon) {
        const bareSelector = util.selector.startsWith('.') ? util.selector.slice(1) : util.selector
        if (demoOnlyIconClasses.has(bareSelector))
          util.layer = 'demo-icons'
        util.selector = `:where(${util.selector})`
      }
    },
  ],
  presets: [
    presetWind(),
    presetTuffex(),
    presetAttributify({ prefixedOnly: true }),
    presetIcons({
      scale: 1.2,
      collections: {
        carbon: () => import('@iconify-json/carbon/icons.json', { with: { type: 'json' } }).then(m => m.default),
        logos: () => import('@iconify-json/logos/icons.json', { with: { type: 'json' } }).then(m => m.default),
      },
    }),
  ],
  transformers: [
    transformerDirectives(),
    transformerVariantGroup(),
  ],
})
