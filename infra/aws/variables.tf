variable "env" {
  type        = string
  description = "Environment name; it is part of every resource name and of AYUMI_ENV."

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
  description = "Resource name prefix shared by every environment of one cloud account."

  validation {
    condition     = can(regex("^[a-z][a-z0-9]{1,9}$", var.project))
    error_message = "project must match ^[a-z][a-z0-9]{1,9}$."
  }
}

variable "region" {
  type        = string
  default     = "ap-northeast-1"
  description = "AWS region of the API, the table and the static bucket."

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]$", var.region))
    error_message = "region must be an AWS region identifier such as ap-northeast-1."
  }
}

variable "admin_email" {
  type        = string
  default     = ""
  description = "E-mail address of the first owner (AYUMI_BOOTSTRAP_ADMIN_EMAIL). Empty when no bootstrap owner is configured."

  validation {
    condition     = var.admin_email == "" || (length(var.admin_email) <= 254 && can(regex("^[^@\\s,]+@[^@\\s,]+$", var.admin_email)))
    error_message = "admin_email must be empty or a single e-mail address."
  }
}

variable "recovery_owner_email" {
  type        = string
  default     = ""
  description = "E-mail address of the recovery owner (AYUMI_RECOVERY_OWNER_EMAIL). Empty when no recovery is configured."

  validation {
    condition     = var.recovery_owner_email == "" || (length(var.recovery_owner_email) <= 254 && can(regex("^[^@\\s,]+@[^@\\s,]+$", var.recovery_owner_email)))
    error_message = "recovery_owner_email must be empty or a single e-mail address."
  }
}

variable "timezone" {
  type        = string
  default     = "UTC"
  description = "Reporting time zone as an IANA name (AYUMI_TIMEZONE). It cannot change during the life of the environment."

  validation {
    condition     = can(regex("^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$", var.timezone))
    error_message = "timezone must be an IANA time zone name such as UTC or Asia/Tokyo."
  }
}

variable "custom_domain" {
  type        = string
  default     = ""
  description = "Host name that serves the environment. Required for the kind production (SEC-41) and only together with acm_certificate_arn."

  validation {
    condition     = var.custom_domain == "" || can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$", var.custom_domain))
    error_message = "custom_domain must be empty or a lower-case host name."
  }

  validation {
    condition     = var.env_kind != "production" || var.custom_domain != ""
    error_message = "An environment of the kind production requires custom_domain (SEC-41)."
  }
}

variable "static_dir" {
  type        = string
  default     = "../../build/static"
  description = "Directory with the console and client files produced by the build; uploaded to the private bucket. It must contain ayumi-manifest.json."

  validation {
    condition     = var.static_dir != ""
    error_message = "static_dir must not be empty."
  }
}

variable "mfa" {
  type        = string
  default     = "required"
  description = "Second factor policy, exactly the value of AYUMI_MFA."

  validation {
    condition     = contains(["required", "optional"], var.mfa)
    error_message = "mfa must be required or optional."
  }
}

variable "publish_approval" {
  type        = string
  default     = "required"
  description = "Publishing approval policy, exactly the value of AYUMI_PUBLISH_APPROVAL."

  validation {
    condition     = contains(["required", "off"], var.publish_approval)
    error_message = "publish_approval must be required or off."
  }
}

variable "identity_verification" {
  type        = string
  default     = "required"
  description = "Identity proof policy, exactly the value of AYUMI_IDENTITY_VERIFICATION."

  validation {
    condition     = contains(["required", "unverified"], var.identity_verification)
    error_message = "identity_verification must be required or unverified."
  }
}

variable "live_feed" {
  type        = string
  default     = "on"
  description = "Live feed switch, exactly the value of AYUMI_LIVE_FEED."

  validation {
    condition     = contains(["on", "off"], var.live_feed)
    error_message = "live_feed must be on or off."
  }
}

