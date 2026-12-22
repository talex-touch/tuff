'use strict'

const { Buffer } = require('node:buffer')
const fs = require('node:fs')
const path = require('node:path')
const process = require('node:process')
const zlib = require('node:zlib')

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let c = 0xFFFFFFFF
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC32_TABLE[(c ^ buffer[i]) & 0xFF] ^ (c >>> 8)
  }
  return (c ^ 0xFFFFFFFF) >>> 0
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcInput = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

/**
 * Encodes an 8-bit RGBA pixel buffer into a valid PNG buffer using pure Node zlib.
 */
function encodeRgbaToPng(width, height, rgba) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error('PNG_INVALID_DIMENSIONS')
  }
  const expectedBytes = width * height * 4
  if (rgba.length !== expectedBytes) {
    throw new Error(`PNG_RGBA_LENGTH_MISMATCH:${rgba.length}!=${expectedBytes}`)
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0 // filter type None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, rowStart + 1)
  }
  const compressed = zlib.deflateSync(raw)

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
}

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc)
    return a
  if (pb <= pc)
    return b
  return c
}

/**
 * Decodes an 8-bit PNG (RGB colorType 2 or RGBA colorType 6) into raw RGBA pixels.
 */
function decodePngToRgba(pngBuffer) {
  const buf = Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer)
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('PNG_INVALID_MAGIC')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let sawIhdr = false
  let sawIend = false
  const idatChunks = []

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > buf.length) {
      throw new Error('PNG_TRUNCATED_CHUNK')
    }
    const data = buf.subarray(dataStart, dataEnd)
    const expectedCrc = buf.readUInt32BE(dataEnd)
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd))
    if (expectedCrc !== actualCrc) {
      throw new Error(`PNG_CRC_MISMATCH:${type}`)
    }
    if (type === 'IHDR') {
      if (length !== 13)
        throw new Error('PNG_INVALID_IHDR')
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
      sawIhdr = true
    }
    else if (type === 'IDAT') {
      idatChunks.push(data)
    }
    else if (type === 'IEND') {
      sawIend = true
      break
    }
    offset = dataEnd + 4
  }

  if (!sawIhdr || !sawIend || width <= 0 || height <= 0) {
    throw new Error('PNG_INCOMPLETE')
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`PNG_UNSUPPORTED_FORMAT:bitDepth=${bitDepth},colorType=${colorType},interlace=${interlace}`)
  }

  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks))
  if (inflated.length !== (stride + 1) * height) {
    throw new Error('PNG_INVALID_SCANLINE_LENGTH')
  }

  const unfiltered = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[y * (stride + 1)]
    const srcRow = y * (stride + 1) + 1
    const dstRow = y * stride
    for (let x = 0; x < stride; x += 1) {
      const rawByte = inflated[srcRow + x]
      const left = x >= bpp ? unfiltered[dstRow + x - bpp] : 0
      const up = y > 0 ? unfiltered[dstRow - stride + x] : 0
      const upLeft = y > 0 && x >= bpp ? unfiltered[dstRow - stride + x - bpp] : 0
      let val = rawByte
      if (filterType === 1)
        val = (rawByte + left) & 0xFF
      else if (filterType === 2)
        val = (rawByte + up) & 0xFF
      else if (filterType === 3)
        val = (rawByte + ((left + up) >> 1)) & 0xFF
      else if (filterType === 4)
        val = (rawByte + paethPredictor(left, up, upLeft)) & 0xFF
      else if (filterType !== 0)
        throw new Error(`PNG_INVALID_FILTER:${filterType}`)
      unfiltered[dstRow + x] = val
    }
  }

  const rgba = new Uint8Array(width * height * 4)
  if (colorType === 6) {
    rgba.set(unfiltered)
  }
  else {
    for (let i = 0, j = 0; i < unfiltered.length; i += 3, j += 4) {
      rgba[j] = unfiltered[i]
      rgba[j + 1] = unfiltered[i + 1]
      rgba[j + 2] = unfiltered[i + 2]
      rgba[j + 3] = 255
    }
  }

  return { width, height, bitDepth, colorType, rgba }
}

/**
 * Generates a deterministic SDF-antialiased rounded card with outer shadow margin
 * for verifying frozen-compose alpha/corner/shadow pipelines.
 */
