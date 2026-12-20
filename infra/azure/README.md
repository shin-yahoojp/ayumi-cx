# Ayumi on Azure (`infra/azure`)

A self-contained Terraform root module for one Ayumi environment on Azure. It shares no module with the AWS and GCP stacks. Run it once per environment, each with its own state file and working directory (SPEC §19.6).

## What it creates

| Concern | Resources |
|---|---|
| Container | Resource group; Container Apps environment and one app (scale to zero, `max_instances` replicas at most, an HTTP scale rule of `max_request_concurrency` concurrent requests per replica, default 40); the API image also serves the static files from `/app/static` |
| Registry | Container registry (Basic, no admin user, no anonymous pull); the API identity may pull (AcrPull). Optional: `create_registry = false` |
| Database | A resource group of its own (`${project}-${env}-data-rg`) that holds only the Cosmos DB account and the storage account of the uploaded images; the account in serverless mode with strong consistency, TLS 1.2 minimum, key authentication disabled, continuous backup (7 days); one database; one container with partition key `/pk`, per-item time-to-live, and an index only on `pk` and `sk` (the `data` field and the write token `w` are not indexed) |
| Secrets | Key Vault with role-based access (and purge protection while `deletion_protection` is true). Secrets: `master-secret`, `token-secret`, `identity-secret`, `edge-secret` (edge on), `bootstrap-password` (first owner set), `recovery-password` (recovery owner set). Generated values and both password hashes are written with write-only arguments and never enter the state; the edge secret is the exception (SEC-44). The app references each secret by its URL without a version, so it always uses the latest version |
| Identity | One user-assigned managed identity. Roles: `Key Vault Secrets User` on each of its own secrets, `AcrPull` on the registry, and a custom Cosmos DB data role (item create, read, replace, upsert, delete, query, change feed read, metadata read) scoped to the one container; the SDKs need change feed read next to query to run a query; a custom blob role (read, write, delete) on the image container. No wildcard, no management-plane role. Open point: Microsoft's list of data actions has no action for a partial document update (patch), which the API uses for counter increments, and does not say which listed action authorises it; this is not verified on a real account. If counter increments are refused with 403 while other writes work, the patch is not covered by these actions |
| Uploaded images | Storage account in the data resource group with one private container `uploads` and a custom role on it (see "Uploaded images") |
| Optional, `enable_export` | Container `export` in the same account, its lifecycle policy, an export identity and the export job (see "Export to your own analytics store") |
| Logs | Log Analytics workspace (retention `log_retention_days`, shared-key access off) receiving the console and system logs of the Container Apps environment |
| Edge (`enable_edge`) | Front Door Standard profile, endpoint, origin group (no health probe, so the app can scale to zero), origin, route `/v1/*` (never cached) and route `/*` (caching follows the origin's cache headers), a rule set (edge secret header, client-address header overwrite, security headers, redirects of `/` and `/admin` to `/admin/`), optional custom domain with a managed certificate (TLS 1.2 minimum) and optional WAF policy with a per-client rate limit |
| Protection | Delete locks on the data resource group and on the key vault; every resource tagged (see "Recovery and deletion") |

Traffic: with the edge on, `/v1/*` and the static files go through Front Door to the app, which accepts only requests that carry the edge secret (`X-Ayumi-Edge-Auth`, SEC-40) except `GET /v1/health`. With the edge off the app is public on its default host name, `AYUMI_EDGE=none` and `AYUMI_TRUSTED_PROXY_HOPS=1`.

## Variables

Types and defaults are those of `variables.tf`; every variable has a validation block where values are restricted.

| Variable | Type | Default | Meaning |
|---|---|---|---|
| `subscription_id` | string | required | Subscription; feeds the hashed suffix of globally unique names |
| `project` | string | `ayumi` | `^[a-z][a-z0-9]{1,9}$` |
| `env` | string | required | `^[a-z][a-z0-9-]{0,14}[a-z0-9]$`, without two consecutive hyphens |
| `env_kind` | string | required | `production`, `staging`, `test`, `development` |
| `region` | string | `japaneast` | Region of every resource |
| `api_image_tag` | string | empty | Tag pushed to the registry; not `latest` |
| `api_image` | string | empty | Complete image reference, used instead of the tag |
| `enable_edge` | bool | `false` | Front Door Standard in front of the app |
| `create_registry` | bool | `true` | Create the registry |
| `custom_domain` | string | empty | Host name served by the edge; needs `enable_edge` |
| `enable_waf` | bool | unset | WAF policy with a rate limit; unset means on for the kind `production` with the edge and off otherwise; `true` needs `enable_edge` |
| `waf_requests_per_minute` | number | 240 | 2–400000000; requests per client address per minute before the WAF policy blocks it; used only when the module creates the policy |
| `waf_policy_id` | string | `""` | Resource ID of an existing Front Door firewall policy of the Standard tier to attach instead of creating one; the module never changes it; needs `enable_edge`, not with `enable_waf = false` |
| `admin_email` | string | empty | First owner; set together with `admin_password_hash` or leave both empty (then no bootstrap values are written) |
| `admin_password_hash` | string, ephemeral, sensitive | empty | Hash of the first owner's password; set exactly when `admin_email` is set |
| `recovery_owner_email` | string | empty | Owner recovery account |
| `recovery_password_hash` | string, ephemeral, sensitive | empty | Needed with `recovery_owner_email` |
| `timezone` | string | `UTC` | Reporting time zone |
| `static_dir` | string | `../../build/static` | Where `ayumi-manifest.json` is read |
| `mfa`, `publish_approval`, `identity_verification`, `live_feed` | string | `required`, `required`, `required`, `on` | Same values as the `AYUMI_*` variables |
| `allowed_origins`, `asset_origins` | list(string) | empty | Exact `https` origins |
| `admin_allowed_addresses` | list(string) | empty | Address ranges in CIDR notation from which the admin API may be used (SEC-26); at most 50; required for the kind `production`, where `["0.0.0.0/0", "::/0"]` allows every address |
| `link_schemes`, `pii_keys`, `pii_plain_keys`, `url_path_redact` | list(string) | empty | An empty list is passed as an empty value |
| `url_query_allowlist` | list(string) | the five `utm_*` names | An empty list is passed as an empty value: no query parameter is kept |
| `event_retention_days`, `profile_retention_days`, `counter_shards` | number | 180, 395, 4 | 1–3650, 30–3650, 1–16 |
| `memory_mb` | number | 1024 | Multiple of 512, 512–8192; CPU is memory / 2048 cores |
| `max_instances` | number | 10 | Replica ceiling (the spend ceiling of `SEC-37`) |
| `max_request_concurrency` | number | 40 | 1–40; concurrent requests per replica at which the scale rule starts another replica, not a hard limit |
| `log_retention_days` | number | 30 | 30–730 |
| `deletion_protection` | bool | `true` | Delete locks and purge protection |
| `uploaded_image_total_mb` | number | 100 | Total size of the uploaded images in MiB, 0–1000; 0 turns upload off |
| `client_keys` | map(string) | required | `ck_<platform>_<32 hex>` for `web`, `ios`, `android` |
| `labels` | map(string) | empty | Extra tags |
| `oidc_issuer` | string | empty | Issuer of single sign-on for the console (`AYUMI_OIDC_ISSUER`), an `https` URL exactly as the identity provider publishes it; empty means no single sign-on |
| `oidc_client_id` | string | empty | Client id for the console (`AYUMI_OIDC_CLIENT_ID`); set exactly when `oidc_issuer` is set |
| `oidc_allowed_domains` | list(string) | empty | E-mail domains that may sign in through single sign-on; empty allows every domain; needs `oidc_issuer` |
| `password_sign_in` | string | `on` | `on` or `off` (`AYUMI_PASSWORD_SIGN_IN`); `off` keeps password sign-in only for the recovery owner and needs `oidc_issuer` |
| `oidc_client_secret` | string, ephemeral, sensitive | empty | Client secret of single sign-on, stored as the key vault secret `oidc-client-secret`; set exactly when `oidc_issuer` is set; supply as `TF_VAR_oidc_client_secret` |
| `push_fcm_project_id` | string | empty | Firebase project of the apps (`AYUMI_PUSH_FCM_PROJECT_ID`); empty means no push resource |
| `push_wif_audience` | string | empty | Workload identity provider that admits the push identity; needs `push_fcm_project_id` and `push_azure_token_audience`; empty with a project id is phase 1 |
| `push_azure_token_audience` | string | empty | `api://` application ID URI for which the managed identity requests its token, for example `api://<project>-<env>-push` |
| `push_wif_service_account` | string | empty | Service account (without a key) to impersonate after the exchange; FCM refuses the federated token without it, so phase 2 sets it, and `warnings` says so while it is empty |
| `push_max_devices`, `push_daily_limit`, `push_tick_minutes`, `push_concurrency` | number | 200000, 50000, 5, 20 | 1–1000000, 0–1000000 (0 pauses sending), 1–15, 1–50 |
| `enable_export` | bool | `false` | Writes the received events, hour by hour, as files into a private container of the storage account of this environment (`AYUMI_EXPORT`); off creates no export resource |
| `export_retention_days` | number | `30` | Days an exported file stays in the container (`AYUMI_EXPORT_RETENTION_DAYS`), at least 1, and at most `event_retention_days` while `enable_export` is true |
| `export_read_bytes_per_second` | number | `409600` | Bytes of documents the export job reads per second on average (`AYUMI_EXPORT_READ_BYTES_PER_SECOND`), a whole number from 4096 to 100000000 |
| `secret_versions` | map(number) | 1 each | `token`, `identity`, `edge`, `admin_password`, `recovery_password`, `oidc_client_secret` |

## Outputs

`public_url`, `admin_url`, `snippet_url`, `snippet_integrity`, `client_keys`, `database_name`, `identity_secret_ref` (the Key Vault secret URL, without version), `dns_records`, `always_billed`, `warnings`, `uploaded_image_store` (`<storage account>/uploads`), and `image_repository` (push the API image to `<image_repository>:<tag>`; empty when `create_registry` is false). `push_worker_identity` is the principal id and client id of the push identity (null without push) and `push_google_member` the federated IAM member to grant `roles/iam.workloadIdentityUser` on the service account to impersonate (empty without push). `export_store` is the address of the private container that holds the exported analytics files (empty without `enable_export`).

## Names

`${project}-${env}-<purpose>`; the second resource group is `${project}-${env}-data-rg`. Globally unique names carry the first 8 hexadecimal characters of SHA-256(`<subscription id>/<project>/<env>`): the key vault and the storage account of the uploaded images are the first 15 characters of `${project}${env}` without hyphens plus the suffix, the registry is `${project}${env}` without hyphens plus the suffix, the database account and the edge endpoint end in `-<suffix>`. All naming is in `locals.tf`.

## Deploy

```
set -a; . environments/<env>/.env.<env>; set +a
export TF_DATA_DIR="$PWD/environments/<env>/.terraform"
terraform -chdir=infra/azure init -backend-config="path=$PWD/environments/<env>/terraform.tfstate"
terraform -chdir=infra/azure apply -var-file="$PWD/environments/<env>/azure.tfvars" -target=azurerm_container_registry.api
```

Build `packages/api/Dockerfile` from the repository root for `linux/amd64`, tag it `<image_repository>:<tag>`, sign in to the registry with the Azure command-line tool and push it. Then:

```
terraform -chdir=infra/azure apply -var-file="$PWD/environments/<env>/azure.tfvars" -var api_image_tag=<tag>
```

The first full apply waits about three minutes in total for role assignments to propagate (two pauses of 90 seconds). With a custom domain create the records of the `dns_records` output (the `CNAME` cannot sit on a zone apex; use an alias record there). The domain becomes usable once Front Door has validated the `TXT` record and issued the certificate.

The identity that runs Terraform needs rights to create role assignments (for example Owner or User Access Administrator on the subscription); the module grants it `Key Vault Secrets Officer` on the vault to write the secrets.

## State

The state is local (`backend "local" {}`). It holds the edge secret, so treat it as a secret. A `production` environment should keep it in an encrypted remote backend: replace the backend block by an `azurerm` backend (a storage account with encryption, versioning and no public access, authenticated with Entra ID) before the first `init`, and keep the access list short.

## Secrets and rotation

* The master, token and identity secrets are generated as 32 random bytes in base64, as ephemeral values, and written to Key Vault with write-only arguments. They are not in the state. The master secret cannot be rotated.
* The app's secrets are Key Vault references by URL without a version. Container Apps then uses the latest version of each secret, fetches a newer version within 30 minutes and restarts the active revision that reads it in an environment variable (Microsoft's documentation for Container Apps secrets). `az containerapp revision restart` applies a new version at once.
* The container carries the variable `AZURE_CLIENT_ID` with the client id of the user-assigned identity (not a secret). The app has no system-assigned identity, and the Container Apps token endpoint uses the system-assigned identity when the request names none; `DefaultAzureCredential` in the API names the user-assigned one only when `AZURE_CLIENT_ID` is set. Without it every Cosmos DB call would fail to authenticate.
* The container carries the variable `SECRETS_REVISION` (for example `admin_password1.edge1.identity1.oidc_client_secret1.recovery_password1.token1`), built from `secret_versions`. It is not a secret and the API ignores it; it exists so that raising a number changes the revision template and the apply starts a new revision that reads the rewritten secret.
* `secret_versions`: raising `token`, `identity`, `admin_password`, `recovery_password` or `oidc_client_secret` writes that secret again and starts a new revision of the app. Raising `token` or `identity` writes a newly generated value and invalidates outstanding decision tokens and identity proofs at once; that is the rotation after a leak.
* Planned rotation of `token-secret` or `identity-secret` without a gap (SPEC §16.7: the first value signs, every listed value is accepted) takes three steps. After each step wait until the app has restarted with the new version: 30 minutes, or at once with `az containerapp revision restart --name <app> --resource-group <project>-<env>-rg --revision <active revision>`.
  1. `az keyvault secret set --vault-name <vault> --name <secret> --value "<old>,<new>"`: every replica accepts the new value while signing with the old one.
  2. `--value "<new>,<old>"`: the new value signs; values signed before are still accepted. For `identity-secret` the application backend reads the same secret (`identity_secret_ref`, without a version) and must sign with its first value.
  3. `--value "<new>"`, once outstanding values signed with the old one have expired.
  Do not change `secret_versions.token` or `secret_versions.identity` during this procedure: raising them writes a generated value over the one stored by hand. Terraform does not rewrite a write-only value as long as its number stays the same.
