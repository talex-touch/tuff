import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { chmod, mkdir, open, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

interface DigestEntry {
  readonly stamp: string
  readonly sha256: string
}

interface SignedDigestReceipt {
  readonly version: 1
  readonly entries: Record<
    string,
    {
      readonly stamp: string
      readonly sha256: string
      readonly mac: string
    }
  >
}

const RECEIPT_VERSION = 1
const MAX_RECEIPT_ENTRIES = 128
const digests = new Map<string, DigestEntry>()

let receiptDirOverride: string | null | undefined
let receiptStoreLoaded = false
let receiptStoreKey: Buffer | null = null
let persistedEntries: SignedDigestReceipt['entries'] = {}
let persistQueue: Promise<void> = Promise.resolve()

// ctime moves on every write and on utimes, so a restored mtime cannot hide a rewrite.
function stampOf(details: BigIntStats): string {
  return [details.dev, details.ino, details.size, details.mtimeNs, details.ctimeNs].join(':')
}

function isTestRuntime(): boolean {
  return Boolean(process.env.VITEST || process.env.NODE_ENV === 'test')
}

function resolveReceiptDirectory(): string | null {
  if (receiptDirOverride !== undefined) return receiptDirOverride
  if (isTestRuntime()) return null

  const explicit = process.env.TUFF_LOCAL_EMBEDDING_RECEIPT_DIR?.trim()
  if (explicit) return path.resolve(explicit)

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Tuff', '.security-cache')
  }
  if (process.platform === 'win32') {
    const appData = process.env.LOCALAPPDATA || process.env.APPDATA || os.homedir()
    return path.join(appData, 'Tuff', '.security-cache')
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(xdgConfig, 'tuff', '.security-cache')
}

function computeReceiptMac(key: Buffer, filePath: string, stamp: string, sha256: string): string {
  return createHmac('sha256', key)
    .update(`v${RECEIPT_VERSION}\0${filePath}\0${stamp}\0${sha256}`)
    .digest('hex')
}

function verifyReceiptMac(
  key: Buffer,
  filePath: string,
  stamp: string,
  sha256: string,
  mac: string
): boolean {
  if (!/^[a-f0-9]{64}$/.test(mac)) return false
  const expected = Buffer.from(computeReceiptMac(key, filePath, stamp, sha256), 'hex')
  const actual = Buffer.from(mac, 'hex')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

async function ensureReceiptStoreLoaded(): Promise<{
  dir: string
  key: Buffer
} | null> {
  const dir = resolveReceiptDirectory()
  if (!dir) return null

  if (receiptStoreLoaded && receiptStoreKey) {
    return { dir, key: receiptStoreKey }
  }

  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const keyPath = path.join(dir, 'embedding-digest.key')
    let key: Buffer
    try {
      const existing = await readFile(keyPath)
      if (existing.length === 32) {
        key = existing
      } else {
        key = randomBytes(32)
        await writeFile(keyPath, key, { mode: 0o600 })
        await chmod(keyPath, 0o600).catch(() => undefined)
      }
    } catch {
      key = randomBytes(32)
      await writeFile(keyPath, key, { mode: 0o600 })
      await chmod(keyPath, 0o600).catch(() => undefined)
    }

    const receiptPath = path.join(dir, 'embedding-digest-receipts.json')
    const validEntries: Record<string, { stamp: string; sha256: string; mac: string }> = {}
    try {
      const raw = await readFile(receiptPath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<SignedDigestReceipt>
      if (
        parsed?.version === RECEIPT_VERSION &&
        parsed.entries &&
        typeof parsed.entries === 'object'
      ) {
        for (const [entryPath, record] of Object.entries(parsed.entries)) {
          if (
            record &&
            typeof record.stamp === 'string' &&
            typeof record.sha256 === 'string' &&
            /^[a-f0-9]{64}$/.test(record.sha256) &&
            typeof record.mac === 'string' &&
            verifyReceiptMac(key, entryPath, record.stamp, record.sha256, record.mac)
          ) {
            validEntries[entryPath] = {
              stamp: record.stamp,
              sha256: record.sha256,
              mac: record.mac
            }
          }
        }
      }
    } catch {
      // Missing or corrupted receipt file simply falls back to full streaming SHA-256.
    }

    receiptStoreKey = key
    persistedEntries = validEntries
    receiptStoreLoaded = true
    return { dir, key }
  } catch {
    return null
  }
}

function scheduleReceiptPersist(
  dir: string,
  key: Buffer,
  filePath: string,
  stamp: string,
  sha256: string
): void {
  const mac = computeReceiptMac(key, filePath, stamp, sha256)
  const nextEntries: Record<string, { stamp: string; sha256: string; mac: string }> = {
    ...persistedEntries,
    [filePath]: { stamp, sha256, mac }
  }
  const keys = Object.keys(nextEntries)
  if (keys.length > MAX_RECEIPT_ENTRIES) {
    for (const staleKey of keys.slice(0, keys.length - MAX_RECEIPT_ENTRIES)) {
      delete nextEntries[staleKey]
    }
  }
  persistedEntries = nextEntries
  const payload: SignedDigestReceipt = {
    version: RECEIPT_VERSION,
    entries: nextEntries
  }
  const serialized = JSON.stringify(payload)
  const receiptPath = path.join(dir, 'embedding-digest-receipts.json')
  const tempPath = path.join(
    dir,
    `embedding-digest-receipts.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  )
  persistQueue = persistQueue
    .catch(() => undefined)
    .then(async () => {
      await writeFile(tempPath, serialized, { mode: 0o600 })
      await rename(tempPath, receiptPath)
    })
    .catch(() => undefined)
}

/**
 * Computes or returns a tamper-safe cached SHA-256 digest for a file.
 *
 * Uses a single open file descriptor (`open` -> `fstat({ bigint: true })` -> stream -> closing
 * `fstat`) so TOCTOU path swaps and mid-read mutations are never cached. Cold restarts avoid
 * re-hashing 865 MiB weights by verifying an app-private HMAC-SHA256 receipt bound to
 * `(resolvedPath, dev, ino, size, mtimeNs, ctimeNs)`.
 */
export async function cachedFileSha256(file: string): Promise<string> {
  const key = path.resolve(file)
  const store = await ensureReceiptStoreLoaded()
  // One descriptor for stamp, bytes and closing stamp: two path lookups could name different files.
  const handle = await open(key, 'r')
  try {
    const stamp = stampOf(await handle.stat({ bigint: true }))
    const cached = digests.get(key)
    if (cached?.stamp === stamp) return cached.sha256

    if (store) {
      const receipt = persistedEntries[key]
      if (
        receipt &&
        receipt.stamp === stamp &&
        verifyReceiptMac(store.key, key, stamp, receipt.sha256, receipt.mac)
      ) {
        digests.set(key, { stamp, sha256: receipt.sha256 })
        return receipt.sha256
      }
    }

    const hash = createHash('sha256')
    // Leave the descriptor open (no autoClose, no destroy on return): the closing stamp needs it.
    const bytes = createReadStream(key, { fd: handle.fd, autoClose: false, highWaterMark: 8 << 20 })
    for await (const chunk of bytes.iterator({ destroyOnReturn: false })) hash.update(chunk)
    const sha256 = hash.digest('hex')
    // A write during the read leaves bytes that match no stamp: return them, store nothing.
    if (stampOf(await handle.stat({ bigint: true })) === stamp) {
      digests.set(key, { stamp, sha256 })
      if (store) {
        scheduleReceiptPersist(store.dir, store.key, key, stamp, sha256)
      }
    }
    return sha256
  } finally {
    await handle.close()
  }
}

export function clearFileDigestCacheForTests(): void {
  digests.clear()
  receiptStoreLoaded = false
  receiptStoreKey = null
  persistedEntries = {}
}

export function setFileDigestReceiptStoreForTests(directory: string | null | undefined): void {
  receiptDirOverride = directory
  clearFileDigestCacheForTests()
}

export async function flushFileDigestReceiptsForTests(): Promise<void> {
  await persistQueue
}