variable "allowed_origins" {
  type        = list(string)
  default     = []
  description = "Web origins allowed to send data (AYUMI_ALLOWED_ORIGINS). Each entry is an exact https origin without path or wildcard."

  validation {
    condition     = alltrue([for origin in var.allowed_origins : can(regex("^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$", origin))])
    error_message = "Every allowed origin must be an exact lower-case https origin without a path, a query or a wildcard."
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
  description = "Additional https origins allowed for images (AYUMI_ASSET_ORIGINS and the img-src of the console policy)."

  validation {
    condition     = alltrue([for origin in var.asset_origins : can(regex("^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$", origin))])
    error_message = "Every asset origin must be an exact lower-case https origin without a path, a query or a wildcard."
  }
}

variable "link_schemes" {
  type        = list(string)
  default     = []
  description = "Custom URL schemes allowed in links (AYUMI_LINK_SCHEMES)."

  validation {
    condition     = alltrue([for scheme in var.link_schemes : can(regex("^[a-z][a-z0-9+.-]{1,31}$", scheme))])
    error_message = "Every link scheme must match ^[a-z][a-z0-9+.-]{1,31}$."
  }

  validation {
    condition = alltrue([
      for scheme in var.link_schemes : !contains([
        "javascript", "data", "vbscript", "blob", "file", "about", "intent", "content", "filesystem",
        "view-source", "http", "https", "ws", "wss", "ftp", "mailto", "tel"
      ], scheme)
    ])
    error_message = "A link scheme must not be one of the reserved schemes."
  }
}

variable "pii_keys" {
  type        = list(string)
  default     = []
  description = "Additional profile property names treated as direct identifiers (AYUMI_PII_KEYS)."

  validation {
    condition     = alltrue([for entry in var.pii_keys : can(regex("^[^,\\x00-\\x1f\\x7f]{1,128}$", entry))])
    error_message = "Entries must be 1 to 128 characters without commas or control characters."
  }
}

variable "pii_plain_keys" {
  type        = list(string)
  default     = []
  description = "Profile property names exempt from pseudonymization (AYUMI_PII_PLAIN_KEYS)."

  validation {
    condition     = alltrue([for entry in var.pii_plain_keys : can(regex("^[^,\\x00-\\x1f\\x7f]{1,128}$", entry))])
    error_message = "Entries must be 1 to 128 characters without commas or control characters."
  }
}

variable "url_query_allowlist" {
  type        = list(string)
  default     = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]
  description = "Query parameters kept by URL hygiene (AYUMI_URL_QUERY_ALLOWLIST)."

  validation {
    condition     = alltrue([for entry in var.url_query_allowlist : can(regex("^[^,\\x00-\\x1f\\x7f]{1,128}$", entry))])
    error_message = "Entries must be 1 to 128 characters without commas or control characters."
  }
}

variable "url_path_redact" {
  type        = list(string)
  default     = []
  description = "Glob patterns for paths that are stored as the pattern (AYUMI_URL_PATH_REDACT)."

  validation {
    condition     = alltrue([for entry in var.url_path_redact : can(regex("^[^,\\x00-\\x1f\\x7f]{1,256}$", entry))])
    error_message = "Entries must be 1 to 256 characters without commas or control characters."
  }
}

variable "event_retention_days" {
  type        = number
  default     = 180
  description = "Event retention in days (AYUMI_EVENT_RETENTION_DAYS), 1 to 3650."

  validation {
    condition     = var.event_retention_days == floor(var.event_retention_days) && var.event_retention_days >= 1 && var.event_retention_days <= 3650
    error_message = "event_retention_days must be a whole number from 1 to 3650."
  }
}

variable "profile_retention_days" {
  type        = number
  default     = 395
  description = "Profile retention in days (AYUMI_PROFILE_RETENTION_DAYS), 30 to 3650."

  validation {
    condition     = var.profile_retention_days == floor(var.profile_retention_days) && var.profile_retention_days >= 30 && var.profile_retention_days <= 3650
    error_message = "profile_retention_days must be a whole number from 30 to 3650."
  }
}

variable "counter_shards" {
  type        = number
  default     = 4
  description = "Number of counter shards (AYUMI_COUNTER_SHARDS), 1 to 16."

  validation {
    condition     = var.counter_shards == floor(var.counter_shards) && var.counter_shards >= 1 && var.counter_shards <= 16
    error_message = "counter_shards must be a whole number from 1 to 16."
  }
}

