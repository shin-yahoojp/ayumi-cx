import { screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { expect } from 'vitest'

const CONTROL_SELECTOR = 'input:not([type="hidden"]), select, textarea'

export function accessibleName(element: Element): string {
  const labelledBy = element.getAttribute('aria-labelledby')
  if (labelledBy) {
    return labelledBy
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim()
  }
  const label = element.getAttribute('aria-label')
  if (label) return label.trim()
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement
  ) {
    const text = Array.from(element.labels ?? [])
      .map((entry) => entry.textContent)
      .join(' ')
      .trim()
    if (text) return text
  }
  return element.textContent.trim()
}

export function expectAllControlsLabelled(container: ParentNode = document.body): void {
  const unlabelled = Array.from(container.querySelectorAll(CONTROL_SELECTOR)).filter(
    (element) => accessibleName(element).length === 0,
  )
  expect(unlabelled.map((element) => element.outerHTML.slice(0, 120))).toEqual([])
}

export function expectLabelledControl(role: string, name: string | RegExp): HTMLElement {
  const element = screen.getByRole(role, { name })
  expect(accessibleName(element).length).toBeGreaterThan(0)
  return element
}

export async function tabSequence(user: UserEvent, steps: number): Promise<string[]> {
  const names: string[] = []
  for (let step = 0; step < steps; step += 1) {
    await user.tab()
    const active = document.activeElement
    names.push(active ? accessibleName(active) : '')
  }
  return names
}

export async function expectReachableByTab(
  user: UserEvent,
  target: HTMLElement,
  maxSteps = 60,
): Promise<void> {
  for (let step = 0; step < maxSteps; step += 1) {
    await user.tab()
    if (document.activeElement === target) return
  }
  throw new Error(`The element was not reached within ${maxSteps} presses of Tab`)
}
