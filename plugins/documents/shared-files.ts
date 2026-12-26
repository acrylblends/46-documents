/**
 * The project's shared files, as a WebBoxes box sees them (spec 031 FR-007): `WEBBOXES_FILES_URL`, the box's own
 * `WEBBOXES_BOX_TOKEN` and its `WEBBOX_ID`. The box writes into its own folder with the platform's three steps: ask for
 * an upload URL, PUT the bytes there, commit with the ticket and the SHA-256. Outside a box (a laptop, the local kit)
 * no client exists and files stay in the Documents box itself.
 */
import { createHash } from 'node:crypto'

type Env = Readonly<Record<string, string | undefined>>

export interface SharedFilePut {
  path: string
  contentType: string
  bytes: Buffer
}

export interface SharedFileSaved {
  ref: string
  path: string
  version: number
}

export interface SharedFilesClient {
  put(input: SharedFilePut): Promise<SharedFileSaved>
}

export interface PlatformFilesOptions {
  /** `WEBBOXES_FILES_URL` (or the broker URL): the base of `<base>/<box id>/files`. */
  base: string
  boxId: string
  token: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

const textOf = (value: string | undefined): string => (value ?? '').trim()

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function reasonOf(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body) as unknown
    const record = asRecord(parsed)
    if (record !== undefined && typeof record.error === 'string' && record.error.trim() !== '') return record.error.trim()
    if (record !== undefined && typeof record.message === 'string' && record.message.trim() !== '') return record.message.trim()
  } catch {
    // not JSON: fall through to the status
  }
  return `answered ${String(status)}`
}

export class PlatformFilesClient implements SharedFilesClient {
  private readonly base: string
  private readonly boxId: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: PlatformFilesOptions) {
    this.base = options.base.replace(/\/+$/, '')
    this.boxId = options.boxId
    this.token = options.token
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 20_000
  }

  private async postJson(url: string, body: unknown, what: string): Promise<Record<string, unknown>> {
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      throw new Error(`${what} could not be reached (${error instanceof Error ? error.message : 'network error'})`)
    }
    const text = await response.text()
    if (!response.ok) throw new Error(`${what} ${reasonOf(response.status, text)}`)
    let parsed: Record<string, unknown> | undefined
    try {
      parsed = asRecord(JSON.parse(text) as unknown)
    } catch {
      parsed = undefined
    }
    if (parsed === undefined) throw new Error(`${what} answered something that is not a JSON object`)
    return parsed
  }

  async put(input: SharedFilePut): Promise<SharedFileSaved> {
    const filesUrl = `${this.base}/${encodeURIComponent(this.boxId)}/files`
    const upload = await this.postJson(
      filesUrl,
      { op: 'upload', path: input.path, content_type: input.contentType, size: input.bytes.length },
      'The project shared files',
    )
    const target = asRecord(upload.upload)
    const ticket = typeof upload.ticket === 'string' ? upload.ticket : ''
    if (target === undefined || typeof target.url !== 'string' || ticket === '')
      throw new Error('The project shared files answered without an upload address')

    const headers: Record<string, string> = {}
    const givenHeaders = asRecord(target.headers)
    if (givenHeaders !== undefined) {
      for (const [name, value] of Object.entries(givenHeaders)) if (typeof value === 'string') headers[name] = value
    }
    if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type'))
      headers['content-type'] = input.contentType

    let stored: Response
    try {
      stored = await this.fetchImpl(target.url, {
        method: typeof target.method === 'string' ? target.method : 'PUT',
        headers,
        body: new Uint8Array(input.bytes),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      throw new Error(`The file bytes could not be sent to the project shared files (${error instanceof Error ? error.message : 'network error'})`)
    }
    if (!stored.ok) throw new Error(`The project shared files refused the bytes (${reasonOf(stored.status, await stored.text())})`)

    const sha256 = createHash('sha256').update(input.bytes).digest('hex')
    const committed = await this.postJson(filesUrl, { op: 'commit', ticket, sha256 }, 'The project shared files')
    const file = asRecord(committed.file)
    const ref = file !== undefined && typeof file.ref === 'string' ? file.ref : ''
    if (ref === '' || !ref.startsWith('file:')) throw new Error('The project shared files answered without a file reference')
    return {
      ref,
      path: file !== undefined && typeof file.path === 'string' ? file.path : input.path,
      version: file !== undefined && typeof file.version === 'number' ? file.version : 1,
    }
  }
}

/** The shared-files client of a WebBoxes box, or undefined outside one (a laptop, or before the platform set the variables). */
export function sharedFilesFromEnv(env: Env, fetchImpl: typeof fetch = fetch): SharedFilesClient | undefined {
  const base = textOf(env.WEBBOXES_FILES_URL) || textOf(env.WEBBOXES_BROKER_URL)
  const token = textOf(env.WEBBOXES_BOX_TOKEN)
  const boxId = textOf(env.WEBBOX_ID)
  if (base === '' || token === '' || boxId === '') return undefined
  return new PlatformFilesClient({ base, boxId, token, fetchImpl })
}
