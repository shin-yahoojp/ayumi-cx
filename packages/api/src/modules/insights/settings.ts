import { installationStatusSchema, settingsResponseSchema } from '@ayumi-cx/core'
import type { InstallationStatus, SettingsResponse } from '@ayumi-cx/core'
import { API_VERSION, PUSH_DEFAULTS } from '../../kernel/config/config.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { ApiError } from '../../kernel/http/errors.js'
import { json } from '../../kernel/http/responses.js'
import type { RouteDefinition } from '../../kernel/http/routes.js'
import { requireOperator } from '../../kernel/security/access.js'
import type { ModuleDeps } from '../deps.js'

const ARCHIVE_PAGE = 100
const MAX_ARCHIVE_PAGES = 20

function webClientOf(deps: ModuleDeps, origin: string): SettingsResponse['webClient'] | null {
  const manifest = deps.webManifest
  if (manifest === null || !Object.hasOwn(manifest.files, manifest.current)) return null
  const release = manifest.files[manifest.current]
  if (release === undefined) return null
  return {
    version: manifest.current,
    url: `${origin}/${release.file}`,
    integrity: release.integrity,
    aliasUrl: `${origin}/ayumi.js`,
  }
}

function pushSettings(config: ModuleDeps['config']): SettingsResponse['push'] {
  const push = config.push
  if (push === null) {
    const { tickMinutes, dailyLimit, maxDevices } = PUSH_DEFAULTS
    return { configured: false, tickMinutes, dailyLimit, maxDevices }
  }
  return {
    configured: true,
    projectId: push.projectId,
    credentials: push.credentials,
    tickMinutes: push.tickMinutes,
    dailyLimit: push.dailyLimit,
    maxDevices: push.maxDevices,
  }
}

export function effectiveSettings(deps: ModuleDeps): SettingsResponse | null {
  const { config } = deps
  const origin = new URL(config.publicUrl).origin
  const webClient = webClientOf(deps, origin)
  if (webClient === null) return null
  const settings: SettingsResponse = {
    environment: config.env,
    kind: config.envKind,
    cloud: config.cloud,
    ...(config.region === null ? {} : { region: config.region }),
    version: API_VERSION,
    publicUrl: config.publicUrl,
    timezone: config.timezone,
    storage: config.storage.kind,
    mfa: config.mfa,
    approval: config.publishApproval,
    identityVerification: config.identityVerification,
    edge: config.edge,
    liveFeed: config.liveFeed ? 'on' : 'off',
    retention: { eventDays: config.eventRetentionDays, profileDays: config.profileRetentionDays },
    allowedOrigins: [...config.allowedOrigins],
    assetOrigins: [...config.assetOrigins],
    linkSchemes: [...config.linkSchemes],
    allowHttpLinks: config.allowHttpLinks,
    piiKeys: [...config.piiKeys],
    piiPlainKeys: [...config.piiPlainKeys],
    urlQueryAllowlist: [...config.urlQueryAllowlist],
    urlPathRedact: [...config.urlPathRedact],
    clientKeys: { ...config.clientKeys },
    webClient,
    push: pushSettings(config),
  }
  return settingsResponseSchema.parse(settings)
}

export function settingsRoutes(deps: ModuleDeps): RouteDefinition[] {
  const { campaigns, installation } = deps.repositories
  const access = requireOperator('settings:read')

  async function anyCampaignPublished(): Promise<boolean> {
    const live = await deps.liveSet.get()
    if (live.campaigns.length > 0) return true
    let cursor: string | undefined
    for (let pageIndex = 0; pageIndex < MAX_ARCHIVE_PAGES; pageIndex += 1) {
      const archived = await campaigns.list({
        archived: true,
        limit: ARCHIVE_PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      })
      if (archived.items.some((item) => item.record.campaign.live !== undefined)) return true
      if (archived.cursor === null) return false
      cursor = archived.cursor
    }
    return false
  }

  function settings(c: ApiContext): Response {
    const response = effectiveSettings(deps)
    if (response === null) {
      deps.logger.warn('web_manifest_unavailable')
      throw new ApiError('unavailable')
    }
    return json(c, response)
  }

  async function installationStatus(c: ApiContext): Promise<Response> {
    const response: InstallationStatus = installationStatusSchema.parse({
      platforms: await installation.status(),
      firstCampaignPublished: await anyCampaignPublished(),
    })
    return json(c, response)
  }

  return [
    { method: 'GET', path: '/v1/admin/settings', access, handler: settings },
    { method: 'GET', path: '/v1/admin/installation', access, handler: installationStatus },
  ]
}
