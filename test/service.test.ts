import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { DocumentError } from '../plugins/documents/errors.ts'
import { pdfPageTexts } from '../plugins/documents/pdf.ts'
import { DocumentService, type DocumentDetailView, type DocumentWriteView } from '../plugins/documents/service.ts'
import type { SharedFilePut, SharedFilesClient } from '../plugins/documents/shared-files.ts'
import { ACCENTS, operationInput, removeHome, sampleInput, scratchHome } from './support.ts'

async function withService(
  run: (service: DocumentService, home: string, clock: { now: Date }) => Promise<void>,
  sharedFiles?: SharedFilesClient,
): Promise<void> {
  const home = await scratchHome('service-')
  const clock = { now: new Date('2026-12-26T09:00:00.000Z') }
  const service = new DocumentService({ home, clock: () => new Date(clock.now.getTime()), sharedFiles })
  try {
    await run(service, home, clock)
  } finally {
    await removeHome(home)
  }
}

const advance = (clock: { now: Date }, minutes = 1): void => {
  clock.now = new Date(clock.now.getTime() + minutes * 60_000)
}

const rejectsWith = async (promise: Promise<unknown> | (() => unknown), check: (error: DocumentError) => void): Promise<void> => {
  let caught: unknown
  try {
    await (typeof promise === 'function' ? promise() : promise)
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof DocumentError, `expected DocumentError, got ${String(caught)}`)
  check(caught)
}

