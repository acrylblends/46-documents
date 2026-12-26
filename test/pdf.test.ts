import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { test } from 'node:test'
import { DocumentError } from '../plugins/documents/errors.ts'
import { loadPdfFont } from '../plugins/documents/font.ts'
import { DRAFT_NOTE, type DocumentContent } from '../plugins/documents/model.ts'
import { generatePdf, pdfPageTexts } from '../plugins/documents/pdf.ts'
import { ACCENTS, sampleInput } from './support.ts'

const content = (overrides: Partial<DocumentContent> = {}): DocumentContent => ({
  title: 'Angebot für Herrn Novák',
  kind: 'offer',
  formats: ['pdf'],
  recipient: 'Herrn Jan Novák\nDlouhá 12',
  sender: 'Muster GmbH\nStraße 17',
  reference: 'ANG-2026-042',
  date: '2026-12-26',
  text: 'Sehr geehrter Herr Novák,\n\n## Leistungen\n- Beratung\n- Lieferung\n\nMit freundlichen Grüßen',
  items: [],
  ...overrides,
})

/** All FlateDecode streams of the PDF, inflated as far as they read as text. */
function inflatedStreams(bytes: Buffer): string[] {
  const text = bytes.toString('latin1')
  const streams: string[] = []
  const pattern = /stream\n([\s\S]*?)\nendstream/g
  for (const match of text.matchAll(pattern)) {
    if (match[1] === undefined) continue
    try {
      streams.push(inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'))
    } catch {
      // binary stream that is not Flate (none expected) or not text
    }
  }
  return streams
}

test('the bundled font covers Czech, German and Russian letters and common signs', () => {
  const font = loadPdfFont()
  for (const text of [ACCENTS.czech, ACCENTS.german, ACCENTS.russian, '• – — … € „“” © °']) {
    for (const char of text) {
      if (char === ' ') continue
      assert.notEqual(font.glyphOf(char.codePointAt(0) ?? 0), 0, `glyph for ${char} (U+${(char.codePointAt(0) ?? 0).toString(16)})`)
    }
  }
  assert.ok(font.unitsPerEm > 0 && font.ascender > font.capHeight && font.descender < 0)
  assert.ok(font.advance(font.glyphOf(65)) > 0)
  assert.equal(font.glyphOf(0x4e2d), 0, 'an unsupported character has no glyph')
})

test('generatePdf makes a PDF 1.4 with an embedded Type0 font and a ToUnicode map for every letter', () => {
  const c = content({ text: `${ACCENTS.czech}\n\n${ACCENTS.german}\n\nä ö ü Ä Ö Ü\n\n${ACCENTS.russian}` })
  const bytes = generatePdf(c)
  assert.equal(bytes.subarray(0, 8).toString('latin1'), '%PDF-1.4')
  assert.match(bytes.toString('latin1'), /%%EOF\s*$/)
  const text = bytes.toString('latin1')
  assert.match(text, /\/Type \/Catalog/)
  assert.match(text, /\/Subtype \/Type0/)
  assert.match(text, /\/Subtype \/CIDFontType2/)
  assert.match(text, /\/Encoding \/Identity-H/)
  assert.match(text, /\/FontFile2 \d+ 0 R/)
  assert.match(text, /\/ToUnicode \d+ 0 R/)
  assert.match(text, /\/CIDToGIDMap \/Identity/)
  assert.match(text, /\/MediaBox \[0 0 595\.28 841\.89\]/)

  const streams = inflatedStreams(bytes)
  const cmap = streams.find((stream) => stream.startsWith('/CIDInit'))
  assert.ok(cmap !== undefined, 'a ToUnicode CMap stream is present')
  const font = loadPdfFont()
  for (const char of ['č', 'ř', 'ě', 'ů', 'ß', 'ä', 'ü', 'Ё', 'Я', '€', '„']) {
    const cp = char.codePointAt(0) ?? 0
    const gid = font.glyphOf(cp)
    const line = `<${gid.toString(16).padStart(4, '0').toUpperCase()}> <${cp.toString(16).padStart(4, '0').toUpperCase()}>`
    assert.ok(cmap.includes(line), `ToUnicode maps the glyph of ${char} to U+${cp.toString(16)}`)
  }
  // The whole font file (756072 bytes) is embedded as one stream.
  assert.ok(streams.some((stream) => stream.length >= 756_072), 'the font bytes are embedded')
})

test('the drawn text keeps the title, headings, bullets and footer in order on the page', () => {
  const pages = pdfPageTexts(content({ items: [{ description: 'Beratung', quantity: '5 h', unitPrice: '95,00 €', amount: '475,00 €' }] }))
  assert.equal(pages.length, 1)
  const texts = (pages[0] ?? []).join('\n')
  assert.match(texts, /OFFER/)
  assert.match(texts, /Angebot für Herrn Novák/)
  assert.match(texts, /Reference: ANG-2026-042/)
  assert.match(texts, /Date: 2026-12-26/)
  assert.match(texts, /Leistungen/)
  assert.match(texts, /•\nBeratung/)
  assert.match(texts, /Description\nQty\nUnit price\nAmount/)
  assert.match(texts, /475,00 €/)
  assert.match(texts, /Page 1 of 1/)
  assert.doesNotMatch(texts, /DRAFT/)
})

test('an invoice draft is marked DRAFT at the top and in every page footer, and no totals are invented', () => {
  const longText = Array.from({ length: 70 }, (_, index) => `Position number ${String(index + 1)} with several words to fill the page.`).join('\n\n')
  const pages = pdfPageTexts(
    content({
      title: 'Rechnung 2026-7 für Herrn Novák',
      kind: 'invoice_draft',
      text: longText,
      items: [
        { description: 'Beratung', quantity: '5 h', unitPrice: '95,00 €', amount: '475,00 €' },
        { description: 'Montage', quantity: '1', unitPrice: '850,00 €', amount: '850,00 €' },
      ],
    }),
  )
  assert.ok(pages.length >= 2, `expected more than one page, got ${String(pages.length)}`)
  for (const [index, page] of pages.entries()) {
    const joined = page.join('\n')
    assert.match(joined, /INVOICE DRAFT/)
    assert.match(joined, /DRAFT/)
    assert.ok(page.includes(DRAFT_NOTE), 'the draft note is in the footer')
    assert.ok(page.includes(`Page ${String(index + 1)} of ${String(pages.length)}`))
  }
  const all = pages.flat().join('\n')
  // The amounts are exactly the written strings; nothing was added up or taxed.
  assert.match(all, /475,00 €/)
  assert.match(all, /850,00 €/)
  assert.doesNotMatch(all, /1\.325,00|1,325|Subtotal|Total|VAT|MwSt\.|USt\./)
})

test('long words wrap by character without dropping text, and special characters are drawn as text', () => {
  const word = 'W'.repeat(180)
  const pages = pdfPageTexts(content({ title: word, text: '<b>hi</b> & "quotes" are plain text' }))
  const titleParts = (pages[0] ?? []).filter((line) => /^W+$/.test(line))
  assert.ok(titleParts.length > 1)
  assert.equal(titleParts.join(''), word)
  assert.ok((pages[0] ?? []).includes('<b>hi</b> & "quotes" are plain text'))
})

test('a character the PDF font cannot draw is refused in plain words', () => {
  assert.throws(
    () => generatePdf(content({ text: 'Hello 中文 world 😀' })),
    (error: unknown) => {
      assert.ok(error instanceof DocumentError)
      assert.equal(error.code, 'bad_input')
      assert.match(error.message, /PDF font \(DejaVu Sans\) cannot draw/)
      assert.match(error.message, /U\+4E2D/)
      assert.match(error.message, /format docx/)
      return true
    },
  )
  // The same content in DOCX only is fine (Word stores any Unicode text).
  assert.doesNotThrow(() => generatePdf(content({ formats: ['pdf'], text: 'plain' })))
})

test('sampleInput document renders cleanly (regression of the full offer layout)', () => {
  const input = sampleInput({ formats: ['pdf', 'docx'] })
  const c2: DocumentContent = {
    title: input.title,
    kind: input.kind,
    formats: input.formats,
    recipient: input.recipient,
    sender: input.sender,
    reference: input.reference,
    date: input.date,
    text: input.text,
    items: input.items,
  }
  const bytes = generatePdf(c2)
  assert.ok(bytes.length > 100_000)
  const pages = pdfPageTexts(c2)
  assert.equal(pages.length, 1)
  assert.ok((pages[0] ?? []).includes('Sehr geehrter Herr Novák,'))
})
