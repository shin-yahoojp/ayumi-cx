import type { Analysis } from './analyze.js'
import type { ContentResult } from './content.js'
import type { CatalogEvent, CatalogProperty } from './catalog.js'
import type { CandidateGroup, MigrationPlan, Selection } from './plan.js'
import type { LoggerPlatform, UnreadableSource } from './model.js'
import { KOTLIN_LOGGER_PACKAGE, LOGGER_FILES } from './loggers.js'
import { plainText } from '../io/args.js'

export interface ReportContext {
  readonly analysis: Analysis
  readonly plan: MigrationPlan
  readonly groups: readonly CandidateGroup[]
  readonly selection: Selection
  readonly platforms: readonly LoggerPlatform[]
  readonly skipped: readonly UnreadableSource[]
  readonly truncated: boolean
  readonly tagEndpoint: 'available' | 'missing'
  readonly identityVerification: 'required' | 'unverified' | 'unknown'
  readonly agentPlan: boolean
  readonly content: ContentResult
  readonly assetOrigins: readonly string[]
}

function typesOf(property: CatalogProperty): string[] {
  return property.type === 'union' ? ['string', 'number', 'boolean'] : [property.type]
}

export function eventsDocument(events: readonly CatalogEvent[]): string {
  const document = {
    version: 1,
    events: events.map((event) => ({
      name: event.name,
      legacyName: event.legacyName,
      function: event.functionName,
      properties: event.properties.map((property) => ({
        key: property.key,
        legacyKey: property.legacyKey,
        types: typesOf(property),
        optional: property.optional,
        flags: property.flags,
      })),
      occurrences: event.occurrences,
    })),
  }
  return `${JSON.stringify(document, null, 2)}\n`
}

function sortedList(values: ReadonlySet<string>): string[] {
  return [...values].sort()
}

function nextSteps(context: ReportContext): string[] {
  const steps: string[] = []
  const { plan } = context
  if (plan.catalog.events.length > 0) {
    steps.push('Review events.json: event names and property keys were normalised to the Ayumi rules.')
  }
  for (const platform of context.platforms) {
    steps.push(`Add ${LOGGER_FILES[platform]} to the ${platform} application next to its Ayumi client file.`)
    if (platform === 'android') {
      steps.push(
        `AyumiEvents.kt declares package ${KOTLIN_LOGGER_PACKAGE}; Kotlin and Java code that calls it imports ${KOTLIN_LOGGER_PACKAGE}.AyumiEvents (the patches add that import).`,
      )
    }
  }
  if (plan.files.length > 0) {
    steps.push(
      'Review the patches, then apply them with patch -p1 from the directory migrate ran in, or run migrate again with --apply.',
    )
  }
  if (plan.calls.some((record) => record.call.kind === 'identity' && record.outcome.status === 'converted')) {
    steps.push(
      context.identityVerification === 'unverified'
        ? 'setUser calls need no identity proof because identity verification is unverified.'
        : 'Each setUser call needs an identity proof created by your backend unless identity verification is unverified.',
    )
  }
  if (context.content.campaigns.length > 0) {
    steps.push(
      'Review the sanitized content under content/, then import import.json; every campaign arrives as a draft.',
    )
  }
  if (context.content.unmapped.length > 0) {
    steps.push('Decide what to do with the keys listed under unmapped; they were not carried over.')
  }
  if (context.content.problems.some((problem) => problem.reason === 'unsupported_placeholder')) {
    steps.push(
      'Rewrite the placeholders outside text by hand; only text placeholders became {{ profile.x }}.',
    )
  }
  if (context.content.imageOrigins.length > 0) {
    steps.push(
      'Add the external image origins to AYUMI_ASSET_ORIGINS, or upload the images in the admin console (Images) and use their addresses.',
    )
  }
  if (context.tagEndpoint === 'missing' && plan.tags.length > 0) {
    steps.push('Tag patches need --env <name> or --endpoint with --client-key.')
  }
  if (
    plan.calls.some(
      (record) => record.outcome.status === 'not_converted' && record.outcome.reason !== 'not_selected',
    )
  ) {
    steps.push('Convert the calls listed as not converted by hand; the reason is given for each.')
  }
  if (
    plan.tags.some(
      (record) => record.outcome.status === 'not_converted' && record.outcome.reason === 'mixed_script',
    )
  ) {
    steps.push(
      'Remove the script loaders marked mixed_script by hand: their script also holds other code, which must stay.',
    )
  }
  return steps
}

