import { prepareEvents } from '@ayumi-cx/core'
import type {
  DecideRequest,
  Device,
  Platform,
  PrepareEventsInput,
  PrepareEventsResult,
  PrepareOrigin,
} from '@ayumi-cx/core'
import type { ModuleDeps } from '../deps.js'

export interface ClientOrigin {
  readonly visitorId: string
  readonly platform: Platform
  readonly clientTime: string
  readonly device?: Device | undefined
}

export interface Preparer {
  client(origin: ClientOrigin, events: readonly unknown[], now: number): Promise<PrepareEventsResult>
  server(events: readonly unknown[], now: number): Promise<PrepareEventsResult>
  location(
    origin: ClientOrigin,
    request: Pick<DecideRequest, 'location' | 'sessionId'>,
    now: number,
  ): Promise<DecideRequest['location'] | null>
}

const LOCATION_PROBE_ID = '00000000-0000-4000-8000-000000000000'

export function createPreparer(deps: Pick<ModuleDeps, 'config' | 'secrets' | 'repositories'>): Preparer {
  const { config, secrets } = deps
  const pushCampaignExists = async (id: string): Promise<boolean> =>
    (await deps.repositories.push.getCampaign(id)) !== null

  function input(origin: PrepareOrigin, events: readonly unknown[], now: number): PrepareEventsInput {
    return {
      events,
      origin,
      now,
      keys: secrets.keys,
      tokenKeys: secrets.tokenKeys,
      pushCampaignExists,
      identity: {
        verification: config.identityVerification,
        environment: config.env,
        secrets: secrets.identityKeys,
      },
      privacy: {
        pii: { piiKeys: config.piiKeys, plainKeys: config.piiPlainKeys },
        queryAllowlist: config.urlQueryAllowlist,
        pathPatterns: config.urlPathRedact,
      },
    }
  }

  function clientOrigin(origin: ClientOrigin): PrepareOrigin {
    return {
      kind: 'client',
      visitorId: origin.visitorId,
      platform: origin.platform,
      clientTime: origin.clientTime,
      ...(origin.device === undefined ? {} : { device: origin.device }),
    }
  }

  return {
    client: (origin, events, now) => prepareEvents(input(clientOrigin(origin), events, now)),
    server: (events, now) => prepareEvents(input({ kind: 'server' }, events, now)),

    // The location is passed through the same preparation as a view event, so that targeting sees exactly the URL or screen name that is stored.
    async location(origin, request, now): Promise<DecideRequest['location'] | null> {
      const base = { id: LOCATION_PROBE_ID, timestamp: origin.clientTime, sessionId: request.sessionId }
      const probe =
        request.location.kind === 'page'
          ? { ...base, type: 'page_view', page: { url: request.location.page.url } }
          : { ...base, type: 'screen_view', screen: { name: request.location.screen.name } }
      const { prepared } = await prepareEvents(input(clientOrigin(origin), [probe], now))
      const [view] = prepared
      if (view?.page !== undefined) return { kind: 'page', page: { url: view.page.url } }
      if (view?.screen !== undefined) return { kind: 'screen', screen: { name: view.screen.name } }
      return null
    },
  }
}
