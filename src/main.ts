import { fileURLToPath } from 'node:url'
import { selectInstance } from '@acryldev/instance'
import { createApp } from './app.ts'

// The composition root: the one place that reads the environment (through selectInstance) and chooses where the app lives.
const chosen = selectInstance({
  projectRoot: fileURLToPath(new URL('..', import.meta.url)),
  env: process.env,
})
const app = await createApp(chosen)
console.log(`Documents listening on ${app.url} (data in ${chosen.home})`)

const stop = async () => {
  await app.stop()
  console.log('stopped')
  process.exit(0)
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
