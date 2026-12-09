import type { Client, Cloud, EnvKind } from '@ayumi-cx/core'
import type { FlagSpec } from '../io/args.js'
import type { CliIo, PromptOption } from '../io/types.js'
import { problemText } from './messages.js'
import type { InitMessages } from './messages.js'
import {
  CLOUDS,
  DEFAULT_PROJECT,
  ENV_KINDS,
  LOCAL_PUBLIC_URL,
  CLIENT_ORDER,
  defaultApproval,
  defaultEdge,
  defaultMfa,
  defaultPushTokenAudience,
  defaultRegion,
  hasAppClient,
  suggestKind,
} from './model.js'
import type {
  Answers,
  ApprovalSetting,
  EnvironmentRecord,
  IdentityVerification,
  MfaMode,
  OnOff,
} from './model.js'
import {
  checkAddressRangeList,
  checkApproval,
  checkCertificateArn,
  checkDomainList,
  checkOidcClientId,
  checkOidcIssuer,
  checkWafPolicyId,
  checkClients,
  checkCloud,
  checkDomain,
  checkEmail,
  checkEnv,
  checkFcmProject,
  checkGcpProject,
  checkIdentityVerification,
  checkKind,
  checkLinkSchemeList,
  checkMfa,
  checkOnOff,
  checkOriginList,
  checkOrigins,
  checkProject,
  checkPublicUrl,
  checkRegion,
  checkSubscription,
  checkTimezone,
  checkTokenAudience,
  checkWifAudience,
  checkWifServiceAccount,
  localRelaxed,
} from './validate.js'
import type { Checked } from './validate.js'

export const INIT_FLAGS: FlagSpec = {
  '--cloud': 'string',
  '--env': 'string',
  '--kind': 'string',
  '--project': 'string',
  '--region': 'string',
  '--clients': 'string',
  '--allowed-origins': 'string',
  '--link-schemes': 'string',
  '--asset-origins': 'string',
  '--timezone': 'string',
  '--admin-email': 'string',
  '--admin-password-stdin': 'boolean',
  '--mfa': 'string',
  '--approval': 'string',
  '--identity-verification': 'string',
  '--admin-allowed-addresses': 'string',
  '--edge': 'string',
  '--waf-policy-id': 'string',
  '--gcp-project': 'string',
  '--azure-subscription': 'string',
  '--domain': 'string',
  '--certificate-arn': 'string',
  '--public-url': 'string',
  '--oidc-issuer': 'string',
  '--oidc-client-id': 'string',
  '--oidc-allowed-domains': 'string',
  '--oidc-client-secret-stdin': 'boolean',
  '--password-sign-in': 'string',
  '--push-fcm-project': 'string',
  '--push-wif-audience': 'string',
  '--push-wif-service-account': 'string',
  '--push-azure-token-audience': 'string',
  '--out': 'string',
  '--rotate-client-keys': 'boolean',
  '--reset-admin': 'boolean',
  '--dry-run': 'boolean',
  '--non-interactive': 'boolean',
  '--lang': 'string',
  '--help': 'boolean',
}

export class InputError extends Error {
  override readonly name = 'InputError'
}

export interface CollectContext {
  readonly io: CliIo
  readonly messages: InitMessages
  readonly lang: 'en' | 'ja'
  readonly strings: ReadonlyMap<string, string>
  readonly interactive: boolean
  readonly stored: EnvironmentRecord | null
  readonly review: boolean
  readonly resetAdmin: boolean
}

interface Field<T> {
  readonly flag: string
  readonly check: (text: string) => Checked<T>
  readonly storedValue: T | undefined
  readonly fallback: T | undefined
  readonly ask: ((initial: T | undefined) => Promise<T>) | null
}

function fromFlag<T>(
  context: CollectContext,
  flag: string,
  check: (text: string) => Checked<T>,
): T | undefined {
  const text = context.strings.get(flag)
  if (text === undefined) return undefined
  const checked = check(text)
  if (!checked.ok) {
    throw new InputError(context.messages.invalidValue(flag, problemText(context.lang, checked.problem)))
  }
  return checked.value
}

