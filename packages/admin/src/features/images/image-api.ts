import {
  imageListSchema,
  imageUploadResponseSchema,
  imageUploadSchema,
  type Image,
  type ImageList,
  type ImageUpload,
  type ImageUploadResponse,
} from '@ayumi-cx/core'
import { apiPath, pageQuery, type ApiClient } from '../../api/index.js'

export const imageKeys = {
  all: ['images'] as const,
  list: (cursor: string | null) => ['images', 'list', cursor ?? ''] as const,
}

export function listImages(
  client: ApiClient,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<ImageList> {
  return client.get('/images', imageListSchema, { query: pageQuery(cursor), ...(signal ? { signal } : {}) })
}

export function uploadImage(client: ApiClient, upload: ImageUpload): Promise<ImageUploadResponse> {
  return client.post('/images', upload, imageUploadResponseSchema, { bodySchema: imageUploadSchema })
}

export function deleteImage(client: ApiClient, image: Image, force: boolean): Promise<void> {
  return client.requestNoContent(
    'DELETE',
    apiPath`/images/${image.id}`,
    force ? { query: { force: 'true' } } : {},
  )
}