variable "memory_mb" {
  type        = number
  default     = 1024
  description = "Memory of the API function in MB; at least 512 because password hashing needs it."

  validation {
    condition     = var.memory_mb == floor(var.memory_mb) && var.memory_mb >= 512 && var.memory_mb <= 10240
    error_message = "memory_mb must be a whole number from 512 to 10240."
  }
}

variable "max_instances" {
  type        = number
  default     = null
  description = "Reserved concurrency of the API function. Unset by default because an account must keep 100 units of concurrency unreserved."

  validation {
    condition     = var.max_instances == null || (var.max_instances == floor(var.max_instances) && var.max_instances >= 1)
    error_message = "max_instances must be unset or a whole number of at least 1."
  }
}

variable "log_retention_days" {
  type        = number
  default     = 30
  description = "Retention of the API log group in days; one of the values CloudWatch Logs accepts."

  validation {
    condition = contains(
      [1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653],
      var.log_retention_days
    )
    error_message = "log_retention_days must be a retention value that CloudWatch Logs accepts."
  }
}

variable "deletion_protection" {
  type        = bool
  default     = true
  description = "Protects the table against deletion and keeps the static bucket from being destroyed while it holds objects."
}

variable "enable_waf" {
  type        = bool
  default     = null
  description = "Attach a web ACL with a rate-based rule to the edge (SEC-49). This is what limits a single client on AWS. Unset: on for the kind production, off otherwise."
}

variable "waf_policy_id" {
  type        = string
  default     = ""
  description = "ARN of an existing web ACL of scope CLOUDFRONT to attach instead of creating one (SEC-49). The module never changes it."

  validation {
    condition     = var.waf_policy_id == "" || can(regex("^arn:aws:wafv2:us-east-1:[0-9]{12}:global/webacl/[A-Za-z0-9_-]{1,128}/[0-9a-f-]{36}$", var.waf_policy_id))
    error_message = "waf_policy_id must be the ARN of a web ACL of scope CLOUDFRONT: arn:aws:wafv2:us-east-1:<account>:global/webacl/<name>/<id>."
  }

  validation {
    condition     = var.waf_policy_id == "" || var.enable_waf != false
    error_message = "waf_policy_id attaches a web ACL and cannot be combined with enable_waf = false."
  }
}

variable "client_keys" {
  type        = map(string)
  description = "Client keys per platform (web, ios, android), each ck_<platform>_<32 hex>. At least one."

  validation {
    condition     = length(var.client_keys) >= 1 && alltrue([for platform in keys(var.client_keys) : contains(["web", "ios", "android"], platform)])
    error_message = "client_keys needs at least one entry and only the keys web, ios and android."
  }

  validation {
    condition     = alltrue([for platform, key in var.client_keys : startswith(key, "ck_${platform}_") && can(regex("^[0-9a-f]{32}$", trimprefix(key, "ck_${platform}_")))])
    error_message = "Every client key must match ck_<platform>_<32 lower-case hex characters> for its own platform."
  }
}

variable "labels" {
  type        = map(string)
  default     = {}
  description = "Additional tags applied to every taggable resource."

  validation {
    condition = alltrue([
      for key, value in var.labels :
      can(regex("^[A-Za-z0-9 _.:/=+@-]{1,128}$", key)) && !startswith(lower(key), "aws:") && length(value) <= 256
    ])
    error_message = "Tag keys are 1 to 128 allowed characters and do not start with aws:; values are at most 256 characters."
  }
}

variable "secret_versions" {
  type        = map(number)
  default     = { token = 1, identity = 1, edge = 1, admin_password = 1, recovery_password = 1, oidc_client_secret = 1 }
  description = "Raising a number writes that secret again and restarts the API: token, identity, edge, admin_password, recovery_password, oidc_client_secret. Raise the edge number by one at a time."

  validation {
    condition     = alltrue([for name in keys(var.secret_versions) : contains(["token", "identity", "edge", "admin_password", "recovery_password", "oidc_client_secret"], name)])
    error_message = "secret_versions accepts only the keys token, identity, edge, admin_password, recovery_password and oidc_client_secret."
  }

  validation {
    condition     = alltrue([for version in values(var.secret_versions) : version == floor(version) && version >= 1])
    error_message = "Every secret version must be a whole number of at least 1."
  }
}

