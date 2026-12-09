import {
  OBJECT_CALL_TIMEOUT_MS,
  ObjectStoreError,
  TransientObjectStoreError,
} from '../kernel/ports/object-store.js'

export interface ObjectCallOptions {
  readonly timeoutMs?: number
}

function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(new TransientObjectStoreError('the call to the object store timed out'))
      },
      { once: true },
    )
  })
}

// A call that ignores the signal is still given up: the race settles when the deadline passes.
export async function withDeadline<T>(
  options: ObjectCallOptions,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, options.timeoutMs ?? OBJECT_CALL_TIMEOUT_MS)
  try {
    return await Promise.race([run(controller.signal), rejectOnAbort(controller.signal)])
  } finally {
    clearTimeout(timer)
  }
}

export function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

export function statusError(status: number): ObjectStoreError {
  const message = `the object store answered ${status}`
  return isTransientStatus(status) ? new TransientObjectStoreError(message) : new ObjectStoreError(message)
}

export function asObjectStoreError(error: unknown): ObjectStoreError {
  if (error instanceof ObjectStoreError) return error
  return new TransientObjectStoreError('the object store could not be reached', { cause: error })
}
