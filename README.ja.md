# Ayumi

[English](README.md)

Ayumi は、Web サイトとアプリにおける行動計測と、サイト内・アプリ内の接客(ポップアップ、バナー、アプリ内メッセージ)のためのオープンソース基盤です。すべての処理が自社のクラウドアカウント(AWS、Google Cloud、Azure)内で完結し、外部 SaaS に依存しません。ページ閲覧、タップ、顧客属性などのデータを、自社アカウントの外部へ送信することはありません。ソフトウェアは無償で、発生する費用はクラウドの利用料のみです。

> **現在の版: 0.1.4(試験版)。** 動作は仕様で定め、[開発](#開発)に書いたテストで確かめていますが、まだ本番で運用した実績はありません。AWS のスタックは、開発用のアカウント 1 つに適用して動かしています。Google Cloud と Azure のスタックは、資格情報なしで動く Terraform のテストだけを通しています。iOS と Android のクライアントは、シミュレーターと単体テストで確かめていて、実機ではまだ確かめていません。1.0 までに変わることがあります。役に立った場合は、[GitHub](https://github.com/shin-yahoojp/ayumi-cx) でスターを付けていただけると、ほかのチームが見つけやすくなります。

仕様の詳細は [SPEC.md](SPEC.md)([日本語版](SPEC.ja.md))を参照してください。本 README と仕様書に相違がある場合は、仕様書を正とします。

管理コンソールの使い方は [運用マニュアル](docs/operations-manual.ja.md) にあります。

## 目次

- [背景と方針](#背景と方針)
- [できること](#できること)
- [原則とセキュリティ](#原則とセキュリティ)
- [構成](#構成)
- [AI エージェントとの対話でセットアップする](#ai-エージェントとの対話でセットアップする)
- [手元のマシンで試す](#手元のマシンで試す)
- [クラウドへのデプロイ](#クラウドへのデプロイ)
- [クライアントの組み込み](#クライアントの組み込み)
- [本人確認の証明](#本人確認の証明)
- [自前の配信手段で利用者に届ける](#自前の配信手段で利用者に届ける)
- [既存の計測コードからの移行](#既存の計測コードからの移行)
- [秘密の入れ替えと復旧](#秘密の入れ替えと復旧)
- [クラウド利用料の月額の目安](#クラウド利用料の月額の目安)
- [開発](#開発)
- [脆弱性の報告](#脆弱性の報告)
- [ライセンス](#ライセンス)

## 背景と方針

行動計測と接客は、いまや多くのサイトやアプリで行われています。その大半は外部 SaaS を組み込み、ページ閲覧や顧客属性をすべて送信する構成です。この構成には、3 つの構造的な問題があります。

- **データ主権とセキュリティ:** 行動データと個人情報が、外部システムへ継続的に複製されます。提供元での漏えい、障害、方針変更が、そのまま自社のインシデントになります。
- **成長に比例して増える費用:** 料金は月間利用者数やイベント数に連動するため、サービスの成長とともに増加します。一方で、処理の大半はデータの保存と単純な集計です。
- **ネイティブ SDK の保守負担:** iOS、Android、Flutter 向けの SDK はバイナリで提供されるため、他の依存ライブラリと競合しやすく、イベントが送信されない場合の原因調査も困難です。対応する OS バージョンも提供元の都合で決まり、古い OS のサポートは一方的に打ち切られます。

Ayumi は、次の 3 つの方針でこれに応えます。

- **自社クラウドでの稼働:** すべての構成要素が、自社アカウント内でサーバーレスに動作します。
- **SDK ではなく単一ファイル:** 各プラットフォームのクライアントは 1 つのソースファイルで、チームが自ら読み、所有し、管理できます。
- **AI を前提とした導入:** 初期設定、クライアントの組み込み、既存の計測からの移行を、対話式 CLI と AI コーディングエージェントで進めます。変更はすべて人が承認します。

## できること

- **行動計測** — イベント、ページ表示・画面表示、セッション、属性付きプロフィール、サーバー署名の証明によるサインイン済み利用者との紐付け、保存期間の上限、同意管理とオプトアウト。
- **セグメントとお知らせ** — 条件式によるセグメント(正規表現は使わず、ワイルドカード照合を提供)、ターゲティング、配信期間、表示トリガー(即時、滞在時間、スクロール、イベント)、表示頻度の上限、表示しないグループとの比較を含む、複数のバリエーションの出し分け、目標設定と効果測定。
- **安全なメッセージ** — 運用者が記述した HTML と CSS は、許可リスト方式で無害化し、ページ本体から隔離した領域に表示します(Web は二重の Shadow DOM、アプリは機能を制限した WebView)。
- **画像のアップロード** — お知らせに使う PNG、JPEG、GIF、WebP のファイルを、自社のクラウドの非公開の置き場所に保存し、環境自身のアドレスから配信します。GPS の位置情報の項目があるファイルは受け付けません。
- **自前の配信手段との連携** — 各利用者がどのセグメントに該当するかを自社のバックエンドから照会し、プッシュ通知やメールを自前の配信手段で送信できます。Ayumi 自体がデータを外部へ送信することはありません。
- **変更管理** — ロールと権限、公開前の承認、改ざんを検知できる監査ログ。
- **管理画面** — API と同一オリジンで配信するシングルページアプリケーション。
- **単一ファイルのクライアント 4 種** — Web(TypeScript)、iOS(Swift)、Android(Kotlin)、Flutter(Dart)。挙動は、共通の適合性テストデータで統一しています。
- **CLI `ayumi-cx`** — `init` は環境 1 つ分の設定とクライアントファイルを生成し、`migrate` は既存の計測コードを解析して Ayumi への移行を準備します。
- **Terraform** — クラウドごとに自己完結したモジュールを 1 つ、環境ごとに分離したスタックを 1 つ提供します。

バージョン 1 では、以下を意図的に対象外としています(SPEC §1.5): プッシュ通知・メール・SMS の配信、外部への Webhook やエクスポート、運用者が記述するスクリプトを含むメッセージ、サイトをまたぐ識別子。プッシュ通知やメールを Ayumi と併用する方法は、[自前の配信手段で利用者に届ける](#自前の配信手段で利用者に届ける)を参照してください。

## 原則とセキュリティ

要点は次のとおりです。

- **データをアカウントの外に出さない:** 利用者や運用者のデータをクラウドアカウントの外部へ送信するコンポーネントはありません。クライアントの通信先は自社の Ayumi エンドポイントのみ、API の通信先は自社のデータベースと秘密の保管先のみです。計測用ビーコン、外部フォントの読み込み、更新確認は一切ありません。CLI もネットワーク通信を行いません。
- **個人情報の収集を最小限にする:** 識別子は仮名化し、IP アドレスと User-Agent 文字列は保存しません。URL からは許可リストにないクエリパラメーターを除去し、オプトアウトの指定に従います。個人を直接識別できるプロフィール属性(メールアドレス、電話番号、氏名、および追加で指定したキー)は仮名化し、自由記述中のメールアドレスとカード番号はマスクします。
- **安全な既定値:** 既定値を最も安全な設定にしています。運用者の 2 段階認証、別の運用者による公開承認、本人確認の証明は、いずれも既定で必須です。緩和するには、明示的な設定が必要です。
- **運用者の認証:** パスワードは scrypt でハッシュ化し、2 段階目には TOTP(時刻ベースのワンタイムパスワード)またはパスキー(WebAuthn。外部のライブラリを使わずに検証します)と、使い捨ての復旧コードを使用します。セッションはサーバー側で管理し、すべての変更を監査ログに記録します。
- **管理画面の接続元:** サインインを含む管理用 API は、指定したネットワーク(`--admin-allowed-addresses`。`203.0.113.0/24` のようなアドレスの範囲)からだけ使えるように制限できます。それ以外のアドレスには `403 address_not_allowed` を返し、管理画面にもそう表示します。`production` の環境は、この一覧がないと作成も起動もできません。どこからでも使えるようにするには、自分で `0.0.0.0/0,::/0` と書きます。計測や配信はこの制限を受けません。
- **メッセージの内容:** 運用者が記述した内容は、無害化のうえ隔離して表示します。スクリプトの実行や、ホストページの外観の改変はできません。
- **公開 API:** すべての入力を、サイズ上限を明示した厳格なスキーマで検証します。秘密の値やトークンは定数時間で比較し、判断できない場合は拒否します。
- **インフラ:** 最小権限、非公開ストレージ、TLS 1.2 以上(スタックで制御できる箇所)を基本とします。秘密の値は Terraform 内で生成し、プロバイダーが対応する範囲で、プランにも状態ファイルにも残しません。データベースでは時点復旧と削除保護を有効にし、攻撃者が引き上げられない支出上限を設けています(`SEC-37`)。

セキュリティとプライバシーの要件の一覧は SPEC §16 と §17 にあります。

## 構成

```
 Visitor device                         Your own cloud account (one stack per environment)
┌───────────────┐   HTTPS   ┌──────────────────────────────────────────────────────────────┐
│ web client /  │──────────▶│ Edge (CDN, optional on Google Cloud and Azure)                 │
│ app client    │           │   /v1/*                        ──▶ API (function or container) │
└───────────────┘           │   /admin/*, /ayumi*.js         ──▶ static files               │
                            │                                        │                       │
 Operator browser ─────────▶│                                        ▼                       │
 (admin console)            │                              document database, secret store   │
                            └──────────────────────────────────────────────────────────────┘
```

| 部品           | 場所                                         | 役割                                                                                                   |
| -------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Core           | `packages/core`                              | ドメインモデル、検証、条件式、実験の割り当て、無害化、表示領域、仮名化、トークン、統計。               |
| API            | `packages/api`                               | HTTP API(Hono)。保存先はメモリ、SQLite、DynamoDB、Firestore、Cosmos DB。                             |
| 管理画面       | `packages/admin`                             | 1 ページのアプリ(React)。                                                                             |
| CLI            | `packages/cli`                               | `ayumi-cx init` と `ayumi-cx migrate`。                                                                |
| クライアント   | `packages/clients/{web,ios,android,flutter}` | 1 ファイルのクライアントと、共通の適合性テストのデータ。                                               |
| インフラ       | `infra/{aws,gcp,azure}`                      | Terraform のモジュール。                                                                               |

| クラウド     | エッジ                                           | API                                   | データベース            | 秘密の保管先         |
| ------------ | ------------------------------------------------ | ------------------------------------- | ----------------------- | -------------------- |
| AWS          | CloudFront(常に)                               | API Gateway HTTP API → Lambda(arm64) | DynamoDB オンデマンド   | SSM Parameter Store  |
| Google Cloud | Application Load Balancer + Cloud CDN(任意)    | Cloud Run(アクセスがなければインスタンス 0)             | Firestore(ネイティブモード) | Secret Manager   |
| Azure        | Front Door Standard(任意)                      | Container Apps(アクセスがなければインスタンス 0)        | Cosmos DB サーバーレス  | Key Vault            |
| ローカル     | なし                                             | Node.js のプロセス 1 つ               | SQLite またはメモリ     | 環境ファイル         |

## AI エージェントとの対話でセットアップする

リポジトリには、Claude Code や Codex などの AI コーディングエージェント向けのセットアップ手順(スキル `ayumi-setup`)が含まれています(SPEC §20.3)。エージェントがアプリケーションのソースを読んで構成を提案し、判断できない点だけを質問します。途中で前の回答を変更することも、選択肢の意味を尋ねることもできます。設定ファイルを生成するのは、次節と同じ `ayumi-cx init` です。

1. このリポジトリのルートで、エージェントを起動します。
2. スキルを起動します。Claude Code では `/ayumi-setup`、Codex では `$ayumi-setup` と入力します。それ以外のエージェントでは、「`AGENTS.md` に従って Ayumi をセットアップして」と依頼します。
3. 質問に答えます。エージェントは、書き出すファイルの一覧(`--dry-run` の結果)を提示し、承認を得てから実行します。

エージェントは、次の決まりに従います。

- **秘密を会話に入れない:** `.env.*`、`initial-password.txt`、Terraform の状態ファイルを読みません。パスワードや認証情報を尋ねることもありません。管理者のパスワードは、`init` が生成するか、自分のターミナルで入力します。
- **`environments/` の外への変更は承認制:** アプリケーションのソースへの変更は、内容を提示してから行います。`terraform apply` など、クラウドのリソースを変更するコマンドは、コマンドごとに承認を得てから実行します。
- **安全な既定値を維持:** 2 段階認証、公開の承認、本人確認の既定値は、指示がない限り変更しません。

ほかの計測ツールから移るときは、同じようにスキル `ayumi-migrate` を起動します(Claude Code では `/ayumi-migrate`、Codex では `$ayumi-migrate`)。詳しくは[既存の計測コードからの移行](#既存の計測コードからの移行)を参照してください。

> **エージェントの提供元に送信されるもの:** 会話で入力した内容と、エージェントが読んだこのリポジトリおよびアプリケーションのソースは、そのエージェントの提供元で処理されます。訪問者や運用者のデータは含まれません(セットアップの時点では存在しません)。これを避ける場合は、次節の手順で CLI を直接実行してください。CLI はネットワーク通信を行いません。

## 手元のマシンで試す

必要なもの: Node.js 24 と pnpm 12(`corepack enable` で `package.json` に固定した版が使えます)。コマンドはすべてリポジトリの最上位で実行します。

```sh
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js init --cloud local --env dev
```

`init` は、残りの項目(クライアント、Web クライアントを組み込むサイトのオリジン、タイムゾーン、最初の管理者のメールアドレスとパスワード)を対話形式で尋ねます。オリジンは、`https://www.example.com` のようにスキーム・ホスト・ポートを合わせたものです。Web クライアントからのリクエストは、ここで指定したオリジンのものだけを受け付けます。非対話で実行する場合は、次のように指定します。

```sh
node packages/cli/dist/index.js init --non-interactive --cloud local --env dev \
  --clients web --allowed-origins http://localhost:3000 \
  --admin-email owner@example.com --timezone Asia/Tokyo
```

`--admin-password-stdin` を付けずに非対話で実行すると、パスワードを自動生成し、`environments/dev/initial-password.txt`(実行ユーザーのみ読み取り可)に書き出します。サインイン後は、このファイルを削除してください。続いてサーバーを起動し、管理画面を開きます。

```sh
node --env-file=environments/dev/.env.dev packages/api/dist/server/index.mjs
```

<http://localhost:8787/admin/> を開いてサインインし、案内に従って 2 段階認証を登録します(`local` では 2 段階認証と公開の承認の初期値はそれぞれ `optional` と `off` です)。

`init` の生成物は、すべて `environments/<env>/` 配下に置かれます。このうち、秘密を含まずコミットできるのは `ayumi.json` と `*.tfvars` のみです。それ以外は Git の管理対象外です。

## クラウドへのデプロイ

> **現状:** 3 つの Terraform のスタックは `terraform fmt`、`terraform validate`、`terraform test` を通っています。テストは模擬のプロバイダーを使ってオフラインで動き、リソースは何も作りません。**プロジェクトが実際のアカウントに適用したのは AWS のスタックだけで、開発用のアカウント 1 つです。Google Cloud と Azure のスタックは、実際のアカウントに適用したことがありません。** まず本番以外の環境で試し、`apply` のたびに計画を読み、アカウントに請求額の予算アラートを設定してください。

Azure で本番環境を動かす前に、実アカウントがないと確かめられなかった次の 2 点を確認してください([infra/azure/README.md](infra/azure/README.md) より)。

1. **クライアントのアドレスのヘッダー:** 偽の `X-Azure-ClientIP` ヘッダーを付けたリクエストをエッジ経由で送り、API が見ているアドレスが偽の値ではなく接続元のアドレスであることを(たとえばアドレスごとの流量制限で)確かめます。Front Door のルールセットが `X-Azure-ClientIP` を上書きできない場合は、ルールを Ayumi 独自のヘッダー(たとえば `X-Ayumi-Client-Address`)に `{socket_ip}` を入れる形に変え、`locals.tf` の `address_header` をそのヘッダーにします。
2. **コンテナー単位のデータ用ロール:** 1 つのコンテナーの範囲に割り当てた Cosmos DB の独自のデータ用ロールで、API が起動し、データを読み書きできることを確かめます。アカウントを読めずに起動時に失敗する場合は、`readMetadata` だけを持つロールをアカウントの範囲にもう 1 つ割り当てます。項目の操作の権限は広げないでください。

### 共通の手順

Terraform 1.11 以上と、対象のアカウントの認証情報をシェルに用意します(Ayumi が代わりにサインインすることはありません)。Google Cloud と Azure では API のイメージを作るために Docker も必要です。

1. ビルド: `pnpm install --frozen-lockfile && pnpm build`。
2. 環境の設定: `node packages/cli/dist/index.js init --cloud <aws|gcp|azure> --env <env>`。`environments/<env>/<cloud>.tfvars`(秘密は含まない)と `environments/<env>/.env.<env>`(Terraform に渡すパスワードのハッシュだけ)を書き、選んだクラウドで次に実行するコマンドをそのまま表示します。
3. 環境を読み込み、この環境専用の状態ファイルと作業フォルダーで Terraform を初期化します。

   ```sh
   set -a; . environments/<env>/.env.<env>; set +a
   export TF_DATA_DIR="$PWD/environments/<env>/.terraform"
   terraform -chdir=infra/<cloud> init -backend-config="path=$PWD/environments/<env>/terraform.tfstate"
   ```

4. Google Cloud と Azure のみ: 先にイメージの置き場所を作り、API のイメージを作って送ります(下記)。
5. 適用: `terraform -chdir=infra/<cloud> apply -var-file="$PWD/environments/<env>/<cloud>.tfvars"`(Google Cloud と Azure は `-var api_image_tag=<tag>` を付けます)。独自ドメインを使うときは、出力 `dns_records` のレコードを作ります。
6. 最終的なクライアントの埋め込みコードを書く: `node packages/cli/dist/index.js init --env <env> --public-url <出力 public_url の値>`。
7. 出力 `admin_url` でサインインし、2 段階認証を登録します。

**更新:** 新しいイメージのタグで手順 1、3、4、5 を繰り返します。

**状態ファイル:** 環境ごとにローカルの状態ファイルを持ちます。状態ファイルにはエッジの秘密が入るので、秘密として扱ってください。`production` の環境では、暗号化したリモートのバックエンド(暗号化・版の保持・公開なし・アクセスできる人を絞った S3 バケット、Cloud Storage バケット、Azure のストレージアカウント)に置き、その設定を `terraform init -backend-config` で渡します。詳しくは各モジュールの README にあります。

**管理画面の接続元:** `production` の環境には `--admin-allowed-addresses`(Terraform では `admin_allowed_addresses`)が必要です。運用者が使うネットワークを CIDR 表記で書くか、すべてのアドレスを許すなら `0.0.0.0/0,::/0` と書きます。判定には、API がエッジか信頼するプロキシから得たクライアントのアドレス(SEC-36)を使うので、Azure では上の 1 つ目の確認が前提になります。ほかの環境では任意で、管理用 API がすべてのアドレスに開いているときは `warnings` の出力がそう伝えます。

**環境:** 1 つのアカウントにいくつでも環境(`dev`、`stg`、`prod` など)を置けます。リソース名はすべて `<project>-<env>` で始まり、全世界で一意でなければならない名前にはハッシュの接尾辞が付きます。環境どうしがデータを共有することはありません。

### AWS

```sh
node packages/cli/dist/index.js init --cloud aws --env prod --domain ayumi.example.com \
  --certificate-arn <us-east-1 の ACM 証明書> --admin-allowed-addresses 203.0.113.0/24
terraform -chdir=infra/aws apply -var-file="$PWD/environments/prod/aws.tfvars"
```

エッジ(CloudFront)は常に作られます。`production` の環境には独自ドメインと ACM 証明書が必要です。証明書だけは `us-east-1`(バージニア北部)で発行します。CloudFront が使える証明書は `us-east-1` のものに限られるためです(AWS の仕様)。API、データベース、静的ファイルのバケットは、`region` で指定したリージョン(既定は東京の `ap-northeast-1`)に置かれます。詳細、変数、出力: [infra/aws/README.md](infra/aws/README.md)。

### Google Cloud

```sh
node packages/cli/dist/index.js init --cloud gcp --env prod --gcp-project <プロジェクト ID> \
  --edge on --domain ayumi.example.com --admin-allowed-addresses 203.0.113.0/24
gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com --project <プロジェクト ID>
terraform -chdir=infra/gcp apply -var-file="$PWD/environments/prod/gcp.tfvars" \
  -target='google_artifact_registry_repository.images[0]'
gcloud auth configure-docker <region>-docker.pkg.dev
docker build --platform linux/amd64 -f packages/api/Dockerfile -t "<出力 image_repository>:<tag>" .
docker push "<出力 image_repository>:<tag>"
terraform -chdir=infra/gcp apply -var-file="$PWD/environments/prod/gcp.tfvars" -var api_image_tag=<tag>
```

エッジは任意です(`--edge on|off`。`production` では初期値が on)。エッジには独自ドメインが必要です。エッジなしでは Cloud Run のサービスが `run.app` のアドレスで公開されます。詳細: [infra/gcp/README.md](infra/gcp/README.md)。

### Azure

```sh
node packages/cli/dist/index.js init --cloud azure --env prod --azure-subscription <サブスクリプション ID> --edge on \
  --admin-allowed-addresses 203.0.113.0/24
terraform -chdir=infra/azure apply -var-file="$PWD/environments/prod/azure.tfvars" \
  -target=azurerm_container_registry.api
docker build --platform linux/amd64 -f packages/api/Dockerfile -t "<出力 image_repository>:<tag>" .
docker push "<出力 image_repository>:<tag>"   # Azure CLI でレジストリにサインインしてから
terraform -chdir=infra/azure apply -var-file="$PWD/environments/prod/azure.tfvars" -var api_image_tag=<tag>
```

エッジ(Front Door Standard)は任意で、独自ドメインにはエッジが必要です。最初に全体を適用するときは、ロールの割り当てが反映されるまで、合計で約 3 分待ちます。詳細: [infra/azure/README.md](infra/azure/README.md)。

### データベースごとの復旧できる期間

消去したデータも、データベースの時点復旧の期間が過ぎるまでは復元できます(SPEC §12.4)。

| クラウド     | データベース           | 復旧できる期間                                                      |
| ------------ | ---------------------- | ------------------------------------------------------------------- |
| AWS          | DynamoDB の PITR       | 35 日(AWS の初期値。モジュールは短く設定していません)            |
| Google Cloud | Firestore の PITR      | 7 日                                                                |
| Azure        | Cosmos DB の継続バックアップ | 7 日(`Continuous7Days`)                                     |
| ローカル     | SQLite                 | なし。ファイルを自分でバックアップしてください                      |

### アップロードした画像

運用者がお知らせのためにアップロードした画像(SPEC §8.8)は、環境ごとの非公開の置き場所に保存し、`<公開の URL>/images/<ID>.<拡張子>` で配信します。

| クラウド     | 置き場所                                                                          | 定義                     |
| ------------ | --------------------------------------------------------------------------------- | ------------------------ |
| AWS          | S3 バケット `<project>-<env>-uploads-<接尾辞>`。読むのは CloudFront だけ           | `infra/aws/uploads.tf`   |
| Google Cloud | Cloud Storage バケット `<project>-<env>-uploads-<接尾辞>`。API が読む              | `infra/gcp/uploads.tf`   |
| Azure        | データ用のリソースグループのストレージアカウント、コンテナー `uploads`。API が読む | `infra/azure/uploads.tf` |
| ローカル     | ディレクトリ `environments/<env>/objects`                                         | `ayumi-cx init`          |

出力 `uploaded_image_store` に置き場所の名前が出ます。

- **合計の上限:** `ayumi.json` の `uploadedImageTotalMb`(Terraform では `uploaded_image_total_mb`、環境変数では `AYUMI_IMAGE_TOTAL_MB`)で、保存できる合計のバイト数を決めます。初期値は 100 MiB、0〜1000 で、0 にするとアップロードできなくなります。画像は 500 個まで、1 ファイル 2 MiB までです。
- **画像のアドレスを知っている人なら誰でも、保存した時点から画像を取得できます。** お知らせで使っているかどうかは関係ありません。GPS の位置情報の項目があるファイルは受け付けません。カメラの機種や撮影した日時など、それ以外の情報はファイルに残ります。
- **削除:** お知らせが名前を挙げている画像は削除できません。ただし `campaign:archive` も持つ運用者は、それでも削除できます。削除した後も、エッジは写しを最長 1 日配信することがあり、すでに表示したブラウザーは最長 1 年持っていることがあります。エッジの写しをすぐに消すには、ご自身の管理者の権限で次を実行してください(API の実行時の ID にはこの権限がありません)。
  - AWS: `aws cloudfront create-invalidation --distribution-id <出力 distribution_id> --paths "/images/<ID>.<拡張子>"`
  - Google Cloud(エッジあり): `gcloud compute url-maps invalidate-cdn-cache <project>-<env>-edge --path "/images/<ID>.<拡張子>" --global`
  - Azure(エッジあり): `az afd endpoint purge --resource-group <project>-<env>-rg --profile-name <project>-<env>-fd --endpoint-name <project>-<env>-edge-<接尾辞> --content-paths "/images/<ID>.<拡張子>"`
- **環境を消すとき:** `deletion_protection = true`(初期値)なら、保存した画像は `terraform destroy` で消えません。AWS と Google Cloud では、画像が残っているバケットで destroy が止まります。Azure では、空であっても、データ用のリソースグループのロックがストレージアカウントの削除を断ります。`false` なら、置き場所を画像ごと削除します。
- **公開の URL を変えるとき**(後から独自ドメインを付けるなど): 保存済みのお知らせには古い絶対 URL が残り、古いオリジンを `asset_origins`(`AYUMI_ASSET_ORIGINS`)に入れておかない限り、その画像は配信の前に取り除かれます。新しいアドレスにするには、エディターで画像を入れ直してください。
- **エッジがない場合**(Google Cloud と Azure)、画像が表示されるたびに API のコンテナーへのリクエストになります。

### 会社のアカウントでのログイン(シングルサインオン)

管理コンソールには、OpenID Connect の認証基盤(会社のアカウントを管理する仕組み)1 つを通して、会社のアカウントでもログインできます(SPEC `SEC-27`、`SEC-28`)。使うかどうかは任意で、設定しなければ何も変わりません。

1. 認証基盤に Ayumi を「クライアントシークレットを持つ Web アプリ」として登録します。
   - リダイレクト URI: `<公開 URL>/admin/` のとおり(例: `https://ayumi.example.com/admin/`)
   - 認可の方式: 認可コード(PKCE `S256` 付き)
   - スコープ: `openid email`
   - ID トークンに `email` と `email_verified: true` が入り、RS256 か ES256 で署名されていること
   - クライアントの認証: `client_secret_basic` か `client_secret_post`
2. 発行者(issuer)とクライアント ID を指定して `init` を実行し、クライアントシークレットは標準入力で渡します(フラグの値には書けません)。
   ```bash
   printf '%s' "$CLIENT_SECRET" | npx ayumi-cx init --env prod --non-interactive \
     --oidc-issuer https://id.example.com/tenant --oidc-client-id ayumi-console \
     --oidc-allowed-domains example.com --oidc-client-secret-stdin
   ```
   発行者は書いたとおりの文字列で照合するので、ディスカバリー文書の `issuer` と同じものを書きます。`--oidc-allowed-domains` は任意で、ログインできるメールアドレスのドメインを絞ります。クライアントシークレットはシークレットストア(クラウド)か `.env.<env>`(ローカル)に置かれ、`.tfvars` には入りません。
3. apply すると、コンソールに「会社のアカウントでログイン」が出ます。

シングルサインオンでオペレーターが作られることはありません。先に一人ずつ、認証基盤が返すメールアドレスで招待してください。環境が二要素認証を求めている場合は、Ayumi 自身の二要素認証も必要です。会社のアカウントでログインできることを確かめたら、`--password-sign-in off` で復旧用オーナー以外のパスワードでのログインを止められます(認証基盤が止まっていても `--reset-admin` による復旧は使えます)。このとき API が外へ通信するのは、認証基盤のディスカバリー・公開鍵・トークンの各アドレスだけです。

## クライアントの組み込み

`init` は、選んだプラットフォームごとに 1 ファイルのクライアントと組み込み用のコードを `environments/<env>/clients/` の下に書きます。管理画面の設定ページにも同じものが表示されます。

| プラットフォーム     | ファイル                                    | 組み込み方                                                                                                                                                     |
| -------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web                  | `snippet.html`(`ayumi.mjs`、`ayumi.d.mts`) | `snippet.html` をページに貼ります。版の付いたクライアントのファイルを integrity の値つきで読み込むので、2 つを一緒に扱ってください。ページの Content-Security-Policy でエンドポイントを許可します(SPEC §14.3)。バンドルするアプリは `ayumi.mjs` を import できます。 |
| iOS 15 以上          | `Ayumi.swift`、`AyumiSetup.swift`           | 2 つをアプリのターゲットに加え、起動時に `AyumiSetup.start()` を呼びます。                                                                                     |
| Android(minSdk 23) | `Ayumi.kt`、`AyumiSetup.kt`                 | 2 つをアプリのモジュールに加え、`Application.onCreate` で `AyumiSetup.start(this)` を呼びます。                                                                |
| Flutter 3.22 以上    | `ayumi.dart`、`ayumi_setup.dart`            | 2 つを加え、`AyumiNavigatorObserver` をナビゲーターのオブザーバーに入れます。`runApp` の前に `start` を await しないでください。`ayumi_setup.dart` の先頭に書かれたバックアップ除外の設定に従ってください。このクライアントは iOS と Android で動き、そのプラットフォームとして数えられ、そのプラットフォームのクライアントキーを使います。 |

クライアントの API は、Ayumi 独自の名前を使用します。イベントは `record`、表示は `page` / `screen`、サインインした利用者との紐付けは `setUser`(本人確認の証明付き)、プロフィール属性は `setProfile` です。各クライアントの公開 API は SPEC §14.9 にあります。

## 本人確認の証明

環境の本人確認が `unverified` でない限り、`setUser` には、サインインした利用者についてアプリのバックエンドが発行した証明が必要です(SPEC §5.4)。

```
expiry = epoch seconds, at most 24 hours ahead
proof  = "v1." + expiry + "." + base64url(HMAC-SHA-256(identitySecret,
           "ayumi:identity:v1\n" + environment + "\n" + userId + "\n" + expiry + "\n" + binding))
```

- HMAC の鍵は本人確認用の秘密を**デコードしたバイト列**です(パディング付きの標準 base64)。文字列のまま使ってはいけません。メッセージは UTF-8 です。`environment` は環境名(`AYUMI_ENV`)、`binding` は空文字か、証明を限定する `visitorId` です。
- バックエンドは出力 `identity_secret_ref` が示す場所(`local` では `.env.<env>`)から秘密を読み、値が 2 つあるときは 1 つ目で署名します。

**計算例:** 秘密 `AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=`、環境 `prod`、利用者 ID `user-123`、期限 `1800000000`。

- binding が空 → `v1.1800000000.LinTWKhg-W81Mw4ka5FYGUzTS0mnd9IXqdVND0BO8Ro`
- binding が `3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60` → `v1.1800000000.wo8eN52QWHUKOGtHk3wEC7HCPrtK3epXVa2LfzCfQho`

両方の値を再現できる Node.js の実装です(2026-12-05 に確認)。

```js
import { createHmac } from 'node:crypto'

export function identityProof(secretBase64, environment, userId, expiry, binding = '') {
  const message = `ayumi:identity:v1\n${environment}\n${userId.trim()}\n${expiry}\n${binding}`
  const mac = createHmac('sha256', Buffer.from(secretBase64, 'base64')).update(message, 'utf8').digest('base64url')
  return `v1.${expiry}.${mac}`
}
```

## 自前の配信手段で利用者に届ける

Ayumi が配信するのは、サイト内およびアプリ内のメッセージのみです。プッシュ通知・メール・SMS の機能はなく、自らデータを外部へ送信することもありません。これらの手段で利用者に届ける場合は、自社のバックエンドから Ayumi に「誰がこのセグメントに該当するか」を**照会**し、既存の配信サービスで送信します(SPEC §12.5)。

1. 管理画面で、セグメント(例: 「3 日間来訪がない」)と、スコープ `segment:match` および `events:write` を持つ API キーを作成します。
2. 任意の間隔で、対象の利用者を Ayumi に照会します。1 リクエストあたり 100 人まで指定できます。

   ```sh
   curl -X POST "https://ayumi.example.com/v1/server/segments/match" \
     -H "Authorization: Bearer $AYUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{"segments":["seg_01jf8zs9k4t6v8x0a2c4e6g8hj"],"subjects":[{"userId":"user-123"},{"userId":"user-456"}]}'
   ```

   ```json
   { "results": [{ "known": true, "matched": ["seg_01jf8zs9k4t6v8x0a2c4e6g8hj"] }, { "known": true, "matched": [] }] }
   ```

   結果は `subjects` と同じ順序で返ります。`known: false` は、その利用者のプロフィールが Ayumi に存在しないことを示します。
3. 該当した利用者に、自前の配信サービスで通知します。
4. 送信した事実を、`POST /v1/server/events` でカスタムイベント(例: `notification_sent`)として記録します。これにより、直近に通知した利用者をセグメントから除外したり、お知らせの目標でその後の行動を計測したりできます。

1 つのキーで一度に照会できるのは 2,000 人までで、毎秒 200 人分ずつ回復します。上限を超えると `429` と `Retry-After` が返ります。この照会では、「n 日間来訪がない」を利用者の最終活動時点から起算します。

## 既存の計測コードからの移行

`ayumi-cx migrate` は、既存の計測の呼び出し、スクリプトタグ、メッセージのテンプレート、配信の定義(JavaScript、TypeScript、HTML、Swift、Kotlin、Java、Dart、CSS、JSON)を読み、Ayumi へ移すのに必要なものを書き出します。`--apply` を付けない限りソースは一切変えません。付けた場合も、2 回目の確認のあとで、未コミットの変更がないファイルだけを変えます。

```sh
# 1. 何も書かずに分析する
node packages/cli/dist/index.js migrate --source ./src --dry-run
# 2. 選んだもの(または --all)を変換して書き出す
node packages/cli/dist/index.js migrate --source ./src --all --out ./ayumi-migration --agent-plan --env dev
```

出力フォルダーには、`report.md` / `report.json`、`events.json`(イベントの一覧)、`loggers/` の下にプラットフォームごとの型付きのロガー、`patches/*.patch`(標準のツールで当てたり戻したりできる差分)、`content/` の下に無害化したメッセージ、`import.json`(管理画面の取り込み用の下書きのお知らせとセグメント。取り込みは下書きしか作りません)、`--agent-plan` を付けたときは AI のコーディングエージェント向けの `migration-plan.md` が入ります。変換する対象は、`--receiver`、`--call`、`--tag-origin`、`--definitions`、`--all` で選びます。スクリプトタグを置き換えるには `--env <name>`、または `--endpoint` と `--client-key` も必要です。すべての指定は `migrate --help` で確認できます。

この手順は、AI のコーディングエージェントと対話しながら進めることもできます。このリポジトリのルートで、スキル `ayumi-migrate` を起動します(Claude Code では `/ayumi-migrate`、Codex では `$ayumi-migrate`)。エージェントは、何かを書き出す前に分析の結果を見せ、アプリケーションは承認を得てから変更します。`import.json` の取り込みと公開は、管理画面で自分で行います。

## 秘密の入れ替えと復旧

- **クライアントキー:** `init --env <env> --rotate-client-keys` のあと適用し、埋め込みコードを配り直します。
- **エッジの秘密:** `secret_versions.edge` を `apply` 1 回につき 1 だけ上げます。通信は途切れません。
- **漏れたときのトークン・本人確認用の秘密:** `secret_versions.token` または `secret_versions.identity` を上げて適用します。発行済みの判定トークンや本人確認の証明はその場で通らなくなります。
- **途切れのない計画的な入れ替え(トークン・本人確認用の秘密):** クラウドのツールで `旧,新`、次に `新,旧`、最後に `新` を保存し、そのたびに API のインスタンスを再起動します。クラウドごとの具体的なコマンドは各モジュールの README にあります。この手順の間は `secret_versions` を上げないでください。
- **マスターの秘密**は入れ替えできません。これなしで復元したバックアップは読めません。
- **オーナーがサインインできなくなったとき:** `init --env <env> --reset-admin --admin-email <復旧用のオーナー>` が新しい復旧用パスワードのハッシュを書き、`secret_versions.recovery_password` を上げます。そのあと適用します(ローカルではサーバーを再起動)。API はそのアドレスを有効なオーナーにし、2 段階認証を外し、セッションを無効にして、監査ログに記録します。つまり、復旧にはクラウドアカウントへデプロイできる権限が必要で、必ず記録が残ります。

## クラウド利用料の月額の目安

> **これは見積もりの目安で、確定した金額ではありません。** 単価は **2026-12-05** に各事業者の公式の公開価格(下のリンク)から読みました。米ドル、従量課金、税抜き、長期利用の割引や無料トライアルのクレジットなしです。**常設の無料枠は差し引いていません**(各表の下に並べています)。そのため小さな環境では表より安くなることがほとんどです。価格は変わりますし、実際の請求は通信量、データの大きさ、設定で決まります。ここにある数字は実際のデプロイで測ったものではありません。各事業者の料金計算ツールでも確かめ、請求額の予算アラートを設定してください。

### 前提にした通信量と仮定

API リクエストが月に **100 万件**と **1,000 万件**の 2 通りを示します(API リクエストは `/v1/*` への 1 回の呼び出しで、たとえばイベントのまとまりの送信や表示の判定です)。API リクエスト 1 件あたり次を仮定しています。

| 仮定                              | 値                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| データベースの読み書き            | 1 KB 以下の読み取り 2 回と書き込み 8 回(SPEC §4.4 のリクエストごとの保存の上限)                     |
| Cosmos DB の要求ユニット          | 読み取り 1 回 2 RU、書き込み 1 回 6 RU で、1 件あたり 52 RU(仮定です。`x-ms-request-charge` ヘッダーで実測してください) |
| Firestore の期限切れによる削除    | 1 件あたり 3 回(イベントとライブフィードの写しが期限切れになる)                                     |
| 計算時間                          | Lambda(1024 MB)で 1 件 50 ミリ秒。Cloud Run(1 vCPU、1 GiB)は課金が 100 ミリ秒単位の切り上げなので 1 件 100 ミリ秒(静的ファイルのリクエストも同じ) |
| 静的ファイルのリクエスト          | API リクエスト 1 件につき 0.1 件、1 件 25 KB。Google Cloud と Azure では API のコンテナーが配るので、コンテナーには API リクエスト 100 万件あたり 110 万件が届く |
| 訪問者へ送るデータ                | API リクエスト 100 万件あたり 4.5 GB(API の応答 1 件 2 KB と静的ファイル)                           |
| 訪問者から届くデータ              | API リクエスト 100 万件あたり 1 GB                                                                    |
| ログ                              | API リクエスト 100 万件あたり 0.4 GB                                                                  |
| 保存するデータ                    | 月 100 万件あたり 15 GB(イベントを 180 日保存したときの落ち着いた状態)。時点復旧の保存量も同じと仮定 |
| 1 か月                            | 730 時間                                                                                              |

GiB で課金されるものも GB として計算しています(差は 8 % 未満なので無視しています)。含めていないもの: 1 KB を超えるリクエスト本文、大きなプロフィール、管理画面の通信、セグメントの照会(対象 1 人につきデータベースの読み取り 1 回、SPEC §12.5)、イメージのビルド、静的ファイルの S3 保存(数 MB)、インスタンス起動時のパラメーターストアと鍵管理へのリクエスト、アップロードした画像(保存、置き場所への書き込みと削除、利用者への転送)、税。

管理画面の通信は少ないものの、データベースを読みます。お知らせの一覧を開くと、表示するページ(お知らせのドキュメント 50 個まで)、公開の項目(公開中か一時停止中のお知らせ 1 件につき 1 個。アーカイブのタブ以外では、一覧の要求のたびにすべて読みます)と、状態ごとの件数のもとになるドキュメント(アーカイブしていないお知らせ 1 件につき 1 個、500 個まで。件数のためにアーカイブは読みません)を読みます。一覧の数字は `GET /analytics/campaigns` の 1 回の要求から取り、これは公開中のお知らせ 1 件につき、バリアント 2 つ・ホールドアウトあり・カウンターの分割が既定の 4 のとき、ドキュメントを最大 16 個(レコード、バリアントの本文、公開の項目、カウンター 12 個)読みます。タブの切り替え、名前の絞り込み、ページ送りでは表示するページと公開の項目だけを読み、件数を読み直すのはライフサイクルの操作のあとだけです。たとえば、お知らせ 20 件のうち 5 件が公開中なら、一覧を開くと約 105 個のドキュメントを読み、タブを切り替えるたびに約 25 個を読みます。ナビゲーションの公開中の件数も同じ件数から出します。一覧以外の画面で、開いたナビゲーションが最初に数を出すときに `GET /campaigns?limit=1&counts=true` で 1 回求め(ナビゲーションをアイコンだけに畳んでいる間は求めません)、編集画面でライフサイクルの操作をしたあとは、一覧の外で次に数を出すときにもう 1 回求めます。これは件数のもとになるドキュメントと公開の項目を読みます(上の例で 25 個、お知らせ 500 件のうち 5 件が公開中なら約 505 個)。「探す・実行する」のダイアログは、サインインしてから最初に開いたときに `GET /campaigns?limit=3` を 1 回送り、新しく作った 3 件のお知らせを出します(お知らせのドキュメント 3 個と公開の項目。上の例で 8 個)。ほかの画面からお知らせの編集画面を開くと、承認の設定の変化を拾うために `GET /auth/session` を 1 回送ります(直前 5 秒以内に読んでいれば、または読んでいる最中なら送りません)。これはドキュメントを 4〜5 個(ログインの記録 2 回、オペレーター 2 回、パスワードを決めるリンクを出した人 0〜1 回)読み、承認が `off` でなければ承認できる人を数えるためにオペレーター全員のドキュメント(200 個まで)も読みます。編集画面のアドレスを直接開いたときは、最初の 1 回のほかには送りません。

### AWS(`ap-northeast-1`、東京)

| 項目                                           | 単価                               | 100 万件 | 1,000 万件 |
| ---------------------------------------------- | ---------------------------------- | -------: | ---------: |
| CloudFront の HTTPS リクエスト(日本)         | $0.012 / 1 万件                    |    $1.32 |     $13.20 |
| CloudFront から訪問者へのデータ転送(日本)    | $0.114 / GB(最初の 10 TB)        |    $0.51 |      $5.13 |
| CloudFront からオリジンへのデータ転送(日本)  | $0.060 / GB                        |    $0.06 |      $0.60 |
| API Gateway HTTP API                           | $1.29 / 100 万件(最初の 3 億件)  |    $1.29 |     $12.90 |
| Lambda のリクエスト                            | $0.20 / 100 万件                   |    $0.20 |      $2.00 |
| Lambda の実行時間(arm64)                     | $0.0000133334 / GB 秒              |    $0.67 |      $6.67 |
| DynamoDB オンデマンドの読み取り                | $0.1425 / 100 万 RRU               |    $0.29 |      $2.85 |
| DynamoDB オンデマンドの書き込み                | $0.715 / 100 万 WRU                |    $5.72 |     $57.20 |
| DynamoDB の保存                                | $0.285 / GB 月                     |    $4.28 |     $42.75 |
| DynamoDB の時点復旧                            | $0.228 / GB 月                     |    $3.42 |     $34.20 |
| CloudWatch Logs の取り込み                     | $0.76 / GB                         |    $0.30 |      $3.04 |
| CloudWatch Logs の保存                         | $0.033 / GB 月                     |    $0.01 |      $0.13 |
| **合計**                                       |                                    | **$18.07** | **$180.67** |
| WAF(`enable_waf`。`production` では初期値で有効): Web ACL + ルール 1 つ + リクエスト | 月 $5 + $1、$0.60 / 100 万件 | +$6.66 | +$12.60 |

計算式(100 万件の列): エッジのリクエスト 110 万件 × $0.012 / 1 万件、4.5 GB × $0.114、1 GB × $0.060、100 万件 × $1.29 / 100 万件、100 万件 × $0.20 / 100 万件、100 万件 × 0.05 秒 × 1 GB × $0.0000133334、200 万 RRU × $0.1425 / 100 万、800 万 WRU × $0.715 / 100 万、15 GB × $0.285、15 GB × $0.228、0.4 GB × $0.76、0.4 GB × $0.033。1,000 万件の列はどの行も 10 倍です。

- **価格表にある無料枠(差し引いていません):** DynamoDB の保存は最初の 25 GB 月、CloudFront Functions は最初の 200 万回。
- **使っていなくてもかかるもの(`always_billed`):** テーブルの保存と時点復旧、バケットのファイルと残している旧版、保存したアップロードの画像、保存したログ、モジュールが作る Web ACL(月 $6。`production` の環境では初期値で作られます。`waf_policy_id` で手持ちの Web ACL を付けるときは作りません)。それ以外は使った分だけです。
- **支出の上限(`SEC-37`)がいくらに当たるか**(初期値で 1 か月通して): API のステージは毎秒 50 件まで、月 1 億 3,140 万件まで通します。そのとき API Gateway $169.51、Lambda のリクエスト $26.28、Lambda の実行時間 $87.60(1 件 50 ミリ秒)、CloudFront のリクエスト $157.68 です。テーブルは読み取り・書き込みとも毎秒 400 ユニットまでで、月に書き込み最大 $751.61、読み取り最大 $149.80 です。保存データとログはこれとは別に増えます。静的ファイルとアップロードした画像へのリクエストと CloudFront のデータ転送には、`enable_waf` で接続元アドレスごとに制限しない限り**上限がありません**。保存する画像は `uploaded_image_total_mb` までです。
- 出典: AWS Price List API の価格ファイル([Lambda](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/ap-northeast-1/index.json)、[API Gateway](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonApiGateway/current/ap-northeast-1/index.json)、[DynamoDB](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonDynamoDB/current/ap-northeast-1/index.json)、[CloudWatch](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonCloudWatch/current/ap-northeast-1/index.json)、[WAF](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/awswaf/current/ap-northeast-1/index.json)、[CloudFront](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonCloudFront/current/index.json))。読みやすい料金ページ: [Lambda](https://aws.amazon.com/lambda/pricing/)、[API Gateway](https://aws.amazon.com/api-gateway/pricing/)、[DynamoDB](https://aws.amazon.com/dynamodb/pricing/on-demand/)、[CloudFront](https://aws.amazon.com/cloudfront/pricing/)、[CloudWatch](https://aws.amazon.com/cloudwatch/pricing/)、[WAF](https://aws.amazon.com/waf/pricing/)。

### Google Cloud(`asia-northeast1`、東京)

| 項目                                           | 単価                                    | 100 万件 | 1,000 万件 |
| ---------------------------------------------- | --------------------------------------- | -------: | ---------: |
| Cloud Run のリクエスト                         | $0.40 / 100 万件                        |    $0.44 |      $4.40 |
| Cloud Run の CPU(リクエスト単位の課金)       | $0.000024 / vCPU 秒                     |    $2.64 |     $26.40 |
| Cloud Run のメモリ                             | $0.0000025 / GiB 秒                     |    $0.28 |      $2.75 |
| Firestore のドキュメント読み取り               | $0.038 / 10 万件                        |    $0.76 |      $7.60 |
| Firestore のドキュメント書き込み               | $0.115 / 10 万件                        |    $9.20 |     $92.00 |
| Firestore の期限切れ(TTL)による削除          | $0.013 / 10 万件                        |    $0.39 |      $3.90 |
| Firestore の保存データ                         | $0.115 / GiB 月                         |    $1.73 |     $17.25 |
| Firestore の時点復旧データ                     | $0.195 / GiB 月                         |    $2.93 |     $29.25 |
| インターネットへのデータ転送(プレミアム ティア、アジア向け) | $0.12 / GiB(最初の 1 TiB) |    $0.54 |      $5.40 |
| Cloud Logging                                  | $0.50 / GiB(30 日分の保存を含む)      |    $0.20 |      $2.00 |
| Secret Manager、有効な版 4 つ                  | $0.000082192 / 版・時間                 |    $0.24 |      $0.24 |
| Artifact Registry、イメージ 1 GiB              | $0.000136986 / GiB 時間                 |    $0.10 |      $0.10 |
| **合計(エッジなし)**                         |                                         | **$19.45** | **$191.29** |
| エッジ(`enable_edge`): 転送ルール             | 最初の 5 つまで $0.025 / 時間           |  +$18.25 |    +$18.25 |
| エッジ: ロードバランサーのデータ処理(東京)   | 受信・送信とも $0.012 / GiB             |   +$0.07 |     +$0.66 |
| エッジ: Cloud CDN のキャッシュ参照             | $0.0075 / 1 万件                        |   +$0.08 |     +$0.75 |
| Cloud Armor(`enable_waf`。エッジのある `production` では初期値で有効): ポリシー + ルール 2 つ + リクエスト | ポリシー $0.006849315 / 時間、ルール $0.001369863 / 時間、$0.75 / 100 万件 | +$7.82 | +$15.25 |

計算式(100 万件の列): 110 万件 × $0.40 / 100 万件、110 万件 × 0.1 秒 × 1 vCPU × $0.000024、110 万件 × 0.1 秒 × 1 GiB × $0.0000025、200 万件 ÷ 10 万 × $0.038、800 万件 ÷ 10 万 × $0.115、300 万件 ÷ 10 万 × $0.013、15 GiB × $0.115、15 GiB × $0.195、4.5 GiB × $0.12、0.4 GiB × $0.50、4 × $0.000082192 × 730、1 × $0.000136986 × 730。エッジ: $0.025 × 730、5.5 GiB × $0.012、10 万件 ÷ 1 万 × $0.0075。Cloud Armor: $0.006849315 × 730 + 2 × $0.001369863 × 730 + 110 万件 × $0.75 / 100 万件。エッジがあると静的ファイルは CDN のキャッシュから $0.12 ではなく $0.09 / GiB で送られ、その多くは Cloud Run まで届かなくなりますが、表では高い方の単価とコンテナーへの 110 万件のままにしています。合計は、その上の四捨五入した各行を足したものです。

- **料金ページにある無料枠(差し引いていません):** Cloud Run は月 18 万 vCPU 秒、36 万 GiB 秒、200 万リクエスト(us-central1 の価格が基準)。Firestore はプロジェクトに 1 つのデータベースについて 1 日 5 万読み取り、2 万書き込み、2 万削除と 1 GiB の保存。Cloud Logging はプロジェクトごとに月 50 GiB。Secret Manager は有効な版 6 つと月 1 万回の読み出し。Artifact Registry は 0.5 GiB。
- **使っていなくてもかかるもの(`always_billed`):** Firestore の保存・索引・復旧用の履歴、有効な秘密の版、保存したログとコンテナーイメージとアップロードした画像、エッジがあるときの転送ルール(月 $18.25)、Cloud Armor があるときのポリシーとルール(月 $7.00)。Cloud Run は、アクセスがなければインスタンス数が 0 になり、計算資源の料金はかかりません。転送ルールに割り当てた固定 IP アドレスには料金がかかりません。
- **支出の上限(`SEC-37`)がいくらに当たるか:** 計算資源は `max_instances`(10)× 1 vCPU × 1 GiB までで、1 か月負荷がかかり続けても CPU $630.72、メモリ $65.70 が最大です。**Firestore には運用者が決められる上限がありません**。Cloud Run のリクエスト数も、10 インスタンス × 同時 40 件でさばける量でしか抑えられません。目安として、毎秒 100 件が 1 か月続くごと(2 億 6,280 万件)に、上の仮定で Cloud Run のリクエスト約 $115.63(静的ファイルを含めてコンテナーへ 2 億 8,908 万件)、ドキュメント読み取り $199.73、書き込み $2,417.76、期限切れの削除 $102.49 が加わります。エッジがないと、アップロードした画像が表示されるたびに、Cloud Run のリクエストと Cloud Storage の読み取りが 1 回ずつ増えます。保存する画像は `uploaded_image_total_mb` までです。プロジェクトに請求額の予算アラートを設定してください。
- 出典: [Cloud Run](https://cloud.google.com/run/pricing)、[Firestore](https://cloud.google.com/firestore/pricing)(Standard エディション。プロバイダーの初期値)、[ネットワークとロードバランサー](https://cloud.google.com/vpc/network-pricing)、[Cloud CDN](https://cloud.google.com/cdn/pricing)、[Cloud Armor](https://cloud.google.com/armor/pricing)、[Secret Manager](https://cloud.google.com/secret-manager/pricing)、[Artifact Registry](https://cloud.google.com/artifact-registry/pricing)、[Cloud Logging](https://cloud.google.com/stackdriver/pricing)。

### Azure(`japaneast`)

| 項目                                                 | 単価                               | 100 万件 | 1,000 万件 |
| ---------------------------------------------------- | ---------------------------------- | -------: | ---------: |
| Container Apps の vCPU、レプリカ 1 つ(0.5 vCPU)を 1 か月 | $0.000024 / vCPU 秒(稼働中)  |   $31.54 |     $31.54 |
| Container Apps のメモリ、レプリカ 1 つ(1 GiB)を 1 か月 | $0.000003 / GiB 秒              |    $7.88 |      $7.88 |
| Container Apps のリクエスト                          | $0.40 / 100 万件                   |    $0.44 |      $4.40 |
| Cosmos DB サーバーレスの要求ユニット                 | $0.285 / 100 万 RU                 |   $14.82 |    $148.20 |
| Cosmos DB の保存データ                               | $0.2825 / GB 月                    |    $4.24 |     $42.38 |
| Cosmos DB の継続バックアップ(7 日)                 | $0                                 |    $0.00 |      $0.00 |
| Log Analytics の取り込み                             | $3.34 / GB                         |    $1.34 |     $13.36 |
| Key Vault の操作(約 1 万回)                        | $0.03 / 1 万回                     |    $0.03 |      $0.03 |
| Container Registry Basic                             | $0.1666 / 日                       |    $5.07 |      $5.07 |
| Container Registry の保存、1 GB                      | $0.10 / GB 月                      |    $0.10 |      $0.10 |
| インターネットへのデータ転送                         | $0.12 / GB(最初の 100 GB の後)   |    $0.54 |      $5.40 |
| **合計(エッジなし)**                               |                                    | **$66.00** | **$258.36** |
| エッジ(`enable_edge`): Front Door Standard の基本料金 | 月 $35                           |  +$35.00 |    +$35.00 |
| エッジ: Front Door のリクエスト(ゾーン 2、日本を含むアジア太平洋) | $0.0108 / 1 万件(最初の 2 億 5,000 万件) | +$1.19 | +$11.88 |
| エッジ: Front Door から訪問者へのデータ転送(ゾーン 2) | $0.115 / GB(最初の 10 TB)      |   +$0.52 |     +$5.18 |
| エッジ: Front Door からオリジンへのデータ転送(ゾーン 2) | $0.06 / GB                     |   +$0.06 |     +$0.60 |
| WAF ポリシー(`enable_waf`。エッジのある `production` では初期値で有効) | 確認できず(下記)                 |        — |          — |

計算式(100 万件の列): 2,628,000 秒 × 0.5 vCPU × $0.000024、2,628,000 秒 × 1 GiB × $0.000003、110 万件 × $0.40 / 100 万件、5,200 万 RU × $0.285 / 100 万、15 GB × $0.2825、0.4 GB × $3.34、1 × $0.03、$0.1666 × 30.42 日、1 GB × $0.10、4.5 GB × $0.12。エッジ: $35、110 万件 ÷ 1 万 × $0.0108、4.5 GB × $0.115、1 GB × $0.06。エッジの行は直接のデータ転送の行とコンテナーへの 110 万件に上乗せしており、高めの見積もりです。合計は、その上の四捨五入した各行を足したものです。

- **レプリカ 1 つを 1 か月動かす理由:** アプリのインスタンス数が 0 になるのは、アクセスのない時間が一定以上続いたあとだけです。この通信量(平均で毎秒 0.4 件と 3.9 件)では、レプリカが 1 か月ずっと稼働中の単価で動くと仮定しました。ほとんど待機しているなら待機中の単価 $0.000003 / vCPU 秒になります(レプリカ 1 つの vCPU で月 $3.94)。リクエストの間隔が長ければインスタンス数が 0 になり、計算資源の料金はかかりません。
- **無料枠(差し引いていません):** Container Apps はサブスクリプションごとに月 18 万 vCPU 秒、36 万 GiB 秒、200 万リクエスト。Log Analytics は月 5 GB までの取り込みと 31 日の保持(初期値の `log_retention_days` 30 日はこの中に収まります)。インターネットへのデータ転送は月 100 GB まで。
- **使っていなくてもかかるもの(`always_billed`):** Cosmos DB の保存データ、ストレージアカウントのアップロードした画像、Log Analytics のデータ、Key Vault の操作、コンテナーレジストリ(月 $5.07)、エッジがあるときの Front Door の基本料金(月 $35)と WAF ポリシー。アプリは、アクセスがなければインスタンス数が 0 になります。
- **支出の上限(`SEC-37`)がいくらに当たるか:** 計算資源は `max_instances`(10)レプリカまでで、1024 MB のとき 1 か月負荷がかかり続けても vCPU $315.36、メモリ $78.84 が最大です。**Cosmos DB サーバーレスには運用者が決められる上限がなく**、Log Analytics の取り込みにもありません。目安として、毎秒 100 件が 1 か月続くごと(2 億 6,280 万件)に、上の仮定で Container Apps のリクエスト約 $115.63(静的ファイルを含めて 2 億 8,908 万件)、Cosmos DB の要求ユニット $3,894.70 が加わります(エッジがあれば Front Door のリクエスト $283.82 も)。エッジがないと、アップロードした画像が表示されるたびに、Container Apps のリクエストと blob の読み取りが 1 回ずつ増えます。保存する画像は `uploaded_image_total_mb` までです。リソースグループに予算アラートを設定してください。
- **確認できなかったもの:** Front Door **Standard** に付ける WAF ポリシーの価格。Azure の WAF の料金ページには Front Door(クラシック)の価格と、Front Door Premium には WAF が含まれることが書かれていますが、Standard については書かれていません。`enable_waf` を有効にする前に [Azure の料金計算ツール](https://azure.microsoft.com/en-us/pricing/calculator/)で確かめてください。アプリから Front Door へのデータ転送も見積もっていません。
- 出典: [Azure Retail Prices API](https://prices.azure.com/api/retail/prices)(サービスと `japaneast` で絞り込み)と、[Container Apps](https://azure.microsoft.com/en-us/pricing/details/container-apps/)、[Cosmos DB](https://azure.microsoft.com/en-us/pricing/details/cosmos-db/serverless/)、[Front Door](https://azure.microsoft.com/en-us/pricing/details/frontdoor/)、[Web Application Firewall](https://azure.microsoft.com/en-us/pricing/details/web-application-firewall/)、[Azure Monitor](https://azure.microsoft.com/en-us/pricing/details/monitor/)、[Key Vault](https://azure.microsoft.com/en-us/pricing/details/key-vault/)、[Container Registry](https://azure.microsoft.com/en-us/pricing/details/container-registry/)、[帯域幅](https://azure.microsoft.com/en-us/pricing/details/bandwidth/)の料金ページ。

### ローカル

ローカルで動かす場合、クラウドの料金は発生しません。

## 開発

リポジトリは pnpm のワークスペースです(Node.js 24、TypeScript strict、ES モジュール)。変更する人と AI のコーディングエージェント向けの手引きは [AGENTS.md](AGENTS.md) にあります。

| 検査                                         | コマンド                                                                                             |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| インストール                                 | `pnpm install --frozen-lockfile`                                                                     |
| ビルド(各パッケージ、続いて `build/`)      | `pnpm build`                                                                                         |
| リント(ESLint とソースの規則)              | `pnpm lint`                                                                                          |
| 型検査                                       | `pnpm typecheck`                                                                                     |
| 単体テスト(Vitest)                         | `pnpm test`                                                                                          |
| E2E テスト(Playwright。先にビルドする)     | `pnpm e2e`(初回は `pnpm --filter @ayumi-cx/e2e exec playwright install chromium`)                  |
| ネイティブのクライアントのテスト(XCTest、JUnit、`flutter test`) | `pnpm test:native`                                                              |
| 整形                                         | `pnpm format:check` / `pnpm format`                                                                  |
| ソースの規則だけ                             | `node scripts/check-source-rules.mjs`                                                                |
| 適合性テストのデータが変わっていないこと     | `pnpm conformance:check`                                                                             |
| Terraform(クラウドごと)                    | `terraform -chdir=infra/<cloud> fmt -check -recursive`、`init -backend=false`、`validate`、`test`    |

変更が完了したと言えるのは、ビルド、リント、型検査、単体テスト、E2E テストが手元ですべて通ったときです。ネイティブのクライアントや CLI のコード生成に触れたときは `pnpm test:native` も通す必要があります。ソースの規則は、既存の商用製品の名前やそれとの比較をリポジトリのどこにも書かないこと、作りかけの印を残さないこと、2 つの README 以外に金額を書かないことを求めます。動作を変えるときは、まず `SPEC.md` を変えます。

## 脆弱性の報告

セキュリティの問題は公開の Issue に書かないでください。[GitHub の非公開の脆弱性報告](https://github.com/shin-yahoojp/ayumi-cx/security/advisories/new)から、影響する版、再現の手順、想定される影響を添えて送ってください。

## ライセンス

[MIT License](LICENSE)。Copyright (c) 2026 The Ayumi Authors.
