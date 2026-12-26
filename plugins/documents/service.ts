/**
 * The documents service: the one place a document is made, changed, read or removed. It keeps the records in one JSON
 * file and the bytes under files/<document id>/v<version>.<format> in the app's home. A change makes a new version and
 * keeps every older version and its files. In a WebBoxes box each new file is also put in the project's shared files
 * and the answer carries that file reference; outside a box the reference points at the Documents box's own download.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateDocx } from './docx.ts'
import { DocumentError } from './errors.ts'
import { labelsOf } from './i18n.ts'
import {
  filenameFor,
  formatOf,
  mergeContent,
  MIME,
  validateCreate,
  validateDeleteInput,
  validateListInput,
  validateReadInput,
  validateUpdate,
  type DocumentContent,
  type DocumentFormat,
  type DocumentItem,
  type DocumentKind,
  type Language,
} from './model.ts'
import { assertPdfCovers, generatePdf } from './pdf.ts'
import type { SharedFilesClient } from './shared-files.ts'

export interface StoredFile {
  format: DocumentFormat
  filename: string
  mime: string
  size: number
  sha256: string
  ref: string
  shared_path?: string
  shared_version?: number
}

export interface DocumentVersion {
  version: number
  createdAt: string
  content: DocumentContent
  files: StoredFile[]
}

export interface DocumentRecord {
  id: string
  createdAt: string
  updatedAt: string
  currentVersion: number
  versions: DocumentVersion[]
}

interface StoreData {
  documents: DocumentRecord[]
}

export interface FileView {
  format: DocumentFormat
  filename: string
  ref: string
  mime: string
  size: number
  sha256: string
  version: number
  download_path: string
}

export interface DocumentWriteView {
  id: string
  title: string
  kind: DocumentKind
  language: Language
  is_draft: boolean
  version: number
  previous_version?: number
  created_at: string
  updated_at: string
  formats: DocumentFormat[]
  files: FileView[]
  note?: string
}

export interface DocumentSummaryView {
  id: string
  title: string
  kind: DocumentKind
  language: Language
  is_draft: boolean
  version: number
  formats: DocumentFormat[]
  created_at: string
  updated_at: string
}

export interface DocumentListView {
  total: number
  documents: DocumentSummaryView[]
  message?: string
}

export interface DocumentDetailView extends DocumentSummaryView {
  current_version: number
  recipient: string
  sender: string
  reference: string
  date: string
  text: string
  items: Array<{ description: string; quantity: string; unit_price: string; amount: string }>
  files: FileView[]
  versions: Array<{ version: number; created_at: string; current: boolean }>
}

export interface DocumentDeleteView {
  deleted: true
  id: string
  title: string
  versions: number
}

export interface DownloadedFile {
  bytes: Buffer
  filename: string
  mime: string
  version: number
}

export interface DocumentServiceOptions {
  /** The app's home folder (`ctx.appInstance.home`); the documents live under `<home>/documents/`. */
  home: string
  clock?: () => Date
  sharedFiles?: SharedFilesClient | null
}

export function downloadPathOf(prefix: string, id: string, version: number, format: DocumentFormat): string {
  return `${prefix}/documents/${encodeURIComponent(id)}/files/${format}?version=${String(version)}`
}

function notFound(id: string): DocumentError {
  return new DocumentError('not_found', `There is no document with id "${id}". Call documents.list to see the ids.`, 404)
}

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase()

export class DocumentService {
  private readonly dir: string
  private readonly dataFile: string
  private readonly filesRoot: string
  private readonly clock: () => Date
  private readonly sharedFiles: SharedFilesClient | null
  private data: StoreData
  private tail: Promise<void> = Promise.resolve()

  constructor(options: DocumentServiceOptions) {
    this.dir = join(options.home, 'documents')
    this.dataFile = join(this.dir, 'documents.json')
    this.filesRoot = join(this.dir, 'files')
    this.clock = options.clock ?? (() => new Date())
    this.sharedFiles = options.sharedFiles ?? null
    mkdirSync(this.dir, { recursive: true })
    this.data = this.load()
  }

