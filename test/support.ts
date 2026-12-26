import { mkdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pinnedInstance, withPort } from '@acryldev/instance'
import { createApp, type App, type AppOptions } from '../src/app.ts'
import type {} from '../plugins/documents/index.ts'
import type { CreateInput } from '../plugins/documents/model.ts'

/** Throwaway homes live inside the project (`.acrylblends/` is ignored by git): a sandboxed agent may not write to the system temp folder. */
export const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(projectRoot, '.acrylblends', 'test')
mkdirSync(scratch, { recursive: true })

/** Boot the app in a throwaway home with no server, run the test, always stop it and remove the home. */
export async function withApp(run: (app: App, home: string) => Promise<void>, options: AppOptions = {}): Promise<void> {
  const home = await mkdtemp(join(scratch, 'app-test-'))
  const app = await createApp(withPort(pinnedInstance(home, { root: projectRoot }), 0), { ...options, listen: false })
  try {
    await run(app, home)
  } finally {
    await app.stop()
    await rm(home, { recursive: true, force: true })
  }
}

/** Runs a test with environment variables set, restoring the previous values afterwards. */
export async function withEnv<T>(vars: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(vars)) {
    saved.set(key, process.env[key])
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await run()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

/** A form POST with the Origin header csrf requires. */
export function formPost(data: Record<string, string>, extra: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    body: new URLSearchParams(data),
    headers: { origin: 'http://localhost', ...extra },
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      probe.close(() => resolve(port))
    })
  })
}

/** A throwaway home folder inside the project's test scratch area. */
export async function scratchHome(prefix = 'home-'): Promise<string> {
  return mkdtemp(join(scratch, prefix))
}

export async function removeHome(home: string): Promise<void> {
  await rm(home, { recursive: true, force: true })
}

/** Boots the app really listening on a free port in a throwaway home; returns its URL and a stop that removes the home. */
export async function listeningApp(prefix = 'listen-'): Promise<{ url: string; home: string; stop: () => Promise<void>; app: App }> {
  const home = await scratchHome(prefix)
  const port = await freePort()
  let app: App | undefined
  try {
    app = await createApp(withPort(pinnedInstance(home, { root: projectRoot }), port))
  } catch (error) {
    await rm(home, { recursive: true, force: true })
    throw error
  }
  const started = app
  return {
    url: started.url,
    home,
    app: started,
    stop: async () => {
      await started.stop()
      await rm(home, { recursive: true, force: true })
    },
  }
}

/** Polls a health address until the server answers (a started server listens at once, but a busy machine may take a moment). */
export async function waitForHealth(url: string, timeoutMs = 10_000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const answer = await fetch(`${url}/health`)
      if (answer.ok) return
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`The app at ${url} did not answer /health in ${String(timeoutMs)} ms.`)
}

export function sampleInput(overrides: Partial<CreateInput> = {}): CreateInput {
  return {
    title: 'Angebot für Herrn Novák',
    kind: 'offer',
    language: 'de',
    formats: ['pdf'],
    recipient: 'Herrn Jan Novák\nDlouhá 12\n110 00 Praha 1',
    sender: 'Muster GmbH\nStraße 17\n10117 Berlin',
    reference: 'ANG-2026-042',
    date: '2026-12-26',
    text: [
      'Sehr geehrter Herr Novák,',
      '',
      'vielen Dank für Ihre Anfrage. Nachfolgend erhalten wir Ihnen unser Angebot:',
      '',
      '## Leistungen',
      '- Beratung und Planung der Umsetzung',
      '- Lieferung und Montage vor Ort',
      '',
      'Mit freundlichen Grüßen',
      'Muster GmbH',
    ].join('\n'),
    items: [
      { description: 'Beratung und Planung', quantity: '5 h', unitPrice: '95,00 €', amount: '475,00 €' },
      { description: 'Lieferung und Montage', quantity: '1', unitPrice: '850,00 €', amount: '850,00 €' },
    ],
    ...overrides,
  }
}

/** Turns our CreateInput into the JSON the operations take (snake_case fields, format string). */
export function operationInput(input: CreateInput): Record<string, unknown> {
  const format = input.formats.length === 2 ? 'both' : (input.formats[0] ?? 'pdf')
  return {
    title: input.title,
    kind: input.kind,
    language: input.language,
    format,
    text: input.text,
    recipient: input.recipient,
    sender: input.sender,
    reference: input.reference,
    date: input.date,
    items: input.items.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      amount: item.amount,
    })),
  }
}

/** Czech, German and Russian letters with the signs and marks a real letter uses. */
export const ACCENTS = {
  czech: 'Příšerně žluťoučký kůň úpěl ďábelské ódy. ČŘŠŽĎŤŇĚŮÁÉÍÓÚÝ',
  german: 'Grüße aus München: Straße, Äpfel, Öl, Über, Fußball, „Angebot“ – 1.200,00 €',
  russian: 'Съешь же ещё этих мягких французских булок, да выпей чаю. ЁёЙйЩщЪъЫыЬьЭэЮюЯя',
} as const
