# Live check in a WebBoxes box

`scripts/live-check.mjs` runs the exact operation calls (create, list, read, update, delete without confirm, delete with
confirm) and checks each answer. It creates one German offer (PDF and DOCX, with an `[items]` marker and two items),
changes it, checks the old version is kept and deletes it again (or cleans up on failure).

## Run it

A throwaway WebBoxes box, from outside, with a person's access token that reaches the box (the token needs read for
`documents.list` / `documents.read` and write for `documents.create` / `documents.update` / `documents.delete`):

```sh
WEBBOXES_TOKEN=<your access token> WEBBOXES_BOX=<the box id> node scripts/live-check.mjs
# optional: WEBBOXES_URL=https://webboxes.ai (default)
```

Inside the box, with the same environment the box has (or through box agent `app_do` calls), a direct run against its
own server works too. Locally, against `npm start`:

```sh
DOCUMENTS_URL=http://127.0.0.1:4321 DOCUMENTS_TOKEN=<DOCUMENTS_OPERATIONS_TOKEN> node scripts/live-check.mjs
```

Broker mode expects the `/app` prefix in `download_path` and shared-files references `file:<id>`; direct mode expects
`/documents/...` and local references `document:<id>@<version>:<format>`.

To check that documents survive a box restart, run it in two parts:

```sh
LIVE_CHECK_KEEP=1 WEBBOXES_TOKEN=<token> WEBBOXES_BOX=<box id> node scripts/live-check.mjs   # prints: LIVE_CHECK KEEP: document doc_... left at version 2
# restart the box
LIVE_CHECK_RESUME=doc_... WEBBOXES_TOKEN=<token> WEBBOXES_BOX=<box id> node scripts/live-check.mjs
```

The keep run stops after the update (no delete). The resume run reads the kept document (version 2, updated title and
text, items, files; version 1 still readable with the original title and text), sees it in the list, then runs the two
delete steps and ends with `LIVE CHECK RESUME PASSED`.

## What a box needs for the files to land in the project's shared files

No extra permission or rule is needed for the box to write into its **own** files folder; it needs the three values the
platform gives every box (spec 031):

| Variable | Value in a box | Use |
| --- | --- | --- |
| `WEBBOXES_FILES_URL` | `https://webboxes.ai/api/boxes` | base of the files API (falls back to `WEBBOXES_BROKER_URL`) |
| `WEBBOXES_BOX_TOKEN` | the box's own credential `wbx_box_<box id>_...` | `Authorization: Bearer` for the files API |
| `WEBBOX_ID` | the box id (uuid) | the box's own folder: `<WEBBOXES_FILES_URL>/<WEBBOX_ID>/files` |

- The Documents plugin reads these when it starts (cached in the kit), so a box started with them has them; a box that
  was started before they were set needs a restart.
- When they are present, every generated file goes through the platform's three steps before the document is saved:
  `POST {op:"upload", path, content_type, size}` (answer: signed `upload.url`, `ticket`), `PUT` the bytes to that URL,
  `POST {op:"commit", ticket, sha256}`. The answer's `ref` is then the shared file reference `file:<uuid>`.
