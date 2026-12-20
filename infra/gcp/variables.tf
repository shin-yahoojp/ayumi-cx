variable "env" {
  type        = string
  description = "Environment name, for example dev, stg or prod. Becomes part of every resource name."

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,14}[a-z0-9]$", var.env))
    error_message = "env must match ^[a-z][a-z0-9-]{0,14}[a-z0-9]$."
  }
}

variable "env_kind" {
  type        = string
  description = "Environment kind: production, staging, test or development."

  validation {
    condition     = contains(["production", "staging", "test", "development"], var.env_kind)
    error_message = "env_kind must be production, staging, test or development."
  }
}

variable "project" {
  type        = string
  default     = "ayumi"
  description = "Prefix of every resource name. Resource names are <project>-<env>-<purpose>."

  validation {
    condition     = can(regex("^[a-z][a-z0-9]{1,9}$", var.project))
    error_message = "project must match ^[a-z][a-z0-9]{1,9}$."
  }
}

variable "region" {
  type        = string
  default     = "asia-northeast1"
  description = "Google Cloud region of the Cloud Run service, the Firestore database, the secrets and the log bucket."

  validation {
    condition     = can(regex("^[a-z]+-[a-z]+[0-9]+$", var.region))
    error_message = "region must be a Google Cloud region id such as asia-northeast1."
  }
}

variable "gcp_project_id" {
  type        = string
  description = "Id of the Google Cloud project that holds this environment."

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.gcp_project_id))
    error_message = "gcp_project_id must be a project id of 6 to 30 characters: lower-case letters, digits and hyphens."
  }
}

variable "admin_email" {
  type        = string
  default     = ""
  description = "E-mail address of the first owner (AYUMI_BOOTSTRAP_ADMIN_EMAIL). Empty when no bootstrap owner is configured; then admin_password_hash must be null."

  validation {
    condition     = var.admin_email == "" || (length(var.admin_email) <= 254 && can(regex("^[^@[:space:],'\"]{1,64}@[^@[:space:],'\"]{1,189}$", var.admin_email)))
    error_message = "admin_email must be empty or one e-mail address."
  }
}

variable "recovery_owner_email" {
  type        = string
  default     = ""
  description = "E-mail address of the owner to recover (AYUMI_RECOVERY_OWNER_EMAIL). Empty when no recovery is requested; then recovery_password_hash must be null."

  validation {
    condition     = var.recovery_owner_email == "" || (length(var.recovery_owner_email) <= 254 && can(regex("^[^@[:space:],'\"]{1,64}@[^@[:space:],'\"]{1,189}$", var.recovery_owner_email)))
    error_message = "recovery_owner_email must be empty or one e-mail address."
  }
}

variable "admin_password_hash" {
  type        = string
  default     = null
  ephemeral   = true
  sensitive   = true
  description = "Password hash of the first owner (SEC-01 format). Ephemeral: it is written to Secret Manager with a write-only argument and never enters the state. Normally supplied as TF_VAR_admin_password_hash. Required exactly when admin_email is set."

  validation {
    condition = (var.admin_email == "") == (var.admin_password_hash == null) && (
      var.admin_password_hash == null ? true : (length(var.admin_password_hash) <= 512 && can(regex("^scrypt\\.[0-9]{1,2}\\.[0-9]{1,2}\\.[0-9]{1,2}\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$", var.admin_password_hash)))
    )
    error_message = "admin_password_hash must be an scrypt password hash when admin_email is set, and must be null otherwise."
  }
}

variable "recovery_password_hash" {
  type        = string
  default     = null
  ephemeral   = true
  sensitive   = true
  description = "Password hash for the owner recovery (SEC-08). Ephemeral and write-only like admin_password_hash. Required exactly when recovery_owner_email is set."

  validation {
    condition = (var.recovery_owner_email == "") == (var.recovery_password_hash == null) && (
      var.recovery_password_hash == null ? true : (length(var.recovery_password_hash) <= 512 && can(regex("^scrypt\\.[0-9]{1,2}\\.[0-9]{1,2}\\.[0-9]{1,2}\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$", var.recovery_password_hash)))
    )
    error_message = "recovery_password_hash must be an scrypt password hash when recovery_owner_email is set, and must be null otherwise."
  }
}

