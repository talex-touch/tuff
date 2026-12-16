import { getEventListeners } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { PdfFileParser } from '../parsers/pdf-parser'

/** Builds a minimal valid single-page compressed PDF 1.4 fixture. */
function buildMinimalPdf(text: string): Buffer {
  const stream = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`))
  const objects: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [4 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    ),
    Buffer.concat([
      Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`),
      stream,
      Buffer.from('\nendstream'),
    ]),
  ]
  const parts = [Buffer.from('%PDF-1.4\n%\xff\xff\xff\xff\n', 'latin1')]
  const offsets = [0]
  let length = parts[0]!.length
  objects.forEach((object, index) => {
    offsets.push(length)
    const bytes = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')])
    parts.push(bytes)
    length += bytes.length
  })
  const rows = offsets
    .slice(1)
    .map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('')
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`,
    ),
  )
  return Buffer.concat(parts)
}

describe('PdfFileParser worker pool AbortSignal lifecycle', () => {
  let directory: string | undefined

  afterEach(async () => {
    if (directory) {
      await rm(directory, { recursive: true, force: true })
      directory = undefined
    }
  })

  it('detaches queued and active abort listeners across >12 parses sharing one AbortController', async () => {
    directory = await mkdtemp(join(tmpdir(), 'tuff-pdf-pool-signal-'))
    const bytes = buildMinimalPdf('Shared signal pool reuse test.')
    const filePath = join(directory, 'shared.pdf')
    await writeFile(filePath, bytes)

    const parser = new PdfFileParser()
    const controller = new AbortController()
    const warnings: Error[] = []
    const onWarning = (warning: Error): void => {
      warnings.push(warning)
    }
    process.on('warning', onWarning)
    try {
      // Queue 6 concurrent jobs over the 2-worker pool so jobs actually enter the pool queue and
      // get dequeued, then run 8 sequential parses against the exact same AbortSignal (14 total).
      const concurrent = await Promise.all(
        Array.from({ length: 6 }, () =>
          parser.parse({
            filePath,
            extension: '.pdf',
            size: bytes.length,
            signal: controller.signal,
          }),
        ),
      )
      for (const result of concurrent) {
        expect(result.status).toBe('success')
        expect(result.content).toContain('Shared signal pool reuse test.')
      }

      for (let i = 0; i < 8; i++) {
        const result = await parser.parse({
          filePath,
          extension: '.pdf',
          size: bytes.length,
          signal: controller.signal,
        })
        expect(result.status).toBe('success')
      }

      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
      expect(warnings.filter(w => w.name === 'MaxListenersExceededWarning')).toHaveLength(0)
    } finally {
      process.off('warning', onWarning)
    }
  })
})
