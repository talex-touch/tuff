/**
 * TuffEx Unidirectional Package DAG & Zero-Heavy-Dep Audit Gate
 *
 * Enforces the 3-layer modular package architecture:
 *   Layer 0: @talex-touch/tuffex-core
 *   Layer 1: @talex-touch/tuffex (Base + Layout Kit — ZERO heavy deps)
 *   Layer 2: @talex-touch/tuffex-fx, @talex-touch/tuffex-ai,
 *            @talex-touch/tuffex-charts, @talex-touch/tuffex-editors,
 *            @talex-touch/tuffex-terminal (mutually independent)
 *
 * Verifies:
 *   a) Layer 0 never imports Layer 1 or Layer 2.
 *   b) Layer 1 never imports any Layer 2 package or Layer 2 component.
 *   c) Layer 2 packages never import each other.
 *   d) Zero direct or multi-node circular component dependencies within any package.
 *   e) @talex-touch/tuffex package.json & source have ZERO banned heavy deps.
 *
 * Supports `--self-test` to pin every rule against synthetic failing & passing fixtures.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const tuffexRoot = resolve(__dirname, '..')
const packagesRoot = resolve(tuffexRoot, '..')

export const LAYER_0_PACKAGES = new Set(['@talex-touch/tuffex-core'])
export const LAYER_1_PACKAGES = new Set(['@talex-touch/tuffex'])
export const LAYER_2_PACKAGES = new Set([
  '@talex-touch/tuffex-fx',
  '@talex-touch/tuffex-ai',
  '@talex-touch/tuffex-charts',
  '@talex-touch/tuffex-editors',
  '@talex-touch/tuffex-terminal',
])

export const PACKAGE_DIRS = {
  '@talex-touch/tuffex-core': 'tuffex-core',
  '@talex-touch/tuffex': 'tuffex',
  '@talex-touch/tuffex-fx': 'tuffex-fx',
  '@talex-touch/tuffex-ai': 'tuffex-ai',
  '@talex-touch/tuffex-charts': 'tuffex-charts',
  '@talex-touch/tuffex-editors': 'tuffex-editors',
  '@talex-touch/tuffex-terminal': 'tuffex-terminal',
}

/**
 * Heavy runtime dependencies banned from Layer 1 (@talex-touch/tuffex)
 * `dependencies`, `peerDependencies`, `optionalDependencies`, and source imports.
 */
export const BANNED_HEAVY_DEP_PATTERNS = [
  /^@xterm(?:\/|$)/,
  /^@codemirror(?:\/|$)/,
  /^@lezer\/highlight(?:\/|$)/,
  /^@lezer(?:\/|$)/,
  /^d3-[a-z0-9-]+(?:\/|$)/,
  /^echarts(?:\/|$)/,
  /^three(?:\/|$)/,
  /^@types\/three(?:\/|$)/,
  /^gsap(?:\/|$)/,
  /^shiki(?:\/|$)/,
  /^@shikijs(?:\/|$)/,
  /^mermaid(?:\/|$)/,
  /^katex(?:\/|$)/,
  /^yaml(?:\/|$)/,
  /^@better-scroll(?:\/|$)/,
]

