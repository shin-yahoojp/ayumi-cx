variable "subscription_id" {
  description = "Azure subscription that holds the environment. Also feeds the hashed suffix of globally unique names."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", var.subscription_id))
    error_message = "subscription_id must be a lower-case GUID."
  }
}

variable "project" {
  description = "Project prefix of every resource name."
  type        = string
  default     = "ayumi"

  validation {
    condition     = can(regex("^[a-z][a-z0-9]{1,9}$", var.project))
    error_message = "project must match ^[a-z][a-z0-9]{1,9}$."
  }
}

variable "env" {
  description = "Environment name (AYUMI_ENV). Two consecutive hyphens are refused because Container Apps names forbid them."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,14}[a-z0-9]$", var.env)) && !strcontains(var.env, "--")
    error_message = "env must match ^[a-z][a-z0-9-]{0,14}[a-z0-9]$ and must not contain two consecutive hyphens."
  }
}

variable "env_kind" {
  description = "Environment kind (AYUMI_ENV_KIND)."
  type        = string

  validation {
    condition     = contains(["production", "staging", "test", "development"], var.env_kind)
    error_message = "env_kind must be production, staging, test or development."
  }
}

variable "region" {
  description = "Azure region of every resource (AYUMI_REGION)."
  type        = string
  default     = "japaneast"

  validation {
    condition     = can(regex("^[a-z][a-z0-9]{2,29}$", var.region))
    error_message = "region must be an Azure region name such as japaneast."
  }
}

variable "api_image_tag" {
  description = "Tag of the API image pushed to the registry of this environment. Empty only for the first, registry-only apply."
  type        = string
  default     = ""

  validation {
    condition     = var.api_image_tag == "" || (can(regex("^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$", var.api_image_tag)) && var.api_image_tag != "latest")
    error_message = "api_image_tag must be a valid image tag and must not be the mutable tag latest."
  }
}

variable "api_image" {
  description = "Complete image reference. Used instead of api_image_tag when create_registry is false."
  type        = string
  default     = ""

  validation {
    condition     = var.api_image == "" || can(regex("^[a-z0-9][a-z0-9.-]*(:[0-9]{1,5})?/[a-z0-9._/-]+(:[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?(@sha256:[0-9a-f]{64})?$", var.api_image))
    error_message = "api_image must be a complete reference of the form host/repository:tag or host/repository@sha256:digest."
  }

  validation {
    condition     = var.api_image == "" || !endswith(var.api_image, ":latest")
    error_message = "api_image must not use the mutable tag latest."
  }
}

variable "enable_edge" {
  description = "Put an Azure Front Door Standard profile in front of the API. It has a fixed charge while idle."
  type        = bool
  default     = false
}

variable "create_registry" {
  description = "Create the container registry of this environment. When false, api_image must be given and pullable without credentials or from a registry whose AcrPull role the operator grants to the API identity."
  type        = bool
  default     = true
}

variable "custom_domain" {
  description = "Host name served by the edge, for example console.example.com. Requires enable_edge. Empty for none."
  type        = string
  default     = ""

  validation {
    condition     = var.custom_domain == "" || can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$", var.custom_domain))
    error_message = "custom_domain must be a lower-case host name without scheme or path."
  }

  validation {
    condition     = var.custom_domain == "" || var.enable_edge
    error_message = "custom_domain needs enable_edge = true: only the edge serves a custom domain."
  }
}

variable "enable_waf" {
  description = "Attach a web application firewall policy with a per-client rate limit to the edge (SEC-49). Unset: on for the kind production with the edge, off otherwise. true requires enable_edge."
  type        = bool
  default     = null

  validation {
    condition     = var.enable_waf != true || var.enable_edge
    error_message = "enable_waf needs enable_edge = true."
  }
}

