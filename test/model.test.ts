import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DocumentError } from '../plugins/documents/errors.ts'
import {
  filenameFor,
  formatOf,
  itemsToText,
  parseFormat,
  parseItemsText,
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
  // Format is optional and defaults to PDF.
  assert.deepEqual(validateCreate({ title: 'T', kind: 'letter', text: 'Body' }).formats, ['pdf'])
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

  const patch = validateUpdate({ id: 'doc_1', title: 'Neu', expected_version: 3, date: '' })
  assert.equal(patch.id, 'doc_1')
  assert.equal(patch.expectedVersion, 3)
  assert.deepEqual(patch.patch, { title: 'Neu', date: '' })
  bad(() => validateUpdate({ id: 'doc_1' }), /Give at least one field to change/)
  bad(() => validateUpdate({ title: 'Neu' }), /id is required/)
  bad(() => validateUpdate({ id: 'doc_1', expected_version: 0, title: 'x' }), /expected_version must be a whole number/)
  bad(() => validateUpdate({ id: 'doc_1', nope: 1 }), /Unknown field "nope"/)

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

test('itemsToText and parseItemsText round-trip one to four fields and refuse broken lines', () => {
  const items = [
    { description: 'Beratung', quantity: '5 h', unitPrice: '95,00 €', amount: '475,00 €' },
    { description: 'Nur Text', quantity: '', unitPrice: '', amount: '' },
    { description: 'Zwei Felder', quantity: '2', unitPrice: '', amount: '' },
  ]
  const text = itemsToText(items)
  assert.equal(text, 'Beratung | 5 h | 95,00 € | 475,00 €\nNur Text\nZwei Felder | 2')
  assert.deepEqual(parseItemsText(text), [
    { description: 'Beratung', quantity: '5 h', unit_price: '95,00 €', amount: '475,00 €' },
    { description: 'Nur Text', quantity: '', unit_price: '', amount: '' },
    { description: 'Zwei Felder', quantity: '2', unit_price: '', amount: '' },
  ])
  assert.deepEqual(parseItemsText('  \n\n'), [])
  bad(() => parseItemsText('a | b | c | d | e'), /Item line 1 has more than four parts/)
  bad(() => parseItemsText('\n| nur Betrag'), /Item line 2 needs a description/)
})
