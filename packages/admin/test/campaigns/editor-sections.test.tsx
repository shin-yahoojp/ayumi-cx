import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { json, renderWithApp } from '../support/index.js'
import { sectionAnchor } from '../../src/features/campaigns/editor-context.js'
import { useCurrentSection } from '../../src/features/campaigns/use-current-section.js'
import { SEGMENT_ID, makeCampaign, stubReferences, watchSectionScrolls, writeResponse } from './fixtures.js'

type Options = Parameters<typeof renderWithApp>[1]
const MISSING_SEGMENT = 'seg_01j9k2m3n4p5q6r7s8t9v0w1c9'

async function openEditor(campaign = makeCampaign(), options: Options = {}) {
  const rendered = renderWithApp(`/campaigns/${campaign.id}`, options)
  stubReferences(rendered.api)
  rendered.api.on('GET', '/campaigns/:id', json({ campaign }))
  rendered.api.on('PUT', '/campaigns/:id', json(writeResponse(makeCampaign({ version: 4 }))))
  await screen.findByRole('heading', { level: 1, name: /Spring welcome/ })
  return rendered
}

function section(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 2, name })
  const card = heading.closest('section')
  if (!card) throw new Error(`no section ${name}`)
  return card
}

interface SentDefinition {
  targeting: {
    platforms: string[]
    deviceTypes?: string[]
    segments: { include: string[]; exclude: string[] }
    pages: { include: { field: string; operator: string; value: string }[] }
  }
  trigger: { type: string; seconds?: number; name?: string; conditions?: unknown[] }
  frequency: Record<string, unknown>
  schedule: { startAt?: string; endAt?: string; weekly?: { timezone: string; windows: unknown[] } }
  goal?: { event: { type: string; name?: string }; window: string }
}

function lastSent(api: ReturnType<typeof renderWithApp>['api']): SentDefinition {
  const body = api.requestsTo('PUT', '/campaigns/:id').at(-1)?.body as
    { definition: SentDefinition } | undefined
  if (!body) throw new Error('nothing was sent')
  return body.definition
}

