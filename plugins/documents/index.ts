/**
 * The Documents plugin: one service (documents in the app's home), the page at /, the operations at /operations/<name>
 * (the frame mounts both under /app). In a WebBoxes box the files also go to the project's shared files; the page's
 * writes ask the platform whether the person may edit this box.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@acryldev/instance'
import { hasKitEnv } from './kit.ts'
import { createOperations } from './operations.ts'
import { DocumentService } from './service.ts'
import { sharedFilesFromEnv } from './shared-files.ts'
import { uiApp } from './ui.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    documents: DocumentService
  }
}

export const name = 'documents'
export const inject = ['router', 'appInstance']

export function apply(ctx: Context): void {
  const service = new DocumentService({ home: ctx.appInstance.home, sharedFiles: sharedFilesFromEnv(process.env) })
  ctx.provide('documents', service)
  const operations = createOperations(service)
  // Make the kit now when the environment names one: a local box then lists its operations in the shared folder from the start.
  operations.kitForEnv(process.env)
  const mayEdit = async (request: Request): Promise<boolean> => {
    const env = process.env
    // Outside a box the kit's local rule holds: the one local user may do everything.
    if (!hasKitEnv(env)) return true
    const kit = operations.kitForEnv(env)
    if (kit === undefined) return false
    return kit.permissions.may(request, 'box.edit')
  }
  ctx.router.route('/operations', operations.app)
  ctx.router.route('/', uiApp(service, { mayEdit }))
}
