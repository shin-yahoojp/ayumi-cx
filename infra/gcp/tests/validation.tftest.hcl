mock_provider "google" {
  mock_data "google_project" {
    defaults = {
      number = "123456789012"
    }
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


run "rejects_bad_env_1" {
  command = plan

  variables {
    env = "Prod"
  }

  expect_failures = [var.env]
}

run "rejects_bad_env_2" {
  command = plan

  variables {
    env = "a"
  }

  expect_failures = [var.env]
}

run "rejects_bad_env_3" {
  command = plan

  variables {
    env = "prod-"
  }

  expect_failures = [var.env]
}

run "rejects_bad_env_4" {
  command = plan

  variables {
    env = "abcdefghijklmnopq"
  }

  expect_failures = [var.env]
}

run "rejects_bad_env_kind_1" {
  command = plan

  variables {
    env_kind = "live"
  }

  expect_failures = [var.env_kind]
}

run "rejects_bad_project_1" {
  command = plan

  variables {
    project = "Ayumi"
  }

  expect_failures = [var.project]
}

run "rejects_bad_project_2" {
  command = plan

  variables {
    project = "a"
  }

  expect_failures = [var.project]
}

run "rejects_bad_project_3" {
  command = plan

  variables {
    project = "abcdefghijk"
  }

  expect_failures = [var.project]
}

run "rejects_bad_region_1" {
  command = plan

  variables {
    region = "Tokyo"
  }

  expect_failures = [var.region]
}

run "rejects_bad_gcp_project_id_1" {
  command = plan

  variables {
    gcp_project_id = "Example_Project"
  }

  expect_failures = [var.gcp_project_id]
}

run "rejects_bad_gcp_project_id_2" {
  command = plan

  variables {
    gcp_project_id = "abc"
  }

  expect_failures = [var.gcp_project_id]
}

run "rejects_bad_admin_email_1" {
  command = plan

  variables {
    admin_email = "not-an-address"
  }

  expect_failures = [var.admin_email]
}

run "rejects_bad_admin_email_2" {
  command = plan

  variables {
    admin_email = "a@b.com,c@d.com"
  }

  expect_failures = [var.admin_email]
}

run "rejects_bad_recovery_owner_email_1" {
  command = plan

  variables {
    recovery_owner_email = "nobody"
  }

  expect_failures = [var.recovery_owner_email]
}

run "rejects_bad_admin_password_hash_1" {
  command = plan

  variables {
    admin_password_hash = "plain-text-password"
  }

  expect_failures = [var.admin_password_hash]
}

run "rejects_bad_timezone_1" {
  command = plan

  variables {
    timezone = "Not A Zone"
  }

  expect_failures = [var.timezone]
}

run "rejects_bad_custom_domain_1" {
  command = plan

  variables {
    custom_domain = "Example.COM"
  }

  expect_failures = [var.custom_domain]
}

run "rejects_bad_custom_domain_2" {
  command = plan

  variables {
    custom_domain = "https://ayumi.example.com"
  }

  expect_failures = [var.custom_domain]
}

run "rejects_bad_mfa_1" {
  command = plan

  variables {
    mfa = "off"
  }

  expect_failures = [var.mfa]
}

run "rejects_bad_publish_approval_1" {
  command = plan

  variables {
    publish_approval = "optional"
  }

  expect_failures = [var.publish_approval]
}

run "rejects_bad_identity_verification_1" {
  command = plan

  variables {
    identity_verification = "none"
  }

  expect_failures = [var.identity_verification]
}

run "rejects_bad_live_feed_1" {
  command = plan

  variables {
    live_feed = "yes"
  }

  expect_failures = [var.live_feed]
}

run "rejects_bad_allowed_origins_1" {
  command = plan

  variables {
    allowed_origins = ["http://www.example.com"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_bad_allowed_origins_2" {
  command = plan

  variables {
    allowed_origins = ["https://*.example.com"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_bad_allowed_origins_3" {
  command = plan

  variables {
    allowed_origins = ["https://www.example.com/path"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_bad_allowed_origins_4" {
  command = plan

  variables {
    allowed_origins = []
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_bad_asset_origins_1" {
  command = plan

  variables {
    asset_origins = ["https://images.example.org/"]
  }

  expect_failures = [var.asset_origins]
}

run "rejects_bad_link_schemes_1" {
  command = plan

  variables {
    link_schemes = ["javascript"]
  }

  expect_failures = [var.link_schemes]
}

run "rejects_bad_link_schemes_2" {
  command = plan

  variables {
    link_schemes = ["MyApp"]
  }

  expect_failures = [var.link_schemes]
}

run "rejects_bad_link_schemes_3" {
  command = plan

  variables {
    link_schemes = ["tel"]
  }

  expect_failures = [var.link_schemes]
}

run "rejects_bad_pii_keys_1" {
  command = plan

  variables {
    pii_keys = ["a,b"]
  }

  expect_failures = [var.pii_keys]
}

run "rejects_bad_pii_plain_keys_1" {
  command = plan

  variables {
    pii_plain_keys = [""]
  }

  expect_failures = [var.pii_plain_keys]
}

run "rejects_bad_url_query_allowlist_1" {
  command = plan

  variables {
    url_query_allowlist = ["a,b"]
  }

  expect_failures = [var.url_query_allowlist]
}

run "rejects_bad_url_path_redact_1" {
  command = plan

  variables {
    url_path_redact = ["/a,/b"]
  }

  expect_failures = [var.url_path_redact]
}

run "rejects_bad_event_retention_days_1" {
  command = plan

  variables {
    event_retention_days = 0
  }

  expect_failures = [var.event_retention_days]
}

run "rejects_bad_event_retention_days_2" {
  command = plan

  variables {
    event_retention_days = 3651
  }

  expect_failures = [var.event_retention_days]
}

run "rejects_bad_event_retention_days_3" {
  command = plan

  variables {
    event_retention_days = 1.5
  }

  expect_failures = [var.event_retention_days]
}

run "rejects_bad_profile_retention_days_1" {
  command = plan

  variables {
    profile_retention_days = 29
  }

  expect_failures = [var.profile_retention_days]
}

run "rejects_bad_counter_shards_1" {
  command = plan

  variables {
    counter_shards = 17
  }

  expect_failures = [var.counter_shards]
}

run "rejects_bad_counter_shards_2" {
  command = plan

  variables {
    counter_shards = 0
  }

  expect_failures = [var.counter_shards]
}

run "rejects_bad_memory_mb_1" {
  command = plan

  variables {
    memory_mb = 256
  }

  expect_failures = [var.memory_mb]
}

run "rejects_bad_memory_mb_2" {
  command = plan

  variables {
    memory_mb = 8192
  }

  expect_failures = [var.memory_mb]
}

run "rejects_bad_max_instances_1" {
  command = plan

  variables {
    max_instances = 0
  }

  expect_failures = [var.max_instances]
}

run "rejects_bad_max_request_concurrency_1" {
  command = plan

  variables {
    max_request_concurrency = 41
  }

  expect_failures = [var.max_request_concurrency]
}

run "rejects_bad_max_request_concurrency_2" {
  command = plan

  variables {
    max_request_concurrency = 0
  }

  expect_failures = [var.max_request_concurrency]
}

run "rejects_bad_log_retention_days_1" {
  command = plan

  variables {
    log_retention_days = 0
  }

  expect_failures = [var.log_retention_days]
}

run "rejects_bad_client_keys_1" {
  command = plan

  variables {
    client_keys = {}
  }

  expect_failures = [var.client_keys]
}

run "rejects_bad_client_keys_flutter" {
  command = plan

  variables {
    client_keys = { ios = "ck_ios_0123456789abcdef0123456789abcdef", flutter = "ck_flutter_0123456789abcdef0123456789abcdef" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_bad_client_keys_2" {
  command = plan

  variables {
    client_keys = { desktop = "ck_desktop_0123456789abcdef0123456789abcdef" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_bad_client_keys_3" {
  command = plan

  variables {
    client_keys = { web = "ck_ios_0123456789abcdef0123456789abcdef" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_bad_client_keys_4" {
  command = plan

  variables {
    client_keys = { web = "ck_web_XYZ" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_bad_labels_1" {
  command = plan

  variables {
    labels = { Team = "x" }
  }

  expect_failures = [var.labels]
}

run "rejects_bad_labels_2" {
  command = plan

  variables {
    labels = { team = "Platform Team" }
  }

  expect_failures = [var.labels]
}

run "rejects_bad_secret_versions_1" {
  command = plan

  variables {
    secret_versions = { master = 2 }
  }

  expect_failures = [var.secret_versions]
}

run "rejects_bad_secret_versions_2" {
  command = plan

  variables {
    secret_versions = { token = 0 }
  }

  expect_failures = [var.secret_versions]
}

run "rejects_bad_secret_versions_3" {
  command = plan

  variables {
    secret_versions = { token = 1.5 }
  }

  expect_failures = [var.secret_versions]
}

run "rejects_bad_api_image_tag_1" {
  command = plan

  variables {
    api_image_tag = "latest"
  }

  expect_failures = [var.api_image_tag]
}

run "rejects_bad_api_image_tag_2" {
  command = plan

  variables {
    api_image_tag = "bad tag"
  }

  expect_failures = [var.api_image_tag]
}

run "rejects_bad_api_image_1" {
  command = plan

  variables {
    api_image = "europe-docker.pkg.dev/p/r/api:latest"
  }

  expect_failures = [var.api_image]
}

run "rejects_bad_api_image_2" {
  command = plan

  variables {
    api_image = "europe-docker.pkg.dev/p/r/api"
  }

  expect_failures = [var.api_image]
}

run "rejects_bad_api_image_3" {
  command = plan

  variables {
    api_image = "api image:1"
  }

  expect_failures = [var.api_image]
}

run "rejects_a_recovery_address_without_a_hash" {
  command = plan

  variables {
    recovery_owner_email = "recover@example.com"
  }

  expect_failures = [var.recovery_password_hash]
}

run "rejects_a_recovery_hash_without_an_address" {
  command = plan

  variables {
    recovery_password_hash = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  }

  expect_failures = [var.recovery_password_hash]
}

run "rejects_a_malformed_recovery_hash" {
  command = plan

  variables {
    recovery_owner_email   = "recover@example.com"
    recovery_password_hash = "x"
  }

  expect_failures = [var.recovery_password_hash]
}

run "rejects_the_edge_without_a_custom_domain" {
  command = plan

  variables {
    enable_edge = true
  }

  expect_failures = [var.enable_edge]
}

run "rejects_the_waf_without_an_edge" {
  command = plan

  variables {
    enable_waf = true
  }

  expect_failures = [var.enable_waf]
}

run "rejects_a_custom_domain_without_an_edge" {
  command = plan

  variables {
    custom_domain = "ayumi.example.com"
  }

  expect_failures = [google_cloud_run_v2_service.api]
}

run "rejects_a_deployment_without_an_image" {
  command = plan

  variables {
    api_image_tag = ""
  }

  expect_failures = [google_cloud_run_v2_service.api]
}

run "rejects_an_external_registry_without_an_image" {
  command = plan

  variables {
    create_registry = false
  }

  expect_failures = [google_cloud_run_v2_service.api]
}

run "rejects_a_manifest_that_names_a_foreign_file" {
  command = plan

  variables {
    static_dir = "tests/fixtures/bad"
  }

  expect_failures = [output.snippet_url, output.snippet_integrity]
}

run "accepts_a_complete_valid_input" {
  command = plan

  variables {
    link_schemes    = ["exampleapp"]
    asset_origins   = ["https://images.example.org:8443"]
    timezone        = "Asia/Tokyo"
    labels          = { team = "platform", cost-center = "a1" }
    secret_versions = { token = 2 }
  }

  assert {
    condition     = output.public_url != ""
    error_message = "valid input is accepted"
  }
}

run "rejects_admin_password_hash_without_admin_email" {
  command = plan

  variables {
    admin_email = ""
  }

  expect_failures = [var.admin_password_hash]
}

run "rejects_admin_email_without_admin_password_hash" {
  command = plan

  variables {
    admin_password_hash = null
  }

  expect_failures = [var.admin_password_hash]
}

run "rejects_a_waf_limit_below_two" {
  command = plan

  variables {
    waf_requests_per_minute = 1
  }

  expect_failures = [var.waf_requests_per_minute]
}

run "rejects_a_fractional_waf_limit" {
  command = plan

  variables {
    waf_requests_per_minute = 2.5
  }

  expect_failures = [var.waf_requests_per_minute]
}

run "rejects_a_waf_limit_above_the_maximum" {
  command = plan

  variables {
    waf_requests_per_minute = 400000001
  }

  expect_failures = [var.waf_requests_per_minute]
}

run "rejects_an_existing_policy_without_an_edge" {
  command = plan

  variables {
    waf_policy_id = "projects/shared-security/global/securityPolicies/shared-edge"
  }

  expect_failures = [var.waf_policy_id]
}

run "rejects_an_existing_policy_with_the_waf_off" {
  command = plan

  variables {
    enable_edge   = true
    custom_domain = "ayumi.example.com"
    enable_waf    = false
    waf_policy_id = "projects/shared-security/global/securityPolicies/shared-edge"
  }

  expect_failures = [var.waf_policy_id]
}

run "rejects_a_policy_id_of_another_shape" {
  command = plan

  variables {
    enable_edge   = true
    custom_domain = "ayumi.example.com"
    waf_policy_id = "https://example.com/shared-edge"
  }

  expect_failures = [var.waf_policy_id]
}

run "rejects_production_without_admin_addresses" {
  command = plan

  variables {
    admin_allowed_addresses = []
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "rejects_an_admin_address_without_a_prefix" {
  command = plan

  variables {
    admin_allowed_addresses = ["203.0.113.7"]
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "rejects_an_admin_range_with_host_bits" {
  command = plan

  variables {
    admin_allowed_addresses = ["203.0.113.7/24"]
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "rejects_an_admin_range_with_leading_zeros" {
  command = plan

  variables {
    admin_allowed_addresses = ["010.0.0.0/8"]
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "rejects_an_ipv4_admin_prefix_beyond_32" {
  command = plan

  variables {
    admin_allowed_addresses = ["203.0.113.0/33"]
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "rejects_an_ipv6_admin_range_with_host_bits" {
  command = plan

  variables {
    admin_allowed_addresses = ["2001:db8::1/64"]
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "rejects_an_ipv6_admin_prefix_beyond_128" {
  command = plan

  variables {
    admin_allowed_addresses = ["2001:db8::/129"]
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "rejects_an_admin_range_with_an_embedded_ipv4_part" {
  command = plan

  variables {
    admin_allowed_addresses = ["::ffff:192.0.2.0/120"]
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "rejects_an_admin_range_that_is_not_an_address" {
  command = plan

  variables {
    admin_allowed_addresses = ["example.com/24"]
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "rejects_more_than_50_admin_ranges" {
  command = plan

  variables {
    admin_allowed_addresses = [for n in range(51) : "192.0.2.${n}/32"]
  }

  expect_failures = [var.admin_allowed_addresses]
}

run "accepts_admin_ranges_at_the_ends_and_passes_them_comma_joined" {
  command = plan

  variables {
    admin_allowed_addresses = ["192.0.2.1/32", "2001:DB8::1/128", "0.0.0.0/0", "::/0"]
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_ADMIN_ALLOWED_ADDRESSES"] == "192.0.2.1/32,2001:DB8::1/128,0.0.0.0/0,::/0"
    error_message = "the API receives the ranges comma-joined"
  }

  assert {
    condition     = !anytrue([for item in output.warnings : strcontains(item, "SEC-26")])
    error_message = "listed ranges need no warning"
  }
}

run "warns_outside_production_without_admin_ranges" {
  command = plan

  variables {
    env_kind                = "staging"
    admin_allowed_addresses = []
  }

  assert {
    condition     = { for e in google_cloud_run_v2_service.api.template[0].containers[0].env : e.name => e.value }["AYUMI_ADMIN_ALLOWED_ADDRESSES"] == ""
    error_message = "an empty list reaches the API as an empty value"
  }

  assert {
    condition     = anytrue([for item in output.warnings : strcontains(item, "SEC-26") && strcontains(item, "every address")])
    error_message = "an unrestricted admin API must be named in the warnings"
  }
}

run "rejects_an_uploaded_image_total_above_the_maximum" {
  command = plan

  variables {
    uploaded_image_total_mb = 1001
  }

  expect_failures = [var.uploaded_image_total_mb]
}

run "rejects_a_negative_uploaded_image_total" {
  command = plan

  variables {
    uploaded_image_total_mb = -1
  }

  expect_failures = [var.uploaded_image_total_mb]
}

run "rejects_a_fractional_uploaded_image_total" {
  command = plan

  variables {
    uploaded_image_total_mb = 1.5
  }

  expect_failures = [var.uploaded_image_total_mb]
}

run "rejects_an_issuer_that_is_not_https" {
  command = plan

  variables {
    oidc_issuer        = "http://id.example.com"
    oidc_client_id     = "ayumi"
    oidc_client_secret = "client-secret"
  }

  expect_failures = [var.oidc_issuer]
}

run "rejects_an_issuer_with_a_query" {
  command = plan

  variables {
    oidc_issuer        = "https://id.example.com/?tenant=1"
    oidc_client_id     = "ayumi"
    oidc_client_secret = "client-secret"
  }

  expect_failures = [var.oidc_issuer]
}

run "an_issuer_requires_a_client_id_and_a_client_secret" {
  command = plan

  variables {
    oidc_issuer = "https://id.example.com"
  }

  expect_failures = [var.oidc_client_id, var.oidc_client_secret]
}

run "a_client_secret_requires_an_issuer" {
  command = plan

  variables {
    oidc_client_secret = "client-secret"
  }

  expect_failures = [var.oidc_client_secret]
}

run "allowed_domains_require_single_sign_on" {
  command = plan

  variables {
    oidc_allowed_domains = ["example.com"]
  }

  expect_failures = [var.oidc_allowed_domains]
}

run "rejects_an_upper_case_allowed_domain" {
  command = plan

  variables {
    oidc_issuer          = "https://id.example.com"
    oidc_client_id       = "ayumi"
    oidc_client_secret   = "client-secret"
    oidc_allowed_domains = ["Example.com"]
  }

  expect_failures = [var.oidc_allowed_domains]
}

run "password_sign_in_off_requires_single_sign_on" {
  command = plan

  variables {
    password_sign_in = "off"
  }

  expect_failures = [var.password_sign_in]
}
