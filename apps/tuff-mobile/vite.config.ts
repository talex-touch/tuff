import { readFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { tuffexOnDemandStylePlugin } from '@talex-touch/tuffex/vite'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import { defineConfig, type Plugin } from 'vite'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version?: string
}
const mobileVersion = process.env.TUFF_MOBILE_VERSION?.trim() || pkg.version || '1.0.0'
const mobileBuildNumber = process.env.TUFF_MOBILE_BUILD_NUMBER?.trim() || '1'
const mobileChannel = process.env.TUFF_MOBILE_CHANNEL?.trim() || 'pwa'

const HEAVY_OPTIONAL_PEERS = new Set([
  'three',
  'echarts',
  'codemirror',
  'xterm',
  'mermaid',
  'katex',
])

/**
 * Keeps optional desktop-heavy peers (`three`, `echarts`, `codemirror`, `xterm`, `mermaid`, `katex`)
 * completely out of the mobile Capacitor/PWA dist bundle. TuffEx AI components gracefully fall back
 * to clean source rendering when an optional peer rejects at runtime.
 */
function excludeHeavyOptionalPeersPlugin(): Plugin {
  return {
    name: 'tuff-mobile-exclude-heavy-peers',
    enforce: 'pre',
    resolveId(id) {
      const root = id.startsWith('@') ? id.split('/').slice(0, 2).join('/') : id.split('/')[0]
      if (root && (HEAVY_OPTIONAL_PEERS.has(root) || root.startsWith('@codemirror/') || root.startsWith('@xterm/')))
        return `\0tuff-mobile-excluded:${id}`
      return null
    },
    load(id) {
      if (id.startsWith('\0tuff-mobile-excluded:')) {
        const name = id.slice('\0tuff-mobile-excluded:'.length)
        return `throw new Error('Optional heavy peer "${name}" is intentionally excluded in @talex-touch/tuff-mobile');`
      }
      return null
    },
  }
}

export default defineConfig({
  base: '/',
  define: {
    __TUFF_MOBILE_VERSION__: JSON.stringify(mobileVersion),
    __TUFF_MOBILE_BUILD__: JSON.stringify(mobileBuildNumber),
    __TUFF_MOBILE_CHANNEL__: JSON.stringify(mobileChannel),
  },
  plugins: [
    excludeHeavyOptionalPeersPlugin(),
    vue(),
    UnoCSS(),
    tuffexOnDemandStylePlugin(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist',
    assetsDir: '_mobile',
    sourcemap: false,
    cssCodeSplit: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/vue') || id.includes('node_modules/pinia') || id.includes('node_modules/vue-router') || id.includes('node_modules/vue-i18n'))
            return 'vue-vendor'
          if (id.includes('tuffex-ai'))
            return 'tuffex-ai'
          if (id.includes('tuffex-fx'))
            return 'tuffex-fx'
          if (id.includes('tuffex'))
            return 'tuffex-core'
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 3430,
  },
  preview: {
    host: '127.0.0.1',
    port: 3431,
  },
})
