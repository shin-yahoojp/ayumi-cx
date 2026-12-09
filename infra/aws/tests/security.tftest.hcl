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
  target          = aws_cloudfront_cache_policy.static
  override_during = plan
  values = {
    id = "cache-static"
  }
}

override_resource {
  target          = aws_cloudfront_response_headers_policy.uploads
  override_during = plan
  values = {
    id = "headers-uploads"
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
    arn     = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/token-secret"
    version = 7
  }
}

override_resource {
  target          = aws_ssm_parameter.identity_secret
  override_during = plan
  values = {
    arn     = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/identity-secret"
    version = 9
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

  allowed_origins = ["https://www.example.com"]
  asset_origins   = ["https://images.example.org"]
  link_schemes    = ["exampleapp"]
  client_keys = {
    web     = "ck_web_0123456789abcdef0123456789abcdef"
    ios     = "ck_ios_0123456789abcdef0123456789abcdef"
    android = "ck_android_0123456789abcdef0123456789abcdef"
  }

  static_dir         = "tests/fixtures/static"
  lambda_package_dir = "tests/fixtures/lambda"
}

run "storage_is_private_versioned_and_encrypted" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition = (
      aws_s3_bucket_public_access_block.static.block_public_acls &&
      aws_s3_bucket_public_access_block.static.block_public_policy &&
      aws_s3_bucket_public_access_block.static.ignore_public_acls &&
      aws_s3_bucket_public_access_block.static.restrict_public_buckets
    )
    error_message = "All four public access blocks are on (SEC-42)."
  }

  assert {
    condition     = aws_s3_bucket_versioning.static.versioning_configuration[0].status == "Enabled"
    error_message = "The bucket is versioned."
  }

  assert {
    condition     = one(aws_s3_bucket_server_side_encryption_configuration.static.rule).apply_server_side_encryption_by_default[0].sse_algorithm == "AES256"
    error_message = "The bucket is encrypted with provider-managed keys (SEC-45)."
  }

  assert {
    condition     = one(aws_s3_bucket_ownership_controls.static.rule).object_ownership == "BucketOwnerEnforced"
    error_message = "Access control lists are disabled."
  }

  assert {
    condition = (
      data.aws_iam_policy_document.static.statement[0].effect == "Deny" &&
      one(data.aws_iam_policy_document.static.statement[0].condition).variable == "aws:SecureTransport" &&
      one(data.aws_iam_policy_document.static.statement[0].condition).values == tolist(["false"])
    )
    error_message = "The bucket policy denies requests that do not use TLS."
  }

  assert {
    condition = (
      data.aws_iam_policy_document.static.statement[1].effect == "Deny" &&
      one(data.aws_iam_policy_document.static.statement[1].condition).variable == "s3:TlsVersion" &&
      one(data.aws_iam_policy_document.static.statement[1].condition).values == tolist(["1.2"])
    )
    error_message = "The bucket policy denies TLS older than 1.2."
  }

  assert {
    condition = (
      data.aws_iam_policy_document.static.statement[2].actions == toset(["s3:GetObject"]) &&
      one(data.aws_iam_policy_document.static.statement[2].principals).identifiers == toset(["cloudfront.amazonaws.com"]) &&
      one(data.aws_iam_policy_document.static.statement[2].condition).variable == "aws:SourceArn"
    )
    error_message = "Only the distribution may read objects, and only read them."
  }

  assert {
    condition     = length(aws_s3_object.static) == 6
    error_message = "Every file of static_dir is uploaded."
  }

  assert {
    condition = (
      aws_s3_object.static["ayumi-1.0.0.js"].cache_control == "public, max-age=31536000, immutable" &&
      aws_s3_object.static["ayumi.js"].cache_control == "public, max-age=3600" &&
      aws_s3_object.static["ayumi.debug.js"].cache_control == "no-cache" &&
      aws_s3_object.static["admin/index.html"].cache_control == "no-cache" &&
      aws_s3_object.static["admin/assets/app-0a1b2c3d.js"].cache_control == "public, max-age=31536000, immutable" &&
      aws_s3_object.static["ayumi-manifest.json"].cache_control == "no-cache"
    )
    error_message = "Versioned and hashed files are cached for a long time, index.html and the manifest are not."
  }

  assert {
    condition = (
      aws_s3_object.static["ayumi-1.0.0.js"].content_type == "text/javascript; charset=utf-8" &&
      aws_s3_object.static["admin/index.html"].content_type == "text/html; charset=utf-8"
    )
    error_message = "Content types are set from the file extension."
  }
}

