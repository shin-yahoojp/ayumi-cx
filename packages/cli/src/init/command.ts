import { sha256Hex } from '@ayumi-cx/core'
import type { Client } from '@ayumi-cx/core'
import { hashPassword, isPasswordHash } from '@ayumi-cx/core/node'
import { helpRequested, parseArgs } from '../io/args.js'
import { chooseLang } from '../io/lang.js'
import type { Lang } from '../io/lang.js'
import { argsProblem } from '../io/messages.js'
import { PathError, ensureDirectory, readInside, resolveRoot, writeInside } from '../io/paths.js'
import { CancelledError, EXIT_INVALID, EXIT_SUCCESS } from '../io/types.js'
import type { CliIo } from '../io/types.js'
import { INIT_FLAGS, InputError, collectAnswers, collectEnv } from './collect.js'
import type { CollectContext } from './collect.js'
import { initMessages, problemText } from './messages.js'
import type { InitMessages } from './messages.js'
import {
  DEFAULT_SECRET_VERSIONS,
  SECRET_VERSION_NAMES,
  defaultTuning,
  envFileName,
  environmentDirectory,
  platformsOf,
} from './model.js'
import type {
  Answers,
  ClientKeys,
  EnvironmentRecord,
  LocalSecrets,
  SecretVersionName,
  SecretVersions,
  StoredSecrets,
  Tuning,
} from './model.js'
import { nextSteps } from './next-steps.js'
import { clientFiles, cloudEnvEntries, localEnvEntries, parseWebManifest, renderTfvars } from './render.js'
import type { EnvSecrets } from './render.js'
import { generatePassword, resolveClientKeys, resolveLocalSecrets } from './secrets.js'
import {
  MAX_ENV_FILE_BYTES,
  MAX_RECORD_BYTES,
  RecordError,
  parseEnvFile,
  parseRecord,
  firstUnreadableLine,
  readStoredSecrets,
  readTfvarsSecretVersions,
  renderEnvFile,
  renderRecord,
} from './store.js'
import { checkEmail, checkOidcClientSecret, checkPassword } from './validate.js'
import type { Checked } from './validate.js'

const SECRET_MODE = 0o600
const PUBLIC_MODE = 0o644
const PRIVATE_DIRECTORY = 0o700
const SHARED_DIRECTORY = 0o755
const MAX_STDIN_BYTES = 4096
const INITIAL_PASSWORD_FILE = 'initial-password.txt'
const RECORD_FILE = 'ayumi.json'

interface PlannedFile {
  readonly path: string
  readonly content: string
  readonly mode: number
  readonly secret: boolean
  readonly recorded: boolean
}

interface Session {
  readonly io: CliIo
  readonly lang: Lang
  readonly messages: InitMessages
  readonly strings: ReadonlyMap<string, string>
  readonly switches: ReadonlySet<string>
  readonly interactive: boolean
  readonly notices: string[]
}

interface PasswordResult {
  readonly hash: string
  readonly generated: string | null
}

function stripNewline(text: string): string {
  if (text.endsWith('\r\n')) return text.slice(0, -2)
  if (text.endsWith('\n')) return text.slice(0, -1)
  return text
}

function requireValid<T>(session: Session, label: string, checked: Checked<T>): T {
  if (!checked.ok)
    throw new InputError(session.messages.invalidValue(label, problemText(session.lang, checked.problem)))
  return checked.value
}

async function promptPassword(session: Session, message: string, email: string): Promise<string> {
  const validate = (value: string) => {
    const checked = checkPassword(value, email)
    return checked.ok ? undefined : problemText(session.lang, checked.problem)
  }
  for (;;) {
    const first = await session.io.prompts.password({ message, validate })
    const second = await session.io.prompts.password({ message: session.messages.promptPasswordAgain })
    if (first === second) return requireValid(session, message, checkPassword(first, email))
    session.io.err(problemText(session.lang, 'passwords_differ'))
  }
}

