import { formatTimestamp, importBundleSchema } from '@ayumi-cx/core'
import { escapeJsonControls, helpRequested, shownArgument } from '../io/args.js'
import { chooseLang } from '../io/lang.js'
import type { Lang } from '../io/lang.js'
import { argsProblem } from '../io/messages.js'
import { PathError, readInside, resolveRoot } from '../io/paths.js'
import { CancelledError, EXIT_INVALID, EXIT_SUCCESS } from '../io/types.js'
import type { CliIo } from '../io/types.js'
import { parseWebManifest, setupFile } from '../init/render.js'
import { MAX_RECORD_BYTES, parseRecord, RecordError } from '../init/store.js'
import { analyze } from './analyze.js'
import { buildContent, contentCandidates } from './content.js'
import type { ContentCandidate } from './content.js'
import { applyPlans } from './apply.js'
import { discover, MAX_SOURCE_BYTES, SourceError } from './discover.js'
import type { DiscoveredFile, Discovery } from './discover.js'
import { LOGGER_FILES, loggerFor } from './loggers.js'
import { message } from './messages.js'
import type { MessageKey } from './messages.js'
import type { LoggerPlatform } from './model.js'
import { parseOptions, takesValue } from './options.js'
import type { MigrateOptions } from './options.js'
import { OutputPathError, hashFiles, resolveOutput, writeOutput } from './output.js'
import type { OutputTarget } from './output.js'
import { buildPlan, candidateGroups } from './plan.js'
import type { CandidateGroup, Selection } from './plan.js'
import { agentPlanMarkdown, eventsDocument, previewLines, reportDocument, reportMarkdown } from './report.js'
import type { ReportContext } from './report.js'

class InvalidInput extends Error {
  override readonly name = 'InvalidInput'

  constructor(
    readonly key: MessageKey,
    readonly detail = '',
  ) {
    super(key)
  }
}

interface TagSetup {
  readonly snippet: string | null
  readonly identityVerification: ReportContext['identityVerification']
  readonly assetOrigins: readonly string[]
}

async function readEnvironment(io: CliIo, lang: Lang, env: string): Promise<TagSetup> {
  const root = await resolveRoot(io.fs, io.cwd, null)
  let content: string | null
  try {
    content = await readInside(io.fs, root, `environments/${env}/ayumi.json`, MAX_RECORD_BYTES)
  } catch (error) {
    if (error instanceof PathError || error instanceof RangeError || error instanceof TypeError) {
      throw new InvalidInput('envMissing')
    }
    throw error
  }
  if (content === null) throw new InvalidInput('envMissing')
  let record
  try {
    record = parseRecord(content, env)
  } catch (error) {
    if (error instanceof RecordError || error instanceof SyntaxError) throw new InvalidInput('envMissing')
    throw error
  }
  const publicUrl = record.answers.publicUrl
  const clientKey = record.clientKeys.web
  const identityVerification = record.answers.identityVerification
  if (publicUrl === null || clientKey === undefined) {
    io.err(message(lang, 'envWithoutWeb'))
    return { snippet: null, identityVerification, assetOrigins: record.answers.assetOrigins }
  }
  const release = parseWebManifest(await io.readAsset('web/manifest.json'))
  return {
    snippet: setupFile('web', new URL(publicUrl).origin, { web: clientKey }, release).code,
    identityVerification,
    assetOrigins: record.answers.assetOrigins,
  }
}

async function tagSetup(io: CliIo, lang: Lang, options: MigrateOptions): Promise<TagSetup> {
  if (options.env !== null) return readEnvironment(io, lang, options.env)
  if (options.endpoint === null) return { snippet: null, identityVerification: 'unknown', assetOrigins: [] }
  const release = parseWebManifest(await io.readAsset('web/manifest.json'))
  const code = setupFile('web', options.endpoint.origin, { web: options.endpoint.clientKey }, release).code
  return { snippet: code, identityVerification: 'unknown', assetOrigins: [] }
}

async function readStdinSource(io: CliIo, options: MigrateOptions): Promise<Discovery> {
  const type = options.stdinType ?? 'js'
  let text: string
  try {
    text = await io.readStdin(MAX_SOURCE_BYTES)
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) throw new InvalidInput('stdinTooLarge')
    throw error
  }
  const extension = type === 'kotlin' ? 'kt' : type
  const name = `stdin.${extension}`
  const file: DiscoveredFile = {
    root: '',
    relative: name,
    display: name,
    absolute: `${io.cwd}/${name}`,
    language: type,
    extension,
    text,
  }
  return { files: [file], skipped: [], truncated: false, explicit: new Set([file.absolute]) }
}

