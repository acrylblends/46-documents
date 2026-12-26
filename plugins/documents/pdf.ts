/**
 * A small PDF 1.4 writer for text documents: A4 pages, DejaVu Sans and DejaVu Sans Bold embedded as Type 0 fonts with
 * Identity-H and a ToUnicode map (so the Czech, German, Spanish, Russian and Ukrainian letters show and copy out as the
 * right characters), each cut to a subset of the glyphs the document uses. Word wrapping, bullets, headings, an items
 * table and real bold (no outlined text). No dependency, no network: zlib for the streams is Node's own.
 */
import { deflateSync } from 'node:zlib'
import { DocumentError } from './errors.ts'
import { loadPdfBoldFont, loadPdfFont, subsetTrueType, type TrueTypeFont } from './font.ts'
import { formatDocumentDate, labelsOf } from './i18n.ts'
import { layoutBlocks, type DocumentContent } from './model.ts'

const PAGE_W = 595.28
const PAGE_H = 841.89
const MARGIN_X = 56
const MARGIN_TOP = 54
/** Where the flowing content must stop (top-based y); below it sit the footer rule and the page number. */
const CONTENT_BOTTOM = PAGE_H - 72

type Rgb = readonly [number, number, number]

const COLOR = {
  ink: [0.08, 0.09, 0.11] as Rgb,
  muted: [0.40, 0.42, 0.46] as Rgb,
  faint: [0.72, 0.73, 0.76] as Rgb,
  danger: [0.72, 0.13, 0.13] as Rgb,
  white: [1, 1, 1] as Rgb,
}

const num = (value: number): string => (Number.isInteger(value) ? String(value) : value.toFixed(2))
const rgb = (color: Rgb): string => `${color[0].toFixed(3)} ${color[1].toFixed(3)} ${color[2].toFixed(3)} rg`

interface PlacedText {
  text: string
  x: number
  top: number
  bold: boolean
}

interface PdfLayoutPage {
  ops: string[]
  texts: string[]
  placed: PlacedText[]
}

class GlyphEncoder {
  readonly font: TrueTypeFont
  private readonly used = new Map<number, number>()

  constructor(font: TrueTypeFont) {
    this.font = font
  }

  private glyphs(text: string): number[] {
    const glyphs: number[] = []
    for (const char of text) {
      const codePoint = char.codePointAt(0) ?? 0
      let glyph = this.font.glyphOf(codePoint)
      if (glyph === 0) glyph = this.font.glyphOf(0x3f)
      if (glyph !== 0 && !this.used.has(glyph)) this.used.set(glyph, codePoint)
      glyphs.push(glyph)
    }
    return glyphs
  }

  encode(text: string): string {
    return this.glyphs(text)
      .map((glyph) => glyph.toString(16).padStart(4, '0'))
      .join('')
  }

  width(text: string, size: number): number {
    let units = 0
    for (const char of text) {
      let glyph = this.font.glyphOf(char.codePointAt(0) ?? 0)
      if (glyph === 0) glyph = this.font.glyphOf(0x3f)
      units += this.font.advance(glyph)
    }
    return (units / this.font.unitsPerEm) * size
  }

  usedGlyphs(): Array<{ gid: number; cp: number; width: number }> {
    return [...this.used.entries()]
      .map(([gid, cp]) => ({ gid, cp, width: Math.round((this.font.advance(gid) / this.font.unitsPerEm) * 1000) }))
      .sort((left, right) => left.gid - right.gid)
  }
}

interface PdfTextFonts {
  readonly regular: GlyphEncoder
  readonly bold: GlyphEncoder
}

