import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  columnIndexToLetter,
  decodeBase64ToBytes,
  isLegacyOfficeExtension,
  isOfficeExtension,
  isOoxmlExtension,
  OFFICE_MAX_SHEETS,
  parseOfficeDocument,
  resolveMediaKind,
  resolveMediaMimeType
} from './office-document-parser'

interface SyntheticZipFile {
  name: string
  content: string | Uint8Array
  compress?: boolean
  flags?: number
  spoofUncompressedSize?: number
}

function buildSyntheticZip(files: SyntheticZipFile[]): Uint8Array {
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const file of files) {
    const nameBytes = encoder.encode(file.name)
    const rawData = typeof file.content === 'string' ? encoder.encode(file.content) : file.content
    const useDeflate = file.compress !== false
    const compressedData = useDeflate ? new Uint8Array(deflateRawSync(rawData)) : rawData
    const method = useDeflate ? 8 : 0
    const flags = file.flags ?? 0
    const declaredUncompressed = file.spoofUncompressedSize ?? rawData.byteLength

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.byteLength)
    const lfhView = new DataView(lfh.buffer)
    lfhView.setUint32(0, 0x04034b50, true)
    lfhView.setUint16(4, 20, true)
    lfhView.setUint16(6, flags, true)
    lfhView.setUint16(8, method, true)
    lfhView.setUint32(18, compressedData.byteLength, true)
    lfhView.setUint32(22, declaredUncompressed, true)
    lfhView.setUint16(26, nameBytes.byteLength, true)
    lfhView.setUint16(28, 0, true)
    lfh.set(nameBytes, 30)

    localParts.push(lfh, compressedData)

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.byteLength)
    const cdhView = new DataView(cdh.buffer)
    cdhView.setUint32(0, 0x02014b50, true)
    cdhView.setUint16(4, 20, true)
    cdhView.setUint16(6, 20, true)
    cdhView.setUint16(8, flags, true)
    cdhView.setUint16(10, method, true)
    cdhView.setUint32(20, compressedData.byteLength, true)
    cdhView.setUint32(24, declaredUncompressed, true)
    cdhView.setUint16(28, nameBytes.byteLength, true)
    cdhView.setUint32(42, offset, true)
    cdh.set(nameBytes, 46)

    centralParts.push(cdh)
    offset += lfh.byteLength + compressedData.byteLength
  }

  const centralDirOffset = offset
  const centralDirSize = centralParts.reduce((acc, part) => acc + part.byteLength, 0)

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22)
  const eocdView = new DataView(eocd.buffer)
  eocdView.setUint32(0, 0x06054b50, true)
  eocdView.setUint16(8, files.length, true)
  eocdView.setUint16(10, files.length, true)
  eocdView.setUint32(12, centralDirSize, true)
  eocdView.setUint32(16, centralDirOffset, true)

  const totalLen = centralDirOffset + centralDirSize + eocd.byteLength
  const out = new Uint8Array(totalLen)
  let pos = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos)
    pos += part.byteLength
  }
  return out
}