async function resolve<T>(context: CollectContext, field: Field<T>): Promise<T> {
  const flagged = fromFlag(context, field.flag, field.check)
  if (flagged !== undefined) return flagged
  if (field.storedValue !== undefined && !context.review) return field.storedValue
  const initial = field.storedValue ?? field.fallback
  if (context.interactive && field.ask !== null) return field.ask(initial)
  if (initial !== undefined) return initial
  throw new InputError(context.messages.missingFlag(field.flag))
}

function rejectFlag(context: CollectContext, flag: string, clouds: string): void {
  if (context.strings.has(flag)) throw new InputError(context.messages.notApplicable(flag, clouds))
}

function validator<T>(context: CollectContext, check: (text: string) => Checked<T>) {
  return (text: string): string | undefined => {
    const checked = check(text)
    return checked.ok ? undefined : problemText(context.lang, checked.problem)
  }
}

async function askText<T>(
  context: CollectContext,
  message: string,
  check: (text: string) => Checked<T>,
  initial: string,
): Promise<T> {
  const answer = await context.io.prompts.text({
    message,
    initialValue: initial,
    validate: validator(context, check),
  })
  const checked = check(answer)
  if (!checked.ok) throw new InputError(problemText(context.lang, checked.problem))
  return checked.value
}

function optionsOf<V extends string>(
  values: readonly V[],
  hints: Partial<Record<V, string>> = {},
): PromptOption<V>[] {
  return values.map((value) => {
    const hint = hints[value]
    return hint === undefined ? { value, label: value } : { value, label: value, hint }
  })
}

function askSelect<V extends string>(
  context: CollectContext,
  message: string,
  values: readonly V[],
  hints?: Partial<Record<V, string>>,
) {
  return async (initial: V | undefined): Promise<V> =>
    context.io.prompts.select({
      message,
      options: optionsOf(values, hints),
      ...(initial === undefined ? {} : { initialValue: initial }),
    })
}

function optionalText(check: (text: string) => Checked<string>): (text: string) => Checked<string | null> {
  return (text) => (text.trim() === '' ? { ok: true, value: null } : check(text.trim()))
}

function nonEmptyList<T extends readonly unknown[]>(check: (text: string) => Checked<T>) {
  return (text: string): Checked<T> => {
    const checked = check(text)
    if (checked.ok && checked.value.length === 0) return { ok: false, problem: 'list_too_short' }
    return checked
  }
}

function requireSame<T>(context: CollectContext, flag: string, value: T, stored: T | undefined): T {
  if (stored === undefined || context.stored === null || value === stored) return value
  throw new InputError(context.messages.immutable(flag, String(stored)))
}

export async function collectEnv(context: Omit<CollectContext, 'stored' | 'review'>): Promise<string> {
  const flagged = fromFlag({ ...context, stored: null, review: false }, '--env', checkEnv)
  if (flagged !== undefined) return flagged
  if (!context.interactive) throw new InputError(context.messages.missingFlag('--env'))
  return askText({ ...context, stored: null, review: false }, context.messages.promptEnv, checkEnv, '')
}

async function collectCloudBasics(context: CollectContext, env: string) {
  const stored = context.stored?.answers
  const m = context.messages
  const cloud = requireSame(
    context,
    '--cloud',
    await resolve<Cloud>(context, {
      flag: '--cloud',
      check: checkCloud,
      storedValue: stored?.cloud,
      fallback: undefined,
      ask: askSelect(context, m.promptCloud, CLOUDS),
    }),
    stored?.cloud,
  )
  const kind = await resolve<EnvKind>(context, {
    flag: '--kind',
    check: checkKind,
    storedValue: stored?.kind,
    fallback: suggestKind(env),
    ask: askSelect(context, m.promptKind, ENV_KINDS),
  })
  if (cloud === 'local') {
    rejectFlag(context, '--region', 'aws, gcp, azure')
    rejectFlag(context, '--project', 'aws, gcp, azure')
  }
  const project = requireSame(
    context,
    '--project',
    await resolve<string>(context, {
      flag: '--project',
      check: checkProject,
      storedValue: stored?.project,
      fallback: DEFAULT_PROJECT,
      ask:
        cloud === 'local'
          ? null
          : (initial) => askText(context, m.promptProject, checkProject, initial ?? ''),
    }),
    stored?.project,
  )
  const region =
    cloud === 'local'
      ? null
      : requireSame(
          context,
          '--region',
          await resolve<string>(context, {
            flag: '--region',
            check: (text) => checkRegion(cloud, text),
            storedValue: stored?.region ?? undefined,
            fallback: defaultRegion(cloud) ?? undefined,
            ask: (initial) =>
              askText(context, m.promptRegion, (text) => checkRegion(cloud, text), initial ?? ''),
          }),
          stored?.region ?? undefined,
        )
  return { cloud, kind, project, region }
}

