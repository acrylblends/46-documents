import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Acryl } from '@acryldev/blends'
import { createOperations } from '../plugins/documents/operations.ts'
import { withApp, withEnv } from './support.ts'

const SECRET = Buffer.from('0123456789abcdef'.repeat(2)).toString('base64')
const BOX_ID = '11111111-1111-4111-8111-111111111111'
const BOX_TOKEN = `wbx_box_${BOX_ID}_${'T'.repeat(43)}`
const TOKEN_NAME = 'DOCUMENTS_OPERATIONS_TOKEN'

interface Envelope {
  org: string
  callerBox?: string
  person?: string
  rule?: string
}

const ENVELOPE: Envelope = { org: 'org-1', callerBox: 'sales-desk', person: 'user-1', rule: 'rule-1' }

function sign(
  path: string,
  body: string,
  options: { callId?: string; timestamp?: number; env?: Envelope; secret?: string } = {},
): Record<string, string> {
  const envelope = options.env ?? ENVELOPE
  const callId = options.callId ?? `call-${randomUUID()}`
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000))
  const secretBytes = Buffer.from(options.secret ?? SECRET, 'base64')
  const key = createHmac('sha256', secretBytes).update('webboxes-broker-call-v1').digest()
  const lines = [
    'v1',
    callId,
    timestamp,
    'POST',
    path,
    createHash('sha256').update(body, 'utf8').digest('hex'),
    envelope.org,
    envelope.callerBox ?? '',
    envelope.person ?? '',
    envelope.rule ?? '',
  ].join('\n')
  const signature = createHmac('sha256', key).update(lines, 'utf8').digest('base64')
  const headers: Record<string, string> = {
    'webboxes-signature': `v1,${signature}`,
    'webboxes-timestamp': timestamp,
    'webboxes-call-id': callId,
    'webboxes-org': envelope.org,
  }
  if (envelope.callerBox !== undefined) headers['webboxes-caller-box'] = envelope.callerBox
  if (envelope.person !== undefined) headers['webboxes-person'] = envelope.person
  if (envelope.rule !== undefined) headers['webboxes-rule'] = envelope.rule
  return headers
}

test('outside a box the operations answer a matching operations token, refuse others, and refuse broken and huge input', async () => {
  await withApp(async (app) => {
    const post = (path: string, raw: string, headers: Record<string, string> = {}) =>
      app.root.router.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: raw })
    const auth = { authorization: 'Bearer test-documents-token' }

    // Without the token configured, even the right-looking header is refused.
    assert.equal((await post('/operations/documents.list', '{}', auth)).status, 401)

    await withEnv({ [TOKEN_NAME]: 'test-documents-token' }, async () => {
      assert.equal((await post('/operations/documents.list', '{}')).status, 401)
      assert.equal((await post('/operations/documents.list', '{}', { authorization: 'Bearer wrong-token' })).status, 401)
      const byHeader = await post('/operations/documents.list', '{}', { 'x-documents-operations-token': 'test-documents-token' })
      assert.equal(byHeader.status, 200)
      assert.deepEqual(await byHeader.json(), { total: 0, documents: [] })

      // An empty body is an empty input; broken JSON, a non-object body and an oversized body are refused with their status.
      assert.equal((await post('/operations/documents.list', '', auth)).status, 200)
      const broken = await post('/operations/documents.create', '{', auth)
      assert.equal(broken.status, 400)
      assert.deepEqual(await broken.json(), { error: 'bad_input', message: 'Send a JSON object body (at most 64000 characters).' })
      const array = await post('/operations/documents.create', '[]', auth)
      assert.equal(array.status, 400)
      assert.equal(((await array.json()) as { error: string }).error, 'bad_input')
      const huge = await post('/operations/documents.create', JSON.stringify({ title: 'T', kind: 'letter', text: 'x'.repeat(70_000) }), auth)
      assert.equal(huge.status, 413)
      assert.deepEqual(await huge.json(), { error: 'too_large', message: 'Send a JSON object body (at most 64000 characters).' })
      const missing = await post('/operations/documents.read', JSON.stringify({ id: 'doc_000000000000' }), auth)
      assert.equal(missing.status, 404)
      assert.equal(((await missing.json()) as { error: string }).error, 'not_found')
      const unknown = await post('/operations/documents.nope', '{}', auth)
      assert.equal(unknown.status, 404)
      assert.match(((await unknown.json()) as { message: string }).message, /has no operation "documents\.nope"/)
    })
  })
})