run "deletion_protection_follows_the_variable" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = aws_dynamodb_table.data.deletion_protection_enabled == true && aws_s3_bucket.static.force_destroy == false && aws_s3_bucket.uploads.force_destroy == false
    error_message = "A production environment is protected against deletion by default (SEC-46)."
  }

  assert {
    condition = aws_ssm_parameter.master_secret.value_wo_version == 1 && anytrue([
      for block in split("\nresource ", "\n${file("database.tf")}") :
      startswith(block, "\"aws_dynamodb_table\" \"data\"") && can(regex("depends_on\\s*=\\s*\\[aws_ssm_parameter\\.master_secret\\]", block))
    ])
    error_message = "The table depends on the master secret, so destroy deletes the secret only after the table and cannot delete it while a protected table survives (SEC-46, 16.7)."
  }
}

run "deletion_protection_can_be_switched_off_explicitly" {
  command = plan

  variables {
    deletion_protection    = false
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = aws_dynamodb_table.data.deletion_protection_enabled == false && aws_s3_bucket.static.force_destroy == true && aws_s3_bucket.uploads.force_destroy == true
    error_message = "Switching deletion protection off is explicit and reaches both resources."
  }

  assert {
    condition     = length([for warning in output.warnings : warning if strcontains(warning, "deletion_protection is false")]) == 1
    error_message = "The warnings say that deletion protection is off."
  }
}

run "table_is_on_demand_with_expiry_recovery_and_ceilings" {
  command = plan

  variables {
    max_read_request_units  = 300
    max_write_request_units = 200
    admin_password_hash     = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash  = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = aws_dynamodb_table.data.billing_mode == "PAY_PER_REQUEST" && aws_dynamodb_table.data.hash_key == "pk" && aws_dynamodb_table.data.range_key == "sk"
    error_message = "One on-demand table with the keys pk and sk."
  }

  assert {
    condition     = one(aws_dynamodb_table.data.ttl).attribute_name == "expiresAt" && one(aws_dynamodb_table.data.ttl).enabled == true
    error_message = "Time-to-live runs on expiresAt."
  }

  assert {
    condition     = one(aws_dynamodb_table.data.point_in_time_recovery).enabled == true
    error_message = "Point-in-time recovery is on (SEC-46)."
  }

  assert {
    condition     = one(aws_dynamodb_table.data.on_demand_throughput).max_read_request_units == 300 && one(aws_dynamodb_table.data.on_demand_throughput).max_write_request_units == 200
    error_message = "The table's maximum throughput is the spend ceiling (SEC-37)."
  }

  assert {
    condition     = length(aws_dynamodb_table.data.attribute) == 2
    error_message = "Only the two key attributes are declared."
  }
}

run "spend_ceiling_defaults" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = one(aws_dynamodb_table.data.on_demand_throughput).max_read_request_units == 400 && one(aws_dynamodb_table.data.on_demand_throughput).max_write_request_units == 400
    error_message = "Default table ceilings are 400 and 400."
  }

  assert {
    condition     = one(aws_apigatewayv2_stage.default.default_route_settings).throttling_rate_limit == 50 && one(aws_apigatewayv2_stage.default.default_route_settings).throttling_burst_limit == 100
    error_message = "Default stage throttle is 50 and 100 requests per second."
  }

  assert {
    condition     = aws_lambda_function.api.reserved_concurrent_executions == null
    error_message = "Without max_instances no concurrency is reserved."
  }
}

run "spend_ceiling_variables_reach_the_resources" {
  command = plan

  variables {
    api_rate_limit         = 7
    api_burst_limit        = 9
    max_instances          = 5
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = one(aws_apigatewayv2_stage.default.default_route_settings).throttling_rate_limit == 7 && one(aws_apigatewayv2_stage.default.default_route_settings).throttling_burst_limit == 9
    error_message = "The stage throttle follows the variables."
  }

  assert {
    condition     = aws_lambda_function.api.reserved_concurrent_executions == 5
    error_message = "max_instances becomes the reserved concurrency."
  }
}

run "api_platform_logging_is_off" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = length(aws_apigatewayv2_stage.default.access_log_settings) == 0 && one(aws_apigatewayv2_stage.default.default_route_settings).detailed_metrics_enabled == false
    error_message = "The stage writes no access log (SEC-47)."
  }

  assert {
    condition     = length(aws_cloudfront_distribution.edge.logging_config) == 0
    error_message = "The distribution writes no access log (SEC-47)."
  }

  assert {
    condition     = aws_cloudwatch_log_group.api.retention_in_days == 30
    error_message = "Default retention is 30 days."
  }

  assert {
    condition     = one(aws_lambda_function.api.logging_config).log_format == "JSON" && one(aws_lambda_function.api.logging_config).application_log_level == "INFO" && one(aws_lambda_function.api.logging_config).log_group == "/aws/lambda/ayumi-prod-api"
    error_message = "Function logs are JSON records in the function's own log group (SEC-47)."
  }
}

