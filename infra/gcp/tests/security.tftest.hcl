mock_provider "google" {
  mock_data "google_project" {
    defaults = {
      number = "123456789012"
    }
  }
}

override_resource {
  target          = google_service_account.api
  override_during = plan
  values = {
    email = "ayumi-api@example-project-1.iam.gserviceaccount.com"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.master
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.token
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.identity
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.admin_password
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.edge
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.recovery_password
  override_during = plan
  values = {
    version = "1"
  }
}

override_resource {
  target          = google_secret_manager_secret_version.oidc_client_secret
  override_during = plan
  values = {
    version = "1"
  }
}

variables {
  admin_allowed_addresses = ["203.0.113.0/24", "2001:db8::/32"]
  env                     = "prod"
  env_kind                = "production"
  gcp_project_id          = "example-project-1"
  admin_email             = "owner@example.com"
  admin_password_hash     = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  client_keys             = { web = "ck_web_0123456789abcdef0123456789abcdef" }
  allowed_origins         = ["https://www.example.com"]
  api_image_tag           = "r1"
  static_dir              = "tests/fixtures/static"
}

run "service_has_spend_ceilings_and_least_privilege_settings" {
  command = plan

  assert {
    condition     = google_cloud_run_v2_service.api.template[0].scaling[0].max_instance_count == 10 && google_cloud_run_v2_service.api.template[0].scaling[0].min_instance_count == 0
    error_message = "scale to zero with at most 10 instances by default"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.template[0].max_instance_request_concurrency == 40
    error_message = "at most 40 concurrent requests per instance"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.template[0].containers[0].resources[0].limits["memory"] == "1024Mi" && google_cloud_run_v2_service.api.template[0].containers[0].resources[0].cpu_idle == true
    error_message = "memory default and request-based CPU"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.deletion_protection == true
    error_message = "deletion protection of the service"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.template[0].service_account == google_service_account.api.email
    error_message = "the service runs as its dedicated service account"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.ingress == "INGRESS_TRAFFIC_ALL" && google_cloud_run_v2_service.api.default_uri_disabled == false
    error_message = "without an edge the service is public under its default host"
  }
}

run "spend_ceilings_follow_their_variables" {
  command = plan

  variables {
    max_instances           = 3
    max_request_concurrency = 5
    memory_mb               = 512
  }

  assert {
    condition     = google_cloud_run_v2_service.api.template[0].scaling[0].max_instance_count == 3 && google_cloud_run_v2_service.api.template[0].max_instance_request_concurrency == 5 && google_cloud_run_v2_service.api.template[0].containers[0].resources[0].limits["memory"] == "512Mi"
    error_message = "ceilings must follow max_instances, max_request_concurrency and memory_mb"
  }
}

run "environment_handed_to_the_api_without_an_edge" {
  command = plan

  variables {
    recovery_owner_email   = "recover@example.com"
    recovery_password_hash = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
    asset_origins          = ["https://images.example.org"]
    link_schemes           = ["exampleapp"]
    pii_keys               = ["nickname"]
    pii_plain_keys         = ["plan"]
    url_path_redact        = ["/users/*"]
    client_keys = {
      web     = "ck_web_0123456789abcdef0123456789abcdef"
      ios     = "ck_ios_0123456789abcdef0123456789abcdef"
      android = "ck_android_0123456789abcdef0123456789abcdef"
    }
  }

  assert {
    condition = alltrue([
      for name in [
        "AYUMI_ENV", "AYUMI_ENV_KIND", "AYUMI_CLOUD", "AYUMI_REGION", "AYUMI_PUBLIC_URL", "AYUMI_STORAGE",
        "AYUMI_FIRESTORE_DATABASE", "AYUMI_FIRESTORE_COLLECTION", "AYUMI_CLIENT_KEY_WEB", "AYUMI_CLIENT_KEY_IOS",
        "AYUMI_CLIENT_KEY_ANDROID", "AYUMI_ALLOWED_ORIGINS", "AYUMI_ADMIN_ALLOWED_ADDRESSES", "AYUMI_MASTER_SECRET",
        "AYUMI_TOKEN_SECRET", "AYUMI_IDENTITY_VERIFICATION", "AYUMI_IDENTITY_SECRET", "AYUMI_EDGE",
        "AYUMI_TRUSTED_PROXY_HOPS", "AYUMI_BOOTSTRAP_ADMIN_EMAIL", "AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH",
        "AYUMI_RECOVERY_OWNER_EMAIL", "AYUMI_RECOVERY_PASSWORD_HASH", "AYUMI_MFA", "AYUMI_PUBLISH_APPROVAL",
        "AYUMI_TIMEZONE", "AYUMI_EVENT_RETENTION_DAYS", "AYUMI_PROFILE_RETENTION_DAYS", "AYUMI_COUNTER_SHARDS",
        "AYUMI_LIVE_FEED", "AYUMI_PII_KEYS", "AYUMI_PII_PLAIN_KEYS", "AYUMI_URL_QUERY_ALLOWLIST",
        "AYUMI_URL_PATH_REDACT", "AYUMI_ASSET_ORIGINS", "AYUMI_LINK_SCHEMES", "AYUMI_LOG_LEVEL",
        "AYUMI_OBJECT_STORAGE", "AYUMI_GCS_BUCKET", "AYUMI_IMAGE_TOTAL_MB", "AYUMI_PASSWORD_SIGN_IN",
      ] : contains([for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name], name)
    ])
    error_message = "every variable of the specification that this stack owns must be set"
  }

  assert {
    condition = alltrue([
      for e in google_cloud_run_v2_service.api.template[0].containers[0].env : contains([
        "AYUMI_ENV", "AYUMI_ENV_KIND", "AYUMI_CLOUD", "AYUMI_REGION", "AYUMI_PUBLIC_URL", "AYUMI_STORAGE",
        "AYUMI_FIRESTORE_DATABASE", "AYUMI_FIRESTORE_COLLECTION", "AYUMI_CLIENT_KEY_WEB", "AYUMI_CLIENT_KEY_IOS",
        "AYUMI_CLIENT_KEY_ANDROID", "AYUMI_ALLOWED_ORIGINS", "AYUMI_ADMIN_ALLOWED_ADDRESSES", "AYUMI_MASTER_SECRET",
        "AYUMI_TOKEN_SECRET", "AYUMI_IDENTITY_VERIFICATION", "AYUMI_IDENTITY_SECRET", "AYUMI_EDGE",
        "AYUMI_EDGE_SECRET", "AYUMI_CLIENT_ADDRESS_HEADER", "AYUMI_TRUSTED_PROXY_HOPS",
        "AYUMI_BOOTSTRAP_ADMIN_EMAIL", "AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH", "AYUMI_RECOVERY_OWNER_EMAIL",
        "AYUMI_RECOVERY_PASSWORD_HASH", "AYUMI_MFA", "AYUMI_PUBLISH_APPROVAL", "AYUMI_TIMEZONE",
        "AYUMI_EVENT_RETENTION_DAYS", "AYUMI_PROFILE_RETENTION_DAYS", "AYUMI_COUNTER_SHARDS", "AYUMI_LIVE_FEED",
        "AYUMI_PII_KEYS", "AYUMI_PII_PLAIN_KEYS", "AYUMI_URL_QUERY_ALLOWLIST", "AYUMI_URL_PATH_REDACT",
        "AYUMI_ASSET_ORIGINS", "AYUMI_LINK_SCHEMES", "AYUMI_LOG_LEVEL", "SECRETS_REVISION",
        "AYUMI_OBJECT_STORAGE", "AYUMI_GCS_BUCKET", "AYUMI_IMAGE_TOTAL_MB", "AYUMI_PASSWORD_SIGN_IN",
        "AYUMI_OIDC_ISSUER", "AYUMI_OIDC_CLIENT_ID", "AYUMI_OIDC_CLIENT_SECRET", "AYUMI_OIDC_ALLOWED_DOMAINS",
      ], e.name)
    ])
    error_message = "no variable outside the list of the specification may be set: an unknown AYUMI_ variable stops the API"
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_EDGE"] == "none" && { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_TRUSTED_PROXY_HOPS"] == "1"
    error_message = "without an edge: AYUMI_EDGE=none and one trusted proxy hop"
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_CLOUD"] == "gcp" && { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_STORAGE"] == "firestore" && { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_FIRESTORE_DATABASE"] == "ayumi-prod-db"
    error_message = "cloud, storage and database"
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_PUBLIC_URL"] == "https://ayumi-prod-api-123456789012.asia-northeast1.run.app"
    error_message = "the public URL is the default host of the service, known before it exists"
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_LINK_SCHEMES"] == "exampleapp" && { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_URL_PATH_REDACT"] == "/users/*" && { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_ASSET_ORIGINS"] == "https://images.example.org"
    error_message = "lists are joined with commas"
  }

  assert {
    condition = alltrue([
      for e in google_cloud_run_v2_service.api.template[0].containers[0].env :
      length(e.value_source) == 1 if contains(["AYUMI_MASTER_SECRET", "AYUMI_TOKEN_SECRET", "AYUMI_IDENTITY_SECRET", "AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH", "AYUMI_RECOVERY_PASSWORD_HASH"], e.name)
    ])
    error_message = "secrets and password hashes are references to Secret Manager"
  }

  assert {
    condition = alltrue([
      for e in google_cloud_run_v2_service.api.template[0].containers[0].env :
      length(e.value_source) == 0 if !contains(["AYUMI_MASTER_SECRET", "AYUMI_TOKEN_SECRET", "AYUMI_IDENTITY_SECRET", "AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH", "AYUMI_RECOVERY_PASSWORD_HASH", "AYUMI_EDGE_SECRET"], e.name)
    ])
    error_message = "everything else is a plain value"
  }
}

