import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

afterEach(() => {
  vi.restoreAllMocks()
  if (typeof window === 'undefined') return
  cleanup()
  window.localStorage.clear()
  window.location.hash = ''
  document.documentElement.lang = ''
})
