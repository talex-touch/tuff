#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs'])
const IGNORED_DIRS = new Set(['node_modules', 'dist', 'out', '.git', '__tests__'])

/** Category A (explicit native boundaries) and Category C (adapter layer itself) from platform-branch-inventory.md. */
const EXEMPT_BOUNDARY_PATTERNS = [
  /^modules\/box-tool\/addon\/files\/everything-provider\.ts$/,
  /^modules\/box-tool\/addon\/apps\/(?:darwin|win|linux)\.ts$/,
  /^modules\/native-capabilities\//,
  /^modules\/platform\/capability-adapter\.ts$/,
]

/**
 * Parses the latest baseline numbers from `docs/engineering/platform-branch-inventory.md`.
 */
export function parsePlatformBranchInventoryBaseline(markdown) {
  const text = String(markdown ?? '')
  // Extract the latest dated section (last match wins if multiple tables exist).
  const comparisonMatches = [...text.matchAll(/\|\s*比较[^|]*\|\s*\*\*(\d+)\*\*\s*\|/g)]
  const switchMatches = [...text.matchAll(/\|\s*`switch\s*\(process\.platform\)`\s*\|\s*\*\*(\d+)\*\*\s*\|/g)]
  const totalMatches = [...text.matchAll(/\|\s*\*\*合计\*\*\s*\|\s*\*\*(\d+)\*\*\s*\|/g)]

  const comparison = comparisonMatches.length > 0 ? Number(comparisonMatches.at(-1)[1]) : null
  const switchCount = switchMatches.length > 0 ? Number(switchMatches.at(-1)[1]) : null
  const total = totalMatches.length > 0 ? Number(totalMatches.at(-1)[1]) : null

  if (comparison === null || switchCount === null) {
    throw new Error('PLATFORM_INVENTORY_BASELINE_PARSE_FAILED')
  }

  return {
    comparisonBranches: comparison,
    switchBranches: switchCount,
    totalBranches: comparison + switchCount,
    totalOccurrences: total ?? comparison + switchCount,
  }
}

function isTestFile(relPath) {
  return (
    /(?:^|\/)__tests__\//.test(relPath)
    || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relPath)
  )
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

export function classifyPlatformUsageLine(line) {
  if (/\bswitch\s*\(\s*process\.platform\s*\)/.test(line)) {
    return 'switch'
  }
  if (
    /process\.platform\s*(?:===|!==|==|!=)/.test(line)
    || /(?:===|!==|==|!=)\s*process\.platform\b/.test(line)
  ) {
    return 'comparison'
  }
  if (/:\s*process\.platform\b|\(\s*process\.platform\b|,\s*process\.platform\b|=\s*process\.platform\b/.test(line)) {
    return 'dataPass'
  }
  return 'other'
}

export function isDocumentedBoundaryFile(relPath) {
  const normalized = relPath.replace(/\\/g, '/')
  return EXEMPT_BOUNDARY_PATTERNS.some(pattern => pattern.test(normalized))
}

function walkSourceFiles(rootDir, currentDir = rootDir, out = []) {
  if (!fs.existsSync(currentDir))
    return out
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name))
      continue
    const absPath = path.join(currentDir, entry.name)
    if (entry.isDirectory()) {
      walkSourceFiles(rootDir, absPath, out)
    }
    else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      const relPath = path.relative(rootDir, absPath).replace(/\\/g, '/')
      if (!isTestFile(relPath)) {
        out.push({ absPath, relPath })
      }
    }
  }
  return out
}

