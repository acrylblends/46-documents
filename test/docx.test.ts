import assert from 'node:assert/strict'
import { inflateRawSync } from 'node:zlib'
import { test } from 'node:test'
import { generateDocx } from '../plugins/documents/docx.ts'
import { DRAFT_NOTE, type DocumentContent } from '../plugins/documents/model.ts'
import { ACCENTS } from './support.ts'

const content = (overrides: Partial<DocumentContent> = {}): DocumentContent => ({
  title: 'Angebot für Herrn Novák',
  kind: 'offer',
  formats: ['docx'],
  recipient: 'Herrn Jan Novák\nDlouhá 12',
  sender: 'Muster GmbH\nStraße 17',
  reference: 'ANG-2026-042',
  date: '2026-12-26',
  text: 'Sehr geehrter Herr Novák,\n\n## Leistungen\n- Beratung\n- Lieferung\n\nMit freundlichen Grüßen',
  items: [],
  ...overrides,
})

/** Reads the entries of our own ZIP (stored local headers, deflate entries). */
function unzip(bytes: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  let at = 0
  while (at + 30 <= bytes.length && bytes.readUInt32LE(at) === 0x04034b50) {
    const method = bytes.readUInt16LE(at + 8)
    const compressedSize = bytes.readUInt32LE(at + 18)
    const size = bytes.readUInt32LE(at + 22)
    const nameLength = bytes.readUInt16LE(at + 26)
    const extraLength = bytes.readUInt16LE(at + 28)
    const name = bytes.toString('utf8', at + 30, at + 30 + nameLength)
    const start = at + 30 + nameLength + extraLength
    const raw = bytes.subarray(start, start + compressedSize)
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw)
    assert.equal(data.length, size, `size of ${name}`)
    files.set(name, data)
    at = start + compressedSize
  }
  return files
}

const xmlOf = (bytes: Buffer): string => {
  const entry = unzip(bytes).get('word/document.xml')
  assert.ok(entry !== undefined, 'word/document.xml exists')
  return entry.toString('utf8')
}

test('generateDocx writes a valid ZIP package with the required parts', () => {
  const bytes = generateDocx(content())
  assert.equal(bytes.subarray(0, 4).toString('latin1'), 'PK\u0003\u0004')
  const files = unzip(bytes)
  assert.deepEqual([...files.keys()].sort(), [
    '[Content_Types].xml',
    '_rels/.rels',
    'word/_rels/document.xml.rels',
    'word/document.xml',
    'word/styles.xml',
  ])
  assert.match(files.get('[Content_Types].xml')?.toString('utf8') ?? '', /wordprocessingml\.document\.main\+xml/)
  assert.match(files.get('_rels/.rels')?.toString('utf8') ?? '', /Target="word\/document\.xml"/)
  assert.match(files.get('word/_rels/document.xml.rels')?.toString('utf8') ?? '', /Target="styles\.xml"/)
  assert.match(files.get('word/styles.xml')?.toString('utf8') ?? '', /w:styleId="Title"[\s\S]*w:styleId="Heading1"/)
  const xml = xmlOf(bytes)
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>/)
  assert.match(xml, /<w:pgSz w:w="11906" w:h="16838"\/>/)
})

test('Czech, German and Russian letters are stored as their real Unicode characters', () => {
  const xml = xmlOf(generateDocx(content({ title: ACCENTS.czech, text: `${ACCENTS.czech}\n\n${ACCENTS.german}\n\n${ACCENTS.russian}` })))
  for (const text of [ACCENTS.czech, ACCENTS.german, ACCENTS.russian]) {
    assert.ok(xml.includes(text.split('\n')[0] ?? ''), 'full accented text is in document.xml')
  }
  for (const char of ['ř', 'ě', 'ů', 'ß', 'ü', 'Ё', 'Я', '€']) {
    assert.ok(xml.includes(char), `${char} is kept as UTF-8`)
  }
})

