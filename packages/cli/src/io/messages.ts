import type { ArgsProblem } from './args.js'
import type { Lang } from './lang.js'

const HELP: Readonly<Record<Lang, string>> = {
  en: [
    'Usage: ayumi-cx <command> [options]',
    '',
    'Commands:',
    '  init       Collect the choices for one environment and write its configuration',
    '  migrate    Read existing instrumentation and prepare its move to Ayumi',
    '',
    'Common options:',
    '  --non-interactive   Never prompt; a missing required value is an error',
    '  --dry-run           Print what would be written and write nothing',
    '  --lang en|ja        Language of the messages (default: the system locale)',
    '  --help              Show the help of a command',
    '  --version           Show the version',
    '',
    'Exit codes: 0 success, 1 unexpected failure, 2 invalid arguments or validation failure, 3 cancelled.',
  ].join('\n'),
  ja: [
    '使い方: ayumi-cx <コマンド> [オプション]',
    '',
    'コマンド:',
    '  init       環境ひとつ分の選択を集めて設定を書き出します',
    '  migrate    今ある計測コードを読み、Ayumi への移行に必要なものを用意します',
    '',
    '共通のオプション:',
    '  --non-interactive   質問しません。必須の値が無ければエラーになります',
    '  --dry-run           書き出す内容を表示し、何も書きません',
    '  --lang en|ja        メッセージの言語(既定: システムのロケール)',
    '  --help              コマンドの説明を表示します',
    '  --version           バージョンを表示します',
    '',
    '終了コード: 0 成功、1 想定外の失敗、2 引数または値の誤り、3 利用者による中止。',
  ].join('\n'),
}

export function helpText(lang: Lang): string {
  return HELP[lang]
}

export function unknownCommand(lang: Lang, command: string): string {
  return lang === 'ja'
    ? `不明なコマンドです: ${command}。ayumi-cx --help で一覧を表示できます。`
    : `Unknown command: ${command}. Run ayumi-cx --help for the list of commands.`
}

export function missingCommand(lang: Lang): string {
  return lang === 'ja'
    ? 'コマンドを指定してください。ayumi-cx --help で一覧を表示できます。'
    : 'Name a command. Run ayumi-cx --help for the list of commands.'
}

export function unexpectedFailure(lang: Lang, name: string): string {
  return lang === 'ja'
    ? `想定外のエラーで中断しました (${name})。各ファイルは書き終えたか、元のままです。`
    : `Stopped by an unexpected error (${name}). Each file is either written completely or left as it was.`
}

export function cancelled(lang: Lang): string {
  return lang === 'ja' ? '中止しました。何も書き込んでいません。' : 'Cancelled. Nothing was written.'
}

export function invalidLang(lang: Lang): string {
  return lang === 'ja' ? '--lang には en か ja を指定してください。' : '--lang accepts en or ja.'
}

export function argsProblem(lang: Lang, problem: ArgsProblem): string {
  const ja = lang === 'ja'
  switch (problem.kind) {
    case 'unknown_flag':
      return ja ? `不明なオプションです: ${problem.flag}` : `Unknown option: ${problem.flag}`
    case 'missing_value':
      return ja ? `${problem.flag} には値が必要です。` : `${problem.flag} needs a value.`
    case 'unexpected_value':
      return ja ? `${problem.flag} は値を取りません。` : `${problem.flag} takes no value.`
    case 'repeated_flag':
      return ja ? `${problem.flag} が二回以上指定されています。` : `${problem.flag} is given more than once.`
    case 'unexpected_argument':
      return ja ? `余分な引数です: ${problem.argument}` : `Unexpected argument: ${problem.argument}`
  }
}
