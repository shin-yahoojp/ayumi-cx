import { screen, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { assignableRoles } from '../../src/features/operations/team.js'
import {
  OTHER_OPERATOR_ID,
  TEST_OPERATOR_ID,
  apiError,
  json,
  noContent,
  renderWithApp,
} from '../support/index.js'
import {
  FIFTH_OPERATOR_ID,
  FOURTH_OPERATOR_ID,
  THIRD_OPERATOR_ID,
  VALID_TOKEN,
  expectCachesFree,
  inFuture,
  operator,
  team,
} from './fixtures.js'

function rowOf(name: string): HTMLElement {
  const cell = screen.getByRole('rowheader', { name: new RegExp(name) })
  const row = cell.closest('tr')
  if (!row) throw new Error(`no row for ${name}`)
  return row
}

async function chooseAction(user: UserEvent, name: string, action: string): Promise<void> {
  await user.click(screen.getByRole('button', { name: `Actions: ${name}` }))
  await user.click(await screen.findByRole('menuitem', { name: action }))
}

describe('Team', () => {
  it('lists operators with status, role and who issued their credentials', async () => {
    const { api } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    await screen.findByRole('table', { name: 'Operators' })
    const aiko = rowOf('Aiko Editor')
    expect(within(aiko).getByText('Editor')).toBeInTheDocument()
    expect(within(aiko).getByText('Set up')).toBeInTheDocument()
    expect(within(aiko).getByText(/^Mika Operator, /)).toBeInTheDocument()
    expect(within(rowOf('Mika Operator')).getByText('Created at deployment')).toBeInTheDocument()
    expect(within(rowOf('Yuki Disabled')).getByText('Disabled')).toBeInTheDocument()
    expect(screen.queryByRole('rowheader', { name: /Sora Invited/ })).not.toBeInTheDocument()
  })

  it('turns each operator into a labelled card below 768 pixels with the actions in its corner', async () => {
    const { api } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    await screen.findByRole('table', { name: 'Operators' })
    const labels = within(rowOf('Aiko Editor'))
      .getAllByRole('cell')
      .map((cell) => cell.getAttribute('data-label'))
    expect(labels).toEqual(['Role', 'Second factor', 'Credentials issued by', 'Last sign-in', null])
    const actions = screen.getByRole('button', { name: 'Actions: Aiko Editor' }).closest('td')
    expect(actions?.className).toContain('max-md:row-start-1')
  })

  it('lists pending invitations apart from the table, with the inviter', async () => {
    const { api } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    const invited = await screen.findByRole('region', { name: 'Invited (1)' })
    expect(within(invited).getByText('Sora Invited')).toBeInTheDocument()
    expect(within(invited).getByText(/Invited by Mika Operator/)).toBeInTheDocument()
    expect(
      within(invited).getByRole('button', { name: 'Withdraw invitation: Sora Invited' }),
    ).toBeInTheDocument()
  })

  it('shows a missing second factor with an icon and a word, and no filled red button in any row', async () => {
    const { api } = renderWithApp('/team')
    api.on(
      'GET',
      '/operators',
      json({
        items: [
          ...team(),
          operator({ id: 'opr_01j9k2m3n4p5q6r7s8t9v0w1x7', displayName: 'Nao Bare', mfaEnrolled: false }),
        ],
      }),
    )
    await screen.findByRole('table', { name: 'Operators' })
    expect(within(rowOf('Nao Bare')).getByText('Not set up')).toBeInTheDocument()
    expect(
      within(rowOf('Aiko Editor')).queryByRole('button', { name: /Reset|Disable/ }),
    ).not.toBeInTheDocument()
    expect(within(rowOf('Aiko Editor')).getAllByRole('button')).toHaveLength(1)
  })

  it('shows the loading, empty and error states', async () => {
    const { api, user } = renderWithApp('/team')
    api.once('GET', '/operators', apiError(500, 'internal_error'))
    api.on('GET', '/operators', json({ items: [] }))
    expect(await screen.findByText('The server could not complete the request.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No operators')).toBeInTheDocument()
  })

  it('lets an owner invite with any role and shows the link once', async () => {
    const { api, user, runtime } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    api.on('POST', '/operators/invitations', () =>
      json({
        operator: operator({
          id: 'opr_01j9k2m3n4p5q6r7s8t9v0w1x9',
          email: 'new@example.com',
          status: 'invited',
        }),
        token: VALID_TOKEN,
        expiresAt: inFuture(72 * 3_600_000),
      }),
    )
    await screen.findByRole('table', { name: 'Operators' })
    await user.click(screen.getByRole('button', { name: 'Invite operator' }))
    const dialog = await screen.findByRole('dialog', { name: 'Invite an operator' })
    const roleSelect = within(dialog).getByLabelText(/^Role/)
    expect(
      within(roleSelect)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Viewer', 'Analyst', 'Editor', 'Publisher', 'Administrator', 'Owner'])
    await user.type(within(dialog).getByLabelText(/E-mail address/), 'New@Example.com')
    await user.selectOptions(roleSelect, 'publisher')
    await user.click(within(dialog).getByRole('button', { name: 'Create invitation' }))
    const linkDialog = await screen.findByRole('dialog', { name: 'Invitation link' })
    expect(within(linkDialog).getByText(/shown only once/)).toBeInTheDocument()
    const link = within(linkDialog).getByLabelText('Link')
    expect(link).toHaveValue(`http://localhost:3000/#/redeem?token=${VALID_TOKEN}`)
    expect(api.requestsTo('POST', '/operators/invitations')[0]?.body).toEqual({
      email: 'new@example.com',
      role: 'publisher',
    })
    await user.click(within(linkDialog).getByRole('button', { name: 'Done' }))
    expect(document.body.textContent).not.toContain(VALID_TOKEN)
    expect(screen.queryByDisplayValue(new RegExp(VALID_TOKEN))).not.toBeInTheDocument()
    expectCachesFree(runtime.queryClient, [VALID_TOKEN])
  })

  it('limits an administrator to the roles of the content and analysis lines', async () => {
    const { api, user } = renderWithApp('/team', { role: 'admin' })
    api.on('GET', '/operators', json({ items: team() }))
    await screen.findByRole('table', { name: 'Operators' })
    expect(within(rowOf('Ren Publisher')).queryByRole('button', { name: /^Actions/ })).not.toBeInTheDocument()
    await user.click(within(rowOf('Aiko Editor')).getByRole('button', { name: 'Actions: Aiko Editor' }))
    expect(await screen.findByRole('menuitem', { name: 'Reset credentials' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Invite operator' }))
    const dialog = await screen.findByRole('dialog', { name: 'Invite an operator' })
    expect(
      within(within(dialog).getByLabelText(/^Role/))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Viewer', 'Analyst', 'Editor'])
  })

  it('computes the assignable roles with Core rules, never the own account', () => {
    const operators = team()
    const self = operators[0]
    if (!self) throw new Error('missing fixture')
    expect(assignableRoles({ id: TEST_OPERATOR_ID, role: 'owner' }, self, operators)).toEqual([])
    const editor = operators[1]
    if (!editor) throw new Error('missing fixture')
    expect(assignableRoles({ id: TEST_OPERATOR_ID, role: 'admin' }, editor, operators)).toEqual([
      'viewer',
      'analyst',
    ])
  })

  it('shows the team read-only to an operator without operator:manage', async () => {
    const { api } = renderWithApp('/team', { permissions: ['operator:read'] })
    api.on('GET', '/operators', json({ items: team() }))
    await screen.findByRole('table', { name: 'Operators' })
    expect(screen.getByText('You can see the team but not change it.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Invite operator' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument()
  })

  it('hides the team from roles without operator:read', async () => {
    renderWithApp('/team', { role: 'publisher' })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Team' })).not.toBeInTheDocument()
  })

  it('changes a role after naming the consequence', async () => {
    const { api, user } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    api.on('PATCH', '/operators/:id', json({ operator: operator({ role: 'publisher', version: 4 }) }))
    await screen.findByRole('table', { name: 'Operators' })
    await chooseAction(user, 'Aiko Editor', 'Change role')
    const dialog = await screen.findByRole('dialog', { name: 'Change the role of Aiko Editor' })
    expect(within(dialog).getByText(/signs out every session/)).toBeInTheDocument()
    await user.selectOptions(within(dialog).getByLabelText(/New role/), 'publisher')
    await user.click(within(dialog).getByRole('button', { name: 'Change role' }))
    expect(await screen.findByText('The team was updated.')).toBeInTheDocument()
    const request = api.requestsTo('PATCH', '/operators/:id')[0]
    expect(request?.path).toBe(`/operators/${OTHER_OPERATOR_ID}`)
    expect(request?.body).toEqual({ role: 'publisher', version: 3 })
  })

  it('disables an operator and shows a refusal from the server inside the confirmation', async () => {
    const { api, user } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    api.once(
      'PATCH',
      '/operators/:id',
      apiError(409, 'last_owner', { message: 'The last active owner cannot be disabled.' }),
    )
    api.on('PATCH', '/operators/:id', json({ operator: operator({ status: 'disabled', version: 4 }) }))
    await screen.findByRole('table', { name: 'Operators' })
    await chooseAction(user, 'Aiko Editor', 'Disable')
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/can no longer sign in/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }))
    expect(await within(dialog).findByText(/The last active owner cannot be disabled\./)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }))
    expect(await screen.findByText('The team was updated.')).toBeInTheDocument()
    expect(api.requestsTo('PATCH', '/operators/:id')[1]?.body).toEqual({ status: 'disabled', version: 3 })
  })

  it('enables a disabled operator', async () => {
    const { api, user } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    api.on(
      'PATCH',
      '/operators/:id',
      json({ operator: operator({ id: FIFTH_OPERATOR_ID, role: 'analyst' }) }),
    )
    await screen.findByRole('table', { name: 'Operators' })
    await chooseAction(user, 'Yuki Disabled', 'Enable')
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Enable' }))
    expect(await screen.findByText('The team was updated.')).toBeInTheDocument()
    expect(api.requestsTo('PATCH', '/operators/:id')[0]?.path).toBe(`/operators/${FIFTH_OPERATOR_ID}`)
  })

  it('resets credentials only after typing the confirmation word and shows the link once', async () => {
    const { api, user, runtime } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    api.on(
      'POST',
      '/operators/:id/reset-credentials',
      json({ token: VALID_TOKEN, expiresAt: inFuture(3_600_000) }),
    )
    await screen.findByRole('table', { name: 'Operators' })
    await chooseAction(user, 'Ren Publisher', 'Reset credentials')
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/sees at the next sign-in that you issued it/)).toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', { name: 'Reset credentials' })
    expect(confirm).toBeDisabled()
    await user.type(within(dialog).getByLabelText(/Type RESET to confirm/), 'RESET')
    await user.click(confirm)
    const linkDialog = await screen.findByRole('dialog', { name: 'Credential reset link' })
    expect(within(linkDialog).getByLabelText('Link')).toHaveValue(
      `http://localhost:3000/#/redeem?token=${VALID_TOKEN}`,
    )
    expect(api.requestsTo('POST', '/operators/:id/reset-credentials')[0]?.path).toBe(
      `/operators/${THIRD_OPERATOR_ID}/reset-credentials`,
    )
    await user.click(within(linkDialog).getByRole('button', { name: 'Done' }))
    expectCachesFree(runtime.queryClient, [VALID_TOKEN])
  })

  it('withdraws an invitation', async () => {
    const { api, user } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    api.on('DELETE', '/operators/:id/invitation', noContent())
    await screen.findByRole('table', { name: 'Operators' })
    await user.click(screen.getByRole('button', { name: 'Withdraw invitation: Sora Invited' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Withdraw invitation' }),
    )
    expect(await screen.findByText('The team was updated.')).toBeInTheDocument()
    expect(api.requestsTo('DELETE', '/operators/:id/invitation')[0]?.path).toBe(
      `/operators/${FOURTH_OPERATOR_ID}/invitation`,
    )
  })

  it('operates the invitation dialog with the keyboard', async () => {
    const { api, user } = renderWithApp('/team')
    api.on('GET', '/operators', json({ items: team() }))
    await screen.findByRole('table', { name: 'Operators' })
    const invite = screen.getByRole('button', { name: 'Invite operator' })
    invite.focus()
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Invite an operator' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Invite an operator' })).not.toBeInTheDocument()
    expect(document.activeElement).toBe(invite)
  })
})