async function obtainPassword(session: Session, message: string, email: string): Promise<PasswordResult> {
  if (session.switches.has('--admin-password-stdin')) {
    const text = stripNewline(await session.io.readStdin(MAX_STDIN_BYTES))
    if (text === '') throw new InputError(session.messages.stdinPasswordMissing)
    const password = requireValid(session, '--admin-password-stdin', checkPassword(text, email))
    return { hash: await hashPassword(password), generated: null }
  }
  if (session.interactive) {
    const password = await promptPassword(session, message, email)
    return { hash: await hashPassword(password), generated: null }
  }
  const generated = generatePassword((length) => session.io.randomBytes(length), email)
  return { hash: await hashPassword(generated), generated }
}

async function recoveryEmail(session: Session, stored: EnvironmentRecord): Promise<string> {
  const flagged = session.strings.get('--admin-email')
  if (flagged !== undefined) return requireValid(session, '--admin-email', checkEmail(flagged))
  if (session.interactive) {
    const answer = await session.io.prompts.text({
      message: session.messages.promptRecoveryEmail,
      initialValue: stored.answers.recoveryOwnerEmail ?? '',
      validate: (value) => {
        const checked = checkEmail(value)
        return checked.ok ? undefined : problemText(session.lang, checked.problem)
      },
    })
    return requireValid(session, session.messages.promptRecoveryEmail, checkEmail(answer))
  }
  throw new InputError(session.messages.missingFlag('--admin-email'))
}

function checkModes(session: Session): void {
  const m = session.messages
  if (session.interactive && !session.io.interactive) throw new InputError(m.needsTerminal)
  if (session.interactive && session.switches.has('--admin-password-stdin')) {
    throw new InputError(m.stdinNeedsNonInteractive)
  }
  if (!session.switches.has('--oidc-client-secret-stdin')) return
  if (session.switches.has('--admin-password-stdin')) throw new InputError(m.secretStdinConflict)
  if (session.interactive) throw new InputError(m.clientSecretStdinNeedsNonInteractive)
}

// SEC-44: the client secret comes from standard input or a hidden prompt, never from a flag value.
async function obtainClientSecret(
  session: Session,
  answers: Answers,
  storedSecret: string | null,
): Promise<string | null> {
  const m = session.messages
  const fromStdin = session.switches.has('--oidc-client-secret-stdin')
  if (answers.oidcIssuer === null) {
    if (fromStdin) throw new InputError(m.clientSecretStdinNeedsIssuer)
    return null
  }
  if (fromStdin) {
    const text = stripNewline(await session.io.readStdin(MAX_STDIN_BYTES))
    if (text === '') throw new InputError(m.clientSecretMissing)
    return requireValid(session, '--oidc-client-secret-stdin', checkOidcClientSecret(text))
  }
  if (storedSecret !== null) return storedSecret
  if (!session.interactive) throw new InputError(m.clientSecretMissing)
  const answer = await session.io.prompts.password({
    message: m.promptClientSecret,
    validate: (value) => {
      const checked = checkOidcClientSecret(value)
      return checked.ok ? undefined : problemText(session.lang, checked.problem)
    },
  })
  return requireValid(session, m.promptClientSecret, checkOidcClientSecret(answer))
}

async function readRecord(io: CliIo, root: string, env: string): Promise<EnvironmentRecord | null> {
  const path = `${environmentDirectory(env)}/${RECORD_FILE}`
  const content = await readInside(io.fs, root, path, MAX_RECORD_BYTES)
  return content === null ? null : parseRecord(content, env)
}

async function readSecrets(
  session: Session,
  root: string,
  env: string,
  local: boolean,
): Promise<StoredSecrets> {
  const path = `${environmentDirectory(env)}/${envFileName(env)}`
  let content: string | null
  try {
    content = await readInside(session.io.fs, root, path, MAX_ENV_FILE_BYTES)
  } catch (error) {
    if (error instanceof PathError) throw error
    throw new InputError(session.messages.envFileUnreadable(path))
  }
  if (content === null)
    return {
      adminPasswordHash: null,
      recoveryPasswordHash: null,
      oidcClientSecret: null,
      local: {},
      names: [],
      invalid: [],
    }
  const unreadable = firstUnreadableLine(content)
  if (unreadable !== null) throw new InputError(session.messages.envLineUnreadable(path, unreadable))
  const stored = readStoredSecrets(parseEnvFile(content), local, isPasswordHash)
  const invalid = stored.invalid[0]
  if (invalid !== undefined) throw new InputError(session.messages.envValueUnreadable(path, invalid))
  return stored
}

