# Documents

A Blend that makes real files on request, so another box, the box's agent or a voice agent can say "write an offer for
Mr. Novak and give me the PDF". It turns a title and structured text into a **PDF** and/or **Word (.docx)** letter, offer,
invoice draft or meeting notes in English, German, Czech, Spanish, Russian or Ukrainian (every fixed word and the date in
the file follow the document's language), keeps every change as a new version, and answers with a **file reference, never
the file's bytes**. A person gets a small page to list, search, preview, edit, download and delete documents, at desktop
and phone width.

Built on the blank ACRYL template (Cordis plugins, Node 22.19+, no build step) and the WebBoxes kit
`@acryldev/webboxes-kit` 0.2.1. No PDF, Word, ZIP or font library was added: the PDF writer, the DOCX writer and the
TrueType reader and subsetter are small files in `plugins/documents/`. The two bundled fonts are DejaVu Sans and DejaVu
Sans Bold (`plugins/documents/fonts/`, see `fonts/LICENSE_DEJAVU`); the PDF embeds each as a subset holding only the
glyphs the document uses (with the components of composite glyphs), so real bold costs a few kilobytes, not the whole
font, and no text is drawn as an outline.

## Operations

Declared in `blend.yaml` under `spec.offers.operations`, with typed JSON schemas and plain descriptions, and answered at
`/operations/<name>` (the frame and a WebBoxes box mount the app under `/app`, so `/app/operations/<name>` too). Each
answer is a document and its file references.

| Operation | Access | Input | Answer |
| --- | --- | --- | --- |
| `documents.create` | write | `title`, `kind` (`letter`, `offer`, `invoice_draft`, `meeting_notes`), `text`; optional `language` (`en` default, `de`, `cs`, `es`, `ru`, `uk`), `format` (`pdf` default, `docx`, `both`), `recipient`, `sender`, `reference`, `date` (YYYY-MM-DD), `items` (`description`, `quantity`, `unit_price`, `amount`) | `id`, `version`, `language`, `is_draft`, `formats`, `files[]` (`format`, `filename`, `ref`, `mime`, `size`, `sha256`, `version`, `download_path`), `note` for invoice drafts (in the document's language) |
| `documents.list` | read | optional `query`, `limit` (1..100, default 50) | `total`, `documents[]` (id, title, kind, language, is_draft, version, formats, created_at, updated_at) |
| `documents.read` | read | `id`, optional `version` | title, kind, language, parties, reference, date, text, items, files of that version, versions list |
| `documents.update` | write | `id`, optional `expected_version` and any fields to change (including `language`) | the new `version`, `previous_version`, language, files; older versions and their files stay |
| `documents.delete` | write | `id`, `confirm` | `{ deleted: true, id, title, versions }`; **needs `confirm: true`** after a person confirmed, otherwise nothing is deleted |

**Language:** the optional `language` (en, de, cs, es, ru, uk; default en) is stored with every version and may change on
update. It drives every fixed word in the PDF and DOCX and in the page's preview (the kind at the top, `Reference` /
`Date`, the items table headings, `Page N of M`, the DRAFT word and note) and the written date (`26 December 2026` in
English, `26.12.2026` in German, `26. 12. 2026` in Czech, `26/12/2026` in Spanish, `26.12.2026` in Russian and
Ukrainian). The operation descriptions tell a voice agent to pass the language of the text. The text itself is never
translated.

**Text structure:** plain text, always treated as data. A line starting with `## ` is a heading, `- ` starts a bullet, a
line `[items]` marks where the items table belongs, a blank line starts a paragraph; other lines keep their line breaks.
Markers are only recognized at the start of a line. Without `[items]` the table goes directly after the intro
paragraphs, before the first heading (at the top when the text starts with a heading; after the first paragraph when
there is no heading). A `[items]` line is never printed; with no items the table is left out.

**Invoice drafts:** `kind: "invoice_draft"` is always marked with the DRAFT word of its language (`DRAFT`, `ENTWURF`,
`NÁVRH`, `BORRADOR`, `ЧЕРНОВИК`, `ЧЕРНЕТКА`): a red badge at the top of the PDF (and in the running header of later pages),
a large red line at the top of the DOCX, the kind label (`INVOICE DRAFT`, `RECHNUNGSENTWURF`, `NÁVRH FAKTURY`, ...) and
the language's draft note (`DRAFT - not a tax document. Review all amounts and tax before sending.` and its
translations) in the footer of every PDF page and the end of the DOCX. No amounts, sums or tax are ever calculated or
invented: the item strings are printed exactly as given.