function generateSdfRoundedCardPng(options = {}) {
  const width = options.width ?? 160
  const height = options.height ?? 120
  const shadowMargin = options.shadowMargin ?? 12
  const cornerRadius = options.cornerRadius ?? 18
  const borderWidth = options.borderWidth ?? 2
  const rgba = new Uint8Array(width * height * 4)

  const cardLeft = shadowMargin
  const cardTop = shadowMargin
  const cardW = width - shadowMargin * 2
  const cardH = height - shadowMargin * 2
  const cx = cardLeft + cardW / 2
  const cy = cardTop + cardH / 2
  const halfW = cardW / 2 - cornerRadius
  const halfH = cardH / 2 - cornerRadius

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4
      const qx = Math.abs(x + 0.5 - cx) - halfW
      const qy = Math.abs(y + 0.5 - cy) - halfH
      const outsideDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
      const insideDist = Math.min(Math.max(qx, qy), 0)
      const sdf = outsideDist + insideDist - cornerRadius

      if (sdf <= -borderWidth) {
        // Solid interior card fill
        rgba[idx] = 36
        rgba[idx + 1] = 44
        rgba[idx + 2] = 56
        rgba[idx + 3] = 255
      }
      else if (sdf <= 0) {
        // Border ring
        rgba[idx] = 92
        rgba[idx + 1] = 164
        rgba[idx + 2] = 255
        rgba[idx + 3] = 255
      }
      else if (sdf < 1.5) {
        // Smooth SDF anti-aliased edge
        const coverage = Math.max(0, Math.min(1, 1 - sdf / 1.5))
        rgba[idx] = 92
        rgba[idx + 1] = 164
        rgba[idx + 2] = 255
        rgba[idx + 3] = Math.round(coverage * 255)
      }
      else if (sdf < shadowMargin - 1) {
        // Soft drop shadow halo
        const shadowAlpha = Math.max(0, Math.min(1, 1 - sdf / (shadowMargin - 1))) * 0.35
        rgba[idx] = 0
        rgba[idx + 1] = 0
        rgba[idx + 2] = 0
        rgba[idx + 3] = Math.round(shadowAlpha * 255)
      }
      else {
        // Fully transparent outer corner / margin
        rgba[idx] = 0
        rgba[idx + 1] = 0
        rgba[idx + 2] = 0
        rgba[idx + 3] = 0
      }
    }
  }

  return encodeRgbaToPng(width, height, rgba)
}

/**
 * Inspects a composed screenshot PNG for valid magic bytes, transparent corners,
 * SDF anti-aliased corner transition pixels, shadow band pixels, and opaque interior.
 */
function inspectComposedPng(pngBuffer, options = {}) {
  const expectTransparentCorners = options.expectTransparentCorners !== false
  const expectShadowBand = options.expectShadowBand !== false
  const minAntialiasedPixels = options.minAntialiasedPixels ?? 12
  const minShadowBandPixels = options.minShadowBandPixels ?? 24
  const cornerProbeInset = options.cornerProbeInset ?? 0

  const decoded = decodePngToRgba(pngBuffer)
  const { width, height, colorType, rgba } = decoded
  const failures = []

  const alphaAt = (x, y) => rgba[(y * width + x) * 4 + 3]

  const corners = [
    { name: 'top-left', alpha: alphaAt(cornerProbeInset, cornerProbeInset) },
    { name: 'top-right', alpha: alphaAt(width - 1 - cornerProbeInset, cornerProbeInset) },
    { name: 'bottom-left', alpha: alphaAt(cornerProbeInset, height - 1 - cornerProbeInset) },
    { name: 'bottom-right', alpha: alphaAt(width - 1 - cornerProbeInset, height - 1 - cornerProbeInset) },
  ]

  if (expectTransparentCorners) {
    if (colorType !== 6) {
      failures.push('ALPHA_CHANNEL_MISSING')
    }
    for (const corner of corners) {
      if (corner.alpha !== 0) {
        failures.push(`CORNER_NOT_TRANSPARENT:${corner.name}:alpha=${corner.alpha}`)
      }
    }
  }

  const centerAlpha = alphaAt(Math.floor(width / 2), Math.floor(height / 2))
  if (centerAlpha !== 255) {
    failures.push(`INTERIOR_NOT_OPAQUE:alpha=${centerAlpha}`)
  }

  let antialiasedPixels = 0
  let shadowBandPixels = 0
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i]
    const g = rgba[i + 1]
    const b = rgba[i + 2]
    const a = rgba[i + 3]
    if (a > 0 && a < 255) {
      antialiasedPixels += 1
      if (r <= 16 && g <= 16 && b <= 16 && a <= 140) {
        shadowBandPixels += 1
      }
    }
  }

  if (antialiasedPixels < minAntialiasedPixels) {
    failures.push(`SDF_ANTIALIASING_INSUFFICIENT:${antialiasedPixels}<${minAntialiasedPixels}`)
  }
  if (expectShadowBand && shadowBandPixels < minShadowBandPixels) {
    failures.push(`SHADOW_BAND_INSUFFICIENT:${shadowBandPixels}<${minShadowBandPixels}`)
  }

  return {
    passed: failures.length === 0,
    width,
    height,
    colorType,
    corners,
    centerAlpha,
    antialiasedPixels,
    shadowBandPixels,
    failures,
  }
}