test('create returns the document and file references, never the file bytes', () =>
  withService(async (service, home) => {
    const created = await service.create(operationInput(sampleInput({ formats: ['pdf', 'docx'] })))
    assert.match(created.id, /^doc_[a-f0-9]{12}$/)
    assert.equal(created.version, 1)
    assert.equal(created.language, 'de')
    assert.equal(created.is_draft, false)
    assert.equal(created.title, sampleInput().title)
    assert.deepEqual(created.formats, ['pdf', 'docx'])
    assert.equal(created.files.length, 2)
    const pdf = created.files.find((file) => file.format === 'pdf')
    const docx = created.files.find((file) => file.format === 'docx')
    assert.ok(pdf !== undefined && docx !== undefined)
    assert.equal(pdf.mime, 'application/pdf')
    assert.equal(docx.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    assert.equal(pdf.ref, `document:${created.id}@1:pdf`)
    assert.equal(pdf.download_path, `/documents/${created.id}/files/pdf?version=1`)
    assert.match(pdf.filename, /^angebot-fuer-herrn-novak-[a-f0-9]{6}\.pdf$/)
    assert.match(docx.filename, /\.docx$/)

    const answer = JSON.stringify(created)
    assert.ok(answer.length < 2500, `the answer is small (${String(answer.length)} chars)`)
    assert.ok(!answer.includes('%PDF'))
    assert.ok(!answer.includes('PK\\u0003'))

    const downloaded = service.download(created.id, 'pdf')
    assert.ok(downloaded !== undefined)
    assert.equal(downloaded.filename, pdf.filename)
    assert.equal(downloaded.bytes.length, pdf.size)
    assert.equal(downloaded.bytes.subarray(0, 8).toString('latin1'), '%PDF-1.4')
    const docxBytes = service.download(created.id, 'docx')
    assert.ok(docxBytes !== undefined)
    assert.equal(docxBytes.bytes.subarray(0, 4).toString('latin1'), 'PK\u0003\u0004')
    assert.equal(docxBytes.bytes.length, docx.size)
    // The files are in the app's own home, under files/<id>/v<version>.<format>.
    assert.ok(existsSync(join(home, 'documents', 'files', created.id, 'v1.pdf')))
    assert.ok(existsSync(join(home, 'documents', 'files', created.id, 'v1.docx')))
    assert.equal(readdirSync(join(home, 'documents', 'files', created.id)).length, 2)
  }))

test('list searches title, text, parties, reference and items, ignores accents and case, and orders by last change', () =>
  withService(async (service, _home, clock) => {
    const first = await service.create({ title: 'Příšerně žluťoučký kůň', kind: 'letter', text: 'Tschechischer Brief mit ř a ě', recipient: 'Praha' })
    advance(clock)
    const second = await service.create({ title: 'Angebot Novák', kind: 'offer', text: 'Grüße aus München', reference: 'ANG-7', items: [{ description: 'Monitor 27 Zoll', amount: '199,00 €' }] })
    advance(clock)
    const third = await service.create({ title: 'Письмо', kind: 'meeting_notes', text: 'Съешь ещё этих булок' })

    const all = service.list({})
    assert.equal(all.total, 3)
    assert.deepEqual(all.documents.map((document) => document.id), [third.id, second.id, first.id])
    assert.equal(all.documents[0]?.title, 'Письмо')
    assert.equal(all.documents[1]?.is_draft, false)
    assert.equal('text' in (all.documents[0] ?? {}), false, 'the list does not carry bodies')

    assert.deepEqual(service.list({ query: 'priserne' }).documents.map((document) => document.id), [first.id])
    assert.deepEqual(service.list({ query: 'příšerně' }).documents.map((document) => document.id), [first.id])
    assert.deepEqual(service.list({ query: 'monitor 27' }).documents.map((document) => document.id), [second.id])
    assert.deepEqual(service.list({ query: 'ang-7' }).documents.map((document) => document.id), [second.id])
    assert.deepEqual(service.list({ query: 'булок' }).documents.map((document) => document.id), [third.id])
    assert.deepEqual(service.list({ query: 'gibt es nicht' }).documents, [])

    const cut = service.list({ limit: 2 })
    assert.equal(cut.total, 3)
    assert.equal(cut.documents.length, 2)
    assert.match(cut.message ?? '', /Showing the first 2 of 3 documents/)
    assert.equal(service.list({ limit: 2 }).documents[0]?.id, third.id)
    await rejectsWith(() => service.list({ limit: 0 }), (error) => assert.match(error.message, /limit must be a whole number/))
  }))

test('update saves a new version, keeps every older version and its files, and reads either back', () =>
  withService(async (service, _home, clock) => {
    const created = await service.create(operationInput(sampleInput({ formats: ['pdf', 'docx'] })))
    const v1Pdf = service.download(created.id, 'pdf', 1)?.bytes
    const v1Docx = service.download(created.id, 'docx', 1)?.bytes
    assert.ok(v1Pdf !== undefined && v1Docx !== undefined)
    advance(clock, 5)

    const updated = await service.update({
      id: created.id,
      title: 'Angebot für Herrn Novák, überarbeitet',
      text: 'Sehr geehrter Herr Novák,\n\nneuer Text mit Grüßen und Съешь.',
      expected_version: 1,
    })
    assert.equal(updated.version, 2)
    assert.equal(updated.previous_version, 1)
    assert.equal(updated.title, 'Angebot für Herrn Novák, überarbeitet')
    assert.equal(updated.created_at, created.created_at)
    assert.notEqual(updated.updated_at, created.updated_at)
    assert.equal(updated.files.length, 2)
    assert.ok(updated.files.every((file) => file.version === 2 && file.ref.startsWith(`document:${created.id}@2:`)))

    // Old files still exist, unchanged, and are downloadable by version.
    assert.deepEqual(service.download(created.id, 'pdf', 1)?.bytes, v1Pdf)
    assert.deepEqual(service.download(created.id, 'docx', 1)?.bytes, v1Docx)
    const v2Pdf = service.download(created.id, 'pdf')
    assert.ok(v2Pdf !== undefined)
    assert.notDeepEqual(v2Pdf.bytes, v1Pdf)
    assert.equal(v2Pdf.bytes.length, updated.files.find((file) => file.format === 'pdf')?.size)

    const current = service.read({ id: created.id })
    assert.equal(current.version, 2)
    assert.equal(current.current_version, 2)
    assert.match(current.text, /neuer Text mit Grüßen und Съешь/)
    assert.deepEqual(current.versions.map((version) => [version.version, version.current]), [[2, true], [1, false]])
    assert.ok(current.files.every((file) => file.version === 2))

    const old = service.read({ id: created.id, version: 1 })
    assert.equal(old.version, 1)
    assert.equal(old.current_version, 2)
    assert.equal(old.title, created.title)
    assert.equal(old.text, sampleInput().text)
    assert.equal(old.files[0]?.version, 1)
    assert.match(old.files[0]?.ref ?? '', new RegExp(`^document:${created.id}@1:`))

    await rejectsWith(async () => service.read({ id: created.id, version: 99 }), (error) => {
      assert.equal(error.status, 404)
      assert.match(error.message, /has no version 99/)
    })
    await rejectsWith(async () => service.read({ id: 'doc_ffffffffffff' }), (error) => {
      assert.equal(error.status, 404)
      assert.match(error.message, /There is no document with id/)
    })
  }))

test('a change to the format only writes the new formats in the new version', () =>
  withService(async (service) => {
    const created = await service.create({ title: 'Nur PDF zuerst', kind: 'letter', text: 'Hallo' })
    assert.deepEqual(created.formats, ['pdf'])
    const updated = await service.update({ id: created.id, format: 'docx' })
    assert.deepEqual(updated.formats, ['docx'])
    assert.deepEqual(updated.files.map((file) => file.format), ['docx'])
    assert.ok(service.download(created.id, 'pdf', 1) !== undefined, 'the old PDF version is kept')
    assert.equal(service.download(created.id, 'pdf', 2), undefined)
    const old = service.read({ id: created.id, version: 1 })
    assert.deepEqual(old.files.map((file) => file.format), ['pdf'])
  }))

test('a stale expected_version is refused and changes nothing; concurrent updates let exactly one win', () =>
  withService(async (service) => {
    const created = await service.create({ title: 'Konflikt', kind: 'letter', text: 'Text eins' })
    await rejectsWith(async () => service.update({ id: created.id, title: 'Zu früh', expected_version: 2 }), (error) => {
      assert.equal(error.code, 'conflict')
      assert.equal(error.status, 409)
      assert.match(error.message, /at version 1, not version 2/)
    })
    assert.equal(service.read({ id: created.id }).title, 'Konflikt')
    assert.equal(service.read({ id: created.id }).current_version, 1)

    const results = await Promise.allSettled([
      service.update({ id: created.id, text: 'Erste Fassung', expected_version: 1 }),
      service.update({ id: created.id, text: 'Zweite Fassung', expected_version: 1 }),
    ])
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    assert.equal(fulfilled.length, 1)
    assert.equal(rejected.length, 1)
    const failure = (rejected[0] as PromiseRejectedResult).reason as DocumentError
    assert.equal(failure.code, 'conflict')
    assert.equal(service.read({ id: created.id }).current_version, 2)
  }))

test('delete needs confirm: true, removes the document and its versions, and is refused otherwise', () =>
  withService(async (service, home, clock) => {
    const created = await service.create({ title: 'Weg damit', kind: 'letter', text: 'Kurz' })
    await service.update({ id: created.id, text: 'Zweite Fassung' })
    advance(clock)

    for (const input of [{ id: created.id }, { id: created.id, confirm: false }]) {
      await rejectsWith(async () => service.delete(input), (error) => {
        assert.equal(error.code, 'confirm_required')
        assert.match(error.message, /needs confirmation/)
        assert.match(error.message, /confirm: true/)
      })
      assert.equal(service.list({}).total, 1)
      assert.ok(service.download(created.id, 'pdf') !== undefined)
    }

    const deleted = await service.delete({ id: created.id, confirm: true })
    assert.deepEqual(deleted, { deleted: true, id: created.id, title: 'Weg damit', versions: 2 })
    assert.equal(service.list({}).total, 0)
    assert.equal(service.download(created.id, 'pdf'), undefined)
    assert.equal(service.detail(created.id), undefined)
    assert.equal(existsSync(join(home, 'documents', 'files', created.id)), false)
    await rejectsWith(async () => service.delete({ id: created.id, confirm: true }), (error) => assert.equal(error.status, 404))
  }))

test('an invoice draft is always flagged draft with a note; no amounts are computed', () =>
  withService(async (service) => {
    const draft = await service.create({
      title: 'Rechnung 2026-7',
      kind: 'invoice_draft',
      format: 'both',
      text: 'Sehr geehrte Damen und Herren,\n\n## Positionen\n- wie besprochen',
      items: [
        { description: 'Beratung', quantity: '5 h', unit_price: '95,00 €', amount: '475,00 €' },
        { description: 'Montage', quantity: '1', unit_price: '850,00 €', amount: '850,00 €' },
      ],
    })
    assert.equal(draft.kind, 'invoice_draft')
    assert.equal(draft.is_draft, true)
    assert.match(draft.note ?? '', /DRAFT/)
    assert.match(draft.note ?? '', /No amounts or tax were calculated/)
    const answer = JSON.stringify(draft)
    assert.doesNotMatch(answer, /1\.325,00|1,325/)
    const detail = service.read({ id: draft.id })
    assert.equal(detail.is_draft, true)
    assert.deepEqual(detail.items.map((item) => item.amount), ['475,00 €', '850,00 €'])
    const listed = service.list({})
    assert.equal(listed.documents[0]?.is_draft, true)

    // The produced PDF really says DRAFT, and a changed kind removes the mark in the next version.
    const pdf = service.download(draft.id, 'pdf')
    assert.ok(pdf !== undefined)
    const text = pdfPageTexts({
      title: detail.title,
      kind: 'invoice_draft',
      language: 'en',
      formats: ['pdf'],
      recipient: detail.recipient,
      sender: detail.sender,
      reference: detail.reference,
      date: detail.date,
      text: detail.text,
      items: detail.items.map((item) => ({ description: item.description, quantity: item.quantity, unitPrice: item.unit_price, amount: item.amount })),
    }).flat().join('\n')
    assert.match(text, /DRAFT/)
    const changed = await service.update({ id: draft.id, kind: 'letter' })
    assert.equal(changed.is_draft, false)
    assert.equal('note' in changed, false)
  }))

test('broken and huge input is refused before anything is saved', () =>
  withService(async (service) => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ title: 'x'.repeat(201), kind: 'letter', text: 'ok' }, /title is longer than 200/],
      [{ title: 'T', kind: 'letter', text: 'x'.repeat(20001) }, /text is longer than 20000/],
      [{ title: 'T', kind: 'letter', text: Array.from({ length: 1001 }, () => 'a').join('\n') }, /more than 1000 lines/],
      [{ title: 'T', kind: 'nope', text: 'ok' }, /kind must be one of/],
      [{ title: 'T', kind: 'letter', text: 'ok', format: 'png' }, /format must be pdf, docx or both/],
      [{ title: 'T', kind: 'letter', text: 'ok', date: '2026-02-30' }, /not a day of the calendar/],
      [{ title: 'T', kind: 'letter', text: 'ok', items: Array.from({ length: 51 }, () => ({ description: 'x' })) }, /at most 50/],
      [{ title: 'T', kind: 'letter', text: 'ok', unknown: true }, /Unknown field "unknown"/],
      [{ title: 'T', kind: 'letter', text: 'ok', format: 'pdf', recipient: 'x'.repeat(601) }, /recipient is longer than 600/],
    ]
    for (const [input, pattern] of cases) {
      await rejectsWith(async () => service.create(input), (error) => {
        assert.equal(error.code, 'bad_input')
        assert.match(error.message, pattern)
      })
    }
    assert.equal(service.list({}).total, 0)

    // The PDF font has no Chinese glyphs; DOCX does, so the same text works as docx only.
    const chinese = { title: 'Chinese', kind: 'letter', text: '你好世界', format: 'pdf' }
    await rejectsWith(async () => service.create(chinese), (error) => {
      assert.match(error.message, /PDF font \(DejaVu Sans\) cannot draw/)
      assert.match(error.message, /format docx/)
    })
    assert.equal(service.list({}).total, 0)
    const docxOnly = await service.create({ ...chinese, format: 'docx' })
    assert.equal(docxOnly.files.length, 1)
    assert.equal(docxOnly.files[0]?.format, 'docx')
    assert.match(docxOnly.files[0]?.filename ?? '', /\.docx$/)
  }))

