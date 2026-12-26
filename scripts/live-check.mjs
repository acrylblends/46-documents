#!/usr/bin/env node
// Live check of the Documents Blend: the exact operation calls create, list, read, update and delete (without and with
// confirm) with the expected answers checked. Two ways to run it:
//   Live WebBoxes box (broker MCP, a person's access token that reaches the box):
//     WEBBOXES_TOKEN=<token> WEBBOXES_BOX=<box id> [WEBBOXES_URL=https://webboxes.ai] node scripts/live-check.mjs
//   A local server you run yourself (`npm start`):
//     DOCUMENTS_URL=http://127.0.0.1:4321 [DOCUMENTS_TOKEN=<DOCUMENTS_OPERATIONS_TOKEN>] node scripts/live-check.mjs
// In the broker mode the answer's file references must be shared-files references (file:<id>); otherwise the box did
// not have what it needs to put the files in the project's shared files (see docs/live-check.md).
import assert from 'node:assert/strict'

const BROKER = Boolean(process.env.WEBBOXES_TOKEN && process.env.WEBBOXES_BOX)
const DIRECT = !BROKER && Boolean(process.env.DOCUMENTS_URL)
if (!BROKER && !DIRECT) {
  console.error('Set WEBBOXES_TOKEN and WEBBOXES_BOX for a live box, or DOCUMENTS_URL (and DOCUMENTS_TOKEN) for a local server.')
  process.exit(2)
}

const WEBBOXES_URL = (process.env.WEBBOXES_URL ?? 'https://webboxes.ai').replace(/\/+$/, '')
const BOX = process.env.WEBBOXES_BOX ?? ''
const TOKEN = process.env.WEBBOXES_TOKEN ?? ''
const BASE = (process.env.DOCUMENTS_URL ?? '').replace(/\/+$/, '')
const DIRECT_TOKEN = process.env.DOCUMENTS_TOKEN ?? ''
// A WebBoxes box runs the app in the ACRYL frame, which mounts it under /app (the manifest paths start with /app).
const PREFIX = BROKER ? '/app' : ''
let rpcId = 0

const jsonOf = (type, text) => {
  if (!type.includes('text/event-stream')) return JSON.parse(text)
  const messages = text.split(/\r?\n\r?\n/).flatMap((block) =>
    block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n') || [],
  ).map((data) => JSON.parse(data))
  return messages.findLast((message) => 'result' in message || 'error' in message) ?? messages.at(-1)
}

/** Calls one operation. Resolves { ok: true, value } or { ok: false, refusal } (a deliberate 4xx or MCP isError). */
async function call(operation, input = {}) {
  if (BROKER) {
    const response = await fetch(`${WEBBOXES_URL}/api/boxes/${BOX}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name: operation, arguments: input } }),
    })
    const text = await response.text()
    if (!response.ok) return { ok: false, refusal: `HTTP ${String(response.status)}: ${text.slice(0, 300)}` }
    const message = jsonOf(response.headers.get('content-type') ?? '', text)
    if (message?.error) return { ok: false, refusal: String(message.error.message ?? JSON.stringify(message.error)) }
    const result = message?.result
    if (!result || typeof result !== 'object') return { ok: false, refusal: `unreadable answer: ${text.slice(0, 300)}` }
    const said = (Array.isArray(result.content) ? result.content : []).map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('')
    if (result.isError === true) return { ok: false, refusal: said }
    if (result.structuredContent !== undefined) return { ok: true, value: result.structuredContent }
    try {
      return { ok: true, value: JSON.parse(said) }
    } catch {
      return { ok: false, refusal: `answer is not JSON: ${said.slice(0, 300)}` }
    }
  }
  const response = await fetch(`${BASE}/operations/${operation}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(DIRECT_TOKEN === '' ? {} : { authorization: `Bearer ${DIRECT_TOKEN}` }) },
    body: JSON.stringify(input),
  })
  const text = await response.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }
  if (!response.ok) return { ok: false, refusal: body?.message ?? body?.error ?? `HTTP ${String(response.status)}: ${text.slice(0, 300)}` }
  if (body === undefined) return { ok: false, refusal: `answer is not JSON: ${text.slice(0, 300)}` }
  return { ok: true, value: body }
}

async function expectOk(operation, input) {
  const answer = await call(operation, input)
  if (!answer.ok) throw new Error(`${operation} was refused: ${answer.refusal}`)
  return answer.value
}

async function expectRefused(operation, input, pattern) {
  const answer = await call(operation, input)
  if (answer.ok) throw new Error(`${operation} should have been refused but answered ${JSON.stringify(answer.value).slice(0, 200)}`)
  assert.match(answer.refusal, pattern, `${operation} refusal sentence`)
  return answer.refusal
}

const log = (line) => console.log(line)
const SHA256 = /^[a-f0-9]{64}$/
// Restart check: LIVE_CHECK_KEEP=1 runs through the update and leaves the document (version 2) in place;
// after the box restart, LIVE_CHECK_RESUME=<document id> checks version 2 and old version 1 are still there, then deletes it.
const KEEP = process.env.LIVE_CHECK_KEEP === '1'
const RESUME = process.env.LIVE_CHECK_RESUME ?? ''

