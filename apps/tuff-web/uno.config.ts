import {
  defineConfig,
  presetAttributify,
  presetIcons,
  presetWind,
  transformerDirectives,
  transformerVariantGroup,
} from 'unocss'

export default defineConfig({
  blocklist: [/^m\[pascalCase\(component\)\]$/, /^i-cib-/, /^i-twemoji-/],
  content: {
    pipeline: {
      include: [
        /\/apps\/tuff-web\/(?:app|content)\/.*\.(?:vue|[jt]sx?|md[cx]?|html)($|\?)/,
        /\/(?:app|content)\/.*\.(?:vue|md[cx]?|html)($|\?)/,
      ],
      exclude: [
        /\/apps\/tuffex-docs\//,
        /\/node_modules\//,
        /\/\.output\//,
        /\/\.dist-cf\//,
      ],
    },
  },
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
      if (isIcon)
        util.selector = `:where(${util.selector})`
    },
  ],
  presets: [
    presetWind(),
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