test('hostile titles never become paths: the stored file names stay inside the app home', () =>
  withService(async (service, home) => {
    const created = await service.create({ title: '../../etc/passwd', kind: 'letter', text: 'Harmlos' })
    const file = created.files[0]
    assert.ok(file !== undefined)
    assert.match(file.filename, /^etc-passwd-[a-f0-9]{6}\.pdf$/)
    assert.ok(!file.filename.includes('/') && !file.filename.includes('..'))
    assert.ok(existsSync(join(home, 'documents', 'files', created.id, 'v1.pdf')))
    assert.equal(service.download(created.id, '../passwd'), undefined)
    assert.equal(service.download('../../etc', 'pdf'), undefined)

    const cyrillic = await service.create({ title: 'Договор № 5 für Herrn Novák', kind: 'offer', text: ACCENTS.russian, format: 'pdf' })
    const cyrillicFile = cyrillic.files[0]
    assert.ok(cyrillicFile !== undefined)
    assert.match(cyrillicFile.filename, /^dogovor-5-fuer-herrn-novak-[a-f0-9]{6}\.pdf$/)
  }))

test('in a box the files go to the project shared files first and the answer carries their file reference', async () => {
  const uploads: SharedFilePut[] = []
  const sharedFiles: SharedFilesClient = {
    async put(input) {
      uploads.push(input)
      return { ref: `file:00000000-0000-4000-8000-00000000000${String(uploads.length)}`, path: input.path, version: 1 }
    },
  }
  await withService(async (service, home) => {
    const created = await service.create(operationInput(sampleInput({ formats: ['pdf', 'docx'] })))
    assert.equal(uploads.length, 2)
    assert.equal(created.files[0]?.ref, 'file:00000000-0000-4000-8000-000000000001')
    assert.equal(created.files[1]?.ref, 'file:00000000-0000-4000-8000-000000000002')
    assert.equal(uploads[0]?.path, created.files[0]?.filename)
    assert.equal(uploads[0]?.contentType, 'application/pdf')
    assert.deepEqual(uploads[0]?.bytes, service.download(created.id, 'pdf')?.bytes)
    assert.deepEqual(uploads[1]?.bytes, service.download(created.id, 'docx')?.bytes)

    const updated = await service.update({ id: created.id, text: 'Zweite Fassung' })
    assert.equal(uploads.length, 4)
    assert.equal(updated.files[0]?.ref, 'file:00000000-0000-4000-8000-000000000003')
    assert.equal(uploads[2]?.path, uploads[0]?.path, 'same title keeps the same file path (a new version there)')
    assert.ok(existsSync(join(home, 'documents', 'files', created.id, 'v2.pdf')))
  }, sharedFiles)
})

