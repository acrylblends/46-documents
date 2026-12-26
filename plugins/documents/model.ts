/**
 * The document model: what a document holds, the input rules both faces share (the HTTP operations and the page forms),
 * the light structure of the text, and safe file names. Everything that arrives from another box is data: it is checked
 * here and only ever drawn or escaped later, never run as HTML or as a template.
 */
import { DocumentError } from './errors.ts'

export const KINDS = ['letter', 'offer', 'invoice_draft', 'meeting_notes'] as const
export type DocumentKind = (typeof KINDS)[number]

export const FORMATS = ['pdf', 'docx'] as const
export type DocumentFormat = (typeof FORMATS)[number]

export const MIME: Readonly<Record<DocumentFormat, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

/** The label at the top of each file and above the preview. */
export const KIND_LABELS: Readonly<Record<DocumentKind, string>> = {
  letter: 'LETTER',
  offer: 'OFFER',
  invoice_draft: 'INVOICE DRAFT',
  meeting_notes: 'MEETING NOTES',
}

/** The short name in the page. */
export const KIND_NAMES: Readonly<Record<DocumentKind, string>> = {
  letter: 'Letter',
  offer: 'Offer',
  invoice_draft: 'Invoice draft',
  meeting_notes: 'Meeting notes',
}

/** An invoice is always a draft; these words go on every invoice draft in both file types. */
export const DRAFT_TITLE = 'DRAFT'
export const DRAFT_NOTE = 'DRAFT - not a tax document. Review all amounts and tax before sending.'
export const DRAFT_NOTE_FOR_ANSWER =
  'This is a DRAFT invoice, marked DRAFT in the files. No amounts or tax were calculated or checked; review every number before sending.'

export const LIMITS = {
  title: 200,
  text: 20000,
  textLines: 1000,
  party: 600,
  reference: 120,
  itemDescription: 300,
  itemCell: 40,
  items: 50,
  query: 100,
  listLimit: 100,
  versions: 1000,
} as const

export interface DocumentItem {
  description: string
  quantity: string
  unitPrice: string
  amount: string
}

export interface DocumentContent {
  title: string
  kind: DocumentKind
  formats: DocumentFormat[]
  recipient: string
  sender: string
  reference: string
  date: string
  text: string
  items: DocumentItem[]
}

export interface ContentPatch {
  title?: string
  kind?: DocumentKind
  formats?: DocumentFormat[]
  recipient?: string
  sender?: string
  reference?: string
  date?: string
  text?: string
  items?: DocumentItem[]
}

export interface CreateInput {
  title: string
  kind: DocumentKind
  formats: DocumentFormat[]
  recipient: string
  sender: string
  reference: string
  date: string
  text: string
  items: DocumentItem[]
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key))
      throw new DocumentError('bad_input', `Unknown field "${key}" in ${where}. Allowed fields: ${allowed.join(', ')}.`)
  }
}

function textValue(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new DocumentError('bad_input', `${field} must be text.`)
  return value
}

/** One line: no newline, no tab, no other control character. */
function cleanLine(value: unknown, field: string, min: number, max: number): string {
  const raw = textValue(value, field)
  if (/[\u0000-\u001F\u007F]/.test(raw))
    throw new DocumentError('bad_input', `${field} must be one line without control characters.`)
  const text = raw.trim()
  if (text.length < min) throw new DocumentError('bad_input', `${field} is required.`)
  if (text.length > max) throw new DocumentError('bad_input', `${field} is longer than ${max} characters.`)
  return text
}

/** Several lines: newlines become line breaks, tabs two spaces; no other control character. */
function cleanBlock(value: unknown, field: string, min: number, max: number): string {
  const raw = textValue(value, field)
  const text = raw.replace(/\r\n?/g, '\n').replaceAll('\t', '  ')
  if (CONTROL.test(text)) throw new DocumentError('bad_input', `${field} contains control characters that cannot be shown.`)
  const trimmed = text.trim()
  if (trimmed.length < min) throw new DocumentError('bad_input', `${field} is required.`)
  if (trimmed.length > max) throw new DocumentError('bad_input', `${field} is longer than ${max} characters.`)
  return trimmed
}