async function collectLocalPublicUrl(context: CollectContext, cloud: Cloud): Promise<string | null> {
  if (cloud !== 'local') return null
  return resolve<string>(context, {
    flag: '--public-url',
    check: (text) => checkPublicUrl(text, cloud),
    storedValue: context.stored?.answers.publicUrl ?? undefined,
    fallback: LOCAL_PUBLIC_URL,
    ask: null,
  })
}

async function collectClients(context: CollectContext, cloud: Cloud, publicUrl: string | null) {
  const stored = context.stored?.answers
  const m = context.messages
  const relaxed = localRelaxed(cloud, publicUrl)
  const clients = await resolve<Client[]>(context, {
    flag: '--clients',
    check: checkClients,
    storedValue: stored === undefined ? undefined : [...stored.clients],
    fallback: undefined,
    ask: async (initial) =>
      context.io.prompts.multiselect({
        message: m.promptClients,
        options: optionsOf(CLIENT_ORDER),
        ...(initial === undefined ? {} : { initialValues: initial }),
        required: true,
      }),
  })
  if (clients.length === 0)
    throw new InputError(m.invalidValue('--clients', problemText(context.lang, 'clients_empty')))
  const originCheck = (text: string) => checkOriginList(text, relaxed)
  const web = clients.includes('web')
  const allowedOrigins = await resolve<string[]>(context, {
    flag: '--allowed-origins',
    check: originCheck,
    storedValue: stored === undefined ? undefined : [...stored.allowedOrigins],
    fallback: web ? undefined : [],
    ask: web
      ? (initial) =>
          askText(
            context,
            `${m.promptAllowedOrigins} (${m.listHint})`,
            nonEmptyList(originCheck),
            (initial ?? []).join(','),
          )
      : null,
  })
  if (web && allowedOrigins.length === 0) throw new InputError(m.allowedOriginsRequired)
  const apps = hasAppClient(clients)
  const linkSchemes = await resolve<string[]>(context, {
    flag: '--link-schemes',
    check: checkLinkSchemeList,
    storedValue: stored === undefined ? undefined : [...stored.linkSchemes],
    fallback: [],
    ask: apps
      ? (initial) =>
          askText(
            context,
            `${m.promptLinkSchemes} (${m.listHint}, ${m.optionalHint})`,
            checkLinkSchemeList,
            (initial ?? []).join(','),
          )
      : null,
  })
  const assetOrigins = await resolve<string[]>(context, {
    flag: '--asset-origins',
    check: originCheck,
    storedValue: stored === undefined ? undefined : [...stored.assetOrigins],
    fallback: [],
    ask: (initial) =>
      askText(
        context,
        `${m.promptAssetOrigins} (${m.listHint}, ${m.optionalHint})`,
        originCheck,
        (initial ?? []).join(','),
      ),
  })
  return { clients, allowedOrigins, linkSchemes, assetOrigins }
}

