data "google_project" "this" {
  project_id = var.gcp_project_id
}

locals {
  prefix = "${var.project}-${var.env}"

  waf_enabled = var.enable_edge && (var.waf_policy_id != "" || (var.enable_waf != null ? var.enable_waf : var.env_kind == "production"))
  waf_owned   = local.waf_enabled && var.waf_policy_id == ""
  waf_policy  = local.waf_owned ? google_compute_security_policy.edge[0].id : (local.waf_enabled ? var.waf_policy_id : null)
  suffix      = substr(sha256("${var.gcp_project_id}/${var.project}/${var.env}"), 0, 8)

  names = {
    service         = "${local.prefix}-api"
    database        = "${local.prefix}-db"
    registry        = "${local.prefix}-images-${local.suffix}"
    uploads         = "${local.prefix}-uploads-${local.suffix}"
    service_account = length("${local.prefix}-api") <= 30 ? "${local.prefix}-api" : "${substr(local.prefix, 0, 17)}-${substr(local.suffix, 0, 4)}-api"
    log_bucket      = "${local.prefix}-logs"
    log_sink        = "${local.prefix}-api-logs"
    log_exclusion   = "${local.prefix}-api-request-logs"
    edge_address    = "${local.prefix}-edge-ip"
    edge_neg        = "${local.prefix}-api-neg"
    edge_api        = "${local.prefix}-edge-api"
    edge_static     = "${local.prefix}-edge-static"
    edge_url_map    = "${local.prefix}-edge"
    edge_redirect   = "${local.prefix}-edge-redirect"
    edge_cert       = "${local.prefix}-edge-cert-"
    edge_tls_policy = "${local.prefix}-edge-tls"
    edge_https      = "${local.prefix}-edge-https"
    edge_http       = "${local.prefix}-edge-http"
    edge_https_fr   = "${local.prefix}-edge-https-fr"
    edge_http_fr    = "${local.prefix}-edge-http-fr"
    edge_waf        = "${local.prefix}-edge-waf"
    push_service    = "${local.prefix}-push"
    push_job        = "${local.prefix}-push"
    push_account    = length("${local.prefix}-push") <= 30 ? "${local.prefix}-push" : "${substr(local.prefix, 0, 15)}-${substr(local.suffix, 0, 4)}-push"
    push_scheduler  = length("${local.prefix}-push-tick") <= 30 ? "${local.prefix}-push-tick" : "${substr(local.prefix, 0, 15)}-${substr(local.suffix, 0, 4)}-push-tick"
  }

  secret_ids = {
    master            = "${local.prefix}-master-secret"
    token             = "${local.prefix}-token-secret"
    identity          = "${local.prefix}-identity-secret"
    edge              = "${local.prefix}-edge-secret"
    admin_password    = "${local.prefix}-admin-password-hash"
    recovery_password = "${local.prefix}-recovery-password-hash"
    oidc_client       = "${local.prefix}-oidc-client-secret"
  }

  bootstrap_requested = var.admin_email != ""
  recovery_requested  = var.recovery_owner_email != ""
  single_sign_on      = var.oidc_issuer != ""
  has_push            = var.push_fcm_project_id != ""

  secrets = merge(
    {
      master   = local.secret_ids.master
      token    = local.secret_ids.token
      identity = local.secret_ids.identity
    },
    local.bootstrap_requested ? { admin_password = local.secret_ids.admin_password } : {},
    var.enable_edge ? { edge = local.secret_ids.edge } : {},
    local.recovery_requested ? { recovery_password = local.secret_ids.recovery_password } : {},
    local.single_sign_on ? { oidc_client = local.secret_ids.oidc_client } : {},
  )

  secret_versions = merge(
    { token = 1, identity = 1, edge = 1, admin_password = 1, recovery_password = 1, oidc_client_secret = 1 },
    var.secret_versions,
  )

  edge_generations = var.enable_edge ? toset(compact([
    tostring(local.secret_versions.edge),
    local.secret_versions.edge > 1 ? tostring(local.secret_versions.edge - 1) : "",
  ])) : toset([])

  labels = merge(var.labels, {
    application = "ayumi"
    project     = var.project
    env         = var.env
    env-kind    = var.env_kind
    managed-by  = "terraform"
  })

  firestore_collection  = "ayumi"
  container_port        = 8080
  cpu_limit             = "1"
  request_timeout       = "60s"
  health_path           = "/v1/health"
  edge_header_name      = "X-Ayumi-Edge-Auth"
  client_address_header = "X-Ayumi-Client-Address"
  registry_keep_count   = 10
  registry_expire_after = "7776000s"
  api_log_filter = (local.has_push ?
    "resource.type=\"cloud_run_revision\" AND (resource.labels.service_name=\"${local.names.service}\" OR resource.labels.service_name=\"${local.names.push_service}\")" :
    "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${local.names.service}\""
  )
  push_cpu_limit       = "0.5"
  push_memory          = "512Mi"
  push_request_timeout = "120s"
  push_deadline        = "150s"
  push_tick_path       = "/tick"
  push_schedule        = "*/${var.push_tick_minutes} * * * *"

  project_number = data.google_project.this.number

  run_default_url = "https://${local.names.service}-${local.project_number}.${var.region}.run.app"
  public_url      = var.custom_domain != "" ? "https://${var.custom_domain}" : local.run_default_url

  image_repository = var.create_registry ? "${var.region}-docker.pkg.dev/${var.gcp_project_id}/${local.names.registry}/api" : null
  image = (
    var.api_image != "" ? var.api_image :
    (var.create_registry && var.api_image_tag != "" ? "${local.image_repository}:${var.api_image_tag}" : "")
  )

  manifest_path    = "${var.static_dir}/ayumi-manifest.json"
  manifest         = jsondecode(file(local.manifest_path))
  manifest_current = try(local.manifest.files[local.manifest.current], null)

  edge_secret_current  = var.enable_edge ? random_bytes.edge[tostring(local.secret_versions.edge)].base64 : null
  edge_secret_previous = var.enable_edge && local.secret_versions.edge > 1 ? random_bytes.edge[tostring(local.secret_versions.edge - 1)].base64 : null
  edge_secret_value = var.enable_edge ? (
    local.edge_secret_previous == null ? local.edge_secret_current : "${local.edge_secret_current},${local.edge_secret_previous}"
  ) : null

  plain_env = merge(
    local.email_env,
    local.export_api_env,
    {
      AYUMI_ENV                     = var.env
      AYUMI_ENV_KIND                = var.env_kind
      AYUMI_CLOUD                   = "gcp"
      AYUMI_REGION                  = var.region
      AYUMI_PUBLIC_URL              = local.public_url
      AYUMI_STORAGE                 = "firestore"
      AYUMI_FIRESTORE_DATABASE      = local.names.database
      AYUMI_FIRESTORE_COLLECTION    = local.firestore_collection
      AYUMI_IDENTITY_VERIFICATION   = var.identity_verification
      AYUMI_EDGE                    = var.enable_edge ? "required" : "none"
      AYUMI_MFA                     = var.mfa
      AYUMI_PUBLISH_APPROVAL        = var.publish_approval
      AYUMI_TIMEZONE                = var.timezone
      AYUMI_EVENT_RETENTION_DAYS    = tostring(var.event_retention_days)
      AYUMI_PROFILE_RETENTION_DAYS  = tostring(var.profile_retention_days)
      AYUMI_COUNTER_SHARDS          = tostring(var.counter_shards)
      AYUMI_LIVE_FEED               = var.live_feed
      AYUMI_LOG_LEVEL               = "info"
      AYUMI_ALLOWED_ORIGINS         = join(",", var.allowed_origins)
      AYUMI_ADMIN_ALLOWED_ADDRESSES = join(",", var.admin_allowed_addresses)
      AYUMI_ASSET_ORIGINS           = join(",", var.asset_origins)
      AYUMI_LINK_SCHEMES            = join(",", var.link_schemes)
      AYUMI_PII_KEYS                = join(",", var.pii_keys)
      AYUMI_PII_PLAIN_KEYS          = join(",", var.pii_plain_keys)
      AYUMI_URL_QUERY_ALLOWLIST     = join(",", var.url_query_allowlist)
      AYUMI_URL_PATH_REDACT         = join(",", var.url_path_redact)
      AYUMI_OBJECT_STORAGE          = "gcs"
      AYUMI_GCS_BUCKET              = local.names.uploads
      AYUMI_IMAGE_TOTAL_MB          = tostring(var.uploaded_image_total_mb)
      AYUMI_PASSWORD_SIGN_IN        = var.password_sign_in
      SECRETS_REVISION              = local.secrets_revision
    },
    var.enable_edge ? { AYUMI_CLIENT_ADDRESS_HEADER = local.client_address_header } : { AYUMI_TRUSTED_PROXY_HOPS = "1" },
    { for platform, key in var.client_keys : "AYUMI_CLIENT_KEY_${upper(platform)}" => key },
    local.bootstrap_requested ? { AYUMI_BOOTSTRAP_ADMIN_EMAIL = var.admin_email } : {},
    local.recovery_requested ? { AYUMI_RECOVERY_OWNER_EMAIL = var.recovery_owner_email } : {},
    local.single_sign_on ? {
      AYUMI_OIDC_ISSUER          = var.oidc_issuer
      AYUMI_OIDC_CLIENT_ID       = var.oidc_client_id
      AYUMI_OIDC_ALLOWED_DOMAINS = join(",", var.oidc_allowed_domains)
    } : {},
    local.has_push ? {
      AYUMI_PUSH_FCM_PROJECT_ID = var.push_fcm_project_id
      AYUMI_PUSH_CREDENTIALS    = "gcp"
      AYUMI_PUSH_MAX_DEVICES    = tostring(var.push_max_devices)
      AYUMI_PUSH_DAILY_LIMIT    = tostring(var.push_daily_limit)
      AYUMI_PUSH_TICK_MINUTES   = tostring(var.push_tick_minutes)
      AYUMI_PUSH_CONCURRENCY    = tostring(var.push_concurrency)
    } : {},
  )

  secret_env = merge(
    {
      AYUMI_MASTER_SECRET   = "master"
      AYUMI_TOKEN_SECRET    = "token"
      AYUMI_IDENTITY_SECRET = "identity"
    },
    local.bootstrap_requested ? { AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH = "admin_password" } : {},
    var.enable_edge ? { AYUMI_EDGE_SECRET = "edge" } : {},
    local.recovery_requested ? { AYUMI_RECOVERY_PASSWORD_HASH = "recovery_password" } : {},
    local.single_sign_on ? { AYUMI_OIDC_CLIENT_SECRET = "oidc_client" } : {},
  )

  secrets_revision = join("-", [
    "t${local.secret_versions.token}",
    "i${local.secret_versions.identity}",
    "e${local.secret_versions.edge}",
    "a${local.secret_versions.admin_password}",
    "r${local.secret_versions.recovery_password}",
    "o${local.secret_versions.oidc_client_secret}",
  ])

  always_billed = concat(
    [
      "Secret Manager (${join(", ", [for key in sort(keys(local.secrets)) : local.secrets[key]])}): every active secret version is billed per month while it exists.",
      "Firestore database ${local.names.database}: stored documents, index entries and the point-in-time-recovery history are billed by size while they exist.",
      "Cloud Logging bucket ${local.names.log_bucket}: stored logs beyond the free allotment are billed by size until the retention period ends.",
      "Cloud Storage bucket ${local.names.uploads}: stored uploaded images are billed by size while they exist.",
    ],
    local.has_export ? ["Cloud Storage bucket ${local.export_names.bucket}: exported files are billed by size until they expire after ${var.export_retention_days} days, and the database keeps the copies of the last three days."] : [],
    var.create_registry ? ["Artifact Registry repository ${local.names.registry}: stored image layers are billed by size."] : [],
    var.enable_edge ? [
      "Global external Application Load Balancer (forwarding rules ${local.names.edge_https_fr} and ${local.names.edge_http_fr}): charged by the hour while it exists, with or without traffic.",
    ] : [],
    local.waf_owned ? ["Cloud Armor policy ${local.names.edge_waf}: the policy and its rules are billed per month with or without traffic."] : [],
  )

  warnings = concat(
    [
      "Firestore has no operator-set throughput ceiling (SEC-37): database spend is bounded only by max_instances (${var.max_instances}) times max_request_concurrency (${var.max_request_concurrency}) and the per-request storage budget of the API. Set a billing budget alert on project ${var.gcp_project_id}; this stack cannot create one.",
    ],
    var.enable_edge ? [] : [
      "No edge: the Cloud Run service is public under its default run.app host name. Google decides the TLS policy of that host name (SEC-41), no web application firewall is possible and client addresses come from X-Forwarded-For (AYUMI_TRUSTED_PROXY_HOPS=1).",
      "No edge: every display of an uploaded image is a request to the Cloud Run service.",
    ],
    var.enable_edge && !local.waf_enabled ? [
      "Cloud Armor is off: the only per-client limit is the in-memory limiter of each instance; set enable_waf = true for a rate limit at the edge.",
    ] : [],
    var.waf_policy_id == "" ? [] : [
      "SEC-49: the Cloud Armor policy in waf_policy_id is managed outside this module; the limit per client depends on its rules, and waf_requests_per_minute is not used.",
    ],
    var.enable_edge ? [
      "The edge secret is part of the load balancer configuration and therefore of the Terraform state: handle the state as a secret.",
      "The managed certificate for ${var.custom_domain} becomes active only after the DNS record of the dns_records output exists; HTTPS fails until then.",
    ] : [],
    length(var.admin_allowed_addresses) > 0 ? [] : [
      "SEC-26: admin_allowed_addresses is empty, so the admin API, sign-in included, accepts requests from every address; list the networks the console is used from to restrict it.",
    ],
    var.deletion_protection ? [] : [
      "deletion_protection is false: the database, the service, the secrets and the uploaded images can be deleted by one apply.",
    ],
    var.env_kind == "production" && !var.enable_edge ? [
      "A production environment without an edge has no cache, no custom domain and no Cloud Armor option.",
    ] : [],
    local.has_push ? [
      "PRIV-01: push notifications are on; the push worker sends device tokens, notification texts, open tokens and links to fcm.googleapis.com. Grant its service account (push_worker_identity) the send role on the Firebase project (README).",
      "SEC-86: the push worker examines at most ${var.push_daily_limit} devices per day (push_daily_limit); every device examined is a Firestore read.",
    ] : [],
    local.has_export ? [
      "PRIV-16: the exported files are personal data under a pseudonym; whoever can read ${local.export_names.bucket} can follow one person across the files. Grant read access only to the people and roles that analyse the data.",
      "PRIV-07: an exported file stays up to ${var.export_retention_days} days (export_retention_days) plus the delay of the lifecycle rule; erasing a profile does not rewrite a file already written, it adds an erasure record under v1/erasures/.",
      "SEC-87: the export worker reads no secret and holds roles/storage.objectUser on the export bucket alone, which also reads, lists and deletes there; on Firestore it holds the same role as the other workers, because Firestore cannot restrict access by partition. It writes to the bucket by name without checking its project, so delete the bucket only by switching export off. The module sets no minimum TLS version for Cloud Storage.",
      "Cloud Scheduler: export adds one more scheduler job to those of push and e-mail; its cost is in the root README.",
      "SEC-37: Firestore has no ceiling that the operator sets; the export worker reads at most ${local.export_read_bytes_per_second} bytes of documents per second.",
    ] : [],
  )
}

locals {
  secret_version_numbers = merge(
    {
      master   = google_secret_manager_secret_version.master.version
      token    = data.google_secret_manager_secret_version.rotatable["token"].version
      identity = data.google_secret_manager_secret_version.rotatable["identity"].version
    },
    local.bootstrap_requested ? { admin_password = google_secret_manager_secret_version.admin_password[0].version } : {},
    var.enable_edge ? { edge = google_secret_manager_secret_version.edge[0].version } : {},
    local.recovery_requested ? { recovery_password = google_secret_manager_secret_version.recovery_password[0].version } : {},
    local.single_sign_on ? { oidc_client = google_secret_manager_secret_version.oidc_client_secret[0].version } : {},
  )
}