export const LAYER_2_COMPONENT_OWNERS = {
  // @talex-touch/tuffex-fx (49)
  'base-surface': '@talex-touch/tuffex-fx',
  'border-beam': '@talex-touch/tuffex-fx',
  'card-spread': '@talex-touch/tuffex-fx',
  'carousel-3d': '@talex-touch/tuffex-fx',
  'corner-overlay': '@talex-touch/tuffex-fx',
  'crystalized-ball': '@talex-touch/tuffex-fx',
  'data-mosaic': '@talex-touch/tuffex-fx',
  'deployment-deck': '@talex-touch/tuffex-fx',
  'device-mockup': '@talex-touch/tuffex-fx',
  'distortion-wave': '@talex-touch/tuffex-fx',
  'flip-book': '@talex-touch/tuffex-fx',
  'flip-overlay': '@talex-touch/tuffex-fx',
  'floating': '@talex-touch/tuffex-fx',
  'flow-light': '@talex-touch/tuffex-fx',
  'fold-page': '@talex-touch/tuffex-fx',
  'fusion': '@talex-touch/tuffex-fx',
  'fusion-surface': '@talex-touch/tuffex-fx',
  'glass-surface': '@talex-touch/tuffex-fx',
  'glow-text': '@talex-touch/tuffex-fx',
  'gradient-ascii': '@talex-touch/tuffex-fx',
  'gradient-border': '@talex-touch/tuffex-fx',
  'gradual-blur': '@talex-touch/tuffex-fx',
  'icon-morph': '@talex-touch/tuffex-fx',
  'image-generation': '@talex-touch/tuffex-fx',
  'keyframe-stroke-text': '@talex-touch/tuffex-fx',
  'liquid': '@talex-touch/tuffex-fx',
  'metal-fx': '@talex-touch/tuffex-fx',
  'micro-slats': '@talex-touch/tuffex-fx',
  'morph': '@talex-touch/tuffex-fx',
  'motion': '@talex-touch/tuffex-fx',
  'motion-button': '@talex-touch/tuffex-fx',
  'motion-control': '@talex-touch/tuffex-fx',
  'motion-dock': '@talex-touch/tuffex-fx',
  'motion-form': '@talex-touch/tuffex-fx',
  'motion-loader': '@talex-touch/tuffex-fx',
  'motion-text': '@talex-touch/tuffex-fx',
  'motion-transition': '@talex-touch/tuffex-fx',
  'neon-text': '@talex-touch/tuffex-fx',
  'outline-border': '@talex-touch/tuffex-fx',
  'paper-crumple': '@talex-touch/tuffex-fx',
  'physics-motion': '@talex-touch/tuffex-fx',
  'pixel-field': '@talex-touch/tuffex-fx',
  'prism-glow': '@talex-touch/tuffex-fx',
  'text-morph': '@talex-touch/tuffex-fx',
  'text-transformer': '@talex-touch/tuffex-fx',
  'touch-surface': '@talex-touch/tuffex-fx',
  'tuff-logo-stroke': '@talex-touch/tuffex-fx',
  'voice-beam': '@talex-touch/tuffex-fx',
  'voice-ring': '@talex-touch/tuffex-fx',

  // @talex-touch/tuffex-ai (37)
  'agent-screen': '@talex-touch/tuffex-ai',
  'agent-trace': '@talex-touch/tuffex-ai',
  'agents': '@talex-touch/tuffex-ai',
  'ai-elements': '@talex-touch/tuffex-ai',
  'approval-card': '@talex-touch/tuffex-ai',
  'attachment-tray': '@talex-touch/tuffex-ai',
  'bot-avatar': '@talex-touch/tuffex-ai',
  'chain-of-thought': '@talex-touch/tuffex-ai',
  'chat': '@talex-touch/tuffex-ai',
  'choice-card': '@talex-touch/tuffex-ai',
  'code-stream': '@talex-touch/tuffex-ai',
  'context-cards': '@talex-touch/tuffex-ai',
  'context-indicator': '@talex-touch/tuffex-ai',
  'conversation-stream': '@talex-touch/tuffex-ai',
  'fine-tune-card': '@talex-touch/tuffex-ai',
  'flowchart': '@talex-touch/tuffex-ai',
  'inline-citation': '@talex-touch/tuffex-ai',
  'insight-cards': '@talex-touch/tuffex-ai',
  'matrix-loader': '@talex-touch/tuffex-ai',
  'message-actions': '@talex-touch/tuffex-ai',
  'miko': '@talex-touch/tuffex-ai',
  'mode-chip': '@talex-touch/tuffex-ai',
  'prompt-bar': '@talex-touch/tuffex-ai',
  'reasoning-disclosure': '@talex-touch/tuffex-ai',
  'recommendation-card': '@talex-touch/tuffex-ai',
  'sources': '@talex-touch/tuffex-ai',
  'stream-element': '@talex-touch/tuffex-ai',
  'stream-markdown': '@talex-touch/tuffex-ai',
  'stream-text': '@talex-touch/tuffex-ai',
  'suggestion-chips': '@talex-touch/tuffex-ai',
  'task-rows': '@talex-touch/tuffex-ai',
  'thinking-orb': '@talex-touch/tuffex-ai',
  'tool-call-card': '@talex-touch/tuffex-ai',
  'tool-chips': '@talex-touch/tuffex-ai',
  'tool-confirmation': '@talex-touch/tuffex-ai',
  'voice-clip': '@talex-touch/tuffex-ai',
  'working-indicator': '@talex-touch/tuffex-ai',

  // @talex-touch/tuffex-charts (3)
  'charts': '@talex-touch/tuffex-charts',
  'spark-chart': '@talex-touch/tuffex-charts',
  'motion-metric': '@talex-touch/tuffex-charts',

  // @talex-touch/tuffex-editors (2)
  'code-editor': '@talex-touch/tuffex-editors',
  'markdown-editor': '@talex-touch/tuffex-editors',

  // @talex-touch/tuffex-terminal (1)
  'terminal': '@talex-touch/tuffex-terminal',
}