async function collectOperators(context: CollectContext, cloud: Cloud) {
  const stored = context.stored?.answers
  const m = context.messages
  const systemZone = checkTimezone(context.io.systemTimezone())
  const timezone = requireSame(
    context,
    '--timezone',
    await resolve<string>(context, {
      flag: '--timezone',
      check: checkTimezone,
      storedValue: stored?.timezone,
      fallback: systemZone.ok ? systemZone.value : 'UTC',
      ask: (initial) => askText(context, m.promptTimezone, checkTimezone, initial ?? ''),
    }),
    stored?.timezone,
  )
  const adminEmail = context.resetAdmin
    ? (stored?.adminEmail ?? '')
    : await resolve<string>(context, {
        flag: '--admin-email',
        check: checkEmail,
        storedValue: stored?.adminEmail,
        fallback: undefined,
        ask: (initial) => askText(context, m.promptAdminEmail, checkEmail, initial ?? ''),
      })
  const mfa = await resolve<MfaMode>(context, {
    flag: '--mfa',
    check: checkMfa,
    storedValue: stored?.mfa,
    fallback: defaultMfa(cloud),
    ask: askSelect<MfaMode>(context, m.promptMfa, ['required', 'optional']),
  })
  const approval = await resolve<ApprovalSetting>(context, {
    flag: '--approval',
    check: checkApproval,
    storedValue: stored?.approval,
    fallback: defaultApproval(cloud),
    ask: askSelect<ApprovalSetting>(context, m.promptApproval, ['required', 'off']),
  })
  const identityVerification = await resolve<IdentityVerification>(context, {
    flag: '--identity-verification',
    check: checkIdentityVerification,
    storedValue: stored?.identityVerification,
    fallback: 'required',
    ask: askSelect<IdentityVerification>(context, m.promptIdentity, ['required', 'unverified']),
  })
  return { timezone, adminEmail, mfa, approval, identityVerification }
}

async function collectAdminAddresses(context: CollectContext, kind: EnvKind): Promise<string[]> {
  const m = context.messages
  const required = kind === 'production'
  const stored = context.stored?.answers.adminAllowedAddresses
  const usable = stored !== undefined && (stored.length > 0 || !required)
  const check = required ? nonEmptyList(checkAddressRangeList) : checkAddressRangeList
  const ranges = await resolve<string[]>(context, {
    flag: '--admin-allowed-addresses',
    check: checkAddressRangeList,
    storedValue: usable ? [...stored] : undefined,
    fallback: [],
    ask: (initial) =>
      askText(
        context,
        `${required ? m.promptAdminAddressesRequired : m.promptAdminAddresses} (${m.adminAddressesHint}${required ? '' : `, ${m.optionalHint}`})`,
        check,
        (initial ?? []).join(','),
      ),
  })
  if (required && ranges.length === 0) throw new InputError(m.adminAddressesRequired)
  return ranges
}

async function collectEdge(context: CollectContext, cloud: Cloud, kind: EnvKind): Promise<OnOff | null> {
  if (cloud !== 'gcp' && cloud !== 'azure') {
    rejectFlag(context, '--edge', 'gcp, azure')
    return null
  }
  return resolve<OnOff>(context, {
    flag: '--edge',
    check: checkOnOff,
    storedValue: context.stored?.answers.edge ?? undefined,
    fallback: defaultEdge(cloud, kind) ?? 'off',
    ask: askSelect<OnOff>(context, context.messages.promptEdge, ['on', 'off'], {
      on: context.messages.edgeHint,
    }),
  })
}

async function collectWafPolicy(
  context: CollectContext,
  cloud: Cloud,
  edge: OnOff | null,
): Promise<string | null> {
  if (cloud === 'local') {
    rejectFlag(context, '--waf-policy-id', 'aws, gcp, azure')
    return null
  }
  const check = optionalText((text) => checkWafPolicyId(text, cloud))
  const policy = await resolve<string | null>(context, {
    flag: '--waf-policy-id',
    check,
    storedValue: context.stored?.answers.wafPolicyId ?? undefined,
    fallback: null,
    ask: null,
  })
  if (policy !== null && cloud !== 'aws' && edge !== 'on')
    throw new InputError(context.messages.wafPolicyRequiresEdge)
  return policy
}