function wrapText(text: string, size: number, maxWidth: number, enc: GlyphEncoder): string[] {
  const words = text.split(/ +/).filter((word) => word !== '')
  if (words.length === 0) return ['']
  const fits = (value: string): boolean => enc.width(value, size) <= maxWidth
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    if (current !== '' && fits(`${current} ${word}`)) {
      current = `${current} ${word}`
      continue
    }
    if (current !== '') {
      lines.push(current)
      current = ''
    }
    if (fits(word)) {
      current = word
      continue
    }
    // A single word wider than the line breaks between its characters (no text is ever dropped).
    let chunk = ''
    for (const char of word) {
      if (chunk !== '' && !fits(chunk + char)) {
        lines.push(chunk)
        chunk = char
      } else {
        chunk += char
      }
    }
    current = chunk
  }
  if (current !== '' || lines.length === 0) lines.push(current)
  return lines
}

function fitText(text: string, size: number, maxWidth: number, enc: GlyphEncoder): string {
  if (enc.width(text, size) <= maxWidth) return text
  let cut = text
  while (cut.length > 0 && enc.width(`${cut}...`, size) > maxWidth) cut = cut.slice(0, -1)
  return `${cut.trimEnd()}...`
}

interface TextStyle {
  readonly color?: Rgb
  readonly bold?: boolean
  readonly align?: 'left' | 'right'
  readonly rightX?: number
}

function drawText(
  fonts: PdfTextFonts,
  page: PdfLayoutPage,
  text: string,
  x: number,
  top: number,
  size: number,
  style: TextStyle = {},
): number {
  if (text === '') return 0
  const bold = style.bold === true
  const enc = bold ? fonts.bold : fonts.regular
  const width = enc.width(text, size)
  const drawX = style.align === 'right' ? (style.rightX ?? x) - width : x
  const baseline = PAGE_H - (top + size * 0.86)
  const color = rgb(style.color ?? COLOR.ink)
  const hex = enc.encode(text)
  page.ops.push(
    `q ${color} BT /${bold ? 'F2' : 'F1'} ${size.toFixed(2)} Tf 1 0 0 1 ${drawX.toFixed(2)} ${baseline.toFixed(2)} Tm <${hex}> Tj ET Q`,
  )
  page.texts.push(text)
  page.placed.push({ text, x: drawX, top, bold })
  return width
}

class LayoutBuilder {
  readonly fonts: PdfTextFonts
  readonly pages: PdfLayoutPage[] = []
  page: PdfLayoutPage
  y = MARGIN_TOP
  /** Drawn at the top of every page after the first; the starting y for the content is set by it. */
  continuation: ((builder: LayoutBuilder) => void) | undefined

  constructor(fonts: PdfTextFonts) {
    this.fonts = fonts
    this.page = { ops: [], texts: [], placed: [] }
    this.pages.push(this.page)
  }

  addPage(): void {
    this.page = { ops: [], texts: [], placed: [] }
    this.pages.push(this.page)
    this.y = MARGIN_TOP
    if (this.pages.length > 1 && this.continuation !== undefined) this.continuation(this)
  }

  ensure(height: number): void {
    if (this.y + height > CONTENT_BOTTOM) this.addPage()
  }

  draw(text: string, x: number, top: number, size: number, style: TextStyle = {}): number {
    return drawText(this.fonts, this.page, text, x, top, size, style)
  }

  rule(yTop: number, color: Rgb = COLOR.faint, width = 0.6): void {
    const y = PAGE_H - yTop
    this.page.ops.push(`q ${rgb(color)} ${width} w ${MARGIN_X.toFixed(2)} ${y.toFixed(2)} m ${(PAGE_W - MARGIN_X).toFixed(2)} ${y.toFixed(2)} l S Q`)
  }

  /** Writes wrapped text from the current y downwards, breaking pages line by line. */
  write(
    text: string,
    options: { x?: number; width?: number; size: number; lineHeight: number; bold?: boolean; color?: Rgb; align?: 'left' | 'right' },
  ): void {
    const x = options.x ?? MARGIN_X
    const width = options.width ?? PAGE_W - MARGIN_X * 2
    const enc = options.bold === true ? this.fonts.bold : this.fonts.regular
    const lines = wrapText(text, options.size, width, enc)
    for (const line of lines) {
      this.ensure(options.lineHeight)
      if (options.align === 'right') {
        this.draw(line, x, this.y, options.size, { color: options.color, bold: options.bold, align: 'right', rightX: x + width })
      } else {
        this.draw(line, x, this.y, options.size, { color: options.color, bold: options.bold })
      }
      this.y += options.lineHeight
    }
  }
}

