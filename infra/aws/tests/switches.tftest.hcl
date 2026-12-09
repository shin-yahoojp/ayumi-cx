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

override_resource {
  target          = aws_cloudfront_distribution.edge
  override_during = plan
  values = {
    id          = "E2EXAMPLE0001"
    arn         = "arn:aws:cloudfront::123456789012:distribution/E2EXAMPLE0001"
    domain_name = "d111111abcdef8.cloudfront.net"
  }
}

override_resource {
  target          = aws_apigatewayv2_api.http
  override_during = plan
  values = {
    id            = "abc123xyz"
    api_endpoint  = "https://abc123xyz.execute-api.ap-northeast-1.amazonaws.com"
    execution_arn = "arn:aws:execute-api:ap-northeast-1:123456789012:abc123xyz"
  }
}

override_resource {
  target          = aws_s3_bucket.static
  override_during = plan
  values = {
    id                          = "ayumi-prod-static-c22c1e67"
    arn                         = "arn:aws:s3:::ayumi-prod-static-c22c1e67"
    bucket_regional_domain_name = "ayumi-prod-static-c22c1e67.s3.ap-northeast-1.amazonaws.com"
  }
}

override_resource {
  target          = aws_s3_bucket.uploads
  override_during = plan
  values = {
    id                          = "ayumi-prod-uploads-c22c1e67"
    arn                         = "arn:aws:s3:::ayumi-prod-uploads-c22c1e67"
    bucket_regional_domain_name = "ayumi-prod-uploads-c22c1e67.s3.ap-northeast-1.amazonaws.com"
  }
}

override_resource {
  target          = aws_dynamodb_table.data
  override_during = plan
  values = {
    arn = "arn:aws:dynamodb:ap-northeast-1:123456789012:table/ayumi-prod-data"
  }
}

override_resource {
  target          = aws_cloudwatch_log_group.api
  override_during = plan
  values = {
    arn = "arn:aws:logs:ap-northeast-1:123456789012:log-group:/aws/lambda/ayumi-prod-api"
  }
}

override_resource {
  target          = aws_iam_role.api
  override_during = plan
  values = {
    id  = "ayumi-prod-api"
    arn = "arn:aws:iam::123456789012:role/ayumi-prod-api"
  }
}

override_resource {
  target          = aws_lambda_function.api
  override_during = plan
  values = {
    arn        = "arn:aws:lambda:ap-northeast-1:123456789012:function:ayumi-prod-api"
    invoke_arn = "arn:aws:apigateway:ap-northeast-1:lambda:path/2015-03-31/functions/arn/invocations"
  }
}

override_resource {
  target          = aws_ssm_parameter.master_secret
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/master-secret"
  }
}

override_resource {
  target          = aws_ssm_parameter.token_secret
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/token-secret"
  }
}

override_resource {
  target          = aws_ssm_parameter.identity_secret
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/identity-secret"
  }
}

override_resource {
  target          = aws_ssm_parameter.edge_secret
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/edge-secret"
  }
}

override_resource {
  target          = aws_ssm_parameter.bootstrap_admin_password_hash[0]
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/bootstrap-admin-password-hash"
  }
}

override_resource {
  target          = aws_ssm_parameter.recovery_password_hash[0]
  override_during = plan
  values = {
    arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/recovery-password-hash"
  }
}


override_resource {
  target          = aws_wafv2_web_acl.edge[0]
  override_during = plan
  values = {
    arn = "arn:aws:wafv2:us-east-1:123456789012:global/webacl/ayumi-prod-edge/11111111-2222-3333-4444-555555555555"
  }
}

override_resource {
  target          = aws_cloudfront_origin_access_control.static
  override_during = plan
  values = {
    id = "E3OACEXAMPLE01"
  }
}

variables {
  admin_allowed_addresses = ["203.0.113.0/24", "2001:db8::/32"]
  env                     = "prod"
  env_kind                = "production"
  project                 = "ayumi"
  region                  = "ap-northeast-1"

  custom_domain       = "ayumi.example.com"
  acm_certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/11111111-2222-3333-4444-555555555555"

  admin_email          = "owner@example.com"
  recovery_owner_email = "recovery@example.com"

  client_keys = {
    web = "ck_web_0123456789abcdef0123456789abcdef"
  }

  static_dir         = "tests/fixtures/static"
  lambda_package_dir = "tests/fixtures/lambda"
}

run "waf_off_has_no_web_acl_and_says_so" {
  command = plan

  variables {
    enable_waf             = false
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length(aws_wafv2_web_acl.edge) == 0 && aws_cloudfront_distribution.edge.web_acl_id == null
    error_message = "No web ACL without enable_waf."
  }

  assert {
    condition     = length([for line in output.always_billed : line if strcontains(line, "aws_wafv2_web_acl")]) == 0
    error_message = "A switched-off WAF is not listed as billed."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "no web ACL is attached")]) == 1
    error_message = "The warnings say that nothing limits a single client at the edge."
  }
}

run "waf_is_on_by_default_only_for_production" {
  command = plan

  variables {
    env_kind               = "development"
    custom_domain          = ""
    acm_certificate_arn    = ""
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length(aws_wafv2_web_acl.edge) == 0 && aws_cloudfront_distribution.edge.web_acl_id == null
    error_message = "An unset enable_waf means no web ACL outside production."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "no web ACL is attached")]) == 1
    error_message = "The warnings say that nothing limits a single client at the edge."
  }
}

