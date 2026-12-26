import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DocumentError } from '../plugins/documents/errors.ts'
import {
  filenameFor,
  formatOf,
  layoutBlocks,
  parseFormat,
  parseLanguage,
  parseText,
  slugify,
  validateCreate,
  validateDeleteInput,
  validateListInput,
  validateReadInput,
  validateUpdate,
} from '../plugins/documents/model.ts'
import { ACCENTS, operationInput, sampleInput } from './support.ts'

const bad = (fn: () => unknown, pattern: RegExp): void => {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof DocumentError, `expected a DocumentError, got ${String(error)}`)
    assert.equal(error.code, 'bad_input')
    assert.match(error.message, pattern)
    return true
  })
}

test('parseText reads headings, bullets and paragraphs; markers only count at the start of a line', () => {
  const blocks = parseText('Hello\nworld\n\n## Section one\n- first item\n- second item\nplain ## not a heading\n\n- lone bullet\nAfter')
  assert.deepEqual(blocks, [
    { type: 'paragraph', lines: ['Hello', 'world'] },
    { type: 'heading', text: 'Section one' },
    { type: 'bullets', items: ['first item', 'second item'] },
    { type: 'paragraph', lines: ['plain ## not a heading'] },
    { type: 'bullets', items: ['lone bullet'] },
    { type: 'paragraph', lines: ['After'] },
  ])
  assert.deepEqual(parseText('##NoSpace'), [{ type: 'heading', text: 'NoSpace' }])
  assert.deepEqual(parseText('a\n-\nb'), [{ type: 'paragraph', lines: ['a', '-', 'b'] }])
  // A line [items] is the marker where the items table belongs, never printed text.
  assert.deepEqual(parseText('Intro\n\n[items]\n\n## Next'), [
    { type: 'paragraph', lines: ['Intro'] },
    { type: 'items' },
    { type: 'heading', text: 'Next' },
  ])
  assert.deepEqual(parseText('A [items] inside a line stays text'), [{ type: 'paragraph', lines: ['A [items] inside a line stays text'] }])
})

test('layoutBlocks puts the items table where [items] stands, else before the first heading, else after the first paragraph', () => {
  const marker = 'Einleitung\n\n## Leistungen\n- Punkt\n\n[items]\n\nSchluss'
  assert.deepEqual(layoutBlocks(marker, true), [
    { type: 'paragraph', lines: ['Einleitung'] },
    { type: 'heading', text: 'Leistungen' },
    { type: 'bullets', items: ['Punkt'] },
    { type: 'items' },
    { type: 'paragraph', lines: ['Schluss'] },
  ])
  // A second [items] line is dropped; without items every marker is dropped and no table appears.
  assert.deepEqual(layoutBlocks('[items]\n\nText\n\n[items]', true), [{ type: 'items' }, { type: 'paragraph', lines: ['Text'] }])
  assert.deepEqual(layoutBlocks(marker, false), [
    { type: 'paragraph', lines: ['Einleitung'] },
    { type: 'heading', text: 'Leistungen' },
    { type: 'bullets', items: ['Punkt'] },
    { type: 'paragraph', lines: ['Schluss'] },
  ])

  // No marker: directly after the intro paragraphs, before the first heading.
  const headingText = 'Sehr geehrter Herr Novák,\n\nvielen Dank für Ihre Anfrage.\n\n## Leistungen\n- Beratung\n\nMit freundlichen Grüßen'
  assert.deepEqual(layoutBlocks(headingText, true), [
    { type: 'paragraph', lines: ['Sehr geehrter Herr Novák,'] },
    { type: 'paragraph', lines: ['vielen Dank für Ihre Anfrage.'] },
    { type: 'items' },
    { type: 'heading', text: 'Leistungen' },
    { type: 'bullets', items: ['Beratung'] },
    { type: 'paragraph', lines: ['Mit freundlichen Grüßen'] },
  ])
  // Text that starts with a heading gets the table at the top, before it.
  assert.deepEqual(layoutBlocks('## Positionen\n\nText', true), [{ type: 'items' }, { type: 'heading', text: 'Positionen' }, { type: 'paragraph', lines: ['Text'] }])
  // No heading at all: after the first paragraph (a closing greeting is not guessable).
  assert.deepEqual(layoutBlocks('Anrede\n\nEinleitung\n\nGruß', true), [
    { type: 'paragraph', lines: ['Anrede'] },
    { type: 'items' },
    { type: 'paragraph', lines: ['Einleitung'] },
    { type: 'paragraph', lines: ['Gruß'] },
  ])
  assert.deepEqual(layoutBlocks('', true), [{ type: 'items' }])
  assert.deepEqual(layoutBlocks('Nur Text', true), [{ type: 'paragraph', lines: ['Nur Text'] }, { type: 'items' }])
})

