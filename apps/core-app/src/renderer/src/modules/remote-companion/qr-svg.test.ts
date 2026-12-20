import { describe, expect, it } from 'vitest'
import type { QrErrorCorrectionLevel } from './qr-svg'
import { buildQrSvgModel, buildQrSvgPath, encodeQrMatrix, renderQrSvg } from './qr-svg'

/**
 * Independent ISO/IEC 18004 verifier/decoder used purely by unit tests to prove
 * that every generated matrix has valid finder/timing/format/version patterns,
 * zero Reed-Solomon syndromes across all interleaved blocks, and decodes back
 * to the exact UTF-8 input string.
 */

const ECC_PER_BLOCK: Record<QrErrorCorrectionLevel, readonly number[]> = {
  L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28],
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26]
}

const BLOCK_COUNT: Record<QrErrorCorrectionLevel, readonly number[]> = {
  L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8],
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16]
}

function gfMul(a: number, b: number): number {
  let out = 0
  let x = a
  let y = b
  while (y > 0) {
    if (y & 1) out ^= x
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)
    y >>>= 1
  }
  return out
}

function gfPow(base: number, exp: number): number {
  let acc = 1
  for (let i = 0; i < exp; i++) acc = gfMul(acc, base)
  return acc
}

/** Evaluates polynomial `block` at α^0 .. α^(eccLen-1); all values MUST be 0 for a valid RS codeword. */
function computeRsSyndromes(block: Uint8Array, eccLen: number): number[] {
  const syndromes: number[] = []
  for (let i = 0; i < eccLen; i++) {
    const root = gfPow(2, i)
    let val = 0
    for (const byte of block) {
      val = gfMul(val, root) ^ byte
    }
    syndromes.push(val)
  }
  return syndromes
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0
    case 1:
      return y % 2 === 0
    case 2:
      return x % 3 === 0
    case 3:
      return (x + y) % 3 === 0
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    case 7:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
    default:
      throw new Error(`Invalid mask: ${mask}`)
  }
}

function alignmentPositions(version: number): number[] {
  if (version === 1) return []
  const count = Math.floor(version / 7) + 2
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2
  const out = [6]
  for (let p = version * 4 + 10; out.length < count; p -= step) out.splice(1, 0, p)
  return out
}

function buildFunctionMask(version: number): boolean[][] {
  const size = version * 4 + 17
  const fn: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false))

  // Timing
  for (let i = 0; i < size; i++) {
    fn[6]![i] = true
    fn[i]![6] = true
  }
  // Finders + separators + format strips
  for (let y = 0; y < 9; y++) {
    for (let x = 0; x < 9; x++) fn[y]![x] = true
  }
  for (let y = 0; y < 9; y++) {
    for (let x = size - 8; x < size; x++) fn[y]![x] = true
  }
  for (let y = size - 8; y < size; y++) {
    for (let x = 0; x < 9; x++) fn[y]![x] = true
  }
  // Alignment patterns
  const pos = alignmentPositions(version)
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === pos.length - 1) ||
        (i === pos.length - 1 && j === 0)
      ) {
        continue
      }
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          fn[pos[j]! + dy]![pos[i]! + dx] = true
        }
      }
    }
  }
  // Version blocks (v >= 7)
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        fn[size - 11 + j]![i] = true
        fn[i]![size - 11 + j] = true
      }
    }
  }
  return fn
}

function readFormatCopies(modules: boolean[][]): [number, number] {
  const size = modules.length
  let copy1 = 0
  for (let i = 0; i <= 5; i++) if (modules[i]![8]) copy1 |= 1 << i
  if (modules[7]![8]) copy1 |= 1 << 6
  if (modules[8]![8]) copy1 |= 1 << 7
  if (modules[8]![7]) copy1 |= 1 << 8
  for (let i = 9; i < 15; i++) if (modules[8]![14 - i]) copy1 |= 1 << i

  let copy2 = 0
  for (let i = 0; i < 8; i++) if (modules[8]![size - 1 - i]) copy2 |= 1 << i
  for (let i = 8; i < 15; i++) if (modules[size - 15 + i]![8]) copy2 |= 1 << i

  return [copy1, copy2]
}

function readVersionCopies(modules: boolean[][]): [number, number] {
  const size = modules.length
  let bl = 0
  let tr = 0
  for (let i = 0; i < 18; i++) {
    const a = size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    if (modules[a]![b]) bl |= 1 << i
    if (modules[b]![a]) tr |= 1 << i
  }
  return [bl, tr]
}