variable "waf_policy_id" {
  description = "Resource ID of an existing Front Door firewall policy of the Standard tier to attach instead of creating one (SEC-49). The module never changes it. Requires enable_edge."
  type        = string
  default     = ""

  validation {
    condition     = var.waf_policy_id == "" || can(regex("^/subscriptions/[0-9a-fA-F-]{36}/resourceGroups/[-A-Za-z0-9._()]{1,90}/providers/Microsoft\\.Network/frontDoorWebApplicationFirewallPolicies/[A-Za-z][A-Za-z0-9]{0,127}$", var.waf_policy_id))
    error_message = "waf_policy_id must be the resource ID of a Front Door firewall policy: /subscriptions/<id>/resourceGroups/<group>/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/<name>."
  }

  validation {
    condition     = var.waf_policy_id == "" || (var.enable_edge && var.enable_waf != false)
    error_message = "waf_policy_id needs enable_edge = true and cannot be combined with enable_waf = false."
  }
}

variable "waf_requests_per_minute" {
  description = "Requests allowed per client address per minute before the web application firewall blocks it. Used only when enable_waf is true."
  type        = number
  default     = 240

  validation {
    condition     = var.waf_requests_per_minute == floor(var.waf_requests_per_minute) && var.waf_requests_per_minute >= 2 && var.waf_requests_per_minute <= 400000000
    error_message = "waf_requests_per_minute must be a whole number from 2 to 400000000."
  }
}

variable "admin_email" {
  description = "E-mail address of the first owner (AYUMI_BOOTSTRAP_ADMIN_EMAIL). Empty when no bootstrap owner is configured; then admin_password_hash stays empty too."
  type        = string
  default     = ""

  validation {
    condition     = var.admin_email == "" || (length(var.admin_email) <= 254 && can(regex("^[^@\\s]{1,64}@[^@\\s]+\\.[^@\\s]+$", var.admin_email)))
    error_message = "admin_email must be empty or an e-mail address."
  }
}

variable "admin_password_hash" {
  description = "Password hash of the first owner (scrypt format). Ephemeral: written only to the secret store. Needed exactly when admin_email is set."
  type        = string
  default     = ""
  ephemeral   = true
  sensitive   = true

  validation {
    condition     = var.admin_password_hash == "" || can(regex("^scrypt\\.[0-9]+\\.[0-9]+\\.[0-9]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$", var.admin_password_hash))
    error_message = "admin_password_hash must be empty or a hash in the scrypt format produced by ayumi-cx."
  }

  validation {
    condition     = (var.admin_email == "") == (var.admin_password_hash == "")
    error_message = "admin_email and admin_password_hash are set together or left empty together."
  }
}

variable "recovery_owner_email" {
  description = "E-mail address of the owner-recovery account (AYUMI_RECOVERY_OWNER_EMAIL). Empty for none."
  type        = string
  default     = ""

  validation {
    condition     = var.recovery_owner_email == "" || (length(var.recovery_owner_email) <= 254 && can(regex("^[^@\\s]{1,64}@[^@\\s]+\\.[^@\\s]+$", var.recovery_owner_email)))
    error_message = "recovery_owner_email must be empty or an e-mail address."
  }
}

variable "recovery_password_hash" {
  description = "Password hash of the recovery owner. Ephemeral: written only to the secret store. Needed with recovery_owner_email."
  type        = string
  default     = ""
  ephemeral   = true
  sensitive   = true

  validation {
    condition     = var.recovery_password_hash == "" || can(regex("^scrypt\\.[0-9]+\\.[0-9]+\\.[0-9]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$", var.recovery_password_hash))
    error_message = "recovery_password_hash must be empty or a hash in the scrypt format produced by ayumi-cx."
  }
}

variable "timezone" {
  description = "Reporting time zone, an IANA name (AYUMI_TIMEZONE). Fixed for the life of the environment."
  type        = string
  default     = "UTC"

  validation {
    condition     = can(regex("^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$", var.timezone)) && length(var.timezone) <= 64
    error_message = "timezone must look like an IANA time zone name."
  }
}

variable "static_dir" {
  description = "Directory of the built static files; its ayumi-manifest.json feeds snippet_url and snippet_integrity."
  type        = string
  default     = "../../build/static"
}

variable "mfa" {
  description = "AYUMI_MFA."
  type        = string
  default     = "required"

  validation {
    condition     = contains(["required", "optional"], var.mfa)
    error_message = "mfa must be required or optional."
  }
}