export function reportDocument(context: ReportContext): Record<string, unknown> {
  const { plan } = context
  const converted = plan.calls.filter((record) => record.outcome.status === 'converted').length
  const tagsConverted = plan.tags.filter((record) => record.outcome.status === 'converted').length
  const selectedGroups = new Set(
    context.groups.filter((group) => isGroupSelected(group, context)).map((group) => group.id),
  )
  return {
    version: 1,
    counts: {
      filesRead: context.analysis.files.length,
      filesSkipped: context.skipped.length + context.analysis.unparseable.length,
      candidates: plan.calls.length + plan.tags.length,
      converted: converted + tagsConverted,
      notConverted: plan.calls.length + plan.tags.length - converted - tagsConverted,
      events: plan.catalog.events.length,
      patches: plan.files.length,
      campaigns: context.content.campaigns.length,
    },
    truncated: context.truncated,
    platforms: context.platforms,
    selection: {
      all: context.selection.all,
      receivers: sortedList(context.selection.receivers),
      calls: sortedList(context.selection.calls),
      tagOrigins: sortedList(context.selection.tagHosts),
    },
    groups: context.groups.map((group) => ({ ...group, selected: selectedGroups.has(group.id) })),
    candidates: plan.calls.map((record) => ({
      kind: record.call.kind,
      group: record.call.group,
      receiver: record.call.receiver,
      method: record.call.method,
      file: record.call.file,
      line: record.call.line,
      column: record.call.column,
      legacyName: record.call.nameText,
      status: record.outcome.status,
      ...(record.outcome.status === 'converted'
        ? { event: record.outcome.event, removed: record.outcome.removed }
        : { reason: record.outcome.reason }),
    })),
    tags: plan.tags.map((record) => ({
      host: record.tag.host,
      kind: record.tag.kind,
      file: record.tag.file,
      line: record.tag.line,
      status: record.outcome.status,
      ...(record.outcome.status === 'converted' ? {} : { reason: record.outcome.reason }),
    })),
    dynamicNames: plan.calls
      .filter((record) => record.call.problem === 'dynamic_name')
      .map((record) => ({
        file: record.call.file,
        line: record.call.line,
        receiver: record.call.receiver,
        method: record.call.method,
      })),
    flaggedProperties: plan.catalog.events.flatMap((event) =>
      event.properties
        .filter((property) => property.flags.length > 0)
        .map((property) => ({ event: event.name, key: property.key, flags: property.flags })),
    ),
    tooManyProperties: plan.catalog.tooManyProperties,
    skipped: [...context.skipped, ...context.analysis.unparseable],
    patches: plan.files.map((file) => ({
      file: file.file.display,
      patch: file.patch,
      edits: file.edits.length,
    })),
    campaigns: context.content.campaigns.map((campaign) => ({
      name: campaign.name,
      variants: campaign.definition.variants.length,
      trigger: campaign.definition.trigger.type,
    })),
    contentProblems: context.content.problems,
    sanitizerRemovals: context.content.removals.filter(
      (entry) => entry.removed.html.length + entry.removed.css.length > 0,
    ),
    unmapped: context.content.unmapped,
    externalImageOrigins: context.content.imageOrigins.filter(
      (host) => !context.assetOrigins.some((origin) => origin.toLowerCase().endsWith(`//${host}`)),
    ),
    nextSteps: nextSteps(context),
  }
}

