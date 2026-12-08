import { useCallback, useEffect, useState } from 'react'
import { sectionAnchor } from './editor-context.js'
import { DEFINITION_SECTIONS, type DefinitionSection } from './model.js'

const BAND_MARGIN = '-120px 0px -80% 0px'

function anchorOf(section: DefinitionSection): HTMLElement | null {
  return document.getElementById(sectionAnchor(section))
}

function scrollPaneOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node
  }
  return null
}

// scroll-padding-top may also be a percentage or a calc(), which do not read as pixels.
function pixelsOf(value: string): number {
  return value.endsWith('px') ? Number.parseFloat(value) : 0
}

function scrollPaneTo(anchor: HTMLElement) {
  const pane = scrollPaneOf(anchor)
  if (!pane) return
  const margin = Number.parseFloat(getComputedStyle(anchor).scrollMarginTop) || 0
  const padding = pixelsOf(getComputedStyle(pane).scrollPaddingTop)
  const offset = anchor.getBoundingClientRect().top - pane.getBoundingClientRect().top
  pane.scrollTo({ top: offset + pane.scrollTop - margin - padding })
}

export function useCurrentSection(): {
  current: DefinitionSection
  jumpTo: (section: DefinitionSection) => void
} {
  const [current, setCurrent] = useState<DefinitionSection>('basics')

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined
    const inBand = new Set<DefinitionSection>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const section = DEFINITION_SECTIONS.find(
            (candidate) => sectionAnchor(candidate) === entry.target.id,
          )
          if (!section) continue
          if (entry.isIntersecting) inBand.add(section)
          else inBand.delete(section)
        }
        const last = DEFINITION_SECTIONS.findLast((section) => inBand.has(section))
        if (last) setCurrent(last)
      },
      { rootMargin: BAND_MARGIN },
    )
    for (const section of DEFINITION_SECTIONS) {
      const element = anchorOf(section)
      if (element) observer.observe(element)
    }
    return () => {
      observer.disconnect()
    }
  }, [])

  const jumpTo = useCallback((section: DefinitionSection) => {
    setCurrent(section)
    const anchor = anchorOf(section)
    if (anchor) scrollPaneTo(anchor)
  }, [])

  return { current, jumpTo }
}