run "log_retention_follows_the_variable" {
  command = plan

  variables {
    log_retention_days     = 90
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = aws_cloudwatch_log_group.api.retention_in_days == 90
    error_message = "Retention follows log_retention_days."
  }
}

run "function_runtime_and_package" {
  command = plan

  variables {
    memory_mb              = 2048
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = aws_lambda_function.api.runtime == "nodejs24.x" && aws_lambda_function.api.architectures == tolist(["arm64"]) && aws_lambda_function.api.handler == "index.handler"
    error_message = "arm64, Node.js 24, index.handler."
  }

  assert {
    condition     = aws_lambda_function.api.memory_size == 2048
    error_message = "memory_mb reaches the function."
  }

  assert {
    condition     = data.archive_file.api.source_dir == "tests/fixtures/lambda"
    error_message = "The bundle comes from lambda_package_dir."
  }
}

run "api_environment_variables" {
  command = plan

  variables {
    mfa                    = "optional"
    publish_approval       = "off"
    identity_verification  = "unverified"
    live_feed              = "off"
    timezone               = "Asia/Tokyo"
    event_retention_days   = 90
    profile_retention_days = 120
    counter_shards         = 8
    pii_keys               = ["nickname"]
    pii_plain_keys         = ["plan"]
    url_path_redact        = ["/orders/*"]
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_ENV"] == "prod" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_ENV_KIND"] == "production" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_CLOUD"] == "aws" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_REGION"] == "ap-northeast-1" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PUBLIC_URL"] == "https://ayumi.example.com" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_STORAGE"] == "dynamodb" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_DYNAMODB_TABLE"] == "ayumi-prod-data"
    )
    error_message = "Identity, location and storage variables are set."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_OBJECT_STORAGE"] == "s3" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_S3_BUCKET"] == "ayumi-prod-uploads-c22c1e67" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_IMAGE_TOTAL_MB"] == "100"
    )
    error_message = "The object store of the uploaded images and their total are set."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_EDGE"] == "required" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_CLIENT_ADDRESS_HEADER"] == "CloudFront-Viewer-Address" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_SECRETS_PROVIDER"] == "aws-ssm" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_SECRETS_PREFIX"] == "/ayumi/prod" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_WEB_MANIFEST"] == "/var/task/ayumi-manifest.json"
    )
    error_message = "The edge is required and secrets are read from the parameter store (SEC-40, SEC-44)."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_MFA"] == "optional" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PUBLISH_APPROVAL"] == "off" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_IDENTITY_VERIFICATION"] == "unverified" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_LIVE_FEED"] == "off" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_TIMEZONE"] == "Asia/Tokyo"
    )
    error_message = "Policy variables are passed with exactly their values."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_EVENT_RETENTION_DAYS"] == "90" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PROFILE_RETENTION_DAYS"] == "120" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_COUNTER_SHARDS"] == "8"
    )
    error_message = "Retention and shards are passed as numbers in text."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_ALLOWED_ORIGINS"] == "https://www.example.com" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_ASSET_ORIGINS"] == "https://images.example.org" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_LINK_SCHEMES"] == "exampleapp" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PII_KEYS"] == "nickname" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PII_PLAIN_KEYS"] == "plan" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_URL_PATH_REDACT"] == "/orders/*" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_URL_QUERY_ALLOWLIST"] == "utm_source,utm_medium,utm_campaign,utm_term,utm_content"
    )
    error_message = "Lists are passed comma-separated."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_CLIENT_KEY_WEB"] == "ck_web_0123456789abcdef0123456789abcdef" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_CLIENT_KEY_IOS"] == "ck_ios_0123456789abcdef0123456789abcdef" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_CLIENT_KEY_ANDROID"] == "ck_android_0123456789abcdef0123456789abcdef"
    )
    error_message = "One client key variable per platform."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_BOOTSTRAP_ADMIN_EMAIL"] == "owner@example.com" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_RECOVERY_OWNER_EMAIL"] == "recovery@example.com"
    )
    error_message = "Owner e-mail addresses are set; their hashes live in the parameter store."
  }

  assert {
    condition = alltrue([
      for name in keys(aws_lambda_function.api.environment[0].variables) :
      !contains(["AYUMI_MASTER_SECRET", "AYUMI_TOKEN_SECRET", "AYUMI_IDENTITY_SECRET", "AYUMI_EDGE_SECRET", "AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH", "AYUMI_RECOVERY_PASSWORD_HASH", "AYUMI_STATIC_DIR", "AYUMI_HOST", "AYUMI_TRUSTED_PROXY_HOPS"], name)
    ])
    error_message = "No secret and no variable that belongs to another topology is placed in the environment."
  }
}