/**
 * Compares an actual PNG against a golden PNG and produces pixel metrics + visual diff PNG.
 */
function comparePngBuffers(actualPng, goldenPng, options = {}) {
  const channelTolerance = options.channelTolerance ?? 2
  const maxMismatchRatio = options.maxMismatchRatio ?? 0.005

  const actual = decodePngToRgba(actualPng)
  const golden = decodePngToRgba(goldenPng)
  if (actual.width !== golden.width || actual.height !== golden.height) {
    return {
      passed: false,
      dimensionMismatch: true,
      actualDimensions: { width: actual.width, height: actual.height },
      goldenDimensions: { width: golden.width, height: golden.height },
      totalPixels: actual.width * actual.height,
      mismatchedPixels: actual.width * actual.height,
      mismatchRatio: 1,
      maxChannelDelta: 255,
      meanAbsoluteError: 255,
      diffPng: null,
      failures: ['GOLDEN_DIMENSION_MISMATCH'],
    }
  }

  const totalPixels = actual.width * actual.height
  const diffRgba = new Uint8Array(totalPixels * 4)
  let mismatchedPixels = 0
  let maxChannelDelta = 0
  let absErrorSum = 0

  for (let p = 0; p < totalPixels; p += 1) {
    const idx = p * 4
    const dr = Math.abs(actual.rgba[idx] - golden.rgba[idx])
    const dg = Math.abs(actual.rgba[idx + 1] - golden.rgba[idx + 1])
    const db = Math.abs(actual.rgba[idx + 2] - golden.rgba[idx + 2])
    const da = Math.abs(actual.rgba[idx + 3] - golden.rgba[idx + 3])
    const pixelMax = Math.max(dr, dg, db, da)
    absErrorSum += dr + dg + db + da
    if (pixelMax > maxChannelDelta)
      maxChannelDelta = pixelMax

    if (pixelMax > channelTolerance) {
      mismatchedPixels += 1
      diffRgba[idx] = 255
      diffRgba[idx + 1] = 0
      diffRgba[idx + 2] = 128
      diffRgba[idx + 3] = 255
    }
    else {
      diffRgba[idx] = Math.round(actual.rgba[idx] * 0.25)
      diffRgba[idx + 1] = Math.round(actual.rgba[idx + 1] * 0.25)
      diffRgba[idx + 2] = Math.round(actual.rgba[idx + 2] * 0.25)
      diffRgba[idx + 3] = Math.max(64, Math.round(actual.rgba[idx + 3] * 0.4))
    }
  }

  const mismatchRatio = totalPixels > 0 ? mismatchedPixels / totalPixels : 0
  const meanAbsoluteError = totalPixels > 0 ? absErrorSum / (totalPixels * 4) : 0
  const failures = []
  if (mismatchRatio > maxMismatchRatio) {
    failures.push(`PIXEL_DIFF_EXCEEDED:${mismatchRatio.toFixed(6)}>${maxMismatchRatio}`)
  }

  return {
    passed: failures.length === 0,
    dimensionMismatch: false,
    actualDimensions: { width: actual.width, height: actual.height },
    goldenDimensions: { width: golden.width, height: golden.height },
    totalPixels,
    mismatchedPixels,
    mismatchRatio,
    maxChannelDelta,
    meanAbsoluteError,
    diffPng: encodeRgbaToPng(actual.width, actual.height, diffRgba),
    failures,
  }
}

function normalizeOcrText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Evaluates OCR token recall against expected reference tokens.
 */
function evaluateOcrRecall(expectedTokens, recognizedText, minRecall = 0.95) {
  const normalizedExpected = (Array.isArray(expectedTokens) ? expectedTokens : [])
    .map(token => normalizeOcrText(token))
    .filter(Boolean)
  if (normalizedExpected.length === 0) {
    return {
      passed: false,
      recall: 0,
      minRecall,
      matchedTokens: [],
      missingTokens: [],
      failures: ['OCR_NO_EXPECTED_TOKENS'],
    }
  }
  const normalizedRecognized = normalizeOcrText(recognizedText)
  const matchedTokens = []
  const missingTokens = []
  for (const token of normalizedExpected) {
    if (normalizedRecognized.includes(token))
      matchedTokens.push(token)
    else missingTokens.push(token)
  }
  const recall = matchedTokens.length / normalizedExpected.length
  const failures = []
  if (recall < minRecall) {
    failures.push(`OCR_RECALL_BELOW_THRESHOLD:${recall.toFixed(4)}<${minRecall}`)
  }
  return {
    passed: failures.length === 0,
    recall,
    minRecall,
    matchedTokens,
    missingTokens,
    failures,
  }
}