interface Column {
  readonly key: 'description' | 'quantity' | 'unitPrice' | 'amount'
  readonly label: string
  readonly width: number
  readonly align: 'left' | 'right'
}

function layoutDocument(content: DocumentContent, fonts: PdfTextFonts): LayoutBuilder {
  const b = new LayoutBuilder(fonts)
  const draft = content.kind === 'invoice_draft'
  const contentWidth = PAGE_W - MARGIN_X * 2
  const labels = labelsOf(content.language)
  const printedDate = formatDocumentDate(content.date, content.language)

  // Every page after the first carries a running header: the kind (and the DRAFT badge on a draft), or the title.
  b.continuation = (builder) => {
    builder.draw(labels.kind[content.kind], MARGIN_X, builder.y + 2, 8.3, { bold: true, color: COLOR.muted })
    if (draft) {
      const labelWidth = fonts.bold.width(labels.draftTitle, 10)
      const badgeWidth = labelWidth + 16
      const badgeX = PAGE_W - MARGIN_X - badgeWidth
      const badgeTop = builder.y - 2
      const badgeHeight = 18
      builder.page.ops.push(
        `q ${rgb(COLOR.danger)} ${badgeX.toFixed(2)} ${(PAGE_H - badgeTop - badgeHeight).toFixed(2)} ${badgeWidth.toFixed(2)} ${badgeHeight.toFixed(2)} re f Q`,
      )
      builder.draw(labels.draftTitle, badgeX + 8, badgeTop + 2.8, 10, { color: COLOR.white, bold: true })
    } else {
      const title = fitText(content.title, 8.5, contentWidth - 180, fonts.regular)
      builder.draw(title, MARGIN_X, builder.y + 1.5, 8.5, { color: COLOR.muted, align: 'right', rightX: PAGE_W - MARGIN_X })
    }
    builder.rule(builder.y + 19, COLOR.faint, 0.5)
    builder.y = MARGIN_TOP + 28
  }

  // Top row: the kind at the left, a red DRAFT badge at the right of every invoice draft.
  b.draw(labels.kind[content.kind], MARGIN_X, b.y + 3, 8.5, { bold: true, color: COLOR.muted })
  if (draft) {
    const labelWidth = fonts.bold.width(labels.draftTitle, 12)
    const badgeWidth = labelWidth + 20
    const badgeX = PAGE_W - MARGIN_X - badgeWidth
    const badgeTop = b.y - 2
    const badgeHeight = 21
    b.page.ops.push(
      `q ${rgb(COLOR.danger)} ${badgeX.toFixed(2)} ${(PAGE_H - badgeTop - badgeHeight).toFixed(2)} ${badgeWidth.toFixed(2)} ${badgeHeight.toFixed(2)} re f Q`,
    )
    b.draw(labels.draftTitle, badgeX + 10, badgeTop + 3.2, 12, { color: COLOR.white, bold: true })
  }
  b.y += 26

  b.write(content.title, { size: 20, lineHeight: 25, bold: true })
  b.y += 6

  // Reference on the left and date on the right, on one line (reference wraps under itself if very long).
  const referenceText = content.reference !== '' ? `${labels.reference}: ${content.reference}` : ''
  const dateText = printedDate !== '' ? `${labels.date}: ${printedDate}` : ''
  if (referenceText !== '' || dateText !== '') {
    const dateWidth = dateText !== '' ? fonts.regular.width(dateText, 9.5) : 0
    const gap = dateText !== '' ? 16 : 0
    b.ensure(13.5)
    if (referenceText !== '') {
      const available = Math.max(80, contentWidth - dateWidth - gap)
      const lines = wrapText(referenceText, 9.5, available, fonts.regular)
      for (const [index, line] of lines.entries()) {
        b.ensure(13.5)
        b.draw(line, MARGIN_X, b.y, 9.5, { color: COLOR.muted })
        if (index === 0 && dateText !== '') {
          b.draw(dateText, MARGIN_X, b.y, 9.5, { color: COLOR.muted, align: 'right', rightX: PAGE_W - MARGIN_X })
        }
        b.y += 13.5
      }
    } else {
      b.draw(dateText, MARGIN_X, b.y, 9.5, { color: COLOR.muted, align: 'right', rightX: PAGE_W - MARGIN_X })
      b.y += 13.5
    }
    b.y += 8
  }

  if (content.recipient !== '') {
    for (const line of content.recipient.split('\n')) b.write(line, { size: 10.5, lineHeight: 15 })
    b.y += 8
  }
  if (content.sender !== '') {
    for (const line of content.sender.split('\n')) b.write(line, { size: 9, lineHeight: 13, color: COLOR.muted })
    b.y += 8
  }

  b.ensure(18)
  b.rule(b.y + 4)
  b.y += 18

  const drawTable = (): void => {
    const columns: Column[] = [
      { key: 'description', label: labels.table.description, width: contentWidth * 0.5, align: 'left' },
      { key: 'quantity', label: labels.table.quantity, width: contentWidth * 0.12, align: 'right' },
      { key: 'unitPrice', label: labels.table.unitPrice, width: contentWidth * 0.19, align: 'right' },
      { key: 'amount', label: labels.table.amount, width: contentWidth * 0.19, align: 'right' },
    ]
    const lefts: number[] = []
    let cursor = MARGIN_X
    for (const column of columns) {
      lefts.push(cursor)
      cursor += column.width
    }
    const headerSize = 8.3
    const headerLineHeight = 11.2
    const headerLines = columns.map((column) =>
      wrapText(column.label, headerSize, column.width - (column.align === 'right' ? 4 : 6), fonts.bold),
    )
    const headerHeight = Math.max(1, ...headerLines.map((lines) => lines.length)) * headerLineHeight + 6
    const drawHeader = (): void => {
      const top = b.y
      for (const [index, column] of columns.entries()) {
        const left = lefts[index] ?? MARGIN_X
        const lines = headerLines[index] ?? []
        for (const [lineIndex, line] of lines.entries()) {
          const lineTop = top + lineIndex * headerLineHeight
          if (column.align === 'right') {
            b.draw(line, left + column.width - 2, lineTop, headerSize, { bold: true, color: COLOR.muted, align: 'right', rightX: left + column.width - 2 })
          } else {
            b.draw(line, left, lineTop, headerSize, { bold: true, color: COLOR.muted })
          }
        }
      }
      b.rule(top + headerHeight - 5, COLOR.faint, 0.5)
      b.y = top + headerHeight
    }
    b.ensure(headerHeight + 4)
    drawHeader()
    for (const item of content.items) {
      const cellLines = columns.map((column) => {
        const value = item[column.key]
        const available = column.width - (column.align === 'right' ? 6 : 8)
        return value === '' ? [] : wrapText(value, 9.8, available, fonts.regular)
      })
      const lineHeight = 13.4
      const rowHeight = Math.max(1, ...cellLines.map((lines) => lines.length)) * lineHeight + 6
      if (b.y + rowHeight > CONTENT_BOTTOM) {
        b.addPage()
        drawHeader()
      }
      const rowTop = b.y
      for (const [index, column] of columns.entries()) {
        const left = lefts[index] ?? MARGIN_X
        const lines = cellLines[index] ?? []
        for (const [lineIndex, line] of lines.entries()) {
          const lineTop = rowTop + lineIndex * lineHeight
          if (column.align === 'right') {
            b.draw(line, left + column.width - 4, lineTop, 9.8, { align: 'right', rightX: left + column.width - 4 })
          } else {
            b.draw(line, left, lineTop, 9.8)
          }
        }
      }
      b.y = rowTop + rowHeight
      b.rule(b.y - 3, COLOR.faint, 0.4)
    }
    b.y += 8
  }

  const hasItems = content.items.length > 0
  for (const block of layoutBlocks(content.text, hasItems)) {
    if (block.type === 'heading') {
      b.y += 6
      b.ensure(18 + 15)
      b.write(block.text, { size: 12.5, lineHeight: 18, bold: true })
      b.y += 2
    } else if (block.type === 'paragraph') {
      for (const line of block.lines) b.write(line, { size: 10.5, lineHeight: 15.2 })
      b.y += 7
    } else if (block.type === 'bullets') {
      const indent = 14
      for (const item of block.items) {
        const lines = wrapText(item, 10.5, contentWidth - indent, fonts.regular)
        for (const [index, line] of lines.entries()) {
          b.ensure(15.2)
          if (index === 0) b.draw('•', MARGIN_X, b.y, 10.5)
          b.draw(line, MARGIN_X + indent, b.y, 10.5)
          b.y += 15.2
        }
      }
      b.y += 7
    } else {
      b.y += 4
      drawTable()
    }
  }

  // Footers on every page: the draft note (red) on invoice drafts, else the title; and the page number.
  const total = b.pages.length
  for (const [index, page] of b.pages.entries()) {
    const ruleTop = PAGE_H - 46
    page.ops.push(
      `q ${rgb(COLOR.faint)} 0.5 w ${MARGIN_X.toFixed(2)} ${(PAGE_H - ruleTop).toFixed(2)} m ${(PAGE_W - MARGIN_X).toFixed(2)} ${(PAGE_H - ruleTop).toFixed(2)} l S Q`,
    )
    const textTop = ruleTop + 8
    const pageLabel = labels.page(index + 1, total)
    const leftWidth = contentWidth - fonts.regular.width(pageLabel, 8) - 16
    if (draft) {
      drawText(fonts, page, fitText(labels.draftNote, 8, leftWidth, fonts.regular), MARGIN_X, textTop, 8, { color: COLOR.danger })
    } else {
      drawText(fonts, page, fitText(content.title, 8, leftWidth, fonts.regular), MARGIN_X, textTop, 8, { color: COLOR.muted })
    }
    drawText(fonts, page, pageLabel, MARGIN_X, textTop, 8, { color: COLOR.muted, align: 'right', rightX: PAGE_W - MARGIN_X })
  }

  return b
}