* Raising `edge` generates a new edge secret and stores `new,previous` for the API; the app's new revision is deployed before the Front Door rule changes to send `new` (the rule depends on the app). Raise it by exactly one per apply. The edge secret is in the state.
* Owner recovery: set `recovery_owner_email` and supply `TF_VAR_recovery_password_hash` (written by `ayumi-cx init --reset-admin`), raise `secret_versions.recovery_password`, apply.

## Recovery and deletion

Cosmos DB continuous backup keeps 7 days of point-in-time history. Erased data can be restored from it until that window has passed.

With `deletion_protection = true` (the default) the delete lock sits on the data resource group, not on the account. The account depends on that lock and on `master-secret`, so Terraform's destroy order (dependants first) tries to delete the account before it removes the lock or the master secret. Azure refuses that delete, the run stops, and the lock, the account and the master secret all remain. The same happens when a change would replace the account (for example a new `region`). The key vault cannot be deleted before `master-secret`, which waits for the account. To delete a protected environment on purpose, apply `deletion_protection = false` first (this removes the locks; purge protection of the vault stays on), then destroy.

The provider setting `recover_soft_deleted_secrets = false` makes an apply fail, instead of recovering the secret and writing a new generated value into it, when a secret of the same name is soft-deleted in the vault. A changed master secret would make the stored data unusable (the environment marker refuses to start). If that error appears for `master-secret` while the data still exists, recover the secret with `az keyvault secret recover`, then `terraform import` it; never purge it. A backup restored without the original master secret cannot be read.

