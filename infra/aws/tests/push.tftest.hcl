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
  target          = aws_iam_role.push[0]
  override_during = plan
  values = {
    id  = "ayumi-prod-push"
    arn = "arn:aws:iam::123456789012:role/ayumi-prod-push"
  }
}

override_resource {
  target          = aws_iam_role.push_scheduler[0]
  override_during = plan
  values = {
    id  = "ayumi-prod-push-tick"
    arn = "arn:aws:iam::123456789012:role/ayumi-prod-push-tick"
  }
}

override_resource {
  target          = aws_cloudwatch_log_group.push[0]
  override_during = plan
  values = {
    arn = "arn:aws:logs:ap-northeast-1:123456789012:log-group:/aws/lambda/ayumi-prod-push"
  }
}

override_resource {
  target          = aws_lambda_function.push[0]
  override_during = plan
  values = {
    arn = "arn:aws:lambda:ap-northeast-1:123456789012:function:ayumi-prod-push"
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

  static_dir              = "tests/fixtures/static"
  lambda_package_dir      = "tests/fixtures/lambda"
  lambda_push_package_dir = "tests/fixtures/lambda-push"
}

run "push_off_creates_no_push_resource" {
  command = plan

  assert {
    condition = (
      length(aws_iam_role.push) == 0 && length(aws_lambda_function.push) == 0 && length(aws_scheduler_schedule.push) == 0 &&
      length(aws_iam_role.push_scheduler) == 0 && length(aws_cloudwatch_log_group.push) == 0 && length(data.archive_file.push) == 0
    )
    error_message = "Without push_fcm_project_id no push resource exists."
  }

  assert {
    condition     = length([for name in keys(aws_lambda_function.api.environment[0].variables) : name if startswith(name, "AYUMI_PUSH_")]) == 0
    error_message = "Without push the API has no AYUMI_PUSH_ variable."
  }

  assert {
    condition     = output.push_worker_identity == "" && output.push_google_member == ""
    error_message = "Without push the push outputs are empty."
  }
}

run "phase_one_creates_only_the_worker_role" {
  command = plan

  variables {
    push_fcm_project_id = "example-app-1"
  }

  assert {
    condition     = length(aws_iam_role.push) == 1 && length(aws_iam_role_policy.push) == 0 && length(aws_lambda_function.push) == 0 && length(aws_scheduler_schedule.push) == 0
    error_message = "Phase 1 creates the worker's role and nothing else."
  }

  assert {
    condition     = length([for name in keys(aws_lambda_function.api.environment[0].variables) : name if startswith(name, "AYUMI_PUSH_")]) == 0
    error_message = "Push stays off on the API until the audience is given."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "push_wif_audience")]) == 1
    error_message = "warnings says that push stays off."
  }

  assert {
    condition     = output.push_worker_identity == "arn:aws:iam::123456789012:role/ayumi-prod-push"
    error_message = "push_worker_identity is the role ARN."
  }

  assert {
    condition     = output.push_google_member == "principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/<pool>/attribute.aws_role/arn:aws:sts::123456789012:assumed-role/ayumi-prod-push"
    error_message = "push_google_member leaves the number and the pool to be filled."
  }
}

