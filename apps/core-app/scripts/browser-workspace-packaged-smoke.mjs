#!/usr/bin/env node
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const FIXTURE_LIGHT_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Tuff Browser QA Light Fixture</title>
  <style>
    html, body {
      margin: 0;
      padding: 24px;
      background-color: rgb(255, 255, 255);
      color: rgb(20, 20, 20);
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    }
  </style>
  <script src="/app.js" defer></script>
  <script src="/pagead/js/adsbygoogle.js" async></script>
  <script src="https://doubleclick.net/instream/ad_status.js" async></script>
</head>
<body>
  <main>
    <h1 id="fixture-title">Light Fixture Page</h1>
    <p id="selectable-text">Tuff Browser Workspace isolates guest web tabs with EasyList protection and smart dark mode.</p>
    <div id="first-party-status">pending</div>
  </main>
</body>
</html>
`

const FIXTURE_DARK_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="dark" />
  <title>Tuff Browser QA Native Dark Fixture</title>
  <style>
    :root {
      color-scheme: dark;
    }
    html, body {
      margin: 0;
      padding: 24px;
      background-color: rgb(17, 18, 20);
      color: rgb(235, 238, 242);
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    }
  </style>
</head>
<body>
  <main>
    <h1 id="dark-title">Native Dark Fixture Page</h1>
    <p id="dark-selectable">Native dark pages must never be double-inverted by Smart Dark Mode.</p>
  </main>
</body>
</html>
`

const FIXTURE_FIRST_PARTY_JS = `window.__tuffFixtureLoaded = true;
const statusEl = document.getElementById('first-party-status');
if (statusEl) statusEl.textContent = 'loaded';
`

const FIXTURE_TRACKER_JS = `window.__tuffTrackerExecuted = true;`

export async function startBrowserWorkspaceFixtureServer(options = {}) {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 0
  const hits = {
    light: 0,
    dark: 0,
    firstPartyJs: 0,
    trackerJs: 0,
    health: 0
  }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${host}`)
    if (reqUrl.pathname === '/light.html' || reqUrl.pathname === '/') {
      hits.light += 1
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(FIXTURE_LIGHT_HTML)
      return
    }
    if (reqUrl.pathname === '/dark.html') {
      hits.dark += 1
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(FIXTURE_DARK_HTML)
      return
    }
    if (reqUrl.pathname === '/app.js') {
      hits.firstPartyJs += 1
      res.writeHead(200, {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(FIXTURE_FIRST_PARTY_JS)
      return
    }
    if (reqUrl.pathname === '/pagead/js/adsbygoogle.js') {
      hits.trackerJs += 1
      res.writeHead(200, {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(FIXTURE_TRACKER_JS)
      return
    }
    if (reqUrl.pathname === '/health') {
      hits.health += 1
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, hits }))
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Not found')
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host, port }, () => resolve())
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    await new Promise((resolve) => server.close(() => resolve()))
    throw new Error('FIXTURE_SERVER_BIND_FAILED')
  }

  const baseUrl = `http://${host}:${address.port}`
  return {
    baseUrl,
    port: address.port,
    urls: {
      light: `${baseUrl}/light.html`,
      dark: `${baseUrl}/dark.html`,
      firstPartyJs: `${baseUrl}/app.js`,
      trackerJs: `${baseUrl}/pagead/js/adsbygoogle.js`,
      externalTrackerJs: 'https://doubleclick.net/instream/ad_status.js',
      health: `${baseUrl}/health`
    },
    getHits: () => ({ ...hits }),
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err)
          else resolve()
        })
      })
  }
}