export function scanPlatformBranches(mainSrcDir) {
  const files = walkSourceFiles(mainSrcDir)
  let comparisonBranches = 0
  let switchBranches = 0
  let dataPassOccurrences = 0
  let otherOccurrences = 0
  let uncategorizedRawBranches = 0
  const perFile = []

  for (const file of files) {
    const raw = fs.readFileSync(file.absPath, 'utf8')
    const cleaned = stripComments(raw)
    if (!cleaned.includes('process.platform'))
      continue

    const lines = cleaned.split('\n')
    let fileComp = 0
    let fileSwitch = 0
    let fileData = 0
    let fileOther = 0
    const boundary = isDocumentedBoundaryFile(file.relPath)

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx]
      const occurrences = line.match(/\bprocess\.platform\b/g)
      if (!occurrences)
        continue
      const kind = classifyPlatformUsageLine(line)
      for (let k = 0; k < occurrences.length; k += 1) {
        if (kind === 'comparison') {
          comparisonBranches += 1
          fileComp += 1
          if (!boundary)
            uncategorizedRawBranches += 1
        }
        else if (kind === 'switch') {
          switchBranches += 1
          fileSwitch += 1
          if (!boundary)
            uncategorizedRawBranches += 1
        }
        else if (kind === 'dataPass') {
          dataPassOccurrences += 1
          fileData += 1
        }
        else {
          otherOccurrences += 1
          fileOther += 1
        }
      }
    }

    perFile.push({
      file: file.relPath,
      documentedBoundary: boundary,
      comparisonBranches: fileComp,
      switchBranches: fileSwitch,
      dataPassOccurrences: fileData,
      otherOccurrences: fileOther,
    })
  }

  return {
    scannedFiles: files.length,
    filesWithPlatform: perFile.length,
    comparisonBranches,
    switchBranches,
    totalBranches: comparisonBranches + switchBranches,
    uncategorizedRawBranches,
    dataPassOccurrences,
    otherOccurrences,
    totalOccurrences: comparisonBranches + switchBranches + dataPassOccurrences + otherOccurrences,
    perFile,
  }
}

/**
 * Audits R5 thin re-export drift in the file-provider module tree.
 * Detects pure thin re-export files (`export ... from ...` with zero local declarations)
 * and duplicate named re-exports across sibling barrels.
 */
export function auditR5ThinReExports(filesAddonDir, options = {}) {
  const maxThinReExportFiles = options.maxThinReExportFiles ?? 6
  const files = walkSourceFiles(filesAddonDir)
  const thinReExportFiles = []
  const exportedSymbolOwners = new Map()
  const duplicateSymbolCollisions = []

  for (const file of files) {
    const cleaned = stripComments(fs.readFileSync(file.absPath, 'utf8'))
    const nonEmptyLines = cleaned
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
    if (nonEmptyLines.length === 0)
      continue

    const isPureThinReExport = nonEmptyLines.every(
      line =>
        /^export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+['"][^'"]+['"];?$/.test(line)
        || /^export\s*\{$/.test(line)
        || /^\}\s*from\s+['"][^'"]+['"];?$/.test(line)
        || /^(?:type\s+)?[A-Za-z_$][\w$]*(?:\s+as\s+[A-Za-z_$][\w$]*)?,?$/.test(line),
    )
    if (isPureThinReExport && cleaned.includes('export') && cleaned.includes('from')) {
      thinReExportFiles.push(file.relPath)
      const namedBlocks = cleaned.matchAll(/export\s+\{([^}]+)\}\s+from\s+['"][^'"]+['"]/g)
      for (const match of namedBlocks) {
        for (const item of match[1].split(',')) {
          const cleanItem = item.replace(/\btype\b/g, '').trim()
          if (!cleanItem)
            continue
          const exportedName = cleanItem.includes(' as ')
            ? cleanItem.split(/\s+as\s+/)[1].trim()
            : cleanItem
          if (!exportedName)
            continue
          const prev = exportedSymbolOwners.get(exportedName)
          if (prev && prev !== file.relPath) {
            duplicateSymbolCollisions.push({
              symbol: exportedName,
              files: [prev, file.relPath],
            })
          }
          else {
            exportedSymbolOwners.set(exportedName, file.relPath)
          }
        }
      }
    }
  }

  const failures = []
  if (thinReExportFiles.length > maxThinReExportFiles) {
    failures.push(`R5_THIN_REEXPORT_COUNT_EXCEEDED:${thinReExportFiles.length}>${maxThinReExportFiles}`)
  }
  if (duplicateSymbolCollisions.length > 0) {
    failures.push(
      `R5_DUPLICATE_REEXPORT_COLLISIONS:${duplicateSymbolCollisions.map(c => c.symbol).join(',')}`,
    )
  }

  return {
    passed: failures.length === 0,
    thinReExportFiles,
    maxThinReExportFiles,
    duplicateSymbolCollisions,
    failures,
  }
}

