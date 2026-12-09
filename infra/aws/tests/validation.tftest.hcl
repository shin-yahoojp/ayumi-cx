mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "123456789012"
    }
  }

  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
}

mock_provider "aws" {
  alias = "global"
}

mock_provider "archive" {}


variables {
  admin_allowed_addresses = ["203.0.113.0/24", "2001:db8::/32"]
  env                     = "prod"
  env_kind                = "production"
  project                 = "ayumi"
  region                  = "ap-northeast-1"

  custom_domain       = "ayumi.example.com"
  acm_certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/11111111-2222-3333-4444-555555555555"

  client_keys = {
    web = "ck_web_0123456789abcdef0123456789abcdef"
  }

  static_dir         = "tests/fixtures/static"
  lambda_package_dir = "tests/fixtures/lambda"
}

run "rejects_a_bad_env" {
  command = plan

  variables {
    env = "Prod"
  }

  expect_failures = [var.env]
}

run "rejects_an_env_that_is_too_long" {
  command = plan

  variables {
    env = "abcdefghijklmnopq"
  }

  expect_failures = [var.env]
}

run "rejects_an_unknown_kind" {
  command = plan

  variables {
    env_kind = "live"
  }

  expect_failures = [var.env_kind]
}

run "rejects_a_bad_project" {
  command = plan

  variables {
    project = "Ayumi"
  }

  expect_failures = [var.project]
}

run "rejects_a_project_with_a_hyphen" {
  command = plan

  variables {
    project = "my-app"
  }

  expect_failures = [var.project]
}

run "rejects_a_bad_region" {
  command = plan

  variables {
    region = "tokyo"
  }

  expect_failures = [var.region]
}

run "rejects_a_bad_admin_email" {
  command = plan

  variables {
    admin_email = "not an address"
  }

  expect_failures = [var.admin_email]
}

run "rejects_a_bad_recovery_email" {
  command = plan

  variables {
    recovery_owner_email = "a@b@c"
  }

  expect_failures = [var.recovery_owner_email]
}

run "rejects_a_bad_timezone" {
  command = plan

  variables {
    timezone = "Not A Zone"
  }

  expect_failures = [var.timezone]
}

run "rejects_a_bad_custom_domain" {
  command = plan

  variables {
    custom_domain = "https://ayumi.example.com"
  }

  expect_failures = [var.custom_domain]
}

run "rejects_an_empty_static_dir" {
  command = plan

  variables {
    static_dir = ""
  }

  expect_failures = [var.static_dir]
}

run "rejects_a_bad_mfa" {
  command = plan

  variables {
    mfa = "off"
  }

  expect_failures = [var.mfa]
}

run "rejects_a_bad_approval" {
  command = plan

  variables {
    publish_approval = "optional"
  }

  expect_failures = [var.publish_approval]
}

run "rejects_a_bad_identity_verification" {
  command = plan

  variables {
    identity_verification = "optional"
  }

  expect_failures = [var.identity_verification]
}

run "rejects_a_bad_live_feed" {
  command = plan

  variables {
    live_feed = "yes"
  }

  expect_failures = [var.live_feed]
}