export function evaluateViewportGeometrySync(samples, tolerancePx = 0) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return {
      passed: false,
      sampleCount: 0,
      maxDeltaPx: Number.POSITIVE_INFINITY,
      tolerancePx,
      failures: ['NO_GEOMETRY_SAMPLES']
    }
  }
  let maxDeltaPx = 0
  const failures = []
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index]
    const expected = sample?.expected ?? {}
    const actual = sample?.actual ?? {}
    const dx = Math.abs(Number(expected.x) - Number(actual.x))
    const dy = Math.abs(Number(expected.y) - Number(actual.y))
    const dw = Math.abs(Number(expected.width) - Number(actual.width))
    const dh = Math.abs(Number(expected.height) - Number(actual.height))
    const sampleMax = Math.max(dx, dy, dw, dh)
    if (!Number.isFinite(sampleMax)) {
      failures.push(`sample[${index}]:NON_FINITE_BOUNDS`)
      maxDeltaPx = Number.POSITIVE_INFINITY
      continue
    }
    if (sampleMax > maxDeltaPx) maxDeltaPx = sampleMax
    if (sampleMax > tolerancePx) {
      failures.push(
        `sample[${index}](${sample.label ?? 'resize'}):delta=${sampleMax}px>tol=${tolerancePx}px`
      )
    }
  }
  return {
    passed: failures.length === 0,
    sampleCount: samples.length,
    maxDeltaPx,
    tolerancePx,
    failures
  }
}

export function evaluateAdblockProtection(snapshot) {
  const failures = []
  const subresourceBlocked = Number(snapshot?.subresourceBlocked ?? 0)
  const totalBlocked = Number(snapshot?.totalBlocked ?? 0)
  const mainFrameBlocked = Number(snapshot?.mainFrameBlocked ?? 0)
  const firstPartyLoaded = Boolean(snapshot?.firstPartyLoaded)
  const trackerExecuted = Boolean(snapshot?.trackerExecuted)

  if (!Number.isFinite(subresourceBlocked) || subresourceBlocked <= 0) {
    failures.push('ADBLOCK_SUBRESOURCE_BLOCKED_ZERO')
  }
  if (!Number.isFinite(totalBlocked) || totalBlocked < subresourceBlocked) {
    failures.push('ADBLOCK_TOTAL_COUNTER_MISMATCH')
  }
  if (mainFrameBlocked > 0) {
    failures.push(`ADBLOCK_MAIN_FRAME_BLOCKED:${mainFrameBlocked}`)
  }
  if (!firstPartyLoaded) {
    failures.push('FIRST_PARTY_SCRIPT_NOT_LOADED')
  }
  if (trackerExecuted) {
    failures.push('TRACKER_SCRIPT_EXECUTED')
  }

  return {
    passed: failures.length === 0,
    subresourceBlocked,
    totalBlocked,
    mainFrameBlocked,
    firstPartyLoaded,
    trackerExecuted,
    failures
  }
}

export function evaluateDarkModeProtection(samples) {
  const failures = []
  const nativeDark = samples?.nativeDark
  const lightPage = samples?.lightPage

  if (!nativeDark) {
    failures.push('MISSING_NATIVE_DARK_SAMPLE')
  } else {
    if (nativeDark.detectedNativeDark !== true) {
      failures.push('NATIVE_DARK_NOT_DETECTED')
    }
    if (nativeDark.cssInjected !== false) {
      failures.push('NATIVE_DARK_DOUBLE_INVERTED')
    }
    if (
      typeof nativeDark.computedFilter === 'string' &&
      nativeDark.computedFilter.includes('invert(')
    ) {
      failures.push(`NATIVE_DARK_FILTER_PRESENT:${nativeDark.computedFilter}`)
    }
  }

  if (!lightPage) {
    failures.push('MISSING_LIGHT_PAGE_SAMPLE')
  } else {
    if (lightPage.detectedNativeDark !== false) {
      failures.push('LIGHT_PAGE_FALSE_POSITIVE_DARK')
    }
    if (lightPage.hostDark === true && lightPage.cssInjected !== true) {
      failures.push('LIGHT_PAGE_SMART_DARK_NOT_INJECTED')
    }
  }

  return {
    passed: failures.length === 0,
    nativeDarkDoubleInverted: Boolean(nativeDark?.cssInjected),
    lightPageSmartDarkApplied: Boolean(lightPage?.cssInjected),
    failures
  }
}