variable "publish_approval" {
  description = "AYUMI_PUBLISH_APPROVAL."
  type        = string
  default     = "required"

  validation {
    condition     = contains(["required", "off"], var.publish_approval)
    error_message = "publish_approval must be required or off."
  }
}

variable "identity_verification" {
  description = "AYUMI_IDENTITY_VERIFICATION."
  type        = string
  default     = "required"

  validation {
    condition     = contains(["required", "unverified"], var.identity_verification)
    error_message = "identity_verification must be required or unverified."
  }
}

variable "live_feed" {
  description = "AYUMI_LIVE_FEED."
  type        = string
  default     = "on"

  validation {
    condition     = contains(["on", "off"], var.live_feed)
    error_message = "live_feed must be on or off."
  }
}

variable "allowed_origins" {
  description = "Web origins allowed to send data (AYUMI_ALLOWED_ORIGINS): exact https origins."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for origin in var.allowed_origins : can(regex("^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$", origin))])
    error_message = "allowed_origins entries must be exact https origins without path or wildcard."
  }

  validation {
    condition     = length(var.allowed_origins) <= 50
    error_message = "allowed_origins takes at most 50 entries."
  }
}

variable "admin_allowed_addresses" {
  type        = list(string)
  default     = []
  description = "Address ranges in CIDR notation from which the admin API may be used (AYUMI_ADMIN_ALLOWED_ADDRESSES, SEC-26). Empty places no restriction; required for the kind production, where [\"0.0.0.0/0\", \"::/0\"] allows every address."

  validation {
    condition     = length(var.admin_allowed_addresses) <= 50
    error_message = "admin_allowed_addresses has at most 50 entries."
  }

  validation {
    condition = alltrue([
      for range in var.admin_allowed_addresses : try(
        (
          can(regex("^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])/(3[0-2]|[12]?[0-9])$", range)) ||
          can(regex("^[0-9A-Fa-f:]{2,39}/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$", range))
        ) &&
        cidrhost(range, 0) == cidrhost("${split("/", range)[0]}/${strcontains(range, ":") ? 128 : 32}", 0),
        false
      )
    ])
    error_message = "Every entry of admin_allowed_addresses must be an IPv4 or IPv6 range in CIDR notation that starts at the first address of the range, such as 203.0.113.0/24 or 2001:db8::/32."
  }

  validation {
    condition     = var.env_kind != "production" || length(var.admin_allowed_addresses) > 0
    error_message = "An environment of the kind production requires admin_allowed_addresses (SEC-26); [\"0.0.0.0/0\", \"::/0\"] allows every address."
  }
}

variable "asset_origins" {
  description = "Additional https origins allowed for images (AYUMI_ASSET_ORIGINS)."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for origin in var.asset_origins : can(regex("^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$", origin))])
    error_message = "asset_origins entries must be exact https origins without path or wildcard."
  }

  validation {
    condition     = length(var.asset_origins) <= 50
    error_message = "asset_origins takes at most 50 entries."
  }
}

variable "link_schemes" {
  description = "Custom URL schemes allowed in links (AYUMI_LINK_SCHEMES)."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for scheme in var.link_schemes : can(regex("^[a-z][a-z0-9+.-]{1,31}$", scheme))])
    error_message = "link_schemes entries must match ^[a-z][a-z0-9+.-]{1,31}$."
  }

  validation {
    condition = length(setintersection(var.link_schemes, [
      "javascript", "data", "vbscript", "blob", "file", "about", "intent", "content", "filesystem",
      "view-source", "http", "https", "ws", "wss", "ftp", "mailto", "tel",
    ])) == 0
    error_message = "link_schemes must not contain a scheme that Ayumi always refuses."
  }
}

variable "pii_keys" {
  description = "Additions to the personal-data key list (AYUMI_PII_KEYS)."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for key in var.pii_keys : can(regex("^[^,\\s]{1,80}$", key))])
    error_message = "pii_keys entries must be 1 to 80 characters without commas or white space."
  }
}

variable "pii_plain_keys" {
  description = "Exemptions from the personal-data key list (AYUMI_PII_PLAIN_KEYS)."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for key in var.pii_plain_keys : can(regex("^[^,\\s]{1,80}$", key))])
    error_message = "pii_plain_keys entries must be 1 to 80 characters without commas or white space."
  }
}

