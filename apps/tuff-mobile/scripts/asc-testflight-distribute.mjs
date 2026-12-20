#!/usr/bin/env node

import { Buffer } from 'node:buffer'
import { createSign } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const MOBILE_ROOT = resolve(__dirname, '..')
const REPO_ROOT = resolve(MOBILE_ROOT, '../..')

const ASC_BASE_URL = 'https://api.appstoreconnect.apple.com/v1'

function toBase64Url(input) {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input)
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

/**
 * Create an App Store Connect API ES256 JWT (RFC 7515 / Apple ASC spec) using zero external packages.
 */
export function signAscJwt({ issuerId, keyId, privateKeyPem, nowSec = Math.floor(Date.now() / 1000) }) {
  if (!issuerId || !keyId || !privateKeyPem) {
    throw new Error('Missing APPLE_API_ISSUER, APPLE_API_KEY_ID, or APPLE_API_KEY_CONTENT')
  }
  const header = toBase64Url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))
  const payload = toBase64Url(JSON.stringify({
    iss: issuerId,
    iat: nowSec,
    exp: nowSec + 15 * 60,
    aud: 'appstoreconnect-v1',
  }))
  const signingInput = `${header}.${payload}`
  const signer = createSign('SHA256')
  signer.update(signingInput)
  signer.end()
  const rawSig = signer.sign({ key: privateKeyPem, dsaEncoding: 'ieee-p1363' })
  return `${signingInput}.${toBase64Url(rawSig)}`
}

/**
 * Load bilingual TestFlight "What's New" notes from `notes/update_<version>.{en,zh}.md`
 * when present, falling back to concise release summary copy.
 */
export function resolveReleaseNotes(version, repoRoot = REPO_ROOT) {
  const clean = String(version).replace(/^v/, '')
  const enPath = join(repoRoot, 'notes', `update_${clean}.en.md`)
  const zhPath = join(repoRoot, 'notes', `update_${clean}.zh.md`)

  const trimForTestFlight = (text) => {
    const compact = text.replace(/\r\n/g, '\n').trim()
    return compact.length > 3800 ? `${compact.slice(0, 3797)}...` : compact
  }

  const enNotes = existsSync(enPath)
    ? trimForTestFlight(readFileSync(enPath, 'utf8'))
    : `Tuff Mobile Companion ${clean}\n- Real-time E2EE desktop session continuation (LAN & Blind Relay)\n- Human Inbox approvals, mid-turn Steer, and Desktop-Only Secret Vault guard`

  const zhNotes = existsSync(zhPath)
    ? trimForTestFlight(readFileSync(zhPath, 'utf8'))
    : `Tuff 移动伴侣 ${clean}\n- 端到端加密桌面会话实时接续（局域网直连与云端盲中继）\n- Human Inbox 一键审批、流式中途 Steer 与 Secret Vault 仅桌面端安全保护`

  return {
    'en-US': enNotes,
    'zh-Hans': zhNotes,
  }
}

export function buildLocalizationPayloads(buildId, notesByLocale) {
  return Object.entries(notesByLocale).map(([locale, whatsNew]) => ({
    data: {
      type: 'betaBuildLocalizations',
      attributes: {
        locale,
        whatsNew,
      },
      relationships: {
        build: {
          data: {
            type: 'builds',
            id: buildId,
          },
        },
      },
    },
  }))
}

async function ascRequest(token, path, options = {}) {
  const res = await fetch(`${ASC_BASE_URL}${path}`, {
    method: options.method || 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const text = await res.text()
  const json = text ? JSON.parse(text) : null
  if (!res.ok) {
    throw new Error(`ASC API ${options.method || 'GET'} ${path} failed (${res.status}): ${text.slice(0, 400)}`)
  }
  return json
}

async function waitForBuildValid(token, appId, buildNumber, timeoutMs = 10 * 60 * 1000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const query = `/builds?filter[app]=${encodeURIComponent(appId)}&filter[version]=${encodeURIComponent(String(buildNumber))}&limit=5`
    const payload = await ascRequest(token, query)
    const build = (payload?.data || [])[0]
    if (build) {
      const state = build.attributes?.processingState
      if (state === 'VALID') {
        return build
      }
      if (state === 'INVALID' || state === 'FAILED') {
        throw new Error(`TestFlight build ${buildNumber} failed processing with state=${state}`)
      }
    }
    await new Promise(resolveTimer => setTimeout(resolveTimer, 15_000))
  }
  throw new Error(`Timed out waiting for TestFlight build ${buildNumber} to become VALID`)
}

async function main() {
  const argv = process.argv.slice(2)
  let bundleId = 'com.talextouch.tuff.mobile'
  let version = ''
  let buildNumber = ''
  let betaGroup = process.env.TESTFLIGHT_BETA_GROUP || ''

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--bundle-id' && argv[i + 1]) bundleId = argv[++i]
    else if (arg === '--version' && argv[i + 1]) version = argv[++i]
    else if (arg === '--build-number' && argv[i + 1]) buildNumber = argv[++i]
    else if (arg === '--beta-group' && argv[i + 1]) betaGroup = argv[++i]
  }

  const keyContentRaw = process.env.APPLE_API_KEY_CONTENT || ''
  const privateKeyPem = keyContentRaw.includes('BEGIN PRIVATE KEY')
    ? keyContentRaw
    : Buffer.from(keyContentRaw, 'base64').toString('utf8')

  const token = signAscJwt({
    issuerId: process.env.APPLE_API_ISSUER || '',
    keyId: process.env.APPLE_API_KEY_ID || '',
    privateKeyPem,
  })

  const appsPayload = await ascRequest(token, `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1`)
  const appRecord = appsPayload?.data?.[0]
  if (!appRecord?.id) {
    throw new Error(`App Store Connect app not found for bundleId=${bundleId}`)
  }

  const build = await waitForBuildValid(token, appRecord.id, buildNumber)
  const notes = resolveReleaseNotes(version || '1.0.0')

  // Upsert bilingual What's New notes
  const existingLocs = await ascRequest(token, `/builds/${build.id}/betaBuildLocalizations`)
  const existingByLocale = new Map((existingLocs?.data || []).map(item => [item.attributes?.locale, item.id]))

  for (const payload of buildLocalizationPayloads(build.id, notes)) {
    const loc = payload.data.attributes.locale
    const existingId = existingByLocale.get(loc)
    if (existingId) {
      await ascRequest(token, `/betaBuildLocalizations/${existingId}`, {
        method: 'PATCH',
        body: {
          data: {
            id: existingId,
            type: 'betaBuildLocalizations',
            attributes: { whatsNew: payload.data.attributes.whatsNew },
          },
        },
      })
    }
    else {
      await ascRequest(token, '/betaBuildLocalizations', {
        method: 'POST',
        body: payload,
      })
    }
  }

  let attachedGroup = null
  if (betaGroup.trim()) {
    const groups = await ascRequest(token, `/apps/${appRecord.id}/betaGroups?limit=50`)
    const target = (groups?.data || []).find(g => g.attributes?.name === betaGroup.trim())
    if (target?.id) {
      await ascRequest(token, `/betaGroups/${target.id}/relationships/builds`, {
        method: 'POST',
        body: { data: [{ type: 'builds', id: build.id }] },
      })
      attachedGroup = target.attributes.name
    }
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    appId: appRecord.id,
    buildId: build.id,
    buildNumber,
    localesUpdated: Object.keys(notes),
    attachedGroup,
  }, null, 2)}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