export function evaluatePlatformBranchRatchet(options = {}) {
  const repoRoot = options.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const inventoryPath
    = options.inventoryPath ?? path.join(repoRoot, 'docs', 'engineering', 'platform-branch-inventory.md')
  const mainSrcDir
    = options.mainSrcDir ?? path.join(repoRoot, 'apps', 'core-app', 'src', 'main')
  const filesAddonDir
    = options.filesAddonDir ?? path.join(mainSrcDir, 'modules', 'box-tool', 'addon', 'files')

  const baseline = parsePlatformBranchInventoryBaseline(fs.readFileSync(inventoryPath, 'utf8'))
  const scan = scanPlatformBranches(mainSrcDir)
  const r5 = auditR5ThinReExports(filesAddonDir, {
    maxThinReExportFiles: options.maxThinReExportFiles,
  })

  const maxUncategorizedBaseline
    = options.maxUncategorizedBranches ?? baseline.totalBranches
  const failures = []

  if (scan.uncategorizedRawBranches > maxUncategorizedBaseline) {
    failures.push(
      `R6_UNCATEGORIZED_BRANCH_RATCHET_EXCEEDED:live=${scan.uncategorizedRawBranches}>baseline=${maxUncategorizedBaseline} (+${scan.uncategorizedRawBranches - maxUncategorizedBaseline})`,
    )
  }
  if (!r5.passed) {
    failures.push(...r5.failures)
  }

  return {
    schemaVersion: 1,
    check: 'platform-branch-ratchet-r5-r6',
    passed: failures.length === 0,
    baseline: {
      ...baseline,
      maxUncategorizedBranches: maxUncategorizedBaseline,
    },
    live: {
      scannedFiles: scan.scannedFiles,
      filesWithPlatform: scan.filesWithPlatform,
      comparisonBranches: scan.comparisonBranches,
      switchBranches: scan.switchBranches,
      totalBranches: scan.totalBranches,
      documentedBoundaryBranches: scan.totalBranches - scan.uncategorizedRawBranches,
      uncategorizedRawBranches: scan.uncategorizedRawBranches,
      dataPassOccurrences: scan.dataPassOccurrences,
      otherOccurrences: scan.otherOccurrences,
      totalOccurrences: scan.totalOccurrences,
    },
    deltaFromBaseline: {
      uncategorizedRawBranches: scan.uncategorizedRawBranches - maxUncategorizedBaseline,
      totalBranches: scan.totalBranches - baseline.totalBranches,
    },
    r5,
    failures,
  }
}

function main() {
  const argv = process.argv.slice(2)
  const jsonMode = argv.includes('--json')
  const rootIdx = argv.indexOf('--root')
  const repoRoot = rootIdx >= 0 && argv[rootIdx + 1] ? path.resolve(argv[rootIdx + 1]) : undefined

  const result = evaluatePlatformBranchRatchet({ repoRoot })
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  }
  else {
    const status = result.passed ? 'OK' : 'FAIL'
    process.stdout.write(
      `[platform-branch-ratchet] ${status}: branches=${result.live.totalBranches}/${result.baseline.totalBranches} `
      + `(uncategorized=${result.live.uncategorizedRawBranches}, r5ThinReExports=${result.r5.thinReExportFiles.length})\n`,
    )
    for (const failure of result.failures) {
      process.stderr.write(`  - ${failure}\n`)
    }
  }
  if (!result.passed)
    process.exitCode = 1
}

const isEntrypoint
  = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (isEntrypoint) {
  try {
    main()
  }
  catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