export function isBannedHeavyDep(specifier) {
  return BANNED_HEAVY_DEP_PATTERNS.some(pattern => pattern.test(specifier))
}

export function packageNameFromSpecifier(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/'))
    return null
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/')
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier
  }
  return specifier.split('/')[0] ?? null
}

/**
 * Strip single-line and multi-line comments before scanning imports so commented-out
 * examples or docblocks never create false positives.
 */
export function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

const IMPORT_SPECIFIER_RE = /(?:import|export)\s+(?:type\s+)?(?:[^'"`]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g

export function extractImportSpecifiers(source) {
  const cleaned = stripComments(source)
  const specs = []
  for (const match of cleaned.matchAll(IMPORT_SPECIFIER_RE)) {
    const spec = match[1] || match[2]
    if (spec)
      specs.push(spec)
  }
  return specs
}

export function layerOf(packageName) {
  if (LAYER_0_PACKAGES.has(packageName))
    return 0
  if (LAYER_1_PACKAGES.has(packageName))
    return 1
  if (LAYER_2_PACKAGES.has(packageName))
    return 2
  return null
}

/**
 * Check package.json dependency boundaries and Layer 1 banned heavy dependencies.
 * `manifests`: Record<packageName, { dependencies?, peerDependencies?, optionalDependencies? }>
 */
export function auditPackageManifests(manifests) {
  const problems = []

  for (const [pkgName, manifest] of Object.entries(manifests)) {
    const pkgLayer = layerOf(pkgName)
    if (pkgLayer === null)
      continue

    const depBuckets = [
      ['dependencies', manifest.dependencies ?? {}],
      ['peerDependencies', manifest.peerDependencies ?? {}],
      ['optionalDependencies', manifest.optionalDependencies ?? {}],
    ]

    for (const [bucket, deps] of depBuckets) {
      for (const depName of Object.keys(deps)) {
        const depLayer = layerOf(depName)

        if (pkgLayer === 0 && (depLayer === 1 || depLayer === 2)) {
          problems.push(`[manifest] Layer 0 (${pkgName}) must not depend on Layer ${depLayer} (${depName}) in ${bucket}`)
        }
        else if (pkgLayer === 1 && depLayer === 2) {
          problems.push(`[manifest] Layer 1 (${pkgName}) must not depend on Layer 2 (${depName}) in ${bucket}`)
        }
        else if (pkgLayer === 2 && depLayer === 2 && depName !== pkgName) {
          problems.push(`[manifest] Layer 2 (${pkgName}) must not depend on sibling Layer 2 (${depName}) in ${bucket}`)
        }

        if (pkgLayer === 1 && isBannedHeavyDep(depName)) {
          problems.push(`[heavy-dep] Layer 1 (${pkgName}) declares banned heavy dependency "${depName}" in ${bucket}`)
        }
      }
    }
  }

  return problems
}

/**
 * Find all direct 2-node cycles and strongly connected components (size >= 2)
 * in a directed graph `Record<string, Iterable<string>>`.
 */
export function findCycles(graph) {
  const directCycles = []
  const seenPairs = new Set()

  for (const [from, targets] of Object.entries(graph)) {
    for (const to of targets) {
      if (from === to)
        continue
      const reverseTargets = graph[to]
      if (reverseTargets && new Set(reverseTargets).has(from)) {
        const key = [from, to].sort().join(' <-> ')
        if (!seenPairs.has(key)) {
          seenPairs.add(key)
          directCycles.push([from, to].sort())
        }
      }
    }
  }

  // Tarjan's SCC algorithm for multi-node cycles
  let index = 0
  const indices = new Map()
  const lowlink = new Map()
  const stack = []
  const onStack = new Set()
  const sccs = []

  const nodes = Object.keys(graph).sort()
  for (const node of nodes) {
    if (!indices.has(node))
      strongConnect(node)
  }

  function strongConnect(v) {
    indices.set(v, index)
    lowlink.set(v, index)
    index += 1
    stack.push(v)
    onStack.add(v)

    for (const w of graph[v] ?? []) {
      if (!(w in graph))
        continue
      if (!indices.has(w)) {
        strongConnect(w)
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)))
      }
      else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)))
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component = []
      let w
      do {
        w = stack.pop()
        onStack.delete(w)
        component.push(w)
      } while (w !== v)
      if (component.length > 1)
        sccs.push(component.sort())
    }
  }

  return {
    directCycles: directCycles.sort((a, b) => a.join(',').localeCompare(b.join(','))),
    sccs: sccs.sort((a, b) => a.join(',').localeCompare(b.join(','))),
  }
}

