const WIN_RE = /^[a-z]:[\\/]/i

function normPath(v: string): string {
  const n = v.replace(/\\/g, '/')
  if (/^\/[a-z]:\//i.test(n)) return n.slice(1)
  if (WIN_RE.test(n)) return n
  return n.startsWith('/') ? n : `/${n}`
}

function decodeStable(v: string): string {
  let d = v
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(d)
      if (next === d) break
      d = next
    } catch {
      break
    }
  }
  return d
}

export function isHttpSource(s: string): boolean {
  return /^https?:\/\//i.test(s)
}

export function isLocalHttpSource(s: string): boolean {
  return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(s)
}

export function isAbsoluteLocalPath(s: string): boolean {
  return s.startsWith('/') || s.startsWith('\\\\') || WIN_RE.test(s)
}

export function resolveLocalFilePath(source: string): string | null {
  const raw = typeof source === 'string' ? source.trim() : ''
  if (!raw) return null
  if (raw.startsWith('file:')) {
    try {
      return normPath(decodeStable(new URL(raw).pathname))
    } catch {
      return null
    }
  }
  if (raw.startsWith('tfile:')) {
    try {
      const u = new URL(raw)
      if (u.hostname && /^[a-z]$/i.test(u.hostname) && u.pathname.startsWith('/')) {
        return normPath(decodeStable(`${u.hostname}:${u.pathname}`))
      }
      return normPath(decodeStable(u.hostname ? `/${u.hostname}${u.pathname}` : u.pathname))
    } catch {
      const body = raw.replace(/^tfile:\/\//i, '').split(/[?#]/, 1)[0] ?? ''
      return normPath(decodeStable(body.startsWith('/') ? body : `/${body}`))
    }
  }
  return isAbsoluteLocalPath(raw) ? normPath(raw) : null
}

export function toTfileUrl(pathOrUrl: string): string {
  const raw = typeof pathOrUrl === 'string' ? pathOrUrl.trim() : ''
  if (!raw) return ''
  const local = resolveLocalFilePath(raw)
  if (!local) return raw
  const encoded = local
    .split('/')
    .map((seg) => {
      try {
        return encodeURIComponent(decodeURIComponent(seg))
      } catch {
        return encodeURIComponent(seg)
      }
    })
    .join('/')
  return `tfile://${encoded}`
}
