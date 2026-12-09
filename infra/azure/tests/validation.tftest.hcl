mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = {
      tenant_id       = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
      object_id       = "99999999-8888-7777-6666-555555555555"
      client_id       = "12345678-1234-1234-1234-123456789012"
      subscription_id = "11111111-2222-3333-4444-555555555555"
    }
  }

  mock_resource "azurerm_user_assigned_identity" {
    defaults = {
      principal_id = "77777777-6666-5555-4444-333333333333"
      client_id    = "22222222-6666-5555-4444-333333333333"
      tenant_id    = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
      id           = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id"
    }
  }
}
mock_provider "time" {}

variables {
  admin_allowed_addresses = ["203.0.113.0/24", "2001:db8::/32"]
  subscription_id         = "11111111-2222-3333-4444-555555555555"
  env                     = "prod-eu"
  env_kind                = "production"
  project                 = "acme"
  admin_email             = "owner@example.com"
  admin_password_hash     = "scrypt.17.8.1.c2FsdHNhbHRzYWx0c2FsdA.aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
  client_keys             = { web = "ck_web_0123456789abcdef0123456789abcdef" }
  static_dir              = "./tests/fixtures/static"
  api_image_tag           = "build-1"
}

run "rejects_subscription_id" {
  command = plan

  variables {
    subscription_id = "not-a-guid"
  }

  expect_failures = [var.subscription_id]
}

run "rejects_project_uppercase" {
  command = plan

  variables {
    project = "Acme"
  }

  expect_failures = [var.project]
}

run "rejects_project_too_long" {
  command = plan

  variables {
    project = "abcdefghijk"
  }

  expect_failures = [var.project]
}

run "rejects_project_digit_first" {
  command = plan

  variables {
    project = "1acme"
  }

  expect_failures = [var.project]
}

run "rejects_env_uppercase" {
  command = plan

  variables {
    env = "Prod"
  }

  expect_failures = [var.env]
}

run "rejects_env_trailing_hyphen" {
  command = plan

  variables {
    env = "prod-"
  }

  expect_failures = [var.env]
}

run "rejects_env_too_long" {
  command = plan

  variables {
    env = "abcdefghijklmnopq"
  }

  expect_failures = [var.env]
}

run "rejects_env_kind" {
  command = plan

  variables {
    env_kind = "live"
  }

  expect_failures = [var.env_kind]
}

run "rejects_region" {
  command = plan

  variables {
    region = "Japan East"
  }

  expect_failures = [var.region]
}

run "rejects_image_tag_latest" {
  command = plan

  variables {
    api_image_tag = "latest"
  }

  expect_failures = [var.api_image_tag]
}

run "rejects_image_tag_characters" {
  command = plan

  variables {
    api_image_tag = "a b"
  }

  expect_failures = [var.api_image_tag]
}

run "rejects_image_reference" {
  command = plan

  variables {
    api_image = "not an image"
  }

  expect_failures = [var.api_image]
}

run "rejects_image_reference_latest" {
  command = plan

  variables {
    api_image = "example.azurecr.io/api:latest"
  }

  expect_failures = [var.api_image]
}

run "rejects_custom_domain_syntax" {
  command = plan

  variables {
    enable_edge   = true
    custom_domain = "https://console.example.com"
  }

  expect_failures = [var.custom_domain]
}

run "rejects_custom_domain_without_edge" {
  command = plan

  variables {
    custom_domain = "console.example.com"
  }

  expect_failures = [var.custom_domain]
}

run "rejects_waf_without_edge" {
  command = plan

  variables {
    enable_waf = true
  }

  expect_failures = [var.enable_waf]
}

run "rejects_admin_email" {
  command = plan

  variables {
    admin_email = "nobody"
  }

  expect_failures = [var.admin_email]
}

run "rejects_recovery_email" {
  command = plan

  variables {
    recovery_owner_email = "nobody"
  }

  expect_failures = [var.recovery_owner_email]
}

run "rejects_timezone" {
  command = plan

  variables {
    timezone = "Tokyo; drop"
  }

  expect_failures = [var.timezone]
}

run "rejects_mfa" {
  command = plan

  variables {
    mfa = "never"
  }

  expect_failures = [var.mfa]
}

run "rejects_publish_approval" {
  command = plan

  variables {
    publish_approval = "maybe"
  }

  expect_failures = [var.publish_approval]
}

run "rejects_identity_verification" {
  command = plan

  variables {
    identity_verification = "none"
  }

  expect_failures = [var.identity_verification]
}

run "rejects_live_feed" {
  command = plan

  variables {
    live_feed = "auto"
  }

  expect_failures = [var.live_feed]
}