run "only_the_given_client_keys_become_variables" {
  command = plan

  variables {
    client_keys          = { web = "ck_web_0123456789abcdef0123456789abcdef" }
    admin_email          = ""
    recovery_owner_email = ""
  }

  assert {
    condition     = length([for name in keys(aws_lambda_function.api.environment[0].variables) : name if startswith(name, "AYUMI_CLIENT_KEY_")]) == 1
    error_message = "A platform without a key stays disabled."
  }

  assert {
    condition     = !contains(keys(aws_lambda_function.api.environment[0].variables), "AYUMI_BOOTSTRAP_ADMIN_EMAIL") && length(aws_ssm_parameter.bootstrap_admin_password_hash) == 0 && length(aws_ssm_parameter.recovery_password_hash) == 0
    error_message = "Without owner e-mail addresses no bootstrap or recovery values exist."
  }
}

run "secrets_are_secure_strings_written_without_state" {
  command = plan

  variables {
    secret_versions        = { token = 3, identity = 4, edge = 2, admin_password = 5, recovery_password = 6 }
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition = alltrue([
      for parameter in [
        aws_ssm_parameter.master_secret,
        aws_ssm_parameter.token_secret,
        aws_ssm_parameter.identity_secret,
        aws_ssm_parameter.edge_secret,
        aws_ssm_parameter.bootstrap_admin_password_hash[0],
        aws_ssm_parameter.recovery_password_hash[0],
      ] : parameter.type == "SecureString" && parameter.value_wo_version != null
    ])
    error_message = "Every secret is a SecureString written through the write-only argument (SEC-44)."
  }

  assert {
    condition = (
      aws_ssm_parameter.master_secret.value_wo_version == 1 &&
      aws_ssm_parameter.token_secret.value_wo_version == 3 &&
      aws_ssm_parameter.identity_secret.value_wo_version == 4 &&
      aws_ssm_parameter.edge_secret.value_wo_version == 2 &&
      aws_ssm_parameter.bootstrap_admin_password_hash[0].value_wo_version == 5 &&
      aws_ssm_parameter.recovery_password_hash[0].value_wo_version == 6
    )
    error_message = "secret_versions drive the write-only versions; the master secret never changes."
  }

  assert {
    condition = (
      aws_ssm_parameter.token_secret.name == "/ayumi/prod/token-secret" &&
      aws_ssm_parameter.identity_secret.name == "/ayumi/prod/identity-secret" &&
      aws_ssm_parameter.edge_secret.name == "/ayumi/prod/edge-secret" &&
      aws_ssm_parameter.bootstrap_admin_password_hash[0].name == "/ayumi/prod/bootstrap-admin-password-hash" &&
      aws_ssm_parameter.recovery_password_hash[0].name == "/ayumi/prod/recovery-password-hash"
    )
    error_message = "Parameters carry the names the API reads."
  }

  assert {
    condition     = aws_lambda_function.api.environment[0].variables["SECRETS_REVISION"] == "admin_password5.edge2.identity4.oidc_client_secret1.recovery_password6.token3.token_parameter7.identity_parameter9"
    error_message = "A raised secret version changes the function's environment so that instances restart."
  }
}

run "a_value_stored_outside_terraform_restarts_without_a_rewrite" {
  command = plan

  override_resource {
    target          = aws_ssm_parameter.token_secret
    override_during = plan
    values = {
      arn     = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/token-secret"
      version = 8
    }
  }

  override_resource {
    target          = aws_ssm_parameter.identity_secret
    override_during = plan
    values = {
      arn     = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/identity-secret"
      version = 12
    }
  }

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = aws_lambda_function.api.environment[0].variables["SECRETS_REVISION"] == "admin_password1.edge1.identity1.oidc_client_secret1.recovery_password1.token1.token_parameter8.identity_parameter12"
    error_message = "A new parameter version written with the AWS CLI changes the function's environment, so the next apply restarts the instances."
  }

  assert {
    condition     = aws_ssm_parameter.token_secret.value_wo_version == 1 && aws_ssm_parameter.identity_secret.value_wo_version == 1
    error_message = "The restart does not write a generated value over the one the operator stored."
  }
}

run "edge_secret_slots_alternate" {
  command = plan

  variables {
    secret_versions        = { edge = 1 }
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = random_password.edge_slot_a.keepers["generation"] == "0" && random_password.edge_slot_b.keepers["generation"] == "0"
    error_message = "Version 1 creates both slots."
  }
}

