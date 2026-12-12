import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, relative, resolve } from 'node:path'

const CLOUDFLARE_HEADERS_MAX_RULES = 100

const CONSOLE_HEADER_RULES = `
# Unified Nexus Console SPA assets (apps/nexus-console/dist)
/_console/*
  Cache-Control: public, max-age=31536000, immutable
  X-Content-Type-Options: nosniff

/_console/index.html
  ! Cache-Control
  Cache-Control: no-cache, no-store, must-revalidate
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
`

function toPosix(value) {
  return value.replace(/\\/g, '/')
}

function walkFiles(dir) {
  if (!existsSync(dir))
    return []
  const files = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory())
      files.push(...walkFiles(full))
    else if (st.isFile())
      files.push(full)
  }
  return files
}

export function countCloudflareHeaderRules(headersContent) {
  return String(headersContent || '')
    .split(/\r?\n/)
    .filter(line => /^\S/.test(line) && !line.trim().startsWith('#'))
    .length
}

export function mergeUnifiedHeaders(tuffWebHeaders) {
  const base = String(tuffWebHeaders || '').trimEnd()
  return `${base}\n${CONSOLE_HEADER_RULES.trimStart()}`
}

export function stageUnifiedCfAssets({
  repoRoot,
  tuffWebDir = resolve(repoRoot, 'apps/tuff-web/.dist-cf'),
  consoleDir = resolve(repoRoot, 'apps/nexus-console/dist'),
  outputDir = resolve(repoRoot, 'apps/nexus-api/.dist-cf-unified'),
}) {
  const requiredTuffWebFiles = [
    '_headers',
    '_redirects',
    '404.html',
    'index.html',
    'en.html',
    'zh.html',
  ]
  for (const rel of requiredTuffWebFiles) {
    const full = join(tuffWebDir, rel)
    if (!existsSync(full))
      throw new Error(`[stage-unified-cf-assets] missing required tuff-web asset: ${full}`)
  }

  const consoleIndexPath = join(consoleDir, 'index.html')
  const consoleAssetsDir = join(consoleDir, '_console')
  if (!existsSync(consoleIndexPath))
    throw new Error(`[stage-unified-cf-assets] missing required nexus-console shell: ${consoleIndexPath}`)
  if (!existsSync(consoleAssetsDir))
    throw new Error(`[stage-unified-cf-assets] missing required nexus-console assets dir: ${consoleAssetsDir}`)

  if (existsSync(join(tuffWebDir, '_console'))) {
    throw new Error(
      `[stage-unified-cf-assets] path collision: tuff-web staged output unexpectedly contains "_console/"`,
    )
  }

  rmSync(outputDir, { recursive: true, force: true })
  mkdirSync(outputDir, { recursive: true })

  // 1. Copy public SSG site (apps/tuff-web/.dist-cf) at root
  cpSync(tuffWebDir, outputDir, { recursive: true })

  // 2. Copy Console immutable assets into /_console/* and SPA shell to /_console/index.html
  const outputConsoleDir = join(outputDir, '_console')
  cpSync(consoleAssetsDir, outputConsoleDir, { recursive: true })
  writeFileSync(join(outputConsoleDir, 'index.html'), readFileSync(consoleIndexPath, 'utf8'))

  // 3. Merge _headers (tuff-web Early Hints + console immutable/no-store rules)
  const mergedHeaders = mergeUnifiedHeaders(readFileSync(join(tuffWebDir, '_headers'), 'utf8'))
  const headerRuleCount = countCloudflareHeaderRules(mergedHeaders)
  if (headerRuleCount > CLOUDFLARE_HEADERS_MAX_RULES) {
    throw new Error(
      `[stage-unified-cf-assets] merged _headers has ${headerRuleCount} rules, exceeding Cloudflare limit (${CLOUDFLARE_HEADERS_MAX_RULES})`,
    )
  }
  writeFileSync(join(outputDir, '_headers'), mergedHeaders)

  // 4. Verify _redirects carries the retired /tuffex/* -> https://tuffex.tagzxia.com redirects
  const redirectsContent = readFileSync(join(outputDir, '_redirects'), 'utf8')
  const redirectLines = redirectsContent
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))

  if (!redirectLines.includes('/tuffex https://tuffex.tagzxia.com/ 301')) {
    throw new Error('[stage-unified-cf-assets] _redirects missing exact /tuffex 301 rule')
  }
  if (!redirectLines.includes('/tuffex/* https://tuffex.tagzxia.com/:splat 301')) {
    throw new Error('[stage-unified-cf-assets] _redirects missing /tuffex/* 301 splat rule')
  }

  // 5. Verify no forbidden build artifacts slipped into unified output
  const files = walkFiles(outputDir)
  for (const file of files) {
    const rel = toPosix(relative(outputDir, file))
    const base = rel.split('/').pop() || ''
    if (
      base === '_payload.json'
      || /\.wasm$/i.test(base)
      || /^dump\..*\.sql$/i.test(base)
      || rel.startsWith('_i18n/')
      || rel.startsWith('__nuxt_content/')
      || rel.startsWith('api/_build/')
    ) {
      throw new Error(`[stage-unified-cf-assets] forbidden artifact in unified assets: ${rel}`)
    }
  }

  const consoleFiles = walkFiles(outputConsoleDir)
  return {
    outputDir,
    totalFiles: files.length,
    consoleFiles: consoleFiles.length,
    headerRuleCount,
    redirectRuleCount: redirectLines.length,
  }
}