run "rejects_allowed_origin_http" {
  command = plan

  variables {
    allowed_origins = ["http://www.example.com"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_allowed_origin_wildcard" {
  command = plan

  variables {
    allowed_origins = ["https://*.example.com"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_allowed_origin_path" {
  command = plan

  variables {
    allowed_origins = ["https://www.example.com/path"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_asset_origin_http" {
  command = plan

  variables {
    asset_origins = ["http://img.example.org"]
  }

  expect_failures = [var.asset_origins]
}

run "rejects_link_scheme_syntax" {
  command = plan

  variables {
    link_schemes = ["Bad Scheme"]
  }

  expect_failures = [var.link_schemes]
}

run "rejects_link_scheme_refused" {
  command = plan

  variables {
    link_schemes = ["javascript"]
  }

  expect_failures = [var.link_schemes]
}

run "rejects_pii_keys" {
  command = plan

  variables {
    pii_keys = ["a,b"]
  }

  expect_failures = [var.pii_keys]
}

run "rejects_pii_plain_keys" {
  command = plan

  variables {
    pii_plain_keys = ["a b"]
  }

  expect_failures = [var.pii_plain_keys]
}

run "rejects_url_query_allowlist" {
  command = plan

  variables {
    url_query_allowlist = ["a,b"]
  }

  expect_failures = [var.url_query_allowlist]
}

run "rejects_url_path_redact" {
  command = plan

  variables {
    url_path_redact = ["a b"]
  }

  expect_failures = [var.url_path_redact]
}

run "rejects_event_retention_zero" {
  command = plan

  variables {
    event_retention_days = 0
  }

  expect_failures = [var.event_retention_days]
}

run "rejects_event_retention_large" {
  command = plan

  variables {
    event_retention_days = 3651
  }

  expect_failures = [var.event_retention_days]
}

run "rejects_profile_retention_small" {
  command = plan

  variables {
    profile_retention_days = 29
  }

  expect_failures = [var.profile_retention_days]
}

run "rejects_counter_shards_zero" {
  command = plan

  variables {
    counter_shards = 0
  }

  expect_failures = [var.counter_shards]
}

run "rejects_counter_shards_large" {
  command = plan

  variables {
    counter_shards = 17
  }

  expect_failures = [var.counter_shards]
}

run "rejects_memory_below_minimum" {
  command = plan

  variables {
    memory_mb = 256
  }

  expect_failures = [var.memory_mb]
}

run "rejects_memory_not_multiple" {
  command = plan

  variables {
    memory_mb = 1000
  }

  expect_failures = [var.memory_mb]
}

run "rejects_max_instances_zero" {
  command = plan

  variables {
    max_instances = 0
  }

  expect_failures = [var.max_instances]
}

run "rejects_max_instances_fraction" {
  command = plan

  variables {
    max_instances = 1.5
  }

  expect_failures = [var.max_instances]
}

run "rejects_log_retention_small" {
  command = plan

  variables {
    log_retention_days = 7
  }

  expect_failures = [var.log_retention_days]
}

run "rejects_log_retention_large" {
  command = plan

  variables {
    log_retention_days = 731
  }

  expect_failures = [var.log_retention_days]
}

run "rejects_client_keys_empty" {
  command = plan

  variables {
    client_keys = {}
  }

  expect_failures = [var.client_keys]
}

run "rejects_client_keys_flutter" {
  command = plan

  variables {
    client_keys = { ios = "ck_ios_0123456789abcdef0123456789abcdef", flutter = "ck_flutter_0123456789abcdef0123456789abcdef" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_client_keys_platform" {
  command = plan

  variables {
    client_keys = { desktop = "ck_desktop_0123456789abcdef0123456789abcdef" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_client_keys_shape" {
  command = plan

  variables {
    client_keys = { web = "ck_ios_0123456789abcdef0123456789abcdef" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_secret_versions_key" {
  command = plan

  variables {
    secret_versions = { master = 2 }
  }

  expect_failures = [var.secret_versions]
}

run "rejects_secret_versions_zero" {
  command = plan

  variables {
    secret_versions = { token = 0 }
  }

  expect_failures = [var.secret_versions]
}

run "rejects_secret_versions_fraction" {
  command = plan

  variables {
    secret_versions = { edge = 1.5 }
  }

  expect_failures = [var.secret_versions]
}

run "rejects_a_malformed_admin_hash" {
  command = plan

  variables {
    admin_password_hash = "plain-text-password"
  }

  expect_failures = [var.admin_password_hash]
}

run "rejects_a_malformed_recovery_hash" {
  command = plan

  variables {
    recovery_owner_email   = "recover@example.com"
    recovery_password_hash = "plain-text-password"
  }

  expect_failures = [var.recovery_password_hash]
}

run "accepts_the_documented_inputs" {
  command = plan

  variables {
    enable_edge     = true
    custom_domain   = "console.example.com"
    allowed_origins = ["https://www.example.com", "https://localhost:8443"]
    link_schemes    = ["exampleapp"]
    secret_versions = { token = 2 }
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
    admin_password_hash = ""
  }

  expect_failures = [var.admin_password_hash]
}

run "rejects_max_request_concurrency_above_40" {
  command = plan

  variables {
    max_request_concurrency = 41
  }

  expect_failures = [var.max_request_concurrency]
}

run "rejects_max_request_concurrency_zero" {
  command = plan

  variables {
    max_request_concurrency = 0
  }

  expect_failures = [var.max_request_concurrency]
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
    waf_policy_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/shared-security/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/sharededge"
  }

  expect_failures = [var.waf_policy_id]
}

run "rejects_an_existing_policy_with_the_waf_off" {
  command = plan

  variables {
    enable_edge   = true
    enable_waf    = false
    waf_policy_id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/shared-security/providers/Microsoft.Network/frontDoorWebApplicationFirewallPolicies/sharededge"
  }

  expect_failures = [var.waf_policy_id]
}

run "rejects_a_policy_id_of_another_shape" {
  command = plan

  variables {
    enable_edge   = true
    waf_policy_id = "sharededge"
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
    condition     = local.api_plain_env["AYUMI_ADMIN_ALLOWED_ADDRESSES"] == "192.0.2.1/32,2001:DB8::1/128,0.0.0.0/0,::/0"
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
    condition     = local.api_plain_env["AYUMI_ADMIN_ALLOWED_ADDRESSES"] == ""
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
