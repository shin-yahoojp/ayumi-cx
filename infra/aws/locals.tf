data "aws_caller_identity" "current" {}

locals {
  name_prefix = "${var.project}-${var.env}"
  name_suffix = substr(sha256("${data.aws_caller_identity.current.account_id}/${var.project}/${var.env}"), 0, 8)

  names = {
    bucket          = "${local.name_prefix}-static-${local.name_suffix}"
    uploads_bucket  = "${local.name_prefix}-uploads-${local.name_suffix}"
    table           = "${local.name_prefix}-data"
    function        = "${local.name_prefix}-api"
    role            = "${local.name_prefix}-api"
    log_group       = "/aws/lambda/${local.name_prefix}-api"
    http_api        = "${local.name_prefix}-api"
    distribution    = "${local.name_prefix}-edge"
    origin_access   = "${local.name_prefix}-static"
    redirects       = "${local.name_prefix}-redirects"
    web_acl         = "${local.name_prefix}-edge"
    cache_static    = "${local.name_prefix}-static"
    headers_base    = "${local.name_prefix}-headers-base"
    headers_admin   = "${local.name_prefix}-headers-console"
    headers_files   = "${local.name_prefix}-headers-client"
    headers_uploads = "${local.name_prefix}-headers-uploads"
    origin_api      = "${local.name_prefix}-api-origin"
    push_function   = "${local.name_prefix}-push"
    push_role       = "${local.name_prefix}-push"
    push_log_group  = "/aws/lambda/${local.name_prefix}-push"
    push_scheduler  = "${local.name_prefix}-push-tick"
    push_schedule   = "${local.name_prefix}-push"
  }

  tags = merge(var.labels, {
    Application = "ayumi"
    Project     = var.project
    Environment = var.env
    EnvKind     = var.env_kind
    ManagedBy   = "terraform"
  })

  secret_versions = merge(
    { token = 1, identity = 1, edge = 1, admin_password = 1, recovery_password = 1, oidc_client_secret = 1 },
    var.secret_versions
  )

  secrets_prefix = "/${var.project}/${var.env}"

  secret_names = {
    master          = "master-secret"
    token           = "token-secret"
    identity        = "identity-secret"
    edge            = "edge-secret"
    bootstrap_admin = "bootstrap-admin-password-hash"
    recovery        = "recovery-password-hash"
    oidc_client     = "oidc-client-secret"
  }

  has_bootstrap_admin = var.admin_email != ""
  has_recovery_owner  = var.recovery_owner_email != ""
  has_single_sign_on  = var.oidc_issuer != ""
  has_custom_domain   = var.custom_domain != ""
  waf_enabled         = var.waf_policy_id != "" || (var.enable_waf != null ? var.enable_waf : var.env_kind == "production")
  waf_owned           = local.waf_enabled && var.waf_policy_id == ""
  has_push_identity   = var.push_fcm_project_id != ""
  has_push            = local.has_push_identity && var.push_wif_audience != ""

  # The API reads every name in one GetParameters call, which IAM refuses as a whole when one name is not allowed, so the optional parameters are allowed even when they do not exist.
  secret_parameter_arns = [
    for name in values(local.secret_names) :
    "arn:aws:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter${local.secrets_prefix}/${name}"
  ]

  edge_header_name       = "X-Ayumi-Edge-Auth"
  client_address_header  = "CloudFront-Viewer-Address"
  edge_version           = local.secret_versions["edge"]
  edge_current_is_slot_a = local.edge_version % 2 == 1
  edge_secret_current    = base64encode(local.edge_current_is_slot_a ? random_password.edge_slot_a.result : random_password.edge_slot_b.result)
  edge_secret_other      = base64encode(local.edge_current_is_slot_a ? random_password.edge_slot_b.result : random_password.edge_slot_a.result)
  edge_secret_parameter  = "${local.edge_secret_current},${local.edge_secret_other}"
  secrets_revision = join(".", concat(
    [for name in sort(keys(local.secret_versions)) : "${name}${local.secret_versions[name]}"],
    [
      "token_parameter${aws_ssm_parameter.token_secret.version}",
      "identity_parameter${aws_ssm_parameter.identity_secret.version}",
    ],
  ))
  public_host               = local.has_custom_domain ? var.custom_domain : aws_cloudfront_distribution.edge.domain_name
  public_url                = "https://${local.public_host}"
  api_origin_domain         = trimprefix(aws_apigatewayv2_api.http.api_endpoint, "https://")
  lambda_manifest_path      = "/var/task/ayumi-manifest.json"
  lambda_handler            = "index.handler"
  lambda_runtime            = "nodejs24.x"
  lambda_timeout_seconds    = 15
  lambda_zip_path           = "${path.module}/.build/api.zip"
  noncurrent_retention_days = 90

  client_key_variables = {
    for platform, key in var.client_keys : "AYUMI_CLIENT_KEY_${upper(platform)}" => key
  }

  api_environment = merge(
    local.email_env,
    local.export_api_environment,
    {
      AYUMI_ENV                     = var.env
      AYUMI_ENV_KIND                = var.env_kind
      AYUMI_CLOUD                   = "aws"
      AYUMI_REGION                  = var.region
      AYUMI_PUBLIC_URL              = local.public_url
      AYUMI_STORAGE                 = "dynamodb"
      AYUMI_DYNAMODB_TABLE          = aws_dynamodb_table.data.name
      AYUMI_ALLOWED_ORIGINS         = join(",", var.allowed_origins)
      AYUMI_ADMIN_ALLOWED_ADDRESSES = join(",", var.admin_allowed_addresses)
      AYUMI_IDENTITY_VERIFICATION   = var.identity_verification
      AYUMI_EDGE                    = "required"
      AYUMI_CLIENT_ADDRESS_HEADER   = local.client_address_header
      AYUMI_SECRETS_PROVIDER        = "aws-ssm"
      AYUMI_SECRETS_PREFIX          = local.secrets_prefix
      AYUMI_MFA                     = var.mfa
      AYUMI_PUBLISH_APPROVAL        = var.publish_approval
      AYUMI_TIMEZONE                = var.timezone
      AYUMI_EVENT_RETENTION_DAYS    = tostring(var.event_retention_days)
      AYUMI_PROFILE_RETENTION_DAYS  = tostring(var.profile_retention_days)
      AYUMI_COUNTER_SHARDS          = tostring(var.counter_shards)
      AYUMI_LIVE_FEED               = var.live_feed
      AYUMI_PII_KEYS                = join(",", var.pii_keys)
      AYUMI_PII_PLAIN_KEYS          = join(",", var.pii_plain_keys)
      AYUMI_URL_QUERY_ALLOWLIST     = join(",", var.url_query_allowlist)
      AYUMI_URL_PATH_REDACT         = join(",", var.url_path_redact)
      AYUMI_ASSET_ORIGINS           = join(",", var.asset_origins)
      AYUMI_LINK_SCHEMES            = join(",", var.link_schemes)
      AYUMI_WEB_MANIFEST            = local.lambda_manifest_path
      AYUMI_OBJECT_STORAGE          = "s3"
      AYUMI_S3_BUCKET               = aws_s3_bucket.uploads.id
      AYUMI_IMAGE_TOTAL_MB          = tostring(var.uploaded_image_total_mb)
      AYUMI_PASSWORD_SIGN_IN        = var.password_sign_in
      SECRETS_REVISION              = local.secrets_revision
    },
    local.client_key_variables,
    local.has_bootstrap_admin ? { AYUMI_BOOTSTRAP_ADMIN_EMAIL = var.admin_email } : {},
    local.has_recovery_owner ? { AYUMI_RECOVERY_OWNER_EMAIL = var.recovery_owner_email } : {},
    local.has_single_sign_on ? {
      AYUMI_OIDC_ISSUER          = var.oidc_issuer
      AYUMI_OIDC_CLIENT_ID       = var.oidc_client_id
      AYUMI_OIDC_ALLOWED_DOMAINS = join(",", var.oidc_allowed_domains)
    } : {},
    local.has_push ? local.push_environment : {},
  )

  push_environment = merge(
    {
      AYUMI_PUSH_FCM_PROJECT_ID = var.push_fcm_project_id
      AYUMI_PUSH_CREDENTIALS    = "aws"
      AYUMI_PUSH_WIF_AUDIENCE   = var.push_wif_audience
      AYUMI_PUSH_MAX_DEVICES    = tostring(var.push_max_devices)
      AYUMI_PUSH_DAILY_LIMIT    = tostring(var.push_daily_limit)
      AYUMI_PUSH_TICK_MINUTES   = tostring(var.push_tick_minutes)
      AYUMI_PUSH_CONCURRENCY    = tostring(var.push_concurrency)
    },
    var.push_wif_service_account == "" ? {} : { AYUMI_PUSH_WIF_SERVICE_ACCOUNT = var.push_wif_service_account },
  )

  push_worker_environment = { for name, value in local.api_environment : name => value if name != "AYUMI_WEB_MANIFEST" }
  push_zip_path           = "${path.module}/.build/push.zip"
  push_timeout_seconds    = 120
  push_memory_mb          = 512
  push_tick_input         = jsonencode({ ayumi = "push-tick" })
  push_schedule           = var.push_tick_minutes == 1 ? "rate(1 minute)" : "rate(${var.push_tick_minutes} minutes)"
  push_role_session_arn   = "arn:aws:sts::${data.aws_caller_identity.current.account_id}:assumed-role/${local.names.push_role}"
  push_project_number     = var.push_wif_audience == "" ? "<project-number>" : regex("/projects/([0-9]+)/", var.push_wif_audience)[0]
  push_pool               = var.push_wif_audience == "" ? "<pool>" : regex("/workloadIdentityPools/([a-z0-9-]+)/", var.push_wif_audience)[0]
  push_google_member      = "principalSet://iam.googleapis.com/projects/${local.push_project_number}/locations/global/workloadIdentityPools/${local.push_pool}/attribute.aws_role/${local.push_role_session_arn}"

  manifest          = jsondecode(file("${var.static_dir}/ayumi-manifest.json"))
  manifest_current  = try(local.manifest.files[local.manifest.current], null)
  snippet_file      = try(local.manifest_current.file, "")
  snippet_integrity = try(local.manifest_current.integrity, "")

  static_files = fileset(var.static_dir, "**")

  content_types = {
    html        = "text/html; charset=utf-8"
    js          = "text/javascript; charset=utf-8"
    mjs         = "text/javascript; charset=utf-8"
    css         = "text/css; charset=utf-8"
    json        = "application/json"
    map         = "application/json"
    webmanifest = "application/manifest+json"
    svg         = "image/svg+xml"
    png         = "image/png"
    jpg         = "image/jpeg"
    jpeg        = "image/jpeg"
    gif         = "image/gif"
    webp        = "image/webp"
    avif        = "image/avif"
    ico         = "image/x-icon"
    woff        = "font/woff"
    woff2       = "font/woff2"
    txt         = "text/plain; charset=utf-8"
  }

  cache_immutable  = "public, max-age=31536000, immutable"
  cache_hourly     = "public, max-age=3600"
  cache_revalidate = "no-cache"

  static_cache_control = {
    for file in local.static_files : file => (
      can(regex("^ayumi-[0-9][^/]*\\.js$", file)) ? local.cache_immutable :
      file == "ayumi.js" ? local.cache_hourly :
      startswith(file, "admin/assets/") ? local.cache_immutable :
      local.cache_revalidate
    )
  }

  static_content_type = {
    for file in local.static_files : file => lookup(
      local.content_types,
      lower(element(reverse(split(".", basename(file))), 0)),
      "application/octet-stream"
    )
  }

  console_policy = join("; ", [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "style-src-attr 'none'",
    join(" ", concat(["img-src 'self' data:"], var.asset_origins)),
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src 'self' about:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ])

  uploaded_image_policy = "default-src 'none'; frame-ancestors 'none'; sandbox"

  forwarded_request_headers = [
    "Authorization",
    "Origin",
    "Sec-Fetch-Site",
    "Access-Control-Request-Headers",
    "Access-Control-Request-Method",
    "X-Ayumi-Csrf",
    "X-Ayumi-Background",
    local.client_address_header,
  ]
}
