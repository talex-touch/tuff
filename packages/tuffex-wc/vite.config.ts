import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import dts from 'vite-plugin-dts'

const tuffexSrcDir = fileURLToPath(new URL('../tuffex/packages/components/src', import.meta.url))
const tuffexFxSrcDir = fileURLToPath(new URL('../tuffex-fx/src', import.meta.url))
const tuffexAiSrcDir = fileURLToPath(new URL('../tuffex-ai/src', import.meta.url))
const tuffexChartsSrcDir = fileURLToPath(new URL('../tuffex-charts/src', import.meta.url))
const tuffexEditorsSrcDir = fileURLToPath(new URL('../tuffex-editors/src', import.meta.url))
const tuffexTerminalSrcDir = fileURLToPath(new URL('../tuffex-terminal/src', import.meta.url))
const tuffexStyleDir = fileURLToPath(new URL('../tuffex/packages/components/style', import.meta.url))
const tuffexUtilsDir = fileURLToPath(new URL('../tuffex/packages/utils', import.meta.url))
const utilsDir = fileURLToPath(new URL('../utils', import.meta.url))

const externalDeps = [
  'vue',
  '@vue/reactivity',
  '@vue/runtime-core',
  '@vue/runtime-dom',
  '@vue/shared',
  '@floating-ui/vue',
  '@talex-touch/tuffex-core',
  '@talex-touch/utils',
  'dompurify',
  'gsap',
  'marked',
  // Pro Suite runtimes, kept as package imports rather than copied into the bundle.
  // `katex` stays bundled: Basics' stream-markdown has always shipped it inside the bundle.
  '@codemirror',
  '@lezer',
  '@shikijs',
  '@xterm',
  'd3-geo',
  'd3-sankey',
  'd3-scale',
  'd3-shape',
  'echarts',
  'mermaid',
  'shiki',
  'three',
  'yaml',
]

const TUFFEX_WC_MEDIA_COMPONENTS = new Set([
  'avatar',
  'file-uploader',
  'icon-morph',
  'icon-picker',
  'image-gallery',
  'image-preview',
  'image-uploader',
])

const TUFFEX_WC_DATA_COMPONENTS = new Set([
  'cascader',
  'data-table',
  'date-picker',
  'descriptions',
  'drawer-form',
  'form',
  'modal-form',
  'picker',
  'sortable-list',
  'steps',
  'steps-form',
  'timeline',
  'transfer',
  'tree',
  'tree-select',
])

const TUFFEX_WC_EXTRAS_COMPONENTS = new Set([
  'alert',
  'badge',
  'breadcrumb',
  'collapse',
  'container',
  'context-menu',
  'dialog',
  'filter-chips',
  'flat-dropdown',
  'flat-select',
  'grid',
  'grid-layout',
  'group-block',
  'inline-citation',
  'markdown-view',
  'nav-bar',
  'pagination',
  'progress',
  'progress-bar',
  'radio',
  'rating',
  'scrub-field',
  'search-select',
  'segmented-slider',
  'selection-actions',
  'sensitive-input',
  'sidebar-nav',
  'slider',
  'splitter',
  'stat-card',
  'status-badge',
  'status-hint',
  'stream-text',
  'surface-icon',
  'surface-menu',
  'tab-bar',
  'tabs',
  'tag-input',
  'textarea',
  'toast',
  'toast-panel',
])

// Pro Suite modules that no Basics component imports. Each set gets its own chunk so the
// Pro wrappers depend on the shared chunks one-way and never the other way round. A Pro
// module that a Basics component does import (liquid, text-morph, base-surface, ...)
// stays in `tuffex-shared` with its importer.
const TUFFEX_WC_PRO_CHUNKS: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
  ['tuffex-pro-charts', new Set(['charts', 'spark-chart', 'motion-metric'])],
  ['tuffex-pro-markdown', new Set(['markdown-editor'])],
  ['tuffex-pro-editors', new Set(['code-editor', 'command-palette', 'diff-table', 'search-panel', 'terminal', 'virtual-list'])],
  ['tuffex-pro-motion', new Set([
    'distortion-wave',
    'flip-overlay',
    'floating',
    'morph',
    'motion',
    'motion-button',
    'motion-control',
    'motion-dock',
    'motion-form',
    'motion-loader',
    'motion-text',
    'motion-transition',
    'physics-motion',
    'resize-box',
    'transition',
  ])],
  ['tuffex-pro-voice', new Set(['voice-beam', 'voice-ring'])],
  ['tuffex-pro-device', new Set(['device-mockup'])],
  ['tuffex-pro-fx', new Set([
    'allocation-bar',
    'border-beam',
    'card-spread',
    'carousel-3d',
    'corner-overlay',
    'crystalized-ball',
    'data-mosaic',
    'deployment-deck',
    'flip-book',
    'fold-page',
    'fusion',
    'fusion-surface',
    'glow-text',
    'gradient-ascii',
    'gradient-border',
    'gradual-blur',
    'keyframe-stroke-text',
    'metal-fx',
    'metric-card',
    'micro-slats',
    'neon-text',
    'outline-border',
    'paper-crumple',
    'pixel-field',
    'prism-glow',
    'tuff-logo-stroke',
    'version-capsule',
  ])],
]