## Uploaded images

Images that operators upload (SPEC §8.8) live in the container `uploads` of a storage account in the data resource group (output `uploaded_image_store`, `<account>/uploads`):

- **Store.** StorageV2, Standard, locally redundant, HTTPS only, TLS 1.2 minimum, no public containers, shared keys disabled and Entra ID authorization by default. The API reads the blobs and serves them itself; the container is private.
- **Identity.** A custom role, assignable only to the container and assigned there to the API identity, with exactly three data actions: read, write and delete blobs. No listing, no container or account operation. `AYUMI_OBJECT_STORAGE=azure-blob`, `AYUMI_BLOB_ENDPOINT`, `AYUMI_BLOB_CONTAINER` and `AYUMI_IMAGE_TOTAL_MB` reach the app, which starts only after the role assignment (`time_sleep.api_roles_ready`).
- **Edge.** Images go through the cached route `/*`. That route keeps the query string in its cache key, so the API answers a request for an image with a query string with `404` without reading the blob. Without an edge, every display of an image is a request to the app (the `warnings` output says so).
- **Total.** `uploaded_image_total_mb` (default 100, 0 to 1000; 0 turns upload off).
- **Deletion.** The account sits in the data resource group and depends on its lock, like the Cosmos DB account. With `deletion_protection = true` Azure refuses to delete the account, even an empty one, and the destroy stops; with `false` the account is deleted with its images.
- **Removing the edge copy at once.** After a deletion Front Door can serve its copy for up to one day. To remove it sooner, use your own administrator credentials (the API identity cannot): `az afd endpoint purge --resource-group <project>-<env>-rg --profile-name <project>-<env>-fd --endpoint-name <project>-<env>-edge-<suffix> --content-paths "/images/<id>.<ext>"`.
- **Open point.** Creating the container through the management plane while shared keys are disabled has not been tried on a real account.