run "edge_secret_second_rotation" {
  command = plan

  variables {
    secret_versions        = { edge = 2 }
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = random_password.edge_slot_a.keepers["generation"] == "1" && random_password.edge_slot_b.keepers["generation"] == "0"
    error_message = "Version 2 sends the second slot and renews the first."
  }

  assert {
    condition     = local.edge_current_is_slot_a == false
    error_message = "Version 2 sends the second slot."
  }
}

run "edge_secret_third_rotation" {
  command = plan

  variables {
    secret_versions        = { edge = 3 }
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = random_password.edge_slot_a.keepers["generation"] == "1" && random_password.edge_slot_b.keepers["generation"] == "1" && local.edge_current_is_slot_a
    error_message = "Version 3 sends the renewed first slot and renews the second."
  }
}

run "runtime_identity_reads_every_secret_name_even_without_the_optional_ones" {
  command = plan

  variables {
    admin_email          = ""
    recovery_owner_email = ""
  }

  assert {
    condition = [for statement in data.aws_iam_policy_document.api.statement : statement.resources if statement.sid == "ReadOwnSecrets"][0] == toset([
      "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/master-secret",
      "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/token-secret",
      "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/identity-secret",
      "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/edge-secret",
      "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/bootstrap-admin-password-hash",
      "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/recovery-password-hash",
      "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ayumi/prod/oidc-client-secret",
    ])
    error_message = "The API reads all six names in one call, which IAM refuses as a whole unless every name is allowed."
  }
}

run "runtime_identity_has_no_wildcards_and_no_management_actions" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition = alltrue([
      for statement in data.aws_iam_policy_document.api.statement :
      alltrue([for resource in statement.resources : resource != "*" && !endswith(resource, ":*") || endswith(resource, "log-group:/aws/lambda/ayumi-prod-api:*")])
    ])
    error_message = "No statement uses a wildcard resource (SEC-43); the log streams of the function's own group are the only pattern."
  }

  assert {
    condition = alltrue([
      for statement in data.aws_iam_policy_document.api.statement :
      alltrue([for action in statement.actions : !endswith(action, "*") && !startswith(action, "iam:") && !startswith(action, "kms:") && !startswith(action, "sts:")])
    ])
    error_message = "No wildcard action and no management-plane action."
  }

  assert {
    condition = (
      data.aws_iam_policy_document.api.statement[0].resources == toset(["arn:aws:dynamodb:ap-northeast-1:123456789012:table/ayumi-prod-data"]) &&
      !contains(data.aws_iam_policy_document.api.statement[0].actions, "dynamodb:Scan")
    )
    error_message = "Table access is limited to the one table and never scans."
  }

  assert {
    condition     = length(data.aws_iam_policy_document.api.statement[1].resources) == 7
    error_message = "The function reads exactly its seven secrets."
  }

  assert {
    condition     = data.aws_iam_policy_document.api.statement[3].resources == toset(["arn:aws:logs:ap-northeast-1:123456789012:log-group:/aws/lambda/ayumi-prod-api:*"])
    error_message = "Logs are written to the function's own group only."
  }

  assert {
    condition     = one(data.aws_iam_policy_document.api_assume.statement[0].principals).identifiers == toset(["lambda.amazonaws.com"])
    error_message = "Only the Lambda service assumes the role."
  }
}

