import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = process.env.TUFF_CATALOG_ROOT
  ? path.resolve(process.env.TUFF_CATALOG_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shardDir = path.join(root, 'shards')
const files = (await readdir(shardDir)).filter(file => file.endsWith('.json')).sort()
const ids = new Set()
const needles = new Map()
const errors = []

const ID_PATTERN = /^app\.[a-z0-9_-]+\.[a-z0-9_-]+$/
const DISALLOWED_BARE_GENERIC_NEEDLES = new Set([
  'mail',
  'warp',
  'spark',
  'arc',
  'rio',
  'wave',
  'kitty',
  'cmd',
  'wt',
  'hyper',
])

for (const file of files) {
  const value = JSON.parse(await readFile(path.join(shardDir, file), 'utf8'))
  const entries = Array.isArray(value) ? value : value.entries
  if (!Array.isArray(entries))
    errors.push(`${file}: entries must be an array`)
  for (const entry of entries ?? []) {
    if (!ID_PATTERN.test(entry.id ?? ''))
      errors.push(`${file}: invalid id ${entry.id}`)
    if (ids.has(entry.id))
      errors.push(`${file}: duplicate id ${entry.id}`)
    ids.add(entry.id)
    for (const value of [entry.weights?.globalBase, ...Object.values(entry.weights?.platforms ?? {}), ...Object.values(entry.weights?.regions ?? {}), ...Object.values(entry.weights?.personas ?? {})]) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100)
        errors.push(`${file}: invalid weight for ${entry.id}`)
    }
    for (const needle of entry.identifiers?.commonNeedles ?? []) {
      const normalized = String(needle).trim().toLocaleLowerCase()
      if (!normalized)
        continue
      if (DISALLOWED_BARE_GENERIC_NEEDLES.has(normalized)) {
        errors.push(`${file}: disallowed bare generic commonNeedle "${needle}" on ${entry.id}`)
      }
      const previous = needles.get(normalized)
      if (previous && previous !== entry.id)
        errors.push(`${file}: commonNeedle collision "${needle}" between ${previous} and ${entry.id}`)
      needles.set(normalized, entry.id)
    }
  }
}
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
}
else {
  console.log(`validated ${files.length} shards and ${ids.size} entries`)
}