test('every operation works over HTTP: create, list, read, update, delete, with versions and file downloads', async () => {
  await withApp(async (app) => {
    const op = (name: string, body: Record<string, unknown> = {}) =>
      app.root.router.request(`/operations/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test-documents-token' },
        body: JSON.stringify(body),
      })
    await withEnv({ [TOKEN_NAME]: 'test-documents-token' }, async () => {
      // Create both formats with Czech, German and Russian letters.
      const createdResponse = await op('documents.create', {
        title: 'Angebot für Herrn Novák',
        kind: 'offer',
        format: 'both',
        text: 'Sehr geehrter Herr Novák,\n\n## Leistungen\n- Beratung mit Grüßen\n- Письмо\n\nMit freundlichen Grüßen',
        recipient: 'Herrn Jan Novák\nDlouhá 12\n110 00 Praha 1',
        sender: 'Muster GmbH\nStraße 17',
        reference: 'ANG-2026-042',
        date: '2026-12-26',
        items: [{ description: 'Beratung', quantity: '5 h', unit_price: '95,00 €', amount: '475,00 €' }],
      })
      assert.equal(createdResponse.status, 200)
      const created = (await createdResponse.json()) as {
        id: string
        version: number
        language: string
        is_draft: boolean
        formats: string[]
        files: Array<{ format: string; filename: string; ref: string; mime: string; size: number; sha256: string; version: number; download_path: string }>
      }
      assert.match(created.id, /^doc_[a-f0-9]{12}$/)
      assert.equal(created.version, 1)
      assert.equal(created.language, 'en')
      assert.deepEqual(created.formats, ['pdf', 'docx'])
      assert.equal(created.files.length, 2)
      const pdfFile = created.files.find((file) => file.format === 'pdf')
      const docxFile = created.files.find((file) => file.format === 'docx')
      assert.ok(pdfFile !== undefined && docxFile !== undefined)
      assert.equal(pdfFile.ref, `document:${created.id}@1:pdf`)
      assert.equal(pdfFile.download_path, `/documents/${created.id}/files/pdf?version=1`)
      assert.ok(!JSON.stringify(created).includes('%PDF'))
      assert.ok(!JSON.stringify(created).includes('PK\\u0003'))

      // The download path serves the real file with a safe name and no sniffing.
      const download = await app.root.router.request(pdfFile.download_path)
      assert.equal(download.status, 200)
      assert.equal(download.headers.get('content-type'), 'application/pdf')
      assert.match(download.headers.get('content-disposition') ?? '', new RegExp(`^attachment; filename="${pdfFile.filename.replaceAll('.', '\\.')}"$`))
      assert.equal(download.headers.get('x-content-type-options'), 'nosniff')
      const pdfBytes = Buffer.from(await download.arrayBuffer())
      assert.equal(pdfBytes.subarray(0, 8).toString('latin1'), '%PDF-1.4')
      assert.equal(createHash('sha256').update(pdfBytes).digest('hex'), pdfFile.sha256)
      const docxDownload = await app.root.router.request(docxFile.download_path)
      assert.equal(docxDownload.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      assert.equal(Buffer.from(await docxDownload.arrayBuffer()).subarray(0, 4).toString('latin1'), 'PK\u0003\u0004')
      // Unknown format or document is a plain 404.
      assert.equal((await app.root.router.request(`/documents/${created.id}/files/txt`)).status, 404)
      assert.equal((await app.root.router.request('/documents/doc_000000000000/files/pdf')).status, 404)

      // List, search, read.
      const list = (await (await op('documents.list', { query: 'Novák' })).json()) as { total: number; documents: Array<{ id: string; title: string }> }
      assert.equal(list.total, 1)
      assert.equal(list.documents[0]?.id, created.id)
      const none = (await (await op('documents.list', { query: 'unbekannt' })).json()) as { total: number; documents: unknown[] }
      assert.equal(none.total, 0)
      const read = (await (await op('documents.read', { id: created.id })).json()) as {
        title: string
        kind: string
        version: number
        current_version: number
        text: string
        items: Array<{ unit_price: string }>
        files: Array<{ ref: string }>
        versions: Array<{ version: number; current: boolean }>
      }
      assert.equal(read.title, 'Angebot für Herrn Novák')
      assert.equal(read.version, 1)
      assert.match(read.text, /Beratung mit Grüßen/)
      assert.match(read.text, /Письмо/)
      assert.equal(read.items[0]?.unit_price, '95,00 €')
      assert.equal(read.files.length, 2)
      assert.deepEqual(read.versions.map((version) => [version.version, version.current]), [[1, true]])

      // Update with a stale version is a 409; the right one makes version 2 and keeps version 1.
      const stale = await op('documents.update', { id: created.id, title: 'Zu früh', expected_version: 9 })
      assert.equal(stale.status, 409)
      assert.equal(((await stale.json()) as { error: string }).error, 'conflict')
      const updatedResponse = await op('documents.update', { id: created.id, text: 'Zweiter Text mit Grüßen', language: 'de', expected_version: 1 })
      assert.equal(updatedResponse.status, 200)
      const updated = (await updatedResponse.json()) as { version: number; previous_version: number; language: string; files: Array<{ ref: string; download_path: string }> }
      assert.equal(updated.version, 2)
      assert.equal(updated.previous_version, 1)
      assert.equal(updated.language, 'de')
      assert.ok(updated.files.every((file) => file.ref.startsWith(`document:${created.id}@2:`)))
      const oldRead = (await (await op('documents.read', { id: created.id, version: 1 })).json()) as { text: string; version: number; current_version: number; language: string }
      assert.equal(oldRead.version, 1)
      assert.equal(oldRead.current_version, 2)
      assert.equal(oldRead.language, 'en')
      const newRead = (await (await op('documents.read', { id: created.id })).json()) as { language: string; version: number }
      assert.equal(newRead.version, 2)
      assert.equal(newRead.language, 'de')
      assert.match(oldRead.text, /Beratung mit Grüßen/)
      assert.equal((await app.root.router.request(`/documents/${created.id}/files/pdf?version=1`)).status, 200)
      assert.equal((await app.root.router.request(`/documents/${created.id}/files/pdf?version=2`)).status, 200)
      assert.equal((await app.root.router.request(`/documents/${created.id}/files/pdf?version=3`)).status, 404)

      // Invalid input is a 400 with the plain sentence.
      const badTitle = await op('documents.create', { title: 'x'.repeat(201), kind: 'letter', text: 'ok' })
      assert.equal(badTitle.status, 400)
      assert.deepEqual(await badTitle.json(), { error: 'bad_input', message: 'title is longer than 200 characters.' })
      const badKind = await op('documents.create', { title: 'T', kind: 'invoice', text: 'ok' })
      assert.equal(badKind.status, 400)
      assert.match(((await badKind.json()) as { message: string }).message, /kind must be one of/)
      const badLanguage = await op('documents.create', { title: 'T', kind: 'letter', text: 'ok', language: 'fr' })
      assert.equal(badLanguage.status, 400)
      assert.match(((await badLanguage.json()) as { message: string }).message, /language must be one of en, de, cs, es, ru, uk/)

      // Delete needs confirm: true; without it nothing happens.
      const unconfirmed = await op('documents.delete', { id: created.id })
      assert.equal(unconfirmed.status, 400)
      assert.deepEqual(await unconfirmed.json(), {
        error: 'confirm_required',
        message: 'Deleting a document needs confirmation. Call again with confirm: true after the person confirmed.',
      })
      assert.equal(((await (await op('documents.read', { id: created.id })).json()) as { version: number }).version, 2)
      const deleted = await op('documents.delete', { id: created.id, confirm: true })
      assert.equal(deleted.status, 200)
      assert.deepEqual(await deleted.json(), { deleted: true, id: created.id, title: 'Angebot für Herrn Novák', versions: 2 })
      assert.equal((await op('documents.read', { id: created.id })).status, 404)
      assert.equal((await app.root.router.request(`/documents/${created.id}/files/pdf?version=1`)).status, 404)
    })
  })
})

test('mounted under /app/operations (the frame) the download paths carry the prefix', async () => {
  await withApp(async (app) => {
    const mounted = new Acryl().route('/app/operations', createOperations(app.root.documents).app)
    await withEnv({ [TOKEN_NAME]: 'test-documents-token' }, async () => {
      const response = await mounted.request('/app/operations/documents.create', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test-documents-token' },
        body: JSON.stringify({ title: 'Rahmen', kind: 'letter', text: 'Hallo' }),
      })
      assert.equal(response.status, 200)
      const created = (await response.json()) as { id: string; files: Array<{ download_path: string }> }
      assert.equal(created.files[0]?.download_path, `/app/documents/${created.id}/files/pdf?version=1`)
    })
  })
})

test('in a box the kit verifies signed calls at /operations and /app/operations, refuses unsigned or forged ones with one 401, and checks replay and the window', async () => {
  await withApp(async (app) => {
    const ops = createOperations(app.root.documents)
    const mounted = new Acryl().route('/app/operations', ops.app)
    const call = (path: string, headers: Record<string, string>, rawBody: string) =>
      app.root.router.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: rawBody })
    const mountedCall = (name: string, headers: Record<string, string>, rawBody: string) =>
      mounted.request(`/app/operations/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: rawBody })
    const signedCall = (name: string, body: Record<string, unknown>, options: { path?: string; signedPath?: string; timestamp?: number; callId?: string; env?: Envelope } = {}) => {
      const raw = JSON.stringify(body)
      const path = options.path ?? `/operations/${name}`
      return call(path, sign(options.signedPath ?? path, raw, options), raw)
    }

    await withEnv(
      {
        WEBBOXES_BROKER_URL: 'http://broker.invalid',
        WEBBOXES_BOX_TOKEN: BOX_TOKEN,
        WEBBOXES_WEBHOOK_SECRET: SECRET,
        WEBBOXES_ALLOW_UNSIGNED_CALLS: undefined,
        WEBBOX_ID: undefined,
      },
      async () => {
        const refusedBody = JSON.stringify({ error: 'The call is not signed by the platform.' })
        // Unsigned, envelope-only and forged calls are all refused with the same generic 401 and never run.
        for (const [path, headers] of [
          ['/operations/documents.list', {}],
          ['/operations/documents.list', { 'webboxes-org': 'org-1', 'webboxes-caller-box': 'sales-desk' }],
          ['/operations/documents.create', sign('/operations/documents.create', '{"title":"X","kind":"letter","text":"y"}', { env: { ...ENVELOPE, org: 'other-org' }, secret: Buffer.from('a-different-secret-of-32-bytes').toString('base64') })],
        ] as Array<[string, Record<string, string>]>) {
          const answer = await call(path, headers, path.endsWith('create') ? '{"title":"X","kind":"letter","text":"y"}' : '{}')
          assert.equal(answer.status, 401, path)
          assert.equal(await answer.text(), refusedBody)
        }
        assert.equal((await mountedCall('documents.list', {}, '{}')).status, 401)
        // A bearer token that is not this box's operations token does not stand in for the broker's signature.
        assert.equal((await call('/operations/documents.list', { authorization: 'Bearer test-documents-token' }, '{}')).status, 401)

        // A signed call runs at the root path and under /app, whichever path was signed (the manifest path or the bare operation path).
        const signedRoot = await signedCall('documents.list', {})
        assert.equal(signedRoot.status, 200)
        assert.deepEqual(await signedRoot.json(), { total: 0, documents: [] })
        const rawCreate = JSON.stringify({ title: 'Vom Broker', kind: 'offer', text: '## Abschnitt\n- Punkt' })
        const atApp = await mountedCall('documents.create', sign('/app/operations/documents.create', rawCreate), rawCreate)
        assert.equal(atApp.status, 200)
        const created = (await atApp.json()) as { id: string; files: Array<{ download_path: string }> }
        assert.equal(created.files[0]?.download_path, `/app/documents/${created.id}/files/pdf?version=1`)
        const signedUnprefixedOnMounted = await mountedCall('documents.list', sign('/operations/documents.list', '{}'), '{}')
        assert.equal(signedUnprefixedOnMounted.status, 200)

        // Forged envelope, changed body, wrong path, old timestamp and a replay are all refused.
        const raw = JSON.stringify({ id: created.id })
        const forged = await call('/operations/documents.read', { ...sign('/operations/documents.read', raw, { env: { ...ENVELOPE, org: 'other-org' } }), 'webboxes-org': ENVELOPE.org }, raw)
        assert.equal(forged.status, 401)
        assert.equal(await forged.text(), refusedBody)
        const wrongBody = await call('/operations/documents.read', sign('/operations/documents.read', raw), JSON.stringify({ id: 'doc_000000000000' }))
        assert.equal(wrongBody.status, 401)
        const wrongPath = await mountedCall('documents.list', sign('/app/operations/documents.other', '{}'), '{}')
        assert.equal(wrongPath.status, 401)
        const oldCall = await signedCall('documents.list', {}, { timestamp: Math.floor(Date.now() / 1000) - 301 })
        assert.equal(oldCall.status, 401)
        const callId = randomUUID()
        const firstHeaders = sign('/operations/documents.list', '{}', { callId })
        assert.equal((await call('/operations/documents.list', firstHeaders, '{}')).status, 200)
        const replay = await call('/operations/documents.list', firstHeaders, '{}')
        assert.equal(replay.status, 401)
        assert.equal(await replay.text(), refusedBody)

        // The handler's own sentences come through as 4xx with { error, message }.
        const invalid = await signedCall('documents.create', { title: 'x'.repeat(201), kind: 'letter', text: 'ok' })
        assert.equal(invalid.status, 400)
        assert.deepEqual(await invalid.json(), { error: 'bad_input', message: 'title is longer than 200 characters.' })
        const missing = await signedCall('documents.read', { id: 'doc_000000000000' })
        assert.equal(missing.status, 404)
        assert.equal(((await missing.json()) as { error: string }).error, 'not_found')
        const noConfirm = await signedCall('documents.delete', { id: created.id })
        assert.equal(noConfirm.status, 400)
        assert.equal(((await noConfirm.json()) as { error: string }).error, 'confirm_required')

        // Broken and huge bodies in a signed call are still refused by size and shape.
        const huge = JSON.stringify({ title: 'T', kind: 'letter', text: 'x'.repeat(70_000) })
        const hugeAnswer = await call('/operations/documents.create', sign('/operations/documents.create', huge), huge)
        assert.equal(hugeAnswer.status, 413)
        assert.equal(((await hugeAnswer.json()) as { error: string }).error, 'too_large')
        const arrayBody = '[1,2]'
        const arrayAnswer = await call('/operations/documents.create', sign('/operations/documents.create', arrayBody), arrayBody)
        assert.equal(arrayAnswer.status, 400)
        assert.equal(((await arrayAnswer.json()) as { error: string }).error, 'bad_input')

        // WEBBOXES_ALLOW_UNSIGNED_CALLS=1 trusts the envelope headers of a call with none of the three signature headers, and nothing else.
        process.env.WEBBOXES_ALLOW_UNSIGNED_CALLS = '1'
        try {
          const unsignedWithOrg = await call('/operations/documents.list', { 'webboxes-org': 'org-1', 'webboxes-caller-box': 'sales-desk' }, '{}')
          assert.equal(unsignedWithOrg.status, 200)
          const unsignedNoOrg = await call('/operations/documents.list', {}, '{}')
          assert.equal(unsignedNoOrg.status, 401)
          assert.equal(await unsignedNoOrg.text(), refusedBody)
          const partial = await call('/operations/documents.list', { 'webboxes-org': 'org-1', 'webboxes-signature': 'v1,not-a-real-signature' }, '{}')
          assert.equal(partial.status, 401)
          const signedWithFlag = await signedCall('documents.list', {})
          assert.equal(signedWithFlag.status, 200)
        } finally {
          delete process.env.WEBBOXES_ALLOW_UNSIGNED_CALLS
        }
      },
    )
  })
})
