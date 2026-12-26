/**
 * The person's page: the list with search, the preview of a document (like the file reads), the edit form (a save makes
 * a new version and keeps the old), downloads of every version, and deletion behind a confirmation page. Server-rendered
 * HTML with one small stylesheet, readable on a phone; every piece of text from a document is HTML-escaped. Writes ask
 * the platform whether the person may edit this box (kit.permissions.may); outside a box the one local user may.
 */
import type { Context } from '@deepseek-ai/cordis'
import { Acryl, type Context as RouteContext } from '@acryldev/blends'
import { csrf } from '@acryldev/blends/csrf'
import { trimTrailingSlash } from '@acryldev/blends/trailing-slash'
import { DocumentError } from './errors.ts'
import { formatDocumentDate, labelsOf, type DocumentLabels } from './i18n.ts'
import { formatOf, KINDS, LANGUAGES, layoutBlocks, type DocumentKind } from './model.ts'
import type {
  DocumentDetailView,
  DocumentRecord,
  DocumentService,
  DocumentSummaryView,
} from './service.ts'

export interface UiOptions {
  /** Whether the person behind this request may change documents in this box. */
  readonly mayEdit?: (request: Request) => Promise<boolean>
}

const esc = (value: unknown): string =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

/** The prefix the app is mounted under (the frame and a WebBoxes box serve it at /app); empty on its own server. */
export function requestPrefix(request: Request): string {
  const pathname = new URL(request.url).pathname
  return pathname === '/app' || pathname.startsWith('/app/') ? '/app' : ''
}

function requestOrigin(request: Request): string {
  const url = new URL(request.url)
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? url.host
  const proto = forwarded !== undefined && forwarded !== '' ? forwarded : url.protocol.replace(/:$/, '')
  return `${proto}://${host}`
}

function formatStamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date)
  } catch {
    return iso
  }
}

const ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/></svg>`

const CSS = `
:root{color-scheme:light dark;--bg:#f3f0e8;--surface:#fffdf9;--surface-2:#f8f5ee;--ink:#1c2430;--muted:#657080;--line:#ddd6c8;--accent:#20564a;--accent-ink:#ffffff;--danger:#b42318;--danger-bg:#fdecea;--chip:#eae4d6;--paper:#ffffff;--paper-ink:#16181c;--paper-line:#d9d4c7;--shadow:0 1px 2px rgba(28,36,48,.06),0 8px 24px rgba(28,36,48,.06)}
@media (prefers-color-scheme:dark){:root{--bg:#12161c;--surface:#1a2028;--surface-2:#202730;--ink:#e8ecf1;--muted:#98a2b3;--line:#2e3742;--accent:#7fc8b4;--accent-ink:#0d1a17;--danger:#ff8a7a;--danger-bg:#3a1d1a;--chip:#28313c;--paper:#f7f5ef;--paper-ink:#16181c;--paper-line:#d9d4c7;--shadow:0 1px 2px rgba(0,0,0,.4)}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
a{color:var(--accent)}
.wrap{max-width:880px;margin:0 auto;padding:0 18px 64px}
.bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:22px 0 18px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:1.15rem;text-decoration:none;color:var(--ink);letter-spacing:-.01em}
.brand svg{width:26px;height:26px;color:var(--accent)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--line);background:var(--surface);color:var(--ink);padding:8px 14px;border-radius:10px;font:inherit;font-weight:600;font-size:.92rem;text-decoration:none;cursor:pointer;line-height:1.25}
.btn:hover{border-color:var(--accent)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.btn.danger{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 40%,var(--line))}
.btn.ghost{background:transparent;border-color:transparent;color:var(--muted)}
.btn.small{padding:6px 10px;font-size:.85rem}
input,select,textarea,button{font:inherit}
.search{display:flex;gap:8px;margin:4px 0 12px;flex-wrap:wrap}
.search input{flex:1;min-width:0;padding:10px 13px;border-radius:10px;border:1px solid var(--line);background:var(--surface);color:var(--ink)}
.search input:focus-visible,.form input:focus-visible,.form select:focus-visible,.form textarea:focus-visible,.btn:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.count{color:var(--muted);font-size:.88rem;margin:0 0 12px}
.docs{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.doc-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow)}
.doc-card a.doc-link{display:flex;flex-direction:column;gap:6px;padding:14px 16px;color:inherit;text-decoration:none;border-radius:14px}
.doc-card a.doc-link:hover .doc-title{color:var(--accent)}
.doc-title{font-weight:700;font-size:1.05rem;letter-spacing:-.01em;overflow-wrap:anywhere}
.doc-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pills{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;background:var(--chip);color:var(--ink);font-size:.76rem;font-weight:600;letter-spacing:.02em}
.pill.draft{background:var(--danger-bg);color:var(--danger)}
.pill.ok{background:color-mix(in srgb,var(--accent) 16%,transparent);color:var(--accent)}
.doc-meta{color:var(--muted);font-size:.82rem;margin-left:auto}
.empty{background:var(--surface);border:1px dashed var(--line);border-radius:16px;padding:36px 22px;text-align:center;color:var(--muted)}
.empty h2{margin:0 0 6px;color:var(--ink);font-size:1.1rem}
.empty p{margin:0 0 14px}
.back{margin:2px 0 10px;font-size:.9rem}
.head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:14px}
.head h1{margin:0 0 6px;font-size:1.55rem;line-height:1.2;letter-spacing:-.02em;overflow-wrap:anywhere}
.actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.notice{background:var(--surface-2);border:1px solid var(--line);border-radius:10px;padding:9px 12px;font-size:.9rem;margin:0 0 14px}
.paper{background:var(--paper);color:var(--paper-ink);border:1px solid var(--paper-line);border-radius:4px;box-shadow:0 2px 6px rgba(0,0,0,.06),0 18px 40px rgba(28,36,48,.10);padding:40px 44px 34px;max-width:760px;margin:0 auto 22px;font-size:15px;line-height:1.55}
.paper .sheet-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:8px}
.paper .kind{font-size:.74rem;font-weight:700;letter-spacing:.08em;color:#6b7280}
.paper .stamp{display:inline-block;background:#b42318;color:#fff;font-weight:800;letter-spacing:.06em;font-size:.8rem;padding:3px 10px;border-radius:4px}
.paper h2{font-size:1.65rem;line-height:1.2;margin:0 0 10px;letter-spacing:-.015em;overflow-wrap:anywhere}
.paper .meta{color:#6b7280;font-size:.86rem;margin:0 0 14px;display:flex;justify-content:space-between;gap:12px;align-items:baseline}
.paper .meta p{margin:0;min-width:0}
.paper .meta p.right{text-align:right;white-space:nowrap}
.paper .party{margin:0 0 12px;white-space:pre-line;overflow-wrap:anywhere}
.paper .party.sender{color:#6b7280;font-size:.88rem}
.paper hr{border:0;border-top:1px solid var(--paper-line);margin:16px 0 18px}
.paper .body h3{font-size:1.05rem;margin:18px 0 6px;letter-spacing:-.01em}
.paper .body p{margin:0 0 12px;overflow-wrap:anywhere}
.paper .body ul{margin:0 0 12px;padding-left:1.25rem}
.paper .body li{margin:0 0 4px;overflow-wrap:anywhere}
.table-wrap{overflow-x:auto;margin:14px 0 16px}
.paper table{width:100%;border-collapse:collapse;font-size:.9rem;table-layout:fixed}
.paper th:nth-child(1),.paper td:nth-child(1){width:40%}
.paper th:nth-child(2),.paper td:nth-child(2){width:12%}
.paper th:nth-child(3),.paper td:nth-child(3){width:22%}
.paper th:nth-child(4),.paper td:nth-child(4){width:26%}
.paper th{text-align:left;font-size:.72rem;text-transform:uppercase;letter-spacing:.05em;color:#6b7280;padding:6px 8px;border-bottom:1.5px solid var(--paper-line)}
.paper td{padding:7px 8px;border-bottom:1px solid #e7e2d6;vertical-align:top;overflow-wrap:anywhere}
.paper th.num,.paper td.num{text-align:right;white-space:nowrap}
.paper .draft-note{margin:18px 0 0;color:#b42318;font-weight:700;font-size:.82rem}
.versions{max-width:760px;margin:0 auto;background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:14px 18px}
.versions h2{font-size:.95rem;margin:0 0 8px}
.versions ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.versions li{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:.9rem}
.muted{color:var(--muted)}
.form{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px;box-shadow:var(--shadow);display:flex;flex-direction:column;gap:14px;max-width:760px;margin:0 auto}
.form label{display:flex;flex-direction:column;gap:5px;font-weight:600;font-size:.9rem}
.form label small{font-weight:400;color:var(--muted);font-size:.83rem;line-height:1.45}
.form input,.form select,.form textarea{width:100%;padding:9px 11px;border-radius:9px;border:1px solid var(--line);background:var(--bg);color:var(--ink);font-weight:400}
.form textarea{resize:vertical;line-height:1.5}
.form .row{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}
.form .actions{justify-content:flex-start;margin-top:2px}
.items-editor{border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:0;display:flex;flex-direction:column;gap:8px;min-width:0}
.items-editor legend{font-weight:600;font-size:.9rem;padding:0 4px}
.items-editor .hint{margin:0;color:var(--muted);font-size:.83rem;line-height:1.45}
.item-row{display:flex;flex-direction:column;gap:6px;padding:10px 0 6px;border-top:1px solid var(--line)}
.item-row:first-child{border-top:0;padding-top:0}
.form .item-row label{font-weight:500;font-size:.8rem;color:var(--muted);gap:3px}
.form .item-row input{padding:7px 9px;font-size:.95rem}
.item-nums{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.item-row .remove-item{align-self:flex-start}
#add-item{align-self:flex-start}
.error{background:var(--danger-bg);color:var(--danger);border:1px solid color-mix(in srgb,var(--danger) 35%,transparent);border-radius:10px;padding:10px 12px;font-size:.92rem;max-width:760px;margin:0 auto 12px;font-weight:600}
.confirm{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:22px;max-width:560px;margin:20px auto;box-shadow:var(--shadow)}
.confirm h1{margin-top:0;font-size:1.3rem;overflow-wrap:anywhere}
.confirm p{color:var(--muted)}
.confirm .actions{margin-top:16px}
@media (max-width:560px){.wrap{padding:0 14px 48px}.bar{padding:16px 0 12px}.paper{padding:24px 20px 22px}.paper h2{font-size:1.35rem}.paper table{font-size:.78rem}.paper th{font-size:.64rem;padding:5px 3px}.paper td{padding:6px 3px}.doc-meta{margin-left:0}.head h1{font-size:1.3rem}.actions .btn{flex:1 1 auto}}
`

function shell(title: string, prefix: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Documents</title>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
<header class="bar"><a class="brand" href="${prefix}/">${ICON}<span>Documents</span></a><a class="btn primary" href="${prefix}/new">New document</a></header>
${body}
</div>
</body>
</html>`
}

function pillsOf(summary: { kind: DocumentKind; is_draft: boolean; formats: readonly string[]; version: number }, withVersion = true): string {
  const parts: string[] = []
  parts.push(`<span class="pill${summary.is_draft ? ' draft' : ''}">${esc(labelsOf('en').kindName[summary.kind])}</span>`)
  for (const format of summary.formats) parts.push(`<span class="pill">${format === 'pdf' ? 'PDF' : 'DOCX'}</span>`)
  if (withVersion) parts.push(`<span class="pill">v${String(summary.version)}</span>`)
  return `<span class="pills">${parts.join('')}</span>`
}

function listPage(service: DocumentService, query: string, prefix: string): string {
  const documents = service.search(query)
  const cleanQuery = query.trim()
  const heading = cleanQuery === ''
    ? `${String(documents.length)} document${documents.length === 1 ? '' : 's'}`
    : `${String(documents.length)} result${documents.length === 1 ? '' : 's'} for “${esc(cleanQuery)}”`
  const rows = documents.map(
    (document) => `<li class="doc-card"><a class="doc-link" href="${prefix}/documents/${encodeURIComponent(document.id)}"><span class="doc-title">${esc(document.title)}</span><span class="doc-foot">${pillsOf(document)}<span class="doc-meta">Updated ${esc(formatStamp(document.updated_at))}</span></span></a></li>`,
  )
  const list = documents.length > 0
    ? `<ul class="docs">${rows.join('')}</ul>`
    : cleanQuery === ''
      ? `<div class="empty"><h2>No documents yet</h2><p>Ask an agent to write a letter, offer or draft, or create one yourself.</p><a class="btn primary" href="${prefix}/new">New document</a></div>`
      : `<div class="empty"><h2>Nothing found</h2><p>No document has “${esc(cleanQuery)}” in its title or text.</p><a class="btn" href="${prefix}/">Show all documents</a></div>`
  const body = `<main>
<form class="search" method="get" action="${prefix}/" role="search">
  <input type="search" name="q" value="${esc(cleanQuery)}" placeholder="Search title and text" aria-label="Search documents" maxlength="100">
  <button class="btn" type="submit">Search</button>
  ${cleanQuery === '' ? '' : `<a class="btn ghost" href="${prefix}/">Clear</a>`}
</form>
<p class="count">${heading}</p>
${list}
</main>`
  return shell('Documents', prefix, body)
}

function itemsPreview(detail: DocumentDetailView, labels: DocumentLabels): string {
  if (detail.items.length === 0) return ''
  return `<div class="table-wrap"><table><thead><tr><th>${esc(labels.table.description)}</th><th class="num">${esc(labels.table.quantity)}</th><th class="num">${esc(labels.table.unitPrice)}</th><th class="num">${esc(labels.table.amount)}</th></tr></thead><tbody>${detail.items
    .map(
      (item) => `<tr><td>${esc(item.description)}</td><td class="num">${esc(item.quantity)}</td><td class="num">${esc(item.unit_price)}</td><td class="num">${esc(item.amount)}</td></tr>`,
    )
    .join('')}</tbody></table></div>`
}

function previewHtml(detail: DocumentDetailView): string {
  const labels = labelsOf(detail.language)
  const draft = detail.is_draft
  const printedDate = formatDocumentDate(detail.date, detail.language)
  const blocks = layoutBlocks(detail.text, detail.items.length > 0)
    .map((block) => {
      if (block.type === 'heading') return `<h3>${esc(block.text)}</h3>`
      if (block.type === 'bullets') return `<ul>${block.items.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>`
      if (block.type === 'items') return itemsPreview(detail, labels)
      return `<p>${block.lines.map((line) => esc(line)).join('<br>')}</p>`
    })
    .join('')
  const meta: string[] = []
  if (detail.reference !== '') meta.push(`<p>${esc(labels.reference)}: ${esc(detail.reference)}</p>`)
  if (printedDate !== '') meta.push(`<p class="right">${esc(labels.date)}: ${esc(printedDate)}</p>`)
  return `<article class="paper" lang="${detail.language}">
  <div class="sheet-top"><span class="kind">${esc(labels.kind[detail.kind])}</span>${draft ? `<span class="stamp">${esc(labels.draftTitle)}</span>` : ''}</div>
  <h2>${esc(detail.title)}</h2>
  ${meta.length > 0 ? `<div class="meta">${meta.join('')}</div>` : ''}
  ${detail.recipient !== '' ? `<div class="party">${esc(detail.recipient)}</div>` : ''}
  ${detail.sender !== '' ? `<div class="party sender">${esc(detail.sender)}</div>` : ''}
  <hr>
  <div class="body">${blocks}</div>
  ${draft ? `<p class="draft-note">${esc(labels.draftNote)}</p>` : ''}
</article>`
}

function detailPage(detail: DocumentDetailView, prefix: string): string {
  const id = encodeURIComponent(detail.id)
  const old = detail.version !== detail.current_version
  const downloads = detail.files
    .map((file) => `<a class="btn" href="${prefix}/documents/${id}/files/${file.format}?version=${String(detail.version)}">Download ${file.format.toUpperCase()}</a>`)
    .join('')
  const versions = detail.versions
    .map((version) => {
      const label = `<strong>Version ${String(version.version)}</strong>${version.current ? ' <span class="pill ok">Current</span>' : ''} <span class="muted">${esc(formatStamp(version.created_at))}</span>`
      const link = version.version === detail.version
        ? ' <span class="muted">· viewing</span>'
        : ` <a href="${prefix}/documents/${id}?version=${String(version.version)}">View</a>`
      return `<li>${label}${link}</li>`
    })
    .join('')
  const body = `<main>
<p class="back"><a href="${prefix}/">← All documents</a></p>
<div class="head">
  <div><h1>${esc(detail.title)}</h1>${pillsOf({ kind: detail.kind, is_draft: detail.is_draft, formats: detail.files.map((file) => file.format), version: detail.version })}</div>
  <div class="actions"><a class="btn primary" href="${prefix}/documents/${id}/edit">Edit</a>${downloads}<a class="btn danger" href="${prefix}/documents/${id}/delete">Delete</a></div>
</div>
${old ? `<p class="notice">Viewing version ${String(detail.version)} of ${String(detail.current_version)}; the older version is kept. <a href="${prefix}/documents/${id}">Show the current version</a>.</p>` : ''}
${previewHtml(detail)}
<section class="versions"><h2>Versions</h2><ul>${versions}</ul></section>
</main>`
  return shell(detail.title, prefix, body)
}

interface ItemRowValues {
  description: string
  quantity: string
  unitPrice: string
  amount: string
}

interface FormValues {
  title: string
  kind: string
  language: string
  format: string
  reference: string
  date: string
  recipient: string
  sender: string
  text: string
  items: ItemRowValues[]
}

const emptyItemRow = (): ItemRowValues => ({ description: '', quantity: '', unitPrice: '', amount: '' })

const EMPTY_FORM: FormValues = {
  title: '',
  kind: 'letter',
  language: 'en',
  format: 'pdf',
  reference: '',
  date: '',
  recipient: '',
  sender: '',
  text: '',
  items: [emptyItemRow()],
}

function valuesFromDetail(detail: DocumentDetailView): FormValues {
  const items = detail.items.map((item) => ({
    description: item.description,
    quantity: item.quantity,
    unitPrice: item.unit_price,
    amount: item.amount,
  }))
  return {
    title: detail.title,
    kind: detail.kind,
    language: detail.language,
    format: formatOf(detail.files.map((file) => file.format)),
    reference: detail.reference,
    date: detail.date,
    recipient: detail.recipient,
    sender: detail.sender,
    text: detail.text,
    items: items.length > 0 ? items : [emptyItemRow()],
  }
}

/** One item as four separate fields (description, qty, unit price, amount); __INDEX__ in the template is replaced when a row is added. */
function itemRowHtml(index: number | string, row: ItemRowValues): string {
  const suffix = String(index)
  return `<div class="item-row">
  <label>Description <input name="item-description-${suffix}" value="${esc(row.description)}" maxlength="300" autocomplete="off"></label>
  <div class="item-nums">
    <label>Qty <input name="item-quantity-${suffix}" value="${esc(row.quantity)}" maxlength="40" autocomplete="off"></label>
    <label>Unit price <input name="item-unit_price-${suffix}" value="${esc(row.unitPrice)}" maxlength="40" autocomplete="off"></label>
    <label>Amount <input name="item-amount-${suffix}" value="${esc(row.amount)}" maxlength="40" autocomplete="off"></label>
  </div>
  <button type="button" class="btn small danger remove-item">Remove item</button>
</div>`
}

function itemsEditor(rows: readonly ItemRowValues[]): string {
  const shown = rows.length > 0 ? rows : [emptyItemRow()]
  return `<fieldset class="items-editor"><legend>Items</legend>
  <p class="hint">Optional. No totals or tax are calculated. Put a line [items] in the text where the table belongs; without it the table goes after the intro paragraphs, before the first heading.</p>
  <div id="item-rows" data-next-index="${String(shown.length)}">${shown.map((row, index) => itemRowHtml(index, row)).join('')}</div>
  <template id="item-row-template">${itemRowHtml('__INDEX__', emptyItemRow())}</template>
  <button type="button" class="btn small" id="add-item">+ Add item</button>
</fieldset>`
}

const ITEMS_SCRIPT = `<script>(() => {
  const rows = document.getElementById('item-rows')
  const template = document.getElementById('item-row-template')
  const add = document.getElementById('add-item')
  if (!rows || !template || !add) return
  let next = Number(rows.dataset.nextIndex || '0')
  add.addEventListener('click', () => {
    rows.insertAdjacentHTML('beforeend', template.innerHTML.replaceAll('__INDEX__', String(next)))
    next += 1
    rows.dataset.nextIndex = String(next)
    const inputs = rows.querySelectorAll('.item-row:last-child input')
    if (inputs.length > 0) inputs[0].focus()
  })
  rows.addEventListener('click', (event) => {
    const button = event.target.closest('.remove-item')
    if (!button) return
    const row = button.closest('.item-row')
    if (row) row.remove()
  })
})()</script>`

function formPage(values: FormValues, options: { editing: boolean; id?: string; action: string; cancel: string; error?: string }, prefix: string): string {
  const kindNames = labelsOf('en').kindName
  const kindOptions = KINDS.map((kind) => `<option value="${kind}"${values.kind === kind ? ' selected' : ''}>${esc(kindNames[kind])}</option>`).join('')
  const languageOptions = LANGUAGES.map(
    (language) => `<option value="${language}"${values.language === language ? ' selected' : ''}>${esc(labelsOf(language).languageName)}</option>`,
  ).join('')
  const formatOptions = [
    ['pdf', 'PDF'],
    ['docx', 'Word (.docx)'],
    ['both', 'PDF and Word (.docx)'],
  ]
    .map(([value, label]) => `<option value="${value ?? 'pdf'}"${values.format === value ? ' selected' : ''}>${esc(label ?? 'PDF')}</option>`)
    .join('')
  const body = `<main>
<p class="back"><a href="${options.cancel}">← ${options.editing ? 'Back to the document' : 'All documents'}</a></p>
<h1>${options.editing ? 'Edit document' : 'New document'}</h1>
${options.error === undefined ? '' : `<p class="error" role="alert">${esc(options.error)}</p>`}
<form class="form" method="post" action="${options.action}">
  <label>Title <input name="title" required maxlength="200" value="${esc(values.title)}" autocomplete="off"></label>
  <div class="row">
    <label>Kind <select name="kind">${kindOptions}</select></label>
    <label>Language <select name="language">${languageOptions}</select></label>
    <label>Format <select name="format">${formatOptions}</select></label>
  </div>
  <div class="row">
    <label>Reference <input name="reference" maxlength="120" value="${esc(values.reference)}" placeholder="Offer 2026-17" autocomplete="off"></label>
    <label>Date <input name="date" type="date" value="${esc(values.date)}"></label>
  </div>
  <label>Recipient <textarea name="recipient" rows="3" maxlength="600" placeholder="Name&#10;Street&#10;City">${esc(values.recipient)}</textarea><small>Optional. One line per address line.</small></label>
  <label>Sender <textarea name="sender" rows="3" maxlength="600">${esc(values.sender)}</textarea><small>Optional. Shown in small type under the recipient.</small></label>
  <label>Text <textarea name="text" rows="14" maxlength="20000" required>${esc(values.text)}</textarea><small>Plain text. A line starting with "## " is a heading, "- " starts a bullet, a blank line starts a paragraph, and a line [items] marks where the items table goes. Text is shown as written, never as HTML.</small></label>
  ${itemsEditor(values.items)}
  <div class="actions">
    <button class="btn primary" type="submit">${options.editing ? 'Save as new version' : 'Create document'}</button>
    <a class="btn ghost" href="${options.cancel}">Cancel</a>
    ${options.editing ? '<span class="muted">The previous version is kept.</span>' : ''}
  </div>
</form>
${ITEMS_SCRIPT}
</main>`
  return shell(options.editing ? 'Edit document' : 'New document', prefix, body)
}

function deletePage(detail: DocumentDetailView, prefix: string): string {
  const id = encodeURIComponent(detail.id)
  const body = `<main>
<div class="confirm">
  <h1>Delete “${esc(detail.title)}”?</h1>
  <p>This removes the document and ${detail.versions.length === 1 ? 'its version' : `all ${String(detail.versions.length)} versions`}. It cannot be undone.</p>
  <form method="post" action="${prefix}/documents/${id}/delete">
    <div class="actions"><button class="btn danger" type="submit">Delete document</button><a class="btn ghost" href="${prefix}/documents/${id}">Cancel</a></div>
  </form>
</div>
</main>`
  return shell('Delete document', prefix, body)
}

function notFoundPage(prefix: string): string {
  const body = `<main><div class="empty"><h2>Document not found</h2><p>It may have been deleted, or the link is wrong.</p><a class="btn" href="${prefix}/">All documents</a></div></main>`
  return shell('Not found', prefix, body)
}

function forbiddenPage(prefix: string): string {
  const body = `<main><div class="empty"><h2>Not allowed</h2><p>Changing documents needs edit access to this box.</p><a class="btn" href="${prefix}/">All documents</a></div></main>`
  return shell('Not allowed', prefix, body)
}

function fieldOf(form: Record<string, unknown>, key: string): string {
  const value = form[key]
  return typeof value === 'string' ? value : ''
}

/** Reads the item rows sent as item-<field>-<index> fields, in index order (an added row after a removed one keeps its place). */
function itemRowsFromForm(form: Record<string, unknown>): ItemRowValues[] {
  const rows = new Map<number, ItemRowValues>()
  const pattern = /^item-(description|quantity|unit_price|amount)-(\d+)$/
  for (const [key, value] of Object.entries(form)) {
    const match = pattern.exec(key)
    if (match === null || typeof value !== 'string') continue
    const field = match[1]
    const index = Number(match[2])
    const row = rows.get(index) ?? emptyItemRow()
    if (field === 'description') row.description = value
    else if (field === 'quantity') row.quantity = value
    else if (field === 'unit_price') row.unitPrice = value
    else row.amount = value
    rows.set(index, row)
  }
  return [...rows.entries()].sort((left, right) => left[0] - right[0]).map((entry) => entry[1])
}

function valuesFromForm(form: Record<string, unknown>): FormValues {
  const rows = itemRowsFromForm(form)
  return {
    title: fieldOf(form, 'title'),
    kind: fieldOf(form, 'kind'),
    language: fieldOf(form, 'language') || 'en',
    format: fieldOf(form, 'format'),
    reference: fieldOf(form, 'reference'),
    date: fieldOf(form, 'date'),
    recipient: fieldOf(form, 'recipient'),
    sender: fieldOf(form, 'sender'),
    text: fieldOf(form, 'text'),
    items: rows.length > 0 ? rows : [emptyItemRow()],
  }
}

function inputFromForm(values: FormValues): Record<string, unknown> {
  const items = values.items
    .filter((row) => [row.description, row.quantity, row.unitPrice, row.amount].some((value) => value.trim() !== ''))
    .map((row) => ({ description: row.description, quantity: row.quantity, unit_price: row.unitPrice, amount: row.amount }))
  return {
    title: values.title,
    kind: values.kind,
    language: values.language === '' ? 'en' : values.language,
    format: values.format === '' ? 'pdf' : values.format,
    text: values.text,
    recipient: values.recipient,
    sender: values.sender,
    reference: values.reference,
    date: values.date,
    items,
  }
}

function versionFromQuery(value: string | undefined): number | undefined | null {
  if (value === undefined || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1) return null
  return parsed
}

export function uiApp(service: DocumentService, options: UiOptions = {}): Acryl {
  const mayEdit = options.mayEdit ?? (async (): Promise<boolean> => true)
  const app = new Acryl()
  app.use(trimTrailingSlash())
  app.use(
    csrf({
      origin: (origin, c) => origin === requestOrigin(c.req.raw) || origin === new URL(c.req.url).origin,
    }),
  )
  const allowed = async (c: RouteContext): Promise<boolean> => {
    try {
      return await mayEdit(c.req.raw)
    } catch {
      return false
    }
  }

  app.get('/', (c) => {
    const prefix = requestPrefix(c.req.raw)
    return c.html(listPage(service, c.req.query('q') ?? '', prefix))
  })

  app.get('/new', (c) => {
    const prefix = requestPrefix(c.req.raw)
    return c.html(formPage({ ...EMPTY_FORM }, { editing: false, action: `${prefix}/new`, cancel: `${prefix}/` }, prefix))
  })

  app.post('/new', async (c) => {
    const prefix = requestPrefix(c.req.raw)
    if (!(await allowed(c))) return c.html(forbiddenPage(prefix), 403)
    const form = await c.req.parseBody()
    const values = valuesFromForm(form)
    try {
      const created = await service.create(inputFromForm(values), prefix)
      return c.redirect(`${prefix}/documents/${encodeURIComponent(created.id)}`, 303)
    } catch (error) {
      if (error instanceof DocumentError) {
        return c.html(formPage(values, { editing: false, action: `${prefix}/new`, cancel: `${prefix}/`, error: error.message }, prefix), 400)
      }
      throw error
    }
  })

  app.get('/documents/:id', (c) => {
    const prefix = requestPrefix(c.req.raw)
    const id = c.req.param('id') ?? ''
    const version = versionFromQuery(c.req.query('version'))
    if (version === null) return c.html(notFoundPage(prefix), 404)
    const detail = service.detail(id, version)
    if (detail === undefined) return c.html(notFoundPage(prefix), 404)
    return c.html(detailPage(detail, prefix))
  })

  app.get('/documents/:id/edit', (c) => {
    const prefix = requestPrefix(c.req.raw)
    const id = c.req.param('id') ?? ''
    const detail = service.detail(id)
    if (detail === undefined) return c.html(notFoundPage(prefix), 404)
    const encoded = encodeURIComponent(id)
    return c.html(
      formPage(
        valuesFromDetail(detail),
        { editing: true, id, action: `${prefix}/documents/${encoded}/edit`, cancel: `${prefix}/documents/${encoded}` },
        prefix,
      ),
    )
  })

  app.post('/documents/:id/edit', async (c) => {
    const prefix = requestPrefix(c.req.raw)
    if (!(await allowed(c))) return c.html(forbiddenPage(prefix), 403)
    const id = c.req.param('id') ?? ''
    const encoded = encodeURIComponent(id)
    const form = await c.req.parseBody()
    const values = valuesFromForm(form)
    const cancel = `${prefix}/documents/${encoded}`
    try {
      await service.update({ id, ...inputFromForm(values) }, prefix)
      return c.redirect(cancel, 303)
    } catch (error) {
      if (error instanceof DocumentError) {
        if (error.status === 404) return c.html(notFoundPage(prefix), 404)
        return c.html(
          formPage(values, { editing: true, id, action: `${prefix}/documents/${encoded}/edit`, cancel, error: error.message }, prefix),
          400,
        )
      }
      throw error
    }
  })

  app.get('/documents/:id/delete', (c) => {
    const prefix = requestPrefix(c.req.raw)
    const id = c.req.param('id') ?? ''
    const detail = service.detail(id)
    if (detail === undefined) return c.html(notFoundPage(prefix), 404)
    return c.html(deletePage(detail, prefix))
  })

  app.post('/documents/:id/delete', async (c) => {
    const prefix = requestPrefix(c.req.raw)
    if (!(await allowed(c))) return c.html(forbiddenPage(prefix), 403)
    const id = c.req.param('id') ?? ''
    try {
      await service.delete({ id, confirm: true })
      return c.redirect(`${prefix}/`, 303)
    } catch (error) {
      if (error instanceof DocumentError) {
        if (error.status === 404) return c.html(notFoundPage(prefix), 404)
        return c.html(notFoundPage(prefix), 400)
      }
      throw error
    }
  })

  app.get('/documents/:id/files/:format', (c) => {
    const id = c.req.param('id') ?? ''
    const format = c.req.param('format') ?? ''
    const version = versionFromQuery(c.req.query('version'))
    if (version === null) return c.text('There is no such file.', 404)
    const file = service.download(id, format, version)
    if (file === undefined) return c.text('There is no such file.', 404)
    return new Response(new Uint8Array(file.bytes), {
      status: 200,
      headers: {
        'content-type': file.mime,
        'content-length': String(file.bytes.length),
        'content-disposition': `attachment; filename="${file.filename}"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  })

  return app
}

export type { DocumentRecord, DocumentSummaryView }