export function evaluateCoreBoxSelectionDispatch(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return {
      passed: false,
      verifiedActions: [],
      failures: ['NO_CONTEXT_MENU_DISPATCH_SAMPLES']
    }
  }
  const failures = []
  const verifiedActions = []
  for (const sample of samples) {
    const action = sample?.action
    const selectionText = String(sample?.selectionText ?? '').trim()
    const dispatchedQuery = String(sample?.dispatchedQuery ?? '')
    const delivered = Boolean(sample?.delivered)
    if (action !== 'explain' && action !== 'translate') {
      failures.push(`INVALID_ACTION:${String(action)}`)
      continue
    }
    const expectedPrefix = `${action} `
    if (!delivered) {
      failures.push(`DISPATCH_NOT_DELIVERED:${action}`)
    }
    if (!dispatchedQuery.startsWith(expectedPrefix) || !dispatchedQuery.includes(selectionText)) {
      failures.push(`DISPATCH_QUERY_MISMATCH:${action}:${dispatchedQuery}`)
    } else if (delivered) {
      verifiedActions.push(action)
    }
  }
  if (!verifiedActions.includes('explain')) failures.push('MISSING_EXPLAIN_ACTION')
  if (!verifiedActions.includes('translate')) failures.push('MISSING_TRANSLATE_ACTION')

  return {
    passed: failures.length === 0,
    verifiedActions,
    failures
  }
}

export function evaluateGuestLifecycleTeardown(snapshot) {
  const failures = []
  const openedTabs = Number(snapshot?.openedTabs ?? 0)
  const lruSuspendedTabs = Number(snapshot?.lruSuspendedTabs ?? 0)
  const activeViewsBeforeClose = Number(snapshot?.activeViewsBeforeClose ?? 0)
  const remainingGuestWebContents = Number(snapshot?.remainingGuestWebContents ?? -1)
  const trackedAdblockGuestsAfterClose = Number(snapshot?.trackedAdblockGuestsAfterClose ?? -1)
  const trackedDarkModeGuestsAfterClose = Number(snapshot?.trackedDarkModeGuestsAfterClose ?? -1)
  const peakHeapMb = Number(snapshot?.peakHeapMb ?? 0)
  const postCloseHeapMb = Number(snapshot?.postCloseHeapMb ?? 0)

  if (openedTabs <= 0) failures.push('NO_TABS_OPENED')
  if (lruSuspendedTabs <= 0) failures.push('LRU_SUSPEND_NOT_EXERCISED')
  if (activeViewsBeforeClose >= openedTabs && lruSuspendedTabs > 0) {
    failures.push('LRU_SUSPEND_DID_NOT_REDUCE_ACTIVE_VIEWS')
  }
  if (remainingGuestWebContents !== 0) {
    failures.push(`RESIDUAL_GUEST_WEBCONTENTS:${remainingGuestWebContents}`)
  }
  if (trackedAdblockGuestsAfterClose !== 0) {
    failures.push(`RESIDUAL_ADBLOCK_GUESTS:${trackedAdblockGuestsAfterClose}`)
  }
  if (trackedDarkModeGuestsAfterClose !== 0) {
    failures.push(`RESIDUAL_DARKMODE_GUESTS:${trackedDarkModeGuestsAfterClose}`)
  }
  if (peakHeapMb > 0 && postCloseHeapMb > peakHeapMb * 1.1) {
    failures.push(`HEAP_NOT_RECLAIMED:${postCloseHeapMb}>${peakHeapMb}`)
  }

  return {
    passed: failures.length === 0,
    openedTabs,
    lruSuspendedTabs,
    remainingGuestWebContents,
    trackedAdblockGuestsAfterClose,
    trackedDarkModeGuestsAfterClose,
    peakHeapMb,
    postCloseHeapMb,
    failures
  }
}