run "database_is_protected_and_indexed" {
  command = plan

  assert {
    condition     = google_firestore_database.main.type == "FIRESTORE_NATIVE" && google_firestore_database.main.location_id == "asia-northeast1"
    error_message = "native mode in the chosen region"
  }

  assert {
    condition     = google_firestore_database.main.point_in_time_recovery_enablement == "POINT_IN_TIME_RECOVERY_ENABLED"
    error_message = "point-in-time recovery"
  }

  assert {
    condition     = google_firestore_database.main.delete_protection_state == "DELETE_PROTECTION_ENABLED" && google_firestore_database.main.deletion_policy == "ABANDON"
    error_message = "deletion protection is on by default"
  }

  assert {
    condition     = google_firestore_field.expires_at.field == "expiresAt" && google_firestore_field.expires_at.collection == "ayumi" && length(google_firestore_field.expires_at.ttl_config) == 1
    error_message = "time-to-live policy on expiresAt"
  }

  assert {
    condition     = google_firestore_field.data.field == "data" && length(google_firestore_field.data.index_config) == 1 && length(google_firestore_field.data.index_config[0].indexes) == 0
    error_message = "data is exempt from indexing"
  }

  assert {
    condition     = google_firestore_field.write_token.field == "w" && google_firestore_field.write_token.collection == "ayumi" && length(google_firestore_field.write_token.index_config) == 1 && length(google_firestore_field.write_token.index_config[0].indexes) == 0
    error_message = "the write token w is exempt from indexing like data"
  }

  assert {
    condition     = google_firestore_index.partition_ascending.fields[0].field_path == "pk" && google_firestore_index.partition_ascending.fields[1].field_path == "sk" && google_firestore_index.partition_ascending.fields[1].order == "ASCENDING"
    error_message = "ascending composite index"
  }

  assert {
    condition     = google_firestore_index.partition_descending.fields[0].field_path == "pk" && google_firestore_index.partition_descending.fields[1].field_path == "sk" && google_firestore_index.partition_descending.fields[1].order == "DESCENDING"
    error_message = "descending composite index"
  }
}