// AI Suite modules partitioned into cycle-free layers above `tuffex-shared` / `tuffex-extras` / `tuffex-media`.
// Pure stream utility modules imported by Basics/Pro (`use-auto-theme`, `cjk-emphasis-extension`,
// `complete-inline-markup`, `math-extension`, `stream-element/src/parse`) stay in `tuffex-shared`
// so `tuffex-pro-*` and `tuffex-extras` never depend upward on any `tuffex-ai-*` chunk.
const TUFFEX_WC_AI_SHARED_LEAF_FILES = [
  '/stream-markdown/src/use-auto-theme.ts',
  '/stream-markdown/src/cjk-emphasis-extension.ts',
  '/stream-markdown/src/complete-inline-markup.ts',
  '/stream-markdown/src/math-extension.ts',
  '/stream-element/src/parse.ts',
]

const TUFFEX_WC_AI_CHUNKS: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
  ['tuffex-ai-visuals', new Set([
    'bot-avatar',
    'context-indicator',
    'matrix-loader',
    'message-actions',
    'miko',
    'mode-chip',
    'thinking-orb',
    'voice-clip',
    'working-indicator',
  ])],
  ['tuffex-ai-cards', new Set([
    'approval-card',
    'attachment-tray',
    'choice-card',
    'context-cards',
    'fine-tune-card',
    'insight-cards',
    'prompt-bar',
    'reasoning-disclosure',
    'recommendation-card',
    'sources',
    'suggestion-chips',
    'task-rows',
    'tool-call-card',
    'tool-chips',
    'tool-confirmation',
  ])],
  ['tuffex-ai-stream', new Set([
    'chain-of-thought',
    'code-stream',
    'stream-element',
    'stream-markdown',
  ])],
  ['tuffex-ai-surfaces', new Set([
    'agent-screen',
    'agent-trace',
    'agents',
    'ai-elements',
    'chat',
    'conversation-stream',
    'flowchart',
  ])],
]