function decodeQrMatrix(modules: boolean[][]): {
  version: number
  ecc: QrErrorCorrectionLevel
  mask: number
  text: string
  allSyndromesZero: boolean
} {
  const size = modules.length
  const version = (size - 17) / 4
  expect(Number.isInteger(version)).toBe(true)

  const [fmt1, fmt2] = readFormatCopies(modules)
  expect(fmt1).toBe(fmt2)
  const unmaskedFmt = fmt1 ^ 0x5412
  // Check BCH(15,5) remainder === 0
  let rem = unmaskedFmt
  for (let bit = 14; bit >= 10; bit--) {
    if (rem & (1 << bit)) rem ^= 0x537 << (bit - 10)
  }
  expect(rem).toBe(0)

  const data5 = unmaskedFmt >>> 10
  const eccBits = data5 >>> 3
  const mask = data5 & 0b111
  const ecc: QrErrorCorrectionLevel = eccBits === 1 ? 'L' : 'M'

  if (version >= 7) {
    const [v1, v2] = readVersionCopies(modules)
    expect(v1).toBe(v2)
    let vRem = v1
    for (let bit = 17; bit >= 12; bit--) {
      if (vRem & (1 << bit)) vRem ^= 0x1f25 << (bit - 12)
    }
    expect(vRem).toBe(0)
    expect(v1 >>> 12).toBe(version)
  }

  const fnMask = buildFunctionMask(version)
  const rawBits: number[] = []
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let vert = 0; vert < size; vert++) {
      const y = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const x = right - j
        if (!fnMask[y]![x]) {
          const bit = modules[y]![x]! !== maskBit(mask, x, y)
          rawBits.push(bit ? 1 : 0)
        }
      }
    }
  }

  const rawCodewordCount = Math.floor(rawBits.length / 8)
  const rawCodewords = new Uint8Array(rawCodewordCount)
  for (let i = 0; i < rawCodewordCount; i++) {
    let b = 0
    for (let k = 0; k < 8; k++) b = (b << 1) | rawBits[i * 8 + k]!
    rawCodewords[i] = b
  }

  // De-interleave blocks & check Reed-Solomon syndromes
  const numBlocks = BLOCK_COUNT[ecc][version]!
  const eccLen = ECC_PER_BLOCK[ecc][version]!
  const numShortBlocks = numBlocks - (rawCodewordCount % numBlocks)
  const shortBlockLen = Math.floor(rawCodewordCount / numBlocks)
  const shortDataLen = shortBlockLen - eccLen

  const blocks: Uint8Array[] = Array.from(
    { length: numBlocks },
    (_, i) => new Uint8Array(shortBlockLen + (i < numShortBlocks ? 0 : 1))
  )

  let cursor = 0
  for (let i = 0; i < shortDataLen + 1; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i === shortDataLen && b < numShortBlocks) continue
      blocks[b]![i] = rawCodewords[cursor++]!
    }
  }
  for (let i = 0; i < eccLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      const dataLen = shortDataLen + (b < numShortBlocks ? 0 : 1)
      blocks[b]![dataLen + i] = rawCodewords[cursor++]!
    }
  }

  let allSyndromesZero = true
  const dataBytes: number[] = []
  for (let b = 0; b < numBlocks; b++) {
    const syndromes = computeRsSyndromes(blocks[b]!, eccLen)
    if (syndromes.some((s) => s !== 0)) allSyndromesZero = false
    const dataLen = shortDataLen + (b < numShortBlocks ? 0 : 1)
    for (let i = 0; i < dataLen; i++) dataBytes.push(blocks[b]![i]!)
  }

  // Parse Byte-mode bitstream
  const dataBits: number[] = []
  for (const byte of dataBytes) {
    for (let k = 7; k >= 0; k--) dataBits.push((byte >>> k) & 1)
  }
  const readBits = (offset: number, len: number): number => {
    let v = 0
    for (let i = 0; i < len; i++) v = (v << 1) | dataBits[offset + i]!
    return v
  }

  const mode = readBits(0, 4)
  expect(mode).toBe(0b0100) // Byte mode
  const countBits = version <= 9 ? 8 : 16
  const byteLen = readBits(4, countBits)
  const decodedBytes = new Uint8Array(byteLen)
  let bitPos = 4 + countBits
  for (let i = 0; i < byteLen; i++) {
    decodedBytes[i] = readBits(bitPos, 8)
    bitPos += 8
  }

  return {
    version,
    ecc,
    mask,
    text: new TextDecoder().decode(decodedBytes),
    allSyndromesZero
  }
}

function assertFinderPattern(modules: boolean[][], originX: number, originY: number): void {
  for (let dy = 0; dy < 7; dy++) {
    for (let dx = 0; dx < 7; dx++) {
      const expected =
        dy === 0 || dy === 6 || dx === 0 || dx === 6 || (dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4)
      expect(modules[originY + dy]![originX + dx]).toBe(expected)
    }
  }
}