**File references:** in a WebBoxes box (`WEBBOXES_FILES_URL`, `WEBBOXES_BOX_TOKEN`, `WEBBOX_ID` set) each file is put in
the project's shared files before the document is saved, through the platform's three steps (upload ticket, PUT to the
signed URL, commit with the ticket and SHA-256), and `ref` is the shared file reference `file:<id>`. Outside a box (a
laptop, the local kit) `ref` is `document:<id>@<version>:<format>` and `download_path` serves the bytes from the
Documents box. A file already put in the project's shared files stays there when the document is deleted.

## The page

- `/` list with search (title, text, parties, reference, items; case and accents ignored), kind and format pills, draft
  marked in red, updated time; works on a phone (390 px) in light and dark mode.
- `/documents/<id>` preview that reads like the file (headings, bullets, items table where `[items]` stands or in its
  fallback place, and the labels, date, DRAFT word and note of the document's language), buttons for Edit, Download
  PDF / DOCX, Delete, and the list of versions (older versions keep their own language and content and can be viewed
  and downloaded).
- `/new` and `/documents/<id>/edit`: title, kind, language, format, reference, date, recipient, sender, text and items.
  Each item is one row of four separate fields (description, qty, unit price, amount) with **Remove item** on each row
  and **Add item** below (a small inline script adds and removes rows; without JavaScript the existing rows still edit
  and save). Rows sent empty are skipped. Saving an edit makes a new version and keeps the old one.
- `/documents/<id>/delete` confirmation page; `/documents/<id>/files/<format>?version=N` download.

Writes on the page ask the platform `kit.permissions.may(request, 'box.edit')`; outside a box the one local user may do
everything. Form posts are CSRF-checked against the request's origin.

## Quality and safety

- **Input limits:** title 200, text 20,000 characters and 1,000 lines, recipient/sender 600, reference 120, date as a
  real `YYYY-MM-DD`, language one of the six, items 50 (description 300, other cells 40), list query 100, HTTP body
  64,000 bytes. Broken or huge input is refused in plain sentences before anything is saved
  (`{ "error": code, "message": sentence }`, 4xx).
- **Escaping:** text from another box is data. HTML pages escape every value (title, text, parties, items, search query,
  form values); DOCX XML escapes `& < > " '`; PDF draws text as glyphs of the embedded font and never interprets markup.
- **Safe file names:** `<title slug>-<6 hex of id>.<ext>` with `[a-z0-9-]` only (German umlauts and ß transliterate to
  `ae/oe/ue/ss`, Czech strips diacritics, Russian transliterates, `../../etc/passwd` becomes `etc-passwd-<id>.pdf`).
  Stored files live at `files/<id>/v<version>.<format>` under the app's home, never under a user-supplied path.
- **Calls in a box:** the kit's `handle` verifies the broker's signed call (`webboxes-signature`, timestamp, call id,
  replay window) at `/operations/<name>` and `/app/operations/<name>` and answers any refused call with one generic 401.
  The box agent's loopback call and a matching `DOCUMENTS_OPERATIONS_TOKEN` work outside the broker; nothing else runs an
  operation. A page write needs edit permission from the platform.
- **No network at run time** for making or reading documents: the font, PDF and DOCX writers are local; only the
  optional shared-files upload in a WebBoxes box talks to the platform address the box is given.
- **Concurrency:** mutations are serialized in the service; `expected_version` turns a stale update into a 409 conflict.

## Run and test locally

```sh
npm install
npm test            # 65 tests: model, i18n, PDF, DOCX, service, shared files, operations, page, two boxes, rule broker
npm run check       # tsc --noEmit
npm start           # prints its URL; data in ACRYLBLENDS_HOME (or ~/.acryl/apps/<id>/data)
```

For a live check in a WebBoxes box (or against a local server) there is `scripts/live-check.mjs`: it makes one German
offer, lists, reads, updates, tried to delete without confirmation and deletes with confirmation, checking each answer;
`docs/live-check.md` has the exact calls, the expected answers, and what a box needs so that the files land in the
project's shared files (`WEBBOXES_FILES_URL`, `WEBBOXES_BOX_TOKEN`, `WEBBOX_ID`).

For a local run without touching the real home:

```sh
HOME=/tmp/documents-home ACRYLBLENDS_HOME=/tmp/documents-data ACRYL_DOOR=off ACRYLBLENDS_PORT=4321 \
  DOCUMENTS_OPERATIONS_TOKEN=local-token npm start
curl -X POST http://127.0.0.1:4321/operations/documents.create \
  -H 'authorization: Bearer local-token' -H 'content-type: application/json' \
  -d '{"title":"Angebot für Herrn Novák","kind":"offer","format":"pdf","text":"Sehr geehrter Herr Novák,\n\n## Leistungen\n- Beratung"}'
```

Tests cover each operation; broken and huge input; Czech, German and Russian letters (and Spanish and Ukrainian labels);
the labels, DRAFT words and date formats of all six languages in both file types; the items table at `[items]` and in its
fallback place; the page (search, create, edit keeping versions, per-column item fields, language change, download,
delete confirmation, permissions, CSRF, HTML escaping); the shared-files HTTP client against a local stand-in; a second
box calling through the kit's local provider; and a second box calling through a **rule** in a local stand-in broker
that checks the rule, signs the forward call and reports the box's refusal or answer. The item editor's Add item and
Remove item buttons were clicked in headless Chrome on the live page.

## Evidence pictures (`docs/images/`)

Made through the running app on a throwaway home, in German, Czech and Russian (and German meeting notes, plus a
four-page German draft), opened with poppler (PDF), LibreOffice (DOCX), macOS `textutil` (DOCX text) and headless Chrome
(pages); the extracted text was checked for the right accented characters and the right labels for each language.

| PDF | Word (.docx) |
| --- | --- |
| ![German offer PDF](docs/images/offer-de-pdf.png) | ![German offer DOCX](docs/images/offer-de-docx.png) |
| ![Czech letter PDF](docs/images/letter-cs-pdf.png) | ![Czech letter DOCX](docs/images/letter-cs-docx.png) |
| ![Russian invoice draft PDF](docs/images/invoice-ru-draft-pdf.png) | ![Russian invoice draft DOCX](docs/images/invoice-ru-draft-docx.png) |

Multi-page PDF (page 2, running header) and the page:

![Multi-page offer page 2](docs/images/multi-page-offer-page-2.png)

![List desktop](docs/images/page-list-desktop.png)
![List phone](docs/images/page-list-phone.png)
![Detail desktop](docs/images/page-detail-offer-desktop.png)
![Detail phone](docs/images/page-detail-offer-phone.png)
![Invoice draft detail](docs/images/page-detail-invoice-draft-desktop.png)
![Edit desktop](docs/images/page-edit-desktop.png)
![Edit phone](docs/images/page-edit-phone.png)
![Delete confirmation](docs/images/page-delete-desktop.png)
![New document](docs/images/page-new-desktop.png)
![Search](docs/images/page-search-desktop.png)
![Dark mode](docs/images/page-list-dark-desktop.png)

## Layout

- `blend.yaml`: metadata, `spec.offers.operations` (schemas and descriptions), rows including `documents`.
- `plugins/documents/`: `model.ts` (validation, text structure, slugs), `i18n.ts` (the six languages' labels and dates),
  `pdf.ts` + `font.ts` + `fonts/`, `docx.ts`, `shared-files.ts`, `service.ts`, `operations.ts`, `ui.ts`, `kit.ts`,
  `index.ts`.
- `src/routes.ts`: health route only; every page and operation belongs to the plugin.
- `scripts/live-check.mjs` and `docs/live-check.md`: the live check and its exact calls and expectations.
- `test/`: the tests described above. `docs/framework/`: the framework docs copied by the template.