export function isGroupSelected(
  group: CandidateGroup,
  context: Pick<ReportContext, 'selection' | 'plan'>,
): boolean {
  if (context.selection.all) return true
  if (group.kind === 'tags') return context.selection.tagHosts.has(group.key)
  if (group.kind === 'templates' || group.kind === 'definitions')
    return context.selection.contentFiles.has(group.key)
  if (context.selection.receivers.has(group.key)) return true
  return context.plan.calls.some(
    (record) =>
      record.call.group === group.key &&
      context.selection.calls.has(`${record.call.receiver}.${record.call.method}`),
  )
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const escape = (cell: string): string => cell.replace(/\|/g, '\\|').replace(/[\r\n]/g, ' ')
  return [
    `| ${header.map(escape).join(' | ')} |`,
    `|${header.map(() => '---').join('|')}|`,
    ...rows.map((row) => `| ${row.map(escape).join(' | ')} |`),
  ]
}

function code(text: string | null): string {
  if (text === null) return '-'
  return `\`${text.replace(/`/g, "'")}\``
}

export function reportMarkdown(context: ReportContext): string {
  const document = reportDocument(context)
  const counts = document.counts as Record<string, number>
  const { plan } = context
  const lines = [
    '# Ayumi migration report',
    '',
    '## Counts',
    '',
    ...table(
      ['What', 'Count'],
      Object.entries(counts).map(([name, value]) => [name, String(value)]),
    ),
    '',
    '## Candidate groups',
    '',
    ...table(
      ['Group', 'Kind', 'Calls or tags', 'Files', 'Selected'],
      context.groups.map((group) => [
        code(group.key),
        group.kind,
        String(group.count),
        String(group.files),
        isGroupSelected(group, context) ? 'yes' : 'no',
      ]),
    ),
    '',
    '## Candidates',
    '',
    ...table(
      ['Where', 'Kind', 'Call', 'Legacy name', 'Result'],
      plan.calls.map((record) => [
        `${record.call.file}:${record.call.line}`,
        record.call.kind,
        code(`${record.call.receiver}.${record.call.method}`),
        code(record.call.nameText),
        record.outcome.status === 'converted'
          ? record.outcome.removed
            ? 'removed (covered by automatic view tracking)'
            : `converted${record.outcome.event === null ? '' : ` to ${record.outcome.event}`}`
          : `not converted: ${record.outcome.reason}`,
      ]),
    ),
    '',
    '## Tags',
    '',
    ...table(
      ['Where', 'Host', 'Kind', 'Result'],
      plan.tags.map((record) => [
        `${record.tag.file}:${record.tag.line}`,
        record.tag.host,
        record.tag.kind,
        record.outcome.status === 'converted'
          ? 'replaced by the Ayumi snippet'
          : `not converted: ${record.outcome.reason}`,
      ]),
    ),
    '',
    '## Event catalogue',
    '',
    ...table(
      ['Event', 'Legacy name', 'Properties'],
      plan.catalog.events.map((event) => [
        code(event.name),
        code(event.legacyName),
        event.properties
          .map(
            (property) =>
              `${property.key}${property.optional ? '?' : ''}: ${typesOf(property).join(' | ')}${property.flags.length > 0 ? ` (${property.flags.join(', ')})` : ''}`,
          )
          .join('; ') || '-',
      ]),
    ),
    '',
    '## Draft campaigns',
    '',
    ...table(
      ['Campaign', 'Variants', 'Trigger'],
      context.content.campaigns.map((campaign) => [
        campaign.name,
        String(campaign.definition.variants.length),
        campaign.definition.trigger.type,
      ]),
    ),
    '',
    '## Content problems',
    '',
    ...table(
      ['File', 'Where', 'Problem'],
      context.content.problems.map((problem) => [problem.file, problem.path, problem.reason]),
    ),
    '',
    '## Sanitizer removals',
    '',
    ...table(
      ['Campaign', 'Variant', 'Removed'],
      context.content.removals
        .filter((entry) => entry.removed.html.length + entry.removed.css.length > 0)
        .map((entry) => [
          entry.campaign,
          entry.variant,
          [...entry.removed.html, ...entry.removed.css]
            .map((removal) => `${removal.kind} ${removal.name} x${removal.count}`)
            .join(', '),
        ]),
    ),
    '',
    '## Unmapped keys',
    '',
    ...table(
      ['File', 'Key'],
      context.content.unmapped.map((entry) => [entry.file, entry.path]),
    ),
    '',
    '## Dynamic event names',
    '',
    ...table(
      ['Where', 'Call'],
      plan.calls
        .filter((record) => record.call.problem === 'dynamic_name')
        .map((record) => [
          `${record.call.file}:${record.call.line}`,
          code(`${record.call.receiver}.${record.call.method}`),
        ]),
    ),
    '',
    '## External image origins',
    '',
    ...((document.externalImageOrigins as string[]).length === 0
      ? ['None.']
      : (document.externalImageOrigins as string[]).map((host) => `- ${host}`)),
    '',
    '## Skipped files',
    '',
    ...table(
      ['File', 'Reason'],
      [...context.skipped, ...context.analysis.unparseable].map((entry) => [entry.path, entry.reason]),
    ),
    '',
    '## Next steps',
    '',
    ...(document.nextSteps as string[]).map((step, index) => `${index + 1}. ${step}`),
    '',
  ]
  return lines.map(plainText).join('\n')
}

