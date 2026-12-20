import type { Lang } from '../io/lang.js'

const PROBLEMS_EN: Readonly<Record<string, string>> = {
  not_allowed: 'is not one of the accepted values',
  not_applicable: 'does not apply here',
  environment_name:
    'must be 2 to 16 characters: lower-case letters, digits and single hyphens, starting with a letter',
  project_name: 'must be 2 to 10 lower-case letters or digits, starting with a letter',
  region: 'is not a region name of this cloud',
  clients_empty: 'needs at least one of web, ios, android, flutter',
  clients_unknown: 'accepts only web, ios, android and flutter',
  origin: 'must be an exact origin such as https://www.example.com, without path or wildcard',
  origin_https: 'must use https:',
  address_range:
    'must list address ranges in CIDR notation such as 203.0.113.0/24 or 2001:db8::/32, each starting at the first address of its range',
  list_too_long: 'has too many entries',
  list_too_short: 'needs at least one entry',
  link_scheme: 'must be a custom scheme such as exampleapp (web and system schemes are refused)',
  timezone: 'is not a known IANA time zone name',
  email: 'is not an accepted e-mail address',
  gcp_project: 'is not a Google Cloud project id',
  azure_subscription: 'is not an Azure subscription id',
  domain: 'is not a domain name such as ayumi.example.com',
  certificate_arn: 'must be the ARN of an ACM certificate in us-east-1',
  waf_policy_id_aws:
    'must be the ARN of a web ACL of scope CLOUDFRONT: arn:aws:wafv2:us-east-1:<account>:global/webacl/<name>/<id>',
  waf_policy_id_gcp:
    'must be the ID of a Cloud Armor security policy: projects/<project>/global/securityPolicies/<name>',
  waf_policy_id_azure:
    'must be the resource ID of a Front Door firewall policy: /subscriptions/<id>/resourceGroups/<group>/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/<name>',
  public_url: 'must be an exact origin such as https://ayumi.example.com',
  public_url_https: 'must use https: (http: only on localhost for local)',
  oidc_issuer:
    'must be the issuer URL exactly as the identity provider publishes it, at most 255 characters, without user information, query or fragment',
  oidc_issuer_https: 'must use https: (http: only on localhost for local)',
  oidc_client_id: 'must be 1 to 255 printable ASCII characters without spaces',
  oidc_client_secret: 'must be 1 to 512 printable ASCII characters without spaces, quotes or backslashes',
  password_too_short: 'must have at least 12 characters',
  password_too_long: 'must have at most 128 characters',
  password_not_well_formed: 'contains characters that cannot be stored',
  password_contains_reserved_word: 'must not contain "ayumi" or "password"',
  password_contains_email: 'must not contain the local part of the e-mail address',
  password_too_few_distinct_characters: 'needs at least 5 different characters',
  property_key: 'contains a key that is not a property key',
  query_name: 'contains a query parameter name that is not accepted',
  path_pattern: 'contains a path pattern that is not accepted',
  integer_range: 'is outside the accepted range',
  fcm_project: 'is not a Firebase project id such as example-app-1',
  wif_audience:
    'must be a workload identity provider: //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>',
  wif_service_account: 'must be a service account e-mail: <id>@<project>.iam.gserviceaccount.com',
  azure_token_audience: 'must be an application ID URI such as api://ayumi-prod-push, at most 255 characters',
  passwords_differ: 'the two entries differ',
}

