import { createHash, createSign } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = process.env.TUFF_CATALOG_ROOT
  ? path.resolve(process.env.TUFF_CATALOG_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shards = (await readdir(path.join(root, 'shards'))).filter((file) => file.endsWith('.json')).sort()
const entries = []
for (const file of shards) {
  const value = JSON.parse(await readFile(path.join(root, 'shards', file), 'utf8'))
  entries.push(...(Array.isArray(value) ? value : value.entries ?? []))
}
const pack = { contractVersion: 1, type: 'app-prior-catalog', packId: 'official.app-prior', version: process.env.CATALOG_VERSION ?? new Date().toISOString().slice(0, 7), catalogVersion: Number(process.env.CATALOG_VERSION_NUMBER ?? Date.now()), schemaVersion: 1, revision: process.env.CATALOG_REVISION ?? new Date().toISOString().slice(0, 7), lastReviewedAt: process.env.CATALOG_REVIEWED_AT ?? new Date().toISOString().slice(0, 10), reviewCycleDays: 30, nextReviewDueAt: process.env.CATALOG_NEXT_REVIEW_DUE_AT ?? new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), createdAt: new Date().toISOString(), entries }
const payload = Buffer.from(JSON.stringify(pack))
const payloadSha256 = createHash('sha256').update(payload).digest('hex')
const manifest = { contractVersion: 1, type: 'app-prior-catalog', packId: pack.packId, version: pack.version, schemaVersion: 1, createdAt: pack.createdAt, minSdkapi: 260713, locales: ['zh-CN', 'en-US'], entryCount: entries.length, payloadBytes: payload.byteLength, payloadSha256, signatureAlgorithm: 'rsa-sha256', keyId: 'release-v1' }
const signingPayload = Buffer.from(JSON.stringify({ kind: 'tuff.catalog.manifest', ...manifest }))
const signer = createSign('RSA-SHA256')
signer.update(signingPayload)
manifest.signature = signer.sign(process.env.TUFF_CATALOG_SIGNING_PRIVATE_KEY, 'base64')
const output = path.join(root, 'dist', 'v1')
await mkdir(path.join(output, 'packs', pack.version), { recursive: true })
await writeFile(path.join(output, 'latest.json'), `${JSON.stringify(manifest)}\n`)
await writeFile(path.join(output, 'packs', pack.version, `${payloadSha256}.json`), payload)
console.log(`built ${pack.version} ${payloadSha256}`)