export function agentPlanMarkdown(context: ReportContext): string {
  const { plan } = context
  const open = plan.calls.filter(
    (record) => record.outcome.status === 'not_converted' && record.outcome.reason !== 'not_selected',
  )
  const tasks: string[] = []
  for (const platform of context.platforms) {
    tasks.push(
      `Place ${LOGGER_FILES[platform]} next to the ${platform} Ayumi client file and build the application.`,
    )
  }
  for (const file of plan.files)
    tasks.push(`Apply ${file.patch} to ${file.file.display} and review every changed line.`)
  for (const record of open) {
    tasks.push(
      `Convert ${record.call.receiver}.${record.call.method} at ${record.call.file}:${record.call.line} by hand (${record.outcome.status === 'not_converted' ? record.outcome.reason : ''}).`,
    )
  }
  const lines = [
    '# Migration plan for a coding agent',
    '',
    '## Inventory',
    '',
    `- Files read: ${context.analysis.files.length}`,
    `- Call candidates: ${plan.calls.length}; tag candidates: ${plan.tags.length}`,
    `- Events in the catalogue: ${plan.catalog.events.length} (see events.json)`,
    `- Logger platforms: ${context.platforms.join(', ') || 'none'}`,
    '',
    '## Open decisions',
    '',
    ...(open.length === 0 &&
    plan.catalog.events.every((event) => event.properties.every((property) => property.flags.length === 0))
      ? ['- None.']
      : [
          ...open.map(
            (record) =>
              `- ${record.call.file}:${record.call.line}: ${record.outcome.status === 'not_converted' ? record.outcome.reason : ''}`,
          ),
          ...plan.catalog.events.flatMap((event) =>
            event.properties
              .filter((property) => property.flags.length > 0)
              .map(
                (property) =>
                  `- Event ${event.name}, property ${property.key}: ${property.flags.join(', ')}; choose one flat type.`,
              ),
          ),
        ]),
    '',
    '## Tasks, in order',
    '',
    ...(tasks.length === 0 ? ['1. Nothing to do.'] : tasks.map((task, index) => `${index + 1}. ${task}`)),
    '',
    '## Acceptance checks',
    '',
    '- The application builds and its tests pass on every changed platform.',
    '- Running ayumi-cx migrate again over the same sources lists no converted call shapes as candidates.',
    '- Every event name in events.json appears in the Ayumi console after a test session.',
    '',
    '## Guardrails',
    '',
    '- Change only the lines the patches name; keep unrelated code as it is.',
    '- Never put secrets, personal data or identity proofs into event properties.',
    '- Keep event properties flat: strings, numbers and booleans only.',
    '',
  ]
  return lines.map(plainText).join('\n')
}

export function previewLines(context: ReportContext): string[] {
  const document = reportDocument(context)
  const counts = document.counts as Record<string, number>
  const lines = Object.entries(counts).map(([name, value]) => `  ${name}: ${value}`)
  for (const group of context.groups) {
    lines.push(
      `  [${isGroupSelected(group, context) ? 'x' : ' '}] ${group.kind} ${group.key} (${group.count})`,
    )
  }
  return lines.map(plainText)
}