async function collectAccount(context: CollectContext, cloud: Cloud) {
  const stored = context.stored?.answers
  const m = context.messages
  if (cloud !== 'gcp') rejectFlag(context, '--gcp-project', 'gcp')
  if (cloud !== 'azure') rejectFlag(context, '--azure-subscription', 'azure')
  const gcpProject =
    cloud === 'gcp'
      ? requireSame(
          context,
          '--gcp-project',
          await resolve<string>(context, {
            flag: '--gcp-project',
            check: checkGcpProject,
            storedValue: stored?.gcpProject ?? undefined,
            fallback: undefined,
            ask: (initial) => askText(context, m.promptGcpProject, checkGcpProject, initial ?? ''),
          }),
          stored?.gcpProject ?? undefined,
        )
      : null
  const azureSubscription =
    cloud === 'azure'
      ? requireSame(
          context,
          '--azure-subscription',
          await resolve<string>(context, {
            flag: '--azure-subscription',
            check: checkSubscription,
            storedValue: stored?.azureSubscription ?? undefined,
            fallback: undefined,
            ask: (initial) => askText(context, m.promptAzureSubscription, checkSubscription, initial ?? ''),
          }),
          stored?.azureSubscription ?? undefined,
        )
      : null
  return { gcpProject, azureSubscription }
}

function domainRequired(cloud: Cloud, kind: EnvKind, edge: OnOff | null): boolean {
  return (cloud === 'aws' && kind === 'production') || (cloud === 'gcp' && edge === 'on')
}

async function collectDomain(context: CollectContext, cloud: Cloud, kind: EnvKind, edge: OnOff | null) {
  const stored = context.stored?.answers
  const m = context.messages
  if (cloud === 'local') {
    rejectFlag(context, '--domain', 'aws, gcp, azure')
    rejectFlag(context, '--certificate-arn', 'aws')
    return { domain: null, certificateArn: null }
  }
  if (cloud !== 'aws') rejectFlag(context, '--certificate-arn', 'aws')
  const required = domainRequired(cloud, kind, edge)
  const domainCheck = required ? checkDomain : optionalText(checkDomain)
  const domain = await resolve<string | null>(context, {
    flag: '--domain',
    check: domainCheck,
    storedValue: stored === undefined ? undefined : stored.domain,
    fallback: required ? undefined : null,
    ask: (initial) =>
      askText(context, required ? m.promptDomainRequired : m.promptDomain, domainCheck, initial ?? ''),
  })
  if (domain === null && required) {
    throw new InputError(cloud === 'aws' ? m.domainRequiredAws : m.domainRequiredGcpEdge)
  }
  if (cloud === 'azure' && domain !== null && edge !== 'on') throw new InputError(m.domainRequiresAzureEdge)
  if (cloud !== 'aws') return { domain, certificateArn: null }
  if (domain === null) {
    if (context.strings.has('--certificate-arn')) throw new InputError(m.certificateWithoutDomain)
    return { domain, certificateArn: null }
  }
  const storedArn = stored?.certificateArn ?? undefined
  if (!context.strings.has('--certificate-arn') && storedArn === undefined && !context.interactive) {
    throw new InputError(m.certificateRequired)
  }
  const certificateArn = await resolve<string>(context, {
    flag: '--certificate-arn',
    check: checkCertificateArn,
    storedValue: storedArn,
    fallback: undefined,
    ask: (initial) => askText(context, m.promptCertificate, checkCertificateArn, initial ?? ''),
  })
  return { domain, certificateArn }
}

async function collectCloudPublicUrl(
  context: CollectContext,
  cloud: Cloud,
  domain: string | null,
): Promise<string | null> {
  const m = context.messages
  const expected = domain === null ? null : `https://${domain}`
  const check = optionalText((text) => checkPublicUrl(text, cloud))
  const storedUrl = context.stored?.answers.publicUrl
  const publicUrl = await resolve<string | null>(context, {
    flag: '--public-url',
    check,
    storedValue: storedUrl === null || storedUrl === undefined ? undefined : storedUrl,
    fallback: expected,
    ask: expected === null ? (initial) => askText(context, m.promptPublicUrl, check, initial ?? '') : null,
  })
  if (expected !== null && publicUrl !== null && publicUrl !== expected) {
    throw new InputError(m.publicUrlDomainMismatch(expected))
  }
  return publicUrl ?? expected
}

