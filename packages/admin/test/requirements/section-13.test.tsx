import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { stubReferences } from '../campaigns/fixtures.js'
import { json, renderWithApp } from '../support/index.js'

const TEST_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

type Trace = readonly [area: string, requirement: string, file: string, title: string]

// SPEC §13, row by row: each requirement and the test that shows it.
const TRACE: readonly Trace[] = [
  [
    'Shell',
    'environment badge on every screen including sign-in',
    'app/shell.test.tsx',
    'is shown for a full session too',
  ],
  [
    'Shell',
    'written as text and colored by kind',
    'app/shell.test.tsx',
    'writes the name and the kind ${kind} as text and colors it by kind, also on sign-in',
  ],
  [
    'Shell',
    'Navigation shows only areas the operator may open',
    'app/shell.test.tsx',
    'shows exactly the areas the ${role} may open',
  ],
  [
    'Shell',
    'notices while two-person approval is solo',
    'app/shell.test.tsx',
    'warns while two-person approval is solo',
  ],
  [
    'Shell',
    'notices while two-person approval is off',
    'app/shell.test.tsx',
    'warns while two-person approval is off',
  ],
  [
    'Shell',
    'while identity verification is unverified',
    'app/shell.test.tsx',
    'warns while identity verification is unverified',
  ],
  [
    'Shell',
    'while the second factor is optional',
    'app/shell.test.tsx',
    'warns while the second factor is optional, even on sign-in',
  ],
  [
    'Shell',
    'Idle sessions sign out with a notice',
    'app/shell.test.tsx',
    'signs out an idle session with a notice, using a background request',
  ],
  [
    'Shell',
    'Requests made by timers carry X-Ayumi-Background: 1',
    'insights/event-feed.test.tsx',
    'watches and polls only while the screen is open, marking timer requests as background',
  ],
  [
    'Sign-in',
    'E-mail and password',
    'operations/sign-in-flow.test.tsx',
    'signs in with e-mail and password and shows the console',
  ],
  [
    'Sign-in',
    'second-factor step',
    'operations/sign-in-flow.test.tsx',
    'verifies the authenticator code and continues into the console',
  ],
  [
    'Sign-in',
    'forced enrollment with a QR code drawn by the console’s own encoder and the secret for manual entry, then a one-time display of recovery codes',
    'operations/sign-in-flow.test.tsx',
    'enrolls with the QR code and the manual key, then shows the recovery codes once',
  ],
  [
    'Sign-in',
    'QR code drawn by the console’s own encoder',
    'operations/qr.test.tsx',
    'reproduces the reference matrix for "$input"',
  ],
  [
    'Sign-in',
    'redemption of an invitation or reset link',
    'operations/sign-in-flow.test.tsx',
    'redeems an invitation, removes the token from the address and continues into enrollment',
  ],
  [
    'Sign-in',
    'the first sign-in shows who issued the credentials',
    'operations/sign-in-flow.test.tsx',
    'shows who issued the credentials before the first full sign-in, once per issuance on this device',
  ],
  [
    'Sign-in',
    'operable with the keyboard alone',
    'console/accessibility.test.tsx',
    'signs in with the keyboard alone',
  ],
  ['Dashboard', 'Date range', 'insights/dashboard.test.tsx', 'changes the period with a preset'],
  [
    'Dashboard',
    'events, active and new profiles and sessions per day as charts; top custom events; summary of live campaigns',
    'insights/dashboard.test.tsx',
    'is the first screen and shows totals, charts and live campaigns',
  ],
  [
    'Dashboard',
    'getting-started checklist shown until the first campaign is published',
    'insights/dashboard.test.tsx',
    'shows the getting-started checklist until the first publication',
  ],
  [
    'Dashboard',
    'checklist hidden after the first publication',
    'insights/dashboard.test.tsx',
    'hides the checklist after the first publication',
  ],
  [
    'Campaigns',
    'List with status filter and search',
    'campaigns/campaign-list.test.tsx',
    'filters by status and searches by name, resetting the pagination',
  ],
  [
    'Campaigns',
    'basics (name, description, priority, coexistence)',
    'requirements/section-13.test.tsx',
    'shows the basics and the per-variant layout options and accessible label',
  ],
  [
    'Campaigns',
    'audience (platforms, audience type, device types, segments, page / screen rules)',
    'campaigns/editor-sections.test.tsx',
    'selects platforms, device types, segments and page rules',
  ],
  [
    'Campaigns',
    'inline rule builder',
    'campaigns/editor-sections.test.tsx',
    'adds an inline rule with the rule builder',
  ],
  [
    'Campaigns',
    'trigger and frequency',
    'campaigns/editor-sections.test.tsx',
    'validates dwell seconds and frequency limits, and sends empty limits as absent',
  ],
  [
    'Campaigns',
    'schedule',
    'campaigns/editor-sections.test.tsx',
    'converts start and end from the reporting time zone and checks their order',
  ],
  [
    'Campaigns',
    'allocation controls that always show the resulting holdout share',
    'campaigns/campaign-editor.test.tsx',
    'shows the holdout share as allocations change and never exceeds 100 %',
  ],
  [
    'Campaigns',
    'per-variant HTML and CSS editors',
    'campaigns/code-editor.test.tsx',
    'mounts CodeMirror with an accessible name and reports edits',
  ],
  [
    'Campaigns',
    'starter templates',
    'campaigns/campaign-editor.test.tsx',
    'applies a template from the gallery after confirming the replacement',
  ],
  ['Campaigns', 'goal', 'campaigns/editor-sections.test.tsx', 'requires a name for a custom goal event'],
  [
    'Campaigns',
    'Actions follow §7.9 and are disabled with an explanation when not available',
    'campaigns/lifecycle-bar.test.tsx',
    'disables approval of one’s own submission with an explanation, and shows the server refusal',
  ],
  [
    'Campaigns',
    'Actions follow §7.9',
    'campaigns/model.test.ts',
    'paused: publishing again needs approval only when the definition changed',
  ],
  [
    'Campaigns',
    'Sanitization results and warnings are shown inline',
    'campaigns/campaign-editor.test.tsx',
    'validates before sending and creates a draft, then shows the removal report',
  ],
  [
    'Campaigns',
    'warnings are shown inline',
    'campaigns/campaign-editor.test.tsx',
    'shows campaign warnings and the last rejection',
  ],
  [
    'Campaigns',
    'A campaign in review is read-only and marks every section that differs from the live snapshot',
    'campaigns/campaign-editor.test.tsx',
    'is read-only in review and marks the sections that differ from the live snapshot',
  ],
  [
    'Campaigns',
    'pair a preview device by entering its code',
    'campaigns/dialogs.test.tsx',
    'binds a code to the chosen variant',
  ],
  [
    'Campaigns',
    'explain why a given visitor does or does not get the campaign',
    'campaigns/dialogs.test.tsx',
    'sends the identifier only in the body and shows the reason',
  ],
  [
    'Campaigns',
    'import shows the dry-run result before anything is created',
    'campaigns/dialogs.test.tsx',
    'shows the dry-run result before creating anything, then imports',
  ],
  [
    'Campaigns',
    'export bundles',
    'campaigns/dialogs.test.tsx',
    'downloads the selected campaigns, splitting the selection when the server reports a size limit',
  ],
  [
    'Campaigns',
    'editor operable with the keyboard alone',
    'console/accessibility.test.tsx',
    'fills in and saves a new campaign with the keyboard alone',
  ],
  [
    'Live preview',
    'renderPreviewDocument in an <iframe sandbox> without script execution',
    'campaigns/campaign-editor.test.tsx',
    'renders in a sandbox without scripts or same-origin and keeps hostile content out of the console',
  ],
  [
    'Live preview',
    'at desktop and mobile widths, with sample values for template variables',
    'campaigns/campaign-editor.test.tsx',
    'offers sample values for template variables and a mobile width reachable by keyboard',
  ],
  [
    'Campaign report',
    'per-arm table with the metrics of §11.2, marked as approximate',
    'insights/campaign-report.test.tsx',
    'shows the per-arm table with the numbers of Core, marked as approximate',
  ],
  [
    'Campaign report',
    'Revision selector',
    'insights/campaign-report.test.tsx',
    'switches revision through the selector',
  ],
  [
    'Campaign report',
    'daily chart',
    'insights/campaign-report.test.tsx',
    'draws the daily chart for the chosen counter with a table alternative',
  ],
  [
    'Campaign report',
    'CSV download',
    'insights/campaign-report.test.tsx',
    'downloads the CSV through the API',
  ],
  [
    'Images',
    'usage, thumbnails from the image URL and unfinished images',
    'images/images.test.tsx',
    'shows the usage, a thumbnail from the image URL and the details of each image',
  ],
  [
    'Images',
    'checks before sending and explains refusals in plain words',
    'images/images.test.tsx',
    'checks every file before sending, sends the good ones one by one and reports each result',
  ],
  [
    'Images',
    'upload off at a total of 0',
    'images/images.test.tsx',
    'says that upload is turned off when the total is 0',
  ],
  [
    'Images',
    'deletion confirms how long copies can outlive it',
    'images/images.test.tsx',
    'deletes after a confirmation that says how long copies can remain',
  ],
  [
    'Images',
    'image_in_use lists the campaigns and forced deletion needs campaign:archive',
    'images/images.test.tsx',
    'deletes an image in use with force=true for an operator who also holds campaign:archive',
  ],
  [
    'Images',
    'the editor inserts the chosen image at the cursor',
    'images/images.test.tsx',
    'opens the list only when asked and puts the chosen image at the cursor of the HTML',
  ],
  [
    'Segments',
    'List',
    'insights/segments.test.tsx',
    'lists segments with links and offers creation to editors',
  ],
  [
    'Segments',
    'rule builder covering every condition kind of §6',
    'ui/rule-builder.test.tsx',
    'builds every condition kind from the keyboard-accessible controls',
  ],
  [
    'Segments',
    'suggestions from the event-name registry',
    'insights/segments.test.tsx',
    'creates a segment, validating first and suggesting registered event names',
  ],
  [
    'Segments',
    'where the segment is used and which live campaigns still run with an earlier rule',
    'insights/segments.test.tsx',
    'shows where the segment is used and which live campaigns run an earlier rule',
  ],
  [
    'Segments',
    'No audience-size estimate: nothing scans profiles',
    'requirements/section-13.test.tsx',
    'offers no audience-size estimate and reads no profile data while editing',
  ],
  [
    'Events',
    'Live feed with type and name filters',
    'insights/event-feed.test.tsx',
    'filters by type and name and refuses an invalid name',
  ],
  [
    'Events',
    'labelled as a sample that is collected only while the screen is open',
    'insights/event-feed.test.tsx',
    'labels the view as a sample and shows events without visitor identifiers',
  ],
  [
    'Profiles',
    'Lookup by visitor id',
    'insights/profiles.test.tsx',
    'looks a visitor up without putting the id into the URL or the router state',
  ],
  ['Profiles', 'Lookup by user id', 'insights/profiles.test.tsx', 'looks a user up by user id'],
  [
    'Profiles',
    'properties (pseudonymized values are shown as such), counters, devices, segment memberships, campaign states',
    'insights/profiles.test.tsx',
    'shows identified profiles with their devices',
  ],
  [
    'Profiles',
    'history',
    'insights/profiles.test.tsx',
    'pages through the history and explains an expired lookup',
  ],
  ['Profiles', 'export', 'insights/profiles.test.tsx', 'exports every page as one download'],
  [
    'Profiles',
    'erase, with a confirmation that names the consequences and requires typing a word',
    'insights/profiles.test.tsx',
    'erases after a typed confirmation and resumes after a failed page',
  ],
  [
    'Team',
    'Operators with status and role; who issued each operator’s credentials',
    'operations/team.test.tsx',
    'lists operators with status, role and who issued their credentials',
  ],
  [
    'Team',
    'invitations (the link is shown once)',
    'operations/team.test.tsx',
    'lets an owner invite with any role and shows the link once',
  ],
  ['Team', 'role change', 'operations/team.test.tsx', 'changes a role after naming the consequence'],
  [
    'Team',
    'disable',
    'operations/team.test.tsx',
    'disables an operator and shows a refusal from the server inside the confirmation',
  ],
  [
    'Team',
    'credential reset',
    'operations/team.test.tsx',
    'resets credentials only after typing the confirmation word and shows the link once',
  ],
  [
    'API keys',
    'Create (secret shown once, expiry required)',
    'operations/api-keys.test.tsx',
    'requires a name, a scope and an expiry, then shows the secret once',
  ],
  [
    'API keys',
    'list, revoke',
    'operations/api-keys.test.tsx',
    'lists keys with their state and revokes an active key after confirmation',
  ],
  [
    'Audit log',
    'Filterable list',
    'operations/audit-log.test.tsx',
    'applies valid filters and refuses invalid ones without a request',
  ],
  [
    'Audit log',
    'chain-verification action',
    'operations/audit-log.test.tsx',
    'reports an intact chain and continues from the next sequence number',
  ],
  [
    'Audit log',
    'a broken chain is an alarm',
    'operations/audit-log.test.tsx',
    'raises an alarm for a broken chain',
  ],
  [
    'Settings',
    'Read-only effective configuration',
    'operations/settings.test.tsx',
    'shows the effective configuration read-only',
  ],
  [
    'Settings',
    'per-platform client keys and copy-ready installation snippets from installationSnippet',
    'operations/settings.test.tsx',
    'shows the installation snippets exactly as Core returns them',
  ],
  [
    'Settings',
    'installation status (§11.5)',
    'operations/settings.test.tsx',
    'shows the installation status per platform',
  ],
  [
    'Settings',
    'event-name registry',
    'operations/settings.test.tsx',
    'lists the event-name registry and removes a name, explaining a refusal',
  ],
  [
    'Settings',
    'computes its SHA-384 in the browser',
    'operations/settings.test.tsx',
    'confirms an intact web client file',
  ],
  [
    'Settings',
    'raises an alarm when it differs',
    'operations/settings.test.tsx',
    'raises a prominent alarm when the served file differs from the manifest',
  ],
  [
    'Account',
    'Change password',
    'operations/account.test.tsx',
    'changes the password with feedback from the password rules',
  ],
  [
    'Account',
    'manage the second factor',
    'operations/account.test.tsx',
    'replaces the authenticator app through enroll and confirm',
  ],
  [
    'Account',
    'and recovery codes',
    'operations/account.test.tsx',
    'creates new recovery codes after a confirmation and does not keep them after leaving',
  ],
  [
    'Account',
    'list and revoke own sessions',
    'operations/account.test.tsx',
    'shows the operator and the own sessions; only other sessions can be signed out',
  ],
  [
    'Console',
    'English and Japanese, chosen from the browser language with a manual switch that is remembered',
    'app/shell.test.tsx',
    'switches the language, remembers it on the device and updates the document language',
  ],
  [
    'Console',
    'MUST NOT load any resource from another origin',
    'build/build-output.test.ts',
    'loads nothing from another origin in the scripts',
  ],
  [
    'Console',
    'MUST NOT contain pricing or commercial-support information',
    'requirements/section-13.test.tsx',
    'contains no pricing or commercial-support text in any catalogue',
  ],
  [
    'Console',
    'MUST be operable with the keyboard alone',
    'console/accessibility.test.tsx',
    'opens a confirmation dialog with the keyboard, keeps focus inside and returns it on Escape',
  ],
  [
    'Console',
    'served under /admin/ with hash-based routing',
    'build/build-output.test.ts',
    'resolves every chunk that a script imports or preloads under /admin/assets/',
  ],
]