/** Every character the PDF will draw, checked against both embedded fonts (regular and bold). */
export function assertPdfCovers(content: DocumentContent): void {
  const fonts = [loadPdfFont(), loadPdfBoldFont()]
  const labels = labelsOf(content.language)
  const strings: string[] = [
    content.title,
    content.recipient,
    content.sender,
    content.reference,
    content.text,
    formatDocumentDate(content.date, content.language),
    labels.kind[content.kind],
    labels.reference,
    labels.date,
    labels.table.description,
    labels.table.quantity,
    labels.table.unitPrice,
    labels.table.amount,
    labels.page(1, 10),
    labels.page(10, 10),
    labels.draftTitle,
    labels.draftNote,
    '0123456789',
    '•',
  ]
  for (const item of content.items) strings.push(item.description, item.quantity, item.unitPrice, item.amount)
  const missing = new Set<number>()
  for (const font of fonts) {
    for (const text of strings) {
      for (const char of text) {
        const codePoint = char.codePointAt(0) ?? 0
        if (codePoint === 0x0a || codePoint === 0x0d) continue
        if (font.glyphOf(codePoint) === 0) missing.add(codePoint)
      }
    }
  }
  if (missing.size > 0) {
    const shown = [...missing].slice(0, 6).map((cp) => `"${String.fromCodePoint(cp)}" (U+${cp.toString(16).toUpperCase().padStart(4, '0')})`).join(', ')
    throw new DocumentError(
      'bad_input',
      `The PDF font (DejaVu Sans) cannot draw these characters: ${shown}. Ask for format docx, or remove them.`,
    )
  }
}

