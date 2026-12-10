import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import dts from 'vite-plugin-dts'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'))
const externalDeps = Array.from(
  new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]),
)

const componentEntries = Object.fromEntries(
  readdirSync(new URL('./src', import.meta.url), { withFileTypes: true })
    .filter(dirent => dirent.isDirectory() && dirent.name !== '__tests__')
    .filter(dirent => existsSync(new URL(`./src/${dirent.name}/index.ts`, import.meta.url)))
    .map(dirent => [`${dirent.name}/index`, fileURLToPath(new URL(`./src/${dirent.name}/index.ts`, import.meta.url))]),
)

const deviceMockupSubpathCandidates: Record<string, string> = {
  'device-mockup/presets/index': './src/device-mockup/presets/index.ts',
  'device-mockup/presets/ios/index': './src/device-mockup/presets/ios/index.ts',
  'device-mockup/presets/android/index': './src/device-mockup/presets/android/index.ts',
  'device-mockup/presets/tablet/index': './src/device-mockup/presets/tablet/index.ts',
  'device-mockup/presets/desktop/index': './src/device-mockup/presets/desktop/index.ts',
  'device-mockup/presets/watch/index': './src/device-mockup/presets/watch/index.ts',
  'device-mockup/presets/browser/index': './src/device-mockup/presets/browser/index.ts',
  'device-mockup/scenes/index': './src/device-mockup/scenes/index.ts',
  'device-mockup/export/index': './src/device-mockup/export/index.ts',
}

const deviceMockupEntries = Object.fromEntries(
  Object.entries(deviceMockupSubpathCandidates)
    .filter(([, rel]) => existsSync(new URL(rel, import.meta.url)))
    .map(([key, rel]) => [key, fileURLToPath(new URL(rel, import.meta.url))]),
)

const extraEntries: Record<string, string> = {}
if (existsSync(new URL('./src/surface-provider.ts', import.meta.url)))
  extraEntries['surface-provider'] = fileURLToPath(new URL('./src/surface-provider.ts', import.meta.url))

export default defineConfig({
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    cssMinify: true,
    cssCodeSplit: false,
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      formats: ['es'],
      cssFileName: 'style',
    },
    rollupOptions: {
      external: id => !/\.css(?:\?|$)/.test(id)
        && externalDeps.some(dep => id === dep || id.startsWith(`${dep}/`)),
      input: {
        index: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
        ...extraEntries,
        ...componentEntries,
        ...deviceMockupEntries,
      },
      output: {
        exports: 'named',
        format: 'es',
        entryFileNames: '[name].js',
        preserveModules: true,
        preserveModulesRoot: 'src',
      },
    },
  },
  plugins: [
    vue(),
    dts({
      entryRoot: './src',
      outDir: './dist',
      tsconfigPath: './tsconfig.json',
      include: ['src/**/*.ts', 'src/**/*.d.ts', 'src/**/*.vue'],
      exclude: ['src/**/__tests__/**', '*.contract.ts'],
      beforeWriteFile(filePath, content) {
        return {
          filePath,
          content: content
            .replace(/import\(['"]vue['"]\)\.GlobalComponents/g, 'Record<string, any>')
            .replace(/import\(['"]vue['"]\)\.GlobalDirectives/g, 'Record<string, any>')
            .replace(/\(\(event: ("[^"]+"), event:/g, '((event: $1, payload:'),
        }
      },
    }),
  ],
})