describe('Audience section', () => {
  it('selects platforms, device types, segments and page rules', async () => {
    const { api, user } = await openEditor(
      makeCampaign({
        definition: {
          targeting: {
            ...makeCampaign().definition.targeting,
            segments: { include: [], includeMode: 'any', exclude: [MISSING_SEGMENT] },
          },
        },
      }),
    )
    const audience = section('Audience')
    expect(await within(audience).findByText(`Deleted segment (${MISSING_SEGMENT})`)).toBeInTheDocument()
    await user.click(within(audience).getByRole('button', { name: `Remove ${MISSING_SEGMENT}` }))
    expect(within(audience).queryByRole('heading', { name: 'Screens (apps)' })).not.toBeInTheDocument()
    await user.click(within(audience).getByRole('checkbox', { name: 'iOS' }))
    expect(within(audience).getByRole('heading', { name: 'Screens (apps)' })).toBeInTheDocument()
    await user.click(within(audience).getByRole('checkbox', { name: 'Only on some device types' }))
    await user.click(within(audience).getByRole('checkbox', { name: 'Tablet' }))
    const include = within(audience).getByRole('group', { name: 'Show to visitors in these segments' })
    expect(within(include).queryByRole('checkbox', { name: 'Returning buyers' })).not.toBeInTheDocument()
    const choose = within(include).getByRole('button', { name: 'Choose segments' })
    expect(choose).toHaveAttribute('aria-expanded', 'false')
    await user.click(choose)
    expect(choose).toHaveAttribute('aria-expanded', 'true')
    await user.click(within(include).getByRole('checkbox', { name: 'Returning buyers' }))
    expect(within(include).getByRole('listitem')).toHaveTextContent('Returning buyers')
    expect(within(include).getByRole('button', { name: 'Remove Returning buyers' })).toBeInTheDocument()
    const pages = within(audience).getAllByRole('group', { name: 'Show only on' })[0]
    if (!pages) throw new Error('no page rules')
    await user.click(within(pages).getByRole('button', { name: 'Add rule' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await within(pages).findByText('Required.')).toBeInTheDocument()
    await user.type(within(pages).getByRole('textbox', { name: 'Value' }), '/shop/*')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    })
    const sent = lastSent(api)
    expect(sent.targeting.platforms).toEqual(['web', 'ios'])
    expect(sent.targeting.deviceTypes).toEqual(['mobile', 'tablet'])
    expect(sent.targeting.segments).toEqual({ include: [SEGMENT_ID], includeMode: 'any', exclude: [] })
    expect(sent.targeting.pages.include).toEqual([
      { field: 'path', operator: 'starts_with', value: '/shop/*' },
    ])
  })

  it('removes a chosen segment from its chip and a page rule from its icon', async () => {
    const { api, user } = await openEditor(
      makeCampaign({
        definition: {
          targeting: {
            ...makeCampaign().definition.targeting,
            segments: { include: [SEGMENT_ID], includeMode: 'any', exclude: [] },
            pages: {
              include: [
                { field: 'path', operator: 'starts_with', value: '/a' },
                { field: 'path', operator: 'starts_with', value: '/b' },
              ],
              exclude: [],
            },
          },
        },
      }),
    )
    const audience = section('Audience')
    await user.click(await within(audience).findByRole('button', { name: 'Remove Returning buyers' }))
    expect(within(audience).queryByText('Returning buyers')).not.toBeInTheDocument()
    const pages = within(audience).getAllByRole('group', { name: 'Show only on' })[0]
    if (!pages) throw new Error('no page rules')
    const remove = within(pages).getByRole('button', { name: 'Remove rule 1' })
    expect(remove.textContent).toBe('')
    await user.click(remove)
    expect(
      within(pages)
        .getAllByRole('textbox', { name: 'Value' })
        .map((field) => (field as HTMLInputElement).value),
    ).toEqual(['/b'])
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    })
    const sent = lastSent(api)
    expect(sent.targeting.segments.include).toEqual([])
    expect(sent.targeting.pages.include).toEqual([{ field: 'path', operator: 'starts_with', value: '/b' }])
  })

  it('requires at least one platform', async () => {
    const { user } = await openEditor()
    await user.click(within(section('Audience')).getByRole('checkbox', { name: 'Web' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await within(section('Audience')).findByText('Choose at least 1.')).toBeInTheDocument()
  })

  it('shows segment identifiers to a role that cannot read segments', async () => {
    const campaign = makeCampaign({
      definition: {
        targeting: {
          ...makeCampaign().definition.targeting,
          segments: { include: [SEGMENT_ID], includeMode: 'any', exclude: [] },
        },
      },
    })
    const rendered = renderWithApp(`/campaigns/${campaign.id}`, {
      permissions: ['campaign:read', 'campaign:write'],
    })
    rendered.api.on('GET', '/campaigns/:id', json({ campaign }))
    await screen.findByRole('heading', { level: 1, name: /Spring welcome/ })
    const audience = section('Audience')
    expect(within(audience).getAllByText(/Your role cannot read segments/).length).toBeGreaterThan(0)
    expect(within(audience).getByText(SEGMENT_ID)).toBeInTheDocument()
    expect(rendered.api.requestsTo('GET', '/segments')).toHaveLength(0)
  })

  it('adds an inline rule with the rule builder', async () => {
    const { user } = await openEditor()
    const audience = section('Audience')
    await user.click(within(audience).getByRole('checkbox', { name: 'Additional conditions on the profile' }))
    expect(
      within(audience).getByRole('region', { name: 'Additional audience conditions' }),
    ).toBeInTheDocument()
  })
})