export default defineConfig({
  resolve: {
    alias: [
      { find: '@tuffex-src', replacement: tuffexSrcDir },
      { find: '@tuffex-fx-src', replacement: tuffexFxSrcDir },
      { find: '@tuffex-ai-src', replacement: tuffexAiSrcDir },
      { find: '@tuffex-charts-src', replacement: tuffexChartsSrcDir },
      { find: '@tuffex-editors-src', replacement: tuffexEditorsSrcDir },
      { find: '@tuffex-terminal-src', replacement: tuffexTerminalSrcDir },
      { find: '@tuffex-style', replacement: tuffexStyleDir },
      { find: /^@talex-touch\/tuffex\/mixins\.scss$/, replacement: `${tuffexStyleDir}/mixins.scss` },
      { find: /^@talex-touch\/tuffex\/utils\/(.+)$/, replacement: `${tuffexUtilsDir}/$1.ts` },
      { find: /^@talex-touch\/tuffex\/utils$/, replacement: `${tuffexUtilsDir}/index.ts` },
      { find: /^@talex-touch\/tuffex\/([a-z0-9-]+)$/, replacement: `${tuffexSrcDir}/$1/index.ts` },
      { find: /^@talex-touch\/tuffex$/, replacement: `${tuffexSrcDir}/index.ts` },
      { find: '@talex-touch/utils', replacement: utilsDir },
    ],
  },
  plugins: [
    vue(),
    dts({
      entryRoot: './src',
      outDir: './dist',
      tsconfigPath: './tsconfig.json',
      include: ['src/**/*.ts', 'src/**/*.d.ts'],
      exclude: ['src/**/__tests__/**'],
      pathsToAliases: false,
      compilerOptions: {
        skipLibCheck: true,
      },
    }),
  ],
  build: {
    target: 'es2020',
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    cssMinify: true,
    cssCodeSplit: false,
    lib: {
      entry: {
        index: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
        manifest: fileURLToPath(new URL('./src/manifest.ts', import.meta.url)),
      },
      formats: ['es'],
      fileName: (_format, entryName) => `${entryName}.js`,
      cssFileName: 'style',
    },
    rollupOptions: {
      external: (id) => {
        if (/\.css(?:\?|$)/.test(id))
          return false
        return externalDeps.some(dep => id === dep || id.startsWith(`${dep}/`))
      },
      output: {
        chunkFileNames: 'chunks/[name].js',
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/')
          // Isolate Vue SFC & Vite virtual helpers into zero-dependency leaf chunks
          // so Rollup can never create circular chunk TDZ on `_export_sfc`.
          if (normalized.includes('plugin-vue:export-helper'))
            return 'vue-export-helper'
          if (normalized.includes('vite/preload-helper'))
            return 'vite-preload-helper'
          if (normalized.includes('/src/runtime/'))
            return 'wc-runtime'
          if (normalized.includes('/src/elements/tier-a'))
            return 'tier-a'
          if (normalized.includes('/src/elements/tier-b'))
            return 'tier-b'
          if (normalized.includes('/src/elements/tier-c'))
            return 'tier-c'
          if (normalized.includes('/src/elements/base-a'))
            return 'base-a'
          if (normalized.includes('/src/elements/base-b'))
            return 'base-b'
          if (normalized.includes('/src/elements/pro-adapters') || normalized.includes('/src/elements/pro-d'))
            return 'pro-d'
          if (normalized.includes('/src/elements/pro-a'))
            return 'pro-a'
          if (normalized.includes('/src/elements/pro-bc'))
            return 'pro-bc'
          if (normalized.includes('/src/elements/ai-adapters'))
            return 'ai-adapters'
          if (normalized.includes('/src/elements/ai-a'))
            return 'ai-a'
          if (normalized.includes('/src/elements/ai-bc'))
            return 'ai-bc'
          if (normalized.includes('/src/elements/ai-d'))
            return 'ai-d'
          // Keep dynamically imported icon-picker glyph tables & lazy image-generation effects on-demand
          if (
            normalized.includes('/packages/tuffex/packages/components/src/icon-picker/src/generated/')
            || normalized.includes('/packages/tuffex-fx/src/image-generation/')
          ) {
            return undefined
          }
          // Partition TuffEx Vue components into strictly cycle-free layered chunks so
          // each chunk stays comfortably under Nexus's 600 KB client chunk budget and
          // element wrappers (`tier-*` / `base-*` / `pro-*` / `ai-*`) import them strictly one-way.
          const tuffexCompMatch = normalized.match(/\/packages\/(?:tuffex\/packages\/components|tuffex-(?:fx|ai|charts|editors|terminal))\/src\/([^/]+)\//)
          if (tuffexCompMatch) {
            if (TUFFEX_WC_AI_SHARED_LEAF_FILES.some(suffix => normalized.endsWith(suffix)))
              return 'tuffex-shared'
            const comp = tuffexCompMatch[1]!
            for (const [chunk, components] of TUFFEX_WC_PRO_CHUNKS) {
              if (components.has(comp))
                return chunk
            }
            for (const [chunk, components] of TUFFEX_WC_AI_CHUNKS) {
              if (components.has(comp))
                return chunk
            }
            if (TUFFEX_WC_MEDIA_COMPONENTS.has(comp))
              return 'tuffex-media'
            if (TUFFEX_WC_DATA_COMPONENTS.has(comp))
              return 'tuffex-data'
            if (TUFFEX_WC_EXTRAS_COMPONENTS.has(comp))
              return 'tuffex-extras'
            return 'tuffex-shared'
          }
          if (normalized.includes('/packages/tuffex/packages/utils/'))
            return 'tuffex-shared'
          return undefined
        },
      },
    },
  },
})
