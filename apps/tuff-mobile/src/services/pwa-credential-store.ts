import { hasWindow } from '@talex-touch/utils/env'
import { isNativeApp, secureStorageGet, secureStorageRemove, secureStorageSet } from '@/platform/native-bridge'

const IDB_NAME = 'tuff-mobile-vault-v1'
const IDB_STORE = 'wrapped_entries'
const WRAPPING_KEY_ID = 'pwa-device-wrap-key-v1'
const REMEMBER_FLAG_KEY = 'tuff-mobile-pwa-remember'

interface WrappedEnvelope {
  v: 1
  iv: string
  ct: string
}

const memoryStore = new Map<string, string>()

function bytesToB64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!)
  return btoa(bin)
}

function b64ToBytes(value: string): Uint8Array {
  const bin = atob(value)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

function openVaultDb(): Promise<IDBDatabase | null> {
  if (!hasWindow() || typeof window.indexedDB === 'undefined')
    return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(IDB_STORE))
          db.createObjectStore(IDB_STORE)
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    }
    catch {
      resolve(null)
    }
  })
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openVaultDb()
  if (!db)
    return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).get(key)
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null)
      req.onerror = () => resolve(null)
    }
    catch {
      resolve(null)
    }
  })
}

async function idbPut(key: string, value: unknown): Promise<boolean> {
  const db = await openVaultDb()
  if (!db)
    return false
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).put(value, key)
      tx.oncomplete = () => resolve(true)
      tx.onerror = () => resolve(false)
    }
    catch {
      resolve(false)
    }
  })
}

async function idbDelete(key: string): Promise<void> {
  const db = await openVaultDb()
  if (!db)
    return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    }
    catch {
      resolve()
    }
  })
}

async function getOrCreateNonExtractableWrapKey(): Promise<CryptoKey | null> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle)
    return null
  const existing = await idbGet<CryptoKey>(WRAPPING_KEY_ID)
  if (existing)
    return existing
  // Non-extractable AES-256-GCM wrapping key kept solely inside IndexedDB structured clone (L078).
  const key = await subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
  await idbPut(WRAPPING_KEY_ID, key)
  return key
}

export function isPwaRememberBrowserEnabled(): boolean {
  if (!hasWindow())
    return false
  try {
    return window.localStorage.getItem(REMEMBER_FLAG_KEY) === '1'
  }
  catch {
    return false
  }
}

export async function setPwaRememberBrowser(enabled: boolean): Promise<void> {
  if (!hasWindow())
    return
  try {
    if (enabled)
      window.localStorage.setItem(REMEMBER_FLAG_KEY, '1')
    else
      window.localStorage.removeItem(REMEMBER_FLAG_KEY)
  }
  catch {
    // Ignore storage quota restrictions.
  }
  if (!enabled) {
    await clearPwaWrappedCredentials()
  }
}

export async function clearPwaWrappedCredentials(): Promise<void> {
  memoryStore.clear()
  const db = await openVaultDb()
  if (!db)
    return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    }
    catch {
      resolve()
    }
  })
}

/**
 * PRD §6.3 compliant credential persistence (L078):
 * - Native Capacitor container: delegates strictly to hardware-backed `SecureStoragePlugin` (fail-closed).
 * - Web/PWA browser: NEVER writes sensitive host credentials / device identity keys to plaintext
 *   `window.localStorage`. Uses memory-only ephemeral storage by default, or non-extractable
 *   WebCrypto AES-256-GCM encrypted envelope in IndexedDB ONLY when user explicitly opts into
 *   "Remember this browser".
 */
export async function credentialStorageGet(key: string): Promise<string | null> {
  if (isNativeApp()) {
    return await secureStorageGet(key)
  }
  if (memoryStore.has(key)) {
    return memoryStore.get(key) ?? null
  }
  if (!isPwaRememberBrowserEnabled()) {
    return null
  }
  const wrapKey = await getOrCreateNonExtractableWrapKey()
  const env = await idbGet<WrappedEnvelope>(`entry:${key}`)
  if (!wrapKey || !env || env.v !== 1 || !globalThis.crypto?.subtle) {
    return null
  }
  try {
    const ivBytes = b64ToBytes(env.iv)
    const ctBytes = b64ToBytes(env.ct)
    const ivBuf = ivBytes.buffer.slice(ivBytes.byteOffset, ivBytes.byteOffset + ivBytes.byteLength) as ArrayBuffer
    const ctBuf = ctBytes.buffer.slice(ctBytes.byteOffset, ctBytes.byteOffset + ctBytes.byteLength) as ArrayBuffer
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBuf },
      wrapKey,
      ctBuf,
    )
    const decoded = new TextDecoder().decode(plain)
    memoryStore.set(key, decoded)
    return decoded
  }
  catch {
    return null
  }
}

export async function credentialStorageSet(key: string, value: string): Promise<void> {
  if (isNativeApp()) {
    await secureStorageSet(key, value)
    return
  }
  memoryStore.set(key, value)
  if (!isPwaRememberBrowserEnabled()) {
    return
  }
  const wrapKey = await getOrCreateNonExtractableWrapKey()
  if (!wrapKey || !globalThis.crypto?.subtle) {
    return
  }
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const ivBuf = iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer
  const encoded = new TextEncoder().encode(value)
  const plainBuf = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBuf },
    wrapKey,
    plainBuf,
  )
  await idbPut(`entry:${key}`, {
    v: 1,
    iv: bytesToB64(iv),
    ct: bytesToB64(new Uint8Array(ct)),
  } satisfies WrappedEnvelope)
}

export async function credentialStorageRemove(key: string): Promise<void> {
  if (isNativeApp()) {
    await secureStorageRemove(key)
    return
  }
  memoryStore.delete(key)
  await idbDelete(`entry:${key}`)
}