run "edge_enforces_tls_and_private_origin_access" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = one(aws_cloudfront_distribution.edge.viewer_certificate).minimum_protocol_version == "TLSv1.2_2021" && one(aws_cloudfront_distribution.edge.viewer_certificate).ssl_support_method == "sni-only"
    error_message = "A custom domain gets TLS 1.2 or newer (SEC-41)."
  }

  assert {
    condition     = aws_cloudfront_distribution.edge.aliases == toset(["ayumi.example.com"])
    error_message = "The custom domain is the alias."
  }

  assert {
    condition = (
      one(aws_cloudfront_distribution.edge.default_cache_behavior).viewer_protocol_policy == "redirect-to-https" &&
      alltrue([for behavior in aws_cloudfront_distribution.edge.ordered_cache_behavior : behavior.viewer_protocol_policy == "redirect-to-https"])
    )
    error_message = "HTTP redirects to HTTPS on every behavior."
  }

  assert {
    condition = (
      [for origin in aws_cloudfront_distribution.edge.origin : one(origin.custom_origin_config).origin_protocol_policy if origin.origin_id == "api"][0] == "https-only" &&
      [for origin in aws_cloudfront_distribution.edge.origin : one(origin.custom_origin_config).origin_ssl_protocols if origin.origin_id == "api"][0] == toset(["TLSv1.2"])
    )
    error_message = "The edge talks to the API over TLS 1.2 only."
  }

  assert {
    condition     = [for origin in aws_cloudfront_distribution.edge.origin : one(origin.custom_header).name if origin.origin_id == "api"][0] == "X-Ayumi-Edge-Auth"
    error_message = "The edge secret travels in X-Ayumi-Edge-Auth (SEC-40)."
  }

  assert {
    condition     = [for origin in aws_cloudfront_distribution.edge.origin : origin.origin_access_control_id != null if origin.origin_id == "static"][0]
    error_message = "The static origin is reached through origin access control."
  }

  assert {
    condition = (
      length([for behavior in aws_cloudfront_distribution.edge.ordered_cache_behavior : behavior if behavior.path_pattern == "/v1/*" && behavior.target_origin_id == "api" && length(behavior.allowed_methods) == 7]) == 1 &&
      length([for behavior in aws_cloudfront_distribution.edge.ordered_cache_behavior : behavior if behavior.path_pattern == "/admin/*" && behavior.target_origin_id == "static"]) == 1 &&
      length([for behavior in aws_cloudfront_distribution.edge.ordered_cache_behavior : behavior if behavior.path_pattern == "/ayumi*" && behavior.target_origin_id == "static"]) == 1
    )
    error_message = "/v1/* reaches the API with every method; the console and client files reach the bucket."
  }

  assert {
    condition     = one(aws_cloudfront_origin_request_policy.api.headers_config).header_behavior == "whitelist" && contains(one(one(aws_cloudfront_origin_request_policy.api.headers_config).headers).items, "CloudFront-Viewer-Address") && !contains(one(one(aws_cloudfront_origin_request_policy.api.headers_config).headers).items, "Host")
    error_message = "The viewer address is forwarded, the Host header is not (SEC-36)."
  }

  assert {
    condition = (
      contains(one(one(aws_cloudfront_origin_request_policy.api.headers_config).headers).items, "Authorization") &&
      !contains(one(one(aws_cloudfront_origin_request_policy.api.headers_config).headers).items, "Accept-Encoding") &&
      [for behavior in aws_cloudfront_distribution.edge.ordered_cache_behavior : behavior.cache_policy_id if behavior.path_pattern == "/v1/*"][0] == data.aws_cloudfront_cache_policy.disabled.id
    )
    error_message = "API keys (SEC-09) reach the API; Accept-Encoding is not listed because CloudFront refuses it in an origin request policy."
  }

  assert {
    condition     = aws_cloudfront_function.routing.runtime == "cloudfront-js-2.0" && strcontains(aws_cloudfront_function.routing.code, "/admin/")
    error_message = "A function handles the redirects."
  }

  assert {
    condition     = one(aws_cloudfront_distribution.edge.restrictions).geo_restriction[0].restriction_type == "none" && aws_cloudfront_distribution.edge.web_acl_id == aws_wafv2_web_acl.edge[0].arn
    error_message = "No geographic restriction, and a production environment has the module's web ACL by default."
  }
}

run "edge_without_custom_domain_uses_the_default_certificate" {
  command = plan

  variables {
    env_kind             = "development"
    custom_domain        = ""
    acm_certificate_arn  = ""
    admin_email          = ""
    recovery_owner_email = ""
  }

  assert {
    condition     = one(aws_cloudfront_distribution.edge.viewer_certificate).cloudfront_default_certificate == true && length(aws_cloudfront_distribution.edge.aliases) == 0
    error_message = "Without a custom domain the default certificate and no alias are used."
  }
}

run "response_headers_carry_the_static_policies" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition = (
      one(aws_cloudfront_response_headers_policy.base.security_headers_config).content_type_options[0].override == true &&
      one(aws_cloudfront_response_headers_policy.base.security_headers_config).referrer_policy[0].referrer_policy == "no-referrer"
    )
    error_message = "Static responses carry nosniff and no-referrer (SEC-48)."
  }

  assert {
    condition = (
      one(aws_cloudfront_response_headers_policy.console.security_headers_config).frame_options[0].frame_option == "DENY" &&
      one(aws_cloudfront_response_headers_policy.console.security_headers_config).referrer_policy[0].referrer_policy == "no-referrer" &&
      one(aws_cloudfront_response_headers_policy.console.security_headers_config).content_type_options[0].override == true
    )
    error_message = "Console files are not frameable."
  }

  assert {
    condition = (
      one(aws_cloudfront_response_headers_policy.console.security_headers_config).content_security_policy[0].content_security_policy == "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; style-src-attr 'none'; img-src 'self' data: https://images.example.org; font-src 'self'; connect-src 'self'; frame-src 'self' about:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    )
    error_message = "The console policy is exactly SEC-56 with the configured asset origins."
  }

  assert {
    condition = (
      length([for item in one(aws_cloudfront_response_headers_policy.console.custom_headers_config).items : item if item.header == "Cross-Origin-Opener-Policy" && item.value == "same-origin"]) == 1 &&
      length([for item in one(aws_cloudfront_response_headers_policy.console.custom_headers_config).items : item if item.header == "Permissions-Policy" && strcontains(item.value, "camera=()") && strcontains(item.value, "microphone=()") && strcontains(item.value, "geolocation=()") && strcontains(item.value, "payment=()")]) == 1
    )
    error_message = "Console files carry Cross-Origin-Opener-Policy and a Permissions-Policy that denies camera, microphone, geolocation and payment."
  }

  assert {
    condition = (
      one(aws_cloudfront_response_headers_policy.client.cors_config).access_control_allow_origins[0].items == toset(["*"]) &&
      one(aws_cloudfront_response_headers_policy.client.cors_config).access_control_allow_credentials == false &&
      one(one(aws_cloudfront_response_headers_policy.client.custom_headers_config).items).header == "Cross-Origin-Resource-Policy" &&
      one(one(aws_cloudfront_response_headers_policy.client.custom_headers_config).items).value == "cross-origin"
    )
    error_message = "Client files are readable from any origin without credentials."
  }
}