describe('qr-svg pure TypeScript ISO/IEC 18004 QR encoder', () => {
  it('draws standard finder patterns, separators, timing lines, and dark module', () => {
    const qr = encodeQrMatrix('tuff://pair?d=hello', 'M')
    expect(qr.version).toBe(2)
    expect(qr.size).toBe(25)

    // Three 7x7 corner finder patterns
    assertFinderPattern(qr.modules, 0, 0)
    assertFinderPattern(qr.modules, qr.size - 7, 0)
    assertFinderPattern(qr.modules, 0, qr.size - 7)

    // White 1-module separators around top-left finder
    for (let i = 0; i < 8; i++) {
      expect(qr.modules[7]![i]).toBe(false)
      expect(qr.modules[i]![7]).toBe(false)
    }

    // Alternating timing patterns on row 6 and column 6
    for (let i = 8; i < qr.size - 8; i++) {
      expect(qr.modules[6]![i]).toBe(i % 2 === 0)
      expect(qr.modules[i]![6]).toBe(i % 2 === 0)
    }

    // Mandatory dark module at (8, size - 8)
    expect(qr.modules[qr.size - 8]![8]).toBe(true)
  })

  it('round-trips short, UTF-8, version-7, and realistic tuff://pair?d=... URIs with zero RS syndromes', () => {
    const realisticPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        hostId: 'host-9f8e7d6c-5b4a-3c2d-1e0f-aabbccddeeff',
        hostName: 'MacBook Pro (Work)',
        platform: 'darwin',
        lanUrl: 'ws://192.168.1.42:43130/companion',
        relayUrl: 'wss://nexus.tuff.tagzxia.com/api/v1/companion/relay/rm_8f2a9c4b1e7d',
        roomId: 'rm_8f2a9c4b1e7d6a5f4c3b2a10',
        hostPublicKeyB64: 'MCowBQYDK2VwAyEAz8vX9aK2nQ4pL7mR1sT6uW3yB5dF8hJ0',
        pairingCode: '482917',
        expiresAt: 1797690197000
      })
    ).toString('base64url')

    const samples: Array<{ label: string; text: string; ecc: QrErrorCorrectionLevel }> = [
      { label: 'v1 ascii', text: 'TUFF-482917', ecc: 'M' },
      { label: 'utf-8 bilingual', text: 'Tuff 桌面端 · Mobile Companion', ecc: 'M' },
      { label: 'v7 boundary (version info bits)', text: 'A'.repeat(110), ecc: 'M' },
      {
        label: 'realistic pairing URI (ECC-M)',
        text: `tuff://pair?d=${realisticPayload}`,
        ecc: 'M'
      },
      {
        label: 'realistic pairing URI (ECC-L)',
        text: `tuff://pair?d=${realisticPayload}`,
        ecc: 'L'
      }
    ]

    for (const sample of samples) {
      const qr = encodeQrMatrix(sample.text, sample.ecc)
      const decoded = decodeQrMatrix(qr.modules)
      expect(decoded.allSyndromesZero, `${sample.label} RS syndromes`).toBe(true)
      expect(decoded.version, `${sample.label} version`).toBe(qr.version)
      expect(decoded.ecc, `${sample.label} ecc`).toBe(qr.ecc)
      expect(decoded.mask, `${sample.label} mask`).toBe(qr.mask)
      expect(decoded.text, `${sample.label} text`).toBe(sample.text)
    }
  })

  it('automatically steps down from ECC-M to ECC-L for long payloads up to 858 bytes and rejects overflow', () => {
    const longPayload = `tuff://pair?d=${'x'.repeat(720)}`
    const qr = encodeQrMatrix(longPayload, 'M')
    expect(qr.ecc).toBe('L')
    expect(qr.version).toBeLessThanOrEqual(20)
    const decoded = decodeQrMatrix(qr.modules)
    expect(decoded.allSyndromesZero).toBe(true)
    expect(decoded.text).toBe(longPayload)

    expect(() => encodeQrMatrix('z'.repeat(900), 'L')).toThrow(RangeError)
  })

  it('produces deterministic crisp SVG path markup with standard quiet zone', () => {
    const uri = 'tuff://pair?d=eyJ2IjoxLCJwYWlyaW5nQ29kZSI6IjEyMzQ1NiJ9'
    const svgA = renderQrSvg(uri, { ariaLabel: 'Pair mobile device "iPhone"' })
    const svgB = renderQrSvg(uri, { ariaLabel: 'Pair mobile device "iPhone"' })

    expect(svgA).toBe(svgB)
    expect(svgA).toContain('shape-rendering="crispEdges"')
    expect(svgA).toContain('role="img"')
    expect(svgA).toContain('aria-label="Pair mobile device &quot;iPhone&quot;"')

    const model = buildQrSvgModel(uri, { quietZone: 4 })
    expect(model.viewBoxSize).toBe(model.size + 8)
    expect(model.pathData.startsWith('M4,4')).toBe(true)
    expect(svgA).toContain(`viewBox="0 0 ${model.viewBoxSize} ${model.viewBoxSize}"`)

    const zeroMargin = buildQrSvgPath(encodeQrMatrix('hi', 'M').modules, 0)
    expect(zeroMargin.viewBoxSize).toBe(21)
    expect(zeroMargin.pathData.startsWith('M0,0')).toBe(true)
  })
})