describe('office-document-parser', () => {
  it('classifies Office, legacy Office, and Audio/Video extensions accurately', () => {
    expect(isOoxmlExtension('docx')).toBe(true)
    expect(isOoxmlExtension('.XLSX')).toBe(true)
    expect(isOoxmlExtension('pptx')).toBe(true)
    expect(isOoxmlExtension('doc')).toBe(false)

    expect(isLegacyOfficeExtension('doc')).toBe(true)
    expect(isLegacyOfficeExtension('xls')).toBe(true)
    expect(isLegacyOfficeExtension('ppt')).toBe(true)
    expect(isLegacyOfficeExtension('docx')).toBe(false)

    expect(isOfficeExtension('docx')).toBe(true)
    expect(isOfficeExtension('ppt')).toBe(true)
    expect(isOfficeExtension('pdf')).toBe(false)

    expect(resolveMediaKind('mp3')).toBe('audio')
    expect(resolveMediaKind('wav')).toBe('audio')
    expect(resolveMediaKind('ogg')).toBe('audio')
    expect(resolveMediaKind('m4a')).toBe('audio')
    expect(resolveMediaKind('flac')).toBe('audio')
    expect(resolveMediaKind('aac')).toBe('audio')
    expect(resolveMediaKind('webm', 'audio/webm')).toBe('audio')
    expect(resolveMediaKind('webm', 'video/webm')).toBe('video')
    expect(resolveMediaKind('webm')).toBe('video')
    expect(resolveMediaKind('mp4')).toBe('video')
    expect(resolveMediaKind('mov')).toBe('video')
    expect(resolveMediaKind('mkv')).toBe('video')
    expect(resolveMediaKind('m4v')).toBe('video')
    expect(resolveMediaKind('png')).toBeNull()

    expect(resolveMediaMimeType('mp3')).toBe('audio/mpeg')
    expect(resolveMediaMimeType('mkv')).toBe('video/x-matroska')
    expect(resolveMediaMimeType('webm', 'audio/webm')).toBe('audio/webm')

    expect(columnIndexToLetter(0)).toBe('A')
    expect(columnIndexToLetter(25)).toBe('Z')
    expect(columnIndexToLetter(26)).toBe('AA')
    expect(columnIndexToLetter(51)).toBe('AZ')

    expect(Array.from(decodeBase64ToBytes(Buffer.from('Tuff').toString('base64')))).toEqual([
      84, 117, 102, 102
    ])
  })

  it('parses a real DEFLATE-compressed DOCX archive with headings, lists, tables, and ignores tracked deletions', async () => {
    const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p>
            <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
            <w:r><w:t>Architecture Plan</w:t></w:r>
          </w:p>
          <w:p>
            <w:r><w:t xml:space="preserve">Hello </w:t></w:r>
            <w:del><w:r><w:delText>DELETED</w:delText></w:r></w:del>
            <w:r><w:t>Tuff 团队</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
            <w:r><w:t>Bullet item alpha</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr></w:pPr>
            <w:r><w:t>Ordered item beta</w:t></w:r>
          </w:p>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Target</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Latency</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>&lt; 50ms</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:body>
      </w:document>`

    const numberingXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:abstractNum w:abstractNumId="10">
          <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>
        </w:abstractNum>
        <w:abstractNum w:abstractNumId="20">
          <w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/></w:lvl>
        </w:abstractNum>
        <w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num>
        <w:num w:numId="2"><w:abstractNumId w:val="20"/></w:num>
      </w:numbering>`

    const docxBytes = buildSyntheticZip([
      { name: 'word/document.xml', content: documentXml },
      { name: 'word/numbering.xml', content: numberingXml }
    ])

    const result = await parseOfficeDocument(docxBytes, 'docx')
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected ok docx parse result')
    expect(result.document.format).toBe('docx')
    if (result.document.format !== 'docx') throw new Error('Expected docx document')

    expect(result.document.blocks).toEqual([
      { type: 'heading', level: 1, text: 'Architecture Plan' },
      { type: 'paragraph', text: 'Hello Tuff 团队' },
      { type: 'list-item', text: 'Bullet item alpha', ordered: false, level: 0 },
      { type: 'list-item', text: 'Ordered item beta', ordered: true, level: 1 },
      {
        type: 'table',
        rows: [
          ['Metric', 'Target'],
          ['Latency', '< 50ms']
        ],
        truncatedRows: false,
        truncatedCols: false
      }
    ])
    expect(result.document.stats.headings).toBe(1)
    expect(result.document.stats.paragraphs).toBe(1)
    expect(result.document.stats.listItems).toBe(2)
    expect(result.document.stats.tables).toBe(1)
    expect(result.document.stats.words).toBeGreaterThanOrEqual(12)
  })

  it('parses a multi-sheet XLSX archive with shared strings, inline strings, booleans, formulas, and strict bounds', async () => {
    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets>
          <sheet name="Overview" sheetId="1" r:id="rId1"/>
          <sheet name="Bounded" sheetId="2" r:id="rId2"/>
        </sheets>
      </workbook>`

    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
      </Relationships>`

    const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
      <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <si><t>Product</t></si>
        <si><r><t>Tuff </t></r><r><t>Pro</t></r><rPh sb="0" eb="1"><t>ignored-ruby</t></rPh></si>
      </sst>`

    const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="B1" t="inlineStr"><is><t>Active</t></is></c>
            <c r="C1"><f>SUM(1,2)</f><v>3</v></c>
          </row>
          <row r="2">
            <c r="A2" t="s"><v>1</v></c>
            <c r="B2" t="b"><v>1</v></c>
            <c r="C2"><f>A1*2</f></c>
          </row>
        </sheetData>
      </worksheet>`

    // Adversarial giant cell reference XFD1048576 must NOT OOM; must cleanly set truncation flags
    const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>R1C1</t></is></c></row>
          <row r="2"><c r="A2" t="inlineStr"><is><t>R2C1</t></is></c><c r="D2" t="inlineStr"><is><t>R2C4</t></is></c></row>
          <row r="1048576"><c r="XFD1048576" t="inlineStr"><is><t>FarCell</t></is></c></row>
        </sheetData>
      </worksheet>`

    const xlsxBytes = buildSyntheticZip([
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: relsXml },
      { name: 'xl/sharedStrings.xml', content: sharedStringsXml },
      { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml },
      { name: 'xl/worksheets/sheet2.xml', content: sheet2Xml }
    ])

    const result = await parseOfficeDocument(xlsxBytes, 'xlsx', {
      maxSheetRows: 2,
      maxSheetCols: 3
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected ok xlsx parse result')
    expect(result.document.format).toBe('xlsx')
    if (result.document.format !== 'xlsx') throw new Error('Expected xlsx document')

    expect(result.document.sheets).toHaveLength(2)
    expect(result.document.sheets[0]!.name).toBe('Overview')
    expect(result.document.sheets[0]!.rows).toEqual([
      ['Product', 'Active', '3'],
      ['Tuff Pro', 'TRUE', '=A1*2']
    ])

    const bounded = result.document.sheets[1]!
    expect(bounded.name).toBe('Bounded')
    expect(bounded.renderedRows).toBe(2)
    expect(bounded.renderedCols).toBe(1)
    expect(bounded.truncatedRows).toBe(true)
    expect(bounded.truncatedCols).toBe(true)
    expect(bounded.totalRows).toBe(1048576)
    expect(bounded.rows).toEqual([['R1C1'], ['R2C1']])
  })

  it('parses a PPTX deck sorting slides numerically when presentation.xml is absent and extracts speaker notes', async () => {
    const slide1Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
             xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp>
            <p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>Q4 Launch Deck</a:t></a:r></a:p></p:txBody>
          </p:sp>
          <p:sp>
            <p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>Zero bloat inline preview</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:spTree></p:cSld>
      </p:sld>`

    const slide2Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
             xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp>
            <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>Slide Two</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:spTree></p:cSld>
      </p:sld>`

    const slide10Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
             xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp>
            <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>Slide Ten</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:spTree></p:cSld>
      </p:sld>`

    const slide1Rels = `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
      </Relationships>`

    const notes1Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
               xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp>
            <p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>Mention strict zip-bomb caps.</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:spTree></p:cSld>
      </p:notes>`

    const pptxBytes = buildSyntheticZip([
      { name: 'ppt/slides/slide10.xml', content: slide10Xml },
      { name: 'ppt/slides/slide2.xml', content: slide2Xml },
      { name: 'ppt/slides/slide1.xml', content: slide1Xml },
      { name: 'ppt/slides/_rels/slide1.xml.rels', content: slide1Rels },
      { name: 'ppt/notesSlides/notesSlide1.xml', content: notes1Xml }
    ])

    const result = await parseOfficeDocument(pptxBytes, 'pptx')
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected ok pptx parse result')
    expect(result.document.format).toBe('pptx')
    if (result.document.format !== 'pptx') throw new Error('Expected pptx document')

    expect(result.document.slides.map((s) => s.title)).toEqual([
      'Q4 Launch Deck',
      'Slide Two',
      'Slide Ten'
    ])
    expect(result.document.slides[0]!.blocks).toEqual(['Zero bloat inline preview'])
    expect(result.document.slides[0]!.notes).toBe('Mention strict zip-bomb caps.')
  })

  it('defends against archive size caps, spoofed-header zip bombs, entry floods, XXE, and HTML/XSS payloads', async () => {
    // 1. Archive size cap
    const tinyDoc = buildSyntheticZip([
      {
        name: 'word/document.xml',
        content: '<w:document><w:body><w:p><w:r><w:t>hi</w:t></w:r></w:p></w:body></w:document>'
      }
    ])
    const oversized = await parseOfficeDocument(tinyDoc, 'docx', { maxArchiveBytes: 16 })
    expect(oversized).toMatchObject({ ok: false, code: 'archive-too-large' })

    // 2. Real DEFLATE zip bomb with SPOOFED uncompressedSize header (header lies: 100 bytes; actual: 256 KB)
    const bombXml = `<w:document><w:body><w:p><w:r><w:t>${'A'.repeat(256 * 1024)}</w:t></w:r></w:p></w:body></w:document>`
    const bombZip = buildSyntheticZip([
      {
        name: 'word/document.xml',
        content: bombXml,
        compress: true,
        spoofUncompressedSize: 100
      }
    ])
    expect(bombZip.byteLength).toBeLessThan(2048)
    const bombRes = await parseOfficeDocument(bombZip, 'docx', {
      maxEntryUncompressedBytes: 32 * 1024
    })
    expect(bombRes).toMatchObject({ ok: false, code: 'zip-bomb' })

    // 3. Honest-header oversized entry rejection
    const headerBombRes = await parseOfficeDocument(
      buildSyntheticZip([
        {
          name: 'word/document.xml',
          content: '<w:document/>',
          spoofUncompressedSize: 20 * 1024 * 1024
        }
      ]),
      'docx'
    )
    expect(headerBombRes).toMatchObject({ ok: false, code: 'zip-bomb' })

    // 4. Entry count flood
    const floodZip = buildSyntheticZip([
      { name: 'word/document.xml', content: '<w:document/>' },
      { name: 'word/a.xml', content: '<x/>' },
      { name: 'word/b.xml', content: '<x/>' }
    ])
    const floodRes = await parseOfficeDocument(floodZip, 'docx', { maxEntries: 2 })
    expect(floodRes).toMatchObject({ ok: false, code: 'zip-bomb' })

    // 5. Encrypted ZIP entry flag & OLE2 encrypted container
    const encryptedZip = buildSyntheticZip([
      { name: 'word/document.xml', content: '<w:document/>', flags: 0x0001 }
    ])
    expect(await parseOfficeDocument(encryptedZip, 'docx')).toMatchObject({
      ok: false,
      code: 'encrypted'
    })

    const ole2Header = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00])
    expect(await parseOfficeDocument(ole2Header, 'docx')).toMatchObject({
      ok: false,
      code: 'encrypted'
    })

    // 6. Legacy binary formats & malformed archives
    expect(await parseOfficeDocument(ole2Header, 'doc')).toMatchObject({
      ok: false,
      code: 'legacy-format'
    })
    expect(await parseOfficeDocument(new Uint8Array([1, 2, 3, 4]), 'xlsx')).toMatchObject({
      ok: false,
      code: 'malformed'
    })
    expect(await parseOfficeDocument(new Uint8Array(0), 'pptx')).toMatchObject({
      ok: false,
      code: 'empty'
    })

    // 7. Zero XXE / Billion Laughs & single-pass HTML-like payload preservation (no double-unescape)
    const xxeAndXssDocx = buildSyntheticZip([
      {
        name: 'word/document.xml',
        content: `<?xml version="1.0"?>
          <!DOCTYPE foo [
            <!ENTITY xxe SYSTEM "file:///etc/passwd">
            <!ENTITY lol "EXPANDED_BOMB">
          ]>
          <w:document><w:body>
            <w:p><w:r><w:t>&xxe; &lol; &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp;lt;img src=x onerror=alert(1)&amp;gt;</w:t></w:r></w:p>
          </w:body></w:document>`
      }
    ])
    const xssRes = await parseOfficeDocument(xxeAndXssDocx, 'docx')
    expect(xssRes.ok).toBe(true)
    if (!xssRes.ok) throw new Error('Expected ok docx parse result')
    expect(xssRes.document.format).toBe('docx')
    if (xssRes.document.format !== 'docx') throw new Error('Expected docx document')
    const text =
      xssRes.document.blocks[0]?.type === 'paragraph' ? xssRes.document.blocks[0].text : ''
    expect(text).not.toContain('EXPANDED_BOMB')
    expect(text).toContain('&xxe;')
    expect(text).toContain('<script>alert("xss")</script>')
    expect(text).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('bounds XLSX sheet count against crafted workbooks referencing one tiny sheet repeatedly', async () => {
    const sheetEntries = Array.from(
      { length: 150 },
      (_, idx) => `<sheet name="Dup${idx + 1}" sheetId="${idx + 1}" r:id="rId1"/>`
    ).join('')
    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets>${sheetEntries}</sheets>
      </workbook>`
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`
    const tinySheetXml = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ok</t></is></c></row></sheetData></worksheet>`

    const craftedBytes = buildSyntheticZip([
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: relsXml },
      { name: 'xl/worksheets/sheet1.xml', content: tinySheetXml }
    ])

    const defaultCapped = await parseOfficeDocument(craftedBytes, 'xlsx')
    expect(defaultCapped.ok).toBe(true)
    if (!defaultCapped.ok) throw new Error('Expected ok xlsx parse result')
    expect(defaultCapped.document.format).toBe('xlsx')
    if (defaultCapped.document.format !== 'xlsx') throw new Error('Expected xlsx document')
    expect(defaultCapped.document.sheets).toHaveLength(OFFICE_MAX_SHEETS)
    expect(defaultCapped.document.totalSheets).toBe(150)
    expect(defaultCapped.document.truncatedSheets).toBe(true)

    const customCapped = await parseOfficeDocument(craftedBytes, 'xlsx', { maxSheets: 3 })
    expect(customCapped.ok).toBe(true)
    if (!customCapped.ok) throw new Error('Expected ok xlsx parse result')
    expect(customCapped.document.format).toBe('xlsx')
    if (customCapped.document.format !== 'xlsx') throw new Error('Expected xlsx document')
    expect(customCapped.document.sheets).toHaveLength(3)
    expect(customCapped.document.totalSheets).toBe(150)
    expect(customCapped.document.truncatedSheets).toBe(true)
  })

  it('unwraps DOCX w:sdt content controls, preserves PPTX r:id slide order without notes guessing, and bounds XLSX repeated text & axes', async () => {
    // 1. DOCX content controls (w:sdt / w:sdtContent)
    const sdtDocx = buildSyntheticZip([
      {
        name: 'word/document.xml',
        content: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
          <w:sdt><w:sdtContent><w:p><w:r><w:t>Inside SDT</w:t></w:r></w:p></w:sdtContent></w:sdt>
          <w:p><w:r><w:t>Outside SDT</w:t></w:r></w:p>
        </w:body></w:document>`
      }
    ])
    const sdtRes = await parseOfficeDocument(sdtDocx, 'docx')
    expect(sdtRes.ok).toBe(true)
    if (!sdtRes.ok || sdtRes.document.format !== 'docx') throw new Error('Expected docx')
    expect(sdtRes.document.blocks).toEqual([
      { type: 'paragraph', text: 'Inside SDT' },
      { type: 'paragraph', text: 'Outside SDT' }
    ])

    // 2. PPTX r:id slide ordering (slide2 before slide1) & no filename-based notes attachment
    const pptxBytes = buildSyntheticZip([
      {
        name: 'ppt/presentation.xml',
        content: `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <p:sldIdLst>
            <p:sldId id="256" r:id="rId2"/>
            <p:sldId id="257" r:id="rId1"/>
          </p:sldIdLst>
        </p:presentation>`
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
          <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
        </Relationships>`
      },
      {
        name: 'ppt/slides/slide1.xml',
        content: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Second In Deck</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
      },
      {
        name: 'ppt/slides/slide2.xml',
        content: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>First In Deck</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
      },
      {
        name: 'ppt/slides/_rels/slide2.xml.rels',
        content: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
        </Relationships>`
      },
      {
        name: 'ppt/notesSlides/notesSlide1.xml',
        content: `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Belongs to slide2 only</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`
      }
    ])
    const pptxRes = await parseOfficeDocument(pptxBytes, 'pptx')
    expect(pptxRes.ok).toBe(true)
    if (!pptxRes.ok || pptxRes.document.format !== 'pptx') throw new Error('Expected pptx')
    expect(pptxRes.document.slides.map((s) => s.title)).toEqual(['First In Deck', 'Second In Deck'])
    expect(pptxRes.document.slides[0]!.notes).toBe('Belongs to slide2 only')
    expect(pptxRes.document.slides[1]!.notes).toBe('')

    // 3. XLSX inlineStr skips rPh, records row+col truncation independently, and caps materialized text
    const xlsxBytes = buildSyntheticZip([
      {
        name: 'xl/sharedStrings.xml',
        content: `<sst><si><t>${'X'.repeat(40)}</t></si></sst>`
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content: `<worksheet><sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>Base</t><rPh sb="0" eb="1"><t>Phonetic</t></rPh></is></c>
            <c r="B1" t="s"><v>0</v></c>
            <c r="C1" t="s"><v>0</v></c>
          </row>
          <row r="5">
            <c r="E5" t="inlineStr"><is><t>BothAxesOut</t></is></c>
          </row>
        </sheetData></worksheet>`
      }
    ])
    const xlsxRes = await parseOfficeDocument(xlsxBytes, 'xlsx', {
      maxSheetRows: 3,
      maxSheetCols: 3,
      maxSheetTextChars: 50
    })
    expect(xlsxRes.ok).toBe(true)
    if (!xlsxRes.ok || xlsxRes.document.format !== 'xlsx') throw new Error('Expected xlsx')
    const sheet = xlsxRes.document.sheets[0]!
    expect(sheet.rows[0]![0]).toBe('Base')
    expect(sheet.truncatedRows).toBe(true)
    expect(sheet.truncatedCols).toBe(true)
    expect(sheet.truncatedText).toBe(true)
  })
})