function cleanText(value: unknown): string {
  const text = cleanBlock(value, 'text', 1, LIMITS.text)
  if (text.split('\n').length > LIMITS.textLines)
    throw new DocumentError('bad_input', `text has more than ${LIMITS.textLines} lines; shorten it or split it into two documents.`)
  return text
}

export function parseKind(value: unknown): DocumentKind {
  if (typeof value !== 'string' || !(KINDS as readonly string[]).includes(value))
    throw new DocumentError('bad_input', `kind must be one of ${KINDS.join(', ')}.`)
  return value as DocumentKind
}

export function parseFormat(value: unknown): DocumentFormat[] {
  if (value === undefined) return ['pdf']
  if (typeof value !== 'string')
    throw new DocumentError('bad_input', 'format must be pdf, docx or both.')
  switch (value) {
    case 'pdf':
      return ['pdf']
    case 'docx':
      return ['docx']
    case 'both':
      return ['pdf', 'docx']
    default:
      throw new DocumentError('bad_input', 'format must be pdf, docx or both.')
  }
}

export function formatOf(formats: readonly DocumentFormat[]): 'pdf' | 'docx' | 'both' {
  if (formats.length === 2) return 'both'
  return formats[0] === 'docx' ? 'docx' : 'pdf'
}

function parseDate(value: unknown): string {
  const date = cleanLine(value, 'date', 0, 20)
  if (date === '') return ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (match === null) throw new DocumentError('bad_input', 'date must be a real date written as YYYY-MM-DD (for example 2026-12-26).')
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day)
    throw new DocumentError('bad_input', `date "${date}" is not a day of the calendar; write it as YYYY-MM-DD.`)
  return date
}

function parseItems(value: unknown): DocumentItem[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new DocumentError('bad_input', 'items must be a list of { description, quantity, unit_price, amount }.')
  if (value.length > LIMITS.items)
    throw new DocumentError('bad_input', `items has ${value.length} entries; a document holds at most ${LIMITS.items}. Split it in two.`)
  return value.map((entry, index) => {
    const where = `items[${index}]`
    if (!isRecord(entry)) throw new DocumentError('bad_input', `${where} must be an object.`)
    onlyKeys(entry, ['description', 'quantity', 'unit_price', 'amount'], where)
    return {
      description: cleanLine(entry.description, `${where}.description`, 1, LIMITS.itemDescription),
      quantity: entry.quantity === undefined || entry.quantity === '' ? '' : cleanLine(entry.quantity, `${where}.quantity`, 0, LIMITS.itemCell),
      unitPrice: entry.unit_price === undefined || entry.unit_price === '' ? '' : cleanLine(entry.unit_price, `${where}.unit_price`, 0, LIMITS.itemCell),
      amount: entry.amount === undefined || entry.amount === '' ? '' : cleanLine(entry.amount, `${where}.amount`, 0, LIMITS.itemCell),
    }
  })
}

export function itemsInput(items: readonly DocumentItem[]): Array<Record<string, string>> {
  return items.map((item) => ({ description: item.description, quantity: item.quantity, unit_price: item.unitPrice, amount: item.amount }))
}

/** Validates a create request (the JSON the operations declare, and the page's new form) into a clean document. */
export function validateCreate(input: unknown): CreateInput {
  if (!isRecord(input)) throw new DocumentError('bad_input', 'Send a JSON object.')
  onlyKeys(input, ['title', 'kind', 'format', 'text', 'recipient', 'sender', 'reference', 'date', 'items'], 'the input')
  if (input.title === undefined) throw new DocumentError('bad_input', 'title is required.')
  if (input.kind === undefined) throw new DocumentError('bad_input', 'kind is required.')
  if (input.text === undefined) throw new DocumentError('bad_input', 'text is required.')
  return {
    title: cleanLine(input.title, 'title', 1, LIMITS.title),
    kind: parseKind(input.kind),
    formats: parseFormat(input.format),
    text: cleanText(input.text),
    recipient: input.recipient === undefined || input.recipient === '' ? '' : cleanBlock(input.recipient, 'recipient', 0, LIMITS.party),
    sender: input.sender === undefined || input.sender === '' ? '' : cleanBlock(input.sender, 'sender', 0, LIMITS.party),
    reference: input.reference === undefined || input.reference === '' ? '' : cleanLine(input.reference, 'reference', 0, LIMITS.reference),
    date: input.date === undefined || input.date === '' ? '' : parseDate(input.date),
    items: parseItems(input.items),
  }
}