const stamp = Date.now().toString(36)
const original = {
  title: `Angebot für Herrn Novák ${stamp}`,
  kind: 'offer',
  language: 'de',
  format: 'both',
  recipient: 'Herrn Jan Novák\nDlouhá 12\n110 00 Praha 1',
  sender: 'Muster GmbH\nStraße 17\n10117 Berlin',
  reference: `ANG-${stamp}`,
  date: '2026-12-26',
  text: 'Sehr geehrter Herr Novák,\n\nvielen Dank für Ihre Anfrage.\n\n## Leistungen\n- Beratung\n\n[items]\n\nMit freundlichen Grüßen',
  items: [
    { description: 'Beratung und Planung', quantity: '5 h', unit_price: '95,00 €', amount: '475,00 €' },
    { description: 'Lieferung und Montage', quantity: '1', unit_price: '850,00 €', amount: '850,00 €' },
  ],
}
const changedText = 'Sehr geehrter Herr Novák,\n\nzweite Fassung mit Grüßen.\n\n[items]'
let createdId = ''
let deleted = false
let keepForRestart = false

async function finishDeletion(id, expectedTitle, expectedVersions) {
  // 5. documents.delete without confirm: refused, nothing deleted.
  const refusal = await expectRefused('documents.delete', { id }, /needs confirmation/i)
  assert.match(refusal, /confirm: true/)
  const stillThere = await expectOk('documents.read', { id })
  assert.equal(stillThere.version, 2)
  log(`delete without confirm: refused (${refusal.replace(/\s+/g, ' ').slice(0, 140)}...); document still there`)

  // 6. documents.delete with confirm: true: gone, every version with it.
  const removed = await expectOk('documents.delete', { id, confirm: true })
  assert.deepEqual(removed, { deleted: true, id, title: expectedTitle, versions: expectedVersions })
  await expectRefused('documents.read', { id }, /no document/i)
  const afterDelete = await expectOk('documents.list', { query: id })
  assert.equal(afterDelete.documents.some((document) => document.id === id), false)
  log(`delete with confirm: ok versions=${String(expectedVersions)}; read afterwards refused; list no longer shows it`)
}

async function resumeAfterRestart(id) {
  log(`mode: resume after box restart (${BROKER ? `broker MCP at ${WEBBOXES_URL} (box ${BOX})` : `direct ${BASE}`}), document ${id}`)
  const after = await expectOk('documents.read', { id })
  assert.equal(after.id, id)
  assert.equal(after.version, 2)
  assert.equal(after.current_version, 2)
  assert.equal(after.language, 'de')
  assert.ok(after.title.endsWith(' (2. Fassung)'), 'the updated title survived the restart')
  assert.equal(after.text, changedText)
  assert.deepEqual(after.items, original.items)
  assert.ok(after.files.every((file) => file.version === 2))
  if (BROKER) assert.ok(after.files.every((file) => /^file:[0-9a-f-]{36}$/.test(file.ref)), 'shared files references after restart')
  else assert.ok(after.files.every((file) => file.ref.startsWith(`document:${id}@2:`)))
  const first = await expectOk('documents.read', { id, version: 1 })
  assert.equal(first.version, 1)
  assert.equal(first.current_version, 2)
  assert.equal(first.text, original.text)
  assert.ok(!first.title.endsWith(' (2. Fassung)'))
  const listed = await expectOk('documents.list', { query: id })
  assert.equal(listed.documents.find((document) => document.id === id)?.version, 2)
  log(`after restart: read ok version=2 current=2, old version 1 still readable, list shows version 2; title "${after.title}"`)
  await finishDeletion(id, after.title, 2)
  console.log('LIVE CHECK RESUME PASSED: the document survived the box restart (version 2 and old version 1) and delete with confirm is done')
}

if (RESUME !== '') {
  await resumeAfterRestart(RESUME)
  process.exit(0)
}

