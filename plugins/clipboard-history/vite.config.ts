import { fileURLToPath, URL } from 'node:url'
import Vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  base: './',
  build: {
    modulePreload: { polyfill: false },
  },
  resolve: {
    alias: {
      '~/': `${fileURLToPath(new URL('./src', import.meta.url))}/`,
    },
  },
  plugins: [Vue()],
  test: {
    environment: 'jsdom',
  },
})