variable "timezone" {
  type        = string
  default     = "UTC"
  description = "Reporting time zone as an IANA name (AYUMI_TIMEZONE). Fixed for the life of the environment."

  validation {
    condition     = can(regex("^[A-Za-z][A-Za-z0-9_+-]{0,31}(/[A-Za-z0-9_+-]{1,32}){0,2}$", var.timezone))
    error_message = "timezone must be an IANA time zone name such as UTC or Asia/Tokyo."
  }
}

variable "custom_domain" {
  type        = string
  default     = ""
  description = "Host name served by the edge. Empty without an edge. Required when enable_edge is true."

  validation {
    condition     = var.custom_domain == "" || (length(var.custom_domain) <= 253 && can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$", var.custom_domain)))
    error_message = "custom_domain must be empty or a lower-case fully qualified host name."
  }
}

variable "static_dir" {
  type        = string
  default     = "../../build/static"
  description = "Directory of the build output that holds ayumi-manifest.json, read for snippet_url and snippet_integrity. Relative paths are relative to the Terraform working directory."

  validation {
    condition     = length(var.static_dir) > 0
    error_message = "static_dir must not be empty."
  }
}

variable "mfa" {
  type        = string
  default     = "required"
  description = "AYUMI_MFA: required or optional."

  validation {
    condition     = contains(["required", "optional"], var.mfa)
    error_message = "mfa must be required or optional."
  }
}

variable "publish_approval" {
  type        = string
  default     = "required"
  description = "AYUMI_PUBLISH_APPROVAL: required or off."

  validation {
    condition     = contains(["required", "off"], var.publish_approval)
    error_message = "publish_approval must be required or off."
  }
}

variable "identity_verification" {
  type        = string
  default     = "required"
  description = "AYUMI_IDENTITY_VERIFICATION: required or unverified."

  validation {
    condition     = contains(["required", "unverified"], var.identity_verification)
    error_message = "identity_verification must be required or unverified."
  }
}

variable "live_feed" {
  type        = string
  default     = "on"
  description = "AYUMI_LIVE_FEED: on or off."

  validation {
    condition     = contains(["on", "off"], var.live_feed)
    error_message = "live_feed must be on or off."
  }
}

variable "allowed_origins" {
  type        = list(string)
  default     = []
  description = "Web origins allowed to send data (AYUMI_ALLOWED_ORIGINS). Exact https origins; required when a web client key is set."

  validation {
    condition     = length(var.allowed_origins) <= 50 && alltrue([for origin in var.allowed_origins : can(regex("^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:[0-9]{1,5})?$", origin))])
    error_message = "Every allowed origin must be an exact lower-case https origin without path or wildcard; at most 50 entries."
  }

  validation {
    condition     = !contains(keys(var.client_keys), "web") || length(var.allowed_origins) > 0
    error_message = "allowed_origins must list at least one origin when a web client key is set."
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
  type        = list(string)
  default     = []
  description = "Additional https origins allowed for images (AYUMI_ASSET_ORIGINS)."

  validation {
    condition     = length(var.asset_origins) <= 50 && alltrue([for origin in var.asset_origins : can(regex("^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:[0-9]{1,5})?$", origin))])
    error_message = "Every asset origin must be an exact lower-case https origin without path or wildcard; at most 50 entries."
  }
}

variable "link_schemes" {
  type        = list(string)
  default     = []
  description = "Custom URL schemes allowed in links (AYUMI_LINK_SCHEMES)."

  validation {
    condition = length(var.link_schemes) <= 50 && alltrue([
      for scheme in var.link_schemes :
      can(regex("^[a-z][a-z0-9+.-]{1,31}$", scheme)) && !contains(["javascript", "data", "vbscript", "blob", "file", "about", "intent", "content", "filesystem", "view-source", "http", "https", "ws", "wss", "ftp", "mailto", "tel"], scheme)
    ])
    error_message = "Every link scheme must match ^[a-z][a-z0-9+.-]{1,31}$ and must not be one of the schemes that are always refused."
  }
}

variable "pii_keys" {
  type        = list(string)
  default     = []
  description = "Additions to the personal-data key list (AYUMI_PII_KEYS)."

  validation {
    condition     = length(var.pii_keys) <= 200 && alltrue([for item in var.pii_keys : length(item) >= 1 && length(item) <= 200 && !strcontains(item, ",") && can(regex("^[[:print:]]+$", item))])
    error_message = "pii_keys entries must be 1 to 200 printable characters without commas; at most 200 entries."
  }
}

variable "pii_plain_keys" {
  type        = list(string)
  default     = []
  description = "Keys exempt from the personal-data list (AYUMI_PII_PLAIN_KEYS)."

  validation {
    condition     = length(var.pii_plain_keys) <= 200 && alltrue([for item in var.pii_plain_keys : length(item) >= 1 && length(item) <= 200 && !strcontains(item, ",") && can(regex("^[[:print:]]+$", item))])
    error_message = "pii_plain_keys entries must be 1 to 200 printable characters without commas; at most 200 entries."
  }
}

variable "url_query_allowlist" {
  type        = list(string)
  default     = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]
  description = "Query parameters kept by URL hygiene (AYUMI_URL_QUERY_ALLOWLIST). An empty list is passed as an empty value, so no query parameter is kept."

  validation {
    condition     = length(var.url_query_allowlist) <= 200 && alltrue([for item in var.url_query_allowlist : length(item) >= 1 && length(item) <= 200 && !strcontains(item, ",") && can(regex("^[[:print:]]+$", item))])
    error_message = "url_query_allowlist entries must be 1 to 200 printable characters without commas; at most 200 entries."
  }
}

variable "url_path_redact" {
  type        = list(string)
  default     = []
  description = "Glob patterns for paths that are stored as the pattern (AYUMI_URL_PATH_REDACT)."

  validation {
    condition     = length(var.url_path_redact) <= 200 && alltrue([for item in var.url_path_redact : length(item) >= 1 && length(item) <= 200 && !strcontains(item, ",") && can(regex("^[[:print:]]+$", item))])
    error_message = "url_path_redact entries must be 1 to 200 printable characters without commas; at most 200 entries."
  }
}

variable "event_retention_days" {
  type        = number
  default     = 180
  description = "Retention of events in days, 1 to 3650 (AYUMI_EVENT_RETENTION_DAYS)."

  validation {
    condition     = var.event_retention_days == floor(var.event_retention_days) && var.event_retention_days >= 1 && var.event_retention_days <= 3650
    error_message = "event_retention_days must be a whole number from 1 to 3650."
  }
}

variable "profile_retention_days" {
  type        = number
  default     = 395
  description = "Retention of profiles in days, 30 to 3650 (AYUMI_PROFILE_RETENTION_DAYS)."

  validation {
    condition     = var.profile_retention_days == floor(var.profile_retention_days) && var.profile_retention_days >= 30 && var.profile_retention_days <= 3650
    error_message = "profile_retention_days must be a whole number from 30 to 3650."
  }
}

variable "counter_shards" {
  type        = number
  default     = 4
  description = "Number of shards per statistics counter, 1 to 16 (AYUMI_COUNTER_SHARDS)."

  validation {
    condition     = var.counter_shards == floor(var.counter_shards) && var.counter_shards >= 1 && var.counter_shards <= 16
    error_message = "counter_shards must be a whole number from 1 to 16."
  }
}

variable "memory_mb" {
  type        = number
  default     = 1024
  description = "Memory of one Cloud Run instance in MiB. At least 512 (SEC-01 password hashing needs 256 MiB); at most 4096 because the service runs with one vCPU."

  validation {
    condition     = var.memory_mb == floor(var.memory_mb) && var.memory_mb >= 512 && var.memory_mb <= 4096
    error_message = "memory_mb must be a whole number from 512 to 4096."
  }
}

variable "max_instances" {
  type        = number
  default     = 10
  description = "Spend ceiling (SEC-37): maximum number of Cloud Run instances."

  validation {
    condition     = var.max_instances == floor(var.max_instances) && var.max_instances >= 1 && var.max_instances <= 1000
    error_message = "max_instances must be a whole number from 1 to 1000."
  }
}

variable "max_request_concurrency" {
  type        = number
  default     = 40
  description = "Spend ceiling (SEC-37): maximum concurrent requests one Cloud Run instance accepts. The specification fixes at most 40."

  validation {
    condition     = var.max_request_concurrency == floor(var.max_request_concurrency) && var.max_request_concurrency >= 1 && var.max_request_concurrency <= 40
    error_message = "max_request_concurrency must be a whole number from 1 to 40."
  }
}

variable "log_retention_days" {
  type        = number
  default     = 30
  description = "Retention of the service logs in days (SEC-47)."

  validation {
    condition     = var.log_retention_days == floor(var.log_retention_days) && var.log_retention_days >= 1 && var.log_retention_days <= 3650
    error_message = "log_retention_days must be a whole number from 1 to 3650."
  }
}

variable "deletion_protection" {
  type        = bool
  default     = true
  description = "Protects the Firestore database, the Cloud Run service and the master, token, identity and bootstrap password secrets against deletion (SEC-46); the optional edge and recovery secrets stay deletable."
}

variable "enable_waf" {
  type        = bool
  default     = null
  description = "Attach a Cloud Armor rate-limit policy to the edge (SEC-49). Unset: on for the kind production with the edge, off otherwise. true requires enable_edge."

  validation {
    condition     = var.enable_waf != true || var.enable_edge
    error_message = "enable_waf needs the edge: set enable_edge = true or leave enable_waf unset or false."
  }
}

variable "waf_policy_id" {
  type        = string
  default     = ""
  description = "ID of an existing Cloud Armor security policy (projects/<project>/global/securityPolicies/<name>) to attach instead of creating one (SEC-49). The module never changes it. Requires enable_edge."

  validation {
    condition     = var.waf_policy_id == "" || can(regex("^projects/[a-z][-a-z0-9]{4,28}[a-z0-9]/global/securityPolicies/[a-z]([-a-z0-9]{0,61}[a-z0-9])?$", var.waf_policy_id))
    error_message = "waf_policy_id must be the ID of a Cloud Armor security policy: projects/<project>/global/securityPolicies/<name>."
  }

  validation {
    condition     = var.waf_policy_id == "" || (var.enable_edge && var.enable_waf != false)
    error_message = "waf_policy_id needs enable_edge = true and cannot be combined with enable_waf = false."
  }
}

variable "waf_requests_per_minute" {
  type        = number
  default     = 240
  description = "Requests allowed per client address per minute before Cloud Armor answers 429 (SEC-49). Used only when enable_waf is true."

  validation {
    condition     = var.waf_requests_per_minute == floor(var.waf_requests_per_minute) && var.waf_requests_per_minute >= 2 && var.waf_requests_per_minute <= 400000000
    error_message = "waf_requests_per_minute must be a whole number from 2 to 400000000."
  }
}

variable "client_keys" {
  type        = map(string)
  description = "Public client keys per platform: the keys web, ios and android, each value ck_<platform>_<32 hex>."

  validation {
    condition     = length(var.client_keys) >= 1 && alltrue([for platform in keys(var.client_keys) : contains(["web", "ios", "android"], platform)])
    error_message = "client_keys needs at least one of the keys web, ios and android, and no other key."
  }

  validation {
    condition     = alltrue([for platform, key in var.client_keys : can(regex("^ck_[a-z]+_[0-9a-f]{32}$", key)) && startswith(key, "ck_${platform}_")])
    error_message = "Every client key must be ck_<platform>_<32 lower-case hex characters> for its own platform."
  }
}

variable "labels" {
  type        = map(string)
  default     = {}
  description = "Additional labels for every resource that supports labels."

  validation {
    condition     = length(var.labels) <= 40 && alltrue([for key, value in var.labels : can(regex("^[a-z][a-z0-9_-]{0,62}$", key)) && can(regex("^[a-z0-9_-]{0,63}$", value))])
    error_message = "Label keys must match ^[a-z][a-z0-9_-]{0,62}$ and values ^[a-z0-9_-]{0,63}$; at most 40 labels."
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
  default     = null
  ephemeral   = true
  sensitive   = true
  description = "Client secret of single sign-on. Supplied through TF_VAR_oidc_client_secret; never stored in the state."

  validation {
    condition     = var.oidc_client_secret == null ? var.oidc_issuer == "" : (var.oidc_issuer != "" && can(regex("^[!-~]{1,512}$", var.oidc_client_secret)))
    error_message = "oidc_client_secret must be 1 to 512 printable ASCII characters without spaces, and is needed exactly when oidc_issuer is set."
  }
}

variable "secret_versions" {
  type = map(number)
  default = {
    token              = 1
    identity           = 1
    edge               = 1
    admin_password     = 1
    recovery_password  = 1
    oidc_client_secret = 1
  }
  description = "Version numbers of the secrets. Raising a number writes that secret again and restarts the API; missing keys count as 1."

  validation {
    condition     = alltrue([for name in keys(var.secret_versions) : contains(["token", "identity", "edge", "admin_password", "recovery_password", "oidc_client_secret"], name)])
    error_message = "secret_versions accepts only the keys token, identity, edge, admin_password, recovery_password and oidc_client_secret."
  }

  validation {
    condition     = alltrue([for version in values(var.secret_versions) : version == floor(version) && version >= 1 && version <= 1000000])
    error_message = "Every secret version must be a whole number from 1 to 1000000."
  }
}

variable "enable_edge" {
  type        = bool
  default     = false
  description = "Put a global external Application Load Balancer with Cloud CDN in front of the service. Requires custom_domain. The load balancer carries a fixed charge while it exists."

  validation {
    condition     = !var.enable_edge || var.custom_domain != ""
    error_message = "enable_edge requires custom_domain."
  }
}

variable "create_registry" {
  type        = bool
  default     = true
  description = "Create the Artifact Registry repository for the API image. When false, api_image must name an image that already exists."
}

variable "api_image_tag" {
  type        = string
  default     = ""
  description = "Tag of the API image in the repository of this stack (the tag pushed in step 4 of the deployment procedure). Required for a full apply unless api_image is set."

  validation {
    condition     = var.api_image_tag == "" || (can(regex("^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$", var.api_image_tag)) && var.api_image_tag != "latest")
    error_message = "api_image_tag must be a valid image tag other than latest."
  }
}

variable "api_image" {
  type        = string
  default     = ""
  description = "Complete image reference (with a tag other than latest, or with a digest). Used instead of the repository of this stack; needed when create_registry is false."

  validation {
    condition = var.api_image == "" || (
      length(var.api_image) <= 400 &&
      can(regex("^[a-z0-9][a-z0-9.-]*(:[0-9]+)?(/[a-z0-9._-]+)+(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(@sha256:[0-9a-f]{64})?$", var.api_image)) &&
      can(regex("(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[0-9a-f]{64})$", var.api_image)) &&
      !endswith(var.api_image, ":latest")
    )
    error_message = "api_image must be a complete image reference with a tag other than latest or with a sha256 digest."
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
  description = "Not used on GCP: the push worker authenticates with its own service account. Must stay empty."

  validation {
    condition     = var.push_wif_audience == ""
    error_message = "push_wif_audience is for AWS and Azure; on GCP the push worker uses its own service account."
  }
}

variable "push_wif_service_account" {
  type        = string
  default     = ""
  description = "Not used on GCP: the push worker authenticates with its own service account. Must stay empty."

  validation {
    condition     = var.push_wif_service_account == ""
    error_message = "push_wif_service_account is for AWS and Azure; on GCP the push worker uses its own service account."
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
  default     = 1
  description = "Minutes between two starts of the push worker (AYUMI_PUSH_TICK_MINUTES), 1 to 15."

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
    smtp_host        = string
    smtp_port        = optional(number, 465)
    smtp_auth        = optional(object({ username_secret = string, password_secret = string }))
  })
  default = null
  validation {
    condition = var.email_delivery == null ? true : (
      can(regex("^[^@[:space:]]+@[^@[:space:]]+[.][A-Za-z]+$", var.email_delivery.from)) &&
      floor(var.email_delivery.monthly_limit) == var.email_delivery.monthly_limit &&
      var.email_delivery.monthly_limit >= 0 && var.email_delivery.monthly_limit <= 999999 &&
      contains([1, 5, 10, 15, 30], var.email_delivery.interval_minutes)
      && contains([465, 587], var.email_delivery.smtp_port) && can(regex("^[a-z0-9.-]+$", var.email_delivery.smtp_host))
    )
    error_message = "Supply a mailbox, a whole monthly limit (0 to 999999), a supported interval and a valid delivery service."
  }
}

variable "enable_export" {
  type        = bool
  default     = false
  description = "Writes the received events, hour by hour, as files into a private bucket of this project (AYUMI_EXPORT). Off creates no export resource."
}

variable "export_retention_days" {
  type        = number
  default     = 30
  description = "Days an exported file stays in the bucket (AYUMI_EXPORT_RETENTION_DAYS), at least 1, and at most event_retention_days while enable_export is true."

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
