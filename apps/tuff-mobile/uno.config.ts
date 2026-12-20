import { presetTuffex } from '@talex-touch/tuffex/unocss'
import { defineConfig, presetIcons, presetUno } from 'unocss'

export default defineConfig({
  presets: [
    presetUno(),
    presetTuffex() as any,
    presetIcons({
      scale: 1.15,
      extraProperties: {
        display: 'inline-block',
        'vertical-align': 'middle',
      },
    }),
  ],
  theme: {
    fontFamily: {
      sans: [
        '-apple-system',
        'BlinkMacSystemFont',
        '"SF Pro Text"',
        '"Inter"',
        '"PingFang SC"',
        '"Hiragino Sans GB"',
        '"Noto Sans SC"',
        'sans-serif',
      ],
      mono: [
        '"SF Mono"',
        '"JetBrains Mono"',
        'ui-monospace',
        'SFMono-Regular',
        'Menlo',
        'monospace',
      ],
    },
  },
})
