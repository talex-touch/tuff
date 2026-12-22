import { Buffer } from 'node:buffer'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_IMAGE_BYTES,
  ATTACHMENT_PASTED_TEXT_FOLD_CHARS,
  AttachmentStagingService,
  buildModelAttachmentPayload,
  createDiskAttachmentBlobStorage,
  createMemoryAttachmentBlobStorage,
  shouldFoldPastedText
} from './attachment-staging-service'

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01
])

const SAMPLE_PDF = Buffer.from(
  [
    '%PDF-1.7',
    '1 0 obj << /Title (Q4 Financial Report) /Author (Finance Team) >> endobj',
    '2 0 obj << /Type /Page >> endobj',
    '3 0 obj << /Type /Page >> endobj',
    '4 0 obj stream',
    'BT (Revenue grew 42% YoY) Tj [(Gross Margin: ) (68%)] TJ ET',
    'endstream endobj',
    '%%EOF'
  ].join('\n'),
  'latin1'
)

describe('attachment-staging-service', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('enforces exact T3 bounds for image/file MIME types, sizes, and max 8 attachments', async () => {
    const svc = new AttachmentStagingService({
      storage: createMemoryAttachmentBlobStorage()
    })

    // Reject unsupported image MIME (SVG)
    expect(
      svc.prepareUpload({
        upload: { type: 'image', name: 'icon.svg', mimeType: 'image/svg+xml', sizeBytes: 100 }
      }).errorCode
    ).toBe('ATTACHMENT_UNSUPPORTED_IMAGE_MIME')

    // Reject image > 10 MiB
    expect(
      svc.prepareUpload({
        upload: {
          type: 'image',
          name: 'big.png',
          mimeType: 'image/png',
          sizeBytes: ATTACHMENT_MAX_IMAGE_BYTES + 1
        }
      }).errorCode
    ).toBe('ATTACHMENT_SIZE_OUT_OF_RANGE')

    // Reject file > 50 MiB
    expect(
      svc.prepareUpload({
        upload: {
          type: 'file',
          name: 'dump.bin',
          mimeType: 'application/octet-stream',
          sizeBytes: ATTACHMENT_MAX_FILE_BYTES + 1
        }
      }).errorCode
    ).toBe('ATTACHMENT_SIZE_OUT_OF_RANGE')

    // Reject > 8 attachments in sendAttachments
    const nine = Array.from({ length: 9 }, (_, i) => ({
      type: 'file' as const,
      id: `att_${i}`,
      name: `f${i}.txt`,
      mimeType: 'text/plain',
      sizeBytes: 10
    }))
    const tooMany = await svc.sendAttachments({ attachments: nine })
    expect(tooMany.ok).toBe(false)
    expect(tooMany.errorCode).toBe('ATTACHMENT_TOO_MANY')

    svc.dispose()
  })

  it('completes two-phase disk upload with exact-byte verification, non-image model projection, and rejects discarding sent attachments', async () => {
    const storageDir = await mkdtemp(join(tmpdir(), 'tuff-att-disk-'))
    tempDirs.push(storageDir)
    const delivered: unknown[] = []

    const svc = new AttachmentStagingService({
      storage: createDiskAttachmentBlobStorage(storageDir),
      onDeliverMessage: (payload) => {
        delivered.push(payload)
      }
    })

    // Zero idle timer initially
    expect(svc.hasActiveGcTimer()).toBe(false)

    // 1. Stage PNG image
    const imgPrep = svc.prepareUpload({
      upload: {
        type: 'image',
        name: 'shot.png',
        mimeType: 'image/png',
        sizeBytes: VALID_PNG.byteLength
      }
    })
    expect(imgPrep.ok).toBe(true)
    expect(svc.hasActiveGcTimer()).toBe(true)

    // Wrong byte size rejected
    const wrongSize = await svc.writeUploadBytes(imgPrep.attachmentId!, Buffer.from([1, 2, 3]), {
      uploadToken: imgPrep.uploadToken
    })
    expect(wrongSize.ok).toBe(false)
    expect(wrongSize.errorCode).toBe('ATTACHMENT_SIZE_MISMATCH')

    // Wrong token rejected
    const wrongToken = await svc.writeUploadBytes(imgPrep.attachmentId!, VALID_PNG, {
      uploadToken: 'bad-token'
    })
    expect(wrongToken.ok).toBe(false)
    expect(wrongToken.errorCode).toBe('ATTACHMENT_TOKEN_INVALID')

    // Spoofed image bytes (same length, non-PNG magic) rejected
    const spoofed = await svc.writeUploadBytes(
      imgPrep.attachmentId!,
      Buffer.alloc(VALID_PNG.byteLength, 0x41),
      { uploadToken: imgPrep.uploadToken }
    )
    expect(spoofed.ok).toBe(false)
    expect(spoofed.errorCode).toBe('ATTACHMENT_MIME_MISMATCH')

    // Valid PNG write succeeds
    const imgWrite = await svc.writeUploadBytes(imgPrep.attachmentId!, VALID_PNG, {
      uploadToken: imgPrep.uploadToken
    })
    expect(imgWrite.ok).toBe(true)

    // 2. Stage CSV file + PDF file + binary file
    const csvBytes = Buffer.from('region,sales\nNA,1200\nEU,980\n', 'utf8')
    const csvPrep = svc.prepareUpload({
      upload: {
        type: 'file',
        name: 'sales.csv',
        mimeType: 'text/csv',
        sizeBytes: csvBytes.byteLength
      }
    })
    await svc.writeUploadBytes(csvPrep.attachmentId!, csvBytes, {
      uploadToken: csvPrep.uploadToken
    })

    const pdfPrep = svc.prepareUpload({
      upload: {
        type: 'file',
        name: 'report.pdf',
        mimeType: 'application/pdf',
        sizeBytes: SAMPLE_PDF.byteLength
      }
    })
    await svc.writeUploadBytes(pdfPrep.attachmentId!, SAMPLE_PDF, {
      uploadToken: pdfPrep.uploadToken
    })

    // Send all 3 attachments in one message
    const sent = await svc.sendAttachments({
      threadId: 'thread-alpha',
      message: 'Please analyze these files',
      attachments: [
        {
          type: 'image',
          id: imgPrep.attachmentId!,
          name: 'shot.png',
          mimeType: 'image/png',
          sizeBytes: VALID_PNG.byteLength
        },
        {
          type: 'file',
          id: csvPrep.attachmentId!,
          name: 'sales.csv',
          mimeType: 'text/csv',
          sizeBytes: csvBytes.byteLength
        },
        {
          type: 'file',
          id: pdfPrep.attachmentId!,
          name: 'report.pdf',
          mimeType: 'application/pdf',
          sizeBytes: SAMPLE_PDF.byteLength
        }
      ]
    })

    expect(sent.ok).toBe(true)
    expect(sent.attachmentIds).toHaveLength(3)
    expect(delivered).toHaveLength(1)
    // All pending attachments became sent -> zero idle GC timer!
    expect(svc.hasActiveGcTimer()).toBe(false)

    // Verify NONE of the non-image attachments were dropped!
    expect(sent.modelPayloads).toHaveLength(3)
    const imgPayload = sent.modelPayloads![0]!
    const csvPayload = sent.modelPayloads![1]!
    const pdfPayload = sent.modelPayloads![2]!

    expect(imgPayload.kind).toBe('image')
    if (imgPayload.kind === 'image') {
      expect(imgPayload.dataUrl).toBe(`data:image/png;base64,${VALID_PNG.toString('base64')}`)
    }
    expect(csvPayload.kind).toBe('text')
    if (csvPayload.kind === 'text') {
      expect(csvPayload.textContent).toContain('NA,1200')
      expect(csvPayload.lineCount).toBe(4)
    }
    expect(pdfPayload.kind).toBe('pdf')
    if (pdfPayload.kind === 'pdf') {
      expect(pdfPayload.pdfVersion).toBe('1.7')
      expect(pdfPayload.estimatedPageCount).toBe(2)
      expect(pdfPayload.title).toBe('Q4 Financial Report')
      expect(pdfPayload.author).toBe('Finance Team')
      expect(pdfPayload.textPreview).toContain('Revenue grew 42% YoY')
      expect(pdfPayload.textPreview).toContain('Gross Margin: 68%')
    }

    // Discarding an already-sent attachment MUST fail
    const discardSent = await svc.discardUpload(csvPrep.attachmentId!)
    expect(discardSent.ok).toBe(false)
    expect(discardSent.errorCode).toBe('ATTACHMENT_ALREADY_SENT')

    // Verify content-addressed blobs exist on disk
    const diskFiles = await readdir(storageDir)
    expect(diskFiles.filter((f) => f.endsWith('.blob'))).toHaveLength(3)

    svc.dispose()
  })

  it('supports discardUpload on pending/uploaded items, pasted-text folding, binary projection, and TTL sweepExpired', async () => {
    let nowMs = 1_000_000
    const storage = createMemoryAttachmentBlobStorage()
    const svc = new AttachmentStagingService({
      storage,
      ttlMs: 5_000,
      now: () => nowMs,
      timers: {
        setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
        clearTimeout: (h) => globalThis.clearTimeout(h)
      }
    })

    // Large pasted text (> 4000 chars) folding
    expect(shouldFoldPastedText('short')).toBe(false)
    const longPaste = 'line\n'.repeat(1000) // 5000 chars > 4000
    expect(longPaste.length).toBeGreaterThan(ATTACHMENT_PASTED_TEXT_FOLD_CHARS)
    expect(shouldFoldPastedText(longPaste)).toBe(true)

    const stagedPaste = await svc.stagePastedText(longPaste, { threadId: 't-paste' })
    expect(stagedPaste.ok).toBe(true)
    expect(stagedPaste.folded).toBe(true)
    expect(stagedPaste.descriptor?.source).toEqual({ _tag: 'pasted-text' })

    const fetched = await svc.getAttachment(stagedPaste.descriptor!.id)
    expect(fetched?.modelPayload?.kind).toBe('text')
    if (fetched?.modelPayload?.kind === 'text') {
      expect(fetched.modelPayload.source).toEqual({ _tag: 'pasted-text' })
    }

    // Discard pending/uploaded paste cleans up and clears timer when empty
    const discarded = await svc.discardUpload(stagedPaste.descriptor!.id)
    expect(discarded.ok).toBe(true)
    expect(discarded.discarded).toBe(true)
    expect(svc.hasActiveGcTimer()).toBe(false)

    // TTL expiration & sweepExpired
    const expPrep = svc.prepareUpload({
      upload: { type: 'file', name: 'temp.txt', mimeType: 'text/plain', sizeBytes: 5 }
    })
    await svc.writeUploadBytes(expPrep.attachmentId!, Buffer.from('hello'))
    nowMs += 10_000
    const swept = await svc.sweepExpired()
    expect(swept.sweptCount).toBe(1)
    expect(swept.freedBytes).toBe(5)
    expect(svc.getPendingCount()).toBe(0)
    expect(svc.hasActiveGcTimer()).toBe(false)

    // Binary file projection never drops bytes
    const binPayload = buildModelAttachmentPayload(
      {
        id: 'att_bin',
        type: 'file',
        name: 'archive.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 8
      },
      Buffer.from([0x00, 0x01, 0x02, 0x03, 0xfe, 0xff, 0x00, 0x09])
    )
    expect(binPayload.kind).toBe('binary')
    if (binPayload.kind === 'binary') {
      expect(binPayload.summary).toContain('archive.bin')
    }

    svc.dispose()
    vi.restoreAllMocks()
  })
})
