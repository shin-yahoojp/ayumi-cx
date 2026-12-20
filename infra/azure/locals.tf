data "azurerm_client_config" "current" {}

locals {
  prefix       = "${var.project}-${var.env}"
  env_compact  = replace(var.env, "-", "")
  name_compact = "${var.project}${local.env_compact}"
  suffix       = substr(sha256("${var.subscription_id}/${var.project}/${var.env}"), 0, 8)

  names = {
    resource_group    = "${local.prefix}-rg"
    data_group        = "${local.prefix}-data-rg"
    identity          = "${local.prefix}-id"
    log_workspace     = "${local.prefix}-logs"
    app_environment   = "${local.prefix}-cae"
    app               = "${local.prefix}-api"
    key_vault         = "${substr(local.name_compact, 0, 15)}${local.suffix}"
    cosmos_account    = "${local.prefix}-cosmos-${local.suffix}"
    cosmos_database   = local.prefix
    cosmos_container  = "${local.prefix}-data"
    registry          = "${local.name_compact}${local.suffix}"
    image_repository  = "${local.prefix}-api"
    front_door        = "${local.prefix}-fd"
    edge_endpoint     = "${local.prefix}-edge-${local.suffix}"
    waf_policy        = "${local.name_compact}waf"
    uploads_account   = "${substr(local.name_compact, 0, 15)}${local.suffix}"
    uploads_container = "uploads"
    push_identity     = "${local.prefix}-push-id"
    push_job          = "${local.prefix}-push"
  }

  tags = merge(var.labels, {
    application = "ayumi"
    project     = var.project
    environment = var.env
    env-kind    = var.env_kind
    managed-by  = "terraform"
  })

  secret_versions = {
    for name in ["token", "identity", "edge", "admin_password", "recovery_password", "oidc_client_secret"] :
    name => lookup(var.secret_versions, name, 1)
  }

  secrets_revision = join(".", [for name in sort(keys(local.secret_versions)) : "${name}${local.secret_versions[name]}"])

  edge_enabled        = var.enable_edge
  waf_enabled         = var.enable_edge && (var.waf_policy_id != "" || (var.enable_waf != null ? var.enable_waf : var.env_kind == "production"))
  waf_owned           = local.waf_enabled && var.waf_policy_id == ""
  has_recovery        = var.recovery_owner_email != ""
  has_single_sign_on  = var.oidc_issuer != ""
  has_bootstrap_admin = var.admin_email != ""
  has_push_identity   = var.push_fcm_project_id != ""
  has_push            = local.has_push_identity && var.push_wif_audience != ""
  api_port            = 8787
  health_path         = "/v1/health"
  edge_header         = "X-Ayumi-Edge-Auth"
  address_header      = "X-Azure-ClientIP"

  edge_secret_current_version  = local.secret_versions["edge"]
  edge_secret_previous_version = max(local.secret_versions["edge"] - 1, 1)
  edge_secret_versions         = local.edge_enabled ? toset([for version in distinct([local.edge_secret_previous_version, local.edge_secret_current_version]) : tostring(version)]) : toset([])
  has_edge_previous            = local.edge_secret_current_version > 1
  edge_secret_current          = local.edge_enabled ? random_bytes.edge[tostring(local.edge_secret_current_version)].base64 : ""
  edge_secret_previous         = local.edge_enabled && local.has_edge_previous ? random_bytes.edge[tostring(local.edge_secret_previous_version)].base64 : ""
  edge_secret_for_api          = local.has_edge_previous ? "${local.edge_secret_current},${local.edge_secret_previous}" : local.edge_secret_current

  keyvault_ready_delay = "90s"

  registry_server = var.create_registry ? azurerm_container_registry.api[0].login_server : ""
  api_image = var.api_image != "" ? var.api_image : (
    var.create_registry && var.api_image_tag != "" ? "${local.registry_server}/${local.names.image_repository}:${var.api_image_tag}" : ""
  )
  explicit_image_host   = var.api_image == "" ? "" : split("/", var.api_image)[0]
  image_uses_acr        = endswith(local.explicit_image_host, ".azurecr.io")
  app_registry_servers  = var.api_image != "" ? (local.image_uses_acr ? [local.explicit_image_host] : []) : (var.create_registry ? [local.registry_server] : [])
  image_repository_name = var.create_registry ? "${local.registry_server}/${local.names.image_repository}" : ""

  app_public_host = "${local.names.app}.${azurerm_container_app_environment.main.default_domain}"
  public_url = (
    var.custom_domain != "" ? "https://${var.custom_domain}" :
    local.edge_enabled ? "https://${azurerm_cdn_frontdoor_endpoint.edge[0].host_name}" :
    "https://${local.app_public_host}"
  )

  cpu_cores = var.memory_mb / 2048

  cosmos_container_scope = "${azurerm_cosmosdb_account.main.id}/dbs/${azurerm_cosmosdb_sql_database.main.name}/colls/${azurerm_cosmosdb_sql_container.main.name}"

  manifest         = jsondecode(file("${var.static_dir}/ayumi-manifest.json"))
  manifest_current = local.manifest.current
  manifest_file    = local.manifest.files[local.manifest_current]

  api_secret_names = merge(
    {
      "master-secret"   = azurerm_key_vault_secret.master
      "token-secret"    = azurerm_key_vault_secret.token
      "identity-secret" = azurerm_key_vault_secret.identity
    },
    local.has_bootstrap_admin ? { "bootstrap-password" = azurerm_key_vault_secret.admin_password[0] } : {},
    local.edge_enabled ? { "edge-secret" = azurerm_key_vault_secret.edge[0] } : {},
    local.has_recovery ? { "recovery-password" = azurerm_key_vault_secret.recovery_password[0] } : {},
    local.has_single_sign_on ? { "oidc-client-secret" = azurerm_key_vault_secret.oidc_client_secret[0] } : {},
  )

  api_secret_env = merge(
    {
      AYUMI_MASTER_SECRET   = "master-secret"
      AYUMI_TOKEN_SECRET    = "token-secret"
      AYUMI_IDENTITY_SECRET = "identity-secret"
    },
    local.has_bootstrap_admin ? { AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH = "bootstrap-password" } : {},
    local.edge_enabled ? { AYUMI_EDGE_SECRET = "edge-secret" } : {},
    local.has_recovery ? { AYUMI_RECOVERY_PASSWORD_HASH = "recovery-password" } : {},
    local.has_single_sign_on ? { AYUMI_OIDC_CLIENT_SECRET = "oidc-client-secret" } : {},
  )

  list_env = {
    AYUMI_ALLOWED_ORIGINS         = var.allowed_origins
    AYUMI_ADMIN_ALLOWED_ADDRESSES = var.admin_allowed_addresses
    AYUMI_ASSET_ORIGINS           = var.asset_origins
    AYUMI_LINK_SCHEMES            = var.link_schemes
    AYUMI_PII_KEYS                = var.pii_keys
    AYUMI_PII_PLAIN_KEYS          = var.pii_plain_keys
    AYUMI_URL_QUERY_ALLOWLIST     = var.url_query_allowlist
    AYUMI_URL_PATH_REDACT         = var.url_path_redact
  }

  api_plain_env = merge(
    local.email_env,
    local.export_api_env,
    {
      PORT                         = tostring(local.api_port)
      AYUMI_ENV                    = var.env
      AYUMI_ENV_KIND               = var.env_kind
      AYUMI_CLOUD                  = "azure"
      AYUMI_REGION                 = var.region
      AYUMI_PUBLIC_URL             = local.public_url
      AYUMI_STORAGE                = "cosmosdb"
      AYUMI_COSMOS_ENDPOINT        = azurerm_cosmosdb_account.main.endpoint
      AYUMI_COSMOS_DATABASE        = azurerm_cosmosdb_sql_database.main.name
      AYUMI_COSMOS_CONTAINER       = azurerm_cosmosdb_sql_container.main.name
      AYUMI_IDENTITY_VERIFICATION  = var.identity_verification
      AYUMI_EDGE                   = local.edge_enabled ? "required" : "none"
      AYUMI_TRUSTED_PROXY_HOPS     = local.edge_enabled ? "0" : "1"
      AYUMI_MFA                    = var.mfa
      AYUMI_PUBLISH_APPROVAL       = var.publish_approval
      AYUMI_TIMEZONE               = var.timezone
      AYUMI_EVENT_RETENTION_DAYS   = tostring(var.event_retention_days)
      AYUMI_PROFILE_RETENTION_DAYS = tostring(var.profile_retention_days)
      AYUMI_COUNTER_SHARDS         = tostring(var.counter_shards)
      AYUMI_LIVE_FEED              = var.live_feed
      AYUMI_ALLOW_HTTP_LINKS       = "false"
      AYUMI_OBJECT_STORAGE         = "azure-blob"
      AYUMI_BLOB_ENDPOINT          = azurerm_storage_account.uploads.primary_blob_endpoint
      AYUMI_BLOB_CONTAINER         = azurerm_storage_container.uploads.name
      AYUMI_IMAGE_TOTAL_MB         = tostring(var.uploaded_image_total_mb)
      AYUMI_PASSWORD_SIGN_IN       = var.password_sign_in
    },
    local.edge_enabled ? { AYUMI_CLIENT_ADDRESS_HEADER = local.address_header } : {},
    local.has_bootstrap_admin ? { AYUMI_BOOTSTRAP_ADMIN_EMAIL = var.admin_email } : {},
    local.has_recovery ? { AYUMI_RECOVERY_OWNER_EMAIL = var.recovery_owner_email } : {},
    local.has_single_sign_on ? {
      AYUMI_OIDC_ISSUER          = var.oidc_issuer
      AYUMI_OIDC_CLIENT_ID       = var.oidc_client_id
      AYUMI_OIDC_ALLOWED_DOMAINS = join(",", var.oidc_allowed_domains)
    } : {},
    { for platform, key in var.client_keys : "AYUMI_CLIENT_KEY_${upper(platform)}" => key },
    { for name, values in local.list_env : name => join(",", values) },
    local.has_push ? local.push_env : {},
  )

  push_env = merge(
    {
      AYUMI_PUSH_FCM_PROJECT_ID       = var.push_fcm_project_id
      AYUMI_PUSH_CREDENTIALS          = "azure"
      AYUMI_PUSH_WIF_AUDIENCE         = var.push_wif_audience
      AYUMI_PUSH_AZURE_TOKEN_AUDIENCE = var.push_azure_token_audience
      AYUMI_PUSH_MAX_DEVICES          = tostring(var.push_max_devices)
      AYUMI_PUSH_DAILY_LIMIT          = tostring(var.push_daily_limit)
      AYUMI_PUSH_TICK_MINUTES         = tostring(var.push_tick_minutes)
      AYUMI_PUSH_CONCURRENCY          = tostring(var.push_concurrency)
    },
    var.push_wif_service_account == "" ? {} : { AYUMI_PUSH_WIF_SERVICE_ACCOUNT = var.push_wif_service_account },
  )

  push_worker_env     = { for name, value in local.api_plain_env : name => value if name != "PORT" }
  push_schedule       = "*/${var.push_tick_minutes} * * * *"
  push_cpu_cores      = 0.25
  push_memory         = "0.5Gi"
  push_timeout        = 300
  push_command        = ["node", "dist/push-worker/index.mjs", "--once"]
  push_project_number = var.push_wif_audience == "" ? "<project-number>" : regex("/projects/([0-9]+)/", var.push_wif_audience)[0]
  push_pool           = var.push_wif_audience == "" ? "<pool>" : regex("/workloadIdentityPools/([a-z0-9-]+)/", var.push_wif_audience)[0]
}