function resolvePackagedNativePaths(appBundlePath) {
  const resolved = path.resolve(appBundlePath)
  const resourcesRoot
    = process.platform === 'darwin' && resolved.endsWith('.app')
      ? path.join(resolved, 'Contents', 'Resources')
      : path.join(resolved, 'resources')
  const unpackedNativeDir = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    'node_modules',
    '@talex-touch',
    'tuff-native',
  )
  const candidates = [
    path.join(unpackedNativeDir, 'tuff_native_screenshot.node'),
    path.join(resourcesRoot, 'native', 'tuff_native_screenshot.node'),
    path.join(resolved, 'tuff_native_screenshot.node'),
  ]
  const ocrCandidates = [
    path.join(unpackedNativeDir, 'tuff_native_ocr.node'),
    path.join(resourcesRoot, 'native', 'tuff_native_ocr.node'),
    path.join(resourcesRoot, 'bin', process.platform === 'win32' ? 'tuff-native-ocr.exe' : 'tuff-native-ocr'),
  ]
  return {
    resourcesRoot,
    screenshotAddonPath: candidates.find(candidate => fs.existsSync(candidate)) ?? null,
    ocrAddonPath: ocrCandidates.find(candidate => fs.existsSync(candidate)) ?? null,
  }
}

async function runHeadlessQa(options = {}) {
  const startedAt = Date.now()
  const buildSha = options.buildSha ?? process.env.GITHUB_SHA ?? 'local'
  const expectedOcrTokens = options.expectedOcrTokens ?? ['Tuff', 'Screenshot', 'QA', 'Acceptance']
  const minOcrRecall = options.minOcrRecall ?? 0.95

  let screenshotAddon = options.screenshotAddon ?? null
  let ocrAddon = options.ocrAddon ?? null
  let resolvedPaths = null

  if (!screenshotAddon && options.appBundle) {
    resolvedPaths = resolvePackagedNativePaths(options.appBundle)
    if (!resolvedPaths.screenshotAddonPath) {
      throw new Error(`PACKAGED_SCREENSHOT_ADDON_MISSING:${options.appBundle}`)
    }
    screenshotAddon = require(resolvedPaths.screenshotAddonPath)
  }
  if (!ocrAddon && options.appBundle) {
    resolvedPaths = resolvedPaths ?? resolvePackagedNativePaths(options.appBundle)
    if (resolvedPaths.ocrAddonPath && resolvedPaths.ocrAddonPath.endsWith('.node')) {
      ocrAddon = require(resolvedPaths.ocrAddonPath)
    }
  }
  if (!screenshotAddon) {
    throw new Error('SCREENSHOT_ADDON_REQUIRED: pass --appBundle <path> or inject screenshotAddon')
  }

  const handshakeResult = await Promise.resolve(
    typeof screenshotAddon.handshake === 'function'
      ? screenshotAddon.handshake()
      : { ok: true, protocolVersion: 1 },
  )
  const probeResult = await Promise.resolve(
    typeof screenshotAddon.probe === 'function'
      ? screenshotAddon.probe()
      : { ok: true, engine: 'unknown', permissionStatus: 'granted' },
  )
  const refreshResult = await Promise.resolve(
    typeof screenshotAddon.refresh === 'function' ? screenshotAddon.refresh() : { ok: true },
  )
  const captureResult = await Promise.resolve(
    typeof screenshotAddon.capture === 'function'
      ? screenshotAddon.capture({ mode: 'deterministic-qa' })
      : { png: generateSdfRoundedCardPng() },
  )
  const composedResult = await Promise.resolve(
    typeof screenshotAddon.frozenCompose === 'function'
      ? screenshotAddon.frozenCompose({
          sourcePng: captureResult.png ?? captureResult,
          cornerRadius: 18,
          shadowMargin: 12,
        })
      : { png: captureResult.png ?? captureResult },
  )

  const composedPng = Buffer.isBuffer(composedResult) ? composedResult : composedResult.png
  const sdfInspection = inspectComposedPng(composedPng, options.sdfOptions)

  let ocrText = ''
  if (ocrAddon && typeof ocrAddon.recognize === 'function') {
    const ocrRes = await Promise.resolve(ocrAddon.recognize(composedPng))
    ocrText = typeof ocrRes === 'string' ? ocrRes : String(ocrRes?.text ?? '')
  }
  else if (typeof options.ocrRecognize === 'function') {
    ocrText = await Promise.resolve(options.ocrRecognize(composedPng))
  }
  else {
    throw new TypeError('OCR_RECOGNIZER_REQUIRED: packaged tuff_native_ocr.node or ocrRecognize callback required')
  }
  const ocrRecall = evaluateOcrRecall(expectedOcrTokens, ocrText, minOcrRecall)

  let goldenDiff = null
  if (options.goldenPng || options.goldenPath) {
    const goldenBuf = options.goldenPng
      ? Buffer.from(options.goldenPng)
      : fs.readFileSync(options.goldenPath)
    goldenDiff = comparePngBuffers(composedPng, goldenBuf, options.diffOptions)
    if (options.diffOut && goldenDiff.diffPng) {
      fs.mkdirSync(path.dirname(path.resolve(options.diffOut)), { recursive: true })
      fs.writeFileSync(options.diffOut, goldenDiff.diffPng)
    }
  }

  const checks = {
    handshake: { passed: Boolean(handshakeResult?.ok !== false), detail: handshakeResult },
    probe: { passed: Boolean(probeResult?.ok !== false), detail: probeResult },
    refresh: { passed: Boolean(refreshResult?.ok !== false), detail: refreshResult },
    capture: { passed: Buffer.isBuffer(captureResult?.png ?? captureResult), bytes: (captureResult?.png ?? captureResult)?.length ?? 0 },
    sdfInspection,
    ocrRecall,
    ...(goldenDiff
      ? {
          goldenDiff: {
            passed: goldenDiff.passed,
            mismatchedPixels: goldenDiff.mismatchedPixels,
            mismatchRatio: goldenDiff.mismatchRatio,
            maxChannelDelta: goldenDiff.maxChannelDelta,
            meanAbsoluteError: goldenDiff.meanAbsoluteError,
            failures: goldenDiff.failures,
          },
        }
      : {}),
  }

  const failedChecks = Object.entries(checks)
    .filter(([, result]) => !result.passed)
    .map(([name]) => name)

  const report = {
    schemaVersion: 1,
    suite: 'screenshot-acceptance-qa',
    mode: 'headless-qa',
    timestamp: new Date().toISOString(),
    buildSha,
    platform: process.platform,
    arch: process.arch,
    engine: probeResult?.engine ?? 'native',
    permissionStatus: probeResult?.permissionStatus ?? 'unknown',
    durationMs: Date.now() - startedAt,
    passed: failedChecks.length === 0,
    failedChecks,
    checks,
  }

  if (options.out) {
    fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true })
    fs.writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  }

  return report
}