run "phase_two_runs_a_private_worker_on_a_schedule" {
  command = plan

  variables {
    push_fcm_project_id = "example-app-1"
    push_wif_audience   = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/ayumi-prod"
  }

  assert {
    condition = (
      aws_lambda_function.push[0].architectures == tolist(["arm64"]) && aws_lambda_function.push[0].memory_size == 512 &&
      aws_lambda_function.push[0].timeout == 120 && aws_lambda_function.push[0].reserved_concurrent_executions == null &&
      aws_lambda_function.push[0].handler == "index.handler" && aws_lambda_function.push[0].runtime == "nodejs24.x" &&
      aws_lambda_function.push[0].role == "arn:aws:iam::123456789012:role/ayumi-prod-push"
    )
    error_message = "The worker is an arm64 function with 512 MB, 120 seconds, no reserved concurrency by default and its own role."
  }

  assert {
    condition     = data.archive_file.push[0].source_dir == "tests/fixtures/lambda-push"
    error_message = "The worker bundle comes from lambda_push_package_dir."
  }

  assert {
    condition     = aws_lambda_function_event_invoke_config.push[0].maximum_retry_attempts == 0 && aws_lambda_function_event_invoke_config.push[0].maximum_event_age_in_seconds == 60
    error_message = "Asynchronous invocation does not retry and drops events older than 60 seconds."
  }

  assert {
    condition = (
      aws_scheduler_schedule.push[0].schedule_expression == "rate(1 minute)" &&
      aws_scheduler_schedule.push[0].flexible_time_window[0].mode == "OFF" &&
      aws_scheduler_schedule.push[0].target[0].input == "{\"ayumi\":\"push-tick\"}" &&
      aws_scheduler_schedule.push[0].target[0].retry_policy[0].maximum_retry_attempts == 0 &&
      aws_scheduler_schedule.push[0].target[0].arn == "arn:aws:lambda:ap-northeast-1:123456789012:function:ayumi-prod-push" &&
      aws_scheduler_schedule.push[0].target[0].role_arn == "arn:aws:iam::123456789012:role/ayumi-prod-push-tick"
    )
    error_message = "The schedule starts the worker every minute with the tick input, without flexible window or retry."
  }

  assert {
    condition = (
      length(data.aws_iam_policy_document.push_scheduler[0].statement) == 1 &&
      data.aws_iam_policy_document.push_scheduler[0].statement[0].actions == toset(["lambda:InvokeFunction"]) &&
      data.aws_iam_policy_document.push_scheduler[0].statement[0].resources == toset(["arn:aws:lambda:ap-northeast-1:123456789012:function:ayumi-prod-push"])
    )
    error_message = "The scheduler's role may only start the worker (SEC-85)."
  }

  assert {
    condition = (
      one(data.aws_iam_policy_document.push_scheduler_assume.statement[0].principals).identifiers == toset(["scheduler.amazonaws.com"]) &&
      one(data.aws_iam_policy_document.push_scheduler_assume.statement[0].condition).variable == "aws:SourceAccount" &&
      one(data.aws_iam_policy_document.push_scheduler_assume.statement[0].condition).values == tolist(["123456789012"])
    )
    error_message = "Only the scheduler of this account assumes the scheduler's role."
  }

  assert {
    condition     = one(data.aws_iam_policy_document.push_assume.statement[0].principals).identifiers == toset(["lambda.amazonaws.com"])
    error_message = "Only Lambda assumes the worker's role."
  }

  assert {
    condition = (
      data.aws_iam_policy_document.push[0].statement[0].resources == toset(["arn:aws:dynamodb:ap-northeast-1:123456789012:table/ayumi-prod-data"]) &&
      data.aws_iam_policy_document.push[0].statement[0].actions == data.aws_iam_policy_document.api.statement[0].actions &&
      data.aws_iam_policy_document.push[0].statement[1].resources == data.aws_iam_policy_document.api.statement[1].resources &&
      data.aws_iam_policy_document.push[0].statement[3].resources == toset(["arn:aws:logs:ap-northeast-1:123456789012:log-group:/aws/lambda/ayumi-prod-push:*"])
    )
    error_message = "The worker's role has the API's table and secret access and its own log group (SEC-43)."
  }

  assert {
    condition = alltrue([
      for statement in data.aws_iam_policy_document.push[0].statement :
      alltrue([for resource in statement.resources : !strcontains(resource, "s3:::")]) && alltrue([for action in statement.actions : !startswith(action, "s3:") && !endswith(action, "*") && !startswith(action, "iam:") && !startswith(action, "sts:")])
    ])
    error_message = "The worker's role has no image store access, no wildcard action and no identity action."
  }

  assert {
    condition     = aws_cloudwatch_log_group.push[0].name == "/aws/lambda/ayumi-prod-push" && aws_cloudwatch_log_group.push[0].retention_in_days == 30
    error_message = "The worker has its own log group with the API's retention."
  }

  assert {
    condition = (
      aws_lambda_function.api.environment[0].variables["AYUMI_PUSH_FCM_PROJECT_ID"] == "example-app-1" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PUSH_CREDENTIALS"] == "aws" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PUSH_WIF_AUDIENCE"] == "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/ayumi-prod" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PUSH_MAX_DEVICES"] == "200000" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PUSH_DAILY_LIMIT"] == "50000" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PUSH_TICK_MINUTES"] == "1" &&
      aws_lambda_function.api.environment[0].variables["AYUMI_PUSH_CONCURRENCY"] == "20" &&
      !contains(keys(aws_lambda_function.api.environment[0].variables), "AYUMI_PUSH_WIF_SERVICE_ACCOUNT")
    )
    error_message = "The API carries the push variables with their defaults."
  }

  assert {
    condition = (
      aws_lambda_function.push[0].environment[0].variables["AYUMI_PUSH_FCM_PROJECT_ID"] == "example-app-1" &&
      aws_lambda_function.push[0].environment[0].variables["AYUMI_DYNAMODB_TABLE"] == aws_lambda_function.api.environment[0].variables["AYUMI_DYNAMODB_TABLE"] &&
      aws_lambda_function.push[0].environment[0].variables["AYUMI_SECRETS_PREFIX"] == "/ayumi/prod" &&
      !contains(keys(aws_lambda_function.push[0].environment[0].variables), "AYUMI_WEB_MANIFEST")
    )
    error_message = "The worker has the API's environment without the web client manifest."
  }

  assert {
    condition = alltrue([
      for variables in [aws_lambda_function.api.environment[0].variables, aws_lambda_function.push[0].environment[0].variables] :
      !contains(keys(variables), "GOOGLE_APPLICATION_CREDENTIALS")
    ])
    error_message = "No credential file is ever named (SEC-83)."
  }

  assert {
    condition     = output.push_google_member == "principalSet://iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/attribute.aws_role/arn:aws:sts::123456789012:assumed-role/ayumi-prod-push"
    error_message = "push_google_member names the pool and the worker's assumed role."
  }

  assert {
    condition     = length([for line in output.always_billed : line if strcontains(line, "push")]) == 0
    error_message = "Nothing of push is billed while idle."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "PRIV-01: push")]) == 1
    error_message = "warnings names the outbound requests of push."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "SEC-83: push_wif_service_account is empty")]) == 1
    error_message = "warnings says that FCM refuses the federated token without a service account to impersonate."
  }
}

