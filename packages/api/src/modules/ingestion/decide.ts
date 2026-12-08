import {
  PAIRING_CAMPAIGN_ID,
  PREVIEW_CAMPAIGN_ID,
  SYSTEM_VARIANT_ID,
  applyEvents,
  buildDecisionTokenPayload,
  compileContent,
  decide,
  renderAppContent,
  renderSystemMessage,
  renderWebContent,
  sanitizeContent,
  signDecisionToken,
} from '@ayumi-cx/core'
import type {
  AppContent,
  CompiledContent,
  DecideRequest,
  LiveCampaign,
  Message,
  Platform,
  Profile,
  ProfileProperties,
  WebContent,
} from '@ayumi-cx/core'
import { describeError } from '../../kernel/ports/logger.js'
import type { LiveSet } from '../../storage/live-set.js'
import type { PreviewBinding } from '../../storage/preview-codes.js'
import type { ModuleDeps } from '../deps.js'
import type { Preparer } from './prepare.js'

export const MAX_RESPONSE_CONTENT_BYTES = 256 * 1024
const FIRST_REVISION = 1

export interface DecisionInput {
  readonly request: DecideRequest
  readonly platform: Platform
  readonly profileId: string
  readonly profile: Profile | null
  readonly liveSet: LiveSet
  readonly now: number
}

export interface Decision {
  messages(input: DecisionInput): Promise<Message[]>
}

type DecisionDeps = Pick<ModuleDeps, 'config' | 'secrets' | 'logger' | 'repositories' | 'contentPolicy'> & {
  readonly preparer: Preparer
}

type Rendered = WebContent | AppContent

function render(platform: Platform, handle: CompiledContent, properties: ProfileProperties): Rendered | null {
  const outcome =
    platform === 'web' ? renderWebContent(handle, properties) : renderAppContent(handle, properties)
  return outcome.ok ? outcome.content : null
}

function contentBytes(content: Rendered): number {
  return Buffer.byteLength(JSON.stringify(content), 'utf8')
}

function systemMessage(kind: 'pairing' | 'preview', code: string, platform: Platform): Message {
  const { layout, content } = renderSystemMessage(kind, code, platform)
  return {
    campaignId: kind === 'pairing' ? PAIRING_CAMPAIGN_ID : PREVIEW_CAMPAIGN_ID,
    variantId: SYSTEM_VARIANT_ID,
    token: '',
    coexistence: 'parallel',
    trigger: { type: 'immediate' },
    layout,
    content,
    system: kind,
  }
}