test('text from another box is XML-escaped data, never markup', () => {
  const hostile = `A <script>alert("x") & 'y'</script> "quoted" > ok`
  const xml = xmlOf(generateDocx(content({ title: hostile, text: hostile, items: [{ description: hostile, quantity: '1', unitPrice: '<b>', amount: '&' }] })))
  assert.ok(!xml.includes('<script>'), 'raw script markup never reaches the document')
  assert.ok(xml.includes('&lt;script&gt;alert(&quot;x&quot;) &amp; &apos;y&apos;&lt;/script&gt;'))
  assert.ok(xml.includes('&lt;b&gt;'))
  assert.ok(xml.includes('&amp;'))
})

test('headings, bullets, paragraphs and the items table are real Word structures', () => {
  const xml = xmlOf(
    generateDocx(
      content({
        text: 'First line\nsecond line of the same paragraph\n\n## Leistungen\n- Beratung\n- Lieferung',
        items: [
          { description: 'Beratung und Planung', quantity: '5 h', unitPrice: '95,00 €', amount: '475,00 €' },
          { description: 'Montage', quantity: '1', unitPrice: '850,00 €', amount: '850,00 €' },
        ],
      }),
    ),
  )
  assert.match(xml, /<w:pStyle w:val="Title"\/>/)
  assert.match(xml, /<w:pStyle w:val="Heading1"\/><\/w:pPr><w:r><w:t xml:space="preserve">Leistungen<\/w:t>/)
  assert.match(xml, /<w:t xml:space="preserve">First line<\/w:t><\/w:r><w:r><w:br\/><\/w:r><w:r><w:t xml:space="preserve">second line of the same paragraph<\/w:t>/)
  assert.match(xml, /<w:t xml:space="preserve">• Beratung<\/w:t>/)
  assert.match(xml, /<w:t xml:space="preserve">• Lieferung<\/w:t>/)
  assert.match(xml, /<w:tbl>/)
  assert.match(xml, /<w:t xml:space="preserve">Description<\/w:t>/)
  assert.match(xml, /<w:t xml:space="preserve">Beratung und Planung<\/w:t>/)
  assert.match(xml, /<w:t xml:space="preserve">475,00 €<\/w:t>/)
  assert.equal((xml.match(/<w:tr>/g) ?? []).length, 3, 'a header row and two item rows')
  assert.match(xml, /<w:jc w:val="right"\/>/)
})

test('an invoice draft is marked DRAFT in red at the top and bottom, and no totals are invented', () => {
  const xml = xmlOf(
    generateDocx(
      content({
        kind: 'invoice_draft',
        title: 'Rechnung 2026-7',
        items: [
          { description: 'Beratung', quantity: '5 h', unitPrice: '95,00 €', amount: '475,00 €' },
          { description: 'Montage', quantity: '1', unitPrice: '850,00 €', amount: '850,00 €' },
        ],
      }),
    ),
  )
  assert.ok(xml.includes('<w:color w:val="B42318"/><w:sz w:val="56"/><w:szCs w:val="56"/></w:rPr><w:t xml:space="preserve">DRAFT</w:t>'))
  assert.match(xml, /<w:t xml:space="preserve">INVOICE DRAFT<\/w:t>/)
  assert.ok(xml.includes(DRAFT_NOTE))
  const plain = xml.replace(/<[^>]+>/g, '|')
  assert.doesNotMatch(plain, /1\.325,00|1,325|Subtotal|Total|VAT|MwSt\.|USt\./)
})

test('a letter has no DRAFT mark; other Unicode (emoji, CJK) is stored as text in DOCX', () => {
  const letter = xmlOf(generateDocx(content({ kind: 'letter', title: 'Brief', text: 'Guten Tag' })))
  assert.doesNotMatch(letter, /DRAFT/)
  const unicode = xmlOf(generateDocx(content({ text: 'Hallo 中文 😀' })))
  assert.ok(unicode.includes('Hallo 中文 😀'))
})
