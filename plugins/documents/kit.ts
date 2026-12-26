/**
 * The one WebBoxes kit this Blend uses, cached for the environment it was made from. In a box the platform's provider
 * checks the broker's signatures and carries calls through the rules; on a laptop the local provider lets two local
 * Blends talk. The same kit answers the page's permission asks (`permissions.may`).
 */
import { createKit, type Kit } from '@acryldev/webboxes-kit'

export type Env = Readonly<Record<string, string | undefined>>

export const envText = (value: string | undefined): string => (value ?? '').trim()

/** A WebBoxes box: the broker address and the box's own credential. */
export const isPlatformBoxEnv = (env: Env): boolean =>
  envText(env.WEBBOXES_BROKER_URL) !== '' && envText(env.WEBBOXES_BOX_TOKEN) !== ''

/** The kit's local provider: a named box on this machine, reached at WEBBOXES_APP_URL or PORT. */
export const isLocalKitEnv = (env: Env): boolean =>
  envText(env.WEBBOXES_BOX_NAME) !== '' && (envText(env.WEBBOXES_APP_URL) !== '' || envText(env.PORT) !== '')

export const hasKitEnv = (env: Env): boolean => isPlatformBoxEnv(env) || isLocalKitEnv(env)

let cached: { key: string; kit: Kit } | undefined
let appliedSetup: ((kit: Kit) => void) | undefined

const keyOf = (env: Env): string =>
  [
    env.WEBBOXES_BROKER_URL,
    env.WEBBOXES_BOX_TOKEN,
    env.WEBBOX_ID,
    env.WEBBOXES_WEBHOOK_SECRET,
    env.WEBBOXES_BOX_NAME,
    env.WEBBOXES_APP_URL,
    env.PORT,
    env.WEBBOXES_LOCAL_DIR,
  ]
    .map((value) => value ?? '')
    .join('\n')

/**
 * The kit for this environment, made once per environment. `setup` registers this box's operations on the kit the
 * first time that setup is seen, so a local box's entry already lists its operations before another box calls it.
 */
export function kitFor(env: Env, setup?: (kit: Kit) => void): Kit | undefined {
  if (!hasKitEnv(env)) return undefined
  const key = keyOf(env)
  if (cached === undefined || cached.key !== key) {
    try {
      cached = { key, kit: createKit({ env: { ...env } }) }
      appliedSetup = undefined
    } catch (error) {
      console.error('documents: could not create the WebBoxes kit:', error)
      return undefined
    }
  }
  if (setup !== undefined && setup !== appliedSetup) {
    setup(cached.kit)
    appliedSetup = setup
  }
  return cached.kit
}
