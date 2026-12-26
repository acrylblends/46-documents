/**
 * A refusal the caller is told in plain words: bad input, a document that is not there, a delete without confirmation,
 * or shared files that could not take a file. The HTTP operations answer 4xx with `{ error: code, message }`, which the
 * WebBoxes broker passes on as the box's own refusal.
 */
export class DocumentError extends Error {
  override name = 'DocumentError'
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}