const PROBLEMS_JA: Readonly<Record<string, string>> = {
  not_allowed: 'は受け付ける値のどれでもありません',
  not_applicable: 'はここでは使えません',
  environment_name: 'は英小文字・数字・ハイフン(連続不可)の 2〜16 文字で、英字で始めてください',
  project_name: 'は英小文字か数字の 2〜10 文字で、英字で始めてください',
  region: 'はこのクラウドのリージョン名ではありません',
  clients_empty: 'には web・ios・android・flutter のどれかを一つ以上指定してください',
  clients_unknown: 'に指定できるのは web・ios・android・flutter だけです',
  origin: 'は https://www.example.com のようなオリジンだけを指定してください(パスやワイルドカードは不可)',
  origin_https: 'は https: で指定してください',
  address_range:
    'には 203.0.113.0/24 や 2001:db8::/32 のような CIDR 表記の範囲を、範囲の最初のアドレスから書いてください',
  list_too_long: 'の項目が多すぎます',
  list_too_short: 'には一つ以上の項目が必要です',
  link_scheme: 'は exampleapp のような独自スキームにしてください(Web やシステムのスキームは不可)',
  timezone: 'は IANA のタイムゾーン名ではありません',
  email: 'はメールアドレスとして受け付けられません',
  gcp_project: 'は Google Cloud のプロジェクト ID ではありません',
  azure_subscription: 'は Azure のサブスクリプション ID ではありません',
  domain: 'は ayumi.example.com のようなドメイン名ではありません',
  certificate_arn: 'は us-east-1 の ACM 証明書の ARN にしてください',
  waf_policy_id_aws:
    'はスコープ CLOUDFRONT の Web ACL の ARN にしてください: arn:aws:wafv2:us-east-1:<アカウント>:global/webacl/<名前>/<ID>',
  waf_policy_id_gcp:
    'は Cloud Armor のセキュリティポリシーの ID にしてください: projects/<プロジェクト>/global/securityPolicies/<名前>',
  waf_policy_id_azure:
    'は Front Door のファイアウォールポリシーのリソース ID にしてください: /subscriptions/<ID>/resourceGroups/<グループ>/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/<名前>',
  public_url: 'は https://ayumi.example.com のようなオリジンにしてください',
  public_url_https: 'は https: にしてください(http: は local の localhost だけ)',
  oidc_issuer:
    'は ID プロバイダーが公開しているとおりの発行者の URL にしてください(255 文字まで、ユーザー情報・クエリ・フラグメントなし)',
  oidc_issuer_https: 'は https: にしてください(http: は local の localhost だけ)',
  oidc_client_id: 'は空白を含まない 1〜255 文字の表示できる ASCII 文字にしてください',
  oidc_client_secret:
    "は空白・引用符(')・逆スラッシュを含まない 1〜512 文字の表示できる ASCII 文字にしてください",
  password_too_short: 'は 12 文字以上にしてください',
  password_too_long: 'は 128 文字以下にしてください',
  password_not_well_formed: 'に保存できない文字が含まれています',
  password_contains_reserved_word: 'に "ayumi" や "password" を含めないでください',
  password_contains_email: 'にメールアドレスの @ より前の部分を含めないでください',
  password_too_few_distinct_characters: 'には 5 種類以上の文字を使ってください',
  property_key: 'にプロパティのキーとして使えないものがあります',
  query_name: 'に受け付けられないクエリパラメーター名があります',
  path_pattern: 'に受け付けられないパスのパターンがあります',
  integer_range: 'が範囲の外です',
  fcm_project: 'は example-app-1 のような Firebase のプロジェクト ID ではありません',
  wif_audience:
    'はワークロード ID プロバイダーにしてください: //iam.googleapis.com/projects/<番号>/locations/global/workloadIdentityPools/<プール>/providers/<プロバイダー>',
  wif_service_account:
    'はサービスアカウントのメールアドレスにしてください: <ID>@<プロジェクト>.iam.gserviceaccount.com',
  azure_token_audience:
    'は api://ayumi-prod-push のようなアプリケーション ID の URI(255 文字まで)にしてください',
  passwords_differ: '二回の入力が一致しません',
}

export function problemText(lang: Lang, problem: string): string {
  const table = lang === 'ja' ? PROBLEMS_JA : PROBLEMS_EN
  return Object.hasOwn(table, problem) ? (table[problem] ?? problem) : problem
}