variable "admin_password_hash" {
  type        = string
  default     = null
  ephemeral   = true
  sensitive   = true
  description = "scrypt hash of the first owner's password. Supplied through TF_VAR_admin_password_hash; never stored in the state."

  validation {
    condition     = var.admin_password_hash == null ? var.admin_email == "" : (var.admin_email != "" && can(regex("^scrypt\\.[0-9]{1,2}\\.[0-9]{1,2}\\.[0-9]{1,2}\\.[A-Za-z0-9_-]{22}={0,2}\\.[A-Za-z0-9_-]{43}={0,1}$", var.admin_password_hash)))
    error_message = "admin_password_hash must be the scrypt hash that ayumi-cx init writes, and is needed exactly when admin_email is set."
  }
}

variable "recovery_password_hash" {
  type        = string
  default     = null
  ephemeral   = true
  sensitive   = true
  description = "scrypt hash of the recovery owner's password. Supplied through TF_VAR_recovery_password_hash; never stored in the state."

  validation {
    condition     = var.recovery_password_hash == null ? var.recovery_owner_email == "" : (var.recovery_owner_email != "" && can(regex("^scrypt\\.[0-9]{1,2}\\.[0-9]{1,2}\\.[0-9]{1,2}\\.[A-Za-z0-9_-]{22}={0,2}\\.[A-Za-z0-9_-]{43}={0,1}$", var.recovery_password_hash)))
    error_message = "recovery_password_hash must be the scrypt hash that ayumi-cx init writes, and is needed exactly when recovery_owner_email is set."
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

variable "lambda_package_dir" {
  type        = string
  default     = "../../build/lambda"
  description = "Directory with the API bundle (index.mjs and ayumi-manifest.json) produced by the build."

  validation {
    condition     = var.lambda_package_dir != ""
    error_message = "lambda_package_dir must not be empty."
  }
}

variable "api_rate_limit" {
  type        = number
  default     = 50
  description = "Steady request rate of the API stage in requests per second (spend ceiling, SEC-37)."

  validation {
    condition     = var.api_rate_limit == floor(var.api_rate_limit) && var.api_rate_limit >= 1
    error_message = "api_rate_limit must be a whole number of at least 1."
  }
}

variable "api_burst_limit" {
  type        = number
  default     = 100
  description = "Burst size of the API stage in requests (spend ceiling, SEC-37)."

  validation {
    condition     = var.api_burst_limit == floor(var.api_burst_limit) && var.api_burst_limit >= 1
    error_message = "api_burst_limit must be a whole number of at least 1."
  }
}

variable "max_read_request_units" {
  type        = number
  default     = 400
  description = "Maximum on-demand read request units per second of the table (spend ceiling, SEC-37)."

  validation {
    condition     = var.max_read_request_units == floor(var.max_read_request_units) && var.max_read_request_units >= 1
    error_message = "max_read_request_units must be a whole number of at least 1."
  }
}

variable "max_write_request_units" {
  type        = number
  default     = 400
  description = "Maximum on-demand write request units per second of the table (spend ceiling, SEC-37)."

  validation {
    condition     = var.max_write_request_units == floor(var.max_write_request_units) && var.max_write_request_units >= 1
    error_message = "max_write_request_units must be a whole number of at least 1."
  }
}

variable "acm_certificate_arn" {
  type        = string
  default     = ""
  description = "ARN of a certificate for custom_domain in us-east-1. Required together with custom_domain."

  validation {
    condition     = var.acm_certificate_arn == "" || can(regex("^arn:aws:acm:us-east-1:[0-9]{12}:certificate/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$", var.acm_certificate_arn))
    error_message = "acm_certificate_arn must be the ARN of a certificate in us-east-1."
  }

  validation {
    condition     = (var.acm_certificate_arn == "") == (var.custom_domain == "")
    error_message = "acm_certificate_arn and custom_domain are required together."
  }
}

variable "waf_requests_per_minute" {
  type        = number
  default     = 240
  description = "Requests allowed per client address per minute before the web ACL blocks it; the rate-based rule counts five times this value over five minutes. Used only when enable_waf is true."

  validation {
    condition     = var.waf_requests_per_minute == floor(var.waf_requests_per_minute) && var.waf_requests_per_minute >= 2 && var.waf_requests_per_minute <= 400000000
    error_message = "waf_requests_per_minute must be a whole number from 2 to 400000000."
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
  description = "Workload identity provider that admits the push worker's role (AYUMI_PUSH_WIF_AUDIENCE). Empty with push_fcm_project_id creates only the worker's role."

  validation {
    condition     = var.push_wif_audience == "" || (length(var.push_wif_audience) <= 255 && can(regex("^//iam\\.googleapis\\.com/projects/[0-9]{1,20}/locations/global/workloadIdentityPools/[a-z0-9-]{4,32}/providers/[a-z0-9-]{4,32}$", var.push_wif_audience)))
    error_message = "push_wif_audience must be empty or //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider> with pool and provider ids of 4 to 32 characters [a-z0-9-]."
  }

  validation {
    condition     = var.push_wif_audience == "" || var.push_fcm_project_id != ""
    error_message = "push_wif_audience needs push_fcm_project_id."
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

variable "push_reserved_concurrency" {
  type        = number
  default     = null
  description = "Reserved concurrency of the push worker. Unset by default because an account must keep a minimum of concurrency unreserved; the worker lease (PUSH_WORKER) lets one start send at a time either way."

  validation {
    condition     = var.push_reserved_concurrency == null ? true : (var.push_reserved_concurrency == floor(var.push_reserved_concurrency) && var.push_reserved_concurrency >= 1)
    error_message = "push_reserved_concurrency must be unset or a whole number of at least 1."
  }
}

variable "lambda_push_package_dir" {
  type        = string
  default     = "../../build/lambda-push"
  description = "Directory with the push worker bundle (index.mjs) produced by the build. Read only while push is configured."

  validation {
    condition     = var.lambda_push_package_dir != ""
    error_message = "lambda_push_package_dir must not be empty."
  }
}

variable "email_delivery" {
  description = "Optional subscriber email worker. Supply a verified sender and an explicit UTC monthly recipient limit."
  type = object({
    from             = string
    monthly_limit    = number
    interval_minutes = optional(number, 5)
    identity         = string
  })
  default = null
  validation {
    condition = var.email_delivery == null ? true : (
      can(regex("^[^@[:space:]]+@[^@[:space:]]+[.][A-Za-z]+$", var.email_delivery.from)) &&
      floor(var.email_delivery.monthly_limit) == var.email_delivery.monthly_limit &&
      var.email_delivery.monthly_limit >= 0 && var.email_delivery.monthly_limit <= 999999 &&
      contains([1, 5, 10, 15, 30], var.email_delivery.interval_minutes)
      && can(regex("^[A-Za-z0-9@._+-]+$", var.email_delivery.identity))
    )
    error_message = "Supply a mailbox, a whole monthly limit (0 to 999999), a supported interval and a valid delivery service."
  }
}

variable "lambda_email_package_dir" {
  type        = string
  default     = "../../build/lambda-email"
  description = "Directory containing the built subscriber email Lambda handler."
}

variable "enable_export" {
  type        = bool
  default     = false
  description = "Writes the received events, hour by hour, as files into a private bucket of this account (AYUMI_EXPORT). Off creates no export resource."

  validation {
    condition     = !var.enable_export || var.max_read_request_units >= 4
    error_message = "enable_export needs max_read_request_units of at least 4, because the export worker reads with a quarter of it."
  }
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

variable "export_reserved_concurrency" {
  type        = number
  default     = null
  description = "Reserved concurrency of the export worker. Unset by default because an account must keep a minimum of concurrency unreserved; the export lease (EXPORT_STATE) lets one start export at a time either way, and a start that finds it taken ends at once."

  validation {
    condition     = var.export_reserved_concurrency == null ? true : (var.export_reserved_concurrency == floor(var.export_reserved_concurrency) && var.export_reserved_concurrency >= 1)
    error_message = "export_reserved_concurrency must be unset or a whole number of at least 1."
  }
}

variable "lambda_export_package_dir" {
  type        = string
  default     = "../../build/lambda-export"
  description = "Directory with the export worker bundle (index.mjs) produced by the build. Read only while enable_export is true."

  validation {
    condition     = var.lambda_export_package_dir != ""
    error_message = "lambda_export_package_dir must not be empty."
  }
}
