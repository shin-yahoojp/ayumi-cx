# Ayumi 機能仕様書

| | |
|---|---|
| 製品 | **Ayumi**(パッケージ名 `ayumi-cx`) |
| 仕様のバージョン | 1.0 |
| 位置づけ | 規範。このリポジトリのすべてのパッケージはこの文書を実装し、それ以外は実装しない。 |
| 言語 | 日本語(この文書。読む人のための訳) · [English](./SPEC.md)(規範。食い違うときは英語版が優先する) |

**MUST**、**MUST NOT**、**SHOULD**、**SHOULD NOT**、**MAY** の各語は RFC 2119 の定義どおりに解釈する。この訳では「〜しなければならない(**MUST**)」「〜してはならない(**MUST NOT**)」「〜すべきである(**SHOULD**)」「〜すべきでない(**SHOULD NOT**)」「〜してもよい(**MAY**)」と書く。`SEC-12` のような要件番号は変わらない番号で、テストから参照される。

---

## 1. なぜ Ayumi か

### 1.1 背景

今日のほとんどの Web サイトとアプリは、行動を計測し、ポップアップ・バナー・アプリ内メッセージで訪問者に働きかけている。実際には、他社が運営する複数の顧客で共有のサービスを組み込み、すべてのページ表示・タップ・顧客の属性をそこへ送り続けることを意味する。この形には構造的な問題が 3 つある。

- **データの主権とセキュリティ。** 行動データと個人情報が外部のシステムへ絶えずコピーされる。相手側の漏えい・障害・方針変更はそのまま自分たちの事故になり、契約が終わった後に何が残っているかを証明するのは難しい。
- **成功に比例して増える費用。** 月間アクティブユーザー数やイベント量に連動する料金は、製品が伸びるまさにそのときに増える。しかも中身の大半は保存と単純な計算である。
- **ネイティブ SDK(ソフトウェア開発キット)の保守。** iOS・Android・Flutter 向けのバイナリ SDK は他の依存物と衝突し、古い OS のサポートを相手の都合で打ち切り、イベントが送られないときに中で何が起きているかが見えない。

### 1.2 使命

> **顧客データを 1 バイトも自分のクラウドの外に出さずに、一流の行動計測とサイト上・アプリ内の接客を届ける。安く、安全に、誰でも使える形で。**

Ayumi は 3 つの考えの上に作られている。

1. **自分のクラウドで動かす。** すべては運用者自身の AWS・GCP・Azure のアカウントの中でサーバーレスに動く。Ayumi が運営するサービスも、テレメトリー(利用状況の自動送信)も、ライセンスサーバーもない。
2. **SDK ではなく 1 ファイル。** 各クライアントプラットフォームは 1 つのソースファイルで、チームが自分で持ち、読み、自分のコードと一緒に出荷する。
3. **AI を前提にした組み込み。** セットアップ、クライアントの組み込み、既存の計測コードの移行は、対話式の CLI(コマンドラインツール)と AI コーディングエージェントで進められるように設計されており、すべての変更を人が承認する。

### 1.3 名前の由来

*Ayumi*(あゆみ、歩み)は「歩んできた道」を意味する。日本の小学校では、担任が子ども一人ひとりの 1 年間の成長を書き記す通知表の伝統的な名前でもある。監視のための記録ではなく、その子に責任を持つ人が丁寧に残す個人の記録である。

Ayumi は、サービスを使う人々に対して同じ姿勢をとる。訪問者一人ひとりの歩みを正直に、隠さずにたどり、記録は自分の家の中に置き、より良い体験を届けるためだけに使う。クライアント API が「track(追跡する)」ではなく `record` と呼ぶのはこのためである。

### 1.4 設計原則

| ID | 原則 |
|---|---|
| P1 | **運用者が管理する通信先。** 計測データは自社アカウントに保存し、クライアントは指定の Ayumi エンドポイントとだけ通信する。シングルサインオンを設定すると API が指定の発行者と通信する（`SEC-27`）。プッシュ通知を設定したときは、プッシュ送信ワーカーが、運用者の指定した 1 つの Firebase プロジェクトについて Firebase Cloud Messaging と、クラウドが必要とする場合は Google のトークン交換とサービスアカウントの資格情報のサービスと通信する(`SEC-80`)。メールを有効にするとワーカーが宛先・送信元・件名・本文を指定の配信サービスに渡す（§12.6）。書き出しを有効にすると、定期起動のワーカーが、仮名化したイベントのファイルを運用者自身のアカウントのオブジェクトストアに書く(§11.7)。ほかのアカウントへは何も送らない。 |
| P2 | **最初からプライバシー重視。** 集めるのは最小限にし、識別子は仮名化し、IP アドレスや加工前のユーザーエージェント文字列は決して保存せず、オプトアウト(計測を断る意思表示)の信号に従う。 |
| P3 | **最初から安全。** いちばん安全な設定が既定の設定である。安全性を下げるには明示的な設定が要る。 |
| P4 | **使った分だけ払う。** 常時動く計算資源はなく、運用者が決めた上限なしに増え続ける保存状態もない。固定費がかかる数少ない任意のコンポーネントはクラウドごとに名前を挙げてあり(§19)、無効にできる。 |
| P5 | **クライアントは自分で持つ。** クライアントのコードは一度に読み通して監査できる小ささで、プラットフォームごとに 1 ファイルで出荷する。 |
| P6 | **決定的でテストしやすい。** ドメインロジックは副作用のない、クラウドに依存しない TypeScript で、時刻・乱数・鍵を引数として受け取る。インフラにはポート(外部とつなぐための抽象的な接続口)を通してだけアクセスする。 |
| P7 | **人が判断に加わる。** 訪問者に見えるものを変える操作や、ソースコードを書き換える操作は、すべて人がプレビューして承認する。 |

### 1.5 バージョン 1 で扱わないもの

バージョン 1 は、上の原則と衝突するものを意図的にすべて外している。実装者はこれらを暗黙に追加してはならない(**MUST NOT**)。

- SMS、Web プッシュ(P1)。アプリへのプッシュ通知は、Firebase Cloud Messaging だけを使い、運用者が設定している間だけ働く(§7.12–§7.15): ほかのプッシュの配信事業者は使わず、APNs へ直接は接続せず、Ayumi は Apple の鍵を扱わず、サービスアカウントの鍵を使わず、通知にプロフィールの値を入れない。
- アカウントの外へのデータの転送: 外向きの Webhook、他サービスや他アカウントへのエクスポート(P1)。§11.7 の任意の書き出しは、運用者自身のアカウントのオブジェクトストアにだけファイルを書き、そこから運用者自身のツールが読む。Ayumi がそれを他のサービスへ取り込むことはない。データベースは運用者のものであり、運用者はクラウド自身のツールで読んだりエクスポートしたりできる。運用者自身のバックエンドにできるのは尋ねることである。ある人がどのセグメントに属するかは、求められたときに答える(§12.5)。求められずに送るものは何もない。
- 書き出しを有効にする前に受け取ったイベント、集計、プロフィールの属性の書き出し、および gzip で圧縮した改行区切りの JSON 以外の形式での書き出し(§11.7)。
- 運用者が用意したスクリプトやフォーム入力欄をメッセージに入れること、およびホストページ自身の内容を書き換えること(P3)。
- 上限のないパターン照合: どのルールにも正規表現は使えない。代わりにグロブ照合(* などのワイルドカードによる照合)を用意する(P3)。
- 1 つのサイトまたはアプリを超えた本人の識別: フィンガープリント(端末の特徴から個人を割り出すこと)も、サイトをまたぐ識別子もない(P2)。
- 人の承認なしに訪問者に見えるものを自動で変えること。たとえば自己調整型のトラフィック配分(P7)。
- リンク先の中のテンプレート変数、運用者が独自に作るロール、顧客が管理する暗号鍵、マスターシークレットのローテーション(定期的な入れ替え)。
- 運用者のサインインで、環境ごとに 1 つの OpenID Connect の発行者(issuer)を超える外部の ID プロバイダー(`SEC-27`): SAML なし、2 つ目の発行者なし、プロバイダーによるアカウントの作成なし、訪問者の ID なし。

---

## 2. システムの概要

### 2.1 コンポーネント

| コンポーネント | 場所 | 役割 |
|---|---|---|
| **Core** | `packages/core` | ドメインモデルと検証スキーマ、ルールエンジン、実験の割り当て、プロフィールのリデューサー(イベントからプロフィールを組み立てる関数)、HTML / CSS サニタイザー、テンプレートの描画、サーフェスの描画、仮名化、トークン、統計、権限カタログ。Node.js とブラウザ向けの純粋な TypeScript。 |
| **API** | `packages/api` | HTTP バックエンド: 公開の受け付けと決定のエンドポイント、プッシュの端末の登録、サーバー間の受け付け、管理 API。そして **プッシュ送信ワーカー**。これは公開のアドレスを持たない 2 つ目の入口で、タイマーで起動してプッシュ通知を送る(§7.14)。さらに **書き出しワーカー**。これは公開のアドレスを持たない 3 つ目の入口で、1 時間に 1 回、書き出しのファイルを書く(§11.7)。ヘキサゴナル構成(ユースケースはポートにだけ依存する)。保存ドライバーはメモリ、SQLite、DynamoDB、Firestore、Cosmos DB。オブジェクトストアのドライバーはメモリ、ローカルのディレクトリ、S3、Cloud Storage、Blob Storage(§15.5)。プッシュの送信口のドライバーは FCM 用の 1 つ(§7.14)。 |
| **管理コンソール** | `packages/admin` | 運用者向けのシングルページアプリケーション。 |
| **CLI** | `packages/cli` | `ayumi-cx init`(環境のセットアップ)と `ayumi-cx migrate`(既存の計測コードの移行)。 |
| **クライアント** | `packages/clients/{web,ios,android,flutter}` | 1 ファイルのクライアント。 |
| **インフラ** | `infra/{aws,gcp,azure}` | Terraform モジュール。環境ごとに分離された 1 つのスタック。 |

### 2.2 実行時の構成

```
 Visitor device                         Operator's own cloud account (one stack per environment)
┌───────────────┐   HTTPS   ┌──────────────────────────────────────────────────────────────┐
│ web client /  │──────────▶│ Edge (CDN, optional on GCP and Azure)                          │
│ app client    │           │   /v1/*                        ──▶ API (function or container) │
└───────────────┘           │   /admin/*, /ayumi*.js         ──▶ static files               │
                            │   /images/*                    ──▶ uploaded images             │
                            │                                        │                       │
 Operator browser ─────────▶│                                        ▼                       │
 (admin console)            │                              document database, secret store   │
                            └──────────────────────────────────────────────────────────────┘
```

- エッジ(利用者に近い場所でリクエストを受ける CDN の層)を配置する場合、それが唯一の公開の入口であり、API はエッジを通らなかったリクエストを拒否する(`SEC-40`)。
- 管理コンソールと API は同じオリジンを共有するので、管理 API がオリジンをまたぐアクセスを必要とすることはない。
- 静的ファイルは、エッジの後ろの非公開のオブジェクトストレージから配信する(AWS)か、API のプロセス自身が `AYUMI_STATIC_DIR` から配信する(GCP、Azure、ローカル)。
- アップロードした画像(§8.8)は、別の非公開のオブジェクトストアに置き、同じオリジンの `/images/` で配信する: エッジがストアから直接配信する(AWS)か、API のプロセスがオブジェクトストアのポートを通して配信する(GCP、Azure、ローカル)。
- *ローカル* 構成は、SQLite またはメモリ上の保存を使う 1 つの Node.js プロセスである。
- **プッシュ**(任意、§7.12–§7.15)。プッシュ通知を設定している間は、クラウド自身のスケジューラーが `AYUMI_PUSH_TICK_MINUTES` 分ごとにプッシュ送信ワーカーを起動する: EventBridge Scheduler が 2 つ目の Lambda 関数を呼び出す(AWS)、Cloud Scheduler が 2 つ目の非公開の Cloud Run サービスを呼ぶ(GCP)、スケジュールを持つ Container Apps のジョブが動く(Azure)。*ローカル* 構成では、サーバーのプロセスがタイマーで動かす。ワーカーはドキュメントデータベースを読み、`fcm.googleapis.com` へ送る。AWS と Azure では、その前に自分のクラウドの ID を `sts.googleapis.com` で短時間だけ有効な Google のアクセストークンに交換する。どのクラウドでも、ワーカーは公開の入口を持たない。FCM は、アプリのチームが Firebase に登録した Apple の鍵を使い、APNs を通して iOS の端末に届ける。
- **書き出し**(任意、§11.7)。書き出しを有効にしている間は、クラウド自身のスケジューラーが毎時 15 分に書き出しワーカーを起動する: EventBridge Scheduler が 3 つ目の Lambda 関数を呼び出す(AWS)、Cloud Scheduler が Cloud Run のジョブを実行する(GCP)、スケジュールした Container Apps のジョブが動く(Azure)。*ローカル* の構成では、運用者が `--once` で実行する。ワーカーはデータベースの書き出し用のドキュメントを読み、同じアカウントの書き出し用のストアにファイルを書く。シークレットは読まず、公開の入口を持たない。

### 2.3 信頼境界

| 主体 | 信頼の度合い | 資格情報 |
|---|---|---|
| 訪問者の端末 | 信頼しない。送られてくるものはすべて検証し、データとして扱う。 | 公開の *クライアントキー*(環境とプラットフォームを識別する。秘密ではない)。 |
| アプリケーションのバックエンド | 運用者の自動処理として、ある程度信頼する。 | 明示的なスコープを持つ秘密の *API キー*。本人証明に署名するための *本人証明用シークレット*。 |
| 運用者(人) | ロールごとに認証・認可され、操作は監査される。運用者が書いたメッセージの内容もサニタイズする。 | パスワード、または環境の OpenID Connect の発行者によるシングルサインオン(`SEC-27`)+ 二要素認証、サーバー側のセッション。 |
| ID プロバイダー(任意) | 1 つの署名付き ID トークンの中の、確認済みのメールアドレスについてだけ信頼する。アカウントの作成・ロール・二要素認証については決して信頼しない。 | プロバイダーが発行した、環境のクライアント ID とクライアントシークレット。 |
| Firebase Cloud Messaging(任意) | 渡したものを届けることと、メッセージごとに受け付けたかどうかを伝えることについて信頼する。プロフィールのデータは決して渡さない。受け取るのは端末のトークン、通知の文面、開封トークン、リンクである(`PRIV-15`)。 | 保存した資格情報はない: プッシュ送信ワーカーの ID の、短時間だけ有効なアクセストークン(`SEC-83`)。 |
| クラウドアカウント | 信頼の基盤(信頼して計算を任せる部分)。 | 最小権限の IAM ロール。 |

### 2.4 用語

| 用語 | 意味 |
|---|---|
| **環境** | 分離された 1 つのデプロイ(例: `dev`、`stg`、`prod`)。環境どうしがデータを共有することはない。それぞれに **種別** がある: `production`、`staging`、`test`、`development`。 |
| **訪問者** | 1 つのブラウザプロファイルまたは 1 つのアプリのインストール。端末上で作られるランダムな `visitorId` で識別する。 |
| **プロフィール** | 訪問者または識別済みのユーザーについて Ayumi が知っていることを、サーバー側に記録したもの。 |
| **プロフィール属性** | プロフィール上の名前付きの値。組み込み先のアプリケーションまたはそのバックエンドが設定する。 |
| **セッション** | 活動のひとまとまりの期間。30 分間活動がないと新しいセッションが始まる。 |
| **イベント** | 行動についての、時刻付きの事実。アプリケーションはイベントを *記録する*。 |
| **ロケーション** | 訪問者がいまいる場所: ページ(Web)または画面(アプリ)。 |
| **セグメント** | 名前の付いた再利用できるルール。プロフィールはそれに一致するか、しないかのどちらかである。 |
| **お知らせ** | 接客の単位: 誰に、いつ、どのくらいの頻度で、どんな見た目のメッセージを見せるか。英語の表示と、API・イベント・識別子の名前では campaign と書く。 |
| **定義** | お知らせのうち、配信に影響するもの全部。**作業コピー** は運用者が編集するもの。**公開スナップショット** は公開の時点で固定されたコピーで、配信されるのはこれだけである。 |
| **バリアント** | お知らせの内容の 1 つの版。トラフィックの取り分を持つ。 |
| **ホールドアウト** | 配信対象のトラフィックのうち、あえて何も表示しない割合。効果を測るときの比較の基準に使う。 |
| **アーム** | バリアントまたはホールドアウトのどちらか。 |
| **トリガー** | 配信対象のメッセージを表示する、クライアント側のタイミング。 |
| **露出** | プロフィールがアームに入った時点(トリガーが発火した時点)。**インプレッション** は、バリアントが実際に描画された露出である。 |
| **ゴール** | お知らせの成功として数えるイベント。 |
| **サーフェス** | メッセージを描画する、隔離された入れ物。 |
| **運用者** | 管理コンソールにサインインする人。 |
| **プッシュの端末** | アプリが受け取った FCM トークンで登録した、1 つのアプリのインストール(`ios` または `android` の 1 人の訪問者)(§7.12)。 |
| **プッシュ通知** | 通知の文面・送る相手・時刻をまとめたもの。お知らせと同じように承認し、送る相手のプッシュの端末へ 1 回だけ送る(§7.12)。 |
| **送信** | 承認したプッシュ通知を 1 回届ける処理。プッシュ送信ワーカーが区切りごとに行う(§7.14)。 |

**名前の付け方。** 通信の形式とクライアント API は Ayumi 自身の名前を使う(`clientKey`、`record`、`setUser`、`setProfile`、`user_link`、`profile_set`、`location`、`clientTime`、`device`)。これらは `/v1` の契約の一部であり、他のシステムの名前の別名ではない。この分野で普通の英語である語(*event*、*session*、*page*、*screen*、*segment*、*campaign*)は、普通の意味で使う。

### 2.5 技術の基盤

| 分野 | 選択 |
|---|---|
| 言語と実行環境 | Node.js 24 上の TypeScript(strict)。ES モジュール。 |
| ワークスペース | pnpm ワークスペースと Turborepo。 |
| 検証 | zod。§12 のすべてのスキーマと、すべてのリクエスト / レスポンスの型は Core で一度だけ定義し、API・コンソール・CLI がそれを import する。 |
| Core の実行時の依存 | zod と parse5 のみ。 |
| API | Hono。エントリーポイント: `src/entry/node.ts`(コンテナとローカル用の Node.js サーバー)と `src/entry/lambda.ts`(API Gateway の HTTP API の後ろで動く AWS Lambda)。 |
| コンソール | React、Vite、Tailwind CSS。 |
| CLI | `@clack/prompts`、`@babel/parser`、parse5。 |
| テスト | Vitest。ネイティブクライアントには XCTest、JUnit、`flutter_test`。エンドツーエンドのテストには Playwright。 |
| インフラ | Terraform 1.11 以降。 |

それ以上の実行時の依存を加える場合は、`SEC-60`〜`SEC-62` に照らして正当化しなければならない(**MUST**)。

---

## 3. 取り決め

### 3.1 文字コード・時刻・識別子

- ペイロードはすべて UTF-8 の JSON である。タイムスタンプはミリ秒精度の UTC の ISO-8601 で、グレゴリオ暦・ASCII の数字を使い、正確に `yyyy-MM-ddTHH:mm:ss.SSSZ` の形に書く。例: `2026-12-01T09:30:00.000Z`。
- *暦日* は常に環境のレポート用タイムゾーン(`AYUMI_TIMEZONE`、IANA の名前)で判定し、`yyyymmdd` の形で書く。
- クライアントが作る識別子(`visitorId`、`sessionId`、イベントの `id`)は、クライアントが小文字のランダムな UUID バージョン 4 の文字列として作る。API は `^[a-z0-9-]{16,64}$` に一致する値はどれでも受け付け、それ以外の値はすべて拒否しなければならない(**MUST**)。
- サーバーが作る識別子は `<prefix>_<ulid>` の形で、`<ulid>` は 26 文字の小文字の Crockford base32 の ULID である。接頭辞: `cmp` お知らせ、`var` バリアント、`seg` セグメント、`opr` 運用者、`key` API キー、`ses` 運用者のセッション、`aud` 監査ログの項目、`pk` パスキー、`psh` プッシュ通知、`tst` プッシュ通知のテスト送信。
- **プロフィール ID** は、匿名のプロフィールなら `v:<visitorId>`、識別済みのプロフィールなら `u:<userKey>` である。`userKey` はアプリケーションのユーザー ID の仮名である(§5.2)。
- ハッシュは、特に断りがなければ小文字の 16 進数である。`base64url` はパディングなしである。
- **正規化 JSON** は RFC 8785(JCS)を指す。**FNV-1a** は UTF-8 のバイト列に対する 32 ビット版を指す。

### 3.2 スカラー・属性・上限

```ts
type Scalar = string | number | boolean
type Properties = Record<string, Scalar>                // event properties
type ProfileInput = Record<string, Scalar>              // profile properties as an application sends them
type ProfileValue = Scalar | { hashed: string }         // { hashed } is a pseudonymized value (PRIV-04): 'k1.' + 43 base64url characters (§5.2)
type ProfileProperties = Record<string, ProfileValue>   // profile properties as the server stores them
```

| 上限の対象 | 値 |
|---|---|
| 属性のキー | `^[A-Za-z_][A-Za-z0-9_]{0,63}$` |
| 1 イベントあたりの属性 | ≤ 32 |
| イベント属性の文字列 | ≤ 1024 UTF-16 コード単位 |
| 1 プロフィールあたりのプロフィール属性 | ≤ 50 |
| プロフィール属性の文字列 | ≤ 256 UTF-16 コード単位 |
| 数値 | 有限の IEEE-754 倍精度。整数は \|n\| ≤ 2^53 − 1 を満たさなければならない(**MUST**) |
| カスタムイベントの名前 | `^[A-Za-z][A-Za-z0-9_.:-]{0,63}$`。`ayumi` で始まってはならない(**MUST NOT**)(ASCII で大文字小文字を区別しない。予約済み) |
| ユーザー ID | 前後の空白を除いて 1–256 UTF-16 コード単位、制御文字なし |
| URL | ≤ 2048 UTF-16 コード単位、スキームは `http` または `https` |
| ページタイトル | ≤ 256 UTF-16 コード単位(クライアントが切り詰める) |
| 画面名 | 1–128 UTF-16 コード単位、制御文字なし(クライアントが切り詰める) |
| 1 リクエストあたりのイベント | 公開 ≤ 50(クライアントが送るのは ≤ 20。決定リクエストは 0 件でもよい) · サーバー ≤ 100、そのうち 1 つの対象について ≤ 50 |
| セグメントの照合のリクエスト | 重複のないセグメント ID 1–10 個 · 対象 1–100 件 |
| リクエストボディ | 公開のエンドポイントとサーバー間のエンドポイント 256 KiB · 管理 1 MiB · お知らせの作成 / 更新、インポート、画像のアップロード 4 MiB |
| アップロードする画像 | PNG、JPEG、GIF、WebP · ≤ 2 MiB(2,097,152 バイト) · 各辺 1–4,096 ピクセル · 幅 × 高さ ≤ 8,388,608 ピクセル · 表示用の名前は、前後の空白を除いて 1–120 UTF-16 コード単位、制御文字なし |
| 1 つの環境のアップロードした画像 | ≤ 500 個 · 合計の大きさ ≤ `AYUMI_IMAGE_TOTAL_MB` MiB(既定 100、多くても 1000。0 にするとアップロードを止める) |

すべての実装が同じように適用する決まり(§14.8 の適合性ベクトル(全クライアント共通のテストデータ)が実行できる形の定義である):

- パターンは文字列全体に対する ASCII の照合である。大文字小文字を区別しない照合は、指定がある場合でも ASCII の範囲だけで行う。
- 長さは UTF-16 コード単位で数える。切り詰めた結果が上位サロゲートで終わることはない。制御文字は U+0000–U+001F と U+007F–U+009F である。
- 値が `null` の属性は、キーが何であれ存在しないものとして扱う。`null` の値のキーは検査しない。有限でない数値、入れ子のオブジェクト、配列があると、その値は無効になる。
- 数値は、整数として表されていても浮動小数点として表されていても IEEE-754 倍精度として比較する。真偽値が数値として扱われることはない。文字列は正規化せず、UTF-16 コード単位の並びとして比較・検索する。
- 動的なキーを持つマップはプロトタイプなしで作り、自身のプロパティだけを引く。キー `__proto__`、`prototype`、`constructor` は拒否する(`SEC-54`)。
- アプリのクライアントが受け付けるネイティブの型 — Swift: `String`、`Bool`、`Int`、`Double`。Kotlin: `String`、`Boolean`、`Int`、`Long`、`Double`。Dart: `String`、`bool`、`int`、`double`。

### 3.3 プラットフォーム

```ts
type Platform = 'web' | 'ios' | 'android'
type Client = Platform | 'flutter'
type DeviceType = 'mobile' | 'tablet' | 'desktop'
```

`Platform` は訪問者が動いている場所で、ブラウザか、iOS または Android のアプリである。イベント、プロフィール、ターゲティング、ルール、クライアントキー、導入状況が記録するのはプラットフォームである。`Client` は §14 の 1 ファイルのクライアントのどれかである。Flutter クライアントはプラットフォームではない。iOS か Android の上で動き、動いているプラットフォームを送り、そのプラットフォームのクライアントキーを使う(§14.7)。

バックエンドから受け付けたイベントはプラットフォーム `server` として保存する。これは `Platform` ではなく、ターゲティングに現れることはない。

---

## 4. 行動計測

### 4.1 イベント

イベントの種類は閉じた集合である。アプリケーションが定義する行動には `type: "custom"` と `name` を使う。

```ts
type EventType =
  | 'session_start' | 'page_view' | 'page_leave' | 'screen_view' | 'screen_leave'
  | 'app_foreground' | 'app_background' | 'user_link' | 'profile_set' | 'custom'
  | 'campaign_exposure' | 'campaign_impression' | 'campaign_click' | 'campaign_dismiss' | 'push_open'

interface PageContext { url: string; title?: string; referrer?: string }
interface ScreenContext { name: string }

type ClientEvent = { id: string; timestamp: string; sessionId: string } & (
  | { type: 'session_start' }
  | { type: 'page_view'; page: PageContext }
  | { type: 'page_leave'; page: PageContext; dwellMs: number; maxScrollPercent?: number }
  | { type: 'screen_view'; screen: ScreenContext }
  | { type: 'screen_leave'; screen: ScreenContext; dwellMs: number }
  | { type: 'app_foreground' }
  | { type: 'app_background' }
  | { type: 'user_link'; userId: string; proof?: string; profile?: ProfileInput }
  | { type: 'profile_set'; profile: ProfileInput }
  | { type: 'custom'; name: string; properties?: Properties }
  | { type: 'campaign_exposure'; token: string; renderError?: 'unsupported' | 'load_failed' | 'timeout' | 'occupied' }
  | { type: 'campaign_impression'; token: string }
  | { type: 'campaign_click'; token: string; label?: string }
  | { type: 'campaign_dismiss'; token: string; reason: 'user' | 'navigation' }
  | { type: 'push_open'; token: string }
)
```

| 種類 | 送るもの | 意味 |
|---|---|---|
| `session_start` | 全クライアント、自動 | 新しいセッションの最初のイベント。 |
| `page_view` / `page_leave` | Web、自動 | あるページが現在のページになった / 現在のページでなくなった。`dwellMs`(整数 0–86,400,000)は文書が見えていた時間だけを数える。`maxScrollPercent` は整数 0–100。 |
| `screen_view` / `screen_leave` | アプリ、自動または明示 | ある画面が現在の画面になった / 現在の画面でなくなった。 |
| `app_foreground` / `app_background` | アプリ、自動 | アプリケーションのライフサイクル。 |
| `user_link` | 全部、明示(`setUser`) | 訪問者をアプリケーションのユーザーに結び付ける(§5.3)。 |
| `profile_set` | 全部、明示(`setProfile`) | プロフィール属性を設定する。 |
| `custom` | 全部、明示(`record`) | アプリケーションが定義する行動。 |
| `campaign_exposure` | 全部、自動 | ホールドアウトのアーム、または表示されなかったバリアントについてトリガーが発火した。表示されなかったのは、描画できなかったか、表示位置がふさがっていたため(`renderError`)。 |
| `campaign_impression` | 全部、自動 | バリアントが描画された。露出とインプレッションの両方として数える。 |
| `campaign_click` | 全部、自動 | 訪問者がリンクまたはクリック対象を操作した。`label`(≤ 64 コード単位)はその要素の `data-ayumi-label` である。 |
| `campaign_dismiss` | 全部、自動 | メッセージが閉じられた: `user`(閉じるボタン、Escape、戻る、背景)または `navigation`(ロケーションが変わった)。 |
| `push_open` | アプリ、明示的(`pushOpened`) | 人がプッシュ通知を開いた。`token` は通知のデータにある開封トークンである(§7.15)。セッションについては `custom` と同じに数える(§4.6)。 |

どのイベントも、作られたときのセッションの `sessionId` を持つ。したがって 1 つのバッチが複数のセッションにまたがることがある。`proof` は最大 512、`token` は最大 1024 UTF-16 コード単位である。それより長い値があるとイベントは無効になる(`invalid_event`)。有効期限が 13 桁以上の証明は無効である(`invalid_proof`)。検証に通らない `title` や `referrer` は、クライアントでは省き、サーバーでは(拒否せずに)捨てる。

### 4.2 リクエストの外枠

```ts
interface Envelope {
  clientKey: string
  visitorId: string
  platform: Platform
  clientVersion: string              // semantic version of the client file
  clientTime: string                 // client clock when this attempt was sent; set again on every attempt
  device?: {
    locale?: string                  // BCP 47, ≤ 35 chars
    timezone?: string                // IANA, ≤ 64 chars
    deviceType?: DeviceType
    appVersion?: string              // ≤ 32 chars
    osVersion?: string               // ≤ 32 chars
  }
  previewCode?: string               // only while the device is in preview pairing mode (§7.10)
  events: ClientEvent[]
}
```

- 公開のエンドポイントでは、外枠とイベントの未知のフィールドは無視する(将来の拡張に備えるため)。管理 API は未知のフィールドを拒否する。
- 無効な `device` のフィールドは存在しないものとして扱う。それでリクエストが失敗することはない。
- `previewCode` が §7.10 の文字種で 10 文字でない場合、外枠は無効になる(`400 validation_failed`)。
- `events` は、`/v1/events` では 1–50 件、`/v1/decide` では 0–50 件である。

`device` の求め方(上限に収まらない値はクライアントが省く):

| フィールド | Web | iOS | Android | Flutter |
|---|---|---|---|---|
| `locale` | `navigator.language` | `Locale.preferredLanguages.first` | `Locale.getDefault().toLanguageTag()` | `Platform.localeName` の `_` を `-` に置き換え、`.` または `@` で切る |
| `timezone` | `Intl.DateTimeFormat().resolvedOptions().timeZone` | `TimeZone.current.identifier` | `TimeZone.getDefault().id` | 設定のオプション。なければ省く |
| `appVersion` | 初期化のオプション | `CFBundleShortVersionString` | `PackageInfo.versionName` | 設定のオプション |
| `osVersion` | 省く | `UIDevice.current.systemVersion` | `Build.VERSION.RELEASE` | 省く |
| `deviceType` | ユーザーエージェントが `iPad` か `Tablet` を含む場合、または `maxTouchPoints > 1` で `Macintosh` を含む場合は `tablet`。そうでなく `Mobi` を含めば `mobile`。それ以外は `desktop` | イディオムが pad なら `tablet`、それ以外は `mobile` | `smallestScreenWidthDp ≥ 600` なら `tablet`、それ以外は `mobile` | 論理サイズの短い辺が 600 以上なら `tablet`、それ以外は `mobile` |

### 4.3 時刻の扱い

- サーバーはクライアントの時計を補正する: `occurredAt = event.timestamp + (serverNow − clientTime)`。サーバーで受け付けたイベントは `occurredAt = timestamp` とする。
- `occurredAt` が 7 日より前、または 5 分より先のイベントは、理由 `timestamp_out_of_range` で拒否する。
- クライアントは、7 日より古いキュー内のイベントを送らずに捨てなければならない(**MUST**)。

### 4.4 受け付けの手順と保証

API はまずリクエストのイベントを **準備** する: スキーマの検査、時刻の補正(§4.3)、衛生処理と仮名化(§4.5、§5.5)、本人証明と決定トークンの検証。準備の段階ではイベントを拒否するだけで、何も書き込まない。その後 API は、1 つの対象(訪問者、またはサーバーの受け付けで指定されたユーザー)の準備済みイベントを次の順に処理する。保存のポートにはトランザクションがなく、保証を生むのはこの順序である。

1. プロフィールを **解決する**: `PROFILE#v:<visitorId>` を読む。リンク(§5.3)があればたどり、保留中の統合があれば先に完了させる。
2. **畳み込む。** Core の副作用のない同期のリデューサーが、プロフィールと準備済みのイベントを受け取り、新しいプロフィール、保存するイベント、集計カウンターの増分(§11.1)を返す。プロフィールの重複排除リング(§5.1)にすでにあるイベントは、受け付けたと報告し、それ以外は何もしない。
3. **イベントを保存する。** 1 回の `batchPut` で行う。イベントのキーはクライアントのタイムスタンプと ID だけから作る(§15.2)ので、再試行は同じドキュメントを上書きする。書き出しが有効なとき(§11.7)は、同じ `batchPut` でその区切りの書き出しの写しのドキュメントも書く。
4. プロフィールを条件付きの `put`(`ifVersion`、新しいプロフィールなら `ifAbsent`)で **確定する**。`ConditionFailedError` なら手順 1 からやり直す。5 回試してもだめなら `503 unavailable` を返す。
5. 集計カウンターを **加算する**。リクエスト全体の増分をまとめ、カウンターのドキュメントごとに 1 回の `increment` を行う。その後、それぞれの回数の上限が許す範囲で、ライブフィードと導入状況を書き込む(§11.3、§11.5)。

**`user_link` を含むバッチ。** リデューサーが処理対象のプロフィールを途中で変えることはない。API は準備済みのイベントを、受け付けた `user_link` のうち、その訪問者がいま解決されるプロフィールと異なる対象を指すものの直前で区切り、区切った塊を順に、それぞれ手順 1–4 で処理する。そのような `user_link` で始まる塊の前に、API は §5.3 の手順を実行する。そのため、それより前のイベントはすでに匿名のプロフィールに確定しており、統合の対象に含まれる。その後リデューサーは、その `user_link` を他のイベントと同じように識別済みのプロフィールに適用する(その属性、リングへの登録、保存するイベント 1 件)。拒否された `user_link` では区切らない。手順 5 は最後の塊の後に一度だけ、全部の塊の増分で実行する。後の塊で失敗した場合、前の塊は確定したまま残る。再試行ではそれらをイベント ID で飛ばすので、手順 5 は確定済みの塊について実行されてから `503` が返る。サーバーの受け付けのリクエストの各対象についても同じである。

保証:

- イベントの `id` は重複排除のキーである。プロフィールの状態(ルールが使うカウンター、お知らせの状態)は、1 プロフィールあたり 64 イベントという再試行の範囲の中で、イベント ID について **ちょうど 1 回** 反映される。
- プロフィールを変えたイベントは、必ずイベントの保存先にある。
- 集計カウンターは **多くても 1 回** 反映される。二重に数えることはなく、手順 4 と 5 の間でプロセスが止まると少なく数えることがある。コンソールは集計の数値を「概数」と表示する。
- `POST /v1/decide` は、決定の前に自分のリクエストのイベントについて手順 1–5 を実行する(自分が書いたものを読める)。
- 複数の対象を指定するサーバーの受け付けのリクエストは、対象ごとに一連の手順を 1 回ずつ実行する。保存に失敗するとリクエスト全体が `503` で失敗する。これは安全に再試行できる。

保存操作の回数の上限は、プロフィールが統合中でなく、イベントが多くても 2 つの暦日に収まり、イベント名を登録しない(§11.1)1 人の訪問者について、決定のキャッシュが温まっている状態で、1 リクエストあたり次のとおりである(テストで確かめる): 読み取りは多くても 2 回。イベントのバッチ 1 回(書き出しが有効なときは、同じバッチにその区切りの書き出しの写しのドキュメントも入る。ふつうは 1 つで、区切りの保存したイベントの数を超えることはない)。プロフィールの書き込み 1 回。カウンターの加算は多くても 2 + 3 × (関わったお知らせのアームの数) 回 — 暦日ごとに日次のドキュメント 1 つ、アームごとに日別のドキュメントを最大 2 つとリビジョン別のドキュメントを 1 つ。フィードのバッチ 1 回。導入状況の書き込み 1 回。

### 4.5 URL の衛生処理(`PRIV-06`)

URL を送る前に Web クライアントが、保存する前にサーバーが行う。どちらも WHATWG の URL パーサーを使い、パーサーが文字列に戻した結果に次の手順を適用したものを結果とする。

1. スキームが `http` か `https` でなければ拒否する(他のスキームのページは計測しない)。
2. ユーザー名とパスワードを消す。
3. フラグメントを取り除く。
4. 加工前のクエリ(`?` を除く)を `&` で分ける。各組の名前は最初の `=` より前の部分で、`+` はそのままにしてパーセントデコードする(デコードできない名前は何にも一致しない)。名前が許可リストの項目と等しい組だけを、加工前の形のまま残す(大文字小文字を区別する。既定は `utm_source, utm_medium, utm_campaign, utm_term, utm_content`)。残した組を元の順に `&` でつなぐ。1 つも残らなければ `?` を付けない。
5. パスの中で、秘密の値や識別子に見えるセグメントを `~` に置き換える: 32 文字以上の 16 進数。UUID(8、4、4、4、12 文字の 16 進数をハイフンでつないだもの。ASCII で大文字小文字を区別しない)。または `[A-Za-z0-9_-]` の 24 文字以上で、小文字・大文字・数字をそれぞれ 1 つ以上含むもの。したがって、パスにこのような識別子を含むページは、前方一致では対象にできるが、個別には対象にできない。
6. 結果が 2048 コード単位を超える場合はクエリを捨てる。それでも長い場合、そのイベントはクライアント側で捨てる。

`referrer` はオリジンとパスだけにし(手順 1、2、5)、`http` / `https` でなければ省く。保存する `path` は、手順 5 の後のパス名を文字列にしたものである。クライアントはこれを送らない。サーバーはさらに運用者のパスのパターン(`AYUMI_URL_PATH_REDACT`。一致したパスをパターンそのものに置き換えて保存するグロブパターン)を、`path` と、保存する `url` と `referrer` の中のパスに適用する。URL の中に書くときは、パターンの先頭に `/` を付け、パターンの中の `?` と `#` はパーセントエンコードする。

### 4.6 セッション

クライアントは次の場合に新しいセッションを始める(新しい `sessionId`、`session_start`): イベントを記録するとき、それより前でいちばん新しいイベントが作られてから 30 分以上たっている場合。`reset()` の後。初回の起動時。セッション ID と、いちばん新しいイベントが作られた時刻は、ページの読み込みやアプリの再起動をまたいで保存しておく。`page_leave`、`screen_leave`、`app_background`、`campaign_*` のイベントがセッションを始めることはない。これらは自分のロケーションのセッションを引き継ぐ。時間切れの後もまだあるロケーションが現在のロケーションで、ページが再び見えるようになったとき / アプリが前面に戻ったとき、またはアプリケーションがイベントを記録したときは、クライアントはそのロケーションを終え(その離脱イベントは古いセッションに残る)、新しいセッションを始め、新しい決定とともに新しい表示イベントを送る。

### 4.7 同意とオプトアウト(`PRIV-08`)

クライアントは `consent ∈ { unset, granted, denied }` を保存しておき、次を計算する。

```
allowed = consent == granted || (consent == unset && !requireConsent && !globalPrivacyControl)
```

ここで `globalPrivacyControl` は、Web では `navigator.globalPrivacyControl === true`、それ以外では `false` である。

- `allowed` でない間、クライアントはリクエストを一切送らず、同意の値そのもの以外は何も保存しない。訪問者 ID もセッションもキューも持たない。以前に許可されていた間に保存したものは、送らずに消す。発火待ちのメッセージと表示中のメッセージは、イベントを送らずに取り除く。
- `optOut()` は `denied` を保存し、キュー・セッション・プレビューの状態・訪問者 ID を消し、送信中のリクエストの応答を無効にする。
- **プッシュの登録。** アプリのクライアントがプッシュのトークンを登録するのは `allowed` の間だけである。登録を保存している間に `optOut()` を呼ぶと、クライアントは取り消しの予定を 1 つだけ持つ — 訪問者 ID とプラットフォームだけで、ほかは持たない。そしてその予定について `token: null` の `POST /v1/push/devices` を送り(すぐに、または失敗したときは後の起動で)、その後予定を消す。7 日より古い取り消しの予定は送らずに消す。クライアントが `allowed` でない間に送るリクエストはこれだけである。サーバーに削除を頼むだけだからである。`reset()` はトークンを残す。次の登録がそれを新しい訪問者に移す(§7.12)。
- `optIn()` は `granted` を保存する。呼ぶ前にクライアントが `allowed` でなく、かつ現在のロケーションがある場合に限り、セッションを始め、その表示イベントを送り(Web: 元の `document.referrer` を付ける)、決定を要求する。
- `reset()` は同意の値を残したまま、現在のロケーションの離脱イベントを古い訪問者とセッションで送り、表示中のメッセージをイベントを送らずに取り除き、トリガーを解除し、送信中のリクエストの応答を無効にし、新しい訪問者とセッションを作り、新しい決定とともに現在のロケーションをもう一度送る。すでにキューにあるイベントはキューに残り、作られたときの訪問者 ID で届けられる(§14.2)。そのため、ある人について記録したものが、次の人の ID で送られることはない。アプリケーションはログアウトのときにこれを呼ぶべきである(**SHOULD**)。
- **無効になった** 応答は、その `messages` を無視する。そのバッチのイベントは受け付け済みとして扱う。
- `allowed` でない間にプレビューモードに入ると、どのビルドでもコンソールに警告を 1 つ出す。

---

## 5. プロフィールと本人の識別

### 5.1 プロフィール

```ts
interface Profile {
  id: string                                  // 'v:<visitorId>' | 'u:<userKey>'
  kind: 'anonymous' | 'identified'
  properties: ProfileProperties
  serverKeys: string[]                        // property keys owned by server ingestion (§5.5)
  firstSeenAt: string
  lastSeenAt: string                          // only moves forward
  previousSeenAt?: string                     // lastSeenAt before the current session started
  sessionCount: number                        // number of session_start events applied
  platforms: Platform[]
  counters: Record<string, EventCounter>      // key: event key; ≤ 50 keys
  campaigns: Record<string, CampaignState>    // key: campaignId; ≤ 50 entries (§7.11)
  recentEventIds: string[]                    // idempotency ring: the ring keys of the last 64 processed events, applied or not
  mergedVisitors: string[]                    // the last 8 merged visitor ids, in full
  pushOpens?: Record<string, string>          // key: push campaign id; value: time of the first applied push_open; ≤ 50 entries (§7.15)
}
interface EventCounter { total: number; days: Record<string, number>; lastDay: string }   // days: 'yyyymmdd' → count, last 30 days
interface ProfileLink { kind: 'link'; linkedTo: string; pending?: Profile }                // stored in place of a merged anonymous profile
```

- イベントの **イベントキー** は、その `type`、カスタムイベントなら `custom:<name>` である。
- イベントの **リングキー** は `base64url(SHA-256(id))` の先頭 12 文字である。先頭部分ではなくハッシュを使うので、バックエンドがよく作る、先頭が共通の ID どうしが衝突することはなく、しかもリングは小さく保てる。
- 書き込みのたびに、今日とその前の 29 暦日の範囲より前の日別の枠を取り除く。統合にはリクエストの日がないので、いちばん新しい `lastDay` で終わる 31 日間の枠を残す。`days` が持つ枠は多くても 31 個である。枠とタイムスタンプは `occurredAt` から求める。
- プロフィールのカウンターが 50 個を超えそうなときは、公開セット(公開スナップショットのルール・セグメントのルール・ゴール、§9.2)から **参照されていない** カウンターのうち、`lastDay` がいちばん古いものを追い出す。公開セットが参照できる異なるイベントキーは多くても 40 個なので(公開時に `409 limit_exceeded`)、配信が頼るカウンターが追い出されることはない。ルールの編集画面は、新たに参照したイベントの履歴が、非常に活発なプロフィールでは欠けていることがあると運用者に伝える。
- プロフィールのお知らせの状態が 50 個を超えそうなときは、`lastExposureAt` がいちばん古い状態を追い出す。
- `pushOpens` が 50 項目を超えそうなときは、時刻がいちばん古い項目を追い出す。
- `firstSeenAt` と `lastSeenAt` は、適用した `occurredAt` のうち最も早いものと最も遅いものである。`lastSeenAt` より古くない `session_start` は、`previousSeenAt` をその値にする。新しいプロフィールの最初のイベントでは何も設定しない。
- 識別済みのプロフィールに結び付いた端末は別のレコード(§15.2)なので、その数がプロフィールのドキュメントによって制限されることはない。

### 5.2 仮名化(`PRIV-03`、`PRIV-04`)

- アプリケーションのユーザー ID は決して保存しない。`userId` の前後の空白を除いて `userKey = "k1." + base64url(HMAC-SHA-256(K_user, userId))` とする。
- 仮名化したプロフィール属性の値は `{ hashed: "k1." + base64url(HMAC-SHA-256(K_property, key + "\n" + text)) }` である。`text` は、文字列ならその文字列、数値や真偽値ならその正規化 JSON である。
- `K_user` と `K_property` は導出した鍵である(§16.7)。`k1` は導出の方法を表し、バージョン 1 では固定である。

### 5.3 本人の解決

1. リンクのない訪問者からのイベントは、匿名のプロフィール `v:<visitorId>` に適用する。
2. `user_link` イベントは、有効な本人証明(§5.4)を持つ場合、本人確認が `unverified` の場合、またはサーバーの受け付けを通って届いた場合に受け付ける。それ以外は理由 `invalid_proof` で拒否し、何も変えない。
3. 匿名の訪問者について受け付けた `user_link` は、次の手順でそのプロフィールを `u:<userKey>` に **統合する**。どの解決処理も、`pending` のスナップショットを見つけたらこの手順を最後までやり遂げる。
   1. `PROFILE#v:<visitorId>` を `{ kind: 'link', linkedTo: 'u:<userKey>', pending: <the anonymous profile> }` に置き換える(読んだバージョンを条件とする)。プロフィールのない訪問者は、先に端末のレコードを書き(手順 2、`merged: false`)、その後リンクを `ifAbsent` で、`pending` なしで書く。`pending` のスナップショットがないと、後の解決処理が端末のレコードを書くことはないからである。
   2. 端末のレコード `PROFILE#u:<userKey>` / `V#<visitorId>` を `{ visitorId, linkedAt, merged }` で書く。`merged` は匿名のプロフィールを統合したかどうかを表す。これを統合の前に書くので、データがすでにユーザーのプロフィールに入っているかもしれない端末を、消去のときに必ず見つけられる。
   3. `u:<userKey>` を読む(なければ作る)。`pending` がない場合と、`mergedVisitors` にすでにその訪問者がいる場合を除き、下の表に従って `pending` を統合し、その訪問者を `mergedVisitors` に加え、条件付きの `put` で確定する。
   4. リンクを `pending` なしで書き直す。
4. リンクは一方向である。リンク済みの訪問者が別のユーザーにリンクされた場合、新しいユーザーについて `merged: false` の端末のレコードを書き、その後リンクの向き先を変える。データは移さない。前のユーザーの端末のレコードは残す。その訪問者のイベントの区画には、前のユーザーのイベントがまだあるからである。
5. サーバーで受け付けるイベントは、`visitorId` と `userId` のどちらか一方だけで対象を指定する。
6. 同じ訪問者のリンクのドキュメントと端末のレコードは、プロフィールの保持期間で期限切れになる。リンクを解決したときに残りの寿命が `retention − 30 days` より短ければ、両方を書き直す。向き先のプロフィールがもう存在しないリンクは削除し、その訪問者は新しい訪問者として扱う。

| フィールド | 統合の結果 |
|---|---|
| `properties` | 識別済みのプロフィールの値を優先する。欠けているキーは匿名のプロフィールで埋める。その後、イベントが持つ属性を適用する。 |
| `serverKeys` | 識別済みのプロフィールのもの。それに加えて、匿名のプロフィールの `serverKeys` のうち、統合で属性がコピーされたキーすべて。 |
| `previousSeenAt` | 識別済みのプロフィールのもの(識別済みのプロフィールが新しい場合は匿名のプロフィールのもの)。 |
| `firstSeenAt` / `lastSeenAt` | 最小 / 最大。 |
| `sessionCount` | 合計。 |
| `platforms` | 和集合。 |
| `counters` | キーごとに、`total` と日別の枠を合計し、`lastDay` は最大。その後 §5.1 のとおり数を制限する。 |
| `campaigns` | お知らせごとに — 期間全体のフィールド: `impressions`、`clicks`、`dismissals` は合計、`converted` は OR、`lastCadenceAt` は最大、セッションと日の表示間隔のフィールドは `lastCadenceAt` が遅い側のもの。リビジョンのフィールド: `revision` が大きい側を優先する。リビジョンが等しければ、`arm` は識別済みのプロフィールのもの、`exposedAt` は最小、`lastExposureAt` と `lastTokenIat` は最大、`clicked` は OR、`convertedAt` は最も早いもの。 |
| `recentEventIds` | 多くても 64 キーの和集合。それぞれのリングの新しい側から交互に取り、匿名のプロフィールのものを先にする(リングの項目は時刻を持たない)。 |
| `pushOpens` | 和集合。両方にあるキーは早い方の時刻。その後 §5.1 のとおり数を制限する。 |

### 5.4 本人証明(`SEC-33`)

本人確認は既定で `required` である。アプリケーションのバックエンドが、サインインしたユーザーについて証明を発行してクライアントに渡し、クライアントはそれを `setUser` に渡す。

```
expiry = epoch seconds, at most 24 hours ahead
proof  = "v1." + expiry + "." + base64url(HMAC-SHA-256(identitySecret,
           "ayumi:identity:v1\n" + environment + "\n" + userId + "\n" + expiry + "\n" + binding))
```

- `environment` は `AYUMI_ENV`、`binding` は空文字列か、証明を限定する `visitorId` のどちらかである。
- 証明はアプリケーション自身のバックエンドが、そのバックエンドの言語で計算するので、ここですべてのバイトを決めておく。HMAC の鍵は本人証明用シークレットの **デコードしたバイト列**(パディング付きの標準の base64、RFC 4648 §4)であり、テキストそのものではない。メッセージは UTF-8 である。`expiry` は先頭に 0 を付けない 10 進数で書く。`userId` は、ECMAScript の `String.prototype.trim` が定める前後の空白を取り除いて使う。バックエンドは、取り除く必要のない ID に署名すべきである(**SHOULD**)。
- テストベクトル(Core のテストと README で使う): シークレット `AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=`、環境 `prod`、ユーザー ID `user-123`、有効期限 `1800000000`。binding が空なら証明は `v1.1800000000.LinTWKhg-W81Mw4ka5FYGUzTS0mnd9IXqdVND0BO8Ro`、binding が `3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60` なら `v1.1800000000.wo8eN52QWHUKOGtHk3wEC7HCPrtK3epXVa2LfzCfQho` である。
- サーバーは、有効期限が未来で、かつ 24 時間 5 分より先でなく、現在または 1 つ前の本人証明用シークレットで `binding = ""` か `binding = envelope.visitorId` について MAC(改ざん検知用の符号)が一致する証明を受け付ける。比較は一定時間で行う。
- `AYUMI_IDENTITY_VERIFICATION=unverified` は検査を無効にする。これは明示的に設定しなければならず(**MUST**)、公開のクライアントキーを持つ誰もが、どのユーザーのプロフィールでも読んだり変えたりできるようになる。開発用と、`setUser` を一度も呼ばないサイト用である。
- テストで確かめる不変条件: 有効な証明がなければ、クライアントは、他のプロフィールの属性・カウンター・お知らせの状態を、自分が受け取る応答に影響させることが決してできない。

### 5.5 属性の中の個人データ

- `PRIV-04` 直接の識別子を表すプロフィール属性のキーは、受け付けのときに仮名化し、`{ hashed }` として保存する。組み込みの一覧は次のとおりで、`_` と `-` を取り除いた後に ASCII で大文字小文字を区別せずに比較する: `email, mail, emailaddress, phone, phonenumber, tel, mobile, name, firstname, lastname, fullname, username, nickname, address, street, zipcode, postalcode, postcode, birthday, birthdate, dateofbirth, dob, ssn, passport, ip, ipaddress`。`AYUMI_PII_KEYS` でキーを追加できる。`AYUMI_PII_PLAIN_KEYS` で、運用者があえて平文で持ちたいキー(たとえばあいさつ文に使う `first_name`)を対象から外せる。追加したキーは組み込みの一覧と同じように比較する。対象から外す指定は、書かれたとおりの形のキーにだけ効く。
- キーがこの一覧にあるイベント属性は捨てる。イベントは受け付け、応答には理由 `pii_property` の警告を載せる。
- `PRIV-05` 残ったすべての文字列(イベント属性、プロフィール属性、ページタイトル、画面名)の中で、サーバーは次のものを置き換える。
  - **メールアドレス** — `[A-Za-z0-9._%+-]` の 1–64 文字、`@`、その後に `.` で区切った `[A-Za-z0-9-]` の 1–63 文字のラベルが続き、`.` を 1 つ以上含み、最後のラベルが 2–24 文字の英字であるもの — を `[redacted:email]` に置き換える。
  - **支払いカードの番号** — 13–19 桁の数字(1 つの空白またはハイフンで区切られていてもよい)で、隣に別の数字がなく、Luhn のチェックを通るもの — を `[redacted:card]` に置き換える。

  一致は、いちばん左から、いちばん長いものを探す。メールアドレスには境界が要らない。ローカル部分がもっと長ければ最後の 64 文字を置き換え、最後のラベルの後にさらに文字が続く場合は、先頭の 2–24 文字の英字で一致とする。数字の並びが重なる場合は、Luhn のチェックを通るもののうち最も長いものを置き換える。

  URL では、パスの各セグメントと、残した各クエリ値をパーセントデコードした文字列に対して検査を行う(クエリ値は `+` を空白として読んだものも検査する)。一致を含むセグメントや値は、メールアドレスを含めば全体を `[redacted:email]` に、それ以外は `[redacted:card]` に置き換える。結果が 2048 コード単位を超える場合はクエリを捨てる。それでもページの URL が長いイベントは `invalid_event` で拒否する。検出処理は線形時間で、手で書いたものである(`SEC-52`)。置き換えによって文字列が入力の上限(§3.2)より長くなることがある。保存する文字列はその上限の 4 倍までで、そこで切り詰める。
- **サーバーが持つ属性。** サーバーの受け付けで設定した属性は `serverKeys` に記録する。クライアントのイベントはそれを変えることも消すこともできない(そのキーは警告 `server_owned_property` とともに飛ばす)。これにより、バックエンドはターゲティングに使う事実を確定させられる。

### 5.6 保持期間(`PRIV-07`)

- イベントは `occurredAt` から `AYUMI_EVENT_RETENTION_DAYS`(既定 180)日後に期限切れになる。
- プロフィールは `lastSeenAt` から `AYUMI_PROFILE_RETENTION_DAYS`(既定 395)日後に期限切れになる。セッションが 1 回しかない匿名のプロフィールは、代わりに `lastSeenAt` から 7 日後に期限切れになる。一度きりの訪問者や偽の訪問者が積み上がらないようにするためである。
- 期限切れはデータベース自身の有効期限の機能で行う(§15)。

---

## 6. ルールとセグメント

### 6.1 ルールの言語

```ts
type Rule = RuleGroup | Condition
interface RuleGroup { kind: 'group'; op: 'and' | 'or'; not?: boolean; children: Rule[] }

type Condition =
  | { kind: 'profile'; key: string; operator: ValueOperator; value?: Operand | Operand[] }
  | { kind: 'event_count'; event: EventSelector; operator: NumericOperator; value: number; withinDays?: number }
  | { kind: 'last_event'; event: EventSelector; operator: 'within_days' | 'not_within_days'; value: number }
  | { kind: 'first_seen'; operator: 'within_days' | 'not_within_days'; value: number }
  | { kind: 'last_seen'; operator: 'within_days' | 'not_within_days'; value: number }
  | { kind: 'session_count'; operator: NumericOperator; value: number }
  | { kind: 'identity'; value: 'anonymous' | 'identified' }
  | { kind: 'platform'; value: Platform[] }

type Operand = Scalar | { hashed: string }
type ValueOperator = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'not_contains'
                   | 'starts_with' | 'ends_with' | 'in' | 'not_in' | 'exists' | 'not_exists'
type NumericOperator = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'
interface EventSelector { type: EventType; name?: string }   // name required iff type === 'custom'
```

上限: グループの入れ子の深さは ≤ 4(ルートのグループを 1 と数える)。1 ルールあたり条件 ≤ 50、グループ ≤ 100(ルートを含む)。1 グループあたり子 ≤ 50。`withinDays` と `last_event` の値は 1–30。`first_seen` / `last_seen` の値は 1–3650。`in` / `not_in` のリストは ≤ 50 個。

### 6.2 評価の意味

評価は副作用のない関数 `evaluateRule(rule, profile, ctx)` で、`ctx = { now, timezone, platform?, deviceType?, outsideVisit? }` である。§6.1 の上限を外れたルールや、既知の IANA の名前でないタイムゾーンは評価エラーであり、真にも偽にもならない。該当するお知らせは飛ばす(§9.2)。

- `op: 'and'` のグループは、子がすべて真なら真(空なら真)。`'or'` は子のどれかが真なら真(空なら偽)。`not` は結果を反転する。
- **プロフィールの条件。** 属性がない場合、演算子はすべて偽になる。ただし `not_exists`、`neq`、`not_in`、`not_contains` は真になる。
  - `eq` / `neq` は型変換せずに比較する: 型の違う値は等しくない。
  - `gt`、`gte`、`lt`、`lte` は両辺が数値でなければならず、そうでなければ偽。
  - `contains`、`not_contains`、`starts_with`、`ends_with` は両辺が文字列でなければならず、大文字小文字を区別する。
  - 仮名化した属性で意味があるのは `eq`、`neq`、`in`、`not_in`、`exists`、`not_exists` だけである。比較の値は `{ hashed }` の値で、等しいかどうかを比べる。他の演算子は偽。
- **比較の値の仮名化。** ルールを保存するとき、プロフィールの条件が仮名化するキーを対象にしていれば、API は平文の比較の値をそれぞれ `{ hashed }` に置き換える。加工前の個人の値がルールに保存されることも、返されることもない。
- **`event_count`** は、セレクターのイベントキーについてプロフィールのカウンターを比べる: 期間全体の `total`、または今日とその前の `withinDays − 1` 暦日の日別の枠の合計。
- **`last_event`** の `within_days n` は、今日とその前の `n − 1` 日の中に、件数が 0 でない日別の枠があれば真。
- **`first_seen`** の `within_days n` は、`firstSeenAt` が `now` より `n × 24 h` 未満前なら真。
- **`last_seen`** は `previousSeenAt`(現在のセッションより前の最後の活動)に対して評価する。そのため「n 日間来ていない」が、戻ってきた訪問者に一致しうる。`previousSeenAt` がない場合、どちらの演算子も偽。`ctx.outsideVisit` が真のとき、つまりセグメントの照合のリクエスト(§12.5)のように評価が訪問の一部でないときは、代わりに `lastSeenAt` に対して評価する。そのため、今日戻ってきた人は「来ていない」には数えない。
- **`identity`** はプロフィールの `kind` に一致するかどうか。**`platform`** は `ctx.platform` がリストにあれば真。リクエストがない場合(たとえばプロフィールの確認画面)は、`profile.platforms` のどれかがリストにあれば真。

### 6.3 セグメント

```ts
interface Segment {
  id: string
  name: string            // 1–120 chars, unique per environment (compared after trimming and lower-casing)
  description?: string    // ≤ 500 chars
  rule: RuleGroup
  createdAt: string; updatedAt: string
  createdBy: string; updatedBy: string
  version: number
}
```

- 所属はその都度プロフィールから計算する。所属の一覧を保存しておくことはない。
- 公開したお知らせは、**公開した時点の** セグメントのルールで配信する(§7.1)。セグメントを編集しても公開中のお知らせは変わらない。コンソールは、どの公開中のお知らせがまだ前のルールを使っているかを示す。
- アーカイブしていないお知らせの作業コピーが参照している間は、セグメントを削除できない(`409 segment_in_use`。そのようなお知らせごとに詳細 `{ path: "campaigns", message: <campaign id> }` を 1 つ付ける)。
- 1 環境あたりセグメントは ≤ 200 個。

---

## 7. お知らせ

### 7.1 モデル

```ts
interface Campaign {
  id: string
  name: string                           // 1–120 chars
  description?: string                   // ≤ 500 chars
  status: 'draft' | 'in_review' | 'published' | 'paused' | 'archived'
  definition: Definition                 // working copy
  definitionHash: string                 // hash of the working copy, see below
  live?: LiveInfo                        // present once the campaign has been published
  revisions: RevisionInfo[]              // one entry per experiment revision, oldest first, ≤ 100
  editors: string[]                      // operators who changed the definition since the last publication
  review?: { submittedBy: string; submittedAt: string; definitionHash: string; fromStatus: 'draft' | 'paused' }
  lastRejection?: { by: string; at: string; note: string }
  sanitizer: { policyVersion: number; configHash: string }
  warnings: CampaignWarning[]            // computed when read, never stored
  createdAt: string; updatedAt: string
  createdBy: string; updatedBy: string
  version: number                        // optimistic concurrency; equals the stored document version
}
interface Definition {
  priority: number                       // integer 0–1000, higher wins, default 500
  coexistence: 'exclusive' | 'parallel'  // default 'exclusive'
  targeting: Targeting
  schedule: Schedule
  trigger: Trigger
  frequency: Frequency
  goal?: Goal
  variants: Variant[]                    // 1–5
}
interface LiveInfo {
  definitionHash: string
  experimentRevision: number
  publishedAt: string; publishedBy: string           // the submitter after an approval, else the publishing operator
  approvedBy?: string                    // absent when published without approval
  solo?: true                            // approved under the single-approver rule (§7.9)
}
interface RevisionInfo {
  revision: number; startedAt: string; endedAt?: string
  arms: { id: string; name: string; allocation: number; enabled: boolean }[]
  holdout: number                        // basis points
  goal?: Goal
}
type CampaignWarning = { code: 'segment_missing' | 'segment_changed' | 'content_resanitized'; detail: string }
```

- **公開スナップショット。** 公開すると、定義のコピーを、参照しているすべてのセグメントのルールと一緒に固定する。配信・帰属・レポートはこのスナップショットだけを読む。作業コピーは、もう一度公開するまで訪問者に影響しない。
- **`definitionHash`** は `{ definition, segments }` の正規化 JSON の SHA-256 である。`definition` はサニタイズ済みの内容を含む `Definition` のすべてのフィールドを持ち、`segments` は `targeting` が参照する各セグメント ID をその現在のルールに対応させる(セグメントがもう存在しなければ `null`)。`name`、`description`、状態、メタデータは含めない。書き込みのたび、および `submit`、`approve`、`publish` のたびに、現在のデータから計算し直す。
- **上限:** 1 環境あたりアーカイブしていないお知らせは ≤ 500 個。101 番目の実験リビジョンが必要になる公開は拒否する。保存するお知らせのレコード(内容を除く)は ≤ 300 KiB(`409 limit_exceeded`)。

### 7.2 ターゲティング

```ts
interface Targeting {
  platforms: Platform[]                                   // ≥ 1
  audience: 'all' | 'anonymous' | 'identified'
  deviceTypes?: DeviceType[]                              // absent = all
  segments: { include: string[]; includeMode: 'any' | 'all'; exclude: string[] }   // segment ids, ≤ 10 each
  rule?: RuleGroup                                        // additional inline conditions (§6)
  pages: { include: LocationRule[]; exclude: LocationRule[] }     // web; ≤ 20 each
  screens: { include: LocationRule[]; exclude: LocationRule[] }   // apps; ≤ 20 each
}
interface LocationRule {
  field: 'url' | 'path' | 'screen'
  operator: 'equals' | 'starts_with' | 'ends_with' | 'contains' | 'glob'
  value: string                                           // 1–512 chars
}
```

- プロフィールが一致するのは、次のすべてを満たすときである: リクエストのプラットフォームが一覧にある。`audience` がプロフィールの種別に合う。`deviceTypes` がないか、リクエストの端末の種類を含む(端末の種類のないリクエストは、制限のあるお知らせに一致しない)。セグメントの条件が成り立つ(`include` が空なら制約なし。そうでなければ含めるセグメントのどれか / すべてに一致し、除外するセグメントのどれにも一致しない)。`rule` がないか、真である。ロケーションの条件が成り立つ。
- ロケーションの条件: `web` では `pages` の一覧を、フィールド `url`(§4.5 の衛生処理済みの URL)または `path`(その URL のパス名)で使う。アプリでは `screens` の一覧をフィールド `screen` で使う。`include` が空ならどこでも。そうでなければ含めるルールの少なくとも 1 つに一致し、除外するルールのどれにも一致しない。
- `glob` は `*`(UTF-16 コード単位の任意の並び。空でもよい)と `?`(ちょうど 1 つの UTF-16 コード単位)に対応する。それ以外はすべて文字どおりに扱う。照合は大文字小文字を区別し、`len(pattern) × len(input)` に比例する時間で行わなければならない(**MUST**)(`SEC-52`)。
- もう存在しないセグメントは警告 `segment_missing` を出す。含めるセグメントとしては一致しない。除外するセグメントとしてはターゲティング全体を不成立にする。誰がその外にいるのかを知りようがないからである。

### 7.3 スケジュール

```ts
interface Schedule {
  startAt?: string
  endAt?: string
  weekly?: { timezone: string; windows: WeeklyWindow[] }  // ≤ 14 windows
}
interface WeeklyWindow { days: number[]; start: string; end: string }   // days 0 (Sunday)–6; 'HH:MM', end may be '24:00'; start < end
```

お知らせがスケジュール内にあるのは、`startAt ≤ now < endAt`(ない境界は開いているものとする)で、かつ `weekly` があれば `weekly.timezone` での現地時刻が、一覧にある曜日の少なくとも 1 つの時間帯に入っている(`start ≤ local time < end`)ときである。夏時間の切り替えで飛ばされる現地時刻はどれにも一致せず、繰り返される現地時刻は 2 回とも一致する。時間帯が真夜中をまたぐことはない。夜をまたぐ範囲は 2 つの時間帯で表す。スケジュールはサーバーの時刻だけで評価する。

### 7.4 トリガー

```ts
type Trigger =
  | { type: 'immediate' }
  | { type: 'dwell'; seconds: number }                    // 1–3600, visible time on the current location
  | { type: 'scroll'; percent: number }                   // 1–100, web only
  | { type: 'event'; name: string; conditions?: PropertyCondition[] }   // custom event name; ≤ 5 conditions

interface PropertyCondition {
  property: string
  operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'exists' | 'not_exists'
  value?: Scalar
}
```

トリガーはクライアントで評価する。属性の条件は AND で組み合わせ、どのプラットフォームでもまったく同じ次の意味を使う。

| 演算子 | 真になるとき |
|---|---|
| `exists` | 属性がある |
| `not_exists` | 属性がない |
| `eq` | 属性があり、`value` と同じ型で、等しい |
| `neq` | 属性がない、または型が違う、または等しくない |
| `gt` `gte` `lt` `lte` | 属性があり、両方が数値で、比較が成り立つ |
| `contains` | 属性があり、両方が文字列で、属性が `value` を含む(大文字小文字を区別する。空の `value` はどの文字列にも含まれる) |

`value` が必要な演算子なのに値がない条件は偽である(`neq` は真)。キー `__proto__`、`prototype`、`constructor` は常に存在しないものとして扱う(`SEC-54`)。`scroll` トリガーのお知らせは `web` プラットフォームだけを対象にしなければならない(**MUST**)。クライアントは、知らないトリガーの種類や演算子を持つメッセージと、`seconds` が 1–3600 の外にある `dwell` トリガーを無視する。

### 7.5 頻度

```ts
interface Frequency {
  maxImpressionsTotal?: number        // 1–1000 per profile, over the campaign's lifetime
  maxImpressionsPerDay?: number       // 1–100, calendar day in the reporting time zone
  maxImpressionsPerSession?: number   // 1–100
  minIntervalSeconds?: number         // 1–2,592,000 between impressions
  stopAfterClicks?: number            // 1–100
  stopAfterDismissals?: number        // 1–100, counts dismissals with reason 'user'
  stopAfterConversion: boolean        // default true
}
```

指定されている上限はすべて同時に適用し、決定のときにサーバーがプロフィールのお知らせの状態から確かめる。セッションあたりの回数は、状態の `sessionId` が決定リクエストの `sessionId` と等しければ `sessionImpressions`、そうでなければ 0 である。`explain`(§12.4)はこれを新しいセッションとして評価する。ホールドアウトの露出も、インプレッションと同じ表示間隔のカウンターを進める。そのため、どちらのアームも同じリズムを経験する。同時に処理が走る場合、上限はできる範囲で守るものである: 報告されたインプレッションを、上限のためにサーバーが拒否することはない。未来の時刻であるか読み取れない `lastCadenceAt` は、`minIntervalSeconds` の上限に達したものとして数える。

### 7.6 共存・優先度・表示位置

- 決定は、配信対象のお知らせを `priority` の降順、次に `id` の昇順で並べ、多くても 10 個まで返す。
- トリガーが発火すると、どのクライアントも次の **ゲート** を適用する。バリアントが画面の場所を必要とする時点までは、バリアントとホールドアウトを同じように扱う。これにより、実験のアームどうしを比べられる状態に保つ。
  1. そのメッセージがこのロケーションですでに露出済みか、捨てられていれば、終わる。
  2. そのメッセージが `exclusive` で、排他的なメッセージが表示中か、このロケーションで排他的なメッセージがすでに(バリアントとして、またはホールドアウトとして)露出済みであれば、イベントを送らずに、このロケーションでは捨てる。
  3. そのメッセージがバリアントで、同じ `position` に別のメッセージが表示中であれば、描画せず、`renderError: "occupied"` 付きの `campaign_exposure` を送る。
  4. それ以外は露出させる: ホールドアウト → `campaign_exposure`。バリアント → 描画して `campaign_impression`、描画に失敗したら `renderError` 付きの `campaign_exposure`。
- メッセージは、規則 3 または 4 がそのメッセージのイベントを送った時点で、そのロケーションで **露出済み** になる。バリアントは、規則 4 を通った時点から取り除かれるまで **表示中** である。アプリのホストが `ready` を待つ時間(§8.6)も含む。
- `parallel` のメッセージは、規則 2 で他を妨げることも、妨げられることもない。同時に発火したトリガーは、応答の順に処理する。
- システムメッセージ(§7.10)はゲートを通らない: 常に描画し、イベントを送らず、表示中や露出済みとして数えることもない。

### 7.7 バリアント・配分・ホールドアウト

```ts
interface Variant {
  id: string
  name: string            // 1–60 chars
  allocation: number      // basis points, integer 0–10000
  enabled: boolean
  content: Content
}
interface Content {
  html: string            // input ≤ 262,144 code units; ≤ 64 KiB UTF-8 after sanitizing
  css: string             // input ≤ 131,072 code units; ≤ 32 KiB UTF-8 after sanitizing
  layout: Layout
  label?: string          // accessible name of the message, ≤ 120 chars
}
interface Layout {
  position: 'center' | 'top' | 'bottom' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  backdrop: boolean           // modal: dims and blocks the page / app behind the message
  dismissOnBackdrop: boolean  // only meaningful when backdrop is true
  closeButton: boolean        // close control drawn by the surface itself; default true
}
```

- すべてのバリアントの配分の合計は ≤ 10000 でなければならない(**MUST**)。残りが **ホールドアウト** である。
- **モーダルのメッセージには、フレームが持つ出口が必ずある。** `backdrop` が真なら、`closeButton` か `dismissOnBackdrop` が真でなければならない(**MUST**)(そうでなければ検証エラー)。内容の中に閉じる要素を加えてもよいが、それだけが出口になることはない。誰もテストしていない端末では、内容が見えなかったり壊れていたりすることがあるからである。さらに、Escape(Web)とシステムの戻る操作(Android クライアント)は、いちばん最近表示したモーダルのメッセージを閉じる。
- **割り当て。** `bucket = uint32(first 4 bytes of HMAC-SHA-256(K_assign, campaignId + "\n" + experimentRevision + "\n" + profileId)) mod 10000`。4 バイトはビッグエンディアンで読み、`experimentRevision` は 10 進数で書く。バリアントは配列の順に連続した範囲を占める。最後のバリアントの後の範囲がホールドアウトである。鍵は秘密なので、訪問者が特定のアームに入るような識別子を選ぶことはできない。
- バケットが無効なバリアントの範囲に入るプロフィールは、どのアームにも入らない: 何も表示せず、何も数えない。
- **割り当ての固定。** プロフィールにある実験リビジョンの露出が記録されたら、その `arm` はプロフィールから読み、そのリビジョンについては決して計算し直さない。最初の露出で記録するアームは、検証済みの決定トークンにあるものである。同じリビジョンの別のアームを示す後のトークンは、記録済みのアームとして数える。
- お知らせを公開できるには、配分が 0 より大きい有効なバリアントが少なくとも 1 つ必要である。

### 7.8 ゴール・帰属・実験リビジョン

```ts
interface Goal {
  event: EventSelector
  window: 'session' | '1d' | '7d' | '30d'
}
```

- **帰属。** 公開スナップショットの `goal.event` に一致するイベントは、プロフィールに、その実験リビジョンについて `convertedAt` のないお知らせの状態があり、その `lastExposureAt` がイベントより前の期間内(時計のずれに 60 秒の余裕を見る)にあるとき、実験リビジョンごとに 1 回、そのプロフィールをコンバージョンさせる。`session` では、イベントの `sessionId` が `lastExposureSessionId` と等しくなければならない。セッションのないイベント(サーバーの受け付け)では、`session` は `lastExposureAt` から 30 分以内を意味する。1 つのイベントが複数のお知らせをコンバージョンさせてもよい。
- 公開セット(§9.2)のどのお知らせも — `published`、`paused`、または一時停止の後に `in_review` に戻ったもの — コンバージョンを帰属させ、お知らせのイベントを適用する(§7.11)。配信するのは `published` のお知らせだけである。サーバーで受け付けたイベントはゴールを満たしうるが、トリガーを発火させることはない。
- **実験の署名:** `{ goal, variants }` の正規化 JSON である。`goal` はゴールまたは `null`、`variants` は `[variantId, allocation, enabled]` の順序付きの一覧である。バリアントの名前は含めない。署名が変わらない公開は、現在のリビジョンのアームの名前を更新する。`experimentRevision` は 1 から始まり、公開の署名が前の公開スナップショットのものと違うときに 1 増える。1 増えるたびに、現在の `RevisionInfo` を閉じ(`endedAt`)、新しいものを後ろに加える。統計と固定された割り当ては、リビジョンごとに分かれる。

### 7.9 ライフサイクルと承認

新しいお知らせは `draft` である。配信するのは `published` のお知らせだけである。どの書き込みも最後に読んだ `version` を持ち、一致しなければ `409 version_conflict` で失敗する。お知らせを完全に削除することはない。そのためレポートの一貫性が保たれる。

| 状態 | 操作 | 承認 `required` | 承認 `off` | 権限 |
|---|---|---|---|---|
| `draft`、`paused` | 保存 | 状態は変わらない | 状態は変わらない | `campaign:write` |
| `in_review`、`published` | 保存 | `name` と `description` だけ変えてよい(それ以外の変更は `409 invalid_state`) | 同じ | `campaign:write` |
| `draft`、`paused` | `submit` | `in_review` | `409 invalid_state` | `campaign:submit` |
| `in_review` | `withdraw` | `review.fromStatus` に戻る | 同じ | 提出した人、または `campaign:approve` |
| `in_review` | `approve` | `published` | `published` | `campaign:approve` |
| `in_review` | `reject`(コメント付き) | `review.fromStatus` に戻る | 同じ | `campaign:approve` |
| `draft`、`in_review` | `publish` | `409 approval_required` | `published` | `campaign:publish` |
| `paused` | `publish` | `definitionHash` が公開スナップショットのものと等しければ `published`、そうでなければ `409 approval_required` | `published` | `campaign:publish` |
| `published` | `pause` | `paused` | `paused` | `campaign:publish` |
| `archived` 以外 | `archive` | `archived` | `archived` | `campaign:archive` |
| すべて | `duplicate` | 新しい `draft` | 新しい `draft` | `campaign:write` |

それ以外の組み合わせはすべて `409 invalid_state` である。`archived` は終わりの状態である。`withdraw` と `reject` は、お知らせに公開スナップショットがあれば `paused` に、なければ `draft` に戻る。これは、矛盾のないレコードでは `review.fromStatus` と同じである。

- **`submit`、`approve`、`publish` の前の確認:** 定義が公開できる(§7.7)、参照しているセグメントがすべて存在する、内容が名前を挙げているアップロードした画像がすべて保存済みである(§8.8)、内容にテンプレートの問題がない(§8.5)、対象のプラットフォームに関わる決まりが成り立つ(スクロールのトリガーと相対リンクは、有効かどうかにかかわらずすべてのバリアントで、Web 専用である)。失敗は `400 validation_failed` である。テンプレートの問題と、保存済みでない画像の名前を挙げていることは、保存も止める。他の確認は保存を止めない。
- **二人ルール(`SEC-22`)。** `approve` には、承認する人が `review.submittedBy` でなく、`editors` にも入っていないことが必要である。違反は `409 self_approval` である。このルールと下のハッシュの確認は、どちらの承認モードでも `approve` に適用する。計算し直した `definitionHash` は `review.definitionHash` と等しくなければならず、そうでなければ `409 review_outdated` である。
  - *このルールが何に支えられているか。* 承認できるアカウントを作る・リセットする・再び有効にすることはオーナーにしかできず、残りのアカウントを管理する管理者は自分では何も承認できない(§10.2)。したがって、1 人の人がこのルールを破れるのは `owner` ロールを持つ場合だけである: オーナーは環境の信頼の根元である。
  - *事後に見つけるための仕組み。* `approve` の監査ログの項目は、承認した人の現在の資格情報を提出した人か編集した人が発行した場合、またはその逆の場合に、`details.credentialsRelated = true` を持つ。
- **単独承認ルール。** `campaign:approve` を持つ状態 `active` の運用者が 2 人未満の間は、その 1 人の運用者が、自分が提出または編集した提出を、直近の認証(`SEC-06`)の後に承認してよい。他の人の提出を承認するのは普通の承認である。公開スナップショットには `solo` の印を付け、監査ログの項目にも記録し、コンソールは二人承認が働いていないことを常に表示する。
- **公開** は、公開スナップショットを保存し、`LiveInfo` を設定し、`editors`、`review`、`lastRejection` を消し、リビジョンを更新し、処理したインスタンスの決定のキャッシュを無効にする。`definitionHash` が公開スナップショットのものと等しい `paused` のお知らせの公開は再開である: スナップショット、`LiveInfo`、リビジョンはそのまま残る。一時停止は、処理したインスタンスではすぐに、他のインスタンスでは 30 秒以内に配信を止める(§9.2)。
- **確認の順序。** 最初に失敗した確認で答える: 権限(`403 forbidden`)、`version_conflict`、表(`invalid_state`、`approval_required`)、`self_approval`、`reauth_required`、`review_outdated`、`validation_failed`、`limit_exceeded`。

### 7.10 プレビュー

プレビューは、1 つのバリアントの **作業コピー** を、運用者が操作する端末に、その端末だけに表示する。

1. 端末が *ペアリングモード* に入る: Web では、サイトのどれかのページをフラグメント `#ayumi_preview` 付きで開くか、`preview` コマンドで入る。アプリでは `preview(true)` で入る。クライアントは `ABCDEFGHJKMNPQRSTVWXYZ23456789` から 10 文字のランダムな **プレビューコード** を作り、タブ / アプリのセッションの間持ち続け、決定リクエストのたびに `previewCode` として送る。
2. コードが結び付いていない間、決定の応答は、コードを表示する 1 つのシステムメッセージである(`XXXXX-XXXXX`)。
3. `campaign:preview` を持つ運用者がコンソールにコードを入力する: `POST /campaigns/:id/preview { variantId, code }` がそのコードをそのバリアントに 60 分間結び付ける。
4. コードが結び付いている間、その端末へのどの決定も、ちょうどそのバリアント — サニタイズ済みで、トリガーは `immediate`、状態・ターゲティング・スケジュール・頻度を無視したもの — と、端末がプレビューモードであることを示すシステムの目印のメッセージを返す。お知らせを保存して端末で再読み込みすれば、新しい内容が表示される。
5. システムメッセージを閉じるとペアリングモードを抜ける: クライアントはプレビューコードを消し、すべてのメッセージを取り除き、現在のロケーションについて新しい決定を要求する。`preview` コマンドでペアリングモードに入ったり抜けたりしても同じことをする。どちらの場合も、現在のロケーションのゲートの状態(§7.6)は空から始まる。ロケーションが変わると、ペアリングモードを抜けずにシステムメッセージを取り除く。次の決定でまた返ってくる。

- コードがリンクに入って運ばれることはないので、プレビューを他の人に送ることはできない。運用者はその端末でコードを読めなければならない。
- プレビュー用に発行した決定トークンはプレビューの印を持つ。そのようなトークンを持つお知らせのイベントは `preview: true` 付きで保存し、プロフィールの状態を変えず、すべての統計から外す(`PRIV-11`)。その端末の他のイベントは普通に処理する。
- 知らないコードや期限切れのコードは、単に結び付いていないままになる。コードの形式に合わない `previewCode` は `400 validation_failed` である。
- 結び付いたお知らせやバリアントが不明、アーカイブ済み、または読めない場合、あるいはバリアントがプロフィールにないテンプレート変数を必要とする場合、応答にはプレビューの目印だけが入る。プレビューの決定トークンのリビジョンは、公開中の実験リビジョン、一度も公開していないお知らせでは 1 である。

### 7.11 お知らせの状態

```ts
interface CampaignState {
  // lifetime, never reset
  impressions: number                 // cadence count: variant impressions and holdout exposures
  clicks: number
  dismissals: number                  // reason 'user' only
  converted: boolean
  lastCadenceAt?: string
  sessionId?: string; sessionImpressions: number
  dayKey?: string; dayImpressions: number
  // current experiment revision, reset when the revision changes
  revision: number
  arm: string                         // variantId | 'holdout'
  exposedAt: string                   // first exposure in this revision
  lastExposureAt: string
  lastExposureSessionId?: string
  lastTokenIat: number                // issue time (ms) of the newest counted decision token
  clicked: boolean
  convertedAt?: string
}
```

トークンが §9.4 に通らない `campaign_*` イベントは `invalid_token` で拒否し、保存しない。有効なトークンを持つイベントは、そのトークンがプレビューのトークンでなく、公開セットにあるお知らせを示し、公開中の `experimentRevision` を持つ場合に限り **適用する**。適用しない有効なイベントは `applied: false`(プレビューのトークンなら `preview: true` も)付きで保存し、プロフィールの状態も集計も変えない。タイムスタンプと日のキーは前にしか進まない。

| イベント | 適用する条件 | プロフィールの状態 | 集計(記録済みのアームについて) |
|---|---|---|---|
| `campaign_impression` | トークンの発行時刻が `lastTokenIat` より新しい(またはリビジョンが新しい) | 最初の露出でリビジョンのフィールドを始める。`lastExposureAt`、`lastExposureSessionId`、`lastTokenIat`。表示間隔を進める(`impressions`、セッションと日の回数、`lastCadenceAt`) | `exposures`、`impressions`。リビジョンの最初の露出なら `exposedProfiles` |
| `campaign_exposure` | 同じ | 上と同じ。表示間隔を進めるのはアームがホールドアウトのときだけ | `exposures`。リビジョンの最初の露出なら `exposedProfiles` |
| `campaign_click` | そのリビジョンの状態がある | `clicks` + 1、`clicked` | `clicks`。リビジョンの最初のクリックなら `clickedProfiles` |
| `campaign_dismiss` | そのリビジョンの状態がある | 理由が `user` なら `dismissals` + 1 | 理由が `user` なら `dismissals` |
| ゴールのイベント(§7.8) | 帰属の条件が成り立つ | `convertedAt`、`converted` | `conversions` |

発行時刻の決まりにより、1 つの決定トークンが数えられる露出は多くても 1 回で、使い回すことはできない。

### 7.12 プッシュの端末とプッシュ通知

プッシュ通知は、運用者自身の iOS と Android のアプリへ、Firebase Cloud Messaging(FCM、HTTP v1)を通して届ける任意のチャネルである。`AYUMI_PUSH_FCM_PROJECT_ID` が設定されている間だけ働く(§18.1)。設定されていなければ、プッシュのすべてのエンドポイントは `404 not_found` を答え、`MetaResponse.push` は `off` で、プッシュ送信ワーカーは何もしない。Web にはプッシュはない。

**プッシュの端末。** 訪問者ごとに `ios` または `android` の登録を 1 つ持つ。アプリ自身の Firebase SDK が発行した FCM の登録トークンを使い、`POST /v1/push/devices`(§12.2)で作る。クライアントは Firebase に依存しない(§14.9)。

```ts
interface PushDeviceRequest {
  clientKey: string
  visitorId: string
  platform: 'ios' | 'android'
  token: string | null            // 32–4096 characters of [A-Za-z0-9_.:-]; null removes the visitor's registration
}
```

- トークンは暗号化して保存する: `'t1.' + base64url(nonce ‖ AES-256-GCM(K_push_field, token))`。nonce は 96 ビットのランダムな値、追加データは `"ayumi:push-token:v1\n" + visitorId` である。端末のレコードは `hex(HMAC-SHA-256(K_push_index, token))`、プラットフォーム、登録の時刻も持つ。どの API、書き出し、監査ログの項目、ログも、トークンを返すことも記録することもない。
- トークンは 1 人の訪問者のものである: トークンの索引 `PUSH_TOKEN`(§15.2)がその訪問者を示し、同じトークンを別の訪問者で登録すると、前の訪問者の端末のレコードを消す。訪問者が持つトークンは多くても 1 つで、新しいトークンが古いものに置き換わる。
- 端末のレコードとその索引の項目は、最後の登録から 60 日で期限が切れる(`PRIV-07`)。クライアントは、トークンか訪問者が変わったとき、または最後に成功してから 30 日たったときにもう一度登録する(§14.4)ので、使われている端末の期限が切れることはない。
- 訪問者が存在しなければならない: `PROFILE#v:<visitorId>` のドキュメント(プロフィールまたはリンク)のない訪問者の登録には `409 invalid_state` を答え、何も書かない。
- 同じ訪問者について、保存してあるものと同じトークンの登録を、保存したものから 24 時間以内に繰り返しても、何も書かない。
- 環境のプッシュの端末の数は `AYUMI_PUSH_MAX_DEVICES` で制限する(`SEC-81`)。それを超えて端末を作る登録には `409 limit_exceeded` を答える。数は端末数の記録(§15.2)から取る: シャードとプラットフォームごとに、プッシュ送信ワーカーがそのシャードを最後に最後まで調べたときの正確な数に、その後に作られた端末を足し、その後に消された端末を引く。その後に期限が切れた端末は次に調べるまで数に残るので、数が本当の数より少なくなることはない。
- プロフィールの消去は、そのプロフィールの訪問者のプッシュの端末を消す(§12.4)。プロフィールの書き出しは、トークンを除いてそれらを載せる。

**プッシュ通知。**

```ts
interface PushCampaign {
  id: string                                // 'psh_<ulid>'
  name: string                              // 1–120 chars
  description?: string                      // ≤ 500 chars
  status: 'draft' | 'in_review' | 'scheduled' | 'sending' | 'sent' | 'stopped' | 'failed' | 'archived'
  definition: PushDefinition                // working copy
  definitionHash: string                    // SHA-256 of the canonical JSON of { definition, segments }, as §7.1
  approved?: PushApproval                   // frozen when approved or published; never changed afterwards
  editors: string[]
  review?: { submittedBy: string; submittedAt: string; definitionHash: string }
  lastRejection?: { by: string; at: string; note: string }
  send?: { dueAt: string; startedAt?: string; finishedAt?: string; failureReason?: PushFailureReason }
  createdAt: string; updatedAt: string; createdBy: string; updatedBy: string
  version: number
}
interface PushDefinition {
  platforms: ('ios' | 'android')[]          // 1–2, distinct
  audience: 'all' | 'anonymous' | 'identified'
  segments: { include: string[]; includeMode: 'any' | 'all'; exclude: string[] }   // segment ids, ≤ 10 each
  content: PushContent
  sendAt: string | null                     // null: as soon as approved or published
  frequency: { maxMessages: number; windowHours: number }   // 1–20 and 1–168; default { maxMessages: 1, windowHours: 24 }
}
interface PushContent {
  title: string                             // 1–80 code units after trimming
  body: string                              // 1–480 code units after trimming
  link?: string                             // ≤ 512 code units after serialization
}
interface PushApproval {
  definition: PushDefinition
  segments: Record<string, RuleGroup>       // the rule of every referenced segment at that moment
  definitionHash: string
  publishedAt: string; publishedBy: string  // the submitter after an approval, else the publishing operator
  approvedBy?: string; solo?: true
}
type PushFailureReason = 'not_configured' | 'not_authorized' | 'invalid_message' | 'too_late'
```

内容の決まり(`SEC-82`)。Core の `pushContentProblems` が、保存、`submit`、`approve`、`publish` のときに確かめる(パス付きの `400 validation_failed`):

- 書式のないテキストである。タイトルと本文は前後の空白を取り除いたもので、正しい UTF-16 であり、制御文字(§3.2)も双方向の制御文字(U+202A–U+202E、U+2066–U+2069)も含まない。本文は改行(U+000A)を 4 つまで含んでよく、タイトルは含まない。
- テンプレート変数はない: タイトルか本文の `{{` は問題である。バージョン 1 のプッシュ通知はプロフィールの値を運ばない。
- 個人データはない: `PRIV-05` のメールアドレスとカード番号の検出がタイトルか本文に一致するものを見つけたら、それは問題である(`PRIV-15`)。黙って伏せることはしない。
- `link` は、あれば、絶対 URL についての §8.3 のリンクのポリシーに従う(`https:`、`mailto:`、`tel:`、`AYUMI_LINK_SCHEMES` のスキーム、`http:` は `AYUMI_ALLOW_HTTP_LINKS` のときだけ)。相対参照やそれ以外の値は問題である。保存するのは直列化した形である。
- `sendAt` は秒とミリ秒が 0 のタイムスタンプである。`submit`、`approve`、`publish` のとき、サーバーの時計から 1 分以上後で 30 日以内でなければならず、そうでなければ `400 validation_failed`(パス `definition.sendAt`)である。コンソールはレポートの時間帯でのローカルの日付と時刻を受け取る。夏時間の切り替えで飛ばされるローカルの時刻は拒否し、2 回あるローカルの時刻は早い方の時点とする。

上限: 環境ごとにアーカイブしていないプッシュ通知は 500 個まで。保存するプッシュ通知は 64 KiB まで(`409 limit_exceeded`)。プッシュ通知を完全に削除することはない。

**送る相手。** プッシュの端末が送信の相手に入るのは、(1) そのプラットフォームが `platforms` にあり、(2) その訪問者から解決したプロフィール(§5.3。読むだけで、リンクはたどり、匿名のプロフィールの代わりに `pending` のスナップショットを読み、統合は終わらせない)が `audience` の種類であり、(3) §7.2 のセグメントの条件が `approved.segments` のルールで、`ctx = { now, timezone, platform: <the device's platform>, outsideVisit: true }`(§6.2)で評価して成り立ち、(4) §7.14 の回数の上限が許すときである。訪問者にプロフィールがない端末が相手に入るのは、`audience` が `all` で、セグメントの一覧が両方とも空のときだけである。`audience` が `all` でセグメントの一覧が両方とも空のときは、プロフィールを読まない。

### 7.13 プッシュ通知のライフサイクルと承認

プッシュ通知は、お知らせの権限(§10.1)を使う。また、バージョン、二人ルール(`SEC-22`)と `self_approval` と `review_outdated`、直近の認証を伴う単独承認ルール、事後に見つけるための `credentialsRelated`、確認の順序について、§7.9 の決まりを使う。

| 状態 | 操作 | 承認 `required` | 承認 `off` | 権限 |
|---|---|---|---|---|
| `draft` | 保存 | 状態は変わらない | 状態は変わらない | `campaign:write` |
| `archived` を除くほかのすべての状態 | 保存 | `name` と `description` だけ変えてよい(それ以外の変更は `409 invalid_state`) | 同じ | `campaign:write` |
| `draft` | `submit` | `in_review` | `409 invalid_state` | `campaign:submit` |
| `in_review` | `withdraw` | `draft` | 同じ | 提出した人、または `campaign:approve` |
| `in_review` | `approve` | `scheduled` | `scheduled` | `campaign:approve` |
| `in_review` | `reject`(コメント付き) | `draft` | 同じ | `campaign:approve` |
| `draft`、`in_review` | `publish` | `409 approval_required` | `scheduled` | `campaign:publish` |
| `scheduled` | `cancel` | `draft` | `draft` | `campaign:publish` |
| `sending` | `stop` | `stopped` | `stopped` | `campaign:publish` |
| `draft`、`sent`、`stopped`、`failed` | `archive` | `archived` | `archived` | `campaign:archive` |
| すべて | `duplicate` | 新しい `draft` | 新しい `draft` | `campaign:write` |

それ以外の組み合わせはすべて `409 invalid_state` である。`archived` は終わりの状態である。プッシュ送信ワーカーは、操作した主体 `system` として、送信を始めるときに `scheduled` を `sending` に、送信を終えるときに `sending` を `sent` に、また `scheduled` か `sending` を `failed` に移す(§7.14)。送り終えた、止めた、または失敗したプッシュ通知を再び送ることはない。`duplicate` で新しいものを作る。

- **`submit`、`approve`、`publish` の前の確認:** プッシュ通知が設定されている。内容に問題がない。参照しているセグメントがすべて存在する。`sendAt` が範囲内にある。失敗は `400 validation_failed` である。
- **`approve` と `publish`** は、定義、参照しているすべてのセグメントのルール、計算し直した `definitionHash` を持つ `approved` を保存し、`send.dueAt` を `sendAt` に(`sendAt` が `null` ならサーバーの時計に)設定し、`editors`、`review`、`lastRejection` を消し、その後に予定の項目(§15.4)を書く。配信は `approved` だけを読む。
- **`cancel`** は予定の項目を消して `draft` に戻る。`approved` は次の承認が置き換えるまで残る。**`stop`** は次の区切りで送信を終える。すでに送った端末への通知はそのまま残る。
- **テスト送信。** `campaign:publish` を持つ運用者は、`draft` か `in_review` のプッシュ通知の作業中の内容を、ID を入力した 1 人の訪問者のプッシュの端末へ送れる(`POST /push-campaigns/:id/test`、§12.4)。承認は要らないが、プッシュ通知が設定されていることが必要で、§7.12 の内容の決まりも当てはまる(`400 validation_failed`)。プッシュ通知のどのプラットフォームにもプッシュの端末を持たない訪問者は `409 invalid_state` である。テスト送信は運用者ごとに 1 時間(UTC の時刻の区切り)に 10 回までで、保存したカウンターで数える。カウンターは増やす前に確かめるので、拒否したリクエストは何も書かない(`429 rate_limited`)。リクエストは `push.test` として監査ログに記録し(対象はプッシュ通知。訪問者 ID は記録しない)、順番待ちに入れる。プッシュ送信ワーカーは次の起動で、どの送信よりも先に、1 回だけ試して送り、結果 — `sent`、`not_sent`、`unknown` — を記録する。コンソールはその結果を、テストであるとわかる印を付けて示す。テストのメッセージはタイトル、本文、リンクを運ぶが、開封トークンは運ばないので、レポートには決して入らない。受け取りの記録も書かず、回数の上限にも 1 日の上限にも数えない。ワーカーが 1 時間以内に取り出さなかったテストは `not_sent` になる。`not_sent` か `unknown` で終わったテストは、`push_test_not_sent` としてログに残す。`reason` には `too_late`、`no_device`、`platform_mismatch`、`token_unreadable`、または試した結果(`unregistered`、`sender_mismatch`、`invalid_argument`、`third_party_auth`、`not_authorized`、`retry`、`unknown`)を入れる。`not_authorized` のときは `detail` も入れる。`detail` は、断ったのがどこか(通行証なら `google`、送信なら `fcm`)、HTTP の状態番号(答えが無ければ `none`)、短いコードである。短いコードは、`fcm` では答えのエラーコード、無ければ `none` とする。`google` では答えのエラーコード、無ければエラーの種類の名前、それも無ければ断った理由(`refused`、`unavailable`、`key_file`)とする。ログには訪問者 ID、端末のトークン、通行証、答えの本文を決して入れない。`not_authorized` で止まった配信の実行は、プッシュ通知の ID と同じ `detail` を付けて `push_send_not_authorized` をログに残す。

### 7.14 プッシュ通知の送信

**プッシュ送信ワーカー** は API パッケージの入口の 1 つで、クラウドのスケジューラー(§19)が `AYUMI_PUSH_TICK_MINUTES` 分ごとに起動し、公開のアドレスを持たない(`SEC-85`)。

**1 回の起動。** ワーカーは予定の区画 `PUSH_DUE` を現在の時刻まで問い合わせる(1 回の問い合わせ。動作の記録の項目も返り、それが 1 時間より古ければ書き直す)。期限の来たものが無ければ、起動はそこで終わる。あれば、ワーカーのリース `PUSH_WORKER/W` を条件付きの `put` で取り(`leaseUntil` = 現在 + 持ち時間 + 60 秒。ほかの起動が期限切れでないワーカーのリースを持っていれば、この起動は終わる)、順番待ちのテスト送信(§7.13)を送り、期限の来た送信を古いものから 1 つずつ、作業の持ち時間 `min(AYUMI_PUSH_TICK_MINUTES × 60 − 10, 280)` 秒を使い切るまで行う。終わらなかった送信は次の起動で続ける。最後にワーカーのリースを条件付きの `put` で放す。これにより、基盤がワーカーをいくつ起動しても、送信する起動は同時に 1 つまでとなる。

**1 つの送信の実行**(`SEC-84`)。実行のドキュメント `PUSH_RUN/<id>` は、リース(1 つのワーカーだけが送信を受け持つための期限付きの権利)、カーソル(シャード 0–15 と、その中で済んだ最後の訪問者のキー)、処理中の区切り、持ち越しの一覧、1 日の上限による一時停止、この送信のメッセージが 1 つでも受け付けられたかどうかを持つ。

1. プッシュ通知を読む。`scheduled` でも `sending` でもなければ、その予定の項目を消して実行を終える。プッシュ通知の設定がもうなければ、`not_configured` で `failed` にする。`scheduled` で `send.dueAt` が 24 時間より前なら、`too_late` で `failed` にする。
2. ワーカーは実行の条件付きの `put` でリースを取る(`leaseUntil` = 現在 + 持ち時間 + 60 秒)。ほかの実行の期限切れでないリースがあれば、この実行は終わる。
3. 最初の開始のときは、監査ログの項目 `push.send.start` を追記し、プッシュ通知を `send.startedAt` 付きの `sending` にし、最近の送信の項目 `PUSH_SENT` を書く。
4. 中断した実行が残した処理中の区切りは **二度と送らない**: その端末の数を `unknown` に足し、カーソルをその最後のキーの後ろに進め、処理中の区切りを消す。
5. 持ち時間を使い切るか、プッシュ通知が `sending` でなくなるか(区切りごとに読み直す)、16 個の端末のシャードをすべて終えるまで、区切りを続ける。区切りは、持ち越しの一覧があればそれ、なければ現在のシャードの、カーソルより後ろのキーの順で多くても 500 台のプッシュの端末である。区切りの最初のリクエストの前に、その区切りを処理中として実行を書く(区切りの確定の時点)。続いて区切りの端末へのリクエストを、同時に多くても `AYUMI_PUSH_CONCURRENCY` 本まで行う。持ち時間が尽きたときにリクエストを始めていなかった端末は持ち越しの一覧に入る。その後、区切りの受け取りの記録と送信のカウンターを書き、カーソルを区切りの後ろに進めて処理中の区切りを消した実行を書く。
6. すべてのシャードを終えて持ち越しの一覧が空になったら、監査ログの項目 `push.send.finish`(詳細: 合計)を追記し、プッシュ通知を `send.finishedAt` 付きの `sent` にし、予定の項目を消す。止めたプッシュ通知は、状態を変えずに同じように実行を終える。

1 台の端末が 1 つの送信で入る区切りは多くても 1 つで、1 つの区切りを送るのは多くても 1 回なので、何が中断しても繰り返されても、**1 台の端末が 1 つの送信で受け取るメッセージは多くても 1 つ** である。送信中に、カーソルがすでに通り過ぎた位置に登録された端末には、その送信は届かない。

**回数の上限。** 区切りが送ったそれぞれの端末について、その区切りの受け取りの記録は `HMAC-SHA-256(K_push_receipt, visitorId)` の最初の 8 バイトを持つ。これらは並べ替えて base64url で符号化する。シャードの前に、ワーカーは、`PUSH_SENT` の項目が `frequency.windowHours` より新しいほかのすべての送信について、そのシャードの受け取りの記録を読み込む。そして、時刻がその期間に入る受け取りの記録のうち少なくとも `frequency.maxMessages` 個にハッシュが現れる端末を外す(`capped`)。ハッシュの衝突は、端末を外す方向にしか働かない。

**1 日の上限。** 区切りの前に、ワーカーはその暦日のカウンター `PUSH_BUDGET/<yyyymmdd>` を読む。区切りによって `AYUMI_PUSH_DAILY_LIMIT` を超えるなら、実行は次のローカルの午前 0 時まで止まる。そうでなければ区切りの大きさだけカウンターを増やす。`0` はすべての送信を止める。

**メッセージ。** 端末ごとに 1 回の `POST <AYUMI_PUSH_FCM_ORIGIN>/v1/projects/<AYUMI_PUSH_FCM_PROJECT_ID>/messages:send` を、`Authorization: Bearer <access token>`(`SEC-83`)と次の本文で送る。

```json
{ "message": {
    "token": "<device token>",
    "notification": { "title": "<title>", "body": "<body>" },
    "data": { "ayumi": "<open token>", "ayumi_link": "<link; omitted without a link>" },
    "android": { "ttl": "259200s", "collapse_key": "<push campaign id>" },
    "apns": { "headers": { "apns-expiration": "<epoch seconds of now + 259200>", "apns-collapse-id": "<push campaign id>" } } } }
```

ほかには何も送らない: 分析用のラベルも、画像も、プロフィールの値もない。開封トークンは §7.15 で定める。

**結果**(エラーコードは `google.firebase.fcm.v1.FcmError` の詳細の `errorCode`、なければ `error.status`):

| 答え | 処理 | カウンター |
|---|---|---|
| `200` | 端末のハッシュを受け取りの記録に入れる。この送信の本文は受け付けられることがわかったものとする | `sent` |
| `404 UNREGISTERED`、`403 SENDER_ID_MISMATCH` | 端末のレコードとその索引の項目を消す(読んだバージョンを条件とする) | `removed` |
| `400 INVALID_ARGUMENT` | 本文が受け付けられることがわかっていれば: 上と同じ。わかっていなければ: 実行を止め、プッシュ通知を `invalid_message` で `failed` にする | `removed` |
| `401 THIRD_PARTY_AUTH_ERROR` | 端末は残す | `failed` |
| それ以外の `401` か `403 PERMISSION_DENIED` | アクセストークンをもう一度取得してリクエストを繰り返す。2 回目も断られたら実行を止め、プッシュ通知を `not_authorized` で `failed` にする | — |
| `429`、`500`、`503` | 3 回まで試す。待ち時間は、`Retry-After` が 1 から 600 の整数ならその値(× u′、u′ は [1.0, 1.2] の一様乱数)、そうでなければ `min(60, 2^(n−1)) × u` 秒(u は [0.8, 1.2] の一様乱数)。`429` の後は、待ち時間が過ぎるまでワーカーのどのリクエストも始めない。持ち時間に収まらない待ち時間の端末は、持ち越しの一覧に入れる | 3 回目の後は `failed` |
| タイムアウト(10 秒)、接続が切れた、リダイレクト、それ以外の答え | 繰り返さない。メッセージが受け付けられたかもしれないからである | `unknown` |

リクエストはリダイレクトに従わず、cookie を送らず、答えは多くても 64 KiB まで読む。ログには区切りごとの数と結果の種類を記録し、トークン、訪問者 ID、アクセストークン、メッセージ名は決して記録しない(`SEC-47`)。

**バージョン 1 の上限。** プッシュの端末は多くても `AYUMI_PUSH_MAX_DEVICES` 台(既定 200,000、多くても 1,000,000)、調べる端末は 1 日に `AYUMI_PUSH_DAILY_LIMIT` 台まで。既定値では 50 秒の起動 1 回でおよそ 10,000 件のメッセージを送るので、1 分ごとの起動なら 100,000 台におよそ 10 分かかる。

### 7.15 プッシュ通知の開封とレポート

**開封トークン。** `base64url(payload) + "." + base64url(HMAC-SHA-256(K_token, base64url(payload)))` で、`payload` は次の正規化 JSON である。

```ts
{ t: 'p'          // type
  c: string       // push campaign id
  s: string       // first 16 hex characters of SHA-256(visitorId)
  i: number       // issue time, epoch milliseconds
  x: number }     // expiry, epoch seconds (issue time + 30 days)
```

サーバーが `push_open` のイベントを受け付けるのは、トークンが現在または 1 つ前のトークン鍵で検証でき、`t = "p"` で、期限切れでなく、`s` が外枠の訪問者に一致し、`c` が保存済みのプッシュ通知を指す場合だけである。それ以外は理由 `invalid_token` でイベントを拒否する。ペイロードに他のフィールドがあるトークンも同じく拒否する。

**反映。** 受け付けた `push_open` を **反映する** のは、解決したプロフィールにそのプッシュ通知の `pushOpens` の項目がないときである: 項目をイベントの `occurredAt` に設定し、開封のカウンターを増やす。そうでなければ `push.applied: false` で保存し、ほかは何も変えない。`push_open` は、ほかのイベントの種類と同じようにルールで指定できる。

**カウンター。** `PSTAT#<id>` / `T` は送信のカウンターを持ち、ワーカーが区切りごとに 1 回の `increment` で書く。フィールド名は `<platform>:<counter>` で、カウンターは `examined`、`matched`、`capped`、`sent`、`failed`、`removed`、`unknown` である。`PSTAT#<id>` / `O#<yyyymmdd>#<shard>` は、日、プラットフォーム、カウンターのシャード(§11.1)ごとの反映した開封を持つ。

```ts
interface PushCounters { examined: number; matched: number; capped: number; sent: number; failed: number; removed: number; unknown: number; opened: number }
interface PushReport {
  pushCampaignId: string; name: string; status: PushCampaign['status']; send?: PushCampaign['send']
  platforms: Partial<Record<'ios' | 'android', PushCounters>>
  totals: PushCounters
  openRate: Rate | null                     // opened / sent with the 95 % Wilson interval of §11.2; null when sent is 0
  dailyOpens: { day: string; opened: number }[]   // from the send's first day, at most 31 days
}
```

`opened` は開いたプロフィールを数える。ほかの集計と同じく概数であり(§4.4)、コンソールはそう示す。

---

## 8. メッセージの内容の安全性

メッセージの内容は運用者が書くが、システムはそれを信頼できない入力として扱う。他の人のページやアプリの中で描画されるからである(`SEC-10`–`SEC-19`)。

### 8.1 処理の流れ

1. **保存のとき**、API は `html` と `css` をサニタイズし、サニタイズした形だけを、サニタイザーのポリシーのバージョンと環境の内容ポリシーのハッシュ(`sanitizer`。実際に効いているポリシーの正規化 JSON の SHA-256: 有効な項目だけを、並べ替え、重複を除き、スキームは小文字にしたもの)と一緒に保存する。応答とコンソールは、取り除いたものをすべて報告する。サーバーの結果が正である。
2. 決定のキャッシュに **読み込むとき**、`sanitizer` が動いているポリシーと異なる内容は、メモリ上でもう一度サニタイズする。決定の処理は書き込みを行わない。お知らせは次に保存されるまで警告 `content_resanitized` を持つ。
3. **決定のとき**、API は解析済みの木の上でテンプレート変数を描画し(§8.5)、インラインのスタイルをスタイルシートに移し、結果をそのプラットフォームのサーフェスの形で包む(§8.6)。
4. **端末上では**、作者が用意したスクリプトを決して実行しない隔離されたサーフェスで内容を描画する。Web では 2 段目のフィルターもかける(§8.6)。

サニタイザーは、WHATWG に準拠した HTML パーサーで解析し、できた木を下の許可リストでふるいにかけ、文字列に戻さなければならない(**MUST**)。マークアップに対する文字列の置き換えや正規表現に頼ってはならない(**MUST NOT**)。サニタイザーは何度かけても結果が変わらない: `sanitize(sanitize(x)) = sanitize(x)`。これを Core と実際のブラウザでテストする。

```ts
interface ContentPolicy {
  assetOrigins: string[]    // exact origins allowed for images: https origins, always including the environment's public origin; under the local relaxations (§18.2) the public origin is an http loopback origin and is included too
  linkSchemes: string[]     // additional custom link schemes
  allowHttpLinks: boolean
}
```

### 8.2 HTML の許可リスト

解析: 文脈要素を `div` とする断片の解析で、スクリプトは無効。上限: 入れ子の深さ ≤ 32、ノード ≤ 2,000、`style` 属性 ≤ 400、リンク ≤ 400(超えた分は捨てて報告する: ノード、その属性、または `href`)。木のたどり方は再帰ではなく繰り返しで行う。

**要素:** `a abbr article aside b blockquote br button caption cite code col colgroup dd del details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q s section small span strong sub summary sup table tbody td tfoot th thead time tr u ul`。

それ以外はすべて取り除く。HTML の名前空間の外の要素と、`script style iframe object embed form input textarea select option svg math link meta base template slot video audio source track canvas noscript title frame frameset applet dialog portal` は、**中身ごと** 取り除く。それ以外の未知の要素は、要素だけを取り除いて子は残す。

**全要素共通の属性:** `class`、`id`(空白を含まない 1 つのトークン)、`title`、`lang`、`dir`、`hidden`、`role`(小文字の 1 語)、`tabindex`(`0` か `-1` だけ)、`aria-*`、`style`(§8.4 のとおりふるいにかける)、名前が `^data-[a-z0-9-]{1,40}$` に一致する `data-*`。

- 接頭辞 `data-ayumi-` は予約済みである。残すのは `data-ayumi-action`(値は `close` か `click`)と `data-ayumi-label`(≤ 64 コード単位)だけである。
- `ayumi-` で始まる(ASCII で大文字小文字を区別しない)`id` と `class` のトークンは取り除く。

**要素ごとの属性:**

| 要素 | 属性 |
|---|---|
| `a` | `href`(リンクのポリシー)、`target`(`_blank`、`_self`)、`rel`(`target="_blank"` のときは `noopener noreferrer` に固定する。それ以外はトークン `nofollow`、`noopener`、`noreferrer`、`external` だけを残す) |
| `img` | `src`(画像のポリシー)、`alt`、`width`、`height`、`loading`、`decoding` |
| `button` | `type`(`button` に固定する)、`disabled` |
| `td`、`th` | `colspan`、`rowspan`、`scope` |
| `ol` | `start`、`reversed`、`type` |
| `li` | `value` |
| `col`、`colgroup` | `span` |
| `time` | `datetime` |
| `details` | `open` |

一覧にない属性、名前が `on` で始まる属性、名前空間付きの属性はすべて取り除く。コメント、処理命令、doctype のノードは取り除く。テキストと属性の値では、タブ・改行・復帰以外の C0 制御文字を取り除き(報告する)、対になっていないサロゲートは U+FFFD にする。

### 8.3 URL のポリシー

URL は、HTML パーサーが作った値(文字参照をデコードしたもの)で確かめる。バックスラッシュ、制御文字(§3.2)、タブ、改行を含む値は拒否する。文字列にしたときに 2,048 コード単位より長いリンクや、空白か制御文字を含むリンクも拒否する。そのようなリンクはどのアプリのホストもたどらないからである(§8.6)。受け付けた値は、固定のベース `https://ayumi.invalid/` に対して WHATWG の URL パーサーで解析する。資格情報を含む URL は拒否する。

- **リンクのポリシー(`a[href]`)。** 許可するもの: 絶対 URL の `https:`。`mailto:` と `tel:`。`AYUMI_LINK_SCHEMES` に挙げた独自のスキーム。`AYUMI_ALLOW_HTTP_LINKS=true` のときだけ `http:`。`/`(`//` ではない)、`?`、`#` で始まり、ベースのオリジンに解決される相対参照。それ以外はすべて — `javascript:`、`data:`、`vbscript:`、`blob:`、`file:`、プロトコル相対の `//host` を含めて — 属性を取り除く。絶対 URL はパーサーが文字列にした形で保存する。相対参照は、Web だけを対象にするお知らせでだけ有効である(§7.9)。
- **画像のポリシー(`img[src]`、CSS の `url()`)。** 許可するもの: デコード後 32 KiB 以下の有効な base64 の本体を持つ `data:image/(png|jpeg|gif|webp|avif|svg+xml);base64,…`。オリジンが内容ポリシーの `assetOrigins` の項目と等しい `https:` の URL。オリジンがその項目と等しい `http:` の URL — `http:` のオリジンが有効な項目になるのは、ホストが `localhost`、`127.0.0.1`、`[::1]` のどれかの場合だけで、API がそのような項目を持って起動するのは、ローカルでの緩和(§18.2)の下だけである。それ以外はすべて要素(または宣言)を取り除く。

画像を運用者自身のオリジンに限ることで、メッセージの描画によって訪問者の IP アドレスが第三者に知られることを防いでいる(P1)。アップロードした画像(§8.8)は環境の公開のオリジンから配信し、公開のオリジンは常に項目に入っているので、`AYUMI_ASSET_ORIGINS` に何も足す必要はない。

### 8.4 CSS

`css` のフィールドはメッセージのスタイルシートで、`style` 属性は宣言の並びである。どちらも CSS Syntax Level 3 に従って解析し、解析した構造から組み立て直す。出力するのは下に挙げる生成規則だけである。上限: ルール ≤ 2,000、入れ子 ≤ 8。名前は ASCII で大文字小文字を区別しない。

- **スタイルのルール** で、セレクターの並びが次の文法に従うもの: 複合セレクターは、許可された要素か `*` の型セレクター、`.class`、`#id`、属性セレクター(`[name]`、および `=`、`~=`、`|=`、`^=`、`$=`、`*=` を使う `[name op value]`)、疑似クラス `hover focus focus-visible focus-within active visited link any-link first-child last-child only-child first-of-type last-of-type only-of-type nth-child() nth-last-child() nth-of-type() nth-last-of-type() not() is() where() empty disabled enabled checked target`、疑似要素 `::before ::after ::marker ::first-line ::first-letter ::selection` からなる。それらを子孫、`>`、`+`、`~` の結合子でつなぐ。セレクターのどれかがこの文法の外にある場合、`:host`、`:host-context`、`:root`、`:has` を含む場合、型セレクター `html` や `body` を使う場合、`ayumi-` を含む名前がある場合は、ルール全体を取り除く(属性セレクターの値は名前ではない: 作者のスタイルシートは自分のシャドウルートの中にあってフレームには届かず、作者のマークアップは `ayumi-` の id や class を持てない)。スタイルのルールの中に入れ子にしたルールは捨てる。
- **@ ルール:** `@media`(メディアタイプ `all`、`screen`、`print`。特性 `width`、`height`、`min-width`、`max-width`、`min-height`、`max-height`、`orientation`、`prefers-color-scheme`、`prefers-reduced-motion`、`hover`、`pointer` を `(name: value)` の形で使い、`and`、`not`、`only`、カンマで組み合わせる。範囲の構文は使えない)、`@supports`(宣言は他の宣言と同じように確かめ、`and`、`or`、`not` で組み合わせる)、`@keyframes`(名前は `^[A-Za-z_][A-Za-z0-9_-]{0,63}$` に一致し予約済みの接頭辞を持たないもの。セレクターは `from`、`to`、またはパーセント)。それ以外の @ ルールはすべてブロックごと取り除く。
- **プロパティ** は、カスタムプロパティ(`--*`。`--ayumi-*` は除く)であるか、Core が管理する見た目のための許可リスト(ボックスモデル、flexbox と grid を含むレイアウト、配置、文字組み、色、背景、枠線、影、変形、トランジション、アニメーション、不透明度、はみ出し、カーソル、可視性、リストと表の見た目、`content`、`z-index`、`pointer-events`、`user-select`、`aspect-ratio`、`object-fit`、`gap`、論理プロパティ)に含まれる場合に残す。`!important` は残す。
- **値** は、カスタムプロパティのものも含めて、バックスラッシュ、`<`、`>`、`{`、`}`、文字列の外の `;`、`@`、コメントの開始、または許可リストにない関数を含む場合に(宣言全体を)取り除く。許可リスト: `rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix var calc min max clamp linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient translate translateX translateY translateZ translate3d scale scaleX scaleY scaleZ scale3d rotate rotateX rotateY rotateZ rotate3d skew skewX skewY matrix matrix3d perspective blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia cubic-bezier steps minmax repeat fit-content env attr counter counters url`。
- **`url()`** は、画像のポリシーを満たす、引用符付きまたは引用符なしの引数を 1 つだけ持つ場合に限り受け付ける。`content` が受け付けるのは、文字列、`none`、`normal`、`open-quote`、`close-quote`、`attr()`、`counter()`、`counters()` だけである。
- 文字列にしたスタイルシートは、`<` やバックスラッシュを含んではならない(**MUST NOT**)(`SEC-14`)。
- 古い形の `:before`、`:after`、`:first-line`、`:first-letter` は疑似要素として書き出す。制御文字を含む文字列は宣言ごと取り除く。寸法は Core が管理する許可リストの単位を使う。`attr()` は `attr(name)` または `attr(name, "fallback")` の形でだけ受け付ける。

### 8.5 テンプレート変数

- 構文: `{{ profile.<key> }}` または `{{ profile.<key> | default: "text" }}`。既定値は、`"` も改行も含まない 200 文字以下のダブルクォートで囲んだ文字列である。変数は解析済みの値から読むので、`"` で区切った属性の中では、既定値の引用符を `&quot;` と書く。キー `__proto__`、`prototype`、`constructor` はテンプレートの問題である。
- 変数として認識するのは、テキストノードの中と、`title`、`alt`、`aria-label` の値の中だけである。それ以外の場所(`href`、`style`、`css` のフィールドを含む他のすべての属性)にある変数と、形の崩れた `{{ … }}` は **テンプレートの問題** である。保存のときの検証エラーで、サニタイズの前の提出された内容から見つける(サニタイズは、そのままでは隠れてしまう変数をエンコードすることがある)。
- 描画は解析済みの木の上で行い、文字列にしたマークアップの上では決して行わない: テキストノードに差し込んだ値はテキストになり、属性に差し込んだ値は属性のテキストになる。
- 数値と真偽値は正規化 JSON の形で描画する。仮名化した属性はないものとして扱う。差し込む値からは制御文字と双方向の上書き文字(U+202A–U+202E、U+2066–U+2069)を取り除き、256 コード単位で切る。1 回の描画で差し込む値の合計は多くても 12,288 UTF-8 バイトである。それを超える場合、またはアプリの文書が 160 KiB を超えそうな場合、描画は失敗し、その決定ではそのお知らせを飛ばす(§9.2)。
- お知らせの有効なバリアントのどれかが、既定値のない変数を必要とし、プロフィールにそれがない場合、アームを選ぶ前に、そのプロフィールについてはそのお知らせを飛ばす(理由 `missing_variable`)。そのため、ホールドアウトとバリアントは同じように扱われる。

### 8.6 サーフェス

サーフェスのマークアップとそのレイアウトの決まりを持つのは Core だけである。Web クライアント、アプリの文書、コンソールのプレビューは、どれも Core の出力を描画し、独自のレイアウトの決まりを持たない。

**フレーム。** 外側の層は Ayumi のものである。

```html
<div id="ayumi-root" data-position="center" data-modal="true">
  <div id="ayumi-backdrop"></div>                                  <!-- web, modal only -->
  <div id="ayumi-box" role="dialog" aria-modal="true" aria-label="…" tabindex="-1">
    <button id="ayumi-close" type="button" aria-label="Close">×</button>   <!-- when layout.closeButton -->
    <div id="ayumi-content"></div>                                 <!-- host of the author layer -->
  </div>
</div>
```

- `#ayumi-box` は `layout.position` から配置し、`contain: layout paint` と `overflow: auto` を持つ。そのため作者のスタイルは — 固定配置も含めて — 箱の外に出られない。

  | 表示位置 | 幅 | 最大の高さ |
  |---|---|---|
  | `center` | `min(560px, 100% − 32px)` | `100% − 32px` |
  | `top`、`bottom` | `100%` | `50%` |
  | 四隅 | `min(380px, 100% − 32px)` | `100% − 32px` |

- `#ayumi-content` は `position: relative; z-index: 0; isolation: isolate` を持つ。`#ayumi-close` は `#ayumi-box` の中に `z-index: 1` で絶対配置し、押せる範囲は少なくとも 44 × 44 CSS ピクセルとする。そのため作者の内容が閉じるボタンを覆うことも、そのクリックを奪うこともできない。
- モーダルの箱は `role="dialog"` と `aria-modal="true"` を持つ。それ以外の箱は `role="region"` を持つ。`aria-label` は、`content.label` があればその値である。
- **作者の層。** サニタイズしたマークアップとスタイルシートは、`#ayumi-content` に付けた open のシャドウルートの中に置く。そのため作者のセレクターはフレームに届かない。配信の前に、すべての `style` 属性を属性 `data-ayumi-s="<n>"` に置き換え、スタイルシートにルール `[data-ayumi-s="<n>"]:not(#ayumi-x):not(#ayumi-x) { … }` を加える。これで、差し込むマークアップに style 属性を持たせずに、インラインのスタイルの優先順位を保つ。

**操作の取り決め(全プラットフォーム)。** 作者の層の要素が操作されたとき、その要素自身または祖先のうち、リンクであるか `data-ayumi-action` を持つ最も近いものが結果を決める。

| 最も近い一致 | 結果 |
|---|---|
| `data-ayumi-action="close"` | メッセージを閉じ、理由 `user` の `campaign_dismiss` を送る。クリックのイベントは送らず、移動もしない。 |
| `data-ayumi-action="click"` | `data-ayumi-label` があれば `label` = その値として `campaign_click` を送る。その要素がリンクでもある場合を除き、メッセージは開いたままにする。 |
| リンク | `label` 付きで `campaign_click` を送り、メッセージを閉じ、それからリンクをたどる。 |
| なし | 何もしない。 |

1 回の操作で送る操作のイベントはちょうど 1 つである。フレームの閉じるボタン、Escape(Web)、システムの戻る操作(Android クライアント)、そして — `dismissOnBackdrop` が真のとき — 背景のタップは、モーダルのメッセージを理由 `user` で閉じる。

**Web。** Web の内容は `{ frame, frameCss, html, css }` である。クライアントは `document.body` にホスト要素を 1 つ加え、open のシャドウルートを付け、`frameCss` を構築可能なスタイルシートとして取り込み、`frame` を差し込む。次に作者のシャドウルートを付け、`css` を取り込み、`html` を差し込む。要件:

- スタイルはすべて `adoptedStyleSheets` を通す。クライアントは `style` 属性を設定せず、`<style>` 要素も作らない。そのため `'unsafe-inline'` のないホストページのポリシーの下でも動く(`SEC-17`)。
- ページが Trusted Types を強制している場合、マークアップは `ayumi` という名前の Trusted Types のポリシーを通して差し込む。
- **2 段目のフィルター。** `html` は動作しない `<template>` に解析する。付ける前に、クライアントは `script`、`style`、`iframe`、`object`、`embed`、`link`、`meta`、`base`、`form`、`template`、`svg`、`math` の要素すべて、名前が `on` で始まる属性すべて、`style` 属性すべて、そして値が — 空白と制御文字を取り除いて小文字にした後に — `javascript:`、`vbscript:`、`ws:`、`wss:`、`ftp:` で始まる、または `img[src]` 以外で `data:` で始まる `href` / `src` すべてを取り除く。
- 前提: Shadow DOM v1 と構築可能なスタイルシート(Chrome / Edge 73、Firefox 101、Safari 16.4)。これらのないブラウザ、または Trusted Types のポリシーを作れない場合でも計測は動き、バリアントは `renderError: "unsupported"` 付きの `campaign_exposure` を出す。描画中のそれ以外の失敗は、差し込んだものを取り除き、`renderError: "load_failed"` を出す。
- フォーカス: モーダルのメッセージはフォーカスを箱の中に移し、Tab を箱の中に閉じ込め、閉じたときにフォーカスを元に戻す。モーダルでないメッセージがフォーカスを動かすことはない。
- リンクについて、クライアントはブラウザの既定の動作を取り消さない: クリックを送り、`keepalive` で送り出し、メッセージを取り除き、移動はそのまま進めさせる。

**アプリ。** アプリの内容は `{ document, links }` である。`document` は Core が作る(`renderAppContent`)、それだけで完結した HTML 文書で、多くても 160 KiB である。

- `<meta charset>`。ビューポートの `<meta>`(`width=device-width, initial-scale=1, viewport-fit=cover`)。Content-Security-Policy の `<meta>`: `default-src 'none'; img-src data: <asset origins>; style-src 'unsafe-inline'; script-src 'sha256-<hash of the bridge script>'; base-uri 'none'; form-action 'none'`。
- 透明なページ、フレーム(背景の要素なし)とその CSS、作者のスタイルシートとマークアップを入れた `<template id="ayumi-template">`。
- **ブリッジのスクリプト。** Ayumi が持つ固定の内容で、文書の中の唯一のスクリプトである。`<head>` に置き、作者のマークアップがまだ存在しないうちにホストとの通信路を確保し、作者のシャドウルートを付け、テンプレートをその中に移し、操作の取り決めを実装する。ES5 で書かれ、`ResizeObserver` も、Shadow DOM v1 より新しい API も必要としない。文書の準備ができた時点でウィンドウにまだ幅がない(`innerWidth` も根要素の `clientWidth` も 0。アプリのウェブビューは、ホストが枠を与える前にこう返すことがある。幅が付いた直後も `innerWidth` だけしばらく 0 のことがある)ときは、空の枠の `ready` を先に送り(見せてから初めてウェブビューに大きさを与えるホストでも表示が始まるように)、幅が付いた最初の `resize` でシャドウルートを付けて、もう一度知らせる。こうして、作者のレイアウトが幅 0 で計算されることはない。
- 作者のマークアップの中のリンクは、すべて `href="#"` と `data-ayumi-link="<index>"` に置き換える。検証済みの絶対 URL は `links` で返す。ブリッジは既定の動作をすべて取り消す。

**ブリッジの通信の決まり。** ブリッジは、多くても 4,096 文字の JSON 文字列をホストに送る。

```ts
type BridgeMessage =
  | { type: 'ready'; x: number; y: number; width: number; height: number }   // rectangle of #ayumi-box in CSS pixels
  | { type: 'click'; label: string | null; link: number | null }            // link: index into AppContent.links
  | { type: 'dismiss' }
```

`ready` は最初のレイアウトの後に送り、その後も矩形が変わるたびに(ウィンドウの大きさの変更、画像の読み込み)送る。通信路: iOS では `window.webkit.messageHandlers.ayumiBridge.postMessage(json)`。Android と Flutter では `window.AyumiBridge.postMessage(json)`。ホストはすべてのメッセージを検証しなければならない(**MUST**) — 数値は 0 から 100,000 の有限の値、`label` は ≤ 64 コード単位、`link` は存在する整数の番号 — 未知のフィールドは無視し、それ以外はすべて無視する。

**ホストの取り決め(iOS、Android、Flutter)。**

- Web ビューには、ウィンドウ / アクティビティの内容 / ルートのオーバーレイのセーフエリアの矩形に等しい固定のフレームを与え、メッセージがある間それを保つ。そのため、ホストが文書から求めた大きさにレイアウトが左右されることはない。Web ビューは透明で、最初の有効な `ready` まで隠しておく。
- 単位: iOS は 1 CSS px = 1 pt。Android は表示密度を掛ける。Flutter は 1 論理ピクセル。報告された矩形はフレームの中に収める。
- 当たり判定: 矩形の中のタッチは Web ビューに渡す。矩形の外のタッチは、モーダルでないメッセージならアプリへそのまま通す。モーダルのメッセージなら、ホストがウィンドウ全体に描く暗い層に当たり、`dismissOnBackdrop` が真のときだけ、メッセージを理由 `user` で閉じる。
- モーダルのメッセージでは、アクセシビリティのフォーカスを Web ビューに移す。画面上のキーボードは考慮しない。
- 5 秒以内に有効な `ready` が届かなければ、ホストはサーフェスを取り除き、`renderError: "timeout"` 付きの `campaign_exposure` を送る。読み込みに失敗した場合や Web の内容のプロセスが終了した場合は `load_failed`、Web ビューを作れない場合は `unsupported` 付きで送る。最初の有効な `ready` より前に `user` 以外の理由で閉じたメッセージは、`timeout` 付きの `campaign_exposure` を送り、`campaign_dismiss` は送らない。最初の有効な `ready` の後の失敗は、別のイベントを送らずにサーフェスを取り除く。
- リンク付きのブリッジの `click` を受けると、ホストは `campaign_click` を送り、メッセージを閉じ、`links[index]` をたどってよいかを決める。2,048 コード単位より長い URL や、バックスラッシュ・空白・制御文字を含む URL は決してたどらない。それ以外はスキーム — 最初の `:` より前の文字列で、`[A-Za-z][A-Za-z0-9+.-]*` の形でなければならず、小文字にしたもの — で決める: `https`、およびクライアントのオプション `allowHttpLinks` が設定されているときの `http`(どちらも URL が `//` と `@` を含まないホスト部分で続く場合)。`mailto` と `tel`。クライアントのオプション `linkSchemes` に挙げたスキーム(ただし `AYUMI_LINK_SCHEMES` が除外するスキームを除く(§18.1))。それ以外はたどらない。たどってよい URL はアプリケーションの `onLink` ハンドラーに渡す。ハンドラーがない場合や false を返した場合、iOS と Android はシステムを通して開き、Flutter クライアント(別の依存なしには開く手段がない)はデバッグモードでログに書くだけにする。それでも Web ビューに届いた移動のリクエストは取り消し、どこにも回さない。

### 8.7 アプリの Web ビューの設定(`SEC-18`)

どのプラットフォームでも成り立つ不変条件: 文書はベース URL を null にして読み込む(不透明なオリジン)。§8.6 の Content-Security-Policy が効くので、実行できるスクリプトはブリッジだけである。最初の読み込みの後の移動はすべて取り消す。新しいウィンドウを開く要求には決して応じない。ホストが公開する入口は `postMessage(string)` ちょうど 1 つである。

| プラットフォーム | 設定 |
|---|---|
| iOS(`WKWebView`) | `WKWebsiteDataStore.nonPersistent()`。Web ビューを作るハンドラーは置かない。`decidePolicyFor` は最初の読み込み以外をすべて取り消す。`allowsLinkPreview = false`。`isOpaque = false`。`ayumiBridge` という名前の `WKScriptMessageHandler` を 1 つ。 |
| Android(`WebView`) | `javaScriptEnabled = true`。`allowFileAccess`、`allowContentAccess`、`allowFileAccessFromFileURLs`、`allowUniversalAccessFromFileURLs`、`domStorageEnabled`、`databaseEnabled` はすべて false。`setSupportMultipleWindows(false)`。`mixedContentMode = MIXED_CONTENT_NEVER_ALLOW`。`cacheMode = LOAD_NO_CACHE`。API 26 以降では `settings.safeBrowsingEnabled = false`(どの URL も第三者に知られないようにするため)。そのビューではサードパーティの cookie を拒否する。`shouldOverrideUrlLoading` は true を返す。`shouldInterceptRequest` は、メインフレームの `about:` / `data:` の読み込みと、`https:` か `data:` の URL へのサブリソースの `GET` リクエスト以外のすべてのリクエストに、空の `403` で答える。`onRenderProcessGone` は true を返し、`load_failed` を報告する。`AyumiBridge` という名前の、メソッドを 1 つだけ持つ `@JavascriptInterface` のオブジェクトを 1 つ。 |
| Flutter(`webview_flutter`) | `JavaScriptMode.unrestricted`。`NavigationDelegate` の `onNavigationRequest` は、多くても 1 つのリクエストだけを許す — iOS と macOS では `loadHtmlString(document)` の後の、`about:blank` へのメインフレームの最初のリクエスト(WebKit は最初の読み込みをこの形で報告する)。最初の読み込みを報告しない他のプラットフォームでは、どれも許さない — それ以外はすべて止める。この許可は `onPageStarted` と `onPageFinished` でも終わる。メインフレームについての `onWebResourceError` は `renderError: load_failed` でサーフェスを取り除く。背景は透明。`AyumiBridge` という名前の JavaScript のチャネルを 1 つ。Android では、プラグインが DOM ストレージ、`setSupportMultipleWindows`、`setJavaScriptCanOpenWindowsAutomatically` を有効にし、プラットフォーム用のパッケージなしにはそれらを設定させない。`window.open` の要求は同じデリゲートに届いて止められるので、Android の行の目的は、デリゲート、不透明なオリジン、Content-Security-Policy によって守られる。 |

### 8.8 アップロードした画像

運用者は管理コンソールで自分の画像をアップロードし、通常の `<img src>` と CSS の `url()` の参照として、お知らせの内容の中で使う。画像は運用者自身のクラウドアカウントの中にとどまる: バイト列は非公開のオブジェクトストア(§15.5)に、画像ごとに 1 つのレコードはデータベース(§15.2)に置く。管理 API は §12.4、上限は §3.2 にある。

**検証**(`SEC-39`、`PRIV-14`)。Core の `inspectImage(bytes)` は、すべてをバイト列から決める。リクエストは、ファイル名も、申告された種類も運ばない。画像のデコーダーは使わない: 先頭のバイト列、ヘッダー、ブロックの境界だけを読み、どの読み取りもファイルの長さに照らして確かめ、どのループにも回数の上限を付ける。

| 形式 | 先頭のバイト列 | 成り立っていなければならない構造 | 幅と高さを読む場所 |
|---|---|---|---|
| PNG | `89 50 4E 47 0D 0A 1A 0A` | 最初のチャンクが長さ 13 の `IHDR` である。どのチャンクもファイルに収まる。最後のチャンクが `IEND` で、その後ろに何もない。 | `IHDR` |
| JPEG | `FF D8 FF` | セグメントを、先頭から最初のスキャン(`SOS`)まで順にたどれる。その前にフレームヘッダー(`SOF0`、`SOF1`、`SOF2` のどれか)がある。ファイルの最後の 2 バイトが画像の終わりの印 `FF D9` である。最初のスキャンより後ろは読まない。 | フレームヘッダー |
| GIF | `GIF87a` または `GIF89a` | ブロックを順にたどると終端の `3B` に着き、それがファイルの最後のバイトである。 | 論理画面と、すべての画像記述子。それぞれが上限を守らなければならない |
| WebP | `RIFF`、およびオフセット 8 の `WEBP` | 申告された長さがファイルの長さと等しい。どのチャンクも収まる。 | `VP8X` があればそれ、なければ `VP8 ` または `VP8L` のヘッダー |

確認はこの順に行い、最初に失敗したものが答えを決める。

1. デコード後に 2 MiB を超えるもの — または 2,796,204 文字より長い `data` の文字列(デコードすると必ず 2 MiB を超える) — は `413 payload_too_large` である。
2. 4 つの先頭のバイト列のどれにも合わないバイト列は `415 unsupported_media_type` である。SVG のファイルも、AVIF のファイルも、それ以外のどんな種類のファイルも、この答えになる。
3. 構造が崩れている、辺が 0 である、PNG・GIF・WebP の画像の終わりの後ろにバイト列がある、または Exif のディレクトリがそのブロックに収まらない場合は、詳細 `{ path: "data", message: "malformed" }` 付きの `400 validation_failed` である。JPEG のファイルは最初のスキャンまでしか読まないので、その後ろにあるもの — 続きのスキャン、2 枚目の画像、最後の `FF D9` より前のほかのデータ — は拒否しない。
4. 辺またはピクセル数が上限を超える場合は、詳細 `{ path: "data", message: "dimensions" }` 付きの `400 validation_failed` である。ピクセル数の上限は、小さなファイルが訪問者の端末でとても大きなビットマップに展開されるのを防ぐ。
5. メタデータに GPS の項目がある場合は、詳細 `{ path: "data", message: "location" }` 付きの `400 validation_failed` である。検出するのは次の 2 つの形だけである: 最初のディレクトリが GPS へのポインター(タグ `0x8825`)を持つ Exif(撮影情報の形式)— 最初のスキャンより前の、`Exif` で始まるすべての JPEG の `APP1` セグメント、PNG の `eXIf` チャンク、WebP の `EXIF` チャンクの中で探す。そして、ASCII の文字列 `GPSLatitude` か `GPSLongitude` を含むメタデータの文字列(XMP が位置を書くときの名前)— 最初のスキャンより前の、JPEG のそれ以外のすべての `APP1` セグメント、PNG のすべての `tEXt` チャンク、圧縮されていない PNG の `iTXt` チャンク、WebP の `XMP ` チャンク、GIF のすべてのアプリケーション拡張の中で探す。

受け付けた画像は、1 バイトも変えずに保存し、書き換えることは決してない。確認が検出するのは上に挙げたものだけで、Ayumi はそれ以外について何も保証しない。確認が拒否しないものはすべてファイルの中に残り、ファイルと一緒に公開される: カメラのメーカーと機種、時刻、向き、メーカー独自の情報、コメント、地名、埋め込みの縮小画像(編集ソフトは、切り抜く前の絵のまま残すことがある)、PNG の圧縮されたテキストのチャンク、`APP13` などの JPEG のほかのセグメント、JPEG のファイルの最初のスキャンより後ろにあるもの、そして絵そのもの。確認が読むのはメタデータだけで、絵そのものは決して見ない。

**名前。** 画像の ID は、バイト列の SHA-256 を小文字の 16 進 64 文字で書いたものである。ファイル名は `<id>.<ext>` で、`ext` は検出した種類に応じて `png`、`jpg`、`gif`、`webp` のどれかである。オブジェクトのキーは `images/<id>.<ext>` である。URL は `<public origin>/images/<id>.<ext>` で、答えるたびに現在の公開の URL から組み立て、保存はしない。運用者が渡したものが、キー、パス、応答ヘッダーの一部になることはない。名前が内容のハッシュなので、ある URL の中身は決して変わらず、同じファイルを 2 回アップロードしても保存するのは 1 つで、応答は再検証なしでキャッシュできる。ただし、名前はファイルが存在する前にも書けるので、名前だけでは、承認(§7.1、`SEC-22`)と、レビューした人が見た画像は結び付かない。結び付けるのは次の 2 つの決まりである。内容は、名前を挙げている画像がすべて保存済みである間だけ、保存・提出・承認・公開できる(§7.9)。失敗は `400 validation_failed` で、保存済みでない画像ごとに詳細 `{ path: "images", message: <image id> }` を 1 つ持つ。そして画像は、内容が名前を挙げるより前にアップロードし、後からはアップロードできない(下の **アップロード**)。内容が画像の名前を挙げているとは、サニタイズ済みの HTML または CSS のどこかに `/images/<id>.<ext>` という文字列があることで、その前のオリジンが何であってもよい(`imageIdsIn`)。そのため、ほかの画像のオリジンにあるこの形のパスも数に入り、その ID の画像がここに保存済みである間だけ受け付ける。

**配信。** パスが `^/images/[0-9a-f]{64}\.(png|jpg|gif|webp)$` に合う `GET` と `HEAD` のリクエストには、保存したバイト列で答える。訪問者の端末が画像を読み込むので、認証は求めない。応答は次のヘッダーを持つ。

| ヘッダー | 値 |
|---|---|
| `Content-Type` | `image/png`、`image/jpeg`、`image/gif`、`image/webp` のどれか。拡張子だけで決める |
| `Cache-Control` | `public, max-age=31536000, s-maxage=86400, immutable`: ブラウザーは画像を 1 年、エッジは 1 日保持してよい |
| `Content-Disposition` | `attachment; filename="<id>.<ext>"` |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'; sandbox` |
| `Cross-Origin-Resource-Policy` | `cross-origin` |
| `X-Content-Type-Options`、`Referrer-Policy`、`Strict-Transport-Security` | 静的ファイルと同じ(`SEC-48`、§12.1) |

オリジンをまたぐ読み取りを許すヘッダー(CORS)は送らない。`Content-Disposition` とこのポリシーによって、画像の URL を直接開いても、コンソールのオリジンの文書として表示されることは決してない。`<img>` 要素は変わらず画像を表示する。存在しない画像には `404` で答える — エッジが、オブジェクトがあるかどうかを明かさない非公開のストアを読む場合(AWS)は `403` である。クライアントはどちらも画像がないものとして扱い、メッセージは画像が読み込めても読み込めなくても表示する。画像そのものでない答え(`403`、`404`、`405`、`503`)は、すべて `Cache-Control: no-store` を持つ。

AWS では、エッジが `/images/*` をオブジェクトストアから直接配信する: 種類、キャッシュ、`Content-Disposition` はオブジェクトと一緒に保存したメタデータであり、それ以外のヘッダーはエッジが付け、エッジはリクエストのクエリ文字列もヘッダーも cookie もストアに渡さず、API は関わらない。それ以外では、Node.js のエントリーポイントがオブジェクトストアのポートを通して画像を配信する。静的ファイルに行うのと同じ `SEC-40` の確認を行い、ほかのメソッドには `405` で答える。エッジを配置している場合、エッジは応答を `Cache-Control` のとおりに保持する。そこでは、クエリ文字列の付いたリクエストは `404` で、何も読まない。クエリ文字列を変え続けて、エッジのキャッシュを通り抜けてストアまで届かせることができないようにするためである。プロセスは、読んだバイト列を 60 秒間保持し(合計で多くても 32 MiB。最も長く使われていない画像から捨てる)、画像が存在しないことを、多くても 1,024 個の名前について 30 秒間覚えておく。そのため、ストアを読むのは、1 つの画像について多くても 1 分に 1 回、存在しない画像について 30 秒に 1 回であり、同じプロセスが扱ったアップロードや削除は、その項目を消す。1 つのプロセスで同時に進む画像の応答は多くても 32 個で、読み取りから、バイト列を接続に渡し終えるか接続が閉じるまでを数える。それを超えるリクエストは、`Retry-After: 1` 付きの `503 unavailable` である。API はこれらのリクエストをクライアントごとには制限せず、ログにも記録しない(`PRIV-02`)。その費用を何が抑えるかは `SEC-37` が述べる。

**アップロード。** `POST /images` は `data` をデコードし(パディング付きの標準の base64。それ以外の文字があれば `400 validation_failed`)、上のとおりにバイト列を検証し、書き込みの時点で環境の上限を強制する(§15.4): 画像が 500 個を超える、または合計が `AYUMI_IMAGE_TOTAL_MB` × 1,048,576 バイトを超えることになるアップロードは `409 limit_exceeded` で、何も書き込まない。オブジェクトストアがない場合(`AYUMI_OBJECT_STORAGE` が未設定)、すべてのアップロードは `409 limit_exceeded` である。どの画像も、状態を持つレコードを持つ: アップロードが進んでいる間は `pending`、オブジェクトを書き終えたら `stored`、削除している間は `deleting` である。§7.9 の確認で保存済みとして数えるのは `stored` の画像だけである。ID のレコードがないアップロードは、アーカイブされていないお知らせが作業コピーまたは公開スナップショットですでにその ID の名前を挙げていれば `409 image_in_use` で、詳細は削除のときと同じくそのお知らせを挙げる。そうでなければ画像を保存し、`201` で答える。レコードが `stored` のアップロードは何も書き込まず、`created: false` と既存のレコードを `200` で答える。既存のレコードの名前は変えない。`pending` になってから 10 分未満のレコードは、まだ動いているアップロードのもので、答えは `503 unavailable` である。それより古いものは、止まったアップロードが残したもので、新しいアップロードがそれを引き継ぎ、`201` で答える。レコードが `deleting` のアップロードは、もう一度削除してその削除を終わらせるまで `409 invalid_state` である。

**削除。** `DELETE /images/:id` は、アーカイブされていないお知らせが作業コピーまたは公開スナップショットでその画像の名前を挙げている間は `409 image_in_use` である。詳細は、そのようなお知らせを 1 つずつ `{ path: "campaigns", message: <campaign id> }` として挙げる。アーカイブ済みのお知らせは調べない。`DELETE /images/:id?force=true` は、お知らせが名前を挙げていても画像を削除する。これは、公開したままにできない画像を取り下げるためのものである: `campaign:write` に加えて `campaign:archive` と直近の認証(`SEC-06`)が必要で、監査ログの項目は、その画像の名前を挙げていたお知らせを並べる。それらのお知らせは動き続け、メッセージはその画像なしで表示される。それぞれのお知らせは、内容がその画像の名前を挙げなくなるまで §7.9 の確認に通らず、どれか 1 つでも名前を挙げている間は、その画像をもう一度アップロードすることもできない。`pending` になってから 10 分未満のレコードには `503 unavailable` で答える。途中で止まった削除はレコードを `deleting` のまま残し、もう一度削除すれば終わる。削除の後、画像の配信は、削除を扱ったプロセスではすぐに、ほかのすべての API のプロセスでは 60 秒以内に、エッジでは 1 日以内に止まる。実行時の ID が、エッジの写しを消す権限を持たないためである。もっと早く消す必要がある運用者は、自分のクラウドの資格情報で、エッジの `/images/<id>.<ext>` の写しを消す。手順は各インフラのモジュールの README に書く。すでにその画像を読み込んだブラウザーは、写しを最長で 1 年持ち続けることがある。画像の削除とちょうど同時に保存されたお知らせには、もう存在しない画像の名前が残ることがある: そのメッセージはその画像なしで表示され、保存済みでない画像の名前を挙げているほかのお知らせと同じ扱いになる。オブジェクトストアがない場合、削除は `409 invalid_state` である。

**公開の URL が変わったとき。** 保存した内容は絶対 URL を持つ。公開の URL が変わると内容ポリシーが変わるので、内容はもう一度サニタイズされ(§8.1)、前のオリジンの画像は配信から取り除かれる。ただし、そのオリジンを `AYUMI_ASSET_ORIGINS` に挙げていて、そこがまだ画像を配信している場合は残る。画像の一覧は新しいオリジンの URL で答えるので、画像を挿入し直せる。

**ローカルの環境。** ローカルでの緩和の下では、公開のオリジンは `http:` のループバックのオリジンである(§8.3): アップロードした画像は、コンソールと Web クライアントで表示される。端末からは運用者のコンピューターのループバックのアドレスに届かないので、アプリのクライアントでアップロードした画像をプレビューするには、公開の URL が `https:` の環境が必要である。

---

## 9. 決定

### 9.1 リクエストと応答

```ts
interface DecideRequest extends Envelope {
  sessionId: string                  // the client's current session (§4.6)
  location: { kind: 'page'; page: PageContext } | { kind: 'screen'; screen: ScreenContext }
}
interface DecideResponse extends IngestResult {    // §12.2
  messages: Message[]
}
interface Message {
  campaignId: string                 // 'ayumi:pairing' and 'ayumi:preview' for system messages
  variantId: string | null           // null = holdout: arm the trigger, emit campaign_exposure, render nothing
  token: string                      // §9.4; empty for system messages
  coexistence: 'exclusive' | 'parallel'
  trigger: Trigger
  layout: Layout | null              // null for the holdout
  content: WebContent | AppContent | null
  system?: 'pairing' | 'preview'     // system messages emit no events; closing one leaves preview mode
}
interface WebContent { frame: string; frameCss: string; html: string; css: string }
interface AppContent { document: string; links: string[] }
```

システムメッセージは `variantId: "system"`、`coexistence: "parallel"`、トリガー `{ type: "immediate" }` を持ち、`layout` と `content` の両方を持つ。クライアントは `variantId` を見る前に `system` を確かめる。

### 9.2 手順

認証・上限・検証を通ったリクエストについて:

1. リクエストのイベントを受け付ける(§4.4)。
2. `previewCode` があれば、その結び付き(§7.10)を調べ、ペアリングのメッセージ、またはプレビューするバリアントとプレビューの目印を返す。ここで終わる。
3. **公開セット** を読み込む: 公開スナップショットを持つ、アーカイブしていないすべてのお知らせ — 状態が `published`、`paused`、または一時停止の後の `in_review` — の公開スナップショットを、その内容とともに読む。インスタンスはこれを多くても 30 秒間キャッシュし、公開の索引(§15.3)への 1 回の問い合わせで更新して、公開の連番が変わったお知らせだけを読み直す。お知らせの書き込みを処理したインスタンスは、自分のキャッシュをすぐに無効にする。
4. `published` の各お知らせについて優先度の順に、結果が 10 個になったら止めて:
   1. スケジュール内(§7.3)でなければ飛ばす。
   2. スナップショットのセグメントのルールを使って、ターゲティング(§7.2)が一致しなければ飛ばす。
   3. `missing_variable`(§8.5)なら飛ばす。
   4. アームを決める: 現在のリビジョンについて記録済みのアーム、なければ割り当て(§7.7)で決める。プロフィールがどのアームにも入らなければ飛ばす。
   5. 頻度の上限のどれかに達していれば飛ばす(§7.5)。
   6. 署名したトークン付きの `Message` を出す。バリアントなら、リクエストのプラットフォーム向けに内容を描画する。
5. 一覧を返す。手順 1 を除けば、決定は何も書き込まない: 露出は、クライアントが報告したときに記録する。URL の衛生処理(§4.5)の後で `location` を保存できないリクエストには、お知らせのメッセージを返さない。

1 つのお知らせの評価中に起きた保存・描画・評価のエラーは、そのお知らせだけを飛ばす(`SEC-57`)。これは失敗した手順の理由と詳細 `evaluation_error` で報告する。すでに 10 個選ばれていたために評価しなかった公開中のお知らせは、理由 `frequency` と詳細 `decision_limit` で報告する。Core は飛ばしたすべてのお知らせについて理由を返す。運用者は `explain`(§12.4)でそれを見る。

**応答の大きさの上限。** 1 つの応答のすべてのメッセージの、文字列にした `content` の合計は多くても 256 KiB である。メッセージがこれを超えるお知らせは外し、それより後のお知らせでまだ収まるメッセージは返す。1 つのメッセージは必ず収まる: `validateDefinition` は、文字列にした `content` が、差し込みがすべて最大のときに、対象のプラットフォームで 256 KiB を超えうる有効なバリアントを拒否する。1 KiB 以上の決定の応答は、リクエストが受け入れるなら gzip で圧縮する(§12.1)。

### 9.3 クライアントの義務

- **1 つのロケーションに 1 つの決定。** 各ロケーションには端末内の連番を付ける。決定が **保留** になるのは、ページが見えている / アプリが動作中の状態でロケーションが始まったときである。隠れた状態で始まったロケーションでは、最初に見えるようになったときである。保留の決定は多くても 1 つで、必ず現在のロケーションのものである: 古いロケーションの保留の決定は消す(そのイベントはキューに残る)。すでに送信中のリクエストは中止しない — そのイベントは受け付け済みとして扱い、メッセージは無視する。
- 保留の決定をどう送るかは、配送の状態遷移(§14.2)の一部である。決定は、応答があるまで、または保留になってから 30 秒たつまで、再試行の間も保留のままである。その後、そのロケーションにはメッセージがなく、そのイベントは `/v1/events` で送る。
- Web クライアントは最初の決定リクエストを `init` の後のタスクで送る。スクリプトの読み込み前にキューに入ったコマンドを同じリクエストで送るためである。
- 新しいロケーションが始まると、前の決定の発火待ちのメッセージは捨て、表示中のメッセージは理由 `navigation` ですぐに閉じる。新しいロケーションにも一致するお知らせは、新しい決定でもう一度配信され、新しいインプレッションとして数える。ページ全体を読み込み直した後とまったく同じである。
- **トリガー** は、ページが見えている / アプリが動作中の間だけ発火する。`immediate` は応答が届いたとき(または次に見える状態に移ったとき)に発火する。`dwell` はロケーションの開始から見えていた時間を数え、応答が届いた時点ですでに経過していればその場で発火する。`scroll` は、`maxScrollPercent` がその割合に達し、かつそのロケーションで少なくとも 1 回スクロールのイベントが起きたときに発火する。`event` は、アプリケーションが一致するカスタムイベントを記録したときに発火する。クライアントは、ロケーションの開始以降に記録した最後の 20 個のカスタムイベントを持っておき、決定が届いたときにそれらを評価する。クライアント側で拒否したイベントがトリガーを発火させることはない。
- トリガーが発火すると、クライアントは §7.6 のゲートを適用する。
- お知らせのイベントと `user_link` は、送信の仕組みが許す限りすぐに送る(`CL-08`)。

### 9.4 決定トークン(`SEC-34`)

トークンは `base64url(payload) + "." + base64url(HMAC-SHA-256(K_token, base64url(payload)))` で、`payload` は次の正規化 JSON である。

```ts
{ t: 'd'           // type
  c: string        // campaignId
  v: string | null // variantId, null = holdout
  r: number        // experimentRevision
  s: string        // first 16 hex characters of SHA-256(visitorId)
  i: number        // issue time, epoch milliseconds
  x: number        // expiry, epoch seconds (issue time + 7 days)
  p?: 1 }          // preview
```

サーバーがお知らせのイベントを受け付けるのは、トークンが現在または 1 つ前のトークン鍵で検証でき、`t = "d"` で、期限切れでなく、`s` が外枠の訪問者に一致する場合だけである。それ以外は理由 `invalid_token` でイベントを拒否する。ペイロードに他のフィールドがあるトークンや、`c`、`v`、`r` が保存済みのお知らせ ID・バリアント ID・リビジョンでないトークンも同じく拒否する。`x` は期限切れかどうかだけを確かめる。クライアントはトークンを中身の見えない値として扱う。

同じ鍵がプッシュ通知の開封トークンにも署名する。その場合は `t = "p"` である(§7.15)。ある種類のトークンを別の種類として受け付けることはない。

---

## 10. 運用者・ロール・権限

### 10.1 権限カタログ

| 権限 | 許可すること |
|---|---|
| `campaign:read` | お知らせの一覧と読み取り(公開スナップショットを含む)。アップロードした画像の一覧。 |
| `campaign:write` | お知らせの作成・編集・複製。インポート。画像のアップロードと削除。 |
| `campaign:submit` | レビューに提出する。 |
| `campaign:publish` | 公開(§7.9 が承認なしで許す場合)と一時停止。 |
| `campaign:approve` | 提出されたお知らせを承認または却下する。 |
| `campaign:archive` | アーカイブする。`campaign:write` と合わせて、お知らせがまだ名前を挙げている画像を削除する(§8.8)。 |
| `campaign:preview` | プレビューコードをバリアントに結び付ける。 |
| `segment:read` / `segment:write` | セグメントの読み取り / 作成・編集・削除。イベント名の登録簿の管理。 |
| `analytics:read` | 集計したレポート。 |
| `event:read` | ライブフィード。 |
| `profile:read` / `profile:export` / `profile:erase` | プロフィールの確認画面と explain / 本人からの求めに応じたデータの書き出し / 消去。 |
| `operator:read` / `operator:manage` | 運用者の一覧 / 招待、ロールの変更、無効化、資格情報のリセット。 |
| `apikey:manage` | API キーの作成と取り消し。 |
| `audit:read` | 監査ログの読み取りと検証。 |
| `settings:read` | 実際に効いている設定、導入用のコード片、導入状況。 |

`campaign:*` の権限は、お知らせ(§7.9)とまったく同じようにプッシュ通知(§7.13)にも当てはまる。`analytics:read` はプッシュ通知のレポートを、`settings:read` はプッシュ通知の状況を含む。

### 10.2 ロールと運用者

ロールは固定である。2 つの職務の系統を分けておく: **内容の系統**(`editor`、`publisher`)は訪問者に見えるものを決める。**管理の系統**(`admin`)はアカウント・鍵・個人データの請求を扱い、お知らせを変えることも承認することもできない。両方を兼ねるのは `owner` だけである。

| ロール | 権限 |
|---|---|
| `viewer` | `campaign:read`、`segment:read`、`analytics:read` |
| `analyst` | viewer + `event:read`、`profile:read` |
| `editor` | viewer + `campaign:write`、`campaign:submit`、`campaign:preview`、`segment:write`、`event:read`、`settings:read` |
| `publisher` | editor + `campaign:publish`、`campaign:approve`、`campaign:archive` |
| `admin` | analyst + `profile:export`、`profile:erase`、`operator:read`、`operator:manage`、`apikey:manage`、`audit:read`、`settings:read` |
| `owner` | すべての権限 |

```ts
type Role = 'viewer' | 'analyst' | 'editor' | 'publisher' | 'admin' | 'owner'
interface Operator {
  id: string
  email: string                     // lower-cased, ≤ 254 chars
  displayName: string               // 1–80 chars
  role: Role
  status: 'invited' | 'active' | 'disabled'
  mfaEnrolled: boolean              // an authenticator app or at least one passkey (SEC-03, SEC-29)
  invitedBy?: string                // operator id; absent for an owner created at deploy time
  credentialsIssuedBy?: string      // who issued the invitation or reset behind the current credentials
  credentialsIssuedAt?: string
  lastLoginAt?: string
  createdAt: string; updatedAt: string
  version: number
}
```

決まり(`SEC-23`):

- `admin` が他の運用者を招待する・招待を取り下げる・ロールを変える・無効にする・有効にする・リセットするのは、対象の現在のロール **と** 新しいロールが `viewer`、`analyst`、`editor` のどれかである場合に限る。`owner` は、他のオーナーを含むすべての運用者を管理できる。
- したがって、お知らせを承認できるアカウントや、アカウントを管理できるアカウントを、作る・リセットする・再び有効にすることはオーナーにしかできない。§7.9 の二人ルールはこれに支えられている: 管理者は編集者のアカウントを乗っ取ることはできても、そのアカウントが提出したものを承認することはやはりできない。
- 誰も、自分のロールを変えること、自分を無効にすること、自分の資格情報をリセットすることはできない。
- 最後の有効なオーナーは、無効にすることも格下げすることもできない(`409 last_owner`)。
- 権限がない場合、カタログにないロールの場合(変更の中で、または対象の保存済みのロールとして)、自分自身のアカウントの場合の拒否は `403 forbidden` である。対象の状態に合わない変更は `409 invalid_state` である。
- ロールの変更、無効化、リセットは、対象のすべてのセッションを取り消す(`SEC-04`)。
- 1 環境あたり運用者は ≤ 200 人。

### 10.3 API キー

```ts
type ApiKeyScope = 'events:write' | 'email:write' | 'segment:match' | 'analytics:read' | 'campaign:read' | 'segment:read'
interface ApiKey {
  id: string
  name: string                      // 1–80 chars
  scopes: ApiKeyScope[]             // ≥ 1
  createdBy: string; createdAt: string
  expiresAt: string                 // required, at most 365 days after creation
  revokedAt?: string
  lastUsedDay?: string              // 'yyyymmdd', written at most once per day
}
```

- シークレットは作成のときに一度だけ `ayk_<ulid>_<43-character base64url secret>` の形で表示する。`<ulid>` は接頭辞を除いたキーの ID である。保存するのは文字列全体の SHA-256 だけである(`SEC-09`)。
- キーが使えるのは、作成した人が `active` で `apikey:manage` を持っている間だけである。権限でもあるスコープは、さらに作成した人がいまその権限を持っていることを必要とする。そのため、キーが背後の人より長く生きたり、その人の権限を超えたりすることはない(`SEC-24`)。そのようなスコープのキーを、その権限を持たずに作ろうとすると `403 forbidden` である。
- `events:write` は §12.3 を、`segment:match` は §12.5 を許可する。上の規則では `segment:match` を権限 `profile:read` として扱う。答える内容が人のプロフィールから導かれるためである。3 つの読み取りスコープは、§12.4 の `GET` のエンドポイントのうち、対応する権限を挙げているものを許可する。それ以外のエンドポイントは API キーを受け付けない。特に、キーでお知らせを変えることは決してできない。
- 1 環境あたり、取り消しも期限切れもしていないキーは ≤ 50 個。

---

## 11. 分析と計測

### 11.1 集計

集計はすべて加算していくカウンターである。イベントを走査して計算するものは一つもない。暦日はレポート用タイムゾーンでの日である。カウンターのドキュメントは `AYUMI_COUNTER_SHARDS` 個のシャード(分割した保存先)に分け(`shard = fnv1a32(profileId) mod shards`、16 進数 2 桁)、読むときに合計する。そのため、1 つのキーへの集中が受け付けの速さを制限することはない。

| 集計 | ドキュメント | フィールド |
|---|---|---|
| 日次 | 日とシャードごとに 1 つ | `e:<event key>`(そのキーのイベント)、`activeProfiles`、`newProfiles`、`sessions` |
| お知らせ、日別 | お知らせ、リビジョン、日、アーム、シャードごとに 1 つ | `exposures`、`impressions`、`clicks`、`dismissals`、`conversions`、`exposedProfiles`、`clickedProfiles` |
| お知らせ、リビジョン別 | お知らせ、リビジョン、アーム、シャードごとに 1 つ | 同じフィールドの、リビジョン開始からの累計 |
| プッシュ通知の送信 | プッシュ通知ごとに 1 つ | `examined`、`matched`、`capped`、`sent`、`failed`、`removed`、`unknown` についての `<platform>:<counter>`(§7.15) |
| プッシュ通知の開封、日別 | プッシュ通知、日、シャードごとに 1 つ | `ios`、`android`: 反映した開封 |

- `activeProfiles` は、イベントの日がプロフィールの前回の `lastSeenAt` の日より後のとき(またはプロフィールが新しいとき)に 1 増やす。遅れて届いたイベントは決して数えない。`newProfiles` は、匿名のプロフィールの作成と、サーバーの受け付けで作られた識別済みのプロフィールの作成を数える。`sessions` は適用した `session_start` のイベントを数える。
- `exposedProfiles` と `clickedProfiles` は、リビジョンの中でのプロフィールの最初の露出と最初のクリックを数える。コンバージョンは、コンバージョンさせたイベントの日に数える。
- `preview` の印の付いたイベントと、適用しなかったお知らせのイベント(§7.11)は、集計に一切触れない。
- **イベント名の登録簿。** カスタムイベントの名前ごとの日次の件数は、登録済みの名前についてだけ持つ。登録簿が持つのは多くても 500 個である。名前が登録されるのは、(a) それを — ルールの中で、またはお知らせのトリガーの中で — 参照するセグメントやお知らせを保存したとき(`source: referenced`)、(b) サーバーの受け付けで届いたとき(`source: server`)、(c) クライアントの通信の中で見つかったとき(`source: observed`)である。ただし (c) で登録されるのは 1 暦日あたり多くても 20 個で、見つかった名前の合計は 300 個を決して超えない。公開のクライアントキーを持つ誰もが名前を作り出せるからである。登録簿がいっぱいのとき、(a) と (b) は、見つかった名前のうち `firstSeenAt` がいちばん古いものを追い出す。保存が `409 limit_exceeded` で失敗するのは、追い出せる見つかった名前が残っていないときだけである。参照されるようになった名前は、出どころを `referenced` に変える。登録済みの名前のイベントは `e:custom:<name>` として、それ以外はまとめて `e:custom:_other` として数える(それらも自分の名前で保存はする)。セグメント、お知らせの作業コピー、公開スナップショット(その固定したセグメントのルールを含む)が参照している間は、名前を取り除けない。それ以外は運用者が取り除ける。インスタンスは登録簿を公開セットと一緒に読む(§15.3)。登録は 1 回の `ifAbsent` の書き込みである。
- 集計は概数である(§4.4): 二重に数えることはないが、失敗の後に少なく数えることがある。

### 11.2 レポートの定義

1 つの実験リビジョンのアームについて、リビジョン開始からの累計を使う。

- `clickRate = clickedProfiles / exposedProfiles`
- `conversionRate = conversions / exposedProfiles`
- `lift = (rate − baselineRate) / baselineRate`。比較の基準は、ホールドアウトの割合が 0 より大きく指標が `conversion` ならホールドアウト、それ以外は最初の有効なバリアントである(ホールドアウトは何も表示しないので、クリックがない)。基準のアームと、`click` の指標のときのホールドアウトは、`lift` と `pValue` が `null` で、`significant` が偽である。
- **信頼区間:** 各率について 95 % の Wilson スコア区間。
- **有意性:** アームの率を基準と比べる、両側の、プールした 2 群の比率の z 検定。`significant` が真になるのは、p < 0.05 **かつ** 両方のアームの露出したプロフィールが 100 以上の場合だけである。
- 検定する指標は、リビジョンにゴールがあれば `conversion`、なければ `click` である。レポートはどちらかを明記する。
- どの関数も分母が 0 なら `null` を返す。z 検定はプールした分散が 0 の場合も同じく返す。成功の数は試行の数を超えないように抑える。

レポートの日次の系列は、要求された日付の範囲のすべての日について、すべてのアームを含み、データのない日は 0 とする。累計と統計はそうではない。Core はこれらを副作用のない関数として公開するので、コンソールと API は同じ数値を出す。

### 11.3 ライブフィード

ライブフィードは、クライアントのデバッグビルド(`CL-12`)と並んで、計測の組み込みを確かめるための道具である。誰も見ていない間は費用がかからない。

- ライブイベントの画面を開くと `POST /v1/admin/feed/watch` を呼び、フィードを 10 分間「見られている」状態にする。コンソールは、画面が開いていて一時停止していない間(§13.1)、5 分ごとにこれを呼び直す。
- フィードが見られていて `AYUMI_LIVE_FEED=on` の間、各 API インスタンスは、保存したイベントを毎秒 5 件(瞬間的には 20 件)の範囲でフィードにコピーする。範囲を超えたイベントはコピーしない。インスタンスは 30 秒以内に見られていることを知る。自分でその呼び出しを処理した場合はすぐに知る。
- フィードのドキュメントは 24 時間で期限切れになる。コンソールは、運用者が表示を一時停止している間(§13.1)を除いて、5 秒ごとに `GET /v1/admin/feed` を問い合わせ、表示が抜き出したものであることを示す。

### 11.4 保存したイベントと対象の履歴

```ts
interface StoredEvent {
  id: string
  type: EventType
  name?: string                          // custom
  timestamp: string                      // the client's value; orders a subject's history
  occurredAt: string                     // corrected time (§4.3)
  receivedAt: string
  profileId: string                      // resolved when the event was ingested
  visitorId?: string
  sessionId?: string
  platform: Platform | 'server'
  source: 'client' | 'server'
  page?: { url: string; path: string; title?: string; referrer?: string }
  screen?: ScreenContext
  dwellMs?: number
  maxScrollPercent?: number
  properties?: Properties
  profile?: ProfileProperties            // user_link, profile_set; after pseudonymization
  campaign?: {
    campaignId: string; arm: string; revision: number
    label?: string; reason?: 'user' | 'navigation'; renderError?: string
    applied: boolean                     // whether it changed profile state and aggregates (§7.11)
  }
  device?: Envelope['device']
  preview?: true
  push?: { campaignId: string; applied: boolean }   // push_open
}
```

- 決して保存しないもの: アプリケーションのユーザー ID、本人証明、決定トークン、開封トークン、プレビューコード。プッシュのトークンは、プッシュの端末のレコードの中にだけ暗号化して保存し(§7.12)、イベントには決して保存しない。
- イベントは、その **対象** の区画に一度だけ保存する: クライアントのイベントと、訪問者を指定したサーバーのイベントは訪問者の区画。ユーザーを指定したサーバーのイベントはユーザーの区画。
- 匿名のプロフィールの履歴は、その訪問者の区画である。識別済みのプロフィールの履歴は、自分の区画とその端末の区画を `timestamp` の新しい順に合わせたもので、`profileId` がそのプロフィールであるイベントに限る。それに加えて、端末のレコードがそのプロフィールに統合済みと示す端末の匿名のイベントも含む(§5.3)。ページに分けて読む履歴(§12.4)は、端末の区画を端末のレコードの順に 100 個ずつのまとまりで取り、最初のまとまりは自分の区画と一緒に取る。順序はまとまりの中では新しい順で、まとまりは順に続く。そのため、プロフィールの端末が 100 個以下なら、履歴全体で新しい順になる。
- 環境全体のイベントログはない。一括の書き出しは §11.7 の 1 時間ごとの書き出しだけで、対象は書き出しが有効な間に受け取ったイベントである。

### 11.5 導入状況

API はプラットフォームごとに、最後に受け付けたリクエスト(認証・検証・制限を通った、イベントまたは決定のリクエスト。イベントの有無は問わない)の時刻とクライアントのバージョン、および最後に拒否したリクエストの時刻と理由を記録する。どちらもインスタンスとプラットフォームごとに 5 分に 1 回までで、そのため拒否したリクエストが、受け付けたリクエストの記録を妨げることはない。記録する拒否は `invalid_client_key`、`origin_not_allowed`、`platform_mismatch` で、いずれもこの回数の範囲内である。後の 2 つはクライアントキーのプラットフォームの下に記録する。知らないクライアントキーのリクエストは、それが名乗るプラットフォームの下に `invalid_client_key` として記録する。ただし、その値が有効な `Platform` で、かつリクエストがアドレスごとの制限を通った場合に限る。これは、認証されていないリクエストが起こしうる唯一の保存の書き込みである(`SEC-32`)。設定の画面は、これを導入用のコード片の隣に表示する。ダッシュボードは、最初のお知らせを公開するまで、始め方のチェックリストを表示する。

### 11.6 CSV

お知らせのレポートは CSV でダウンロードできる(アームと日ごとに 1 行、その後アームごとに累計の 1 行)。`text/csv; charset=utf-8` と `Content-Disposition: attachment; filename="ayumi-report-<campaignId>-r<revision>.csv"` で返す。`SEC-53` `=`、`+`、`-`、`@`、タブ、復帰で始まるセルは、表計算ソフトが数式と解釈しないように、先頭にシングルクォートを 1 つ付ける。これは数値にも当てはまるので、負の数はテキストとして書く。

### 11.7 運用者のオブジェクトストアへの書き出し

書き出しは任意で、初期設定では無効である(`AYUMI_EXPORT`)。有効な間、API は保存したイベントごとに仮名化した行の写しを持ち、ワーカーが 1 時間に 1 回、その行をファイルにして運用者自身のアカウントのオブジェクトストアに書く。運用者は自身のツールでそこから読む(P1)。書き出しを有効にする前に受け取ったイベントは書き出さない。区画をまたいで読むことがないためである(§15.1)。

- **行。** 行は表 11.7 の JSON オブジェクトで、Core の `exportRows` が保存した 1 つのイベントから作る。値のない項目は省く。`preview` の印の付いたイベントは行にしない(`PRIV-11`)。鍵付きの値は `HMAC-SHA-256(K_export, <ラベル> + "\n" + <入力>)` の先頭 16 バイトを、埋め草のない base64url(22 文字)で表したものである: `event_key`(ラベル `e`。入力はイベントの区画 `v:<visitorId>` または `u:<userKey>`、`\n`、イベント ID。イベント ID は対象の中でだけ一意なので(§12.3)、区画を含めて環境の中で一意にする)、`subject_key`(`p`。プロフィール ID)、`device_key`(`v`。訪問者 ID)、`session_key`(`s`。訪問者 ID、`\n`、セッション ID)。行には、訪問者 ID、ユーザー ID、ユーザーキー、イベント ID、セッション ID、IP アドレス、ユーザーエージェントの文字列、ページのタイトル、オリジンより詳しい参照元、プロフィールの属性、プッシュのトークン、メールアドレスの項目はない。自由な文字列の項目は保存したとおりに書き出す(`PRIV-16`)。
- **写し。** §4.4 の手順 3 で、API は区切りごとの行を、書き出しの写しのドキュメント `EXPORT#<receivedAt の UTC の yyyymmddHH>` / `<receivedAt の 13 桁のエポックミリ秒>#<subject_key>#<区切りの最初の保存したイベントのリングキー>#<00 から始まる 2 桁の部分番号>` として同じ `batchPut` に加える。写しのドキュメントは `{ rows }` で、直列化したデータが 300,000 バイト以内に収まる間は行を順に入れ、次の行は次の部分に移る。1 行だけでその大きさを超える行は、プロパティを除き、`properties_dropped: true` を付けて保存する。写しの中では `properties` は JSON のオブジェクトのままで、文字列 `properties_json` にするのはファイルの中だけである。1 時間分の写しのドキュメントは、すべてその時間の終わりから 72 時間で期限が切れる。1 つの区切りの保存したイベントは多くても 50 個なので、写しのドキュメントも多くても 50 個である。
- **消去の記録。** API は消去(§12.4)のうちイベントを消す各段階の前に、`EXPORT_ERASED` / `<13 桁のエポックミリ秒>#<16 桁のランダムな 16 進数>` に `{ erasedAt, subjectKeys }` を書く。中身は、プロフィールの `subject_key` と、統合した端末ではその端末の匿名のプロフィールの `subject_key` である。記録はイベントの保持期間で期限が切れ、書いてから 4 日より前には切れない。これにより、当てはまるどの写しのドキュメントよりも長く残る。API は書き出しが無効な間も記録を書く。書き出しが有効だった時期に残った写しのドキュメントや、設定を切り替える途中で書き出しが有効のまま動いているインスタンスが書いた写しのドキュメントを、書き出しを再び有効にしたときに除くためである。
- **ワーカー。** 書き出しワーカーは API パッケージの入口の 1 つで、クラウドのスケジューラーが毎時 15 分に起動し(§19)、*ローカル* の構成では運用者が手で実行する。公開の入口を持たず、シークレットを読まず、何を書き出すかを選ぶ入力を受け取らない(`SEC-87`)。1 回の実行は次のとおり:
  1. `EXPORT_STATE` / `STATE` のリースを条件付きの `put`(初回は `ifAbsent`、以後は `ifVersion`)で取る。リースは取ってから 330 秒で終わる。終わっていないリースをほかの実行が持っている間は何もしない。終わったリースは後の実行が引き継ぐ。
  2. 記録した位置(時間、段階、カーソル、ファイル番号)から続ける。最初の実行は、写しの残り時間が 10 分より長い最も古い時間から始める。終わってから 10 分以上たった時間を古い順に、その時間のイベントを書き出し(*イベントの段階*)、続いてその時間に書かれた消去の記録を書き出す(*消去の段階*)。書き出しを再び有効にしたときは、記録した位置から続ける。書き出しが無効だった間の時間には写しがなく、そのうち写しの期限をすでに過ぎているはずの時間は、失ったイベントがなくても欠けた時間として記録する(3)。
  3. イベントの段階では、その時間に写しのドキュメントがあれば、まず `erasedAt` がその時間の始まり以後の消去の記録から、`subject_key` ごとの最も新しい `erasedAt` を、多くても 100,000 個集める。1 回の実行は、写しを読む最初の時間について 1 度だけ集め、同じ実行の後の時間にもその集めた結果を使う。後の時間に当てはまる記録は、すべてその中に含まれるためである。それより多いとき、またはほかに何も読んでいない実行で、記録を読むと 6 の上限の中にその時間を読む余地が残らないときは、何も書き出さず、問題 `erasure_backlog` を記録して止まる(ほかの時間をすでに読んだ実行は、その時間を次の実行に残す)。次に、その時間の写しをキーの順に 1 ページ 25 ドキュメントずつ読み、`subject_key` が `received_at` 以後に消去された行をすべて除く。写しの期限まで 10 分以下でイベントの段階を始めることになる時間は、書き出さずに欠けた時間として記録する。それより前に一部のファイルを書いていても同じである。期待する形でない消去の記録があるときは、その時間を含むファイルを書く前に実行を失敗させる。期待する形でない写しのドキュメント(たとえば、新しい版が書いた、この版の知らない項目を持つもの)があるときも同じく、それを含むファイルを書く前に実行を失敗させる。位置はそのドキュメントより先に進めず、ドキュメントは期限が切れるまで残る。ログには、そのようなドキュメントの種類と数だけを書き、中身は書かない。
  4. 消去の段階では、その時間の消去の記録ごとに、キーごとに 1 行 `{ erased_at, subject_key }` を書く。その時間の記録の期限が切れ始めている可能性があるとき(その時間の始まりが、記録の寿命から 10 分を引いた時間より前のとき)は、その時間を消去の欠けた範囲としても記録する。
  5. ファイルは書きながら gzip で圧縮し、50,000 行、圧縮前 64 MiB、圧縮後 3.5 MiB のどれかを超えさせる写しのドキュメントの手前、段階の終わり、実行の開始から 220 秒で閉じる。ファイルごとに、持っている版への `ifVersion` で位置を記録する。その書き込みが拒否されたら、ほかの実行がリースを取ったので、それ以上何も書かずに止まる。
  6. 開始からの読み取りの量が平均で `AYUMI_EXPORT_READ_BYTES_PER_SECOND` を超えないよう、直列化したドキュメントの大きさで読み取りの速さを抑える(読む前に待つので、1 ページの読み取りは 1 秒の間では速さを超えることがある)。速さを抑えると次の読み取りが 220 秒を過ぎるときは、それ以上読まない。書くファイルは多くても 40 個。開始から 220 秒より後には読み取りを始めない。最後に、終えた最後の時間の終わりと、実行の時刻と行数を記録し、リースを返す。失敗した実行は、持っている版への `ifVersion` でリースを返し、ほかには何も記録しない。次の起動が、最後に記録した位置からすぐに続けられるようにするためである。その書き込みが拒否されたとき、または失敗したときは、元の失敗をそのまま報告する。
- **ファイル。** `v1/events/dt=<yyyy-mm-dd>/<HH>-<NNNN>.ndjson.gz` と `v1/erasures/dt=<yyyy-mm-dd>/<HH>-<NNNN>.ndjson.gz`。日付と時は UTC で、イベントは `received_at` の、消去は `erased_at` のものである。`NNNN` はその時間と段階のファイルを `0000` から数える。ファイルは UTF-8 の改行区切りの JSON(1 行に 1 つの行、どの行も `\n` で終わる)を gzip で圧縮したもので、`Content-Type: application/gzip`、`Cache-Control: no-store`、`Content-Disposition: attachment` を付け、`Content-Encoding` は付けずに保存する。行のない段階はファイルを書かない。読む側は、消去の行を、その `subject_key` を持ち `received_at` が `erased_at` と同じかそれより前の行を除くことで当てはめる。3 でワーカーが除く行と同じである。それより後に受け取った行は、消去の後に届いたイベントのものである。
- **保証。** 書き出しは少なくとも 1 回である: §4.4 の手順 3 と 4 の間で止まったリクエストをクライアントが繰り返したとき、またはファイルを書いた後、位置を記録する前に実行が止まったとき、同じイベントが同じ `event_key` の 2 つの行に現れうる。繰り返した実行は同じ名前でファイルを書き、行があるファイルから次のファイルへ移ることはあるが、写しがある間に行が失われることはない。読む側は `event_key` で重複を除く。実行が消去の記録を集めた後(3)に消去の記録が書かれると、消去したプロフィールの行が書かれることがある。それは後の時間の消去の行が当てはまる。書き出したファイルは消去で変わらない。ストアのライフサイクルのルールが、書いてから `AYUMI_EXPORT_RETENTION_DAYS` 日で削除する。
- **状態。** `GET /v1/admin/export/status`(`settings:read`)は `ExportStatus` を返す。時刻はすべて UTC のタイムスタンプである。

```ts
interface ExportStatus {
  configured: boolean                            // API の AYUMI_EXPORT=on
  retentionDays?: number                         // 設定しているときの AYUMI_EXPORT_RETENTION_DAYS
  location?: string                              // ワーカーが記録したストア: s3://…、gs://…、コンテナの URL、またはディレクトリ
  startedAt?: string                             // 実行が初めてリースを取った時刻
  exportedThrough?: string                       // イベントと消去の記録を書き出した最後の時間の終わり
  lastRunAt?: string
  lastRunRows?: number
  missed: { from: string; to: string }[]         // 写しが先に期限切れになった時間。新しいほうから 10 個の範囲
  missedErasures: { from: string; to: string }[] // 消去の記録が先に期限切れになったかもしれない時間。新しいほうから 10 個の範囲
  problem?: 'erasure_backlog'
}
```

表 11.7 — 行の項目

| 項目 | 型 | 中身 |
|---|---|---|
| `event_key` | 文字列 | 区画とイベント ID の鍵付きの値 |
| `type`、`name` | 文字列 | イベントの種類。`custom` のイベントの名前 |
| `occurred_at`、`received_at` | 文字列 | `occurredAt`、`receivedAt` |
| `subject_key` | 文字列 | `profileId` の鍵付きの値 |
| `subject_kind` | `anonymous` または `identified` | `profileId` が `v:` と `u:` のどちらで始まるか |
| `device_key`、`session_key` | 文字列 | 鍵付きの値。訪問者 ID がなければ省き、`session_key` はセッション ID がなくても省く |
| `platform`、`source` | 文字列 | 保存したとおり |
| `page_url`、`page_path` | 文字列 | 保存したページの URL とパス(§4.5) |
| `referrer_origin` | 文字列 | 保存した参照元のオリジンだけ |
| `screen_name` | 文字列 | 保存した画面の名前 |
| `dwell_ms`、`max_scroll_percent` | 整数 | 保存したとおり |
| `properties_json` | 文字列 | 保存したプロパティの JSON の文字列(§5.5)。写しの中ではオブジェクトの `properties` |
| `properties_dropped` | `true` | プロパティを除いたときにある(上の「写し」) |
| `campaign_id`、`campaign_arm`、`campaign_revision`、`campaign_label`、`campaign_dismiss_reason`、`campaign_render_error`、`campaign_applied` | 文字列、文字列、整数、文字列、文字列、文字列、真偽値 | `campaign.*` |
| `push_campaign_id`、`push_applied` | 文字列、真偽値 | `push_open` の `push.*` |
| `device_type`、`locale`、`timezone`、`app_version`、`os_version` | 文字列 | `device.*` |

---

## 12. HTTP API

### 12.1 取り決め

- ベースのパスは `/v1`。特に断りがなければ、リクエストと応答は JSON である。
- API の応答はすべて `X-Request-Id`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-store`、`Referrer-Policy: no-referrer`、`Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` を持ち、公開の URL が `https:` なら `Strict-Transport-Security: max-age=63072000; includeSubDomains` も持つ。
- エラーは 1 つの外枠と、変わらない機械向けのコードを使う。

```ts
interface ErrorResponse {
  error: {
    code: string
    message: string                                  // English, safe to show; never contains internals or input values
    details?: { path: string; message: string }[]    // validation errors, limits, conflicting ids
    requestId: string
  }
}
```

| HTTP | コード |
|---|---|
| 400 | `invalid_json`、`validation_failed` |
| 401 | `unauthenticated`、`invalid_client_key`、`invalid_api_key` |
| 403 | `forbidden`、`origin_not_allowed`、`platform_mismatch`、`csrf_failed`、`mfa_required`、`mfa_enrollment_required`、`reauth_required`、`edge_required`、`address_not_allowed` |
| 404 | `not_found` |
| 409 | `version_conflict`、`invalid_state`、`approval_required`、`self_approval`、`review_outdated`、`segment_in_use`、`image_in_use`、`already_exists`、`last_owner`、`limit_exceeded` |
| 413 | `payload_too_large` |
| 415 | `unsupported_media_type` |
| 429 | `rate_limited`(必ず秒数の `Retry-After` を付ける) |
| 500 / 503 | `internal_error` / `unavailable` |

- **一覧** は `limit`(1–100、既定 50)と中身の見えない `cursor` を受け取り、`Page<T> = { items: T[]; nextCursor: string | null }` で答える。1 回の呼び出しで、一覧のために調べる保存済みのドキュメントは多くても 2,000 個で、`limit` より少ない項目を返すことがある。自分の上限をさらに定めているエンドポイント(`GET /campaigns` が求められたときに返す `counts`、§12.4)は、要求がそれを求めたときだけ、そのぶんを追加で読む。終わりの合図は `nextCursor: null` だけである。無効なカーソルは `400 validation_failed` である。絞り込みは、調べたドキュメントに対して行う。
- クエリ文字列の **日付** はレポート用タイムゾーンの `yyyy-mm-dd` で、両端を含む。`to` は `from` より前でなく、そこから多くても 92 日後である(範囲は多くても 93 日)。既定: `to` = 今日、`from` = `to` − 6 日。
- **圧縮。** `POST /v1/decide` は、応答が 1 KiB 以上でリクエストが受け入れる場合、`Content-Encoding: gzip` で答える。それ以外の API の応答を API が圧縮することはない。`Content-Encoding` 付きのリクエストボディは `415 unsupported_media_type` である。`Content-Type` が JSON でない管理の書き込みは、先に `SEC-05` で失敗して `403 csrf_failed` になる。
- すべてのエンドポイントは `/v1` の中で **安定** している: 変更は追加だけである。互換性を壊す変更には `/v2` が必要である。
- 成功したリクエストは、表の行が `204` と示すものを除いて `200` で答える。`POST /campaigns`、`POST /campaigns/:id/duplicate`、`POST /segments`、`POST /operators/invitations`、`POST /api-keys` は `201` で答える。`POST /images` は、新しい画像を置いたときは `201`、その画像がすでにあったときは `200` で答える。

### 12.2 公開のエンドポイント(クライアントキー)

| メソッド | パス | ボディ | 応答 |
|---|---|---|---|
| `GET` | `/v1/health` | — | `{ status: "ok", version: string }` |
| `POST` | `/v1/events` | `Envelope` | `IngestResult` |
| `POST` | `/v1/decide` | `DecideRequest` | `DecideResponse` |
| `POST` | `/v1/push/devices` | `PushDeviceRequest`(§7.12) | `204`。プッシュ通知が設定されていない間は `404 not_found` |

```ts
interface IngestResult { accepted: number; rejected: EventIssue[]; warnings: EventIssue[] }
interface EventIssue { id: string; reason: string }      // id: '' when the event has no valid id
```

- ボディは、`text/plain;charset=UTF-8`(ブラウザ。プリフライトを避けるため)または `application/json` で送る JSON である。それ以外のメディアタイプは `415` である。
- **認証。** `clientKey` がプラットフォームを決める。プラットフォームごとに自分のキーがあり、キーのないプラットフォームは無効である。`platform` がキーのプラットフォームと違うリクエストは `403 platform_mismatch` である。`web` のキーでは、`Origin` ヘッダーがあり、かつ `AYUMI_ALLOWED_ORIGINS` に挙げられていなければならず(**MUST**)、そうでなければ `403 origin_not_allowed` である。キーは一定時間で比較する。認証の前に確かめるのは `clientKey` と `platform` だけで、ボディの残りはその後で検証する。そのため、ボディの残りが無効でも、キーが間違っていれば `401 invalid_client_key` である。
- **CORS**(`SEC-35`)。許可したオリジンには `Access-Control-Allow-Origin: <origin>`、`Access-Control-Expose-Headers: Retry-After`、`Vary: Origin` を返す。資格情報は決して許可しない。`OPTIONS` のプリフライトには、許可したオリジンならそのパスのメソッドとともに `204` で、それ以外は CORS のヘッダーなしで `403 origin_not_allowed` で答える。`/v1/admin` と `/v1/server` の下の応答が CORS のヘッダーを持つことはない。
- **イベントごとの結果。** `rejected` は保存しなかったイベントを挙げる: `invalid_event`、`invalid_property`、`reserved_name`、`timestamp_out_of_range`、`invalid_token`、`invalid_proof`。`warnings` は、受け付けたが何かを捨てたイベントを挙げる: `pii_property`、`server_owned_property`、`profile_property_limit`(プロフィールが 50 個を超える属性を持つことになる新しいキー。既存のキーは引き続き変えられる)。リクエストが `400` になるのは、外枠そのものが無効な場合だけである。
- **制限**(`SEC-32`)。制限はすべて、各 API インスタンスがメモリ上に持つトークンバケット(一定の速さで回数が回復する方式)である。上限を超えたリクエストや認証されていないリクエストが保存の書き込みを起こすことはない。ただし範囲の決まった例外が 1 つある: §11.5 の導入状況の記録である。制限を超えると `429 rate_limited` である。

| 制限 | キー | 瞬間の上限 | 回復 |
|---|---|---|---|
| リクエスト | クライアントのアドレス | 240 | 毎秒 20 |
| リクエスト | クライアントキー + 訪問者 | 60 | 毎秒 2 |
| 新しいプロフィール | クライアントのアドレス | 30 | 2 秒に 1 |
| 新しいプロフィール | そのインスタンス | 300 | 毎秒 10 |

  最初の 2 つは、保存へのアクセスより前に実行する。残りは、リクエストがプロフィールを作ろうとするとき(`user_link` が作る識別済みのプロフィールを含む)に実行する。バッチの後の塊で拒否された場合、前の塊は確定したまま残る(§4.4)。制限の状態は、多くても 50,000 キーの、最近使っていないものから捨てるマップである。アドレスのキーは、プロセスごとのランダムな鍵による HMAC である(`PRIV-02`)。メモリ上の制限はインスタンスごとなので、できる範囲で守るものである。費用の確実な上限はインフラで設定する(`SEC-37`)。
- **プッシュの端末の登録**(`SEC-81`)。認証、メディアタイプ、CORS は上と同じである。受け付けるのは `ios` か `android` のクライアントキーだけである(それ以外は `403 platform_mismatch`)。知らないフィールドは無視する。上の、クライアントのアドレスごとのリクエストの制限を最初に行い、次に以下を行う。最初のものは保存へのアクセスより前に、残りの 2 つはリクエストがプッシュの端末を作ろうとするときだけ行う:

  | 制限 | キー | 瞬間の上限 | 回復 |
  |---|---|---|---|
  | プッシュの登録 | クライアントキー + 訪問者 | 3 | 10 分に 1 |
  | 新しいプッシュの端末 | クライアントのアドレス | 30 | 2 秒に 1 |
  | 新しいプッシュの端末 | そのインスタンス | 300 | 毎秒 10 |

  答えは `204`、`400 validation_failed`、`401 invalid_client_key`、`403 platform_mismatch`、`404 not_found`、`409 invalid_state`(訪問者にまだプロフィールがない)、`409 limit_exceeded`(`AYUMI_PUSH_MAX_DEVICES`)、`413`、`415`、`429` である。登録が外への接続を起こすことはない(`SEC-80`)。

### 12.3 サーバー間の受け付け(API キー、スコープ `events:write`)

`Authorization: Bearer ayk_…` 付きの `POST /v1/server/events`:

```ts
interface ServerEventsRequest { events: ServerEvent[] }       // 1–100
type Subject = { visitorId: string } | { userId: string }
type ServerEvent = { id: string; timestamp: string } & (
  | { type: 'custom'; subject: Subject; name: string; properties?: Properties }
  | { type: 'profile_set'; subject: Subject; profile: ProfileInput }
  | { type: 'user_link'; subject: { visitorId: string }; userId: string; profile?: ProfileInput }
)
```

イベントは `source: "server"` と `platform: "server"` で保存する。未知のフィールドは拒否する: リクエストのオブジェクトにあれば `400 validation_failed`、イベントにあれば理由 `invalid_event` である。プロフィールのない `userId` についてのイベントは、識別済みのプロフィールを作る。ここで設定した属性はサーバーが持つ属性になる(§5.5)。応答は `IngestResult` である。制限: §12.2 のアドレスごとのリクエストの制限(瞬間 240、毎秒 20 回復)を API キーを調べる前に実行する。そのため、認証されていないリクエストがそれ以上の保存の読み取りを起こすことはない。その後、キーごとのトークンバケット(瞬間 600、毎秒 20 回復)を実行する。

`id` は §3.1 の識別子のパターンに一致し、その対象の中での重複排除のキーである。UUID である必要はない。1 つのリクエストが 1 つの対象について持てるイベントは多くても 50 件である。訪問者と、その訪問者がリンクしている、またはリンクされるユーザーは合わせて数える(`400 validation_failed`)。そのため、再試行したリクエストは必ず重複排除リングの範囲に収まる。

### 12.4 管理 API

ベースは `/v1/admin`。リクエストは、運用者のセッションの cookie(`SEC-05` の CSRF(サイトをまたいだリクエストの偽造)対策の決まり付き)か、§10.3 が許す場合は API キーで認証する。*権限* の列の書き方: 権限の名前。**any** は `full` のセッションを持つすべての運用者。**public** は認証なし。**(reauth)** は直近の認証(`SEC-06`)が必要。ボディの未知のフィールドは `400 validation_failed` である。*リクエスト → 応答* の列にリクエストボディが書かれていないエンドポイントは、空のボディを受け取る。その場合もリクエストは `SEC-05` のヘッダーを持つ。

**接続元のアドレスの許可一覧**(`SEC-26`)。`AYUMI_ADMIN_ALLOWED_ADDRESSES` にアドレスの範囲が書かれている間、パスが `/v1/admin` か `/v1/admin/` で始まるすべてのリクエスト(`/meta`、サインイン、トークンの使用、API キーで認証するリクエストを含み、メソッドもルートの有無も問わない)は、クライアントのアドレスがどれかの範囲に入っていなければ `403 address_not_allowed` で答える。この確認は、この節のほかのどの決まりよりも先に行う。

**セッションの状態**(`SEC-04`)。セッションは 3 つの状態のどれかにあり、その状態に挙げたエンドポイントにだけ届く。それ以外のリクエストは `403 mfa_enrollment_required` か `403 mfa_required` で答える。保留の状態でだけ届くエンドポイントに `full` のセッションで来た場合は `409 invalid_state` で答える。

| 状態 | いつ | 届くエンドポイント |
|---|---|---|
| `pending_enrollment` | パスワードまたはシングルサインオンでサインインし、二要素認証が必要だが未登録 | `GET /auth/session`、`POST /auth/mfa/enroll`、`POST /auth/mfa/confirm`、`POST /auth/passkeys/registration-options`、`POST /auth/passkeys`、`POST /auth/logout` |
| `pending_mfa` | パスワードまたはシングルサインオンでサインインし、二要素認証は登録済み | `GET /auth/session`、`POST /auth/passkeys/authentication-options`、`POST /auth/mfa/verify`、`POST /auth/logout` |
| `full` | 完全にサインイン済み | 運用者の権限が許すすべて |

**メタ情報と認証**

| メソッド | パス | 権限 | リクエスト → 応答 |
|---|---|---|---|
| `GET` | `/meta` | public | → `MetaResponse` |
| `POST` | `/auth/login` | public | `{ email, password }` → `{ state: SessionState }` とセッションの cookie。パスワードでのサインインがオフの間は、復旧するオーナーだけが通れる(`SEC-28`) |
| `POST` | `/auth/sso/start` | public | → `{ authorizationUrl: string }` と流れの cookie(`SEC-27`)。シングルサインオンを設定していない間は `404 not_found`、発行者を読めない間は `503 unavailable` |
| `POST` | `/auth/sso/callback` | public | `{ code, state }` → `{ state: SessionState }` とセッションの cookie(`SEC-27`)。断るときはどれも `401 unauthenticated`、シングルサインオンを設定していない間は `404 not_found`、発行者を読めない間は `503 unavailable` |
| `GET` | `/auth/session` | どの状態でも | → `SessionResponse` |
| `POST` | `/auth/mfa/verify` | `pending_mfa` | `{ code }`(TOTP またはリカバリーコード)または `{ passkey }`(`AuthenticationResponseJSON`、`SEC-29`)のどちらか一方 → `{ state: "full" }` |
| `POST` | `/auth/mfa/enroll` | `pending_enrollment`、または any (reauth) | → `{ secret: string; otpauthUri: string }`。候補のシークレットを保存する |
| `POST` | `/auth/mfa/confirm` | `pending_enrollment`、または any (reauth) | `{ code }` → `{ state: "full"; recoveryCodes: string[] }`(一度だけ表示) |
| `POST` | `/auth/mfa/recovery-codes` | any (reauth) | → `{ recoveryCodes: string[] }`。以前のコードを無効にし、セッションはそのままにする。二要素認証を登録していなければ `409 invalid_state` |
| `POST` | `/auth/mfa/disable` | any (reauth) | → `204`。認証アプリ、すべてのパスキー、リカバリーコードを取り除く。二要素認証が必須のとき、または何も登録していないときは `409 invalid_state` |
| `DELETE` | `/auth/mfa/totp` | any (reauth) | → `204`。認証アプリだけを取り除く。登録していないとき、または二要素認証が必須で、これが最後の二要素認証であるときは `409 invalid_state` |
| `POST` | `/auth/passkeys/registration-options` | `pending_enrollment`、または any (reauth) | → `{ publicKey: PasskeyCreationOptions }`。登録のチャレンジを保存する(`SEC-29`)。パスキーが 10 個あれば `409 limit_exceeded` |
| `POST` | `/auth/passkeys` | `pending_enrollment`、または any (reauth) | `PasskeyRegistrationRequest` → `{ state: "full"; passkey: Passkey; recoveryCodes?: string[] }`。`recoveryCodes`(一度だけ表示する)は、その運用者がそれまで二要素認証を持っていなかったときだけ返す |
| `GET` | `/auth/passkeys` | any | → `{ items: Passkey[] }` |
| `DELETE` | `/auth/passkeys/:id` | any (reauth) | → `204`。二要素認証が必須で、これが最後の二要素認証であるときは `409 invalid_state` |
| `POST` | `/auth/passkeys/authentication-options` | `pending_mfa`、または any | → `{ publicKey: PasskeyRequestOptions }`。認証のチャレンジを保存する(`SEC-29`)。パスキーがなければ `409 invalid_state` |
| `POST` | `/auth/reauth` | any | `{ password, code?, passkey? }` → `{ reauthUntil: string }`。二要素認証を登録している間は、`code`(TOTP またはリカバリーコード。リカバリーコードは使い切りになる)と `passkey`(このセッションの認証のチャレンジに対する `AuthenticationResponseJSON`)のちょうど一方が必須で、そうでなければどちらも無視する |
| `POST` | `/auth/password` | any (reauth) | `{ newPassword }` → `204` と発行し直したセッションの cookie。その運用者の他のセッションを終える |
| `GET` | `/auth/sessions` | any | → `{ items: OperatorSession[] }` |
| `DELETE` | `/auth/sessions/:id` | any | → `204`(自分のセッションだけ) |
| `POST` | `/auth/logout` | どの状態でも | → `204` |
| `POST` | `/auth/token/inspect` | public | `{ token }` → `{ kind: "invitation" \| "reset"; email: string; expiresAt: string }`。トークンが不明・期限切れ・使用済み・置き換え済みなら `404 not_found` |
| `POST` | `/auth/token/redeem` | public | `{ token, password, displayName? }` → `{ email: string }`。その後、運用者はサインインする。`404 not_found` は `inspect` と同じ |

```ts
type SessionState = 'pending_enrollment' | 'pending_mfa' | 'full'
type EnvKind = 'production' | 'staging' | 'test' | 'development'
interface MetaResponse {
  environment: string; kind: EnvKind; version: string; timezone: string
  mfa: 'required' | 'optional'; approval: 'required' | 'off'
  singleSignOn: 'on' | 'off'                      // AYUMI_OIDC_ISSUER が設定されている間は 'on'(SEC-27)
  passwordSignIn: 'on' | 'off'                    // AYUMI_PASSWORD_SIGN_IN(SEC-28)
  push: 'on' | 'off'                              // 'on' while AYUMI_PUSH_FCM_PROJECT_ID is set (§7.12)
}
interface SsoCallbackRequest { code: string; state: string }   // code: 1〜2048 文字の表示可能な ASCII。state: 43 文字の base64url
interface SessionResponse {
  state: SessionState
  csrfToken: string
  expiresAt: string                               // when the session ends if nothing else happens
  operator: Pick<Operator, 'id' | 'email' | 'displayName' | 'role' | 'mfaEnrolled' | 'credentialsIssuedBy' | 'credentialsIssuedAt'>
    & { credentialsIssuedByName?: string          // present with credentialsIssuedBy: that operator's display name, else e-mail address
        secondFactors: { totp: boolean; passkeys: number } }
  permissions: Permission[]                       // empty unless state is 'full'
  reauthUntil?: string
  approvalMode: 'two_person' | 'solo' | 'off'     // 'solo' while the single-approver rule of §7.9 applies
  identityVerification: 'required' | 'unverified'
  contentPolicy: ContentPolicy                    // lets the console run Core's sanitizer for the live preview
  sanitizerPolicyVersion: number
}
interface OperatorSession { id: string; createdAt: string; lastSeenAt: string; expiresAt: string; current: boolean }
interface Passkey { id: string; name: string; createdAt: string; lastUsedAt?: string; backedUp: boolean }
interface PasskeyRegistrationRequest { name: string; credential: RegistrationResponseJSON }   // name: SEC-29
interface PasskeyCreationOptions {
  rp: { id: string; name: string }
  user: { id: string; name: string; displayName: string }               // base64url user handle
  challenge: string                                                      // base64url, 32 bytes
  pubKeyCredParams: { type: 'public-key'; alg: -7 | -8 | -257 }[]
  timeout: number
  excludeCredentials: { type: 'public-key'; id: string; transports?: string[] }[]
  authenticatorSelection: { residentKey: 'preferred'; userVerification: 'preferred' }
  attestation: 'none'
}
interface PasskeyRequestOptions {
  challenge: string; timeout: number; rpId: string; userVerification: 'preferred'
  allowCredentials: { type: 'public-key'; id: string; transports?: string[] }[]
}
```

`RegistrationResponseJSON` と `AuthenticationResponseJSON` は、Web Authentication の資格情報を base64url のフィールドで表した JSON の形で、それぞれ `{ id, rawId, type: "public-key", response: { clientDataJSON, attestationObject, transports?, authenticatorData?, publicKey?, publicKeyAlgorithm? }, authenticatorAttachment?, clientExtensionResults? }` と `{ id, rawId, type: "public-key", response: { clientDataJSON, authenticatorData, signature, userHandle? }, authenticatorAttachment?, clientExtensionResults? }` である。`id` は `rawId` と等しい。デコードしたバイト列には `SEC-29` の上限を当てる。ほかのメンバーは `400 validation_failed` である。登録の `authenticatorData`、`publicKey`、`publicKeyAlgorithm` は、アテステーションオブジェクトが同じものを持つので無視する。

`full` のセッションで二要素認証を変更するときは、候補を使う: `enroll` は新しいシークレットを有効なものの隣に保存し、`confirm` が成功したときだけ、有効なシークレットを置き換え、以前のリカバリーコードを無効にし、操作しているセッションを発行し直し、その運用者の他のセッションを終える(`SEC-04`)。候補のない `confirm` は `409 invalid_state` である。`GET /auth/sessions` は保留のセッションも挙げる。セッションの CSRF トークンは決して変わらない(`SEC-05`)ので、コンソールはサインインの後に `GET /auth/session` から一度だけ読む。

パスキーは、認証アプリと並ぶ二要素認証である(`SEC-29`)。`POST /auth/passkeys` は、`pending_enrollment` のセッションのサインインを `confirm` と同じように終える。`full` のセッションでは二要素認証の変更であり、操作しているセッションを発行し直し、その運用者の他のセッションを終える(`SEC-04`)。`DELETE /auth/passkeys/:id` と `DELETE /auth/mfa/totp` も同じである。`POST /auth/passkeys` で `SEC-29` の確認に通らない資格情報は `400 validation_failed`(パス `credential`)で答え、`confirm` での誤ったコードと同じく、`SEC-02` の二要素認証の失敗には当たらない。その運用者がすでに持つ資格情報 ID は `409 already_exists` で答える。二要素認証が任意のときに最後の二要素認証を取り除くと、リカバリーコードとユーザーハンドルも取り除く。

`POST /auth/reauth` でのパスワード・コード・パスキーの誤りと、`POST /auth/mfa/verify` でのコードやパスキーの誤りは `401 unauthenticated` で答える。セッションは `SEC-02` の上限で取り消されるまで残るので、クライアントは `GET /auth/session` で 2 つの場合を見分ける。`POST /auth/mfa/confirm` で候補のシークレットに一致しないコードは `400 validation_failed`(パス `code`)で答える。そのシークレットは同じセッションに表示したものなので、これは `SEC-02` の二要素認証の失敗には当たらない。

`SessionResponse.operator` はどのセッションの状態でも返す。そのためコンソールは、パスワードの段階を通った時点で、招待やリセットを発行した人(`credentialsIssuedByName`、`SEC-07`)を表示できる。

**お知らせ**

| メソッド | パス | 権限 | リクエスト → 応答 |
|---|---|---|---|
| `GET` | `/campaigns?status=&q=&counts=` | `campaign:read` | → `Page<CampaignSummary> & { counts?: Record<Exclude<Campaign['status'], 'archived'>, number> }`、新しい順。`q` は名前に、ASCII で大文字小文字を区別せずに一致する |
| `POST` | `/campaigns` | `campaign:write` | `CampaignInput` → `CampaignWriteResponse` |
| `GET` | `/campaigns/:id` | `campaign:read` | → `{ campaign: Campaign }` |
| `GET` | `/campaigns/:id/live` | `campaign:read` | → `LiveSnapshot`。一度も公開していなければ `404` |
| `PUT` | `/campaigns/:id` | `campaign:write` | `version` 付きの `CampaignInput` → `CampaignWriteResponse` |
| `POST` | `/campaigns/:id/duplicate` | `campaign:write` | → `CampaignWriteResponse`(`<name> (copy)` という名前の新しい下書き。結果が 120 文字に収まるように元の名前を短くし、複製した運用者だけを編集者とする) |
| `POST` | `/campaigns/:id/submit` | `campaign:submit` | `ActionInput` → `{ campaign }` |
| `POST` | `/campaigns/:id/withdraw` | `campaign:read`、その後 §7.9 | `ActionInput` → `{ campaign }` |
| `POST` | `/campaigns/:id/approve` | `campaign:approve`(単独承認のときは reauth) | `ActionInput` → `{ campaign }` |
| `POST` | `/campaigns/:id/reject` | `campaign:approve` | `note` 付きの `ActionInput` → `{ campaign }` |
| `POST` | `/campaigns/:id/publish`、`/pause` | `campaign:publish` | `ActionInput` → `{ campaign }` |
| `POST` | `/campaigns/:id/archive` | `campaign:archive` | `ActionInput` → `{ campaign }` |
| `POST` | `/campaigns/:id/preview` | `campaign:preview` | `{ variantId, code }` → `{ expiresAt: string }` |
| `POST` | `/campaigns/:id/explain` | `campaign:read` + `profile:read` | `ExplainRequest` → `ExplainResponse` |

```ts
interface CampaignInput {
  name: string
  description?: string
  definition: Omit<Definition, 'variants'> & { variants: VariantInput[] }
  version?: number                                 // required for PUT
}
type VariantInput = Omit<Variant, 'id'> & { id?: string }      // id kept for existing variants
interface ActionInput { version: number; note?: string }       // note: 1–500 chars, required for reject
interface CampaignWriteResponse { campaign: Campaign; sanitization: SanitizationReport[] }
interface SanitizationReport { variantId: string; field: 'html' | 'css'; removed: Removal[] }
interface Removal { kind: 'element' | 'attribute' | 'url' | 'rule' | 'declaration' | 'limit'; name: string; count: number }
interface CampaignSummary {
  id: string; name: string; description?: string; status: Campaign['status']
  priority: number; platforms: Platform[]; triggerType: Trigger['type']
  variantCount: number; holdout: number            // basis points
  position: Layout['position'] | null              // 作業中の写しで最初の有効なバリアント(配列の順)のレイアウトの位置。有効なものがなければ null
  hasUnpublishedChanges: boolean                   // live exists and its hash differs from the working copy's
  live?: LiveInfo; review?: Campaign['review']
  updatedAt: string; updatedBy: string; version: number
}
interface LiveSnapshot { definition: Definition; segments: Record<string, RuleGroup>; live: LiveInfo }
interface ExplainRequest {
  subject: Subject
  platform: Platform
  deviceType?: DeviceType
  location: DecideRequest['location']
  target?: 'live' | 'working'                      // default: live when the campaign has a live snapshot
}
interface ExplainResponse {
  outcome: 'eligible' | 'skipped'
  reason?: 'not_published' | 'schedule' | 'platform' | 'audience' | 'device_type' | 'segment' | 'rule'
         | 'location' | 'missing_variable' | 'no_arm' | 'frequency' | 'profile_not_found'
  detail?: string                                  // e.g. the segment id or the frequency field; never visitor data
  arm?: string
}
```

`CampaignSummary.position` は、作業中の写しの最初の有効なバリアント(配列の順)の `Layout['position']` で、有効なバリアントがなければ `null` である。`counts` は、`archived` 以外のお知らせの状態ごとに、その状態のお知らせの数を、**要求の `status` と `q` にかかわらず**示す。これによって、タブやナビゲーションが、自分の要求なしに数を出せる。`counts=true` を付け、`cursor` のない要求への答えにだけ入る。`cursor` のある要求への答えには、`counts` が何であっても入らない。`counts=true` のない要求は、一覧のためのドキュメントだけを読む。数は `CAMPAIGN` のお知らせ(多くても 500 件。§15.3)から数える。この読み出しは自分の上限(`CAMPAIGN` の 500 件)を持ち、一覧そのものが調べる 2,000 件(§12.1)には含めず、一覧がすでに読んだ `CAMPAIGN` のページは読み直さない。アーカイブ済みのお知らせは数えず、`counts` のために `CAMPAIGN_ARCHIVE` は読まない。

`Removal.name` は取り除いたもの(要素、属性、プロパティ、@ ルール、上限)の名前で、作者の内容そのものではない。`explain` は、Core の決定の関数で 1 つのお知らせを 1 つのプロフィールについて評価し、何も書き込まない。`target: "working"` では、作業コピーを、公開したものとして、現在のセグメントのルールと公開中の実験リビジョン(一度も公開していなければ 1)で評価する。公開スナップショットのない `target: "live"` は、理由 `not_published` の `skipped` で答える。

**画像**

| メソッド | パス | 権限 | リクエスト → 応答 |
|---|---|---|---|
| `GET` | `/images?limit=&cursor=` | `campaign:read` | → `ImageList`、新しい順 |
| `POST` | `/images` | `campaign:write` | `ImageUpload` → `{ image: Image; created: boolean }` |
| `DELETE` | `/images/:id?force=` | `campaign:write`。`force=true` では `campaign:archive` も(reauth) | → `204`。お知らせが画像の名前を挙げていて `force` が `true` でなければ `409 image_in_use` |

```ts
type ImageType = 'png' | 'jpeg' | 'gif' | 'webp'
interface Image {
  id: string                 // SHA-256 of the bytes, 64 lowercase hexadecimal characters
  name: string               // display name given at upload
  type: ImageType
  state: 'pending' | 'stored' | 'deleting'   // only a stored image can be named by content
  bytes: number; width: number; height: number
  url: string                // <public origin>/images/<id>.<ext>
  createdAt: string; createdBy: string
}
interface ImageUpload {
  name: string               // 1–120 UTF-16 code units after trimming, no control characters
  data: string               // the file in standard base64 with padding, at most 2,796,204 characters
}
interface ImageList {
  items: Image[]; nextCursor: string | null
  usage: { count: number; bytes: number }
  limits: { maxFileBytes: number; maxSide: number; maxPixels: number; maxCount: number; maxTotalBytes: number; types: ImageType[] }
}
```

アップロードした画像は §8.8 で定める。アップロードや削除を拒否する理由も、すべてそこに挙げる。アップロードは、ほかのすべての管理の書き込みと同じく JSON のボディである(`SEC-05`)。ファイルはその中の base64 として運び、種類を決めるのはバイト列だけである。`ImageList` は、現在の使用量と環境の上限を加えた `Page<Image>` である。すべての状態の画像を含み、使用量はそのすべてを数える。アップロードを止めている間、`limits.maxTotalBytes` は 0 である。`force` は `true` か、付けないかのどちらかで、ほかの値は `400 validation_failed` である。1 人の運用者のアップロードと削除は 1 つの制限(瞬間 30、1 秒に 1 回)を共有し、それを超えると `429 rate_limited` で答える。画像を保存したアップロードは `image.upload` として詳細 `{ type, bytes, width, height }` 付きで、削除は `image.delete` として `{ bytes, forced }` 付きで記録する。`forced` が true のときは、その画像の名前を挙げていたお知らせの ID を並べた `campaigns` も付ける。どちらも対象は `{ type: "image", id, label: name }` である。すでに保存済みの画像のアップロードは何も変えないので、記録しない。

**プッシュ通知**(§7.12–§7.15。プッシュ通知が設定されていない間は、どのエンドポイントも `404 not_found` を答える)

| メソッド | パス | 権限 | リクエスト → 応答 |
|---|---|---|---|
| `GET` | `/push-campaigns?status=&q=` | `campaign:read` | → `Page<PushCampaignSummary>`、新しいものから。`q` は名前に ASCII の大文字と小文字を区別せずに一致する |
| `POST` | `/push-campaigns` | `campaign:write` | `PushCampaignInput` → `{ pushCampaign: PushCampaign }` |
| `GET` | `/push-campaigns/:id` | `campaign:read` | → `{ pushCampaign: PushCampaign; registeredDevices: { ios: number; android: number } }` |
| `PUT` | `/push-campaigns/:id` | `campaign:write` | `version` 付きの `PushCampaignInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/duplicate` | `campaign:write` | → `{ pushCampaign }`(§12.4 が複製したお知らせに付ける名前の新しい下書き) |
| `POST` | `/push-campaigns/:id/submit` | `campaign:submit` | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/withdraw` | `campaign:read`、その後 §7.13 | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/approve` | `campaign:approve`(単独のときは再認証) | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/reject` | `campaign:approve` | `note` 付きの `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/publish`、`/cancel`、`/stop` | `campaign:publish` | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/archive` | `campaign:archive` | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/test` | `campaign:publish` | `{ visitorId: string }` → `{ test: PushTest }`(`202`) |
| `GET` | `/push-campaigns/:id/tests` | `campaign:read` | → `{ tests: PushTest[] }`、直近 24 時間のテスト送信、新しいものから、多くても 20 件 |
| `GET` | `/analytics/push-campaigns/:id` | `analytics:read` | → `PushReport`(§7.15) |
| `GET` | `/push/status` | `settings:read` | → `PushStatus` |
| `GET` | `/export/status` | `settings:read` | → `ExportStatus`(§11.7) |

```ts
interface PushCampaignInput { name: string; description?: string; definition: PushDefinition; version?: number }   // version required for PUT
interface PushCampaignSummary {
  id: string; name: string; description?: string; status: PushCampaign['status']
  platforms: ('ios' | 'android')[]; dueAt?: string; sentCount?: number; openedCount?: number
  review?: PushCampaign['review']; updatedAt: string; updatedBy: string; version: number
}
interface PushStatus {
  devices: { ios: number; android: number }        // the device guard of §7.12: never lower than the truth
  today: { day: string; examined: number; limit: number }
  heartbeatAt?: string                             // the last tick that wrote the heartbeat (§7.14)
}
interface PushTest {
  id: string                                       // 'tst_<ulid>'
  pushCampaignId: string; platform: 'ios' | 'android'
  status: 'queued' | 'sent' | 'not_sent' | 'unknown'
  requestedAt: string; requestedBy: string; finishedAt?: string
}
```

`POST /push-campaigns` と `/duplicate` は `201` を答える。`scheduled` か `sending` のプッシュ通知の予定の項目は、この API を通してそのプッシュ通知を読むたびに、§15.3 の `LIVE` の項目と同じように直す。どの操作も `push.<action>` として監査ログに記録する。

**セグメントとイベント名**

| メソッド | パス | 権限 | リクエスト → 応答 |
|---|---|---|---|
| `GET` | `/segments?q=` | `segment:read` | → `Page<Segment>`、名前の順。`q` は名前に、ASCII で大文字小文字を区別せずに一致し、ページに分ける前に絞り込む |
| `POST` | `/segments` | `segment:write` | `{ name, description?, rule }` → `{ segment }` |
| `GET` | `/segments/:id` | `segment:read` | → `{ segment: Segment; usedBy: SegmentUsage[] }` |
| `PUT` | `/segments/:id` | `segment:write` | `{ name, description?, rule, version }` → `{ segment }` |
| `DELETE` | `/segments/:id?version=` | `segment:write` | → `204` |
| `GET` | `/event-names` | `segment:read` | → `{ items: EventName[] }` |
| `DELETE` | `/event-names/:name` | `segment:write` | → `204`。参照されていれば `409 segment_in_use` |

```ts
interface SegmentUsage { campaignId: string; name: string; status: Campaign['status']; working: boolean; live: boolean; liveRuleDiffers: boolean }
interface EventName { name: string; source: 'referenced' | 'server' | 'observed'; firstSeenAt: string }
```

**分析・フィード・プロフィール**

| メソッド | パス | 権限 | リクエスト → 応答 |
|---|---|---|---|
| `GET` | `/analytics/overview?from=&to=` | `analytics:read` | → `OverviewResponse` |
| `GET` | `/analytics/campaigns` | `analytics:read` | → `Page<CampaignReportRow>`: 公開セットにあるお知らせ、優先度の順 |
| `GET` | `/analytics/campaigns/:id?revision=&from=&to=&format=` | `analytics:read` | → `CampaignReport`、`format=csv` なら CSV。`revision` の既定はいちばん新しいもの。不明なお知らせや、一度も公開していないリビジョンは `404` |
| `POST` | `/feed/watch` | `event:read` | → `{ until: string }` |
| `GET` | `/feed?type=&name=` | `event:read` | → `Page<StoredEvent>`、新しい順、直近 24 時間 |
| `POST` | `/profiles/lookup` | `profile:read` | `{ subject: Subject }` → `ProfileLookupResponse`。不明なら `404` |
| `POST` | `/profiles/events` | `profile:read` | `{ handle, limit?, cursor? }` → `Page<StoredEvent>` |
| `POST` | `/profiles/export` | `profile:export` (reauth) | `{ handle, cursor? }` → `ProfileExportPage` |
| `POST` | `/profiles/erase` | `profile:erase` (reauth) | `{ handle, cursor? }` → `{ done: boolean; cursor: string \| null; erased: number }` |

```ts
interface ArmCounters {
  exposures: number; impressions: number; clicks: number; dismissals: number
  conversions: number; exposedProfiles: number; clickedProfiles: number
}
interface Rate { value: number; low: number; high: number }      // 95 % Wilson interval
interface OverviewResponse {
  from: string; to: string; timezone: string                      // from, to: 'yyyy-mm-dd' as in the query; day: 'yyyymmdd'
  days: { day: string; events: number; activeProfiles: number; newProfiles: number; sessions: number; byEvent: Record<string, number> }[]
  topCustomEvents: { name: string; count: number }[]              // ≤ 20, over the range
}
interface CampaignReportRow {
  campaignId: string; name: string; status: Campaign['status']; revision: number; startedAt: string
  variants: ArmCounters; holdout: ArmCounters                     // revision to date
  holdoutBasisPoints: number                                      // share of the holdout in the live experiment revision (§7.7)
}
interface CampaignReport {
  campaignId: string; name: string
  revisions: RevisionInfo[]
  revision: number
  metric: 'conversion' | 'click'
  baseline: string | null                                         // arm id
  arms: {
    arm: string; name: string; kind: 'variant' | 'holdout'; allocation: number
    totals: ArmCounters                                           // revision to date
    clickRate: Rate | null; conversionRate: Rate | null
    lift: number | null; pValue: number | null; significant: boolean
  }[]
  daily: { day: string; arms: Record<string, ArmCounters> }[]     // limited to from..to
}
interface ProfileLookupResponse {
  handle: string                                                  // opaque, valid for 15 minutes
  profile: Profile
  linked: boolean                                                 // the visitor id given is linked to this identified profile
  devices: { visitorId: string; linkedAt: string; merged: boolean }[]   // ≤ 20
  moreDevices: boolean
  segments: { id: string; name: string; matches: boolean }[]
  campaigns: { campaignId: string; name: string; state: CampaignState }[]
}
interface ProfileExportPage {
  profile?: Profile; devices?: ProfileLookupResponse['devices']
  pushDevices?: { platform: 'ios' | 'android'; registeredAt: string; expiresAt: string }[]   // never the token
  events: StoredEvent[]; nextCursor: string | null
}
```

- 訪問者 ID とユーザー ID はリクエストボディの中だけで運び、URL には決して入れない。そのためアクセスログに残ることはない(`PRIV-02`)。`handle` は、プロフィール ID を指す、認証付きで暗号化した参照で、検索を行ったセッションに結び付いており、保存を必要としない(`h1.` + ランダムな 96 ビットのナンスと、それに続く、正規化 JSON `{ e: <expiry, epoch ms>, p: <profile id> }` に対する `K_handle` での AES-256-GCM の結果を base64url にしたもの)。期限切れや無効なハンドル、または別のセッションが使ったハンドルは `400 validation_failed` である。`/profiles/events`、`/profiles/export`、`/profiles/erase` のカーソルは `K_handle` で暗号化・認証し、プロフィール、エンドポイント、検索で得たハンドルに結び付ける。そのため、カーソルはそのハンドルの期限とともに使えなくなり、新しい検索は最初から始まる。それ以外のカーソルは `400 validation_failed` である。
- `/profiles/events` や `/profiles/export` の 1 ページが調べる保存済みのドキュメントは、プロフィールの端末がいくつあっても多くても 2,000 個である(§12.1): §11.4 の順で、多くても 100 個の端末の区画のまとまりを 1 つ読み、そのカーソルはそのまとまりの中で続き、その後次のまとまりに進む。そのため取りこぼすイベントはない。カーソルは、そのまとまりの最初と最後の端末を覚えておく。続きのページはちょうどその範囲の端末の記録を読み、次のまとまりはその最後の端末の後から始まる。そのため、ページの間に端末の記録が足されたり消されたりしても、イベントが重なったり抜けたりしない。その範囲の中に足された端末の記録によって、まとまりが 100 個の端末の区画より大きくなる場合、呼び出しは `409 version_conflict` を返し、読む側は新しい検索からやり直す。
- **消去** は再開できるページ単位で、次の順に行い、どの手順も何度行っても結果が変わらない: (1) 端末のレコードごとに — §11.4 の履歴の決まりが選ぶ、その訪問者の区画のイベント、次にその訪問者のプッシュの端末とそのトークンの索引の項目(§7.12)、次にリンク `PROFILE#v:<visitorId>` がまだこのプロフィールを指していればそのリンク、次に端末のレコードそのもの。匿名のプロフィール自身のプッシュの端末は手順 2 の前に消す。(2) プロフィール自身の区画のイベント。(3) 最後にプロフィールのドキュメント。`done` が真になるのは手順 3 の後だけで、`cursor` が `null` になるのはちょうど `done` が真のときである。プロフィールを最後に消すので、中断した消去は新しい検索でまた見つかる。新しいハンドルでの呼び出しは手順 1 から始め、すでに消えたものは飛ばす。匿名のプロフィールは手順 2 と 3 を使う。検索の後でそのドキュメントがリンクになっていた場合、リンクは残す。統合したデータはいまや識別済みのプロフィールのもので、それは新しい検索で見つかるからである。解析できないイベントのドキュメントは、それに出会った手順で消す。手順 1 のリンクが 5 回の条件付きの削除の後もまだそのプロフィールを指している場合、呼び出しは先に進まずに `503` で答える。
- 消去で集計は変わらない: 集計は識別子を含まない。ライブフィードのコピーは 24 時間以内に期限切れになる。消去したデータは、そのバックエンドの復元可能期間が過ぎるまで、データベースのポイントインタイムリカバリー(過去の任意の時点への復元)から戻せる。README はクラウドごとにその期間を示す。
- 書き出しが有効なとき、消去のうちイベントを消す各段階は、先に §11.7 の消去の記録を書き、書き出しワーカーは、消去したプロフィールの行を以後のすべてのファイルから除く。すでに書き出した行は、書き出し用のストアのライフサイクルのルールが削除するまで、つまりそのファイルを書いてから `AYUMI_EXPORT_RETENTION_DAYS` 日(ルールは非同期に動くので、多くて約 1 日遅れる)残る。書き出しの写しのドキュメントは、その時間の終わりから 72 時間で期限が切れるまで、仮名化した形でそれを持つ。消去の記録は鍵付きの値だけを持ち、イベントの保持期間(少なくとも 4 日)で期限が切れる。運用者がほかの場所に取り込んだ写しは、運用者が消去の行を使って消す。消去の記録は書き出しが無効な間も書く(§11.7)。書き出しが無効な間に行った消去は、それより前に書いたファイルにも、ほかの場所に取り込んだ写しにも届かない。書き出しが有効なとき、コンソールの消去の確認はその日数を示す。コンソールが書き出しの状態を読めないときは、書き出した行がストアに削除されるまで残りうることを示す。

**運用者・API キー・監査・設定・インポート / エクスポート**

| メソッド | パス | 権限 | リクエスト → 応答 |
|---|---|---|---|
| `GET` | `/operators` | `operator:read` | → `{ items: Operator[] }` |
| `POST` | `/operators/invitations` | `operator:manage` (reauth) | `{ email, role, displayName? }` → `{ operator: Operator; token: string; expiresAt: string }` |
| `DELETE` | `/operators/:id/invitation` | `operator:manage` | → `204`。まだ `invited` の運用者を取り除く |
| `PATCH` | `/operators/:id` | `operator:manage` (reauth) | `{ role?, status?: "active" \| "disabled", version }` → `{ operator }`。`status` がすでに現在の値なら `409 invalid_state` |
| `POST` | `/operators/:id/reset-credentials` | `operator:manage` (reauth) | → `{ token: string; expiresAt: string }` |
| `GET` | `/api-keys` | `apikey:manage` | → `{ items: ApiKey[] }` |
| `POST` | `/api-keys` | `apikey:manage` (reauth) | `{ name, scopes, expiresInDays }` → `{ apiKey: ApiKey; secret: string }` |
| `DELETE` | `/api-keys/:id` | `apikey:manage` | → `204`(取り消す) |
| `GET` | `/audit-logs?action=&actor=` | `audit:read` | → `Page<AuditEntry>`、新しい順 |
| `GET` | `/audit-logs/verify?fromSeq=&limit=` | `audit:read` | → `AuditVerification`(`SEC-75`) |
| `GET` | `/settings` | `settings:read` | → `SettingsResponse` |
| `GET` | `/installation` | `settings:read` | → `InstallationStatus` |
| `POST` | `/export` | `campaign:read` + `segment:read` | `{ campaignIds: string[] }`(1–50) → `ImportBundle` |
| `POST` | `/import?dryRun=` | `campaign:write` + `segment:write` | `ImportBundle` → `ImportResult` |

```ts
type Cloud = 'aws' | 'gcp' | 'azure' | 'local'
interface SettingsResponse {
  environment: string; kind: EnvKind; cloud: Cloud; region?: string; version: string
  publicUrl: string; timezone: string; storage: string
  mfa: 'required' | 'optional'; approval: 'required' | 'off'
  identityVerification: 'required' | 'unverified'; edge: 'required' | 'none'; liveFeed: 'on' | 'off'
  retention: { eventDays: number; profileDays: number }
  allowedOrigins: string[]; assetOrigins: string[]; linkSchemes: string[]; allowHttpLinks: boolean
  piiKeys: string[]; piiPlainKeys: string[]; urlQueryAllowlist: string[]; urlPathRedact: string[]
  clientKeys: Partial<Record<Platform, string>>
  webClient: { version: string; url: string; integrity: string; aliasUrl: string }   // from the build manifest (§14.3)
  push: { configured: boolean; projectId?: string; credentials?: 'gcp' | 'aws' | 'azure'
          tickMinutes: number; dailyLimit: number; maxDevices: number }
}
interface InstallationStatus {
  platforms: Partial<Record<Platform, {
    lastAcceptedAt?: string; clientVersion?: string
    lastRejectedAt?: string; lastRejectionReason?: string
  }>>
  firstCampaignPublished: boolean
}
interface ImportBundle {
  format: 'ayumi-import'
  version: 1
  generatedAt: string
  segments: { ref: string; name: string; description?: string; rule: RuleGroup }[]          // ≤ 100
  campaigns: Omit<CampaignInput, 'version'>[]                                               // ≤ 50
}
interface ImportResult {
  dryRun: boolean
  segments: { ref: string; name: string; action: 'create' | 'reuse'; id?: string }[]
  campaigns: { name: string; id?: string; sanitization: SanitizationReport[]; problems: { path: string; message: string }[] }[]
}
```

- `/settings` がシークレットを返すことは決してない。招待とリセットのトークンは一度だけ返す。招待とリセットはメール配信の対象外なので、発行した人がリンク `<public URL>/admin/#/redeem?token=…` を、自分で選んだ手段で相手に渡す。トークンは URL のフラグメントに入っていて、URL の一部としてサーバーに送られることはない。コンソールはトークンをメモリの中だけに持ち、ロケーションを置き換えるので、トークンはアドレスバーと履歴から消える。再読み込みにはもう一度リンクが要る。
- `reset-credentials` は、`active` でない運用者については `409 invalid_state` で答える。リセットを発行すると、対象のセッションは終わる(§10.2)。古いパスワードは、リセットが使われるまで使える。招待やリセットを使ったときに何が変わるかは `SEC-07` で定める。`displayName` を受け付けるのは招待のときだけである(リセットでは `400 validation_failed`)。無効・期限切れ・置き換え済み・使用済みのトークンは、`inspect` でも `redeem` でも `404 not_found` である。
- 文字列にした `ImportBundle` は多くても 4 MiB である。選んだお知らせがそれを超える場合、`POST /export` は `409 limit_exceeded` で答え、詳細 `{ path: "campaignIds", message: "<n>" }` を 1 つ付ける。`<n>` は(リクエストの順で)収まるお知らせの数である。コンソールはその場合、複数のバンドルに分けてエクスポートする。選んだお知らせがもう存在しないセグメントを参照していると、エクスポートは `409 invalid_state` になり、`details` にそのお知らせの番号を入れる。参照を落とすことは決してない。除外するセグメントを落とすと、対象が広がってしまうからである。
- **インポートのバンドル**(`ayumi-cx migrate` も作る)。バンドルの中では、`targeting.segments` のセグメントの一覧は ID の代わりに `ref` の値を持つ。`ref` は空白を含まない 1–128 文字の表示可能な ASCII 文字である。インポートは新しい `draft` のお知らせと新しいセグメントを作る。同じ名前のセグメントがすでにあれば、変えずにそれを使う。インポートで公開されるものは何もない。`dryRun=true` では何も書き込まず、結果に何が起きるかを示す。`problems` のあるお知らせは作らず、それ以外は作る。セグメント 200 個またはお知らせ 500 個を超えることになるインポートは `409 limit_exceeded` で、何も書き込まない。バンドルは画像のファイルを運ばない: 内容は、アップロードした画像を URL で指す。バンドルを作った環境では、その URL はそのまま使える。公開のオリジンが違う環境では、サニタイザーがそれを取り除き、結果はほかの取り除きと同じように報告する。同じファイルをその環境にアップロードして挿入し直せば、また表示される。公開のオリジンは同じだが画像が保存されていない環境(作り直した環境)では、バンドルをインポートする前に画像をアップロードしておく必要がある。保存済みでない画像の名前を挙げている内容は拒否するためである(§7.9)。

### 12.5 サーバー間のセグメントの照合(API キー、スコープ `segment:match`)

`POST /v1/server/segments/match` に `Authorization: Bearer ayk_…` を付けて呼ぶ。

```ts
interface SegmentMatchRequest {
  segments: string[]                      // 重複のないセグメント ID を 1–10 個
  subjects: Subject[]                     // 1–100 件(§12.3)
}
interface SegmentMatchResponse { results: SegmentMatch[] }   // 対象 1 件につき 1 つ、リクエストと同じ順
interface SegmentMatch {
  known: boolean                          // 対象にプロフィールがないとき false
  matched: string[]                       // 求めたセグメントのうちルールが成り立つもの、リクエストと同じ順
}
```

アプリケーションのバックエンドが、自分の利用者のうち誰がどのセグメントに属するかを尋ね、答えをもとに自分で動く。たとえば自前の配信手段で通知する。Ayumi はリクエストに答えるだけで、ほかのどのホストにも何も送らない(P1)。Ayumi 自身が送るプッシュ通知はプッシュ通知(§7.12)の仕組みで送る。このエンドポイントは何も送らない。

- 各セグメントは **現在の** ルール(§6.3)と `ctx = { now, timezone, outsideVisit: true }`(§6.2)で評価する。評価できないルールは誰にも一致しない。求めた ID が環境のセグメントでないときは `400 validation_failed` で、該当する ID ごとに詳細を 1 つ返す(`path: "segments.<index>"`)。何も評価しない。
- 対象は、プロフィールのほかの読み取りと同じように解決する(§5.3)。リンクされた訪問者には、そのユーザーのプロフィールで答える。プロフィールのない対象には `known: false` と一致なしで答え、空のプロフィールに対してルールを評価することはしない。有効でないユーザー ID(§3.2)は `400 validation_failed`。
- レスポンスは識別子を繰り返さない。答えと対象を結び付けるのは `results` の中の位置である。未知のフィールドは `400 validation_failed` で拒否する。
- 訪問者のリンクの解決にともなうもの(§5.3)を除き、このリクエストは何も書き込まない。プロフィールもイベントもカウンターも作らず、変えない。リクエストごとに監査ログへ書くこともしない。全ユーザーに対する夜間の実行があると、大事な記録が埋もれるためである。キーの作成は記録され(`SEC-70`)、使われていることは `lastUsedDay` で分かる。
- 上限: API キーを調べる前に §12.2 のアドレスごとのリクエストの制限をかける。そのあと、キーごとのトークンバケットで **対象の数** を数える。バースト 2,000、補充は毎秒 200。
- 決定のキャッシュが温まっているときのストレージの予算: 求めたセグメント 1 つにつき読み取り 1 回、ユーザーの対象 1 件につき最大 1 回、訪問者の対象 1 件につき最大 2 回。2 回以上現れる対象は 1 回だけ読む。
- 答えを受けて何をしたかを計測するには、バックエンドが §12.3 でカスタムイベントを報告する(たとえば通知を送ったことを表すもの)。そうすれば、最近通知した人をセグメントから外したり、お知らせの目標でその後の行動を数えたりできる。

---

### 12.6 利用者向けメール配信

配信は任意である。送信元アドレス、クラウドに対応する経路、UTC 暦月の宛先数上限を運用者が設定する。AWS は SES、Azure は Communication Services Email、Google Cloud は固定した SMTP リレーを使用する。設定と認証情報は運用者が管理し、受信者やお知らせが接続先を指定することはできない。

自社バックエンドは専用スコープ `email:write` で `POST /v1/server/email/contacts` を呼び、確認済みのユーザー ID、メールアドレス、同意状態、記録日時を渡す。対象は保存済みの識別済みプロフィールに限る。宛先は分析属性から分離し、プロフィールに結び付けて暗号化する。宛先の書き出しと削除にはプロフィールと同じ権限が必要である。解除または恒久的な宛先エラーは送信を停止する。古い登録の再送で再開しない。

管理者画面では送信元を確認し、対象（同意済み全員またはセグメント）、件名、プレーンテキスト本文を指定して下書きを作成する。公開権限と再認証で配信を承認する。二者承認が有効なら作成者以外が承認する。承認時に対象セグメントの条件を固定する。送信処理は配信直前に対象と同意を確認し、宛先ごとの重複防止記録と環境全体の月間枠を確保してから、解除リンクを含む1通を送信する。送信結果が不明な宛先には自動再送しない。送信サービスによる受付と受信箱への到着は区別する。

宛先と逆引きの索引は、登録時点のプロフィールの保存期限で失効する。再登録には新たな同意の記録が要る。同じ記録日時では恒久的な拒否を解除より優先する。送信受付後のバウンスや苦情はバックエンドから `rejected` として登録する。受付済みは配信サービスが要求を受け取ったことを示す。

| API | 権限 | 操作 |
| --- | --- | --- |
| `POST /v1/server/email/contacts` | `email:write` | `{userId,address,status,observedAt}` を登録。状態は `subscribed`、`unsubscribed`、`rejected` のいずれか。 |
| `GET /v1/admin/email` | `campaign:read` | 送信元、月間上限、メール一覧と配信結果をページ単位で取得。 |
| `POST /v1/admin/email` | `campaign:write` | 下書き `{subject,body,segmentId}` を保存。セグメントが null の場合は同意者全員が対象。 |
| `POST /v1/admin/email/:id/approve` | `campaign:publish` と直近の認証 | 保存済みの下書きの配信を承認。 |
| `POST /v1/email/unsubscribe` | 暗号化した解除トークンの保有者 | 確認後に `{token}` を送る。リンクを開いただけでは解除しない。 |

## 13. 管理コンソール

API と同じオリジンの `/admin/` の下で配信するシングルページアプリケーションで、ハッシュによるルーティングを使う(普通のオブジェクトストレージからでも動く)。画面の言語は英語と日本語で、ブラウザの言語から選び、手動で切り替えることもでき、その選択は端末に記憶する。テーマ(明るい・暗い)も手動で選べ、同じく記憶する(§13.1)。対応するブラウザは、Chrome、Edge、Firefox、Safari の現在とひとつ前のメジャーバージョンである。

| 領域 | 要件 |
|---|---|
| **外枠** | 上の帯(`banner` の領域)は、サインインを含むすべての画面に **環境のバッジ** を表示する: `/meta` から得た環境の名前とその種別を、テキストで書き、種別で色を付ける(`production` 赤、`staging` 琥珀色、`test` 紫、`development` 青)。ナビゲーションは、運用者が開ける領域だけを表示する。言語、テーマ、ナビゲーションの折りたたみ、サインアウトはアカウントメニューにあり、コンソールは探して実行するダイアログも備える(§13.1)。二人承認が `solo` か `off` の間、本人確認が `unverified` の間、二要素認証が `optional` の間は、常時の通知を表示する。通知は常に文として見え、置き場所と形は §13.1 に従う。操作のないセッションは通知を出してサインアウトする: セッションの `expiresAt` を過ぎたら、コンソールはバックグラウンドのリクエストで `GET /auth/session` を確かめ、`401` ならサインアウトする。タイマーで行うリクエストは `X-Ayumi-Background: 1` を持つ(`SEC-04`)。API が `403 address_not_allowed` で答えたとき(`SEC-26`)、コンソールはサインインやページの代わりに、今のネットワークからは使えないこと、許可するアドレスは環境の設定の一部であることを伝える。 |
| **サインイン** | メールアドレスとパスワード。`singleSignOn` が `on` の間は、会社のアカウントでサインインするボタン(§13.1)。パスキーまたはコードによる二要素認証の段階(§13.1)。パスキーまたは認証アプリによる強制の登録(認証アプリでは、コンソール自身のエンコーダーで描いた QR コードと、手で入力するためのシークレットを示す)と、その後のリカバリーコードの一度だけの表示。招待やリセットのリンクの使用。サインインのボタンはいつでも押せる(§13.1)。リセットや招待の後の最初のサインインでは、資格情報を発行した人を表示する。 |
| **ダッシュボード** | 日付の範囲(集計のタイムゾーンと合わせて言葉で書く)と、前の期間との比較(任意)。日ごとのイベント、セッション、新しいプロフィールを、測るものを切り替える 1 つのグラフで示し、アクティブなプロフィールは新しいプロフィールと並べて示す。よく使われるカスタムイベント。公開中のお知らせの要約(露出、クリック率、コンバージョン率、ホールドアウトとの差。§13.1)。始め方のチェックリスト(クライアントを導入する → 最初のイベントが届く → お知らせを作る → 公開する)を、最初のお知らせを公開するまで、`settings:read` を持つ運用者に表示し、選んだ範囲にイベントが 1 件もない間は画面の主役にする。これは `GET /installation` から組み立てる: どれかのプラットフォームに最後に受け付けた、または拒否したリクエストがあればクライアントは導入済み、どれかのプラットフォームに最後に受け付けたリクエストがあれば最初のイベントは到着済み、`GET /campaigns` が 1 つ返すか `firstCampaignPublished` が真ならお知らせは作成済み、`firstCampaignPublished` が真なら最後の段階は完了とする。 |
| **お知らせ** | 状態のタブと名前の絞り込みがあり、行ごとの数字と、1 件の要約を出す横のパネルを備えた一覧(§13.1)。編集画面の区分: 基本(名前、説明、優先度、共存)、対象(プラットフォーム、対象の種類、端末の種類、セグメント、その場で書くルールの編集、ページ / 画面のルール)、トリガーと頻度、スケジュール、バリアント(結果のホールドアウトの割合を常に示す配分の操作。バリアントごとの HTML と CSS の編集画面と **ライブプレビュー**、レイアウトのオプション、アクセシブルな名前、テンプレート、アップロードした画像の挿入)、ゴール。操作は §7.9 に従う: 運用者の権限が許さない操作は表示しない。お知らせの状態や承認の決まりで止められている操作は、説明を付けて無効にする。サニタイズの結果と警告は、その場に表示する。レビュー中のお知らせは読み取り専用で、公開スナップショットと違う区分すべてに印を付ける。公開の前に、公開で何が起きるかを示し、公開できたあとは公開中であることを伝える(§13.1)。ダイアログ: コードを入力してプレビュー用の端末をペアリングする。ある訪問者がお知らせを受け取る、または受け取らない理由を説明する。バンドルをインポート・エクスポートする(インポートは、何かを作る前に試行の結果を表示する)。 |
| **ライブプレビュー** | Core の `renderPreviewDocument` — クライアントが使うのと同じサニタイザー、フレーム、レイアウトの決まり — を、スクリプトを実行しない `<iframe sandbox>` の中に、デスクトップとモバイルの幅で、テンプレート変数に見本の値を入れて描画する。環境自身のオリジンの画像は、アップロードした画像を含めて表示される。 |
| **画像** | `campaign:read` を持つ運用者に表示する。上限に対する使用量(画像の数と合計の大きさ)。新しい順の一覧。画像ごとに、その画像自身の URL から読み込んだサムネイル、名前、種類、ピクセルの大きさ、バイト数、アップロードした人と日時、URL をコピーする操作を示す。`stored` でない画像は、終わっていないものとして印を付け、サムネイルなしで示す。`campaign:write` があれば: ラベルの付いたファイルの入力欄でファイルを選んでアップロードする — コンソールは送る前にファイルを確かめ、拒否されたときは理由を平易な言葉で説明する(対応していない種類のファイル、壊れたファイル、ピクセル数が多すぎる、GPS の項目を含む、上限に達した)。入力欄の横で、アップロードした画像は、保存された時点から、そのアドレスを知っている人なら誰でも取得できること、カメラの機種や時刻などの情報はファイルに残ることを伝える(`PRIV-14`)。削除は確認の後に行い、確認は、写しがどれだけ長く残りうるかを伝える(§8.8)。API が `409 image_in_use` で答えたときは、その画像の名前をまだ挙げているお知らせを並べ、`campaign:archive` も持つ運用者には、直近の認証の後でそれでも削除する操作を出し、メッセージからその画像がなくなるお知らせを示す。`limits.maxTotalBytes` が 0 の間は、アップロードの操作を出さない。お知らせの編集画面は、`stored` の画像の一覧をダイアログで開く。画像を選ぶと、HTML の編集画面のカーソルの位置に、その画像の URL、運用者が入力した代替テキスト(既定は空)、画像の `width` と `height` を持つ `<img>` 要素を挿入する。 |
| **お知らせのレポート** | リビジョンの選択。§11.2 の指標を載せたアームごとの表(概数であることを示す)。日次のグラフ。CSV のダウンロード。 |
| **プッシュ通知** | `MetaResponse.push` が `on` の間、`campaign:read` を持つ運用者に表示する。状態のタブと名前の絞り込みを持つ一覧で、時刻はレポートの時間帯で示し、プラットフォーム、送れた数、開いた数を示す。編集画面の区画: 基本、送る相手(プラットフォーム、相手の種類、セグメント。通知を許可していて最近 60 日の間にアプリを開いた端末だけが受け取るという文を添える)、文面(タイトル、本文、任意のリンク。携帯電話がふつう切るところで文を切る、特定の製品に似せない通知の見本を示し、実際の見え方は端末によって変わると伝える)、時期(承認されたらすぐ、またはレポートの時間帯でのローカルの日付と時刻。その時刻から `tickMinutes` 分以内に送り始めるという文を添える)、文で書いた回数の上限。§7.12 の問題はふつうの言葉で説明し、その中で、メールアドレスとカード番号は通知の文面が Google と Apple のサーバーを通るため入れられないことを伝える。操作はお知らせの編集画面のやり方で §7.13 に従う。`approve` か `publish` の前に、コンソールは時刻と、選んだプラットフォームの登録済みの端末の数(`registeredDevices` から)を示し、送った通知は取り消せないと伝え、登録済みの端末が今日の 1 日の上限の残りより多いときは、送り終わるのが翌日以降になることがあると伝える。`stop` では、まだ届いていない端末には送らないと伝える。`draft` と `in_review` では、`campaign:publish` を持つ運用者に、1 つの訪問者 ID へのテスト送信を示し、承認を経ずにその端末だけに届くことを伝え、直近 24 時間のテスト送信をその結果とともに、それぞれテストであるとわかる印を付けて並べる。レポート: プラットフォームごとと合計の、§7.15 のカウンターをふつうの名前で示し、開封率とその区間、日ごとの開封、失敗の理由を言葉で示し、§4.4 が当てはまるところは概数であると示す。設定の画面は、プッシュ通知が使えるかどうか、Firebase のプロジェクト ID、Google へは鍵のファイルを使わずクラウドの ID で認証すること、`maxDevices` に対する登録済みの端末、1 日の上限に対する今日調べた端末、最後の動作の記録の時刻(2 時間より古いときは注意を添える)、アプリのプラットフォームごとの `setPushToken` と `pushOpened` の短いコード片を示す。 |
| **セグメント** | 名前の絞り込み(入力が止まって 250 ms 後に効く。§12.4 の `q`)のある一覧と、§6 のすべての種類の条件を扱えるルールの編集画面(イベント名の登録簿から候補を出す)。そのセグメントがどこで使われているか、どの公開中のお知らせがまだ前のルールで動いているか。対象の人数の見積もりはない: プロフィールを走査するものは何もないからである。 |
| **ライブイベント** | 種類と名前で絞り込めるライブイベントの一覧(§11.3 のライブフィード)。画面が開いている間だけ集める抜き出しであることを示す。一時停止でき、行を開くとイベント全体を横のパネルに出す(§13.1)。 |
| **プロフィール** | 訪問者 ID またはユーザー ID での検索。属性(仮名化した値はそうとわかるように表示する)、カウンター、端末、セグメントの所属、お知らせの状態、履歴。書き出しと消去(結果を明示し、語の入力を求める確認付き)。 |
| **チーム** | 状態とロール付きの運用者。招待(リンクは一度だけ表示する)、ロールの変更、無効化、資格情報のリセット。各運用者の資格情報を誰が発行したか。 |
| **API キー** | 作成(シークレットは一度だけ表示し、有効期限は必須)、一覧、取り消し。 |
| **監査ログ** | 絞り込める一覧と、チェーンを検証する操作。成功しなかった記録だけに絞ると、結果が `failure` のものと `denied` のものの両方を出す。 |
| **設定** | 読み取り専用の、実際に効いている設定。プラットフォームごとのクライアントキーと、`Client` ごとの、そのままコピーできる導入用のコード片(文面は Core の `installationSnippet` から、§14.9。Flutter のコード片は iOS と Android のキーを持つ)。導入状況(§11.5)。イベント名の登録簿。Web のコード片は、`/settings` から得たバージョン付きのファイルと integrity の値を使う。設定を開くたび、および求められたときに、コンソールはそのファイルがコンソール自身のオリジンにあれば(多くても 4 MiB)取得し、ブラウザでその SHA-384 を計算し、違っていれば警告を出す。取得できないファイルは「未確認」と表示し、一致したとは決して表示しない。読み取り専用の節に §11.7 の書き出しの状態を示す: 書き出しを設定しているか、ストア、書き出し済みの時間、遅れと欠けた範囲、ファイルの保持期間、自由な文字列の項目は記録したとおりに書き出すこと。 |
| **アカウント** | パスワードの変更、二要素認証 — パスキー(一覧・追加・削除)と認証アプリ(設定・置き換え・取り除き) — とリカバリーコードの管理、自分のセッションの一覧と取り消し。再認証では、パスワードと、二要素認証を登録している間はパスキーかコードを求める。 |

コンソールは、他のオリジンから資源を読み込んではならず(**MUST NOT**)、料金や商用サポートの情報を含んではならず(**MUST NOT**)、キーボードだけで操作できなければならない(**MUST**)。

### 13.1 外枠、一覧、編集画面のふるまい

この節は、コンソールが運用者に約束することを定める。見た目(色、余白、形、アイコン、配置)は、下の規則がそれに依存する場合を除き、この仕様の対象ではない。

**端末に記憶するもの。** コンソールは、自分のオリジンの `localStorage` に、次の選択だけを記憶する: 言語(`ayumi.admin.language`)、テーマ(`ayumi.admin.theme`、`light` か `dark`。エントリがなければ「システムに合わせる」)、畳んだナビゲーション(`ayumi.admin.nav`、`collapsed`。エントリがなければ開いた状態)。これらは運用者、環境、訪問者のいずれについても何も含まず、サーバーには送らない。例外は次の 1 つだけである。運用者が、自分の資格情報を誰が発行したかを読んだあと(§13 のサインイン)、同じ通知をその端末で繰り返さないために、コンソールは `ayumi-admin:issuer-acknowledged` を保つ。これは `<運用者の ID>@<発行の時刻>` の形の項目を多くても 20 件並べたもので、運用者の識別子と、資格情報の発行の時刻だけを持ち、サーバーには送らず、読めないときは無視する。読めない値や、挙げたもの以外の値は無視する。コンソールは他のオリジンからスクリプトを読み込まず、インラインスクリプトも使わない(`SEC-56`)。テーマは、最初の画面を描く前に、コンソール自身のコードが当てる。

- **テーマ。** 運用者は、アカウントメニューで「システムに合わせる」(既定)、「明るい」、「暗い」を選ぶ。選択は、サインインを含むすべての画面にすぐ適用する。「システムに合わせる」の間、コンソールは `prefers-color-scheme` の変化に従う。
- **ナビゲーション。** 運用者は、アカウントメニューからナビゲーションをアイコンだけに畳める。コンソールが自分で畳む場合(編集画面、狭い画面)は記憶しない。畳んだ項目は、名前をアクセシブルな名前とツールチップとして持つ。768 CSS ピクセル未満では、ナビゲーションは上の帯のボタンで開く引き出しになる。領域は群(概要、訪問者、管理)にまとめ、運用者が開ける領域のない群は表示しない。
- **アカウントメニュー。** メニューは運用者の名前を名前に持ち、表示名、メールアドレス、環境の名前の全文、言語の選択(ラベル付きの `<select>`)、テーマ、ナビゲーションの折りたたみ、アカウントのページ、サインアウトを収める。Enter か Space で開き、矢印キーで動き、Escape で閉じて、開いたボタンにフォーカスを戻す。

**常時の通知。** 常時の通知の文は、該当する間は必ず見えなければならない(**MUST**)。件数だけ、色だけ、ツールチップだけでは §13 を満たさない。通知は、ナビゲーションが開いている間はその下に、畳まれている間(編集画面、幅 768〜1279 ピクセル)は上の帯に、768 ピクセル未満では上の帯のすぐ下に 1 行で、サインインの画面では入力欄の下に表示する。通知は閉じられてはならず(**MUST NOT**)、条件が続く間は残る。短くした言い方は、全文をアクセシブルな名前とツールチップにする場合に限って許す。収まらないときは、先頭の 2 件と、残りを全文で示す操作を出す。通知の元になる設定(承認、本人確認、第 2 要素)は環境の設定(§15)で決まり、コンソールからは変えられない。そのため通知は、運用者が開ける場合は実効値を示す読み取り専用の*設定*の画面へ案内し、開けない場合は文だけにする。承認の通知は、承認が `off` の間、公開の前の確認(§7.9)にも全文で繰り返す。

**探して実行する。** `Ctrl+K`(macOS では `⌘K`)か上の帯の欄を押すと、検索欄と一覧のダイアログが開く。一覧には、運用者が開けるページ、権限が許す操作(お知らせを作る、運用者を招待する、API キーを作る、言語やテーマを変える)、`campaign:read` があれば最近作った 3 件のお知らせ(`GET /campaigns?limit=3`。作った順の新しいものから返る。§12.4。ダイアログを最初に開いたとき、サインインにつき 1 回だけ要求する。サインアウトすると、ほかの読み込んだデータと一緒に捨てる)を出す。文字を打つと、名前に打った文字を含む項目(大文字小文字は区別しない)に絞り、残った項目の数か、一つもないことを、状態として読み上げに伝える。欄は `combobox`、一覧は `listbox` の役割を持ち、選んでいる項目は `aria-activedescendant` で示す。矢印キーで動き、Enter は(入力方式が文字を変換中でない限り)選んでいる項目を実行し、Escape はダイアログを閉じてフォーカスを戻す。運用者が使えない操作やページを一覧に出してはならない(**MUST NOT**)。ダイアログは、上のもの以外の要求を行わない。

**キー。** `Ctrl+S`(macOS では `⌘S`)は、お知らせとセグメントの編集画面で、保存ボタンとまったく同じに保存する。保存できないときは何も起きず、ブラウザー自身の保存ダイアログもそこでは開かない。操作の部品は `aria-keyshortcuts` で知らせる。コンソールは、1 文字のキーだけのショートカットを定義しない(上のキーの組み合わせだけを持つ)ので、文字を打つだけで操作が起きることはない。

**動き。** 移動、拡大縮小、繰り返しのアニメーションは、すべて `prefers-reduced-motion: no-preference` の中に置かなければならない(**MUST**)。動きを減らす設定のときは、何も動かず、大きさも変わらない。色と不透明度の変化は残し、回る表示は「読み込み中…」の文字に替え、終わった状態はすぐに示す。書かれていない情報をアニメーションだけで伝えてはならない。

**時刻。** 一覧やパネルの時刻は、いまからの近さで、運用者自身のタイムゾーンで書く: 1 時間以内は「n 分前」、同じ日は「n 時間前」、前の日は「昨日」と時刻、それより前は日付(今年でなければ年も)。未来の時刻は、正確な時刻で書く。正確な時刻は、`<time datetime>` 要素とツールチップに残し、同じタイムゾーンで、そのタイムゾーンの名前を添えて書く。2 つの書き方が同じ日と時刻を指すようにするためである。集計やスケジュールを表す時刻は、タイムゾーンを添えて書き、この形に縮めない。

**ダッシュボード。**

- 範囲は言葉で書く(最初の日、最後の日、日数、集計のタイムゾーン)。プリセット以外の範囲を選ぶと、日付の欄が 2 つ開く。
- 「前の期間と比べる」は任意である。オンのとき、コンソールは、ダッシュボードを開くたび、範囲を替えるたびに、同じ長さの前の範囲(最初の要求と同じく最大 93 日)で `GET /analytics/overview` をもう 1 回要求する。オフのときは、この要求を行わない。
- 3 つの測るもの(イベント、セッション、新しいプロフィール)は、1 つのグラフを切り替えるタブ(`tablist`、`tab`、`tabpanel`。矢印キーで動く)で示す。どのグラフにも、同じ値の表があり、キーボードで開ける。比較があるときは、各測るものに前の期間の値と、符号付きの割合の変化を示す。変化の向きは言葉でも書き、色だけで示さない。前の値が 0 のときは割合を示さない。今日(集計の途中の日)は、そうとわかる印を付ける。
- 公開中のお知らせの表は、`GET /analytics/campaigns`(`analytics:read`)の 1 回の要求から作る。その権限がなければ表示しない。露出は `variants.exposedProfiles`、クリック率は `variants.clickedProfiles / variants.exposedProfiles`、コンバージョン率は `variants.conversions / variants.exposedProfiles`(§11.2)で、いずれも概数であること、実験のリビジョン全体のプロフィール数であることを示す。率は、露出したプロフィールが 30 以上のときだけ示す。それ未満では、プロフィールの数を示し、率はまだ示さないことを書く。
- 「表示しない人との差」(ホールドアウトとの差)は、バリアントのコンバージョン率からホールドアウトのコンバージョン率を引いたパーセントポイントで、ホールドアウトの率を並べて示す。ホールドアウトの割合(同じ行の `holdoutBasisPoints`)が 0 を超え、ホールドアウトとバリアントの両方に露出したプロフィールが 100 以上あるときだけ示す(§11.2 の有意性の決まりの下限と同じ)。それ以外では、ホールドアウトがないこと、比べるのにあと何プロフィール要るか、まだ何も表示していないこと、どちらの群にもコンバージョンがまだないことを、言葉で書く。これは単なる差で、検定ではない: コンソールは、レポート(§11.2)以外で結果が有意であると書かない。その判断の場所はレポートである。
- 始め方のチェックリストは、いまの段階と次の操作を示し、済んだ段階に印を付け、最後の段階が済んだら消える。

**お知らせの一覧。**

- 状態はタブ(すべて、下書き、承認待ち、公開中、一時停止、アーカイブ済み)で選び、名前の絞り込みは、打つのをやめて 250 ms 後に適用する。絞り込みの欄のアクセシブルな名前は *Search by name* のままにする。「アーカイブ済み」(`archived`)以外の各タブには、コンソールが最後に受け取った件数(§12.4 の `counts`)を示し、まだ受け取っていないときは件数を示さない。「アーカイブ済み」のタブには件数を示さない。「すべて」のタブは、`archived` 以外の状態の件数の和(`status` のない一覧が返すお知らせ。§12.4)を示す。
- コンソールは件数の写しを 1 つだけ持ち、タブとナビゲーションで共有する。件数を求める(`counts=true`)のは、一覧を開いたときの一覧の最初の要求と、一覧・その横のパネル・そのダイアログで行ったライフサイクルの操作(提出、承認、公開、一時停止、アーカイブ、複製、作成、読み込み)のあと、または下に書くとおり件数を古いものとして印を付けたあとの一覧の最初の要求だけである。ナビゲーションは、下に書くとおり別に求める。タブの切り替え、名前の絞り込み、次のページの読み込みでは件数を求めず、タブは最後に受け取った件数を示し続ける。
- 行ごとに、名前(編集画面を開くリンク)、プラットフォームときっかけ、状態(言葉で)、バリアントとホールドアウトに分けた配分、対象になった人数(露出)とクリック率(数字と決まりはダッシュボードと同じ。一覧を開くときに行う `GET /analytics/campaigns` の 1 回の要求から、`campaignId` で行に合わせる。数字がないときは、空のセルにせず言葉で書く: まだ公開していない、まだ表示がない、読み込み中、読み込めなかった)、最終更新の時刻、§7.9 で限られる操作のメニュー(開く、レポート、複製、書き出し、アーカイブ)を示す。`position`(§12.4)があるときは、メッセージの出る位置も描く。
- まとめて書き出す行の選択は、チェックボックスである。*書き出し*と*選択を解除*を出す行は、1 行以上を選んでいる間だけ表示し、選んだ数を書く。
- 幅 1280 ピクセル以上では、行に、お知らせの名前を名前に持つボタンがあり、そのお知らせの要約を出す横のパネルを開閉する(`aria-expanded`、`aria-controls`)。開くと、お知らせごとに `GET /campaigns/:id` を 1 回だけ要求して、答えを再利用し、すでに行っている分析の要求の結果を示す。パネルの操作は、編集画面と同じ確認を通り、§7.9 で限られる。パネルは、最初の有効なバリアントを縮めた絵を出す。絵はライブプレビュー(§13)と同じ作りだが、背の高いメッセージを全体で見せるため、メッセージの箱の高さの上限を外す。絵は要約であり、クライアントが並べるとおりのメッセージは、編集画面のライブプレビューで見る。1280 ピクセル未満やタッチの画面では、横のパネルはなく、行を押すと編集画面が開く。
- 狭い画面(768 ピクセル未満)では、本物の `table` のまま、各行をカードとして示す。すべての操作の部品は、高さも幅も 44 CSS ピクセル以上にする。
- ナビゲーションの公開中の件数は、共有した件数の `counts.published` である。数は、ナビゲーションを開いている間(768 ピクセル未満では開いた引き出しの中)だけ出し、アイコンだけに畳んでいる間は出さない。コンソールは、ナビゲーションが最初に数を出すときに 1 回(すでに件数を受け取っているとき、またはお知らせの一覧が開いていて自分で求めるときを除く)、ナビゲーションのために `GET /campaigns?limit=1&counts=true` で件数を読む。編集画面で行ったライフサイクルの操作(提出、取り下げ、承認、差し戻し、公開、一時停止、アーカイブ、複製、作成)と、一覧や編集画面の操作がその間にお知らせが変わったために断られたときは、件数を古いものとして印を付けるだけで要求しない。一覧は次の要求で件数を求め、ナビゲーションは、一覧の外で次に数を出すときにもう 1 回求める。お知らせの内容を保存しただけでは件数を求めない。失敗した要求は繰り返さない。それ以外は、一覧が最後に受け取った件数を示す。タイマーは使わない。`campaign:read` があり、数がわかっているときだけ表示する。わからない間は、0 も含めて数を出さない。

**新しいお知らせ。** お知らせを作るときは、テンプレートのギャラリーから始める。テンプレートを選ぶと、最初のバリアントにそのテンプレートを入れた新しいお知らせの編集画面が開き、*空から始める*を選ぶと、テンプレートなしで編集画面が開く。運用者が保存するまで、何も保存しない。

**公開。** *公開*、またはお知らせを公開もする*承認*(§7.9。承認が 1 人の規則のときも含む)を選ぶと、確認(`alertdialog`。問いの文を名前に持つ)が開く。確認は、お知らせがどこへ出るか(環境のバッジ)、だれに、いつ、どの期間、バリアントとホールドアウトへの配分、ゴールと、確かめた結果(入力が正しいこと、サニタイズで取り除かれたものがないこと)を 1 か所に示す。承認が `off` のときは、レビューなしで公開されることも書く。公開したあともいつでも一時停止できることを伝える。どちらの操作でも、公開に成功したら、ダイアログ(`dialog`。トーストだけにしない)で、そのお知らせの名前を挙げて公開中であること、最初の表示が届くとレポートに数字が出ることを伝え、*一覧へ戻る*と*レポート*を示す。Escape や外側のクリックで閉じ、運用者は編集画面に残る。絵は 1 秒以内に 1 回だけ描き、動きを減らす設定のときは描き終えた状態で出す。公開できたことは、ダイアログを開くときに支援技術へ知らせる。

**編集画面。** 保存していない変更がある間、操作の帯(`Campaign actions`)はその数を書き、*公開*は無効で、その理由(「先に変更を保存してください。」)を常に見える形で書いて `aria-describedby` で結ぶ。操作の帯は 1 つだけである。誤りがあるまま保存すると、最初の誤りの欄へフォーカスを移す。プレビューは、最後の入力の 150 ms 後に描き直し、新しい文書の用意ができるまで前の文書を残す。768 ピクセル未満では、プレビューは画面全体に開き、スマートフォンの幅から始める。それより広い画面では、パソコンの幅から始める。区分の一覧で区分を選ぶと、編集の領域だけを動かし、状態と*保存*のある帯は見えたままにする。保存のあと、サーバーが取り除いたもの(§8)を書く: 取り除いたものがあれば、バリアントと欄ごとに並べた注意として、何も無ければ普通の 1 行で書く。コンソールは、編集画面を開いたとき(直前 5 秒以内にセッションを読んでいれば、または読んでいる最中なら読まない)と、承認や公開が API に `409 self_approval` または `409 approval_required` で断られたときに、セッション(`GET /auth/session`)を読み直す。承認の方式(§7.9)の変化が、すでに開いている画面にも届くようにするためである。一定の間隔で問い合わせることはしない。

**ライブイベント。**

- 画面は、§11.3 のとおり 5 秒ごとに更新し、最後の更新の時刻と、受信中か一時停止中かを示し、*一時停止 / 再開*の操作を持つ。一時停止の間、この画面は、ポーリングも見られている状態の更新(§11.3)も、要求を行わない(§13 のセッションの確かめは続く)。一時停止の間に適用した絞り込みは、再開したときに取得する。再開すると、見られている状態を更新し(`POST /feed/watch`)、すぐに 1 回取得し、更新の 5 分はその時から数える。この状態は記憶しない。
- 新しく届いた行は、次の更新まで新しい行として印を付け、その数を、更新ごとに 1 回、`role="status"` の 1 行で知らせる。表そのものはライブリージョンにしない。
- ポインターが表の上にある間や、行を開いている間は、行を動かさない: 更新は続け、届いた数を数え、求められたときに表示するボタンを出す。
- 行には、本物のボタンがあり、イベント全体(種類、時刻、プラットフォーム、ページか画面、お知らせ、識別子)を、すでに持っている行から、横のパネルに出す。パネルには、*JSON としてコピー*と、`profile:read` があり、イベントに訪問者 ID があればプロフィールへのリンクがある。このリンクは*プロフィール*を開いて、その訪問者 ID をすぐに調べる。ID は URL ではなく画面の移動の状態で渡し、使ったあとは履歴の項目に残さない。行のプロフィール識別子は途中を省いて示し、全体の値はパネルで示す。行の時刻、最後の更新の時刻、パネルのすべての時刻は、運用者自身のタイムゾーンで書く。パネルでは、日付とそのタイムゾーンの名前を添える(上の「時刻」)。行の時刻と最後の更新の時刻は「時刻」の決まりの例外で、秒までの時刻で書き、タイムゾーンの名前は添えず、いまからの近さにも縮めない。ライブイベントは、クライアントがいま送ったものと秒の単位で照らし合わせて読むためである。行の時刻は `<time datetime>` 要素に入れる。

**日本語の表示での決まった値。** 日本語で表示しているとき、決まった一覧から来る値は、内部の名前ではなく日本語の名前で書く: *ライブイベント*(行、パネル、種類の絞り込み)とお知らせの目標の要約でのイベントの種類、*ライブイベント*のパネルでの表示しないグループ(ホールドアウト)、閉じた理由、表示のエラー、*設定*での最後に拒否した要求の理由(§11.5)、*ライブイベント*と*プロフィール*でのプラットフォーム、*ライブイベント*のパネルでの実験リビジョン(「n 回目」の形)。*ライブイベント*では種類の内部の名前を小さな等幅の文字で添え(種類の絞り込みでは括弧で)、*設定*では理由のコードを括弧で添えて、ほかの場所でも探せるようにする。一覧に無い値は、届いたまま書く。英語では内部の名前をそのまま書く。監査ログの操作(§16、`SEC-70`)は API が書く決まった一覧から来るので、コンソールはそれぞれに日本語の名前を持つ。表、パネル、詳細では日本語の名前のあとに内部の名前を小さな等幅の文字で添え、コンソールの一覧に無い操作は届いたまま書き、操作の絞り込みは内部の名前で受け付ける。

**サインイン。** サインインのボタンは、最初から押せる。必須の欄が空のまま押すと、何も送らず、その欄の下に誤りを書き、最初のその欄へフォーカスを移す。欄とボタンの名前、二要素認証の流れは §13 のとおりである。

**シングルサインオン。** `MetaResponse.singleSignOn` が `on` の間、サインインの画面は「会社のアカウントでログイン」(英語では *Sign in with your company account*)と書いたボタンを出し、その横に、ブラウザーが会社のサインインのページへ移り、終わったらここへ戻ることを書く。押すと `POST /auth/sso/start` を呼び、返された `authorizationUrl` へブラウザーを移す。クエリ文字列に `code` と `state`(または `error`)を持ってコンソールが読み込まれたときは、まずアドレスをクエリのない `/admin/` に置き換えて、コードが履歴に残らないようにし、それから `POST /auth/sso/callback` を送り、返された状態でパスワードのサインインと同じように続ける。断られたときは普通の言葉で説明する: クエリに `error` があれば、会社のサインインが取り消されたか終わらなかったこと。理由を言わない `401` では、サインインが終わらなかったか、このメールアドレスにこの環境で使える運用者のアカウントがないことと、それは管理者が確かめられること。`503` では、会社のサインインのサービスにつながらなかったこと。`passwordSignIn` が `off` の間は、メールアドレスとパスワードの欄を、復旧するオーナー(`SEC-08`)のためのものだと書いたボタンの後ろに隠し、この環境ではパスワードでのサインインを止めていることを画面に書く。

**パスキー。** `SessionResponse.operator.secondFactors.passkeys` が 0 より大きいとき、二要素認証の段階は「パスキーで確認する」(英語では *Verify with a passkey*)を先に出し、コードの欄 — 認証アプリまたはリカバリーコード — をもう一つの方法として出す。再認証のダイアログも、パスワードの隣で同じようにする。登録では、ブラウザーが Web Authentication に対応している間(`window.PublicKeyCredential` がある間)は「パスキーを登録する」(英語では *Register a passkey*)を先に出し、認証アプリをもう一つの方法として出す。どちらも、最後にリカバリーコードを一度だけ表示する。コンソールは base64url とバイナリーの変換を自分で行い、資格情報についてブラウザーの JSON の補助機能に頼らない。ブラウザーの確認が取り消された、時間切れになった、または失敗したときは、普通の言葉で説明し、もう一度試すかコードを使えるようにする。*アカウント* でパスキーを追加するときは名前を尋ね、「パスキー N」(英語では *Passkey N*。N はパスキーの数に 1 を足したもの)を提案する。

---

## 14. クライアント

### 14.1 共通の要件

| ID | 要件 |
|---|---|
| `CL-01` | プラットフォームごとに 1 つのソースファイルで、第三者の依存はない(Flutter: `shared_preferences` と `webview_flutter` だけ)。 |
| `CL-02` | `visitorId` を作り、そのサイトやアプリ自身の保存領域にだけ保存する。cookie もフィンガープリントも使わない(`PRIV-10`)。 |
| `CL-03` | セッションの扱いは §4.6 のとおり。 |
| `CL-04` | 自動の収集: `session_start`。ページの表示・滞在時間・スクロールの深さ(Web)。画面の表示・滞在時間・ライフサイクル(アプリ)。それぞれ設定で無効にできる。 |
| `CL-05` | §14.9 の公開 API を、ちょうどその名前で持つ。 |
| `CL-06` | **型安全なイベント** の仕組み: アプリケーションは自分のイベントを、型付きの属性を持つ型として宣言し、それを通して記録する。 |
| `CL-07` | 保存されるキューで、多くても 1,000 イベント、かつ文字列にした JSON で多くても 524,288 UTF-16 コード単位(先に達した方)。いっぱいになったら、お知らせのイベントでも `push_open` でも `user_link` でもない最も古いイベントを捨てる(そのようなものがなければ最も古いイベント)。保存の書き込みに失敗したときも同じように扱う: この決まりで追い出してもう一度書く。それも失敗したら、新しいイベントをデバッグログとともに捨てる。それだけで大きさの上限を超えるイベントは、デバッグログとともに捨て、何も追い出さない。 |
| `CL-08` | §14.2 の状態遷移によるまとめ送りと配送。 |
| `CL-09` | §14.2 の再試行の方針。 |
| `CL-10` | 決定、トリガー、ゲート、描画は §9.3、§7.4、§7.6、§8.6 のとおり。 |
| `CL-11` | 送り先は設定したエンドポイントだけで、それは、ループバックのホストを除いて `https:` でなければならず(**MUST**)、ユーザー情報・クエリ・フラグメントを持たない。それ以外のネットワークアクセスはない。エンドポイントやクライアントキーが無効なら、クライアントは動作しないままでいる。開始は最初の 1 回だけが有効である。 |
| `CL-12` | キューに入れたイベント、リクエスト、応答、決定のすべてのデバッグログ — Web ではデバッグビルドで、アプリでは `debug` オプションで出す。既定では出さない。デバッグログには、クライアントキー、訪問者・セッション・ユーザーの ID、本人証明、決定トークン、プレビューコードを決して含めない。 |
| `CL-13` | アプリケーションのコードに例外を投げることは決してない: 失敗は内部で受け止める(デバッグモードではログに書く)。公開の呼び出しはすべてすぐに戻る。 |
| `CL-14` | §3.2 の決まりによるクライアント側の検証: 無効な名前や値はデバッグログとともに捨てる。ユーザー ID・証明・プロフィールが無効な `user_link` は丸ごと捨て、無効な部分を除いて送ることは決してしない。Web クライアントは、名前のパターン、予約済みの接頭辞、値の型、`SEC-54` が拒否するキーを確かめ、ページタイトルを切り詰める。それ以外のキーの決まり、個数、長さはサーバーに任せる。 |
| `CL-15` | Web クライアントでの §4.5 の URL の衛生処理。 |
| `CL-16` | 同意、オプトアウト、Global Privacy Control は §4.7 のとおり。 |
| `CL-17` | アプリのクライアントだけ: `setPushToken` と `pushOpened`(§14.9)。トークンはアプリ自身の Firebase SDK から受け取り、クライアントは依存を足さない。登録は §14.4、開封は §7.15 のとおり。Web のクライアントにはプッシュはない。 |

### 14.2 配送の状態遷移(`CL-08`、`CL-09`)

送信の仕組みは `idle`、`sending`、`backoff` のどれかの状態にある。送信中のリクエストは一度に 1 つで、イベントはキューの順に送る。

- キューは、各イベントと仮の離脱イベントについて、それが作られたときの `visitorId` を覚えておく。
- **バッチ** は、キューの先頭からの最も長い部分で、多くても 20 イベント、すべて同じ訪問者のもので、イベントの合計が UTF-8 の文字列にした JSON で多くても 60 KiB のものである。バッチは必ず少なくとも 1 つのイベントを含み、その外枠はそのイベントの訪問者 ID を持つ。7 日より古いイベントは、バッチを組むときに取り除く。
- **送り出し** を求めるのは次のときである: キューが 20 イベントに達したとき。イベントをキューに入れてから 5 秒後。ページが隠れたとき、またはアプリがバックグラウンドに移ったとき。お知らせのイベント、`push_open`、`user_link` のどれかをキューに入れたとき。決定が保留になったとき。`flush()` のとき。`idle` では最初のバッチを送る。`sending` では覚えておく。`backoff` では無視する。
- **決定。** 保留の決定(§9.3)は、送信に使うエンドポイントを変えるが、送る時期は変えない。決定が保留の間に送信の仕組みが送ろうとするとき、バッチがキューの最後のもので、現在の訪問者のものであれば — キューが空なら `events: []` で — `POST /v1/decide` を送り、そうでなければ `POST /v1/events` を送る。決定のリクエストへの最初の 2xx の応答が、その決定を確定させる(ボディを読めない応答は、メッセージなしで確定させる): そのロケーションがまだ現在のもので、応答が無効になっていなければ(§4.7)、そのメッセージを使う。30 秒の期限が過ぎたとき、または決定のリクエストがバッチを捨てる状態コードで答えられたとき、決定はメッセージなしで消す。
- リクエストは 10 秒でタイムアウトし、ネットワークエラーとして数える。`clientTime` は試行のたびに設定する。
- リダイレクトには決して従わない(Web `redirect: "manual"`。iOS: リダイレクトのデリゲートが nil を返す。Android `instanceFollowRedirects = false`。Flutter `followRedirects = false`)。リダイレクトの応答は、バッチを捨てる他の状態コードと同じように扱う。そのため、イベントを別のホストへ送り直すことは決してない。
- **2xx:** バッチのイベントは、個々の結果にかかわらず取り除き、失敗の回数を 0 に戻す。送り出しの要求が残っているか、20 イベントがキューにあるか、決定が保留なら、次のバッチを送る。
- **ネットワークエラー、`408`、`429`、`5xx`:** イベントはキューに残し、失敗の回数 `n` を 1 増やし、`delay(n)` 待ってからもう一度送り出す。

  ```
  delay(n) = min(300, 2^(n−1)) × u seconds,   u uniform in [0.8, 1.2]
  ```

  1 から 600 の整数を持つ `Retry-After` ヘッダーは、計算した待ち時間をその秒数 × `u'`(`u'` は [1.0, 1.2] の一様乱数)に置き換える。それ以外の形のヘッダーは無視する。
- **それ以外の状態コード:** バッチを捨て(デバッグログ)、失敗の回数を 0 に戻す。
- 配送は「少なくとも 1 回」である。サーバーがイベント ID によって「ちょうど 1 回」にする(§4.4)。決定のリクエストも同じキュー、バッチ、再試行の決まりを使う。

### 14.3 Web

**ファイル。** ソースは 1 つのファイル `packages/clients/web/src/ayumi.ts` である。ビルドは `ayumi.js`(最小化した IIFE)、`ayumi.debug.js`(`CL-12` のログ付きの IIFE)、バンドラー向けの型宣言付きの `ayumi.mjs` を作る。

- **大きさの上限:** ES2020 向けにビルドし `gzip -9` で圧縮した `ayumi.js` は多くても **6,144 バイト** で、テストで確かめる。設計上の目標は 5,120 バイトで、テストはそこまでの差を表示する。どちらかの数値に収めるために、この文書のどの機能も安全対策も削ることはない。上限は、この文と一緒にしか変えない。
- **リリース**(`SEC-63`)。リリースしたビルドはすべて `packages/clients/web/releases/ayumi-<version>.js` としてコミットし、その後は決して変えない。`releases/manifest.json` は現在のバージョンを示し、すべてのリリースを記録する。

  ```ts
  interface WebClientManifest {
    current: string                    // the version served as /ayumi.js
    files: Record<string, {            // key: version
      file: string                     // 'ayumi-<version>.js'
      integrity: string                // 'sha384-<base64>'
      bytes: number; gzipBytes: number
    }>
  }
  ```

  テストは、現在のビルドがそのリリースのファイルとバイト単位で等しいこと、およびどのリリースのファイルもまだマニフェストに一致することを確かめる。`pnpm build` はマニフェストを変えずに `build/static/ayumi-manifest.json` と `build/lambda/ayumi-manifest.json` にコピーし、CLI のパッケージはそれを埋め込む。`/settings`、`ayumi-cx init`、インフラのモジュールはそれを読むだけで、自分では何も計算しない。
- **配信。** すべてのリリースについて `/ayumi-<version>.js`: `Content-Type: text/javascript; charset=utf-8`、`Cache-Control: public, max-age=31536000, immutable`、`Access-Control-Allow-Origin: *`、`Cross-Origin-Resource-Policy: cross-origin`。`/ayumi.js` は、バージョンを固定しない導入のための、現在のリリースの別名で、`max-age=3600` を持つ。`/ayumi.debug.js` は `no-cache` で配信する。

**導入。**

```html
<script>
  window.ayumi = window.ayumi || function () { (ayumi.q = ayumi.q || []).push(arguments) }
  ayumi('init', { endpoint: 'https://ayumi.example.com', clientKey: 'ck_web_…' })
</script>
<script async src="https://ayumi.example.com/ayumi-1.0.0.js" integrity="sha384-…" crossorigin="anonymous"></script>
```

インラインのスクリプトをポリシーで禁止しているサイトでは、最初のブロックをそのサイト自身のスクリプトファイルに入れる。ホストページのポリシーには、`script-src` と `connect-src` に Ayumi のオリジン、`img-src` に画像のオリジン(メッセージがアップロードした画像(§8.8)を使うなら、Ayumi のオリジンもその 1 つである。メッセージが画像を埋め込むなら `data:` も)、そして — ページが `trusted-types` ディレクティブでポリシーの名前を制限している場合は — そこに名前 `ayumi` が必要である(`SEC-17`)。それ以外に緩める必要のあるものはない。

**動作。**

- ファイルの読み込み前にキューに入ったコマンドは、順に実行する。最初の決定リクエストは `init` の後のタスクで送る(§9.3)。読み込まれたクライアントのグローバル関数は `loaded: true` を持ち、ファイルの 2 つ目のコピーはそれをそのまま残す。`optOut()` が `denied` を保存できない場合でも、クライアントはそのページの読み込みの間は止まったままでいる。
- **保存**(cookie は使わない): `localStorage` は `ayumi.v`(訪問者 ID)、`ayumi.s`(`{ id, last }`、セッション)、`ayumi.c`(同意)、`ayumi.q`(キュー)、`ayumi.l.<tabId>`(仮の離脱イベント)を持つ。`sessionStorage` は `ayumi.t`(タブ ID。1 回のページの読み込みを識別する: ページを読み込むたびに新しく作り、読み返すことはない)と `ayumi.p`(プレビューコード)を持つ。訪問者、セッション、同意は、タブどうしで食い違わないように、イベントのたびに保存領域から読む。開始のときに `localStorage` か `sessionStorage` への試しの書き込みが失敗したら、クライアントは動作しないままでいる。
- **タブ** は 1 つのキューを共有する。キューの変更は、1 回の同期の読み取り・変更・書き込みで行い、タブは受け付け済みのイベントを ID で取り除く。2 つのタブが同時に送ったバッチはサーバーが重複を除く(§4.4)ので、ロックは要らない。保存領域の訪問者 ID が、現在のページを始めたときのものと違うことに気づいたタブは、別の訪問者を作らずに、`reset()` の後と同じように振る舞う。
- **ページ。** `pushState`、`replaceState`、`popstate`(`hashRouting` が設定されていれば `hashchange` も)の後、クライアントは `location.pathname + location.search`(`hashRouting` では `location.hash` も加える)を、現在のページについて記録した値と比べる。違う場合だけ新しいページを始める。`page_view` は `setTimeout(0)` のタスクで作る。ルーターが先に `document.title` を更新できるようにするためである。その `referrer` は、最初のページでは `document.referrer`、それ以降は前のページの URL で、どちらも §4.5 のとおり短くする。
- **離脱。** `page_leave` は、新しいページが始まったときと `pagehide` のときに送る。`persisted` 付きの `pageshow` は新しいページを始める。文書が隠れている間は、仮の `page_leave`(ID はページの開始時に決めたもの)を保存領域に置いておき、文書がまた見えるようになったら取り除く。開始のときに、クライアントは見つけた 30 分より古い仮の離脱イベントをキューに入れる。そのため、バックグラウンドで閉じられたタブでも、最後のページの滞在時間が失われない。
- **スクロールの深さ** は `(scrollY + innerHeight) / scrollHeight` の最大値を、整数のパーセント(最も近い整数に丸める)にして 0–100 に収めたもので、ページの開始時に測り、受動的なリスナーで観測する。
- **配送** は `referrerPolicy: "origin"` 付きの `fetch` を使う。そのため、ページのパスやクエリがヘッダーでエンドポイントに届くことはない。ページが隠れている間に送るリクエストは、ボディが多くても 60 KiB なら `keepalive` を設定する。`sendBeacon` は使わない。
- **プレビュー。** フラグメント `#ayumi_preview` 付きで開いたページ、または `preview` コマンドは、ペアリングモードに入る(§7.10)。

### 14.4 アプリの仕組み(iOS、Android、Flutter)

**ライフサイクル。**

- **バックグラウンド:** `app_background` を送り、滞在時間の計測を止め、送り出し、ID を画面の開始時に決めた仮の `screen_leave` を保存する。表示中のメッセージと発火待ちのトリガーはそのまま残す。
- **セッションの時間切れより前に前面に戻った:** `app_foreground` を送り、仮の離脱イベントを捨て、滞在時間の計測を再開する。`screen_view` も決定もない。
- **時間切れの後に前面に戻った:** 仮の離脱イベントをキューに入れ、表示中のメッセージを閉じ(理由 `navigation`)、その後、現在の画面について `session_start`、`app_foreground`、`screen_view` を送り、決定を要求する。
- **コールドスタート:** 前回の実行が残した仮の離脱イベントをキューに入れる。保存したセッションが時間切れのときだけ `session_start` を送る(§4.6)。その後、現在の画面について `app_foreground` と `screen_view` を送り、決定を要求する。
- `app_foreground` を送るのは、コールドスタートのときか `app_background` の後だけで、バックグラウンドを経ない有効化(たとえばシステムのアラート)では決して送らない。
- `autoLifecycle` が false でも、クライアントは滞在時間、配送、仮の離脱イベント、セッションの時間切れのためにライフサイクルを観測する。`app_foreground` や `app_background` は送らない。
- **画面の切り替え:** 前の画面の `screen_leave`、新しい画面の `screen_view`、決定。画面の報告 — 自動、または `screen(name)` — が画面の切り替えになるのは、その名前が現在の画面の名前と違う場合だけである。同じ名前の報告は無視する: イベントも決定もなく、滞在時間の計測は続く。1 つの画面のクラスで違う内容を表示するアプリは、それぞれに自分の名前を付ける。

**画面。** 自動の画面の追跡は次のものを報告する。それ以外は `screen(name)` で報告する。

| プラットフォーム | 自動で扱う画面 | 名前 |
|---|---|---|
| iOS | クラスがアプリ自身のバンドルで定義され、親がないか、ナビゲーション・タブバー・スプリット・ページのコンテナであるビューコントローラーの `viewDidAppear` / `viewDidDisappear`(1 回だけ差し替える)。コンテナ、クライアント自身のオーバーレイ、SwiftUI のホスティングコントローラーは画面ではない。SwiftUI のビューは `ayumiScreen(_:)` 修飾子を使う。 | モジュールを除いたクラス名。コントローラーが `AyumiScreenNaming` を採用していれば `ayumiScreenName`(`nil` = 画面ではない)。 |
| Android | `Application.ActivityLifecycleCallbacks` を通した、再開したアクティビティ。フラグメントとコンポーザブルの遷移先は `screen(name)` を使う。 | 単純なクラス名。アクティビティが `AyumiScreenNaming` を実装していれば `ayumiScreenName`。 |
| Flutter | `AyumiNavigatorObserver` に報告された最前面のルートで、その `settings.name` が空でないもの。 | ルートの名前。 |

前面とバックグラウンドは、`didBecomeActive` / `didEnterBackground` の通知(iOS)、設定の変更を無視する開始済みアクティビティの数(Android)、`AppLifecycleState.resumed` / `paused`(Flutter。`start` を実行したときにまだ報告されていない状態は、resumed として数える)で検出する。

- iOS: 現在の画面のコントローラーが消え、同じ実行ループの回の中で対象になるコントローラーが現れない場合(シートが閉じられた場合)、クライアントはキーウィンドウの最前面の、見えている対象のコントローラーを報告する。それがない場合、現在の画面はそのまま保つ。画面がすでに現れた後に自動の追跡を始めた場合も、同じコントローラーを報告する。
- Android: 表示中のメッセージを持つアクティビティが設定の変更で作り直されたとき、クライアントはメッセージを新しいアクティビティに付け直し、同じ文書を新しいイベントなしでもう一度読み込む。滞在時間と発火待ちのトリガーは保つ。付け直した文書が 5 秒以内に有効な `ready` を送らない場合、またはアクティビティが他の理由で破棄された場合、メッセージは描画の失敗として取り除く(§8.6)。

**状態。** 訪問者 ID、セッション、同意、キュー、仮の離脱イベントの保存先: iOS では `UserDefaults` のスイート `ayumi`。ただしキューは Application Support の下のファイルで、バックアップから外す。Android では `SharedPreferences` の `ayumi`。ただしキューはディレクトリ `noBackupFilesDir/ayumi` のファイルで、バックアップから外す(`filesDir/ayumi` の下にキューのファイルがあれば、一度引き継いでから削除する。削除するのは、コピーが済んだとき、新しい場所にすでにキューがあるとき、キューに収まる大きさを超えているときだけで、コピーに失敗したファイルは次の開始まで残す)。Flutter では接頭辞 `ayumi.` の `shared_preferences` のキー。Flutter では、これらのキーは OS の端末のバックアップに含まれる(iOS の `NSUserDefaults`、Android のバックアップの下の `FlutterSharedPreferences.xml`)。導入ガイドは導入する人に、Android のバックアップで `android:fullBackupContent` と `android:dataExtractionRules` の両方から `FlutterSharedPreferences.xml` を外すように伝える(`<exclude domain="sharedpref" path="FlutterSharedPreferences.xml"/>`)。Flutter クライアントは、このために 3 つ目の依存を使わない。キューの書き込みは多くても 1 秒に 1 回と、ライフサイクルが変わるたびである。保存した状態を読めない状態で(iOS では再起動の後の最初のロック解除より前)開始したアプリのクライアントは、読めるようになるまで待つ。それまでは何も読まず、書かず、消さず、送らず、公開の呼び出しはためておく。Flutter クライアントは iOS で保護されたデータが使えるかどうかを観測できないので、iOS では、アプリケーションのライフサイクルの状態が `AppLifecycleState.resumed` になってから(前面のアプリはロック解除された端末で動いている)保存した状態を読む。まだ報告されていない状態は数えない。

**メッセージ** は §8.6 と §8.7 のホストの取り決めに従う。公開 API はどのスレッドからでも呼べる(Flutter ではメインの isolate)。内部の状態は 1 つの直列の実行器の上に置き、画面の処理はメインスレッドで行う。クライアントが開始する前(保存した状態を待っている間を含む)の呼び出しは、呼び出しの順に、多くても 200 件までとっておき、それより後のものは捨てる。ただし `optOut()`、`optIn()`、`reset()` は常にとっておく。クライアントが開始したら、とっておいた呼び出しを呼び出しの順に再実行する。そのため、`optOut()` より前の呼び出しはその前に効く。クライアントは、とっておいた呼び出しを再実行し終えるまで、前回の実行がキューに残したイベントも含めて何も送らない。そのため、とっておいた `optOut()` はそのキューを送らずに消す。

**プッシュ**(`CL-17`)。

- `setPushToken(token)` は、その実行の間トークンをメモリに持つ。アプリは起動のたびと、Firebase SDK が新しいトークンを知らせるたびにこれを呼ぶので、クライアントが保存するのは上のアプリの保存領域のキー `ayumi.push` の下の `{ digest, visitorId, at }` だけである(`digest` = トークンの SHA-256 の最初の 16 桁の 16 進数)。登録が必要になるのは、トークンがあって保存した値がないとき、digest か訪問者 ID が違うとき、または `at` が 30 日以上前のときである(ベクトル `push.json`、`kind: 'refresh'`)。保存した値があってトークンが `null` なら、取り消しが必要になる。
- 必要な登録は、クライアントが開始し、同意が許し(§4.7)、この実行のバッチが 1 つ受け付けられた後に `POST /v1/push/devices` で送る。§14.2 のエンドポイント、タイムアウト、リダイレクト、再試行の決まりを使うが、キューには入れない: 待っている登録は一度に 1 つで、送信が手すきのときに送る。`204` は新しい値を保存する(取り消しの後は消す)。`404` はその実行の残りの間プッシュを止める。`409` は次の起動まで待つ。それ以外の状態はデバッグログとともに捨てる。
- `pushOpened(data)` は、通知のデータのキー `ayumi` と `ayumi_link` を読む。`ayumi` の値が、1 つの `.` でつないだ 2 つの base64url の部分からなる 1,024 文字以下の値でなければ、何も記録せずリンクも返さない。そうであれば、そのトークンで `push_open` を記録し、`ayumi_link` の値が、設定した `linkSchemes` と `allowHttpLinks` についての §8.6 のリンクの決まりを満たすときにそれを返す(ベクトル `push.json`、`kind: 'open'`)。`start` の前は呼び出しをとっておき、リンクは返さない。クライアントが自分でリンクを開くことはない。
- デバッグログに、トークン、その digest、開封トークン、訪問者 ID を入れることはない(`CL-12`)。

### 14.5 iOS(Swift、`Ayumi.swift`)

- iOS 15 以降。使うのは Foundation、UIKit、WebKit、SwiftUI だけである。
- メッセージは、有効なウィンドウシーンに付けた専用の、タッチを通す `UIWindow` の中の透明な `WKWebView` に表示する。
- `Ayumi.shared.onLink: ((URL) -> Bool)?`。処理されなかったリンクは `UIApplication.open` で開く。

### 14.6 Android(Kotlin、`Ayumi.kt`)

- minSdk 23。使うのは Android のフレームワークと Kotlin の標準ライブラリ(`HttpsURLConnection`、`org.json`)だけである。
- メッセージは、現在のアクティビティのコンテンツビューに加えた、タッチを通すコンテナの中の透明な `WebView` に表示する。
- 戻るは、いちばん最近表示したモーダルのメッセージを閉じる。どの API レベルでも、メッセージのコンテナはフォーカスを受けられ、モーダルのメッセージが表示中の間はフォーカスを持ち、キーを離したときの `KEYCODE_BACK` を消費する。API 33 以降では、さらに、モーダルのメッセージが表示中の間、アクティビティのディスパッチャーに `PRIORITY_OVERLAY` で `OnBackInvokedCallback` を登録する。アプリの `android:enableOnBackInvokedCallback` によって、システムは 2 つの経路のどちらか一方でしか戻るを届けないからである。
- `Ayumi.onLink: ((Uri) -> Boolean)?`。処理されなかったリンクは `ACTION_VIEW` のインテントで開く。

### 14.7 Flutter(Dart、`ayumi.dart`)

- Flutter 3.22 以降、Dart 3.4 以降。通信には `dart:io` を使う。
- このクライアントは iOS と Android で動く。動いている OS に応じて `platform: "ios"` か `"android"` を送り、そのプラットフォームのクライアントキーを使う。`AyumiConfig` は `iosClientKey` と `androidClientKey` を受け取る。どちらも省略できるが、少なくとも一方は要る。それ以外のターゲット(macOS、Windows、Linux、Web)で動いているとき、または動いているプラットフォームのキーがないときは、`start` はクライアントを開始しない: 保存した状態を読みも書きもせず、何も送らずに完了し、それまでにとっておいた呼び出しを捨て、その後の公開の呼び出しをすべて無視する。デバッグモードでは理由をログに書く。
- メッセージは、`AyumiNavigatorObserver` を通して得たルートのオーバーレイの項目の中の、透明な `WebViewWidget` に表示する。オブザーバーがなければメッセージは表示しない。
- `Ayumi.instance.start` は、クライアントが開始したときに完了する `Future` を返す。iOS では、アプリケーションが最初に resumed になるより前には完了しない(§14.4)。それより前の呼び出しはとっておかれる(§14.4)ので、アプリは `runApp` の前に `start` を await すべきでない(**SHOULD NOT**)。
- `Ayumi.instance.onLink: bool Function(Uri)?`。処理されなかったリンクは開かない(§8.6)。
- Flutter クライアントはシステムの戻る操作を横取りしない。モーダルのメッセージは、フレームが持つ出口で閉じる(§7.7)。

### 14.8 適合性ベクトル

`packages/clients/conformance/` は JSON ファイルを持ち、それぞれが `{ name, input, expected }` の配列である。最後の列に挙げたクライアントの単体テストは、これを読み込んで通らなければならない(**MUST**)。

| ファイル | 対象 | `input` → `expected` | クライアント |
|---|---|---|---|
| `validation.json` | 名前、属性の値、上限と切り詰め(§3.2) | `{ kind: 'eventName' \| 'properties' \| 'profile' \| 'userId' \| 'screenName' \| 'title'; value }` → `{ valid: boolean; value? }`。`value` は、無効な項目を捨てて切り詰めた後にクライアントが送るもの | すべて |
| `trigger-conditions.json` | 属性の条件(§7.4) | `{ conditions: PropertyCondition[]; properties: Properties }` → `boolean` | すべて |
| `timestamps.json` | タイムスタンプの書き方(§3.1) | `{ epochMs: number }` → `string` | すべて |
| `backoff.json` | `delay(n)` と `Retry-After` の扱い(§14.2) | `{ failures: number; retryAfter: string \| null; random: number }` → `{ delayMs: number }`。[0, 1) の `random` を `u` または `u'` の範囲に線形に写す | すべて |
| `transport.json` | バッチの組み立て、キューのあふれ、状態コードの扱い(§14.2、`CL-07`) | `{ kind: 'batch'; nowMs; queue: { visitorId; createdAtMs; bytes }[] }` → `{ expired: number[]; take: number }` · `{ kind: 'overflow'; queue: EventType[] }` → 捨てる番号 · `{ kind: 'status'; status: number }` → `'remove' \| 'retry' \| 'drop'` | すべて |
| `sessions.json` | イベントがセッションを始めるかどうか(§4.6) | `{ lastEventAtMs: number \| null; nowMs: number; eventType: EventType }` → `boolean` | すべて |
| `gate.json` | 1 つのロケーションでの一連の手順に対する §7.6 のゲート | `{ steps: GateStep[] }` → 手順ごとに 1 つの結果 | すべて |
| `links.json` | アプリがたどってよいリンク(§8.6) | `{ url: string; linkSchemes: string[]; allowHttpLinks: boolean }` → `boolean` | iOS、Android、Flutter |
| `bridge-messages.json` | ブリッジのメッセージの検証(§8.6) | `{ json: string; linkCount: number }` → 検証済みの `BridgeMessage`、無視すべきなら `null` | iOS、Android、Flutter |
| `url-hygiene.json` | §4.5 | `{ kind: 'page' \| 'referrer'; url: string }` → `string`、何も送らないなら `null`(既定のクエリの許可リスト) | Web(とサーバー) |
| `push.json` | プッシュのトークンの形式、開封、登録し直しの決まり(§14.4) | `{ kind: 'token'; value: unknown }` → `boolean`(§7.12 の FCM 登録トークンの形式) · `{ kind: 'digest'; token: string }` → トークンの SHA-256 の先頭 16 桁の 16 進数 · `{ kind: 'open'; data: Record<string, unknown>; linkSchemes: string[]; allowHttpLinks: boolean }` → `{ record: boolean; link: string \| null }` · `{ kind: 'refresh'; stored: { digest: string; visitorId: string; atMs: number } \| null; digest: string \| null; visitorId: string; nowMs: number }` → `'register' \| 'remove' \| 'none'` | iOS、Android、Flutter |

```ts
type GateStep =
  | { op: 'fire'; message: { campaignId: string; variantId: string | null; coexistence: 'exclusive' | 'parallel'
                             position: Layout['position'] | null; system?: true }; renders?: boolean }
  | { op: 'close'; campaignId: string }
// outcome of 'fire':  'impression' | 'exposure' | 'occupied' | 'failed' | 'discard' | 'ignore' | 'system'
// outcome of 'close': 'closed' | 'none'
```

- ベクトルは `scripts/generate-conformance.mjs` が作る。これは依存のないスクリプトで、その関数が読みやすい参照実装である。ベクトルはコミットし、CI で作り直して比べる。Core がクライアントと共有する関数の Core 自身の実装も、同じファイルでテストする。文章があいまいなときは、ベクトルが決める。
- ケースは `scope: "apps"` を持つことがある。個数と長さをサーバーに任せる Web クライアント(`CL-14`)は、そのケースを飛ばす。
- `backoff.json` の結果は 1 ms の範囲で一致すればよい。JSON で表せないケース(有限でない数値、プラットフォーム固有の型)は、各クライアント自身の単体テストで扱う。

### 14.9 公開 API

**Web** — グローバル関数 `ayumi(...)` のコマンドと、ES モジュールのエクスポートは同じ名前を持つ。

```ts
init(options: {
  endpoint: string; clientKey: string
  autoPageView?: boolean            // default true
  hashRouting?: boolean             // default false
  requireConsent?: boolean          // default false
  queryAllowlist?: string[]         // default: the five utm_ parameters
  appVersion?: string
}): void
record(name: string, properties?: Properties): void
record(event: AyumiEvent): void                       // AyumiEvent = { name: string; properties?: Properties }
setUser(userId: string, proof?: string, profile?: ProfileInput): void
setProfile(profile: ProfileInput): void
page(overrides?: { url?: string; title?: string }): void
reset(): void
optOut(): void
optIn(): void
flush(): void
preview(on?: boolean): void
defineEvent<P extends Properties>(name: string): (properties: P) => AyumiEvent & { properties: P }     // ES module only
```

**iOS**

```swift
public struct AyumiConfig {
  public init(endpoint: URL, clientKey: String)
  public var autoScreenTracking = true, autoLifecycle = true, requireConsent = false
  public var linkSchemes: [String] = [], allowHttpLinks = false
  public var appVersion: String? = nil, debug = false
}
public enum AyumiValue { case string(String), int(Int), double(Double), bool(Bool) }   // expressible by literals
public protocol AyumiEvent { static var name: String { get }; var properties: [String: AyumiValue] { get } }
@MainActor public protocol AyumiScreenNaming { var ayumiScreenName: String? { get } }

Ayumi.shared.start(_ config: AyumiConfig)
Ayumi.shared.record(_ name: String, properties: [String: AyumiValue] = [:])
Ayumi.shared.record<E: AyumiEvent>(_ event: E)
Ayumi.shared.setUser(_ userId: String, proof: String? = nil, profile: [String: AyumiValue] = [:])
Ayumi.shared.setProfile(_ profile: [String: AyumiValue])
Ayumi.shared.screen(_ name: String)
Ayumi.shared.reset(); optOut(); optIn(); flush(); preview(_ on: Bool)
Ayumi.shared.onLink: ((URL) -> Bool)?
View.ayumiScreen(_ name: String) -> some View
Ayumi.shared.setPushToken(_ token: String?)
Ayumi.shared.pushOpened(_ userInfo: [AnyHashable: Any]) -> URL?
```

**Android**

```kotlin
data class AyumiConfig(
  val endpoint: String, val clientKey: String,
  val autoScreenTracking: Boolean = true, val autoLifecycle: Boolean = true, val requireConsent: Boolean = false,
  val linkSchemes: List<String> = emptyList(), val allowHttpLinks: Boolean = false,
  val appVersion: String? = null, val debug: Boolean = false,
)
interface AyumiEvent { val name: String; val properties: Map<String, Any> }
interface AyumiScreenNaming { val ayumiScreenName: String? }

object Ayumi {
  fun start(application: Application, config: AyumiConfig)
  fun record(name: String, properties: Map<String, Any> = emptyMap())
  fun record(event: AyumiEvent)
  fun setUser(userId: String, proof: String? = null, profile: Map<String, Any> = emptyMap())
  fun setProfile(profile: Map<String, Any>)
  fun screen(name: String)
  fun reset(); fun optOut(); fun optIn(); fun flush(); fun preview(on: Boolean)
  var onLink: ((Uri) -> Boolean)?
  fun setPushToken(token: String?)
  fun pushOpened(data: Map<String, String>): Uri?
  fun pushOpened(extras: Bundle?): Uri?
}
```

**Flutter**

```dart
class AyumiConfig {
  const AyumiConfig({required this.endpoint, this.iosClientKey, this.androidClientKey,
    this.autoScreenTracking = true, this.autoLifecycle = true, this.requireConsent = false,
    this.linkSchemes = const [], this.allowHttpLinks = false,
    this.appVersion, this.timezone, this.debug = false});
}
abstract class AyumiEvent { String get name; Map<String, Object> get properties; }
class AyumiNavigatorObserver extends NavigatorObserver {}

Ayumi.instance.start(AyumiConfig config)                 // Future<void>
Ayumi.instance.record(String name, {Map<String, Object> properties = const {}})
Ayumi.instance.recordEvent(AyumiEvent event)
Ayumi.instance.setUser(String userId, {String? proof, Map<String, Object> profile = const {}})
Ayumi.instance.setProfile(Map<String, Object> profile)
Ayumi.instance.screen(String name)
Ayumi.instance.reset(); optOut(); optIn(); flush(); preview(bool on)
Ayumi.instance.onLink                                    // bool Function(Uri)?
Ayumi.instance.setPushToken(String? token)
Ayumi.instance.pushOpened(Map<String, Object?> data)    // Uri?
```

**パッケージの名前。** `Ayumi.kt` は `package ayumi` を宣言する。Android のコード片は `ayumi.*` を import する。生成する Android のロガー(イベントを記録するための型付きの関数)は `package ayumi.events` を宣言して `ayumi.*` を import する。そのため、名前付きのパッケージにある Kotlin と Java の呼び出し側は `ayumi.events.AyumiEvents` を import する。Android の導入用のコード片 `AyumiSetup.kt` は `package ayumi.setup` を宣言する。名前付きのパッケージにある Java のコードから呼べるようにするためである。`Ayumi.start` は、どのアクティビティも始まる前の `Application.onCreate` で呼ぶ。`Ayumi.swift` はアプリのターゲットに加えるので、Swift のコード片とロガーは import を必要としない。Dart のコード片とロガーは `import 'ayumi.dart';` を使い、クライアントのファイルの隣に置く。Dart クライアントのメンバーのうち `@visibleForTesting` の付いたものは、テストのための差し込み口で、公開 API の一部ではない。Web のロガーは `import { defineEvent, record } from './ayumi.mjs'` を使い、その型宣言は `ayumi.d.mts` である。2 つの Flutter のプラグインの対応バージョンは、`packages/clients/flutter/pubspec.yaml` で宣言した範囲である。

**コード片。** Core は `installationSnippet(client, { endpoint, clientKeys, webClient? })` をエクスポートし、これは `{ fileName, language, code }` を返す。`client` は `Client`、`clientKeys` は `Partial<Record<Platform, string>>` である。Web、iOS、Android のコード片は自分のプラットフォームのキーを使い、そのキーは必須である。Flutter のコード片は、ある方の `ios` と `android` のキーを `iosClientKey` と `androidClientKey` として書き、少なくとも一方を必要とする。ほかのキーは無視する。別のプラットフォームのキーを渡すと例外を投げる。`webClient` はリリースのマニフェストから得た `{ url, integrity }` で、`web` では必須である。そのため、Web のコード片は必ずバージョン付きのファイルとその integrity の値を固定する(`SEC-63`)。`endpoint` はパスも末尾のスラッシュもない正確なオリジン(`https://host[:port]`、`http` はループバックのホストだけ)である。無効なオプションは例外を投げる。コンソールと `ayumi-cx init` はどちらもその結果を表示し、独自のコード片の文面を持たない。コード片と、`ayumi-cx migrate` が生成するロガーは、ちょうど上の名前を使い、`pnpm test:native` でクライアントのファイルに対してコンパイルする(§21.2)。

---

## 15. 保存

### 15.1 ドキュメントストアのポート

ユースケースはリポジトリのポート(お知らせ、セグメント、プロフィール、イベント、統計、運用者、セッション、API キー、資格情報のトークン、試行回数の制限、画像、監査ログ)に依存する。アップロードした画像のバイト列は、§15.5 の別のオブジェクトストアのポートを通る。リポジトリは、小さな **ドキュメントストア** のポートの上に一度だけ実装する。各データベースはそのポートのドライバーなので、どのバックエンドも同じように振る舞い、共通の契約テスト一式に通る。

```ts
interface StoredDocument<T> { pk: string; sk: string; data: T; version: number; expiresAt?: number }  // expiresAt: epoch seconds

interface DocumentStore {
  get<T>(pk: string, sk: string): Promise<StoredDocument<T> | null>
  put<T>(doc: { pk: string; sk: string; data: T; expiresAt?: number },
         condition?: { ifAbsent: true } | { ifVersion: number }): Promise<StoredDocument<T>>
  delete(pk: string, sk: string, condition?: { ifVersion: number }): Promise<void>
  query<T>(pk: string, options?: { skFrom?: string; skTo?: string; reverse?: boolean; limit?: number; cursor?: string }):
        Promise<{ items: StoredDocument<T>[]; cursor: string | null }>
  increment(pk: string, sk: string, deltas: Record<string, number>, options?: { expiresAt?: number }): Promise<void>
  batchPut(docs: { pk: string; sk: string; data: unknown; expiresAt?: number }[]): Promise<void>
  batchDelete(keys: { pk: string; sk: string }[]): Promise<void>
  close(): Promise<void>
}
```

ドライバーの契約:

- `pk` と `sk` は 1–512 バイトの表示可能な ASCII 文字列である。`data` は、文字列にして多くても 350 KiB の JSON オブジェクトである。
- `get` と `query` は強い整合性を持つ(書いた直後の値が必ず読める)。
- 結果のわからない失敗(タイムアウト、接続のリセット、サーバーのエラー)の後に、条件付きの `put` や `increment` を再試行するドライバーは、それを二度適用してはならず、実際には書けていた書き込みを `ConditionFailedError` として報告してもならない(**MUST NOT**)。そのような書き込みはそれぞれ、ランダムな書き込みトークンを、`data` の隣にあるリストに加える。このリストは、そのドキュメントへの少なくとも直近 16 回の書き込みトークンを保つ(Firestore と Cosmos DB ではフィールド `w`、DynamoDB では属性 `w`)。そのリストに自分のトークンを見つけた再試行は、適用済みとして数える。自分のトークンが見つからず、書き込みが始まったときのバージョンの後に 16 回より多くの書き込みがありえる再試行は、書き込みをもう一度適用せず、`TransientStoreError` で失敗しなければならない(**MUST**)。結果のわからない条件付きの `delete` は `ConditionFailedError` として報告する。
- 条件なしの `put` は上書きし、`version` を前のバージョン + 1(新しいドキュメントなら 1)にする。`ifAbsent` はドキュメントがあれば `ConditionFailedError` で失敗する。`ifVersion` はドキュメントがないか、別のバージョンなら失敗する。
- `query` は 1 つの区画のドキュメントを、`[skFrom, skTo)` の範囲で、`sk` のバイト順に、`reverse` なら降順に返す。`limit` は 1–1000(既定 100)。`cursor` は中身の見えない値で、最後に返したドキュメントの後から再開する。返す `cursor` が `null` になるのは、ちょうどその範囲にそれ以上ドキュメントがないときである。
- `increment` は、各増分を `data` の直下の同じ名前の数値のフィールドに不可分に加え、フィールドやドキュメントがなければ作り、`version` を増やす。1 回の呼び出しが持つのは 1–1000 個の有限の増分である。フィールドの名前は `[A-Za-z0-9_.:-]` の 1–80 文字で、`__proto__`、`prototype`、`constructor` 以外である(`SEC-54`)。保存されているフィールドが数値でなければ、呼び出しは失敗し、何も変えない。`expiresAt` は、呼び出しがドキュメントを作るときだけ適用する。
- `batchPut` と `batchDelete` は条件なしで、**不可分ではない**。ドライバーはそれを小分けにし、すべての項目が終わるまで再試行する。`batchPut` が書いたドキュメントはバージョン 1 になる。1 つのバッチは多くても 10,000 項目である。`batchPut` が同じキーを 2 回挙げた場合、最後のものが有効である。
- ドキュメントは、ミリ秒で `expiresAt × 1000 ≤ now` のときに期限切れになる。期限切れのドキュメントは、バックエンドがまだ取り除いていなくても返してはならず(**MUST NOT**)、どの書き込みもそれを存在しないものとして扱う: `ifAbsent` は成功し、`ifVersion` は失敗し、`increment` は 0 から始め、バージョンはまた 1 から始まる。`expiresAt` なしの `put` は、有効期限のないドキュメントを保存する。
- ドライバーが投げるのは `ConditionFailedError`、`TransientStoreError`、そしてこの契約を破る呼び出し(形の崩れたキー・条件・増分・カーソル、上限を超えるデータ、1–1000 の外の `limit`)に対する `StoreArgumentError` だけである。`TransientStoreError` は `503 unavailable` に、形の崩れたカーソルは `400 validation_failed` になる。HTTP の層に届いたそれ以外の保存のエラーは `500 internal_error` である。そのため、どのエンドポイントも、書き込みの衝突を自分の `409` のコードに対応させる。ドライバーは区画をまたいで走査してはならない(**MUST NOT**)。

| ドライバー | 対応 |
|---|---|
| `memory` | プロセス内のマップ。テストと一時的なデモ用。期限切れのドキュメントは、必要になったときに取り除く。 |
| `sqlite` | 主キーを `(pk, sk)` とする 1 つの表 `(pk, sk, data, version, expires_at)`。Node.js 組み込みの SQLite モジュールを使う。期限切れの行は、必要になったときに取り除く。 |
| `dynamodb` | オンデマンドの 1 つの表。パーティションキー `pk`、ソートキー `sk`、有効期限の属性 `expiresAt`、整合性のある読み取り。 |
| `firestore` | 名前付きのデータベースの 1 つのコレクション。ドキュメント ID は `(pk, sk)` のハッシュから作る。`(pk, sk)` の昇順と降順の複合インデックス。`data` と書き込みトークン `w` はインデックスの対象から外す。`expiresAt` に有効期限のポリシーを設定する。ドライバーは、ポートのエポック秒から変換したタイムスタンプとしてこれを保存する。 |
| `cosmosdb` | 強い整合性のアカウントの 1 つのコンテナ。パーティションキー `/pk`、項目 ID は `sk` から作る。項目ごとの有効期限は書き込みのたびに計算し直す。`data` と書き込みトークン `w` はインデックスの対象から外す。条件付きの書き込みと `increment` は、項目を読み、そのエンティティタグについての `If-Match` の下で置き換える。部分的な更新は使わない。データプレーンへのアクセスはマネージド ID を通す。 |

### 15.2 キーの一覧

| レコード | `pk` | `sk` | 有効期限 |
|---|---|---|---|
| 環境の目印 | `META` | `ENV` | — |
| フィードの視聴 | `META` | `FEED` | — |
| お知らせ(アーカイブしていない) | `CAMPAIGN` | `<campaignId>` | — |
| お知らせ(アーカイブ済み) | `CAMPAIGN_ARCHIVE` | `<campaignId>` | — |
| お知らせの内容 | `CAMPAIGN_CONTENT#<campaignId>` | `<contentRef>` | — |
| 公開の索引の項目 | `LIVE` | `<campaignId>` | — |
| プレビューの結び付き | `PREVIEW#<hex SHA-256 of the code>` | `P` | 60 分 |
| 画像 | `IMAGE` | `<imageId>` | — |
| 画像の見張り | `IMAGE_GUARD` | `USAGE` | — |
| セグメント | `SEGMENT` | `<segmentId>` | — |
| セグメントの名前 | `SEGMENT_NAME` | `<hex SHA-256 of the normalized name>` | — |
| イベント名 | `EVENT_NAME` | `<name>` | — |
| プロフィールまたはリンク | `PROFILE#<profileId>` | `P` | プロフィールの保持期間 |
| 識別済みのプロフィールの端末 | `PROFILE#u:<userKey>` | `V#<visitorId>` | プロフィールの保持期間 |
| イベント | `EVENT#<v:visitorId \| u:userKey>` | `<13-digit epoch ms of timestamp>#<eventId>` | イベントの保持期間 |
| ライブフィード | `FEED#<yyyymmddHH UTC>` | `<13-digit epoch ms of receivedAt>#<eventId>` | 24 時間 |
| 日次のカウンター | `STAT#<yyyymm>` | `<dd>#<shard>` | — |
| お知らせのカウンター、日別 | `CSTAT#<campaignId>` | `<6-digit revision>#D#<yyyymmdd>#<arm>#<shard>` | — |
| お知らせのカウンター、リビジョン別 | `CSTAT#<campaignId>` | `<6-digit revision>#T#<arm>#<shard>` | — |
| 導入状況 | `STATUS` | `<platform>` | — |
| 運用者 | `OPERATOR` | `<operatorId>` | — |
| メールアドレスからの運用者 | `OPERATOR_EMAIL` | `<hex HMAC of the lower-cased e-mail>` | — |
| オーナーの見張り | `OPERATOR_GUARD` | `OWNERS` | — |
| セッション | `SESSION#<hex SHA-256 of the token>` | `S` | セッションの寿命 |
| 運用者のセッション | `OPERATOR_SESSIONS#<operatorId>` | `<sessionId>` | セッションの寿命 |
| API キー | `APIKEY` | `<ulid of the key>` | — |
| 資格情報のトークン | `CREDENTIAL#<hex SHA-256 of the token>` | `T` | 72 時間 |
| サインインの試行回数の制限 | `THROTTLE#<kind>#<hex keyed hash>` | `T` | ≤ 24 時間 |
| 監査ログの項目 | `AUDIT#<8-digit bucket>` | `<12-digit sequence>` | — |
| 監査ログの先頭の手がかり | `AUDIT_HEAD` | `H` | — |
| プッシュの端末 | `PUSH_DEVICE#<2-hex shard>` | `<visitorId>` | 最後の登録から 60 日 |
| プッシュのトークンの索引 | `PUSH_TOKEN` | `<hex HMAC-SHA-256(K_push_index, token)>` | そのプッシュの端末と同じ |
| プッシュの端末数の記録 | `PUSH_GUARD` | `G` | — |
| プッシュ通知(アーカイブしていない) | `PUSH_CAMPAIGN` | `<pushCampaignId>` | — |
| プッシュ通知(アーカイブ済み) | `PUSH_CAMPAIGN_ARCHIVE` | `<pushCampaignId>` | — |
| プッシュの予定の項目、動作の記録 | `PUSH_DUE` | `<13-digit epoch ms of dueAt>#<pushCampaignId>`、`0000000000000#TICK` | — |
| プッシュの実行 | `PUSH_RUN` | `<pushCampaignId>` | — |
| プッシュのワーカーのリース | `PUSH_WORKER` | `W` | — |
| 最近の送信 | `PUSH_SENT` | `<13-digit epoch ms of startedAt>#<pushCampaignId>` | 8 日 |
| プッシュの受け取りの記録 | `PUSH_RECEIPT#<pushCampaignId>` | `<2-hex shard>#<first visitorId of the slice>` | 8 日 |
| プッシュの 1 日の上限 | `PUSH_BUDGET` | `<yyyymmdd>` | 3 日 |
| プッシュのテスト送信 | `PUSH_TEST#<pushCampaignId>` | `<testId>` | 1 日 |
| 順番待ちのテスト送信 | `PUSH_DUE` | `<13-digit epoch ms of requestedAt>#<testId>` | 1 日 |
| テスト送信のカウンター | `PUSH_TEST_COUNT` | `<operatorId>#<yyyymmddhh, UTC>` | 2 時間 |
| プッシュのカウンター | `PSTAT#<pushCampaignId>` | `T`、`O#<yyyymmdd>#<shard>` | — |
| 書き出しの写し | `EXPORT#<receivedAt の UTC の yyyymmddHH>` | `<receivedAt の 13 桁のエポックミリ秒>#<subject_key>#<リングキー>#<2 桁の部分番号>` | その時間の終わりから 72 時間 |
| 書き出しの消去の記録 | `EXPORT_ERASED` | `<13 桁のエポックミリ秒>#<16 桁の 16 進数>` | イベントの保持期間。少なくとも 4 日 |
| 書き出しの状態 | `EXPORT_STATE` | `STATE` | — |

- 13 桁に収まらないイベントのタイムスタンプは、そのイベントを無効にする。監査ログのバケットは、連続する 1,000 個の連番を持つ。監査ログの連番は 1 から始まり、バケットが 8 桁に収まる最後の番号である 99,999,999,999 で終わる。
- プッシュの端末のシャードは `fnv1a32(visitorId) mod 16` で、小文字の 2 桁の 16 進数で書く。プッシュの端末のレコードは `{ v: visitorId, p: platform, t: encrypted token, h: token index key, r: registeredAt }` を持つ(§7.12)。端末数の記録は、シャードとプラットフォームごとにフィールド `<shard>:<platform>:base` と `<shard>:<platform>:added` を持つ。アーカイブしたプッシュ通知は、お知らせについての §15.3 の手順で `PUSH_CAMPAIGN` から `PUSH_CAMPAIGN_ARCHIVE` に移る。
- **環境の目印。** `META` / `ENV` は、レポート用タイムゾーン、確認用の値 `hex(HMAC-SHA-256(K_meta, "ayumi:environment:v1\n" + environment name))`、初期設定の状態、そして適用済みの復旧の組(`SEC-08`)ごとのフィンガープリント `hex(HMAC-SHA-256(K_meta, "ayumi:recovery:v1\n" + lower-cased e-mail + "\n" + password hash))` を記録する。API インスタンスは開始のとき、またはそのときデータベースに届かなければ最初に通ったリクエストのときにこれを読み、自分の設定と一致する目印を読むまでは、`GET /v1/health` 以外のすべてに `503` で答える。一致しない目印や解析できない目印は、再起動まで閉じたままにする。そのため、環境のタイムゾーンや鍵が気づかれないうちに変わることはない。
- **運用者の資格情報。** `OPERATOR` のドキュメントは、§10.2 の `Operator` の見え方が省くものも持つ: パスワードのハッシュ、暗号化した二要素認証のシークレットとその候補、リカバリーコードのハッシュ、保存した信頼済み端末のハッシュとそれぞれを保存した時刻、`sessionsValidAfter`、保留中の資格情報のトークンのハッシュ。そのため、資格情報の状態は 1 回の条件付きの書き込みで運用者と一緒に変わる。

### 15.3 お知らせの保存と公開セット

- 保存するお知らせのレコードは、作業中の定義を持ち、公開後は、固定した公開の定義、固定したセグメントのルール、そして **公開の連番** を持つ。公開の連番は、公開スナップショットを持つお知らせの状態を変える操作のたびに増える。バリアントの内容は別に保存し、`contentRef` で参照する。これはサニタイズした `{ html, css }` の正規化 JSON の SHA-256 の先頭 32 文字の 16 進数である。内容のドキュメントは変更しない。
- **保存:** 新しい内容のドキュメントを書き(それぞれ 1 回の条件なしの `put`。もう一度書いたドキュメントは新しいバージョンになり、孤立した内容の条件付きの削除がそれを取り除けないようにするため)、その後お知らせのレコードを `ifVersion` で確定する。内容はそのハッシュで指すので、競争に負けた書き手が勝った書き手を乱すことはない。作業中の定義からも公開の定義からも参照されない内容のドキュメントは、確定が成功した後に削除する。
- **状態を変える操作**(submit、withdraw、approve、reject、publish、pause): お知らせのレコードを `ifVersion` で確定する(ただ 1 つの確定の時点)。その後、お知らせに公開スナップショットがあれば、その `LIVE` の項目 `{ status, seq }` を書く。管理 API を通したお知らせの読み取りのたびに、レコードと食い違う `LIVE` の項目を直す。これで中断した操作が完了する。確定は成功したがその後の手順が失敗した操作は `503 unavailable` で答える。再試行かそのような読み取りが完了させるまで、配信は前の `LIVE` の項目に従う。欠けた `LIVE` の項目を作る修復は、その後レコードを読み直し、レコードがまだ公開スナップショットと公開の状態を持つ場合を除いて、その項目を取り除く。
- **アーカイブ:** (1) `CAMPAIGN` のレコードを状態 `archived` で確定する(`ifVersion`。確定の時点)。(2) その `LIVE` の項目を削除する。(3) 同じレコードを `CAMPAIGN_ARCHIVE` の下に `put` する。(4) `CAMPAIGN` から削除する。`CAMPAIGN` で `archived` のレコードを見つけた管理の読み取りや一覧は、先に手順 2–4 を完了させる。`GET /campaigns/:id` は `CAMPAIGN` を、次に `CAMPAIGN_ARCHIVE` を読む。`GET /campaigns` がアーカイブ済みのお知らせを挙げるのは `status=archived` のときだけで、`CAMPAIGN_ARCHIVE` から挙げる。アーカイブ済みのお知らせの `version` は、そのアーカイブのドキュメントのバージョンである。アーカイブ済みのレコードは 500 の上限に数えない。
- **公開セット。** API インスタンスは、多くても 30 秒ごとに `LIVE` の区画への 1 回の問い合わせで決定のキャッシュを更新し、`seq` が変わったお知らせについてだけレコードと内容を読む。レコードを解析できないお知らせは公開セットから外す。データベースが使えないときは更新が失敗し、リクエストは `503` で答える。30 秒より古いキャッシュを使うことは決してないからである。イベント名の登録簿(§11.1)は同じ手順で、その区画への 1 回の問い合わせで更新し、フィードの視聴(§11.3)は 1 回の `get` で更新する。公開セットが参照できる異なるイベントキーは多くても 40 個である(§5.1)。
- 上限のある個数(お知らせ、セグメント、運用者、API キー、イベント名、画像)は、項目を作るときに区画を読んで確かめる。画像では、同じ読み取りで、§15.4 の画像の見張りの下で合計の大きさも確かめる。
- **画像の参照。** お知らせのレコードの中の、内容への参照のそれぞれは、そのサニタイズ済みの HTML と CSS が名前を挙げているアップロードした画像の ID の一覧を持つ(`imageIdsIn`)。一覧はお知らせを保存するときに書く。そのため、§7.9 の確認、アップロード、削除ではお知らせのレコードだけを読み、内容のドキュメントは読まない。一覧なしで保存されたレコードについては、代わりに内容を読む。一覧は定義の一部ではなく、`definitionHash` には入らない。

### 15.4 書き込みの手順

| 操作 | 手順 | 中断した後 |
|---|---|---|
| 受け付け | §4.4 | クライアントが再試行する。イベント ID で何度行っても同じ結果になる。 |
| 本人の統合 | §5.3 | `pending` を見つけた次の解決処理が完了させる。 |
| お知らせの保存と操作 | §15.3 | 孤立した内容は次の保存で取り除く。`LIVE` は読み取りのときに直し、中断したアーカイブも読み取りのときに完了させる。 |
| 消去 | §12.4: 先にイベント、リンク、端末のレコード、最後にプロフィールのドキュメント | 検索と消去を繰り返せば完了する。それ以外がすべて消えるまで、プロフィールは見つけられるままである。 |
| セグメントの作成 / 名前の変更 | `ifAbsent` で `SEGMENT_NAME`、次にセグメント、次に前の名前の削除 | セグメントのない名前のドキュメントは、そのセグメントが存在しなければ上書きする。 |
| オーナーに関わる運用者の変更 | `ifVersion` で `OPERATOR_GUARD`、次に運用者 | 見張りは、次の変更のときに運用者の一覧から計算し直す。 |
| 画像のアップロード / 削除 | `ifVersion`(最初は `ifAbsent`)で `IMAGE_GUARD`。変更後の個数と合計を持たせる。次に、状態を持つ画像のレコード。アップロード: `ifAbsent` でレコードを `pending` に、次にオブジェクト、次に `ifVersion` でレコードを `stored` に。削除: `ifVersion` でレコードを `deleting` に、次にオブジェクト、次に `ifVersion` でレコードを取り除く | 1 つの画像についてのどの手順も、そのレコードの版を条件にするので、同じ画像のアップロードと削除が入り混じることは決してない。`pending` になってから 10 分未満のレコードは、動いているアップロードのもので、ほかのすべての変更を拒否する(`503 unavailable`)。それより古いものは止まったアップロードが残したもので、新しいアップロードが引き継ぐか、削除が取り除く。`deleting` のレコードは先にしか進まない。10 分は、リクエストが生きている時間よりも、オブジェクトストアの呼び出しを打ち切る 10 秒(§15.5)よりもずっと長いので、レコードを引き継ぐ時点で、ストアへの書き込みがまだ進んでいることはない。そのため、オブジェクトは、そのレコードがある間だけ存在する。止まったプロセスは、レコードを `pending` や `deleting` のまま残すことがある。それはその状態で一覧に出て、削除すれば取り除ける。それでもレコードを `stored` にする書き込みが拒否された場合、アップロードはレコードを読み直し、そのレコードがなければオブジェクトを取り除く。すでに `stored` の画像のアップロードは何も書き込まない。個数と合計は、すべての状態のレコードを含み、変更のたびに画像の一覧から計算し直し、見張りの値は使わない。別の画像について 30 秒以内に書かれた見張りがあり、その変更がまだ一覧に見えていなければ、書き込む側は最初からやり直す(多くても 5 回。その後は `503 unavailable`)。 |
| 監査ログの追記 | `SEC-72` | 先頭の手がかりは遅れていることがある。追記する側と読む側は、そこから前に向かって問い合わせて本当の先頭を見つける。 |
| プッシュの登録 | プロフィール、プッシュの端末、トークンの索引を読む。そのトークンを持っていた別の訪問者のプッシュの端末を消す。プッシュの端末。この訪問者の前のトークンの古い索引の項目を消す。索引の項目。作成のときは端末数の記録の `increment`。取り消し: プッシュの端末、次にその索引の項目、次に端末数の記録 | 別のトークンを持つレコードの訪問者を指す索引の項目は無視し、そのトークンの次の登録かワーカーが消す。端末数の記録は多めに数えることしかない(§7.12)。 |
| プッシュの承認 | `ifVersion` 付きのプッシュ通知のレコード(確定の時点)、次に予定の項目 | なくなった予定の項目は、管理 API を通した次の読み取りが直す。ワーカーは、レコードが `scheduled` でも `sending` でもない予定の項目を消す。 |
| プッシュの送信 | §7.14: リース、実行の中の処理中の区切り(区切りの確定の時点)、リクエスト、受け取りの記録とカウンター、実行を進める | 処理中の区切りは `unknown` として数え、二度と送らない。期限の切れたリースは次の起動で引き継ぐ。 |
| プッシュのテスト送信 | リクエスト: カウンター、テストのレコード、順番待ちの項目(訪問者 ID と内容を持つ)。ワーカー: 順番待ちの項目を `ifVersion` で消し(確定の時点)、次にリクエスト、次にテストのレコードの結果 | 順番待ちの項目が結果なしに消えたテストは、1 時間後に `unknown` と示す。順番待ちの項目を二度送ることはない。 |
| 書き出しの実行 | `EXPORT_STATE` / `STATE` のリース(初回は `ifAbsent`、以後は `ifVersion`。330 秒で引き継ぐ)。ファイルごとに: 写しを読み、ファイルを `put` し、位置を `ifVersion` で書く | 次の実行が最後に記録した位置から繰り返し、同じ名前でファイルを書き直す。行があるファイルから次のファイルへ移ることはあるが、写しがある間は失われない。 |

### 15.5 オブジェクトストアのポート

Ayumi が保存するオブジェクトは、アップロードした画像(§8.8)と、書き出しが有効なときの書き出しのファイル(§11.7)で、それぞれ別のストアに置く。画像のユースケースと書き出しワーカーは、小さな **オブジェクトストア** のポートに依存する。各クラウドのオブジェクトストレージはそのポートのドライバーで、どのドライバーも共通の契約テスト一式に通る。

```ts
interface ObjectMetadata { contentType: string; cacheControl: string; contentDisposition: string }
interface ObjectStore {
  put(key: string, bytes: Uint8Array, metadata: ObjectMetadata): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  delete(key: string): Promise<void>
  close(): Promise<void>
}
```

- キーは `^[a-z0-9][a-z0-9._=-]{0,127}(/[a-z0-9][a-z0-9._=-]{0,127}){0,3}$` に合い、オブジェクトは多くても 4 MiB である。どちらかの上限を外れる呼び出しは、プロバイダーに何かを送る前にドライバーが拒否する。
- `put` は上書きする。`metadata` は、エッジがストアを直接読むときにストアが答えに使うものである: `s3`、`gcs`、`azure-blob` のドライバーはオブジェクトの属性として保存し、`memory` と `directory` のドライバーは保持しない。API が画像を配信する場合、API はこれらのヘッダーを自分で作り(§8.8)、ストアから読み戻すことは決してない。`get` は、存在しないキーには `null` で答える。存在しないキーの `delete` は成功する。
- 一覧の操作はない: 画像の一覧はデータベースにある。
- ドライバーが投げるのは、`TransientObjectStoreError`(時間切れ — ドライバーは 10 秒で呼び出しを打ち切る — 、接続の切断、流量の制限、プロバイダー側の失敗。API は `503 unavailable` で答える)、この契約を破る呼び出しに対する `ObjectStoreArgumentError`、それ以外のすべてに対する `ObjectStoreError`(`500 internal_error`)だけである。ドライバーのメッセージが応答に出ることはない(`SEC-59`)。

| ドライバー(`AYUMI_OBJECT_STORAGE`) | 対応 |
|---|---|
| `memory` | プロセス内のマップ。テスト専用。 |
| `directory` | `AYUMI_OBJECT_DIR` の下のファイル。ディレクトリのモードは `0700`、ファイルは `0600`。ファイルは一時的な名前で書いてから名前を変えるので、書きかけのファイルが見えることはない。 |
| `s3` | バケット `AYUMI_S3_BUCKET` のオブジェクト。メタデータはオブジェクトの `Content-Type`、`Cache-Control`、`Content-Disposition` になり、エッジはそれで答える。 |
| `gcs` | バケット `AYUMI_GCS_BUCKET` のオブジェクト。サービスの ID を使う。アクセストークンは、API のパッケージの直接の依存である `google-auth-library` が発行する。 |
| `azure-blob` | `AYUMI_BLOB_ENDPOINT` のアカウントの、コンテナ `AYUMI_BLOB_CONTAINER` の blob。マネージド ID を使い、アカウントキーは決して使わない。 |

書き出しワーカーは同じドライバーを使い、`AYUMI_EXPORT_STORAGE` と §18.1 の場所の変数で選ぶ。

---

## 16. セキュリティの要件

### 16.1 脅威モデル

| 脅威 | 主な対策 |
|---|---|
| 悪意のある、または誤ったメッセージの内容が、スクリプトを実行する、箱の外に出る、ホストのアプリケーションになりすます | `SEC-10`–`SEC-19`、`SEC-22` |
| 運用者のアカウントの乗っ取り | `SEC-01`–`SEC-09`、`SEC-22`、`SEC-25`–`SEC-29`、`SEC-70` |
| 訪問者が他の人のプロフィールを読む、または変える | `SEC-33`、§5.4、§5.5 |
| 公開のエンドポイントへの偽造・使い回し・濫用の通信。攻撃者が引き起こす費用 | `SEC-30`–`SEC-38` |
| 管理コンソールに対するクロスサイトリクエストフォージェリやクロスサイトスクリプティング | `SEC-05`、`SEC-19`、`SEC-56` |
| 内部の人が、跡を残さずに配信を変える、またはアクセスを与える | `SEC-22`、`SEC-23`、`SEC-70`–`SEC-75`。二人による管理は、オーナー以外のすべての人に対して成り立つ(§7.9)。オーナーの操作も記録される。 |
| 保存・ログ・URL・エクスポートからの個人データの漏えい | §17、`SEC-44`、`SEC-47`、`SEC-51` |
| エッジの回避、オリジンへの直接のアクセス | `SEC-40`–`SEC-43` |
| 依存物やビルドの成果物の侵害 | `SEC-60`–`SEC-65` |
| 細工した入力による資源の枯渇 | `SEC-30`、`SEC-38`、`SEC-52`、`SEC-54` |
| 偽のプッシュの登録で保存領域を埋める、または費用を増やす。盗んだトークンを別の訪問者で登録する | `SEC-81`、`SEC-32` |
| 有害な、人をだます、または個人的な内容をプッシュ通知で送る | `SEC-22`、`SEC-82`、`PRIV-15` |
| Google の資格情報やフェデレーションの設定の悪用。サービスアカウントの鍵が現れる | `SEC-80`、`SEC-83` |
| プッシュが端末に二度届く。使い回しで開封の数が増える | `SEC-84` |
| プッシュ送信ワーカーを外から起動する、または操る | `SEC-85` |
| 送信が FCM の割り当てや運用者の予算を使い果たす | `SEC-86`、`SEC-37` |
| 書き出したファイルから個人データが漏れる、書き出し用のストアをほかの人が読む、ワーカーがアカウントの外のストアに書く | `SEC-87`、`SEC-88`、`PRIV-16` |

### 16.2 運用者の認証とセッション

- `SEC-01` **パスワード。** 12–128 UTF-16 コード単位で、正しい形であること(対になっていないサロゲートを含まない)。ローカル部分は、メールアドレスの最後の `@` より前の文字列である。異なる文字の数はコードポイントで数える。メールアドレスのローカル部分(3 コードポイント以上のローカル部分だけを確かめる)、`ayumi`、`password`(ASCII で大文字小文字を区別しない)を含むもの、または異なる文字が 5 種類未満のものは拒否する。保存は `scrypt.<log2 N>.<r>.<p>.<base64url salt>.<base64url hash>` の形だけで、N = 2^17、r = 8、p = 1、16 バイトのランダムなソルト、32 バイトのハッシュとする。他のパラメーターの保存済みのハッシュは拒否する。検証は一定時間で行う。知らないメールアドレスでもダミーの検証を行うので、時間からアカウントがあるかどうかはわからない。API インスタンスは検証を一度に 1 つだけ実行し、待ちは多くても 8 個(それを超えたら `429 rate_limited`)で、256 MiB のメモリの上限を渡す。そのため、関数やコンテナには少なくとも 512 MiB を割り当てる。実装は API と CLI で共有する。
- `SEC-02` **試行回数の制限。** 失敗したサインインは、何が間違っていても `401 unauthenticated` で答える。止められたサインインは `Retry-After: 900` 付きの `429 rate_limited` で答える。失敗は、鍵付きのハッシュ(`K_throttle`)の下で 15 分間数え、既存のメールアドレスと知らないメールアドレスで同じように扱う。どの試行も、パスワードやコードを確かめる前に数え、試行が成功したときだけその数を戻す。そのため、並行したリクエストで上限より多く確かめることはできない。数えられない試行は拒否する。成功してもカウンターは 0 に戻さない。

  | カウンター | 上限 | 15 分間の効果 |
  |---|---|---|
  | アカウント + クライアントのアドレス | 5 | その組を止める |
  | クライアントのアドレス | 20 | そのアドレスを止める |
  | アカウント、信頼済み端末の cookie のない試行 | 30 | 信頼済み端末の cookie のないリクエストについて、そのアカウントへのサインインを止める |
  | 1 つの保留のセッションでの二要素認証の失敗(誤ったコード、または `SEC-29` に通らないパスキー) | 5 | そのセッションを取り消す |
  | 1 つのアカウントでの二要素認証の失敗 | 10 | 信頼済み端末の cookie のないリクエストについて、二要素認証の確認を止める |
  | 1 つのセッションでの再認証の失敗 | 5 | そのセッションを取り消す |

  パスキーの確認は、コードとまったく同じように、同じ時点で数える。セッションで試行を数える条件付きの書き込みが、そのセッションのチャレンジも取り除く(`SEC-29`)。

  **信頼済み端末の cookie**(`__Host-ayumi_device`: 256 ビットのランダムな値、90 日、`Secure; HttpOnly; SameSite=Strict; Path=/`)は、サインインを最後まで終えた後と、`POST /auth/token/redeem` が成功したときに発行し、運用者にハッシュで保存する(多くても 10 個で、いちばん古いものを捨てる)。cookie が効くのは、そのハッシュが、リクエストが名乗る運用者に 90 日未満前に保存されたものである場合だけである。それ以外の値はないものとして扱う。知らないメールアドレスについては、cookie を保存した運用者と同じようにアカウント全体の制限を適用するので、2 つを見分けることはできない。リセットの使用とオーナーの復旧は、先にその運用者の保存した cookie を消す。cookie はそれ自体では何も与えない。持っている人を 2 つのアカウント全体の制限から外すだけである。これは、アカウントに間違ったパスワードを大量に送る攻撃者が、その持ち主を締め出せないようにするためである。同じ理由で、cookie が一度も保存されたことのない運用者(たとえば初期設定の後の最初のサインイン)にはアカウント全体の制限を適用しない。一度でも保存されたことのある運用者は、保存した cookie がすべて 90 日より古いか消されていても、制限の下にとどまる。アドレスごとの制限は常に適用する。

  保存にアクセスする前に、`/auth/login`、`/auth/sso/start`、`/auth/sso/callback`、`/auth/token/inspect`、`/auth/token/redeem` へのリクエストは、クライアントのアドレスごとのメモリ上の制限(瞬間 10、6 秒に 1 回)を通る。`redeem` はパスワードをハッシュにする前にトークンを調べ、ハッシュの計算は `SEC-01` の待ち行列を共有する。
- `SEC-03` **二要素認証。** 認証アプリ、パスキー(`SEC-29`)、またはその両方。どちらでも二つ目の段階を終えられ、どちらかを登録している間、運用者は登録済みとみなす。RFC 6238 の TOTP(SHA-1、6 桁、30 秒の刻み、前後 1 刻みの余裕)。1 つの時間の刻みは、運用者ごとに 1 回だけ受け付ける。160 ビットのシークレットは、`K_field` の下で、ランダムな 96 ビットのナンスと、関連データとしての運用者 ID を使って AES-256-GCM で暗号化して保存する。1 回限りの 16 文字のリカバリーコード 10 個(ランダムな 80 ビット、大文字の RFC 4648 base32、4 文字ずつ 4 組を `-` でつないで表示)を一度だけ表示し、16 文字の SHA-256 のハッシュとして保存する。入力は大文字でも小文字でも受け付け、空白とハイフンは無視する。リカバリーコードは、最初の二要素認証を登録したときに作り(認証アプリの `confirm` と `POST /auth/mfa/recovery-codes` でも作り直す)、どちらの方法とも一緒に使える。置き換えのシークレットは、確認されるまで候補である(§12.4)。`otpauth` の URI は発行者を `Ayumi <environment name>` とする。
- `SEC-04` **セッション。** セッションのトークンは 256 ビットのランダムな値で、保存するのはその SHA-256 だけである。cookie は `__Host-ayumi_session` で、`Secure; HttpOnly; SameSite=Strict; Path=/` を持つ。セッションは §12.4 の状態のどれかにある。保留のセッションの寿命は多くても 10 分である。`full` のセッションは、操作がないと 30 分で終わる(記録は多くても 60 秒に 1 回なので、セッションが最大 60 秒早く終わることがある)。また、パスワードの段階から数えて 12 時間の絶対的な寿命を持つ。状態が運用者の現在の登録と食い違うセッション — `AYUMI_MFA=required` の間の、二要素認証のない運用者の `full` のセッションを含む — は認証されない。`X-Ayumi-Background: 1` を持つリクエストは認証されるが、無操作の時間を延ばさない。状態が変わるたびと再認証のたびに新しいトークンを発行する。セッション ID(`ses_…`)は変わらない。運用者は多くても 10 個の `full` のセッション(いちばん古いものを取り消す)と、多くても 3 個の保留のセッション(いちばん古い保留のものを取り消す)を持つ。保留のセッションが `full` のセッションを押し出すことはない。サインアウトはセッションを取り消す。ロールや状態の変更と、資格情報のリセットの使用は、運用者に `sessionsValidAfter` を設定する。これは、トークンがその時刻以前に発行されたすべてのセッションを無効にする。新しい区切りは前の区切りより少なくとも 1 ms 後で、トークンの発行時刻は、検証に使った運用者のドキュメントを読んだ時刻である。そのため、古いパスワードを確かめたサインインが、その間に行われた変更より長く生き残ることはない。運用者自身が行ったパスワードや二要素認証の変更もこれを設定し、同じ応答の中で、操作しているセッションのトークンを発行し直す。そのため、終わるのは他のセッションだけである(§12.4)。公開の URL がループバックの場合、cookie の名前は `ayumi_session` と `ayumi_device` で、`Secure` を付けない。
- `SEC-05` **リクエストの偽造。** メソッドが `GET` でも `HEAD` でもない管理のリクエスト — サインインとトークンの使用を含む — はすべて、`Content-Type: application/json`、公開のオリジンに等しい `Origin`、そしてブラウザが送る場合は `Sec-Fetch-Site: same-origin` を持たなければならない(**MUST**)。cookie で認証する場合は、さらに、セッションの CSRF トークンに等しい `X-Ayumi-Csrf` を持たなければならない(**MUST**)(`base64url(HMAC-SHA-256(K_csrf, sessionId))` で、`ses_…` の ID を使う。これはセッションのトークンを発行し直しても変わらない。一定時間で比較する)。違反は `403 csrf_failed` である。管理 API は CORS のヘッダーを送らない。
- `SEC-06` **直近の認証。** *reauth* の印の付いたエンドポイントは、パスワード — 登録していれば、コードかパスキーによる二要素認証も — が、サーバーの時計でリクエストより 10 分(600,000 ms)未満前に、このセッションで確認されていることを必要とし、そうでなければ `403 reauth_required` である。サーバーの時計より後の認証時刻は数えない。パスワードでのサインインを最後まで終えたことも数える。シングルサインオン(`SEC-27`)によるサインインは、二要素認証で終えたときだけ数える。二要素認証なしにシングルサインオンで `full` になったセッションは、`POST /auth/reauth` が成功するまで、直近に認証したことにならない。
- `SEC-07` 招待とリセットのための **資格情報のトークン** は、43 文字の base64url で書いた 256 ビットのランダムな値で、デコードした 32 バイトの SHA-256 として保存し、1 回限りで、72 時間有効である。同じ運用者に新しいものを発行すると、前のものは無効になる。運ぶのは URL のフラグメントとリクエストボディの中だけである。**招待** を使うと、パスワードを設定し、状態を `invited` から `active` に変える。**リセット** を使うと、パスワードを置き換え、二要素認証 — 認証アプリ、すべてのパスキー、パスキーのユーザーハンドル — とそのリカバリーコードと保存した信頼済み端末の cookie を取り除き、`sessionsValidAfter` を設定する。二要素認証が必須なら、次のサインインは `pending_enrollment` になる。したがって、リセットはアカウントを乗っ取る手段になりうる。そのため §10.2 は誰が発行できるかを制限し、コンソールは次のサインインで発行した人を表示する。`credentialsIssuedBy` と `credentialsIssuedAt` は、使用のときにトークンの発行者と時刻から書き、オーナーの復旧で消す。運用者自身によるパスワードや二要素認証の変更は、これらに決して触れない。
- `SEC-08` **最初のオーナーと復旧。** 環境の目印が初期設定済みを示していない間、API は `AYUMI_BOOTSTRAP_ADMIN_EMAIL` と `AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH` から 1 人のオーナーを作り、初期設定を済みにする。その後これらの変数は無視する。`AYUMI_RECOVERY_OWNER_EMAIL` と `AYUMI_RECOVERY_PASSWORD_HASH` が設定されていて、その組がまだ適用されていなければ、API はそのアドレスをそのパスワードの有効なオーナーにし、その二要素認証(認証アプリ、パスキー、ユーザーハンドルを含む)を取り除き、そのセッションを取り消し、その組を適用済みとして記録し、監査ログの項目を書く。したがって復旧には、クラウドアカウントへのデプロイの権限が必要で、跡が残る。どちらも開始のときに適用する。そのときデータベースに届かなければ、そのインスタンスの最初のサインインと最初のセッションの認証の前に適用する。環境の目印がインスタンスの設定と一致しない間は、何も適用しない。
- `SEC-09` **API キー** は `Authorization` ヘッダーでだけ受け付け、SHA-256 のダイジェストを一定時間で比べて検証し、必ず期限を持ち、決してログに書かない。
- `SEC-29` **パスキー。** 運用者は、`SEC-03` の認証アプリと並べて、またはその代わりに、パスキー(W3C の Web Authentication)を二要素認証として登録できる。どちらでも、二つ目の段階(`POST /auth/mfa/verify`)と再認証(`SEC-06`)を終えられる。パスキーがパスワードやシングルサインオンの段階の代わりになることはない。
  - **リライングパーティー。** リライングパーティー ID は `AYUMI_PUBLIC_URL` のホスト名、期待するオリジンは公開オリジンで、文字列として完全一致で比べる。リライングパーティー名は `Ayumi <environment name>` である。ほかの設定はない。ブラウザーは IP アドレスをリライングパーティー ID として受け付けないので、パスキーにはホスト名(`localhost` を含む)を持つ公開 URL が必要である。コンソールの `Permissions-Policy`(`SEC-48`)は `publickey-credentials-create` と `publickey-credentials-get` を挙げないので、これらはコンソール自身のオリジンで許されたままである。
  - **保存するデータ。** 運用者の資格情報に、登録のオプションを最初に求めたときに作り `user.id` として送る 32 バイトのランダムなユーザーハンドルと、多くても 10 個のパスキーを保存する。各パスキーは、ID `pk_…`、名前、資格情報 ID(16–1,023 バイト)、公開の JWK としての公開鍵、アルゴリズム(`-7` ES256、`-8` Ed25519 の EdDSA、`-257` RS256)、署名カウンター、ブラウザーが知らせたトランスポート(`ble`、`hybrid`、`internal`、`nfc`、`smart-card`、`usb` だけを、多くても 8 個残す)、バックアップ可能とバックアップ済みの印、作成と最後の使用の時刻を持つ。ブラウザーから受け取ったほかのものは保存しない。
  - **チャレンジ。** オプションのリクエストのたびに 32 バイトのランダムな値を作り、その SHA-256 を、目的(`registration` または `authentication`)と 5 分後の期限と一緒にセッションの記録に保存する。1 つのセッションが持つチャレンジは 1 つで、新しいオプションのリクエストはそれを置き換える。確認のたびに、その後成功しても失敗しても、まず条件付きの書き込みでセッションからチャレンジを取り除くので、1 つのチャレンジで試せるのはちょうど 1 回である。チャレンジがない、期限切れ、目的が違う、またはその SHA-256 が保存したものと違う(一定時間で比べる)ときは、確認は失敗する。
  - **クライアントデータ。** `clientDataJSON` は多くても 4 KiB の UTF-8 の JSON で、登録では `type` が `webauthn.create`、認証では `webauthn.get` であり、`challenge` を base64url で持ち、`origin` が期待するオリジンと等しく、`crossOrigin` がないか `false` で、`topOrigin` を持たない。ほかのメンバーは無視する。
  - **登録。** オプションは、`attestation: "none"`、ES256・EdDSA・RS256 をこの順に並べた `pubKeyCredParams`、`authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" }`、その運用者のパスキーを並べた `excludeCredentials`、`timeout: 300000`、メールアドレスの `user.name`、表示名(空ならメールアドレス)の `user.displayName` である。確認: アテステーションオブジェクトは多くても 16 KiB で、厳格な CBOR のデコーダーで読む — 長さを先に示す形だけ、タグなし、浮動小数点も `false`・`true`・`null` 以外の単純値もなし、整数は ±(2^53 − 1) の範囲、テキストは正しい UTF-8、マップのキーは整数かテキストで重複しない、深さは 8 段まで、要素は 1,024 個まで、値の後にバイトを残さない。それはちょうど `fmt`(テキスト)、`attStmt`(マップ)、`authData`(バイト列)を持つマップである。認証器データは、リライングパーティー ID の SHA-256 で始まり、ユーザーの存在と資格情報データの印を持ち、バックアップ済みの印はバックアップ可能の印と一緒のときだけ持ち、`rawId` と等しい 16–1,023 バイトの資格情報 ID を持ち、公開鍵と、拡張の印があればデコードして無視する拡張のマップとの直後でちょうど終わる。公開鍵は、その種類に必要なラベルだけを持つ COSE の鍵で、種類・曲線・アルゴリズムがそろっていなければならない: ES256 では 32 バイトの座標を持つ P-256 の EC2、EdDSA では 32 バイトの鍵を持つ Ed25519 の OKP、RS256 では先頭に 0 のバイトを持たない 2,048–4,096 ビットの法と 1–8 バイトの指数を持つ RSA。Web Crypto がそれを取り込めなければならない。`fmt` と `attStmt` は確かめない: アテステーションは信用しないので、パスキーが示すのは同じ認証器がまた使われていることであり、誰が作ったものかではない。ユーザーの検証は求めるが必須にはしない。パスキーはパスワードの後の二要素認証だからである。その運用者がすでに持つ資格情報 ID は断る。
  - **認証。** オプションは、その運用者のパスキーとそのトランスポートを並べた `allowCredentials`、`userVerification: "preferred"`、リライングパーティー ID、`timeout: 300000` である。確認: 認証器データは多くても 1 KiB、署名は多くても 1 KiB。クライアントデータは上のとおり。認証器データは、リライングパーティー ID の SHA-256 で始まり、ユーザーの存在の印を持ち、資格情報データの印を持たず、保存したバックアップ可能の印を保ち、バックアップ済みの印はそれと一緒のときだけ持ち、拡張の印があれば拡張のマップの直後でちょうど終わる。`rawId` はその運用者のパスキーの 1 つを指す。`userHandle` があれば、その運用者のユーザーハンドルと等しい(一定時間で比べる)。`authenticatorData ‖ SHA-256(clientDataJSON)` に対する署名を、保存した鍵で確かめる — ES256 は厳格な DER の符号化から SHA-256 の P-256 の ECDSA、EdDSA は Ed25519、RS256 は SHA-256 の RSASSA-PKCS1-v1_5。保存した署名カウンターか新しいものが 0 でなければ、新しいものが大きくなければならず、そうでなければ試行は失敗する。増えないカウンターは、認証器が複製されたことを疑わせるからである。新しいカウンター、バックアップ済みの印、使用の時刻は、その段階を終える条件付きの書き込みで、カウンターをもう一度確かめた上で保存する。
  - **名前と上限。** 名前は前後の空白を除いて 1–64 文字で、制御文字を含まない。リクエストの資格情報は §12.4 のとおりに制限する。`clientExtensionResults`(多くても 16 メンバー)と `authenticatorAttachment` は受け付けて無視する。上の 6 つ以外のトランスポートは捨てる。
- `SEC-27` **シングルサインオン。** `AYUMI_OIDC_ISSUER` が設定されている間、運用者はその 1 つの OpenID Connect の発行者を通してもサインインできる。認可コードフロー、PKCE(`S256`)、`state` と `nonce` を使い、リダイレクト URI `<AYUMI_PUBLIC_URL>/admin/` を登録したコンフィデンシャルクライアント(クライアントシークレットを持つクライアント)として動く。ほかのプロトコルにも、2 つ目の発行者にも対応しない。
  - **発行者と外向きのリクエスト**(`PRIV-01`)。発行者は文字列としてそのまま比べる。API がリクエストを送る先は 3 つだけである: ディスカバリー文書 `<issuer>/.well-known/openid-configuration`(接尾辞を付ける前に、発行者の最後の `/` を取り除く)と、この文書が示す `token_endpoint` と `jwks_uri`。どのリクエストも `https:`(§18.2 のローカルの緩和の下では、ループバックのホストへの `http:` も)を使い、リダイレクトをたどらず、cookie を送らず、5 秒で打ち切り、答えが JSON のメディアタイプ(`application/json` または `application/<name>+json`)の `200` でないとき、または読む途中で 64 KiB を超えたときは拒否する。ディスカバリー文書は、設定した発行者そのものを示し、`authorization_endpoint`、`token_endpoint`、`jwks_uri` を、ユーザー情報もフラグメントもなく、上のスキームの規則に合う絶対 URL で示し、`response_types_supported` があれば `code` を、`code_challenge_methods_supported` があれば `S256` を含み、`token_endpoint_auth_methods_supported` で `client_secret_basic`(一覧がないときはこれを使う)か、そうでなければ `client_secret_post` を許していなければならない(**MUST**)。ディスカバリー文書と鍵の一覧は、メモリに多くても 1 時間置く。同時のリクエストは 1 回の取得を共有する。置いてある鍵の一覧にない鍵 ID があれば、多くても 1 分に 1 回取り直す。失敗した取得は置かず、`503 unavailable` を答える。
  - **流れ。** `POST /auth/sso/start` は 256 ビットのランダムな値 `f` を取り、`state`、`nonce`、PKCE の `code_verifier` を、名前 `state`、`nonce`、`verifier` で `base64url(HMAC-SHA-256(K_sso, "<name>\n" + base64url(f)))` として導出する。コードチャレンジは `base64url(SHA-256(code_verifier))` である。流れの cookie `__Host-ayumi_sso`(公開 URL がループバックのときは `Secure` のない `ayumi_sso`)を `Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=600` で設定し、値は `base64url(t ‖ f ‖ HMAC-SHA-256(K_sso, "ayumi:sso-flow:v1" ‖ t ‖ f))` で、`t` は発行時刻のミリ秒を 8 バイトのビッグエンディアンで表したものである。答えは、認可エンドポイントのクエリに `response_type=code`、`client_id`、`redirect_uri`、`scope=openid email`、`state`、`nonce`、`code_challenge`、`code_challenge_method=S256` を加えたものである。保存は読まない。`POST /auth/sso/callback` は、流れの cookie がちょうど 1 つあり、その MAC が(一定時間の比較で)正しく、発行から 10 分未満で、発行時刻がサーバーの時計より 60 秒を超えて先でもなく、そこから導いた `state` が送られたものと(一定時間の比較で)等しいときを除き、`401 unauthenticated` を答える。コールバックのどの答えも流れの cookie を期限切れにする。それから API はトークンエンドポイントでコードを引き換え(`grant_type=authorization_code`、`code`、`redirect_uri`、`code_verifier` とクライアントの認証)、ID トークンを検証し、流れを使用済みとして記録する: 種類 `sso_flow` のスロットルの記録を、なければだけ書き、10 分置く。すでに記録された流れは断るので、同じ cookie とコードでもコールバックを繰り返し使えない。
  - **ID トークン。** JWS のコンパクト形式で多くても 16 KiB。ヘッダーの `alg` は `RS256` か `ES256` で(それ以外は `none` も含めて断る)、`crit` を持たない。鍵は、鍵の一覧のうち `kid` がヘッダーのものと等しいもの — `kid` がなければ、合う唯一の鍵 — で、`RS256` なら `kty` が `RSA` で法(modulus)が 2,048 ビット以上、`ES256` なら `kty` が `EC` で `P-256`、`use` がないか `sig`、`alg` がないかヘッダーと同じものである。調べる鍵は多くても 50 個。署名は Web Crypto で検証する。それから: `iss` が発行者と等しい。`aud` がクライアント ID と等しいか、それを含む配列である。`azp` があるとき、または `aud` が 2 つ以上のときは、`azp` がクライアント ID と等しい。`exp` がサーバーの時計から 60 秒引いたときより後である。`iat` が時計に 60 秒足したときより後でなく、時計から 10 分引いたときより前でない。`nonce` が流れのものと(一定時間の比較で)等しい。`sub` が空でない文字列である。`email` が §10.2 の規則のメールアドレスで、小文字にして比べる。`email_verified` が JSON の値 `true` である。ほかのクレーム — `amr` と `acr` も — は無視する。コード、トークン、クレームは決して保存もログへの記録もせず、`sub` も持たない(`PRIV-12`)。
  - **運用者。** シングルサインオンは、運用者を作ることも、招待することも、有効にすることも、変えることも決してない。続けるのは、`AYUMI_OIDC_ALLOWED_DOMAINS` が空か、メールアドレスの最後の `@` より後の部分を含み、かつそのアドレスの運用者が存在して `active` であるときだけである。それ以外は `401 unauthenticated` である。セッションは、パスワードと同じ状態で始まる(§12.4): 二要素認証を登録していれば `pending_mfa`、二要素認証が必要で未登録なら `pending_enrollment`、それ以外は `full`。そのため環境が二要素認証を必要とするときは、発行者が自分の方式について何と言おうと、Ayumi 自身の二要素認証が必ずかかる。直近の認証は `SEC-06` に従う。
  - **回数の制限と監査。** `SEC-02` のカウンターを適用する: アドレスのカウンターは流れの cookie を調べる前に確かめて数え、ID トークンがメールアドレスを示したら、運用者を探す前にその組とアカウントのカウンターを確かめて数える。信頼済み端末の cookie とアカウント全体の規則はパスワードとまったく同じである。断ったときは数を残し、成功したら取り消す。発行者につながらないときも、推測ではないので取り消す。二要素認証なしにシングルサインオンだけで終えたサインインは、パスワードのサインインと同じように、詳細 `method: "sso"` を付けて監査する(`SEC-70`)。
- `SEC-28` **パスワードでのサインインの切り替え。** `AYUMI_PASSWORD_SIGN_IN=off` は、シングルサインオンと一緒のときだけ受け付ける。オフの間、`POST /auth/login` は `AYUMI_RECOVERY_OWNER_EMAIL` 以外のすべてのメールアドレスを、知らないアドレスと同じに扱う — 同じ数え方、ダミーの検証、`401 unauthenticated` — ので、`SEC-08` のオーナーの復旧は動き続け、発行者が止まっても誰も締め出されない。パスワードは、招待・リセット・復旧で設定し、再認証(`SEC-06`)にも使い続ける。再認証に発行者は要らない。

### 16.3 メッセージの内容

- `SEC-10` 内容は、保存する前に、すべての書き込みの経路(作成、更新、複製、インポート)でサニタイズする。
- `SEC-11` サニタイズは、要素・属性・URL のスキーム・セレクター・CSS の @ ルール・プロパティ・関数について許可リストに基づき(§8.2–§8.4)、解析した構造の上で行い、テキストの上では決して行わない。
- `SEC-12` URL の確認は、WHATWG の URL パーサーで、完全にデコードした値に対して行う(§8.3)。
- `SEC-13` どの描画のサーフェスも、作者が用意したスクリプトを実行しない。アプリの文書の中の唯一のスクリプトは Ayumi のブリッジで、そのハッシュによって許可される。
- `SEC-14` 文字列にしたスタイルシートは、`<` もバックスラッシュも決して含まない。
- `SEC-15` テンプレート変数は、解析済みの木の上で、テキストと 3 つのテキストに似た属性の中でだけ差し込む(§8.5)。
- `SEC-16` 保存した内容は、サニタイザーのポリシーのバージョンと内容ポリシーのハッシュを記録し、どちらかが動いている値と違えば、配信の前にもう一度サニタイズする。
- `SEC-17` Web クライアントは入れ子になった 2 つのシャドウルートの中に描画し、スタイルは構築可能なスタイルシートを通してだけ適用し、Trusted Types が強制されていればそのポリシーを使い、差し込む前にマークアップをもう一度ふるいにかけ、§14.3 に挙げた項目以上にホストページのポリシーを緩めることを必要としない。
- `SEC-18` アプリの Web ビューは §8.7 のとおりに設定する。
- `SEC-19` コンソールのライブプレビューは、`allow-scripts` も `allow-same-origin` も持たない `<iframe sandbox>` の中に内容を描画する。どのプラットフォームでも、箱・背景・閉じるボタンを持つのは作者の内容ではなくサーフェスのフレームである(§8.6)。そのため、メッセージが画面全体を覆ったり、自分の出口を消したりすることはできない。

### 16.4 認可と変更の管理

- `SEC-20` 認可は、すべての管理のエンドポイントについてサーバーで強制し、既定は拒否とする: まずセッションの状態、次に権限、次に直近の認証を確かめる。コンソールが操作を隠すことは、決して対策そのものではない。
- `SEC-21` 同時の編集は `version` で検出する(§7.9)。
- `SEC-22` 承認が `required` のとき、§7.9 のとおりの二人による公開。セグメントのルールを含め、レビューしたものそのもののハッシュに結び付ける。
- `SEC-23` §10.2 のロールの管理の決まり。
- `SEC-24` §10.3 の API キーの制限。
- `SEC-25` 次の操作には再認証を求める: 運用者の招待・変更・リセット。API キーの作成。プロフィールの書き出しと消去。パスワードや二要素認証の変更。単独承認ルールの下での自分の提出の承認。
- `SEC-26` **管理用の接続元のアドレスの許可一覧。** `AYUMI_ADMIN_ALLOWED_ADDRESSES` は、CIDR 表記のアドレスの範囲を 50 個まで持つ。範囲は、10 進のドット区切りの IPv4 アドレス(0–255 の数 4 つ、先頭のゼロなし)に `/` と 0–32 の接頭辞の長さを続けたもの、または 16 進のグループの IPv6 アドレス(各 1–4 桁、1 つ以上のグループを表す `::` は多くても 1 つ、IPv4 の部分やゾーンなし)に `/` と 0–128 の接頭辞の長さを続けたものである。接頭辞の長さに先頭のゼロは付けず、接頭辞より後のアドレスのビットはゼロとする(`203.0.113.7/24` ではなく `203.0.113.0/24`)。空の一覧は何も制限しない。空でない一覧は、パスが `/v1/admin` か `/v1/admin/` で始まるすべてのリクエストに当てはまる: `SEC-40` のエッジの確認の後、ルートの決定・認証・ボディの読み取り・制限・すべての保存の操作より前に、クライアントのアドレス(`SEC-36`。IPv6 アドレスを /64 の接頭辞にする前のもの。IPv4 を写した IPv6 アドレスは、その IPv4 アドレスとして扱う)が分からないか、どの範囲にも入らないリクエストは `403 address_not_allowed` で答える。IPv4 の範囲は IPv6 アドレスを決して含まず、逆も同じなので、すべてのアドレスを許すには `0.0.0.0/0` と `::/0` の両方を書く。種別 `production` の環境には空でない一覧が必要である: 一覧がなければ API は起動せず(§18.2)、`ayumi-cx init`(§20.1)とインフラのモジュール(§19.1)もそのような環境を拒否する。どこからでも入れることは、いつも書かれた選択になる。ほかのパス(`/v1/health`、`/v1/events`、`/v1/decide`、`/v1/server/*`、コンソール自身のファイルを含む静的ファイル)は制限しない。拒否は監査の記録にせず、アドレスと一緒にログへ記録することもない(`SEC-47`)。

### 16.5 公開 API

- `SEC-30` どの入力も、使う前に §3.2 の上限を持つスキーマで検証する。検証の失敗が、問題の値をそのまま返すことは決してない。
- `SEC-31` クライアントキーはプラットフォームごとで、一定時間で比較する。`web` のキーは許可したオリジンに結び付ける。クライアントキーは識別子であって秘密ではない: それだけで許可されるのは、新しい訪問者か呼び出した本人の訪問者についてイベントを記録することだけである。
- `SEC-32` §12.2 と §12.3 のレート制限はメモリ上に持つ。§11.5 の範囲の決まった例外 1 つを除き、認証・検証・制限を通るまで、リクエストが保存の書き込みを起こすことはない。
- `SEC-33` 本人証明(§5.4)。既定で必須。
- `SEC-34` 決定トークン(§9.4)は、お知らせのイベントを、その訪問者への実際の決定に結び付ける: 1 つのトークンが数えられるのは多くても 1 回の露出と 1 回のインプレッションで、異なるクリックのイベントはどれも数え、繰り返されたイベント ID は 1 回だけ数える。
- `SEC-35` `/v1/*` の CORS は明示的な許可リストを使い、`*` も資格情報も決して使わない。静的なクライアントのスクリプトファイルは設計上公開のもので、`Access-Control-Allow-Origin: *` 付きで配信する。`ayumi-manifest.json` はそうではない。
- `SEC-36` **クライアントのアドレス。** 制限、試行回数の制限、管理用の接続元のアドレスの許可一覧(`SEC-26`)が使うアドレスは、エッジが設定する `AYUMI_CLIENT_ADDRESS_HEADER` が示すヘッダーから、エッジのシークレットを検証した後でだけ取る。エッジがない場合は、`X-Forwarded-For` の右から `AYUMI_TRUSTED_PROXY_HOPS` 番目の項目である(0 = ソケットのアドレス)。ポートは取り除き、IPv6 アドレスは /64 の接頭辞にする。アドレスを決められないリクエストは 1 つのキーを共有する。アドレスは決して保存もログへの記録もしない(`PRIV-02`)。
- `SEC-37` **費用の上限。** どのインフラのモジュールも明示的な最大値を設定し、それぞれ §19 に示す既定値を持つ変数とする: AWS では API のステージのリクエストの速さと、表のオンデマンドの読み取り・書き込みの最大スループット。GCP ではインスタンスの数と 1 インスタンスのリクエストの同時実行数。Azure ではレプリカの数(HTTP のスケールのルールの同時実行数は、別のレプリカを始める時期を決めるだけだからで、`warnings` の出力がそう伝える)。Firestore と Cosmos DB のサーバーレスには運用者が設定できるスループットの上限がないので、そこでのデータベースの費用は、インスタンス × 同時実行数と §4.4 の 1 リクエストあたりの保存操作の回数の上限だけで抑えられる。それらのモジュールは `warnings` の出力でそう伝え、請求の予算のアラートを勧める。AWS では関数のインスタンスごとに制限の状態を持つので、§12.2 の制限は 1 つのクライアントをゆるくしか抑えず、確実な上限はステージの制限である。応答の大きさは §9.2 で、アップロードした画像の大きさは §3.2 で抑える。アップロードした画像へのリクエストは認証を持たない: AWS では、エッジとストアにしか届かない。GCP と Azure では、エッジがキャッシュから答えなかったリクエストは 1 つずつインスタンスに届く。インスタンスがストアを読むのは、1 つの画像について多くても 1 分に 1 回、存在しない画像について 30 秒に 1 回で、同時に送る画像は多くても 32 個である(§8.8)。そのため、これらのリクエストもインスタンス × 同時実行数の内側に収まる。したがって攻撃者は費用をこれらの最大値まで押し上げることはできても、最大値を上げることはできない。README はクラウドごとに、最大値がどれくらいになるかを示す。書き出しが有効なとき、書き出しワーカーの読み取りは平均で多くても `AYUMI_EXPORT_READ_BYTES_PER_SECOND`(AWS では表の読み取りの最大スループットの 4 分の 1)で、写しのドキュメントは書き込みの最大値の一部を使う(§11.7)。
- `SEC-38` ボディの大きさの上限は、リクエストを読んでいる最中、解析の前に強制する。16 段より深く入れ子になった JSON は `400 validation_failed` で拒否する。深さは解析の前に測る。
- `SEC-39` **アップロードした画像**(§8.8)。画像の種類は、バイト列だけ — 先頭のバイト列と構造 — から決め、名前や申告された種類からは決して決めない。保存するのは PNG、JPEG、GIF、WebP だけで、画像をどの種類として配信するかは、この判定だけで決まる。これらの形式のファイルも、コメントやテキストのチャンク、JPEG では最初のスキャンより後ろに、任意のバイト列を持てる。そのため、保存したファイルが文書として解釈されないことを保証するのは応答である: 拡張子で決まる画像の種類、`nosniff`、`Content-Disposition: attachment`、ポリシー `default-src 'none'; frame-ancestors 'none'; sandbox`。エッジがストアを直接配信する場合、エッジはクエリ文字列もヘッダーも cookie もストアに渡さないので、リクエストによって、ストアが答える種類や `Content-Disposition` を変えることはできない。バイト数、辺、ピクセル数についての §3.2 の上限は何かを書き込む前に強制し、環境ごとの上限は書き込みの時点で強制する。キーとファイル名は、バイト列の SHA-256 と検出した種類から作る。運用者が渡したものが、キー、パス、応答ヘッダーの一部になることはなく、ある URL の中身が置き換えられることも決してない。画像は、内容が名前を挙げるより前にアップロードする: 保存済みでない画像の名前を挙げている内容は、保存・提出・承認・公開のときに拒否し、お知らせがすでに名前を使っている画像はアップロードできない(`SEC-22`)。

### 16.6 インフラとシークレット

- `SEC-40` `AYUMI_EDGE=required` のとき、API は、`X-Ayumi-Edge-Auth` ヘッダーがエッジのシークレットに(一定時間の比較で)一致しないすべてのリクエストを `403 edge_required` で拒否する。ただし、パスが文字どおり `/v1/health` の `GET` リクエストは除く(別のメソッドや、パスをエンコードした書き方にはヘッダーが要る)。Node.js のエントリーポイントは、自分が配信する静的ファイルにも同じ確認を行う(`403`)。エッジはオリジンへのリクエストにこのヘッダーを加え、クライアントのアドレスのヘッダーを上書きする。
- `SEC-41` モジュールが設定するすべての待ち受けで TLS 1.2 以降。HTTP は HTTPS にリダイレクトする。API 自身が `Strict-Transport-Security` を送る(§12.1)。プロバイダーの既定のホスト名が TLS のポリシーを決める場合、モジュールは `warnings` の出力でそう伝える。AWS の `production` の環境には独自ドメインが必要である。
- `SEC-42` アップロードした画像のオブジェクトストアは非公開で、エッジか API の実行時の ID だけが読め、誰でも読める状態にも、書ける状態にも、一覧できる状態にも決してしない。書き出し用のストアは `SEC-87` に従う。静的な資源はシークレットを含まない。
- `SEC-43` 実行時の ID は、必要な操作と資源だけを持つ: 1 つのデータベースの読み書き、自分のシークレットの読み取り、自分のログへの書き込み、そしてアップロードした画像の 1 つのストアについて、API が使うオブジェクトの操作(書き込みと削除。読み取りは API が画像を配信する場合だけ)を、そのストアの範囲で持つ。プッシュ送信ワーカーは自分の ID を持ち、同じデータベース、シークレット、ログへのアクセスを持ち、画像のストアへのアクセスは持たない。それを起動する ID は、それを起動することしかできない。Google Cloud では、プッシュ送信ワーカーの ID — 自分のサービスアカウント、または AWS のロールや Azure のマネージド ID からフェデレーションした ID — は、Firebase のプロジェクトに、`cloudmessaging.messages.create` という 1 つの権限だけを持つカスタムロールを 1 つ持ち、ほかには何も持たない。クラウドがこれらの操作を既定のロールの一部としてしか提供しない場合(GCP)は、そのロールをその 1 つのストアの範囲で与え、ほかに何を含むかを §19.3 に書く。書き出しワーカーは `SEC-87` に従う。ワイルドカードの資源も管理者のロールもない。
- `SEC-44` **シークレット**(マスター・トークン・本人証明用のシークレット、初期設定と復旧のためのパスワードのハッシュ、シングルサインオンのクライアントシークレット)は、デプロイのときに作るか渡し、プロバイダーのシークレットストアに置き、実行時に読む。コミットしたファイルにも、`.tfvars` にも、Terraform の状態にも決して現れない: モジュールは一時的な値と書き込み専用の引数を使う。エッジのシークレットは唯一の例外で — エッジの設定の一部でなければならない — そのため状態ファイルはシークレットとして扱う(§19.1)。
- `SEC-45` データは、プロバイダーが管理する鍵で保存時に暗号化する。
- `SEC-46` データベースは、既定でポイントインタイムリカバリーを有効にし、削除の保護をかける。
- `SEC-47` ログは、リクエスト ID、ルートのテンプレート、状態コード、所要時間を持つ構造化した JSON である。リクエストボディ、クエリ文字列、訪問者やユーザーの識別子、クライアントのアドレス、資格情報、トークンは決して含まない。クライアントのアドレスを記録してしまうプラットフォームのリクエストログは、モジュールが無効にするか対象から外す。保持期間は設定できる(既定 30 日)。
- `SEC-48` 静的な応答は `X-Content-Type-Options: nosniff` と `Referrer-Policy: no-referrer` を持つ。コンソールのファイルはさらに、`SEC-56` のポリシー、`X-Frame-Options: DENY`、`Cross-Origin-Opener-Policy: same-origin`、カメラ・マイク・位置情報・支払いを拒否する `Permissions-Policy` を持つ。クライアントのファイルは §14.3 のヘッダーを持つ。アップロードした画像は §8.8 のヘッダーを持つ。
- `SEC-49` エッジのある環境では、環境ごとに Web アプリケーションファイアウォールやエッジのレート制限を有効にできる。エッジのある種類 `production` の環境では既定で有効であり、運用者は新しいポリシーの代わりに手持ちのポリシーを付けられる。

### 16.7 鍵

用途ごとの鍵は、マスターシークレットから HKDF-SHA-256 で導出する。`salt` = 環境の名前、`info` = `ayumi/<purpose>/v1`、32 バイトで、`<purpose>` は鍵の名前から `K_` を除き、`_` を `-` と書いたものである(`user`、`property`、`assign`、`field`、`csrf`、`throttle`、`audit`、`audit-target`、`handle`、`meta`、`sso`、`push-field`、`push-index`、`push-receipt`、`export`、そして `K_token` には `token`。これはトークンのシークレットから同じ方法で導出する)。1 つの鍵を 2 つの用途に使うことは決してない。

| 鍵 | 用途 | 導出元 |
|---|---|---|
| `K_user`、`K_property` | 仮名(§5.2) | マスターシークレット |
| `K_assign` | アームの割り当て(§7.7) | マスターシークレット |
| `K_field` | 二要素認証のシークレットの暗号化 | マスターシークレット |
| `K_csrf` | CSRF トークン | マスターシークレット |
| `K_throttle` | サインインの試行回数の制限のキー、運用者のメールアドレスの索引 | マスターシークレット |
| `K_audit` | 監査ログのチェーン(`SEC-72`) | マスターシークレット |
| `K_audit_target` | 監査ログの項目のプロフィールの対象(`SEC-71`) | マスターシークレット |
| `K_handle` | プロフィールのハンドル、そのセッションへの結び付き、プロフィールの履歴・書き出し・消去のカーソル(§12.4) | マスターシークレット |
| `K_meta` | 環境の目印の確認用の値と復旧のフィンガープリント | マスターシークレット |
| `K_sso` | シングルサインオンの流れの cookie、`state`、`nonce`、PKCE の verifier(`SEC-27`) | マスターシークレット |
| `K_push_field` | プッシュのトークンの暗号化(§7.12) | マスターシークレット |
| `K_push_index` | プッシュのトークンの索引のキー(§7.12) | マスターシークレット |
| `K_push_receipt` | プッシュの受け取りの記録のハッシュ(§7.14) | マスターシークレット |
| `K_export` | 書き出しの行と消去の記録の鍵付きの値(§11.7)。API だけが使う | マスターシークレット |
| `K_token` | 決定トークン(§9.4)とプッシュの開封トークン(§7.15)。`t` で区別する | トークンのシークレット |
| — | 本人証明(§5.4) | 本人証明用シークレット。HMAC の鍵として使う |
| — | エッジのヘッダー(`SEC-40`) | エッジのシークレット。そのまま比較する |

- シークレットは、パディング付きの標準の base64(RFC 4648 §4)で書いた少なくとも 32 バイトのランダムな値である。どの用途でもデコードしたバイト列を使う。HKDF は、デコードしたシークレットを入力の鍵の材料とし、`salt` と `info` の UTF-8 のバイト列を使う。
- トークン・本人証明・エッジのシークレットは **ローテーション** できる: その設定は `current` または `current,previous` を受け付ける。新しい値は 1 つ目で作り、両方を受け付ける。
- マスターシークレットはバージョン 1 ではローテーションできない(§1.5)。値が変わったことは環境の目印が検出する。

### 16.8 アプリケーションの堅牢化

- `SEC-50` どのパッケージでも、動的なコードの評価(`eval`、`new Function`、文字列のタイマー)を使わない。
- `SEC-51` シークレットと個人データは、ログ、エラーメッセージ、監査ログの詳細に決して書かない。
- `SEC-52` 運用者や訪問者の入力から正規表現を作ることはなく、そのような入力への照合は線形時間で行う。
- `SEC-53` CSV の数式の無害化(§11.6)。
- `SEC-54` `__proto__`、`prototype`、`constructor` という名前の属性やマップのキーは拒否する。動的なキーを持つレコードはプロトタイプなしで作る。
- `SEC-55` シークレット、トークン、ダイジェスト、コードの比較はすべて一定時間で行う。
- `SEC-56` 管理コンソールのポリシー: `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; style-src-attr 'none'; img-src 'self' data: <asset origins>; font-src 'self'; connect-src 'self'; frame-src 'self' about:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`。インラインの `<style>` 要素を許すのは、サンドボックス化したプレビューのフレームが必要とするからだけである。インラインのスクリプトも第三者のオリジンもない。
- `SEC-57` 失敗したら閉じる: 決定中の保存や描画のエラーでは、そのお知らせのメッセージを返さない。無効な設定や弱い設定では、API は起動しない(§18)。
- `SEC-58` §18.2 の起動時の確認。
- `SEC-59` エラーの応答には、スタックトレース、ファイルのパス、問い合わせの文、ドライバーのメッセージを決して含めない。

### 16.9 サプライチェーン(依存物の供給経路)

- `SEC-60` ロックファイルをコミットし、CI はロックファイルを固定してインストールする。
- `SEC-61` すべてのパッケージで、依存物のインストールスクリプトを無効にする。
- `SEC-62` 新しく公開された依存物のバージョンは、3 日間は採用しない。
- `SEC-63` Web クライアントは、変更しないバージョン付きのファイルとして、Subresource Integrity の値(`sha384`)とともに公開し、導入の手順にそれを含める(§14.3)。
- `SEC-64` CI はビルド、リント、型チェック、単体テスト、エンドツーエンドのテスト、依存物の監査を実行する。第三者の CI のアクションはコミットのハッシュで固定する。
- `SEC-65` API のコンテナは、root でないユーザーで、最小限のベースイメージの上で動き、プラットフォームにその設定があればルートのファイルシステムを読み取り専用にする。その設定がない場合(Cloud Run、Container Apps)、アプリケーションのファイルは root が所有し、コンテナを動かすユーザーは書き込めない。

### 16.10 監査ログ

- `SEC-70` **記録するもの:** 最後まで終えたサインイン(二要素認証で終えたときは詳細 `method` に `totp`、`recovery_code`、`passkey` のどれか、シングルサインオンだけで終えたときは `sso`、パスワードだけのときは付けない)。`full` のセッションのサインアウト。既存の運用者に関わる、始まった制限(`SEC-02`) — 運用者・カウンター・15 分ごとに多くても 1 項目で、その運用者を `target`、操作した主体を `system` とし、送られたメールアドレスの文字列も、アドレスやアドレスのハッシュも項目に含めない。パスワード・二要素認証・リカバリーコードの変更 — パスキーの登録(`auth.passkey.register`)と削除(`auth.passkey.delete`。どちらもそのパスキーを `target` とし、名前をラベルとする)と、認証アプリの取り除き(`auth.mfa.totp.remove`)を含む。再認証(詳細 `method` に二要素認証の方法)。初期設定と復旧。お知らせ、プッシュ通知、セグメントのすべての作成・更新・状態の変更、およびすべてのプッシュのテスト送信(`push.test`)。すべてのプッシュの送信の開始(`push.send.start`)、終了(`push.send.finish`。詳細に合計)、失敗(`push.send.fail`。詳細に理由)。操作した主体は `system` とする。新しい画像を置いたアップロードと、画像の削除。プレビューの結び付け。インポートとエクスポート。運用者・招待・API キーの変更。プロフィールの検索と `explain`(どちらもプロフィールを読む。履歴の読み取りは監査済みの検索のハンドルを使う)、書き出しと消去。サインインした運用者のリクエストのうち、権限がないために拒否したもの(運用者・ルート・分ごとに多くても 1 項目、操作 `access.denied`、詳細 `{ route, permission }`。項目を書けなくてもリクエストは拒否する)。個々のサインインの失敗、知らないメールアドレスについての制限、アドレスだけの制限はチェーンに入れない — インターネット上の誰でも起こせるからである — が、数えて(`SEC-02`)、件数としてログに書く。
- `SEC-71` 項目:

```ts
interface AuditEntry {
  id: string
  seq: number
  at: string
  actor: { type: 'operator' | 'apikey' | 'system'; id: string; label: string }
  action: string                         // e.g. 'campaign.publish'
  target?: { type: string; id: string; label?: string }
  outcome: 'success' | 'denied' | 'failure'
  requestId: string
  details?: Record<string, Scalar>       // ≤ 20 keys; no secrets, no visitor data
  prevHash: string
  hash: string
}
```

  プロフィールに対する操作の対象は `hex(HMAC-SHA-256(K_audit_target, profileId))` で、ID そのものではない。
- `SEC-72` **チェーン。** `hash = hex(HMAC-SHA-256(K_audit, prevHash + "\n" + canonicalJson(entry without hash)))` で、最初の項目の `prevHash` は 0 が 64 個である。項目そのものが正である: 追記は、先頭の手がかりを読み、そこから前に向かって問い合わせて本当の先頭を見つけ、次の連番を `ifAbsent` で書き、衝突したら繰り返す(ゆらぎを入れて多くても 5 回)。手がかりは前にしか進まない: 追記の後に条件付きの `put` で書き直し、失敗した条件付きの書き込みは無視する。どの試行も本当の先頭から始めるので、遅れた手がかりが後の追記を失敗させることはない。読む側も同じ方法で先頭を見つける。
- `SEC-73` 監査ログの項目を変更または削除する API はなく、項目は期限切れにならない。変更の項目は、変更を確定する **前に** 書く。項目を書けなければ変更を `503` で拒否する。その後失敗した変更には、結果 `failure` と同じ `requestId` を持つ 2 つ目の項目を書く。
- `SEC-74` 追記のたびに、API は連番とハッシュをチェックポイントとして自分のログに書く。そのため、クラウドのログの保存先が、チェーンの独立した証人になる。
- `SEC-75` `GET /v1/admin/audit-logs/verify` は、ある範囲についてチェーンを計算し直し、次を返す。

```ts
interface AuditVerification { valid: boolean; checked: number; headSeq: number; nextSeq: number | null; firstInvalidSeq?: number }
```

### 16.11 プッシュ通知

- `SEC-80` **プッシュのための外への接続**(`PRIV-01`)。行うのはプッシュ送信ワーカーだけで、プッシュ通知を設定している間だけで、接続先は次だけである: `<AYUMI_PUSH_FCM_ORIGIN>/v1/projects/<AYUMI_PUSH_FCM_PROJECT_ID>/messages:send`。`AYUMI_PUSH_CREDENTIALS` が `aws` か `azure` のときは `<AYUMI_PUSH_STS_ORIGIN>/v1/token`。`AYUMI_PUSH_WIF_SERVICE_ACCOUNT` があるときは `<AYUMI_PUSH_IAM_ORIGIN>/v1/projects/-/serviceAccounts/<that account>:generateAccessToken`。オリジンの既定は `https://fcm.googleapis.com`、`https://sts.googleapis.com`、`https://iamcredentials.googleapis.com` で、それ以外の値は、§18.2 のローカルでの緩和の下でループバックのホストの場合を除き、起動のときに拒否する。プロジェクト ID は、パスに入れる前に `^[a-z][a-z0-9-]{4,28}[a-z0-9]$` に一致しなければならない。リクエストはリダイレクトに従わず、cookie を送らず、10 秒で終わり、答えは多くても 64 KiB まで読む。公開 API、管理 API、クライアントは、プッシュのために Ayumi のエンドポイント以外のホストへ接続しない。プラットフォームの中では、ワーカーは、どの実行時の ID とも同じように、プラットフォームのメタデータか ID のエンドポイントから自分の資格情報を得る。
- `SEC-81` **登録の上限。** プッシュの登録を書くのは、クライアントキー、プラットフォーム、ボディ、リクエストの制限を通った後だけで、すでにプロフィールかリンクのある訪問者についてだけで、形式に合わないトークンについては決して書かない。新しい端末については、新しいプッシュの端末の制限と環境の `AYUMI_PUSH_MAX_DEVICES` を通った後だけ書く。訪問者が持つトークンは多くても 1 つで、トークンが属する訪問者は多くても 1 人である(§7.12)。
- `SEC-82` **プッシュの内容。** §7.12 の上限の中の書式のないテキストで、制御文字、双方向の制御文字、テンプレート変数、`PRIV-05` の検出が見つける個人データを含まない。リンクは §8.3 に従う。内容は `approved` のスナップショット(§7.13)からだけ届けるので、二人承認(`SEC-22`)が、セグメントのルールを含めて、送るものそのものを対象にする。
- `SEC-83` **鍵を使わない Google への接続。** プッシュ送信ワーカーは自分の実行時の ID で認証する: GCP ではメタデータサーバーを通して自分のサービスのサービスアカウントで。AWS では自分のロールの一時的な資格情報で。`google-auth-library` がそれで AWS の `GetCallerIdentity` のリクエストに署名し、Google のトークン交換がそれを確かめる。Azure では `AYUMI_PUSH_AZURE_TOKEN_AUDIENCE` 向けの、自分のユーザー割り当てマネージド ID のトークンで。AWS と Azure では、FCM が連携のアクセストークンを直接受け付けないため、ワーカーは続けて連携のアクセストークンを `generateAccessToken` で、`AYUMI_PUSH_WIF_SERVICE_ACCOUNT` のサービスアカウントの短命なトークンに交換する。そのサービスアカウントは鍵を持たず、Firebase のプロジェクトで送信のロールを持ち、ワーカーの連携のプリンシパルだけに使用を許す(`roles/iam.workloadIdentityUser`、README)。`local` では、アプリケーションの既定の資格情報を、種類 `authorized_user` と `external_account` のものだけ受け付ける。サービスアカウントの鍵は作らず、読まず、受け付けない: プッシュ通知を設定していて `GOOGLE_APPLICATION_CREDENTIALS` が設定されていれば API は起動を拒否し、種類 `service_account` の資格情報は拒否する。アクセストークンはメモリの中にだけ、期限の 5 分前まで持ち、ログには決して書かない。ワークロード ID のプロバイダーは、属性の条件で、ワーカーの AWS のロールかマネージド ID だけを受け入れる(README)。
- `SEC-84` **多くても 1 回。** 1 台の端末が 1 つの送信で受け取るメッセージは多くても 1 つである(§7.14): 実行は区切りごとに、その最初のリクエストの前に区切りを処理中として記録し、処理中の区切りを二度と送らない。結果がわからないものは再試行しない。各メッセージはプッシュ通知の ID をまとめのキー(collapse key)として持つ。開封トークンが数えられるのは、プロフィールとプッシュ通知ごとに 1 回である(§7.15)。テスト送信は、その 1 回のリクエストの前に順番待ちから外すので、これも多くても 1 回しか送らない。
- `SEC-85` **送信のための公開の入口はない。** プッシュ送信ワーカーに届くのは、クラウドのスケジューラーの ID だけである: IAM で認可された直接の呼び出し(AWS)、内部からの通信だけを受け付け、呼び出せるのがスケジューラーのサービスアカウントだけの Cloud Run サービス(GCP)、通信の入口のないジョブ(Azure)。受け付けるのは起動だけで、何を送るかを選ぶ入力は受け取らない。
- `SEC-86` **送信の上限。** 同時に進行中のリクエストは多くても `AYUMI_PUSH_CONCURRENCY` 本、1 つのメッセージは多くても 3 回試し、`429` の後は `Retry-After` の間すべてのリクエストを止め、1 暦日に調べる端末は多くても `AYUMI_PUSH_DAILY_LIMIT` 台。送信する起動は同時に 1 つまでなので(§7.14)、これらの上限は環境全体に対するものである。

### 16.12 書き出し

- `SEC-87` **書き出し用のストアとワーカー。** 書き出し用のストアは非公開で、アップロードした画像のストアとは別にし、エッジからは決して読めず、保存時に暗号化し、モジュールが求められる場合は TLS 1.2 以上でだけ接続でき(AWS と Azure。GCP ではモジュールは最小の版を設定せず、Cloud Storage が受け付ける版が当てはまる)、書いてから `AYUMI_EXPORT_RETENTION_DAYS` 日でファイルを削除するライフサイクルのルールを持つ(*ローカル* の構成では `directory` のドライバーは何も削除せず、ファイルは運用者が消すまで残る)。読めるのは運用者が権限を与えた主体と、GCP では書き出しワーカーだけである。書き出しワーカーは自分の ID を持ち、シークレットストアへのアクセスを持たず、自分のログを持ち、データベースでは書き出し用のドキュメントの読み書きだけを持つ — AWS では区画 `EXPORT#…`、`EXPORT_ERASED`、`EXPORT_STATE` に限る。GCP と Azure では、それらのデータベースが区画ごとにアクセスを絞れないので、プッシュ送信ワーカーと同じデータベースのロールとする。書き出し用のストアではオブジェクトの書き込みだけを持つ: AWS では `v1/` の下だけで、運用者自身のアカウントのバケットに限る(`s3:ResourceAccount`)。GCP では既定のロール `roles/storage.objectUser` をそのバケットだけに与え、これは読み取り、一覧、削除も含む。Azure ではコンテナ `export` の中のどこにでも書ける。そのため GCP と Azure では、ライフサイクルのルールはストアのすべてのオブジェクトにかける。GCP ではワーカーはバケットに名前で書き、持ち主のプロジェクトを確かめないので、書き出しを有効にしたまま運用者がストアを手で消した後に、同じ名前で別の場所に作られたバケットがファイルを受け取りうる。ストアは書き出しを無効にして消す(§19)。API の ID は書き出し用のストアへのアクセスを持たない。ワーカーに届くのはクラウドのスケジューラーの ID だけで(`SEC-85` と同じ)、ログには件数と時間だけを書き、行、キー、場所の資格情報は決して書かない(`SEC-47`)。
- `SEC-88` **書き出しの上限。** 書き出しの行は、多くても 300,000 バイトの写しのドキュメントに分け、その数は区切りの保存したイベントの数までなので、書き出しを有効にしても、受け付けていたリクエストが失敗に変わることはない。写しのドキュメントはその時間の終わりから 72 時間で期限が切れる。ワーカーはデータベースの読み取りの速さを平均で `AYUMI_EXPORT_READ_BYTES_PER_SECOND` に抑え、1 ページに多くても 25 ドキュメントを読み、書きながら圧縮し、50,000 行、圧縮前 64 MiB、圧縮後 3.5 MiB、実行の開始から 220 秒のどれかでファイルを閉じ、1 回の実行で多くても 40 ファイルを書き、1 つの時間について消去したキーを多くても 100,000 個持ち、330 秒のリースを持つので、同時に動く実行は多くても 1 つである。

---

## 17. プライバシーの要件

| ID | 要件 |
|---|---|
| `PRIV-01` | 運用者が管理する通信先(P1)。どのコンポーネントも、外に向けて接続する先は運用者自身のデータベース、オブジェクトストア、シークレットストア、ログの保存先だけである。ただし運用者が選ぶ例外が 3 つあり、いずれも設定している間だけ働く: API から `AYUMI_OIDC_ISSUER` で指定した 1 つの発行者の 3 つのアドレス(`SEC-27`)への接続で、運ぶのはクライアントの資格情報、認可コード、PKCE の verifier だけである。そしてプッシュ送信ワーカーから `SEC-80` のアドレスへの接続で、メッセージごとに運ぶのは端末のトークン、通知のタイトル・本文・リンク、開封トークン(§7.15)だけ、トークン交換で運ぶのはワーカー自身の署名した ID だけである。運用者がメール配信を有効にした場合、配信処理は指定された送信サービスへ宛先・送信元・件名・本文を渡す（§12.6）。それ以外の訪問者のデータと、運用者のデータがアカウントの外に出ることはない。書き出し(§11.7)は運用者自身のアカウントのオブジェクトストアにだけ書くので、例外ではない。 |
| `PRIV-02` | IP アドレスと加工前のユーザーエージェント文字列は、決して保存もログへの記録もしない。派生物は 2 つだけある: プロセスごとのランダムな鍵の下でメモリ上に持つ制限のキーと、24 時間以内に期限切れになる、サインインの試行回数の制限のための鍵付きのハッシュである。エッジとプラットフォームのアクセスログは無効にするか対象から外す。 |
| `PRIV-03` | アプリケーションのユーザー ID は仮名化し、決して保存しない(§5.2)。 |
| `PRIV-04` | 直接の識別子であるプロフィール属性は仮名化する(§5.5)。 |
| `PRIV-05` | 自由記述の文字列からメールアドレスと支払いカードの番号を伏せる(§5.5)。 |
| `PRIV-06` | URL の衛生処理(§4.5)。 |
| `PRIV-07` | 保持期間: イベント 180 日、活動のないプロフィール 395 日、セッションが 1 回だけの匿名のプロフィール 7 日。設定できる。プッシュの端末は最後の登録から 60 日、プッシュの受け取りの記録と最近の送信の項目は 8 日、順番待ちのテスト送信(訪問者 ID を持つ)は 1 日。データベース自身の有効期限の機能で行う。プッシュの受け取りの記録は訪問者 ID の 64 ビットの鍵付きハッシュを持ち、1 件ずつは消さず、8 日以内に期限が切れる。書き出しが有効なとき: 書き出しの写しのドキュメントはその時間の終わりから 72 時間、書き出しの消去の記録はイベントの保持期間(少なくとも 4 日)、書き出したファイルは書いてから `AYUMI_EXPORT_RETENTION_DAYS` 日(初期値 30、イベントの保持期間を超えない)。イベントは `occurredAt` から、ファイルは書いた時から数えるので、書き出した行は元のイベントより最長で約 11 日長く残りうる(受け取りの遅れが最大 7 日、書き出しの遅れが最大 72 時間、ライフサイクルのルールの遅れが約 1 日)。 |
| `PRIV-08` | 同意、オプトアウト、Global Privacy Control(§4.7)。 |
| `PRIV-09` | 本人からの請求: 訪問者 ID またはユーザー ID による、1 人の人のデータの検索・書き出し・消去(§12.4)。識別子は URL とログに入れない。書き出しが有効なとき、消去は §11.7 の消去の行としても書き出し、消去したプロフィールの行は以後のファイルから除く。すでに書き出した行は、そのファイルを書いてから最長 `AYUMI_EXPORT_RETENTION_DAYS` 日、書き出し用のストアに残り、消去の確認はそのことを伝える。 |
| `PRIV-10` | そのサイトやアプリ自身の保存領域だけを使う。cookie も、フィンガープリントも、サイトをまたぐ識別子も使わない。訪問者 ID はランダムで、組み込み先のサイトやアプリの範囲に限られる。 |
| `PRIV-11` | プレビューの通信は、プロフィールの状態にも統計にも決して入らない。 |
| `PRIV-12` | 保存する運用者の個人データは、メールアドレスと表示名だけである。 |
| `PRIV-13` | メッセージの描画は第三者に何も知らせない: 画像は運用者自身のオリジンからだけ読み込み(§8.3)、Android のメッセージの Web ビューは Safe Browsing を無効にしている(§8.7)。 |
| `PRIV-14` | アップロードした画像は、保存された時点から公開される: メッセージが使っているかどうかにかかわらず、URL を知っている人は誰でも認証なしで取得できる。URL は内容から決まるので、同じファイルを持っている人は、ある環境がそのファイルを保存しているかどうかを確かめられる。コンソールは、アップロードの入力欄の横でそう伝える。位置が誤って公開されるのを防ぐため、メタデータが §8.8 に挙げた 2 つの形のどちらかで GPS の項目を持つ場合(Exif の GPS へのポインター、または文字列 `GPSLatitude` か `GPSLongitude`)は、アップロードを拒否する。検出するのはそれだけで、それ以外は何も保証せず、何も取り除かない: 地名、埋め込みの縮小画像、JPEG のファイルの最初のスキャンより後ろのデータ、圧縮されたテキストのチャンク、ほかのメタデータ(カメラのメーカーと機種、時刻、メーカー独自の情報、コメント)と絵そのものは、そのまま公開される。画像の取り下げは §8.8 の削除で行い、写しがどれだけ長く残るかもそこに書く。画像の配信についてアクセスログは残さない(`PRIV-02`)。 |
| `PRIV-15` | プッシュ通知は個人データを運ばない: 文面は運用者が書き、テンプレート変数を含まず、`PRIV-05` の検出がメールアドレスかカード番号を見つけたら拒否する。メッセージの中の端末ごとの値は、端末のトークンと開封トークンだけで、開封トークンの訪問者との結び付きは、ランダムな訪問者 ID の切り詰めたハッシュである。コンソールは文面の横で、それが Google と Apple のサーバーを通ることを伝える。 |
| `PRIV-16` | 書き出しの行には、訪問者 ID、ユーザー ID、ユーザーキー、イベント ID、セッション ID、IP アドレス、ユーザーエージェントの文字列、メールアドレス、プッシュのトークン、ページのタイトル、オリジンより詳しい参照元、プロフィールの属性の項目はない。自由な文字列の項目 — イベントのプロパティ(`properties_json`)、§4.5 を済ませたページの URL とパス、画面の名前、クライアントがお知らせのクリックに付けて送るラベル(`campaign_label`、64 文字まで) — は保存したとおりに書き出し、§5.5 の範囲で運用者のコードが記録したものをそのまま含む。Ayumi はそれ以上調べない。人ごとの値は `K_export` による鍵付きハッシュで、1 つの環境の中で 1 人の人の行を結び付ける。書き出し用のストアを読めて、既知の訪問者またはユーザーとしてイベントを 1 つ送れる人は、その人のキーを知ることができる。したがって書き出したファイルは仮名化した個人データである。プレビューのイベントと、書き出しを有効にする前に受け取ったイベントは書き出さない。 |

---

## 18. 設定

### 18.1 環境変数

API は環境変数だけで設定する。未知の `AYUMI_*` 変数は起動時のエラーである。モジュールがプラットフォームのために設定する他の変数は、API の設定では無視する: `SECRETS_REVISION`(§19.1)と、Azure では `AZURE_CLIENT_ID`(アプリのユーザー割り当て ID のクライアント ID で、API の資格情報はこれを使ってデータベースのトークンを得る)。空の値は未設定として数える。カンマ区切りの一覧では空の一覧である。一覧の項目は前後の空白を除き、空の項目は形の崩れた値とし、重複は捨てる。

| 変数 | 既定値 | 意味 |
|---|---|---|
| `AYUMI_ENV` | —(必須) | 環境の名前、`^[a-z][a-z0-9-]{0,14}[a-z0-9]$`。 |
| `AYUMI_ENV_KIND` | —(必須) | `production`、`staging`、`test`、`development`。 |
| `AYUMI_CLOUD` | —(必須) | `aws`、`gcp`、`azure`、`local`。 |
| `AYUMI_REGION` | — | 参考情報。設定の画面に表示する。 |
| `AYUMI_PUBLIC_URL` | —(必須) | 環境の公開のオリジン。 |
| `AYUMI_HOST`、`PORT` | `local` なら `127.0.0.1`、それ以外は `0.0.0.0`。`8787` | Node.js のサーバーのエントリーポイントが待ち受けるアドレスとポート。 |
| `AYUMI_STORAGE` | —(必須) | `memory`、`sqlite`、`dynamodb`、`firestore`、`cosmosdb`。 |
| `AYUMI_SQLITE_PATH` | — | SQLite のファイル。 |
| `AYUMI_DYNAMODB_TABLE` | — | 表の名前。 |
| `AYUMI_FIRESTORE_DATABASE`、`AYUMI_FIRESTORE_COLLECTION` | —、`ayumi` | 名前付きのデータベースとコレクション。 |
| `AYUMI_COSMOS_ENDPOINT`、`AYUMI_COSMOS_DATABASE`、`AYUMI_COSMOS_CONTAINER` | — | Cosmos DB の場所。 |
| `AYUMI_OBJECT_STORAGE` | — | `memory`、`directory`、`s3`、`gcs`、`azure-blob`: アップロードした画像を置く場所(§15.5)。未設定はオブジェクトストアなしを意味し、画像のアップロードは止まる。 |
| `AYUMI_OBJECT_DIR` | — | `directory` ドライバーのディレクトリ。 |
| `AYUMI_S3_BUCKET` | — | バケットの名前。 |
| `AYUMI_GCS_BUCKET` | — | バケットの名前。 |
| `AYUMI_BLOB_ENDPOINT`、`AYUMI_BLOB_CONTAINER` | — | ストレージアカウントの blob のエンドポイント(パス、クエリ、フラグメントのない `https:` の URL。`AYUMI_COSMOS_ENDPOINT` と同じく、最後の `/` はあってもなくても受け付ける)と、コンテナの名前。 |
| `AYUMI_IMAGE_TOTAL_MB` | `100` | 0–1000。アップロードした画像の合計の大きさ(MiB、§3.2)。`0` にするとアップロードを止める。1000 は、2 MiB の画像 500 個分にあたる。 |
| `AYUMI_CLIENT_KEY_WEB`、`_IOS`、`_ANDROID` | — | プラットフォームごとのクライアントキー(`ck_<platform>_<32 hex>`)。キーのないプラットフォームは無効である。Flutter クライアントは iOS と Android のキーを使う。 |
| `AYUMI_ALLOWED_ORIGINS` | 空 | データを送ってよい Web のオリジンのカンマ区切りの一覧。 |
| `AYUMI_MASTER_SECRET` | —(必須) | §16.7 の鍵の大もとのシークレット。 |
| `AYUMI_TOKEN_SECRET` | —(必須) | 決定トークン。`current` または `current,previous`。 |
| `AYUMI_IDENTITY_VERIFICATION` | `required` | `required` または `unverified`(§5.4)。 |
| `AYUMI_IDENTITY_SECRET` | — | 本人証明。`current` または `current,previous`。 |
| `AYUMI_EDGE` | —(必須) | `required` または `none`(`SEC-40`)。 |
| `AYUMI_EDGE_SECRET` | — | `current` または `current,previous`。 |
| `AYUMI_CLIENT_ADDRESS_HEADER` | — | エッジが設定するヘッダー(`SEC-36`)。 |
| `AYUMI_TRUSTED_PROXY_HOPS` | `0` | 0–5。エッジがないときに使う(`SEC-36`)。 |
| `AYUMI_ADMIN_ALLOWED_ADDRESSES` | 空 | 管理 API を使ってよい接続元の、カンマ区切りの CIDR 表記のアドレスの範囲(`SEC-26`)。空なら制限しない。種別 `production` では必須で、`0.0.0.0/0,::/0` がすべてのアドレスを許す。 |
| `AYUMI_OIDC_ISSUER` | — | シングルサインオンの発行者(`SEC-27`): 255 文字以内で、ユーザー情報・クエリ・フラグメントのない絶対の `https:` URL。書いたとおりに使う。未設定ならシングルサインオンはない。 |
| `AYUMI_OIDC_CLIENT_ID` | — | 発行者が発行したクライアント ID: 1〜255 文字の表示可能な ASCII。 |
| `AYUMI_OIDC_CLIENT_SECRET` | — | 発行者が発行したクライアントシークレット: 1〜512 文字の表示可能な ASCII。シークレットである(`SEC-44`)。 |
| `AYUMI_OIDC_ALLOWED_DOMAINS` | 空 | シングルサインオンが受け付けるメールのドメインのカンマ区切りの一覧(小文字、多くても 50)。空なら、既存の運用者のどのドメインも受け付ける。 |
| `AYUMI_PASSWORD_SIGN_IN` | `on` | `on` または `off`(`SEC-28`)。 |
| `AYUMI_PUSH_FCM_PROJECT_ID` | — | アプリの Firebase のプロジェクト。`^[a-z][a-z0-9-]{4,28}[a-z0-9]$`(§7.12)。設定しなければプッシュはない。 |
| `AYUMI_PUSH_CREDENTIALS` | — | `gcp`、`aws`、`azure`: プッシュ送信ワーカーが Google のアクセストークンを得る方法(`SEC-83`)。プッシュには必須。`local` 以外では `AYUMI_CLOUD` と等しい。 |
| `AYUMI_PUSH_WIF_AUDIENCE` | — | ワークロード ID のプロバイダー。`//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>` で、プールとプロバイダーの ID は `^[a-z0-9-]{4,32}$` に一致する。`aws` と `azure` では必須、`gcp` では拒否する。シークレットではない。 |
| `AYUMI_PUSH_WIF_SERVICE_ACCOUNT` | — | 交換の後に成り代わるサービスアカウントのメールアドレス(`<id>@<project>.iam.gserviceaccount.com`)。`aws` か `azure` のときだけ。無くても API は起動するが、FCM は連携のアクセストークンを拒否するため、AWS と Azure で送信できる設定ではこれを設定する(`SEC-83`)。 |
| `AYUMI_PUSH_AZURE_TOKEN_AUDIENCE` | — | マネージド ID がトークンを求めるアプリケーション ID の URI。255 文字以下の `api:` の URI。`azure` では必須、それ以外では拒否する。 |
| `AYUMI_PUSH_MAX_DEVICES` | `200000` | 1–1,000,000(`SEC-81`)。 |
| `AYUMI_PUSH_DAILY_LIMIT` | `50000` | 1 暦日に調べる端末の数、0–1,000,000。`0` は送信を止める(`SEC-86`)。 |
| `AYUMI_PUSH_TICK_MINUTES` | `1` | 1–15。モジュールが作るスケジューラーの間隔(§7.14)。 |
| `AYUMI_PUSH_CONCURRENCY` | `20` | 同時に進行中のリクエスト、1–50。 |
| `AYUMI_PUSH_FCM_ORIGIN`、`AYUMI_PUSH_STS_ORIGIN`、`AYUMI_PUSH_IAM_ORIGIN` | `https://fcm.googleapis.com`、`https://sts.googleapis.com`、`https://iamcredentials.googleapis.com` | ほかの値は、ローカルでの緩和の下で、ループバックのホストのオリジンとしてだけ(`SEC-80`)。テストが使う。 |
| `AYUMI_SECRETS_PROVIDER` | `env` | `env`、または `aws-ssm`: シークレットを開始時に一度だけ `AYUMI_SECRETS_PREFIX` の下のパラメーターから読む。 |
| `AYUMI_SECRETS_PREFIX` | — | パラメーターのパス。例: `/ayumi/prod`。 |
| `AYUMI_BOOTSTRAP_ADMIN_EMAIL`、`AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH` | — | 最初のオーナー(`SEC-08`)。 |
| `AYUMI_RECOVERY_OWNER_EMAIL`、`AYUMI_RECOVERY_PASSWORD_HASH` | — | オーナーの復旧(`SEC-08`)。 |
| `AYUMI_MFA` | `required` | `required` または `optional`。 |
| `AYUMI_PUBLISH_APPROVAL` | `required` | `required` または `off`。 |
| `AYUMI_TIMEZONE` | `UTC` | レポート用タイムゾーン(IANA の名前)。環境がある限り変えない。 |
| `AYUMI_EVENT_RETENTION_DAYS` | `180` | 1–3650。 |
| `AYUMI_PROFILE_RETENTION_DAYS` | `395` | 30–3650。 |
| `AYUMI_COUNTER_SHARDS` | `4` | 1–16。 |
| `AYUMI_LIVE_FEED` | `on` | `on` または `off`(§11.3)。 |
| `AYUMI_EXPORT` | `off` | `on` または `off`(§11.7)。`on` のとき API は書き出しの写しのドキュメントを書く。消去の記録は値にかかわらず書く。`on` でない間、書き出しワーカーは何もしない。 |
| `AYUMI_EXPORT_RETENTION_DAYS` | `30` | 1 から `AYUMI_EVENT_RETENTION_DAYS` まで: 書き出したファイルを残す日数で、コンソールが示す。`AYUMI_EXPORT=on` のときだけ。 |
| `AYUMI_EXPORT_READ_BYTES_PER_SECOND` | `409600` | 書き出しワーカー: 1 秒あたりに読むドキュメントのバイト数、4,096–100,000,000(§11.7)。 |
| `AYUMI_EXPORT_STORAGE` | — | 書き出しワーカー: 書き出し用のストアのドライバー。`memory`、`directory`、`s3`、`gcs`、`azure-blob`(§15.5)。`AYUMI_EXPORT=on` では必須。 |
| `AYUMI_EXPORT_DIR`、`AYUMI_EXPORT_S3_BUCKET`、`AYUMI_EXPORT_GCS_BUCKET`、`AYUMI_EXPORT_BLOB_CONTAINER` | — | 書き出しワーカー: そのドライバーの場所。`azure-blob` はアカウントを `AYUMI_BLOB_ENDPOINT` から取る。 |
| `AYUMI_PII_KEYS`、`AYUMI_PII_PLAIN_KEYS` | 空 | `PRIV-04` への追加 / 対象からの除外。 |
| `AYUMI_URL_QUERY_ALLOWLIST` | `utm_source,utm_medium,utm_campaign,utm_term,utm_content` | URL の衛生処理で残すクエリのパラメーター。 |
| `AYUMI_URL_PATH_REDACT` | 空 | パターンそのものとして保存するパスのグロブパターン(§4.5)。 |
| `AYUMI_ASSET_ORIGINS` | 空 | 画像に許可する追加の `https:` のオリジン。 |
| `AYUMI_LINK_SCHEMES` | 空 | リンクに許可する独自の URL のスキーム: `^[a-z][a-z0-9+.-]{1,31}$`。ただし `javascript`、`data`、`vbscript`、`blob`、`file`、`about`、`intent`、`content`、`filesystem`、`view-source`、`http`、`https`、`ws`、`wss`、`ftp`、`mailto`、`tel` を除く。 |
| `AYUMI_ALLOW_HTTP_LINKS` | `false` | `http:` のリンクを許可する(ローカルの開発だけ)。 |
| `AYUMI_STATIC_DIR` | — | 設定すると、Node.js のエントリーポイントは、このディレクトリからコンソールとクライアントのファイルも `SEC-48` のヘッダー付きで配信し、リクエストが受け入れるなら 1 KiB 以上のテキストファイルを gzip で圧縮する。 |
| `AYUMI_WEB_MANIFEST` | `<AYUMI_STATIC_DIR>/ayumi-manifest.json` | Web クライアントのリリースのマニフェスト(§14.3)。`/settings` が使い、マニフェストを読めない間は `503 unavailable` で答える。 |
| `AYUMI_LOG_LEVEL` | `info` | `debug`、`info`、`warn`、`error`。 |

`aws-ssm` では、パラメーターは接頭辞の下の `master-secret`、`token-secret`、`identity-secret`、`edge-secret`、`bootstrap-admin-password-hash`、`recovery-password-hash`、`oidc-client-secret` である。任意のパラメーターがなければ未設定として扱う。

書き出しワーカーが読むのは、`AYUMI_CLOUD`、`AYUMI_REGION`、`AYUMI_STORAGE` とそのドライバーの変数、`AYUMI_EVENT_RETENTION_DAYS`、`AYUMI_LOG_LEVEL`、`AYUMI_BLOB_ENDPOINT`、`AYUMI_EXPORT_RETENTION_DAYS` を除く `AYUMI_EXPORT*` の変数だけで、この表のほかの設定は無視する。API は `AYUMI_EXPORT_READ_BYTES_PER_SECOND`、`AYUMI_EXPORT_STORAGE`、書き出しの場所の変数を無視する。

### 18.2 起動時の確認(`SEC-58`)

API は次の場合に起動を拒否する。

- 必須の変数がない、値の形が崩れている、または未知の `AYUMI_*` 変数がある。
- シークレットをデコードすると 32 バイト未満になる。
- エッジのシークレットとクライアントのアドレスのヘッダーなしで `AYUMI_EDGE=required` である。
- `AYUMI_ENV_KIND=production` で、`AYUMI_ADMIN_ALLOWED_ADDRESSES` にアドレスの範囲がない(`SEC-26`)。ローカルの緩和の下でも同じである。
- 本人証明用シークレットなしで `AYUMI_IDENTITY_VERIFICATION=required` である。
- 許可したオリジンや画像のオリジンが正確なオリジンでない、またはワイルドカードを含む。
- `AYUMI_OBJECT_STORAGE` が、そのドライバーの場所の変数なしで設定されている、または `AYUMI_BLOB_ENDPOINT` が、パス、クエリ、フラグメントのない `https:` の URL でない。
- `AYUMI_SECRETS_PREFIX` なしで `AYUMI_SECRETS_PROVIDER=aws-ssm` である、またはシークレットの変数が環境にも設定されている。
- `AYUMI_BOOTSTRAP_ADMIN_EMAIL` または `AYUMI_RECOVERY_OWNER_EMAIL` が、そのパスワードのハッシュなしで設定されている。
- `AYUMI_OIDC_ISSUER`、`AYUMI_OIDC_CLIENT_ID`、`AYUMI_OIDC_CLIENT_SECRET` のどれかが、ほかの 2 つなしで設定されている。または `AYUMI_OIDC_ALLOWED_DOMAINS` がそれらなしで設定されている。
- シングルサインオンなしで `AYUMI_PASSWORD_SIGN_IN=off` である。
- `AYUMI_PUSH_*` の変数が `AYUMI_PUSH_FCM_PROJECT_ID` なしで設定されている、またはプロジェクト ID が `AYUMI_PUSH_CREDENTIALS` なしで設定されている。`AYUMI_PUSH_WIF_AUDIENCE` なしで `aws` か `azure` である。`AYUMI_PUSH_AZURE_TOKEN_AUDIENCE` なしで `azure` である。§18.1 の変数のうち、その方式が拒否するものがある。`local` 以外で `AYUMI_PUSH_CREDENTIALS` が `AYUMI_CLOUD` と違う。オリジンの上書きが、ローカルでの緩和の外にある、またはループバックのホストでない。
- プッシュ通知を設定していて `GOOGLE_APPLICATION_CREDENTIALS` が設定されている(`SEC-83`)。
- `AYUMI_EXPORT` が `on` でないのに `AYUMI_EXPORT_RETENTION_DAYS` が設定されている、またはそれが `AYUMI_EVENT_RETENTION_DAYS` より大きい。

書き出しワーカーは、読む変数の値が不正なとき、未知の `AYUMI_*` の変数か §18.1 のシークレットの変数が設定されているとき(シークレットを読まない。`SEC-87`)、または `AYUMI_EXPORT=on` で `AYUMI_EXPORT_STORAGE` がない、もしくはそのドライバーの場所の変数なしで設定されているときに、起動を拒否する。`AYUMI_CLOUD=local` 以外では、保存が `memory` か `sqlite`、または書き出し用のストアが `memory` か `directory` のときも拒否する。

API は起動のときに発行者へ接続しない。発行者につながらないときは、シングルサインオンのリクエストだけが `503` を答える(`SEC-27`)。API もプッシュ送信ワーカーも、起動のときに Google へ接続しない。Google が断ったときは、その送信だけが失敗する(§7.14)。

**ローカルでの緩和** は、`AYUMI_CLOUD=local` で **かつ** 公開の URL のホストが `localhost`、`127.0.0.1`、`[::1]` のどれかの場合にだけ適用する。それ以外のすべての場合、公開の URL、許可したオリジン、画像のオリジン、シングルサインオンの発行者が `https:` でないとき、`AYUMI_ALLOW_HTTP_LINKS` が真のとき、保存が `memory`(クラウドでは `sqlite` も)のとき、またはオブジェクトストレージが `memory`(クラウドでは `directory` も)のときにも、API は起動を拒否する。

### 18.3 各設定の出どころ

| 設定 | 変数 | Terraform の変数 | `init` のフラグ |
|---|---|---|---|
| 環境の名前、種別 | `AYUMI_ENV`、`AYUMI_ENV_KIND` | `env`、`env_kind` | `--env`、`--kind` |
| クラウド、リージョン | `AYUMI_CLOUD`、`AYUMI_REGION` | (モジュール)、`region` | `--cloud`、`--region` |
| 公開の URL | `AYUMI_PUBLIC_URL` | モジュールが求める(§19.1)。`custom_domain`、`acm_certificate_arn`(AWS) | `--public-url`、`--domain`、`--certificate-arn` |
| クライアントキー | `AYUMI_CLIENT_KEY_*` | `client_keys` | `--clients`、`--rotate-client-keys` |
| 許可したオリジン | `AYUMI_ALLOWED_ORIGINS` | `allowed_origins` | `--allowed-origins` |
| エッジ | `AYUMI_EDGE`、`AYUMI_EDGE_SECRET`、`AYUMI_CLIENT_ADDRESS_HEADER` | `enable_edge`(GCP、Azure) | `--edge` |
| 既存のエッジのポリシー | (なし) | `waf_policy_id` | `--waf-policy-id` |
| 管理用の接続元のアドレスの許可一覧 | `AYUMI_ADMIN_ALLOWED_ADDRESSES` | `admin_allowed_addresses` | `--admin-allowed-addresses` |
| 本人確認 | `AYUMI_IDENTITY_VERIFICATION`、`AYUMI_IDENTITY_SECRET` | `identity_verification` | `--identity-verification` |
| 二要素認証、承認 | `AYUMI_MFA`、`AYUMI_PUBLISH_APPROVAL` | `mfa`、`publish_approval` | `--mfa`、`--approval` |
| 最初のオーナー | `AYUMI_BOOTSTRAP_ADMIN_*` | `admin_email`、`admin_password_hash` | `--admin-email`、`--admin-password-stdin` |
| オーナーの復旧 | `AYUMI_RECOVERY_*` | `recovery_owner_email`、`recovery_password_hash` | `--reset-admin` |
| シングルサインオン | `AYUMI_OIDC_ISSUER`、`AYUMI_OIDC_CLIENT_ID`、`AYUMI_OIDC_CLIENT_SECRET`、`AYUMI_OIDC_ALLOWED_DOMAINS` | `oidc_issuer`、`oidc_client_id`、`oidc_client_secret`、`oidc_allowed_domains` | `--oidc-issuer`、`--oidc-client-id`、`--oidc-client-secret-stdin`、`--oidc-allowed-domains` |
| パスワードでのサインイン | `AYUMI_PASSWORD_SIGN_IN` | `password_sign_in` | `--password-sign-in` |
| プッシュ通知 | `AYUMI_PUSH_FCM_PROJECT_ID`、`AYUMI_PUSH_WIF_AUDIENCE`、`AYUMI_PUSH_WIF_SERVICE_ACCOUNT`、`AYUMI_PUSH_AZURE_TOKEN_AUDIENCE`。`AYUMI_PUSH_CREDENTIALS` はモジュールが設定する(`local` では `gcp`) | `push_fcm_project_id`、`push_wif_audience`、`push_wif_service_account`、`push_azure_token_audience` | `--push-fcm-project`、`--push-wif-audience`、`--push-wif-service-account`、`--push-azure-token-audience` |
| プッシュの上限 | `AYUMI_PUSH_MAX_DEVICES`、`AYUMI_PUSH_DAILY_LIMIT`、`AYUMI_PUSH_TICK_MINUTES`、`AYUMI_PUSH_CONCURRENCY` | `push_max_devices`、`push_daily_limit`、`push_tick_minutes`、`push_concurrency` | `ayumi.json` を編集する |
| タイムゾーン | `AYUMI_TIMEZONE` | `timezone` | `--timezone` |
| 保持期間 | `AYUMI_EVENT_RETENTION_DAYS`、`AYUMI_PROFILE_RETENTION_DAYS` | `event_retention_days`、`profile_retention_days` | `ayumi.json` を編集する |
| 内容ポリシー | `AYUMI_ASSET_ORIGINS`、`AYUMI_LINK_SCHEMES` | `asset_origins`、`link_schemes` | `--asset-origins`、`--link-schemes` |
| アップロードした画像 | `AYUMI_OBJECT_STORAGE` とそのドライバーの場所の変数、`AYUMI_IMAGE_TOTAL_MB` | (モジュール)、`uploaded_image_total_mb` | `local` では `directory`。合計は `ayumi.json` を編集する |
| プライバシーの一覧 | `AYUMI_PII_KEYS`、`AYUMI_PII_PLAIN_KEYS`、`AYUMI_URL_QUERY_ALLOWLIST`、`AYUMI_URL_PATH_REDACT` | `pii_keys`、`pii_plain_keys`、`url_query_allowlist`、`url_path_redact` | `ayumi.json` を編集する |
| カウンター、フィード | `AYUMI_COUNTER_SHARDS`、`AYUMI_LIVE_FEED` | `counter_shards`、`live_feed` | `ayumi.json` を編集する |
| 書き出し | `AYUMI_EXPORT`、`AYUMI_EXPORT_RETENTION_DAYS`。ワーカーでは `AYUMI_EXPORT_READ_BYTES_PER_SECOND` と、`AYUMI_EXPORT_STORAGE` とその場所 | `enable_export`、`export_retention_days`、`export_read_bytes_per_second`(GCP、Azure) | 該当なし(Terraform の変数を独自の変数ファイルに設定する) |
| マスター、トークンのシークレット | `AYUMI_MASTER_SECRET`、`AYUMI_TOKEN_SECRET` | モジュールが作る | `local` では作る |

---

## 19. インフラ

### 19.1 共通の取り決め

`infra/aws`、`infra/gcp`、`infra/azure` はそれぞれ、同じ形の、それだけで完結した Terraform のルートモジュールである。

- **分離。** `project` は `^[a-z][a-z0-9]{1,9}$` に一致する(既定 `ayumi`)。資源の名前は `${project}-${env}-<purpose>` である。名前が全世界で一意である資源の種類(オブジェクトストレージのバケット、キーボールト、データベースのアカウント、コンテナレジストリ、エッジのエンドポイント)には、モジュールが接尾辞を付ける: SHA-256(`<AWS account id | GCP project id | Azure subscription id>/<project>/<env>`) の先頭 8 文字の 16 進数である。ハイフンが使えない場合は取り除き、名前が 24 文字に制限される場合は `${project}${env}` の先頭 15 文字の後に接尾辞を続けたものにする。全世界で一意ではない名前に、もっと短い制限がある場合(GCP のサービスアカウント ID は多くても 30 文字)、収まらない名前は `${project}-${env}` の先頭 17 文字、ハイフン、接尾辞の先頭 4 文字、`-<purpose>` を続けたものにする。1 つのクラウドアカウントに、資源を共有せずに、いくつでも環境を置ける。
- **状態。** モジュールは `backend "local" {}` を宣言する。各環境は自分の状態ファイル `environments/<env>/terraform.tfstate` と、自分の Terraform の作業ディレクトリ(§19.6)を持ち、どちらも Git では無視する。状態はエッジのシークレットを持つので、シークレットとして扱う。種別が `production` の環境は、README が説明するとおり、暗号化したリモートのバックエンドにそれを置くべきである(**SHOULD**)。
- **共通の変数** — `ayumi-cx init` が書くファイルは、ちょうど次の名前と型を使う。

  | 型 | 変数 |
  |---|---|
  | `string` | `env`、`env_kind`、`project`、`region`、`admin_email`、`recovery_owner_email`、`timezone`、`custom_domain`、`waf_policy_id`(既定は空)、`static_dir`(既定 `../../build/static`)、そして — 対応する `AYUMI_*` 変数の値をそのまま持つ — `mfa`、`publish_approval`、`identity_verification`、`live_feed`、`oidc_issuer`、`oidc_client_id`(どちらも既定は空)、`password_sign_in` |
  | `list(string)`。カンマでつないで渡し、空の一覧は空の値にする | `allowed_origins`、`admin_allowed_addresses`、`asset_origins`、`link_schemes`、`pii_keys`、`pii_plain_keys`、`url_query_allowlist`、`url_path_redact`、`oidc_allowed_domains` |
  | `number` | `event_retention_days`、`profile_retention_days`、`counter_shards`、`uploaded_image_total_mb`(既定 100、0 から 1000)、`memory_mb`(既定 1024、最小 512)、`max_instances`、`log_retention_days`(既定 30)、`waf_requests_per_minute`(既定 240) |
  | `bool` | `deletion_protection`(既定 true)、`enable_waf`(既定は未設定: エッジのある種類 `production` では有効、それ以外では無効) |
  | `map(string)` | `client_keys`(キー `web`、`ios`、`android`)、`labels` |
  | `map(number)` | `secret_versions`(キー `token`、`identity`、`edge`、`admin_password`、`recovery_password`、`oidc_client_secret`。既定はそれぞれ 1) |
  | `string`、一時的で機密 | `admin_password_hash`、`recovery_password_hash`、`oidc_client_secret` |

  `AYUMI_*` 変数の値を持つ変数の既定値は、§18.1 にあるその変数の既定値である。`recovery_owner_email` の既定は空である。復旧の値はそれが設定されているときだけ書き、`recovery_password_hash` なしでそれが設定されていればモジュールは拒否する。同じように、どのクラウドでも `admin_email` と `admin_password_hash` は両方とも空にしておいてよく、その場合は初期設定の値を書かない。片方だけの場合、モジュールは拒否する。`oidc_issuer`、`oidc_client_id`、`oidc_client_secret` は 3 つとも設定するか、どれも設定しない。クライアントシークレットはパスワードのハッシュと同じようにシークレットストアに書き、`.tfvars` にも状態にも決して入れない。`oidc_allowed_domains` にはそれらが必要で、それらなしの `password_sign_in = "off"` をモジュールは拒否する。シングルサインオンのためにモジュールがネットワークのリソースを足すことはない。API はプラットフォームの既定の外向きの通信で発行者に届く。
- **プッシュ通知**(§7.12–§7.15)。変数: `push_fcm_project_id`(既定は空)、`push_wif_audience` と `push_wif_service_account`(AWS と Azure。既定は空)、`push_azure_token_audience`(Azure)、`push_max_devices`、`push_daily_limit`、`push_concurrency`(既定は §18.1 のもの)、`push_tick_minutes`(1–15。既定は AWS と GCP では 1、Azure では 5。Azure ではジョブの実行のたびにコンテナを起動するため)。`push_fcm_project_id` が空なら、プッシュのリソースは何もない。AWS と Azure で `push_wif_audience` なしの `push_fcm_project_id` は、プッシュ送信ワーカーの ID だけを作り、`AYUMI_PUSH_*` の変数は設定せず、オーディエンスが与えられるまでプッシュは働かないと `warnings` で伝える。こうすることで、会社は先にその ID についてワークロード ID のプロバイダーを設定できる(README)。すべてが設定されていれば、モジュールはプッシュ送信ワーカー、その ID、そのスケジュール、それを起動する ID を作り(`SEC-85`)、API とワーカーに `AYUMI_PUSH_*` の変数を設定する。`push_fcm_project_id` なしの `push_wif_audience`、Azure では `push_azure_token_audience` なしのそれを、モジュールは拒否する。AWS と Azure で `push_wif_service_account` なしの `push_wif_audience` は、変数を設定したうえで、成り代わるサービスアカウントが与えられるまで FCM は連携のトークンを拒否すると `warnings` で伝える(`SEC-83`)。モジュールはサービスアカウントの鍵を決して作らず、Firebase のプロジェクトの中の何も変えず、プッシュのためにネットワークのリソースを足さない: ワーカーはプラットフォームの既定の外向きの通信で Google に届く。出力: `push_worker_identity`(AWS: ロールの ARN。GCP: サービスアカウントのメールアドレス。Azure: マネージド ID のプリンシパル ID とクライアント ID。プッシュがなければ空)と `push_google_member`(Firebase のプロジェクトで権限を与える IAM のメンバー。GCP では送信のロールを、AWS と Azure では成り代わるサービスアカウントへの `roles/iam.workloadIdentityUser` を与える。オーディエンスが設定されていない間は、`<project-number>` と `<pool>` を会社が埋めるように残す)。プッシュの何も `always_billed` には足さない。

- **共通の出力:** `public_url`、`admin_url`、`snippet_url` と `snippet_integrity`(現在のバージョン付きのクライアントのファイル。`static_dir` の `ayumi-manifest.json` から読む)、`client_keys`、`database_name`、`uploaded_image_store`(アップロードした画像を置くストアの名前)、`identity_secret_ref`(アプリケーションのバックエンドが本人証明用シークレットを読む場所)、`dns_records`(`custom_domain` を設定したときに作る `{ name, type, value }` の一覧)、`always_billed`(この環境の資源のうち、使っていなくても課金されるもの)、`warnings`。
- **振り分け:** `/v1/*` → API、決してキャッシュせず、すべてのメソッド。`/admin/*` とクライアントのファイル → 静的ファイル。ハッシュ付きやバージョン付きのファイルは長くキャッシュし、`index.html` はキャッシュしない。`/images/*` → アップロードした画像(§8.8)、`GET` と `HEAD` だけ、応答の `Cache-Control` のとおりに保持する。`/` と `/admin` は `/admin/` に恒久的にリダイレクトし(301 または 308)、`/admin/` は `/admin/index.html` を返す。コンソールはルートを URL のフラグメントに持つので、それ以外のパスに `index.html` への代替は要らない。
- **画像のストア。** どのモジュールも、アップロードした画像のための非公開のオブジェクトストアを、静的ファイルとは別に 1 つ作り、API の実行時の ID に、そのストアへの `SEC-43` のアクセスだけを与える。画像のために、常時動く資源は足さない。ストアは `deletion_protection` に従う。true のとき、`terraform destroy` は保存した画像を削除せずに失敗する: AWS と GCP では、ストアにオブジェクトが残っている間。Azure では常に。データ用のリソースグループの削除のロックが、ストレージアカウントの削除を、空であってもなくても拒否するためである。false のとき、ストアは中身ごと削除される。保存した画像は環境を使っていない間も課金されるので、ストアは `always_billed` に挙げる。変数と出力の名前は「アップロードした画像」と書く(`uploaded_image_total_mb`、`uploaded_image_store`)。GCP と Azure のモジュールでは、image だけの名前は、すでに API のコンテナのイメージを指しているためである。
- **書き出し**(§11.7)。変数は `enable_export`(bool、初期値 false)、`export_retention_days`(number、初期値 30、1 以上の整数で、`enable_export` が true の間は `event_retention_days` 以下)、AWS では `export_reserved_concurrency`(number、初期値は未設定、1 以上の整数)、GCP と Azure では `export_read_bytes_per_second`(number、初期値 409,600、4,096 から 100,000,000 までの整数。`AYUMI_EXPORT_READ_BYTES_PER_SECOND` が受け付ける範囲)。`enable_export` が false のときは書き出しの資源を 1 つも作らず、API に `AYUMI_EXPORT*` の変数を渡さない。true のとき、モジュールは次を作る: 画像のストアとは別の非公開の書き出し用のストア(AWS と GCP はバケット、Azure はアップロードした画像のストレージアカウントのコンテナ `export`)。`SEC-87` のとおりで、バージョニングはなく、オブジェクトを書いてから `export_retention_days` 日で削除するライフサイクルのルールを持つ(AWS ではワーカーが書ける唯一の前置きである `v1/` の下、GCP と Azure ではストアのすべてのオブジェクト)。自分の ID を持ち、実行時間 300 秒、同時に多くても 1 つの実行の書き出しワーカー(AWS は `build/lambda-export` の Lambda 関数で、予約する同時実行数は `export_reserved_concurrency`、再試行なし。アカウントは予約していない同時実行数を一定以上残す必要があるので、初期値は未設定とする。§11.7 のリースにより、書き出すのは一度に 1 つの起動だけで、リースが取られていると分かった起動はすぐに終わる。GCP はタスク 1 つ、再試行なしの Cloud Run のジョブ。Azure は並列 1、再試行なしの Container Apps のジョブ)。UTC で毎時 15 分のスケジュールと、ワーカーを起動することしかできない ID。そして API に `AYUMI_EXPORT=on` と `AYUMI_EXPORT_RETENTION_DAYS` を、ワーカーにワーカーが読む変数(§18.1)を設定する。`AYUMI_EXPORT_READ_BYTES_PER_SECOND` は、AWS では ⌊`max_read_request_units` / 4⌋ × 4,096、GCP と Azure では `export_read_bytes_per_second` とする。出力 `export_store` はストアを示す(書き出しがなければ空)。ストアがある間は `always_billed` に挙げる。AWS と GCP では、`enable_export` を false に戻すと、`deletion_protection` にかかわらずバケットをファイルごと削除する。ライフサイクルのルールがなくなると、ほかにファイルを削除するものがないためである(`PRIV-07`)。
- **公開の URL。** 各モジュールは API ができる前に公開の URL を知っていて、それを API に渡す。そのため最初の `apply` で、もう動く環境ができる: 独自ドメインがあればそれ。なければエッジのホスト名。エッジを使わない場合は、サービスの既定のホスト — GCP では `https://<service>-<project number>.<region>.run.app`、Azure では `https://<app name>.<default domain of the Container Apps environment>`。
- **エッジの切り替え。** エッジが任意の場合(GCP、Azure)、`custom_domain`、`enable_waf = true`、`waf_policy_id` には `enable_edge = true` が必要である。それなしにいずれかがあれば、モジュールは拒否する。エッジがないとき、未設定の `enable_waf` は無効を意味する。
- **シークレット** は `SEC-44` のとおり。`secret_versions` の数を上げると、そのシークレットをもう一度書き、API のインスタンスを再起動する。モジュールが、すべての数を記録する普通の環境変数 `SECRETS_REVISION` も変えるからである: `admin_password` と `recovery_password` では渡されたハッシュを、`oidc_client_secret` では渡されたクライアントシークレットを、それ以外では新しく作った値を書く。`edge` では、API は `new,previous` を受け取り、エッジより先に更新されるので、通信は途切れない。API をエッジより先に更新できない場合(AWS。関数がディストリビューションのホスト名を必要とする)、API の設定は代わりに、エッジが送るシークレットと、次に数を上げた後にエッジが送るシークレットを持つ。数を上げるとエッジは 2 つ目(API はすでに受け付ける)に切り替わり、その後で初めて 1 つ目を置き換える。どのクラウドでも、`edge` は 1 回の `apply` で 1 ずつ上げる: それより大きく上げると、途切れない保証がなくなる。漏れたエッジのシークレットや状態は、2 回数を上げれば使えなくなる。`token` と `identity` では、新しい値がすぐに古い値を置き換える — 発行済みの決定トークンと本人証明は検証できなくなる。これは漏えいの後に運用者が望むことである。それらを途切れなく計画的にローテーションするのは、クラウド自身のツールを使う運用者の手順で、3 段階からなり、各段階の後に README が説明する API のインスタンスの再起動を行う: `old,new` を保存し、次に `new,old`、次に `new` を保存する(§16.7)。アプリケーションのバックエンドは、読んだ最初の値で本人証明に署名する。この手順の間は `secret_versions` で `token` と `identity` を上げない。上げると作った値を書いてしまうからである。マスターシークレットはローテーションできないので項目がない。
- **費用の上限**(`SEC-37`): 下でクラウドごとに挙げる最大値。
- **レートのルール**(`SEC-49`): `enable_waf` では、エッジは 1 分あたり `waf_requests_per_minute` を超えるリクエストを送るクライアントのアドレスを止める。レートに基づくルールが 5 分単位で数える AWS では、モジュールはそのルールをこの値の 5 倍に設定する。
- **管理用の接続元のアドレス**(`SEC-26`): `admin_allowed_addresses`(既定は空)は、`AYUMI_ADMIN_ALLOWED_ADDRESSES` の範囲を同じ決まりで、50 個まで受け取る。種別 `production` で空の一覧なら、モジュールは拒否する。ほかの種別で空の一覧なら、管理 API がすべてのアドレスからのリクエストを受け付けることを `warnings` の出力で伝える。
- **既存のポリシー**(`SEC-49`): `waf_policy_id` は運用者がすでに持っているポリシーを指す。AWS ではスコープ `CLOUDFRONT` の Web ACL の ARN、GCP では Cloud Armor のセキュリティポリシーの ID、Azure では Front Door のファイアウォールポリシーのリソース ID である。モジュールは新しく作る代わりにそのポリシーを付け、決して変更せず、`waf_requests_per_minute` を使わず、クライアントごとの上限はそのポリシーのルール次第であることを `warnings` で伝える。`waf_policy_id` と `enable_waf = false` が一緒にあれば、モジュールは拒否する。モジュールが自分でポリシーを探すことはない。
- モジュールは `env` と `project` をそのパターンで検証し、どの変数もプロバイダーが受け付けるものに狭めてもよい(**MAY**)(たとえば Azure の `env` で 2 つ続くハイフンを許さない、メモリの大きさ、ログの保持期間)。変わりうるイメージのタグ `latest` は拒否する。Terraform 1.11 以降を必要とし、`terraform validate` と `terraform fmt -check` に通る。

### 19.2 AWS

エッジは常にある。

静的ファイルを置く非公開の S3 バケット(バージョニング、暗号化、公開アクセスの遮断、TLS だけのポリシー) · オリジンアクセスコントロール、`SEC-48` のための応答ヘッダーのポリシー、`CloudFront-Viewer-Address` を転送するオリジンリクエストのポリシー、エッジのシークレットを運ぶオリジンの独自ヘッダー、リダイレクトのための関数、独自ドメインでの最低 TLS 1.2 を持つ CloudFront のディストリビューション · ステージの制限付きの API Gateway の HTTP API → Lambda 関数(arm64、Node.js 24、`handler = "index.handler"` と `AYUMI_WEB_MANIFEST=/var/task/ayumi-manifest.json` を持つ `build/lambda` のバンドル) · 有効期限、ポイントインタイムリカバリー、オンデマンドの最大スループットを持つ DynamoDB のオンデマンドの表 · SSM Parameter Store の `SecureString` のパラメーター · `SEC-43` に従う IAM ロール · 保持期間付きの CloudWatch のロググループ · レートに基づくルールを持つWAF の Web ACL(種類 `production` では既定で付く。運用者の Web ACL も付けられる。`SEC-49`)。AWS で 1 つのクライアントを抑えるのはこれである(`SEC-37`)。

アップロードした画像: 2 つ目の非公開の S3 バケット(バージョニングなし。削除した画像が残らないようにするため。暗号化、公開アクセスの遮断、TLS だけのポリシー、読めるのはディストリビューションだけ) · `/images/*` のキャッシュの振る舞い。オリジンアクセスコントロールを通してバケットを読み、`GET` と `HEAD` だけを許し、静的ファイルのキャッシュのポリシー(クエリ文字列、ヘッダー、cookie を、キャッシュのキーにもバケットへのリクエストにも入れない)を使い、オリジンリクエストのポリシーは付けず、§8.8 のヘッダーのうちオブジェクトと一緒に保存しないものを持つ応答ヘッダーのポリシーを付ける。そのヘッダーはどれも、オリジンが送るものを上書きする · 関数のロールに、そのバケットの `images/*` への `s3:PutObject` と `s3:DeleteObject` だけ。関数が画像を読むことも配信することもない。

固有の変数: `lambda_package_dir`(既定 `../../build/lambda`)、`api_rate_limit` と `api_burst_limit`(既定は毎秒 50 と 100 リクエスト)、`max_read_request_units` と `max_write_request_units`(既定 400 と 400)、`acm_certificate_arn`(`us-east-1` の証明書。`custom_domain` と一緒に必須)。`max_instances` は AWS では既定値を持たない — アカウントは 100 単位の同時実行数を予約せずに残しておかなければならないので、既定値があると小さなアカウントで失敗する。設定した場合は関数の予約済みの同時実行数になる。API Gateway の既定のホストは、エッジがオリジンとして使うので到達できるままである: エッジを通らなかったリクエストは `SEC-40` で拒否されるが、ステージの制限には数えられる。`warnings` の出力がそう伝える。
プッシュ送信ワーカー(§19.1): 2 つ目の Lambda 関数(arm64、Node.js 24、`build/lambda-push` の束で `handler = "index.handler"`、512 MB、タイムアウト 120 秒、予約済みの同時実行数は `push_reserved_concurrency`(既定は未設定。アカウントは予約していない同時実行数を一定以上残す必要があるため。送信する起動は §7.14 のワーカーのリースで同時に 1 つまでとなる)、非同期の呼び出しで再試行なし、イベントの最大の古さ 60 秒)。`SEC-43` に従う自分のロールと自分のロググループを持つ · EventBridge Scheduler のスケジュール `rate(<push_tick_minutes> minutes)`。柔軟な時間枠なし、再試行なし。その自分のロールはその関数を呼び出すことしかできず、入力は固定の `{"ayumi":"push-tick"}` · API Gateway のルートも関数の URL もない。固有の変数: `lambda_push_package_dir`(既定 `../../build/lambda-push`)。

### 19.3 GCP

Cloud Run のサービス(`packages/api` のコンテナで、静的ファイルも配信する。0 まで縮小する。`max_instances` の既定 10。1 インスタンスあたり多くても 40 の同時リクエスト) · 有効期限のポリシー、複合インデックス、ポイントインタイムリカバリー、削除の保護を持つ、ネイティブモードの Firestore の名前付きのデータベース · Secret Manager のシークレット · `SEC-43` に従う専用のサービスアカウント · Artifact Registry のリポジトリ · `log_retention_days` を持つ環境のログバケット、サービスのログをリクエストログを除いてそこへ送るシンク、そしてサービスのログをプロジェクトの既定のバケットから外す除外設定。そのため、リクエストログはどこにも残らない。

`enable_edge = true`(`custom_domain` が必要)では: マネージド証明書、HTTP から HTTPS へのリダイレクト、TLS 1.2 のポリシー、オリジンのキャッシュヘッダーに従う Cloud CDN、サーバーレスのネットワークエンドポイントグループ、エッジのシークレットとクライアントのアドレスのリクエストヘッダー、任意の Cloud Armor のポリシーを持つ、グローバルな外部アプリケーションロードバランサー。サービスはロードバランサーからの通信だけを受け付ける。`enable_edge = false` では、サービスは公開で、`AYUMI_EDGE=none` と `AYUMI_TRUSTED_PROXY_HOPS=1` である。

アップロードした画像: リージョンの非公開の Cloud Storage のバケット(均一なバケットレベルのアクセス、公開アクセスの防止を強制、バージョニングなし、削除したオブジェクトの保持なし)。既定のロール `roles/storage.objectUser` を、そのバケットに限ってサービスアカウントに与える。このロールは、オブジェクトの作成・読み取り・削除のほかに、そのバケットのオブジェクトの一覧と上書きも含む(`SEC-43`)。サービスが自分で `/images/*` を配信する。エッジがある場合、Cloud CDN は応答をヘッダーのとおりに保持し、クエリ文字列はキャッシュのキーに入れず、振り分けのルールは足さない。エッジがない場合、`warnings` の出力は、アップロードした画像の表示が 1 回ごとにサービスへのリクエストになることを伝える。

固有の変数: `gcp_project_id`、`max_request_concurrency`(1 インスタンスの同時リクエスト、`SEC-37`。既定 40、多くても 40)、`api_image_tag`(§19.6 の手順 4 で送ったタグ)、`api_image`(完全なイメージの参照。`create_registry` が false のときに代わりに必要)、`enable_edge`(既定 false)、`create_registry`(既定 true)。固有の出力: `image_repository`。`warnings` の出力は、データベースの上限がないことを伝える(`SEC-37`)。
プッシュ送信ワーカー(§19.1): Cloud Scheduler の API を有効にする · `SEC-43` に従う専用のサービスアカウント · 同じイメージからの 2 つ目の Cloud Run サービス。引数 `dist/push-worker/index.mjs --http`、内部からの通信だけを受け付け、公開の呼び出し元はなく、インスタンスは多くても 1、同時リクエスト 1、0.5 vCPU、512 MiB、リクエストのタイムアウト 120 秒、使わないときは 0 まで縮む · そのサービスについてだけ `roles/run.invoker` を持つ 2 つ目のサービスアカウント · そのアカウントの OIDC トークン付きで `POST /tick` を送る Cloud Scheduler のジョブ `*/<push_tick_minutes> * * * *`(UTC)。再試行なし、試行の期限 150 秒。

### 19.4 Azure

リソースグループ。そして Cosmos DB のアカウントと、アップロードした画像のストレージアカウントだけを持つ 2 つ目のリソースグループ `${project}-${env}-data-rg`。これは `deletion_protection` では削除のロックを持つので、`terraform destroy` でも置き換えでも、どちらのアカウントも削除されない(`SEC-46`) · Container Apps の環境とアプリ(`packages/api` のコンテナで、静的ファイルも配信する。0 まで縮小する。`max_instances` の既定 10。レプリカあたり `max_request_concurrency` の同時リクエストの HTTP のスケールのルール) · サーバーレスモードの Cosmos DB のアカウント。強い整合性、1 つのデータベースとコンテナ、項目ごとの有効期限、7 日の復元可能期間を持つ継続的バックアップ、ローカル認証は無効。データプレーンの独自のロールを、1 つのコンテナの範囲でアプリの ID に割り当て、そのデータ操作はちょうど `readMetadata`、`items/create`、`items/read`、`items/replace`、`items/upsert`、`items/delete`、`executeQuery`、`readChangeFeed` である(ワイルドカードはない。ドライバーはドキュメントを、読んで `If-Match` で置き換えることで変え、部分的な更新は決して使わない) · ロールに基づくアクセスを持ち、`deletion_protection` が真なら消去の保護を持つ Key Vault(消去の保護は一度有効にすると無効にできない) · `SEC-43` に従うユーザー割り当てのマネージド ID · Log Analytics のワークスペース · コンテナレジストリ。

`enable_edge = true` では: エンドポイント、ルート、エッジのシークレットを加えるルールセット、任意の WAF のポリシーを持つ Front Door Standard のプロファイル。クライアントのアドレスは `X-Azure-ClientIP` から得る。`enable_edge = false` では、アプリは公開で、`AYUMI_EDGE=none` と `AYUMI_TRUSTED_PROXY_HOPS=1` である。アプリは自分のシークレットを、バージョンを指定せずに Key Vault のシークレットを参照する Container Apps のシークレットから、環境変数として読む(`AYUMI_SECRETS_PROVIDER=env`)。そのため、Key Vault に保存した値は、レプリカが再起動したときに API に届く。

アップロードした画像: データ用のリソースグループの中のストレージアカウント(HTTPS だけ、最低 TLS 1.2、blob への公開アクセスなし、共有キーによる認可は無効)。そのグループの削除のロックより先に破棄されるように宣言する。その中に非公開のコンテナ `uploads` を 1 つ。データ操作がちょうど `blobs/read`、`blobs/write`、`blobs/delete` である独自のロール(一覧も、コンテナに対する操作も含まない)を、そのコンテナの範囲でアプリの ID に割り当てる。アプリが自分で `/images/*` を配信する。エッジがある場合、Front Door は既存のルートを通して応答を保持する。そのルートのキャッシュのキーはクエリ文字列を含むので、アプリは、クエリ文字列の付いた画像のリクエストには、ストアを読まずに答える(§8.8)。エッジがない場合、`warnings` の出力は、アップロードした画像の表示が 1 回ごとにアプリへのリクエストになることを伝える。

固有の変数: `subscription_id`。`api_image_tag`、`api_image`、`enable_edge`(既定 false)、`create_registry`(既定 true) は GCP と同じ意味である。`max_request_concurrency`(スケールのルールが別のレプリカを始める、レプリカあたりの同時リクエストの数。既定 40、多くても 40)。固有の出力: `image_repository`。`warnings` の出力は、データベースの上限がないことを伝える(`SEC-37`)。
プッシュ送信ワーカー(§19.1): `SEC-43` に従うユーザー割り当てマネージド ID(最初の段階で作る)。カスタムの Cosmos DB のデータのロールと、環境のシークレットについての Key Vault の読み取りをそれに割り当てる · 同じイメージからの Container Apps のジョブ。コマンド `node dist/push-worker/index.mjs --once`、スケジュールのトリガー `*/<push_tick_minutes> * * * *`、並列数 1、レプリカの再試行なし、レプリカのタイムアウト 300 秒、0.25 vCPU と 0.5 GiB、その ID とその `AZURE_CLIENT_ID`。ジョブは通信の入口を持たない。ID の URI が `push_azure_token_audience` である Entra のアプリケーションは、モジュールではなく会社が作る(README)。

### 19.5 ビルドの成果物

`pnpm build` は、デプロイに必要なものをすべて作る。

| パス | 中身 |
|---|---|
| `build/static/` | `admin/`(コンソール)、すべてのリリースの `ayumi-<version>.js`、`ayumi.js`、`ayumi.debug.js`、`ayumi-manifest.json` |
| `build/lambda/` | `handler` をエクスポートする `index.mjs` と、`ayumi-manifest.json` |
| `build/lambda-push/` | `index.mjs`。Lambda 用のプッシュ送信ワーカーで、`handler` をエクスポートし、スケジューラーの入力だけを受け付ける |
| `build/lambda-export/` | `index.mjs`。Lambda 用の書き出しワーカーで、`handler` をエクスポートし、スケジューラーの入力 `{"ayumi":"export-tick"}` だけを受け付ける |
| `packages/api/dist/push-worker/` | `index.mjs`。コンテナとローカル用のプッシュ送信ワーカー: `--once` は 1 回起動して終わり、`--http` は `PORT` で `POST /tick` だけを受け付ける |
| `packages/api/dist/export-worker/` | `index.mjs`。コンテナとローカル用の書き出しワーカー: `--once` は 1 回実行して終わる |
| `packages/api/dist/server/` | バンドルした Node.js のサーバーである `index.mjs`。`AYUMI_STORAGE=firestore` または `AYUMI_OBJECT_STORAGE=gcs` では、Firestore のクライアントがディスクからファイルを読み込み、Cloud Storage のドライバーが、アクセストークンを発行するライブラリを実行時に読み込むので、API のパッケージの本番用の依存をその隣にインストールしておく必要もある(Dockerfile がそれをインストールする) |
| `packages/api/Dockerfile` | リポジトリのルートからコンテナイメージを作り、`build/static` を `/app/static` にコピーし、`AYUMI_STATIC_DIR=/app/static` を設定し、`PORT` で待ち受ける |

### 19.6 デプロイの手順

1. `pnpm install --frozen-lockfile` と `pnpm build`。
2. その環境について `ayumi-cx init`(§20.1)。
3. 環境のファイルを読み込み、この環境自身の状態と作業ディレクトリで Terraform を初期化する。

   ```
   set -a; . environments/<env>/.env.<env>; set +a
   export TF_DATA_DIR="$PWD/environments/<env>/.terraform"
   terraform -chdir=infra/<cloud> init -backend-config="path=$PWD/environments/<env>/terraform.tfstate"
   ```
4. GCP と Azure: `terraform -chdir=infra/<cloud> apply -var-file="$PWD/environments/<env>/<cloud>.tfvars" -target=<the registry resource>`。その後、リポジトリのルートから `linux/amd64` 向けに `packages/api/Dockerfile` をビルドし、`<image_repository output>:<tag>` のタグを付けて送る。
5. `terraform -chdir=infra/<cloud> apply -var-file="$PWD/environments/<env>/<cloud>.tfvars"`(GCP と Azure: `-var api_image_tag=<tag>` 付き)。独自ドメインを使う場合は、`dns_records` の出力のレコードを作る。
6. 最終的なクライアントのコード片を書くために `ayumi-cx init --env <env> --public-url <the public_url output>`。
7. コンソールにサインインし、二要素認証を登録する。
8. プッシュ通知(任意): `--push-fcm-project` を付けて `init` し(AWS と Azure では最初はオーディエンスなしで)、apply する。会社に、README のとおりロールと、AWS と Azure ではワークロード ID のプロバイダーと、成り代わる鍵のないサービスアカウント(`SEC-83`)を、`push_worker_identity` の出力について作ってもらう。その後オーディエンスとサービスアカウントを付けて `init` し、もう一度 apply する。コンソールの設定の画面は、`push_tick_minutes` 分以内に動作の記録を示す。

`init` は、選んだクラウド向けの正確なコマンドを表示する。アップグレードでは手順 1、3、4、5 を繰り返す。

---

## 20. コマンドラインインターフェース

パッケージ `ayumi-cx` は、2 つのコマンドを持つ 1 つの実行ファイルを提供する。どちらも既定では完全に対話式で、`--non-interactive` で完全にスクリプトから使える。メッセージは英語と日本語で出せる(`--lang en|ja`、既定はシステムのロケールから)。CLI はネットワークへのリクエストを行わず(P1)、料金や商用の情報を決して表示しない。

終了コード: `0` 成功、`1` 予期しない失敗、`2` 無効な引数または検証の失敗、`3` 利用者による取り消し。フラグの位置にある `--help`(`-h`)は、他の引数が何であれ、そのコマンドの使い方を表示して `0` で終わる。`--lang` はコマンドの前に置いてもよい。

CLI が書くパスはすべて、先に解決し、出力ディレクトリの中(`--apply` では走査したルートの中)にとどまらなければ拒否する。シンボリックリンクには決して従わない。§20.1 と §20.2 で決めたファイル名はそのまま使う。それ以外の生成するファイルやディレクトリの名前(たとえば元のパスから名付けるパッチ)は `[a-z0-9-]{1,64}` に一致するスラッグで、重なったときは数字の接尾辞を付ける。

### 20.1 `ayumi-cx init`

1 つの環境についての選択を集め、その設定を書く。

| 質問 | フラグ | 決まり |
|---|---|---|
| クラウド | `--cloud aws\|gcp\|azure\|local` | — |
| 環境の名前 | `--env <name>` | `AYUMI_ENV` のパターンに一致する自由な文字列(`dev`、`stg`、`qa`、`uat`、`prod`、…)。 |
| 環境の種別 | `--kind production\|staging\|test\|development` | 名前から候補を出す: `prod*` → production、`stg*` / `stag*` / `uat` → staging、`test*` / `qa` → test、それ以外 → development。 |
| プロジェクトの接頭辞 | `--project <name>` | 既定 `ayumi`。 |
| リージョン | `--region <id>` | 既定: `ap-northeast-1`(AWS)、`asia-northeast1`(GCP)、`japaneast`(Azure)。 |
| クライアント | `--clients web,ios,android,flutter` | 少なくとも 1 つの `Client`(§3.3)。`flutter` は `ios` と `android` のクライアントキーを使う(§14.7)。 |
| 許可する Web のオリジン | `--allowed-origins <list>` | `web` を選んだときは必須。`https:` のオリジン(`local` ではどのオリジンでもよい)。 |
| リンクのスキーム | `--link-schemes <list>` | アプリのプラットフォームを選んだときに聞く。 |
| 画像のオリジン | `--asset-origins <list>` | 任意。 |
| レポート用タイムゾーン | `--timezone <iana>` | 既定: システムのタイムゾーン。後から変えられない。 |
| 最初の管理者のメールアドレス | `--admin-email <email>` | — |
| 最初の管理者のパスワード | 対話式の質問または `--admin-password-stdin` | フラグの値や環境変数では決して受け取らない。`SEC-01` に従って検証する。`--admin-password-stdin` には `--non-interactive` が必要である。端末のない対話式の実行は、コード 2 で終わる。標準入力のない非対話モードでは、ランダムなパスワードを作って `initial-password.txt`(モード `0600`)に書き、パスだけを表示する。 |
| 二要素認証、承認 | `--mfa`、`--approval` | 既定 `required` / `required`(`local` では `optional` / `off`)。 |
| 本人確認 | `--identity-verification required\|unverified` | 既定 `required`。 |
| 管理用の接続元のアドレス | `--admin-allowed-addresses <一覧>` | コンソールと管理 API を使ってよい接続元の、CIDR 表記のアドレスの範囲(`SEC-26`)。種別が `production` なら必須である(`0.0.0.0/0,::/0` ですべてのアドレスを許す)。それがないか空の一覧の非対話の実行は、コード 2 で終わる。ほかの種別では任意で、無ければ空のまま。 |
| エッジ | `--edge on\|off` | GCP と Azure。既定は種別 `production` なら `on`、それ以外は `off`。質問は、エッジに固定の料金がかかることを伝える。 |
| 既存のエッジのポリシー | `--waf-policy-id <ID>` | 任意で、質問はしない。`waf_policy_id` に書く(§19.2、`SEC-49`)。AWS ではスコープ `CLOUDFRONT` の Web ACL の ARN(`arn:aws:wafv2:us-east-1:<アカウント>:global/webacl/<名前>/<ID>`)、GCP では `projects/<プロジェクト>/global/securityPolicies/<名前>`、Azure では Front Door のファイアウォールポリシーのリソース ID。`local`、`--edge on` のない GCP と Azure、ほかの形の値は、コード 2 で拒否する。空の値は記録された値を消す。 |
| シングルサインオン | `--oidc-issuer <url>`、`--oidc-client-id <id>`、`--oidc-allowed-domains <list>` | 任意で、聞かない。§18.1 の規則に従う(`http:` は `local` のループバックのホストだけ)。発行者とクライアント ID は一緒に渡す。空の `--oidc-issuer` は、シングルサインオンを、そのクライアント ID、クライアントシークレット、ドメインと一緒に取り除く。発行者があってクライアントシークレットが保存されていないときは、クライアントシークレットを、入力を隠して聞くか、`--oidc-client-secret-stdin` で標準入力から読む。`--oidc-client-secret-stdin` には `--non-interactive` が必要で、`--admin-password-stdin` と一緒には使えない。それのない非対話の実行は、コード 2 で終わる。`--oidc-client-secret-stdin` をもう一度渡すと、保存したクライアントシークレットを置き換える。引用符(`'`)や逆スラッシュを含むクライアントシークレットは `.env.<env>` に書けないので、コード 2 で断る。クライアントシークレットは、フラグの値や環境変数では決して受け取らない。 |
| パスワードでのサインイン | `--password-sign-in on\|off` | 任意で、聞かない。既定は `on`。`off` にはシングルサインオンが必要で(`SEC-28`)、なければ終了コード 2。 |
| プッシュ通知 | `--push-fcm-project <id>`、`--push-wif-audience <audience>`、`--push-wif-service-account <email>`、`--push-azure-token-audience <uri>` | `ios`、`android`、`flutter` を選んだときだけ聞く: Firebase Cloud Messaging でプッシュ通知を送るかどうか(既定はいいえ)、次にプロジェクト ID、AWS と Azure ではオーディエンス(空なら、まずワーカーの ID だけを作る。§19.1)、Azure ではトークンのオーディエンス(既定 `api://<project>-<env>-push`)。§18.1 の決まりに従う。選んだクラウドに当てはまらないフラグ(GCP での `--push-wif-*`、Azure 以外での `--push-azure-token-audience`)は終了コード 2。空の `--push-fcm-project` は、ほかの値とともにプッシュを取り除く。プッシュの値はどれもシークレットではない: 値は `<cloud>.tfvars` に、`local` では `AYUMI_PUSH_CREDENTIALS=gcp` とともに `.env.<env>` に入る。AWS か Azure でオーディエンスが設定されていない間は、実行のたびに、README の会社向けのコマンドを、わかっている値をすべて埋めて表示する。成り代わる鍵のないサービスアカウント `ayumi-push-<env>@<project id>.iam.gserviceaccount.com` と、それを設定する `init` もこれに含む。AWS か Azure でオーディエンスがあってサービスアカウントが無いときは、設定するまで送信が断られることを伝え、そのサービスアカウントを設定する `init` を表示する。 |
| クラウド固有の設定 | `--gcp-project`、`--azure-subscription`、`--domain`、`--certificate-arn` | 選んだクラウドについてだけ聞く。選んだクラウドに当てはまらないフラグ(これらのどれか、GCP と Azure 以外での `--edge`、`local` での `--region` や `--project`)は、コード 2 で終わる。`--domain` は、種別が `production` の AWS と、エッジを使う GCP では必須である。AWS ではさらに `--certificate-arn`(`us-east-1` の ACM の証明書)が必要で、Azure では `--edge on` が必要である(§19.4)。それらのない非対話の実行は、コード 2 で終わる。 |
| 公開の URL | `--public-url <url>` | 任意。最初のデプロイの後でわかる。`--domain` があれば `https://<domain>` で、それ以外の値はコード 2 で終わる。`local` では `http://localhost:8787`。 |

その他のフラグ: `--out <dir>`(リポジトリのルート。既定は現在のディレクトリ)、`--rotate-client-keys`、`--reset-admin`(既存の環境だけ。それ以外は終了コード 2: 復旧するオーナーのメールアドレスを `--admin-email` から取るか尋ね、新しいパスワードを最初の管理者のものと同じ方法で受け取り、`SEC-08` の復旧の値を書き、最初の管理者についての答えは残す)、`--dry-run`(書くことになるものを表示する)、`--non-interactive`。

出力(`environments/<env>/` の下):

| ファイル | 中身 |
|---|---|
| `ayumi.json` | シークレットを除くすべての答えと、`init` が書いたシークレットでないすべてのファイルの SHA-256。そのため、その後に変更されたファイルは、置き換える前に知らせる。`init` をもう一度実行するときの既定値の出どころであり、フラグのない設定を編集する場所である(§18.3)。 |
| `.env.<env>`(モード `0600`) | `local` では: API が必要とするものすべて。作ったシークレット(本人確認が `unverified` の間も本人証明用シークレットを含む)、公開の URL から得た `PORT`、そして起動コマンドを実行するリポジトリのルートからの相対パスで `AYUMI_STATIC_DIR=build/static`、`AYUMI_SQLITE_PATH=environments/<env>/ayumi.sqlite`、`AYUMI_OBJECT_STORAGE=directory`、`AYUMI_OBJECT_DIR=environments/<env>/objects`。クラウドでは: `TF_VAR_admin_password_hash`、`--reset-admin` の後は `TF_VAR_recovery_password_hash`、シングルサインオンがあれば `TF_VAR_oidc_client_secret` だけ。シングルサインオンがあれば、`local` のファイルにも `AYUMI_OIDC_CLIENT_SECRET` を入れる。1 行に 1 つの `NAME='value'` で、シングルクォートで囲み、変数の展開はしない。`'`、`\`、制御文字を含む値は書けないので、`init` はそのような値を拒否する(終了コード 2)。 |
| `<cloud>.tfvars` | §19 の変数の値。シークレットは決して含めない。`local` では書かない。 |
| `clients/web/snippet.html`、`ayumi.mjs`、`ayumi.d.mts` · `clients/ios/Ayumi.swift`、`AyumiSetup.swift` · `clients/android/Ayumi.kt`、`AyumiSetup.kt` · `clients/flutter/ayumi.dart`、`ayumi_setup.dart` | 選んだクライアントごとに、1 ファイルのクライアントと、エンドポイントとクライアントキーを入れた `installationSnippet` の結果(§14.9)。Web のコード片は、バージョン付きのファイル名とその integrity の値を持つ。1 ファイルのクライアントは常に書く。`installationSnippet` のファイルは、公開の URL がわかってから(`--public-url`、`--domain` からの `https://<domain>`、または `local` の既定値)だけ書き、実行の中でそう伝える。CLI のパッケージは、ビルドのときにクライアントのファイルとリリースのマニフェストを埋め込む。`init` はそれらのためにリポジトリもネットワークも読まない。 |
| `initial-password.txt`(モード `0600`) | パスワードを作ったときだけ: 作ったパスワードごとに 1 行の `<e-mail> <password>`。 |

決まり:

- クライアントキーは `init` が作り(`ck_<platform>_<32 hex>`)、`client_keys` を通して Terraform に渡す。キーは、選んだクライアントが動くプラットフォームごとに 1 つ作る: `web`、`ios`、`android` はそれぞれ自分の分、`flutter` は `ios` と `android` の分。以前の `ayumi.json` に `Platform` でないもの(`flutter`)のキーがあれば、読んだうえで捨てる: そのキーはどのファイルにも書かない。
- 既存の環境についてもう一度 `init` を実行するのは更新である: 答えの既定値は `ayumi.json` から取る。クライアントキー、ローカルのシークレット、パスワードのハッシュは、`--rotate-client-keys` や `--reset-admin` がなければそのまま残す。そのため、導入済みのコード片は有効なままである。対話モードでは、何かを書く前に変更点を挙げて確認する。
- 既存の環境のクラウド、プロジェクトの接頭辞、リージョン、GCP のプロジェクト、Azure のサブスクリプション、レポート用タイムゾーンは変えられない。違う値はコード 2 で終わる。同じ状態の下で、別の資源やデータを指すことになるからである。
- パスワードは `SEC-01` の形式でローカルでハッシュにする。作った最初のパスワードを除き、その平文は決して書かない。
- クラウドでは、`ayumi.json` が `secretVersions` を持ち、`init` はそれを `<cloud>.tfvars` に `secret_versions` として書く(§19.1)。そこにすでにある数より下げることは決してない。最初の管理者のハッシュが変わったら `admin_password` を上げ、`--reset-admin` のたびに `recovery_password` を上げ、クライアントシークレットが変わったら `oidc_client_secret` を上げる。新しい値がシークレットストアに届くようにするためである。
- `ayumi.json` と `.tfvars` はシークレットを含まず、コミットしてよい。`environments/` の下のそれ以外はすべて Git で無視する。
- コマンドは最後に、§19.6 の次に実行する正確なコマンドを表示する。`local` では、リポジトリのルートからサーバーを起動するコマンド `node --env-file=environments/<env>/.env.<env> packages/api/dist/server/index.mjs` を表示する。

### 20.2 `ayumi-cx migrate`

既存の計測コードを読み、それを Ayumi に移すために必要なものをすべて作る。明示的に指示されない限り、ソースの木には触れない。

**入力:** `--source <path>`(ファイルまたはディレクトリ、繰り返し可)と / または `--input-type js|ts|html|swift|kotlin|java|dart|json|css` 付きの `--stdin`。

**対応するソース:** JSX を含む JavaScript と TypeScript(`.js .jsx .mjs .cjs .ts .tsx`)、インラインのスクリプトを含む HTML、Swift、Kotlin、Java、Dart、CSS、JSON。`node_modules`、`.git`、`dist`、`build`、`Pods`、`.gradle`、`.dart_tool`、`vendor`、`DerivedData` という名前のディレクトリは飛ばす。1 MiB より大きいファイルは報告して飛ばす。出力ディレクトリは決して走査せず、その中の `--source` や `--definitions` のパスはコード 2 で終わる。

**候補と選択。** 検出は静的に行う: JavaScript、TypeScript、HTML は構文木に解析する。Swift、Kotlin、Java、Dart は、文字列・コメント・対応する括弧を理解する字句解析器で走査する。検出が作るのは **候補** だけで、受け手の式(呼び出し)、スクリプトのホスト(タグ)、ファイル(テンプレートと定義)ごとにまとめる。まとまりを変換するのは、それが選ばれたときだけである — 対話式に、または `--receiver <name>`、`--call <receiver.method>`、`--tag-origin <host>`、`--definitions <path>`、`--all` で選ぶ。選択のない非対話の実行は何も変換せず、候補を報告する。構文エラーを回復してやっと解析できるファイルにはパッチを作らず、解析できないファイルは飛ばす。どちらも報告する。

| 種類 | 認識する形 | 変換の結果 |
|---|---|---|
| 旧来のタグ | 他のオリジンからの外部の `<script src>`、またはそれを差し込むインラインのローダー(そのホストは、作ったスクリプト要素の `src` に与えた値。他の処理もするインラインのスクリプトは、報告して人に任せる) | それを取り除き Ayumi のコード片を差し込むパッチ。`--env <name>`(`environments/<name>/` を読む)、または `--endpoint` と `--client-key` が必要である。それらがなければタグのパッチは作らず、報告でそう伝える。 |
| イベントの呼び出し | メソッドが `track, trackEvent, logEvent, sendEvent, event, send, record, capture, emit` のどれか、または `--call` の形である `receiver.method("name", { … })`。`fn("event" \| "track" \| "send", "name", { … })`。`receiver.push({ event: "name", … })` | イベントカタログの項目と、型付きのロガーの呼び出しにするパッチ。 |
| 本人の呼び出し | `identify`、`setUserId`、`setUser`、`login` | `setUser`。本人確認が `unverified` でなければ本人証明が必要であることを、報告で説明する。 |
| プロフィールの呼び出し | `setUserProperties`、`setUserProperty`、`setTraits`、`setAttributes`、`setProfile` | `setProfile`。 |
| 表示の呼び出し | `page`、`pageview`、`trackPageView`、`screen`、`trackScreen`、`setScreen` | Web では、文として使われている表示の呼び出しは取り除き(自動のページ表示、`autoPageView`)、値が使われているものは `page()` にする。引数がコードを実行する Web の表示の呼び出し(リテラル、識別子、メンバーの読み取り、およびそれらのテンプレート・演算子・配列・オブジェクト以外のものを含む)は変換しない。アプリでは、画面名付きの呼び出しは `screen(name)` にし、文として使われている引数なしのものは取り除く。 |
| メッセージのテンプレート | 重ねて表示するためのマークアップを持つ HTML / CSS のファイルや JSON の文字列フィールド(`--source` で渡されたもの、または名前に `popup`、`modal`、`overlay`、`banner`、`campaign` を含むファイルとして見つけたもの) | サニタイズしたバリアントの内容: 各 HTML のテンプレートは、バリアント 1 つ、トリガー `immediate`、すべてのページ、対象 `all`、背景付きの中央のレイアウトを持つ下書きの `web` のお知らせになる。CSS のファイルは同じベース名の HTML のファイルと一緒にだけ使い、そうでなければ報告する。テキストの中のプレースホルダー `{{x}}`、`${x}`、`#{x}`、`%x%` は `{{ profile.x }}` になる。それ以外の場所のプレースホルダーは、対応していないものとして報告し、人に任せる。 |
| 配信の定義 | 内容のキーを少なくとも 1 つ(`variants`、`patterns`、`abtest` の項目の中も含む)と、下の表の条件のキーを 1 つ持つ JSON オブジェクト、または `--definitions` の下のどのオブジェクトでも | 下のとおりに対応させた下書きの `web` のお知らせ。 |

配信の定義の対応(キーは ASCII で大文字小文字を区別せず、`_` と `-` を無視して照合する):

| 旧来のキーのパターン | Ayumi のフィールド |
|---|---|
| `url`、`urls`、`path`、`paths`、`pageurl`、`urlpattern`(文字列または一覧。`*` のワイルドカード) | `targeting.pages.include`(`glob`、ワイルドカードがなければ `equals` / `contains`) |
| `excludeurl`、`excludepaths` | `targeting.pages.exclude` |
| `delay`、`delayseconds`、`timeonpage`、`dwell`、`staytime`(秒。キーが `ms` で終わればミリ秒) | `trigger: dwell` |
| `scroll`、`scrolldepth`、`scrollpercent` | `trigger: scroll` |
| `event`、`eventname`、`triggerevent` | `trigger: event` |
| `frequency`、`maxdisplays`、`maximpressions`、`cap` | `frequency.maxImpressionsTotal` |
| `oncepersession` | `frequency.maxImpressionsPerSession = 1` |
| `startdate`、`startat`、`enddate`、`endat` | `schedule` |
| `loggedin`、`memberonly`、`audience` | `targeting.audience` |
| `device`、`devices` | `targeting.deviceTypes` |
| `ratio` / `weight` / `rate` を持つ `variants`、`patterns`、`abtest` | `variants[].allocation`(ベーシスポイント(1 万分の 1 を単位とする割合)に正規化し、切り捨てる。`control`、`holdout`、`original` という名前のバリアントや、内容のないバリアントは作らず、その取り分は配分しないまま残るので、それがホールドアウトになる) |
| `html`、`template`、`css`、`style` | `variants[].content` |
| `position`、`overlay`、`backdrop` | `variants[].content.layout`(位置がなければ中央。overlay や backdrop のキーがなければ、中央のときだけ背景を付ける) |
| それ以外のすべてと、そのフィールドに合わない値(知らない対象の語、形の崩れた日付、2 つ目のトリガーのキー、1–1000 の外の頻度) | 報告の「Unmapped」に挙げる。黙って捨てることは決してない。 |

その他のフラグ: `--out <dir>`(既定 `./ayumi-migration`)、`--platforms <list>`(ロガーの対象。それぞれが `Client`。既定: 入力の中で検出したクライアント)、`--dry-run`(報告だけ)、`--yes`(尋ねずに出力を書く)、`--apply`(ソースへのパッチも適用する)、`--force`、`--agent-plan`(`migration-plan.md` を出す)、`--format text|json`(標準出力への報告)、`--non-interactive`。

`--out` の中の **出力**:

| パス | 中身 |
|---|---|
| `import.json` | 下書きのお知らせとセグメントを持つ `ImportBundle`(§12.4)。 |
| `content/<campaign>/<variant>.html`、`.css` | 確認のための、サニタイズした内容。 |
| `events.json` | イベントカタログ: 名前、推測した型と省略可能かどうかを付けた属性、ファイルと行を付けたすべての出現箇所。 |
| `loggers/web/ayumi-events.ts`、`loggers/ios/AyumiEvents.swift`、`loggers/android/AyumiEvents.kt`、`loggers/flutter/ayumi_events.dart` | 対象のプラットフォームごとの型安全なロガー。イベントごとに型付きの関数を 1 つ持ち、`CL-06` の上に作る。 |
| `patches/*.patch` | 走査したソースに対する unified 形式の差分(呼び出しの置き換え、タグの置き換え)。標準のパッチツールで適用でき、元にも戻せる。 |
| `report.md`、`report.json` | 移行の報告: 件数、すべての候補とその変換結果または変換しなかった理由、サニタイザーが取り除いたもの、対応させられなかったキー、動的な(リテラルでない)イベント名、`AYUMI_ASSET_ORIGINS` か置き場所の移し替えが必要な外部の画像のオリジン、次の手順。 |
| `migration-plan.md`(`--agent-plan`) | AI コーディングエージェントのための構造化した前提情報: 一覧、未決の判断、ファイルと行を参照した順序付きの作業、受け入れの確認、守るべき制約。 |

報告のファイルは英語で書く。`--lang` は端末のメッセージに適用する。パッチを当てた Web のモジュールと Dart のファイルは、`--out` からの相対パスでロガーを import し、報告の次の手順は、ロガーとクライアントのファイルをどこに置くかを伝える。

**安全のための流れ(P7):**

1. まず分析を行い、報告のプレビューを表示する。この時点では何も書いていない。
2. 出力ディレクトリに書く前に、利用者が確認する(または `--yes`)。`--dry-run` は手順 1 の後で止まる。
3. ソースを変更するのは `--apply` のときだけで、すべてのファイルを挙げた 2 回目の確認の後である。`--force` がなければ、`--apply` は、Git の作業ツリーの中にあり、内容がインデックスの項目や `HEAD` と違うファイル、または追跡されていない・無視されている・ステージ済み・衝突中のファイルに触れることを拒否し、Git を実行できなければすべてのファイルを拒否する。各ファイルは、サブモジュールを含めて自分のリポジトリに対して確かめ、走査したリポジトリが設定したプログラム(内容のフィルターなど)は実行しない。
4. 属性の型はリテラルから推測する: 文字列、数値、真偽値。それ以外は 3 つの和の型とし、報告で示す。Ayumi の属性は平らなので(§3.2)、入れ子の値は報告で示す。

### 20.3 コーディングエージェントとの対話によるセットアップ

リポジトリには、AI コーディングエージェントが §20.1 と §19.6 のセットアップを対話として進めるための指示のファイルを 1 つ置く: `.agents/skills/ayumi-setup/SKILL.md`。スキル `ayumi-setup` として起動する。`.claude/skills/ayumi-setup/SKILL.md` は同じ名前と説明を持ち、このファイルを参照するだけなので、どちらの場所からも同じ指示が始まる: Codex は 1 つ目の場所を読み(`$ayumi-setup`)、Claude Code は 2 つ目の場所を読む(`/ayumi-setup`)。どちらの場所も読まないエージェントのために、`AGENTS.md` がこのファイルを指す。

この指示は、それ自体の動作を何も足さない。`environments/` の下のファイルは、これまでどおりすべて `--non-interactive` を付けて呼び出した `ayumi-cx init` が書く。エージェントが受け持つのは対話である: アプリケーションのソースツリーを読んでプラットフォーム・オリジン・リンクのスキームを提案し、それぞれの選択を説明し、本番の実行の前に `--dry-run` を見せ、生成したクライアントのファイルをアプリケーションに組み込む。指示は、エージェントに次の決まりを守らせる:

- **秘密を対話に入れない。** エージェントは `.env.*`、`initial-password.txt`、Terraform の状態、ローカルのデータベースを読まず、表示もしない。パスワード、秘密、クラウドの認証情報を尋ねず、コマンドラインにも渡さない。最初の管理者のパスワードは、`init` が生成するか(§20.1)、利用者が自分の端末に入力する。
- **`environments/` の外の変更は、すべて人が承認する。** アプリケーションのソースツリーへの変更は、行う前に見せる。`terraform apply`、イメージの送信、`migrate --apply`、そのほかクラウドのリソースを作るか変えるコマンドは、利用者がそのコマンドを承認した後にだけ実行する。
- **安全な既定値を保つ。** 2 段階認証、承認、本人確認は既定値のままにする。別の値にするのは、何が弱くなるかを伝えた後で利用者が求めたときだけである。
- **金額を言わない。** 費用については README を案内し、使っていなくても料金がかかるものを挙げる。エージェント自身の数字は示さない。

同じ 2 つの場所にある 2 つ目のスキル `ayumi-migrate`(`$ayumi-migrate`、`/ayumi-migrate`)は、§20.2 の移行を同じ決まりのもとで対話として進め、これも動作を何も足さない: 出力フォルダーのファイルは、すべて `ayumi-cx migrate` が書く。加えて、エージェントは出力フォルダーを書く前に `--dry-run` の分析を見せ、アプリケーションを変えるのは(手で変えるときも `--apply` を使うときも)利用者がその変更を承認した後だけである。`import.json` の取り込み(§12.4)は利用者に任せ、利用者は何かが作られる前に `dryRun=true` の結果を読む。取り込んだお知らせは下書きのままで、エージェントは公開も承認も予約もせず、自分では取り込まない。ほかのツールのコードを外す提案は、イベントが Ayumi に届いていることを利用者が確かめた後にだけ行う。

どちらのスキルも、最後の報告の後に 1 回だけ、GitHub で Ayumi のリポジトリにスターを付けるかを尋ねる。スターを付けるのは利用者が承諾した後だけで、利用者自身がサインインしている GitHub の CLI を使う。サインインしていなければ、リポジトリのアドレスを示す。同じ対話の中で二度は尋ねず、断られたときや返事がないときは、何も言わずに終える。

利用者が入力した内容と、エージェントがリポジトリとアプリケーションから読んだ内容は、そのエージェントの提供者が処理する。訪問者と運用者のデータは関わらない: セットアップはそれらが生まれる前に行われ、1 つ目の決まりが、生成した秘密をそこに入れない。CLI 自体は、これまでどおりネットワークへの要求を行わない。

---

## 21. リポジトリと品質の関門

### 21.1 構成

```
SPEC.md  SPEC.ja.md  README.md  README.ja.md  CLAUDE.md  AGENTS.md  LICENSE
.agents/skills/ayumi-setup/   guided setup for AI coding agents (§20.3)
.claude/skills/ayumi-setup/   the same skill, by reference
.agents/skills/ayumi-migrate/ guided migration for AI coding agents (§20.3)
.claude/skills/ayumi-migrate/ the same skill, by reference
packages/
  core/        domain model, rules, experiments, sanitizer, surface, privacy, statistics, access control,
               passkey verification (CBOR, COSE keys, Web Authentication checks)
  api/         HTTP API, use cases, ports, storage drivers, entry points, Dockerfile
  admin/       admin console
  cli/         ayumi-cx
  clients/
    web/       src/ayumi.ts, releases/
    ios/       Ayumi.swift      + XCTest
    android/   Ayumi.kt         + JUnit
    flutter/   lib/ayumi.dart   + flutter_test
    conformance/                shared JSON vectors
infra/         aws/  gcp/  azure/
e2e/           Playwright end-to-end tests
scripts/       build assembly, conformance vector generation, source-rule check
site/          explanatory site: static HTML and CSS, English and Japanese
build/         generated deployment artifacts (ignored by Git)
environments/  generated by `ayumi-cx init`
```

依存の向き: `core` ← `api`、`admin`、`cli`。クライアントは何にも依存しない。`core` は HTTP も保存もどのクラウドも知らず、Web Crypto だけを使う。Node.js に固有の唯一の部分 — パスワードのハッシュ — は、別のエントリーポイント `@ayumi-cx/core/node` である。

### 21.2 自動の確認

| 確認 | 範囲 |
|---|---|
| 単体テスト(Vitest) | `core`: ルールの評価、スケジュール、頻度、配分と割り当ての固定、リデューサーと統合、決定、サニタイザー(攻撃の例文集と、何度かけても結果が変わらないことを含む)、テンプレート、サーフェスの描画、仮名化、トークンと証明、統計、アクセス制御の表。`api`: すべてのエンドポイント、すべての認証と認可の経路、失敗を差し込んだ状態での受け付けと統合の手順、共通の契約テスト一式に対するすべての保存ドライバー。`cli`: `init` の検証と生成するファイル、`migrate` の解析・選択・変換・試行・出力、そして対話によるセットアップ(§20.3)の 2 つのファイルが一致し、実在するフラグだけを挙げていること。`clients/web`: キュー、状態遷移、保存、ページ、トリガー、ゲート、2 つのシャドウルートへの描画、2 段目のフィルター、適合性ベクトル、大きさの上限、リリースのマニフェスト。`admin`: API クライアント、組み立て部品、主要な画面。 |
| ネイティブの単体テスト | `ios`(XCTest)、`android`(JUnit)、`flutter`(`flutter_test`)。それぞれ適合性ベクトルを含む。 |
| エンドツーエンド(Playwright) | 下のシナリオ。 |
| 静的な確認 | ESLint、TypeScript の strict の型チェック、Prettier、`terraform fmt -check`、`terraform validate`、§21.3 のソースの決まりの確認、適合性ベクトルの作り直しと比較。 |

**ネイティブのテストの仕組み。** iOS: `packages/clients/ios/Package.swift`(パッケージとターゲットは `Ayumi`、iOS 15、ソースは `Ayumi.swift` 1 つだけ、テストは `Tests/AyumiTests/`)。`xcodebuild test -scheme Ayumi -destination 'platform=iOS Simulator,name=<an installed iPhone simulator>'` で実行する。Android: `packages/clients/android/settings.gradle.kts` と `build.gradle.kts`(メインのソースが `Ayumi.kt` だけのライブラリモジュール 1 つ、テストは `src/test/`)。`gradle testDebugUnitTest` で実行する。テストだけに使ってよい依存は JUnit 4、Robolectric、`org.json` である。Flutter: `packages/clients/flutter/pubspec.yaml`(パッケージ `ayumi`)。`flutter test` で実行する。

`pnpm test` は TypeScript のテスト一式を実行する。`pnpm test:native` は 3 つのネイティブのテスト一式を実行し、`installationSnippet` の出力と、`migrate` のテスト用データから生成したロガーを、クライアントのファイルに対してコンパイルする。ツールチェーンがインストールされていないプラットフォームは、通知を表示して飛ばす。CI はすべてのツールチェーンで両方を実行する。

**エンドツーエンドの構成。** ローカルの構成: メモリの保存を使い `build/static` も配信する API のプロセス。環境変数から作る初期設定のオーナー。許可したオリジンに挙げた 2 つ目のループバックのオリジンにあり、配信されたバージョン付きのクライアントのファイルを本物の integrity の値で読み込むテスト用のページ。テスト用のページは厳しい Content-Security-Policy を強制する: `default-src 'none'`、§14.3 の項目、`require-trusted-types-for 'script'`、`trusted-types ayumi`。各シナリオは、自分のポートと自分のメモリの保存先で、シナリオが示す設定の API のプロセスを自分で起動する。

1. **基本の経路**(二要素認証 `optional`、承認 `off`): コンソールにサインインする → ポップアップのお知らせを作って公開する → テスト用のページを開いて条件を満たす → ポップアップがシャドウルートの中に現れる → それをクリックする → クリックが API に保存され、コンソールのお知らせのレポートと訪問者の履歴に表示される。
2. **安全な既定値**(二要素認証 `required`、承認 `required`): 表示されたシークレットから計算したコードで強制の登録を行う → オーナーがロール `publisher` の 2 人目の運用者を招待し、その人がリンクを使って登録する → 2 人目の運用者がお知らせを作って提出し、それを承認できない(`409 self_approval`) → オーナーが承認する → お知らせが配信される。
3. **悪意のある内容:** スクリプト、イベントハンドラーの属性、`javascript:` のリンク、ページを覆おうとするスタイルシートを含む内容のお知らせを保存する → コンソールが取り除いたものを挙げる → テスト用のページでは何も実行されず、メッセージは箱の中にとどまり、ページ自身のスタイルは変わらず、テスト用のページでもコンソールでもポリシー違反は報告されない。

変更が完了したといえるのは、ビルド、リント、型チェック、単体テスト、エンドツーエンドのテストがすべてローカルでエラーなく通ったときだけである — 変更がネイティブのクライアントや CLI の生成部分に触れる場合は、`pnpm test:native` も合わせて通ったときである。

### 21.3 ソースの決まり

- リポジトリのどこにも、既存の商用製品の名前や、それとの比較を書かない。唯一の例外は 2 つのコーディングエージェント Claude Code と Codex で、§20.3 の対話によるセットアップを説明する箇所では名前を書いてよい。`ayumi-cx migrate` の認識部分は呼び出しの形だけを記述し、ベンダーの識別子やホスト名を含まない。テスト用データ、テスト、例は、作った名前と `example.*` のホストを使う。
- ソースコードに、仮の値、スタブ、未完成の印を置かない。コメントは、自明でない不変条件に 1 行の説明が必要な場所だけに書く。
- 金額、料金プラン、商用サポートの情報は、`README.md` と `README.ja.md` にだけ書く。
- スクリプトが、追跡しているファイルについてこれらの決まりを確かめ、CI で実行する。

### 21.4 文書

| ファイル | 中身 |
|---|---|
| `README.md`(主)、`README.ja.md` | なぜ Ayumi か(名前の由来は英語のファイルに書く)。何を提供するか。ローカルでの手早い始め方と、§20.3 の対話によるセットアップ(エージェントの提供者に何が届くかを含む)。クラウドごとのデプロイとアップグレード(リモートの状態を含む)。クライアントの導入と、テストベクトル付きの本人証明。ローテーションと復旧の手順。各データベースの復元可能期間(§12.4)。**インフラの費用の見積もり:** クラウドごとに、示した通信量の前提について、プロバイダーの公開の単価から計算した表。価格を読んだ日付と価格のページへのリンク、使っていなくても課金される資源(`always_billed`)、`SEC-37` の費用の最大値がどれくらいになるかを添える。**脆弱性の報告:** 公開の Issue ではなく、リポジトリのホストの非公開の脆弱性報告で受け付ける。実装者は、金額・サービスレベル・会社名・連絡先を作り出してはならない(**MUST NOT**)。 |
| `SPEC.md`、`SPEC.ja.md` | この文書とその日本語訳。 |
| `AGENTS.md` | AI コーディングエージェント向け: リポジトリの地図、ビルドとテストのコマンド、依存の決まり、ソースの決まり、各クライアントの組み込み方、`migrate` の実行と `migration-plan.md` の進め方、§20.3 の対話によるセットアップの場所、そして守るべき制約 — 人の承認なしに、お知らせを公開すること、パッチを適用すること、デプロイすることは決してしない。 |
| `CLAUDE.md` | `AGENTS.md` を取り込む。 |
| `.agents/skills/ayumi-setup/SKILL.md`、`.claude/skills/ayumi-setup/SKILL.md` | §20.3 の対話によるセットアップと、それを参照するファイル。 |
| `LICENSE` | MIT ライセンス。 |
| `site/` | 説明用のサイト。`index.html`(英語)、`ja/index.html`(日本語)とスタイルシート 1 つで構成する。スクリプト、ビルドの工程、ほかのオリジンから読み込むもの(フォント、画像、スクリプト、計測)は持たない。記載する内容は `README.md`、`README.ja.md`、`docs/operations-manual.ja.md` とこの文書に書かれた事実に限り、まだ本番で運用した実績がないことを示す現在の版の記述も含める。この記述は現在の版の番号を示す。リリースではほかの版の番号と同時に変更し、リリースのあとに下のワークフローを実行し直して、公開中のサイトを追従させる。金額と料金の体系は載せず、費用は README を参照させる。画面の画像は `docs/images/manual/` のものを使い、`.github/workflows/pages.yml` が `images/` に写す。このワークフローは、ページが参照する画像が欠けていれば公開の前に失敗し、手動で実行したときだけ GitHub Pages に公開する。 |

---

## 22. バージョン管理

- この仕様、HTTP API(`/v1`)、インポートのバンドル(`version: 1`)、ブリッジの通信の決まりは、まとめて Ayumi 1.x としてバージョンを付ける。1.x の中では変更は追加だけで、§14 のクライアントは知らないフィールドを無視する。管理コンソールは同じバージョンの API と一緒にビルド・デプロイし、そのバージョンのスキーマに合わない応答を拒否する。
- クライアントのファイルは `clientVersion` にセマンティックバージョンを持つ。API はどの 1.x のクライアントも受け付ける。リリースした Web クライアントのファイルは、バージョン付きの名前で使えるまま残す。
- サニタイザーのポリシーは、独自の整数のバージョンを持つ(`SEC-16`)。

---

## 付録 A. Core の公開の範囲

以下はすべて `@ayumi-cx/core` からエクスポートし、副作用がない: 時刻、乱数、鍵の材料は引数である。ただし `sealHandle` は渡されなければナンスを自分で引き、`hashPassword` はソルトを自分で引く。ハッシュや署名を行う関数は、Web Crypto の上で非同期である。

| 分野 | エクスポート |
|---|---|
| **スキーマと型** | この文書の型ごとに zod のスキーマを 1 つ、キャメルケースで `<type>Schema` と名付け、推論した型をその型の名前でエクスポートする: §4、§9.1、§12 の通信の型と、§5–§8、§10、§16.10 のドメインの型。`PreparedEvent` と `CounterDelta` は Core だけが作るのでスキーマを持たない。`DocumentStore`、`StoredDocument`、`ObjectStore`、`ObjectMetadata`、`GateStep` は保存ドライバーとクライアントに属する。 |
| **取り決め** | `canonicalJson(value)`、`fnv1a32(text)`、`formatTimestamp(epochMs)`、`parseTimestamp(text)`、`dayKey(epochMs, timezone)`、`ulid(nowMs, randomBytes)`、`truncateUnits(text, max)`、`constantTimeEqual(a, b)` |
| **検証** | `validateEventName(name)`、`validateProperties(input, kind)`、`validateUserId(userId)`、`validateScreenName(name)`、`truncateTitle(title)` — 適合性ベクトルでテストする |
| **プライバシー** | `cleanUrl(input, { queryAllowlist })`、`cleanReferrer(input)`、`redactPath(path, patterns)`、`redactText(text)`、`isPiiKey(key, config)`、`userKey(keys, userId)`、`hashedValue(keys, key, value)` |
| **鍵・トークン・証明** | `deriveKeys(masterSecret, environment)`(§16.7 のマスターシークレットの行ごとに 1 つの鍵を、フィールド `user`、`property`、`assign`、`field`、`csrf`、`throttle`、`audit`、`auditTarget`、`handle`、`meta`、`sso`、`pushField`、`pushIndex`、`pushReceipt`、`export` に持つ)、`deriveTokenKey(tokenSecret, environment)`、`signDecisionToken(key, payload)`、`verifyDecisionToken(keys, token, { visitorId, now })`、`signPushOpenToken(key, payload)`、`verifyPushOpenToken(keys, token, { visitorId, now })`、`sealPushToken(key, token, visitorId)`、`openPushToken(key, sealed, visitorId)`、`pushReceiptHash(key, visitorId)`、`createIdentityProof(secret, input)`、`verifyIdentityProof(secrets, proof, input)`、`sealHandle(key, profileId, now, nonce?)`、`openHandle(key, handle, now)`、`auditHash(key, prevHash, entry)` |
| **ルール** | `evaluateRule(rule, profile, ctx)`、`globMatch(pattern, input)`、`matchTargeting(targeting, segmentRules, profile, request, ctx)`、`inSchedule(schedule, now)`、`evaluateTriggerConditions(conditions, properties)`、`referencedEventKeys(definition, segmentRules)` |
| **お知らせ** | `assignArm(key, campaignId, revision, profileId, variants)`、`checkFrequency(frequency, state, ctx)`、`experimentSignature(definition)`、`definitionHash(definition, segmentRules)`、`validateDefinition(definition, policy)`、`campaignTransition(campaign, action, ctx)` — §7.9 の表と決まりを 1 つの副作用のない関数にしたもの |
| **プッシュ** | `pushContentProblems(content, policy)`、`pushDefinitionHash(definition, segmentRules)`、`pushTransition(pushCampaign, action, ctx)` — §7.13 の表と決まりを 1 つの副作用のない関数にしたもの、`pushAudienceMatches(definition, segmentRules, profile, platform, ctx)`、`frequencyCapped(counts, frequency)`、`pushTokenValid(token)`、`pushOpenData(data, linkPolicy)` と `pushRefreshDue(stored, digest, visitorId, nowMs)` — `push.json` で確かめる、`localTimeToInstant(date, time, timezone)`、`pushSnippet(client)` |
| **プロフィール** | `prepareEvents(input)`、`applyEvents(profile, events, ctx)`、`mergeProfiles(identified, anonymous, ctx)` — §4.4、§5.3、§7.11 で、形は下のとおり。`ringKey(eventId)` — §5.1 |
| **書き出し** | `exportRows(key, partition, events)` — 1 つの区画の保存したイベントから作る §11.7 の行で、プレビューのイベントは除く。`splitExportRows(rows)` — 写しのドキュメントごとの行で、各ドキュメントは 300,000 バイト以内。`exportFileLine(row)` — 書き出しのファイルの 1 行。`exportSubjectKey(key, profileId)` — プロフィールの subject key |
| **決定** | `decide(input)` — 1 つのプロフィールと公開セットについての §9.2 の手順 4.1–4.5。優先度の順に、配信対象の各お知らせについて選んだアームを、それ以外の各お知らせについて飛ばした理由を返す。トークンへの署名、内容の描画、応答の大きさの上限の適用は API が行う |
| **内容** | `sanitizeContent(content, policy)`、`findTemplateProblems(content)`、`requiredVariables(html)`、`hasRelativeLinks(html)`、`compileContent(content, policy)`、`renderWebContent(compiled, profile)`、`renderAppContent(compiled, profile)`、`renderPreviewDocument(content, sampleProfile, policy)`、`renderSystemMessage(kind, code, platform)`、`validateBridgeMessage(json, linkCount)`、`BRIDGE_SCRIPT`、`BRIDGE_SCRIPT_HASH`、`SANITIZER_POLICY_VERSION`、`contentPolicyHash(policy)`。`compileContent` は、プロフィールに依存しない処理をすべて一度だけ行う。そのため API はその結果を公開セットと一緒に持っておき、決定ごとの描画を軽くできる |
| **画像** | `inspectImage(bytes)` — §8.8: 受け付けた画像の種類、幅、高さ、または拒否する理由になった 1 つの問題(`too_large`、`unsupported_type`、`malformed`、`dimensions`、`location`)。`imageFileName(id, type)`、`imagePath(id, type)`、`imageIdsIn(html, css)` |
| **導入** | `installationSnippet(client, options)` — §14.9 |
| **統計** | `wilsonInterval(successes, trials)`、`twoProportionTest(a, b)`、`buildCampaignReport(input)`、`csvCell(value)`、`toCsv(rows)` |
| **アクセス制御** | `ROLES`、`PERMISSIONS`、`permissionsOf(role)`、`canManageOperator(actor, target, change)`、`validatePassword(password, email)`、`generateTotpSecret(randomBytes)`、`totpCode(secret, step)`、`verifyTotp(secret, code, now, lastStep)` |

`@ayumi-cx/core/node` は `hashPassword(password)` と `verifyPassword(password, hash)` をエクスポートする(`SEC-01`)。

Core と API の境目の形:

```ts
interface LiveCampaign {                             // one entry of the live set (§9.2)
  campaignId: string; name: string
  status: 'published' | 'paused' | 'in_review'
  live: LiveInfo
  definition: Definition                             // the frozen live definition
  segments: Record<string, RuleGroup | null>         // the frozen segment rules; null = the segment did not exist
  requiredVariables: string[]                        // union over the enabled variants (§8.5)
}

type PreparedEvent = Omit<StoredEvent, 'profileId' | 'campaign' | 'preview' | 'push'> & {
  ringKey: string                                    // §5.1
  subject: { visitorId: string } | { userKey: string }
  link?: { userKey: string }                         // an accepted user_link
  decision?: {                                       // the verified token of a campaign event
    campaignId: string; arm: string; revision: number; issuedAt: number; preview: boolean
    label?: string; reason?: 'user' | 'navigation'; renderError?: string
  }
  pushOpen?: { campaignId: string }                 // push_open の検証済みトークン
}
type CounterDelta =                                  // a campaign delta goes to the per-day and to the per-revision document
  | { kind: 'daily'; day: string; fields: Record<string, number> }
  | { kind: 'campaign'; campaignId: string; revision: number; arm: string; day: string; fields: Partial<ArmCounters> }
  | { kind: 'push_open'; pushCampaignId: string; day: string; platform: 'ios' | 'android' }   // one applied open

// asynchronous: schemas, time correction, hygiene, pseudonymization, proofs and tokens (§4.4)
prepareEvents(input): Promise<{ prepared: PreparedEvent[]; rejected: EventIssue[]; warnings: EventIssue[] }>

// synchronous and pure; never changes which profile it works on
applyEvents(profile: Profile | null, events: PreparedEvent[], ctx: {
  profileId: string; now: number; timezone: string
  live: readonly LiveCampaign[]; registeredEventNames: ReadonlySet<string>
}): { profile: Profile; stored: StoredEvent[]; deltas: CounterDelta[]; warnings: EventIssue[] }

mergeProfiles(identified: Profile | null, anonymous: Profile,
              ctx: { profileId: string; visitorId: string; now: number; live: readonly LiveCampaign[] }): Profile

decide(input: {
  profile: Profile; live: readonly LiveCampaign[]
  platform: Platform; deviceType?: DeviceType; location: DecideRequest['location']; sessionId?: string
  now: number; timezone: string; assignKey: CryptoKey
}): Promise<{
  selected: { campaignId: string; revision: number; arm: string; variant: Variant | null }[]
  skipped: { campaignId: string; reason: NonNullable<ExplainResponse['reason']>; detail?: string }[]
}>
```

表のほかに、Core は API・コンソール・CLI が使う補助の名前もエクスポートする。それらも同じ決まりに従う(副作用がない、ハッシュや署名を行うものは非同期、ルートのエントリーには Node.js を含めない)。

- この文書の上限・パターン・列挙・固定値のための大文字の **定数**(たとえば `MAX_PUBLIC_EVENTS`、`PROPERTY_KEY_PATTERN`、`ERROR_CODES`、`EVENT_REJECTION_REASONS`、`MAX_RULE_GROUPS`)。
- 識別子、スカラーの値、保存する形、§12 のすべてのリクエスト・応答・クエリ・ページの形のための **スキーマ**。`<name>Schema` と名付け、推論した型を添える(たとえば `campaignIdSchema`、`hashedValueSchema`、`loginRequestSchema`、`campaignListQuerySchema`)。そして `LiveCampaign` と `BridgeMessage` のための `liveCampaignSchema` と `bridgeMessageSchema`。
- 表の関数の入力と結果の **型**(たとえば `DecideInput`、`TransitionContext`、`TargetingResult`)。
- それぞれ機械向けの `code` を持つ **エラーのクラス** `ConventionError`、`CredentialError`、`CryptoInputError`、`PrivacyError`、`SnippetError`、そして `SecretFormatError`。
- 上の分野の **補助関数**: バイトのエンコード(base32、base64、base64url、hex、UTF-8)、Web Crypto の基本処理(HKDF、HMAC、SHA-256、AES-GCM)、リカバリーコード、資格情報のトークン、二要素認証のシークレットの封印と `otpauth` の URI、監査ログのチェーンの検証、URL とパスの衛生処理、個人データの検出、ルールの数え上げ、お知らせの状態遷移と検証の補助、レポートの CSV の行、HTTP のエラーの状態コードとクエリの補助、CIDR 表記のアドレスの範囲(`SEC-26`)、プロトタイプのないマップ。

`@ayumi-cx/core/node` は、さらに `verifyDummyPassword`、`isPasswordHash`、`PasswordHashError`、scrypt のパラメーター(`SCRYPT_LOG2_N`、`SCRYPT_R`、`SCRYPT_P`、`SCRYPT_SALT_BYTES`、`SCRYPT_HASH_BYTES`、`SCRYPT_MAX_MEMORY_BYTES`)をエクスポートする。