try {
  log(`mode: ${BROKER ? `broker MCP at ${WEBBOXES_URL} (box ${BOX})` : `direct ${BASE}`}`)

  // 1. documents.create
  const created = await expectOk('documents.create', original)
  assert.match(created.id, /^doc_[a-f0-9]{12}$/, 'id is doc_<12 hex>')
  assert.equal(created.version, 1)
  assert.equal(created.kind, 'offer')
  assert.equal(created.language, 'de')
  assert.equal(created.is_draft, false)
  assert.deepEqual(created.formats, ['pdf', 'docx'])
  assert.equal(created.files.length, 2)
  for (const file of created.files) {
    assert.ok(file.format === 'pdf' || file.format === 'docx')
    assert.match(file.filename, /^[a-z0-9][a-z0-9-]*\.(pdf|docx)$/)
    assert.equal(file.version, 1)
    assert.equal(file.mime, file.format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    assert.ok(file.size > 100, 'file has bytes')
    assert.match(file.sha256, SHA256)
    assert.match(file.download_path, new RegExp(`^${PREFIX}/documents/${created.id}/files/${file.format}\\?version=1$`))
    if (BROKER) assert.match(file.ref, /^file:[0-9a-f-]{36}$/, 'shared files reference (file:<id>) in a box')
    else assert.equal(file.ref, `document:${created.id}@1:${file.format}`)
  }
  assert.deepEqual(created.files.map((file) => file.format).sort(), ['docx', 'pdf'])
  const createdJson = JSON.stringify(created)
  assert.ok(!createdJson.includes('%PDF') && !createdJson.includes('PK\\u0003'), 'answer carries references, not bytes')
  assert.ok(createdJson.length < 4000)
  createdId = created.id
  log(`create: ok id=${created.id} version=1 language=de refs=${created.files.map((file) => file.ref).join(', ')}`)

  // 2. documents.list
  const listed = await expectOk('documents.list', { query: stamp })
  assert.ok(listed.total >= 1)
  const row = listed.documents.find((document) => document.id === created.id)
  assert.ok(row, 'the new document is in the list')
  assert.equal(row.title, original.title)
  assert.equal(row.kind, 'offer')
  assert.equal(row.language, 'de')
  assert.equal(row.version, 1)
  assert.equal(row.is_draft, false)
  assert.deepEqual(row.formats, ['pdf', 'docx'])
  assert.equal('text' in row, false, 'the list does not carry bodies')
  log(`list: ok total=${listed.total} found=${row.id}`)

  // 3. documents.read
  const read = await expectOk('documents.read', { id: created.id })
  assert.equal(read.id, created.id)
  assert.equal(read.title, original.title)
  assert.equal(read.kind, 'offer')
  assert.equal(read.language, 'de')
  assert.equal(read.is_draft, false)
  assert.equal(read.version, 1)
  assert.equal(read.current_version, 1)
  assert.equal(read.recipient, original.recipient)
  assert.equal(read.sender, original.sender)
  assert.equal(read.reference, original.reference)
  assert.equal(read.date, original.date)
  assert.equal(read.text, original.text)
  assert.deepEqual(read.items, original.items)
  assert.deepEqual(read.files.map((file) => file.ref), created.files.map((file) => file.ref))
  assert.deepEqual(read.versions, [{ version: 1, created_at: read.created_at, current: true }])
  log(`read: ok version=1 current=1 items=${read.items.length}`)

  // 4. documents.update (a new version; the old one is kept)
  const updatedTitle = `${original.title} (2. Fassung)`
  const updated = await expectOk('documents.update', { id: created.id, title: updatedTitle, text: changedText, expected_version: 1 })
  assert.equal(updated.id, created.id)
  assert.equal(updated.version, 2)
  assert.equal(updated.previous_version, 1)
  assert.equal(updated.title, updatedTitle)
  assert.equal(updated.language, 'de')
  assert.equal(updated.is_draft, false)
  assert.ok(updated.files.every((file) => file.version === 2))
  if (BROKER) assert.ok(updated.files.every((file) => /^file:[0-9a-f-]{36}$/.test(file.ref)), 'shared files references on version 2')
  else assert.ok(updated.files.every((file) => file.ref === `document:${created.id}@2:${file.format}`))
  const stale = await expectRefused('documents.update', { id: created.id, text: 'zu spät', expected_version: 1 }, /at version 2, not version 1/)
  assert.match(stale, /version 2/)
  const oldVersion = await expectOk('documents.read', { id: created.id, version: 1 })
  assert.equal(oldVersion.version, 1)
  assert.equal(oldVersion.current_version, 2)
  assert.equal(oldVersion.title, original.title)
  assert.equal(oldVersion.text, original.text)
  const current = await expectOk('documents.read', { id: created.id })
  assert.equal(current.version, 2)
  assert.equal(current.title, updatedTitle)
  assert.equal(current.text, changedText)
  assert.deepEqual(current.items, original.items, 'items stay when the update does not mention them')
  assert.deepEqual(current.versions.map((version) => [version.version, version.current]), [[2, true], [1, false]])
  const listedAgain = await expectOk('documents.list', { query: stamp })
  assert.equal(listedAgain.documents.find((document) => document.id === created.id)?.version, 2)
  log(`update: ok version=2 previous_version=1 old version 1 still readable; stale update refused`)

  if (KEEP) {
    keepForRestart = true
    console.log(`LIVE CHECK KEEP: document ${created.id} left at version 2 (title "${updatedTitle}") for the restart check`)
    console.log('LIVE CHECK PASSED through update: create, list, read, update (new version, old kept)')
  } else {
    await finishDeletion(created.id, updatedTitle, 2)
    deleted = true
    console.log('LIVE CHECK PASSED: create, list, read, update (new version, old kept), delete refused without confirm and done with confirm')
  }
} finally {
  if (createdId !== '' && !deleted && !keepForRestart) {
    try {
      const cleanup = await call('documents.delete', { id: createdId, confirm: true })
      if (cleanup.ok) console.log(`cleanup: deleted the test document ${createdId}`)
    } catch {
      // best effort
    }
  }
}