/**
 * Audit source-level imports across packages.
 * `files`: Array<{ packageName: string, filePath: string, component?: string | null, imports: string[], resolvedLocalComponents?: string[] }>
 */
export function auditSourceImports(files, layer2ComponentOwners = LAYER_2_COMPONENT_OWNERS) {
  const problems = []
  const componentGraphsByPkg = new Map()

  for (const file of files) {
    const pkgLayer = layerOf(file.packageName)
    if (pkgLayer === null)
      continue

    if (!componentGraphsByPkg.has(file.packageName))
      componentGraphsByPkg.set(file.packageName, new Map())
    const pkgGraph = componentGraphsByPkg.get(file.packageName)

    if (file.component && !pkgGraph.has(file.component))
      pkgGraph.set(file.component, new Set())

    for (const spec of file.imports) {
      const targetPkg = packageNameFromSpecifier(spec)
      if (targetPkg) {
        const targetLayer = layerOf(targetPkg)
        if (pkgLayer === 0 && (targetLayer === 1 || targetLayer === 2)) {
          problems.push(`[import] Layer 0 (${file.packageName}) file ${file.filePath} imports Layer ${targetLayer} "${spec}"`)
        }
        else if (pkgLayer === 1 && targetLayer === 2) {
          problems.push(`[import] Layer 1 (${file.packageName}) file ${file.filePath} imports Layer 2 "${spec}"`)
        }
        else if (pkgLayer === 2 && targetLayer === 2 && targetPkg !== file.packageName) {
          problems.push(`[import] Layer 2 (${file.packageName}) file ${file.filePath} imports sibling Layer 2 "${spec}"`)
        }

        if (pkgLayer === 1 && isBannedHeavyDep(spec)) {
          problems.push(`[heavy-import] Layer 1 (${file.packageName}) file ${file.filePath} imports banned heavy dependency "${spec}"`)
        }

        // Catch `@talex-touch/tuffex/<layer2-component>` from Layer 1
        if (pkgLayer === 1 && targetPkg === '@talex-touch/tuffex') {
          const subpath = spec.slice('@talex-touch/tuffex/'.length).split('/')[0]
          if (subpath && layer2ComponentOwners[subpath]) {
            problems.push(`[layer-leak] Layer 1 (${file.packageName}) file ${file.filePath} imports Layer 2 component "${subpath}" (owned by ${layer2ComponentOwners[subpath]})`)
          }
        }
      }
    }

    const seenLocal = new Set(file.resolvedLocalComponents ?? [])
    for (const targetComp of seenLocal) {
      if (file.component && targetComp === file.component)
        continue
      if (file.component) {
        pkgGraph.get(file.component).add(targetComp)
        if (!pkgGraph.has(targetComp))
          pkgGraph.set(targetComp, new Set())
      }

      if (pkgLayer === 1 && layer2ComponentOwners[targetComp]) {
        problems.push(`[layer-leak] Layer 1 (${file.packageName}) file ${file.filePath} imports Layer 2 component "${targetComp}" (owned by ${layer2ComponentOwners[targetComp]})`)
      }
    }
  }

  for (const [pkgName, map] of componentGraphsByPkg.entries()) {
    const plainGraph = {}
    for (const [comp, targets] of map.entries())
      plainGraph[comp] = [...targets].sort()

    const { directCycles, sccs } = findCycles(plainGraph)
    for (const [a, b] of directCycles) {
      problems.push(`[cycle] ${pkgName} has direct circular dependency: ${a} <-> ${b}`)
    }
    for (const scc of sccs) {
      if (scc.length > 2) {
        problems.push(`[cycle] ${pkgName} has multi-node circular dependency SCC (${scc.length}): ${scc.join(' -> ')}`)
      }
    }
  }

  return problems
}