interface Prepared {
  readonly answers: Answers
  readonly record: EnvironmentRecord
  readonly files: PlannedFile[]
  readonly changes: string[]
  readonly generatedPassword: boolean
}

function describe(value: Answers[keyof Answers]): string {
  if (value === null) return '-'
  if (typeof value === 'string') return value
  return value.length === 0 ? '-' : value.join(',')
}

function answerChanges(session: Session, before: Answers, after: Answers): string[] {
  const lines: string[] = []
  for (const key of Object.keys(after) as (keyof Answers)[]) {
    const previous = describe(before[key])
    const next = describe(after[key])
    if (previous !== next) lines.push(session.messages.change(key, previous, next))
  }
  return lines
}

async function digestFiles(files: readonly PlannedFile[], env: string): Promise<Record<string, string>> {
  const prefix = `${environmentDirectory(env)}/`
  const digests: Record<string, string> = {}
  for (const file of files) {
    if (file.recorded) digests[file.path.slice(prefix.length)] = await sha256Hex(file.content)
  }
  return digests
}

async function clientPlans(session: Session, answers: Answers, keys: ClientKeys): Promise<PlannedFile[]> {
  const release = parseWebManifest(await session.io.readAsset('web/manifest.json'))
  const directory = environmentDirectory(answers.env)
  const planned: PlannedFile[] = []
  for (const plan of clientFiles(answers.clients, keys, answers.publicUrl, release)) {
    const content =
      plan.source.kind === 'asset' ? await session.io.readAsset(plan.source.asset) : plan.source.text
    planned.push({
      path: `${directory}/${plan.path}`,
      content,
      mode: PUBLIC_MODE,
      secret: false,
      recorded: true,
    })
  }
  return planned
}

function envPlan(answers: Answers, tuning: Tuning, keys: ClientKeys, secrets: EnvSecrets): PlannedFile {
  const entries =
    answers.cloud === 'local'
      ? localEnvEntries(answers, tuning, keys, secrets, answers.publicUrl ?? '')
      : cloudEnvEntries(secrets, answers.recoveryOwnerEmail)
  return {
    path: `${environmentDirectory(answers.env)}/${envFileName(answers.env)}`,
    content: renderEnvFile(entries),
    mode: SECRET_MODE,
    secret: true,
    recorded: false,
  }
}

interface GeneratedPassword {
  readonly email: string
  readonly password: string
}

interface SecretsOutcome {
  readonly env: EnvSecrets
  readonly generatedPasswords: readonly GeneratedPassword[]
  readonly recoveryOwnerEmail: string | null
}

async function resolveSecrets(
  session: Session,
  answers: Answers,
  stored: EnvironmentRecord | null,
  storedSecrets: StoredSecrets,
): Promise<SecretsOutcome> {
  const m = session.messages
  const resetAdmin = session.switches.has('--reset-admin')
  const storedHash = storedSecrets.adminPasswordHash
  let adminPasswordHash: string
  const generatedPasswords: GeneratedPassword[] = []
  if (storedHash === null || (!resetAdmin && session.switches.has('--admin-password-stdin'))) {
    if (stored !== null && storedHash === null) session.notices.push(m.passwordHashMissing)
    const result = await obtainPassword(session, m.promptPassword, answers.adminEmail)
    adminPasswordHash = result.hash
    if (result.generated !== null)
      generatedPasswords.push({ email: answers.adminEmail, password: result.generated })
  } else {
    adminPasswordHash = storedHash
  }
  let recoveryOwnerEmail = answers.recoveryOwnerEmail
  let recoveryPasswordHash = storedSecrets.recoveryPasswordHash
  if (resetAdmin && stored !== null) {
    recoveryOwnerEmail = await recoveryEmail(session, stored)
    const result = await obtainPassword(session, m.promptRecoveryPassword, recoveryOwnerEmail)
    recoveryPasswordHash = result.hash
    if (result.generated !== null)
      generatedPasswords.push({ email: recoveryOwnerEmail, password: result.generated })
    session.notices.push(m.recoverySet(recoveryOwnerEmail))
  } else if (recoveryOwnerEmail !== null && recoveryPasswordHash === null) {
    session.notices.push(m.recoveryDropped)
    recoveryOwnerEmail = null
  }
  let local: LocalSecrets | null = null
  if (answers.cloud === 'local') {
    const resolved = resolveLocalSecrets(storedSecrets.local, (length) => session.io.randomBytes(length))
    local = resolved.secrets
    if (stored !== null && resolved.generated.includes('master')) session.notices.push(m.masterSecretMissing)
    if (stored !== null && resolved.generated.length > 0)
      session.notices.push(m.secretsGenerated(resolved.generated.join(', ')))
  }
  const oidcClientSecret = await obtainClientSecret(session, answers, storedSecrets.oidcClientSecret)
  return {
    env: {
      adminPasswordHash,
      recoveryPasswordHash: recoveryOwnerEmail === null ? null : recoveryPasswordHash,
      oidcClientSecret,
      local,
    },
    generatedPasswords,
    recoveryOwnerEmail,
  }
}

