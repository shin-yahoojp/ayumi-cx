import type { Lang } from '../io/lang.js'

type Text = Readonly<Record<Lang, string>>

function pick(lang: Lang, text: Text): string {
  return text[lang]
}

export const MESSAGES = {
  missingSource: {
    en: 'Name what to read with --source <path> or --stdin with --input-type.',
    ja: '読む対象を --source <パス> か、--stdin と --input-type で指定してください。',
  },
  sourceAndStdin: {
    en: '--stdin cannot be combined with --source.',
    ja: '--stdin と --source は同時に使えません。',
  },
  stdinNeedsType: {
    en: '--stdin needs --input-type js|ts|html|swift|kotlin|java|dart|json|css.',
    ja: '--stdin には --input-type js|ts|html|swift|kotlin|java|dart|json|css が必要です。',
  },
  typeNeedsStdin: {
    en: '--input-type is used only with --stdin.',
    ja: '--input-type は --stdin と一緒に使います。',
  },
  invalidInputType: {
    en: '--input-type accepts js, ts, html, swift, kotlin, java, dart, json or css.',
    ja: '--input-type には js、ts、html、swift、kotlin、java、dart、json、css のいずれかを指定してください。',
  },
  invalidPlatforms: {
    en: '--platforms accepts a comma-separated list of web, ios, android and flutter, each once.',
    ja: '--platforms には web、ios、android、flutter をカンマ区切りで、それぞれ一度ずつ指定してください。',
  },
  invalidFormat: {
    en: '--format accepts text or json.',
    ja: '--format には text か json を指定してください。',
  },
  invalidCall: {
    en: '--call needs the form <receiver>.<method>, for example tracker.fire.',
    ja: '--call は <レシーバー>.<メソッド> の形で指定してください(例: tracker.fire)。',
  },
  invalidReceiver: {
    en: '--receiver needs a receiver expression as the report lists it.',
    ja: '--receiver にはレポートに出ているレシーバーの式を指定してください。',
  },
  invalidTagOrigin: {
    en: '--tag-origin needs a host name, for example tags.example.com.',
    ja: '--tag-origin にはホスト名を指定してください(例: tags.example.com)。',
  },
  endpointPair: {
    en: '--endpoint and --client-key are used together.',
    ja: '--endpoint と --client-key は一緒に指定してください。',
  },
  envOrEndpoint: {
    en: 'Use either --env or --endpoint with --client-key, not both.',
    ja: '--env と、--endpoint・--client-key の組み合わせは、どちらか一方だけを使ってください。',
  },
  invalidEnv: {
    en: '--env needs the name of an environment created by ayumi-cx init.',
    ja: '--env には ayumi-cx init で作った環境の名前を指定してください。',
  },
  envMissing: {
    en: 'environments/<env>/ayumi.json was not found or is not valid; run ayumi-cx init first.',
    ja: 'environments/<環境>/ayumi.json が無いか、正しくありません。先に ayumi-cx init を実行してください。',
  },
  envWithoutWeb: {
    en: 'The environment has no web client key or no public URL yet, so tag patches are not generated.',
    ja: 'この環境にはウェブ用のクライアントキーか公開 URL がまだ無いため、タグの差し替えは作りません。',
  },
  invalidEndpoint: {
    en: '--endpoint must be an https origin (http only for localhost) without a path.',
    ja: '--endpoint にはパスを含まない https のオリジン(http は localhost のみ)を指定してください。',
  },
  invalidClientKey: {
    en: '--client-key must be a web client key (ck_web_ followed by 32 hexadecimal characters).',
    ja: '--client-key にはウェブ用のクライアントキー(ck_web_ と 16 進 32 文字)を指定してください。',
  },
  applyWithDryRun: {
    en: '--apply cannot be combined with --dry-run.',
    ja: '--apply と --dry-run は同時に使えません。',
  },
  applyWithStdin: {
    en: '--apply changes files and cannot be used with --stdin.',
    ja: '--apply はファイルを書き換えるため、--stdin とは使えません。',
  },
  needsYes: {
    en: 'A non-interactive run that writes files needs --yes (or --dry-run to only report).',
    ja: '質問しない実行で書き出すには --yes が必要です(報告だけなら --dry-run)。',
  },
  needsTerminal: {
    en: 'No terminal is attached; run again with --non-interactive.',
    ja: '端末につながっていません。--non-interactive を付けて実行してください。',
  },
  sourceMissing: { en: 'The source does not exist: ', ja: '読む対象が見つかりません: ' },
  sourceSymlink: {
    en: 'The source is a symbolic link, which is never followed: ',
    ja: '読む対象がシンボリックリンクです(リンクはたどりません): ',
  },
  sourceUnsupported: { en: 'The source is not a supported file: ', ja: '対応していない種類のファイルです: ' },
  outInvalid: {
    en: '--out must name a directory whose parent exists, without symbolic links: ',
    ja: '--out には、親ディレクトリが存在し、シンボリックリンクを含まないディレクトリを指定してください: ',
  },
  outInsideSource: {
    en: 'A source must not be the output directory or lie inside it; choose another --out or --source.',
    ja: '出力先のディレクトリやその中を読む対象にはできません。--out か --source を変えてください。',
  },
  stdinTooLarge: {
    en: 'Standard input is larger than 1 MiB or not UTF-8.',
    ja: '標準入力が 1 MiB を超えているか、UTF-8 ではありません。',
  },
  askSource: {
    en: 'Which file or directory should be read?',
    ja: 'どのファイルまたはディレクトリを読みますか?',
  },
  askGroups: { en: 'Which candidates should be converted?', ja: 'どの候補を変換しますか?' },
  askWrite: { en: 'Write the output directory now?', ja: '出力ディレクトリを書き出しますか?' },
  askApply: { en: 'Change these source files now?', ja: 'これらのソースファイルを書き換えますか?' },
  previewTitle: {
    en: 'Migration preview (nothing has been written)',
    ja: '移行の下見(まだ何も書いていません)',
  },
  nothingSelected: {
    en: 'No candidate group is selected, so nothing is converted. Select with --receiver, --call, --tag-origin or --all.',
    ja: '候補が選ばれていないため、何も変換しません。--receiver、--call、--tag-origin、--all で選んでください。',
  },
  dryRunDone: { en: 'Dry run: nothing was written.', ja: '試し実行のため、何も書いていません。' },
  notWritten: { en: 'Nothing was written.', ja: '何も書いていません。' },
  written: { en: 'Written to ', ja: '書き出し先: ' },
  replacing: {
    en: 'This run replaces a file that an earlier migrate run did not write, or that was edited since: ',
    ja: '以前の migrate が書いていない、または書いた後に編集されたファイルを置き換えます: ',
  },
  stalePatch: {
    en: 'An earlier run left this patch, which this run does not produce: ',
    ja: '以前の実行で作られ、今回は作られないパッチが残っています: ',
  },
  applyList: { en: 'Files that --apply changes:', ja: '--apply で書き換えるファイル:' },
  applyNothing: { en: 'There is no source change to apply.', ja: '書き換えるソースはありません。' },
  gitDirty: {
    en: 'These files have uncommitted changes, are untracked or ignored, or differ byte for byte from their committed content (for example through line-ending conversion) in a Git work tree; commit them or pass --force: ',
    ja: '次のファイルは Git の作業ツリーで未コミットの変更があるか、追跡されていないか、無視されているか、コミットされた内容とバイト単位で異なります(改行コードの変換など)。コミットするか --force を付けてください: ',
  },
  gitUnknown: {
    en: 'Git could not be run to check for uncommitted changes; pass --force to change the files anyway.',
    ja: '未コミットの変更を確かめるための Git を実行できませんでした。それでも書き換えるなら --force を付けてください。',
  },
  sourceChanged: {
    en: 'A source file changed while migrate was running; nothing was changed: ',
    ja: '実行中にソースファイルが変わったため、何も書き換えていません: ',
  },
  pathUnsupported: {
    en: 'This file cannot be changed by --apply because of its path; use its patch instead: ',
    ja: 'パスの形のため --apply では書き換えられません。パッチを使ってください: ',
  },
  applied: { en: 'Changed source file: ', ja: '書き換えたソースファイル: ' },
  applyDeclined: {
    en: 'The output directory was written; the source files were not changed.',
    ja: '出力ディレクトリは書き出しました。ソースファイルは書き換えていません。',
  },
  pathRefused: {
    en: 'A path was refused because it leaves the allowed directory or contains a symbolic link: ',
    ja: '許可された場所の外を指すか、シンボリックリンクを含むため、このパスは使えません: ',
  },
  help: {
    en: [
      'Usage: ayumi-cx migrate [options]',
      '',
      'Reads existing instrumentation and writes what is needed to move it to Ayumi into --out.',
      'The source files are changed only with --apply.',
      '',
      'Input:',
      '  --source <path>            File or directory to read (repeatable)',
      '  --stdin                    Read one file from standard input',
      '  --input-type <type>        With --stdin: js|ts|html|swift|kotlin|java|dart|json|css',
      '',
      'Selection (without one, a non-interactive run converts nothing):',
      '  --receiver <name>          Convert the calls on this receiver (repeatable)',
      '  --call <receiver.method>   Convert this call shape (repeatable)',
      '  --tag-origin <host>        Replace the script tags loaded from this host (repeatable)',
      '  --definitions <path>       Read delivery definitions under this path (repeatable)',
      '  --all                      Convert every candidate',
      '',
      'Ayumi snippet for replaced tags:',
      '  --env <name>               Read environments/<name>/',
      '  --endpoint <url>           Together with --client-key, instead of --env',
      '  --client-key <key>',
      '',
      'Output:',
      '  --out <dir>                Output directory (default ./ayumi-migration)',
      '  --platforms <list>         Logger targets: web,ios,android,flutter (default: detected)',
      '  --dry-run                  Print the report and write nothing',
      '  --yes                      Write the output directory without asking',
      '  --apply                    Also apply the patches to the source files',
      '  --force                    With --apply: also change files with uncommitted changes',
      '  --agent-plan               Also write migration-plan.md',
      '  --format text|json         Format of the report on standard output',
      '  --non-interactive          Never prompt',
      '  --lang en|ja               Language of the messages',
      '  --help                     Show this help',
    ].join('\n'),
    ja: [
      '使い方: ayumi-cx migrate [オプション]',
      '',
      '今ある計測コードを読み、Ayumi への移行に必要なものを --out に書き出します。',
      'ソースファイルを書き換えるのは --apply を付けたときだけです。',
      '',
      '入力:',
      '  --source <パス>            読むファイルかディレクトリ(複数回指定できます)',
      '  --stdin                    標準入力からファイルをひとつ読みます',
      '  --input-type <種類>        --stdin と一緒に: js|ts|html|swift|kotlin|java|dart|json|css',
      '',
      '変換する対象(指定しない非対話の実行では何も変換しません):',
      '  --receiver <名前>          このレシーバーの呼び出しを変換します(複数回指定できます)',
      '  --call <レシーバー.メソッド> この形の呼び出しを変換します(複数回指定できます)',
      '  --tag-origin <ホスト>      このホストから読み込むスクリプトタグを置き換えます(複数回指定できます)',
      '  --definitions <パス>       このパスの下の配信定義を読みます(複数回指定できます)',
      '  --all                      見つかったものをすべて変換します',
      '',
      '置き換えるタグに入れる Ayumi のスニペット:',
      '  --env <名前>               environments/<名前>/ を読みます',
      '  --endpoint <URL>           --env の代わりに --client-key と一緒に指定します',
      '  --client-key <キー>',
      '',
      '出力:',
      '  --out <ディレクトリ>       出力先(既定 ./ayumi-migration)',
      '  --platforms <一覧>         ロガーを作る対象: web,ios,android,flutter(既定: 入力から判定)',
      '  --dry-run                  レポートを表示し、何も書きません',
      '  --yes                      確認せずに出力ディレクトリを書き出します',
      '  --apply                    パッチをソースファイルにも当てます',
      '  --force                    --apply と一緒に: 未コミットの変更があるファイルも書き換えます',
      '  --agent-plan               migration-plan.md も書き出します',
      '  --format text|json         標準出力に出すレポートの形式',
      '  --non-interactive          質問しません',
      '  --lang en|ja               メッセージの言語',
      '  --help                     この説明を表示します',
    ].join('\n'),
  },
} satisfies Record<string, Text>

export type MessageKey = keyof typeof MESSAGES

export function message(lang: Lang, key: MessageKey, detail = ''): string {
  return `${pick(lang, MESSAGES[key])}${detail}`
}