  private load(): StoreData {
    if (!existsSync(this.dataFile)) return { documents: [] }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.dataFile, 'utf8')) as unknown
    } catch {
      throw new Error(`The documents file ${this.dataFile} is not readable JSON.`)
    }
    if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as { documents?: unknown }).documents))
      throw new Error(`The documents file ${this.dataFile} does not hold a documents list.`)
    return parsed as StoreData
  }

  private save(): void {
    const temporary = `${this.dataFile}.tmp`
    writeFileSync(temporary, `${JSON.stringify(this.data)}\n`)
    renameSync(temporary, this.dataFile)
  }

  private lock<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task)
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }

  private now(): Date {
    return this.clock()
  }

  private newId(): string {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const id = `doc_${randomBytes(6).toString('hex')}`
      if (!this.data.documents.some((record) => record.id === id)) return id
    }
    throw new Error('Could not make a free document id.')
  }

  private findRecord(id: string): DocumentRecord {
    const record = this.data.documents.find((item) => item.id === id)
    if (record === undefined) throw notFound(id)
    return record
  }

  private currentVersion(record: DocumentRecord): DocumentVersion {
    const version = record.versions.find((item) => item.version === record.currentVersion)
    if (version === undefined) throw new Error(`Document ${record.id} has no current version.`)
    return version
  }

  private async buildVersion(id: string, versionNumber: number, content: DocumentContent, createdAt: string): Promise<DocumentVersion> {
    const generated: Array<{ format: DocumentFormat; bytes: Buffer; filename: string; mime: string; sha256: string }> = []
    for (const format of content.formats) {
      if (format === 'pdf') assertPdfCovers(content)
      const bytes = format === 'pdf' ? generatePdf(content) : generateDocx(content)
      generated.push({
        format,
        bytes,
        filename: filenameFor(content.title, id, format),
        mime: MIME[format],
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })
    }

    // In a box, put each file in the project's shared files before anything is saved here, so a failure leaves no half-made version.
    const uploaded: Array<{ ref: string; path: string; version: number } | undefined> = []
    if (this.sharedFiles !== null) {
      for (const item of generated) {
        try {
          uploaded.push(await this.sharedFiles.put({ path: item.filename, contentType: item.mime, bytes: item.bytes }))
        } catch (error) {
          const reason = error instanceof Error ? error.message : 'unknown error'
          throw new DocumentError(
            'shared_files_failed',
            `The document was not saved: the project shared files could not store "${item.filename}" (${reason}). Try again.`,
          )
        }
      }
    }

    const directory = join(this.filesRoot, id)
    mkdirSync(directory, { recursive: true })
    const files: StoredFile[] = generated.map((item, index) => {
      const target = join(directory, `v${String(versionNumber)}.${item.format}`)
      const temporary = `${target}.tmp`
      writeFileSync(temporary, item.bytes)
      renameSync(temporary, target)
      const saved = uploaded[index]
      return {
        format: item.format,
        filename: item.filename,
        mime: item.mime,
        size: item.bytes.length,
        sha256: item.sha256,
        ref: saved?.ref ?? `document:${id}@${String(versionNumber)}:${item.format}`,
        ...(saved === undefined ? {} : { shared_path: saved.path, shared_version: saved.version }),
      }
    })
    return { version: versionNumber, createdAt, content, files }
  }

  private fileViews(record: DocumentRecord, version: DocumentVersion, prefix: string): FileView[] {
    return version.files.map((file) => ({
      format: file.format,
      filename: file.filename,
      ref: file.ref,
      mime: file.mime,
      size: file.size,
      sha256: file.sha256,
      version: version.version,
      download_path: downloadPathOf(prefix, record.id, version.version, file.format),
    }))
  }

  private writeView(record: DocumentRecord, version: DocumentVersion, prefix: string, previousVersion?: number): DocumentWriteView {
    const content = version.content
    return {
      id: record.id,
      title: content.title,
      kind: content.kind,
      language: content.language,
      is_draft: content.kind === 'invoice_draft',
      version: version.version,
      ...(previousVersion === undefined ? {} : { previous_version: previousVersion }),
      created_at: record.createdAt,
      updated_at: record.updatedAt,
      formats: [...content.formats],
      files: this.fileViews(record, version, prefix),
      ...(content.kind === 'invoice_draft' ? { note: labelsOf(content.language).answerNote } : {}),
    }
  }

  private summaryView(record: DocumentRecord): DocumentSummaryView {
    const version = this.currentVersion(record)
    return {
      id: record.id,
      title: version.content.title,
      kind: version.content.kind,
      language: version.content.language,
      is_draft: version.content.kind === 'invoice_draft',
      version: version.version,
      formats: [...version.content.formats],
      created_at: record.createdAt,
      updated_at: record.updatedAt,
    }
  }

  private sorted(): DocumentRecord[] {
    return [...this.data.documents].sort((left, right) => {
      if (left.updatedAt !== right.updatedAt) return left.updatedAt < right.updatedAt ? 1 : -1
      if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1
      return left.id < right.id ? 1 : -1
    })
  }

  private matches(query: string): DocumentRecord[] {
    const words = fold(query).split(/\s+/).filter((word) => word !== '')
    const records = this.sorted()
    if (words.length === 0) return records
    return records.filter((record) => {
      const content = this.currentVersion(record).content
      const labels = labelsOf(content.language)
      const english = labelsOf('en')
      const haystack = fold([
        record.id,
        content.title,
        content.kind,
        content.language,
        labels.kindName[content.kind],
        labels.kind[content.kind],
        english.kindName[content.kind],
        english.kind[content.kind],
        content.text,
        content.recipient,
        content.sender,
        content.reference,
        content.date,
        ...content.items.flatMap((item) => [item.description, item.quantity, item.unitPrice, item.amount]),
      ].join('\n'))
      return words.every((word) => haystack.includes(word))
    })
  }

  async create(input: unknown, prefix = ''): Promise<DocumentWriteView> {
    const content = validateCreate(input)
    return this.lock(async () => {
      const id = this.newId()
      const stamp = this.now().toISOString()
      const version = await this.buildVersion(id, 1, content, stamp)
      const record: DocumentRecord = { id, createdAt: stamp, updatedAt: stamp, currentVersion: 1, versions: [version] }
      this.data.documents.push(record)
      this.save()
      return this.writeView(record, version, prefix)
    })
  }

  async update(input: unknown, prefix = ''): Promise<DocumentWriteView> {
    const { id, patch, expectedVersion } = validateUpdate(input)
    return this.lock(async () => {
      const record = this.findRecord(id)
      if (expectedVersion !== undefined && expectedVersion !== record.currentVersion) {
        throw new DocumentError(
          'conflict',
          `The document is at version ${String(record.currentVersion)}, not version ${String(expectedVersion)}. Read it again and repeat the change.`,
          409,
        )
      }
      const previous = this.currentVersion(record)
      const content = mergeContent(previous.content, patch)
      const nextVersion = record.currentVersion + 1
      const stamp = this.now().toISOString()
      const version = await this.buildVersion(id, nextVersion, content, stamp)
      record.versions.push(version)
      record.currentVersion = nextVersion
      record.updatedAt = stamp
      this.save()
      return this.writeView(record, version, prefix, previous.version)
    })
  }

  read(input: unknown, prefix = ''): DocumentDetailView {
    const { id, version } = validateReadInput(input)
    const record = this.findRecord(id)
    const wanted = version ?? record.currentVersion
    const found = record.versions.find((item) => item.version === wanted)
    if (found === undefined) {
      throw new DocumentError('not_found', `Document "${id}" has no version ${String(wanted)}. It has versions 1 to ${String(record.currentVersion)}.`, 404)
    }
    const content = found.content
    return {
      id: record.id,
      title: content.title,
      kind: content.kind,
      language: content.language,
      is_draft: content.kind === 'invoice_draft',
      version: found.version,
      formats: [...content.formats],
      created_at: record.createdAt,
      updated_at: record.updatedAt,
      current_version: record.currentVersion,
      recipient: content.recipient,
      sender: content.sender,
      reference: content.reference,
      date: content.date,
      text: content.text,
      items: content.items.map((item) => ({
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unitPrice,
        amount: item.amount,
      })),
      files: this.fileViews(record, found, prefix),
      versions: [...record.versions].reverse().map((item) => ({
        version: item.version,
        created_at: item.createdAt,
        current: item.version === record.currentVersion,
      })),
    }
  }

  list(input: unknown): DocumentListView {
    const { query, limit } = validateListInput(input)
    const matched = this.matches(query)
    const documents = matched.slice(0, limit).map((record) => this.summaryView(record))
    return {
      total: matched.length,
      documents,
      ...(matched.length > limit
        ? { message: `Showing the first ${String(limit)} of ${String(matched.length)} documents. Narrow the list with query or limit.` }
        : {}),
    }
  }

  async delete(input: unknown): Promise<DocumentDeleteView> {
    const { id, confirm } = validateDeleteInput(input)
    if (!confirm) {
      throw new DocumentError('confirm_required', 'Deleting a document needs confirmation. Call again with confirm: true after the person confirmed.')
    }
    return this.lock(async () => {
      const record = this.findRecord(id)
      const title = this.currentVersion(record).content.title
      this.data.documents = this.data.documents.filter((item) => item.id !== record.id)
      this.save()
      rmSync(join(this.filesRoot, record.id), { recursive: true, force: true })
      return { deleted: true, id: record.id, title, versions: record.versions.length }
    })
  }

  // --- page helpers (read-only) ----------------------------------------------------------------

  summary(id: string): DocumentSummaryView | undefined {
    const record = this.data.documents.find((item) => item.id === id)
    return record === undefined ? undefined : this.summaryView(record)
  }

  detail(id: string, version?: number): (DocumentDetailView & { record: DocumentRecord }) | undefined {
    const record = this.data.documents.find((item) => item.id === id)
    if (record === undefined) return undefined
    const wanted = version ?? record.currentVersion
    if (!Number.isInteger(wanted) || wanted < 1 || wanted > record.currentVersion) return undefined
    try {
      const view = this.read({ id, ...(version === undefined ? {} : { version }) })
      return { ...view, record }
    } catch {
      return undefined
    }
  }

  search(query: string): DocumentSummaryView[] {
    const text = query.trim().slice(0, 100)
    return this.matches(text).slice(0, 200).map((record) => this.summaryView(record))
  }

  download(id: string, format: string, version?: number): DownloadedFile | undefined {
    if (format !== 'pdf' && format !== 'docx') return undefined
    const record = this.data.documents.find((item) => item.id === id)
    if (record === undefined) return undefined
    const wanted = version ?? record.currentVersion
    const found = record.versions.find((item) => item.version === wanted)
    if (found === undefined) return undefined
    const file = found.files.find((item) => item.format === format)
    if (file === undefined) return undefined
    const path = join(this.filesRoot, id, `v${String(wanted)}.${format}`)
    try {
      return { bytes: readFileSync(path), filename: file.filename, mime: file.mime, version: wanted }
    } catch {
      return undefined
    }
  }

  /** The format name a document's formats map to in the page's select ("pdf", "docx" or "both"). */
  formatName(id: string): 'pdf' | 'docx' | 'both' | undefined {
    const record = this.data.documents.find((item) => item.id === id)
    if (record === undefined) return undefined
    return formatOf(this.currentVersion(record).content.formats)
  }
}

export type { DocumentItem }