describe('Trigger and frequency section', () => {
  it('validates dwell seconds and frequency limits, and sends empty limits as absent', async () => {
    const { api, user } = await openEditor()
    const trigger = section('Trigger and frequency')
    await user.click(within(trigger).getByRole('radio', { name: 'After time on the page' }))
    const seconds = within(trigger).getByRole('textbox', { name: 'Seconds on the page or screen' })
    await user.clear(seconds)
    await user.type(seconds, '0')
    const perDay = within(trigger).getByRole('textbox', { name: 'Most impressions per day' })
    await user.type(perDay, '101')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await within(trigger).findByText('At least 1.')).toBeInTheDocument()
    expect(within(trigger).getByText('At most 100.')).toBeInTheDocument()
    await user.clear(seconds)
    await user.type(seconds, '15')
    await user.clear(perDay)
    await user.click(
      within(trigger).getByRole('checkbox', { name: 'Stop after the visitor reached the goal' }),
    )
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    })
    const sent = lastSent(api)
    expect(sent.trigger).toEqual({ type: 'dwell', seconds: 15 })
    expect(sent.frequency).toEqual({ stopAfterConversion: false })
  })

  it('builds an event trigger with property conditions', async () => {
    const { api, user } = await openEditor()
    const trigger = section('Trigger and frequency')
    await user.click(within(trigger).getByRole('radio', { name: 'On an event' }))
    await user.type(within(trigger).getByRole('textbox', { name: 'Custom event name' }), 'checkout_started')
    await user.click(within(trigger).getByRole('button', { name: 'Add condition' }))
    await user.type(within(trigger).getByRole('textbox', { name: 'Property' }), 'total_items')
    await user.selectOptions(within(trigger).getByRole('combobox', { name: 'Operator' }), 'gte')
    await user.selectOptions(within(trigger).getByRole('combobox', { name: 'Value type' }), 'number')
    const value = within(trigger).getByRole('textbox', { name: 'Value' })
    await user.clear(value)
    await user.type(value, '3')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    })
    expect(lastSent(api).trigger).toEqual({
      type: 'event',
      name: 'checkout_started',
      conditions: [{ property: 'total_items', operator: 'gte', value: 3 }],
    })
  })

  it('offers the scroll trigger only for web-only campaigns', async () => {
    const { user } = await openEditor()
    const trigger = section('Trigger and frequency')
    expect(within(trigger).getByRole('radio', { name: 'After scrolling' })).toBeEnabled()
    await user.click(within(section('Audience')).getByRole('checkbox', { name: 'Android' }))
    expect(within(trigger).getByRole('radio', { name: 'After scrolling' })).toBeDisabled()
  })
})

describe('Schedule section', () => {
  it('converts start and end from the reporting time zone and checks their order', async () => {
    const { api, user } = await openEditor()
    const schedule = section('Schedule')
    expect(within(schedule).getByText(/reporting time zone \(Asia\/Tokyo\)/)).toBeInTheDocument()
    const start = within(schedule).getByLabelText('Start')
    const end = within(schedule).getByLabelText('End')
    await user.type(start, '2026-12-24T18:00')
    expect(within(schedule).getByText(/Starts .*December 24, 2026.*6:00 PM GMT\+9\./)).toBeInTheDocument()
    expect(within(schedule).getByText('Runs until you pause or archive it.')).toBeInTheDocument()
    await user.type(end, '2026-12-24T09:00')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await within(schedule).findByText('The end must be after the start.')).toBeInTheDocument()
    await user.clear(end)
    await user.type(end, '2026-12-25T09:00')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    })
    expect(lastSent(api).schedule).toEqual({
      startAt: '2026-12-24T09:00:00.000Z',
      endAt: '2026-12-25T00:00:00.000Z',
    })
  })

  it('edits weekly windows with a time zone and refuses windows that cross midnight', async () => {
    const { api, user } = await openEditor()
    const schedule = section('Schedule')
    await user.click(within(schedule).getByRole('checkbox', { name: 'Only during weekly time windows' }))
    const zone = within(schedule).getByRole('textbox', { name: 'Time zone of the windows' })
    expect(zone).toHaveValue('Asia/Tokyo')
    await user.clear(zone)
    await user.type(zone, 'Mars/Base')
    expect(within(schedule).getByText('This time zone is not known.')).toBeInTheDocument()
    await user.clear(zone)
    await user.type(zone, 'Europe/Berlin')
    const window = within(schedule).getByRole('group', { name: 'Window 1' })
    const until = within(window).getByRole('textbox', { name: 'Until (HH:MM, or 24:00)' })
    await user.clear(until)
    await user.type(until, '08:00')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(
      await within(window).findByText('A window ends after it starts and stays within one day.'),
    ).toBeInTheDocument()
    await user.clear(until)
    await user.type(until, '24:00')
    await user.click(within(window).getByRole('checkbox', { name: 'Saturday' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    })
    expect(lastSent(api).schedule.weekly).toEqual({
      timezone: 'Europe/Berlin',
      windows: [{ days: [1, 2, 3, 4, 5, 6], start: '09:00', end: '24:00' }],
    })
  })
})

