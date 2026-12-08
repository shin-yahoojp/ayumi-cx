import { useSyncExternalStore } from 'react'
import { useViewport } from '../../app/header.js'

const FINE_POINTER_QUERY = '(pointer: fine)'

function subscribe(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => undefined
  const list = window.matchMedia(FINE_POINTER_QUERY)
  list.addEventListener('change', onChange)
  return () => {
    list.removeEventListener('change', onChange)
  }
}

function snapshot(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia(FINE_POINTER_QUERY).matches
}

export function useSidePanelAvailable(): boolean {
  const viewport = useViewport()
  const finePointer = useSyncExternalStore(subscribe, snapshot, () => true)
  return viewport === 'wide' && finePointer
}