run "phase_two_has_no_public_entry_point" {
  command = plan

  variables {
    push_fcm_project_id = "example-app-1"
    push_wif_audience   = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/ayumi-prod"
  }

  assert {
    condition     = aws_apigatewayv2_route.v1.route_key == "ANY /v1/{proxy+}" && aws_apigatewayv2_integration.api.integration_uri == aws_lambda_function.api.invoke_arn
    error_message = "The HTTP API routes only to the API function."
  }

  assert {
    condition     = aws_lambda_permission.api_gateway.function_name == aws_lambda_function.api.function_name
    error_message = "API Gateway may invoke only the API function; the worker has no permission for it and no function URL."
  }
}

run "push_tuning_reaches_the_api_and_the_schedule" {
  command = plan

  variables {
    push_fcm_project_id      = "example-app-1"
    push_wif_audience        = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/ayumi-prod"
    push_wif_service_account = "ayumi-push@example-app-1.iam.gserviceaccount.com"
    push_max_devices         = 1000
    push_daily_limit         = 0
    push_tick_minutes        = 5
    push_concurrency         = 50
  }

  assert {
    condition     = aws_scheduler_schedule.push[0].schedule_expression == "rate(5 minutes)"
    error_message = "The schedule follows push_tick_minutes."
  }

  assert {
    condition = (
      aws_lambda_function.push[0].environment[0].variables["AYUMI_PUSH_MAX_DEVICES"] == "1000" &&
      aws_lambda_function.push[0].environment[0].variables["AYUMI_PUSH_DAILY_LIMIT"] == "0" &&
      aws_lambda_function.push[0].environment[0].variables["AYUMI_PUSH_TICK_MINUTES"] == "5" &&
      aws_lambda_function.push[0].environment[0].variables["AYUMI_PUSH_CONCURRENCY"] == "50" &&
      aws_lambda_function.push[0].environment[0].variables["AYUMI_PUSH_WIF_SERVICE_ACCOUNT"] == "ayumi-push@example-app-1.iam.gserviceaccount.com"
    )
    error_message = "The tuning values and the impersonated account reach the worker."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "SEC-83")]) == 0
    error_message = "No warning about impersonation once the service account is set."
  }

  assert {
    condition     = length([for line in output.warnings : line if strcontains(line, "PRIV-01: push") && strcontains(line, "iamcredentials.googleapis.com")]) == 1
    error_message = "warnings names the credentials service among the outbound requests."
  }

  assert {
    condition     = output.push_google_member == "principalSet://iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/attribute.aws_role/arn:aws:sts::123456789012:assumed-role/ayumi-prod-push"
    error_message = "push_google_member stays the federated principal that may use the service account."
  }
}