async function knownSecretVersions(
  session: Session,
  root: string,
  answers: Answers,
  stored: EnvironmentRecord | null,
): Promise<SecretVersions> {
  const versions = { ...(stored?.secretVersions ?? DEFAULT_SECRET_VERSIONS) }
  if (answers.cloud === 'local') return versions
  const path = `${environmentDirectory(answers.env)}/${answers.cloud}.tfvars`
  const content = await readInside(session.io.fs, root, path, MAX_RECORD_BYTES).catch((error: unknown) => {
    if (error instanceof PathError) throw error
    return null
  })
  if (content === null) return versions
  const written = readTfvarsSecretVersions(content)
  for (const name of SECRET_VERSION_NAMES) versions[name] = Math.max(versions[name], written[name] ?? 1)
  return versions
}

// A write-only secret is rewritten only when its version changes, so a changed hash of a
// deployed environment must raise its version or it never reaches the secret store.
function raiseSecretVersions(
  session: Session,
  versions: SecretVersions,
  storedSecrets: StoredSecrets,
  next: EnvSecrets,
  changes: string[],
): SecretVersions {
  const raised: Record<SecretVersionName, number> = { ...versions }
  const changed: [SecretVersionName, boolean][] = [
    ['admin_password', next.adminPasswordHash !== storedSecrets.adminPasswordHash],
    [
      'recovery_password',
      next.recoveryPasswordHash !== null && next.recoveryPasswordHash !== storedSecrets.recoveryPasswordHash,
    ],
    [
      'oidc_client_secret',
      next.oidcClientSecret !== null && next.oidcClientSecret !== storedSecrets.oidcClientSecret,
    ],
  ]
  for (const [name, isChanged] of changed) {
    if (!isChanged) continue
    raised[name] += 1
    changes.push(session.messages.secretVersionRaised(name, raised[name]))
  }
  return raised
}

async function prepare(
  session: Session,
  collected: Answers,
  stored: EnvironmentRecord | null,
  storedSecrets: StoredSecrets,
  knownVersions: SecretVersions,
): Promise<Prepared> {
  const m = session.messages
  const outcome = await resolveSecrets(session, collected, stored, storedSecrets)
  const answers: Answers = { ...collected, recoveryOwnerEmail: outcome.recoveryOwnerEmail }
  const rotate = session.switches.has('--rotate-client-keys')
  const keys = resolveClientKeys(platformsOf(answers.clients), stored?.clientKeys ?? {}, rotate, (length) =>
    session.io.randomBytes(length),
  )
  const tuning = stored?.tuning ?? defaultTuning(answers.cloud)
  const changes = stored === null ? [] : answerChanges(session, stored.answers, answers)
  if (keys.generated.length > 0) {
    const platforms = keys.generated.join(', ')
    changes.push(rotate && stored !== null ? m.keysRotated(platforms) : m.keysGenerated(platforms))
  }
  const secretVersions =
    stored !== null && answers.cloud !== 'local'
      ? raiseSecretVersions(session, knownVersions, storedSecrets, outcome.env, changes)
      : knownVersions
  const directory = environmentDirectory(answers.env)
  const files: PlannedFile[] = [envPlan(answers, tuning, keys.keys, outcome.env)]
  if (outcome.generatedPasswords.length > 0) {
    files.push({
      path: `${directory}/${INITIAL_PASSWORD_FILE}`,
      content: outcome.generatedPasswords.map((entry) => `${entry.email} ${entry.password}\n`).join(''),
      mode: SECRET_MODE,
      secret: true,
      recorded: false,
    })
  }
  if (answers.cloud !== 'local') {
    files.push({
      path: `${directory}/${answers.cloud}.tfvars`,
      content: renderTfvars(answers, tuning, keys.keys, secretVersions),
      mode: PUBLIC_MODE,
      secret: false,
      recorded: true,
    })
  }
  files.push(...(await clientPlans(session, answers, keys.keys)))
  const record: EnvironmentRecord = {
    answers,
    tuning,
    clientKeys: keys.keys,
    secretVersions,
    files: await digestFiles(files, answers.env),
  }
  files.push({
    path: `${directory}/${RECORD_FILE}`,
    content: renderRecord(record),
    mode: PUBLIC_MODE,
    secret: false,
    recorded: false,
  })
  return { answers, record, files, changes, generatedPassword: outcome.generatedPasswords.length > 0 }
}