function recheckOrigins(
  context: CollectContext,
  cloud: Cloud,
  publicUrl: string | null,
  origins: readonly string[],
  flag: string,
): void {
  const checked = checkOrigins(origins, localRelaxed(cloud, publicUrl))
  if (!checked.ok) {
    throw new InputError(context.messages.invalidValue(flag, problemText(context.lang, checked.problem)))
  }
}

interface SingleSignOnAnswers {
  readonly oidcIssuer: string | null
  readonly oidcClientId: string | null
  readonly oidcAllowedDomains: readonly string[]
  readonly passwordSignIn: OnOff
}

// SEC-27, SEC-28: never asked; an empty --oidc-issuer removes single sign-on with its client id and domains.
async function collectSingleSignOn(context: CollectContext, cloud: Cloud): Promise<SingleSignOnAnswers> {
  const m = context.messages
  const stored = context.stored?.answers
  const issuer = await resolve<string | null>(context, {
    flag: '--oidc-issuer',
    check: optionalText((text) => checkOidcIssuer(text, cloud)),
    storedValue: stored?.oidcIssuer ?? undefined,
    fallback: null,
    ask: null,
  })
  const removed = context.strings.get('--oidc-issuer')?.trim() === ''
  const clientId = removed
    ? null
    : await resolve<string | null>(context, {
        flag: '--oidc-client-id',
        check: optionalText(checkOidcClientId),
        storedValue: stored?.oidcClientId ?? undefined,
        fallback: null,
        ask: null,
      })
  if ((issuer === null) !== (clientId === null)) throw new InputError(m.singleSignOnIncomplete)
  const domains = removed
    ? []
    : await resolve<string[]>(context, {
        flag: '--oidc-allowed-domains',
        check: checkDomainList,
        storedValue: stored === undefined ? undefined : [...stored.oidcAllowedDomains],
        fallback: [],
        ask: null,
      })
  if (issuer === null && domains.length > 0) throw new InputError(m.allowedDomainsNeedSingleSignOn)
  const passwordSignIn = await resolve<OnOff>(context, {
    flag: '--password-sign-in',
    check: checkOnOff,
    storedValue: stored?.passwordSignIn,
    fallback: 'on',
    ask: null,
  })
  if (passwordSignIn === 'off' && issuer === null) throw new InputError(m.passwordSignInNeedsSingleSignOn)
  return { oidcIssuer: issuer, oidcClientId: clientId, oidcAllowedDomains: domains, passwordSignIn }
}

interface PushAnswers {
  readonly pushFcmProject: string | null
  readonly pushWifAudience: string | null
  readonly pushWifServiceAccount: string | null
  readonly pushAzureTokenAudience: string | null
}

const NO_PUSH: PushAnswers = {
  pushFcmProject: null,
  pushWifAudience: null,
  pushWifServiceAccount: null,
  pushAzureTokenAudience: null,
}

const PUSH_DETAIL_FLAGS = ['--push-wif-audience', '--push-wif-service-account', '--push-azure-token-audience']

interface PushTarget {
  readonly cloud: Cloud
  readonly env: string
  readonly project: string
  readonly clients: readonly Client[]
}

function rejectPushFlags(context: CollectContext, cloud: Cloud): void {
  if (cloud !== 'aws' && cloud !== 'azure') {
    rejectFlag(context, '--push-wif-audience', 'aws, azure')
    rejectFlag(context, '--push-wif-service-account', 'aws, azure')
  }
  if (cloud !== 'azure') rejectFlag(context, '--push-azure-token-audience', 'azure')
}

async function collectPushProject(context: CollectContext, apps: boolean): Promise<string | null> {
  const m = context.messages
  const check = optionalText(checkFcmProject)
  if (!apps) {
    const flagged = fromFlag(context, '--push-fcm-project', check)
    if (flagged !== undefined && flagged !== null) throw new InputError(m.pushNeedsAppClient)
    return null
  }
  return resolve<string | null>(context, {
    flag: '--push-fcm-project',
    check,
    storedValue: context.stored === null ? undefined : context.stored.answers.pushFcmProject,
    fallback: null,
    ask: async (initial) => {
      const wanted = await context.io.prompts.confirm({
        message: m.promptPush,
        initialValue: initial !== null,
      })
      if (!wanted) return null
      return askText(context, m.promptPushProject, checkFcmProject, initial ?? '')
    },
  })
}