describe('Goal section', () => {
  it('requires a name for a custom goal event', async () => {
    const { api, user } = await openEditor()
    const goal = section('Goal')
    await user.click(within(goal).getByRole('checkbox', { name: 'Measure a goal' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(
      await within(goal).findByText(/A custom event needs a name|Not in the expected format|Required/),
    ).toBeInTheDocument()
    await user.type(within(goal).getByRole('textbox', { name: 'Custom event name' }), 'purchase')
    await user.selectOptions(
      within(goal).getByRole('combobox', { name: 'Counts when it happens within' }),
      '30d',
    )
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    })
    expect(lastSent(api).goal).toEqual({ event: { type: 'custom', name: 'purchase' }, window: '30d' })
  })

  it('uses a built-in event without a name', async () => {
    const { api, user } = await openEditor()
    const goal = section('Goal')
    await user.click(within(goal).getByRole('checkbox', { name: 'Measure a goal' }))
    await user.selectOptions(within(goal).getByRole('combobox', { name: 'Goal event' }), 'campaign_click')
    expect(within(goal).queryByRole('textbox', { name: 'Custom event name' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(api.requestsTo('PUT', '/campaigns/:id')).toHaveLength(1)
    })
    expect(lastSent(api).goal).toEqual({ event: { type: 'campaign_click' }, window: '7d' })
  })
})

describe('Read-only sections', () => {
  it('lists each setting as a label and a value while the campaign is published', async () => {
    await openEditor(makeCampaign({ status: 'published' }))
    const audience = section('Audience')
    expect(audience.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
    expect(within(audience).getByText('Platforms').closest('dt')?.nextElementSibling).toHaveTextContent('Web')
    const schedule = section('Schedule')
    expect(within(schedule).getByText('Start').closest('dt')?.nextElementSibling).toHaveTextContent('None')
    const goal = section('Goal')
    expect(within(goal).getByText('Measure a goal').closest('dt')?.nextElementSibling).toHaveTextContent('No')
    const variants = section('Variants')
    expect(within(variants).getByRole('textbox', { name: 'HTML of Variant A' })).toHaveAttribute(
      'aria-readonly',
      'true',
    )
  })
})

function stubViewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const minimum = Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0)
    return {
      media: query,
      matches: width >= minimum,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }
  })
}

describe('Goal section', () => {
  it('says beside its title that an unset goal is optional, and drops the note once a goal is set', async () => {
    const { user } = await openEditor()
    const goal = section('Goal')
    expect(within(goal).getByText('Not set (optional)')).toBeInTheDocument()
    await user.click(within(goal).getByRole('checkbox', { name: 'Measure a goal' }))
    expect(within(goal).queryByText('Not set (optional)')).not.toBeInTheDocument()
  })
})

