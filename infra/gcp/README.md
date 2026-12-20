# Ayumi on Google Cloud

One self-contained Terraform root module that creates one Ayumi environment in one Google Cloud project. It shares no module with the AWS and Azure stacks and uses no module from a registry, no `null_resource`, no `local-exec` and no external data source.

## What it creates

| Concern | Resources |
|---|---|
| API | Cloud Run service `<project>-<env>-api` (scale to zero, one vCPU, request-based billing, at most 40 concurrent requests per instance, request timeout of 60 seconds). The container is built from `packages/api/Dockerfile`; the API process also serves the console and the client files from `AYUMI_STATIC_DIR=/app/static`, and the uploaded images from their bucket (see "Uploaded images"). |
| Database | Firestore database `<project>-<env>-db` in Native mode, collection `ayumi`, time-to-live policy on `expiresAt`, no indexing of `data` and of the write token `w`, composite indexes on `(pk, sk)` ascending and descending, point-in-time recovery, delete protection, encryption at rest with Google-managed keys. |
| Secrets | Secret Manager secrets for the master, token, identity and (with an edge) edge secrets and for the password hashes, replicated only to the chosen region. |
| Identity | One service account for the API with read and write on the one database (an IAM condition on the database name), `secretmanager.secretAccessor` on each of its own secrets, `storage.objectUser` on the image bucket, and nothing else. |
| Uploaded images | Cloud Storage bucket `<project>-<env>-uploads-<suffix>` (private, not versioned), the API's object role on it, and the `storage.googleapis.com` service. |
| Optional, `enable_export` | Export bucket, export job, its service account and schedule (see "Export to your own analytics store") |
| Images | Artifact Registry repository `<project>-<env>-images-<suffix>` (immutable tags, old images expire) when `create_registry` is true. |
| Logs | A log bucket with `log_retention_days` retention that receives the application logs of the service; an exclusion that keeps the service's request logs, which record client addresses, and its duplicate application logs out of the project's default bucket. |
| Edge (`enable_edge = true`) | Global external Application Load Balancer with a Google-managed certificate for `custom_domain`, a TLS policy with TLS 1.2 as the minimum and the restricted cipher profile, an HTTP listener that only redirects to HTTPS, a serverless endpoint group, two backend services (`/v1/*` without cache, everything else with Cloud CDN honoring the origin's cache headers), redirects of `/` and `/admin` to `/admin/`, request headers carrying the edge secret and the client address, load balancer request logs switched off, and an optional Cloud Armor rate-limit policy (`enable_waf`). The Cloud Run service then accepts traffic from the load balancer only and has no default address. |
| Project services | `google_project_service` for the APIs the stack needs. They are never disabled again by `destroy`. |

Resources that support labels carry `application`, `project`, `env`, `env-kind` and `managed-by` plus the `labels` variable; the stack's own labels win over an operator label of the same name. Firestore databases, service accounts, load balancer parts and the log bucket have no labels.

Names are `${project}-${env}-<purpose>`. The Artifact Registry repository and the image bucket are the names that get the hashed suffix of the specification: the first 8 hexadecimal characters of SHA-256(`<gcp_project_id>/<project>/<env>`). A service account id is limited to 30 characters; when `${project}-${env}-api` is longer, it becomes the first 17 characters of `${project}-${env}`, `-`, 4 characters of the hash and `-api`.

## Before the first apply

1. A Google Cloud project with billing enabled, and credentials of the person or automation that runs Terraform (for example `gcloud auth application-default login`). This stack never logs in and never reads credentials itself.
2. Enable the two services that Terraform needs before it can read the project: `gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com --project <gcp_project_id>`. The stack enables the others (`run`, `firestore`, `secretmanager`, `artifactregistry`, `iam`, `logging`, and `compute` with an edge).
3. The deploying identity needs permission to create everything above, to grant roles on the project and to act as the service account (`roles/iam.serviceAccountUser`). If an organization policy forbids `allUsers` on Cloud Run, the service cannot be reached by visitors; the policy has to allow this one grant (`roles/run.invoker`). It is the only public grant, with or without an edge.
4. `pnpm build`, so that `build/static/ayumi-manifest.json` exists.

## Deployment (specification 19.6)

```
set -a; . environments/<env>/.env.<env>; set +a
export TF_DATA_DIR="$PWD/environments/<env>/.terraform"
terraform -chdir=infra/gcp init -backend-config="path=$PWD/environments/<env>/terraform.tfstate"

terraform -chdir=infra/gcp apply -var-file="$PWD/environments/<env>/gcp.tfvars" -target='google_artifact_registry_repository.images[0]'

gcloud auth configure-docker <region>-docker.pkg.dev
docker build --platform linux/amd64 -f packages/api/Dockerfile -t "<image_repository output>:<tag>" .
docker push "<image_repository output>:<tag>"

terraform -chdir=infra/gcp apply -var-file="$PWD/environments/<env>/gcp.tfvars" -var api_image_tag=<tag>
```

The second apply creates everything else, including the Cloud Run service that needs the pushed image. With a custom domain, create the records of the `dns_records` output; the certificate becomes active only after the record exists. Tags are immutable in the repository, so every upgrade uses a new `<tag>`. With `create_registry = false` skip the targeted apply and the push and set `api_image` to a complete reference instead.

## Variables

Common variables of specification 19.1:

| Variable | Type | Default | Notes |
|---|---|---|---|
| `env` | string | required | `^[a-z][a-z0-9-]{0,14}[a-z0-9]$` |
| `env_kind` | string | required | `production`, `staging`, `test` or `development` |
| `project` | string | `ayumi` | `^[a-z][a-z0-9]{1,9}$` |
| `region` | string | `asia-northeast1` | Region of the service, database, secrets and log bucket |
| `admin_email` | string | `""` | First owner; set together with `admin_password_hash` or leave both empty (then no bootstrap values are written) |
| `recovery_owner_email` | string | `""` | Owner recovery; needs `recovery_password_hash` |
| `timezone` | string | `UTC` | IANA name, fixed for the life of the environment |
| `custom_domain` | string | `""` | Lower-case host name; only together with `enable_edge` |
| `static_dir` | string | `../../build/static` | Where `ayumi-manifest.json` is read; relative to the Terraform working directory |
| `mfa` | string | `required` | `required` or `optional` |
| `publish_approval` | string | `required` | `required` or `off` |
| `identity_verification` | string | `required` | `required` or `unverified` |
| `live_feed` | string | `on` | `on` or `off` |
| `allowed_origins` | list(string) | `[]` | Exact `https` origins, no wildcard; required with a `web` client key |
| `admin_allowed_addresses` | list(string) | `[]` | Address ranges in CIDR notation from which the admin API may be used (SEC-26); at most 50; required for the kind `production`, where `["0.0.0.0/0", "::/0"]` allows every address |
| `asset_origins` | list(string) | `[]` | Exact `https` origins |
| `link_schemes` | list(string) | `[]` | Custom schemes; the always-refused schemes are rejected |
| `pii_keys`, `pii_plain_keys`, `url_path_redact` | list(string) | `[]` | No commas, at most 200 entries |
| `url_query_allowlist` | list(string) | the five `utm_*` names | An empty list is passed as an empty value: no query parameter is kept |
| `event_retention_days` | number | `180` | 1 to 3650 |
| `profile_retention_days` | number | `395` | 30 to 3650 |
| `counter_shards` | number | `4` | 1 to 16 |
| `memory_mb` | number | `1024` | 512 to 4096 (the service has one vCPU) |
| `max_instances` | number | `10` | Spend ceiling, 1 to 1000 |
| `log_retention_days` | number | `30` | 1 to 3650 |
| `uploaded_image_total_mb` | number | `100` | Total size of the uploaded images in MiB, 0 to 1000; 0 turns upload off |
| `deletion_protection` | bool | `true` | Database, service, the image bucket (not destroyed while it holds images) and the master, token and identity secrets; the optional edge, bootstrap password, recovery and single sign-on secrets are never protected, so that switching them off does not fail half-way |
| `enable_waf` | bool | unset | Cloud Armor rate limit; unset means on for the kind `production` with the edge and off otherwise; `true` needs `enable_edge` |
| `waf_requests_per_minute` | number | `240` | Requests per client address per minute before Cloud Armor answers 429, 2 to 400000000; used only when the module creates the policy |
| `waf_policy_id` | string | `""` | ID of an existing Cloud Armor security policy (`projects/<project>/global/securityPolicies/<name>`) to attach instead of creating one; the module never changes it; needs `enable_edge`, not with `enable_waf = false` |
| `client_keys` | map(string) | required | Keys `web`, `ios`, `android`; values `ck_<platform>_<32 hex>` |
| `labels` | map(string) | `{}` | Lower-case keys and values |
| `oidc_issuer` | string | `""` | Issuer of single sign-on for the console (`AYUMI_OIDC_ISSUER`), an `https` URL exactly as the identity provider publishes it; empty means no single sign-on |
| `oidc_client_id` | string | `""` | Client id for the console (`AYUMI_OIDC_CLIENT_ID`); set exactly when `oidc_issuer` is set |
| `oidc_allowed_domains` | list(string) | `[]` | E-mail domains that may sign in through single sign-on; empty allows every domain; needs `oidc_issuer` |
| `password_sign_in` | string | `on` | `on` or `off` (`AYUMI_PASSWORD_SIGN_IN`); `off` keeps password sign-in only for the recovery owner and needs `oidc_issuer` |
| `secret_versions` | map(number) | `1` for `token`, `identity`, `edge`, `admin_password`, `recovery_password`, `oidc_client_secret` | Missing keys count as 1 |
| `admin_password_hash` | string, ephemeral, sensitive | `null` | Set exactly when `admin_email` is set; supply as `TF_VAR_admin_password_hash` |
| `recovery_password_hash` | string, ephemeral, sensitive | `null` | Set exactly when `recovery_owner_email` is set |
| `oidc_client_secret` | string, ephemeral, sensitive | `null` | Client secret of single sign-on, stored as the secret `<prefix>-oidc-client-secret`; set exactly when `oidc_issuer` is set; supply as `TF_VAR_oidc_client_secret` |

Google Cloud variables:

| Variable | Type | Default | Notes |
|---|---|---|---|
| `gcp_project_id` | string | required | Project that holds the environment |
| `api_image_tag` | string | `""` | The tag pushed in step 4; not `latest` |
| `api_image` | string | `""` | Complete image reference with a tag other than `latest` or a digest; takes precedence over the repository of the stack and is required when `create_registry` is false |
| `enable_edge` | bool | `false` | Needs `custom_domain` |
| `create_registry` | bool | `true` | |
| `push_fcm_project_id` | string | `""` | Firebase project of the apps (`AYUMI_PUSH_FCM_PROJECT_ID`); empty means no push resource |
| `push_max_devices`, `push_daily_limit`, `push_tick_minutes`, `push_concurrency` | number | `200000`, `50000`, `1`, `20` | 1–1000000, 0–1000000 (0 pauses sending), 1–15, 1–50 |
| `push_wif_audience`, `push_wif_service_account` | string | `""` | Refused on GCP: the worker uses its own service account |
| `enable_export` | bool | `false` | Writes the received events, hour by hour, as files into a private bucket of this project (`AYUMI_EXPORT`); off creates no export resource |
| `export_retention_days` | number | `30` | Days an exported file stays in the bucket (`AYUMI_EXPORT_RETENTION_DAYS`), at least 1, and at most `event_retention_days` while `enable_export` is true |
| `export_read_bytes_per_second` | number | `409600` | Bytes of documents the export job reads per second on average (`AYUMI_EXPORT_READ_BYTES_PER_SECOND`), a whole number from 4096 to 100000000 |
| `max_request_concurrency` | number | `40` | Spend ceiling, 1 to 40. The specification fixes the value at most 40 and names it a ceiling variable in `SEC-37`, but lists no variable for it. |

## Outputs

| Output | Meaning |
|---|---|
| `public_url` | Custom domain, otherwise `https://<service>-<project number>.<region>.run.app` |
| `admin_url` | `<public_url>/admin/` |
| `snippet_url`, `snippet_integrity` | Current versioned client file and its integrity value, read from `ayumi-manifest.json` in `static_dir` |
| `client_keys` | The client keys that were passed in |
| `database_name` | Firestore database name (`AYUMI_FIRESTORE_DATABASE`) |
| `identity_secret_ref` | `projects/<gcp_project_id>/secrets/<id>/versions/latest`, where the application backend reads the identity secret |
| `dns_records` | One `A` record for `custom_domain` with the edge address, empty without an edge |
| `always_billed` | What is charged while idle |
| `warnings` | What has no ceiling and what depends on provider defaults |
| `uploaded_image_store` | Name of the image bucket |
| `image_repository` | Path to tag and push the API image to; `null` when `create_registry` is false |
| `push_worker_identity` | E-mail of the push worker's service account; empty without push |
| `push_google_member` | `serviceAccount:<that e-mail>`, the member to grant the send role on the Firebase project; empty without push |
| `export_store` | Name of the private bucket that holds the exported analytics files; empty without `enable_export` |

## Uploaded images

Images that operators upload (SPEC §8.8) live in the Cloud Storage bucket `<project>-<env>-uploads-<suffix>` (output `uploaded_image_store`) in the chosen region:

- **Store.** Uniform bucket-level access, public access prevention enforced, not versioned and without soft delete, so a deleted image is gone at once. The API reads the objects and serves them itself; the bucket is never public.
- **Identity.** The service account holds `roles/storage.objectUser` on this one bucket (no project-wide storage role). That predefined role also allows listing and overwriting objects in the bucket; the API does neither. `AYUMI_OBJECT_STORAGE=gcs`, `AYUMI_GCS_BUCKET` and `AYUMI_IMAGE_TOTAL_MB` reach the service; `storage.googleapis.com` is enabled.
- **Edge.** Images go through the cached backend like the static files; the cache key does not include the query string, and the API answers a request with a query string with `404` without reading the bucket. Without an edge, every display of an image is a request to the service (the `warnings` output says so).
- **Total.** `uploaded_image_total_mb` (default 100, 0 to 1000; 0 turns upload off).
- **Deletion.** With `deletion_protection = true` the bucket is not destroyed while it holds images; with `false` it is destroyed with them.
- **Removing the edge copy at once.** After a deletion Cloud CDN can serve its copy for up to one day. To remove it sooner, use your own administrator credentials (the service account cannot): `gcloud compute url-maps invalidate-cdn-cache <project>-<env>-edge --path "/images/<id>.<ext>" --global`.

## Push notifications

Off while `push_fcm_project_id` is empty: no push resource exists. With it (one phase, because the worker's service account is known in advance) the module enables the Cloud Scheduler API and creates:

- the service account `<project>-<env>-push` (output `push_worker_identity`; grant it the send role on the Firebase project with the member in `push_google_member`, README at the repository root), with `roles/datastore.user` limited to the environment's database like the API, read access to the environment's secrets and nothing on the image bucket (`SEC-43`);
- a second Cloud Run service `<project>-<env>-push` from the API image with the arguments `dist/push-worker/index.mjs --http`: ingress internal only, no public invoker, at most 1 instance with 1 request, 0.5 vCPU, 512 MiB, 120 seconds, scale to zero, the API's environment with `AYUMI_PUSH_CREDENTIALS=gcp`;
- the service account `<project>-<env>-push-tick`, which holds `roles/run.invoker` on that service alone (`SEC-85`), and a Cloud Scheduler job `*/<push_tick_minutes> * * * *` (UTC) that sends `POST /tick` with an OIDC token of that account, without retry, with an attempt deadline of 150 seconds.

The worker authenticates to Google with its own service account through the metadata server; no key exists (`SEC-83`), and `push_wif_audience` and `push_wif_service_account` are refused on GCP. Its request logs are kept out of the default bucket like the API's. Nothing of push is billed while idle; `push_daily_limit` bounds the Firestore reads of a day (`SEC-86`).

## Export to your own analytics store

Off while `enable_export` is `false`: no export resource exists, the Cloud Scheduler API stays off unless push or e-mail needs it, and the API gets no `AYUMI_EXPORT*` variable (SPEC §11.7, §19.1). With `enable_export = true` the module creates:

- a Cloud Storage bucket `<project>-<env>-export-<hash>` in the region (uniform bucket-level access, public access prevention enforced, not versioned, no soft delete) with a lifecycle rule that deletes every object `export_retention_days` days after it was written. The bucket has `force_destroy` whatever `deletion_protection` says: switching export off deletes it with its files, because nothing else would delete them once the lifecycle rule is gone (`PRIV-07`);
- the service account `<project>-<env>-export` with `roles/datastore.user` limited to the environment's database like the API, `roles/storage.objectUser` on the export bucket alone, and no access to Secret Manager or to the image bucket;
- the Cloud Run job `<project>-<env>-export` from the API image with the command `node /app/dist/export-worker/index.mjs --once` (one task, no retry, 300 seconds, the default 1 vCPU and 512 MiB), whose environment holds only the variables the worker reads and no secret reference;
- the service account `<project>-<env>-export-tick`, which holds `roles/run.invoker` on that job alone (`SEC-85`), and a Cloud Scheduler job `15 * * * *` (UTC) that starts it with an OAuth token of that account, without retry;
- on the API, `AYUMI_EXPORT=on` and `AYUMI_EXPORT_RETENTION_DAYS`.

Limits to know. The worker holds the predefined role `roles/storage.objectUser` on the export bucket, which also reads, lists and deletes there; it touches no other bucket. A custom role with only `storage.objects.create` and `storage.objects.delete` would also let it overwrite files, but is not used. Firestore cannot restrict access by partition, so the worker has the same database role as the API and the push worker. The worker writes to the bucket by its name and does not check the owning project: do not delete the bucket by hand while export is on, because a bucket of the same name created elsewhere could then receive the files; switch export off instead. The module sets no minimum TLS version for Cloud Storage. The export job is one more Cloud Scheduler job; its cost is in the root README. The worker reads at most `export_read_bytes_per_second` bytes of documents per second on average (409,600 by default). The files and the way to read them are described in the README at the repository root.

## Spend ceilings (SEC-37)

- At most `max_instances` instances, each accepting at most `max_request_concurrency` concurrent requests: with the defaults 10 instances and 400 concurrent requests, each instance with `memory_mb` of memory and one vCPU. A request runs for at most 60 seconds.
- Firestore has no operator-set throughput ceiling. Database operations are bounded only by those concurrent requests and by the per-request storage budget of the API (specification 4.4: at most 2 reads, one event batch, one profile write, a few counter increments, one feed batch and one status write for an ordinary request). The `warnings` output says so. Set a billing budget alert on the project; Terraform in this stack does not create one because a budget belongs to a billing account.
- With an edge and `enable_waf` (on by default for the kind `production`), Cloud Armor limits one client address to `waf_requests_per_minute` (default 240) requests per minute. With `waf_policy_id` the limit per client depends on the rules of that existing policy. Without it the only per-client limit is the in-memory limiter of each instance.

## Billed while idle

Cloud Run scales to zero and is not charged while idle. These are charged without traffic:

- Firestore storage, index entries and the point-in-time-recovery history.
- Every active Secret Manager secret version.
- Stored log data, stored container images and the uploaded images in the image bucket.
- With `enable_export`: the exported files in the export bucket, by size, until they expire.
- With `enable_edge`: both forwarding rules of the load balancer.
- With `enable_waf` and no `waf_policy_id`: the Cloud Armor policy.

The reserved global address is not on the list: the provider's network pricing page (https://cloud.google.com/vpc/network-pricing, read on 2026-12-05) states that static external IP addresses assigned to forwarding rules are not charged, and the stack assigns it to both forwarding rules. The same page charges a reserved static external address that is not assigned to a resource, so do not keep the address after deleting the forwarding rules outside Terraform.

The `always_billed` output lists them for the actual configuration. This README states no amounts.

## Secrets

- The master, token and identity secrets are 32 random bytes in base64, generated by ephemeral resources and written with write-only arguments, so they are never in the plan or the state. The password hashes arrive as ephemeral variables and are written the same way. Nothing secret is in a `.tfvars` file.
- Cloud Run reads secrets given as environment variables when an instance starts, and the stack pins every secret to a version number, so instances of one revision never see different values. A new value reaches the API only through a new revision, which an apply creates when a pinned number changes.
- Raising a number in `secret_versions` writes that secret again and restarts the API: the Cloud Run revision references the new secret version, carries a `secrets-revision` label and the plain environment variable `SECRETS_REVISION` with the same value (for example `t1-i1-e1-a1-r1-o1`), which the API ignores. Changing a hash without raising its number does nothing. The master secret has no entry because it cannot be rotated.
- `token` and `identity`: raising the number writes a newly generated value that replaces the old one at once; outstanding decision tokens and identity proofs stop verifying. Use it after a leak.
- `token` and `identity` follow the version that Secret Manager's `latest` alias names: Terraform reads the number of that version (the number only, never the value) on every plan, or, when it writes the secret in the same run, right after writing it. A version added with Secret Manager's own tooling therefore reaches the API with the next `terraform apply`, which creates a new revision without writing the secret again. The `identity_secret_ref` output names the same `latest` version for the application backend.
- Rotation of `token` or `identity` without a gap (16.7: the first value signs, both are accepted). Run each step with the then current values, and wait until the apply has finished before the next step:
  1. `printf '%s' 'OLD,NEW' | gcloud secrets versions add <prefix>-identity-secret --data-file=- --project <gcp_project_id>`, then `terraform apply`. The API now accepts both; the backend still signs with `OLD`.
  2. Add `NEW,OLD` the same way, then `terraform apply`. The backend signs with `NEW`; the API still accepts both.
  3. Add `NEW`, then `terraform apply`. `OLD` is no longer accepted.
  Each apply must show only the new version number in the Cloud Run service; stop if it plans to replace a `google_secret_manager_secret_version`. Do not raise `secret_versions.token` or `secret_versions.identity` during the procedure: that writes a generated value that neither side knows and ends the manual rotation. Versions written by hand stay enabled, and are billed, until they are disabled or destroyed with `gcloud secrets versions disable` or `destroy`; never disable the version the service is pinned to.
- `edge`: the API receives `new,previous` and is updated before the load balancer, so traffic continues. Raise the number by one per apply; the stack keeps exactly the current and the previous generation.
- With `deletion_protection` the master, token and identity secrets cannot be deleted by Terraform. The edge, bootstrap password, recovery and single sign-on secrets are not protected: setting `enable_edge = false`, removing `admin_email` and `admin_password_hash` after the first owner exists, removing `recovery_owner_email` and `recovery_password_hash` after a finished recovery, or removing `oidc_issuer`, deletes that secret in the same apply.
- The edge secret is the one secret in the state, because the load balancer needs it in its configuration, and it is readable in the backend service by anyone who may read that resource. Keep the state of a production environment in an encrypted remote backend with restricted access, or treat the local file as a secret.

## Edge and security notes

- The API rejects requests without the correct `X-Ayumi-Edge-Auth` header (`AYUMI_EDGE=required`), except `GET /v1/health`, which the Cloud Run probes use. Headers added by the load balancer overwrite a header of the same name sent by the client (stated in the provider's documentation of custom headers). The client address header is `X-Ayumi-Client-Address`.
- `/` and `/admin` redirect to `/admin/` at the edge. The static security headers of `SEC-48` are set by the API process, not by the edge.
- Without an edge the service is public under its default `run.app` host name, Google decides the TLS policy of that name, and `AYUMI_TRUSTED_PROXY_HOPS=1`.
- `admin_allowed_addresses` (SEC-26) is matched against the address the API derives: `X-Ayumi-Client-Address` with the edge, the last `X-Forwarded-For` entry without it. Outside the ranges, `/v1/admin` answers `403 address_not_allowed`; an empty list outside `production` is reported in `warnings`.
- A custom domain without `enable_edge` is rejected: this stack has no other way to serve it.
- Request logs of Cloud Run and of the load balancer record client addresses; the first is excluded and the second is switched off. The API writes structured logs to standard output, which the service forwards without needing a logging role.

## Tests

`tests/*.tftest.hcl` run with the mocked `google` provider and `command = plan`; they need no credentials and create nothing. The `random` provider is not mocked because Terraform's mock providers do not support ephemeral resources; it only generates values locally.

```
export TF_DATA_DIR=<scratch>/infra/gcp/.terraform
terraform -chdir=infra/gcp fmt -check -recursive
terraform -chdir=infra/gcp init -backend=false -input=false
terraform -chdir=infra/gcp validate
terraform -chdir=infra/gcp test
```

## Files

`versions.tf` providers and backend · `variables.tf` · `locals.tf` names, environment of the API, `always_billed`, `warnings` · `services.tf` project services · `database.tf` Firestore · `secrets.tf` · `iam.tf` · `api.tf` Cloud Run and Artifact Registry · `edge.tf` · `observability.tf` · `outputs.tf` · `tests/` and `tests/fixtures/`.
