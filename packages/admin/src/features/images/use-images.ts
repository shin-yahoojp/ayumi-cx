import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_PIXELS,
  MAX_IMAGE_SIDE,
  type Image,
  type ImageProblem,
} from '@ayumi-cx/core'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { isApiError, useApiClient, type CursorPager } from '../../api/index.js'
import { interpolate, useFormatters, useMessages, type Formatters } from '../../i18n/index.js'
import { describeError, uiMessages } from '../../ui/index.js'
import { imageKeys, listImages, uploadImage } from './image-api.js'
import { prepareImage } from './image-files.js'
import type { ImageText } from './messages.js'

export interface UploadResult {
  key: string
  tone: 'success' | 'danger' | 'neutral'
  text: string
}

const KIB = 1024
const MIB = KIB * KIB

export function formatBytes(bytes: number, m: ImageText, format: Formatters): string {
  if (bytes < KIB) return interpolate(m.sizeBytes, { value: format.number(bytes) })
  if (bytes < MIB) return interpolate(m.sizeKib, { value: format.number(bytes / KIB, 1) })
  return interpolate(m.sizeMib, { value: format.number(bytes / MIB, 1) })
}

export function problemText(problem: ImageProblem, m: ImageText, format: Formatters): string {
  return interpolate(m[`problem_${problem}`], {
    file: formatBytes(MAX_IMAGE_BYTES, m, format),
    side: format.number(MAX_IMAGE_SIDE),
    pixels: format.number(MAX_IMAGE_PIXELS),
  })
}

const SERVER_PROBLEMS: Readonly<Record<string, ImageProblem>> = {
  payload_too_large: 'too_large',
  unsupported_media_type: 'unsupported_type',
}

function serverProblem(error: unknown): ImageProblem | null {
  if (!isApiError(error)) return null
  const mapped = Object.hasOwn(SERVER_PROBLEMS, error.code) ? SERVER_PROBLEMS[error.code] : undefined
  if (mapped) return mapped
  if (error.code !== 'validation_failed') return null
  const detail = error.details.find((entry) => entry.path === 'data')?.message
  return detail === 'malformed' || detail === 'dimensions' || detail === 'location' ? detail : null
}

function uploadErrorText(error: unknown, m: ImageText, format: Formatters, fallback: string): string {
  const problem = serverProblem(error)
  if (problem) return problemText(problem, m, format)
  if (isApiError(error, 'limit_exceeded')) return m.error_limit_exceeded
  if (isApiError(error, 'image_in_use')) return m.error_upload_in_use
  if (isApiError(error, 'invalid_state') || isApiError(error, 'unavailable')) return m.error_busy
  return fallback
}

export function useImagePage(pager: CursorPager) {
  const client = useApiClient()
  return useQuery({
    queryKey: imageKeys.list(pager.cursor),
    queryFn: ({ signal }) => listImages(client, pager.cursor, signal),
    placeholderData: keepPreviousData,
  })
}

export function useImageUploads(m: ImageText, onStored?: (image: Image) => void) {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const format = useFormatters()
  const ui = useMessages(uiMessages)
  const [busyName, setBusyName] = useState<string | null>(null)
  const [results, setResults] = useState<readonly UploadResult[]>([])

  const uploadOne = useCallback(
    async (file: File, index: number): Promise<UploadResult> => {
      const key = `${String(index)}-${file.name}`
      const prepared = await prepareImage(file)
      if (!prepared.ok) {
        const reason = problemText(prepared.problem, m, format)
        return { key, tone: 'danger', text: interpolate(m.uploadFailed, { name: file.name, reason }) }
      }
      const { name } = prepared.upload
      setBusyName(name)
      try {
        const response = await uploadImage(client, prepared.upload)
        onStored?.(response.image)
        const text = interpolate(response.created ? m.uploaded : m.alreadyUploaded, { name })
        return { key, tone: response.created ? 'success' : 'neutral', text }
      } catch (error) {
        const reason = uploadErrorText(error, m, format, describeError(error, ui))
        return { key, tone: 'danger', text: interpolate(m.uploadFailed, { name, reason }) }
      }
    },
    [client, format, m, onStored, ui],
  )

  const upload = useCallback(
    async (files: readonly File[]) => {
      setResults([])
      const collected: UploadResult[] = []
      for (const [index, file] of files.entries()) {
        collected.push(await uploadOne(file, index))
        setResults([...collected])
      }
      setBusyName(null)
      await queryClient.invalidateQueries({ queryKey: imageKeys.all })
    },
    [queryClient, uploadOne],
  )

  return { upload, busyName, results }
}