## Push notifications

Off while `push_fcm_project_id` is empty: no push resource exists. Push is set up in two phases, because the company first creates the Entra application and the workload identity provider for the worker's managed identity (README at the repository root):

| Phase | Variables | What exists |
|---|---|---|
| 1 | `push_fcm_project_id` | Only the user-assigned managed identity `<project>-<env>-push-id` (output `push_worker_identity`: principal id and client id); no `AYUMI_PUSH_*` variable; `warnings` says that push stays off. |
| 2 | and `push_wif_audience`, `push_azure_token_audience` and `push_wif_service_account` | The custom Cosmos DB data role and `Key Vault Secrets User` on the environment's secrets assigned to that identity (and `AcrPull` with `create_registry`), and the Container Apps job `<project>-<env>-push` from the API image with the command `node dist/push-worker/index.mjs --once`, a schedule trigger `*/<push_tick_minutes> * * * *` (default every 5 minutes, because every run starts a container), parallelism 1, no replica retry, a replica timeout of 300 seconds, 0.25 vCPU and 0.5 GiB, that identity and its `AZURE_CLIENT_ID`. The `AYUMI_PUSH_*` variables reach the API and the job, with `AYUMI_PUSH_CREDENTIALS=azure`. |

A job has no ingress (`SEC-85`); the identity has no access to the image store (`SEC-43`) and no Google key (`SEC-83`): the job requests a token of its managed identity for `push_azure_token_audience`, exchanges it at Google's token exchange (`sts.googleapis.com`) and then impersonates the keyless service account in `push_wif_service_account` (`iamcredentials.googleapis.com`), which holds the send role, because FCM does not accept the federated token directly. The module never creates the Entra application, because that needs directory rights the deploying identity should not have. Nothing of push is billed while idle; `push_daily_limit` bounds the Cosmos DB request units of a day (`SEC-86`).