test('the language defaults to English, accepts the six languages and refuses others', () => {
  assert.equal(parseLanguage(undefined), 'en')
  for (const language of ['en', 'de', 'cs', 'es', 'ru', 'uk']) assert.equal(parseLanguage(language), language)
  assert.throws(() => parseLanguage('fr'), /language must be one of en, de, cs, es, ru, uk/)
  assert.throws(() => parseLanguage(7), /language must be one of/)
})

test('validateCreate accepts a full document and normalises line endings, tabs and formats', () => {
  const input = validateCreate({
    ...operationInput(sampleInput()),
    format: 'both',
    text: 'Line one\r\n\tLine two\rLine three',
  })
  assert.deepEqual(input.formats, ['pdf', 'docx'])
  assert.equal(formatOf(input.formats), 'both')
  assert.equal(input.text, 'Line one\n  Line two\nLine three')
  assert.equal(input.items.length, 2)
  assert.deepEqual(input.items[0], { description: 'Beratung und Planung', quantity: '5 h', unitPrice: '95,00 €', amount: '475,00 €' })
  // Format is optional and defaults to PDF; language is optional and defaults to English; both are stored.
  assert.deepEqual(validateCreate({ title: 'T', kind: 'letter', text: 'Body' }).formats, ['pdf'])
  assert.equal(validateCreate({ title: 'T', kind: 'letter', text: 'Body' }).language, 'en')
  assert.equal(validateCreate({ title: 'T', kind: 'letter', text: 'Body', language: 'de' }).language, 'de')
  assert.equal(validateCreate({ ...operationInput(sampleInput()), language: 'uk' }).language, 'uk')
  assert.deepEqual(parseFormat('docx'), ['docx'])
  assert.equal(formatOf(['docx']), 'docx')
  assert.equal(formatOf(['pdf']), 'pdf')
})

test('validateCreate refuses broken input with plain sentences', () => {
  const base = operationInput(sampleInput())
  bad(() => validateCreate(null), /Send a JSON object/)
  bad(() => validateCreate([]), /Send a JSON object/)
  bad(() => validateCreate({ ...base, extra: 1 }), /Unknown field "extra"/)
  bad(() => validateCreate({ ...base, title: undefined }), /title is required/)
  bad(() => validateCreate({ ...base, kind: undefined }), /kind is required/)
  bad(() => validateCreate({ ...base, text: undefined }), /text is required/)
  bad(() => validateCreate({ ...base, title: '   ' }), /title is required/)
  bad(() => validateCreate({ ...base, title: 'x'.repeat(201) }), /title is longer than 200/)
  bad(() => validateCreate({ ...base, title: 'Zwei\nZeilen' }), /title must be one line/)
  bad(() => validateCreate({ ...base, title: 42 }), /title must be text/)
  bad(() => validateCreate({ ...base, kind: 'invoice' }), /kind must be one of letter, offer, invoice_draft, meeting_notes/)
  bad(() => validateCreate({ ...base, format: 'png' }), /format must be pdf, docx or both/)
  bad(() => validateCreate({ ...base, language: 'fr' }), /language must be one of en, de, cs, es, ru, uk/)
  bad(() => validateCreate({ ...base, language: 'EN' }), /language must be one of/)
  bad(() => validateCreate({ ...base, text: '   ' }), /text is required/)
  bad(() => validateCreate({ ...base, text: 'x'.repeat(20001) }), /text is longer than 20000/)
  bad(() => validateCreate({ ...base, text: Array.from({ length: 1001 }, () => 'a').join('\n') }), /more than 1000 lines/)
  bad(() => validateCreate({ ...base, text: 'bad\u0000char' }), /control characters/)
  bad(() => validateCreate({ ...base, recipient: 'x'.repeat(601) }), /recipient is longer than 600/)
  bad(() => validateCreate({ ...base, sender: 'x'.repeat(601) }), /sender is longer than 600/)
  bad(() => validateCreate({ ...base, reference: 'x'.repeat(121) }), /reference is longer than 120/)
  bad(() => validateCreate({ ...base, reference: 'a\nb' }), /reference must be one line/)
  bad(() => validateCreate({ ...base, date: '26.12.2026' }), /date must be a real date written as YYYY-MM-DD/)
  bad(() => validateCreate({ ...base, date: '2026-02-30' }), /not a day of the calendar/)
  bad(() => validateCreate({ ...base, items: 'none' }), /items must be a list/)
  bad(() => validateCreate({ ...base, items: Array.from({ length: 51 }, () => ({ description: 'Thing' })) }), /at most 50/)
  bad(() => validateCreate({ ...base, items: [{ description: '' }] }), /items\[0\]\.description is required/)
  bad(() => validateCreate({ ...base, items: [{ description: 'Thing', quantity: 'x'.repeat(41) }] }), /items\[0\]\.quantity is longer than 40/)
  bad(() => validateCreate({ ...base, items: [{ description: 'Thing', total: '5' }] }), /Unknown field "total"/)
  bad(() => validateCreate({ ...base, items: [null] }), /items\[0\] must be an object/)
})