async function collectSources(
  io: CliIo,
  lang: Lang,
  options: MigrateOptions,
  output: string,
): Promise<Discovery> {
  if (options.stdinType !== null) return readStdinSource(io, options)
  let sources = [...options.sources, ...options.definitions]
  if (sources.length === 0) {
    if (options.nonInteractive) throw new InvalidInput('missingSource')
    const answer = await io.prompts.text({
      message: message(lang, 'askSource'),
      initialValue: '.',
      validate: (value) => (value.trim() === '' ? message(lang, 'missingSource') : undefined),
    })
    sources = [answer.trim()]
  }
  try {
    return await discover(io.fs, io.cwd, sources, output)
  } catch (error) {
    if (!(error instanceof SourceError)) throw error
    if (error.problem === 'inside_output') throw new InvalidInput('outInsideSource')
    const key =
      error.problem === 'missing'
        ? 'sourceMissing'
        : error.problem === 'symlink'
          ? 'sourceSymlink'
          : 'sourceUnsupported'
    throw new InvalidInput(key, shownArgument(error.source))
  }
}

async function definitionMatcher(
  io: CliIo,
  options: MigrateOptions,
): Promise<(file: DiscoveredFile) => boolean> {
  const roots: string[] = []
  for (const path of options.definitions) {
    const absolute = path.startsWith('/') ? path : `${io.cwd}/${path}`
    roots.push(await io.fs.realpath(absolute))
  }
  return (file) => roots.some((root) => file.absolute === root || file.absolute.startsWith(`${root}/`))
}

function flagSelection(options: MigrateOptions, forcedFiles: ReadonlySet<string>): Selection {
  return {
    all: options.all,
    receivers: options.receivers,
    calls: options.calls,
    tagHosts: options.tagHosts,
    contentFiles: forcedFiles,
  }
}

function hasSelector(options: MigrateOptions): boolean {
  return (
    options.all ||
    options.receivers.size > 0 ||
    options.calls.size > 0 ||
    options.tagHosts.size > 0 ||
    options.definitions.length > 0
  )
}

async function askSelection(io: CliIo, lang: Lang, groups: readonly CandidateGroup[]): Promise<Selection> {
  const chosen = await io.prompts.multiselect({
    message: message(lang, 'askGroups'),
    options: groups.map((group) => ({
      value: group.id,
      label: `${group.kind}: ${group.key}`,
      hint: `${group.count} / ${group.files}`,
    })),
    required: false,
  })
  const picked = groups.filter((group) => chosen.includes(group.id))
  return {
    all: false,
    receivers: new Set(picked.filter((group) => group.kind === 'calls').map((group) => group.key)),
    calls: new Set(),
    tagHosts: new Set(picked.filter((group) => group.kind === 'tags').map((group) => group.key)),
    contentFiles: new Set(
      picked
        .filter((group) => group.kind === 'templates' || group.kind === 'definitions')
        .map((group) => group.key),
    ),
  }
}

function outputFiles(context: ReportContext, now: number): Map<string, string> {
  const files = new Map<string, string>()
  const events = context.plan.catalog.events
  const bundle = importBundleSchema.parse({
    format: 'ayumi-import',
    version: 1,
    generatedAt: formatTimestamp(now),
    segments: [],
    campaigns: context.content.campaigns,
  })
  files.set('import.json', `${JSON.stringify(bundle, null, 2)}\n`)
  files.set('events.json', eventsDocument(events))
  for (const platform of context.platforms) files.set(LOGGER_FILES[platform], loggerFor(platform, events))
  for (const file of context.plan.files) files.set(file.patch, file.diff)
  for (const [path, text] of context.content.files) files.set(path, text)
  files.set('report.md', reportMarkdown(context))
  if (context.agentPlan) files.set('migration-plan.md', agentPlanMarkdown(context))
  return files
}

function printPreview(io: CliIo, lang: Lang, options: MigrateOptions, context: ReportContext): void {
  if (options.format === 'json') {
    io.out(escapeJsonControls(JSON.stringify(reportDocument(context), null, 2)))
  } else {
    io.out(message(lang, 'previewTitle'))
    for (const line of previewLines(context)) io.out(line)
  }
  if (
    !context.selection.all &&
    context.plan.calls.every((record) => record.outcome.status === 'not_converted') &&
    context.plan.tags.every((record) => record.outcome.status === 'not_converted') &&
    context.selection.contentFiles.size === 0
  ) {
    io.err(message(lang, 'nothingSelected'))
  }
}

