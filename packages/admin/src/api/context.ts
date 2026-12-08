import { createContext, useContext } from 'react'
import type { ApiClient } from './client.js'

export const ApiClientContext = createContext<ApiClient | null>(null)

export function useApiClient(): ApiClient {
  const client = useContext(ApiClientContext)
  if (!client) throw new Error('useApiClient must be used inside the application providers')
  return client
}
