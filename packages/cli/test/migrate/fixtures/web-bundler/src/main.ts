import { pulse } from './pulse'
import { renderApp } from './app'

pulse.track('Signed Up', { plan: 'basic', seats: 3, trial: true })
pulse.track('Signed Up', { plan: 'team' })
pulse.identify(currentUser.id, { tier: 'gold' })
pulse.page()

export function onSearch(query: string): void {
  pulse.track('search:submitted', { 'query length': query.length, source: 'header' })
  pulse.track(`search_${query}`)
}

renderApp()