## Export to your own analytics store

Off while `enable_export` is `false`: no export resource exists and the API gets no `AYUMI_EXPORT*` variable (SPEC §11.7, §19.1). With `enable_export = true` the module creates:

- the private container `export` in the storage account of the uploaded images (no second account; the delete lock of the data resource group applies as before), and the account's management policy that deletes every block blob of the container `export` `export_retention_days` days after its last change; the images have no rule;
- the user-assigned managed identity `<project>-<env>-export-id` with the data role of the API at the scope of the one Cosmos DB container (Cosmos DB cannot restrict access by partition), `AcrPull` with `create_registry`, and a custom role `<project>-<env>-export-write` assigned on the `export` container alone whose only data action is `blobs/write`: it can write anywhere in that container, but cannot read, list or delete. It holds no Key Vault role and no role on the image container;
- the Container Apps job `<project>-<env>-export` (name shortened to fit 32 characters) from the API image with the command `node /app/dist/export-worker/index.mjs --once`, a schedule trigger `15 * * * *` (UTC), parallelism 1, no replica retry, a replica timeout of 300 seconds, 0.25 vCPU and 0.5 GiB, that identity and its `AZURE_CLIENT_ID`, with only the variables the worker reads and no secret;
- on the API, `AYUMI_EXPORT=on` and `AYUMI_EXPORT_RETENTION_DAYS`.