async function collectPushAudience(context: CollectContext): Promise<string | null> {
  const m = context.messages
  const stored = context.stored?.answers
  const check = optionalText(checkWifAudience)
  return resolve<string | null>(context, {
    flag: '--push-wif-audience',
    check,
    storedValue: stored === undefined || stored.pushFcmProject === null ? undefined : stored.pushWifAudience,
    fallback: null,
    ask: (initial) =>
      askText(context, `${m.promptPushAudience} (${m.pushAudienceHint})`, check, initial ?? ''),
  })
}

async function collectPush(context: CollectContext, target: PushTarget): Promise<PushAnswers> {
  const m = context.messages
  const stored = context.stored?.answers
  rejectPushFlags(context, target.cloud)
  const pushFcmProject = await collectPushProject(context, hasAppClient(target.clients))
  if (pushFcmProject === null) {
    const detailed = PUSH_DETAIL_FLAGS.some((flag) => (context.strings.get(flag)?.trim() ?? '') !== '')
    if (detailed) throw new InputError(m.pushNeedsProject)
    return NO_PUSH
  }
  if (target.cloud !== 'aws' && target.cloud !== 'azure') return { ...NO_PUSH, pushFcmProject }
  const pushWifAudience = await collectPushAudience(context)
  const pushWifServiceAccount = await resolve<string | null>(context, {
    flag: '--push-wif-service-account',
    check: optionalText(checkWifServiceAccount),
    storedValue: stored?.pushWifServiceAccount ?? undefined,
    fallback: null,
    ask: null,
  })
  const pushAzureTokenAudience =
    target.cloud === 'azure'
      ? await resolve<string>(context, {
          flag: '--push-azure-token-audience',
          check: checkTokenAudience,
          storedValue: stored?.pushAzureTokenAudience ?? undefined,
          fallback: defaultPushTokenAudience(target.project, target.env),
          ask: (initial) => askText(context, m.promptPushTokenAudience, checkTokenAudience, initial ?? ''),
        })
      : null
  return { pushFcmProject, pushWifAudience, pushWifServiceAccount, pushAzureTokenAudience }
}

export async function collectAnswers(context: CollectContext, env: string): Promise<Answers> {
  const basics = await collectCloudBasics(context, env)
  const localUrl = await collectLocalPublicUrl(context, basics.cloud)
  const clients = await collectClients(context, basics.cloud, localUrl)
  const operators = await collectOperators(context, basics.cloud)
  const adminAllowedAddresses = await collectAdminAddresses(context, basics.kind)
  const edge = await collectEdge(context, basics.cloud, basics.kind)
  const wafPolicyId = await collectWafPolicy(context, basics.cloud, edge)
  const account = await collectAccount(context, basics.cloud)
  const domain = await collectDomain(context, basics.cloud, basics.kind, edge)
  const publicUrl =
    basics.cloud === 'local' ? localUrl : await collectCloudPublicUrl(context, basics.cloud, domain.domain)
  recheckOrigins(context, basics.cloud, publicUrl, clients.allowedOrigins, '--allowed-origins')
  recheckOrigins(context, basics.cloud, publicUrl, clients.assetOrigins, '--asset-origins')
  const singleSignOn = await collectSingleSignOn(context, basics.cloud)
  const push = await collectPush(context, { ...basics, env, clients: clients.clients })
  return {
    ...basics,
    env,
    ...clients,
    ...operators,
    adminAllowedAddresses,
    edge,
    wafPolicyId,
    ...account,
    ...domain,
    publicUrl,
    recoveryOwnerEmail: context.stored?.answers.recoveryOwnerEmail ?? null,
    ...singleSignOn,
    ...push,
  }
}