export function parseId(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw new DocumentError('bad_input', 'id is required.')
  const id = value.trim()
  if (id.length > 64) throw new DocumentError('bad_input', 'id is longer than any document id.')
  return id
}

export function validateReadInput(input: unknown): { id: string; version?: number } {
  if (!isRecord(input)) throw new DocumentError('bad_input', 'Send a JSON object.')
  onlyKeys(input, ['id', 'version'], 'the input')
  const id = parseId(input.id)
  if (input.version === undefined) return { id }
  const version = input.version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > LIMITS.versions)
    throw new DocumentError('bad_input', `version must be a whole number from 1 to ${LIMITS.versions}.`)
  return { id, version }
}

export function validateListInput(input: unknown): { query: string; limit: number } {
  if (!isRecord(input)) throw new DocumentError('bad_input', 'Send a JSON object.')
  onlyKeys(input, ['query', 'limit'], 'the input')
  const query = input.query === undefined || input.query === '' ? '' : cleanLine(input.query, 'query', 0, LIMITS.query)
  let limit: number = 50
  if (input.limit !== undefined) {
    if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > LIMITS.listLimit)
      throw new DocumentError('bad_input', `limit must be a whole number from 1 to ${LIMITS.listLimit}.`)
    limit = input.limit
  }
  return { query, limit }
}

export function validateUpdate(input: unknown): { id: string; patch: ContentPatch; expectedVersion?: number } {
  if (!isRecord(input)) throw new DocumentError('bad_input', 'Send a JSON object.')
  onlyKeys(input, ['id', 'expected_version', 'title', 'kind', 'format', 'text', 'recipient', 'sender', 'reference', 'date', 'items'], 'the input')
  const id = parseId(input.id)
  const patch: ContentPatch = {}
  if (input.title !== undefined) patch.title = cleanLine(input.title, 'title', 1, LIMITS.title)
  if (input.kind !== undefined) patch.kind = parseKind(input.kind)
  if (input.format !== undefined) patch.formats = parseFormat(input.format)
  if (input.text !== undefined) patch.text = cleanText(input.text)
  if (input.recipient !== undefined) patch.recipient = input.recipient === '' ? '' : cleanBlock(input.recipient, 'recipient', 0, LIMITS.party)
  if (input.sender !== undefined) patch.sender = input.sender === '' ? '' : cleanBlock(input.sender, 'sender', 0, LIMITS.party)
  if (input.reference !== undefined) patch.reference = input.reference === '' ? '' : cleanLine(input.reference, 'reference', 0, LIMITS.reference)
  if (input.date !== undefined) patch.date = input.date === '' ? '' : parseDate(input.date)
  if (input.items !== undefined) patch.items = parseItems(input.items)
  if (Object.keys(patch).length === 0)
    throw new DocumentError('bad_input', 'Give at least one field to change: title, kind, format, text, recipient, sender, reference, date or items.')
  let expectedVersion: number | undefined
  if (input.expected_version !== undefined) {
    if (typeof input.expected_version !== 'number' || !Number.isInteger(input.expected_version) || input.expected_version < 1 || input.expected_version > LIMITS.versions)
      throw new DocumentError('bad_input', `expected_version must be a whole number from 1 to ${LIMITS.versions}.`)
    expectedVersion = input.expected_version
  }
  return { id, patch, ...(expectedVersion === undefined ? {} : { expectedVersion }) }
}

export function validateDeleteInput(input: unknown): { id: string; confirm: boolean } {
  if (!isRecord(input)) throw new DocumentError('bad_input', 'Send a JSON object.')
  onlyKeys(input, ['id', 'confirm'], 'the input')
  const id = parseId(input.id)
  if (input.confirm !== undefined && typeof input.confirm !== 'boolean')
    throw new DocumentError('bad_input', 'confirm must be true or false.')
  return { id, confirm: input.confirm === true }
}

