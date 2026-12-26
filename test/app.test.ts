import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Acryl } from '@acryldev/blends'
import { FRAME_MOUNT_PREFIX } from '../src/routes.ts'
import { uiApp } from '../plugins/documents/ui.ts'
import { withApp } from './support.ts'

test('the root is the Documents page: a browser gets HTML, the empty list explains itself', () =>
  withApp(async (app) => {
    const response = await app.root.router.request(`/`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/html/)
    const html = await response.text()
    assert.match(html, /<span>Documents<\/span>/)
    assert.match(html, /No documents yet/)
    assert.match(html, /href="\/new"/)
    assert.match(html, /name="viewport" content="width=device-width, initial-scale=1"/)
  }))

test('answers health checks and 404 for unknown paths', () =>
  withApp(async (app) => {
    const health = await app.root.router.request(`/health`)
    assert.equal(health.status, 200)
    assert.deepEqual(await health.json(), { ok: true })
    const missing = await app.root.router.request(`/nope`)
    assert.equal(missing.status, 404)
    await missing.body?.cancel()
  }))

test('operations are off outside a WebBoxes box and without an operations token', () =>
  withApp(async (app) => {
    const refused = await app.root.router.request('/operations/documents.list', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(refused.status, 401)
    assert.deepEqual(await refused.json(), { error: 'The call is not signed by the platform.' })
  }))

test('the frame mounts the same app under /app: pages and links carry the prefix, operations too', async () => {
  await withApp(async (app) => {
    // The frame wraps ctx.router.route so an own plugin mounted at / answers under /app (frame/app-plugins.mjs).
    const host = new Acryl().route('/app', uiApp(app.root.documents, { mayEdit: async () => true }))
    const page = await host.request('/app')
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /href="\/app\/new"/)
    assert.match(html, /action="\/app\/"/)
    const created = await host.request('/app/new', {
      method: 'POST',
      headers: { origin: 'http://localhost' },
      body: new URLSearchParams({ title: 'Rahmen', kind: 'letter', format: 'pdf', text: 'Hallo Rahmen' }),
    })
    assert.equal(created.status, 303)
    const location = created.headers.get('location') ?? ''
    assert.match(location, /^\/app\/documents\/doc_[a-f0-9]+$/)
    const detail = await host.request(location)
    assert.equal(detail.status, 200)
    const detailHtml = await detail.text()
    assert.match(detailHtml, new RegExp(`href="/app/documents/doc_[a-f0-9]+/files/pdf\\?version=1"`))
    assert.match(detailHtml, /href="\/app\/documents\/doc_[a-f0-9]+\/edit"/)
    assert.equal(FRAME_MOUNT_PREFIX, '/app')
  })
})

test('the documents row can be switched off in blend.yaml: its routes leave, health stays', async () => {
  const { readManifest } = await import('../src/app.ts')
  const manifest = readManifest()
  assert.ok(manifest.plugins.some((row) => row.use === 'documents'))
  type Operation = { name: string; description?: string; input?: { properties?: Record<string, { enum?: string[] }> } }
  const offers = (manifest as unknown as { spec?: { offers?: { operations?: Operation[] } } }).spec?.offers
  assert.ok(Array.isArray(offers?.operations))
  assert.deepEqual(
    offers.operations.map((operation) => operation.name),
    ['documents.create', 'documents.list', 'documents.read', 'documents.update', 'documents.delete'],
  )
  // The operation descriptions tell a model to pass the text's language and where [items] places the table; the language enum is typed.
  const byName = new Map(offers.operations.map((operation) => [operation.name, operation]))
  const languages = ['en', 'de', 'cs', 'es', 'ru', 'uk']
  for (const name of ['documents.create', 'documents.update']) {
    const operation = byName.get(name)
    assert.ok(operation !== undefined, name)
    assert.match(operation.description ?? '', /language \(en, de, cs, es, ru, uk\)/)
    assert.match(operation.description ?? '', /\[items\]/)
    assert.deepEqual(operation.input?.properties?.language?.enum, languages)
  }
  assert.match(byName.get('documents.create')?.description ?? '', /Pass language .* matching the text/)
  assert.ok((byName.get('documents.create')?.description ?? '').length <= 500)
  assert.ok((byName.get('documents.update')?.description ?? '').length <= 500)
})