export interface InitMessages {
  readonly help: string
  invalidValue(flag: string, problem: string): string
  missingFlag(flag: string): string
  notApplicable(flag: string, clouds: string): string
  conflict(flag: string, other: string): string
  needsTerminal: string
  stdinNeedsNonInteractive: string
  stdinPasswordMissing: string
  domainRequiredAws: string
  certificateRequired: string
  certificateWithoutDomain: string
  domainRequiredGcpEdge: string
  domainRequiresAzureEdge: string
  wafPolicyRequiresEdge: string
  singleSignOnIncomplete: string
  allowedDomainsNeedSingleSignOn: string
  passwordSignInNeedsSingleSignOn: string
  secretStdinConflict: string
  clientSecretStdinNeedsNonInteractive: string
  clientSecretStdinNeedsIssuer: string
  clientSecretMissing: string
  promptClientSecret: string
  publicUrlDomainMismatch(expected: string): string
  allowedOriginsRequired: string
  adminAddressesRequired: string
  immutable(flag: string, stored: string): string
  recordInvalid(path: string, field: string): string
  envFileUnreadable(path: string): string
  envLineUnreadable(path: string, line: number): string
  envValueUnreadable(path: string, name: string): string
  resetNeedsEnvironment: string
  pathProblem(problem: string, path: string): string
  outMissing: string
  promptCloud: string
  promptEnv: string
  promptKind: string
  promptProject: string
  promptRegion: string
  promptClients: string
  promptAllowedOrigins: string
  promptLinkSchemes: string
  promptAssetOrigins: string
  promptTimezone: string
  promptAdminEmail: string
  promptPassword: string
  promptPasswordAgain: string
  promptMfa: string
  promptApproval: string
  promptIdentity: string
  promptAdminAddresses: string
  promptAdminAddressesRequired: string
  adminAddressesHint: string
  promptEdge: string
  edgeHint: string
  promptGcpProject: string
  promptAzureSubscription: string
  promptDomain: string
  promptDomainRequired: string
  promptCertificate: string
  promptPublicUrl: string
  promptPush: string
  promptPushProject: string
  promptPushAudience: string
  pushAudienceHint: string
  promptPushTokenAudience: string
  pushNeedsProject: string
  pushNeedsAppClient: string
  pushPhaseOne(project: string): string
  pushKeyPolicy: string
  pushPhaseTwo: string
  pushServiceAccountMissing(email: string): string
  promptRecoveryEmail: string
  promptRecoveryPassword: string
  promptReview: string
  promptWrite: string
  listHint: string
  optionalHint: string
  existing(path: string): string
  changesTitle: string
  noChanges: string
  change(field: string, before: string, after: string): string
  keysGenerated(platforms: string): string
  keysRotated(platforms: string): string
  secretVersionRaised(name: string, version: number): string
  secretsGenerated(names: string): string
  masterSecretMissing: string
  passwordHashMissing: string
  recoveryDropped: string
  recoverySet(email: string): string
  replacingChanged(path: string): string
  envUnknownDropped(path: string, names: string): string
  filesTitle: string
  dryRunTitle: string
  dryRunSecret: string
  wrote(path: string, mode: string): string
  initialPassword(path: string): string
  snippetsLater: string
  nextTitle: string
  nextBuild: string
  nextLocal: string
  nextLoad: string
  nextRegistry: string
  nextPush: string
  nextApply: string
  nextDns: string
  nextSnippets: string
  nextSignIn(url: string): string
  nextSignInLater: string
  done: string
}

