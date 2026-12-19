/**
 * Pure TypeScript ISO/IEC 18004 QR Code encoder & SVG renderer (Byte mode, Versions 1–20,
 * Error Correction Levels L and M, zero external dependencies).
 *
 * Capacity in Byte mode:
 * - Level L: up to 858 UTF-8 bytes (Version 20)
 * - Level M: up to 666 UTF-8 bytes (Version 20)
 *
 * This comfortably covers full `tuff://pair?d=<base64url(JSON)>` pairing URIs with LAN + Relay URLs
 * and X25519/P-256 public keys while emitting crisp, camera-scannable SVG path markup.
 */

export type QrErrorCorrectionLevel = 'L' | 'M'

export interface QrMatrixResult {
  version: number
  size: number
  ecc: QrErrorCorrectionLevel
  mask: number
  modules: boolean[][]
}

export interface QrSvgModel {
  version: number
  size: number
  ecc: QrErrorCorrectionLevel
  mask: number
  quietZone: number
  viewBoxSize: number
  pathData: string
}

export interface QrSvgOptions {
  ecc?: QrErrorCorrectionLevel
  quietZone?: number
  darkColor?: string
  lightColor?: string
  ariaLabel?: string
}

const MIN_VERSION = 1
const MAX_VERSION = 20

/**
 * ISO/IEC 18004 Table 9: ECC codewords per block, indexed by version (1..20).
 * Index 0 is unused.
 */
const ECC_CODEWORDS_PER_BLOCK: Record<QrErrorCorrectionLevel, readonly number[]> = {
  L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28],
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26]
}

/**
 * ISO/IEC 18004 Table 9: Number of error-correction blocks, indexed by version (1..20).
 * Index 0 is unused.
 */
const NUM_ERROR_CORRECTION_BLOCKS: Record<QrErrorCorrectionLevel, readonly number[]> = {
  L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8],
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16]
}

const ECC_FORMAT_BITS: Record<QrErrorCorrectionLevel, number> = {
  L: 1, // 0b01
  M: 0 // 0b00
}

function getNumRawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2
    result -= (25 * numAlign - 10) * numAlign - 55
    if (version >= 7) {
      result -= 36
    }
  }
  return result
}

function getNumDataCodewords(version: number, ecc: QrErrorCorrectionLevel): number {
  const totalCodewords = Math.floor(getNumRawDataModules(version) / 8)
  return (
    totalCodewords -
    ECC_CODEWORDS_PER_BLOCK[ecc][version]! * NUM_ERROR_CORRECTION_BLOCKS[ecc][version]!
  )
}

function getAlignmentPatternPositions(version: number): number[] {
  if (version === 1) return []
  const numAlign = Math.floor(version / 7) + 2
  const step = Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2
  const positions: number[] = [6]
  for (let pos = version * 4 + 10; positions.length < numAlign; pos -= step) {
    positions.splice(1, 0, pos)
  }
  return positions
}

/** GF(2^8) multiplication modulo primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d). */
function gfMultiply(x: number, y: number): number {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d)
    z ^= ((y >>> i) & 1) * x
  }
  return z
}

function rsComputeDivisor(degree: number): Uint8Array {
  const result = new Uint8Array(degree)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMultiply(result[j]!, root)
      if (j + 1 < degree) {
        result[j]! ^= result[j + 1]!
      }
    }
    root = gfMultiply(root, 0x02)
  }
  return result
}

function rsComputeRemainder(data: Uint8Array, divisor: Uint8Array): Uint8Array {
  const result = new Uint8Array(divisor.length)
  for (const byte of data) {
    const factor = byte ^ result[0]!
    result.copyWithin(0, 1)
    result[result.length - 1] = 0
    for (let i = 0; i < divisor.length; i++) {
      result[i]! ^= gfMultiply(divisor[i]!, factor)
    }
  }
  return result
}

function appendBits(buffer: number[], value: number, bitLength: number): void {
  for (let i = bitLength - 1; i >= 0; i--) {
    buffer.push((value >>> i) & 1)
  }
}

