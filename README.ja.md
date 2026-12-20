# Ayumi

[English](README.md)

Ayumi は、Web サイトとアプリにおける行動計測と、サイト内・アプリ内の接客(ポップアップ、バナー、アプリ内メッセージ)のためのオープンソース基盤です。すべての処理が自社のクラウドアカウント(AWS、Google Cloud、Azure)内で完結し、外部 SaaS に依存しません。ページ閲覧、タップ、顧客属性などのデータを、自社アカウントの外部へ送信することはありません。ソフトウェアは無償で、発生する費用はクラウドの利用料のみです。

> **現在の版: 0.1.6(試験版)。** 動作は仕様で定め、[開発](#開発)に書いたテストで確かめていますが、まだ本番で運用した実績はありません。AWS のスタックは、開発用のアカウント 1 つに適用して動かしています。Google Cloud と Azure のスタックは、資格情報なしで動く Terraform のテストだけを通しています。iOS と Android のクライアントは、シミュレーターと単体テストで確かめていて、実機ではまだ確かめていません。1.0 までに変わることがあります。役に立った場合は、[GitHub](https://github.com/shin-yahoojp/ayumi-cx) でスターを付けていただけると、ほかのチームが見つけやすくなります。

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
- [プッシュ通知](#プッシュ通知)
- [メール配信](#メール配信)
- [自前の配信手段で利用者に届ける](#自前の配信手段で利用者に届ける)
- [分析用のデータの書き出し](#分析用のデータの書き出し)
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
- **アプリへのプッシュ通知(任意)** — 自社の iOS と Android のアプリへ、Firebase Cloud Messaging を通してプッシュ通知を送ります。お知らせと同じように承認を受け、外から呼び出せない送信用のワーカーが 1 回だけ送ります。ワーカーは鍵のファイルを使わず、クラウドの ID で Google に認証します。設定していない間は何も送りません。
- **メール配信** — 自社で同意と本人確認を済ませた宛先を登録し、管理画面で対象と文面を確認して、クラウドに設定した配信サービスから送れます。
- **自社の分析基盤への書き出し(任意)** — 受信したイベントを、消去の記録とあわせて、1 時間ごとの圧縮ファイルとして自社のクラウドアカウント内の非公開のバケットまたはコンテナーに書き出します。自社の問い合わせ用ツールがそれを読みます。有効にするまでは何も書き出しません。
- **自前の配信手段との連携** — SMS、そのほかの手段については、各利用者がどのセグメントに該当するかを自社のバックエンドから照会し、自前の配信手段で送信できます。これらについて Ayumi 自体がデータを外部へ送信することはありません。
- **変更管理** — ロールと権限、公開前の承認、改ざんを検知できる監査ログ。
- **管理画面** — API と同一オリジンで配信するシングルページアプリケーション。
- **単一ファイルのクライアント 4 種** — Web(TypeScript)、iOS(Swift)、Android(Kotlin)、Flutter(Dart)。挙動は、共通の適合性テストデータで統一しています。
- **CLI `ayumi-cx`** — `init` は環境 1 つ分の設定とクライアントファイルを生成し、`migrate` は既存の計測コードを解析して Ayumi への移行を準備します。
- **Terraform** — クラウドごとに自己完結したモジュールを 1 つ、環境ごとに分離したスタックを 1 つ提供します。

バージョン 1 の対象外は SMS、Web プッシュ、外部への Webhook、他のサービスへ送るエクスポート(自社の保管先へのファイルの書き出しは、上記の任意の機能です)、運用者のスクリプトを含むメッセージ、サイトをまたぐ識別子です（SPEC §1.5）。

## 原則とセキュリティ

要点は次のとおりです。

- **運用者が通信先を管理します。** クライアントの接続先は自社の Ayumi エンドポイントです。計測データは自社アカウントに保存します。シングルサインオンを有効にすると指定の認証基盤と通信し、メール配信を有効にすると指定のサービスに送信元、宛先、件名、本文を渡します。 プッシュ通知を有効にすると、外から呼び出せない送信用のワーカーが、端末のトークン、通知の文面とリンク、開封の確認用のトークンだけを Firebase Cloud Messaging へ送ります(AWS と Azure では、その前にクラウドの ID を Google のトークン交換で引き換えます)。プロフィールのデータは送りません。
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
| API            | `packages/api`                               | HTTP API(Hono)。保存先はメモリ、SQLite、DynamoDB、Firestore、Cosmos DB。プッシュ通知の送信用のワーカーと書き出し用のワーカー(公開のアドレスを持たない入口)。 |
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
8. 任意: プッシュ通知を使う場合は、[プッシュ通知](#プッシュ通知)の手順に進みます。自社の分析基盤へデータを書き出す場合は、[分析用のデータの書き出し](#分析用のデータの書き出し)に進みます。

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

## プッシュ通知

Ayumi は、自社の iOS と Android のアプリへ、**Firebase Cloud Messaging(FCM)** を通してプッシュ通知を送れます(SPEC §7.12–§7.15)。任意の機能で、設定するまでは働きません。iOS の端末へは、アプリのチームが Firebase に登録した Apple の鍵を使い、FCM が APNs を通して届けます。Ayumi がその鍵を扱うことはなく、ほかのプッシュの配信サービスにも接続せず、Web プッシュもありません。

仕組みは次のとおりです。

- **登録:** アプリは自分の Firebase SDK からトークンを受け取り、`setPushToken` で Ayumi に渡します。クライアントはそれをクライアントキーとともに `POST /v1/push/devices` へ送ります。Ayumi はトークンを暗号化して、アプリのインストールごとに 1 つ保存し、アプリが最後に登録してから 60 日で消します(クライアントは少なくとも 30 日ごとに登録し直します)。
- **プッシュ通知の作成と承認:** 運用者は、タイトル、本文、任意のリンクを書き、プラットフォームとセグメントを選び、すぐに送るか時刻を指定します。お知らせと同じく別の運用者の承認が必要で、送るのは承認された内容だけです。1 台の端末が 1 つのプッシュ通知で受け取るのは多くても 1 回で、既定では 24 時間に 1 回までです(プッシュ通知ごとに、168 時間に 20 回まで広げられます)。文面は書式のないテキストで、名前などの差し込みはできません。文面が Google と Apple のサーバーを通るため、メールアドレスやカード番号を含む文面は受け付けません。
- **送信:** 外から呼び出せない **送信用のワーカー** を、クラウドのスケジューラーが 1 分ごと(Azure では 5 分ごと)に起動します。ワーカーは 500 台ずつ区切って送り、途中で止まっても同じ区切りを二度送ることはありません。Google と通信するのはこのワーカーだけで、通信先は `fcm.googleapis.com` と、AWS と Azure ではそれに加えて `sts.googleapis.com` と `iamcredentials.googleapis.com` だけです。
- **鍵のファイルは使いません:** ワーカーは自分のクラウドの ID で認証します。Google Cloud では自分のサービスアカウント、AWS と Azure では Workload Identity Federation で自分の AWS のロールまたは Azure のマネージド ID を使い、そのうえで鍵を持たないサービスアカウントに成り代わります。プッシュ通知を設定していて `GOOGLE_APPLICATION_CREDENTIALS` が設定されていると、Ayumi は起動しません。Firebase のプロジェクトでは、送信に使う ID(Google Cloud ではワーカーのサービスアカウント、AWS と Azure では鍵を持たないサービスアカウント)に、`cloudmessaging.messages.create` という 1 つの権限だけを持つカスタムロールを付けます。この ID にできるのはメッセージを送ることだけです。
- **開封:** メッセージには署名した開封の確認用のトークンが入っています。`pushOpened` はそれを `push_open` のイベントとして記録し、プロフィールごとに 1 回だけ数えます。レポートで開いた数を確かめられ、「通知を開いた人」をセグメントの条件にもできます。

### アプリでの組み込み

これまでどおり先に `start` を呼びます。そのうえで、Firebase SDK が知らせるトークンと、開かれた通知を Ayumi に渡します。

```swift
// iOS: messaging(_:didReceiveRegistrationToken:) の中で
Ayumi.shared.setPushToken(fcmToken)
// userNotificationCenter(_:didReceive:withCompletionHandler:) の中で
if let url = Ayumi.shared.pushOpened(response.notification.request.content.userInfo) { open(url) }
```

```kotlin
// Android: メッセージングのサービスの onNewToken の中で
Ayumi.setPushToken(token)
// 起動するアクティビティの onCreate と onNewIntent の中で
Ayumi.pushOpened(intent.extras)?.let { openLink(it) }
```

```dart
// Flutter: メッセージングのプラグインのトークンの通知、getInitialMessage、通知から開いたときの通知の中で
Ayumi.instance.setPushToken(token);
final link = Ayumi.instance.pushOpened(message.data);
```

クライアントがリンクを返すのは、リンクの決まりを満たすときだけで、自分でリンクを開くことはありません。利用者がアプリの中で通知を切ったときは、Firebase SDK でもトークンを削除してください。`optOut()` を呼ぶと、クライアントは登録の削除を Ayumi に 1 回だけ依頼します。管理画面の「設定」にも同じコード片を表示します。

### 設定の手順

Firebase のプロジェクトは、ふつうアプリのチームのものです。下の Google Cloud のコマンドは、そのプロジェクトで `roles/iam.roleAdmin` と `resourcemanager.projectIamAdmin` を持つ人が実行します。Terraform のモジュールは、そのプロジェクトの権限を必要とせず、その中の何も変えません。

**1. Firebase のプロジェクトで(すべてのクラウドで共通):**

```sh
FIREBASE_PROJECT=<firebase project id>
PROJECT_NUMBER=$(gcloud projects describe "$FIREBASE_PROJECT" --format='value(projectNumber)')
gcloud services enable fcm.googleapis.com --project "$FIREBASE_PROJECT"
gcloud iam roles create ayumiPushSender --project "$FIREBASE_PROJECT" \
  --title "Ayumi push sender" --permissions cloudmessaging.messages.create --stage GA
# 推奨: このプロジェクト(または組織全体)でサービスアカウントの鍵の作成を禁止する
gcloud resource-manager org-policies enable-enforce iam.disableServiceAccountKeyCreation --project "$FIREBASE_PROJECT"
```

**2a. Google Cloud(1 段階):** プロジェクト ID を付けて `init` し、apply します。その後、出力 `push_worker_identity` が示すワーカーのサービスアカウントにロールを付けます。

```sh
node packages/cli/dist/index.js init --env prod --push-fcm-project "$FIREBASE_PROJECT"
terraform -chdir=infra/gcp apply -var-file="$PWD/environments/prod/gcp.tfvars" -var api_image_tag=<tag>
gcloud projects add-iam-policy-binding "$FIREBASE_PROJECT" \
  --role "projects/$FIREBASE_PROJECT/roles/ayumiPushSender" --condition None \
  --member "serviceAccount:<the push_worker_identity output>"
```

**2b. AWS(2 段階):** 1 段階目は、プロジェクト ID だけを付けて `init` し、apply します。作られるのはワーカーのロールだけで、プッシュ通知はまだ働きません(出力 `warnings` がそう伝えます)。次に、そのロールだけを Google が信頼するように設定します。

```sh
AWS_ACCOUNT=<12-digit account id>
ROLE=<project>-<env>-push                       # 出力 push_worker_identity が示すロール
SERVICE_ACCOUNT=ayumi-push-<env>@$FIREBASE_PROJECT.iam.gserviceaccount.com
gcloud services enable iam.googleapis.com sts.googleapis.com iamcredentials.googleapis.com --project "$FIREBASE_PROJECT"
gcloud iam workload-identity-pools create ayumi --project "$FIREBASE_PROJECT" --location global \
  --display-name "Ayumi"
gcloud iam workload-identity-pools providers create-aws "ayumi-<env>" --project "$FIREBASE_PROJECT" \
  --location global --workload-identity-pool ayumi --account-id "$AWS_ACCOUNT" \
  --attribute-condition "attribute.aws_role == 'arn:aws:sts::$AWS_ACCOUNT:assumed-role/$ROLE'"
gcloud iam service-accounts create ayumi-push-<env> --project "$FIREBASE_PROJECT" --display-name "Ayumi push <env>"
gcloud projects add-iam-policy-binding "$FIREBASE_PROJECT" \
  --role "projects/$FIREBASE_PROJECT/roles/ayumiPushSender" --condition None \
  --member "serviceAccount:$SERVICE_ACCOUNT"
gcloud iam service-accounts add-iam-policy-binding "$SERVICE_ACCOUNT" --project "$FIREBASE_PROJECT" \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/ayumi/attribute.aws_role/arn:aws:sts::$AWS_ACCOUNT:assumed-role/$ROLE"
echo "//iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/ayumi/providers/ayumi-<env>"
```

2 段階目は、`init --env <env> --push-fcm-project "$FIREBASE_PROJECT" --push-wif-audience "<表示されたオーディエンス>" --push-wif-service-account "$SERVICE_ACCOUNT"` を実行し、もう一度 apply します。属性の条件がこの環境のワーカーのロールだけを受け入れるので、オーディエンスの文字列を知っていても、アカウントのほかのロールは使えません。サービスアカウントを使えるのも、その連携したロールだけです。オーディエンスが未設定の間は、`init` がこれらのコマンドを、わかっている値を埋めて表示します。

**2c. Azure(2 段階):** 1 段階目は、プロジェクト ID(とトークンのオーディエンス。既定は `api://<project>-<env>-push`)を付けて `init` し、apply します。作られるのはワーカーのマネージド ID だけです。次に、シークレットも証明書も持たない Entra のアプリケーションを作り、その ID だけを Google が信頼するように設定します。

```sh
TENANT_ID=$(az account show --query tenantId -o tsv)
PRINCIPAL_ID=<出力 push_worker_identity のプリンシパル ID>
SERVICE_ACCOUNT=ayumi-push-<env>@$FIREBASE_PROJECT.iam.gserviceaccount.com
az ad app create --display-name "<project>-<env>-push" --identifier-uris "api://<project>-<env>-push"
gcloud services enable iam.googleapis.com sts.googleapis.com iamcredentials.googleapis.com --project "$FIREBASE_PROJECT"
gcloud iam workload-identity-pools create ayumi --project "$FIREBASE_PROJECT" --location global --display-name "Ayumi"
gcloud iam workload-identity-pools providers create-oidc "ayumi-<env>" --project "$FIREBASE_PROJECT" \
  --location global --workload-identity-pool ayumi \
  --issuer-uri "https://sts.windows.net/$TENANT_ID/" --allowed-audiences "api://<project>-<env>-push" \
  --attribute-mapping "google.subject=assertion.sub" --attribute-condition "assertion.sub == '$PRINCIPAL_ID'"
gcloud iam service-accounts create ayumi-push-<env> --project "$FIREBASE_PROJECT" --display-name "Ayumi push <env>"
gcloud projects add-iam-policy-binding "$FIREBASE_PROJECT" \
  --role "projects/$FIREBASE_PROJECT/roles/ayumiPushSender" --condition None \
  --member "serviceAccount:$SERVICE_ACCOUNT"
gcloud iam service-accounts add-iam-policy-binding "$SERVICE_ACCOUNT" --project "$FIREBASE_PROJECT" \
  --role roles/iam.workloadIdentityUser \
  --member "principal://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/ayumi/subject/$PRINCIPAL_ID"
```

2 段階目は、`--push-wif-audience`、`--push-azure-token-audience api://<project>-<env>-push`、`--push-wif-service-account "$SERVICE_ACCOUNT"` を付けて `init` し、もう一度 apply します。

**AWS と Azure でサービスアカウントを使う理由:** FCM は、Google のトークン交換で受け取った連携のアクセストークンを受け付けず、`401 UNAUTHENTICATED` を返します。Google が公開している、連携した ID で直接使えるサービスの一覧にも FCM は含まれていません。そのためワーカーは、受け取ったトークンを `iamcredentials.googleapis.com` でもう一度、上のサービスアカウントの短時間だけ有効なトークンに交換します。このサービスアカウントは鍵を持たず、ほかのロールも持ちません。使えるのは、この環境のワーカーの連携の主体だけです(`roles/iam.workloadIdentityUser`)。`push_wif_service_account` が空の間は、Terraform の出力 `warnings` が、送信が断られることを伝えます。

**ローカル:** 手元のマシンでは、`init` が `.env.local` に `AYUMI_PUSH_CREDENTIALS=gcp` を書きます。ワーカーは自分のアプリケーションの既定の資格情報を使い、受け付けるのは種類が `authorized_user` と `external_account` のものだけです(サービスアカウントの鍵は拒否します)。

**上限(`ayumi.json` で変えます):** 登録できる端末は 200,000 台まで(`maxDevices`。1,000,000 台まで広げられます)、すべての送信で 1 日に調べる端末は 50,000 台まで(`dailyLimit`。プッシュ通知の支出の上限で、`0` で送信を止めます)、ワーカーの起動の間隔(`tickMinutes`。AWS と Google Cloud では 1 分、Azure では 5 分)、同時に送るリクエストは 20 本まで(`concurrency`)。既定値では、100,000 台へ送り終えるのに、AWS と Google Cloud でおよそ 10 分、Azure でおよそ 45 分かかります。その日の上限の残りより多い端末に送るときは、現地時間の午前 0 時を過ぎてから続きを送ります。

### 動くことを確かめる

1. 管理画面の「設定」に、プッシュ通知が使えること、Firebase のプロジェクト、送信の仕組みが最後に動いた時刻が表示されます。その時刻が 2 時間以上前なら、クラウドの予定実行の設定を確かめてください。
2. 下書きのプッシュ通知を開き、**テスト送信** を使います。自分の端末の訪問者 ID を入力します(その端末が登録済みである必要があります)。承認を経ずにその端末にだけ届き、運用者ごとに 1 時間に 10 回までです。結果はテストだとわかる印を付けて編集画面に表示され、レポートには入りません。
3. 全体を確かめるには、チームの端末だけが入るセグメント(たとえばチームの端末にだけ設定したプロフィール属性で作ったもの)へのプッシュ通知を承認して送ります。

### 送信が失敗したとき

| 管理画面に表示される理由 | 確かめること |
| --- | --- |
| Google に送信を断られました | ワーカーのログの `push_send_not_authorized`(テスト送信では `push_test_not_sent`)の `detail`(例: `fcm 401 UNAUTHENTICATED`)を確かめます。`google …` はアクセストークンを受け取れなかったことを示します。AWS と Azure では、プロバイダーの属性の条件がこの環境のロールまたは ID を指しているか(トークン交換の短いコード付きの `google 4xx`)、連携の主体がサービスアカウントについての `roles/iam.workloadIdentityUser` を持っているか(`google 403 PERMISSION_DENIED`)を確かめます。`fcm 401` は FCM がトークンを受け付けなかったことを示します。AWS と Azure では `push_wif_service_account` を設定します。`fcm 403` は、送信に使う ID が Firebase のプロジェクトでロール `ayumiPushSender` を持っていないことを示します。 |
| 通知の形を Google に受け付けてもらえませんでした | 文面とリンク。`AYUMI_PUSH_FCM_PROJECT_ID` がアプリの Firebase のプロジェクトか。 |
| iOS の端末に送れませんでした | Firebase に登録されている Apple の鍵。 |
| 予定の時刻から 24 時間たっても送り始められなかった | ワーカーが動いていません。クラウドの予定実行の設定、「設定」の最後に動いた時刻、その間にプッシュ通知の設定が外されていないか。 |

## メール配信

初期設定では無効です。有効にするには、生成した環境設定と一緒に Terraform に渡す別の変数ファイルに `email_delivery` を指定します。共通の必須項目は送信元 `from` と UTC 暦月ごとの送信上限 `monthly_limit` です。上限を 0 にすると送信が止まります。実行間隔 `interval_minutes` は 1・5・10・15・30 分から選べ、既定は 5 分です。キューが空でも設定した間隔でワーカーが起動します。

| クラウド | 追加項目 | 導入時の準備 |
| --- | --- | --- |
| AWS | `identity`（検証済みのドメインまたはアドレス） | 同じリージョンの SES で送信元を検証し、本番送信を申請します。`pnpm build` で専用 Lambda を生成します。スケジューラーが起動する Lambda の送信権限は指定の送信元に限定されます。 |
| Google Cloud | `smtp_host`、`smtp_port`（465 または 587）。必要に応じて `smtp_auth = { username_secret = "relay-user", password_secret = "relay-password" }` | 指定の送信元を許可した TLS 対応 SMTP リレーを用意します。認証項目には同一プロジェクトの Secret Manager に保存済みの秘密の名前を指定します。Cloud Scheduler が API と同じイメージの Cloud Run ジョブを起動します。 |
| Azure | Communication Services の `resource_id` と送信を許可するロール定義の完全な ID `sender_role_id` | 検証済みメールドメインをリソースに接続します。専用マネージド ID を持つ Container Apps ジョブが API と同じイメージを定期実行します。 |

たとえば AWS の設定は `email_delivery = { from = "news@example.org", identity = "example.org", monthly_limit = 1000 }` です。有効にする前に、送信元、サービス側の送信枠、月間上限を確認してください。

1. 自社バックエンドでアドレスの本人確認と配信同意を取り、`email:write` スコープのサーバー用キーで `POST /v1/server/email/contacts` を呼びます。本文は `{"userId":"user-123","address":"reader@example.org","status":"subscribed","observedAt":"2026-12-01T00:00:00.000Z"}` の形で、実際の同意日時を渡します。登録には既存の識別済みプロフィールが必要で、1 つのアドレスを 1 人に結び付けます。解除は `unsubscribed`、恒久的な宛先エラーや苦情は `rejected` として登録します。
2. 管理画面の「メール配信」で対象セグメントまたは同意者全員を選び、件名・本文を保存します。文面と送信元を確認して配信を承認します。二人承認の環境では別の公開担当者が承認します。
3. 各メールに受信者専用の配信解除リンクが入ります。管理画面ではサービスの受付、拒否、対象外、結果不明の通数を確認できます。結果不明の送信は上限に数え、自動再送しません。送信後にサービスから返るバウンスや苦情は、自社バックエンドから登録 API に反映してください。

## 自前の配信手段で利用者に届ける

自社のバックエンドからセグメントへの該当を照会し、既存の配信手段で対象者に連絡することもできます（SPEC §12.5）。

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

## 分析用のデータの書き出し

Ayumi は、受信したイベントを 1 時間ごとのファイルにして、自社のクラウドアカウント内の非公開の保管先へ書き出せます。自社の問い合わせ用ツールがそのファイルを読むための機能です。任意の機能で、有効にするまでは無効です。データはアカウントの外へ出ません。書き出し先は Terraform モジュールが作る非公開のバケット(AWS・Google Cloud)またはコンテナー(Azure)で、読み取りを許可した利用者とロールのみがファイルを読めます(SPEC §11.7)。

仕組みは次のとおりです。

- **取り込み時の写し。** 書き出しが有効な間、API は保存したイベントごとに仮名化した写しをデータベースに置きます。写しは、そのイベントの時間が終わってから 72 時間で消えます。書き出しを有効にする前に受信したイベントは書き出せません。データベースは訪問者をまたいで読めないためです。
- **毎時のワーカー。** 毎時 15 分(UTC)に、クラウドのスケジューラーが非公開の**書き出しワーカー**を起動します。ワーカーは、終了から 10 分以上たった時間を、gzip で圧縮したファイルとして書き出します。イベントが保管先に現れるのは、受信から最長で約 1 時間 25 分後です。ワーカーに公開アドレスはなく、秘密を読みません。AWS では書き出し先の `v1/` 以下への書き込みのみができます。Azure ではコンテナー `export` の中に書き込めます。Google Cloud では、そのバケットに限り、既定のロールにより読み取り・一覧・削除もできます(SPEC `SEC-87`)。
- **ファイルのみ。** ワーカーはアカウントの外へ通信しません。ファイルを何が読み、データをどこへ渡すかは自社の判断です。

### 有効にする

生成された変数ファイルの隣に、自社の Terraform 変数ファイルを作り、次の変数を指定して `apply` します。

```hcl
enable_export         = true
export_retention_days = 30   # 省略可。1 から event_retention_days まで
```

```sh
terraform -chdir=infra/<cloud> apply \
  -var-file="$PWD/environments/<env>/<cloud>.tfvars" -var-file="$PWD/environments/<env>/export.tfvars"
```

AWS では、事前に `pnpm build` を実行して `build/lambda-export` を生成します。Google Cloud と Azure は API と同じイメージを実行するため、追加の準備は不要です。出力 `export_store` に保管先の名前が出ます。`enable_export` が `false` の間は、何も作成されません。

| クラウド | 保管先 | ワーカー | スケジュール |
| --- | --- | --- | --- |
| AWS | S3 バケット `<project>-<env>-export-<ハッシュ>`。暗号化、公開の遮断、TLS 1.2 以上のみ | Lambda 関数 `<project>-<env>-export`(arm64、512 MB、300 秒、同時に 1 つ)。専用のロール | EventBridge Scheduler、`cron(15 * * * ? *)`、再試行なし |
| Google Cloud | Cloud Storage バケット `<project>-<env>-export-<ハッシュ>`。均一なアクセス制御、公開の防止を強制 | Cloud Run ジョブ `<project>-<env>-export`(タスク 1、300 秒、再試行なし)。専用のサービスアカウント | Cloud Scheduler、`15 * * * *`(UTC) |
| Azure | 画像用ストレージアカウントのコンテナー `export`。非公開、共有キーなし | Container Apps ジョブ `<project>-<env>-export`(0.25 vCPU、0.5 GiB、300 秒、並列 1、再試行なし)。専用のマネージド ID | スケジュールトリガー `15 * * * *`(UTC) |

ファイルは、書き込みから `export_retention_days` 日後に削除されます(ライフサイクルの規則によるため、最大で約 1 日遅れます。Google Cloud と Azure では保管先のすべてのファイルが対象です)。API の ID は保管先にアクセスできません。ファイルを読めるのは、自社が許可した主体と、Google Cloud ではワーカーのみです。

**手元の環境(`local`)。** `init` は書き出しを有効にしません。リポジトリのルートで、「手元のマシンで試す」のサーバーの起動コマンドの前に `AYUMI_EXPORT=on` を付けて起動し、写しを残すようにします(コマンドラインで指定した変数は、ファイルの値より優先されます)。

```sh
AYUMI_EXPORT=on node --env-file=environments/dev/.env.dev packages/api/dist/server/index.mjs
```

ワーカーは、ある時間が終わってからさらに 10 分たった後に、手で実行します。`.env.<env>` はワーカーに渡しません。このファイルにはシークレットが含まれ、ワーカーは環境にシークレットが 1 つでもあると起動を拒否するためです。ワーカーが読む変数だけを渡します。`env -i` により、シェルのほかの環境変数はワーカーに渡りません。

```sh
env -i PATH="$PATH" AYUMI_CLOUD=local AYUMI_STORAGE=sqlite \
  AYUMI_SQLITE_PATH=environments/dev/ayumi.sqlite AYUMI_EVENT_RETENTION_DAYS=180 \
  AYUMI_EXPORT=on AYUMI_EXPORT_STORAGE=directory AYUMI_EXPORT_DIR=environments/dev/export \
  node packages/api/dist/export-worker/index.mjs --once
```

`AYUMI_SQLITE_PATH` と `AYUMI_EVENT_RETENTION_DAYS` は `.env.<env>` の値を使います。ワーカーはサーバーの起動中にも実行できます。ワーカーは `export_run_done` を記録して終了コード 0 で終わり、実行が失敗したときは 1 で終わります。ファイルは `environments/dev/export/v1/` 以下に作られ、自動では削除されません(「個人データと保存期間」を参照)。

### 読み取りを許可する

読み取りは、分析を担当する利用者とロールのみに許可してください。ファイルは仮名化された個人データです(後述)。

```sh
# AWS: 分析担当のロールまたはグループにアタッチする(バケットポリシーでは何も許可していません)
#   s3:ListBucket(arn:aws:s3:::<export_store>)と s3:GetObject(arn:aws:s3:::<export_store>/v1/*)
# Google Cloud
gcloud storage buckets add-iam-policy-binding gs://<export_store> \
  --member=group:analysts@example.org --role=roles/storage.objectViewer
# Azure(コンテナーのリソース ID をスコープに指定する)
az role assignment create --assignee <分析担当のオブジェクト ID> --role "Storage Blob Data Reader" \
  --scope <ストレージアカウントのリソース ID>/blobServices/default/containers/export
```

### ファイルと行

```
v1/events/dt=2026-12-20/09-0000.ndjson.gz     2026-12-20 の 09:00〜09:59(UTC)に受信したイベント
v1/erasures/dt=2026-12-20/09-0000.ndjson.gz   同じ時間に行った消去
```

各ファイルは UTF-8 の改行区切り JSON(1 行 1 件)を gzip で圧縮したものです(`Content-Type: application/gzip`、`Content-Encoding` なし)。`dt=` と時間は、イベントの発生時刻ではなく**受信時刻(`received_at`)の UTC** です。イベントは発生から最大 7 日後に届くことがあるため、発生日で集計するときは、パーティションではなく `occurred_at` で絞り込みます。件数の多い時間は複数のファイル(`-0000`、`-0001` など)になります。`v1` には列を追加することがありますが、意味を変える場合は `v2` に分けます。

| 列 | 内容 |
| --- | --- |
| `event_key` | イベントの識別子。環境の中で一意です。重複の除去に使います。 |
| `type`、`name` | イベントの種類、カスタムイベントの名前 |
| `occurred_at`、`received_at` | UTC の時刻(`yyyy-MM-ddTHH:mm:ss.SSSZ`) |
| `subject_key`、`subject_kind` | プロフィールの鍵付きの値。`anonymous` または `identified` |
| `device_key`、`session_key` | 訪問者とセッションの鍵付きの値(不明なときは列なし) |
| `platform`、`source` | 保存した値 |
| `page_url`、`page_path`、`referrer_origin`、`screen_name` | 保存したページの URL とパス、参照元のオリジンのみ、保存した画面名 |
| `dwell_ms`、`max_scroll_percent` | 保存した値 |
| `properties_json` | 保存したプロパティを JSON の文字列にしたもの |
| `properties_dropped` | 大きすぎる行でプロパティを除いたときに `true` |
| `campaign_id`、`campaign_arm`、`campaign_revision`、`campaign_label`、`campaign_dismiss_reason`、`campaign_render_error`、`campaign_applied` | お知らせのイベント(`campaign_label` は、クライアントがクリックに付けて送るラベルで、64 文字までです) |
| `push_campaign_id`、`push_applied` | プッシュ通知の開封 |
| `device_type`、`locale`、`timezone`、`app_version`、`os_version` | 端末 |

値のない列は、その行に含めません。鍵付きの値は、環境のマスターシークレットから導出した鍵による HMAC-SHA-256 の先頭 16 バイトを、22 文字で表したものです。同じ環境の中では同じ人に同じ値が付き、環境が違えば値も変わります。外部から再計算することはできません。

### ファイルの読み方

- **重複。** 書き出しは少なくとも 1 回の保証です。同じイベントが 2 回現れることがあるため、`event_key` ごとに 1 行にします。
- **消去。** プロフィールを消去しても(SPEC §12.4)、書き出し済みのファイルは書き換えません。消去は `v1/erasures/` に `{ "erased_at", "subject_key" }` の行として書き出されます。自社の手元のデータから、`subject_key` が一致し、かつ `received_at` が `erased_at` **と同じかそれより前**の行を削除します。ワーカーが書き出しから除く行と同じ条件です。`erased_at` より後に受信した行は、消去の後に届いたイベントのため残します。
- **欠け。** ワーカーが 72 時間を超えて遅れると(後述の「追いつけない場合」)、書き出せなかった時間は失われ、欠けた時間として記録されます。

`gzip` と `jq` のみで読む例です。ファイルを 1 つのディレクトリへコピーした後に実行します。

```sh
# イベント名ごとの件数(イベントごとに 1 回)
gzip -dc v1/events/dt=*/*.ndjson.gz | jq -s -c 'unique_by(.event_key) | group_by(.name) | map({name: .[0].name, events: length})'

# 消去を反映する
gzip -dc v1/erasures/dt=*/*.ndjson.gz | jq -s 'group_by(.subject_key) | map({key: .[0].subject_key, value: (map(.erased_at) | max)}) | from_entries' > erased.json
gzip -dc v1/events/dt=*/*.ndjson.gz | jq -s -c --slurpfile erased erased.json \
  'unique_by(.event_key) | map(select(($erased[0][.subject_key] // "") < .received_at))'
```

ファイルのコピーには、クラウドの標準のコマンドを使います。`aws s3 sync s3://<export_store>/v1/ v1/`、`gcloud storage cp -r gs://<export_store>/v1 .`、`az storage blob download-batch --auth-mode login --account-name <アカウント> -s export -d .` のいずれかです。

保管先のファイルをその場で問い合わせる場合は、クラウドの問い合わせサービスで保管先を指定し、`dt` をパーティションにします。次の文は例であり、各サービスでは実行を確認していません。自社のアカウントで確かめてから使ってください。

```sql
-- AWS: Athena のクエリエディタでテーブルを 1 回定義し、dt で絞り込んで問い合わせる
CREATE EXTERNAL TABLE ayumi_events (
  event_key string, type string, name string, occurred_at string, received_at string,
  subject_key string, subject_kind string, device_key string, session_key string,
  platform string, source string, page_url string, page_path string, referrer_origin string,
  screen_name string, dwell_ms bigint, max_scroll_percent int, properties_json string
)
PARTITIONED BY (dt string)
ROW FORMAT SERDE 'org.openx.data.jsonserde.JsonSerDe'
LOCATION 's3://<export_store>/v1/events/'
TBLPROPERTIES ('projection.enabled' = 'true', 'projection.dt.type' = 'date',
  'projection.dt.format' = 'yyyy-MM-dd', 'projection.dt.range' = '<書き出しを始めた日>,NOW',
  'storage.location.template' = 's3://<export_store>/v1/events/dt=${dt}/');
```

```sh
# Google Cloud: 日付をパーティション列にした外部テーブル
bq mkdef --source_format=NEWLINE_DELIMITED_JSON --autodetect \
  --hive_partitioning_mode=AUTO --hive_partitioning_source_uri_prefix=gs://<export_store>/v1/events \
  "gs://<export_store>/v1/events/*" > events.def
bq mk --external_table_definition=events.def <dataset>.ayumi_events
```

Azure では、上記の `az storage blob download-batch` でコピーするか、利用中のデータウェアハウスのストレージコンテナーからの取り込み機能で読み込みます。

### 個人データと保存期間

- **ファイルは仮名化された個人データです。** 訪問者 ID、ユーザー ID、メールアドレス、IP アドレス、ユーザーエージェント、ページタイトル、プッシュトークンを入れる列はありません。ただし、人ごとの鍵付きの値により、同じ人の行を結び付けられます。また、ページの URL、パス、画面名、`campaign_label`、`properties_json` は保存した値のまま書き出されます。自社のコードがそこへ会員番号や氏名などを記録していれば、それも書き出されます(保存時の処理は SPEC §5.5、残る点は `PRIV-16` を参照)。保管先を読め、かつ既知の訪問者またはユーザーとしてイベントを 1 件送れる利用者は、その人の鍵を知り、全ファイルでその人を追跡できます。個人データとして扱い、読める利用者を絞ってください。
- **保存期間。** 書き込んだファイルは `export_retention_days` 日(既定 30 日)に最大で約 1 日を加えた期間残ります。設定を最大にした場合、書き出した行は元のイベントより最長で約 11 日長く残ることがあります(SPEC `PRIV-07`)。ローカルの構成(`AYUMI_EXPORT_STORAGE=directory`)では、ファイルを削除する仕組みはありません。自社で削除してください。消去は書き出し済みのファイルを変更しません。自社の分析ツールへ取り込んだデータは、消去の行をもとに自社で削除します。
- **無効に戻す場合。** `enable_export = false` にすると、API は写しを書かなくなります。消去の記録は無効の間も書くため、再び有効にしたとき、その間に消去したプロフィールの行は書き出されません。ただし、無効の間に行った消去は、取り込み済みのデータへ伝わりません。無効にするときに取り込み済みのデータを自社で削除するか、有効のままにしてください。AWS と Google Cloud では、無効にすると、`deletion_protection` にかかわらず書き出し先のバケットをファイルごと削除します。ライフサイクルの規則がなくなると、ファイルを削除するものがなくなるためです。必要なファイルは無効にする前に取り込んでください。`apply` が保管先の削除に失敗した場合は、ファイルを手で削除してください。有効のまま保管先を手で削除しないでください。Google Cloud では同じ名前のバケットを他者が作成でき、ワーカーがそこへ書き込むおそれがあります。再び有効にした後、管理コンソールには、無効だった間の時間が欠けた時間として表示されることがあります。この場合、イベントは失われていません。
- **書き出さないもの。** 書き出しを有効にする前に受信したイベント、プレビューのイベント、集計、プロフィールのプロパティ。

### 追いつけない場合

ワーカーはデータベースを制限した速さ(`AYUMI_EXPORT_READ_BYTES_PER_SECOND`、既定は毎秒 409,600 バイト)で読み、1 回の実行は最長 220 秒です。1 時間あたり約 90 MB、0.6 KB のイベントで約 15 万件まで読めます。月に約 1 億件を超えると追いつかなくなり、72 時間を過ぎた時間のイベントは失われます。AWS では、速さは `max_read_request_units` の 4 分の 1(4 KiB 単位)なので、この変数を上げると速くなります。写しは取り込みと同じ表の書き込み上限(`max_write_request_units`)を使うため、上限の近くで運用している場合はこちらも上げてください。Google Cloud と Azure では、速さを `export_read_bytes_per_second`(既定は 409,600、4,096 から 100,000,000 まで)で設定します。Firestore と Cosmos DB サーバーレスには自社で設定できる上限がないため、書き出しの読み取りを抑えるのはこの速さだけです。上げると、多い時間の読み取りの料金も上がります。

### 動作の確認

1. イベントを送り、次の正時の 15 分(UTC)を過ぎてから保管先を一覧します。ワーカーは、終わったばかりの時間を書き出し、そのファイルが `v1/events/dt=<日付>/` 以下に現れます。イベントを 1 件も受信しなかった時間のファイルは作られません。
2. ワーカーは実行ごとに 1 行を記録します。成功は `export_run_done`(ファイル数と行数)、失敗は `export_run_failed` で(その前の `export_documents_unreadable` は、この版が読めない写しの数を示します。それを読める版が動くまで書き出しは止まります)、関数またはジョブのログに出ます。行の中身、キー、保管先の認証情報は記録しません。
3. `GET /v1/admin/export/status`(権限 `settings:read`)で、書き出しの設定の有無、保存日数、最後に書き出した時間の終わり、最後の実行、欠けた時間、消去の記録が多すぎることによる停止(`erasure_backlog`、SPEC §11.7)を確認できます。管理コンソールの「設定」画面の「分析用のデータの書き出し」にも同じ内容を表示し、3 時間以上の遅れ、欠けた時間、停止を警告として示します。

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

**任意のメール配信。** 1 通 1 宛先で月 1 万通の場合、AWS SES の送信料は Essentials が 1.60 米ドル、個別料金が 1.00 米ドルで、該当するデータ料金が加わります。Azure の公式計算例の単価では、1 通 50 KB のときデータ転送料込みで約 2.56 米ドルです。Google Cloud の送信料は SMTP リレーの契約で決まります。各クラウドでスケジューラー、ワーカー、データベース、秘密の読み取りの利用料が別途かかります。[AWS SES 料金](https://aws.amazon.com/ses/pricing/)、[Azure の計算例](https://learn.microsoft.com/en-us/azure/communication-services/concepts/email-pricing)、[Google Cloud の配信経路](https://cloud.google.com/compute/docs/tutorials/sending-mail)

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

### プッシュ通知

プッシュ通知は設定しない限り働きません。使っていない間に費用がかかるのは、既存のデータベースに保存した登録だけです。FCM と Workload Identity Federation は無料です。AWS と Azure では、サービスアカウントへの成り代わりで、アクセストークン 1 つにつき `iamcredentials.googleapis.com` へのリクエストが 1 回加わります(多くてもワーカーの起動 1 回につき 1 回。AWS の既定の間隔で月に約 43,200 回)。[Google の IAM の料金のページ](https://cloud.google.com/iam/pricing)は、Identity and Access Management API の利用をすべて無料としています。ただし、Service Account Credentials API(`iamcredentials.googleapis.com`)がこれに含まれるかは書かれておらず、確認できていません。下の数字は上の表の単価から計算したもので、**実測ではありません**。

**前提:** 登録された端末 100,000 台。登録のリクエストは月 110,000 件(各端末が 30 日に 1 回登録し直し、さらに 10 % が新しいトークンか移動したトークン)。**1 日 3 回、すべての端末へ送る**(月 90 回。調べる量が最も多い送り先)。回数の上限の期間は 24 時間。ワーカーの起動は AWS と Google Cloud では 1 分ごと(月 43,200 回)、Azure では 5 分ごと(月 8,640 回)。1 回の送信で、端末のレコード 100,000 件(約 60 MB)、受け取りの記録約 600 件、プッシュ通知の読み直し 200 回を読み、小さな書き込み約 800 件と 1 日の上限のカウンターの増加 200 回を行い、ワーカーは約 500 秒動きます。セグメントを指定した送信では、端末 1 台あたり約 1.3 件のプロフィールを余分に読みます。保存するデータは約 110 MB です(端末のレコードと索引 80 MB、直近 8 日分の受け取りの記録 26 MB)。**この量では 1 日に 300,000 台を調べるので、`dailyLimit` を 300,000 以上に上げる必要があります。既定の 50,000 のままでは、その日の送信は 50,000 台で止まり、翌日に続きを送ります**(下の上限を参照)。

| 項目(AWS)                                   | 単価                          | すべての端末へ送る場合 | セグメントを指定した場合の追加 |
| ---------------------------------------------- | ----------------------------- | ---------------------: | -----------------------------: |
| DynamoDB オンデマンドの読み取り               | $0.1425 / 100 万 RRU          |                  $0.24 |                         +$1.67 |
| DynamoDB オンデマンドの書き込み               | $0.715 / 100 万 WRU           |                  $0.23 |                                |
| DynamoDB の保存、0.11 GB                      | $0.285 / GB 月                |                  $0.03 |                                |
| DynamoDB の時点復旧、0.11 GB                  | $0.228 / GB 月                |                  $0.03 |                                |
| API Gateway(登録)                           | $1.29 / 100 万件              |                  $0.14 |                                |
| CloudFront の HTTPS リクエスト(登録)        | $0.012 / 1 万件               |                  $0.13 |                                |
| Lambda のリクエスト(API とワーカー)         | $0.20 / 100 万件              |                  $0.03 |                                |
| Lambda の実行時間(arm64)                    | $0.0000133334 / GB 秒         |                  $0.40 |                                |
| **合計**                                       |                               |              **$1.23** |                     **+$1.67** |
| **常設の無料枠を差し引いた額**                 |                               |          **約 $0.77** |                     **+$1.67** |

計算: 読み取りは送信 140 万 RRU + 待機中の起動 43,200 + 登録 220,000 = 166 万 × $0.1425 / 100 万。書き込みは 180,000 + 140,000 WRU = 32 万 × $0.715 / 100 万。0.11 GB × $0.285。0.11 GB × $0.228。11 万 × $1.29 / 100 万。11 万 ÷ 1 万 × $0.012。15.3 万 × $0.20 / 100 万。(90 回 × 500 秒 × 0.5 GB + 43,200 回 × 0.05 GB 秒 + 110,000 件 × 0.05 秒 × 1 GB)= 30,160 GB 秒 × $0.0000133334。セグメント: 1,170 万 RRU × $0.1425 / 100 万。最後の行で差し引いた無料枠: Lambda の月 100 万リクエストと 40 万 GB 秒、DynamoDB の保存 25 GB 月。EventBridge Scheduler の 43,200 回は、月 1,400 万回の無料枠に収まります。

| 項目(Google Cloud)                          | 単価                          | すべての端末へ送る場合 | セグメントを指定した場合の追加 |
| ---------------------------------------------- | ----------------------------- | ---------------------: | -----------------------------: |
| Firestore のドキュメントの読み取り            | $0.038 / 10 万件              |                  $3.55 |                         +$4.45 |
| Firestore のドキュメントの書き込み            | $0.115 / 10 万件              |                  $0.26 |                                |
| Firestore の保存データ、0.11 GiB              | $0.115 / GiB 月               |                  $0.01 |                                |
| Firestore の時点復旧のデータ                  | $0.195 / GiB 月               |                  $0.02 |                                |
| Cloud Run のリクエスト(API とワーカー)      | $0.40 / 100 万件              |                  $0.06 |                                |
| Cloud Run の CPU                               | $0.000024 / vCPU 秒           |                  $0.86 |                                |
| Cloud Run のメモリ                             | $0.0000025 / GiB 秒           |                  $0.09 |                                |
| **合計**                                       |                               |              **$4.85** |                     **+$4.45** |
| **常設の無料枠を差し引いた額**                 |                               |          **約 $3.00** |                     **+$4.45** |

計算: 読み取りは送信 909 万件(1 日 303,000 件)+ 待機中の起動 43,200 + 登録 222,000 = 935.5 万 ÷ 10 万 × $0.038。書き込みは 90,000 + 132,000 + 720 = 222,720 ÷ 10 万 × $0.115。0.11 GiB × $0.115。0.11 GiB × $0.195。15.3 万 × $0.40 / 100 万。(90 回 × 500 秒 × 0.5 vCPU + 待機中 2,160 vCPU 秒 + 110,000 件 × 0.1 秒 × 1 vCPU)= 35,660 vCPU 秒 × $0.000024。35,660 GiB 秒 × $0.0000025。セグメント: 1,170 万件 ÷ 10 万 × $0.038。最後の行で差し引いた無料枠: Firestore の 1 日 50,000 件の読み取り(月 150 万件)、20,000 件の書き込みと 20,000 件の削除、1 GiB の保存。Cloud Run の月 200 万リクエスト、18 万 vCPU 秒、36 万 GiB 秒。スケジューラーのジョブは、Cloud Scheduler の無料の 3 ジョブの 1 つです。**費用がかかるのは送信の読み取りです。1 日 3 × 100,000 件の読み取りは、Firestore の無料の 50,000 件の 6 倍です。** 1 日 3 回送る場合はおよそ 13,000 台まで、1 回ならおよそ 40,000 台まで、無料枠に収まります。

| 項目(Azure)                                 | 単価                          | すべての端末へ送る場合 | セグメントを指定した場合の追加 |
| ---------------------------------------------- | ----------------------------- | ---------------------: | -----------------------------: |
| Cosmos DB サーバーレスの要求ユニット          | $0.285 / 100 万 RU            |                  $3.51 |                         +$3.33 |
| Cosmos DB の保存データ、0.11 GB               | $0.2825 / GB 月               |                  $0.03 |                                |
| Container Apps のジョブの vCPU(0.25 vCPU)    | $0.000024 / vCPU 秒           |                  $0.53 |                                |
| Container Apps のジョブのメモリ(0.5 GiB)     | $0.000003 / GiB 秒            |                  $0.13 |                                |
| Container Apps のリクエスト(登録)           | $0.40 / 100 万件              |                  $0.04 |                                |
| **合計**                                       |                               |              **$4.24** |                     **+$3.33** |
| **常設の無料枠を差し引いた額**                 |                               |          **約 $3.54** |                     **+$3.33** |

計算: 送信 1,080 万 RU + 待機中の起動 26,000 + 登録 150 万 = 1,233 万 × $0.285 / 100 万。0.11 GB × $0.2825。(90 回 × 500 秒 + 8,640 回 × 5 秒)× 0.25 vCPU = 22,050 vCPU 秒 × $0.000024。44,100 GiB 秒 × $0.000003。11 万 × $0.40 / 100 万。セグメント: 1,170 万 RU × $0.285 / 100 万。最後の行で差し引いた無料枠: Container Apps の月 18 万 vCPU 秒、36 万 GiB 秒、200 万リクエスト。登録は、上の表ですでに数えている API のレプリカに届きます。

- **この数字の前提にした判断:** 送る相手が多い場合、プッシュ通知に少額の費用がかかることを受け入れています。送信のたびに登録されたすべての端末(セグメントを指定した場合はプロフィールも)を読むことは、3 つのクラウドのどれでも読み取りごとに課金されるためです。DynamoDB オンデマンドと Cosmos DB サーバーレスにはリクエストの無料枠がなく、Firestore の無料の読み取りは、1 日 3 回送る場合でおよそ 13,000 台分です。保存と計算資源は、どのクラウドでも無料枠に収まります。設計時の見積もり(0.6 / 2.9 / 3.6 USD)と少し違うのは、ここでは登録の CloudFront のリクエストを含めているためです。
- **プッシュ通知の支出の上限は `dailyLimit` です**(`AYUMI_PUSH_DAILY_LIMIT`、既定は 1 日に調べる端末 50,000 台、`SEC-86`)。既定値では、Google Cloud で無料の読み取りを超える分は、すべての端末へ送る場合で月におよそ $0.10、セグメントを指定した場合でおよそ $0.90 が最大です。AWS では送信の読み取りが月におよそ 24 万 RRU(およそ $0.03、セグメントを指定した場合はおよそ $0.31)、Azure では月におよそ 180 万 RU(およそ $0.51、セグメントを指定した場合はおよそ $1.07)が最大です。`maxDevices`(既定 200,000)が保存する登録の数を抑えます。送る相手が多いときに `dailyLimit` を上げると、上限もそれに比例して上がります。
- **使っていない間にかかる費用:** 既存のデータベースに保存した登録と受け取りの記録(100,000 台でおよそ 110 MB)と、AWS ではその時点復旧だけです。ワーカー、そのスケジュール、その ID は、使っていない間は費用がかかりません。プッシュ通知のものは `always_billed` に加えません。

### 分析用データの書き出し

書き出しは有効にするまで無効で、作成されるものも待機中は課金されません。ただし、保管先のファイル(容量課金)と、データベースの写しは別です。写しはイベントごとに 1 件増え、そのイベントの時間が終わってから 72 時間で期限切れになります。以下の数字は、末尾に挙げた公式の料金表から **2026-12-20** に単価を取り直して計算した値で、**実測ではありません**。

**仮定:** 月を通して同じ通信量で、API リクエスト 1 件につきイベント 1 件(イベントごとに写しが 1 件増える、最も高くなる場合です。1 リクエストに複数のイベントをまとめて送るクライアントでは、文書数で課金される Firestore の写しの料金が下がります)。データベース内の写しは 1 件 0.6 KB。書き出す行は 1 件 400 バイトで、圧縮後は 50 バイト。ファイルは 1 時間に 1 つと消去用に最大 1 つ(月 750 個)。ファイルは 30 日保持。期限切れの削除は遅れて実行されるため、写しは最大 5 日分が残ります。ワーカーの 1 回の実行時間は、月 100 万件のとき AWS 3 秒・Google Cloud 10 秒・Azure 20 秒、月 1,000 万件のとき AWS 25 秒・Google Cloud 30 秒・Azure 40 秒です。毎秒 409,600 バイトで写しを読む時間に起動の時間を足したもので、仮定です。消去の記録は件数が少ないため数えていません。Cosmos DB は、写しの書き込み 1 件あたり 6 RU、読み取り 1 件あたり 1 RU と仮定します(`x-ms-request-charge` ヘッダーで実測してください)。

| 項目(AWS) | 単価 | 100 万件 | 1,000 万件 |
| --- | --- | ---: | ---: |
| 写しの DynamoDB 書き込み | $0.715 / 100 万 WRU | $0.72 | $7.15 |
| ワーカーの DynamoDB 読み取り(強い整合性、4 KB で 1 RRU) | $0.1425 / 100 万 RRU | $0.02 | $0.21 |
| 写しの DynamoDB 保存とポイントインタイムリカバリ(0.1 GB、1 GB) | $0.285 + $0.228 / GB 月 | $0.05 | $0.51 |
| S3 の保存(30 日分のファイル)と PUT(750 回) | $0.025 / GB 月、$0.0047 / 1,000 回 | $0.00 | $0.02 |
| Lambda の実行時間(arm64、720 回、512 MB) | $0.0000133334 / GB 秒 | $0.01 | $0.12 |
| **合計** | | **$0.80** | **$8.01** |

Lambda のリクエスト(月 720 回)と EventBridge Scheduler の起動(720 回。月 1,400 万回まで無料、超過分は 100 万回あたり $1.00)は $0.00 に丸まります。100 万件の列の計算は、100 万 × $0.715 / 100 万、0.15 M RRU × $0.1425 / 100 万、0.1 GB × ($0.285 + $0.228)、0.05 GB × $0.025 + 750 × $0.0047 / 1,000、720 × 3 秒 × 0.5 GB × $0.0000133334 です。1,000 万件の列は、件数を 10 倍にし、1 回の実行を 25 秒にしています。合計は、上の丸めた各行の和です。

| 項目(Google Cloud) | 単価 | 100 万件 | 1,000 万件 |
| --- | --- | ---: | ---: |
| 写しの Firestore 文書の書き込み | $0.115 / 10 万件 | $1.15 | $11.50 |
| ワーカーの Firestore 文書の読み取り | $0.038 / 10 万件 | $0.38 | $3.80 |
| 写しの Firestore 期限切れ(TTL)による削除 | $0.013 / 10 万件 | $0.13 | $1.30 |
| 写しの Firestore 保存とポイントインタイムリカバリ(0.1 GiB、1 GiB) | $0.115 + $0.195 / GiB 月 | $0.03 | $0.31 |
| Cloud Storage の保存(Standard、30 日分のファイル)と Class A 操作(750 回) | $0.023 / GiB 月、$0.005 / 1,000 回 | $0.00 | $0.02 |
| Cloud Run ジョブ(720 回、1 vCPU、512 MiB。1 回あたり最低 1 分の課金) | $0.000018 / vCPU 秒、$0.000002 / GiB 秒 | $0.82 | $0.82 |
| **合計** | | **$2.51** | **$17.75** |
| Cloud Scheduler のジョブ(請求先アカウントの無料の 3 ジョブを超える場合のみ) | $0.10 / ジョブ / 31 日 | +$0.10 | +$0.10 |

100 万件の列の計算は、100 万 ÷ 10 万 × $0.115・$0.038・$0.013、0.1 GiB × ($0.115 + $0.195)、0.05 GiB × $0.023 + 750 × $0.005 / 1,000、720 × 60 秒 × 1 vCPU × $0.000018 + 720 × 60 秒 × 0.5 GiB × $0.000002 です。Cloud Run のジョブは 1 回あたり最低 1 分で課金されるためです。1,000 万件の列は件数を 10 倍にしています。1 回 30 秒の実行も 1 分として課金されます。請求先アカウントごとの無料の 3 ジョブには、書き出しのジョブがプッシュ通知とメールのジョブとあわせて数えられます。ライフサイクルの規則によるオブジェクトの削除は無料です。

| 項目(Azure) | 単価 | 100 万件 | 1,000 万件 |
| --- | --- | ---: | ---: |
| Cosmos DB サーバーレスのリクエストユニット(写し 1 件あたり書き込み 6 RU + 読み取り 1 RU) | $0.285 / 100 万 RU | $2.00 | $19.95 |
| Cosmos DB の保存(0.1 GB、1 GB。7 日間の継続バックアップは無料) | $0.2825 / GB 月 | $0.03 | $0.28 |
| Blob の保存(Hot LRS、30 日分のファイル)と書き込み操作(750 回) | $0.02 / GB 月、$0.05 / 1 万回 | $0.00 | $0.01 |
| Container Apps のジョブ(720 回、0.25 vCPU、0.5 GiB) | $0.000024 / vCPU 秒、$0.000003 / GiB 秒 | $0.11 | $0.22 |
| **合計** | | **$2.14** | **$20.46** |

100 万件の列の計算は、700 万 RU × $0.285 / 100 万、0.1 GB × $0.2825、0.05 GB × $0.02 + 750 × $0.05 / 1 万、720 × 20 秒 × 0.25 vCPU × $0.000024 + 720 × 20 秒 × 0.5 GiB × $0.000003 です。1,000 万件の列は、件数を 10 倍にし、1 回の実行を 40 秒にしています。ライフサイクルの規則による Blob の削除は無料です。

- **無料枠(差し引いていません):** AWS Lambda は月 100 万リクエストと 40 万 GB 秒です(720 回の実行で、100 万件のときリクエストの 0.07 %・GB 秒の 0.27 %、1,000 万件のとき GB 秒の 2.25 %)。DynamoDB と Cosmos DB にはリクエストの無料枠がありません。Firestore は 1 日あたり書き込み 2 万件・読み取り 5 万件・削除 2 万件ですが、環境の通常の通信で既に使うため、Firestore の行は全額が課金されるものとして扱ってください。Cloud Run のジョブは月 24 万 vCPU 秒と 45 万 GiB 秒です(us-central1 の単価に基づく。書き出しのジョブは、1 回を 1 分として、vCPU 秒の 18 %、GiB 秒の 5 %)。Container Apps は、サブスクリプションごとに月 18 万 vCPU 秒と 36 万 GiB 秒で、プッシュ通知のジョブと共有します(100 万件のとき各 2 %、1,000 万件のとき各 4 %)。
- **待機中も課金されるもの(`always_billed`):** 保管先のファイル(容量課金。`export_retention_days` 日後に期限切れ)と、データベースの写しとその復旧用の履歴です。ワーカー、そのスケジュール、ID は待機中は課金されません。保管先が存在する間は、モジュールが `always_billed` にその名前を出します。
- **ワーカーの読み取り速度による上限:** 毎秒 409,600 バイトを 1 回最長 220 秒読むため、1 回に約 90 MB、0.6 KB の写しで約 15 万件、月に 1.08 億件が上限です。この上限まで読むと、読み取りの料金は、DynamoDB で月約 $2.26(1,584 万 RRU)、Firestore で約 $41.04(1.08 億文書)、Cosmos DB サーバーレスで約 $30.78(1 件 1 RU と仮定した 1.08 億 RU)になります。ワーカー自体は最大でも月に 720 回 × 300 秒で、Lambda 約 $1.44、Cloud Run 約 $4.10、Container Apps 約 $1.62 です。読み取りは、書き込んだ量を、失敗した実行の再読み込みを除いて超えません。写しの書き込みは取り込みに連動し、取り込みの上限(`SEC-37`)に従います。AWS では表の書き込み上限を取り込みと共有します。
- **含めていないもの:** ファイルを読むときの料金(問い合わせサービスの料金、クラウドやリージョンの外への転送)、API リクエストごとに増えるハッシュ計算の時間(鍵付きの値ごとに HMAC 1 回。小さいと見込んでいますが実測していません)、ログ、税金。
- 出典: AWS Price List API の価格ファイル([S3](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonS3/current/ap-northeast-1/index.json)、[DynamoDB](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonDynamoDB/current/ap-northeast-1/index.json)、[Lambda](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/ap-northeast-1/index.json))、[EventBridge](https://aws.amazon.com/eventbridge/pricing/) と [Lambda](https://aws.amazon.com/lambda/pricing/) の料金ページ、[Firestore](https://cloud.google.com/firestore/pricing)、[Cloud Storage](https://cloud.google.com/storage/pricing)、[Cloud Run](https://cloud.google.com/run/pricing)(ジョブ)、[Cloud Scheduler](https://cloud.google.com/scheduler/pricing)、[Azure Retail Prices API](https://prices.azure.com/api/retail/prices)(`japaneast`、Cosmos DB サーバーレス、Storage Hot LRS)、[Container Apps](https://azure.microsoft.com/en-us/pricing/details/container-apps/) のページ。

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