variable "url_query_allowlist" {
  description = "Query parameters kept by URL hygiene (AYUMI_URL_QUERY_ALLOWLIST). An empty list is passed as an empty value, so no query parameter is kept."
  type        = list(string)
  default     = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]

  validation {
    condition     = alltrue([for key in var.url_query_allowlist : can(regex("^[^,\\s]{1,80}$", key))])
    error_message = "url_query_allowlist entries must be 1 to 80 characters without commas or white space."
  }
}

variable "url_path_redact" {
  description = "Glob patterns of paths stored as the pattern (AYUMI_URL_PATH_REDACT)."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for pattern in var.url_path_redact : can(regex("^[^,\\s]{1,200}$", pattern))])
    error_message = "url_path_redact entries must be 1 to 200 characters without commas or white space."
  }
}

variable "event_retention_days" {
  description = "AYUMI_EVENT_RETENTION_DAYS."
  type        = number
  default     = 180

  validation {
    condition     = var.event_retention_days == floor(var.event_retention_days) && var.event_retention_days >= 1 && var.event_retention_days <= 3650
    error_message = "event_retention_days must be an integer from 1 to 3650."
  }
}

variable "profile_retention_days" {
  description = "AYUMI_PROFILE_RETENTION_DAYS."
  type        = number
  default     = 395

  validation {
    condition     = var.profile_retention_days == floor(var.profile_retention_days) && var.profile_retention_days >= 30 && var.profile_retention_days <= 3650
    error_message = "profile_retention_days must be an integer from 30 to 3650."
  }
}

variable "counter_shards" {
  description = "AYUMI_COUNTER_SHARDS."
  type        = number
  default     = 4

  validation {
    condition     = var.counter_shards == floor(var.counter_shards) && var.counter_shards >= 1 && var.counter_shards <= 16
    error_message = "counter_shards must be an integer from 1 to 16."
  }
}

variable "memory_mb" {
  description = "Memory of one API replica in MiB. CPU follows at one core per 2048 MiB, so the value must be a multiple of 512 from 512 to 8192."
  type        = number
  default     = 1024

  validation {
    condition     = var.memory_mb >= 512 && var.memory_mb <= 8192 && var.memory_mb % 512 == 0
    error_message = "memory_mb must be a multiple of 512 from 512 to 8192."
  }
}

variable "max_instances" {
  description = "Maximum number of API replicas (spend ceiling, SEC-37)."
  type        = number
  default     = 10

  validation {
    condition     = var.max_instances == floor(var.max_instances) && var.max_instances >= 1 && var.max_instances <= 1000
    error_message = "max_instances must be an integer from 1 to 1000."
  }
}

variable "max_request_concurrency" {
  description = "Concurrent requests per replica at which the HTTP scale rule starts another replica. Not a hard limit per replica: the spend ceiling is max_instances (SEC-37)."
  type        = number
  default     = 40

  validation {
    condition     = var.max_request_concurrency == floor(var.max_request_concurrency) && var.max_request_concurrency >= 1 && var.max_request_concurrency <= 40
    error_message = "max_request_concurrency must be an integer from 1 to 40."
  }
}

variable "log_retention_days" {
  description = "Retention of the Log Analytics workspace in days (Azure accepts 30 to 730)."
  type        = number
  default     = 30

  validation {
    condition     = var.log_retention_days == floor(var.log_retention_days) && var.log_retention_days >= 30 && var.log_retention_days <= 730
    error_message = "log_retention_days must be an integer from 30 to 730."
  }
}

variable "deletion_protection" {
  description = "Delete locks on the data resource group (which holds only the database account) and on the key vault, and purge protection of the vault. Purge protection cannot be switched off once it is on."
  type        = bool
  default     = true
}