- The file appears in the box's folder in the project's Files page (the box's Files tab) under the safe `filename`
  (`<title slug>-<6 hex of document id>.<pdf|docx>`). A change with the same title uploads a new version of the same
  shared file (same `file:<id>`, version 2); a title change makes a new shared file and leaves the old one in Files.
  Deleting a document removes it from the Documents box; shared files already saved in the project's Files stay there.
- When `WEBBOXES_BOX_TOKEN` or `WEBBOX_ID` is missing, the files stay in the Documents box and `ref` is
  `document:<id>@<version>:<format>`; broker mode of `live-check.mjs` then fails with "shared files reference
  (file:<id>) in a box", which means the box did not receive the values above.
- Who may call the operations: a person's token that reaches the box (write level for changes), the box's own agent
  (`app_do`), or another box under an approved rule naming the operation. Calls arrive signed through the broker and
  are checked by `@acryldev/webboxes-kit` 0.2.1; unsigned calls get one generic 401. In a box the current version of
  the Blend must be the one running (restart after an update).

## The calls and their expected answers

All inputs and answers are JSON. `<stamp>` is a short unique suffix the script adds to titles and references; `<id>` is
the returned `doc_` id; sizes and SHA-256 values depend on the files.

### 1. `documents.create`

```json
{
  "title": "Angebot für Herrn Novák <stamp>",
  "kind": "offer",
  "language": "de",
  "format": "both",
  "recipient": "Herrn Jan Novák\nDlouhá 12\n110 00 Praha 1",
  "sender": "Muster GmbH\nStraße 17\n10117 Berlin",
  "reference": "ANG-<stamp>",
  "date": "2026-12-26",
  "text": "Sehr geehrter Herr Novák,\n\nvielen Dank für Ihre Anfrage.\n\n## Leistungen\n- Beratung\n\n[items]\n\nMit freundlichen Grüßen",
  "items": [
    { "description": "Beratung und Planung", "quantity": "5 h", "unit_price": "95,00 €", "amount": "475,00 €" },
    { "description": "Lieferung und Montage", "quantity": "1", "unit_price": "850,00 €", "amount": "850,00 €" }
  ]
}
```

Expected answer (HTTP 200 / MCP `structuredContent`):

```json
{
  "id": "doc_0123456789ab",
  "title": "Angebot für Herrn Novák <stamp>",
  "kind": "offer",
  "language": "de",
  "is_draft": false,
  "version": 1,
  "created_at": "2026-12-26T...Z",
  "updated_at": "2026-12-26T...Z",
  "formats": ["pdf", "docx"],
  "files": [
    {
      "format": "pdf",
      "filename": "angebot-fuer-herrn-novak-<stamp>-012345.pdf",
      "ref": "file:<uuid>",
      "mime": "application/pdf",
      "size": 52000,
      "sha256": "<64 hex>",
      "version": 1,
      "download_path": "/app/documents/doc_0123456789ab/files/pdf?version=1"
    },
    {
      "format": "docx",
      "filename": "angebot-fuer-herrn-novak-<stamp>-012345.docx",
      "ref": "file:<uuid>",
      "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "size": 3000,
      "sha256": "<64 hex>",
      "version": 1,
      "download_path": "/app/documents/doc_0123456789ab/files/docx?version=1"
    }
  ]
}
```

The script checks: `doc_` id, version 1, kind `offer`, language `de`, `is_draft` false, formats `["pdf","docx"]`, two
files with safe names, right MIME types, size above 0, SHA-256 shape, `download_path` with `/app` and version 1, `ref`
starting `file:` in a box, and no file bytes in the answer.

The generated PDF carries German labels (`ANGEBOT`, `Referenz: ANG-<stamp>`, `Datum: 26.12.2026`, `Beschreibung`,
`Menge`, `Einzelpreis`, `Betrag`, `Seite 1 von 1`); the table stands where the line `[items]` stands in the text.

### 2. `documents.list`

Input `{ "query": "<stamp>" }`. Expected: `total >= 1`, and in `documents` the row
`{ "id": "<id>", "title": "Angebot für Herrn Novák <stamp>", "kind": "offer", "language": "de", "is_draft": false,
"version": 1, "formats": ["pdf","docx"], "created_at": "...", "updated_at": "..." }` (no text body in the list).

### 3. `documents.read`

Input `{ "id": "<id>" }`. Expected: the title, kind, `language: "de"`, `is_draft: false`, `version: 1`,
`current_version: 1`, recipient, sender, reference, date `"2026-12-26"` and the text and items exactly as sent, files
with the same `ref`s as create, and `versions: [{ "version": 1, "created_at": "...", "current": true }]`.

### 4. `documents.update` (new version, old one kept)

Input `{ "id": "<id>", "title": "Angebot für Herrn Novák <stamp> (2. Fassung)", "text": "Sehr geehrter Herr Novák,\n\nzweite Fassung mit Grüßen.\n\n[items]", "expected_version": 1 }`.

Expected: the same shape as create with `"version": 2, "previous_version": 1`, the new title, `language: "de"`, files
with `version: 2` (`file:<id>` or `document:<id>@2:<format>`). Then:

- `documents.update` with `"expected_version": 1` again is refused with
  `The document is at version 2, not version 1. Read it again and repeat the change.` (HTTP 409 / MCP error text).
- `documents.read {id, "version": 1}` still shows version 1 with the original title and text and
  `current_version: 2`.
- `documents.read {id}` shows version 2 and `versions: [{version:2,current:true},{version:1,current:false}]`, with the
  items kept (the update did not mention them).
- `documents.list {query: "<stamp>"}` shows `version: 2`.

### 5. `documents.delete` without confirm: refused, nothing deleted

Input `{ "id": "<id>" }`. Expected refusal (HTTP 400 with
`{ "error": "confirm_required", "message": "Deleting a document needs confirmation. Call again with confirm: true after the person confirmed." }`,
or the MCP tool result `isError: true` with that sentence as the text). Then `documents.read {id}` still answers
version 2.

### 6. `documents.delete` with confirm

Input `{ "id": "<id>", "confirm": true }`. Expected answer:

```json
{ "deleted": true, "id": "doc_0123456789ab", "title": "Angebot für Herrn Novák <stamp> (2. Fassung)", "versions": 2 }
```

Then `documents.read {id}` is refused (`There is no document with id "<id>". Call documents.list to see the ids.`) and
`documents.list {query: "<stamp>"}` no longer lists it.

The last line printed on success is:

```
LIVE CHECK PASSED: create, list, read, update (new version, old kept), delete refused without confirm and done with confirm
```
