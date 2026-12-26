import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Acryl } from '@acryldev/blends'
import { DocumentService } from '../plugins/documents/service.ts'
import { uiApp } from '../plugins/documents/ui.ts'
import { formPost, operationInput, removeHome, sampleInput, scratchHome, withApp } from './support.ts'

const formValues = (overrides: Record<string, string> = {}): Record<string, string> => ({
  title: 'Angebot für Herrn Novák',
  kind: 'offer',
  language: 'en',
  format: 'pdf',
  reference: 'ANG-2026-042',
  date: '2026-12-26',
  recipient: 'Herrn Jan Novák\nDlouhá 12',
  sender: 'Muster GmbH\nStraße 17',
  text: 'Sehr geehrter Herr Novák,\n\n## Leistungen\n- Beratung\n- Lieferung',
  'item-description-0': 'Beratung',
  'item-quantity-0': '5 h',
  'item-unit_price-0': '95,00 €',
  'item-amount-0': '475,00 €',
  'item-description-1': 'Lieferung',
  'item-quantity-1': '1',
  'item-unit_price-1': '850,00 €',
  'item-amount-1': '850,00 €',
  ...overrides,
})

const EMPTY_ITEM_1 = {
  'item-description-1': '',
  'item-quantity-1': '',
  'item-unit_price-1': '',
  'item-amount-1': '',
}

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
    assert.match(html, /Reference: ANG-2026-042/)
    assert.match(html, /Date: 26 December 2026/)
    assert.match(html, /<h3>Leistungen<\/h3>/)
    assert.match(html, /<li>Beratung<\/li>/)
    assert.match(html, /475,00 €/)
    // Without a [items] line the table stands before the first heading, after the intro paragraph.
    assert.ok(html.indexOf('<table>') < html.indexOf('<h3>Leistungen</h3>'))
    assert.ok(html.indexOf('Sehr geehrter Herr Novák,') < html.indexOf('<table>'))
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
      [formValues({ language: 'fr' }), /language must be one of en, de, cs, es, ru, uk/],
      [formValues({ 'item-description-0': '' }), /items\[0\]\.description is required/],
      [formValues({ 'item-quantity-1': 'x'.repeat(41) }), /items\[1\]\.quantity is longer than 40 characters/],
      [formValues({ 'item-description-0': 'x'.repeat(301) }), /items\[0\]\.description is longer than 300 characters/],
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
    // The items are one row of separate fields per column, not a "|" text.
    assert.match(editHtml, /name="item-description-0" value="Beratung und Planung"/)
    assert.match(editHtml, /name="item-quantity-0" value="5 h"/)
    assert.match(editHtml, /name="item-unit_price-0" value="95,00 €"/)
    assert.match(editHtml, /name="item-amount-0" value="475,00 €"/)
    assert.match(editHtml, /name="item-description-1" value="Lieferung und Montage"/)
    assert.match(editHtml, /id="add-item"/)
    assert.match(editHtml, /id="item-row-template"/)
    assert.match(editHtml, /class="btn small danger remove-item"/)
    assert.ok(!editHtml.includes('name="items"'))
    // The language select shows the document's language (sampleInput is German) selected.
    assert.match(editHtml, /<select name="language">.*<option value="de" selected>Deutsch<\/option>/)
    assert.match(editHtml, /Save as new version/)
    assert.match(editHtml, /The previous version is kept/)

    const before = app.root.documents.download(created.id, 'pdf', 1)?.bytes
    const saved = await app.root.router.request(
      `/documents/${created.id}/edit`,
      formPost(
        formValues({
          title: 'Angebot, zweite Fassung',
          language: 'de',
          format: 'both',
          text: 'Neuer Text für Herrn Novák.\n\n## Positionen\n\n[items]\n\n- Punkt eins',
          'item-description-0': 'Nur eine Position',
          'item-quantity-0': '',
          'item-unit_price-0': '',
          'item-amount-0': '',
          ...EMPTY_ITEM_1,
        }),
      ),
    )
    assert.equal(saved.status, 303)
    assert.equal(saved.headers.get('location'), `/documents/${created.id}`)

    const savedDetail = app.root.documents.read({ id: created.id })
    assert.equal(savedDetail.items.length, 1)
    assert.equal(savedDetail.items[0]?.description, 'Nur eine Position')
    assert.equal(savedDetail.language, 'de')

    const current = await (await app.root.router.request(`/documents/${created.id}`)).text()
    assert.match(current, /Angebot, zweite Fassung/)
    assert.match(current, /Neuer Text für Herrn Novák/)
    assert.match(current, /Punkt eins/)
    assert.match(current, /Nur eine Position/)
    assert.doesNotMatch(current, /Lieferung und Montage/)
    assert.match(current, /<span class="kind">ANGEBOT<\/span>/)
    assert.match(current, /Referenz: ANG-2026-042/)
    assert.match(current, /Datum: 26\.12\.2026/)
    assert.match(current, /<th>Beschreibung<\/th>/)
    // "[items]" after the heading: the table stands after the heading and before the bullets.
    assert.ok(current.indexOf('<h3>Positionen</h3>') < current.indexOf('<table>'))
    assert.ok(current.indexOf('<table>') < current.indexOf('<li>Punkt eins</li>'))
    assert.ok(!current.includes('[items]'))
    assert.match(current, /<strong>Version 2<\/strong> <span class="pill ok">Current<\/span>/)
    assert.match(current, /<strong>Version 1<\/strong>/)
    assert.match(current, /href="\/documents\/doc_[a-f0-9]+\/edit">Edit<\/a>/)
    assert.match(current, /files\/pdf\?version=2/)
    assert.match(current, /files\/docx\?version=2/)

    const old = await (await app.root.router.request(`/documents/${created.id}?version=1`)).text()
    assert.match(old, /Viewing version 1 of 2; the older version is kept/)
    assert.match(old, /Angebot für Herrn Novák/)
    assert.match(old, /Sehr geehrter Herr Novák,/)
    // The old version keeps its own language: German labels and the German date.
    assert.match(old, /<span class="kind">ANGEBOT<\/span>/)
    assert.match(old, /Datum: 26\.12\.2026/)
    assert.doesNotMatch(old, /<span class="kind">OFFER<\/span>/)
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