variable "client_keys" {
  description = "Client keys per platform (web, ios, android): ck_<platform>_<32 hex>. At least one."
  type        = map(string)

  validation {
    condition     = length(var.client_keys) >= 1 && alltrue([for platform in keys(var.client_keys) : contains(["web", "ios", "android"], platform)])
    error_message = "client_keys needs at least one entry, with keys among web, ios and android."
  }

  validation {
    condition     = alltrue([for platform, key in var.client_keys : can(regex("^ck_${platform}_[0-9a-f]{32}$", key))])
    error_message = "Every client key must look like ck_<platform>_<32 lower-case hex characters> for its own platform."
  }
}

variable "labels" {
  description = "Additional tags for every resource."
  type        = map(string)
  default     = {}

  validation {
    condition     = alltrue([for key in keys(var.labels) : can(regex("^[A-Za-z0-9_.:=+@ -]{1,512}$", key))])
    error_message = "label names must not contain the characters < > % & \\ ? /."
  }
}

variable "oidc_issuer" {
  type        = string
  default     = ""
  description = "Issuer of single sign-on for the console (AYUMI_OIDC_ISSUER), exactly as the identity provider publishes it. Empty means no single sign-on."

  validation {
    condition     = var.oidc_issuer == "" || (length(var.oidc_issuer) <= 255 && can(regex("^https://[^/?#@\\s]+(/[^?#\\s]*)?$", var.oidc_issuer)))
    error_message = "oidc_issuer must be empty or an https: URL of at most 255 characters without user information, query or fragment."
  }
}

variable "oidc_client_id" {
  type        = string
  default     = ""
  description = "Client id that the identity provider issued for the console (AYUMI_OIDC_CLIENT_ID). Set exactly when oidc_issuer is set."

  validation {
    condition     = (var.oidc_client_id == "") == (var.oidc_issuer == "") && (var.oidc_client_id == "" || can(regex("^[!-~]{1,255}$", var.oidc_client_id)))
    error_message = "oidc_client_id must be 1 to 255 printable ASCII characters without spaces, and is needed exactly when oidc_issuer is set."
  }
}

variable "oidc_allowed_domains" {
  type        = list(string)
  default     = []
  description = "E-mail domains that may sign in through single sign-on (AYUMI_OIDC_ALLOWED_DOMAINS). Empty allows every domain."

  validation {
    condition     = length(var.oidc_allowed_domains) <= 50 && alltrue([for domain in var.oidc_allowed_domains : length(domain) <= 253 && can(regex("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$", domain))])
    error_message = "oidc_allowed_domains lists at most 50 lower-case domain names."
  }

  validation {
    condition     = length(var.oidc_allowed_domains) == 0 || var.oidc_issuer != ""
    error_message = "oidc_allowed_domains needs single sign-on (oidc_issuer)."
  }
}

variable "password_sign_in" {
  type        = string
  default     = "on"
  description = "Whether operators may sign in with a password (AYUMI_PASSWORD_SIGN_IN). off keeps it only for the recovery owner and needs single sign-on."

  validation {
    condition     = contains(["on", "off"], var.password_sign_in) && (var.password_sign_in == "on" || var.oidc_issuer != "")
    error_message = "password_sign_in must be on or off, and off needs single sign-on (oidc_issuer)."
  }
}

variable "oidc_client_secret" {
  type        = string
  default     = ""
  ephemeral   = true
  sensitive   = true
  description = "Client secret of single sign-on. Supplied through TF_VAR_oidc_client_secret; never stored in the state."

  validation {
    condition     = var.oidc_client_secret == "" ? var.oidc_issuer == "" : (var.oidc_issuer != "" && can(regex("^[!-~]{1,512}$", var.oidc_client_secret)))
    error_message = "oidc_client_secret must be 1 to 512 printable ASCII characters without spaces, and is needed exactly when oidc_issuer is set."
  }
}

variable "secret_versions" {
  description = "Raising a number rewrites that secret and restarts the API. Keys: token, identity, edge, admin_password, recovery_password, oidc_client_secret. Raise the edge number by exactly one at a time."
  type        = map(number)
  default = {
    token              = 1
    identity           = 1
    edge               = 1
    admin_password     = 1
    recovery_password  = 1
    oidc_client_secret = 1
  }

  validation {
    condition     = alltrue([for name in keys(var.secret_versions) : contains(["token", "identity", "edge", "admin_password", "recovery_password", "oidc_client_secret"], name)])
    error_message = "secret_versions accepts only the keys token, identity, edge, admin_password, recovery_password and oidc_client_secret."
  }

  validation {
    condition     = alltrue([for version in values(var.secret_versions) : version == floor(version) && version >= 1])
    error_message = "secret_versions values must be integers of at least 1."
  }
}

