/**
 * A small Word (.docx) writer: WordprocessingML with real headings, a title, bullets, a table for items and red DRAFT
 * marks on invoice drafts, packed into a ZIP by Node's own zlib. Text is stored as Unicode, so Czech, German and Russian
 * letters are the right characters in every reader; nothing is fetched and no dependency is added.
 */
import { deflateRawSync } from 'node:zlib'
import { formatDocumentDate, labelsOf, type DocumentLabels } from './i18n.ts'
import { layoutBlocks, type DocumentContent } from './model.ts'

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

// --- ZIP (deflate entries, CRC-32) -------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date): { time: number; day: number } {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)
  const year = Math.max(1980, date.getFullYear())
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time, day }
}

function zip(entries: ReadonlyArray<{ name: string; data: Buffer }>): Buffer {
  const { time, day } = dosDateTime(new Date())
  const local: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const compressed = deflateRawSync(entry.data)
    const checksum = crc32(entry.data)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(0x0800, 6) // UTF-8 names
    header.writeUInt16LE(8, 8) // deflate
    header.writeUInt16LE(time, 10)
    header.writeUInt16LE(day, 12)
    header.writeUInt32LE(checksum, 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(entry.data.length, 22)
    header.writeUInt16LE(name.length, 26)
    header.writeUInt16LE(0, 28)
    local.push(header, name, compressed)

    const directory = Buffer.alloc(46)
    directory.writeUInt32LE(0x02014b50, 0)
    directory.writeUInt16LE(20, 4)
    directory.writeUInt16LE(20, 6)
    directory.writeUInt16LE(0x0800, 8)
    directory.writeUInt16LE(8, 10)
    directory.writeUInt16LE(time, 12)
    directory.writeUInt16LE(day, 14)
    directory.writeUInt32LE(checksum, 16)
    directory.writeUInt32LE(compressed.length, 20)
    directory.writeUInt32LE(entry.data.length, 24)
    directory.writeUInt16LE(name.length, 28)
    directory.writeUInt16LE(0, 30)
    directory.writeUInt16LE(0, 32)
    directory.writeUInt16LE(0, 34)
    directory.writeUInt16LE(0, 36)
    directory.writeUInt32LE(0, 38)
    directory.writeUInt32LE(offset, 42)
    central.push(directory, name)
    offset += header.length + name.length + compressed.length
  }
  const centralBytes = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...local, centralBytes, end])
}

// --- WordprocessingML -------------------------------------------------------------------------

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

interface RunStyle {
  bold?: boolean
  color?: string
  size?: number
}

function run(text: string, style: RunStyle = {}): string {
  if (text === '') return ''
  const props: string[] = []
  if (style.bold === true) props.push('<w:b/><w:bCs/>')
  if (style.color !== undefined) props.push(`<w:color w:val="${style.color}"/>`)
  if (style.size !== undefined) props.push(`<w:sz w:val="${style.size}"/><w:szCs w:val="${style.size}"/>`)
  return `<w:r>${props.length > 0 ? `<w:rPr>${props.join('')}</w:rPr>` : ''}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`
}

/** A run that keeps explicit line breaks (a paragraph's lines stay in one Word paragraph). */
function linesRuns(lines: readonly string[], style: RunStyle = {}): string {
  return lines
    .map((line, index) => `${index === 0 ? '' : '<w:r><w:br/></w:r>'}${run(line, style)}`)
    .join('')
}

interface ParaStyle {
  style?: string
  border?: boolean
  /** Position of a right-aligned tab stop in twips (the right margin for a reference and date on one line). */
  rightTab?: number
  before?: number
  after?: number
  line?: number
  align?: 'right'
  indentLeft?: number
  hanging?: number
}

/** Elements inside w:pPr are written in the order the schema requires. */
function paragraph(runs: string, style: ParaStyle = {}): string {
  const parts: string[] = []
  if (style.style !== undefined) parts.push(`<w:pStyle w:val="${style.style}"/>`)
  if (style.border === true) parts.push('<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="D9D9D9"/></w:pBdr>')
  if (style.rightTab !== undefined) parts.push(`<w:tabs><w:tab w:val="right" w:pos="${style.rightTab}"/></w:tabs>`)
  if (style.before !== undefined || style.after !== undefined || style.line !== undefined) {
    const attributes: string[] = []
    if (style.before !== undefined) attributes.push(`w:before="${style.before}"`)
    if (style.after !== undefined) attributes.push(`w:after="${style.after}"`)
    if (style.line !== undefined) attributes.push(`w:line="${style.line}" w:lineRule="auto"`)
    parts.push(`<w:spacing ${attributes.join(' ')}/>`)
  }
  if (style.indentLeft !== undefined || style.hanging !== undefined) {
    const attributes: string[] = []
    if (style.indentLeft !== undefined) attributes.push(`w:left="${style.indentLeft}"`)
    if (style.hanging !== undefined) attributes.push(`w:hanging="${style.hanging}"`)
    parts.push(`<w:ind ${attributes.join(' ')}/>`)
  }
  if (style.align === 'right') parts.push('<w:jc w:val="right"/>')
  return `<w:p>${parts.length > 0 ? `<w:pPr>${parts.join('')}</w:pPr>` : ''}${runs}</w:p>`
}

const SMALL = 18 // 9 pt in half-points
const MUTED = '6B7280'
const DANGER = 'B42318'
const CONTENT_WIDTH = 9638 // A4 width 11906 twips minus two 1134 twip margins

const COLUMNS: ReadonlyArray<{ key: 'description' | 'quantity' | 'unitPrice' | 'amount'; width: number; right: boolean }> = [
  { key: 'description', width: 5038, right: false },
  { key: 'quantity', width: 1100, right: true },
  { key: 'unitPrice', width: 1750, right: true },
  { key: 'amount', width: 1750, right: true },
]

