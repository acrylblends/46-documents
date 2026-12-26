import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Acryl } from '@acryldev/blends'
import { DocumentService } from '../plugins/documents/service.ts'
import { uiApp } from '../plugins/documents/ui.ts'
import { formPost, operationInput, removeHome, sampleInput, scratchHome, withApp } from './support.ts'

const formValues = (overrides: Record<string, string> = {}): Record<string, string> => ({
  title: 'Angebot für Herrn Novák',
  kind: 'offer',
  format: 'pdf',
  reference: 'ANG-2026-042',
  date: '2026-12-26',
  recipient: 'Herrn Jan Novák\nDlouhá 12',
  sender: 'Muster GmbH\nStraße 17',
  text: 'Sehr geehrter Herr Novák,\n\n## Leistungen\n- Beratung\n- Lieferung',
  items: 'Beratung | 5 h | 95,00 € | 475,00 €\nLieferung | 1 | 850,00 € | 850,00 €',
  ...overrides,
})

test('the page creates a document from the form and shows it as the files read', () =>
  withApp(async (app) => {
    const created = await app.root.router.request('/new', formPost(formValues({ kind: 'invoice_draft', format: 'both' })))
    assert.equal(created.status, 303)
    const location = created.headers.get('location') ?? ''
    assert.match(location, /^\/documents\/doc_[a-f0-9]{12}$/)
    const id = location.split('/')[2] ?? ''

    const detail = await app.root.router.request(location)
    assert.equal(detail.status, 200)
    const html = await detail.text()
    assert.match(html, /Angebot für Herrn Novák/)
    assert.match(html, /<span class="kind">INVOICE DRAFT<\/span>/)
    assert.match(html, /<span class="stamp">DRAFT<\/span>/)
    assert.match(html, /class="draft-note">DRAFT - not a tax document/)
    assert.match(html, /<h3>Leistungen<\/h3>/)
    assert.match(html, /<li>Beratung<\/li>/)
    assert.match(html, /475,00 €/)
    assert.match(html, /href="\/documents\/doc_[a-f0-9]+\/files\/pdf\?version=1"/)
    assert.match(html, /href="\/documents\/doc_[a-f0-9]+\/files\/docx\?version=1"/)
    assert.match(html, /href="\/documents\/doc_[a-f0-9]+\/edit"/)
    assert.match(html, /href="\/documents\/doc_[a-f0-9]+\/delete"/)
    assert.match(html, /<strong>Version 1<\/strong>/)

    const read = app.root.documents.read({ id }) as { is_draft: boolean; files: Array<{ format: string }> }
    assert.equal(read.is_draft, true)
    assert.deepEqual(read.files.map((file) => file.format), ['pdf', 'docx'])
  }))