test('when the shared files refuse, the document is not saved anywhere', async () => {
  const failing: SharedFilesClient = {
    async put() {
      throw new Error('The project shared files answered 503 (storage busy)')
    },
  }
  await withService(async (service, home) => {
    await rejectsWith(async () => service.create(operationInput(sampleInput())), (error) => {
      assert.equal(error.code, 'shared_files_failed')
      assert.match(error.message, /The document was not saved/)
      assert.match(error.message, /storage busy/)
    })
    assert.equal(service.list({}).total, 0)
    assert.equal(existsSync(join(home, 'documents', 'files')), false)
  }, failing)
})

test('the detail and summary helpers back the page and 404 on unknown or out-of-range versions', () =>
  withService(async (service) => {
    const created = await service.create({ title: 'Seite', kind: 'offer', text: 'Text', items: [{ description: 'A', quantity: '1', unit_price: '2 €', amount: '2 €' }] })
    const detail = service.detail(created.id) as (DocumentDetailView & { record: unknown }) | undefined
    assert.ok(detail !== undefined)
    assert.equal(detail.title, 'Seite')
    assert.equal(detail.items[0]?.unit_price, '2 €')
    assert.equal(service.detail(created.id, 1)?.version, 1)
    assert.equal(service.detail(created.id, 0), undefined)
    assert.equal(service.detail(created.id, 2), undefined)
    assert.equal(service.detail('doc_nope'), undefined)
    assert.equal(service.summary(created.id)?.title, 'Seite')
    assert.equal(service.formatName(created.id), 'pdf')
    assert.deepEqual(service.search('text').map((item) => item.id), [created.id])
    const view: DocumentWriteView = created
    assert.equal(view.files[0]?.sha256.length, 64)
  }))