function cell(text: string, width: number, options: { bold?: boolean; right?: boolean; fill?: string; color?: string; size?: number } = {}): string {
  const props = [`<w:tcW w:w="${width}" w:type="dxa"/>`]
  if (options.fill !== undefined) props.push(`<w:shd w:val="clear" w:color="auto" w:fill="${options.fill}"/>`)
  props.push('<w:tcBorders><w:bottom w:val="single" w:sz="4" w:space="0" w:color="D9D9D9"/></w:tcBorders>')
  props.push('<w:vAlign w:val="bottom"/>')
  const style: RunStyle = {}
  if (options.bold === true) style.bold = true
  if (options.color !== undefined) style.color = options.color
  if (options.size !== undefined) style.size = options.size
  const p = paragraph(run(text, style), {
    after: 60,
    line: 240,
    ...(options.right === true ? { align: 'right' as const } : {}),
  })
  return `<w:tc><w:tcPr>${props.join('')}</w:tcPr>${p}</w:tc>`
}

function itemRow(cells: readonly { text: string; right?: boolean }[], header: boolean): string {
  const xml = cells
    .map((entry, index) =>
      cell(entry.text, COLUMNS[index]?.width ?? 1000, {
        ...(header ? { bold: true, color: MUTED, size: SMALL, fill: 'F3F4F6' } : { size: 20 }),
        ...(entry.right === true ? { right: true } : {}),
      }),
    )
    .join('')
  return `<w:tr>${xml}</w:tr>`
}

function itemsTable(items: DocumentContent['items'], labels: DocumentLabels): string {
  const header = itemRow(COLUMNS.map((column) => ({ text: labels.table[column.key], right: column.right })), true)
  const rows = items.map((item) =>
    itemRow(COLUMNS.map((column) => ({ text: item[column.key], right: column.right })), false),
  )
  const grid = COLUMNS.map((column) => `<w:gridCol w:w="${column.width}"/>`).join('')
  return `<w:tbl><w:tblPr><w:tblW w:w="${CONTENT_WIDTH}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${header}${rows.join('')}</w:tbl>`
}

export function documentXml(content: DocumentContent): string {
  const body: string[] = []
  const draft = content.kind === 'invoice_draft'
  const labels = labelsOf(content.language)
  const printedDate = formatDocumentDate(content.date, content.language)

  if (draft) {
    body.push(paragraph(run(labels.draftTitle, { bold: true, color: DANGER, size: 56 }), { before: 0, after: 40 }))
  }
  body.push(paragraph(run(labels.kind[content.kind], { bold: true, color: MUTED, size: SMALL }), { before: 0, after: 60 }))
  body.push(paragraph(run(content.title), { style: 'Title' }))

  // Reference on the left and date on the right, on one line (a right tab stop at the right margin).
  if (content.reference !== '' && printedDate !== '') {
    body.push(paragraph(
      `${run(`${labels.reference}: ${content.reference}`, { color: MUTED, size: 19 })}<w:r><w:tab/></w:r>${run(`${labels.date}: ${printedDate}`, { color: MUTED, size: 19 })}`,
      { before: 0, after: 20, rightTab: CONTENT_WIDTH },
    ))
  } else if (content.reference !== '') {
    body.push(paragraph(run(`${labels.reference}: ${content.reference}`, { color: MUTED, size: 19 }), { before: 0, after: 20 }))
  } else if (printedDate !== '') {
    body.push(paragraph(run(`${labels.date}: ${printedDate}`, { color: MUTED, size: 19 }), { before: 0, after: 20, align: 'right' }))
  }

  body.push(paragraph('', { border: true, before: 60, after: 200 }))

  if (content.recipient !== '') {
    for (const line of content.recipient.split('\n')) body.push(paragraph(run(line), { before: 0, after: 0, line: 260 }))
    body.push(paragraph('', { before: 0, after: 80, line: 240 }))
  }
  if (content.sender !== '') {
    for (const line of content.sender.split('\n')) body.push(paragraph(run(line, { color: MUTED, size: SMALL }), { before: 0, after: 0, line: 240 }))
    body.push(paragraph('', { before: 0, after: 80, line: 240 }))
  }

  const hasItems = content.items.length > 0
  for (const block of layoutBlocks(content.text, hasItems)) {
    if (block.type === 'heading') {
      body.push(paragraph(run(block.text), { style: 'Heading1' }))
    } else if (block.type === 'paragraph') {
      body.push(paragraph(linesRuns(block.lines), { after: 140, line: 276 }))
    } else if (block.type === 'bullets') {
      for (const item of block.items) {
        body.push(paragraph(run(`• ${item}`), { indentLeft: 360, hanging: 220, after: 40, line: 276 }))
      }
    } else {
      body.push(itemsTable(content.items, labels))
      body.push(paragraph('', { before: 0, after: 60, line: 240 }))
    }
  }

  if (draft) {
    body.push(paragraph(run(labels.draftNote, { bold: true, color: DANGER, size: SMALL }), { before: 240, after: 0 }))
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="${W_NS}"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="160" w:line="280" w:lineRule="auto"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style></w:styles>`
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`

const DOCUMENT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`

/** Makes the .docx file for a document. Text is stored as XML-escaped Unicode; an invoice draft always carries DRAFT. */
export function generateDocx(content: DocumentContent): Buffer {
  return zip([
    { name: '[Content_Types].xml', data: Buffer.from(CONTENT_TYPES, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(ROOT_RELS, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml(content), 'utf8') },
    { name: 'word/styles.xml', data: Buffer.from(stylesXml(), 'utf8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(DOCUMENT_RELS, 'utf8') },
  ])
}
