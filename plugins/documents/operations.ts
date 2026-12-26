/**
 * The HTTP operations other boxes, the platform's broker and the box agent call, declared in blend.yaml under
 * spec.offers.operations and answered at /operations/<name> (under the frame's app mount: /app/operations/<name>).
 * In a WebBoxes box the WebBoxes kit verifies the broker's signed call and refuses an unsigned one with one generic 401;
 * outside a box the same operations answer the box agent's loopback call and a matching operations token. Each answer
 * is a document and its file references, never the file bytes.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, timingSafeEqual } from 'node:crypto'
import { Acryl, type Context as RouteContext } from '@acryldev/blends'
import { getConnInfo } from '@acryldev/blends/conninfo'
import type { Kit } from '@acryldev/webboxes-kit'
import { DocumentError } from './errors.ts'
import { envText, isPlatformBoxEnv, kitFor, type Env } from './kit.ts'
import { isRecord } from './model.ts'
import type { DocumentService } from './service.ts'

export const OPERATION_NAMES = [
  'documents.create',
  'documents.list',
  'documents.read',
  'documents.update',
  'documents.delete',
] as const

export type OperationName = (typeof OPERATION_NAMES)[number]

export const MAX_BODY_BYTES = 64_000
const BODY_MESSAGE = 'Send a JSON object body (at most 64000 characters).'
const INPUT_ERROR_PREFIX = '__webboxes_input_error__:'
const REFUSED_BODY = { error: 'The call is not signed by the platform.' }

type Operation = (input: Record<string, unknown>, prefix: string) => Promise<unknown> | unknown

export function operationTable(service: DocumentService): Record<OperationName, Operation> {
  return {
    'documents.create': (input, prefix) => service.create(input, prefix),
    'documents.list': (input) => service.list(input),
    'documents.read': (input, prefix) => service.read(input, prefix),
    'documents.update': (input, prefix) => service.update(input, prefix),
    'documents.delete': (input) => service.delete(input),
  }
}

/** Constant-time comparison of two strings, whatever their lengths. */
function safeEqual(left: string, right: string): boolean {
  const a = createHash('sha256').update(left, 'utf8').digest()
  const b = createHash('sha256').update(right, 'utf8').digest()
  return timingSafeEqual(a, b)
}

/** A matching operations token (DOCUMENTS_OPERATIONS_TOKEN), compared in constant time: for a local call without a box. */
export function operationsTokenAllowed(headers: Headers, env: Env = process.env): boolean {
  const expected = envText(env.DOCUMENTS_OPERATIONS_TOKEN)
  if (expected === '') return false
  const authorization = headers.get('authorization') ?? ''
  const presented = authorization.toLowerCase().startsWith('bearer ')
    ? authorization.slice(7).trim()
    : (headers.get('x-documents-operations-token') ?? '').trim()
  return presented !== '' && safeEqual(presented, expected)
}

const isLoopbackAddress = (address: string | undefined): boolean =>
  address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || (address !== undefined && address.startsWith('127.'))
const isLoopbackHost = (host: string): boolean => /^(127\.|localhost(\b|:)|\[::1\](:|$)|::1(:|$))/i.test(host.trim())

/** The box agent's direct loopback call (app_do), which carries no broker signature; the public gate never matches this. */
function isDirectBoxCall(c: RouteContext): boolean {
  try {
    return isLoopbackAddress(getConnInfo(c).remote.address) && isLoopbackHost(c.req.raw.headers.get('host') ?? '')
  } catch {
    return false
  }
}

const jsonResponse = (status: number, body: unknown): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

/** The operation name from a request path, at /operations/ or under a host mount prefix such as /app/operations/. */
function operationNameOf(url: string): string {
  const pathname = new URL(url).pathname
  const at = pathname.lastIndexOf('/operations/')
  if (at === -1) return ''
  try {
    return decodeURIComponent(pathname.slice(at + '/operations/'.length))
  } catch {
    return pathname.slice(at + '/operations/'.length)
  }
}

/** The mount prefix a request carries ("/app" in the frame, "" on the app's own server); used to build download paths. */
function mountPrefixOf(url: string): string {
  const pathname = new URL(url).pathname
  const at = pathname.lastIndexOf('/operations/')
  if (at <= 0) return ''
  const prefix = pathname.slice(0, at)
  return /^(\/[A-Za-z0-9._~-]+)+$/.test(prefix) ? prefix : ''
}

interface RequestState {
  readonly oversized: boolean
  readonly badBody: boolean
  readonly prefix: string
}

export interface DocumentsOperations {
  readonly app: Acryl
  /** The kit for `env`, with this box's operations offered on it; undefined outside any kit environment. */
  readonly kitForEnv: (env: Env) => Kit | undefined
}

/**
 * The operations app (mount it at /operations) and the kit lookup the page's permission check shares, so one kit
 * carries both the offered operations and `permissions.may`.
 */
