import { chmod, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { hexEncode } from '@ayumi-cx/core'
import {
  MAX_OBJECT_BYTES,
  ObjectStoreArgumentError,
  ObjectStoreError,
  TransientObjectStoreError,
  requireObjectBytes,
  requireObjectKey,
} from '../kernel/ports/object-store.js'
import type { ObjectStore } from '../kernel/ports/object-store.js'
import type { Random } from '../kernel/ports/random.js'
import { withDeadline } from './object-calls.js'
import type { ObjectCallOptions } from './object-calls.js'

const DIRECTORY_MODE = 0o700
const FILE_MODE = 0o600
const TRANSIENT_CODES: ReadonlySet<string> = new Set(['EMFILE', 'ENFILE', 'EAGAIN', 'EBUSY'])

export interface DirectoryObjectStoreOptions extends ObjectCallOptions {
  readonly path: string
  readonly random: Random
}

function codeOf(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) return ''
  return typeof error.code === 'string' ? error.code : ''
}

function fileError(error: unknown): Error {
  if (error instanceof ObjectStoreError) return error
  const message = 'the object directory could not be used'
  if (TRANSIENT_CODES.has(codeOf(error))) return new TransientObjectStoreError(message, { cause: error })
  return new ObjectStoreError(message, { cause: error })
}

class DirectoryObjectStore implements ObjectStore {
  readonly #root: string
  readonly #random: Random
  readonly #options: ObjectCallOptions

  constructor(options: DirectoryObjectStoreOptions) {
    this.#root = resolve(options.path)
    this.#random = options.random
    this.#options = options
  }

  #pathOf(key: string): string {
    const path = join(this.#root, ...requireObjectKey(key).split('/'))
    if (!path.startsWith(this.#root + sep))
      throw new ObjectStoreArgumentError('the object key is not accepted')
    return path
  }

  async #run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await withDeadline(this.#options, operation)
    } catch (error) {
      throw fileError(error)
    }
  }

  put(key: string, bytes: Uint8Array): Promise<void> {
    return this.#run(async () => {
      const path = this.#pathOf(key)
      requireObjectBytes(bytes)
      await mkdir(dirname(path), { recursive: true, mode: DIRECTORY_MODE })
      const temporary = join(dirname(path), `.tmp-${hexEncode(this.#random.bytes(16))}`)
      const handle = await open(temporary, 'wx', FILE_MODE)
      try {
        await handle.writeFile(bytes)
      } finally {
        await handle.close()
      }
      try {
        await rename(temporary, path)
      } catch (error) {
        await unlink(temporary).catch(() => undefined)
        throw error
      }
    })
  }

  get(key: string): Promise<Uint8Array | null> {
    return this.#run(async () => {
      const path = this.#pathOf(key)
      try {
        const info = await stat(path)
        if (info.size > MAX_OBJECT_BYTES) throw new ObjectStoreError('the stored object is too large')
        return new Uint8Array(await readFile(path))
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return null
        throw error
      }
    })
  }

  delete(key: string): Promise<void> {
    return this.#run(async () => {
      try {
        await unlink(this.#pathOf(key))
      } catch (error) {
        if (codeOf(error) !== 'ENOENT') throw error
      }
    })
  }

  close(): Promise<void> {
    return Promise.resolve()
  }
}

export async function openDirectoryObjectStore(options: DirectoryObjectStoreOptions): Promise<ObjectStore> {
  const root = resolve(options.path)
  try {
    await mkdir(root, { recursive: true, mode: DIRECTORY_MODE })
    await chmod(root, DIRECTORY_MODE)
  } catch (error) {
    throw fileError(error)
  }
  return new DirectoryObjectStore(options)
}