async function confirmWrite(io: CliIo, lang: Lang, options: MigrateOptions): Promise<void> {
  if (options.yes) return
  if (!(await io.prompts.confirm({ message: message(lang, 'askWrite'), initialValue: true }))) {
    throw new CancelledError()
  }
}

async function writeAll(io: CliIo, lang: Lang, target: OutputTarget, context: ReportContext): Promise<void> {
  const files = outputFiles(context, io.now())
  const hashes = await hashFiles(files)
  const report = { ...reportDocument(context), files: hashes }
  files.set('report.json', `${JSON.stringify(report, null, 2)}\n`)
  await writeOutput(io, lang, target, files, hashes)
  io.err(message(lang, 'written', shownArgument(target.absolute)))
}

async function migrate(io: CliIo, lang: Lang, options: MigrateOptions): Promise<number> {
  if (!options.nonInteractive && !io.interactive) throw new InvalidInput('needsTerminal')
  if (options.nonInteractive && !options.dryRun && !options.yes) throw new InvalidInput('needsYes')
  const target = await resolveOutput(io, options.out)
  const setup = await tagSetup(io, lang, options)
  const discovery = await collectSources(io, lang, options, target.absolute)
  const analysis = analyze(discovery.files, options.calls)
  const forced = await definitionMatcher(io, options)
  const content = contentCandidates(discovery.files, discovery.explicit, forced)
  const groups = candidateGroups(analysis, content)
  const forcedFiles = new Set(
    content.filter((candidate) => forced(candidate.file)).map((candidate) => candidate.file.display),
  )
  const selection =
    hasSelector(options) || options.nonInteractive || groups.length === 0
      ? flagSelection(options, forcedFiles)
      : await askSelection(io, lang, groups)
  const chosenContent = content.filter(
    (candidate: ContentCandidate) => selection.all || selection.contentFiles.has(candidate.file.display),
  )
  const contentResult = buildContent(chosenContent, discovery.files, forced, setup.assetOrigins)
  const plan = buildPlan(analysis, selection, { outDirectory: target.absolute, snippet: setup.snippet })
  const platforms: readonly LoggerPlatform[] = options.platforms ?? analysis.platforms
  const context: ReportContext = {
    analysis,
    plan,
    groups,
    selection,
    platforms,
    skipped: discovery.skipped,
    truncated: discovery.truncated,
    tagEndpoint: setup.snippet === null ? 'missing' : 'available',
    identityVerification: setup.identityVerification,
    agentPlan: options.agentPlan,
    content: contentResult,
    assetOrigins: setup.assetOrigins,
  }
  printPreview(io, lang, options, context)
  if (options.dryRun) {
    io.err(message(lang, 'dryRunDone'))
    return EXIT_SUCCESS
  }
  if (!options.nonInteractive) await confirmWrite(io, lang, options)
  await writeAll(io, lang, target, context)
  if (!options.apply) return EXIT_SUCCESS
  const applicable = plan.files.filter((file) => file.file.root !== '')
  return applyPlans(io, lang, applicable, {
    force: options.force,
    confirm: !options.nonInteractive && !options.yes,
  })
}

export async function runMigrate(argv: string[], io: CliIo): Promise<number> {
  const lang = chooseLang(argv, io.systemLocale())
  if (helpRequested(argv, takesValue)) {
    io.out(message(lang, 'help'))
    return EXIT_SUCCESS
  }
  const parsed = parseOptions(argv)
  if (!parsed.ok) {
    io.err('problem' in parsed ? argsProblem(lang, parsed.problem) : message(lang, parsed.key))
    return EXIT_INVALID
  }
  try {
    return await migrate(io, lang, parsed.options)
  } catch (error) {
    if (error instanceof InvalidInput) {
      io.err(message(lang, error.key, error.detail))
      return EXIT_INVALID
    }
    if (error instanceof OutputPathError) {
      io.err(message(lang, 'outInvalid', shownArgument(parsed.options.out)))
      return EXIT_INVALID
    }
    if (error instanceof PathError) {
      io.err(message(lang, 'pathRefused', shownArgument(error.path)))
      return EXIT_INVALID
    }
    throw error
  }
}