test('the list shows every document with its kind and formats, and search narrows it', () =>
  withApp(async (app) => {
    const first = await app.root.documents.create({ title: 'Angebot für Herrn Novák', kind: 'offer', format: 'both', text: 'Grüße aus München' })
    const second = await app.root.documents.create({ title: 'Письмо', kind: 'meeting_notes', text: 'Съешь ещё этих булок', format: 'docx' })
    const page = await (await app.root.router.request('/')).text()
    assert.match(page, /2 documents/)
    assert.match(page, /Angebot für Herrn Novák/)
    assert.match(page, /Письмо/)
    assert.match(page, /<span class="pill">Offer<\/span>/)
    assert.match(page, /<span class="pill">DOCX<\/span>/)
    assert.match(page, /v1/)

    const found = await (await app.root.router.request('/?q=%D0%B1%D1%83%D0%BB%D0%BE%D0%BA')).text()
    assert.match(found, /1 result for “булок”/)
    assert.match(found, /Письмо/)
    assert.doesNotMatch(found, /Angebot für Herrn Novák/)
    const none = await (await app.root.router.request('/?q=zzz')).text()
    assert.match(none, /Nothing found/)
    assert.match(none, /No document has “zzz”/)

    // Diacritics and case do not matter; the query is escaped when shown.
    const folded = await (await app.root.router.request('/?q=ANGEBOT')).text()
    assert.match(folded, /1 result for “ANGEBOT”/)
    const hostile = await (await app.root.router.request('/?q=%3Cscript%3Ealert(1)%3C%2Fscript%3E')).text()
    assert.ok(!hostile.includes('<script>alert(1)</script>'))
    assert.match(hostile, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    assert.ok(hostile.includes(second.id) || hostile.includes('Nothing found'))
    assert.ok(page.includes(`/documents/${first.id}`))
    assert.ok(found.includes(`/documents/${second.id}`))
  }))

test('text from another box is escaped everywhere on the page: title, text, parties and items', () =>
  withApp(async (app) => {
    const hostileTitle = `A <script>alert("t")</script> & 'x'`
    const created = await app.root.documents.create({
      title: hostileTitle,
      kind: 'offer',
      text: '<img src=x onerror=alert(1)> & <b>fett</b>\n\n## <i>Heading</i>\n- <svg onload=alert(2)>',
      recipient: '<b>Herr</b> Novak',
      sender: '<script>evil()</script>',
      reference: '"><script>ref()</script>',
      items: [{ description: '<i>item</i>', quantity: '<b>1</b>', unit_price: '"><x>', amount: '<script>amt()</script>' }],
    })
    for (const path of ['/', `/documents/${created.id}`, `/documents/${created.id}/edit`, `/documents/${created.id}/delete`]) {
      const response = await app.root.router.request(path)
      assert.equal(response.status, 200, path)
      const html = await response.text()
      for (const raw of ['<script>alert', '<img src=x', '<svg onload', '<script>evil', '<script>ref', '<script>amt', '<b>Herr</b>', '<i>item</i>', '<i>Heading</i>']) {
        assert.ok(!html.includes(raw), `${path} must not contain raw markup ${raw}`)
      }
    }
    const detail = await (await app.root.router.request(`/documents/${created.id}`)).text()
    assert.match(detail, /&lt;img src=x onerror=alert\(1\)&gt;/)
    assert.match(detail, /&lt;script&gt;alert\(&quot;t&quot;\)&lt;\/script&gt;/)
    assert.ok(detail.includes('A &lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt; &amp; &#39;x&#39;'))
    assert.match(detail, /&lt;i&gt;item&lt;\/i&gt;/)
    assert.match(detail, /&lt;b&gt;1&lt;\/b&gt;/)
  }))

test('broken form input is refused with a 400 page that keeps what was typed and saves nothing', () =>
  withApp(async (app) => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [formValues({ title: 'x'.repeat(201) }), /title is longer than 200 characters/],
      [formValues({ date: '2026-02-30' }), /not a day of the calendar/],
      [formValues({ text: '   ' }), /text is required/],
      [formValues({ kind: 'invoice' }), /kind must be one of/],
      [formValues({ items: 'a | b | c | d | e' }), /more than four parts/],
      [formValues({ items: '| nur Betrag' }), /needs a description/],
    ]
    for (const [values, pattern] of cases) {
      const response = await app.root.router.request('/new', formPost(values))
      assert.equal(response.status, 400)
      const html = await response.text()
      assert.match(html, /role="alert"/)
      assert.match(html, pattern)
      assert.ok(html.includes('value="Angebot für Herrn Novák"') || html.includes('value="xxxx'), 'the typed title is kept')
    }
    assert.equal(app.root.documents.list({}).total, 0)
  }))

test('the edit form saves a new version, keeps the old one, and both can be viewed and downloaded', () =>
  withApp(async (app) => {
    const created = await app.root.documents.create(operationInput(sampleInput({ formats: ['pdf'] })))
    const editPage = await app.root.router.request(`/documents/${created.id}/edit`)
    assert.equal(editPage.status, 200)
    const editHtml = await editPage.text()
    assert.match(editHtml, /value="Angebot für Herrn Novák"/)
    assert.match(editHtml, /Sehr geehrter Herr Novák,/)
    assert.match(editHtml, /Beratung und Planung \| 5 h \| 95,00 € \| 475,00 €/)
    assert.match(editHtml, /Save as new version/)
    assert.match(editHtml, /The previous version is kept/)

    const before = app.root.documents.download(created.id, 'pdf', 1)?.bytes
    const saved = await app.root.router.request(
      `/documents/${created.id}/edit`,
      formPost(formValues({ title: 'Angebot, zweite Fassung', format: 'both', text: 'Neuer Text für Herrn Novák.\n\n- Punkt eins', items: 'Nur eine Position' })),
    )
    assert.equal(saved.status, 303)
    assert.equal(saved.headers.get('location'), `/documents/${created.id}`)

    const current = await (await app.root.router.request(`/documents/${created.id}`)).text()
    assert.match(current, /Angebot, zweite Fassung/)
    assert.match(current, /Neuer Text für Herrn Novák/)
    assert.match(current, /Punkt eins/)
    assert.match(current, /Nur eine Position/)
    assert.match(current, /<strong>Version 2<\/strong> <span class="pill ok">Current<\/span>/)
    assert.match(current, /<strong>Version 1<\/strong>/)
    assert.match(current, /href="\/documents\/doc_[a-f0-9]+\/edit">Edit<\/a>/)
    assert.match(current, /files\/pdf\?version=2/)
    assert.match(current, /files\/docx\?version=2/)

    const old = await (await app.root.router.request(`/documents/${created.id}?version=1`)).text()
    assert.match(old, /Viewing version 1 of 2; the older version is kept/)
    assert.match(old, /Angebot für Herrn Novák/)
    assert.match(old, /Sehr geehrter Herr Novák,/)
    assert.match(old, /files\/pdf\?version=1/)
    assert.doesNotMatch(old, /files\/docx\?version=1/)
    const oldDownload = await app.root.router.request(`/documents/${created.id}/files/pdf?version=1`)
    assert.equal(oldDownload.status, 200)
    assert.deepEqual(Buffer.from(await oldDownload.arrayBuffer()), before)
    assert.equal((await app.root.router.request(`/documents/${created.id}/files/docx?version=1`)).status, 404)
    assert.equal((await app.root.router.request(`/documents/${created.id}?version=9`)).status, 404)
    assert.equal((await app.root.router.request(`/documents/${created.id}?version=abc`)).status, 404)

    const broken = await app.root.router.request(`/documents/${created.id}/edit`, formPost(formValues({ title: '' })))
    assert.equal(broken.status, 400)
    assert.match(await broken.text(), /title is required/)
    assert.equal(app.root.documents.read({ id: created.id, version: 2 }) !== undefined, true)
    assert.equal(app.root.documents.read({ id: created.id }).version, 2)
  }))