run "api_gateway_only_routes_v1" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition     = aws_apigatewayv2_route.v1.route_key == "ANY /v1/{proxy+}" && aws_apigatewayv2_api.http.protocol_type == "HTTP"
    error_message = "Only /v1 reaches the function."
  }

  assert {
    condition     = aws_apigatewayv2_integration.api.payload_format_version == "2.0" && aws_apigatewayv2_integration.api.integration_type == "AWS_PROXY"
    error_message = "A proxy integration with payload format 2.0."
  }

  assert {
    condition     = aws_apigatewayv2_stage.default.name == "$default" && aws_apigatewayv2_stage.default.auto_deploy == true
    error_message = "One default stage."
  }
}

run "uploaded_images_are_private_and_served_by_the_edge_alone" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition = (
      aws_s3_bucket.uploads.bucket == "ayumi-prod-uploads-c22c1e67" &&
      aws_s3_bucket_public_access_block.uploads.block_public_acls == true &&
      aws_s3_bucket_public_access_block.uploads.block_public_policy == true &&
      aws_s3_bucket_public_access_block.uploads.ignore_public_acls == true &&
      aws_s3_bucket_public_access_block.uploads.restrict_public_buckets == true &&
      one(aws_s3_bucket_ownership_controls.uploads.rule).object_ownership == "BucketOwnerEnforced" &&
      one(aws_s3_bucket_server_side_encryption_configuration.uploads.rule).apply_server_side_encryption_by_default[0].sse_algorithm == "AES256"
    )
    error_message = "The image bucket is private, owner-enforced and encrypted."
  }

  assert {
    condition     = aws_s3_bucket.uploads.force_destroy == false && !can(regex("aws_s3_bucket_versioning", file("uploads.tf")))
    error_message = "The image bucket is not versioned, so a deleted image is gone."
  }

  assert {
    condition = (
      length(data.aws_iam_policy_document.uploads.statement) == 3 &&
      data.aws_iam_policy_document.uploads.statement[0].effect == "Deny" &&
      one(data.aws_iam_policy_document.uploads.statement[0].condition).variable == "aws:SecureTransport" &&
      data.aws_iam_policy_document.uploads.statement[1].effect == "Deny" &&
      one(data.aws_iam_policy_document.uploads.statement[1].condition).variable == "s3:TlsVersion" &&
      data.aws_iam_policy_document.uploads.statement[2].actions == toset(["s3:GetObject"]) &&
      data.aws_iam_policy_document.uploads.statement[2].resources == toset(["arn:aws:s3:::ayumi-prod-uploads-c22c1e67/images/*"]) &&
      one(data.aws_iam_policy_document.uploads.statement[2].principals).identifiers == toset(["cloudfront.amazonaws.com"]) &&
      one(data.aws_iam_policy_document.uploads.statement[2].condition).variable == "aws:SourceArn"
    )
    error_message = "The bucket policy refuses plain and old TLS and lets only the distribution read images."
  }

  assert {
    condition = (
      data.aws_iam_policy_document.api.statement[4].sid == "WriteOwnUploads" &&
      data.aws_iam_policy_document.api.statement[4].actions == toset(["s3:PutObject", "s3:DeleteObject"]) &&
      data.aws_iam_policy_document.api.statement[4].resources == toset(["arn:aws:s3:::ayumi-prod-uploads-c22c1e67/images/*"]) &&
      length([for statement in data.aws_iam_policy_document.api.statement : statement if anytrue([for resource in statement.resources : strcontains(resource, "uploads")])]) == 1
    )
    error_message = "The function writes and deletes images and neither reads nor lists the bucket (SEC-43)."
  }

  assert {
    condition = (
      length([for behavior in aws_cloudfront_distribution.edge.ordered_cache_behavior : behavior if behavior.path_pattern == "/images/*" &&
        behavior.target_origin_id == "uploads" &&
        behavior.allowed_methods == toset(["GET", "HEAD"]) &&
        behavior.viewer_protocol_policy == "redirect-to-https" &&
        behavior.compress == false &&
        behavior.cache_policy_id == "cache-static" &&
        behavior.origin_request_policy_id == null &&
        behavior.response_headers_policy_id == "headers-uploads" &&
      length(behavior.function_association) == 0]) == 1 &&
      length([for origin in aws_cloudfront_distribution.edge.origin : origin if origin.origin_id == "uploads" && origin.domain_name == "ayumi-prod-uploads-c22c1e67.s3.ap-northeast-1.amazonaws.com"]) == 1
    )
    error_message = "/images/* reads the image bucket through the signed origin access, with the static cache policy and no origin request policy."
  }

  assert {
    condition = (
      one(one(aws_cloudfront_cache_policy.static.parameters_in_cache_key_and_forwarded_to_origin).query_strings_config).query_string_behavior == "none" &&
      one(one(aws_cloudfront_cache_policy.static.parameters_in_cache_key_and_forwarded_to_origin).headers_config).header_behavior == "none" &&
      one(one(aws_cloudfront_cache_policy.static.parameters_in_cache_key_and_forwarded_to_origin).cookies_config).cookie_behavior == "none"
    )
    error_message = "No query string, header or cookie of a request reaches the bucket, so a request cannot change the type or the disposition of an image (SEC-39)."
  }

  assert {
    condition = (
      one(aws_cloudfront_response_headers_policy.uploads.security_headers_config).content_type_options[0].override == true &&
      one(aws_cloudfront_response_headers_policy.uploads.security_headers_config).referrer_policy[0].referrer_policy == "no-referrer" &&
      one(aws_cloudfront_response_headers_policy.uploads.security_headers_config).content_security_policy[0].content_security_policy == "default-src 'none'; frame-ancestors 'none'; sandbox" &&
      one(aws_cloudfront_response_headers_policy.uploads.security_headers_config).content_security_policy[0].override == true &&
      one(aws_cloudfront_response_headers_policy.uploads.security_headers_config).strict_transport_security[0].access_control_max_age_sec == 63072000 &&
      length([for item in one(aws_cloudfront_response_headers_policy.uploads.custom_headers_config).items : item if item.header == "Cross-Origin-Resource-Policy" && item.value == "cross-origin" && item.override == true]) == 1 &&
      length(aws_cloudfront_response_headers_policy.uploads.cors_config) == 0
    )
    error_message = "Images carry exactly the headers of 8.8 that are not stored with the object, each overriding the origin, and no CORS header."
  }
}

