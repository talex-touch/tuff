export const sep = '/'
export const delimiter = ':'

function normalizeSlashes(input: string): string {
  return String(input || '').replace(/\\/g, '/')
}

export function isAbsolute(input: string): boolean {
  const s = normalizeSlashes(input)
  return s.startsWith('/') || /^[a-zA-Z]:\//.test(s)
}

export function normalize(input: string): string {
  const s = normalizeSlashes(input)
  if (!s) return '.'
  const leadingSlash = s.startsWith('/')
  const parts = s.split('/')
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop()
      } else if (!leadingSlash) {
        stack.push('..')
      }
    } else {
      stack.push(part)
    }
  }
  const joined = stack.join('/')
  if (leadingSlash) return `/${joined}`
  return joined || '.'
}

export function join(...segments: string[]): string {
  return normalize(segments.filter(Boolean).join('/'))
}

export function resolve(...segments: string[]): string {
  let acc = ''
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i]
    if (!seg) continue
    acc = acc ? `${seg}/${acc}` : seg
    if (isAbsolute(seg)) break
  }
  return normalize(acc || '/')
}

export function dirname(input: string): string {
  const s = normalizeSlashes(input).replace(/\/+$/, '')
  const idx = s.lastIndexOf('/')
  if (idx < 0) return '.'
  if (idx === 0) return '/'
  return s.slice(0, idx)
}

export function basename(input: string, ext?: string): string {
  const s = normalizeSlashes(input).replace(/\/+$/, '')
  const idx = s.lastIndexOf('/')
  const base = idx < 0 ? s : s.slice(idx + 1)
  if (ext && base.endsWith(ext) && base.length > ext.length) {
    return base.slice(0, -ext.length)
  }
  return base
}

export function extname(input: string): string {
  const base = basename(input)
  const idx = base.lastIndexOf('.')
  return idx > 0 ? base.slice(idx) : ''
}

const pathShim = {
  sep,
  delimiter,
  isAbsolute,
  normalize,
  join,
  resolve,
  dirname,
  basename,
  extname,
  posix: {
    sep,
    delimiter,
    isAbsolute,
    normalize,
    join,
    resolve,
    dirname,
    basename,
    extname
  }
}

export const posix = pathShim.posix
export default pathShim
