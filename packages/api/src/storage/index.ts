import type { ContentPolicy, SanitizerInfo } from '@ayumi-cx/core'
import type { Config } from '../kernel/config/config.js'
import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentStore } from '../kernel/ports/document-store.js'
import type { Logger } from '../kernel/ports/logger.js'
import type { ObjectStore } from '../kernel/ports/object-store.js'
import type { Random } from '../kernel/ports/random.js'
import type { Secrets } from '../secrets/index.js'
import { createApiKeysRepository } from './api-keys.js'
import type { ApiKeysRepository } from './api-keys.js'
import { createAuditLog } from './audit-log.js'
import type { AuditLog } from './audit-log.js'
import { createCampaignsRepository } from './campaigns.js'
import type { CampaignsRepository } from './campaigns.js'
import { contentPolicyOf, sanitizerStampOf } from './content-policy.js'
import { createCredentialTokensRepository } from './credential-tokens.js'
import type { CredentialTokensRepository } from './credential-tokens.js'
import { createEnvironmentRepository } from './environment.js'
import type { EnvironmentRepository } from './environment.js'
import { createEventNamesRepository } from './event-names.js'
import type { EventNamesRepository } from './event-names.js'
import { createEventsRepository } from './events.js'
import type { EventsRepository } from './events.js'
import { createLiveFeedRepository } from './feed.js'
import type { LiveFeedRepository } from './feed.js'
import { createExportRepository } from './export.js'
import type { ExportRepository } from './export.js'
import { createImageLibrary } from './images.js'
import type { ImageLibrary } from './images.js'
import { createInstallationRepository } from './installation.js'
import type { InstallationRepository } from './installation.js'
import { createLiveSetCache } from './live-set.js'
import type { LiveSetCache } from './live-set.js'
import { createOperatorsRepository, createTrustedDevicesRepository } from './operators.js'
import type { OperatorsRepository, TrustedDevicesRepository } from './operators.js'
import { createPreviewCodesRepository } from './preview-codes.js'
import type { PreviewCodesRepository } from './preview-codes.js'
import { createProfilesRepository } from './profiles.js'
import type { ProfilesRepository } from './profiles.js'
import { createPushRepository } from './push.js'
import type { PushRepository } from './push.js'
import { createSegmentsRepository } from './segments.js'
import type { SegmentsRepository } from './segments.js'
import { createSessionsRepository } from './sessions.js'
import type { SessionsRepository } from './sessions.js'
import { createStatisticsRepository } from './statistics.js'
import type { StatisticsRepository } from './statistics.js'
import { createThrottlesRepository } from './throttles.js'
import type { ThrottlesRepository } from './throttles.js'

export * from './api-keys.js'
export * from './audit-log.js'
export * from './campaigns.js'
export * from './content-policy.js'
export * from './denials.js'
export * from './credential-tokens.js'
export * from './documents.js'
export * from './environment.js'
export * from './event-names.js'
export * from './events.js'
export * from './export.js'
export * from './feed.js'
export * from './images.js'
export * from './installation.js'
export * from './keys.js'
export * from './live-set.js'
export * from './operators.js'
export * from './preview-codes.js'
export * from './profiles.js'
export * from './push.js'
export * from './segments.js'
export * from './sessions.js'
export * from './statistics.js'
export * from './throttles.js'

export interface Repositories {
  readonly environment: EnvironmentRepository
  readonly profiles: ProfilesRepository
  readonly events: EventsRepository
  readonly statistics: StatisticsRepository
  readonly feed: LiveFeedRepository
  readonly installation: InstallationRepository
  readonly campaigns: CampaignsRepository
  readonly segments: SegmentsRepository
  readonly eventNames: EventNamesRepository
  readonly previewCodes: PreviewCodesRepository
  readonly operators: OperatorsRepository
  readonly trustedDevices: TrustedDevicesRepository
  readonly sessions: SessionsRepository
  readonly apiKeys: ApiKeysRepository
  readonly credentialTokens: CredentialTokensRepository
  readonly throttles: ThrottlesRepository
  readonly push: PushRepository
  readonly exports: ExportRepository
}

export interface StorageDependencies {
  readonly store: DocumentStore
  readonly objectStore?: ObjectStore | null
  readonly config: Config
  readonly secrets: Pick<Secrets, 'keys'>
  readonly clock: Clock
  readonly random: Random
  readonly logger: Logger
  readonly sleep?: (ms: number) => Promise<unknown>
}

export interface Storage {
  readonly repositories: Repositories
  readonly liveSet: LiveSetCache
  readonly auditLog: AuditLog
  readonly contentPolicy: ContentPolicy
  readonly images: ImageLibrary
  sanitizerStamp(): Promise<SanitizerInfo>
}

export function createStorage(deps: StorageDependencies): Storage {
  const { store, config, clock, random, logger } = deps
  const keys = deps.secrets.keys
  const contentPolicy = Object.freeze(contentPolicyOf(config))
  let stamp: Promise<SanitizerInfo> | null = null
  const sanitizerStamp = (): Promise<SanitizerInfo> => (stamp ??= sanitizerStampOf(contentPolicy))
  const invalidate = (): void => {
    liveSet.invalidate()
  }
  const campaigns = createCampaignsRepository({ store, onLiveChange: invalidate })
  const eventNames = createEventNamesRepository({
    store,
    clock,
    timezone: config.timezone,
    onChange: invalidate,
  })
  const feed = createLiveFeedRepository({ store, clock, enabled: config.liveFeed })
  const liveSet = createLiveSetCache({
    campaigns,
    eventNames,
    clock,
    logger,
    policy: contentPolicy,
    sanitizer: sanitizerStamp,
    onRefresh: () => feed.refresh(),
  })
  const operators = createOperatorsRepository({ store, clock, emailKey: keys.throttle })
  const repositories: Repositories = Object.freeze({
    environment: createEnvironmentRepository({
      store,
      metaKey: keys.meta,
      environment: config.env,
      timezone: config.timezone,
    }),
    profiles: createProfilesRepository({ store, clock, retention: config, timezone: config.timezone }),
    events: createEventsRepository({ store, retention: config }),
    statistics: createStatisticsRepository({ store, shards: config.counterShards }),
    feed,
    installation: createInstallationRepository({ store, clock }),
    campaigns,
    segments: createSegmentsRepository({ store }),
    eventNames,
    previewCodes: createPreviewCodesRepository({ store, clock }),
    operators,
    trustedDevices: createTrustedDevicesRepository({ operators, clock }),
    sessions: createSessionsRepository({ store }),
    apiKeys: createApiKeysRepository({ store, clock }),
    credentialTokens: createCredentialTokensRepository({ store }),
    throttles: createThrottlesRepository({ store, clock, throttleKey: keys.throttle }),
    push: createPushRepository({ store, clock }),
    exports: createExportRepository({
      store,
      clock,
      random,
      key: keys.export,
      retention: config,
      retentionDays: config.export?.retentionDays ?? null,
    }),
  })
  const auditLog = createAuditLog({
    store,
    clock,
    random,
    logger,
    auditKey: keys.audit,
    ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
  })
  const images = createImageLibrary({
    store,
    objects: deps.objectStore ?? null,
    clock,
    totalBytes: config.imageTotalBytes,
  })
  return Object.freeze({ repositories, liveSet, auditLog, contentPolicy, images, sanitizerStamp })
}