run "deletion_protection_can_be_switched_off" {
  command = plan

  variables {
    deletion_protection = false
  }

  assert {
    condition     = google_firestore_database.main.delete_protection_state == "DELETE_PROTECTION_DISABLED" && google_firestore_database.main.deletion_policy == "DELETE" && google_cloud_run_v2_service.api.deletion_protection == false && google_secret_manager_secret.this["master"].deletion_protection == false && google_storage_bucket.uploads.force_destroy == true
    error_message = "one switch for database, service, secrets and uploaded images"
  }
}

run "secrets_are_private_regional_and_write_only" {
  command = plan

  assert {
    condition     = alltrue([for key, secret in google_secret_manager_secret.this : length(secret.replication[0].user_managed) == 1 && secret.replication[0].user_managed[0].replicas[0].location == "asia-northeast1" && secret.deletion_protection == (key != "admin_password")])
    error_message = "secrets are kept in the chosen region and protected"
  }

  assert {
    condition     = google_secret_manager_secret_version.master.secret_data == null && google_secret_manager_secret_version.token.secret_data == null && google_secret_manager_secret_version.identity.secret_data == null && google_secret_manager_secret_version.admin_password[0].secret_data == null
    error_message = "no secret value is passed through a stored argument"
  }

  assert {
    condition     = google_secret_manager_secret_version.master.secret_data_wo_version == "1" && google_secret_manager_secret_version.token.secret_data_wo_version == "1" && google_secret_manager_secret_version.identity.secret_data_wo_version == "1" && google_secret_manager_secret_version.admin_password[0].secret_data_wo_version == "1"
    error_message = "write-only versions start at 1"
  }

  assert {
    condition     = !contains(keys(google_secret_manager_secret.this), "edge") && !contains(keys(google_secret_manager_secret.this), "recovery_password")
    error_message = "no edge secret without an edge and no recovery secret without a recovery"
  }
}

