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

const chartSubpathDir = new URL('./src/charts/src', import.meta.url)
const chartSubpathEntries = existsSync(chartSubpathDir)
  ? Object.fromEntries(
      readdirSync(chartSubpathDir, { withFileTypes: true })
        .filter(dirent => dirent.isDirectory() && existsSync(new URL(`./src/charts/src/${dirent.name}/index.ts`, import.meta.url)))
        .map(dirent => [
          `charts/src/${dirent.name}/index`,
          fileURLToPath(new URL(`./src/charts/src/${dirent.name}/index.ts`, import.meta.url)),
        ]),
    )
  : {}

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
        ...componentEntries,
        ...chartSubpathEntries,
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
      exclude: ['src/**/__tests__/**'],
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