describe('Preview column', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the selected variant beside the settings with the wrap note under the code', async () => {
    stubViewport(1440)
    await openEditor()
    const preview = await screen.findByRole('complementary', { name: 'Preview' })
    expect(within(preview).getByRole('heading', { level: 2, name: 'Preview' })).toBeInTheDocument()
    expect(within(preview).getByText('Updates as you type')).toBeInTheDocument()
    expect(screen.getByText('Long lines wrap.')).toBeInTheDocument()
  })

  it('switches between the settings and the preview from 768 to 1279 pixels, keeping the inputs', async () => {
    stubViewport(1000)
    const { user } = await openEditor()
    expect(screen.queryByRole('complementary', { name: 'Preview' })).not.toBeInTheDocument()
    expect(within(section('Variants')).queryByRole('heading', { name: 'Preview' })).not.toBeInTheDocument()
    const panes = screen.getByRole('radiogroup', { name: 'Settings or preview' })
    expect(within(panes).getByRole('radio', { name: 'Settings' })).toBeChecked()
    const name = screen.getByRole('textbox', { name: /^Name/ })
    await user.clear(name)
    await user.type(name, 'Kept while previewing')
    await user.click(within(panes).getByRole('radio', { name: 'Preview' }))
    const preview = screen.getByRole('complementary', { name: 'Preview' })
    expect(within(preview).getByRole('heading', { level: 2, name: 'Preview' })).toBeInTheDocument()
    expect(within(preview).getByTitle('Preview of Variant A, Desktop')).toBeInTheDocument()
    expect(within(preview).getByRole('tab', { name: 'Desktop' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('textbox', { name: /^Name/ })).not.toBeInTheDocument()
    await user.click(within(panes).getByRole('radio', { name: 'Settings' }))
    expect(screen.queryByRole('complementary', { name: 'Preview' })).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveValue('Kept while previewing')
  })

  it('goes back to the settings from the preview to jump to a section or to the first error', async () => {
    stubViewport(1000)
    const { user } = await openEditor()
    const scrolled = watchSectionScrolls()
    const panes = screen.getByRole('radiogroup', { name: 'Settings or preview' })
    const nav = screen.getByRole('navigation', { name: 'Sections' })
    await user.click(within(panes).getByRole('radio', { name: 'Preview' }))
    await user.click(within(within(nav).getAllByRole('listitem')[5] as HTMLElement).getByRole('button'))
    expect(scrolled).toEqual([{ id: 'section-goal', visible: true }])
    expect(within(panes).getByRole('radio', { name: 'Settings' })).toBeChecked()

    await user.clear(screen.getByRole('textbox', { name: /^Name/ }))
    await user.click(within(panes).getByRole('radio', { name: 'Preview' }))
    await user.click(within(nav).getByRole('button', { name: 'Basics' }))
    expect(within(panes).getByRole('radio', { name: 'Settings' })).toBeChecked()
    expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveFocus()

    await user.click(within(panes).getByRole('radio', { name: 'Preview' }))
    await user.keyboard('{Control>}s{/Control}')
    expect(within(panes).getByRole('radio', { name: 'Settings' })).toBeChecked()
    expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveFocus()
  })

  it('opens the preview over the whole screen from the bottom bar below 768 pixels, on the mobile width', async () => {
    stubViewport(390)
    const { user } = await openEditor()
    expect(screen.queryByRole('radiogroup', { name: 'Settings or preview' })).not.toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: 'Preview' })).not.toBeInTheDocument()
    const toolbar = screen.getByRole('toolbar', { name: 'Campaign actions' })
    await user.click(within(toolbar).getByRole('button', { name: 'Preview' }))
    const dialog = await screen.findByRole('dialog', { name: 'Preview' })
    expect(within(dialog).getByRole('tab', { name: 'Mobile' })).toHaveAttribute('aria-selected', 'true')
    expect(within(dialog).getByTitle('Preview of Variant A, Mobile')).toBeInTheDocument()
    expect(within(dialog).queryByTitle('Preview of Variant A, Desktop')).not.toBeInTheDocument()
    expect(within(dialog).getAllByRole('heading', { name: 'Preview' })).toHaveLength(1)
    await user.click(within(dialog).getByRole('tab', { name: 'Desktop' }))
    expect(within(dialog).getByTitle('Preview of Variant A, Desktop')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Preview' })).not.toBeInTheDocument()
    await user.click(within(toolbar).getByRole('button', { name: 'Preview' }))
    const reopened = await screen.findByRole('dialog', { name: 'Preview' })
    expect(within(reopened).getByRole('tab', { name: 'Mobile' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('Editor: moving to a section', () => {
  function Sections() {
    const { jumpTo } = useCurrentSection()
    return (
      <div data-testid="outer">
        <div data-testid="pane">
          <section id={sectionAnchor('basics')}>Basics</section>
          <section id={sectionAnchor('goal')}>Goal</section>
        </div>
        <button type="button" onClick={() => jumpTo('goal')}>
          Go to goal
        </button>
      </div>
    )
  }

  function scrollable(element: HTMLElement, scrollTop: number, top: number) {
    element.style.overflowY = 'auto'
    Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 3000 })
    Object.defineProperty(element, 'clientHeight', { configurable: true, value: 800 })
    element.scrollTop = scrollTop
    element.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: top, width: 600, height: 800 })
  }

  it('scrolls only the pane that holds the sections, never the page around it', async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined)
    const { user } = renderWithApp(<Sections />)
    const outer = screen.getByTestId('outer')
    const pane = screen.getByTestId('pane')
    scrollable(outer, 0, 0)
    scrollable(pane, 100, 120)
    const goal = document.getElementById(sectionAnchor('goal'))
    if (!goal) throw new Error('no goal section')
    goal.style.scrollMarginTop = '16px'
    goal.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 900, width: 600, height: 200 })
    const paneScroll = vi.fn()
    const outerScroll = vi.fn()
    pane.scrollTo = paneScroll as typeof pane.scrollTo
    outer.scrollTo = outerScroll as typeof outer.scrollTo
    await user.click(screen.getByRole('button', { name: 'Go to goal' }))
    expect(paneScroll).toHaveBeenCalledWith({ top: 900 - 120 + 100 - 16 })
    expect(outerScroll).not.toHaveBeenCalled()
    expect(scrollIntoView).not.toHaveBeenCalled()
    scrollIntoView.mockRestore()
  })

  it('leaves the scroll padding of the pane above the section, as the browser does', async () => {
    const { user } = renderWithApp(<Sections />)
    const pane = screen.getByTestId('pane')
    scrollable(pane, 100, 120)
    pane.style.scrollPaddingTop = '16px'
    const goal = document.getElementById(sectionAnchor('goal'))
    if (!goal) throw new Error('no goal section')
    goal.style.scrollMarginTop = '16px'
    goal.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 900, width: 600, height: 200 })
    const paneScroll = vi.fn()
    pane.scrollTo = paneScroll as typeof pane.scrollTo
    await user.click(screen.getByRole('button', { name: 'Go to goal' }))
    expect(paneScroll).toHaveBeenCalledWith({ top: 900 - 120 + 100 - 16 - 16 })
  })

  it.each(['10%', 'auto'])('does not read a scroll padding of %s as pixels', async (padding) => {
    const { user } = renderWithApp(<Sections />)
    const pane = screen.getByTestId('pane')
    scrollable(pane, 100, 120)
    pane.style.scrollPaddingTop = padding
    const goal = document.getElementById(sectionAnchor('goal'))
    if (!goal) throw new Error('no goal section')
    goal.style.scrollMarginTop = '16px'
    goal.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 900, width: 600, height: 200 })
    const paneScroll = vi.fn()
    pane.scrollTo = paneScroll as typeof pane.scrollTo
    await user.click(screen.getByRole('button', { name: 'Go to goal' }))
    expect(paneScroll).toHaveBeenCalledWith({ top: 900 - 120 + 100 - 16 })
  })
})
