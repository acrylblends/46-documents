import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { pinnedInstance, withPort } from '@acryldev/instance'
import { createKit, KitError } from '@acryldev/webboxes-kit'
import { createApp } from '../src/app.ts'
import { freePort, projectRoot, removeHome, scratchHome, waitForHealth, withEnv } from './support.ts'

const CLEAN_ENV = {
  WEBBOXES_BROKER_URL: undefined,
  WEBBOXES_BOX_TOKEN: undefined,
  WEBBOXES_WEBHOOK_SECRET: undefined,
  WEBBOX_ID: undefined,
  WEBBOXES_BOX_NAME: undefined,
  WEBBOXES_APP_URL: undefined,
  WEBBOXES_LOCAL_DIR: undefined,
  WEBBOXES_ALLOW_UNSIGNED_CALLS: undefined,
  DOCUMENTS_OPERATIONS_TOKEN: undefined,
}

test('a second box calls the Documents box on a laptop through the local kit provider and gets file references, not bytes', async () => {
  const localDir = await scratchHome('local-kit-')
  const home = await scratchHome('local-doc-')
  const port = await freePort()
  const url = `http://127.0.0.1:${String(port)}`
  try {
    await withEnv(
      { ...CLEAN_ENV, WEBBOXES_BOX_NAME: 'documents', WEBBOXES_APP_URL: url, WEBBOXES_LOCAL_DIR: localDir },
      async () => {
        const app = await createApp(withPort(pinnedInstance(home, { root: projectRoot }), port))
        try {
          await waitForHealth(url)
          // The second box: a local kit with its own name, in the same local folder.
          const caller = createKit({ env: { WEBBOXES_BOX_NAME: 'crm-box', WEBBOXES_APP_URL: 'http://127.0.0.1:1', WEBBOXES_LOCAL_DIR: localDir } })
          try {
            assert.deepEqual(await caller.boxes.call('documents', 'documents.list', {}), { total: 0, documents: [] })

            const created = await caller.boxes.call<{
              id: string
              version: number
              is_draft: boolean
              files: Array<{ format: string; filename: string; ref: string; size: number; download_path: string }>
            }>('documents', 'documents.create', {
              title: 'Angebot für Herrn Novák',
              kind: 'offer',
              format: 'pdf',
              text: 'Sehr geehrter Herr Novák,\n\n## Leistungen\n- Beratung mit Grüßen\n- Письмо',
              recipient: 'Herrn Jan Novák\nDlouhá 12',
            })
            assert.match(created.id, /^doc_[a-f0-9]{12}$/)
            assert.equal(created.version, 1)
            assert.equal(created.files.length, 1)
            const file = created.files[0]
            assert.ok(file !== undefined)
            assert.equal(file.ref, `document:${created.id}@1:pdf`)
            assert.equal(file.download_path, `/documents/${created.id}/files/pdf?version=1`)
            const answer = JSON.stringify(created)
            assert.ok(!answer.includes('%PDF'), 'the answer carries a reference, never the file bytes')
            assert.ok(answer.length < 2000)

            // The other box fetches the file from the Documents box's download address.
            const download = await fetch(`${url}${file.download_path}`)
            assert.equal(download.status, 200)
            assert.equal(download.headers.get('content-type'), 'application/pdf')
            const bytes = Buffer.from(await download.arrayBuffer())
            assert.equal(bytes.subarray(0, 8).toString('latin1'), '%PDF-1.4')
            assert.equal(bytes.length, file.size)

            // The person's page on the same box shows it too.
            const page = await (await fetch(`${url}/documents/${created.id}`)).text()
            assert.match(page, /Angebot für Herrn Novák/)
            assert.match(page, /Beratung mit Grüßen/)
            assert.match(page, /Письмо/)

            const read = (await caller.boxes.call('documents', 'documents.read', { id: created.id })) as { title: string; versions: Array<{ version: number; current: boolean }> }
            assert.equal(read.title, 'Angebot für Herrn Novák')
            assert.deepEqual(read.versions.map((version) => [version.version, version.current]), [[1, true]])

            const updated = (await caller.boxes.call('documents', 'documents.update', { id: created.id, text: 'Zweite Fassung aus der crm-box' })) as {
              version: number
              previous_version: number
              files: Array<{ ref: string; download_path: string }>
            }
            assert.equal(updated.version, 2)
            assert.equal(updated.previous_version, 1)
            assert.equal(updated.files[0]?.ref, `document:${created.id}@2:pdf`)
            assert.equal((await fetch(`${url}/documents/${created.id}/files/pdf?version=1`)).status, 200)
            assert.equal((await fetch(`${url}/documents/${created.id}/files/pdf?version=2`)).status, 200)

            const found = (await caller.boxes.call('documents', 'documents.list', { query: 'crm-box' })) as { total: number; documents: Array<{ id: string; version: number }> }
            assert.equal(found.total, 1)
            assert.equal(found.documents[0]?.version, 2)

            // A refusal reaches the calling box as a KitError; deleting needs confirm: true.
            await assert.rejects(caller.boxes.call('documents', 'documents.delete', { id: created.id }), (error: unknown) => {
              assert.ok(error instanceof KitError)
              assert.equal(error.code, 'failed')
              return true
            })
            const stillThere = (await fetch(`${url}/documents/${created.id}`)).status
            assert.equal(stillThere, 200)
            const deleted = await caller.boxes.call('documents', 'documents.delete', { id: created.id, confirm: true })
            assert.deepEqual(deleted, { deleted: true, id: created.id, title: 'Angebot für Herrn Novák', versions: 2 })
            assert.equal((await fetch(`${url}/documents/${created.id}`)).status, 404)
            assert.deepEqual(await caller.boxes.call('documents', 'documents.list', {}), { total: 0, documents: [] })

            // An operation the box does not offer is refused by the local provider before any request.
            await assert.rejects(caller.boxes.call('documents', 'documents.nope', {}), (error: unknown) => {
              assert.ok(error instanceof KitError)
              assert.equal(error.code, 'not_found')
              assert.match(error.message, /Box documents does not offer documents\.nope/)
              return true
            })
          } finally {
            await caller.close()
          }
        } finally {
          await app.stop()
        }
      },
    )
  } finally {
    await removeHome(home)
    await removeHome(localDir)
  }
})