describe('SPEC §13 requirement trace', () => {
  it.each(TRACE)('§13 %s: "%s" is shown by %s', async (_area, _requirement, file, title) => {
    const text = await readFile(join(TEST_ROOT, file), 'utf8')
    expect(text.includes(`'${title}'`) || text.includes(`\`${title}\``), `${file}: ${title}`).toBe(true)
  })
})

describe('§13 Campaigns', () => {
  it('shows the basics and the per-variant layout options and accessible label', async () => {
    const { api, user } = renderWithApp('/campaigns/new', { role: 'editor' })
    stubReferences(api)
    await user.click(await screen.findByRole('button', { name: 'Start from blank' }, { timeout: 5000 }))
    await screen.findByRole('heading', { level: 1, name: /New campaign/ }, { timeout: 5000 })
    expect(screen.getByRole('textbox', { name: /^Name/ })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Description/ })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Priority/ })).toBeInTheDocument()
    const coexistence = screen.getByRole('group', { name: /Other messages/ })
    expect(coexistence).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Exclusive/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Parallel/ })).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'Layout' }))
    expect(screen.getAllByLabelText(/^Position/).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('textbox', { name: /^Accessible name/ }).length).toBeGreaterThan(0)
  })
})

describe('§13 Segments', () => {
  it('offers no audience-size estimate and reads no profile data while editing', async () => {
    const { api } = renderWithApp('/segments/new')
    api.on('GET', '/event-names', json({ items: [] }))
    api.on('GET', '/settings', () =>
      json({ error: { code: 'not_found', message: 'x', requestId: 'r' } }, 404),
    )
    await screen.findByRole('heading', { level: 1 }, { timeout: 5000 })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(document.body.textContent).not.toMatch(/estimat|audience size|見込み|推定/i)
    const paths = api.requests.map((request) => request.path)
    expect(paths.filter((path) => /^\/(profiles|analytics|feed)/.test(path))).toEqual([])
  })
})

const catalogues = import.meta.glob<Record<string, unknown>>('../../src/**/messages.ts', { eager: true })
const COMMERCE =
  /pric|\bplans?\b|subscri|billing|invoice|purchase|paid support|support contract|contact sales|\bsales\b|[$€£¥]|円|料金|価格|課金|有料|購入|請求|営業/i

function texts(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') found.push(value)
  else if (value !== null && typeof value === 'object')
    for (const entry of Object.values(value)) texts(entry, found)
  return found
}

describe('§13 Console', () => {
  it('contains no pricing or commercial-support text in any catalogue', () => {
    const all = Object.values(catalogues).flatMap((module) => texts(module))
    expect(all.length).toBeGreaterThan(500)
    expect(all.filter((text) => COMMERCE.test(text))).toEqual([])
  })
})
