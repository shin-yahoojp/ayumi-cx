import type { CallKind } from './model.js'

const EVENT_METHODS = [
  'track',
  'trackEvent',
  'logEvent',
  'sendEvent',
  'event',
  'send',
  'record',
  'capture',
  'emit',
]
const IDENTITY_METHODS = ['identify', 'setUserId', 'setUser', 'login']
const PROFILE_METHODS = ['setUserProperties', 'setUserProperty', 'setTraits', 'setAttributes', 'setProfile']
const VIEW_METHODS = ['page', 'pageview', 'trackPageView', 'screen', 'trackScreen', 'setScreen']
export const COMMAND_WORDS = ['event', 'track', 'send']
export const PUSH_METHOD = 'push'
export const PUSH_EVENT_KEY = 'event'

const MAX_RECEIVER_UNITS = 120

const OWN_RECEIVERS = ['Ayumi', 'Ayumi.shared', 'Ayumi.INSTANCE', 'Ayumi.instance', 'AyumiEvents']

export function isOwnReceiver(receiver: string): boolean {
  return OWN_RECEIVERS.includes(receiver) || /^ayumiEvents[0-9]{0,3}$/.test(receiver)
}

export function callKindOf(
  receiver: string,
  method: string,
  extraCalls: ReadonlySet<string>,
): CallKind | null {
  if (isOwnReceiver(receiver)) return null
  if (extraCalls.has(`${receiver}.${method}`)) return 'event'
  if (EVENT_METHODS.includes(method)) return 'event'
  if (IDENTITY_METHODS.includes(method)) return 'identity'
  if (PROFILE_METHODS.includes(method)) return 'profile'
  if (VIEW_METHODS.includes(method)) return 'view'
  return null
}

export function isSingleKeyProfileMethod(method: string): boolean {
  return method === 'setUserProperty'
}

export function normalizeReceiver(source: string): string | null {
  let result = ''
  let pendingSpace = false
  for (const character of source) {
    if (character === ' ' || character === '\n' || character === '\t' || character === '\r') {
      pendingSpace = true
      continue
    }
    const unit = character.codePointAt(0) ?? 0
    if (unit < 0x20 || unit === 0x7f) return null
    if (pendingSpace && /[A-Za-z0-9_$]/.test(character) && /[A-Za-z0-9_$]$/.test(result)) result += ' '
    pendingSpace = false
    result += character
  }
  if (result === '' || result.length > MAX_RECEIVER_UNITS) return null
  return result
}

export function parseCallSelector(selector: string): { receiver: string; method: string } | null {
  const dot = selector.lastIndexOf('.')
  if (dot <= 0 || dot === selector.length - 1) return null
  const receiver = selector.slice(0, dot)
  const method = selector.slice(dot + 1)
  if (!/^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(method)) return null
  if (normalizeReceiver(receiver) !== receiver) return null
  return { receiver, method }
}