const EN: InitMessages = {
  help: [
    'Usage: ayumi-cx init [options]',
    '',
    'Collects the choices for one environment and writes environments/<env>/.',
    '',
    '  --cloud aws|gcp|azure|local          --env <name>',
    '  --kind production|staging|test|development',
    '  --project <name>                      --region <id>',
    '  --clients web,ios,android,flutter     --allowed-origins <list>',
    '  --link-schemes <list>                 --asset-origins <list>',
    '  --timezone <iana>                     --admin-email <email>',
    '  --admin-password-stdin                --mfa required|optional',
    '  --approval required|off               --identity-verification required|unverified',
    '  --admin-allowed-addresses <list>      --waf-policy-id <id>',
    '  --edge on|off                         --gcp-project <id>',
    '  --azure-subscription <id>             --domain <name>',
    '  --certificate-arn <arn>               --public-url <url>',
    '  --out <dir>                           --rotate-client-keys',
    '  --reset-admin                         --dry-run',
    '  --non-interactive                     --lang en|ja',
    '  --oidc-issuer <url>                   --oidc-client-id <id>',
    '  --oidc-allowed-domains <list>         --oidc-client-secret-stdin',
    '  --password-sign-in on|off',
    '  --push-fcm-project <id>               --push-wif-audience <audience>',
    '  --push-wif-service-account <email>    --push-azure-token-audience <uri>',
  ].join('\n'),
  invalidValue: (flag, problem) => `${flag} ${problem}.`,
  missingFlag: (flag) => `${flag} is required with --non-interactive.`,
  notApplicable: (flag, clouds) => `${flag} applies only to ${clouds}.`,
  conflict: (flag, other) => `${flag} cannot be used together with ${other}.`,
  needsTerminal:
    'Standard input is not a terminal, so no question can be asked. Add --non-interactive and give the values as flags.',
  stdinNeedsNonInteractive: '--admin-password-stdin needs --non-interactive.',
  stdinPasswordMissing: '--admin-password-stdin was given, but standard input holds no password.',
  domainRequiredAws: '--domain is required on aws when the kind is production.',
  certificateRequired: '--certificate-arn is required on aws together with --domain.',
  certificateWithoutDomain: '--certificate-arn needs --domain.',
  domainRequiredGcpEdge: '--domain is required on gcp when the edge is on.',
  domainRequiresAzureEdge: '--domain on azure needs the edge (--edge on).',
  wafPolicyRequiresEdge: '--waf-policy-id on gcp and azure needs the edge (--edge on).',
  singleSignOnIncomplete: 'Single sign-on needs both --oidc-issuer and --oidc-client-id.',
  allowedDomainsNeedSingleSignOn:
    '--oidc-allowed-domains needs single sign-on (--oidc-issuer and --oidc-client-id).',
  passwordSignInNeedsSingleSignOn:
    '--password-sign-in off needs single sign-on (--oidc-issuer and --oidc-client-id), so that operators can still sign in.',
  secretStdinConflict: '--oidc-client-secret-stdin cannot be used together with --admin-password-stdin.',
  clientSecretStdinNeedsNonInteractive: '--oidc-client-secret-stdin needs --non-interactive.',
  clientSecretStdinNeedsIssuer: '--oidc-client-secret-stdin needs single sign-on (--oidc-issuer).',
  clientSecretMissing:
    'Single sign-on needs the client secret. Give it on standard input with --oidc-client-secret-stdin.',
  promptClientSecret: 'Client secret that the identity provider issued for Ayumi',
  publicUrlDomainMismatch: (expected) => `--public-url must be ${expected} when --domain is set.`,
  allowedOriginsRequired: '--allowed-origins is required when web is one of the clients.',
  adminAddressesRequired:
    '--admin-allowed-addresses is required when the kind is production. List the networks the console is used from, or 0.0.0.0/0,::/0 to allow every address.',
  immutable: (flag, stored) => `${flag} cannot be changed for an existing environment (it is ${stored}).`,
  recordInvalid: (path, field) => `${path} is not valid (field: ${field}). Correct it or remove the field.`,
  envFileUnreadable: (path) => `${path} cannot be read.`,
  envLineUnreadable: (path, line) =>
    `Line ${line} of ${path} is not in the form NAME='value'. Fix the line; init does not rewrite a file whose secrets it cannot read.`,
  envValueUnreadable: (path, name) =>
    `The value of ${name} in ${path} is not valid. Fix it; init does not replace a stored secret it cannot read.`,
  resetNeedsEnvironment: '--reset-admin needs an existing environment; run init without it first.',
  pathProblem: (problem, path) =>
    problem === 'symlink'
      ? `${path} is a symbolic link; init does not follow symbolic links.`
      : problem === 'not_a_file'
        ? `${path} exists and is not a regular file.`
        : problem === 'not_a_directory'
          ? `${path} exists and is not a directory.`
          : `${path} is not a path init can write.`,
  outMissing: 'The output directory (--out) does not exist.',
  promptCloud: 'Cloud',
  promptEnv: 'Environment name (for example dev, stg, prod)',
  promptKind: 'Environment kind',
  promptProject: 'Project prefix',
  promptRegion: 'Region',
  promptClients: 'Clients',
  promptAllowedOrigins: 'Allowed web origins',
  promptLinkSchemes: 'Custom link schemes of your apps',
  promptAssetOrigins: 'Image origins',
  promptTimezone: 'Reporting time zone (cannot be changed later)',
  promptAdminEmail: 'First administrator e-mail',
  promptPassword: 'First administrator password',
  promptPasswordAgain: 'The same password again',
  promptMfa: 'Second factor for operators',
  promptApproval: 'Approval before publishing',
  promptIdentity: 'Identity verification for setUser',
  promptAdminAddresses: 'Networks allowed to use the admin console',
  promptAdminAddressesRequired: 'Networks allowed to use the admin console (required for production)',
  adminAddressesHint: 'CIDR ranges; 0.0.0.0/0,::/0 allows every address',
  promptEdge: 'Edge (CDN in front of the API)',
  edgeHint: 'the edge has a fixed charge while idle',
  promptGcpProject: 'Google Cloud project id',
  promptAzureSubscription: 'Azure subscription id',
  promptDomain: 'Custom domain (empty for none)',
  promptDomainRequired: 'Custom domain',
  promptCertificate: 'ACM certificate ARN in us-east-1',
  promptPublicUrl: 'Public URL (empty if not known yet)',
  promptPush:
    "Send push notifications to the apps through Firebase Cloud Messaging? (needs the app team's Firebase project)",
  promptPushProject: 'Firebase project id of the apps',
  promptPushAudience: 'Workload identity provider that admits the push worker (audience)',
  pushAudienceHint: 'empty: create only the worker identity first',
  promptPushTokenAudience: 'Application ID URI for which the push worker requests its token',
  pushNeedsProject:
    '--push-wif-audience, --push-wif-service-account and --push-azure-token-audience need --push-fcm-project.',
  pushNeedsAppClient: '--push-fcm-project needs an app client (ios, android or flutter).',
  pushPhaseOne: (project) =>
    `Push notifications stay off until the Firebase project ${project} trusts the push worker. After the deployment above, someone with rights on that project runs:`,
  pushKeyPolicy: 'Recommended: forbid service-account keys in that project:',
  pushPhaseTwo: 'Then turn push on and deploy again:',
  pushServiceAccountMissing: (email) =>
    `Google refuses every send until the push worker impersonates the keyless service account ${email} (SEC-83). Once it exists as the README describes, set it and deploy again:`,
  promptRecoveryEmail: 'E-mail address of the owner to recover',
  promptRecoveryPassword: 'New password for that owner',
  promptReview: 'Go through every answer again?',
  promptWrite: 'Write these files?',
  listHint: 'comma-separated',
  optionalHint: 'empty for none',
  existing: (path) => `Updating the existing environment in ${path}.`,
  changesTitle: 'Changes:',
  noChanges: 'No answer changed.',
  change: (field, before, after) => `  ${field}: ${before} -> ${after}`,
  keysGenerated: (platforms) => `New client keys for: ${platforms}`,
  keysRotated: (platforms) => `Client keys rotated for: ${platforms}. Installed snippets must be replaced.`,
  secretVersionRaised: (name, version) =>
    `secret_versions.${name} is raised to ${version}, so the next deployment writes the new password hash.`,
  secretsGenerated: (names) => `New local secrets: ${names}`,
  masterSecretMissing:
    'The master secret of this local environment was not found, so a new one is generated. Data stored with the old one cannot be read.',
  passwordHashMissing: 'No stored password hash was found, so a new first administrator password is set.',
  recoveryDropped: 'The recovery owner was dropped because its password hash is no longer available.',
  recoverySet: (email) => `Owner recovery for ${email} is written; it is applied at the next deployment.`,
  replacingChanged: (path) => `${path} was changed after init wrote it and will be replaced.`,
  envUnknownDropped: (path, names) =>
    `${path} holds entries that this run does not write; they will be removed: ${names}`,
  filesTitle: 'Files:',
  dryRunTitle: 'Dry run: nothing is written. These files would be written:',
  dryRunSecret: '(contains secrets; not shown)',
  wrote: (path, mode) => `  ${path} (${mode})`,
  initialPassword: (path) =>
    `A password was generated for you. It is in ${path} (readable only by you), one line per account: the e-mail address, a space and the password. Delete the file once you have signed in.`,
  snippetsLater:
    'The setup snippets need the public URL. They are written when you run init again with --public-url after the first deployment.',
  nextTitle: 'Next steps (run from the repository root):',
  nextBuild: 'If you have not built yet:',
  nextLocal: 'Start the server:',
  nextLoad: 'Load the environment file and initialize Terraform:',
  nextRegistry: 'Create the image registry:',
  nextPush: 'Sign in to the registry with your cloud tooling, then build and push the API image:',
  nextApply: 'Deploy:',
  nextDns: 'With a custom domain, create the records of this output:',
  nextSnippets: 'Write the final client snippets:',
  nextSignIn: (url) => `Sign in to ${url} and enroll the second factor.`,
  nextSignInLater: 'Sign in to the console at <public_url>/admin/ and enroll the second factor.',
  done: 'Done.',
}