test('delete asks on its own page first, then removes the document and all versions', () =>
  withApp(async (app) => {
    const created = await app.root.documents.create(operationInput(sampleInput()))
    await app.root.documents.update({ id: created.id, text: 'Zweite Fassung' })

    const confirm = await app.root.router.request(`/documents/${created.id}/delete`)
    assert.equal(confirm.status, 200)
    const confirmHtml = await confirm.text()
    assert.match(confirmHtml, /Delete “Angebot für Herrn Novák”\?/)
    assert.match(confirmHtml, /all 2 versions/)
    assert.match(confirmHtml, /cannot be undone/)
    assert.match(confirmHtml, new RegExp(`action="/documents/${created.id}/delete"`))
    assert.equal(app.root.documents.list({}).total, 1, 'viewing the confirmation deletes nothing')

    const deleted = await app.root.router.request(`/documents/${created.id}/delete`, formPost({}))
    assert.equal(deleted.status, 303)
    assert.equal(deleted.headers.get('location'), '/')
    assert.equal(app.root.documents.list({}).total, 0)
    assert.equal((await app.root.router.request(`/documents/${created.id}`)).status, 404)
    assert.equal((await app.root.router.request(`/documents/${created.id}/edit`)).status, 404)
    assert.equal((await app.root.router.request(`/documents/${created.id}/delete`)).status, 404)
    assert.equal((await app.root.router.request(`/documents/${created.id}/files/pdf`)).status, 404)
  }))

test('writes are refused when the platform says the person may not edit this box; reading stays open', async () => {
  const home = await scratchHome('ui-')
  try {
    const service = new DocumentService({ home })
    const existing = await service.create(operationInput(sampleInput()))
    let allow = false
    const app = new Acryl().route('/', uiApp(service, { mayEdit: async () => allow }))
    assert.equal((await app.request('/')).status, 200)
    assert.equal((await app.request(`/documents/${existing.id}`)).status, 200)

    const newForm = await app.request('/new', formPost(formValues()))
    assert.equal(newForm.status, 403)
    assert.match(await newForm.text(), /Not allowed/)
    const edit = await app.request(`/documents/${existing.id}/edit`, formPost(formValues({ title: 'Geändert' })))
    assert.equal(edit.status, 403)
    const del = await app.request(`/documents/${existing.id}/delete`, formPost({}))
    assert.equal(del.status, 403)
    assert.equal(service.list({}).total, 1)
    assert.equal(service.read({ id: existing.id }).title, 'Angebot für Herrn Novák')

    allow = true
    assert.equal((await app.request('/new', formPost(formValues()))).status, 303)
    assert.equal(service.list({}).total, 2)
  } finally {
    await removeHome(home)
  }
})

test('form posts without a same-origin header are refused (csrf) and change nothing', () =>
  withApp(async (app) => {
    const noOrigin = await app.root.router.request('/new', {
      method: 'POST',
      body: new URLSearchParams(formValues()),
    })
    assert.equal(noOrigin.status, 403)
    const wrongOrigin = await app.root.router.request('/new', formPost(formValues(), { origin: 'http://evil.example' }))
    assert.equal(wrongOrigin.status, 403)
    assert.equal(app.root.documents.list({}).total, 0)
  }))