run "rejects_a_wildcard_origin" {
  command = plan

  variables {
    allowed_origins = ["https://*.example.com"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_an_http_origin" {
  command = plan

  variables {
    allowed_origins = ["http://www.example.com"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_an_origin_with_a_path" {
  command = plan

  variables {
    allowed_origins = ["https://www.example.com/app"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_an_origin_with_a_trailing_slash" {
  command = plan

  variables {
    allowed_origins = ["https://www.example.com/"]
  }

  expect_failures = [var.allowed_origins]
}

run "rejects_a_wildcard_asset_origin" {
  command = plan

  variables {
    asset_origins = ["*"]
  }

  expect_failures = [var.asset_origins]
}

run "rejects_an_http_asset_origin" {
  command = plan

  variables {
    asset_origins = ["http://images.example.org"]
  }

  expect_failures = [var.asset_origins]
}

run "rejects_a_bad_link_scheme" {
  command = plan

  variables {
    link_schemes = ["Bad Scheme"]
  }

  expect_failures = [var.link_schemes]
}

run "rejects_a_reserved_link_scheme" {
  command = plan

  variables {
    link_schemes = ["javascript"]
  }

  expect_failures = [var.link_schemes]
}

run "rejects_a_comma_in_pii_keys" {
  command = plan

  variables {
    pii_keys = ["a,b"]
  }

  expect_failures = [var.pii_keys]
}

run "rejects_a_comma_in_pii_plain_keys" {
  command = plan

  variables {
    pii_plain_keys = ["a,b"]
  }

  expect_failures = [var.pii_plain_keys]
}

run "rejects_an_empty_query_allowlist_entry" {
  command = plan

  variables {
    url_query_allowlist = [""]
  }

  expect_failures = [var.url_query_allowlist]
}

run "rejects_a_comma_in_path_redact" {
  command = plan

  variables {
    url_path_redact = ["/a,/b"]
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

run "rejects_event_retention_above_the_maximum" {
  command = plan

  variables {
    event_retention_days = 3651
  }

  expect_failures = [var.event_retention_days]
}

run "rejects_profile_retention_below_the_minimum" {
  command = plan

  variables {
    profile_retention_days = 29
  }

  expect_failures = [var.profile_retention_days]
}

run "rejects_too_many_counter_shards" {
  command = plan

  variables {
    counter_shards = 17
  }

  expect_failures = [var.counter_shards]
}

run "rejects_a_fractional_counter_shard_count" {
  command = plan

  variables {
    counter_shards = 2.5
  }

  expect_failures = [var.counter_shards]
}

run "rejects_memory_below_the_minimum" {
  command = plan

  variables {
    memory_mb = 256
  }

  expect_failures = [var.memory_mb]
}

run "rejects_a_zero_max_instances" {
  command = plan

  variables {
    max_instances = 0
  }

  expect_failures = [var.max_instances]
}

run "rejects_an_unsupported_log_retention" {
  command = plan

  variables {
    log_retention_days = 31
  }

  expect_failures = [var.log_retention_days]
}

run "rejects_a_zero_api_rate" {
  command = plan

  variables {
    api_rate_limit = 0
  }

  expect_failures = [var.api_rate_limit]
}

run "rejects_a_zero_api_burst" {
  command = plan

  variables {
    api_burst_limit = 0
  }

  expect_failures = [var.api_burst_limit]
}

run "rejects_a_zero_read_ceiling" {
  command = plan

  variables {
    max_read_request_units = 0
  }

  expect_failures = [var.max_read_request_units]
}

run "rejects_a_zero_write_ceiling" {
  command = plan

  variables {
    max_write_request_units = 0
  }

  expect_failures = [var.max_write_request_units]
}

run "rejects_a_tiny_waf_limit" {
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

run "rejects_a_waf_limit_beyond_the_five_minute_maximum" {
  command = plan

  variables {
    waf_requests_per_minute = 400000001
  }

  expect_failures = [var.waf_requests_per_minute]
}

run "rejects_an_empty_client_key_map" {
  command = plan

  variables {
    client_keys = {}
  }

  expect_failures = [var.client_keys]
}

run "rejects_an_unknown_platform" {
  command = plan

  variables {
    client_keys = { desktop = "ck_desktop_0123456789abcdef0123456789abcdef" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_the_flutter_client_as_a_platform" {
  command = plan

  variables {
    client_keys = { ios = "ck_ios_0123456789abcdef0123456789abcdef", flutter = "ck_flutter_0123456789abcdef0123456789abcdef" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_a_client_key_of_another_platform" {
  command = plan

  variables {
    client_keys = { web = "ck_ios_0123456789abcdef0123456789abcdef" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_a_short_client_key" {
  command = plan

  variables {
    client_keys = { web = "ck_web_0123" }
  }

  expect_failures = [var.client_keys]
}

run "rejects_a_reserved_tag_prefix" {
  command = plan

  variables {
    labels = { "aws:team" = "x" }
  }

  expect_failures = [var.labels]
}

run "rejects_an_unknown_secret_version_key" {
  command = plan

  variables {
    secret_versions = { master = 2 }
  }

  expect_failures = [var.secret_versions]
}

run "rejects_a_zero_secret_version" {
  command = plan

  variables {
    secret_versions = { token = 0 }
  }

  expect_failures = [var.secret_versions]
}

run "rejects_a_bad_certificate_arn" {
  command = plan

  variables {
    acm_certificate_arn = "arn:aws:acm:eu-west-1:123456789012:certificate/11111111-2222-3333-4444-555555555555"
  }

  expect_failures = [var.acm_certificate_arn]
}

run "rejects_an_empty_lambda_package_dir" {
  command = plan

  variables {
    lambda_package_dir = ""
  }

  expect_failures = [var.lambda_package_dir]
}

run "production_requires_a_custom_domain" {
  command = plan

  variables {
    custom_domain       = ""
    acm_certificate_arn = ""
  }

  expect_failures = [var.custom_domain]
}

run "a_custom_domain_requires_a_certificate" {
  command = plan

  variables {
    env_kind            = "staging"
    acm_certificate_arn = ""
  }

  expect_failures = [var.acm_certificate_arn]
}

run "a_certificate_requires_a_custom_domain" {
  command = plan

  variables {
    env_kind      = "staging"
    custom_domain = ""
  }

  expect_failures = [var.acm_certificate_arn]
}

run "an_owner_email_requires_a_password_hash" {
  command = plan

  variables {
    admin_email = "owner@example.com"
  }

  expect_failures = [var.admin_password_hash]
}

run "a_password_hash_requires_an_owner_email" {
  command = plan

  variables {
    admin_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  expect_failures = [var.admin_password_hash]
}

run "rejects_a_password_hash_in_another_format" {
  command = plan

  variables {
    admin_email         = "owner@example.com"
    admin_password_hash = "plain-text-password"
  }

  expect_failures = [var.admin_password_hash]
}

run "rejects_a_malformed_recovery_hash" {
  command = plan

  variables {
    recovery_owner_email   = "recovery@example.com"
    recovery_password_hash = "scrypt.17.8.1.short.short"
  }

  expect_failures = [var.recovery_password_hash]
}

run "a_recovery_email_requires_a_recovery_hash" {
  command = plan

  variables {
    recovery_owner_email = "recovery@example.com"
  }

  expect_failures = [var.recovery_password_hash]
}

run "an_existing_web_acl_cannot_be_combined_with_waf_off" {
  command = plan

  variables {
    enable_waf    = false
    waf_policy_id = "arn:aws:wafv2:us-east-1:123456789012:global/webacl/shared-edge/a1b2c3d4-5678-90ab-cdef-111111111111"
  }

  expect_failures = [var.waf_policy_id]
}

run "an_existing_web_acl_must_have_the_cloudfront_scope" {
  command = plan

  variables {
    waf_policy_id = "arn:aws:wafv2:ap-southeast-2:123456789012:regional/webacl/shared-edge/a1b2c3d4-5678-90ab-cdef-111111111111"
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
    condition     = aws_lambda_function.api.environment[0].variables["AYUMI_ADMIN_ALLOWED_ADDRESSES"] == "192.0.2.1/32,2001:DB8::1/128,0.0.0.0/0,::/0"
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
    condition     = aws_lambda_function.api.environment[0].variables["AYUMI_ADMIN_ALLOWED_ADDRESSES"] == ""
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

run "accepts_the_bounds_of_the_uploaded_image_total" {
  command = plan

  variables {
    uploaded_image_total_mb = 0
  }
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