variable "uploaded_image_total_mb" {
  type        = number
  default     = 100
  description = "Total size of the uploaded images in MiB (AYUMI_IMAGE_TOTAL_MB), 0 to 1000; 0 turns upload off."

  validation {
    condition     = var.uploaded_image_total_mb == floor(var.uploaded_image_total_mb) && var.uploaded_image_total_mb >= 0 && var.uploaded_image_total_mb <= 1000
    error_message = "uploaded_image_total_mb must be a whole number from 0 to 1000."
  }
}

variable "push_fcm_project_id" {
  type        = string
  default     = ""
  description = "Firebase project of the apps that receive push notifications (AYUMI_PUSH_FCM_PROJECT_ID). Empty means no push resource."

  validation {
    condition     = var.push_fcm_project_id == "" || can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.push_fcm_project_id))
    error_message = "push_fcm_project_id must be empty or match ^[a-z][a-z0-9-]{4,28}[a-z0-9]$."
  }
}

variable "push_wif_audience" {
  type        = string
  default     = ""
  description = "Workload identity provider that admits the push worker's managed identity (AYUMI_PUSH_WIF_AUDIENCE). Empty with push_fcm_project_id creates only that identity."

  validation {
    condition     = var.push_wif_audience == "" || (length(var.push_wif_audience) <= 255 && can(regex("^//iam\\.googleapis\\.com/projects/[0-9]{1,20}/locations/global/workloadIdentityPools/[a-z0-9-]{4,32}/providers/[a-z0-9-]{4,32}$", var.push_wif_audience)))
    error_message = "push_wif_audience must be empty or //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider> with pool and provider ids of 4 to 32 characters [a-z0-9-]."
  }

  validation {
    condition     = var.push_wif_audience == "" || var.push_fcm_project_id != ""
    error_message = "push_wif_audience needs push_fcm_project_id."
  }

  validation {
    condition     = var.push_wif_audience == "" || var.push_azure_token_audience != ""
    error_message = "push_wif_audience needs push_azure_token_audience."
  }
}