/** The content after a patch, validated again as a whole (a title cannot be removed, text cannot become empty). */
export function mergeContent(base: DocumentContent, patch: ContentPatch): CreateInput {
  return validateCreate({
    title: patch.title ?? base.title,
    kind: patch.kind ?? base.kind,
    format: formatOf(patch.formats ?? base.formats),
    text: patch.text ?? base.text,
    recipient: patch.recipient ?? base.recipient,
    sender: patch.sender ?? base.sender,
    reference: patch.reference ?? base.reference,
    date: patch.date ?? base.date,
    items: itemsInput(patch.items ?? base.items),
  })
}

export type TextBlock =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; lines: string[] }
  | { type: 'bullets'; items: string[] }

/**
 * Light structure for the text: a line starting with `## ` is a heading, `- ` starts a bullet, a blank line separates
 * paragraphs, other lines keep their line breaks. Markers are only recognised at the start of a line; everything else is
 * text as written.
 */
export function parseText(text: string): TextBlock[] {
  const blocks: TextBlock[] = []
  let paragraph: string[] = []
  let bullets: string[] = []
  const flushParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: 'paragraph', lines: paragraph })
      paragraph = []
    }
  }
  const flushBullets = () => {
    if (bullets.length > 0) {
      blocks.push({ type: 'bullets', items: bullets })
      bullets = []
    }
  }
  const flushAll = () => {
    flushParagraph()
    flushBullets()
  }
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (line.trim() === '') {
      flushAll()
      continue
    }
    const heading = /^##\s+(.*)$/.exec(line) ?? /^##(\S.*)$/.exec(line)
    if (heading !== null) {
      flushAll()
      const title = (heading[1] ?? '').trim()
      if (title !== '') blocks.push({ type: 'heading', text: title })
      continue
    }
    const bullet = /^-\s+(.*)$/.exec(line)
    if (bullet !== null) {
      flushParagraph()
      const item = (bullet[1] ?? '').trim()
      if (item !== '') bullets.push(item)
      continue
    }
    flushBullets()
    // Leading spaces are kept only as indentation of the written line, inside the normal wrapping.
    paragraph.push(line.replace(/^\s+/, ''))
  }
  flushAll()
  return blocks
}

const CYRILLIC: Readonly<Record<string, string>> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'yi', є: 'ye', ґ: 'g', ў: 'u',
}

/** A file-name stem: lower-case ASCII letters, digits and hyphens only; never a path. */
export function slugify(input: string): string {
  const lower = input.toLowerCase()
  const softened = lower
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
  const latin = [...softened].map((char) => CYRILLIC[char] ?? char).join('')
  const slug = latin.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/g, '')
  return slug === '' ? 'document' : slug
}

/** A safe download name: the title as slug plus a short part of the document id, so two documents never collide. */
export function filenameFor(title: string, id: string, format: DocumentFormat): string {
  const short = id.replace(/^doc_/, '').replace(/[^a-z0-9]/g, '').slice(0, 6) || 'doc'
  return `${slugify(title)}-${short}.${format}`
}

const ITEM_PLACEHOLDERS = ['quantity', 'unit_price', 'amount'] as const

/** One item per line in the edit form: Description | Quantity | Unit price | Amount. */
export function itemsToText(items: readonly DocumentItem[]): string {
  return items
    .map((item) => {
      const parts = [item.description, item.quantity, item.unitPrice, item.amount]
      while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop()
      return parts.join(' | ')
    })
    .join('\n')
}

// shortcut: "|" separates the four fields, so an item description that itself contains "|" needs the operation rather than the form; upgrade to a per-item form if people edit such items in the page.
export function parseItemsText(text: string): Array<{ description: string; quantity: string; unit_price: string; amount: string }> {
  const items: Array<{ description: string; quantity: string; unit_price: string; amount: string }> = []
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim()
    if (line === '') continue
    const parts = line.split('|').map((part) => part.trim())
    if (parts.length > 4)
      throw new DocumentError('bad_input', `Item line ${String(index + 1)} has more than four parts; use Description | Quantity | Unit price | Amount.`)
    const description = parts[0] ?? ''
    if (description === '')
      throw new DocumentError('bad_input', `Item line ${String(index + 1)} needs a description before the first |.`)
    const rest = ITEM_PLACEHOLDERS.map((_, at) => parts[at + 1] ?? '')
    items.push({ description, quantity: rest[0] ?? '', unit_price: rest[1] ?? '', amount: rest[2] ?? '' })
  }
  return items
}