export function evaluateBetaOffRouteRedirect(snapshot) {
  const failures = []
  const featureFlagEnabled = Boolean(snapshot?.featureFlagEnabled)
  const requestedRoute = String(snapshot?.requestedRoute ?? '')
  const resolvedRoute = String(snapshot?.resolvedRoute ?? '')
  const residualDomNodes = Number(snapshot?.residualDomNodes ?? -1)
  const residualGuestViews = Number(snapshot?.residualGuestViews ?? -1)

  if (featureFlagEnabled) failures.push('BETA_FLAG_EXPECTED_FALSE')
  if (requestedRoute !== '/browser') failures.push(`UNEXPECTED_REQUESTED_ROUTE:${requestedRoute}`)
  if (resolvedRoute !== '/home') failures.push(`EXPECTED_REDIRECT_HOME:${resolvedRoute}`)
  if (residualDomNodes !== 0) failures.push(`RESIDUAL_DOM_NODES:${residualDomNodes}`)
  if (residualGuestViews !== 0) failures.push(`RESIDUAL_GUEST_VIEWS:${residualGuestViews}`)

  return {
    passed: failures.length === 0,
    requestedRoute,
    resolvedRoute,
    residualDomNodes,
    residualGuestViews,
    failures
  }
}

export function buildBrowserWorkspaceSmokeReport(input) {
  const viewportGeometry = evaluateViewportGeometrySync(
    input.viewportSamples,
    input.geometryTolerancePx ?? 0
  )
  const adblock = evaluateAdblockProtection(input.adblock)
  const darkMode = evaluateDarkModeProtection(input.darkMode)
  const contextMenu = evaluateCoreBoxSelectionDispatch(input.contextMenuSamples)
  const guestTeardown = evaluateGuestLifecycleTeardown(input.guestTeardown)
  const betaOffRedirect = evaluateBetaOffRouteRedirect(input.betaOffRedirect)

  const checks = {
    viewportGeometry,
    adblock,
    darkMode,
    contextMenu,
    guestTeardown,
    betaOffRedirect
  }
  const checkEntries = Object.entries(checks)
  const passedCount = checkEntries.filter(([, result]) => result.passed).length
  const failedChecks = checkEntries.filter(([, result]) => !result.passed).map(([name]) => name)

  return {
    schemaVersion: 1,
    suite: 'browser-workspace-packaged-smoke',
    timestamp: input.timestamp ?? new Date().toISOString(),
    buildSha: input.buildSha ?? 'unknown',
    platform: input.platform ?? process.platform,
    arch: input.arch ?? process.arch,
    fixtureServerUrl: input.fixtureServerUrl ?? null,
    summary: {
      totalChecks: checkEntries.length,
      passedChecks: passedCount,
      failedChecks
    },
    passed: failedChecks.length === 0,
    checks
  }
}

export async function isTcpPortListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host })
    const finish = (listening) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(listening)
    }
    socket.setTimeout(300)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

export async function checkSharedMachineSafety(options = {}) {
  const vitePort = options.vitePort ?? 5173
  const viteListening =
    options.checkPortListening !== undefined
      ? await options.checkPortListening(vitePort)
      : await isTcpPortListening(vitePort)
  const processListText =
    options.processListText !== undefined
      ? options.processListText
      : (() => {
          try {
            return execFileSync('ps', ['-ax', '-o', 'command='], {
              encoding: 'utf8',
              timeout: 2000
            })
          } catch {
            return ''
          }
        })()

  const defaultProfileActive =
    /Electron Helper.*--user-data-dir=[^\n]*@talex-touch\/core-app/i.test(processListText)
  const reasons = []
  if (viteListening) reasons.push(`VITE_DEV_PORT_${vitePort}_ACTIVE`)
  if (defaultProfileActive) reasons.push('DEFAULT_CORE_APP_PROFILE_ACTIVE')

  return {
    safeToLaunchElectron: reasons.length === 0,
    viteListening,
    defaultProfileActive,
    reasons
  }
}

