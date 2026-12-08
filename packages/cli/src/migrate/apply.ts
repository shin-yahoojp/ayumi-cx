import { shownArgument } from '../io/args.js'
import type { Lang } from '../io/lang.js'
import { PathError, pathSegments, readInside, writeInside } from '../io/paths.js'
import { EXIT_CANCELLED, EXIT_INVALID, EXIT_SUCCESS } from '../io/types.js'
import type { CliIo } from '../io/types.js'
import { MAX_SOURCE_BYTES } from './discover.js'
import { message } from './messages.js'
import type { FilePlan } from './plan.js'

export interface ApplyOptions {
  readonly force: boolean
  readonly confirm: boolean
}

function hasValidPath(plan: FilePlan): boolean {
  try {
    pathSegments(plan.file.relative)
    return true
  } catch (error) {
    if (error instanceof PathError) return false
    throw error
  }
}

async function unchanged(io: CliIo, plan: FilePlan): Promise<boolean> {
  try {
    return (await readInside(io.fs, plan.file.root, plan.file.relative, MAX_SOURCE_BYTES)) === plan.file.text
  } catch (error) {
    if (error instanceof PathError || error instanceof RangeError || error instanceof TypeError) return false
    throw error
  }
}

async function dirtyFiles(
  io: CliIo,
  plans: readonly FilePlan[],
): Promise<{ unknown: boolean; dirty: string[] }> {
  let unknown = false
  const dirty: string[] = []
  for (const plan of plans) {
    const state = await io.gitFileState(plan.file.absolute)
    if (state === 'unknown') unknown = true
    else if (state === 'changed') dirty.push(plan.file.display)
  }
  return { unknown, dirty }
}

export async function applyPlans(
  io: CliIo,
  lang: Lang,
  plans: readonly FilePlan[],
  options: ApplyOptions,
): Promise<number> {
  if (plans.length === 0) {
    io.err(message(lang, 'applyNothing'))
    return EXIT_SUCCESS
  }
  const unsupported = plans.filter((plan) => !hasValidPath(plan))
  for (const plan of unsupported) io.err(message(lang, 'pathUnsupported', shownArgument(plan.file.display)))
  if (unsupported.length > 0) return EXIT_INVALID
  for (const plan of plans) {
    if (await unchanged(io, plan)) continue
    io.err(message(lang, 'sourceChanged', shownArgument(plan.file.display)))
    return EXIT_INVALID
  }
  if (!options.force) {
    const { unknown, dirty } = await dirtyFiles(io, plans)
    if (unknown) {
      io.err(message(lang, 'gitUnknown'))
      return EXIT_INVALID
    }
    if (dirty.length > 0) {
      io.err(message(lang, 'gitDirty', dirty.map((path) => shownArgument(path)).join(', ')))
      return EXIT_INVALID
    }
  }
  io.err(message(lang, 'applyList'))
  for (const plan of plans) io.err(`  ${shownArgument(plan.file.display)}`)
  if (
    options.confirm &&
    !(await io.prompts.confirm({ message: message(lang, 'askApply'), initialValue: false }))
  ) {
    io.err(message(lang, 'applyDeclined'))
    return EXIT_CANCELLED
  }
  for (const plan of plans) {
    const entry = await io.fs.lstat(plan.file.absolute)
    await writeInside(io.fs, plan.file.root, plan.file.relative, plan.newText, entry?.mode ?? 0o644)
    io.err(message(lang, 'applied', shownArgument(plan.file.display)))
  }
  return EXIT_SUCCESS
}