run "push_audience_needs_the_project" {
  command = plan

  variables {
    push_wif_audience = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/ayumi-prod"
  }

  expect_failures = [var.push_wif_audience]
}

run "push_service_account_needs_the_project" {
  command = plan

  variables {
    push_wif_service_account = "ayumi-push@example-app-1.iam.gserviceaccount.com"
  }

  expect_failures = [var.push_wif_service_account]
}

run "push_project_id_must_match_the_pattern" {
  command = plan

  variables {
    push_fcm_project_id = "Example_App"
  }

  expect_failures = [var.push_fcm_project_id]
}

run "push_audience_must_name_a_provider" {
  command = plan

  variables {
    push_fcm_project_id = "example-app-1"
    push_wif_audience   = "https://iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/ayumi/providers/ayumi-prod"
  }

  expect_failures = [var.push_wif_audience]
}

run "push_tick_minutes_has_bounds" {
  command = plan

  variables {
    push_tick_minutes = 16
  }

  expect_failures = [var.push_tick_minutes]
}

run "push_concurrency_has_bounds" {
  command = plan

  variables {
    push_concurrency = 0
  }

  expect_failures = [var.push_concurrency]
}

run "push_daily_limit_has_bounds" {
  command = plan

  variables {
    push_daily_limit = 1000001
  }

  expect_failures = [var.push_daily_limit]
}

run "push_max_devices_has_bounds" {
  command = plan

  variables {
    push_max_devices = 0
  }

  expect_failures = [var.push_max_devices]
}

run "reserved_concurrency_of_the_worker_is_optional" {
  command = plan

  variables {
    push_fcm_project_id       = "example-app-1"
    push_wif_audience         = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/ayumi-prod"
    push_reserved_concurrency = 1
  }

  assert {
    condition     = aws_lambda_function.push[0].reserved_concurrent_executions == 1
    error_message = "push_reserved_concurrency becomes the reserved concurrency of the worker."
  }
}

run "reserved_concurrency_of_the_worker_is_a_whole_number" {
  command = plan

  variables {
    push_fcm_project_id       = "example-app-1"
    push_wif_audience         = "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi/providers/ayumi-prod"
    push_reserved_concurrency = 0
  }

  expect_failures = [var.push_reserved_concurrency]
}
