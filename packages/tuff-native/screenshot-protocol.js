'use strict'

const { Buffer } = require('node:buffer')
const process = require('node:process')
const { loadNativeBinding } = require('./native-loader')
const { EXPECTED_EXPORTS, NapiCarrier, NativeCarrierError } = require('./protocol')

const DISABLE_FLAG = 'TUFF_DISABLE_NATIVE_SCREENSHOT'
const SCREENSHOT_CAPABILITY_ID = 'screenshot.capture'
const SCREENSHOT_PROTOCOL_EXPORTS = EXPECTED_EXPORTS

function assembleScreenshotAttachmentBytes(parts, result) {
  if (!Array.isArray(parts) || parts.length === 0) {
    return Buffer.alloc(0)
  }
  const attachments = Array.isArray(result?.attachments) ? result.attachments : []
  const descriptors = Array.isArray(result?.control?.attachments) ? result.control.attachments : null
  const byId = new Map()
  if (descriptors) {
    for (let i = 0; i < descriptors.length; i += 1) {
      const desc = descriptors[i]
      if (!desc || typeof desc.id !== 'string') {
        continue
      }
      const rawIndex = typeof desc.index === 'number' ? desc.index : i
      const raw = attachments[rawIndex]
      if (Buffer.isBuffer(raw)) {
        byId.set(desc.id, raw)
      }
      else if (raw instanceof Uint8Array) {
        byId.set(desc.id, Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength))
      }
    }
  }
  for (const attachment of attachments) {
    if (attachment && typeof attachment.id === 'string' && Buffer.isBuffer(attachment.data)) {
      byId.set(attachment.id, attachment.data)
    }
    else if (attachment && typeof attachment.id === 'string' && attachment.data instanceof Uint8Array) {
      byId.set(attachment.id, Buffer.from(attachment.data.buffer, attachment.data.byteOffset, attachment.data.byteLength))
    }
  }

  let expectedOffset = 0
  const chunks = []
  for (const part of parts) {
    if (!part || typeof part.attachmentId !== 'string') {
      throw new Error('Invalid screenshot attachment part descriptor')
    }
    const offset = Number(part.offset)
    const byteLength = Number(part.byteLength)
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(byteLength) || offset !== expectedOffset || byteLength <= 0) {
      throw new Error(`Invalid screenshot attachment part offset/length for "${part.attachmentId}"`)
    }
    const buf = byId.get(part.attachmentId)
    if (!buf || buf.length !== byteLength) {
      throw new Error(`Missing or truncated screenshot attachment "${part.attachmentId}"`)
    }
    chunks.push(buf)
    expectedOffset += byteLength
  }

  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, expectedOffset)
}

function createScreenshotCarrier(options = {}) {
  return new NapiCarrier({
    id: options.id ?? 'screenshot',
    binding: options.binding,
    logger: options.logger,
    clientName: options.clientName ?? 'core-app',
    clientVersion: options.clientVersion ?? '0.0.0',
  })
}

function loadScreenshotCarrier(options = {}) {
  if (process.env[DISABLE_FLAG] === '1') {
    return { carrier: null, reason: 'disabled-by-env' }
  }

  const binding = Object.hasOwn(options, 'binding')
    ? options.binding
    : loadNativeBinding({
      baseDir: options.baseDir ?? __dirname,
      moduleName: 'tuff_native_screenshot',
      expectedExports: SCREENSHOT_PROTOCOL_EXPORTS,
    }).nativeBinding
  if (!binding) {
    return { carrier: null, reason: 'binding-unavailable' }
  }

  try {
    return {
      carrier: createScreenshotCarrier({
        ...options,
        binding,
      }),
      reason: null,
    }
  }
  catch (error) {
    if (error instanceof NativeCarrierError && error.code === 'CARRIER_EXPORT_MISMATCH') {
      return { carrier: null, reason: 'export-mismatch' }
    }
    return { carrier: null, reason: 'binding-unavailable' }
  }
}

module.exports = {
  SCREENSHOT_CAPABILITY_ID,
  SCREENSHOT_PROTOCOL_EXPORTS,
  assembleScreenshotAttachmentBytes,
  createScreenshotCarrier,
  loadScreenshotCarrier,
}
