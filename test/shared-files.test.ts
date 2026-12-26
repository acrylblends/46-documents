import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { removeHome, scratchHome, sampleInput, operationInput } from './support.ts'
import { test } from 'node:test'
import { PlatformFilesClient, sharedFilesFromEnv } from '../plugins/documents/shared-files.ts'
import { DocumentService } from '../plugins/documents/service.ts'

const BOX_ID = '11111111-1111-4111-8111-111111111111'
const TOKEN = `wbx_box_${BOX_ID}_${'B'.repeat(43)}`

type StoredFile = { id: string; ref: string; path: string; versions: Array<{ bytes: Buffer; contentType: string | undefined; sha256: string }> }

/** A local stand-in for the platform's box files API (`/api/boxes/<id>/files`): upload ticket, PUT to the signed URL, commit. */
async function fakeFilesPlatform() {
  const files = new Map<string, StoredFile>()
  const tickets = new Map<string, { path: string; contentType: string | undefined; file: StoredFile; version: number }>()
  const uploads = new Map<string, { bytes: Buffer; contentType: string | undefined }>()
  const seen: Array<{ method: string; path: string; authorization: string | undefined }> = []
  const state = { failBegin: false, failCommit: false, wrongChecksum: false }
  let counter = 0

  const readBody = async (req: IncomingMessage): Promise<Buffer> => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    return Buffer.concat(chunks)
  }
  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    seen.push({ method: req.method ?? '', path: url.pathname, authorization: req.headers.authorization })
    if (req.method === 'PUT' && url.pathname.startsWith('/upload/')) {
      // The signed upload URL carries no bearer (as on the platform); it is the ticket's address that authorizes the PUT.
      const ticket = url.pathname.slice('/upload/'.length)
      const bytes = await readBody(req)
      uploads.set(ticket, { bytes, contentType: typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined })
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
      return
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      json(res, 401, { error: 'A box credential for this box is needed.' })
      return
    }
    const base = `/api/boxes/${BOX_ID}/files`
    if (req.method === 'POST' && url.pathname === base) {
      let input: Record<string, unknown>
      try {
        input = JSON.parse((await readBody(req)).toString('utf8')) as Record<string, unknown>
      } catch {
        json(res, 400, { error: 'The body must be JSON.' })
        return
      }
      if (input.op === 'upload') {
        if (state.failBegin) {
          json(res, 503, { error: 'storage busy' })
          return
        }
        const path = String(input.path ?? '')
        counter += 1
        const existing = files.get(path)
        const file: StoredFile = existing ?? { id: `file-${String(counter)}`, ref: `file:file-${String(counter)}`, path, versions: [] }
        const ticket = `ticket-${String(counter)}`
        const version = file.versions.length + 1
        tickets.set(ticket, { path, contentType: typeof input.content_type === 'string' ? input.content_type : undefined, file, version })
        json(res, 200, {
          file_id: file.id,
          ref: file.ref,
          version,
          path,
          upload: {
            method: 'PUT',
            url: `http://127.0.0.1:${String((server.address() as { port: number }).port)}/upload/${ticket}`,
            headers: { 'content-type': input.content_type },
          },
          ticket,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        })
        return
      }
      if (input.op === 'commit') {
        const ticket = tickets.get(String(input.ticket ?? ''))
        if (ticket === undefined) {
          json(res, 400, { error: 'This upload receipt is not valid or has expired.' })
          return
        }
        if (state.failCommit) {
          json(res, 400, { error: 'The checksum does not match what was uploaded.' })
          return
        }
        const uploaded = uploads.get(String(input.ticket ?? ''))
        if (uploaded === undefined) {
          json(res, 400, { error: 'The bytes are not there yet. PUT them to the upload URL first, then commit.' })
          return
        }
        const sha256 = createHash('sha256').update(uploaded.bytes).digest('hex')
        if (typeof input.sha256 === 'string' && input.sha256 !== sha256) {
          json(res, 400, { error: 'The checksum does not match what was uploaded. Upload again.' })
          return
        }
        ticket.file.versions.push({ bytes: uploaded.bytes, contentType: uploaded.contentType, sha256 })
        files.set(ticket.path, ticket.file)
        json(res, 200, {
          file: {
            id: ticket.file.id,
            ref: ticket.file.ref,
            path: ticket.file.path,
            name: ticket.file.path.split('/').at(-1),
            size: uploaded.bytes.length,
            content_type: ticket.contentType,
            checksum: sha256,
            version: ticket.version,
          },
        })
        return
      }
      json(res, 400, { error: 'op is one of upload, commit, move, delete (to the trash), restore, versions.' })
      return
    }
    json(res, 404, { error: 'not found' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const url = `http://127.0.0.1:${String(port)}/api/boxes`
  return {
    url,
    files,
    seen,
    state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

test('PlatformFilesClient uploads in three steps (ticket, PUT, commit) and returns the platform file reference', async () => {
  const platform = await fakeFilesPlatform()
  try {
    const client = new PlatformFilesClient({ base: platform.url, boxId: BOX_ID, token: TOKEN })
    const bytes = Buffer.from('%PDF-1.4 test bytes with € and č', 'utf8')
    const saved = await client.put({ path: 'offer-novak.pdf', contentType: 'application/pdf', bytes })
    assert.equal(saved.ref, 'file:file-1')
    assert.equal(saved.path, 'offer-novak.pdf')
    assert.equal(saved.version, 1)
    assert.deepEqual(platform.seen.map((entry) => `${entry.method} ${entry.path}`), [
      'POST /api/boxes/11111111-1111-4111-8111-111111111111/files',
      'PUT /upload/ticket-1',
      'POST /api/boxes/11111111-1111-4111-8111-111111111111/files',
    ])
    assert.ok(platform.seen.filter((entry) => entry.path.startsWith('/api/')).every((entry) => entry.authorization === `Bearer ${TOKEN}`))
    assert.equal(platform.seen.find((entry) => entry.path.startsWith('/upload/'))?.authorization, undefined, 'the signed upload URL carries no bearer')
    const stored = platform.files.get('offer-novak.pdf')
    assert.ok(stored !== undefined)
    assert.equal(stored.versions.length, 1)
    assert.deepEqual(stored.versions[0]?.bytes, bytes)
    assert.equal(stored.versions[0]?.contentType, 'application/pdf')
    assert.equal(stored.versions[0]?.sha256, createHash('sha256').update(bytes).digest('hex'))

    // The same path again is a new version of the same file (the same reference).
    const second = await client.put({ path: 'offer-novak.pdf', contentType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 second') })
    assert.equal(second.ref, saved.ref)
    assert.equal(second.version, 2)
    assert.equal(platform.files.get('offer-novak.pdf')?.versions.length, 2)

    // Another path is another file.
    const other = await client.put({ path: 'letter.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: Buffer.from('PK\u0003\u0004') })
    assert.notEqual(other.ref, saved.ref)
    assert.equal(other.version, 1)
  } finally {
    await platform.close()
  }
})

test('a refused upload or commit becomes an error that names the reason; a wrong credential is refused', async () => {
  const platform = await fakeFilesPlatform()
  try {
    const client = new PlatformFilesClient({ base: platform.url, boxId: BOX_ID, token: TOKEN })
    platform.state.failBegin = true
    await assert.rejects(client.put({ path: 'a.pdf', contentType: 'application/pdf', bytes: Buffer.from('x') }), /storage busy/)
    platform.state.failBegin = false
    platform.state.failCommit = true
    await assert.rejects(client.put({ path: 'a.pdf', contentType: 'application/pdf', bytes: Buffer.from('x') }), /checksum does not match/)
    platform.state.failCommit = false

    const wrong = new PlatformFilesClient({ base: platform.url, boxId: BOX_ID, token: `wbx_box_${BOX_ID}_${'C'.repeat(43)}` })
    await assert.rejects(wrong.put({ path: 'a.pdf', contentType: 'application/pdf', bytes: Buffer.from('x') }), /A box credential for this box is needed/)

    const unreachable = new PlatformFilesClient({ base: 'http://127.0.0.1:1/api/boxes', boxId: BOX_ID, token: TOKEN, timeoutMs: 2000 })
    await assert.rejects(unreachable.put({ path: 'a.pdf', contentType: 'application/pdf', bytes: Buffer.from('x') }), /could not be reached/)
  } finally {
    await platform.close()
  }
})

test('sharedFilesFromEnv needs the files address, the box token and the box id', () => {
  assert.equal(sharedFilesFromEnv({}), undefined)
  assert.equal(sharedFilesFromEnv({ WEBBOXES_FILES_URL: 'http://x/api/boxes', WEBBOXES_BOX_TOKEN: TOKEN }), undefined)
  assert.equal(sharedFilesFromEnv({ WEBBOXES_FILES_URL: 'http://x/api/boxes', WEBBOX_ID: BOX_ID }), undefined)
  assert.ok(sharedFilesFromEnv({ WEBBOXES_FILES_URL: 'http://x/api/boxes', WEBBOXES_BOX_TOKEN: TOKEN, WEBBOX_ID: BOX_ID }) instanceof PlatformFilesClient)
  assert.ok(sharedFilesFromEnv({ WEBBOXES_BROKER_URL: 'http://x/api/boxes', WEBBOXES_BOX_TOKEN: TOKEN, WEBBOX_ID: BOX_ID }) instanceof PlatformFilesClient)
})

test('a document made with the platform files client answers the shared file reference and the bytes are there', async () => {
  const platform = await fakeFilesPlatform()
  const home = await scratchHome('shared-')
  try {
    const sharedFiles = sharedFilesFromEnv({ WEBBOXES_FILES_URL: platform.url, WEBBOXES_BOX_TOKEN: TOKEN, WEBBOX_ID: BOX_ID })
    assert.ok(sharedFiles !== undefined)
    const service = new DocumentService({ home, sharedFiles })
    const created = await service.create(operationInput(sampleInput({ formats: ['pdf', 'docx'] })))
    assert.equal(created.files[0]?.ref, 'file:file-1')
    assert.equal(created.files[1]?.ref, 'file:file-2')
    assert.equal(platform.files.size, 2)
    const uploadedPdf = platform.files.get(created.files[0]?.filename ?? '')
    assert.ok(uploadedPdf !== undefined)
    assert.deepEqual(uploadedPdf.versions[0]?.bytes, service.download(created.id, 'pdf')?.bytes)

    const updated = await service.update({ id: created.id, text: 'Zweite Fassung' })
    assert.equal(updated.files[0]?.ref, 'file:file-1', 'same title keeps the same shared file, now version 2')
    assert.equal(platform.files.get(updated.files[0]?.filename ?? '')?.versions.length, 2)
  } finally {
    await removeHome(home)
    await platform.close()
  }
})
