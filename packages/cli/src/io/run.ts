import { isHelpFlag, shownArgument } from './args.js'
import { chooseLang, findLangFlag, isLang } from './lang.js'
import {
  cancelled,
  helpText,
  invalidLang,
  missingCommand,
  unexpectedFailure,
  unknownCommand,
} from './messages.js'
import { CancelledError, EXIT_CANCELLED, EXIT_FAILURE, EXIT_INVALID, EXIT_SUCCESS } from './types.js'
import type { CliIo, Command } from './types.js'
import { CLI_VERSION } from './version.js'

function leadingLang(argv: readonly string[]): readonly string[] {
  const first = argv[0] ?? ''
  if (first === '--lang') return argv.slice(0, 2)
  return first.startsWith('--lang=') ? [first] : []
}

export async function runCli(
  argv: readonly string[],
  io: CliIo,
  commands: Readonly<Record<string, Command>>,
): Promise<number> {
  const lang = chooseLang(argv, io.systemLocale())
  const langFlag = findLangFlag(argv)
  if (argv.some((argument) => argument === '--lang' || argument.startsWith('--lang='))) {
    if (langFlag === null || !isLang(langFlag)) {
      io.err(invalidLang(lang))
      return EXIT_INVALID
    }
  }
  const leading = leadingLang(argv)
  const [name, ...rest] = argv.slice(leading.length)
  if (name !== undefined && isHelpFlag(name)) {
    io.out(helpText(lang))
    return EXIT_SUCCESS
  }
  if (name === '--version') {
    io.out(CLI_VERSION)
    return EXIT_SUCCESS
  }
  if (name === undefined || name.startsWith('--')) {
    io.err(missingCommand(lang))
    return EXIT_INVALID
  }
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined
  if (command === undefined) {
    io.err(unknownCommand(lang, shownArgument(name)))
    return EXIT_INVALID
  }
  try {
    return await command([...leading, ...rest], io)
  } catch (error) {
    if (error instanceof CancelledError) {
      io.err(cancelled(lang))
      return EXIT_CANCELLED
    }
    io.err(unexpectedFailure(lang, error instanceof Error ? shownArgument(error.name) : 'unknown'))
    return EXIT_FAILURE
  }
}