run "optional_secrets_can_be_switched_off_while_the_others_stay_protected" {
  command = plan

  variables {
    enable_edge            = true
    custom_domain          = "ayumi.example.com"
    recovery_owner_email   = "recover@example.com"
    recovery_password_hash = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  }

  assert {
    condition     = alltrue([for key in ["master", "token", "identity"] : google_secret_manager_secret.this[key].deletion_protection == true])
    error_message = "the secrets the data and the sign-in depend on are protected"
  }

  assert {
    condition     = google_secret_manager_secret.this["edge"].deletion_protection == false && google_secret_manager_secret.this["recovery_password"].deletion_protection == false && google_secret_manager_secret.this["admin_password"].deletion_protection == false
    error_message = "turning off the edge, removing a finished recovery or clearing the bootstrap owner deletes its secret instead of failing in the middle of the apply"
  }
}

run "raising_a_secret_version_changes_the_write_only_trigger_and_the_revision" {
  command = plan

  variables {
    secret_versions = { token = 3, identity = 2, admin_password = 4 }
  }

  assert {
    condition     = google_secret_manager_secret_version.token.secret_data_wo_version == "3" && google_secret_manager_secret_version.identity.secret_data_wo_version == "2" && google_secret_manager_secret_version.admin_password[0].secret_data_wo_version == "4"
    error_message = "the numbers drive the write-only versions"
  }

  assert {
    condition     = google_secret_manager_secret_version.master.secret_data_wo_version == "1"
    error_message = "the master secret has no entry and never changes"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.template[0].labels["secrets-revision"] == "t3-i2-e1-a4-r1-o1"
    error_message = "a new number makes a new revision, so the API restarts"
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["SECRETS_REVISION"] == "t3-i2-e1-a4-r1-o1"
    error_message = "the plain environment variable SECRETS_REVISION records every number (SPEC 19.1)"
  }
}

run "recovery_secret_exists_with_a_recovery" {
  command = plan

  variables {
    recovery_owner_email   = "recover@example.com"
    recovery_password_hash = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
    secret_versions        = { recovery_password = 2 }
  }

  assert {
    condition     = contains(keys(google_secret_manager_secret.this), "recovery_password") && google_secret_manager_secret_version.recovery_password[0].secret_data_wo_version == "2"
    error_message = "recovery secret with its own version"
  }
}