run "an_existing_web_acl_is_attached_and_none_is_created" {
  command = plan

  variables {
    env_kind               = "development"
    custom_domain          = ""
    acm_certificate_arn    = ""
    waf_policy_id          = "arn:aws:wafv2:us-east-1:123456789012:global/webacl/shared-edge/a1b2c3d4-5678-90ab-cdef-111111111111"
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length(aws_wafv2_web_acl.edge) == 0 && aws_cloudfront_distribution.edge.web_acl_id == "arn:aws:wafv2:us-east-1:123456789012:global/webacl/shared-edge/a1b2c3d4-5678-90ab-cdef-111111111111"
    error_message = "The distribution uses the existing web ACL and the module creates none."
  }

  assert {
    condition     = length([for line in output.always_billed : line if strcontains(line, "aws_wafv2_web_acl")]) == 0
    error_message = "The existing web ACL is not billed to this environment."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "managed outside this module")]) == 1 && length([for line in output.warnings : line if strcontains(line, "no web ACL is attached")]) == 0
    error_message = "The warnings say that the limit per client depends on the existing web ACL."
  }
}

run "waf_default_allows_240_per_minute_as_1200_per_five_minutes" {
  command = plan

  variables {
    enable_waf             = true
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = one(one(one(aws_wafv2_web_acl.edge[0].rule).statement).rate_based_statement).limit == 1200 && one(one(one(aws_wafv2_web_acl.edge[0].rule).statement).rate_based_statement).evaluation_window_sec == 300
    error_message = "The default of 240 requests per minute becomes 1200 requests in the five-minute window."
  }
}

run "waf_on_adds_a_rate_rule_and_the_fixed_charge" {
  command = plan

  variables {
    enable_waf              = true
    waf_requests_per_minute = 120
    admin_password_hash     = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash  = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length(aws_wafv2_web_acl.edge) == 1 && aws_wafv2_web_acl.edge[0].scope == "CLOUDFRONT"
    error_message = "A CloudFront-scoped web ACL exists."
  }

  assert {
    condition     = one(aws_wafv2_web_acl.edge[0].rule).priority == 1 && one(one(one(aws_wafv2_web_acl.edge[0].rule).statement).rate_based_statement).limit == 600 && one(one(one(aws_wafv2_web_acl.edge[0].rule).statement).rate_based_statement).evaluation_window_sec == 300 && one(one(one(aws_wafv2_web_acl.edge[0].rule).statement).rate_based_statement).aggregate_key_type == "IP"
    error_message = "The rule limits requests per client address."
  }

  assert {
    condition     = one(aws_wafv2_web_acl.edge[0].default_action).allow != null && length(one(one(aws_wafv2_web_acl.edge[0].rule).action).block) == 1
    error_message = "Requests pass unless the rate rule blocks them."
  }

  assert {
    condition     = one(aws_wafv2_web_acl.edge[0].visibility_config).sampled_requests_enabled == false && one(one(aws_wafv2_web_acl.edge[0].rule).visibility_config).sampled_requests_enabled == false
    error_message = "Sampled requests, which would keep client details, are off."
  }

  assert {
    condition     = aws_cloudfront_distribution.edge.web_acl_id == aws_wafv2_web_acl.edge[0].arn
    error_message = "The distribution uses the web ACL."
  }

  assert {
    condition     = length([for line in output.always_billed : line if strcontains(line, "aws_wafv2_web_acl")]) == 1
    error_message = "The WAF is listed as billed while idle."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "no web ACL is attached")]) == 0
    error_message = "The warning about a missing client limit disappears."
  }
}

run "custom_domain_changes_dns_records_and_warnings" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length(output.dns_records) == 1 && length([for line in output.warnings : line if strcontains(line, "without custom_domain")]) == 0
    error_message = "With a custom domain there is a record and no warning about the default host name."
  }
}

run "no_custom_domain_warns_about_the_default_host" {
  command = plan

  variables {
    env_kind             = "staging"
    custom_domain        = ""
    acm_certificate_arn  = ""
    admin_email          = ""
    recovery_owner_email = ""
  }

  assert {
    condition     = length(output.dns_records) == 0 && length([for line in output.warnings : line if strcontains(line, "without custom_domain")]) == 1
    error_message = "Without a custom domain the TLS policy of the default host is reported."
  }
}

run "max_instances_changes_warnings" {
  command = plan

  variables {
    max_instances          = 10
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "max_instances is unset")]) == 0
    error_message = "A reserved concurrency removes the warning."
  }
}

run "unset_max_instances_is_reported" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "max_instances is unset")]) == 1
    error_message = "An unset concurrency ceiling is reported."
  }
}

run "weakened_policies_are_reported" {
  command = plan

  variables {
    mfa                    = "optional"
    publish_approval       = "off"
    identity_verification  = "unverified"
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "mfa is optional") || strcontains(line, "publish_approval is off") || strcontains(line, "identity_verification is unverified")]) == 3
    error_message = "Every weakened default is named in the warnings."
  }
}

run "always_billed_lists_stored_data" {
  command = plan

  variables {
    enable_waf             = false
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length(output.always_billed) == 4
    error_message = "Without the web ACL, only stored data is billed while idle."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "state holds the edge secret")]) == 1
    error_message = "The state warning is always present."
  }
}
