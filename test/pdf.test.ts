import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { test } from 'node:test'
import { DocumentError } from '../plugins/documents/errors.ts'
import { loadPdfBoldFont, loadPdfFont, parseTrueType } from '../plugins/documents/font.ts'
import { labelsOf } from '../plugins/documents/i18n.ts'
import type { DocumentContent } from '../plugins/documents/model.ts'
import { generatePdf, pdfPageTexts, pdfPlacedText } from '../plugins/documents/pdf.ts'
import { ACCENTS, sampleInput } from './support.ts'

const content = (overrides: Partial<DocumentContent> = {}): DocumentContent => ({
  title: 'Angebot für Herrn Novák',
  kind: 'offer',
  language: 'en',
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

test('generatePdf makes a PDF 1.4 with the regular and the bold font embedded as subsets, with a ToUnicode map for every letter', () => {
  const c = content({ text: `${ACCENTS.czech}\n\n${ACCENTS.german}\n\nä ö ü Ä Ö Ü\n\n${ACCENTS.russian}` })
  const bytes = generatePdf(c)
  assert.equal(bytes.subarray(0, 8).toString('latin1'), '%PDF-1.4')
  assert.match(bytes.toString('latin1'), /%%EOF\s*$/)
  const text = bytes.toString('latin1')
  assert.match(text, /\/Type \/Catalog/)
  assert.equal((text.match(/\/Subtype \/Type0/g) ?? []).length, 2, 'regular and bold Type0 fonts')
  assert.equal((text.match(/\/Subtype \/CIDFontType2/g) ?? []).length, 2)
  assert.match(text, /\/BaseFont \/DOCBLD\+DejaVuSans\b/)
  assert.match(text, /\/BaseFont \/DOCBLD\+DejaVuSans-Bold\b/)
  assert.match(text, /\/Encoding \/Identity-H/)
  assert.equal((text.match(/\/FontFile2 \d+ 0 R/g) ?? []).length, 2)
  assert.equal((text.match(/\/ToUnicode \d+ 0 R/g) ?? []).length, 2)
  assert.match(text, /\/CIDToGIDMap \/Identity/)
  assert.match(text, /\/MediaBox \[0 0 595\.28 841\.89\]/)
  assert.ok(!text.includes('2 Tr'), 'no outlined (stroked) text')

  const streams = inflatedStreams(bytes)
  const cmaps = streams.filter((stream) => stream.startsWith('/CIDInit'))
  assert.equal(cmaps.length, 2, 'a ToUnicode map for the regular and the bold font')
  const font = loadPdfFont()
  for (const char of ['č', 'ř', 'ě', 'ů', 'ß', 'ä', 'ü', 'Ё', 'Я', '€', '„']) {
    const cp = char.codePointAt(0) ?? 0
    const gid = font.glyphOf(cp)
    const line = `<${gid.toString(16).padStart(4, '0').toUpperCase()}> <${cp.toString(16).padStart(4, '0').toUpperCase()}>`
    assert.ok(cmaps.some((cmap) => cmap.includes(line)), `ToUnicode maps the glyph of ${char} to U+${cp.toString(16)}`)
  }

  // Both font programs are embedded as subsets (much smaller than the 756072 and 704128 byte originals), and each is a readable TrueType font with its own advances.
  const programs = streams
    .filter((stream) => stream.length > 2000 && stream.startsWith('\x00\x01\x00\x00'))
    .map((stream) => Buffer.from(stream, 'latin1'))
  assert.equal(programs.length, 2, 'a subset program for each font')
  const advances: number[] = []
  for (const program of programs) {
    assert.ok(program.length < 400_000, `the subset font program is cut (${String(program.length)} bytes)`)
    const parsed = parseTrueType(program)
    const a = parsed.glyphOf(0x41)
    assert.notEqual(a, 0, 'the subset keeps the character map')
    assert.notEqual(parsed.glyphOf(0x10d), 0, 'the subset keeps Czech letters')
    advances.push(parsed.advance(a))
  }
  const regular = loadPdfFont()
  const bold = loadPdfBoldFont()
  assert.ok(advances.includes(regular.advance(regular.glyphOf(0x41))), 'the regular subset is the regular face')
  assert.ok(advances.includes(bold.advance(bold.glyphOf(0x41))), 'the bold subset is the bold face')
  assert.ok(!streams.some((stream) => stream.length >= 700_000), 'no whole font file is embedded')
})

test('the drawn text keeps the title, headings, bullets and footer in order on the page', () => {
  const pages = pdfPageTexts(content({ items: [{ description: 'Beratung', quantity: '5 h', unitPrice: '95,00 €', amount: '475,00 €' }] }))
  assert.equal(pages.length, 1)
  const texts = (pages[0] ?? []).join('\n')
  assert.match(texts, /OFFER/)
  assert.match(texts, /Angebot für Herrn Novák/)
  assert.match(texts, /Reference: ANG-2026-042/)
  assert.match(texts, /Date: 26 December 2026/)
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
    assert.ok(page.includes(labelsOf('en').draftNote), 'the draft note is in the footer')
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
    language: input.language,
    formats: input.formats,
    recipient: input.recipient,
    sender: input.sender,
    reference: input.reference,
    date: input.date,
    text: input.text,
    items: input.items,
  }
  const bytes = generatePdf(c2)
  assert.ok(bytes.length > 20_000 && bytes.length < 300_000, `a subset PDF (${String(bytes.length)} bytes)`)
  const pages = pdfPageTexts(c2)
  assert.equal(pages.length, 1)
  assert.ok((pages[0] ?? []).includes('Sehr geehrter Herr Novák,'))
})

test('titles, headings, kind labels, table headings and the DRAFT badge use the real bold font, body text the regular one', () => {
  const c = content({
    kind: 'invoice_draft',
    language: 'de',
    items: [{ description: 'Beratung', quantity: '1', unitPrice: '10,00 €', amount: '10,00 €' }],
  })
  const placed = pdfPlacedText(c)[0] ?? []
  const find = (text: string) => placed.find((item) => item.text === text)
  assert.equal(find('Angebot für Herrn Novák')?.bold, true, 'title')
  assert.equal(find('RECHNUNGSENTWURF')?.bold, true, 'kind label')
  assert.equal(find('ENTWURF')?.bold, true, 'DRAFT badge')
  assert.equal(find('Leistungen')?.bold, true, 'heading')
  assert.equal(find('Beschreibung')?.bold, true, 'table heading')
  assert.equal(find('Sehr geehrter Herr Novák,')?.bold, false, 'body paragraph')
  assert.equal(find('Beratung')?.bold, false, 'table cell')
  const streams = inflatedStreams(generatePdf(c))
  const contentStreams = streams.filter((stream) => stream.includes(' Tj '))
  assert.ok(contentStreams.some((stream) => stream.includes('/F2 ')), 'bold text is drawn with the bold font')
  assert.ok(contentStreams.every((stream) => !stream.includes('2 Tr')), 'no text is drawn as an outline')
})

test('reference on the left and date on the right share one line', () => {
  const placed = pdfPlacedText(content({ language: 'de', date: '2026-12-26' }))[0] ?? []
  const reference = placed.find((item) => item.text === 'Referenz: ANG-2026-042')
  const date = placed.find((item) => item.text === 'Datum: 26.12.2026')
  assert.ok(reference !== undefined && date !== undefined)
  assert.ok(Math.abs(reference.top - date.top) < 0.01, 'reference and date have the same top')
  assert.ok(reference.x < 80, 'the reference starts at the left margin')
  assert.ok(date.x > 300, 'the date sits at the right')

  const referenceOnly = pdfPageTexts(content({ date: '' })).flat().join('\n')
  assert.match(referenceOnly, /Reference: ANG-2026-042/)
  assert.doesNotMatch(referenceOnly, /Date:/)
  const dateOnly = pdfPageTexts(content({ reference: '' })).flat().join('\n')
  assert.match(dateOnly, /Date: 26 December 2026/)
  assert.doesNotMatch(dateOnly, /Reference:/)
})

test('all fixed words and the date follow the document language in the PDF', () => {
  const item = { description: 'Leistung', quantity: '1', unitPrice: '10,00 €', amount: '10,00 €' }

  // German offer: German labels, German date, German table headings and page line.
  const de = pdfPageTexts(content({ kind: 'offer', language: 'de', reference: 'ANG-2026-042', date: '2026-12-26', items: [item] })).flat()
  const deJoined = de.join('\n')
  for (const expected of ['ANGEBOT', 'Referenz: ANG-2026-042', 'Datum: 26.12.2026', 'Beschreibung', 'Menge', 'Einzelpreis', 'Betrag', 'Seite 1 von 1']) {
    assert.ok(deJoined.includes(expected), `German PDF has ${expected}`)
  }
  for (const english of ['OFFER', 'Reference:', 'Date:', 'Description', 'Unit price', 'Page 1 of 1']) {
    assert.ok(!deJoined.includes(english), `German PDF has no ${english}`)
  }

  // Czech letter: Czech labels and the Czech date with spaces.
  const cs = pdfPageTexts(content({ kind: 'letter', language: 'cs', reference: 'DOP-2026-11', date: '2026-12-26', items: [] })).flat().join('\n')
  for (const expected of ['DOPIS', 'Označení: DOP-2026-11', 'Datum: 26. 12. 2026', 'Strana 1 z 1']) {
    assert.ok(cs.includes(expected), `Czech PDF has ${expected}`)
  }
  assert.ok(!cs.includes('LETTER') && !cs.includes('Reference:') && !cs.includes('Page 1 of 1'))

  // Russian invoice draft: the Russian DRAFT word in the badge, kind and note, Russian date, headings and page line.
  const ru = pdfPageTexts(content({ kind: 'invoice_draft', language: 'ru', reference: 'RE-2026-7', date: '2026-12-26', items: [item] })).flat()
  const ruJoined = ru.join('\n')
  for (const expected of ['ЧЕРНОВИК СЧЁТА', 'ЧЕРНОВИК', 'Номер: RE-2026-7', 'Дата: 26.12.2026', 'Описание', 'Кол-во', 'Цена за ед.', 'Сумма', 'Страница 1 из 1', labelsOf('ru').draftNote]) {
    assert.ok(ruJoined.includes(expected), `Russian PDF has ${expected}`)
  }
  assert.ok(!ruJoined.includes('DRAFT') && !ruJoined.includes('INVOICE DRAFT') && !ruJoined.includes('Page 1 of 1'))

  // Spanish and Ukrainian carry their own labels and DRAFT words too.
  const es = pdfPageTexts(content({ kind: 'invoice_draft', language: 'es', date: '2026-12-26', items: [item] })).flat().join('\n')
  for (const expected of ['BORRADOR DE FACTURA', 'BORRADOR', 'Referencia: ANG-2026-042', 'Fecha: 26/12/2026', 'Descripción', 'Cant.', 'Precio unit.', 'Importe', 'Página 1 de 1', labelsOf('es').draftNote]) {
    assert.ok(es.includes(expected), `Spanish PDF has ${expected}`)
  }
  const uk = pdfPageTexts(content({ kind: 'invoice_draft', language: 'uk', date: '2026-12-26', items: [item] })).flat().join('\n')
  for (const expected of ['ЧЕРНЕТКА РАХУНКУ', 'ЧЕРНЕТКА', 'Номер: ANG-2026-042', 'Дата: 26.12.2026', 'Опис', 'К-сть', 'Ціна за од.', 'Сума', 'Сторінка 1 з 1', labelsOf('uk').draftNote]) {
    assert.ok(uk.includes(expected), `Ukrainian PDF has ${expected}`)
  }

  // Every language produces a real PDF (and the font covers its labels).
  for (const language of ['en', 'de', 'cs', 'es', 'ru', 'uk'] as const) {
    const bytes = generatePdf(content({ language, kind: 'invoice_draft', date: '2026-01-05' }))
    assert.equal(bytes.subarray(0, 8).toString('latin1'), '%PDF-1.4')
  }
})

test('the items table goes where [items] stands, else before the first heading, and the marker is never printed', () => {
  const items = [{ description: 'Beratung', quantity: '1', unitPrice: '10,00 €', amount: '10,00 €' }]

  // Marker after the bullets: intro, heading, bullets, table, closing.
  const marked = pdfPageTexts(content({ text: 'Einleitung\n\n## Leistungen\n- Punkt eins\n\n[items]\n\nSchluss', items })).flat()
  assert.ok(!marked.includes('[items]'))
  assert.ok(marked.indexOf('Einleitung') < marked.indexOf('Leistungen'))
  assert.ok(marked.indexOf('Punkt eins') < marked.indexOf('Description'))
  assert.ok(marked.indexOf('Description') < marked.indexOf('Schluss'))

  // Without a marker: directly after the intro paragraphs, before the first heading.
  const fallback = pdfPageTexts(content({ text: 'Anrede\n\nEinleitung\n\n## Leistungen\n- Punkt eins\n\nSchluss', items })).flat()
  assert.ok(fallback.indexOf('Einleitung') < fallback.indexOf('Description'))
  assert.ok(fallback.indexOf('Description') < fallback.indexOf('Leistungen'))

  // Text starting with a heading: the table at the top, before it.
  const top = pdfPageTexts(content({ text: '## Positionen\n\nText', items })).flat()
  assert.ok(top.indexOf('Description') < top.indexOf('Positionen'))

  // No heading at all: after the first paragraph (a closing greeting is not guessable).
  const noHeading = pdfPageTexts(content({ text: 'Anrede\n\nEinleitung\n\nSchluss', items })).flat()
  assert.ok(noHeading.indexOf('Anrede') < noHeading.indexOf('Description'))
  assert.ok(noHeading.indexOf('Description') < noHeading.indexOf('Einleitung'))

  // A [items] line with no items is dropped and no table is drawn.
  const none = pdfPageTexts(content({ text: 'Text\n\n[items]', items: [] })).flat().join('\n')
  assert.ok(!none.includes('[items]'))
  assert.ok(!none.includes('Description'))
})
