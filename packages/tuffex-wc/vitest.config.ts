import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const tuffexSrcDir = fileURLToPath(new URL('../tuffex/packages/components/src', import.meta.url))
const tuffexFxSrcDir = fileURLToPath(new URL('../tuffex-fx/src', import.meta.url))
const tuffexAiSrcDir = fileURLToPath(new URL('../tuffex-ai/src', import.meta.url))
const tuffexChartsSrcDir = fileURLToPath(new URL('../tuffex-charts/src', import.meta.url))
const tuffexEditorsSrcDir = fileURLToPath(new URL('../tuffex-editors/src', import.meta.url))
const tuffexTerminalSrcDir = fileURLToPath(new URL('../tuffex-terminal/src', import.meta.url))
const tuffexStyleDir = fileURLToPath(new URL('../tuffex/packages/components/style', import.meta.url))
const tuffexUtilsDir = fileURLToPath(new URL('../tuffex/packages/utils', import.meta.url))
const tuffexCoreEntry = fileURLToPath(new URL('../tuffex-core/src/index.ts', import.meta.url))
const utilsDir = fileURLToPath(new URL('../utils', import.meta.url))
const localNodeModulesDir = fileURLToPath(new URL('./node_modules', import.meta.url))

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
      { find: /^@talex-touch\/tuffex-core$/, replacement: tuffexCoreEntry },
      { find: '@talex-touch/utils', replacement: utilsDir },
      { find: 'vue', replacement: `${localNodeModulesDir}/vue` },
      { find: '@floating-ui/vue', replacement: `${localNodeModulesDir}/@floating-ui/vue` },
      { find: 'dompurify', replacement: `${localNodeModulesDir}/dompurify` },
      { find: 'gsap', replacement: `${localNodeModulesDir}/gsap` },
      { find: 'marked', replacement: `${localNodeModulesDir}/marked` },
    ],
  },
  plugins: [vue()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/__tests__/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
})