test('the item editor sends one field per column, keeps row order, skips empty rows and has add and remove controls', () =>
  withApp(async (app) => {
    const newPage = await (await app.root.router.request('/new')).text()
    for (const field of ['description', 'quantity', 'unit_price', 'amount']) {
      assert.ok(newPage.includes(`name="item-${field}-0"`), `new form has item-${field}-0`)
    }
    assert.match(newPage, /id="add-item">\+ Add item<\/button>/)
    assert.match(newPage, /id="item-row-template"/)
    assert.match(newPage, /class="btn small danger remove-item"/)
    assert.match(newPage, /data-next-index="1"/)
    assert.match(newPage, /template\.innerHTML\.replaceAll\('__INDEX__'/)
    assert.ok(!newPage.includes('name="items"'))
    assert.match(newPage, /<select name="language">.*<option value="en" selected>English<\/option>/)

    // An all-empty item row is skipped and the marker [items] disappears when there are no items.
    const emptyRow = formValues({
      text: 'Nur Text\n\n[items]',
      'item-description-0': '   ',
      'item-quantity-0': '',
      'item-unit_price-0': '',
      'item-amount-0': '',
      ...EMPTY_ITEM_1,
    })
    const emptied = await app.root.router.request('/new', formPost(emptyRow))
    assert.equal(emptied.status, 303)
    const emptyId = (emptied.headers.get('location') ?? '').split('/')[2] ?? ''
    const emptyDetail = await (await app.root.router.request(`/documents/${emptyId}`)).text()
    assert.ok(!emptyDetail.includes('<table'))
    assert.ok(!emptyDetail.includes('[items]'))
    const emptyRead = app.root.documents.read({ id: emptyId }) as { items: unknown[] }
    assert.deepEqual(emptyRead.items, [])

    // Rows may carry the indices left after rows were removed; they are read in index order (2 before 5 here).
    const gapped = formValues({
      title: 'Lücken',
      text: 'Einleitung\n\n## Positionen\n\n[items]\n\nSchluss',
      ...EMPTY_ITEM_1,
      'item-description-0': '',
      'item-quantity-0': '',
      'item-unit_price-0': '',
      'item-amount-0': '',
      'item-description-5': 'Zweite Zeile',
      'item-quantity-5': '2',
      'item-unit_price-5': '20,00 €',
      'item-amount-5': '40,00 €',
      'item-description-2': 'Erste Zeile',
      'item-quantity-2': '1',
      'item-unit_price-2': '10,00 €',
      'item-amount-2': '10,00 €',
    })
    const gappedResponse = await app.root.router.request('/new', formPost(gapped))
    assert.equal(gappedResponse.status, 303)
    const gappedId = (gappedResponse.headers.get('location') ?? '').split('/')[2] ?? ''
    const gappedRead = app.root.documents.read({ id: gappedId }) as { items: Array<{ description: string; quantity: string; unit_price: string }> }
    assert.deepEqual(gappedRead.items.map((item) => item.description), ['Erste Zeile', 'Zweite Zeile'])
    assert.equal(gappedRead.items[0]?.quantity, '1')
    assert.equal(gappedRead.items[0]?.unit_price, '10,00 €')
    const gappedDetail = await (await app.root.router.request(`/documents/${gappedId}`)).text()
    assert.ok(gappedDetail.indexOf('Einleitung') < gappedDetail.indexOf('Positionen'))
    assert.ok(gappedDetail.indexOf('<table>') < gappedDetail.indexOf('Schluss'))
    assert.ok(gappedDetail.indexOf('Erste Zeile') < gappedDetail.indexOf('Zweite Zeile'))
  }))

test('changing the language on the edit form changes the labels and date in the preview, and the old version keeps its language', () =>
  withApp(async (app) => {
    const createdResponse = await app.root.router.request(
      '/new',
      formPost(
        formValues({
          title: 'Rechnung für Herrn Novák',
          kind: 'invoice_draft',
          language: 'de',
          format: 'both',
          text: 'Sehr geehrter Herr Novák,\n\n## Positionen\n\n[items]\n\nMit freundlichen Grüßen',
        }),
      ),
    )
    assert.equal(createdResponse.status, 303)
    const id = (createdResponse.headers.get('location') ?? '').split('/')[2] ?? ''
    const german = await (await app.root.router.request(`/documents/${id}`)).text()
    for (const expected of ['lang="de"', '<span class="kind">RECHNUNGSENTWURF</span>', '<span class="stamp">ENTWURF</span>', 'Referenz: ANG-2026-042', 'Datum: 26.12.2026', '<th>Beschreibung</th>', '<th class="num">Menge</th>', '<th class="num">Einzelpreis</th>', '<th class="num">Betrag</th>', 'ENTWURF - kein Steuerdokument']) {
      assert.ok(german.includes(expected), `German preview has ${expected}`)
    }
    for (const english of ['>DRAFT<', 'INVOICE DRAFT', 'Reference: ANG-2026-042', 'Date: 26 December 2026', '<th>Description</th>', 'not a tax document']) {
      assert.ok(!german.includes(english), `German preview has no ${english}`)
    }
    // Reference on the left and date on the right are two items of one flex row (one line).
    assert.ok(german.includes('<div class="meta"><p>Referenz: ANG-2026-042</p><p class="right">Datum: 26.12.2026</p></div>'))
    assert.ok(german.includes('.paper .meta{color:#6b7280;font-size:.86rem;margin:0 0 14px;display:flex;justify-content:space-between'))

    const editHtml = await (await app.root.router.request(`/documents/${id}/edit`)).text()
    assert.match(editHtml, /<select name="language">.*<option value="de" selected>Deutsch<\/option>/)

    const changed = await app.root.router.request(
      `/documents/${id}/edit`,
      formPost(formValues({ title: 'Rechnung für Herrn Novák', kind: 'invoice_draft', language: 'cs', format: 'pdf', ...EMPTY_ITEM_1 })),
    )
    assert.equal(changed.status, 303)
    const czech = await (await app.root.router.request(`/documents/${id}`)).text()
    for (const expected of ['lang="cs"', '<span class="kind">NÁVRH FAKTURY</span>', '<span class="stamp">NÁVRH</span>', 'Označení: ANG-2026-042', 'Datum: 26. 12. 2026', 'NÁVRH - není daňový doklad']) {
      assert.ok(czech.includes(expected), `Czech preview has ${expected}`)
    }
    const oldGerman = await (await app.root.router.request(`/documents/${id}?version=1`)).text()
    assert.ok(oldGerman.includes('<span class="kind">RECHNUNGSENTWURF</span>'))
    assert.ok(oldGerman.includes('Datum: 26.12.2026'))
    assert.ok(oldGerman.includes('<th>Beschreibung</th>'))
  }))