function parseCliArgs(argv) {
  const args = {
    appBundle: null,
    evidenceFile: null,
    out: null,
    fixtureOnly: false,
    buildSha: process.env.GITHUB_SHA || 'local',
    timeoutMs: 45_000
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--appBundle' && argv[i + 1]) args.appBundle = argv[++i]
    else if (token === '--evidence' && argv[i + 1]) args.evidenceFile = argv[++i]
    else if (token === '--out' && argv[i + 1]) args.out = argv[++i]
    else if (token === '--buildSha' && argv[i + 1]) args.buildSha = argv[++i]
    else if (token === '--timeoutMs' && argv[i + 1]) args.timeoutMs = Number(argv[++i])
    else if (token === '--fixture-only') args.fixtureOnly = true
  }
  return args
}

async function runPackagedLaunchProbe(appBundle, fixtureUrl, timeoutMs) {
  const safety = await checkSharedMachineSafety()
  if (!safety.safeToLaunchElectron) {
    throw new Error(`SHARED_MACHINE_BLOCKED:${safety.reasons.join(',')}`)
  }
  if (!fs.existsSync(appBundle)) {
    throw new Error(`APP_BUNDLE_NOT_FOUND:${appBundle}`)
  }
  const isolatedUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-browser-smoke-'))
  const evidenceOut = path.join(isolatedUserData, 'browser-smoke-evidence.json')
  try {
    const executable =
      process.platform === 'darwin' && appBundle.endsWith('.app')
        ? path.join(appBundle, 'Contents', 'MacOS', path.basename(appBundle, '.app'))
        : appBundle
    if (!fs.existsSync(executable)) {
      throw new Error(`APP_EXECUTABLE_NOT_FOUND:${executable}`)
    }
    await new Promise((resolve, reject) => {
      const child = spawn(executable, ['--tuff-browser-smoke'], {
        env: {
          ...process.env,
          TUFF_PACKAGED_ACCEPTANCE_ISOLATED: '1',
          TUFF_STARTUP_BENCHMARK_USER_DATA_DIR: isolatedUserData,
          TUFF_BROWSER_SMOKE_FIXTURE_URL: fixtureUrl,
          TUFF_BROWSER_SMOKE_EVIDENCE_OUT: evidenceOut
        },
        stdio: 'ignore'
      })
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        reject(new Error(`PACKAGED_SMOKE_TIMEOUT:${timeoutMs}`))
      }, timeoutMs)
      child.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error(`PACKAGED_SMOKE_EXIT_${code}`))
      })
    })
    if (!fs.existsSync(evidenceOut)) {
      throw new Error('PACKAGED_SMOKE_EVIDENCE_MISSING')
    }
    return JSON.parse(fs.readFileSync(evidenceOut, 'utf8'))
  } finally {
    fs.rmSync(isolatedUserData, { recursive: true, force: true })
  }
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2))
  const fixture = await startBrowserWorkspaceFixtureServer()
  try {
    if (args.fixtureOnly) {
      process.stdout.write(`${JSON.stringify({ ok: true, urls: fixture.urls })}\n`)
      return
    }
    let evidence
    if (args.evidenceFile) {
      evidence = JSON.parse(fs.readFileSync(args.evidenceFile, 'utf8'))
    } else if (args.appBundle) {
      evidence = await runPackagedLaunchProbe(args.appBundle, fixture.baseUrl, args.timeoutMs)
    } else {
      throw new Error('USAGE: provide --evidence <json>, --appBundle <path>, or --fixture-only')
    }
    const report = buildBrowserWorkspaceSmokeReport({
      ...evidence,
      buildSha: args.buildSha,
      fixtureServerUrl: fixture.baseUrl
    })
    const serialized = `${JSON.stringify(report, null, 2)}\n`
    if (args.out) {
      fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true })
      fs.writeFileSync(args.out, serialized, 'utf8')
    }
    process.stdout.write(serialized)
    if (!report.passed) process.exitCode = 1
  } finally {
    await fixture.close()
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (isEntrypoint) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
