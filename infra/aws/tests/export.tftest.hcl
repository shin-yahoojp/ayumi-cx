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

override_resource {
  target          = aws_iam_role.export[0]
  override_during = plan
  values = {
    id  = "ayumi-prod-export"
    arn = "arn:aws:iam::123456789012:role/ayumi-prod-export"
  }
}

override_resource {
  target          = aws_iam_role.export_scheduler[0]
  override_during = plan
  values = {
    id  = "ayumi-prod-export-tick"
    arn = "arn:aws:iam::123456789012:role/ayumi-prod-export-tick"
  }
}

override_resource {
  target          = aws_cloudwatch_log_group.export[0]
  override_during = plan
  values = {
    arn = "arn:aws:logs:ap-northeast-1:123456789012:log-group:/aws/lambda/ayumi-prod-export"
  }
}

override_resource {
  target          = aws_lambda_function.export[0]
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-northeast-1:123456789012:function:ayumi-prod-export"
  }
}

override_resource {
  target          = aws_s3_bucket.export[0]
  override_during = plan
  values = {
    id  = "ayumi-prod-export-c22c1e67"
    arn = "arn:aws:s3:::ayumi-prod-export-c22c1e67"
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

  admin_email            = "owner@example.com"
  recovery_owner_email   = "recovery@example.com"
  admin_password_hash    = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  recovery_password_hash = "scrypt.17.8.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

  client_keys = {
    ios     = "ck_ios_0123456789abcdef0123456789abcdef"
    android = "ck_android_0123456789abcdef0123456789abcdef"
  }

  static_dir                = "tests/fixtures/static"
  lambda_package_dir        = "tests/fixtures/lambda"
  lambda_export_package_dir = "tests/fixtures/lambda-export"
}


run "export_off_creates_no_export_resource" {
  command = plan

  assert {
    condition = (
      length(aws_s3_bucket.export) == 0 && length(aws_s3_bucket_lifecycle_configuration.export) == 0 && length(aws_s3_bucket_policy.export) == 0 &&
      length(aws_iam_role.export) == 0 && length(aws_iam_role_policy.export) == 0 && length(aws_lambda_function.export) == 0 &&
      length(aws_scheduler_schedule.export) == 0 && length(aws_iam_role.export_scheduler) == 0 && length(aws_cloudwatch_log_group.export) == 0 &&
      length(data.archive_file.export) == 0
    )
    error_message = "Without enable_export no export resource exists."
  }

  assert {
    condition     = length([for name in keys(aws_lambda_function.api.environment[0].variables) : name if startswith(name, "AYUMI_EXPORT")]) == 0
    error_message = "Without export the API has no AYUMI_EXPORT variable."
  }

  assert {
    condition     = output.export_store == "" && length([for line in output.always_billed : line if strcontains(line, "export")]) == 0 && length([for line in output.warnings : line if strcontains(line, "export")]) == 0
    error_message = "Without export the store is empty and nothing of export is named in the outputs."
  }
}

run "export_creates_a_private_encrypted_bucket_that_expires_its_files" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition     = aws_s3_bucket.export[0].bucket == "ayumi-prod-export-c22c1e67" && aws_s3_bucket.export[0].bucket != aws_s3_bucket.uploads.bucket
    error_message = "The export bucket is its own bucket, named after the project, the environment and the account."
  }

  assert {
    condition = (
      aws_s3_bucket_public_access_block.export[0].block_public_acls && aws_s3_bucket_public_access_block.export[0].block_public_policy &&
      aws_s3_bucket_public_access_block.export[0].ignore_public_acls && aws_s3_bucket_public_access_block.export[0].restrict_public_buckets &&
      one(aws_s3_bucket_ownership_controls.export[0].rule).object_ownership == "BucketOwnerEnforced"
    )
    error_message = "The export bucket blocks every public path and enforces the owner (SEC-87)."
  }

  assert {
    condition = (
      one(one(aws_s3_bucket_server_side_encryption_configuration.export[0].rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256" &&
      one(aws_s3_bucket_server_side_encryption_configuration.export[0].rule).bucket_key_enabled
    )
    error_message = "The export bucket is encrypted at rest."
  }

  assert {
    condition = (
      length(data.aws_iam_policy_document.export_bucket[0].statement) == 2 &&
      alltrue([for statement in data.aws_iam_policy_document.export_bucket[0].statement : statement.effect == "Deny" && statement.actions == toset(["s3:*"])]) &&
      one(data.aws_iam_policy_document.export_bucket[0].statement[0].condition).variable == "aws:SecureTransport" &&
      one(data.aws_iam_policy_document.export_bucket[0].statement[1].condition).variable == "s3:TlsVersion" &&
      one(data.aws_iam_policy_document.export_bucket[0].statement[1].condition).values == tolist(["1.2"])
    )
    error_message = "The bucket policy only denies plain transport and TLS older than 1.2; it grants nothing, in particular nothing to the edge."
  }

  assert {
    condition = (
      aws_s3_bucket_lifecycle_configuration.export[0].rule[0].status == "Enabled" &&
      aws_s3_bucket_lifecycle_configuration.export[0].rule[0].filter[0].prefix == "v1/" &&
      aws_s3_bucket_lifecycle_configuration.export[0].rule[0].expiration[0].days == 30 &&
      aws_s3_bucket_lifecycle_configuration.export[0].rule[0].abort_incomplete_multipart_upload[0].days_after_initiation == 1
    )
    error_message = "Files under v1/ expire after export_retention_days (30 by default)."
  }

  assert {
    condition     = output.export_store == "ayumi-prod-export-c22c1e67"
    error_message = "export_store names the bucket."
  }

  assert {
    condition     = length([for line in output.always_billed : line if strcontains(line, "aws_s3_bucket.export")]) == 1
    error_message = "always_billed names the export bucket while it exists."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "PRIV-16")]) == 1 && length([for line in output.warnings : line if strcontains(line, "PRIV-07")]) == 1
    error_message = "warnings says that the files are pseudonymous personal data and how long they stay."
  }
}

