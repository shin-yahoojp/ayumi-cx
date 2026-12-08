import type { BrowserContext, Page } from '@playwright/test'

export interface Watch {
  readonly foreignRequests: string[]
  readonly dialogs: string[]
  readonly pageErrors: string[]
  readonly consoleErrors: string[]
}

interface ViolationWindow {
  ayumiE2eViolations?: string[]
}

export async function watchContext(
  context: BrowserContext,
  allowedOrigins: readonly string[],
): Promise<Watch> {
  const watch: Watch = { foreignRequests: [], dialogs: [], pageErrors: [], consoleErrors: [] }
  await context.route(
    (url) => !allowedOrigins.includes(url.origin) && url.protocol !== 'data:' && url.protocol !== 'about:',
    async (route) => {
      watch.foreignRequests.push(route.request().url())
      await route.abort('blockedbyclient')
    },
  )
  await context.addInitScript(() => {
    const target = window as ViolationWindow
    target.ayumiE2eViolations = []
    document.addEventListener('securitypolicyviolation', (event) => {
      target.ayumiE2eViolations?.push(
        `${event.violatedDirective} ${event.blockedURI} at ${event.sourceFile}:${String(event.lineNumber)}:${String(event.columnNumber)}`,
      )
    })
  })
  context.on('page', (page) => {
    observePage(page, watch)
  })
  return watch
}

function observePage(page: Page, watch: Watch): void {
  page.on('dialog', (dialog) => {
    watch.dialogs.push(dialog.message())
    void dialog.dismiss()
  })
  page.on('pageerror', (error) => {
    watch.pageErrors.push(error.message)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') watch.consoleErrors.push(message.text())
  })
}

export async function violationsOf(page: Page): Promise<string[]> {
  const found: string[] = []
  for (const frame of page.frames()) {
    const list = await frame
      .evaluate(() => (window as ViolationWindow).ayumiE2eViolations ?? [])
      .catch(() => [] as string[])
    found.push(...list)
  }
  return found
}
