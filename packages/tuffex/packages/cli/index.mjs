/**
 * TuffEx Consumer CLI (zero external dependencies, pure Node ESM).
 *
 * Commands:
 *   tuffex ls [--tier core|fx|ai|charts|editors|terminal|all] [--all] [--include-deprecated] [--json]
 *   tuffex doc <ComponentName> [--json]
 *   tuffex blocks [--json]
 *   tuffex add <block-name> [--dir src/components/tuffex-blocks] [--force] [--json]
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const cliDir = dirname(fileURLToPath(import.meta.url))
export const TUFFEX_ROOT = resolve(cliDir, '..', '..')
export const DEFAULT_REGISTRY_PATH = join(TUFFEX_ROOT, 'ai', 'component-registry.json')
export const DEFAULT_BLOCKS_DIR = join(TUFFEX_ROOT, 'packages', 'blocks')

export const VALID_TIERS = ['core', 'fx', 'ai', 'charts', 'editors', 'terminal', 'all']

export function loadRegistry(registryPath = DEFAULT_REGISTRY_PATH) {
  if (!existsSync(registryPath)) {
    throw new Error(
      `Component registry not found at ${registryPath}. Run "node packages/tuffex/scripts/generate-ai-registry.mjs" first.`,
    )
  }
  return JSON.parse(readFileSync(registryPath, 'utf8'))
}

export function loadBlocksManifest(blocksDir = DEFAULT_BLOCKS_DIR) {
  const manifestPath = join(blocksDir, 'blocks.json')
  if (!existsSync(manifestPath))
    return []
  const data = JSON.parse(readFileSync(manifestPath, 'utf8'))
  return Array.isArray(data.blocks) ? data.blocks : []
}

export function resolveComponent(registry, rawQuery) {
  if (!rawQuery || typeof rawQuery !== 'string')
    return { component: null, suggestions: [] }

  const query = rawQuery.trim()
  const lower = query.toLowerCase()
  const normalized = lower.replace(/[^a-z0-9]/g, '')

  const byName = registry.search?.byName || {}
  const byAlias = registry.search?.byAlias || {}

  const exactName = byName[lower] || byAlias[lower]
  if (exactName) {
    const found = registry.components.find(c => c.name === exactName)
    if (found)
      return { component: found, suggestions: [] }
  }

  // Case/hyphen-insensitive fallback (e.g. txcard, page_shell, data-table)
  const loose = registry.components.find((c) => {
    const n = c.name.toLowerCase().replace(/[^a-z0-9]/g, '')
    const bare = n.replace(/^tx/, '')
    return n === normalized || bare === normalized
  })
  if (loose)
    return { component: loose, suggestions: [] }

  // Suggestions by substring or simple edit distance
  const scored = registry.components
    .map((c) => {
      const target = c.name.toLowerCase()
      const slug = c.slug.toLowerCase()
      let score = 0
      if (target.includes(lower) || slug.includes(lower))
        score += 100 - Math.abs(target.length - lower.length)
      else if (lower.includes(slug))
        score += 60
      else {
        const dist = levenshtein(lower, target)
        const bareDist = levenshtein(lower, target.replace(/^tx/, ''))
        const bestDist = Math.min(dist, bareDist)
        if (bestDist <= 3)
          score += 50 - bestDist * 10
      }
      if (c.recommended && !c.deprecated)
        score += 5
      return { name: c.name, score }
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map(item => item.name)

  return { component: null, suggestions: scored }
}

function levenshtein(a, b) {
  const m = a.length
  const n = b.length
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    }
  }
  return dp[m][n]
}

export function parseArgs(argv) {
  const positionals = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=')
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1)
      }
      else {
        const key = token.slice(2)
        const next = argv[i + 1]
        if (key === 'tier' || key === 'dir') {
          if (next && !next.startsWith('-')) {
            flags[key] = next
            i += 1
          }
          else {
            flags[key] = ''
          }
        }
        else {
          flags[key] = true
        }
      }
    }
    else if (token === '-h') {
      flags.help = true
    }
    else if (token === '-v') {
      flags.version = true
    }
    else if (token === '-f') {
      flags.force = true
    }
    else {
      positionals.push(token)
    }
  }
  return { positionals, flags }
}

function formatHelp(version) {
  return [
    `tuffex CLI v${version} — Inspect TuffEx components and scaffold zero-CSS layout blocks`,
    '',
    'Usage:',
    '  tuffex ls [--tier core|fx|ai|charts|editors|terminal|all] [--all] [--include-deprecated] [--json]',
    '  tuffex doc <ComponentName> [--json]',
    '  tuffex blocks [--json]',
    '  tuffex add <block-name> [--dir src/components/tuffex-blocks] [--force] [--json]',
    '',
    'Examples:',
    '  tuffex ls                         # List curated core AI-recommended components (~45)',
    '  tuffex ls --tier ai               # List @talex-touch/tuffex-ai components',
    '  tuffex ls --tier all --json       # Dump all components as JSON',
    '  tuffex doc TxCard                 # Inspect TxCard props, variants, slots, and examples',
    '  tuffex blocks                     # List available zero-CSS layout blocks',
    '  tuffex add page-crud --dir src/components/blocks',
    '',
  ].join('\n')
}

function cmdLs(registry, flags, io) {
  const tier = flags.tier ?? (flags.all ? 'all' : 'core')
  if (!VALID_TIERS.includes(tier)) {
    io.stderr(`Error: Unknown tier "${tier}". Valid tiers: ${VALID_TIERS.join(', ')}\n`)
    return 1
  }

  const includeDeprecated = Boolean(flags['include-deprecated'] || tier === 'all' || flags.all)
  const includeExtended = Boolean(flags.all || tier === 'all')

  let matches = registry.components.filter(c => tier === 'all' || c.tier === tier)
  const totalInTier = matches.length

  if (!includeDeprecated)
    matches = matches.filter(c => !c.deprecated)

  if (tier === 'core' && !includeExtended) {
    const coreRec = matches.filter(c => c.recommended)
    if (coreRec.length > 0)
      matches = coreRec
  }

  if (flags.json) {
    io.stdout(`${JSON.stringify({
      tier,
      count: matches.length,
      totalInTier,
      defaultSurface: registry.defaultSurface || 'refraction',
      components: matches.map(c => ({
        name: c.name,
        package: c.package,
        tier: c.tier,
        category: c.category,
        recommended: c.recommended,
        deprecated: c.deprecated,
        ...(c.replacement ? { replacement: c.replacement } : {}),
        description: c.description,
      })),
    }, null, 2)}\n`)
    return 0
  }

  const lines = []
  const scopeLabel = tier === 'core' && !includeExtended
    ? `core recommended (${matches.length} of ${totalInTier} in core)`
    : `${tier} (${matches.length})`
  lines.push(`TuffEx Components — ${scopeLabel} | default surface: ${registry.defaultSurface || 'refraction'}`)
  lines.push('')

  const grouped = new Map()
  for (const comp of matches) {
    const groupKey = tier === 'all' ? comp.tier : comp.category
    if (!grouped.has(groupKey))
      grouped.set(groupKey, [])
    grouped.get(groupKey).push(comp)
  }

  for (const [group, items] of grouped) {
    lines.push(`[${group}] (${items.length})`)
    for (const item of items) {
      const depTag = item.deprecated ? ` [DEPRECATED -> ${item.replacement}]` : ''
      const pkgTag = item.package !== '@talex-touch/tuffex' ? ` (${item.package})` : ''
      lines.push(`  ${item.name.padEnd(26)}${pkgTag}${depTag}`)
    }
    lines.push('')
  }

  if (tier === 'core' && !includeExtended) {
    const byTier = registry.summary?.byTier || {}
    lines.push(
      `Optional packages: fx (${byTier.fx ?? 0}), ai (${byTier.ai ?? 0}), charts (${byTier.charts ?? 0}), editors (${byTier.editors ?? 0}), terminal (${byTier.terminal ?? 0}).`,
    )
    lines.push('Tip: Run "tuffex doc <ComponentName>" for props/examples, or "tuffex ls --tier all" to see every component.')
  }

  io.stdout(`${lines.join('\n')}\n`)
  return 0
}

function cmdDoc(registry, componentQuery, flags, io) {
  if (!componentQuery) {
    io.stderr('Error: Missing component name. Usage: tuffex doc <ComponentName> [--json]\n')
    return 1
  }

  const { component, suggestions } = resolveComponent(registry, componentQuery)
  if (!component) {
    io.stderr(`Error: Component "${componentQuery}" not found in TuffEx registry.\n`)
    if (suggestions.length > 0)
      io.stderr(`Did you mean: ${suggestions.join(', ')}?\n`)
    return 1
  }

  if (flags.json) {
    io.stdout(`${JSON.stringify(component, null, 2)}\n`)
    return 0
  }

  const lines = []
  lines.push(`${component.name}  [${component.tier} / ${component.category}]`)
  lines.push(`Package: ${component.package}`)
  lines.push(`Import:  import { ${component.name} } from '${component.importPath}'`)
  if (component.plannedPackage && component.plannedPackage !== component.package)
    lines.push(`Modular package: ${component.plannedPackage}`)

  if (component.deprecated) {
    lines.push('')
    lines.push(`WARNING: DEPRECATED — Use \`${component.replacement}\` instead.`)
    if (component.deprecationReason)
      lines.push(`Reason:  ${component.deprecationReason}`)
  }

  if (component.description) {
    lines.push('')
    lines.push(component.description)
  }

  lines.push('')
  lines.push(`Props (${component.props.length}):`)
  if (component.props.length === 0) {
    lines.push('  (none)')
  }
  else {
    for (const prop of component.props) {
      const req = prop.required ? ' (required)' : ''
      const def = prop.default !== undefined ? ` = ${prop.default}` : ''
      const dep = prop.deprecated ? ' [deprecated]' : ''
      const typeStr = prop.resolvedType && prop.resolvedType.length <= 80
        ? `${prop.type} (${prop.resolvedType})`
        : prop.type
      lines.push(`  - ${prop.name}: ${typeStr}${req}${def}${dep}`)
      if (prop.description)
        lines.push(`      ${prop.description}`)
    }
  }

  if (component.variants && Object.keys(component.variants).length > 0) {
    lines.push('')
    lines.push('Variants:')
    for (const [varName, groups] of Object.entries(component.variants)) {
      lines.push(`  ${varName}:`)
      for (const [groupKey, values] of Object.entries(groups))
        lines.push(`    ${groupKey}: ${Array.isArray(values) ? values.join(' | ') : String(values)}`)
    }
  }

  if (component.slots && component.slots.length > 0) {
    lines.push('')
    lines.push(`Slots: ${component.slots.join(', ')}`)
  }

  if (component.emits && component.emits.length > 0) {
    lines.push('')
    lines.push(`Emits: ${component.emits.join(', ')}`)
  }

  if (component.examples && component.examples.length > 0) {
    lines.push('')
    lines.push('Example:')
    for (const example of component.examples) {
      lines.push('```vue')
      lines.push(example)
      lines.push('```')
    }
  }

  io.stdout(`${lines.join('\n')}\n`)
  return 0
}

function cmdBlocks(registry, flags, io) {
  const blocks = registry.blocks?.length ? registry.blocks : loadBlocksManifest(io.blocksDir)
  if (flags.json) {
    io.stdout(`${JSON.stringify({ count: blocks.length, blocks }, null, 2)}\n`)
    return 0
  }

  const lines = [
    `TuffEx Copy-Paste Layout Blocks (${blocks.length}) — zero custom <style> CSS`,
    '',
  ]
  for (const block of blocks) {
    lines.push(`  ${block.name.padEnd(18)} [${block.category}]  ${block.title}`)
    lines.push(`    ${block.description}`)
    lines.push(`    File: ${block.entry} | Add: tuffex add ${block.name}`)
    lines.push('')
  }
  io.stdout(`${lines.join('\n')}\n`)
  return 0
}

function cmdAdd(registry, blockName, flags, io) {
  if (!blockName) {
    io.stderr('Error: Missing block name. Run "tuffex blocks" to list available blocks.\n')
    return 1
  }

  const blocks = registry.blocks?.length ? registry.blocks : loadBlocksManifest(io.blocksDir)
  const block = blocks.find(b => b.name === blockName)
  if (!block) {
    const names = blocks.map(b => b.name).join(', ')
    io.stderr(`Error: Unknown block "${blockName}". Available blocks: ${names}\n`)
    return 1
  }

  const dirFlag = typeof flags.dir === 'string' && flags.dir.trim()
    ? flags.dir.trim()
    : 'src/components/tuffex-blocks'
  const destRoot = isAbsolute(dirFlag) ? dirFlag : resolve(io.cwd, dirFlag)
  const force = Boolean(flags.force || flags.overwrite)

  const copiedFiles = []
  const plannedCopies = []

  for (const relFile of block.files || [block.entry]) {
    const srcFile = resolve(io.blocksDir, relFile)
    const relFromBlocks = relative(io.blocksDir, srcFile)
    if (relFromBlocks.startsWith('..') || isAbsolute(relFromBlocks)) {
      io.stderr(`Error: Unsafe block file path "${relFile}".\n`)
      return 1
    }
    if (!existsSync(srcFile)) {
      io.stderr(`Error: Block source file missing: ${srcFile}\n`)
      return 1
    }
    const destFile = resolve(destRoot, basename(relFile))
    const relFromDest = relative(destRoot, destFile)
    if (relFromDest.startsWith('..') || isAbsolute(relFromDest)) {
      io.stderr(`Error: Unsafe destination path "${destFile}".\n`)
      return 1
    }
    if (existsSync(destFile) && !force) {
      io.stderr(`Error: File already exists: ${relative(io.cwd, destFile)} (pass --force to overwrite).\n`)
      return 1
    }
    plannedCopies.push({ srcFile, destFile })
  }

  mkdirSync(destRoot, { recursive: true })
  for (const { srcFile, destFile } of plannedCopies) {
    copyFileSync(srcFile, destFile)
    copiedFiles.push(relative(io.cwd, destFile).replace(/\\/g, '/'))
  }

  if (flags.json) {
    io.stdout(`${JSON.stringify({
      block: block.name,
      title: block.title,
      dir: relative(io.cwd, destRoot).replace(/\\/g, '/') || '.',
      copiedFiles,
      dependencies: block.dependencies || ['@talex-touch/tuffex'],
      optionalDependencies: block.optionalDependencies || [],
    }, null, 2)}\n`)
    return 0
  }

  const lines = [
    `Added block "${block.name}" (${block.title}):`,
    ...copiedFiles.map(f => `  + ${f}`),
    '',
    `Dependencies: ${(block.dependencies || ['@talex-touch/tuffex']).join(', ')}`,
  ]
  if (block.optionalDependencies?.length)
    lines.push(`Optional:     ${block.optionalDependencies.join(', ')}`)
  io.stdout(`${lines.join('\n')}\n`)
  return 0
}

export function runCli(argv, customIo = {}) {
  const io = {
    stdout: customIo.stdout ?? (msg => process.stdout.write(msg)),
    stderr: customIo.stderr ?? (msg => process.stderr.write(msg)),
    cwd: customIo.cwd ?? process.cwd(),
    registryPath: customIo.registryPath ?? DEFAULT_REGISTRY_PATH,
    blocksDir: customIo.blocksDir ?? DEFAULT_BLOCKS_DIR,
  }

  const { positionals, flags } = parseArgs(argv)
  const command = positionals[0]

  let registry
  try {
    registry = loadRegistry(io.registryPath)
  }
  catch (err) {
    io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }

  if (flags.version) {
    io.stdout(`${registry.version || '0.0.0'}\n`)
    return 0
  }

  if (flags.help || !command || command === 'help') {
    io.stdout(formatHelp(registry.version || '0.0.0'))
    return 0
  }

  switch (command) {
    case 'ls':
    case 'list':
      return cmdLs(registry, flags, io)
    case 'doc':
    case 'docs':
    case 'info':
      return cmdDoc(registry, positionals[1], flags, io)
    case 'blocks':
      return cmdBlocks(registry, flags, io)
    case 'add':
      return cmdAdd(registry, positionals[1], flags, io)
    default:
      io.stderr(`Error: Unknown command "${command}". Run "tuffex --help" for usage.\n`)
      return 1
  }
}
