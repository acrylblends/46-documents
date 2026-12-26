/**
 * The fixed words of a document (kind label, Reference, Date, the items table headings, the page line, the DRAFT word
 * and its note) in the six languages a document may be written in, and the date written the way each language writes
 * it. Text from another box is never translated or changed here: only these labels follow the document's language.
 */
import type { DocumentKind, Language } from './model.ts'

export interface DocumentLabels {
  /** The language's own name, for the edit form's select. */
  readonly languageName: string
  /** The kind at the top of the file, upper case. */
  readonly kind: Record<DocumentKind, string>
  /** The short kind name in the page. */
  readonly kindName: Record<DocumentKind, string>
  readonly reference: string
  readonly date: string
  readonly table: {
    readonly description: string
    readonly quantity: string
    readonly unitPrice: string
    readonly amount: string
  }
  page(page: number, total: number): string
  /** The unmistakable DRAFT word of an invoice draft (ENTWURF, NÁVRH, ...). */
  readonly draftTitle: string
  readonly draftNote: string
  /** The sentence in the operation answer for an invoice draft. */
  readonly answerNote: string
}

const EN: DocumentLabels = {
  languageName: 'English',
  kind: { letter: 'LETTER', offer: 'OFFER', invoice_draft: 'INVOICE DRAFT', meeting_notes: 'MEETING NOTES' },
  kindName: { letter: 'Letter', offer: 'Offer', invoice_draft: 'Invoice draft', meeting_notes: 'Meeting notes' },
  reference: 'Reference',
  date: 'Date',
  table: { description: 'Description', quantity: 'Qty', unitPrice: 'Unit price', amount: 'Amount' },
  page: (page, total) => `Page ${String(page)} of ${String(total)}`,
  draftTitle: 'DRAFT',
  draftNote: 'DRAFT - not a tax document. Review all amounts and tax before sending.',
  answerNote: 'This is a DRAFT invoice, marked DRAFT in the files. No amounts or tax were calculated or checked; review every number before sending.',
}

const DE: DocumentLabels = {
  languageName: 'Deutsch',
  kind: { letter: 'BRIEF', offer: 'ANGEBOT', invoice_draft: 'RECHNUNGSENTWURF', meeting_notes: 'BESPRECHUNGSNOTIZEN' },
  kindName: { letter: 'Brief', offer: 'Angebot', invoice_draft: 'Rechnungsentwurf', meeting_notes: 'Besprechungsnotizen' },
  reference: 'Referenz',
  date: 'Datum',
  table: { description: 'Beschreibung', quantity: 'Menge', unitPrice: 'Einzelpreis', amount: 'Betrag' },
  page: (page, total) => `Seite ${String(page)} von ${String(total)}`,
  draftTitle: 'ENTWURF',
  draftNote: 'ENTWURF - kein Steuerdokument. Alle Beträge und Steuern vor dem Versenden prüfen.',
  answerNote: 'Dies ist ein Rechnungsentwurf, in den Dateien als ENTWURF markiert. Es wurden keine Beträge oder Steuern berechnet oder geprüft; prüfen Sie jede Zahl vor dem Versenden.',
}

const CS: DocumentLabels = {
  languageName: 'Čeština',
  kind: { letter: 'DOPIS', offer: 'NABÍDKA', invoice_draft: 'NÁVRH FAKTURY', meeting_notes: 'ZÁPIS Z PORADY' },
  kindName: { letter: 'Dopis', offer: 'Nabídka', invoice_draft: 'Návrh faktury', meeting_notes: 'Zápis z porady' },
  reference: 'Označení',
  date: 'Datum',
  table: { description: 'Popis', quantity: 'Množství', unitPrice: 'Jedn. cena', amount: 'Částka' },
  page: (page, total) => `Strana ${String(page)} z ${String(total)}`,
  draftTitle: 'NÁVRH',
  draftNote: 'NÁVRH - není daňový doklad. Před odesláním zkontrolujte všechny částky a daně.',
  answerNote: 'Toto je návrh faktury, v souborech označený NÁVRH. Žádné částky ani daně nebyly vypočteny ani ověřeny; před odesláním zkontrolujte každé číslo.',
}

