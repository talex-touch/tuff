import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const COMPONENT_NAME = /^(?:Tx|Tuff)[A-Z][A-Za-z0-9]*$/
const AGGREGATE_DIRECTORIES = new Set(['ai', 'base', 'pro', 'utils', '__tests__'])

export const TUFFEX_NUXT_COMPONENT_CATALOG = Object.freeze({
  'tuffex': {
    packageName: '@talex-touch/tuffex',
    sourcePrefix: '@tuffex-components',
    relativeSrcDir: 'packages/tuffex/packages/components/src',
  },
  'tuffex-fx': {
    packageName: '@talex-touch/tuffex-fx',
    sourcePrefix: '@tuffex-fx-components',
    relativeSrcDir: 'packages/tuffex-fx/src',
  },
  'tuffex-ai': {
    packageName: '@talex-touch/tuffex-ai',
    sourcePrefix: '@tuffex-ai-components',
    relativeSrcDir: 'packages/tuffex-ai/src',
  },
  'tuffex-charts': {
    packageName: '@talex-touch/tuffex-charts',
    sourcePrefix: '@tuffex-charts-components',
    relativeSrcDir: 'packages/tuffex-charts/src',
  },
  'tuffex-editors': {
    packageName: '@talex-touch/tuffex-editors',
    sourcePrefix: '@tuffex-editors-components',
    relativeSrcDir: 'packages/tuffex-editors/src',
  },
  'tuffex-terminal': {
    packageName: '@talex-touch/tuffex-terminal',
    sourcePrefix: '@tuffex-terminal-components',
    relativeSrcDir: 'packages/tuffex-terminal/src',
  },
})

export function readTuffexBarrelExports(barrel, followStar = true) {
  let source
  try {
    source = readFileSync(barrel, 'utf8')
  }
  catch {
    return []
  }

  const names = new Set()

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
        ...readTuffexBarrelExports(`${target}.ts`, false),
        ...readTuffexBarrelExports(join(target, 'index.ts'), false),
      ]) {
        names.add(name)
      }
    }
  }

  return [...names]
}

export function registerTuffexNuxtComponents({
  packages,
  workspaceRoot,
  useTuffexSource,
  addComponent,
}) {
  const claimed = new Map()
  const collisions = []

  for (const slug of packages) {
    const spec = TUFFEX_NUXT_COMPONENT_CATALOG[slug]
    if (!spec) {
      throw new Error(`[tuffex-components] unknown TuffEx package slug: ${slug}`)
    }

    const dir = resolve(workspaceRoot, spec.relativeSrcDir)
    const componentSpecifierPrefix = useTuffexSource ? spec.sourcePrefix : spec.packageName
    const directories = readdirSync(dir).filter((entry) => {
      if (AGGREGATE_DIRECTORIES.has(entry))
        return false
      const barrel = join(dir, entry, 'index.ts')
      try {
        return statSync(barrel).isFile()
      }
      catch {
        return false
      }
    })

    for (const directory of directories.sort()) {
      for (const name of readTuffexBarrelExports(join(dir, directory, 'index.ts'))) {
        const owner = claimed.get(name)
        if (owner) {
          collisions.push(`${name}: ${owner} and ${spec.packageName}/${directory}`)
          continue
        }
        claimed.set(name, `${spec.packageName}/${directory}`)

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

  return claimed
}