function layOut(content: DocumentContent): LayoutBuilder {
  assertPdfCovers(content)
  const fonts: PdfTextFonts = { regular: new GlyphEncoder(loadPdfFont()), bold: new GlyphEncoder(loadPdfBoldFont()) }
  return layoutDocument(content, fonts)
}

/** The drawn text of each page, for tests and for checking what a document says. */
export function pdfPageTexts(content: DocumentContent): string[][] {
  return layOut(content).pages.map((page) => page.texts)
}

/** Where each drawn text stands on its page (left x, top y, bold or not), for placement tests. */
export function pdfPlacedText(content: DocumentContent): Array<Array<{ text: string; x: number; top: number; bold: boolean }>> {
  return layOut(content).pages.map((page) => page.placed)
}

function utf16BeHex(codePoint: number): string {
  if (codePoint <= 0xffff) return codePoint.toString(16).padStart(4, '0').toUpperCase()
  const value = codePoint - 0x10000
  const high = 0xd800 + (value >> 10)
  const low = 0xdc00 + (value & 0x3ff)
  return high.toString(16).padStart(4, '0').toUpperCase() + low.toString(16).padStart(4, '0').toUpperCase()
}

function infoTitleHex(text: string): string {
  let out = 'FEFF'
  for (const char of text) out += utf16BeHex(char.codePointAt(0) ?? 0)
  return out
}