const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.vue'])
const IGNORED_DIRS = new Set(['node_modules', 'dist', '__tests__', '.cache', '.nuxt', 'coverage'])

function collectSourceFiles(dir) {
  if (!existsSync(dir))
    return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name))
      continue
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full))
    }
    else if (SOURCE_EXTS.has(extname(entry.name)) && !entry.name.endsWith('.d.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full)
    }
  }
  return out
}

function listComponentDirs(componentsRoot) {
  if (!existsSync(componentsRoot))
    return new Set()
  return new Set(
    readdirSync(componentsRoot, { withFileTypes: true })
      .filter(d => d.isDirectory() && !IGNORED_DIRS.has(d.name) && !['utils', 'ai', 'base', 'pro'].includes(d.name))
      .map(d => d.name),
  )
}

function scanWorkspace() {
  const manifests = {}
  const scannedFiles = []

  // Dynamically enrich Layer 2 owners from any split packages present on disk
  const dynamicLayer2Owners = { ...LAYER_2_COMPONENT_OWNERS }

  for (const [pkgName, dirName] of Object.entries(PACKAGE_DIRS)) {
    const pkgDir = resolve(packagesRoot, dirName)
    const pkgJsonPath = resolve(pkgDir, 'package.json')
    if (!existsSync(pkgJsonPath))
      continue

    manifests[pkgName] = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))

    if (LAYER_2_PACKAGES.has(pkgName)) {
      const compDirs = listComponentDirs(resolve(pkgDir, 'src'))
      for (const comp of compDirs) {
        if (existsSync(resolve(pkgDir, 'src', comp, 'index.ts')))
          dynamicLayer2Owners[comp] = pkgName
      }
    }
  }

  for (const [pkgName, dirName] of Object.entries(PACKAGE_DIRS)) {
    const pkgDir = resolve(packagesRoot, dirName)
    if (!existsSync(pkgDir))
      continue

    const sourceRoots = pkgName === '@talex-touch/tuffex'
      ? [resolve(pkgDir, 'packages/components/src'), resolve(pkgDir, 'packages/utils')]
      : [resolve(pkgDir, 'src')]

    const componentsRoot = pkgName === '@talex-touch/tuffex'
      ? resolve(pkgDir, 'packages/components/src')
      : resolve(pkgDir, 'src')

    const localComponentDirs = listComponentDirs(componentsRoot)

    for (const srcRoot of sourceRoots) {
      for (const filePath of collectSourceFiles(srcRoot)) {
        const relToPkg = relative(pkgDir, filePath).replaceAll('\\', '/')
        const relToCompRoot = relative(componentsRoot, filePath).replaceAll('\\', '/')
        const firstSeg = relToCompRoot.startsWith('..') ? null : relToCompRoot.split('/')[0]
        const component = firstSeg && localComponentDirs.has(firstSeg) ? firstSeg : null

        const content = readFileSync(filePath, 'utf8')
        const imports = extractImportSpecifiers(content)
        const resolvedLocalComponents = []

        for (const spec of imports) {
          if (spec.startsWith('.')) {
            const targetAbs = resolve(dirname(filePath), spec)
            const targetRel = relative(componentsRoot, targetAbs).replaceAll('\\', '/')
            if (!targetRel.startsWith('..')) {
              const targetComp = targetRel.split('/')[0]
              if (targetComp && localComponentDirs.has(targetComp))
                resolvedLocalComponents.push(targetComp)
            }
          }
          else if (spec.startsWith(`${pkgName}/`)) {
            const sub = spec.slice(`${pkgName}/`.length).split('/')[0]
            if (sub && localComponentDirs.has(sub))
              resolvedLocalComponents.push(sub)
          }
        }

        scannedFiles.push({
          packageName: pkgName,
          filePath: `${dirName}/${relToPkg}`,
          component,
          imports,
          resolvedLocalComponents,
        })
      }
    }
  }

  // Also check if Layer 1 still contains any physical Layer 2 component directories
  const layer1CompDirs = listComponentDirs(resolve(tuffexRoot, 'packages/components/src'))
  const leftoverProblems = []
  for (const comp of [...layer1CompDirs].sort()) {
    const owner = dynamicLayer2Owners[comp]
    if (owner) {
      const targetExists = existsSync(resolve(packagesRoot, PACKAGE_DIRS[owner], 'src', comp))
      leftoverProblems.push(
        targetExists
          ? `[duplicate-component] Layer 1 (@talex-touch/tuffex) still contains "${comp}" which is owned by ${owner}`
          : `[unsplit-component] Layer 1 (@talex-touch/tuffex) still contains "${comp}" (must be extracted to ${owner})`,
      )
    }
  }

  return [
    ...auditPackageManifests(manifests),
    ...auditSourceImports(scannedFiles, dynamicLayer2Owners),
    ...leftoverProblems,
  ]
}

