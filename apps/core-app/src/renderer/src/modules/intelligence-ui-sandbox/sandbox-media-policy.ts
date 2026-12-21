export const SANDBOX_MEDIA_MAX_INLINE_BYTES = 4 * 1024 * 1024

export type RasterImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

const SAFE_DATA_RASTER_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i
const SAFE_BLOB_URI_RE = /^blob:(?:https?:\/\/|app:\/\/|file:\/\/|null\/)?[^\s"'<>]+$/i
const SENSITIVE_PATH_SEGMENTS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.env',
  'id_rsa',
  'id_ed25519',
  'keychain',
  'cookies',
  'credentials',
  'secrets',
  'token.json'
]

/**
 * Inspects leading magic bytes of a binary image buffer to determine its authentic raster MIME type.
 * Rejects SVG, HTML, polyglot scripts, or unknown binary payloads.
 */
export function detectRasterMimeByMagicBytes(bytes: Uint8Array): RasterImageMime | null {
  if (bytes.length < 12) return null

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }

  // GIF: GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }

  // WEBP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }

  return null
}

function normalizePosixPath(input: string): string {
  const replaced = input.replace(/\\/g, '/')
  const parts = replaced.split('/')
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop()
      } else {
        stack.push('..')
      }
    } else {
      stack.push(part)
    }
  }
  return (replaced.startsWith('/') ? '/' : '') + stack.join('/')
}

export function isWorkspaceSafeImagePath(
  candidatePath: string,
  workspaceRoot: string
): { allowed: true; normalizedPath: string } | { allowed: false; reason: string } {
  const raw = candidatePath.trim()
  const root = workspaceRoot.trim()
  if (!raw || !root) {
    return { allowed: false, reason: 'Workspace root and image path are required.' }
  }
  if (raw.includes('\0')) {
    return { allowed: false, reason: 'Null byte is not permitted in image path.' }
  }
  const normalizedRoot = normalizePosixPath(root).replace(/\/+$/, '')
  const resolved = raw.startsWith('/')
    ? normalizePosixPath(raw)
    : normalizePosixPath(`${normalizedRoot}/${raw}`)

  if (resolved !== normalizedRoot && !resolved.startsWith(`${normalizedRoot}/`)) {
    return { allowed: false, reason: 'Path escapes active workspace root.' }
  }

  const lowerSegments = resolved.toLowerCase().split('/')
  for (const seg of lowerSegments) {
    if (SENSITIVE_PATH_SEGMENTS.some((denied) => seg === denied || seg.startsWith(`${denied}.`))) {
      return { allowed: false, reason: `Denied sensitive path segment "${seg}".` }
    }
  }
  return { allowed: true, normalizedPath: resolved }
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64')
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

export function inlineSafeRasterBytes(
  bytes: Uint8Array
):
  | { ok: true; dataUrl: string; mime: RasterImageMime; byteLength: number }
  | { ok: false; error: string } {
  if (bytes.byteLength === 0) {
    return { ok: false, error: 'Image buffer is empty.' }
  }
  if (bytes.byteLength > SANDBOX_MEDIA_MAX_INLINE_BYTES) {
    return {
      ok: false,
      error: `Image exceeds ${SANDBOX_MEDIA_MAX_INLINE_BYTES} byte inline limit (${bytes.byteLength} bytes).`
    }
  }
  const mime = detectRasterMimeByMagicBytes(bytes)
  if (!mime) {
    return {
      ok: false,
      error:
        'Unsupported or unsafe image binary (only PNG, JPEG, WebP, and GIF magic bytes are allowed).'
    }
  }
  return {
    ok: true,
    mime,
    byteLength: bytes.byteLength,
    dataUrl: `data:${mime};base64,${bytesToBase64(bytes)}`
  }
}

/**
 * Per-card & per-session remote image consent store aligned with `remote-image-policy.ts`.
 * Remote `https://` images are strictly blocked by default (zero network leakage) until
 * explicitly approved for a single URL or the active session.
 */
export class SandboxRemoteImageConsentStore {
  private readonly allowedUrls = new Set<string>()
  private readonly allowedSessions = new Set<string>()

  isAllowed(url: string, sessionId?: string): boolean {
    const normalized = this.normalizeHttpsUrl(url)
    if (!normalized) return false
    if (sessionId && this.allowedSessions.has(sessionId)) return true
    return this.allowedUrls.has(normalized)
  }

  allowOnce(url: string): boolean {
    const normalized = this.normalizeHttpsUrl(url)
    if (!normalized) return false
    this.allowedUrls.add(normalized)
    return true
  }

  allowSession(sessionId: string): void {
    if (sessionId.trim()) {
      this.allowedSessions.add(sessionId.trim())
    }
  }

  revokeSession(sessionId: string): void {
    this.allowedSessions.delete(sessionId.trim())
  }

  reset(): void {
    this.allowedUrls.clear()
    this.allowedSessions.clear()
  }

  private normalizeHttpsUrl(raw: string): string | null {
    try {
      const parsed = new URL(raw.trim())
      if (parsed.protocol !== 'https:' || !parsed.hostname) return null
      return parsed.href
    } catch {
      return null
    }
  }
}

export const sharedSandboxRemoteImageConsent = new SandboxRemoteImageConsentStore()

/**
 * Unified lightbox image source validator shared across sandbox bridge and `HomeMessageRow`.
 * - Always permits safe local raster `data:image/(png|jpeg|webp|gif);base64,...` and host `blob:` URLs.
 * - Rejects raw `data:image/svg+xml` in host `<img>` lightboxes (SVG must stay in sandbox or be rasterized).
 * - Permits `https://` remote images ONLY when explicitly granted in `consentStore`.
 */
export function isAllowedSandboxLightboxImageSrc(
  src: string,
  options?: {
    allowBlob?: boolean
    sessionId?: string
    consentStore?: SandboxRemoteImageConsentStore
  }
): boolean {
  const trimmed = src.trim()
  if (!trimmed || trimmed.length > 4 * 1024 * 1024) return false

  if (SAFE_DATA_RASTER_RE.test(trimmed)) {
    return true
  }
  if (options?.allowBlob !== false && SAFE_BLOB_URI_RE.test(trimmed)) {
    return true
  }
  if (/^https:\/\//i.test(trimmed)) {
    const store = options?.consentStore ?? sharedSandboxRemoteImageConsent
    return store.isAllowed(trimmed, options?.sessionId)
  }
  return false
}