async function noticeReplacements(
  session: Session,
  root: string,
  prepared: Prepared,
  stored: EnvironmentRecord | null,
  storedSecrets: StoredSecrets,
): Promise<void> {
  const prefix = `${environmentDirectory(prepared.answers.env)}/`
  for (const file of prepared.files) {
    if (!file.recorded) continue
    const existing = await readInside(session.io.fs, root, file.path, MAX_RECORD_BYTES * 4)
    if (existing === null || existing === file.content) continue
    const recordedDigest = stored?.files[file.path.slice(prefix.length)]
    if (recordedDigest === undefined || recordedDigest !== (await sha256Hex(existing))) {
      session.notices.push(session.messages.replacingChanged(file.path))
    }
  }
  const envFile = prepared.files.find((file) => file.path === `${prefix}${envFileName(prepared.answers.env)}`)
  const kept = new Set(envFile === undefined ? [] : parseEnvFile(envFile.content).keys())
  const dropped = storedSecrets.names.filter((name) => !kept.has(name))
  if (envFile !== undefined && dropped.length > 0) {
    session.notices.push(session.messages.envUnknownDropped(envFile.path, dropped.join(', ')))
  }
}

function modeText(mode: number): string {
  return `0${mode.toString(8)}`
}

function printDryRun(session: Session, prepared: Prepared): void {
  const m = session.messages
  session.io.out(m.dryRunTitle)
  for (const file of prepared.files) {
    session.io.out(m.wrote(file.path, modeText(file.mode)))
    if (file.secret) {
      session.io.out(`    ${m.dryRunSecret}`)
      continue
    }
    if (file.path.endsWith('.json') || file.path.endsWith('.tfvars')) {
      for (const line of file.content.trimEnd().split('\n')) session.io.out(`    ${line}`)
    }
  }
}

function printSummary(session: Session, prepared: Prepared, stored: EnvironmentRecord | null): void {
  const m = session.messages
  if (stored !== null) {
    session.io.out(m.existing(environmentDirectory(prepared.answers.env)))
    session.io.out(m.changesTitle)
    if (prepared.changes.length === 0) session.io.out(`  ${m.noChanges}`)
    for (const change of prepared.changes) session.io.out(change.startsWith('  ') ? change : `  ${change}`)
  } else {
    for (const change of prepared.changes) session.io.out(change)
  }
  for (const notice of session.notices) session.io.out(notice)
}

async function writeFiles(session: Session, root: string, prepared: Prepared): Promise<void> {
  const directory = environmentDirectory(prepared.answers.env)
  await ensureDirectory(session.io.fs, root, 'environments', SHARED_DIRECTORY)
  await ensureDirectory(session.io.fs, root, directory, PRIVATE_DIRECTORY)
  for (const client of prepared.answers.clients) {
    await ensureDirectory(
      session.io.fs,
      root,
      `${directory}/clients/${client satisfies Client}`,
      PRIVATE_DIRECTORY,
    )
  }
  for (const file of prepared.files) {
    await writeInside(session.io.fs, root, file.path, file.content, file.mode)
  }
}