export function createDecision(deps: DecisionDeps): Decision {
  const { config, secrets, logger, preparer } = deps
  const { campaigns, previewCodes } = deps.repositories

  async function token(
    input: DecisionInput,
    target: { campaignId: string; variantId: string | null; revision: number; preview?: boolean },
  ): Promise<string> {
    const [key] = secrets.tokenKeys
    if (key === undefined) throw new Error('no decision token key is configured')
    const payload = await buildDecisionTokenPayload({
      campaignId: target.campaignId,
      variantId: target.variantId,
      revision: target.revision,
      visitorId: input.request.visitorId,
      issuedAt: input.now,
      ...(target.preview === true ? { preview: true } : {}),
    })
    return signDecisionToken(key, payload)
  }

  function profileOf(input: DecisionInput): Profile {
    if (input.profile !== null) return input.profile
    return applyEvents(null, [], {
      profileId: input.profileId,
      now: input.now,
      timezone: config.timezone,
      live: [],
      registeredEventNames: new Set<string>(),
    }).profile
  }

  async function previewVariant(input: DecisionInput, binding: PreviewBinding): Promise<Message | null> {
    const loaded = await campaigns.get(binding.campaignId)
    if (loaded === null || loaded.archived) return null
    const { definition, live } = loaded.campaign
    const variant = definition.variants.find((candidate) => candidate.id === binding.variantId)
    if (variant === undefined) return null
    const clean = sanitizeContent(
      { html: variant.content.html, css: variant.content.css },
      deps.contentPolicy,
    )
    const handle = compileContent(
      { ...variant.content, html: clean.html, css: clean.css },
      deps.contentPolicy,
    )
    const content = render(input.platform, handle, profileOf(input).properties)
    if (content === null || contentBytes(content) > MAX_RESPONSE_CONTENT_BYTES) return null
    return {
      campaignId: loaded.campaign.id,
      variantId: variant.id,
      token: await token(input, {
        campaignId: loaded.campaign.id,
        variantId: variant.id,
        revision: live?.experimentRevision ?? FIRST_REVISION,
        preview: true,
      }),
      coexistence: definition.coexistence,
      trigger: { type: 'immediate' },
      layout: variant.content.layout,
      content,
    }
  }

  async function previewMessages(input: DecisionInput, code: string): Promise<Message[]> {
    const binding = await previewCodes.lookup(code)
    if (binding === null) return [systemMessage('pairing', code, input.platform)]
    const marker = systemMessage('preview', code, input.platform)
    try {
      const variant = await previewVariant(input, binding)
      return variant === null ? [marker] : [variant, marker]
    } catch (error) {
      logger.warn('decision_campaign_skipped', { campaignId: binding.campaignId, ...describeError(error) })
      return [marker]
    }
  }

  async function campaignMessage(
    input: DecisionInput,
    campaign: LiveCampaign,
    selected: { revision: number; variantId: string | null },
    properties: ProfileProperties,
  ): Promise<Message | null> {
    const base = {
      campaignId: campaign.campaignId,
      coexistence: campaign.definition.coexistence,
      trigger: campaign.definition.trigger,
    }
    const target = {
      campaignId: campaign.campaignId,
      variantId: selected.variantId,
      revision: selected.revision,
    }
    if (selected.variantId === null) {
      return { ...base, variantId: null, token: await token(input, target), layout: null, content: null }
    }
    const variant = campaign.definition.variants.find((candidate) => candidate.id === selected.variantId)
    const handle = input.liveSet.compiled.get(campaign.campaignId)?.get(selected.variantId)
    if (variant === undefined || handle === undefined) return null
    const content = render(input.platform, handle, properties)
    if (content === null) return null
    return {
      ...base,
      variantId: variant.id,
      token: await token(input, target),
      layout: variant.content.layout,
      content,
    }
  }

  async function liveMessages(input: DecisionInput): Promise<Message[]> {
    const { request } = input
    const location = await preparer.location(
      { visitorId: request.visitorId, platform: input.platform, clientTime: request.clientTime },
      request,
      input.now,
    )
    if (location === null) return []
    const profile = profileOf(input)
    const result = await decide({
      profile,
      live: input.liveSet.campaigns,
      platform: input.platform,
      deviceType: request.device?.deviceType,
      location,
      sessionId: request.sessionId,
      now: input.now,
      timezone: config.timezone,
      assignKey: secrets.keys.assign,
    })
    const live = new Map(input.liveSet.campaigns.map((campaign) => [campaign.campaignId, campaign]))
    const messages: Message[] = []
    let used = 0
    for (const selected of result.selected) {
      const campaign = live.get(selected.campaignId)
      if (campaign === undefined) continue
      try {
        const message = await campaignMessage(
          input,
          campaign,
          { revision: selected.revision, variantId: selected.variant?.id ?? null },
          profile.properties,
        )
        if (message === null) continue
        const size = message.content === null ? 0 : contentBytes(message.content)
        if (used + size > MAX_RESPONSE_CONTENT_BYTES) continue
        used += size
        messages.push(message)
      } catch (error) {
        logger.warn('decision_campaign_skipped', { campaignId: campaign.campaignId, ...describeError(error) })
      }
    }
    return messages
  }

  return {
    messages(input): Promise<Message[]> {
      const code = input.request.previewCode
      return code === undefined ? liveMessages(input) : previewMessages(input, code)
    },
  }
}