run "export_worker_has_least_privilege" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      length(data.aws_iam_policy_document.export[0].statement) == 3 &&
      data.aws_iam_policy_document.export[0].statement[0].resources == toset(["arn:aws:dynamodb:ap-northeast-1:123456789012:table/ayumi-prod-data"]) &&
      data.aws_iam_policy_document.export[0].statement[0].actions == toset(["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:Query"])
    )
    error_message = "The worker reads and writes the table with the four operations the driver uses and no delete or batch operation (SEC-87)."
  }

  assert {
    condition = (
      one(data.aws_iam_policy_document.export[0].statement[0].condition).test == "ForAllValues:StringLike" &&
      one(data.aws_iam_policy_document.export[0].statement[0].condition).variable == "dynamodb:LeadingKeys" &&
      one(data.aws_iam_policy_document.export[0].statement[0].condition).values == tolist(["EXPORT#*", "EXPORT_ERASED", "EXPORT_STATE"])
    )
    error_message = "The table access is restricted to the partitions of the export documents."
  }

  assert {
    condition = (
      data.aws_iam_policy_document.export[0].statement[1].actions == toset(["s3:PutObject"]) &&
      data.aws_iam_policy_document.export[0].statement[1].resources == toset(["arn:aws:s3:::ayumi-prod-export-c22c1e67/v1/*"]) &&
      one(data.aws_iam_policy_document.export[0].statement[1].condition).test == "StringEquals" &&
      one(data.aws_iam_policy_document.export[0].statement[1].condition).variable == "s3:ResourceAccount" &&
      one(data.aws_iam_policy_document.export[0].statement[1].condition).values == tolist(["123456789012"])
    )
    error_message = "The worker may only put objects under v1/ of the export bucket, and only into a bucket of this account."
  }

  assert {
    condition     = data.aws_iam_policy_document.export[0].statement[2].resources == toset(["arn:aws:logs:ap-northeast-1:123456789012:log-group:/aws/lambda/ayumi-prod-export:*"])
    error_message = "The worker writes its own log group only."
  }

  assert {
    condition = alltrue([
      for statement in data.aws_iam_policy_document.export[0].statement :
      alltrue([for action in statement.actions : !startswith(action, "ssm:") && !startswith(action, "kms:") && !startswith(action, "iam:") && !startswith(action, "sts:") && !endswith(action, "*")]) &&
      alltrue([for resource in statement.resources : !strcontains(resource, "uploads") && !strcontains(resource, "parameter")])
    ])
    error_message = "The worker reads no secret, has no access to the image bucket, no wildcard action and no identity action."
  }

  assert {
    condition     = aws_s3_bucket_policy.export[0].bucket == "ayumi-prod-export-c22c1e67" && length([for statement in data.aws_iam_policy_document.api.statement : statement if strcontains(join(",", statement.resources), "export")]) == 0
    error_message = "The API's role has no access to the export bucket."
  }

  assert {
    condition     = one(data.aws_iam_policy_document.export_assume.statement[0].principals).identifiers == toset(["lambda.amazonaws.com"])
    error_message = "Only Lambda assumes the worker's role."
  }
}