const DOC_BOX = '11111111-1111-4111-8111-111111111111'
const CALLER_BOX = '22222222-2222-4222-8222-222222222222'
const DOC_TOKEN = `wbx_box_${DOC_BOX}_${'D'.repeat(43)}`
const CALLER_TOKEN = `wbx_box_${CALLER_BOX}_${'C'.repeat(43)}`
// Built from bytes so no secret-looking literal sits in the test file.
const DOC_SECRET = Buffer.from('0123456789abcdef'.repeat(2)).toString('base64')

type BrokerCall = { operation: string; allowed: boolean; forwarded: boolean; status?: number }

/**
 * A local stand-in for the platform's box broker, in front of a real Documents box: it takes the caller box's MCP
 * tools/call with the caller's credential, checks the organization's rule for (caller box, operation), signs the
 * forward call with the box's webhook secret (the same string and key the kit verifies), and passes the box's answer
 * or its refusal back. Rules stay here, as on the platform; the boxes run unchanged.
 */
async function createRuleBroker() {
  const rules = new Set<string>()
  const ruleIds = new Map<string, string>()
  const calls: BrokerCall[] = []
  let ruleCounter = 0
  let documentsUrl = ''

  const signForward = (path: string, body: string, envelope: { org: string; callerBox: string; person: string; rule: string }): Record<string, string> => {
    const callId = `call-${randomUUID()}`
    const timestamp = String(Math.floor(Date.now() / 1000))
    const key = createHmac('sha256', Buffer.from(DOC_SECRET, 'base64')).update('webboxes-broker-call-v1').digest()
    const lines = [
      'v1',
      callId,
      timestamp,
      'POST',
      path,
      createHash('sha256').update(body, 'utf8').digest('hex'),
      envelope.org,
      envelope.callerBox,
      envelope.person,
      envelope.rule,
    ].join('\n')
    const signature = createHmac('sha256', key).update(lines, 'utf8').digest('base64')
    return {
      'content-type': 'application/json',
      'webboxes-signature': `v1,${signature}`,
      'webboxes-timestamp': timestamp,
      'webboxes-call-id': callId,
      'webboxes-org': envelope.org,
      'webboxes-caller-box': envelope.callerBox,
      'webboxes-person': envelope.person,
      'webboxes-rule': envelope.rule,
    }
  }

  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    }
    let text = ''
    for await (const chunk of req) text += String(chunk)
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    const match = /^\/api\/boxes\/([^/]+)\/mcp$/.exec(pathname)
    if (req.method !== 'POST' || match === null) {
      reply(404, { error: 'not found' })
      return
    }
    if (req.headers.authorization !== `Bearer ${CALLER_TOKEN}`) {
      reply(401, { error: 'The platform did not accept this box credential.' })
      return
    }
    const target = match[1] ?? ''
    if (target !== DOC_BOX) {
      reply(404, { error: 'No box with this id is reachable from this box.' })
      return
    }
    const rpc = JSON.parse(text) as { id: number; method: string; params?: { name?: string; arguments?: Record<string, unknown> } }
    if (rpc.method !== 'tools/call' || typeof rpc.params?.name !== 'string') {
      reply(200, { jsonrpc: '2.0', id: rpc.id, error: { message: 'Only tools/call is served here.' } })
      return
    }
    const operation = rpc.params.name
    const args = rpc.params.arguments ?? {}
    const key = `${CALLER_BOX}:${operation}`
    const allowed = rules.has(key)
    const record: BrokerCall = { operation, allowed, forwarded: false }
    calls.push(record)
    if (!allowed) {
      reply(200, {
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `No rule lets this box call ${operation}. A rule needs proposing (box_rule_propose) and a project admin's approval (box_rule_approve).` }],
        },
      })
      return
    }
    const body = JSON.stringify(args)
    const path = `/operations/${operation}`
    const rule = ruleIds.get(key) ?? 'rule-1'
    let answer: Response
    try {
      answer = await fetch(`${documentsUrl}${path}`, {
        method: 'POST',
        headers: signForward(path, body, { org: 'org-1', callerBox: CALLER_BOX, person: 'person-1', rule }),
        body,
      })
    } catch (error) {
      reply(200, { jsonrpc: '2.0', id: rpc.id, result: { isError: true, content: [{ type: 'text', text: `Box documents could not be reached: ${String(error)}` }] } })
      return
    }
    record.forwarded = true
    record.status = answer.status
    const answerText = await answer.text()
    let parsed: Record<string, unknown> | undefined
    try {
      parsed = JSON.parse(answerText) as Record<string, unknown>
    } catch {
      parsed = undefined
    }
    if (answer.status >= 200 && answer.status < 300 && parsed !== undefined) {
      reply(200, { jsonrpc: '2.0', id: rpc.id, result: { structuredContent: parsed, content: [{ type: 'text', text: JSON.stringify(parsed) }] } })
      return
    }
    const sentence = answer.status >= 400 && answer.status < 500 && typeof parsed?.message === 'string'
      ? `Box documents refused ${operation}: ${parsed.message}`
      : `Box documents answered ${String(answer.status)} to ${operation}.`
    reply(200, { jsonrpc: '2.0', id: rpc.id, result: { isError: true, content: [{ type: 'text', text: sentence }] } })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return {
    apiUrl: `http://127.0.0.1:${String(port)}/api/boxes`,
    setDocumentsUrl: (url: string) => {
      documentsUrl = url
    },
    allow: (operation: string) => {
      const key = `${CALLER_BOX}:${operation}`
      if (!rules.has(key)) {
        ruleCounter += 1
        rules.add(key)
        ruleIds.set(key, `rule-${String(ruleCounter)}`)
      }
    },
    deny: (operation: string) => rules.delete(`${CALLER_BOX}:${operation}`),
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function storedDocumentCount(home: string): number {
  const file = join(home, 'documents', 'documents.json')
  if (!existsSync(file)) return 0
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { documents?: unknown[] }
  return parsed.documents?.length ?? 0
}

test('a second box calls the Documents box through a rule in the local setup: refused without a rule, signed and answered with a rule', async () => {
  const broker = await createRuleBroker()
  const home = await scratchHome('rule-doc-')
  const port = await freePort()
  const docUrl = `http://127.0.0.1:${String(port)}`
  try {
    await withEnv(
      { ...CLEAN_ENV, WEBBOXES_BROKER_URL: broker.apiUrl, WEBBOXES_BOX_TOKEN: DOC_TOKEN, WEBBOXES_WEBHOOK_SECRET: DOC_SECRET },
      async () => {
        const app = await createApp(withPort(pinnedInstance(home, { root: projectRoot }), port))
        try {
          broker.setDocumentsUrl(docUrl)
          await waitForHealth(docUrl)
          const caller = createKit({
            env: { WEBBOXES_BROKER_URL: broker.apiUrl, WEBBOXES_BOX_TOKEN: CALLER_TOKEN, WEBBOX_ID: CALLER_BOX, WEBBOXES_WEBHOOK_SECRET: DOC_SECRET },
          })

          // 1. No rule: the broker refuses before the Documents box is asked; nothing was made.
          await assert.rejects(
            caller.boxes.call(DOC_BOX, 'documents.create', { title: 'Ohne Regel', kind: 'letter', text: 'Hallo' }),
            (error: unknown) => {
              assert.ok(error instanceof KitError)
              assert.equal(error.code, 'refused')
              assert.match(error.message, /No rule lets this box call documents\.create/)
              return true
            },
          )
          assert.equal(broker.calls.at(-1)?.forwarded, false)
          assert.equal(storedDocumentCount(home), 0)

          // 2. Approve the rule for documents.create: the broker signs the forward call; the box's kit verifies it.
          broker.allow('documents.create')
          const created = await caller.boxes.call<{
            id: string
            version: number
            files: Array<{ filename: string; ref: string; download_path: string; size: number }>
          }>(DOC_BOX, 'documents.create', {
            title: 'Angebot für Herrn Novák',
            kind: 'offer',
            format: 'pdf',
            text: 'Sehr geehrter Herr Novák,\n\n## Leistungen\n- Beratung mit Grüßen\n- Письмо',
          })
          assert.match(created.id, /^doc_[a-f0-9]{12}$/)
          assert.equal(created.version, 1)
          const file = created.files[0]
          assert.ok(file !== undefined)
          assert.equal(file.ref, `document:${created.id}@1:pdf`)
          assert.equal(file.download_path, `/documents/${created.id}/files/pdf?version=1`)
          assert.equal(broker.calls.at(-1)?.forwarded, true)
          assert.equal(broker.calls.at(-1)?.status, 200)
          assert.ok(!JSON.stringify(created).includes('%PDF'))
          assert.equal(storedDocumentCount(home), 1)
          const download = await fetch(`${docUrl}${file.download_path}`)
          assert.equal(download.status, 200)
          assert.equal(Buffer.from(await download.arrayBuffer()).subarray(0, 8).toString('latin1'), '%PDF-1.4')

          // 3. A rule is per operation: documents.read is still refused until its own rule is approved.
          await assert.rejects(caller.boxes.call(DOC_BOX, 'documents.read', { id: created.id }), (error: unknown) => {
            assert.ok(error instanceof KitError)
            assert.equal(error.code, 'refused')
            assert.match(error.message, /No rule lets this box call documents\.read/)
            return true
          })
          assert.equal(broker.calls.at(-1)?.forwarded, false)
          broker.allow('documents.read')
          const read = await caller.boxes.call<{ id: string; title: string; version: number; files: Array<{ ref: string }> }>(DOC_BOX, 'documents.read', { id: created.id })
          assert.equal(read.title, 'Angebot für Herrn Novák')
          assert.equal(read.version, 1)
          assert.equal(read.files[0]?.ref, `document:${created.id}@1:pdf`)
          // The box's own refusal sentence travels back through the broker.
          await assert.rejects(caller.boxes.call(DOC_BOX, 'documents.read', { id: 'doc_000000000000' }), (error: unknown) => {
            assert.ok(error instanceof KitError)
            assert.match(error.message, /There is no document with id "doc_000000000000"/)
            return true
          })
          assert.equal(broker.calls.at(-1)?.status, 404)

          // 4. list, update (the old version is kept) and delete with its confirmation.
          broker.allow('documents.list')
          broker.allow('documents.update')
          broker.allow('documents.delete')
          const list = await caller.boxes.call<{ total: number; documents: Array<{ id: string; version: number }> }>(DOC_BOX, 'documents.list', { query: 'Novák' })
          assert.equal(list.total, 1)
          assert.equal(list.documents[0]?.id, created.id)
          const updated = await caller.boxes.call<{ version: number; previous_version: number; files: Array<{ ref: string }> }>(DOC_BOX, 'documents.update', {
            id: created.id,
            text: 'Zweite Fassung aus der sales-desk',
            expected_version: 1,
          })
          assert.equal(updated.version, 2)
          assert.equal(updated.previous_version, 1)
          assert.equal(updated.files[0]?.ref, `document:${created.id}@2:pdf`)
          assert.equal((await fetch(`${docUrl}/documents/${created.id}/files/pdf?version=1`)).status, 200)
          await assert.rejects(
            caller.boxes.call(DOC_BOX, 'documents.update', { id: created.id, text: 'Zu spät', expected_version: 1 }),
            (error: unknown) => {
              assert.ok(error instanceof KitError)
              assert.match(error.message, /at version 2, not version 1/)
              return true
            },
          )
          assert.equal(broker.calls.at(-1)?.status, 409)

          await assert.rejects(caller.boxes.call(DOC_BOX, 'documents.delete', { id: created.id }), (error: unknown) => {
            assert.ok(error instanceof KitError)
            assert.match(error.message, /needs confirmation/)
            return true
          })
          assert.equal(storedDocumentCount(home), 1, 'an unconfirmed delete removes nothing')
          const deleted = await caller.boxes.call(DOC_BOX, 'documents.delete', { id: created.id, confirm: true })
          assert.deepEqual(deleted, { deleted: true, id: created.id, title: 'Angebot für Herrn Novák', versions: 2 })
          assert.equal(storedDocumentCount(home), 0)

          // 5. Withdrawing the rule stops the next call at once.
          broker.deny('documents.list')
          await assert.rejects(caller.boxes.call(DOC_BOX, 'documents.list', {}), (error: unknown) => {
            assert.ok(error instanceof KitError)
            assert.equal(error.code, 'refused')
            return true
          })
          assert.equal(broker.calls.at(-1)?.forwarded, false)
        } finally {
          await app.stop()
        }
      },
    )
  } finally {
    await removeHome(home)
    await broker.close()
  }
})