The job has no ingress (`SEC-85`) and reads at most `export_read_bytes_per_second` bytes of documents per second on average (409,600 by default). The output `export_store` is the address of the container. Nothing of export is charged while idle except the files and the copies in Cosmos DB (`always_billed`). The files and the way to read them are described in the README at the repository root.

## Spend ceilings (SEC-37)

* Replicas: `max_instances` (default 10).
* Concurrency: `max_request_concurrency` (default 40) requests per replica is the threshold at which another replica starts, not a hard cap per replica. The replica count is the ceiling.
* Cosmos DB serverless has no throughput ceiling that an operator can set, so database spend is bounded only through replicas times concurrency and the per-request storage budget (SPEC §4.4). Create a billing budget alert on the resource group.
* Log Analytics ingestion has no ceiling here.
* The WAF policy (when enabled) limits one client address to `waf_requests_per_minute` (default 240) requests per minute.

## Charged while idle (`always_billed`)

Stored Cosmos DB data and its continuous backup, the uploaded images and, with `enable_export`, the exported files in the storage account, the Log Analytics workspace data, Key Vault operations, the container registry, and, with the edge, the Front Door Standard profile and the WAF policy. The app itself scales to zero. Front Door has no health probe on purpose: a probe would keep a replica running. Amounts for the repository's reference traffic are in the root README.

## Warnings and limits

* The TLS policy of the default host names (Container Apps, and Front Door's `azurefd.net`) is decided by Azure; set `custom_domain` to control it (SEC-41).
* Container Apps offers no setting for a read-only root file system (SEC-65); the image runs as a non-root user.
* Key Vault and Cosmos DB keep public endpoints protected by Entra ID roles only, because Container Apps without a virtual network has no fixed outbound address.
* Front Door access logs are not enabled because they would record client addresses (SEC-47).
* With `deletion_protection = false` there are no delete locks and no purge protection, and `terraform destroy` deletes the database. Purge protection cannot be switched off once on. A destroyed vault stays soft-deleted for its retention period, and its name is reserved meanwhile.
* `admin_allowed_addresses` (SEC-26) is matched against the client address of SEC-36, so it is only as reliable as the first check below; an empty list outside `production` is reported in `warnings`.
* The Front Door rule overwrites `X-Azure-ClientIP` with the socket address of the connection (`{socket_ip}`), because Front Door documents that a client can supply its own client address header.

## Checks before the first production use

Two points could not be verified without a real Azure account. Check both in a non-production environment before a `production` environment goes live.

1. **Client address header.** Send a request through the edge with a forged `X-Azure-ClientIP` header and confirm in the API (for example through the per-address rate limit) that the address it sees is the connection's address, not the forged one. If Front Door does not let the rule set overwrite `X-Azure-ClientIP`, change the rule so that it sets a header of Ayumi's own (for example `X-Ayumi-Client-Address`) to `{socket_ip}` and set `address_header` in `locals.tf` to that header, so that `AYUMI_CLIENT_ADDRESS_HEADER` names a header no client can supply (`SEC-36`).
2. **Container-scoped data role.** Confirm that the API starts and reads and writes data with the custom data role assigned at the scope of the one container. If the Cosmos DB client fails at start-up because it cannot read the account, assign a second role with `readMetadata` alone at the scope of the account; do not widen the item actions.

## Tests

```
export TF_DATA_DIR=<a directory outside the repository>
terraform -chdir=infra/azure init -backend=false -input=false
terraform -chdir=infra/azure test
```

The tests in `tests/` use a mocked `azurerm` provider with `command = plan`: they need no credentials and create nothing. The random provider is real because mocked providers cannot host ephemeral resources; it needs no credentials either.