function printClosing(session: Session, prepared: Prepared): void {
  const m = session.messages
  session.io.out(m.filesTitle)
  for (const file of prepared.files) session.io.out(m.wrote(file.path, modeText(file.mode)))
  if (prepared.generatedPassword) {
    session.io.out(
      m.initialPassword(`${environmentDirectory(prepared.answers.env)}/${INITIAL_PASSWORD_FILE}`),
    )
  }
  if (prepared.answers.publicUrl === null) session.io.out(m.snippetsLater)
  const { answers } = prepared
  const steps = nextSteps(
    {
      cloud: answers.cloud,
      env: answers.env,
      project: answers.project,
      domain: answers.domain,
      publicUrl: answers.publicUrl,
      pushFcmProject: answers.pushFcmProject,
      pushWifAudience: answers.pushWifAudience,
      pushWifServiceAccount: answers.pushWifServiceAccount,
      pushAzureTokenAudience: answers.pushAzureTokenAudience,
    },
    m,
  )
  for (const line of steps) session.io.out(line)
}

async function execute(session: Session): Promise<number> {
  const m = session.messages
  checkModes(session)
  const root = await resolveRoot(session.io.fs, session.io.cwd, session.strings.get('--out') ?? null).catch(
    (error: unknown) => {
      if (error instanceof PathError && error.problem === 'root_missing') throw new InputError(m.outMissing)
      throw error
    },
  )
  const base = {
    io: session.io,
    messages: m,
    lang: session.lang,
    strings: session.strings,
    interactive: session.interactive,
  }
  const env = await collectEnv({ ...base, resetAdmin: false })
  const stored = await readRecord(session.io, root, env).catch((error: unknown) => {
    if (error instanceof RecordError) {
      throw new InputError(m.recordInvalid(`${environmentDirectory(env)}/${RECORD_FILE}`, error.field))
    }
    throw error
  })
  const resetAdmin = session.switches.has('--reset-admin')
  if (resetAdmin && stored === null) throw new InputError(m.resetNeedsEnvironment)
  const review =
    session.interactive && stored !== null
      ? await session.io.prompts.confirm({ message: m.promptReview, initialValue: false })
      : false
  const context: CollectContext = { ...base, stored, review, resetAdmin }
  const answers = await collectAnswers(context, env)
  const storedSecrets = await readSecrets(session, root, env, answers.cloud === 'local')
  const knownVersions = await knownSecretVersions(session, root, answers, stored)
  const prepared = await prepare(session, answers, stored, storedSecrets, knownVersions)
  await noticeReplacements(session, root, prepared, stored, storedSecrets)
  printSummary(session, prepared, stored)
  if (session.switches.has('--dry-run')) {
    printDryRun(session, prepared)
    return EXIT_SUCCESS
  }
  if (session.interactive) {
    session.io.out(m.filesTitle)
    for (const file of prepared.files) session.io.out(m.wrote(file.path, modeText(file.mode)))
    if (!(await session.io.prompts.confirm({ message: m.promptWrite, initialValue: true }))) {
      throw new CancelledError()
    }
  }
  await writeFiles(session, root, prepared)
  printClosing(session, prepared)
  return EXIT_SUCCESS
}

export async function runInit(argv: string[], io: CliIo): Promise<number> {
  const lang = chooseLang(argv, io.systemLocale())
  const messages = initMessages(lang)
  if (helpRequested(argv, (flag) => Object.hasOwn(INIT_FLAGS, flag) && INIT_FLAGS[flag] === 'string')) {
    io.out(messages.help)
    return EXIT_SUCCESS
  }
  const parsed = parseArgs(argv, INIT_FLAGS)
  if (!parsed.ok) {
    io.err(argsProblem(lang, parsed.problem))
    return EXIT_INVALID
  }
  const session: Session = {
    io,
    lang,
    messages,
    strings: parsed.strings,
    switches: parsed.switches,
    interactive: !parsed.switches.has('--non-interactive'),
    notices: [],
  }
  try {
    return await execute(session)
  } catch (error) {
    if (error instanceof InputError) {
      io.err(error.message)
      return EXIT_INVALID
    }
    if (error instanceof PathError) {
      io.err(messages.pathProblem(error.problem, error.path))
      return EXIT_INVALID
    }
    throw error
  }
}