function selfTest() {
  const cleanManifests = {
    '@talex-touch/tuffex-core': { dependencies: { '@floating-ui/dom': '^1.7.6', '@vue/reactivity': '^3.5.27' } },
    '@talex-touch/tuffex': { dependencies: { '@talex-touch/tuffex-core': 'workspace:^', '@floating-ui/vue': '^1.1.11', 'marked': '^17.0.6', 'dompurify': '^3.5.1' } },
    '@talex-touch/tuffex-fx': { dependencies: { '@talex-touch/tuffex-core': 'workspace:^', '@talex-touch/tuffex': 'workspace:^', 'gsap': '^3.15.0' }, peerDependencies: { three: '>=0.149.0' } },
    '@talex-touch/tuffex-ai': { dependencies: { '@talex-touch/tuffex-core': 'workspace:^', '@talex-touch/tuffex': 'workspace:^', 'marked': '^17.0.6', 'dompurify': '^3.5.1' } },
    '@talex-touch/tuffex-charts': { dependencies: { '@talex-touch/tuffex-core': 'workspace:^', '@talex-touch/tuffex': 'workspace:^', 'd3-scale': '^4.0.2' }, peerDependencies: { echarts: '^6.1.0' } },
    '@talex-touch/tuffex-editors': { dependencies: { '@talex-touch/tuffex-core': 'workspace:^', '@talex-touch/tuffex': 'workspace:^', '@codemirror/view': '^6.43.6' } },
    '@talex-touch/tuffex-terminal': { dependencies: { '@talex-touch/tuffex-core': 'workspace:^', '@talex-touch/tuffex': 'workspace:^', '@xterm/xterm': '^6.0.0' } },
  }

  const cases = [
    {
      name: 'clean 3-layer manifests pass with 0 problems',
      run: () => auditPackageManifests(cleanManifests),
      expect: p => p.length === 0,
    },
    {
      name: 'Layer 0 depending on Layer 1 is caught',
      run: () => auditPackageManifests({ '@talex-touch/tuffex-core': { dependencies: { '@talex-touch/tuffex': 'workspace:^' } } }),
      expect: p => p.some(m => m.includes('Layer 0') && m.includes('Layer 1')),
    },
    {
      name: 'Layer 0 depending on Layer 2 is caught',
      run: () => auditPackageManifests({ '@talex-touch/tuffex-core': { dependencies: { '@talex-touch/tuffex-fx': 'workspace:^' } } }),
      expect: p => p.some(m => m.includes('Layer 0') && m.includes('Layer 2')),
    },
    {
      name: 'Layer 1 depending on Layer 2 is caught',
      run: () => auditPackageManifests({ '@talex-touch/tuffex': { dependencies: { '@talex-touch/tuffex-ai': 'workspace:^' } } }),
      expect: p => p.some(m => m.includes('Layer 1') && m.includes('Layer 2')),
    },
    {
      name: 'Layer 2 depending on sibling Layer 2 is caught',
      run: () => auditPackageManifests({ '@talex-touch/tuffex-editors': { dependencies: { '@talex-touch/tuffex-ai': 'workspace:^' } } }),
      expect: p => p.some(m => m.includes('sibling Layer 2')),
    },
    {
      name: 'all banned heavy deps in Layer 1 manifest are caught',
      run: () => auditPackageManifests({
        '@talex-touch/tuffex': {
          dependencies: {
            '@xterm/xterm': '^6.0.0',
            '@codemirror/view': '^6.43.6',
            '@lezer/highlight': '^1.2.3',
            'd3-scale': '^4.0.2',
            'gsap': '^3.15.0',
            'shiki': '^4.4.2',
            'mermaid': '^12.4.1',
            'katex': '~0.18.10',
            'yaml': '^2.9.0',
            '@better-scroll/core': '^2.5.1',
          },
          peerDependencies: {
            echarts: '^6.1.0',
            three: '>=0.149.0',
          },
        },
      }),
      expect: p => p.length === 12,
    },
    {
      name: 'Layer 1 source importing Layer 2 package is caught',
      run: () => auditSourceImports([
        { packageName: '@talex-touch/tuffex', filePath: 'tuffex/card/TxCard.vue', component: 'card', imports: ['@talex-touch/tuffex-fx/base-surface'] },
      ]),
      expect: p => p.some(m => m.includes('[import]') && m.includes('Layer 1')),
    },
    {
      name: 'Layer 1 source importing Layer 2 component locally is caught',
      run: () => auditSourceImports([
        { packageName: '@talex-touch/tuffex', filePath: 'tuffex/card/TxCard.vue', component: 'card', imports: ['../../base-surface'], resolvedLocalComponents: ['base-surface'] },
      ]),
      expect: p => p.some(m => m.includes('[layer-leak]') && m.includes('base-surface')),
    },
    {
      name: 'Layer 1 source importing banned heavy dep dynamically is caught',
      run: () => auditSourceImports([
        { packageName: '@talex-touch/tuffex', filePath: 'tuffex/scroll/TxScroll.vue', component: 'scroll', imports: ['@better-scroll/core'] },
      ]),
      expect: p => p.some(m => m.includes('[heavy-import]') && m.includes('@better-scroll/core')),
    },
    {
      name: 'Layer 2 source importing sibling Layer 2 package is caught',
      run: () => auditSourceImports([
        { packageName: '@talex-touch/tuffex-charts', filePath: 'tuffex-charts/src/charts/TxDitherChart.vue', component: 'charts', imports: ['@talex-touch/tuffex-fx/text-morph'] },
      ]),
      expect: p => p.some(m => m.includes('sibling Layer 2')),
    },
    {
      name: 'direct 2-node circular dependency is caught',
      run: () => auditSourceImports([
        { packageName: '@talex-touch/tuffex', filePath: 'a.ts', component: 'popover', imports: [], resolvedLocalComponents: ['tooltip'] },
        { packageName: '@talex-touch/tuffex', filePath: 'b.ts', component: 'tooltip', imports: [], resolvedLocalComponents: ['popover'] },
      ]),
      expect: p => p.some(m => m.includes('popover <-> tooltip')),
    },
    {
      name: 'multi-node 3-component cycle SCC is caught',
      run: () => auditSourceImports([
        { packageName: '@talex-touch/tuffex-ai', filePath: 'a.ts', component: 'a', imports: [], resolvedLocalComponents: ['b'] },
        { packageName: '@talex-touch/tuffex-ai', filePath: 'b.ts', component: 'b', imports: [], resolvedLocalComponents: ['c'] },
        { packageName: '@talex-touch/tuffex-ai', filePath: 'c.ts', component: 'c', imports: [], resolvedLocalComponents: ['a'] },
      ]),
      expect: p => p.some(m => m.includes('multi-node circular dependency')),
    },
    {
      name: 'commented-out imports do not trigger false positives',
      run: () => extractImportSpecifiers(`// import gsap from 'gsap'\n/* import * as x from '@xterm/xterm' */\nimport { ref } from 'vue'\n`),
      expect: specs => specs.length === 1 && specs[0] === 'vue',
    },
    {
      name: 'clean unidirectional source graph passes',
      run: () => auditSourceImports([
        { packageName: '@talex-touch/tuffex-core', filePath: 'core/vocab.ts', imports: ['@vue/reactivity'] },
        { packageName: '@talex-touch/tuffex', filePath: 'tuffex/card/TxCard.vue', component: 'card', imports: ['@talex-touch/tuffex-core'], resolvedLocalComponents: ['icon'] },
        { packageName: '@talex-touch/tuffex', filePath: 'tuffex/icon/TxIcon.vue', component: 'icon', imports: ['vue'], resolvedLocalComponents: [] },
        { packageName: '@talex-touch/tuffex-fx', filePath: 'fx/base-surface/TxBaseSurface.vue', component: 'base-surface', imports: ['@talex-touch/tuffex/utils', '@talex-touch/tuffex-core'], resolvedLocalComponents: ['glass-surface'] },
        { packageName: '@talex-touch/tuffex-fx', filePath: 'fx/glass-surface/TxGlassSurface.vue', component: 'glass-surface', imports: ['vue'], resolvedLocalComponents: [] },
      ]),
      expect: p => p.length === 0,
    },
  ]

  let failures = 0
  for (const testCase of cases) {
    const actual = testCase.run()
    if (testCase.expect(actual)) {
      console.log(`  \u001B[32m\u2713\u001B[0m ${testCase.name}`)
    }
    else {
      console.error(`  \u001B[31m\u2717\u001B[0m ${testCase.name}: got ${JSON.stringify(actual)}`)
      failures += 1
    }
  }
  console.log(failures === 0
    ? `\naudit-package-dag self-test passed (${cases.length}/${cases.length} cases).\n`
    : `\naudit-package-dag self-test failed: ${failures} case(s).\n`)
  return failures
}

if (process.argv.includes('--self-test')) {
  process.exit(selfTest() > 0 ? 1 : 0)
}

const problems = scanWorkspace()

if (problems.length > 0) {
  console.error(`\u001B[31m[audit-package-dag] Found ${problems.length} architectural violation(s):\u001B[0m`)
  for (const problem of problems) {
    console.error(`  - ${problem}`)
  }
  process.exit(1)
}

console.log('[audit-package-dag] 3-layer package DAG, zero cycles, and zero heavy Layer 1 deps verified.')