test('the language is stored with each version, changes on update, and localizes the draft note and kind search', () =>
  withService(async (service) => {
    const created = await service.create({ title: 'Preisliste für Herrn Novák', kind: 'offer', language: 'de', format: 'both', text: 'Hallo', date: '2026-12-26' })
    assert.equal(created.language, 'de')
    assert.equal(service.read({ id: created.id }).language, 'de')
    assert.equal(service.list({}).documents[0]?.language, 'de')
    // The search finds the kind names of the document's language and the English ones.
    assert.equal(service.list({ query: 'angebot' }).total, 1)
    assert.equal(service.list({ query: 'offer' }).total, 1)

    const updated = await service.update({ id: created.id, language: 'cs' })
    assert.equal(updated.language, 'cs')
    assert.equal(service.read({ id: created.id }).language, 'cs')
    assert.equal(service.read({ id: created.id, version: 1 }).language, 'de')
    assert.equal(service.list({ query: 'nabídka' }).total, 1)
    assert.equal(service.list({ query: 'angebot' }).total, 0)

    const draft = await service.create({ title: 'Návrh', kind: 'invoice_draft', language: 'cs', text: 'Text' })
    assert.equal(draft.is_draft, true)
    assert.match(draft.note ?? '', /NÁVRH/)
    assert.match(draft.note ?? '', /částky/)
    assert.doesNotMatch(draft.note ?? '', /DRAFT invoice/)
    const germanDraft = await service.create({ title: 'Entwurf', kind: 'invoice_draft', language: 'de', text: 'Text' })
    assert.match(germanDraft.note ?? '', /ENTWURF/)
    assert.match(germanDraft.note ?? '', /Steuern/)
  }))