run "runtime_identity_has_no_wildcard_and_no_management_role" {
  command = plan

  assert {
    condition     = google_project_iam_member.database.role == "roles/datastore.user" && strcontains(google_project_iam_member.database.condition[0].expression, "projects/example-project-1/databases/ayumi-prod-db")
    error_message = "database role limited to the one database by a condition"
  }

  assert {
    condition     = alltrue([for key, binding in google_secret_manager_secret_iam_member.api_reads_secret : binding.role == "roles/secretmanager.secretAccessor" && startswith(binding.member, "serviceAccount:")])
    error_message = "read on each own secret, one binding per secret"
  }

  assert {
    condition     = length(google_secret_manager_secret_iam_member.api_reads_secret) == 4
    error_message = "four secrets without edge and recovery"
  }

  assert {
    condition     = google_cloud_run_v2_service_iam_member.invoker.member == "allUsers" && google_cloud_run_v2_service_iam_member.invoker.role == "roles/run.invoker"
    error_message = "the only public grant is the right to call the service"
  }
}

run "logs_have_retention_and_request_logs_are_excluded" {
  command = plan

  variables {
    log_retention_days = 14
  }

  assert {
    condition     = google_logging_project_bucket_config.api.retention_days == 14 && google_logging_project_bucket_config.api.location == "asia-northeast1"
    error_message = "retention of the dedicated log bucket"
  }

  assert {
    condition     = strcontains(google_logging_project_sink.api.filter, "NOT log_id(\"run.googleapis.com/requests\")") && strcontains(google_logging_project_sink.api.filter, "ayumi-prod-api")
    error_message = "the sink never routes request logs"
  }

  assert {
    condition     = strcontains(google_logging_project_exclusion.api_logs.filter, "ayumi-prod-api") && strcontains(google_logging_project_exclusion.api_logs.filter, "cloud_run_revision")
    error_message = "the default bucket excludes the logs of this service"
  }
}

run "registry_is_immutable_and_trimmed" {
  command = plan

  assert {
    condition     = google_artifact_registry_repository.images[0].docker_config[0].immutable_tags == true && google_artifact_registry_repository.images[0].format == "DOCKER"
    error_message = "tags cannot be moved"
  }

  assert {
    condition     = length(google_artifact_registry_repository.images[0].cleanup_policies) == 2
    error_message = "old images expire"
  }
}

run "labels_reach_every_resource_that_has_them" {
  command = plan

  variables {
    labels = { team = "platform" }
  }

  assert {
    condition     = google_cloud_run_v2_service.api.labels["team"] == "platform" && google_cloud_run_v2_service.api.labels["env"] == "prod" && google_cloud_run_v2_service.api.labels["application"] == "ayumi"
    error_message = "service labels"
  }

  assert {
    condition     = google_secret_manager_secret.this["master"].labels["team"] == "platform" && google_artifact_registry_repository.images[0].labels["env-kind"] == "production" && google_storage_bucket.uploads.labels["team"] == "platform"
    error_message = "secret, registry and image bucket labels"
  }

  assert {
    condition     = google_cloud_run_v2_service.api.template[0].labels["team"] == "platform"
    error_message = "revision labels"
  }
}

run "the_stack_labels_win_over_operator_labels" {
  command = plan

  variables {
    labels = { env = "other" }
  }

  assert {
    condition     = google_cloud_run_v2_service.api.labels["env"] == "prod"
    error_message = "an operator label cannot overwrite the environment label"
  }
}

run "an_empty_list_reaches_the_api_as_an_empty_value" {
  command = plan

  variables {
    url_query_allowlist = []
    pii_keys            = []
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_URL_QUERY_ALLOWLIST"] == "" && { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_PII_KEYS"] == ""
    error_message = "an empty list is the empty value, not the API default (SPEC 18.1, 19.1)"
  }
}

run "the_default_query_allowlist_is_the_five_utm_names" {
  command = plan

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_URL_QUERY_ALLOWLIST"] == "utm_source,utm_medium,utm_campaign,utm_term,utm_content"
    error_message = "the default keeps the five utm_ parameters"
  }
}