run "single_sign_on_reaches_the_api_with_its_secret_in_the_parameter_store" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    oidc_issuer            = "https://id.example.com/tenant"
    oidc_client_id         = "ayumi-console"
    oidc_allowed_domains   = ["example.com", "corp.example.org"]
    oidc_client_secret     = "client-secret-0123456789"
    password_sign_in       = "off"
    secret_versions        = { oidc_client_secret = 3 }
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_OIDC_ISSUER"] == "https://id.example.com/tenant" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_OIDC_CLIENT_ID"] == "ayumi-console" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_OIDC_ALLOWED_DOMAINS"] == "example.com,corp.example.org" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PASSWORD_SIGN_IN"] == "off"
    )
    error_message = "The settings of single sign-on reach the API."
  }

  assert {
    condition = (
      aws_ssm_parameter.oidc_client_secret[0].name == "/ayumi/prod/oidc-client-secret" &&
      aws_ssm_parameter.oidc_client_secret[0].type == "SecureString" &&
      aws_ssm_parameter.oidc_client_secret[0].value_wo_version == 3 &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "AYUMI_OIDC_CLIENT_SECRET")
    )
    error_message = "The client secret is a write-only SecureString under the name the API reads, never an environment variable (SEC-44)."
  }
}

run "without_single_sign_on_nothing_of_it_exists" {
  command = plan

  variables {
    admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }

  assert {
    condition = (
      length(aws_ssm_parameter.oidc_client_secret) == 0 &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "AYUMI_OIDC_ISSUER") &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PASSWORD_SIGN_IN"] == "on"
    )
    error_message = "Without an issuer there is no client secret and no issuer variable, and password sign-in stays on."
  }
}
