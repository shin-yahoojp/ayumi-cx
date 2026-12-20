# Ayumi

[日本語](README.ja.md)

Ayumi is an open-source platform for first-party behavioral measurement and on-site / in-app engagement (pop-ups, banners and in-app messages). It runs entirely inside your own cloud account — AWS, Google Cloud or Azure — and depends on no third-party SaaS: page views, taps and customer attributes are never sent outside your account. The software is free; what you pay is your cloud provider's bill.

> **Status: 0.1.6, a beta.** The behaviour is fixed by the specification and covered by the tests described in [Development](#development), but the project has not yet run in production. The AWS stack has been applied to one development account; the Google Cloud and Azure stacks pass their offline Terraform tests only. The iOS and Android clients are tested on simulators and with unit tests, not yet on physical devices. Expect changes before 1.0. If Ayumi is useful to you, a star on [GitHub](https://github.com/shin-yahoojp/ayumi-cx) helps other teams find it.

The normative specification is [SPEC.md](SPEC.md) ([日本語](SPEC.ja.md)). Where this README and the specification disagree, the specification wins.

## Contents

- [Why Ayumi](#why-ayumi)
- [What it offers](#what-it-offers)
- [Principles and security](#principles-and-security)
- [Architecture](#architecture)
- [Guided setup with a coding agent](#guided-setup-with-a-coding-agent)
- [Quick start on your own machine](#quick-start-on-your-own-machine)
- [Deploying to a cloud](#deploying-to-a-cloud)
- [Installing the clients](#installing-the-clients)
- [Identity proof](#identity-proof)
- [Push notifications](#push-notifications)
- [Subscriber email campaigns](#subscriber-email-campaigns)
- [Reaching people through your own channels](#reaching-people-through-your-own-channels)
- [Exporting data to your own analytics store](#exporting-data-to-your-own-analytics-store)
- [Migrating existing instrumentation](#migrating-existing-instrumentation)
- [Rotation and recovery](#rotation-and-recovery)
- [Estimated monthly cloud cost](#estimated-monthly-cloud-cost)
- [Development](#development)
- [Reporting a security issue](#reporting-a-security-issue)
- [License](#license)

## Why Ayumi

Almost every website and app measures behavior and talks to its visitors through messages. In practice that usually means embedding a third-party SaaS and sending it every page view and customer attribute. That arrangement has three structural problems:

- **Data sovereignty and security.** Behavioral data and personal information are continuously copied to an external system. A breach, an outage or a policy change on the other side becomes your incident.
- **Cost that scales with success.** Charges tied to monthly active users or event volume grow exactly when your product grows, for work that is mostly storage and simple arithmetic.
- **Native SDK maintenance.** Binary SDKs for iOS, Android and Flutter collide with other dependencies, drop old OS versions on their own schedule and are opaque when an event does not fire.

Ayumi answers with three ideas:

- **Bring your own cloud.** Everything runs serverless in your account.
- **One file instead of an SDK.** Each client platform is a single source file that your team owns and reads.
- **AI-native integration.** Setup, client embedding and migration are driven by an interactive CLI and by coding agents, with a person approving every change.

**Origin of the name.** _Ayumi_ (あゆみ, 歩み) means "steps" or "the path one has walked". In Japanese elementary schools it is also the traditional name of the report booklet in which a teacher records each child's growth over the year — not a surveillance file, but a careful record kept by someone responsible for the child. Ayumi takes that stance toward the people who use your service: follow each visitor's steps honestly, keep the record inside your own house, and use it only to offer a better experience. That is why the client API says `record`, not "track".

## What it offers

- **Behavioral measurement** — events, page and screen views, sessions, profiles with properties, identity resolution with a server-signed identity proof, retention limits, consent and opt-out.
- **Segments and campaigns** — a rule language without regular expressions (glob matching instead), targeting, schedules, triggers (immediately, after a dwell time, on scroll, on an event), frequency caps, variants with a holdout, goals and attribution.
- **Safe message content** — operator-written HTML and CSS pass a strict allow-list sanitizer and are rendered in an isolated surface (two shadow roots on the web, a locked-down web view in apps).
- **Uploaded images** — PNG, JPEG, GIF and WebP files for messages, kept in a private store in your own cloud and served from the environment's own address; files with GPS location fields are refused.
- **Push notifications to your apps (optional)** — push campaigns to your own iOS and Android apps through Firebase Cloud Messaging, approved like campaigns and sent once by a private worker that reaches Google with its cloud identity and no key file; nothing is sent while you have not configured it.
- **Email campaigns** — enroll a verified recipient with their consent, review the message in the console and deliver it through the service configured for your cloud.
- **Export to your own analytics store (optional)** — the events you receive, written hour by hour as compressed files into a private bucket or container of your own cloud account, with erasure records, for your own query tools to read; nothing is written until you enable it.
- **Works with your own delivery channels** — for SMS and other channels, your backend asks which of its users belong to which segments and sends through its own service; Ayumi sends nothing out for them.
- **Change control** — roles and permissions, publishing approval, an audit log with a hash chain.
- **Admin console** — a single-page application served from the same origin as the API.
- **Four single-file clients** — Web (TypeScript), iOS (Swift), Android (Kotlin) and Flutter (Dart), sharing behavior through conformance vectors.
- **CLI `ayumi-cx`** — `init` writes one environment's configuration and client files; `migrate` reads existing instrumentation and prepares its move to Ayumi.
- **Terraform** — one self-contained module per cloud, one isolated stack per environment.

Version 1 excludes SMS, web push, outbound webhooks, exports sent to other services (files written to your own store are the optional export above), operator-supplied scripts in messages and cross-site identifiers (SPEC §1.5).

## Principles and security

In plain words:

- **Operator-controlled connections.** Clients contact your Ayumi endpoint. Analytics stay in your account. Optional single sign-on contacts your identity provider. Optional email delivery passes the sender, recipient, subject and body to your configured service. With push notifications enabled, a private worker sends the device token, the notification text and link, and an open token to Firebase Cloud Messaging (on AWS and Azure after exchanging its cloud identity at Google's token service) — never profile data.
- **Less personal data in the first place.** Identifiers are pseudonymized, IP addresses and raw user-agent strings are never stored, URLs are cleaned of query parameters you have not allowed, and opt-out signals are honored. Profile properties that hold direct identifiers (e-mail, phone, name and the keys you add) are pseudonymized, and e-mail addresses and payment-card numbers found in text are redacted.
- **Safe by default.** The safest setting is the default: the second factor is required for operators, publishing needs a second person's approval, and identity proofs are required. Weakening any of these needs an explicit setting.
- **Operators.** Passwords are hashed with scrypt, the second factor is TOTP (time-based one-time codes) or passkeys (WebAuthn, verified without any third-party library) with single-use recovery codes, sessions are server-side, and every change is written to an audit log.
- **Admin networks.** The admin API, sign-in included, can be limited to the networks you list (`--admin-allowed-addresses`, address ranges such as `203.0.113.0/24`); other addresses get `403 address_not_allowed` and the console says so. A `production` environment cannot be created or started without a list; to allow every address you write `0.0.0.0/0,::/0` yourself. Measurement and delivery are never limited by it.
- **Message content.** What operators write is sanitized and rendered in isolation; it cannot run script or restyle the host page.
- **Public API.** Every input is validated against strict schemas with explicit size limits; secrets and tokens are compared in constant time; errors fail closed.
- **Infrastructure.** Least-privilege identities, private storage, TLS 1.2 or newer where the stack controls it, secrets generated inside Terraform and kept out of the plan and state where the provider allows it, point-in-time recovery and deletion protection on the database, and spend ceilings (`SEC-37`) that an attacker cannot raise.

The full list of security and privacy requirements is in SPEC §16 and §17.

## Architecture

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

| Component      | Location                                     | Role                                                                                                              |
| -------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Core           | `packages/core`                              | Domain model, validation, rule engine, experiments, sanitizer, surfaces, pseudonymization, tokens, statistics.    |
| API            | `packages/api`                               | HTTP API (Hono) with storage drivers for memory, SQLite, DynamoDB, Firestore and Cosmos DB, and the push worker and the export worker (further entry points without a public address). |
| Admin console  | `packages/admin`                             | Single-page application (React).                                                                                  |
| CLI            | `packages/cli`                               | `ayumi-cx init` and `ayumi-cx migrate`.                                                                           |
| Clients        | `packages/clients/{web,ios,android,flutter}` | Single-file clients and their shared conformance vectors.                                                         |
| Infrastructure | `infra/{aws,gcp,azure}`                      | Terraform modules.                                                                                                |

| Cloud        | Edge                                     | API                                     | Database                                  | Secrets                    |
| ------------ | ---------------------------------------- | --------------------------------------- | ----------------------------------------- | -------------------------- |
| AWS          | CloudFront (always)                      | API Gateway HTTP API → Lambda (arm64)   | DynamoDB on demand                        | SSM Parameter Store        |
| Google Cloud | Application Load Balancer + Cloud CDN (optional) | Cloud Run (scale to zero)        | Firestore (Native mode)                   | Secret Manager             |
| Azure        | Front Door Standard (optional)           | Container Apps (scale to zero)          | Cosmos DB serverless                      | Key Vault                  |
| Local        | none                                     | one Node.js process                     | SQLite or memory                          | environment file           |

## Guided setup with a coding agent

The repository ships setup instructions for AI coding agents such as Claude Code and Codex, the skill `ayumi-setup` (SPEC §20.3). The agent reads your application's source to propose the configuration and asks only for what it cannot work out. You can change an earlier answer or ask what a choice means at any point. The configuration files are still generated by `ayumi-cx init`, the command of the next section.

1. Start the agent in the root of this repository.
2. Start the skill: type `/ayumi-setup` in Claude Code or `$ayumi-setup` in Codex. In another agent, ask it to "set up Ayumi following `AGENTS.md`".
3. Answer its questions. The agent shows the list of files to be written (the result of `--dry-run`) and runs the command only after your approval.

The agent follows these rules:

- **Secrets stay out of the conversation.** It does not read `.env.*`, `initial-password.txt` or the Terraform state, and it does not ask for passwords or credentials. The administrator's password is generated by `init` or typed into your own terminal.
- **Changes outside `environments/` need approval.** A change to your application's source is shown before it is made. Commands that change cloud resources, such as `terraform apply`, are approved one by one.
- **Secure defaults stay.** The defaults of the second factor, the publication approval and identity verification change only on your instruction.

To move from another measurement tool, start the skill `ayumi-migrate` the same way (`/ayumi-migrate` in Claude Code, `$ayumi-migrate` in Codex); see [Migrating existing instrumentation](#migrating-existing-instrumentation).

> **What reaches the agent's provider.** What you type, and what the agent reads of this repository and of your application's source, is processed by the provider of that agent. Visitor and operator data is not included: none exists at setup time. To avoid this, run the CLI yourself as described in the next section; the CLI makes no network requests.

## Quick start on your own machine

Requirements: Node.js 24 and pnpm 12 (`corepack enable` provides the version pinned in `package.json`). Run everything from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js init --cloud local --env dev
```

`init` asks for the remaining choices (clients, allowed web origins, time zone, the first administrator's e-mail and password). For a scripted run:

```sh
node packages/cli/dist/index.js init --non-interactive --cloud local --env dev \
  --clients web --allowed-origins http://localhost:3000 \
  --admin-email owner@example.com --timezone Asia/Tokyo
```

Without `--admin-password-stdin`, a non-interactive run generates the password and writes it to `environments/dev/initial-password.txt` (readable only by you); delete the file after signing in. Then start the server and open the console:

```sh
node --env-file=environments/dev/.env.dev packages/api/dist/server/index.mjs
```

Open <http://localhost:8787/admin/>, sign in, and enroll the second factor when the console offers it (on `local` the second factor and publishing approval default to `optional` and `off`).

`init` writes everything under `environments/<env>/`. Only `ayumi.json` and `*.tfvars` contain no secret and may be committed; everything else there is ignored by Git.

## Deploying to a cloud

> **Status.** The three Terraform stacks pass `terraform fmt`, `terraform validate` and their `terraform test` suites, which run offline against stand-in providers and create nothing. **The project has applied only the AWS stack, to one development account; the Google Cloud and Azure stacks have never been applied to a real account.** Try a non-production environment first, read the plan before every `apply`, and set a billing budget alert on the account.

Before a production environment goes live on Azure, check the two points that could not be verified without a real account (from [infra/azure/README.md](infra/azure/README.md)):

1. **Client address header.** Send a request through the edge with a forged `X-Azure-ClientIP` header and confirm in the API (for example through the per-address rate limit) that the address it sees is the connection's address, not the forged one. If Front Door does not let the rule set overwrite `X-Azure-ClientIP`, change the rule so that it sets a header of Ayumi's own (for example `X-Ayumi-Client-Address`) to `{socket_ip}` and set `address_header` in `locals.tf` to that header.
2. **Container-scoped data role.** Confirm that the API starts and reads and writes data with the custom Cosmos DB data role assigned at the scope of the one container. If the client fails at start-up because it cannot read the account, assign a second role with `readMetadata` alone at the scope of the account; do not widen the item actions.

### Common steps

You need Terraform 1.11 or newer and credentials for the target account in your shell (Ayumi never signs in for you). On Google Cloud and Azure you also need Docker to build the API image.

1. Build: `pnpm install --frozen-lockfile && pnpm build`.
2. Configure the environment: `node packages/cli/dist/index.js init --cloud <aws|gcp|azure> --env <env>`. It writes `environments/<env>/<cloud>.tfvars` (no secrets) and `environments/<env>/.env.<env>` (only the password hash for Terraform) and prints the exact next commands for the chosen cloud.
3. Load the environment and initialize Terraform with this environment's own state and working directory:

   ```sh
   set -a; . environments/<env>/.env.<env>; set +a
   export TF_DATA_DIR="$PWD/environments/<env>/.terraform"
   terraform -chdir=infra/<cloud> init -backend-config="path=$PWD/environments/<env>/terraform.tfstate"
   ```

4. Google Cloud and Azure only: create the image registry first, then build and push the API image (below).
5. Apply: `terraform -chdir=infra/<cloud> apply -var-file="$PWD/environments/<env>/<cloud>.tfvars"` (Google Cloud and Azure add `-var api_image_tag=<tag>`). With a custom domain, create the records of the `dns_records` output.
6. Write the final client snippets: `node packages/cli/dist/index.js init --env <env> --public-url <the public_url output>`.
7. Sign in at the `admin_url` output and enroll the second factor.
8. Optional: push notifications, as described in [Push notifications](#push-notifications), and the export of your data to your own analytics store, as described in [Exporting data to your own analytics store](#exporting-data-to-your-own-analytics-store).

**Upgrade:** repeat steps 1, 3, 4 and 5 with a new image tag.

**State.** Each environment has its own local state file. The state holds the edge secret, so treat it as a secret. For a `production` environment keep it in an encrypted remote backend (an S3 bucket, a Cloud Storage bucket or an Azure storage account with encryption, versioning, no public access and a short access list) by passing the backend settings to `terraform init -backend-config`, as each module's README describes.

**Admin networks.** A `production` environment needs `--admin-allowed-addresses` (Terraform: `admin_allowed_addresses`): the networks your operators use, in CIDR notation, or `0.0.0.0/0,::/0` for every address. The check uses the client address the API derives from the edge or the trusted proxy (SEC-36), so on Azure it depends on the first check above. In other environments the list is optional, and the `warnings` output says when the admin API is open to every address.

**Environments.** Any number of environments (`dev`, `stg`, `prod`, …) can live in one account; every resource name starts with `<project>-<env>` and globally unique names carry a hashed suffix. Environments never share data.

### AWS

```sh
node packages/cli/dist/index.js init --cloud aws --env prod --domain ayumi.example.com \
  --certificate-arn <ACM certificate in us-east-1> --admin-allowed-addresses 203.0.113.0/24
terraform -chdir=infra/aws apply -var-file="$PWD/environments/prod/aws.tfvars"
```

The edge (CloudFront) is always present. A `production` environment requires a custom domain and an ACM certificate. Only the certificate lives in `us-east-1` (N. Virginia), because CloudFront accepts certificates from that region alone; the API, the database and the static bucket are created in the region set by `region` (default `ap-northeast-1`, Tokyo). Details, variables and outputs: [infra/aws/README.md](infra/aws/README.md).

### Google Cloud

```sh
node packages/cli/dist/index.js init --cloud gcp --env prod --gcp-project <project id> \
  --edge on --domain ayumi.example.com --admin-allowed-addresses 203.0.113.0/24
gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com --project <project id>
terraform -chdir=infra/gcp apply -var-file="$PWD/environments/prod/gcp.tfvars" \
  -target='google_artifact_registry_repository.images[0]'
gcloud auth configure-docker <region>-docker.pkg.dev
docker build --platform linux/amd64 -f packages/api/Dockerfile -t "<image_repository output>:<tag>" .
docker push "<image_repository output>:<tag>"
terraform -chdir=infra/gcp apply -var-file="$PWD/environments/prod/gcp.tfvars" -var api_image_tag=<tag>
```

The edge is optional (`--edge on|off`; on by default for `production`) and requires a custom domain. Without it the Cloud Run service is public on its `run.app` address. Details: [infra/gcp/README.md](infra/gcp/README.md).

### Azure

```sh
node packages/cli/dist/index.js init --cloud azure --env prod --azure-subscription <subscription id> --edge on \
  --admin-allowed-addresses 203.0.113.0/24
terraform -chdir=infra/azure apply -var-file="$PWD/environments/prod/azure.tfvars" \
  -target=azurerm_container_registry.api
docker build --platform linux/amd64 -f packages/api/Dockerfile -t "<image_repository output>:<tag>" .
docker push "<image_repository output>:<tag>"   # after signing in to the registry with the Azure CLI
terraform -chdir=infra/azure apply -var-file="$PWD/environments/prod/azure.tfvars" -var api_image_tag=<tag>
```

The edge (Front Door Standard) is optional; a custom domain requires it. The first full apply waits about three minutes for role assignments to propagate. Details: [infra/azure/README.md](infra/azure/README.md).

### Recovery window of each database

Erased data remains restorable from the database's point-in-time recovery until its window has passed (SPEC §12.4):

| Cloud        | Database             | Recovery window                                                                 |
| ------------ | -------------------- | ------------------------------------------------------------------------------- |
| AWS          | DynamoDB PITR        | 35 days (the AWS default; the module does not set a shorter period)             |
| Google Cloud | Firestore PITR       | 7 days                                                                          |
| Azure        | Cosmos DB continuous | 7 days (`Continuous7Days`)                                                      |
| Local        | SQLite               | none; back up the file yourself                                                 |

### Uploaded images

Images that operators upload for their messages (SPEC §8.8) are kept in a private store of the environment and served at `<public URL>/images/<id>.<ext>`:

| Cloud        | Store                                                                            | Defined in               |
| ------------ | -------------------------------------------------------------------------------- | ------------------------ |
| AWS          | S3 bucket `<project>-<env>-uploads-<suffix>`, read only by CloudFront            | `infra/aws/uploads.tf`   |
| Google Cloud | Cloud Storage bucket `<project>-<env>-uploads-<suffix>`, read by the API         | `infra/gcp/uploads.tf`   |
| Azure        | storage account in the data resource group, container `uploads`, read by the API | `infra/azure/uploads.tf` |
| Local        | the directory `environments/<env>/objects`                                       | `ayumi-cx init`          |

The `uploaded_image_store` output names the store.

- **Total.** `uploadedImageTotalMb` in `ayumi.json` (Terraform: `uploaded_image_total_mb`, `AYUMI_IMAGE_TOTAL_MB`) caps the stored bytes: 100 MiB by default, 0 to 1000; 0 turns upload off. At most 500 images of at most 2 MiB each.
- **Anyone who knows the address of an image can fetch it** from the moment it is stored, whether or not a message uses it. Files with GPS location fields are refused; other information in the file, such as the camera model and the time, stays in it.
- **Deleting.** The API refuses to delete an image that a campaign still names, unless an operator who also holds `campaign:archive` deletes it anyway. After deletion the edge can serve its copy for up to one day, and browsers that showed it can keep it for up to a year. To remove the edge copy at once, use your own administrator credentials (the API's identity cannot do this):
  - AWS: `aws cloudfront create-invalidation --distribution-id <distribution_id output> --paths "/images/<id>.<ext>"`
  - Google Cloud with the edge: `gcloud compute url-maps invalidate-cdn-cache <project>-<env>-edge --path "/images/<id>.<ext>" --global`
  - Azure with the edge: `az afd endpoint purge --resource-group <project>-<env>-rg --profile-name <project>-<env>-fd --endpoint-name <project>-<env>-edge-<suffix> --content-paths "/images/<id>.<ext>"`
- **Destroying an environment.** With `deletion_protection = true` (the default) stored images survive `terraform destroy`: on AWS and Google Cloud the destroy stops at a bucket that still holds images; on Azure the lock of the data resource group refuses to delete the storage account even when it is empty. With `false` the store is deleted together with its images.
- **Changing the public URL**, for example adding a custom domain later: saved messages keep the old absolute addresses, and those images are removed before delivery unless the old origin is listed in `asset_origins` (`AYUMI_ASSET_ORIGINS`). Insert the images again from the editor to use the new address.
- **Without an edge** (Google Cloud and Azure), every display of an image is a request to the API container.

### Company sign-in (single sign-on)

Operators can also sign in to the console with their company account through one OpenID Connect identity provider (SPEC `SEC-27`, `SEC-28`). It is optional; without it nothing changes.

1. Register Ayumi with the identity provider as a confidential web application:
   - redirect URI: `<public URL>/admin/` exactly, for example `https://ayumi.example.com/admin/`;
   - grant type: authorization code, with PKCE (`S256`);
   - scopes: `openid email`;
   - the ID token must carry `email` and `email_verified: true`, signed with RS256 or ES256;
   - client authentication: `client_secret_basic` or `client_secret_post`.
2. Run `init` with the issuer and the client id, and hand over the client secret through standard input (it is never a flag value):
   ```bash
   printf '%s' "$CLIENT_SECRET" | npx ayumi-cx init --env prod --non-interactive \
     --oidc-issuer https://id.example.com/tenant --oidc-client-id ayumi-console \
     --oidc-allowed-domains example.com --oidc-client-secret-stdin
   ```
   The issuer is used exactly as written and must be the `issuer` its discovery document names. `--oidc-allowed-domains` is optional and limits the e-mail domains. The client secret goes to the secret store (cloud) or `.env.<env>` (local), never to `.tfvars`.
3. Apply. The console now shows *Sign in with your company account*.

Single sign-on never creates operators: invite each person first, with the e-mail address the provider reports. Ayumi's own second factor still applies when the environment requires it. Once company sign-in works, `--password-sign-in off` turns password sign-in off for everyone except the recovery owner (`--reset-admin` keeps working when the provider is down). The API then makes outbound requests to the provider's discovery, key and token addresses only.

## Installing the clients

`init` writes, under `environments/<env>/clients/`, the single-file client and the installation snippet for each platform you selected; the console's Settings page shows the same snippets.

| Platform           | Files                                       | Setup                                                                                                                                                           |
| ------------------ | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web                | `snippet.html` (`ayumi.mjs`, `ayumi.d.mts`) | Paste `snippet.html` into the page. It loads the versioned client file with its integrity value; keep both together. Allow the endpoint in your Content-Security-Policy (SPEC §14.3). Bundled applications can import `ayumi.mjs`. |
| iOS 15+            | `Ayumi.swift`, `AyumiSetup.swift`           | Add both to the app target and call `AyumiSetup.start()` at launch.                                                                                             |
| Android (minSdk 23) | `Ayumi.kt`, `AyumiSetup.kt`                | Add both to the app module and call `AyumiSetup.start(this)` in `Application.onCreate`.                                                                         |
| Flutter 3.22+      | `ayumi.dart`, `ayumi_setup.dart`            | Add both, add `AyumiNavigatorObserver` to the navigator observers, and do not await `start` before `runApp`. Follow the backup exclusion printed at the top of `ayumi_setup.dart`. The client runs on iOS and Android, counts as that platform and uses its client key. |

The client API uses Ayumi's own names: `record` for events, `page` / `screen` for views, `setUser` to identify a signed-in user (with an identity proof), and `setProfile` for profile properties. The public API of every client is in SPEC §14.9.

## Identity proof

Unless the environment's identity verification is `unverified`, `setUser` needs a proof issued by your application's backend for the signed-in user (SPEC §5.4):

```
expiry = epoch seconds, at most 24 hours ahead
proof  = "v1." + expiry + "." + base64url(HMAC-SHA-256(identitySecret,
           "ayumi:identity:v1\n" + environment + "\n" + userId + "\n" + expiry + "\n" + binding))
```

- The HMAC key is the **decoded bytes** of the identity secret (standard base64 with padding), never its text. The message is UTF-8. `environment` is the environment name (`AYUMI_ENV`); `binding` is empty or the `visitorId` the proof is restricted to.
- The backend reads the identity secret from the location in the `identity_secret_ref` output (on `local`, from `.env.<env>`), and signs with its first value when it holds two.

**Test vector:** secret `AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=`, environment `prod`, user id `user-123`, expiry `1800000000`.

- empty binding → `v1.1800000000.LinTWKhg-W81Mw4ka5FYGUzTS0mnd9IXqdVND0BO8Ro`
- binding `3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60` → `v1.1800000000.wo8eN52QWHUKOGtHk3wEC7HCPrtK3epXVa2LfzCfQho`

A Node.js implementation that reproduces both values (checked on 2026-12-05):

```js
import { createHmac } from 'node:crypto'

export function identityProof(secretBase64, environment, userId, expiry, binding = '') {
  const message = `ayumi:identity:v1\n${environment}\n${userId.trim()}\n${expiry}\n${binding}`
  const mac = createHmac('sha256', Buffer.from(secretBase64, 'base64')).update(message, 'utf8').digest('base64url')
  return `v1.${expiry}.${mac}`
}
```

## Push notifications

Ayumi can send push notifications to your own iOS and Android apps through **Firebase Cloud Messaging (FCM)** (SPEC §7.12–§7.15). It is optional and off until you configure it. FCM delivers to iOS devices through APNs with the Apple key your app team registered in Firebase; Ayumi never handles that key, connects to no other push service and offers no web push.

How it fits together:

- **Registration.** Your app gets its token from its own Firebase SDK and hands it to Ayumi with `setPushToken`; the client sends it to `POST /v1/push/devices` with its client key. Ayumi stores the token encrypted, one per app installation, and forgets it 60 days after the app last registered it (the client registers again at least every 30 days).
- **Push campaigns.** Operators write a title, a text and an optional link, choose platforms and segments, and send at once or at a time. A push campaign needs the same two-person approval as a campaign, and only the approved snapshot is sent. A device receives at most one message per push campaign and, by default, at most one push campaign every 24 hours (raise it per push campaign up to 20 in 168 hours). The text is plain, has no template variables, and is refused when it contains an e-mail address or a card number, because it travels through Google's and Apple's servers.
- **Sending.** A private **push worker**, started every minute (every 5 minutes on Azure) by the cloud's own scheduler, sends in slices of 500 devices and never sends a slice twice, whatever is interrupted. It has no public address. It is the only component that talks to Google, and only to `fcm.googleapis.com`, plus `sts.googleapis.com` and `iamcredentials.googleapis.com` on AWS and Azure.
- **No key file, ever.** The worker authenticates with its own cloud identity: its service account on Google Cloud, or Workload Identity Federation from its AWS role or Azure managed identity followed by impersonation of a service account that has no key. Ayumi refuses to start with push configured while `GOOGLE_APPLICATION_CREDENTIALS` is set. In the Firebase project, the identity that sends (the worker's service account on Google Cloud, the keyless service account on AWS and Azure) gets one custom role with the single permission `cloudmessaging.messages.create`: it can send messages and do nothing else.
- **Opens.** Each message carries a signed open token; `pushOpened` records it as a `push_open` event, counted once per profile, so the report shows opens and a segment can name people who opened a notification.

### In the app

Call `start` first, as usual. Then pass every token the Firebase SDK reports and every opened notification:

```swift
// iOS: in messaging(_:didReceiveRegistrationToken:)
Ayumi.shared.setPushToken(fcmToken)
// in userNotificationCenter(_:didReceive:withCompletionHandler:)
if let url = Ayumi.shared.pushOpened(response.notification.request.content.userInfo) { open(url) }
```

```kotlin
// Android: in onNewToken of your messaging service
Ayumi.setPushToken(token)
// in the launch activity's onCreate and onNewIntent
Ayumi.pushOpened(intent.extras)?.let { openLink(it) }
```

```dart
// Flutter: the token stream, getInitialMessage and the opened-app stream of your messaging plugin
Ayumi.instance.setPushToken(token);
final link = Ayumi.instance.pushOpened(message.data);
```

The client returns the link only when it passes your link rules and never opens it itself. When the person turns notifications off in your app, also delete the token with your Firebase SDK. `optOut()` makes the client ask Ayumi once to delete the registration. The console's Settings page shows the same snippets.

### Setting it up

The Firebase project usually belongs to the app team. Someone with `roles/iam.roleAdmin` and `resourcemanager.projectIamAdmin` on it runs the Google Cloud commands below; the Terraform modules never need rights there and never change anything in it.

**1. In the Firebase project (every cloud):**

```sh
FIREBASE_PROJECT=<firebase project id>
PROJECT_NUMBER=$(gcloud projects describe "$FIREBASE_PROJECT" --format='value(projectNumber)')
gcloud services enable fcm.googleapis.com --project "$FIREBASE_PROJECT"
gcloud iam roles create ayumiPushSender --project "$FIREBASE_PROJECT" \
  --title "Ayumi push sender" --permissions cloudmessaging.messages.create --stage GA
# recommended: forbid service-account keys in this project (or the whole organization)
gcloud resource-manager org-policies enable-enforce iam.disableServiceAccountKeyCreation --project "$FIREBASE_PROJECT"
```

**2a. Google Cloud (one phase).** Run `init` with the project id and apply; then grant the role to the worker's service account, which the `push_worker_identity` output names:

```sh
node packages/cli/dist/index.js init --env prod --push-fcm-project "$FIREBASE_PROJECT"
terraform -chdir=infra/gcp apply -var-file="$PWD/environments/prod/gcp.tfvars" -var api_image_tag=<tag>
gcloud projects add-iam-policy-binding "$FIREBASE_PROJECT" \
  --role "projects/$FIREBASE_PROJECT/roles/ayumiPushSender" --condition None \
  --member "serviceAccount:<the push_worker_identity output>"
```

**2b. AWS (two phases).** Phase 1: `init` with the project id only and apply. This creates only the worker's role; push stays off and the `warnings` output says so. Then let Google trust exactly that role:

```sh
AWS_ACCOUNT=<12-digit account id>
ROLE=<project>-<env>-push                       # the push_worker_identity output names it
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

Phase 2: `init --env <env> --push-fcm-project "$FIREBASE_PROJECT" --push-wif-audience "<the printed audience>" --push-wif-service-account "$SERVICE_ACCOUNT"` and apply again. The attribute condition admits only the worker role of this environment, so no other role of the account can federate, even with the audience string in hand, and only that federated role may use the service account. `init` prints these commands with every value it already knows while the audience is missing.

**2c. Azure (two phases).** Phase 1: `init` with the project id (and the token audience, default `api://<project>-<env>-push`) and apply. This creates only the worker's managed identity. Then create the Entra application without any secret or certificate, and let Google trust exactly that identity:

```sh
TENANT_ID=$(az account show --query tenantId -o tsv)
PRINCIPAL_ID=<the principal id in the push_worker_identity output>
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

Phase 2: `init` with `--push-wif-audience`, `--push-azure-token-audience api://<project>-<env>-push` and `--push-wif-service-account "$SERVICE_ACCOUNT"`, then apply again.

**Why a service account on AWS and Azure.** FCM does not accept the federated access token from Google's token exchange; it answers it with `401 UNAUTHENTICATED`, and FCM is not among the services that Google lists for direct access with a federated identity. The worker therefore exchanges the federated token once more, at `iamcredentials.googleapis.com`, for a short-lived token of the service account above. That service account has no key and no other role; only the federated principal of this environment's worker may use it (`roles/iam.workloadIdentityUser`). While `push_wif_service_account` is empty, the Terraform `warnings` output says that sends will be refused.

**Local.** On your own machine `init` sets `AYUMI_PUSH_CREDENTIALS=gcp` in `.env.local`; the worker uses your own application default credentials, accepted only of the types `authorized_user` and `external_account` (a service-account key is refused).

**Limits** (edit them in `ayumi.json`): at most 200,000 registered devices (`maxDevices`, up to 1,000,000), at most 50,000 devices examined per day across all sends (`dailyLimit`, the spend ceiling of push; `0` pauses sending), the worker's interval (`tickMinutes`, 1 on AWS and Google Cloud, 5 on Azure) and 20 requests in flight (`concurrency`). With the defaults a 100,000-device audience takes about 10 minutes on AWS and Google Cloud and about 45 minutes on Azure; when an audience exceeds what is left of the day's limit, the send continues after local midnight.

### Checking that it works

1. The console's Settings page says that push notifications are available, names the Firebase project and shows when the sending worker last ran. If that time is more than two hours old, check the cloud's scheduled run.
2. Open a draft push campaign and use **Test send**: enter the visitor id of one of your own devices (the device must have registered). It skips approval, reaches only that device, and is limited to 10 per operator per hour; the result appears in the editor marked as a test and never in the reports.
3. For a full check, approve a push campaign to a segment that holds only your team's devices, for example by a profile property you set only on them.

### When a send fails

| Reason in the console | What to check |
| --- | --- |
| Google refused to send | The worker's log has `push_send_not_authorized` (or `push_test_not_sent` for a test) with a `detail` such as `fcm 401 UNAUTHENTICATED`. `google …` means that no access token was issued: on AWS and Azure, the provider's attribute condition names this environment's role or identity (`google 4xx` with a short code from the token exchange) and the federated principal holds `roles/iam.workloadIdentityUser` on the service account (`google 403 PERMISSION_DENIED`). `fcm 401` means that FCM did not accept the token: on AWS and Azure, set `push_wif_service_account`. `fcm 403` means that the identity that sends lacks the `ayumiPushSender` role on the Firebase project. |
| Google did not accept the notification | The text and the link; that `AYUMI_PUSH_FCM_PROJECT_ID` is the Firebase project of the apps. |
| iOS devices could not be reached | The Apple key registered in Firebase. |
| Not sent within 24 hours of the scheduled time | The worker did not run: the scheduled run in the cloud, the heartbeat on the Settings page, and whether push was switched off meanwhile. |

## Subscriber email campaigns

Email is disabled by default. Supply an `email_delivery` object in a separate Terraform variable file alongside the environment's generated variables. Each module takes `from`, `monthly_limit` (recipient attempts per UTC month, zero pauses sending), and an optional `interval_minutes` (1, 5, 10, 15 or 30, default 5). The job reads the queue on this interval even when it is empty.

| Cloud | Additional fields | Preparation |
| --- | --- | --- |
| AWS | `identity` (verified domain or mailbox) | Verify the sender in the same SES region and obtain production access. Build the Lambda bundle with `pnpm build`. The scheduler invokes a separate Lambda whose role can send only from the configured address. |
| Google Cloud | `smtp_host`, `smtp_port` (465 or 587), optional `smtp_auth = { username_secret = "relay-user", password_secret = "relay-password" }` | Supply a TLS relay authorized for this sender. These two values name existing Secret Manager secrets in this project. Cloud Scheduler starts a Cloud Run job using the API image. |
| Azure | `resource_id` (Communication Services resource), `sender_role_id` (full role definition ID) | Link a verified email domain to the resource and supply a role authorized for sending email. A scheduled Container Apps job uses the API image and its own managed identity. |

For AWS, for example, `email_delivery = { from = "news@example.org", identity = "example.org", monthly_limit = 1000 }`. Before enabling a job, confirm your sender, provider sending quota and monthly limit.

1. After verifying the address and obtaining consent, your backend calls `POST /v1/server/email/contacts` using a server key scoped to `email:write`. Send `{"userId":"user-123","address":"reader@example.org","status":"subscribed","observedAt":"2026-12-01T00:00:00.000Z"}` with the actual observation time. The identified profile must exist. A mailbox binds to one user. Report opt-outs as `unsubscribed` and confirmed permanent failures or complaints as `rejected`.
2. Open **Email campaigns**, choose the segment or everyone who opted in, and save the subject and plain text body. Review the saved message and sender, then approve delivery. A second publisher must approve when two-person approval is required.
3. Each recipient gets a private link to stop delivery. The console counts provider acceptances, rejections, skipped recipients and uncertain outcomes. An uncertain send consumes one slot and is never automatically repeated. Your backend must forward asynchronous provider feedback to the contact endpoint.

## Reaching people through your own channels

Your backend can query segment membership and use the answer with its own delivery service (SPEC §12.5).

1. In the admin console, create a segment (for example "has not been here for three days") and an API key with the scopes `segment:match` and `events:write`.
2. On a schedule of your choice, send your users to Ayumi, up to 100 per request:

   ```sh
   curl -X POST "https://ayumi.example.com/v1/server/segments/match" \
     -H "Authorization: Bearer $AYUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{"segments":["seg_01jf8zs9k4t6v8x0a2c4e6g8hj"],"subjects":[{"userId":"user-123"},{"userId":"user-456"}]}'
   ```

   ```json
   { "results": [{ "known": true, "matched": ["seg_01jf8zs9k4t6v8x0a2c4e6g8hj"] }, { "known": true, "matched": [] }] }
   ```

   The answers come in the order of `subjects`. `known: false` means Ayumi has no profile for that person.
3. Notify the people who matched through your own delivery service.
4. Report what you sent as a custom event through `POST /v1/server/events` (for example `notification_sent`). A segment can then leave out people who were notified recently, and a campaign goal can count what followed.

One key may ask about 2,000 people at once and 200 more every second; beyond that the answer is `429` with `Retry-After`. In such a request "has not been here for n days" is measured from the person's last activity.

## Exporting data to your own analytics store

Ayumi can write the events it receives, hour by hour, as files into a private store in your own cloud account, so that your own query tools can read them. It is optional and off until you enable it. Nothing leaves your account: the files go to a bucket (AWS, Google Cloud) or a container (Azure) that the Terraform module creates, and only the people and roles you grant can read them (SPEC §11.7).

How it fits together:

- **Copy at ingest.** While export is on, the API keeps a pseudonymized copy of every stored event in the database for 72 hours after the end of its hour. Events received before you enabled export are never exported, because the database cannot be read across visitors.
- **Hourly worker.** At minute 15 of every hour (UTC) the cloud's own scheduler starts a private **export worker**. It writes the hours that ended at least 10 minutes earlier as gzip-compressed files, so an event appears in the store within about 1 hour and 25 minutes of its arrival. The worker has no public address and reads no secret. On AWS it can only write files under `v1/` of the export store; on Azure it can write anywhere in the container `export`; on Google Cloud its predefined role on that one bucket also reads, lists and deletes (SPEC `SEC-87`).
- **Files, not a service.** The worker never calls anything outside your account. What reads the files, and where the data goes next, is your decision.

### Turning it on

Add the variables to a Terraform variable file of your own, next to the generated one, and apply:

```hcl
enable_export         = true
export_retention_days = 30   # optional; 1 to event_retention_days
```

```sh
terraform -chdir=infra/<cloud> apply \
  -var-file="$PWD/environments/<env>/<cloud>.tfvars" -var-file="$PWD/environments/<env>/export.tfvars"
```

Run `pnpm build` first on AWS so that `build/lambda-export` exists (Google Cloud and Azure run the API image, which already contains the worker). The `export_store` output names the store, and nothing is created while `enable_export` is `false`.

| Cloud | Store | Worker | Schedule |
| --- | --- | --- | --- |
| AWS | S3 bucket `<project>-<env>-export-<hash>`, encrypted, public access blocked, TLS 1.2 or later only | Lambda function `<project>-<env>-export` (arm64, 512 MB, 300 seconds, one at a time) with its own role | EventBridge Scheduler, `cron(15 * * * ? *)`, no retry |
| Google Cloud | Cloud Storage bucket `<project>-<env>-export-<hash>`, uniform access, public access prevention enforced | Cloud Run job `<project>-<env>-export` (one task, 300 seconds, no retry) with its own service account | Cloud Scheduler, `15 * * * *` UTC |
| Azure | Container `export` in the storage account of the uploaded images, private, no shared key | Container Apps job `<project>-<env>-export` (0.25 vCPU, 0.5 GiB, 300 seconds, parallelism 1, no retry) with its own managed identity | Schedule trigger `15 * * * *` UTC |

Files are deleted `export_retention_days` days after they were written (a lifecycle rule, up to about a day late; on Google Cloud and Azure it covers every file of the store). The API's identity has no access to the store. Only the principals you grant, and on Google Cloud the worker, can read the files.

**On your own machine (`local`).** `init` does not turn export on. Start the server from the repository root with `AYUMI_EXPORT=on` in front of the command of "Quick start on your own machine", so that it keeps the copies (a variable set on the command line takes precedence over the file):

```sh
AYUMI_EXPORT=on node --env-file=environments/dev/.env.dev packages/api/dist/server/index.mjs
```

Run the worker by hand once an hour has ended and 10 more minutes have passed. Do not give it `.env.<env>`: that file holds the secrets, and the worker refuses to start while any secret is in its environment. Give it only the variables it reads; `env -i` keeps the rest of your shell's environment away from it:

```sh
env -i PATH="$PATH" AYUMI_CLOUD=local AYUMI_STORAGE=sqlite \
  AYUMI_SQLITE_PATH=environments/dev/ayumi.sqlite AYUMI_EVENT_RETENTION_DAYS=180 \
  AYUMI_EXPORT=on AYUMI_EXPORT_STORAGE=directory AYUMI_EXPORT_DIR=environments/dev/export \
  node packages/api/dist/export-worker/index.mjs --once
```

Take `AYUMI_SQLITE_PATH` and `AYUMI_EVENT_RETENTION_DAYS` from `.env.<env>`. The worker can run while the server is running. It logs `export_run_done` and exits with 0, or with 1 when the run failed. The files appear under `environments/dev/export/v1/`, and nothing deletes them (see "Personal data and retention").

### Granting read access

Grant read access only to the people and roles that analyse the data. The files are pseudonymous personal data (see below).

```sh
# AWS: attach to the analysts' role or group (the bucket has no bucket policy that grants anything)
#   s3:ListBucket on arn:aws:s3:::<export_store>      s3:GetObject on arn:aws:s3:::<export_store>/v1/*
# Google Cloud
gcloud storage buckets add-iam-policy-binding gs://<export_store> \
  --member=group:analysts@example.org --role=roles/storage.objectViewer
# Azure (the container is the export_store output; use its resource id as scope)
az role assignment create --assignee <analyst object id> --role "Storage Blob Data Reader" \
  --scope <storage account id>/blobServices/default/containers/export
```

### Files and rows

```
v1/events/dt=2026-12-20/09-0000.ndjson.gz     events received 09:00–09:59 UTC on 2026-12-20
v1/erasures/dt=2026-12-20/09-0000.ndjson.gz   erasures made 09:00–09:59 UTC
```

Each file is UTF-8 newline-delimited JSON, one row per line, compressed with gzip (`Content-Type: application/gzip`, no `Content-Encoding`). `dt=` and the hour are the **UTC time of receipt** (`received_at`), not of the event: an event can arrive up to 7 days after it occurred, so filter on `occurred_at` when you analyse by the day of occurrence. A busy hour has several files (`-0000`, `-0001`, …). New columns may be added to `v1`; a change of meaning would start `v2`.

| Column | Content |
| --- | --- |
| `event_key` | Identifies the event; unique within the environment. Use it to remove duplicates. |
| `type`, `name` | Event type; the name of a custom event |
| `occurred_at`, `received_at` | UTC timestamps `yyyy-MM-ddTHH:mm:ss.SSSZ` |
| `subject_key`, `subject_kind` | Keyed value of the profile; `anonymous` or `identified` |
| `device_key`, `session_key` | Keyed values of the visitor and of the session (absent when unknown) |
| `platform`, `source` | As stored |
| `page_url`, `page_path`, `referrer_origin`, `screen_name` | The stored page URL and path, the origin of the referrer only, the stored screen name |
| `dwell_ms`, `max_scroll_percent` | As stored |
| `properties_json` | The stored properties as JSON text |
| `properties_dropped` | `true` when an oversized row lost its properties |
| `campaign_id`, `campaign_arm`, `campaign_revision`, `campaign_label`, `campaign_dismiss_reason`, `campaign_render_error`, `campaign_applied` | Campaign events (`campaign_label` is the label the client sends with a click, up to 64 characters) |
| `push_campaign_id`, `push_applied` | Push opens |
| `device_type`, `locale`, `timezone`, `app_version`, `os_version` | Device |

A column without a value is left out of the row. The keyed values are the first 16 bytes of an HMAC-SHA-256 under a key derived from the environment's master secret, written as 22 characters; they are the same for the same person within one environment, differ between environments, and cannot be recomputed from outside.

### Reading the files

- **Duplicates.** Export is at least once. The same event can appear twice, so keep one row per `event_key`.
- **Erasures.** When a profile is erased (SPEC §12.4), the files already written are not rewritten. The erasure is written as a row `{ "erased_at", "subject_key" }` under `v1/erasures/`. Remove from your own copy the rows whose `subject_key` matches and whose `received_at` is **at or before** `erased_at`, as the worker does; rows received later belong to events that arrived after the erasure and stay.
- **Gaps.** If the worker falls behind by more than 72 hours (see "Keeping up"), the hours it could not write are lost and recorded as missed.

With only `gzip` and `jq`, after copying the files to a directory:

```sh
# events per name, once per event
gzip -dc v1/events/dt=*/*.ndjson.gz | jq -s -c 'unique_by(.event_key) | group_by(.name) | map({name: .[0].name, events: length})'

# apply the erasures
gzip -dc v1/erasures/dt=*/*.ndjson.gz | jq -s 'group_by(.subject_key) | map({key: .[0].subject_key, value: (map(.erased_at) | max)}) | from_entries' > erased.json
gzip -dc v1/events/dt=*/*.ndjson.gz | jq -s -c --slurpfile erased erased.json \
  'unique_by(.event_key) | map(select(($erased[0][.subject_key] // "") < .received_at))'
```

Copy the files with the cloud's own tool: `aws s3 sync s3://<export_store>/v1/ v1/`, `gcloud storage cp -r gs://<export_store>/v1 .` or `az storage blob download-batch --auth-mode login --account-name <account> -s export -d .`.

To query the files in place, point your cloud's own query service at the store with the partition `dt`. The statements below are examples that have not been run against the services; check them with your own account.

```sql
-- AWS: define the table once in the Athena query editor, then query it with a dt filter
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
  'projection.dt.format' = 'yyyy-MM-dd', 'projection.dt.range' = '<first day of export>,NOW',
  'storage.location.template' = 's3://<export_store>/v1/events/dt=${dt}/');
```

```sh
# Google Cloud: an external table with the date as a partition column
bq mkdef --source_format=NEWLINE_DELIMITED_JSON --autodetect \
  --hive_partitioning_mode=AUTO --hive_partitioning_source_uri_prefix=gs://<export_store>/v1/events \
  "gs://<export_store>/v1/events/*" > events.def
bq mk --external_table_definition=events.def <dataset>.ayumi_events
```

On Azure, copy the files with `az storage blob download-batch` as above, or load them into the warehouse you use with its own import from a storage container.

### Personal data and retention

- **The files are pseudonymous personal data.** No column holds a visitor id, user id, e-mail address, IP address, user-agent string, page title or push token. But the person-level keys link all rows of one person, and the page URL, page path, screen name, `campaign_label` and `properties_json` are exported as stored: whatever your code recorded in them, a member number or a name for instance, is exported too (SPEC §5.5 filters what is stored, and `PRIV-16` describes the rest). Anyone who can read the store and send one event as a known visitor or user can find that person's keys and then follow them through every file. Treat the files like personal data and keep the readers few.
- **Retention.** A written file stays `export_retention_days` days (30 by default) plus up to about a day, and an exported row can outlive its event by up to about 11 days at the longest setting (SPEC `PRIV-07`). In the local topology (`AYUMI_EXPORT_STORAGE=directory`) nothing deletes the files; remove them yourself. An erasure does not change files already written. The data you load into your own analytics tools is yours to delete, using the erasure rows.
- **Switching it off.** With `enable_export = false` the API stops writing the copies. It keeps writing the erasure records, so when export is switched on again, the rows of profiles erased in the meantime are left out of the files. Erasures made while export is off still cannot reach what you already loaded: delete that data yourself when you switch it off, or leave export on. On AWS and Google Cloud, switching it off deletes the export bucket together with its files, whatever `deletion_protection` says, because nothing would delete the files once the lifecycle rule is gone; load what you need first. If `apply` fails to delete the store, delete the files by hand. Do not delete the store by hand while export is on: on Google Cloud the bucket name could then be taken by someone else, and the worker would write to it. After export is switched on again, the console can list the hours while it was off as missed, although no event was lost.
- **Not exported.** Events received before export was enabled, preview events, aggregates and profile properties.

### Keeping up

The worker reads the database at a limited pace (`AYUMI_EXPORT_READ_BYTES_PER_SECOND`, 409,600 bytes per second by default), for at most 220 seconds per run: about 90 MB, or about 150,000 stored events of 0.6 KB, per hour. At about 100 million events a month or more it falls behind, and hours older than 72 hours are lost. On AWS the pace is a quarter of `max_read_request_units` in 4 KiB units, so raise that variable to raise the pace; the copies also use the table's write ceiling (`max_write_request_units`) together with ingestion, so raise it as well when you run close to it. On Google Cloud and Azure set the pace with `export_read_bytes_per_second` (409,600 by default, 4,096 to 100,000,000). Firestore and Cosmos DB serverless have no ceiling you set, so this pace is the only bound on the reads of export: raising it raises what a busy hour can cost in reads.

### Checking that it works

1. Send some events and, after 15 minutes past the next full hour (UTC), list the store: the worker exports the hour that has just ended, and its files appear under `v1/events/dt=<date>/`. An hour in which no event was received produces no file.
2. The worker logs one line per run, `export_run_done` with the numbers of files and rows (and `export_run_failed` when a run fails; `export_documents_unreadable` before it gives the number of stored copies this version cannot read, which stop the export until a version that reads them runs), in the log group of the function or job. It logs no row, key or location credential.
3. `GET /v1/admin/export/status` (permission `settings:read`) answers whether export is configured, the retention, the end of the last exported hour, the last run, the hours that were missed and a stop caused by too many erasures (`erasure_backlog`, SPEC §11.7). The Settings page of the admin console shows the same status in its section “Export for analytics”, with warnings for a delay of three hours or more, missed hours and a stop.

## Migrating existing instrumentation

`ayumi-cx migrate` reads existing tracking calls, script tags, message templates and delivery definitions (JavaScript, TypeScript, HTML, Swift, Kotlin, Java, Dart, CSS, JSON) and writes everything needed to move them to Ayumi. It never touches your source tree unless you pass `--apply`, and then only after a second confirmation and only for files without uncommitted changes.

```sh
# 1. Analyse without writing anything
node packages/cli/dist/index.js migrate --source ./src --dry-run
# 2. Convert what you select (or --all) and write the output
node packages/cli/dist/index.js migrate --source ./src --all --out ./ayumi-migration --agent-plan --env dev
```

The output directory holds `report.md` / `report.json`, `events.json` (an event catalogue), type-safe loggers for each platform under `loggers/`, `patches/*.patch` (unified diffs you can apply and reverse with standard tools), sanitized message content under `content/`, `import.json` (draft campaigns and segments for the admin import, which creates drafts only) and, with `--agent-plan`, `migration-plan.md` for a coding agent. Selection flags: `--receiver`, `--call`, `--tag-origin`, `--definitions`, `--all`. Replacing script tags also needs `--env <name>` or `--endpoint` with `--client-key`. Run `migrate --help` for every option.

A coding agent can lead you through these steps: start the skill `ayumi-migrate` (`/ayumi-migrate` in Claude Code, `$ayumi-migrate` in Codex) in the root of this repository. It shows the analysis before writing anything, changes your application only after your approval, and leaves the import of `import.json` and publishing to you in the console.

## Rotation and recovery

- **Client keys:** `init --env <env> --rotate-client-keys`, then apply and redeploy the snippets.
- **Edge secret:** raise `secret_versions.edge` by exactly one per `apply`; traffic continues.
- **Token and identity secrets after a leak:** raise `secret_versions.token` or `secret_versions.identity` and apply; outstanding decision tokens or identity proofs stop verifying at once.
- **Planned rotation of the token or identity secret without a gap:** with the cloud's own tooling store `old,new`, then `new,old`, then `new`, restarting the API instances after each step. The exact commands per cloud are in each module's README. Do not raise `secret_versions` during this procedure.
- **The master secret** cannot be rotated. A backup restored without it cannot be read.
- **Lost owner access:** `init --env <env> --reset-admin --admin-email <recovery owner>` writes a new recovery password hash and raises `secret_versions.recovery_password`; apply (or restart the local server). The API makes that address an active owner, removes its second factor, revokes its sessions and writes an audit entry. Recovery therefore needs deploy-level access to the cloud account and leaves a trace.

## Estimated monthly cloud cost

**Optional email delivery.** For 10,000 single-recipient messages per month, the AWS SES send charge is $1.60 on Essentials or $1.00 à la carte, plus applicable data charges. The Azure pricing example gives about $2.56 including data at 50 KB per message. On Google Cloud, sending charges depend on the SMTP relay. Add scheduler, worker, database and secret access charges on each cloud. [AWS SES pricing](https://aws.amazon.com/ses/pricing/), [Azure calculation](https://learn.microsoft.com/en-us/azure/communication-services/concepts/email-pricing), [Google Cloud sending options](https://cloud.google.com/compute/docs/tutorials/sending-mail)

> **These are estimates, not quotes.** Unit prices were read on **2026-12-05** from each provider's official public prices (links below), in USD, pay-as-you-go, without tax, commitment discounts or free trial credits. **Permanent free tiers are not subtracted** (they are listed under each table), so a small environment usually costs less than shown. Prices change; your real bill depends on your traffic, payload sizes and settings. Nothing here was measured on a real deployment. Check the providers' calculators and set a billing budget alert.

### Reference traffic and assumptions

Two traffic levels are shown: **1 million** and **10 million** API requests per month (an API request is one call to `/v1/*`, for example a batch of events or a decision). For each API request the estimate assumes:

| Assumption                         | Value                                                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Database reads / writes            | 2 reads and 8 writes of at most 1 KB each (the per-request storage budget of SPEC §4.4)                    |
| Cosmos DB request units            | 2 RU per read and 6 RU per write, so 52 RU per request (an assumption; measure with the `x-ms-request-charge` header) |
| Firestore expiry deletes           | 3 per request (events and live-feed copies expire)                                                        |
| Compute time                       | 50 ms per request on Lambda (1024 MB); 100 ms billed per request on Cloud Run (1 vCPU, 1 GiB; billing rounds up to 100 ms), static file requests included |
| Static file requests               | 0.1 per API request, 25 KB each; on Google Cloud and Azure the API container serves them, so the container receives 1.1 M requests per million API requests |
| Data sent to visitors              | 4.5 GB per million API requests (2 KB per API response plus the static files)                             |
| Data sent by visitors              | 1 GB per million API requests                                                                             |
| Logs                               | 0.4 GB per million API requests                                                                           |
| Stored data                        | 15 GB per million requests per month (steady state with 180-day event retention); point-in-time recovery storage assumed equal to it |
| Month                              | 730 hours                                                                                                  |

GB is used for GiB where a provider bills per GiB (the difference is below 8 % and ignored). Not included: request bodies above 1 KB, larger profiles, operator console traffic, segment match requests (one database read for each person asked about, SPEC §12.5), image builds, S3 storage of the static files (a few megabytes), parameter-store and key-management requests made when an instance starts, uploaded images (their storage, the writes and deletions in their store, and their transfer to visitors), and taxes.

Operator console traffic is small, but it reads the database too. Opening the campaign list reads the listed page (at most 50 campaign documents), the live entries (one per published or paused campaign, all of them with every list request except on the archive tab) and the documents its status counts are taken from (one per campaign that is not archived, at most 500; nothing of the archive is read for counts), and the figures in the list come from one `GET /analytics/campaigns`, which reads up to 16 documents per live campaign with two variants, a holdout and the default four counter shards (its record, the contents of its variants, its live entry and 12 counter documents). Switching tabs, filtering by name and paging read only the listed page and the live entries; the counts are read again only after a lifecycle action. For example, with 20 campaigns of which 5 are live, opening the list reads about 105 documents and each switch of tab about 25. The navigation shows the number of live campaigns from the same counts: when the expanded navigation first shows the number anywhere but on the list, the console asks for them once with `GET /campaigns?limit=1&counts=true` (nothing while the navigation is collapsed to icons), and once more the next time it shows the number outside the list after lifecycle actions taken in the editor; this reads the documents of the counts and the live entries (25 documents in the example above, about 505 with 500 campaigns of which 5 are live). The search-and-run dialog lists the three newest campaigns with one `GET /campaigns?limit=3` when it is first opened after signing in (3 campaign documents and the live entries, 8 in the example above). Opening a campaign's editor from another screen sends one more `GET /auth/session` (none when the session was read in the previous 5 seconds or is being read), so that a change of the approval mode is seen; it reads 4–5 documents (the session record twice, the operator twice, the operator who issued the credentials when there is one) and, unless approval is `off`, every operator document (at most 200) to count the approvers. Opening the editor's address directly sends no request beyond the first one.

### AWS (`ap-northeast-1`, Tokyo)

| Item                                           | Unit price                         | 1 M requests | 10 M requests |
| ---------------------------------------------- | ---------------------------------- | -----------: | ------------: |
| CloudFront HTTPS requests (Japan)              | $0.012 / 10,000                    |        $1.32 |        $13.20 |
| CloudFront data out to visitors (Japan)        | $0.114 / GB (first 10 TB)          |        $0.51 |         $5.13 |
| CloudFront data to origin (Japan)              | $0.060 / GB                        |        $0.06 |         $0.60 |
| API Gateway HTTP API                           | $1.29 / million (first 300 M)      |        $1.29 |        $12.90 |
| Lambda requests                                | $0.20 / million                    |        $0.20 |         $2.00 |
| Lambda duration (arm64)                        | $0.0000133334 / GB-second          |        $0.67 |         $6.67 |
| DynamoDB on-demand reads                       | $0.1425 / million RRU              |        $0.29 |         $2.85 |
| DynamoDB on-demand writes                      | $0.715 / million WRU               |        $5.72 |        $57.20 |
| DynamoDB storage                               | $0.285 / GB-month                  |        $4.28 |        $42.75 |
| DynamoDB point-in-time recovery                | $0.228 / GB-month                  |        $3.42 |        $34.20 |
| CloudWatch Logs ingestion                      | $0.76 / GB                         |        $0.30 |         $3.04 |
| CloudWatch Logs storage                        | $0.033 / GB-month                  |        $0.01 |         $0.13 |
| **Total**                                      |                                    |   **$18.07** |   **$180.67** |
| WAF (`enable_waf`, on by default for `production`): web ACL + 1 rule + requests | $5 + $1 per month, $0.60 / million requests | +$6.66 | +$12.60 |

Arithmetic, 1 M column: 1.1 M edge requests × $0.012 / 10,000; 4.5 GB × $0.114; 1 GB × $0.060; 1 M × $1.29 / M; 1 M × $0.20 / M; 1 M × 0.05 s × 1 GB × $0.0000133334; 2 M RRU × $0.1425 / M; 8 M WRU × $0.715 / M; 15 GB × $0.285; 15 GB × $0.228; 0.4 GB × $0.76; 0.4 GB × $0.033. The 10 M column multiplies every row by ten.

- **Free tiers listed in the price list, not subtracted:** DynamoDB storage, first 25 GB-month; CloudFront Functions, first 2,000,000 executions.
- **Charged while idle (`always_billed`):** table storage and its point-in-time recovery, the bucket's files and retained earlier versions, the stored uploaded images, stored logs, and the web ACL ($6 per month) when the module creates it: by default for a `production` environment, unless `waf_policy_id` attaches an existing one. Everything else is charged per use.
- **What the spend ceilings (`SEC-37`) amount to**, for a whole month at the defaults: the API stage lets through at most 50 requests per second, 131.4 million requests a month — API Gateway $169.51, Lambda requests $26.28, Lambda duration $87.60 at 50 ms each, CloudFront requests $157.68. The table serves at most 400 read and 400 write request units per second — at most $751.61 for writes and $149.80 for reads a month. Stored data and logs grow on top of that. Requests for static files and uploaded images and CloudFront data transfer have **no ceiling** unless `enable_waf` limits each client address; the stored images are bounded by `uploaded_image_total_mb`.
- Sources: AWS Price List API offer files for [Lambda](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/ap-northeast-1/index.json), [API Gateway](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonApiGateway/current/ap-northeast-1/index.json), [DynamoDB](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonDynamoDB/current/ap-northeast-1/index.json), [CloudWatch](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonCloudWatch/current/ap-northeast-1/index.json), [WAF](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/awswaf/current/ap-northeast-1/index.json) and [CloudFront](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonCloudFront/current/index.json); human-readable pages: [Lambda](https://aws.amazon.com/lambda/pricing/), [API Gateway](https://aws.amazon.com/api-gateway/pricing/), [DynamoDB](https://aws.amazon.com/dynamodb/pricing/on-demand/), [CloudFront](https://aws.amazon.com/cloudfront/pricing/), [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/), [WAF](https://aws.amazon.com/waf/pricing/).

### Google Cloud (`asia-northeast1`, Tokyo)

| Item                                           | Unit price                              | 1 M requests | 10 M requests |
| ---------------------------------------------- | --------------------------------------- | -----------: | ------------: |
| Cloud Run requests                             | $0.40 / million                         |        $0.44 |         $4.40 |
| Cloud Run CPU (request-based billing)          | $0.000024 / vCPU-second                 |        $2.64 |        $26.40 |
| Cloud Run memory                               | $0.0000025 / GiB-second                 |        $0.28 |         $2.75 |
| Firestore document reads                       | $0.038 / 100,000                        |        $0.76 |         $7.60 |
| Firestore document writes                      | $0.115 / 100,000                        |        $9.20 |        $92.00 |
| Firestore expiry (TTL) deletes                 | $0.013 / 100,000                        |        $0.39 |         $3.90 |
| Firestore stored data                          | $0.115 / GiB-month                      |        $1.73 |        $17.25 |
| Firestore point-in-time recovery data          | $0.195 / GiB-month                      |        $2.93 |        $29.25 |
| Internet data transfer out (Premium Tier, to Asia) | $0.12 / GiB (first 1 TiB)           |        $0.54 |         $5.40 |
| Cloud Logging                                  | $0.50 / GiB (includes 30 days of storage) |      $0.20 |         $2.00 |
| Secret Manager, 4 active versions              | $0.000082192 / version-hour             |        $0.24 |         $0.24 |
| Artifact Registry, 1 GiB of images             | $0.000136986 / GiB-hour                 |        $0.10 |         $0.10 |
| **Total without edge**                         |                                         |   **$19.45** |   **$191.29** |
| Edge (`enable_edge`): forwarding rules         | $0.025 / hour for the first 5           |      +$18.25 |       +$18.25 |
| Edge: load balancer data processing (Tokyo)    | $0.012 / GiB in and out                 |       +$0.07 |        +$0.66 |
| Edge: Cloud CDN cache lookups                  | $0.0075 / 10,000                        |       +$0.08 |        +$0.75 |
| Cloud Armor (`enable_waf`, on by default for `production` with the edge): policy + 2 rules + requests | $0.006849315 / policy-hour, $0.001369863 / rule-hour, $0.75 / million | +$7.82 | +$15.25 |

Arithmetic, 1 M column: 1.1 M × $0.40 / M; 1.1 M × 0.1 s × 1 vCPU × $0.000024; 1.1 M × 0.1 s × 1 GiB × $0.0000025; 2 M ÷ 100,000 × $0.038; 8 M ÷ 100,000 × $0.115; 3 M ÷ 100,000 × $0.013; 15 GiB × $0.115; 15 GiB × $0.195; 4.5 GiB × $0.12; 0.4 GiB × $0.50; 4 × $0.000082192 × 730; 1 × $0.000136986 × 730. Edge: $0.025 × 730; 5.5 GiB × $0.012; 0.1 M ÷ 10,000 × $0.0075. Cloud Armor: $0.006849315 × 730 + 2 × $0.001369863 × 730 + 1.1 M × $0.75 / M. With the edge, static files leave from the CDN cache at $0.09 / GiB instead of $0.12 and most of them no longer reach Cloud Run; the table keeps the higher rate and the 1.1 M container requests. Each total is the sum of the rounded rows above it.

- **Free tiers listed on the price pages, not subtracted:** Cloud Run 180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests per month (based on us-central1 prices); Firestore 50,000 reads, 20,000 writes, 20,000 deletes per day and 1 GiB of storage for one database per project; Cloud Logging 50 GiB per project per month; Secret Manager 6 active versions and 10,000 access operations per month; Artifact Registry 0.5 GiB.
- **Charged while idle (`always_billed`):** Firestore storage, index entries and recovery history; active secret versions; stored logs, container images and uploaded images; with the edge, the forwarding rules ($18.25 per month); with Cloud Armor, the policy and its rules ($7.00 per month). Cloud Run scales to zero. A static IP address attached to a forwarding rule is not charged.
- **What the spend ceilings (`SEC-37`) amount to:** compute is bounded by `max_instances` (10) × 1 vCPU × 1 GiB — at most $630.72 for CPU and $65.70 for memory in a month of continuous load. **Firestore has no operator-set ceiling**, and Cloud Run requests are bounded only by what 10 instances × 40 concurrent requests can serve. As a yardstick, every 100 requests per second sustained for a month (262.8 million requests) adds about $115.63 for Cloud Run requests (289.08 million container requests with the static files), $199.73 for document reads, $2,417.76 for document writes and $102.49 for expiry deletes under the assumptions above. Without the edge, every display of an uploaded image is one more Cloud Run request and one Cloud Storage read; the stored images are bounded by `uploaded_image_total_mb`. Set a billing budget alert on the project.
- Sources: [Cloud Run](https://cloud.google.com/run/pricing), [Firestore](https://cloud.google.com/firestore/pricing) (Standard edition, the provider's default), [Network and load balancing](https://cloud.google.com/vpc/network-pricing), [Cloud CDN](https://cloud.google.com/cdn/pricing), [Cloud Armor](https://cloud.google.com/armor/pricing), [Secret Manager](https://cloud.google.com/secret-manager/pricing), [Artifact Registry](https://cloud.google.com/artifact-registry/pricing), [Cloud Logging](https://cloud.google.com/stackdriver/pricing).

### Azure (`japaneast`)

| Item                                                | Unit price                         | 1 M requests | 10 M requests |
| --------------------------------------------------- | ---------------------------------- | -----------: | ------------: |
| Container Apps vCPU, one replica (0.5 vCPU) all month | $0.000024 / vCPU-second (active) |       $31.54 |        $31.54 |
| Container Apps memory, one replica (1 GiB) all month | $0.000003 / GiB-second            |        $7.88 |         $7.88 |
| Container Apps requests                             | $0.40 / million                    |        $0.44 |         $4.40 |
| Cosmos DB serverless request units                  | $0.285 / million RU                |       $14.82 |       $148.20 |
| Cosmos DB stored data                               | $0.2825 / GB-month                 |        $4.24 |        $42.38 |
| Cosmos DB continuous backup, 7 days                 | $0                                 |        $0.00 |         $0.00 |
| Log Analytics ingestion                             | $3.34 / GB                         |        $1.34 |        $13.36 |
| Key Vault operations (about 10,000)                 | $0.03 / 10,000                     |        $0.03 |         $0.03 |
| Container Registry Basic                            | $0.1666 / day                      |        $5.07 |         $5.07 |
| Container Registry storage, 1 GB                    | $0.10 / GB-month                   |        $0.10 |         $0.10 |
| Internet data transfer out                          | $0.12 / GB (after the first 100 GB) |       $0.54 |         $5.40 |
| **Total without edge**                              |                                    |   **$66.00** |   **$258.36** |
| Edge (`enable_edge`): Front Door Standard base fee  | $35 / month                        |      +$35.00 |       +$35.00 |
| Edge: Front Door requests (Zone 2, Asia Pacific including Japan) | $0.0108 / 10,000 (first 250 M) | +$1.19 |    +$11.88 |
| Edge: Front Door data out to visitors (Zone 2)      | $0.115 / GB (first 10 TB)          |       +$0.52 |        +$5.18 |
| Edge: Front Door data to origin (Zone 2)            | $0.06 / GB                         |       +$0.06 |        +$0.60 |
| WAF policy (`enable_waf`, on by default for `production` with the edge) | could not be confirmed (see below) |            — |             — |

Arithmetic, 1 M column: 2,628,000 s × 0.5 vCPU × $0.000024; 2,628,000 s × 1 GiB × $0.000003; 1.1 M × $0.40 / M; 52 M RU × $0.285 / M; 15 GB × $0.2825; 0.4 GB × $3.34; 1 × $0.03; $0.1666 × 30.42 days; 1 GB × $0.10; 4.5 GB × $0.12. Edge: $35; 1.1 M ÷ 10,000 × $0.0108; 4.5 GB × $0.115; 1 GB × $0.06. The edge rows are added on top of the direct data transfer row and the 1.1 M container requests, which is conservative. Each total is the sum of the rounded rows above it.

- **Why one replica all month:** the app scales to zero only after a quiet period, and at these traffic levels (0.4 and 3.9 requests per second on average) a replica is assumed to run all month at the active rate. If it is idle most of the time, the idle rate of $0.000003 / vCPU-second applies instead ($3.94 for the vCPU of one replica in a month). With long gaps between requests it scales to zero and costs nothing for compute.
- **Free tiers, not subtracted:** Container Apps 180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests per subscription per month; Log Analytics first 5 GB of ingestion per month and 31 days of retention (the default `log_retention_days` of 30 stays within it); internet data transfer, first 100 GB per month.
- **Charged while idle (`always_billed`):** Cosmos DB stored data, the uploaded images in the storage account, Log Analytics data, Key Vault operations, the container registry ($5.07 per month) and, with the edge, the Front Door base fee ($35 per month) and the WAF policy. The app scales to zero.
- **What the spend ceilings (`SEC-37`) amount to:** compute is bounded by `max_instances` (10) replicas — at most $315.36 for vCPU and $78.84 for memory in a month of continuous load at 1024 MB. **Cosmos DB serverless has no operator-set ceiling**, and Log Analytics ingestion has none either. As a yardstick, every 100 requests per second sustained for a month (262.8 million requests) adds about $115.63 for Container Apps requests (289.08 million with the static files) and $3,894.70 for Cosmos DB request units under the assumptions above (plus $283.82 for Front Door requests with the edge). Without the edge, every display of an uploaded image is one more Container Apps request and one blob read; the stored images are bounded by `uploaded_image_total_mb`. Set a budget alert on the resource group.
- **Could not be confirmed:** the price of a WAF policy attached to Front Door **Standard**. The Azure WAF page lists prices for Front Door (classic) and says WAF is included in Front Door Premium, but states nothing for Standard; check the [Azure pricing calculator](https://azure.microsoft.com/en-us/pricing/calculator/) before enabling `enable_waf`. Data transfer from the app to Front Door was not priced.
- Sources: [Azure Retail Prices API](https://prices.azure.com/api/retail/prices) (filtered by service and `japaneast`), and the pages for [Container Apps](https://azure.microsoft.com/en-us/pricing/details/container-apps/), [Cosmos DB](https://azure.microsoft.com/en-us/pricing/details/cosmos-db/serverless/), [Front Door](https://azure.microsoft.com/en-us/pricing/details/frontdoor/), [Web Application Firewall](https://azure.microsoft.com/en-us/pricing/details/web-application-firewall/), [Azure Monitor](https://azure.microsoft.com/en-us/pricing/details/monitor/), [Key Vault](https://azure.microsoft.com/en-us/pricing/details/key-vault/), [Container Registry](https://azure.microsoft.com/en-us/pricing/details/container-registry/), [Bandwidth](https://azure.microsoft.com/en-us/pricing/details/bandwidth/).

### Push notifications

Push notifications are off unless you configure them, and nothing they create is charged while idle except the stored registrations in the existing database. FCM and Workload Identity Federation have no charge. On AWS and Azure the impersonation of the service account adds one request to `iamcredentials.googleapis.com` per access token (at most one per start of the worker, about 43,200 a month on AWS at the default interval). [Google's IAM pricing page](https://cloud.google.com/iam/pricing) states that all use of the Identity and Access Management API is free of charge; it does not say whether this covers the Service Account Credentials API (`iamcredentials.googleapis.com`), and that was not confirmed. The figures below come from the unit prices of the tables above and are **not measured**.

**Assumptions:** 100,000 registered devices; 110,000 registration requests a month (each device refreshes once in 30 days, plus 10 % new or moved tokens); **3 sends a day to every device** (90 a month, the most expensive audience to examine); a 24-hour frequency window; the worker started every minute on AWS and Google Cloud (43,200 starts a month) and every 5 minutes on Azure (8,640). Per send: 100,000 device records read (about 60 MB), about 600 receipt reads, 200 campaign re-reads, 800 small writes and 200 daily-limit increments, about 500 seconds of worker time. A send to segments reads about 1.3 profiles more per device. Stored data: about 110 MB (device records and index 80 MB, receipts of the last 8 days 26 MB). **This traffic examines 300,000 devices a day, so it needs `dailyLimit` raised to at least 300,000; with the default of 50,000 the sends of the day stop at 50,000 devices and continue the next day** (see the ceiling below).

| Item (AWS)                                  | Unit price                    | Sends to every device | Extra for sends to segments |
| ------------------------------------------- | ----------------------------- | --------------------: | --------------------------: |
| DynamoDB on-demand reads                    | $0.1425 / million RRU         |                 $0.24 |                      +$1.67 |
| DynamoDB on-demand writes                   | $0.715 / million WRU          |                 $0.23 |                             |
| DynamoDB storage, 0.11 GB                   | $0.285 / GB-month             |                 $0.03 |                             |
| DynamoDB point-in-time recovery, 0.11 GB    | $0.228 / GB-month             |                 $0.03 |                             |
| API Gateway (registrations)                 | $1.29 / million               |                 $0.14 |                             |
| CloudFront HTTPS requests (registrations)   | $0.012 / 10,000               |                 $0.13 |                             |
| Lambda requests (API and worker)            | $0.20 / million               |                 $0.03 |                             |
| Lambda duration (arm64)                     | $0.0000133334 / GB-second     |                 $0.40 |                             |
| **Total**                                   |                               |             **$1.23** |                  **+$1.67** |
| **After the permanent free tiers**          |                               |         **about $0.77** |                  **+$1.67** |

Arithmetic: reads 1.4 M RRU for the sends + 43,200 for idle starts + 220,000 for registrations = 1.66 M × $0.1425 / M; writes 180,000 + 140,000 WRU = 0.32 M × $0.715 / M; 0.11 GB × $0.285; 0.11 GB × $0.228; 0.11 M × $1.29 / M; 0.11 M ÷ 10,000 × $0.012; 0.153 M × $0.20 / M; (90 sends × 500 s × 0.5 GB + 43,200 starts × 0.05 GB-s + 110,000 × 0.05 s × 1 GB) = 30,160 GB-s × $0.0000133334. Segments: 11.7 M RRU × $0.1425 / M. Free tiers subtracted in the last row: Lambda 1 million requests and 400,000 GB-seconds a month, DynamoDB storage 25 GB-month. EventBridge Scheduler's 43,200 invocations are within its free 14 million a month.

| Item (Google Cloud)                         | Unit price                    | Sends to every device | Extra for sends to segments |
| ------------------------------------------- | ----------------------------- | --------------------: | --------------------------: |
| Firestore document reads                    | $0.038 / 100,000              |                 $3.55 |                      +$4.45 |
| Firestore document writes                   | $0.115 / 100,000              |                 $0.26 |                             |
| Firestore stored data, 0.11 GiB             | $0.115 / GiB-month            |                 $0.01 |                             |
| Firestore point-in-time recovery data       | $0.195 / GiB-month            |                 $0.02 |                             |
| Cloud Run requests (API and worker)         | $0.40 / million               |                 $0.06 |                             |
| Cloud Run CPU                               | $0.000024 / vCPU-second       |                 $0.86 |                             |
| Cloud Run memory                            | $0.0000025 / GiB-second       |                 $0.09 |                             |
| **Total**                                   |                               |             **$4.85** |                  **+$4.45** |
| **After the permanent free tiers**          |                               |         **about $3.00** |                  **+$4.45** |

Arithmetic: reads 9.09 M for the sends (303,000 a day) + 43,200 for idle starts + 222,000 for registrations = 9.355 M ÷ 100,000 × $0.038; writes 90,000 + 132,000 + 720 = 222,720 ÷ 100,000 × $0.115; 0.11 GiB × $0.115; 0.11 GiB × $0.195; 0.153 M × $0.40 / M; (90 × 500 s × 0.5 vCPU + 2,160 vCPU-s idle + 110,000 × 0.1 s × 1 vCPU) = 35,660 vCPU-s × $0.000024; 35,660 GiB-s × $0.0000025. Segments: 11.7 M reads ÷ 100,000 × $0.038. Free tiers subtracted in the last row: Firestore 50,000 reads (1.5 M a month), 20,000 writes and 20,000 deletes a day and 1 GiB of storage; Cloud Run 2 million requests, 180,000 vCPU-seconds and 360,000 GiB-seconds a month. The scheduler job is one of the three free Cloud Scheduler jobs. **The reads of the sends are what costs: 3 × 100,000 reads a day are six times Firestore's free 50,000.** Push stays within the free tiers up to about 13,000 devices with 3 sends a day, or about 40,000 with one.

| Item (Azure)                                | Unit price                    | Sends to every device | Extra for sends to segments |
| ------------------------------------------- | ----------------------------- | --------------------: | --------------------------: |
| Cosmos DB serverless request units          | $0.285 / million RU           |                 $3.51 |                      +$3.33 |
| Cosmos DB stored data, 0.11 GB              | $0.2825 / GB-month            |                 $0.03 |                             |
| Container Apps job vCPU (0.25 vCPU)         | $0.000024 / vCPU-second       |                 $0.53 |                             |
| Container Apps job memory (0.5 GiB)         | $0.000003 / GiB-second        |                 $0.13 |                             |
| Container Apps requests (registrations)     | $0.40 / million               |                 $0.04 |                             |
| **Total**                                   |                               |             **$4.24** |                  **+$3.33** |
| **After the permanent free tiers**          |                               |         **about $3.54** |                  **+$3.33** |

Arithmetic: 10.8 M RU for the sends + 26,000 for idle starts + 1.5 M for registrations = 12.33 M × $0.285 / M; 0.11 GB × $0.2825; (90 × 500 s + 8,640 starts × 5 s) × 0.25 vCPU = 22,050 vCPU-s × $0.000024; 44,100 GiB-s × $0.000003; 0.11 M × $0.40 / M. Segments: 11.7 M RU × $0.285 / M. Free tiers subtracted in the last row: Container Apps 180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests a month. Registrations reach the API replica that the main table already counts.

- **The decision behind these figures:** push is allowed to cost a small amount for large audiences, because reading every registered device (and, for segments, the profiles) on every send is billed per read on all three clouds: DynamoDB on demand and Cosmos DB serverless have no free request tier, and Firestore's free reads cover about 13,000 devices at 3 sends a day. Storage and compute stay within the free tiers everywhere. The figures differ slightly from the design estimate (0.6 / 2.9 / 3.6 USD) because the CloudFront requests of registrations are included here.
- **The spend ceiling of push is `dailyLimit`** (`AYUMI_PUSH_DAILY_LIMIT`, default 50,000 devices examined per day, `SEC-86`). At the default, Google Cloud's overrun above the free reads is at most about $0.10 a month for sends to every device and about $0.90 with segments; on AWS the reads of sends come to at most about 0.24 M read units a month (about $0.03, about $0.31 with segments), and on Azure to about 1.8 M RU a month (about $0.51, about $1.07 with segments). `maxDevices` (default 200,000) bounds the stored registrations. Raising `dailyLimit` for large audiences raises the ceiling in proportion.
- **Charged while idle:** only the stored registrations and receipts in the existing database (about 110 MB at 100,000 devices) and, on AWS, their point-in-time recovery. The worker, its schedule and its identity cost nothing while idle; nothing of push is added to `always_billed`.

### Exporting data to your own store

Export is off unless you enable it, and nothing it creates is charged while idle except the files in the store (by size) and the copies in the database, which each event adds and which expire 72 hours after the end of their hour. The figures below use unit prices read again on **2026-12-20** from the official price lists linked at the end, and are **not measured**.

**Assumptions:** the same traffic for the whole month, one event per API request (every event adds one copy, the most expensive case; a client that sends several events in one request pays less for the copies on Firestore, which bills per document); each copy 0.6 KB in the database; each exported row 400 bytes, 50 bytes compressed; one file per hour and one more for erasures at most (750 files a month); 30 days of files kept; copies in the database for up to 5 days, because the expiry runs late; a run of the worker takes 3 seconds at 1 million events a month and 25 seconds at 10 million on AWS, 10 and 30 seconds on Google Cloud, 20 and 40 seconds on Azure, the time to read the copies at 409,600 bytes per second plus a start (an assumption). Erasure records are too few to count. Cosmos DB: 6 RU per copy written and 1 RU per copy read (an assumption; measure with the `x-ms-request-charge` header).

| Item (AWS) | Unit price | 1 M events | 10 M events |
| --- | --- | ---: | ---: |
| DynamoDB writes of the copies | $0.715 / million WRU | $0.72 | $7.15 |
| DynamoDB reads of the worker (strongly consistent, 4 KB per RRU) | $0.1425 / million RRU | $0.02 | $0.21 |
| DynamoDB storage and point-in-time recovery of the copies (0.1 and 1 GB) | $0.285 + $0.228 / GB-month | $0.05 | $0.51 |
| S3 storage (30 days of files) and PUT requests (750) | $0.025 / GB-month, $0.0047 / 1,000 | $0.00 | $0.02 |
| Lambda duration (arm64, 720 runs, 512 MB) | $0.0000133334 / GB-second | $0.01 | $0.12 |
| **Total** | | **$0.80** | **$8.01** |

The Lambda requests (720 a month) and the EventBridge Scheduler invocations (720; the first 14 million a month are free, then $1.00 / million) round to $0.00. Arithmetic, 1 M column: 1 M × $0.715 / M; 0.15 M RRU × $0.1425 / M; 0.1 GB × ($0.285 + $0.228); 0.05 GB × $0.025 + 750 × $0.0047 / 1,000; 720 × 3 s × 0.5 GB × $0.0000133334. The 10 M column uses 10 times the events and 25 seconds per run. Each total is the sum of the rounded rows above it.

| Item (Google Cloud) | Unit price | 1 M events | 10 M events |
| --- | --- | ---: | ---: |
| Firestore document writes of the copies | $0.115 / 100,000 | $1.15 | $11.50 |
| Firestore document reads of the worker | $0.038 / 100,000 | $0.38 | $3.80 |
| Firestore expiry (TTL) deletes of the copies | $0.013 / 100,000 | $0.13 | $1.30 |
| Firestore storage and point-in-time recovery of the copies (0.1 and 1 GiB) | $0.115 + $0.195 / GiB-month | $0.03 | $0.31 |
| Cloud Storage storage (Standard, 30 days of files) and Class A operations (750) | $0.023 / GiB-month, $0.005 / 1,000 | $0.00 | $0.02 |
| Cloud Run job (720 runs, 1 vCPU, 512 MiB, billed for at least 1 minute a run) | $0.000018 / vCPU-second, $0.000002 / GiB-second | $0.82 | $0.82 |
| **Total** | | **$2.51** | **$17.75** |
| Cloud Scheduler job, only beyond the 3 free jobs of the billing account | $0.10 / job / 31 days | +$0.10 | +$0.10 |

Arithmetic, 1 M column: 1 M ÷ 100,000 × $0.115, $0.038 and $0.013; 0.1 GiB × ($0.115 + $0.195); 0.05 GiB × $0.023 + 750 × $0.005 / 1,000; 720 × 60 s × 1 vCPU × $0.000018 + 720 × 60 s × 0.5 GiB × $0.000002, because Cloud Run bills a job for at least 1 minute a run. The 10 M column uses 10 times the events; its runs of 30 seconds are billed as 1 minute too. The export job counts with the push and e-mail jobs towards the 3 free Cloud Scheduler jobs of a billing account. Deleting objects by the lifecycle rule is free.

| Item (Azure) | Unit price | 1 M events | 10 M events |
| --- | --- | ---: | ---: |
| Cosmos DB serverless request units (6 RU write + 1 RU read per copy) | $0.285 / million RU | $2.00 | $19.95 |
| Cosmos DB stored data (0.1 and 1 GB; the 7-day continuous backup is free) | $0.2825 / GB-month | $0.03 | $0.28 |
| Blob storage (Hot LRS, 30 days of files) and write operations (750) | $0.02 / GB-month, $0.05 / 10,000 | $0.00 | $0.01 |
| Container Apps job (720 runs, 0.25 vCPU, 0.5 GiB) | $0.000024 / vCPU-second, $0.000003 / GiB-second | $0.11 | $0.22 |
| **Total** | | **$2.14** | **$20.46** |

Arithmetic, 1 M column: 7 M RU × $0.285 / M; 0.1 GB × $0.2825; 0.05 GB × $0.02 + 750 × $0.05 / 10,000; 720 × 20 s × 0.25 vCPU × $0.000024 + 720 × 20 s × 0.5 GiB × $0.000003. The 10 M column uses 10 times the events and 40 seconds per run. Deleting blobs by the lifecycle policy is free.

- **Free tiers, not subtracted:** AWS Lambda 1 million requests and 400,000 GB-seconds a month (the 720 runs use 0.07 % of the requests and 0.27 % of the seconds at 1 M events, 2.25 % of the seconds at 10 M); DynamoDB and Cosmos DB have no free request tier; Firestore 20,000 writes, 50,000 reads and 20,000 deletes a day, which the normal traffic of the environment already uses, so treat the Firestore rows as fully charged; Cloud Run jobs 240,000 vCPU-seconds and 450,000 GiB-seconds a month (based on us-central1 prices; the export job uses 18 % of the vCPU-seconds and 5 % of the GiB-seconds, billed as 1 minute a run); Container Apps 180,000 vCPU-seconds and 360,000 GiB-seconds per subscription a month, shared with the push job (2 % of each at 1 M events, 4 % at 10 M).
- **Charged while idle (`always_billed`):** the files in the store, by size, until they expire after `export_retention_days`, and the copies and their recovery history in the database. The worker, its schedule and its identity cost nothing while idle. The module names the store in `always_billed` while it exists.
- **What the worker's pace amounts to:** it reads at most 409,600 bytes per second for at most 220 seconds per run, about 90 MB, which is about 150,000 copies of 0.6 KB, 108 million a month. At that ceiling the reads cost about $2.26 a month on DynamoDB (15.84 million RRU), about $41.04 on Firestore (108 million document reads) and about $30.78 on Cosmos DB serverless (108 million RU at 1 RU per copy, an assumption), and the worker itself runs at most 720 times 300 seconds: about $1.44 on Lambda, $4.10 on Cloud Run and $1.62 on Container Apps. The reads cannot exceed what was written, apart from the repeats after a failed run. The writes of the copies follow ingestion and are bounded by its ceilings (`SEC-37`): on AWS they share the table's write ceiling.
- **Not included:** what reading the files costs (your query service's charges, and transfer out of the cloud or the region), the hashing time added to each API request (one HMAC per keyed value, assumed small, not measured), logs, and taxes.
- Sources: AWS Price List API offer files for [S3](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonS3/current/ap-northeast-1/index.json), [DynamoDB](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonDynamoDB/current/ap-northeast-1/index.json) and [Lambda](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/ap-northeast-1/index.json), [EventBridge](https://aws.amazon.com/eventbridge/pricing/) and [Lambda](https://aws.amazon.com/lambda/pricing/) pricing pages; [Firestore](https://cloud.google.com/firestore/pricing), [Cloud Storage](https://cloud.google.com/storage/pricing), [Cloud Run](https://cloud.google.com/run/pricing) (jobs) and [Cloud Scheduler](https://cloud.google.com/scheduler/pricing); the [Azure Retail Prices API](https://prices.azure.com/api/retail/prices) (`japaneast`, Cosmos DB serverless, Storage Hot LRS) and the [Container Apps](https://azure.microsoft.com/en-us/pricing/details/container-apps/) page.

### Local

Running Ayumi on your own machine has no cloud cost.

## Development

The repository is a pnpm workspace (Node.js 24, TypeScript strict, ES modules). [AGENTS.md](AGENTS.md) is the guide for people and coding agents who change it.

| Gate                                       | Command                                                                                              |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Install                                    | `pnpm install --frozen-lockfile`                                                                     |
| Build (packages, then `build/`)            | `pnpm build`                                                                                         |
| Lint (ESLint and the source rules)         | `pnpm lint`                                                                                          |
| Type check                                 | `pnpm typecheck`                                                                                     |
| Unit tests (Vitest)                        | `pnpm test`                                                                                          |
| End-to-end tests (Playwright; builds first) | `pnpm e2e` (first time: `pnpm --filter @ayumi-cx/e2e exec playwright install chromium`)             |
| Native client tests (XCTest, JUnit, `flutter test`) | `pnpm test:native`                                                                          |
| Formatting                                 | `pnpm format:check` / `pnpm format`                                                                  |
| Source rules only                          | `node scripts/check-source-rules.mjs`                                                                |
| Conformance vectors unchanged              | `pnpm conformance:check`                                                                             |
| Terraform, per cloud                       | `terraform -chdir=infra/<cloud> fmt -check -recursive`, `init -backend=false`, `validate`, `test`    |

A change is complete only when build, lint, type check, unit tests and end-to-end tests pass locally, together with `pnpm test:native` when it touches a native client or the CLI's generators. The source rules forbid names of, or comparisons with, existing commercial products anywhere in the repository, unfinished markers, and money amounts outside the two README files. Behavior changes start in `SPEC.md`.

## Reporting a security issue

Please do not report security issues in public issues. Report them privately through [GitHub's private vulnerability reporting](https://github.com/shin-yahoojp/ayumi-cx/security/advisories/new), with the affected version, the steps to reproduce and the impact you expect.

## License

[MIT License](LICENSE). Copyright (c) 2026 The Ayumi Authors.