function buildToUnicode(used: ReadonlyArray<{ gid: number; cp: number }>): string {
  const lines = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ]
  const sorted = [...used].sort((left, right) => left.gid - right.gid)
  for (let at = 0; at < sorted.length; at += 100) {
    const chunk = sorted.slice(at, at + 100)
    lines.push(`${chunk.length} beginbfchar`)
    for (const { gid, cp } of chunk) {
      lines.push(`<${gid.toString(16).padStart(4, '0').toUpperCase()}> <${utf16BeHex(cp)}>`)
    }
    lines.push('endbfchar')
  }
  lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end')
  return `${lines.join('\n')}\n`
}

class PdfWriter {
  private readonly next = { value: 1 }
  private readonly objects = new Map<number, Buffer>()

  reserve(): number {
    const id = this.next.value
    this.next.value += 1
    return id
  }

  set(id: number, body: string | Buffer): void {
    this.objects.set(id, typeof body === 'string' ? Buffer.from(body, 'latin1') : body)
  }

  add(body: string | Buffer): number {
    const id = this.reserve()
    this.set(id, body)
    return id
  }

  addStream(dict: string, bytes: Buffer): number {
    const id = this.reserve()
    const head = Buffer.from(`<< ${dict} /Length ${bytes.length} >>\nstream\n`, 'latin1')
    this.set(id, Buffer.concat([head, bytes, Buffer.from('\nendstream', 'latin1')]))
    return id
  }

