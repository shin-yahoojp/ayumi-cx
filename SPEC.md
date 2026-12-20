# Ayumi Functional Specification

| | |
|---|---|
| Product | **Ayumi** (package name `ayumi-cx`) |
| Specification version | 1.0 |
| Status | Normative. Every package in this repository implements this document and nothing else. |
| Languages | English (this file, normative) · [日本語](./SPEC.ja.md) (translation for readers; the English text prevails) |

The key words **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT** and **MAY** are to be interpreted as described in RFC 2119. Requirement identifiers such as `SEC-12` are stable and are referenced from tests.

---

## 1. Why Ayumi?

### 1.1 Background

Almost every website and app today measures behavior and talks to its visitors through pop-ups, banners and in-app messages. In practice this means embedding a multi-tenant service operated by somebody else and streaming every page view, tap and customer attribute to it. That arrangement has three structural problems.

- **Data sovereignty and security.** Behavioral data and personal information are continuously copied to an external system. A breach, an outage or a policy change on the other side becomes your incident, and it is hard to prove what remains after a contract ends.
- **Cost that scales with success.** Charges tied to monthly active users or event volume grow exactly when the product grows, for work that is mostly storage and simple arithmetic.
- **Native SDK maintenance.** Binary SDKs for iOS, Android and Flutter collide with other dependencies, drop old OS versions on their own schedule and are opaque when an event does not fire.

### 1.2 Mission

> **Deliver first-class behavioral measurement and on-site / in-app engagement without a single byte of customer data leaving your own cloud — affordable, safe and usable by anyone.**

Ayumi is built on three ideas:

1. **Bring your own cloud.** Everything runs serverless inside the operator's own AWS, GCP or Azure account. There is no Ayumi-operated service, no telemetry and no license server.
2. **One file instead of an SDK.** Each client platform is a single source file that the team owns, reads and ships with its own code.
3. **AI-native integration.** Setup, client embedding and migration of existing instrumentation are designed to be driven by an interactive CLI and by AI coding agents, with a human approving every change.

### 1.3 Origin of the name

*Ayumi* (あゆみ, 歩み) means "steps" or "the path one has walked". In Japanese elementary schools it is also the traditional name of the report booklet in which a teacher records each child's growth over the year — not a surveillance file, but a careful, personal record kept by someone who is responsible for the child.

Ayumi takes that stance toward the people who use your service: follow each visitor's steps honestly and transparently, keep the record inside your own house, and use it only to offer a better experience. This is why the client API says `record`, not "track".

### 1.4 Design principles

| ID | Principle |
|---|---|
| P1 | **Operator-controlled egress.** Analytics stay within the operator’s account. Clients contact only the configured Ayumi endpoint. With single sign-on configured, the API contacts the named issuer (`SEC-27`). With push notifications, the push worker talks to Firebase Cloud Messaging for the one Firebase project the operator named and, where the cloud needs it, to Google's token exchange and the service account credentials service (`SEC-80`). With email enabled, the worker passes the sender, recipient, subject and body to the configured delivery service (§12.6). With export enabled, a scheduled worker writes files of pseudonymized events to an object store in the operator's own account (§11.7); nothing is sent to another account. |
| P2 | **Privacy by default.** Collect the minimum, pseudonymize identifiers, never store IP addresses or raw user-agent strings, honor opt-out signals. |
| P3 | **Secure by default.** The safest configuration is the default configuration; weakening it requires an explicit setting. |
| P4 | **Pay for what you use.** No always-on compute and no stored state that grows without a bound the operator controls. The few optional components that carry a fixed fee are named per cloud (§19) and can be switched off. |
| P5 | **Own the client.** Client code is small enough to audit in one sitting and ships as one file per platform. |
| P6 | **Deterministic and testable.** Domain logic is pure, cloud-agnostic TypeScript that takes time, randomness and keys as arguments; infrastructure is reached only through ports. |
| P7 | **Human in the loop.** Anything that changes what visitors see, or rewrites source code, is previewed and approved by a person. |

### 1.5 Exclusions in version 1

Version 1 deliberately leaves out everything that conflicts with a principle above. Implementers **MUST NOT** add these implicitly.

- SMS and web push (P1). Push notifications to apps are available through Firebase Cloud Messaging only and only while the operator configures it (§7.12–§7.15): no other push provider, no direct connection to APNs, no Apple key handled by Ayumi, no service-account key, and no profile values in a notification.
- Forwarding of data out of the account: outbound webhooks and exports to other services or accounts (P1). The optional export of §11.7 writes files only to an object store in the operator's own account, from which the operator's own tools read; Ayumi never loads them into another service. The database belongs to the operator, who can read or export it with the cloud's own tools. What the operator's own backend can do is ask: which segments a person belongs to is answered on request (§12.5), and nothing is sent unasked.
- Export of events received before export was enabled, of aggregates and of profile properties, and in any format other than gzip-compressed newline-delimited JSON (§11.7).
- Operator-supplied script or form fields in messages, and any editing of the host page's own content (P3).
- Unbounded pattern matching: no regular expressions in any rule; glob matching is provided instead (P3).
- Identity beyond one site or app: no fingerprinting, no cross-site identifiers (P2).
- Automatic changes to what visitors see without a person approving them, such as self-adjusting traffic allocation (P7).
- Template variables inside link targets, custom operator roles, customer-managed encryption keys and rotation of the master secret.
- External identity providers beyond one OpenID Connect issuer per environment for operator sign-in (`SEC-27`): no SAML, no second issuer, no accounts created by the provider, no identities for visitors.

---

## 2. System overview

### 2.1 Components

| Component | Location | Responsibility |
|---|---|---|
| **Core** | `packages/core` | Domain model and validation schemas, rule engine, experiment allocation, profile reducers, HTML / CSS sanitizer, template rendering, surface rendering, pseudonymization, tokens, statistics, permission catalogue. Pure TypeScript for Node.js and browsers. |
| **API** | `packages/api` | HTTP backend: public ingestion and decision endpoints, push device registration, server-to-server ingestion, admin API; and the **push worker**, a second entry point without a public address that sends push notifications on a timer (§7.14); and the **export worker**, a third entry point without a public address that writes export files once an hour (§11.7). Hexagonal: use cases depend on ports; storage drivers for memory, SQLite, DynamoDB, Firestore and Cosmos DB; object-store drivers for memory, a local directory, S3, Cloud Storage and Blob Storage (§15.5); one push gateway driver for FCM (§7.14). |
| **Admin console** | `packages/admin` | Single-page application for operators. |
| **CLI** | `packages/cli` | `ayumi-cx init` (environment setup) and `ayumi-cx migrate` (migration of existing instrumentation). |
| **Clients** | `packages/clients/{web,ios,android,flutter}` | Single-file clients. |
| **Infrastructure** | `infra/{aws,gcp,azure}` | Terraform modules, one isolated stack per environment. |

### 2.2 Runtime topology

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

- When an edge is deployed it is the only public entry point, and the API rejects requests that did not pass through it (`SEC-40`).
- The admin console and the API share one origin, so the admin API never needs cross-origin access.
- Static files are served from private object storage behind the edge (AWS) or by the API process itself from `AYUMI_STATIC_DIR` (GCP, Azure, local).
- Uploaded images (§8.8) are kept in a separate private object store and served under `/images/` on the same origin: by the edge straight from the store (AWS), or by the API process through the object-store port (GCP, Azure, local).
- The *local* topology is a single Node.js process with SQLite or in-memory storage.
- **Push** (optional, §7.12–§7.15). While push is configured, the cloud's own scheduler starts the push worker every `AYUMI_PUSH_TICK_MINUTES` minutes: EventBridge Scheduler invokes a second Lambda function (AWS), Cloud Scheduler calls a second, private Cloud Run service (GCP), a scheduled Container Apps job runs (Azure); in the *local* topology the server process runs it on a timer. The worker reads the document database and sends to `fcm.googleapis.com`; on AWS and Azure it first exchanges its own cloud identity for a short-lived Google access token at `sts.googleapis.com`. The worker has no public entry point on any cloud. FCM delivers to iOS devices through APNs with the Apple key the app team registered in Firebase.
- **Export** (optional, §11.7). While export is enabled, the cloud's own scheduler starts the export worker at minute 15 of every hour: EventBridge Scheduler invokes a third Lambda function (AWS), Cloud Scheduler runs a Cloud Run job (GCP), a scheduled Container Apps job runs (Azure); in the *local* topology the operator runs it with `--once`. The worker reads the export documents of the database and writes files to the export store of the same account. It reads no secret and has no public entry point.

### 2.3 Trust boundaries

| Actor | Trust | Credential |
|---|---|---|
| Visitor device | Untrusted. Everything it sends is validated and treated as data. | Public *client key* (identifies the environment and platform; not a secret). |
| Application backend | Semi-trusted automation of the operator. | Secret *API key* with explicit scopes; the *identity secret* for signing identity proofs. |
| Operator (human) | Authenticated and authorized per role; actions are audited. Message content written by an operator is still sanitized. | Password, or single sign-on through the environment's OpenID Connect issuer (`SEC-27`), + second factor, server-side session. |
| Identity provider (optional) | Trusted only for the verified e-mail address of the person in one signed ID token; never for creating accounts, roles or the second factor. | Client id and client secret of the environment, issued by the provider. |
| Firebase Cloud Messaging (optional) | Trusted to deliver what it is given and to report per message whether it accepted it; never given profile data. Receives the device token, the notification text, the open token and the link (`PRIV-15`). | No stored credential: a short-lived access token of the push worker's identity (`SEC-83`). |
| Cloud account | Trusted computing base. | IAM roles with least privilege. |

### 2.4 Vocabulary

| Term | Meaning |
|---|---|
| **Environment** | One isolated deployment (for example `dev`, `stg`, `prod`). Environments never share data. Each has a **kind**: `production`, `staging`, `test` or `development`. |
| **Visitor** | A browser profile or app installation, identified by a random `visitorId` generated on the device. |
| **Profile** | The server-side record of what Ayumi knows about a visitor or an identified user. |
| **Profile property** | A named value on a profile, set by the embedding application or its backend. |
| **Session** | A period of activity; a new session starts after 30 minutes of inactivity. |
| **Event** | A timestamped fact about behavior. Applications *record* events. |
| **Location** | Where the visitor currently is: a page (web) or a screen (apps). |
| **Segment** | A named, reusable rule that a profile either matches or does not. |
| **Campaign** | A unit of engagement: who should see a message, when, how often and what it looks like. |
| **Definition** | Everything about a campaign that affects delivery. The **working copy** is what operators edit; the **live snapshot** is the copy frozen at publication and the only thing ever delivered. |
| **Variant** | One version of a campaign's content, with a share of traffic. |
| **Holdout** | The share of eligible traffic that is deliberately shown nothing, used as the baseline for measuring effect. |
| **Arm** | Either a variant or the holdout. |
| **Trigger** | The client-side moment at which an eligible message is shown. |
| **Exposure** | The moment a profile enters an arm (trigger fired). An **impression** is an exposure whose variant was actually rendered. |
| **Goal** | The event that counts as success for a campaign. |
| **Surface** | The isolated container in which a message is rendered. |
| **Operator** | A person who signs in to the admin console. |
| **Push device** | One app installation (one visitor on `ios` or `android`) registered with the FCM token its app received (§7.12). |
| **Push campaign** | A notification text, its audience and its time, approved like a campaign and sent once to the push devices of its audience (§7.12). |
| **Send** | The one delivery run of an approved push campaign, done by the push worker in slices (§7.14). |

**Naming.** The wire format and the client API use Ayumi's own names (`clientKey`, `record`, `setUser`, `setProfile`, `user_link`, `profile_set`, `location`, `clientTime`, `device`). They are part of the `/v1` contract and are not aliases of any other system's names. Words that are ordinary English in this field (*event*, *session*, *page*, *screen*, *segment*, *campaign*) are used in their plain meaning.

### 2.5 Technology baseline

| Area | Choice |
|---|---|
| Language and runtime | TypeScript (strict) on Node.js 24; ES modules. |
| Workspace | pnpm workspaces with Turborepo. |
| Validation | zod. Every schema and every request / response type of §12 is defined once in Core and imported by the API, the console and the CLI. |
| Core runtime dependencies | zod and parse5 only. |
| API | Hono. Entry points: `src/entry/node.ts` (Node.js server for containers and local use) and `src/entry/lambda.ts` (AWS Lambda behind an API Gateway HTTP API). |
| Console | React, Vite, Tailwind CSS. |
| CLI | `@clack/prompts`, `@babel/parser`, parse5. |
| Tests | Vitest; XCTest, JUnit and `flutter_test` for the native clients; Playwright for end-to-end tests. |
| Infrastructure | Terraform 1.11 or newer. |

Any further runtime dependency **MUST** be justified against `SEC-60`–`SEC-62`.

---

## 3. Conventions

### 3.1 Encoding, time and identifiers

- All payloads are JSON in UTF-8. Timestamps are ISO-8601 in UTC with millisecond precision, formatted exactly as `yyyy-MM-ddTHH:mm:ss.SSSZ` with ASCII digits in the Gregorian calendar, e.g. `2026-12-01T09:30:00.000Z`.
- A *calendar day* is always evaluated in the environment's reporting time zone (`AYUMI_TIMEZONE`, an IANA name) and written as `yyyymmdd`.
- Client-generated identifiers (`visitorId`, `sessionId`, event `id`) are generated by the clients as random UUID version 4 strings in lower case; the API accepts any value that matches `^[a-z0-9-]{16,64}$` and **MUST** reject every other value.
- Server-generated identifiers are `<prefix>_<ulid>` where `<ulid>` is a 26-character lower-case Crockford base32 ULID. Prefixes: `cmp` campaign, `var` variant, `seg` segment, `opr` operator, `key` API key, `ses` operator session, `aud` audit entry, `pk` passkey, `psh` push campaign, `tst` push test send.
- A **profile id** is `v:<visitorId>` for an anonymous profile and `u:<userKey>` for an identified profile, where `userKey` is the pseudonym of the application's user id (§5.2).
- Hashes are lower-case hexadecimal unless stated otherwise. `base64url` is unpadded.
- **Canonical JSON** means RFC 8785 (JCS). **FNV-1a** means the 32-bit variant over UTF-8 bytes.

### 3.2 Scalars, properties and limits

```ts
type Scalar = string | number | boolean
type Properties = Record<string, Scalar>                // event properties
type ProfileInput = Record<string, Scalar>              // profile properties as an application sends them
type ProfileValue = Scalar | { hashed: string }         // { hashed } is a pseudonymized value (PRIV-04): 'k1.' + 43 base64url characters (§5.2)
type ProfileProperties = Record<string, ProfileValue>   // profile properties as the server stores them
```

| Limit | Value |
|---|---|
| Property key | `^[A-Za-z_][A-Za-z0-9_]{0,63}$` |
| Properties per event | ≤ 32 |
| Event property string | ≤ 1024 UTF-16 code units |
| Profile properties per profile | ≤ 50 |
| Profile property string | ≤ 256 UTF-16 code units |
| Number | finite IEEE-754 double; integers **MUST** satisfy \|n\| ≤ 2^53 − 1 |
| Custom event name | `^[A-Za-z][A-Za-z0-9_.:-]{0,63}$`, **MUST NOT** start with `ayumi` (ASCII case-insensitive, reserved) |
| User id | 1–256 UTF-16 code units after trimming, no control characters |
| URL | ≤ 2048 UTF-16 code units, scheme `http` or `https` |
| Page title | ≤ 256 UTF-16 code units (clients truncate) |
| Screen name | 1–128 UTF-16 code units, no control characters (clients truncate) |
| Events per request | public ≤ 50 (clients send ≤ 20; a decision request may carry none) · server ≤ 100, of which ≤ 50 for one subject |
| Segment match request | 1–10 distinct segment ids · 1–100 subjects |
| Request body | public and server-to-server endpoints 256 KiB · admin 1 MiB · campaign create / update, import and image upload 4 MiB |
| Uploaded image | PNG, JPEG, GIF or WebP · ≤ 2 MiB (2,097,152 bytes) · each side 1–4,096 pixels · width × height ≤ 8,388,608 pixels · display name 1–120 UTF-16 code units after trimming, no control characters |
| Uploaded images per environment | ≤ 500 images · total size ≤ `AYUMI_IMAGE_TOTAL_MB` MiB (default 100, at most 1000; 0 turns upload off) |

Rules that every implementation applies identically (the conformance vectors of §14.8 are the executable definition):

- Patterns are full-string ASCII matches. Case folding, where specified, is ASCII-only.
- Lengths are counted in UTF-16 code units. Truncation never ends on a high surrogate. Control characters are U+0000–U+001F and U+007F–U+009F.
- `null` property values are treated as absent, whatever their key; the key of a `null` value is not checked. A non-finite number, a nested object or an array makes the value invalid.
- Numbers compare as IEEE-754 doubles whatever their integer or floating representation; a boolean is never a number; strings are compared and searched as UTF-16 code unit sequences without normalization.
- Maps with dynamic keys are built without a prototype and looked up by own property only. The keys `__proto__`, `prototype` and `constructor` are rejected (`SEC-54`).
- Accepted native types in app clients — Swift: `String`, `Bool`, `Int`, `Double`; Kotlin: `String`, `Boolean`, `Int`, `Long`, `Double`; Dart: `String`, `bool`, `int`, `double`.

### 3.3 Platforms

```ts
type Platform = 'web' | 'ios' | 'android'
type Client = Platform | 'flutter'
type DeviceType = 'mobile' | 'tablet' | 'desktop'
```

A `Platform` is where a visitor runs: a browser, or an app on iOS or Android. Events, profiles, targeting, rules, client keys and the installation status record platforms. A `Client` is one of the single-file clients of §14. The Flutter client is not a platform: it runs on iOS or Android, sends the platform it runs on and uses that platform's client key (§14.7).

Events ingested from a backend are stored with platform `server`, which is not a `Platform` and never appears in targeting.

---

## 4. Behavioral measurement

### 4.1 Events

Event types are a closed set. Application-defined behavior uses `type: "custom"` with a `name`.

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

| Type | Emitted by | Meaning |
|---|---|---|
| `session_start` | all clients, automatic | First event of a new session. |
| `page_view` / `page_leave` | web, automatic | A page became / stopped being the current page. `dwellMs` (integer 0–86,400,000) counts only time the document was visible; `maxScrollPercent` is an integer 0–100. |
| `screen_view` / `screen_leave` | apps, automatic or explicit | A screen became / stopped being the current screen. |
| `app_foreground` / `app_background` | apps, automatic | Application lifecycle. |
| `user_link` | all, explicit (`setUser`) | Links the visitor to an application user (§5.3). |
| `profile_set` | all, explicit (`setProfile`) | Sets profile properties. |
| `custom` | all, explicit (`record`) | Application-defined behavior. |
| `campaign_exposure` | all, automatic | The trigger fired for the holdout arm, or for a variant that was not shown: it could not be rendered, or its position was occupied (`renderError`). |
| `campaign_impression` | all, automatic | A variant was rendered. Counts as an exposure and an impression. |
| `campaign_click` | all, automatic | The visitor activated a link or a click target. `label` (≤ 64 code units) is the element's `data-ayumi-label`. |
| `campaign_dismiss` | all, automatic | The message was closed: `user` (close control, Escape, back, backdrop) or `navigation` (the location changed). |
| `push_open` | apps, explicit (`pushOpened`) | The person opened a push notification; `token` is the open token from its data (§7.15). For sessions it counts like `custom` (§4.6). |

Every event carries the `sessionId` of the session it was created in, so a batch may span sessions. `proof` is at most 512 and `token` at most 1024 UTF-16 code units; a longer value makes the event invalid (`invalid_event`). A proof whose expiry has more than 12 digits is invalid (`invalid_proof`). A `title` or `referrer` that fails validation is omitted by clients and dropped (not rejected) by the server.

### 4.2 Request envelope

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

- Unknown envelope and event fields are ignored on the public endpoints (forward compatibility). The admin API rejects unknown fields.
- An invalid `device` field is treated as absent; it never fails the request.
- A `previewCode` that is not 10 characters of the alphabet of §7.10 makes the envelope invalid (`400 validation_failed`).
- `events` holds 1–50 events on `/v1/events` and 0–50 on `/v1/decide`.

Derivation of `device` (clients omit a value that does not fit its limit):

| Field | Web | iOS | Android | Flutter |
|---|---|---|---|---|
| `locale` | `navigator.language` | `Locale.preferredLanguages.first` | `Locale.getDefault().toLanguageTag()` | `Platform.localeName` with `_` → `-`, cut at `.` or `@` |
| `timezone` | `Intl.DateTimeFormat().resolvedOptions().timeZone` | `TimeZone.current.identifier` | `TimeZone.getDefault().id` | configuration option, else omitted |
| `appVersion` | init option | `CFBundleShortVersionString` | `PackageInfo.versionName` | configuration option |
| `osVersion` | omitted | `UIDevice.current.systemVersion` | `Build.VERSION.RELEASE` | omitted |
| `deviceType` | `tablet` if the user agent contains `iPad` or `Tablet`, or contains `Macintosh` while `maxTouchPoints > 1`; else `mobile` if it contains `Mobi`; else `desktop` | `tablet` when the idiom is pad, else `mobile` | `tablet` when `smallestScreenWidthDp ≥ 600`, else `mobile` | `tablet` when the shortest logical side ≥ 600, else `mobile` |

### 4.3 Time handling

- The server corrects client clocks: `occurredAt = event.timestamp + (serverNow − clientTime)`. Server-ingested events use `occurredAt = timestamp`.
- An event whose `occurredAt` is more than 7 days in the past or more than 5 minutes in the future is rejected with reason `timestamp_out_of_range`.
- Clients **MUST** drop queued events older than 7 days instead of sending them.

### 4.4 Ingestion protocol and guarantees

The API first **prepares** the events of a request: schema checks, time correction (§4.3), hygiene and pseudonymization (§4.5, §5.5) and the verification of identity proofs and decision tokens. Preparation rejects events and writes nothing. The API then processes the prepared events of one subject (a visitor, or a user addressed by server ingestion) in this order. The storage port has no transactions; the order is what provides the guarantees.

1. **Resolve** the profile: read `PROFILE#v:<visitorId>`; follow a link (§5.3), completing a pending merge first.
2. **Reduce.** A pure, synchronous Core reducer takes the profile and the prepared events and returns the new profile, the events to store and the aggregate counter deltas (§11.1). An event that is already in the profile's idempotency ring (§5.1) is reported as accepted and otherwise skipped.
3. **Store events** with one `batchPut`. The key of an event is derived only from its client timestamp and id (§15.2), so a retry overwrites the same documents. With export enabled (§11.7), the same `batchPut` also writes the export buffer documents of the piece.
4. **Commit** the profile with a conditional `put` (`ifVersion`, or `ifAbsent` for a new profile). On `ConditionFailedError` restart from step 1; after 5 attempts answer `503 unavailable`.
5. **Increment** the aggregate counters, one `increment` per counter document with the deltas of the whole request coalesced, then write the live feed and installation status when their budgets allow (§11.3, §11.5).

**Batches that contain `user_link`.** The reducer never changes which profile it works on. The API cuts the prepared events before each accepted `user_link` whose target differs from the profile the visitor currently resolves to, and processes the pieces in order, each with steps 1–4. Before a piece that starts with such a `user_link` the API runs the protocol of §5.3, so the earlier events are already committed to the anonymous profile and are part of what is merged; the reducer then applies the `user_link` to the identified profile like any other event (its properties, its entry in the ring, one stored event). A rejected `user_link` does not cut. Step 5 runs once, after the last piece, with the deltas of all pieces. A failure in a later piece leaves the earlier pieces committed; the retry skips them by event id, so step 5 runs for the committed pieces before the `503` is returned. The same holds for the subjects of a server-ingestion request.

Guarantees:

- The event `id` is the idempotency key. Profile state (counters used by rules, campaign state) is **exactly-once** with respect to event ids within the retry horizon of 64 events per profile.
- An event that changed a profile is always in the event store.
- Aggregate counters are **at-most-once**: they are never double-counted, and may under-count when a process stops between steps 4 and 5. The console labels aggregate numbers as "approximate".
- `POST /v1/decide` runs steps 1–5 for the events of its own request before deciding (read-your-writes).
- A server-ingestion request that addresses several subjects runs the sequence once per subject; a storage failure fails the whole request with `503`, which is safe to retry.

Per-request storage budget for one visitor whose profile is not being merged, whose events fall on at most two calendar days and register no event name (§11.1), with a warm decision cache (asserted by tests): at most 2 reads; one event batch (with export enabled, the batch also holds the piece's export buffer documents: usually one, never more than the piece's stored events); one profile write; at most 2 + 3 × (number of campaign arms touched) counter increments — one daily document per calendar day, and up to two per-day documents and one per-revision document for each arm; one feed batch; and one installation-status write.

### 4.5 URL hygiene (`PRIV-06`)

Implemented by the web client before a URL is sent and by the server before it is stored. Both use the WHATWG URL parser; the result is the parser's serialization with these steps applied:

1. Reject unless the scheme is `http` or `https` (a page with another scheme is not measured).
2. Clear the username and password.
3. Remove the fragment.
4. Split the raw query (without `?`) on `&`. A pair's name is the text before its first `=`, percent-decoded with `+` left literal (a name that cannot be decoded matches nothing). Keep the raw pair only when its name equals an allow-list entry (case-sensitive; default `utm_source, utm_medium, utm_campaign, utm_term, utm_content`). Join the kept pairs with `&` in their original order; omit `?` when none remain.
5. In the path, replace a segment with `~` when it looks like a secret or an identifier: 32 or more hexadecimal characters; a UUID (groups of 8, 4, 4, 4 and 12 hexadecimal characters joined by hyphens, ASCII case-insensitive); or 24 or more characters of `[A-Za-z0-9_-]` containing at least one lower-case letter, one upper-case letter and one digit. A page whose path carries such an identifier can therefore be targeted by its prefix but not individually.
6. If the result exceeds 2048 code units drop the query; if it is still longer the event is discarded locally.

`referrer` is reduced to origin plus path (steps 1, 2, 5) and omitted when it is not `http` / `https`. The stored `path` is the serialized pathname after step 5; clients do not send it. The server additionally applies the operator's path patterns (`AYUMI_URL_PATH_REDACT`, glob patterns whose matching paths are stored as the pattern itself), to `path` and to the path inside the stored `url` and `referrer`; written into a URL, the pattern gets a leading `/` and its `?` and `#` are percent-encoded.

### 4.6 Sessions

A client starts a new session (new `sessionId`, `session_start`) when it records an event and the newest earlier event was created 30 minutes ago or longer, after `reset()`, and on first launch. The session id and the creation time of the newest event persist across page loads and app restarts. `page_leave`, `screen_leave`, `app_background` and `campaign_*` events never start a session; they keep the session of their location. When a location is still current after the timeout and the page becomes visible / the app returns to the foreground, or the application records an event, the client ends that location (its leave event stays in the old session), starts a new session and emits a fresh view event with a new decision.

### 4.7 Consent and opt-out (`PRIV-08`)

A client persists `consent ∈ { unset, granted, denied }` and computes

```
allowed = consent == granted || (consent == unset && !requireConsent && !globalPrivacyControl)
```

where `globalPrivacyControl` is `navigator.globalPrivacyControl === true` on the web and `false` elsewhere.

- While not `allowed` the client makes no request and persists nothing except the consent value itself: no visitor id, no session, no queue; what an earlier allowed run stored is deleted without being sent. Armed and visible messages are removed without events.
- `optOut()` stores `denied`, deletes the queue, the session, preview state and the visitor id, and makes in-flight responses stale.
- **Push registration.** An app client registers a push token only while `allowed`. When `optOut()` is called while a registration is stored, the client keeps one pending removal — the visitor id and the platform, nothing else — sends `POST /v1/push/devices` with `token: null` for it (at once, or at a later start when that fails) and then deletes it; a pending removal older than 7 days is deleted unsent. This is the only request a client makes while not `allowed`, because it only asks the server to delete. `reset()` keeps the token; the next registration moves it to the new visitor (§7.12).
- `optIn()` stores `granted`. Only when the client was not `allowed` before the call and a location is current does it start a session, emit its view event (web: with the original `document.referrer`) and request a decision.
- `reset()` keeps the consent value, emits the leave event of the current location under the old visitor and session, removes visible messages without events, disarms triggers, makes in-flight responses stale, creates a new visitor and session and re-emits the current location with a new decision. Events that are already queued stay queued and are delivered under the visitor id they were created with (§14.2), so nothing recorded for one person is ever sent under the next person's id. Applications **SHOULD** call it on logout.
- A **stale** response has its `messages` ignored; the events of its batch are still acknowledged.
- Entering preview mode while not `allowed` logs one console warning, in every build.

---

## 5. Profiles and identity

### 5.1 Profile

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

- The **event key** of an event is its `type`, or `custom:<name>` for custom events.
- The **ring key** of an event is the first 12 characters of `base64url(SHA-256(id))`. A hash instead of a prefix means that ids with a common beginning, which backends often generate, never collide, while the ring stays small.
- On every write, day buckets before the window of today and the previous 29 calendar days are pruned; a merge, which has no request day, keeps the buckets of the 31 days that end at the newest `lastDay`. `days` holds at most 31 buckets. Buckets and timestamps are derived from `occurredAt`.
- When a profile would exceed 50 counters, the counter with the oldest `lastDay` that is **not referenced** by the live set (the rules, segment rules and goals of live snapshots, §9.2) is evicted. The live set may reference at most 40 distinct event keys (`409 limit_exceeded` on publication), so the counters that delivery depends on are never evicted. The rule builder tells operators that history for a newly referenced event may be incomplete for very active profiles.
- When a profile would exceed 50 campaign states, the state with the oldest `lastExposureAt` is evicted.
- When `pushOpens` would exceed 50 entries, the entry with the oldest time is evicted.
- `firstSeenAt` and `lastSeenAt` are the earliest and the latest `occurredAt` applied. A `session_start` that is not older than `lastSeenAt` sets `previousSeenAt` to it; the first events of a new profile set none.
- The devices linked to an identified profile are separate records (§15.2), so their number is not bounded by the profile document.

### 5.2 Pseudonymization (`PRIV-03`, `PRIV-04`)

- The application's user id is never stored. `userKey = "k1." + base64url(HMAC-SHA-256(K_user, userId))` with `userId` trimmed.
- A pseudonymized property value is `{ hashed: "k1." + base64url(HMAC-SHA-256(K_property, key + "\n" + text)) }` where `text` is the string itself, or the canonical JSON of a number or boolean.
- `K_user` and `K_property` are derived keys (§16.7). `k1` identifies the derivation and is fixed in version 1.

### 5.3 Identity resolution

1. Events from a visitor without a link are applied to the anonymous profile `v:<visitorId>`.
2. A `user_link` event is accepted when it carries a valid identity proof (§5.4), when identity verification is `unverified`, or when it arrives through server ingestion. Otherwise it is rejected with reason `invalid_proof` and changes nothing.
3. An accepted `user_link` for an anonymous visitor **merges** that profile into `u:<userKey>` with this protocol, which every resolver completes when it finds a `pending` snapshot:
   1. Replace `PROFILE#v:<visitorId>` with `{ kind: 'link', linkedTo: 'u:<userKey>', pending: <the anonymous profile> }` (conditional on the version read). A visitor without a profile first gets its device record (step 2, with `merged: false`) and then the link with `ifAbsent` and without `pending`, because without a `pending` snapshot no later resolver would write the device record.
   2. Write the device record `PROFILE#u:<userKey>` / `V#<visitorId>` with `{ visitorId, linkedAt, merged }`, where `merged` says whether an anonymous profile was merged. It is written before the merge, so that erasure can always find a device whose data may already be part of the user's profile.
   3. Read `u:<userKey>` (create it when absent). Unless there is no `pending` or `mergedVisitors` already contains the visitor, merge `pending` into it with the table below, add the visitor to `mergedVisitors` and commit with a conditional `put`.
   4. Rewrite the link without `pending`.
4. Linking is one-way. If a linked visitor is linked to a different user, a device record with `merged: false` is written for the new user, then the link is re-pointed, and no data is moved. The device record of the earlier user is kept, because that visitor's event partition still holds the earlier user's events.
5. Server-ingested events address a subject by exactly one of `visitorId` or `userId`.
6. A link document and the device record of the same visitor expire with the profile retention period; both are rewritten when the link is resolved with less than `retention − 30 days` of life left. A link whose target profile no longer exists is deleted, and the visitor is treated as new.

| Field | Merge result |
|---|---|
| `properties` | The identified profile's values win; the anonymous profile fills missing keys; then the properties carried by the event are applied. |
| `serverKeys` | The identified profile's, plus every key of the anonymous profile's `serverKeys` whose property was copied by the merge. |
| `previousSeenAt` | The identified profile's (the anonymous profile's when the identified profile is new). |
| `firstSeenAt` / `lastSeenAt` | Minimum / maximum. |
| `sessionCount` | Sum. |
| `platforms` | Union. |
| `counters` | Per key: `total` and day buckets summed, `lastDay` maximum; then bounded as in §5.1. |
| `campaigns` | Per campaign — lifetime fields: `impressions`, `clicks`, `dismissals` summed, `converted` OR-ed, `lastCadenceAt` maximum, session and day cadence fields from the side with the later `lastCadenceAt`. Revision fields: the higher `revision` wins; on equal revisions the identified profile's `arm` wins, `exposedAt` is the minimum, `lastExposureAt` and `lastTokenIat` the maximum, `clicked` OR-ed, `convertedAt` the earliest. |
| `recentEventIds` | Union of at most 64 keys, taken alternately from the newest end of each ring, the anonymous profile's first (ring entries carry no time). |
| `pushOpens` | Union; for a key on both sides the earlier time; then bounded as in §5.1. |

### 5.4 Identity proof (`SEC-33`)

Identity verification is `required` by default. The application's backend issues a proof for the signed-in user and hands it to the client, which passes it to `setUser`.

```
expiry = epoch seconds, at most 24 hours ahead
proof  = "v1." + expiry + "." + base64url(HMAC-SHA-256(identitySecret,
           "ayumi:identity:v1\n" + environment + "\n" + userId + "\n" + expiry + "\n" + binding))
```

- `environment` is `AYUMI_ENV`, and `binding` is either the empty string or the `visitorId` the proof is restricted to.
- A proof is computed by the application's own backend, in whatever language it uses, so every byte is fixed here. The HMAC key is the **decoded bytes** of the identity secret (standard base64 with padding, RFC 4648 §4), never its text. The message is UTF-8. `expiry` is written in decimal without leading zeros. `userId` is used after removing leading and trailing white space as ECMAScript `String.prototype.trim` defines it; a backend **SHOULD** sign an id that needs no trimming.
- Test vector, used by Core's tests and the README: secret `AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=`, environment `prod`, user id `user-123`, expiry `1800000000`. With an empty binding the proof is `v1.1800000000.LinTWKhg-W81Mw4ka5FYGUzTS0mnd9IXqdVND0BO8Ro`; with the binding `3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60` it is `v1.1800000000.wo8eN52QWHUKOGtHk3wEC7HCPrtK3epXVa2LfzCfQho`.
- The server accepts a proof whose expiry is in the future and no more than 24 hours 5 minutes ahead, and whose MAC matches for `binding = ""` or `binding = envelope.visitorId` under the current or the previous identity secret. Comparison is constant-time.
- `AYUMI_IDENTITY_VERIFICATION=unverified` disables the check. It **MUST** be set explicitly and lets any holder of the public client key read and change any user's profile; it is meant for development and for sites that never call `setUser`.
- Invariant, covered by tests: without a valid proof a client can never cause another profile's properties, counters or campaign state to influence a response it receives.

### 5.5 Personal data in properties

- `PRIV-04` Profile property keys that denote direct identifiers are pseudonymized on ingestion and stored as `{ hashed }`. The built-in list, compared ASCII case-insensitively after removing `_` and `-`, is: `email, mail, emailaddress, phone, phonenumber, tel, mobile, name, firstname, lastname, fullname, username, nickname, address, street, zipcode, postalcode, postcode, birthday, birthdate, dateofbirth, dob, ssn, passport, ip, ipaddress`. `AYUMI_PII_KEYS` adds keys; `AYUMI_PII_PLAIN_KEYS` exempts keys the operator explicitly wants in clear text (for example `first_name` for a greeting). Added keys are compared like the built-in list; an exemption applies only to a key written exactly as listed.
- Event properties whose key is in that list are dropped; the event is accepted and the response lists a warning with reason `pii_property`.
- `PRIV-05` In every remaining string (event properties, profile properties, page title, screen name) the server replaces:
  - **e-mail addresses** — 1–64 characters of `[A-Za-z0-9._%+-]`, `@`, then labels of 1–63 characters of `[A-Za-z0-9-]` separated by `.`, with at least one `.` and a final label of 2–24 letters — with `[redacted:email]`;
  - **payment-card numbers** — 13–19 digits, optionally separated by single spaces or hyphens, not adjacent to another digit, passing the Luhn check — with `[redacted:card]`.

  Matches are found leftmost-longest. An e-mail address needs no boundary: of a longer local part the last 64 characters are replaced, and a final label followed by further characters matches on its leading 2–24 letters. Of overlapping digit runs, the longest that passes the Luhn check is replaced.

  In URLs the check runs on the percent-decoded text of each path segment and each kept query value (a query value is checked also with `+` read as a space); a segment or value that contains a match is replaced as a whole by `[redacted:email]` when it contains an e-mail address, otherwise by `[redacted:card]`. When the result exceeds 2048 code units the query is dropped; an event whose page URL is still longer is rejected with `invalid_event`. The scanners are linear-time and hand-written (`SEC-52`). A replacement may make a string longer than its input limit (§3.2); a stored string is at most four times that limit and is truncated to it.
- **Server-owned properties.** A property set through server ingestion is recorded in `serverKeys`; client events cannot change or remove it (the key is skipped with warning `server_owned_property`). This lets a backend assert facts used for targeting.

### 5.6 Retention (`PRIV-07`)

- Events expire `AYUMI_EVENT_RETENTION_DAYS` (default 180) after `occurredAt`.
- A profile expires `AYUMI_PROFILE_RETENTION_DAYS` (default 395) after `lastSeenAt`. An anonymous profile that has had only one session expires 7 days after `lastSeenAt` instead, so one-off and fabricated visitors do not accumulate.
- Expiry is enforced by the database's native expiry (§15).

---

## 6. Rules and segments

### 6.1 Rule language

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

Bounds: group nesting depth ≤ 4, the root group counting as 1; ≤ 50 conditions and ≤ 100 groups (the root included) per rule; ≤ 50 children per group; `withinDays` and `last_event` values 1–30; `first_seen` / `last_seen` values 1–3650; `in` / `not_in` lists ≤ 50 operands.

### 6.2 Evaluation semantics

Evaluation is a pure function `evaluateRule(rule, profile, ctx)` with `ctx = { now, timezone, platform?, deviceType?, outsideVisit? }`. A rule outside the bounds of §6.1 or a time zone that is not a known IANA name is an evaluation error, never true or false; the campaign concerned is skipped (§9.2).

- A group with `op: 'and'` is true when all children are true (true when empty); `'or'` is true when any child is true (false when empty); `not` inverts the result.
- **Profile conditions.** A missing property makes every operator false except `not_exists`, `neq`, `not_in` and `not_contains`, which are true.
  - `eq` / `neq` compare without coercion: values of different types are not equal.
  - `gt`, `gte`, `lt`, `lte` require both sides to be numbers, otherwise false.
  - `contains`, `not_contains`, `starts_with`, `ends_with` require both sides to be strings and are case-sensitive.
  - For a pseudonymized property only `eq`, `neq`, `in`, `not_in`, `exists` and `not_exists` are meaningful; operands are `{ hashed }` values compared for equality. Other operators are false.
- **Operand pseudonymization.** When a rule is saved and a profile condition targets a pseudonymized key, the API replaces each plain operand with `{ hashed }`. Raw personal values are never stored in rules and are never returned.
- **`event_count`** compares the profile's counter for the selector's event key: the lifetime `total`, or the sum of the day buckets for today and the previous `withinDays − 1` calendar days.
- **`last_event`** `within_days n` is true when a day bucket with a non-zero count exists within today and the previous `n − 1` days.
- **`first_seen`** `within_days n` is true when `firstSeenAt` is less than `n × 24 h` before `now`.
- **`last_seen`** is evaluated against `previousSeenAt` (the last activity before the current session), so "has not been here for n days" can match a returning visitor. When `previousSeenAt` is absent both operators are false. When `ctx.outsideVisit` is true — the evaluation is not part of a visit, as in a segment match request (§12.5) — it is evaluated against `lastSeenAt` instead, so a person who came back today no longer counts as away.
- **`identity`** matches the profile `kind`. **`platform`** is true when `ctx.platform` is in the list; without a request (for example in the profile inspector) it is true when any of `profile.platforms` is in the list.

### 6.3 Segments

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

- Membership is computed on demand from the profile; there are no stored membership lists.
- A published campaign is delivered with the segment rules **as they were when it was published** (§7.1). Editing a segment never changes a live campaign; the console shows which live campaigns still use an earlier rule.
- A segment cannot be deleted while a non-archived campaign's working copy references it (`409 segment_in_use`, with one detail `{ path: "campaigns", message: <campaign id> }` per such campaign).
- ≤ 200 segments per environment.

---

## 7. Campaigns

### 7.1 Model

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

- **Live snapshot.** Publishing freezes a copy of the definition together with the rules of every referenced segment. Delivery, attribution and reports read only this snapshot; the working copy has no effect on visitors until it is published again.
- **`definitionHash`** is the SHA-256 of the canonical JSON of `{ definition, segments }`, where `definition` contains every field of `Definition` with sanitized content and `segments` maps each segment id referenced by `targeting` to its current rule (`null` when the segment no longer exists). `name`, `description`, status and metadata are not part of it. It is recomputed from current data on every write and on `submit`, `approve` and `publish`.
- **Limits:** ≤ 500 non-archived campaigns per environment; a publication that would need a 101st experiment revision is refused; a stored campaign record (without content) ≤ 300 KiB (`409 limit_exceeded`).

### 7.2 Targeting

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

- A profile matches when: the request platform is listed; `audience` matches the profile kind; `deviceTypes` is absent or contains the request's device type (a request without a device type does not match a restricted campaign); the segment clause holds (`include` empty = no constraint; otherwise any / all of the included segments match; no excluded segment matches); `rule` is absent or true; and the location clause holds.
- Location clause: for `web` the `pages` lists are used with fields `url` (the hygienic URL of §4.5) or `path` (the pathname of that URL); for apps the `screens` lists with field `screen`. `include` empty = everywhere; otherwise at least one include rule matches; no exclude rule matches.
- `glob` supports `*` (any run of UTF-16 code units, including none) and `?` (exactly one UTF-16 code unit); everything else is literal. Matching is case-sensitive and **MUST** run in time linear in `len(pattern) × len(input)` (`SEC-52`).
- A segment that no longer exists produces the warning `segment_missing`. As an included segment it does not match; as an excluded segment it makes the whole targeting fail, because nobody can be known to be outside it.

### 7.3 Schedule

```ts
interface Schedule {
  startAt?: string
  endAt?: string
  weekly?: { timezone: string; windows: WeeklyWindow[] }  // ≤ 14 windows
}
interface WeeklyWindow { days: number[]; start: string; end: string }   // days 0 (Sunday)–6; 'HH:MM', end may be '24:00'; start < end
```

A campaign is in schedule when `startAt ≤ now < endAt` (absent bounds are open) and, if `weekly` is present, the local time in `weekly.timezone` falls inside at least one window on a listed day (`start ≤ local time < end`; a local time skipped by a daylight-saving change never matches, a repeated one matches both times). A window never crosses midnight; overnight ranges are expressed as two windows. Schedules are evaluated with server time only.

### 7.4 Trigger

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

Triggers are evaluated on the client. Property conditions are AND-ed and use these exact semantics on every platform:

| Operator | True when |
|---|---|
| `exists` | the property is present |
| `not_exists` | the property is absent |
| `eq` | present, same type as `value`, and equal |
| `neq` | absent, or different type, or not equal |
| `gt` `gte` `lt` `lte` | present, both numbers, and the comparison holds |
| `contains` | present, both strings, and the property contains `value` (case-sensitive; an empty `value` is contained in every string) |

A condition whose operator needs a `value` but has none is false (`neq`: true). The keys `__proto__`, `prototype` and `constructor` are always treated as absent (`SEC-54`). A campaign with a `scroll` trigger **MUST** target only the `web` platform. Clients ignore a message whose trigger type or operator they do not know, and a `dwell` trigger whose `seconds` is outside 1–3600.

### 7.5 Frequency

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

All present limits apply together and are checked by the server from the profile's campaign state when a decision is made. The per-session count is `sessionImpressions` when the state's `sessionId` equals the `sessionId` of the decision request, otherwise 0; `explain` (§12.4) evaluates it as a new session. Holdout exposures advance the same cadence counters as impressions, so both arms experience the same rhythm. Limits are best-effort under concurrency: the server never rejects a reported impression because of a limit. A `lastCadenceAt` in the future or that cannot be read counts as a reached `minIntervalSeconds` limit.

### 7.6 Coexistence, priority and positions

- A decision lists eligible campaigns by `priority` descending, then by `id` ascending, at most 10.
- When a trigger fires, every client applies this **gate**. It treats a variant and the holdout alike up to the point where a variant needs screen space, so the arms of an experiment stay comparable:
  1. If the message was already exposed or discarded at this location, stop.
  2. If the message is `exclusive` and an exclusive message is visible, or an exclusive message was already exposed at this location (as a variant or as the holdout), discard it for this location without any event.
  3. If the message is a variant and another message is visible at the same `position`, do not render it and emit `campaign_exposure` with `renderError: "occupied"`.
  4. Otherwise expose it: holdout → `campaign_exposure`; variant → render and `campaign_impression`, or `campaign_exposure` with `renderError` when rendering fails.
- A message is **exposed** at a location once rule 3 or 4 emitted an event for it. A variant is **visible** from the moment it passes rule 4 until it is removed, including the time an app host waits for `ready` (§8.6).
- `parallel` messages neither block nor are blocked by rule 2. Triggers that fire at the same moment are processed in the order of the response.
- System messages (§7.10) bypass the gate: they are always rendered, emit no events and never count as visible or exposed.

### 7.7 Variants, allocation and holdout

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

- The sum of all variant allocations **MUST** be ≤ 10000. The remainder is the **holdout**.
- **A modal message always has a way out that the frame owns.** When `backdrop` is true, `closeButton` or `dismissOnBackdrop` **MUST** be true (validation error otherwise). A close element inside the content may be added but is never the only exit, because content can be invisible or broken on a device nobody tested. In addition, Escape (web) and the system back action (the Android client) close the most recently shown modal message.
- **Assignment.** `bucket = uint32(first 4 bytes of HMAC-SHA-256(K_assign, campaignId + "\n" + experimentRevision + "\n" + profileId)) mod 10000`, the 4 bytes read big-endian and `experimentRevision` written in decimal. Variants occupy consecutive ranges in array order; the range after the last variant is the holdout. Because the key is secret, a visitor cannot choose an identifier that lands in a particular arm.
- A profile whose bucket falls in the range of a disabled variant is in no arm: nothing is shown and nothing is counted.
- **Stickiness.** Once a profile has an exposure recorded for an experiment revision, its `arm` is read from the profile and never recomputed for that revision. The arm recorded at the first exposure is the one in the verified decision token; a later token naming a different arm of the same revision is counted under the recorded arm.
- A campaign needs at least one enabled variant with allocation > 0 to be publishable.

### 7.8 Goal, attribution and experiment revisions

```ts
interface Goal {
  event: EventSelector
  window: 'session' | '1d' | '7d' | '30d'
}
```

- **Attribution.** An event matching the live snapshot's `goal.event` converts a profile once per experiment revision when the profile has a campaign state for that revision without `convertedAt` and its `lastExposureAt` is within the window before the event, with 60 seconds of tolerance for clock differences. For `session` the event's `sessionId` must equal `lastExposureSessionId`; for an event without a session (server ingestion) `session` means within 30 minutes after `lastExposureAt`. One event may convert several campaigns.
- Every campaign in the live set (§9.2) — `published`, `paused`, or back `in_review` after a pause — attributes conversions and applies campaign events (§7.11); only `published` campaigns are delivered. Server-ingested events can satisfy a goal; they never fire a trigger.
- **Experiment signature:** the canonical JSON of `{ goal, variants }`, where `goal` is the goal or `null` and `variants` is the ordered list of `[variantId, allocation, enabled]`. Variant names are not part of it; a publication that keeps the signature updates the arm names of the current revision. `experimentRevision` starts at 1 and is incremented when a publication's signature differs from the previous live snapshot's. Each increment closes the current `RevisionInfo` (`endedAt`) and appends a new one. Statistics and sticky assignments are scoped to a revision.

### 7.9 Lifecycle and approval

New campaigns are `draft`. Only `published` campaigns are delivered. Every write carries the `version` last read; a mismatch fails with `409 version_conflict`. Campaigns are never hard-deleted, so reports stay consistent.

| Status | Action | Approval `required` | Approval `off` | Permission |
|---|---|---|---|---|
| `draft`, `paused` | save | unchanged status | unchanged status | `campaign:write` |
| `in_review`, `published` | save | only `name` and `description` may change (any other change is `409 invalid_state`) | same | `campaign:write` |
| `draft`, `paused` | `submit` | `in_review` | `409 invalid_state` | `campaign:submit` |
| `in_review` | `withdraw` | back to `review.fromStatus` | same | the submitter, or `campaign:approve` |
| `in_review` | `approve` | `published` | `published` | `campaign:approve` |
| `in_review` | `reject` (with note) | back to `review.fromStatus` | same | `campaign:approve` |
| `draft`, `in_review` | `publish` | `409 approval_required` | `published` | `campaign:publish` |
| `paused` | `publish` | `published` if `definitionHash` equals the live snapshot's, else `409 approval_required` | `published` | `campaign:publish` |
| `published` | `pause` | `paused` | `paused` | `campaign:publish` |
| any but `archived` | `archive` | `archived` | `archived` | `campaign:archive` |
| any | `duplicate` | a new `draft` | a new `draft` | `campaign:write` |

Every other combination is `409 invalid_state`. `archived` is terminal. `withdraw` and `reject` return to `paused` when the campaign has a live snapshot and to `draft` otherwise, which equals `review.fromStatus` for every consistent record.

- **Checks before `submit`, `approve` and `publish`:** the definition is publishable (§7.7), every referenced segment exists, every uploaded image that the content names is stored (§8.8), the content has no template problem (§8.5), and the rules that depend on the targeted platforms hold (scroll trigger and relative links, in every variant whether enabled or not, are web-only). Failures are `400 validation_failed`. Template problems and a named image that is not stored also block a save; the other checks do not.
- **Two-person rule (`SEC-22`).** `approve` requires that the approver is not `review.submittedBy` and is not in `editors`; a violation is `409 self_approval`. This rule and the hash check below apply to `approve` in both approval modes. The recomputed `definitionHash` must equal `review.definitionHash`; otherwise `409 review_outdated`.
  - *What the rule rests on.* Only an owner can create, reset or re-enable an account that is able to approve, and the administrators who manage the remaining accounts cannot approve anything themselves (§10.2). One person can therefore defeat the rule only by holding the `owner` role: an owner is the root of trust of an environment.
  - *Detective control.* The audit entry of an `approve` carries `details.credentialsRelated = true` when the current credentials of the approver were issued by the submitter or an editor, or the reverse.
- **Single-approver rule.** While fewer than two operators with status `active` hold `campaign:approve`, that one operator may approve a submission they submitted or edited after recent authentication (`SEC-06`); approving somebody else's submission is an ordinary approval. The live snapshot is marked `solo`, the audit entry records it, and the console shows a standing notice that two-person approval is inactive.
- **Publication** stores the live snapshot, sets `LiveInfo`, clears `editors`, `review` and `lastRejection`, updates the revisions and invalidates the decision cache of the handling instance. Publishing a `paused` campaign whose `definitionHash` equals the live snapshot's is a resume: the snapshot, `LiveInfo` and the revisions stay as they are. Pausing stops delivery immediately on the handling instance and within 30 seconds elsewhere (§9.2).
- **Order of checks.** The first failing check answers: permission (`403 forbidden`), `version_conflict`, the table (`invalid_state`, `approval_required`), `self_approval`, `reauth_required`, `review_outdated`, `validation_failed`, `limit_exceeded`.

### 7.10 Preview

Preview shows the **working copy** of one variant on a device the operator controls, and only there.

1. The device enters *pairing mode*: on the web by opening any page of the site with the fragment `#ayumi_preview` or by the `preview` command; in apps by `preview(true)`. The client generates a random **preview code** of 10 characters from `ABCDEFGHJKMNPQRSTVWXYZ23456789`, keeps it for the tab / app session and sends it as `previewCode` with every decision request.
2. While the code is unbound, the decision response is a single system message that displays the code (`XXXXX-XXXXX`).
3. An operator with `campaign:preview` enters the code in the console: `POST /campaigns/:id/preview { variantId, code }` binds the code to that variant for 60 minutes.
4. While the code is bound, every decision for that device returns exactly that variant — sanitized, with trigger `immediate`, ignoring status, targeting, schedule and frequency — plus a system marker message that says the device is in preview mode. Saving the campaign and reloading the device shows the new content.
5. Closing a system message leaves pairing mode: the client deletes the preview code, removes every message and requests a new decision for the current location. Entering or leaving pairing mode through the `preview` command does the same, and in both cases the gate state of the current location (§7.6) starts empty. A change of location removes system messages without leaving pairing mode; the next decision returns them again.

- A code never travels in a link, so a preview cannot be sent to somebody else; the operator must be able to read the code on the device.
- Decision tokens issued for a preview carry a preview flag. Campaign events with such a token are stored with `preview: true`, do not change profile state and are excluded from all statistics (`PRIV-11`). Every other event of the device is processed normally.
- An unknown or expired code simply stays unbound. A `previewCode` that does not match the code format is `400 validation_failed`.
- When the bound campaign or variant is unknown, archived or cannot be read, or the variant needs a template variable that the profile lacks, the response holds the preview marker alone. The revision in a preview decision token is the live experiment revision, or 1 for a campaign never published.

### 7.11 Campaign state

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

A `campaign_*` event whose token fails §9.4 is rejected with `invalid_token` and is not stored. An event with a valid token is **applied** only when the token is not a preview token, names a campaign in the live set and carries the live `experimentRevision`. A valid event that is not applied is stored with `applied: false` (and `preview: true` for a preview token) and changes neither profile state nor aggregates. Timestamps and day keys only move forward.

| Event | Applied when | Profile state | Aggregates (for the recorded arm) |
|---|---|---|---|
| `campaign_impression` | the token's issue time is newer than `lastTokenIat` (or the revision is new) | start the revision fields on first exposure; `lastExposureAt`, `lastExposureSessionId`, `lastTokenIat`; advance cadence (`impressions`, session and day counts, `lastCadenceAt`) | `exposures`, `impressions`; `exposedProfiles` on the first exposure of the revision |
| `campaign_exposure` | same | as above; cadence advances only when the arm is the holdout | `exposures`; `exposedProfiles` on the first exposure of the revision |
| `campaign_click` | a state for the revision exists | `clicks` + 1, `clicked` | `clicks`; `clickedProfiles` on the first click of the revision |
| `campaign_dismiss` | a state for the revision exists | `dismissals` + 1 when the reason is `user` | `dismissals` when the reason is `user` |
| goal event (§7.8) | attribution conditions hold | `convertedAt`, `converted` | `conversions` |

The issue-time rule means a decision token counts for at most one exposure and cannot be replayed.

### 7.12 Push devices and push campaigns

Push notifications are an optional channel to the operator's own iOS and Android apps through Firebase Cloud Messaging (FCM, HTTP v1). They are on while `AYUMI_PUSH_FCM_PROJECT_ID` is set (§18.1); otherwise every push endpoint answers `404 not_found`, `MetaResponse.push` is `off` and the push worker does nothing. The web has no push.

**Push device.** One registration per visitor on `ios` or `android`, created by `POST /v1/push/devices` (§12.2) with the FCM registration token that the app's own Firebase SDK issued; clients take no Firebase dependency (§14.9).

```ts
interface PushDeviceRequest {
  clientKey: string
  visitorId: string
  platform: 'ios' | 'android'
  token: string | null            // 32–4096 characters of [A-Za-z0-9_.:-]; null removes the visitor's registration
}
```

- The token is stored encrypted: `'t1.' + base64url(nonce ‖ AES-256-GCM(K_push_field, token))` with a 96-bit random nonce and the additional data `"ayumi:push-token:v1\n" + visitorId`. The device record also holds `hex(HMAC-SHA-256(K_push_index, token))`, the platform and the registration time. No API, export, audit entry or log ever returns or records a token.
- A token belongs to one visitor: the token index `PUSH_TOKEN` (§15.2) names its visitor, and a registration of the same token under another visitor deletes the earlier visitor's device record. A visitor holds at most one token; a new one replaces the old.
- A device record and its index entry expire 60 days after the last registration (`PRIV-07`). Clients register again when the token or the visitor changed or 30 days after the last success (§14.4), so active devices never expire.
- The visitor must exist: a registration for a visitor without a `PROFILE#v:<visitorId>` document (profile or link) answers `409 invalid_state` and writes nothing.
- A registration repeated with the same token for the same visitor less than 24 hours after the stored one writes nothing.
- The number of push devices of an environment is bounded by `AYUMI_PUSH_MAX_DEVICES` (`SEC-81`); a registration that would create a device beyond it answers `409 limit_exceeded`. The count comes from the device guard (§15.2): per shard and platform the exact number found by the push worker's last complete walk of that shard plus the devices created since, minus those removed since; devices that expired since are still counted until the next walk, so the count is never lower than the truth.
- Profile erasure deletes the push devices of the profile's visitors (§12.4); a profile export lists them without tokens.

**Push campaign.**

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

Content rules (`SEC-82`), checked by Core's `pushContentProblems` on save, `submit`, `approve` and `publish` (`400 validation_failed` with the path):

- Plain text. Title and body are trimmed and well-formed UTF-16 and contain no control character (§3.2) and no bidirectional control (U+202A–U+202E, U+2066–U+2069); the body may contain up to 4 line feeds (U+000A), the title none.
- No template variables: `{{` in the title or the body is a problem. Push notifications carry no profile values in version 1.
- No personal data: when the e-mail or card scanners of `PRIV-05` find a match in the title or the body, that is a problem (`PRIV-15`); nothing is redacted silently.
- `link`, when present, follows the link policy of §8.3 for absolute URLs (`https:`, `mailto:`, `tel:`, the schemes of `AYUMI_LINK_SCHEMES`, `http:` only with `AYUMI_ALLOW_HTTP_LINKS`); a relative reference or any other value is a problem. The serialization is stored.
- `sendAt` is a timestamp with zero seconds and milliseconds. At `submit`, `approve` and `publish` it is at least 1 minute and at most 30 days after the server's clock, otherwise `400 validation_failed` (path `definition.sendAt`). The console takes a local date and time in the reporting time zone; a local time skipped by a daylight-saving change is refused and a repeated one means the earlier instant.

Limits: ≤ 500 push campaigns that are not archived per environment; a stored push campaign ≤ 64 KiB (`409 limit_exceeded`). Push campaigns are never hard-deleted.

**Audience.** A push device is in the audience of a send when (1) its platform is in `platforms`; (2) the profile its visitor resolves to (§5.3, read only: a link is followed, a `pending` snapshot is read in place of the anonymous profile and no merge is completed) has the kind named by `audience`; (3) the segment clause of §7.2 holds with the rules of `approved.segments`, evaluated with `ctx = { now, timezone, platform: <the device's platform>, outsideVisit: true }` (§6.2); and (4) the frequency cap of §7.14 allows it. A device whose visitor has no profile is in the audience only when `audience` is `all` and both segment lists are empty. When `audience` is `all` and both segment lists are empty, no profile is read.

### 7.13 Push lifecycle and approval

Push campaigns use the permissions of campaigns (§10.1) and the rules of §7.9 for versions, the two-person rule (`SEC-22`) with `self_approval` and `review_outdated`, the single-approver rule with recent authentication, the detective control `credentialsRelated`, and the order of checks.

| Status | Action | Approval `required` | Approval `off` | Permission |
|---|---|---|---|---|
| `draft` | save | unchanged status | unchanged status | `campaign:write` |
| every other status but `archived` | save | only `name` and `description` may change (any other change is `409 invalid_state`) | same | `campaign:write` |
| `draft` | `submit` | `in_review` | `409 invalid_state` | `campaign:submit` |
| `in_review` | `withdraw` | `draft` | same | the submitter, or `campaign:approve` |
| `in_review` | `approve` | `scheduled` | `scheduled` | `campaign:approve` |
| `in_review` | `reject` (with note) | `draft` | same | `campaign:approve` |
| `draft`, `in_review` | `publish` | `409 approval_required` | `scheduled` | `campaign:publish` |
| `scheduled` | `cancel` | `draft` | `draft` | `campaign:publish` |
| `sending` | `stop` | `stopped` | `stopped` | `campaign:publish` |
| `draft`, `sent`, `stopped`, `failed` | `archive` | `archived` | `archived` | `campaign:archive` |
| any | `duplicate` | a new `draft` | a new `draft` | `campaign:write` |

Every other combination is `409 invalid_state`; `archived` is terminal. The push worker, as actor `system`, moves `scheduled` to `sending` when a send starts, `sending` to `sent` when it ends, and `scheduled` or `sending` to `failed` (§7.14). A sent, stopped or failed push campaign is never sent again; `duplicate` makes a new one.

- **Checks before `submit`, `approve` and `publish`:** push is configured; the content has no problem; every referenced segment exists; `sendAt` is within its bounds. Failures are `400 validation_failed`.
- **`approve` and `publish`** store `approved` with the definition, the rules of every referenced segment and the recomputed `definitionHash`, set `send.dueAt` to `sendAt`, or to the server's clock when `sendAt` is `null`, clear `editors`, `review` and `lastRejection`, and then write the due entry (§15.4). Delivery reads only `approved`.
- **`cancel`** removes the due entry and returns to `draft`; `approved` stays until the next approval replaces it. **`stop`** ends the send at its next slice; devices already sent to stay sent.
- **Test send.** An operator who holds `campaign:publish` can send the working copy of a push campaign in `draft` or `in_review` to the push device of one visitor whose id they enter (`POST /push-campaigns/:id/test`, §12.4). It needs no approval, but push must be configured and the content rules of §7.12 apply (`400 validation_failed`); a visitor without a push device on one of the campaign's platforms is `409 invalid_state`. Each operator may request at most 10 test sends per clock hour (UTC), counted in a stored counter that is checked before it is incremented, so a refused request writes nothing (`429 rate_limited`). The request is audited as `push.test` (target: the push campaign; the visitor id is not recorded) and queued; the push worker sends it at its next tick, before any campaign send, with one attempt and records the outcome — `sent`, `not_sent` or `unknown` — which the console shows labelled as a test. A test message carries the title, the body and the link but no open token, so it never reaches reports; it writes no receipt and counts neither against the frequency cap nor the daily limit. A queued test that the worker has not taken within one hour becomes `not_sent`. A test that ends `not_sent` or `unknown` is logged as `push_test_not_sent` with `reason` — `too_late`, `no_device`, `platform_mismatch`, `token_unreadable` or the outcome of the attempt (`unregistered`, `sender_mismatch`, `invalid_argument`, `third_party_auth`, `not_authorized`, `retry`, `unknown`) — and, for `not_authorized`, `detail`: where the refusal came from (`google` for the access token, `fcm` for the send), the HTTP status (`none` without an answer) and a short code: for `fcm` the error code of the answer or `none`; for `google` the error code of the answer, else the name of the error type, else the reason of the refusal (`refused`, `unavailable`, `key_file`). The log never holds the visitor id, the device token, the access token or a response body. A campaign run that stops with `not_authorized` logs `push_send_not_authorized` with the push campaign id and the same `detail`.

### 7.14 Push delivery

The **push worker** is an entry point of the API package that is started every `AYUMI_PUSH_TICK_MINUTES` minutes by the cloud's scheduler (§19) and has no public address (`SEC-85`). One start is a **tick**.

**Tick.** The worker queries the due partition `PUSH_DUE` up to the current time (one query; it also returns the heartbeat entry, which it rewrites when it is older than one hour). When nothing is due, the tick ends. Otherwise it takes the worker lease `PUSH_WORKER/W` with a conditional `put` (`leaseUntil` = now + budget + 60 seconds) — while another tick holds an unexpired worker lease, this tick ends — sends the queued test sends (§7.13), and runs the due sends oldest first, one at a time, until its work budget of `min(AYUMI_PUSH_TICK_MINUTES × 60 − 10, 280)` seconds is used. Unfinished sends continue at the next tick. At the end the tick releases the worker lease with a conditional `put`, so at most one tick sends at a time however many the platform starts.

**Run of one send** (`SEC-84`). The run document `PUSH_RUN/<id>` holds a lease, the cursor (shard 0–15 and the last visitor key done in it), the pending slice, the carry list, the pause of the daily limit and whether any message of this send was accepted.

1. The campaign is read. When it is neither `scheduled` nor `sending`, its due entry is deleted and the run ends. When push is no longer configured, the campaign becomes `failed` with `not_configured`. When it is `scheduled` and `send.dueAt` lies more than 24 hours in the past, it becomes `failed` with `too_late`.
2. The worker takes the lease with a conditional `put` of the run (`leaseUntil` = now + budget + 60 seconds). An unexpired lease of another run ends this one.
3. At the first start the audit entry `push.send.start` is appended, the campaign becomes `sending` with `send.startedAt`, and the recent-send entry `PUSH_SENT` is written.
4. A pending slice left by an interrupted run is **never sent again**: its device count is added to `unknown`, the cursor moves past its last key and the pending slice is cleared.
5. Slices follow until the budget is used, the campaign is no longer `sending` (it is read again before each slice) or all 16 device shards are done. A slice is the carry list when there is one, otherwise the next page of at most 500 push devices of the current shard in key order after the cursor. Before the first request of a slice the run is written with that slice as pending (the commit point). Requests for the devices of the slice follow, at most `AYUMI_PUSH_CONCURRENCY` at a time; devices whose request was not started when the budget ran out go to the carry list. Then the receipt of the slice and the send counters are written, and the run is written with the cursor past the slice and the pending slice cleared.
6. When every shard is done and the carry list is empty, the audit entry `push.send.finish` (details: the totals) is appended and the campaign becomes `sent` with `send.finishedAt`; the due entry is deleted. A stopped campaign ends its run the same way without changing its status.

Each device is in at most one slice of a send, and a slice is sent at most once, so **a device receives at most one message per send**, whatever is interrupted or repeated. Devices registered during a send behind its cursor are not reached by it.

**Frequency cap.** For every device the slice sent to, its receipt holds the first 8 bytes of `HMAC-SHA-256(K_push_receipt, visitorId)`, sorted and encoded in base64url. Before a shard, the worker loads the receipts of that shard of every other send whose `PUSH_SENT` entry is younger than `frequency.windowHours`, and leaves out (`capped`) every device whose hash appears in at least `frequency.maxMessages` receipts whose time lies in the window. A hash collision can only leave a device out.

**Daily limit.** Before each slice the worker reads the counter `PUSH_BUDGET/<yyyymmdd>` of the current calendar day. When the slice would make it exceed `AYUMI_PUSH_DAILY_LIMIT`, the run pauses until the next local midnight; otherwise the counter is incremented by the slice size. `0` pauses every send.

**Message.** One `POST <AYUMI_PUSH_FCM_ORIGIN>/v1/projects/<AYUMI_PUSH_FCM_PROJECT_ID>/messages:send` per device with `Authorization: Bearer <access token>` (`SEC-83`) and the body

```json
{ "message": {
    "token": "<device token>",
    "notification": { "title": "<title>", "body": "<body>" },
    "data": { "ayumi": "<open token>", "ayumi_link": "<link; omitted without a link>" },
    "android": { "ttl": "259200s", "collapse_key": "<push campaign id>" },
    "apns": { "headers": { "apns-expiration": "<epoch seconds of now + 259200>", "apns-collapse-id": "<push campaign id>" } } } }
```

Nothing else is sent: no analytics label, no image, no profile value. The open token is defined in §7.15.

**Outcomes** (the error code is `errorCode` of the `google.firebase.fcm.v1.FcmError` detail, else `error.status`):

| Answer | Action | Counter |
|---|---|---|
| `200` | the device's hash enters the receipt; the send's payload counts as proven | `sent` |
| `404 UNREGISTERED`, `403 SENDER_ID_MISMATCH` | the device record and its index entry are deleted (conditional on the version read) | `removed` |
| `400 INVALID_ARGUMENT` | with a proven payload: as above. Without one: the run stops and the campaign becomes `failed` with `invalid_message` | `removed` |
| `401 THIRD_PARTY_AUTH_ERROR` | the device is kept | `failed` |
| `401` or `403 PERMISSION_DENIED` otherwise | the access token is fetched once more and the request repeated; a second refusal stops the run and the campaign becomes `failed` with `not_authorized` | — |
| `429`, `500`, `503` | up to 3 attempts; the delay is `Retry-After` when it holds an integer from 1 to 600 (× u′, u′ uniform in [1.0, 1.2]), else `min(60, 2^(n−1)) × u` seconds (u uniform in [0.8, 1.2]); after a `429` no request of the worker starts until the delay has passed; a delay that does not fit the budget puts the device in the carry list | `failed` after the third attempt |
| timeout (10 seconds), lost connection, redirect, any other answer | not repeated, because the message may have been accepted | `unknown` |

Requests follow no redirect, send no cookie and read at most 64 KiB of an answer. Logs record counts and outcome kinds per slice, never a token, visitor id, access token or message name (`SEC-47`).

**Limits of version 1.** At most `AYUMI_PUSH_MAX_DEVICES` push devices (default 200,000, at most 1,000,000) and `AYUMI_PUSH_DAILY_LIMIT` devices examined per day. With the defaults a tick of 50 seconds sends about 10,000 messages, so 100,000 devices take about 10 minutes with 1-minute ticks.

### 7.15 Push opens and reports

**Open token.** `base64url(payload) + "." + base64url(HMAC-SHA-256(K_token, base64url(payload)))`, where `payload` is the canonical JSON of

```ts
{ t: 'p'          // type
  c: string       // push campaign id
  s: string       // first 16 hex characters of SHA-256(visitorId)
  i: number       // issue time, epoch milliseconds
  x: number }     // expiry, epoch seconds (issue time + 30 days)
```

The server accepts a `push_open` event only when the token verifies under the current or the previous token key, has `t = "p"`, is unexpired, `s` matches the envelope's visitor and `c` names a stored push campaign; otherwise the event is rejected with reason `invalid_token`. A token whose payload has another field is rejected the same way.

**Applying.** An accepted `push_open` is **applied** when the resolved profile has no `pushOpens` entry for the campaign: the entry is set to the event's `occurredAt` and the open counters are incremented. Otherwise it is stored with `push.applied: false` and changes nothing else. `push_open` can be named by rules like any event type.

**Counters.** `PSTAT#<id>` / `T` holds the send counters, written by the worker with one `increment` per slice, field names `<platform>:<counter>` with the counters `examined`, `matched`, `capped`, `sent`, `failed`, `removed`, `unknown`. `PSTAT#<id>` / `O#<yyyymmdd>#<shard>` holds applied opens per day, platform and counter shard (§11.1).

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

`opened` counts profiles that opened; like every aggregate it is approximate (§4.4) and the console says so.

---

## 8. Message content safety

Message content is written by operators, but the system treats it as untrusted input because it is rendered inside other people's pages and apps (`SEC-10`–`SEC-19`).

### 8.1 Pipeline

1. **On save** the API sanitizes `html` and `css` and stores only the sanitized form, together with the sanitizer policy version and a hash of the environment's content policy (`sanitizer`; the SHA-256 of the canonical JSON of the effective policy: valid entries only, sorted, without duplicates, schemes in lower case). The response and the console report everything that was removed. The server's result is authoritative.
2. **On load** into the decision cache, content whose `sanitizer` differs from the running policy is sanitized again in memory. The decision path never writes; the campaign carries the warning `content_resanitized` until its next save.
3. **On decision** the API renders template variables on the parsed tree (§8.5), moves inline styles into the stylesheet and wraps the result in the surface form for the platform (§8.6).
4. **On the device** content is rendered in an isolated surface that never executes author-supplied script, with a second filter on the web (§8.6).

The sanitizer **MUST** parse with a WHATWG-conformant HTML parser, filter the resulting tree against the allow-lists below and re-serialize it; it **MUST NOT** rely on string replacement or regular expressions over markup. It is idempotent: `sanitize(sanitize(x)) = sanitize(x)`, tested in Core and in a real browser.

```ts
interface ContentPolicy {
  assetOrigins: string[]    // exact origins allowed for images: https origins, always including the environment's public origin; under the local relaxations (§18.2) the public origin is an http loopback origin and is included too
  linkSchemes: string[]     // additional custom link schemes
  allowHttpLinks: boolean
}
```

### 8.2 HTML allow-list

Parsing: fragment parsing with context element `div`, scripting disabled. Bounds: nesting depth ≤ 32, ≤ 2,000 nodes, ≤ 400 `style` attributes and ≤ 400 links (excess is dropped and reported: a node, the attribute, or the `href`); traversal is iterative.

**Elements:** `a abbr article aside b blockquote br button caption cite code col colgroup dd del details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q s section small span strong sub summary sup table tbody td tfoot th thead time tr u ul`.

Everything else is removed. Elements outside the HTML namespace, and `script style iframe object embed form input textarea select option svg math link meta base template slot video audio source track canvas noscript title frame frameset applet dialog portal`, are removed **with their content**; any other unknown element is removed and its children are kept.

**Global attributes:** `class`, `id` (one token without white space), `title`, `lang`, `dir`, `hidden`, `role` (one lower-case word), `tabindex` (only `0` or `-1`), `aria-*`, `style` (filtered as in §8.4), `data-*` with a name matching `^data-[a-z0-9-]{1,40}$`.

- The `data-ayumi-` prefix is reserved. Only `data-ayumi-action` (value `close` or `click`) and `data-ayumi-label` (≤ 64 code units) are kept.
- `id` and `class` tokens that start with `ayumi-` (ASCII case-insensitive) are removed.

**Element attributes:**

| Element | Attributes |
|---|---|
| `a` | `href` (link policy), `target` (`_blank`, `_self`), `rel` (forced to `noopener noreferrer` when `target="_blank"`; otherwise only the tokens `nofollow`, `noopener`, `noreferrer` and `external` are kept) |
| `img` | `src` (image policy), `alt`, `width`, `height`, `loading`, `decoding` |
| `button` | `type` (forced to `button`), `disabled` |
| `td`, `th` | `colspan`, `rowspan`, `scope` |
| `ol` | `start`, `reversed`, `type` |
| `li` | `value` |
| `col`, `colgroup` | `span` |
| `time` | `datetime` |
| `details` | `open` |

Every attribute not listed, every attribute whose name starts with `on`, and every namespaced attribute is removed. Comments, processing instructions and doctype nodes are removed. In text and attribute values, C0 control characters other than tab, line feed and carriage return are removed (and reported), and a lone surrogate becomes U+FFFD.

### 8.3 URL policies

URLs are checked on the value the HTML parser produced (character references decoded). A value that contains a backslash, a control character (§3.2), a tab or a line break is rejected; so is a link whose serialization is longer than 2,048 code units or contains white space or a control character, which no app host would follow (§8.6). Accepted values are parsed with the WHATWG URL parser against the fixed base `https://ayumi.invalid/`; a URL with credentials is rejected.

- **Link policy (`a[href]`).** Allowed: absolute `https:` URLs; `mailto:` and `tel:`; custom schemes listed in `AYUMI_LINK_SCHEMES`; `http:` only when `AYUMI_ALLOW_HTTP_LINKS=true`; relative references that start with `/` (not `//`), `?` or `#` and resolve to the base origin. Everything else — including `javascript:`, `data:`, `vbscript:`, `blob:`, `file:` and protocol-relative `//host` — removes the attribute. Absolute URLs are stored in the parser's serialization. Relative references are valid only in campaigns that target the web alone (§7.9).
- **Image policy (`img[src]`, CSS `url()`).** Allowed: `data:image/(png|jpeg|gif|webp|avif|svg+xml);base64,…` with a valid base64 body of at most 32 KiB decoded; `https:` URLs whose origin equals an entry of the content policy's `assetOrigins`; `http:` URLs whose origin equals such an entry — an `http:` origin is a valid entry only when its host is `localhost`, `127.0.0.1` or `[::1]`, and the API starts with one only under the local relaxations (§18.2). Everything else removes the element (or the declaration).

Restricting images to the operator's own origins is what keeps message rendering from disclosing visitor IP addresses to third parties (P1). Uploaded images (§8.8) are served from the environment's public origin, which is always an entry, so they need nothing in `AYUMI_ASSET_ORIGINS`.

### 8.4 CSS

The `css` field is a stylesheet for the message; `style` attributes are declaration lists. Both are parsed per CSS Syntax Level 3 and rebuilt from the parsed structure; only the productions below are emitted. Bounds: ≤ 2,000 rules, nesting ≤ 8. Names are ASCII case-insensitive.

- **Style rules** with a selector list in this grammar: compound selectors made of a type selector for an allowed element or `*`, `.class`, `#id`, attribute selectors (`[name]`, `[name op value]` with `=`, `~=`, `|=`, `^=`, `$=`, `*=`), the pseudo-classes `hover focus focus-visible focus-within active visited link any-link first-child last-child only-child first-of-type last-of-type only-of-type nth-child() nth-last-child() nth-of-type() nth-last-of-type() not() is() where() empty disabled enabled checked target`, and the pseudo-elements `::before ::after ::marker ::first-line ::first-letter ::selection`; joined by the descendant, `>`, `+` and `~` combinators. A rule is removed entirely when any selector is outside the grammar, contains `:host`, `:host-context`, `:root` or `:has`, uses the type selectors `html` or `body`, or contains a name with `ayumi-` (the value of an attribute selector is not a name: the author stylesheet lives in its own shadow root and cannot reach the frame, and author markup cannot carry `ayumi-` ids or classes). Rules nested inside style rules are dropped.
- **At-rules:** `@media` (media types `all`, `screen`, `print`; features `width`, `height`, `min-width`, `max-width`, `min-height`, `max-height`, `orientation`, `prefers-color-scheme`, `prefers-reduced-motion`, `hover`, `pointer` in the `(name: value)` form, combined with `and`, `not`, `only` and commas; no range syntax), `@supports` (declarations checked like any declaration, combined with `and`, `or`, `not`) and `@keyframes` (a name matching `^[A-Za-z_][A-Za-z0-9_-]{0,63}$` without the reserved prefix; selectors `from`, `to` or percentages). Every other at-rule is removed with its block.
- **Properties** are kept when they are custom properties (`--*`, not `--ayumi-*`) or belong to the presentational allow-list maintained in Core (box model, layout including flexbox and grid, positioning, typography, color, background, border, shadow, transform, transition, animation, opacity, overflow, cursor, visibility, list and table presentation, `content`, `z-index`, `pointer-events`, `user-select`, `aspect-ratio`, `object-fit`, `gap`, logical properties). `!important` is kept.
- **Values**, including those of custom properties, are removed (the whole declaration) when they contain a backslash, `<`, `>`, `{`, `}`, `;` outside a string, an `@`, a comment opener, or a function that is not in the allow-list: `rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix var calc min max clamp linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient translate translateX translateY translateZ translate3d scale scaleX scaleY scaleZ scale3d rotate rotateX rotateY rotateZ rotate3d skew skewX skewY matrix matrix3d perspective blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia cubic-bezier steps minmax repeat fit-content env attr counter counters url`.
- **`url()`** is accepted only with a single quoted or unquoted argument that satisfies the image policy. `content` accepts only strings, `none`, `normal`, `open-quote`, `close-quote`, `attr()`, `counter()` and `counters()`.
- The serialized stylesheet **MUST NOT** contain `<` or a backslash (`SEC-14`).
- The legacy forms `:before`, `:after`, `:first-line` and `:first-letter` are written as pseudo-elements. A string that contains a control character is removed with its declaration. Dimensions use the units of an allow-list maintained in Core; `attr()` is accepted only as `attr(name)` or `attr(name, "fallback")`.

### 8.5 Template variables

- Syntax: `{{ profile.<key> }}` or `{{ profile.<key> | default: "text" }}`. The default is a double-quoted string of ≤ 200 characters without `"` or line breaks; variables are read from the parsed value, so inside an attribute delimited by `"` its quotes are written `&quot;`. The keys `__proto__`, `prototype` and `constructor` are template problems.
- Variables are recognized only in text nodes and in the values of `title`, `alt` and `aria-label`. A variable anywhere else (any other attribute including `href`, `style`, the `css` field) and a malformed `{{ … }}` are **template problems**: validation errors on save, found in the submitted content before sanitization (which may encode a variable it would otherwise hide).
- Rendering happens on the parsed tree, never on serialized markup: a value substituted into a text node becomes text; into an attribute it becomes attribute text.
- Numbers and booleans render in their canonical JSON form. A pseudonymized property is treated as missing. Control characters and bidirectional override characters (U+202A–U+202E, U+2066–U+2069) are removed from substituted values, which are cut to 256 code units. The substituted values of one rendering total at most 12,288 UTF-8 bytes; beyond that, or when an app document would exceed 160 KiB, rendering fails and the campaign is skipped for that decision (§9.2).
- When any enabled variant of a campaign needs a variable that has no default and the profile lacks it, the campaign is skipped for that profile before an arm is chosen (reason `missing_variable`), so the holdout and the variants are treated alike.

### 8.6 Surface

Core is the single owner of the surface markup and its layout rules. The web client, the app documents and the console's preview all render Core's output and embed no layout rules of their own.

**Frame.** The outer layer belongs to Ayumi:

```html
<div id="ayumi-root" data-position="center" data-modal="true">
  <div id="ayumi-backdrop"></div>                                  <!-- web, modal only -->
  <div id="ayumi-box" role="dialog" aria-modal="true" aria-label="…" tabindex="-1">
    <button id="ayumi-close" type="button" aria-label="Close">×</button>   <!-- when layout.closeButton -->
    <div id="ayumi-content"></div>                                 <!-- host of the author layer -->
  </div>
</div>
```

- `#ayumi-box` is positioned from `layout.position` with `contain: layout paint` and `overflow: auto`, so author styles — including fixed positioning — cannot leave the box.

  | Position | Width | Maximum height |
  |---|---|---|
  | `center` | `min(560px, 100% − 32px)` | `100% − 32px` |
  | `top`, `bottom` | `100%` | `50%` |
  | corners | `min(380px, 100% − 32px)` | `100% − 32px` |

- `#ayumi-content` has `position: relative; z-index: 0; isolation: isolate`. `#ayumi-close` is absolutely positioned inside `#ayumi-box` with `z-index: 1` and a hit area of at least 44 × 44 CSS pixels, so author content can neither cover the close control nor take its clicks.
- A modal box has `role="dialog"` and `aria-modal="true"`; any other box has `role="region"`. `aria-label` is `content.label` when present.
- **Author layer.** The sanitized markup and stylesheet live in an open shadow root attached to `#ayumi-content`, so author selectors cannot reach the frame. Before delivery every `style` attribute is replaced by an attribute `data-ayumi-s="<n>"` and a rule `[data-ayumi-s="<n>"]:not(#ayumi-x):not(#ayumi-x) { … }` appended to the stylesheet, which keeps the precedence of inline styles while the inserted markup carries no style attribute.

**Interaction contract (all platforms).** On activation of an element in the author layer, the nearest ancestor-or-self that is a link or carries `data-ayumi-action` decides:

| Nearest match | Effect |
|---|---|
| `data-ayumi-action="close"` | Close the message, emit `campaign_dismiss` with reason `user`. No click event, no navigation. |
| `data-ayumi-action="click"` | Emit `campaign_click` with `label` = `data-ayumi-label` if present. The message stays open unless the element is also a link. |
| a link | Emit `campaign_click` with `label`, close the message, then follow the link. |
| none | Nothing. |

Exactly one interaction event is emitted per activation. The frame's close control, Escape (web), the system back action (the Android client) and — when `dismissOnBackdrop` is true — a tap on the backdrop close a modal message with reason `user`.

**Web.** Web content is `{ frame, frameCss, html, css }`. The client appends one host element to `document.body`, attaches an open shadow root, adopts `frameCss` as a constructable stylesheet and inserts `frame`; it then attaches the author shadow root, adopts `css` and inserts `html`. Requirements:

- All styling goes through `adoptedStyleSheets`; the client sets no `style` attribute and creates no `<style>` element, so it works under a host page policy without `'unsafe-inline'` (`SEC-17`).
- Markup is inserted through a Trusted Types policy named `ayumi` when the page enforces Trusted Types.
- **Second filter.** `html` is parsed into an inert `<template>`; before it is attached the client removes every `script`, `style`, `iframe`, `object`, `embed`, `link`, `meta`, `base`, `form`, `template`, `svg` and `math` element, every attribute whose name starts with `on`, every `style` attribute, and every `href` / `src` whose value — after removing whitespace and control characters, lower-cased — starts with `javascript:`, `vbscript:`, `ws:`, `wss:` or `ftp:`, or with `data:` anywhere except `img[src]`.
- Baseline: Shadow DOM v1 and constructable stylesheets (Chrome / Edge 73, Firefox 101, Safari 16.4). On a browser without them, or when the Trusted Types policy cannot be created, measurement still works and a variant produces `campaign_exposure` with `renderError: "unsupported"`. Any other failure while rendering removes what was inserted and produces `renderError: "load_failed"`.
- Focus: a modal message moves focus into the box, keeps Tab inside it and restores focus on close. A non-modal message never moves focus.
- For a link the client does not cancel the browser's default action: it emits the click, flushes with `keepalive`, removes the message and lets navigation proceed.

**Apps.** App content is `{ document, links }`. `document` is a complete, self-contained HTML document produced by Core (`renderAppContent`), at most 160 KiB:

- `<meta charset>`; a viewport `<meta>` (`width=device-width, initial-scale=1, viewport-fit=cover`); a Content-Security-Policy `<meta>`: `default-src 'none'; img-src data: <asset origins>; style-src 'unsafe-inline'; script-src 'sha256-<hash of the bridge script>'; base-uri 'none'; form-action 'none'`.
- A transparent page, the frame (without a backdrop element) and its CSS, and a `<template id="ayumi-template">` holding the author stylesheet and markup.
- The **bridge script**, a constant owned by Ayumi and the only script in the document. It sits in the `<head>`, captures the host channel before any author markup exists, attaches the author shadow root, moves the template into it and implements the interaction contract. It is written in ES5 and needs neither `ResizeObserver` nor any API newer than Shadow DOM v1. When the document is ready while the window still has no width (both `innerWidth` and the root element's `clientWidth` are 0, as an app web view can report before its host gives it a frame; `innerWidth` alone can stay 0 for a moment after the width arrives), the bridge posts `ready` for the empty frame, so that a host which lays the web view out only once it is shown can show it, and attaches the shadow root on the first `resize` that brings a width, then reports again; the author layout is never computed at zero width.
- Every link in the author markup is replaced by `href="#"` plus `data-ayumi-link="<index>"`; the validated absolute URLs are returned in `links`. The bridge cancels every default action.

**Bridge protocol.** The bridge posts JSON strings of at most 4,096 characters to the host:

```ts
type BridgeMessage =
  | { type: 'ready'; x: number; y: number; width: number; height: number }   // rectangle of #ayumi-box in CSS pixels
  | { type: 'click'; label: string | null; link: number | null }            // link: index into AppContent.links
  | { type: 'dismiss' }
```

`ready` is posted after the first layout and again whenever the rectangle changes (window resize, image load). Channels: `window.webkit.messageHandlers.ayumiBridge.postMessage(json)` on iOS; `window.AyumiBridge.postMessage(json)` on Android and Flutter. Hosts **MUST** validate every message — finite numbers between 0 and 100,000, `label` ≤ 64 code units, `link` an integer index that exists — ignore unknown fields and ignore everything else.

**Host contract (iOS, Android, Flutter).**

- The web view gets a fixed frame equal to the safe-area rectangle of the window / activity content / root overlay and keeps it for the message's lifetime, so layout never depends on a size the host derived from the document. It is transparent and stays hidden until the first valid `ready`.
- Units: iOS 1 CSS px = 1 pt; Android × display density; Flutter 1 logical pixel. The reported rectangle is clamped to the frame.
- Hit-testing: touches inside the rectangle go to the web view. Outside it they pass through to the app for a non-modal message; for a modal message they hit a dim layer drawn by the host over the whole window, which closes the message with reason `user` only when `dismissOnBackdrop` is true.
- Accessibility focus moves to the web view for a modal message. The on-screen keyboard is ignored.
- If no valid `ready` arrives within 5 seconds, the host removes the surface and emits `campaign_exposure` with `renderError: "timeout"`; if loading fails or the web content process terminates, with `load_failed`; if the web view cannot be created, with `unsupported`. A message closed for any reason other than `user` before its first valid `ready` emits `campaign_exposure` with `timeout` and no `campaign_dismiss`. After the first valid `ready`, a failure removes the surface without another event.
- On a bridge `click` with a link the host emits `campaign_click`, closes the message and decides whether `links[index]` may be followed. A URL longer than 2,048 code units, or containing a backslash, a space or a control character, is never followed. Otherwise the scheme — the text before the first `:`, which must have the form `[A-Za-z][A-Za-z0-9+.-]*`, lower-cased — decides: `https`, and `http` when the client option `allowHttpLinks` is set, provided the URL continues with `//` and a host part without `@`; `mailto` and `tel`; a scheme listed in the client option `linkSchemes`, except the schemes that `AYUMI_LINK_SCHEMES` excludes (§18.1). Anything else is not followed. A URL that may be followed is offered to the application's `onLink` handler; if there is none or it returns false, iOS and Android open it through the system, while the Flutter client (which has no way to do so without another dependency) only logs in debug mode. Navigation requests that still reach the web view are cancelled and not routed.

### 8.7 App web view configuration (`SEC-18`)

Invariants on every platform: the document is loaded with a null base URL (opaque origin); the Content-Security-Policy of §8.6 applies, so the bridge is the only script that can run; every navigation after the initial load is cancelled; requests to open a new window are never honoured; the host exposes exactly one `postMessage(string)` entry point.

| Platform | Settings |
|---|---|
| iOS (`WKWebView`) | `WKWebsiteDataStore.nonPersistent()`; no handler that creates web views; `decidePolicyFor` cancels everything except the initial load; `allowsLinkPreview = false`; `isOpaque = false`; one `WKScriptMessageHandler` named `ayumiBridge`. |
| Android (`WebView`) | `javaScriptEnabled = true`; `allowFileAccess`, `allowContentAccess`, `allowFileAccessFromFileURLs`, `allowUniversalAccessFromFileURLs`, `domStorageEnabled`, `databaseEnabled` all false; `setSupportMultipleWindows(false)`; `mixedContentMode = MIXED_CONTENT_NEVER_ALLOW`; `cacheMode = LOAD_NO_CACHE`; `settings.safeBrowsingEnabled = false` on API 26 and newer, so that no URL is disclosed to a third party; third-party cookies refused for the view; `shouldOverrideUrlLoading` returns true; `shouldInterceptRequest` answers every request other than the main-frame `about:` / `data:` load and subresource `GET` requests for `https:` or `data:` URLs with an empty `403`; `onRenderProcessGone` returns true and reports `load_failed`; one `@JavascriptInterface` object named `AyumiBridge` with a single method. |
| Flutter (`webview_flutter`) | `JavaScriptMode.unrestricted`; a `NavigationDelegate` whose `onNavigationRequest` allows at most one request — on iOS and macOS the first main-frame request for `about:blank` after `loadHtmlString(document)`, which is how WebKit reports the initial load; on other platforms, which do not report the initial load, none — and prevents every other one; the allowance also ends at `onPageStarted` and `onPageFinished`; `onWebResourceError` for the main frame removes the surface with `renderError: load_failed`; transparent background; one JavaScript channel named `AyumiBridge`. On Android the plugin enables DOM storage, `setSupportMultipleWindows` and `setJavaScriptCanOpenWindowsAutomatically` and does not expose them without its platform package; `window.open` requests reach the same delegate and are prevented, so the goals of the Android row rest on the delegate, the opaque origin and the Content-Security-Policy. |

### 8.8 Uploaded images

Operators upload their own images in the admin console and use them in campaign content through ordinary `<img src>` and CSS `url()` references. The images stay in the operator's own cloud account: the bytes in a private object store (§15.5), one record per image in the database (§15.2). The admin API is in §12.4, the limits in §3.2.

**Validation** (`SEC-39`, `PRIV-14`). Core's `inspectImage(bytes)` decides everything from the bytes; a request carries neither a file name nor a declared type. It uses no image decoder: it reads signatures, headers and block boundaries only, checks every read against the length of the file and bounds every loop.

| Format | Signature | Structure that must hold | Width and height from |
|---|---|---|---|
| PNG | `89 50 4E 47 0D 0A 1A 0A` | The first chunk is `IHDR` with length 13; every chunk fits in the file; the last chunk is `IEND` and nothing follows it. | `IHDR` |
| JPEG | `FF D8 FF` | The segments can be walked from the start to the first scan (`SOS`); a frame header (`SOF0`, `SOF1` or `SOF2`) comes before it; the last two bytes of the file are the end-of-image marker `FF D9`. Nothing after the first scan is read. | The frame header |
| GIF | `GIF87a` or `GIF89a` | The blocks can be walked to the trailer `3B`, which is the last byte of the file. | The logical screen and every image descriptor; each has to keep the limits |
| WebP | `RIFF`, and `WEBP` at offset 8 | The declared length equals the length of the file; every chunk fits. | `VP8X` when present, otherwise the `VP8 ` or `VP8L` header |

The checks run in this order, and the first one that fails decides the answer:

1. More than 2 MiB after decoding — or a `data` string longer than 2,796,204 characters, which always decodes to more — is `413 payload_too_large`.
2. Bytes that match none of the four signatures are `415 unsupported_media_type`. This is the answer for an SVG file, an AVIF file and every other kind of file.
3. A broken structure, a side of 0, bytes after the end of a PNG, GIF or WebP image, or an Exif directory that does not fit in its block are `400 validation_failed` with the detail `{ path: "data", message: "malformed" }`. A JPEG file is read only up to its first scan, so what follows it — further scans, a second picture, other data before the final `FF D9` — is not refused.
4. A side or a pixel count above the limit is `400 validation_failed` with the detail `{ path: "data", message: "dimensions" }`. The pixel limit keeps a small file from expanding into a very large bitmap on a visitor's device.
5. GPS fields in the metadata are `400 validation_failed` with the detail `{ path: "data", message: "location" }`. Exactly two forms are detected: an Exif directory whose first directory holds the GPS pointer (tag `0x8825`) — looked for in every JPEG `APP1` segment before the first scan that starts with `Exif`, the PNG `eXIf` chunk and the WebP `EXIF` chunk; and metadata text that contains the ASCII string `GPSLatitude` or `GPSLongitude`, the names under which XMP writes a position — looked for in every other JPEG `APP1` segment before the first scan, every PNG `tEXt` chunk, every PNG `iTXt` chunk that is not compressed, the WebP `XMP ` chunk and every GIF application extension.

An accepted image is stored byte for byte and never rewritten. The checks detect what is listed above and nothing else, and Ayumi guarantees nothing beyond it. Everything they do not refuse stays in the file and is public with it: the maker and model of the camera, the time, the orientation, maker-specific notes, comments, place names, an embedded thumbnail (which editing software can leave as it was before the picture was cropped), compressed PNG text chunks, other JPEG segments such as `APP13`, whatever follows the first scan of a JPEG file, and the picture itself. The checks read metadata only, never the picture.

**Names.** The image id is the SHA-256 of the bytes, written as 64 lowercase hexadecimal characters. The file name is `<id>.<ext>`, where `ext` is `png`, `jpg`, `gif` or `webp` according to the detected type; the object key is `images/<id>.<ext>`; the URL is `<public origin>/images/<id>.<ext>`, built from the current public URL each time it is answered and never stored. Nothing an operator supplies becomes part of a key, a path or a response header. Because the name is the hash of the content, the content behind a URL never changes, the same file uploaded twice is stored once, and responses can be cached without revalidation. The name alone does not tie an approval (§7.1, `SEC-22`) to the images its reviewer saw, because a name can be written before its file exists; two rules do. Content is saved, submitted, approved and published only while every image it names is stored (§7.9); a failure is `400 validation_failed` with one detail `{ path: "images", message: <image id> }` for each image that is not. And an image is uploaded before content names it, never after (**Upload** below). Content names an image wherever its sanitized HTML or CSS holds the text `/images/<id>.<ext>`, whatever origin precedes it (`imageIdsIn`); a path of this form on another asset origin therefore also counts, and is accepted only while an image with that id is stored here.

**Delivery.** `GET` and `HEAD` requests whose path matches `^/images/[0-9a-f]{64}\.(png|jpg|gif|webp)$` answer the stored bytes. No authentication is asked for, because visitors' devices load the images. The response carries:

| Header | Value |
|---|---|
| `Content-Type` | `image/png`, `image/jpeg`, `image/gif` or `image/webp`, decided by the extension alone |
| `Cache-Control` | `public, max-age=31536000, s-maxage=86400, immutable`: a browser may keep the image for a year, an edge for one day |
| `Content-Disposition` | `attachment; filename="<id>.<ext>"` |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'; sandbox` |
| `Cross-Origin-Resource-Policy` | `cross-origin` |
| `X-Content-Type-Options`, `Referrer-Policy`, `Strict-Transport-Security` | as for static files (`SEC-48`, §12.1) |

No cross-origin resource sharing header is sent. `Content-Disposition` and the policy make sure that an image URL opened directly is never shown as a document of the console's origin; an `<img>` element shows the image all the same. A missing image answers `404` — or `403` where the edge reads a private store that does not tell whether an object exists (AWS). Clients treat both as an image that is missing, and a message is shown whether or not its images load. Every answer that is not the image (`403`, `404`, `405`, `503`) carries `Cache-Control: no-store`.

On AWS the edge serves `/images/*` straight from the object store: the type, the caching and the disposition are the metadata stored with the object, the other headers come from the edge, the edge passes neither the query string nor a header nor a cookie of the request on to the store, and the API takes no part. Everywhere else the Node.js entry point serves the images through the object-store port, with the check of `SEC-40` that it applies to static files and `405` for other methods; an edge, where one is deployed, keeps the responses as their `Cache-Control` says. There a request that carries a query string is `404` and reads nothing, so that a changing query string cannot be used to get past the cache of an edge to the store. A process keeps the bytes it has read for 60 seconds — at most 32 MiB in all, the least recently used image going first — and remembers for 30 seconds, for at most 1,024 names, that an image does not exist; it therefore reads the store at most once a minute for an image and once in 30 seconds for a missing one, and an upload or a deletion handled by the same process clears the entry. At most 32 image responses are under way in one process, counted from the read until the bytes have been handed to the connection or the connection has closed; a request beyond that is `503 unavailable` with `Retry-After: 1`. The API neither limits these requests per client nor logs them (`PRIV-02`); `SEC-37` states what bounds their cost.

**Upload.** `POST /images` decodes `data` (standard base64 with padding; any other character is `400 validation_failed`), validates the bytes as above, and enforces the limits of the environment at the time of writing (§15.4): an upload that would make more than 500 images, or a total above `AYUMI_IMAGE_TOTAL_MB` × 1,048,576 bytes, is `409 limit_exceeded` and writes nothing. Without an object store (`AYUMI_OBJECT_STORAGE` unset) every upload is `409 limit_exceeded`. Every image has a record with a state: `pending` while its upload is under way, `stored` once the object is written, `deleting` while it is being deleted. Only a `stored` image counts as stored for the checks of §7.9. An upload whose id has no record is `409 image_in_use` when a campaign that is not archived already names that id in its working copy or in its live snapshot, with the campaigns in the details as for a deletion; otherwise it stores the image and answers `201`. An upload whose record is `stored` writes nothing and answers `200` with `created: false` and the existing record, whose name is not changed. A record that has been `pending` for less than 10 minutes belongs to an upload that is still running, and the answer is `503 unavailable`; an older one was left by an upload that stopped, and the new upload takes it over and answers `201`. An upload whose record is `deleting` is `409 invalid_state` until that deletion has been completed by deleting again.

**Deletion.** `DELETE /images/:id` is `409 image_in_use` while a campaign that is not archived names the image in its working copy or in its live snapshot; the details name each such campaign as `{ path: "campaigns", message: <campaign id> }`. Archived campaigns are not consulted. `DELETE /images/:id?force=true` deletes the image although campaigns name it. It exists to withdraw an image that must not stay public: it needs `campaign:archive` besides `campaign:write` and recent authentication (`SEC-06`), and its audit entry lists the campaigns that named the image. Those campaigns keep running and their messages are shown without the image; each of them fails the checks of §7.9 until its content no longer names the image, and the image cannot be uploaded again while one of them still names it. A record that has been `pending` for less than 10 minutes answers `503 unavailable`; a deletion that stopped half-way leaves the record `deleting`, and deleting again completes it. After a deletion the image stops being served at once by the process that handled it, within 60 seconds by every other API process, and within one day by an edge, because the runtime identity has no permission to purge an edge; an operator who needs it gone sooner purges `/images/<id>.<ext>` at the edge with their own cloud credentials, as the README of each infrastructure module describes. A browser that has already loaded the image may keep its copy for up to a year. A campaign saved at the very moment an image is deleted can be left naming an image that is gone: its message is shown without the image, and it is treated like every other campaign that names an image that is not stored. Without an object store a deletion is `409 invalid_state`.

**When the public URL changes.** Stored content holds absolute URLs. A different public URL changes the content policy, so content is sanitized again (§8.1) and images at the former origin are removed from delivery unless that origin is listed in `AYUMI_ASSET_ORIGINS` and still serves them. The list of images answers URLs with the new origin, so an image can be inserted again.

**Local environments.** Under the local relaxations the public origin is an `http:` loopback origin (§8.3): uploaded images are shown in the console and by the web client. A device does not reach the loopback address of the operator's machine, so previewing uploaded images in an app client needs an environment with an `https:` public URL.

---

## 9. Decision

### 9.1 Request and response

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

A system message has `variantId: "system"`, `coexistence: "parallel"`, the trigger `{ type: "immediate" }` and both `layout` and `content`. Clients test `system` before they look at `variantId`.

### 9.2 Algorithm

For a request that passed authentication, limits and validation:

1. Ingest the request's events (§4.4).
2. If `previewCode` is present, look up its binding (§7.10) and return the pairing message, or the previewed variant with the preview marker. Stop.
3. Load the **live set**: the live snapshots of all non-archived campaigns that have one — status `published`, `paused`, or `in_review` after a pause — with their content. An instance caches it for at most 30 seconds and refreshes it with one query of the live index (§15.3), reloading only campaigns whose live sequence number changed. An instance that handles a campaign write invalidates its own cache at once.
4. For each `published` campaign in priority order, stopping at 10 results:
   1. Skip unless in schedule (§7.3).
   2. Skip unless targeting matches (§7.2), using the snapshot's segment rules.
   3. Skip on `missing_variable` (§8.5).
   4. Determine the arm: the recorded arm for the current revision, otherwise by assignment (§7.7). Skip if the profile is in no arm.
   5. Skip if any frequency limit is reached (§7.5).
   6. Emit a `Message` with a signed token; for a variant, render the content for the request's platform.
5. Return the list. Apart from step 1 a decision writes nothing: exposures are recorded when the client reports them. A request whose `location` cannot be stored after URL hygiene (§4.5) gets no campaign messages.

A storage, rendering or evaluation error while evaluating one campaign skips only that campaign (`SEC-57`), reported with the reason of the failing step and detail `evaluation_error`; a published campaign not evaluated because 10 were already selected is reported with reason `frequency` and detail `decision_limit`. Core returns the reason for every skipped campaign; operators see it through `explain` (§12.4).

**Response budget.** The serialized `content` of all messages of one response totals at most 256 KiB. A campaign whose message would exceed it is left out, and later campaigns whose messages still fit are returned. A single message always fits: `validateDefinition` refuses an enabled variant whose serialized `content`, with every substitution at its largest, could exceed 256 KiB on a targeted platform. A decision response of 1 KiB or more is compressed with gzip when the request accepts it (§12.1).

### 9.3 Client obligations

- **One decision per location.** Each location gets a local sequence number. A decision becomes **pending** when a location starts while the page is visible / the app is active; for a location that starts hidden, when it first becomes visible. At most one decision is pending and it always belongs to the current location: a pending decision of an older location is cleared (its events stay queued); a request already in flight is not aborted — its events are acknowledged and its messages ignored.
- How a pending decision is sent is part of the delivery state machine (§14.2). It stays pending through retries until it is answered or until 30 seconds have passed since it became pending; after that the location has no messages and its events are sent through `/v1/events`.
- The web client sends its first decision request in a task after `init`, so that commands queued before the script loaded travel in the same request.
- When a new location starts, armed messages of the previous decision are discarded and visible messages are closed at once with reason `navigation`. A campaign that also matches the new location is delivered again by the new decision and counts as a new impression, exactly as it would after a full page load.
- **Triggers** fire only while the page is visible / the app is active. `immediate` fires when the response arrives (or at the next transition to visible). `dwell` counts visible time from the start of the location and fires on arrival if it has already elapsed. `scroll` fires when `maxScrollPercent` reaches the percentage and at least one scroll event occurred at the location. `event` fires when the application records a matching custom event; the client keeps the last 20 custom events recorded since the location started and evaluates them when the decision arrives. An event rejected locally never fires a trigger.
- When a trigger fires the client applies the gate of §7.6.
- Campaign events and `user_link` are sent as soon as the transport allows (`CL-08`).

### 9.4 Decision tokens (`SEC-34`)

A token is `base64url(payload) + "." + base64url(HMAC-SHA-256(K_token, base64url(payload)))` where `payload` is the canonical JSON of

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

The server accepts a campaign event only when the token verifies under the current or the previous token key, has `t = "d"`, is unexpired and `s` matches the envelope's visitor. Otherwise the event is rejected with reason `invalid_token`; so is a token whose payload has another field, or whose `c`, `v` or `r` is not a stored campaign id, variant id or revision. `x` is checked only for expiry. Clients treat tokens as opaque.

The same key signs the open tokens of push notifications, with `t = "p"` (§7.15); a token of one type is never accepted as the other.

---

## 10. Operators, roles and permissions

### 10.1 Permission catalogue

| Permission | Allows |
|---|---|
| `campaign:read` | List and read campaigns, including the live snapshot; list uploaded images. |
| `campaign:write` | Create, edit and duplicate campaigns; import; upload and delete images. |
| `campaign:submit` | Submit for review. |
| `campaign:publish` | Publish (where §7.9 allows it without approval) and pause. |
| `campaign:approve` | Approve or reject a submitted campaign. |
| `campaign:archive` | Archive; together with `campaign:write`, delete an image that campaigns still name (§8.8). |
| `campaign:preview` | Bind a preview code to a variant. |
| `segment:read` / `segment:write` | Read / create, edit and delete segments; manage the event-name registry. |
| `analytics:read` | Aggregated reports. |
| `event:read` | Live feed. |
| `profile:read` / `profile:export` / `profile:erase` | Profile inspector and explain / data-subject export / erasure. |
| `operator:read` / `operator:manage` | List operators / invite, change role, disable, reset credentials. |
| `apikey:manage` | Create and revoke API keys. |
| `audit:read` | Read and verify the audit log. |
| `settings:read` | Effective configuration, installation snippets and installation status. |

The `campaign:*` permissions apply to push campaigns (§7.13) exactly as to campaigns; `analytics:read` covers push reports and `settings:read` the push status.

### 10.2 Roles and operators

Roles are fixed. Two lines of duty are kept apart: the **content line** (`editor`, `publisher`) decides what visitors see; the **administration line** (`admin`) manages accounts, keys and personal-data requests and can neither change nor approve a campaign. Only `owner` combines them.

| Role | Permissions |
|---|---|
| `viewer` | `campaign:read`, `segment:read`, `analytics:read` |
| `analyst` | viewer + `event:read`, `profile:read` |
| `editor` | viewer + `campaign:write`, `campaign:submit`, `campaign:preview`, `segment:write`, `event:read`, `settings:read` |
| `publisher` | editor + `campaign:publish`, `campaign:approve`, `campaign:archive` |
| `admin` | analyst + `profile:export`, `profile:erase`, `operator:read`, `operator:manage`, `apikey:manage`, `audit:read`, `settings:read` |
| `owner` | every permission |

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

Rules (`SEC-23`):

- An `admin` may invite, withdraw the invitation of, change the role of, disable, enable or reset another operator only when the target's current role **and** the new role are `viewer`, `analyst` or `editor`. An `owner` may manage every operator, including other owners.
- Consequently only an owner can create, reset or re-enable an account that is able to approve a campaign or to manage accounts. This is what the two-person rule of §7.9 rests on: an administrator can take over an editor's account, but then still cannot approve what that account submits.
- Nobody changes their own role, disables themselves or resets their own credentials.
- The last active owner cannot be disabled or demoted (`409 last_owner`).
- A refusal for a missing permission, for a role outside the catalogue (in the change or as the target's stored role) or for one's own account is `403 forbidden`; a change that does not fit the target's status is `409 invalid_state`.
- Changing a role, disabling and resetting revoke all sessions of the target (`SEC-04`).
- ≤ 200 operators per environment.

### 10.3 API keys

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

- The secret is shown once at creation as `ayk_<ulid>_<43-character base64url secret>`, where `<ulid>` is the key id without its prefix. Only the SHA-256 of the whole string is stored (`SEC-09`).
- A key works only while its creator is `active` and holds `apikey:manage`. A scope that is also a permission additionally needs the creator to hold that permission now, so a key never outlives or exceeds the person behind it (`SEC-24`); creating a key with such a scope without holding the permission is `403 forbidden`.
- `events:write` authorizes §12.3 and `segment:match` authorizes §12.5. For the rule above `segment:match` counts as the permission `profile:read`, because what it answers is derived from a person's profile. The three read scopes authorize the `GET` endpoints of §12.4 that list the corresponding permission. No other endpoint accepts an API key; in particular a key can never change a campaign.
- ≤ 50 keys that are neither revoked nor expired per environment.

---

## 11. Analytics and measurement

### 11.1 Aggregates

All aggregates are incremental counters. Nothing is ever computed by scanning events. A calendar day is a day in the reporting time zone. Counter documents are split into `AYUMI_COUNTER_SHARDS` shards (`shard = fnv1a32(profileId) mod shards`, two hex digits) and summed when read, so one hot key never limits ingestion.

| Aggregate | Document | Fields |
|---|---|---|
| Daily | one per day and shard | `e:<event key>` (events of that key), `activeProfiles`, `newProfiles`, `sessions` |
| Campaign, per day | one per campaign, revision, day, arm and shard | `exposures`, `impressions`, `clicks`, `dismissals`, `conversions`, `exposedProfiles`, `clickedProfiles` |
| Campaign, per revision | one per campaign, revision, arm and shard | the same fields, revision to date |
| Push send | one per push campaign | `<platform>:<counter>` for `examined`, `matched`, `capped`, `sent`, `failed`, `removed`, `unknown` (§7.15) |
| Push opens, per day | one per push campaign, day and shard | `ios`, `android`: applied opens |

- `activeProfiles` is incremented when an event's day is later than the day of the profile's previous `lastSeenAt` (or the profile is new); late events never count. `newProfiles` counts the creation of an anonymous profile, and of an identified profile created by server ingestion. `sessions` counts applied `session_start` events.
- `exposedProfiles` and `clickedProfiles` count the first exposure and the first click of a profile in a revision. Conversions are counted on the day of the converting event.
- Events flagged `preview` and campaign events that were not applied (§7.11) never touch aggregates.
- **Event-name registry.** Daily counts are kept per custom event name only for registered names; the registry holds at most 500. A name is registered (a) when a segment or campaign that references it — in a rule or in the campaign's trigger — is saved (`source: referenced`), (b) when it arrives through server ingestion (`source: server`), or (c) when it is observed in client traffic (`source: observed`) — but through (c) at most 20 names per calendar day and never more than 300 observed names in total, because anybody who holds the public client key can invent names. When the registry is full, (a) and (b) evict the observed name with the oldest `firstSeenAt`; a save fails with `409 limit_exceeded` only when no observed name is left to evict. A name that becomes referenced changes its source to `referenced`. Events with a registered name are counted under `e:custom:<name>`, all others together under `e:custom:_other` (they are still stored with their own name). A name cannot be removed while a segment, a campaign's working copy or a live snapshot (including its frozen segment rules) references it; operators can remove the others. Instances read the registry together with the live set (§15.3); a registration is one `ifAbsent` write.
- Aggregates are approximate (§4.4): never double-counted, possibly under-counted after a failure.

### 11.2 Report definitions

For an arm of one experiment revision, using the revision-to-date totals:

- `clickRate = clickedProfiles / exposedProfiles`
- `conversionRate = conversions / exposedProfiles`
- `lift = (rate − baselineRate) / baselineRate`. The baseline is the holdout when its share is greater than 0 and the metric is `conversion`, otherwise the first enabled variant (a holdout shows nothing, so it has no clicks). The baseline arm, and the holdout under the `click` metric, have `lift` and `pValue` `null` and `significant` false.
- **Confidence interval:** 95 % Wilson score interval for each rate.
- **Significance:** two-sided, pooled two-proportion z-test of the arm's rate against the baseline. `significant` is true only when p < 0.05 **and** both arms have at least 100 exposed profiles.
- The tested metric is `conversion` when the revision has a goal and `click` otherwise; the report names it.
- Every function returns `null` for a zero denominator, the z-test also for a zero pooled variance, and successes are clamped to trials.

The daily series of a report covers every day of the requested date range for every arm, with zeros for days without data; the totals and statistics are not. Core exposes these as pure functions, so the console and the API produce identical numbers.

### 11.3 Live feed

The live feed is the tool for verifying instrumentation, together with the debug build of a client (`CL-12`). It costs nothing while nobody looks at it:

- Opening the Events screen calls `POST /v1/admin/feed/watch`, which marks the feed as watched for 10 minutes; the console repeats the call every 5 minutes while the screen is open and not paused (§13.1).
- While the feed is watched and `AYUMI_LIVE_FEED=on`, each API instance copies stored events to the feed within a budget of 5 events per second (burst 20); events beyond the budget are not copied. An instance learns about a watch within 30 seconds, and immediately when it handled the call itself.
- Feed documents expire after 24 hours. The console polls `GET /v1/admin/feed` every 5 seconds, except while the operator has paused the view (§13.1), and labels the view as a sample.

### 11.4 Stored events and subject history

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

- Never stored: the application's user id, identity proofs, decision tokens, open tokens and preview codes. Push tokens are stored only encrypted in push device records (§7.12), never in events.
- Events are stored once, in the partition of their **subject**: the visitor for client events and for server events addressed to a visitor; the user for server events addressed to a user.
- The history of an anonymous profile is its visitor partition. The history of an identified profile is the merge, newest first by `timestamp`, of its own partition and the partitions of its devices, restricted to events whose `profileId` is that profile, plus the anonymous events of devices whose device record says they were merged into it (§5.3). A history read in pages (§12.4) takes the device partitions in groups of 100 in device-record order, the first group together with the own partition; the order is newest first within a group, and the groups follow one another, so the order is newest first over the whole history when the profile has at most 100 devices.
- There is no environment-wide event log. The only bulk export is the hourly export of §11.7, which covers events received while export is enabled.

### 11.5 Installation status

For each platform the API records the time and client version of the last accepted request (an events or decision request that passed authentication, validation and the limiters, with or without events) and the time and reason of the last rejected one, each at most once per 5 minutes per instance and platform, so rejected requests cannot suppress the record of accepted ones. The rejections recorded are `invalid_client_key`, `origin_not_allowed` and `platform_mismatch`, all under that budget; the last two are recorded under the platform of the client key. A request with an unknown client key is recorded as `invalid_client_key` under the platform it names, but only when that value is a valid `Platform` and the request passed the per-address limiter; this is the one storage write an unauthenticated request can cause (`SEC-32`). The Settings screen shows it next to the installation snippets, and the dashboard shows a getting-started checklist until the first campaign is published.

### 11.6 CSV

A campaign report can be downloaded as CSV (one row per arm and day, then one row per arm with the totals). It is served as `text/csv; charset=utf-8` with `Content-Disposition: attachment; filename="ayumi-report-<campaignId>-r<revision>.csv"`. `SEC-53` Cells that begin with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with a single quote so that spreadsheets do not interpret them as formulas; this applies to numbers too, so a negative number is written as text.

### 11.7 Export to the operator's object store

Export is optional and off by default (`AYUMI_EXPORT`). While it is on, the API keeps a copy of every stored event as a pseudonymized row, and a worker writes these rows once an hour as files to an object store in the operator's own account, from which the operator's own tools read them (P1). Events received before export was enabled are never exported, because no read crosses partitions (§15.1).

- **Rows.** A row is the JSON object of Table 11.7, built by Core's `exportRows` from one stored event; a field without a value is left out; an event flagged `preview` gives no row (`PRIV-11`). Keyed values are the first 16 bytes of `HMAC-SHA-256(K_export, <label> + "\n" + <input>)` in base64url without padding (22 characters): `event_key` (label `e`; input the event's partition `v:<visitorId>` or `u:<userKey>`, `\n` and the event id; unique within the environment, because an event id is unique only within its subject, §12.3), `subject_key` (`p`; the profile id), `device_key` (`v`; the visitor id) and `session_key` (`s`; the visitor id, `\n` and the session id). Rows have no field for visitor ids, user ids, user keys, event ids, session ids, IP addresses, user-agent strings, page titles, referrers beyond their origin, profile properties, push tokens or e-mail addresses; free-text fields are exported as stored (`PRIV-16`).
- **Buffer.** In step 3 of §4.4 the API adds the rows of each piece to the same `batchPut` as export buffer documents `EXPORT#<yyyymmddHH UTC of receivedAt>` / `<13-digit epoch ms of receivedAt>#<subject_key>#<ring key of the piece's first stored event>#<2-digit part from 00>`. A buffer document is `{ rows }`; it takes rows in order while its serialized data stays within 300,000 bytes, and the next row starts the next part. A row that alone exceeds that size is stored without its properties and with `properties_dropped: true`. In the buffer, `properties` stays a JSON object; it becomes the text `properties_json` only in the files. All buffer documents of an hour expire 72 hours after the end of that hour. A piece has at most 50 stored events and therefore at most 50 buffer documents.
- **Erasure entries.** Before each step of an erasure (§12.4) that erases events, the API writes `EXPORT_ERASED` / `<13-digit epoch ms>#<16 random hex digits>` holding `{ erasedAt, subjectKeys }`: the `subject_key` of the profile and, for a merged device, that of the device's anonymous profile. An entry expires after the event retention, and not earlier than 4 days after it was written, so that it outlives every buffer document it applies to. The API writes entries also while export is off, so that buffer documents kept from a time when export was on, or written by an instance still running with export on while the setting changes, are left out once export is on again.
- **Worker.** The export worker is an entry point of the API package that the cloud's scheduler starts at minute 15 of every hour (§19) and the operator runs by hand in the *local* topology. It has no public entry point, reads no secret and takes no input that selects what is exported (`SEC-87`). A run:
  1. takes the lease in `EXPORT_STATE` / `STATE` with a conditional `put` (`ifAbsent` the first time, then `ifVersion`). The lease ends 330 seconds after it was taken. While another run holds a lease that has not ended, the run does nothing; a later run takes over a lease that has ended.
  2. continues from the recorded position (hour, phase, cursor, file number). The first run starts at the oldest hour whose buffer has more than 10 minutes left. Oldest first, for every hour that ended at least 10 minutes ago, the run exports the events of the hour (the *events phase*) and then the erasure entries written in that hour (the *erasures phase*). When export is switched on again, runs continue from the recorded position: the hours while export was off have no buffer, and those whose buffer would already have expired are recorded as missed (item 3) although no event was lost.
  3. In the events phase, once the hour has a buffer document, it first collects, from the erasure entries with `erasedAt` at or after the start of the hour, the latest `erasedAt` of each `subject_key`, at most 100,000 keys. A run collects them once, for the first hour whose buffer it reads, and uses that collection for its later hours, because it holds every entry that applies to them. With more keys, or when in a run that has read nothing else the entries leave no room within the limits of item 6 to read the hour, it exports nothing (a run that has already read other hours leaves the hour to the next run), records the problem `erasure_backlog` and stops. It then reads the hour's buffer in key order, 25 documents a page, and leaves out every row whose `subject_key` was erased at or after its `received_at`. An hour whose events phase would start with 10 minutes or less left before its buffer expires is recorded as missed instead, also when some of its files were written earlier. An erasure entry that does not have the expected form fails the run before the file that would contain its hour is written. A buffer document that does not have the expected form (for instance one written by a newer version with a field this version does not know) fails the run in the same way, before the file that would contain it is written: the position does not move past it, the document stays until it expires, and the log names only the kind and the number of such documents, never their content.
  4. In the erasures phase it writes one row `{ erased_at, subject_key }` for each key of each erasure entry of the hour. When the entries of the hour may already have begun to expire (the hour started earlier than their lifetime minus 10 minutes ago), the hour is also recorded as a missed range of erasures.
  5. compresses a file with gzip while writing it and closes it before a buffer document that would take it past 50,000 rows, 64 MiB uncompressed or 3.5 MiB compressed, at the end of a phase, and 220 seconds after the run started. After each file it records the position with `ifVersion` on the version it holds; when that write is refused, another run has taken the lease, and the run stops without writing anything more.
  6. paces its reads so that the serialized documents it has read since it started stay within `AYUMI_EXPORT_READ_BYTES_PER_SECOND` on average (it waits before a read, so one page can exceed the rate within a single second), and reads no further when the pace would hold the next read past the 220 seconds; writes at most 40 files; starts no read later than 220 seconds after it started; and finally records the end of the last hour it completed, its own time and number of rows, and releases the lease. A run that fails releases the lease with `ifVersion` on the version it holds and records nothing else, so that the next start can continue at once from the last recorded position; when that write is refused or fails, the run reports its original failure.
- **Files.** `v1/events/dt=<yyyy-mm-dd>/<HH>-<NNNN>.ndjson.gz` and `v1/erasures/dt=<yyyy-mm-dd>/<HH>-<NNNN>.ndjson.gz`, where the date and hour are UTC — of `received_at` for events, of `erased_at` for erasures — and `NNNN` counts the files of the hour and phase from `0000`. A file is UTF-8 newline-delimited JSON, one row per line and every line ending with `\n`, compressed with gzip and stored with `Content-Type: application/gzip`, `Cache-Control: no-store` and `Content-Disposition: attachment`, without `Content-Encoding`. A phase without rows writes no file. A reader applies an erasure row by removing the rows with that `subject_key` whose `received_at` is at or before `erased_at`, as the worker does in item 3; rows received later belong to events that arrived after the erasure.
- **Guarantees.** Export is at least once: the same event can appear in two rows with the same `event_key` when a client repeats a request that stopped between steps 3 and 4 of §4.4, or when a run stopped after writing a file and before recording its position. A repeated run writes files under the same names, and a row may move from one file to the next, but no row is lost while its buffer exists. Readers remove duplicates by `event_key`. A row of an erased profile can still be written when the erasure entry is written after the run collected the entries (item 3); the erasure row of the later hour covers it. Exported files are not changed by an erasure; the store's lifecycle rule deletes them `AYUMI_EXPORT_RETENTION_DAYS` after they were written.
- **Status.** `GET /v1/admin/export/status` (`settings:read`) answers `ExportStatus`; all times are UTC timestamps.

```ts
interface ExportStatus {
  configured: boolean                            // AYUMI_EXPORT=on for the API
  retentionDays?: number                         // AYUMI_EXPORT_RETENTION_DAYS, when configured
  location?: string                              // the store as the worker records it: s3://…, gs://…, the container URL or the directory
  startedAt?: string                             // when a run first took the lease
  exportedThrough?: string                       // end of the last hour whose events and erasure entries were exported
  lastRunAt?: string
  lastRunRows?: number
  missed: { from: string; to: string }[]         // hours whose buffer expired first; the 10 newest ranges
  missedErasures: { from: string; to: string }[] // hours whose erasure entries may have expired first; the 10 newest ranges
  problem?: 'erasure_backlog'
}
```

Table 11.7 — Fields of a row

| Field | Type | Content |
|---|---|---|
| `event_key` | string | keyed value of the partition and the event id |
| `type`, `name` | string | event type; the name of a `custom` event |
| `occurred_at`, `received_at` | string | `occurredAt`, `receivedAt` |
| `subject_key` | string | keyed value of `profileId` |
| `subject_kind` | `anonymous` or `identified` | whether `profileId` starts with `v:` or `u:` |
| `device_key`, `session_key` | string | keyed values; absent without a visitor id, `session_key` also without a session id |
| `platform`, `source` | string | as stored |
| `page_url`, `page_path` | string | the stored page URL and path (§4.5) |
| `referrer_origin` | string | the origin of the stored referrer only |
| `screen_name` | string | the stored screen name |
| `dwell_ms`, `max_scroll_percent` | integer | as stored |
| `properties_json` | string | the stored properties as JSON text (§5.5); `properties`, an object, in the buffer |
| `properties_dropped` | `true` | present when the properties were left out (Buffer above) |
| `campaign_id`, `campaign_arm`, `campaign_revision`, `campaign_label`, `campaign_dismiss_reason`, `campaign_render_error`, `campaign_applied` | string, string, integer, string, string, string, boolean | `campaign.*` |
| `push_campaign_id`, `push_applied` | string, boolean | `push.*` of a `push_open` |
| `device_type`, `locale`, `timezone`, `app_version`, `os_version` | string | `device.*` |

---

## 12. HTTP API

### 12.1 Conventions

- Base path `/v1`. Requests and responses are JSON unless stated otherwise.
- Every API response carries `X-Request-Id`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` and, when the public URL is `https:`, `Strict-Transport-Security: max-age=63072000; includeSubDomains`.
- Errors use one envelope and a stable machine-readable code:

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

| HTTP | Codes |
|---|---|
| 400 | `invalid_json`, `validation_failed` |
| 401 | `unauthenticated`, `invalid_client_key`, `invalid_api_key` |
| 403 | `forbidden`, `origin_not_allowed`, `platform_mismatch`, `csrf_failed`, `mfa_required`, `mfa_enrollment_required`, `reauth_required`, `edge_required`, `address_not_allowed` |
| 404 | `not_found` |
| 409 | `version_conflict`, `invalid_state`, `approval_required`, `self_approval`, `review_outdated`, `segment_in_use`, `image_in_use`, `already_exists`, `last_owner`, `limit_exceeded` |
| 413 | `payload_too_large` |
| 415 | `unsupported_media_type` |
| 429 | `rate_limited` (always with `Retry-After` in seconds) |
| 500 / 503 | `internal_error` / `unavailable` |

- **Lists** take `limit` (1–100, default 50) and an opaque `cursor` and answer `Page<T> = { items: T[]; nextCursor: string | null }`. One call examines at most 2,000 stored documents for the listing and may return fewer than `limit` items; an endpoint that states a further bound of its own (the `counts` that `GET /campaigns` gives on request, §12.4) reads those documents in addition, and only when the request asks for them; `nextCursor: null` is the only end signal. An invalid cursor is `400 validation_failed`. Filters are applied to the examined documents.
- **Dates** in query strings are `yyyy-mm-dd` in the reporting time zone, inclusive; `to` is not before `from` and at most 92 days after it (a range covers at most 93 days). Defaults: `to` = today, `from` = `to` − 6 days.
- **Compression.** `POST /v1/decide` answers with `Content-Encoding: gzip` when its response is 1 KiB or larger and the request accepts it. No other API response is compressed by the API. A request body with a `Content-Encoding` is `415 unsupported_media_type`; an admin write whose `Content-Type` is not JSON fails `SEC-05` first and is `403 csrf_failed`.
- All endpoints are **stable** within `/v1`: changes are additive. A breaking change requires `/v2`.
- A successful request answers `200` unless its table row says `204`; `POST /campaigns`, `POST /campaigns/:id/duplicate`, `POST /segments`, `POST /operators/invitations` and `POST /api-keys` answer `201`; `POST /images` answers `201` when it stored a new image and `200` when the image already existed.

### 12.2 Public endpoints (client key)

| Method | Path | Body | Response |
|---|---|---|---|
| `GET` | `/v1/health` | — | `{ status: "ok", version: string }` |
| `POST` | `/v1/events` | `Envelope` | `IngestResult` |
| `POST` | `/v1/decide` | `DecideRequest` | `DecideResponse` |
| `POST` | `/v1/push/devices` | `PushDeviceRequest` (§7.12) | `204`; `404 not_found` while push is not configured |

```ts
interface IngestResult { accepted: number; rejected: EventIssue[]; warnings: EventIssue[] }
interface EventIssue { id: string; reason: string }      // id: '' when the event has no valid id
```

- The body is JSON sent as `text/plain;charset=UTF-8` (browsers; avoids a preflight) or `application/json`. Any other media type is `415`.
- **Authentication.** `clientKey` selects the platform; each platform has its own key, and a platform without a key is disabled. A request whose `platform` differs from the key's platform is `403 platform_mismatch`. For the `web` key the `Origin` header **MUST** be present and listed in `AYUMI_ALLOWED_ORIGINS`, otherwise `403 origin_not_allowed`. Keys are compared in constant time. Only `clientKey` and `platform` are checked before authentication; the rest of the body is validated afterwards, so a wrong key is `401 invalid_client_key` even when the rest of the body is invalid.
- **CORS** (`SEC-35`). Allowed origins receive `Access-Control-Allow-Origin: <origin>`, `Access-Control-Expose-Headers: Retry-After` and `Vary: Origin`. Credentials are never allowed. `OPTIONS` preflights are answered with `204` for allowed origins and the methods of the path, otherwise with `403 origin_not_allowed` without CORS headers. Responses under `/v1/admin` and `/v1/server` never carry CORS headers.
- **Per-event outcome.** `rejected` lists events that were not stored: `invalid_event`, `invalid_property`, `reserved_name`, `timestamp_out_of_range`, `invalid_token`, `invalid_proof`. `warnings` lists accepted events from which something was dropped: `pii_property`, `server_owned_property`, `profile_property_limit` (a new key that would make a profile hold more than 50 properties; existing keys can still be changed). A request is `400` only when the envelope itself is invalid.
- **Limits** (`SEC-32`). All limiters are token buckets held in memory by each API instance; an over-limit or unauthenticated request never causes a storage write, with one bounded exception: the installation-status record of §11.5. Exceeding a limiter is `429 rate_limited`.

| Limiter | Key | Burst | Refill |
|---|---|---|---|
| Requests | client address | 240 | 20 per second |
| Requests | client key + visitor | 60 | 2 per second |
| New profiles | client address | 30 | 1 per 2 seconds |
| New profiles | the instance | 300 | 10 per second |

  The first two run before any storage access; the others when the request is about to create a profile, including the identified profile that a `user_link` creates. A refusal in a later piece of a batch leaves the earlier pieces committed (§4.4). Limiter state is a least-recently-used map of at most 50,000 keys; address keys are HMACs under a random per-process key (`PRIV-02`). In-memory limits are per instance and therefore best-effort; the hard ceiling on spend is set by the infrastructure (`SEC-37`).
- **Push device registration** (`SEC-81`). Authentication, media types and CORS as above; only an `ios` or `android` client key is accepted (`403 platform_mismatch` otherwise). Unknown fields are ignored. The request limiter per client address above runs first; then these, the first before any storage access and the other two only when the request is about to create a push device:

  | Limiter | Key | Burst | Refill |
  |---|---|---|---|
  | Push registrations | client key + visitor | 3 | 1 per 10 minutes |
  | New push devices | client address | 30 | 1 per 2 seconds |
  | New push devices | the instance | 300 | 10 per second |

  The answers are `204`, `400 validation_failed`, `401 invalid_client_key`, `403 platform_mismatch`, `404 not_found`, `409 invalid_state` (the visitor has no profile yet), `409 limit_exceeded` (`AYUMI_PUSH_MAX_DEVICES`), `413`, `415` and `429`. A registration never causes an outbound request (`SEC-80`).

### 12.3 Server-to-server ingestion (API key, scope `events:write`)

`POST /v1/server/events` with `Authorization: Bearer ayk_…`:

```ts
interface ServerEventsRequest { events: ServerEvent[] }       // 1–100
type Subject = { visitorId: string } | { userId: string }
type ServerEvent = { id: string; timestamp: string } & (
  | { type: 'custom'; subject: Subject; name: string; properties?: Properties }
  | { type: 'profile_set'; subject: Subject; profile: ProfileInput }
  | { type: 'user_link'; subject: { visitorId: string }; userId: string; profile?: ProfileInput }
)
```

Events are stored with `source: "server"` and `platform: "server"`. Unknown fields are rejected: in the request object with `400 validation_failed`, in an event with reason `invalid_event`. An event for a `userId` without a profile creates the identified profile. Properties set here become server-owned (§5.5). The response is an `IngestResult`. Limits: the per-address request limiter of §12.2 (burst 240, refill 20 per second) runs before the API key is looked up, so an unauthenticated request causes no storage read beyond it; then a token bucket per key, burst 600, refill 20 per second.

`id` matches the identifier pattern of §3.1 and is the idempotency key within its subject; it need not be a UUID. A request carries at most 50 events for one subject, counting a visitor together with the user it is or becomes linked to (`400 validation_failed`), so a retried request always stays inside the idempotency ring.

### 12.4 Admin API

Base `/v1/admin`. A request is authenticated by an operator session cookie (with the CSRF rules of `SEC-05`) or, where §10.3 allows it, by an API key. *Permission* columns use: a permission name; **any** for every operator with a `full` session; **public** for no authentication; **(reauth)** for recent authentication (`SEC-06`). Unknown body fields are `400 validation_failed`. An endpoint whose *Request → response* column shows no request body takes an empty body; the request still carries the headers of `SEC-05`.

**Address allow-list** (`SEC-26`). While `AYUMI_ADMIN_ALLOWED_ADDRESSES` lists address ranges, every request whose path is `/v1/admin` or starts with `/v1/admin/` — `/meta`, sign-in, token redemption and requests authenticated by an API key included, with any method and whether or not a route exists — answers `403 address_not_allowed` unless its client address lies in one of the ranges. The check comes before every other rule of this section.

**Session states** (`SEC-04`). A session is in one of three states and reaches only the endpoints listed for it; any other request answers `403 mfa_enrollment_required` or `403 mfa_required`. A `full` session on an endpoint reachable only in a pending state answers `409 invalid_state`.

| State | When | Reachable endpoints |
|---|---|---|
| `pending_enrollment` | signed in with a password or through single sign-on, second factor required but not enrolled | `GET /auth/session`, `POST /auth/mfa/enroll`, `POST /auth/mfa/confirm`, `POST /auth/passkeys/registration-options`, `POST /auth/passkeys`, `POST /auth/logout` |
| `pending_mfa` | signed in with a password or through single sign-on, second factor enrolled | `GET /auth/session`, `POST /auth/passkeys/authentication-options`, `POST /auth/mfa/verify`, `POST /auth/logout` |
| `full` | fully signed in | everything the operator's permissions allow |

**Meta and authentication**

| Method | Path | Permission | Request → response |
|---|---|---|---|
| `GET` | `/meta` | public | → `MetaResponse` |
| `POST` | `/auth/login` | public | `{ email, password }` → `{ state: SessionState }` and the session cookie; while password sign-in is off, only the recovery owner can pass (`SEC-28`) |
| `POST` | `/auth/sso/start` | public | → `{ authorizationUrl: string }` and the flow cookie (`SEC-27`); `404 not_found` while single sign-on is not configured, `503 unavailable` while the issuer cannot be read |
| `POST` | `/auth/sso/callback` | public | `{ code, state }` → `{ state: SessionState }` and the session cookie (`SEC-27`); `401 unauthenticated` for every refusal, `404 not_found` while single sign-on is not configured, `503 unavailable` while the issuer cannot be read |
| `GET` | `/auth/session` | any state | → `SessionResponse` |
| `POST` | `/auth/mfa/verify` | `pending_mfa` | `{ code }` (TOTP or recovery code) or `{ passkey }` (an `AuthenticationResponseJSON`, `SEC-29`), exactly one → `{ state: "full" }` |
| `POST` | `/auth/mfa/enroll` | `pending_enrollment`, or any (reauth) | → `{ secret: string; otpauthUri: string }`; stores a candidate secret |
| `POST` | `/auth/mfa/confirm` | `pending_enrollment`, or any (reauth) | `{ code }` → `{ state: "full"; recoveryCodes: string[] }` (shown once) |
| `POST` | `/auth/mfa/recovery-codes` | any (reauth) | → `{ recoveryCodes: string[] }`; invalidates the earlier codes and leaves sessions unchanged; `409 invalid_state` without a second factor |
| `POST` | `/auth/mfa/disable` | any (reauth) | → `204`; removes the authenticator app, every passkey and the recovery codes; `409 invalid_state` when the second factor is required or none is enrolled |
| `DELETE` | `/auth/mfa/totp` | any (reauth) | → `204`; removes the authenticator app only; `409 invalid_state` when none is registered, or when it is the last second factor while the second factor is required |
| `POST` | `/auth/passkeys/registration-options` | `pending_enrollment`, or any (reauth) | → `{ publicKey: PasskeyCreationOptions }`; stores a registration challenge (`SEC-29`); `409 limit_exceeded` with 10 passkeys |
| `POST` | `/auth/passkeys` | `pending_enrollment`, or any (reauth) | `PasskeyRegistrationRequest` → `{ state: "full"; passkey: Passkey; recoveryCodes?: string[] }`; `recoveryCodes` (shown once) only when the operator had no second factor before |
| `GET` | `/auth/passkeys` | any | → `{ items: Passkey[] }` |
| `DELETE` | `/auth/passkeys/:id` | any (reauth) | → `204`; `409 invalid_state` when it is the last second factor while the second factor is required |
| `POST` | `/auth/passkeys/authentication-options` | `pending_mfa`, or any | → `{ publicKey: PasskeyRequestOptions }`; stores an authentication challenge (`SEC-29`); `409 invalid_state` without passkeys |
| `POST` | `/auth/reauth` | any | `{ password, code?, passkey? }` → `{ reauthUntil: string }`; while a second factor is enrolled exactly one of `code` (TOTP or recovery code; a recovery code is used up) and `passkey` (an `AuthenticationResponseJSON` for an authentication challenge of this session) is required; both are ignored otherwise |
| `POST` | `/auth/password` | any (reauth) | `{ newPassword }` → `204` and a re-issued session cookie; ends the operator's other sessions |
| `GET` | `/auth/sessions` | any | → `{ items: OperatorSession[] }` |
| `DELETE` | `/auth/sessions/:id` | any | → `204` (own sessions only) |
| `POST` | `/auth/logout` | any state | → `204` |
| `POST` | `/auth/token/inspect` | public | `{ token }` → `{ kind: "invitation" \| "reset"; email: string; expiresAt: string }`; `404 not_found` when the token is unknown, expired, used or superseded |
| `POST` | `/auth/token/redeem` | public | `{ token, password, displayName? }` → `{ email: string }`; the operator then signs in; `404 not_found` as for `inspect` |

```ts
type SessionState = 'pending_enrollment' | 'pending_mfa' | 'full'
type EnvKind = 'production' | 'staging' | 'test' | 'development'
interface MetaResponse {
  environment: string; kind: EnvKind; version: string; timezone: string
  mfa: 'required' | 'optional'; approval: 'required' | 'off'
  singleSignOn: 'on' | 'off'                      // 'on' while AYUMI_OIDC_ISSUER is set (SEC-27)
  passwordSignIn: 'on' | 'off'                    // AYUMI_PASSWORD_SIGN_IN (SEC-28)
  push: 'on' | 'off'                              // 'on' while AYUMI_PUSH_FCM_PROJECT_ID is set (§7.12)
}
interface SsoCallbackRequest { code: string; state: string }   // code: 1–2048 visible ASCII characters; state: 43 base64url characters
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

`RegistrationResponseJSON` and `AuthenticationResponseJSON` are the JSON forms of a Web Authentication credential with base64url fields: `{ id, rawId, type: "public-key", response: { clientDataJSON, attestationObject, transports?, authenticatorData?, publicKey?, publicKeyAlgorithm? }, authenticatorAttachment?, clientExtensionResults? }` and `{ id, rawId, type: "public-key", response: { clientDataJSON, authenticatorData, signature, userHandle? }, authenticatorAttachment?, clientExtensionResults? }`. `id` equals `rawId`; the limits of `SEC-29` apply to the decoded bytes; any other member is `400 validation_failed`; `authenticatorData`, `publicKey` and `publicKeyAlgorithm` of a registration are ignored, because the attestation object carries them.

A second factor being changed with a `full` session works on a candidate: `enroll` stores a new secret next to the active one, and only a successful `confirm` replaces the active secret, invalidates the earlier recovery codes, re-issues the acting session and ends the operator's other sessions (`SEC-04`). `confirm` without a candidate is `409 invalid_state`. `GET /auth/sessions` lists pending sessions too. The CSRF token of a session never changes (`SEC-05`), so the console reads it once from `GET /auth/session` after signing in.

A passkey is a second factor next to the authenticator app (`SEC-29`). `POST /auth/passkeys` completes the sign-in of a `pending_enrollment` session like `confirm`. With a `full` session it is a change of second factor: it re-issues the acting session and ends the operator's other sessions (`SEC-04`); so do `DELETE /auth/passkeys/:id` and `DELETE /auth/mfa/totp`. A credential that fails the checks of `SEC-29` at `POST /auth/passkeys` answers `400 validation_failed` (path `credential`) and, like a wrong code at `confirm`, is not a second-factor failure under `SEC-02`; a credential id that the operator already has answers `409 already_exists`. Removing the last second factor while the second factor is optional also removes the recovery codes and the user handle.

A wrong password, code or passkey at `POST /auth/reauth` and a wrong code or passkey at `POST /auth/mfa/verify` answer `401 unauthenticated`; the session stays until a limit of `SEC-02` revokes it, so a client tells the two cases apart with `GET /auth/session`. A code at `POST /auth/mfa/confirm` that does not match the candidate secret answers `400 validation_failed` (path `code`); it is not a second-factor failure under `SEC-02`, because that secret was shown to the same session.

`SessionResponse.operator` is returned in every session state, so the console shows who issued the invitation or reset (`credentialsIssuedByName`, `SEC-07`) as soon as the password step has passed.

**Campaigns**

| Method | Path | Permission | Request → response |
|---|---|---|---|
| `GET` | `/campaigns?status=&q=&counts=` | `campaign:read` | → `Page<CampaignSummary> & { counts?: Record<Exclude<Campaign['status'], 'archived'>, number> }`, newest first; `q` matches the name, ASCII case-insensitively |
| `POST` | `/campaigns` | `campaign:write` | `CampaignInput` → `CampaignWriteResponse` |
| `GET` | `/campaigns/:id` | `campaign:read` | → `{ campaign: Campaign }` |
| `GET` | `/campaigns/:id/live` | `campaign:read` | → `LiveSnapshot`; `404` when never published |
| `PUT` | `/campaigns/:id` | `campaign:write` | `CampaignInput` with `version` → `CampaignWriteResponse` |
| `POST` | `/campaigns/:id/duplicate` | `campaign:write` | → `CampaignWriteResponse` (a new draft named `<name> (copy)`, the original name shortened so that the result fits 120 characters, with the duplicating operator as its only editor) |
| `POST` | `/campaigns/:id/submit` | `campaign:submit` | `ActionInput` → `{ campaign }` |
| `POST` | `/campaigns/:id/withdraw` | `campaign:read`, then §7.9 | `ActionInput` → `{ campaign }` |
| `POST` | `/campaigns/:id/approve` | `campaign:approve` (reauth when solo) | `ActionInput` → `{ campaign }` |
| `POST` | `/campaigns/:id/reject` | `campaign:approve` | `ActionInput` with `note` → `{ campaign }` |
| `POST` | `/campaigns/:id/publish`, `/pause` | `campaign:publish` | `ActionInput` → `{ campaign }` |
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
  position: Layout['position'] | null              // layout position of the working copy's first enabled variant (array order); null when none is enabled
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

`CampaignSummary.position` is `Layout['position']` of the first enabled variant of the working copy, in array order, and `null` when no variant is enabled. `counts` gives, for every campaign status except `archived`, the number of campaigns in that status, **whatever `status` and `q` the request carries**, so that tabs and the navigation can show numbers without a request of their own. It is present only in the answer to a request that carries `counts=true` and no `cursor`; a request with a `cursor` gets no `counts` whatever `counts` says, and a request without `counts=true` reads only the documents of the listing. The counts come from the campaigns of `CAMPAIGN` (at most 500, §15.3); this reading has its own limit of 500 documents of `CAMPAIGN`, is not part of the 2,000 documents that the listing itself examines (§12.1), and does not read again a page of `CAMPAIGN` that the listing has already read. Archived campaigns are not counted, and nothing of `CAMPAIGN_ARCHIVE` is read for `counts`.

`Removal.name` is the name of what was removed (an element, attribute, property, at-rule or limit), never author content. `explain` evaluates one campaign for one profile with Core's decision function and writes nothing. With `target: "working"` it evaluates the working copy as if it were published, with the current segment rules and the live experiment revision (1 when never published); `target: "live"` without a live snapshot answers `skipped` with reason `not_published`.

**Images**

| Method | Path | Permission | Request → response |
|---|---|---|---|
| `GET` | `/images?limit=&cursor=` | `campaign:read` | → `ImageList`, newest first |
| `POST` | `/images` | `campaign:write` | `ImageUpload` → `{ image: Image; created: boolean }` |
| `DELETE` | `/images/:id?force=` | `campaign:write`; with `force=true` also `campaign:archive` (reauth) | → `204`; `409 image_in_use` when campaigns name the image and `force` is not `true` |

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

Uploaded images are defined in §8.8, which also lists every reason an upload or a deletion is refused. An upload is a JSON body like every other admin write (`SEC-05`); the file travels as base64 inside it and nothing but its bytes decides its type. `ImageList` is a `Page<Image>` with the current usage and the limits of the environment; it holds the images in every state and the usage counts them all; `limits.maxTotalBytes` is 0 while upload is off. `force` is `true` or absent; any other value is `400 validation_failed`. Uploads and deletions of one operator share a limiter (burst 30, one per second) and answer `429 rate_limited` beyond it. An upload that stores an image is recorded as `image.upload` with the details `{ type, bytes, width, height }`, a deletion as `image.delete` with `{ bytes, forced }` and, when `forced` is true, `campaigns`, the ids of the campaigns that named the image; both carry the target `{ type: "image", id, label: name }`. An upload of an image that is already stored changes nothing and is not recorded.

**Push campaigns** (§7.12–§7.15; every endpoint answers `404 not_found` while push is not configured)

| Method | Path | Permission | Request → response |
|---|---|---|---|
| `GET` | `/push-campaigns?status=&q=` | `campaign:read` | → `Page<PushCampaignSummary>`, newest first; `q` matches the name, ASCII case-insensitively |
| `POST` | `/push-campaigns` | `campaign:write` | `PushCampaignInput` → `{ pushCampaign: PushCampaign }` |
| `GET` | `/push-campaigns/:id` | `campaign:read` | → `{ pushCampaign: PushCampaign; registeredDevices: { ios: number; android: number } }` |
| `PUT` | `/push-campaigns/:id` | `campaign:write` | `PushCampaignInput` with `version` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/duplicate` | `campaign:write` | → `{ pushCampaign }` (a new draft named as §12.4 names a duplicated campaign) |
| `POST` | `/push-campaigns/:id/submit` | `campaign:submit` | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/withdraw` | `campaign:read`, then §7.13 | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/approve` | `campaign:approve` (reauth when solo) | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/reject` | `campaign:approve` | `ActionInput` with `note` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/publish`, `/cancel`, `/stop` | `campaign:publish` | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/archive` | `campaign:archive` | `ActionInput` → `{ pushCampaign }` |
| `POST` | `/push-campaigns/:id/test` | `campaign:publish` | `{ visitorId: string }` → `{ test: PushTest }` (`202`) |
| `GET` | `/push-campaigns/:id/tests` | `campaign:read` | → `{ tests: PushTest[] }`, the test sends of the last 24 hours, newest first, at most 20 |
| `GET` | `/analytics/push-campaigns/:id` | `analytics:read` | → `PushReport` (§7.15) |
| `GET` | `/push/status` | `settings:read` | → `PushStatus` |
| `GET` | `/export/status` | `settings:read` | → `ExportStatus` (§11.7) |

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

`POST /push-campaigns` and `/duplicate` answer `201`. The due entry of a campaign that is `scheduled` or `sending` is repaired by every read of it through this API, as the `LIVE` entry of §15.3. Each action is audited as `push.<action>`.

**Segments and event names**

| Method | Path | Permission | Request → response |
|---|---|---|---|
| `GET` | `/segments?q=` | `segment:read` | → `Page<Segment>`, ordered by name; `q` matches the name, ASCII case-insensitively, before paging |
| `POST` | `/segments` | `segment:write` | `{ name, description?, rule }` → `{ segment }` |
| `GET` | `/segments/:id` | `segment:read` | → `{ segment: Segment; usedBy: SegmentUsage[] }` |
| `PUT` | `/segments/:id` | `segment:write` | `{ name, description?, rule, version }` → `{ segment }` |
| `DELETE` | `/segments/:id?version=` | `segment:write` | → `204` |
| `GET` | `/event-names` | `segment:read` | → `{ items: EventName[] }` |
| `DELETE` | `/event-names/:name` | `segment:write` | → `204`; `409 segment_in_use` when referenced |

```ts
interface SegmentUsage { campaignId: string; name: string; status: Campaign['status']; working: boolean; live: boolean; liveRuleDiffers: boolean }
interface EventName { name: string; source: 'referenced' | 'server' | 'observed'; firstSeenAt: string }
```

**Analytics, feed and profiles**

| Method | Path | Permission | Request → response |
|---|---|---|---|
| `GET` | `/analytics/overview?from=&to=` | `analytics:read` | → `OverviewResponse` |
| `GET` | `/analytics/campaigns` | `analytics:read` | → `Page<CampaignReportRow>`: campaigns in the live set, by priority |
| `GET` | `/analytics/campaigns/:id?revision=&from=&to=&format=` | `analytics:read` | → `CampaignReport`, or CSV when `format=csv`; `revision` defaults to the newest; an unknown campaign or a revision that was never published is `404` |
| `POST` | `/feed/watch` | `event:read` | → `{ until: string }` |
| `GET` | `/feed?type=&name=` | `event:read` | → `Page<StoredEvent>`, newest first, last 24 hours |
| `POST` | `/profiles/lookup` | `profile:read` | `{ subject: Subject }` → `ProfileLookupResponse`; `404` when unknown |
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

- Visitor and user ids travel only in request bodies, never in URLs, so they cannot end up in access logs (`PRIV-02`). The `handle` is an authenticated, encrypted reference to the profile id, bound to the session that made the lookup, and needs no storage (`h1.` + base64url of a random 96-bit nonce followed by AES-256-GCM under `K_handle` over the canonical JSON `{ e: <expiry, epoch ms>, p: <profile id> }`); an expired or invalid handle, or one used by another session, is `400 validation_failed`. The cursors of `/profiles/events`, `/profiles/export` and `/profiles/erase` are encrypted and authenticated under `K_handle` and bound to the profile, the endpoint and the handle of the lookup, so a cursor ends with its handle and a new lookup starts from the beginning; any other cursor is `400 validation_failed`.
- A page of `/profiles/events` or `/profiles/export` examines at most 2,000 stored documents (§12.1) however many devices the profile has: it reads one group of at most 100 device partitions in the order of §11.4, and its cursor continues within that group and then with the next one, so no event is left out. The cursor keeps the first and last device of its group: a continued page reads exactly the device records in that range, and the next group starts after the last of them, so a device record added or removed between pages neither repeats nor drops events. When device records added inside that range would make the group larger than 100 device partitions, the call answers `409 version_conflict` and the reader starts again with a new lookup.
- **Erasure** runs in resumable pages, in this order, and every step is idempotent: (1) for each device record — the events of that visitor's partition that the history rule of §11.4 selects, then the visitor's push device and its token index entry (§7.12), then the link `PROFILE#v:<visitorId>` if it still points to this profile, then the device record itself; an anonymous profile's own push device is deleted before step 2; (2) the events of the profile's own partition; (3) the profile document, last. `done` is true only after step 3, and `cursor` is `null` exactly when `done` is true. Because the profile goes last, an interrupted erasure is found again by a new lookup; a call with a new handle starts at step 1 and skips what is already gone. An anonymous profile uses steps 2 and 3; when its document has become a link since the lookup, the link is kept, because the merged data now belongs to the identified profile, which a new lookup finds. An event document that cannot be parsed is erased by the step that meets it. When the link of step 1 still points to the profile after 5 conditional deletes, the call answers `503` without advancing.
- Aggregates are not changed by an erasure: they contain no identifiers. Live-feed copies expire within 24 hours. Erased data remains restorable from the database's point-in-time recovery until that backend's recovery window has passed; the README states the window for each cloud.
- With export enabled, each step of an erasure that erases events first writes the erasure entry of §11.7, and the export worker leaves the erased profiles' rows out of every later file. Rows already exported stay in the export store until its lifecycle rule deletes them, `AYUMI_EXPORT_RETENTION_DAYS` after their file was written (the rule runs asynchronously, up to about a day later); export buffer documents keep them, pseudonymized, until they expire 72 hours after the end of their hour; the erasure entry keeps only keyed values and expires after the event retention (at least 4 days). Copies the operator loaded elsewhere are removed by the operator with the erasure rows. The erasure entry is written also while export is off (§11.7); an erasure made while export is off reaches neither files written earlier nor copies loaded elsewhere. With export enabled, the console's erasure confirmation names the number of days; when the console cannot read the export status, the confirmation says that exported rows may remain until the store deletes them.

**Operators, API keys, audit, settings, import / export**

| Method | Path | Permission | Request → response |
|---|---|---|---|
| `GET` | `/operators` | `operator:read` | → `{ items: Operator[] }` |
| `POST` | `/operators/invitations` | `operator:manage` (reauth) | `{ email, role, displayName? }` → `{ operator: Operator; token: string; expiresAt: string }` |
| `DELETE` | `/operators/:id/invitation` | `operator:manage` | → `204`; removes an operator that is still `invited` |
| `PATCH` | `/operators/:id` | `operator:manage` (reauth) | `{ role?, status?: "active" \| "disabled", version }` → `{ operator }`; `409 invalid_state` when `status` is already the current one |
| `POST` | `/operators/:id/reset-credentials` | `operator:manage` (reauth) | → `{ token: string; expiresAt: string }` |
| `GET` | `/api-keys` | `apikey:manage` | → `{ items: ApiKey[] }` |
| `POST` | `/api-keys` | `apikey:manage` (reauth) | `{ name, scopes, expiresInDays }` → `{ apiKey: ApiKey; secret: string }` |
| `DELETE` | `/api-keys/:id` | `apikey:manage` | → `204` (revokes) |
| `GET` | `/audit-logs?action=&actor=` | `audit:read` | → `Page<AuditEntry>`, newest first |
| `GET` | `/audit-logs/verify?fromSeq=&limit=` | `audit:read` | → `AuditVerification` (`SEC-75`) |
| `GET` | `/settings` | `settings:read` | → `SettingsResponse` |
| `GET` | `/installation` | `settings:read` | → `InstallationStatus` |
| `POST` | `/export` | `campaign:read` + `segment:read` | `{ campaignIds: string[] }` (1–50) → `ImportBundle` |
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

- No secret is ever returned by `/settings`. Invitation and reset tokens are returned once; invitations and resets are outside campaign delivery, so the issuer hands the link `<public URL>/admin/#/redeem?token=…` to the person through a channel of their choice. The token sits in the URL fragment and is never sent to a server as part of a URL. The console keeps the token only in memory and replaces the location, so the token leaves the address bar and the history; a reload needs the link again.
- `reset-credentials` answers `409 invalid_state` for an operator that is not `active`. Issuing a reset ends the target's sessions (§10.2); the old password keeps working until the reset is redeemed. What redeeming an invitation or a reset changes is defined in `SEC-07`; `displayName` is accepted only for an invitation (`400 validation_failed` for a reset). An invalid, expired, replaced or used token is `404 not_found` at `inspect` and `redeem`.
- A serialized `ImportBundle` is at most 4 MiB. `POST /export` answers `409 limit_exceeded` when the selected campaigns exceed that, with one detail `{ path: "campaignIds", message: "<n>" }`, where `<n>` is the number of campaigns (in request order) that fit; the console then exports in several bundles. A selected campaign that references a segment that no longer exists makes the export `409 invalid_state` with the index of that campaign in `details`; the reference is never dropped, since dropping an excluded segment would widen the audience.
- **Import bundles** (also produced by `ayumi-cx migrate`). Inside a bundle, the segment lists of `targeting.segments` hold `ref` values instead of ids; a `ref` is 1–128 printable ASCII characters without spaces. Import creates new `draft` campaigns and new segments; a segment whose name already exists is reused unchanged. Nothing is published by an import. With `dryRun=true` nothing is written and the result shows what would happen. A campaign with `problems` is not created; the others are. An import that would exceed 200 segments or 500 campaigns is `409 limit_exceeded` and writes nothing. A bundle carries no image files: content names uploaded images by URL. In the environment it came from those URLs keep working. In an environment with another public origin the sanitizer removes them and the result reports it like every other removal, until the same files are uploaded there and inserted again. Where the public origin is the same but the images are not stored — an environment that was built again — the images have to be uploaded before the bundle is imported, because content that names an image that is not stored is refused (§7.9).

### 12.5 Server-to-server segment matching (API key, scope `segment:match`)

`POST /v1/server/segments/match` with `Authorization: Bearer ayk_…`:

```ts
interface SegmentMatchRequest {
  segments: string[]                      // 1–10 distinct segment ids
  subjects: Subject[]                     // 1–100 (§12.3)
}
interface SegmentMatchResponse { results: SegmentMatch[] }   // one per subject, in the order of the request
interface SegmentMatch {
  known: boolean                          // false when the subject has no profile
  matched: string[]                       // the requested segments whose rule holds, in the order of the request
}
```

The application backend asks which of its people belong to which segments, and acts on the answer itself — for example by notifying them through a delivery channel of its own. Ayumi answers the request and sends nothing to any other host (P1). Push notifications that Ayumi sends itself are push campaigns (§7.12); this endpoint does not send.

- Each segment is evaluated with its **current** rule (§6.3) and `ctx = { now, timezone, outsideVisit: true }` (§6.2). A rule that cannot be evaluated matches nobody. A requested id that is not a segment of the environment is `400 validation_failed` with one detail per such id (`path: "segments.<index>"`); nothing is evaluated.
- A subject is resolved like any other read of a profile (§5.3): a linked visitor is answered with the profile of its user. A subject without a profile is answered with `known: false` and no matches; no rule is evaluated against an empty profile. A user id that is not valid (§3.2) is `400 validation_failed`.
- The response never repeats an identifier; the position in `results` is what ties an answer to its subject. Unknown fields are rejected with `400 validation_failed`.
- Apart from what resolving a visitor's link involves (§5.3), the request writes nothing: no profile, event or counter is created or changed. It is not written to the audit log request by request — a nightly run over every user would bury the entries that matter; the creation of the key is recorded (`SEC-70`) and its `lastUsedDay` shows that it is in use.
- Limits: the per-address request limiter of §12.2 runs before the API key is looked up; then a token bucket per key that counts **subjects**, burst 2,000, refill 200 per second.
- Storage budget with a warm decision cache: one read per requested segment, at most one per user subject and at most two per visitor subject. A subject that appears more than once is read once.
- To measure what it did with an answer, the backend reports a custom event through §12.3 (for example one that says a notification was sent). A segment can then leave out people who were notified recently, and a campaign goal can count what followed.

---

### 12.6 Subscriber e-mail delivery

Delivery is optional. The operator configures a sender address, a transport for the environment's cloud and a recipient limit per UTC calendar month. AWS uses SES, Azure uses Communication Services Email and Google Cloud uses a fixed SMTP relay. Transport endpoints and credentials belong to the operator and cannot be chosen by a recipient or campaign.

The company's backend calls `POST /v1/server/email/contacts` with the dedicated `email:write` scope, a verified user id and mailbox, consent status and observation time. Only existing identified profiles qualify. Mailboxes are encrypted separately from analytics, bound to the profile and covered by profile export and erasure. Unsubscribe and permanent mailbox rejection stop delivery. Replaying an older registration cannot restore consent.

In the console, an operator reviews the sender and creates an immutable draft with all subscribers or a segment, a subject and a plain text body. Publication requires a publisher and recent authentication. When two-person approval is enabled the creator cannot approve. Approval freezes the segment rule. Before dispatch, the sender checks eligibility and consent, reserves a per-campaign recipient receipt and a slot in the environment's monthly budget, then sends a single message with an unsubscribe link. An uncertain delivery is never automatically repeated. Provider acceptance does not imply inbox delivery.

Contact enrollment and its reverse index expire by the profile retention deadline recorded at enrollment. Subsequent enrollment requires a fresh consent observation. Rejection takes precedence over an opt-out at the same time. For later provider bounces or complaints the backend records `rejected`. A result marked accepted means that the provider accepted the send request.

| Endpoint | Access | Operation |
| --- | --- | --- |
| `POST /v1/server/email/contacts` | `email:write` | Submit `{userId,address,status,observedAt}`. Status is `subscribed`, `unsubscribed` or `rejected`. |
| `GET /v1/admin/email` | `campaign:read` | Sender, monthly limit and a page of drafts or delivery counts. |
| `POST /v1/admin/email` | `campaign:write` | Create `{subject,body,segmentId}`. A null segment selects all eligible recipients. |
| `POST /v1/admin/email/:id/approve` | `campaign:publish` with recent authentication | Approve the saved draft for dispatch. |
| `POST /v1/email/unsubscribe` | Bearer of the encrypted link token | Submit `{token}` after confirmation. Opening the link makes no change. |

## 13. Admin console

A single-page application served under `/admin/` on the same origin as the API, with hash-based routing (it works from plain object storage). The user interface is available in English and Japanese, chosen from the browser language with a manual switch that is remembered on the device. The theme (light or dark) can be chosen by hand and is remembered too (§13.1). Supported browsers are the current and previous major versions of Chrome, Edge, Firefox and Safari.

| Area | Requirements |
|---|---|
| **Shell** | The top bar (the `banner` region) shows an **environment badge** on every screen including sign-in: the environment name and its kind from `/meta`, written as text and colored by kind (`production` red, `staging` amber, `test` violet, `development` blue). Navigation shows only areas the operator may open. Language, theme, collapsing the navigation and sign-out are in the account menu; the console also offers a search-and-run dialog (§13.1). Standing notices appear while two-person approval is `solo` or `off`, while identity verification is `unverified` and while the second factor is `optional`; they are always visible as text, in the places and forms of §13.1. Idle sessions sign out with a notice: once the session's `expiresAt` has passed, the console checks `GET /auth/session` with a background request and signs out on `401`. Requests made by timers carry `X-Ayumi-Background: 1` (`SEC-04`). When the API answers `403 address_not_allowed` (`SEC-26`), the console says, in place of the sign-in or the page, that it cannot be used from the current network and that the allowed addresses are part of the environment's configuration. |
| **Sign-in** | E-mail and password; while `singleSignOn` is `on`, a button that signs in with the company account (§13.1); second-factor step with a passkey or a code (§13.1); forced enrollment with a passkey or with an authenticator app — a QR code drawn by the console's own encoder and the secret for manual entry — then a one-time display of recovery codes; redemption of an invitation or reset link. The sign-in button can always be pressed (§13.1). After a reset or invitation the first sign-in shows who issued the credentials. |
| **Dashboard** | Date range, written out in words together with the time zone of the aggregation, and an optional comparison with the preceding period; events, sessions and new profiles per day as one chart that the operator switches between the measures, with active profiles shown beside new profiles; top custom events; summary of live campaigns with exposure, click rate, conversion rate and the difference from the holdout (§13.1). A getting-started checklist (install a client → first event received → create a campaign → publish) is shown to operators who hold `settings:read` until the first campaign is published, and it is the main content of the screen while the range holds no events. It is built from `GET /installation`: a client counts as installed when any platform has a last accepted or rejected request, the first event as received when any platform has a last accepted request, a campaign as created when `GET /campaigns` returns one or `firstCampaignPublished` is true, and the last step as done when `firstCampaignPublished` is true. |
| **Campaigns** | List with status tabs and a name filter, figures per row, and a side panel with a summary of one campaign (§13.1). Editor with sections: basics (name, description, priority, coexistence), audience (platforms, audience type, device types, segments, inline rule builder, page / screen rules), trigger and frequency, schedule, variants (allocation controls that always show the resulting holdout share; per-variant HTML and CSS editors with a **live preview**, layout options, accessible label, starter templates, insertion of an uploaded image), goal. Actions follow §7.9: an action the operator's permissions do not allow is not shown, and an action that the campaign's state or the approval rules block is disabled with an explanation. Sanitization results and warnings are shown inline. A campaign in review is read-only and marks every section that differs from the live snapshot. Before a campaign is published the console shows what publishing does, and afterwards it says that the campaign is live (§13.1). Dialogs: pair a preview device by entering its code; explain why a given visitor does or does not get the campaign; import and export bundles (import shows the dry-run result before anything is created). |
| **Live preview** | Renders `renderPreviewDocument` from Core — the same sanitizer, frame and layout rules that clients use — in an `<iframe sandbox>` without script execution, at desktop and mobile widths, with sample values for template variables. Images from the environment's own origin, uploaded images among them, are shown. |
| **Images** | For operators who hold `campaign:read`. The usage against the limits (number of images and total size). A list, newest first, that shows for each image a thumbnail loaded from the image's own URL, its name, type, pixel size, byte size, who uploaded it and when, and a control that copies its URL; an image that is not `stored` is marked as unfinished and shown without a thumbnail. With `campaign:write`: upload by choosing files with a labelled file control — the console checks the files before sending and explains a refusal in plain words (unsupported kind of file, damaged file, too many pixels, contains GPS fields, limit reached). Next to the control the console says that anyone who knows the address of an uploaded image can fetch it from the moment it is stored, and that information such as the camera model and the time stays in the file (`PRIV-14`). Deletion follows a confirmation that says how long copies can outlive it (§8.8). When the API answers `409 image_in_use` the console lists the campaigns that still name the image, and offers an operator who also holds `campaign:archive` to delete it all the same after recent authentication, naming the campaigns whose messages will lose the image. Upload is not offered while `limits.maxTotalBytes` is 0. The campaign editor opens the list of `stored` images in a dialog; choosing an image inserts, at the cursor of the HTML editor, an `<img>` element with the image's URL, the alternative text the operator entered (empty by default), and the image's `width` and `height`. |
| **Campaign report** | Revision selector; per-arm table with the metrics of §11.2, marked as approximate; daily chart; CSV download. |
| **Push notifications** | Shown while `MetaResponse.push` is `on`, for operators who hold `campaign:read`. List with status tabs and a name filter, showing the time in the reporting time zone, the platforms and the sent and opened counts. Editor with sections: basics; who receives it (platforms, audience type, segments) with the sentence that only devices which allow notifications and opened the app in the last 60 days receive it; text (title, body, optional link) with a preview of a generic notification card that cuts the text where phones typically do and says that the real look depends on the device; timing (as soon as it is approved, or a local date and time in the reporting time zone, with the sentence that sending starts within `tickMinutes` minutes of it); the frequency cap written as a sentence. Problems of §7.12 are explained in plain words, among them that e-mail addresses and card numbers are refused because the text travels through Google's and Apple's servers. Actions follow §7.13 with the pattern of the campaign editor; before `approve` or `publish` the console names the time, the registered devices of the chosen platforms from `registeredDevices`, says that a sent notification cannot be taken back and, when the registered devices exceed what the daily limit leaves today, that sending may finish on a later day; `stop` says that devices not reached yet will not receive it. For `draft` and `in_review` the editor offers a test send to one visitor id for operators who hold `campaign:publish`, says that it skips approval and reaches only that device, and lists the test sends of the last 24 hours with their outcome, each labelled as a test. Report: per platform and in total the counters of §7.15 with their plain names, the open rate with its interval, daily opens, the failure reason in words, all marked as approximate where §4.4 applies. The Settings screen shows whether push is available, the Firebase project id, that Google is reached with the cloud identity and no key file, the registered devices against `maxDevices`, today's examined devices against the daily limit, the time of the last heartbeat with a warning when it is older than two hours, and a short snippet per app platform for `setPushToken` and `pushOpened`. |
| **Segments** | List with a name filter that applies 250 ms after typing stops (`q` of §12.4), and rule builder covering every condition kind of §6, with suggestions from the event-name registry; where the segment is used and which live campaigns still run with an earlier rule. No audience-size estimate: nothing scans profiles. |
| **Events** | Live feed with type and name filters (§11.3), labelled as a sample that is collected only while the screen is open; it can be paused, and a row opens a side panel with the whole event (§13.1). |
| **Profiles** | Lookup by visitor id or user id; properties (pseudonymized values are shown as such), counters, devices, segment memberships, campaign states, history; export and erase, with a confirmation that names the consequences and requires typing a word. |
| **Team** | Operators with status and role, invitations (the link is shown once), role change, disable, credential reset; who issued each operator's credentials. |
| **API keys** | Create (secret shown once, expiry required), list, revoke. |
| **Audit log** | Filterable list and a chain-verification action. Keeping only the entries that did not succeed shows both outcomes `failure` and `denied`. |
| **Settings** | Read-only effective configuration; per-platform client keys and a copy-ready installation snippet for each `Client` (the text comes from Core's `installationSnippet`, §14.9; the Flutter snippet carries the iOS and Android keys); installation status (§11.5); event-name registry. The web snippet uses the versioned file and integrity value from `/settings`; each time Settings opens and on request, the console also fetches that file when it is on the console's own origin (at most 4 MiB), computes its SHA-384 in the browser and raises an alarm when it differs; a file it cannot fetch is shown as not checked, never as matching. A read-only section shows the export status of §11.7: whether export is configured, the store, the hour exported through, delays and missed ranges, the retention of the files, and that free-text fields are exported as recorded. |
| **Account** | Change password, manage the second factor — passkeys (list, add, delete) and the authenticator app (set up, replace, remove) — and recovery codes, list and revoke own sessions. Re-authentication asks for the password and, while a second factor is enrolled, a passkey or a code. |

The console **MUST NOT** load any resource from another origin, **MUST NOT** contain pricing or commercial-support information, and **MUST** be operable with the keyboard alone.

### 13.1 Behaviour of the shell, the lists and the editor

This section states what the console promises its operators. How it looks (colors, spacing, shapes, icons, arrangement) is not part of this specification, except where a rule below depends on it.

**Remembered on the device.** The console remembers only these choices, in `localStorage` of its own origin: the language (`ayumi.admin.language`), the theme (`ayumi.admin.theme`, `light` or `dark`; no entry means *follow the system*) and a collapsed navigation (`ayumi.admin.nav`, `collapsed`; no entry means expanded). They contain nothing about the operator, the environment or any visitor, and are never sent to a server. One further entry is the only exception: after an operator has read who issued their credentials (§13, Sign-in), the console keeps `ayumi-admin:issuer-acknowledged`, a list of at most 20 entries of the form `<operator id>@<time of issue>`, so that the same notice is not shown again on that device. It holds identifiers of operators and the times at which their credentials were issued and nothing else, is never sent to a server, and is ignored when it cannot be read. A value that cannot be read or is not one of those listed is ignored. The console loads no script from another origin and uses no inline script (`SEC-56`); the theme is applied by its own code before the first screen is drawn.

- **Theme.** The operator chooses *follow the system* (the default), *light* or *dark* in the account menu. The choice applies at once on every screen including sign-in. While it is *follow the system*, the console follows `prefers-color-scheme` as it changes.
- **Navigation.** The operator may collapse the navigation to icons from the account menu. A navigation that the console collapses by itself (in the editors, or on a narrow screen) is not remembered. A collapsed item keeps its name as its accessible name and as a tooltip. Below 768 CSS pixels the navigation is a drawer opened by a button of the top bar. The areas stay grouped (overview, visitors, administration) and a group with no area the operator may open is not shown.
- **Account menu.** The menu is named for the operator and holds the display name, the e-mail address, the full name of the environment, the language selection (a labelled `<select>`), the theme, the navigation collapse, the account page and sign-out. It opens with Enter or Space, moves with the arrow keys, closes with Escape and then returns the focus to the button that opened it.

**Standing notices.** The text of every standing notice **MUST** be visible whenever it applies; a count alone, a color alone or a tooltip alone does not satisfy §13. The notices are shown below the navigation while it is expanded; in the top bar while the navigation is collapsed (the editors, widths from 768 to 1279 pixels); in one line directly under the top bar below 768 pixels; and under the form on the sign-in screen. A notice **MUST NOT** be dismissible and stays while its condition holds. A shortened wording is allowed only when the full sentence is the accessible name and a tooltip; when the notices do not fit, the console shows the first two and a control that reveals the others in full. The settings behind the notices (approval, identity verification, second factor) are fixed by the environment's configuration (§15) and cannot be changed in the console; a notice therefore leads to the read-only *Settings* screen, which shows the effective value, when the operator may open it, and is plain text otherwise. The approval notice is repeated, in full, in the confirmation before publishing (§7.9) while approval is `off`.

**Search and run.** Pressing `Ctrl+K` (`⌘K` on macOS) or the field of the top bar opens a dialog with a search field and a list. The list offers the pages the operator may open, the actions the operator's permissions allow (create a campaign, invite an operator, create an API key, change the language or the theme) and, with `campaign:read`, the three campaigns created most recently (`GET /campaigns?limit=3`, which lists newest-created first, §12.4; requested once per sign-in, when the dialog first opens; signing out discards the list with the other cached data). Typing keeps the entries whose name contains the text, ignoring case, and the number of entries kept, or that none is, is announced as a status. The field has the role `combobox` and the list the role `listbox`, and the active entry is named by `aria-activedescendant`. The arrow keys move, Enter runs the active entry unless an input method is composing text, and Escape closes the dialog and returns the focus. An action or page the operator may not use **MUST NOT** be listed. The dialog makes no request other than the one above.

**Keys.** `Ctrl+S` (`⌘S` on macOS) saves in the campaign and segment editors, exactly as the Save button does: when saving is not possible nothing happens, and the browser's own save dialog does not open there. The control announces it with `aria-keyshortcuts`. The console defines no shortcut made of a single character key (the key chords above are the only ones), so typing never triggers an action.

**Motion.** All movement, scaling and looping animation **MUST** be inside `prefers-reduced-motion: no-preference`. With a preference to reduce motion nothing moves or changes size; changes of color and opacity remain, a spinning indicator is replaced by the words "Loading…", and a finished state is shown at once. No animation carries information that is not also written.

**Times.** A time in a list or a panel is written by its distance from now, in the operator's own time zone: minutes ago within the last hour, hours ago within the same day, "yesterday" with the time, then the date (with the year when it is not the current one). A time in the future is written as the exact time. The exact time stays available in a `<time datetime>` element and a tooltip, and is written in the same time zone together with the name of that zone, so that both forms name the same day and hour. Times that describe an aggregation or a schedule are written with their time zone and are not shortened this way.

**Dashboard.**

- The range is written in words (first day, last day, number of days, the time zone of the aggregation). A choice of range other than the presets opens a pair of date fields.
- *Compare with the preceding period* is an option. While on, the console requests `GET /analytics/overview` once more for the preceding range of the same length (at most 93 days, as for the first request), each time the dashboard opens or the range changes. While off, it makes no such request.
- The three measures (events, sessions, new profiles) are presented as tabs (`tablist`, `tab`, `tabpanel`, the arrow keys move) that switch one chart. Every chart has a table with the same values, reachable by keyboard. With a comparison, each measure shows the preceding period's value and the change as a signed percentage whose direction is also written, never by color alone; when the preceding value is 0 no percentage is shown. The current, unfinished day is marked as such.
- The table of live campaigns is built from one `GET /analytics/campaigns` request (`analytics:read`); without that permission it is not shown. Exposure is `variants.exposedProfiles`, the click rate `variants.clickedProfiles / variants.exposedProfiles` and the conversion rate `variants.conversions / variants.exposedProfiles` (§11.2), all marked as approximate and as counts of profiles for the whole experiment revision. A rate is shown only with at least 30 exposed profiles; below that the cell shows the count of profiles and says that a rate is not shown yet.
- *Difference from the holdout* is the conversion rate of the variants minus that of the holdout, in percentage points, with the holdout's rate beside it. It is shown only when the holdout's share (`holdoutBasisPoints` of the same row) is above 0 and both the holdout and the variants have at least 100 exposed profiles (the floor of the significance rule of §11.2); in the other cases the cell says, in words, that there is no holdout, how many more exposed profiles the holdout or the variants need, that nothing has been displayed yet, or that no conversion has been recorded in either group. It is a plain difference, not a test: the console never writes that a result is significant outside the report (§11.2), which stays the place for that judgement.
- The getting-started checklist shows its current step and the next action, marks finished steps, and disappears when the last step is done.

**Campaign list.**

- The status is chosen with tabs (all, draft, in review, published, paused, archived) and the name filter applies 250 ms after typing stops; the filter field keeps its accessible name *Search by name*. Each tab except *archived* shows its count from the counts that the console last received (`counts` of §12.4), and no count before any have been received; the tab *archived* shows no count. The tab *all* shows the sum of the counts of the statuses other than `archived` (the campaigns that a list without `status` returns, §12.4).
- The console keeps one copy of the counts, shared by the tabs and the navigation, and asks for them (`counts=true`) only with the first request of the list when the list opens and with the first request of the list after a lifecycle action (submit, approve, publish, pause, archive, duplicate, create, import) taken in the list, its side panel or its dialogs, or after the counts were marked as out of date as stated below; the navigation asks as stated below. Switching tabs, filtering by name and loading the next page do not ask for counts, and the tabs keep showing the counts last received.
- Per row: the name (a link that opens the editor), the platforms and trigger, the status as a word, the allocation split into variants and holdout, exposure and click rate (the figures and rules of the dashboard, from the one `GET /analytics/campaigns` request made when the list opens and matched by `campaignId`; in words, never as an empty cell, when there are none: not published yet, nothing displayed yet, loading, could not be loaded), the time of the last change, and a menu of actions (open, report, duplicate, export, archive) limited by §7.9. With `position` (§12.4) the row also draws where the message appears.
- Selecting a row for the bulk export is a check box. The line that offers *export* and *clear selection* is shown only while at least one row is selected and states their number.
- At 1280 pixels and wider, a row has a button, named after the campaign, that opens a side panel with that campaign's summary and closes it again (`aria-expanded`, `aria-controls`). Opening it requests `GET /campaigns/:id` once per campaign and reuses the answer afterwards, and shows the results of the analytics request that is already made. Its actions pass through the same confirmations as in the editor and are limited by §7.9. It shows a reduced picture of the first enabled variant, built like the live preview (§13) but with the height limit of the message box lifted, so that a tall message is seen whole; the picture is a summary, and the editor's live preview is where the message appears as clients lay it out. Below 1280 pixels and on touch screens there is no side panel and a row opens the editor.
- A narrow screen (below 768 pixels) shows each row as a card of a real `table`; every control is at least 44 CSS pixels high and wide.
- The navigation's count of published campaigns is `counts.published` of the shared counts. The number is shown only while the navigation is expanded (below 768 pixels, in the open drawer), never while it is collapsed to icons. The console loads the counts for the navigation the first time it shows the number, with `GET /campaigns?limit=1&counts=true`, unless counts have already been received or the campaign list is open and asks for them itself. A lifecycle action taken in the editor (submit, withdraw, approve, reject, publish, pause, archive, duplicate, create), and an action in the list or the editor that is refused because the campaign changed meanwhile, only marks the counts as out of date: the list asks for them with its next request, and the navigation asks once more the next time it shows the number outside the list. Saving the content of a campaign does not ask for counts. A request that fails is not repeated. Otherwise the navigation shows the counts that the list last received. There is no timer. The count is shown only with `campaign:read` and only when the number is known; while it is not known, no number is shown, not even 0.

**New campaign.** Creating a campaign starts with the template gallery: choosing a template opens the editor of a new campaign whose first variant holds that template, and *Start from blank* opens the editor without one. Nothing is stored before the operator saves.

**Publishing.** Choosing *Publish*, or *Approve*, which publishes the campaign as well (§7.9; also under the single-approver rule), opens a confirmation (`alertdialog`, named by its question) that states in one place where the campaign goes (the environment badge), to whom, when, for which period, the split between variants and holdout, and the goal, and the results of the checks (inputs valid, nothing removed by sanitization); with approval `off` it also states that the campaign is published without review. It says that the campaign can be paused at any time. After the publication succeeded, by either action, a dialog (`dialog`, not only a toast) says that the campaign is live and names it, that figures appear in the report after the first display, and offers *back to the list* and *report*. Escape and a click outside close it and leave the operator in the editor. Its illustration is drawn once, within one second, and appears finished under reduced motion. Publishing is announced to assistive technology when the dialog opens.

**Editor.** While there are unsaved changes the toolbar (`Campaign actions`) states their number, *Publish* is disabled and its reason ("Save your changes first.") is always visible and tied to it with `aria-describedby`; there is only one bar of actions. Saving with an error moves the focus to the first field in error. The preview is redrawn 150 ms after the last input, and the previous document stays on screen until the new one is ready. Below 768 pixels the preview opens over the whole screen and starts at the mobile width; wider screens start at the desktop width. Choosing a section in the list of sections scrolls only the editing area, so that the bar with the status and *Save* stays in view. After a save the editor states what the server removed (§8): a warning that lists each variant and field when something was removed, and one plain line when nothing was. The console reads the session (`GET /auth/session`) again when the editor opens, unless it read the session in the previous 5 seconds or is reading it, and when the API refuses an approval or a publication with `409 self_approval` or `409 approval_required`, so that a change of the approval mode (§7.9) reaches a screen that is already open; it does not ask at intervals.

**Events.**

- The screen refreshes every 5 seconds as in §11.3, states when it was last updated and whether it is receiving or paused, and has a *pause / resume* control. While paused this screen makes no request, neither the poll nor the renewal of the watch (§11.3); the checks of the session of §13 go on. A filter applied while paused is fetched when resuming. Resuming renews the watch (`POST /feed/watch`) and fetches once at once, and the five minutes of the renewal count from that moment. The state is not remembered.
- Rows that arrive are marked as new until the next refresh, with a line, `role="status"`, that states their number once per refresh. The table itself is not a live region.
- While the pointer is over the table or a row is open, the rows do not move: the refresh goes on, arrivals are counted, and a button shows them on request.
- A row has a real button that opens a side panel with the whole event (type, time, platform, page or screen, campaign, identifiers), taken from the rows already held, with *copy as JSON* and, with `profile:read` and when the event has a visitor id, a link to the profile: it opens *Profiles* and looks that visitor id up at once, passing the id in the navigation state, never in the URL, and leaving it out of the history entry once used. A profile identifier in a row is shortened in the middle; its full value is in the panel. The time of a row, the time of the last update and every time in the panel are in the operator's own time zone; the panel writes them with the date and the name of that zone (Times above). The time of a row and the time of the last update are an exception to Times: they are written as the time of day with seconds, without the zone name and not by their distance from now, because the feed is read second by second against what a client has just sent; the time of a row is in a `<time datetime>` element.

**Fixed values in Japanese.** When the console is in Japanese, a value that comes from a fixed list is written by a Japanese name instead of its internal name: the type of an event in *Events* (rows, panel and type filter) and in the summary of a campaign's goal; in the panel of *Events*, the holdout arm, the reason of a dismissal and the render error; in *Settings*, the reason of the last rejected request (§11.5); in *Events* and *Profiles*, the platform; in the panel of *Events*, the experiment revision, as an ordinal. In *Events* the internal name of the type follows in a smaller monospaced font (in the type filter, in parentheses), and in *Settings* the code of the reason follows in parentheses, so that either can be found elsewhere. A value that is not in the list is written as it arrived. In English the internal names are written as they are. The actions of the audit log (§16, `SEC-70`) come from a list that the API writes and the console keeps a Japanese name for each; the table, the panel and the details write the Japanese name with the internal name after it in a smaller monospaced font, an action that is not in the console's list is written as it arrived, and the action filter takes the internal name.

**Sign-in.** The sign-in button is enabled from the start. Pressing it with a required field empty sends nothing, writes the error under that field and moves the focus to the first such field. Field and button names and the second-factor flow are as in §13.

**Single sign-on.** While `MetaResponse.singleSignOn` is `on`, the sign-in screen offers a button labelled *Sign in with your company account* (「会社のアカウントでログイン」) and says next to it that the browser goes to the company's sign-in page and comes back here afterwards. Pressing it calls `POST /auth/sso/start` and moves the browser to the returned `authorizationUrl`. When the console loads with `code` and `state` (or `error`) in its query string, it first replaces the address with `/admin/` without the query, so the code stays out of the history, then sends `POST /auth/sso/callback` and continues with the returned state like a password sign-in. A refusal is explained in plain words: with `error` in the query, that the company sign-in was cancelled or did not finish; for `401`, which does not say why, that the sign-in did not finish or that this e-mail address has no usable operator account in this environment, which an administrator can check; for `503`, that the company's sign-in service could not be reached. While `passwordSignIn` is `off`, the e-mail and password fields are hidden behind a button that says they are for the owner being recovered (`SEC-08`), and the screen says that password sign-in is turned off for this environment.

**Passkeys.** When `SessionResponse.operator.secondFactors.passkeys` is above 0, the second-factor step offers *Verify with a passkey* (「パスキーで確認する」) first and the code field — authenticator app or recovery code — as the other way; the re-authentication dialog does the same next to the password. Enrollment offers *Register a passkey* (「パスキーを登録する」) first while the browser supports Web Authentication (`window.PublicKeyCredential` exists), and the authenticator app as the other way; either ends with the one-time display of recovery codes. The console converts between base64url and binary itself and does not depend on the browser's JSON helpers for credentials. A browser prompt that is cancelled, times out or fails is explained in plain words, and the operator can try again or use a code. On *Account*, adding a passkey asks for a name and proposes *Passkey N* (「パスキー N」), N being one more than the number of passkeys.

---

## 14. Clients

### 14.1 Common requirements

| ID | Requirement |
|---|---|
| `CL-01` | One source file per platform with no third-party dependencies (Flutter: only `shared_preferences` and `webview_flutter`). |
| `CL-02` | Generates the `visitorId` and persists it in first-party storage of the site or app only. No cookies, no fingerprinting (`PRIV-10`). |
| `CL-03` | Session handling as in §4.6. |
| `CL-04` | Automatic collection: `session_start`; page views, dwell and scroll depth (web); screen views, dwell and lifecycle (apps). Each can be disabled by configuration. |
| `CL-05` | The public API of §14.9, with exactly those names. |
| `CL-06` | A **type-safe event** facility: an application declares its events as types with typed properties and records them through it. |
| `CL-07` | Persistent queue of at most 1,000 events and at most 524,288 UTF-16 code units of serialized JSON, whichever is reached first. When full, the oldest event that is neither a campaign event, `push_open` nor `user_link` is dropped (the oldest event when there is none). A storage write that fails is handled the same way: evict by this rule and write once more; if that fails too, the new event is dropped with a debug log. An event that exceeds the size limit on its own is dropped with a debug log and nothing is evicted. |
| `CL-08` | Batching and delivery by the state machine of §14.2. |
| `CL-09` | Retry policy of §14.2. |
| `CL-10` | Decisions, triggers, the gate and rendering as in §9.3, §7.4, §7.6 and §8.6. |
| `CL-11` | Sends only to the configured endpoint, which **MUST** be `https:` except for loopback hosts and carries no user info, query or fragment. No other network access. With an invalid endpoint or client key the client stays inactive; only the first start is honoured. |
| `CL-12` | Debug logging of every queued event, request, response and decision — in the debug build on the web, behind the `debug` option in apps. Off by default. Debug logs never contain the client key, visitor, session or user ids, identity proofs, decision tokens or preview codes. |
| `CL-13` | Never throws into application code: failures are swallowed (and logged in debug mode). Every public call returns immediately. |
| `CL-14` | Local validation with the rules of §3.2: an invalid name or value is dropped with a debug log; a `user_link` whose user id, proof or profile is invalid is dropped as a whole, never sent without the invalid part. The web client checks the name pattern, the reserved prefix, value types and the keys rejected by `SEC-54`, and truncates the page title, and leaves other key rules, counts and other lengths to the server. |
| `CL-15` | URL hygiene of §4.5 on the web client. |
| `CL-16` | Consent, opt-out and Global Privacy Control as in §4.7. |
| `CL-17` | App clients only: `setPushToken` and `pushOpened` (§14.9). The token comes from the app's own Firebase SDK; the client adds no dependency. Registration as in §14.4, opens as in §7.15; the web client has no push. |

### 14.2 Delivery state machine (`CL-08`, `CL-09`)

The transport is in one of `idle`, `sending` or `backoff`. One request is in flight at a time and events are sent in queue order.

- The queue remembers, for every event and for a provisional leave, the `visitorId` it was created under.
- A **batch** is the longest prefix of the queue with at most 20 events, all of the same visitor, whose events total at most 60 KiB of serialized JSON in UTF-8; it always contains at least one event, and its envelope carries the visitor id of its events. Events older than 7 days are removed when a batch is built.
- A **flush** is requested when the queue reaches 20 events; 5 seconds after an event was queued; when the page becomes hidden or the app goes to the background; when a campaign event, `push_open` or `user_link` is queued; when a decision becomes pending; and by `flush()`. In `idle` it sends the first batch. In `sending` it is remembered. In `backoff` it is ignored.
- **Decisions.** A pending decision (§9.3) changes which endpoint a send uses, not when it happens. When the transport is about to send while a decision is pending, it sends `POST /v1/decide` if the batch is the last one of the queue and belongs to the current visitor — or, when the queue is empty, with `events: []` — and `POST /v1/events` otherwise. The first 2xx answer to a decision request settles the decision (an answer whose body cannot be read settles it without messages): its messages are used when its location is still current and the response is not stale (§4.7). A decision is cleared without messages when its 30-second deadline passes or when a decision request is answered with a status that drops the batch.
- A request times out after 10 seconds, which counts as a network error. `clientTime` is set for every attempt.
- Redirects are never followed (web `redirect: "manual"`; iOS: the redirect delegate answers nil; Android `instanceFollowRedirects = false`; Flutter `followRedirects = false`). A redirect response is handled like any other status that drops the batch, so events are never re-sent to another host.
- **2xx:** the batch's events are removed whatever their individual outcome, the failure count is reset, and the next batch is sent if a flush is pending, 20 events are queued or a decision is pending.
- **Network error, `408`, `429`, `5xx`:** the events stay queued, the failure count `n` grows by one and the transport waits `delay(n)` before it flushes again.

  ```
  delay(n) = min(300, 2^(n−1)) × u seconds,   u uniform in [0.8, 1.2]
  ```

  A `Retry-After` header holding an integer from 1 to 600 replaces the computed delay with that many seconds × `u'`, `u'` uniform in [1.0, 1.2]. Other forms of the header are ignored.
- **Any other status:** the batch is dropped (debug log) and the failure count is reset.
- Delivery is at-least-once; the server makes it exactly-once by event id (§4.4). Decision requests use the same queue, batch and retry rules.

### 14.3 Web

**Files.** The source is one file, `packages/clients/web/src/ayumi.ts`. The build produces `ayumi.js` (minified IIFE), `ayumi.debug.js` (IIFE with `CL-12` logging) and `ayumi.mjs` with type declarations for bundlers.

- **Size budget:** `ayumi.js`, built for ES2020 and compressed with `gzip -9`, is at most **6,144 bytes**, enforced by a test; the design target is 5,120 bytes and the test prints the distance to it. No feature and no safety measure of this document is dropped to meet either number; the limit changes only together with this sentence.
- **Releases** (`SEC-63`). Every released build is committed as `packages/clients/web/releases/ayumi-<version>.js` and never changed afterwards. `releases/manifest.json` names the current version and records every release:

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

  Tests check that the current build equals its release file byte for byte and that every release file still matches the manifest. `pnpm build` copies the manifest unchanged to `build/static/ayumi-manifest.json` and `build/lambda/ayumi-manifest.json`, and the CLI package embeds it; `/settings`, `ayumi-cx init` and the infrastructure modules read it and compute nothing themselves.
- **Serving.** `/ayumi-<version>.js` for every release: `Content-Type: text/javascript; charset=utf-8`, `Cache-Control: public, max-age=31536000, immutable`, `Access-Control-Allow-Origin: *`, `Cross-Origin-Resource-Policy: cross-origin`. `/ayumi.js` is an alias of the current release with `max-age=3600` for installations that do not pin a version. `/ayumi.debug.js` is served with `no-cache`.

**Installation.**

```html
<script>
  window.ayumi = window.ayumi || function () { (ayumi.q = ayumi.q || []).push(arguments) }
  ayumi('init', { endpoint: 'https://ayumi.example.com', clientKey: 'ck_web_…' })
</script>
<script async src="https://ayumi.example.com/ayumi-1.0.0.js" integrity="sha384-…" crossorigin="anonymous"></script>
```

On a site whose policy forbids inline script, the first block goes into the site's own script file. The host page's policy needs the Ayumi origin in `script-src` and `connect-src`; the asset origins in `img-src` — the Ayumi origin is one of them when messages use uploaded images (§8.8) — plus `data:` when messages embed images; and — when the page restricts policy names with a `trusted-types` directive — the name `ayumi` in it (`SEC-17`). Nothing else has to be relaxed.

**Behavior.**

- Commands queued before the file loads are executed in order; the first decision request is sent in a task after `init` (§9.3). The global function of a loaded client carries `loaded: true`, and a second copy of the file leaves it in place. When `optOut()` cannot store `denied`, the client still stays stopped for the rest of the page load.
- **Storage** (no cookies): `localStorage` holds `ayumi.v` (visitor id), `ayumi.s` (`{ id, last }`, the session), `ayumi.c` (consent), `ayumi.q` (queue) and `ayumi.l.<tabId>` (provisional leave); `sessionStorage` holds `ayumi.t` (tab id, which identifies one page load: it is created anew for every page load and never read back) and `ayumi.p` (preview code). Visitor, session and consent are read from storage before every event so that tabs agree. If a test write to `localStorage` or `sessionStorage` fails at start-up the client stays inactive.
- **Tabs** share one queue. Queue changes are single synchronous read-modify-write steps, and a tab removes acknowledged events by id. A batch that two tabs send at the same moment is deduplicated by the server (§4.4), so no lock is needed. A tab that finds a visitor id in storage different from the one its current page started under behaves as after `reset()`, without creating another visitor.
- **Pages.** After `pushState`, `replaceState`, `popstate` (and `hashchange` when `hashRouting` is set) the client compares `location.pathname + location.search` (plus `location.hash` with `hashRouting`) with the value recorded for the current page; only a difference starts a new page. The `page_view` is created in a `setTimeout(0)` task so that a router can update `document.title` first. Its `referrer` is `document.referrer` for the first page and the previous page's URL afterwards, both reduced as in §4.5.
- **Leaving.** `page_leave` is emitted when a new page starts and on `pagehide`. A `pageshow` with `persisted` starts a new page. While the document is hidden a provisional `page_leave` (with the id fixed when the page started) is kept in storage and removed when the document becomes visible again; at start-up a client enqueues provisional leaves older than 30 minutes that it finds, so the last page's dwell survives a tab that was closed in the background.
- **Scroll depth** is the largest `(scrollY + innerHeight) / scrollHeight`, as an integer percentage (rounded to the nearest integer) clamped to 0–100, measured when the page starts and observed with a passive listener.
- **Delivery** uses `fetch` with `referrerPolicy: "origin"`, so no page path or query reaches the endpoint in a header; a request sent while the page is hidden sets `keepalive` when the body is at most 60 KiB. `sendBeacon` is not used.
- **Preview.** A page opened with the fragment `#ayumi_preview`, or the `preview` command, enters pairing mode (§7.10).

### 14.4 App model (iOS, Android, Flutter)

**Lifecycle.**

- **Background:** emit `app_background`, pause dwell, flush, and persist a provisional `screen_leave` whose id was fixed when the screen started. Visible messages and armed triggers are kept.
- **Foreground within the session timeout:** emit `app_foreground`, discard the provisional leave, resume dwell. No `screen_view`, no decision.
- **Foreground after the timeout:** enqueue the provisional leave, close visible messages (reason `navigation`), then emit `session_start`, `app_foreground` and `screen_view` for the current screen and request a decision.
- **Cold start:** enqueue a provisional leave left by the previous run; emit `session_start` only when the stored session has timed out (§4.6); then emit `app_foreground` and `screen_view` for the current screen and request a decision.
- `app_foreground` is emitted only on a cold start or after an `app_background`, never for an activation without a preceding background (a system alert, for example).
- With `autoLifecycle` false the client still observes the lifecycle for dwell, delivery, the provisional leave and the session timeout, and emits no `app_foreground` or `app_background`.
- **Screen change:** `screen_leave` for the previous screen, `screen_view` for the new one, decision. A screen report — automatic or `screen(name)` — is a screen change only when its name differs from the name of the current screen. A report with the same name is ignored: no events, no decision, dwell continues. An app that shows different content in one screen class gives each a name of its own.

**Screens.** Automatic screen tracking reports the following; anything else is reported with `screen(name)`.

| Platform | Automatic screens | Name |
|---|---|---|
| iOS | `viewDidAppear` / `viewDidDisappear` of view controllers whose class is defined in the app's own bundle and whose parent is absent or a navigation, tab-bar, split or page container (swizzled once). Containers, the client's own overlay and SwiftUI hosting controllers are not screens; SwiftUI views use the `ayumiScreen(_:)` modifier. | Class name without the module, or `ayumiScreenName` when the controller adopts `AyumiScreenNaming` (`nil` = not a screen). |
| Android | Resumed activities, through `Application.ActivityLifecycleCallbacks`. Fragments and composable destinations use `screen(name)`. | Simple class name, or `ayumiScreenName` when the activity implements `AyumiScreenNaming`. |
| Flutter | The top route reported to `AyumiNavigatorObserver`, when its `settings.name` is not empty. | The route name. |

Foreground and background are detected with `didBecomeActive` / `didEnterBackground` notifications (iOS), a count of started activities that ignores configuration changes (Android) and `AppLifecycleState.resumed` / `paused` (Flutter; a state not yet reported when `start` runs counts as resumed).

- iOS: when the controller of the current screen disappears and no eligible controller appears in the same run-loop turn (a sheet was dismissed), the client reports the top-most visible eligible controller of the key window; when there is none, the current screen is kept. The same controller is reported when automatic tracking starts after a screen has already appeared.
- Android: when the activity that holds a visible message is recreated for a configuration change, the client attaches the message to the new activity and loads the same document again, without new events; dwell and armed triggers are kept. If the reattached document sends no valid `ready` within 5 seconds, or the activity is destroyed for any other reason, the message is removed as a render failure (§8.6).

**State.** The visitor id, session, consent, queue and provisional leave are stored in `UserDefaults` suite `ayumi`, except the queue, which is a file under Application Support excluded from backup (iOS); `SharedPreferences` `ayumi`, except the queue, which is a file in the directory `noBackupFilesDir/ayumi`, excluded from backup (Android; a queue file found under `filesDir/ayumi` is taken over once and then deleted; it is deleted only once it has been copied, a queue already exists in the new place, or it is larger than the queue can hold, and a failed copy leaves it for the next start); `shared_preferences` keys with the prefix `ayumi.` (Flutter). On Flutter these keys are part of the operating system's device backup (`NSUserDefaults` on iOS; `FlutterSharedPreferences.xml` under Android backup); the installation guide tells adopters to exclude `FlutterSharedPreferences.xml` from Android backup in both `android:fullBackupContent` and `android:dataExtractionRules` (`<exclude domain="sharedpref" path="FlutterSharedPreferences.xml"/>`). The Flutter client uses no third dependency for this. The queue is written at most once per second and at every lifecycle change. An app client that starts while its stored state cannot be read (on iOS before the first unlock after a restart) waits until it can be read; until then it reads, writes, deletes and sends nothing, and public calls are buffered. The Flutter client cannot observe on iOS whether protected data is available, so on iOS it reads its stored state only once the application life-cycle state is `AppLifecycleState.resumed` (a foreground app runs on an unlocked device); a state not yet reported does not count.

**Messages** follow the host contract of §8.6 and §8.7. The public API is callable from any thread (the main isolate in Flutter); internal state lives on one serial executor and user-interface work on the main thread. Calls made before the client has started, including while it waits for its stored state, are kept in call order, at most 200 of them with later ones dropped, except `optOut()`, `optIn()` and `reset()`, which are always kept. Once the client has started it replays the kept calls in call order, so a call made before `optOut()` takes effect before it. The client sends nothing, including events a previous run left in the queue, before the kept calls have been replayed, so a kept `optOut()` deletes that queue unsent.

**Push** (`CL-17`).

- `setPushToken(token)` keeps the token in memory for the run; the app calls it at every launch and whenever its Firebase SDK reports a new token, so the client stores only `{ digest, visitorId, at }` (`digest` = the first 16 hex characters of SHA-256 of the token) under the key `ayumi.push` of the app storage above. A registration is due when there is a token and no stored value, when the digest or the visitor id differs, or when `at` is 30 days old or older (vector `push.json`, `kind: 'refresh'`); a `null` token with a stored value makes a removal due.
- A due registration is sent with `POST /v1/push/devices` once the client has started, consent allows it (§4.7) and a batch of this run has been acknowledged. It uses the endpoint, timeout, redirect and retry rules of §14.2 but is not part of the queue: one pending registration at a time, sent while the transport is idle. `204` stores the new value (or deletes it after a removal); `404` stops push for the rest of the run; `409` waits for the next start; another status drops it with a debug log.
- `pushOpened(data)` reads the keys `ayumi` and `ayumi_link` of the notification's data. Without an `ayumi` value of at most 1,024 characters made of two base64url parts joined by one `.`, it records nothing and returns no link. Otherwise it records `push_open` with that token and returns the `ayumi_link` value when it passes the link rule of §8.6 for the configured `linkSchemes` and `allowHttpLinks` (vector `push.json`, `kind: 'open'`); before `start` it keeps the call and returns no link. The client never opens the link itself.
- Debug logs never contain the token, its digest, the open token or the visitor id (`CL-12`).

### 14.5 iOS (Swift, `Ayumi.swift`)

- iOS 15 or newer. Uses only Foundation, UIKit, WebKit and SwiftUI.
- Messages are shown in a transparent `WKWebView` inside a dedicated pass-through `UIWindow` attached to the active window scene.
- `Ayumi.shared.onLink: ((URL) -> Bool)?`; unhandled links are opened with `UIApplication.open`.

### 14.6 Android (Kotlin, `Ayumi.kt`)

- minSdk 23. Uses only the Android framework and the Kotlin standard library (`HttpsURLConnection`, `org.json`).
- Messages are shown in a transparent `WebView` inside a pass-through container added to the current activity's content view.
- Back closes the most recently shown modal message. On every API level the message container is focusable, takes focus while a modal message is visible and consumes `KEYCODE_BACK` on key-up. On API 33 and newer the client additionally registers an `OnBackInvokedCallback` with `PRIORITY_OVERLAY` on the activity's dispatcher while a modal message is visible, because the system delivers back through only one of the two paths, depending on the app's `android:enableOnBackInvokedCallback`.
- `Ayumi.onLink: ((Uri) -> Boolean)?`; unhandled links are opened with an `ACTION_VIEW` intent.

### 14.7 Flutter (Dart, `ayumi.dart`)

- Flutter 3.22 or newer, Dart 3.4 or newer. Networking with `dart:io`.
- The client runs on iOS and Android. It sends `platform: "ios"` or `"android"` for the operating system it runs on and uses the client key of that platform: `AyumiConfig` takes `iosClientKey` and `androidClientKey`, both optional, at least one of them. On any other target (macOS, Windows, Linux, the web), or when the key for the running platform is absent, `start` does not start the client: it completes without reading or writing stored state and without sending anything, the calls kept until then are discarded, every later public call is ignored, and in debug mode the reason is logged.
- Messages are shown in a transparent `WebViewWidget` in an entry of the root overlay, reached through `AyumiNavigatorObserver`; without the observer no message is shown.
- `Ayumi.instance.start` returns a `Future` that completes once the client has started, which on iOS is not before the application is first resumed (§14.4). Calls made earlier are kept (§14.4), so an app **SHOULD NOT** await `start` before `runApp`.
- `Ayumi.instance.onLink: bool Function(Uri)?`; an unhandled link is not opened (§8.6).
- The Flutter client does not intercept the system back action; a modal message is closed through the exits that the frame owns (§7.7).

### 14.8 Conformance vectors

`packages/clients/conformance/` holds JSON files, each an array of `{ name, input, expected }`, that the unit tests of the clients named in the last column **MUST** load and pass:

| File | Covers | `input` → `expected` | Clients |
|---|---|---|---|
| `validation.json` | names, property values, limits and truncation (§3.2) | `{ kind: 'eventName' \| 'properties' \| 'profile' \| 'userId' \| 'screenName' \| 'title'; value }` → `{ valid: boolean; value? }`, where `value` is what the client sends after dropping invalid entries and truncating | all |
| `trigger-conditions.json` | property conditions (§7.4) | `{ conditions: PropertyCondition[]; properties: Properties }` → `boolean` | all |
| `timestamps.json` | timestamp formatting (§3.1) | `{ epochMs: number }` → `string` | all |
| `backoff.json` | `delay(n)` and `Retry-After` handling (§14.2) | `{ failures: number; retryAfter: string \| null; random: number }` → `{ delayMs: number }`, with `random` in [0, 1) mapped linearly onto the range of `u` or `u'` | all |
| `transport.json` | batch building, queue overflow and status handling (§14.2, `CL-07`) | `{ kind: 'batch'; nowMs; queue: { visitorId; createdAtMs; bytes }[] }` → `{ expired: number[]; take: number }` · `{ kind: 'overflow'; queue: EventType[] }` → the index to drop · `{ kind: 'status'; status: number }` → `'remove' \| 'retry' \| 'drop'` | all |
| `sessions.json` | whether an event starts a session (§4.6) | `{ lastEventAtMs: number \| null; nowMs: number; eventType: EventType }` → `boolean` | all |
| `gate.json` | the gate of §7.6 over a sequence of steps at one location | `{ steps: GateStep[] }` → one outcome per step | all |
| `links.json` | which links an app may follow (§8.6) | `{ url: string; linkSchemes: string[]; allowHttpLinks: boolean }` → `boolean` | iOS, Android, Flutter |
| `bridge-messages.json` | validation of bridge messages (§8.6) | `{ json: string; linkCount: number }` → the validated `BridgeMessage`, or `null` when it must be ignored | iOS, Android, Flutter |
| `url-hygiene.json` | §4.5 | `{ kind: 'page' \| 'referrer'; url: string }` → `string`, or `null` when nothing is sent (default query allow-list) | web (and the server) |
| `push.json` | push token format, opens and the refresh rule (§14.4) | `{ kind: 'token'; value: unknown }` → `boolean` (the FCM registration token pattern of §7.12) · `{ kind: 'digest'; token: string }` → the first 16 hex characters of SHA-256 of the token · `{ kind: 'open'; data: Record<string, unknown>; linkSchemes: string[]; allowHttpLinks: boolean }` → `{ record: boolean; link: string \| null }` · `{ kind: 'refresh'; stored: { digest: string; visitorId: string; atMs: number } \| null; digest: string \| null; visitorId: string; nowMs: number }` → `'register' \| 'remove' \| 'none'` | iOS, Android, Flutter |

```ts
type GateStep =
  | { op: 'fire'; message: { campaignId: string; variantId: string | null; coexistence: 'exclusive' | 'parallel'
                             position: Layout['position'] | null; system?: true }; renders?: boolean }
  | { op: 'close'; campaignId: string }
// outcome of 'fire':  'impression' | 'exposure' | 'occupied' | 'failed' | 'discard' | 'ignore' | 'system'
// outcome of 'close': 'closed' | 'none'
```

- The vectors are generated by `scripts/generate-conformance.mjs`, a dependency-free script whose functions are the readable reference. They are committed, and regenerated and compared in CI. Core's own implementations of the functions it shares with the clients are tested against the same files. The vectors decide whenever prose is ambiguous.
- A case may carry `scope: "apps"`; the web client, which leaves counts and lengths to the server (`CL-14`), skips those cases.
- `backoff.json` results agree within 1 ms. Cases that JSON cannot express (non-finite numbers, platform-specific types) are covered by each client's own unit tests.

### 14.9 Public API

**Web** — commands of the global `ayumi(...)` function and exports of the ES module carry the same names.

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

**Packaging names.** `Ayumi.kt` declares `package ayumi`; Android snippets import `ayumi.*`. Generated Android loggers declare `package ayumi.events` and import `ayumi.*`, so that Kotlin and Java call sites in a named package import `ayumi.events.AyumiEvents`. The Android installation snippet `AyumiSetup.kt` declares `package ayumi.setup`, so that Java code in a named package can call it, and `Ayumi.start` is called in `Application.onCreate`, before any activity starts. `Ayumi.swift` is added to the app target, so Swift snippets and loggers need no import. Dart snippets and loggers use `import 'ayumi.dart';` and sit next to the client file. Members of the Dart client marked `@visibleForTesting` are test seams and not part of the public API. Web loggers use `import { defineEvent, record } from './ayumi.mjs'`, whose type declarations are `ayumi.d.mts`. The supported versions of the two Flutter plugins are the ranges declared in `packages/clients/flutter/pubspec.yaml`.

**Snippets.** Core exports `installationSnippet(client, { endpoint, clientKeys, webClient? })`, where `client` is a `Client` and `clientKeys` is `Partial<Record<Platform, string>>`, which returns `{ fileName, language, code }`. The web, iOS and Android snippets use the key of their own platform, which must be present; the Flutter snippet writes the `ios` and `android` keys that are present as `iosClientKey` and `androidClientKey` and needs at least one of them. Other keys are ignored, and a key given under a platform it does not belong to throws. `webClient` is `{ url, integrity }` from the release manifest; it is required for `web`, so a web snippet always pins the versioned file and its integrity value (`SEC-63`). `endpoint` is an exact origin (`https://host[:port]`, `http` only for a loopback host) without path or trailing slash. An invalid option throws. The console and `ayumi-cx init` both print its result and contain no snippet text of their own. The snippets, and the loggers generated by `ayumi-cx migrate`, use exactly the names above and are compiled against the client files by `pnpm test:native` (§21.2).

---

## 15. Storage

### 15.1 Document store port

Use cases depend on repository ports (campaigns, segments, profiles, events, statistics, operators, sessions, API keys, credential tokens, throttles, images, audit log). The bytes of uploaded images go through the separate object-store port of §15.5. The repositories are implemented once, on top of a small **document store** port. Each database is a driver for that port, so every backend behaves identically and passes one shared contract test suite.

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

Driver contract:

- `pk` and `sk` are printable ASCII strings of 1–512 bytes. `data` is a JSON object of at most 350 KiB when serialized.
- `get` and `query` are strongly consistent.
- A driver that retries a conditional `put` or an `increment` after a failure whose outcome is unknown (timeout, reset connection, server error) **MUST NOT** apply it twice nor report a write that landed as `ConditionFailedError`. Each such write adds a random write token to a list beside `data` that keeps at least the last 16 write tokens of the document (the field `w` in Firestore and Cosmos DB, the attribute `w` in DynamoDB); a retry that finds its own token in that list counts as applied. A retry that does not find its token when more than 16 writes can have followed the version the write started from **MUST** fail with `TransientStoreError` rather than apply the write again. A conditional `delete` whose outcome is unknown is reported as `ConditionFailedError`.
- `put` without a condition overwrites and sets `version` to the previous version + 1 (1 for a new document). `ifAbsent` fails with `ConditionFailedError` when the document exists; `ifVersion` fails when the document is missing or has another version.
- `query` returns the documents of one partition ordered by `sk` in byte order, within `[skFrom, skTo)`, descending when `reverse`; `limit` is 1–1000 (default 100); `cursor` is opaque and resumes after the last returned document; the returned `cursor` is `null` exactly when no further document exists in the range.
- `increment` atomically adds each delta to the numeric field of that name directly inside `data`, creating the field or the document when absent, and increases `version`. One call carries 1–1000 finite deltas. Field names are 1–80 characters of `[A-Za-z0-9_.:-]`, other than `__proto__`, `prototype` and `constructor` (`SEC-54`). A stored field that is not a number fails the call and changes nothing. `expiresAt` applies only when the call creates the document.
- `batchPut` and `batchDelete` are unconditional and **not atomic**; the driver splits them into chunks and retries until every item is done. Documents written by `batchPut` get version 1. A batch holds at most 10,000 items; when `batchPut` lists a key twice, the last entry wins.
- A document expires when `expiresAt × 1000 ≤ now` in milliseconds. An expired document **MUST NOT** be returned, even if the backend has not removed it yet, and every write treats it as absent: `ifAbsent` succeeds, `ifVersion` fails, `increment` starts from zero and the version starts again at 1. A `put` without `expiresAt` stores a document without expiry.
- Drivers throw only `ConditionFailedError`, `TransientStoreError` and, for a call that breaks this contract (malformed key, condition, delta or cursor, data over the size limit, `limit` outside 1–1000), `StoreArgumentError`. `TransientStoreError` becomes `503 unavailable` and a malformed cursor `400 validation_failed`; any other store error that reaches the HTTP layer is `500 internal_error`, so every endpoint maps its write conflicts to its own `409` code. Drivers **MUST NOT** scan across partitions.

| Driver | Mapping |
|---|---|
| `memory` | In-process map. Tests and ephemeral demos. Expired documents are removed lazily. |
| `sqlite` | One table `(pk, sk, data, version, expires_at)` with primary key `(pk, sk)`, using the Node.js built-in SQLite module. Expired rows are removed lazily. |
| `dynamodb` | One on-demand table, partition key `pk`, sort key `sk`, time-to-live attribute `expiresAt`, consistent reads. |
| `firestore` | One collection in a named database; the document id is derived from a hash of `(pk, sk)`; composite indexes on `(pk, sk)` ascending and descending; `data` and the write token `w` are exempt from indexing; a time-to-live policy on `expiresAt`, which the driver stores as a timestamp converted from the port's epoch seconds. |
| `cosmosdb` | One container in an account with strong consistency, partition key `/pk`, item id derived from `sk`, per-item time-to-live recomputed on every write, `data` and the write token `w` excluded from indexing. Conditional writes and `increment` read the item and replace it under `If-Match` on its entity tag; partial updates are not used. Data-plane access through managed identity. |

### 15.2 Key catalogue

| Record | `pk` | `sk` | Expiry |
|---|---|---|---|
| Environment marker | `META` | `ENV` | — |
| Feed watch | `META` | `FEED` | — |
| Campaign (not archived) | `CAMPAIGN` | `<campaignId>` | — |
| Campaign (archived) | `CAMPAIGN_ARCHIVE` | `<campaignId>` | — |
| Campaign content | `CAMPAIGN_CONTENT#<campaignId>` | `<contentRef>` | — |
| Live index entry | `LIVE` | `<campaignId>` | — |
| Preview binding | `PREVIEW#<hex SHA-256 of the code>` | `P` | 60 minutes |
| Image | `IMAGE` | `<imageId>` | — |
| Image guard | `IMAGE_GUARD` | `USAGE` | — |
| Segment | `SEGMENT` | `<segmentId>` | — |
| Segment name | `SEGMENT_NAME` | `<hex SHA-256 of the normalized name>` | — |
| Event name | `EVENT_NAME` | `<name>` | — |
| Profile or link | `PROFILE#<profileId>` | `P` | profile retention |
| Device of an identified profile | `PROFILE#u:<userKey>` | `V#<visitorId>` | profile retention |
| Event | `EVENT#<v:visitorId \| u:userKey>` | `<13-digit epoch ms of timestamp>#<eventId>` | event retention |
| Live feed | `FEED#<yyyymmddHH UTC>` | `<13-digit epoch ms of receivedAt>#<eventId>` | 24 hours |
| Daily counters | `STAT#<yyyymm>` | `<dd>#<shard>` | — |
| Campaign counters, per day | `CSTAT#<campaignId>` | `<6-digit revision>#D#<yyyymmdd>#<arm>#<shard>` | — |
| Campaign counters, per revision | `CSTAT#<campaignId>` | `<6-digit revision>#T#<arm>#<shard>` | — |
| Installation status | `STATUS` | `<platform>` | — |
| Operator | `OPERATOR` | `<operatorId>` | — |
| Operator by e-mail | `OPERATOR_EMAIL` | `<hex HMAC of the lower-cased e-mail>` | — |
| Owner guard | `OPERATOR_GUARD` | `OWNERS` | — |
| Session | `SESSION#<hex SHA-256 of the token>` | `S` | session lifetime |
| Sessions of an operator | `OPERATOR_SESSIONS#<operatorId>` | `<sessionId>` | session lifetime |
| API key | `APIKEY` | `<ulid of the key>` | — |
| Credential token | `CREDENTIAL#<hex SHA-256 of the token>` | `T` | 72 hours |
| Sign-in throttle | `THROTTLE#<kind>#<hex keyed hash>` | `T` | ≤ 24 hours |
| Audit entry | `AUDIT#<8-digit bucket>` | `<12-digit sequence>` | — |
| Audit head hint | `AUDIT_HEAD` | `H` | — |
| Push device | `PUSH_DEVICE#<2-hex shard>` | `<visitorId>` | 60 days after the last registration |
| Push token index | `PUSH_TOKEN` | `<hex HMAC-SHA-256(K_push_index, token)>` | as its push device |
| Push device guard | `PUSH_GUARD` | `G` | — |
| Push campaign (not archived) | `PUSH_CAMPAIGN` | `<pushCampaignId>` | — |
| Push campaign (archived) | `PUSH_CAMPAIGN_ARCHIVE` | `<pushCampaignId>` | — |
| Push due entry, heartbeat | `PUSH_DUE` | `<13-digit epoch ms of dueAt>#<pushCampaignId>`, `0000000000000#TICK` | — |
| Push run | `PUSH_RUN` | `<pushCampaignId>` | — |
| Push worker lease | `PUSH_WORKER` | `W` | — |
| Recent send | `PUSH_SENT` | `<13-digit epoch ms of startedAt>#<pushCampaignId>` | 8 days |
| Push receipt | `PUSH_RECEIPT#<pushCampaignId>` | `<2-hex shard>#<first visitorId of the slice>` | 8 days |
| Push daily limit | `PUSH_BUDGET` | `<yyyymmdd>` | 3 days |
| Push test send | `PUSH_TEST#<pushCampaignId>` | `<testId>` | 1 day |
| Queued test send | `PUSH_DUE` | `<13-digit epoch ms of requestedAt>#<testId>` | 1 day |
| Test send counter | `PUSH_TEST_COUNT` | `<operatorId>#<yyyymmddhh, UTC>` | 2 hours |
| Push counters | `PSTAT#<pushCampaignId>` | `T`, `O#<yyyymmdd>#<shard>` | — |
| Export buffer | `EXPORT#<yyyymmddHH UTC of receivedAt>` | `<13-digit epoch ms of receivedAt>#<subject_key>#<ring key>#<2-digit part>` | 72 hours after the end of the hour |
| Export erasure entry | `EXPORT_ERASED` | `<13-digit epoch ms>#<16 hex digits>` | event retention, at least 4 days |
| Export state | `EXPORT_STATE` | `STATE` | — |

- An event timestamp that does not fit 13 digits makes the event invalid. An audit bucket holds 1,000 consecutive sequence numbers. Audit sequence numbers start at 1 and end at 99,999,999,999, the last one whose bucket fits 8 digits.
- The shard of a push device is `fnv1a32(visitorId) mod 16`, written as two lower-case hex digits. A push device record holds `{ v: visitorId, p: platform, t: encrypted token, h: token index key, r: registeredAt }` (§7.12); the guard holds per shard and platform the fields `<shard>:<platform>:base` and `<shard>:<platform>:added`. Archived push campaigns move from `PUSH_CAMPAIGN` to `PUSH_CAMPAIGN_ARCHIVE` with the sequence of §15.3 for campaigns.
- **Environment marker.** `META` / `ENV` records the reporting time zone, the check value `hex(HMAC-SHA-256(K_meta, "ayumi:environment:v1\n" + environment name))`, the bootstrap state and, for each recovery pair already applied (`SEC-08`), the fingerprint `hex(HMAC-SHA-256(K_meta, "ayumi:recovery:v1\n" + lower-cased e-mail + "\n" + password hash))`. An API instance reads it at start or, when the database cannot be reached then, on the first request that gets through, and answers `503` to everything except `GET /v1/health` until it has read a marker that agrees with its own configuration; a marker that disagrees or cannot be parsed keeps it closed until restart, so an environment cannot silently change its time zone or its keys.
- **Operator credentials.** The `OPERATOR` document also holds what the `Operator` view of §10.2 omits: the password hash, the encrypted second-factor secret and its candidate, the recovery-code hashes, the stored trusted-device hashes with the time each was stored, `sessionsValidAfter` and the hash of the pending credential token. Credential state therefore changes with the operator in one conditional write.

### 15.3 Campaign storage and the live set

- The stored campaign record holds the working definition, and — once published — the frozen live definition, the frozen segment rules and a **live sequence number** that grows with every action that changes the status of a campaign that has a live snapshot. Variant content is stored separately and referenced by `contentRef`, the first 32 hexadecimal characters of the SHA-256 of the canonical JSON of the sanitized `{ html, css }`. Content documents are immutable.
- **Save:** write new content documents (one unconditional `put` each, so that a document written again gets a new version and the conditional delete of orphan content cannot remove it), then commit the campaign record with `ifVersion`. Because content is addressed by its hash, a writer that loses the race cannot disturb the winner. Content documents referenced by neither the working nor the live definition are deleted after a successful commit.
- **Actions that change the status** (submit, withdraw, approve, reject, publish, pause): commit the campaign record with `ifVersion` (the single commit point); then, when the campaign has a live snapshot, write its `LIVE` entry `{ status, seq }`. Every read of a campaign through the admin API repairs a `LIVE` entry that disagrees with the record, which completes an interrupted action. An action whose commit succeeded but whose later steps failed answers `503 unavailable`; until a retry or such a read completes it, delivery follows the previous `LIVE` entry. A repair that creates a missing `LIVE` entry re-reads the record afterwards and removes the entry unless the record still has a live snapshot and a live status.
- **Archive:** (1) commit the record in `CAMPAIGN` with status `archived` (`ifVersion`; the commit point); (2) delete its `LIVE` entry; (3) `put` the same record under `CAMPAIGN_ARCHIVE`; (4) delete it from `CAMPAIGN`. An admin read or list that finds an `archived` record in `CAMPAIGN` completes steps 2–4 first. `GET /campaigns/:id` reads `CAMPAIGN`, then `CAMPAIGN_ARCHIVE`; `GET /campaigns` lists archived campaigns only for `status=archived`, from `CAMPAIGN_ARCHIVE`. The `version` of an archived campaign is the version of its archive document, and archived records do not count toward the limit of 500.
- **Live set.** An API instance refreshes its decision cache with one query of the `LIVE` partition at most every 30 seconds, and loads the record and content only for campaigns whose `seq` changed. A campaign whose record cannot be parsed is left out of the live set; when the database is unavailable the refresh fails and the request answers `503`, because a cache older than 30 seconds is never served. The event-name registry (§11.1) is refreshed in the same step with one query of its partition, and the feed watch (§11.3) with one `get`. The live set may reference at most 40 distinct event keys (§5.1).
- Counts with a limit (campaigns, segments, operators, API keys, event names, images) are checked by reading the partition when an item is created. For images the total size is checked in the same read, under the image guard of §15.4.
- **Image references.** Each content reference in a campaign record carries the ids of the uploaded images that its sanitized HTML and CSS name (`imageIdsIn`), written when the campaign is saved, so that the checks of §7.9, an upload and a deletion read campaign records and no content documents. For a record stored without that list the content is read instead. The list is not part of the definition and does not enter `definitionHash`.

### 15.4 Write sequences

| Operation | Sequence | After an interruption |
|---|---|---|
| Ingestion | §4.4 | Retried by the client; idempotent by event id. |
| Identity merge | §5.3 | Completed by the next resolver that finds `pending`. |
| Campaign save and actions | §15.3 | Orphan content is removed by the next save; `LIVE` is repaired and an interrupted archive is completed on read. |
| Erasure | §12.4: events, links and device records first, the profile document last | Repeating lookup and erase completes it; the profile stays findable until everything else is gone. |
| Segment create / rename | `SEGMENT_NAME` with `ifAbsent`, then the segment, then removal of the previous name | A name document without a segment is overwritten when its segment does not exist. |
| Operator changes that affect owners | `OPERATOR_GUARD` with `ifVersion`, then the operator | The guard is recomputed from the operator list on the next change. |
| Image upload / deletion | `IMAGE_GUARD` with `ifVersion` (`ifAbsent` the first time), holding the count and the total after the change; then the image record, which carries a state. Upload: the record as `pending` with `ifAbsent`, then the object, then the record as `stored` with `ifVersion`. Deletion: the record as `deleting` with `ifVersion`, then the object, then the record removed with `ifVersion` | Every step on one image depends on the version of its record, so an upload and a deletion of the same image never interleave. A record that has been `pending` for less than 10 minutes belongs to a running upload and refuses every other change (`503 unavailable`); an older one was left by an upload that stopped, and a new upload takes it over or a deletion removes it. A `deleting` record only moves forward. Ten minutes is far longer than a request lives and than the 10 seconds after which a call to the object store is given up (§15.5), so no write to the store is still under way when a record is taken over; an object therefore exists only while its record does. A record can be left `pending` or `deleting` by a process that stopped; it is listed with that state and removed by deleting it. If the write that marks a record `stored` is refused all the same, the upload reads the record again and removes the object unless a record for it exists. An upload of an image that is already `stored` writes nothing. The count and the total include the records in every state and are recomputed from the image list on every change, never taken from the guard; a guard written less than 30 seconds ago for another image whose change is not yet visible in the list makes the writer start again (at most 5 attempts, then `503 unavailable`). |
| Audit append | `SEC-72` | The head hint may lag; appenders and readers find the true head by querying forward from it. |
| Push registration | read the profile, the push device and the token index; the push device of another visitor that held the token is deleted; the push device; the old index entry of this visitor's previous token is deleted; the index entry; on a creation, `increment` of the guard. Removal: the push device, then its index entry, then the guard | An index entry that names a visitor whose record holds another token is ignored and deleted by the next registration of that token or by the worker; the guard can only count too many (§7.12). |
| Push approval | the campaign record with `ifVersion` (the commit point), then the due entry | A missing due entry is repaired by the next read through the admin API; the worker deletes a due entry whose record is not `scheduled` or `sending`. |
| Push send | §7.14: lease, pending slice in the run (the commit point of a slice), requests, receipt and counters, run advanced | A pending slice is counted as `unknown` and never sent again; an expired lease is taken over at the next tick. |
| Push test send | request: counter, test record, queued entry (holding the visitor id and the content). Worker: the queued entry is deleted with `ifVersion` (the commit point), then the request, then the test record's outcome | A test whose queued entry is gone without an outcome shows `unknown` after one hour; a queued entry is never sent twice. |
| Export run | lease on `EXPORT_STATE` / `STATE` (`ifAbsent` the first time, then `ifVersion`; taken over after 330 seconds); per file: read the buffer, `put` the file, then the position with `ifVersion` | The next run repeats from the last recorded position and writes the same file names again; rows may move from a file to the next but are not lost while their buffer exists. |

### 15.5 Object store port

Ayumi stores uploaded images (§8.8) and, with export enabled, export files (§11.7), each in its own store. The image use cases and the export worker depend on a small **object store** port; the object storage of each cloud is a driver for it, and every driver passes one shared contract test suite.

```ts
interface ObjectMetadata { contentType: string; cacheControl: string; contentDisposition: string }
interface ObjectStore {
  put(key: string, bytes: Uint8Array, metadata: ObjectMetadata): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  delete(key: string): Promise<void>
  close(): Promise<void>
}
```

- A key matches `^[a-z0-9][a-z0-9._=-]{0,127}(/[a-z0-9][a-z0-9._=-]{0,127}){0,3}$`, and an object is at most 4 MiB. A call outside either limit is refused by the driver before anything is sent to the provider.
- `put` overwrites. `metadata` is what a store answers with when an edge reads it directly: the `s3`, `gcs` and `azure-blob` drivers store it as properties of the object, the `memory` and `directory` drivers do not keep it, and where the API serves the images it builds these headers itself (§8.8) and never reads them back. `get` answers `null` for a key that does not exist. `delete` of a key that does not exist succeeds.
- There is no list operation: the list of images is the database.
- Drivers throw only `TransientObjectStoreError` (timeouts — a driver gives up a call after 10 seconds — lost connections, throttling and failures on the provider's side; the API answers `503 unavailable`), `ObjectStoreArgumentError` for a call that breaks this contract, and `ObjectStoreError` for everything else (`500 internal_error`). No driver message reaches a response (`SEC-59`).

| Driver (`AYUMI_OBJECT_STORAGE`) | Mapping |
|---|---|
| `memory` | In-process map. Tests only. |
| `directory` | Files under `AYUMI_OBJECT_DIR`; the directory has mode `0700` and the files `0600`. A file is written under a temporary name and then renamed, so a partly written file is never visible. |
| `s3` | Objects in the bucket `AYUMI_S3_BUCKET`. The metadata becomes the object's `Content-Type`, `Cache-Control` and `Content-Disposition`, which the edge answers with. |
| `gcs` | Objects in the bucket `AYUMI_GCS_BUCKET`, with the identity of the service; `google-auth-library`, a direct dependency of the API package, issues the access tokens. |
| `azure-blob` | Blobs in the container `AYUMI_BLOB_CONTAINER` of the account at `AYUMI_BLOB_ENDPOINT`, with the managed identity and never an account key. |

The export worker uses the same drivers, chosen with `AYUMI_EXPORT_STORAGE` and the location variables of §18.1.

---

## 16. Security requirements

### 16.1 Threat model

| Threat | Primary controls |
|---|---|
| Malicious or mistaken message content runs script, escapes its box or imitates the host application | `SEC-10`–`SEC-19`, `SEC-22` |
| Takeover of an operator account | `SEC-01`–`SEC-09`, `SEC-22`, `SEC-25`–`SEC-29`, `SEC-70` |
| A visitor reads or alters another person's profile | `SEC-33`, §5.4, §5.5 |
| Forged, replayed or abusive traffic on public endpoints; spend driven by an attacker | `SEC-30`–`SEC-38` |
| Cross-site request forgery or cross-site scripting against the admin console | `SEC-05`, `SEC-19`, `SEC-56` |
| An insider changes delivery or grants access without trace | `SEC-22`, `SEC-23`, `SEC-70`–`SEC-75`. Two-person control holds against everyone but an owner (§7.9); an owner's actions are still recorded. |
| Leak of personal data from storage, logs, URLs or exports | §17, `SEC-44`, `SEC-47`, `SEC-51` |
| Bypass of the edge, direct access to origins | `SEC-40`–`SEC-43` |
| Compromised dependency or build artifact | `SEC-60`–`SEC-65` |
| Resource exhaustion through crafted input | `SEC-30`, `SEC-38`, `SEC-52`, `SEC-54` |
| Fake push registrations fill storage or raise costs; a stolen token is registered under another visitor | `SEC-81`, `SEC-32` |
| Harmful, deceptive or personal content sent as a push notification | `SEC-22`, `SEC-82`, `PRIV-15` |
| Misuse of the Google credentials or of the federation configuration; a service-account key appears | `SEC-80`, `SEC-83` |
| A push reaches a device twice; open counts inflated by replay | `SEC-84` |
| The push worker is started or steered from outside | `SEC-85` |
| Sending exhausts the FCM quota or the operator's budget | `SEC-86`, `SEC-37` |
| Personal data leaks through exported files, the export store is read by others, or the worker writes to a store outside the account | `SEC-87`, `SEC-88`, `PRIV-16` |

### 16.2 Operator authentication and sessions

- `SEC-01` **Passwords.** 12–128 UTF-16 code units, well-formed (no lone surrogate). The local part is the e-mail text before its last `@`; distinct characters are counted as code points. Rejected when they contain the e-mail local part (only a local part of at least 3 code points is checked), `ayumi` or `password` (ASCII case-insensitive), or have fewer than 5 distinct characters. Stored only as `scrypt.<log2 N>.<r>.<p>.<base64url salt>.<base64url hash>` with N = 2^17, r = 8, p = 1, a 16-byte random salt and a 32-byte hash. A stored hash with other parameters is rejected. Verification is constant-time. An unknown e-mail runs a dummy verification, so timing does not reveal whether an account exists. An API instance runs one verification at a time with at most 8 waiting (`429 rate_limited` beyond that) and passes a memory limit of 256 MiB; the function or container therefore has at least 512 MiB. The implementation is shared by the API and the CLI.
- `SEC-02` **Throttling.** A failed sign-in answers `401 unauthenticated` whatever was wrong; a blocked one answers `429 rate_limited` with `Retry-After: 900`. Failures are counted for 15 minutes under keyed hashes (`K_throttle`), identically for existing and unknown e-mail addresses. Every attempt is counted before the password or code is checked, and the count is taken back only when the attempt succeeds, so parallel requests cannot check more than the limit; an attempt that cannot be counted is refused, and a success does not reset the counters:

  | Counter | Limit | Effect for 15 minutes |
  |---|---|---|
  | account + client address | 5 | that pair is blocked |
  | client address | 20 | that address is blocked |
  | account, attempts without a trusted-device cookie | 30 | sign-in to that account is blocked for requests without a trusted-device cookie |
  | second-factor failures of one pending session (a wrong code or a passkey that fails `SEC-29`) | 5 | the session is revoked |
  | second-factor failures of an account | 10 | second-factor verification is blocked for requests without a trusted-device cookie |
  | re-authentication failures of one session | 5 | the session is revoked |

  A passkey verification is counted exactly like a code, at the same moment: the conditional write that counts the attempt on the session also removes the session's challenge (`SEC-29`).

  A **trusted-device cookie** (`__Host-ayumi_device`: 256 random bits, 90 days, `Secure; HttpOnly; SameSite=Strict; Path=/`) is issued after a complete sign-in and by a successful `POST /auth/token/redeem`, and stored hashed on the operator (at most 10, the oldest is dropped). A cookie counts only when its hash was stored on the operator named by the request less than 90 days ago; any other value is treated as absent. For an unknown e-mail address the account-wide blocks apply as for an operator with stored cookies, so the two cannot be told apart. Redeeming a reset and owner recovery delete the operator's stored cookies first. The cookie grants nothing by itself; it only exempts its holder from the two account-wide blocks, so that an attacker who floods an account with wrong passwords cannot lock its owner out. For the same reason the account-wide blocks are not applied to an operator on whom no cookie has ever been stored (for example at the first sign-in after bootstrap); an operator on whom one has ever been stored stays under them, also when every stored cookie is older than 90 days or has been deleted. The per-address blocks always apply.

  Before any storage access, requests to `/auth/login`, `/auth/sso/start`, `/auth/sso/callback`, `/auth/token/inspect` and `/auth/token/redeem` pass an in-memory limiter per client address (burst 10, one per 6 seconds). `redeem` looks the token up before it hashes the password, and hashing shares the queue of `SEC-01`.
- `SEC-03` **Second factor.** An authenticator app, passkeys (`SEC-29`) or both; either completes the second step, and an operator counts as enrolled while one of them is registered. TOTP per RFC 6238 (SHA-1, 6 digits, 30-second step, ±1 step tolerance). A time step is accepted once per operator. The 160-bit secret is stored encrypted with AES-256-GCM under `K_field`, with a random 96-bit nonce and the operator id as associated data. Ten single-use recovery codes of 16 characters (80 random bits, RFC 4648 base32 in upper case, shown in four groups of four joined by `-`) are shown once and stored as SHA-256 hashes of the 16 characters; input is accepted in either case with spaces and hyphens ignored. They are created when the first second factor is registered (and again by the authenticator app's `confirm` and by `POST /auth/mfa/recovery-codes`) and work with either factor. A replacement secret is a candidate until confirmed (§12.4). The `otpauth` URI names the issuer `Ayumi <environment name>`.
- `SEC-04` **Sessions.** The session token is 256 random bits; only its SHA-256 is stored. Cookie `__Host-ayumi_session` with `Secure; HttpOnly; SameSite=Strict; Path=/`. A session is in one of the states of §12.4. A pending session lives at most 10 minutes. A `full` session has an idle timeout of 30 minutes, recorded at most once per 60 seconds (so a session may end up to 60 seconds early), and an absolute lifetime of 12 hours counted from the password step. A session whose state disagrees with the operator's current enrollment — including a `full` session of an operator without a second factor while `AYUMI_MFA=required` — is not authenticated; requests that carry `X-Ayumi-Background: 1` are authenticated but do not extend the idle timer. A new token is issued on every state change and on re-authentication; the session id (`ses_…`) stays the same. An operator has at most 10 `full` sessions (the oldest is revoked) and at most 3 pending sessions (the oldest pending one is revoked); a pending session never displaces a `full` one. Sign-out revokes the session. A change of role or status and the redemption of a credential reset set `sessionsValidAfter` on the operator, which invalidates every session whose token was issued at or before that time. A new cut-off is at least 1 ms after the previous one, and a token's issue time is the time at which the operator document it was verified against was read, so a sign-in that checked an old password cannot outlive a change made meanwhile. A change of password or second factor made by the operator sets it too and, in the same response, re-issues the token of the acting session, so only the other sessions end (§12.4). On a loopback public URL the cookies are named `ayumi_session` and `ayumi_device` and omit `Secure`.
- `SEC-05` **Request forgery.** Every admin request with a method other than `GET` or `HEAD` — including sign-in and token redemption — **MUST** carry `Content-Type: application/json`, an `Origin` equal to the public origin and, when the browser sends it, `Sec-Fetch-Site: same-origin`. When it is authenticated by cookie it **MUST** also carry `X-Ayumi-Csrf` equal to the session's CSRF token (`base64url(HMAC-SHA-256(K_csrf, sessionId))` with the `ses_…` id, which does not change when the session token is re-issued; compared in constant time). Violations are `403 csrf_failed`. The admin API sends no CORS headers.
- `SEC-06` **Recent authentication.** Endpoints marked *reauth* require that the password — and the second factor, when enrolled, by a code or a passkey — was verified in this session less than 10 minutes (600,000 ms) before the request by the server's clock, otherwise `403 reauth_required`; an authentication time later than the server's clock does not count. A complete sign-in with a password counts. A sign-in through single sign-on (`SEC-27`) counts only when it was completed with the second factor; a session that single sign-on made `full` without one is not recently authenticated until `POST /auth/reauth` succeeds.
- `SEC-07` **Credential tokens** for invitations and resets are 256 random bits written as 43 base64url characters, stored as the SHA-256 of the 32 decoded bytes, single-use and valid for 72 hours. Issuing a new one for the same operator invalidates the earlier one. They travel only in a URL fragment and in request bodies. Redeeming an **invitation** sets the password and changes the status from `invited` to `active`. Redeeming a **reset** replaces the password, removes the second factor — the authenticator app, every passkey and the passkey user handle — its recovery codes and the stored trusted-device cookies, and sets `sessionsValidAfter`; the next sign-in is `pending_enrollment` when the second factor is required. A reset is therefore a way to take an account over, which is why §10.2 restricts who may issue one and why the console shows the issuer at the next sign-in. `credentialsIssuedBy` and `credentialsIssuedAt` are written at redemption from the token's issuer and time, and cleared by owner recovery; a change of password or second factor by the operator never touches them.
- `SEC-08` **First owner and recovery.** While the environment marker shows no bootstrap, the API creates one owner from `AYUMI_BOOTSTRAP_ADMIN_EMAIL` and `AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH` and marks the bootstrap as done; the variables are ignored afterwards. When `AYUMI_RECOVERY_OWNER_EMAIL` and `AYUMI_RECOVERY_PASSWORD_HASH` are set and that pair has not been applied before, the API makes that address an active owner with that password, removes its second factor (the authenticator app, passkeys and user handle included), revokes its sessions, records the pair as applied and writes an audit entry. Recovery therefore needs deploy-level access to the cloud account and leaves a trace. Both are applied at start, or, when the database cannot be reached then, before the first sign-in and the first session authentication of the instance; nothing is applied while the environment marker disagrees with the instance's configuration.
- `SEC-09` **API keys** are accepted only in the `Authorization` header, verified by a constant-time comparison of SHA-256 digests, always expire and are never logged.
- `SEC-29` **Passkeys.** An operator may register passkeys (W3C Web Authentication) as a second factor next to, or instead of, the authenticator app of `SEC-03`; either completes the second step (`POST /auth/mfa/verify`) and re-authentication (`SEC-06`). A passkey never replaces the password or the single sign-on step.
  - **Relying party.** The relying party id is the host name of `AYUMI_PUBLIC_URL`, the expected origin is the public origin, compared as exact text, and the relying party name is `Ayumi <environment name>`. No further configuration exists. Browsers accept no IP address as a relying party id, so passkeys need a public URL with a host name (`localhost` included). The console's `Permissions-Policy` (`SEC-48`) does not name `publickey-credentials-create` or `publickey-credentials-get`, which therefore stay allowed for the console's own origin.
  - **Stored data.** On the operator's credentials: a user handle of 32 random bytes, created when registration options are first requested and sent as `user.id`; and at most 10 passkeys, each with an id `pk_…`, a name, the credential id (16–1,023 bytes), the public key as a public JWK, the algorithm (`-7` ES256, `-8` EdDSA on Ed25519, `-257` RS256), the signature counter, the transports the browser reported (only `ble`, `hybrid`, `internal`, `nfc`, `smart-card` and `usb` are kept, at most 8), the backup-eligible and backed-up flags, and the times of creation and last use. Nothing else from the browser is stored.
  - **Challenges.** Every options request takes 32 random bytes and stores their SHA-256 on the session record with the purpose (`registration` or `authentication`) and an expiry 5 minutes later; a session holds one challenge, and a new options request replaces it. Every verification first removes the challenge from the session with a conditional write — whether the verification then succeeds or fails — so one challenge allows exactly one attempt. A missing, expired or other-purpose challenge, or one whose SHA-256 differs from the stored one (constant time), fails the verification.
  - **Client data.** `clientDataJSON` is at most 4 KiB of UTF-8 JSON with `type` `webauthn.create` for a registration or `webauthn.get` for an authentication, the `challenge` as base64url, the `origin` equal to the expected origin, `crossOrigin` absent or `false` and no `topOrigin`; other members are ignored.
  - **Registration.** Options: `attestation: "none"`, `pubKeyCredParams` ES256, EdDSA and RS256 in that order, `authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" }`, `excludeCredentials` with the operator's passkeys, `timeout: 300000`, `user.name` the e-mail address and `user.displayName` the display name (the e-mail address when it is empty). Verification: the attestation object is at most 16 KiB and is read by a strict CBOR decoder — definite lengths only, no tags, no floating-point or simple values other than `false`, `true` and `null`, integers within ±(2^53 − 1), text that is valid UTF-8, map keys that are integers or text and never repeated, at most 8 levels and 1,024 items, and no bytes after the item. It is a map of exactly `fmt` (text), `attStmt` (a map) and `authData` (bytes). The authenticator data begins with the SHA-256 of the relying party id, has the user-present and attested-credential flags set and the backed-up flag only together with the backup-eligible flag, carries a credential id of 16–1,023 bytes equal to `rawId`, and ends exactly after the public key and, when the extension flag is set, an extension map that is decoded and ignored. The public key is a COSE key with exactly the labels its type needs, whose type, curve and algorithm agree: EC2 on P-256 with 32-byte coordinates for ES256, OKP on Ed25519 with a 32-byte key for EdDSA, RSA with a modulus of 2,048–4,096 bits without leading zero bytes and an exponent of 1–8 bytes for RS256; Web Crypto must import it. `fmt` and `attStmt` are not verified: no attestation is trusted, so a passkey shows that the same authenticator is used again, not who made it. User verification is preferred but not required, because a passkey is the second factor after the password. A credential id that the operator already has is refused.
  - **Authentication.** Options: `allowCredentials` with the operator's passkeys and their transports, `userVerification: "preferred"`, the relying party id and `timeout: 300000`. Verification: the authenticator data is at most 1 KiB and the signature at most 1 KiB; the client data as above; the authenticator data begins with the SHA-256 of the relying party id, has the user-present flag set and the attested-credential flag clear, keeps the stored backup-eligible flag, has the backed-up flag only together with it, and ends exactly after its extension map when the extension flag is set; `rawId` names one of the operator's passkeys; a `userHandle`, when present, equals the operator's user handle (constant time); the signature over `authenticatorData ‖ SHA-256(clientDataJSON)` verifies with the stored key — ES256 as ECDSA on P-256 with SHA-256 from a strict DER encoding, EdDSA as Ed25519, RS256 as RSASSA-PKCS1-v1_5 with SHA-256. When the stored or the new signature counter is not 0, the new one must be greater, otherwise the attempt fails, because a counter that does not grow hints at a copied authenticator. The new counter, the backed-up flag and the time of use are stored in the same conditional write that completes the step, which checks the counter again.
  - **Names and limits.** A name is 1–64 characters after trimming and contains no control characters. A credential in a request is limited as in §12.4; `clientExtensionResults` (at most 16 members) and `authenticatorAttachment` are accepted and ignored; transports beyond the six named above are dropped.
- `SEC-27` **Single sign-on.** While `AYUMI_OIDC_ISSUER` is set, operators can also sign in through that one OpenID Connect issuer, with the authorization code flow, PKCE (`S256`), `state` and `nonce`, as a confidential client registered with the redirect URI `<AYUMI_PUBLIC_URL>/admin/`. No other protocol and no second issuer is supported.
  - **Issuer and outbound requests** (`PRIV-01`). The issuer is compared as exact text. The API sends requests to three addresses only: the discovery document `<issuer>/.well-known/openid-configuration` (a final `/` of the issuer is removed before the suffix is appended), and the `token_endpoint` and `jwks_uri` that this document names. Each request uses `https:` (under the local relaxations of §18.2 also `http:` on a loopback host), follows no redirect, sends no cookie, ends after 5 seconds, and is refused when the answer is not `200` with a JSON media type (`application/json` or `application/<name>+json`) or grows beyond 64 KiB while it is read. The discovery document **MUST** name exactly the configured issuer, give `authorization_endpoint`, `token_endpoint` and `jwks_uri` as absolute URLs without user information or fragment and with the scheme rule above, list `code` when it lists `response_types_supported` and `S256` when it lists `code_challenge_methods_supported`, and allow `client_secret_basic` (used when the list is absent) or else `client_secret_post` in `token_endpoint_auth_methods_supported`. The discovery document and the key set are kept in memory for at most one hour; concurrent requests share one fetch; a key id that the kept key set lacks fetches it again at most once a minute; a failed fetch is not kept and answers `503 unavailable`.
  - **Flow.** `POST /auth/sso/start` takes 256 random bits `f` and derives `state`, `nonce` and the PKCE `code_verifier` as `base64url(HMAC-SHA-256(K_sso, "<name>\n" + base64url(f)))` with the names `state`, `nonce` and `verifier`; the code challenge is `base64url(SHA-256(code_verifier))`. It sets the flow cookie `__Host-ayumi_sso` (`ayumi_sso` without `Secure` on a loopback public URL) with `Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=600` and the value `base64url(t ‖ f ‖ HMAC-SHA-256(K_sso, "ayumi:sso-flow:v1" ‖ t ‖ f))`, `t` being the issue time in milliseconds as 8 bytes big-endian, and answers the authorization endpoint with `response_type=code`, `client_id`, `redirect_uri`, `scope=openid email`, `state`, `nonce`, `code_challenge` and `code_challenge_method=S256` added to its query. It reads no storage. `POST /auth/sso/callback` answers `401 unauthenticated` unless the flow cookie occurs exactly once, its MAC verifies (constant time), it was issued less than 10 minutes ago and at most 60 seconds after the server's clock, and the `state` derived from it equals the one sent (constant time). Every answer of the callback expires the flow cookie. The API then redeems the code at the token endpoint (`grant_type=authorization_code`, `code`, `redirect_uri`, `code_verifier` and the client authentication), validates the ID token and records the flow as used: a throttle record of kind `sso_flow` written only if absent, kept 10 minutes. A flow that is already recorded is refused, so a callback cannot be replayed even with the same cookie and code.
  - **ID token.** At most 16 KiB in the JWS compact form. The header names `alg` `RS256` or `ES256` (anything else, `none` included, is refused) and has no `crit`. The key is the one of the key set whose `kid` equals the header's — without a `kid`, the only key that fits — with `kty` `RSA` and a modulus of at least 2,048 bits for `RS256`, or `kty` `EC` on `P-256` for `ES256`, `use` absent or `sig`, `alg` absent or equal to the header's; at most 50 keys are considered. The signature is verified with Web Crypto. Then: `iss` equals the issuer; `aud` equals the client id or is an array that contains it; `azp` equals the client id when it is present or when `aud` has more than one entry; `exp` is later than the server's clock minus 60 seconds; `iat` is not later than the clock plus 60 seconds and not earlier than the clock minus 10 minutes; `nonce` equals the flow's (constant time); `sub` is a non-empty string; `email` is an e-mail address under the rules of §10.2 and is compared lower-cased; `email_verified` is the JSON value `true`. Other claims — `amr` and `acr` included — are ignored. The code, the tokens and the claims are never stored or logged, and the `sub` is not kept (`PRIV-12`).
  - **Operator.** Single sign-on never creates, invites, enables or changes an operator. It continues only when `AYUMI_OIDC_ALLOWED_DOMAINS` is empty or lists the part of the e-mail address after its last `@`, and an operator with that address exists and is `active`; anything else is `401 unauthenticated`. The session then starts in the state that a password would give (§12.4): `pending_mfa` with an enrolled second factor, `pending_enrollment` when the second factor is required and not enrolled, `full` otherwise. Ayumi's own second factor therefore always applies when the environment requires one, whatever the issuer says about its own methods; recent authentication follows `SEC-06`.
  - **Throttling and audit.** The counters of `SEC-02` apply: the address counter is checked and counted before the flow cookie is examined, and once the ID token names an e-mail address the pair and account counters for it are checked and counted before the operator is looked up, with trusted-device cookies and the account-wide rules exactly as for a password. A refusal keeps the counts, a success takes them back, and an issuer that cannot be reached takes them back too, because that is no guess. A sign-in that single sign-on completes without a second factor is audited like a password sign-in with the detail `method: "sso"` (`SEC-70`).
- `SEC-28` **Password sign-in switch.** `AYUMI_PASSWORD_SIGN_IN=off` is accepted only together with single sign-on. While it is off, `POST /auth/login` treats every e-mail address except `AYUMI_RECOVERY_OWNER_EMAIL` like an unknown one — the same counting, the dummy verification and `401 unauthenticated` — so that the owner recovery of `SEC-08` still works and nobody is locked out when the issuer fails. Passwords are still set by invitations, resets and recovery and are still used for re-authentication (`SEC-06`), which needs no issuer.

### 16.3 Message content

- `SEC-10` Content is sanitized on every write path (create, update, duplicate, import) before it is stored.
- `SEC-11` Sanitization is allow-list based for elements, attributes, URL schemes, selectors, CSS at-rules, properties and functions (§8.2–§8.4), and works on parsed structures, never on text.
- `SEC-12` URL checks run on fully decoded values with the WHATWG URL parser (§8.3).
- `SEC-13` No rendering surface executes author-supplied script. The only script in an app document is the Ayumi bridge, admitted by its hash.
- `SEC-14` A serialized stylesheet never contains `<` or a backslash.
- `SEC-15` Template variables are substituted on the parsed tree, only in text and in three text-like attributes (§8.5).
- `SEC-16` Stored content records the sanitizer policy version and content-policy hash and is sanitized again before delivery when either differs from the running values.
- `SEC-17` The web client renders into two nested shadow roots, applies styles only through constructable stylesheets, uses a Trusted Types policy when one is enforced, filters markup a second time before inserting it and needs no relaxation of the host page's policy beyond the entries listed in §14.3.
- `SEC-18` App web views are configured as in §8.7.
- `SEC-19` The console's live preview renders content in an `<iframe sandbox>` with neither `allow-scripts` nor `allow-same-origin`. The surface frame, not author content, owns the box, the backdrop and the close control on every platform (§8.6), so a message cannot cover the whole screen or remove its way out.

### 16.4 Authorization and change control

- `SEC-20` Authorization is enforced on the server for every admin endpoint, deny by default: first the session state, then the permission, then recent authentication. The console hiding a control is never the control.
- `SEC-21` Concurrent edits are detected with `version` (§7.9).
- `SEC-22` Two-person publishing as in §7.9 when approval is `required`, bound to the hash of exactly what was reviewed, including segment rules.
- `SEC-23` Role management rules of §10.2.
- `SEC-24` API key limits of §10.3.
- `SEC-25` Re-authentication for: inviting, changing or resetting operators; creating API keys; profile export and erasure; changing the password or the second factor; approving one's own submission under the single-approver rule.
- `SEC-26` **Admin address allow-list.** `AYUMI_ADMIN_ALLOWED_ADDRESSES` holds at most 50 address ranges in CIDR notation. A range is an IPv4 address in dotted decimal (four numbers 0–255 without leading zeros) followed by `/` and a prefix length 0–32, or an IPv6 address in hexadecimal groups (1–4 digits each, at most one `::` that stands for at least one group, without an embedded IPv4 part or a zone) followed by `/` and a prefix length 0–128; a prefix length has no leading zeros, and the address bits after the prefix are zero (`203.0.113.0/24`, not `203.0.113.7/24`). An empty list places no restriction. A non-empty list applies to every request whose path is `/v1/admin` or starts with `/v1/admin/`: after the edge check of `SEC-40` and before routing, authentication, reading the body, the limiters and any storage access, a request is answered `403 address_not_allowed` when its client address (`SEC-36`, taken before an IPv6 address is reduced to its /64 prefix; an IPv4-mapped IPv6 address counts as its IPv4 address) is unknown or lies in none of the ranges. An IPv4 range never contains an IPv6 address and the reverse, so every address is allowed only by listing both `0.0.0.0/0` and `::/0`. An environment of the kind `production` needs a non-empty list: the API does not start without one (§18.2), and `ayumi-cx init` (§20.1) and the infrastructure modules (§19.1) refuse such an environment, so that access from everywhere is always a written choice. Other paths — `/v1/health`, `/v1/events`, `/v1/decide`, `/v1/server/*` and the static files, the console's own files included — are not restricted. A refusal is neither an audit entry nor logged with the address (`SEC-47`).

### 16.5 Public API

- `SEC-30` Every input is validated against a schema with the limits of §3.2 before use. Validation failures never echo the offending value.
- `SEC-31` Client keys are per platform and compared in constant time; the `web` key is bound to allowed origins. A client key is an identifier, not a secret: nothing is authorized by it alone except recording events for a new or the caller's own visitor.
- `SEC-32` Rate limits of §12.2 and §12.3 are held in memory. No request causes a storage write before it has passed authentication, validation and the limiters, with the one bounded exception of §11.5.
- `SEC-33` Identity proofs (§5.4), required by default.
- `SEC-34` Decision tokens (§9.4) bind campaign events to a real decision for that visitor: a token counts for at most one exposure and one impression, every distinct click event counts, and a repeated event id counts once.
- `SEC-35` CORS on `/v1/*` uses an explicit allow-list, never `*`, never credentials. The static client script files are public by design and are served with `Access-Control-Allow-Origin: *`; `ayumi-manifest.json` is not.
- `SEC-36` **Client address.** The address used by limiters, throttles and the admin address allow-list (`SEC-26`) is taken from the header named by `AYUMI_CLIENT_ADDRESS_HEADER`, which the edge sets, and only after the edge secret was verified. Without an edge it is the `AYUMI_TRUSTED_PROXY_HOPS`-th entry from the right of `X-Forwarded-For` (0 = the socket address). A port is removed and an IPv6 address is reduced to its /64 prefix. Requests whose address cannot be determined share one key. The address is never stored or logged (`PRIV-02`).
- `SEC-37` **Spend ceiling.** Every infrastructure module sets explicit maxima, each a variable with the default given in §19: on AWS the request rate of the API stage and the maximum on-demand read and write throughput of the table; on GCP the number of instances and the request concurrency of one instance; on Azure the number of replicas, because the HTTP scale rule's concurrency only decides when another replica starts, which the `warnings` output says. Firestore and Cosmos DB serverless have no operator-set throughput ceiling, so there database spend is bounded only through instances × concurrency and the per-request storage budget of §4.4; those modules say so in their `warnings` output and recommend a billing budget alert. On AWS every function instance keeps its own limiter state, so the limiters of §12.2 bound a single client only loosely and the stage throttle is the hard limit. The size of a response is bounded by §9.2, and that of an uploaded image by §3.2. Requests for uploaded images carry no authentication: on AWS they reach only the edge and the store; on GCP and Azure each one that an edge does not answer from its cache reaches an instance, which reads the store at most once a minute for an image and once in 30 seconds for a missing one and sends at most 32 images at a time (§8.8), so these requests stay inside instances × concurrency as well. An attacker can therefore drive spend up to these maxima but cannot raise them; the README states, per cloud, what the maxima amount to. With export enabled, the export worker reads on average at most `AYUMI_EXPORT_READ_BYTES_PER_SECOND` (on AWS a quarter of the table's maximum read throughput), and buffer documents use part of the write maximum (§11.7).
- `SEC-38` The body size limit is enforced while reading the request, before parsing. JSON nested deeper than 16 levels is rejected with `400 validation_failed`; the depth is measured before parsing.
- `SEC-39` **Uploaded images** (§8.8). The type of an image is decided from its bytes alone — signature and structure — never from a name or a declared type; only PNG, JPEG, GIF and WebP are stored, and the type an image is served as follows from that decision alone. Files of these formats can still carry arbitrary bytes in comments, text chunks and, in JPEG, after the first scan, so what keeps a stored file from ever being read as a document is the response: the image type of its extension, `nosniff`, `Content-Disposition: attachment` and the policy `default-src 'none'; frame-ancestors 'none'; sandbox`. Where an edge serves the store directly it passes neither a query string nor a header nor a cookie on to the store, so a request cannot change the type or the disposition the store answers with. The limits of §3.2 on bytes, sides and pixels are enforced before anything is written, and the limits per environment at the time of writing. Keys and file names are derived from the SHA-256 of the bytes and the detected type; nothing an operator supplies becomes part of a key, a path or a response header, and the content behind a URL is never replaced. An image is uploaded before content names it: content that names an image that is not stored is refused when it is saved, submitted, approved and published, and an image whose name campaigns already use cannot be uploaded (`SEC-22`).

### 16.6 Infrastructure and secrets

- `SEC-40` When `AYUMI_EDGE=required`, the API rejects every request whose `X-Ayumi-Edge-Auth` header does not match the edge secret (constant-time) with `403 edge_required`, except a `GET` request whose path is literally `/v1/health` (another method or an encoded spelling of the path needs the header). The Node.js entry point applies the same check to the static files it serves (`403`). The edge adds the header to origin requests and overwrites the client-address header.
- `SEC-41` TLS 1.2 or newer on every listener a module configures; HTTP redirects to HTTPS; the API itself sends `Strict-Transport-Security` (§12.1). Where a provider's default host name decides the TLS policy, the module says so in its `warnings` output, and a `production` environment on AWS requires a custom domain.
- `SEC-42` The object store of uploaded images is private, readable only by the edge or by the API's runtime identity, never publicly readable, writable or listable. The export store follows `SEC-87`. Static assets contain no secrets.
- `SEC-43` Runtime identities have only the actions and resources they need: read and write on the one database, read on their own secrets, write on their own logs, and on the one store of uploaded images the object operations the API uses — writing and deleting, and reading only where the API serves the images — granted at the scope of that store. The push worker has its own identity with the same database, secret and log access and no access to the image store; the identity that starts it may only start it. In Google Cloud the push worker's identity — its own service account, or the identity federated from its AWS role or Azure managed identity — holds on the Firebase project one custom role with the single permission `cloudmessaging.messages.create` and nothing else. Where a cloud offers these operations only inside a predefined role (GCP), that role is granted at the scope of the one store and §19.3 says what else it contains. The export worker: `SEC-87`. No wildcard resources, no administrative roles.
- `SEC-44` **Secrets** (master, token and identity secrets, the password hashes for bootstrap and recovery, the client secret of single sign-on) are generated or supplied at deploy time, kept in the provider's secret store and read at runtime. They never appear in committed files, in `.tfvars` or in Terraform state: modules use ephemeral values and write-only arguments. The edge secret is the one exception — it has to be part of the edge's configuration — so the state file is handled as a secret (§19.1).
- `SEC-45` Data is encrypted at rest with provider-managed keys.
- `SEC-46` Databases have point-in-time recovery enabled and deletion protection on by default.
- `SEC-47` Logs are structured JSON with request id, route template, status and duration. They never contain request bodies, query strings, visitor or user identifiers, client addresses, credentials or tokens. Platform request logs that would record client addresses are switched off or excluded by the module. Retention is configurable (default 30 days).
- `SEC-48` Static responses carry `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. Console files additionally carry the policy of `SEC-56`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin` and a `Permissions-Policy` that denies camera, microphone, geolocation and payment. Client files carry the headers of §14.3. Uploaded images carry the headers of §8.8.
- `SEC-49` A web application firewall or edge rate limit can be enabled per environment where an edge exists. It is on by default for an environment of kind `production` that has an edge, and an operator can attach a policy they already have instead of a new one.

### 16.7 Keys

Purpose-specific keys are derived from the master secret with HKDF-SHA-256, `salt` = the environment name, `info` = `ayumi/<purpose>/v1`, 32 bytes, where `<purpose>` is the key name without `K_`, with `_` written as `-` (`user`, `property`, `assign`, `field`, `csrf`, `throttle`, `audit`, `audit-target`, `handle`, `meta`, `sso`, `push-field`, `push-index`, `push-receipt`, `export`, and `token` for `K_token`, which is derived the same way from the token secret). A key is never used for two purposes.

| Key | Purpose | Derived from |
|---|---|---|
| `K_user`, `K_property` | pseudonyms (§5.2) | master secret |
| `K_assign` | arm assignment (§7.7) | master secret |
| `K_field` | encryption of second-factor secrets | master secret |
| `K_csrf` | CSRF tokens | master secret |
| `K_throttle` | sign-in throttle keys, operator e-mail index | master secret |
| `K_audit` | audit chain (`SEC-72`) | master secret |
| `K_audit_target` | profile targets of audit entries (`SEC-71`) | master secret |
| `K_handle` | profile handles, their session binding and the profile history, export and erase cursors (§12.4) | master secret |
| `K_meta` | environment marker check value and recovery fingerprints | master secret |
| `K_sso` | single sign-on flow cookie, `state`, `nonce` and PKCE verifier (`SEC-27`) | master secret |
| `K_push_field` | encryption of push tokens (§7.12) | master secret |
| `K_push_index` | push token index keys (§7.12) | master secret |
| `K_push_receipt` | push receipt hashes (§7.14) | master secret |
| `K_export` | keyed values of export rows and erasure entries (§11.7); used by the API only | master secret |
| `K_token` | decision tokens (§9.4) and push open tokens (§7.15), told apart by `t` | token secret |
| — | identity proofs (§5.4) | identity secret, used as the HMAC key |
| — | edge header (`SEC-40`) | edge secret, compared directly |

- Secrets are at least 32 random bytes in standard base64 with padding (RFC 4648 §4); every use takes the decoded bytes. HKDF takes the decoded secret as input keying material and the UTF-8 bytes of `salt` and `info`.
- The token, identity and edge secrets can be **rotated**: their setting accepts `current` or `current,previous`. New values are produced with the first; both are accepted.
- The master secret cannot be rotated in version 1 (§1.5); the environment marker detects a changed value.

### 16.8 Application hardening

- `SEC-50` No dynamic code evaluation (`eval`, `new Function`, string timers) in any package.
- `SEC-51` Secrets and personal data are never written to logs, error messages or audit details.
- `SEC-52` No regular expression is built from operator or visitor input, and matching on such input is linear-time.
- `SEC-53` CSV formula neutralization (§11.6).
- `SEC-54` Property and map keys named `__proto__`, `prototype` or `constructor` are rejected; records with dynamic keys are built without a prototype.
- `SEC-55` All comparisons of secrets, tokens, digests and codes are constant-time.
- `SEC-56` Admin console policy: `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; style-src-attr 'none'; img-src 'self' data: <asset origins>; font-src 'self'; connect-src 'self'; frame-src 'self' about:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. Inline `<style>` elements are allowed only because the sandboxed preview frame needs them; there is no inline script and no third-party origin.
- `SEC-57` Fail closed: a storage or rendering error during a decision yields no message for that campaign; an invalid or weak configuration prevents the API from starting (§18).
- `SEC-58` Start-up checks of §18.2.
- `SEC-59` Error responses never include stack traces, file paths, query text or driver messages.

### 16.9 Supply chain

- `SEC-60` The lockfile is committed and CI installs with a frozen lockfile.
- `SEC-61` Dependency install scripts are disabled for every package.
- `SEC-62` Newly published dependency versions are not adopted for 3 days.
- `SEC-63` The web client is published as immutable versioned files with a Subresource Integrity value (`sha384`), and installation instructions include it (§14.3).
- `SEC-64` CI runs build, lint, type check, unit tests, end-to-end tests and a dependency audit; third-party CI actions are pinned to commit hashes.
- `SEC-65` The API container runs as a non-root user on a minimal base image with a read-only root file system where the platform offers that setting; where it does not (Cloud Run, Container Apps), the application files belong to root and are not writable by the user the container runs as.

### 16.10 Audit log

- `SEC-70` **Recorded:** complete sign-ins (with the detail `method`: `totp`, `recovery_code` or `passkey` when the second factor completed it, `sso` when single sign-on completed it alone, none for a password alone), sign-outs of `full` sessions, blocks that start (`SEC-02`) when they concern an existing operator — at most one entry per operator, counter and 15 minutes, with that operator as `target`, the actor `system`, and neither the submitted e-mail text nor any address or address hash in the entry — changes of password, second factor and recovery codes — the registration of a passkey (`auth.passkey.register`) and its deletion (`auth.passkey.delete`), each with the passkey as `target` and its name as label, and the removal of the authenticator app (`auth.mfa.totp.remove`) included — re-authentication (with the detail `method` of the second factor), bootstrap and recovery; every create, update and state change of campaigns, push campaigns and segments, and every push test send (`push.test`); the start (`push.send.start`), end (`push.send.finish`, with the totals as details) and failure (`push.send.fail`, with the reason) of every push send, with the actor `system`; uploads that store a new image and deletions of images; preview bindings; imports and exports; operator, invitation and API key changes; profile lookup and `explain` (both read a profile; history reads use the handle of an audited lookup), export and erasure; and requests of signed-in operators that were denied for a missing permission (at most one entry per operator, route and minute, action `access.denied`, details `{ route, permission }`; the request is refused even when the entry cannot be written). Individual failed sign-ins, blocks for unknown e-mail addresses and blocks of an address alone are not chained — anybody on the internet can cause them — but counted (`SEC-02`) and written to the log as counts.
- `SEC-71` Entry:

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

  The target of a profile action is `hex(HMAC-SHA-256(K_audit_target, profileId))`, never the id.
- `SEC-72` **Chain.** `hash = hex(HMAC-SHA-256(K_audit, prevHash + "\n" + canonicalJson(entry without hash)))`, with 64 zeros as the `prevHash` of the first entry. Entries are the source of truth: an append reads the head hint, finds the true head by querying forward from it, writes the next sequence number with `ifAbsent` and, on a conflict, repeats (at most 5 attempts with jitter). The hint only moves forward: it is rewritten with a conditional `put` after an append, and a conditional write that fails is ignored. Because every attempt starts from the true head, a lagging hint can never make later appends fail. Readers find the head the same way.
- `SEC-73` There is no API to modify or delete audit entries, and entries do not expire. The entry for a change is written **before** the change is committed; when the entry cannot be written the change is refused with `503`, and a change that then fails gets a second entry with outcome `failure` and the same `requestId`.
- `SEC-74` After every append the API writes the sequence number and hash to its log as a checkpoint, so the cloud's log store holds an independent witness of the chain.
- `SEC-75` `GET /v1/admin/audit-logs/verify` recomputes the chain over a range and returns

```ts
interface AuditVerification { valid: boolean; checked: number; headSeq: number; nextSeq: number | null; firstInvalidSeq?: number }
```

### 16.11 Push notifications

- `SEC-80` **Outbound requests of push** (`PRIV-01`). Only the push worker makes them, only while push is configured, and only to: `<AYUMI_PUSH_FCM_ORIGIN>/v1/projects/<AYUMI_PUSH_FCM_PROJECT_ID>/messages:send`; with `AYUMI_PUSH_CREDENTIALS` `aws` or `azure`, `<AYUMI_PUSH_STS_ORIGIN>/v1/token`; and with `AYUMI_PUSH_WIF_SERVICE_ACCOUNT`, `<AYUMI_PUSH_IAM_ORIGIN>/v1/projects/-/serviceAccounts/<that account>:generateAccessToken`. The origins default to `https://fcm.googleapis.com`, `https://sts.googleapis.com` and `https://iamcredentials.googleapis.com`; any other value is refused at start-up except under the local relaxations of §18.2 with a loopback host. The project id matches `^[a-z][a-z0-9-]{4,28}[a-z0-9]$` before it is placed in a path. Requests follow no redirect, carry no cookie, end after 10 seconds and read at most 64 KiB of an answer. The public API, the admin API and the clients make no request for push to any host other than the Ayumi endpoint. Inside the platform, the worker obtains its own credentials from the platform's metadata or identity endpoint, as every runtime identity does.
- `SEC-81` **Registration bounds.** A push registration is written only after the client key, the platform, the body and the request limiters passed, only for a visitor that already has a profile or link, never for a token outside its pattern, and — for a new device — only after the limiters of new push devices and the environment's `AYUMI_PUSH_MAX_DEVICES` passed. A visitor holds at most one token and a token belongs to at most one visitor (§7.12).
- `SEC-82` **Push content.** Plain text within the limits of §7.12, without control or bidirectional characters, template variables or personal data found by the `PRIV-05` scanners; links follow §8.3. Content is delivered only from an `approved` snapshot (§7.13), so two-person approval (`SEC-22`) covers exactly what is sent, including the segment rules.
- `SEC-83` **Keyless access to Google.** The push worker authenticates with its runtime identity: on GCP the service account of its own service through the metadata server; on AWS the temporary credentials of its own role, from which `google-auth-library` signs an AWS `GetCallerIdentity` request that Google's token exchange verifies; on Azure a token of its own user-assigned managed identity for `AYUMI_PUSH_AZURE_TOKEN_AUDIENCE`. On AWS and Azure the worker then exchanges the federated access token at `generateAccessToken` for a short-lived token of the service account named in `AYUMI_PUSH_WIF_SERVICE_ACCOUNT`, because FCM does not accept a federated access token directly; that service account has no key, holds the send role on the Firebase project, and lets only the worker's federated principal use it (`roles/iam.workloadIdentityUser`, README). On `local`, application default credentials are accepted only of the types `authorized_user` and `external_account`. No service-account key is created, read or accepted: the API refuses to start with push configured while `GOOGLE_APPLICATION_CREDENTIALS` is set, and credentials of the type `service_account` are refused. Access tokens are kept in memory only, until 5 minutes before they expire, and are never logged. The workload identity provider admits only the worker's AWS role or managed identity by an attribute condition (README).
- `SEC-84` **At most once.** A device receives at most one message per send (§7.14): the run records each slice as pending before its first request and never sends a pending slice again; an outcome that cannot be known is not retried; each message carries the campaign id as its collapse key. An open token counts once per profile and campaign (§7.15). A test send is removed from the queue before its one request, so it too is sent at most once.
- `SEC-85` **No public entry point for sending.** The push worker is reachable only by the cloud's scheduler identity: by direct invocation authorized by IAM (AWS), through a Cloud Run service with internal ingress whose only invoker is the scheduler's service account (GCP), or as a job without ingress (Azure). It accepts only the tick and takes no input that selects what is sent.
- `SEC-86` **Sending bounds.** At most `AYUMI_PUSH_CONCURRENCY` requests in flight, at most 3 attempts per message, a pause of all requests after `429` for its `Retry-After`, and at most `AYUMI_PUSH_DAILY_LIMIT` devices examined per calendar day. The bounds hold for the deployment, because one tick sends at a time (§7.14).

### 16.12 Export

- `SEC-87` **Export store and worker.** The export store is private, separate from the store of uploaded images, never readable by the edge, encrypted at rest, reachable only over TLS 1.2 or later where the module can require it (AWS and Azure; on GCP the module sets no minimum version and the versions Cloud Storage accepts apply), and has a lifecycle rule that deletes files `AYUMI_EXPORT_RETENTION_DAYS` after they are written (in the *local* topology the `directory` driver deletes nothing, and files stay until the operator removes them); only principals the operator grants, and on GCP the export worker, can read it. The export worker has its own identity with no access to the secret store, its own log, and on the database only reads and writes of the export documents — on AWS restricted to the partitions `EXPORT#…`, `EXPORT_ERASED` and `EXPORT_STATE`; on GCP and Azure the database role of the push worker, as those databases cannot restrict access by partition. On the export store it may only write objects: on AWS only under `v1/` and only in a bucket of the operator's own account (`s3:ResourceAccount`); on GCP with the predefined role `roles/storage.objectUser` on that bucket alone, which also reads, lists and deletes; on Azure anywhere in the container `export`. On GCP and Azure the lifecycle rule therefore covers every object of the store. On GCP the worker writes to the bucket by its name without checking the owning project, so a bucket of the same name created elsewhere after the operator deleted the store by hand while export stayed on could receive files; the store is deleted by switching export off (§19). The API's identity has no access to the export store. The worker is reachable only by the cloud's scheduler identity (as `SEC-85`), and its log records counts and durations only, never a row, a key or a location credential (`SEC-47`).
- `SEC-88` **Export bounds.** Export rows are split into buffer documents of at most 300,000 bytes, at most one per stored event of a piece, so enabling export never makes an accepted request fail. Buffer documents expire 72 hours after the end of their hour. The worker paces database reads to `AYUMI_EXPORT_READ_BYTES_PER_SECOND` on average, reads at most 25 documents a page, compresses while writing, closes a file at 50,000 rows, 64 MiB uncompressed, 3.5 MiB compressed or 220 seconds into the run, writes at most 40 files a run, keeps at most 100,000 erased keys for an hour, and holds a lease of 330 seconds, so at most one run is active.

---

## 17. Privacy requirements

| ID | Requirement |
|---|---|
| `PRIV-01` | Operator-controlled egress (P1). The only outbound connections made by any component are to the operator's own database, object store, secret store and log sink, and three exceptions the operator chooses, each only while it is configured: from the API to the three addresses of the one issuer named in `AYUMI_OIDC_ISSUER` (`SEC-27`), carrying only the client credentials, the authorization code and the PKCE verifier; and from the push worker to the addresses of `SEC-80`, carrying for each message only the device token, the notification's title, body and link, and the open token (§7.15), and for the token exchange only the worker's own signed identity. When the operator enables e-mail delivery, the sender passes the recipient, sender, subject and body to the configured delivery service (§12.6). No other visitor data and no operator data leave the account. Export (§11.7) writes only to an object store in the operator's own account and is not an exception. |
| `PRIV-02` | IP addresses and raw user-agent strings are never stored or logged. Two derivatives exist: limiter keys held in memory under a random per-process key, and keyed hashes for sign-in throttling that expire within 24 hours. Edge and platform access logging is off or excluded. |
| `PRIV-03` | Application user ids are pseudonymized and never stored (§5.2). |
| `PRIV-04` | Profile properties that are direct identifiers are pseudonymized (§5.5). |
| `PRIV-05` | E-mail addresses and payment-card numbers are redacted from free text (§5.5). |
| `PRIV-06` | URL hygiene (§4.5). |
| `PRIV-07` | Retention: events 180 days, inactive profiles 395 days, single-session anonymous profiles 7 days; configurable; push devices 60 days after their last registration, push receipts and recent-send entries 8 days, queued test sends (which hold the visitor id) 1 day; enforced by the database's native expiry. Push receipts hold 64-bit keyed hashes of visitor ids, are not erased one by one and expire within 8 days. With export enabled: export buffer documents 72 hours after the end of their hour; export erasure entries the event retention, at least 4 days; exported files `AYUMI_EXPORT_RETENTION_DAYS` (default 30, not more than the event retention) after they are written. As events expire from `occurredAt` and files from when they are written, an exported row can outlive its event by up to about 11 days (receipt up to 7 days late, export up to 72 hours late, the lifecycle rule up to about a day late). |
| `PRIV-08` | Consent, opt-out and Global Privacy Control (§4.7). |
| `PRIV-09` | Data-subject requests: lookup, export and erasure of one person's data by visitor id or user id (§12.4), with identifiers kept out of URLs and logs. With export enabled, an erasure is also written as erasure rows of §11.7 and the erased profiles' rows are left out of later files; rows already exported remain in the export store for up to `AYUMI_EXPORT_RETENTION_DAYS` after their file was written, and the erasure confirmation says so. |
| `PRIV-10` | First-party storage only. No cookies, no fingerprinting, no cross-site identifiers; the visitor id is random and scoped to the embedding site or app. |
| `PRIV-11` | Preview traffic never enters profile state or statistics. |
| `PRIV-12` | The e-mail address and display name are the only personal data of operators that is stored. |
| `PRIV-13` | Rendering a message discloses nothing to third parties: images load only from the operator's own origins (§8.3), and the Android message web view has Safe Browsing turned off (§8.7). |
| `PRIV-14` | An uploaded image is public from the moment it is stored: anyone who knows its URL can fetch it without authentication, whether or not a message uses it, and because the URL follows from the content, a person who holds the same file can find out whether an environment stores it. The console says so next to the upload control. To keep a position from being published by accident, an upload is refused when its metadata holds GPS fields in one of the two forms listed in §8.8: an Exif GPS pointer, or the text `GPSLatitude` or `GPSLongitude`. That is all that is detected, nothing else is guaranteed, and nothing is removed: place names, an embedded thumbnail, data after the first scan of a JPEG file, compressed text chunks, other metadata (the maker and model of the camera, the time, maker-specific notes, comments) and the picture itself are published as they are. An image is withdrawn by the deletion of §8.8, which also says how long copies outlive it. No access log is kept for the delivery of images (`PRIV-02`). |
| `PRIV-15` | A push notification carries no personal data: its text is written by operators, contains no template variable and is refused when the `PRIV-05` scanners find an e-mail address or a card number in it; the only per-device values in a message are the device token and the open token, whose visitor binding is a truncated hash of the random visitor id. The console says next to the text that it travels through Google's and Apple's servers. |
| `PRIV-16` | Export rows have no field for visitor ids, user ids, user keys, event ids, session ids, IP addresses, user-agent strings, e-mail addresses, push tokens, page titles, referrers beyond their origin or profile properties. Free-text fields — the properties of events (`properties_json`), page URLs and paths after §4.5, screen names, and the label a client sends with a campaign click (`campaign_label`, at most 64 characters) — are exported as stored and contain whatever the operator's code recorded within §5.5; Ayumi does not inspect them further. Per-person values are keyed hashes under `K_export`; they link the rows of one person within one environment, and anyone who can read the export store and send one event as a known visitor or user can learn that person's keys. Exported files are therefore pseudonymous personal data. Preview events and events received before export was enabled are not exported. |

---

## 18. Configuration

### 18.1 Environment variables

The API is configured only through environment variables. Unknown `AYUMI_*` variables are an error at start-up. Other variables that a module sets for the platform are ignored by the API's configuration: `SECRETS_REVISION` (§19.1) and, on Azure, `AZURE_CLIENT_ID`, the client id of the app's user-assigned identity, from which the API's credential obtains its database tokens. An empty value counts as unset; for a comma-separated list it is the empty list. List entries are trimmed, an empty entry is malformed and duplicates are dropped.

| Variable | Default | Meaning |
|---|---|---|
| `AYUMI_ENV` | — (required) | Environment name, `^[a-z][a-z0-9-]{0,14}[a-z0-9]$`. |
| `AYUMI_ENV_KIND` | — (required) | `production`, `staging`, `test` or `development`. |
| `AYUMI_CLOUD` | — (required) | `aws`, `gcp`, `azure` or `local`. |
| `AYUMI_REGION` | — | Informational, shown in settings. |
| `AYUMI_PUBLIC_URL` | — (required) | Public origin of the environment. |
| `AYUMI_HOST`, `PORT` | `127.0.0.1` for `local`, else `0.0.0.0`; `8787` | Listening address and port of the Node.js server entry point. |
| `AYUMI_STORAGE` | — (required) | `memory`, `sqlite`, `dynamodb`, `firestore` or `cosmosdb`. |
| `AYUMI_SQLITE_PATH` | — | SQLite file. |
| `AYUMI_DYNAMODB_TABLE` | — | Table name. |
| `AYUMI_FIRESTORE_DATABASE`, `AYUMI_FIRESTORE_COLLECTION` | —, `ayumi` | Named database and collection. |
| `AYUMI_COSMOS_ENDPOINT`, `AYUMI_COSMOS_DATABASE`, `AYUMI_COSMOS_CONTAINER` | — | Cosmos DB location. |
| `AYUMI_OBJECT_STORAGE` | — | `memory`, `directory`, `s3`, `gcs` or `azure-blob`: where uploaded images are kept (§15.5). Unset means no object store, and image upload is off. |
| `AYUMI_OBJECT_DIR` | — | Directory of the `directory` driver. |
| `AYUMI_S3_BUCKET` | — | Bucket name. |
| `AYUMI_GCS_BUCKET` | — | Bucket name. |
| `AYUMI_BLOB_ENDPOINT`, `AYUMI_BLOB_CONTAINER` | — | Blob endpoint of the storage account — an `https:` URL without path, query or fragment, accepted with or without the final `/`, like `AYUMI_COSMOS_ENDPOINT` — and container name. |
| `AYUMI_IMAGE_TOTAL_MB` | `100` | 0–1000. Total size of uploaded images in MiB (§3.2); `0` turns upload off. 1000 is what 500 images of 2 MiB come to. |
| `AYUMI_CLIENT_KEY_WEB`, `_IOS`, `_ANDROID` | — | Per-platform client keys (`ck_<platform>_<32 hex>`). A platform without a key is disabled. The Flutter client uses the iOS and Android keys. |
| `AYUMI_ALLOWED_ORIGINS` | empty | Comma-separated web origins allowed to send data. |
| `AYUMI_MASTER_SECRET` | — (required) | Root secret for the keys of §16.7. |
| `AYUMI_TOKEN_SECRET` | — (required) | Decision tokens; `current` or `current,previous`. |
| `AYUMI_IDENTITY_VERIFICATION` | `required` | `required` or `unverified` (§5.4). |
| `AYUMI_IDENTITY_SECRET` | — | Identity proofs; `current` or `current,previous`. |
| `AYUMI_EDGE` | — (required) | `required` or `none` (`SEC-40`). |
| `AYUMI_EDGE_SECRET` | — | `current` or `current,previous`. |
| `AYUMI_CLIENT_ADDRESS_HEADER` | — | Header set by the edge (`SEC-36`). |
| `AYUMI_TRUSTED_PROXY_HOPS` | `0` | 0–5, used without an edge (`SEC-36`). |
| `AYUMI_ADMIN_ALLOWED_ADDRESSES` | empty | Comma-separated address ranges in CIDR notation from which the admin API may be used (`SEC-26`); empty places no restriction. Required for the kind `production`, where `0.0.0.0/0,::/0` allows every address. |
| `AYUMI_OIDC_ISSUER` | — | Issuer of single sign-on (`SEC-27`): an absolute `https:` URL of at most 255 characters without user information, query or fragment, used exactly as written. Unset means no single sign-on. |
| `AYUMI_OIDC_CLIENT_ID` | — | Client id issued by the issuer: 1–255 visible ASCII characters. |
| `AYUMI_OIDC_CLIENT_SECRET` | — | Client secret issued by the issuer: 1–512 visible ASCII characters. A secret (`SEC-44`). |
| `AYUMI_OIDC_ALLOWED_DOMAINS` | empty | Comma-separated e-mail domains (lower case, at most 50) that single sign-on accepts; empty accepts every domain of an existing operator. |
| `AYUMI_PASSWORD_SIGN_IN` | `on` | `on` or `off` (`SEC-28`). |
| `AYUMI_PUSH_FCM_PROJECT_ID` | — | Firebase project of the apps, `^[a-z][a-z0-9-]{4,28}[a-z0-9]$` (§7.12). Unset means no push. |
| `AYUMI_PUSH_CREDENTIALS` | — | `gcp`, `aws` or `azure`: how the push worker obtains Google access tokens (`SEC-83`). Required with push; outside `local` it equals `AYUMI_CLOUD`. |
| `AYUMI_PUSH_WIF_AUDIENCE` | — | Workload identity provider, `//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>` with the pool and provider ids matching `^[a-z0-9-]{4,32}$`. Required for `aws` and `azure`, refused for `gcp`. Not a secret. |
| `AYUMI_PUSH_WIF_SERVICE_ACCOUNT` | — | Service account e-mail (`<id>@<project>.iam.gserviceaccount.com`) to impersonate after the exchange; only with `aws` or `azure`. The API starts without it, but FCM refuses a federated access token, so a working setup on AWS and Azure sets it (`SEC-83`). |
| `AYUMI_PUSH_AZURE_TOKEN_AUDIENCE` | — | Application ID URI for which the managed identity requests its token, an `api:` URI of at most 255 characters; required for `azure`, refused otherwise. |
| `AYUMI_PUSH_MAX_DEVICES` | `200000` | 1–1,000,000 (`SEC-81`). |
| `AYUMI_PUSH_DAILY_LIMIT` | `50000` | 0–1,000,000 devices examined per calendar day; `0` pauses sending (`SEC-86`). |
| `AYUMI_PUSH_TICK_MINUTES` | `1` | 1–15; the interval of the scheduler the module creates (§7.14). |
| `AYUMI_PUSH_CONCURRENCY` | `20` | 1–50 requests in flight. |
| `AYUMI_PUSH_FCM_ORIGIN`, `AYUMI_PUSH_STS_ORIGIN`, `AYUMI_PUSH_IAM_ORIGIN` | `https://fcm.googleapis.com`, `https://sts.googleapis.com`, `https://iamcredentials.googleapis.com` | Another value only under the local relaxations, as an origin on a loopback host (`SEC-80`); used by tests. |
| `AYUMI_SECRETS_PROVIDER` | `env` | `env`, or `aws-ssm`: the secrets are read once at start from the parameters under `AYUMI_SECRETS_PREFIX`. |
| `AYUMI_SECRETS_PREFIX` | — | Parameter path, e.g. `/ayumi/prod`. |
| `AYUMI_BOOTSTRAP_ADMIN_EMAIL`, `AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH` | — | First owner (`SEC-08`). |
| `AYUMI_RECOVERY_OWNER_EMAIL`, `AYUMI_RECOVERY_PASSWORD_HASH` | — | Owner recovery (`SEC-08`). |
| `AYUMI_MFA` | `required` | `required` or `optional`. |
| `AYUMI_PUBLISH_APPROVAL` | `required` | `required` or `off`. |
| `AYUMI_TIMEZONE` | `UTC` | Reporting time zone (IANA name). Fixed for the life of the environment. |
| `AYUMI_EVENT_RETENTION_DAYS` | `180` | 1–3650. |
| `AYUMI_PROFILE_RETENTION_DAYS` | `395` | 30–3650. |
| `AYUMI_COUNTER_SHARDS` | `4` | 1–16. |
| `AYUMI_LIVE_FEED` | `on` | `on` or `off` (§11.3). |
| `AYUMI_EXPORT` | `off` | `on` or `off` (§11.7). With `on` the API writes export buffer documents; it writes erasure entries whatever the value. The export worker does nothing while it is not `on`. |
| `AYUMI_EXPORT_RETENTION_DAYS` | `30` | 1 to `AYUMI_EVENT_RETENTION_DAYS`: the days an exported file is kept, shown by the console; only with `AYUMI_EXPORT=on`. |
| `AYUMI_EXPORT_READ_BYTES_PER_SECOND` | `409600` | Export worker: 4,096–100,000,000 bytes of documents read per second (§11.7). |
| `AYUMI_EXPORT_STORAGE` | — | Export worker: the driver of the export store, `memory`, `directory`, `s3`, `gcs` or `azure-blob` (§15.5); required with `AYUMI_EXPORT=on`. |
| `AYUMI_EXPORT_DIR`, `AYUMI_EXPORT_S3_BUCKET`, `AYUMI_EXPORT_GCS_BUCKET`, `AYUMI_EXPORT_BLOB_CONTAINER` | — | Export worker: the location for its driver; `azure-blob` takes the account from `AYUMI_BLOB_ENDPOINT`. |
| `AYUMI_PII_KEYS`, `AYUMI_PII_PLAIN_KEYS` | empty | Additions to / exemptions from `PRIV-04`. |
| `AYUMI_URL_QUERY_ALLOWLIST` | `utm_source,utm_medium,utm_campaign,utm_term,utm_content` | Query parameters kept by URL hygiene. |
| `AYUMI_URL_PATH_REDACT` | empty | Glob patterns for paths that are stored as the pattern (§4.5). |
| `AYUMI_ASSET_ORIGINS` | empty | Additional `https:` origins allowed for images. |
| `AYUMI_LINK_SCHEMES` | empty | Custom URL schemes allowed in links: `^[a-z][a-z0-9+.-]{1,31}$`, excluding `javascript`, `data`, `vbscript`, `blob`, `file`, `about`, `intent`, `content`, `filesystem`, `view-source`, `http`, `https`, `ws`, `wss`, `ftp`, `mailto` and `tel`. |
| `AYUMI_ALLOW_HTTP_LINKS` | `false` | Allow `http:` links (local development only). |
| `AYUMI_STATIC_DIR` | — | When set, the Node.js entry point also serves the console and the client files from this directory with the headers of `SEC-48`, compressing text files of 1 KiB or more with gzip when the request accepts it. |
| `AYUMI_WEB_MANIFEST` | `<AYUMI_STATIC_DIR>/ayumi-manifest.json` | Release manifest of the web client (§14.3), used by `/settings`, which answers `503 unavailable` while no manifest can be read. |
| `AYUMI_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |

With `aws-ssm` the parameters are `master-secret`, `token-secret`, `identity-secret`, `edge-secret`, `bootstrap-admin-password-hash`, `recovery-password-hash` and `oidc-client-secret` under the prefix; a missing optional parameter is treated as unset.

The export worker reads only `AYUMI_CLOUD`, `AYUMI_REGION`, `AYUMI_STORAGE` with the variables of its driver, `AYUMI_EVENT_RETENTION_DAYS`, `AYUMI_LOG_LEVEL`, `AYUMI_BLOB_ENDPOINT` and the `AYUMI_EXPORT*` variables other than `AYUMI_EXPORT_RETENTION_DAYS`; it ignores the other settings of this table. The API ignores `AYUMI_EXPORT_READ_BYTES_PER_SECOND`, `AYUMI_EXPORT_STORAGE` and the export locations.

### 18.2 Start-up checks (`SEC-58`)

The API refuses to start when:

- a required variable is missing, a value is malformed or an unknown `AYUMI_*` variable is present;
- a secret decodes to fewer than 32 bytes;
- `AYUMI_EDGE=required` without an edge secret and a client-address header;
- `AYUMI_ENV_KIND=production` without an address range in `AYUMI_ADMIN_ALLOWED_ADDRESSES` (`SEC-26`), also under the local relaxations;
- `AYUMI_IDENTITY_VERIFICATION=required` without an identity secret;
- an allowed origin or asset origin is not an exact origin, or contains a wildcard;
- `AYUMI_OBJECT_STORAGE` is set without the location variables of its driver, or `AYUMI_BLOB_ENDPOINT` is not an `https:` URL without path, query and fragment;
- `AYUMI_SECRETS_PROVIDER=aws-ssm` without `AYUMI_SECRETS_PREFIX`, or with a secret variable also set in the environment;
- `AYUMI_BOOTSTRAP_ADMIN_EMAIL` or `AYUMI_RECOVERY_OWNER_EMAIL` is set without its password hash;
- one of `AYUMI_OIDC_ISSUER`, `AYUMI_OIDC_CLIENT_ID` and `AYUMI_OIDC_CLIENT_SECRET` is set without the other two, or `AYUMI_OIDC_ALLOWED_DOMAINS` is set without them;
- `AYUMI_PASSWORD_SIGN_IN=off` without single sign-on;
- an `AYUMI_PUSH_*` variable is set without `AYUMI_PUSH_FCM_PROJECT_ID`, or the project id without `AYUMI_PUSH_CREDENTIALS`; `aws` or `azure` without `AYUMI_PUSH_WIF_AUDIENCE`; `azure` without `AYUMI_PUSH_AZURE_TOKEN_AUDIENCE`; a variable of §18.1 that its mode refuses; `AYUMI_PUSH_CREDENTIALS` other than `AYUMI_CLOUD` outside `local`; an origin override outside the local relaxations or not on a loopback host;
- push is configured while `GOOGLE_APPLICATION_CREDENTIALS` is set (`SEC-83`);
- `AYUMI_EXPORT_RETENTION_DAYS` is set while `AYUMI_EXPORT` is not `on`, or is greater than `AYUMI_EVENT_RETENTION_DAYS`.

The export worker refuses to start when a variable it reads is malformed, an unknown `AYUMI_*` variable or a secret variable of §18.1 is set (it reads no secret, `SEC-87`), or, with `AYUMI_EXPORT=on`, `AYUMI_EXPORT_STORAGE` is missing or set without the location variables of its driver; outside `AYUMI_CLOUD=local` also when the storage is `memory` or `sqlite` or the export store is `memory` or `directory`.

The API does not contact the issuer at start: an issuer that cannot be reached makes only the single sign-on requests answer `503` (`SEC-27`). Neither the API nor the push worker contacts Google at start; a refusal from Google makes only the send concerned fail (§7.14).

**Local relaxations** apply only when `AYUMI_CLOUD=local` **and** the host of the public URL is `localhost`, `127.0.0.1` or `[::1]`. In every other case the API also refuses to start when the public URL, an allowed origin, an asset origin or the issuer of single sign-on is not `https:`, when `AYUMI_ALLOW_HTTP_LINKS` is true, when the storage is `memory` (and, in a cloud, `sqlite`), or when the object storage is `memory` (and, in a cloud, `directory`).

### 18.3 Where each setting comes from

| Setting | Variable | Terraform variable | `init` flag |
|---|---|---|---|
| Environment name, kind | `AYUMI_ENV`, `AYUMI_ENV_KIND` | `env`, `env_kind` | `--env`, `--kind` |
| Cloud, region | `AYUMI_CLOUD`, `AYUMI_REGION` | (the module), `region` | `--cloud`, `--region` |
| Public URL | `AYUMI_PUBLIC_URL` | derived by the module (§19.1); `custom_domain`, `acm_certificate_arn` (AWS) | `--public-url`, `--domain`, `--certificate-arn` |
| Client keys | `AYUMI_CLIENT_KEY_*` | `client_keys` | `--clients`, `--rotate-client-keys` |
| Allowed origins | `AYUMI_ALLOWED_ORIGINS` | `allowed_origins` | `--allowed-origins` |
| Edge | `AYUMI_EDGE`, `AYUMI_EDGE_SECRET`, `AYUMI_CLIENT_ADDRESS_HEADER` | `enable_edge` (GCP, Azure) | `--edge` |
| Existing edge policy | (none) | `waf_policy_id` | `--waf-policy-id` |
| Admin address allow-list | `AYUMI_ADMIN_ALLOWED_ADDRESSES` | `admin_allowed_addresses` | `--admin-allowed-addresses` |
| Identity verification | `AYUMI_IDENTITY_VERIFICATION`, `AYUMI_IDENTITY_SECRET` | `identity_verification` | `--identity-verification` |
| Second factor, approval | `AYUMI_MFA`, `AYUMI_PUBLISH_APPROVAL` | `mfa`, `publish_approval` | `--mfa`, `--approval` |
| First owner | `AYUMI_BOOTSTRAP_ADMIN_*` | `admin_email`, `admin_password_hash` | `--admin-email`, `--admin-password-stdin` |
| Owner recovery | `AYUMI_RECOVERY_*` | `recovery_owner_email`, `recovery_password_hash` | `--reset-admin` |
| Single sign-on | `AYUMI_OIDC_ISSUER`, `AYUMI_OIDC_CLIENT_ID`, `AYUMI_OIDC_CLIENT_SECRET`, `AYUMI_OIDC_ALLOWED_DOMAINS` | `oidc_issuer`, `oidc_client_id`, `oidc_client_secret`, `oidc_allowed_domains` | `--oidc-issuer`, `--oidc-client-id`, `--oidc-client-secret-stdin`, `--oidc-allowed-domains` |
| Password sign-in | `AYUMI_PASSWORD_SIGN_IN` | `password_sign_in` | `--password-sign-in` |
| Push notifications | `AYUMI_PUSH_FCM_PROJECT_ID`, `AYUMI_PUSH_WIF_AUDIENCE`, `AYUMI_PUSH_WIF_SERVICE_ACCOUNT`, `AYUMI_PUSH_AZURE_TOKEN_AUDIENCE`; `AYUMI_PUSH_CREDENTIALS` set by the module (`gcp` for `local`) | `push_fcm_project_id`, `push_wif_audience`, `push_wif_service_account`, `push_azure_token_audience` | `--push-fcm-project`, `--push-wif-audience`, `--push-wif-service-account`, `--push-azure-token-audience` |
| Push limits | `AYUMI_PUSH_MAX_DEVICES`, `AYUMI_PUSH_DAILY_LIMIT`, `AYUMI_PUSH_TICK_MINUTES`, `AYUMI_PUSH_CONCURRENCY` | `push_max_devices`, `push_daily_limit`, `push_tick_minutes`, `push_concurrency` | edit `ayumi.json` |
| Time zone | `AYUMI_TIMEZONE` | `timezone` | `--timezone` |
| Retention | `AYUMI_EVENT_RETENTION_DAYS`, `AYUMI_PROFILE_RETENTION_DAYS` | `event_retention_days`, `profile_retention_days` | edit `ayumi.json` |
| Content policy | `AYUMI_ASSET_ORIGINS`, `AYUMI_LINK_SCHEMES` | `asset_origins`, `link_schemes` | `--asset-origins`, `--link-schemes` |
| Uploaded images | `AYUMI_OBJECT_STORAGE` with the location variables of its driver, `AYUMI_IMAGE_TOTAL_MB` | (the module), `uploaded_image_total_mb` | `directory` for `local`; edit `ayumi.json` for the total |
| Privacy lists | `AYUMI_PII_KEYS`, `AYUMI_PII_PLAIN_KEYS`, `AYUMI_URL_QUERY_ALLOWLIST`, `AYUMI_URL_PATH_REDACT` | `pii_keys`, `pii_plain_keys`, `url_query_allowlist`, `url_path_redact` | edit `ayumi.json` |
| Counters, feed | `AYUMI_COUNTER_SHARDS`, `AYUMI_LIVE_FEED` | `counter_shards`, `live_feed` | edit `ayumi.json` |
| Export | `AYUMI_EXPORT`, `AYUMI_EXPORT_RETENTION_DAYS`; on the worker `AYUMI_EXPORT_READ_BYTES_PER_SECOND` and `AYUMI_EXPORT_STORAGE` with its location | `enable_export`, `export_retention_days`, `export_read_bytes_per_second` (GCP, Azure) | none: set the Terraform variables in a variable file of your own |
| Master, token secrets | `AYUMI_MASTER_SECRET`, `AYUMI_TOKEN_SECRET` | generated by the module | generated for `local` |

---

## 19. Infrastructure

### 19.1 Common contract

Each of `infra/aws`, `infra/gcp` and `infra/azure` is a self-contained Terraform root module with the same shape.

- **Isolation.** `project` matches `^[a-z][a-z0-9]{1,9}$` (default `ayumi`). Resource names are `${project}-${env}-<purpose>`. For resource types whose names are globally unique (object-storage bucket, key vault, database account, container registry, edge endpoint) the module appends a suffix: the first 8 hexadecimal characters of SHA-256(`<AWS account id | GCP project id | Azure subscription id>/<project>/<env>`). Where hyphens are not allowed they are removed, and where a name is limited to 24 characters it is the first 15 characters of `${project}${env}` followed by the suffix. Where a shorter limit applies to a name that is not globally unique (a GCP service account id has at most 30 characters), a name that does not fit is the first 17 characters of `${project}-${env}`, a hyphen, the first 4 characters of the suffix and `-<purpose>`. Any number of environments can live in one cloud account without sharing a resource.
- **State.** Modules declare `backend "local" {}`. Each environment has its own state file, `environments/<env>/terraform.tfstate`, and its own Terraform working directory (§19.6), both ignored by Git. The state holds the edge secret and is handled as a secret; an environment of kind `production` **SHOULD** keep it in an encrypted remote backend, as the README describes.
- **Common variables** — the file written by `ayumi-cx init` uses exactly these names and types:

  | Type | Variables |
  |---|---|
  | `string` | `env`, `env_kind`, `project`, `region`, `admin_email`, `recovery_owner_email`, `timezone`, `custom_domain`, `waf_policy_id` (default empty), `static_dir` (default `../../build/static`), and — holding exactly the value of their `AYUMI_*` variable — `mfa`, `publish_approval`, `identity_verification`, `live_feed`, `oidc_issuer`, `oidc_client_id` (both default empty), `password_sign_in` |
  | `list(string)`, passed comma-joined, an empty list as an empty value | `allowed_origins`, `admin_allowed_addresses`, `asset_origins`, `link_schemes`, `pii_keys`, `pii_plain_keys`, `url_query_allowlist`, `url_path_redact`, `oidc_allowed_domains` |
  | `number` | `event_retention_days`, `profile_retention_days`, `counter_shards`, `uploaded_image_total_mb` (default 100, 0 to 1000), `memory_mb` (default 1024, minimum 512), `max_instances`, `log_retention_days` (default 30), `waf_requests_per_minute` (default 240) |
  | `bool` | `deletion_protection` (default true), `enable_waf` (default unset: on for the kind `production` where the edge exists, otherwise off) |
  | `map(string)` | `client_keys` (keys `web`, `ios`, `android`), `labels` |
  | `map(number)` | `secret_versions` (keys `token`, `identity`, `edge`, `admin_password`, `recovery_password`, `oidc_client_secret`; default 1 each) |
  | `string`, ephemeral and sensitive | `admin_password_hash`, `recovery_password_hash`, `oidc_client_secret` |

  A variable that holds the value of an `AYUMI_*` variable defaults to that variable's default in §18.1. `recovery_owner_email` defaults to empty; the recovery values are written only when it is set, and a module refuses it without `recovery_password_hash`. In the same way `admin_email` and `admin_password_hash` may be left empty together on every cloud, and then no bootstrap values are written; a module refuses one without the other. `oidc_issuer`, `oidc_client_id` and `oidc_client_secret` are set together or not at all, the client secret is written to the secret store like the password hashes and is never part of a `.tfvars` file or the state, `oidc_allowed_domains` needs them, and a module refuses `password_sign_in = "off"` without them. A module adds no network resource for single sign-on: the API reaches the issuer through the platform's default outbound access.
- **Push notifications** (§7.12–§7.15). Variables: `push_fcm_project_id` (default empty), `push_wif_audience` and `push_wif_service_account` (AWS and Azure; default empty), `push_azure_token_audience` (Azure), `push_max_devices`, `push_daily_limit` and `push_concurrency` (defaults of §18.1), `push_tick_minutes` (1–15; default 1 on AWS and GCP, 5 on Azure, where every run of the job starts a container). With `push_fcm_project_id` empty no push resource exists. On AWS and Azure, `push_fcm_project_id` without `push_wif_audience` creates only the push worker's identity, sets no `AYUMI_PUSH_*` variable and says in `warnings` that push stays off until the audience is given; this lets the company configure the workload identity provider for that identity first (README). With everything set, the module creates the push worker, its identity, its schedule and the identity that starts it (`SEC-85`), sets the `AYUMI_PUSH_*` variables on the API and the worker, and a module refuses `push_wif_audience` without `push_fcm_project_id` and, on Azure, without `push_azure_token_audience`. On AWS and Azure, `push_wif_audience` without `push_wif_service_account` sets the variables but says in `warnings` that FCM refuses the federated token until a service account to impersonate is given (`SEC-83`). A module never creates a service-account key, never changes anything in the Firebase project and adds no network resource for push: the worker reaches Google through the platform's default outbound access. Outputs: `push_worker_identity` (AWS: the role ARN; GCP: the service account e-mail; Azure: the principal id and client id of the managed identity; empty without push) and `push_google_member` (the IAM member to grant on the Firebase project — on GCP the send role, on AWS and Azure `roles/iam.workloadIdentityUser` on the service account to impersonate — with `<project-number>` and `<pool>` left for the company to fill while no audience is set). Nothing of push is added to `always_billed`.

- **Common outputs:** `public_url`, `admin_url`, `snippet_url` and `snippet_integrity` (the current versioned client file, read from `ayumi-manifest.json` in `static_dir`), `client_keys`, `database_name`, `uploaded_image_store` (the name of the store that holds uploaded images), `identity_secret_ref` (where the application's backend reads the identity secret), `dns_records` (a list of `{ name, type, value }` to create when `custom_domain` is set), `always_billed` (the resources of this environment that are charged while idle) and `warnings`.
- **Routing:** `/v1/*` → API, never cached, all methods. `/admin/*` and the client files → static files, with long-lived caching for hashed and versioned files and none for `index.html`. `/images/*` → uploaded images (§8.8), `GET` and `HEAD` only, kept as the response's `Cache-Control` says. `/` and `/admin` redirect permanently (301 or 308) to `/admin/`, and `/admin/` serves `/admin/index.html`. The console keeps its routes in the URL fragment, so no other path needs a fallback to `index.html`.
- **Image store.** Every module creates one private object store for uploaded images, separate from the static files, and gives the API's runtime identity the access of `SEC-43` to it and nothing more. No always-running resource is added for images. The store follows `deletion_protection`. When it is true, `terraform destroy` fails instead of deleting stored images: on AWS and GCP while the store still holds an object, on Azure in every case, because the delete lock of the data resource group refuses the deletion of the storage account whether or not it is empty. When it is false, the store is deleted with its content. The store is named in `always_billed`, because stored images are charged for while the environment is idle. Its variable and its output say *uploaded image* (`uploaded_image_total_mb`, `uploaded_image_store`), because *image* alone already means the container image of the API in the GCP and Azure modules.
- **Export** (§11.7). Variables `enable_export` (bool, default false), `export_retention_days` (number, default 30, an integer of at least 1 and, while `enable_export` is true, at most `event_retention_days`), on AWS `export_reserved_concurrency` (number, default unset, an integer of at least 1) and on GCP and Azure `export_read_bytes_per_second` (number, default 409,600, an integer from 4,096 to 100,000,000, the range `AYUMI_EXPORT_READ_BYTES_PER_SECOND` accepts). With `enable_export` false no export resource exists and the API gets no `AYUMI_EXPORT*` variable. With it true, a module creates a private export store separate from the image store (AWS and GCP: a bucket; Azure: the container `export` in the storage account of uploaded images) as `SEC-87` requires, without versioning, with a lifecycle rule that deletes objects `export_retention_days` after they are written (on AWS those under `v1/`, the only prefix the worker can write; on GCP and Azure every object of the store); the export worker with its own identity, 300 seconds of run time and at most one run at a time (AWS: a Lambda function from `build/lambda-export` with reserved concurrency from `export_reserved_concurrency` and no retries — unset by default, because an account must keep a minimum of concurrency unreserved; the lease of §11.7 lets one start export at a time, and a start that finds it taken ends at once; GCP: a Cloud Run job with one task and no retries; Azure: a Container Apps job with parallelism 1 and no retries); a schedule at minute 15 of every hour in UTC with an identity that may only start the worker; and it sets `AYUMI_EXPORT=on` and `AYUMI_EXPORT_RETENTION_DAYS` on the API and the variables the worker reads (§18.1) on the worker, with `AYUMI_EXPORT_READ_BYTES_PER_SECOND` = ⌊`max_read_request_units` / 4⌋ × 4,096 on AWS and = `export_read_bytes_per_second` on GCP and Azure. Output `export_store` names the store (empty without export). The store is named in `always_billed` while it exists. On AWS and GCP the bucket is deleted with its files when `enable_export` is switched back to false, whatever `deletion_protection` says, because once its lifecycle rule is gone nothing else would delete them (`PRIV-07`).
- **Public URL.** Each module knows the public URL before the API exists and passes it to the API, so the first `apply` already produces a working environment: the custom domain when one is set; otherwise the edge's host name; otherwise, with the edge off, the service's default host — `https://<service>-<project number>.<region>.run.app` on GCP and `https://<app name>.<default domain of the Container Apps environment>` on Azure.
- **Edge switches.** Where the edge is optional (GCP, Azure), `custom_domain`, `enable_waf = true` and `waf_policy_id` require `enable_edge = true`; a module refuses any of them without it. An unset `enable_waf` without the edge means off.
- **Secrets** as in `SEC-44`. Raising a number in `secret_versions` writes that secret again and restarts the API instances, because the module also changes the plain environment variable `SECRETS_REVISION`, which records every number: the supplied hash for `admin_password` and `recovery_password`, the supplied client secret for `oidc_client_secret`, a newly generated value for the others. For `edge` the API receives `new,previous` and is updated before the edge, so traffic continues. Where the API cannot be updated before the edge (AWS, whose function needs the distribution's host name), the API's setting instead holds the secret the edge sends and the one it will send after the next raise; a raise switches the edge to the second, which the API already accepts, and only then replaces the first. On every cloud `edge` is raised by one per `apply`: a larger step gives up the no-gap guarantee. A leaked edge secret or state is retired by two raises. For `token` and `identity` the new value replaces the old one at once — outstanding decision tokens and identity proofs stop verifying, which is what an operator wants after a leak. Their planned rotation without a gap is an operator procedure with the cloud's own tooling, in three steps, each followed by the restart of the API instances that the README describes: store `old,new`, then `new,old`, then `new` (§16.7). The application's backend signs identity proofs with the first value it reads. `token` and `identity` are not raised in `secret_versions` during the procedure, because a raise writes a generated value. The master secret has no entry because it cannot be rotated.
- **Spend ceiling** (`SEC-37`): the maxima named for each cloud below.
- **Rate rule** (`SEC-49`): with `enable_waf`, the edge blocks a client address that sends more than `waf_requests_per_minute` requests per minute. On AWS, whose rate-based rule counts over five minutes, the module sets that rule to five times the value.
- **Admin addresses** (`SEC-26`): `admin_allowed_addresses` (default empty) takes the ranges of `AYUMI_ADMIN_ALLOWED_ADDRESSES` with the same rules, at most 50 of them. A module refuses an empty list for the kind `production`; for any other kind an empty list makes its `warnings` output say that the admin API accepts requests from every address.
- **Existing policy** (`SEC-49`): `waf_policy_id` names a policy the operator already has — on AWS the ARN of a web ACL of scope `CLOUDFRONT`, on GCP the ID of a Cloud Armor security policy, on Azure the resource ID of a Front Door firewall policy. The module attaches that policy instead of creating one, never changes it, ignores `waf_requests_per_minute`, and says in `warnings` that the limit per client depends on the rules of that policy. A module refuses `waf_policy_id` together with `enable_waf = false`. A module never looks for a policy by itself.
- Modules validate `env` and `project` with their patterns and MAY narrow any variable to what the provider accepts (for example no two consecutive hyphens in `env` on Azure, memory sizes, log retention periods); they refuse the mutable image tag `latest`. They need Terraform 1.11 or newer and pass `terraform validate` and `terraform fmt -check`.

### 19.2 AWS

The edge is always present.

Private S3 bucket (versioned, encrypted, public access blocked, TLS-only policy) holding the static files · CloudFront distribution with origin access control, a response-headers policy for `SEC-48`, an origin-request policy that forwards `CloudFront-Viewer-Address`, an origin custom header that carries the edge secret, a function for the redirects, TLS 1.2 minimum with a custom domain · API Gateway HTTP API with stage throttling → Lambda function (arm64, Node.js 24, the bundle from `build/lambda` with `handler = "index.handler"` and `AYUMI_WEB_MANIFEST=/var/task/ayumi-manifest.json`) · DynamoDB on-demand table with time-to-live, point-in-time recovery and maximum on-demand throughput · SSM Parameter Store `SecureString` parameters · IAM role per `SEC-43` · CloudWatch log group with retention · WAF web ACL with a rate-based rule, on by default for the kind `production`, or the operator's own web ACL (`SEC-49`), which is what limits a single client on AWS (`SEC-37`).

Uploaded images: a second private S3 bucket (not versioned, so that a deleted image is gone; encrypted, public access blocked, TLS-only policy, readable by the distribution alone) · a cache behavior for `/images/*` that reads the bucket through the origin access control, allows `GET` and `HEAD` only, uses the cache policy of the static files — no query string, header or cookie in the cache key or in the request to the bucket — without an origin request policy, and attaches a response-headers policy with the headers of §8.8 that are not stored with the object, each overriding what the origin sends · in the function's role, `s3:PutObject` and `s3:DeleteObject` on `images/*` of that bucket and nothing else. The function never reads or serves an image.

Specific variables: `lambda_package_dir` (default `../../build/lambda`), `api_rate_limit` and `api_burst_limit` (defaults 50 and 100 requests per second), `max_read_request_units` and `max_write_request_units` (defaults 400 and 400), `acm_certificate_arn` (a certificate in `us-east-1`; required together with `custom_domain`). `max_instances` has no default on AWS — an account has to keep 100 units of concurrency unreserved, so a default would fail in small accounts; when set, it becomes the function's reserved concurrency. The default host of the API Gateway stays reachable because the edge uses it as its origin: requests that did not pass the edge are refused under `SEC-40` but count against the stage throttle, which the `warnings` output says.
Push worker (§19.1): a second Lambda function (arm64, Node.js 24, the bundle from `build/lambda-push` with `handler = "index.handler"`, 512 MB, timeout 120 seconds, reserved concurrency from `push_reserved_concurrency` (unset by default, because an account must keep a minimum of concurrency unreserved; the worker lease of §7.14 lets one tick send at a time), asynchronous invocation with no retry and a maximum event age of 60 seconds) with its own role per `SEC-43` and its own log group · an EventBridge Scheduler schedule `rate(<push_tick_minutes> minutes)` without flexible window and without retry, whose own role may only invoke that function, with the fixed input `{"ayumi":"push-tick"}` · no API Gateway route and no function URL. Specific variable: `lambda_push_package_dir` (default `../../build/lambda-push`).

### 19.3 GCP

Cloud Run service (container from `packages/api`, which also serves the static files; scale to zero; `max_instances` default 10; at most 40 concurrent requests per instance) · Firestore named database in Native mode with a time-to-live policy, composite indexes, point-in-time recovery and delete protection · Secret Manager secrets · dedicated service account per `SEC-43` · Artifact Registry repository · a log bucket of the environment with `log_retention_days`, a sink that routes the service's logs to it except its request logs, and an exclusion that keeps the service's logs out of the project's default bucket, so request logs are kept nowhere.

With `enable_edge = true` (requires `custom_domain`): global external Application Load Balancer with a managed certificate, HTTP-to-HTTPS redirect, a TLS 1.2 policy, Cloud CDN honoring origin cache headers, a serverless network endpoint group, request headers for the edge secret and the client address, optional Cloud Armor policy; the service accepts traffic from the load balancer only. With `enable_edge = false` the service is public, `AYUMI_EDGE=none` and `AYUMI_TRUSTED_PROXY_HOPS=1`.

Uploaded images: a private Cloud Storage bucket in the region (uniform bucket-level access, public access prevention enforced, not versioned, no retention of deleted objects), with the predefined role `roles/storage.objectUser` granted to the service account on that bucket alone; besides creating, reading and deleting objects, that role also lists and overwrites the objects of the bucket (`SEC-43`). The service serves `/images/*` itself; with the edge, Cloud CDN keeps the responses as their headers say, with the query string outside the cache key, and no routing rule is added. Without the edge the `warnings` output says that every display of an uploaded image is a request to the service.

Specific variables: `gcp_project_id`, `max_request_concurrency` (the concurrent requests of one instance, `SEC-37`; default 40, at most 40), `api_image_tag` (the tag pushed in step 4 of §19.6), `api_image` (a complete image reference, needed instead when `create_registry` is false), `enable_edge` (default false), `create_registry` (default true). Specific output: `image_repository`. The `warnings` output names the missing database ceiling (`SEC-37`).
Push worker (§19.1): the Cloud Scheduler API enabled · a dedicated service account per `SEC-43` · a second Cloud Run service from the same image with the arguments `dist/push-worker/index.mjs --http`, ingress internal only, no public invoker, at most 1 instance, 1 concurrent request, 0.5 vCPU, 512 MiB, request timeout 120 seconds, scale to zero · a second service account that holds `roles/run.invoker` on that service alone · a Cloud Scheduler job `*/<push_tick_minutes> * * * *` (UTC) that sends `POST /tick` with an OIDC token of that account, without retry, with an attempt deadline of 150 seconds.

### 19.4 Azure

Resource group, and a second resource group `${project}-${env}-data-rg` that holds only the Cosmos DB account and the storage account of uploaded images and, with `deletion_protection`, carries a delete lock, so that neither `terraform destroy` nor a replacement deletes either account (`SEC-46`) · Container Apps environment and app (container from `packages/api`, which also serves the static files; scale to zero; `max_instances` default 10; an HTTP scale rule of `max_request_concurrency` concurrent requests per replica) · Cosmos DB account in serverless mode with strong consistency, one database and container, per-item time-to-live, continuous backup with a seven-day recovery window, local authentication disabled and a custom data-plane role, assigned to the app identity at the scope of the one container, with exactly the data actions `readMetadata`, `items/create`, `items/read`, `items/replace`, `items/upsert`, `items/delete`, `executeQuery` and `readChangeFeed` (no wildcard; the driver changes a document by reading it and replacing it with `If-Match`, never by a partial update) · Key Vault with role-based access, and purge protection when `deletion_protection` is true (purge protection cannot be switched off once on) · user-assigned managed identity per `SEC-43` · Log Analytics workspace · container registry.

With `enable_edge = true`: Front Door Standard profile with an endpoint, a route and a rule set that adds the edge secret, optional WAF policy; the client address comes from `X-Azure-ClientIP`. With `enable_edge = false` the app is public, `AYUMI_EDGE=none` and `AYUMI_TRUSTED_PROXY_HOPS=1`. The app reads its secrets as environment variables (`AYUMI_SECRETS_PROVIDER=env`) from Container Apps secrets that reference the Key Vault secrets without a version, so a value stored in Key Vault reaches the API when its replicas restart.

Uploaded images: a storage account (HTTPS only, TLS 1.2 minimum, no public access to blobs, shared-key authorization disabled) in the data resource group, declared so that it is destroyed before the delete lock of that group, with one private container `uploads`; a custom role with exactly the data actions `blobs/read`, `blobs/write` and `blobs/delete` — no listing and no operation on the container — assigned to the app identity at the scope of that container. The app serves `/images/*` itself; with the edge, Front Door keeps the responses through the existing route. The cache key of that route includes the query string, which is why the app answers an image request that carries one without reading the store (§8.8). Without the edge the `warnings` output says that every display of an uploaded image is a request to the app.

Specific variables: `subscription_id`; `api_image_tag`, `api_image`, `enable_edge` (default false) and `create_registry` (default true), with the same meaning as on GCP; `max_request_concurrency` (the concurrent requests per replica at which the scale rule starts another replica; default 40, at most 40). Specific output: `image_repository`. The `warnings` output names the missing database ceiling (`SEC-37`).
Push worker (§19.1): a user-assigned managed identity per `SEC-43` (created in the first phase), the custom Cosmos DB data role and Key Vault read on the environment's secrets assigned to it · a Container Apps job from the same image with the command `node dist/push-worker/index.mjs --once`, a schedule trigger `*/<push_tick_minutes> * * * *`, parallelism 1, no replica retry, replica timeout 300 seconds, 0.25 vCPU and 0.5 GiB, that identity and `AZURE_CLIENT_ID` of it; a job has no ingress. The Entra application whose ID URI is `push_azure_token_audience` is created by the company (README), not by the module.

### 19.5 Build artifacts

`pnpm build` produces everything a deployment needs:

| Path | Content |
|---|---|
| `build/static/` | `admin/` (the console), `ayumi-<version>.js` for every release, `ayumi.js`, `ayumi.debug.js`, `ayumi-manifest.json` |
| `build/lambda/` | `index.mjs`, which exports `handler`, and `ayumi-manifest.json` |
| `build/lambda-push/` | `index.mjs`, the push worker for Lambda, which exports `handler` and accepts only the scheduler's input |
| `build/lambda-export/` | `index.mjs`, the export worker for Lambda, which exports `handler` and accepts only the scheduler's input `{"ayumi":"export-tick"}` |
| `packages/api/dist/push-worker/` | `index.mjs`, the push worker for containers and local use: `--once` runs one tick and exits, `--http` serves only `POST /tick` on `PORT` |
| `packages/api/dist/export-worker/` | `index.mjs`, the export worker for containers and local use: `--once` runs once and exits |
| `packages/api/dist/server/` | `index.mjs`, the bundled Node.js server; with `AYUMI_STORAGE=firestore` or `AYUMI_OBJECT_STORAGE=gcs` it also needs the production dependencies of the API package installed beside it, because the Firestore client loads files from disk and the Cloud Storage driver loads the library that issues its access tokens at run time (the Dockerfile installs them) |
| `packages/api/Dockerfile` | builds the container image from the repository root, copies `build/static` to `/app/static`, sets `AYUMI_STATIC_DIR=/app/static` and listens on `PORT` |

### 19.6 Deployment procedure

1. `pnpm install --frozen-lockfile` and `pnpm build`.
2. `ayumi-cx init` for the environment (§20.1).
3. Load the environment file and initialize Terraform with this environment's own state and working directory:

   ```
   set -a; . environments/<env>/.env.<env>; set +a
   export TF_DATA_DIR="$PWD/environments/<env>/.terraform"
   terraform -chdir=infra/<cloud> init -backend-config="path=$PWD/environments/<env>/terraform.tfstate"
   ```
4. GCP and Azure: `terraform -chdir=infra/<cloud> apply -var-file="$PWD/environments/<env>/<cloud>.tfvars" -target=<the registry resource>`; then build `packages/api/Dockerfile` from the repository root for `linux/amd64`, tag it `<image_repository output>:<tag>` and push it.
5. `terraform -chdir=infra/<cloud> apply -var-file="$PWD/environments/<env>/<cloud>.tfvars"` (GCP and Azure: with `-var api_image_tag=<tag>`). With a custom domain, create the records of the `dns_records` output.
6. `ayumi-cx init --env <env> --public-url <the public_url output>` to write the final client snippets.
7. Sign in to the console and enroll the second factor.
8. Push notifications (optional): `init` with `--push-fcm-project` (and on AWS and Azure first without an audience), apply, let the company create the role and, on AWS and Azure, the workload identity provider for the `push_worker_identity` output and the keyless service account it impersonates (`SEC-83`) as the README describes, then `init` with the audience and the service account and apply again. The console's Settings screen shows a heartbeat within `push_tick_minutes` minutes.

`init` prints the exact commands for the chosen cloud. An upgrade repeats steps 1, 3, 4 and 5.

---

## 20. Command-line interface

The package `ayumi-cx` provides one executable with two commands. Both are fully interactive by default and fully scriptable with `--non-interactive`. Messages are available in English and Japanese (`--lang en|ja`, default from the system locale). The CLI makes no network requests (P1) and never prints pricing or commercial information.

Exit codes: `0` success, `1` unexpected failure, `2` invalid arguments or validation failure, `3` cancelled by the user. `--help` (`-h`) in a flag position prints the command's usage and exits with `0`, whatever the other arguments are; `--lang` may also precede the command.

Every path the CLI writes is resolved first and refused unless it stays inside the output directory (or, for `--apply`, inside the scanned root). Symbolic links are never followed. The file names fixed in §20.1 and §20.2 are used as given; every other generated file and directory name (for example a patch, named after its source path) is a slug matching `[a-z0-9-]{1,64}`, with a numeric suffix on collision.

### 20.1 `ayumi-cx init`

Collects the choices for one environment and writes its configuration.

| Prompt | Flag | Rules |
|---|---|---|
| Cloud | `--cloud aws\|gcp\|azure\|local` | — |
| Environment name | `--env <name>` | Free text matching the pattern of `AYUMI_ENV` (`dev`, `stg`, `qa`, `uat`, `prod`, …). |
| Environment kind | `--kind production\|staging\|test\|development` | Suggested from the name: `prod*` → production, `stg*` / `stag*` / `uat` → staging, `test*` / `qa` → test, anything else → development. |
| Project prefix | `--project <name>` | Default `ayumi`. |
| Region | `--region <id>` | Defaults: `ap-northeast-1` (AWS), `asia-northeast1` (GCP), `japaneast` (Azure). |
| Clients | `--clients web,ios,android,flutter` | At least one `Client` (§3.3). `flutter` uses the `ios` and `android` client keys (§14.7). |
| Allowed web origins | `--allowed-origins <list>` | Required when `web` is selected; `https:` origins (any origin for `local`). |
| Link schemes | `--link-schemes <list>` | Asked when an app platform is selected. |
| Image origins | `--asset-origins <list>` | Optional. |
| Reporting time zone | `--timezone <iana>` | Default: the system time zone. Cannot be changed later. |
| First administrator e-mail | `--admin-email <email>` | — |
| First administrator password | interactive prompt or `--admin-password-stdin` | Never a flag value or an environment variable. Validated per `SEC-01`. `--admin-password-stdin` requires `--non-interactive`; an interactive run without a terminal exits with code 2. In non-interactive mode without standard input a random password is generated and written to `initial-password.txt` (mode `0600`); only the path is printed. |
| Second factor, approval | `--mfa`, `--approval` | Defaults `required` / `required` (`optional` / `off` for `local`). |
| Identity verification | `--identity-verification required\|unverified` | Default `required`. |
| Admin addresses | `--admin-allowed-addresses <list>` | Address ranges in CIDR notation from which the console and the admin API may be used (`SEC-26`). Required when the kind is `production` (`0.0.0.0/0,::/0` allows every address); a non-interactive run without it, or with an empty list, exits with code 2. Optional, empty for none, for the other kinds. |
| Edge | `--edge on\|off` | GCP and Azure. Default `on` for the kind `production`, otherwise `off`; the prompt says that the edge has a fixed charge. |
| Existing edge policy | `--waf-policy-id <id>` | Optional, never asked; written to `waf_policy_id` (§19.2, `SEC-49`). On AWS the ARN of a web ACL of scope `CLOUDFRONT` (`arn:aws:wafv2:us-east-1:<account>:global/webacl/<name>/<id>`), on GCP `projects/<project>/global/securityPolicies/<name>`, on Azure the resource ID of a Front Door firewall policy. Refused with code 2 for `local`, on GCP and Azure without `--edge on`, and for a value of another form. An empty value removes a stored one. |
| Single sign-on | `--oidc-issuer <url>`, `--oidc-client-id <id>`, `--oidc-allowed-domains <list>` | Optional, never asked; the rules of §18.1 (`http:` only for `local` on a loopback host). The issuer and the client id are given together; an empty `--oidc-issuer` removes single sign-on with its client id, client secret and domains. When the issuer is set and no client secret is stored, the client secret is asked with hidden input, or read from standard input with `--oidc-client-secret-stdin`, which requires `--non-interactive` and cannot be combined with `--admin-password-stdin`; a non-interactive run without it exits with code 2. Giving `--oidc-client-secret-stdin` again replaces a stored client secret. A client secret with a quote (`'`) or a backslash cannot be written to `.env.<env>` and is refused with exit code 2. The client secret is never a flag value or an environment variable. |
| Password sign-in | `--password-sign-in on\|off` | Optional, never asked, default `on`; `off` needs single sign-on (`SEC-28`), otherwise exit code 2. |
| Push notifications | `--push-fcm-project <id>`, `--push-wif-audience <audience>`, `--push-wif-service-account <email>`, `--push-azure-token-audience <uri>` | Asked only when `ios`, `android` or `flutter` is selected: whether to send push notifications through Firebase Cloud Messaging (default no), then the project id and, on AWS and Azure, the audience (empty: only the worker's identity is created first, §19.1) and, on Azure, the token audience (default `api://<project>-<env>-push`). The rules of §18.1; a flag that does not apply to the chosen cloud (`--push-wif-*` on GCP, `--push-azure-token-audience` outside Azure) exits with code 2; an empty `--push-fcm-project` removes push with its other values. Nothing of push is a secret: the values go to `<cloud>.tfvars` or, for `local`, to `.env.<env>` with `AYUMI_PUSH_CREDENTIALS=gcp`. While no audience is set on AWS or Azure, the run prints the commands of the README for the company with every value it knows, including the keyless service account `ayumi-push-<env>@<project id>.iam.gserviceaccount.com` to impersonate and the `init` that sets it. When an audience is set on AWS or Azure but no service account, the run says that sending is refused until one is set and prints the `init` that sets that account. |
| Cloud specifics | `--gcp-project`, `--azure-subscription`, `--domain`, `--certificate-arn` | Asked only for the chosen cloud. A flag that does not apply to the chosen cloud (one of these, `--edge` outside GCP and Azure, `--region` or `--project` for `local`) exits with code 2. `--domain` is required on AWS when the kind is `production` and on GCP when the edge is on; on AWS it also requires `--certificate-arn` (an ACM certificate in `us-east-1`); on Azure it requires `--edge on` (§19.4). A non-interactive run without them exits with code 2. |
| Public URL | `--public-url <url>` | Optional; known after the first deployment. With `--domain` it is `https://<domain>`; any other value exits with code 2. `http://localhost:8787` for `local`. |

Other flags: `--out <dir>` (repository root, default the current directory), `--rotate-client-keys`, `--reset-admin` (existing environments only, otherwise exit code 2: takes the recovery owner's e-mail address from `--admin-email` or asks for it, takes a new password the way the first administrator's is taken, writes the recovery values of `SEC-08` and keeps the first administrator's answers), `--dry-run` (print what would be written), `--non-interactive`.

Output, under `environments/<env>/`:

| File | Content |
|---|---|
| `ayumi.json` | Every answer, without secrets, and the SHA-256 of every non-secret file `init` wrote, so that a file changed since then is announced before it is replaced. It is the source of defaults when `init` runs again and the place to edit the settings that have no flag (§18.3). |
| `.env.<env>` (mode `0600`) | For `local`: everything the API needs, including generated secrets (the identity secret also while verification is `unverified`), `PORT` from the public URL, and `AYUMI_STATIC_DIR=build/static`, `AYUMI_SQLITE_PATH=environments/<env>/ayumi.sqlite`, `AYUMI_OBJECT_STORAGE=directory` and `AYUMI_OBJECT_DIR=environments/<env>/objects`, relative to the repository root where the start command runs. For clouds: only `TF_VAR_admin_password_hash`, after `--reset-admin` `TF_VAR_recovery_password_hash`, and with single sign-on `TF_VAR_oidc_client_secret`. With single sign-on the local file also holds `AYUMI_OIDC_CLIENT_SECRET`. One `NAME='value'` per line, single-quoted, no interpolation; a value containing `'`, `\` or a control character cannot be written, so `init` refuses such values (exit code 2). |
| `<cloud>.tfvars` | Values for the variables of §19, never secrets. Not written for `local`. |
| `clients/web/snippet.html`, `ayumi.mjs`, `ayumi.d.mts` · `clients/ios/Ayumi.swift`, `AyumiSetup.swift` · `clients/android/Ayumi.kt`, `AyumiSetup.kt` · `clients/flutter/ayumi.dart`, `ayumi_setup.dart` | For each selected client, the single-file client and the result of `installationSnippet` (§14.9) with the endpoint and the client keys; the web snippet carries the versioned file name and its integrity value. The single-file clients are always written; the `installationSnippet` files only once the public URL is known (`--public-url`, `https://<domain>` from `--domain`, or the `local` default), and the run says so. The CLI package embeds the client files and the release manifest at build time; `init` never reads the repository or the network for them. |
| `initial-password.txt` (mode `0600`) | Only when a password was generated: one line `<e-mail> <password>` per generated password. |

Rules:

- Client keys are generated by `init` (`ck_<platform>_<32 hex>`), one for each platform a selected client runs on — `web`, `ios` and `android` for their own clients, `ios` and `android` for `flutter` — and passed to Terraform through `client_keys`. A key that an earlier `ayumi.json` holds for anything that is not a `Platform` (`flutter`) is read and dropped: the run writes no file with it.
- Running `init` again for an existing environment is an update: answers default to `ayumi.json`; client keys, local secrets and the password hash are kept unless `--rotate-client-keys` or `--reset-admin` is given, so installed snippets stay valid. In interactive mode the changes are listed and confirmed before anything is written.
- The cloud, project prefix, region, GCP project, Azure subscription and reporting time zone of an existing environment cannot be changed; a different value exits with code 2, because it would address other resources or data under the same state.
- The password is hashed locally with the format of `SEC-01`; apart from a generated initial password its clear text is never written.
- On a cloud, `ayumi.json` keeps `secretVersions` and `init` writes them to `<cloud>.tfvars` as `secret_versions` (§19.1), never lower than the numbers already there; it raises `admin_password` when the first administrator's hash changes, `recovery_password` on every `--reset-admin` and `oidc_client_secret` when the client secret changes, so that the new value reaches the secret store.
- `ayumi.json` and `.tfvars` contain no secret and may be committed; everything else under `environments/` is ignored by Git.
- The command ends by printing the exact next commands of §19.6 or, for `local`, the command that starts the server from the repository root: `node --env-file=environments/<env>/.env.<env> packages/api/dist/server/index.mjs`.

### 20.2 `ayumi-cx migrate`

Reads existing instrumentation and produces everything needed to move it to Ayumi, without touching the source tree unless explicitly told to.

**Input:** `--source <path>` (file or directory, repeatable) and / or `--stdin` with `--input-type js|ts|html|swift|kotlin|java|dart|json|css`.

**Supported sources:** JavaScript and TypeScript including JSX (`.js .jsx .mjs .cjs .ts .tsx`), HTML with inline scripts, Swift, Kotlin, Java, Dart, CSS and JSON. Directories named `node_modules`, `.git`, `dist`, `build`, `Pods`, `.gradle`, `.dart_tool`, `vendor` and `DerivedData` are skipped; files larger than 1 MiB are reported and skipped. The output directory is never scanned, and a `--source` or `--definitions` path inside it exits with code 2.

**Candidates and selection.** Detection is static: JavaScript, TypeScript and HTML are parsed into syntax trees; Swift, Kotlin, Java and Dart are scanned with a tokenizer that understands strings, comments and balanced brackets. Detection only produces **candidates**, grouped by receiver expression (calls), by script host (tags) or by file (templates and definitions). A group is converted only when it is selected — interactively, or with `--receiver <name>`, `--call <receiver.method>`, `--tag-origin <host>`, `--definitions <path>` or `--all`. A non-interactive run without a selector converts nothing and reports the candidates. A file that parses only with recovered syntax errors gets no patch, and a file that cannot be parsed is skipped; both are reported.

| Kind | Recognized shape | Becomes |
|---|---|---|
| Legacy tag | An external `<script src>` from another origin, or an inline loader that injects one (its host is the value given to the created script element's `src`; an inline script that also does other work is reported and left for a person) | A patch that removes it and inserts the Ayumi snippet. Needs `--env <name>` (reads `environments/<name>/`) or `--endpoint` and `--client-key`; without them tag patches are not generated and the report says so. |
| Event call | `receiver.method("name", { … })` with a method from `track, trackEvent, logEvent, sendEvent, event, send, record, capture, emit` or a `--call` shape; `fn("event" \| "track" \| "send", "name", { … })`; `receiver.push({ event: "name", … })` | An entry in the event catalogue and a patch to a typed logger call. |
| Identity call | `identify`, `setUserId`, `setUser`, `login` | `setUser`. The report explains that an identity proof is needed unless verification is `unverified`. |
| Profile call | `setUserProperties`, `setUserProperty`, `setTraits`, `setAttributes`, `setProfile` | `setProfile`. |
| View call | `page`, `pageview`, `trackPageView`, `screen`, `trackScreen`, `setScreen` | On the web, a view call used as a statement is removed (automatic page views, `autoPageView`) and one whose value is used becomes `page()`; a web view call whose arguments run code (anything beyond literals, identifiers, member reads, and templates, operators, arrays and objects of those) is not converted. In apps, a call with a screen name becomes `screen(name)` and one without arguments used as a statement is removed. |
| Message template | HTML / CSS files or JSON string fields holding overlay markup (given by `--source`, or found by file names containing `popup`, `modal`, `overlay`, `banner`, `campaign`) | Sanitized variant content: each HTML template becomes a draft `web` campaign with one variant, trigger `immediate`, all pages, audience `all` and a centered layout with a backdrop; a CSS file is used only with the HTML file of the same base name and is otherwise reported. Placeholders `{{x}}`, `${x}`, `#{x}`, `%x%` in text become `{{ profile.x }}`; placeholders anywhere else are reported as unsupported and left for a person. |
| Delivery definition | A JSON object with at least one content key (also inside the items of `variants`, `patterns` or `abtest`) and one condition key of the table below, or any object under `--definitions` | A draft `web` campaign, mapped as below. |

Delivery definition mapping (keys are matched ASCII case-insensitively, ignoring `_` and `-`):

| Legacy key pattern | Ayumi field |
|---|---|
| `url`, `urls`, `path`, `paths`, `pageurl`, `urlpattern` (string or list; `*` wildcards) | `targeting.pages.include` (`glob`, or `equals` / `contains` when there is no wildcard) |
| `excludeurl`, `excludepaths` | `targeting.pages.exclude` |
| `delay`, `delayseconds`, `timeonpage`, `dwell`, `staytime` (seconds; milliseconds when the key ends with `ms`) | `trigger: dwell` |
| `scroll`, `scrolldepth`, `scrollpercent` | `trigger: scroll` |
| `event`, `eventname`, `triggerevent` | `trigger: event` |
| `frequency`, `maxdisplays`, `maximpressions`, `cap` | `frequency.maxImpressionsTotal` |
| `oncepersession` | `frequency.maxImpressionsPerSession = 1` |
| `startdate`, `startat`, `enddate`, `endat` | `schedule` |
| `loggedin`, `memberonly`, `audience` | `targeting.audience` |
| `device`, `devices` | `targeting.deviceTypes` |
| `variants`, `patterns`, `abtest` with `ratio` / `weight` / `rate` | `variants[].allocation` (normalized to basis points, rounded down; a variant named `control`, `holdout` or `original`, or one without content, is not created and its share stays unallocated, which makes it the holdout) |
| `html`, `template`, `css`, `style` | `variants[].content` |
| `position`, `overlay`, `backdrop` | `variants[].content.layout` (no position: centered; no overlay or backdrop key: a backdrop only when centered) |
| anything else, and a value that does not fit its field (an unknown audience word, a malformed date, a second trigger key, a frequency outside 1–1000) | Listed under "Unmapped" in the report; never silently dropped. |

Other flags: `--out <dir>` (default `./ayumi-migration`), `--platforms <list>` (logger targets, each a `Client`; default: the clients detected in the input), `--dry-run` (report only), `--yes` (write the output without asking), `--apply` (also apply source patches), `--force`, `--agent-plan` (emit `migration-plan.md`), `--format text|json` (report on standard output), `--non-interactive`.

**Output** in `--out`:

| Path | Content |
|---|---|
| `import.json` | An `ImportBundle` (§12.4) with draft campaigns and segments. |
| `content/<campaign>/<variant>.html`, `.css` | Sanitized content, for review. |
| `events.json` | Event catalogue: name, properties with inferred types and optionality, every occurrence with file and line. |
| `loggers/web/ayumi-events.ts`, `loggers/ios/AyumiEvents.swift`, `loggers/android/AyumiEvents.kt`, `loggers/flutter/ayumi_events.dart` | A type-safe logger for each target platform, one typed function per event, built on `CL-06`. |
| `patches/*.patch` | Unified diffs against the scanned sources (replace calls, replace tags), applicable and reversible with standard patch tools. |
| `report.md`, `report.json` | The migration report: counts, every candidate with its conversion or the reason it was not converted, sanitizer removals, unmapped keys, dynamic (non-literal) event names, external image origins that need `AYUMI_ASSET_ORIGINS` or re-hosting, and next steps. |
| `migration-plan.md` (`--agent-plan`) | Structured context for an AI coding agent: inventory, open decisions, ordered tasks with file and line references, acceptance checks and guardrails. |

The report files are written in English; `--lang` applies to terminal messages. Patched web modules and Dart files import the logger from `--out` by a relative path, and the report's next steps say where to place the logger and the client file.

**Safety flow (P7):**

1. Analysis runs first and prints the report preview. Nothing has been written.
2. The user confirms (or `--yes`) before the output directory is written. `--dry-run` stops after step 1.
3. Sources are modified only with `--apply`, after a second confirmation that lists every file. Unless `--force` is given, `--apply` refuses to touch a file in a Git work tree whose content differs from its index entry or `HEAD`, or that is untracked, ignored, staged or conflicted, and refuses every file when Git cannot be run. Each file is checked against its own repository, including submodules, and no program configured by the scanned repository (such as a content filter) is run.
4. Property types are inferred from literals: string, number, boolean; anything else is typed as the union of the three and flagged in the report. Nested values are flagged because Ayumi properties are flat (§3.2).

### 20.3 Guided setup with a coding agent

The repository carries one instruction file that lets an AI coding agent run the setup of §20.1 and §19.6 as a conversation: `.agents/skills/ayumi-setup/SKILL.md`, started as the skill `ayumi-setup`. `.claude/skills/ayumi-setup/SKILL.md` carries the same name and description and only refers to that file, so both locations start the same instructions: Codex reads the first location (`$ayumi-setup`) and Claude Code the second (`/ayumi-setup`). `AGENTS.md` points to it for agents that read neither location.

The instructions add no behaviour of their own. Every file under `environments/` is still written by `ayumi-cx init`, called with `--non-interactive`. The agent contributes the conversation: it reads the application's source tree to propose the platforms, origins and link schemes, explains each choice, shows a `--dry-run` before the real run, and embeds the generated client files in the application. The instructions bind the agent to these rules:

- **Secrets stay out of the conversation.** The agent never reads or prints `.env.*`, `initial-password.txt`, Terraform state or the local database, never asks for a password, a secret or a cloud credential, and never passes one on a command line. The first administrator's password is generated by `init` (§20.1) or typed by the person into their own terminal.
- **A person approves every change outside `environments/`.** A change to the application's source tree is shown before it is made. `terraform apply`, an image push, `migrate --apply` and every other command that creates or changes a cloud resource runs only after the person has approved that command.
- **Secure defaults stay.** The second factor, the approval and identity verification keep their defaults unless the person asks for another value after being told what it weakens.
- **No amounts.** For cost the agent refers to the README files and names what is charged while idle; it states no figure of its own.

A second skill in the same two locations, `ayumi-migrate` (`$ayumi-migrate`, `/ayumi-migrate`), runs the migration of §20.2 as a conversation under the same rules and likewise adds no behaviour: every file of the output directory is written by `ayumi-cx migrate`. In addition, the agent shows the analysis of a `--dry-run` before it writes the output directory, and changes the application, by hand or with `--apply`, only after the person has approved that change. The import of `import.json` (§12.4) is left to the person, who reads its `dryRun=true` result before anything is created. Imported campaigns stay drafts: the agent publishes, approves and schedules nothing and imports nothing itself. Removing the other tool's code is proposed only after the person has seen the events arrive in Ayumi.

At the end of either skill, after the final report, the agent asks once whether the person would like to star the Ayumi repository on GitHub. It stars the repository only after a yes, through the person's own signed-in GitHub CLI; otherwise it gives the address of the repository. It does not ask again in the same conversation, and a no or no answer ends the conversation without comment.

What the person types, and what the agent reads of the repository and of the application, is processed by the provider of that agent. Visitor and operator data is not involved: the setup runs before any exists, and the first rule keeps the generated secrets out of it. The CLI itself still makes no network request.

---

## 21. Repository and quality gates

### 21.1 Layout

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

Dependency direction: `core` ← `api`, `admin`, `cli`. Clients depend on nothing. `core` has no knowledge of HTTP, storage or any cloud, and uses only Web Crypto; its one Node.js-specific part — password hashing — is the separate entry point `@ayumi-cx/core/node`.

### 21.2 Automated checks

| Check | Scope |
|---|---|
| Unit tests (Vitest) | `core`: rule evaluation, schedule, frequency, allocation and stickiness, reducers and merge, decision, sanitizer (including an attack corpus and idempotence), templates, surface rendering, pseudonymization, tokens and proofs, statistics, access-control tables. `api`: every endpoint, every authentication and authorization path, the ingestion and merge sequences under injected failures, every storage driver against the shared contract suite. `cli`: `init` validation and generated files, `migrate` parsing, selection, conversion, dry run and outputs, and that the two files of the guided setup (§20.3) agree and name only flags that exist. `clients/web`: queue, state machine, storage, pages, triggers, gate, rendering in two shadow roots, second filter, conformance vectors, size budget, release manifest. `admin`: API client, builders and key screens. |
| Native unit tests | `ios` (XCTest), `android` (JUnit), `flutter` (`flutter_test`), each including the conformance vectors. |
| End-to-end (Playwright) | The scenarios below. |
| Static checks | ESLint, TypeScript strict type check, Prettier, `terraform fmt -check`, `terraform validate`, the source-rule check of §21.3, regeneration and comparison of the conformance vectors. |

**Native harness.** iOS: `packages/clients/ios/Package.swift` (package and target `Ayumi`, iOS 15, the single source `Ayumi.swift`, tests in `Tests/AyumiTests/`), run with `xcodebuild test -scheme Ayumi -destination 'platform=iOS Simulator,name=<an installed iPhone simulator>'`. Android: `packages/clients/android/settings.gradle.kts` and `build.gradle.kts` (one library module whose only main source is `Ayumi.kt`, tests in `src/test/`), run with `gradle testDebugUnitTest`; the permitted test-only dependencies are JUnit 4, Robolectric and `org.json`. Flutter: `packages/clients/flutter/pubspec.yaml` (package `ayumi`), run with `flutter test`.

`pnpm test` runs the TypeScript suites. `pnpm test:native` runs the three native suites and compiles the output of `installationSnippet` and the loggers generated from the `migrate` fixtures against the client files; a platform whose toolchain is not installed is skipped with a printed notice. CI runs both with every toolchain.

**End-to-end profile.** The local topology: an API process with memory storage that also serves `build/static`; a bootstrap owner from environment variables; a test page on a second loopback origin that is listed in the allowed origins and loads the served, versioned client file with its real integrity value. The test page enforces a strict Content-Security-Policy: `default-src 'none'`, the entries of §14.3, `require-trusted-types-for 'script'` and `trusted-types ayumi`. Each scenario starts its own API process, on its own port and with its own memory store, configured with the settings the scenario names.

1. **Core path** (second factor `optional`, approval `off`): sign in to the console → create a pop-up campaign and publish it → open the test page and satisfy the conditions → the pop-up appears inside the shadow root → click it → the click is stored by the API and shown in the console's campaign report and in the visitor's history.
2. **Secure defaults** (second factor `required`, approval `required`): forced enrollment with codes computed from the shown secret → the owner invites a second operator with the role `publisher`, who redeems the link and enrolls → the second operator creates and submits a campaign and cannot approve it (`409 self_approval`) → the owner approves → the campaign is delivered.
3. **Hostile content:** a campaign whose content contains script, event-handler attributes, `javascript:` links and a stylesheet that tries to cover the page is saved → the console lists what was removed → on the test page nothing executes, the message stays inside its box, the page's own styles are untouched and no policy violation is reported, on the test page or in the console.

A change is complete only when build, lint, type check, unit tests and end-to-end tests all pass locally with no errors — together with `pnpm test:native` when the change touches a native client or the CLI's generators.

### 21.3 Source rules

- No names of, or comparisons with, existing commercial products anywhere in the repository. The one exception is the two coding agents Claude Code and Codex, which may be named where the guided setup of §20.3 is described. The recognizers of `ayumi-cx migrate` describe call shapes only and contain no vendor identifiers or host names; fixtures, tests and examples use invented names and `example.*` hosts.
- No placeholders, stubs or unfinished markers in source code; comments only where a non-obvious invariant needs a line of explanation.
- Money amounts, price plans and commercial-support information appear only in `README.md` and `README.ja.md`.
- A script checks these rules over the tracked files and runs in CI.

### 21.4 Documentation

| File | Content |
|---|---|
| `README.md` (primary), `README.ja.md` | Why Ayumi, with the origin of the name in the English file; what it offers; local quick start and the guided setup of §20.3, including what reaches the agent's provider; deployment and upgrade per cloud, including remote state; client installation and the identity proof with its test vector; rotation and recovery procedures; the recovery window of each database (§12.4). **Estimated infrastructure cost:** per cloud, a table for stated traffic assumptions computed from the provider's public unit prices, with the date the prices were read and links to the price pages, the resources that are charged while idle (`always_billed`) and what the spend maxima of `SEC-37` amount to. **Reporting a security issue:** through the private vulnerability reporting of the repository host, never in a public issue. Implementers **MUST NOT** invent amounts, service levels, company names or contact addresses. |
| `SPEC.md`, `SPEC.ja.md` | This document and its Japanese translation. |
| `AGENTS.md` | For AI coding agents: repository map, build and test commands, the dependency rule, the source rules, how to embed each client, how to run `migrate` and carry out a `migration-plan.md`, where the guided setup of §20.3 is, and guardrails — never publish a campaign, apply patches or deploy without a person's approval. |
| `CLAUDE.md` | Imports `AGENTS.md`. |
| `.agents/skills/ayumi-setup/SKILL.md`, `.claude/skills/ayumi-setup/SKILL.md` | The guided setup of §20.3 and the file that refers to it. |
| `LICENSE` | MIT License. |
| `site/` | The explanatory site: `index.html` (English), `ja/index.html` (Japanese) and one stylesheet; no script, no build step and nothing loaded from another origin (no fonts, images, scripts or measurement). It states only what `README.md`, `README.ja.md`, `docs/operations-manual.ja.md` and this document state, including the status line that the project has not yet run in production. The status line names the current version: a release changes it together with the other version numbers, and the workflow below is run again after the release so that the published site follows. It carries no amounts or price plans and refers to the README for cost. The screen images are those of `docs/images/manual/`, copied into `images/` by `.github/workflows/pages.yml`, which fails before publishing when an image the pages refer to is missing, and publishes the site to GitHub Pages only when started by hand. |

---

## 22. Versioning

- This specification, the HTTP API (`/v1`), the import bundle (`version: 1`) and the bridge protocol are versioned together as Ayumi 1.x. Within 1.x changes are additive and the clients of §14 ignore fields they do not know. The admin console is built and deployed together with the API of the same version and rejects responses that do not match that version's schemas.
- Client files carry a semantic version in `clientVersion`; the API accepts every 1.x client. Released web client files stay available under their versioned names.
- The sanitizer policy has its own integer version (`SEC-16`).

---

## Appendix A. Core's public surface

Everything below is exported from `@ayumi-cx/core` and is pure: time, randomness and key material are arguments, except that `sealHandle` draws its nonce when none is passed and `hashPassword` draws its salt. Functions that hash or sign are asynchronous over Web Crypto.

| Area | Exports |
|---|---|
| **Schemas and types** | One zod schema per type of this document, named `<type>Schema` in camel case with the inferred type exported under the type's name: the wire types of §4, §9.1 and §12, and the domain types of §5–§8, §10 and §16.10. `PreparedEvent` and `CounterDelta` have no schema because only Core produces them; `DocumentStore`, `StoredDocument`, `ObjectStore`, `ObjectMetadata` and `GateStep` belong to the storage drivers and the clients. |
| **Conventions** | `canonicalJson(value)`, `fnv1a32(text)`, `formatTimestamp(epochMs)`, `parseTimestamp(text)`, `dayKey(epochMs, timezone)`, `ulid(nowMs, randomBytes)`, `truncateUnits(text, max)`, `constantTimeEqual(a, b)` |
| **Validation** | `validateEventName(name)`, `validateProperties(input, kind)`, `validateUserId(userId)`, `validateScreenName(name)`, `truncateTitle(title)` — tested against the conformance vectors |
| **Privacy** | `cleanUrl(input, { queryAllowlist })`, `cleanReferrer(input)`, `redactPath(path, patterns)`, `redactText(text)`, `isPiiKey(key, config)`, `userKey(keys, userId)`, `hashedValue(keys, key, value)` |
| **Keys, tokens, proofs** | `deriveKeys(masterSecret, environment)` (one key per master-secret row of §16.7, in the fields `user`, `property`, `assign`, `field`, `csrf`, `throttle`, `audit`, `auditTarget`, `handle`, `meta`, `sso`, `pushField`, `pushIndex`, `pushReceipt` and `export`), `deriveTokenKey(tokenSecret, environment)`, `signDecisionToken(key, payload)`, `verifyDecisionToken(keys, token, { visitorId, now })`, `signPushOpenToken(key, payload)`, `verifyPushOpenToken(keys, token, { visitorId, now })`, `sealPushToken(key, token, visitorId)`, `openPushToken(key, sealed, visitorId)`, `pushReceiptHash(key, visitorId)`, `createIdentityProof(secret, input)`, `verifyIdentityProof(secrets, proof, input)`, `sealHandle(key, profileId, now, nonce?)`, `openHandle(key, handle, now)`, `auditHash(key, prevHash, entry)` |
| **Rules** | `evaluateRule(rule, profile, ctx)`, `globMatch(pattern, input)`, `matchTargeting(targeting, segmentRules, profile, request, ctx)`, `inSchedule(schedule, now)`, `evaluateTriggerConditions(conditions, properties)`, `referencedEventKeys(definition, segmentRules)` |
| **Campaigns** | `assignArm(key, campaignId, revision, profileId, variants)`, `checkFrequency(frequency, state, ctx)`, `experimentSignature(definition)`, `definitionHash(definition, segmentRules)`, `validateDefinition(definition, policy)`, `campaignTransition(campaign, action, ctx)` — the table and the rules of §7.9 as one pure function |
| **Push** | `pushContentProblems(content, policy)`, `pushDefinitionHash(definition, segmentRules)`, `pushTransition(pushCampaign, action, ctx)` — the table and the rules of §7.13 as one pure function, `pushAudienceMatches(definition, segmentRules, profile, platform, ctx)`, `frequencyCapped(counts, frequency)`, `pushTokenValid(token)`, `pushOpenData(data, linkPolicy)` and `pushRefreshDue(stored, digest, visitorId, nowMs)` — tested against `push.json`, `localTimeToInstant(date, time, timezone)`, `pushSnippet(client)` |
| **Profiles** | `prepareEvents(input)`, `applyEvents(profile, events, ctx)` and `mergeProfiles(identified, anonymous, ctx)` — §4.4, §5.3 and §7.11, with the shapes below; `ringKey(eventId)` — §5.1 |
| **Export** | `exportRows(key, partition, events)` — the rows of §11.7 for stored events of one partition, preview events left out; `splitExportRows(rows)` — the rows of the buffer documents, each document within 300,000 bytes; `exportFileLine(row)` — one line of an export file; `exportSubjectKey(key, profileId)` — the subject key of a profile |
| **Decision** | `decide(input)` — steps 4.1–4.5 of §9.2 for one profile and the live set. It returns, in priority order, the arm selected for every eligible campaign and, for every other campaign, the reason it was skipped. The API signs the tokens, renders the content and applies the response budget |
| **Content** | `sanitizeContent(content, policy)`, `findTemplateProblems(content)`, `requiredVariables(html)`, `hasRelativeLinks(html)`, `compileContent(content, policy)`, `renderWebContent(compiled, profile)`, `renderAppContent(compiled, profile)`, `renderPreviewDocument(content, sampleProfile, policy)`, `renderSystemMessage(kind, code, platform)`, `validateBridgeMessage(json, linkCount)`, `BRIDGE_SCRIPT`, `BRIDGE_SCRIPT_HASH`, `SANITIZER_POLICY_VERSION`, `contentPolicyHash(policy)`. `compileContent` does everything that does not depend on a profile once, so that the API can keep the result with the live set and render each decision cheaply |
| **Images** | `inspectImage(bytes)` — §8.8: the type, width and height of an accepted image, or the one problem that refuses it (`too_large`, `unsupported_type`, `malformed`, `dimensions`, `location`); `imageFileName(id, type)`, `imagePath(id, type)`, `imageIdsIn(html, css)` |
| **Installation** | `installationSnippet(client, options)` — §14.9 |
| **Statistics** | `wilsonInterval(successes, trials)`, `twoProportionTest(a, b)`, `buildCampaignReport(input)`, `csvCell(value)`, `toCsv(rows)` |
| **Access control** | `ROLES`, `PERMISSIONS`, `permissionsOf(role)`, `canManageOperator(actor, target, change)`, `validatePassword(password, email)`, `generateTotpSecret(randomBytes)`, `totpCode(secret, step)`, `verifyTotp(secret, code, now, lastStep)` |

`@ayumi-cx/core/node` exports `hashPassword(password)` and `verifyPassword(password, hash)` (`SEC-01`).

The shapes at the seam between Core and the API:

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
  pushOpen?: { campaignId: string }                 // the verified token of a push_open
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

Besides the table, Core exports supporting names that the API, the console and the CLI use. They follow the same rules (pure, asynchronous where they hash or sign, no Node.js in the root entry):

- **Constants** for the limits, patterns, enumerations and fixed values of this document, in upper case (for example `MAX_PUBLIC_EVENTS`, `PROPERTY_KEY_PATTERN`, `ERROR_CODES`, `EVENT_REJECTION_REASONS`, `MAX_RULE_GROUPS`).
- **Schemas** for identifiers, scalar values, stored forms and every request, response, query and page shape of §12, named `<name>Schema` with the inferred type (for example `campaignIdSchema`, `hashedValueSchema`, `loginRequestSchema`, `campaignListQuerySchema`), and `liveCampaignSchema` and `bridgeMessageSchema` for `LiveCampaign` and `BridgeMessage`.
- **Types** of the inputs and results of the functions in the table (for example `DecideInput`, `TransitionContext`, `TargetingResult`).
- **Error classes** `ConventionError`, `CredentialError`, `CryptoInputError`, `PrivacyError` and `SnippetError`, each with a machine-readable `code`, and `SecretFormatError`.
- **Helpers** of the areas above: byte encodings (base32, base64, base64url, hex, UTF-8), Web Crypto primitives (HKDF, HMAC, SHA-256, AES-GCM), recovery codes, credential tokens, sealing of second-factor secrets and `otpauth` URIs, audit-chain verification, URL and path hygiene, personal-data detection, rule counting, campaign transition and validation helpers, report CSV rows, HTTP error status and query helpers, address ranges in CIDR notation (`SEC-26`), and prototype-free maps.

`@ayumi-cx/core/node` also exports `verifyDummyPassword`, `isPasswordHash`, `PasswordHashError` and the scrypt parameters (`SCRYPT_LOG2_N`, `SCRYPT_R`, `SCRYPT_P`, `SCRYPT_SALT_BYTES`, `SCRYPT_HASH_BYTES`, `SCRYPT_MAX_MEMORY_BYTES`).
