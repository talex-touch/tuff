import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { addComponent, addPluginTemplate, defineNuxtModule } from 'nuxt/kit'
import { isTuffexSourceRequested } from '../build/tuffex-dev-mode'

const PACKAGE_COMPONENT_ROOTS = [
  {
    packageName: '@talex-touch/tuffex',
    sourcePrefix: '@tuffex-components',
    dir: fileURLToPath(new URL('../../../packages/tuffex/packages/components/src', import.meta.url)),
  },
  {
    packageName: '@talex-touch/tuffex-fx',
    sourcePrefix: '@tuffex-fx-components',
    dir: fileURLToPath(new URL('../../../packages/tuffex-fx/src', import.meta.url)),
  },
  {
    packageName: '@talex-touch/tuffex-ai',
    sourcePrefix: '@tuffex-ai-components',
    dir: fileURLToPath(new URL('../../../packages/tuffex-ai/src', import.meta.url)),
  },
  {
    packageName: '@talex-touch/tuffex-charts',
    sourcePrefix: '@tuffex-charts-components',
    dir: fileURLToPath(new URL('../../../packages/tuffex-charts/src', import.meta.url)),
  },
  {
    packageName: '@talex-touch/tuffex-editors',
    sourcePrefix: '@tuffex-editors-components',
    dir: fileURLToPath(new URL('../../../packages/tuffex-editors/src', import.meta.url)),
  },
  {
    packageName: '@talex-touch/tuffex-terminal',
    sourcePrefix: '@tuffex-terminal-components',
    dir: fileURLToPath(new URL('../../../packages/tuffex-terminal/src', import.meta.url)),
  },
]

const COMPONENT_NAME = /^(?:Tx|Tuff)[A-Z][A-Za-z0-9]*$/
const AGGREGATE_DIRECTORIES = new Set(['ai', 'base', 'pro', 'utils', '__tests__'])

function readBarrelExports(barrel: string, followStar = true): string[] {
  let source: string
  try {
    source = readFileSync(barrel, 'utf8')
  }
  catch {
    return []
  }

  const names = new Set<string>()

  for (const declaration of source.matchAll(/export\s+(?:const|let|var)\s+((?:Tx|Tuff)[A-Z][A-Za-z0-9]*)\b/g)) {
    if (declaration[1])
      names.add(declaration[1])
  }

  for (const block of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const entry of (block[1] ?? '').split(',')) {
      const trimmed = entry.trim()
      if (!trimmed || trimmed.startsWith('type '))
        continue
      const name = (trimmed.split(/\s+as\s+/).pop() ?? '').trim()
      if (COMPONENT_NAME.test(name))
        names.add(name)
    }
  }

  if (followStar) {
    for (const star of source.matchAll(/export\s+\*\s+from\s+['"](\.[^'"]*)['"]/g)) {
      const target = join(barrel, '..', star[1] ?? '')
      for (const name of [
        ...readBarrelExports(`${target}.ts`, false),
        ...readBarrelExports(join(target, 'index.ts'), false),
      ]) {
        names.add(name)
      }
    }
  }

  return [...names]
}

export default defineNuxtModule({
  meta: { name: 'tuffex-components' },
  setup(_options, nuxt) {
    const useTuffexSource = isTuffexSourceRequested(
      nuxt.options.dev === true && process.env.NODE_ENV !== 'test',
      process.env,
    )
    const claimed = new Map<string, string>()
    const collisions: string[] = []

    for (const pkgRoot of PACKAGE_COMPONENT_ROOTS) {
      const componentSpecifierPrefix = useTuffexSource ? pkgRoot.sourcePrefix : pkgRoot.packageName
      const directories = readdirSync(pkgRoot.dir).filter((entry) => {
        if (AGGREGATE_DIRECTORIES.has(entry))
          return false
        const barrel = join(pkgRoot.dir, entry, 'index.ts')
        try {
          return statSync(barrel).isFile()
        }
        catch {
          return false
        }
      })

      for (const directory of directories.sort()) {
        for (const name of readBarrelExports(join(pkgRoot.dir, directory, 'index.ts'))) {
          const owner = claimed.get(name)
          if (owner) {
            collisions.push(`${name}: ${owner} and ${pkgRoot.packageName}/${directory}`)
            continue
          }
          claimed.set(name, `${pkgRoot.packageName}/${directory}`)

          addComponent({
            name,
            filePath: `${componentSpecifierPrefix}/${directory}`,
            export: name,
          })
        }
      }
    }

    if (collisions.length) {
      throw new Error(
        `[tuffex-components] duplicate component exports across barrels:\n  ${collisions.join('\n  ')}`,
      )
    }

    // Split UnoCSS `icons` (shell/nav UI icons) and `demo-icons` (demo-only icons) out of
    // render-blocking `entry.css`. Load `uno:icons.css` immediately on client plugin boot
    // (parallel with hydration, never blocked behind heavy Gallery*Suite Suspense resolution!)
    // so header/sidebar icons paint without a multi-second blank flash, while keeping
    // `uno:demo-icons.css` deferred until Suspense resolves / idle.
    addPluginTemplate({
      filename: 'tuffex-unocss-icons.client.mjs',
      mode: 'client',
      getContents: () => `
import { defineNuxtPlugin } from '#app'

export default defineNuxtPlugin((nuxtApp) => {
  let coreLoaded = false
  let demoLoaded = false

  const loadCoreIcons = () => {
    if (coreLoaded)
      return
    coreLoaded = true
    void import('uno:icons.css')
  }

  const loadDemoIcons = () => {
    if (demoLoaded)
      return
    demoLoaded = true
    void import('uno:demo-icons.css')
  }

  if (typeof queueMicrotask === 'function')
    queueMicrotask(loadCoreIcons)
  else
    setTimeout(loadCoreIcons, 0)

  nuxtApp.hook('app:suspense:resolve', () => {
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      window.requestIdleCallback(loadDemoIcons, { timeout: 250 })
    }
    else {
      setTimeout(loadDemoIcons, 0)
    }
  })
})
`,
    })
  },
})