  finish(root: number, info: number): Buffer {
    const chunks: Buffer[] = []
    let offset = 0
    const push = (chunk: Buffer): void => {
      chunks.push(chunk)
      offset += chunk.length
    }
    push(Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1'))
    const size = this.next.value
    const offsets: number[] = []
    for (let id = 1; id < size; id += 1) {
      const body = this.objects.get(id)
      if (body === undefined) throw new Error(`PDF object ${String(id)} was never written.`)
      offsets[id] = offset
      push(Buffer.from(`${String(id)} 0 obj\n`, 'latin1'))
      push(body)
      push(Buffer.from('\nendobj\n', 'latin1'))
    }
    const xrefOffset = offset
    let xref = `xref\n0 ${String(size)}\n0000000000 65535 f \n`
    for (let id = 1; id < size; id += 1) {
      xref += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`
    }
    push(Buffer.from(xref, 'latin1'))
    push(Buffer.from(
      `trailer\n<< /Size ${String(size)} /Root ${String(root)} 0 R /Info ${String(info)} 0 R >>\nstartxref\n${String(xrefOffset)}\n%%EOF\n`,
      'latin1',
    ))
    return Buffer.concat(chunks)
  }
}

/** Writes one embedded Type 0 font: its subset TrueType program, widths, descriptor and ToUnicode map. */
function writeEmbeddedFont(
  writer: PdfWriter,
  type0: number,
  font: TrueTypeFont,
  encoder: GlyphEncoder,
  baseName: string,
  stemV: number,
): void {
  const used = encoder.usedGlyphs()
  const subset = subsetTrueType(font, used.map((glyph) => glyph.gid))
  const fontFile = writer.addStream(`/Length1 ${String(subset.length)} /Filter /FlateDecode`, deflateSync(subset))
  const toUnicode = writer.addStream('/Filter /FlateDecode', deflateSync(Buffer.from(buildToUnicode(used), 'latin1')))
  const descriptor = writer.reserve()
  const cidFont = writer.reserve()
  const scale = 1000 / font.unitsPerEm
  const widths = used.map((glyph) => `${String(glyph.gid)} [${String(glyph.width)}]`).join(' ')
  // A subset name carries the six-letter tag the PDF format uses to mark a cut font (the subset is not the whole font).
  const subsetName = `DOCBLD+${baseName}`
  writer.set(
    type0,
    `<< /Type /Font /Subtype /Type0 /BaseFont /${subsetName} /Encoding /Identity-H /DescendantFonts [${String(cidFont)} 0 R] /ToUnicode ${String(toUnicode)} 0 R >>`,
  )
  writer.set(
    cidFont,
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${subsetName} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${String(descriptor)} 0 R /DW 1000 /W [${widths}] /CIDToGIDMap /Identity >>`,
  )
  const bbox = font.bbox.map((value) => Math.round(value * scale)).join(' ')
  writer.set(
    descriptor,
    `<< /Type /FontDescriptor /FontName /${subsetName} /Flags 32 /FontBBox [${bbox}] /ItalicAngle 0 /Ascent ${String(Math.round(font.ascender * scale))} /Descent ${String(Math.round(font.descender * scale))} /CapHeight ${String(Math.round(font.capHeight * scale))} /StemV ${String(stemV)} /FontFile2 ${String(fontFile)} 0 R >>`,
  )
}

/** Makes the PDF file for a document. Text is drawn as written; an invoice draft always carries the DRAFT word of its language. */
export function generatePdf(content: DocumentContent): Buffer {
  assertPdfCovers(content)
  const regularFont = loadPdfFont()
  const boldFont = loadPdfBoldFont()
  const fonts: PdfTextFonts = { regular: new GlyphEncoder(regularFont), bold: new GlyphEncoder(boldFont) }
  const layout = layoutDocument(content, fonts)

  const writer = new PdfWriter()
  const catalog = writer.reserve()
  const pages = writer.reserve()
  const info = writer.reserve()
  const regularType0 = writer.reserve()
  const boldType0 = writer.reserve()

  const pageRefs: number[] = []
  for (const page of layout.pages) {
    const stream = deflateSync(Buffer.from(`${page.ops.join('\n')}\n`, 'latin1'))
    const contentObject = writer.addStream('/Filter /FlateDecode', stream)
    const pageObject = writer.add(
      `<< /Type /Page /Parent ${String(pages)} 0 R /MediaBox [0 0 ${num(PAGE_W)} ${num(PAGE_H)}] /Resources << /Font << /F1 ${String(regularType0)} 0 R /F2 ${String(boldType0)} 0 R >> >> /Contents ${String(contentObject)} 0 R >>`,
    )
    pageRefs.push(pageObject)
  }

  writer.set(catalog, `<< /Type /Catalog /Pages ${String(pages)} 0 R >>`)
  writer.set(pages, `<< /Type /Pages /Kids [${pageRefs.map((id) => `${String(id)} 0 R`).join(' ')}] /Count ${String(pageRefs.length)} >>`)
  writer.set(info, `<< /Title <${infoTitleHex(content.title)}> /Producer (Documents Blend) /Creator (Documents Blend) >>`)

  writeEmbeddedFont(writer, regularType0, regularFont, fonts.regular, 'DejaVuSans', 80)
  writeEmbeddedFont(writer, boldType0, boldFont, fonts.bold, 'DejaVuSans-Bold', 140)

  return writer.finish(catalog, info)
}