const JA: InitMessages = {
  help: [
    '使い方: ayumi-cx init [オプション]',
    '',
    '環境ひとつ分の選択を集めて environments/<env>/ に書き出します。',
    '',
    '  --cloud aws|gcp|azure|local          --env <名前>',
    '  --kind production|staging|test|development',
    '  --project <名前>                      --region <ID>',
    '  --clients web,ios,android,flutter     --allowed-origins <一覧>',
    '  --link-schemes <一覧>                 --asset-origins <一覧>',
    '  --timezone <IANA名>                   --admin-email <メール>',
    '  --admin-password-stdin                --mfa required|optional',
    '  --approval required|off               --identity-verification required|unverified',
    '  --admin-allowed-addresses <一覧>      --waf-policy-id <ID>',
    '  --edge on|off                         --gcp-project <ID>',
    '  --azure-subscription <ID>             --domain <名前>',
    '  --certificate-arn <ARN>               --public-url <URL>',
    '  --out <ディレクトリ>                  --rotate-client-keys',
    '  --reset-admin                         --dry-run',
    '  --non-interactive                     --lang en|ja',
    '  --oidc-issuer <URL>                   --oidc-client-id <ID>',
    '  --oidc-allowed-domains <一覧>         --oidc-client-secret-stdin',
    '  --password-sign-in on|off',
    '  --push-fcm-project <ID>               --push-wif-audience <オーディエンス>',
    '  --push-wif-service-account <メール>   --push-azure-token-audience <URI>',
  ].join('\n'),
  invalidValue: (flag, problem) => `${flag} ${problem}。`,
  missingFlag: (flag) => `--non-interactive では ${flag} が必要です。`,
  notApplicable: (flag, clouds) => `${flag} は ${clouds} でだけ使えます。`,
  conflict: (flag, other) => `${flag} は ${other} と一緒に使えません。`,
  needsTerminal:
    '標準入力が端末ではないので質問できません。--non-interactive を付け、値をオプションで指定してください。',
  stdinNeedsNonInteractive: '--admin-password-stdin には --non-interactive が必要です。',
  stdinPasswordMissing: '--admin-password-stdin が指定されましたが、標準入力にパスワードがありません。',
  domainRequiredAws: 'aws で種別が production のときは --domain が必要です。',
  certificateRequired: 'aws で --domain を使うときは --certificate-arn も必要です。',
  certificateWithoutDomain: '--certificate-arn には --domain が必要です。',
  domainRequiredGcpEdge: 'gcp でエッジを使うときは --domain が必要です。',
  domainRequiresAzureEdge: 'azure で --domain を使うにはエッジが必要です(--edge on)。',
  wafPolicyRequiresEdge: 'gcp と azure で --waf-policy-id を使うにはエッジが必要です(--edge on)。',
  singleSignOnIncomplete: 'シングルサインオンには --oidc-issuer と --oidc-client-id の両方が必要です。',
  allowedDomainsNeedSingleSignOn:
    '--oidc-allowed-domains はシングルサインオン(--oidc-issuer と --oidc-client-id)を設定したときだけ使えます。',
  passwordSignInNeedsSingleSignOn:
    '--password-sign-in off にするには、運用者がログインできるよう、シングルサインオン(--oidc-issuer と --oidc-client-id)が必要です。',
  secretStdinConflict: '--oidc-client-secret-stdin は --admin-password-stdin と一緒に使えません。',
  clientSecretStdinNeedsNonInteractive: '--oidc-client-secret-stdin には --non-interactive が必要です。',
  clientSecretStdinNeedsIssuer:
    '--oidc-client-secret-stdin はシングルサインオン(--oidc-issuer)を設定したときだけ使えます。',
  clientSecretMissing:
    'シングルサインオンにはクライアントシークレットが必要です。--oidc-client-secret-stdin で標準入力から渡してください。',
  promptClientSecret: 'ID プロバイダーが Ayumi 用に発行したクライアントシークレット',
  publicUrlDomainMismatch: (expected) =>
    `--domain を指定したときの --public-url は ${expected} にしてください。`,
  allowedOriginsRequired: 'クライアントに web を含めるときは --allowed-origins が必要です。',
  adminAddressesRequired:
    '種別が production のときは --admin-allowed-addresses が必要です。コンソールを使うネットワークを書くか、すべてのアドレスを許すなら 0.0.0.0/0,::/0 と書いてください。',
  immutable: (flag, stored) => `既存の環境では ${flag} を変えられません(現在の値: ${stored})。`,
  recordInvalid: (path, field) =>
    `${path} が正しくありません(項目: ${field})。直すか、その項目を消してください。`,
  envFileUnreadable: (path) => `${path} を読めません。`,
  envLineUnreadable: (path, line) =>
    `${path} の ${line} 行目が NAME='値' の形ではありません。行を直してください。秘密情報を読めないファイルを init は書き換えません。`,
  envValueUnreadable: (path, name) =>
    `${path} の ${name} の値が正しくありません。直してください。読めない秘密情報を init は置き換えません。`,
  resetNeedsEnvironment: '--reset-admin は既存の環境にだけ使えます。先に付けずに init を実行してください。',
  pathProblem: (problem, path) =>
    problem === 'symlink'
      ? `${path} はシンボリックリンクです。init はシンボリックリンクをたどりません。`
      : problem === 'not_a_file'
        ? `${path} は通常のファイルではありません。`
        : problem === 'not_a_directory'
          ? `${path} はディレクトリではありません。`
          : `${path} には書き込めません。`,
  outMissing: '出力先のディレクトリ(--out)がありません。',
  promptCloud: 'クラウド',
  promptEnv: '環境の名前(例: dev, stg, prod)',
  promptKind: '環境の種別',
  promptProject: 'プロジェクトの接頭辞',
  promptRegion: 'リージョン',
  promptClients: 'クライアント',
  promptAllowedOrigins: 'データの送信を許す Web のオリジン',
  promptLinkSchemes: 'アプリの独自リンクスキーム',
  promptAssetOrigins: '画像のオリジン',
  promptTimezone: '集計のタイムゾーン(あとから変えられません)',
  promptAdminEmail: '最初の管理者のメールアドレス',
  promptPassword: '最初の管理者のパスワード',
  promptPasswordAgain: '同じパスワードをもう一度',
  promptMfa: '運用者の二要素認証',
  promptApproval: '公開前の承認',
  promptIdentity: 'setUser の本人確認',
  promptAdminAddresses: '管理コンソールを使ってよいネットワーク',
  promptAdminAddressesRequired: '管理コンソールを使ってよいネットワーク(production では必須)',
  adminAddressesHint: 'CIDR 表記の範囲。0.0.0.0/0,::/0 ですべてのアドレスを許す',
  promptEdge: 'エッジ(API の前に置く CDN)',
  edgeHint: 'エッジは使っていない間も一定の料金がかかります',
  promptGcpProject: 'Google Cloud のプロジェクト ID',
  promptAzureSubscription: 'Azure のサブスクリプション ID',
  promptDomain: '独自ドメイン(無ければ空のまま)',
  promptDomainRequired: '独自ドメイン',
  promptCertificate: 'us-east-1 の ACM 証明書の ARN',
  promptPublicUrl: '公開 URL(まだ分からなければ空のまま)',
  promptPush:
    'アプリに Firebase Cloud Messaging でプッシュ通知を送りますか?(アプリのチームの Firebase プロジェクトが必要)',
  promptPushProject: 'アプリの Firebase プロジェクト ID',
  promptPushAudience: 'プッシュのワーカーを受け入れるワークロード ID プロバイダー(オーディエンス)',
  pushAudienceHint: '空のままなら、先にワーカーの ID だけを作ります',
  promptPushTokenAudience: 'プッシュのワーカーがトークンを求めるアプリケーション ID の URI',
  pushNeedsProject:
    '--push-wif-audience・--push-wif-service-account・--push-azure-token-audience には --push-fcm-project が必要です。',
  pushNeedsAppClient:
    '--push-fcm-project にはアプリのクライアント(ios・android・flutter のどれか)が必要です。',
  pushPhaseOne: (project) =>
    `Firebase プロジェクト ${project} がプッシュのワーカーを信頼するまで、プッシュ通知は止まったままです。上のデプロイの後、そのプロジェクトの権限を持つ人が次を実行します:`,
  pushKeyPolicy: '推奨: そのプロジェクトでサービスアカウントの鍵を作れないようにします:',
  pushPhaseTwo: 'その後、プッシュを有効にしてもう一度デプロイします:',
  pushServiceAccountMissing: (email) =>
    `プッシュのワーカーが鍵のないサービスアカウント ${email} に成り代わるまで、Google は送信をすべて断ります(SEC-83)。README のとおりにそれを作った後、設定してもう一度デプロイします:`,
  promptRecoveryEmail: '復旧するオーナーのメールアドレス',
  promptRecoveryPassword: 'そのオーナーの新しいパスワード',
  promptReview: 'すべての回答をもう一度確認しますか?',
  promptWrite: 'これらのファイルを書き込みますか?',
  listHint: 'カンマ区切り',
  optionalHint: '無ければ空のまま',
  existing: (path) => `${path} の既存の環境を更新します。`,
  changesTitle: '変更点:',
  noChanges: '回答に変更はありません。',
  change: (field, before, after) => `  ${field}: ${before} -> ${after}`,
  keysGenerated: (platforms) => `新しいクライアントキー: ${platforms}`,
  secretVersionRaised: (name, version) =>
    `secret_versions.${name} を ${version} に上げました。次のデプロイで新しいパスワードハッシュが書き込まれます。`,
  keysRotated: (platforms) =>
    `クライアントキーを入れ替えました: ${platforms}。組み込み済みのスニペットを差し替えてください。`,
  secretsGenerated: (names) => `新しいローカルの秘密情報: ${names}`,
  masterSecretMissing:
    'このローカル環境のマスターシークレットが見つからないため、新しく作ります。古い値で保存したデータは読めなくなります。',
  passwordHashMissing: '保存されたパスワードハッシュが無いため、最初の管理者のパスワードを新しく設定します。',
  recoveryDropped: 'パスワードハッシュが残っていないため、オーナー復旧の設定を外しました。',
  recoverySet: (email) => `${email} のオーナー復旧を書き出しました。次のデプロイで反映されます。`,
  replacingChanged: (path) => `${path} は init が書いた後に変更されています。置き換えます。`,
  envUnknownDropped: (path, names) => `${path} に今回書かない項目があります。消えます: ${names}`,
  filesTitle: 'ファイル:',
  dryRunTitle: 'ドライラン: 何も書き込みません。書き込む予定のファイル:',
  dryRunSecret: '(秘密情報を含むため表示しません)',
  wrote: (path, mode) => `  ${path} (${mode})`,
  initialPassword: (path) =>
    `パスワードを生成しました。${path} にあります(本人だけが読めます)。1 行に 1 アカウントずつ、メールアドレス、空白、パスワードの順です。サインインしたらファイルを消してください。`,
  snippetsLater:
    '組み込み用のスニペットには公開 URL が必要です。最初のデプロイの後、--public-url を付けて init をもう一度実行すると書き出されます。',
  nextTitle: '次の手順(リポジトリのルートで実行):',
  nextBuild: 'まだビルドしていなければ:',
  nextLocal: 'サーバーを起動します:',
  nextLoad: '環境ファイルを読み込み、Terraform を初期化します:',
  nextRegistry: 'イメージのレジストリを作ります:',
  nextPush: 'クラウドのツールでレジストリにサインインし、API のイメージをビルドして送ります:',
  nextApply: 'デプロイします:',
  nextDns: '独自ドメインを使うときは、この出力のレコードを作ります:',
  nextSnippets: '最終的なクライアントのスニペットを書き出します:',
  nextSignIn: (url) => `${url} にサインインし、二要素認証を登録してください。`,
  nextSignInLater: '<public_url>/admin/ のコンソールにサインインし、二要素認証を登録してください。',
  done: '完了しました。',
}

export function initMessages(lang: Lang): InitMessages {
  return lang === 'ja' ? JA : EN
}