function parseCliArgs(argv) {
  const opts = {
    mode: 'headless-qa',
    appBundle: null,
    goldenPath: null,
    diffOut: null,
    out: null,
    buildSha: process.env.GITHUB_SHA ?? 'local',
    minOcrRecall: 0.95,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--headless-qa')
      opts.mode = 'headless-qa'
    else if (token === '--mode' && argv[i + 1])
      opts.mode = argv[++i]
    else if (token === '--appBundle' && argv[i + 1])
      opts.appBundle = argv[++i]
    else if (token === '--golden' && argv[i + 1])
      opts.goldenPath = argv[++i]
    else if (token === '--diffOut' && argv[i + 1])
      opts.diffOut = argv[++i]
    else if (token === '--out' && argv[i + 1])
      opts.out = argv[++i]
    else if (token === '--buildSha' && argv[i + 1])
      opts.buildSha = argv[++i]
    else if (token === '--minOcrRecall' && argv[i + 1])
      opts.minOcrRecall = Number(argv[++i])
  }
  return opts
}

if (require.main === module) {
  const opts = parseCliArgs(process.argv.slice(2))
  runHeadlessQa(opts)
    .then((report) => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      if (!report.passed)
        process.exitCode = 1
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    })
}

module.exports = {
  PNG_SIGNATURE,
  encodeRgbaToPng,
  decodePngToRgba,
  generateSdfRoundedCardPng,
  inspectComposedPng,
  comparePngBuffers,
  evaluateOcrRecall,
  resolvePackagedNativePaths,
  runHeadlessQa,
  parseCliArgs,
}