run "export_worker_runs_privately_on_an_hourly_schedule" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      aws_lambda_function.export[0].architectures == tolist(["arm64"]) && aws_lambda_function.export[0].memory_size == 512 &&
      aws_lambda_function.export[0].timeout == 300 && aws_lambda_function.export[0].reserved_concurrent_executions == null &&
      aws_lambda_function.export[0].handler == "index.handler" && aws_lambda_function.export[0].runtime == "nodejs24.x" &&
      aws_lambda_function.export[0].role == "arn:aws:iam::123456789012:role/ayumi-prod-export"
    )
    error_message = "The worker is an arm64 function with 512 MB, 300 seconds, no reserved concurrency by default and its own role."
  }

  assert {
    condition     = data.archive_file.export[0].source_dir == "tests/fixtures/lambda-export"
    error_message = "The worker bundle comes from lambda_export_package_dir."
  }

  assert {
    condition     = aws_lambda_function_event_invoke_config.export[0].maximum_retry_attempts == 0 && aws_lambda_function_event_invoke_config.export[0].maximum_event_age_in_seconds == 60
    error_message = "Asynchronous invocation does not retry and drops events older than 60 seconds."
  }

  assert {
    condition = (
      aws_scheduler_schedule.export[0].schedule_expression == "cron(15 * * * ? *)" &&
      aws_scheduler_schedule.export[0].schedule_expression_timezone == "UTC" &&
      aws_scheduler_schedule.export[0].flexible_time_window[0].mode == "OFF" &&
      aws_scheduler_schedule.export[0].target[0].input == "{\"ayumi\":\"export-tick\"}" &&
      aws_scheduler_schedule.export[0].target[0].retry_policy[0].maximum_retry_attempts == 0 &&
      aws_scheduler_schedule.export[0].target[0].arn == "arn:aws:lambda:ap-northeast-1:123456789012:function:ayumi-prod-export" &&
      aws_scheduler_schedule.export[0].target[0].role_arn == "arn:aws:iam::123456789012:role/ayumi-prod-export-tick"
    )
    error_message = "The schedule starts the worker at minute 15 of every hour in UTC with the tick input, without flexible window or retry."
  }

  assert {
    condition = (
      length(data.aws_iam_policy_document.export_scheduler[0].statement) == 1 &&
      data.aws_iam_policy_document.export_scheduler[0].statement[0].actions == toset(["lambda:InvokeFunction"]) &&
      data.aws_iam_policy_document.export_scheduler[0].statement[0].resources == toset(["arn:aws:lambda:ap-northeast-1:123456789012:function:ayumi-prod-export"])
    )
    error_message = "The scheduler's role may only start the worker."
  }

  assert {
    condition = (
      one(data.aws_iam_policy_document.export_scheduler_assume.statement[0].principals).identifiers == toset(["scheduler.amazonaws.com"]) &&
      one(data.aws_iam_policy_document.export_scheduler_assume.statement[0].condition).variable == "aws:SourceAccount" &&
      one(data.aws_iam_policy_document.export_scheduler_assume.statement[0].condition).values == tolist(["123456789012"])
    )
    error_message = "Only the scheduler of this account assumes the scheduler's role."
  }

  assert {
    condition     = aws_lambda_permission.api_gateway.function_name == aws_lambda_function.api.function_name && aws_apigatewayv2_route.v1.route_key == "ANY /v1/{proxy+}"
    error_message = "API Gateway reaches only the API function; the worker has no public entry point."
  }

  assert {
    condition     = aws_cloudwatch_log_group.export[0].name == "/aws/lambda/ayumi-prod-export" && aws_cloudwatch_log_group.export[0].retention_in_days == 30
    error_message = "The worker has its own log group with the API's retention."
  }
}

run "export_reaches_the_api_and_the_worker_through_their_variables" {
  command = plan

  variables {
    enable_export = true
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_EXPORT"] == "on" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_EXPORT_RETENTION_DAYS"] == "30" &&
      length([for name in keys(aws_lambda_function.api.environment[0].variables) : name if startswith(name, "AYUMI_EXPORT") && name != "AYUMI_EXPORT" && name != "AYUMI_EXPORT_RETENTION_DAYS"]) == 0
    )
    error_message = "The API gets the switch and the retention, and nothing of the worker's location."
  }

  assert {
    condition = (
      aws_lambda_function.export[0].environment[0].variables["AYUMI_CLOUD"] == "aws" &&
      aws_lambda_function.export[0].environment[0].variables["AYUMI_REGION"] == "ap-northeast-1" &&
      aws_lambda_function.export[0].environment[0].variables["AYUMI_STORAGE"] == "dynamodb" &&
      aws_lambda_function.export[0].environment[0].variables["AYUMI_DYNAMODB_TABLE"] == "ayumi-prod-data" &&
      aws_lambda_function.export[0].environment[0].variables["AYUMI_EVENT_RETENTION_DAYS"] == "180" &&
      aws_lambda_function.export[0].environment[0].variables["AYUMI_EXPORT"] == "on" &&
      aws_lambda_function.export[0].environment[0].variables["AYUMI_EXPORT_STORAGE"] == "s3" &&
      aws_lambda_function.export[0].environment[0].variables["AYUMI_EXPORT_S3_BUCKET"] == "ayumi-prod-export-c22c1e67"
    )
    error_message = "The worker gets the database, the export bucket and the event retention."
  }

  assert {
    condition     = aws_lambda_function.export[0].environment[0].variables["AYUMI_EXPORT_READ_BYTES_PER_SECOND"] == "409600"
    error_message = "With the default max_read_request_units of 400 the worker reads 409,600 bytes per second, a quarter of the table's ceiling."
  }

  assert {
    condition = (
      !contains(keys(aws_lambda_function.export[0].environment[0].variables), "AYUMI_SECRETS_PROVIDER") &&
      !contains(keys(aws_lambda_function.export[0].environment[0].variables), "AYUMI_SECRETS_PREFIX") &&
      !contains(keys(aws_lambda_function.export[0].environment[0].variables), "AYUMI_MASTER_SECRET") &&
      !contains(keys(aws_lambda_function.export[0].environment[0].variables), "SECRETS_REVISION") &&
      length(keys(aws_lambda_function.export[0].environment[0].variables)) == 9
    )
    error_message = "The worker is given no secret setting and exactly the nine variables it reads."
  }
}