run "no_bootstrap_owner_when_admin_email_is_empty" {
  command = plan

  variables {
    admin_email         = ""
    admin_password_hash = null
  }

  assert {
    condition     = !contains(keys(google_secret_manager_secret.this), "admin_password") && length(google_secret_manager_secret_version.admin_password) == 0
    error_message = "no bootstrap hash secret without a bootstrap owner"
  }

  assert {
    condition     = length([for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name if startswith(e.name, "AYUMI_BOOTSTRAP_ADMIN_")]) == 0
    error_message = "no bootstrap variable reaches the API without a bootstrap owner"
  }
}

run "uploaded_images_are_in_a_private_bucket_that_only_the_service_account_uses" {
  command = plan

  assert {
    condition = (
      google_storage_bucket.uploads.name == "ayumi-prod-uploads-${substr(sha256("example-project-1/ayumi/prod"), 0, 8)}" &&
      google_storage_bucket.uploads.location == var.region &&
      google_storage_bucket.uploads.uniform_bucket_level_access == true &&
      google_storage_bucket.uploads.public_access_prevention == "enforced" &&
      google_storage_bucket.uploads.versioning[0].enabled == false &&
      google_storage_bucket.uploads.soft_delete_policy[0].retention_duration_seconds == 0 &&
      google_storage_bucket.uploads.force_destroy == false
    )
    error_message = "the image bucket is regional, private, not versioned, keeps no deleted object and is protected by default"
  }

  assert {
    condition = (
      google_storage_bucket_iam_member.api_uploads.role == "roles/storage.objectUser" &&
      google_storage_bucket_iam_member.api_uploads.bucket == google_storage_bucket.uploads.name &&
      startswith(google_storage_bucket_iam_member.api_uploads.member, "serviceAccount:")
    )
    error_message = "the service account holds the object role on the one bucket and nowhere else (SEC-43)"
  }

  assert {
    condition     = length(regexall("roles/storage", file("iam.tf"))) == 1 && contains(keys(google_project_service.required), "storage.googleapis.com")
    error_message = "no project-wide storage role, and the storage API is enabled"
  }

  assert {
    condition = (
      { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_OBJECT_STORAGE"] == "gcs" &&
      { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_GCS_BUCKET"] == google_storage_bucket.uploads.name &&
      { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_IMAGE_TOTAL_MB"] == "100" &&
      output.uploaded_image_store == google_storage_bucket.uploads.name
    )
    error_message = "the API knows its image bucket and the total, and the output names the bucket"
  }
}

run "single_sign_on_reaches_the_api_with_its_secret_in_secret_manager" {
  command = plan

  variables {
    oidc_issuer          = "https://id.example.com/tenant"
    oidc_client_id       = "ayumi-console"
    oidc_allowed_domains = ["example.com"]
    oidc_client_secret   = "client-secret-0123456789"
    password_sign_in     = "off"
    secret_versions      = { oidc_client_secret = 2 }
  }

  assert {
    condition = (
      { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_OIDC_ISSUER"] == "https://id.example.com/tenant" &&
      { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_OIDC_CLIENT_ID"] == "ayumi-console" &&
      { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_OIDC_ALLOWED_DOMAINS"] == "example.com" &&
      { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_PASSWORD_SIGN_IN"] == "off"
    )
    error_message = "the settings of single sign-on reach the API"
  }

  assert {
    condition = (
      google_secret_manager_secret.this["oidc_client"].secret_id == "ayumi-prod-oidc-client-secret" &&
      google_secret_manager_secret_version.oidc_client_secret[0].secret_data_wo_version == "2" &&
      length([for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e if e.name == "AYUMI_OIDC_CLIENT_SECRET" && e.value == null]) == 1
    )
    error_message = "the client secret is a write-only secret read through a secret reference, never a plain value (SEC-44)"
  }
}

run "without_single_sign_on_there_is_no_client_secret" {
  command = plan

  assert {
    condition     = !contains(keys(google_secret_manager_secret.this), "oidc_client") && length(google_secret_manager_secret_version.oidc_client_secret) == 0
    error_message = "no client secret without an issuer"
  }
}
