import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadPdfBoldFont, loadPdfFont } from '../plugins/documents/font.ts'
import { allLabels, formatDocumentDate, labelsOf } from '../plugins/documents/i18n.ts'
import { LANGUAGES } from '../plugins/documents/model.ts'

test('every language has its own unmistakable DRAFT word, kind labels, table headings and page line', () => {
  assert.deepEqual([...LANGUAGES], ['en', 'de', 'cs', 'es', 'ru', 'uk'])
  const drafts: Record<string, string> = { en: 'DRAFT', de: 'ENTWURF', cs: 'NÁVRH', es: 'BORRADOR', ru: 'ЧЕРНОВИК', uk: 'ЧЕРНЕТКА' }
  for (const language of LANGUAGES) {
    const labels = labelsOf(language)
    assert.equal(labels.draftTitle, drafts[language], language)
    // The draft word stands in the note and is not the English word in another language.
    assert.ok(labels.draftNote.startsWith(labels.draftTitle), `${language} note starts with its draft word`)
    if (language !== 'en') assert.notEqual(labels.draftTitle, 'DRAFT')
    for (const kind of ['letter', 'offer', 'invoice_draft', 'meeting_notes'] as const) {
      assert.ok(labels.kind[kind].length > 0, `${language} kind label ${kind}`)
      assert.equal(labels.kind[kind], labels.kind[kind].toUpperCase(), `${language} kind label ${kind} is upper case`)
      assert.ok(labels.kindName[kind].length > 0, `${language} kind name ${kind}`)
    }
    assert.ok(labels.reference.length > 0 && labels.date.length > 0)
    for (const heading of [labels.table.description, labels.table.quantity, labels.table.unitPrice, labels.table.amount]) {
      assert.ok(heading.length > 0)
    }
    assert.match(labels.page(2, 5), /2.*5/)
    assert.ok(labels.answerNote.startsWith(labels.draftTitle) || labels.answerNote.includes(labels.draftTitle))
  }
  assert.equal(new Set(Object.values(drafts)).size, 6, 'all six draft words differ')
})

test('both bundled PDF fonts (regular and bold) cover every fixed word of all six languages', () => {
  const regular = loadPdfFont()
  const bold = loadPdfBoldFont()
  assert.notEqual(regular.bytes.length, bold.bytes.length, 'regular and bold are two different font files')
  assert.notEqual(regular.advance(regular.glyphOf(0x41)), bold.advance(bold.glyphOf(0x41)), 'the bold face has its own widths')
  const strings: string[] = []
  for (const labels of allLabels()) {
    strings.push(labels.languageName, labels.reference, labels.date, labels.draftTitle, labels.draftNote, labels.answerNote, labels.page(1, 10))
    strings.push(...Object.values(labels.kind), ...Object.values(labels.kindName), ...Object.values(labels.table))
  }
  for (const [name, font] of [['DejaVu Sans', regular], ['DejaVu Sans Bold', bold]] as const) {
    const missing: string[] = []
    for (const text of strings) {
      for (const char of text) {
        if (char === ' ' || char === '\n') continue
        if (font.glyphOf(char.codePointAt(0) ?? 0) === 0) missing.push(`${char} (U+${(char.codePointAt(0) ?? 0).toString(16)})`)
      }
    }
    assert.deepEqual([...new Set(missing)], [], `every label character has a glyph in ${name}`)
  }
})

test('the date is written the way each language writes it', () => {
  assert.equal(formatDocumentDate('2026-12-26', 'en'), '26 December 2026')
  assert.equal(formatDocumentDate('2026-01-05', 'en'), '5 January 2026')
  assert.equal(formatDocumentDate('2026-12-26', 'de'), '26.12.2026')
  assert.equal(formatDocumentDate('2026-01-05', 'de'), '05.01.2026')
  assert.equal(formatDocumentDate('2026-12-26', 'cs'), '26. 12. 2026')
  assert.equal(formatDocumentDate('2026-01-05', 'cs'), '5. 1. 2026')
  assert.equal(formatDocumentDate('2026-12-26', 'es'), '26/12/2026')
  assert.equal(formatDocumentDate('2026-01-05', 'es'), '05/01/2026')
  assert.equal(formatDocumentDate('2026-12-26', 'ru'), '26.12.2026')
  assert.equal(formatDocumentDate('2026-01-05', 'ru'), '05.01.2026')
  assert.equal(formatDocumentDate('2026-12-26', 'uk'), '26.12.2026')
  assert.equal(formatDocumentDate('', 'de'), '')
  assert.equal(formatDocumentDate('not-a-date', 'de'), 'not-a-date')
})