variable "push_wif_service_account" {
  type        = string
  default     = ""
  description = "Service account without a key that the push worker impersonates after the token exchange (AYUMI_PUSH_WIF_SERVICE_ACCOUNT). FCM refuses the federated token without it, so phase 2 sets it; warnings says so while it is empty."

  validation {
    condition     = var.push_wif_service_account == "" || (length(var.push_wif_service_account) <= 254 && can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\\.iam\\.gserviceaccount\\.com$", var.push_wif_service_account)))
    error_message = "push_wif_service_account must be empty or <id>@<project>.iam.gserviceaccount.com."
  }

  validation {
    condition     = var.push_wif_service_account == "" || var.push_fcm_project_id != ""
    error_message = "push_wif_service_account needs push_fcm_project_id."
  }
}

variable "push_azure_token_audience" {
  type        = string
  default     = ""
  description = "Application ID URI for which the push worker's managed identity requests its token (AYUMI_PUSH_AZURE_TOKEN_AUDIENCE), for example api://<project>-<env>-push. The company creates that application."

  validation {
    condition     = var.push_azure_token_audience == "" || (length(var.push_azure_token_audience) <= 255 && can(regex("^api://[A-Za-z0-9][A-Za-z0-9._~/-]*$", var.push_azure_token_audience)))
    error_message = "push_azure_token_audience must be empty or an api:// URI of at most 255 characters."
  }

  validation {
    condition     = var.push_azure_token_audience == "" || var.push_fcm_project_id != ""
    error_message = "push_azure_token_audience needs push_fcm_project_id."
  }
}

variable "push_max_devices" {
  type        = number
  default     = 200000
  description = "Push devices an environment may hold (AYUMI_PUSH_MAX_DEVICES), 1 to 1000000."

  validation {
    condition     = var.push_max_devices == floor(var.push_max_devices) && var.push_max_devices >= 1 && var.push_max_devices <= 1000000
    error_message = "push_max_devices must be a whole number from 1 to 1000000."
  }
}

variable "push_daily_limit" {
  type        = number
  default     = 50000
  description = "Push devices examined per calendar day (AYUMI_PUSH_DAILY_LIMIT), 0 to 1000000; 0 pauses sending (spend ceiling, SEC-86)."

  validation {
    condition     = var.push_daily_limit == floor(var.push_daily_limit) && var.push_daily_limit >= 0 && var.push_daily_limit <= 1000000
    error_message = "push_daily_limit must be a whole number from 0 to 1000000."
  }
}

variable "push_tick_minutes" {
  type        = number
  default     = 5
  description = "Minutes between two runs of the push job (AYUMI_PUSH_TICK_MINUTES), 1 to 15; every run starts a container."

  validation {
    condition     = var.push_tick_minutes == floor(var.push_tick_minutes) && var.push_tick_minutes >= 1 && var.push_tick_minutes <= 15
    error_message = "push_tick_minutes must be a whole number from 1 to 15."
  }
}

variable "push_concurrency" {
  type        = number
  default     = 20
  description = "Requests to FCM in flight at once (AYUMI_PUSH_CONCURRENCY), 1 to 50."

  validation {
    condition     = var.push_concurrency == floor(var.push_concurrency) && var.push_concurrency >= 1 && var.push_concurrency <= 50
    error_message = "push_concurrency must be a whole number from 1 to 50."
  }
}

variable "email_delivery" {
  description = "Optional subscriber email worker. Supply a verified sender and an explicit UTC monthly recipient limit."
  type = object({
    from             = string
    monthly_limit    = number
    interval_minutes = optional(number, 5)
    resource_id      = string
    sender_role_id   = string
  })
  default = null
  validation {
    condition = var.email_delivery == null ? true : (
      can(regex("^[^@[:space:]]+@[^@[:space:]]+[.][A-Za-z]+$", var.email_delivery.from)) &&
      floor(var.email_delivery.monthly_limit) == var.email_delivery.monthly_limit &&
      var.email_delivery.monthly_limit >= 0 && var.email_delivery.monthly_limit <= 999999 &&
      contains([1, 5, 10, 15, 30], var.email_delivery.interval_minutes)
      && can(regex("(?i)^/subscriptions/[^/]+/resourcegroups/[^/]+/providers/Microsoft.Communication/CommunicationServices/[a-z0-9-]+$", var.email_delivery.resource_id))
    )
    error_message = "Supply a mailbox, a whole monthly limit (0 to 999999), a supported interval and a valid delivery service."
  }
}

variable "enable_export" {
  type        = bool
  default     = false
  description = "Writes the received events, hour by hour, as files into a private container of the storage account of this environment (AYUMI_EXPORT). Off creates no export resource."
}

variable "export_retention_days" {
  type        = number
  default     = 30
  description = "Days an exported file stays in the container (AYUMI_EXPORT_RETENTION_DAYS), at least 1, and at most event_retention_days while enable_export is true."

  validation {
    condition     = var.export_retention_days == floor(var.export_retention_days) && var.export_retention_days >= 1 && (!var.enable_export || var.export_retention_days <= var.event_retention_days)
    error_message = "export_retention_days must be a whole number of at least 1, and at most event_retention_days while enable_export is true."
  }
}

variable "export_read_bytes_per_second" {
  type        = number
  default     = 409600
  description = "Bytes of documents the export job reads per second on average (AYUMI_EXPORT_READ_BYTES_PER_SECOND), a whole number from 4096 to 100000000. The database has no read ceiling that the operator sets, so this pace is what bounds the reads of export."

  validation {
    condition     = var.export_read_bytes_per_second == floor(var.export_read_bytes_per_second) && var.export_read_bytes_per_second >= 4096 && var.export_read_bytes_per_second <= 100000000
    error_message = "export_read_bytes_per_second must be a whole number from 4096 to 100000000."
  }
}