function encodeByteDataCodewords(
  bytes: Uint8Array,
  version: number,
  ecc: QrErrorCorrectionLevel
): Uint8Array {
  const dataCapacityBytes = getNumDataCodewords(version, ecc)
  const dataCapacityBits = dataCapacityBytes * 8
  const charCountBits = version <= 9 ? 8 : 16

  const bits: number[] = []
  // Byte mode indicator: 0100
  appendBits(bits, 0b0100, 4)
  appendBits(bits, bytes.length, charCountBits)
  for (const b of bytes) {
    appendBits(bits, b, 8)
  }

  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, dataCapacityBits - bits.length)
  appendBits(bits, 0, terminatorLen)

  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0)
  }

  // Pad alternating bytes 0xEC and 0x11
  const padBytes = [0xec, 0x11]
  let padIndex = 0
  while (bits.length < dataCapacityBits) {
    appendBits(bits, padBytes[padIndex % 2]!, 8)
    padIndex++
  }

  const codewords = new Uint8Array(dataCapacityBytes)
  for (let i = 0; i < dataCapacityBytes; i++) {
    let byte = 0
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i * 8 + b]!
    }
    codewords[i] = byte
  }
  return codewords
}

function addEccAndInterleave(
  dataCodewords: Uint8Array,
  version: number,
  ecc: QrErrorCorrectionLevel
): Uint8Array {
  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[ecc][version]!
  const blockEccLen = ECC_CODEWORDS_PER_BLOCK[ecc][version]!
  const rawCodewords = Math.floor(getNumRawDataModules(version) / 8)
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks)
  const shortBlockLen = Math.floor(rawCodewords / numBlocks)

  const blocks: Uint8Array[] = []
  const rsDiv = rsComputeDivisor(blockEccLen)

  let offset = 0
  for (let i = 0; i < numBlocks; i++) {
    const dataLen = shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1)
    const dat = dataCodewords.subarray(offset, offset + dataLen)
    offset += dataLen
    const eccBytes = rsComputeRemainder(dat, rsDiv)

    const block = new Uint8Array(shortBlockLen + 1)
    block.set(dat, 0)
    // Short blocks leave slot `shortBlockLen - blockEccLen` unused during data interleaving
    block.set(eccBytes, shortBlockLen + 1 - blockEccLen)
    blocks.push(block)
  }

  const result = new Uint8Array(rawCodewords)
  let outIdx = 0
  const maxDataLen = shortBlockLen - blockEccLen + 1
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i === shortBlockLen - blockEccLen && b < numShortBlocks) continue
      result[outIdx++] = blocks[b]![i]!
    }
  }
  for (let i = 0; i < blockEccLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      result[outIdx++] = blocks[b]![maxDataLen + i]!
    }
  }
  return result
}

function getBit(value: number, index: number): boolean {
  return ((value >>> index) & 1) !== 0
}

function maskCondition(mask: number, x: number, y: number): boolean {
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
      return false
  }
}

function applyMask(modules: boolean[][], isFunction: boolean[][], mask: number): void {
  const size = modules.length
  for (let y = 0; y < size; y++) {
    const row = modules[y]!
    const fnRow = isFunction[y]!
    for (let x = 0; x < size; x++) {
      if (!fnRow[x] && maskCondition(mask, x, y)) {
        row[x] = !row[x]
      }
    }
  }
}

function drawFormatBits(
  modules: boolean[][],
  isFunction: boolean[][],
  ecc: QrErrorCorrectionLevel,
  mask: number
): void {
  const size = modules.length
  const data = (ECC_FORMAT_BITS[ecc] << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  }
  const bits = ((data << 10) | rem) ^ 0x5412

  const set = (x: number, y: number, dark: boolean): void => {
    modules[y]![x] = dark
    isFunction[y]![x] = true
  }

  for (let i = 0; i <= 5; i++) set(8, i, getBit(bits, i))
  set(8, 7, getBit(bits, 6))
  set(8, 8, getBit(bits, 7))
  set(7, 8, getBit(bits, 8))
  for (let i = 9; i < 15; i++) set(14 - i, 8, getBit(bits, i))

  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, getBit(bits, i))
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, getBit(bits, i))
  set(8, size - 8, true)
}

function drawVersionBits(modules: boolean[][], isFunction: boolean[][], version: number): void {
  if (version < 7) return
  const size = modules.length
  let rem = version
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  }
  const bits = (version << 12) | rem

  for (let i = 0; i < 18; i++) {
    const dark = getBit(bits, i)
    const a = size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    modules[a]![b] = dark
    isFunction[a]![b] = true
    modules[b]![a] = dark
    isFunction[b]![a] = true
  }
}

function drawFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  version: number,
  ecc: QrErrorCorrectionLevel
): void {
  const size = modules.length
  const set = (x: number, y: number, dark: boolean): void => {
    modules[y]![x] = dark
    isFunction[y]![x] = true
  }

  // Timing patterns
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }

  // Finder patterns + 1-module light separators
  const drawFinder = (cx: number, cy: number): void => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx
        const y = cy + dy
        if (x >= 0 && x < size && y >= 0 && y < size) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy))
          set(x, y, dist !== 2 && dist !== 4)
        }
      }
    }
  }
  drawFinder(3, 3)
  drawFinder(size - 4, 3)
  drawFinder(3, size - 4)

  // Alignment patterns
  const alignPos = getAlignmentPatternPositions(version)
  const numAlign = alignPos.length
  for (let i = 0; i < numAlign; i++) {
    for (let j = 0; j < numAlign; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === numAlign - 1) ||
        (i === numAlign - 1 && j === 0)
      ) {
        continue
      }
      const cx = alignPos[i]!
      const cy = alignPos[j]!
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }

  // Reserve format & version metadata areas
  drawFormatBits(modules, isFunction, ecc, 0)
  drawVersionBits(modules, isFunction, version)
}

function drawCodewords(modules: boolean[][], isFunction: boolean[][], codewords: Uint8Array): void {
  const size = modules.length
  let bitIdx = 0
  const totalBits = codewords.length * 8

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let vert = 0; vert < size; vert++) {
      const y = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const x = right - j
        if (!isFunction[y]![x]) {
          const dark = bitIdx < totalBits && getBit(codewords[bitIdx >>> 3]!, 7 - (bitIdx & 7))
          modules[y]![x] = dark
          bitIdx++
        }
      }
    }
  }
}

function countFinderPenalty(runHistory: number[]): number {
  const n = runHistory[1]!
  const core =
    n > 0 &&
    runHistory[2] === n &&
    runHistory[3] === n * 3 &&
    runHistory[4] === n &&
    runHistory[5] === n
  if (!core) return 0
  return (
    (runHistory[0]! >= n * 4 && runHistory[6]! >= n ? 1 : 0) +
    (runHistory[6]! >= n * 4 && runHistory[0]! >= n ? 1 : 0)
  )
}

function evaluatePenalty(modules: boolean[][]): number {
  const size = modules.length
  let penalty = 0

  const addRunHistory = (history: number[], runLen: number): void => {
    history.pop()
    history.unshift(runLen)
  }

  // Rule 1 (adjacent same-color runs >= 5) + Rule 3 (finder-like 1:1:3:1:1 patterns) per row
  for (let y = 0; y < size; y++) {
    let runColor = false
    let runX = 0
    const history = [0, 0, 0, 0, 0, 0, 0]
    for (let x = 0; x < size; x++) {
      const color = modules[y]![x]!
      if (color === runColor) {
        runX++
        if (runX === 5) penalty += 3
        else if (runX > 5) penalty++
      } else {
        addRunHistory(history, runX)
        if (!runColor) penalty += countFinderPenalty(history) * 40
        runColor = color
        runX = 1
      }
    }
    if (runColor) {
      addRunHistory(history, runX)
      addRunHistory(history, 0)
    } else {
      addRunHistory(history, runX)
    }
    penalty += countFinderPenalty(history) * 40
  }

  // Rule 1 + Rule 3 per column
  for (let x = 0; x < size; x++) {
    let runColor = false
    let runY = 0
    const history = [0, 0, 0, 0, 0, 0, 0]
    for (let y = 0; y < size; y++) {
      const color = modules[y]![x]!
      if (color === runColor) {
        runY++
        if (runY === 5) penalty += 3
        else if (runY > 5) penalty++
      } else {
        addRunHistory(history, runY)
        if (!runColor) penalty += countFinderPenalty(history) * 40
        runColor = color
        runY = 1
      }
    }
    if (runColor) {
      addRunHistory(history, runY)
      addRunHistory(history, 0)
    } else {
      addRunHistory(history, runY)
    }
    penalty += countFinderPenalty(history) * 40
  }

  // Rule 2: 2x2 same-color blocks
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const color = modules[y]![x]!
      if (
        color === modules[y]![x + 1] &&
        color === modules[y + 1]![x] &&
        color === modules[y + 1]![x + 1]
      ) {
        penalty += 3
      }
    }
  }

  // Rule 4: dark/light balance
  let darkCount = 0
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y]![x]) darkCount++
    }
  }
  const total = size * size
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1
  penalty += Math.max(0, k) * 10

  return penalty
}