run "export_retention_follows_the_variable" {
  command = plan

  variables {
    enable_export          = true
    export_retention_days  = 7
    event_retention_days   = 7
    max_read_request_units = 1000
  }

  assert {
    condition     = aws_s3_bucket_lifecycle_configuration.export[0].rule[0].expiration[0].days == 7 && aws_lambda_function.api.environment[0].variables["AYUMI_EXPORT_RETENTION_DAYS"] == "7"
    error_message = "The lifecycle rule and the API use export_retention_days."
  }

  assert {
    condition     = aws_lambda_function.export[0].environment[0].variables["AYUMI_EXPORT_READ_BYTES_PER_SECOND"] == "1024000"
    error_message = "The worker's read rate is a quarter of max_read_request_units in 4 KiB units."
  }
}

run "export_read_rate_stays_within_what_the_worker_accepts" {
  command = plan

  variables {
    enable_export          = true
    max_read_request_units = 1000000
  }

  assert {
    condition     = aws_lambda_function.export[0].environment[0].variables["AYUMI_EXPORT_READ_BYTES_PER_SECOND"] == "99999744"
    error_message = "The read rate never passes 100,000,000 bytes per second."
  }
}

run "export_retention_must_be_a_whole_number_of_days" {
  command = plan

  variables {
    export_retention_days = 1.5
  }

  expect_failures = [var.export_retention_days]
}

run "export_retention_must_be_at_least_one_day" {
  command = plan

  variables {
    export_retention_days = 0
  }

  expect_failures = [var.export_retention_days]
}

run "export_retention_cannot_exceed_the_event_retention" {
  command = plan

  variables {
    enable_export         = true
    export_retention_days = 181
  }

  expect_failures = [var.export_retention_days]
}

run "export_off_accepts_an_event_retention_shorter_than_the_default_export_retention" {
  command = plan

  variables {
    event_retention_days = 14
  }

  assert {
    condition     = var.export_retention_days == 30
    error_message = "With export off, a short event retention plans with the default export_retention_days."
  }
}

run "export_needs_a_read_ceiling_the_worker_can_use" {
  command = plan

  variables {
    enable_export          = true
    max_read_request_units = 3
  }

  expect_failures = [var.enable_export]
}

run "export_reserved_concurrency_is_optional" {
  command = plan

  variables {
    enable_export               = true
    export_reserved_concurrency = 1
  }

  assert {
    condition     = aws_lambda_function.export[0].reserved_concurrent_executions == 1
    error_message = "export_reserved_concurrency becomes the reserved concurrency of the worker."
  }
}

run "export_reserved_concurrency_is_a_whole_number_of_at_least_one" {
  command = plan

  variables {
    enable_export               = true
    export_reserved_concurrency = 0
  }

  expect_failures = [var.export_reserved_concurrency]
}

run "export_reserved_concurrency_rejects_a_fraction" {
  command = plan

  variables {
    enable_export               = true
    export_reserved_concurrency = 1.5
  }

  expect_failures = [var.export_reserved_concurrency]
}

run "export_package_dir_must_not_be_empty" {
  command = plan

  variables {
    lambda_export_package_dir = ""
  }

  expect_failures = [var.lambda_export_package_dir]
}

run "export_off_deletes_the_bucket_with_its_files_even_under_deletion_protection" {
  command = plan

  variables {
    enable_export       = true
    deletion_protection = true
  }

  assert {
    condition     = aws_s3_bucket.export[0].force_destroy == true
    error_message = "Switching export off deletes the export bucket with its files, so that no file outlives the lifecycle rule (PRIV-07)."
  }
}