const ES: DocumentLabels = {
  languageName: 'Español',
  kind: { letter: 'CARTA', offer: 'OFERTA', invoice_draft: 'BORRADOR DE FACTURA', meeting_notes: 'NOTAS DE REUNIÓN' },
  kindName: { letter: 'Carta', offer: 'Oferta', invoice_draft: 'Borrador de factura', meeting_notes: 'Notas de reunión' },
  reference: 'Referencia',
  date: 'Fecha',
  table: { description: 'Descripción', quantity: 'Cant.', unitPrice: 'Precio unit.', amount: 'Importe' },
  page: (page, total) => `Página ${String(page)} de ${String(total)}`,
  draftTitle: 'BORRADOR',
  draftNote: 'BORRADOR - no es un documento fiscal. Revise todos los importes e impuestos antes de enviarlo.',
  answerNote: 'Esta es una factura en BORRADOR, marcada como BORRADOR en los archivos. No se calcularon ni comprobaron importes ni impuestos; revise cada cifra antes de enviarla.',
}

const RU: DocumentLabels = {
  languageName: 'Русский',
  kind: { letter: 'ПИСЬМО', offer: 'ПРЕДЛОЖЕНИЕ', invoice_draft: 'ЧЕРНОВИК СЧЁТА', meeting_notes: 'ЗАМЕТКИ ВСТРЕЧИ' },
  kindName: { letter: 'Письмо', offer: 'Предложение', invoice_draft: 'Черновик счёта', meeting_notes: 'Заметки встречи' },
  reference: 'Номер',
  date: 'Дата',
  table: { description: 'Описание', quantity: 'Кол-во', unitPrice: 'Цена за ед.', amount: 'Сумма' },
  page: (page, total) => `Страница ${String(page)} из ${String(total)}`,
  draftTitle: 'ЧЕРНОВИК',
  draftNote: 'ЧЕРНОВИК - не налоговый документ. Проверьте все суммы и налоги перед отправкой.',
  answerNote: 'Это ЧЕРНОВИК счёта, в файлах он помечен как ЧЕРНОВИК. Суммы и налоги не рассчитывались и не проверялись; проверьте каждое число перед отправкой.',
}

const UK: DocumentLabels = {
  languageName: 'Українська',
  kind: { letter: 'ЛИСТ', offer: 'ПРОПОЗИЦІЯ', invoice_draft: 'ЧЕРНЕТКА РАХУНКУ', meeting_notes: 'НОТАТКИ ЗУСТРІЧІ' },
  kindName: { letter: 'Лист', offer: 'Пропозиція', invoice_draft: 'Чернетка рахунку', meeting_notes: 'Нотатки зустрічі' },
  reference: 'Номер',
  date: 'Дата',
  table: { description: 'Опис', quantity: 'К-сть', unitPrice: 'Ціна за од.', amount: 'Сума' },
  page: (page, total) => `Сторінка ${String(page)} з ${String(total)}`,
  draftTitle: 'ЧЕРНЕТКА',
  draftNote: 'ЧЕРНЕТКА - не податковий документ. Перевірте всі суми та податки перед надсиланням.',
  answerNote: 'Це ЧЕРНЕТКА рахунку, у файлах вона позначена як ЧЕРНЕТКА. Суми та податки не розраховувалися й не перевірялися; перевірте кожне число перед надсиланням.',
}

const LABELS: Readonly<Record<Language, DocumentLabels>> = { en: EN, de: DE, cs: CS, es: ES, ru: RU, uk: UK }

export function labelsOf(language: Language): DocumentLabels {
  return LABELS[language]
}

export function allLabels(): DocumentLabels[] {
  return Object.values(LABELS)
}

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const pad2 = (value: number): string => String(value).padStart(2, '0')

/** A stored date (YYYY-MM-DD) as the document's language writes it: 26 December 2026, 26.12.2026, 26. 12. 2026, 26/12/2026. */
export function formatDocumentDate(date: string, language: Language): string {
  if (date === '') return ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (match === null) return date
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  switch (language) {
    case 'en':
      return `${String(day)} ${MONTHS_EN[month - 1] ?? ''} ${String(year)}`.replace('  ', ' ')
    case 'de':
      return `${pad2(day)}.${pad2(month)}.${String(year)}`
    case 'cs':
      return `${String(day)}. ${String(month)}. ${String(year)}`
    case 'es':
      return `${pad2(day)}/${pad2(month)}/${String(year)}`
    case 'ru':
    case 'uk':
      return `${pad2(day)}.${pad2(month)}.${String(year)}`
  }
}