export function createOperations(service: DocumentService): DocumentsOperations {
  const app = new Acryl()
  const table = operationTable(service)
  const requestContext = new AsyncLocalStorage<RequestState>()

  const refuse = (): Response => jsonResponse(401, REFUSED_BODY)

  const setup = (kit: Kit): void => {
    for (const name of OPERATION_NAMES) {
      const entry = table[name]
      kit.boxes.offer(name, async (input) => {
        const state = requestContext.getStore()
        if (state?.oversized === true) {
          throw new Error(`${INPUT_ERROR_PREFIX}${JSON.stringify({ status: 413, error: 'too_large', message: BODY_MESSAGE })}`)
        }
        if (state?.badBody === true || !isRecord(input)) {
          throw new Error(`${INPUT_ERROR_PREFIX}${JSON.stringify({ status: 400, error: 'bad_input', message: BODY_MESSAGE })}`)
        }
        try {
          return await entry(input, state?.prefix ?? '')
        } catch (error) {
          if (error instanceof DocumentError) {
            throw new Error(
              `${INPUT_ERROR_PREFIX}${JSON.stringify({ status: error.status, error: error.code, message: error.message })}`,
            )
          }
          throw error
        }
      })
    }
  }

  const kitForEnv = (env: Env): Kit | undefined => kitFor(env, setup)

  const handleDirect = async (c: RouteContext): Promise<Response> => {
    let raw = ''
    try {
      raw = await c.req.text()
    } catch {
      return jsonResponse(400, { error: 'bad_input', message: BODY_MESSAGE })
    }
    if (raw.length > MAX_BODY_BYTES) return jsonResponse(413, { error: 'too_large', message: BODY_MESSAGE })
    let input: Record<string, unknown> = {}
    if (raw.trim() !== '') {
      try {
        const parsed: unknown = JSON.parse(raw)
        if (!isRecord(parsed)) return jsonResponse(400, { error: 'bad_input', message: BODY_MESSAGE })
        input = parsed
      } catch {
        return jsonResponse(400, { error: 'bad_input', message: BODY_MESSAGE })
      }
    }
    const name = operationNameOf(c.req.url)
    if (!(OPERATION_NAMES as readonly string[]).includes(name)) {
      return jsonResponse(404, {
        error: 'not_found',
        message: `The documents box has no operation "${name.slice(0, 60)}". It offers ${OPERATION_NAMES.join(', ')}.`,
      })
    }
    const entry = table[name as OperationName]
    try {
      return jsonResponse(200, await entry(input, mountPrefixOf(c.req.url)))
    } catch (error) {
      if (error instanceof DocumentError) return jsonResponse(error.status, { error: error.code, message: error.message })
      console.error('documents operation failed:', error)
      return jsonResponse(500, { error: 'internal', message: 'Internal error.' })
    }
  }

  const handleKit = async (c: RouteContext, kit: Kit): Promise<Response> => {
    let raw = ''
    try {
      raw = await c.req.raw.clone().text()
    } catch {
      raw = ''
    }
    const oversized = raw.length > MAX_BODY_BYTES
    let badBody = false
    if (raw.trim() === '') badBody = raw !== ''
    else {
      try {
        badBody = !isRecord(JSON.parse(raw) as unknown)
      } catch {
        badBody = true
      }
    }
    const state: RequestState = { oversized, badBody, prefix: mountPrefixOf(c.req.url) }
    const answer = await requestContext.run(state, () => kit.handle(c.req.raw))
    if (answer === null) return jsonResponse(404, { error: 'not_found', message: 'no such operation' })
    if (answer.status === 500) {
      const body = (await answer.clone().json().catch(() => null)) as { error?: unknown } | null
      const message = typeof body?.error === 'string' ? body.error : ''
      if (message.startsWith(INPUT_ERROR_PREFIX)) {
        try {
          const detail = JSON.parse(message.slice(INPUT_ERROR_PREFIX.length)) as { status?: unknown; error?: unknown; message?: unknown }
          const status = typeof detail.status === 'number' && detail.status >= 400 && detail.status < 500 ? detail.status : 400
          return jsonResponse(status, {
            error: typeof detail.error === 'string' ? detail.error : 'refused',
            message: typeof detail.message === 'string' ? detail.message : BODY_MESSAGE,
          })
        } catch {
          return jsonResponse(400, { error: 'refused', message: BODY_MESSAGE })
        }
      }
      if (oversized) return jsonResponse(413, { error: 'too_large', message: BODY_MESSAGE })
      if (badBody) return jsonResponse(400, { error: 'bad_input', message: BODY_MESSAGE })
      console.error('documents operation failed:', message)
      return jsonResponse(500, { error: 'internal', message: 'Internal error.' })
    }
    return answer
  }

  const serve = async (c: RouteContext): Promise<Response> => {
    const env = process.env
    if (operationsTokenAllowed(c.req.raw.headers, env)) return handleDirect(c)
    if (isPlatformBoxEnv(env) && isDirectBoxCall(c)) return handleDirect(c)
    const kit = kitForEnv(env)
    if (kit === undefined) return refuse()
    // The unsigned compatibility flag trusts the envelope headers, so an unsigned call in a box still needs the org it
    // carries; the public gate strips every webboxes-* header from visitors.
    if (isPlatformBoxEnv(env)) {
      const headers = c.req.raw.headers
      const signed = headers.has('webboxes-signature') || headers.has('webboxes-timestamp') || headers.has('webboxes-call-id')
      if (!signed && (headers.get('webboxes-org') ?? '').trim() === '') return refuse()
    }
    return handleKit(c, kit)
  }

  for (const name of OPERATION_NAMES) app.post(`/${name}`, (c) => serve(c))
  // Any other single-segment POST also reaches serve: an unknown operation gets a JSON 404 (or the kit's own) in plain words.
  app.post('/:name', (c) => serve(c))
  app.notFound((c) => jsonResponse(404, { error: 'not_found', message: 'no such operation' }))
  return { app, kitForEnv }
}