test('ids, read, list, update and delete inputs have their own limits', () => {
  assert.deepEqual(validateReadInput({ id: 'doc_abc123' }), { id: 'doc_abc123' })
  assert.deepEqual(validateReadInput({ id: 'doc_abc123', version: 2 }), { id: 'doc_abc123', version: 2 })
  bad(() => validateReadInput({}), /id is required/)
  bad(() => validateReadInput({ id: 'x'.repeat(65) }), /id is longer/)
  bad(() => validateReadInput({ id: 'doc_1', version: 0 }), /version must be a whole number/)
  bad(() => validateReadInput({ id: 'doc_1', version: 1.5 }), /version must be a whole number/)
  bad(() => validateReadInput({ id: 'doc_1', extra: true }), /Unknown field "extra"/)

  assert.deepEqual(validateListInput({}), { query: '', limit: 50 })
  assert.deepEqual(validateListInput({ query: 'ano', limit: 100 }), { query: 'ano', limit: 100 })
  bad(() => validateListInput({ query: 'x'.repeat(101) }), /query is longer than 100/)
  bad(() => validateListInput({ limit: 0 }), /limit must be a whole number from 1 to 100/)
  bad(() => validateListInput({ limit: 101 }), /limit must be a whole number from 1 to 100/)

  const patch = validateUpdate({ id: 'doc_1', title: 'Neu', expected_version: 3, date: '', language: 'cs' })
  assert.equal(patch.id, 'doc_1')
  assert.equal(patch.expectedVersion, 3)
  assert.deepEqual(patch.patch, { title: 'Neu', language: 'cs', date: '' })
  bad(() => validateUpdate({ id: 'doc_1' }), /Give at least one field to change/)
  bad(() => validateUpdate({ title: 'Neu' }), /id is required/)
  bad(() => validateUpdate({ id: 'doc_1', expected_version: 0, title: 'x' }), /expected_version must be a whole number/)
  bad(() => validateUpdate({ id: 'doc_1', nope: 1 }), /Unknown field "nope"/)
  bad(() => validateUpdate({ id: 'doc_1', language: 'xx' }), /language must be one of/)

  assert.deepEqual(validateDeleteInput({ id: 'doc_1', confirm: true }), { id: 'doc_1', confirm: true })
  assert.deepEqual(validateDeleteInput({ id: 'doc_1' }), { id: 'doc_1', confirm: false })
  bad(() => validateDeleteInput({ id: 'doc_1', confirm: 'yes' }), /confirm must be true or false/)
})

test('slugify and filenameFor give safe file names for Czech, German, Russian and hostile titles', () => {
  assert.equal(slugify('Příšerně žluťoučký kůň'), 'priserne-zlutoucky-kun')
  assert.equal(slugify('Grüße aus München: Straße & Äpfel'), 'gruesse-aus-muenchen-strasse-aepfel')
  assert.equal(slugify('Съешь ещё этих булок'), 'sesh-esche-etikh-bulok')
  assert.equal(slugify('Договор № 5'), 'dogovor-5')
  assert.equal(slugify('../../etc/passwd'), 'etc-passwd')
  assert.equal(slugify('../../..'), 'document')
  assert.equal(slugify('   $$$   '), 'document')
  assert.ok(slugify('x'.repeat(200)).length <= 48)

  const id = 'doc_ab12cd34ef56'
  const name = filenameFor('../../etc/passwd', id, 'pdf')
  assert.equal(name, 'etc-passwd-ab12cd.pdf')
  assert.match(name, /^[a-z0-9.-]+$/)
  const czech = filenameFor('Příšerně žluťoučký kůň - DRAFT', id, 'docx')
  assert.equal(czech, 'priserne-zlutoucky-kun-draft-ab12cd.docx')
  for (const title of [ACCENTS.czech, ACCENTS.german, ACCENTS.russian]) {
    for (const format of ['pdf', 'docx'] as const) {
      const filename = filenameFor(title, id, format)
      assert.match(filename, /^[a-z0-9][a-z0-9-]*\.(pdf|docx)$/)
      assert.ok(!filename.includes('..'))
      assert.ok(filename.length <= 64)
    }
  }
})