function selectVersion(byteLength: number, ecc: QrErrorCorrectionLevel): number {
  for (let version = MIN_VERSION; version <= MAX_VERSION; version++) {
    const charCountBits = version <= 9 ? 8 : 16
    const requiredBits = 4 + charCountBits + byteLength * 8
    const capacityBits = getNumDataCodewords(version, ecc) * 8
    if (requiredBits <= capacityBits) {
      return version
    }
  }
  throw new RangeError(`QR payload exceeds maximum capacity for level ${ecc} (${byteLength} bytes)`)
}

/**
 * Encodes UTF-8 text into a standard ISO/IEC 18004 QR Code boolean matrix (`true` = dark module).
 */
export function encodeQrMatrix(text: string, ecc: QrErrorCorrectionLevel = 'M'): QrMatrixResult {
  const bytes = new TextEncoder().encode(text)
  let resolvedEcc: QrErrorCorrectionLevel = ecc
  let version: number
  try {
    version = selectVersion(bytes.length, resolvedEcc)
  } catch (error) {
    if (resolvedEcc === 'M') {
      resolvedEcc = 'L'
      version = selectVersion(bytes.length, resolvedEcc)
    } else {
      throw error
    }
  }

  const size = version * 4 + 17
  const modules: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  )
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  )

  drawFunctionPatterns(modules, isFunction, version, resolvedEcc)

  const dataCodewords = encodeByteDataCodewords(bytes, version, resolvedEcc)
  const allCodewords = addEccAndInterleave(dataCodewords, version, resolvedEcc)
  drawCodewords(modules, isFunction, allCodewords)

  let bestMask = 0
  let lowestPenalty = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    applyMask(modules, isFunction, mask)
    drawFormatBits(modules, isFunction, resolvedEcc, mask)
    const penalty = evaluatePenalty(modules)
    if (penalty < lowestPenalty) {
      lowestPenalty = penalty
      bestMask = mask
    }
    applyMask(modules, isFunction, mask)
  }

  applyMask(modules, isFunction, bestMask)
  drawFormatBits(modules, isFunction, resolvedEcc, bestMask)

  return {
    version,
    size,
    ecc: resolvedEcc,
    mask: bestMask,
    modules
  }
}

/**
 * Converts a QR matrix into a compact single-`<path>` SVG coordinate model.
 * Consecutive horizontal dark modules are merged into wider runs to keep the DOM tiny and crisp.
 */
export function buildQrSvgPath(
  modules: readonly (readonly boolean[])[],
  quietZone = 4
): { viewBoxSize: number; pathData: string } {
  const margin = Math.max(0, Math.floor(quietZone))
  const size = modules.length
  const viewBoxSize = size + margin * 2
  const segments: string[] = []

  for (let y = 0; y < size; y++) {
    const row = modules[y]!
    let x = 0
    while (x < size) {
      if (!row[x]) {
        x++
        continue
      }
      const start = x
      while (x < size && row[x]) {
        x++
      }
      const runLen = x - start
      segments.push(`M${start + margin},${y + margin}h${runLen}v1h-${runLen}z`)
    }
  }

  return {
    viewBoxSize,
    pathData: segments.join('')
  }
}

/**
 * Encodes text directly into an inline-renderable SVG model (no `v-html` required in Vue templates).
 */
export function buildQrSvgModel(
  text: string,
  options: Pick<QrSvgOptions, 'ecc' | 'quietZone'> = {}
): QrSvgModel {
  const quietZone = options.quietZone ?? 4
  const encoded = encodeQrMatrix(text, options.ecc ?? 'M')
  const { viewBoxSize, pathData } = buildQrSvgPath(encoded.modules, quietZone)
  return {
    version: encoded.version,
    size: encoded.size,
    ecc: encoded.ecc,
    mask: encoded.mask,
    quietZone,
    viewBoxSize,
    pathData
  }
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/**
 * Renders a standalone, self-contained `<svg>` string with crisp edges and standard quiet zone.
 */
export function renderQrSvg(text: string, options: QrSvgOptions = {}): string {
  const model = buildQrSvgModel(text, options)
  const lightColor = escapeXmlAttr(options.lightColor ?? '#ffffff')
  const darkColor = escapeXmlAttr(options.darkColor ?? '#111111')
  const ariaAttr = options.ariaLabel
    ? ` role="img" aria-label="${escapeXmlAttr(options.ariaLabel)}"`
    : ' aria-hidden="true"'

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${model.viewBoxSize} ${model.viewBoxSize}"` +
    ` shape-rendering="crispEdges"${ariaAttr}>` +
    `<rect width="${model.viewBoxSize}" height="${model.viewBoxSize}" fill="${lightColor}"/>` +
    `<path d="${model.pathData}" fill="${darkColor}"/>` +
    `</svg>`
  )
}
